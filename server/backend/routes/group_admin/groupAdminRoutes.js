const express = require('express');
const router = express.Router();
const { ensureAuth } = require('../../middlewares/auth/ensureAuth');
const { addAdminMember, fetchDeposits, fetchWithdrawals, adminCheck, approveWithdrawal, rejectWithdrawal } = require('../../controllers/group_admin/groupAdminController');

router.post('/groups/:groupId/members/admin', ensureAuth, addAdminMember);
router.get('/all-deposits', ensureAuth, fetchDeposits);
router.get('/all-withdrawals', ensureAuth, fetchWithdrawals);
router.get('/check-admin', ensureAuth, adminCheck);
router.post('/withdrawals/:id/approve', ensureAuth, approveWithdrawal);
router.post('/withdrawals/:id/reject', ensureAuth, rejectWithdrawal);
 
module.exports = router;