import type { Request, Response } from 'express';

/**
 * Vercel Node Function catch-all. Only the isolated PostgreSQL-backed
 * authentication endpoints are enabled; all other API routes fail closed.
 * No startup migrations or legacy application-state store are loaded.
 *
 * Load the hosted API inside the handler so module-initialization failures
 * become observable runtime errors instead of terminating the invocation
 * before the function can report a controlled response.
 */
export default async function handler(req: Request, res: Response): Promise<unknown> {
  try {
    const { handleVercelApi } = await import('../server/vercelApi');
    return handleVercelApi(req, res);
  } catch (error) {
    const failure = error instanceof Error
      ? { name: error.name, message: error.message }
      : { name: 'UnknownError', message: String(error) };

    // Do not log environment variables, request headers, or database credentials.
    console.error('[EDOCASTI] Hosted API module initialization failed:', failure);

    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        status: 'ERROR',
        code: 'API_INITIALIZATION_FAILED',
        message: 'The hosted API could not initialize.',
      });
    }
    return undefined;
  }
}
