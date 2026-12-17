const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const esbuild = require('esbuild');

const api = fs.readFileSync('server/routes/api.ts', 'utf8');
const acceptance = fs.readFileSync('server/services/acceptanceFee.ts', 'utf8');
const finance = fs.readFileSync('server/services/studentFinance.ts', 'utf8');

function pass(message) {
  console.log('[PASS] ' + message);
}

function extractFunction(source, name, file, globals = {}) {
  const pattern = new RegExp(
    `(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\s*\\(`
  );
  const match = pattern.exec(source);
  assert.ok(match, `Function ${name} not found in ${file}`);

  const start = match.index;
  // Find the parameter-list closing paren by paren-counting from the `(`
  const openParen = source.indexOf('(', start);
  let parenDepth = 0;
  let afterParen = -1;
  for (let i = openParen; i < source.length; i++) {
    if (source[i] === '(') parenDepth++;
    else if (source[i] === ')') {
      parenDepth--;
      if (parenDepth === 0) { afterParen = i + 1; break; }
    }
  }
  assert.ok(afterParen > 0, `Param list not closed: ${name}`);
  // Find the body-opening brace; skip a return-type `{ ... }` if present
  let openBrace = -1;
  for (let i = afterParen; i < source.length; i++) {
    if (source[i] !== '{') continue;
    // If the nearest non-space before `{` is `:`, it's a return-type brace
    let j = i - 1;
    while (j >= 0 && /\s/.test(source[j])) j--;
    if (source[j] === ':') {
      // Skip this return-type object literal
      let d = 1; i++;
      while (i < source.length && d > 0) {
        if (source[i] === '{') d++;
        else if (source[i] === '}') d--;
        i++;
      }
      i--; // let the for-loop ++ advance correctly
      continue;
    }
    openBrace = i;
    break;
  }
  assert.ok(openBrace >= 0, `Function body not found: ${name}`);

  let depth = 0;
  let quote = null;
  let escaped = false;
  let end = -1;

  for (let i = openBrace; i < source.length; i++) {
    const ch = source[i];

    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }

    if (ch === '{') depth++;
    if (ch === '}') {
      depth--;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }

  assert.ok(end > start, `Could not isolate function ${name}`);

  const isolated = source.slice(start, end) +
    '\nmodule.exports[' + JSON.stringify(name) + '] = ' + name + ';';
  const compiled = esbuild.transformSync(isolated, {
    loader: 'ts',
    format: 'cjs',
    target: 'es2022'
  }).code;

  const sandbox = {
    module: { exports: {} },
    exports: {},
    require: () => {
      throw new Error('Unexpected import in isolated test');
    }
  };
  sandbox.exports = sandbox.module.exports;
  Object.assign(sandbox, globals);

  vm.runInNewContext(compiled, sandbox, { timeout: 3000 });
  return sandbox.module.exports[name];
}

async function expectProviderUnavailable(fn, label) {
  const state = {
    transactions: [{ id: 'historic-1', status: 'VERIFIED' }],
    invoices: [{ id: 'invoice-1', status: 'UNPAID' }],
    students: [{ id: 'student-1' }]
  };
  const before = JSON.stringify(state);

  let error;
  try {
    await Promise.resolve().then(() => fn(state));
  } catch (err) {
    error = err;
  }

  assert.ok(error, `${label}: expected rejection`);
  assert.equal(error.statusCode, 503, `${label}: wrong status`);
  assert.equal(
    error.code,
    'PAYMENT_PROVIDER_NOT_CONFIGURED',
    `${label}: wrong error code`
  );
  assert.equal(JSON.stringify(state), before, `${label}: state changed`);
  pass(`${label}: rejected with 503 and no state mutation`);
}

(async () => {
  const middleware = api.match(
    /const paymentProviderUnavailable\s*=\s*\([\s\S]*?\n\};/
  );
  assert.ok(middleware, 'Payment-unavailable middleware not found');

  for (const field of [
    "code: 'PAYMENT_PROVIDER_NOT_CONFIGURED'",
    'paymentRecorded: false',
    'res.status(503)'
  ]) {
    assert.ok(middleware[0].includes(field), `Missing middleware field: ${field}`);
  }
  pass('Payment middleware response contract verified');

  for (const route of [
    '/finance/pay',
    '/finance/pay-acceptance',
    '/finance/pay-item',
    '/finance/pay-consolidated'
  ]) {
    const escaped = route.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = api.match(new RegExp(
      `apiRouter\\.post\\(['"]${escaped}['"],\\s*authenticateToken,\\s*paymentProviderUnavailable`,
      'g'
    ));
    assert.equal(match?.length, 1, `${route} is not guarded exactly once`);
    pass(`${route}: payment-provider guard registered`);
  }

  const resolveFee = extractFunction(
    acceptance, 'resolveAcceptanceFeeAmount',
    'server/services/acceptanceFee.ts'
  );

  assert.equal(resolveFee({ settings: { acceptanceFee: 2500 } }), 2500);
  pass('Acceptance resolver accepts a valid CMS fee');

  assert.throws(
    () => resolveFee({ settings: {}, feeSchedules: [] }),
    /CMS_CONFIG_MISSING: acceptanceFee/
  );
  pass('Acceptance resolver refuses to invent a missing fee');

  assert.equal(
    resolveFee(
      {
        settings: {},
        feeSchedules: [{
          category: 'acceptance',
          amount: 3000,
          programmeId: 'prog-test'
        }]
      },
      {
        programmeId: 'prog-test',
        level: 'ND1',
        sessionAdmitted: '2026/2027'
      }
    ),
    3000
  );
  pass('Acceptance resolver uses a valid fee schedule');

  for (const name of [
    'settleStudentAcceptanceFeeMock',
    'payIndividualFeeItem',
    'payConsolidatedOutstanding'
  ]) {
    const source = name === 'settleStudentAcceptanceFeeMock'
      ? acceptance
      : finance;
    const file = name === 'settleStudentAcceptanceFeeMock'
      ? 'server/services/acceptanceFee.ts'
      : 'server/services/studentFinance.ts';

    const globals = name === 'settleStudentAcceptanceFeeMock'
      ? {}
      : {
          paymentProviderUnavailableError: () => {
            const error = new Error(
              'Online payment settlement is disabled until verified payment-provider integration is configured.'
            );
            error.statusCode = 503;
            error.code = 'PAYMENT_PROVIDER_NOT_CONFIGURED';
            return error;
          }
        };

    const fn = extractFunction(source, name, file, globals);
    await expectProviderUnavailable(fn, name);
  }

  console.log('\nALL OFFLINE PAYMENT SAFETY TESTS PASSED.');
})().catch(err => {
  console.error('\n[FAIL]', err.stack || err);
  process.exitCode = 1;
});
