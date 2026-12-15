import { createPool, type Pool } from 'mysql2/promise';

export interface MysqlStateSnapshot {
  state: Record<string, any>;
  revision: number;
}

export class MysqlStateStore {
  private readonly pool: Pool;
  private readonly expectedDatabaseName: string;

  constructor(databaseUrl: string, expectedDatabaseName: string, expectedDatabaseHost: string, requireTls = true) {
    const expected = expectedDatabaseName.trim();
    const expectedHost = expectedDatabaseHost.trim().toLowerCase();
    if (!expected) {
      throw new Error('[EDOCASTI] MySQL access refused: expected database name is required.');
    }

    if (!expectedHost) {
      throw new Error('[EDOCASTI] MySQL access refused: expected database host is required.');
    }

    let parsed: URL;
    try {
      parsed = new URL(databaseUrl);
    } catch {
      throw new Error('[EDOCASTI] MySQL database URL is invalid.');
    }
    if (!['mysql:', 'mysql2:'].includes(parsed.protocol)) {
      throw new Error('[EDOCASTI] MySQL adapter requires a mysql:// database URL.');
    }

    const databaseName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
    if (!parsed.hostname || parsed.hostname.toLowerCase() !== expectedHost) {
      throw new Error('[EDOCASTI] MySQL database URL does not identify the explicitly approved database host.');
    }
    if (!databaseName || databaseName !== expected) {
      throw new Error('[EDOCASTI] MySQL database URL does not identify the explicitly approved database name.');
    }

    this.expectedDatabaseName = expected;
    this.pool = createPool({
      host: parsed.hostname,
      port: parsed.port ? Number(parsed.port) : 3306,
      user: decodeURIComponent(parsed.username),
      password: decodeURIComponent(parsed.password),
      database: databaseName,
      waitForConnections: true,
      connectionLimit: 5,
      queueLimit: 0,
      connectTimeout: 15000,
      enableKeepAlive: true,
      charset: 'utf8mb4',
      timezone: 'Z',
      ...(requireTls ? { ssl: { rejectUnauthorized: true } } : {}),
    });
  }

  private async withVerifiedConnection<T>(operation: (connection: any) => Promise<T>): Promise<T> {
    const connection = await this.pool.getConnection();
    try {
      const [rows] = await connection.query('SELECT DATABASE() AS database_name');
      const actual = String((rows as any[])?.[0]?.database_name || '').trim();
      if (actual !== this.expectedDatabaseName) {
        throw new Error(
          `[EDOCASTI] MySQL database identity mismatch: expected "${this.expectedDatabaseName}", received "${actual || 'unknown'}". Connection refused.`
        );
      }
      return await operation(connection);
    } finally {
      connection.release();
    }
  }

  async initialize(): Promise<MysqlStateSnapshot> {
    return this.withVerifiedConnection(async (connection) => {
      const [rows] = await connection.query(
        'SELECT state, revision FROM ecasti_application_state WHERE singleton_id = 1'
      );
      const row = (rows as any[])[0];
      if (!row) {
        throw new Error('[EDOCASTI] MySQL application state is empty. Refusing to initialize production from generated seed data.');
      }
      const revision = Number(row.revision);
      if (!Number.isSafeInteger(revision) || revision < 1) {
        throw new Error('[EDOCASTI] MySQL state store contains an invalid revision.');
      }
      let state: Record<string, any>;
      try {
        state = typeof row.state === 'string' ? JSON.parse(row.state) : row.state;
      } catch {
        throw new Error('[EDOCASTI] MySQL state store contains invalid JSON.');
      }
      if (!state || typeof state !== 'object' || Array.isArray(state)) {
        throw new Error('[EDOCASTI] MySQL state store does not contain a valid application-state object.');
      }
      return { state, revision };
    });
  }

  async read(): Promise<MysqlStateSnapshot> {
    return this.initialize();
  }

  /**
   * One-time, insert-only import for an explicitly approved state snapshot.
   * It never overwrites an existing production state row.
   */
  async importInitialState(state: Record<string, any>): Promise<number> {
    if (!state || typeof state !== 'object' || Array.isArray(state)) {
      throw new Error('[EDOCASTI] Initial MySQL state import requires an application-state object.');
    }
    const snapshot = JSON.stringify(state);
    return this.withVerifiedConnection(async (connection) => {
      await connection.beginTransaction();
      try {
        const [rows] = await connection.query(
          'SELECT singleton_id FROM ecasti_application_state WHERE singleton_id = 1 FOR UPDATE'
        );
        if ((rows as any[]).length > 0) {
          throw new Error('[EDOCASTI] MySQL application state already exists. Initial import is insert-only and will not overwrite it.');
        }
        const [result] = await connection.execute(
          'INSERT INTO ecasti_application_state (singleton_id, state, revision, updated_at) VALUES (1, ?, 1, CURRENT_TIMESTAMP(3))',
          [snapshot]
        );
        if (Number((result as any).affectedRows) !== 1) {
          throw new Error('[EDOCASTI] Initial MySQL state import did not insert exactly one row.');
        }
        await connection.commit();
        return 1;
      } catch (error) {
        await connection.rollback().catch(() => {});
        throw error;
      }
    });
  }

  async save(state: Record<string, any>, expectedRevision: number): Promise<number> {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
      throw new Error('[EDOCASTI] MySQL state save requires a valid expected revision.');
    }
    const snapshot = JSON.stringify(state);
    return this.withVerifiedConnection(async (connection) => {
      await connection.beginTransaction();
      try {
        const [result] = await connection.execute(
          `UPDATE ecasti_application_state
              SET state = ?,
                  revision = revision + 1,
                  updated_at = CURRENT_TIMESTAMP(3)
            WHERE singleton_id = 1
              AND revision = ?`,
          [snapshot, expectedRevision]
        );
        if (Number((result as any).affectedRows) !== 1) {
          throw new Error('[EDOCASTI] MySQL state revision conflict or missing singleton row. Write refused.');
        }
        await connection.commit();
        return expectedRevision + 1;
      } catch (error) {
        await connection.rollback().catch(() => {});
        throw error;
      }
    });
  }

  async testConnection(): Promise<boolean> {
    return this.withVerifiedConnection(async (connection) => {
      const [rows] = await connection.query('SELECT 1 AS connected');
      return Number((rows as any[])?.[0]?.connected) === 1;
    });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
