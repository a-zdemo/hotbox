const { test, beforeEach, afterEach } = require('node:test');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const db = require('../../src/config/db');
const notify = require('../../src/services/notificationService');
const email = 'person@example.invalid';
const phone = '08000000001';
const mail = { to: email, subject: 'Test notice', text: 'Parcel notice' };
const sms = { phone, message: 'Parcel notice' };
const envKeys = /^(SMTP_|GMAIL_|TWILIO_|TERMII_|RESEND_)/;
const original = Object.fromEntries(Object.entries(process.env).filter(([key]) => envKeys.test(key)));
function clearProviders() {
  for (const k of Object.keys(process.env)) if (envKeys.test(k)) delete process.env[k];
}
beforeEach(clearProviders);
afterEach(() => { clearProviders(); Object.assign(process.env, original); });

function transport(t, status = 202) {
  const requests = [];
  t.mock.method(require('node:https'), 'request', (url, options, receive) => {
    const req = new EventEmitter();
    req.write = data => requests.push({ host: new URL(url).hostname, data, method: options.method });
    req.destroy = () => {};
    req.end = () => {
      if (!status) return req.emit('timeout');
      const res = Object.assign(new EventEmitter(), { statusCode: status });
      receive(res);
      res.emit('data', JSON.stringify({ id: 'receipt', sid: 'local', message: 'fixture' }));
      res.emit('end');
    };
    return req;
  });
  return requests;
}

test('SMTP sends both verification and service messages to the requested address', async t => {
  Object.assign(process.env, { SMTP_HOST: 'test.invalid', SMTP_USER: email, SMTP_PASS: randomUUID() });
  const out = [];
  t.mock.method(require('nodemailer'), 'createTransport', () => ({ sendMail: async m => out.push(m) }));
  assert.equal((await notify.sendEmailOtp(email, '000000')).provider, 'SMTP');
  assert.ok((await notify.sendEmailNotification(mail)).delivered);
  assert.deepEqual(out.map(m => m.to), [email, email]);
});

for (const status of [202, 403, 0]) {
  test('delivery flags reflect provider response ' + (status || 'timeout'), async t => {
    const requests = transport(t, status);
    Object.assign(process.env, { RESEND_API_KEY: randomUUID(), TWILIO_ACCOUNT_SID: randomUUID(),
      TWILIO_AUTH_TOKEN: randomUUID(), TWILIO_MESSAGING_SERVICE_SID: randomUUID() });
    const results = [
      await notify.sendEmailOtp(email, '000000'), await notify.sendEmailNotification(mail),
      await notify.sendSmsOtp(phone, '000000'), await notify.sendSmsNotification(sms)
    ];
    assert.equal(requests.length, 4);
    assert.ok(requests.every(q => q.method === 'POST'));
    assert.ok(requests[2].data.includes('MessagingServiceSid'));
    for (const result of results) assert.equal(Boolean(result.delivered), status === 202);
  });
}

for (const funded of [true, false]) {
  test('dual-party forwarding respects ' + (funded ? 'funded alerts' : 'insufficient balance'), async t => {
    const requests = transport(t);
    Object.assign(process.env, { TERMII_API_KEY: randomUUID(), TERMII_DEVICE_ID: randomUUID(),
      RESEND_API_KEY: randomUUID() });
    const writes = [];
    t.mock.method(db, 'query', async sql => {
      if (/INSERT INTO|UPDATE wallets/.test(sql)) writes.push(sql);
      return { rows: [{ id: randomUUID(), phone, email, name: 'Resident', balance_ngn: funded ? '1500' : '0',
        notification_preferences: { inapp: true, email: true, sms: true, whatsapp: true } }] };
    });
    const report = await notify.dispatchDualPartyRerouteAlert({
      shipment: { id: randomUUID(), tracking_code: 'TEST', sender_id: randomUUID(), recipient_phone: phone,
        recipient_email: email, sender_phone: phone, sender_email: email },
      oldPostcode: 'OLD', newPostcode: 'NEW', reason: 'Moved', reroutedBy: 'Resident'
    });
    assert.equal(report.trackingCode, 'TEST');
    for (const side of [report.sender, report.recipient]) {
      assert.equal(side.channels.sms.status, funded ? 'DELIVERED' : 'SKIPPED_INSUFFICIENT_FUNDS');
      assert.equal(side.totalFeeNgn > 0, funded);
    }
    assert.equal(writes.filter(sql => /INSERT INTO transactions/.test(sql)).length, funded ? 4 : 0);
    assert.equal(requests.length, funded ? 6 : 2);
  });
}
test('secondary SMS provider accepts messages and codes, free channels need no wallet', async t => {
  const requests = transport(t);
  process.env.TERMII_API_KEY = randomUUID();
  assert.ok((await notify.sendSmsOtp(phone, '000000')).delivered);
  assert.ok((await notify.sendSmsNotification(sms)).delivered);
  assert.equal(requests.length, 2);
  assert.equal((await notify.deductAlertFee(null, null, 'email', 0)).fee, 0);
});

test('no sender or recipient contact means no fee or provider request', async t => {
  const requests = transport(t);
  const query = t.mock.method(db, 'query', async () => ({ rows: [] }));
  await assert.rejects(notify.dispatchDualPartyRerouteAlert({}), /Shipment details/);
  const result = await notify.dispatchDualPartyRerouteAlert({ shipment: { id: randomUUID() } });
  assert.equal(result.sender.totalFeeNgn + result.recipient.totalFeeNgn, 0);
  assert.equal(requests.length, 0);
  assert.equal(query.mock.callCount(), 0);
});
test('alerts can use a sender telephone lookup with channels disabled', async t => {
  const requests = transport(t);
  const user = { id: randomUUID(), name: 'Sender', phone, email,
    notification_preferences: { sms: false, inapp: false, whatsapp: false, email: false } };
  const query = t.mock.method(db, 'query', async () => ({ rows: [user] }));
  await notify.dispatchDualPartyRerouteAlert({ shipment: { sender_phone: phone, recipient_email: email } });
  assert.equal(query.mock.callCount(), 2);
  assert.equal(requests.length, 0);
});
test('alert fee setup reports insufficient funds or write failure explicitly', async t => {
  const query = t.mock.method(db, 'query', async sql => ({ rows: sql.includes('INSERT') ? [{ balance_ngn: '0' }] : [] }));
  const fee = () => notify.deductAlertFee(randomUUID(), null, 'sms', 10);
  assert.equal((await fee()).reason, 'INSUFFICIENT_FUNDS');
  query.mock.mockImplementation(async () => { throw Error('Storage offline'); });
  assert.equal((await fee()).debited, false);
});
test('provider timeout falls back without claiming a successful SMS', async t => {
  transport(t, 0);
  process.env.TERMII_API_KEY = randomUUID();
  process.env.TERMII_DEVICE_ID = randomUUID();
  assert.ok(!(await notify.sendSmsOtp(phone, '000000')).delivered);
  assert.ok(!(await notify.sendSmsNotification(sms)).delivered);
  assert.equal((await notify.sendWhatsAppAlert(phone, 'notice')).provider, 'PENDING_ACTIVATION');
});
test('sender number configuration is used when the messaging service is absent', async t => {
  const requests = transport(t, 400);
  Object.assign(process.env, { TWILIO_ACCOUNT_SID: randomUUID(), TWILIO_AUTH_TOKEN: randomUUID(), TWILIO_PHONE_NUMBER: phone });
  await notify.sendSmsOtp(phone, '000000');
  await notify.sendSmsNotification(sms);
  assert.equal(requests.length, 2);
  assert.ok(requests.every(entry => new URLSearchParams(entry.data).get('From') === phone));
});
