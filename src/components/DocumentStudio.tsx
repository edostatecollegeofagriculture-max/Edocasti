import React, { useEffect, useMemo, useState } from 'react';
import { Eye, FileText, ImagePlus, Save, CheckCircle2, AlertCircle, RotateCcw } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import { readImageFileAsDataUrl } from '../utils/imageUpload';

type SignerDefinition = {
  label: string;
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
    footerKey: 'admissionLetterFooter',
    stampKey: 'schoolStampUrl',
    signers: [{ label: 'Registrar', imageKey: 'registrarSignatureUrl' }],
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
      { label: 'Registrar', nameKey: 'studentIdCardRegistrarName', titleKey: 'studentIdCardRegistrarTitle', imageKey: 'studentIdCardRegistrarSignatureUrl' },
      { label: 'Rector', nameKey: 'studentIdCardRectorName', titleKey: 'studentIdCardRectorTitle', imageKey: 'studentIdCardRectorSignatureUrl' },
    ],
  },
  {
    id: 'result-slip',
    label: 'Academic Result Slip',
    description: 'Academic result presentation and approval signatories.',
    bodyKey: 'resultSlipTemplate',
    footerKey: 'resultSlipFooter',
    stampKey: 'resultSlipSchoolStampUrl',
    signers: [
      { label: 'Registrar', nameKey: 'resultSlipRegistrarName', titleKey: 'resultSlipRegistrarTitle', imageKey: 'resultSlipRegistrarSignatureUrl' },
      { label: 'Examination Officer', nameKey: 'resultSlipExamOfficerName', titleKey: 'resultSlipExamOfficerTitle', imageKey: 'resultSlipExamOfficerSignatureUrl' },
    ],
  },
  {
    id: 'statement-of-result',
    label: 'Paid Statement of Result',
    description: 'The separately issued, payment-gated statement of result.',
    bodyKey: 'statementOfResultTemplate',
    footerKey: 'statementOfResultFooter',
    stampKey: 'statementOfResultSchoolStampUrl',
    signers: [
      { label: 'Registrar', nameKey: 'statementOfResultRegistrarName', titleKey: 'statementOfResultRegistrarTitle', imageKey: 'statementOfResultRegistrarSignatureUrl' },
      { label: 'Examination Officer', nameKey: 'statementOfResultExamOfficerName', titleKey: 'statementOfResultExamOfficerTitle', imageKey: 'statementOfResultExamOfficerSignatureUrl' },
    ],
  },
  {
    id: 'transcript',
    label: 'Academic Transcript',
    description: 'Transcript wording, footer, Registrar and Rector branding.',
    bodyKey: 'transcriptTemplate',
    footerKey: 'transcriptFooter',
    stampKey: 'transcriptSchoolStampUrl',
    signers: [
      { label: 'Registrar', nameKey: 'transcriptRegistrarName', titleKey: 'transcriptRegistrarTitle', imageKey: 'transcriptRegistrarSignatureUrl' },
      { label: 'Rector', nameKey: 'transcriptRectorName', titleKey: 'transcriptRectorTitle', imageKey: 'transcriptRectorSignatureUrl' },
    ],
  },
  {
    id: 'final-certificate',
    label: 'Final Certificate',
    description: 'Certificate wording, award footer and official signatories.',
    bodyKey: 'finalCertificateTemplate',
    footerKey: 'finalCertificateFooter',
    stampKey: 'finalCertificateSchoolStampUrl',
    signers: [
      { label: 'Registrar', nameKey: 'finalCertificateRegistrarName', titleKey: 'finalCertificateRegistrarTitle', imageKey: 'finalCertificateRegistrarSignatureUrl' },
      { label: 'Rector', nameKey: 'finalCertificateRectorName', titleKey: 'finalCertificateRectorTitle', imageKey: 'finalCertificateRectorSignatureUrl' },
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
    signers: [{ label: 'Bursar', nameKey: 'paymentReceiptBursarName', titleKey: 'paymentReceiptBursarTitle', imageKey: 'paymentReceiptBursarSignatureUrl' }],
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

const DOCUMENT_SETTING_KEYS = Array.from(new Set(
  DOCUMENTS.flatMap((doc) => [
    doc.bodyKey,
    doc.footerKey,
    doc.headingKey,
    doc.frontHeaderKey,
    doc.backHeaderKey,
    doc.stampKey,
    ...doc.signers.flatMap((signer) => [signer.nameKey, signer.titleKey, signer.imageKey]),
  ].filter((key): key is string => Boolean(key)))
));

const substituteFields = (value: string, fields: Record<string, string>) =>
  value.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key: string) => fields[key] ?? match);

export const DocumentStudio: React.FC = () => {
  const { settings, refreshSettings } = useAuth();
  const [selectedId, setSelectedId] = useState(DOCUMENTS[0].id);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [selectedSection, setSelectedSection] = useState('body');
  const [students, setStudents] = useState<any[]>([]);
  const [studentsLoading, setStudentsLoading] = useState(true);
  const [studentSearch, setStudentSearch] = useState('');
  const [selectedStudentId, setSelectedStudentId] = useState('');
  const [studentLoadError, setStudentLoadError] = useState('');

  const selectedDocument = useMemo(
    () => DOCUMENTS.find((doc) => doc.id === selectedId) || DOCUMENTS[0],
    [selectedId]
  );
  const selectedStudent = useMemo(() => students.find((student) => String(student.id) === selectedStudentId) || null, [students, selectedStudentId]);
  const visibleStudents = useMemo(() => {
    const query = studentSearch.trim().toLowerCase();
    return (query ? students.filter((student) => [student.fullName, student.matricNumber, student.email].some((value) => String(value || '').toLowerCase().includes(query))) : students).slice(0, 100);
  }, [students, studentSearch]);

  useEffect(() => {
    let active = true;
    setStudentsLoading(true);
    api.getStudents().then((response) => {
      if (!active) return;
      if (!response.success) throw new Error('The server did not return student records.');
      setStudents(Array.isArray(response.students) ? response.students : []);
      setStudentLoadError('');
    }).catch((error) => {
      if (active) setStudentLoadError(error instanceof Error ? error.message : 'Could not load student records.');
    }).finally(() => { if (active) setStudentsLoading(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!settings) return;
    const next: Record<string, string> = {};
    DOCUMENT_SETTING_KEYS.forEach((key) => {
      next[key] = String((settings as unknown as Record<string, unknown>)[key] ?? '');
    });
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

  const previewSection = (section: string, content: React.ReactNode, className = '') => (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={selectedSection === section}
      aria-label={`Edit ${section.replace(/-/g, ' ')}`}
      onClick={(event) => { event.stopPropagation(); setSelectedSection(section); }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          event.stopPropagation();
          setSelectedSection(section);
        }
      }}
      className={`relative cursor-pointer rounded-md transition-shadow ${selectedSection === section ? 'z-10 outline outline-2 outline-emerald-500 outline-offset-2' : 'hover:outline hover:outline-2 hover:outline-emerald-300 hover:outline-offset-2'} ${className}`}
    >
      {content}
    </div>
  );

  const liveFields: Record<string, string> = {
    ...SAMPLE_FIELDS,
    ...(selectedStudent ? {
      fullName: String(selectedStudent.fullName || ''), studentName: String(selectedStudent.fullName || ''),
      matricNumber: String(selectedStudent.matricNumber || ''), studentId: String(selectedStudent.matricNumber || selectedStudent.id || ''),
      programmeName: String(selectedStudent.programmeName || ''), departmentName: String(selectedStudent.departmentName || ''),
      session: String(selectedStudent.academicSession || selectedStudent.session || ''), academicSession: String(selectedStudent.academicSession || selectedStudent.session || ''),
      level: String(selectedStudent.level || ''), date: new Date().toLocaleDateString(), payerName: String(selectedStudent.fullName || ''),
    } : {}),
  };
  const bodyPreview = substituteFields(readValue(selectedDocument.bodyKey), liveFields);
  const institutionName = String(settings?.institutionName || 'Edo State College of Agriculture, Science and Technology, Iguoriakhi');
  const institutionAddress = String(settings?.address || 'Iguoriakhi, Edo State, Nigeria');
  const isIdCard = selectedDocument.id === 'student-id-card';
  const previewHeading = substituteFields(readValue(selectedDocument.headingKey) || selectedDocument.label, liveFields);
  const logoUrl = String(settings?.logoUrl || '');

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
      const payload: Record<string, string> = {};
      DOCUMENT_SETTING_KEYS.forEach((key) => {
        if ([
          selectedDocument.bodyKey,
          selectedDocument.footerKey,
          selectedDocument.headingKey,
          selectedDocument.frontHeaderKey,
          selectedDocument.backHeaderKey,
          selectedDocument.stampKey,
          ...selectedDocument.signers.flatMap((signer) => [signer.nameKey, signer.titleKey, signer.imageKey]),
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
    const signature = readValue(signer.imageKey);
    return (
      <div id={`document-editor-signer-${signer.imageKey}`} key={signer.imageKey} className={`rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-2 ${selectedSection === `signer-${signer.imageKey}` ? 'ring-2 ring-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/20' : ''}`}>
        <h4 className="text-xs font-bold text-slate-800 dark:text-slate-100">{signer.label}</h4>
        {signer.nameKey && (
          <label className="block text-xs text-slate-600 dark:text-slate-300">
            Name
            <input value={readValue(signer.nameKey)} onChange={(event) => setValue(signer.nameKey!, event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 p-2" maxLength={200} />
          </label>
        )}
        {signer.titleKey && (
          <label className="block text-xs text-slate-600 dark:text-slate-300">
            Designation
            <input value={readValue(signer.titleKey)} onChange={(event) => setValue(signer.titleKey!, event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 p-2" maxLength={200} />
          </label>
        )}
        {signature && <img src={signature} alt={signer.label + ' signature'} className="h-14 max-w-full object-contain rounded border border-slate-200 p-1" />}
        <input aria-label={signer.label + ' signature image'} type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => { void handleImageUpload(signer.imageKey, event.target.files?.[0]); event.currentTarget.value = ''; }} className="block w-full text-xs" />
        {signature && <button type="button" onClick={() => setValue(signer.imageKey, '')} className="text-xs font-semibold text-red-600">Remove signature</button>}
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
            <label className="mb-1 block text-xs font-bold uppercase tracking-wide text-slate-500">Choose document</label>
            <select value={selectedId} onChange={(event) => { setSelectedId(event.target.value); setNotice(null); }} className="w-full rounded-xl border border-slate-300 bg-white p-3 text-sm font-semibold text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-white">
              {DOCUMENTS.map((doc) => <option key={doc.id} value={doc.id}>{doc.label}</option>)}
            </select>
            <p className="mt-2 text-xs text-slate-500">{selectedDocument.description}</p>
          </div>
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3 dark:border-emerald-900 dark:bg-emerald-950/20">
            <label className="mb-1 block text-xs font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">Preview data source</label>
            <input value={studentSearch} onChange={(event) => setStudentSearch(event.target.value)} placeholder="Search student name or matric number" className="mb-2 w-full rounded-lg border border-slate-300 bg-white p-2.5 text-sm dark:border-slate-700 dark:bg-slate-900" />
            <select value={selectedStudentId} onChange={(event) => setSelectedStudentId(event.target.value)} disabled={studentsLoading} className="w-full rounded-lg border border-slate-300 bg-white p-2.5 text-sm dark:border-slate-700 dark:bg-slate-900">
              <option value="">Institutional template preview (no student selected)</option>
              {visibleStudents.map((student) => <option key={student.id} value={String(student.id)}>{student.fullName || 'Unnamed student'} · {student.matricNumber || student.id}</option>)}
            </select>
            <p className="mt-1 text-[11px] text-slate-500">{studentsLoading ? 'Loading student records from the application database…' : `${students.length} student records available. Select a student to populate supported placeholders.`}</p>
            {studentLoadError && <p className="mt-1 text-xs text-red-600">{studentLoadError}</p>}
            {selectedStudent && <p className="mt-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">Using live record: {selectedStudent.fullName} ({selectedStudent.matricNumber || selectedStudent.id})</p>}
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
            <p className="mt-2 text-[11px] text-slate-500">Student fields populate from the selected database record. Payment-only fields remain examples until a real payment record is selected; this preview never changes student or payment data.</p>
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
            <span className={`rounded-full px-2.5 py-1 text-[10px] font-bold ${selectedStudent ? 'bg-emerald-100 text-emerald-900' : 'bg-amber-100 text-amber-900'}`}>{selectedStudent ? 'LIVE STUDENT DATA' : 'TEMPLATE MODE'}</span>
          </div>
          <div className="max-h-[78vh] overflow-auto rounded-xl bg-slate-300 p-3 dark:bg-slate-800 sm:p-5">
            {isIdCard ? (
              <div className="mx-auto grid max-w-[760px] grid-cols-1 gap-4 lg:grid-cols-2">
                <article className="aspect-[1.586/1] overflow-hidden rounded-xl border border-slate-300 bg-white p-4 text-slate-900 shadow-xl">
                  <div className="flex h-full flex-col">
                    {previewSection('frontHeader', <div className="flex items-center gap-2 border-b border-emerald-800 pb-2">
                      {logoUrl && <img src={logoUrl} alt="Institution logo" className="h-10 w-10 object-contain" />}
                      <div className="min-w-0 text-center">
                        <div className="whitespace-pre-wrap text-[9px] font-black leading-tight">{substituteFields(readValue(selectedDocument.frontHeaderKey) || institutionName, liveFields)}</div>
                        <div className="mt-0.5 text-[7px] text-slate-500">OFFICIAL STUDENT IDENTITY CARD</div>
                      </div>
                    </div>)}
                    <div className="flex flex-1 items-center gap-3 py-3">
                      {selectedStudent?.photoUrl ? <img src={selectedStudent.photoUrl} alt="Selected student" className="h-20 w-16 shrink-0 rounded border border-slate-300 object-cover" /> : <div className="flex h-20 w-16 shrink-0 items-center justify-center rounded border border-dashed border-slate-400 text-[8px] text-slate-400">PHOTO</div>}
                      <div className="min-w-0 space-y-1 text-[9px]">
                        <div className="font-black">{liveFields.fullName}</div>
                        <div>{liveFields.matricNumber}</div>
                        <div>{liveFields.programmeName}</div>
                        <div>{liveFields.session}</div>
                      </div>
                    </div>
                    {previewSection('footer', <div className="border-t border-slate-200 pt-1 text-center text-[7px] text-slate-500">{substituteFields(readValue(selectedDocument.footerKey), liveFields) || 'Property of the institution.'}</div>)}
                  </div>
                </article>
                <article className="aspect-[1.586/1] overflow-hidden rounded-xl border border-slate-300 bg-white p-4 text-slate-900 shadow-xl">
                  <div className="flex h-full flex-col">
                    {previewSection('backHeader', <div className="border-b border-emerald-800 pb-2 text-center text-[9px] font-black">{substituteFields(readValue(selectedDocument.backHeaderKey) || institutionName, liveFields)}</div>)}
                    {previewSection('body', <div className="min-h-16 flex-1 whitespace-pre-wrap py-3 text-[9px] leading-relaxed">{bodyPreview || 'Student card terms and verification information appear here.'}</div>)}
                    <div className="flex items-end justify-between gap-2">
                      <div className="text-[7px] text-slate-500">{institutionAddress}</div>
                      {selectedDocument.stampKey && readValue(selectedDocument.stampKey) && previewSection('stamp', <img src={readValue(selectedDocument.stampKey)} alt="Official stamp" className="h-12 w-12 object-contain" />)}
                    </div>
                  </div>
                </article>
              </div>
            ) : (
              <article className="relative mx-auto flex min-h-[760px] w-full max-w-[720px] flex-col overflow-hidden bg-white px-8 py-10 text-slate-900 shadow-xl sm:px-12 sm:py-14">
                {previewSection('heading', <header className="border-b-2 border-emerald-900 pb-4 text-center">
                  <div className="flex items-center justify-center gap-3">
                    {logoUrl && <img src={logoUrl} alt="Institution logo" className="h-14 w-14 object-contain" />}
                    <div>
                      <div className="text-sm font-black uppercase leading-tight sm:text-base">{institutionName}</div>
                      <div className="mt-1 text-[10px] text-slate-500">{institutionAddress}</div>
                      <div className="mt-1 text-[9px] font-semibold tracking-wide text-emerald-800">OFFICIAL INSTITUTIONAL DOCUMENT</div>
                    </div>
                  </div>
                </header>)}
                {previewSection(selectedDocument.headingKey ? 'heading' : 'body', <h3 className="mt-8 text-center text-base font-black uppercase tracking-wide sm:text-lg">{previewHeading}</h3>)}
                {previewSection('body', <div className="mt-8 min-h-24 flex-1 whitespace-pre-wrap text-[11px] leading-7 sm:text-xs">{bodyPreview || 'Your document body will appear here as you type in the editor.'}</div>)}
                <div className="mt-8 grid grid-cols-2 gap-6">
                  {selectedDocument.signers.map((signer) => previewSection(`signer-${signer.imageKey}`, <div className="min-w-0 text-center">
                      {readValue(signer.imageKey) && <img src={readValue(signer.imageKey)} alt={signer.label + ' signature'} className="mx-auto mb-1 h-12 max-w-full object-contain" />}
                      <div className="border-t border-slate-500 pt-1 text-[10px] font-bold">{readValue(signer.nameKey) || signer.label}</div>
                      <div className="text-[9px] text-slate-500">{readValue(signer.titleKey) || signer.label}</div>
                    </div>))}
                </div>
                {previewSection('footer', <div className="mt-5 flex items-end justify-between gap-4 border-t border-slate-200 pt-3">
                  <div className="max-w-[75%] whitespace-pre-wrap text-[9px] leading-4 text-slate-500">{substituteFields(readValue(selectedDocument.footerKey), liveFields)}</div>
                  {selectedDocument.stampKey && readValue(selectedDocument.stampKey) && previewSection('stamp', <img src={readValue(selectedDocument.stampKey)} alt="Official stamp" className="h-16 w-16 shrink-0 object-contain" />)}
                </div>)}
                <div className="pointer-events-none absolute bottom-1/2 left-0 right-0 -rotate-12 text-center text-4xl font-black tracking-[0.2em] text-slate-200/70">PREVIEW</div>
              </article>
            )}
          </div>
          <p className="mt-3 flex items-start gap-2 text-[11px] text-slate-500"><RotateCcw className="mt-0.5 h-3.5 w-3.5 shrink-0" /> Student identity fields and photo use the selected live database record. The layout remains a preview approximation; payment fields and the final document-specific renderer are not yet connected to a selected transaction.</p>
        </section>
      </div>
    </div>
  );
};

export default DocumentStudio;
