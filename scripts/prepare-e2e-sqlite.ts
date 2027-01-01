import fs from 'node:fs';
import path from 'node:path';
import { SqliteStateStore } from '../server/persistence/sqliteStateStore';
import { initializeSqliteFeeSchema } from '../server/services/sqliteFeeSchema';

async function prepare(): Promise<void> {
  if (process.env.NODE_ENV !== 'test' || process.env.EDOCASTI_DATABASE_ADAPTER !== 'sqlite') {
    throw new Error('E2E SQLite preparation is permitted only in NODE_ENV=test with the SQLite adapter.');
  }
  const configuredPath = String(process.env.EDOCASTI_DATA_FILE || '').trim();
  if (!configuredPath) throw new Error('EDOCASTI_DATA_FILE must identify the isolated E2E database.');
  const databasePath = path.resolve(configuredPath);

  if (fs.existsSync(databasePath)) {
    const existing = new SqliteStateStore(databasePath, {
      createDirectory: false,
      initializeSchema: false,
      applyPragmas: false,
    });
    try {
      if (!existing.hasState()) {
        throw new Error('The existing E2E SQLite file has no initialized application state. It will not be overwritten.');
      }
      process.stdout.write(`Reusing existing isolated E2E SQLite state: ${databasePath}\n`);
      return;
    } finally {
      existing.close();
    }
  }

  const { db } = await import('../server/db');
  const initialState = db.generateSeedData();
  // Normalize this newly generated synthetic fixture in memory before persisting it.
  // This mirrors the application's read-only startup reconciliation without touching any existing database.
  (db as any).reconcileLoadedState(initialState, true);
  const store = new SqliteStateStore(databasePath);
  try {
    store.initialize(initialState);
    store.withDatabase((database) => {
      initializeSqliteFeeSchema(database);
      const now = new Date().toISOString();
      const feeSpecs = [
        { level: 'BASIC', systemCode: 'APPLICATION_BASIC', amount: Number(initialState.settings?.basicApplicationFee || 5000) },
        { level: 'ND', systemCode: 'APPLICATION_ND', amount: Number(initialState.settings?.ndApplicationFee || 7500) },
        { level: 'HND', systemCode: 'APPLICATION_HND', amount: Number(initialState.settings?.hndApplicationFee || 10000) },
      ];

      const insertFee = database.prepare(`
        INSERT INTO fee_catalog
          (id, name, amount, fee_type, category, is_active, description, fee_code, charge_mode, created_at, updated_at)
        VALUES (?, ?, ?, 'ONE_TIME', 'COMPULSORY', 1, ?, ?, 'ON_REQUEST', ?, ?)
      `);
      const insertOption = database.prepare(`
        INSERT INTO fee_workflow_key_options
          (id, workflow_key, context_key, is_active, created_at, updated_at, system_code)
        VALUES (?, 'APPLICATION', ?, 1, ?, ?, ?)
      `);
      const insertAssignment = database.prepare(`
        INSERT INTO fee_workflow_assignments
          (id, workflow_key, context_key, fee_catalog_item_id, is_active, created_at, updated_at)
        VALUES (?, 'APPLICATION', ?, ?, 1, ?, ?)
      `);

      for (const fee of feeSpecs) {
        if (!Number.isFinite(fee.amount) || fee.amount <= 0) {
          throw new Error(`Invalid seeded application fee amount for ${fee.level}.`);
        }
        const id = `e2e-application-fee-${fee.level.toLowerCase()}`;
        insertFee.run(
          id,
          `Application Fee - ${fee.level}`,
          fee.amount,
          `Isolated E2E application fee for ${fee.level}.`,
          fee.systemCode,
          now,
          now
        );
        insertOption.run(`e2e-option-${fee.level.toLowerCase()}`, fee.level, now, now, fee.systemCode);
        insertAssignment.run(`e2e-assignment-${fee.level.toLowerCase()}`, fee.level, id, now, now);
      }
    });
    process.stdout.write(`Created isolated E2E SQLite fixture: ${databasePath}\n`);
  } finally {
    store.close();
  }
}

await prepare();
