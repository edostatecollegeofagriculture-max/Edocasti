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
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}

process.stdout.write('SQLite state-store initialization, durable write, revision conflict and restart tests passed.\n');
