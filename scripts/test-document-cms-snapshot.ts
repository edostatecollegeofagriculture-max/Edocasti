import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DOCUMENT_CMS_SNAPSHOT_KEYS,
  resolveDocumentCmsSettings,
  snapshotDocumentCmsSettings,
} from '../shared/documentCmsSnapshot';

const originalSettings: Record<string, unknown> = Object.fromEntries(
  DOCUMENT_CMS_SNAPSHOT_KEYS.map((key) => [key, `ISSUE-TIME:${key}`])
);
const snapshot = snapshotDocumentCmsSettings(originalSettings);

assert.equal(Object.keys(snapshot).length, DOCUMENT_CMS_SNAPSHOT_KEYS.length);
const requiredKeysByDocument: Record<string, string[]> = {
  'Admission Letter': ['admissionLetterTemplate', 'admissionLetterFooter', 'registrarSignatureUrl', 'schoolStampUrl'],
  'Student ID Card': ['studentIdCardTemplate', 'studentIdCardFooter', 'studentIdCardRegistrarSignatureUrl', 'studentIdCardRectorSignatureUrl', 'studentIdCardSchoolStampUrl'],
  'Academic Result Slip': ['resultSlipTemplate', 'resultSlipFooter', 'resultSlipRegistrarSignatureUrl', 'resultSlipExamOfficerSignatureUrl', 'resultSlipSchoolStampUrl'],
  'Paid Statement of Result': ['statementOfResultTemplate', 'statementOfResultFooter', 'statementOfResultRegistrarSignatureUrl', 'statementOfResultExamOfficerSignatureUrl', 'statementOfResultSchoolStampUrl'],
  'Transcript': ['transcriptTemplate', 'transcriptFooter', 'transcriptRegistrarSignatureUrl', 'transcriptRectorSignatureUrl', 'transcriptSchoolStampUrl'],
  'Final Certificate': ['finalCertificateTemplate', 'finalCertificateFooter', 'finalCertificateRegistrarSignatureUrl', 'finalCertificateRectorSignatureUrl', 'finalCertificateSchoolStampUrl'],
  'Payment Receipt': ['paymentReceiptHeading', 'paymentReceiptTemplate', 'paymentReceiptFooter', 'paymentReceiptBursarSignatureUrl', 'paymentReceiptSchoolStampUrl'],
};
for (const [documentType, keys] of Object.entries(requiredKeysByDocument)) {
  for (const key of keys) {
    assert.ok(DOCUMENT_CMS_SNAPSHOT_KEYS.includes(key as never), `${documentType} snapshot must include ${key}`);
  }
}
for (const key of DOCUMENT_CMS_SNAPSHOT_KEYS) {
  assert.equal(snapshot[key], `ISSUE-TIME:${key}`, `CMS key ${key} must be captured`);
}

for (const key of DOCUMENT_CMS_SNAPSHOT_KEYS) {
  originalSettings[key] = `CHANGED-LATER:${key}`;
}
const resolved = resolveDocumentCmsSettings(originalSettings, snapshot);
for (const key of DOCUMENT_CMS_SNAPSHOT_KEYS) {
  assert.equal(resolved[key], `ISSUE-TIME:${key}`, `Issued document must retain ${key}`);
}
assert.equal(resolveDocumentCmsSettings(originalSettings, undefined).institutionName, 'CHANGED-LATER:institutionName');

const read = (relativePath: string) => fs.readFileSync(path.resolve(process.cwd(), relativePath), 'utf8');
const apiRoutes = read('server/routes/api.ts');
const documentRoutes = read('server/routes/documentsV2.ts');
const paystackRoutes = read('server/routes/paystack.ts');
const printRenderer = read('src/components/PrintSlipModal.tsx');
const studentPortal = read('src/views/StudentPortal.tsx');

assert.match(apiRoutes, /app\.documentCmsSnapshot\s*=\s*snapshotDocumentCmsSettings\(state\.settings\s*\|\|\s*\{\}\)/);
assert.match(apiRoutes, /documentCmsSnapshot:\s*snapshotDocumentCmsSettings\(brandingSettings\)/);
assert.match(apiRoutes, /documentCmsSnapshot:\s*snapshotDocumentCmsSettings\(receiptSettings\)/);
assert.match(documentRoutes, /documentCmsSnapshot:\s*admissionApp\.documentCmsSnapshot/);
assert.match(documentRoutes, /documentCmsSnapshot:\s*snapshotDocumentCmsSettings\(settings\)/);
assert.match(documentRoutes, /documentCmsSnapshot:\s*snapshotDocumentCmsSettings\(state\.settings\s*\|\|\s*\{\}\)/);
assert.match(paystackRoutes, /payment\.documentCmsSnapshot\s*=\s*snapshotDocumentCmsSettings\(state\.settings\s*\|\|\s*\{\}\)/);
assert.match(paystackRoutes, /documentCmsSnapshot:\s*payment\.documentCmsSnapshot/);
assert.match(printRenderer, /data\?\.documentCmsSnapshot/);
assert.match(printRenderer, /data\?\.receiptCmsSnapshot\?\.documentCmsSnapshot/);
assert.match(printRenderer, /resultSlipSnapshot\?\.documentCmsSnapshot/);
assert.match(studentPortal, /\.\.\.\(idCardSnapshot\.documentCmsSnapshot\s*\|\|\s*\{\}\)/);
assert.match(studentPortal, /idCardSnapshot\.template/);
assert.match(studentPortal, /idCardSnapshot\.footer/);
assert.match(studentPortal, /studentIdCardRegistrarName:\s*idCardSnapshot\.registrarDisplayName\s*\?\?\s*''/);
assert.match(studentPortal, /studentIdCardRectorName:\s*idCardSnapshot\.rectorDisplayName\s*\?\?\s*''/);

console.log('Document CMS snapshot preservation tests passed for all seven document types.');
