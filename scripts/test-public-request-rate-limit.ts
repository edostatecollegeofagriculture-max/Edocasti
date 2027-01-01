import assert from 'node:assert/strict';
import { consumeRateLimit, resolvePublicRateLimitPolicy } from '../server/requestRateLimit';

assert.equal(resolvePublicRateLimitPolicy('POST', '/api/v1/auth/login')?.limit, 10);
assert.equal(resolvePublicRateLimitPolicy('POST', '/API/V1/AUTH/LOGIN/')?.limit, 10);
assert.equal(resolvePublicRateLimitPolicy('GET', '/api/v1/auth/login'), null);
assert.equal(resolvePublicRateLimitPolicy('POST', '/api/v1/paystack/initialize')?.limit, 5);
assert.equal(resolvePublicRateLimitPolicy('GET', '/api/v1/paystack/verify/EDOCASTI-PSK-1234-abcd')?.limit, 20);
assert.equal(resolvePublicRateLimitPolicy('GET', '/api/v1/paystack/verify/EDOCASTI-PSK-1234-abcd/')?.limit, 20);
assert.equal(resolvePublicRateLimitPolicy('POST', '/api/v1/admissions/application-fee/paystack/initialize')?.limit, 5);
assert.equal(resolvePublicRateLimitPolicy('POST', '/api/v1/admissions/application-fee/paystack/verify')?.limit, 20);

const buckets = new Map<string, { count: number; resetAt: number }>();
const first = consumeRateLimit(buckets, 'login:127.0.0.1', 1000, 2, 60000);
const second = consumeRateLimit(buckets, 'login:127.0.0.1', 2000, 2, 60000);
const third = consumeRateLimit(buckets, 'login:127.0.0.1', 3000, 2, 60000);

assert.equal(first.allowed, true);
assert.equal(first.remaining, 1);
assert.equal(second.allowed, true);
assert.equal(second.remaining, 0);
assert.equal(third.allowed, false);
assert.equal(third.retryAfterSeconds, 58);

// A separate client key has an independent budget.
assert.equal(consumeRateLimit(buckets, 'login:127.0.0.2', 3000, 2, 60000).allowed, true);

// Expired windows reset cleanly.
assert.equal(consumeRateLimit(buckets, 'login:127.0.0.1', 61000, 2, 60000).allowed, true);
process.stdout.write('Public request rate-limit tests passed.\n');
