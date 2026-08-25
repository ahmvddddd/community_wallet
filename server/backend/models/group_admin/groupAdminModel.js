// groupAdminModel.js
const pool = require('../../db/db');

exports.checkUser = async (user_id) => {
  const q = `
    SELECT 1
    FROM group_membership
    WHERE user_id = $1
      AND role_in_group IN ('OWNER', 'TREASURER')
    LIMIT 1
  `;

  const { rowCount } = await pool.query(q, [user_id]);
  return rowCount > 0;
};

exports.fetchDeposits = async (user_id) => {
  const q = `
    SELECT
      d.id,
      d.public_read_token,
      d.group_id,
      g.name AS group_name,
      d.account_id,
      d.account_number,
      d.account_name,
      d.bank_name,
      d.status,
      d.ledger_entry_id,
      d.created_at,
      d.updated_at
    FROM deposits d
    INNER JOIN "group" g
      ON g.id = d.group_id
    INNER JOIN group_membership gm
      ON gm.group_id = g.id
    WHERE
      gm.user_id = $1
      AND gm.role_in_group IN ('OWNER', 'TREASURER')
    ORDER BY d.created_at DESC
  `;

  return pool.query(q, [user_id]);
};

exports.fetchWithdrawals = async (user_id, { limit = 20, offset = 0 } = {}) => {
  const q = `
    SELECT
      wr.id,
      wr.group_id,
      g.name AS group_name,
      wr.amount_kobo,
      wr.beneficiary,
      wr.reason,
      wr.status,
      wr.requested_by,
      wr.expires_at,
      wr.created_at,
      wr.executed_at,
      wr.declined_by,
      wr.declined_at,
      wr.decline_reason
    FROM withdrawal_request wr
    INNER JOIN "group" g
      ON g.id = wr.group_id
    INNER JOIN group_membership gm
      ON gm.group_id = g.id
    WHERE
      gm.user_id = $1
      AND gm.role_in_group IN ('OWNER', 'TREASURER')
    ORDER BY wr.created_at DESC
    LIMIT $2 OFFSET $3
  `;

  return pool.query(q, [user_id, limit, offset]);
};

exports.approveWithdrawal = async (withdrawalId, userId) => {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // 1. Acquire row lock on withdrawal request
    const lockQuery = `
      SELECT 
        wr.id,
        wr.group_id,
        wr.amount_kobo,
        wr.status,
        wr.expires_at,
        g.approvals_required
      FROM withdrawal_request wr
      INNER JOIN "group" g ON g.id = wr.group_id
      WHERE wr.id = $1
      FOR UPDATE OF wr
    `;
    const lockRes = await client.query(lockQuery, [withdrawalId]);

    if (lockRes.rowCount === 0) {
      const err = new Error('Withdrawal request not found.');
      err.statusCode = 404;
      throw err;
    }

    const withdrawal = lockRes.rows[0];

    // 2. Re-check status
    if (withdrawal.status !== 'PENDING') {
      const err = new Error(`Withdrawal request is no longer pending (current status: ${withdrawal.status}).`);
      err.statusCode = 400;
      throw err;
    }

    // 3. Re-check expiration
    if (withdrawal.expires_at && new Date(withdrawal.expires_at) < new Date()) {
      const err = new Error('Withdrawal request has expired.');
      err.statusCode = 400;
      throw err;
    }

    // 4. Verify admin permissions in target group
    const roleQuery = `
      SELECT role_in_group
      FROM group_membership
      WHERE group_id = $1 AND user_id = $2 AND role_in_group IN ('OWNER', 'TREASURER')
    `;
    const roleRes = await client.query(roleQuery, [withdrawal.group_id, userId]);

    if (roleRes.rowCount === 0) {
      const err = new Error('Access denied. You do not have permission to act on this group withdrawal.');
      err.statusCode = 403;
      throw err;
    }

    // 5. Verify user has not already approved
    const existingApprovalQuery = `
      SELECT id FROM approval WHERE withdrawal_id = $1 AND approver_user_id = $2
    `;
    const existingRes = await client.query(existingApprovalQuery, [withdrawalId, userId]);

    if (existingRes.rowCount > 0) {
      const err = new Error('You have already approved this withdrawal request.');
      err.statusCode = 400;
      throw err;
    }

    // 6. Record approval
    await client.query(
      `INSERT INTO approval (withdrawal_id, approver_user_id) VALUES ($1, $2)`,
      [withdrawalId, userId]
    );

    // 7. Count current total approvals
    const countQuery = `
      SELECT COUNT(*)::int AS total FROM approval WHERE withdrawal_id = $1
    `;
    const countRes = await client.query(countQuery, [withdrawalId]);
    const currentApprovals = countRes.rows[0].total;

    let isFinalized = false;

    // 8. If threshold reached, execute state updates atomically
    if (currentApprovals >= withdrawal.approvals_required) {
      // Find group account ID
      const accountQuery = `SELECT id FROM account WHERE group_id = $1 LIMIT 1`;
      const accountRes = await client.query(accountQuery, [withdrawal.group_id]);

      if (accountRes.rowCount === 0) {
        const err = new Error('No active account found for this group wallet.');
        err.statusCode = 400;
        throw err;
      }
      const accountId = accountRes.rows[0].id;

      // Verify sufficient balance
      const balanceQuery = `SELECT balance_kobo FROM vw_group_balance WHERE group_id = $1`;
      const balanceRes = await client.query(balanceQuery, [withdrawal.group_id]);
      const currentBalance = balanceRes.rows[0] ? Number(balanceRes.rows[0].balance_kobo) : 0;

      if (currentBalance < withdrawal.amount_kobo) {
        const err = new Error('Insufficient group balance to complete withdrawal execution.');
        err.statusCode = 400;
        throw err;
      }

      // Record DEBIT ledger entry
      const reference = `WD-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
      await client.query(
        `
        INSERT INTO ledger_entry (
          group_id, account_id, type, amount_kobo, currency, source, reference, user_id, simulated
        ) VALUES ($1, $2, 'DEBIT', $3, 'NGN', 'payout', $4, $5, TRUE)
        `,
        [withdrawal.group_id, accountId, withdrawal.amount_kobo, reference, userId]
      );

      // Update request status to APPROVED
      await client.query(
        `UPDATE withdrawal_request SET status = 'APPROVED' WHERE id = $1`,
        [withdrawalId]
      );

      isFinalized = true;
    }

    await client.query('COMMIT');

    return {
      success: true,
      status: isFinalized ? 'APPROVED' : 'PENDING',
      current_approvals: currentApprovals,
      approvals_required: withdrawal.approvals_required,
      is_finalized: isFinalized,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

exports.rejectWithdrawal = async (withdrawalId, userId, reason = null) => {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // 1. Acquire row lock on withdrawal request
    const lockQuery = `
      SELECT id, group_id, status, expires_at
      FROM withdrawal_request
      WHERE id = $1
      FOR UPDATE
    `;
    const lockRes = await client.query(lockQuery, [withdrawalId]);

    if (lockRes.rowCount === 0) {
      const err = new Error('Withdrawal request not found.');
      err.statusCode = 404;
      throw err;
    }

    const withdrawal = lockRes.rows[0];

    // 2. Re-check status
    if (withdrawal.status !== 'PENDING') {
      const err = new Error(`Withdrawal request is no longer pending (current status: ${withdrawal.status}).`);
      err.statusCode = 400;
      throw err;
    }

    // 3. Re-check expiration
    if (withdrawal.expires_at && new Date(withdrawal.expires_at) < new Date()) {
      const err = new Error('Withdrawal request has expired.');
      err.statusCode = 400;
      throw err;
    }

    // 4. Verify admin permissions in group
    const roleQuery = `
      SELECT role_in_group
      FROM group_membership
      WHERE group_id = $1 AND user_id = $2 AND role_in_group IN ('OWNER', 'TREASURER')
    `;
    const roleRes = await client.query(roleQuery, [withdrawal.group_id, userId]);

    if (roleRes.rowCount === 0) {
      const err = new Error('Access denied. You do not have permission to act on this group withdrawal.');
      err.statusCode = 403;
      throw err;
    }

    // 5. Update request status to REJECTED with audit tracking
    const updateQuery = `
      UPDATE withdrawal_request
      SET 
        status = 'REJECTED',
        rejected_by = $2,
        rejected_at = NOW(),
        rejection_reason = $3
      WHERE id = $1
    `;
    await client.query(updateQuery, [withdrawalId, userId, reason]);

    await client.query('COMMIT');

    return {
      success: true,
      status: 'REJECTED',
      withdrawal_id: withdrawalId,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};