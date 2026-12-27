const express = require('express');
const router = express.Router();
const db = require('../config/db');
const { kobo } = require('../lib/money');
const { bookingSchema } = require('../middleware/validate');
const { actions } = require('../services/purchaseService');
const { reconcile, receipt } = require('../services/walletService');
const {
  verifyPaystackSignature,
  initializePaystackTransaction,
  buildGatewayReference
} = require('../services/paymentService');
const { authenticate } = require('../middleware/auth');

// GET /api/v1/payments/config - client config for the payment gateway.
// The secret key never leaves the server; only the public key is exposed here.
router.get('/config', (req, res) => {
  const publicKey = process.env.PAYSTACK_PUBLIC_KEY || '';
  const secretKey = process.env.PAYSTACK_SECRET_KEY || '';

  res.json({
    provider: 'paystack',
    enabled: Boolean(publicKey && secretKey),
    publicKey
  });
});

// POST /api/v1/payments/checkout - start a hosted Paystack checkout.
// The customer is redirected to Paystack's hosted page and back to the app,
// so the browser never loads an external popup script.
router.post('/checkout', authenticate, async (req, res) => {
  const email = String((req.body && req.body.email) || req.user.email || '').trim();
  let amountKobo;
  try { amountKobo = kobo(req.body.amountNgn); } catch { amountKobo = 0; }
  const purpose = req.body.resume?.kind ?? 'wallet';
  if (typeof purpose !== 'string' || (purpose !== 'wallet' && !Object.hasOwn(actions, purpose)))
    return res.status(400).json({ error: 'Unsupported checkout purpose.' });
  const booking = purpose === 'booking' && bookingSchema.safeParse(req.body.resume?.draft);
  if (booking && !booking.success) return res.status(400).json({ error: 'Invalid booking details.' });
  if (!email.includes('@') || amountKobo < 1 || amountKobo > 9999999999)
    return res.status(400).json({ error: 'Provide a valid payment amount and email.' });

  const reference = buildGatewayReference('HBX');
  const baseUrl = (process.env.APP_BASE_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
  if (!baseUrl || (process.env.NODE_ENV === 'production' && !baseUrl.startsWith('https://')))
    return res.status(503).json({ error: 'Checkout unavailable.' });
  try {
    await db.query(
      `INSERT INTO payment_intents (reference, user_id, amount_kobo, purpose, draft)
       VALUES ($1,$2,$3,$4,$5)`,
      [reference, req.user.id, amountKobo, purpose, booking ? JSON.stringify(booking.data) : null]);
    const result = await initializePaystackTransaction({
      email, amountNgn: amountKobo / 100, reference, returnUrl: baseUrl + '/?payment=success',
      metadata: { userId: req.user.id, purpose }
    });
    if (result.reference !== reference) throw new Error('Unexpected checkout reference');
    return res.json({ reference, authorizationUrl: result.authorizationUrl });
  } catch {
    return res.status(502).json({ error: 'Could not start checkout. Please try again.' });
  }
});

router.get('/receipts', authenticate, async (req, res, next) => {
  try {
    const result = await db.query(
      `SELECT reference, purpose, status, receipt FROM payment_intents
       WHERE user_id = $1 AND status = 'credited' ORDER BY created_at DESC LIMIT 20`, [req.user.id]);
    res.json({ receipts: result.rows.map(receipt) });
  } catch (err) { next(err); }
});

// POST /api/v1/payments/webhooks/paystack - server-to-server payment confirmation.
// Paystack signs the raw request body with the secret key; the signature is
// checked before any wallet is credited.
router.post('/webhooks/paystack', async (req, res) => {
  const signature = req.get('x-paystack-signature') || '';
  const rawBody = req.rawBody || Buffer.from(JSON.stringify(req.body || {}));

  const signatureMatches = verifyPaystackSignature({
    rawBody,
    signature,
    secret: process.env.PAYSTACK_SECRET_KEY || ''
  });

  if (!signatureMatches) {
    return res.status(401).json({ error: 'Invalid webhook signature.' });
  }

  const event = req.body || {};
  const reference = event && event.data ? event.data.reference : null;
  const confirmedEvents = ['charge.success', 'transaction.success'];

  if (!reference || confirmedEvents.indexOf(event.event) === -1) {
    return res.json({ received: true, credited: false });
  }

  try {
    await reconcile(reference);
    return res.json({ received: true });
  } catch (err) {
    return res.status(503).json({ received: false });
  }
});

module.exports = router;