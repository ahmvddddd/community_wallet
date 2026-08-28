// groupAdminModel.js
const pool = require('../../db/db');
const crypto = require('crypto');


exports.addAdminMember = async ({ groupId, targetUserId, requestingUserId, role = 'TREASURER' }) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Verify that the requesting user is an OWNER or TREASURER in this group
    const checkAdminQuery = `
      SELECT role_in_group 
      FROM group_membership 
      WHERE group_id = $1 AND user_id = $2 AND role_in_group IN ('OWNER', 'TREASURER')
    `;
    const adminCheck = await client.query(checkAdminQuery, [groupId, requestingUserId]);

    if (adminCheck.rowCount === 0) {
      const err = new Error('Access denied. You must be a group admin to assign admin roles.');
      err.statusCode = 403;
      throw err;
    }

    // 2. Verify target user exists
    const userQuery = `SELECT id FROM "user" WHERE id = $1`;
    const userCheck = await client.query(userQuery, [targetUserId]);

    if (userCheck.rowCount === 0) {
      const err = new Error('Target user not found.');
      err.statusCode = 404;
      throw err;
    }

    // 3. Insert or update the member's role to TREASURER/OWNER
    const upsertMemberQuery = `
      INSERT INTO group_membership (group_id, user_id, role_in_group)
      VALUES ($1, $2, $3)
      ON CONFLICT (group_id, user_id) 
      DO UPDATE SET role_in_group = EXCLUDED.role_in_group
      RETURNING group_id, user_id, role_in_group, joined_at;
    `;

    const result = await client.query(upsertMemberQuery, [groupId, targetUserId, role]);

    await client.query('COMMIT');
    return result.rows[0];
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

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
      wr.rejected_by,
      wr.rejected_at,
      wr.rejection_reason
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

// exports.approveWithdrawal = async (withdrawalId, userId) => {
//   const client = await pool.connect();

//   try {
//     await client.query('BEGIN');

//     // 1. Lock withdrawal request row
//     const lockQuery = `
//       SELECT 
//         wr.id,
//         wr.group_id,
//         wr.amount_kobo,
//         wr.status,
//         wr.expires_at,
//         g.approvals_required
//       FROM withdrawal_request wr
//       INNER JOIN "group" g ON g.id = wr.group_id
//       WHERE wr.id = $1
//       FOR UPDATE OF wr
//     `;
//     const lockRes = await client.query(lockQuery, [withdrawalId]);

//     if (lockRes.rowCount === 0) {
//       const err = new Error('Withdrawal request not found.');
//       err.statusCode = 404;
//       throw err;
//     }

//     const withdrawal = lockRes.rows[0];

//     // 2. Validate threshold integer
//     const requiredApprovals = Number(withdrawal.approvals_required);
//     if (!Number.isInteger(requiredApprovals) || requiredApprovals <= 0) {
//       const err = new Error('Invalid group configuration: approvals_required must be a positive integer.');
//       err.statusCode = 500;
//       throw err;
//     }

//     // 3. Canonical status check
//     if (withdrawal.status !== 'PENDING') {
//       const err = new Error(`Withdrawal request is no longer pending (current status: ${withdrawal.status}).`);
//       err.statusCode = 400;
//       throw err;
//     }

//     // 4. Expiration check
//     if (withdrawal.expires_at && new Date(withdrawal.expires_at) < new Date()) {
//       const err = new Error('Withdrawal request has expired.');
//       err.statusCode = 400;
//       throw err;
//     }

//     // 5. Check admin permissions
//     const roleQuery = `
//       SELECT role_in_group
//       FROM group_membership
//       WHERE group_id = $1 AND user_id = $2 AND role_in_group IN ('OWNER', 'TREASURER')
//     `;
//     const roleRes = await client.query(roleQuery, [withdrawal.group_id, userId]);

//     if (roleRes.rowCount === 0) {
//       const err = new Error('Access denied. You do not have permission to act on this group withdrawal.');
//       err.statusCode = 403;
//       throw err;
//     }

//     // 6. Check for duplicate approval
//     const existingApprovalQuery = `
//       SELECT id FROM approval WHERE withdrawal_id = $1 AND approver_user_id = $2
//     `;
//     const existingRes = await client.query(existingApprovalQuery, [withdrawalId, userId]);

//     if (existingRes.rowCount > 0) {
//       const err = new Error('You have already approved this withdrawal request.');
//       err.statusCode = 400;
//       throw err;
//     }

//     // 7. Insert approval entry
//     await client.query(
//       `INSERT INTO approval (withdrawal_id, approver_user_id) VALUES ($1, $2)`,
//       [withdrawalId, userId]
//     );

//     // 8. Count total approvals
//     const countQuery = `
//       SELECT COUNT(*)::int AS total FROM approval WHERE withdrawal_id = $1
//     `;
//     const countRes = await client.query(countQuery, [withdrawalId]);
//     const currentApprovals = countRes.rows[0].total;

//     let isFinalized = false;

//     // 9. Execute state updates atomically if threshold reached
//     if (currentApprovals >= requiredApprovals) {
//       // Serialize access to group account using row-level locking on primary account
//       const accountQuery = `
//         SELECT id 
//         FROM account 
//         WHERE group_id = $1 
//         ORDER BY created_at DESC 
//         LIMIT 1 
//         FOR UPDATE
//       `;
//       const accountRes = await client.query(accountQuery, [withdrawal.group_id]);

//       if (accountRes.rowCount === 0) {
//         const err = new Error('No active account found for this group wallet.');
//         err.statusCode = 400;
//         throw err;
//       }
//       const accountId = accountRes.rows[0].id;

//       // Calculate balance after securing account lock
//       const balanceQuery = `SELECT balance_kobo FROM vw_group_balance WHERE group_id = $1`;
//       const balanceRes = await client.query(balanceQuery, [withdrawal.group_id]);
//       const currentBalance = balanceRes.rows[0] ? Number(balanceRes.rows[0].balance_kobo) : 0;

//       if (currentBalance < Number(withdrawal.amount_kobo)) {
//         const err = new Error('Insufficient group balance to complete withdrawal execution.');
//         err.statusCode = 400;
//         throw err;
//       }

//       // Generate cryptographically unique reference string
//       const reference = `WD-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
//       await client.query(
//         `
//         INSERT INTO ledger_entry (
//           group_id, account_id, type, amount_kobo, currency, source, reference, user_id, simulated
//         ) VALUES ($1, $2, 'DEBIT', $3, 'NGN', 'payout', $4, $5, TRUE)
//         `,
//         [withdrawal.group_id, accountId, withdrawal.amount_kobo, reference, userId]
//       );

//       // Finalize withdrawal request status
//       await client.query(
//         `UPDATE withdrawal_request SET status = 'APPROVED', executed_at = NOW() WHERE id = $1`,
//         [withdrawalId]
//       );

//       isFinalized = true;
//     }

//     await client.query('COMMIT');

//     return {
//       success: true,
//       status: isFinalized ? 'APPROVED' : 'PENDING',
//       current_approvals: currentApprovals,
//       approvals_required: requiredApprovals,
//       is_finalized: isFinalized,
//     };
//   } catch (err) {
//     await client.query('ROLLBACK');
//     throw err;
//   } finally {
//     client.release();
//   }
// };

// exports.rejectWithdrawal = async (withdrawalId, userId, reason = null) => {
//   const client = await pool.connect();

//   try {
//     await client.query('BEGIN');

//     // 1. Acquire row lock on withdrawal request
//     const lockQuery = `
//       SELECT id, group_id, status, expires_at
//       FROM withdrawal_request
//       WHERE id = $1
//       FOR UPDATE
//     `;
//     const lockRes = await client.query(lockQuery, [withdrawalId]);

//     if (lockRes.rowCount === 0) {
//       const err = new Error('Withdrawal request not found.');
//       err.statusCode = 404;
//       throw err;
//     }

//     const withdrawal = lockRes.rows[0];

//     // 2. Re-check status
//     if (withdrawal.status !== 'PENDING') {
//       const err = new Error(`Withdrawal request is no longer pending (current status: ${withdrawal.status}).`);
//       err.statusCode = 400;
//       throw err;
//     }

//     // 3. Re-check expiration
//     if (withdrawal.expires_at && new Date(withdrawal.expires_at) < new Date()) {
//       const err = new Error('Withdrawal request has expired.');
//       err.statusCode = 400;
//       throw err;
//     }

//     // 4. Verify admin permissions in group
//     const roleQuery = `
//       SELECT role_in_group
//       FROM group_membership
//       WHERE group_id = $1 AND user_id = $2 AND role_in_group IN ('OWNER', 'TREASURER')
//     `;
//     const roleRes = await client.query(roleQuery, [withdrawal.group_id, userId]);

//     if (roleRes.rowCount === 0) {
//       const err = new Error('Access denied. You do not have permission to act on this group withdrawal.');
//       err.statusCode = 403;
//       throw err;
//     }

//     // 5. Update request status to REJECTED with audit tracking
//     const updateQuery = `
//       UPDATE withdrawal_request
//       SET 
//         status = 'DECLINED',
//         rejected_by = $2,
//         rejected_at = NOW(),
//         rejection_reason = $3
//       WHERE id = $1
//     `;
//     await client.query(updateQuery, [withdrawalId, userId, reason]);

//     await client.query('COMMIT');

//     return {
//       success: true,
//       status: 'REJECTED',
//       withdrawal_id: withdrawalId,
//     };
//   } catch (err) {
//     await client.query('ROLLBACK');
//     throw err;
//   } finally {
//     client.release();
//   }
// };


exports.approveWithdrawal = async (withdrawalId, userId) => {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // 1. Lock withdrawal request row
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

    // 2. Validate threshold integer
    const requiredApprovals = Number(withdrawal.approvals_required);
    if (!Number.isInteger(requiredApprovals) || requiredApprovals <= 0) {
      const err = new Error('Invalid group configuration: approvals_required must be a positive integer.');
      err.statusCode = 500;
      throw err;
    }

    // 3. Canonical status check
    if (withdrawal.status !== 'PENDING') {
      const err = new Error(`Withdrawal request is no longer pending (current status: ${withdrawal.status}).`);
      err.statusCode = 400;
      throw err;
    }

    // 4. Expiration check
    if (withdrawal.expires_at && new Date(withdrawal.expires_at) < new Date()) {
      const err = new Error('Withdrawal request has expired.');
      err.statusCode = 400;
      throw err;
    }

    // 5. Check admin permissions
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

    // 6. Check for duplicate approval
    const existingApprovalQuery = `
      SELECT id FROM approval WHERE withdrawal_id = $1 AND approver_user_id = $2
    `;
    const existingRes = await client.query(existingApprovalQuery, [withdrawalId, userId]);

    if (existingRes.rowCount > 0) {
      const err = new Error('You have already approved this withdrawal request.');
      err.statusCode = 400;
      throw err;
    }

    // 7. Insert approval entry
    await client.query(
      `INSERT INTO approval (withdrawal_id, approver_user_id) VALUES ($1, $2)`,
      [withdrawalId, userId]
    );

    // 8. Count total approvals
    const countQuery = `
      SELECT COUNT(*)::int AS total FROM approval WHERE withdrawal_id = $1
    `;
    const countRes = await client.query(countQuery, [withdrawalId]);
    const currentApprovals = countRes.rows[0].total;

    let isFinalized = false;

    // 9. Execute state updates atomically if threshold reached
    if (currentApprovals >= requiredApprovals) {
      // Explicitly lock the group account without implicit ORDER BY / LIMIT
      // const accountQuery = `
      //   SELECT id 
      //   FROM account 
      //   WHERE group_id = $1 
      //   FOR UPDATE
      // `;
      // const accountRes = await client.query(accountQuery, [withdrawal.group_id]);

      // if (accountRes.rowCount === 0) {
      //   const err = new Error('No account found for this group wallet.');
      //   err.statusCode = 400;
      //   throw err;
      // }
      // const accountId = accountRes.rows[0].id;

      // Explicitly lock and enforce exactly 1 account per group
        const accountQuery = `
        SELECT id 
        FROM account 
        WHERE group_id = $1 
        FOR UPDATE
        `;
        const accountRes = await client.query(accountQuery, [withdrawal.group_id]);

        if (accountRes.rowCount === 0) {
        const err = new Error('No account found for this group wallet.');
        err.statusCode = 400;
        throw err;
        }

        if (accountRes.rowCount > 1) {
        const err = new Error('Data integrity violation: Multiple accounts found for group.');
        err.statusCode = 500;
        throw err;
        }

        const accountId = accountRes.rows[0].id;

      // Calculate balance after securing account lock
      const balanceQuery = `SELECT balance_kobo FROM vw_group_balance WHERE group_id = $1`;
      const balanceRes = await client.query(balanceQuery, [withdrawal.group_id]);
      const currentBalance = balanceRes.rows[0] ? Number(balanceRes.rows[0].balance_kobo) : 0;

      if (currentBalance < Number(withdrawal.amount_kobo)) {
        const err = new Error('Insufficient group balance to complete withdrawal execution.');
        err.statusCode = 400;
        throw err;
      }

      // Generate cryptographically unique reference string
      const reference = `WD-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      await client.query(
        `
        INSERT INTO ledger_entry (
          group_id, account_id, type, amount_kobo, currency, source, reference, user_id, simulated
        ) VALUES ($1, $2, 'DEBIT', $3, 'NGN', 'payout', $4, $5, TRUE)
        `,
        [withdrawal.group_id, accountId, withdrawal.amount_kobo, reference, userId]
      );

      // Finalize withdrawal request status
      await client.query(
        `UPDATE withdrawal_request SET status = 'APPROVED', executed_at = NOW() WHERE id = $1`,
        [withdrawalId]
      );

      isFinalized = true;
    }

    await client.query('COMMIT');

    return {
      success: true,
      status: isFinalized ? 'APPROVED' : 'PENDING',
      current_approvals: currentApprovals,
      approvals_required: requiredApprovals,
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

    // 5. Prevent rejecting if user already approved this withdrawal
    const existingApprovalQuery = `
      SELECT id FROM approval WHERE withdrawal_id = $1 AND approver_user_id = $2
    `;
    const existingRes = await client.query(existingApprovalQuery, [withdrawalId, userId]);

    if (existingRes.rowCount > 0) {
      const err = new Error('Cannot reject a withdrawal request that you have already approved.');
      err.statusCode = 400;
      throw err;
    }

    // 6. Update request status using DB-supported status 'DECLINED' and schema columns
    const updateQuery = `
      UPDATE withdrawal_request
      SET 
        status = 'DECLINED',
        declined_by = $2,
        declined_at = NOW(),
        decline_reason = $3
      WHERE id = $1
    `;
    await client.query(updateQuery, [withdrawalId, userId, reason]);

    await client.query('COMMIT');

    return {
      success: true,
      status: 'DECLINED',
      withdrawal_id: withdrawalId,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};