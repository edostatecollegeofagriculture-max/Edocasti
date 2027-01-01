import React, { useRef } from 'react';
import { useAppDialog } from './DialogProvider';
import { api } from '../services/api';
import { Printer, Download, X, CheckCircle, Shield, Award } from 'lucide-react';
import { InstitutionSettings } from '../types';
import { SchoolLogo } from './SchoolLogo';
import { StudentIdCard } from './StudentIdCard';

export type PrintDocumentType =
  | 'APPLICATION_SLIP'
  | 'ADMISSION_LETTER'
  | 'COURSE_REGISTRATION'
  | 'PAYMENT_RECEIPT'
  | 'RESULT_SLIP'
  | 'STUDENT_ID'
  | 'TRANSCRIPT'
  | 'FINAL_CERTIFICATE'
  | 'STATEMENT_OF_RESULT';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  type: PrintDocumentType;
  data: any;
  settings: InstitutionSettings | null;
  studioPreview?: boolean;
  onStudioSectionSelect?: (section: string) => void;
}

export const PrintSlipModal: React.FC<Props> = ({ isOpen, onClose, type, data, settings: currentSettings, studioPreview = false, onStudioSectionSelect }) => {
  const { showAlert } = useAppDialog();
  const docRef = useRef<HTMLDivElement | null>(null);
  const documentText = React.useMemo(() => { try { return JSON.parse(String((settings as any)?.documentStudioTextJson || '{}')) as Record<string, string>; } catch { return {}; } }, [settings]);
  const cmsText = (key: string, fallback: string) => String(documentText[key] ?? fallback);
  const [resultSlipSnapshot, setResultSlipSnapshot] = React.useState<any>(null);
  const isCurrentCmsPreview = data?.__currentCmsPreview === true;
  const documentCmsSnapshot =
    data?.documentCmsSnapshot ||
    data?.brandingSnapshot?.documentCmsSnapshot ||
    data?.receiptCmsSnapshot?.documentCmsSnapshot ||
    resultSlipSnapshot?.documentCmsSnapshot ||
    null;
  const settings = React.useMemo(
    () => !isCurrentCmsPreview && documentCmsSnapshot
      ? { ...(currentSettings || {}), ...documentCmsSnapshot }
      : currentSettings,
    [currentSettings, documentCmsSnapshot, isCurrentCmsPreview]
  );
  const [resultSlipSnapshotLoading, setResultSlipSnapshotLoading] = React.useState(false);
  const pendingResultSlipAction = useRef<'print' | 'download' | null>(null);
  const handleDownloadRef = useRef<(() => void) | null>(null);
  const studentIdPrintWindow = useRef<Window | null>(null);
  const printStudentIdCardRef = useRef<(() => void) | null>(null);

  React.useEffect(() => {
    if (!isOpen) {
      pendingResultSlipAction.current = null;
      setResultSlipSnapshotLoading(false);
      setResultSlipSnapshot(null);
      return;
    }

    if ((type !== 'RESULT_SLIP' && type !== 'STUDENT_ID') || !resultSlipSnapshot || !pendingResultSlipAction.current) {
      return;
    }

    const action = pendingResultSlipAction.current;
    pendingResultSlipAction.current = null;

    const timer = window.setTimeout(() => {
      if (action === 'print') {
        if (type === 'STUDENT_ID') {
          printStudentIdCardRef.current?.();
        } else {
          window.print();
        }
      } else {
        handleDownloadRef.current?.();
      }
      setResultSlipSnapshotLoading(false);
    }, 180);

    return () => window.clearTimeout(timer);
  }, [isOpen, type, resultSlipSnapshot]);


  // Prepare the Student ID branding snapshot as soon as its document window opens.
  React.useEffect(() => {
    if (!isOpen || !data || type !== 'STUDENT_ID' || studioPreview) return;
    if (resultSlipSnapshot?.docType === 'STUDENT_ID') return;

    let cancelled = false;
    setResultSlipSnapshotLoading(true);

    void api.getMyIdCard(true)
      .then((response) => {
        if (
          !response?.success ||
          response?.student?.idCardEligible !== true ||
          response?.student?.brandingSnapshot?.docType !== 'STUDENT_ID'
        ) {
          throw new Error('The Student ID Card branding snapshot could not be prepared.');
        }

        if (!cancelled) {
          setResultSlipSnapshot(response.student.brandingSnapshot);
        }
      })
      .catch((error) => {
        if (!cancelled) {
          void showAlert(
            error instanceof Error
              ? error.message
              : 'Unable to load the Student ID Card details.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setResultSlipSnapshotLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, type, data, resultSlipSnapshot, studioPreview]);

  if (!isOpen || !data) return null;

  const institutionName =
    settings?.institutionName || 'Edo State College of Agriculture, Science and Technology, Iguoriakhi';
  const shortName = settings?.shortName || 'EDOCASTI';
  const currentSession = settings?.currentSession || '2025/2026';
  const hasStudentIdCardSnapshot = resultSlipSnapshot?.docType === 'STUDENT_ID';
  const studentIdCardSettings = {
    ...settings,
    institutionName,
    shortName,
    studentIdCardTemplate: settings?.studentIdCardTemplate ?? '',

    studentIdCardRegistrarSignatureUrl: hasStudentIdCardSnapshot
      ? resultSlipSnapshot.registrarSignatureUrl || ''
      : settings?.studentIdCardRegistrarSignatureUrl,
    studentIdCardRectorSignatureUrl: hasStudentIdCardSnapshot
      ? resultSlipSnapshot.rectorSignatureUrl || ''
      : settings?.studentIdCardRectorSignatureUrl,
    studentIdCardSchoolStampUrl: hasStudentIdCardSnapshot
      ? resultSlipSnapshot.schoolStampUrl || ''
      : settings?.studentIdCardSchoolStampUrl,
    studentIdCardRegistrarTitle: hasStudentIdCardSnapshot
      ? resultSlipSnapshot.registrarTitle || 'College Registrar'
      : settings?.studentIdCardRegistrarTitle,
    studentIdCardRectorTitle: hasStudentIdCardSnapshot
      ? resultSlipSnapshot.rectorTitle || 'Rector / Provost'
      : settings?.studentIdCardRectorTitle,
    studentIdCardFooter: settings?.studentIdCardFooter ?? '',
  };

  const studentIdCardRegistrarName = hasStudentIdCardSnapshot
    ? resultSlipSnapshot.registrarDisplayName || ''
    : data?.student?.registrarDisplayName || '';

  const studentIdCardRectorName = hasStudentIdCardSnapshot
    ? resultSlipSnapshot.rectorDisplayName || ''
    : data?.student?.rectorDisplayName || '';

  const admissionFooterText =
    typeof data.admissionLetterFooterSnapshot === 'string'
      ? data.admissionLetterFooterSnapshot
      : (
          settings?.admissionLetterFooter ||
          `Official System Record generated from the ${shortName} Integrated College Management Portal. Verify via portal.edocasti.edu.ng.`
        );

  const person = data.student || data.applicant || data;

  const studentPhoto = data.photoUrl || person.photoUrl || '';
  const studentName =
    person.fullName ||
    data.fullName ||
    data.studentName ||
    [person.firstName || data.firstName, person.lastName || data.lastName]
      .filter(Boolean)
      .join(' ') ||
    'Student';
  const matricNumber =
    person.matricNumber ||
    data.matricNumber ||
    data.applicationNumber ||
    '';

  const admissionReference =
    data.applicationNumber ||
    person.applicationNumber ||
    data.documentNumber ||
    data.reference ||
    matricNumber ||
    'N/A';

  const admissionFirstName =
    person.firstName ||
    data.firstName ||
    studentName.split(' ')[0] ||
    'Applicant';

  const admissionLastName =
    person.lastName ||
    data.lastName ||
    '';

  const admissionProgramme =
    person.programmeName ||
    data.programmeName ||
    person.programme?.name ||
    data.programme?.name ||
    'National Diploma in Agricultural Technology';

  const admissionSession =
    data.session ||
    person.session ||
    currentSession;

  const admissionLetterTemplateSnapshot =
    typeof data.admissionLetterTemplateSnapshot === 'string' &&
    data.admissionLetterTemplateSnapshot.trim()
      ? data.admissionLetterTemplateSnapshot
      : (isCurrentCmsPreview ? String(settings?.admissionLetterTemplate || 'Congratulations! Following your successful screening for the {{session}} academic session, you are hereby offered Provisional Admission into {{programmeName}} ({{certificationLevel}}) in the Department of {{departmentName}}, {{schoolName}} at Edo State College of Agriculture, Science and Technology, Iguoriakhi. Your Matriculation Number is {{matricNumber}}.') : null);
  const admissionLevel = String(
    data.certificationLevel || person.certificationLevel || data.level || person.level || ''
  );
  const certificationLevel = /HND/i.test(admissionLevel)
    ? 'HND'
    : /ND/i.test(admissionLevel)
      ? 'ND'
      : admissionLevel;
  const admissionLetterTemplateValues: Record<string, string> = {
    fullName: studentName,
    programmeName: admissionProgramme,
    departmentName: data.departmentName || person.departmentName || '',
    schoolName: data.schoolName || person.schoolName || institutionName,
    session: admissionSession,
    matricNumber: person.matricNumber || data.matricNumber || data.admittedMatricNumber || person.admittedMatricNumber || '',
    certificationLevel,
    studentName,
    payerName: data.receiptDetails?.payerName || data.payerName || studentName,
    feeDescription: data.receiptDetails?.feeDescription || data.feeDescription || 'School fee payment',
    amount: Number(data.amount || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    receiptNumber: data.receiptNumber || data.documentNumber || 'PREVIEW ONLY',
    paymentReference: data.receiptDetails?.paymentReference || data.paymentReference || 'PREVIEW ONLY',
    semester: data.semester || 'First Semester',
    level: data.level || person.level || 'ND I',
    cgpa: String(data.cgpa ?? person.cgpa ?? '4.25'),
  };
  const admissionLetterBody = admissionLetterTemplateSnapshot
    ? admissionLetterTemplateSnapshot.replace(
        /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g,
        (_match: string, key: string) => admissionLetterTemplateValues[key] ?? ''
      )
    : '';

  const resolvedStudentIdCardFooter = String(
    studentIdCardSettings.studentIdCardFooter || ''
  ).replace(
    /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g,
    (_match: string, key: string) => admissionLetterTemplateValues[key] ?? ''
  );

  const admissionDate =
    data.decisionAt ||
    data.generatedAt ||
    person.decisionAt ||
    person.createdAt;


  const transcriptBranding = type === 'TRANSCRIPT' ? data?.brandingSnapshot || null : null;
  const statementOfResultBranding = type === 'STATEMENT_OF_RESULT' ? data?.brandingSnapshot || null : null;
  const certificateBranding = type === 'FINAL_CERTIFICATE' ? data?.brandingSnapshot || null : null;

  const resolveCurrentCmsTemplate = (template: unknown) =>
    String(template || '').replace(
      /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g,
      (_match: string, key: string) => admissionLetterTemplateValues[key] ?? ''
    );

  const statementOfResultTemplate = resolveCurrentCmsTemplate(
    isCurrentCmsPreview
      ? (settings?.statementOfResultTemplate || 'This statement confirms the academic results and standing recorded for {{fullName}} ({{matricNumber}}) in the {{session}} academic session.')
      : statementOfResultBranding?.template
  );


  // Issued receipts use their saved CMS snapshot. Current-CMS previews use live settings.
  const paymentReceiptCms = isCurrentCmsPreview
    ? settings
    : (data?.receiptCmsSnapshot || null);

  const paymentReceiptHeading =
    paymentReceiptCms?.paymentReceiptHeading ||
    'Official Bursary Electronic Payment Receipt';

  const paymentReceiptTemplate = resolveCurrentCmsTemplate(
    paymentReceiptCms?.paymentReceiptTemplate || (isCurrentCmsPreview ? 'Payment received from {{payerName}} for {{feeDescription}}. Amount paid: {{amount}}. Receipt reference: {{receiptNumber}}. Payment reference: {{paymentReference}}.' : '')
  );

  const paymentReceiptFooter = resolveCurrentCmsTemplate(
    paymentReceiptCms?.paymentReceiptFooter || (isCurrentCmsPreview ? 'This is a computer-generated payment receipt. Keep it for your records and quote the receipt reference for payment enquiries.' : '')
  );
const renderSnapshotStamp = (
  snapshot: any,
  fallbackUrl: string | undefined
) => {
  const stampUrl = snapshot ? snapshot.schoolStampUrl : fallbackUrl;

  if (stampUrl) {
    return (
      <div className="flex items-center justify-center min-w-[100px]">
        <img src={stampUrl} alt="Official school stamp" className="max-h-24 max-w-28 object-contain" />
      </div>
    );
  }

  return snapshot ? null : renderOfficialStamp();
};
const printStudentIdCard = () => {
    const printWindow = studentIdPrintWindow.current;
    const sourceLayout = docRef.current?.querySelector('.student-id-print-layout');

    if (!printWindow || printWindow.closed) {
      void showAlert('The Student ID print window is no longer available. Please click Print / Save PDF again.');
      return;
    }

    if (!sourceLayout) {
      void showAlert('The Student ID card faces could not be prepared for printing.');
      printWindow.close();
      studentIdPrintWindow.current = null;
      return;
    }

    const styles = Array.from(
      document.querySelectorAll('link[rel="stylesheet"], style')
    ).map((node) => node.outerHTML).join('\n');

    const layout = sourceLayout.cloneNode(true) as HTMLElement;
    layout.className = 'student-id-print-layout';

    const printHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Student Identification Card</title>
  ${styles}
  <style>
    @page {
      size: A4 landscape;
      margin: 8mm;
    }

    html, body {
      margin: 0 !important;
      padding: 0 !important;
      width: 100% !important;
      background: #ffffff !important;
    }

    #printable-slip.student-id-print-only {
      display: block !important;
      position: static !important;
      width: 100% !important;
      height: auto !important;
      max-height: none !important;
      overflow: visible !important;
      padding: 0 !important;
      margin: 0 !important;
      background: #ffffff !important;
    }

    #printable-slip, #printable-slip * {
      visibility: visible !important;
    }

    .student-id-print-layout {
      display: grid !important;
      grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
      align-items: center !important;
      gap: 8mm !important;
      width: 100% !important;
      margin: 0 !important;
    }

    .student-id-print-layout > div {
      display: block !important;
      width: 100% !important;
      max-width: none !important;
      margin: 0 !important;
      break-inside: avoid !important;
    }

    .student-id-print-layout > div > div {
      width: 100% !important;
      height: auto !important;
      aspect-ratio: 1.586 / 1 !important;
      perspective: none !important;
      transform: none !important;
      transform-style: flat !important;
      transition: none !important;
    }

    .student-id-print-layout > div > div > div {
      backface-visibility: visible !important;
      -webkit-backface-visibility: visible !important;
      transform: none !important;
      print-color-adjust: exact !important;
      -webkit-print-color-adjust: exact !important;
    }

    .student-id-print-layout .overflow-y-auto {
      overflow: visible !important;
    }

    img {
      print-color-adjust: exact !important;
      -webkit-print-color-adjust: exact !important;
    }

    @media print {
      html, body {
        -webkit-print-color-adjust: exact !important;
        print-color-adjust: exact !important;
      }
    }
  </style>
</head>
<body>
  <div id="printable-slip" class="student-id-print-only">
    ${layout.outerHTML}
  </div>
</body>
</html>`;

    printWindow.document.open();
    printWindow.document.write(printHtml);
    printWindow.document.close();

    const images = Array.from(printWindow.document.images);

    const imagesReady = Promise.all(
      images.map((img) => {
        if (img.complete) return Promise.resolve();

        return new Promise<void>((resolve) => {
          img.addEventListener('load', () => resolve(), { once: true });
          img.addEventListener('error', () => resolve(), { once: true });
        });
      })
    );

    printWindow.onafterprint = () => {
      if (studentIdPrintWindow.current === printWindow) {
        studentIdPrintWindow.current = null;
      }
      if (!printWindow.closed) printWindow.close();
    };

    void imagesReady.then(() => {
      window.setTimeout(() => {
        if (printWindow.closed) return;
        printWindow.focus();
        printWindow.print();
      }, 500);
    });
  };

  printStudentIdCardRef.current = printStudentIdCard;

  const handlePrint = () => {
    if (type === 'STUDENT_ID') {
      if (resultSlipSnapshotLoading) return;

      // Open synchronously from the button click so the browser allows the popup.
      const printWindow = window.open('', '_blank', 'width=1100,height=800');

      if (!printWindow) {
        void showAlert('Your browser blocked the print window. Please allow pop-ups for this portal and try again.');
        return;
      }

      studentIdPrintWindow.current = printWindow;
      printWindow.document.open();
      printWindow.document.write(
        '<!DOCTYPE html><html><head><title>Preparing Student ID Card</title></head><body style="font-family:Arial,sans-serif;padding:32px"><p>Preparing your Student ID Card for printing...</p></body></html>'
      );
      printWindow.document.close();

      setResultSlipSnapshotLoading(true);
      pendingResultSlipAction.current = 'print';

      void api.getMyIdCard(true).then((response) => {
        if (!response?.success || response?.student?.idCardEligible !== true || response?.student?.brandingSnapshot?.docType !== 'STUDENT_ID') {
          throw new Error('The Student ID Card branding snapshot could not be prepared. Please confirm your card eligibility.');
        }
        setResultSlipSnapshot(response.student.brandingSnapshot);
      }).catch((error) => {
        pendingResultSlipAction.current = null;
        setResultSlipSnapshotLoading(false);
        if (studentIdPrintWindow.current && !studentIdPrintWindow.current.closed) {
          studentIdPrintWindow.current.close();
        }
        studentIdPrintWindow.current = null;
        void showAlert(error instanceof Error ? error.message : 'Unable to prepare the Student ID Card for printing.');
      });

      return;
    }

    if (type !== 'RESULT_SLIP') {
      window.print();
      return;
    }

    if (resultSlipSnapshotLoading) return;

    setResultSlipSnapshotLoading(true);
    pendingResultSlipAction.current = 'print';

    void api.getOrCreateResultSlipBrandingSnapshot({
      session: data?.session || currentSession || '',
      semester: data?.semester || '',
    }).then((response) => {
      if (!response?.success || !response?.snapshot) {
        throw new Error('The Statement of Result branding snapshot was not returned.');
      }
      setResultSlipSnapshot(response.snapshot);
    }).catch((error) => {
      pendingResultSlipAction.current = null;
      setResultSlipSnapshotLoading(false);
      void showAlert(error instanceof Error ? error.message : 'Unable to prepare the Statement of Result for printing.');
    });
  };

  const handleDownload = () => {
    if (type === 'STUDENT_ID' && resultSlipSnapshot?.docType !== 'STUDENT_ID') {
      if (resultSlipSnapshotLoading) return;

      setResultSlipSnapshotLoading(true);
      pendingResultSlipAction.current = 'download';

      void api.getMyIdCard(true).then((response) => {
        if (!response?.success || response?.student?.idCardEligible !== true || response?.student?.brandingSnapshot?.docType !== 'STUDENT_ID') {
          throw new Error('The Student ID Card branding snapshot could not be prepared. Please confirm your card eligibility.');
        }
        setResultSlipSnapshot(response.student.brandingSnapshot);
      }).catch((error) => {
        pendingResultSlipAction.current = null;
        setResultSlipSnapshotLoading(false);
        void showAlert(error instanceof Error ? error.message : 'Unable to prepare the Student ID Card for download.');
      });

      return;
    }
    if (type === 'RESULT_SLIP' && !resultSlipSnapshot) {
      if (resultSlipSnapshotLoading) return;

      setResultSlipSnapshotLoading(true);
      pendingResultSlipAction.current = 'download';

      void api.getOrCreateResultSlipBrandingSnapshot({
        session: data?.session || currentSession || '',
        semester: data?.semester || '',
      }).then((response) => {
        if (!response?.success || !response?.snapshot) {
          throw new Error('The Statement of Result branding snapshot was not returned.');
        }
        setResultSlipSnapshot(response.snapshot);
      }).catch((error) => {
        pendingResultSlipAction.current = null;
        setResultSlipSnapshotLoading(false);
        void showAlert(error instanceof Error ? error.message : 'Unable to prepare the Statement of Result for download.');
      });

      return;
    }
    const htmlContent = docRef.current?.innerHTML || '';
    const title = `${shortName}_${type}_${(matricNumber || 'document').replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    const fullHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>${title}</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <style>
    body {
      font-family: system-ui, -apple-system, sans-serif;
      padding: 32px;
      background: #ffffff;
      color: #0f172a;
    }

    @page {
      size: ${type === 'STUDENT_ID' ? 'A4 landscape' : 'A4'};
      margin: ${type === 'STUDENT_ID' ? '8mm' : '14mm'};
    }

    @media print {
      body { padding: 0; }

      #printable-slip.student-id-print-only {
        height: auto !important;
        min-height: 0 !important;
        max-height: none !important;
        overflow: visible !important;
      }


      .student-id-print-layout {
        display: grid !important;
        grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
        gap: 8mm !important;
        width: 100% !important;
        align-items: center !important;
      }

      .student-id-print-layout > div {
        width: 100% !important;
        max-width: none !important;
        margin: 0 !important;
        break-inside: avoid !important;
      }
    }
  </style>
</head>
<body>
  <div style="max-width: 820px; margin: 0 auto;">${htmlContent}</div>
</body>
</html>`;
    const blob = new Blob([fullHtml], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${title}.html`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const studioSignerSectionKeys: Partial<Record<PrintDocumentType, string[]>> = {
    ADMISSION_LETTER: ['signer-registrarSignatureUrl'],
    RESULT_SLIP: ['signer-resultSlipRegistrarSignatureUrl', 'signer-resultSlipExamOfficerSignatureUrl'],
    STATEMENT_OF_RESULT: ['signer-statementOfResultRegistrarSignatureUrl', 'signer-statementOfResultExamOfficerSignatureUrl'],
    TRANSCRIPT: ['signer-transcriptRegistrarSignatureUrl', 'signer-transcriptRectorSignatureUrl'],
    FINAL_CERTIFICATE: ['signer-finalCertificateRegistrarSignatureUrl', 'signer-finalCertificateRectorSignatureUrl'],
    PAYMENT_RECEIPT: ['signer-paymentReceiptBursarSignatureUrl'],
  };
  let studioSignerIndex = 0;

  const renderOfficialSignature = (
    sigUrl: string | undefined,
    fallbackText: string,
    signerName: string,
    signerTitle: string
  ) => (
    <div data-studio-section={studioPreview ? (studioSignerSectionKeys[type]?.[studioSignerIndex++] || "signer") : undefined} className="text-center min-w-[160px]">
      <div className="h-12 flex items-end justify-center pb-1">
        {sigUrl ? (
          <img src={sigUrl} alt="Official signature" className="max-h-11 object-contain" />
        ) : (
          <span className="font-serif italic text-lg text-slate-700">{fallbackText}</span>
        )}
      </div>
      <div className="border-t border-slate-400 pt-1 font-bold text-xs uppercase text-slate-900">
        {signerName}
      </div>
      <div className="text-[11px] text-slate-500">{signerTitle}</div>
    </div>
  );

  const renderOfficialStamp = (stampUrl: string | undefined = settings?.schoolStampUrl) => (
    <div data-studio-section="stamp" className="flex flex-col items-center justify-center">
      {stampUrl ? (
        <img
          src={stampUrl}
          alt="Official College Stamp"
          className="w-24 h-24 object-contain"
        />
      ) : (
        <div className="w-24 h-24 rounded-full border-2 border-dashed border-emerald-800 flex flex-col items-center justify-center text-[9px] font-black text-emerald-900 uppercase text-center p-2 -rotate-6">
          <span>{shortName}</span>
          <span>{cmsText("shared.officialSeal", "OFFICIAL SEAL")}</span>
          <span>{cmsText("shared.stampLocation", "IGUORIAKHI")}</span>
        </div>
      )}
    </div>
  );

  const renderPassportBox = (label = 'Candidate Photo') => (
    <div className="w-24 h-28 rounded-xl border-2 border-emerald-800 bg-slate-100 overflow-hidden flex items-center justify-center shrink-0 shadow-xs">
      {studentPhoto ? (
        <img src={studentPhoto} alt={studentName} className="w-full h-full object-cover" />
      ) : (
        <div className="text-center p-2 text-[9px] font-bold text-slate-400 uppercase">{label}</div>
      )}
    </div>
  );

  handleDownloadRef.current = handleDownload;

  return (
    <div className={studioPreview ? "relative w-full" : "fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 backdrop-blur-xs p-4 overflow-y-auto"}>
      <style>{`
        @page {
          size: ${type === 'STUDENT_ID' ? 'A4 landscape' : 'A4'};
          margin: ${type === 'STUDENT_ID' ? '8mm' : '14mm'};
        }

        @media print {
          body * {
            visibility: hidden !important;
          }

          .fixed.inset-0 {
            position: static !important;
            display: block !important;
            width: 100% !important;
            height: auto !important;
            min-height: 0 !important;
            max-height: none !important;
            overflow: visible !important;
            padding: 0 !important;
            margin: 0 !important;
            background: white !important;
            backdrop-filter: none !important;
            -webkit-backdrop-filter: none !important;
          }

          .fixed.inset-0 > div {
            position: static !important;
            display: block !important;
            width: 100% !important;
            max-width: none !important;
            height: auto !important;
            max-height: none !important;
            overflow: visible !important;
            padding: 0 !important;
            margin: 0 !important;
            border: 0 !important;
            border-radius: 0 !important;
            box-shadow: none !important;
            background: white !important;
          }

          #printable-slip,
          #printable-slip * {
            visibility: visible !important;
          }

          #printable-slip {
            position: absolute !important;
            left: 0 !important;
            top: 0 !important;
            display: block !important;
            width: 100% !important;
            height: auto !important;
            min-height: 0 !important;
            max-height: none !important;
            overflow: visible !important;
            padding: 0 !important;
            margin: 0 !important;
            background: white !important;
            color: #0f172a !important;
          }

          .no-print {
            display: none !important;
          }

          #printable-slip.student-id-print-only,
          #printable-slip.student-id-print-only * {
            visibility: visible !important;
          }

          #printable-slip.student-id-print-only .no-print {
            display: none !important;
          }

          #printable-slip.student-id-print-only .student-id-print-layout {
            display: grid !important;
            visibility: visible !important;
            grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
            gap: 8mm !important;
            width: 100% !important;
            align-items: center !important;
          }

          #printable-slip.student-id-print-only .student-id-print-layout > div {
            display: block !important;
            visibility: visible !important;
            width: 100% !important;
            max-width: none !important;
            margin: 0 !important;
            break-inside: avoid !important;
          }

          #printable-slip.student-id-print-only .student-id-print-layout img {
            visibility: visible !important;
            print-color-adjust: exact !important;
            -webkit-print-color-adjust: exact !important;
          }

          #printable-slip.student-id-print-only .student-id-print-layout > div > div {
            print-color-adjust: exact !important;
            -webkit-print-color-adjust: exact !important;
          }

          #printable-slip.student-id-print-only {
            height: auto !important;
            min-height: 0 !important;
            max-height: none !important;
            overflow: visible !important;
          }


          /* Student ID: flatten the card faces for reliable print rendering. */
          #printable-slip.student-id-print-only .student-id-print-layout > div {
            perspective: none !important;
            transform: none !important;
            transform-style: flat !important;
            aspect-ratio: auto !important;
            height: auto !important;
          }

          #printable-slip.student-id-print-only .student-id-print-layout > div > div {
            position: relative !important;
            transform: none !important;
            transform-style: flat !important;
            transition: none !important;
            height: auto !important;
            aspect-ratio: 1.586 / 1 !important;
          }

          #printable-slip.student-id-print-only .student-id-print-layout > div > div > div {
            backface-visibility: visible !important;
            -webkit-backface-visibility: visible !important;
            transform: none !important;
            print-color-adjust: exact !important;
            -webkit-print-color-adjust: exact !important;
          }

          #printable-slip.student-id-print-only .student-id-print-layout > div > div > div[style*="display: none"] {
            display: none !important;
          }

          #printable-slip.student-id-print-only .student-id-print-layout .overflow-y-auto {
            overflow: visible !important;
          }

          tr, img {
            break-inside: avoid;
          }
        }
      `}</style>
      <div className={`${studioPreview ? 'bg-white w-full max-w-none' : 'bg-white dark:bg-slate-900 rounded-2xl shadow-2xl max-w-4xl w-full max-h-[92vh] flex flex-col border border-slate-200 dark:border-slate-800'}`}>
        {/* Modal Controls (Not printed) */}
        {!studioPreview && <div className="no-print p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-slate-50 dark:bg-slate-900 rounded-t-2xl">
          <div className="flex items-center gap-2">
            <Shield className="w-5 h-5 text-emerald-700 dark:text-emerald-400" />
            <span className="font-semibold text-slate-800 dark:text-slate-100 text-sm">
              Official Institutional Document Viewer
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleDownload}
              className="px-3.5 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold rounded-lg text-xs flex items-center gap-1.5 transition cursor-pointer shadow-xs whitespace-nowrap"
            >
              <Download className="w-4 h-4" /> Download Document
            </button>
            <button
              type="button"
              onClick={handlePrint}
              className="px-3.5 py-2 bg-emerald-700 hover:bg-emerald-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white font-semibold rounded-lg text-xs flex items-center gap-1.5 transition cursor-pointer shadow-xs whitespace-nowrap"
            >
              <Printer className="w-4 h-4" /> Print / Save PDF
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2 text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white hover:bg-slate-200 dark:hover:bg-slate-800 rounded-lg transition cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>}

        {/* Printable Document Area */}
        <div ref={docRef} onClick={(event) => { if (studioPreview) { const section = (event.target as HTMLElement).closest("[data-studio-section]")?.getAttribute("data-studio-section") || "body"; onStudioSectionSelect?.(section); } }} className={`p-6 sm:p-8 overflow-y-auto print:p-0 print:m-0 bg-white text-slate-900 ${type === 'STUDENT_ID' ? 'student-id-print-only' : ''}`} id="printable-slip">
          {(isCurrentCmsPreview || studioPreview) && (
            <div className="mb-5 border-2 border-amber-600 bg-amber-50 p-3 text-center text-sm font-black tracking-wide text-amber-900">
              CURRENT CMS PREVIEW - NOT AN ISSUED DOCUMENT
            </div>
          )}
          {type !== 'STUDENT_ID' && (
          <>
          {/* Institution Official Letterhead */}
          <div className="border-b-2 border-emerald-800 pb-4 text-center relative" data-studio-section="letterhead">
            <SchoolLogo size={68} className="mx-auto mb-2 shadow-xs" settingsOverride={settings} />
            <h1 className="text-xl font-black uppercase text-emerald-900 tracking-wide">
              {institutionName}
            </h1>
            <p className="text-xs font-semibold text-amber-700 uppercase tracking-widest mt-0.5">
              {settings?.address || 'Iguoriakhi Main Campus, Edo State, Nigeria'}
            </p>
            <p className="text-[11px] text-slate-600 italic mt-0.5">
              &ldquo;{settings?.motto || 'Knowledge, Innovation & Food Security'}&rdquo;
            </p>
            <div className="text-[10px] text-slate-500 mt-1 flex flex-wrap justify-center gap-3">
              <span>Email: {settings?.contactEmail || 'info@edocasti.edu.ng'}</span>
              <span>•</span>
              <span>Web: {settings?.websiteUrl || 'www.edocasti.edu.ng'}</span>
              <span>•</span>
              <span>Phone: {settings?.contactPhone || '+234 800 336 2278'}</span>
            </div>
          </div>
          </>
          )}

          {type === 'APPLICATION_SLIP' && (
            <div className="mt-6 space-y-5 text-slate-800 text-sm">
              <div className="text-center border-b-2 border-emerald-800 pb-4">
                <h2 className="text-xl font-black uppercase text-emerald-900">Admission Application Slip</h2>
                <p className="text-xs text-slate-600">Submitted application record • {admissionSession}</p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-start">
                <div className="sm:col-span-2 grid grid-cols-2 gap-3 text-xs">
                  <div><span className="text-slate-500">Application Reference:</span><p className="font-mono font-bold">{data.applicationNumber || 'N/A'}</p></div>
                  <div><span className="text-slate-500">Application Status:</span><p className="font-bold">{data.status || 'SUBMITTED'}</p></div>
                  <div><span className="text-slate-500">Applicant Name:</span><p className="font-bold">{studentName}</p></div>
                  <div><span className="text-slate-500">Session:</span><p className="font-bold">{admissionSession}</p></div>
                  <div><span className="text-slate-500">Gender:</span><p className="font-bold">{data.gender || '—'}</p></div>
                  <div><span className="text-slate-500">Date of Birth:</span><p className="font-bold">{data.dob || '—'}</p></div>
                  <div><span className="text-slate-500">Phone:</span><p className="font-bold">{data.phone || '—'}</p></div>
                  <div><span className="text-slate-500">Email:</span><p className="font-bold">{data.email || '—'}</p></div>
                  <div><span className="text-slate-500">{cmsText("admissionLetter.stateLga", "State / LGA:")}</span><p className="font-bold">{data.stateOfOrigin || '—'} / {data.lga || '—'}</p></div>
                  <div className="col-span-2"><span className="text-slate-500">Residential Address:</span><p className="font-bold">{data.residentialAddress || '—'}</p></div>
                  <div className="col-span-2"><span className="text-slate-500">Programme:</span><p className="font-bold">{admissionProgramme}</p></div>
                </div>
                {renderPassportBox('Applicant Photo')}
              </div>
              <div className="space-y-2">
                <h3 className="font-bold text-emerald-900">O-Level Examination Results</h3>
                <p className="text-xs">Examination Type: {data.oLevelResults?.[0]?.examType || '—'} • Exam Number: {data.oLevelResults?.[0]?.examNumber || '—'}</p>
                <div className="border border-slate-300 rounded-lg overflow-hidden">
                  <table className="w-full text-xs text-left"><thead className="bg-emerald-900 text-white"><tr><th className="p-2">Subject</th><th className="p-2">Grade</th></tr></thead>
                    <tbody>{(data.oLevelResults || []).map((result:any,index:number)=><tr key={index} className="border-t border-slate-200"><td className="p-2">{result.subject || '—'}</td><td className="p-2 font-bold">{result.grade || '—'}</td></tr>)}</tbody>
                  </table>
                </div>
              </div>
              <div className="text-xs text-slate-500 border-t pt-3">This slip confirms the details of the application submitted through the EDOCASTI portal. It is not an admission offer.</div>
            </div>
          )}

          {type === 'ADMISSION_LETTER' && (
            <div className="mt-6 space-y-4 text-slate-800 text-sm">
              <div className="flex flex-wrap justify-between items-center gap-4 bg-slate-50 p-3.5 rounded-xl border border-slate-200">
                <div className="space-y-2">
                  <div>
                    <span className="text-xs text-slate-500 uppercase block font-semibold">
                      {cmsText("admissionLetter.applicationReference", "Admission Reference:")}
                    </span>
                    <span className="font-mono font-bold text-emerald-800">
                      {admissionReference}
                    </span>
                  </div>
                  <div>
                    <span className="text-xs text-slate-500 uppercase block font-semibold">
                      Date of Offer:
                    </span>
                    <span className="font-semibold">
                      {admissionDate
                        ? new Date(admissionDate).toLocaleDateString('en-GB')
                        : 'Date not available'}
                    </span>
                  </div>
                </div>
                {renderPassportBox('Applicant Photo')}
              </div>

              <div className="text-center py-2">
                <h2 className="text-lg font-bold text-slate-900 uppercase underline tracking-wide" data-studio-section="heading">
                  {settings?.admissionLetterHeading || 'Provisional Offer of Admission'} ({admissionSession})
                </h2>
              </div>

              {!admissionLetterTemplateSnapshot && (
                <p>
                  Dear{' '}
                  <strong className="uppercase">
                    {studentName.trim() || 'Applicant'}
                  </strong>,
                </p>
              )}

              <p className="leading-relaxed">
                {admissionLetterTemplateSnapshot ? (
                  <span className="whitespace-pre-line" data-studio-section="body">{admissionLetterBody}</span>
                ) : (
                  <>
                    I am pleased to inform you that following your satisfactory performance in the admissions screening
                    exercise, the Admissions Committee and the Academic Board have offered you provisional admission into{' '}
                    <strong>{admissionProgramme}</strong> for the <strong>{admissionSession}</strong> academic session.
                  </>
                )}
              </p>

              {!admissionLetterTemplateSnapshot && (
                <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-emerald-50/50 p-4 rounded-xl border border-emerald-200">
                <div>
                  <div className="text-xs text-slate-500">{cmsText("admissionLetter.programme", "Admitted Programme:")}</div>
                  <div className="font-bold text-slate-900">
                    {admissionProgramme}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">{cmsText("admissionLetter.matricNumber", "Provisional Matriculation Number:")}</div>
                  <div className="font-mono font-bold text-emerald-900">
                    {person.matricNumber || data.matricNumber || data.admittedMatricNumber || person.admittedMatricNumber || 'Assigned on Acceptance'}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">{cmsText("admissionLetter.stateLga", "State / LGA:")}</div>
                  <div className="font-bold text-slate-900">
                    {person.stateOfOrigin || data.stateOfOrigin || 'Edo State'}
                    {' '}(
                    {person.lga || data.lga || 'Ovia South-West'})
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">{cmsText("admissionLetter.studyMode", "Study Mode:")}</div>
                  <div className="font-bold text-slate-900">{data.entryMode || person.entryMode || 'Full-Time'}</div>
                </div>
              </div>

              <div className="space-y-2 text-xs text-slate-600 bg-amber-50 p-3 rounded-lg border border-amber-200">
                <div className="font-bold text-amber-900 uppercase">
                  {cmsText("admissionLetter.conditions", "Conditions of Admission:")}
                </div>
                <ul className="list-disc list-inside space-y-1">
                  <li>
                    This offer is provisional and subject to physical
                    verification of original WAEC/NECO certificates.
                  </li>
                  <li>
                    Acceptance and portal migration activate your
                    Matriculation Number and Student Profile.
                  </li>
                  <li>
                    Any false declaration automatically nullifies this
                    admission offer.
                  </li>
                </ul>
              </div>

              </>
              )}
              <div className="pt-4 flex flex-wrap justify-between items-end gap-4 border-t border-slate-200 mt-6">
                {renderOfficialSignature(
                  (typeof data.admissionLetterRegistrarSignatureSnapshot === 'string' ? (data.admissionLetterRegistrarSignatureSnapshot || undefined) : undefined),
                  'Registrar',
                  (typeof data.admissionLetterRegistrarNameSnapshot === 'string' && data.admissionLetterRegistrarNameSnapshot.trim()
                    ? data.admissionLetterRegistrarNameSnapshot.trim()
                    : ''),
                  (typeof data.admissionLetterRegistrarTitleSnapshot === 'string' && data.admissionLetterRegistrarTitleSnapshot.trim() ? data.admissionLetterRegistrarTitleSnapshot.trim() : '')
                )}
                {renderOfficialStamp(
                  typeof data.admissionLetterSchoolStampSnapshot === 'string'
                    ? (data.admissionLetterSchoolStampSnapshot || undefined)
                    : settings?.schoolStampUrl
                )}
              </div>
            </div>
          )}

          {type === 'COURSE_REGISTRATION' && (
            <div className="mt-6 space-y-4 text-slate-800 text-sm">
              <div className="text-center py-1">
                <h2 className="text-base font-bold text-slate-900 uppercase underline" data-studio-section="heading">
                  Official Course Registration &amp; Examination Clearance Slip
                </h2>
                <p className="text-xs text-slate-600">{data.session || currentSession} | {data.semester || settings?.currentSemester}</p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 bg-slate-50 p-4 rounded-xl border border-slate-200 text-xs">
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 flex-1">
                  <div>
                    <span className="text-slate-500 block">{cmsText("resultSlip.studentName", "Student Name:")}</span>
                    <span className="font-bold text-slate-900 uppercase">{studentName}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">{cmsText("resultSlip.matricNumber", "Matriculation No:")}</span>
                    <span className="font-mono font-bold text-emerald-800">{matricNumber}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">{cmsText("statement.programme", "Programme:")}</span>
                    <span className="font-bold text-slate-900">{person.programmeName || 'Agricultural Technology'}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">{cmsText("resultSlip.level", "Study Level:")}</span>
                    <span className="font-bold text-slate-900">{person.level || data.level || 'ND I'}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">{cmsText("resultSlip.clearance", "Clearance Status:")}</span>
                    <span className="font-bold text-emerald-700">
                      {data.status === 'APPROVED_BY_HOD'
                        ? 'APPROVED BY HOD'
                        : data.status || 'SUBMITTED'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">{cmsText("resultSlip.totalCredits", "Total Credit Units:")}</span>
                    <span className="font-bold text-slate-900">{data.totalCredits || 0} Units</span>
                  </div>
                </div>
                {renderPassportBox('Student Photo')}
              </div>

              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <table className="w-full text-xs text-left">
                  <thead className="bg-emerald-900 text-white uppercase text-[11px]">
                    <tr>
                      <th className="p-2.5">{cmsText("resultSlip.serial", "S/N")}</th>
                      <th className="p-2.5">{cmsText("resultSlip.courseCode", "Course Code")}</th>
                      <th className="p-2.5">{cmsText("resultSlip.courseTitle", "Course Title")}</th>
                      <th className="p-2.5 text-center">{cmsText("resultSlip.units", "Units")}</th>
                      <th className="p-2.5">{cmsText("resultSlip.lecturer", "Lecturer")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {data.coursesList?.map((crs: any, i: number) => (
                      <tr key={crs.id || i} className={i % 2 === 0 ? 'bg-white' : 'bg-slate-50'}>
                        <td className="p-2.5 font-medium">{i + 1}</td>
                        <td className="p-2.5 font-bold font-mono text-emerald-800">{crs.code}</td>
                        <td className="p-2.5">{crs.title}</td>
                        <td className="p-2.5 text-center font-bold">{crs.creditUnits}</td>
                        <td className="p-2.5 text-slate-600">{crs.lecturerName || 'Assigned Faculty'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap justify-between items-end gap-4 pt-4 border-t border-slate-200 text-xs">
                {renderOfficialSignature(
                  settings?.registrarSignatureUrl,
                  'Head of Department',
                  data.approvedBy || 'Head of Department',
                  'HOD Departmental Clearance'
                )}
                {renderOfficialStamp()}
              </div>
            </div>
          )}

          {type === 'PAYMENT_RECEIPT' && (
            <div className="mt-6 space-y-5 text-slate-800 text-sm">
              <div className="text-center border-b-2 border-emerald-900 pb-4">
                <div className="text-[11px] font-bold tracking-[0.2em] text-emerald-800 uppercase">
                  {institutionName}
                </div>
                <div className="text-xs font-semibold tracking-widest text-slate-600 mt-1">
                  {settings?.address || 'Iguoriakhi Main Campus, Edo State, Nigeria'}
                </div>
                <div className="text-[10px] tracking-wider text-slate-500 mt-1">
                  {settings?.motto || 'Knowledge, Innovation & Food Security'}
                </div>
                <h2 className="text-xl font-black text-emerald-950 uppercase tracking-wide mt-5" data-studio-section="heading">
                  {paymentReceiptHeading || 'Official Payment Receipt'}
                </h2>
                {isCurrentCmsPreview && (
                  <div className="mt-2 inline-block rounded-full bg-amber-100 text-amber-900 px-3 py-1 text-[10px] font-bold tracking-wider">
                    CURRENT CMS PREVIEW — NOT AN ISSUED DOCUMENT
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-5 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <div className="text-[10px] uppercase tracking-widest font-bold text-emerald-800">
                    {cmsText("receipt.amountReceived", "Amount Received")}
                  </div>
                  <div className="text-3xl font-black text-emerald-950 tabular-nums mt-1">
                    {'₦'}{Number(data.amount || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </div>
                  <div className="text-xs font-bold text-emerald-800 mt-2">
                    {cmsText("receipt.verified", "VERIFIED & CLEARED")}
                  </div>
                </div>
                <div className="flex items-center gap-2 rounded-lg bg-white border border-emerald-200 px-3 py-2">
                  <CheckCircle className="w-6 h-6 text-emerald-700" />
                  <span className="text-[10px] font-bold text-emerald-900 uppercase">
                    {cmsText("receipt.paymentConfirmed", "Payment Confirmed")}
                  </span>
                </div>
              </div>

              {paymentReceiptTemplate.trim() && (
                <div className="rounded-lg border border-slate-200 bg-white p-4 text-sm text-slate-700 leading-7 whitespace-pre-wrap" data-studio-section="body">
                  {paymentReceiptTemplate.split(/(\*\*[^*]+\*\*)/g).map((part: string, index: number) =>
                    part.startsWith('**') && part.endsWith('**')
                      ? <strong key={index} className="font-bold text-slate-900">{part.slice(2, -2)}</strong>
                      : part
                  )}
                </div>
              )}

              <div className="space-y-2">
                <h3 className="text-xs font-black tracking-widest text-emerald-900 uppercase border-b border-slate-200 pb-2">
                  {cmsText("receipt.studentPayer", "Student & Payer Information")}
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 rounded-lg border border-slate-200 bg-white p-4 text-xs">
                  <div>
                    <span className="block text-slate-500 mb-1">{cmsText("receipt.studentName", "Student Name")}</span>
                    <span className="font-bold text-slate-900">
                      {data.receiptDetails?.studentName || studentName || 'Not provided'}
                    </span>
                  </div>
                  <div>
                    <span className="block text-slate-500 mb-1">{cmsText("receipt.matricNumber", "Matriculation Number")}</span>
                    <span className="font-mono font-bold text-slate-900">
                      {data.receiptDetails?.matricNumber || matricNumber || 'Not applicable'}
                    </span>
                  </div>
                  <div className="sm:col-span-2">
                    <span className="block text-slate-500 mb-1">{cmsText("receipt.payerName", "Payer Name")}</span>
                    <span className="font-semibold text-slate-900">
                      {data.receiptDetails?.payerName || 'Not provided'}
                    </span>
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <h3 className="text-xs font-black tracking-widest text-emerald-900 uppercase border-b border-slate-200 pb-2">
                  {cmsText("receipt.paymentBreakdown", "Payment Breakdown")}
                </h3>
                {!data.receiptDetails?.feeDescription && Array.isArray(data.feeItems) && data.feeItems.length > 0 ? (
                  <div className="border border-slate-200 rounded-lg overflow-hidden">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-emerald-950 text-white">
                        <tr>
                          <th className="p-3">{cmsText("receipt.feeItem", "Fee Item")}</th>
                          <th className="p-3">{cmsText("receipt.description", "Description")}</th>
                          <th className="p-3 text-right">{cmsText("receipt.amount", "Amount")}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {data.feeItems.map((item: any, idx: number) => (
                          <tr key={item.feeCode || item.id || idx} className={idx % 2 === 0 ? 'bg-white' : 'bg-slate-50'}>
                            <td className="p-3 font-semibold text-slate-900">
                              {item.feeName || 'Payment'}
                            </td>
                            <td className="p-3 text-slate-600">
                              {item.description || '—'}
                            </td>
                            <td className="p-3 text-right font-bold tabular-nums">
                              {'₦'}{Number(item.amount || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      {data.feeItems.length > 1 && (
                        <tfoot>
                          <tr className="bg-emerald-50 border-t-2 border-emerald-800">
                            <td className="p-3 font-bold text-emerald-950" colSpan={2}>{cmsText("receipt.totalReceived", "Total Received")}</td>
                            <td className="p-3 text-right font-black text-emerald-950 tabular-nums">
                              {'₦'}{Number(data.feeItems.reduce((sum: number, item: any) => sum + Number(item.amount || 0), 0)).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </td>
                          </tr>
                        </tfoot>
                      )}
                    </table>
                  </div>
                ) : (
                  <div className="rounded-lg border border-slate-200 bg-white p-4 flex justify-between items-center gap-4 text-xs">
                    <div>
                      <div className="font-bold text-slate-900">
                        {data.receiptDetails?.feeDescription || data.feeName || data.feeItem || data.description || 'Payment description not recorded'}
                      </div>
                      {data.feeCode && (
                        <div className="text-[10px] text-slate-500 font-mono mt-1">
                          Fee Code: {data.feeCode}
                        </div>
                      )}
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-[10px] text-slate-500 uppercase">{cmsText("receipt.amount", "Amount")}</div>
                      <div className="font-black text-slate-950 tabular-nums">
                        {'₦'}{Number(data.amount || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <h3 className="text-xs font-black tracking-widest text-emerald-900 uppercase border-b border-slate-200 pb-2">
                  {cmsText("receipt.transactionVerification", "Transaction Verification")}
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs">
                  <div>
                    <span className="block text-slate-500 mb-1">{cmsText("receipt.reference", "Receipt Reference")}</span>
                    <span className="font-mono font-bold text-slate-900 break-all">{data.reference || 'Not recorded'}</span>
                  </div>
                  <div>
                    <span className="block text-slate-500 mb-1">{cmsText("receipt.providerReference", "Provider Reference")}</span>
                    <span className="font-mono font-semibold text-slate-900 break-all">{data.providerReference || 'Not provided'}</span>
                  </div>
                  <div>
                    <span className="block text-slate-500 mb-1">{cmsText("receipt.channel", "Payment Channel")}</span>
                    <span className="font-semibold text-slate-900">{data.channel || 'Not recorded'}</span>
                  </div>
                  <div>
                    <span className="block text-slate-500 mb-1">{cmsText("receipt.date", "Date of Payment")}</span>
                    <span className="font-semibold text-slate-900">
                      {data.paidAt && !Number.isNaN(new Date(data.paidAt).getTime())
                        ? new Date(data.paidAt).toLocaleString('en-GB')
                        : 'Not recorded'}
                    </span>
                  </div>
                  <div className="sm:col-span-2">
                    <span className="block text-slate-500 mb-1">{cmsText("receipt.verification", "Verification Source")}</span>
                    <span className="font-semibold text-slate-900">{data.verifiedBy || 'Not recorded'}</span>
                  </div>
                </div>
              </div>

              <div className="border-t-2 border-slate-200 pt-5">
                <div className="flex flex-wrap justify-between items-end gap-6">
                  <div className="min-w-[180px]">
                    {renderOfficialSignature(
                      paymentReceiptCms
                        ? (paymentReceiptCms.paymentReceiptBursarSignatureUrl || undefined)
                        : undefined,
                      paymentReceiptCms?.paymentReceiptBursarName || '',
                      paymentReceiptCms?.paymentReceiptBursarName || '',
                      paymentReceiptCms?.paymentReceiptBursarTitle || ''
                    )}
                    <div className="text-[10px] text-slate-500 mt-2 uppercase tracking-wider">
                      {cmsText("receipt.authorisedSignatory", "Authorised Signatory")}
                    </div>
                  </div>
                  <div className="min-w-[120px] text-center">
                    {paymentReceiptCms
                      ? renderSnapshotStamp(
                          { schoolStampUrl: paymentReceiptCms.paymentReceiptSchoolStampUrl || '' },
                          undefined
                        )
                      : renderOfficialStamp()}
                    <div className="text-[10px] text-slate-500 mt-2 uppercase tracking-wider">
                      Official College Stamp
                    </div>
                  </div>
                </div>
              </div>

              {paymentReceiptFooter.trim() && (
                <div className="border-t border-slate-200 pt-4 text-center text-[11px] text-slate-600 leading-6 whitespace-pre-wrap" data-studio-section="footer">
                  {paymentReceiptFooter.split(/(\*\*[^*]+\*\*)/g).map((part: string, index: number) =>
                    part.startsWith('**') && part.endsWith('**')
                      ? <strong key={index} className="font-bold text-slate-800">{part.slice(2, -2)}</strong>
                      : part
                  )}
                </div>
              )}
            </div>
          )}
          {type === 'RESULT_SLIP' && (
            <div className="mt-6 space-y-4 text-slate-800 text-sm">
              <div className="text-center py-1">
                <h2 className="text-base font-bold text-slate-900 uppercase underline">
                  {settings?.resultSlipHeading || 'Official Statement of Academic Results'}
                </h2>
                {(isCurrentCmsPreview ? (settings?.resultSlipTemplate || 'This result slip presents the approved academic results for {{fullName}} ({{matricNumber}}) for {{semester}} semester, {{session}} session.') : resultSlipSnapshot?.template || '').trim() && (
                  <div className="my-3 text-sm text-slate-700 whitespace-pre-line" data-studio-section="body">
                    {(isCurrentCmsPreview ? (settings?.resultSlipTemplate || 'This result slip presents the approved academic results for {{fullName}} ({{matricNumber}}) for {{semester}} semester, {{session}} session.') : resultSlipSnapshot?.template || '')
                      .replace(/\{\{fullName\}\}/g, data?.student?.fullName || data?.fullName || '')
                      .replace(/\{\{matricNumber\}\}/g, data?.student?.matricNumber || data?.matricNumber || '')
                      .replace(/\{\{programmeName\}\}/g, data?.student?.programmeName || data?.programmeName || '')
                      .replace(/\{\{departmentName\}\}/g, data?.student?.departmentName || data?.departmentName || '')
                      .replace(/\{\{session\}\}/g, data?.session || currentSession || '')
                      .replace(/\{\{semester\}\}/g, data?.semester || '')
                      .replace(/\{\{level\}\}/g, data?.level || '')
                      .replace(/\{\{cgpa\}\}/g, String(data?.cgpa ?? ''))}
                  </div>
                )}
                <p className="text-xs text-slate-600">
                  {data.level ? `${data.level} | ` : ''}
                  {data.session || currentSession} Session | {data.semester || ''}
                  {data.semester ? ' | ' : ''}
                  {data.semesterGpa !== undefined && data.semesterGpa !== null
                    ? `Semester GPA: ${Number(data.semesterGpa).toFixed(2)} / 5.00 | `
                    : ''}
                  {cmsText("resultSlip.approvalCaption", "Approved by Examination Office & Senate")}
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 bg-slate-50 p-3.5 rounded-xl border border-slate-200 text-xs">
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 flex-1">
                  <div>
                    <span className="text-slate-500 block">{cmsText("resultSlip.studentName", "Student Name:")}</span>
                    <span className="font-bold text-slate-900 uppercase">{studentName}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">{cmsText("transcript.matricNumber", "Matriculation No:")}</span>
                    <span className="font-mono font-bold text-emerald-800">{matricNumber}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">{cmsText("resultSlip.cgpa", "Current CGPA:")}</span>
                    <span className="font-black text-emerald-800 text-sm tabular-nums">{Number(person.cgpa || data.cgpa || 0).toFixed(2)} / 5.00</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">{cmsText("resultSlip.academicStanding", "Academic Standing:")}</span>
                    <span className="font-bold text-emerald-700">{person.academicStatus || data.academicStatus || 'Good Standing'}</span>
                  </div>
                </div>
                {renderPassportBox('Student Photo')}
              </div>

              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-800 text-white uppercase text-[11px]">
                    <tr>
                      <th className="p-2.5">{cmsText("resultSlip.courseCode", "Course Code")}</th>
                      <th className="p-2.5">{cmsText("resultSlip.courseTitle", "Course Title")}</th>
                      <th className="p-2.5 text-center">{cmsText("statement.units", "Units")}</th>
                      <th className="p-2.5 text-center">{cmsText("resultSlip.totalScore", "Total (100)")}</th>
                      <th className="p-2.5 text-center">{cmsText("resultSlip.grade", "Grade")}</th>
                      <th className="p-2.5 text-center">{cmsText("resultSlip.points", "Points")}</th>
                      <th className="p-2.5 text-center">{cmsText("resultSlip.remark", "Remark")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 tabular-nums">
                    {data.resultsList?.map((r: any, i: number) => {
                      const remark = r.remark || (r.grade && r.grade !== 'F' && Number(r.totalScore || 0) >= 40 ? 'Pass' : 'Fail');
                      return (
                        <tr key={r.id || i} className={i % 2 === 0 ? 'bg-white' : 'bg-slate-50'}>
                          <td className="p-2.5 font-bold font-mono text-emerald-800">{r.courseCode || r.courseId}</td>
                          <td className="p-2.5">{r.courseTitle || 'Academic Course'}</td>
                          <td className="p-2.5 text-center font-semibold">{r.creditUnits ?? 3}</td>
                          <td className="p-2.5 text-center font-bold">{r.totalScore ?? '-'}</td>
                          <td className="p-2.5 text-center font-black text-emerald-800">{r.grade || '-'}</td>
                          <td className="p-2.5 text-center font-bold">{r.gradePoint !== null && r.gradePoint !== undefined ? Number(r.gradePoint).toFixed(2) : '-'}</td>
                          <td className={`p-2.5 text-center font-bold ${remark === 'Pass' ? 'text-emerald-700' : 'text-red-700'}`}>
                            {remark}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="pt-4 flex flex-wrap justify-between items-end gap-4 border-t border-slate-200 text-xs">
                {renderOfficialSignature(
                  resultSlipSnapshot?.examOfficer?.signatureUrl || settings?.resultSlipExamOfficerSignatureUrl,
                  '',
                  resultSlipSnapshot?.examOfficer?.name || settings?.resultSlipExamOfficerName || '',
                  resultSlipSnapshot?.examOfficer?.title || settings?.resultSlipExamOfficerTitle || ''
                )}
                {renderOfficialSignature(
                  resultSlipSnapshot?.registrar?.signatureUrl || settings?.resultSlipRegistrarSignatureUrl,
                  '',
                  resultSlipSnapshot?.registrar?.name || settings?.resultSlipRegistrarName || '',
                  resultSlipSnapshot?.registrar?.title || settings?.resultSlipRegistrarTitle || ''
                )}
                {renderSnapshotStamp(resultSlipSnapshot, settings?.resultSlipSchoolStampUrl)}
                {(resultSlipSnapshot?.footer || settings?.resultSlipFooter) && (
                  <div className="w-full pt-3 text-center text-[10px] text-slate-500 whitespace-pre-line">
                    {resultSlipSnapshot?.footer || settings?.resultSlipFooter}
                  </div>
                )}
              </div>
            </div>
          )}

          {type === 'STATEMENT_OF_RESULT' && (
            <div className="mt-6 space-y-5 text-slate-800 text-sm">
              <div className="border-b border-slate-200 pb-4">
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                  {cmsText("statement.office", "Office of the College Registrar")}
                </p>
                <h2 className="text-xl font-black text-slate-900 uppercase mt-1" data-studio-section="heading">
                  {settings?.statementOfResultHeading || 'Official Statement of Result'}
                </h2>
                <p className="text-xs font-mono text-slate-600 mt-1">
                  {cmsText("statement.reference", "Reference:")} <strong>{isCurrentCmsPreview ? 'PREVIEW ONLY' : (data.documentNumber || '-')}</strong>
                  {!isCurrentCmsPreview && <> {' '}{cmsText("statement.issued", "Issued:")} {data.generatedAt ? new Date(data.generatedAt).toLocaleDateString('en-GB') : '-'}</>}
                </p>
              </div>

              {statementOfResultTemplate.trim() && (
                <div className="whitespace-pre-line text-sm leading-relaxed text-slate-800">
                  {statementOfResultTemplate}
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 bg-slate-50 p-4 rounded-xl border border-slate-200 text-xs">
                <div>
                  <span className="text-slate-500 block">{cmsText("transcript.fullName", "Full Name:")}</span>
                  <span className="font-bold text-slate-900 uppercase">{data.studentName || studentName || '-'}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">{cmsText("resultSlip.matricNumber", "Matriculation No:")}</span>
                  <span className="font-mono font-bold text-slate-900">{data.matricNumber || matricNumber || '-'}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">{cmsText("transcript.programme", "Programme:")}</span>
                  <span className="font-bold text-slate-900">{data.programmeName || person.programmeName || '-'}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">{cmsText("transcript.department", "Department:")}</span>
                  <span className="font-bold text-slate-900">{data.departmentName || person.departmentName || '-'}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">{cmsText("statement.cgpa", "Cumulative GPA (CGPA):")}</span>
                  <span className="font-bold text-slate-900">{data.cgpa != null ? Number(data.cgpa).toFixed(2) : '-'}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">{cmsText("statement.classification", "Classification:")}</span>
                  <span className="font-bold text-slate-900">{data.classification || '-'}</span>
                </div>
              </div>

              <div className="border border-slate-300 rounded-lg overflow-hidden">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-800 text-white uppercase text-[11px]">
                    <tr>
                      <th className="p-2.5">{cmsText("statement.sessionSemester", "Session / Semester")}</th>
                      <th className="p-2.5">{cmsText("statement.code", "Code")}</th>
                      <th className="p-2.5">{cmsText("statement.courseTitle", "Course Title")}</th>
                      <th className="p-2.5 text-center">{cmsText("statement.units", "Units")}</th>
                      <th className="p-2.5 text-center">{cmsText("statement.score", "Score")}</th>
                      <th className="p-2.5 text-center">{cmsText("statement.grade", "Grade")}</th>
                      <th className="p-2.5 text-center">{cmsText("statement.points", "GP")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 tabular-nums">
                    {data.resultsSnapshot && data.resultsSnapshot.length > 0 ? (
                      data.resultsSnapshot.map((r: any, idx: number) => (
                        <tr key={r.id || idx} className={idx % 2 === 0 ? 'bg-white' : 'bg-slate-50'}>
                          <td className="p-2.5">{r.session} ({r.semester})</td>
                          <td className="p-2.5 font-mono font-bold">{r.courseCode}</td>
                          <td className="p-2.5">{r.courseTitle}</td>
                          <td className="p-2.5 text-center">{r.creditUnits ?? '-'}</td>
                          <td className="p-2.5 text-center">{r.totalScore ?? '-'}</td>
                          <td className="p-2.5 text-center font-bold">{r.grade || '-'}</td>
                          <td className="p-2.5 text-center">{r.gradePoint != null ? Number(r.gradePoint).toFixed(2) : '-'}</td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={7} className="p-4 text-center text-slate-500">
                          {cmsText("statement.noResults", "No published course results are included in this document.")}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              {data.remarks && (
                <div className="text-xs bg-slate-50 border border-slate-200 p-3 rounded-lg">
                  <strong>{cmsText("statement.remarks", "Remarks:")}</strong> {data.remarks}
                </div>
              )}

              <div className="pt-4 flex flex-wrap justify-between items-end gap-4 border-t border-slate-200">
                {renderOfficialSignature(
                  isCurrentCmsPreview ? settings?.statementOfResultRegistrarSignatureUrl : statementOfResultBranding?.registrar?.signatureUrl || undefined,
                  '',
                  isCurrentCmsPreview ? (data.__currentCmsRegistrarName || settings?.statementOfResultRegistrarName || '') : (statementOfResultBranding?.registrar?.name || ''),
                  isCurrentCmsPreview ? (settings?.statementOfResultRegistrarTitle || '') : (statementOfResultBranding?.registrar?.title || '')
                )}
                {renderSnapshotStamp(
                  isCurrentCmsPreview ? { schoolStampUrl: settings?.statementOfResultSchoolStampUrl } : statementOfResultBranding,
                  undefined
                )}
                {renderOfficialSignature(
                  isCurrentCmsPreview ? settings?.statementOfResultExamOfficerSignatureUrl : statementOfResultBranding?.examOfficer?.signatureUrl || undefined,
                  '',
                  isCurrentCmsPreview ? (data.__currentCmsExamOfficerName || settings?.statementOfResultExamOfficerName || '') : (statementOfResultBranding?.examOfficer?.name || ''),
                  isCurrentCmsPreview ? (settings?.statementOfResultExamOfficerTitle || '') : (statementOfResultBranding?.examOfficer?.title || '')
                )}
              </div>
            </div>
          )}
          {type === 'TRANSCRIPT' && (
            <div className="mt-6 space-y-5 text-slate-800 text-sm">
              <div className="flex flex-wrap justify-between items-center gap-4 border-b border-slate-200 pb-4">
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-800">
                    {cmsText("transcript.office", "Office of the Registrar • Academic Records Division")}
                  </span>
                  <h2 className="text-xl font-black text-slate-900 uppercase mt-0.5" data-studio-section="heading">
                    {settings?.transcriptHeading || 'Official Academic Transcript'}
                  </h2>
                  <p className="text-xs font-mono text-slate-600">
                    {cmsText("transcript.reference", "Transcript Ref:")} <strong>{isCurrentCmsPreview ? 'PREVIEW ONLY' : data.documentNumber}</strong>
                    {!isCurrentCmsPreview && <> Issued: {new Date(data.generatedAt || Date.now()).toLocaleDateString('en-GB')}</>}
                  </p>
                </div>
                {renderPassportBox('Student Photo')}
              </div>

              {isCurrentCmsPreview && resolveCurrentCmsTemplate(settings?.transcriptTemplate || 'This transcript records the academic programme and published course results completed by {{fullName}} ({{matricNumber}}) at {{schoolName}}.') && (
                <div className="whitespace-pre-line text-sm leading-relaxed text-slate-800">
                  {resolveCurrentCmsTemplate(settings?.transcriptTemplate || 'This transcript records the academic programme and published course results completed by {{fullName}} ({{matricNumber}}) at {{schoolName}}.')}
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 bg-slate-50 p-4 rounded-xl border border-slate-200 text-xs">
                <div>
                  <span className="text-slate-500 block">{cmsText("statement.fullName", "Full Name:")}</span>
                  <span className="font-bold text-slate-900 uppercase">{data.studentName || studentName}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">{cmsText("statement.matricNumber", "Matriculation No:")}</span>
                  <span className="font-mono font-bold text-emerald-800">{data.matricNumber || matricNumber}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">{cmsText("statement.programme", "Programme:")}</span>
                  <span className="font-bold text-slate-900">{data.programmeName || person.programmeName || 'Agricultural Technology'}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">{cmsText("statement.department", "Department:")}</span>
                  <span className="font-bold text-slate-900">{data.departmentName || 'Applied Sciences & Tech'}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">{cmsText("transcript.cgpa", "Cumulative GPA (CGPA):")}</span>
                  <span className="font-black text-emerald-800 tabular-nums">{Number(data.cgpa || person.cgpa || 0).toFixed(2)} / 5.00</span>
                </div>
                <div>
                  <span className="text-slate-500 block">{cmsText("transcript.classification", "Honours Classification:")}</span>
                  <span className="font-bold text-amber-700">{data.classification || 'Upper Credit'}</span>
                </div>
              </div>

              <div className="border border-slate-300 rounded-lg overflow-hidden">
                <table className="w-full text-xs text-left">
                  <thead className="bg-emerald-900 text-white uppercase text-[11px]">
                    <tr>
                      <th className="p-2.5">{cmsText("transcript.sessionSemester", "Session / Semester")}</th>
                      <th className="p-2.5">{cmsText("transcript.code", "Code")}</th>
                      <th className="p-2.5">{cmsText("transcript.courseTitle", "Course Title")}</th>
                      <th className="p-2.5 text-center">{cmsText("transcript.units", "Units")}</th>
                      <th className="p-2.5 text-center">{cmsText("transcript.score", "Score")}</th>
                      <th className="p-2.5 text-center">{cmsText("transcript.grade", "Grade")}</th>
                      <th className="p-2.5 text-center">{cmsText("transcript.points", "GP")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 tabular-nums">
                    {data.resultsSnapshot && data.resultsSnapshot.length > 0 ? (
                      data.resultsSnapshot.map((r: any, idx: number) => (
                        <tr key={r.id || idx} className={idx % 2 === 0 ? 'bg-white' : 'bg-slate-50'}>
                          <td className="p-2.5 text-slate-600">{r.session} ({r.semester})</td>
                          <td className="p-2.5 font-mono font-bold text-emerald-900">{r.courseCode}</td>
                          <td className="p-2.5">{r.courseTitle}</td>
                          <td className="p-2.5 text-center">{r.creditUnits || 3}</td>
                          <td className="p-2.5 text-center font-bold">{r.totalScore}</td>
                          <td className="p-2.5 text-center font-black text-emerald-800">{r.grade}</td>
                          <td className="p-2.5 text-center">{Number(r.gradePoint || 0).toFixed(2)}</td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={7} className="p-4 text-center text-slate-500">
                          {cmsText("transcript.noResults", "No published course results recorded yet for this student.")}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              {data.remarks && (
                <div className="text-xs bg-emerald-50 border border-emerald-200 p-3 rounded-lg text-emerald-950">
                  <strong>{cmsText("transcript.remarks", "Registrar Remarks:")}</strong> {data.remarks}
                </div>
              )}

              <div className="pt-4 flex flex-wrap justify-between items-end gap-4 border-t border-slate-200">
                {renderOfficialSignature(
                  isCurrentCmsPreview ? settings?.transcriptRegistrarSignatureUrl : (transcriptBranding ? transcriptBranding.registrar?.signatureUrl : (settings?.transcriptRegistrarSignatureUrl || settings?.registrarSignatureUrl)),
                  '',
                  isCurrentCmsPreview ? (settings?.transcriptRegistrarName || '') : (transcriptBranding?.registrar?.name || settings?.transcriptRegistrarName || ''),
                  isCurrentCmsPreview ? (settings?.transcriptRegistrarTitle || '') : (transcriptBranding?.registrar?.title || settings?.transcriptRegistrarTitle || '')
                )}
                {renderSnapshotStamp(
                  isCurrentCmsPreview ? { schoolStampUrl: settings?.transcriptSchoolStampUrl } : transcriptBranding,
                  isCurrentCmsPreview ? undefined : (settings?.transcriptSchoolStampUrl || settings?.schoolStampUrl)
                )}
                {renderOfficialSignature(
                  isCurrentCmsPreview ? settings?.transcriptRectorSignatureUrl : (transcriptBranding ? transcriptBranding.rector?.signatureUrl : (settings?.transcriptRectorSignatureUrl || settings?.rectorSignatureUrl)),
                  '',
                  isCurrentCmsPreview ? (settings?.transcriptRectorName || '') : (transcriptBranding?.rector?.name || settings?.transcriptRectorName || ''),
                  isCurrentCmsPreview ? (settings?.transcriptRectorTitle || '') : (transcriptBranding?.rector?.title || settings?.transcriptRectorTitle || '')
                )}
              </div>
            </div>
          )}

          {type === 'FINAL_CERTIFICATE' && (
            <div className="mt-6 border-4 border-double border-emerald-900 p-6 sm:p-8 rounded-2xl bg-linear-to-b from-amber-50/40 via-white to-emerald-50/30 space-y-6 text-center">
              <div className="flex items-center justify-between gap-4">
                <div className="text-left text-[10px] font-mono text-slate-600">
                  <div>{cmsText("certificate.number", "CERT NO:")} <strong>{isCurrentCmsPreview ? 'PREVIEW ONLY' : data.documentNumber}</strong></div>
                  <div>{cmsText("certificate.matric", "MATRIC:")} <strong>{data.matricNumber || matricNumber}</strong></div>
                </div>
                <Award className="w-10 h-10 text-amber-600" />
                {renderPassportBox('Graduate Photo')}
              </div>

              <div className="space-y-2">
                <p className="text-xs font-bold uppercase tracking-[0.2em] text-emerald-800">
                  {cmsText("certificate.authority", "By Authority of the Academic Board")}
                </p>
                <h2 className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight uppercase" data-studio-section="heading">
                  {settings?.finalCertificateHeading || 'Final Graduation Certificate'}
                </h2>
                <p className="text-xs text-slate-600">{cmsText("certificate.certify", "This is to certify that")}</p>
                <div className="text-2xl font-black text-emerald-900 uppercase tracking-wide py-1 border-b-2 border-amber-400 inline-block px-6">
                  {data.studentName || studentName}
                </div>
              </div>

              {isCurrentCmsPreview ? (
                <div className="whitespace-pre-line text-sm text-slate-700 leading-relaxed max-w-2xl mx-auto">
                  {resolveCurrentCmsTemplate(settings?.finalCertificateTemplate || 'having completed the prescribed course of study, practical field requirements, and passed all approved examinations in {{schoolName}}, is hereby awarded the qualification in {{programmeName}}.')}
                </div>
              ) : (
                <p className="text-sm text-slate-700 leading-relaxed max-w-2xl mx-auto">
                  having completed the prescribed course of study, practical field requirements, and passed all
                  approved examinations in <strong>{institutionName}</strong>, is hereby awarded the qualification in
                </p>
              )}

              <div className="space-y-1">
                <div className="text-xl font-black text-slate-900 uppercase">
                  {data.programmeName || person.programmeName || 'Agricultural Technology'}
                </div>
                <div className="text-sm font-bold text-amber-700 uppercase tracking-wider">
                  {cmsText("certificate.classification", "Classification:")} {data.classification || 'Upper Credit'} • {cmsText("certificate.cgpa", "CGPA:")} {Number(data.cgpa || person.cgpa || 0).toFixed(2)} / 5.00
                </div>
                <div className="text-xs text-slate-500">
                  {cmsText("certificate.session", "Graduating Session:")} {data.session || person.graduationSession || currentSession}
                  {isCurrentCmsPreview ? ' - PREVIEW ONLY' : <> - {cmsText("certificate.awardedOn", "Awarded on")} {new Date(data.graduationDate || person.graduationDate || data.generatedAt || Date.now()).toLocaleDateString('en-GB')}</>}
                </div>
              </div>

              <div className="pt-6 flex flex-wrap justify-between items-end gap-4 border-t border-slate-300">
                {renderOfficialSignature(
                  isCurrentCmsPreview ? settings?.finalCertificateRectorSignatureUrl : (certificateBranding ? certificateBranding.rector?.signatureUrl : (settings?.finalCertificateRectorSignatureUrl || settings?.rectorSignatureUrl)),
                  '',
                  isCurrentCmsPreview ? (settings?.finalCertificateRectorName || '') : (certificateBranding?.rector?.name || settings?.finalCertificateRectorName || ''),
                  isCurrentCmsPreview ? (settings?.finalCertificateRectorTitle || '') : (certificateBranding?.rector?.title || settings?.finalCertificateRectorTitle || '')
                )}
                {renderSnapshotStamp(
                  isCurrentCmsPreview ? { schoolStampUrl: settings?.finalCertificateSchoolStampUrl } : certificateBranding,
                  isCurrentCmsPreview ? undefined : (settings?.finalCertificateSchoolStampUrl || settings?.schoolStampUrl)
                )}
                {renderOfficialSignature(
                  isCurrentCmsPreview ? settings?.finalCertificateRegistrarSignatureUrl : (certificateBranding ? certificateBranding.registrar?.signatureUrl : (settings?.finalCertificateRegistrarSignatureUrl || settings?.registrarSignatureUrl)),
                  '',
                  isCurrentCmsPreview ? (settings?.finalCertificateRegistrarName || '') : (certificateBranding?.registrar?.name || settings?.finalCertificateRegistrarName || ''),
                  isCurrentCmsPreview ? (settings?.finalCertificateRegistrarTitle || '') : (certificateBranding?.registrar?.title || settings?.finalCertificateRegistrarTitle || '')
                )}
              </div>
            </div>
          )}

          {type === 'STUDENT_ID' && (
            data?.student?.idCardEligible === false ||
            data?.student?.acceptanceFeePaid === false ||
            Number(data?.student?.totalOutstandingCompulsory || 0) > 0 ? (
              <div className="mt-6 rounded-2xl border border-amber-300 bg-amber-50 p-6 text-center text-xs text-amber-900 space-y-2">
                <p className="font-bold text-sm">Compulsory Fee Clearance Required</p>
                <p>Complete all compulsory school and departmental fees in the Student Portal before printing or downloading your Student ID Card.</p>
                {Array.isArray(data?.student?.outstandingCompulsoryItems) &&
                  data.student.outstandingCompulsoryItems.length > 0 && (
                    <div className="pt-2 text-left max-w-md mx-auto space-y-1">
                      {data.student.outstandingCompulsoryItems.map((item: any) => (
                        <div key={item.id} className="flex justify-between border-b border-amber-200 pb-1">
                          <span>{item.title}</span>
                          <strong>₦{Number(item.balance || 0).toLocaleString('en-NG')}</strong>
                        </div>
                      ))}
                    </div>
                  )}
              </div>
            ) : (
              <div className="mt-6 space-y-6">
                <div className="no-print text-center text-xs text-slate-500">
                  Click the ID card below to rotate between Front and Back views. Both sides are included when printing or downloading.
                </div>
                <div className="no-print">
                  <StudentIdCard
                    student={{ ...(data.student || data), photoUrl: studentPhoto }}
                    settings={{ ...studentIdCardSettings, studentIdCardFooter: resolvedStudentIdCardFooter } as InstitutionSettings}
                    registrarDisplayName={studentIdCardRegistrarName}
                    rectorDisplayName={studentIdCardRectorName}
                    interactive={true}
                  />
                </div>
                <div className="student-id-print-layout hidden print:grid grid-cols-2 gap-6">
                  <StudentIdCard
                    student={{ ...(data.student || data), photoUrl: studentPhoto }}
                    settings={{ ...studentIdCardSettings, studentIdCardFooter: resolvedStudentIdCardFooter } as InstitutionSettings}
                    registrarDisplayName={studentIdCardRegistrarName}
                    rectorDisplayName={studentIdCardRectorName}
                    forceSide="front"
                    interactive={false}
                  />
                  <StudentIdCard
                    student={{ ...(data.student || data), photoUrl: studentPhoto }}
                    settings={{ ...studentIdCardSettings, studentIdCardFooter: resolvedStudentIdCardFooter } as InstitutionSettings}
                    registrarDisplayName={studentIdCardRegistrarName}
                    rectorDisplayName={studentIdCardRectorName}
                    forceSide="back"
                    interactive={false}
                  />
                </div>
              </div>
            )
          )}

          {type !== 'STUDENT_ID' && (
          <>
          {/* Footer note */}
          <div className="student-id-document-footer mt-8 pt-4 border-t border-slate-200 text-[10px] text-slate-400 text-center whitespace-pre-line" data-studio-section="footer">
            {type === 'ADMISSION_LETTER'
              ? admissionFooterText
              : type === 'TRANSCRIPT'
                ? (isCurrentCmsPreview
                    ? (settings?.transcriptFooter || `Official System Record generated from the ${shortName} Integrated College Management Portal. Verify via portal.edocasti.edu.ng.`)
                    : (transcriptBranding
                        ? transcriptBranding.footer
                        : (settings?.transcriptFooter || `Official System Record generated from the ${shortName} Integrated College Management Portal. Verify via portal.edocasti.edu.ng.`)))
                : type === 'RESULT_SLIP'
                  ? (settings?.resultSlipFooter || `Official Academic Result Slip generated from the ${shortName} Integrated College Management Portal.`)
                  : type === 'STATEMENT_OF_RESULT'
                  ? (isCurrentCmsPreview
                      ? (settings?.statementOfResultFooter || 'Official Statement of Result generated from the EDOCASTI Integrated College Management Portal. Verify via portal.edocasti.edu.ng.')
                      : (statementOfResultBranding?.footer || 'Official Statement of Result generated from the EDOCASTI Integrated College Management Portal. Verify via portal.edocasti.edu.ng.'))
                  : type === 'FINAL_CERTIFICATE'
                    ? (isCurrentCmsPreview
                        ? (settings?.finalCertificateFooter || `Official System Record generated from the ${shortName} Integrated College Management Portal. Verify via portal.edocasti.edu.ng.`)
                        : (certificateBranding
                            ? certificateBranding.footer
                            : (settings?.finalCertificateFooter || `Official System Record generated from the ${shortName} Integrated College Management Portal. Verify via portal.edocasti.edu.ng.`)))
                    : `Official System Record generated from the ${shortName} Integrated College Management Portal. Verify via portal.edocasti.edu.ng.`}
          </div>
          </>
          )}
        </div>
      </div>
    </div>
  );
};









