import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { initializeSqliteFeeSchema } from '../server/services/sqliteFeeSchema';

const database = new DatabaseSync(resolve('data/edocasti.sqlite'));

try {
  database.exec('PRAGMA foreign_keys = ON;');

  const before = database.prepare(
    'PRAGMA integrity_check'
  ).get() as { integrity_check: string };

  if (before.integrity_check !== 'ok') {
    throw new Error('Existing database integrity check failed.');
  }

  const stateBefore = Number(
    (database.prepare(
      'SELECT COUNT(*) AS count FROM ecasti_application_state'
    ).get() as { count: number }).count
  );

  database.exec('BEGIN IMMEDIATE');

  try {
    initializeSqliteFeeSchema(database);

    const expected = [
      'fee_catalog',
      'program_fee_schedule',
      'program_fee_schedule_items',
      'fee_audit_logs'
    ];

    const rows = database.prepare(`
      SELECT name
      FROM sqlite_master
      WHERE type = 'table'
        AND name IN (?, ?, ?, ?)
    `).all(...expected) as Array<{ name: string }>;

    const found = new Set(rows.map(row => row.name));
    const missing = expected.filter(name => !found.has(name));

    if (missing.length) {
      throw new Error('Missing fee tables: ' + missing.join(', '));
    }

    const stateAfter = Number(
      (database.prepare(
        'SELECT COUNT(*) AS count FROM ecasti_application_state'
      ).get() as { count: number }).count
    );

    if (stateBefore !== stateAfter) {
      throw new Error('Application-state row count changed.');
    }

    const foreignKeyIssues = database.prepare(
      'PRAGMA foreign_key_check'
    ).all();

    if (foreignKeyIssues.length) {
      throw new Error('SQLite foreign-key validation failed.');
    }

    database.exec('COMMIT');

    const after = database.prepare(
      'PRAGMA integrity_check'
    ).get() as { integrity_check: string };

    if (after.integrity_check !== 'ok') {
      throw new Error('Post-initialization integrity check failed.');
    }

    console.log('FEE SCHEMA INITIALIZATION PASSED');
    console.log('Created/verified tables:', expected.join(', '));
    console.log('Application-state rows before:', stateBefore);
    console.log('Application-state rows after:', stateAfter);
    console.log('Foreign-key check: PASSED');
    console.log('Database integrity: PASSED');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
} finally {
  database.close();
}
