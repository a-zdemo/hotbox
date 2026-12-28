const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');

if (process.env.NODE_ENV !== 'test') throw new Error('Run via npm test');
const db = require('../../src/config/db');
const app = require('../../src/index');
const localFetch = global.fetch;
const id = randomUUID();
const postcode = 'FC-01-A03-FK-01';
const user = { id, name: 'Test Resident', email: 'resident@example.invalid',
  phone: '08000000001', postcode, status: 'active' };

let server;
before(async () => {
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
});
after(() => server.close());

// The real Express stack handles validation, access control, routing and JSON.
// Each case supplies rows at the SQL boundary and can inspect writes and parameters.
function fixture(t, role = 'customer', respond = () => []) {
  t.mock.method(require('node:https'), 'request', () => { throw new Error('Network disabled'); });
  t.mock.method(require('nodemailer'), 'createTransport', () => ({ sendMail: async () => ({}) }));
  const calls = [];
  const actor = { ...user, role };
  const query = async (sql, params = []) => {
    sql = sql.replace(/\s+/g, ' ').trim();
    if (sql.startsWith('SELECT id, role, name, phone, email, status, postcode FROM users WHERE id')) {
      return { rows: [actor], rowCount: 1 };
    }
    calls.push({ sql, params });
    const result = await respond(sql, params, calls);
    const rows = Array.isArray(result) ? result : result ? [result] : [];
    return { rows, rowCount: rows.length };
  };
  t.mock.method(db, 'query', query);
  t.mock.method(db, 'getClient', async () => ({ query, release() {} }));
  t.mock.method(global, 'fetch', async () => { throw new Error('Outbound requests disabled in route tests'); });
  async function request(path, body, expected = 200, headers = {}) {
    const [method, route] = path.includes(' ') ? path.split(' ') : [body ? 'POST' : 'GET', path];
    const res = await localFetch('http://127.0.0.1:' + server.address().port + '/api/v1/' + route, {
      method, headers: { 'content-type': 'application/json', ...(role ? { 'x-user-id': id } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000)
    });
    const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
    assert.equal(res.status, expected, method + ' ' + route + ' returned ' + res.status + ' ' + (data?.error || ''));
    if (expected >= 400 && typeof data === 'object') {
      assert.ok(data.code);
      assert.equal(data.requestId, res.headers.get('x-request-id'));
    }
    return { data, headers: res.headers };
  }
  return {
    actor, calls, request,
    async api(...args) { return (await request(...args)).data; },
    find(pattern) { return calls.find(c => pattern.test(c.sql)); },
    wrote(pattern) { assert.ok(calls.some(c => pattern.test(c.sql)), 'Expected query ' + pattern); }
  };
}

module.exports = { test, assert, fixture, user, id, postcode, randomUUID };
