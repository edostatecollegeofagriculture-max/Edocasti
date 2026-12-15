import assert from 'node:assert/strict';
import { isPublicFeeScheduleRequest, isPublicSettingsRequest, selectPublicFeeSchedules, selectPublicSettings } from '../server/publicSettings';

assert.equal(isPublicSettingsRequest('GET', '/api/v1/settings'), true);
assert.equal(isPublicSettingsRequest('GET', '/API/V1/SETTINGS/'), true);
assert.equal(isPublicSettingsRequest('GET', '/api/v1/settings?x=1'), true);
assert.equal(isPublicSettingsRequest('POST', '/api/v1/settings'), false);

assert.equal(isPublicFeeScheduleRequest('GET', '/API/V1/FINANCE/FEE-SCHEDULES/'), true);
assert.equal(isPublicFeeScheduleRequest('POST', '/api/v1/finance/fee-schedules'), false);
const publicFees = selectPublicFeeSchedules([
  { id: 'fee-1', title: 'Tuition', category: 'Tuition', level: 'ND1', session: '2026/2027', amount: 125000, programmeId: 'prog-1', createdBy: 'internal-user', internalNotes: 'private' },
  { id: 'fee-2', title: 'Inactive', category: 'Other', amount: 50, isActive: false, internalNotes: 'hidden' },
  { id: 'fee-3', title: 'Invalid', category: 'Other', amount: Number.NaN },
]);
assert.equal(publicFees.length, 1);
assert.equal(publicFees[0].amount, 125000);
assert.equal('createdBy' in publicFees[0], false);
assert.equal('internalNotes' in publicFees[0], false);

const selected = selectPublicSettings({
  institutionName: 'EDOCASTI',
  currentSession: '2026/2027',
  admissionsOpen: true,
  bankName: 'Example Bank',
  bankAccountNumber: '0000000000',
  bankAccountName: 'College Account',
  jwtSecret: 'must-never-be-public',
  bursarSignatureUrl: '/private/bursar-signature.png',
  internalFeatureFlag: true,
});

assert.equal(selected.institutionName, 'EDOCASTI');
assert.equal(selected.currentSession, '2026/2027');
assert.equal(selected.admissionsOpen, true);
assert.equal('bankName' in selected, false);
assert.equal('bankAccountNumber' in selected, false);
assert.equal('bankAccountName' in selected, false);
assert.equal('jwtSecret' in selected, false);
assert.equal('bursarSignatureUrl' in selected, false);
assert.equal('internalFeatureFlag' in selected, false);
process.stdout.write('Public settings allowlist tests passed.\n');
