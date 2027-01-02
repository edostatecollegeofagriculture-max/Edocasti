import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Read-only reconciliation of SQLite uploadedDocuments metadata against the
 * legacy local admissions upload directory. Reports counts only; never prints
 * stored names, original filenames, paths, or file contents.
 */
const databasePath = path.resolve(
  process.env.EDOCASTI_DATA_FILE || path.join(process.cwd(), 'data', 'edocasti.sqlite')
);
const uploadDirectory = path.resolve(
  process.env.EDOCASTI_ADMISSION_UPLOAD_DIR || path.join(process.cwd(), 'data', 'uploads', 'admissions')
);

type State = { uploadedDocuments?: unknown };
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function main(): void {
  if (!fs.existsSync(databasePath)) throw new Error('SQLite source file not found.');
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const rows = database.prepare(
      'SELECT state, revision FROM ecasti_application_state WHERE singleton_id = 1'
    ).all() as Array<{ state: string; revision: number }>;
    if (rows.length !== 1) throw new Error('Expected exactly one application-state row.');
    const state = JSON.parse(rows[0].state) as State;
    const docs = Array.isArray(state.uploadedDocuments) ? state.uploadedDocuments : [];
    const names = new Map<string, number>();
    let invalidStoredNameCount = 0;
    for (const raw of docs) {
      if (!isObject(raw) || typeof raw.storedName !== 'string' || !raw.storedName.trim()) {
        invalidStoredNameCount += 1;
        continue;
      }
      const storedName = raw.storedName.trim();
      const resolved = path.resolve(uploadDirectory, storedName);
      if (path.basename(storedName) !== storedName || path.dirname(resolved) !== uploadDirectory) {
        invalidStoredNameCount += 1;
        continue;
      }
      names.set(storedName, (names.get(storedName) || 0) + 1);
    }
    const duplicateStoredNameCount = [...names.values()].filter((count) => count > 1).length;
    const directoryExists = fs.existsSync(uploadDirectory) && fs.statSync(uploadDirectory).isDirectory();
    const localFiles = directoryExists
      ? fs.readdirSync(uploadDirectory, { withFileTypes: true }).filter((entry) => entry.isFile())
      : [];
    let matchingLocalFileCount = 0;
    let missingLocalFileCount = 0;
    for (const storedName of names.keys()) {
      const candidate = path.join(uploadDirectory, storedName);
      let isRegularFile = false;
      try {
        const stat = fs.lstatSync(candidate);
        isRegularFile = stat.isFile() && !stat.isSymbolicLink();
      } catch {
        isRegularFile = false;
      }
      if (isRegularFile) matchingLocalFileCount += 1;
      else missingLocalFileCount += 1;
    }
    const referencedNames = new Set(names.keys());
    const unreferencedLocalFileCount = localFiles.filter((entry) => !referencedNames.has(entry.name)).length;
    console.log(JSON.stringify({
      status: 'PASS',
      source: path.basename(databasePath),
      revision: Number(rows[0].revision),
      metadataRecords: docs.length,
      distinctStoredNameReferences: names.size,
      invalidStoredNameCount,
      duplicateStoredNameCount,
      uploadDirectoryExists: directoryExists,
      regularLocalFileCount: localFiles.length,
      matchingLocalFileCount,
      missingLocalFileCount,
      unreferencedLocalFileCount,
      privacy: 'Counts only; no filenames, paths, URLs, record values, or file contents emitted.',
      writesPerformed: false,
      neonConnectionOpened: false,
      cloudinaryConnectionOpened: false,
    }, null, 2));
  } finally {
    database.close();
  }
}

main();
