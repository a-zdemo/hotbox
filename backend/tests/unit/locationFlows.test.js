const { test, assert, fixture, user, id, postcode, randomUUID } = require('../support/api');
const registry = require('../../src/services/postcodeService');
const links = require('../../src/services/legacyBoxLinkService');
const area = { postcode, legacy_code: '900001', ndaps_code: postcode, state: 'FCT', lga: 'Abuja',
  neighbourhood: 'Central', district: 'Central', lat: '9.08', lng: '7.49', zone: 'North Central' };

test('cached digital and legacy codes reconcile human and machine forms', async t => {
  let current = area;
  const { api } = fixture(t, 'ops_admin', () => current);
  const detail = await registry.resolveLocation(postcode);
  assert.equal(detail.type, 'POSTCODE');
  assert.equal(detail.lat, 9.08);
  assert.equal(detail.address, 'Central, Abuja, FCT');
  assert.equal((await registry.resolveLocation('Central Avenue')).postcode, postcode);
  assert.equal((await registry.lookupPostcode('900001')).data.postcode, postcode);
  assert.equal((await registry.lookupPostcode(postcode)).data.legacy_postcode, '900001');
  const full = await api('postcodes/lookup?level=2&code=' + postcode);
  assert.equal(full.data.valid, true);
  await api('postcodes/resolve-location?q=Central');
  current = { postcode: '900001', description: 'Legacy address' };
  const legacy = await registry.resolveLocation('900001');
  assert.equal(legacy.address, current.description);
  assert.equal(legacy.lat, null);
  assert.equal((await registry.resolveLocation('Legacy address')).legacy_postcode, '900001');
  current = { postcode, state: 'FCT' };
  const fallback = await registry.resolveLocation('Unindexed street');
  assert.equal(fallback.address, 'FCT');
  assert.equal(fallback.lat, null);
  assert.equal((await registry.resolveLocation(postcode)).lng, null);
  assert.equal(await registry.resolveLocation('   '), null);
  assert.equal(await registry.resolveLocation(null), null);
});
test('provider address responses support missing optional location data', async t => {
  fixture(t);
  const previous = process.env.POSTCODE_API_KEY;
  process.env.POSTCODE_API_KEY = randomUUID();
  t.after(() => {
    if (previous === undefined) delete process.env.POSTCODE_API_KEY;
    else process.env.POSTCODE_API_KEY = previous;
  });
  let reply = { data: { postcode, valid: true, coordinates: { lat: 9, lng: 7 },
    administrative_address: { state_name: 'FCT', locality_name: 'Station', lga_name: 'Abuja' },
    recent_house_address: { recent: 'Station Street' } } };
  global.fetch.mock.mockImplementation(async () => ({ ok: true, json: async () => reply }));
  const location = await registry.resolvePostcode(postcode);
  assert.equal(location.source, 'NIPOST_DIGITAL_POSTCODE');
  assert.equal(location.description, 'Station Street');
  reply = { administrative_address: {} };
  assert.equal((await registry.resolvePostcode(postcode)).state, 'Nigeria');
  reply = { suggestions: [{ postcode }] };
  assert.deepEqual(await registry.autocompletePostcodes('Station'), reply);
  reply = { valid: false };
  assert.equal(await registry.queryExternalNipostApi(postcode), null);
  global.fetch.mock.mockImplementation(async () => ({ ok: false }));
  assert.equal(await registry.queryExternalNipostApi(postcode), null);
});
test('geocoding a free address never grants a verified postal identity', async t => {
  const { api } = fixture(t);
  let matches = [{ name: 'Park', display_name: 'Park, Abuja', lat: '9.1', lon: '7.2' }];
  global.fetch.mock.mockImplementation(async () => ({ ok: true, json: async () => matches }));
  const location = await registry.resolveLocation('Local Park');
  assert.equal(location.matched, true);
  assert.equal(location.hasVerifiedPostcode, false);
  assert.equal(location.source, 'OSM_GEOCODER');
  assert.equal(location.lng, 7.2);
  matches = [];
  const missing = await registry.resolveLocation('New street');
  assert.equal(missing.matched, false);
  assert.equal(missing.source, 'USER_INPUT');
  await api('postcodes/assembly/disassemble', null, 400);
  await api('postcodes/assembly/disassemble?code=INVALID', null, 400);
  await api('postcodes/assembly/assemble', {}, 400);
  await api('postcodes/invalid', null, 400);
  await api('postcodes/lookup?code=invalid', null, 404);
});
test('directory groups service zones and deduplicates identical postcode rows', async t => {
  const locations = [area, area, { ...area, postcode: '900002', legacy_code: null, ndaps_code: null, lat: null, lng: null }];
  const hub = { id, postcode: '900001', lat: 9, lng: 7 };
  let hubs = [hub];
  let riders = [{ id, operational_postcodes: [postcode] }];
  const { api } = fixture(t, 'ops_admin', sql => {
    if (/FROM postcode_cache p/.test(sql)) return locations;
    if (/FROM hubs/.test(sql)) return hubs;
    if (/FROM riders/.test(sql)) return riders;
    if (/FROM shipments/.test(sql)) return { total: 0, sender_postcode: postcode, recipient_postcode: '900002' };
    return [];
  });
  const list = status => api('operations/postcodes/directory?status=' + status);
  assert.equal((await list('ALL')).total, 2);
  assert.equal((await list('EXPANSION')).total, 1);
  hubs = [];
  assert.equal((await list('SERVICED')).postcodes[0].service_status, 'RIDER_COVERED');
  hubs = [hub];
  riders = [{ id }];
  assert.equal((await list('HUB_CATCHMENT')).postcodes[0].service_status, 'HUB_CATCHMENT');
  await api('operations/postcodes/not-a-code/catchment', null, 400);
  await api('operations/postcodes/register', { postcode: 'bad', state: 'FCT', lga: 'Abuja' }, 400);
  await api('operations/postcodes/900001/catchment', null, 404);
  await api('operations/postcodes/' + postcode + '/catchment');
});

test('enterprise verification differentiates withdrawn, moved, expired and current proof', async t => {
  let cert = null;
  const resident = { ...user, ...area, box_id: id, box_number: 'HBX-0001', box_status: 'ACTIVE', box_expires_at: '2099-01-01' };
  const { api } = fixture(t, 'enterprise_shipper', sql => {
    if (/FROM proof_of_address_certificates/.test(sql)) return cert;
    if (/FROM relocations/.test(sql)) return [{ old_postcode: '900001' }];
    return resident;
  });
  for (const state of ['MOVED', 'REVOKED', 'SUPERSEDED', 'ACTIVE', 'EXPIRED']) {
    cert = { status: state, postcode, expires_at: state === 'EXPIRED' ? '2000-01-01' : '2099-01-01' };
    const result = await api('enterprise/verify-address', { postcode: resident.box_number });
    assert.equal(result.credentialStatus, state === 'ACTIVE' ? 'GROUND_TRUTH_VERIFIED' : state);
  }
  cert = null;
  assert.equal((await api('enterprise/verify-address', { postcode: '900001' })).forwardingPostcode, postcode);
});

test('rider lookup distinguishes lapsed and cancelled boxes from live destinations', async t => {
  let record = { ...user, ...area, box_number: 'HBX-0001', box_status: 'CANCELLED', box_expires_at: '2000-01-01' };
  const { api } = fixture(t, 'ops_admin', sql => /system_settings/.test(sql) ? [] : record);
  const path = 'riders/lookup?code=';
  assert.equal((await api(path + 'HBX-1')).boxStatus, 'CANCELLED');
  record.box_status = 'ACTIVE';
  assert.equal((await api(path + 'HBX-1')).boxStatus, 'LAPSED');
  record.box_expires_at = '2099-01-01';
  assert.ok((await api(path + 'HBX-1')).matched);
  const lookup = t.mock.method(links, 'findLegacyLinkState', async () => ({ state: 'PENDING' }));
  assert.equal((await api(path + '123')).matched, false);
  lookup.mock.mockImplementation(async () => ({ state: 'APPROVED', box: { user_id: id } }));
  assert.ok((await api(path + '123')).matched);
  record = null;
  assert.equal((await api(path + '123')).matched, false);
});
