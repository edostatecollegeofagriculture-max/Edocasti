import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initializeSqliteFeeSchema } from '../server/services/sqliteFeeSchema';
import { deleteSqliteFeeCatalogItem } from '../server/services/sqliteFeeRepository';

const database = new DatabaseSync(':memory:');

try {
  initializeSqliteFeeSchema(database);

  database.exec(`
    CREATE TABLE ecasti_application_state (
      singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
      state TEXT NOT NULL CHECK (json_valid(state)),
      revision INTEGER NOT NULL CHECK (revision >= 1),
      updated_at TEXT NOT NULL
    );
  `);

  const historicalState = {
    invoices: [{
      id: 'invoice-history-1',
      studentId: 'student-1',
      title: 'Registration Fee',
      amount: 25000,
      amountPaid: 10000,
      status: 'PARTIALLY_PAID',
      feeItemId: 'fee-history-1',
    }],
    payments: [{
      id: 'payment-history-1',
      studentId: 'student-1',
      invoiceId: 'invoice-history-1',
      feeItemId: 'fee-history-1',
      amount: 10000,
      status: 'VERIFIED',
      reference: 'HISTORICAL-PAYMENT-001',
    }],
    studentFeeObligations: [{
      id: 'obligation-history-1',
      studentId: 'student-1',
      feeNameSnapshot: 'Registration Fee',
      amountDue: 25000,
      amountPaid: 10000,
      balance: 15000,
      status: 'PARTIALLY_PAID',
      feeItemId: 'fee-history-1',
    }],
  };

  const originalStateJson = JSON.stringify(historicalState);

  database.prepare(`
    INSERT INTO ecasti_application_state
      (singleton_id, state, revision, updated_at)
    VALUES (1, ?, 1, ?)
  `).run(originalStateJson, new Date().toISOString());

  const feeItemId = 'fee-history-1';
  const timestamp = new Date().toISOString();

  database.prepare(`
    INSERT INTO fee_catalog (
      id, name, amount, fee_type, category, is_active,
      description, fee_code, charge_mode, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    feeItemId,
    'Registration Fee',
    25000,
    'ONE_TIME',
    'COMPULSORY',
    1,
    'Historical preservation test',
    null,
    'ACADEMIC',
    timestamp,
    timestamp
  );

  assert.equal(
    Number(database.prepare(
      'SELECT COUNT(*) AS count FROM fee_catalog WHERE id = ?'
    ).get(feeItemId)?.count),
    1,
    'Fee Item should exist before deletion'
  );

  await deleteSqliteFeeCatalogItem(
    database,
    feeItemId,
    'test-super-admin'
  );

  const remainingItem = database.prepare(
    'SELECT id FROM fee_catalog WHERE id = ?'
  ).get(feeItemId);

  assert.equal(remainingItem, undefined);
  console.log('[PASS] Fee Item permanently deleted from catalogue');

  const savedState = database.prepare(
    'SELECT state, revision FROM ecasti_application_state WHERE singleton_id = 1'
  ).get() as { state: string; revision: number };

  assert.equal(savedState.state, originalStateJson);
  assert.deepEqual(JSON.parse(savedState.state), historicalState);
  assert.equal(savedState.revision, 1);

  console.log('[PASS] Historical invoice remains unchanged');
  console.log('[PASS] Historical verified payment remains unchanged');
  console.log('[PASS] Historical fee obligation remains unchanged');
  console.log('[PASS] Historical Fee Item references remain intact');
  console.log('[PASS] Application-state revision remains unchanged');
  console.log('SQLITE FEE DELETION HISTORY PRESERVATION TEST PASSED');
} finally {
  database.close();
}
