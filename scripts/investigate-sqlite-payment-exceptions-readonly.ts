import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

type AnyRow = Record<string, any>;

function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

function safeDate(value: unknown): string {
  if (!hasValue(value)) return 'unknown';
  const parsed = new Date(String(value));
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString().slice(0, 7) : 'invalid';
}

function fingerprint(value: unknown): string {
  const input = hasValue(value) ? String(value) : 'missing-reference';
  return crypto.createHash('sha256').update(input).digest('hex').slice(0, 10);
}

function increment(target: Record<string, number>, key: string): void {
  target[key] = (target[key] || 0) + 1;
}

function output(title: string, value: unknown): void {
  process.stdout.write(`\n${title}\n`);
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

const configuredPath = process.env.EDOCASTI_DATA_FILE || path.join('data', 'edocasti.sqlite');
const databasePath = path.resolve(process.cwd(), configuredPath);

if (!fs.existsSync(databasePath) || !fs.statSync(databasePath).isFile()) {
  throw new Error(`SQLite database file not found or not a regular file: ${databasePath}. No database was created.`);
}

const database = new DatabaseSync(databasePath, { readOnly: true });

try {
  database.exec('PRAGMA query_only = ON;');

  const tables = new Set(
    (database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((row) => row.name)
  );

  if (!tables.has('ecasti_application_state')) {
    throw new Error('SQLite application-state table is missing. No changes were made.');
  }

  const stateRow = database.prepare(
    'SELECT state, revision FROM ecasti_application_state WHERE singleton_id = 1'
  ).get() as { state?: string; revision?: number } | undefined;

  if (!stateRow?.state) throw new Error('SQLite application-state singleton is missing. No changes were made.');

  const state = JSON.parse(stateRow.state) as Record<string, any>;
  const payments: AnyRow[] = Array.isArray(state.payments) ? state.payments : [];
  const auditLogs: AnyRow[] = Array.isArray(state.auditLogs) ? state.auditLogs : [];
  const invoices: AnyRow[] = Array.isArray(state.invoices) ? state.invoices : [];

  const incomplete = payments.filter((payment) =>
    String(payment.provider || '').trim().toUpperCase() === 'PAYSTACK' &&
    !(
      String(payment.status || '').trim().toUpperCase() === 'VERIFIED' &&
      hasValue(payment.providerTransactionId || payment.provider_transaction_id) &&
      Number.isFinite(Date.parse(String(payment.verifiedAt || payment.verified_at || '')))
    )
  );

  const statusCounts: Record<string, number> = {};
  const reasonCounts: Record<string, number> = {};
  const auditActionCounts: Record<string, number> = {};
  const monthCounts: Record<string, number> = {};
  let withInvoice = 0;
  let withFeeItem = 0;
  let withStudent = 0;
  let withFailureReason = 0;
  let withRelationalPayment = 0;
  let withMatchingAuditEvent = 0;
  let matchingAuditEventsTotal = 0;
  let invoiceLinkMissing = 0;
  let invoiceLinkStudentMismatch = 0;

  const invoiceById = new Map(invoices.map((invoice) => [String(invoice.id || ''), invoice]));

  const rows = incomplete.map((payment) => {
    const reference = String(payment.reference || '');
    const id = String(payment.id || '');
    const status = String(payment.status || 'UNKNOWN').trim().toUpperCase();
    const invoiceId = String(payment.invoiceId || '');
    const auditMatches = auditLogs.filter((entry) => {
      const details = entry?.details && typeof entry.details === 'object' ? entry.details : {};
      return hasValue(reference) && String(details.reference || '') === reference;
    });
    const actions = auditMatches.map((entry) => String(entry.action || 'UNKNOWN').toUpperCase());
    const reasons: string[] = [];

    increment(statusCounts, status);
    increment(monthCounts, safeDate(payment.createdAt || payment.updatedAt));

    if (!hasValue(payment.providerTransactionId || payment.provider_transaction_id)) reasons.push('missing_provider_transaction_id');
    if (!Number.isFinite(Date.parse(String(payment.verifiedAt || payment.verified_at || '')))) reasons.push('missing_or_invalid_verified_at');
    if (!hasValue(payment.studentId || payment.student_id)) reasons.push('missing_student_id');
    if (!hasValue(reference)) reasons.push('missing_reference');
    if (status !== 'VERIFIED') reasons.push(`status_${status.toLowerCase()}`);
    if (hasValue(payment.failureReason)) {
      withFailureReason++;
      const failure = String(payment.failureReason).toLowerCase();
      if (/abandon/.test(failure)) reasons.push('failure_reason_mentions_abandonment');
      else if (/fail|declin|cancel/.test(failure)) reasons.push('failure_reason_mentions_failure_or_cancellation');
      else reasons.push('failure_reason_recorded');
    }

    for (const reason of reasons) increment(reasonCounts, reason);
    if (hasValue(invoiceId)) {
      withInvoice++;
      const invoice = invoiceById.get(invoiceId);
      if (!invoice) invoiceLinkMissing++;
      else if (
        hasValue(payment.studentId) &&
        hasValue(invoice.studentId) &&
        String(payment.studentId) !== String(invoice.studentId)
      ) invoiceLinkStudentMismatch++;
    }
    if (hasValue(payment.feeItemId)) withFeeItem++;
    if (hasValue(payment.studentId || payment.student_id)) withStudent++;
    if (hasValue(payment.relationalPaymentId)) withRelationalPayment++;
    if (auditMatches.length) withMatchingAuditEvent++;
    matchingAuditEventsTotal += auditMatches.length;
    for (const action of actions) increment(auditActionCounts, action);

    return {
      record: fingerprint(reference || id),
      status,
      createdMonth: safeDate(payment.createdAt || payment.updatedAt),
      evidenceGaps: reasons,
      linkedInvoice: hasValue(invoiceId),
      linkedFeeItem: hasValue(payment.feeItemId),
      hasStudentLink: hasValue(payment.studentId || payment.student_id),
      hasRelationalPaymentLink: hasValue(payment.relationalPaymentId),
      retainedAuditActions: actions,
    };
  });

  let manualUnallocatedAuditLinked = 0;
  let manualUnallocatedCount = 0;
  let manualUnallocatedAmount = 0;
  let manualUnallocatedRows: Array<Record<string, unknown>> = [];

  if (tables.has('student_payments') && tables.has('student_payment_allocations')) {
    const manualPayments = database.prepare('SELECT id, amount, recorded_at FROM student_payments').all() as AnyRow[];
    const manualAllocations = database.prepare(
      'SELECT payment_id, SUM(amount_allocated) AS allocated FROM student_payment_allocations GROUP BY payment_id'
    ).all() as AnyRow[];
    const allocated = new Map(manualAllocations.map((row) => [String(row.payment_id), Number(row.allocated || 0)]));
    const unallocated = manualPayments.filter((row) => !allocated.has(String(row.id)));
    manualUnallocatedCount = unallocated.length;
    manualUnallocatedAmount = unallocated.reduce((sum, row) => sum + Number(row.amount || 0), 0);

    if (tables.has('fee_audit_logs')) {
      const auditRows = database.prepare(
        'SELECT resource_id, action FROM fee_audit_logs WHERE resource_type = ?'
      ).all('STUDENT_PAYMENT') as AnyRow[];
      const auditIds = new Map<string, string[]>();
      for (const row of auditRows) {
        const key = String(row.resource_id || '');
        if (!key) continue;
        const list = auditIds.get(key) || [];
        list.push(String(row.action || 'UNKNOWN'));
        auditIds.set(key, list);
      }
      manualUnallocatedRows = unallocated.map((row) => {
        const actions = auditIds.get(String(row.id)) || [];
        if (actions.length) manualUnallocatedAuditLinked++;
        return {
          record: fingerprint(row.id),
          recordedMonth: safeDate(row.recorded_at),
          hasAuditEvent: actions.length > 0,
          auditActions: actions,
        };
      });
    } else {
      manualUnallocatedRows = unallocated.map((row) => ({
        record: fingerprint(row.id),
        recordedMonth: safeDate(row.recorded_at),
        hasAuditEvent: false,
        auditActions: [],
      }));
    }
  }

  output('READ-ONLY PAYMENT EXCEPTION INVESTIGATION', {
    databaseFile: databasePath,
    sqliteRevision: Number(stateRow.revision || 0),
    incompletePaystackRecords: incomplete.length,
    incompleteByStatus: statusCounts,
    incompleteEvidenceGapCounts: reasonCounts,
    incompleteCreatedMonths: monthCounts,
    linkageSummary: {
      linkedToInvoice: withInvoice,
      linkedToMissingInvoice: invoiceLinkMissing,
      invoiceStudentMismatch: invoiceLinkStudentMismatch,
      linkedToFeeItem: withFeeItem,
      hasStudentLink: withStudent,
      hasRelationalPaymentLink: withRelationalPayment,
    },
    retainedApplicationAuditLog: {
      matchingRecords: withMatchingAuditEvent,
      matchingEvents: matchingAuditEventsTotal,
      actions: auditActionCounts,
      recordsWithFailureReason: withFailureReason,
      note: 'Application audit logs retain only the most recent 2,000 entries; no match does not prove that an event never occurred.',
    },
    anonymisedIncompleteRecords: rows,
    manualPaymentsWithoutAllocation: {
      count: manualUnallocatedCount,
      totalAmountNaira: Number(manualUnallocatedAmount.toFixed(2)),
      withMatchingRelationalAuditEvent: manualUnallocatedAuditLinked,
      records: manualUnallocatedRows,
      note: 'No allocation can be legitimate for an unallocated or differently handled payment; this report only checks the current relational allocation and audit linkage.',
    },
    safetyNote: 'Read-only. No state, payment, invoice, allocation, schema, or audit-log rows were changed. Identifiers are one-way SHA-256 fingerprints; names, emails, raw references, student IDs, and payment IDs are not printed. Audit matches are based on exact payment reference in retained audit details.',
  });

} finally {
  database.close();
}
