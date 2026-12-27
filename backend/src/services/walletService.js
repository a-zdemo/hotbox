const db = require('../config/db');
const { verifyPaystackReference } = require('./paymentService');
const { purchase, PurchaseError } = require('./purchaseService');
const { kobo } = require('../lib/money');

async function findIntent(reference, owner, lock = false) {
  const { rows } = await db.query('SELECT * FROM payment_intents WHERE reference = $1' +
    (lock ? ' FOR UPDATE' : ''), [reference]);
  if (!rows[0] || (owner !== undefined && owner !== rows[0].user_id))
    throw new PurchaseError(404, { error: 'Payment not found for this account.' });
  return rows[0];
}

function receipt(intent) {
  return { reference: intent.reference, purpose: intent.purpose, status: intent.status, ...intent.receipt };
}

// Verification runs outside the transaction. Concurrent webhook and browser
// notifications serialize on the intent before touching a wallet.
async function credit(intent, reference, payment) {
  if (payment.reference !== reference || payment.currency !== intent.currency ||
      !Number.isSafeInteger(payment.amountKobo) || payment.amountKobo !== Number(intent.amount_kobo))
    throw new PurchaseError(409, { error: 'Payment details could not be reconciled. Contact support.' });

  await db.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [intent.user_id]);
  await db.query('INSERT INTO wallets (user_id, balance_ngn, ledger_balance_ngn) VALUES ($1, 0, 0) ON CONFLICT (user_id) DO NOTHING', [intent.user_id]);
  const wallet = (await db.query('SELECT * FROM wallets WHERE user_id = $1 FOR UPDATE', [intent.user_id])).rows[0];
  const before = kobo(wallet.balance_ngn);
  const balance = (before + payment.amountKobo) / 100;
  const amount = payment.amountKobo / 100;
  await db.query('UPDATE wallets SET balance_ngn = $1, ledger_balance_ngn = ledger_balance_ngn + $3, updated_at = now() WHERE id = $2',
    [balance, wallet.id, amount]);
  const txn = (await db.query(
    `INSERT INTO transactions (wallet_id, transaction_type, amount_ngn, net_amount_ngn,
      balance_before_ngn, balance_after_ngn, reference, payment_gateway, gateway_reference, status)
     VALUES ($1, 'WALLET_TOPUP', $2, $2, $3, $4, $5, 'PAYSTACK', $6, 'COMPLETED') RETURNING id`,
    [wallet.id, amount, before / 100, balance, 'TOPUP-' + reference, reference])).rows[0];
  const result = { creditId: txn.id, amount, newBalance: balance };
  return (await db.query(
    `UPDATE payment_intents SET credit_id = $2, receipt = $3, credited_at = now(),
      status = CASE WHEN purpose = 'wallet' THEN 'completed' ELSE 'credited' END,
      completed_at = CASE WHEN purpose = 'wallet' THEN now() END
     WHERE reference = $1 RETURNING *`, [reference, txn.id, JSON.stringify(result)])).rows[0];
}

// Called while holding the intent lock. The debit, order and completion
// marker succeed together, even when the client loses its response.
async function fulfil(client, intent, reference) {
  const user = (await db.query("SELECT id, name, phone, role, postcode FROM users WHERE id = $1 AND status = 'active' FOR UPDATE", [intent.user_id])).rows[0];
  if (!user) throw new PurchaseError(409, { error: 'Account unavailable.' });
  const data = await purchase(intent.purpose, user, intent.draft, client);
  const result = { ...intent.receipt, message: data.message, newBalance: data.newBalance ?? intent.receipt.newBalance,
    trackingCode: data.shipment?.tracking_code, boxNumber: data.boxNumber, purchaseReference: data.reference };
  delete result.reason;
  const saved = (await db.query(
    `UPDATE payment_intents SET status = 'completed', completed_at = now(), receipt = $2, draft = NULL
     WHERE reference = $1 RETURNING *`, [reference, JSON.stringify(result)])).rows[0];
  return receipt(saved);
}

async function reconcile(reference, owner, retry = false) {
  if (typeof reference !== 'string' || !reference || reference.length > 100)
    throw new PurchaseError(400, { error: 'A payment reference is required.' });
  const initial = await findIntent(reference, owner);
  if (initial.status === 'completed' || (initial.status === 'credited' && !retry)) return receipt(initial);
  const payment = initial.status === 'pending' ? await verifyPaystackReference(reference) : null;

  // Keep the intent locked until either completion or a durable pending
  // receipt is committed. A competing callback must never see a transient credit.
  return db.transaction(async client => {
    let intent = await findIntent(reference, owner, true);
    if (intent.status === 'completed' || (intent.status === 'credited' && !retry)) return receipt(intent);
    if (intent.status === 'pending') intent = await credit(intent, reference, payment);
    if (intent.status !== 'credited') return receipt(intent);

    await client.query('SAVEPOINT purchase_attempt');
    try {
      return await fulfil(client, intent, reference);
    } catch (err) {
      // Keep the verified funds available if only the purchase failed.
      await client.query('ROLLBACK TO SAVEPOINT purchase_attempt');
      const reason = err instanceof PurchaseError ? err.message : 'Service confirmation pending.';
      const saved = await client.query(
        'UPDATE payment_intents SET receipt = $2 WHERE reference = $1 RETURNING *',
        [reference, JSON.stringify({ ...intent.receipt, reason })]);
      return receipt(saved.rows[0]);
    }
  });
}

async function confirmPayment(req, res) {
  try {
    const result = await reconcile(req.body.gatewayReference, req.user.id, req.body.retry === true);
    res.status(result.status === 'completed' ? 200 : 202).json(result);
  } catch (error) {
    if (error instanceof PurchaseError) return res.status(error.status).json(error.details);
    res.status(503).json({ error: 'Payment confirmation unavailable.' });
  }
}

module.exports = { reconcile, confirmPayment, receipt };
