const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = randomBytes(48).toString('hex');
process.env.CORS_ORIGINS = 'https://client.example';
const app = require('../../src/index');
const db = require('../../src/config/db');

test('browser write policy and public errors', async t => {
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api';
  const logout = headers => fetch(base + '/v1/auth/logout', { method: 'POST', headers });
  const origin = 'https://client.example';
  const marker = { 'X-Hotbox-Client': 'web' };
  assert.equal((await logout({ origin })).status, 403);
  assert.equal((await logout({ origin: 'https://elsewhere.example', ...marker })).status, 403);
  const response = await logout({ origin, ...marker });
  assert.equal(response.ok, true);
  assert.equal(response.headers.get('access-control-allow-origin'), origin);
  assert.match(response.headers.get('set-cookie'), /HttpOnly.*SameSite=Lax/i);

  t.mock.method(db, 'query', async () => { throw new Error('private database detail'); });
  const health = await fetch(base + '/health');
  assert.equal(health.status, 503);
  const body = await health.json();
  assert.equal(body.code, 'SERVICE_ERROR');
  assert.ok(body.requestId);
  assert.equal(body.requestId, health.headers.get('x-request-id'));
  assert.doesNotMatch(JSON.stringify(body), /private database detail/);
});
