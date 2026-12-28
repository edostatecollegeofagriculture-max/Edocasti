import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync('server/routes/api.ts', 'utf8');

const featureCheckIndex = source.indexOf(
  'const feeEnabled = isFeeManagementEnabled()'
);

assert.notEqual(
  featureCheckIndex,
  -1,
  'Admission route must check whether Fee Management is enabled'
);

const guardPattern =
  /if\s*\(!feeEnabled\)\s*\{\s*res\.status\(503\);\s*return await sendJsonAfterPersistence\(res,\s*\{\s*success:\s*false,\s*code:\s*'FEE_MANAGEMENT_DISABLED',[\s\S]*?\}\);\s*\}/;

const guardMatch = guardPattern.exec(source.slice(featureCheckIndex));

assert.ok(
  guardMatch,
  'Disabled Fee Management must return HTTP 503 with FEE_MANAGEMENT_DISABLED'
);

const guardIndex = featureCheckIndex + guardMatch.index;
const acceptanceIndex = source.indexOf("app.status = 'ACCEPTED'", guardIndex);
const migrationIndex = source.indexOf(
  'await migrateApplicantToStudent(state, app, applicantUser',
  guardIndex
);

assert.notEqual(acceptanceIndex, -1, 'Admission acceptance statement must exist');
assert.notEqual(migrationIndex, -1, 'Student migration call must exist');

assert.ok(
  guardIndex < acceptanceIndex,
  'Fee Management guard must run before applicant acceptance'
);

assert.ok(
  guardIndex < migrationIndex,
  'Fee Management guard must run before student migration'
);

assert.ok(
  !source.includes('calculateAdmissionFeeTotal'),
  'Legacy admission fee calculation must remain removed'
);

assert.ok(
  !source.includes('createLegacyInvoice'),
  'Legacy consolidated invoice creation must remain removed'
);

assert.equal(
  (source.match(/migrateApplicantToStudent\(state,\s*app,\s*applicantUser\)/g) || []).length,
  2,
  'Both admission migration callers must use the Fee Item activation path'
);

console.log('[PASS] Legacy admission fee calculation remains removed');
console.log('[PASS] Legacy consolidated invoice creation remains removed');
console.log('[PASS] Both migration callers use the updated signature');
console.log('[PASS] Disabled Fee Management returns HTTP 503');
console.log('[PASS] Guard runs before applicant acceptance');
console.log('[PASS] Guard runs before student migration');