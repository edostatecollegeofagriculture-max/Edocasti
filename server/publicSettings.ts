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
  'studentIdCardHeader',
  'studentIdCardBackHeader',
  'studentIdCardTemplate',
  'studentIdCardFooter',  'logoUrl',
  'basicApplicationFee',
  'ndApplicationFee',
  'hndApplicationFee',
  'acceptanceFee',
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

/** Keep public fee schedule responses limited to fields required by the public catalogue. */
export function selectPublicFeeSchedules(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
    const row = item as Record<string, unknown>;
    if (row.isActive === false) return [];
    const amount = typeof row.amount === 'number' ? row.amount : Number(row.amount);
    if (!Number.isFinite(amount) || amount < 0) return [];
    return [{
      id: typeof row.id === 'string' ? row.id : '',
      title: typeof row.title === 'string' ? row.title : '',
      category: typeof row.category === 'string' ? row.category : '',
      level: typeof row.level === 'string' ? row.level : 'All',
      session: typeof row.session === 'string' ? row.session : '',
      amount,
      programmeId: typeof row.programmeId === 'string' ? row.programmeId : null,
    }];
  });
}

export function isPublicFeeScheduleRequest(method: string, requestPath: string): boolean {
  const normalizedPath = requestPath.split('?')[0].replace(/\/+$/, '').toLowerCase();
  return method.toUpperCase() === 'GET' && normalizedPath === '/api/v1/finance/fee-schedules';
}
