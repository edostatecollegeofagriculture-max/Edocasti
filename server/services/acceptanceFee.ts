import { utcNowIso } from '../db';


const ALLOWED_CHANNELS = new Set(['Remita', 'Bank Transfer', 'Interswitch', 'Card']);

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
  if (student.acceptanceFeePaid === true) return true;

  const studentId = student.id;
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
  state: Record<string, any>,
  student: Record<string, any>,
  requestedChannel?: string | null
) {
  const err: any = new Error(
    'Online payment settlement is disabled until verified payment-provider integration is configured.'
  );
  err.statusCode = 503;
  err.code = 'PAYMENT_PROVIDER_NOT_CONFIGURED';
  throw err;
  const existingAmount = student.acceptanceFeeAmount;
  const amount =
    existingAmount && Number(existingAmount) > 0
      ? Number(existingAmount)
      : resolveAcceptanceFeeAmount(state, student);

  const studentId = student.id;
  if (!Array.isArray(state.invoices)) state.invoices = [];
  if (!Array.isArray(state.payments)) state.payments = [];
  const invoices: any[] = state.invoices;
  const payments: any[] = state.payments;

  const existingPaidInv = invoices.find(
    (inv) =>
      inv.studentId === studentId &&
      inv.status === 'PAID' &&
      (String(inv.id || '').startsWith('inv-acc-') || String(inv.title || '').toLowerCase().includes('acceptance'))
  );

  const nowMs = Date.now();
  const nowIso = utcNowIso();
  const currentSession = state.settings?.currentSession || student.sessionAdmitted || '2025/2026';

  if (hasStudentPaidAcceptanceFee(state, student)) {
    const existingTx = payments.find(
      (p) =>
        p.studentId === studentId &&
        ((existingPaidInv && p.invoiceId === existingPaidInv.id) ||
          (student.acceptancePaymentRef && p.reference === student.acceptancePaymentRef))
    );
    student.acceptanceFeePaid = true;
    student.acceptanceFeeAmount = amount;
    const invObj = existingPaidInv || {
      id: `inv-acc-settled-${studentId}`,
      invoiceNumber: `INV/${String(currentSession).slice(0, 4)}/ACC-${String(studentId).slice(-4)}`,
      studentId,
      session: currentSession,
      title: 'Admission Acceptance Fee',
      amount,
      amountPaid: amount,
      status: 'PAID',
      dueDate: nowIso.split('T')[0],
      createdAt: student.acceptancePaidAt || nowIso,
    };
    const txObj = existingTx || {
      id: `pay-acc-${nowMs}`,
      reference: student.acceptancePaymentRef || `EDOCASTI-ACC-${String(nowMs).slice(-6)}`,
      invoiceId: invObj.id,
      studentId,
      amount,
      channel: 'Remita',
      status: 'VERIFIED',
      providerReference: `RRR-ACC-${String(nowMs).slice(-6)}`,
      paidAt: student.acceptancePaidAt || nowIso,
      verifiedBy: 'Mock Payment Gateway Reconciler',
    };
    return { student, invoice: invObj, transaction: txObj, alreadyPaid: true };
  }

  const channel = requestedChannel && ALLOWED_CHANNELS.has(requestedChannel) ? requestedChannel : 'Remita';

  let invoice = invoices.find(
    (inv) =>
      inv.studentId === studentId &&
      inv.status !== 'PAID' &&
      (String(inv.id || '').startsWith('inv-acc-') || String(inv.title || '').toLowerCase().includes('acceptance'))
  );

  if (!invoice) {
    invoice = {
      id: `inv-acc-${nowMs}`,
      invoiceNumber: `INV/${String(currentSession).slice(0, 4)}/${Math.floor(10000 + Math.random() * 90000)}`,
      studentId,
      session: currentSession,
      title: 'Admission Acceptance Fee (Clearance)',
      amount,
      amountPaid: amount,
      status: 'PAID',
      dueDate: nowIso.split('T')[0],
      createdAt: nowIso,
    };
    invoices.unshift(invoice);
  } else {
    invoice.amountPaid = invoice.amount;
    invoice.status = 'PAID';
  }

  const ref = `EDOCASTI-ACC-${String(nowMs).slice(-6)}${Math.floor(100 + Math.random() * 900)}`;
  const transaction = {
    id: `pay-acc-${nowMs}`,
    reference: ref,
    invoiceId: invoice.id,
    studentId,
    amount: invoice.amount,
    channel,
    status: 'VERIFIED',
    providerReference: `MOCK-RRR-${Math.floor(1000 + Math.random() * 9000)}-${String(nowMs).slice(-4)}`,
    paidAt: nowIso,
    verifiedBy: 'Mock Acceptance Gateway Reconciler',
  };
  payments.unshift(transaction);

  student.acceptanceFeePaid = true;
  student.acceptancePaidAt = nowIso;
  student.acceptancePaymentRef = ref;
  student.acceptanceFeeAmount = invoice.amount;

  return { student, invoice, transaction, alreadyPaid: false };
}

