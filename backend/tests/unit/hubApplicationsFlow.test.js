const { test, assert, fixture, user, id, postcode } = require('../support/api');
const form = { businessName: 'Test Station', addressText: 'Test Way', postcode, capacity: 12 };
const application = { id, applicant_id: user.id, business_name: form.businessName, postcode,
  form_data: form, status: 'DRAFT' };
const base = 'hub-applications/' + id;

test('owner can create one draft and only approved form fields are stored', async t => {
  let exists = false;
  const { api, find } = fixture(t, 'hub_owner', sql => !exists && sql.startsWith('SELECT') ? [] : application);
  await api('hub-applications', {}, 400);
  const result = await api('hub-applications', { ...form, ignored: 'extra' }, 201);
  assert.equal(result.application.applicant.id, id);
  assert.ok(!JSON.stringify(find(/INSERT INTO hub_applications/).params).includes('extra'));
  exists = true;
  await api('hub-applications', form, 409);
  await api('PATCH ' + base, form);
  assert.equal((await api('hub-applications/mine')).application.id, id);
});

for (const hub_id of [null, id]) {
  test('submission ' + (hub_id ? 'updates a pending hub' : 'creates a pending hub'), async t => {
    const { api, wrote } = fixture(t, 'hub_owner', () => ({ ...application, hub_id }));
    assert.equal((await api(base + '/submit', {})).hubId, id);
    wrote(hub_id ? /UPDATE hubs/ : /INSERT INTO hubs/);
    wrote(/INSERT INTO audit_logs/);
    wrote(/^COMMIT/);
  });
}
test('bad capacity and already submitted forms cannot advance', async t => {
  const row = { ...application, form_data: { ...form, capacity: 0 } };
  const { api, find } = fixture(t, 'hub_owner', () => row);
  await api(base + '/submit', {}, 400);
  row.status = 'SUBMITTED';
  await api('PATCH ' + base, form, 409);
  await api(base + '/submit', {}, 409);
  assert.equal(find(/^BEGIN/), undefined);
});
test('compliance requires an inspection before approving a hub', async t => {
  const row = { ...application, hub_id: id, status: 'SUBMITTED' };
  const { api, wrote } = fixture(t, 'compliance_officer', () => row);
  const approve = { decision: 'APPROVED' };
  await api('hub-applications?search=Test&status=SUBMITTED');
  assert.equal((await api(base)).application.id, id);
  await api(base + '/review', approve, 409);
  await api(base + '/schedule-inspection', { scheduledAt: 'invalid' }, 400);
  await api(base + '/schedule-inspection', { scheduledAt: '2030-04-01T10:00Z' }, 201);
  row.status = 'INSPECTION_SCHEDULED';
  await api(base + '/record-inspection', { inspectionId: id, result: 'ELIGIBLE', findings: 'Suitable' });
  row.status = 'INSPECTED';
  assert.equal((await api(base + '/review', approve)).hubId, id);
  wrote(/UPDATE hubs/);
  wrote(/INSERT INTO audit_logs/);
});
test('record failure rolls back inspection scheduling', async t => {
  const { api, wrote, find } = fixture(t, 'ops_admin', sql => {
    if (sql.includes('INSERT INTO audit_logs')) throw Error('audit unavailable');
    return { ...application, status: 'SUBMITTED' };
  });
  await api(base + '/schedule-inspection', { scheduledAt: '2030-04-01' }, 500);
  wrote(/^ROLLBACK/);
  assert.equal(find(/^COMMIT/), undefined);
});

test('corrections and unsuccessful inspections cannot accredit a hub', async t => {
  const row = { ...application, status: 'INSPECTION_SCHEDULED', hub_id: id };
  const { api, find } = fixture(t, 'super_admin', () => row);
  await api('hub-applications');
  await api('hub-applications?q=Test');
  await api(base + '/schedule-inspection', {}, 400);
  await api(base + '/record-inspection', {}, 400);
  await api(base + '/record-inspection', { result: 'NOT_ELIGIBLE', conductedAt: '2026-02-01', lat: 9, lng: 7 });
  await api(base + '/review', { decision: 'DENIED' }, 400);
  await api(base + '/review', { decision: 'REJECTED' }, 400);
  await api(base + '/review', { decision: 'REJECTED', note: 'Capacity' });
  await api(base + '/review', { decision: 'ADDITIONAL_INFORMATION_REQUIRED', note: 'New documents' });
  row.status = 'REJECTED';
  await api(base + '/schedule-inspection', { scheduledAt: '2030-01-01' }, 409);
  await api(base + '/review', { decision: 'APPROVED' }, 409);
  assert.equal(find(/INSERT INTO hub_storage_bays/), undefined);
});
test('owners may supply coordinates, correct incomplete drafts and inspect past reports', async t => {
  let row = null;
  const { api, find } = fixture(t, 'hub_owner', () => row);
  assert.equal((await api('hub-applications/mine')).application, null);
  row = { ...application, form_data: null, hub_id: id };
  assert.ok((await api('hub-applications/mine')).hub);
  await api('PATCH ' + base, { notes: 'Visit requested' });
  await api(base + '/submit', {}, 400);
  row.form_data = { ...form, managerEmail: user.email, lat: 9, lng: 7 };
  await api(base + '/submit', {});
  assert.ok(find(/UPDATE hubs/).params.includes(9));
});
