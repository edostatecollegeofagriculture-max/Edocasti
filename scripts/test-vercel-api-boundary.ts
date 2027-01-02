import assert from 'node:assert/strict';
import handler from '../api/[...path].ts';

type MockResponse = {
  headers: Record<string, string>;
  statusCode: number;
  body: string;
  setHeader(name: string, value: string): void;
  end(body?: string): void;
};

function invoke(method: string, url: string) {
  const response: MockResponse = {
    headers: {},
    statusCode: 200,
    body: '',
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    end(body = '') { this.body = body; },
  };
  handler({ method, url } as any, response as any);
  return response;
}

const health = invoke('GET', '/api/health');
assert.equal(health.statusCode, 503);
assert.equal(health.headers['cache-control'], 'no-store');
assert.equal(health.headers['content-type'], 'application/json; charset=utf-8');
const healthBody = JSON.parse(health.body);
assert.equal(healthBody.status, 'NOT_READY');
assert.equal(healthBody.code, 'SERVERLESS_PERSISTENCE_NOT_READY');

const login = invoke('POST', '/api/v1/auth/login');
assert.equal(login.statusCode, 503);
assert.equal(JSON.parse(login.body).code, 'SERVERLESS_PERSISTENCE_NOT_READY');

const mutation = invoke('POST', '/api/v1/fees/catalog');
assert.equal(mutation.statusCode, 503);
assert.equal(JSON.parse(mutation.body).success, false);

const options = invoke('OPTIONS', '/api/v1/auth/login');
assert.equal(options.statusCode, 204);
assert.equal(options.body, '');
assert.equal(options.headers.allow, 'GET, POST, PUT, PATCH, DELETE, OPTIONS');

console.log('Vercel API boundary checks passed: health, API fail-closed, no-store headers and OPTIONS.');
