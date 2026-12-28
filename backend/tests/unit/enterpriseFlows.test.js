const { test, assert, fixture, id, postcode, user } = require('../support/api');
const account = { ...user, user_id: id, company_name: 'Test Partner', total_parcels: '10', exception_count: '2',
  billing_tier: 'PREPAID', manifest_code: 'MANIFEST', tracking_code: 'TEST-1',
  invoice_number: 'INVOICE', status: 'OPEN', created_at: '2026-02-01', total: 1,
  target_url: 'https://service.invalid/events', business_name: 'Destination', recipient_name: 'Test Recipient' };
const partner = (t, respond = () => account) => fixture(t, 'enterprise_shipper', respond);
const path = 'enterprise/';

test('account onboarding calculates SLA and scopes API key lifecycle', async t => {
  const { api, wrote, find } = partner(t, sql => sql.startsWith('SELECT * FROM enterprise_accounts') ? [] : account);
  const result = await api(path + 'account');
  assert.equal(result.account.id, id);
  assert.equal(result.stats.onTimeSlaRate, 80);
  wrote(/INSERT INTO enterprise_accounts/);
  const key = await api(path + 'api-keys', { name: 'Warehouse' }, 201);
  assert.equal(key.keyDetails.id, id);
  assert.equal(find(/INSERT INTO enterprise_api_keys/).params[0], id);
  await api(path + 'api-keys/' + id + '/revoke', {});
  await api('DELETE ' + path + 'api-keys/' + id);
  wrote(/DELETE FROM enterprise_api_keys/);
});
test('address book validates contacts, assigns a default and removes entries', async t => {
  const { api, wrote } = partner(t);
  const address = path + 'addresses';
  await api(address, {}, 400);
  await api(address, { contactName: user.name, contactPhone: user.phone, postcode, streetAddress: 'Street', isDefault: true }, 201);
  const list = await api(address + '?search=Test&type=DELIVERY');
  assert.equal(list.addresses.length, 1);
  await api('PUT ' + address + '/' + id + '/default', {});
  await api('DELETE ' + address + '/' + id);
  wrote(/DELETE FROM/);
});
test('settings propagate company changes and staff membership', async t => {
  const { api, wrote } = partner(t, () => ({ ...account, staff_seats: [{ id }, { id: 'retain' }] }));
  const p = path + 'settings';
  await api(p);
  await api('PUT ' + p, { company_name: 'New Partner' });
  wrote(/UPDATE enterprise_accounts/);
  await api(p + '/staff', {}, 400);
  await api(p + '/staff', { ...user, role: 'operator' }, 201);
  const remaining = await api('DELETE ' + p + '/staff/' + id);
  assert.deepEqual(remaining.staff_seats, [{ id: 'retain' }]);
  wrote(/UPDATE enterprise_accounts SET staff_seats/);
});

test('enterprise claim checks ownership and forbids duplicate live claims', async t => {
  let active = false;
  const { api, wrote, find } = partner(t, sql => sql.startsWith('SELECT id FROM claims') && !active ? [] : account);
  const p = path + 'claims';
  assert.equal((await api(p)).claims.length, 1);
  assert.equal((await api(p + '/summary')).summary.id, id);
  assert.equal((await api(p + '/eligible-shipments')).shipments.length, 1);
  const claim = { shipmentId: id, claimType: 'LOST_PARCEL', claimAmountNgn: 1200, description: 'Missing parcel' };
  await api(p, { ...claim, claimType: 'OTHER' }, 400);
  await api(p, claim, 201);
  assert.equal(find(/FROM shipments WHERE id/).params[1], id);
  wrote(/UPDATE shipments/);
  active = true;
  await api(p, claim, 400);
  assert.equal((await api(p + '/' + id)).claim.id, id);
});
test('invoice exports include shipments and settled invoices cannot be paid again', async t => {
  const invoice = { ...account };
  const { api, request, calls } = partner(t, sql => {
    if (/UPDATE enterprise_invoices/.test(sql)) invoice.status = 'PAID';
    return invoice;
  });
  const p = path + 'invoices/' + id;
  assert.equal((await api(path + 'invoices')).invoices.length, 1);
  await api(path + 'billing/summary');
  await api(p);
  const result = await request(p + '/export');
  assert.match(result.headers.get('content-type'), /csv/);
  assert.match(result.data, /TEST-1/);
  assert.equal((await api(p + '/pay', {})).invoice.status, 'PAID');
  await api(p + '/pay', {}, 400);
  assert.equal(calls.filter(c => /UPDATE enterprise_invoices/.test(c.sql)).length, 1);
});
test('test webhook logs failed delivery without contacting a remote server', async t => {
  const { api, find } = partner(t);
  const p = path + 'webhooks';
  assert.equal((await api(p)).webhooks.length, 1);
  assert.equal((await api(p + '/logs')).logs.length, 1);
  await api(p, {}, 400);
  await api(p, { targetUrl: account.target_url }, 201);
  await api('PUT ' + p + '/' + id + '/toggle', {});
  const result = await api(p + '/' + id + '/test', {});
  assert.match(result.message, /unreachable/);
  assert.ok(find(/INSERT INTO webhook_delivery_logs/));
  await api('DELETE ' + p + '/' + id);
});
test('bulk ingestion commits a single manifest and a row per parcel', async t => {
  const { api, calls, wrote } = partner(t);
  const data = await api(path + 'shipments/bulk', { count: 3 }, 201);
  assert.equal(data.totalProcessed, 3);
  assert.equal(calls.filter(c => c.sql.includes('INSERT INTO shipments')).length, 3);
  wrote(/^COMMIT/);
  assert.equal((await api(path + 'manifests')).manifests.length, 1);
  assert.match(await api(path + 'manifests/' + id + '/export'), /TEST-1/);
  const list = await api(path + 'shipments?search=Test&status=BOOKED&manifestId=' + id);
  assert.equal(list.shipments.length, 1);
});
test('manifest creation rolls back when a parcel cannot be inserted', async t => {
  const { api, wrote, find } = partner(t, sql => {
    if (/INSERT INTO shipments/.test(sql)) throw Error('insert failed');
    return account;
  });
  await api(path + 'shipments/bulk', { count: 2 }, 500);
  wrote(/^ROLLBACK/);
  assert.equal(find(/^COMMIT/), undefined);
});
test('enterprise address verification requires an identifier and returns the current postcode', async t => {
  const { api } = partner(t);
  await api(path + 'verify-address', {}, 400);
  const data = await api(path + 'verify-address', { postcode, phone: user.phone });
  assert.equal(data.activePostcode, postcode);
  assert.equal(data.verified, true);
});
test('unknown enterprise account returns actionable missing resource responses', async t => {
  const { api, find } = partner(t, () => []);
  for (const action of ['invoices', 'billing/summary', 'webhooks', 'webhooks/logs', 'settings', 'claims/' + id]) {
    await api(path + action, null, 404);
  }
  await api(path + 'shipments/bulk', { count: 1 }, 400);
  assert.equal(find(/^INSERT/), undefined);
});

test('existing account cannot act on absent child resources', async t => {
  const { api } = partner(t, sql => /FROM enterprise_accounts/.test(sql) ? account : []);
  for (const [address, body] of [
    ['api-keys/' + id + '/revoke', {}], ['DELETE enterprise/api-keys/' + id],
    ['invoices/' + id], ['invoices/' + id + '/export'], ['invoices/' + id + '/pay', {}],
    ['PUT enterprise/webhooks/' + id + '/toggle', {}], ['DELETE enterprise/webhooks/' + id],
    ['webhooks/' + id + '/test', {}],
    ['claims', { shipmentId: id, claimType: 'LOST_PARCEL', claimAmountNgn: 20, description: 'Missing' }]
  ]) {
    await api(address.includes(' ') ? address : path + address, body, 404);
  }
  await api('enterprise/claims', {}, 400);
  assert.equal((await api(path + 'verify-address', { phone: user.phone })).verified, false);
});
test('a custom manifest uses supplied parcel details and counts, regardless of batch default', async t => {
  const { api, find } = partner(t, () => ({ ...account, total_parcels: '0', avg_rate_ngn: '0' }));
  const parcel = { recipientName: 'Test Partner', recipientPhone: user.phone, recipientEmail: user.email,
    recipientAddress: 'Test Lane', recipientPostcode: postcode, description: 'Envelope', declaredValue: '250' };
  const result = await api(path + 'shipments/bulk', { count: 12, customParcels: [parcel] }, 201);
  assert.equal(result.totalProcessed, 1);
  assert.ok(find(/INSERT INTO shipments/).params.includes('Test Lane'));
  assert.equal(result.stats.flatRateNgn, 1300);
});
test('sandbox key settings and webhook acknowledgements are recorded', async t => {
  const { api, find } = partner(t);
  const key = await api(path + 'api-keys', { environment: 'sandbox', permissions: [] }, 201);
  const params = find(/INSERT INTO enterprise_api_keys/).params;
  assert.ok(params.includes('sandbox'));
  assert.ok(params.includes(100));
  assert.ok(!params.includes(key.apiKey));
  global.fetch.mock.mockImplementation(async () => new Response('accepted', { status: 202 }));
  const result = await api(path + 'webhooks/' + id + '/test', {});
  assert.match(result.message, /accepted/);
  assert.equal(find(/INSERT INTO webhook_delivery_logs/).params[5], true);
});
