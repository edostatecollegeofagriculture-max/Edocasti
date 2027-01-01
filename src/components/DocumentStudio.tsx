import React, { useEffect, useMemo, useState } from 'react';
import { Eye, FileText, ImagePlus, Save, CheckCircle2, AlertCircle, RotateCcw } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import { readImageFileAsDataUrl } from '../utils/imageUpload';
import { PrintSlipModal, type PrintDocumentType } from './PrintSlipModal';
type SignerDefinition = {
  label: string;
  role: 'REGISTRAR' | 'RECTOR' | 'EXAM_OFFICER' | 'BURSAR';
  userIdKey: string;
  nameKey?: string;
  titleKey?: string;
  imageKey: string;
};
type DocumentDefinition = {
  id: string;
  label: string;
  description: string;
  bodyKey: string;
  footerKey: string;
  headingKey?: string;
  frontHeaderKey?: string;
  backHeaderKey?: string;
  stampKey?: string;
  signers: SignerDefinition[];
};
const DOCUMENTS: DocumentDefinition[] = [
  {
    id: 'admission-letter',
    label: 'Admission Letter',
    description: 'Admission decision letter and official admission wording.',
    bodyKey: 'admissionLetterTemplate',
    headingKey: 'admissionLetterHeading',
    footerKey: 'admissionLetterFooter',
    stampKey: 'schoolStampUrl',
    signers: [{ label: 'Registrar', role: 'REGISTRAR', userIdKey: 'admissionLetterRegistrarUserId', imageKey: 'registrarSignatureUrl' }],
  },
  {
    id: 'student-id-card',
    label: 'Student ID Card',
    description: 'Front and reverse card headings, student wording and official signatories.',
    bodyKey: 'studentIdCardTemplate',
    footerKey: 'studentIdCardFooter',
    frontHeaderKey: 'studentIdCardHeader',
    backHeaderKey: 'studentIdCardBackHeader',
    stampKey: 'studentIdCardSchoolStampUrl',
    signers: [
      { label: 'Registrar', role: 'REGISTRAR', userIdKey: 'studentIdCardRegistrarUserId', nameKey: 'studentIdCardRegistrarName', titleKey: 'studentIdCardRegistrarTitle', imageKey: 'studentIdCardRegistrarSignatureUrl' },
      { label: 'Rector', role: 'RECTOR', userIdKey: 'studentIdCardRectorUserId', nameKey: 'studentIdCardRectorName', titleKey: 'studentIdCardRectorTitle', imageKey: 'studentIdCardRectorSignatureUrl' },
    ],
  },
  {
    id: 'result-slip',
    label: 'Academic Result Slip',
    description: 'Academic result presentation and approval signatories.',
    bodyKey: 'resultSlipTemplate',
    headingKey: 'resultSlipHeading',
    footerKey: 'resultSlipFooter',
    stampKey: 'resultSlipSchoolStampUrl',
    signers: [
      { label: 'Registrar', role: 'REGISTRAR', userIdKey: 'resultSlipRegistrarUserId', nameKey: 'resultSlipRegistrarName', titleKey: 'resultSlipRegistrarTitle', imageKey: 'resultSlipRegistrarSignatureUrl' },
      { label: 'Examination Officer', role: 'EXAM_OFFICER', userIdKey: 'resultSlipExamOfficerUserId', nameKey: 'resultSlipExamOfficerName', titleKey: 'resultSlipExamOfficerTitle', imageKey: 'resultSlipExamOfficerSignatureUrl' },
    ],
  },
  {
    id: 'statement-of-result',
    label: 'Paid Statement of Result',
    description: 'The separately issued, payment-gated statement of result.',
    bodyKey: 'statementOfResultTemplate',
    headingKey: 'statementOfResultHeading',
    footerKey: 'statementOfResultFooter',
    stampKey: 'statementOfResultSchoolStampUrl',
    signers: [
      { label: 'Registrar', role: 'REGISTRAR', userIdKey: 'statementOfResultRegistrarUserId', nameKey: 'statementOfResultRegistrarName', titleKey: 'statementOfResultRegistrarTitle', imageKey: 'statementOfResultRegistrarSignatureUrl' },
      { label: 'Examination Officer', role: 'EXAM_OFFICER', userIdKey: 'statementOfResultExamOfficerUserId', nameKey: 'statementOfResultExamOfficerName', titleKey: 'statementOfResultExamOfficerTitle', imageKey: 'statementOfResultExamOfficerSignatureUrl' },
    ],
  },
  {
    id: 'transcript',
    label: 'Academic Transcript',
    description: 'Transcript wording, footer, Registrar and Rector branding.',
    bodyKey: 'transcriptTemplate',
    headingKey: 'transcriptHeading',
    footerKey: 'transcriptFooter',
    stampKey: 'transcriptSchoolStampUrl',
    signers: [
      { label: 'Registrar', role: 'REGISTRAR', userIdKey: 'transcriptRegistrarUserId', nameKey: 'transcriptRegistrarName', titleKey: 'transcriptRegistrarTitle', imageKey: 'transcriptRegistrarSignatureUrl' },
      { label: 'Rector', role: 'RECTOR', userIdKey: 'transcriptRectorUserId', nameKey: 'transcriptRectorName', titleKey: 'transcriptRectorTitle', imageKey: 'transcriptRectorSignatureUrl' },
    ],
  },
  {
    id: 'final-certificate',
    label: 'Final Certificate',
    description: 'Certificate wording, award footer and official signatories.',
    bodyKey: 'finalCertificateTemplate',
    headingKey: 'finalCertificateHeading',
    footerKey: 'finalCertificateFooter',
    stampKey: 'finalCertificateSchoolStampUrl',
    signers: [
      { label: 'Registrar', role: 'REGISTRAR', userIdKey: 'finalCertificateRegistrarUserId', nameKey: 'finalCertificateRegistrarName', titleKey: 'finalCertificateRegistrarTitle', imageKey: 'finalCertificateRegistrarSignatureUrl' },
      { label: 'Rector', role: 'RECTOR', userIdKey: 'finalCertificateRectorUserId', nameKey: 'finalCertificateRectorName', titleKey: 'finalCertificateRectorTitle', imageKey: 'finalCertificateRectorSignatureUrl' },
    ],
  },
  {
    id: 'payment-receipt',
    label: 'Payment Receipt',
    description: 'Global receipt heading, payment wording, Bursar and stamp.',
    bodyKey: 'paymentReceiptTemplate',
    footerKey: 'paymentReceiptFooter',
    headingKey: 'paymentReceiptHeading',
    stampKey: 'paymentReceiptSchoolStampUrl',
    signers: [{ label: 'Bursar', role: 'BURSAR', userIdKey: 'paymentReceiptBursarUserId', nameKey: 'paymentReceiptBursarName', titleKey: 'paymentReceiptBursarTitle', imageKey: 'paymentReceiptBursarSignatureUrl' }],
  },
];
const SAMPLE_FIELDS: Record<string, string> = {
  fullName: 'Amina E. Student',
  studentName: 'Amina E. Student',
  matricNumber: 'ECANR/2026/ND/0001',
  studentId: 'ECANR/2026/ND/0001',
  programmeName: 'Agricultural Technology',
  departmentName: 'General Agriculture',
  schoolName: 'Edo State College of Agriculture, Science and Technology, Iguoriakhi',
  session: '2026/2027',
  academicSession: '2026/2027',
  level: 'ND I',
  date: '31 December 2026',
  amount: '₦50,000.00',
  receiptNumber: 'SAMPLE-RECEIPT-001',
  paymentReference: 'SAMPLE-PAYMENT-REFERENCE',
  payerName: 'Amina E. Student',
};
const SHARED_LETTERHEAD_KEYS = ['institutionName', 'shortName', 'motto', 'address', 'contactEmail', 'contactPhone', 'websiteUrl', 'logoUrl'];
// Keep editor values aligned with the same renderer fallbacks used in issued-document previews.
const SHARED_LETTERHEAD_DEFAULTS: Record<string, string> = {
  institutionName: 'Edo State College of Agriculture, Science and Technology, Iguoriakhi',
  shortName: 'EDOCASTI',
  motto: 'Knowledge, Innovation & Food Security',
  address: 'Iguoriakhi Main Campus, Edo State, Nigeria',
  contactEmail: 'info@edocasti.edu.ng',
  contactPhone: '+234 800 336 2278',
  websiteUrl: 'www.edocasti.edu.ng',
};
const DOCUMENT_FIELD_DEFAULTS: Record<string, string> = {
  admissionLetterHeading: 'Provisional Offer of Admission',
  resultSlipHeading: 'Official Statement of Academic Results',
  statementOfResultHeading: 'Official Statement of Result',
  transcriptHeading: 'Official Academic Transcript',
  finalCertificateHeading: 'Final Graduation Certificate',
  admissionLetterTemplate: 'Congratulations! Following your successful screening for the {{session}} academic session, you are hereby offered Provisional Admission into {{programmeName}} ({{certificationLevel}}) in the Department of {{departmentName}}, {{schoolName}} at {{schoolName}}. Your Matriculation Number is {{matricNumber}}.',
  paymentReceiptHeading: 'Official Payment Receipt',
  paymentReceiptTemplate: 'Payment received from {{payerName}} for {{feeDescription}}. Amount paid: {{amount}}. Receipt reference: {{receiptNumber}}. Payment reference: {{paymentReference}}.',
  paymentReceiptFooter: 'This is a computer-generated payment receipt. Keep it for your records and quote the receipt reference for payment enquiries.',
  admissionLetterFooter: 'Official System Record generated from the EDOCASTI Integrated College Management Portal. Verify via portal.edocasti.edu.ng.',
  resultSlipFooter: 'Official Academic Result Slip generated from the EDOCASTI Integrated College Management Portal.',
  statementOfResultFooter: 'Official Statement of Result generated from the EDOCASTI Integrated College Management Portal. Verify via portal.edocasti.edu.ng.',
  transcriptFooter: 'Official System Record generated from the EDOCASTI Integrated College Management Portal. Verify via portal.edocasti.edu.ng.',
  finalCertificateFooter: 'Official System Record generated from the EDOCASTI Integrated College Management Portal. Verify via portal.edocasti.edu.ng.',
  resultSlipTemplate: 'This result slip presents the approved academic results for {{fullName}} ({{matricNumber}}) for {{semester}} semester, {{session}} session.',
  statementOfResultTemplate: 'This statement confirms the academic results and standing recorded for {{fullName}} ({{matricNumber}}) in the {{session}} academic session.',
  transcriptTemplate: 'This transcript records the academic programme and published course results completed by {{fullName}} ({{matricNumber}}) at {{schoolName}}.',
  finalCertificateTemplate: 'having completed the prescribed course of study, practical field requirements, and passed all approved examinations in {{schoolName}}, is hereby awarded the qualification in {{programmeName}}.',
  studentIdCardTemplate: 'Name: {{fullName}}\nMatriculation Number: {{matricNumber}}\nProgramme: {{programmeName}}\nDepartment: {{departmentName}}\n\nThis card is the official property of {{schoolName}}. If found, please return it to the College Registrar.',
};

const DOCUMENT_TEXT_DEFAULTS: Record<string, string> = {
  "admissionLetter.applicationReference": "Admission Reference:",
  "admissionLetter.programme": "Admitted Programme:",
  "admissionLetter.matricNumber": "Provisional Matriculation Number:",
  "admissionLetter.stateLga": "State / LGA:",
  "admissionLetter.studyMode": "Study Mode:",
  "admissionLetter.conditions": "Conditions of Admission:",
  "resultSlip.studentName": "Student Name:",
  "resultSlip.matricNumber": "Matriculation No:",
  "resultSlip.level": "Study Level:",
  "resultSlip.clearance": "Clearance Status:",
  "resultSlip.totalCredits": "Total Credit Units:",
  "resultSlip.serial": "S/N",
  "resultSlip.courseCode": "Course Code",
  "resultSlip.courseTitle": "Course Title",
  "resultSlip.units": "Units",
  "resultSlip.lecturer": "Lecturer",
  "statement.fullName": "Full Name:",
  "statement.matricNumber": "Matriculation No:",
  "statement.programme": "Programme:",
  "statement.department": "Department:",
  "statement.cgpa": "Cumulative GPA (CGPA):",
  "statement.classification": "Classification:",
  "statement.sessionSemester": "Session / Semester",
  "statement.code": "Code",
  "statement.courseTitle": "Course Title",
  "statement.units": "Units",
  "statement.score": "Score",
  "statement.grade": "Grade",
  "statement.points": "GP",
  "statement.remarks": "Remarks:",
  "transcript.office": "Office of the Registrar • Academic Records Division",
  "transcript.reference": "Transcript Ref:",
  "transcript.fullName": "Full Name:",
  "transcript.matricNumber": "Matriculation No:",
  "transcript.programme": "Programme:",
  "transcript.department": "Department:",
  "transcript.cgpa": "Cumulative GPA (CGPA):",
  "transcript.classification": "Honours Classification:",
  "transcript.sessionSemester": "Session / Semester",
  "transcript.code": "Code",
  "transcript.courseTitle": "Course Title",
  "transcript.units": "Units",
  "transcript.score": "Score",
  "transcript.grade": "Grade",
  "transcript.points": "GP",
  "transcript.remarks": "Registrar Remarks:",
  "certificate.number": "CERT NO:",
  "certificate.matric": "MATRIC:",
  "certificate.authority": "By Authority of the Academic Board",
  "certificate.certify": "This is to certify that",
  "certificate.classification": "Classification:",
  "certificate.cgpa": "CGPA:",
  "certificate.session": "Graduating Session:",
  "receipt.amountReceived": "Amount Received",
  "receipt.verified": "VERIFIED & CLEARED",
  "receipt.paymentConfirmed": "Payment Confirmed",
  "receipt.studentPayer": "Student & Payer Information",
  "receipt.studentName": "Student Name",
  "receipt.matricNumber": "Matriculation Number",
  "receipt.payerName": "Payer Name",
  "receipt.feeItem": "Fee Item",
  "receipt.description": "Description",
  "receipt.amount": "Amount",
  "receipt.totalReceived": "Total Received",
  "receipt.reference": "Receipt Reference",
  "receipt.providerReference": "Provider Reference",
  "receipt.channel": "Payment Channel",
  "receipt.date": "Date of Payment",
  "receipt.verification": "Verification Source",
  "resultSlip.cgpa": "Current CGPA:",
  "resultSlip.academicStanding": "Academic Standing:",
  "resultSlip.totalScore": "Total (100)",
  "resultSlip.grade": "Grade",
  "resultSlip.remark": "Remark",
  "statement.office": "Office of the College Registrar",
  "statement.reference": "Reference:",
  "receipt.paymentBreakdown": "Payment Breakdown",
  "receipt.transactionVerification": "Transaction Verification",
  "receipt.authorisedSignatory": "Authorised Signatory",
  "shared.officialSeal": "OFFICIAL SEAL",
  "shared.stampLocation": "IGUORIAKHI",
  "resultSlip.points": "Points",
  "resultSlip.approvalCaption": "Approved by Examination Office & Senate",
  "statement.issued": "Issued:",
  "certificate.awardedOn": "Awarded on",
  "statement.noResults": "No published course results are included in this document.",
  "transcript.noResults": "No published course results recorded yet for this student."
};

const DOCUMENT_SETTING_KEYS = Array.from(new Set([
  ...SHARED_LETTERHEAD_KEYS,
  'documentStudioTextJson',
  ...DOCUMENTS.flatMap((doc) => [
    doc.bodyKey,
    doc.footerKey,
    doc.headingKey,
    doc.frontHeaderKey,
    doc.backHeaderKey,
    doc.stampKey,
    ...doc.signers.flatMap((signer) => [signer.userIdKey, signer.nameKey, signer.titleKey, signer.imageKey]),
  ].filter((key): key is string => Boolean(key)))
]));
export const DocumentStudio: React.FC = () => {
  const { settings, refreshSettings } = useAuth();
  const [eligibleUsers, setEligibleUsers] = useState<any[]>([]);
  const [usersLoading, setUsersLoading] = useState(false);
  const [selectedId, setSelectedId] = useState(DOCUMENTS[0].id);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [selectedSection, setSelectedSection] = useState('body');
  const loadEligibleUsers = async () => {
    setUsersLoading(true);
    try {
      const response = await api.getUsers();
      setEligibleUsers((response.users || []).filter((item: any) => item.isActive !== false && item.active !== false && !item.isLocked));
    } catch (error) {
      setNotice({ type: 'error', text: error instanceof Error ? error.message : 'Unable to load authorised signatory accounts.' });
    } finally {
      setUsersLoading(false);
    }
  };
  useEffect(() => { void loadEligibleUsers(); }, []);
  const selectedDocument = useMemo(
    () => DOCUMENTS.find((doc) => doc.id === selectedId) || DOCUMENTS[0],
    [selectedId]
  );
  useEffect(() => {
    if (!settings) return;
    const next: Record<string, string> = {};
    DOCUMENT_SETTING_KEYS.forEach((key) => {
      next[key] = String((settings as unknown as Record<string, unknown>)[key] || SHARED_LETTERHEAD_DEFAULTS[key] || DOCUMENT_FIELD_DEFAULTS[key] || '');
    });
    let savedDocumentText: Record<string, string> = {};
    try { savedDocumentText = JSON.parse(String((settings as unknown as Record<string, unknown>).documentStudioTextJson || '{}')); } catch { savedDocumentText = {}; }
    Object.keys(DOCUMENT_TEXT_DEFAULTS).forEach((key) => { next[`documentText:${key}`] = String(savedDocumentText[key] ?? DOCUMENT_TEXT_DEFAULTS[key]); });
    setDraft(next);
  }, [settings]);
  const readValue = (key?: string) => key ? (draft[key] ?? String((settings as unknown as Record<string, unknown> | null)?.[key] ?? '')) : '';
  const setValue = (key: string, value: string) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setNotice(null);
  };
  useEffect(() => {
    const editor = document.getElementById(`document-editor-${selectedSection}`);
    if (!editor) return;
    editor.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const control = editor.querySelector('input:not([type=file]), textarea, select') as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null;
    control?.focus({ preventScroll: true });
  }, [selectedSection]);
  // Always use illustrative values in this global template editor. Real records are
  // inserted only by the corresponding document-generation workflow.
  const previewFields: Record<string, string> = SAMPLE_FIELDS;
  const previewType = ({
    'admission-letter': 'ADMISSION_LETTER',
    'student-id-card': 'STUDENT_ID',
    'result-slip': 'RESULT_SLIP',
    'statement-of-result': 'STATEMENT_OF_RESULT',
    transcript: 'TRANSCRIPT',
    'final-certificate': 'FINAL_CERTIFICATE',
    'payment-receipt': 'PAYMENT_RECEIPT',
  } as Record<string, PrintDocumentType>)[selectedDocument.id];
  const previewSettings = { ...(settings || {}), ...draft } as any;
  selectedDocument.signers.forEach((signer) => {
    const assigned = eligibleUsers.find((item) => item.id === readValue(signer.userIdKey) && item.role === signer.role && item.isActive !== false && item.active !== false && !item.isLocked);
    if (signer.nameKey) previewSettings[signer.nameKey] = assigned?.fullName || '';
    if (signer.titleKey) previewSettings[signer.titleKey] = assigned?.designation || '';
    previewSettings[signer.imageKey] = assigned?.signatureUrl || '';
    if (selectedDocument.id === 'admission-letter') previewSettings.registrarSignatureUrl = assigned?.signatureUrl || '';
  });
  const previewData: Record<string, any> = {
    __currentCmsPreview: true,
    fullName: previewFields.fullName,
    studentName: previewFields.fullName,
    matricNumber: previewFields.matricNumber,
    programmeName: previewFields.programmeName,
    departmentName: previewFields.departmentName,
    session: previewFields.session,
    semester: 'First Semester',
    level: previewFields.level,
    cgpa: '4.25',
    semesterGpa: 4.5,
    classification: 'Upper Credit',
    amount: 50000,
    receiptNumber: previewFields.receiptNumber,
    documentNumber: 'PREVIEW ONLY',
    generatedAt: new Date().toISOString(),
    graduationDate: new Date().toISOString(),
    student: {
      fullName: previewFields.fullName,
      firstName: 'Amina',
      lastName: 'E. Student',
      matricNumber: previewFields.matricNumber,
      programmeName: previewFields.programmeName,
      departmentName: previewFields.departmentName,
      level: previewFields.level,
      photoUrl: '',
      idCardEligible: true,
      acceptanceFeePaid: true,
      totalOutstandingCompulsory: 0,
    },
    resultsSnapshot: [
      { id: 'sample-1', session: previewFields.session, semester: 'First Semester', courseCode: 'GAS 101', courseTitle: 'Introduction to General Agriculture', creditUnits: 3, totalScore: 78, grade: 'A', gradePoint: 5 },
      { id: 'sample-2', session: previewFields.session, semester: 'First Semester', courseCode: 'GST 101', courseTitle: 'Communication in English', creditUnits: 2, totalScore: 68, grade: 'B', gradePoint: 4 },
    ],
    resultsList: [
      { id: 'sample-1', courseCode: 'GAS 101', courseTitle: 'Introduction to General Agriculture', creditUnits: 3, totalScore: 78, grade: 'A', gradePoint: 5, remark: 'Pass' },
      { id: 'sample-2', courseCode: 'GST 101', courseTitle: 'Communication in English', creditUnits: 2, totalScore: 68, grade: 'B', gradePoint: 4, remark: 'Pass' },
    ],
    receiptDetails: {
      studentName: previewFields.fullName,
      matricNumber: previewFields.matricNumber,
      payerName: previewFields.payerName,
      feeDescription: 'Sample school fee payment',
      paymentReference: previewFields.paymentReference,
    },
  };
  if (selectedDocument.id === 'admission-letter') {
    const admissionSigner = eligibleUsers.find((item) => item.id === readValue('admissionLetterRegistrarUserId') && item.role === 'REGISTRAR' && item.isActive !== false && !item.isLocked);
    previewData.admissionLetterRegistrarNameSnapshot = admissionSigner?.fullName || '';
    previewData.admissionLetterRegistrarTitleSnapshot = admissionSigner?.designation || '';
  }
  const handleImageUpload = async (key: string, file?: File) => {
    if (!file) return;
    try {
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
        throw new Error('Choose a PNG, JPEG, or WebP image.');
      }
      const dataUrl = await readImageFileAsDataUrl(file, {
        maxDimension: 960,
        preserveTransparency: true,
        quality: 0.9,
      });
      setValue(key, dataUrl);
      setNotice({ type: 'success', text: 'Image loaded into the preview. Save the template to apply it.' });
    } catch (error) {
      setNotice({ type: 'error', text: error instanceof Error ? error.message : 'Could not load image.' });
    }
  };
  const handleSave = async () => {
    setSaving(true);
    setNotice(null);
    try {
      const payload: Record<string, string> = { documentStudioTextJson: JSON.stringify(Object.fromEntries(Object.keys(DOCUMENT_TEXT_DEFAULTS).map((key) => [key, readValue(`documentText:${key}`) ?? DOCUMENT_TEXT_DEFAULTS[key]]))) };
      DOCUMENT_SETTING_KEYS.forEach((key) => {
        if ([
          ...SHARED_LETTERHEAD_KEYS,
          selectedDocument.bodyKey,
          selectedDocument.footerKey,
          selectedDocument.headingKey,
          selectedDocument.frontHeaderKey,
          selectedDocument.backHeaderKey,
          selectedDocument.stampKey,
          ...selectedDocument.signers.map((signer) => signer.userIdKey),
        ].includes(key)) {
          payload[key] = readValue(key);
        }
      });
      const response = await api.updateSettings(payload);
      if (!response.success) throw new Error('The server did not confirm the template update.');
      await refreshSettings();
      setNotice({ type: 'success', text: selectedDocument.label + ' template settings saved.' });
    } catch (error) {
      setNotice({ type: 'error', text: error instanceof Error ? error.message : 'Could not save this document template.' });
    } finally {
      setSaving(false);
    }
  };
  const renderSigner = (signer: SignerDefinition) => {
    const candidates = eligibleUsers.filter((item) => item.role === signer.role && item.isActive !== false && item.active !== false && !item.isLocked);
    const assigned = candidates.find((item) => item.id === readValue(signer.userIdKey));
    const uploadSignature = async (file?: File) => {
      if (!file || !assigned) return;
      try {
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('Choose a PNG, JPEG, or WebP signature image.');
        const signatureUrl = await readImageFileAsDataUrl(file, { maxDimension: 960, preserveTransparency: true, quality: 0.9 });
        const response = await api.updateUser(assigned.id, { signatureUrl });
        if (!response.success) throw new Error('The user signature could not be saved.');
        await loadEligibleUsers();
        setNotice({ type: 'success', text: 'The signature was saved to the selected user account.' });
      } catch (error) {
        setNotice({ type: 'error', text: error instanceof Error ? error.message : 'Could not save user signature.' });
      }
    };
    return (
      <div id={`document-editor-signer-${signer.imageKey}`} key={signer.imageKey} className={`rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-2 ${selectedSection === `signer-${signer.imageKey}` ? 'ring-2 ring-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/20' : ''}`}>
        <h4 className="text-xs font-bold text-slate-800 dark:text-slate-100">{signer.label} · {signer.role.replace('_', ' ')}</h4>
        <label className="block text-xs text-slate-600 dark:text-slate-300">
          Authorised user
          <select value={readValue(signer.userIdKey)} onChange={(event) => setValue(signer.userIdKey, event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 p-2">
            <option value="">Select active {signer.label.toLowerCase()}</option>
            {candidates.map((item) => <option key={item.id} value={item.id}>{item.fullName} · {item.email}</option>)}
          </select>
        </label>
        {assigned ? (
          <div className="rounded-lg bg-slate-50 dark:bg-slate-800 p-2 text-xs">
            <div className="font-semibold">{assigned.fullName}</div>
            <label className="mt-2 block font-semibold">Official designation
              <input key={assigned.id + String(assigned.designation || '')} defaultValue={assigned.designation || ''} onBlur={async (event) => {
                const designation = event.currentTarget.value.trim();
                if (!designation || designation === String(assigned.designation || signer.label)) return;
                try {
                  const response = await api.updateUser(assigned.id, { designation });
                  if (!response.success) throw new Error('Designation could not be saved.');
                  await loadEligibleUsers();
                  setNotice({ type: 'success', text: 'The designation was saved to the user account.' });
                } catch (error) {
                  setNotice({ type: 'error', text: error instanceof Error ? error.message : 'Could not save designation.' });
                }
              }} className="mt-1 w-full rounded border border-slate-300 bg-white p-2 dark:border-slate-700 dark:bg-slate-900" maxLength={200} />
            </label>
            {assigned.signatureUrl ? <img src={assigned.signatureUrl} alt={signer.label + ' user signature'} className="mt-2 h-14 max-w-full object-contain rounded border border-slate-200 p-1" /> : <p className="mt-2 text-amber-700">No signature is registered on this user account.</p>}
            <label className="mt-2 block text-xs font-semibold">Update this user's signature
              <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => { void uploadSignature(event.target.files?.[0]); event.currentTarget.value = ''; }} className="mt-1 block w-full text-xs" />
            </label>
          </div>
        ) : <p className="text-xs text-amber-700">{usersLoading ? 'Loading authorised users…' : `No active user with the ${signer.role.replace('_', ' ')} role is selected.`}</p>}
      </div>
    );
  };
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-400">
            <FileText className="h-5 w-5" />
            <span className="text-xs font-black uppercase tracking-[0.16em]">Super Admin · Document Studio</span>
          </div>
          <h2 className="mt-1 text-2xl font-black text-slate-900 dark:text-white">Document Studio</h2>
          <p className="mt-1 max-w-3xl text-sm text-slate-500 dark:text-slate-400">
            Edit an existing document template and see a sample preview update immediately. Changes are saved to the existing document CMS settings.
          </p>
        </div>
        <button type="button" onClick={handleSave} disabled={saving} className="inline-flex items-center gap-2 rounded-xl bg-emerald-800 px-4 py-2.5 text-sm font-bold text-white hover:bg-emerald-900 disabled:cursor-not-allowed disabled:opacity-60">
          <Save className="h-4 w-4" /> {saving ? 'Saving…' : 'Save template'}
        </button>
      </div>
      {notice && (
        <div className={`flex items-center gap-2 rounded-xl border p-3 text-sm ${notice.type === 'success' ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200' : 'border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200'}`}>
          {notice.type === 'success' ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <AlertCircle className="h-4 w-4 shrink-0" />}
          {notice.text}
        </div>
      )}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(320px,0.9fr)_minmax(480px,1.1fr)]">
        <section className="min-w-0 space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div>
            <label htmlFor="document-studio-document-select" className="mb-1 block text-xs font-bold uppercase tracking-wide text-slate-500">Choose document</label>
            <select id="document-studio-document-select" value={selectedId} onChange={(event) => { setSelectedId(event.target.value); setNotice(null); }} className="w-full rounded-xl border border-slate-300 bg-white p-3 text-sm font-semibold text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-white">
              {DOCUMENTS.map((doc) => <option key={doc.id} value={doc.id}>{doc.label}</option>)}
            </select>
            <p className="mt-2 text-xs text-slate-500">{selectedDocument.description}</p>
          </div>
          <div className="rounded-xl border border-slate-200 p-3 space-y-3 dark:border-slate-700">
            <div className="text-xs font-black uppercase tracking-wide text-slate-600 dark:text-slate-300">Editable document labels and captions</div>
            <p className="text-[11px] text-slate-500">Edit the visible labels and table headings used by this document. These settings affect future generated documents only.</p>
            <div className="grid grid-cols-1 gap-2">
              {Object.entries(DOCUMENT_TEXT_DEFAULTS).filter(([key]) => key.startsWith(({ 'admission-letter':'admissionLetter','result-slip':'resultSlip','statement-of-result':'statement','transcript':'transcript','final-certificate':'certificate','payment-receipt':'receipt','student-id-card':'studentIdCard' } as Record<string,string>)[selectedDocument.id] + '.')).map(([key, fallback]) => (
                <label key={key} className="block text-xs font-semibold text-slate-600 dark:text-slate-300">{key.split('.').slice(1).join(' ').replace(/[A-Z]/g, (letter) => ' ' + letter).replace(/^./, (letter) => letter.toUpperCase())}
                  <input value={readValue(`documentText:${key}`)} onChange={(event) => setValue(`documentText:${key}`, event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2.5 dark:border-slate-700 dark:bg-slate-800" maxLength={500} />
                </label>
              ))}
            </div>
          </div>
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3 text-xs text-slate-700 dark:border-emerald-900 dark:bg-emerald-950/20 dark:text-slate-300">
            <div className="font-bold uppercase tracking-wide">Global template preview</div>
            <p className="mt-1">Sample values are used only to demonstrate placeholder placement. Saved wording, signatures, stamps and layout settings apply to future generations of this document type. Existing generated documents remain unchanged.</p>
          </div>

          <div id="document-editor-letterhead" className={`rounded-xl border border-slate-200 p-3 space-y-3 dark:border-slate-700 ${selectedSection === 'letterhead' ? 'ring-2 ring-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/20' : ''}`}>
            <div className="text-xs font-black uppercase tracking-wide text-slate-600 dark:text-slate-300">Institution letterhead · shared settings</div>
            {([
              ['institutionName', 'Institution name'],
              ['shortName', 'Institution short name'],
              ['motto', 'Institution motto'],
              ['address', 'Address'],
              ['contactEmail', 'Contact email'],
              ['contactPhone', 'Contact phone'],
              ['websiteUrl', 'Website'],
            ] as const).map(([key, label]) => (
              <label key={key} className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                {label}
                <input value={readValue(key)} onChange={(event) => setValue(key, event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2.5 dark:border-slate-700 dark:bg-slate-800" maxLength={500} />
              </label>
            ))}
            <div className="text-xs font-semibold text-slate-600 dark:text-slate-300">Institution logo</div>
            {readValue('logoUrl') && <img src={readValue('logoUrl')} alt="Institution logo" className="h-16 max-w-full object-contain" />}
            <input aria-label="Institution logo image" type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => { void handleImageUpload('logoUrl', event.target.files?.[0]); event.currentTarget.value = ''; }} className="block w-full text-xs" />
            {readValue('logoUrl') && <button type="button" onClick={() => setValue('logoUrl', '')} className="text-xs font-semibold text-red-600">Remove logo</button>}
            <p className="text-[11px] text-slate-500">These letterhead settings are shared across document types.</p>
          </div>

          {selectedDocument.headingKey && (
            <label id="document-editor-heading" className={`block rounded-lg p-2 text-xs font-bold text-slate-700 dark:text-slate-200 ${selectedSection === 'heading' ? 'ring-2 ring-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/20' : ''}`}>
              Document heading
              <input value={readValue(selectedDocument.headingKey)} onChange={(event) => setValue(selectedDocument.headingKey!, event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2.5 dark:border-slate-700 dark:bg-slate-800" maxLength={200} />
            </label>
          )}
          {selectedDocument.frontHeaderKey && (
            <label id="document-editor-frontHeader" className={`block rounded-lg p-2 text-xs font-bold text-slate-700 dark:text-slate-200 ${selectedSection === 'frontHeader' ? 'ring-2 ring-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/20' : ''}`}>
              ID card front header
              <textarea rows={2} value={readValue(selectedDocument.frontHeaderKey)} onChange={(event) => setValue(selectedDocument.frontHeaderKey!, event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2.5 dark:border-slate-700 dark:bg-slate-800" maxLength={500} />
            </label>
          )}
          {selectedDocument.backHeaderKey && (
            <label id="document-editor-backHeader" className={`block rounded-lg p-2 text-xs font-bold text-slate-700 dark:text-slate-200 ${selectedSection === 'backHeader' ? 'ring-2 ring-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/20' : ''}`}>
              ID card reverse header
              <textarea rows={2} value={readValue(selectedDocument.backHeaderKey)} onChange={(event) => setValue(selectedDocument.backHeaderKey!, event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2.5 dark:border-slate-700 dark:bg-slate-800" maxLength={500} />
            </label>
          )}
          <label id="document-editor-body" className={`block rounded-lg p-2 text-xs font-bold text-slate-700 dark:text-slate-200 ${selectedSection === 'body' ? 'ring-2 ring-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/20' : ''}`}>
            Document body template
            <textarea rows={12} value={readValue(selectedDocument.bodyKey)} onChange={(event) => setValue(selectedDocument.bodyKey, event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-3 font-mono text-xs leading-6 dark:border-slate-700 dark:bg-slate-800" maxLength={50000} placeholder="Write the document wording here. Use placeholders such as {{fullName}}, {{matricNumber}}, {{programmeName}}, {{departmentName}} and {{session}}." />
          </label>
          <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/70">
            <div className="mb-2 text-xs font-bold text-slate-700 dark:text-slate-200">Available sample fields</div>
            <div className="flex flex-wrap gap-1.5">
              {Object.keys(SAMPLE_FIELDS).map((field) => <span key={field} className="rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-[10px] text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">{'{{' + field + '}}'}</span>)}
            </div>
            <p className="mt-2 text-[11px] text-slate-500">These are illustrative preview values, not live student, applicant or payment records. Actual record values are inserted by the document generation workflow.</p>
          </div>
          <label id="document-editor-footer" className={`block rounded-lg p-2 text-xs font-bold text-slate-700 dark:text-slate-200 ${selectedSection === 'footer' ? 'ring-2 ring-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/20' : ''}`}>
            Document footer
            <textarea rows={4} value={readValue(selectedDocument.footerKey)} onChange={(event) => setValue(selectedDocument.footerKey, event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-3 text-xs leading-5 dark:border-slate-700 dark:bg-slate-800" maxLength={50000} />
          </label>
          <div className="space-y-3">
            <h3 className="text-xs font-black uppercase tracking-wide text-slate-500">Signatures and official branding</h3>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">{selectedDocument.signers.map(renderSigner)}</div>
            {selectedDocument.stampKey && (
              <div id="document-editor-stamp" className={`rounded-xl border border-slate-200 p-3 dark:border-slate-700 ${selectedSection === 'stamp' ? 'ring-2 ring-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/20' : ''}`}>
                <div className="mb-2 flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-200"><ImagePlus className="h-4 w-4" /> Official stamp</div>
                {readValue(selectedDocument.stampKey) && <img src={readValue(selectedDocument.stampKey)} alt="Official document stamp" className="mb-2 h-20 max-w-full object-contain" />}
                <input aria-label="Official stamp image" type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => { void handleImageUpload(selectedDocument.stampKey!, event.target.files?.[0]); event.currentTarget.value = ''; }} className="block w-full text-xs" />
                {readValue(selectedDocument.stampKey) && <button type="button" onClick={() => setValue(selectedDocument.stampKey!, '')} className="mt-2 text-xs font-semibold text-red-600">Remove stamp</button>}
              </div>
            )}
          </div>
        </section>
        <section className="min-w-0 rounded-2xl border border-slate-200 bg-slate-100 p-4 dark:border-slate-800 dark:bg-slate-950">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-black text-slate-800 dark:text-slate-100"><Eye className="h-4 w-4" /> Live preview</div>
            <span className="rounded-full bg-amber-100 px-2.5 py-1 text-[10px] font-bold text-amber-900">SAMPLE TEMPLATE</span>
          </div>
          <div className="max-h-[78vh] overflow-auto rounded-xl bg-slate-300 p-3 dark:bg-slate-800 sm:p-5">
            <PrintSlipModal
              isOpen={true}
              onClose={() => undefined}
              type={previewType}
              data={previewData}
              settings={previewSettings}
              studioPreview={true}
              onStudioSectionSelect={(section) => setSelectedSection(section === 'signer' ? `signer-${selectedDocument.signers[0].imageKey}` : section)}
            />
          </div>
          <p className="mt-3 flex items-start gap-2 text-[11px] text-slate-500"><RotateCcw className="mt-0.5 h-3.5 w-3.5 shrink-0" /> This is the existing document renderer using sample-only record values and the current saved CMS template. No student or payment record is loaded.</p>
        </section>
      </div>
    </div>
  );
};
export default DocumentStudio;