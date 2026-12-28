import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initializeSqliteFeeSchema } from '../server/services/sqliteFeeSchema';
import * as fee from '../server/services/sqliteFeeRepository';

const db = new DatabaseSync(':memory:');

try {
  initializeSqliteFeeSchema(db);

  const actor = 'designation-amount-test-admin';

  const expected: Record<string, number> = {
    APPLICATION_FEE_BASIC: 5000,
    APPLICATION_FEE_ND: 10000,
    APPLICATION_FEE_HND: 15000,
    ACCEPTANCE_FEE: 50000,
  };

  const readAmount = (code: string): number => {
    const row = db.prepare(
      'SELECT amount FROM fee_designation_registry WHERE code = ?'
    ).get(code) as { amount: number | string | null } | undefined;

    assert.ok(row, `Missing designation: ${code}`);
    return Number(row.amount);
  };

  for (const [code, amount] of Object.entries(expected)) {
    assert.equal(readAmount(code), amount, `Initial amount mismatch: ${code}`);
  }
  console.log('PASS: all four initial designation amounts');

  const auditCount = (): number =>
    Number(
      (db.prepare(
        'SELECT COUNT(*) AS count FROM fee_audit_logs'
      ).get() as { count: number }).count
    );

  const beforeAudit = auditCount();

  const updated = fee.updateSqliteFeeDesignationAmount(
    db,
    actor,
    'APPLICATION_FEE_BASIC',
    6500
  );

  assert.equal(updated.amount, 6500);
  assert.equal(readAmount('APPLICATION_FEE_BASIC'), 6500);
  console.log('PASS: designation amount update persisted');

  assert.equal(auditCount(), beforeAudit + 1);
  console.log('PASS: amount update created an audit record');

  assert.throws(() =>
    fee.updateSqliteFeeDesignationAmount(
      db, actor, 'APPLICATION_FEE_BASIC', 0
    )
  );

  assert.throws(() =>
    fee.updateSqliteFeeDesignationAmount(
      db, actor, 'APPLICATION_FEE_BASIC', 12.345
    )
  );

  assert.equal(readAmount('APPLICATION_FEE_BASIC'), 6500);
  console.log('PASS: invalid amounts rejected without changing saved amount');

  for (const [code, amount] of Object.entries(expected)) {
    if (code !== 'APPLICATION_FEE_BASIC') {
      assert.equal(readAmount(code), amount, `Unexpected change: ${code}`);
    }
  }
  console.log('PASS: other configured designation amounts remain unchanged');

  console.log('FEE DESIGNATION AMOUNT TESTS PASSED');
} finally {
  db.close();
}
