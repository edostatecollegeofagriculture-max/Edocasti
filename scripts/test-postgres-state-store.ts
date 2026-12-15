import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import pg from 'pg';

const { Pool } = pg;
const DATABASE_NAME = 'edocasti_test';
const databaseUrl = (process.env.DATABASE_URL || '').trim();

function assertDisposableDatabaseUrl(value: string): URL {
  assert.ok(value, 'DATABASE_URL is required for the isolated PostgreSQL integration test.');

  const parsed = new URL(value);
  assert.ok(
    ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname),
    'Refusing to run against a non-local PostgreSQL host.'
  );
  assert.equal(
    decodeURIComponent(parsed.pathname.replace(/^\//, '')),
    DATABASE_NAME,
    `Refusing to run unless the database is exactly ${DATABASE_NAME}.`
  );

  return parsed;
}

const parsedDatabaseUrl = assertDisposableDatabaseUrl(databaseUrl);

process.env.NODE_ENV = 'test';
process.env.EDOCASTI_USE_POSTGRES_STATE = 'true';
process.env.EDOCASTI_EXPECTED_DATABASE_NAME = DATABASE_NAME;
process.env.EDOCASTI_TEST_ALLOW_INSECURE_LOCAL_PG = 'true';

const setupPool = new Pool({
  connectionString: databaseUrl,
  max: 2,
  connectionTimeoutMillis: 5000,
  ssl: false,
});

function runChild(code: string, extraEnv: Record<string, string> = {}) {
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e', code],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DATABASE_URL: databaseUrl,
        NODE_ENV: 'test',
        EDOCASTI_USE_POSTGRES_STATE: 'true',
        EDOCASTI_EXPECTED_DATABASE_NAME: DATABASE_NAME,
        EDOCASTI_TEST_ALLOW_INSECURE_LOCAL_PG: 'true',
        ...extraEnv,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    }
  );

  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => { stdout += chunk; });
  child.stderr.on('data', (chunk: string) => { stderr += chunk; });

  const closed = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, stdout, stderr }));
  });

  return { child, closed, getOutput: () => ({ stdout, stderr }) };
}

async function waitForOutput(
  childProcess: ReturnType<typeof runChild>,
  marker: string
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let settled = false;

    const check = () => {
      const output = childProcess.getOutput();
      if (output.stdout.includes(marker)) {
        settled = true;
        clearTimeout(timeout);
        resolve();
      }
    };

    const timeout = setTimeout(() => {
      if (!settled) {
        const output = childProcess.getOutput();
        reject(new Error(`Timed out waiting for ${marker}. stdout=${output.stdout} stderr=${output.stderr}`));
      }
    }, 15000);

    childProcess.child.stdout.on('data', check);
    childProcess.closed.then((result) => {
      if (!settled) {
        clearTimeout(timeout);
        reject(new Error(`Child exited before ${marker}. stdout=${result.stdout} stderr=${result.stderr}`));
      }
    }).catch(reject);

    check();
  });
}

async function waitForReady(
  childProcess: ReturnType<typeof runChild>
): Promise<void> {
  await waitForOutput(childProcess, 'READY');
}

async function main(): Promise<void> {
  const identity = await setupPool.query('SELECT current_database() AS database_name');
  assert.equal(identity.rows[0]?.database_name, DATABASE_NAME);
  assert.equal(parsedDatabaseUrl.pathname, `/${DATABASE_NAME}`);

  const existingTable = await setupPool.query(
    "SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'ecasti_application_state'"
  );
  assert.equal(
    existingTable.rowCount,
    0,
    'The integration database must be fresh; refusing to overwrite an existing state table.'
  );

  // Exercise the real migration runner against this fresh disposable database.
  // It must apply each allowlisted migration and record it in the same transaction.
  const { runPendingMigrations } = await import('../server/services/migrations.ts');
  await runPendingMigrations();

  const firstLedger = await setupPool.query(
    'SELECT name, checksum, backfilled FROM schema_migrations ORDER BY name'
  );
  assert.equal(firstLedger.rowCount, 7, 'All seven allowlisted migrations must be tracked.');
  assert.ok(firstLedger.rows.every((row) => row.backfilled === false));

  // A second run must be a no-op and must not change the migration ledger.
  await runPendingMigrations();
  const secondLedger = await setupPool.query(
    'SELECT name, checksum, backfilled FROM schema_migrations ORDER BY name'
  );
  assert.deepEqual(secondLedger.rows, firstLedger.rows);
  console.log('[PASS] Real migration runner applies all allowlisted migrations atomically and reruns cleanly.');

  // Verify the PostgreSQL advisory lock across two independent Node processes.
  // Process A holds the session lock while process B attempts to acquire it.
  const lockProcessA = runChild(`
    import { getPgClient } from './server/neon.ts';
    import { withMigrationAdvisoryLock } from './server/services/migrations.ts';
    const client = await getPgClient();
    if (!client) throw new Error('Process A could not obtain its PostgreSQL client.');
    await withMigrationAdvisoryLock(client, async () => {
      console.log('LOCK_A_ACQUIRED');
      await new Promise((resolve) => process.stdin.once('data', resolve));
    });
    console.log('LOCK_A_DONE');
    process.exit(0);
  `);

  await waitForOutput(lockProcessA, 'LOCK_A_ACQUIRED');

  const lockProcessB = runChild(`
    import { getPgClient } from './server/neon.ts';
    import { withMigrationAdvisoryLock } from './server/services/migrations.ts';
    console.log('LOCK_B_ATTEMPTING');
    const client = await getPgClient();
    if (!client) throw new Error('Process B could not obtain its PostgreSQL client.');
    await withMigrationAdvisoryLock(client, async () => {
      console.log('LOCK_B_ACQUIRED');
    });
    console.log('LOCK_B_DONE');
    process.exit(0);
  `);

  await waitForOutput(lockProcessB, 'LOCK_B_ATTEMPTING');
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.doesNotMatch(
    lockProcessB.getOutput().stdout,
    /LOCK_B_ACQUIRED/,
    'Second process must remain blocked while first process owns the advisory lock.'
  );

  lockProcessA.child.stdin.write('release');
  const [lockResultA, lockResultB] = await Promise.all([
    lockProcessA.closed,
    lockProcessB.closed,
  ]);
  assert.equal(lockResultA.code, 0, lockResultA.stderr || lockResultA.stdout);
  assert.equal(lockResultB.code, 0, lockResultB.stderr || lockResultB.stdout);
  assert.match(lockResultA.stdout, /LOCK_A_DONE/);
  assert.match(lockResultB.stdout, /LOCK_B_ACQUIRED/);
  assert.match(lockResultB.stdout, /LOCK_B_DONE/);
  console.log('[PASS] Two independent PostgreSQL-backed processes serialize on the migration advisory lock.');

  const fixture = {
    settings: { integrationFixture: true },
    schools: [],
    departments: [],
    programmes: [],
    courses: [],
    students: [],
    invoices: [],
    registrations: [],
    auditLogs: [],
  };

  await setupPool.query(
    'INSERT INTO ecasti_application_state (singleton_id, state) VALUES (1, $1::jsonb)',
    [JSON.stringify(fixture)]
  );

  const { db } = await import('../server/db.ts');
  await db.initializePersistentStore();
  assert.equal(db.getState().settings.integrationFixture, true);

  // A successful write must be acknowledged only after the durable update completes.
  db.getState().integrationMarker = 'restart-persistence-ok';
  db.saveState();
  await db.flushPendingWrites();

  let stored = await setupPool.query(
    'SELECT state, revision FROM ecasti_application_state WHERE singleton_id = 1'
  );
  assert.equal(Number(stored.rows[0]?.revision), 2);
  assert.equal(stored.rows[0]?.state?.integrationMarker, 'restart-persistence-ok');
  console.log('[PASS] Durable state update and revision increment.');

  // A new Node process must load the value committed by the previous process.
  const restartCode = `
    import { db } from './server/db.ts';
    await db.initializePersistentStore();
    if (db.getState().integrationMarker !== 'restart-persistence-ok') {
      throw new Error('Restart did not load the previously committed state.');
    }
    console.log('RESTART_PERSISTENCE_OK');
    process.exit(0);
  `;
  const restart = runChild(restartCode);
  const restartResult = await restart.closed;
  assert.equal(restartResult.code, 0, restartResult.stderr || restartResult.stdout);
  assert.match(restartResult.stdout, /RESTART_PERSISTENCE_OK/);
  console.log('[PASS] State survives a separate application-process restart.');

  // Two independent processes load the same revision before either is allowed to write.
  const writerCode = `
    import { db } from './server/db.ts';
    await db.initializePersistentStore();
    console.log('READY');
    await new Promise((resolve) => process.stdin.once('data', resolve));
    db.getState().integrationMarker = process.env.TEST_MARKER;
    db.saveState();
    try {
      await db.flushPendingWrites();
      console.log('WRITE_OK');
      process.exit(0);
    } catch (error) {
      console.error('WRITE_CONFLICT: ' + (error instanceof Error ? error.message : String(error)));
      if (db.isPersistentStoreReady()) {
        throw new Error('Store incorrectly remains ready after a durable write conflict.');
      }
      try {
        db.getState();
        throw new Error('Uncommitted state remained readable after a durable write conflict.');
      } catch (readError) {
        if (!(readError instanceof Error) || !readError.message.includes('Durable application state is unavailable')) {
          throw readError;
        }
        console.log('STATE_READ_BLOCKED');
      }
      try {
        db.saveState();
        throw new Error('A new state write was accepted after a durable write conflict.');
      } catch (writeError) {
        if (!(writeError instanceof Error) || !writeError.message.includes('not initialized')) {
          throw writeError;
        }
        console.log('STATE_WRITE_BLOCKED');
      }
      process.exit(2);
    }
  `;

  const writerA = runChild(writerCode, { TEST_MARKER: 'writer-a' });
  const writerB = runChild(writerCode, { TEST_MARKER: 'writer-b' });

  await Promise.all([waitForReady(writerA), waitForReady(writerB)]);
  writerA.child.stdin.write('GO\n');
  writerB.child.stdin.write('GO\n');

  const [resultA, resultB] = await Promise.all([writerA.closed, writerB.closed]);
  const outcomes = [resultA, resultB];
  const successes = outcomes.filter((result) => result.code === 0 && result.stdout.includes('WRITE_OK'));
  const conflicts = outcomes.filter((result) => result.code === 2 && result.stderr.includes('WRITE_CONFLICT'));

  assert.equal(successes.length, 1, 'Exactly one concurrent writer must commit.');
  assert.equal(conflicts.length, 1, 'The stale concurrent writer must be rejected by revision conflict.');
  const losingWriter = conflicts[0];
  assert.match(losingWriter.stdout, /STATE_READ_BLOCKED/, 'The losing process must refuse state reads.');
  assert.match(losingWriter.stdout, /STATE_WRITE_BLOCKED/, 'The losing process must refuse further writes.');
  assert.match(losingWriter.stderr, /WRITE_CONFLICT/, 'The losing process must report the durable conflict.');
  console.log('[PASS] Losing process fails closed: state reads and subsequent writes are blocked after conflict.');

  stored = await setupPool.query(
    'SELECT state, revision FROM ecasti_application_state WHERE singleton_id = 1'
  );
  assert.equal(Number(stored.rows[0]?.revision), 3);
  assert.ok(
    ['writer-a', 'writer-b'].includes(stored.rows[0]?.state?.integrationMarker),
    'The durable state must contain exactly one winning writer marker.'
  );
  console.log('[PASS] Concurrent independent writers: one commit and one revision conflict.');

  // Confirm the winning concurrent value is also visible after another process restart.
  const finalRestart = runChild(restartCode.replace(
    'restart-persistence-ok',
    String(stored.rows[0].state.integrationMarker)
  ));
  const finalRestartResult = await finalRestart.closed;
  assert.equal(finalRestartResult.code, 0, finalRestartResult.stderr || finalRestartResult.stdout);
  assert.match(finalRestartResult.stdout, /RESTART_PERSISTENCE_OK/);
  console.log('[PASS] Winning concurrent state survives another process restart.');

  // An empty durable-state table must never be silently seeded by application startup.
  await setupPool.query('DELETE FROM ecasti_application_state WHERE singleton_id = 1');
  const emptyCode = `
    import { db } from './server/db.ts';
    try {
      await db.initializePersistentStore();
      throw new Error('Application unexpectedly initialized an empty durable-state table.');
    } catch (error) {
      if (!String(error instanceof Error ? error.message : error).includes('table is empty')) {
        throw error;
      }
      console.log('EMPTY_STATE_REFUSED');
      process.exit(0);
    }
  `;
  const empty = runChild(emptyCode);
  const emptyResult = await empty.closed;
  assert.equal(emptyResult.code, 0, emptyResult.stderr || emptyResult.stdout);
  assert.match(emptyResult.stdout, /EMPTY_STATE_REFUSED/);

  const remaining = await setupPool.query(
    'SELECT COUNT(*)::int AS count FROM ecasti_application_state'
  );
  assert.equal(remaining.rows[0]?.count, 0);
  console.log('[PASS] Empty durable-state table refuses generated seed initialisation.');

  console.log('RESULT: isolated PostgreSQL state-store integration tests passed.');
}

main()
  .then(async () => {
    await setupPool.end();
    process.exit(0);
  })
  .catch(async (error) => {
    console.error('RESULT: isolated PostgreSQL state-store integration tests failed.');
    console.error(error);
    await setupPool.end().catch(() => {});
    process.exit(1);
  });
