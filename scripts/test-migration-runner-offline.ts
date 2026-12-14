import assert from 'node:assert/strict';

process.env.DATABASE_URL = '';
process.env.EDOCASTI_EXPECTED_DATABASE_NAME = 'ecasti_offline_mock_db';
process.env.EDOCASTI_MIGRATIONS_DRY_RUN = 'true';

type Scenario = {
  invalidColumn?: boolean;
  missingConstraint?: boolean;
  extraConstraint?: boolean;
  tableAbsent?: boolean;
};

let scenario: Scenario = {};
const statements: string[] = [];

const validColumns = [
  {
    column_name: 'singleton_id',
    data_type: 'smallint',
    not_null: true,
    default_expression: null,
  },
  {
    column_name: 'state',
    data_type: 'jsonb',
    not_null: true,
    default_expression: null,
  },
  {
    column_name: 'revision',
    data_type: 'bigint',
    not_null: true,
    default_expression: '1',
  },
  {
    column_name: 'updated_at',
    data_type: 'timestamp with time zone',
    not_null: true,
    default_expression: 'now()',
  },
];

const validConstraints = [
  {
    constraint_type: 'p',
    definition: 'PRIMARY KEY (singleton_id)',
  },
  {
    constraint_type: 'c',
    definition: 'CHECK ((singleton_id = 1))',
  },
  {
    constraint_type: 'c',
    definition: 'CHECK ((revision > 0))',
  },
];

const mockPool = {
  // Offline-only implementation required by PgPoolLike.
  async query(_sql: string, _params?: any[]) {
    return { rows: [], rowCount: 0 };
  },

  async connect() {
    return {
      async query(sql: string, params?: any[]) {
        statements.push(sql);

        const normalized = sql.toLowerCase().replace(/\s+/g, ' ').trim();

        // Database identity check performed by getPgClient().
        if (normalized.includes('current_database()')) {
          return {
            rows: [{ database_name: 'ecasti_offline_mock_db' }],
          };
        }

        // Migration ledger is deliberately absent.
        if (normalized.includes('information_schema.tables')) {
          const table = params?.[0];

          return {
            rows:
              table === 'ecasti_application_state' && !scenario.tableAbsent
                ? [{ exists: true }]
                : [],
          };
        }

        // Structural inspection of migration 011.
        if (normalized.includes('from pg_attribute')) {
          const columns = validColumns.map((column) => ({ ...column }));

          if (scenario.invalidColumn) {
            columns[0].data_type = 'integer';
          }

          return { rows: columns };
        }

        if (normalized.includes('from pg_constraint')) {
          const constraints = validConstraints.map((constraint) => ({
            ...constraint,
          }));

          if (scenario.missingConstraint) {
            constraints.pop();
          }

          if (scenario.extraConstraint) {
            constraints.push({
              constraint_type: 'u',
              definition: 'UNIQUE (revision)',
            });
          }

          return { rows: constraints };
        }

        // The runner should not need any other query in this dry-run setup.
        if (normalized.includes('information_schema.columns')) {
          return { rows: [] };
        }

        throw new Error(
          `Unexpected SQL in offline mock: ${sql}`
        );
      },

      release() {
        // No real connection exists.
      },
    };
  },
};

async function main() {
  const neon = await import('../server/neon');

  neon.setPgPoolOverrideForTesting(mockPool);

  // Import only after the dry-run environment variable is configured.
  const migrations = await import('../server/services/migrations');

  const originalLog = console.log;
  const originalWarn = console.warn;

  async function runScenario(
    name: string,
    input: Scenario,
    expectedMessage: string,
    expectedError?: string
  ) {
    scenario = input;
    statements.length = 0;

    const output: string[] = [];

    console.log = (...args: any[]) => {
      output.push(args.map(String).join(' '));
    };

    console.warn = (...args: any[]) => {
      output.push(args.map(String).join(' '));
    };

    try {
      let failure: unknown;

      try {
        await migrations.runPendingMigrations();
      } catch (error) {
        failure = error;
      }

      const combined = output.join('\n');

      if (expectedError) {
        assert.ok(
          failure instanceof Error &&
            failure.message.includes(expectedError),
          `${name}: expected failure containing "${expectedError}", received "${String(failure)}".`
        );
      } else {
        assert.equal(
          failure,
          undefined,
          `${name}: unexpected migration-runner failure: ${String(failure)}`
        );

        assert.ok(
          combined.includes(expectedMessage),
          `${name}: expected output to include "${expectedMessage}".\n${combined}`
        );
      }

      // No persistent writes, DDL, or transaction commands are permitted.
      const forbidden = statements.filter((sql) =>
        /\b(create|alter|drop|insert|update|delete|truncate|begin|commit|rollback)\b/i.test(sql)
      );

      assert.deepEqual(
        forbidden,
        [],
        `${name}: dry-run issued a write or transaction statement`
      );

      originalLog(`[PASS] ${name}`);
    } finally {
      console.log = originalLog;
      console.warn = originalWarn;
    }
  }

  try {
    await runScenario(
      'Valid application-state schema',
      {},
      'would backfill 011_staging_durable_application_state'
    );

    await runScenario(
      'Absent application-state table remains pending',
      { tableAbsent: true },
      'would apply 011_staging_durable_application_state'
    );

    await runScenario(
      'Invalid column type fails closed',
      { invalidColumn: true },
      '',
      'existing ecasti_application_state table has an invalid schema'
    );

    await runScenario(
      'Missing required constraint fails closed',
      { missingConstraint: true },
      '',
      'existing ecasti_application_state table has an invalid schema'
    );

    await runScenario(
      'Unexpected additional constraint fails closed',
      { extraConstraint: true },
      '',
      'existing ecasti_application_state table has an invalid schema'
    );

    originalLog('\nAll offline migration-runner checks passed.');
  } finally {
    neon.setPgPoolOverrideForTesting(null);
  }
}

main().catch((error) => {
  console.error('\nOFFLINE MIGRATION TEST FAILED:', error);
  process.exitCode = 1;
});