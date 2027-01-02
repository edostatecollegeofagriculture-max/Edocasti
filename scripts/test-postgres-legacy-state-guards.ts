import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const clearanceRoute = fs.readFileSync(path.join(root, 'server/routes/studentClearance.ts'), 'utf8');
const apiRoute = fs.readFileSync(path.join(root, 'server/routes/api.ts'), 'utf8');

const clearanceGuard = clearanceRoute.indexOf('studentClearanceRouter.use((req, res, next) =>');
const endpointIndexes = [clearanceRoute.indexOf('studentClearanceRouter.post('), clearanceRoute.indexOf('studentClearanceRouter.get(')].filter((index) => index >= 0);
assert.ok(clearanceGuard >= 0, 'clearance router must have a PostgreSQL state-fallback guard');
assert.ok(endpointIndexes.length > 0 && Math.min(...endpointIndexes) > clearanceGuard, 'clearance guard must run before every clearance endpoint');
assert.ok(clearanceRoute.slice(clearanceGuard, Math.min(...endpointIndexes)).includes("getDatabaseAdapter() !== 'postgres'"));
assert.ok(clearanceRoute.slice(clearanceGuard, Math.min(...endpointIndexes)).includes('POSTGRES_CLEARANCE_REPOSITORY_REQUIRED'));
console.log('[PASS] PostgreSQL clearance requests fail closed before state-backed route handlers.');

const correctionRoute = apiRoute.indexOf("'/finance/students/:studentId/fee-items/:feeItemId/status-correction'");
assert.ok(correctionRoute >= 0, 'fee status correction route must exist');
const correctionStateRead = apiRoute.indexOf('const state = db.getState();', correctionRoute);
const correctionGuard = apiRoute.indexOf("db.getDatabaseAdapter() === 'postgres'", correctionRoute);
assert.ok(correctionGuard > correctionRoute && correctionGuard < correctionStateRead, 'PostgreSQL fee correction guard must run before reading legacy application state');
assert.ok(apiRoute.slice(correctionGuard, correctionStateRead).includes('POSTGRES_FEE_CORRECTION_REPOSITORY_REQUIRED'));
console.log('[PASS] PostgreSQL fee-status corrections fail closed before legacy state mutation.');

console.log('RESULT: PostgreSQL legacy-state fallback guard tests passed.');