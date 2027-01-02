import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

/**
 * Local-only, read-only media reconciliation.
 * Scans SQLite references and upload-directory filenames, but never emits
 * values, URLs, filenames, paths, payloads, or content hashes.
 * Data URLs are decoded in memory only; no files or database rows are written.
 */
const databasePath = path.resolve(
  process.env.EDOCASTI_DATA_FILE || path.join(process.cwd(), 'data', 'edocasti.sqlite')
);
const uploadsRoot = path.resolve(
  process.env.EDOCASTI_UPLOADS_ROOT || path.join(process.cwd(), 'data', 'uploads')
);
const admissionsDirectory = path.resolve(
  process.env.EDOCASTI_ADMISSION_UPLOAD_DIR || path.join(uploadsRoot, 'admissions')
);

type Obj = Record<string, unknown>;
type FieldStats = {
  occurrences: number;
  dataUrlValid?: number;
  dataUrlInvalid?: number;
  decodedBytes?: number;
  uniqueContentHashes?: number;
  localFileMatches?: number;
  missingFileMatches?: number;
};
const fields: Record<string, FieldStats> = {};
const hashesByField: Record<string, Set<string>> = {};
const FILE_EXT = /\.(?:png|jpe?g|gif|webp|svg|pdf|docx?|xlsx?|pptx?|txt|csv|zip)$/i;
const DATA_URL = /^data:([^;,]+)?((?:;[^,]*)?),(.*)$/is;

function isObj(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function entry(field: string): FieldStats {
  return fields[field] ||= { occurrences: 0 };
}
function decodeDataUrl(value: string): { mime: string; bytes: Buffer } | null {
  const match = DATA_URL.exec(value);
  if (!match) return null;
  const mime = (match[1] || 'text/plain').toLowerCase();
  const metadata = match[2] || '';
  const payload = match[3] || '';
  try {
    let bytes: Buffer;
    if (/;base64/i.test(metadata)) {
      const compact = payload.replace(/\s/g, '');
      if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(compact)) return null;
      bytes = Buffer.from(compact, 'base64');
      if (bytes.toString('base64') !== compact) return null;
    } else {
      bytes = Buffer.from(decodeURIComponent(payload), 'utf8');
    }
    if (!bytes.length) return null;
    return { mime, bytes };
  } catch {
    return null;
  }
}
function walkFiles(root: string): Map<string, number> {
  const found = new Map<string, number>();
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) return found;
  const pending = [root];
  while (pending.length) {
    const dir = pending.pop()!;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const item of entries) {
      const full = path.join(dir, item.name);
      if (item.isSymbolicLink()) continue;
      if (item.isDirectory()) pending.push(full);
      else if (item.isFile()) found.set(item.name.toLowerCase(), (found.get(item.name.toLowerCase()) || 0) + 1);
    }
  }
  return found;
}
function safeStoredNameExists(name: string): boolean {
  if (!name || path.basename(name) !== name || name.includes('/') || name.includes('\\')) return false;
  const full = path.resolve(admissionsDirectory, name);
  if (path.dirname(full) !== admissionsDirectory) return false;
  try { const stat = fs.lstatSync(full); return stat.isFile() && !stat.isSymbolicLink(); }
  catch { return false; }
}

function main(): void {
  if (!fs.existsSync(databasePath)) throw new Error('SQLite source file not found.');
  const uploadsExist = fs.existsSync(uploadsRoot) && fs.statSync(uploadsRoot).isDirectory();
  const fileIndex = walkFiles(uploadsRoot);
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const rows = db.prepare(
      'SELECT state, revision FROM ecasti_application_state WHERE singleton_id = 1'
    ).all() as Array<{ state: string; revision: number }>;
    if (rows.length !== 1) throw new Error('Expected exactly one application-state row.');
    const state: unknown = JSON.parse(rows[0].state);
    if (!isObj(state)) throw new Error('Application-state root is not an object.');

    let stringsScanned = 0;
    let dataUrlOccurrences = 0;
    let validDataUrls = 0;
    let invalidDataUrls = 0;
    let decodedDataUrlBytes = 0;
    let filenameOccurrences = 0;
    let filenameMatches = 0;
    let filenameMissing = 0;
    let storedNameOccurrences = 0;
    let storedNameMatches = 0;
    let storedNameMissing = 0;
    let remoteUrlOccurrences = 0;
    let blobUrlOccurrences = 0;
    let candidateReferences = 0;

    function inspect(value: unknown, fieldPath: string): void {
      if (typeof value === 'string') {
        stringsScanned++;
        const clean = value.trim();
        if (!clean) return;
        const fieldName = fieldPath.split('.').pop() || fieldPath;
        if (/^data:/i.test(clean)) {
          const stats = entry(fieldPath);
          stats.occurrences++;
          dataUrlOccurrences++;
          candidateReferences++;
          const decoded = decodeDataUrl(clean);
          if (!decoded) {
            stats.dataUrlInvalid = (stats.dataUrlInvalid || 0) + 1;
            invalidDataUrls++;
            return;
          }
          const hash = crypto.createHash('sha256').update(decoded.bytes).digest('hex');
          (hashesByField[fieldPath] ||= new Set()).add(hash);
          stats.dataUrlValid = (stats.dataUrlValid || 0) + 1;
          stats.decodedBytes = (stats.decodedBytes || 0) + decoded.bytes.length;
          validDataUrls++;
          decodedDataUrlBytes += decoded.bytes.length;
          return;
        }
        if (/^https?:\/\//i.test(clean)) { remoteUrlOccurrences++; return; }
        if (/^blob:/i.test(clean)) { blobUrlOccurrences++; return; }

        const isStoredName = fieldName === 'storedName';
        const isFilenameField = /^(?:filename|fileName|originalName|storedName)$/i.test(fieldName);
        const isFilename = isFilenameField ||
          (/(?:image|photo|signature|stamp|logo|document|file|path|url)/i.test(fieldName) && FILE_EXT.test(clean));
        if (!isFilename || (!FILE_EXT.test(clean) && !isFilenameField)) return;
        const stats = entry(fieldPath);
        stats.occurrences++;
        candidateReferences++;
        if (isStoredName) {
          storedNameOccurrences++;
          const exists = safeStoredNameExists(clean);
          if (exists) { storedNameMatches++; stats.localFileMatches = (stats.localFileMatches || 0) + 1; }
          else { storedNameMissing++; stats.missingFileMatches = (stats.missingFileMatches || 0) + 1; }
        } else {
          filenameOccurrences++;
          const matches = fileIndex.get(path.basename(clean).toLowerCase()) || 0;
          if (matches > 0) { filenameMatches++; stats.localFileMatches = (stats.localFileMatches || 0) + 1; }
          else { filenameMissing++; stats.missingFileMatches = (stats.missingFileMatches || 0) + 1; }
        }
        return;
      }
      if (Array.isArray(value)) {
        value.forEach((item) => inspect(item, fieldPath + '[]'));
        return;
      }
      if (isObj(value)) {
        for (const [key, child] of Object.entries(value)) {
          inspect(child, fieldPath ? fieldPath + '.' + key : key);
        }
      }
    }

    for (const [collection, records] of Object.entries(state)) inspect(records, collection);
    for (const [field, hashes] of Object.entries(hashesByField)) {
      fields[field].uniqueContentHashes = hashes.size;
    }
    const allHashes = new Set(Object.values(hashesByField).flatMap((set) => [...set]));
    const regularFiles = [...fileIndex.values()].reduce((sum, count) => sum + count, 0);

    console.log(JSON.stringify({
      status: 'PASS',
      source: path.basename(databasePath),
      revision: Number(rows[0].revision),
      stringsScanned,
      candidateReferenceOccurrences: candidateReferences,
      dataUrls: {
        occurrences: dataUrlOccurrences,
        valid: validDataUrls,
        invalid: invalidDataUrls,
        decodedBytesTotal: decodedDataUrlBytes,
        uniqueContentHashesAcrossFields: allHashes.size,
      },
      storedNameReferences: {
        occurrences: storedNameOccurrences,
        matchingFilesInAdmissionsDirectory: storedNameMatches,
        missingFilesInAdmissionsDirectory: storedNameMissing,
      },
      otherFilenameReferences: {
        occurrences: filenameOccurrences,
        matchingBasenamesAnywhereUnderUploads: filenameMatches,
        missingBasenamesUnderUploads: filenameMissing,
      },
      otherRemoteUrlOccurrences: remoteUrlOccurrences,
      blobUrlOccurrences,
      uploadsRootExists: uploadsExist,
      regularFilesScannedUnderUploads: regularFiles,
      fields,
      privacy: 'Field paths, classifications, and aggregate counts only. No record values, filenames, URLs, filesystem paths, data payloads, or hashes emitted.',
      writesPerformed: false,
      sqliteOpenedReadOnly: true,
      neonConnectionOpened: false,
      cloudinaryConnectionOpened: false,
    }, null, 2));
  } finally {
    db.close();
  }
}
main();
