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

/** Normalize Express' case-insensitive and non-strict route matching before guarding it. */
export function isPublicSettingsRequest(method: string, requestPath: string): boolean {
  const normalizedPath = requestPath.split('?')[0].replace(/\/+$/, '').toLowerCase();
  return method.toUpperCase() === 'GET' && normalizedPath === '/api/v1/settings';
}
