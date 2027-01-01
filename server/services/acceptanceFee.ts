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

  const studentId = String(student.id || '');
  if (!studentId) return false;

  const corrections = Array.isArray(state.feeStatusCorrections) ? state.feeStatusCorrections : [];
  const latestCorrection = corrections
    .filter((entry: any) =>
      String(entry.studentId) === studentId &&
      String(entry.status || '').toUpperCase() === 'UNPAID' &&
      (
        String(entry.feeItemId) === `acceptance-${studentId}` ||
        (state.studentFeeObligations || []).some((ob: any) =>
          String(entry.feeItemId) === `obligation-${ob.id}` &&
          String(ob.studentId ?? ob.student_id) === studentId &&
          /acceptance/i.test(String(ob.feeNameSnapshot ?? ob.fee_name_snapshot ?? ob.title ?? ''))
        )
      )
    )
    .sort((left: any, right: any) =>
      Date.parse(String(right.correctedAt || '')) - Date.parse(String(left.correctedAt || ''))
    )[0];
  const resetAt = latestCorrection
    ? Date.parse(String(latestCorrection.correctedAt || ''))
    : 0;

  const acceptanceInvoices = (state.invoices || []).filter((invoice: any) =>
    String(invoice.studentId) === studentId &&
    (String(invoice.id || '').startsWith('inv-acc-') ||
      /acceptance/i.test(String(invoice.title || '')))
  );
  const acceptanceObligations = (state.studentFeeObligations || []).filter((ob: any) =>
    String(ob.studentId ?? ob.student_id) === studentId &&
    /acceptance/i.test(String(ob.feeNameSnapshot ?? ob.fee_name_snapshot ?? ob.title ?? ''))
  );
  const acceptanceObligationIds = new Set(acceptanceObligations.map((ob: any) => String(ob.id)));
  const acceptanceInvoiceIds = new Set(acceptanceInvoices.map((invoice: any) => String(invoice.id)));
  const acceptanceItemIds = new Set([
    `acceptance-${studentId}`,
    ...Array.from(acceptanceObligationIds, (id) => `obligation-${id}`),
  ]);

  const seenProviderTransactions = new Set<string>();
  const verifiedPayments = (state.payments || []).filter((payment: any) => {
    if (String(payment.studentId) !== studentId) return false;
    if (String(payment.feeType || '').toUpperCase() === 'APPLICATION_FEE') return false;
    if (String(payment.status || '').toUpperCase() !== 'VERIFIED') return false;
    if (!payment.verifiedAt || !payment.providerTransactionId) return false;
    const provider = String(payment.provider || '').toUpperCase();
    if (!['PAYSTACK', 'EDOCASTI_SIMULATION'].includes(provider)) return false;
    const paidAt = Date.parse(String(payment.verifiedAt));
    if (!Number.isFinite(paidAt) || (resetAt > 0 && paidAt <= resetAt)) return false;

    const itemId = String(payment.feeItemId || '');
    const obligationId = String(payment.obligationId || '');
    const invoiceId = String(payment.invoiceId || '');
    const description = String(
      payment.title || payment.feeTitle || payment.purpose ||
      payment.paymentType || payment.description || payment.category || ''
    );
    const matchesAcceptance = (
      acceptanceItemIds.has(itemId) ||
      acceptanceObligationIds.has(obligationId) ||
      acceptanceInvoiceIds.has(invoiceId) ||
      (student.acceptancePaymentRef && String(payment.reference) === String(student.acceptancePaymentRef)) ||
      /acceptance/i.test(description)
    );
    if (!matchesAcceptance) return false;

    const transactionId = String(payment.providerTransactionId).trim();
    if (seenProviderTransactions.has(transactionId)) return false;
    seenProviderTransactions.add(transactionId);
    return true;
  });

  const verifiedPaid = verifiedPayments.reduce(
    (sum: number, payment: any) => sum + Math.max(0, Number(payment.amount) || 0),
    0
  );
  const obligationAmount = acceptanceObligations.reduce(
    (max: number, ob: any) => Math.max(max, Number(ob.amountDue ?? ob.amount_due) || 0),
    0
  );
  const invoiceAmount = acceptanceInvoices.reduce(
    (max: number, invoice: any) => Math.max(max, Number(invoice.amount) || 0),
    0
  );

  let configuredAmount = 0;
  try {
    configuredAmount = resolveAcceptanceFeeAmount(state, student);
  } catch {
    configuredAmount = 0;
  }
  const requiredAmount = obligationAmount || invoiceAmount || configuredAmount;
  return requiredAmount > 0 && verifiedPaid + 0.001 >= requiredAmount;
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
