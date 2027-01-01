import React, { useState, useEffect } from 'react';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import {
  Student,
  Course,
  CourseRegistration,
  AssessmentResult,
  Invoice,
  IssuedDocument,
  StudentFeeSummary,
  FeeLedgerItem,
  ResultComplaint,
} from '../types';
import {
  BookOpen,
  CreditCard,
  Printer,
  Award,
  FileText,
  ShieldCheck,
  Send,
  Lock,
  Unlock,
  Upload,
  Download,
  UserCheck,
  AlertTriangle,
  CheckCircle2,
  Receipt,
  X,
  MessageSquareWarning,
  Clock,
} from 'lucide-react';
import { WildcardFilterBar } from '../components/WildcardFilterBar';
import { matchesWildcard } from '../utils/wildcard';
import { StudentIdCard } from '../components/StudentIdCard';
import { readImageFileAsDataUrl } from '../utils/imageUpload';

interface Props {
  onOpenPrintModal: (type: any, data: any) => void;
}

export const StudentPortal: React.FC<Props> = ({ onOpenPrintModal }) => {
  const { user, settings, refreshUserData, actAsUser } = useAuth();
  const [student, setStudent] = useState<Student | null>(null);
  const [availableStudents, setAvailableStudents] = useState<Student[]>([]);
  const [activeSection, setActiveSection] = useState<
    'courses' | 'results' | 'documents' | 'finance' | 'idcard' | 'journey'
  >('courses');
  const [eligibleCourses, setEligibleCourses] = useState<Course[]>([]);
  const activeSemester: 'First Semester' | 'Second Semester' =
    settings?.currentSemester === 'Second Semester' ? 'Second Semester' : 'First Semester';
  const [selectedTerm, setSelectedTerm] = useState<'First Semester' | 'Second Semester'>(activeSemester);
  const [selectedCourseIds, setSelectedCourseIds] = useState<string[]>([]);
  const [registrationsByTerm, setRegistrationsByTerm] = useState<Record<string, CourseRegistration>>({});
  const [results, setResults] = useState<AssessmentResult[]>([]);
  const [complaints, setComplaints] = useState<ResultComplaint[]>([]);
  const [complaintModalResult, setComplaintModalResult] = useState<{
    courseId: string;
    courseCode: string;
    courseTitle: string;
    session: string;
    semester: string;
  } | null>(null);
  const [complaintType, setComplaintType] = useState<
    'Missing Result' | 'Wrong Grade' | 'Wrong Score' | 'Course Not Registered But Result Shown' | 'Other'
  >('Wrong Score');
  const [complaintDetails, setComplaintDetails] = useState('');
  const [complaintDoc, setComplaintDoc] = useState<any>(null);
  const [complaintSubmitting, setComplaintSubmitting] = useState(false);
  const [postAdmissionDocs, setPostAdmissionDocs] = useState<any[]>([]);
  const [postDocLabel, setPostDocLabel] = useState('JAMB Admission Letter');
  const [postDocUploading, setPostDocUploading] = useState(false);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [issuedDocs, setIssuedDocs] = useState<IssuedDocument[]>([]);
  const [eligibility, setEligibility] = useState<{
    currentStage: string;
    progressionStatus: string;
    eligible: boolean;
    passedCourseCount: number;
    requiredCourseCount: number;
    nd1PassedCount?: number;
    nd1TotalCount?: number;
    nd2PassedCount?: number;
    nd2TotalCount?: number;
    extensionYear?: number;
    currentSession?: string | null;
    graduationClass?: string | null;
    graduationDate?: string | null;
    graduationSession?: string | null;
    graduationQualification?: string | null;
    assessmentHeadline?: string;
    blockedReason?: string | null;
    nextSteps?: string | null;
    outstandingRequirements?: Array<{
      courseId: string;
      courseCode: string;
      courseTitle: string;
      level: string;
      semester: string;
      creditUnits: number;
      latestResultStatus: string | null;
      latestSession: string | null;
      latestSemester: string | null;
      statusDescription: string;
      issueCategory: 'UNPUBLISHED_RESULT' | 'MISSING_RESULT' | 'FAILED';
    }>;
    requirementsChecklist?: Array<{
      key: string;
      label: string;
      met: boolean;
      detail: string;
    }>;
  } | null>(null);
  const [progressionHistory, setProgressionHistory] = useState<{
    currentStage: string | null;
    currentSession?: string | null;
    history: any[];
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [acceptanceFeePaid, setAcceptanceFeePaid] = useState<boolean>(false);
  const [acceptanceFeeAmount, setAcceptanceFeeAmount] = useState<number>(0);
  const [feeSummary, setFeeSummary] = useState<StudentFeeSummary | null>(null);
  const [clearanceEligibility, setClearanceEligibility] = useState<any>(null);
  const [payingTarget, setPayingTarget] = useState<string | null>(null);
  const [consolidatedModalOpen, setConsolidatedModalOpen] = useState(false);
  const [idCardServerCheck, setIdCardServerCheck] = useState<{
    checked: boolean;
    allowed: boolean;
    message?: string;
    totalOutstandingCompulsory?: number;
    outstandingCompulsoryItems?: FeeLedgerItem[];
    registrarDisplayName?: string;
    rectorDisplayName?: string;
    brandingSnapshot?: any;
  }>({ checked: false, allowed: false });

  // Filters
  const [courseWildcard, setCourseWildcard] = useState('');
  const [resultWildcard, setResultWildcard] = useState('');
  const [resultGradeFilter, setResultGradeFilter] = useState('');
  const [resultLevelFilter, setResultLevelFilter] = useState('');
  const [resultSessionFilter, setResultSessionFilter] = useState('');
  const [resultSemesterFilter, setResultSemesterFilter] = useState<'ALL' | 'First Semester' | 'Second Semester'>('ALL');
  const [invoiceWildcard, setInvoiceWildcard] = useState('');
  const [invoiceStatusFilter, setInvoiceStatusFilter] = useState('');

  const currentReg = registrationsByTerm[selectedTerm] || null;

  const syncSelectedForTerm = (
    term: 'First Semester' | 'Second Semester',
    coursesList: Course[],
    regsMap: Record<string, CourseRegistration>,
    studentObj: Student | null
  ) => {
    const existingReg = regsMap[term];
    if (existingReg) {
      setSelectedCourseIds(existingReg.courseIds || []);
      return;
    }
    const isExtension = String(studentObj?.level || '').startsWith('Extension');
    const termCourses = coursesList.filter(
      (c) => c.semester === term && (isExtension || !studentObj?.level || c.level === studentObj.level)
    );
    setSelectedCourseIds(termCourses.map((c) => c.id));
  };

  const loadStudentData = async () => {
    setLoading(true);
    try {
      const stdRes = await api.getMyStudentProfile();
      if (stdRes.success) {
        const std: Student = stdRes.student;
        setStudent(std);

        const defaultTerm: 'First Semester' | 'Second Semester' =
          settings?.currentSemester === 'Second Semester' ? 'Second Semester' : 'First Semester';

        const activeSession = std.progressionSession || settings?.currentSession || '';
        const [crsRes, regRes, resRes, invRes, docRes, histRes, eligRes, feeSumRes, cmpRes, stdDocsRes, clearanceRes] = await Promise.all([
          api.getCourses({ programmeId: std.programmeId, publishedOnly: true }).catch(() => ({ success: false, courses: [] })),
          api.getMyRegistration(undefined, activeSession || undefined).catch(() => ({ success: false, registration: null, registrations: [] })),
          api.getMyResults().catch(() => ({ success: false, results: [] })),
          api.getInvoices().catch(() => ({ success: false, invoices: [] })),
          api.getMyDocuments().catch(() => ({ success: false, documents: [], acceptanceFeePaid: false, acceptanceFeeAmount: 0 })),
          api.getProgressionHistory(std.id).catch(() => ({ success: false, currentStage: null, history: [] })),
          api.getProgressionEligibility(std.id).catch(() => ({ success: false, eligibility: null })),
          api.getMyFeeSummary().catch(() => ({ success: false, summary: null })),
          api.getResultComplaints().catch(() => ({ success: false, complaints: [] })),
          api.getMyStudentDocuments().catch(() => ({ success: false, documents: [] })),
          api.getClearanceEligibility().catch(() => ({ success: false, eligibility: null })),
        ]);

        const loadedCourses: Course[] = crsRes.success ? crsRes.courses || [] : [];
        setEligibleCourses(loadedCourses);

        const rawRegsList: CourseRegistration[] = Array.isArray(regRes.registrations)
          ? regRes.registrations
          : regRes.registration
          ? [regRes.registration]
          : [];
        const regsList = rawRegsList.filter(
          (r) =>
            (!activeSession || r.session === activeSession) &&
            (!std.level || !r.level || String(r.level).trim() === String(std.level).trim())
        );
        const regsMap: Record<string, CourseRegistration> = {};
        for (const r of regsList) {
          if (r?.semester) regsMap[r.semester] = r;
        }
        setRegistrationsByTerm(regsMap);
        setSelectedTerm(defaultTerm);
        syncSelectedForTerm(defaultTerm, loadedCourses, regsMap, std);

        if (resRes.success) setResults(resRes.results);
        if (invRes.success) setInvoices(invRes.invoices);
        if (docRes.success) setIssuedDocs(docRes.documents);
        if (cmpRes.success) setComplaints(cmpRes.complaints || []);
        if (stdDocsRes.success) setPostAdmissionDocs(stdDocsRes.documents || []);
        if (clearanceRes.success && clearanceRes.eligibility) {
          setClearanceEligibility(clearanceRes.eligibility);
        } else {
          setClearanceEligibility(null);
        }
        if (histRes.success) setProgressionHistory({ currentStage: histRes.currentStage, history: histRes.history });
        if (eligRes.success && eligRes.eligibility) setEligibility(eligRes.eligibility);
        if (feeSumRes.success && feeSumRes.summary) {
          setFeeSummary(feeSumRes.summary);
          setIdCardServerCheck({
            checked: true,
            allowed: Boolean(feeSumRes.summary.idCardEligible),
            totalOutstandingCompulsory: feeSumRes.summary.totalOutstandingCompulsory,
            outstandingCompulsoryItems: feeSumRes.summary.outstandingCompulsoryItems,
          });
        } else {
          setFeeSummary(null);
        }

        setAcceptanceFeePaid(Boolean(feeSumRes.success && feeSumRes.summary ? feeSumRes.summary.acceptanceFeePaid : std.acceptanceFeePaid || docRes.acceptanceFeePaid));
        setAcceptanceFeeAmount(Number(feeSumRes.success && feeSumRes.summary ? feeSumRes.summary.acceptanceFeeAmount || 0 : std.acceptanceFeeAmount || docRes.acceptanceFeeAmount || 0));
      } else if (user?.role === 'SUPER_ADMIN') {
        setStudent(null);
        const allStds = await api.getStudents().catch(() => ({ success: false, students: [] }));
        if (allStds.success) setAvailableStudents(allStds.students || []);
      }
    } catch (err: any) {
      if (user?.role === 'SUPER_ADMIN') {
        setStudent(null);
        const allStds = await api.getStudents().catch(() => ({ success: false, students: [] }));
        if (allStds.success) setAvailableStudents(allStds.students || []);
      } else {
        console.error('Failed to load student details:', err);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyAcceptanceReconciliation = async (tx: any) => {
    const reference = String(tx.reference || '').trim();

    if (!reference) {
      setStatusMessage('The Acceptance Fee payment reference is missing.');
      return;
    }

    setPayingTarget(`acceptance-reconcile:${tx.id}`);
    setStatusMessage('Rechecking the existing Acceptance Fee transaction with Paystack...');

    try {
      const verification = await api.verifyPaystackPayment(reference);

      if (verification.success && verification.paymentRecorded) {
        await loadStudentData();

        if ((verification as any).relationalReconciled) {
          setStatusMessage('Acceptance Fee payment successfully verified and reconciled with the SQLite payment ledger.');
        } else {
          setStatusMessage('Paystack confirmed the existing payment, but relational reconciliation is not yet confirmed. Please check again later.');
        }
      } else {
        setStatusMessage('Paystack has not confirmed the existing transaction. No new payment was initiated.');
      }
    } catch (error: any) {
      setStatusMessage(
        error?.message ||
        'Acceptance Fee reconciliation failed. The existing payment record has not been replaced.'
      );
    } finally {
      setPayingTarget(null);
    }
  };
  useEffect(() => {
    if (!user?.id || user.role !== 'STUDENT') return;
    const callbackUrl = new URL(window.location.href);
    const reference = callbackUrl.searchParams.get('reference') || callbackUrl.searchParams.get('trxref');
    if (!reference) return;

    let cancelled = false;
    setStatusMessage('Verifying your Paystack transaction with the payment provider...');
    void (async () => {
      try {
        const verification = await api.verifyPaystackPayment(reference);
        if (cancelled) return;
        if (verification.success && verification.paymentRecorded) {
          await loadStudentData();
          if (cancelled) return;
          setStatusMessage('Paystack payment verified successfully. Your student fee ledger has been updated.');
        if ((verification as any).isAcceptanceFee) {
          setActiveSection('documents');
          setStatusMessage('Acceptance fee verified successfully. Your Post-Admission Clearance section is now open.');
        }
          if (verification.payment) {
            onOpenPrintModal('PAYMENT_RECEIPT', {
              ...verification.payment,
              feeName: verification.payment.title || 'Student Fee Payment',
              feeCode: verification.payment.feeItemId || verification.payment.invoiceId || reference,
              student: {
                ...(student || {}),
                fullName: student?.fullName || user?.fullName || undefined,
                matricNumber: student?.matricNumber || undefined,
              },
              receiptDetails: {
                studentName: student?.fullName || user?.fullName || 'Student',
                matricNumber: student?.matricNumber || '',
              },
            });
          }
        } else {
          setStatusMessage('Paystack has not confirmed this payment yet. Your invoice remains unsettled until server verification succeeds.');
        }
      } catch (error: any) {
        if (!cancelled) {
          setStatusMessage(error?.message || 'Payment verification is temporarily unavailable. Your invoice has not been marked as paid.');
        }
      } finally {
        callbackUrl.searchParams.delete('reference');
        callbackUrl.searchParams.delete('trxref');
        window.history.replaceState({}, '', `${callbackUrl.pathname}${callbackUrl.search}${callbackUrl.hash}`);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  useEffect(() => {
    loadStudentData();
  }, [user]);

  useEffect(() => {
    if (activeSection !== 'journey' || !student?.id) return;
    let cancelled = false;
    (async () => {
      try {
        const [stdRes, histRes, eligRes] = await Promise.all([
          api.getMyStudentProfile().catch(() => null),
          api.getProgressionHistory(student.id).catch(() => null),
          api.getProgressionEligibility(student.id).catch(() => null),
        ]);
        if (cancelled) return;
        if (stdRes?.success && stdRes.student) setStudent(stdRes.student);
        if (histRes?.success) {
          setProgressionHistory({ currentStage: histRes.currentStage, history: histRes.history });
        }
        if (eligRes?.success && eligRes.eligibility) setEligibility(eligRes.eligibility);
      } catch {
        // ignore transient refresh failure
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeSection, student?.id]);

  useEffect(() => {
    if (activeSection !== 'idcard' || !student) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await api.getMyIdCard(true);
        if (!cancelled && res?.success) {
          setIdCardServerCheck({
            checked: true,
            allowed: true,
            registrarDisplayName: res.student?.registrarDisplayName || '',
            rectorDisplayName: res.student?.rectorDisplayName || '',
            brandingSnapshot: res.student?.brandingSnapshot || null,
          });
        }
      } catch (err: any) {
        if (!cancelled) {
          setIdCardServerCheck({
            checked: true,
            allowed: false,
            message: err?.message || 'Compulsory fee clearance is required to access your Student ID Card.',
            totalOutstandingCompulsory: feeSummary?.totalOutstandingCompulsory,
            outstandingCompulsoryItems: feeSummary?.outstandingCompulsoryItems,
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeSection, student?.id, feeSummary?.idCardEligible]);

  useEffect(() => {
    setSelectedTerm(activeSemester);
    syncSelectedForTerm(activeSemester, eligibleCourses, registrationsByTerm, student);
  }, [activeSemester]);

  const isGraduatedStudent = Boolean(
    student?.progressionStatus === 'GRADUATED' ||
      student?.progressionStage === 'GRADUATED' ||
      student?.academicStatus === 'Graduated'
  );
  const registrationDeadline = String(settings?.registrationDeadline || '').trim();
  const isRegistrationClosed = Boolean(
    registrationDeadline && new Date().toISOString().slice(0, 10) > registrationDeadline
  );

  // A submitted registration is locked until the HOD rejects it, or if graduated / deadline passed.
  const isRegistrationLocked = Boolean(
    isGraduatedStudent || isRegistrationClosed || !acceptanceFeePaid || (currentReg && currentReg.status !== 'REJECTED')
  );
  const isPhotoLocked = Boolean(user?.photoLocked || user?.role === 'STUDENT' || student?.id);

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (isPhotoLocked) {
      setStatusMessage('Profile picture cannot be modified after admission has been offered.');
      return;
    }
    setLoading(true);
    try {
      const dataUrl = await readImageFileAsDataUrl(file, { maxDimension: 480, quality: 0.85 });
      const res = await api.updateProfile({ photoUrl: dataUrl });
      if (res.success) {
        setStudent((prev) => (prev ? { ...prev, photoUrl: dataUrl } : prev));
        await refreshUserData();
        setStatusMessage('Passport photograph updated across your ID card, slips, and official records.');
      }
    } catch (err: any) {
      setStatusMessage(err.message || 'Failed to update passport photograph.');
    } finally {
      setLoading(false);
    }
  };

  const toggleCourse = (id: string) => {
    if (isRegistrationLocked) return;
    if (selectedCourseIds.includes(id)) {
      setSelectedCourseIds(selectedCourseIds.filter((cid) => cid !== id));
    } else {
      setSelectedCourseIds([...selectedCourseIds, id]);
    }
  };

  const handleRegisterCourses = async () => {
    if (isGraduatedStudent) {
      setStatusMessage('Graduated students cannot register for new courses.');
      return;
    }
    if (isRegistrationClosed) {
      setStatusMessage('Registration Closed — the deadline for the active semester has passed.');
      return;
    }
    if (isRegistrationLocked) {
      setStatusMessage(`Your ${selectedTerm} course registration has already been submitted and is locked pending HOD review.`);
      return;
    }
    if (selectedCourseIds.length === 0) {
      setStatusMessage('Please select at least one course.');
      return;
    }
    setLoading(true);
    try {
      const res = await api.registerCourses(selectedCourseIds, selectedTerm);
      if (res.success) {
        const nextRegs = { ...registrationsByTerm, [selectedTerm]: res.registration };
        setRegistrationsByTerm(nextRegs);
        setSelectedCourseIds(res.registration.courseIds || selectedCourseIds);
        setStatusMessage(
          `${selectedTerm} course registration submitted successfully! Awaiting HOD approval.`
        );
      }
    } catch (err: any) {
      setStatusMessage(err.message || 'Registration failed');
    } finally {
      setLoading(false);
    }
  };
  const handleOpenComplaintModal = (r: AssessmentResult, crs?: Course) => {
    setComplaintModalResult({
      courseId: r.courseId,
      courseCode: r.courseCode || crs?.code || r.courseId,
      courseTitle: r.courseTitle || crs?.title || 'Academic Course',
      session: r.session || settings?.currentSession || '2026/2027',
      semester: resolveResultSemester(r),
    });
    setComplaintType('Wrong Score');
    setComplaintDetails('');
    setComplaintDoc(null);
  };

  const handleComplaintDocUpload = async (file: File | undefined) => {
    if (!file) return;
    try {
      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Could not read file.'));
        reader.readAsDataURL(file);
      });
      const up = await api.uploadAdmissionDocument({
        fileName: file.name,
        label: 'Result Complaint Attachment',
        mimeType: file.type || 'application/octet-stream',
        base64Data,
      });
      if (up.success && up.document) {
        setComplaintDoc(up.document);
      }
    } catch (err: any) {
      setStatusMessage(err?.message || 'Failed to upload complaint attachment.');
    }
  };

  const handleSubmitComplaint = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!complaintModalResult) return;
    if (complaintDetails.trim().length < 5) {
      setStatusMessage('Please describe your complaint in at least 5 characters.');
      return;
    }
    setComplaintSubmitting(true);
    try {
      const res = await api.submitResultComplaint({
        courseId: complaintModalResult.courseId,
        complaintType,
        details: complaintDetails.trim(),
        session: complaintModalResult.session,
        semester: complaintModalResult.semester,
        supportingDocument: complaintDoc || undefined,
      });
      if (res.success && res.complaint) {
        setComplaints((prev) => [res.complaint, ...prev]);
        setComplaintModalResult(null);
        setStatusMessage(`Result review request submitted for ${res.complaint.courseCode}.`);
      }
    } catch (err: any) {
      setStatusMessage(err?.message || 'Unable to submit complaint.');
    } finally {
      setComplaintSubmitting(false);
    }
  };

  const handlePostAdmissionDocUpload = async (file: File | undefined) => {
    if (!file) return;
    setPostDocUploading(true);
    try {
      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read file.'));
        reader.readAsDataURL(file);
      });
      const res = await api.uploadMyStudentDocument({
        label: postDocLabel.trim() || 'Post-Admission Credential',
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        base64Data,
      });
      if (res.success) {
        setPostAdmissionDocs(res.documents || []);
        setStatusMessage(`${postDocLabel} uploaded to your official student file.`);
      }
    } catch (err: any) {
      setStatusMessage(err?.message || 'Failed to upload document.');
    } finally {
      setPostDocUploading(false);
    }
  };

  const handlePayInvoice = async (invoiceId: string, _openReceipt = true) => {
    setLoading(true);
    try {
      const res = await api.initializePaystackPayment({ invoiceId });
      if (!res.success) throw new Error('Payment checkout could not be initialized.');
      if (res.simulation) {
        setStatusMessage('Completing local simulated invoice payment...');
        const completed = await api.completeSimulatedPayment(res.reference);
        if (!completed.success || !completed.paymentRecorded) throw new Error(completed.message || 'Simulated payment was not confirmed.');
        await loadStudentData();
        setStatusMessage('SIMULATED PAYMENT ONLY: the local invoice ledger was updated. No external funds were received.');
        setLoading(false);
        return;
      }
      if (!res.authorizationUrl) throw new Error('Paystack checkout URL was not returned.');
      setStatusMessage(`Opening Paystack ${res.mode === 'live' ? 'payment' : 'test checkout'} for invoice payment...`);
      window.location.assign(res.authorizationUrl);
    } catch (err: any) {
      setStatusMessage(err.message || 'Paystack checkout could not be initialized. No payment has been recorded.');
      setLoading(false);
    }
  };

  const handlePayAcceptanceFee = async (_openReceipt = false) => {
    if (!student?.id) {
      setStatusMessage('Student profile is not available for acceptance-fee checkout.');
      return;
    }
    setLoading(true);
    try {
      if (!feeSummary) throw new Error('Your fee ledger is unavailable. Acceptance-fee checkout is disabled until the Bursary ledger can be verified.');
      const relationalAcceptance = feeSummary.items.find((item) => item.feeCode === 'ACCEPTANCE_FEE');
      if (feeSummary.items.some((item) => item.sourceType === 'OBLIGATION') && !relationalAcceptance) {
        throw new Error('The Bursary has not yet assigned an ACCEPTANCE_FEE obligation to your student ledger. Please contact the Bursary.');
      }
      const res = await api.initializePaystackPayment(relationalAcceptance ? { obligationId: relationalAcceptance.id } : { feeItemId: `acceptance-${student.id}` });
      if (!res.success) throw new Error('Acceptance-fee checkout could not be initialized.');
      if (res.simulation) {
        throw new Error('Acceptance-fee simulation is disabled. Configure Paystack test mode and retry checkout.');
      }
      if (!res.authorizationUrl) throw new Error('Paystack checkout URL was not returned.');
      setStatusMessage(`Opening Paystack ${res.mode === 'live' ? 'payment' : 'test checkout'} for the acceptance fee...`);
      window.location.assign(res.authorizationUrl);
    } catch (err: any) {
      setStatusMessage(err.message || 'Acceptance-fee checkout could not be initialized. No payment has been recorded.');
      setLoading(false);
    }
  };

  const handleStartClearance = async () => {
    setLoading(true);
    setStatusMessage(null);
    try {
      const result = await api.initiateClearance();
      setClearanceEligibility(result.eligibility);
      setStatusMessage(
        result.eligibility?.eligible
          ? 'Post-admission clearance is eligible. Open your Student Eligibility Form.'
          : 'Post-admission clearance initiated. Complete the acceptance-fee payment to continue.'
      );
    } catch (error: any) {
      setStatusMessage(error?.message || 'Post-admission clearance could not be initiated.');
    } finally {
      setLoading(false);
    }
  };

  const handlePayClearanceAcceptance = async () => {
    await handlePayAcceptanceFee();
  };

  const handleOpenClearanceForm = async () => {
    // Open the tab synchronously within the user's click event.
    // This prevents browsers from treating the later PDF navigation
    // as an unsolicited popup after the API request completes.
    const popup = window.open('', '_blank');

    if (!popup) {
      setStatusMessage(
        'Your browser blocked the Eligibility Form window. Allow pop-ups for this site and try again.'
      );
      return;
    }

    setLoading(true);
    setStatusMessage(null);

    try {
      const { blobUrl } = await api.fetchClearancePdfBlobUrl(false);

      popup.location.href = blobUrl;

      setStatusMessage('Student Eligibility Form opened.');

      window.setTimeout(() => {
        URL.revokeObjectURL(blobUrl);
      }, 60000);
    } catch (error: any) {
      popup.close();
      setStatusMessage(
        error?.message || 'The Eligibility Form could not be opened.'
      );
    } finally {
      setLoading(false);
    }
  };

  const handleDownloadClearanceForm = async () => {
    setLoading(true);
    setStatusMessage(null);
    try {
      const { blobUrl } = await api.fetchClearancePdfBlobUrl(true);
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = 'EDOCASTI_Student_Eligibility_Form.pdf';
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      setStatusMessage('Student Eligibility Form downloaded.');
    } catch (error: any) {
      setStatusMessage(error?.message || 'The Eligibility Form could not be downloaded.');
    } finally {
      setLoading(false);
    }
  };

  const handlePayIndividualFee = async (feeItem: FeeLedgerItem, _openReceipt = true) => {
    setPayingTarget(feeItem.id);
    setLoading(true);
    try {
      const res = await api.initializePaystackPayment({ feeItemId: feeItem.id });
      if (!res.success) throw new Error('Fee checkout could not be initialized.');
      if (res.simulation) {
        setStatusMessage(`Completing local simulated payment for ${feeItem.title}...`);
        const completed = await api.completeSimulatedPayment(res.reference);
        if (!completed.success || !completed.paymentRecorded) throw new Error(completed.message || 'Simulated payment was not confirmed.');
        await loadStudentData();
        setStatusMessage(`SIMULATED PAYMENT ONLY: ${feeItem.title} ledger updated. No external funds were received.`);
        setPayingTarget(null);
        setLoading(false);
        return;
      }
      if (!res.authorizationUrl) throw new Error('Paystack checkout URL was not returned.');
      setStatusMessage(`Opening Paystack ${res.mode === 'live' ? 'payment' : 'test checkout'} for ${feeItem.title}...`);
      window.location.assign(res.authorizationUrl);
    } catch (err: any) {
      setStatusMessage(err.message || 'Fee checkout could not be initialized. No payment has been recorded.');
      setPayingTarget(null);
      setLoading(false);
    }
  };

  const handlePayConsolidated = async () => {
    setConsolidatedModalOpen(false);
    setStatusMessage('Paystack checkout currently processes one fee item per verified transaction. Please use the individual Pay buttons. No payment has been initiated.');
  };


  const isExtensionStudent = String(student?.level || '').startsWith('Extension');
  const termEligibleCourses = eligibleCourses.filter(
    (c) => c.semester === selectedTerm && (isExtensionStudent || !student?.level || c.level === student.level)
  );

  const totalSelectedCredits = termEligibleCourses
    .filter((c) => selectedCourseIds.includes(c.id))
    .reduce((sum, c) => sum + c.creditUnits, 0);

  const filteredCourses = termEligibleCourses.filter((c) =>
    matchesWildcard(courseWildcard, c.code, c.title, c.lecturerName, c.level, c.semester)
  );

  const resolveResultSemester = (r: AssessmentResult): string => {
    const crs = eligibleCourses.find((c) => c.id === r.courseId);
    return r.courseSemester || crs?.semester || r.semester || 'First Semester';
  };

  const resolveResultLevel = (r: AssessmentResult): string => {
    const crs = eligibleCourses.find((c) => c.id === r.courseId);
    const direct = String(r.courseLevel || crs?.level || '').trim();
    if (direct) return direct;
    const text = `${r.courseTitle || ''} ${r.courseCode || ''}`;
    if (/\bND\s*II\b/i.test(text)) return 'ND II';
    if (/\bND\s*I\b/i.test(text)) return 'ND I';
    if (/\bHND\s*II\b/i.test(text)) return 'HND II';
    if (/\bHND\s*I\b/i.test(text)) return 'HND I';
    return 'General';
  };

  const levelRank = (lvl: string): number => {
    if (lvl === 'ND I') return 1;
    if (lvl === 'ND II') return 2;
    if (lvl === 'HND I') return 3;
    if (lvl === 'HND II') return 4;
    return 9;
  };

  const resultLevels = Array.from(
    new Set(results.map((r) => resolveResultLevel(r)).filter(Boolean))
  ).sort((a, b) => {
    const rDiff = levelRank(a) - levelRank(b);
    return rDiff !== 0 ? rDiff : a.localeCompare(b);
  });

  const resultSessions = Array.from(
    new Set([settings?.currentSession, ...results.map((r) => r.session)].filter(Boolean) as string[])
  ).sort((a, b) => b.localeCompare(a));

  const filteredResults = results.filter((r) => {
    if (resultGradeFilter && (r.status !== 'PUBLISHED' || r.grade !== resultGradeFilter)) return false;
    const resolvedLevel = resolveResultLevel(r);
    if (resultLevelFilter && resolvedLevel !== resultLevelFilter) return false;
    if (resultSessionFilter && r.session !== resultSessionFilter) return false;
    const resolvedSem = resolveResultSemester(r);
    if (resultSemesterFilter !== 'ALL' && resolvedSem !== resultSemesterFilter) return false;
    const crs = eligibleCourses.find((c) => c.id === r.courseId);
    return matchesWildcard(
      resultWildcard,
      r.courseCode || crs?.code,
      r.courseTitle || crs?.title,
      r.courseId,
      r.status === 'PUBLISHED' ? r.grade : '',
      r.session,
      resolvedLevel,
      resolvedSem
    );
  });

  const getSemesterResultKey = (r: AssessmentResult) =>
    `${resolveResultLevel(r)}::${r.session || 'Session not specified'}::${resolveResultSemester(r)}`;

  const semesterGroups = Array.from(new Set(filteredResults.map((r) => getSemesterResultKey(r))))
    .sort((a, b) => {
      const [lvlA, sessA, semA] = a.split('::');
      const [lvlB, sessB, semB] = b.split('::');
      const lvlDiff = levelRank(lvlA) - levelRank(lvlB);
      if (lvlDiff !== 0) return lvlDiff;
      if (lvlA !== lvlB) return lvlA.localeCompare(lvlB);
      if (sessA !== sessB) return sessB.localeCompare(sessA);
      const rank = (s: string) => (s === 'First Semester' ? 1 : s === 'Second Semester' ? 2 : 3);
      return rank(semA) - rank(semB);
    })
    .map((key) => {
      const [level, session, semester] = key.split('::');

      const published = results.filter(
        (r) =>
          r.status === 'PUBLISHED' &&
          resolveResultLevel(r) === level &&
          (r.session || 'Session not specified') === session &&
          resolveResultSemester(r) === semester
      );

      const weighted = published.map((r) => {
        const course = eligibleCourses.find((c) => c.id === r.courseId);
        const units = Number(r.creditUnits ?? course?.creditUnits);
        const point = Number(r.gradePoint);

        return {
          units,
          point,
          valid: Number.isFinite(units) && units > 0 && Number.isFinite(point),
        };
      });

      const complete = weighted.length > 0 && weighted.every((item) => item.valid);

      const totalUnits = weighted.reduce((sum, item) => sum + (item.valid ? item.units : 0), 0);

      const totalPoints = weighted.reduce((sum, item) => sum + (item.valid ? item.units * item.point : 0), 0);

      return {
        key,
        level,
        session,
        semester,
        gpa: complete && totalUnits > 0 ? Number((totalPoints / totalUnits).toFixed(2)) : null,
        creditsUsed: complete ? totalUnits : null,
        published,
        displayed: filteredResults.filter((r) => getSemesterResultKey(r) === key),
      };
    });

  const filteredInvoices = invoices.filter((inv) => {
    if (invoiceStatusFilter && inv.status !== invoiceStatusFilter) return false;
    return matchesWildcard(invoiceWildcard, inv.invoiceNumber, inv.title, inv.session, inv.status);
  });

  const isIdCardEligible = Boolean(
    feeSummary ? feeSummary.idCardEligible : acceptanceFeePaid && (student?.totalOutstandingCompulsory ?? 1) <= 0
  ) && (!idCardServerCheck.checked || idCardServerCheck.allowed);
  const resolvedPhoto = student?.photoUrl || user?.photoUrl || '';
  const idCardSnapshot = idCardServerCheck.brandingSnapshot;

  const liveIdCardSettings = settings && idCardSnapshot
    ? {
        ...settings,
        ...(idCardSnapshot.documentCmsSnapshot || {}),
        institutionName: String(idCardSnapshot.documentCmsSnapshot?.institutionName || settings.institutionName || 'Edo State College of Agriculture, Science and Technology, Iguoriakhi').trim(),
        shortName: String(idCardSnapshot.documentCmsSnapshot?.shortName || settings.shortName || 'EDOCASTI').trim(),
        studentIdCardTemplate: idCardSnapshot.template ?? idCardSnapshot.documentCmsSnapshot?.studentIdCardTemplate ?? settings.studentIdCardTemplate ?? '',
        studentIdCardFooter: idCardSnapshot.footer ?? idCardSnapshot.documentCmsSnapshot?.studentIdCardFooter ?? settings.studentIdCardFooter ?? '',
        studentIdCardRegistrarName: idCardSnapshot.registrarDisplayName || settings.studentIdCardRegistrarName || '',
        studentIdCardRegistrarTitle: idCardSnapshot.registrarTitle ?? settings.studentIdCardRegistrarTitle ?? '',
        studentIdCardRegistrarSignatureUrl: idCardSnapshot.registrarSignatureUrl ?? settings.studentIdCardRegistrarSignatureUrl ?? '',
        studentIdCardRectorName: idCardSnapshot.rectorDisplayName || settings.studentIdCardRectorName || '',
        studentIdCardRectorTitle: idCardSnapshot.rectorTitle ?? settings.studentIdCardRectorTitle ?? '',
        studentIdCardRectorSignatureUrl: idCardSnapshot.rectorSignatureUrl ?? settings.studentIdCardRectorSignatureUrl ?? '',
        studentIdCardSchoolStampUrl: idCardSnapshot.schoolStampUrl ?? settings.studentIdCardSchoolStampUrl ?? '',
      }
    : settings;
  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      {user?.role === 'SUPER_ADMIN' && !student && !loading && (
        <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 rounded-2xl p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
                <UserCheck className="w-4 h-4 text-amber-600" /> Super Admin · Act As a Student Account
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                Your Super Admin profile does not have a student matriculation record. Select any student below to view and act on their Student Portal.
              </p>
            </div>
          </div>
          {availableStudents.length === 0 ? (
            <p className="text-xs text-slate-500">No student accounts found yet.</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {availableStudents.map((std) => (
                <div
                  key={std.id}
                  className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                      {std.fullName || std.matricNumber}
                    </div>
                    <div className="text-[11px] font-mono text-emerald-800 dark:text-emerald-400 truncate">
                      {std.matricNumber} · {std.level}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => std.userId && void actAsUser(std.userId)}
                    disabled={!std.userId}
                    className="px-2.5 py-1.5 rounded-lg bg-emerald-800 hover:bg-emerald-900 text-white text-[11px] font-bold shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    Act As
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Student Banner */}
      <div className="bg-linear-to-r from-emerald-950 via-emerald-900 to-slate-900 text-white rounded-3xl p-6 sm:p-8 shadow-sm flex flex-wrap items-center justify-between gap-6 border border-emerald-800">
        <div className="flex items-center gap-4">
          <div className="relative group">
            <div className="w-20 h-24 rounded-2xl bg-emerald-800 text-amber-300 flex items-center justify-center font-bold text-3xl border-2 border-amber-400 shadow-md overflow-hidden">
              {resolvedPhoto ? (
                <img
                  src={resolvedPhoto}
                  alt={student?.fullName || user?.fullName}
                  className="w-full h-full object-cover"
                />
              ) : (
                <span aria-label="No photo">👤</span>
              )}
            </div>
            {isPhotoLocked ? (
              <span
                title="Passport photograph is locked after admission offer"
                className="absolute -bottom-2 -right-2 bg-slate-800 text-amber-300 border border-amber-400/60 p-1.5 rounded-lg shadow-md"
              >
                <Lock className="w-3.5 h-3.5" />
              </span>
            ) : (
              <label
                title="Upload / Update Passport Photograph"
                className="absolute -bottom-2 -right-2 bg-amber-400 hover:bg-amber-300 text-slate-950 p-1.5 rounded-lg shadow-md cursor-pointer transition"
              >
                <Upload className="w-3.5 h-3.5" />
                <input type="file" accept="image/*" onChange={handlePhotoUpload} className="hidden" />
              </label>
            )}
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs px-2.5 py-0.5 rounded-full font-bold bg-amber-400 text-slate-950 uppercase">
                {student?.level || 'ND I'} Student
              </span>
              <span className="text-xs text-emerald-300 font-semibold">
                Status: {student?.academicStatus || 'Good Standing'}
              </span>
            </div>
            <h1 className="text-2xl font-bold mt-1 text-white uppercase tracking-tight">
              {student?.fullName || user?.fullName}
            </h1>
            <p className="text-xs text-emerald-200 font-mono mt-0.5">
              Matriculation No: <strong>{student?.matricNumber || 'EDOCASTI/ND/2024/0101'}</strong>
            </p>
            <p className="text-xs text-emerald-300/80 mt-0.5">
              {student?.programmeName || 'National Diploma Programme'} {'\u2022'} {student?.departmentName}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-4 bg-white/10 px-5 py-3 rounded-2xl backdrop-blur-xs border border-white/10">
          <div className="text-right">
            <span className="text-xs text-emerald-200 block uppercase font-semibold">Cumulative GPA</span>
            <span className="text-2xl font-black text-amber-400 tabular-nums">
              {Number(student?.cgpa || 0).toFixed(2)}
            </span>
            <span className="text-[10px] text-emerald-300 block">Scale: 5.00</span>
          </div>
          <div className="h-10 w-[1px] bg-white/20"></div>
          <div className="text-right">
            <span className="text-xs text-emerald-200 block uppercase font-semibold">Session</span>
            <span className="text-sm font-bold text-white">{student?.progressionSession || settings?.currentSession || '2026/2027'}</span>
            <span className="text-[10px] text-emerald-300 block">{settings?.currentSemester}</span>
          </div>
        </div>
      </div>

      {statusMessage && (
        <div className="p-4 bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-300 dark:border-emerald-800 rounded-xl text-xs text-emerald-900 dark:text-emerald-200 flex items-center justify-between">
          <span>{statusMessage}</span>
          <button onClick={() => setStatusMessage(null)} className="font-bold text-emerald-700 dark:text-emerald-300 cursor-pointer">×</button>
        </div>
      )}

      {/* Navigation Sub-Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
        {[
          { id: 'courses', label: 'Course Enrolment & Slips', icon: BookOpen },
          { id: 'results', label: 'Exam Results', icon: Award },
          { id: 'documents', label: 'Post-Admission Clearance & Documents', icon: FileText },
          { id: 'finance', label: 'Bursary Fees & Payments', icon: CreditCard },
          { id: 'idcard', label: 'Student ID Card (Flippable)', icon: ShieldCheck },
          { id: 'journey', label: 'Academic Journey', icon: Award },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = activeSection === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveSection(tab.id as any)}
              className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center gap-2 cursor-pointer whitespace-nowrap ${
                active
                  ? 'bg-emerald-800 text-white dark:bg-emerald-700 shadow-xs'
                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <Icon className="w-4 h-4" /> {tab.label}
            </button>
          );
        })}
      </div>

      {/* Section 1: Course Registration (Locked to CMS Single Active Semester) */}
      {activeSection === 'courses' && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 shadow-xs space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                {settings?.currentSession || '2026/2027'} Programme Course Registration ({selectedTerm})
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Filtered to your School, Department, Programme ({student?.programmeName || 'Programme'}), Level ({student?.level || 'Current Level'}), and the single Active Semester.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-800 dark:text-slate-200">
                <Lock className="w-3.5 h-3.5 text-emerald-700" /> Active Semester: {selectedTerm}
              </span>

              {registrationDeadline && (
                <span className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold ${
                  isRegistrationClosed
                    ? 'bg-red-100 text-red-800 border border-red-200'
                    : 'bg-amber-50 text-amber-900 border border-amber-200'
                }`}>
                  <Clock className="w-3.5 h-3.5" />
                  {isRegistrationClosed ? 'Registration Closed' : `Deadline: ${registrationDeadline}`}
                </span>
              )}

              <span className="text-xs font-bold px-3 py-1.5 bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 rounded-lg tabular-nums">
                Selected: {totalSelectedCredits} Credit Units
              </span>

              {currentReg && (
                <button
                  onClick={() =>
                    onOpenPrintModal('COURSE_REGISTRATION', {
                      ...currentReg,
                      student: { ...student, photoUrl: resolvedPhoto },
                      totalCredits: currentReg.totalCredits,
                      coursesList: eligibleCourses.filter((c) => currentReg.courseIds.includes(c.id)),
                    })
                  }
                  className="px-3.5 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-semibold rounded-lg flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap"
                >
                  <Printer className="w-4 h-4" /> Print / Download Slip
                </button>
              )}
            </div>
          </div>

          {isGraduatedStudent && (
            <div className="p-4 rounded-xl border border-amber-300 bg-amber-50 text-xs text-amber-950 flex items-center gap-2 font-semibold">
              <Award className="w-4 h-4 text-amber-700 shrink-0" />
              Your academic status is GRADUATED. Course registration is permanently closed.
            </div>
          )}

          {isRegistrationClosed && !isGraduatedStudent && (
            <div className="p-4 rounded-xl border border-red-300 bg-red-50 text-xs text-red-900 flex items-center gap-2 font-semibold">
              <Lock className="w-4 h-4 text-red-700 shrink-0" />
              Registration Closed — the registration deadline ({registrationDeadline}) for {settings?.currentSession} ({selectedTerm}) has passed.
            </div>
          )}

          <WildcardFilterBar
            query={courseWildcard}
            onQueryChange={setCourseWildcard}
            placeholder="Wildcard filter programme courses (e.g. AGT*, *Soil*, *Obanor*)..."
            totalCount={termEligibleCourses.length}
            filteredCount={filteredCourses.length}
          />

          <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 uppercase font-bold text-[11px]">
                <tr>
                  <th className="p-3 w-10">Select</th>
                  <th className="p-3">Course Code</th>
                  <th className="p-3">Course Title</th>
                  <th className="p-3 text-center">Units</th>
                  <th className="p-3">Assigned Lecturer</th>
                  <th className="p-3">Level / Term</th>
                  <th className="p-3 text-center">Reg. Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {filteredCourses.map((crs) => {
                  const isChecked = selectedCourseIds.includes(crs.id);
                  const isSubmittedRegistered = Boolean(
                    currentReg &&
                      currentReg.status !== 'REJECTED' &&
                      Array.isArray(currentReg.courseIds) &&
                      currentReg.courseIds.includes(crs.id)
                  );
                  return (
                    <tr
                      key={crs.id}
                      className={`transition ${
                        isChecked
                          ? 'bg-emerald-50/40 dark:bg-emerald-950/30'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
                      }`}
                    >
                      <td className="p-3 text-center">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          disabled={isRegistrationLocked}
                          onChange={() => toggleCourse(crs.id)}
                          className="w-4 h-4 text-emerald-600 rounded border-slate-300 cursor-pointer"
                        />
                      </td>
                      <td className="p-3 font-bold font-mono text-emerald-900 dark:text-emerald-400">
                        {crs.code}
                        {crs.isCompulsory && (
                          <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 font-sans">
                            Compulsory
                          </span>
                        )}
                      </td>
                      <td className="p-3 font-semibold text-slate-900 dark:text-slate-100">{crs.title}</td>
                      <td className="p-3 text-center font-bold tabular-nums">{crs.creditUnits}</td>
                      <td className="p-3 text-slate-600 dark:text-slate-300">{crs.lecturerName || 'Assigned by HOD'}</td>
                      <td className="p-3 text-slate-500 dark:text-slate-400">
                        {crs.level} {'\u2022'} {crs.semester}
                      </td>
                      <td className="p-3 text-center">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            isSubmittedRegistered
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                          }`}
                        >
                          {isSubmittedRegistered ? 'REGISTERED' : 'NOT-REGISTERED'}
                        </span>
                      </td>
                    </tr>
                  );
                })}
                {filteredCourses.length === 0 && (
                  <tr>
                    <td colSpan={7} className="p-6 text-center text-slate-500">
                      No published courses configured for your programme in {selectedTerm}.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {currentReg?.status === 'REJECTED' && (
            <div className="p-4 rounded-xl border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/40 text-xs text-red-900 dark:text-red-200 space-y-1">
              <div className="font-black flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
                Course Registration Rejected by HOD — Revision &amp; Resubmission Required
              </div>
              <p>
                <strong>Reason:</strong> {currentReg.rejectionComment || 'Please review your selected courses and resubmit.'}
              </p>
              {(currentReg.rejectedBy || currentReg.rejectedAt) && (
                <p className="text-[11px] text-red-700 dark:text-red-300">
                  Reviewed by: {currentReg.rejectedBy || 'HOD'}
                  {currentReg.rejectedAt ? ` · ${new Date(currentReg.rejectedAt).toLocaleString('en-GB')}` : ''}
                </p>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-4 pt-4 border-t border-slate-100 dark:border-slate-800">
            <div className="text-xs text-slate-500 dark:text-slate-400">
              {selectedTerm} Registration Status:{' '}
              <strong
                className={
                  currentReg?.status === 'REJECTED'
                    ? 'text-red-700 dark:text-red-400'
                    : 'text-emerald-800 dark:text-emerald-400'
                }
              >
                {currentReg?.status === 'APPROVED_BY_HOD'
                  ? 'REGISTERED • APPROVED BY HOD'
                  : currentReg?.status === 'SUBMITTED'
                  ? 'REGISTERED • SUBMITTED (AWAITING HOD APPROVAL)'
                  : currentReg?.status === 'REJECTED'
                  ? 'REJECTED (EDIT & RESUBMIT)'
                  : 'NOT-REGISTERED'}
              </strong>
            </div>

            {!isRegistrationLocked && (
              <button
                onClick={handleRegisterCourses}
                disabled={loading}
                className="px-5 py-2.5 bg-emerald-800 hover:bg-emerald-900 text-white font-bold text-xs rounded-xl flex items-center gap-2 cursor-pointer shadow-sm transition"
              >
                <Send className="w-4 h-4" />{' '}
                {currentReg?.status === 'REJECTED'
                  ? 'Resubmit Course Registration to HOD'
                  : 'Submit Course Registration to HOD'}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Section 2: Exam Results & Course Movement */}
      {activeSection === 'results' && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 shadow-xs space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                My Academic Results &amp; Course Movement
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Follow live course movement from Lecturer score submission through HOD approval to Exam Officer publication. Numeric marks and grades unlock upon publication.
              </p>
            </div>
            {eligibility && (
              <div className="px-3.5 py-2 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 text-xs">
                <div className="font-bold text-emerald-900 dark:text-emerald-300">
                  Compulsory ND I &amp; ND II Clearance: {eligibility.passedCourseCount}/{eligibility.requiredCourseCount}
                </div>
                <div className="text-[11px] text-slate-600 dark:text-slate-400">
                  Stage: <strong>{eligibility.currentStage}</strong>
                  {eligibility.graduationClass ? ` · Class: ${eligibility.graduationClass}` : ''}
                </div>
              </div>
            )}
          </div>

          {/* Explicit Level, Session & Semester Selector */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold text-slate-700 dark:text-slate-200">Semester View:</span>
              {(['ALL', 'First Semester', 'Second Semester'] as const).map((semOpt) => (
                <button
                  key={semOpt}
                  type="button"
                  onClick={() => setResultSemesterFilter(semOpt)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                    resultSemesterFilter === semOpt
                      ? 'bg-emerald-800 text-white shadow-xs'
                      : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {semOpt === 'ALL' ? 'All Semesters (1st & 2nd)' : semOpt}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-2">
                <label className="text-xs font-bold text-slate-700 dark:text-slate-200">Academic Level:</label>
                <select
                  value={resultLevelFilter}
                  onChange={(e) => setResultLevelFilter(e.target.value)}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold"
                >
                  <option value="">All Levels</option>
                  {resultLevels.map((lvl) => (
                    <option key={lvl} value={lvl}>{lvl}</option>
                  ))}
                </select>
              </div>
              <div className="flex items-center gap-2">
                <label className="text-xs font-bold text-slate-700 dark:text-slate-200">Session:</label>
                <select
                  value={resultSessionFilter}
                  onChange={(e) => setResultSessionFilter(e.target.value)}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold"
                >
                  <option value="">All Sessions</option>
                  {resultSessions.map((sess) => (
                    <option key={sess} value={sess}>{sess}</option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          <WildcardFilterBar
            query={resultWildcard}
            onQueryChange={setResultWildcard}
            placeholder="Wildcard filter results (e.g. AGT*, *Agronomy*, 2025/*)..."
            totalCount={results.length}
            filteredCount={filteredResults.length}
            facets={[
              {
                key: 'grade',
                label: 'Grade',
                value: resultGradeFilter,
                onChange: setResultGradeFilter,
                options: ['A', 'B', 'C', 'D', 'E', 'F'].map((g) => ({ value: g, label: `Grade ${g}` })),
              },
            ]}
          />

          {semesterGroups.length > 0 ? (
            <div className="space-y-6">
              {semesterGroups.map((group) => (
                <section key={group.key} className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
                  <div className="flex flex-wrap justify-between items-center gap-3 bg-slate-50 dark:bg-slate-800 p-4">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 text-[11px] font-black uppercase">
                          {group.level}
                        </span>
                        <h3 className="font-bold text-sm text-slate-900 dark:text-white">
                          {group.level} — {group.semester}
                        </h3>
                      </div>
                      <p className="text-xs text-slate-500 mt-0.5">{group.session} Session</p>
                    </div>
                    <div className="flex items-center gap-4">
                      <div className="text-right">
                        <p className="text-[10px] uppercase text-slate-500">{group.level} {group.semester} GPA</p>
                        <p className="font-black text-lg text-emerald-800 dark:text-emerald-400">
                          {group.gpa !== null ? group.gpa.toFixed(2) : 'Unavailable'} / 5.00
                        </p>
                        <p className="text-[10px] text-slate-500">
                          {group.creditsUsed !== null ? `${group.creditsUsed} credit units` : 'Pending publication'}
                        </p>
                      </div>
                      {group.published.length > 0 && (
                        <button
                          onClick={() =>
                            onOpenPrintModal('RESULT_SLIP', {
                              student: { ...student, photoUrl: resolvedPhoto },
                              semesterGpa: group.gpa,
                              level: group.level,
                              semester: group.semester,
                              session: group.session,
                              resultsList: group.published.map((r) => {
                                const crs = eligibleCourses.find((c) => c.id === r.courseId);
                                return {
                                  ...r,
                                  courseCode: r.courseCode || crs?.code || r.courseId,
                                  courseTitle: r.courseTitle || crs?.title || 'Course',
                                };
                              }),
                            })
                          }
                          className="px-3 py-2 bg-emerald-800 hover:bg-emerald-900 text-white text-xs font-semibold rounded-lg cursor-pointer"
                        >
                          <Printer className="w-4 h-4 inline mr-1" />
                          Print {group.level} {group.semester} Slip
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-800 text-white uppercase text-[11px]">
                        <tr>
                          <th className="p-3">Course Code</th>
                          <th className="p-3">Course Title</th>
                          <th className="p-3 text-center">Units</th>
                          <th className="p-3">Course Movement (Lecturer → HOD → Exam Officer)</th>
                          <th className="p-3 text-center">Total Score</th>
                          <th className="p-3 text-center">Grade</th>
                          <th className="p-3 text-center">Grade Point</th>
                          <th className="p-3 text-center">Remark</th>
                          <th className="p-3 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
                        {group.displayed.map((r) => {
                          const crs = eligibleCourses.find((c) => c.id === r.courseId);
                          const stepSubmitted = Boolean(
                            r.submittedBy || ['SUBMITTED', 'HOD_APPROVED', 'PUBLISHED', 'REJECTED', 'RETURNED_FOR_CORRECTION'].includes(r.status)
                          );
                          const stepHod = Boolean(
                            r.hodApprovedBy || ['HOD_APPROVED', 'PUBLISHED'].includes(r.status)
                          );
                          const stepPublished = r.status === 'PUBLISHED' && r.totalScore !== null && r.totalScore !== undefined;
                          const isRejectedOrReturned = r.status === 'REJECTED' || r.status === 'RETURNED_FOR_CORRECTION';
                          const semLabel = resolveResultSemester(r);
                          const activeComplaint = complaints.find(
                            (c) =>
                              c.courseId === r.courseId &&
                              c.session === r.session &&
                              c.semester === semLabel &&
                              (c.status === 'SUBMITTED' || c.status === 'UNDER_REVIEW')
                          );
                          const remark = stepPublished
                            ? r.remark || (r.grade && r.grade !== 'F' && Number(r.totalScore || 0) >= 40 ? 'Pass' : 'Fail')
                            : '-';
                          return (
                            <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/60">
                              <td className="p-3 font-mono font-bold text-emerald-900 dark:text-emerald-400">
                                {r.courseCode || crs?.code || r.courseId}
                              </td>
                              <td className="p-3 text-slate-800 dark:text-slate-100 font-medium">
                                {r.courseTitle || crs?.title || 'Academic Course'}
                              </td>
                              <td className="p-3 text-center font-semibold">
                                {r.creditUnits ?? crs?.creditUnits ?? 3}
                              </td>
                              <td className="p-3">
                                <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold">
                                  <span
                                    className={`px-2 py-0.5 rounded ${
                                      stepSubmitted ? 'bg-blue-100 text-blue-800' : 'bg-slate-100 text-slate-400'
                                    }`}
                                  >
                                    1. Lecturer{r.submittedBy ? ` (${r.submittedBy})` : ''}
                                  </span>
                                  <span className="text-slate-400">→</span>
                                  <span
                                    className={`px-2 py-0.5 rounded ${
                                      r.status === 'REJECTED' && !r.hodApprovedBy
                                        ? 'bg-red-100 text-red-800'
                                        : stepHod
                                        ? 'bg-amber-100 text-amber-800'
                                        : 'bg-slate-100 text-slate-400'
                                    }`}
                                  >
                                    2. HOD{r.hodApprovedBy ? ` (${r.hodApprovedBy})` : ''}
                                  </span>
                                  <span className="text-slate-400">→</span>
                                  <span
                                    className={`px-2 py-0.5 rounded ${
                                      stepPublished
                                        ? 'bg-emerald-100 text-emerald-800'
                                        : isRejectedOrReturned
                                        ? 'bg-red-100 text-red-800'
                                        : 'bg-slate-100 text-slate-400'
                                    }`}
                                  >
                                    {stepPublished
                                      ? `3. Published${r.approvedBy ? ` (${r.approvedBy})` : ''}`
                                      : r.status === 'RETURNED_FOR_CORRECTION'
                                      ? '3. Returned for Correction'
                                      : r.status === 'REJECTED'
                                      ? '3. Rejected'
                                      : '3. Published'}
                                  </span>
                                </div>
                                {r.status !== 'PUBLISHED' && (
                                  <p className={`mt-1 text-[10px] ${isRejectedOrReturned ? 'text-red-700 font-semibold' : 'text-slate-500'}`}>
                                    {r.status === 'HOD_APPROVED'
                                      ? 'Approved by HOD — awaiting Exam Officer review & publication'
                                      : r.status === 'RETURNED_FOR_CORRECTION'
                                      ? `Returned to lecturer for correction${r.returnedComment ? `: ${r.returnedComment}` : ''}`
                                      : r.status === 'REJECTED'
                                      ? `Result withheld / rejected${r.rejectionComment ? `: ${r.rejectionComment}` : ''}`
                                      : 'Submitted by Lecturer — awaiting HOD approval'}
                                  </p>
                                )}
                              </td>
                              <td className="p-3 text-center font-bold">{stepPublished && r.totalScore !== null ? r.totalScore : '-'}</td>
                              <td className="p-3 text-center font-black text-emerald-800 dark:text-emerald-400">
                                {stepPublished && r.grade ? r.grade : '-'}
                              </td>
                              <td className="p-3 text-center font-bold">
                                {stepPublished && r.gradePoint !== null && r.gradePoint !== undefined
                                  ? Number(r.gradePoint).toFixed(2)
                                  : '-'}
                              </td>
                              <td className="p-3 text-center font-bold">
                                {remark === 'Pass' ? (
                                  <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px]">Pass</span>
                                ) : remark === 'Fail' ? (
                                  <span className="px-2 py-0.5 rounded-full bg-red-100 text-red-800 text-[10px]">Fail</span>
                                ) : (
                                  '-'
                                )}
                              </td>
                              <td className="p-3 text-right whitespace-nowrap">
                                {activeComplaint ? (
                                  <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-100 text-amber-900 text-[10px] font-bold">
                                    <Clock className="w-3 h-3" /> {activeComplaint.status}
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => handleOpenComplaintModal(r, crs)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-[11px] font-bold cursor-pointer"
                                  >
                                    <MessageSquareWarning className="w-3 h-3" /> Complain / Review
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>
              ))}
            </div>
          ) : (
            <div className="text-center py-12 text-slate-500 dark:text-slate-400 text-xs space-y-2">
              <p>No examination results found for the selected session / semester filter.</p>
              <p className="text-slate-400">Results appear as soon as your Lecturer enters scores and progress through HOD approval to Exam Officer publication.</p>
            </div>
          )}

          {/* My Result Complaints Tracker */}
          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                  <MessageSquareWarning className="w-4 h-4 text-amber-600" /> My Result Complaints ({complaints.length})
                </h3>
                <p className="text-xs text-slate-500">
                  Track status updates and resolution notes from your Course Lecturer, HoD, or Examination Officer.
                </p>
              </div>
            </div>
            {complaints.length === 0 ? (
              <p className="text-xs text-slate-500 bg-slate-50 dark:bg-slate-800/40 p-4 rounded-xl border border-slate-200 dark:border-slate-800">
                No result complaints submitted. Use the &ldquo;Complain / Review&rdquo; button on any course row above to request a result review.
              </p>
            ) : (
              <div className="space-y-2">
                {complaints.map((cmp) => (
                  <div
                    key={cmp.id}
                    className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40 flex flex-wrap items-start justify-between gap-3 text-xs"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-bold text-emerald-900 dark:text-emerald-400">{cmp.courseCode}</span>
                        <span className="font-bold text-slate-900 dark:text-white">{cmp.courseTitle}</span>
                        <span className="px-2 py-0.5 rounded bg-slate-200 dark:bg-slate-700 text-[10px] font-bold">
                          {cmp.complaintType}
                        </span>
                      </div>
                      <p className="text-slate-600 dark:text-slate-300">{cmp.details}</p>
                      <p className="text-[11px] text-slate-500">
                        {cmp.session} · {cmp.semester} · Submitted {new Date(cmp.createdAt).toLocaleDateString('en-GB')}
                      </p>
                      {cmp.resolutionNotes && (
                        <p className="text-[11px] text-emerald-800 dark:text-emerald-300 font-semibold mt-1">
                          Resolution ({cmp.resolvedBy || 'Staff'}): {cmp.resolutionNotes}
                        </p>
                      )}
                    </div>
                    <span
                      className={`px-2.5 py-1 rounded-full text-[10px] font-bold shrink-0 ${
                        cmp.status === 'RESOLVED'
                          ? 'bg-emerald-100 text-emerald-800'
                          : cmp.status === 'REJECTED'
                          ? 'bg-red-100 text-red-800'
                          : cmp.status === 'UNDER_REVIEW'
                          ? 'bg-amber-100 text-amber-900'
                          : 'bg-blue-100 text-blue-800'
                      }`}
                    >
                      {cmp.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Result Complaint Modal */}
          {complaintModalResult && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4" role="dialog" aria-modal="true">
              <form
                onSubmit={handleSubmitComplaint}
                className="bg-white dark:bg-slate-900 rounded-2xl max-w-lg w-full p-6 space-y-4 border border-slate-200 dark:border-slate-800 shadow-2xl text-xs"
              >
                <div className="flex items-start justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
                  <div>
                    <h3 className="text-base font-black text-slate-900 dark:text-white">
                      Result Complaint / Review Request
                    </h3>
                    <p className="text-xs text-slate-500">
                      <span className="font-mono font-bold text-emerald-800">{complaintModalResult.courseCode}</span> — {complaintModalResult.courseTitle} ({complaintModalResult.session}, {complaintModalResult.semester})
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setComplaintModalResult(null)}
                    className="text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Complaint Type *</label>
                  <select
                    value={complaintType}
                    onChange={(e) => setComplaintType(e.target.value as any)}
                    className="w-full p-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  >
                    <option value="Missing Result">Missing Result</option>
                    <option value="Wrong Grade">Wrong Grade</option>
                    <option value="Wrong Score">Wrong Score</option>
                    <option value="Course Not Registered But Result Shown">Course Not Registered But Result Shown</option>
                    <option value="Other">Other</option>
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Details / Description *</label>
                  <textarea
                    required
                    rows={4}
                    value={complaintDetails}
                    onChange={(e) => setComplaintDetails(e.target.value)}
                    placeholder="Provide clear details to assist your Lecturer, HoD, and Examination Officer..."
                    className="w-full p-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  />
                </div>

                <div>
                  <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">Supporting Document (Optional PDF/JPG/PNG)</label>
                  <input
                    type="file"
                    accept=".pdf,.jpg,.jpeg,.png"
                    onChange={(e) => void handleComplaintDocUpload(e.target.files?.[0])}
                    className="text-xs"
                  />
                  {complaintDoc && (
                    <p className="text-[11px] text-emerald-700 font-semibold mt-1">
                      Attached: {complaintDoc.fileName}
                    </p>
                  )}
                </div>

                <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={() => setComplaintModalResult(null)}
                    className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 font-bold cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={complaintSubmitting}
                    className="px-4 py-2 rounded-lg bg-emerald-800 hover:bg-emerald-900 text-white font-bold cursor-pointer disabled:opacity-50"
                  >
                    {complaintSubmitting ? 'Submitting...' : 'Submit Complaint'}
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      )}

      {/* Section 3: Payment-Gated Transcripts & Final Certificates + Post-Admission Uploads */}
      {activeSection === 'documents' && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 shadow-xs space-y-5">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Official Admission Letter, Transcripts, Statements of Result &amp; Final Certificates
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Your admission letter is available without a fee after admission is accepted. Transcripts and Statements of Result require their respective processing fee settlement. Final Certificates require both Admission Acceptance Fee clearance and certificate processing payment.
            </p>
          </div>

          <div className="p-5 rounded-2xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50/40 dark:bg-emerald-950/20 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-black text-emerald-950 dark:text-emerald-200">
                  POST-ADMISSION CLEARANCE
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                  Complete your post-admission clearance to obtain your official Student Eligibility Form. Clearance requires settlement of the Admission Acceptance Fee and successful backend verification of payment.
                </p>
              </div>
              <span
                className={`px-3 py-1 rounded-full text-[11px] font-black ${
                  clearanceEligibility?.eligible
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-amber-100 text-amber-900'
                }`}
              >
                {clearanceEligibility?.clearanceStatus || 'NOT_STARTED'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <span className="block text-slate-500">Student</span>
                <strong className="text-slate-900 dark:text-white">{student?.fullName || user?.fullName || 'Student'}</strong>
              </div>
              <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <span className="block text-slate-500">Matriculation Number</span>
                <strong className="text-slate-900 dark:text-white">{student?.matricNumber || 'Not Available'}</strong>
              </div>
              <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <span className="block text-slate-500">Programme / Level</span>
                <strong className="text-slate-900 dark:text-white">{student?.programmeName || 'Programme'} {'\u2022'} {student?.level || 'Level'}</strong>
              </div>
              <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <span className="block text-slate-500">Admission Status</span>
                <strong className="text-slate-900 dark:text-white">{clearanceEligibility?.application?.status || 'Not Accepted'}</strong>
              </div>
              <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <span className="block text-slate-500">Acceptance Fee</span>
                <strong className="text-slate-900 dark:text-white">
                  {clearanceEligibility?.acceptanceFee?.amount
                    ? `₦${Number(clearanceEligibility.acceptanceFee.amount).toLocaleString('en-NG')}`
                    : 'Configuration Required'}
                </strong>
              </div>
              <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <span className="block text-slate-500">Payment / Clearance</span>
                <strong className="text-slate-900 dark:text-white">
                  {clearanceEligibility?.paymentStatus || 'PAYMENT_REQUIRED'} {'\u2022'} {clearanceEligibility?.clearanceStatus || 'NOT_STARTED'}
                </strong>
              </div>
            </div>

            {clearanceEligibility?.status === 'CONFIGURATION_ERROR' ||
            clearanceEligibility?.status === 'INCOMPLETE_STUDENT' ? (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800">
                {clearanceEligibility.message}
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {!clearanceEligibility || clearanceEligibility.status === 'NOT_ACCEPTED' ? (
                  <button
                    type="button"
                    onClick={() => void handleStartClearance()}
                    disabled={loading}
                    className="px-4 py-2.5 bg-emerald-800 hover:bg-emerald-900 text-white font-bold text-xs rounded-xl flex items-center gap-2 disabled:opacity-50"
                  >
                    <ShieldCheck className="w-4 h-4" /> Start Post-Admission Clearance
                  </button>
                ) : clearanceEligibility.eligible ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleOpenClearanceForm()}
                      disabled={loading}
                      className="px-4 py-2.5 bg-emerald-800 hover:bg-emerald-900 text-white font-bold text-xs rounded-xl flex items-center gap-2 disabled:opacity-50"
                    >
                      <FileText className="w-4 h-4" /> Open Eligibility Form
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDownloadClearanceForm()}
                      disabled={loading}
                      className="px-4 py-2.5 bg-slate-800 hover:bg-slate-900 text-white font-bold text-xs rounded-xl flex items-center gap-2 disabled:opacity-50"
                    >
                      <Download className="w-4 h-4" /> Download PDF
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handlePayClearanceAcceptance()}
                    disabled={loading || !clearanceEligibility.acceptanceFee?.amount}
                    className="px-4 py-2.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs rounded-xl flex items-center gap-2 disabled:opacity-50"
                  >
                    <CreditCard className="w-4 h-4" /> Pay Acceptance Fee &amp; Continue
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40 space-y-3">
            <div>
              <h3 className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-200">
                Registry Supporting Documents Checklist
              </h3>
              <p className="text-[11px] text-slate-500">
                Upload post-admission credentials for separate Registry review. Document upload completion does not replace acceptance-fee payment verification.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={postDocLabel}
                onChange={(e) => setPostDocLabel(e.target.value)}
                placeholder="Document title (e.g. JAMB Admission Letter)"
                className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs min-w-[240px]"
              />
              <label className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-800 hover:bg-emerald-900 text-white text-xs font-bold cursor-pointer">
                <Upload className="w-3.5 h-3.5" /> {postDocUploading ? 'Uploading...' : 'Upload Document'}
                <input
                  type="file"
                  accept=".pdf,.jpg,.jpeg,.png"
                  disabled={postDocUploading}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    void handlePostAdmissionDocUpload(f);
                  }}
                  className="hidden"
                />
              </label>
            </div>
            {postAdmissionDocs.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                {postAdmissionDocs.map((d: any) => (
                  <div key={d.id} className="p-2.5 rounded-lg border border-emerald-200 bg-white dark:bg-slate-900 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <div className="font-bold truncate">{d.label}</div>
                      <div className="text-[11px] text-slate-500 truncate">{d.fileName}</div>
                    </div>
                    <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold shrink-0">
                      Uploaded
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {issuedDocs.length === 0 ? (
            <div className="p-8 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 text-center space-y-2 text-xs text-slate-500 dark:text-slate-400">
              <FileText className="w-8 h-8 text-slate-400 mx-auto" />
              <div className="font-bold text-slate-700 dark:text-slate-200">No Official Documents Available Yet</div>
              <p>
                Your admission letter will appear here after your admission is accepted. Transcripts, Statements of Result and final certificates will appear when issued by the{' '}
                <strong>Office of the Registrar</strong>.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {issuedDocs.map((doc) => {
                const isAdmissionLetter = String(doc.type) === 'ADMISSION_LETTER';
                const cgpaValue = Number(doc.cgpa);
                const feeValue = Number(doc.feeAmount);
                const hasValidCgpa = Number.isFinite(cgpaValue);
                const hasValidFee = Number.isFinite(feeValue);
                const isDocFeePaid = isAdmissionLetter || doc.paymentStatus === 'PAID' || String(doc.paymentStatus) === 'UNLOCKED';
                const needsAcceptanceForDoc = doc.type === 'FINAL_CERTIFICATE' && !acceptanceFeePaid;
                const isUnlocked = isAdmissionLetter || (isDocFeePaid && !needsAcceptanceForDoc);
                return (
                  <div
                    key={doc.id}
                    className={`p-5 rounded-2xl border space-y-4 flex flex-col justify-between ${
                      isUnlocked
                        ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50/30 dark:bg-emerald-950/20'
                        : 'border-amber-300 dark:border-amber-800 bg-amber-50/40 dark:bg-amber-950/20'
                    }`}
                  >
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="font-mono text-xs font-bold text-emerald-900 dark:text-emerald-400">
                          {isAdmissionLetter ? (
                            <>
                              <span className="block text-[10px] font-semibold text-slate-500 dark:text-slate-400">Application Reference</span>
                              <span className="block">{doc.documentNumber || 'N/A'}</span>
                              <span className="block mt-1 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                                Matriculation Number: {student?.matricNumber || doc.matricNumber || 'Not assigned'}
                              </span>
                            </>
                          ) : doc.documentNumber}
                        </div>
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 text-[11px] font-bold rounded-full ${
                            isUnlocked
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-300'
                              : 'bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-300'
                          }`}
                        >
                          {isUnlocked ? <Unlock className="w-3 h-3" /> : <Lock className="w-3 h-3" />}
                          {isAdmissionLetter
                            ? 'AVAILABLE \u2022 NO FEE'
                            : needsAcceptanceForDoc
                            ? 'ACCEPTANCE REQUIRED'
                            : isDocFeePaid
                            ? 'PAID \u2022 UNLOCKED'
                            : 'PAYMENT REQUIRED'}
                        </span>
                      </div>

                      <h3 className="font-black text-base text-slate-900 dark:text-white">{doc.title}</h3>
                      <p className="text-xs text-slate-600 dark:text-slate-300">
                        Programme: <strong>{doc.programmeName}</strong>
                        {!isAdmissionLetter && (
                          <> {'\u2022'} Classification: <strong>{doc.classification || 'Not specified'}</strong></>
                        )}
                      </p>
                      {!isAdmissionLetter && (hasValidCgpa || hasValidFee) && (
                        <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                          {hasValidCgpa && (
                            <>
                              CGPA: <strong>{cgpaValue.toFixed(2)}</strong>
                            </>
                          )}
                          {hasValidCgpa && hasValidFee && ' \u2022 '}
                          {hasValidFee && (
                            <>
                              Fee: <strong>₦{feeValue.toLocaleString('en-NG')}</strong>
                            </>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
                      {isUnlocked ? (
                        <button
                          onClick={async () => {
                            if (isAdmissionLetter) {
                              let latestAdmission = doc;
                              try {
                                const latestDocs = await api.getMyDocuments();
                                if (latestDocs.success && Array.isArray(latestDocs.documents)) {
                                  latestAdmission = latestDocs.documents.find(
                                    (item: any) => String(item.type) === 'ADMISSION_LETTER'
                                  ) || doc;
                                }
                              } catch (error) {
                                console.error('Unable to refresh admission letter:', error);
                              }
                              onOpenPrintModal('ADMISSION_LETTER', {
                                ...latestAdmission,
                                photoUrl: latestAdmission.photoUrl || doc.photoUrl || resolvedPhoto,
                                student,
                              });
                              return;
                            }
                            onOpenPrintModal(doc.type, {
                              ...doc,
                              photoUrl: doc.photoUrl || resolvedPhoto,
                              student,
                            });
                          }}
                          className="w-full py-2.5 bg-emerald-800 hover:bg-emerald-900 text-white font-bold text-xs rounded-xl flex items-center justify-center gap-2 cursor-pointer shadow-xs"
                        >
                          <Download className="w-4 h-4" /> View, Print &amp; Download {
                            String(doc.type) === 'ADMISSION_LETTER'
                              ? 'Admission Letter'
                              : doc.type === 'TRANSCRIPT'
                                ? 'Transcript'
                                : doc.type === 'STATEMENT_OF_RESULT'
                                  ? 'Statement of Result'
                                  : 'Certificate'
                          }
                        </button>
                      ) : needsAcceptanceForDoc ? (
                        <>
                          <button
                            type="button"
                            onClick={() => void handlePayAcceptanceFee(false)}
                            disabled={loading || acceptanceFeeAmount <= 0}
                            className="w-full py-2.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs rounded-xl flex items-center justify-center gap-2 cursor-pointer shadow-xs disabled:opacity-50"
                          >
                            <CreditCard className="w-4 h-4" /> {acceptanceFeeAmount > 0 ? `Pay Acceptance Fee (₦${acceptanceFeeAmount.toLocaleString('en-NG')}) to Unlock` : 'Acceptance Fee Not Configured'}
                          </button>
                          {!isDocFeePaid && (
                            <p className="text-[11px] text-amber-800 dark:text-amber-300 text-center">
                              After Acceptance Fee clearance, settle the ₦{Number(doc.feeAmount).toLocaleString('en-NG')} certificate fee to print.
                            </p>
                          )}
                        </>
                      ) : (
                        <button
                          onClick={() => handlePayInvoice(doc.invoiceId, false)}
                          disabled={loading}
                          className="w-full py-2.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs rounded-xl flex items-center justify-center gap-2 cursor-pointer shadow-xs"
                        >
                          <CreditCard className="w-4 h-4" /> Pay ₦{Number(doc.feeAmount).toLocaleString('en-NG')} to Unlock Document
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Section 4: Itemized & Consolidated Bursary Fee Management */}
      {activeSection === 'finance' && (
        <div className="space-y-6">
          {/* Header & Dynamic Summary Metrics */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 shadow-xs space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  Student Fee Invoices &amp; Bursary Clearance
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Pay individual fee items through Paystack. Your balance updates after the provider confirms each payment.
                </p>
              </div>
              <div className="flex items-center gap-2 text-xs font-bold text-emerald-800 dark:text-emerald-300">
                <CreditCard className="w-4 h-4" />
                Secure payment processing
                <span className="text-[10px] font-medium text-slate-500">Only backend-verified payments update your ledger.</span>
              </div>
            </div>

            {feeSummary && (
              <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 text-xs tabular-nums">
                <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                  <div className="text-[11px] font-bold uppercase text-slate-500">Total Applicable</div>
                  <div className="text-lg font-black text-slate-900 dark:text-white mt-1">
                    ₦{feeSummary.totalApplicableAll.toLocaleString('en-NG')}
                  </div>
                </div>
                <div className="p-4 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800">
                  <div className="text-[11px] font-bold uppercase text-emerald-700 dark:text-emerald-400">Verified Paid</div>
                  <div className="text-lg font-black text-emerald-800 dark:text-emerald-300 mt-1">
                    ₦{feeSummary.totalPaidAll.toLocaleString('en-NG')}
                  </div>
                </div>
                <div className="p-4 rounded-xl bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800">
                  <div className="text-[11px] font-bold uppercase text-sky-700 dark:text-sky-400">Approved Waivers</div>
                  <div className="text-lg font-black text-sky-800 dark:text-sky-300 mt-1">
                    ₦{feeSummary.totalWaivedAll.toLocaleString('en-NG')}
                  </div>
                </div>
                <div className="p-4 rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800">
                  <div className="text-[11px] font-bold uppercase text-amber-800 dark:text-amber-300">Total Outstanding</div>
                  <div className="text-lg font-black text-amber-900 dark:text-amber-200 mt-1">
                    ₦{feeSummary.totalOutstandingAll.toLocaleString('en-NG')}
                  </div>
                </div>
                <div className={`p-4 rounded-xl border ${
                  feeSummary.idCardEligible
                    ? 'bg-emerald-100/80 border-emerald-300 text-emerald-900'
                    : 'bg-red-50 border-red-200 text-red-900'
                }`}>
                  <div className="text-[11px] font-bold uppercase tracking-wide">ID Card Clearance</div>
                  <div className="mt-2 space-y-3">
                    <div className="flex items-center gap-2 text-sm font-black">
                      {feeSummary.idCardEligible ? (
                        <>
                          <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                          <span>Cleared</span>
                        </>
                      ) : (
                        <>
                          <Lock className="w-4 h-4 text-red-700 shrink-0" />
                          <span>Clearance Pending</span>
                        </>
                      )}
                    </div>
                    {!feeSummary.idCardEligible && (
                      <div className="space-y-2 border-t border-current/10 pt-2">
                        <div className="flex flex-col gap-0.5">
                          <span className="text-[10px] font-semibold uppercase tracking-wide opacity-75">ID Card Fee Balance</span>
                          <span className="text-sm font-black">{'\u20A6'}{Number(feeSummary.items.find((item) => item.feeCode === 'STUDENT_ID_CARD')?.balanceRemaining ?? 0).toLocaleString('en-NG')}</span>
                        </div>
                        <div className="flex flex-col gap-0.5">
                          <span className="text-[10px] font-semibold uppercase tracking-wide opacity-75">Total Compulsory Fees Outstanding</span>
                          <span className="text-sm font-black">{'\u20A6'}{feeSummary.totalOutstandingCompulsory.toLocaleString('en-NG')}</span>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Part 4: Consolidated Payment Card (PAY ALL OUTSTANDING FEES) */}
            {feeSummary && (
              <div className={`rounded-2xl border-2 p-5 flex flex-wrap items-center justify-between gap-4 ${
                feeSummary.totalOutstandingAll > 0
                  ? 'border-emerald-700 bg-emerald-50/60 dark:bg-emerald-950/30'
                  : 'border-emerald-300 bg-emerald-50/40 dark:bg-emerald-950/20'
              }`}>
                <div className="space-y-1">
                  <span className="text-[11px] font-black uppercase tracking-wider text-emerald-800 dark:text-emerald-300">
                    Consolidated Bursary Settlement
                  </span>
                  <h3 className="text-base font-black text-slate-900 dark:text-white">
                    {feeSummary.totalOutstandingAll > 0
                      ? `Remaining Consolidated Balance: ₦${feeSummary.totalOutstandingAll.toLocaleString('en-NG')}`
                      : 'All Applicable Fees Cleared (₦0 Remaining)'}
                  </h3>
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    {feeSummary.totalOutstandingAll > 0
                      ? `Settle ${feeSummary.outstandingItems.length} outstanding fee item(s) individually through Paystack. Formula: Applicable (₦${feeSummary.totalApplicableAll.toLocaleString('en-NG')}) − Waivers (₦${feeSummary.totalWaivedAll.toLocaleString('en-NG')}).`
                      : 'Your compulsory and itemized fees are completely settled. Student ID Card and cleared receipts are active.'}
                  </p>
                </div>
                {feeSummary.totalOutstandingAll > 0 ? (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => setStatusMessage('Consolidated Paystack checkout is not enabled yet. Please pay outstanding items individually.')}
                    className="px-5 py-3 rounded-xl bg-emerald-800 hover:bg-emerald-900 text-white font-black text-xs flex items-center gap-2 cursor-pointer shadow-md disabled:opacity-50"
                  >
                    <CreditCard className="w-4 h-4" /> CONSOLIDATED CHECKOUT NOT YET AVAILABLE
                  </button>
                ) : (
                  <span className="px-4 py-2 rounded-xl bg-emerald-100 text-emerald-800 font-bold text-xs inline-flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4" /> FULLY SETTLED
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Part 1: Individual Fee Breakdown */}
          {feeSummary && (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 shadow-xs space-y-4">
              <div>
                <h3 className="text-sm font-black text-slate-900 dark:text-white">
                  1. Individual Fee Breakdown ({feeSummary.items.length} Items)
                </h3>
                <p className="text-xs text-slate-500">
                  Every applicable tuition, acceptance, registration, laboratory, and issued document fee item for your programme and level.
                </p>
              </div>
              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 uppercase font-bold text-[11px]">
                    <tr>
                      <th className="p-3">Fee Item</th>
                      <th className="p-3">Category</th>
                      <th className="p-3 text-right">Amount</th>
                      <th className="p-3 text-right">Paid</th>
                      <th className="p-3 text-right">Waived</th>
                      <th className="p-3 text-right">Balance</th>
                      <th className="p-3">Status</th>
                      <th className="p-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
                    {feeSummary.items.map((item) => (
                      <tr key={item.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="p-3">
                          <div className="font-bold text-slate-900 dark:text-white">{item.title}</div>
                          <div className="text-[11px] text-slate-500">
                            {item.session} {'\u00B7'} {item.level} {'\u00B7'}{' '}
                            <span className={item.isCompulsory ? 'text-red-700 font-semibold' : 'text-slate-500'}>
                              {item.isCompulsory ? 'Compulsory' : 'Optional'}
                            </span>
                          </div>
                        </td>
                        <td className="p-3">{item.category}</td>
                        <td className="p-3 text-right font-mono">₦{item.amountDue.toLocaleString('en-NG')}</td>
                        <td className="p-3 text-right font-mono text-emerald-700">₦{item.amountPaid.toLocaleString('en-NG')}</td>
                        <td className="p-3 text-right font-mono text-sky-700">₦{item.amountWaived.toLocaleString('en-NG')}</td>
                        <td className="p-3 text-right font-mono font-bold text-slate-900 dark:text-white">
                          ₦{item.balanceRemaining.toLocaleString('en-NG')}
                        </td>
                        <td className="p-3">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              item.status === 'PAID'
                                ? 'bg-emerald-100 text-emerald-800'
                                : item.status === 'WAIVED'
                                ? 'bg-sky-100 text-sky-800'
                                : item.status === 'PARTIAL'
                                ? 'bg-amber-100 text-amber-900'
                                : 'bg-red-100 text-red-800'
                            }`}
                          >
                            {item.status}
                          </span>
                        </td>
                        <td className="p-3 text-right whitespace-nowrap">
                          {item.balanceRemaining > 0 ? (
                            <button
                              type="button"
                              disabled={loading}
                              onClick={() => void handlePayIndividualFee(item, true)}
                              className="px-3 py-1.5 rounded-lg bg-emerald-800 hover:bg-emerald-900 text-white font-bold text-[11px] cursor-pointer disabled:opacity-50"
                            >
                              {payingTarget === item.id ? 'Processing...' : `Pay ₦${item.balanceRemaining.toLocaleString('en-NG')}`}
                            </button>
                          ) : (
                            <span className="text-[11px] font-bold text-emerald-700">Cleared</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Parts 2 & 3: Paid Fees & Outstanding Fees */}
          {feeSummary && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Part 2: Paid Fees */}
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 shadow-xs space-y-3">
                <h3 className="text-sm font-black text-emerald-800 dark:text-emerald-400">
                  2. Paid &amp; Waived Fees ({feeSummary.paidItems.length})
                </h3>
                {feeSummary.paidItems.length === 0 ? (
                  <p className="text-xs text-slate-500">No individual fee items have been fully settled yet.</p>
                ) : (
                  <div className="space-y-2">
                    {feeSummary.paidItems.map((item) => (
                      <div key={item.id} className="p-3 rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/40 dark:bg-emerald-950/20 flex items-center justify-between gap-2 text-xs">
                        <div>
                          <div className="font-bold text-slate-900 dark:text-white">{item.title}</div>
                          <div className="text-[11px] text-slate-500">{item.category} {'\u00B7'} {item.session}</div>
                        </div>
                        <div className="text-right tabular-nums">
                          <div className="font-black text-emerald-800 dark:text-emerald-300">
                            ₦{(item.amountPaid + item.amountWaived).toLocaleString('en-NG')}
                          </div>
                          <span className="text-[10px] font-bold uppercase text-emerald-700">{item.status}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Part 3: Outstanding Fees */}
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 shadow-xs space-y-3">
                <h3 className="text-sm font-black text-amber-800 dark:text-amber-400">
                  3. Outstanding Fees ({feeSummary.outstandingItems.length})
                </h3>
                {feeSummary.outstandingItems.length === 0 ? (
                  <p className="text-xs text-emerald-700 font-semibold">No outstanding fees remaining.</p>
                ) : (
                  <div className="space-y-2">
                    {feeSummary.outstandingItems.map((item) => (
                      <div key={item.id} className="p-3 rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50/40 dark:bg-amber-950/20 flex items-center justify-between gap-2 text-xs">
                        <div>
                          <div className="font-bold text-slate-900 dark:text-white">
                            {item.title}
                            {item.isCompulsory && (
                              <span className="ml-1.5 px-1.5 py-0.5 rounded bg-red-100 text-red-800 text-[10px] font-bold">
                                Compulsory
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Total ₦{item.amountDue.toLocaleString('en-NG')} ·  Paid ₦{item.amountPaid.toLocaleString('en-NG')}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-black text-amber-900 dark:text-amber-300 tabular-nums">
                            ₦{item.balanceRemaining.toLocaleString('en-NG')}
                          </span>
                          <button
                            type="button"
                            disabled={loading}
                            onClick={() => void handlePayIndividualFee(item, true)}
                            className="px-2.5 py-1.5 rounded-lg bg-emerald-800 hover:bg-emerald-900 text-white font-bold text-[11px] cursor-pointer disabled:opacity-50"
                          >
                            Pay Now
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Part 5: Payment History, Receipts & Legacy Invoices */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 shadow-xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                  <Receipt className="w-4 h-4 text-emerald-700" /> 4. Payment History &amp; Official Receipts ({feeSummary?.payments?.length || 0})
                </h3>
                <p className="text-xs text-slate-500">Verified gateway transactions and printable Bursary receipts.</p>
              </div>
            </div>

            {feeSummary && feeSummary.payments.length > 0 ? (
              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 uppercase font-bold text-[11px]">
                    <tr>
                      <th className="p-3">Receipt Ref</th>
                      <th className="p-3">Fee / Description</th>
                      <th className="p-3">Channel</th>
                      <th className="p-3">Date</th>
                      <th className="p-3 text-right">Amount</th>
                      <th className="p-3 text-right">Receipt</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
                    {feeSummary.payments.map((tx) => {
                      const linkedFeeItem = feeSummary.items.find(
                        (item) =>
                          item.lastPaymentRef === tx.reference ||
                          item.id === tx.feeItemId ||
                          item.sourceId === tx.feeItemId
                      );
                      const displayFeeTitle =
                        tx.feeTitle ||
                        linkedFeeItem?.title ||
                        (String(tx.feeItemId || '').startsWith('acceptance-')
                          ? 'Admission Acceptance Fee'
                          : 'Fee Payment');

                      return (
                      <tr key={tx.id}>
                        <td className="p-3 font-mono font-bold text-emerald-900 dark:text-emerald-400">{tx.reference}</td>
                        <td className="p-3 font-semibold">{displayFeeTitle}</td>
                        <td className="p-3">{tx.channel}</td>
                        <td className="p-3 text-slate-500">{new Date(tx.paidAt).toLocaleDateString('en-GB')}</td>
                        <td className="p-3 text-right font-black">₦{Number(tx.amount).toLocaleString('en-NG')}</td>
                        <td className="p-3 text-right">
  <div className="inline-flex flex-wrap justify-end items-center gap-2">
    {String(tx.feeItemId || '').startsWith('acceptance-') &&
      /paystack/i.test(String(tx.channel || '')) &&
      String(tx.status || '').toUpperCase() === 'VERIFIED' &&
      !(tx as any).relationalPaymentId && (
        <button
          type="button"
          disabled={payingTarget === `acceptance-reconcile:${tx.id}`}
          onClick={() => void handleVerifyAcceptanceReconciliation(tx)}
          className="px-3 py-1 rounded-lg border border-blue-300 text-blue-800 dark:text-blue-300 font-bold text-[11px] inline-flex items-center gap-1 hover:bg-blue-50 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <ShieldCheck className="w-3.5 h-3.5" />
          {payingTarget === `acceptance-reconcile:${tx.id}` ? 'Checking...' : 'Verify Paystack'}
        </button>
      )}

    <button
      type="button"
      onClick={() => onOpenPrintModal('PAYMENT_RECEIPT', {
        ...tx,
        feeName: displayFeeTitle,
        student: {
          ...(student || {}),
          fullName: student?.fullName || user?.fullName || undefined,
          matricNumber: student?.matricNumber || undefined,
        },
        receiptDetails: {
          studentName: student?.fullName || user?.fullName || 'Student',
          matricNumber: student?.matricNumber || '',
        },
      })}
      className="px-3 py-1 rounded-lg border border-emerald-300 text-emerald-800 dark:text-emerald-300 font-bold text-[11px] inline-flex items-center gap-1 hover:bg-emerald-50 cursor-pointer"
    >
      <Printer className="w-3.5 h-3.5" /> Receipt
    </button>
  </div>
</td>
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-xs text-slate-500">No verified payments recorded yet.</p>
            )}

            {invoices.length > 0 && (
              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
                <WildcardFilterBar
                  query={invoiceWildcard}
                  onQueryChange={setInvoiceWildcard}
                  placeholder="Filter invoices (*Tuition*, *Transcript*, INV/2025/*)..."
                  totalCount={invoices.length}
                  filteredCount={filteredInvoices.length}
                  facets={[
                    {
                      key: 'status',
                      label: 'Status',
                      value: invoiceStatusFilter,
                      onChange: setInvoiceStatusFilter,
                      options: ['UNPAID', 'PARTIAL', 'PAID'].map((s) => ({ value: s, label: s })),
                    },
                  ]}
                />
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {filteredInvoices.map((inv) => (
                    <div key={inv.id} className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40 flex items-center justify-between gap-3 text-xs">
                      <div>
                        <div className="font-mono font-bold text-slate-500">{inv.invoiceNumber}</div>
                        <div className="font-bold text-slate-900 dark:text-white">{inv.title}</div>
                        <div className="text-slate-500">₦{Number(inv.amount).toLocaleString('en-NG')} ·  {inv.status}</div>
                      </div>
                      {inv.status === 'PAID' ? (
                        <button
                          type="button"
                          onClick={() =>
                            onOpenPrintModal('PAYMENT_RECEIPT', {
                              reference: `EDOCASTI-TX-${inv.id.slice(-6)}`,
                              amount: inv.amount,
                              paidAt: inv.createdAt,
                              channel: 'Remita Verified',
                              providerReference: inv.invoiceNumber,
                              /* PATCH-FEEITEM:legacy-invoice-receipt */
                               feeName: inv.title || 'Invoice Payment',
                               feeCode: inv.invoiceNumber,
                              student,
                            })
                          }
                          className="px-3 py-1.5 rounded-lg border border-emerald-300 text-emerald-800 font-bold cursor-pointer"
                        >
                          Print Receipt
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={loading}
                          onClick={() => void handlePayInvoice(inv.id)}
                          className="px-3 py-1.5 rounded-lg bg-emerald-800 hover:bg-emerald-900 text-white font-bold cursor-pointer"
                        >
                          Pay Invoice
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Consolidated Payment Confirmation Modal */}
          {consolidatedModalOpen && feeSummary && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4" role="dialog" aria-modal="true">
              <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-lg w-full p-6 space-y-4 border border-slate-200 dark:border-slate-800 shadow-2xl">
                <div className="flex items-start justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
                  <div>
                    <h3 className="text-base font-black text-slate-900 dark:text-white">
                      Consolidated Checkout Not Available
                    </h3>
                    <p className="text-xs text-slate-500">
                      Pay outstanding fee items individually through Paystack
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setConsolidatedModalOpen(false)}
                    disabled={loading}
                    className="text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                <div className="max-h-48 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                  {feeSummary.outstandingItems.map((item) => (
                    <div key={item.id} className="p-2.5 flex justify-between items-center">
                      <span>{item.title}</span>
                      <span className="font-mono font-bold">₦{item.balanceRemaining.toLocaleString('en-NG')}</span>
                    </div>
                  ))}
                </div>

                <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 flex items-center justify-between text-sm font-black">
                  <span>Total Amount Due Now:</span>
                  <span className="text-emerald-800 dark:text-emerald-300 font-mono">
                    ₦{feeSummary.totalOutstandingAll.toLocaleString('en-NG')}
                  </span>
                </div>

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => setConsolidatedModalOpen(false)}
                    className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-bold cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void handlePayConsolidated()}
                    className="px-4 py-2 rounded-lg bg-emerald-800 hover:bg-emerald-900 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    {payingTarget === 'CONSOLIDATED'
                      ? 'Settling Balances...'
                      : `Confirm & Pay ₦${feeSummary.totalOutstandingAll.toLocaleString('en-NG')}`}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Section 5: Flippable Student ID Card (Strictly Gated Until Full Compulsory Clearance) */}
      {activeSection === 'idcard' && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 shadow-xs space-y-6">
          <div className="text-center">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">Student Identity Verification Card</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {isIdCardEligible
                ? isPhotoLocked
                  ? 'Click the ID card below to rotate between Front and Back sides. Passport photograph is locked after admission offer.'
                  : 'Click the ID card below to rotate between Front and Back sides. Upload your passport photo above if not yet set.'
                : 'Student ID Card generation and download remain locked until all compulsory institutional fees are cleared.'}
            </p>
          </div>

          {!isIdCardEligible ? (
            <div className="max-w-xl mx-auto rounded-2xl border-2 border-amber-300 dark:border-amber-700 bg-amber-50/70 dark:bg-amber-950/30 p-6 space-y-4">
              <div className="text-center space-y-2">
                <div className="w-12 h-12 rounded-2xl bg-amber-200 dark:bg-amber-900/60 text-amber-900 dark:text-amber-300 mx-auto flex items-center justify-center">
                  <Lock className="w-6 h-6" />
                </div>
                <h3 className="text-sm font-black text-slate-900 dark:text-white">
                  Compulsory Fee Clearance Required for Student ID Card
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  {idCardServerCheck.message ||
                    'Your Student Identity Card cannot be generated or printed while compulsory fees remain unpaid.'}
                </p>
              </div>

              {(feeSummary?.outstandingCompulsoryItems || idCardServerCheck.outstandingCompulsoryItems || []).length > 0 && (
                <div className="bg-white dark:bg-slate-900 rounded-xl border border-amber-200 dark:border-amber-800 divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                  {(feeSummary?.outstandingCompulsoryItems || idCardServerCheck.outstandingCompulsoryItems || []).map((item) => (
                    <div key={item.id} className="p-3 flex items-center justify-between gap-2">
                      <div>
                        <span className="font-bold text-slate-900 dark:text-white">{item.title}</span>
                        <span className="ml-2 text-[10px] text-slate-500">{item.category} {'\u00B7'} {item.session}</span>
                      </div>
                      <span className="font-mono font-bold text-red-700 dark:text-red-400">
                        ₦{item.balanceRemaining.toLocaleString('en-NG')}
                      </span>
                    </div>
                  ))}
                  <div className="p-3 flex items-center justify-between font-black bg-amber-50/50 dark:bg-amber-950/20">
                    <span>Total Outstanding Compulsory Balance:</span>
                    <span className="font-mono text-red-800 dark:text-red-300">
                      ₦{Number(feeSummary?.totalOutstandingCompulsory ?? idCardServerCheck.totalOutstandingCompulsory ?? 0).toLocaleString('en-NG')}
                    </span>
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={() => setActiveSection('finance')}
                className="w-full py-3 bg-emerald-800 hover:bg-emerald-900 text-white font-bold text-xs rounded-xl flex items-center justify-center gap-2 cursor-pointer shadow-sm"
              >
                <CreditCard className="w-4 h-4" /> Proceed to Fee Payment
              </button>
            </div>
          ) : (
            <>
              <StudentIdCard
                student={{ ...(student || {}), fullName: student?.fullName || user?.fullName, photoUrl: resolvedPhoto }}
                settings={liveIdCardSettings}
                registrarDisplayName={idCardSnapshot?.registrarDisplayName || idCardServerCheck.registrarDisplayName}
                rectorDisplayName={idCardSnapshot?.rectorDisplayName || idCardServerCheck.rectorDisplayName}
                interactive={true}
              />

              <div className="flex flex-wrap justify-center gap-3 pt-2">
                {isPhotoLocked ? (
                  <span className="px-4 py-2.5 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-semibold text-xs rounded-xl inline-flex items-center gap-2 border border-slate-200 dark:border-slate-700">
                    <Lock className="w-4 h-4 text-amber-600" /> Passport Photo Locked (Post-Admission)
                  </span>
                ) : (
                  <label className="px-4 py-2.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 font-bold text-xs rounded-xl flex items-center gap-2 cursor-pointer">
                    <Upload className="w-4 h-4" /> Update ID Passport Photo
                    <input type="file" accept="image/*" onChange={handlePhotoUpload} className="hidden" />
                  </label>
                )}
                <button
                  onClick={() =>
                    onOpenPrintModal('STUDENT_ID', {
                      student: {
                        ...(student || {}),
                        photoUrl: resolvedPhoto,
                        idCardEligible: feeSummary?.idCardEligible,
                        totalOutstandingCompulsory: feeSummary?.totalOutstandingCompulsory,
                        outstandingCompulsoryItems: feeSummary?.outstandingCompulsoryItems,
                        registrarDisplayName: idCardServerCheck.registrarDisplayName,
                        rectorDisplayName: idCardServerCheck.rectorDisplayName,
                      },
                    })
                  }
                  className="px-5 py-2.5 bg-emerald-800 hover:bg-emerald-900 text-white font-bold text-xs rounded-xl flex items-center gap-2 cursor-pointer shadow-md"
                >
                  <Printer className="w-4 h-4" /> Print / Download Full ID Card
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* Section 6: Academic Journey Timeline */}
      {activeSection === 'journey' && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 shadow-xs space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">My Academic Journey</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Your progression through ND I, ND II, any extension years, and graduation. Current stage:{' '}
                <strong className="text-emerald-700 dark:text-emerald-400">
                  {eligibility?.currentStage || progressionHistory?.currentStage || student?.level || 'ND I'}
                </strong>
                {(eligibility?.graduationClass || student?.graduationClass) && (
                  <>
                    {' '}{'\u00B7'} Graduation Class:{' '}
                    <strong className="text-amber-700 dark:text-amber-400">
                      {eligibility?.graduationClass || student?.graduationClass}
                    </strong>
                  </>
                )}
              </p>
            </div>
            {eligibility && (
              <div className="text-xs bg-slate-50 dark:bg-slate-800 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700">
                ND I: <strong>{eligibility.nd1PassedCount ?? 0}/{eligibility.nd1TotalCount ?? 0}</strong> {'\u00B7'} ND II:{' '}
                <strong>{eligibility.nd2PassedCount ?? 0}/{eligibility.nd2TotalCount ?? 0}</strong>
              </div>
            )}
          </div>

          {/* Academic Progression Milestone Stepper */}
          {(() => {
            const stage = eligibility?.currentStage || progressionHistory?.currentStage || student?.progressionStage || 'ND_I';
            const isGraduated = stage === 'GRADUATED';
            const gradSession = student?.graduationSession || eligibility?.graduationSession || eligibility?.currentSession;
            const gradDate = student?.graduationDate || eligibility?.graduationDate;
            const gradClass = eligibility?.graduationClass || student?.graduationClass;
            const qual = student?.graduationQualification || eligibility?.graduationQualification || (stage.startsWith('BASIC') ? 'Basic' : stage.startsWith('HND') ? 'HND' : 'ND');
            const steps =
              qual === 'Basic' || stage.startsWith('BASIC')
                ? [
                    { key: 'BASIC_I', label: 'Basic Certificate', reached: true, done: isGraduated },
                    { key: 'GRADUATED', label: 'GRADUATED', reached: isGraduated, done: isGraduated },
                  ]
                : qual === 'HND' || stage.startsWith('HND')
                ? [
                    { key: 'HND_I', label: 'HND I', reached: true, done: stage !== 'HND_I' },
                    { key: 'HND_II', label: 'HND II', reached: stage !== 'HND_I', done: isGraduated },
                    { key: 'GRADUATED', label: 'GRADUATED', reached: isGraduated, done: isGraduated },
                  ]
                : [
                    { key: 'ND_I', label: 'ND I', reached: true, done: stage !== 'ND_I' },
                    { key: 'ND_II', label: 'ND II', reached: stage !== 'ND_I', done: isGraduated },
                    { key: 'GRADUATED', label: 'GRADUATED', reached: isGraduated, done: isGraduated },
                  ];

            return (
              <div className="space-y-3">
                <div className={`grid gap-2 text-xs ${steps.length === 2 ? 'grid-cols-2' : 'grid-cols-3'}`}>
                  {steps.map((step) => (
                    <div
                      key={step.key}
                      className={`p-3 rounded-xl border flex items-center gap-2 ${
                        step.done
                          ? 'border-emerald-300 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-200'
                          : step.reached
                          ? 'border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200'
                          : 'border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-800/40 text-slate-400'
                      }`}
                    >
                      <CheckCircle2 className={`w-4 h-4 shrink-0 ${step.done ? 'text-emerald-600' : step.reached ? 'text-amber-600' : 'text-slate-300'}`} />
                      <div>
                        <div className="font-black">{step.label}</div>
                        <div className="text-[10px]">
                          {step.done ? 'Completed' : step.reached ? 'Current Stage' : 'Upcoming'}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                {isGraduated && (
                  <div className="rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50/80 dark:bg-emerald-950/30 p-4 grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
                    <div>
                      <span className="text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-400 block">Graduation Status</span>
                      <span className="font-black text-emerald-900 dark:text-white">GRADUATED ({qual})</span>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-400 block">Final Classification</span>
                      <span className="font-black text-amber-700 dark:text-amber-400">{gradClass || 'Approved'}</span>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-400 block">Graduation Session</span>
                      <span className="font-bold text-slate-900 dark:text-white">{gradSession || '—'}</span>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-400 block">Graduation Date</span>
                      <span className="font-bold text-slate-900 dark:text-white">
                        {gradDate ? new Date(gradDate).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : 'Recorded'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-400 block">Approved By</span>
                      <span className="font-bold text-slate-900 dark:text-white">
                        {student?.graduationApprovedBy ||
                          progressionHistory?.history?.slice().reverse().find((h: any) => h.toStage === 'GRADUATED')?.approvedBy ||
                          progressionHistory?.history?.slice().reverse().find((h: any) => h.toStage === 'GRADUATED')?.decidedBy ||
                          'Office of the Registrar'}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            );
          })()}

          {eligibility && (
            <div className="space-y-4">
              <div
                className={`rounded-xl border p-4 space-y-2.5 ${
                  eligibility.eligible
                    ? 'border-emerald-300 bg-emerald-50/70 dark:bg-emerald-950/30 dark:border-emerald-800'
                    : 'border-amber-300 bg-amber-50/70 dark:bg-amber-950/20 dark:border-amber-800'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {eligibility.eligible ? (
                      <CheckCircle2 className="w-5 h-5 text-emerald-700 dark:text-emerald-400 shrink-0" />
                    ) : (
                      <AlertTriangle className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0" />
                    )}
                    <h3 className="text-sm font-black text-slate-900 dark:text-white">
                      Current Progression Assessment
                    </h3>
                  </div>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                      eligibility.eligible
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200'
                        : 'bg-amber-100 text-amber-900 dark:bg-amber-900/60 dark:text-amber-200'
                    }`}
                  >
                    {eligibility.currentStage === 'GRADUATED'
                      ? 'Graduated — All Requirements Completed'
                      : eligibility.eligible
                      ? 'Cleared for Advancement / Graduation'
                      : 'Action / Clearance Pending'}
                  </span>
                </div>
                {eligibility.assessmentHeadline && (
                  <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                    {eligibility.assessmentHeadline}
                  </p>
                )}
                {eligibility.blockedReason && (
                  <p className="text-xs text-amber-900 dark:text-amber-200">
                    <strong>Blocking Reason:</strong> {eligibility.blockedReason}
                  </p>
                )}
                {eligibility.nextSteps && (
                  <p className="text-xs text-slate-700 dark:text-slate-300">
                    <strong>Next Steps:</strong> {eligibility.nextSteps}
                  </p>
                )}
              </div>

              {Array.isArray(eligibility.requirementsChecklist) && eligibility.requirementsChecklist.length > 0 && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5">
                  <h3 className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-200">
                    Requirements Checklist
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {eligibility.requirementsChecklist.map((item) => (
                      <div
                        key={item.key}
                        className={`p-3 rounded-lg border text-xs flex items-start gap-2.5 ${
                          item.met
                            ? 'border-emerald-200 bg-emerald-50/50 dark:border-emerald-900/60 dark:bg-emerald-950/20'
                            : 'border-amber-200 bg-amber-50/50 dark:border-amber-900/60 dark:bg-amber-950/20'
                        }`}
                      >
                        {item.met ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                        ) : (
                          <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                        )}
                        <div>
                          <div className="font-bold text-slate-900 dark:text-white">{item.label}</div>
                          <div className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5">{item.detail}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {Array.isArray(eligibility.outstandingRequirements) && eligibility.outstandingRequirements.length > 0 && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                  <div className="bg-slate-50 dark:bg-slate-800/80 px-4 py-3 border-b border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-black uppercase tracking-wider text-slate-800 dark:text-slate-100">
                      Outstanding Compulsory Courses ({eligibility.outstandingRequirements.length})
                    </h3>
                    <span className="text-[11px] text-slate-500">
                      Unpublished results remain marked as pending publication until released by Exam Office.
                    </span>
                  </div>
                  <div className="divide-y divide-slate-200 dark:divide-slate-800">
                    {eligibility.outstandingRequirements.map((req) => (
                      <div key={req.courseId} className="p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                        <div>
                          <div className="font-bold text-slate-900 dark:text-white">
                            <span className="font-mono text-emerald-800 dark:text-emerald-400">{req.courseCode}</span> — {req.courseTitle}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {req.level} · {req.semester} · {req.creditUnits} Units
                          </div>
                          <div className="text-[11px] text-slate-600 dark:text-slate-300 mt-1">
                            {req.statusDescription}
                          </div>
                        </div>
                        <span
                          className={`px-2.5 py-1 rounded-full text-[10px] font-bold shrink-0 ${
                            req.issueCategory === 'FAILED'
                              ? 'bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300'
                              : req.issueCategory === 'UNPUBLISHED_RESULT'
                              ? 'bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300'
                              : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                          }`}
                        >
                          {req.issueCategory === 'FAILED'
                            ? 'Failed — Retake Required'
                            : req.issueCategory === 'UNPUBLISHED_RESULT'
                            ? `Pending Publication (${req.latestResultStatus || 'In Review'})`
                            : 'No Result Recorded'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="space-y-3">
            <h3 className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-200">
              Progression History
            </h3>
          {!progressionHistory || progressionHistory.history.length === 0 ? (
            <div className="text-center py-8 text-slate-400">
              <p>No progression events recorded yet.</p>
              <p className="text-xs mt-1">Progression events appear once the Registry initializes your academic record.</p>
            </div>
          ) : (
            <div className="space-y-1">
              {progressionHistory.history.map((event: any, idx: number) => (
                <div key={event.id} className="flex gap-4">
                  <div className="flex flex-col items-center pt-1">
                    <div className={`w-3 h-3 rounded-full ${event.toStage === 'GRADUATED' ? 'bg-amber-500' : 'bg-emerald-500'}`} />
                    {idx < progressionHistory.history.length - 1 && (
                      <div className="w-px flex-1 bg-slate-300 dark:bg-slate-700 min-h-[3rem]" />
                    )}
                  </div>
                  <div className="flex-1 pb-6">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-semibold text-sm text-slate-900 dark:text-white">
                        {event.fromStage ? `${event.fromStage} → ${event.toStage}` : `Admitted to ${event.toStage}`}
                      </h3>
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                        {event.decisionType}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                      {event.session} · {new Date(event.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}
                    </p>
                    {event.reason && (
                      <p className="text-xs italic text-slate-500 mt-1">{event.reason}</p>
                    )}
                    {event.decidedBy && (
                      <p className="text-[10px] text-slate-400 mt-1">Decided by: {event.decidedBy}</p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
          </div>
        </div>
      )}
    </div>
  );
};



