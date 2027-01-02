import type { Request, Response } from 'express';
import { handleVercelApi } from '../server/vercelApi';

/**
 * Vercel Node Function catch-all. Only the isolated PostgreSQL-backed
 * authentication endpoints are enabled; all other API routes fail closed.
 * No startup migrations or legacy application-state store are loaded.
 */
export default function handler(req: Request, res: Response): unknown {
  return handleVercelApi(req, res);
}
