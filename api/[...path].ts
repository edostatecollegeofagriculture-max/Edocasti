import type { IncomingMessage, ServerResponse } from 'node:http';

type VercelRequest = IncomingMessage & {
  method?: string;
  url?: string;
};

/**
 * Temporary fail-closed Vercel API boundary.
 *
 * The existing Express API still depends on process-local whole-document state
 * for many routes. That persistence model is not safe across serverless
 * invocations. Do not mount the full Express router here until each enabled
 * route is backed by a verified durable repository.
 *
 * Vercel can serve the static Vite frontend while API calls receive an explicit
 * JSON 503 instead of accidentally receiving the SPA HTML or mutating ephemeral
 * state. This boundary deliberately performs no database connection, migration,
 * provider request, or data mutation.
 */
export default function handler(req: VercelRequest, res: ServerResponse): void {
  const pathname = (req.url || '/').split('?')[0].replace(/\\/+$/, '') || '/';
  const isHealthCheck = pathname === '/api/health' || pathname === '/health';

  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method === 'OPTIONS') {
    res.setHeader('Allow', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.statusCode = 204;
    res.end();
    return;
  }

  res.statusCode = 503;
  res.end(JSON.stringify({
    success: false,
    status: 'NOT_READY',
    service: 'EDOCASTI API',
    code: 'SERVERLESS_PERSISTENCE_NOT_READY',
    message: isHealthCheck
      ? 'The Vercel frontend is available, but API persistence has not yet been approved for serverless hosting.'
      : 'EDOCASTI API operations are temporarily unavailable while durable serverless persistence is being completed.',
  }));
}
