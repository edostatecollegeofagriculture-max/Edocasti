import assert from 'node:assert/strict';
import { validateProductionEnvironment } from '../server/productionReadiness';

const valid = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://user:password@example.invalid/app',
  EDOCASTI_USE_POSTGRES_STATE: 'true',
  EDOCASTI_EXPECTED_DATABASE_NAME: 'edocasti_prod',
  JWT_SECRET: 'a'.repeat(48),
  CORS_ORIGIN: 'https://portal.example.edu,https://admin.example.edu',
  FEE_MANAGEMENT_ENABLED: 'false',
  EDOCASTI_ALLOW_STARTUP_MIGRATIONS: 'true',
} as NodeJS.ProcessEnv;

assert.equal(validateProductionEnvironment({ NODE_ENV: 'development' }) , null);
assert.deepEqual(validateProductionEnvironment(valid)?.corsOrigins, [
  'https://portal.example.edu',
  'https://admin.example.edu',
]);

for (const key of [
  'DATABASE_URL',
  'EDOCASTI_USE_POSTGRES_STATE',
  'EDOCASTI_EXPECTED_DATABASE_NAME',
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
  () => validateProductionEnvironment({ ...valid, EDOCASTI_USE_POSTGRES_STATE: 'false' }),
  /EDOCASTI_USE_POSTGRES_STATE must be true/
);
assert.throws(
  () => validateProductionEnvironment({ ...valid, EDOCASTI_READ_ONLY_DATA: 'true' }),
  /inspection-only mode/
);
assert.throws(
  () => validateProductionEnvironment({ ...valid, DATABASE_URL: '' }),
  /DATABASE_URL is required/
);
console.log('RESULT: production readiness configuration tests passed');
