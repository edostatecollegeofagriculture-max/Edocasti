import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const tsxCli = require.resolve('tsx/cli');

const projectRoot = process.cwd();
const sourceScript = path.join(
  projectRoot,
  'scripts',
  'migrate-json-to-postgres-state.ts'
);

const fakePg = String.raw`
const fs = require('node:fs');

class Client {
  constructor() {
    this.connected = false;
    this.state = null;
    this.revision = 0;
  }

  async connect() {
    this.connected = true;
    record({ type: 'connect' });
  }

  async end() {
    record({ type: 'end' });
  }

  async query(sql, params = []) {
    const normalized = String(sql).replace(/\s+/g, ' ').trim();
    record({ type: 'query', sql: normalized });

    if (process.env.MOCK_FAIL_SQL &&
        normalized.toUpperCase().includes(process.env.MOCK_FAIL_SQL.toUpperCase())) {
      throw new Error('Intentional mocked SQL failure');
    }

    if (normalized.includes('current_database()')) {
      return {
        rows: [{ database_name: process.env.MOCK_DATABASE || 'ecasti_staging_db' }],
        rowCount: 1
      };
    }

    if (normalized.includes('information_schema.tables')) {
      return {
        rows: [{ exists: process.env.MOCK_TABLE_EXISTS === 'true' }],
        rowCount: 1
      };
    }

    if (normalized.startsWith('SELECT revision, updated_at')) {
      const exists = process.env.MOCK_ROW_EXISTS === 'true';
      return {
        rows: exists ? [{ revision: 7, updated_at: '2026-01-01' }] : [],
        rowCount: exists ? 1 : 0
      };
    }

    if (normalized.startsWith('BEGIN')) return { rows: [], rowCount: 0 };
    if (normalized.startsWith('COMMIT')) return { rows: [], rowCount: 0 };
    if (normalized.startsWith('ROLLBACK')) return { rows: [], rowCount: 0 };
    if (normalized.startsWith('CREATE TABLE')) return { rows: [], rowCount: 0 };

    if (normalized.startsWith('INSERT') || normalized.startsWith('UPDATE')) {
      this.state = JSON.parse(params[0]);
      this.revision = normalized.startsWith('UPDATE') ? 8 : 1;
      return {
        rows: [{ revision: String(this.revision) }],
        rowCount: 1
      };
    }

    if (normalized.startsWith('SELECT state, revision')) {
      return {
        rows: [{ state: this.state, revision: String(this.revision) }],
        rowCount: 1
      };
    }

    throw new Error('Unexpected mocked SQL: ' + normalized);
  }
}

function record(entry) {
  const file = process.env.MOCK_QUERY_LOG;
  const entries = fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file, 'utf8'))
    : [];
  entries.push(entry);
  fs.writeFileSync(file, JSON.stringify(entries, null, 2));
}

module.exports = { Client };
`;

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function readLog(file: string): any[] {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function runCase(
  name: string,
  options: {
    args?: string[];
    expectedDatabase?: string;
    actualDatabase?: string;
    tableExists?: boolean;
    rowExists?: boolean;
    failSql?: string;
    expectedExit: number;
  }
): { log: any[]; output: string } {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ecasti-json-offline-'));

  try {
    const scriptDir = path.join(temp, 'scripts');
    const pgDir = path.join(temp, 'node_modules', 'pg');
    const dataDir = path.join(temp, 'data');

    fs.mkdirSync(scriptDir, { recursive: true });
    fs.mkdirSync(pgDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });

    fs.copyFileSync(sourceScript, path.join(scriptDir, 'migration.ts'));

    fs.writeFileSync(
      path.join(pgDir, 'package.json'),
      JSON.stringify({ name: 'pg', version: '0.0.0-mock', main: 'index.js' })
    );
    fs.writeFileSync(path.join(pgDir, 'index.js'), fakePg);

    const sourceState = {
      students: [{ id: 'student-test-1' }],
      courses: [{ id: 'course-test-1' }],
      settings: { institution: 'Offline Test' }
    };

    fs.writeFileSync(
      path.join(dataDir, 'edocasti_db.json'),
      JSON.stringify(sourceState)
    );

    const logPath = path.join(temp, 'queries.json');
    fs.writeFileSync(logPath, '[]');

    const env = {
      ...process.env,
      NODE_ENV: 'test',
      EDOCASTI_EXPECTED_DATABASE_NAME:
        options.expectedDatabase ?? 'ecasti_staging_db',
      EDOCASTI_LOCAL_DATABASE_URL: 'postgres://mock.invalid/mock',
      DATABASE_URL: '',
      MOCK_DATABASE: options.actualDatabase ?? 'ecasti_staging_db',
      MOCK_TABLE_EXISTS: String(options.tableExists ?? false),
      MOCK_ROW_EXISTS: String(options.rowExists ?? false),
      MOCK_QUERY_LOG: logPath
    };

    delete (env as any).MOCK_FAIL_SQL;
    if (options.failSql) {
      env.MOCK_FAIL_SQL = options.failSql;
    }

    const commandArgs = [
      tsxCli,
      path.join(scriptDir, 'migration.ts'),
      ...(options.args ?? [])
    ];

    const result = spawnSync(process.execPath, commandArgs, {
      cwd: temp,
      env,
      encoding: 'utf8',
      shell: false
    });

    const log = readLog(logPath);
    const output = (result.stdout || '') + (result.stderr || '');

    assert(
      result.status === options.expectedExit,
      `${name}: expected exit ${options.expectedExit}, got ${result.status}.\n${output}`
    );

    return { log, output };
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

function hasWriteSql(log: any[]): boolean {
  return log.some(entry => {
    if (entry.type !== 'query') return false;
    const sql = String(entry.sql).toUpperCase();
    return /\b(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|TRUNCATE|BEGIN|COMMIT)\b/.test(sql);
  });
}

function hasQuery(log: any[], prefix: string): boolean {
  return log.some(entry =>
    entry.type === 'query' &&
    String(entry.sql).toUpperCase().startsWith(prefix.toUpperCase())
  );
}

function pass(name: string): void {
  console.log('[PASS] ' + name);
}

function main(): void {
  assert(
    fs.existsSync(sourceScript),
    'Migration source script does not exist.'
  );

  // 1. Missing expected identity must fail before connecting.
  const missingIdentity = runCase('Missing expected identity', {
    expectedDatabase: '',
    expectedExit: 1
  });
  assert(!missingIdentity.log.some(x => x.type === 'connect'), 'Connected without expected identity.');
  pass('Missing expected database rejected before connection');

  // 2. Unapproved expected database must fail before connecting.
  const unapproved = runCase('Unapproved expected identity', {
    expectedDatabase: 'production_database',
    expectedExit: 1
  });
  assert(!unapproved.log.some(x => x.type === 'connect'), 'Connected with unapproved identity.');
  pass('Unapproved expected database rejected before connection');

  // 3. Actual database mismatch must not inspect application state.
  const mismatch = runCase('Database mismatch', {
    actualDatabase: 'wrong_database',
    expectedExit: 1
  });
  assert(!hasQuery(mismatch.log, 'SELECT EXISTS'), 'Inspected application table after identity mismatch.');
  pass('Database identity mismatch rejected before state inspection');

  // 4. Dry-run without a table must remain read-only.
  const dryMissing = runCase('Dry-run missing table', {
    expectedExit: 0
  });
  assert(!hasWriteSql(dryMissing.log), 'Dry-run issued a write or transaction statement.');
  assert(dryMissing.output.includes('DRY-RUN: READ ONLY'), 'Dry-run confirmation missing.');
  pass('Dry-run with absent table issued no writes');

  // 5. Dry-run with existing row must remain read-only.
  const dryExisting = runCase('Dry-run existing row', {
    tableExists: true,
    rowExists: true,
    expectedExit: 1
  });
  assert(!hasWriteSql(dryExisting.log), 'Existing-row dry-run issued a write.');
  assert(hasQuery(dryExisting.log, 'SELECT revision'), 'Existing row was not inspected.');
  assert(
    dryExisting.output.includes('State row already exists'),
    'Existing-row dry-run did not report the overwrite protection.'
  );
  pass('Dry-run refuses existing row without performing writes');

  // 6. Existing row must not be overwritten without --replace.
  const protectedRow = runCase('Existing row protection', {
    args: ['--apply'],
    tableExists: true,
    rowExists: true,
    expectedExit: 1
  });
  assert(hasQuery(protectedRow.log, 'ROLLBACK'), 'Existing row refusal did not roll back.');
  assert(!hasQuery(protectedRow.log, 'UPDATE'), 'Existing row was updated without --replace.');
  pass('Existing row protected without --replace');

  // 7. Successful apply must use mock SQL and verify stored JSON.
  const applied = runCase('Mock apply', {
    args: ['--apply'],
    expectedExit: 0
  });
  assert(hasQuery(applied.log, 'BEGIN'), 'Apply did not begin a transaction.');
  assert(hasQuery(applied.log, 'INSERT'), 'Apply did not insert the state row.');
  assert(hasQuery(applied.log, 'COMMIT'), 'Apply did not commit.');
  assert(applied.log.some(x => x.type === 'end'), 'Client was not closed.');
  assert(applied.output.includes('MIGRATION_COMPLETE'), 'Apply did not report completion.');
  pass('Mock apply verified state and committed');

  // 8. Write failure must roll back and close the client.
  const failedApply = runCase('Mock write failure', {
    args: ['--apply'],
    failSql: 'INSERT',
    expectedExit: 1
  });
  assert(hasQuery(failedApply.log, 'ROLLBACK'), 'Failed apply did not roll back.');
  assert(failedApply.log.some(x => x.type === 'end'), 'Client was not closed after failure.');
  pass('Mock write failure rolled back and closed client');

  console.log('\nAll offline JSON migration checks passed.');
}

try {
  main();
} catch (error) {
  console.error('\nOFFLINE JSON MIGRATION TEST FAILED:', error);
  process.exitCode = 1;
}