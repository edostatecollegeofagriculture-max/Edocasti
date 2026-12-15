import type { NextFunction, Request, Response } from 'express';
import { authenticateToken, type AuthenticatedRequest } from './auth';
import { db } from './db';

const PUBLIC_SETTING_FIELDS = [
  'institutionName',
  'shortName',
  'motto',
  'state',
  'country',
  'currentSession',
  'currentSemester',
  'admissionsOpen',
  'courseRegistrationOpen',
  'feePaymentRequiredForReg',
  'contactEmail',
  'contactPhone',
  'address',
  'caMaxMarks',
  'examMaxMarks',
  'applicationOpenDate',
  'applicationCloseDate',
  'registrationDeadline',
  'logoUrl',
] as const;

/** Return only explicitly public institution settings to unauthenticated visitors. */
export function selectPublicSettings(settings: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const field of PUBLIC_SETTING_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(settings, field)) {
      result[field] = settings[field];
    }
  }
  return result;
}

/**
 * The public website needs a small subset of settings. Do not expose the full
 * CMS/settings record (bank details, signature assets, or future internal
 * settings) to unauthenticated requests.
 */
export function publicSettingsGuard(req: Request, res: Response, next: NextFunction): void {
  if (req.method.toUpperCase() !== 'GET' || req.path !== '/api/v1/settings') {
    next();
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
