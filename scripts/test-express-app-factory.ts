import assert from 'node:assert/strict';
import { createServer } from 'node:http';

process.env.NODE_ENV = 'test';

const { createApp } = await import('../server/app');
const app = await createApp({ includeFrontend: false });
const server = createServer(app);

try {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const missingApiResponse = await fetch(`${baseUrl}/api/__app_factory_probe__`);
  assert.equal(missingApiResponse.status, 404);
  assert.deepEqual(await missingApiResponse.json(), {
    success: false,
    message: 'API endpoint not found.',
  });
  assert.equal(missingApiResponse.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(missingApiResponse.headers.get('x-powered-by'), null);

  const optionsResponse = await fetch(`${baseUrl}/api/v1/__app_factory_probe__`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://portal.example.edu' },
  });
  assert.equal(optionsResponse.status, 204);
  assert.equal(optionsResponse.headers.get('access-control-allow-origin'), 'https://portal.example.edu');
  assert.match(optionsResponse.headers.get('access-control-allow-methods') || '', /POST/);

  console.log('RESULT: Express app factory builds without startup side effects and preserves core middleware responses.');
} finally {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}
