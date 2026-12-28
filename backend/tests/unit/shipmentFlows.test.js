const { test, assert, fixture, id, user, postcode, randomUUID } = require('../support/api');
const notify = require('../../src/services/notificationService');
const pickup = require('../../src/services/pickupOtpService');
const shipment = {
  id, sender_id: id, sender_phone: user.phone, assigned_rider_id: id, recipient_phone: user.phone,
  recipient_postcode: postcode, destination_hub_id: id, tracking_code: 'TEST-1', status: 'BOOKED',
  pricing_total_ngn: '1200', balance_ngn: '5000.25', ledger_balance_ngn: '5001.25'
};
const draft = { senderName: user.name, senderPhone: user.phone, senderPostcode: postcode, senderAddressText: 'Origin',
  recipientName: 'Recipient', recipientPhone: user.phone, recipientPostcode: postcode, recipientAddressText: 'Destination',
  destinationHubId: id, size: 'small', quantity: 2, serviceType: 'HUB_TO_HUB' };
const path = 'shipments/' + id;
test('multi-parcel debit matches quote and the wallet balance keeps its kobo', async t => {
  const { api, wrote, find } = fixture(t, 'customer', () => shipment);
  const quote = await api('shipments/quote?size=small&quantity=2');
  assert.equal(quote.priceNgn, 2400);
  await api('shipments/book', { ...draft, quantity: 0 }, 400);
  const result = await api('shipments/book', draft, 201);
  assert.equal(result.newBalance, 2600.25);
  assert.equal(find(/INSERT INTO transactions/).params[1], quote.priceNgn);
  wrote(/^COMMIT/);
  assert.equal((await api('shipments/my-shipments')).shipments[0].id, id);
});
test('insufficient funds roll back the provisional shipment', async t => {
  const { api, wrote, find } = fixture(t, 'customer', () => ({ ...shipment, balance_ngn: '2399.99' }));
  const result = await api('shipments/book', draft, 400);
  assert.equal(result.reason, 'INSUFFICIENT_FUNDS');
  wrote(/^ROLLBACK/);
  assert.equal(find(/UPDATE wallets/), undefined);
});
test('public tracking omits private handover fields', async t => {
  const { api } = fixture(t, null, () => ({ ...shipment, pickup_otp: 'test', delivery_otp: 'test',
    collection_qr_token: 'test', verification_token: 'test' }));
  const result = await api('shipments/track/TEST-1');
  assert.equal(result.shipment.id, id);
  for (const key of ['pickup_otp', 'delivery_otp', 'collection_qr_token']) assert.ok(!(key in result.shipment));
  assert.ok(!('verification_token' in result.timeline[0]));
});
test('operations can flag an exception, adjust storage and reroute with notification', async t => {
  const { api, wrote } = fixture(t, 'ops_admin', () => ({ ...shipment, delivery_otp: '000000' }));
  t.mock.method(notify, 'sendSmsOtp', async () => ({ delivered: true }));
  const alert = t.mock.method(notify, 'dispatchDualPartyRerouteAlert', async () => ({ success: true }));
  await api(path + '/resend-otp', {});
  await api(path + '/flag-exception', { reason: 'Address change' });
  await api(path + '/reassign-bay', { bayId: id, bayCode: 'B1' });
  await api(path + '/reroute', {}, 400);
  const result = await api(path + '/reroute', { newPostcode: 'FC-01-A03-FK-02' });
  assert.ok(result.alertResult.success);
  assert.equal(alert.mock.callCount(), 1);
  wrote(/UPDATE shipments/);
});
test('sender can request pickup delivery only before collection', async t => {
  const row = { ...shipment };
  const { api } = fixture(t, 'customer', () => row);
  for (const channel of ['sendEmailNotification', 'sendSmsNotification']) {
    t.mock.method(notify, channel, async () => ({ delivered: true }));
  }
  const p = path + '/resend-pickup-otp';
  assert.ok((await api(p, {})).success);
  row.status = 'PICKED_UP_FROM_SENDER';
  await api(p, {}, 409);
  row.sender_id = randomUUID();
  await api(p, {}, 403);
});
test('a booked parcel can be cancelled and refunded only before pickup', async t => {
  const row = { ...shipment };
  const { api, wrote, calls } = fixture(t, 'customer', () => row);
  const p = 'customer/' + path;
  await api('customer/shipments');
  await api(p + '/cancel', {});
  wrote(/UPDATE wallets/);
  row.status = 'COLLECTED_AT_HUB';
  await api(p + '/cancel', {}, 400);
  assert.equal(calls.filter(c => c.sql.includes('UPDATE wallets')).length, 1);
  assert.equal((await api(p + '/return', {})).status, 'RETURNED_TO_HUB');
});
test('verified rider can accept a job, confirm arrival and resend pickup notice', async t => {
  const row = { ...shipment, status: 'RIDER_ASSIGNED' };
  const { api } = fixture(t, 'rider', sql => sql.startsWith('SELECT status FROM riders') ? { status: 'verified' } : row);
  const ping = t.mock.method(pickup, 'notifyRiderOnTheWay', async () => {});
  t.mock.method(pickup, 'senderEmailOf', async () => user.email);
  const issue = t.mock.method(pickup, 'issuePickupOtp', async () => ({ receipt: { delivered: true } }));
  const p = 'riders/jobs/' + id;
  assert.equal((await api(p + '/accept', {})).shipment.id, id);
  assert.equal(ping.mock.callCount(), 1);
  await api(p + '/arrived', {});
  await api(p + '/resend-pickup-otp', {});
  assert.equal(issue.mock.callCount(), 2);
  row.assigned_rider_id = randomUUID();
  await api(p + '/arrived', {}, 403);
  assert.equal(issue.mock.callCount(), 2);
  await api('riders/me');
  await api('riders/me/jobs');
  await api('riders/radar/jobs');
  await api('riders/lookup', null, 400);
  await api('riders/lookup?code=' + postcode);
});
test('unverified rider cannot receive jobs', async t => {
  const { api } = fixture(t, 'rider', () => ({ status: 'pending' }));
  await api('riders/radar/jobs', null, 403);
  await api('riders/me/jobs', null, 403);
});
test('hub owner can change capacity without displacing stored parcels', async t => {
  const { api, wrote } = fixture(t, 'hub_owner', () => ({ ...shipment, current_load: 4, capacity: 6, lat: 9, lng: 7 }));
  assert.equal((await api('hubs')).total, 1);
  assert.equal((await api('hubs/mine')).hub.id, id);
  await api('hubs/' + id);
  await api('hubs/nearby?lat=9&lng=7');
  await api('PATCH hubs/mine', { capacity: 3 }, 400);
  await api('PATCH hubs/mine', { capacity: 10 });
  wrote(/UPDATE hubs/);
});

test('staff can view a specific hub while owners without a station receive an empty list', async t => {
  let available = false;
  const { api, actor } = fixture(t, 'hub_owner', () => available ? shipment : []);
  assert.equal((await api('hubs/mine')).hub, null);
  await api('PATCH hubs/mine', {}, 400);
  available = true;
  await api('PATCH hubs/mine', { capacity: -2 }, 400);
  actor.role = 'ops_admin';
  assert.equal((await api('hubs/mine?hub_id=' + id)).hub.id, id);
  await api('hubs/nearby?postcode=' + postcode + '&radius=5');
});
test('job cannot be claimed twice or receive a code after pickup', async t => {
  const moved = { ...shipment, status: 'IN_TRANSIT_TO_HUB' };
  const { api, actor } = fixture(t, 'ops_admin', sql => /UPDATE shipments|FROM wallets/.test(sql) ? [] : moved);
  const route = 'riders/jobs/' + id;
  await api(route + '/accept', {}, 400);
  await api(route + '/arrived', {}, 409);
  await api(route + '/resend-pickup-otp', {}, 409);
  assert.equal((await api('riders/me')).walletBalance, 0);
  actor.role = 'logistics_partner';
  moved.assigned_rider_id = randomUUID();
  await api(route + '/resend-pickup-otp', {}, 403);
});
test('rider documents need private storage and an associated rider record', async t => {
  let current = null;
  const { api, wrote } = fixture(t, 'rider', () => current);
  const store = t.mock.method(require('../../src/services/documentStorage'), 'storeDocument', async () => ({ key: 'fixture' }));
  const route = 'riders/verification/documents';
  const body = { documentType: 'DRIVERS_LICENSE', documentNumber: 'TEST',
    documentUrl: 'data:application/pdf;base64,' + Buffer.from('fixture').toString('base64') };
  await api(route, body, 404);
  await api('PATCH riders/profile', { vehicleType: 'van' }, 404);
  current = user;
  await api(route, body, 201);
  wrote(/UPDATE riders SET drivers_license_no/);
  await api(route, { ...body, documentNumber: 'x'.repeat(81) }, 400);
  store.mock.mockImplementation(async () => { throw Error('Unavailable'); });
  await api(route, body, 502);
});
test('new sender can use account defaults and a direct-address delivery', async t => {
  const { api, find } = fixture(t, 'customer', () => shipment);
  const result = await api('shipments/book', { ...draft, senderName: undefined, destinationHubId: null,
    serviceType: 'DOOR_TO_HUB', recipientEmail: user.email, packageDescription: 'Envelope', quantity: 1 }, 201);
  assert.equal(result.newBalance, 3800.25);
  const params = find(/INSERT INTO shipments/).params;
  assert.ok(params.includes(user.name));
  assert.ok(params.includes(user.email));
});
test('delivery notifications report channel failures without undoing the new code', async t => {
  const { api, wrote } = fixture(t, 'customer', () => shipment);
  for (const method of ['sendEmailNotification', 'sendSmsNotification']) {
    t.mock.method(notify, method, async () => { throw Error('Provider offline'); });
  }
  const result = await api(path + '/resend-pickup-otp', {});
  wrote(/UPDATE shipments/);
  assert.ok(result.pickupOtpDelivery);
});
