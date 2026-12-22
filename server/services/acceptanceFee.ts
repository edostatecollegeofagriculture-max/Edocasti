export function resolveAcceptanceFeeAmount(state: Record<string, any>, student?: Record<string, any> | null): number {
  const cmsAcceptanceFee = Number(state.settings?.acceptanceFee || 0);
  const fallbackFee = Number.isFinite(cmsAcceptanceFee) && cmsAcceptanceFee > 0 ? cmsAcceptanceFee : 0;
  const schedules = (state.feeSchedules || []).filter(
    (fee: any) =>
      String(fee.category || '').trim().toLowerCase() === 'acceptance' &&
      typeof fee.amount === 'number' &&
      fee.amount > 0
  );
  if (schedules.length === 0) {
    if (fallbackFee > 0) return fallbackFee;
    throw new Error('CMS_CONFIG_MISSING: acceptanceFee');
  }

  if (student) {
    const currentSession = state.settings?.currentSession;
    for (const fee of schedules) {
      if (
        fee.programmeId === student.programmeId &&
        (!fee.level || fee.level === 'All' || fee.level === student.level) &&
        (!fee.session || fee.session === student.sessionAdmitted || fee.session === currentSession)
      ) {
        return Number(fee.amount);
      }
    }
    for (const fee of schedules) {
      if (fee.programmeId === student.programmeId) {
        return Number(fee.amount);
      }
    }
    for (const fee of schedules) {
      if (!fee.programmeId && (!fee.level || fee.level === 'All' || fee.level === student.level)) {
        return Number(fee.amount);
      }
    }
  }

  if (fallbackFee > 0) return fallbackFee; throw new Error('CMS_CONFIG_MISSING: acceptanceFee');
}

export function hasStudentPaidAcceptanceFee(state: Record<string, any>, student?: Record<string, any> | null): boolean {
  if (!student) return false;

  const studentId = student.id;
  const corrections = Array.isArray(state.feeStatusCorrections) ? state.feeStatusCorrections : [];
  const latestCorrection = corrections.find((entry: any) =>
    String(entry.studentId) === String(studentId) &&
    (
      String(entry.feeItemId) === `acceptance-${studentId}` ||
      (state.studentFeeObligations || []).some((ob: any) =>
        String(entry.feeItemId) === `obligation-${ob.id}` &&
        String(ob.studentId ?? ob.student_id) === String(studentId) &&
        /acceptance/i.test(String(ob.feeNameSnapshot ?? ob.fee_name_snapshot ?? ob.title ?? ''))
      )
    )
  );
  const reset = latestCorrection && String(latestCorrection.status || '').toUpperCase() === 'UNPAID'
    ? latestCorrection
    : null;
  if (reset) {
    const obligation = (state.studentFeeObligations || []).find((ob: any) =>
      String(ob.studentId ?? ob.student_id) === String(studentId) &&
      /acceptance/i.test(String(ob.feeNameSnapshot ?? ob.fee_name_snapshot ?? ob.title ?? ''))
    );
    const obligationPaidAt = obligation?.lastPaymentAt || obligation?.last_payment_at;
    const obligationPaidAfterReset = Boolean(
      obligation &&
      Number(obligation.balance ?? obligation.balance) <= 0 &&
      String(obligation.status || '').toUpperCase() === 'PAID' &&
      obligationPaidAt &&
      Date.parse(String(obligationPaidAt)) > Date.parse(String(reset.correctedAt || ''))
    );
    const studentPaidAfterReset = Boolean(
      student.acceptanceFeePaid === true &&
      student.acceptancePaidAt &&
      Date.parse(String(student.acceptancePaidAt)) > Date.parse(String(reset.correctedAt || ''))
    );
    return obligationPaidAfterReset || studentPaidAfterReset;
  }
  if (student.acceptanceFeePaid === true) return true;
  for (const inv of state.invoices || []) {
    if (
      inv.studentId === studentId &&
      inv.status === 'PAID' &&
      (String(inv.id || '').startsWith('inv-acc-') || String(inv.title || '').toLowerCase().includes('acceptance'))
    ) {
      return true;
    }
  }

  for (const ob of state.studentFeeObligations || []) {
    if (
      ob.studentId === studentId &&
      Number(ob.balance || 0) <= 0 &&
      ob.status === 'PAID' &&
      String(ob.feeNameSnapshot || '').toLowerCase().includes('acceptance')
    ) {
      return true;
    }
  }

  return false;
}

export function settleStudentAcceptanceFeeMock(
  _state: Record<string, any>,
  _student: Record<string, any>,
  _requestedChannel?: string | null
): never {
  const err = new Error(
    'Online payment settlement is disabled until verified payment-provider integration is configured.'
  ) as Error & { statusCode: number; code: string };
  err.statusCode = 503;
  err.code = 'PAYMENT_PROVIDER_NOT_CONFIGURED';
  throw err;
}
