import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Read-only media-reference inventory for the SQLite application-state singleton.
 * Emits collection/field paths, classifications, and counts only.
 * Never emits URLs, paths, embedded data, filenames, or record values.
 */
const databasePath = path.resolve(
  process.env.EDOCASTI_DATA_FILE || path.join(process.cwd(), 'data', 'edocasti.sqlite')
);

type JsonObject = Record<string, unknown>;
type Classification =
  | 'data-url'
  | 'remote-url'
  | 'blob-url'
  | 'absolute-file-path'
  | 'relative-file-path'
  | 'file-name-reference'
  | 'large-base64-like-string';

const FILE_EXTENSION = /\.(?:png|jpe?g|gif|webp|svg|pdf|docx?|xlsx?|pptx?|txt|csv|zip)$/i;
const DATA_URL = /^data:[^;,]+(?:;[^,]*)?,/i;
const REMOTE_URL = /^https?:\/\//i;
const BLOB_URL = /^blob:/i;
const WINDOWS_ABSOLUTE = /^[a-z]:[\\/]/i;
const POSIX_MEDIA_PATH = /^\/(?:uploads?|storage|public|assets|documents?)\//i;
const RELATIVE_MEDIA_PATH = /^(?:\.\.\/|\.\/)?(?:uploads?|storage|documents?|assets)\//i;
const BASE64_LIKE = /^[A-Za-z0-9+/]+={0,2}$/;

function classify(value: string, fieldName: string): Classification | null {
  const clean = value.trim();
  if (!clean) return null;
  if (DATA_URL.test(clean)) return 'data-url';
  if (REMOTE_URL.test(clean)) return 'remote-url';
  if (BLOB_URL.test(clean)) return 'blob-url';
  if (WINDOWS_ABSOLUTE.test(clean) || POSIX_MEDIA_PATH.test(clean)) return 'absolute-file-path';
  if (RELATIVE_MEDIA_PATH.test(clean) && FILE_EXTENSION.test(clean)) return 'relative-file-path';
  if (/(?:file|path|url|signature|stamp|logo|image|document)/i.test(fieldName) && FILE_EXTENSION.test(clean)) return 'file-name-reference';
  if (clean.length >= 1024 && BASE64_LIKE.test(clean)) return 'large-base64-like-string';
  return null;
}

function isObject(value: unknown): value is JsonObject {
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
    const state: unknown = JSON.parse(rows[0].state);
    if (!isObject(state)) throw new Error('Application-state root is not an object.');

    const inventory: Record<string, { occurrences: number; classifications: Record<string, number> }> = {};
    const totals: Record<string, number> = {};
    let stringsScanned = 0;

    function inspect(value: unknown, fieldPath: string): void {
      if (typeof value === 'string') {
        stringsScanned += 1;
        const fieldName = fieldPath.split('.').pop() || fieldPath;
        const kind = classify(value, fieldName);
        if (!kind) return;
        const entry = inventory[fieldPath] ||= { occurrences: 0, classifications: {} };
        entry.occurrences += 1;
        entry.classifications[kind] = (entry.classifications[kind] || 0) + 1;
        totals[kind] = (totals[kind] || 0) + 1;
        return;
      }
      if (Array.isArray(value)) {
        value.forEach((item) => inspect(item, `${fieldPath}[]`));
        return;
      }
      if (isObject(value)) {
        for (const [key, child] of Object.entries(value)) {
          inspect(child, fieldPath ? `${fieldPath}.${key}` : key);
        }
      }
    }

    for (const [collection, records] of Object.entries(state)) {
      if (Array.isArray(records)) {
        records.forEach((record) => inspect(record, collection));
      } else {
        inspect(records, collection);
      }
    }

    console.log(JSON.stringify({
      status: 'PASS',
      source: path.basename(databasePath),
      revision: Number(rows[0].revision),
      stringsScanned,
      fieldsWithMediaReferences: Object.keys(inventory).length,
      classifications: totals,
      fields: inventory,
      privacy: 'Only collection/field paths and classification counts; no values, URLs, paths, or file contents emitted.',
      writesPerformed: false,
      neonConnectionOpened: false,
      cloudinaryConnectionOpened: false,
    }, null, 2));
  } finally {
    database.close();
  }
}

main();
