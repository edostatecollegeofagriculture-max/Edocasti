import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

type AnyRow = Record<string, any>;

function countBy<T extends string>(items: T[]): Record<string, number> {
  return items.reduce((result, item) => {
    result[item] = (result[item] || 0) + 1;
    return result;
  }, {} as Record<string, number>);
}

function money(value: unknown): number {
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : 0;
}

function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

function parseDate(value: unknown): boolean {
  return hasValue(value) && Number.isFinite(Date.parse(String(value)));
}

function printSection(title: string, values: Record<string, unknown>): void {
  process.stdout.write(`\n${title}\n`);
  for (const [key, value] of Object.entries(values)) {
    const rendered = value && typeof value === 'object' ? JSON.stringify(value) : String(value);
    process.stdout.write(`  ${key}: ${typeof value === 'number' ? value.toLocaleString('en-NG') : rendered}\n`);
  }
}

const configuredPath = process.env.EDOCASTI_DATA_FILE || path.join('data', 'edocasti.sqlite');
const databasePath = path.resolve(process.cwd(), configuredPath);

if (!fs.existsSync(databasePath)) {
  throw new Error(`SQLite database file not found: ${databasePath}. No database was created.`);
}
if (!fs.statSync(databasePath).isFile()) {
  throw new Error('Configured SQLite database path is not a regular file.');
}

const database = new DatabaseSync(databasePath, { readOnly: true });
try {
  // Query-only is connection-local. No schema creation, migrations, PRAGMA writes, or state reconciliation.
  database.exec('PRAGMA query_only = ON;');

  const tableRows = database.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table'"
  ).all() as Array<{ name: string }>;
  const tables = new Set(tableRows.map((row) => row.name));

  if (!tables.has('ecasti_application_state')) {
    throw new Error('SQLite file has no ecasti_application_state table; refusing to infer or create application state.');
  }

  const stateRow = database.prepare(
    'SELECT state, revision FROM ecasti_application_state WHERE singleton_id = 1'
  ).get() as { state?: string; revision?: number } | undefined;
  if (!stateRow) {
    throw new Error('SQLite application-state singleton is missing. No changes were made.');
  }

  const state = JSON.parse(String(stateRow.state || '')) as Record<string, any>;
  if (!state || typeof state !== 'object' || Array.isArray(state)) {
    throw new Error('SQLite application state is not a valid object. No changes were made.');
  }

  const payments: AnyRow[] = Array.isArray(state.payments) ? state.payments : [];
  const invoices: AnyRow[] = Array.isArray(state.invoices) ? state.invoices : [];
  const allocations: AnyRow[] = Array.isArray(state.studentPaymentAllocations)
    ? state.studentPaymentAllocations
    : [];

  const providerTransactions = new Map<string, number>();
  const providerReferences = new Map<string, number>();
  const classifications: string[] = [];
  let providerVerifiedAmount = 0;
  let simulationAmount = 0;
  let incompletePaystack = 0;
  let legacyCreditInvoiceCount = 0;
  let legacyCreditAmount = 0;
  let legacyVerifiedPaidInvoiceCount = 0;
  let legacyVerifiedPaidAmount = 0;
  let paidInvoiceWithoutPaymentEvidence = 0;
  let invalidPaymentAmounts = 0;
  let missingPaymentStudentIds = 0;
  const incompletePaystackReasons: string[] = [];

  for (const payment of payments) {
    const provider = String(payment.provider || '').trim().toUpperCase();
    const status = String(payment.status || '').trim().toUpperCase();
    const transactionId = String(
      payment.providerTransactionId || payment.provider_transaction_id || ''
    ).trim();
    const reference = String(payment.reference || '').trim();
    const verifiedAt = payment.verifiedAt || payment.verified_at;

    if (!Number.isFinite(Number(payment.amount)) || Number(payment.amount) <= 0) {
      invalidPaymentAmounts++;
    }
    if (!hasValue(payment.studentId || payment.student_id)) {
      missingPaymentStudentIds++;
    }

    if (provider === 'PAYSTACK' && status === 'VERIFIED' && transactionId && parseDate(verifiedAt)) {
      classifications.push('PAYSTACK_VERIFIED_EVIDENCE');
      providerVerifiedAmount += money(payment.amount);
      providerTransactions.set(transactionId, (providerTransactions.get(transactionId) || 0) + 1);
      if (reference) providerReferences.set(reference, (providerReferences.get(reference) || 0) + 1);
    } else if (provider === 'EDOCASTI_SIMULATION' && status === 'VERIFIED' && transactionId && parseDate(verifiedAt)) {
      classifications.push('SIMULATION_NOT_PROVIDER_VERIFICATION');
      simulationAmount += money(payment.amount);
    } else if (provider === 'PAYSTACK') {
      classifications.push('PAYSTACK_INCOMPLETE_EVIDENCE');
      incompletePaystack++;
      const reasons: string[] = [];
      if (status !== 'VERIFIED') reasons.push('status_not_VERIFIED');
      if (!transactionId) reasons.push('missing_provider_transaction_id');
      if (!parseDate(verifiedAt)) reasons.push('missing_or_invalid_verified_at');
      if (!hasValue(payment.reference)) reasons.push('missing_reference');
      if (!hasValue(payment.studentId || payment.student_id)) reasons.push('missing_student_id');
      if (!Number.isFinite(Number(payment.amount)) || Number(payment.amount) <= 0) reasons.push('invalid_amount');
      incompletePaystackReasons.push(...reasons);
    } else if (
      hasValue(payment.recordedBy || payment.recorded_by) ||
      hasValue(payment.method || payment.channel) ||
      ['MANUAL', 'BURSARY', 'CASH', 'BANK_TRANSFER', 'POS'].includes(provider)
    ) {
      classifications.push('STAFF_RECORDED_REQUIRES_REVIEW');
    } else if (['VERIFIED', 'PAID', 'SUCCESS'].includes(status)) {
      classifications.push('LEGACY_OR_UNVERIFIED_PAID_RECORD');
    } else {
      classifications.push('PENDING_OR_OTHER');
    }
  }

  const duplicateProviderTransactions = [...providerTransactions.values()].filter((count) => count > 1).length;
  const duplicateProviderReferences = [...providerReferences.values()].filter((count) => count > 1).length;

  const verifiedPaymentByInvoice = new Set<string>();
  for (const payment of payments) {
    const provider = String(payment.provider || '').trim().toUpperCase();
    const status = String(payment.status || '').trim().toUpperCase();
    const txId = String(payment.providerTransactionId || payment.provider_transaction_id || '').trim();
    const verifiedAt = payment.verifiedAt || payment.verified_at;
    if (provider === 'PAYSTACK' && status === 'VERIFIED' && txId && parseDate(verifiedAt)) {
      if (hasValue(payment.invoiceId || payment.invoice_id)) {
        verifiedPaymentByInvoice.add(String(payment.invoiceId || payment.invoice_id));
      }
    }
  }

  for (const invoice of invoices) {
    const legacyCredit = money(invoice.legacyCredit);
    const legacyVerifiedPaid = money(invoice.legacyVerifiedPaid);
    if (legacyCredit > 0) {
      legacyCreditInvoiceCount++;
      legacyCreditAmount += legacyCredit;
    }
    if (legacyVerifiedPaid > 0) {
      legacyVerifiedPaidInvoiceCount++;
      legacyVerifiedPaidAmount += legacyVerifiedPaid;
    }
    if (
      String(invoice.status || '').toUpperCase() === 'PAID' &&
      !verifiedPaymentByInvoice.has(String(invoice.id || ''))
    ) {
      paidInvoiceWithoutPaymentEvidence++;
    }
  }

  const allocationByPayment = new Map<string, number>();
  let allocationWithoutPaymentId = 0;
  for (const allocation of allocations) {
    const paymentId = String(allocation.paymentId || allocation.payment_id || '').trim();
    if (!paymentId) {
      allocationWithoutPaymentId++;
      continue;
    }
    allocationByPayment.set(
      paymentId,
      (allocationByPayment.get(paymentId) || 0) + money(allocation.amount)
    );
  }
  const statePaymentIds = new Set(payments.map((payment) => String(payment.id || '')).filter(Boolean));
  const allocationsWithoutStatePayment = [...allocationByPayment.keys()].filter((id) => !statePaymentIds.has(id)).length;

  const manualTablePayments = tables.has('student_payments')
    ? database.prepare('SELECT * FROM student_payments').all() as AnyRow[]
    : [];
  const manualTableAllocations = tables.has('student_payment_allocations')
    ? database.prepare('SELECT * FROM student_payment_allocations').all() as AnyRow[]
    : [];

  const manualAmount = manualTablePayments.reduce((sum, row) => sum + money(row.amount), 0);
  const manualPaymentIds = new Set(manualTablePayments.map((row) => String(row.id || '')).filter(Boolean));
  const allocationTotals = new Map<string, number>();
  for (const row of manualTableAllocations) {
    const id = String(row.payment_id || '');
    if (id) allocationTotals.set(id, (allocationTotals.get(id) || 0) + money(row.amount_allocated));
  }
  const manualPaymentsWithoutAllocation = manualTablePayments.filter(
    (row) => !allocationTotals.has(String(row.id || ''))
  ).length;
  const orphanManualAllocations = manualTableAllocations.filter(
    (row) => !manualPaymentIds.has(String(row.payment_id || ''))
  ).length;
  const overAllocatedManualPayments = manualTablePayments.filter((row) =>
    (allocationTotals.get(String(row.id || '')) || 0) > money(row.amount) + 0.01
  ).length;

  const result = {
    databaseFile: databasePath,
    sqliteRevision: Number(stateRow.revision || 0),
    paymentRecords: payments.length,
    paymentClassification: countBy(classifications),
    paystackVerifiedEvidenceAmountNaira: Number(providerVerifiedAmount.toFixed(2)),
    simulationAmountNairaNotProviderVerified: Number(simulationAmount.toFixed(2)),
    incompletePaystackRecords: incompletePaystack,
    incompletePaystackReasonCounts: countBy(incompletePaystackReasons),
    duplicatePaystackTransactionIds: duplicateProviderTransactions,
    duplicatePaystackReferences: duplicateProviderReferences,
    invalidOrNonPositivePaymentAmounts: invalidPaymentAmounts,
    paymentRecordsMissingStudentId: missingPaymentStudentIds,
    invoiceRecords: invoices.length,
    invoicesWithLegacyCredit: legacyCreditInvoiceCount,
    legacyCreditAmountNaira: Number(legacyCreditAmount.toFixed(2)),
    invoicesWithLegacyVerifiedPaid: legacyVerifiedPaidInvoiceCount,
    legacyVerifiedPaidAmountNaira: Number(legacyVerifiedPaidAmount.toFixed(2)),
    paidInvoicesWithoutLinkedPaystackEvidence: paidInvoiceWithoutPaymentEvidence,
    statePaymentAllocations: allocations.length,
    stateAllocationsWithoutPaymentId: allocationWithoutPaymentId,
    stateAllocationPaymentIdsNotFound: allocationsWithoutStatePayment,
    sqliteManualStaffPaymentRows: manualTablePayments.length,
    sqliteManualStaffPaymentAmountNaira: Number(manualAmount.toFixed(2)),
    sqliteManualPaymentsWithoutAllocation: manualPaymentsWithoutAllocation,
    sqliteOrphanManualAllocations: orphanManualAllocations,
    sqliteManualPaymentsOverAllocated: overAllocatedManualPayments,
    sqliteFeeAuditLogRows: tables.has('fee_audit_logs')
      ? Number((database.prepare('SELECT COUNT(*) AS count FROM fee_audit_logs').get() as { count: number }).count)
      : 'table-not-present',
    note: 'Manual staff rows are not independently provider-verified. Simulation is not live provider verification. Counts and totals only; no student names, emails, references, or account identifiers are printed.',
  };

  process.stdout.write('READ-ONLY SQLITE PAYMENT EVIDENCE AUDIT\n');
  process.stdout.write('No application state, payment, invoice, allocation, schema, or audit-log rows were changed.\n');
  printSection('AUDIT SUMMARY', result);
} finally {
  database.close();
}
