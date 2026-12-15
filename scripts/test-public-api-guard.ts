import assert from 'node:assert/strict';
import { selectPublicSettings } from '../server/publicSettings';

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
