const { test, assert, fixture, user, id, postcode, randomUUID } = require('../support/api');
const bcrypt = require('bcryptjs');
const password = randomUUID();
const registration = { ...user, password, driversLicenseNo: 'TEST', nin: '0'.repeat(11) };

for (const [role, table] of Object.entries({
  rider: 'riders', customer: 'wallets', enterprise_shipper: 'enterprise', hub_owner: 'hub_applications'
})) {
  test('register ' + role + ' with an atomic wallet and profile', async t => {
    const { request, wrote, find } = fixture(t, null, sql => sql.startsWith('INSERT INTO users') ? { ...user, role } : []);
    const { data, headers } = await request('auth/register', { ...registration, role }, 201, { 'X-Hotbox-Client': 'web' });
    assert.equal(data.user.role, role);
    assert.equal(data.token, undefined);
    assert.match(headers.get('set-cookie'), /HttpOnly/);
    wrote(/INSERT INTO wallets/);
    wrote(new RegExp('INSERT INTO ' + table));
    assert.equal(find(/INSERT INTO users/).params[2], user.email);
    wrote(/^COMMIT/);
  });
}
test('duplicate or invalid signups never start a transaction', async t => {
  const { api, find } = fixture(t, null, () => user);
  await api('auth/register', { ...registration, role: 'super_admin' }, 400);
  await api('auth/register', registration, 409);
  assert.equal(find(/^BEGIN/), undefined);
});
test('wallet failure rolls back the registration', async t => {
  const { api, wrote } = fixture(t, null, sql => {
    if (sql.includes('INSERT INTO wallets')) throw Error('fixture failure');
    return sql.startsWith('INSERT INTO users') ? user : [];
  });
  await api('auth/register', registration, 500);
  wrote(/^ROLLBACK/);
});
test('mobile sign-in returns a safe user and distinguishes inactive accounts', async t => {
  const record = { ...user, role: 'customer', password_hash: await bcrypt.hash(password, 4) };
  const { api } = fixture(t, null, () => record);
  const result = await api('auth/login', { identifier: user.phone, password });
  assert.ok(result.token);
  assert.equal(result.user.password_hash, undefined);
  await api('auth/login', { identifier: user.email, password: randomUUID() }, 401);
  record.status = 'suspended';
  await api('auth/login', { identifier: user.email, password }, 403);
});
test('password recovery gives a neutral response and consumes a valid request atomically', async t => {
  let known = false;
  const { api, wrote, find } = fixture(t, null, sql => known ? { ...user, user_id: id } : []);
  const unknown = await api('auth/forgot-password', { email: user.email });
  await api('auth/reset-password', { token: randomUUID(), password }, 400);
  known = true;
  assert.deepEqual(await api('auth/forgot-password', { email: user.email }), unknown);
  const token = randomUUID();
  await api('auth/reset-password', { token, password });
  wrote(/UPDATE password_resets SET used_at/);
  assert.notEqual(find(/UPDATE users SET password_hash/).params[0], password);
  wrote(/^COMMIT/);
});
test('restored profile reports decimal balances as numbers', async t => {
  const { api } = fixture(t, 'customer', () => ({ balance_ngn: '410.50', ledger_balance_ngn: '421.50' }));
  assert.deepEqual((await api('auth/me')).wallet, { balance: 410.5, ledgerBalance: 421.5 });
});

const record = { id, entity_id: id, entity_type: 'user', track: 'TRACK_A_ADDRESS',
  document_type: 'PROOF_OF_ADDRESS', status: 'PENDING', applicant_name: user.name, postcode };
const desk = 'compliance_officer';
test('certificate requires both current dates and verified address', async t => {
  const cert = { ...record, status: 'ACTIVE', expires_at: '2099-01-01', is_ground_truth_verified: true };
  const { api } = fixture(t, null, () => cert);
  const verify = () => api('verification/certificate/sample');
  assert.equal((await verify()).valid, true);
  cert.is_ground_truth_verified = false;
  assert.equal((await verify()).valid, false);
  cert.expires_at = '2001-01-01';
  assert.match((await verify()).reason, /expired/);
});
test('document intake validates links before storing a verification record', async t => {
  const { api, wrote } = fixture(t, 'customer', () => record);
  const body = { entityId: id, entityType: 'user', track: record.track, documentType: record.document_type };
  await api('verification/submit', {}, 400);
  await api('verification/submit', { ...body, documentUrl: 'invalid' }, 400);
  await api('verification/submit', { ...body, documentUrl: 'https://example.invalid/doc' }, 201);
  wrote(/INSERT INTO verification_records/);
});
test('only assigned roles can access the compliance queue', async t => {
  const { api, calls } = fixture(t);
  await api('verification/queue', null, 403);
  await api('verification/field-queue', null, 403);
  await api('operations/stats', null, 403);
  await api('enterprise/invoices', null, 403);
  assert.equal(calls.length, 0);
});
test('field report requires paired coordinates and a pending address record', async t => {
  const row = { ...record };
  const { api, wrote } = fixture(t, 'nipost_verifier', () => row);
  const route = 'verification/field-report/' + id;
  const queue = await api('verification/field-queue?search=Test&status=PENDING');
  assert.equal(queue.records.length, 1);
  await api(route, { notes: 'Inspection', lat: 9 }, 400);
  await api(route, { notes: 'Inspection', lat: 9, lng: 7, accuracyM: 4 });
  wrote(/UPDATE verification_records/);
  wrote(/INSERT INTO audit_logs/);
  row.status = 'APPROVED';
  await api(route, { notes: 'Late report' }, 409);
});
test('compliance filters apply to the returned records', async t => {
  const { api } = fixture(t, desk, () => record);
  assert.equal((await api('verification/queue?search=resident&track=TRACK_A_ADDRESS')).total, 1);
  assert.equal((await api('verification/queue?search=unrelated&status=ALL')).total, 0);
  assert.ok((await api('verification/stats')).stats);
});
test('fixture seed accounts for all three verification tracks without touching a real database', async t => {
  const { api, calls } = fixture(t, desk);
  const { counts } = await api('verification/seed', {});
  assert.equal(counts.pending_total, counts.pending_track_a + counts.pending_track_b + counts.pending_track_c);
  assert.equal(calls.filter(c => /INSERT INTO verification_records/.test(c.sql)).length, counts.pending_total);
});
for (const type of ['hub', 'rider', 'user']) {
  test('approval applies and audits ' + type + ' clearance rules', async t => {
    const row = { ...record, entity_type: type };
    const { api, wrote } = fixture(t, desk, sql => sql.includes('system_settings') ? [] : row);
    const result = await api('verification/review/' + id, { status: 'APPROVED' });
    assert.equal(result.success, true);
    if (type === 'rider') assert.equal(result.clearance.granted, false);
    else wrote(type === 'hub' ? /UPDATE hubs/ : /UPDATE users/);
    wrote(/INSERT INTO audit_logs/);
    wrote(/^COMMIT/);
  });
}
test('incomplete rider documents prevent approval but allow a reasoned rejection', async t => {
  const { api, wrote } = fixture(t, desk, sql => sql.includes('system_settings') ? [] : { ...record, status: 'pending' });
  const list = await api('verification/rider-applications?search=Test&status=pending');
  assert.equal(list.riders[0].readyForApproval, false);
  const route = 'verification/riders/' + id + '/review';
  await api(route, { action: 'reject' }, 400);
  await api(route, { action: 'approve' }, 409);
  wrote(/^ROLLBACK/);
  await api(route, { action: 'reject', reason: 'Missing documents' });
  wrote(/^COMMIT/);
});

test('verification uploads store a private reference and report storage failures', async t => {
  const { api, find } = fixture(t, desk, () => record);
  const storage = require('../../src/services/documentStorage');
  const body = { entityId: id, entityType: 'user', track: record.track, documentType: record.document_type,
    documentNumber: 'TEST-1', documentUrl: 'data:application/pdf;base64,' + Buffer.from('sample document').toString('base64') };
  const store = t.mock.method(storage, 'storeDocument', async () => ({ key: 'private/fixture' }));
  await api('verification/submit', body, 201);
  assert.equal(find(/INSERT INTO verification_records/).params[5], 'private/fixture');
  await api('verification/submit', { ...body, documentUrl: 'data:invalid' }, 400);
  await api('verification/submit', { ...body, documentUrl: 'x'.repeat(2001) }, 400);
  store.mock.mockImplementation(async () => { throw Error('storage unavailable'); });
  await api('verification/submit', body, 502);
});
test('field metadata is serialized in UTC and a physical inspection issues a certificate', async t => {
  const date = '2026-03-01T10:20:00.000Z';
  const inspection = { ...record, document_type: 'PHYSICAL_INSPECTION_REPORT', document_number: 'TEST',
    entity_identifier: 'resident', applicant_phone: user.phone, reviewer_notes: 'Complete',
    lat: '9.4', lng: '7.3', accuracy_m: '3', captured_at: date, field_reported_at: date,
    submitted_at: date, reviewed_at: date, name: user.name, neighbourhood: 'Central' };
  const { api, wrote } = fixture(t, desk, sql => /system_settings/.test(sql) ? [] : inspection);
  const issue = t.mock.method(require('../../src/services/digitalBoxService'), 'issueCertificate', async () => ({}));
  const list = await api('verification/field-queue');
  assert.equal(list.records[0].capturedAt, date);
  assert.equal(list.records[0].lat, 9.4);
  await api('verification/field-report/' + id, { photoUrl: 'https://example.invalid/report', capturedAt: date });
  await api('verification/review/' + id, { status: 'APPROVED', notes: 'Visited' });
  assert.equal(issue.mock.callCount(), 1);
  wrote(/UPDATE digital_boxes/);
  assert.equal((await api('verification/queue?search=complete')).total, 1);
  await api('verification/review/' + id, { status: 'REJECTED', notes: 'Verify', rejectionReason: 'Incomplete' });
  await api('verification/review/' + id, { status: 'DRAFT' }, 400);
  inspection.entity_type = 'rider';
  await api('verification/field-report/' + id, { notes: 'Wrong type' }, 409);
});
test('rider desk grants clearance when each piece of evidence is approved', async t => {
  const rider = { ...record, entity_type: 'rider', nin: '0'.repeat(11), user_postcode: postcode,
    user_phone: user.phone, drivers_license_no: 'TEST', plate_number: 'TEST-1', registration_fee_paid_at: '2026-01-01' };
  const docs = ['NIN', 'DRIVERS_LICENSE', 'VEHICLE_ROADWORTHINESS'].map(document_type =>
    ({ document_type, status: 'APPROVED', entity_id: id }));
  const { api, wrote } = fixture(t, desk, sql => {
    if (sql.includes('system_settings')) return [];
    if (sql.startsWith('SELECT') && sql.includes('document_type, status FROM verification_records')) return docs;
    return rider;
  });
  assert.equal((await api('verification/review/' + id, { status: 'APPROVED' })).clearance.granted, true);
  await api('verification/rider-applications');
  const route = 'verification/riders/' + id + '/review';
  await api(route, { action: 'draft' }, 400);
  await api(route, { action: 'approve' });
  wrote(/UPDATE riders SET status = 'verified'/);
});
test('registration conflict rolls back before creating the profile', async t => {
  const { api, wrote } = fixture(t, null, sql => {
    if (/INSERT INTO users/.test(sql)) throw Object.assign(Error('conflict'), { code: '23505' });
    return [];
  });
  await api('auth/register', { ...registration, role: 'hub_owner', businessName: 'Station', capacity: 20 }, 409);
  wrote(/^ROLLBACK/);
});
test('missing account and ambiguous sign-in are rejected', async t => {
  let rows = [];
  const { api } = fixture(t, null, () => rows);
  const login = { identifier: user.email, password };
  await api('auth/login', login, 401);
  rows = [user, user];
  await api('auth/login', login, 409);
  await api('auth/register', { ...registration, email: 'another@example.invalid' }, 409);
});
