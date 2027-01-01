import type { NextFunction, Request, Response } from 'express';

type Bucket = { count: number; resetAt: number };
type Policy = { method: string; path: string; limit: number; windowMs: number; label: string };

const POLICIES: Policy[] = [
  { method: 'POST', path: '/api/v1/auth/login', limit: 10, windowMs: 15 * 60 * 1000, label: 'login' },
  { method: 'POST', path: '/api/v1/auth/forgot-password', limit: 5, windowMs: 15 * 60 * 1000, label: 'password reset requests' },
  { method: 'POST', path: '/api/v1/auth/reset-password', limit: 10, windowMs: 15 * 60 * 1000, label: 'password reset attempts' },
  { method: 'POST', path: '/api/v1/auth/register-applicant', limit: 10, windowMs: 60 * 60 * 1000, label: 'applicant registrations' },
  { method: 'POST', path: '/api/v1/admissions/apply', limit: 10, windowMs: 60 * 60 * 1000, label: 'admission applications' },
  { method: 'POST', path: '/api/v1/admissions/upload-guest-document', limit: 20, windowMs: 60 * 60 * 1000, label: 'guest document uploads' },
  { method: 'POST', path: '/api/v1/paystack/initialize', limit: 5, windowMs: 10 * 60 * 1000, label: 'Paystack checkout initializations' },
  { method: 'GET', path: '/api/v1/paystack/verify/', limit: 20, windowMs: 15 * 60 * 1000, label: 'Paystack transaction verifications' },
  { method: 'POST', path: '/api/v1/admissions/application-fee/paystack/initialize', limit: 5, windowMs: 10 * 60 * 1000, label: 'application-fee checkout initializations' },
  { method: 'POST', path: '/api/v1/admissions/application-fee/paystack/verify', limit: 20, windowMs: 15 * 60 * 1000, label: 'application-fee payment verifications' },
];

/** Deterministic fixed-window counter, exported for database-free regression tests. */
export function consumeRateLimit(
  buckets: Map<string, Bucket>,
  key: string,
  now: number,
  limit: number,
  windowMs: number
): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
  let bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + windowMs };
  }

  if (bucket.count >= limit) {
    buckets.set(key, bucket);
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
    };
  }

  bucket.count += 1;
  buckets.set(key, bucket);
  return {
    allowed: true,
    remaining: Math.max(0, limit - bucket.count),
    retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
  };
}

export function resolvePublicRateLimitPolicy(method: string, requestPath: string): Policy | null {
  const normalizedPath = requestPath.split('?')[0].replace(/\/+$/, '').toLowerCase();
  return POLICIES.find((item) => {
    if (item.method !== method.toUpperCase()) return false;
    return item.path.endsWith('/')
      ? normalizedPath.startsWith(item.path)
      : item.path === normalizedPath;
  }) || null;
}

const buckets = new Map<string, Bucket>();

export function publicRequestRateLimit(req: Request, res: Response, next: NextFunction): void {
  const policy = resolvePublicRateLimitPolicy(req.method, req.path);
  if (!policy) {
    next();
    return;
  }

  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const key = `${policy.label}:${ip}`;
  const now = Date.now();

  // Opportunistically remove expired entries to keep the process-local map bounded.
  if (buckets.size > 10000) {
    for (const [entryKey, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(entryKey);
    }
  }

  const result = consumeRateLimit(buckets, key, now, policy.limit, policy.windowMs);
  res.setHeader('RateLimit-Limit', String(policy.limit));
  res.setHeader('RateLimit-Remaining', String(result.remaining));
  res.setHeader('RateLimit-Reset', String(Math.ceil((now + result.retryAfterSeconds * 1000) / 1000)));

  if (!result.allowed) {
    res.setHeader('Retry-After', String(result.retryAfterSeconds));
    res.status(429).json({
      success: false,
      code: 'PUBLIC_REQUEST_RATE_LIMITED',
      message: `Too many ${policy.label} from this network. Please wait before trying again.`,
      retryAfterSeconds: result.retryAfterSeconds,
    });
    return;
  }

  next();
}
