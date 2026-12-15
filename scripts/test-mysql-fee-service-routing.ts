import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync('server/services/fees.ts', 'utf8');
const routes = fs.readFileSync('server/routes/fees.ts', 'utf8');
const apiRoutes = fs.readFileSync('server/routes/api.ts', 'utf8');

function functionBody(name: string): string {
  const start = source.indexOf(`export async function ${name}`);
  assert.notEqual(start, -1, `Missing exported service function: ${name}`);
  const next = source.indexOf('\nexport async function ', start + 1);
  return source.slice(start, next === -1 ? source.length : next);
}

for (const name of [
  'listFeeCatalogItems',
  'createFeeCatalogItem',
  'updateFeeCatalogItem',
  'designateFeeCatalogItem',
  'resolveDesignatedDocumentFee',
  'deleteFeeCatalogItem',
  'listProgramFeeSchedules',
  'getProgramFeeSchedule',
  'createProgramFeeSchedule',
  'addFeeScheduleItem',
  'updateFeeScheduleItem',
  'removeFeeScheduleItem',
  'cloneProgramFeeSchedule',
  'publishProgramFeeSchedule',
  'unpublishProgramFeeSchedule',
  'setFeeScheduleActive',
  'getStudentFeesPg',
  'getStudentPaymentHistoryPg',
  'recordFeePayment',
  'generateStudentFeeObligations',
  'activateAdmissionFeeObligations',
  'listRetryableAdmissionFeeActivations',
]) {
  const body = functionBody(name);
  const mysqlDispatch = body.indexOf("db.getDatabaseAdapter() === 'mysql'");
  const postgresAccess = body.indexOf('getPgClient()');
  assert.notEqual(mysqlDispatch, -1, `${name} must have an explicit MySQL implementation route`);
  assert.ok(
    postgresAccess === -1 || mysqlDispatch < postgresAccess,
    `${name} must dispatch to MySQL before attempting to acquire a PostgreSQL client`
  );
}

const activation = functionBody('activateAdmissionFeeObligations');
assert.match(activation, /return activateMysqlAdmissionFeeObligations/);
assert.ok(
  activation.indexOf("db.getDatabaseAdapter() === 'mysql'") < activation.indexOf('getPgClient()'),
  'MySQL admission activation must not require PostgreSQL advisory locks'
);

assert.match(routes, /authenticateToken\(req, res, \(\) => \{/);
assert.match(routes, /FEE_MANAGEMENT_ENABLED !== 'true'/);
assert.match(routes, /FEE_MANAGEMENT_DISABLED/);
assert.match(apiRoutes, /if \(!app\.feeActivationRequiredAt \|\| !isFeeManagementEnabled\(\)\) return true;/);

console.log('MySQL fee service routing and disabled-feature guard checks passed.');
