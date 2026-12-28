const { test, assert, fixture, id, user, postcode } = require('../support/api');
const boxes = require('../../src/services/digitalBoxService');
const links = require('../../src/services/legacyBoxLinkService');
const notify = require('../../src/services/notificationService');
const settings = require('../../src/services/settingsService');
const box = { id, box_number: 'BOX-1', status: 'ACTIVE', expires_at: '2099-01-01', is_ground_truth_verified: true };
const certificate = { id, issued_at: '2025-01-01', expires_at: box.expires_at, certificate_serial: 'TEST' };
const request = { id, submitted_at: '2026-01-01', legacy_box_number_raw: '123', status: 'PENDING' };
const account = { ...user, ledger_balance_ngn: '5100.50', balance_ngn: '5000.50' };
const mock = (t, service, method, result) => t.mock.method(service, method, async () => result);

test('profile reads and edits use the authenticated account', async t => {
  const { api, wrote } = fixture(t, 'customer', () => account);
  assert.equal((await api('customer/profile')).wallet.balance, 5000.5);
  assert.equal((await api('PUT customer/profile', { name: user.name })).user.id, id);
  await api('PUT customer/notification-preferences', { email: true, sms: false });
  wrote(/UPDATE users SET notification_preferences/);
  wrote(/^COMMIT/);
  const dispatch = mock(t, notify, 'dispatchDualPartyRerouteAlert', { success: true });
  await api('customer/test-reroute-alert', {});
  assert.equal(dispatch.mock.callCount(), 1);
});
test('account changes roll back on a failed profile write', async t => {
  const { api, wrote } = fixture(t, 'customer', sql => {
    if (/UPDATE users/.test(sql)) throw Error('database busy');
    return account;
  });
  await api('PUT customer/profile', { email: 'new@example.invalid', phone: '08000000009' }, 500);
  wrote(/^ROLLBACK/);
});
test('box view distinguishes unissued, active and cancelled subscriptions', async t => {
  const { api, wrote } = fixture(t, 'customer', sql => sql.includes('system_settings') ? [] : account);
  let current = null;
  t.mock.method(boxes, 'getDigitalBoxByUserId', async () => current);
  mock(t, boxes, 'sendDueBoxReminders', 0);
  mock(t, boxes, 'sweepBoxExpiries', 0);
  mock(t, boxes, 'getCertificate', certificate);
  mock(t, boxes, 'listRelocations', [{ old_postcode: postcode }]);
  mock(t, links, 'getLatestRequestForUser', request);
  assert.equal((await api('customer/digital-box')).activated, false);
  await api('customer/digital-box/cancel', {}, 404);
  current = box;
  const active = await api('customer/digital-box');
  assert.equal(active.boxNumber, box.box_number);
  assert.equal(active.certificate.serial, certificate.certificate_serial);
  mock(t, boxes, 'cancelBox', { status: 'CANCELLED' });
  assert.equal((await api('customer/digital-box/cancel', {})).status, 'CANCELLED');
  wrote(/INSERT INTO notifications/);
});
test('legacy link needs an active box and produces a trackable request', async t => {
  const { api } = fixture(t);
  mock(t, boxes, 'getDigitalBoxByUserId', box);
  mock(t, links, 'getLatestRequestForUser', request);
  mock(t, links, 'createRequest', request);
  mock(t, links, 'withdrawRequest', { status: 'WITHDRAWN' });
  mock(t, require('../../src/services/legacyBoxReviewMailer'), 'sendReviewRequestEmail', { sent: true });
  await api('customer/link-legacy-box', {}, 400);
  const result = await api('customer/link-legacy-box', { legacyBoxNumber: '123', registeredPhone: user.phone, declaration: true }, 201);
  assert.equal(result.requestId, id);
  assert.ok(result.reviewEmailSent);
  await api('customer/legacy-box-request');
  assert.equal((await api('customer/legacy-box-request/withdraw', { requestId: id })).status, 'WITHDRAWN');
});
for (const type of ['phone', 'email']) {
  test(type + ' verification consumes a matching code before updating the profile', async t => {
    const { api, wrote } = fixture(t, 'customer', () => account);
    mock(t, notify, type === 'phone' ? 'sendSmsOtp' : 'sendEmailOtp', { delivered: true });
    const result = await api('customer/request-otp', { type });
    assert.equal(result.destination, user[type]);
    assert.equal(result.otpPreview, undefined);
    await api('customer/verify-contact', { type, otp: 'short' }, 400);
    assert.equal((await api('customer/verify-contact', { type, otp: '000000' })).verified, true);
    wrote(/UPDATE verification_codes SET is_used/);
    await api('customer/reset-verification', { type: 'all' });
    wrote(/is_phone_verified = FALSE/);
  });
}

test('activation needs a certificate, charges once and renews at the configured fee', async t => {
  const { api, calls } = fixture(t, 'customer', () => account);
  let current = null;
  let proof = null;
  mock(t, settings, 'getDigitalBoxFees', { annualSubscriptionFeeNgn: 500, revalidationFeeNgn: 300 });
  t.mock.method(boxes, 'getDigitalBoxByUserId', async () => current);
  t.mock.method(boxes, 'getActiveCertificateForUser', async () => proof);
  mock(t, boxes, 'issueDigitalBox', box);
  mock(t, boxes, 'renewBox', box);
  const path = 'customer/digital-box/activate';
  assert.equal((await api(path, {}, 409)).reason, 'POA_REQUIRED');
  proof = certificate;
  assert.equal((await api(path, {}, 201)).newBalance, 4500.5);
  current = box;
  assert.equal((await api(path, {})).alreadyActive, true);
  assert.equal(calls.filter(c => /UPDATE wallets/.test(c.sql)).length, 1);
  assert.equal((await api('customer/renew-digital-box', {})).newBalance, 4500.5);
  assert.equal((await api('customer/request-ground-truthing', {})).newBalance, 4700.5);
});

test('unmatched or expired codes leave both contact flags unchanged', async t => {
  const { api, find } = fixture(t, 'customer', () => []);
  const path = 'customer/verify-contact';
  await api(path, { type: 'unsupported', otp: '000000' }, 400);
  await api(path, { type: 'email', otp: 'ABCDEF' }, 400);
  await api(path, { type: 'email', otp: '000000' }, 400);
  const query = find(/UPDATE verification_codes/);
  assert.deepEqual(query.params, [id, 'email', '000000']);
  assert.match(query.sql, /contact_value = \(SELECT email/);
  assert.match(query.sql, /is_used = FALSE AND expires_at > NOW/);
});
test('failed contact notification does not include a preview outside development', async t => {
  const actor = { ...account, phone: null };
  const { api } = fixture(t, 'customer', () => actor);
  mock(t, notify, 'sendEmailOtp', { delivered: false });
  const result = await api('customer/request-otp', { type: 'email' });
  assert.equal(result.otpPreview, undefined);
  await api('customer/request-otp', { type: 'phone' }, 400);
});
test('free trials and cancellations preserve balances', async t => {
  const { api, find } = fixture(t, 'customer', () => []);
  let current = null;
  t.mock.method(boxes, 'getDigitalBoxByUserId', async () => current);
  mock(t, boxes, 'getActiveCertificateForUser', certificate);
  mock(t, settings, 'getDigitalBoxFees', { freeTrialDays: 14, annualSubscriptionFeeNgn: 800 });
  mock(t, boxes, 'issueDigitalBox', { ...box, expires_at: null });
  const activate = 'customer/digital-box/activate';
  await api('customer/renew-digital-box', {}, 409);
  await api('customer/request-ground-truthing', {}, 404);
  const trial = await api(activate, {}, 201);
  assert.equal(trial.daysRemaining, 14);
  assert.equal(trial.pricePaidNgn, 0);
  current = { ...box, status: 'CANCELLED' };
  await api(activate, {}, 409);
  await api('customer/renew-digital-box', {}, 409);
  assert.equal((await api('customer/digital-box/cancel', {})).status, 'CANCELLED');
  assert.equal(find(/UPDATE wallets/), undefined);
});
test('account without a wallet initializes it and offers a sample reroute notification', async t => {
  const { api, wrote } = fixture(t, 'customer', sql => /FROM (wallets|shipments)/.test(sql) ? [] : account);
  mock(t, notify, 'dispatchDualPartyRerouteAlert', { success: true });
  await api('customer/profile');
  await api('customer/test-reroute-alert', { oldPostcode: postcode, newPostcode: '900001' });
  wrote(/INSERT INTO wallets/);
  wrote(/INSERT INTO shipments/);
});
test('expired and linked box details render their history without a certificate', async t => {
  const stamp = '2021-01-01';
  const { api } = fixture(t, 'customer', sql => sql.includes('system_settings') ? [] : {
    ...user, postcode: null, postcode_lat: '9', postcode_lng: '7'
  });
  const current = { ...box, subscription_started_at: stamp, last_renewed_at: stamp, price_paid_ngn: '15',
    legacy_box_number: '123', legacy_linked_at: stamp, legacy_box_approved_at: stamp,
    expires_at: stamp, is_ground_truth_verified: false };
  mock(t, boxes, 'getDigitalBoxByUserId', current);
  mock(t, boxes, 'sendDueBoxReminders', 0);
  mock(t, boxes, 'sweepBoxExpiries', 0);
  mock(t, boxes, 'listRelocations', [{ old_postcode: postcode, changed_at: stamp }]);
  mock(t, boxes, 'getCertificate', null);
  const latest = mock(t, links, 'getLatestRequestForUser', null);
  const result = await api('customer/digital-box');
  assert.equal(result.subscriptionStatus, 'EXPIRED');
  assert.equal(result.pricePaidNgn, 15);
  assert.equal(result.certificate, null);
  assert.equal(result.coordinates.lat, 9);
  await api('customer/legacy-box-request');
  latest.mock.mockImplementation(async () => ({ ...request, expires_at: stamp, reviewed_at: stamp,
    contested_at: stamp, reminder_sent_at: stamp }));
  await api('customer/legacy-box-request');
  current.expires_at = null;
  assert.ok((await api('customer/digital-box')).legacyRequest.reviewedAt);
});
test('linking rejects missing contact, digital identifiers and unissued boxes', async t => {
  const { api } = fixture(t);
  const path = 'customer/link-legacy-box';
  await api(path, { legacyBoxNumber: '123' }, 400);
  await api(path, { legacyBoxNumber: 'HBX-0001', registeredPhone: user.phone }, 400);
  await api(path, { legacyBoxNumber: '123', registeredPhone: user.phone }, 409);
});
