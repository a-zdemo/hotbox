const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const db = require('../src/config/db');

const root = path.join(__dirname, '../../supabase');
const read = name => fs.readFileSync(path.join(root, name), 'utf8').replace(/\r\n/g, '\n');

function migrations() {
  return fs.readdirSync(path.join(root, 'migrations')).filter(n => /^\d+_.*\.sql$/.test(n)).sort()
    .map((name, i) => {
      const version = parseInt(name, 10);
      if (version !== i + 1) throw new Error('Non-contiguous version ' + name);
      let sql = read('migrations/' + name);
      // The old psql include points at a mutable snapshot with sample data.
      if (version === 1) sql = read('bootstrap.sql');
      // Keep the original numbered file intact for databases that already ran it.
      if (version === 20) {
        const update = "UPDATE users SET role = 'logistics_partner' WHERE role = 'courier_company';";
        if (!sql.includes(update)) throw new Error('Check legacy role migration');
        sql = sql.replace(update, '').replace('ALTER TABLE users ADD', update + '\nALTER TABLE users ADD');
      }
      return { name, version, sql, checksum: createHash('sha256').update(sql).digest('hex') };
    });
}

// A single transaction and advisory lock cover schema changes and their ledger.
async function migrate(client, { baseline = 0, through = Infinity } = {}) {
  const steps = migrations();
  if (!Number.isInteger(baseline) || baseline < 0 || baseline > 20) throw new Error('Invalid baseline');
  await client.query('BEGIN');
  try {
    await client.query('SELECT pg_advisory_xact_lock(4726081)');
    await client.query(`CREATE TABLE IF NOT EXISTS hotbox_migrations (
      version integer PRIMARY KEY, name text NOT NULL, checksum text NOT NULL,
      adopted boolean NOT NULL, applied_at timestamptz DEFAULT now())`);
    const { rows } = await client.query('SELECT * FROM hotbox_migrations ORDER BY version');
    const existing = (await client.query("SELECT to_regclass('public.users') AS users")).rows[0].users;
    if (!rows.length && existing && !baseline) throw new Error('Existing database: verify migration history and specify --baseline=N');
    if (baseline && (!existing || rows.length)) throw new Error('Only adopt an untracked existing database');
    for (const [i, row] of rows.entries()) {
      if (row.version !== i+1 || row.checksum !== steps[i]?.checksum || row.name !== steps[i]?.name)
        throw new Error('Migration history mismatch at ' + row.name);
    }
    const applied = [];
    for (const step of steps.slice(rows.length)) {
      const { version, name, checksum, sql } = step;
      if (version > through) break;
      if (version > baseline) {
        if (version === 14 && !(await client.query("SELECT to_regclass('storage.buckets') AS bucket")).rows[0].bucket)
          throw new Error('Supabase Storage is required for migration 14');
        await client.query(sql);
      }
      await client.query('INSERT INTO hotbox_migrations(version,name,checksum,adopted) VALUES ($1,$2,$3,$4)',
        [version, name, checksum, version <= baseline]);
      applied.push(name);
    }
    await client.query('COMMIT');
    return applied;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}
module.exports = { migrate, migrations };
if (require.main === module) {
  (async () => {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
    const client = await db.getClient();
    try {
      const arg = process.argv.find(a => a.startsWith('--baseline='));
      console.log('Recorded migrations', await migrate(client, { baseline: arg ? Number(arg.split('=')[1]) : 0 }));
    } finally { client.release(); }
  })().catch(err => { console.error(err.message); process.exitCode = 1; }).finally(() => db.pool.end());
}
