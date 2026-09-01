const pool = require('../../db/db');
const uuidv4 = (...args) => import("uuid").then(mod => mod.v4(...args));
const { validateTransactionPin } = require('../../controllers/transaction/transactionPinController');
const { encryptFields, decryptFields } = require('../../utils/secureFields');
const { WITHDRAWAL_SECURE_FIELDS } = require('../../utils/secureFieldMaps');

exports.createWithdrawalRequest = async ({ groupId, amountKobo, beneficiary, requestedBy, reason }) => {

    const withdrawalData = {
        beneficiary: beneficiary,
        reason: reason
    };

    const secureWithdrawal = encryptFields(withdrawalData, WITHDRAWAL_SECURE_FIELDS);
    const status = 'PENDING';

    const q = `
    INSERT INTO withdrawal_request
    (group_id, amount_kobo, beneficiary, requested_by, status, reason)
    VALUES ($1, $2, $3, $4, $5, $6)
    RETURNING *`;

    const values = [
    groupId,
    amountKobo,
    JSON.stringify({ encrypted: secureWithdrawal.beneficiary }),
    requestedBy,
    status,
    JSON.stringify({ encrypted: secureWithdrawal.reason })
];

    const result = await pool.query(q, values);
    return result.rows[0];
};


exports.getWithdrawalWithGroup = async (withdrawalId) => {
    const q = `
        SELECT 
            wr.id, 
            wr.group_id, 
            wr.status, 
            wr.amount_kobo, 
            wr.requested_by,
            g.approvals_required, 
            g.approvals_cap
        FROM withdrawal_request wr
        JOIN "group" g ON wr.group_id = g.id 
        WHERE wr.id = $1;
    `;
    const result = await pool.query(q, [withdrawalId]);
    return result.rows[0] || null;

};


exports.insertApproval = async (withdrawalId, approverUserId, client = pool) => {
    // NEW: client param allows transaction-safe usage
    const q = `
      INSERT INTO approval (withdrawal_id, approver_user_id)
      VALUES ($1, $2)
      RETURNING *;
    `;
    const result = await client.query(q, [withdrawalId, approverUserId]);
    return result.rows[0];
  };


  exports.countApprovalsForWithdrawal = async (withdrawalId, client = pool) => {
    // NEW: client param allows consistent reads inside transaction
    const q = `
      SELECT count(*)::int AS approval_count
      FROM approval
      WHERE withdrawal_id = $1;
    `;
    const result = await client.query(q, [withdrawalId]);
    return result.rows[0]?.approval_count || 0;
  };


  exports.updateWithdrawalStatusToApproved = async (withdrawalId, client = pool) => {
    // NEW: executed inside the same transaction as approval insert
    const q = `
      UPDATE withdrawal_request
      SET status = 'APPROVED'
      WHERE id = $1 AND status = 'PENDING'
      RETURNING id, group_id, status;
    `;
    const result = await client.query(q, [withdrawalId]);
    return result.rows[0];
  };

// sets status to DECLINED (legacy naming)
exports.updateWithdrawalStatusToRejected = async (withdrawalId) => {
    const q = `
      UPDATE withdrawal_request
      SET status = 'DECLINED'
      WHERE id = $1 AND status = 'PENDING'
      RETURNING id, group_id, status;
    `;
    const result = await pool.query(q, [withdrawalId]);
    return result.rows[0];
  };


exports.getGroupWithdrawals = async (groupId, { status, page, pageSize }) => {

    let values = [groupId];
    let where = `WHERE wr.group_id = $1`;

    if (status) {
        values.push(status);
        where += ` AND wr.status = $${values.length}`;
    }

    const offset = (page - 1) * pageSize;
    values.push(pageSize, offset);

    const q = `
        SELECT 
            wr.id,
            wr.group_id,
            wr.amount_kobo,
            wr.beneficiary,
            wr.reason,
            wr.status,
            wr.requested_by,
            wr.created_at,
            wr.executed_at,

            g.approvals_required,

            COALESCE(COUNT(a.id), 0) AS approvals_count

        FROM withdrawal_request wr
        JOIN "group" g ON wr.group_id = g.id
        LEFT JOIN approval a ON a.withdrawal_id = wr.id

        ${where}
        GROUP BY wr.id, g.approvals_required
        ORDER BY wr.created_at DESC

        LIMIT $${values.length - 1}
        OFFSET $${values.length}
    `;

    const result = await pool.query(q, values);

    const withdrawals = result.rows.map(row => {
        let beneficiaryName = null;
        let reasonText = null;

        let reasonEncrypted = null;

        if (row.reason) {
            try {
                
                const parsed = JSON.parse(row.reason);
                if (parsed?.encrypted) {
                    reasonEncrypted = parsed.encrypted;
                }
            } catch (_) {
            }
        }

        const enc = {
            beneficiary: row.beneficiary?.encrypted,
            reason: reasonEncrypted
        };

        try {
            const decrypted = decryptFields(enc, WITHDRAWAL_SECURE_FIELDS);

            if (decrypted.beneficiary && typeof decrypted.beneficiary === "object") {
                beneficiaryName = decrypted.beneficiary.name || null;
            }

            reasonText = decrypted.reason || null;

        } catch (e) {
            
            if (row.beneficiary && typeof row.beneficiary === "object") {
                beneficiaryName = row.beneficiary.name || null;
            }

            if (typeof row.reason === "string") {
                reasonText = row.reason;
            }
        }

        return {
            id: row.id,
            group_id: row.group_id,
            amount_kobo: row.amount_kobo,

            beneficiary_name: beneficiaryName,
            reason: reasonText,

            status: row.status,
            requested_by: row.requested_by,
            created_at: row.created_at,
            executed_at: row.executed_at,

            approvals_required: row.approvals_required,
            approvals_count: Number(row.approvals_count)
        };
    });


    const countValues = [groupId];
    let countWhere = `WHERE group_id = $1`;

    if (status) {
        countValues.push(status);
        countWhere += ` AND status = $${countValues.length}`;
    }

    const countQ = `
        SELECT COUNT(*) AS total
        FROM withdrawal_request
        ${countWhere}
    `;

    const countRes = await pool.query(countQ, countValues);

    return {
        withdrawals,
        total: Number(countRes.rows[0].total),
        page,
        pageSize,
        totalPages: Math.ceil(Number(countRes.rows[0].total) / pageSize)
    };
};


exports.getDetail = async (withdrawalId, userId) => {
    
    const q = `
        SELECT 
            wr.id,
            wr.group_id,
            wr.amount_kobo,
            wr.beneficiary,
            wr.reason,
            wr.status,
            wr.requested_by,
            wr.expires_at,
            wr.created_at,
            wr.executed_at,
            u.name AS requester_name
        FROM withdrawal_request wr
        JOIN "user" u ON u.id = wr.requested_by
        WHERE wr.id = $1
    `;

    const wrRes = await pool.query(q, [withdrawalId]);
    if (wrRes.rows.length === 0) return null;

    let withdrawal = wrRes.rows[0];

    const memQ = `
        SELECT 1
        FROM group_membership
        WHERE group_id = $1 AND user_id = $2
        LIMIT 1
    `;
    const memRes = await pool.query(memQ, [withdrawal.group_id, userId]);

    if (memRes.rows.length === 0) {
        
        return { unauthorized: true };
    }

    let reasonEncrypted = null;

    if (withdrawal.reason) {
        try {
            const parsed = JSON.parse(withdrawal.reason);
            if (parsed?.encrypted) reasonEncrypted = parsed.encrypted;
        } catch (_) {}
    }

    const enc = {
        beneficiary: withdrawal.beneficiary?.encrypted,
        reason: reasonEncrypted
    };

    let decrypted;
    try {
        decrypted = decryptFields(enc, WITHDRAWAL_SECURE_FIELDS);
    } catch (e) {
        decrypted = {};
    }

    withdrawal.beneficiary = {
        name: decrypted?.beneficiary?.name || null
    };

    withdrawal.reason = decrypted?.reason || null;

    const approvalQ = `
        SELECT 
            a.id,
            a.created_at,
            u.name AS approver_name,
            u.id   AS approver_user_id
        FROM approval a
        JOIN "user" u ON u.id = a.approver_user_id
        WHERE a.withdrawal_id = $1
        ORDER BY a.created_at ASC
    `;
    const approvalRes = await pool.query(approvalQ, [withdrawalId]);

    withdrawal.approvals = approvalRes.rows;

    return withdrawal;
};


// exports.executeWithdrawal = async ({ withdrawalId, userId, pin }) => {
//   // 1. Pre-transaction PIN validation
//   if (!pin) {
//     const err = new Error('Transaction PIN is required.');
//     err.statusCode = 400;
//     throw err;
//   }

//   try {
//     await validateTransactionPin({ pin, userId });
//   } catch (pinErr) {
//     const err = new Error('Invalid or incorrect transaction PIN.');
//     err.statusCode = 400;
//     throw err;
//   }

//   const client = await pool.connect();

//   try {
//     await client.query('BEGIN');

//     // 2. Lock withdrawal request row
//     const lockQuery = `
//       SELECT 
//         wr.id,
//         wr.group_id,
//         wr.amount_kobo,
//         wr.status,
//         wr.executed_at,
//         wr.expires_at
//       FROM withdrawal_request wr
//       WHERE wr.id = $1
//       FOR UPDATE
//     `;
//     const lockRes = await client.query(lockQuery, [withdrawalId]);

//     if (lockRes.rowCount === 0) {
//       const err = new Error('Withdrawal request not found.');
//       err.statusCode = 404;
//       throw err;
//     }

//     const withdrawal = lockRes.rows[0];

//     // 3. Ensure status is APPROVED and not executed
//     if (withdrawal.status !== 'APPROVED') {
//       const err = new Error(`Withdrawal request cannot be executed (current status: ${withdrawal.status}).`);
//       err.statusCode = 400;
//       throw err;
//     }

//     if (withdrawal.executed_at !== null) {
//       const err = new Error('Withdrawal request has already been executed.');
//       err.statusCode = 400;
//       throw err;
//     }

//     // 4. Check expiration
//     if (withdrawal.expires_at && new Date(withdrawal.expires_at) < new Date()) {
//       const err = new Error('Withdrawal request has expired.');
//       err.statusCode = 400;
//       throw err;
//     }

//     // 5. Verify admin permission
//     const roleQuery = `
//       SELECT role_in_group
//       FROM group_membership
//       WHERE group_id = $1 AND user_id = $2 AND role_in_group IN ('OWNER', 'TREASURER')
//     `;
//     const roleRes = await client.query(roleQuery, [withdrawal.group_id, userId]);

//     if (roleRes.rowCount === 0) {
//       const err = new Error('Access denied. You do not have permission to execute this withdrawal.');
//       err.statusCode = 403;
//       throw err;
//     }

//     // 6. Lock single group account
//     const accountQuery = `
//       SELECT id 
//       FROM account 
//       WHERE group_id = $1 
//       FOR UPDATE
//     `;
//     const accountRes = await client.query(accountQuery, [withdrawal.group_id]);

//     if (accountRes.rowCount === 0) {
//       const err = new Error('No account found for this group wallet.');
//       err.statusCode = 400;
//       throw err;
//     }

//     if (accountRes.rowCount > 1) {
//       const err = new Error('Data integrity violation: Multiple accounts found for group.');
//       err.statusCode = 500;
//       throw err;
//     }

//     const accountId = accountRes.rows[0].id;
//     const withdrawalAmount = Number(withdrawal.amount_kobo);

//     // 7. Verify pre-execution balance from vw_group_balance
//     const preBalanceQuery = `SELECT balance_kobo FROM vw_group_balance WHERE group_id = $1`;
//     const preBalanceRes = await client.query(preBalanceQuery, [withdrawal.group_id]);
//     const previousBalance = preBalanceRes.rows[0] ? Number(preBalanceRes.rows[0].balance_kobo) : 0;

//     if (previousBalance < withdrawalAmount) {
//       const err = new Error(`Insufficient group balance. Available: ${previousBalance} kobo, Required: ${withdrawalAmount} kobo.`);
//       err.statusCode = 400;
//       throw err;
//     }

//     // 8. Single DEBIT ledger insertion
//     const reference = `WD-EXEC-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

//     await client.query(
//       `
//       INSERT INTO ledger_entry (
//         group_id, account_id, type, amount_kobo, currency, source, reference, user_id, simulated
//       ) VALUES ($1, $2, 'DEBIT', $3, 'NGN', 'payout', $4, $5, TRUE)
//       `,
//       [withdrawal.group_id, accountId, withdrawalAmount, reference, userId]
//     );

//     // 9. Re-query vw_group_balance within the same transaction to verify view calculation
//     const postBalanceRes = await client.query(preBalanceQuery, [withdrawal.group_id]);
//     const actualPostBalance = postBalanceRes.rows[0] ? Number(postBalanceRes.rows[0].balance_kobo) : 0;
//     const expectedPostBalance = previousBalance - withdrawalAmount;

//     if (actualPostBalance !== expectedPostBalance) {
//       const err = new Error(`Balance calculation discrepancy. Expected: ${expectedPostBalance}, Found: ${actualPostBalance}.`);
//       err.statusCode = 500;
//       throw err;
//     }

//     // 10. Update withdrawal audit attributes and capture exact DB timestamp via RETURNING
//     const updateRes = await client.query(
//       `
//       UPDATE withdrawal_request
//       SET 
//         executed_at = NOW(),
//         executed_by = $2,
//         reference = $3
//       WHERE id = $1
//       RETURNING executed_at, executed_by, reference
//       `,
//       [withdrawalId, userId, reference]
//     );

//     const auditData = updateRes.rows[0];

//     await client.query('COMMIT');

//     return {
//       success: true,
//       withdrawal_id: withdrawalId,
//       status: 'APPROVED',
//       is_executed: true,
//       amount_kobo: withdrawalAmount,
//       previous_balance_kobo: previousBalance,
//       new_balance_kobo: actualPostBalance,
//       reference: auditData.reference,
//       executed_by: auditData.executed_by,
//       executed_at: auditData.executed_at,
//     };
//   } catch (err) {
//     await client.query('ROLLBACK');
//     throw err;
//   } finally {
//     client.release();
//   }
// };



exports.executeWithdrawal = async ({ withdrawalId, userId, pin }) => {
  // 1. Pre-transaction PIN validation
  if (!pin) {
    const err = new Error('Transaction PIN is required.');
    err.statusCode = 400;
    throw err;
  }

  try {
    await validateTransactionPin({ pin, userId });
  } catch (pinErr) {
    const err = new Error('Invalid or incorrect transaction PIN.');
    err.statusCode = 400;
    throw err;
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // 2. Lock withdrawal request row
    const lockQuery = `
      SELECT 
        wr.id,
        wr.group_id,
        wr.amount_kobo,
        wr.status,
        wr.executed_at,
        wr.expires_at
      FROM withdrawal_request wr
      WHERE wr.id = $1
      FOR UPDATE
    `;
    const lockRes = await client.query(lockQuery, [withdrawalId]);

    if (lockRes.rowCount === 0) {
      const err = new Error('Withdrawal request not found.');
      err.statusCode = 404;
      throw err;
    }

    const withdrawal = lockRes.rows[0];

    // 3. Ensure status is APPROVED and not executed
    if (withdrawal.status !== 'APPROVED') {
      const err = new Error(`Withdrawal request cannot be executed (current status: ${withdrawal.status}).`);
      err.statusCode = 400;
      throw err;
    }

    if (withdrawal.executed_at !== null) {
      const err = new Error('Withdrawal request has already been executed.');
      err.statusCode = 400;
      throw err;
    }

    // 4. Check expiration
    if (withdrawal.expires_at && new Date(withdrawal.expires_at) < new Date()) {
      const err = new Error('Withdrawal request has expired.');
      err.statusCode = 400;
      throw err;
    }

    // 5. Verify admin permission
    const roleQuery = `
      SELECT role_in_group
      FROM group_membership
      WHERE group_id = $1 AND user_id = $2 AND role_in_group IN ('OWNER', 'TREASURER')
    `;
    const roleRes = await client.query(roleQuery, [withdrawal.group_id, userId]);

    if (roleRes.rowCount === 0) {
      const err = new Error('Access denied. You do not have permission to execute this withdrawal.');
      err.statusCode = 403;
      throw err;
    }

    // 6. Lock single group account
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
    const withdrawalAmount = Number(withdrawal.amount_kobo);

    // 7. Verify pre-execution balance from vw_group_balance
    const preBalanceQuery = `SELECT balance_kobo FROM vw_group_balance WHERE group_id = $1`;
    const preBalanceRes = await client.query(preBalanceQuery, [withdrawal.group_id]);
    const previousBalance = preBalanceRes.rows[0] ? Number(preBalanceRes.rows[0].balance_kobo) : 0;

    if (previousBalance < withdrawalAmount) {
      const err = new Error(`Insufficient group balance. Available: ${previousBalance} kobo, Required: ${withdrawalAmount} kobo.`);
      err.statusCode = 400;
      throw err;
    }

    // 8. Single DEBIT ledger insertion (using UUID v4)
    const reference = `WD-EXEC-${Date.now()}-${uuidv4()}`;

    await client.query(
      `
      INSERT INTO ledger_entry (
        group_id, account_id, type, amount_kobo, currency, source, reference, user_id, simulated
      ) VALUES ($1, $2, 'DEBIT', $3, 'NGN', 'payout', $4, $5, TRUE)
      `,
      [withdrawal.group_id, accountId, withdrawalAmount, reference, userId]
    );

    // 9. Re-query vw_group_balance within the same transaction to verify view calculation
    const postBalanceRes = await client.query(preBalanceQuery, [withdrawal.group_id]);
    const actualPostBalance = postBalanceRes.rows[0] ? Number(postBalanceRes.rows[0].balance_kobo) : 0;
    const expectedPostBalance = previousBalance - withdrawalAmount;

    if (actualPostBalance !== expectedPostBalance) {
      const err = new Error(`Balance calculation discrepancy. Expected: ${expectedPostBalance}, Found: ${actualPostBalance}.`);
      err.statusCode = 500;
      throw err;
    }

    // 10. Update withdrawal audit attributes and capture exact DB timestamp via RETURNING
    const updateRes = await client.query(
      `
      UPDATE withdrawal_request
      SET 
        executed_at = NOW(),
        executed_by = $2,
        reference = $3
      WHERE id = $1
      RETURNING executed_at, executed_by, reference
      `,
      [withdrawalId, userId, reference]
    );

    const auditData = updateRes.rows[0];

    await client.query('COMMIT');

    return {
      success: true,
      withdrawal_id: withdrawalId,
      status: 'APPROVED',
      is_executed: true,
      amount_kobo: withdrawalAmount,
      previous_balance_kobo: previousBalance,
      new_balance_kobo: actualPostBalance,
      reference: auditData.reference,
      executed_by: auditData.executed_by,
      executed_at: auditData.executed_at,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};