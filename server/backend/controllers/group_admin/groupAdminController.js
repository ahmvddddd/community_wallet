// groupAdminController.js
const { addAdminMember, checkUser, fetchDeposits, fetchWithdrawals, approveWithdrawal, rejectWithdrawal } = require('../../models/group_admin/groupAdminModel');


exports.addAdminMember = async (req, res, next) => {
  try {
    const requestingUserId = req.user.id;
    const { groupId } = req.params;
    const { targetUserId, role = 'TREASURER' } = req.body;

    if (!groupId || !targetUserId) {
      return res.status(400).json({
        message: 'Both groupId and targetUserId are required.',
      });
    }

    // Validate schema role constraints ('TREASURER' or 'OWNER')
    if (!['TREASURER', 'OWNER'].includes(role)) {
      return res.status(400).json({
        message: "Invalid admin role. Must be 'TREASURER' or 'OWNER'.",
      });
    }

    const newAdmin = await addAdminMember({
      groupId,
      targetUserId,
      requestingUserId,
      role,
    });

    return res.status(200).json({
      success: true,
      message: `User assigned as ${role} successfully.`,
      data: newAdmin,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ message: err.message });
    }
    next(err);
  }
};

exports.fetchDeposits = async (req, res, next) => {
  try {
    const userId = req.user.id;

    const isAdmin = await checkUser(userId);

    if (!isAdmin) {
      return res.status(403).json({
        message: 'Access denied. Admin privileges required.',
      });
    }

    const deposits = await fetchDeposits(userId);

    return res.status(200).json({
      success: true,
      data: deposits.rows,
    });
  } catch (err) {
    next(err);
  }
};

exports.fetchWithdrawals = async (req, res, next) => {
  try {
    const userId = req.user.id;

    const isAdmin = await checkUser(userId);
    if (!isAdmin) {
      return res.status(403).json({
        message: 'Access denied. Admin privileges required.',
      });
    }

    const limit = Number(req.query.limit) || 20;
    const offset = Number(req.query.offset) || 0;

    const withdrawals = await fetchWithdrawals(userId, { limit, offset });

    return res.status(200).json({
      success: true,
      data: withdrawals.rows,
      pagination: {
        limit,
        offset,
        count: withdrawals.rowCount,
      },
    });
  } catch (err) {
    next(err);
  }
};


exports.adminCheck = async (req, res) => {
  try {
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({
        message: 'Unauthorized: user not authenticated',
      });
    }

    const hasAdminRole = await checkUser(userId);

    if (!hasAdminRole) {
      return res.status(403).json({
        message: 'Access denied. Admin privileges required.',
      });
    }

    return res.status(200).json({
      isAdmin: true,
    });
  } catch (error) {
    console.error('Error checking admin status:', error);
    return res.status(500).json({
      message: 'Internal server error',
    });
  }
};

exports.approveWithdrawal = async (req, res, next) => {
  try {
    const userId = req.user.id;
    const withdrawalId = req.params.id;

    const result = await approveWithdrawal(withdrawalId, userId);

    return res.status(200).json({
      success: true,
      message: result.is_finalized
        ? 'Withdrawal request approved and finalized.'
        : 'Withdrawal approval recorded.',
      data: result,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ message: err.message });
    }
    next(err);
  }
};

exports.rejectWithdrawal = async (req, res, next) => {
  try {
    const userId = req.user.id;
    const withdrawalId = req.params.id;
    const { reason } = req.body;

    const result = await rejectWithdrawal(withdrawalId, userId, reason);

    return res.status(200).json({
      success: true,
      message: 'Withdrawal request rejected successfully.',
      data: result,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ message: err.message });
    }
    next(err);
  }
};