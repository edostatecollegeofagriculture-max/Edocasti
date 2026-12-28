import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync("server/routes/api.ts", "utf8");

function getRouteSection(pattern: RegExp): string {
  const match = pattern.exec(source);
  assert.ok(match, `Route not found: ${pattern}`);

  const start = match.index;
  const nextRoute = source.indexOf("\napiRouter.", start + match[0].length);
  return source.slice(start, nextRoute === -1 ? source.length : nextRoute);
}

const guardStart = source.indexOf("function rejectLegacyFinanceMutationOnMysql");
assert.notEqual(guardStart, -1, "Legacy fee mutation guard not found");

const guardEnd = source.indexOf("\n}", guardStart);
assert.notEqual(guardEnd, -1, "Could not locate the end of the guard");

const guard = source.slice(guardStart, guardEnd);

assert.match(guard, /res\.status\(409\)/);
assert.match(guard, /AUTHORITATIVE_FEE_LEDGER_REQUIRED/);
assert.doesNotMatch(guard, /getDatabaseAdapter|!==\s*['"]mysql['"]/);

const getRoute = getRouteSection(/apiRouter\.get\(\s*['"]\/finance\/fee-schedules['"]/);
assert.match(getRoute, /feeSchedules:\s*db\.getState\(\)\.feeSchedules\s*\|\|\s*\[\]/);
assert.doesNotMatch(getRoute, /rejectLegacyFinanceMutationOnMysql/);

const postRoute = getRouteSection(/apiRouter\.post\(\s*['"]\/finance\/fee-schedules['"]/);
assert.match(postRoute, /rejectLegacyFinanceMutationOnMysql/);

const putRoute = getRouteSection(/apiRouter\.put\(\s*['"]\/finance\/fee-schedules\/:feeId['"]/);
assert.match(putRoute, /rejectLegacyFinanceMutationOnMysql/);

const deleteRoute = getRouteSection(/apiRouter\.delete\(\s*['"]\/finance\/fee-schedules\/:feeId['"]/);
assert.match(deleteRoute, /rejectLegacyFinanceMutationOnMysql/);

console.log("PASS: Guard returns HTTP 409 with the authoritative-ledger error code.");
console.log("PASS: Guard is independent of the database adapter.");
console.log("PASS: GET legacy fee schedules remains available.");
console.log("PASS: POST, PUT and DELETE use the shared mutation guard.");
console.log("All legacy fee-schedule guard regression checks passed.");