import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Read-only field inventory for the SQLite application-state singleton.
 * Emits field names and value-type counts only; never emits record values.
 */
const databasePath = path.resolve(
  process.env.EDOCASTI_DATA_FILE || path.join(process.cwd(), 'data', 'edocasti.sqlite')
);
type Obj = Record<string, unknown>;
const isObject = (value: unknown): value is Obj =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function valueType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'object') return 'object';
  return typeof value;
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

    const collections: Record<string, unknown> = {};
    const nonCollectionKeys: string[] = [];
    for (const [collection, records] of Object.entries(state)) {
      if (!Array.isArray(records)) {
        nonCollectionKeys.push(collection);
        continue;
      }
      const fields: Record<string, { present: number; types: Record<string, number>; likelyReferences: boolean }> = {};
      for (const record of records) {
        if (!isObject(record)) continue;
        for (const [field, value] of Object.entries(record)) {
          const entry = fields[field] ||= { present: 0, types: {}, likelyReferences: /(?:^id$|Id$|Ids$|_id$|_ids$)/i.test(field) };
          entry.present += 1;
          const type = valueType(value);
          entry.types[type] = (entry.types[type] || 0) + 1;
        }
      }
      collections[collection] = {
        records: records.length,
        fields,
      };
    }
    console.log(JSON.stringify({
      status: 'PASS',
      source: path.basename(databasePath),
      revision: Number(rows[0].revision),
      collectionCount: Object.keys(collections).length,
      collections,
      nonCollectionKeys,
      privacy: 'Field names and type counts only; no record values emitted.',
      writesPerformed: false,
      neonConnectionOpened: false,
    }, null, 2));
  } finally {
    database.close();
  }
}
main();
