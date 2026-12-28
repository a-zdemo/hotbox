const { test, assert, fixture, id, user, postcode } = require('../support/api');
const row = { ...user, user_id: id, status: 'SUBMITTED', total: 1, lat: 9, lng: 7, unread_count: 1 };
test('customers save a default address and toggle preferred hubs', async t => {
  let saved = false;
  const { api, find, wrote } = fixture(t, 'customer', sql =>
    !saved && sql.includes('FROM user_saved_hubs') ? [] : row);
  const path = 'customer/addresses';
  await api(path, {}, 400);
  await api(path, { postcode, streetAddress: 'Avenue', areaNeighbourhood: 'Central', state: 'FCT', lga: 'Abuja',
    isDefault: true, lat: 9, lng: 7 }, 201);
  assert.equal(find(/INSERT INTO addresses/).params[0], id);
  await api(path);
  await api('DELETE ' + path + '/' + id);
  const p = 'customer/saved-hubs/' + id;
  assert.equal((await api(p, {})).saved, true);
  saved = true;
  assert.equal((await api('customer/saved-hubs')).savedHubs.length, 1);
  assert.equal((await api(p, {})).saved, false);
  wrote(/DELETE FROM user_saved_hubs/);
});
test('submitted claims can be edited and cancelled but settled claims cannot', async t => {
  const claim = { ...row };
  const { api, wrote } = fixture(t, 'customer', () => claim);
  const p = 'customer/claims';
  await api(p, {}, 400);
  const data = { shipmentId: id, description: 'Late arrival', claimType: 'DELAYED_DELIVERY', claimAmountNgn: 500 };
  await api(p, data, 201);
  await api(p);
  await api('PUT ' + p + '/' + id, data);
  await api(p + '/' + id + '/cancel', {});
  wrote(/UPDATE claims/);
  claim.status = 'SETTLED';
  await api('PUT ' + p + '/' + id, data, 400);
  await api(p + '/' + id + '/cancel', {}, 400);
});
test('support ticket requires both a subject and message', async t => {
  const { api } = fixture(t, 'customer', () => row);
  await api('customer/tickets', { subject: 'Help' }, 400);
  const created = await api('customer/tickets', { subject: 'Help', message: 'Delivery update' }, 201);
  assert.equal(created.ticket.id, id);
  assert.equal((await api('customer/tickets')).tickets.length, 1);
});
test('notification read endpoints are scoped to the account', async t => {
  const { api, find } = fixture(t, 'customer', () => row);
  assert.equal((await api('notifications')).unreadCount, 1);
  await api('PUT notifications/' + id + '/read', {});
  assert.ok(find(/UPDATE notifications/).params.includes(user.id));
  assert.equal((await api('PUT notifications/mark-all-read', {})).unreadCount, 0);
});
test('unfunded account gets an empty wallet and reads only its receipts', async t => {
  const { api, find } = fixture(t, 'customer', sql => sql.includes('INSERT INTO wallets') ?
    { id, balance_ngn: '0', ledger_balance_ngn: '0', currency: 'NGN' } : []);
  assert.equal((await api('wallets/me')).wallet.balance, 0);
  assert.deepEqual((await api('payments/receipts')).receipts, []);
  assert.deepEqual(find(/FROM payment_intents/).params, [id]);
  await api('wallets/topup', {}, 400);
  await api('customer/wallet/topup', { gatewayReference: 'unknown' }, 404);
  await api('payments/checkout', { amountNgn: 0 }, 400);
  await api('payments/checkout', { amountNgn: 1, resume: { kind: 'booking' } }, 400);
  assert.equal(find(/INSERT INTO payment_intents/), undefined);
});
test('postcode queries return consistent coordinates and validate input', async t => {
  const { api } = fixture(t, 'customer', () => ({ ...row, neighbourhood: 'Central', state: 'FCT', lga: 'Abuja' }));
  await api('postcodes/assembly/disassemble?code=' + postcode);
  await api('postcodes/assembly/assemble', { state: 'FC', lga: '01', district: 'A03', area: 'FK', unit: '01' });
  await api('postcodes/lookup', null, 400);
  await api('postcodes/resolve-location', null, 400);
  assert.deepEqual((await api('postcodes/search/autocomplete')).suggestions, []);
  await api('postcodes/search/autocomplete?q=Central');
  for (const query of ['', '?state=FCT', '?search=Central']) {
    assert.equal((await api('postcodes' + query)).postcodes[0].postcode, postcode);
  }
  await api('postcodes/verify-address', {}, 400);
  await api('postcodes/verify-address', { postcode, streetAddress: 'Test Avenue' });
  await api('postcodes/' + postcode);
});

test('first visit computes unread count from the new notifications', async t => {
  const { api, wrote } = fixture(t, 'customer', sql => /ORDER BY created_at DESC$/.test(sql)
    ? [{ is_read: true }, { is_read: false }] : []);
  assert.equal((await api('notifications')).unreadCount, 1);
  wrote(/INSERT INTO notifications/);
});
test('an unrecognized postcode requires manual review', async t => {
  const { api } = fixture(t);
  const result = await api('postcodes/verify-address', {
    postcode: 'bad', streetAddress: 'Test Lane', buildingNumber: '12', state: 'FCT', lga: 'Abuja'
  });
  assert.equal(result.verified, false);
  assert.equal(result.evidence.coordinates, null);
  assert.match(result.evidence.formattedAddress, /^12, Test Lane/);
});
test('checkout validates metadata and fractional amounts before initialization', async t => {
  const { api, actor, find } = fixture(t);
  actor.email = null;
  for (const body of [{ amountNgn: '1.001' }, { amountNgn: '300', resume: { kind: 'unknown' } },
    { amountNgn: '100000000.00', email: user.email }, { amountNgn: '100' }]) {
    await api('payments/checkout', body, 400);
  }
  assert.equal(find(/INSERT INTO payment_intents/), undefined);
});
