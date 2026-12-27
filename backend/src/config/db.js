const dns = require('dns');
if (dns.setDefaultResultOrder) dns.setDefaultResultOrder('ipv4first');

const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });

const { Pool } = require('pg');

// Supabase's pooler uses a private certificate authority. Trust the public
// Supabase root CA (or a CA supplied via DATABASE_CA_CERT) instead of
// disabling certificate verification.
const caCertPath = process.env.DATABASE_CA_CERT || path.resolve(__dirname, '../../supabase-root-ca.pem');
const ca = process.env.DATABASE_URL && fs.existsSync(caCertPath)
  ? fs.readFileSync(caCertPath, 'utf8')
  : null;

// Never let connection string SSL parameters replace the verified CA.
const connection = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL) : undefined;
const localTest = process.env.NODE_ENV === 'test' && ['localhost', '127.0.0.1', '[::1]'].includes(connection?.hostname);
for (const key of ['ssl', 'sslmode', 'sslcert', 'sslkey', 'sslrootcert']) connection?.searchParams.delete(key);
const pool = new Pool({
  connectionString: connection?.toString(),
  ssl: connection && !localTest
    ? { rejectUnauthorized: true, ...(ca ? { ca } : {}) }
    : false,
  connectionTimeoutMillis: 10000,
  idleTimeoutMillis: 120000,
  keepAlive: true,
  keepAliveInitialDelayMillis: 10000,
  max: 10
});

pool.on('error', (err) => {
  console.error('Unexpected database client error', err.code);
});

// All nested service queries share the same connection until commit.
const { AsyncLocalStorage } = require('node:async_hooks');
const scope = new AsyncLocalStorage();
async function transaction(work) {
  if (scope.getStore()) return work(scope.getStore());
  const client = await module.exports.getClient();
  try {
    await client.query('BEGIN');
    const value = await scope.run(client, () => work(client));
    await client.query('COMMIT');
    return value;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

module.exports = {
  transaction,
  query: (text, params) => (scope.getStore() || pool).query(text, params),
  getClient: () => pool.connect(),
  pool,
};
