import type { NextFunction, Request, Response } from 'express';
import { authenticateToken, type AuthenticatedRequest } from './auth';
import { db } from './db';
import { isPublicFeeScheduleRequest, isPublicSettingsRequest, selectPublicFeeSchedules, selectPublicSettings } from './publicSettings';

/**
 * The public website needs a small subset of settings. Do not expose the full
 * CMS/settings record (bank details, signature assets, or future internal
 * settings) to unauthenticated requests.
 */
export function publicSettingsGuard(req: Request, res: Response, next: NextFunction): void {
  if (!isPublicSettingsRequest(req.method, req.path)) {
    next();
    return;
  }

  if (isPublicFeeScheduleRequest(req.method, req.path)) {
    const schedules = db.getState().feeSchedules || [];
    res.json({ success: true, feeSchedules: selectPublicFeeSchedules(schedules) });
    return;
  }

  const authHeader = String(req.headers.authorization || '');
  const settings = db.getState().settings || {};
  if (authHeader.startsWith('Bearer ')) {
    authenticateToken(req as AuthenticatedRequest, res, () => {
      const actor = (req as AuthenticatedRequest).user;
      if (actor && ['SUPER_ADMIN', 'INSTITUTION_ADMIN'].includes(actor.role)) {
        next();
        return;
      }
      res.json({ success: true, settings: selectPublicSettings(settings) });
    });
    return;
  }

  res.json({ success: true, settings: selectPublicSettings(settings) });
}
