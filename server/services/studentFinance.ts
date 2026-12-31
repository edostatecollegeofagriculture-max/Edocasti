import { utcNowIso } from '../db';
import { resolveAcceptanceFeeAmount } from './acceptanceFee';

export interface FeeLedgerItem {
  id: string;
  sourceType: 'ACCEPTANCE' | 'SCHEDULE' | 'INVOICE' | 'OBLIGATION';
  sourceId: string;
  invoiceId?: string;
  title: string;
  category: string;
  feeCode?: string;
  session: string;
  level?: string;
  dueDate?: string;
  isCompulsory: boolean;
  isDocumentFee?: boolean;
  documentType?: 'TRANSCRIPT' | 'FINAL_CERTIFICATE' | 'STATEMENT_OF_RESULT';
  amountDue: number;
  amountPaid: number;
  amountWaived: number;
  balanceRemaining: number;
  status: 'PAID' | 'PARTIAL' | 'UNPAID' | 'WAIVED';
  lastPaymentRef?: string;
  lastPaidAt?: string;
  waiverReason?: string;
  adminStatusOverride?: {
    status: 'PAID' | 'UNPAID';
    reason: string;
    correctedAt: string;
    correctedBy: string;
  };
}

export interface PendingPaymentRecord {
  id: string;
  reference: string;
  invoiceId?: string;
  feeItemId?: string;
  title: string;
  amount: number;
  channel: string;
  status: string;
  createdAt?: string;
}

export interface StudentFeeSummary {
  studentId: string;
  session: string;
  level: string;
  items: FeeLedgerItem[];
  paidItems: FeeLedgerItem[];
  outstandingItems: FeeLedgerItem[];
  outstandingCompulsoryItems: FeeLedgerItem[];
  totalApplicableAll: number;
  totalPaidAll: number;
  totalWaivedAll: number;
  totalOutstandingAll: number;
  totalApplicableCompulsory: number;
  totalPaidCompulsory: number;
  totalWaivedCompulsory: number;
  totalOutstandingCompulsory: number;
  acceptanceFeePaid: boolean;
  idCardEligible: boolean;
  payments: any[];
  pendingPayments: PendingPaymentRecord[];
  totalPendingVerification: number;
  waivers: any[];
  reconciliationNotes: string[];
}

export type DocumentCatalogFeeResolution =
  | {
      ok: true;
      feeCatalogItemId: string;
      feeCode: string;
      feeName: string;
      amount: number;
    }
  | {
      ok: false;
      errorCode: string;
      feeCode: string;
      message: string;
    };

export interface DocumentPaymentGateResult {
  eligible: boolean;
  docType: 'TRANSCRIPT' | 'FINAL_CERTIFICATE' | 'STATEMENT_OF_RESULT';
  blockingItems: FeeLedgerItem[];
  pendingVerificationItems: PendingPaymentRecord[];
  existingDocumentInvoice: any | null;
  documentFeeStatus: 'PAID' | 'PARTIAL' | 'UNPAID' | 'NOT_YET_ISSUED';
  documentFeeAmount: number | null;
  documentFeeCode: string;
  documentFeeCatalogItemId: string | null;
  documentFeeName: string | null;
  documentFeeSource: 'BURSARY_FEE_CATALOG' | 'EXISTING_INVOICE_SNAPSHOT' | 'UNAVAILABLE';
  documentFeeError: string | null;
  documentFeeErrorCode: string | null;
  summary: StudentFeeSummary;
  statusLines: string[];
}

const COMPULSORY_CATEGORIES = new Set([
  'acceptance',
  'tuition',
  'laboratory',
  'registration',
  'examination',
  'compulsory',
]);

function normalizeMoney(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n * 100) / 100;
}

function baseLevel(level: string): string {
  const clean = String(level || '').trim();
  if (/^ND\s*II/i.test(clean)) return 'ND II';
  if (/^ND\s*I\b/i.test(clean)) return 'ND I';
  if (/^HND\s*II/i.test(clean)) return 'HND II';
  if (/^HND\s*I\b/i.test(clean)) return 'HND I';
  return clean;
}

function extractLevelFromTitle(title: unknown): string {
  const clean = String(title || '').trim();
  const match = /\b(HND\s*II|HND\s*I|ND\s*II|ND\s*I)\b/i.exec(clean);
  return match ? baseLevel(match[1]) : '';
}

export function isConsolidatedGroupingInvoice(invoice: Record<string, any> | undefined | null): boolean {
  if (!invoice) return false;
  if (invoice.isConsolidatedGrouping === true) return true;
  const clean = String(invoice.title || '');
  return (
    /consolidated\s+(college\s+)?fees/i.test(clean) ||
    (/\bconsolidated\b/i.test(clean) && /\bfees\b/i.test(clean))
  );
}

function isAcceptanceTitleOrCategory(value: unknown): boolean {
  return /acceptance/i.test(String(value || ''));
}

export function inferDocumentTypeFromInvoice(
  invoice: Record<string, any> | undefined | null
): 'TRANSCRIPT' | 'FINAL_CERTIFICATE' | 'STATEMENT_OF_RESULT' | undefined {
  if (!invoice) return undefined;
  if (
    invoice.documentType === 'TRANSCRIPT' ||
    invoice.documentType === 'FINAL_CERTIFICATE' ||
    invoice.documentType === 'STATEMENT_OF_RESULT'
  ) {
    return invoice.documentType;
  }
  const title = String(invoice.title || '').toLowerCase();
  if (title.includes('statement of result')) return 'STATEMENT_OF_RESULT';
  if (title.includes('transcript')) return 'TRANSCRIPT';
  if (title.includes('certificate') || title.includes('diploma')) return 'FINAL_CERTIFICATE';
  return undefined;
}

export function isDocumentProcessingInvoice(invoice: Record<string, any> | undefined | null): boolean {
  if (!invoice) return false;
  if (String(invoice.id || '').startsWith('inv-doc-')) return true;
  return Boolean(inferDocumentTypeFromInvoice(invoice));
}

export function isScheduleCompulsory(schedule: Record<string, any>): boolean {
  if (typeof schedule.isCompulsory === 'boolean') return schedule.isCompulsory;
  const cat = String(schedule.category || '').trim().toLowerCase();
  if (COMPULSORY_CATEGORIES.has(cat)) return true;
  if (['hostel', 'optional', 'accommodation', 'excursion'].includes(cat)) return false;
  return true;
}

export function isInvoiceCompulsory(invoice: Record<string, any>): boolean {
  if (typeof invoice.isCompulsory === 'boolean') return invoice.isCompulsory;
  if (isDocumentProcessingInvoice(invoice)) return false;
  const title = String(invoice.title || '').toLowerCase();
  if (title.includes('hostel') || title.includes('optional') || title.includes('accommodation') || title.includes('excursion')) {
    return false;
  }
  return true;
}

function isVerifiedPayment(p: Record<string, any> | undefined | null): boolean {
  return Boolean(p && String(p.status || '').toUpperCase() === 'VERIFIED');
}

function isPendingPayment(p: Record<string, any> | undefined | null): boolean {
  if (!p) return false;
  const st = String(p.status || '').toUpperCase();
  return st === 'PENDING' || st === 'PENDING_VERIFICATION' || st === 'SUBMITTED';
}

function latestUnpaidFeeCorrection(
  state: Record<string, any>,
  studentId: string,
  feeItemId: string
): Record<string, any> | null {
  const corrections = Array.isArray(state.feeStatusCorrections) ? state.feeStatusCorrections : [];
  const latest = corrections.find((entry: any) =>
    String(entry.studentId) === String(studentId) &&
    String(entry.feeItemId) === String(feeItemId)
  );
  return latest && String(latest.status || '').toUpperCase() === 'UNPAID' ? latest : null;
}

function recordOccurredAfterCorrection(
  record: Record<string, any>,
  correction: Record<string, any> | null
): boolean {
  if (!correction) return true;
  const timestamp = record.verifiedAt || record.paidAt || record.recordedAt ||
    record.recorded_at || record.createdAt;
  const occurredAt = timestamp ? Date.parse(String(timestamp)) : NaN;
  const correctedAt = Date.parse(String(correction.correctedAt || ''));
  return Number.isFinite(occurredAt) && Number.isFinite(correctedAt) && occurredAt > correctedAt;
}

function normalizeTextKey(val: unknown): string {
  return String(val || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function selectAuthoritativeSchedules(
  state: Record<string, any>,
  programmeId: string | undefined,
  level: string,
  session: string
): any[] {
  const targetBase = baseLevel(level);
  const matching = (state.feeSchedules || []).filter((f: any) => {
    if (f.programmeId && programmeId && f.programmeId !== programmeId) return false;
    if (f.level && f.level !== 'All') {
      if (f.level !== level && baseLevel(f.level) !== targetBase) return false;
    }
    if (f.session && session && f.session !== session) return false;
    return true;
  });

  const progCats = new Set(
    matching
      .filter((fee: any) => programmeId && fee.programmeId === programmeId)
      .map((fee: any) => String(fee.category || '').trim().toLowerCase())
  );

  return matching.filter(
    (fee: any) => Boolean(fee.programmeId) || !progCats.has(String(fee.category || '').trim().toLowerCase())
  );
}

function isAcceptancePayment(p: Record<string, any> | undefined | null): boolean {
  if (!p) return false;
  return isAcceptanceTitleOrCategory(
    p.feeTitle || p.purpose || p.paymentType || p.title || p.description || p.category
  );
}

function getStudentVerifiedAcceptance(
  state: Record<string, any>,
  student: Record<string, any>,
  studentInvoices: any[],
  verifiedPayments: any[]
) {
  const acceptanceFeeItemId = `acceptance-${student.id}`;
  const acceptanceCorrection = latestUnpaidFeeCorrection(state, String(student.id), acceptanceFeeItemId);
  const acceptanceInvoices = studentInvoices.filter((inv) =>
    isAcceptanceTitleOrCategory(inv.title)
  );
  const acceptancePayments = verifiedPayments.filter(
    (p) =>
      (p.feeItemId === acceptanceFeeItemId ||
        acceptanceInvoices.some((inv) => inv.id === p.invoiceId) ||
        isAcceptancePayment(p) ||
        (student.acceptancePaymentRef && p.reference === student.acceptancePaymentRef)) &&
      recordOccurredAfterCorrection(p, acceptanceCorrection)
  );
  const uniqueAccPayIds = new Set<string>();
  const uniqueAccPayments: any[] = [];
  for (const p of acceptancePayments) {
    const pid = String(p.id || p.reference || '');
    if (pid && uniqueAccPayIds.has(pid)) continue;
    if (pid) uniqueAccPayIds.add(pid);
    uniqueAccPayments.push(p);
  }

  const resolvedAcceptanceAmount = normalizeMoney(
    student.acceptanceFeeAmount || resolveAcceptanceFeeAmount(state, student)
  );
  const verifiedSum = normalizeMoney(
    uniqueAccPayments.reduce((sum, p) => sum + normalizeMoney(p.amount), 0)
  );
  const accInvVerifiedPaid = acceptanceInvoices.reduce((sum, inv) => {
    const directPaid = verifiedPayments
      .filter((p) => p.invoiceId === inv.id && recordOccurredAfterCorrection(p, acceptanceCorrection))
      .reduce((s, p) => s + normalizeMoney(p.amount), 0);
    return sum + (directPaid > 0 ? directPaid : !acceptanceCorrection && inv.status === 'PAID' ? normalizeMoney(inv.amountPaid || inv.amount) : 0);
  }, 0);

  const acceptanceAmount = Math.max(resolvedAcceptanceAmount, verifiedSum, accInvVerifiedPaid);
  let paidAmount = Math.max(verifiedSum, accInvVerifiedPaid);
  if (!acceptanceCorrection && student.acceptanceFeePaid) {
    paidAmount = Math.max(paidAmount, acceptanceAmount);
  }
  paidAmount = Math.min(acceptanceAmount, paidAmount);

  return {
    acceptanceFeeItemId,
    acceptanceAmount,
    acceptanceInvoices,
    acceptancePayments: uniqueAccPayments,
    paidAmount,
  };
}

/**
 * Deduplicate duplicate invoices for a student (e.g. two identical fee invoices or duplicate inv-doc-*),
 * keeping the authoritative invoice and marking redundant duplicates as superseded in-memory for summary math.
 */
function partitionDeduplicatedInvoices(studentInvoices: any[]) {
  const active: any[] = [];
  const supersededIds = new Set<string>();
  const seenKeys = new Map<string, any>();

  const sorted = [...studentInvoices].sort((a, b) => {
    const paidDiff = (b.status === 'PAID' ? 1 : 0) - (a.status === 'PAID' ? 1 : 0);
    if (paidDiff !== 0) return paidDiff;
    const amtPaidDiff = normalizeMoney(b.amountPaid) - normalizeMoney(a.amountPaid);
    if (amtPaidDiff !== 0) return amtPaidDiff;
    return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
  });

  for (const inv of sorted) {
    if (!inv || inv.isSupersededDuplicate) {
      if (inv?.id) supersededIds.add(String(inv.id));
      continue;
    }
    const docType = isDocumentProcessingInvoice(inv) ? inferDocumentTypeFromInvoice(inv) : undefined;
    const key = docType
      ? `DOC:${docType}`
      : isConsolidatedGroupingInvoice(inv)
      ? `CONSOLIDATED:${String(inv.session || '').trim()}:${extractLevelFromTitle(inv.title) || 'ALL'}`
      : `INV:${normalizeTextKey(inv.title)}:${String(inv.session || '').trim()}:${normalizeMoney(inv.amount)}`;

    if (seenKeys.has(key)) {
      supersededIds.add(String(inv.id));
      continue;
    }
    seenKeys.set(key, inv);
    active.push(inv);
  }

  return { activeInvoices: active, supersededIds };
}

/**
 * Reconciles a student's invoices against authoritative verified payment records & approved waivers.
 * Never fabricates payments or marks unpaid invoices paid without verified financial evidence.
 */
export function reconcileStudentInvoicesAndPayments(
  state: Record<string, any>,
  student: Record<string, any>
): { changed: boolean; notes: string[] } {
  let changed = false;
  const notes: string[] = [];
  const allInvoices: any[] = (state.invoices || []).filter(
    (inv: any) => inv.studentId === student.id
  );
  if (allInvoices.length === 0) {
    return { changed, notes };
  }

  const verifiedPayments: any[] = (state.payments || []).filter(
    (p: any) => p.studentId === student.id && isVerifiedPayment(p)
  );
  const activeWaivers: any[] = (state.feeWaivers || []).filter(
    (w: any) => w.studentId === student.id && w.isActive !== false
  );
  const allocations: any[] = (state.studentPaymentAllocations || []).filter(
    (a: any) => a.studentId === student.id
  );

  const accInfo = getStudentVerifiedAcceptance(state, student, allInvoices, verifiedPayments);
  const usedPaymentKeysForNonConsolidated = new Set<string>();

  // First pass: non-consolidated invoices reconcile ONLY against verified payments & waivers explicitly tied to them
  for (const inv of allInvoices) {
    if (isConsolidatedGroupingInvoice(inv)) continue;
    const itemId = `invoice-${inv.id}`;
    const acceptanceCorrection = isAcceptanceTitleOrCategory(inv.title)
      ? latestUnpaidFeeCorrection(
          state,
          String(student.id),
          `acceptance-${student.id}`
        )
      : null;
    const linkedInvoicePayments = verifiedPayments.filter(
      (p) => p.feeItemId === itemId || p.invoiceId === inv.id
    );

    // Preserve invoice ownership of historical payments.
    for (const p of linkedInvoicePayments) {
      usedPaymentKeysForNonConsolidated.add(String(p.id || p.reference || ''));
    }

    // Only post-reset evidence may settle an acceptance invoice.
    const invPayments = linkedInvoicePayments.filter(
      (p) => recordOccurredAfterCorrection(p, acceptanceCorrection)
    );
    const allocSum = allocations
      .filter(
        (a) =>
          a.invoiceId === inv.id &&
          recordOccurredAfterCorrection(a, acceptanceCorrection)
      )
      .reduce((s, a) => s + normalizeMoney(a.amount), 0);
    const verifiedSum = normalizeMoney(
      invPayments.reduce((s, p) => s + normalizeMoney(p.amount), 0)
    );
    const legacyVerifiedPaid = acceptanceCorrection
      ? 0
      : normalizeMoney(inv.legacyVerifiedPaid);
    const effectivePaid = Math.min(
      normalizeMoney(inv.amount),
      Math.max(verifiedSum, allocSum, legacyVerifiedPaid)
    );
    const waiverSum = activeWaivers
      .filter((w) => w.feeItemId === itemId)
      .reduce((s, w) => s + normalizeMoney(w.amount), 0);
    const settled = Math.min(normalizeMoney(inv.amount), normalizeMoney(effectivePaid + waiverSum));

    if (effectivePaid > normalizeMoney(inv.amountPaid)) {
      inv.amountPaid = effectivePaid;
      changed = true;
    }
    if (settled >= normalizeMoney(inv.amount) && inv.status !== 'PAID' && normalizeMoney(inv.amount) > 0) {
      inv.status = 'PAID';
      inv.reconciledAt = utcNowIso();
      inv.reconciledBy = 'Authoritative Payment Reconciliation';
      changed = true;
      notes.push(`Invoice ${inv.invoiceNumber || inv.id} reconciled to PAID from verified records.`);
    }
  }

  // Second pass: consolidated grouping invoices
  const { activeInvoices } = partitionDeduplicatedInvoices(allInvoices);
  const consolidatedActive = activeInvoices.filter((inv) => isConsolidatedGroupingInvoice(inv));

  // Precompute unlinked verified school-fee payments (not acceptance, not document fee, not tied to another invoice)
  const unlinkedSchoolFeePayments = verifiedPayments.filter((p) => {
    const key = String(p.id || p.reference || '');
    if (key && usedPaymentKeysForNonConsolidated.has(key)) return false;
    if (isAcceptancePayment(p) || p.feeItemId === accInfo.acceptanceFeeItemId) return false;
    if (isDocumentProcessingInvoice({ title: p.feeTitle, id: p.invoiceId })) return false;
    const linkedInv = p.invoiceId ? allInvoices.find((i) => i.id === p.invoiceId) : null;
    if (linkedInv && !isConsolidatedGroupingInvoice(linkedInv)) return false;
    if (p.feeItemId && String(p.feeItemId).startsWith('invoice-')) return false;
    return true;
  });

  const claimedUnlinkedPaymentIds = new Set<string>();

  for (const inv of consolidatedActive) {
    const invLevel = extractLevelFromTitle(inv.title) || String(student.level || 'ND I');
    const invSession = String(inv.session || student.progressionSession || state.settings?.currentSession || '');
    const invAmount = normalizeMoney(inv.amount);

    // Verified payments explicitly targeting this consolidated invoice
    const directPayments = verifiedPayments.filter((p) => p.invoiceId === inv.id);
    const directIds = new Set(directPayments.map((p) => String(p.id || p.reference || '')));

    // Verified payments for schedules matching this consolidated invoice's session/level
    const matchingAllSchedules = selectAuthoritativeSchedules(state, student.programmeId, invLevel, invSession);
    const nonAccSchedules = matchingAllSchedules.filter(
      (f) => !isAcceptanceTitleOrCategory(f.category) && !isAcceptanceTitleOrCategory(f.title)
    );
    const nonAccScheduleIds = new Set(nonAccSchedules.map((s) => `schedule-${s.id}`));

    const constituentSchedPayments = verifiedPayments.filter((p) => {
      const pid = String(p.id || p.reference || '');
      if (directIds.has(pid)) return false;
      return Boolean(p.feeItemId && nonAccScheduleIds.has(String(p.feeItemId)));
    });

    // Include unlinked school-fee verified payments (e.g. EDOCASTI-TX-133299 School fees with no invoiceId or targeting this inv)
    const eligibleUnlinked = unlinkedSchoolFeePayments.filter((p) => {
      const pid = String(p.id || p.reference || '');
      if (directIds.has(pid) || claimedUnlinkedPaymentIds.has(pid)) return false;
      if (p.invoiceId && p.invoiceId !== inv.id) return false;
      if (p.feeItemId && !nonAccScheduleIds.has(String(p.feeItemId))) return false;
      if (p.session && invSession && p.session !== invSession) return false;
      return true;
    });

    const directSum = normalizeMoney(
      directPayments.reduce((s, p) => s + normalizeMoney(p.amount), 0)
    );
    const schedSum = normalizeMoney(
      constituentSchedPayments.reduce((s, p) => s + normalizeMoney(p.amount), 0)
    );

    let unlinkedApplied = 0;
    for (const p of eligibleUnlinked) {
      const pid = String(p.id || p.reference || '');
      const amt = normalizeMoney(p.amount);
      if (amt <= 0) continue;
      if (directSum + schedSum + unlinkedApplied < invAmount) {
        unlinkedApplied = normalizeMoney(unlinkedApplied + amt);
        if (pid) claimedUnlinkedPaymentIds.add(pid);
      }
    }

    const schoolFeeVerifiedPaid = normalizeMoney(
      Math.max(
        directSum + schedSum + unlinkedApplied,
        typeof inv.legacyCredit === 'number' ? normalizeMoney(inv.legacyCredit) : 0
      )
    );

    // Check whether this consolidated invoice bundled the Admission Acceptance Fee
    const nonAccSchedTotal = normalizeMoney(
      nonAccSchedules.reduce((s, f) => s + normalizeMoney(f.amount), 0)
    );
    const hasAcceptanceScheduleInScope = matchingAllSchedules.some(
      (f) => isAcceptanceTitleOrCategory(f.category) || isAcceptanceTitleOrCategory(f.title)
    );
    const bundleIncludesAcceptance =
      inv.includesAcceptance === true ||
      (nonAccSchedules.length > 0 &&
        accInfo.acceptanceAmount > 0 &&
        (hasAcceptanceScheduleInScope || invAmount >= nonAccSchedTotal + accInfo.acceptanceAmount - 0.01)) ||
      (nonAccSchedules.length === 0 &&
        accInfo.acceptanceAmount > 0 &&
        accInfo.paidAmount >= accInfo.acceptanceAmount &&
        schoolFeeVerifiedPaid > 0 &&
        Math.abs(invAmount - schoolFeeVerifiedPaid - accInfo.acceptanceAmount) < 0.01);

    // Only credit separate verified acceptance payments if NOT already directly linked to this consolidated invoice
    const acceptanceAlreadyInDirect = accInfo.acceptancePayments.some((p) =>
      directIds.has(String(p.id || p.reference || ''))
    );
    const separateAcceptanceCredit =
      bundleIncludesAcceptance && !acceptanceAlreadyInDirect ? accInfo.paidAmount : 0;

    // Active waivers on the consolidated invoice or its constituent items
    const invWaivers = activeWaivers
      .filter(
        (w) =>
          w.feeItemId === `invoice-${inv.id}` ||
          nonAccScheduleIds.has(String(w.feeItemId || '')) ||
          (bundleIncludesAcceptance && w.feeItemId === accInfo.acceptanceFeeItemId)
      )
      .reduce((s, w) => s + normalizeMoney(w.amount), 0);

    const totalVerifiedTowardInv = Math.min(
      invAmount,
      normalizeMoney(schoolFeeVerifiedPaid + separateAcceptanceCredit)
    );
    const totalSettledTowardInv = Math.min(
      invAmount,
      normalizeMoney(totalVerifiedTowardInv + invWaivers)
    );

    inv.includesAcceptance = bundleIncludesAcceptance;

    if (totalVerifiedTowardInv > normalizeMoney(inv.amountPaid)) {
      inv.amountPaid = totalVerifiedTowardInv;
      changed = true;
    }
    if (invAmount > 0 && totalSettledTowardInv >= invAmount && inv.status !== 'PAID') {
      inv.status = 'PAID';
      inv.reconciledAt = utcNowIso();
      inv.reconciledBy = 'Authoritative Payment Reconciliation';
      inv.reconciledNotes = bundleIncludesAcceptance
        ? `Reconciled ₦${schoolFeeVerifiedPaid.toLocaleString('en-NG')} verified school fee payment(s) + ₦${separateAcceptanceCredit.toLocaleString('en-NG')} verified acceptance fee${invWaivers > 0 ? ` + ₦${invWaivers.toLocaleString('en-NG')} waiver` : ''}.`
        : `Reconciled ₦${schoolFeeVerifiedPaid.toLocaleString('en-NG')} verified payment(s)${invWaivers > 0 ? ` + ₦${invWaivers.toLocaleString('en-NG')} waiver` : ''}.`;
      changed = true;
      notes.push(`Consolidated invoice ${inv.invoiceNumber || inv.id}: ${inv.reconciledNotes}`);
    } else if (totalSettledTowardInv > 0 && totalSettledTowardInv < invAmount && inv.status === 'UNPAID') {
      inv.status = 'PARTIAL';
      changed = true;
    }
  }

  return { changed, notes };
}

export function buildStudentFeeSummary(
  state: Record<string, any>,
  student: Record<string, any>
): StudentFeeSummary {
  const { notes: reconciliationNotes } = reconcileStudentInvoicesAndPayments(state, student);

  const session =
    student.progressionSession || state.settings?.currentSession || '2025/2026';
  const studentLevel = String(student.level || 'ND I');
  const studentBaseLevel = baseLevel(studentLevel);

  const allStudentInvoices: any[] = (state.invoices || []).filter(
    (inv: any) => inv.studentId === student.id
  );
  const { activeInvoices: studentInvoices } = partitionDeduplicatedInvoices(allStudentInvoices);

  const verifiedPayments: any[] = (state.payments || []).filter(
    (p: any) =>
      p.studentId === student.id &&
      String(p.feeType || '').toUpperCase() !== 'APPLICATION_FEE' &&
      isVerifiedPayment(p)
  );

  const historicalApplicationPayments: any[] = (state.payments || [])
    .filter(
      (p: any) =>
        p.studentId === student.id &&
        String(p.feeType || '').toUpperCase() === 'APPLICATION_FEE' &&
        String(p.provider || '').toLowerCase() === 'paystack' &&
        String(p.status || '').toUpperCase() === 'PAID' &&
        p.verificationSource === 'PAYSTACK_SERVER_API' &&
        Boolean(p.applicationId)
    )
    .map((p: any) => ({
      ...p,
      feeTitle: p.feeTitle || 'Application Fee',
      channel: p.channel || 'Paystack',
      paidAt: p.paidAt || p.verifiedAt || p.createdAt,
    }));
  const pendingPaymentsRaw: any[] = (state.payments || []).filter(
    (p: any) => p.studentId === student.id && isPendingPayment(p)
  );
  const activeWaivers: any[] = (state.feeWaivers || []).filter(
    (w: any) => w.studentId === student.id && w.isActive !== false
  );

  // 1. Canonical Acceptance Fee item
  const accInfo = getStudentVerifiedAcceptance(state, student, allStudentInvoices, verifiedPayments);

  const items: FeeLedgerItem[] = [
    {
      id: accInfo.acceptanceFeeItemId,
      sourceType: 'ACCEPTANCE',
      sourceId: student.id,
      invoiceId: accInfo.acceptanceInvoices[0]?.id,
      title: 'Admission Acceptance Fee',
      category: 'Acceptance',
      session: student.sessionAdmitted || session,
      level: 'Entry',
      isCompulsory: true,
      amountDue: accInfo.acceptanceAmount,
      amountPaid: accInfo.paidAmount,
      amountWaived: 0,
      balanceRemaining: Math.max(
        0,
        normalizeMoney(accInfo.acceptanceAmount - accInfo.paidAmount)
      ),
      status: 'UNPAID',
      lastPaymentRef:
        accInfo.acceptancePayments[accInfo.acceptancePayments.length - 1]?.reference ||
        student.acceptancePaymentRef,
      lastPaidAt:
        accInfo.acceptancePayments[accInfo.acceptancePayments.length - 1]?.paidAt ||
        student.acceptancePaidAt,
    },
  ];

  // 2. Applicable Fee Schedules for current session/level (excluding Acceptance to avoid duplicate billing)
  const matchingSchedules: any[] = selectAuthoritativeSchedules(
    state,
    student.programmeId,
    studentLevel,
    session
  ).filter(
    (f: any) => !isAcceptanceTitleOrCategory(f.category) && !isAcceptanceTitleOrCategory(f.title)
  );

  const consolidatedInvoices = studentInvoices.filter((inv) => isConsolidatedGroupingInvoice(inv));

  // Consolidated invoices that correspond to the current schedule scope vs historical/other-session consolidated invoices
  const currentScopeConsolidated = consolidatedInvoices.filter((inv) => {
    if (matchingSchedules.length === 0) return false;
    const invSession = String(inv.session || '').trim();
    const invLvl = extractLevelFromTitle(inv.title);
    const sameSession = !invSession || invSession === session;
    const sameLevel = !invLvl || invLvl === studentBaseLevel;
    return sameSession && sameLevel;
  });
  const currentScopeInvIds = new Set(currentScopeConsolidated.map((i) => i.id));

  let unallocatedConsolidatedCredit = currentScopeConsolidated.reduce((sum, inv) => {
    if (typeof inv.legacyCredit === 'number') {
      return sum + normalizeMoney(inv.legacyCredit);
    }
    const taggedOnThisInv = verifiedPayments
      .filter((p) => p.feeItemId && p.invoiceId === inv.id)
      .reduce((s, p) => s + normalizeMoney(p.amount), 0);
    const nonAccPaid = Math.max(
      0,
      normalizeMoney(inv.amountPaid) -
        (inv.includesAcceptance ? accInfo.paidAmount : 0) -
        taggedOnThisInv
    );
    return sum + nonAccPaid;
  }, 0);
  unallocatedConsolidatedCredit = normalizeMoney(unallocatedConsolidatedCredit);

  const categoryOrder = (cat: string) => {
    const c = String(cat || '').toLowerCase();
    if (c === 'tuition') return 1;
    if (c === 'registration') return 2;
    if (c === 'laboratory') return 3;
    return 4;
  };
  const orderedSchedules = [...matchingSchedules].sort(
    (a, b) => categoryOrder(a.category) - categoryOrder(b.category)
  );

  for (const sched of orderedSchedules) {
    const itemId = `schedule-${sched.id}`;
    const amountDue = normalizeMoney(sched.amount);
    const scheduleCorrection = latestUnpaidFeeCorrection(state, String(student.id), itemId);
    const directPayments = verifiedPayments.filter(
      (p) => p.feeItemId === itemId && recordOccurredAfterCorrection(p, scheduleCorrection)
    );
    let paid = normalizeMoney(
      directPayments.reduce((sum, p) => sum + normalizeMoney(p.amount), 0)
    );

    const remainingBeforeCredit = Math.max(0, amountDue - paid);
    if (!scheduleCorrection && remainingBeforeCredit > 0 && unallocatedConsolidatedCredit > 0 && isScheduleCompulsory(sched)) {
      const creditUsed = Math.min(remainingBeforeCredit, unallocatedConsolidatedCredit);
      paid = normalizeMoney(paid + creditUsed);
      unallocatedConsolidatedCredit = normalizeMoney(unallocatedConsolidatedCredit - creditUsed);
    }

    items.push({
      id: itemId,
      sourceType: 'SCHEDULE',
      sourceId: sched.id,
      invoiceId: currentScopeConsolidated[0]?.id || consolidatedInvoices[0]?.id,
      title: sched.title,
      category: sched.category || 'Tuition',
      session: sched.session || session,
      level: sched.level || studentLevel,
      isCompulsory: isScheduleCompulsory(sched),
      amountDue,
      amountPaid: Math.min(amountDue, paid),
      amountWaived: 0,
      balanceRemaining: 0,
      status: 'UNPAID',
      lastPaymentRef: directPayments[directPayments.length - 1]?.reference,
      lastPaidAt: directPayments[directPayments.length - 1]?.paidAt,
    });
  }

  // If a current-scope consolidated grouping invoice included Acceptance + session fees and still has unallocated paid credit
  const nonAcceptanceScheduleTotal = orderedSchedules.reduce(
    (sum, sched) => sum + normalizeMoney(sched.amount),
    0
  );
  const consolidatedAssessedTotal = currentScopeConsolidated.reduce(
    (sum, inv) => sum + normalizeMoney(inv.amount),
    0
  );
  if (
    unallocatedConsolidatedCredit > 0 &&
    items[0]?.sourceType === 'ACCEPTANCE' &&
    items[0].amountPaid < items[0].amountDue &&
    consolidatedAssessedTotal > nonAcceptanceScheduleTotal
  ) {
    const accCredit = Math.min(
      items[0].amountDue - items[0].amountPaid,
      unallocatedConsolidatedCredit
    );
    items[0].amountPaid = normalizeMoney(items[0].amountPaid + accCredit);
    unallocatedConsolidatedCredit = normalizeMoney(unallocatedConsolidatedCredit - accCredit);
  }

  // 2b. Historical / Other-Session Consolidated Grouping Invoices not represented by current matchingSchedules
  for (const inv of consolidatedInvoices) {
    if (currentScopeInvIds.has(inv.id)) continue;
    const invAmount = normalizeMoney(inv.amount);
    const invLevel = extractLevelFromTitle(inv.title) || studentLevel;
    // Exclude Acceptance portion already represented in Item 1 so totalApplicable/Paid are never double-counted
    const acceptanceSlice = inv.includesAcceptance
      ? Math.min(invAmount, accInfo.acceptanceAmount)
      : 0;
    const netAmountDue = Math.max(0, normalizeMoney(invAmount - acceptanceSlice));
    if (netAmountDue <= 0) continue;

    const invoiceFeeItemId = `invoice-${inv.id}`;
    const invoiceCorrection = latestUnpaidFeeCorrection(state, String(student.id), invoiceFeeItemId);
    const directPayments = verifiedPayments.filter(
      (p) =>
        !isAcceptancePayment(p) &&
        (p.invoiceId === inv.id ||
          p.feeItemId === invoiceFeeItemId ||
          (!p.invoiceId &&
            !p.feeItemId &&
            !isDocumentProcessingInvoice({ title: p.feeTitle }) &&
            (!p.session || !inv.session || p.session === inv.session))) &&
        recordOccurredAfterCorrection(p, invoiceCorrection)
    );
    const acceptancePaidPortion = inv.includesAcceptance
      ? Math.min(acceptanceSlice, accInfo.paidAmount)
      : 0;
    const directVerifiedPaid = normalizeMoney(
      directPayments.reduce((s, p) => s + normalizeMoney(p.amount), 0)
    );
    const reconciledTotalPaid = invoiceCorrection
      ? directVerifiedPaid
      : normalizeMoney(inv.amountPaid);
    const netPaidFromInv = Math.max(0, normalizeMoney(reconciledTotalPaid - acceptancePaidPortion));
    let paid = Math.max(netPaidFromInv, directVerifiedPaid);
    if (!invoiceCorrection && inv.status === 'PAID') {
      paid = Math.max(paid, netAmountDue);
    }
    paid = Math.min(netAmountDue, paid);

    items.push({
      id: `invoice-${inv.id}`,
      sourceType: 'INVOICE',
      sourceId: inv.id,
      invoiceId: inv.id,
      title: inv.includesAcceptance
        ? `${inv.title} (Tuition & Session Levies)`
        : inv.title,
      category: 'Consolidated Session Fees',
      session: inv.session || session,
      level: invLevel,
      dueDate: inv.dueDate,
      isCompulsory: isInvoiceCompulsory(inv),
      amountDue: netAmountDue,
      amountPaid: paid,
      amountWaived: 0,
      balanceRemaining: 0,
      status: 'UNPAID',
      lastPaymentRef: directPayments[directPayments.length - 1]?.reference,
      lastPaidAt: directPayments[directPayments.length - 1]?.paidAt,
    });
  }

  // 3. Individual / Non-Consolidated Student Invoices (Transcripts, Certificates, Custom Bursar Levies)
  for (const inv of studentInvoices) {
    if (isConsolidatedGroupingInvoice(inv) || isAcceptanceTitleOrCategory(inv.title)) {
      continue;
    }
    const itemId = `invoice-${inv.id}`;
    const amountDue = normalizeMoney(inv.amount);
    const invoiceCorrection = latestUnpaidFeeCorrection(state, String(student.id), itemId);
    const invPayments = verifiedPayments.filter(
      (p) => (p.feeItemId === itemId || p.invoiceId === inv.id) &&
        recordOccurredAfterCorrection(p, invoiceCorrection)
    );
    const paymentsSum = normalizeMoney(
      invPayments.reduce((sum, p) => sum + normalizeMoney(p.amount), 0)
    );
    let paid = invoiceCorrection
      ? paymentsSum
      : Math.max(normalizeMoney(inv.amountPaid), paymentsSum);
    if (!invoiceCorrection && inv.status === 'PAID') {
      paid = Math.max(paid, amountDue);
    }
    paid = Math.min(amountDue, paid);

    const docType = inferDocumentTypeFromInvoice(inv);
    const isDocFee = isDocumentProcessingInvoice(inv);

    items.push({
      id: itemId,
      sourceType: 'INVOICE',
      sourceId: inv.id,
      invoiceId: inv.id,
      title: inv.title,
      category: isDocFee ? 'Document Processing' : 'Invoice',
      session: inv.session || session,
      level: studentLevel,
      dueDate: inv.dueDate,
      isCompulsory: isInvoiceCompulsory(inv),
      isDocumentFee: isDocFee,
      documentType: docType,
      amountDue,
      amountPaid: paid,
      amountWaived: 0,
      balanceRemaining: 0,
      status: 'UNPAID',
      lastPaymentRef: invPayments[invPayments.length - 1]?.reference,
      lastPaidAt: invPayments[invPayments.length - 1]?.paidAt,
    });
  }

  // 3b. Authoritative Fee Obligations (from studentFeeObligations, avoiding double-counting matching schedules)
  const existingTitlesLower = new Set(
    items.map((it) => `${normalizeTextKey(it.title)}|${it.session}`)
  );
  for (const ob of state.studentFeeObligations || []) {
    if (!ob || ob.studentId !== student.id) continue;
    const obTitle = String(ob.feeNameSnapshot || ob.title || 'Fee Obligation');
    const obSession = String(ob.session || session);
    const obKey = `${normalizeTextKey(obTitle)}|${obSession}`;
    if (existingTitlesLower.has(obKey)) continue;

    const amountDue = normalizeMoney(ob.amountDue);
    const amountPaid = Math.min(amountDue, normalizeMoney(ob.amountPaid));
    const isComp = String(ob.feeCategorySnapshot || 'COMPULSORY').toUpperCase() === 'COMPULSORY';

    items.push({
      id: `obligation-${ob.id}`,
      sourceType: 'OBLIGATION',
      sourceId: ob.id,
      title: obTitle,
      category: isComp ? 'Compulsory Fee' : 'Optional Fee',
      feeCode: ob.feeCode ? String(ob.feeCode) : undefined,
      session: obSession,
      level: ob.level || studentLevel,
      isCompulsory: isComp,
      amountDue,
      amountPaid,
      amountWaived: 0,
      balanceRemaining: 0,
      status: 'UNPAID',
    });
  }

  // 4. Apply active fee waivers & finalize balances/statuses
  for (const item of items) {
    const itemCorrection = latestUnpaidFeeCorrection(state, String(student.id), item.id);
    const itemWaivers = activeWaivers.filter(
      (w) =>
        (w.feeItemId === item.id ||
          (item.invoiceId && w.feeItemId === `invoice-${item.invoiceId}`) ||
          (item.sourceType === 'OBLIGATION' && w.feeItemId === item.sourceId)) &&
        recordOccurredAfterCorrection(w, itemCorrection)
    );
    const rawWaived = itemWaivers.reduce((sum, w) => sum + normalizeMoney(w.amount), 0);
    const maxWaivable = Math.max(0, normalizeMoney(item.amountDue - item.amountPaid));
    const waived = Math.min(maxWaivable, normalizeMoney(rawWaived));
    item.amountWaived = waived;
    item.waiverReason = itemWaivers.map((w) => w.reason).filter(Boolean).join('; ') || undefined;

    if (item.sourceType === 'OBLIGATION') {
      const ob = (state.studentFeeObligations || []).find((o: any) => o.id === item.sourceId);
      const explicitBal = ob && ob.balance !== undefined ? normalizeMoney(ob.balance) : item.amountDue - item.amountPaid;
      item.balanceRemaining = Math.max(0, normalizeMoney(Math.min(item.amountDue - item.amountPaid, explicitBal) - item.amountWaived));
    } else {
      item.balanceRemaining = Math.max(
        0,
        normalizeMoney(item.amountDue - item.amountPaid - item.amountWaived)
      );
    }

    if (item.balanceRemaining <= 0) {
      item.status = item.amountWaived > 0 && item.amountPaid <= 0 ? 'WAIVED' : 'PAID';
    } else if (item.amountPaid > 0 || item.amountWaived > 0) {
      item.status = 'PARTIAL';
    } else {
      item.status = 'UNPAID';
    }
  }

  const feeStatusCorrections = Array.isArray(state.feeStatusCorrections)
  ? state.feeStatusCorrections
  : [];

for (const item of items) {
  const correction = feeStatusCorrections.find(
    (entry: any) =>
      String(entry.studentId) === String(student.id) &&
      String(entry.feeItemId) === String(item.id)
  );

  if (!correction || !['PAID', 'UNPAID'].includes(String(correction.status))) {
    continue;
  }

  item.adminStatusOverride = {
    status: correction.status,
    reason: correction.reason,
    correctedAt: correction.correctedAt,
    correctedBy: correction.correctedBy,
  };

  if (correction.status === 'PAID') {
    item.balanceRemaining = 0;
    item.status = 'PAID';
  } else {
    item.balanceRemaining = Math.max(
      0,
      normalizeMoney(
        item.amountDue - item.amountPaid - item.amountWaived
      )
    );

    item.status = item.balanceRemaining <= 0
      ? 'PAID'
      : item.amountPaid > 0 || item.amountWaived > 0
        ? 'PARTIAL'
        : 'UNPAID';
  }
}

const paidItems = items.filter((item) => item.balanceRemaining <= 0);
  const outstandingItems = items.filter((item) => item.balanceRemaining > 0);
  const outstandingCompulsoryItems = outstandingItems.filter((item) => item.isCompulsory);

  const sumBy = (arr: FeeLedgerItem[], fn: (i: FeeLedgerItem) => number) =>
    normalizeMoney(arr.reduce((sum, item) => sum + fn(item), 0));

  const compulsoryItems = items.filter((i) => i.isCompulsory);
  const totalOutstandingCompulsory = sumBy(compulsoryItems, (i) => i.balanceRemaining);
  const acceptanceItem = items.find((i) => i.sourceType === 'ACCEPTANCE');
  const acceptanceCorrection = acceptanceItem
  ? feeStatusCorrections.find(
      (entry: any) =>
        String(entry.studentId) === String(student.id) &&
        String(entry.feeItemId) === String(acceptanceItem.id)
    )
  : undefined;

const acceptanceFeePaid = acceptanceCorrection
  ? Boolean(
      acceptanceItem &&
      acceptanceItem.amountDue > 0 &&
      acceptanceItem.balanceRemaining <= 0 &&
      acceptanceItem.amountPaid > 0
    )
  : Boolean(
      student.acceptanceFeePaid ||
        (acceptanceItem &&
          acceptanceItem.amountDue > 0 &&
          acceptanceItem.balanceRemaining <= 0)
    );

  const paymentHistoryById = new Map<string, any>();

  [...verifiedPayments, ...historicalApplicationPayments].forEach((payment: any) => {
    paymentHistoryById.set(String(payment.id || payment.reference), payment);
  });

  const sortedPayments = [...paymentHistoryById.values()].sort(
    (a, b) =>
      new Date(b.paidAt || b.verifiedAt || b.createdAt || 0).getTime() -
      new Date(a.paidAt || a.verifiedAt || a.createdAt || 0).getTime()
  );

  const pendingStudentPayments: PendingPaymentRecord[] = [
    ...pendingPaymentsRaw.map((p) => ({
      id: String(p.id),
      reference: String(p.reference || p.id),
      invoiceId: p.invoiceId ? String(p.invoiceId) : undefined,
      feeItemId: p.feeItemId ? String(p.feeItemId) : undefined,
      title: String(p.feeTitle || 'Pending Fee Payment'),
      amount: normalizeMoney(p.amount),
      channel: String(p.channel || 'Gateway'),
      status: String(p.status || 'PENDING'),
      createdAt: p.paidAt || p.createdAt,
    })),
    ...(state.studentPayments || [])
      .filter((p: any) => p.studentId === student.id && isPendingPayment(p))
      .map((p: any) => ({
        id: String(p.id),
        reference: String(p.reference || p.id),
        title: String(p.feeTitle || 'Pending Obligation Payment'),
        amount: normalizeMoney(p.amount),
        channel: String(p.channel || 'Gateway'),
        status: String(p.status || 'PENDING'),
        createdAt: p.createdAt,
      })),
  ];

  const totalPendingVerification = normalizeMoney(
    pendingStudentPayments.reduce((s, p) => s + p.amount, 0)
  );

  return {
    studentId: student.id,
    session,
    level: studentLevel,
    items,
    paidItems,
    outstandingItems,
    outstandingCompulsoryItems,
    totalApplicableAll: sumBy(items, (i) => i.amountDue),
    totalPaidAll: sumBy(items, (i) => i.amountPaid),
    totalWaivedAll: sumBy(items, (i) => i.amountWaived),
    totalOutstandingAll: sumBy(items, (i) => i.balanceRemaining),
    totalApplicableCompulsory: sumBy(compulsoryItems, (i) => i.amountDue),
    totalPaidCompulsory: sumBy(compulsoryItems, (i) => i.amountPaid),
    totalWaivedCompulsory: sumBy(compulsoryItems, (i) => i.amountWaived),
    totalOutstandingCompulsory,
    acceptanceFeePaid,
    idCardEligible:
      acceptanceFeePaid &&
      Boolean(items.find(
        (item) => item.feeCode === 'STUDENT_ID_CARD' && item.balanceRemaining <= 0
      )) &&
      totalOutstandingCompulsory <= 0,
    payments: sortedPayments,
    pendingPayments: pendingStudentPayments,
    totalPendingVerification,
    waivers: activeWaivers,
    reconciliationNotes,
  };
}

/**
 * Single authoritative payment-gate evaluation used by Registrar Transcript & Final Certificate issuance.
 * Uses buildStudentFeeSummary as its single source of truth for student obligations, while resolving
 * document fees exclusively from the Bursary PostgreSQL Fee Catalog (no hardcoded fee fallbacks).
 */
export function evaluateDocumentPaymentGate(
  state: Record<string, any>,
  student: Record<string, any>,
  docType: 'TRANSCRIPT' | 'FINAL_CERTIFICATE' | 'STATEMENT_OF_RESULT',
  catalogFeeResolution?: DocumentCatalogFeeResolution
): DocumentPaymentGateResult {
  const summary = buildStudentFeeSummary(state, student);
  const expectedCode =
    docType === 'TRANSCRIPT'
      ? 'TRANSCRIPT_PROCESSING_FEE'
      : docType === 'STATEMENT_OF_RESULT'
        ? 'STATEMENT_OF_RESULT_FEE'
        : 'FINAL_GRADUATION_CERTIFICATE_FEE';

  const resolution: DocumentCatalogFeeResolution = catalogFeeResolution ?? {
    ok: false,
    errorCode: 'DOCUMENT_FEE_NOT_RESOLVED',
    feeCode: expectedCode,
    message: `Authoritative Bursary Fee Catalog fee (${expectedCode}) could not be resolved.`,
  };

  const studentInvoices = (state.invoices || []).filter(
    (inv: any) => inv.studentId === student.id && !inv.isSupersededDuplicate
  );
  const { activeInvoices } = partitionDeduplicatedInvoices(studentInvoices);

  const existingDocInvoice =
    activeInvoices.find(
      (inv) => isDocumentProcessingInvoice(inv) && inferDocumentTypeFromInvoice(inv) === docType
    ) || null;

  const existingDocFeeItem = existingDocInvoice
    ? summary.items.find((it) => it.invoiceId === existingDocInvoice.id || it.sourceId === existingDocInvoice.id)
    : undefined;

  let documentFeeStatus: DocumentPaymentGateResult['documentFeeStatus'] = 'NOT_YET_ISSUED';
  let documentFeeAmount: number | null = resolution.ok ? normalizeMoney(resolution.amount) : null;
  let documentFeeCatalogItemId: string | null = resolution.ok ? resolution.feeCatalogItemId : null;
  let documentFeeName: string | null = resolution.ok ? resolution.feeName : null;
  let documentFeeSource: DocumentPaymentGateResult['documentFeeSource'] = resolution.ok
    ? 'BURSARY_FEE_CATALOG'
    : 'UNAVAILABLE';
  const documentFeeError = resolution.ok === false ? resolution.message : null;
  const documentFeeErrorCode = resolution.ok === false ? resolution.errorCode : null;

  if (existingDocInvoice) {
    documentFeeAmount = normalizeMoney(existingDocInvoice.amount);
    documentFeeSource = 'EXISTING_INVOICE_SNAPSHOT';
    if (existingDocInvoice.feeCatalogItemId) {
      documentFeeCatalogItemId = String(existingDocInvoice.feeCatalogItemId);
    }
    if (existingDocInvoice.feeNameSnapshot || existingDocInvoice.title) {
      documentFeeName = String(existingDocInvoice.feeNameSnapshot || existingDocInvoice.title);
    }
    if (existingDocFeeItem) {
      documentFeeStatus = existingDocFeeItem.status === 'WAIVED' ? 'PAID' : existingDocFeeItem.status;
    } else if (existingDocInvoice.status === 'PAID') {
      documentFeeStatus = 'PAID';
    } else if (normalizeMoney(existingDocInvoice.amountPaid) > 0) {
      documentFeeStatus = 'PARTIAL';
    } else {
      documentFeeStatus = 'UNPAID';
    }
  }

  // Blocking items: all compulsory outstanding items EXCEPT unrelated document processing invoices
  // (and exclude the target doc's own processing fee invoice because document payment unlocks download after issuance,
  // unless an explicit unpaid non-document compulsory fee is owed).
  const blockingItems = summary.outstandingCompulsoryItems.filter((item) => {
    if (item.isDocumentFee) {
      return false;
    }
    return item.balanceRemaining > 0;
  });

  const pendingVerificationItems = summary.pendingPayments.filter((p) => {
    if (!p.invoiceId) return true;
    const inv = studentInvoices.find((i: any) => i.id === p.invoiceId);
    if (!inv) return true;
    if (isDocumentProcessingInvoice(inv) && inferDocumentTypeFromInvoice(inv) !== docType) {
      return false;
    }
    return true;
  });

  const statusLines: string[] = [];
  const docLabel = docType === 'TRANSCRIPT' ? 'Transcript processing fee' : docType === 'STATEMENT_OF_RESULT' ? 'Statement of Result fee' : 'Final certificate fee';
  if (existingDocInvoice && documentFeeAmount !== null) {
    statusLines.push(
      `${docLabel}: ₦${documentFeeAmount.toLocaleString('en-NG')} – ${documentFeeStatus}`
    );
  } else if (resolution.ok) {
    statusLines.push(
      `${docLabel} (${resolution.feeName} [${resolution.feeCode}]): ₦${resolution.amount.toLocaleString('en-NG')} (invoice issued upon generation)`
    );
  }
  if (resolution.ok === false) {
    statusLines.push(`Document fee configuration error: ${resolution.message}`);
  }

  for (const item of blockingItems) {
    statusLines.push(
      `Outstanding applicable fee: ${item.title} (${item.session}) – ₦${item.balanceRemaining.toLocaleString('en-NG')}`
    );
  }
  for (const p of pendingVerificationItems) {
    statusLines.push(
      `Payment verification pending: ${p.title} (₦${p.amount.toLocaleString('en-NG')} · Ref ${p.reference})`
    );
  }
  if (blockingItems.length === 0 && resolution.ok) {
    statusLines.push('No outstanding applicable general fees – Ready for issuance.');
  }

  return {
    eligible: blockingItems.length === 0 && resolution.ok,
    docType,
    blockingItems,
    pendingVerificationItems,
    existingDocumentInvoice: existingDocInvoice,
    documentFeeStatus,
    documentFeeAmount,
    documentFeeCode: resolution.feeCode || expectedCode,
    documentFeeCatalogItemId,
    documentFeeName,
    documentFeeSource,
    documentFeeError,
    documentFeeErrorCode,
    summary,
    statusLines,
  };
}

function paymentProviderUnavailableError(): Error & { statusCode: number; code: string } {
  const err = new Error(
    'Online payment settlement is disabled until verified payment-provider integration is configured.'
  ) as Error & { statusCode: number; code: string };
  err.statusCode = 503;
  err.code = 'PAYMENT_PROVIDER_NOT_CONFIGURED';
  return err;
}

export function payIndividualFeeItem(
  _state: Record<string, any>,
  _student: Record<string, any>,
  _feeItemId: string,
  _channel: string,
  _actorName: string
): never {
  throw paymentProviderUnavailableError();
}

export function payConsolidatedOutstanding(
  _state: Record<string, any>,
  _student: Record<string, any>,
  _includeOptional: boolean,
  _channel: string,
  _actorName: string
): never {
  throw paymentProviderUnavailableError();
}

export function syncFeeWaiverCollection(state: Record<string, any>) {
  if (!Array.isArray(state.feeWaivers)) {
    state.feeWaivers = [];
  }
  return state.feeWaivers;
}
