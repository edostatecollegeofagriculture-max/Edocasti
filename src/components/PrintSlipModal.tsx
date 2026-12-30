import React, { useRef } from 'react';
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
  | 'FINAL_CERTIFICATE';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  type: PrintDocumentType;
  data: any;
  settings: InstitutionSettings | null;
}

export const PrintSlipModal: React.FC<Props> = ({ isOpen, onClose, type, data, settings }) => {
  const docRef = useRef<HTMLDivElement | null>(null);
  const [resultSlipSnapshot, setResultSlipSnapshot] = React.useState<any>(null);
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
    if (!isOpen || !data || type !== 'STUDENT_ID') return;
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
          window.alert(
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
  }, [isOpen, type, data, resultSlipSnapshot]);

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
      : null;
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

  const transcriptBranding = data?.brandingSnapshot || null;
const certificateBranding = data?.brandingSnapshot || null;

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
      window.alert('The Student ID print window is no longer available. Please click Print / Save PDF again.');
      return;
    }

    if (!sourceLayout) {
      window.alert('The Student ID card faces could not be prepared for printing.');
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
        window.alert('Your browser blocked the print window. Please allow pop-ups for this portal and try again.');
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
        window.alert(error instanceof Error ? error.message : 'Unable to prepare the Student ID Card for printing.');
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
      window.alert(error instanceof Error ? error.message : 'Unable to prepare the Statement of Result for printing.');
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
        window.alert(error instanceof Error ? error.message : 'Unable to prepare the Student ID Card for download.');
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
        window.alert(error instanceof Error ? error.message : 'Unable to prepare the Statement of Result for download.');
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

  const renderOfficialSignature = (
    sigUrl: string | undefined,
    fallbackText: string,
    signerName: string,
    signerTitle: string
  ) => (
    <div className="text-center min-w-[160px]">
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
    <div className="flex flex-col items-center justify-center">
      {stampUrl ? (
        <img
          src={stampUrl}
          alt="Official College Stamp"
          className="w-24 h-24 object-contain"
        />
      ) : (
        <div className="w-24 h-24 rounded-full border-2 border-dashed border-emerald-800 flex flex-col items-center justify-center text-[9px] font-black text-emerald-900 uppercase text-center p-2 -rotate-6">
          <span>{shortName}</span>
          <span>OFFICIAL SEAL</span>
          <span>IGUORIAKHI</span>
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 backdrop-blur-xs p-4 overflow-y-auto">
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
      <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl max-w-4xl w-full max-h-[92vh] flex flex-col border border-slate-200 dark:border-slate-800">
        {/* Modal Controls (Not printed) */}
        <div className="no-print p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-slate-50 dark:bg-slate-900 rounded-t-2xl">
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
        </div>

        {/* Printable Document Area */}
        <div ref={docRef} className={`p-6 sm:p-8 overflow-y-auto print:p-0 print:m-0 bg-white text-slate-900 ${type === 'STUDENT_ID' ? 'student-id-print-only' : ''}`} id="printable-slip">
          {type !== 'STUDENT_ID' && (
          <>
          {/* Institution Official Letterhead */}
          <div className="border-b-2 border-emerald-800 pb-4 text-center relative">
            <SchoolLogo size={68} className="mx-auto mb-2 shadow-xs" />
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
              <span>Web: www.edocasti.edu.ng</span>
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
                  <div><span className="text-slate-500">State / LGA:</span><p className="font-bold">{data.stateOfOrigin || '—'} / {data.lga || '—'}</p></div>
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
                      Admission Reference:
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
                <h2 className="text-lg font-bold text-slate-900 uppercase underline tracking-wide">
                  Provisional Offer of Admission ({admissionSession})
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
                  <span className="whitespace-pre-line">{admissionLetterBody}</span>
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
                  <div className="text-xs text-slate-500">Admitted Programme:</div>
                  <div className="font-bold text-slate-900">
                    {admissionProgramme}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">Provisional Matriculation Number:</div>
                  <div className="font-mono font-bold text-emerald-900">
                    {person.matricNumber || data.matricNumber || data.admittedMatricNumber || person.admittedMatricNumber || 'Assigned on Acceptance'}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">State / LGA:</div>
                  <div className="font-bold text-slate-900">
                    {person.stateOfOrigin || data.stateOfOrigin || 'Edo State'}
                    {' '}(
                    {person.lga || data.lga || 'Ovia South-West'})
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">Study Mode:</div>
                  <div className="font-bold text-slate-900">{data.entryMode || person.entryMode || 'Full-Time'}</div>
                </div>
              </div>

              <div className="space-y-2 text-xs text-slate-600 bg-amber-50 p-3 rounded-lg border border-amber-200">
                <div className="font-bold text-amber-900 uppercase">
                  Conditions of Admission:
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
                  (typeof data.admissionLetterRegistrarSignatureSnapshot === 'string' ? (data.admissionLetterRegistrarSignatureSnapshot || undefined) : settings?.registrarSignatureUrl),
                  'Registrar',
                  (typeof data.admissionLetterRegistrarNameSnapshot === 'string' && data.admissionLetterRegistrarNameSnapshot.trim()
                    ? data.admissionLetterRegistrarNameSnapshot.trim()
                    : 'Registrar'),
                  `Registrar, ${shortName}`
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
                <h2 className="text-base font-bold text-slate-900 uppercase underline">
                  Official Course Registration &amp; Examination Clearance Slip
                </h2>
                <p className="text-xs text-slate-600">{data.session || currentSession} | {data.semester || settings?.currentSemester}</p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 bg-slate-50 p-4 rounded-xl border border-slate-200 text-xs">
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 flex-1">
                  <div>
                    <span className="text-slate-500 block">Student Name:</span>
                    <span className="font-bold text-slate-900 uppercase">{studentName}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Matriculation No:</span>
                    <span className="font-mono font-bold text-emerald-800">{matricNumber}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Programme:</span>
                    <span className="font-bold text-slate-900">{person.programmeName || 'Agricultural Technology'}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Study Level:</span>
                    <span className="font-bold text-slate-900">{person.level || data.level || 'ND I'}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Clearance Status:</span>
                    <span className="font-bold text-emerald-700">
                      {data.status === 'APPROVED_BY_HOD'
                        ? 'APPROVED BY HOD'
                        : data.status || 'SUBMITTED'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Total Credit Units:</span>
                    <span className="font-bold text-slate-900">{data.totalCredits || 0} Units</span>
                  </div>
                </div>
                {renderPassportBox('Student Photo')}
              </div>

              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <table className="w-full text-xs text-left">
                  <thead className="bg-emerald-900 text-white uppercase text-[11px]">
                    <tr>
                      <th className="p-2.5">S/N</th>
                      <th className="p-2.5">Course Code</th>
                      <th className="p-2.5">Course Title</th>
                      <th className="p-2.5 text-center">Units</th>
                      <th className="p-2.5">Lecturer</th>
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
            <div className="mt-6 space-y-4 text-slate-800 text-sm">
              <div className="text-center py-1">
                <h2 className="text-base font-bold text-emerald-900 uppercase underline">
                  Official Bursary Electronic Payment Receipt
                </h2>
                <p className="text-xs text-slate-600 font-mono">Reference: {data.reference}</p>
              </div>

              <div className="bg-emerald-50 border border-emerald-200 p-4 rounded-xl flex items-center justify-between">
                <div>
                  <div className="text-xs text-emerald-800 font-semibold uppercase">Amount Paid</div>
                  <div className="text-2xl font-black text-emerald-900 tabular-nums">
                    ₦{Number(data.amount).toLocaleString('en-NG')}
                  </div>
                  <div className="text-[11px] text-emerald-700 mt-0.5">Status: VERIFIED &amp; CLEARED</div>
                </div>
                <div className="p-3 bg-white rounded-lg border border-emerald-200 text-center">
                  <CheckCircle className="w-8 h-8 text-emerald-600 mx-auto" />
                  <span className="text-[10px] font-bold text-slate-600 mt-1 block">ELECTRONIC CONFIRMATION</span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs bg-slate-50 p-4 rounded-lg border border-slate-200">
                <div>
                  <span className="text-slate-500 block">Student Name:</span>
                  <span className="font-bold text-slate-900">{data.receiptDetails?.studentName || studentName}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">Matriculation Number:</span>
                  <span className="font-mono font-bold text-slate-900">{data.receiptDetails?.matricNumber || matricNumber || '—'}</span>
                </div>
                <div className="col-span-2">
                  <span className="text-slate-500 block">Payer Name:</span>
                  <span className="font-semibold text-slate-900">{data.receiptDetails?.payerName || '—'}</span>
                </div>
              </div>

              {/* Fee Item / Payment Description (required for official receipt clarity) */}
              <div data-fee-item-section className="text-xs">
                <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-900 mb-1">
                  Fee Item / Payment Description
                </div>
                {!data.receiptDetails?.feeDescription && Array.isArray(data.feeItems) && data.feeItems.length > 0 ? (
                  <div className="border border-slate-200 rounded-lg overflow-hidden">
                    <table className="w-full text-left">
                      <thead className="bg-emerald-900 text-white uppercase text-[10px]">
                        <tr>
                          <th className="p-2">Fee Item</th>
                          <th className="p-2">Description</th>
                          <th className="p-2 text-right">Amount (₦)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 tabular-nums">
                        {data.feeItems.map((item: any, idx: number) => (
                          <tr key={item.feeCode || item.id || idx} className={idx % 2 === 0 ? 'bg-white' : 'bg-slate-50'}>
                            <td className="p-2 font-semibold text-slate-900">{item.feeName || 'Unallocated payment - see Bursary'}</td>
                            <td className="p-2 text-slate-600">{item.description || '-'}</td>
                            <td className="p-2 text-right font-bold text-slate-900">
                              ₦{Number(item.amount || 0).toLocaleString('en-NG')}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      {data.feeItems.length > 1 && (
                        <tfoot>
                          <tr className="bg-emerald-50 border-t-2 border-emerald-800">
                            <td className="p-2 font-bold text-emerald-900" colSpan={2}>Total</td>
                            <td className="p-2 text-right font-black text-emerald-900 tabular-nums">
                              ₦{Number(
                                data.feeItems.reduce((sum: number, it: any) => sum + Number(it.amount || 0), 0)
                              ).toLocaleString('en-NG')}
                            </td>
                          </tr>
                        </tfoot>
                      )}
                    </table>
                  </div>
                ) : (
                  <div className="border border-slate-200 rounded-lg bg-slate-50 px-3 py-2 flex items-center justify-between gap-3">
                    <div>
                      <div className="font-semibold text-slate-900">
                        {data.receiptDetails?.feeDescription || data.feeName || data.feeItem || data.description || 'Unallocated payment - see Bursary'}
                      </div>
                      {data.feeCode && (
                        <div className="text-[10px] font-mono text-slate-500 mt-0.5">Code: {data.feeCode}</div>
                      )}
                    </div>
                    <div className="text-right">
                      <div className="text-[10px] uppercase text-slate-500">Amount</div>
                      <div className="font-black text-slate-900 tabular-nums">
                        ₦{Number(data.amount || 0).toLocaleString('en-NG')}
                      </div>
                    </div>
                  </div>
                )}
              </div>
              <div className="grid grid-cols-2 gap-3 text-xs bg-slate-50 p-4 rounded-lg border border-slate-200">
                <div>
                  <span className="text-slate-500 block">Payment Channel:</span>
                  <span className="font-semibold text-slate-900">{data.channel || 'Remita'}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">Provider Ref:</span>
                  <span className="font-mono font-semibold text-slate-900">{data.providerReference || 'RRR-9201-9281'}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">Date of Payment:</span>
                  <span className="font-semibold text-slate-900">{new Date(data.paidAt || Date.now()).toLocaleString('en-GB')}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">Reconciled By:</span>
                  <span className="font-semibold text-slate-900">{data.verifiedBy || 'Bursary Revenue Reconciler'}</span>
                </div>
              </div>

              <div className="pt-4 flex justify-between items-end border-t border-slate-200 text-xs">
                {renderOfficialSignature(
                  settings?.bursarSignatureUrl,
                  'Festus Ojo (FCA)',
                  'Mr. Festus Ojo (FCA)',
                  'Bursar / Chief Finance Officer'
                )}
                {renderOfficialStamp()}
              </div>
            </div>
          )}

          {type === 'RESULT_SLIP' && (
            <div className="mt-6 space-y-4 text-slate-800 text-sm">
              <div className="text-center py-1">
                <h2 className="text-base font-bold text-slate-900 uppercase underline">
                  Official Statement of Academic Results
                </h2>
                {(resultSlipSnapshot?.template || '').trim() && (
                  <div className="my-3 text-sm text-slate-700 whitespace-pre-line">
                    {(resultSlipSnapshot?.template || '')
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
                  Approved by Examination Office &amp; Senate
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 bg-slate-50 p-3.5 rounded-xl border border-slate-200 text-xs">
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 flex-1">
                  <div>
                    <span className="text-slate-500 block">Student Name:</span>
                    <span className="font-bold text-slate-900 uppercase">{studentName}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Matriculation No:</span>
                    <span className="font-mono font-bold text-emerald-800">{matricNumber}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Current CGPA:</span>
                    <span className="font-black text-emerald-800 text-sm tabular-nums">{Number(person.cgpa || data.cgpa || 0).toFixed(2)} / 5.00</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Academic Standing:</span>
                    <span className="font-bold text-emerald-700">{person.academicStatus || data.academicStatus || 'Good Standing'}</span>
                  </div>
                </div>
                {renderPassportBox('Student Photo')}
              </div>

              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-800 text-white uppercase text-[11px]">
                    <tr>
                      <th className="p-2.5">Course Code</th>
                      <th className="p-2.5">Course Title</th>
                      <th className="p-2.5 text-center">Units</th>
                      <th className="p-2.5 text-center">Total (100)</th>
                      <th className="p-2.5 text-center">Grade</th>
                      <th className="p-2.5 text-center">Points</th>
                      <th className="p-2.5 text-center">Remark</th>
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
                  resultSlipSnapshot?.examOfficer?.name || settings?.resultSlipExamOfficerName || 'Examination Officer',
                  resultSlipSnapshot?.examOfficer?.title || settings?.resultSlipExamOfficerTitle || 'Academic Results Authority'
                )}
                {renderOfficialSignature(
                  resultSlipSnapshot?.registrar?.signatureUrl || settings?.resultSlipRegistrarSignatureUrl,
                  '',
                  resultSlipSnapshot?.registrar?.name || settings?.resultSlipRegistrarName || 'College Registrar',
                  resultSlipSnapshot?.registrar?.title || settings?.resultSlipRegistrarTitle || 'Registrar'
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

          {type === 'TRANSCRIPT' && (
            <div className="mt-6 space-y-5 text-slate-800 text-sm">
              <div className="flex flex-wrap justify-between items-center gap-4 border-b border-slate-200 pb-4">
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-800">
                    Office of the Registrar • Academic Records Division
                  </span>
                  <h2 className="text-xl font-black text-slate-900 uppercase mt-0.5">
                    Official Academic Transcript
                  </h2>
                  <p className="text-xs font-mono text-slate-600">
                    Transcript Ref: <strong>{data.documentNumber}</strong> • Issued: {new Date(data.generatedAt || Date.now()).toLocaleDateString('en-GB')}
                  </p>
                </div>
                {renderPassportBox('Student Photo')}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 bg-slate-50 p-4 rounded-xl border border-slate-200 text-xs">
                <div>
                  <span className="text-slate-500 block">Full Name:</span>
                  <span className="font-bold text-slate-900 uppercase">{data.studentName || studentName}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">Matriculation No:</span>
                  <span className="font-mono font-bold text-emerald-800">{data.matricNumber || matricNumber}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">Programme:</span>
                  <span className="font-bold text-slate-900">{data.programmeName || person.programmeName || 'Agricultural Technology'}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">Department:</span>
                  <span className="font-bold text-slate-900">{data.departmentName || 'Applied Sciences & Tech'}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">Cumulative GPA (CGPA):</span>
                  <span className="font-black text-emerald-800 tabular-nums">{Number(data.cgpa || person.cgpa || 0).toFixed(2)} / 5.00</span>
                </div>
                <div>
                  <span className="text-slate-500 block">Honours Classification:</span>
                  <span className="font-bold text-amber-700">{data.classification || 'Upper Credit'}</span>
                </div>
              </div>

              <div className="border border-slate-300 rounded-lg overflow-hidden">
                <table className="w-full text-xs text-left">
                  <thead className="bg-emerald-900 text-white uppercase text-[11px]">
                    <tr>
                      <th className="p-2.5">Session / Semester</th>
                      <th className="p-2.5">Code</th>
                      <th className="p-2.5">Course Title</th>
                      <th className="p-2.5 text-center">Units</th>
                      <th className="p-2.5 text-center">Score</th>
                      <th className="p-2.5 text-center">Grade</th>
                      <th className="p-2.5 text-center">GP</th>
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
                          No published course results recorded yet for this student.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              {data.remarks && (
                <div className="text-xs bg-emerald-50 border border-emerald-200 p-3 rounded-lg text-emerald-950">
                  <strong>Registrar Remarks:</strong> {data.remarks}
                </div>
              )}

              <div className="pt-4 flex flex-wrap justify-between items-end gap-4 border-t border-slate-200">
                {renderOfficialSignature(
                  transcriptBranding ? transcriptBranding.registrar?.signatureUrl : (settings?.transcriptRegistrarSignatureUrl || settings?.registrarSignatureUrl),
                  'Barr. I. Edokpayi',
                  transcriptBranding?.registrar?.name || settings?.transcriptRegistrarName || 'Barr. Itohan Edokpayi',
                  transcriptBranding?.registrar?.title || settings?.transcriptRegistrarTitle || 'College Registrar'
                )}
                {renderSnapshotStamp(transcriptBranding, settings?.transcriptSchoolStampUrl || settings?.schoolStampUrl)}
                {renderOfficialSignature(
                  transcriptBranding ? transcriptBranding.rector?.signatureUrl : (settings?.transcriptRectorSignatureUrl || settings?.rectorSignatureUrl),
                  'Prof. P. O. Aghimien',
                  transcriptBranding?.rector?.name || settings?.transcriptRectorName || 'Prof. Patrick O. Aghimien',
                  transcriptBranding?.rector?.title || settings?.transcriptRectorTitle || 'Rector / Provost'
                )}
              </div>
            </div>
          )}

          {type === 'FINAL_CERTIFICATE' && (
            <div className="mt-6 border-4 border-double border-emerald-900 p-6 sm:p-8 rounded-2xl bg-linear-to-b from-amber-50/40 via-white to-emerald-50/30 space-y-6 text-center">
              <div className="flex items-center justify-between gap-4">
                <div className="text-left text-[10px] font-mono text-slate-600">
                  <div>CERT NO: <strong>{data.documentNumber}</strong></div>
                  <div>MATRIC: <strong>{data.matricNumber || matricNumber}</strong></div>
                </div>
                <Award className="w-10 h-10 text-amber-600" />
                {renderPassportBox('Graduate Photo')}
              </div>

              <div className="space-y-2">
                <p className="text-xs font-bold uppercase tracking-[0.2em] text-emerald-800">
                  By Authority of the Academic Board
                </p>
                <h2 className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight uppercase">
                  Final Graduation Certificate
                </h2>
                <p className="text-xs text-slate-600">This is to certify that</p>
                <div className="text-2xl font-black text-emerald-900 uppercase tracking-wide py-1 border-b-2 border-amber-400 inline-block px-6">
                  {data.studentName || studentName}
                </div>
              </div>

              <p className="text-sm text-slate-700 leading-relaxed max-w-2xl mx-auto">
                having completed the prescribed course of study, practical field requirements, and passed all
                approved examinations in <strong>{institutionName}</strong>, is hereby awarded the qualification in
              </p>

              <div className="space-y-1">
                <div className="text-xl font-black text-slate-900 uppercase">
                  {data.programmeName || person.programmeName || 'Agricultural Technology'}
                </div>
                <div className="text-sm font-bold text-amber-700 uppercase tracking-wider">
                  Classification: {data.classification || 'Upper Credit'} • CGPA: {Number(data.cgpa || person.cgpa || 0).toFixed(2)} / 5.00
                </div>
                <div className="text-xs text-slate-500">
                  Graduating Session: {data.session || person.graduationSession || currentSession} • Awarded on{' '}
                  {new Date(data.graduationDate || person.graduationDate || data.generatedAt || Date.now()).toLocaleDateString('en-GB')}
                </div>
              </div>

              <div className="pt-6 flex flex-wrap justify-between items-end gap-4 border-t border-slate-300">
                {renderOfficialSignature(
                  certificateBranding ? certificateBranding.rector?.signatureUrl : (settings?.finalCertificateRectorSignatureUrl || settings?.rectorSignatureUrl),
                  'Prof. P. O. Aghimien',
                  certificateBranding?.rector?.name || settings?.finalCertificateRectorName || 'Prof. Patrick O. Aghimien',
                  certificateBranding?.rector?.title || settings?.finalCertificateRectorTitle || 'Rector / Provost'
                )}
                {renderSnapshotStamp(certificateBranding, settings?.finalCertificateSchoolStampUrl || settings?.schoolStampUrl)}
                {renderOfficialSignature(
                  certificateBranding ? certificateBranding.registrar?.signatureUrl : (settings?.finalCertificateRegistrarSignatureUrl || settings?.registrarSignatureUrl),
                  'Barr. I. Edokpayi',
                  certificateBranding?.registrar?.name || settings?.finalCertificateRegistrarName || 'Barr. Itohan Edokpayi',
                  certificateBranding?.registrar?.title || settings?.finalCertificateRegistrarTitle || 'College Registrar'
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
          <div className="student-id-document-footer mt-8 pt-4 border-t border-slate-200 text-[10px] text-slate-400 text-center whitespace-pre-line">
            {type === 'ADMISSION_LETTER'
              ? admissionFooterText
              : type === 'TRANSCRIPT'
                ? (transcriptBranding
                    ? transcriptBranding.footer
                    : (settings?.transcriptFooter || `Official System Record generated from the ${shortName} Integrated College Management Portal. Verify via portal.edocasti.edu.ng.`))
                : type === 'FINAL_CERTIFICATE'
                  ? (certificateBranding
                      ? certificateBranding.footer
                      : (settings?.finalCertificateFooter || `Official System Record generated from the ${shortName} Integrated College Management Portal. Verify via portal.edocasti.edu.ng.`))
                  : `Official System Record generated from the ${shortName} Integrated College Management Portal. Verify via portal.edocasti.edu.ng.`}
          </div>
          </>
          )}
        </div>
      </div>
    </div>
  );
};









