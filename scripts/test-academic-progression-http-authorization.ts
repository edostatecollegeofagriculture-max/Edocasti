import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import type { Request } from 'express';
import jwt from 'jsonwebtoken';
import type { AddressInfo } from 'node:net';
import { SqliteStateStore } from '../server/persistence/sqliteStateStore';

// Exercise the real authentication middleware against an isolated synthetic
// SQLite database. Never open or mutate the developer's application database.
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edocasti-progression-http-auth-'));
const databasePath = path.join(tempDir, 'application.sqlite');

process.env.NODE_ENV = 'test';
process.env.EDOCASTI_DATABASE_ADAPTER = 'sqlite';
process.env.EDOCASTI_DATA_FILE = databasePath;
process.env.EDOCASTI_READ_ONLY_DATA = 'false';
process.env.EDOCASTI_USE_POSTGRES_STATE = 'false';
process.env.DATABASE_URL = '';

const user = (id: string, role: string, scope: Record<string, string> = {}, flags: Record<string, boolean> = {}) => ({
  id,
  email: `${id}@integration.invalid`,
  fullName: `Synthetic ${role}`,
  role,
  isActive: flags.isActive ?? true,
  isLocked: flags.isLocked ?? false,
  ...scope,
});

const users = [
  user('student-a-user', 'STUDENT'),
  user('student-b-user', 'STUDENT'),
  user('registrar-a', 'REGISTRAR'),
  user('dean-a', 'DEAN', { schoolId: 'school-a' }),
  user('dean-b', 'DEAN', { schoolId: 'school-b' }),
  user('hod-a', 'HOD', { departmentId: 'dept-a' }),
  user('hod-b', 'HOD', { departmentId: 'dept-b' }),
  user('exam-b', 'EXAM_OFFICER', { departmentId: 'dept-b' }),
  user('rector-a', 'RECTOR'),
  user('super-admin-a', 'SUPER_ADMIN'),
  user('inactive-a', 'REGISTRAR', {}, { isActive: false }),
  user('locked-a', 'REGISTRAR', {}, { isLocked: true }),
];

const fixture = new SqliteStateStore(databasePath);
fixture.initialize({
  settings: {},
  users,
  schools: [{ id: 'school-a', name: 'Test School A' }, { id: 'school-b', name: 'Test School B' }],
  departments: [
    { id: 'dept-a', name: 'Test Department A', schoolId: 'school-a' },
    { id: 'dept-b', name: 'Test Department B', schoolId: 'school-b' },
  ],
  programmes: [],
  courses: [],
  students: [],
  invoices: [],
  registrations: [],
  auditLogs: [],
});
fixture.close();

const { db } = await import('../server/db');
const {
  JWT_SECRET,
  authenticateToken,
  requireRoles,
  canApproveExtensionYearThreeManagementPass,
  canReadStudentAcademicRecord,
} = await import('../server/auth');

await db.initializePersistentStore();

const studentScopes = new Map([
  ['student-a', { userId: 'student-a-user', departmentId: 'dept-a', schoolId: 'school-a' }],
  ['student-b', { userId: 'student-b-user', departmentId: 'dept-b', schoolId: 'school-b' }],
]);

const app = express();
app.use(express.json());
const authenticate = authenticateToken;

app.get('/staff/registrar', authenticate, requireRoles('REGISTRAR'), (_req, res) => {
  res.status(200).json({ success: true });
});

app.post('/registry/exception-review', authenticate, requireRoles('REGISTRAR', 'SUPER_ADMIN'), (_req, res) => {
  res.status(200).json({ success: true });
});

app.get(
  '/students/:studentId/academic-record',
  authenticate,
  requireRoles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR', 'RECTOR', 'DEAN', 'HOD', 'EXAM_OFFICER', 'STUDENT'),
  (req, res) => {
    const actor = (req as Request & { user?: Record<string, any> }).user;
    const student = studentScopes.get(String(req.params.studentId));
    if (!student) return res.status(404).json({ success: false });
    if (!canReadStudentAcademicRecord(actor, student)) {
      return res.status(403).json({ success: false });
    }
    return res.status(200).json({ success: true });
  },
);

app.post('/students/:studentId/progression/management-pass', authenticate, (req, res) => {
  const actor = (req as Request & { user?: Record<string, any> }).user;
  if (!canApproveExtensionYearThreeManagementPass(actor)) {
    return res.status(403).json({ success: false });
  }
  return res.status(200).json({ success: true });
});

const server = app.listen(0, '127.0.0.1');
await new Promise<void>((resolve, reject) => {
  server.once('listening', resolve);
  server.once('error', reject);
});
const address = server.address() as AddressInfo;
const baseUrl = `http://127.0.0.1:${address.port}`;

function tokenFor(userId: string, expiresIn: number = 300): string {
  return jwt.sign({ sub: userId }, JWT_SECRET, { algorithm: 'HS256', expiresIn });
}

async function request(
  route: string,
  options: { method?: string; userId?: string; rawToken?: string } = {},
): Promise<Response> {
  const token = options.rawToken ?? (options.userId ? tokenFor(options.userId) : undefined);
  return fetch(`${baseUrl}${route}`, {
    method: options.method ?? 'GET',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(options.method === 'POST' ? { body: JSON.stringify({}) } : {}),
  });
}

let passed = 0;
async function test(name: string, run: () => Promise<void>) {
  await run();
  passed += 1;
  console.log(`[PASS] ${name}`);
}

try {
  await test('missing bearer token returns HTTP 401', async () => {
    assert.equal((await request('/staff/registrar')).status, 401);
  });
  await test('invalid bearer token returns HTTP 401', async () => {
    assert.equal((await request('/staff/registrar', { rawToken: 'not-a-valid-token' })).status, 401);
  });
  await test('token for a deleted user returns HTTP 401', async () => {
    assert.equal((await request('/staff/registrar', { rawToken: tokenFor('deleted-user') })).status, 401);
  });
  await test('expired bearer token returns HTTP 401', async () => {
    assert.equal((await request('/staff/registrar', { rawToken: tokenFor('registrar-a', -1) })).status, 401);
  });
  await test('deactivated account returns HTTP 403', async () => {
    assert.equal((await request('/staff/registrar', { userId: 'inactive-a' })).status, 403);
  });
  await test('locked account returns HTTP 403', async () => {
    assert.equal((await request('/staff/registrar', { userId: 'locked-a' })).status, 403);
  });
  await test('authenticated role without route permission returns HTTP 403', async () => {
    assert.equal((await request('/staff/registrar', { userId: 'student-a-user' })).status, 403);
  });
  await test('Registrar with route permission receives HTTP 200', async () => {
    assert.equal((await request('/staff/registrar', { userId: 'registrar-a' })).status, 200);
  });
  await test('non-Registrar cannot review an exception', async () => {
    assert.equal((await request('/registry/exception-review', { method: 'POST', userId: 'hod-a' })).status, 403);
  });
  await test('Registrar can pass the exception-review role guard', async () => {
    assert.equal((await request('/registry/exception-review', { method: 'POST', userId: 'registrar-a' })).status, 200);
  });
  await test('SUPER_ADMIN global bypass is applied by shared role middleware', async () => {
    assert.equal((await request('/registry/exception-review', { method: 'POST', userId: 'super-admin-a' })).status, 200);
  });
  await test('student can read own academic record', async () => {
    assert.equal((await request('/students/student-a/academic-record', { userId: 'student-a-user' })).status, 200);
  });
  await test('student cannot read another student academic record', async () => {
    assert.equal((await request('/students/student-b/academic-record', { userId: 'student-a-user' })).status, 403);
  });
  await test('SUPER_ADMIN can read any student record across department and school scope', async () => {
    assert.equal((await request('/students/student-b/academic-record', { userId: 'super-admin-a' })).status, 200);
  });
  await test('Dean can read within assigned school', async () => {
    assert.equal((await request('/students/student-a/academic-record', { userId: 'dean-a' })).status, 200);
  });
  await test('Dean cannot read outside assigned school', async () => {
    assert.equal((await request('/students/student-b/academic-record', { userId: 'dean-a' })).status, 403);
  });
  await test('HOD can read within matching department', async () => {
    assert.equal((await request('/students/student-a/academic-record', { userId: 'hod-a' })).status, 200);
  });
  await test('HOD cannot read outside assigned department', async () => {
    assert.equal((await request('/students/student-b/academic-record', { userId: 'hod-a' })).status, 403);
  });
  await test('Exam Officer cannot read outside assigned department', async () => {
    assert.equal((await request('/students/student-a/academic-record', { userId: 'exam-b' })).status, 403);
  });
  await test('Rector receives HTTP 200 on the Rector-only management-pass guard', async () => {
    assert.equal((await request('/students/student-a/progression/management-pass', { method: 'POST', userId: 'rector-a' })).status, 200);
  });
  await test('SUPER_ADMIN receives HTTP 200 when acting on behalf of the Rector', async () => {
    assert.equal((await request('/students/student-a/progression/management-pass', { method: 'POST', userId: 'super-admin-a' })).status, 200);
  });

  console.log(`RESULT: ${passed} PASS, 0 FAIL`);
} finally {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
  await db.closePersistentStore();
  fs.rmSync(tempDir, { recursive: true, force: true });
}
