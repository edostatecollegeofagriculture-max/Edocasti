import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface SqliteStateSnapshot {
  state: Record<string, any>;
  revision: number;
}

export interface SqliteStateStoreOptions {
  createDirectory?: boolean;
  initializeSchema?: boolean;
  applyPragmas?: boolean;
}

export class SqliteStateStore {
  private readonly database: DatabaseSync;

  constructor(filePath: string, options: SqliteStateStoreOptions = {}) {
    const resolved = path.resolve(filePath);
    if (options.createDirectory !== false) {
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
    }
    this.database = new DatabaseSync(resolved);
    if (options.applyPragmas !== false) {
      this.database.exec('PRAGMA journal_mode = WAL;');
      this.database.exec('PRAGMA synchronous = FULL;');
      this.database.exec('PRAGMA busy_timeout = 5000;');
      this.database.exec('PRAGMA foreign_keys = ON;');
    }
    if (options.initializeSchema !== false) {
      this.database.exec(`
        CREATE TABLE IF NOT EXISTS ecasti_application_state (
          singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
          state TEXT NOT NULL CHECK (json_valid(state)),
          revision INTEGER NOT NULL CHECK (revision >= 1),
          updated_at TEXT NOT NULL
        );
      `);
    }
  }

  hasState(): boolean {
    const row = this.database.prepare(
      'SELECT 1 AS present FROM ecasti_application_state WHERE singleton_id = 1'
    ).get() as { present?: number } | undefined;

    return Boolean(row);
  }

  initialize(initialState?: Record<string, any>): SqliteStateSnapshot {
    const row = this.database.prepare(
      'SELECT state, revision FROM ecasti_application_state WHERE singleton_id = 1'
    ).get() as { state?: string; revision?: number } | undefined;

    if (row) {
      const revision = Number(row.revision);
      if (!Number.isSafeInteger(revision) || revision < 1) {
        throw new Error('[EDOCASTI] SQLite state store contains an invalid revision.');
      }
      let state: Record<string, any>;
      try {
        state = JSON.parse(String(row.state || ''));
      } catch {
        throw new Error('[EDOCASTI] SQLite state store contains invalid JSON.');
      }
      if (!state || typeof state !== 'object' || Array.isArray(state)) {
        throw new Error('[EDOCASTI] SQLite state store does not contain a valid application-state object.');
      }
      return { state, revision };
    }

    if (!initialState || typeof initialState !== 'object' || Array.isArray(initialState)) {
      throw new Error('[EDOCASTI] SQLite state store is empty and no explicit local seed state was supplied.');
    }

    const snapshot = JSON.stringify(initialState);
    const now = new Date().toISOString();
    const result = this.database.prepare(
      'INSERT INTO ecasti_application_state (singleton_id, state, revision, updated_at) VALUES (1, ?, 1, ?)'
    ).run(snapshot, now);

    if (Number(result.changes) !== 1) {
      throw new Error('[EDOCASTI] SQLite state store initialization did not insert exactly one state row.');
    }

    return { state: initialState, revision: 1 };
  }

  read(): SqliteStateSnapshot {
    const row = this.database.prepare(
      'SELECT state, revision FROM ecasti_application_state WHERE singleton_id = 1'
    ).get() as { state?: string; revision?: number } | undefined;

    if (!row) {
      throw new Error('[EDOCASTI] SQLite state store has not been initialized.');
    }
    const revision = Number(row.revision);
    if (!Number.isSafeInteger(revision) || revision < 1) {
      throw new Error('[EDOCASTI] SQLite state store contains an invalid revision.');
    }

    const state = JSON.parse(String(row.state || ''));
    if (!state || typeof state !== 'object' || Array.isArray(state)) {
      throw new Error('[EDOCASTI] SQLite state store does not contain a valid application-state object.');
    }
    return { state, revision };
  }

  save(state: Record<string, any>, expectedRevision: number): number {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
      throw new Error('[EDOCASTI] SQLite state save requires a valid expected revision.');
    }
    const snapshot = JSON.stringify(state);
    const result = this.database.prepare(`
      UPDATE ecasti_application_state
         SET state = ?,
             revision = revision + 1,
             updated_at = ?
       WHERE singleton_id = 1
         AND revision = ?
    `).run(snapshot, new Date().toISOString(), expectedRevision);

    if (Number(result.changes) !== 1) {
      throw new Error('[EDOCASTI] SQLite state revision conflict or missing singleton row. Write refused.');
    }
    return expectedRevision + 1;
  }

  withDatabase<T>(operation: (database: DatabaseSync) => T): T {
    if (typeof operation !== 'function') {
      throw new Error('[EDOCASTI] SQLite database operation must be a function.');
    }
    return operation(this.database);
  }
  close(): void {
    this.database.close();
  }
}
