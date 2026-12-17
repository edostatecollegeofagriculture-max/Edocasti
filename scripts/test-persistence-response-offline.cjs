const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function createMockResponse() {
  const calls = [];
  const response = {
    statusCode: 200,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      calls.push({ statusCode: this.statusCode, body });
      return this;
    },
  };
  return { response, calls };
}

async function main() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edocasti-persistence-response-'));
  const stateFile = path.join(tempDir, 'state.json');
  fs.writeFileSync(stateFile, JSON.stringify({ users: [], auditLogs: [] }), 'utf8');

  process.env.EDOCASTI_DATABASE_ADAPTER = 'json';
  process.env.EDOCASTI_DATA_FILE = stateFile;
  process.env.EDOCASTI_READ_ONLY_DATA = 'false';

  const { db } = await import('../server/db.ts');
  const { sendJsonAfterPersistence } = await import('../server/routes/persistenceResponse.ts');
  const originalFlush = db.flushPendingWrites;
  const originalPrivateState = {
    usePostgresState: db.usePostgresState,
    useMysqlState: db.useMysqlState,
    useSqliteState: db.useSqliteState,
    useJsonState: db.useJsonState,
    state: db.state,
    postgresStateReady: db.postgresStateReady,
    postgresWriteError: db.postgresWriteError,
    postgresWriteQueue: db.postgresWriteQueue,
    postgresRevision: db.postgresRevision,
    persistStateToPostgres: db.persistStateToPostgres,
    mysqlStateReady: db.mysqlStateReady,
    mysqlWriteError: db.mysqlWriteError,
    mysqlWriteQueue: db.mysqlWriteQueue,
    mysqlRevision: db.mysqlRevision,
    mysqlStateStore: db.mysqlStateStore,
    persistStateToMysql: db.persistStateToMysql,
    saveState: db.saveState,
  };

  try {
    let releaseFlush;
    const pendingFlush = new Promise((resolve) => {
      releaseFlush = resolve;
    });
    db.flushPendingWrites = () => pendingFlush;
    const { response, calls } = createMockResponse();
    let settled = false;
    const resultPromise = sendJsonAfterPersistence(response, { success: true }).then(() => {
      settled = true;
    });

    await Promise.resolve();
    assert.equal(settled, false, 'success response was returned before persistence completed');
    releaseFlush();
    await resultPromise;
    assert.deepEqual(calls, [{ statusCode: 200, body: { success: true } }]);

    db.flushPendingWrites = async () => {
      throw new Error('forced persistence failure');
    };
    const failureResponse = createMockResponse();
    const originalConsoleError = console.error;
    console.error = () => {};
    let failureResult;
    try {
      failureResult = await sendJsonAfterPersistence(
        failureResponse.response,
        { success: true }
      );
    } finally {
      console.error = originalConsoleError;
    }
    assert.equal(failureResult, failureResponse.response);
    assert.deepEqual(failureResponse.calls, [
      {
        statusCode: 503,
        body: {
          success: false,
          message:
            'The operation could not be confirmed as persisted. Please check the current record before retrying.',
        },
      },
    ]);

    let flushCalled = false;
    db.flushPendingWrites = async () => {
      flushCalled = true;
    };
    const validationResponse = createMockResponse();
    validationResponse.response.status(400);
    await sendJsonAfterPersistence(validationResponse.response, {
      success: false,
      message: 'Invalid request',
    });
    assert.equal(flushCalled, false, 'validation response should not await persistence');
    assert.deepEqual(validationResponse.calls, [
      {
        statusCode: 400,
        body: { success: false, message: 'Invalid request' },
      },
    ]);

        // Audited login errors must wait for persistence before responding.
    let releaseErrorFlush;
    let auditedErrorSettled = false;

    db.flushPendingWrites = () => new Promise((resolve) => {
      releaseErrorFlush = resolve;
    });

    const auditedErrorResponse = createMockResponse();
    auditedErrorResponse.response.status(401);

    const auditedErrorPromise = sendJsonAfterPersistence(
      auditedErrorResponse.response,
      { success: false, message: 'Invalid email or password.' },
      undefined,
      { persistOnError: true }
    ).then(() => {
      auditedErrorSettled = true;
    });

    await Promise.resolve();
    assert.equal(
      auditedErrorSettled,
      false,
      'audited error response was returned before persistence completed'
    );

    releaseErrorFlush();
    await auditedErrorPromise;

    assert.deepEqual(auditedErrorResponse.calls, [
      {
        statusCode: 401,
        body: { success: false, message: 'Invalid email or password.' },
      },
    ]);

    // Persistence failure must withhold the audited error response.
    db.flushPendingWrites = async () => {
      throw new Error('forced audited-error persistence failure');
    };

    const auditedFailureResponse = createMockResponse();
    auditedFailureResponse.response.status(401);

    const previousConsoleError = console.error;
    console.error = () => {};

    try {
      await sendJsonAfterPersistence(
        auditedFailureResponse.response,
        { success: false, message: 'Invalid email or password.' },
        undefined,
        { persistOnError: true }
      );
    } finally {
      console.error = previousConsoleError;
    }

    assert.deepEqual(auditedFailureResponse.calls, [
      {
        statusCode: 503,
        body: {
          success: false,
          message:
            'The operation could not be confirmed as persisted. Please check the current record before retrying.',
        },
      },
    ]);

    // Verify all three audited login failure branches opt in.
    const apiSource = fs.readFileSync('server/routes/api.ts', 'utf8');
    const loginSource = apiSource.match(
      /apiRouter\.post\('\/auth\/login'[\s\S]*?\n\}\);/
    );

    assert.ok(loginSource, 'login route source was not found');
    assert.equal(
      (loginSource[0].match(/persistOnError:\s*true/g) || []).length,
      3,
      'all three audited login failures must opt into persistence'
    );
db.flushPendingWrites = originalFlush;
    db.usePostgresState = true;
    db.useMysqlState = false;
    db.useSqliteState = false;
    db.useJsonState = false;
    db.postgresStateReady = true;
    db.postgresWriteError = null;
    db.postgresWriteQueue = Promise.resolve();
    db.postgresRevision = 1;
    db.state = { counter: 0 };
    const postgresSnapshots = [];
    db.persistStateToPostgres = async (snapshot) => {
      postgresSnapshots.push(JSON.parse(snapshot));
    };

    db.state.counter = 1;
    db.saveState();
    db.state.counter = 2;
    db.saveState();
    await db.flushPendingWrites();
    assert.deepEqual(
      postgresSnapshots.map((snapshot) => snapshot.counter),
      [1, 2],
      'serialized snapshots were not persisted in mutation order'
    );

    db.postgresStateReady = true;
    db.postgresWriteError = null;
    db.postgresWriteQueue = Promise.resolve();
    db.persistStateToPostgres = async () => {
      throw new Error('forced queue failure');
    };
    db.state.counter = 3;
    db.saveState();
    await assert.rejects(
      db.flushPendingWrites(),
      /PostgreSQL persistence failed/,
      'queue failure did not remain fail-closed'
    );
    assert.equal(db.postgresStateReady, false);
    assert.throws(
      () => db.getState(),
      /Durable application state is unavailable/,
      'failed persistence state remained readable'
    );

    db.usePostgresState = false;
    db.useMysqlState = true;
    db.mysqlStateReady = true;
    db.mysqlWriteError = null;
    db.mysqlWriteQueue = Promise.resolve();
    db.mysqlRevision = 7;
    const mysqlCalls = [];
    db.mysqlStateStore = {
      save: async (state, expectedRevision) => {
        mysqlCalls.push({ state, expectedRevision });
        return expectedRevision + 1;
      },
    };
    db.state = { counter: 4 };
    db.saveState();
    await db.flushPendingWrites();
    assert.deepEqual(mysqlCalls, [{ state: { counter: 4 }, expectedRevision: 7 }]);

    const dbSource = fs.readFileSync('server/db.ts', 'utf8');
    const mysqlSource = fs.readFileSync(
      'server/persistence/mysqlStateStore.ts',
      'utf8'
    );
    assert.ok(dbSource.includes('AND revision = $2'));
    assert.ok(dbSource.includes('RETURNING revision'));
    assert.ok(mysqlSource.includes('AND revision = ?'));
    assert.ok(mysqlSource.includes('affectedRows'));

    db.usePostgresState = false;
    db.useMysqlState = false;
    db.useSqliteState = false;
    db.useJsonState = true;
    db.state = { auditLogs: [] };
    let saveStateCalls = 0;
    db.saveState = () => {
      saveStateCalls += 1;
    };
    db.logAudit({
      action: 'TEST_AUDIT',
      resource: 'TEST',
      details: { value: 1 },
    });
    assert.equal(saveStateCalls, 1);
    assert.equal(db.state.auditLogs[0].action, 'TEST_AUDIT');

    const routeFiles = [
      'server/routes/api.ts',
      'server/routes/progression.ts',
      'server/routes/documentsV2.ts',
    ];
    for (const file of routeFiles) {
      const source = fs.readFileSync(file, 'utf8');
      assert.ok(source.includes('sendJsonAfterPersistence'), `${file} is missing persistence helper usage`);
    }

    console.log('[PASS] successful response waits for persistence');
    console.log('[PASS] failed persistence returns 503 and no success response');
    console.log('[PASS] validation responses do not await persistence');
    console.log('[PASS] audited error responses wait for persistence');
    console.log('[PASS] audited error persistence failure returns 503');
    console.log('[PASS] login audited failure branches opt into persistence');
    console.log('[PASS] affected routers use route-level persistence helper');
    console.log('[PASS] serialized snapshots preserve mutation order');
    console.log('[PASS] queue failure remains fail-closed');
    console.log('[PASS] MySQL optimistic revision save remains correct');
    console.log('[PASS] PostgreSQL/MySQL revision guards remain present');
    console.log('[PASS] audit entries are added before their state save');
  } finally {
    db.flushPendingWrites = originalFlush;
    db.usePostgresState = originalPrivateState.usePostgresState;
    db.useMysqlState = originalPrivateState.useMysqlState;
    db.useSqliteState = originalPrivateState.useSqliteState;
    db.useJsonState = originalPrivateState.useJsonState;
    db.state = originalPrivateState.state;
    db.postgresStateReady = originalPrivateState.postgresStateReady;
    db.postgresWriteError = originalPrivateState.postgresWriteError;
    db.postgresWriteQueue = originalPrivateState.postgresWriteQueue;
    db.postgresRevision = originalPrivateState.postgresRevision;
    db.persistStateToPostgres = originalPrivateState.persistStateToPostgres;
    db.mysqlStateReady = originalPrivateState.mysqlStateReady;
    db.mysqlWriteError = originalPrivateState.mysqlWriteError;
    db.mysqlWriteQueue = originalPrivateState.mysqlWriteQueue;
    db.mysqlRevision = originalPrivateState.mysqlRevision;
    db.mysqlStateStore = originalPrivateState.mysqlStateStore;
    db.persistStateToMysql = originalPrivateState.persistStateToMysql;
    db.saveState = originalPrivateState.saveState;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
