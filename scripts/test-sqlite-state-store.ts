import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { SqliteStateStore } from '../server/persistence/sqliteStateStore';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edocasti-sqlite-state-'));
const databasePath = path.join(tempDir, 'state', 'edocasti.sqlite');

try {
  const store = new SqliteStateStore(databasePath);
  assert.throws(
    () => store.initialize(),
    /empty and no explicit local seed state/
  );

  const seeded = store.initialize({
    marker: 'sqlite-local-synthetic-state',
    users: [{ id: 'test-user', role: 'STUDENT' }],
  });
  assert.equal(seeded.revision, 1);

  const nextRevision = store.save(
    { ...seeded.state, marker: 'sqlite-state-write-confirmed' },
    seeded.revision
  );
  assert.equal(nextRevision, 2);

  assert.throws(
    () => store.save({ marker: 'stale-write' }, 1),
    /revision conflict/
  );

  store.close();

  const restarted = new SqliteStateStore(databasePath);
  const recovered = restarted.read();
  assert.equal(recovered.revision, 2);
  assert.equal(recovered.state.marker, 'sqlite-state-write-confirmed');
  restarted.close();

  // Exercise the application DatabaseEngine, not only the isolated adapter.
  const integratedPath = path.join(tempDir, 'integrated', 'application.sqlite');
  process.env.NODE_ENV = 'test';
  process.env.EDOCASTI_DATABASE_ADAPTER = 'sqlite';
  process.env.EDOCASTI_DATA_FILE = integratedPath;
  process.env.EDOCASTI_READ_ONLY_DATA = 'false';
  const { db } = await import('../server/db');
  // Test fixture creation is explicit and separate from application startup.
  const integrationFixture = new SqliteStateStore(integratedPath);
  integrationFixture.initialize({
    settings: { currentSession: '2026/2027' },
    users: [],
    schools: [],
    departments: [],
    programmes: [],
    courses: [],
    students: [],
    invoices: [],
    registrations: [],
    auditLogs: [],
  });
  integrationFixture.close();
  await db.initializePersistentStore();
  assert.equal(db.getDatabaseAdapter(), 'sqlite');
  db.getState().integrationMarker = 'sqlite-database-engine-write';
  db.saveState();
  await db.closePersistentStore();

  const restart = spawnSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e', `
      import { db } from './server/db.ts';
      await db.initializePersistentStore();
      if (db.getDatabaseAdapter() !== 'sqlite') throw new Error('Expected SQLite adapter.');
      if (db.getState().integrationMarker !== 'sqlite-database-engine-write') throw new Error('SQLite application state did not survive restart.');
      await db.closePersistentStore();
    `],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_ENV: 'test',
        EDOCASTI_DATABASE_ADAPTER: 'sqlite',
        EDOCASTI_DATA_FILE: integratedPath,
        EDOCASTI_READ_ONLY_DATA: 'false',
      },
    }
  );
  assert.equal(restart.status, 0, restart.stderr + restart.stdout);

  // Approved ECASTI legacy defaults apply in memory without rewriting SQLite.
  const compatibilityPath = path.join(
    tempDir,
    'compatibility',
    'application.sqlite'
  );

  const approvedCourseIds = [
    'crs-ecasti-at-ndi-fs-01',
    'crs-ecasti-at-ndi-fs-02',
    'crs-ecasti-at-ndi-fs-03',
    'crs-ecasti-at-ndi-ss-01',
    'crs-ecasti-at-ndi-ss-02',
    'crs-ecasti-at-ndi-ss-03',
    'crs-ecasti-at-ndii-fs-01',
    'crs-ecasti-at-ndii-fs-02',
    'crs-ecasti-at-ndii-fs-03',
    'crs-ecasti-at-ndii-ss-01',
    'crs-ecasti-at-ndii-ss-02',
    'crs-ecasti-at-ndii-ss-03',
  ];

  const approvedLegacyState = {
    settings: { currentSession: '2025/2026' },
    schools: [{ id: 'sch-agric', name: 'School of Agriculture' }],
    departments: [{
      id: 'dept-ecasti-ga',
      name: 'General Agriculture',
      schoolId: 'sch-agric',
    }],
    programmes: [{
      id: 'prog-ecasti-at',
      name: 'Agricultural Technology',
      departmentId: 'dept-ecasti-ga',
      qualification: 'ND',
      schoolId: 'sch-agric',
    }],
    courses: approvedCourseIds.map((id) => ({
      id,
      programmeId: 'prog-ecasti-at',
      departmentId: 'dept-ecasti-ga',
      schoolId: 'sch-agric',
    })),
    students: [],
    invoices: [],
    registrations: [],
  };

  const compatibilityStore = new SqliteStateStore(compatibilityPath);
  compatibilityStore.initialize(approvedLegacyState);
  compatibilityStore.close();

  const compatibilityStart = spawnSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e', [
      "import assert from 'node:assert/strict';",
      "import { db } from './server/db.ts';",
      'await db.initializePersistentStore();',
      "assert.equal(db.getDatabaseAdapter(), 'sqlite');",
      'const state = db.getState();',
      "const programme = state.programmes.find((item) => item.id === 'prog-ecasti-at');",
      "assert.ok(programme, 'Approved legacy programme must exist.');",
      "assert.equal(programme.certificationLevel, 'ND');",
      'assert.equal(programme.isActive, true);',
      'assert.equal(state.courses.length, 12);',
      "assert.deepEqual(state.courses.map((course) => course.id).sort(), " +
        "['crs-ecasti-at-ndi-fs-01','crs-ecasti-at-ndi-fs-02','crs-ecasti-at-ndi-fs-03'," +
        "'crs-ecasti-at-ndi-ss-01','crs-ecasti-at-ndi-ss-02','crs-ecasti-at-ndi-ss-03'," +
        "'crs-ecasti-at-ndii-fs-01','crs-ecasti-at-ndii-fs-02','crs-ecasti-at-ndii-fs-03'," +
        "'crs-ecasti-at-ndii-ss-01','crs-ecasti-at-ndii-ss-02','crs-ecasti-at-ndii-ss-03'].sort());",
      "assert.ok(state.courses.every((course) => course.isPublished === true));",
      'await db.closePersistentStore();',
    ].join('\n')],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_ENV: 'test',
        EDOCASTI_DATABASE_ADAPTER: 'sqlite',
        EDOCASTI_DATA_FILE: compatibilityPath,
        EDOCASTI_READ_ONLY_DATA: 'false',
        EDOCASTI_USE_POSTGRES_STATE: 'false',
        DATABASE_URL: '',
      },
    }
  );

  assert.equal(
    compatibilityStart.status,
    0,
    compatibilityStart.stderr + compatibilityStart.stdout
  );

  const verifyCompatibility = new SqliteStateStore(compatibilityPath);

  try {
    const unchangedCompatibility = verifyCompatibility.read();

    assert.equal(unchangedCompatibility.revision, 1);
    assert.deepEqual(unchangedCompatibility.state, approvedLegacyState);
  } finally {
    verifyCompatibility.close();
  }

  process.stdout.write(
    'Approved ECASTI legacy defaults loaded in memory; SQLite state remained unchanged at revision 1.\n'
  );
  // Negative tests: an approved ID must not bypass reconciliation
  // when its historical academic relationship is incorrect.
  const negativeIdentityCases = [
    {
      name: 'programme-department-mismatch',
      mutate: (state: any) => {
        state.programmes[0].departmentId = 'dept-unexpected';
      },
    },
    {
      name: 'course-department-mismatch',
      mutate: (state: any) => {
        state.courses[0].departmentId = 'dept-unexpected';
      },
    },
  ];

  for (const testCase of negativeIdentityCases) {
    const negativePath = path.join(
      tempDir,
      testCase.name,
      'application.sqlite'
    );
    const negativeState = structuredClone(approvedLegacyState);
    testCase.mutate(negativeState);

    const negativeStore = new SqliteStateStore(negativePath);
    negativeStore.initialize(negativeState);
    negativeStore.close();

    const negativeStart = spawnSync(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '-e', [
        "import { db } from './server/db.ts';",
        'await db.initializePersistentStore();',
        'await db.closePersistentStore();',
      ].join('\n')],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: {
          ...process.env,
          NODE_ENV: 'test',
          EDOCASTI_DATABASE_ADAPTER: 'sqlite',
          EDOCASTI_DATA_FILE: negativePath,
          EDOCASTI_READ_ONLY_DATA: 'false',
          EDOCASTI_USE_POSTGRES_STATE: 'false',
          DATABASE_URL: '',
        },
      }
    );

    assert.notEqual(
      negativeStart.status,
      0,
      `${testCase.name}: invalid relationship unexpectedly started.`
    );

    assert.match(
      negativeStart.stderr + negativeStart.stdout,
      /SQLite application state requires reconciliation/,
      `${testCase.name}: startup failed for an unexpected reason.`
    );

    const verifyNegativeStore = new SqliteStateStore(negativePath);

    try {
      const unchanged = verifyNegativeStore.read();
      assert.equal(unchanged.revision, 1);
      assert.deepEqual(unchanged.state, negativeState);
    } finally {
      verifyNegativeStore.close();
    }

    process.stdout.write(
      `Negative identity test passed: ${testCase.name}; durable state unchanged.\n`
    );
  }

  // Legacy SQLite state requiring reconciliation must not be silently rewritten.
  const legacyPath = path.join(tempDir, 'legacy', 'application.sqlite');
  const legacyState = {
    settings: { currentSession: '2025/2026' },
    schools: [],
    departments: [{ id: 'legacy-dept', name: 'Legacy Department' }],
    programmes: [{
      id: 'legacy-programme',
      departmentId: 'legacy-dept',
      qualification: 'ND',
    }],
    courses: [{
      id: 'legacy-course',
      programmeId: 'legacy-programme',
      departmentId: 'legacy-dept',
    }],
    students: [],
    invoices: [],
    registrations: [],
  };

  const legacyStore = new SqliteStateStore(legacyPath);
  legacyStore.initialize(legacyState);
  legacyStore.close();

  const guardedStart = spawnSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e', [
      "import { db } from './server/db.ts';",
      'let rejected = false;',
      'try {',
      '  await db.initializePersistentStore();',
      '} catch (error) {',
      "  if (!String(error).includes('SQLite application state requires reconciliation')) throw error;",
      '  rejected = true;',
      '}',
      "if (!rejected) throw new Error('Legacy SQLite state unexpectedly started.');",
    ].join('\n')],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_ENV: 'test',
        EDOCASTI_DATABASE_ADAPTER: 'sqlite',
        EDOCASTI_DATA_FILE: legacyPath,
        EDOCASTI_READ_ONLY_DATA: 'false',
        EDOCASTI_USE_POSTGRES_STATE: 'false',
        DATABASE_URL: '',
      },
    }
  );

  assert.equal(
    guardedStart.status,
    0,
    guardedStart.stderr + guardedStart.stdout
  );

  const verifyLegacyStore = new SqliteStateStore(legacyPath);
  const unchangedLegacy = verifyLegacyStore.read();
  assert.equal(unchangedLegacy.revision, 1);
  assert.deepEqual(unchangedLegacy.state, legacyState);
  verifyLegacyStore.close();

  process.stdout.write(
    'Legacy SQLite startup refusal and unchanged-state regression test passed.\n'
  );
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}

process.stdout.write('SQLite state-store initialization, durable write, revision conflict and restart tests passed.\n');
