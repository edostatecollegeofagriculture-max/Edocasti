import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import pg from 'pg';

const { Pool } = pg;

const SOURCE = 'edocasti_recovery_source';
const RESTORE = 'edocasti_recovery_restore';
const HOSTS = ['127.0.0.1', 'localhost', '::1'];

function required(name: string): string {
  const value = (process.env[name] || '').trim();
  assert.ok(value, `${name} is required.`);
  return value;
}

function validateUrl(value: string, expectedDatabase: string): URL {
  const parsed = new URL(value);
  assert.ok(HOSTS.includes(parsed.hostname), 'Only local PostgreSQL is permitted.');
  assert.equal(parsed.port, '5433', 'Only PostgreSQL 18 port 5433 is permitted.');
  assert.equal(
    decodeURIComponent(parsed.pathname.replace(/^\//, '')),
    expectedDatabase,
    `Database must be exactly ${expectedDatabase}.`
  );
  return parsed;
}

const sourceUrl = required('B9_SOURCE_DATABASE_URL');
const restoreUrl = required('B9_RESTORE_DATABASE_URL');

validateUrl(sourceUrl, SOURCE);
validateUrl(restoreUrl, RESTORE);

const pgBin = required('B9_PG_BIN');
const pgDump = path.join(pgBin, 'pg_dump.exe');
const pgRestore = path.join(pgBin, 'pg_restore.exe');

assert.ok(fs.existsSync(pgDump), 'PostgreSQL 18 pg_dump.exe is missing.');
assert.ok(fs.existsSync(pgRestore), 'PostgreSQL 18 pg_restore.exe is missing.');

const evidenceDir = required('B9_EVIDENCE_DIR');
fs.mkdirSync(evidenceDir, { recursive: true });

const backupFile = path.join(evidenceDir, 'edocasti-recovery-source.dump');
assert.ok(!fs.existsSync(backupFile), 'Backup file already exists; refusing to overwrite.');

const sourcePool = new Pool({
  connectionString: sourceUrl,
  max: 3,
  ssl: false,
});

const restorePool = new Pool({
  connectionString: restoreUrl,
  max: 2,
  ssl: false,
});

function runUtility(executable: string, args: string[], env: NodeJS.ProcessEnv) {
  const result = spawnSync(executable, args, {
    encoding: 'utf8',
    env,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });

  if (result.status !== 0) {
    throw new Error(
      `${path.basename(executable)} failed (exit ${result.status}).\n${result.stderr || result.stdout}`
    );
  }
  return result;
}

async function main() {
  const sourceIdentity = await sourcePool.query(
    `SELECT current_database() AS name,
            current_setting('port') AS port,
            current_setting('server_version_num') AS version`
  );

  assert.equal(sourceIdentity.rows[0].name, SOURCE);
  assert.equal(sourceIdentity.rows[0].port, '5433');
  assert.ok(String(sourceIdentity.rows[0].version).startsWith('18'));

  const restoreIdentity = await restorePool.query(
    `SELECT current_database() AS name,
            current_setting('port') AS port,
            current_setting('server_version_num') AS version`
  );

  assert.equal(restoreIdentity.rows[0].name, RESTORE);
  assert.equal(restoreIdentity.rows[0].port, '5433');
  assert.ok(String(restoreIdentity.rows[0].version).startsWith('18'));

  const targetRelations = await restorePool.query(`
    SELECT count(*)::int AS count
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r','p','v','m','S','f')
  `);
  assert.equal(targetRelations.rows[0].count, 0, 'Restore database is not empty.');

  const sourceRelations = await sourcePool.query(`
    SELECT count(*)::int AS count
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r','p','v','m','S','f')
  `);
  assert.equal(sourceRelations.rows[0].count, 0, 'Source database is not empty.');

  console.log('[PASS] Both database identities verified; both public schemas are empty.');

  // Install an explicit local-only pool override before importing application modules.
  const { setPgPoolOverrideForTesting } = await import('../server/neon.ts');
  setPgPoolOverrideForTesting(sourcePool);

  process.env.NODE_ENV = 'test';
  process.env.EDOCASTI_USE_POSTGRES_STATE = 'true';
  process.env.EDOCASTI_EXPECTED_DATABASE_NAME = SOURCE;
  process.env.EDOCASTI_MIGRATIONS_DRY_RUN = 'false';

  const { runPendingMigrations } = await import('../server/services/migrations.ts');
  await runPendingMigrations();

  const ledger = await sourcePool.query(
    'SELECT name, checksum, backfilled FROM schema_migrations ORDER BY name'
  );
  assert.equal(ledger.rowCount, 7);
  assert.ok(ledger.rows.every((row) => row.backfilled === false));
  console.log('[PASS] Seven allowlisted migrations applied to the disposable source database.');

  const fixture = {
    settings: { b9RecoveryFixture: true },
    schools: [],
    departments: [],
    programmes: [],
    courses: [],
    students: [],
    invoices: [],
    registrations: [],
    auditLogs: [],
    b9Marker: 'EDOCASTI-B9-SYNTHETIC-RECOVERY-CHECK',
  };

  await sourcePool.query(
    `INSERT INTO ecasti_application_state (singleton_id, state)
     VALUES (1, $1::jsonb)`,
    [JSON.stringify(fixture)]
  );

  const { db } = await import('../server/db.ts');
  await db.initializePersistentStore();

  assert.equal(db.getState().b9Marker, fixture.b9Marker);
  db.getState().b9WriteMarker = 'B9-DURABLE-WRITE-VERIFIED';
  db.saveState();
  await db.flushPendingWrites();

  const sourceState = await sourcePool.query(
    `SELECT state, revision FROM ecasti_application_state WHERE singleton_id = 1`
  );

  assert.equal(Number(sourceState.rows[0].revision), 2);
  assert.equal(sourceState.rows[0].state.b9WriteMarker, 'B9-DURABLE-WRITE-VERIFIED');
  console.log('[PASS] Synthetic application state committed at revision 2.');

  // Close application/test pools before taking the backup.
  await sourcePool.end();
  await restorePool.end();

  function utilityEnvironment(connectionString: string): NodeJS.ProcessEnv {
    const parsed = new URL(connectionString);
    assert.ok(parsed.password, 'Database URL must contain a password for utility authentication.');

    return {
      ...process.env,
      PGHOST: '127.0.0.1',
      PGPORT: '5433',
      PGSSLMODE: 'disable',
      PGPASSWORD: decodeURIComponent(parsed.password),
    };
  }

  runUtility(pgDump, [
    '--format=custom',
    '--no-owner',
    '--no-acl',
    '--host=127.0.0.1',
    '--port=5433',
    '--username=' + decodeURIComponent(new URL(sourceUrl).username),
    '--dbname=' + SOURCE,
    '--file=' + backupFile,
    '--verbose',
  ], utilityEnvironment(sourceUrl));

  assert.ok(fs.existsSync(backupFile), 'pg_dump did not create the backup.');
  assert.ok(fs.statSync(backupFile).size > 0, 'Backup file is empty.');

  const backupHash = crypto
    .createHash('sha256')
    .update(fs.readFileSync(backupFile))
    .digest('hex');

  console.log(`[PASS] Custom-format backup created. SHA256=${backupHash}`);

  // Reconfirm target is empty immediately before restore.
  // Recheck the restore target immediately before restoration.
  const restorePreflightPool = new Pool({
    connectionString: restoreUrl,
    max: 1,
    ssl: false,
  });

  try {
    const identity = await restorePreflightPool.query(
      `SELECT current_database() AS name, current_setting('port') AS port`
    );
    assert.equal(identity.rows[0].name, RESTORE);
    assert.equal(identity.rows[0].port, '5433');

    const relations = await restorePreflightPool.query(`
      SELECT count(*)::int AS count
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relkind IN ('r','p','v','m','S','f')
    `);
    assert.equal(relations.rows[0].count, 0, 'Restore target is no longer empty.');
  } finally {
    await restorePreflightPool.end();
  }

  console.log('[PASS] Restore target rechecked as empty immediately before restore.');
  const restoreArgs = [
    '--exit-on-error',
    '--no-owner',
    '--no-acl',
    '--host=127.0.0.1',
    '--port=5433',
    '--username=' + decodeURIComponent(new URL(restoreUrl).username),
    '--dbname=' + RESTORE,
    backupFile,
  ];

  runUtility(pgRestore, restoreArgs, utilityEnvironment(restoreUrl));
  console.log('[PASS] Backup restored into the separate recovery database.');

  const verifyPool = new Pool({
    connectionString: restoreUrl,
    max: 2,
    ssl: false,
  });

  try {
    const restoredLedger = await verifyPool.query(
      'SELECT name, checksum, backfilled FROM schema_migrations ORDER BY name'
    );
    assert.equal(restoredLedger.rowCount, 7);
    assert.deepEqual(restoredLedger.rows, ledger.rows);

    const restoredState = await verifyPool.query(
      `SELECT state, revision FROM ecasti_application_state WHERE singleton_id = 1`
    );

    assert.equal(restoredState.rowCount, 1);
    assert.equal(Number(restoredState.rows[0].revision), 2);
    assert.equal(
      restoredState.rows[0].state.b9Marker,
      'EDOCASTI-B9-SYNTHETIC-RECOVERY-CHECK'
    );
    assert.equal(
      restoredState.rows[0].state.b9WriteMarker,
      'B9-DURABLE-WRITE-VERIFIED'
    );

    console.log('[PASS] Restored migration ledger, checksums, state marker and revision verified.');
  } finally {
    await verifyPool.end();
  }

  // A fresh process imports the actual application DB module and reads the restored state.
  const childCode = `
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: process.env.B9_RESTORE_DATABASE_URL, ssl: false });
    try {
      const { setPgPoolOverrideForTesting } = await import('./server/neon.ts');
      setPgPoolOverrideForTesting(pool);
      process.env.NODE_ENV = 'test';
      process.env.EDOCASTI_USE_POSTGRES_STATE = 'true';
      process.env.EDOCASTI_EXPECTED_DATABASE_NAME = 'edocasti_recovery_restore';
      const { db } = await import('./server/db.ts');
      await db.initializePersistentStore();
      if (db.getState().b9WriteMarker !== 'B9-DURABLE-WRITE-VERIFIED') {
        throw new Error('Application process did not read restored state.');
      }
      console.log('B9_APPLICATION_RESTORE_READ_OK');
    } finally {
      await pool.end();
    }
  `;

  const child = spawnSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e', childCode],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      windowsHide: true,
      env: {
        ...process.env,
        B9_RESTORE_DATABASE_URL: restoreUrl,
      },
      maxBuffer: 8 * 1024 * 1024,
    }
  );

  if (child.status !== 0 || !child.stdout.includes('B9_APPLICATION_RESTORE_READ_OK')) {
    throw new Error(`Application restore read-back failed.\n${child.stdout}\n${child.stderr}`);
  }

  console.log('[PASS] Independent application process loaded the restored durable state.');

  const manifest = {
    test: 'EDOCASTI B9 isolated PostgreSQL backup and restore',
    sourceDatabase: SOURCE,
    restoreDatabase: RESTORE,
    postgresPort: 5433,
    backupFile: path.basename(backupFile),
    backupBytes: fs.statSync(backupFile).size,
    backupSha256: backupHash,
    migrationCount: 7,
    restoredRevision: 2,
    syntheticMarker: 'B9-DURABLE-WRITE-VERIFIED',
    applicationReadBack: true,
    generatedAt: new Date().toISOString(),
  };

  const manifestFile = path.join(evidenceDir, 'b9-recovery-manifest.json');
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n', {
    flag: 'wx',
  });

  console.log(`[PASS] Evidence manifest written: ${manifestFile}`);
  console.log('RESULT: EDOCASTI B9 BACKUP AND RESTORE TEST PASSED.');
}

main().catch(async (error) => {
  console.error('RESULT: EDOCASTI B9 BACKUP AND RESTORE TEST FAILED.');
  console.error(error);
  try { await sourcePool.end(); } catch {}
  try { await restorePool.end(); } catch {}
  process.exitCode = 1;
});
