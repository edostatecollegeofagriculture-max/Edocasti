import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

if (process.env.EDOCASTI_ALLOW_STATE_EXPORT !== 'true') {
  throw new Error('State export is disabled. Set EDOCASTI_ALLOW_STATE_EXPORT=true only for an approved export operation.');
}

const sourceFile = path.resolve(process.env.EDOCASTI_SOURCE_SQLITE_FILE || '');
const outputFile = path.resolve(process.env.EDOCASTI_STATE_EXPORT_FILE || '');
if (!process.env.EDOCASTI_SOURCE_SQLITE_FILE || !process.env.EDOCASTI_STATE_EXPORT_FILE) {
  throw new Error('EDOCASTI_SOURCE_SQLITE_FILE and EDOCASTI_STATE_EXPORT_FILE are required.');
}
if (sourceFile === outputFile) {
  throw new Error('Source SQLite database and export file must be different paths.');
}
if (!fs.existsSync(sourceFile) || !fs.statSync(sourceFile).isFile()) {
  throw new Error('The specified source SQLite database file does not exist.');
}
if (fs.existsSync(outputFile)) {
  throw new Error('Export destination already exists. Refusing to overwrite an existing file.');
}

const source = new DatabaseSync(sourceFile, { readOnly: true });
try {
  const row = source.prepare(
    'SELECT state, revision FROM ecasti_application_state WHERE singleton_id = 1'
  ).get() as { state?: string; revision?: number } | undefined;
  if (!row) {
    throw new Error('Source SQLite database does not contain an initialized application-state row.');
  }

  const revision = Number(row.revision);
  if (!Number.isSafeInteger(revision) || revision < 1) {
    throw new Error('Source SQLite state revision is invalid.');
  }

  let state: Record<string, any>;
  try {
    state = JSON.parse(String(row.state || ''));
  } catch {
    throw new Error('Source SQLite application state is not valid JSON.');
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
    throw new Error('Source state does not satisfy the minimum EDOCASTI application-state structure.');
  }

  const serialized = JSON.stringify(state, null, 2);
  const bytes = Buffer.byteLength(serialized, 'utf8');
  if (bytes > 64 * 1024 * 1024) {
    throw new Error('State export exceeds the 64 MiB controlled-import limit.');
  }

  fs.mkdirSync(path.dirname(outputFile), { recursive: true });
  fs.writeFileSync(outputFile, serialized, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  const sha256 = crypto.createHash('sha256').update(serialized, 'utf8').digest('hex');

  process.stdout.write(
    [
      'EDOCASTI SQLite state export created.',
      `Source revision: ${revision}`,
      `Export bytes: ${bytes}`,
      `Export SHA-256: ${sha256}`,
      'The export contains sensitive application data. Keep it encrypted and do not commit or upload it to source control.',
    ].join('\n') + '\n'
  );
} finally {
  source.close();
}
