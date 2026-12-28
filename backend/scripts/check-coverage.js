const { spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const path = require('node:path');

const recovery = process.argv.includes('--recovery');
const unitOnly = process.argv.includes('--unit');
const args = ['--test', '--experimental-test-coverage'];
if (!recovery) args.push('--test-coverage-include=src/**/*.js');
if (!unitOnly) args.push('--test-coverage-lines=80');
if (!unitOnly && !recovery) args.push('--test-coverage-functions=80', '--test-coverage-branches=80');
if (recovery) {
  for (const file of ['scripts/migrate.js', 'src/services/walletService.js',
    'src/services/purchaseService.js', 'src/services/profileService.js', 'src/lib/money.js']) {
    args.push('--test-coverage-include=' + file);
  }
}
args.push(recovery ? 'tests/integration/reconciliation.test.js' : 'tests/unit/*.test.js');
const run = spawnSync(process.execPath, args, {
  cwd: path.resolve(__dirname, '..'),
  env: {
    ...process.env, NODE_ENV: 'test', JWT_SECRET: randomBytes(48).toString('hex'),
    DATABASE_URL: recovery ? process.env.DATABASE_URL || '' : ''
  },
  stdio: 'inherit'
});
if (run.error) throw run.error;
process.exitCode = run.status ?? 1;
