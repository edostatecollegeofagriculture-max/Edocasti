import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

type JsonRecord = Record<string, any>;

function argument(name: string): string {
  const index = process.argv.indexOf(name);
  if (index < 0 || !process.argv[index + 1]) {
    throw new Error(`Required argument missing: ${name}`);
  }
  return process.argv[index + 1];
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const sourcePath = path.resolve(argument('--source'));
const targetPath = path.resolve(argument('--target'));
const expectedHash = argument('--expected-source-sha256').toLowerCase();

if (!/^[a-f0-9]{64}$/.test(expectedHash)) {
  throw new Error('Expected source SHA-256 must be exactly 64 hexadecimal characters.');
}

if (sourcePath === targetPath) {
  throw new Error('Source and target paths must be different.');
}

if (!fs.existsSync(sourcePath) || !fs.statSync(sourcePath).isFile()) {
  throw new Error('Original JSON source file does not exist.');
}

const sourceBytes = fs.readFileSync(sourcePath);
if (sourceBytes.length > 64 * 1024 * 1024) {
  throw new Error('Source exceeds the 64 MiB recovery import limit.');
}

const actualHash = crypto.createHash('sha256').update(sourceBytes).digest('hex');

if (actualHash !== expectedHash) {
  throw new Error(
    `Source checksum mismatch. Expected ${expectedHash}; received ${actualHash}.`
  );
}

let state: unknown;
try {
  state = JSON.parse(sourceBytes.toString('utf8'));
} catch {
  throw new Error('Original JSON could not be parsed as UTF-8 JSON.');
}

if (!isRecord(state) || !isRecord(state.settings)) {
  throw new Error('Source must contain an application-state object and settings object.');
}

const requiredCollections = [
  'users',
  'departments',
  'programmes',
  'courses',
  'applications',
  'students',
  'registrations',
  'results',
  'payments',
  'auditLogs',
  'newsArticles',
];

for (const name of requiredCollections) {
  if (!Array.isArray(state[name])) {
    throw new Error(`Required source collection is missing or invalid: ${name}`);
  }
  if (!state[name].every(isRecord)) {
    throw new Error(`Source collection contains a non-object record: ${name}`);
  }
}

const targetDirectory = path.dirname(targetPath);
fs.mkdirSync(targetDirectory, { recursive: true });

for (const candidate of [
  targetPath,
  `${targetPath}-wal`,
  `${targetPath}-shm`,
]) {
  if (fs.existsSync(candidate)) {
    throw new Error(`Recovery target or SQLite sidecar already exists: ${candidate}`);
  }
}

// Exclusive creation prevents accidental replacement of an existing file.
const reservation = fs.openSync(targetPath, 'wx');
fs.closeSync(reservation);

let database: DatabaseSync | null = null;
let completed = false;

try {
  database = new DatabaseSync(targetPath);
  database.exec('PRAGMA journal_mode = DELETE;');
  database.exec('PRAGMA synchronous = FULL;');
  database.exec('PRAGMA busy_timeout = 5000;');
  database.exec('PRAGMA foreign_keys = ON;');

  database.exec(`
    CREATE TABLE ecasti_application_state (
      singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
      state TEXT NOT NULL CHECK (json_valid(state)),
      revision INTEGER NOT NULL CHECK (revision >= 1),
      updated_at TEXT NOT NULL
    );
  `);

  const serialized = JSON.stringify(state);
  const timestamp = new Date().toISOString();

  database.exec('BEGIN IMMEDIATE;');
  try {
    const result = database.prepare(`
      INSERT INTO ecasti_application_state
        (singleton_id, state, revision, updated_at)
      VALUES (1, ?, 1, ?)
    `).run(serialized, timestamp);

    if (Number(result.changes) !== 1) {
      throw new Error('Expected exactly one application-state row to be inserted.');
    }

    database.exec('COMMIT;');
  } catch (error) {
    database.exec('ROLLBACK;');
    throw error;
  }

  const row = database.prepare(`
    SELECT state, revision
    FROM ecasti_application_state
    WHERE singleton_id = 1
  `).get() as { state: string; revision: number } | undefined;

  if (!row || Number(row.revision) !== 1) {
    throw new Error('Recovery target verification failed: state row or revision is invalid.');
  }

  const restored = JSON.parse(row.state);
  if (JSON.stringify(restored) !== serialized) {
    throw new Error('Recovery target verification failed: stored state differs from source state.');
  }

  const integrity = database.prepare('PRAGMA integrity_check').all() as Array<{ integrity_check: string }>;
  if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok') {
    throw new Error('SQLite integrity check failed.');
  }

  const counts: Record<string, number> = {};
  for (const name of requiredCollections) {
    counts[name] = state[name].length;
  }

  database.close();
  database = null;

  const targetHash = crypto.createHash('sha256')
    .update(fs.readFileSync(targetPath))
    .digest('hex');

  completed = true;

  console.log('\nEDOCASTI ORIGINAL-STATE SNAPSHOT IMPORT: PASS');
  console.log(`Source SHA-256 verified: ${actualHash}`);
  console.log(`Target: ${targetPath}`);
  console.log(`SQLite revision: ${row.revision}`);
  console.log(`SQLite integrity: ${integrity[0].integrity_check}`);
  console.log(`Original session: ${String(state.settings.currentSession ?? 'not set')}`);
  console.log(`Original semester: ${String(state.settings.currentSemester ?? 'not set')}`);
  console.log('\nImported collection counts:');
  for (const [name, count] of Object.entries(counts)) {
    console.log(`  ${name}: ${count}`);
  }
  console.log(`Target SQLite SHA-256: ${targetHash}`);
  console.log('\nNo seed records were merged. No source records were modified.');
  console.log('This is an exact snapshot import, not yet an application compatibility approval.');
} finally {
  if (database) {
    database.close();
  }

  if (!completed) {
    for (const candidate of [
      targetPath,
      `${targetPath}-wal`,
      `${targetPath}-shm`,
    ]) {
      try {
        if (fs.existsSync(candidate)) fs.unlinkSync(candidate);
      } catch {
        // Preserve the original failure; report cleanup manually if needed.
      }
    }
  }
}