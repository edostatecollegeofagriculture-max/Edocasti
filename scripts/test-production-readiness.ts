import assert from 'node:assert/strict';

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateProductionEnvironment } from '../server/productionReadiness';

const valid = {
  NODE_ENV: 'production',
  DATABASE_URL: 'mysql://user:password@localhost:3306/edocasti_prod',
  EDOCASTI_DATABASE_ADAPTER: 'mysql',
  EDOCASTI_EXPECTED_DATABASE_NAME: 'edocasti_prod',
  EDOCASTI_EXPECTED_DATABASE_HOST: 'localhost',
  MYSQL_SSL: 'false',
  JWT_SECRET: 'a'.repeat(48),
  CORS_ORIGIN: 'https://portal.example.edu,https://admin.example.edu',
  FEE_MANAGEMENT_ENABLED: 'false',
  EDOCASTI_ALLOW_STARTUP_MIGRATIONS: 'false',
} as NodeJS.ProcessEnv;

assert.equal(validateProductionEnvironment({ NODE_ENV: 'development' }) , null);
assert.deepEqual(validateProductionEnvironment(valid)?.corsOrigins, [
  'https://portal.example.edu',
  'https://admin.example.edu',
]);

for (const key of [
  'DATABASE_URL',
  'EDOCASTI_DATABASE_ADAPTER',
  'EDOCASTI_EXPECTED_DATABASE_NAME',
  'EDOCASTI_EXPECTED_DATABASE_HOST',
  'JWT_SECRET',
  'CORS_ORIGIN',
  'FEE_MANAGEMENT_ENABLED',
  'EDOCASTI_ALLOW_STARTUP_MIGRATIONS',
] as const) {
  const env = { ...valid };
  delete env[key];
  assert.throws(() => validateProductionEnvironment(env), new RegExp(key));
}

assert.throws(
  () => validateProductionEnvironment({ ...valid, CORS_ORIGIN: 'https://portal.example.edu/path' }),
  /bare origin/
);
assert.throws(
  () => validateProductionEnvironment({ ...valid, CORS_ORIGIN: 'http://portal.example.edu' }),
  /must use HTTPS/
);
assert.throws(
  () => validateProductionEnvironment({ ...valid, JWT_SECRET: 'short' }),
  /at least 32/
);

assert.throws(
  () => validateProductionEnvironment({ ...valid, EDOCASTI_DATABASE_ADAPTER: 'postgres' }),
  /EDOCASTI_DATABASE_ADAPTER must be mysql/
);
assert.throws(
  () => validateProductionEnvironment({ ...valid, DATABASE_URL: 'postgresql://user:password@localhost/edocasti_prod' }),
  /must use the MySQL protocol/
);
assert.throws(
  () => validateProductionEnvironment({ ...valid, DATABASE_URL: 'mysql://user:password@db.example.com/edocasti_prod', MYSQL_SSL: 'false' }),
  /must enable MYSQL_SSL=true/
);
assert.throws(
  () => validateProductionEnvironment({ ...valid, DATABASE_URL: 'mysql://user:password@db.example.com/edocasti_prod', EDOCASTI_EXPECTED_DATABASE_HOST: 'localhost', MYSQL_SSL: 'true' }),
  /DATABASE_URL host must match EDOCASTI_EXPECTED_DATABASE_HOST/
);
assert.throws(
  () => validateProductionEnvironment({ ...valid, EDOCASTI_ALLOW_STARTUP_MIGRATIONS: 'true' }),
  /EDOCASTI_ALLOW_STARTUP_MIGRATIONS must be false/
);

assert.throws(
  () => validateProductionEnvironment({ ...valid, EDOCASTI_PAYMENT_SIMULATION: 'true' }),
  /EDOCASTI_PAYMENT_SIMULATION must not be enabled in production/
);

assert.throws(
  () => validateProductionEnvironment({ ...valid, EDOCASTI_READ_ONLY_DATA: 'true' }),
  /inspection-only mode/
);
assert.throws(
  () => validateProductionEnvironment({ ...valid, DATABASE_URL: '' }),
  /DATABASE_URL is required/
);

const paystackLive = {
  ...valid,
  PAYSTACK_ENABLED: 'true',
  PAYSTACK_MODE: 'live',
  PAYSTACK_SECRET_KEY: 'sk_live_edocasti123456',
  PAYSTACK_WEBHOOK_SECRET: 'whsec_edocasti_webhook_secret',
  PAYSTACK_CALLBACK_URL: 'https://portal.example.edu/student/payments/paystack/callback',
  PAYSTACK_LIVE_PAYMENTS_APPROVED: 'true',
} as NodeJS.ProcessEnv;
assert.throws(() => validateProductionEnvironment(paystackLive), /PAYSTACK_MYSQL_LEDGER_APPROVED/);
assert.doesNotThrow(() => validateProductionEnvironment({ ...paystackLive, PAYSTACK_MYSQL_LEDGER_APPROVED: 'true' }));
assert.throws(
  () => validateProductionEnvironment({ ...paystackLive, PAYSTACK_LIVE_PAYMENTS_APPROVED: 'false' }),
  /PAYSTACK_LIVE_PAYMENTS_APPROVED/
);
assert.throws(
  () => validateProductionEnvironment({ ...paystackLive, PAYSTACK_MODE: 'test' }),
  /PAYSTACK_MODE must be live/
);
assert.throws(
  () => validateProductionEnvironment({ ...paystackLive, PAYSTACK_SECRET_KEY: 'sk_test_edocasti123456' }),
  /live-key prefix/
);
assert.throws(
  () => validateProductionEnvironment({ ...paystackLive, PAYSTACK_WEBHOOK_SECRET: '' }),
  /PAYSTACK_WEBHOOK_SECRET/
);
assert.throws(
  () => validateProductionEnvironment({ ...paystackLive, PAYSTACK_CALLBACK_URL: 'http://portal.example.edu/callback' }),
  /must use HTTPS/
);



// Importing the database module with invalid production persistence settings
// must fail before it creates the configured local JSON data directory.
const isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'edocasti-b3-'));
const forbiddenDataDirectory = path.join(isolatedRoot, 'must-not-be-created');
const forbiddenDataFile = path.join(forbiddenDataDirectory, 'database.json');

try {
  const child = spawnSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e', "await import('./server/db.ts')"],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_ENV: 'production',
        DATABASE_URL: '',
        EDOCASTI_DATABASE_ADAPTER: 'mysql',
        EDOCASTI_ALLOW_STARTUP_MIGRATIONS: 'false',
        EDOCASTI_EXPECTED_DATABASE_NAME: '',
        EDOCASTI_DATA_FILE: forbiddenDataFile,
      },
    }
  );

  assert.notEqual(child.status, 0, 'Database module import must reject invalid production configuration.');
  assert.match(
    child.stderr + child.stdout,
    /Production configuration rejected/,
    'Database module import must fail through the production configuration guard.'
  );
  assert.equal(
    fs.existsSync(forbiddenDataDirectory),
    false,
    'Invalid production startup must not create the local JSON data directory.'
  );
} finally {
  fs.rmSync(isolatedRoot, { recursive: true, force: true });
}

console.log('RESULT: production readiness configuration and startup-order tests passed');
