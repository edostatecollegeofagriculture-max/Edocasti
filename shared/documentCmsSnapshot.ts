export const DOCUMENT_CMS_SNAPSHOT_KEYS = [
  'institutionName', 'shortName', 'motto', 'address', 'contactEmail', 'contactPhone', 'websiteUrl', 'logoUrl', 'currentSession',
  'documentStudioTextJson',
  'admissionLetterTemplate', 'admissionLetterHeading', 'admissionLetterFooter', 'admissionLetterRegistrarUserId', 'admissionLetterRegistrarName', 'admissionLetterRegistrarTitle', 'registrarSignatureUrl', 'schoolStampUrl',
  'studentIdCardTemplate', 'studentIdCardHeader', 'studentIdCardBackHeader', 'studentIdCardFooter', 'studentIdCardRegistrarUserId', 'studentIdCardRegistrarName', 'studentIdCardRegistrarTitle', 'studentIdCardRegistrarSignatureUrl', 'studentIdCardRectorUserId', 'studentIdCardRectorName', 'studentIdCardRectorTitle', 'studentIdCardRectorSignatureUrl', 'studentIdCardSchoolStampUrl',
  'resultSlipTemplate', 'resultSlipHeading', 'resultSlipFooter', 'resultSlipRegistrarUserId', 'resultSlipRegistrarName', 'resultSlipRegistrarTitle', 'resultSlipRegistrarSignatureUrl', 'resultSlipExamOfficerUserId', 'resultSlipExamOfficerName', 'resultSlipExamOfficerTitle', 'resultSlipExamOfficerSignatureUrl', 'resultSlipSchoolStampUrl',
  'statementOfResultTemplate', 'statementOfResultHeading', 'statementOfResultFooter', 'statementOfResultRegistrarUserId', 'statementOfResultRegistrarName', 'statementOfResultRegistrarTitle', 'statementOfResultRegistrarSignatureUrl', 'statementOfResultExamOfficerUserId', 'statementOfResultExamOfficerName', 'statementOfResultExamOfficerTitle', 'statementOfResultExamOfficerSignatureUrl', 'statementOfResultSchoolStampUrl',
  'transcriptTemplate', 'transcriptHeading', 'transcriptFooter', 'transcriptRegistrarUserId', 'transcriptRegistrarName', 'transcriptRegistrarTitle', 'transcriptRegistrarSignatureUrl', 'transcriptRectorUserId', 'transcriptRectorName', 'transcriptRectorTitle', 'transcriptRectorSignatureUrl', 'transcriptSchoolStampUrl',
  'finalCertificateTemplate', 'finalCertificateHeading', 'finalCertificateFooter', 'finalCertificateRegistrarUserId', 'finalCertificateRegistrarName', 'finalCertificateRegistrarTitle', 'finalCertificateRegistrarSignatureUrl', 'finalCertificateRectorUserId', 'finalCertificateRectorName', 'finalCertificateRectorTitle', 'finalCertificateRectorSignatureUrl', 'finalCertificateSchoolStampUrl',
  'paymentReceiptHeading', 'paymentReceiptTemplate', 'paymentReceiptFooter', 'paymentReceiptBursarUserId', 'paymentReceiptBursarName', 'paymentReceiptBursarTitle', 'paymentReceiptBursarSignatureUrl', 'paymentReceiptSchoolStampUrl',
] as const;

export type DocumentCmsSnapshot = Record<string, string>;

/** Captures only institution-wide document presentation settings, never student/payment data. */
export function snapshotDocumentCmsSettings(settings: Record<string, unknown> | null | undefined): DocumentCmsSnapshot {
  const source = settings || {};
  return Object.fromEntries(
    DOCUMENT_CMS_SNAPSHOT_KEYS.map((key) => [key, String(source[key] ?? '')])
  );
}

/** Uses the issued document's saved presentation settings, falling back only for legacy records. */
export function resolveDocumentCmsSettings<T extends Record<string, unknown>>(
  currentSettings: T | null | undefined,
  snapshot: Record<string, string> | null | undefined,
): T & Record<string, string> {
  return { ...(currentSettings || {} as T), ...(snapshot || {}) } as T & Record<string, string>;
}
