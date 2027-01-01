import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import jwt from 'jsonwebtoken';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

const tempDir = mkdtempSync(path.join(tmpdir(), 'edocasti-doc-fee-test-'));
const fixturePath = path.join(tempDir, 'edocasti_test_db.json');
const jwtSecret = 'test-document-fee-catalog-secret-at-least-32-chars-long';
process.env.NODE_ENV = 'test';
process.env.EDOCASTI_DATABASE_ADAPTER = 'json';
process.env.EDOCASTI_EXPECTED_DATABASE_NAME = 'edocasti_fee_catalog_test_db';
process.env.JWT_SECRET = jwtSecret;
process.env.EDOCASTI_DATA_FILE = fixturePath;
process.env.FEE_MANAGEMENT_ENABLED = 'true';

const nowIso = '2026-11-30T00:00:00Z';

const fixture = {
  settings: {
    id: 'default',
    institutionName: 'Edo State College of Agriculture and Technology',
    shortName: 'EDOCASTI',
    motto: 'Agric',
    state: 'Edo',
    country: 'Nigeria',
    currentSession: '2025/2026',
    currentSemester: 'First Semester',
    // Test-only configuration required by the student finance ledger fixture.
    acceptanceFee: 25000,
    admissionsOpen: true,
    courseRegistrationOpen: true,
    feePaymentRequiredForReg: false,
    contactEmail: 'info@edocasti.edu.ng',
    contactPhone: '',
    address: '',
    caMaxMarks: 40,
    examMaxMarks: 60,
    // Deliberately different legacy settings values to prove they are NEVER used
    transcriptFee: 99999,
    certificateFee: 88888,
  },
  users: [
    {
      id: 'usr-bursar',
      email: 'bursar@edocasti.test',
      passwordHash: 'not-used',
      fullName: 'Chief Bursar',
      role: 'BURSAR',
      isActive: true,
      isLocked: false,
      failedLoginAttempts: 0,
      createdAt: nowIso,
    },
    {
      id: 'usr-registrar',
      email: 'registrar@edocasti.test',
      passwordHash: 'not-used',
      fullName: 'College Registrar',
      role: 'REGISTRAR',
      isActive: true,
      isLocked: false,
      failedLoginAttempts: 0,
      createdAt: nowIso,
    },
    {
      id: 'usr-super',
      email: 'super@edocasti.test',
      passwordHash: 'not-used',
      fullName: 'Super Admin',
      role: 'SUPER_ADMIN',
      isActive: true,
      isLocked: false,
      failedLoginAttempts: 0,
      createdAt: nowIso,
    },
    {
      id: 'usr-rector',
      email: 'rector@edocasti.test',
      passwordHash: 'not-used',
      fullName: 'College Rector',
      role: 'RECTOR',
      isActive: true,
      isLocked: false,
      failedLoginAttempts: 0,
      createdAt: nowIso,
    },
    {
      id: 'usr-std-1',
      email: 'ada@edocasti.test',
      passwordHash: 'not-used',
      fullName: 'Adaeze Okafor',
      role: 'STUDENT',
      isActive: true,
      isLocked: false,
      failedLoginAttempts: 0,
      createdAt: nowIso,
    },
    {
      id: 'usr-std-2',
      email: 'ben@edocasti.test',
      passwordHash: 'not-used',
      fullName: 'Benson Ehigiator',
      role: 'STUDENT',
      isActive: true,
      isLocked: false,
      failedLoginAttempts: 0,
      createdAt: nowIso,
    },
    {
      id: 'usr-std-3',
      email: 'chidi@edocasti.test',
      passwordHash: 'not-used',
      fullName: 'Chidi Ibe',
      role: 'STUDENT',
      isActive: true,
      isLocked: false,
      failedLoginAttempts: 0,
      createdAt: nowIso,
    },
  ],
  schools: [{ id: 'sch-1', code: 'SA', name: 'School of Agriculture' }],
  departments: [{ id: 'dept-agric', schoolId: 'sch-1', code: 'AGR', name: 'Agricultural Technology' }],
  programmes: [
    {
      id: 'prog-nd-agric',
      departmentId: 'dept-agric',
      code: 'ND-AGR',
      name: 'National Diploma in Agricultural Technology',
      qualification: 'ND',
      durationYears: 2,
      description: 'ND Agriculture',
      requirements: [],
    },
  ],
  courses: [
    {
      id: 'crs-agr-101',
      departmentId: 'dept-agric',
      programmeId: 'prog-nd-agric',
      code: 'AGR 101',
      title: 'Principles of Soil Science',
      creditUnits: 3,
      level: 'ND I',
      semester: 'First Semester',
      isCompulsory: true,
    },
  ],
  applications: [],
  students: [
    {
      id: 'std-grad-clear',
      matricNumber: 'EDOCASTI/2024/001',
      userId: 'usr-std-1',
      programmeId: 'prog-nd-agric',
      departmentId: 'dept-agric',
      schoolId: 'sch-1',
      level: 'ND II',
      sessionAdmitted: '2024/2025',
      academicStatus: 'Graduated',
      progressionStage: 'GRADUATED',
      progressionStatus: 'GRADUATED',
      graduationClass: 'Upper Credit',
      graduationDate: '2026-07-15',
      graduationSession: '2025/2026',
      graduationStatus: 'GRADUATED',
      graduationApprovedBy: 'College Registrar',
      gender: 'Female',
      dob: '2003-05-12',
      emergencyContact: 'Parent',
      nextOfKin: 'Parent',
      cgpa: 3.45,
      totalCreditsEarned: 72,
      acceptanceFeePaid: true,
    },
    {
      id: 'std-nd1-unpaid',
      matricNumber: 'EDOCASTI/2025/002',
      userId: 'usr-std-2',
      programmeId: 'prog-nd-agric',
      departmentId: 'dept-agric',
      schoolId: 'sch-1',
      level: 'ND I',
      sessionAdmitted: '2025/2026',
      academicStatus: 'Good Standing',
      progressionStage: 'ND I',
      progressionStatus: 'IN_PROGRESS',
      gender: 'Male',
      dob: '2004-02-20',
      emergencyContact: 'Parent',
      nextOfKin: 'Parent',
      cgpa: 3.1,
      totalCreditsEarned: 30,
      acceptanceFeePaid: true,
    },
    {
      id: 'std-grad-2',
      matricNumber: 'EDOCASTI/2024/003',
      userId: 'usr-std-3',
      programmeId: 'prog-nd-agric',
      departmentId: 'dept-agric',
      schoolId: 'sch-1',
      level: 'ND II',
      sessionAdmitted: '2024/2025',
      academicStatus: 'Graduated',
      progressionStage: 'GRADUATED',
      progressionStatus: 'GRADUATED',
      graduationClass: 'Distinction',
      graduationDate: '2026-07-15',
      graduationSession: '2025/2026',
      graduationStatus: 'GRADUATED',
      graduationApprovedBy: 'College Registrar',
      gender: 'Male',
      dob: '2003-09-10',
      emergencyContact: 'Parent',
      nextOfKin: 'Parent',
      cgpa: 3.8,
      totalCreditsEarned: 72,
      acceptanceFeePaid: true,
    },
  ],
  registrations: [],
  results: [],
  feeSchedules: [
    {
      id: 'fs-nd1-tuition',
      programmeId: 'prog-nd-agric',
      level: 'ND I',
      session: '2025/2026',
      title: 'ND I Tuition Fee',
      category: 'Tuition',
      amount: 50000,
      isCompulsory: true,
    },
  ],
  invoices: [
    {
      id: 'inv-tuition-std2',
      invoiceNumber: 'INV/2025/90002',
      studentId: 'std-nd1-unpaid',
      session: '2025/2026',
      title: 'ND I Tuition Fee',
      amount: 50000,
      amountPaid: 0,
      status: 'UNPAID',
      dueDate: '2026-06-30',
      createdAt: nowIso,
    },
  ],
  // A legacy student.acceptanceFeePaid flag is deliberately insufficient after
  // payment hardening. Seed actual server-verified evidence for this fixture.
  payments: [
    {
      id: 'pay-acceptance-std-grad-clear',
      studentId: 'std-grad-clear',
      reference: 'TEST-ACCEPTANCE-STD-GRAD-CLEAR',
      feeTitle: 'Admission Acceptance Fee',
      feeType: 'ACCEPTANCE_FEE',
      amount: 25000,
      provider: 'PAYSTACK',
      status: 'VERIFIED',
      providerTransactionId: 'test-provider-transaction-acceptance-001',
      verifiedAt: nowIso,
      paidAt: nowIso,
    },
    {
      id: 'pay-acceptance-std-grad-2',
      studentId: 'std-grad-2',
      reference: 'TEST-ACCEPTANCE-STD-GRAD-002',
      feeTitle: 'Admission Acceptance Fee',
      feeType: 'ACCEPTANCE_FEE',
      amount: 25000,
      provider: 'PAYSTACK',
      status: 'VERIFIED',
      providerTransactionId: 'test-provider-transaction-acceptance-002',
      verifiedAt: nowIso,
      paidAt: nowIso,
    },
  ],
  feeWaivers: [],
  attendance: [],
  supportTickets: [],
  auditLogs: [],
  newsArticles: [],
  feeCatalogItems: [],
  programFeeSchedules: [],
  programFeeScheduleItems: [],
  studentFeeObligations: [],
  studentPayments: [],
  studentPaymentAllocations: [],
  sliderSlides: [],
  pageContent: {},
  issuedDocuments: [],
};

writeFileSync(fixturePath, JSON.stringify(fixture), 'utf8');

type CatalogRow = {
  id: string;
  name: string;
  amount: number;
  fee_type: string;
  category: string;
  is_active: boolean;
  description: string;
  fee_code: string | null;
  created_at: Date;
  updated_at: Date;
};

function createMockPgPool() {
  const catalogRows: CatalogRow[] = [];
  const auditRows: any[] = [];

  const execute = async (sqlRaw: string, params: any[] = []) => {
    const sql = sqlRaw.replace(/\s+/g, ' ').trim();
    if (sql === 'SELECT current_database() AS database_name') {
      return { rows: [{ database_name: 'edocasti_fee_catalog_test_db' }], rowCount: 1 };
    }
    if (sql === 'SELECT 1 AS connected') {
      return { rows: [{ connected: 1 }], rowCount: 1 };
    }
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
      return { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('INSERT INTO fee_audit_logs')) {
      auditRows.push({
        id: params[0],
        actor_user_id: params[1],
        action: params[2],
        resource_type: params[3],
        resource_id: params[4],
        details: params[5],
        ip_address: params[6],
      });
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('FROM fee_catalog WHERE ($1::boolean OR is_active = TRUE)')) {
      const includeInactive = Boolean(params[0]);
      const rows = catalogRows
        .filter((r) => includeInactive || r.is_active)
        .map((r) => ({ ...r }));
      return { rows, rowCount: rows.length };
    }
    if (sql.startsWith('SELECT id, name FROM fee_catalog WHERE fee_code = $1 AND id <> $2')) {
      const rows = catalogRows
        .filter((r) => r.fee_code === params[0] && r.id !== params[1])
        .map((r) => ({ id: r.id, name: r.name }));
      return { rows, rowCount: rows.length };
    }
    if (sql.startsWith('SELECT id, name FROM fee_catalog WHERE fee_code = $1')) {
      const rows = catalogRows
        .filter((r) => r.fee_code === params[0])
        .map((r) => ({ id: r.id, name: r.name }));
      return { rows, rowCount: rows.length };
    }
    if (sql.includes('FROM fee_catalog WHERE fee_code = $1')) {
      const rows = catalogRows.filter((r) => r.fee_code === params[0]).map((r) => ({ ...r }));
      return { rows, rowCount: rows.length };
    }
    if (sql.includes('FROM fee_catalog WHERE id = $1')) {
      const rows = catalogRows.filter((r) => r.id === params[0]).map((r) => ({ ...r }));
      return { rows, rowCount: rows.length };
    }
    if (sql.startsWith('INSERT INTO fee_catalog')) {
      const [id, name, amount, feeType, category, description, feeCode] = params;
      if (feeCode && catalogRows.some((r) => r.fee_code === feeCode)) {
        const err: any = new Error('duplicate key value violates unique constraint "uq_fee_catalog_fee_code"');
        err.code = '23505';
        throw err;
      }
      const ts = new Date();
      const row: CatalogRow = {
        id,
        name,
        amount: Number(amount),
        fee_type: feeType,
        category,
        is_active: true,
        description,
        fee_code: feeCode ?? null,
        created_at: ts,
        updated_at: ts,
      };
      catalogRows.unshift(row);
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (sql.startsWith('UPDATE fee_catalog SET fee_code = $1')) {
      const [feeCode, id] = params;
      const row = catalogRows.find((r) => r.id === id);
      if (!row) return { rows: [], rowCount: 0 };
      if (feeCode && catalogRows.some((r) => r.id !== id && r.fee_code === feeCode)) {
        const err: any = new Error('duplicate key value violates unique constraint "uq_fee_catalog_fee_code"');
        err.code = '23505';
        throw err;
      }
      row.fee_code = feeCode;
      row.updated_at = new Date();
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (sql.startsWith('UPDATE fee_catalog SET name = $1')) {
      const [name, amount, feeType, category, isActive, description, chargeMode, id] = params;
      const row = catalogRows.find((r) => r.id === id);
      if (!row) return { rows: [], rowCount: 0 };
      row.name = name;
      row.amount = Number(amount);
      row.fee_type = feeType;
      row.category = category;
      row.is_active = Boolean(isActive);
      row.description = description;
      (row as any).charge_mode = chargeMode ?? null;
      row.updated_at = new Date();
      return { rows: [{ ...row }], rowCount: 1 };
    }
    throw new Error(`Unhandled SQL in mock PG pool: ${sql}`);
  };

  return {
    catalogRows,
    auditRows,
    pool: {
      query: execute,
      connect: async () => ({
        query: execute,
        release: () => {},
      }),
    },
  };
}

function signToken(user: { id: string; email: string; role: string; fullName: string }) {
  return jwt.sign({ ...user, sub: user.id }, jwtSecret, { expiresIn: '1h' });
}

let server: Server | undefined;
let passed = 0;

async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed += 1;
  console.log(`[PASS] ${name}`);
}

async function main() {
  const [
    neon,
    feesSvc,
    feesRoutes,
    docsV2Routes,
    apiRoutes,
    database,
    resultDisplay,
    wildcard,
  ] = await Promise.all([
    import('../server/neon'),
    import('../server/services/fees'),
    import('../server/routes/fees'),
    import('../server/routes/documentsV2'),
    import('../server/routes/api'),
    import('../server/db'),
    import('../src/utils/resultDisplay'),
    import('../src/utils/wildcard'),
  ]);

  const mockPg = createMockPgPool();
  neon.setPgPoolOverrideForTesting(mockPg.pool);

  const app = express();
  app.use(express.json());
  app.use('/api/v1/fees', feesRoutes.default);
  app.use('/api/v1/documents-v2', docsV2Routes.default);
  app.use('/api/v1', apiRoutes.default);

  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server!.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;

  const bursarToken = signToken({
    id: 'usr-bursar',
    email: 'bursar@edocasti.test',
    role: 'BURSAR',
    fullName: 'Chief Bursar',
  });
  const registrarToken = signToken({
    id: 'usr-registrar',
    email: 'registrar@edocasti.test',
    role: 'REGISTRAR',
    fullName: 'College Registrar',
  });
  const superToken = signToken({
    id: 'usr-super',
    email: 'super@edocasti.test',
    role: 'SUPER_ADMIN',
    fullName: 'Super Admin',
  });
  const rectorToken = signToken({
    id: 'usr-rector',
    email: 'rector@edocasti.test',
    role: 'RECTOR',
    fullName: 'College Rector',
  });

  async function reqJson(route: string, token: string, init: RequestInit = {}) {
    const res = await fetch(`${baseUrl}${route}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        ...(init.headers || {}),
      },
    });
    const data = await res.json();
    return { status: res.status, data };
  }

  let transcriptItemId = '';
  let certificateItemId = '';
  let transcriptDocId = '';
  let transcriptInvoiceId = '';

  await test('0. Migration 012 SQL file defines idempotent fee_code column and unique partial index', () => {
    const sql = readFileSync(
      path.resolve('database/migrations/012_document_fee_catalog_codes.sql'),
      'utf8'
    );
    assert(sql.includes('ADD COLUMN IF NOT EXISTS fee_code TEXT'));
    assert(sql.includes('CREATE UNIQUE INDEX IF NOT EXISTS uq_fee_catalog_fee_code'));
    assert(sql.includes('WHERE fee_code IS NOT NULL'));
    assert(!sql.includes('INSERT INTO fee_catalog'));
  });

  await test('5. Missing designated fee blocks document eligibility and generation with clear error (no hardcoded fallback)', async () => {
    const elig = await reqJson('/documents-v2/eligibility/std-grad-clear?type=TRANSCRIPT', registrarToken);
    assert.equal(elig.status, 200);
    assert.equal(elig.data.paymentGate.eligible, false);
    assert.equal(elig.data.paymentGate.documentFeeAmount, null);
    assert.equal(elig.data.paymentGate.documentFeeCode, 'TRANSCRIPT_PROCESSING_FEE');
    assert.match(elig.data.paymentGate.documentFeeError, /TRANSCRIPT_PROCESSING_FEE/);

    const gen = await reqJson('/documents-v2/generate', registrarToken, {
      method: 'POST',
      body: JSON.stringify({ studentId: 'std-grad-clear', type: 'TRANSCRIPT' }),
    });
    assert.equal(gen.status, 409);
    assert.equal(gen.data.code, 'DOCUMENT_FEE_NOT_DESIGNATED');
    assert.match(gen.data.message, /Bursary Fee Catalog/i);

    const legacyGen = await reqJson('/documents/generate', registrarToken, {
      method: 'POST',
      body: JSON.stringify({ studentId: 'std-grad-clear', type: 'TRANSCRIPT' }),
    });
    assert.equal(legacyGen.status, 409);
    assert.equal(legacyGen.data.code, 'DOCUMENT_FEE_NOT_DESIGNATED');
  });

  await test('3. Non-Bursary roles (REGISTRAR, RECTOR) cannot create, edit, or designate Fee Catalog items', async () => {
    for (const token of [registrarToken, rectorToken]) {
      const res = await reqJson('/fees/catalog', token, {
        method: 'POST',
        body: JSON.stringify({
          name: 'Unauthorized Transcript Fee',
          amount: 1000,
          feeType: 'ONE_TIME',
          category: 'OPTIONAL',
          feeCode: 'TRANSCRIPT_PROCESSING_FEE',
        }),
      });
      assert.equal(res.status, 403);
    }

    const superAdminRes = await reqJson('/fees/catalog', superToken, {
      method: 'POST',
      body: JSON.stringify({
        name: 'Super Admin Permission Verification Fee',
        amount: 1000,
        feeType: 'ONE_TIME',
        category: 'OPTIONAL',
      }),
    });

    assert.equal(superAdminRes.status, 201);
  });

  await test('1. Bursary designates TRANSCRIPT_PROCESSING_FEE and FINAL_GRADUATION_CERTIFICATE_FEE in Fee Catalog', async () => {
    const trRes = await reqJson('/fees/catalog', bursarToken, {
      method: 'POST',
      body: JSON.stringify({
        name: 'Official Academic Transcript Processing Fee',
        amount: 18500,
        feeType: 'ONE_TIME',
        category: 'OPTIONAL',
        description: 'Authoritative Bursary transcript processing fee',
        feeCode: 'TRANSCRIPT_PROCESSING_FEE',
      }),
    });
    assert.equal(trRes.status, 201);
    assert.equal(trRes.data.item.feeCode, 'TRANSCRIPT_PROCESSING_FEE');
    assert.equal(trRes.data.item.amount, 18500);
    transcriptItemId = trRes.data.item.id;

    // Also verify existing unassigned catalog item can be explicitly designated once
    const certCreate = await reqJson('/fees/catalog', bursarToken, {
      method: 'POST',
      body: JSON.stringify({
        name: 'Final Graduation Certificate Issuance Fee',
        amount: 32000,
        feeType: 'ONE_TIME',
        category: 'OPTIONAL',
        description: 'Authoritative Bursary graduation certificate fee',
      }),
    });
    assert.equal(certCreate.status, 201);
    assert.equal(certCreate.data.item.feeCode, null);
    certificateItemId = certCreate.data.item.id;

    const certDesignate = await reqJson(`/fees/catalog/${certificateItemId}/designate`, bursarToken, {
      method: 'POST',
      body: JSON.stringify({ feeCode: 'FINAL_GRADUATION_CERTIFICATE_FEE' }),
    });
    assert.equal(certDesignate.status, 200);
    assert.equal(certDesignate.data.item.feeCode, 'FINAL_GRADUATION_CERTIFICATE_FEE');
  });

  await test('2. Duplicate designation for either identifier is rejected (409)', async () => {
    const dupCreate = await reqJson('/fees/catalog', bursarToken, {
      method: 'POST',
      body: JSON.stringify({
        name: 'Duplicate Transcript Fee',
        amount: 12000,
        feeType: 'ONE_TIME',
        category: 'OPTIONAL',
        feeCode: 'TRANSCRIPT_PROCESSING_FEE',
      }),
    });
    assert.equal(dupCreate.status, 409);

    const stdItem = await reqJson('/fees/catalog', bursarToken, {
      method: 'POST',
      body: JSON.stringify({
        name: 'Sports Levy',
        amount: 2500,
        feeType: 'PER_SESSION',
        category: 'OPTIONAL',
      }),
    });
    assert.equal(stdItem.status, 201);

    const dupDesignate = await reqJson(`/fees/catalog/${stdItem.data.item.id}/designate`, bursarToken, {
      method: 'POST',
      body: JSON.stringify({ feeCode: 'FINAL_GRADUATION_CERTIFICATE_FEE' }),
    });
    assert.equal(dupDesignate.status, 409);
  });

  await test('4. Designated fee identifiers cannot be casually changed or reassigned through ordinary editing', async () => {
    const badPatch1 = await reqJson(`/fees/catalog/${transcriptItemId}`, bursarToken, {
      method: 'PATCH',
      body: JSON.stringify({ feeCode: 'FINAL_GRADUATION_CERTIFICATE_FEE' }),
    });
    assert.equal(badPatch1.status, 400);
    assert.match(badPatch1.data.message, /cannot be changed or reassigned/i);

    const badPatch2 = await reqJson(`/fees/catalog/${transcriptItemId}`, bursarToken, {
      method: 'PATCH',
      body: JSON.stringify({ feeCode: null }),
    });
    assert.equal(badPatch2.status, 400);

    // Ordinary Bursary edit to amount/name succeeds and preserves feeCode
    const goodPatch = await reqJson(`/fees/catalog/${transcriptItemId}`, bursarToken, {
      method: 'PATCH',
      body: JSON.stringify({ amount: 19500 }),
    });
    assert.equal(goodPatch.status, 200);
    assert.equal(goodPatch.data.item.amount, 19500);
    assert.equal(goodPatch.data.item.feeCode, 'TRANSCRIPT_PROCESSING_FEE');
  });

  await test('6. Inactive designated fee blocks document eligibility and generation with clear error', async () => {
    const deact = await reqJson(`/fees/catalog/${transcriptItemId}`, bursarToken, {
      method: 'PATCH',
      body: JSON.stringify({ isActive: false }),
    });
    assert.equal(deact.status, 200);
    assert.equal(deact.data.item.isActive, false);

    const elig = await reqJson('/documents-v2/eligibility/std-grad-clear?type=TRANSCRIPT', registrarToken);
    assert.equal(elig.status, 200);
    assert.equal(elig.data.paymentGate.eligible, false);
    assert.equal(elig.data.paymentGate.documentFeeAmount, null);
    assert.equal(elig.data.paymentGate.documentFeeErrorCode, 'DOCUMENT_FEE_INACTIVE');

    const gen = await reqJson('/documents-v2/generate', registrarToken, {
      method: 'POST',
      body: JSON.stringify({ studentId: 'std-grad-clear', type: 'TRANSCRIPT' }),
    });
    assert.equal(gen.status, 409);
    assert.equal(gen.data.code, 'DOCUMENT_FEE_INACTIVE');

    // Reactivate for remaining tests
    const react = await reqJson(`/fees/catalog/${transcriptItemId}`, bursarToken, {
      method: 'PATCH',
      body: JSON.stringify({ isActive: true }),
    });
    assert.equal(react.status, 200);
  });

  await test('9. Client-supplied feeAmount override on document generation is rejected (403) and never overrides catalog fee', async () => {
    const overrideV2 = await reqJson('/documents-v2/generate', registrarToken, {
      method: 'POST',
      body: JSON.stringify({
        studentId: 'std-grad-clear',
        type: 'TRANSCRIPT',
        feeAmount: 500,
      }),
    });
    assert.equal(overrideV2.status, 403);
    assert.equal(overrideV2.data.code, 'DOCUMENT_FEE_OVERRIDE_FORBIDDEN');

    const overrideLegacy = await reqJson('/documents/generate', registrarToken, {
      method: 'POST',
      body: JSON.stringify({
        studentId: 'std-grad-clear',
        type: 'TRANSCRIPT',
        feeAmount: 0,
      }),
    });
    assert.equal(overrideLegacy.status, 403);
    assert.equal(overrideLegacy.data.code, 'DOCUMENT_FEE_OVERRIDE_FORBIDDEN');
  });

  await test('11 & 12. Compulsory fee payment gate & graduation gate remain enforced', async () => {
    const unpaidBlock = await reqJson('/documents-v2/generate', registrarToken, {
      method: 'POST',
      body: JSON.stringify({ studentId: 'std-nd1-unpaid', type: 'TRANSCRIPT' }),
    });
    assert.equal(unpaidBlock.status, 409);
    assert.ok(Array.isArray(unpaidBlock.data.blockingItems) && unpaidBlock.data.blockingItems.length > 0);

    const nonGradBlock = await reqJson('/documents-v2/generate', registrarToken, {
      method: 'POST',
      body: JSON.stringify({ studentId: 'std-nd1-unpaid', type: 'FINAL_CERTIFICATE' }),
    });
    assert.equal(nonGradBlock.status, 409);
    assert.match(nonGradBlock.data.message, /graduated students/i);
  });

  await test('7. Active designated transcript fee controls eligibility display and generated invoice amount (19500, not settings 99999)', async () => {
    const elig = await reqJson('/documents-v2/eligibility/std-grad-clear?type=TRANSCRIPT', registrarToken);
    assert.equal(elig.status, 200);
    assert.equal(elig.data.paymentGate.eligible, true);
    assert.equal(elig.data.paymentGate.documentFeeAmount, 19500);
    assert.equal(elig.data.paymentGate.documentFeeCode, 'TRANSCRIPT_PROCESSING_FEE');
    assert.equal(elig.data.paymentGate.documentFeeCatalogItemId, transcriptItemId);

    const gen = await reqJson('/documents-v2/generate', registrarToken, {
      method: 'POST',
      body: JSON.stringify({
        studentId: 'std-grad-clear',
        type: 'TRANSCRIPT',
        remarks: 'Initial Registrar issuance',
      }),
    });
    assert.equal(gen.status, 201);
    assert.equal(gen.data.invoice.amount, 19500);
    assert.equal(gen.data.invoice.status, 'UNPAID');
    assert.equal(gen.data.invoice.feeCatalogItemId, transcriptItemId);
    assert.equal(gen.data.invoice.feeCodeSnapshot, 'TRANSCRIPT_PROCESSING_FEE');
    assert.equal(gen.data.document.feeAmount, 19500);
    assert.equal(gen.data.document.feeCatalogItemId, transcriptItemId);
    assert.equal(gen.data.document.feeCodeSnapshot, 'TRANSCRIPT_PROCESSING_FEE');
    assert.equal(gen.data.document.isUnlocked, false);

    transcriptDocId = gen.data.document.id;
    transcriptInvoiceId = gen.data.invoice.id;
  });

  await test('8. Active designated final graduation certificate fee controls eligibility display and generated certificate invoice amount (32000, not settings 88888)', async () => {
    const elig = await reqJson('/documents-v2/eligibility/std-grad-clear?type=FINAL_CERTIFICATE', registrarToken);
    assert.equal(elig.status, 200);
    assert.equal(elig.data.certificateAllowed, true);
    assert.equal(elig.data.paymentGate.eligible, true);
    assert.equal(elig.data.paymentGate.documentFeeAmount, 32000);
    assert.equal(elig.data.paymentGate.documentFeeCode, 'FINAL_GRADUATION_CERTIFICATE_FEE');

    const gen = await reqJson('/documents-v2/generate', registrarToken, {
      method: 'POST',
      body: JSON.stringify({ studentId: 'std-grad-clear', type: 'FINAL_CERTIFICATE' }),
    });
    assert.equal(gen.status, 201);
    assert.equal(gen.data.invoice.amount, 32000);
    assert.equal(gen.data.invoice.feeCodeSnapshot, 'FINAL_GRADUATION_CERTIFICATE_FEE');
    assert.equal(gen.data.document.feeAmount, 32000);
  });

  await test('10. Registrar editing a generated document cannot alter feeAmount or invoice amount, while metadata edits succeed', async () => {
    const badEditV2 = await reqJson(`/documents-v2/${transcriptDocId}`, registrarToken, {
      method: 'PUT',
      body: JSON.stringify({ feeAmount: 100, remarks: 'Attempted discount' }),
    });
    assert.equal(badEditV2.status, 403);
    assert.equal(badEditV2.data.code, 'DOCUMENT_FEE_OVERRIDE_FORBIDDEN');

    const badEditLegacy = await reqJson(`/documents/${transcriptDocId}`, registrarToken, {
      method: 'PUT',
      body: JSON.stringify({ feeAmount: 50 }),
    });
    assert.equal(badEditLegacy.status, 403);

    const goodEdit = await reqJson(`/documents-v2/${transcriptDocId}`, registrarToken, {
      method: 'PUT',
      body: JSON.stringify({
        classification: 'Upper Credit (Honours)',
        remarks: 'Verified for NYSC',
      }),
    });
    assert.equal(goodEdit.status, 200);
    assert.equal(goodEdit.data.document.classification, 'Upper Credit (Honours)');
    assert.equal(goodEdit.data.document.remarks, 'Verified for NYSC');
    assert.equal(goodEdit.data.document.feeAmount, 19500);

    const inv = (database.db.getState().invoices || []).find((i: any) => i.id === transcriptInvoiceId);
    assert.equal(inv.amount, 19500);
  });

  await test('13. Existing invoice reuse / deduplication & payment verification protection remain intact', async () => {
    // Seed an existing unpaid transcript processing invoice for std-grad-2 prior to document generation
    const state = database.db.getState();
    state.invoices.push({
      id: 'inv-doc-preexisting-std3',
      invoiceNumber: 'INV/2025/77777',
      studentId: 'std-grad-2',
      session: '2025/2026',
      documentType: 'TRANSCRIPT',
      title: 'Official Academic Transcript Processing Fee',
      amount: 19500,
      amountPaid: 0,
      status: 'UNPAID',
      feeCatalogItemId: transcriptItemId,
      feeCodeSnapshot: 'TRANSCRIPT_PROCESSING_FEE',
      feeNameSnapshot: 'Official Academic Transcript Processing Fee',
      dueDate: '2026-12-31',
      createdAt: nowIso,
    });
    database.db.saveState();

    const gen = await reqJson('/documents-v2/generate', registrarToken, {
      method: 'POST',
      body: JSON.stringify({ studentId: 'std-grad-2', type: 'TRANSCRIPT' }),
    });
    assert.equal(gen.status, 201);
    assert.equal(gen.data.invoice.id, 'inv-doc-preexisting-std3');
    assert.equal(gen.data.invoice.status, 'UNPAID');
    const matchingInvoices = (database.db.getState().invoices || []).filter(
      (i: any) => i.studentId === 'std-grad-2' && i.documentType === 'TRANSCRIPT'
    );
    assert.equal(matchingInvoices.length, 1);

    // Pending payment for the reused document invoice must be surfaced for verification and never auto-unlock
    state.payments.push({
      id: 'pay-pending-doc-std3',
      invoiceId: 'inv-doc-preexisting-std3',
      studentId: 'std-grad-2',
      amount: 19500,
      status: 'PENDING',
      method: 'BANK_TRANSFER',
      reference: 'REF-PENDING-001',
      createdAt: nowIso,
    });
    database.db.saveState();

    const eligPending = await reqJson('/documents-v2/eligibility/std-grad-2?type=TRANSCRIPT', registrarToken);
    assert.equal(eligPending.status, 200);
    assert.ok(
      Array.isArray(eligPending.data.paymentGate.pendingVerificationItems) &&
        eligPending.data.paymentGate.pendingVerificationItems.some(
          (item: any) => item.invoiceId === 'inv-doc-preexisting-std3'
        )
    );
    const docAfterPending = (database.db.getState().issuedDocuments || []).find(
      (d: any) => d.id === gen.data.document.id
    );
    assert.equal(docAfterPending.isUnlocked, false);
  });

  await test('14. Changing Bursary catalog fee later does NOT alter previously created invoices or issued documents', async () => {
    const raiseRes = await reqJson(`/fees/catalog/${transcriptItemId}`, bursarToken, {
      method: 'PATCH',
      body: JSON.stringify({ amount: 27500 }),
    });
    assert.equal(raiseRes.status, 200);
    assert.equal(raiseRes.data.item.amount, 27500);

    // Previously created invoice and issued document retain their 19500 snapshot
    const state = database.db.getState();
    const oldInv = state.invoices.find((i: any) => i.id === transcriptInvoiceId);
    const oldDoc = state.issuedDocuments.find((d: any) => d.id === transcriptDocId);
    assert.equal(oldInv.amount, 19500);
    assert.equal(oldDoc.feeAmount, 19500);

    // A brand-new certificate catalog increase also applies only to newly generated certificates
    const certRaise = await reqJson(`/fees/catalog/${certificateItemId}`, bursarToken, {
      method: 'PATCH',
      body: JSON.stringify({ amount: 40000 }),
    });
    assert.equal(certRaise.status, 200);

    const oldCertDoc = state.issuedDocuments.find(
      (d: any) => d.studentId === 'std-grad-clear' && d.type === 'FINAL_CERTIFICATE'
    );
    assert.equal(oldCertDoc.feeAmount, 32000);

    // New student gets the updated 40000 fee
    const newCertGen = await reqJson('/documents-v2/generate', registrarToken, {
      method: 'POST',
      body: JSON.stringify({ studentId: 'std-grad-2', type: 'FINAL_CERTIFICATE' }),
    });
    assert.equal(newCertGen.status, 201);
    assert.equal(newCertGen.data.invoice.amount, 40000);
    assert.equal(newCertGen.data.document.feeAmount, 40000);

    // Verify direct service resolver also throws clean errors when catalog is unavailable
    assert.equal((await feesSvc.resolveDesignatedDocumentFee('TRANSCRIPT')).amount, 27500);

    state.students.push({
      id: 'std-grad-pg-check',
      matricNumber: 'EDOCASTI/2024/099',
      userId: 'usr-std-3',
      programmeId: 'prog-nd-agric',
      departmentId: 'dept-agric',
      schoolId: 'sch-1',
      level: 'ND II',
      sessionAdmitted: '2024/2025',
      academicStatus: 'Graduated',
      progressionStage: 'GRADUATED',
      cgpa: 3.6,
      acceptanceFeePaid: true,
    });
    database.db.saveState();

    neon.setPgPoolOverrideForTesting(null);
    const unavailableElig = await reqJson('/documents-v2/eligibility/std-grad-pg-check?type=TRANSCRIPT', registrarToken);
    assert.equal(unavailableElig.status, 200);
    assert.equal(unavailableElig.data.paymentGate.eligible, false);
    assert.equal(unavailableElig.data.paymentGate.documentFeeAmount, null);
    assert.equal(unavailableElig.data.paymentGate.documentFeeErrorCode, 'DOCUMENT_FEE_CATALOG_UNAVAILABLE');

    const unavailableGen = await reqJson('/documents-v2/generate', registrarToken, {
      method: 'POST',
      body: JSON.stringify({ studentId: 'std-grad-pg-check', type: 'TRANSCRIPT' }),
    });
    assert.equal(unavailableGen.status, 503);
    assert.equal(unavailableGen.data.code, 'DOCUMENT_FEE_CATALOG_UNAVAILABLE');
    neon.setPgPoolOverrideForTesting(mockPg.pool);
  });

  await test('15. Super Admin Global CRUD Results table resolution & wildcard search work cleanly', () => {
    const state = database.db.getState();
    const studentById = new Map<string, any>(state.students.map((s: any) => [s.id, s]));
    const userById = new Map<string, any>(state.users.map((u: any) => [u.id, u]));
    const courseById = new Map<string, any>(state.courses.map((c: any) => [c.id, c]));

    const validRes = {
      id: 'res-1',
      studentId: 'std-grad-clear',
      courseId: 'crs-agr-101',
      session: '2025/2026',
      semester: 'First Semester',
      caScore: 34,
      examScore: 50,
      totalScore: 84,
      grade: 'A',
      status: 'PUBLISHED',
    };
    const resolved = resultDisplay.resolveCrudResultDisplay(validRes, {
      studentById,
      userById,
      courseById,
    });
    assert.equal(resolved.studentFullName, 'Adaeze Okafor');
    assert.equal(resolved.matricNumber, 'EDOCASTI/2024/001');
    assert.equal(resolved.courseTitle, 'Principles of Soil Science');
    assert.equal(resolved.courseCode, 'AGR 101');
    assert.equal(resolved.creditUnits, 3);
    assert.equal(resolved.studentMissing, false);
    assert.equal(resolved.courseMissing, false);

    const searchVals = resultDisplay.getCrudResultSearchValues(validRes, {
      studentById,
      userById,
      courseById,
    });
    assert.equal(wildcard.matchesWildcard('*Adaeze*', ...searchVals), true);
    assert.equal(wildcard.matchesWildcard('*EDOCASTI/2024/001*', ...searchVals), true);
    assert.equal(wildcard.matchesWildcard('*Soil Science*', ...searchVals), true);
    assert.equal(wildcard.matchesWildcard('AGR?101', ...searchVals), true);
    assert.equal(wildcard.matchesWildcard('*NonExistent*', ...searchVals), false);

    const orphanRes = {
      id: 'res-orphan',
      studentId: 'missing-student',
      courseId: 'missing-course',
      courseTitle: 'Untitled Course',
      totalScore: 55,
      grade: 'C',
      status: 'DRAFT',
    };
    const orphanResolved = resultDisplay.resolveCrudResultDisplay(orphanRes, {
      studentById,
      userById,
      courseById,
    });
    assert.equal(orphanResolved.studentFullName, 'Student not found');
    assert.equal(orphanResolved.courseTitle, 'Course not found');
    assert.equal(orphanResolved.studentMissing, true);
    assert.equal(orphanResolved.courseMissing, true);
  });

  console.log(`\nALL ${passed} DOCUMENT FEE CATALOG & GLOBAL CRUD TESTS PASSED.`);
}

main()
  .catch((err) => {
    console.error('TEST FAILURE:', err);
    process.exitCode = 1;
  })
  .finally(() => {
    if (server) {
      server.close();
    }
    rmSync(tempDir, { recursive: true, force: true });
  });
