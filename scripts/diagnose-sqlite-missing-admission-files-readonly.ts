import fs from 'node:fs';
import type { Dirent } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Read-only follow-up for admission upload references that were missing from
 * data/uploads/admissions. It checks the wider local uploads tree and searches
 * application/student document metadata for matching stored names, record IDs,
 * and original filenames. It emits field paths and counts only.
 *
 * It never reads file contents, prints identifiers/names/paths/URLs, connects
 * to Neon or Cloudinary, or changes SQLite/files.
 */
const databasePath = path.resolve(
  process.env.EDOCASTI_DATA_FILE || path.join(process.cwd(), 'data', 'edocasti.sqlite')
);
const uploadsRoot = path.resolve(
  process.env.EDOCASTI_UPLOADS_DIR || path.join(process.cwd(), 'data', 'uploads')
);
const admissionsDirectory = path.join(uploadsRoot, 'admissions');

type UnknownRecord = Record<string, unknown>;
type UploadReference = {
  id: string | null;
  storedName: string;
  originalName: string | null;
};
function isObject(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function cleanString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
function safeStoredName(value: string): boolean {
  return path.basename(value) === value && value !== '.' && value !== '..' &&
    !value.includes('/') && !value.includes('\\');
}
function walkState(
  value: unknown,
  fieldPath: string,
  visit: (text: string, fieldPath: string) => void,
): void {
  if (typeof value === 'string') {
    visit(value, fieldPath);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => walkState(item, fieldPath + '[]', visit));
    return;
  }
  if (isObject(value)) {
    for (const [key, child] of Object.entries(value)) {
      walkState(child, fieldPath ? fieldPath + '.' + key : key, visit);
    }
  }
}
function countMatchesByField(
  references: Set<string>,
  state: unknown,
  excludedTopLevelCollection: string,
): { total: number; fields: Record<string, number> } {
  const fields: Record<string, number> = {};
  let total = 0;
  walkState(state, '', (text, fieldPath) => {
    if (fieldPath === excludedTopLevelCollection || fieldPath.startsWith(excludedTopLevelCollection + '.')) return;
    if (!references.has(text)) return;
    const field = fieldPath.replace(/\[\d+\]/g, '[]');
    fields[field] = (fields[field] || 0) + 1;
    total += 1;
  });
  return { total, fields };
}
function countUploadTreeMatches(targetNames: Set<string>): {
  rootExists: boolean;
  filesScanned: number;
  matchingFiles: number;
  distinctMatchedNames: number;
  unreadableDirectories: number;
} {
  if (!fs.existsSync(uploadsRoot) || !fs.statSync(uploadsRoot).isDirectory()) {
    return { rootExists: false, filesScanned: 0, matchingFiles: 0, distinctMatchedNames: 0, unreadableDirectories: 0 };
  }
  let filesScanned = 0;
  let matchingFiles = 0;
  let unreadableDirectories = 0;
  const matchedNames = new Set<string>();
  const pending = [uploadsRoot];
  while (pending.length) {
    const directory = pending.pop()!;
    let entries: Dirent[];
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      unreadableDirectories += 1;
      continue;
    }
    for (const entry of entries) {
      const candidate = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        pending.push(candidate);
        continue;
      }
      if (!entry.isFile()) continue;
      filesScanned += 1;
      if (!targetNames.has(entry.name)) continue;
      try {
        if (fs.lstatSync(candidate).isFile()) {
          matchingFiles += 1;
          matchedNames.add(entry.name);
        }
      } catch {
        // A file disappearing during a read-only audit is simply not counted.
      }
    }
  }
  return {
    rootExists: true,
    filesScanned,
    matchingFiles,
    distinctMatchedNames: matchedNames.size,
    unreadableDirectories,
  };
}
function main(): void {
  if (!fs.existsSync(databasePath)) throw new Error('SQLite source file not found.');
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const rows = database.prepare(
      'SELECT state, revision FROM ecasti_application_state WHERE singleton_id = 1'
    ).all() as Array<{ state: string; revision: number }>;
    if (rows.length !== 1) throw new Error('Expected exactly one application-state row.');
    const state = JSON.parse(rows[0].state) as UnknownRecord;
    const uploadedDocuments = Array.isArray(state.uploadedDocuments) ? state.uploadedDocuments : [];
    const references: UploadReference[] = [];
    let invalidReferenceCount = 0;
    for (const raw of uploadedDocuments) {
      if (!isObject(raw)) {
        invalidReferenceCount += 1;
        continue;
      }
      const storedName = cleanString(raw.storedName);
      if (!storedName || !safeStoredName(storedName)) {
        invalidReferenceCount += 1;
        continue;
      }
      references.push({
        id: cleanString(raw.id),
        storedName,
        originalName: cleanString(raw.fileName),
      });
    }

    const missingInAdmissions: UploadReference[] = [];
    for (const reference of references) {
      const candidate = path.join(admissionsDirectory, reference.storedName);
      let exists = false;
      try {
        const stat = fs.lstatSync(candidate);
        exists = stat.isFile() && !stat.isSymbolicLink();
      } catch {
        exists = false;
      }
      if (!exists) missingInAdmissions.push(reference);
    }

    const missingStoredNames = new Set(missingInAdmissions.map((item) => item.storedName));
    const missingIds = new Set(missingInAdmissions.map((item) => item.id).filter((item): item is string => Boolean(item)));
    const missingOriginalNames = new Set(missingInAdmissions.map((item) => item.originalName).filter((item): item is string => Boolean(item)));

    const treeMatches = countUploadTreeMatches(missingStoredNames);
    const exactStoredNameStateMatches = countMatchesByField(missingStoredNames, state, 'uploadedDocuments');
    const idStateMatches = countMatchesByField(missingIds, state, 'uploadedDocuments');
    const originalNameStateMatches = countMatchesByField(missingOriginalNames, state, 'uploadedDocuments');

    const applicationStudentPaths = (fields: Record<string, number>) =>
      Object.fromEntries(Object.entries(fields).filter(([field]) =>
        /(^|\.)(applications|students)(\.|\[|$)/i.test(field)
      ));
    const countFields = (fields: Record<string, number>) =>
      Object.values(fields).reduce((sum, count) => sum + count, 0);

    console.log(JSON.stringify({
      status: 'PASS',
      source: path.basename(databasePath),
      revision: Number(rows[0].revision),
      admissionsDirectoryExists: fs.existsSync(admissionsDirectory) && fs.statSync(admissionsDirectory).isDirectory(),
      metadataRecords: uploadedDocuments.length,
      validStoredNameReferences: references.length,
      invalidReferenceCount,
      missingFromAdmissionsCount: missingInAdmissions.length,
      widerUploadsTree: treeMatches,
      matchingStoredNameReferencesElsewhereInState: {\n        total: exactStoredNameStateMatches.total,\n        fields: exactStoredNameStateMatches.fields,\n      },
      matchingDocumentRecordIdsInApplicationStudentState: {
        total: countFields(applicationStudentPaths(idStateMatches.fields)),
        fields: applicationStudentPaths(idStateMatches.fields),
      },
      matchingOriginalFilenamesInApplicationStudentState: {
        total: countFields(applicationStudentPaths(originalNameStateMatches.fields)),
        fields: applicationStudentPaths(originalNameStateMatches.fields),
      },
      privacy: 'Counts and field paths only; no filenames, identifiers, URLs, paths, record values, or file contents emitted.',
      writesPerformed: false,
      sqliteOpenedReadOnly: true,
      neonConnectionOpened: false,
      cloudinaryConnectionOpened: false,
    }, null, 2));
  } finally {
    database.close();
  }
}
main();
