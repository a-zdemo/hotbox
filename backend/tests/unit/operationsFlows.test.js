const { test, assert, fixture, user, id, postcode, randomUUID } = require('../support/api');
const row = { ...user, user_id: id, shipment_id: id, tracking_code: 'TEST-1', hub_id: id, rider_id: id,
  business_name: 'Station', state: 'FCT', lga: 'Abuja', lat: '9.08', lng: '7.45', capacity: 5,
  sender_postcode: postcode, operational_postcodes: [postcode], is_accepting_parcels: true,
  status: 'BOOKED', service_type: 'HUB_TO_HUB', pricing_total_ngn: '1200', created_at: '2026-01-02',
  total: '3', active: '2', completed: '1', accredited: '1', pending_reviews: '2', digital_sender: '2' };
const ops = (t, respond = () => row) => fixture(t, 'ops_admin', respond);

test('network fixture creates storage bays and accreditation dossiers', async t => {
  const { api, calls, wrote } = ops(t);
  assert.equal((await api('operations/hubs/seed-ndaps', {})).success, true);
  wrote(/INSERT INTO hubs/);
  wrote(/INSERT INTO verification_records/);
  const bays = calls.filter(c => c.sql.includes('INSERT INTO hub_storage_bays'));
  assert.ok(bays.length > 1);
  assert.equal(new Set(bays.map(c => c.params.slice(0, 2).join('/'))).size, bays.length);
});
test('hub filters bind search terms and administrative transitions record an audit', async t => {
  const { api, wrote, calls } = ops(t);
  for (const status of ['ACCREDITED', 'NEAR_CAPACITY', 'PENDING', 'SUSPENDED']) {
    const page = await api('operations/hubs?state=FCT&search=Station&capacity_tier=HIGH_AVAILABILITY&status=' + status);
    assert.equal(page.total, page.hubs.length);
    assert.deepEqual(page.states, ['FCT']);
  }
  assert.ok(calls.some(c => c.params.includes('%Station%')));
  const path = 'operations/hubs/' + id;
  assert.equal((await api(path + '/details')).hub.id, id);
  assert.equal((await api(path + '/toggle-intake', {})).is_accepting_parcels, false);
  await api(path + '/toggle-status', { action: 'suspend' });
  wrote(/UPDATE hubs/);
  wrote(/INSERT INTO audit_logs/);
});

test('postcode directory, registration, catchment and occupant lists', async t => {
  const { api, wrote } = ops(t);
  const directory = await api('operations/postcodes/directory?state=FCT&search=Abuja');
  assert.equal(directory.total, 1);
  const catchment = await api('operations/postcodes/' + postcode + '/catchment');
  assert.equal(catchment.postcode.postcode, postcode);
  assert.equal(catchment.nearby_hubs[0].id, id);
  await api('operations/postcodes/register', {}, 400);
  assert.equal((await api('operations/postcodes/register', { postcode, state: 'FCT', lga: 'Abuja', lat: 9, lng: 7 })).success, true);
  wrote(/INSERT INTO postcode_cache/);
  await api('operations/postcode-occupants', null, 400);
  assert.ok((await api('operations/postcode-occupants?postcode=' + postcode)).postcode);
});
test('dashboard uses the requested reporting interval and numeric hub totals', async t => {
  const { api } = ops(t);
  for (const timeframe of ['today', 'yesterday', 'this_week', 'this_month']) {
    const stats = await api('operations/stats?timeframe=' + timeframe);
    assert.equal(stats.timeframe, timeframe);
    assert.equal(stats.hubs.total, 3);
  }
  assert.equal((await api('operations/postcode-adoption')).adoption.length, 1);
  for (const status of ['IN_TRANSIT', 'AWAITING_HANDOFF', 'READY_FOR_COLLECTION', 'DELIVERED', 'EXCEPTIONS']) {
    const list = await api('operations/active-shipments?search=Test&hub_id=' + id + '&status=' + status);
    assert.equal(list.total, list.shipments.length);
  }
});
test('analytics has a summary for every supported period and no activity', async t => {
  let records = [row, { ...row, service_type: 'DOOR_TO_DOOR' }];
  const { api } = ops(t, () => records);
  for (const timeframe of ['today', '7d', 'quarter', '30d', 'all']) {
    const report = await api('operations/reports/analytics?timeframe=' + timeframe);
    assert.equal(report.timeframe, timeframe);
    assert.equal(report.success, true);
    assert.ok(report.summary);
    if (timeframe === '30d') records = [];
  }
});
test('audit log includes a correlation reference and custody chain', async t => {
  const { api } = ops(t);
  const report = await api('operations/audit/logs');
  assert.match(report.audit_logs[0].correlation_id, /^CORR-/);
  assert.match(report.custody_transfers[0].verification_hash, /^HASH-/);
});
test('exception fixtures include shipment and claim records', async t => {
  const { api, wrote } = ops(t);
  const result = await api('operations/exceptions/seed', {});
  assert.equal(result.counts.stalled, 5);
  assert.equal(result.counts.claims, 4);
  wrote(/INSERT INTO shipments/);
  wrote(/INSERT INTO claims/);
});
test('exception dashboard groups duplicate tracking codes and filters claims', async t => {
  const shipments = ['STORED_IN_BAY', 'RETURN_REQUESTED', 'RETURNED_TO_SENDER', 'DISPUTED', 'EXPIRED_AT_HUB', 'IN_TRANSIT']
    .map((status, i) => ({ ...row, status, tracking_code: 'TX-' + i, expires_at: '2025-04-01' }));
  const claim = { ...row, claim_type: 'DELAYED_DELIVERY', status: 'PENDING' };
  const { api } = ops(t, sql => /FROM claims/.test(sql) ? [claim, claim] : [...shipments, shipments[0]]);
  const results = await api('operations/exceptions');
  assert.equal(results.total, 7);
  for (const tab of ['STALLED', 'OVERDUE', 'CLAIMS', 'RESOLVED']) {
    const page = await api('operations/exceptions?tab=' + tab);
    assert.equal(page.total, page.exceptions.length);
    if (tab === 'CLAIMS') {
      assert.equal(page.total, 2);
      assert.equal(page.exceptions.filter(item => item.type === 'CLAIM').length, 1);
      assert.ok(page.exceptions.some(item => item.incident_type === 'DISPUTED_INTAKE'));
    }
  }
  const filtered = await api('operations/exceptions?search=TX-&severity=HIGH');
  assert.ok(filtered.total < results.total);
});
for (const claim of [true, false]) {
  test('exception resolution follows the ' + (claim ? 'claim' : 'shipment') + ' path', async t => {
    const { api, wrote } = ops(t, sql => !claim && /FROM claims/.test(sql) ? [] : row);
    const path = 'operations/exceptions/' + id;
    assert.equal((await api(path + '/details')).shipment.id, id);
    await api(path + '/resolve', {}, 400);
    const settled = await api(path + '/resolve', { action: 'SETTLE', resolutionAmountNgn: 300 });
    assert.equal(settled.success, true);
    wrote(claim ? /UPDATE claims/ : /UPDATE shipments/);
    wrote(/INSERT INTO audit_logs/);
  });
}
test('courier reassignment and return authorization require shipment IDs', async t => {
  const { api, wrote } = ops(t);
  const path = 'operations/exceptions/';
  for (const action of ['reassign-courier', 'authorize-return']) {
    await api(path + action, {}, 400);
    assert.ok((await api(path + action, { shipmentId: id, newRiderId: randomUUID() })).success);
  }
  wrote(/UPDATE shipments/);
  wrote(/INSERT INTO audit_logs/);
});
test('driver assignment marks the rider unavailable and logs the action', async t => {
  const { api, wrote } = ops(t);
  const list = await api('operations/riders?status=AVAILABLE&search=Test&vehicle_type=van&company_id=' + id);
  assert.equal(list.total, 1);
  const path = 'operations/riders/' + id;
  await api(path + '/toggle-status', { action: 'suspend' });
  await api(path + '/toggle-status', { action: 'reinstate' }, 409);
  await api(path + '/assign-shipment', {}, 400);
  await api(path + '/assign-shipment', { shipmentId: id });
  wrote(/UPDATE riders SET is_available = FALSE/);
});
test('administrative settings require a change reason', async t => {
  const record = { ...row, setting_key: 'fees', setting_value: { rate: 20 } };
  const { api, wrote } = ops(t, () => record);
  assert.equal((await api('operations/settings')).settings.fees.value.rate, 20);
  const path = 'PUT operations/settings';
  await api(path, record, 400);
  await api(path, { ...record, reason: 'Annual review' });
  wrote(/UPDATE system_settings/);
  wrote(/INSERT INTO audit_logs/);
});
test('administrators can provision, list and suspend staff', async t => {
  const { api, wrote } = fixture(t, 'super_admin', () => ({ ...row, role: 'hub_owner' }));
  const page = await api('operations/users?search=Test&role=rider&status=active');
  assert.equal(page.count, page.users.length);
  const path = 'operations/users/' + id;
  await api('PATCH ' + path + '/status', { status: 'bad' }, 400);
  await api('PATCH ' + path + '/status', { status: 'suspended' });
  await api(path + '/password', { password: randomUUID() });
  await api(path + '/onboarding-email', {});
  await api('operations/users', { ...user, password: randomUUID(), role: 'hub_owner' }, 201);
  wrote(/INSERT INTO users/);
  wrote(/INSERT INTO hub_applications/);
  wrote(/^COMMIT/);
});

test('hub intake and courier filters include reinstated and independent operators', async t => {
  const { api, find } = ops(t, () => ({ ...row, is_accepting_parcels: false }));
  const hub = 'operations/hubs/' + id;
  await api('operations/hubs?capacity_tier=NEAR_CAPACITY');
  assert.ok((await api(hub + '/toggle-intake', {})).is_accepting_parcels);
  await api(hub + '/toggle-status', { action: 'reinstate' });
  for (const status of ['ONLINE', 'ON_ROUTE', 'SUSPENDED', 'PENDING']) {
    await api('operations/riders?courier_id=INDEPENDENT&status=' + status);
  }
  await api('operations/riders?courier_id=' + id);
  await api('operations/users');
  await api('PUT operations/settings', {}, 400);
  await api('operations/users/' + id + '/password', { password: '' }, 400);
  assert.ok(find(/courier_id IS NULL/));
});
test('hub application writes roll back when audit storage fails', async t => {
  const { api, calls } = fixture(t, 'super_admin', sql => {
    if (/INSERT INTO audit_logs/.test(sql)) throw Error('audit failure');
    return { ...row, status: 'INSPECTED', form_data: null };
  });
  const p = 'hub-applications/' + id;
  await api(p + '/review', { decision: 'REJECTED', note: 'Inspection result' }, 500);
  await api(p + '/record-inspection', { result: 'ELIGIBLE' }, 500);
  assert.equal(calls.filter(c => c.sql === 'ROLLBACK').length, 2);
  assert.equal(calls.some(c => c.sql === 'COMMIT'), false);
});
