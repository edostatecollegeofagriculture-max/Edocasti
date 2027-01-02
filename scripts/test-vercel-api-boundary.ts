import assert from 'node:assert/strict';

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

console.log('Vercel API configuration guards passed: no Neon URL or JWT secret means no DB operation.');
