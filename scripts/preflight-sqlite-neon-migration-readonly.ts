import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Read-only preflight for the actual local SQLite state-store format.
 * Does not import DatabaseEngine, initialize schema, apply pragmas, write,
 * connect to Neon, or print application record values.
 */
const databasePath = path.resolve(
  process.env.EDOCASTI_DATA_FILE || path.join(process.cwd(), 'data', 'edocasti.sqlite')
);

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (isObject(value)) {
    return '{' + Object.keys(value).sort()
      .map((key) => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  }
  return JSON.stringify(value) ?? 'null';
}

function sha256(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

function main(): void {
  if (!fs.existsSync(databasePath)) {
    console.error(JSON.stringify({
      status: 'BLOCKED',
      message: 'SQLite source file was not found. No file was created.',
      source: path.basename(databasePath),
    }, null, 2));
    process.exitCode = 2;
    return;
  }

  let database: DatabaseSync | undefined;
  try {
    database = new DatabaseSync(databasePath, { readOnly: true });
    const table = database.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
    ).get('ecasti_application_state') as { name?: string } | undefined;

    if (!table) {
      throw new Error('Expected ecasti_application_state table was not found.');
    }

    const rows = database.prepare(
      'SELECT state, revision FROM ecasti_application_state WHERE singleton_id = 1'
    ).all() as Array<{ state: string; revision: number }>;

    if (rows.length !== 1) {
      throw new Error('Expected exactly one application-state row.');
    }

    const revision = Number(rows[0].revision);
    if (!Number.isSafeInteger(revision) || revision < 1) {
      throw new Error('Application-state revision is invalid.');
    }

    const state: unknown = JSON.parse(String(rows[0].state));
    if (!isObject(state)) throw new Error('Application state root is not an object.');

    const collections: Record<string, {
      records: number;
      missingIds: number;
      duplicateIds: number;
      sha256: string;
    }> = {};
    const findings: Array<{ severity: 'BLOCKED' | 'REVIEW'; collection: string; issue: string }> = [];

    for (const [name, value] of Object.entries(state)) {
      if (!Array.isArray(value)) continue;
      const ids = value.map((item) =>
        isObject(item) && typeof item.id === 'string' && item.id.trim() ? item.id : null
      );
      const validIds = ids.filter((id): id is string => id !== null);
      const missingIds = ids.length - validIds.length;
      const duplicateIds = validIds.length - new Set(validIds).size;
      const sorted = [...value].sort((a, b) => {
        const aId = isObject(a) && typeof a.id === 'string' ? a.id : '';
        const bId = isObject(b) && typeof b.id === 'string' ? b.id : '';
        return aId.localeCompare(bId);
      });
      collections[name] = {
        records: value.length,
        missingIds,
        duplicateIds,
        sha256: sha256(sorted),
      };
      if (missingIds) findings.push({
        severity: 'REVIEW', collection: name,
        issue: `${missingIds} record(s) do not have a stable string ID.`,
      });
      if (duplicateIds) findings.push({
        severity: 'BLOCKED', collection: name,
        issue: `${duplicateIds} duplicate ID occurrence(s) detected.`,
      });
      if (value.some((item) => !isObject(item))) findings.push({
        severity: 'BLOCKED', collection: name,
        issue: 'Collection contains a non-object record.',
      });
    }

    const status = findings.some((item) => item.severity === 'BLOCKED')
      ? 'BLOCKED'
      : findings.length ? 'REVIEW' : 'PASS';

    console.log(JSON.stringify({
      status,
      source: path.basename(databasePath),
      sourceFormat: 'SQLite ecasti_application_state singleton',
      revision,
      collectionCount: Object.keys(collections).length,
      collections,
      findings,
      writesPerformed: false,
      neonConnectionOpened: false,
      recordValuesEmitted: false,
    }, null, 2));

    if (status === 'BLOCKED') process.exitCode = 2;
    else if (status === 'REVIEW') process.exitCode = 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown preflight error';
    console.error(JSON.stringify({
      status: 'BLOCKED',
      message,
      writesPerformed: false,
      neonConnectionOpened: false,
    }, null, 2));
    process.exitCode = 2;
  } finally {
    database?.close();
  }
}

main();
