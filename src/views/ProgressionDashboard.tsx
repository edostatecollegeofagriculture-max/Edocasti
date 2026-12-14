import React, { useEffect, useMemo, useState } from 'react';
import {
  GraduationCap,
  RefreshCw,
  ChevronRight,
  AlertCircle,
  CheckCircle2,
  X,
  History,
  Award,
  CheckCheck,
  Filter,
  Users,
  Clock,
  FileCheck,
  Sparkles,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { AdvancementRequest, BulkAdvanceSummary } from '../types';

interface EligibilityCourseItem {
  courseId: string;
  code: string;
  title: string;
  level: string;
  semester: string;
  status: 'PASSED' | 'FAILED' | 'UNPUBLISHED_RESULT' | 'MISSING_RESULT';
  latestResultStatus?: string | null;
  statusDescription?: string;
}

interface Eligibility {
  currentStage: string;
  progressionStatus: string;
  eligible: boolean;
  passedCourseCount: number;
  requiredCourseCount: number;
  outstandingCourseCount?: number;
  missingResultCount?: number;
  unpublishedResultCount?: number;
  failedCourseCount?: number;
  nd1PassedCount?: number;
  nd1TotalCount?: number;
  nd2PassedCount?: number;
  nd2TotalCount?: number;
  extensionYear?: number;
  graduationClass?: string | null;
  projectedGraduationClass?: string | null;
  graduationDate?: string | null;
  graduationSession?: string | null;
  graduationQualification?: string | null;
  graduationApprovedBy?: string | null;
  allCompulsoryPublished?: boolean;
  currentSession?: string | null;
  nonGraduatingCategory?: string;
  nonGraduatingReasons?: string[];
  assessmentHeadline?: string;
  blockedReason?: string | null;
  nextSteps?: string[];
  courses?: EligibilityCourseItem[];
  reasons?: string[];
}

interface StudentRow {
  studentId: string;
  matricNumber: string;
  fullName: string;
  programmeId?: string;
  programmeName: string;
  qualification?: string;
  departmentId?: string;
  departmentName?: string;
  level: string;
  academicStatus?: string;
  cgpa?: number;
  currentStage?: string;
  progressionStatus?: string;
  graduationClass?: string | null;
  graduationDate?: string | null;
  graduationSession?: string | null;
  graduationApprovedBy?: string | null;
  projectedGraduationClass?: string | null;
  currentSession?: string | null;
  allCompulsoryPublished?: boolean;
  publishedCourseCount?: number;
  graduationStatus?: 'GRADUATED' | 'NOT_GRADUATED' | string;
  certificateStatus?: 'ISSUED_PAID' | 'ISSUED_UNPAID' | 'NOT_ISSUED' | string;
  certificateNumber?: string | null;
  transcriptStatus?: string;
  transcriptNumber?: string | null;
  nonGraduatingCategory?: string;
  nonGraduatingReasons?: string[];
  compulsoryCleared?: boolean;
  totalOutstandingCompulsory?: number;
  eligibility: Eligibility | null;
}

interface GraduationApprovalHistoryRow {
  id: string;
  studentId: string;
  matricNumber?: string | null;
  fullName?: string;
  programmeName?: string;
  departmentName?: string;
  fromStage?: string | null;
  toStage: string;
  session: string;
  decisionType: string;
  decisionMethod?: string;
  graduationClass?: string | null;
  approvedBy?: string | null;
  decidedBy?: string | null;
  reason?: string | null;
  notes?: string | null;
  date: string;
}

interface ProgressionDashboardProps {
  onDataChanged?: () => void;
}

interface RosterSummary {
  totalStudents: number;
  totalGraduates: number;
  totalGraduationEligible: number;
  totalNonGraduating: number;
  outstandingCompulsoryStudents: number;
  awaitingResultsStudents: number;
  failedCoursesStudents: number;
  certificatesIssued: number;
}

interface Decision {
  fromStage: string;
  toStage: string;
  fromStatus: string;
  toStatus: string;
  decisionType: string;
  outstandingCourseIds: string[];
  graduationClass?: string | null;
  historyId: string;
}

type ProgressionTab =
  | 'ROSTER'
  | 'ADVANCEMENT_REQUESTS'
  | 'GRADUATION_REVIEW'
  | 'GRADUATES'
  | 'NON_GRADUATING'
  | 'APPROVAL_HISTORY';

const STAGE_LABELS: Record<string, string> = {
  BASIC_I: 'Basic Year 1',
  ND_I: 'ND I',
  ND_II: 'ND II',
  HND_I: 'HND I',
  HND_II: 'HND II',
  EXTENSION_1: 'Extension Year 1',
  EXTENSION_2: 'Extension Year 2',
  EXTENSION_3: 'Extension Year 3',
  GRADUATED: 'Graduated',
};

const NON_GRAD_CATEGORY_LABELS: Record<string, string> = {
  FAILED_COMPULSORY_COURSE: 'Failed Compulsory Course',
  RESULT_UNDER_REVIEW: 'Result Under Review',
  AWAITING_RESULT_PUBLICATION: 'Awaiting Result Publication',
  OUTSTANDING_COMPULSORY_COURSE: 'Outstanding Compulsory Course',
  INCOMPLETE_PROGRAMME_REQUIREMENTS: 'Incomplete Programme Requirements',
  WITHDRAWN: 'Withdrawn',
};

const CERT_STATUS_LABELS: Record<string, string> = {
  ISSUED_PAID: 'Issued & Paid',
  ISSUED_UNPAID: 'Issued (Unpaid)',
  NOT_ISSUED: 'Not Yet Issued',
};

function computeNextSession(session?: string | null): string {
  const match = /^(\d{4})\/(\d{4})$/.exec(String(session || '').trim());
  if (!match) return '2026/2027';
  const start = Number(match[1]) + 1;
  return `${start}/${start + 1}`;
}

export const ProgressionDashboard: React.FC<ProgressionDashboardProps> = ({
  onDataChanged,
}) => {
  const { user, settings, refreshSettings } = useAuth();
  const [activeTab, setActiveTab] = useState<ProgressionTab>('ROSTER');
  const [rows, setRows] = useState<StudentRow[]>([]);
  const [summary, setSummary] = useState<RosterSummary | null>(null);
  const [approvalHistory, setApprovalHistory] = useState<GraduationApprovalHistoryRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [reassessing, setReassessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [advanceTarget, setAdvanceTarget] = useState<StudentRow | null>(null);
  const [academicSession, setAcademicSession] = useState('2026/2027');
  const [advancing, setAdvancing] = useState(false);
  const [advanceError, setAdvanceError] = useState<string | null>(null);

  // Explicit Registrar graduation approval state
  const [gradTarget, setGradTarget] = useState<StudentRow | null>(null);
  const [gradSessionInput, setGradSessionInput] = useState(settings?.currentSession || '2025/2026');
  const [gradNotesInput, setGradNotesInput] = useState('');
  const [approvingGrad, setApprovingGrad] = useState(false);
  const [gradError, setGradError] = useState<string | null>(null);
  const [bulkGradModalOpen, setBulkGradModalOpen] = useState(false);
  const [bulkGradSession, setBulkGradSession] = useState(settings?.currentSession || '2025/2026');
  const [bulkGradNotes, setBulkGradNotes] = useState('');
  const [bulkGradApproving, setBulkGradApproving] = useState(false);

  const [periodSession, setPeriodSession] = useState(settings?.currentSession || '2026/2027');
  const [periodSemester, setPeriodSemester] = useState(settings?.currentSemester || 'First Semester');
  const [periodSaving, setPeriodSaving] = useState(false);
  const [periodConfirmOpen, setPeriodConfirmOpen] = useState(false);

  // HoD -> Dean Advancement Requests state
  const [advancementRequests, setAdvancementRequests] = useState<AdvancementRequest[]>([]);
  const [advReqModalOpen, setAdvReqModalOpen] = useState(false);
  const [advReqSession, setAdvReqSession] = useState(settings?.currentSession || '2026/2027');
  const [advReqNotes, setAdvReqNotes] = useState('');
  const [advReqBusy, setAdvReqBusy] = useState(false);
  const [reviewingReqId, setReviewingReqId] = useState<string | null>(null);
  const [reviewReqNotes, setReviewReqNotes] = useState<Record<string, string>>({});

  // Shared & Tab-Specific Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [filterProgramme, setFilterProgramme] = useState('');
  const [filterDepartment, setFilterDepartment] = useState('');
  const [filterStage, setFilterStage] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [filterClearance, setFilterClearance] = useState<'ALL' | 'CLEARED' | 'OWING'>('ALL');
  const [filterGradEligible, setFilterGradEligible] = useState<'ALL' | 'ELIGIBLE' | 'NOT_ELIGIBLE'>('ALL');
  const [filterQualification, setFilterQualification] = useState('');
  const [filterGradSession, setFilterGradSession] = useState('');
  const [filterCertStatus, setFilterCertStatus] = useState('');
  const [filterNonGradCategory, setFilterNonGradCategory] = useState('');

  // Bulk advancement state
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkModalOpen, setBulkModalOpen] = useState(false);
  const [bulkSession, setBulkSession] = useState('2026/2027');
  const [bulkAdvancing, setBulkAdvancing] = useState(false);
  const [bulkSummary, setBulkSummary] = useState<BulkAdvanceSummary | null>(null);

  const [historyTarget, setHistoryTarget] = useState<{
    student: StudentRow;
    history: Array<any>;
  } | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; message: string } | null>(null);

  const isRegistrarReadOnly = user?.role === 'REGISTRAR';
  const canMutateProgression = Boolean(
    user && ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'DEAN', 'RECTOR'].includes(user.role)
  );
  const canApproveGraduationRole = canMutateProgression;
  const canInitiateAdvancement = Boolean(
    user && ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'DEAN', 'HOD'].includes(user.role)
  );
  const canViewAdvancementRequests = Boolean(
    user && ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'DEAN', 'HOD'].includes(user.role)
  );
  const canSwitchActivePeriod = Boolean(
    user && ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'DEAN'].includes(user.role)
  );

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const [data, reqRes] = await Promise.all([
        api.getProgressionStudents(),
        canViewAdvancementRequests
          ? api.getAdvancementRequests().catch(() => ({ success: false, requests: [] }))
          : Promise.resolve({ success: true, requests: [] }),
      ]);
      const loadedRows: StudentRow[] = data.students ?? [];
      setRows(loadedRows);
      setSummary(data.summary ?? null);
      setApprovalHistory(Array.isArray(data.approvalHistory) ? data.approvalHistory : []);
      if (reqRes?.success && Array.isArray(reqRes.requests)) {
        setAdvancementRequests(reqRes.requests);
      }
      setSelectedIds((prev) =>
        prev.filter((id) => {
          const match = loadedRows.find((r) => r.studentId === id);
          return (
            match &&
            match.eligibility &&
            match.eligibility.currentStage !== 'GRADUATED' &&
            match.academicStatus !== 'WITHDRAWN'
          );
        })
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load progression roster');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    if (settings?.currentSession) setPeriodSession(settings.currentSession);
    if (settings?.currentSemester) setPeriodSemester(settings.currentSemester);
  }, [settings?.currentSession, settings?.currentSemester]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5500);
    return () => clearTimeout(t);
  }, [toast]);

  const programmeOptions = useMemo(
    () => Array.from(new Set(rows.map((r) => r.programmeName).filter(Boolean))).sort(),
    [rows]
  );

  const departmentOptions = useMemo(
    () => Array.from(new Set(rows.map((r) => r.departmentName).filter(Boolean) as string[])).sort(),
    [rows]
  );

  const qualificationOptions = useMemo(
    () => Array.from(new Set(rows.map((r) => r.qualification || r.eligibility?.graduationQualification).filter(Boolean) as string[])).sort(),
    [rows]
  );

  const gradSessionOptions = useMemo(
    () =>
      Array.from(
        new Set(
          rows
            .filter((r) => (r.eligibility?.currentStage || r.currentStage) === 'GRADUATED')
            .map((r) => r.graduationSession || r.eligibility?.graduationSession)
            .filter(Boolean) as string[]
        )
      ).sort((a, b) => b.localeCompare(a)),
    [rows]
  );

  const computedSummary = useMemo<RosterSummary>(() => {
    if (summary) return summary;
    const grads = rows.filter((r) => (r.eligibility?.currentStage || r.currentStage) === 'GRADUATED');
    const nonGrads = rows.filter((r) => (r.eligibility?.currentStage || r.currentStage) !== 'GRADUATED');
    return {
      totalStudents: rows.length,
      totalGraduates: grads.length,
      totalGraduationEligible: nonGrads.filter((r) => Boolean(r.eligibility?.eligible)).length,
      totalNonGraduating: nonGrads.length,
      outstandingCompulsoryStudents: nonGrads.filter((r) => (r.eligibility?.outstandingCourseCount ?? 0) > 0).length,
      awaitingResultsStudents: nonGrads.filter((r) => (r.eligibility?.unpublishedResultCount ?? 0) > 0).length,
      failedCoursesStudents: nonGrads.filter((r) => (r.eligibility?.failedCourseCount ?? 0) > 0).length,
      certificatesIssued: grads.filter((r) => r.certificateStatus && r.certificateStatus !== 'NOT_ISSUED').length,
    };
  }, [rows, summary]);

  const ineligibleCount = useMemo(
    () =>
      rows.filter(
        (r) =>
          (r.eligibility?.currentStage || r.currentStage) !== 'GRADUATED' &&
          !r.eligibility?.eligible
      ).length,
    [rows]
  );

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rows.filter((r) => {
      const stage = r.eligibility?.currentStage || r.currentStage || '';
      const isGraduated = stage === 'GRADUATED';

      if (activeTab === 'GRADUATES' && !isGraduated) return false;
      if (activeTab === 'GRADUATION_REVIEW' && (isGraduated || !r.eligibility?.eligible)) return false;
      if (activeTab === 'NON_GRADUATING' && (isGraduated || Boolean(r.eligibility?.eligible))) return false;

      if (q) {
        const hay = `${r.fullName} ${r.matricNumber} ${r.programmeName} ${r.departmentName || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (filterProgramme && r.programmeName !== filterProgramme) return false;
      if (filterDepartment && r.departmentName !== filterDepartment) return false;
      if (filterQualification) {
        const qual = r.qualification || r.eligibility?.graduationQualification || '';
        if (qual !== filterQualification) return false;
      }

      if (activeTab === 'GRADUATES') {
        const gSession = r.graduationSession || r.eligibility?.graduationSession || '';
        if (filterGradSession && gSession !== filterGradSession) return false;
        if (filterCertStatus && (r.certificateStatus || 'NOT_ISSUED') !== filterCertStatus) return false;
      } else {
        if (filterStage && stage !== filterStage) return false;
        if (filterStatus) {
          const effectiveStatus = r.eligibility?.progressionStatus || r.academicStatus || '';
          if (effectiveStatus !== filterStatus) return false;
        }
        if (filterClearance === 'CLEARED' && !r.compulsoryCleared) return false;
        if (filterClearance === 'OWING' && r.compulsoryCleared !== false) return false;
        if (filterGradEligible === 'ELIGIBLE' && !r.eligibility?.eligible) return false;
        if (filterGradEligible === 'NOT_ELIGIBLE' && r.eligibility?.eligible !== false) return false;
        if (activeTab === 'NON_GRADUATING' && filterNonGradCategory) {
          const cat = r.nonGraduatingCategory || r.eligibility?.nonGraduatingCategory || '';
          if (cat !== filterNonGradCategory) return false;
        }
      }
      return true;
    });
  }, [
    rows,
    activeTab,
    searchQuery,
    filterProgramme,
    filterDepartment,
    filterQualification,
    filterGradSession,
    filterCertStatus,
    filterStage,
    filterStatus,
    filterClearance,
    filterGradEligible,
    filterNonGradCategory,
  ]);

  const filteredApprovalHistory = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return approvalHistory.filter((h) => {
      if (q) {
        const hay = `${h.fullName || ''} ${h.matricNumber || ''} ${h.programmeName || ''} ${h.approvedBy || h.decidedBy || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (filterProgramme && h.programmeName !== filterProgramme) return false;
      if (filterDepartment && h.departmentName !== filterDepartment) return false;
      return true;
    });
  }, [approvalHistory, searchQuery, filterProgramme, filterDepartment]);

  const isRowAdvanceable = (r: StudentRow) =>
    Boolean(r.eligibility && r.eligibility.currentStage !== 'GRADUATED' && r.academicStatus !== 'WITHDRAWN');

  const isRowGraduationApprovable = (r: StudentRow) =>
    Boolean(
      canApproveGraduationRole &&
        r.eligibility &&
        r.eligibility.currentStage !== 'GRADUATED' &&
        r.eligibility.eligible &&
        r.academicStatus !== 'WITHDRAWN'
    );

  const visibleAdvanceableIds = useMemo(
    () => filteredRows.filter(isRowAdvanceable).map((r) => r.studentId),
    [filteredRows]
  );

  const visibleGradEligibleIds = useMemo(
    () => filteredRows.filter((r) => isRowAdvanceable(r) && r.eligibility?.eligible).map((r) => r.studentId),
    [filteredRows]
  );

  const allVisibleSelected =
    visibleAdvanceableIds.length > 0 && visibleAdvanceableIds.every((id) => selectedIds.includes(id));

  const selectedAdvanceableRows = useMemo(
    () => rows.filter((r) => selectedIds.includes(r.studentId) && isRowAdvanceable(r)),
    [rows, selectedIds]
  );

  const selectedGradApprovableRows = useMemo(
    () => rows.filter((r) => selectedIds.includes(r.studentId) && isRowGraduationApprovable(r)),
    [rows, selectedIds, canApproveGraduationRole]
  );

  const openAdvanceModal = (student: StudentRow) => {
    setAdvanceTarget(student);
    setAdvanceError(null);
    setAcademicSession(computeNextSession(student.eligibility?.currentSession));
  };

  const openGradModal = (student: StudentRow) => {
    setGradTarget(student);
    setGradError(null);
    setGradSessionInput(
      student.eligibility?.currentSession ||
        student.currentSession ||
        settings?.currentSession ||
        '2025/2026'
    );
    setGradNotesInput('');
  };

  const openBulkGradModal = () => {
    const firstWithSession = selectedGradApprovableRows.find(
      (r) => r.eligibility?.currentSession || r.currentSession
    );
    setBulkGradSession(
      firstWithSession?.eligibility?.currentSession ||
        firstWithSession?.currentSession ||
        settings?.currentSession ||
        '2025/2026'
    );
    setBulkGradNotes('');
    setBulkGradModalOpen(true);
  };

  const openBulkAdvanceModal = () => {
    const firstWithSession = selectedAdvanceableRows.find((r) => r.eligibility?.currentSession);
    setBulkSession(computeNextSession(firstWithSession?.eligibility?.currentSession));
    setBulkModalOpen(true);
  };

  const openHistoryModal = async (student: StudentRow) => {
    setHistoryLoading(true);
    setHistoryTarget({ student, history: [] });
    try {
      const res = await api.getProgressionHistory(student.studentId);
      setHistoryTarget({ student, history: res.history ?? [] });
    } catch (e) {
      setToast({
        kind: 'err',
        message: e instanceof Error ? e.message : 'Failed to load progression history',
      });
      setHistoryTarget(null);
    } finally {
      setHistoryLoading(false);
    }
  };

  const handleReassessAll = async () => {
    if (reassessing) return;
    setReassessing(true);
    try {
      const res = await api.reassessGraduation();
      await load();
      onDataChanged?.();
      setToast({
        kind: 'ok',
        message: `Graduation standing reassessed (${res.revertedCount ?? 0} reopened). Review eligible candidates in Graduation Review.`,
      });
    } catch (e) {
      setToast({
        kind: 'err',
        message: e instanceof Error ? e.message : 'Graduation reassessment failed',
      });
    } finally {
      setReassessing(false);
    }
  };

  const handleApproveGraduation = async () => {
    if (!gradTarget || approvingGrad) return;
    setApprovingGrad(true);
    setGradError(null);
    try {
      const res = await api.approveStudentGraduation(gradTarget.studentId, {
        academicSession: gradSessionInput.trim() || undefined,
        notes: gradNotesInput.trim() || undefined,
      });
      const d: Decision = res.decision;
      const classSuffix = d.graduationClass ? ` — ${d.graduationClass}` : '';
      setToast({
        kind: 'ok',
        message: `Graduation approved for ${gradTarget.fullName} (${gradTarget.matricNumber}): GRADUATED${classSuffix}`,
      });
      setGradTarget(null);
      setGradNotesInput('');
      setGradError(null);
      await load();
      onDataChanged?.();
    } catch (e) {
      const raw = e instanceof Error ? e.message : 'Graduation approval failed';
      setGradError(raw);
      setToast({ kind: 'err', message: raw });
    } finally {
      setApprovingGrad(false);
    }
  };

  const handleBulkGradApproveConfirm = async () => {
    if (selectedGradApprovableRows.length === 0 || bulkGradApproving) return;
    setBulkGradApproving(true);
    try {
      const res = await api.bulkApproveGraduation(
        selectedGradApprovableRows.map((r) => r.studentId),
        {
          academicSession: bulkGradSession.trim() || undefined,
          notes: bulkGradNotes.trim() || undefined,
        }
      );
      setBulkGradModalOpen(false);
      setSelectedIds([]);
      setToast({
        kind: 'ok',
        message: `Batch graduation approval completed: ${res.approvedCount} approved, ${res.skippedCount} skipped, ${res.failedCount} failed.`,
      });
      await load();
      onDataChanged?.();
    } catch (e) {
      setToast({
        kind: 'err',
        message: e instanceof Error ? e.message : 'Batch graduation approval failed',
      });
    } finally {
      setBulkGradApproving(false);
    }
  };

  const handleAdvance = async () => {
    if (!advanceTarget) return;
    setAdvancing(true);
    setAdvanceError(null);
    try {
      const result = await api.advanceStudentProgression(advanceTarget.studentId, academicSession);
      const d: Decision = result.decision;
      const classSuffix = d.graduationClass ? ` — ${d.graduationClass}` : '';
      setToast({
        kind: 'ok',
        message: `${advanceTarget.fullName}: ${STAGE_LABELS[d.fromStage] ?? d.fromStage} -> ${STAGE_LABELS[d.toStage] ?? d.toStage} (${d.decisionType}${classSuffix})`,
      });
      setAdvanceTarget(null);
      setAdvanceError(null);
      await load();
      onDataChanged?.();
    } catch (e) {
      const raw = e instanceof Error ? e.message : 'Advance failed';
      setAdvanceError(raw);
      setToast({ kind: 'err', message: raw });
    } finally {
      setAdvancing(false);
    }
  };

  const handleSaveActivePeriod = (e: React.FormEvent) => {
    e.preventDefault();
    if (!periodSession.trim() || !canSwitchActivePeriod) return;
    setPeriodConfirmOpen(true);
  };

  const confirmSaveActivePeriod = async () => {
    if (!periodSession.trim() || periodSaving) return;
    setPeriodSaving(true);
    try {
      await api.updateAcademicPeriod({
        currentSession: periodSession.trim(),
        currentSemester: periodSemester,
      });
      await refreshSettings();
      setPeriodConfirmOpen(false);
      setToast({
        kind: 'ok',
        message: `Portal academic period switched to ${periodSession.trim()} · ${periodSemester}.`,
      });
    } catch (e) {
      setToast({
        kind: 'err',
        message: e instanceof Error ? e.message : 'Failed to update academic period.',
      });
    } finally {
      setPeriodSaving(false);
    }
  };

  const openAdvancementRequestModal = () => {
    const firstWithSession = selectedAdvanceableRows.find((r) => r.eligibility?.currentSession);
    setAdvReqSession(computeNextSession(firstWithSession?.eligibility?.currentSession || settings?.currentSession));
    setAdvReqNotes('');
    setAdvReqModalOpen(true);
  };

  const handleSubmitAdvancementRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedAdvanceableRows.length === 0 || advReqBusy) return;
    setAdvReqBusy(true);
    try {
      const res = await api.createAdvancementRequest({
        studentIds: selectedAdvanceableRows.map((r) => r.studentId),
        targetSession: advReqSession.trim() || undefined,
        notes: advReqNotes.trim() || undefined,
      });
      setAdvReqModalOpen(false);
      setSelectedIds([]);
      setToast({
        kind: 'ok',
        message: `Submitted ${res.requests?.length || selectedAdvanceableRows.length} advancement request(s) for School Dean approval.`,
      });
      await load();
      setActiveTab('ADVANCEMENT_REQUESTS');
    } catch (e) {
      setToast({
        kind: 'err',
        message: e instanceof Error ? e.message : 'Failed to submit advancement request.',
      });
    } finally {
      setAdvReqBusy(false);
    }
  };

  const handleReviewAdvancementRequest = async (
    requestId: string,
    decision: 'APPROVE' | 'REJECT'
  ) => {
    if (reviewingReqId) return;
    setReviewingReqId(requestId);
    try {
      const res = await api.reviewAdvancementRequest(requestId, {
        decision,
        notes: (reviewReqNotes[requestId] || '').trim() || undefined,
      });
      await refreshSettings();
      await load();
      onDataChanged?.();
      setToast({
        kind: 'ok',
        message:
          decision === 'APPROVE'
            ? `Advancement approved${res.activePeriod?.switched ? ` · Active Semester switched to ${res.activePeriod.currentSession} (${res.activePeriod.currentSemester})` : ''}.`
            : 'Advancement request rejected.',
      });
    } catch (e) {
      setToast({
        kind: 'err',
        message: e instanceof Error ? e.message : 'Failed to review advancement request.',
      });
    } finally {
      setReviewingReqId(null);
    }
  };

  const handleBulkAdvanceConfirm = async () => {
    if (selectedAdvanceableRows.length === 0 || !bulkSession.trim()) return;
    setBulkAdvancing(true);
    try {
      const res = await api.bulkAdvanceProgression(
        selectedAdvanceableRows.map((r) => r.studentId),
        bulkSession.trim()
      );
      setBulkSummary(res);
      setBulkModalOpen(false);
      setSelectedIds([]);
      setToast({
        kind: 'ok',
        message: `Bulk advancement completed: ${res.advancedCount} advanced, ${res.skippedCount} skipped, ${res.failedCount} failed.`,
      });
      await load();
      onDataChanged?.();
    } catch (e) {
      setToast({
        kind: 'err',
        message: e instanceof Error ? e.message : 'Bulk advancement failed',
      });
    } finally {
      setBulkAdvancing(false);
    }
  };

  const resetFilters = () => {
    setSearchQuery('');
    setFilterProgramme('');
    setFilterDepartment('');
    setFilterStage('');
    setFilterStatus('');
    setFilterClearance('ALL');
    setFilterGradEligible('ALL');
    setFilterQualification('');
    setFilterGradSession('');
    setFilterCertStatus('');
    setFilterNonGradCategory('');
  };

  const hasActiveFilter = Boolean(
    searchQuery ||
      filterProgramme ||
      filterDepartment ||
      filterStage ||
      filterStatus ||
      filterClearance !== 'ALL' ||
      filterGradEligible !== 'ALL' ||
      filterQualification ||
      filterGradSession ||
      filterCertStatus ||
      filterNonGradCategory
  );

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <GraduationCap className="w-8 h-8 text-emerald-600" />
          <div>
            <h1 className="text-2xl font-black text-slate-900 dark:text-slate-100">
              Academic Progression &amp; Graduation Standing
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              ND I &amp; ND II compulsory course clearance, automatic graduation finalization, Graduate List, Non-Graduating monitoring, and 3-year extension policy.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canMutateProgression && (
            <button
              type="button"
              onClick={handleReassessAll}
              disabled={reassessing || loading}
              className="flex items-center gap-2 px-3.5 py-2 rounded-lg bg-amber-600 text-white text-xs font-bold hover:bg-amber-700 disabled:opacity-50 cursor-pointer"
            >
              <Sparkles className={`w-4 h-4 ${reassessing ? 'animate-pulse' : ''}`} />
              {reassessing ? 'Reassessing...' : 'Reassess Graduation'}
            </button>
          )}
          <button
            onClick={load}
            disabled={loading}
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 flex items-center gap-2 text-sm">
          <AlertCircle className="w-4 h-4 shrink-0" /> {error}
        </div>
      )}

      {/* Summary KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <button
          type="button"
          onClick={() => setActiveTab('GRADUATES')}
          className="text-left p-4 rounded-xl bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-900/60 hover:border-emerald-400 transition cursor-pointer"
        >
          <div className="flex items-center justify-between text-[11px] font-bold uppercase text-emerald-700 dark:text-emerald-400">
            <span>Total Graduates</span>
            <Award className="w-4 h-4" />
          </div>
          <div className="text-2xl font-black text-slate-900 dark:text-white mt-1 tabular-nums">
            {computedSummary.totalGraduates}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {computedSummary.certificatesIssued} certificate(s) issued
          </div>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('GRADUATION_REVIEW')}
          className="text-left p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-emerald-400 transition cursor-pointer"
        >
          <div className="flex items-center justify-between text-[11px] font-bold uppercase text-slate-600 dark:text-slate-300">
            <span>Graduation-Eligible</span>
            <FileCheck className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="text-2xl font-black text-slate-900 dark:text-white mt-1 tabular-nums">
            {computedSummary.totalGraduationEligible}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">Ready for Registrar approval</div>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('NON_GRADUATING')}
          className="text-left p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-amber-400 transition cursor-pointer"
        >
          <div className="flex items-center justify-between text-[11px] font-bold uppercase text-slate-600 dark:text-slate-300">
            <span>Ineligible / In Progress</span>
            <Users className="w-4 h-4 text-amber-600" />
          </div>
          <div className="text-2xl font-black text-slate-900 dark:text-white mt-1 tabular-nums">
            {ineligibleCount}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">ND I / Extension / Pending</div>
        </button>

        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <div className="flex items-center justify-between text-[11px] font-bold uppercase text-amber-700 dark:text-amber-400">
            <span>Outstanding Compulsory</span>
            <AlertCircle className="w-4 h-4" />
          </div>
          <div className="text-2xl font-black text-slate-900 dark:text-white mt-1 tabular-nums">
            {computedSummary.outstandingCompulsoryStudents}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {computedSummary.failedCoursesStudents} with failed course(s)
          </div>
        </div>

        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <div className="flex items-center justify-between text-[11px] font-bold uppercase text-sky-700 dark:text-sky-400">
            <span>Awaiting Results</span>
            <Clock className="w-4 h-4" />
          </div>
          <div className="text-2xl font-black text-slate-900 dark:text-white mt-1 tabular-nums">
            {computedSummary.awaitingResultsStudents}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">Unpublished / In moderation</div>
        </div>
      </div>

      {isRegistrarReadOnly && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/90 dark:bg-amber-950/30 px-4 py-3 flex items-center gap-2.5 text-xs text-amber-950 dark:text-amber-100">
          <ShieldCheck className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0" />
          <span>
            <strong>Registrar Read-Only Oversight:</strong> You can inspect Academic Progression rosters, Non-Graduating monitoring, Official Graduate Lists, and Approval History. Academic advancement, graduation approvals, and active semester switching are restricted to School Deans and Institutional Academic Management.
          </span>
        </div>
      )}

      {computedSummary.totalGraduationEligible > 0 && activeTab !== 'GRADUATION_REVIEW' && (
        <div className="rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50/80 dark:bg-emerald-950/30 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs text-emerald-950 dark:text-emerald-100">
            <ShieldCheck className="w-5 h-5 text-emerald-700 dark:text-emerald-400 shrink-0" />
            <span>
              <strong>{computedSummary.totalGraduationEligible}</strong> eligible student(s) have passed all required compulsory courses with published results and are ready for School Dean / Academic Management graduation approval.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setActiveTab('GRADUATION_REVIEW')}
            className="px-3.5 py-1.5 rounded-lg bg-emerald-800 hover:bg-emerald-900 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <UserCheck className="w-3.5 h-3.5" />
            Open Graduation Review
          </button>
        </div>
      )}

      {/* Section Navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
        {(
          [
            ['ROSTER', `Progression Roster (${rows.length})`],
            ...(canViewAdvancementRequests
              ? [
                  [
                    'ADVANCEMENT_REQUESTS',
                    `HoD Advancement Requests (${advancementRequests.filter((r) => r.status === 'PENDING').length} Pending)`,
                  ] as [ProgressionTab, string],
                ]
              : []),
            ['GRADUATION_REVIEW', `Graduation Review (${computedSummary.totalGraduationEligible})`],
            ['GRADUATES', `Graduate List (${computedSummary.totalGraduates})`],
            ['NON_GRADUATING', `Ineligible Students (${ineligibleCount})`],
            ['APPROVAL_HISTORY', `Approval History (${approvalHistory.length})`],
          ] as Array<[ProgressionTab, string]>
        ).map(([tabId, label]) => (
          <button
            key={tabId}
            type="button"
            onClick={() => setActiveTab(tabId)}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
              activeTab === tabId
                ? 'bg-emerald-800 text-white shadow-xs'
                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {canSwitchActivePeriod && activeTab === 'ROSTER' && (
        <form
          onSubmit={handleSaveActivePeriod}
          className="bg-emerald-50/70 dark:bg-emerald-950/20 rounded-xl border border-emerald-200 dark:border-emerald-800 p-4 flex flex-wrap items-end justify-between gap-3"
        >
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-800 dark:text-emerald-300">
              Active Institutional Academic Period (Dean / Admin)
            </p>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Controls the single active semester displayed across Student Course Registration, header badges, and academic records.
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-2.5 text-xs">
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                Active Session
              </label>
              <input
                type="text"
                value={periodSession}
                onChange={(e) => setPeriodSession(e.target.value)}
                placeholder="e.g. 2026/2027"
                className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-semibold w-32"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                Active Semester
              </label>
              <select
                value={periodSemester}
                onChange={(e) => setPeriodSemester(e.target.value)}
                className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-semibold"
              >
                <option value="First Semester">First Semester</option>
                <option value="Second Semester">Second Semester</option>
              </select>
            </div>
            <button
              type="submit"
              disabled={periodSaving || !periodSession.trim()}
              className="px-3.5 py-1.5 rounded-lg bg-emerald-800 hover:bg-emerald-900 text-white font-bold disabled:opacity-50 cursor-pointer"
            >
              {periodSaving ? 'Syncing...' : 'Switch Active Period'}
            </button>
          </div>
        </form>
      )}

      {/* Filter Bar */}
      <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
            <Filter className="w-3.5 h-3.5 text-emerald-700" />
            {activeTab === 'GRADUATES'
              ? `Graduate List Filters (${filteredRows.length} graduate(s))`
              : activeTab === 'NON_GRADUATING'
              ? `Ineligible Student Filters (${filteredRows.length} student(s))`
              : activeTab === 'GRADUATION_REVIEW'
              ? `Graduation Review Filters (${filteredRows.length} eligible student(s))`
              : activeTab === 'APPROVAL_HISTORY'
              ? `Graduation Approval History (${filteredApprovalHistory.length} record(s))`
              : `Progression Roster Filters (${filteredRows.length} of ${rows.length})`}
          </span>
          {hasActiveFilter && (
            <button
              type="button"
              onClick={resetFilters}
              className="text-xs font-bold text-emerald-700 hover:underline cursor-pointer"
            >
              Reset Filters
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search name or matric number..."
            className="p-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
          />
          {departmentOptions.length > 0 && (
            <select
              value={filterDepartment}
              onChange={(e) => setFilterDepartment(e.target.value)}
              className="p-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
            >
              <option value="">All Departments</option>
              {departmentOptions.map((d) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
          )}
          <select
            value={filterProgramme}
            onChange={(e) => setFilterProgramme(e.target.value)}
            className="p-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
          >
            <option value="">All Programmes</option>
            {programmeOptions.map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>

          {activeTab === 'GRADUATES' ? (
            <>
              <select
                value={filterGradSession}
                onChange={(e) => setFilterGradSession(e.target.value)}
                className="p-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
              >
                <option value="">All Graduation Sessions</option>
                {gradSessionOptions.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
              {qualificationOptions.length > 0 && (
                <select
                  value={filterQualification}
                  onChange={(e) => setFilterQualification(e.target.value)}
                  className="p-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                >
                  <option value="">All Qualifications</option>
                  {qualificationOptions.map((q) => (
                    <option key={q} value={q}>{q}</option>
                  ))}
                </select>
              )}
              <select
                value={filterCertStatus}
                onChange={(e) => setFilterCertStatus(e.target.value)}
                className="p-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
              >
                <option value="">All Certificate Statuses</option>
                <option value="ISSUED_PAID">Issued &amp; Paid</option>
                <option value="ISSUED_UNPAID">Issued (Unpaid)</option>
                <option value="NOT_ISSUED">Not Yet Issued</option>
              </select>
            </>
          ) : activeTab === 'APPROVAL_HISTORY' ? (
            qualificationOptions.length > 0 ? (
              <select
                value={filterQualification}
                onChange={(e) => setFilterQualification(e.target.value)}
                className="p-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
              >
                <option value="">All Qualifications</option>
                {qualificationOptions.map((q) => (
                  <option key={q} value={q}>{q}</option>
                ))}
              </select>
            ) : null
          ) : (
            <>
              <select
                value={filterStage}
                onChange={(e) => setFilterStage(e.target.value)}
                className="p-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
              >
                <option value="">All Stages</option>
                {Object.entries(STAGE_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>{label}</option>
                ))}
              </select>
              {activeTab === 'NON_GRADUATING' ? (
                <select
                  value={filterNonGradCategory}
                  onChange={(e) => setFilterNonGradCategory(e.target.value)}
                  className="p-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                >
                  <option value="">All Ineligible Reasons</option>
                  {Object.entries(NON_GRAD_CATEGORY_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>{label}</option>
                  ))}
                </select>
              ) : activeTab === 'GRADUATION_REVIEW' ? (
                <select
                  value={filterClearance}
                  onChange={(e) => setFilterClearance(e.target.value as any)}
                  className="p-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                >
                  <option value="ALL">Fee Clearance: All</option>
                  <option value="CLEARED">Compulsory Fees Cleared</option>
                  <option value="OWING">Owing Compulsory Fees</option>
                </select>
              ) : (
                <>
                  <select
                    value={filterStatus}
                    onChange={(e) => setFilterStatus(e.target.value)}
                    className="p-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  >
                    <option value="">All Academic Statuses</option>
                    <option value="ACTIVE">ACTIVE</option>
                    <option value="EXTENSION">EXTENSION</option>
                    <option value="GRADUATED">GRADUATED</option>
                    <option value="WITHDRAWN">WITHDRAWN</option>
                  </select>
                  <select
                    value={filterClearance}
                    onChange={(e) => setFilterClearance(e.target.value as any)}
                    className="p-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  >
                    <option value="ALL">Fee Clearance: All</option>
                    <option value="CLEARED">Compulsory Fees Cleared</option>
                    <option value="OWING">Owing Compulsory Fees</option>
                  </select>
                  <select
                    value={filterGradEligible}
                    onChange={(e) => setFilterGradEligible(e.target.value as any)}
                    className="p-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                  >
                    <option value="ALL">Grad Eligibility: All</option>
                    <option value="ELIGIBLE">Graduation / Full-Clear Eligible</option>
                    <option value="NOT_ELIGIBLE">Has Outstanding Compulsory Courses</option>
                  </select>
                </>
              )}
            </>
          )}
        </div>
      </div>

      {/* Bulk Action Toolbar (Roster & Graduation Review views) */}
      {(activeTab === 'ROSTER' || activeTab === 'GRADUATION_REVIEW') && !isRegistrarReadOnly && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 p-3.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            {activeTab === 'ROSTER' && (
              <button
                type="button"
                disabled={visibleAdvanceableIds.length === 0}
                onClick={() => setSelectedIds((prev) => Array.from(new Set([...prev, ...visibleAdvanceableIds])))}
                className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 font-bold text-slate-800 dark:text-slate-100 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
              >
                Select All Advanceable ({visibleAdvanceableIds.length})
              </button>
            )}
            <button
              type="button"
              disabled={visibleGradEligibleIds.length === 0}
              onClick={() => setSelectedIds((prev) => Array.from(new Set([...prev, ...visibleGradEligibleIds])))}
              className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-emerald-300 dark:border-emerald-800 font-bold text-emerald-800 dark:text-emerald-300 hover:bg-emerald-50 disabled:opacity-40 cursor-pointer"
            >
              Select Grad-Eligible ({visibleGradEligibleIds.length})
            </button>
            <button
              type="button"
              disabled={selectedIds.length === 0}
              onClick={() => setSelectedIds([])}
              className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
            >
              Deselect All ({selectedIds.length})
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canApproveGraduationRole && (
              <button
                type="button"
                disabled={selectedGradApprovableRows.length === 0 || bulkGradApproving}
                onClick={openBulkGradModal}
                className="px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-bold inline-flex items-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shadow-xs"
              >
                <Award className="w-4 h-4" />
                Approve Selected Graduates ({selectedGradApprovableRows.length})
              </button>
            )}
            {activeTab === 'ROSTER' && canInitiateAdvancement && user?.role === 'HOD' && (
              <button
                type="button"
                disabled={selectedAdvanceableRows.length === 0 || advReqBusy}
                onClick={openAdvancementRequestModal}
                className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold inline-flex items-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shadow-xs"
              >
                <UserCheck className="w-4 h-4" />
                Initiate Advancement Request ({selectedAdvanceableRows.length})
              </button>
            )}
            {activeTab === 'ROSTER' && canMutateProgression && (
              <button
                type="button"
                disabled={selectedAdvanceableRows.length === 0 || bulkAdvancing}
                onClick={openBulkAdvanceModal}
                className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-900 text-white font-bold inline-flex items-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shadow-xs"
              >
                <CheckCheck className="w-4 h-4" />
                Advance Selected Session ({selectedAdvanceableRows.length})
              </button>
            )}
          </div>
        </div>
      )}

      {/* Post-Batch Results Summary */}
      {bulkSummary && (
        <div className="bg-white dark:bg-slate-900 rounded-xl border border-emerald-300 dark:border-emerald-800 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-black text-slate-900 dark:text-white">
                Bulk Advancement Execution Summary ({bulkSummary.academicSession})
              </h2>
              <p className="text-xs text-slate-500">
                Processed {bulkSummary.totalRequested} student(s):{' '}
                <strong className="text-emerald-700">{bulkSummary.advancedCount} Advanced</strong> ·{' '}
                <strong className="text-amber-700">{bulkSummary.skippedCount} Skipped</strong> ·{' '}
                <strong className="text-red-700">{bulkSummary.failedCount} Failed</strong>
              </p>
            </div>
            <button
              type="button"
              onClick={() => setBulkSummary(null)}
              className="text-xs font-bold text-slate-500 hover:text-slate-800 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
          <div className="max-h-56 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded-lg divide-y divide-slate-200 dark:divide-slate-800 text-xs">
            {bulkSummary.results.map((item) => (
              <div key={item.studentId} className="p-2.5 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-bold text-slate-900 dark:text-white">{item.fullName}</span>{' '}
                  <span className="font-mono text-slate-500">({item.matricNumber || item.studentId})</span>
                  {item.fromStage && item.toStage && (
                    <span className="ml-2 text-emerald-800 dark:text-emerald-300 font-semibold">
                      {STAGE_LABELS[item.fromStage] ?? item.fromStage} → {STAGE_LABELS[item.toStage] ?? item.toStage}
                      {item.decisionType ? ` (${item.decisionType})` : ''}
                    </span>
                  )}
                  {item.reason && <div className="text-[11px] text-slate-500 mt-0.5">{item.reason}</div>}
                </div>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                    item.status === 'ADVANCED'
                      ? 'bg-emerald-100 text-emerald-800'
                      : item.status === 'SKIPPED'
                      ? 'bg-amber-100 text-amber-800'
                      : 'bg-red-100 text-red-800'
                  }`}
                >
                  {item.status}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* GRADUATION REVIEW VIEW */}
      {activeTab === 'GRADUATION_REVIEW' && (
        <div className="bg-white dark:bg-slate-900 rounded-xl border border-emerald-200 dark:border-emerald-900/60 overflow-x-auto">
          <div className="px-4 py-3 border-b border-emerald-100 dark:border-emerald-900/40 bg-emerald-50/60 dark:bg-emerald-950/20 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-black text-slate-900 dark:text-white">
                Registrar Graduation Review Queue
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-300">
                ND students who have completed ND I &amp; ND II compulsory courses with all results published and verified are listed below for authoritative graduation approval.
              </p>
            </div>
          </div>
          <table className="min-w-full text-xs">
            <thead className="bg-emerald-900 text-white uppercase">
              <tr>
                <th className="px-3 py-3 text-center w-10">
                  {!isRegistrarReadOnly && (
                    <input
                      type="checkbox"
                      aria-label="Select all graduation-eligible students"
                      checked={
                        visibleGradEligibleIds.length > 0 &&
                        visibleGradEligibleIds.every((id) => selectedIds.includes(id))
                      }
                      disabled={visibleGradEligibleIds.length === 0}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedIds((prev) => Array.from(new Set([...prev, ...visibleGradEligibleIds])));
                        } else {
                          setSelectedIds((prev) => prev.filter((id) => !visibleGradEligibleIds.includes(id)));
                        }
                      }}
                      className="h-4 w-4 rounded border-slate-300 cursor-pointer"
                    />
                  )}
                </th>
                <th className="text-left px-4 py-3 font-bold">Student &amp; Matric No.</th>
                <th className="text-left px-4 py-3 font-bold">Programme &amp; Department</th>
                <th className="text-left px-4 py-3 font-bold">Academic Level</th>
                <th className="text-left px-4 py-3 font-bold">CGPA &amp; Class</th>
                <th className="text-left px-4 py-3 font-bold">Compulsory Courses</th>
                <th className="text-left px-4 py-3 font-bold">Published Results</th>
                <th className="text-left px-4 py-3 font-bold">Eligibility Status</th>
                <th className="text-right px-4 py-3 font-bold">Approval Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filteredRows.map((r) => {
                const e = r.eligibility!;
                const projectedClass = r.projectedGraduationClass || e.projectedGraduationClass || 'Pass';
                const allPub = e.allCompulsoryPublished ?? r.allCompulsoryPublished ?? (e.missingResultCount === 0 && e.unpublishedResultCount === 0);
                return (
                  <tr key={r.studentId} className="hover:bg-emerald-50/40 dark:hover:bg-slate-800/40">
                    <td className="px-3 py-3 text-center">
                      {!isRegistrarReadOnly ? (
                        <input
                          type="checkbox"
                          aria-label={`Select ${r.fullName} for graduation approval`}
                          checked={selectedIds.includes(r.studentId)}
                          onChange={(ev) =>
                            setSelectedIds((prev) =>
                              ev.target.checked
                                ? Array.from(new Set([...prev, r.studentId]))
                                : prev.filter((id) => id !== r.studentId)
                            )
                          }
                          className="h-4 w-4 rounded border-slate-300 cursor-pointer"
                        />
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-bold text-slate-900 dark:text-white">{r.fullName}</div>
                      <div className="font-mono text-slate-500">{r.matricNumber}</div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-800 dark:text-slate-200">{r.programmeName}</div>
                      <div className="text-[11px] text-slate-500">{r.departmentName || '—'}</div>
                    </td>
                    <td className="px-4 py-3">
                      <span className="inline-flex px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 font-bold">
                        {STAGE_LABELS[e.currentStage] ?? r.level}
                      </span>
                    </td>
                    <td className="px-4 py-3 tabular-nums space-y-1">
                      <div className="font-black text-emerald-800 dark:text-emerald-300">
                        {Number(r.cgpa || 0).toFixed(2)} / 5.00
                      </div>
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-100 text-emerald-900 border border-emerald-300 text-[10px] font-bold">
                        <Award className="w-3 h-3" /> {projectedClass}
                      </span>
                    </td>
                    <td className="px-4 py-3 tabular-nums">
                      <div className="font-bold text-slate-900 dark:text-white">
                        {e.passedCourseCount}/{e.requiredCourseCount} passed
                      </div>
                      <div className="text-[11px] text-slate-500">
                        ND I: {e.nd1PassedCount ?? 0}/{e.nd1TotalCount ?? 0} · ND II: {e.nd2PassedCount ?? 0}/{e.nd2TotalCount ?? 0}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                        <CheckCircle2 className="w-3 h-3" /> {allPub ? 'All Published' : 'Pending'}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-900 border border-emerald-300 text-[10px] font-bold">
                        Eligible for ND Graduation
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openHistoryModal(r)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <History className="w-3.5 h-3.5" /> Review
                        </button>
                        {canApproveGraduationRole && (
                          <button
                            type="button"
                            onClick={() => openGradModal(r)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-bold cursor-pointer shadow-xs"
                          >
                            <UserCheck className="w-3.5 h-3.5" /> Approve Graduation
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {filteredRows.length === 0 && !loading && (
                <tr>
                  <td colSpan={9} className="px-4 py-10 text-center text-slate-500">
                    No students are currently awaiting graduation approval under the active filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* APPROVAL HISTORY VIEW */}
      {activeTab === 'APPROVAL_HISTORY' && (
        <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto">
          <table className="min-w-full text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800 uppercase text-slate-600 dark:text-slate-300">
              <tr>
                <th className="text-left px-4 py-3 font-bold">Date</th>
                <th className="text-left px-4 py-3 font-bold">Student &amp; Matric No.</th>
                <th className="text-left px-4 py-3 font-bold">Programme</th>
                <th className="text-left px-4 py-3 font-bold">Decision &amp; Transition</th>
                <th className="text-left px-4 py-3 font-bold">Session &amp; Class</th>
                <th className="text-left px-4 py-3 font-bold">Approving Officer</th>
                <th className="text-left px-4 py-3 font-bold">Remarks / Audit Reason</th>
                <th className="text-right px-4 py-3 font-bold">Inspect</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filteredApprovalHistory.map((h) => {
                const matchedRow = rows.find((r) => r.studentId === h.studentId);
                return (
                  <tr key={h.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-3 whitespace-nowrap text-slate-600 dark:text-slate-300">
                      {h.date ? new Date(h.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-bold text-slate-900 dark:text-white">{h.fullName || 'Student'}</div>
                      <div className="font-mono text-slate-500">{h.matricNumber || h.studentId}</div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-800 dark:text-slate-200">{h.programmeName || '—'}</div>
                      <div className="text-[11px] text-slate-500">{h.departmentName || ''}</div>
                    </td>
                    <td className="px-4 py-3 space-y-1">
                      <div className="font-bold text-slate-900 dark:text-white">
                        {h.fromStage ? `${STAGE_LABELS[h.fromStage] ?? h.fromStage} → ` : ''}
                        {STAGE_LABELS[h.toStage] ?? h.toStage}
                      </div>
                      <span
                        className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          h.toStage === 'GRADUATED'
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {h.decisionType}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900 dark:text-white">{h.session}</div>
                      {h.graduationClass && (
                        <div className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
                          {h.graduationClass}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 font-semibold text-slate-800 dark:text-slate-200">
                      {h.approvedBy || h.decidedBy || 'Registrar'}
                    </td>
                    <td className="px-4 py-3 max-w-xs text-slate-600 dark:text-slate-300">
                      {h.notes || h.reason || '—'}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {matchedRow && (
                        <button
                          type="button"
                          onClick={() => openHistoryModal(matchedRow)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <History className="w-3.5 h-3.5" /> Record
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {filteredApprovalHistory.length === 0 && !loading && (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                    No graduation approval history records match the active filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* GRADUATE LIST VIEW */}
      {activeTab === 'GRADUATES' && (
        <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto">
          <table className="min-w-full text-xs">
            <thead className="bg-emerald-900 text-white uppercase">
              <tr>
                <th className="text-left px-4 py-3 font-bold">Student &amp; Matric No.</th>
                <th className="text-left px-4 py-3 font-bold">Dept &amp; Programme</th>
                <th className="text-left px-4 py-3 font-bold">Qual. / Stage</th>
                <th className="text-left px-4 py-3 font-bold">Grad Session &amp; Date</th>
                <th className="text-left px-4 py-3 font-bold">Approved By</th>
                <th className="text-left px-4 py-3 font-bold">CGPA &amp; Classification</th>
                <th className="text-left px-4 py-3 font-bold">Certificate Status</th>
                <th className="text-right px-4 py-3 font-bold">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filteredRows.map((r) => {
                const gradClass = r.eligibility?.graduationClass || r.graduationClass || 'Pass';
                const gradSession = r.graduationSession || r.eligibility?.graduationSession || '—';
                const gradDate = r.graduationDate || r.eligibility?.graduationDate;
                const certStatus = r.certificateStatus || 'NOT_ISSUED';
                return (
                  <tr key={r.studentId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-3">
                      <div className="font-bold text-slate-900 dark:text-white">{r.fullName}</div>
                      <div className="font-mono text-slate-500">{r.matricNumber}</div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-800 dark:text-slate-200">{r.programmeName}</div>
                      <div className="text-[11px] text-slate-500">{r.departmentName || '—'}</div>
                    </td>
                    <td className="px-4 py-3 space-y-1">
                      <div className="font-bold text-slate-800 dark:text-slate-200">
                        {r.qualification || r.eligibility?.graduationQualification || 'ND'}
                      </div>
                      <span className="inline-flex px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                        GRADUATED
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900 dark:text-white">{gradSession}</div>
                      <div className="text-[11px] text-slate-500">
                        {gradDate ? new Date(gradDate).toLocaleDateString('en-GB') : '—'}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-slate-700 dark:text-slate-300 font-medium">
                      {r.graduationApprovedBy || r.eligibility?.graduationApprovedBy || 'Registrar'}
                    </td>
                    <td className="px-4 py-3 space-y-1 tabular-nums">
                      <div className="font-black text-emerald-800 dark:text-emerald-300">
                        {Number(r.cgpa || 0).toFixed(2)} / 5.00
                      </div>
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold ${
                          gradClass === 'Third Class'
                            ? 'bg-amber-100 text-amber-900 border border-amber-300'
                            : 'bg-emerald-100 text-emerald-900 border border-emerald-300'
                        }`}
                      >
                        <Award className="w-3 h-3" /> {gradClass}
                      </span>
                    </td>
                    <td className="px-4 py-3 space-y-1">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          certStatus === 'ISSUED_PAID'
                            ? 'bg-emerald-100 text-emerald-800'
                            : certStatus === 'ISSUED_UNPAID'
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                        }`}
                      >
                        {CERT_STATUS_LABELS[certStatus] || certStatus}
                      </span>
                      {r.certificateNumber && (
                        <div className="font-mono text-[10px] text-slate-500">{r.certificateNumber}</div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => openHistoryModal(r)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <History className="w-3.5 h-3.5" /> Assessment &amp; History
                      </button>
                    </td>
                  </tr>
                );
              })}
              {filteredRows.length === 0 && !loading && (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                    No graduated students match the active filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* NON-GRADUATING LIST VIEW */}
      {activeTab === 'NON_GRADUATING' && (
        <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto">
          <table className="min-w-full text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800 uppercase text-slate-600 dark:text-slate-300">
              <tr>
                <th className="text-left px-4 py-3 font-bold">Student &amp; Matric No.</th>
                <th className="text-left px-4 py-3 font-bold">Dept &amp; Programme</th>
                <th className="text-left px-4 py-3 font-bold">Stage &amp; Status</th>
                <th className="text-left px-4 py-3 font-bold">Compulsory Clearance</th>
                <th className="text-left px-4 py-3 font-bold">CGPA</th>
                <th className="text-left px-4 py-3 font-bold">Non-Graduating Reason(s)</th>
                <th className="text-right px-4 py-3 font-bold">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filteredRows.map((r) => {
                const e = r.eligibility;
                const reasons = r.nonGraduatingReasons || e?.nonGraduatingReasons || [];
                const advanceable = isRowAdvanceable(r);
                return (
                  <tr key={r.studentId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-3">
                      <div className="font-bold text-slate-900 dark:text-white">{r.fullName}</div>
                      <div className="font-mono text-slate-500">{r.matricNumber}</div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-800 dark:text-slate-200">{r.programmeName}</div>
                      <div className="text-[11px] text-slate-500">{r.departmentName || '—'}</div>
                    </td>
                    <td className="px-4 py-3 space-y-1">
                      <span className="inline-flex px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 font-bold">
                        {e ? (STAGE_LABELS[e.currentStage] ?? e.currentStage) : r.level}
                      </span>
                      <div className="text-[11px] text-slate-500">{e?.progressionStatus || r.academicStatus}</div>
                    </td>
                    <td className="px-4 py-3 tabular-nums">
                      {e ? (
                        <div className="space-y-0.5">
                          <div className="font-bold text-slate-900 dark:text-white">
                            {e.passedCourseCount}/{e.requiredCourseCount} passed
                          </div>
                          <div className="text-[11px] text-slate-500">
                            ND I: {e.nd1PassedCount ?? 0}/{e.nd1TotalCount ?? 0} · ND II: {e.nd2PassedCount ?? 0}/{e.nd2TotalCount ?? 0}
                          </div>
                        </div>
                      ) : '—'}
                    </td>
                    <td className="px-4 py-3 font-mono font-bold tabular-nums">
                      {Number(r.cgpa || 0).toFixed(2)}
                    </td>
                    <td className="px-4 py-3 max-w-xs space-y-1">
                      {reasons.length > 0 ? (
                        reasons.map((reason, idx) => (
                          <div
                            key={idx}
                            className={`text-[11px] px-2 py-0.5 rounded inline-block mr-1 mb-0.5 font-semibold ${
                              /failed/i.test(reason)
                                ? 'bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300'
                                : /awaiting|review/i.test(reason)
                                ? 'bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300'
                                : 'bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-300'
                            }`}
                          >
                            {reason}
                          </div>
                        ))
                      ) : (
                        <span className="text-slate-500">{e?.blockedReason || 'In progress'}</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openHistoryModal(r)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <History className="w-3.5 h-3.5" /> Inspect
                        </button>
                        {canMutateProgression && (
                          <button
                            type="button"
                            onClick={() => openAdvanceModal(r)}
                            disabled={!advanceable}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-bold hover:bg-emerald-700 disabled:opacity-40 cursor-pointer"
                          >
                            Advance <ChevronRight className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {filteredRows.length === 0 && !loading && (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                    No non-graduating students match the active filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* PROGRESSION ROSTER TABLE */}
      {activeTab === 'ROSTER' && (
        <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-50 dark:bg-slate-800 text-xs uppercase text-slate-600 dark:text-slate-300">
              <tr>
                <th className="px-3 py-3 text-center w-10">
                  {!isRegistrarReadOnly && (
                    <input
                      type="checkbox"
                      aria-label="Select all visible advanceable students"
                      checked={allVisibleSelected}
                      disabled={visibleAdvanceableIds.length === 0}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedIds((prev) => Array.from(new Set([...prev, ...visibleAdvanceableIds])));
                        } else {
                          setSelectedIds((prev) => prev.filter((id) => !visibleAdvanceableIds.includes(id)));
                        }
                      }}
                      className="h-4 w-4 rounded border-slate-300 cursor-pointer"
                    />
                  )}
                </th>
                <th className="text-left px-4 py-3 font-bold">Student</th>
                <th className="text-left px-4 py-3 font-bold">Programme</th>
                <th className="text-left px-4 py-3 font-bold">Stage</th>
                <th className="text-left px-4 py-3 font-bold">Status &amp; Class</th>
                <th className="text-left px-4 py-3 font-bold">ND I / ND II Compulsory</th>
                <th className="text-left px-4 py-3 font-bold">Grad Eligible</th>
                <th className="text-right px-4 py-3 font-bold">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredRows.map((r) => {
                const e = r.eligibility;
                const gradClass = e?.graduationClass || r.graduationClass;
                const isThirdClass = gradClass === 'Third Class';
                const advanceable = isRowAdvanceable(r);
                return (
                  <tr key={r.studentId} className="border-t border-slate-100 dark:border-slate-800">
                    <td className="px-3 py-3 text-center">
                      {!isRegistrarReadOnly && advanceable ? (
                        <input
                          type="checkbox"
                          aria-label={`Select ${r.fullName}`}
                          checked={selectedIds.includes(r.studentId)}
                          onChange={(ev) =>
                            setSelectedIds((prev) =>
                              ev.target.checked
                                ? Array.from(new Set([...prev, r.studentId]))
                                : prev.filter((id) => id !== r.studentId)
                            )
                          }
                          className="h-4 w-4 rounded border-slate-300 cursor-pointer"
                        />
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900 dark:text-white">{r.fullName}</div>
                      <div className="text-xs font-mono text-slate-500">{r.matricNumber}</div>
                    </td>
                    <td className="px-4 py-3 text-xs font-medium">{r.programmeName}</td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex px-2.5 py-1 rounded-full text-xs font-bold ${
                          e?.currentStage === 'GRADUATED'
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                            : e?.currentStage?.startsWith('EXTENSION_')
                            ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                            : 'bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-200'
                        }`}
                      >
                        {e ? (STAGE_LABELS[e.currentStage] ?? e.currentStage) : r.level}
                      </span>
                    </td>
                    <td className="px-4 py-3 space-y-1">
                      <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                        {e?.progressionStatus ?? r.academicStatus ?? '-'}
                      </div>
                      {gradClass && (
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold ${
                            isThirdClass
                              ? 'bg-amber-100 text-amber-900 border border-amber-300'
                              : 'bg-emerald-100 text-emerald-900 border border-emerald-300'
                          }`}
                        >
                          <Award className="w-3 h-3" /> {gradClass}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs tabular-nums">
                      {e ? (
                        <div className="space-y-0.5">
                          <div className="font-bold text-slate-900 dark:text-white">
                            Total: {e.passedCourseCount}/{e.requiredCourseCount}
                          </div>
                          {typeof e.nd1TotalCount === 'number' && typeof e.nd2TotalCount === 'number' && (
                            <div className="text-[11px] text-slate-500">
                              ND I: {e.nd1PassedCount ?? 0}/{e.nd1TotalCount} · ND II: {e.nd2PassedCount ?? 0}/{e.nd2TotalCount}
                            </div>
                          )}
                        </div>
                      ) : (
                        '-'
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {e ? (
                        e.eligible ? (
                          <span className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-100 text-emerald-800 text-xs font-bold">
                            <CheckCircle2 className="w-3 h-3" /> Yes
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 text-xs font-bold">
                            Outstanding ({Math.max(0, e.requiredCourseCount - e.passedCourseCount)})
                          </span>
                        )
                      ) : (
                        '-'
                      )}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <button
                          onClick={() => openHistoryModal(r)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <History className="w-3.5 h-3.5" /> History
                        </button>
                        {isRowGraduationApprovable(r) && (
                          <button
                            type="button"
                            onClick={() => openGradModal(r)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-700 text-white text-xs font-bold hover:bg-emerald-800 cursor-pointer shadow-xs"
                          >
                            <UserCheck className="w-3.5 h-3.5" /> Approve Graduation
                          </button>
                        )}
                        {canMutateProgression && (
                          <button
                            onClick={() => openAdvanceModal(r)}
                            disabled={!advanceable}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                          >
                            Advance <ChevronRight className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {filteredRows.length === 0 && !loading && (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                    No students match the active filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Individual Registrar Graduation Approval Modal */}
      {gradTarget && (
        <div className="fixed inset-0 z-[70] bg-black/50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-white dark:bg-slate-900 rounded-xl shadow-2xl max-w-lg w-full max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden border border-emerald-200 dark:border-emerald-800">
            <div className="shrink-0 flex items-center justify-between px-6 pt-5 pb-3 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <Award className="w-5 h-5 text-emerald-700" />
                <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                  Approve ND Student Graduation
                </h2>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (approvingGrad) return;
                  setGradTarget(null);
                  setGradError(null);
                }}
                className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-4 text-xs">
              <div className="p-3.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-black text-slate-900 dark:text-white">
                      {gradTarget.fullName}
                    </div>
                    <div className="font-mono text-slate-600 dark:text-slate-300">
                      {gradTarget.matricNumber}
                    </div>
                  </div>
                  <span className="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-900 border border-emerald-300 font-bold">
                    {gradTarget.projectedGraduationClass ||
                      gradTarget.eligibility?.projectedGraduationClass ||
                      'Distinction'}
                  </span>
                </div>
                <div className="text-slate-700 dark:text-slate-300">
                  {gradTarget.programmeName}
                  {gradTarget.departmentName ? ` · ${gradTarget.departmentName}` : ''}
                </div>
                {gradTarget.eligibility && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 tabular-nums">
                    <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-emerald-100 dark:border-slate-700">
                      <span className="text-[10px] uppercase text-slate-500 block font-bold">Level</span>
                      <span className="font-bold text-slate-900 dark:text-white">
                        {STAGE_LABELS[gradTarget.eligibility.currentStage] ?? gradTarget.level}
                      </span>
                    </div>
                    <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-emerald-100 dark:border-slate-700">
                      <span className="text-[10px] uppercase text-slate-500 block font-bold">CGPA</span>
                      <span className="font-black text-emerald-800 dark:text-emerald-400">
                        {Number(gradTarget.cgpa || 0).toFixed(2)} / 5.00
                      </span>
                    </div>
                    <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-emerald-100 dark:border-slate-700">
                      <span className="text-[10px] uppercase text-slate-500 block font-bold">ND I / ND II</span>
                      <span className="font-bold text-slate-900 dark:text-white">
                        {gradTarget.eligibility.nd1PassedCount ?? 0}/{gradTarget.eligibility.nd1TotalCount ?? 0} ·{' '}
                        {gradTarget.eligibility.nd2PassedCount ?? 0}/{gradTarget.eligibility.nd2TotalCount ?? 0}
                      </span>
                    </div>
                    <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-emerald-100 dark:border-slate-700">
                      <span className="text-[10px] uppercase text-slate-500 block font-bold">Results</span>
                      <span className="font-bold text-emerald-700 dark:text-emerald-400">All Published</span>
                    </div>
                  </div>
                )}
              </div>

              <p className="text-slate-600 dark:text-slate-300">
                Approving graduation transitions the student to authoritative <strong>GRADUATED</strong> status, records progression and audit history, updates Student Academic Journey, and unlocks Final Diploma Certificate issuance in Transcripts &amp; Certs (subject to payment gate).
              </p>

              <div>
                <label className="block text-xs font-bold mb-1 text-slate-700 dark:text-slate-300">
                  Graduation Academic Session
                </label>
                <input
                  type="text"
                  value={gradSessionInput}
                  onChange={(e) => {
                    setGradSessionInput(e.target.value);
                    if (gradError) setGradError(null);
                  }}
                  placeholder="e.g. 2025/2026"
                  className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 rounded-lg dark:bg-slate-800 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-bold mb-1 text-slate-700 dark:text-slate-300">
                  Registrar Remarks (Optional)
                </label>
                <textarea
                  rows={2}
                  value={gradNotesInput}
                  onChange={(e) => setGradNotesInput(e.target.value)}
                  placeholder="e.g. Cleared by Academic Board & Office of the College Registrar"
                  className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 rounded-lg dark:bg-slate-800 text-sm"
                />
              </div>

              {gradError && (
                <div
                  role="alert"
                  className="p-3 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-300 dark:border-red-800 text-red-800 dark:text-red-200 flex items-start gap-2 text-xs font-medium"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600 dark:text-red-400" />
                  <span>{gradError}</span>
                </div>
              )}
            </div>
            <div className="shrink-0 flex justify-end gap-2 px-6 py-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900">
              <button
                type="button"
                onClick={() => {
                  setGradTarget(null);
                  setGradError(null);
                }}
                disabled={approvingGrad}
                className="px-4 py-2 rounded-lg border text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleApproveGraduation}
                disabled={approvingGrad || !gradSessionInput.trim()}
                className="px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
              >
                {approvingGrad ? 'Approving Graduation...' : 'Confirm & Approve Graduation'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Batch Registrar Graduation Approval Modal */}
      {bulkGradModalOpen && (
        <div className="fixed inset-0 z-[70] bg-black/50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-white dark:bg-slate-900 rounded-xl shadow-2xl max-w-lg w-full max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden border border-emerald-200 dark:border-emerald-800">
            <div className="shrink-0 flex items-center justify-between px-6 pt-5 pb-3 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                Confirm Batch Graduation Approval ({selectedGradApprovableRows.length})
              </h2>
              <button
                type="button"
                onClick={() => setBulkGradModalOpen(false)}
                disabled={bulkGradApproving}
                className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-4 text-xs">
              <p className="text-slate-600 dark:text-slate-300">
                Each selected student will be re-validated against ND I &amp; ND II compulsory course requirements and published results before transitioning to <strong>GRADUATED</strong>.
              </p>
              <div className="max-h-40 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-800 divide-y divide-slate-200 dark:divide-slate-800">
                {selectedGradApprovableRows.map((s) => (
                  <div key={s.studentId} className="px-3 py-2 flex items-center justify-between">
                    <span className="font-semibold text-slate-900 dark:text-white">
                      {s.fullName} <span className="font-mono text-slate-500">({s.matricNumber})</span>
                    </span>
                    <span className="font-bold text-emerald-700">
                      CGPA {Number(s.cgpa || 0).toFixed(2)} · {s.projectedGraduationClass || 'Distinction'}
                    </span>
                  </div>
                ))}
              </div>
              <div>
                <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Graduation Academic Session
                </label>
                <input
                  type="text"
                  value={bulkGradSession}
                  onChange={(e) => setBulkGradSession(e.target.value)}
                  placeholder="e.g. 2025/2026"
                  className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 rounded-lg dark:bg-slate-800 text-sm"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Approval Remarks (Optional)
                </label>
                <input
                  type="text"
                  value={bulkGradNotes}
                  onChange={(e) => setBulkGradNotes(e.target.value)}
                  placeholder="e.g. Batch graduation clearance approved"
                  className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 rounded-lg dark:bg-slate-800 text-sm"
                />
              </div>
            </div>
            <div className="shrink-0 flex justify-end gap-2 px-6 py-4 border-t border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-900">
              <button
                type="button"
                onClick={() => setBulkGradModalOpen(false)}
                disabled={bulkGradApproving}
                className="px-4 py-2 rounded-lg border text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleBulkGradApproveConfirm}
                disabled={bulkGradApproving || !bulkGradSession.trim() || selectedGradApprovableRows.length === 0}
                className="px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
              >
                {bulkGradApproving
                  ? 'Approving Graduates...'
                  : `Confirm & Approve (${selectedGradApprovableRows.length})`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Individual Advance Modal */}
      {advanceTarget && (
        <div className="fixed inset-0 z-[70] bg-black/50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-white dark:bg-slate-900 rounded-xl shadow-2xl max-w-md w-full max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden border border-slate-200 dark:border-slate-800">
            <div className="shrink-0 flex items-center justify-between px-6 pt-5 pb-3 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">Advance Student Session</h2>
              <button
                type="button"
                onClick={() => {
                  setAdvanceTarget(null);
                  setAdvanceError(null);
                }}
                className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-4">
              <div className="text-sm text-slate-600 dark:text-slate-300 space-y-1.5">
                <div>
                  <strong>{advanceTarget.fullName}</strong> ({advanceTarget.matricNumber})
                </div>
                <div>
                  Current stage:{' '}
                  <strong>
                    {advanceTarget.eligibility
                      ? STAGE_LABELS[advanceTarget.eligibility.currentStage] ?? advanceTarget.eligibility.currentStage
                      : '-'}
                  </strong>
                </div>
                {advanceTarget.eligibility && (
                  <div className="text-xs text-slate-500">
                    Compulsory ND I &amp; ND II courses passed:{' '}
                    <strong>
                      {advanceTarget.eligibility.passedCourseCount}/{advanceTarget.eligibility.requiredCourseCount}
                    </strong>
                  </div>
                )}
                {advanceTarget.eligibility?.currentStage === 'EXTENSION_3' && !advanceTarget.eligibility.eligible && (
                  <div className="mt-2 p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
                    Year 3 extension completed with outstanding compulsory courses. Advancing will graduate this student with a{' '}
                    <strong>Third Class</strong> classification per institutional policy.
                  </div>
                )}
              </div>
              <div>
                <label className="block text-sm font-semibold mb-1 text-slate-700 dark:text-slate-300">
                  Target Academic Session
                </label>
                <input
                  type="text"
                  value={academicSession}
                  onChange={(e) => {
                    setAcademicSession(e.target.value);
                    if (advanceError) setAdvanceError(null);
                  }}
                  className="w-full px-3 py-2 border rounded-lg dark:bg-slate-800 dark:border-slate-700 text-sm"
                  placeholder="e.g. 2026/2027"
                />
              </div>

              {advanceError && (
                <div
                  role="alert"
                  className="p-3 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-300 dark:border-red-800 text-red-800 dark:text-red-200 flex items-start gap-2 text-xs font-medium"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600 dark:text-red-400" />
                  <span>{advanceError}</span>
                </div>
              )}
            </div>
            <div className="shrink-0 flex justify-end gap-2 px-6 py-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900">
              <button
                type="button"
                onClick={() => {
                  setAdvanceTarget(null);
                  setAdvanceError(null);
                }}
                className="px-4 py-2 rounded-lg border text-sm font-bold cursor-pointer"
                disabled={advancing}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleAdvance}
                className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-sm font-bold hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
                disabled={advancing || !academicSession.trim()}
              >
                {advancing ? 'Advancing...' : 'Confirm Advance'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Advance Confirmation Modal */}
      {bulkModalOpen && (
        <div className="fixed inset-0 z-[70] bg-black/50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-white dark:bg-slate-900 rounded-xl shadow-2xl max-w-lg w-full max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden border border-slate-200 dark:border-slate-800">
            <div className="shrink-0 flex items-center justify-between px-6 pt-5 pb-3 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                Confirm Bulk Academic Advancement ({selectedAdvanceableRows.length})
              </h2>
              <button onClick={() => setBulkModalOpen(false)} disabled={bulkAdvancing} className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-4">
              <p className="text-xs text-slate-600 dark:text-slate-300">
                Each selected student will be evaluated against official progression rules independently (promoting to ND II, Extension Year 1–3, or Graduation). Already graduated or withdrawn students are skipped automatically.
              </p>
              <div className="max-h-40 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-800 divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                {selectedAdvanceableRows.map((s) => (
                  <div key={s.studentId} className="px-3 py-2 flex items-center justify-between">
                    <span className="font-semibold text-slate-900 dark:text-white">
                      {s.fullName} <span className="font-mono text-slate-500">({s.matricNumber})</span>
                    </span>
                    <span className="font-bold text-emerald-700">
                      {s.eligibility ? STAGE_LABELS[s.eligibility.currentStage] ?? s.eligibility.currentStage : s.level}
                    </span>
                  </div>
                ))}
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Target Academic Session
                </label>
                <input
                  type="text"
                  value={bulkSession}
                  onChange={(e) => setBulkSession(e.target.value)}
                  placeholder="e.g. 2026/2027"
                  className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 rounded-lg dark:bg-slate-800 text-sm"
                />
              </div>
            </div>
            <div className="shrink-0 flex justify-end gap-2 px-6 py-4 border-t border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-900">
              <button
                type="button"
                onClick={() => setBulkModalOpen(false)}
                disabled={bulkAdvancing}
                className="px-4 py-2 rounded-lg border text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleBulkAdvanceConfirm}
                disabled={bulkAdvancing || !bulkSession.trim() || selectedAdvanceableRows.length === 0}
                className="px-4 py-2 rounded-lg bg-emerald-800 hover:bg-emerald-900 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
              >
                {bulkAdvancing ? 'Advancing Students...' : `Confirm Bulk Advance (${selectedAdvanceableRows.length})`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Assessment & Progression History Modal */}
      {historyTarget && (
        <div className="fixed inset-0 z-[70] bg-black/50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-white dark:bg-slate-900 rounded-xl shadow-2xl max-w-2xl w-full max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden border border-slate-200 dark:border-slate-800">
            <div className="shrink-0 flex items-center justify-between px-6 pt-5 pb-3 border-b border-slate-200 dark:border-slate-800">
              <div>
                <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                  Academic Assessment &amp; Progression History
                </h2>
                <p className="text-xs text-slate-500">
                  {historyTarget.student.fullName} ({historyTarget.student.matricNumber}) · {historyTarget.student.programmeName}
                </p>
              </div>
              <button onClick={() => setHistoryTarget(null)} className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-5">
              {historyTarget.student.eligibility && (
                <div className="space-y-3 text-xs">
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <div>
                      <span className="text-[10px] uppercase font-bold text-slate-500 block">Stage</span>
                      <span className="font-bold text-slate-900 dark:text-white">
                        {STAGE_LABELS[historyTarget.student.eligibility.currentStage] ?? historyTarget.student.eligibility.currentStage}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] uppercase font-bold text-slate-500 block">Compulsory Cleared</span>
                      <span className="font-bold text-slate-900 dark:text-white tabular-nums">
                        {historyTarget.student.eligibility.passedCourseCount}/{historyTarget.student.eligibility.requiredCourseCount}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] uppercase font-bold text-slate-500 block">CGPA</span>
                      <span className="font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                        {Number(historyTarget.student.cgpa || 0).toFixed(2)} / 5.00
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] uppercase font-bold text-slate-500 block">Classification</span>
                      <span className="font-bold text-slate-900 dark:text-white">
                        {historyTarget.student.eligibility.graduationClass || historyTarget.student.graduationClass || 'Pending'}
                      </span>
                    </div>
                  </div>

                  {Array.isArray(historyTarget.student.eligibility.courses) && historyTarget.student.eligibility.courses.length > 0 && (
                    <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                      <div className="px-3 py-2 bg-slate-100 dark:bg-slate-800 font-bold uppercase text-[11px] text-slate-700 dark:text-slate-300">
                        Compulsory Curriculum Audit
                      </div>
                      <div className="divide-y divide-slate-200 dark:divide-slate-800 max-h-48 overflow-y-auto">
                        {historyTarget.student.eligibility.courses.map((c) => (
                          <div key={c.courseId} className="px-3 py-2 flex items-center justify-between gap-2">
                            <div>
                              <span className="font-mono font-bold text-emerald-800 dark:text-emerald-400">{c.code}</span> — {c.title}
                              <span className="ml-2 text-[10px] text-slate-500">({c.level} · {c.semester})</span>
                            </div>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${
                                c.status === 'PASSED'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : c.status === 'FAILED'
                                  ? 'bg-red-100 text-red-800'
                                  : c.status === 'UNPUBLISHED_RESULT'
                                  ? 'bg-sky-100 text-sky-800'
                                  : 'bg-slate-100 text-slate-700'
                              }`}
                            >
                              {c.status === 'PASSED'
                                ? 'PASSED'
                                : c.status === 'FAILED'
                                ? 'FAILED'
                                : c.status === 'UNPUBLISHED_RESULT'
                                ? `PENDING (${c.latestResultStatus || 'REVIEW'})`
                                : 'NO RESULT'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div>
                <h3 className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-slate-300 mb-2">
                  Progression Timeline
                </h3>
                {historyLoading ? (
                  <p className="text-xs text-slate-500 py-6 text-center">Loading history...</p>
                ) : historyTarget.history.length === 0 ? (
                  <p className="text-xs text-slate-500 py-6 text-center">No progression transitions recorded yet.</p>
                ) : (
                  <div className="space-y-3">
                    {historyTarget.history.map((h) => (
                      <div key={h.id} className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 text-xs space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-slate-900 dark:text-white">
                            {h.fromStage ? `${STAGE_LABELS[h.fromStage] ?? h.fromStage} -> ` : ''}
                            {STAGE_LABELS[h.toStage] ?? h.toStage}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-semibold text-[11px]">
                            {h.decisionType}
                          </span>
                        </div>
                        <div className="text-slate-500">
                          Session: <strong>{h.session}</strong> · Decided by: {h.decidedBy || 'Registry'}
                        </div>
                        {h.reason && <p className="text-slate-600 dark:text-slate-300 italic">{h.reason}</p>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* HOD ADVANCEMENT REQUESTS VIEW */}
      {activeTab === 'ADVANCEMENT_REQUESTS' && canViewAdvancementRequests && (
        <div className="bg-white dark:bg-slate-900 rounded-xl border border-emerald-200 dark:border-emerald-900/60 overflow-x-auto">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/40 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-black text-slate-900 dark:text-white">
                HoD Advancement Requests &amp; Dean Approval Queue
              </h2>
              <p className="text-xs text-slate-500">
                Heads of Department initiate departmental advancement requests; the School Dean approves and automatically triggers active semester progression.
              </p>
            </div>
          </div>
          <table className="min-w-full text-xs">
            <thead className="bg-slate-100 dark:bg-slate-800 uppercase text-slate-600 dark:text-slate-300">
              <tr>
                <th className="text-left px-4 py-3 font-bold">Student &amp; Matric No.</th>
                <th className="text-left px-4 py-3 font-bold">From Level → Target Session</th>
                <th className="text-left px-4 py-3 font-bold">Initiated By</th>
                <th className="text-left px-4 py-3 font-bold">Notes</th>
                <th className="text-left px-4 py-3 font-bold">Status</th>
                <th className="text-right px-4 py-3 font-bold">Dean Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {advancementRequests.map((req) => (
                <tr key={req.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="px-4 py-3">
                    <div className="font-bold text-slate-900 dark:text-white">{req.studentName || req.studentId}</div>
                    <div className="font-mono text-slate-500">{req.matricNumber || '—'}</div>
                  </td>
                  <td className="px-4 py-3 font-semibold text-slate-800 dark:text-slate-200">
                    {req.fromLevel} → <span className="text-emerald-700 dark:text-emerald-400">{req.targetSession}</span>
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-semibold text-slate-800 dark:text-slate-200">{req.initiatedByName}</div>
                    <div className="text-[11px] text-slate-500">
                      {req.initiatedByRole} · {new Date(req.createdAt).toLocaleDateString('en-GB')}
                    </div>
                  </td>
                  <td className="px-4 py-3 max-w-xs text-slate-600 dark:text-slate-300">
                    {req.notes || '—'}
                    {req.reviewNotes && (
                      <div className="text-[11px] text-emerald-700 dark:text-emerald-400 mt-1">
                        Review: {req.reviewNotes}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        req.status === 'APPROVED'
                          ? 'bg-emerald-100 text-emerald-800'
                          : req.status === 'REJECTED'
                          ? 'bg-red-100 text-red-800'
                          : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {req.status}
                    </span>
                    {req.reviewedByName && (
                      <div className="text-[10px] text-slate-500 mt-0.5">{req.reviewedByName}</div>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {req.status === 'PENDING' && canMutateProgression ? (
                      <div className="inline-flex flex-col items-end gap-1.5">
                        <input
                          type="text"
                          value={reviewReqNotes[req.id] || ''}
                          onChange={(e) =>
                            setReviewReqNotes((prev) => ({ ...prev, [req.id]: e.target.value }))
                          }
                          placeholder="Optional approval/rejection note..."
                          className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-[11px] w-48"
                        />
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={reviewingReqId === req.id}
                            onClick={() => void handleReviewAdvancementRequest(req.id, 'APPROVE')}
                            className="px-2.5 py-1 rounded bg-emerald-700 hover:bg-emerald-800 text-white font-bold cursor-pointer disabled:opacity-50"
                          >
                            Approve &amp; Advance
                          </button>
                          <button
                            type="button"
                            disabled={reviewingReqId === req.id}
                            onClick={() => void handleReviewAdvancementRequest(req.id, 'REJECT')}
                            className="px-2.5 py-1 rounded bg-red-600 hover:bg-red-700 text-white font-bold cursor-pointer disabled:opacity-50"
                          >
                            Reject
                          </button>
                        </div>
                      </div>
                    ) : (
                      <span className="text-[11px] text-slate-400">
                        {req.status === 'PENDING' ? 'Awaiting School Dean' : 'Reviewed'}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
              {advancementRequests.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                    No HoD advancement requests submitted yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* HoD Initiate Advancement Request Modal */}
      {advReqModalOpen && (
        <div className="fixed inset-0 z-[70] bg-black/50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <form
            onSubmit={handleSubmitAdvancementRequest}
            className="bg-white dark:bg-slate-900 rounded-xl shadow-2xl max-w-md w-full border border-slate-200 dark:border-slate-800 overflow-hidden"
          >
            <div className="flex items-center justify-between px-6 pt-5 pb-3 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                Initiate HoD Advancement Request ({selectedAdvanceableRows.length})
              </h2>
              <button
                type="button"
                onClick={() => setAdvReqModalOpen(false)}
                className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="px-6 py-4 space-y-3 text-xs">
              <p className="text-slate-600 dark:text-slate-300">
                Selected departmental students will be forwarded to the School Dean for advancement authorization.
              </p>
              <div>
                <label className="block font-bold mb-1">Target Academic Session</label>
                <input
                  type="text"
                  required
                  value={advReqSession}
                  onChange={(e) => setAdvReqSession(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">HoD Recommendation Notes</label>
                <textarea
                  rows={2}
                  value={advReqNotes}
                  onChange={(e) => setAdvReqNotes(e.target.value)}
                  placeholder="e.g. Departmental board recommends advancing cleared students..."
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 px-6 py-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900">
              <button
                type="button"
                onClick={() => setAdvReqModalOpen(false)}
                disabled={advReqBusy}
                className="px-4 py-2 rounded-lg border text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={advReqBusy || !advReqSession.trim()}
                className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
              >
                {advReqBusy ? 'Submitting...' : 'Submit to School Dean'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Active Semester Switch Confirmation Modal */}
      {periodConfirmOpen && (
        <div className="fixed inset-0 z-[80] bg-black/50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-white dark:bg-slate-900 rounded-xl shadow-2xl max-w-md w-full border border-emerald-200 dark:border-emerald-800 p-6 space-y-4">
            <h2 className="text-base font-black text-slate-900 dark:text-white">
              Confirm Active Academic Period Switch
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Are you sure you want to switch the single institutional active period from{' '}
              <strong>
                {settings?.currentSession || '2026/2027'} · {settings?.currentSemester || 'First Semester'}
              </strong>{' '}
              to{' '}
              <strong className="text-emerald-700 dark:text-emerald-400">
                {periodSession.trim()} · {periodSemester}
              </strong>
              ? This immediately updates Student Course Registration and all portal period banners.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPeriodConfirmOpen(false)}
                disabled={periodSaving}
                className="px-4 py-2 rounded-lg border text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void confirmSaveActivePeriod()}
                disabled={periodSaving}
                className="px-4 py-2 rounded-lg bg-emerald-800 hover:bg-emerald-900 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
              >
                {periodSaving ? 'Switching...' : 'Confirm Switch'}
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div
          className={`fixed bottom-4 right-4 z-50 max-w-md px-4 py-3 rounded-lg shadow-lg text-sm font-medium ${
            toast.kind === 'ok' ? 'bg-emerald-600 text-white' : 'bg-red-600 text-white'
          }`}
        >
          {toast.message}
        </div>
      )}
    </div>
  );
};
