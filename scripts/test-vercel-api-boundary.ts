import assert from 'node:assert/strict';
import fs from 'node:fs';

for (const key of [
  'DATABASE_URL', 'EDOCASTI_EXPECTED_DATABASE_HOST',
  'EDOCASTI_EXPECTED_DATABASE_NAME', 'JWT_SECRET',
]) delete process.env[key];

const { handleVercelApi } = await import('../server/vercelApi');

function invoke(method: string, url: string) {
  const result: { statusCode: number; body: any } = { statusCode: 200, body: null };
  const response = {
    status(code: number) { result.statusCode = code; return this; },
    json(body: unknown) { result.body = body; return this; },
  };
  handleVercelApi({ method, url, headers: {} } as any, response as any);
  return result;
}

const health = invoke('GET', '/api/health');
assert.equal(health.statusCode, 503);
assert.equal(health.body.code, 'HOSTED_DATABASE_NOT_CONFIGURED');

const login = invoke('POST', '/api/v1/auth/login');
assert.equal(login.statusCode, 503);
assert.equal(login.body.status, 'NOT_READY');

const hostedSource = fs.readFileSync(new URL('../server/vercelApi.ts', import.meta.url), 'utf8');
assert.match(hostedSource, /postgresAuthRepository\.createSession/);
assert.match(hostedSource, /information_schema\.columns/);
assert.match(hostedSource, /RELATIONAL_AUTH_STUDENT_OR_FEE_SCHEMA_INCOMPLETE/);
assert.match(hostedSource, /postgresUserCredentialRepository\.findCredentialsByEmail/);
assert.match(hostedSource, /!user\.isActive \|\| user\.isLocked/);
assert.match(hostedSource, /Keep the public response identical/);
assert.doesNotMatch(hostedSource, /Account is deactivated|Account is locked/);
assert.doesNotMatch(hostedSource, /Account locked after 5 failed attempts/);
assert.match(hostedSource, /postgresStudentRepository\.findById/);
assert.match(hostedSource, /postgresStudentFeeEvidenceRepository\.findByStudentId/);
assert.match(hostedSource, /\/api\/v1\/students\/:studentId\/fee-evidence/);
assert.match(hostedSource, /Impersonation sessions cannot access student fee records/);
assert.match(hostedSource, /You are not authorized to view student fee evidence/);
assert.match(hostedSource, /Student fee evidence is temporarily unavailable/);
assert.match(hostedSource, /RELATIONAL_AUTH_STUDENT_AND_FEE_SCHEMA_READY/);
assert.match(hostedSource, /'matric_number'/);
assert.match(hostedSource, /'programmes\.name'/);
assert.match(hostedSource, /'departments\.name'/);
assert.match(hostedSource, /'schools\.name'/);
assert.match(hostedSource, /student_fee_obligations/);
assert.match(hostedSource, /student_payments/);
assert.match(hostedSource, /student_payment_allocations/);
assert.match(hostedSource, /payment_provider_attempts/);
assert.match(hostedSource, /fee_name_snapshot/);
assert.match(hostedSource, /amount_allocated/);
assert.match(hostedSource, /provider_transaction_id/);
assert.match(hostedSource, /verified_at/);
assert.match(hostedSource, /\/api\/v1\/students\/:studentId\/summary/);
assert.match(hostedSource, /req\.authUser\.role !== 'SUPER_ADMIN'/);
assert.match(hostedSource, /req\.authImpersonated = Boolean\(tokenImpersonator\)/);
assert.match(hostedSource, /if \(req\.authImpersonated\)/);
assert.match(hostedSource, /Impersonation sessions cannot access student records/);
assert.match(hostedSource, /Impersonation sessions cannot change account credentials/);
assert.match(hostedSource, /Student records are temporarily unavailable/);
assert.match(hostedSource, /API_ROUTE_NOT_MIGRATED/);
assert.doesNotMatch(hostedSource, /from ['"].*\/db['"]/);
assert.doesNotMatch(hostedSource, /runPendingMigrations|initializePersistentStore/);
const functionSource = fs.readFileSync(new URL('../api/[...path].ts', import.meta.url), 'utf8');
assert.match(functionSource, /handleVercelApi/);

console.log('Vercel API checks passed: missing credentials fail closed; durable auth, restricted read-only student and fee-evidence routes, and their schema readiness checks are wired; legacy state and migrations are excluded.');
