import type { Response } from 'express';
import { db } from '../db';

export async function sendJsonAfterPersistence(
  res: Response,
  body: unknown,
  statusCode?: number,
  options: { persistOnError?: boolean } = {}
): Promise<Response> {
  const targetStatus = statusCode ?? res.statusCode;

  if (targetStatus >= 400 && !options.persistOnError) {
    return res.status(targetStatus).json(body);
  }

  try {
    await db.flushPendingWrites();
    return res.status(targetStatus).json(body);
  } catch (error) {
    console.error(
      '[EDOCASTI] Route response withheld because persistence could not be confirmed:',
      error instanceof Error ? error.message : 'Unknown persistence error'
    );
    return res.status(503).json({
      success: false,
      message:
        'The operation could not be confirmed as persisted. Please check the current record before retrying.',
    });
  }
}
