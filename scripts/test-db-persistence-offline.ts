import assert from 'node:assert/strict';

// Set environment before importing the database modules.
process.env.DATABASE_URL = '';
process.env.EDOCASTI_EXPECTED_DATABASE_NAME = 'ecasti_offline_mock_db';
process.env.EDOCASTI_USE_POSTGRES_STATE = 'true';
delete process.env.EDOCASTI_READ_ONLY_DATA;

const writes: Array<Record<string, any>> = [];
let storedState: Record<string, any>;
let revision = 7;
let failNextUpdate = false;
let releasedClients = 0;

const mockPool = {
  async query(sql: string, params: any[] = []) {
    const client = await mockPool.connect();
    try {
      return await client.query(sql, params);
    } finally {
      client.release();
    }
  },

  async connect() {
    return {
      async query(sql: string, params: any[] = []) {
        const normalized = String(sql).replace(/\s+/g, ' ').trim();

        if (normalized.includes('current_database()')) {
          return {
            rows: [{ database_name: 'ecasti_offline_mock_db' }],
            rowCount: 1,
          };
        }

        if (
          normalized === 'BEGIN' ||
          normalized === 'COMMIT' ||
          normalized === 'ROLLBACK' ||
          normalized.includes('pg_advisory_xact_lock')
        ) {
          return { rows: [], rowCount: 0 };
        }

        if (normalized.includes('SELECT state, revision')) {
          if (storedState === undefined) {
            return { rows: [], rowCount: 0 };
          }
          return {
            rows: [{ state: storedState, revision: String(revision) }],
            rowCount: 1,
          };
        }

        if (normalized.startsWith('UPDATE ecasti_application_state')) {
          if (failNextUpdate) {
            failNextUpdate = false;
            throw new Error('Intentional offline mock write failure');
          }

          const expectedRevision = Number(params[1]);

          if (expectedRevision !== revision) {
            return { rows: [], rowCount: 0 };
          }

          storedState = JSON.parse(params[0]);
          revision += 1;

          writes.push(storedState);

          return {
            rows: [{ revision: String(revision) }],
            rowCount: 1,
          };
        }

        throw new Error(`Unexpected mocked SQL: ${normalized}`);
      },

      release() {
        releasedClients += 1;
      },
    };
  },
};

async function main() {
  const neon = await import('../server/neon');
  neon.setPgPoolOverrideForTesting(mockPool);

  try {
    const { db } = await import('../server/db');

    // An empty PostgreSQL state table must fail closed.
    storedState = undefined;
    const emptyStateRevision = revision;

    await assert.rejects(
      db.initializePersistentStore(),
      /PostgreSQL state table is empty/
    );

    assert.equal(revision, emptyStateRevision);
    assert.equal(storedState, undefined);
    assert.equal(writes.length, 0);

    console.log('[PASS] Empty PostgreSQL state refuses seed initialization.');
    console.log('[PASS] Runtime initialization performs no schema DDL.');

    // Now simulate an already-migrated database with existing state.
    // Build a valid already-migrated PostgreSQL fixture.
    // These corrections belong only to this offline test fixture;
    // production startup reconciliation remains strict and unchanged.
    storedState = JSON.parse(JSON.stringify(db.generateSeedData()));

    const fixtureDepartmentsById = new Map(
      (storedState.departments || []).map((department: any) => [
        department.id,
        department,
      ])
    );

    const fixtureProgrammesById = new Map(
      (storedState.programmes || []).map((programme: any) => [
        programme.id,
        programme,
      ])
    );

    for (const student of storedState.students || []) {
      if (!student.schoolId) {
        const programme = fixtureProgrammesById.get(student.programmeId);
        const department = fixtureDepartmentsById.get(student.departmentId);

        student.schoolId =
          programme?.schoolId || department?.schoolId || 'sch-agric';
      }
    }

    for (const invoice of storedState.invoices || []) {
      const title = String(invoice.title || '');

      if (
        !invoice.isConsolidatedGrouping &&
        (
          /consolidated\s+(college\s+)?fees/i.test(title) ||
          (/\bconsolidated\b/i.test(title) && /\bfees\b/i.test(title))
        )
      ) {
        invoice.isConsolidatedGrouping = true;
      }
    }

    await db.initializePersistentStore();

    const startingRevision = revision;
    writes.length = 0;

    // Queue two snapshots without awaiting between saveState calls.
    const first = {
      ...db.getState(),
      offlineQueueMarker: 'first',
    };

    const second = {
      ...db.getState(),
      offlineQueueMarker: 'second',
    };

    db.saveState(first);
    db.saveState(second);

    await db.flushPendingWrites();

    assert.equal(writes.length, 2);
    assert.equal(writes[0].offlineQueueMarker, 'first');
    assert.equal(writes[1].offlineQueueMarker, 'second');
    assert.equal(revision, startingRevision + 2);

    console.log('[PASS] Queued snapshots persisted in order.');
    console.log('[PASS] Revision incremented once per successful write.');
    console.log('[PASS] flushPendingWrites resolved after successful writes.');

    // Verify that a failed write is surfaced by flushPendingWrites.
    const beforeFailureRevision = revision;
    failNextUpdate = true;

    db.saveState({
      ...db.getState(),
      offlineQueueMarker: 'intentional-failure',
    });

    await assert.rejects(
      db.flushPendingWrites(),
      /PostgreSQL persistence failed/
    );

    assert.equal(revision, beforeFailureRevision);

    console.log('[PASS] Failed write is reported by flushPendingWrites.');

    // Reinitialize the mock-backed singleton to clear the failed queue.
    await db.initializePersistentStore();

    db.saveState({
      ...db.getState(),
      offlineQueueMarker: 'after-reinitialize',
    });

    await db.flushPendingWrites();

    assert.equal(
      storedState.offlineQueueMarker,
      'after-reinitialize'
    );

    console.log('[PASS] Reinitialization restores queue operation.');

    assert.ok(releasedClients >= 4);
    console.log('[PASS] Mock PostgreSQL clients are released.');

    console.log('\nAll offline persistence queue tests passed.');
  } finally {
    neon.setPgPoolOverrideForTesting(null);
  }
}

main().catch((error) => {
  console.error('\nOFFLINE PERSISTENCE TEST FAILED:', error);
  process.exitCode = 1;
});