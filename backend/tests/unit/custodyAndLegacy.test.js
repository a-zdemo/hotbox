const { test, assert, fixture, id, user, randomUUID } = require('../support/api');
const links = require('../../src/services/legacyBoxLinkService');
const mailer = require('../../src/services/legacyBoxReviewMailer');
const handovers = [
  ['SENDER_TO_RIDER', 'rider', 'IN_TRANSIT_TO_HUB'],
  ['RIDER_TO_HUB', 'hub_owner', 'STORED_IN_BAY'],
  ['HUB_TO_RECIPIENT', 'hub_staff', 'COLLECTED_AT_HUB'],
  ['RIDER_TO_RECIPIENT', 'rider', 'DELIVERED_TO_RECIPIENT']
];
for (const [handoverType, role, expected] of handovers) {
  test(handoverType + ' records matching custody and shipment state before commit', async t => {
    const verificationToken = randomUUID();
    const shipment = { id, sender_id: id, user_id: id, assigned_bay_id: id, assigned_rider_id: id,
      owner_id: id, destination_hub_id: id, tracking_code: 'TEST', pricing_total_ngn: '1200',
      delivery_otp: verificationToken, pickup_otp: verificationToken, collection_qr_token: verificationToken };
    const { api, calls, wrote } = fixture(t, role, () => shipment);
    const result = await api('custody/transfer', { shipmentId: id, handoverType, verificationToken,
      verificationMethod: handoverType === 'RIDER_TO_HUB' ? 'QR_SCAN' : 'OTP', bayCode: 'B2', lat: 9, lng: 7 });
    assert.equal(result.newStatus, expected);
    assert.equal(result.ledgerEntry.id, id);
    wrote(/UPDATE shipments/);
    wrote(/INSERT INTO custody_ledger/);
    assert.equal(calls.at(-1).sql, 'COMMIT');
    assert.equal((await api('custody/timeline/' + id)).timeline.length, 1);
  });
}

test('a failed custody write cannot commit the transfer', async t => {
  const verificationToken = randomUUID();
  const { api, wrote, find } = fixture(t, 'rider', sql => {
    if (/INSERT INTO custody_ledger/.test(sql)) throw Error('write failure');
    return { ...user, delivery_otp: verificationToken };
  });
  await api('custody/transfer', { handoverType: 'RIDER_TO_RECIPIENT', shipmentId: id, verificationToken }, 400);
  wrote(/^ROLLBACK/);
  assert.equal(find(/^COMMIT/), undefined);
});

const stamp = '2026-01-01T12:00:00Z';
const request = { id, reviewed_at: stamp, contested_at: stamp, reminder_sent_at: stamp,
  registry_verified_at: stamp, expires_at: stamp, created_at: stamp, user_id: id, user_name: 'One, Two', user_email: user.email, box_number: 'DIGITAL',
  legacy_box_number_raw: '123', status: links.OPEN_STATUSES[0], submitted_at: '2026-01-01' };
const box = { id, box_number: 'DIGITAL' };
const base = 'operations/legacy-box-links';
function linkFixtures(t) {
  const stubs = { runMaintenance: {}, listRequests: { rows: [request], total: 1 },
    getRequestById: request, getApprovalCharge: { totalNgn: 300 },
    approveRequest: { request, box }, autoVerifyRequest: { request, box, verdict: { matched: true } },
    rejectRequest: request, revokeRequest: { request, box } };
  for (const [name, result] of Object.entries(stubs)) t.mock.method(links, name, async () => result);
}

test('legacy queue returns a paginated list, quoted CSV and remittance totals', async t => {
  const { api, request: http } = fixture(t, 'ops_admin');
  linkFixtures(t);
  const summary = { period: { from: '2026-01-01', to: '2026-02-01' }, totalAmountNgn: 300 };
  t.mock.method(links, 'summarizeRemittance', async () => summary);
  t.mock.method(links, 'listRemittanceLineItems', async () => [{ ...request, reference: 'item', amount_ngn: 300 }]);
  t.mock.method(links, 'listRemittances', async () => []);
  t.mock.method(links, 'recordRemittance', async () => ({ created: true }));
  const page = await api(base + '?search=One&status=PENDING&page=1');
  assert.equal(page.total, 1);
  assert.equal(page.requests[0].userId, id);
  assert.equal((await api(base + '?pageSize=120')).pageSize, 100);
  assert.match(await api(base + '/export?status=PENDING&search=One'), /One/);
  await api(base + '/maintenance', {});
  await api(base + '/registry-status');
  const report = await http(base + '/export');
  assert.match(report.headers.get('content-type'), /csv/);
  assert.match(report.data, /"One, Two"/);
  assert.deepEqual((await api(base + '/remittance')).summary, summary);
  assert.match(await api(base + '/remittance/export'), /300/);
  await api(base + '/remittance', summary.period, 201);
});

for (const action of ['approve', 'reject', 'auto-verify', 'revoke']) {
  test('link review notifies the resident on ' + action, async t => {
    const { api, find } = fixture(t, 'compliance_officer');
    linkFixtures(t);
    const path = base + '/' + id + '/' + action;
    if (action === 'revoke') await api(path, {}, 400);
    const result = await api(path, { reason: 'Registry review' });
    assert.equal(result.request.id, id);
    assert.equal(find(/INSERT INTO notifications/).params[0], id);
  });
}
test('review desk returns a conflict when the decision was already recorded', async t => {
  const { api, wrote } = fixture(t, null);
  linkFixtures(t);
  t.mock.method(mailer, 'verifyReviewToken', () => ({ requestId: id }));
  const p = 'nipost-review/';
  assert.match((await api(p + 'approve', {})).message, /DIGITAL/);
  await api(p + 'reject', { reason: 'No match' });
  wrote(/INSERT INTO notifications/);
  links.getRequestById.mock.mockImplementation(async () => ({ ...request, status: 'APPROVED' }));
  await api(p + 'approve', {}, 409);
});

test('approval errors report the fee outstanding and do not notify the customer', async t => {
  const { api, find } = fixture(t, 'ops_admin');
  linkFixtures(t);
  const insufficient = Object.assign(Error('Insufficient balance'), { status: 402, currentBalance: 50, required: 300 });
  links.approveRequest.mock.mockImplementation(async () => { throw insufficient; });
  const result = await api(base + '/' + id + '/approve', {}, 402);
  assert.equal(result.currentBalance, 50);
  assert.equal(result.required, 300);
  assert.equal(find(/INSERT INTO notifications/), undefined);
});
test('failed registry and remittance calls never provide a false approval or CSV', async t => {
  const { api } = fixture(t, 'ops_admin');
  for (const method of ['runMaintenance', 'listRequests', 'summarizeRemittance', 'recordRemittance',
    'listRemittanceLineItems', 'listRemittances', 'autoVerifyRequest', 'rejectRequest', 'revokeRequest']) {
    t.mock.method(links, method, async () => { throw Error('Service offline'); });
  }
  await api(base, null, 500);
  for (const suffix of ['export', 'remittance', 'remittance/export']) await api(base + '/' + suffix, null, 500);
  for (const action of ['maintenance', 'remittance', id + '/auto-verify', id + '/reject', id + '/revoke']) {
    await api(base + '/' + action, { reason: 'Registry unavailable' }, 500);
  }
});
test('remittance retry reports an existing record and preserves the period', async t => {
  const { api } = fixture(t, 'ops_admin');
  const record = t.mock.method(links, 'recordRemittance', async () => ({ created: false }));
  const interval = { from: '2026-01-01', to: '2026-01-31', reference: 'TEST' };
  assert.equal((await api(base + '/remittance', interval)).created, false);
  assert.equal(record.mock.calls[0].arguments[0].from, interval.from);
});
test('custody checks reject missing, expired and already consumed pickup credentials', async t => {
  let current = {};
  const { api, find } = fixture(t, 'rider', () => current);
  const body = { handoverType: 'SENDER_TO_RIDER', shipmentId: id, verificationToken: randomUUID() };
  for (const state of [{}, { pickup_otp_consumed_at: '2026-01-01' }, { pickup_otp_expires_at: '2001-01-01' }]) {
    current = Object.keys(state).length ? { ...state, pickup_otp: body.verificationToken } : {};
    await api('custody/transfer', body, 400);
  }
  assert.equal(find(/INSERT INTO custody_ledger/), undefined);
});
