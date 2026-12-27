const express = require('express');
const router = express.Router();
const { authenticate } = require('../../middleware/auth');
const { confirmPayment } = require('../../services/walletService');
// POST /api/v1/customer/wallet/topup (verify a gateway payment, then credit)
router.post('/wallet/topup', authenticate, confirmPayment);

module.exports = router;
