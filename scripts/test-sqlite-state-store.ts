import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}

process.stdout.write('SQLite state-store initialization, durable write, revision conflict and restart tests passed.\n');
