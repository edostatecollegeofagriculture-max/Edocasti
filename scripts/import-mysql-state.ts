import crypto from 'node:crypto';
import fs from 'node:fs';
import { MysqlStateStore } from '../server/persistence/mysqlStateStore';

if (process.env.EDOCASTI_ALLOW_INITIAL_STATE_IMPORT !== 'true') {
  throw new Error('Initial MySQL import is disabled. Set EDOCASTI_ALLOW_INITIAL_STATE_IMPORT=true only for an approved one-time import.');
}
if (process.env.EDOCASTI_MYSQL_BACKUP_VERIFIED !== 'true') {
  throw new Error('Import refused: confirm a verified target MySQL backup with EDOCASTI_MYSQL_BACKUP_VERIFIED=true.');
}

const databaseUrl = (process.env.DATABASE_URL || '').trim();
const expectedDatabaseName = (process.env.EDOCASTI_EXPECTED_DATABASE_NAME || '').trim();
const expectedDatabaseHost = (process.env.EDOCASTI_EXPECTED_DATABASE_HOST || '').trim();
const importFile = (process.env.EDOCASTI_STATE_IMPORT_FILE || '').trim();
const expectedHash = (process.env.EDOCASTI_STATE_IMPORT_SHA256 || '').trim().toLowerCase();
const mysqlSsl = process.env.MYSQL_SSL === 'true';

if (!databaseUrl || !expectedDatabaseName || !expectedDatabaseHost || !importFile) {
  throw new Error('DATABASE_URL, EDOCASTI_EXPECTED_DATABASE_NAME, EDOCASTI_EXPECTED_DATABASE_HOST and EDOCASTI_STATE_IMPORT_FILE are required.');
}
if (!/^[a-f0-9]{64}$/.test(expectedHash)) {
  throw new Error('EDOCASTI_STATE_IMPORT_SHA256 must contain the 64-character SHA-256 printed by the export tool.');
}
if (!fs.existsSync(importFile) || !fs.statSync(importFile).isFile()) {
  throw new Error('The approved state import file does not exist.');
}

const targetUrl = new URL(databaseUrl);
if (!['mysql:', 'mysql2:'].includes(targetUrl.protocol)) {
  throw new Error('State import accepts only a MySQL target URL.');
}
if (!['localhost', '127.0.0.1', '::1'].includes(targetUrl.hostname) && !mysqlSsl) {
  throw new Error('Remote MySQL state imports require MYSQL_SSL=true.');
}

const bytes = fs.readFileSync(importFile);
if (bytes.byteLength > 64 * 1024 * 1024) {
  throw new Error('State import exceeds the 64 MiB controlled-import limit.');
}
const actualHash = crypto.createHash('sha256').update(bytes).digest('hex');
const expectedBytes = Buffer.from(expectedHash, 'hex');
const actualBytes = Buffer.from(actualHash, 'hex');
if (expectedBytes.length !== actualBytes.length || !crypto.timingSafeEqual(expectedBytes, actualBytes)) {
  throw new Error('State import checksum mismatch. No database write was attempted.');
}

let state: Record<string, any>;
try {
  state = JSON.parse(bytes.toString('utf8'));
} catch {
  throw new Error('State import file is not valid JSON.');
}
if (
  !state ||
  typeof state !== 'object' ||
  Array.isArray(state) ||
  !Array.isArray(state.users) ||
  !Array.isArray(state.students) ||
  !state.settings ||
  typeof state.settings !== 'object' ||
  Array.isArray(state.settings)
) {
  throw new Error('State import does not satisfy the minimum EDOCASTI application-state structure.');
}

const store = new MysqlStateStore(databaseUrl, expectedDatabaseName, expectedDatabaseHost, mysqlSsl);
try {
  const revision = await store.importInitialState(state);
  const verified = await store.initialize();
  if (revision !== 1 || verified.revision !== 1) {
    throw new Error('Imported MySQL state could not be read back at the expected initial revision.');
  }
  process.stdout.write(
    [
      'EDOCASTI initial MySQL state import completed and read-back verified.',
      `Target database: ${expectedDatabaseName}`,
      `Imported bytes: ${bytes.byteLength}`,
      `Verified revision: ${verified.revision}`,
      `Verified SHA-256: ${actualHash}`,
      'The import is insert-only. Existing state rows are never overwritten.',
    ].join('\n') + '\n'
  );
} finally {
  await store.close();
}
