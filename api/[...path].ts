import type { Request, Response } from 'express';
import { handleVercelApi } from '../server/vercelApi';

/**
 * Vercel Node Function catch-all. Only the isolated PostgreSQL-backed
 * authentication endpoints are enabled; all other API routes fail closed.
 * No startup migrations or legacy application-state store are loaded.
 *
 * Keep this as a static local import so Vercel's function bundler includes
 * the hosted API module and its dependencies in the function artifact.
 */
export default function handler(req: Request, res: Response): unknown {
  return handleVercelApi(req, res);
}
