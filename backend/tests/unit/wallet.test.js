const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../../src/config/db');
const provider = require('../../src/services/paymentService');
let payment;
provider.verifyPaystackReference = async () => payment;
const { reconcile } = require('../../src/services/walletService');
const { kobo } = require('../../src/lib/money');

test('uses exact minor units and rejects sub-kobo amounts', () => {
  assert.equal(kobo('10.01') - kobo('9.99'), 2);
  for (const bad of ['-1', '0.001', '1e3', NaN]) assert.throws(() => kobo(bad));
});

test('unknown references and other accounts cannot use a receipt', async t => {
  t.mock.method(db, 'query', async () => ({ rows: [{ user_id: 'owner' }] }));
  await assert.rejects(reconcile('order', 'other'), /not found/);
  await assert.rejects(reconcile('', 'owner'), /reference/);
});

test('duplicate confirmations return the stored outcome without a second credit', async t => {
  const previous = { user_id: 'owner', status: 'completed', receipt: { creditId: 'one' } };
  t.mock.method(db, 'query', async () => ({ rows: [previous] }));
  assert.equal((await reconcile('order', 'owner')).creditId, 'one');
});

test('provider mismatches roll back before a ledger write', async t => {
  const queries = [];
  t.mock.method(db, 'getClient', async () => ({ query: async sql => queries.push(sql), release() {} }));
  t.mock.method(db, 'query', async sql => {
    assert.match(sql, /^SELECT .*payment_intents/);
    return { rows: [{ user_id:'owner', amount_kobo:101, currency:'NGN', status:'pending' }] };
  });
  for (const mismatch of [{ currency:'USD' }, { amountKobo:100 }, { reference:'other' }]) {
    payment = { reference:'order', currency:'NGN', amountKobo:101, ...mismatch };
    await assert.rejects(reconcile('order','owner'), /reconciled/);
    assert.equal(queries.at(-1), 'ROLLBACK');
  }
});
