import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const clearanceRoute = fs.readFileSync(path.join(root, 'server/routes/studentClearance.ts'), 'utf8');
const apiRoute = fs.readFileSync(path.join(root, 'server/routes/api.ts'), 'utf8');

assert.doesNotMatch(clearanceRoute, /POSTGRES_CLEARANCE_REPOSITORY_REQUIRED/,
  'the temporary blanket clearance guard must be removed after relational route integration');
assert.match(clearanceRoute, /postgresClearanceRepository\.findContextByUserId/);
assert.match(clearanceRoute, /postgresClearanceRepository\.saveClearanceRecord/);
assert.match(clearanceRoute, /createOrReusePostgresPaystackAttempt/);
assert.match(clearanceRoute, /function sendClearanceJson/);
assert.doesNotMatch(clearanceRoute, /const state = db\.getState\(\);/,
  'PostgreSQL route handlers must not initialize or read the process-local application state');
console.log('[PASS] PostgreSQL clearance routes use relational context, durable records, Paystack attempts and no global state fallback.');

const correctionRoute = apiRoute.indexOf("'/finance/students/:studentId/fee-items/:feeItemId/status-correction'");
assert.ok(correctionRoute >= 0, 'fee status correction route must exist');
const correctionStateRead = apiRoute.indexOf('const state = db.getState();', correctionRoute);
const correctionGuard = apiRoute.indexOf("db.getDatabaseAdapter() === 'postgres'", correctionRoute);
assert.ok(correctionGuard > correctionRoute && correctionGuard < correctionStateRead, 'PostgreSQL fee correction guard must run before reading legacy application state');
assert.ok(apiRoute.slice(correctionGuard, correctionStateRead).includes('POSTGRES_FEE_CORRECTION_REPOSITORY_REQUIRED'));
console.log('[PASS] PostgreSQL fee-status corrections fail closed before legacy state mutation.');

console.log('RESULT: PostgreSQL legacy-state fallback guard tests passed.');