const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { migrate } = require('../../scripts/migrate');
const db = require('../../src/config/db');
const provider = require('../../src/services/paymentService');
require('../../src/services/postcodeService').resolvePostcode = async postcode => ({ postcode });
const { updateProfile } = require('../../src/services/profileService');
const { bookingSchema } = require('../../src/middleware/validate');

if (process.env.NODE_ENV !== 'test' || !['127.0.0.1','localhost'].includes(new URL(process.env.DATABASE_URL).hostname))
  throw new Error('Use a disposable localhost PostgreSQL instance');

const query = (...args) => db.query(...args);
const one = async (...args) => (await query(...args)).rows[0];
const owner = randomUUID();
const payer = randomUUID();
const phone = n => '080' + String(n).padStart(8, '0');
const draft = bookingSchema.parse({
  senderName:'Test Sender', senderPhone:phone(1), senderPostcode:'FC-01-A03-FK-01', senderAddressText:'Origin',
  recipientName:'Test Recipient', recipientPhone:phone(2), recipientPostcode:'FC-01-A03-FK-02',
  recipientAddressText:'Destination', size:'small'
});
const original = provider.verifyPaystackReference;
provider.verifyPaystackReference = async reference => ({
  status:'success', reference, currency:'NGN', amountKobo:500001, customerEmail:'payer@example.invalid'
});
const { reconcile } = require('../../src/services/walletService');
after(async () => { provider.verifyPaystackReference = original; await db.pool.end(); });

async function intent(kind) {
  const reference = randomUUID();
  await query(`INSERT INTO payment_intents(reference, user_id, amount_kobo, purpose, draft)
    VALUES ($1, $2, 500001, $3, $4)`, [reference, owner, kind, kind === 'booking' ? draft : null]);
  return reference;
}

test('migrations, payment delivery and recovery', async t => {
  const client = await db.getClient();
  try {
    assert.equal((await client.query("SELECT to_regclass('public.users') AS existing")).rows[0].existing, null);
    await client.query('CREATE SCHEMA storage; CREATE TABLE storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[])');
    assert.equal((await migrate(client, { through: 19 })).length, 19);
    await client.query("INSERT INTO users(id,role,name,phone,email) VALUES ($1,'courier_company','Test Partner',$2,'payer@example.invalid')", [payer, phone(2)]);
    assert.equal((await migrate(client, { through: 22 })).length, 3);
    await t.test('direct access to Hotbox is denied while backend writes remain available', async () => {
      await client.query(`
        CREATE TABLE support_tickets (id uuid PRIMARY KEY);
        GRANT ALL ON users, shipments, support_tickets, hosts, parcels, parcel_events TO PUBLIC;
        GRANT ALL ON SEQUENCE hub_application_ref_seq, digital_box_number_seq TO PUBLIC;
      `);
      assert.deepEqual(await migrate(client), ['23_backend_only_access.sql']);
      const unprotected = await client.query(`
        SELECT relname FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r','p') AND NOT relrowsecurity
      `);
      assert.deepEqual(unprotected.rows, []);
      const grants = await client.query(`
        SELECT c.relname, a.privilege_type FROM pg_class c
        CROSS JOIN LATERAL aclexplode(c.relacl) a
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p','v','S')
          AND (a.grantee = 0 OR a.grantee IN (SELECT oid FROM pg_roles WHERE rolname IN ('anon','authenticated')))
      `);
      assert.deepEqual(grants.rows, []);
    });
    assert.deepEqual(await migrate(client), []);
  } finally { client.release(); }
  assert.equal((await one('SELECT role FROM users WHERE id=$1',[payer])).role, 'logistics_partner');
  await query("INSERT INTO users(id,role,name,phone,postcode) VALUES ($1,'customer','Test Customer',$2,'FC-01-A03-FK-01')",[owner,phone(1)]);
  for (const order of ['webhook first','browser first','concurrent']) {
    await t.test(order, async () => {
      const ref = await intent('booking');
      const webhook = () => reconcile(ref);
      const browser = () => reconcile(ref,owner);
      const [a,b] = order === 'concurrent' ? await Promise.all([browser(),webhook()]) :
        order === 'webhook first' ? [await webhook(),await browser()] : [await browser(),await webhook()];
      assert.equal(a.status,'completed');
      assert.deepEqual(a,b);
      assert.deepEqual(await browser(),a);
      await assert.rejects(reconcile(ref,payer), /not found/);
      const row = await one(`SELECT w.user_id, t.amount_ngn FROM transactions t JOIN wallets w ON t.wallet_id=w.id WHERE gateway_reference=$1`,[ref]);
      assert.equal(row.user_id,owner);
      assert.equal(row.amount_ngn,'5000.01');
    });
  }
  assert.equal((await one('SELECT count(*)::int AS n FROM shipments')).n,3);
  assert.equal((await one('SELECT balance_ngn FROM wallets WHERE user_id=$1',[owner])).balance_ngn, '11400.03');
  // Available and ledger balances may differ when funds are on hold.
  await query('UPDATE wallets SET ledger_balance_ngn=balance_ngn+10 WHERE user_id=$1', [owner]);
  const activation = await intent('activateDigitalBox');
  const pending = await Promise.all([reconcile(activation,owner), reconcile(activation), reconcile(activation,owner)]);
  assert.equal(pending[0].status, 'credited');
  assert.deepEqual(pending[0], pending[1]);
  assert.deepEqual(pending[0], pending[2]);
  await query("INSERT INTO proof_of_address_certificates (user_id,certificate_serial,expires_at) VALUES ($1,'sample',now()+interval '1 year')",[owner]);
  assert.equal((await reconcile(activation,owner)).status,'credited');
  const completed = await reconcile(activation,owner,true);
  assert.equal(completed.status,'completed');
  assert.equal(completed.reason, undefined);
  assert.deepEqual(await reconcile(activation,owner,true),completed);
  for (const kind of ['renewDigitalBox','requestGroundTruth','riderRegistrationFee']) {
    if (kind === 'riderRegistrationFee') {
      await query("UPDATE users SET role='rider' WHERE id=$1",[owner]);
      await query("INSERT INTO riders(user_id) VALUES ($1)",[owner]);
      await query(`UPDATE system_settings SET setting_value='{"registration_fee_ngn":2500}' WHERE setting_key='rider_registration_fees'`);
    }
    const ref = await intent(kind);
    const first = await reconcile(ref,owner);
    assert.equal(first.status,'completed',kind + ' ' + (first.reason || ''));
    assert.deepEqual(await reconcile(ref,owner,true),first);
  }
  assert.equal((await one("SELECT count(*)::int AS n FROM transactions WHERE transaction_type='WALLET_TOPUP'")).n,7);
  assert.equal((await one('SELECT ledger_balance_ngn - balance_ngn AS held FROM wallets WHERE user_id=$1', [owner])).held, '10.00');
  await t.test('checkout, signed webhook and repeated browser receipt over HTTP', async ctx => {
    const { createHmac } = require('node:crypto');
    const { once } = require('node:events');
    process.env.PAYSTACK_SECRET_KEY = randomUUID();
    process.env.APP_BASE_URL = 'https://checkout.example';
    ctx.mock.method(provider, 'initializePaystackTransaction', async ({ reference, metadata }) => {
      const record = await one('SELECT user_id, amount_kobo FROM payment_intents WHERE reference=$1', [reference]);
      assert.equal(record.user_id, owner);
      assert.equal(metadata.userId, owner);
      assert.equal(Number(record.amount_kobo), 500001);
      return { reference, authorizationUrl: 'https://checkout.example/start' };
    });
    const server = require('../../src/index').listen(0, '127.0.0.1');
    ctx.after(() => server.close());
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port + '/api/v1/';
    const post = (path, body, headers) => fetch(base + path, {
      method: 'POST', body, headers: { 'Content-Type': 'application/json', ...headers }
    });
    const browser = { 'x-user-id': owner, 'X-Hotbox-Client': 'web', Origin: process.env.APP_BASE_URL };
    await ctx.test('verification consumes one current code under concurrent submission', async () => {
      const otp = require('node:crypto').randomInt(100000, 1000000).toString();
      const verify = () => post('customer/verify-contact', JSON.stringify({ type: 'phone', otp }), browser);
      await query(`INSERT INTO verification_codes(user_id,contact_type,contact_value,code,expires_at)
        VALUES ($1,'phone',$2,$3,now()+interval '10 minutes'),
               ($1,'phone',$4,$3,now()-interval '1 minute')`, [owner, phone(2), otp, phone(1)]);
      assert.equal((await verify()).status, 400);
      await query(`INSERT INTO verification_codes(user_id,contact_type,contact_value,code,expires_at)
        VALUES ($1,'phone',$2,$3,now()+interval '10 minutes')`, [owner, phone(1), otp]);
      const attempts = await Promise.all([verify(), verify()]);
      assert.deepEqual(attempts.map(r => r.status).sort(), [200, 400]);
      assert.equal((await verify()).status, 400);
      assert.equal((await one('SELECT is_phone_verified FROM users WHERE id=$1', [owner])).is_phone_verified, true);
      assert.equal((await one('SELECT count(*)::int AS n FROM verification_codes WHERE is_used')).n, 1);
    });
    const checkout = await post('payments/checkout', JSON.stringify({
      amountNgn: '5000.01', email: 'payer@example.invalid'
    }), browser);
    assert.equal(checkout.status, 200);
    const { reference } = await checkout.json();
    const event = JSON.stringify({ event: 'charge.success', data: { reference } }, null, 2);
    const signature = createHmac('sha512', process.env.PAYSTACK_SECRET_KEY).update(event).digest('hex');
    const response = await post('payments/webhooks/paystack', event, { 'x-paystack-signature': signature });
    assert.equal(response.status, 200);
    const confirm = async () => {
      const result = await post('wallets/topup', JSON.stringify({ gatewayReference: reference }), browser);
      assert.equal(result.status, 200);
      return result.json();
    };
    const receipt = await confirm();
    assert.equal(receipt.status, 'completed');
    assert.equal(receipt.reference, reference);
    assert.deepEqual(await confirm(), receipt);
    assert.equal((await one('SELECT count(*)::int AS n FROM transactions WHERE gateway_reference=$1',[reference])).n,1);
  });
  // A late failure must undo both user and forwarding writes.
  await query("UPDATE users SET postcode='FC-01-A03-FK-02' WHERE id=$1",[payer]);
  await query("ALTER TABLE notifications ADD CONSTRAINT test_failure CHECK (title <> 'Delivery address updated')");
  await assert.rejects(updateProfile(payer,{postcode:'FC-01-A03-FK-01'}),/test_failure/);
  assert.equal((await one('SELECT postcode FROM users WHERE id=$1',[payer])).postcode,'FC-01-A03-FK-02');
  assert.equal((await one('SELECT count(*)::int AS n FROM shipments WHERE recipient_postcode=$1',['FC-01-A03-FK-02'])).n,3);
});
