import React, { lazy, Suspense, useState, useEffect, useMemo } from 'react';
import { useAuth } from '../context/AuthContext';
import { useAppDialog } from '../components/DialogProvider';
import { canAccessAdminTab } from '../utils/roleAccess';
import { ProgressionDashboard } from './ProgressionDashboard';
import { api, type FeeCatalogItem, type ProgramFeeSchedule, type ProgramFeeScheduleItem } from '../services/api';
import {
  AuditLog,
  Course,
  Department,
  Programme,
  ProgrammeAcademicStructure,
  School,
  Student,
  AdmissionApplication,
  CourseRegistration,
  FeeSchedule,
  Invoice,
  PaymentTransaction,
  AssessmentResult,
  ResultComplaint,
  AdvancementRequest,
  IssuedDocument,
  AttendanceSession,
  SupportTicket,
  User,
  UserRole,
  FeeWaiver,
  StudentFeeSummary,
} from '../types';
import { matchesWildcard } from '../utils/wildcard';
import { getCrudResultSearchValues, resolveCrudResultDisplay } from '../utils/resultDisplay';
import { readImageFileAsDataUrl } from '../utils/imageUpload';
import { WildcardFilterBar } from '../components/WildcardFilterBar';
import { ContentManagementModule } from '../components/ContentManagementModule';
import { DocumentStudio } from '../components/DocumentStudio';
const AdminAnalyticsCharts = lazy(() => import('../components/AdminAnalyticsCharts'));
import {
  Shield,
  Settings,
  Users,
  BookOpen,
  Award,
  Wallet,
  Activity,
  Plus,
  Lock,
  Unlock,
  CheckCircle,
  XCircle,
  RefreshCw,
  Layers,
  GraduationCap,
  UserCheck,
  ClipboardCheck,
  FileText,
  Database,
  Trash2,
  Edit,
  Upload,
  Menu,
  X,
  Printer,
  CheckCheck,
  Eye,
  AlertTriangle,
  Tag,
  Building2,
  MessageSquare,
  ChevronRight,
} from 'lucide-react';

interface Props {
  onOpenPrintModal: (type: any, data: any) => void;
  onOpenPageBuilder?: () => void;
  initialSection?: string;
}

type AdminTab =
  | 'analytics'
  | 'registrar_academics'
  | 'dean_portal'
  | 'hod_allocation'
  | 'exam_approvals'
  | 'complaints'
  | 'registrar_docs'
  | 'progression'
  | 'finance'
  | 'global_crud'
  | 'users'
  | 'settings'
  | 'cms'
  | 'document_studio'
  | 'audit';

type CrudEntity =
  | 'users'
  | 'students'
  | 'applications'

  | 'registrations'
  | 'results'
  | 'feeSchedules'
  | 'invoices'
  | 'documents'
  | 'attendance'
  | 'tickets';

const normalizeCourseLevel = (value?: string) => {
  const normalized = String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return normalized
    .replace(/^NDI$/, 'ND1')
    .replace(/^NDII$/, 'ND2')
    .replace(/^HNDI$/, 'HND1')
    .replace(/^HNDII$/, 'HND2');
};

const normalizeCourseSemester = (value?: string) =>
  String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');

const isPlaceholderCourseTitle = (title?: string) => {
  const clean = String(title || '').trim();
  if (clean.length < 4) return true;
  if (/^(FS|SS)\s+Course(\s*\d+)?$/i.test(clean)) return true;
  if (/^ECASTI[A-Z0-9_-]*$/i.test(clean)) return true;
  if (/(^|\s)(TBD|TBA|Untitled)(\s|$)/i.test(clean) || /^Course\s*\d+$/i.test(clean)) return true;
  return false;
};

const ALL_OFFICIAL_ROLES: UserRole[] = [
  'SUPER_ADMIN',
  'INSTITUTION_ADMIN',
  'RECTOR',
  'REGISTRAR',
  'DEAN',
  'ADMISSIONS_OFFICER',
  'HOD',
  'EXAM_OFFICER',
  'LECTURER',
  'BURSAR',
  'STUDENT',
  'APPLICANT',
];

const previewResultGrade = (totalScore: number) => {
  if (totalScore >= 70) return { grade: 'A', gradePoint: 5.0 };
  if (totalScore >= 60) return { grade: 'B', gradePoint: 4.0 };
  if (totalScore >= 50) return { grade: 'C', gradePoint: 3.0 };
  if (totalScore >= 45) return { grade: 'D', gradePoint: 2.0 };
  if (totalScore >= 40) return { grade: 'E', gradePoint: 1.0 };
  return { grade: 'F', gradePoint: 0.0 };
};

const parseStrictScoreInput = (raw: string): number => {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return Number.NaN;
  return Number(trimmed);
};

const ROLE_DEFAULT_TAB: Record<string, AdminTab> = {
  DEAN: 'dean_portal',
  HOD: 'hod_allocation',
  EXAM_OFFICER: 'exam_approvals',
  REGISTRAR: 'registrar_academics',
  BURSAR: 'finance',
  SUPER_ADMIN: 'analytics',
  INSTITUTION_ADMIN: 'analytics',
  RECTOR: 'analytics',
};

export const AdminPortal: React.FC<Props> = ({ onOpenPrintModal, onOpenPageBuilder, initialSection }) => {
  const { user, settings, pageContent, refreshSettings, actAsUser } = useAuth();
  const { showConfirm } = useAppDialog();
  const [activeSubTab, setActiveSubTab] = useState<AdminTab>(() => {
    if (initialSection && user?.role && canAccessAdminTab(user.role, initialSection)) {
      return initialSection as AdminTab;
    }
    return (user?.role && ROLE_DEFAULT_TAB[user.role]) || 'analytics';
  });
  const [sidebarOpenMobile, setSidebarOpenMobile] = useState(false);

  // Core data states
  const [stats, setStats] = useState<any>(null);
  const [usersList, setUsersList] = useState<User[]>([]);
  const [lecturers, setLecturers] = useState<User[]>([]);
  const [schools, setSchools] = useState<School[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [programmes, setProgrammes] = useState<Programme[]>([]);
  const [courses, setCourses] = useState<Course[]>([]);
  const [complaints, setComplaints] = useState<ResultComplaint[]>([]);
  const [advancementRequests, setAdvancementRequests] = useState<AdvancementRequest[]>([]);
  const [students, setStudents] = useState<Student[]>([]);
  const [applications, setApplications] = useState<AdmissionApplication[]>([]);
  const [registrations, setRegistrations] = useState<CourseRegistration[]>([]);
  const [results, setResults] = useState<AssessmentResult[]>([]);
  const [issuedDocs, setIssuedDocs] = useState<IssuedDocument[]>([]);
  const [feeSchedules, setFeeSchedules] = useState<FeeSchedule[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [payments, setPayments] = useState<PaymentTransaction[]>([]);
  const [attendance, setAttendance] = useState<AttendanceSession[]>([]);
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);

  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);

  const [editingPaymentReceipt, setEditingPaymentReceipt] = useState<{
    payment: any;
    studentName: string;
    matricNumber: string;
    feeDescription: string;
    payerName: string;
    reason: string;
  } | null>(null);

  const [receiptEditBusy, setReceiptEditBusy] = useState(false);

  const notify = (text: string, type: 'success' | 'error' = 'success') => {
    setFeedback({ type, text });
    setTimeout(() => setFeedback(null), 4000);
  };

  useEffect(() => {
    if (initialSection && user?.role && canAccessAdminTab(user.role, initialSection)) {
      setActiveSubTab(initialSection as AdminTab);
    } else if (user?.role && ROLE_DEFAULT_TAB[user.role]) {
      setActiveSubTab(ROLE_DEFAULT_TAB[user.role]);
    }
  }, [user?.role, initialSection]);

  // Settings form
  const [settingsForm, setSettingsForm] = useState({
    institutionName: settings?.institutionName || '',
    shortName: settings?.shortName || '',
    motto: settings?.motto || '',
    currentSession: settings?.currentSession || '2025/2026',
    currentSemester: settings?.currentSemester || 'First Semester',
    admissionsOpen: settings?.admissionsOpen ?? true,
    courseRegistrationOpen: settings?.courseRegistrationOpen ?? true,
    feePaymentRequiredForReg: settings?.feePaymentRequiredForReg ?? false,
    caMaxMarks: settings?.caMaxMarks || 40,
    examMaxMarks: settings?.examMaxMarks || 60,
    contactEmail: settings?.contactEmail || '',
    contactPhone: settings?.contactPhone || '',
    address: settings?.address || '',
    logoUrl: settings?.logoUrl || '',
    schoolStampUrl: settings?.schoolStampUrl || '',
    registrarSignatureUrl: settings?.registrarSignatureUrl || '',
    rectorSignatureUrl: settings?.rectorSignatureUrl || '',
    bursarSignatureUrl: settings?.bursarSignatureUrl || '',
  });

  useEffect(() => {
    if (settings) {
      setSettingsForm({
        institutionName: settings.institutionName || '',
        shortName: settings.shortName || '',
        motto: settings.motto || '',
        currentSession: settings.currentSession || '2025/2026',
        currentSemester: settings.currentSemester || 'First Semester',
        admissionsOpen: settings.admissionsOpen ?? true,
        courseRegistrationOpen: settings.courseRegistrationOpen ?? true,
        feePaymentRequiredForReg: settings.feePaymentRequiredForReg ?? false,
        caMaxMarks: settings.caMaxMarks || 40,
        examMaxMarks: settings.examMaxMarks || 60,
        contactEmail: settings.contactEmail || '',
        contactPhone: settings.contactPhone || '',
        address: settings.address || '',
        logoUrl: settings.logoUrl || '',
        schoolStampUrl: settings.schoolStampUrl || '',
        registrarSignatureUrl: settings.registrarSignatureUrl || '',
        rectorSignatureUrl: settings.rectorSignatureUrl || '',
        bursarSignatureUrl: settings.bursarSignatureUrl || '',
      });
    }
  }, [settings]);

  // Tab-specific filters
  const [acadQuery, setAcadQuery] = useState('');
  const [acadSchoolFilter, setAcadSchoolFilter] = useState('');
  const [acadDeptFilter, setAcadDeptFilter] = useState('');
  const [acadProgFilter, setAcadProgFilter] = useState('');
  const [acadLevelFilter, setAcadLevelFilter] = useState('');

  // Result Complaints filters & resolution state
  const [complaintQuery, setComplaintQuery] = useState('');
  const [complaintStatusFilter, setComplaintStatusFilter] = useState('');
  const [complaintNotesById, setComplaintNotesById] = useState<Record<string, string>>({});
  const [complaintBusyId, setComplaintBusyId] = useState<string | null>(null);

  // Course Registration Report modal
  const [courseReportModal, setCourseReportModal] = useState<{
    course: Course;
    session: string;
    semester: string;
    registeredStudents: any[];
    notRegisteredStudents: any[];
  } | null>(null);
  const [courseReportLoading, setCourseReportLoading] = useState(false);
  const [courseReportTab, setCourseReportTab] = useState<'REGISTERED' | 'NOT_REGISTERED'>('REGISTERED');

  const [hodQuery, setHodQuery] = useState('');
  const [hodDeptFilter, setHodDeptFilter] = useState('');
  const [hodLecturerSelection, setHodLecturerSelection] = useState<Record<string, string>>({});

  const [examRegQuery, setExamRegQuery] = useState('');
  const [examRegStatusFilter, setExamRegStatusFilter] = useState('');
  const [selectedRegistrationIds, setSelectedRegistrationIds] = useState<string[]>([]);
  const [reviewRegistration, setReviewRegistration] = useState<CourseRegistration | null>(null);
  const [editingRegistrationCourseId, setEditingRegistrationCourseId] = useState<string | null>(null);
  const [replacementRegistrationCourseId, setReplacementRegistrationCourseId] = useState('');
  const [registrationCourseBusy, setRegistrationCourseBusy] = useState(false);
  const [examResQuery, setExamResQuery] = useState('');
  const [examResCourseFilter, setExamResCourseFilter] = useState('');
  const [examResStatusFilter, setExamResStatusFilter] = useState('');
  const [publishingResults, setPublishingResults] = useState(false);
  const [selectedHodResultIds, setSelectedHodResultIds] = useState<string[]>([]);
  const [selectedExamOfficerResultIds, setSelectedExamOfficerResultIds] = useState<string[]>([]);
  const [approvingHodResults, setApprovingHodResults] = useState(false);
  const [clearResultsStudentId, setClearResultsStudentId] = useState('');
  const [confirmClearStudentResults, setConfirmClearStudentResults] = useState(false);
  const [clearingStudentResults, setClearingStudentResults] = useState(false);

  // Registration Rejection Modal
  const [rejectRegModal, setRejectRegModal] = useState<CourseRegistration | null>(null);
  const [rejectRegComment, setRejectRegComment] = useState('');
  const [rejectRegBusy, setRejectRegBusy] = useState(false);

  // Result Review & Moderation Modal (Gate 1 & Gate 2)
  const [reviewResultModal, setReviewResultModal] = useState<AssessmentResult | null>(null);
  const [resultActionComment, setResultActionComment] = useState('');
  const [resultModCa, setResultModCa] = useState('');
  const [resultModExam, setResultModExam] = useState('');
  const [resultModBusy, setResultModBusy] = useState(false);

  // Super Admin Score Override Modal (including Published results)
  const [overrideResultTarget, setOverrideResultTarget] = useState<AssessmentResult | null>(null);
  const [overrideCaScore, setOverrideCaScore] = useState('');
  const [overrideExamScore, setOverrideExamScore] = useState('');
  const [overrideReason, setOverrideReason] = useState('');
  const [overrideConfirmPublished, setOverrideConfirmPublished] = useState(false);
  const [overrideBusy, setOverrideBusy] = useState(false);
  const [overrideError, setOverrideError] = useState<string | null>(null);

  // Super Admin Role Change Confirmation Modal
  const [roleChangeTarget, setRoleChangeTarget] = useState<{ user: User; newRole: UserRole } | null>(null);
  const [roleChangeBusy, setRoleChangeBusy] = useState(false);

  const [docQuery, setDocQuery] = useState('');
  const [docTypeFilter, setDocTypeFilter] = useState('');
  const [docForm, setDocForm] = useState({
    studentId: '',
    type: 'TRANSCRIPT' as 'TRANSCRIPT' | 'FINAL_CERTIFICATE' | 'STATEMENT_OF_RESULT',
    classification: '',
    remarks: '',
  });
  const [docEligibility, setDocEligibility] = useState<any>(null);
  const [docEligibilityLoading, setDocEligibilityLoading] = useState(false);
  const [docGenerating, setDocGenerating] = useState(false);
  const [docFeedback, setDocFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
    blockingItems?: any[];
    pendingVerificationItems?: any[];
  } | null>(null);

  const [financeQuery, setFinanceQuery] = useState('');
  const [financeSubView, setFinanceSubView] = useState<'schedules' | 'invoices' | 'payments' | 'waivers' | 'new_catalog' | 'new_schedules' | 'admission_retries'>('schedules');
  const [feeWaivers, setFeeWaivers] = useState<FeeWaiver[]>([]);
  const [ledgerStudentId, setLedgerStudentId] = useState('');
  const [selectedStudentLedger, setSelectedStudentLedger] = useState<StudentFeeSummary | null>(null);
  const [waiverForm, setWaiverForm] = useState({ feeItemId: '', amount: '', reason: '' });
  const [waiverBusy, setWaiverBusy] = useState(false);
  const [feeStatusForm, setFeeStatusForm] = useState({
    feeItemId: '',
    status: 'PAID' as 'PAID' | 'UNPAID',
    reason: '',
  });
  const [feeStatusBusy, setFeeStatusBusy] = useState(false);

  // Separate state for the new PostgreSQL fee-management module.
  const [newFeeCatalog, setNewFeeCatalog] = useState<FeeCatalogItem[]>([]);
  const [newFeeDesignations, setNewFeeDesignations] = useState<Array<{
    code: string;
    displayName: string;
    description?: string | null;
    workflowType?: string | null;
    amount?: number | null;
    isActive: boolean;
    isSystem: boolean;
  }>>([]);
  const [workflowAssignments, setWorkflowAssignments] = useState<Array<{
    id: string;
    workflowKey: string;
    contextKey: string;
    feeCatalogItemId: string | null;
    isActive: boolean;
    feeItem: { id: string; name: string; amount: number; isActive: boolean } | null;
  }>>([]);
  const [workflowKeyOptions, setWorkflowKeyOptions] = useState<Array<{
    id: string;
    workflowKey: string;
    contextKey: string;
    isActive: boolean;
    createdAt: string;
    updatedAt: string;
  }>>([]);

  const [workflowKeyOptionForm, setWorkflowKeyOptionForm] = useState({
    workflowKey: '',
    contextKey: '',
  });
  const [editingWorkflowKeyOptionId, setEditingWorkflowKeyOptionId] = useState<string | null>(null);
  const [workflowKeyOptionError, setWorkflowKeyOptionError] = useState('');
  const [workflowForm, setWorkflowForm] = useState({
    workflowKey: '',
    contextKey: '',
    feeCatalogItemId: '',
    isActive: true,
  });
  const [editingWorkflowAssignmentId, setEditingWorkflowAssignmentId] = useState<string | null>(null);

  const [workflowAssignmentBusy, setWorkflowAssignmentBusy] = useState(false);
  const [designationForm, setDesignationForm] = useState({
    code: '',
    displayName: '',
    description: '',
    amount: '',
  });
  const [designationEditingCode, setDesignationEditingCode] = useState<string | null>(null);
  const [newFeeSchedules, setNewFeeSchedules] = useState<ProgramFeeSchedule[]>([]);
  const [newFeeAssignmentPreview, setNewFeeAssignmentPreview] = useState<Record<string, Array<{ scheduleId: string; programmeName: string; session: string; level: string; status: string }>>>({});
  const [selectedNewSchedule, setSelectedNewSchedule] = useState<ProgramFeeSchedule | null>(null);
  const [selectedNewScheduleItems, setSelectedNewScheduleItems] = useState<ProgramFeeScheduleItem[]>([]);
  const [newFeeBusy, setNewFeeBusy] = useState(false);
  const [newFeeError, setNewFeeError] = useState('');
  const [newFeeScopeNotice, setNewFeeScopeNotice] = useState('');

  const [newFeeEditingId, setNewFeeEditingId] = useState<string | null>(null);
  const [newFeeEditingCode, setNewFeeEditingCode] = useState<string | null>(null);
  const getFeeLevelsForProgramme = (programme?: Programme | null): string[] => {
    switch (programme?.qualification) {
      case 'ND': return ['ND I', 'ND II'];
      case 'HND': return ['HND I', 'HND II'];
      case 'Certificate': return [];
      case 'Basic': return ['Basic I'];
      default: return [];
    }
  };
  const [newFeeForm, setNewFeeForm] = useState({
    name: '',
    amount: '0',
    feeType: 'PER_SESSION' as 'ONE_TIME' | 'PER_SESSION',
    category: 'COMPULSORY' as 'COMPULSORY' | 'OPTIONAL',
    description: '',
    feeCode: '' as string,
    chargeMode: 'ACADEMIC' as '' | 'ACADEMIC' | 'ON_REQUEST',
    scope: 'PROGRAMME_LEVEL' as 'GENERAL' | 'PROGRAMME' | 'PROGRAMME_LEVEL',
    programmeId: '',
    level: 'ND I',
    session: settingsForm.currentSession || '2026/2027',
  });

  const [newScheduleForm, setNewScheduleForm] = useState({
    programmeId: '',
    session: settingsForm.currentSession || '2025/2026',
    level: 'ND I',
  });
  const [editingNewScheduleId, setEditingNewScheduleId] = useState<string | null>(null);
  const [editNewScheduleForm, setEditNewScheduleForm] = useState({
    programmeId: '',
    session: '',
    level: 'ND I',
  });

  const [newScheduleItemForm, setNewScheduleItemForm] = useState({
    feeCatalogItemId: '',
    allocationPriority: '100',
  });
  const [editingNewScheduleItemId, setEditingNewScheduleItemId] = useState<string | null>(null);
  const [editingNewScheduleItemForm, setEditingNewScheduleItemForm] = useState({
    allocationPriority: '100',
  });
  const [admissionRetryItems, setAdmissionRetryItems] = useState<Array<{
    applicationId: string;
    studentId: string;
    programmeId: string;
    academicSession: string;
    level: string;
    status: 'PENDING' | 'FAILED';
    attempts: number;
    lastError: string | null;
    activatedAt: string;
  }>>([]);
  const [admissionRetryBusy, setAdmissionRetryBusy] = useState(false);
  const [admissionRetryingId, setAdmissionRetryingId] = useState<string | null>(null);
  const [admissionRetryError, setAdmissionRetryError] = useState('');
  const [usersQuery, setUsersQuery] = useState('');
  const [usersRoleFilter, setUsersRoleFilter] = useState('');
  const [auditQuery, setAuditQuery] = useState('');

  // School, Department, Programme & Course Modals
  const [schoolModalOpen, setSchoolModalOpen] = useState(false);
  const [editingSchoolId, setEditingSchoolId] = useState<string | null>(null);
  const [schoolForm, setSchoolForm] = useState({
    code: '',
    name: '',
    description: '',
    deanUserId: '',
    isActive: true,
  });

  const [deptModalOpen, setDeptModalOpen] = useState(false);
  const [editingDeptId, setEditingDeptId] = useState<string | null>(null);
  const [deptForm, setDeptForm] = useState({
    schoolId: 'sch-agric',
    code: '',
    name: '',
    description: '',
  });

  const [progModalOpen, setProgModalOpen] = useState(false);
  const [editingProgId, setEditingProgId] = useState<string | null>(null);
  const [progForm, setProgForm] = useState({
    departmentId: 'dept-agric',
    code: '',
    name: '',
    qualification: 'ND' as Programme['qualification'],
    durationYears: 2,
    description: '',
    requirementsText: '5 Credits in SSCE/WAEC/NECO including English & Mathematics',
  });

  const [academicStructureForm, setAcademicStructureForm] = useState<ProgrammeAcademicStructure>({
    stages: [
      { code: 'STAGE-1', label: 'Stage 1', yearIndex: 1, periods: [{ code: 'P1', label: 'Period 1' }, { code: 'P2', label: 'Period 2' }] },
      { code: 'STAGE-2', label: 'Stage 2', yearIndex: 2, periods: [{ code: 'P1', label: 'Period 1' }, { code: 'P2', label: 'Period 2' }] },
    ],
  });
  const [courseModalOpen, setCourseModalOpen] = useState(false);
  const [editingCourseId, setEditingCourseId] = useState<string | null>(null);
  const [courseForm, setCourseForm] = useState({
    code: '',
    title: '',
    creditUnits: 3,
    departmentId: 'dept-agric',
    programmeId: '',
    level: 'ND I',
    semester: 'First Semester' as Course['semester'],
    lecturerId: '',
    lecturerName: '',
    isCompulsory: true,
  });

  // User modal
  const [showUserModal, setShowUserModal] = useState(false);
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [userForm, setUserForm] = useState({
    email: '',
    password: '',
    fullName: '',
    role: 'LECTURER' as User['role'],
    phone: '',
    departmentId: '',
  });

  // Finance modals
  const [feeModalOpen, setFeeModalOpen] = useState(false);
  const [editingFeeId, setEditingFeeId] = useState<string | null>(null);
  const [feeForm, setFeeForm] = useState({
    title: '',
    category: 'Tuition',
    programmeId: '',
    level: 'ND I',
    session: '2025/2026',
    amount: 45000,
  });
  const [invoiceModalOpen, setInvoiceModalOpen] = useState(false);
  const [invoiceForm, setInvoiceForm] = useState({
    studentId: '',
    title: '',
    amount: 25000,
    session: '2025/2026',
    dueDate: '2026-06-30',
  });

  // Super Admin Global CRUD State
  const [crudEntity, setCrudEntity] = useState<CrudEntity>('students');
  const [crudQuery, setCrudQuery] = useState('');
  const [crudModalOpen, setCrudModalOpen] = useState(false);
  const [crudMode, setCrudMode] = useState<'create' | 'edit'>('edit');
  const [crudDraft, setCrudDraft] = useState<Record<string, any>>({});

  const loadData = async () => {
    setLoading(true);
    try {
      const [
        statsRes,
        schoolsRes,
        deptsRes,
        progsRes,
        coursesRes,
        lectRes,
        feeRes,
      ] = await Promise.all([
        api.getDashboardStats().catch(() => ({ success: false, stats: null })),
        api.getSchools().catch(() => ({ success: false, schools: [] })),
        api.getDepartments().catch(() => ({ success: false, departments: [] })),
        api.getProgrammes().catch(() => ({ success: false, programmes: [] })),
        api.getCourses().catch(() => ({ success: false, courses: [] })),
        api.getLecturers().catch(() => ({ success: false, lecturers: [] })),
        api.getFeeSchedules().catch(() => ({ success: false, feeSchedules: [] })),
      ]);

      if (statsRes.success && statsRes.stats) setStats(statsRes.stats);
      if (schoolsRes.success && schoolsRes.schools) setSchools(schoolsRes.schools);
      if (deptsRes.success && deptsRes.departments) setDepartments(deptsRes.departments);
      if (progsRes.success && progsRes.programmes) setProgrammes(progsRes.programmes);
      if (coursesRes.success && coursesRes.courses) setCourses(coursesRes.courses);
      if (lectRes.success && lectRes.lecturers) setLecturers(lectRes.lecturers);
      if (feeRes.success && feeRes.feeSchedules) setFeeSchedules(feeRes.feeSchedules);

      const [
        stdRes,
        regRes,
        resRes,
        docRes,
        invRes,
        attRes,
        tktRes,
      ] = await Promise.all([
        api.getStudents().catch(() => ({ success: false, students: [] })),
        api.getRegistrations().catch(() => ({ success: false, registrations: [] })),
        api.getResults().catch(() => ({ success: false, results: [] })),
        api.getIssuedDocuments().catch(() => ({ success: false, documents: [] })),
        api.getInvoices().catch(() => ({ success: false, invoices: [] })),
        api.getAttendance().catch(() => ({ success: false, attendance: [] })),
        api.getSupportTickets().catch(() => ({ success: false, tickets: [] })),
      ]);

      if (stdRes.success && stdRes.students) {
        setStudents(stdRes.students);
        if (!docForm.studentId && stdRes.students[0]) {
          setDocForm((prev) => ({ ...prev, studentId: stdRes.students[0].id }));
        }
      }
      if (regRes.success && regRes.registrations) setRegistrations(regRes.registrations);
      if (resRes.success && resRes.results) setResults(resRes.results);
      if (docRes.success && docRes.documents) setIssuedDocs(docRes.documents);
      if (invRes.success && invRes.invoices) setInvoices(invRes.invoices);
      if (attRes.success && attRes.attendance) setAttendance(attRes.attendance);
      if (tktRes.success && tktRes.tickets) setTickets(tktRes.tickets);

      if (user && ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'DEAN', 'HOD', 'EXAM_OFFICER'].includes(user.role)) {
        const cmpRes = await api.getResultComplaints().catch(() => ({ success: false, complaints: [] }));
        if (cmpRes.success && cmpRes.complaints) setComplaints(cmpRes.complaints);
      }

      if (user && ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'DEAN', 'HOD'].includes(user.role)) {
        const advRes = await api.getAdvancementRequests().catch(() => ({ success: false, requests: [] }));
        if (advRes.success && advRes.requests) setAdvancementRequests(advRes.requests);
      }

      if (user && ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR'].includes(user.role)) {
        const [uRes, aRes, appRes] = await Promise.all([
          api.getUsers().catch(() => ({ success: false, users: [] })),
          api.getAuditLogs({ limit: 80 }).catch(() => ({ success: false, logs: [] })),
          api.getApplications().catch(() => ({ success: false, applications: [] })),
        ]);
        if (uRes.success && uRes.users) {
          setUsersList(uRes.users);
          if (!lectRes.success || !lectRes.lecturers || lectRes.lecturers.length === 0) {
            setLecturers(uRes.users.filter((u: User) => u.role === 'LECTURER' && u.isActive !== false));
          }
        }
        if (aRes.success && aRes.logs) setAuditLogs(aRes.logs);
        if (appRes.success && appRes.applications) setApplications(appRes.applications);
      }

      if (user && ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'BURSAR', 'RECTOR'].includes(user.role)) {
        const [pRes, wRes] = await Promise.all([
          api.getPayments().catch(() => ({ success: false, payments: [] })),
          api.getFeeWaivers().catch(() => ({ success: false, waivers: [] })),
        ]);
        if (pRes.success && pRes.payments) setPayments(pRes.payments);
        if (wRes.success && wRes.waivers) setFeeWaivers(wRes.waivers);
      }
    } catch (err: any) {
      notify(err.message || 'Failed to load management data', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [user?.id, user?.role]);

  useEffect(() => {
    if (activeSubTab !== 'registrar_docs') return;
    let cancelled = false;
    api
      .getStudents()
      .then((res) => {
        if (!cancelled && res.success && res.students) {
          setStudents(res.students);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeSubTab]);

  useEffect(() => {
    if (activeSubTab !== 'registrar_docs' || !docForm.studentId) {
      setDocEligibility(null);
      return;
    }
    let cancelled = false;
    setDocEligibilityLoading(true);
    api
      .getDocumentEligibility(docForm.studentId, docForm.type)
      .then((res) => {
        if (!cancelled && res.success) {
          setDocEligibility(res);
        }
      })
      .catch(() => {
        if (!cancelled) setDocEligibility(null);
      })
      .finally(() => {
        if (!cancelled) setDocEligibilityLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSubTab, docForm.studentId, docForm.type, issuedDocs.length]);

  // Role permission helper for sidebar visibility
  const role = user?.role || 'UNKNOWN';
  const safeActiveSubTab = canAccessAdminTab(role, activeSubTab)
    ? activeSubTab
    : (ROLE_DEFAULT_TAB[role] || 'analytics');
  const canManageAdmissionFeeActivations = [
    'SUPER_ADMIN',
    'INSTITUTION_ADMIN',
    'RECTOR',
    'REGISTRAR',
    'ADMISSIONS_OFFICER',
  ].includes(role);
  const isSuperAdmin = ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR'].includes(role);
  const isExactSuperAdmin = role === 'SUPER_ADMIN';

  const sidebarGroups: Array<{
    group: string;
    items: Array<{ id: AdminTab; label: string; icon: React.ReactNode; roles: string[] }>;
  }> = [
    {
      group: 'Overview',
      items: [
        {
          id: 'analytics',
          label: 'Executive Analytics',
          icon: <Activity className="w-4 h-4" />,
          roles: ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR'],
        },
      ],
    },
    {
      group: 'Academic Workflow',
      items: [
        {
          id: 'dean_portal',
          label: 'Dean: School & Progression',
          icon: <Building2 className="w-4 h-4" />,
          roles: ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'DEAN'],
        },
        {
          id: 'registrar_academics',
          label: 'Schools, Depts, Progs & Courses',
          icon: <GraduationCap className="w-4 h-4" />,
          roles: ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'REGISTRAR'],
        },
        {
          id: 'hod_allocation',
          label: 'HOD: Courses & Lecturer Allocation',
          icon: <UserCheck className="w-4 h-4" />,
          roles: ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'HOD'],
        },
        {
          id: 'exam_approvals',
          label: user?.role === 'HOD' ? 'Course Reg. and Results Approvals' : user?.role === 'EXAM_OFFICER' ? 'Result Moderation & Publishing' : 'Academic Approvals',
          icon: <ClipboardCheck className="w-4 h-4" />,
          roles: ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'HOD', 'EXAM_OFFICER'],
        },
        {
          id: 'complaints',
          label: 'Result Complaints',
          icon: <MessageSquare className="w-4 h-4" />,
          roles: ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'DEAN', 'HOD', 'EXAM_OFFICER'],
        },
      ],
    },
    {
      group: 'Registry & Bursary',
      items: [
        {
          id: 'registrar_docs',
          label: 'Registrar: Transcripts & Certs',
          icon: <FileText className="w-4 h-4" />,
          roles: ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'REGISTRAR'],
        },
        {
          id: 'progression',
          label: role === 'REGISTRAR' ? 'Academic Progression (View)' : 'Academic Progression & Graduation',
          icon: <GraduationCap className="w-4 h-4" />,
          roles: ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'DEAN', 'HOD', 'REGISTRAR'],
        },
        {
          id: 'finance',
          label: 'Bursary & Fee Ledger',
          icon: <Wallet className="w-4 h-4" />,
          roles: ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'BURSAR'],
        },
      ],
    },
    {
      group: 'System Control',
      items: [
        {
          id: 'global_crud',
          label: 'Super Admin Global CRUD',
          icon: <Database className="w-4 h-4" />,
          roles: ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR'],
        },
        {
          id: 'users',
          label: 'Users & RBAC',
          icon: <Users className="w-4 h-4" />,
          roles: ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR'],
        },
        {
          id: 'settings',
          label: 'Branding, Stamp & Rules',
          icon: <Settings className="w-4 h-4" />,
          roles: ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR'],
        },
        {
          id: 'cms',
          label: 'CMS & Portal Rules',
          icon: <Layers className="w-4 h-4" />,
          roles: ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR'],
        },
        {
          id: 'document_studio',
          label: 'Document Studio',
          icon: <FileText className="w-4 h-4" />,
          roles: ['SUPER_ADMIN'],
        },
        {
          id: 'audit',
          label: 'Security Audit Trail',
          icon: <Shield className="w-4 h-4" />,
          roles: ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR'],
        },
      ],
    },
  ];

  // ==================== HANDLERS ====================

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      const res = await api.updateSettings(settingsForm);
      if (res.success) {
        await refreshSettings();
        notify('Institution branding, stamp, signatures, and academic rules updated.');
      }
    } catch (err: any) {
      notify(err.message || 'Failed to update settings', 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleImageSettingUpload = async (
    field: 'logoUrl' | 'schoolStampUrl' | 'registrarSignatureUrl' | 'rectorSignatureUrl' | 'bursarSignatureUrl',
    file?: File
  ) => {
    if (!file) return;
    try {
      const dataUrl = await readImageFileAsDataUrl(file, {
        maxDimension: 600,
        preserveTransparency: true,
        quality: 0.9,
      });
      setSettingsForm((prev) => ({ ...prev, [field]: dataUrl }));
      notify('Image loaded into editor. Click "Save All Branding & Rules" to publish.');
    } catch (err: any) {
      notify(err.message || 'Failed to read image file.', 'error');
    }
  };

  // School, Department, Programme & Course CRUD
  const openSchoolModal = (school?: School) => {
    if (school) {
      setEditingSchoolId(school.id);
      setSchoolForm({
        code: school.code || '',
        name: school.name || '',
        description: school.description || '',
        deanUserId: school.deanUserId || '',
        isActive: school.isActive !== false,
      });
    } else {
      setEditingSchoolId(null);
      setSchoolForm({
        code: '',
        name: '',
        description: '',
        deanUserId: '',
        isActive: true,
      });
    }
    setSchoolModalOpen(true);
  };

  const handleSaveSchool = async (e: React.FormEvent) => {
    e.preventDefault();
    const dean = usersList.find((u) => u.id === schoolForm.deanUserId);
    const payload = {
      code: schoolForm.code.trim().toUpperCase(),
      name: schoolForm.name.trim(),
      description: schoolForm.description.trim(),
      deanUserId: schoolForm.deanUserId || undefined,
      deanName: dean?.fullName || undefined,
      isActive: schoolForm.isActive,
    };
    if (!payload.code || !payload.name) {
      notify('School code and name are required.', 'error');
      return;
    }
    try {
      if (editingSchoolId) {
        await api.updateSchool(editingSchoolId, payload);
        notify(`School ${payload.code} updated.`);
      } else {
        await api.createSchool(payload);
        notify(`School ${payload.code} created.`);
      }
      setSchoolModalOpen(false);
      loadData();
    } catch (err: any) {
      notify(err.message || 'Failed to save school', 'error');
    }
  };

  const openDeptModal = (dept?: Department) => {
    if (dept) {
      setEditingDeptId(dept.id);
      setDeptForm({
        schoolId: dept.schoolId || schools[0]?.id || 'sch-agric',
        code: dept.code,
        name: dept.name,
        description: dept.description || '',
      });
    } else {
      setEditingDeptId(null);
      setDeptForm({
        schoolId: acadSchoolFilter || schools[0]?.id || 'sch-agric',
        code: '',
        name: '',
        description: '',
      });
    }
    setDeptModalOpen(true);
  };

  const handleSaveDepartment = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload = {
      schoolId: deptForm.schoolId || schools[0]?.id || 'sch-agric',
      code: deptForm.code.trim().toUpperCase(),
      name: deptForm.name.trim(),
      description: deptForm.description.trim(),
    };
    if (!payload.code || !payload.name) {
      notify('Department code and name are required.', 'error');
      return;
    }
    try {
      if (editingDeptId) {
        await api.updateDepartment(editingDeptId, payload);
        notify(`Department ${payload.code} updated.`);
      } else {
        await api.createDepartment(payload);
        notify(`Department ${payload.code} created.`);
      }
      setDeptModalOpen(false);
      loadData();
    } catch (err: any) {
      notify(err.message || 'Failed to save department', 'error');
    }
  };

  const buildProgrammeCode = (deptId: string, qualification: Programme['qualification'] | string) => {
    const dept = departments.find((d) => d.id === deptId);
    const deptCode = (dept?.code || '').trim().toUpperCase();
    const qualPrefix = qualification === 'Certificate' ? 'CERT' : (qualification || 'ND').toUpperCase();
    return deptCode ? `${qualPrefix}-${deptCode}` : '';
  };

  const openProgModal = (prog?: Programme) => {
    if (prog) {
      setEditingProgId(prog.id);
      setProgForm({
        departmentId: prog.departmentId,
        code: prog.code || buildProgrammeCode(prog.departmentId, prog.qualification),
        name: prog.name,
        qualification: prog.qualification,
        durationYears: prog.durationYears,
        description: prog.description,
        requirementsText: (prog.requirements || []).join('\n'),
      });
      setAcademicStructureForm(prog.academicStructure || {
        stages: Array.from({ length: prog.durationYears }, (_, i) => ({
          code: `STAGE-${i + 1}`,
          label: `Stage ${i + 1}`,
          yearIndex: i + 1,
          periods: [{ code: 'P1', label: 'Period 1' }, { code: 'P2', label: 'Period 2' }],
        })),
      });
    } else {
      setEditingProgId(null);
      const defaultDeptId = departments[0]?.id || 'dept-agric';
      setProgForm({
        departmentId: defaultDeptId,
        code: buildProgrammeCode(defaultDeptId, 'ND'),
        name: '',
        qualification: 'ND',
        durationYears: 2,
        description: '',
        requirementsText: '5 Credits in SSCE/WAEC/NECO including English & Mathematics',
      });
      setAcademicStructureForm({
        stages: Array.from({ length: 2 }, (_, i) => ({
          code: `STAGE-${i + 1}`,
          label: `Stage ${i + 1}`,
          yearIndex: i + 1,
          periods: [{ code: 'P1', label: 'Period 1' }, { code: 'P2', label: 'Period 2' }],
        })),
      });
    }
    setProgModalOpen(true);
  };

  const handleSaveProgramme = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload = {
      departmentId: progForm.departmentId,
      code: progForm.code.trim().toUpperCase(),
      name: progForm.name.trim(),
      qualification: progForm.qualification,
      durationYears: Number(progForm.durationYears),
      academicStructure: academicStructureForm,
      description: progForm.description.trim(),
      requirements: progForm.requirementsText
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean),
    };
    try {
      if (editingProgId) {
        await api.updateProgramme(editingProgId, payload);
        notify(`Programme ${payload.code} updated.`);
      } else {
        await api.createProgramme(payload);
        notify(`Programme ${payload.code} created by Office of the Registrar.`);
      }
      setProgModalOpen(false);
      loadData();
    } catch (err: any) {
      notify(err.message || 'Failed to save programme', 'error');
    }
  };

  const openCourseModal = (crs?: Course) => {
    if (crs) {
      setEditingCourseId(crs.id);
      setCourseForm({
        code: crs.code,
        title: crs.title,
        creditUnits: crs.creditUnits,
        departmentId: crs.departmentId,
        programmeId: crs.programmeId || programmes.find((p) => p.departmentId === crs.departmentId)?.id || '',
        level: crs.level,
        semester: crs.semester,
        lecturerId: crs.lecturerId || '',
        lecturerName: crs.lecturerName || '',
        isCompulsory: crs.isCompulsory,
      });
    } else {
      const defaultDeptId =
        (user?.role === 'HOD' && user.departmentId) || acadDeptFilter || departments[0]?.id || 'dept-agric';
      const defaultProgId =
        acadProgFilter ||
        programmes.find((p) => p.departmentId === defaultDeptId)?.id ||
        programmes[0]?.id ||
        '';
      setEditingCourseId(null);
      setCourseForm({
        code: '',
        title: '',
        creditUnits: 3,
        departmentId: defaultDeptId,
        programmeId: defaultProgId,
        level: 'ND I',
        semester: (settings?.currentSemester as Course['semester']) || 'First Semester',
        lecturerId: '',
        lecturerName: '',
        isCompulsory: true,
      });
    }
    setCourseModalOpen(true);
  };

  const handleSaveCourse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!courseForm.departmentId) {
      notify('Select a Department for this course.', 'error');
      return;
    }
    if (!courseForm.programmeId) {
      notify('Select a Programme for this course. Every course must be linked to both a Department and a Programme.', 'error');
      return;
    }
    if (isPlaceholderCourseTitle(courseForm.title)) {
      notify('Please enter the full official course title (placeholder titles like "FS Course 1" or "ECASTIPHY" are not allowed).', 'error');
      return;
    }
    const lect = lecturers.find((l) => l.id === courseForm.lecturerId);
    const dept = departments.find((d) => d.id === courseForm.departmentId);
    const payload = {
      ...courseForm,
      schoolId: dept?.schoolId,
      code: courseForm.code.trim().toUpperCase(),
      title: courseForm.title.trim(),
      lecturerName: lect ? lect.fullName : courseForm.lecturerName,
    };
    try {
      if (editingCourseId) {
        await api.updateCourse(editingCourseId, payload);
        notify(`Course ${payload.code} updated.`);
      } else {
        await api.createCourse(payload);
        notify(`Course ${payload.code} created and linked to department and programme.`);
      }
      setCourseModalOpen(false);
      loadData();
    } catch (err: any) {
      notify(err.message || 'Failed to save course', 'error');
    }
  };

  const handleToggleCoursePublish = async (course: Course) => {
    try {
      const nextPub = !(course.isPublished !== false);
      await api.toggleCoursePublish(course.id, nextPub);
      notify(`${course.code} ${nextPub ? 'published for student registration' : 'unpublished (hidden from students)'}.`);
      await loadData();
    } catch (err: any) {
      notify(err.message || 'Failed to toggle course publish status', 'error');
    }
  };

  const openCourseReportModal = async (course: Course) => {
    setCourseReportLoading(true);
    setCourseReportTab('REGISTERED');
    try {
      const res = await api.getCourseRegistrationReport(course.id);
      if (res.success) {
        setCourseReportModal({
          course: res.course || course,
          session: res.session,
          semester: res.semester,
          registeredStudents: res.registeredStudents || [],
          notRegisteredStudents: res.notRegisteredStudents || [],
        });
      }
    } catch (err: any) {
      notify(err.message || 'Failed to load course registration report', 'error');
    } finally {
      setCourseReportLoading(false);
    }
  };

  const handleUpdateComplaintStatus = async (
    complaint: ResultComplaint,
    status: 'UNDER_REVIEW' | 'RESOLVED' | 'REJECTED'
  ) => {
    const notes = (complaintNotesById[complaint.id] ?? complaint.resolutionNotes ?? '').trim();
    if ((status === 'RESOLVED' || status === 'REJECTED') && notes.length < 3) {
      notify('Enter resolution notes (min 3 characters) before resolving or rejecting a complaint.', 'error');
      return;
    }
    setComplaintBusyId(complaint.id);
    try {
      await api.updateResultComplaintStatus(complaint.id, { status, resolutionNotes: notes || undefined });
      notify(`Complaint for ${complaint.courseCode} (${complaint.matricNumber}) updated to ${status}.`);
      await loadData();
    } catch (err: any) {
      notify(err.message || 'Failed to update complaint status', 'error');
    } finally {
      setComplaintBusyId(null);
    }
  };

  // HOD: Assign Course Lecturer
  const handleAssignLecturer = async (course: Course) => {
    const chosenLecturerId = hodLecturerSelection[course.id] ?? course.lecturerId ?? '';
    if (!chosenLecturerId) {
      notify('Select a lecturer from the dropdown first.', 'error');
      return;
    }
    const lect = lecturers.find((l) => l.id === chosenLecturerId);
    try {
      await api.assignCourseLecturer(course.id, {
        lecturerId: chosenLecturerId,
        lecturerName: lect?.fullName,
      });
      notify(`Assigned ${course.code} to ${lect?.fullName || 'Lecturer'}.`);
      loadData();
    } catch (err: any) {
      notify(err.message || 'Failed to assign lecturer', 'error');
    }
  };

  // Exam Officer: Registrations & Results
  const handleApproveRegistration = async (regId: string) => {
    try {
      await api.approveRegistration(regId);
      notify('Course registration approved by HOD.');
      loadData();
    } catch (err: any) {
      notify(err.message || 'Failed to approve registration', 'error');
    }
  };

  const handleBulkApproveRegistrations = async (registrationIds: string[]) => {
    const pendingIds = Array.from(new Set(registrationIds)).filter((id) =>
      registrations.some((reg) => reg.id === id && reg.status === 'SUBMITTED')
    );
    if (pendingIds.length === 0) {
      notify('Select at least one pending registration to approve.', 'error');
      return;
    }
    try {
      const res = await api.approveRegistrationsBulk({ registrationIds: pendingIds });
      setSelectedRegistrationIds([]);
      notify(`Bulk approval completed: ${res.approvedCount} registration(s) approved.`);
      await loadData();
    } catch (err: any) {
      notify(err.message || 'Bulk registration approval failed', 'error');
    }
  };

  const handleOpenRejectRegistration = (reg: CourseRegistration) => {
    setRejectRegModal(reg);
    setRejectRegComment('');
  };

  const handleConfirmRejectRegistration = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectRegModal) return;
    const comment = rejectRegComment.trim();
    if (comment.length < 3) {
      notify('A rejection reason / comment (at least 3 characters) is required.', 'error');
      return;
    }
    setRejectRegBusy(true);
    try {
      await api.rejectRegistration(rejectRegModal.id, comment);
      notify('Course registration rejected and feedback sent to student.');
      setRejectRegModal(null);
      setRejectRegComment('');
      if (reviewRegistration?.id === rejectRegModal.id) {
        setReviewRegistration(null);
      }
      await loadData();
    } catch (err: any) {
      notify(err.message || 'Failed to reject registration', 'error');
    } finally {
      setRejectRegBusy(false);
    }
  };

  const handleSaveRegistrationCourse = async () => {
    if (!reviewRegistration || !editingRegistrationCourseId || !replacementRegistrationCourseId) return;
    if (reviewRegistration.status !== 'SUBMITTED') {
      notify('Only submitted registrations can be edited.', 'error');
      return;
    }
    const nextCourseIds = reviewRegistration.courseIds.map((id) =>
      id === editingRegistrationCourseId ? replacementRegistrationCourseId : id
    );
    if (new Set(nextCourseIds).size !== nextCourseIds.length) {
      notify('That course is already included in this registration.', 'error');
      return;
    }
    const nextTotalCredits = nextCourseIds.reduce((total, id) => {
      const course = courses.find((item) => item.id === id);
      return total + (Number(course?.creditUnits) || 0);
    }, 0);
    setRegistrationCourseBusy(true);
    try {
      const updated = {
        ...reviewRegistration,
        courseIds: nextCourseIds,
        totalCredits: nextTotalCredits,
      };
      await api.updateRegistration(reviewRegistration.id, updated);
      setReviewRegistration(updated);
      setEditingRegistrationCourseId(null);
      setReplacementRegistrationCourseId('');
      notify('Registered course updated successfully.');
      await loadData();
    } catch (err: any) {
      notify(err.message || 'Failed to update registered course.', 'error');
    } finally {
      setRegistrationCourseBusy(false);
    }
  };

  const handleDeleteRegistrationCourse = async (courseId: string) => {
    if (!reviewRegistration) return;
    if (reviewRegistration.status !== 'SUBMITTED') {
      notify('Only submitted registrations can be edited.', 'error');
      return;
    }
    if (reviewRegistration.courseIds.length <= 1) {
      notify('A registration must contain at least one course. Reject the registration if it should not proceed.', 'error');
      return;
    }
    const course = courses.find((item) => item.id === courseId);
    const courseLabel = course ? `${course.code} - ${course.title}` : courseId;
    if (!(await showConfirm(`Remove ${courseLabel} from this student's registration?`))) return;

    const nextCourseIds = reviewRegistration.courseIds.filter((id) => id !== courseId);
    const nextTotalCredits = nextCourseIds.reduce((total, id) => {
      const item = courses.find((entry) => entry.id === id);
      return total + (Number(item?.creditUnits) || 0);
    }, 0);
    setRegistrationCourseBusy(true);
    try {
      const updated = {
        ...reviewRegistration,
        courseIds: nextCourseIds,
        totalCredits: nextTotalCredits,
      };
      await api.updateRegistration(reviewRegistration.id, updated);
      setReviewRegistration(updated);
      setEditingRegistrationCourseId(null);
      setReplacementRegistrationCourseId('');
      notify('Course removed from the registration.');
      await loadData();
    } catch (err: any) {
      notify(err.message || 'Failed to remove course from registration.', 'error');
    } finally {
      setRegistrationCourseBusy(false);
    }
  };

  const handleHodApproveResult = async (resultId: string) => {
    try {
      await api.approveResultByHod(resultId);
      notify('Result approved by HOD and forwarded to the Exam Officer for moderation.');
      await loadData();
    } catch (err: any) {
      notify(err.message || 'Failed to approve result', 'error');
    }
  };
  const handleBulkHodApproveResults = async () => {
    const eligibleIds = [...new Set(selectedHodResultIds)].filter((id) =>
      filteredExamResults.some((result) => result.id === id && result.status === 'SUBMITTED')
    );
    if (eligibleIds.length === 0 || approvingHodResults) return;

    setApprovingHodResults(true);
    try {
      const response = await api.approveResultsByHodBulk({ resultIds: eligibleIds });
      notify(
        `Approved ${response.approvedCount} result(s) for Exam Officer moderation. ${
          response.skippedCount ? `${response.skippedCount} skipped.` : ''
        }`
      );
      setSelectedHodResultIds([]);
      await loadData();
    } catch (err: any) {
      notify(err.message || 'Failed to bulk approve results', 'error');
    } finally {
      setApprovingHodResults(false);
    }
  };

  const handleClearStudentResults = async () => {
    if (!clearResultsStudentId || clearingStudentResults) return;
    setClearingStudentResults(true);
    try {
      const response = await api.clearStudentResults(clearResultsStudentId);
      notify(`${response.message} ${response.deletedCount} result record(s) cleared.`);
      setClearResultsStudentId('');
      setConfirmClearStudentResults(false);
      await loadData();
    } catch (err: any) {
      notify(err.message || 'Failed to clear student results', 'error');
    } finally {
      setClearingStudentResults(false);
    }
  };

  const handlePublishResult = async (resultId: string) => {
    try {
      await api.publishResult(resultId);
      notify('Exam Officer moderation completed; result published to the student portal.');
      loadData();
    } catch (err: any) {
      notify(err.message || 'Failed to publish result', 'error');
    }
  };

  const handleBulkPublishResults = async (resultIds: string[]) => {
    const submittedIds = [...new Set(resultIds)].filter((id) =>
      results.some((result) => result.id === id && result.status === 'HOD_APPROVED')
    );
    if (submittedIds.length === 0 || publishingResults) return;

    setPublishingResults(true);
    try {
      const res = await api.approveResultsBulk({ resultIds: submittedIds });
      if (res.approvedCount > 0) {
        notify(`Moderated and published ${res.approvedCount} HOD-approved result record(s) to students.`);
      } else {
        notify('No HOD-approved results were available to publish.', 'error');
      }
      setSelectedExamOfficerResultIds([]);
      await loadData();
    } catch (err: any) {
      notify(err.message || 'Bulk approval failed', 'error');
    } finally {
      setPublishingResults(false);
    }
  };

  const openResultReviewModal = (resItem: AssessmentResult) => {
    setReviewResultModal(resItem);
    setResultActionComment('');
    setResultModCa(String(resItem.caScore ?? 0));
    setResultModExam(String(resItem.examScore ?? 0));
  };

  const handleResultModalAction = async (
    action: 'HOD_APPROVE' | 'PUBLISH' | 'REJECT' | 'RETURN' | 'MODERATE_ONLY' | 'MODERATE_AND_PUBLISH'
  ) => {
    if (!reviewResultModal) return;
    const comment = resultActionComment.trim();

    if ((action === 'REJECT' || action === 'RETURN' || action === 'MODERATE_ONLY' || action === 'MODERATE_AND_PUBLISH') && comment.length < 3) {
      notify('Please enter a clear review/moderation comment (minimum 3 characters).', 'error');
      return;
    }

    setResultModBusy(true);
    try {
      if (action === 'HOD_APPROVE') {
        await api.approveResultByHod(reviewResultModal.id);
        notify('Result approved by HOD and forwarded to Exam Officer moderation.');
      } else if (action === 'PUBLISH') {
        await api.publishResult(reviewResultModal.id);
        notify('Result moderated and published to student portal.');
      } else if (action === 'REJECT') {
        await api.rejectResult(reviewResultModal.id, comment);
        notify('Result rejected and returned with comment.');
      } else if (action === 'RETURN') {
        await api.returnResultForCorrection(reviewResultModal.id, comment);
        notify('Result returned to lecturer for correction.');
      } else {
        const ca = Number(resultModCa);
        const exam = Number(resultModExam);
        if (!Number.isFinite(ca) || !Number.isFinite(exam) || ca < 0 || exam < 0 || ca > (settingsForm.caMaxMarks || 40) || exam > (settingsForm.examMaxMarks || 60)) {
          notify(`Scores must be within 0-${settingsForm.caMaxMarks || 40} (CA) and 0-${settingsForm.examMaxMarks || 60} (Exam).`, 'error');
          setResultModBusy(false);
          return;
        }
        await api.moderateResult(reviewResultModal.id, {
          caScore: ca,
          examScore: exam,
          moderationComment: comment,
          publish: action === 'MODERATE_AND_PUBLISH',
        });
        notify(
          action === 'MODERATE_AND_PUBLISH'
            ? 'Moderated marks saved and result published.'
            : 'Moderated marks saved for review.'
        );
      }
      setReviewResultModal(null);
      setResultActionComment('');
      await loadData();
    } catch (err: any) {
      notify(err.message || 'Result action failed', 'error');
    } finally {
      setResultModBusy(false);
    }
  };

  const openSuperAdminOverrideModal = (resItem: AssessmentResult) => {
    const isPublished = String(resItem.status || '').trim().toUpperCase() === 'PUBLISHED';
    setOverrideResultTarget(resItem);
    setOverrideCaScore(
      resItem.caScore !== null && resItem.caScore !== undefined ? String(resItem.caScore) : ''
    );
    setOverrideExamScore(
      resItem.examScore !== null && resItem.examScore !== undefined ? String(resItem.examScore) : ''
    );
    setOverrideReason('');
    setOverrideConfirmPublished(!isPublished);
    setOverrideError(null);
  };

  const handleSubmitSuperAdminOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!overrideResultTarget || overrideBusy) return;
    setOverrideError(null);
    const caMax = Number(settingsForm.caMaxMarks || 40);
    const examMax = Number(settingsForm.examMaxMarks || 60);
    const ca = parseStrictScoreInput(overrideCaScore);
    const exam = parseStrictScoreInput(overrideExamScore);
    const reason = overrideReason.trim();
    const isPublished = String(overrideResultTarget.status || '').trim().toUpperCase() === 'PUBLISHED';

    if (!Number.isFinite(ca) || ca < 0 || ca > caMax) {
      const msg = `CA score must be a valid number between 0 and ${caMax}.`;
      setOverrideError(msg);
      notify(msg, 'error');
      return;
    }
    if (!Number.isFinite(exam) || exam < 0 || exam > examMax) {
      const msg = `Exam score must be a valid number between 0 and ${examMax}.`;
      setOverrideError(msg);
      notify(msg, 'error');
      return;
    }
    if (reason.length < 5) {
      const msg = 'Enter an official override justification (minimum 5 characters).';
      setOverrideError(msg);
      notify(msg, 'error');
      return;
    }
    if (isPublished && !overrideConfirmPublished) {
      const msg = 'Please check the confirmation box before overriding a PUBLISHED result.';
      setOverrideError(msg);
      notify(msg, 'error');
      return;
    }
    setOverrideBusy(true);
    try {
      const response = await api.superAdminOverrideResult(overrideResultTarget.id, {
        caScore: ca,
        examScore: exam,
        reason,
        confirmPublished: isPublished ? overrideConfirmPublished : true,
      });
      notify(
        `Super Admin override saved for ${overrideResultTarget.matricNumber} (${response.result.totalScore} - ${response.result.grade}).`
      );
      if (reviewResultModal?.id === overrideResultTarget.id) {
        setReviewResultModal(response.result);
      }
      setOverrideResultTarget(null);
      setOverrideError(null);
      await loadData();
    } catch (err: any) {
      const msg = err?.message || 'Super Admin result override failed.';
      setOverrideError(msg);
      notify(msg, 'error');
    } finally {
      setOverrideBusy(false);
    }
  };

  const handleConfirmRoleChange = async () => {
    if (!roleChangeTarget) return;
    setRoleChangeBusy(true);
    try {
      await api.updateUser(roleChangeTarget.user.id, {
        fullName: roleChangeTarget.user.fullName,
        role: roleChangeTarget.newRole,
        phone: roleChangeTarget.user.phone || '',
        departmentId: roleChangeTarget.user.departmentId || undefined,
      });
      notify(`Updated ${roleChangeTarget.user.fullName}'s role from ${roleChangeTarget.user.role} to ${roleChangeTarget.newRole}.`);
      setRoleChangeTarget(null);
      await loadData();
    } catch (err: any) {
      notify(err.message || 'Failed to update user role', 'error');
    } finally {
      setRoleChangeBusy(false);
    }
  };

  const loadStudentFeeLedger = async (studentId: string) => {
    setLedgerStudentId(studentId);
    if (!studentId) {
      setSelectedStudentLedger(null);
      return;
    }
    setWaiverBusy(true);
    try {
      const [sumRes, wRes] = await Promise.all([
        api.getStudentFeeSummary(studentId),
        api.getFeeWaivers(studentId).catch(() => ({ success: false, waivers: [] })),
      ]);
      if (sumRes.success && sumRes.summary) {
        setSelectedStudentLedger(sumRes.summary);
        const firstUnpaid = sumRes.summary.items.find((i: any) => i.balanceRemaining > 0);
        setWaiverForm((prev) => ({ ...prev, feeItemId: firstUnpaid?.id || '', amount: firstUnpaid ? String(firstUnpaid.balanceRemaining) : '' }));
      }
      if (wRes.success && wRes.waivers) setFeeWaivers(wRes.waivers);
    } catch (err: any) {
      notify(err.message || 'Failed to load student fee ledger', 'error');
    } finally {
      setWaiverBusy(false);
    }
  };

  const handleGrantWaiver = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ledgerStudentId || !waiverForm.feeItemId) {
      notify('Select a student and fee item to waive.', 'error');
      return;
    }
    const amt = Number(waiverForm.amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      notify('Enter a valid waiver amount greater than zero.', 'error');
      return;
    }
    if (waiverForm.reason.trim().length < 3) {
      notify('Enter a brief Bursary justification / reason.', 'error');
      return;
    }
    setWaiverBusy(true);
    try {
      await api.createFeeWaiver({
        studentId: ledgerStudentId,
        feeItemId: waiverForm.feeItemId,
        amount: amt,
        reason: waiverForm.reason.trim(),
      });
      notify('Fee waiver granted and student consolidated balance recalculated.');
      setWaiverForm((prev) => ({ ...prev, reason: '' }));
      await loadStudentFeeLedger(ledgerStudentId);
      await loadData();
    } catch (err: any) {
      notify(err.message || 'Failed to grant fee waiver', 'error');
    } finally {
      setWaiverBusy(false);
    }
  };

  const handleCorrectFeeStatus = async (e: React.FormEvent) => {
    e.preventDefault();

    if (user?.role !== 'SUPER_ADMIN') {
      notify('Only SUPER_ADMIN can correct fee status.', 'error');
      return;
    }

    if (!ledgerStudentId || !feeStatusForm.feeItemId) {
      notify('Select a student fee item.', 'error');
      return;
    }

    if (feeStatusForm.reason.trim().length < 3) {
      notify('Enter a reason of at least three characters.', 'error');
      return;
    }

    setFeeStatusBusy(true);
    try {
      await api.correctStudentFeeStatus(
        ledgerStudentId,
        feeStatusForm.feeItemId,
        feeStatusForm.status,
        feeStatusForm.reason.trim()
      );

      notify(
        feeStatusForm.status === 'UNPAID'
          ? 'Fee reset to the full configured amount. Historical payment records were preserved and pending checkout attempts were closed.'
          : 'Fee status corrected. Original payment records were preserved.',
        'success'
      );

      setFeeStatusForm((prev) => ({ ...prev, reason: '' }));
      await loadStudentFeeLedger(ledgerStudentId);
      await loadData();
    } catch (err: any) {
      notify(err.message || 'Failed to correct fee status.', 'error');
    } finally {
      setFeeStatusBusy(false);
    }
  };

  const handleRevokeWaiver = async (waiverId: string) => {
    setWaiverBusy(true);
    try {
      await api.deleteFeeWaiver(waiverId);
      notify('Fee waiver revoked and student balance updated.');
      if (ledgerStudentId) await loadStudentFeeLedger(ledgerStudentId);
      await loadData();
    } catch (err: any) {
      notify(err.message || 'Failed to revoke fee waiver', 'error');
    } finally {
      setWaiverBusy(false);
    }
  };

  // Registrar: Generate Transcript / Certificate
  const handleGenerateDocument = async (e: React.FormEvent) => {
    e.preventDefault();
    if (docGenerating) return;
    setDocFeedback(null);
    if (!docForm.studentId) {
      const msg = 'Please select a student.';
      setDocFeedback({ type: 'error', text: msg });
      notify(msg, 'error');
      return;
    }
    setDocGenerating(true);
    try {
      const res = await api.generateDocument({
        studentId: docForm.studentId,
        type: docForm.type,
        classification: docForm.classification || undefined,
        remarks: docForm.remarks || undefined,
      });
      if (res.success) {
        const msg = `${docForm.type === 'TRANSCRIPT' ? 'Official Transcript' : docForm.type === 'STATEMENT_OF_RESULT' ? 'Official Statement of Result' : 'Final Certificate'} (${res.document.documentNumber}) generated. ${res.invoice?.status === 'PAID' ? 'Document fee already settled and unlocked for immediate download.' : `Invoice ₦${Number(res.invoice.amount).toLocaleString('en-NG')} issued for student payment.`}`;
        setDocFeedback({ type: 'success', text: msg });
        notify(msg);
        await loadData();
        const freshElig = await api.getDocumentEligibility(docForm.studentId, docForm.type).catch(() => null);
        if (freshElig?.success) setDocEligibility(freshElig);
      }
    } catch (err: any) {
      const msg = err?.message || 'Failed to generate document';
      setDocFeedback({
        type: 'error',
        text: msg,
        blockingItems: Array.isArray(err?.blockingItems) ? err.blockingItems : undefined,
        pendingVerificationItems: Array.isArray(err?.pendingVerificationItems)
          ? err.pendingVerificationItems
          : undefined,
      });
      notify(msg, 'error');
      const freshElig = await api.getDocumentEligibility(docForm.studentId, docForm.type).catch(() => null);
      if (freshElig?.success) setDocEligibility(freshElig);
    } finally {
      setDocGenerating(false);
    }
  };

  // Users CRUD
  const openUserModal = (usr?: User) => {
    if (usr) {
      setEditingUserId(usr.id);
      setUserForm({
        email: usr.email,
        password: '',
        fullName: usr.fullName,
        role: usr.role,
        phone: usr.phone || '',
        departmentId: usr.departmentId || '',
      });
    } else {
      setEditingUserId(null);
      setUserForm({
        email: '',
        password: '',
        fullName: '',
        role: 'LECTURER',
        phone: '',
        departmentId: '',
      });
    }
    setShowUserModal(true);
  };

  const handleSaveUser = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingUserId) {
        await api.updateUser(editingUserId, {
          fullName: userForm.fullName,
          role: userForm.role,
          phone: userForm.phone,
          departmentId: userForm.departmentId || undefined,
        });
        notify(`Account updated for ${userForm.fullName}.`);
      } else {
        await api.createUser(userForm);
        notify(`New account ${userForm.fullName} (${userForm.role}) created.`);
      }
      setShowUserModal(false);
      loadData();
    } catch (err: any) {
      notify(err.message || 'Failed to save user', 'error');
    }
  };

  // Finance CRUD
  const handleSaveFee = async (e: React.FormEvent) => {
    e.preventDefault();
    if (feeForm.category === 'Tuition' && !feeForm.programmeId) {
      notify('Tuition fees must be assigned to a specific programme.', 'error');
      return;
    }
    try {
      if (editingFeeId) {
        await api.updateFeeSchedule(editingFeeId, feeForm);
        notify('Fee schedule item updated.');
      } else {
        await api.createFeeSchedule(feeForm);
        notify('Fee schedule item created.');
      }
      setFeeModalOpen(false);
      loadData();
    } catch (err: any) {
      notify(err.message || 'Failed to save fee schedule', 'error');
    }
  };

  const handleCreateInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.createInvoice(invoiceForm);
      notify('Student invoice issued.');
      setInvoiceModalOpen(false);
      loadData();
    } catch (err: any) {
      notify(err.message || 'Failed to create invoice', 'error');
    }
  };

  // ==================== FILTERED DATASETS ====================

  const filteredSchools = useMemo(
    () =>
      schools.filter((s) =>
        matchesWildcard(acadQuery, s.code, s.name, s.description, s.deanName)
      ),
    [schools, acadQuery]
  );

  const filteredDepartments = useMemo(
    () =>
      departments.filter((d) => {
        if (acadSchoolFilter && d.schoolId !== acadSchoolFilter) return false;
        return matchesWildcard(acadQuery, d.code, d.name, d.description);
      }),
    [departments, acadSchoolFilter, acadQuery]
  );

  const filteredProgrammes = useMemo(
    () =>
      programmes.filter((p) => {
        const deptSchoolId = p.schoolId || departments.find((d) => d.id === p.departmentId)?.schoolId;
        if (acadSchoolFilter && deptSchoolId !== acadSchoolFilter) return false;
        if (acadDeptFilter && p.departmentId !== acadDeptFilter) return false;
        return matchesWildcard(acadQuery, p.code, p.name, p.qualification, p.description);
      }),
    [programmes, departments, acadSchoolFilter, acadDeptFilter, acadQuery]
  );

  const filteredAcadCourses = useMemo(
    () =>
      courses.filter((c) => {
        const deptSchoolId = c.schoolId || departments.find((d) => d.id === c.departmentId)?.schoolId;
        if (acadSchoolFilter && deptSchoolId !== acadSchoolFilter) return false;
        if (acadDeptFilter && c.departmentId !== acadDeptFilter) return false;
        if (acadProgFilter && c.programmeId !== acadProgFilter) return false;
        if (acadLevelFilter && c.level !== acadLevelFilter) return false;
        return matchesWildcard(acadQuery, c.code, c.title, c.level, c.semester, c.lecturerName);
      }),
    [courses, departments, acadSchoolFilter, acadDeptFilter, acadProgFilter, acadLevelFilter, acadQuery]
  );

  const filteredHodCourses = useMemo(
    () =>
      courses.filter((c) => {
        if (user?.role === 'HOD' && user.departmentId && c.departmentId !== user.departmentId) return false;
        if (hodDeptFilter && c.departmentId !== hodDeptFilter) return false;
        return matchesWildcard(hodQuery, c.code, c.title, c.level, c.lecturerName);
      }),
    [courses, user?.role, user?.departmentId, hodDeptFilter, hodQuery]
  );

  const filteredComplaints = useMemo(
    () =>
      complaints.filter((c) => {
        if (complaintStatusFilter && c.status !== complaintStatusFilter) return false;
        return matchesWildcard(
          complaintQuery,
          c.courseCode,
          c.courseTitle,
          c.studentName,
          c.matricNumber,
          c.complaintType,
          c.details,
          c.status
        );
      }),
    [complaints, complaintStatusFilter, complaintQuery]
  );

  const filteredRegistrations = useMemo(() => {
    return registrations.filter((reg) => {
      if (examRegStatusFilter && reg.status !== examRegStatusFilter) return false;
      const std = students.find((s) => s.id === reg.studentId);
      return matchesWildcard(
        examRegQuery,
        std?.fullName,
        std?.matricNumber,
        reg.level,
        reg.semester,
        reg.status
      );
    });
  }, [registrations, students, examRegStatusFilter, examRegQuery]);

  const pendingFilteredRegistrationIds = useMemo(
    () => filteredRegistrations.filter((reg) => reg.status === 'SUBMITTED').map((reg) => reg.id),
    [filteredRegistrations]
  );

  const allPendingRegistrationsSelected =
    pendingFilteredRegistrationIds.length > 0 &&
    pendingFilteredRegistrationIds.every((id) => selectedRegistrationIds.includes(id));

  const filteredExamResults = useMemo(() => {
    return results.filter((r) => {
      if (examResCourseFilter && r.courseId !== examResCourseFilter) return false;
      if (examResStatusFilter && r.status !== examResStatusFilter) return false;
      const crs = courses.find((c) => c.id === r.courseId);
      return matchesWildcard(
        examResQuery,
        r.studentName,
        r.matricNumber,
        r.grade,
        r.status,
        crs?.code,
        crs?.title
      );
    });
  }, [results, courses, examResCourseFilter, examResStatusFilter, examResQuery]);

  const filteredIssuedDocs = useMemo(() => {
    return issuedDocs.filter((doc) => {
      if (docTypeFilter && doc.type !== docTypeFilter) return false;
      return matchesWildcard(
        docQuery,
        doc.documentNumber,
        doc.studentName,
        doc.matricNumber,
        doc.programmeName,
        doc.paymentStatus
      );
    });
  }, [issuedDocs, docTypeFilter, docQuery]);

  const filteredUsers = useMemo(
    () =>
      usersList.filter((u) => {
        if (usersRoleFilter && u.role !== usersRoleFilter) return false;
        return matchesWildcard(usersQuery, u.fullName, u.email, u.role, u.phone);
      }),
    [usersList, usersRoleFilter, usersQuery]
  );

  const filteredAuditLogs = useMemo(
    () =>
      auditLogs.filter((l) =>
        matchesWildcard(auditQuery, l.userEmail, l.action, l.resource, JSON.stringify(l.details))
      ),
    [auditLogs, auditQuery]
  );

  // ==================== SUPER ADMIN GLOBAL CRUD HELPERS ====================

  const studentById = useMemo(() => new Map(students.map((s) => [s.id, s])), [students]);
  const userById = useMemo(() => new Map(usersList.map((u) => [u.id, u])), [usersList]);
  const courseById = useMemo(() => new Map(courses.map((c) => [c.id, c])), [courses]);

  const crudRecords = useMemo(() => {
    const map: Record<CrudEntity, any[]> = {
      users: usersList,
      students,
      applications,

      registrations,
      results,
      feeSchedules,
      invoices,
      documents: issuedDocs,
      attendance,
      tickets,
    };
    const list = map[crudEntity] || [];
    return list.filter((item) => {
      if (crudEntity === 'results') {
        return matchesWildcard(
          crudQuery,
          ...getCrudResultSearchValues(item, { studentById, userById, courseById })
        );
      }
      return matchesWildcard(
        crudQuery,
        ...Object.values(item).map((v) =>
          v !== null && typeof v === 'object' ? JSON.stringify(v) : v == null ? '' : String(v)
        )
      );
    });
  }, [
    crudEntity,
    crudQuery,
    usersList,
    students,
    applications,
    registrations,
    results,
    feeSchedules,
    invoices,
    issuedDocs,
    attendance,
    tickets,
    studentById,
    userById,
    courseById,
  ]);

  const openGlobalCrudCreate = () => {
    if (crudEntity === 'feeSchedules') {
      notify('Legacy fee schedules are read-only. Manage fees through Fee Items and Fee Schedules.', 'error');
      return;
    }
    setCrudMode('create');

    const templates: Partial<Record<CrudEntity, Record<string, any>>> = {
      users: { fullName: '', email: '', password: 'Password123!', role: 'LECTURER', phone: '' },
      students: {
        fullName: '',
        email: '',
        phone: '',
        programmeId: programmes[0]?.id || 'prog-nd-agric',
        level: 'ND I',
        sessionAdmitted: settingsForm.currentSession,
        gender: 'Male',
      },

      feeSchedules: {
        title: '',
        category: 'Tuition',
        programmeId: programmes[0]?.id || 'prog-nd-agric',
        level: 'ND I',
        session: settingsForm.currentSession,
        amount: 20000,
      },
      invoices: {
        studentId: students[0]?.id || '',
        title: 'Institutional Levy',
        amount: 15000,
        session: settingsForm.currentSession,
        dueDate: '2026-06-30',
      },
    };
    setCrudDraft(templates[crudEntity] || {});
    setCrudModalOpen(true);
  };

  const openGlobalCrudEdit = (item: Record<string, any>) => {
    if (crudEntity === 'feeSchedules') {
      notify('Legacy fee schedules are read-only. Manage fees through Fee Items and Fee Schedules.', 'error');
      return;
    }
    if (crudEntity === 'results' && isExactSuperAdmin) {
      openSuperAdminOverrideModal(item as AssessmentResult);
      return;
    }
    setCrudMode('edit');
    setCrudDraft({ ...item });
    setCrudModalOpen(true);
  };

  const handleGlobalCrudSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (crudEntity === 'feeSchedules') {
      notify('Legacy fee schedules are read-only. Manage fees through Fee Items and Fee Schedules.', 'error');
      return;
    }

    try {
      const id = crudDraft.id;
      if (crudMode === 'create') {
        if (crudEntity === 'users') await api.createUser(crudDraft);
        else if (crudEntity === 'students') await api.createStudent(crudDraft);


        else if (crudEntity === 'invoices') await api.createInvoice(crudDraft);
        notify(`Created new record in ${crudEntity}.`);
      } else {
        if (crudEntity === 'users') await api.updateUser(id, crudDraft);
        else if (crudEntity === 'students') await api.updateStudent(id, crudDraft);
        else if (crudEntity === 'applications') await api.updateApplication(id, crudDraft);

        else if (crudEntity === 'registrations') await api.updateRegistration(id, crudDraft);
        else if (crudEntity === 'results') await api.updateResult(id, crudDraft);

        else if (crudEntity === 'invoices') await api.updateInvoice(id, crudDraft);
        else if (crudEntity === 'documents')
          await api.updateIssuedDocument(id, {
            classification: crudDraft.classification,
            remarks: crudDraft.remarks,
          });
        else if (crudEntity === 'attendance') await api.updateAttendanceSession(id, crudDraft);
        else if (crudEntity === 'tickets') await api.updateSupportTicket(id, crudDraft);
        notify(`Updated ${crudEntity} record (${id}).`);
      }
      setCrudModalOpen(false);
      loadData();
    } catch (err: any) {
      notify(err.message || 'CRUD operation failed.', 'error');
    }
  };

  const handleGlobalCrudDelete = async (entity: CrudEntity, id: string) => {
    if (entity === 'feeSchedules') {
      notify('Legacy fee schedule records are preserved. Manage current fees through Fee Items and Fee Schedules.', 'error');
      return;
    }
    try {
      if (entity === 'users') await api.deleteUser(id);
      else if (entity === 'students') await api.deleteStudent(id);
      else if (entity === 'applications') await api.deleteApplication(id);

      else if (entity === 'registrations') await api.deleteRegistration(id);
      else if (entity === 'results') await api.deleteResult(id);

      else if (entity === 'invoices') await api.deleteInvoice(id);
      else if (entity === 'documents') await api.deleteIssuedDocument(id);
      else if (entity === 'attendance') await api.deleteAttendanceSession(id);
      else if (entity === 'tickets') await api.deleteSupportTicket(id);
      setConfirmDeleteKey(null);
      notify(`Deleted record from ${entity}.`);
      loadData();
    } catch (err: any) {
      notify(err.message || 'Delete operation failed.', 'error');
    }
  };

  // Recharts Chart Data
  const enrollmentData = useMemo(() => {
    const palette = ['#059669', '#0284c7', '#7c3aed', '#d97706', '#0d9488'];
    return departments.map((dept, i) => ({
      name: dept.code,
      students: students.filter((s) => s.departmentId === dept.id).length || (i === 0 ? 12 : 6),
      fill: palette[i % palette.length],
    }));
  }, [departments, students]);

  const financialData = [
    { name: 'Tuition Fees', value: payments.reduce((a, b) => a + b.amount, 0) || 100000 },
    { name: 'Pending Invoices', value: invoices.filter((i) => i.status !== 'PAID').reduce((a, b) => a + (b.amount - b.amountPaid), 0) || 45000 },
  ];
  const COLORS = ['#059669', '#d97706'];

  const renderDeleteButton = (key: string, onConfirm: () => void) =>
    confirmDeleteKey === key ? (
      <div className="inline-flex items-center gap-1">
        <button
          onClick={onConfirm}
          className="px-2 py-1 bg-red-600 text-white text-[10px] font-bold rounded cursor-pointer"
        >
          Confirm
        </button>
        <button
          onClick={() => setConfirmDeleteKey(null)}
          className="px-1.5 py-1 bg-slate-200 dark:bg-slate-700 text-[10px] rounded cursor-pointer"
        >
          No
        </button>
      </div>
    ) : (
      <button
        onClick={() => setConfirmDeleteKey(key)}
        className="p-1.5 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/60 rounded-lg cursor-pointer"
        title="Delete record"
      >
        <Trash2 className="w-3.5 h-3.5" />
      </button>
    );

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-6">
      {/* Top Page Header */}
      <div className="border-b border-slate-200 dark:border-slate-800 pb-4 mb-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <button
            onClick={() => setSidebarOpenMobile(!sidebarOpenMobile)}
            className="lg:hidden p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 cursor-pointer"
            aria-label="Toggle Management Sidebar"
          >
            {sidebarOpenMobile ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
          </button>
          <div>
            <span className="text-xs font-bold uppercase tracking-wider text-emerald-800 dark:text-emerald-400">
              {user?.role === 'HOD' ? 'HOD - Departmental Academic Workflow' : user?.role?.replace(/_/g, ' ') + ' - Institutional Management'}
            </span>
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white mt-0.5">
              {user?.role === 'HOD' ? 'Departmental Academic Workspace' : 'EDOCASTI Governance & Workflow Console'}
            </h1>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {onOpenPageBuilder && isSuperAdmin && (
            <button
              onClick={onOpenPageBuilder}
              className="px-3.5 py-2 bg-emerald-900 hover:bg-emerald-800 text-amber-300 text-xs font-bold rounded-xl flex items-center gap-1.5 cursor-pointer shadow-xs whitespace-nowrap"
            >
              <Layers className="w-3.5 h-3.5 text-amber-400" /> Visual Page Builder
            </button>
          )}
          <button
            onClick={loadData}
            className="px-3.5 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold rounded-xl flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`mb-5 p-3.5 rounded-xl text-xs font-semibold flex items-center justify-between border ${
            feedback.type === 'error'
              ? 'bg-red-50 dark:bg-red-950/60 border-red-300 dark:border-red-800 text-red-900 dark:text-red-200'
              : 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
          }`}
        >
          <span>{feedback.text}</span>
          <button onClick={() => setFeedback(null)} className="font-bold cursor-pointer">
            X
          </button>
        </div>
      )}

      {/* MAIN SIDEBAR + CONTENT LAYOUT */}
      <div className="flex flex-col lg:flex-row gap-6 items-start">
        {/* LEFT SIDEBAR NAVIGATION */}
        <aside
          className={`${
            sidebarOpenMobile ? 'block' : 'hidden'
          } lg:block w-full lg:w-64 shrink-0 rounded-2xl border p-3 space-y-5 lg:sticky lg:top-24 max-h-[70vh] lg:max-h-[min(36rem,calc(100vh-7.5rem))] overflow-y-scroll overscroll-contain sidebar-scrollbar shadow-xs`}
          style={{
            backgroundColor: pageContent?.headerBgColor || '#047857',
            backgroundImage: pageContent?.headerBackgroundImageUrl
              ? `linear-gradient(110deg, ${pageContent?.headerBgColor || '#047857'}ef, ${pageContent?.headerBgSecondaryColor || '#065f46'}ef), url(${pageContent.headerBackgroundImageUrl})`
              : `linear-gradient(110deg, ${pageContent?.headerBgColor || '#047857'}, ${pageContent?.headerBgSecondaryColor || '#065f46'})`,
            backgroundSize: 'cover',
            backgroundPosition: 'center',
            borderColor: pageContent?.headerBorderColor || '#065f46',
          }}
        >
          {sidebarGroups.map((group) => {
            const visibleItems = group.items.filter((item) => canAccessAdminTab(role, item.id));
            if (visibleItems.length === 0) return null;
            return (
              <div key={group.group} className="space-y-1">
                <div
                  className="px-2.5 text-[10px] font-black uppercase tracking-wider"
                  style={{ color: pageContent?.headerSubtitleColor || 'rgba(255,255,255,0.72)' }}
                >
                  {group.group}
                </div>
                {visibleItems.map((item) => {
                  const active = safeActiveSubTab === item.id;
                  return (
                    <button
                      key={item.id}
                      onClick={() => {
                        setActiveSubTab(item.id);
                        setSidebarOpenMobile(false);
                      }}
                      className={`w-full px-3 py-2.5 rounded-xl text-xs font-bold flex items-center gap-2.5 transition cursor-pointer text-left ${
                        active
                          ? 'bg-white text-emerald-900 shadow-xs'
                          : 'text-white/95 hover:bg-white/15'
                      }`}
                    >
                      <span
                        style={{ color: active ? (pageContent?.headerAccentColor || '#d97706') : (pageContent?.headerSubtitleColor || '#d1fae5') }}
                      >
                        {item.icon}
                      </span>
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
              </div>
            );
          })}
        </aside>

        {/* MAIN RIGHT WORKSPACE */}
        <div className="flex-1 min-w-0 w-full space-y-6">
          {/* ==================== 1. ANALYTICS ==================== */}
          {safeActiveSubTab === 'analytics' && (
            <div className="space-y-6">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs">
                  <span className="text-xs font-bold text-slate-500 uppercase">Enrolled Students</span>
                  <div className="text-2xl font-black text-slate-900 dark:text-white mt-1 tabular-nums">
                    {students.length || stats?.studentsCount || 0}
                  </div>
                  <span className="text-[11px] text-emerald-600 font-semibold">Active Matriculated</span>
                </div>

                <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs">
                  <span className="text-xs font-bold text-slate-500 uppercase">Programmes &amp; Courses</span>
                  <div className="text-2xl font-black text-slate-900 dark:text-white mt-1 tabular-nums">
                    {programmes.length} / {courses.length}
                  </div>
                  <span className="text-[11px] text-amber-600 font-semibold">Registrar Curriculum</span>
                </div>

                <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs">
                  <span className="text-xs font-bold text-slate-500 uppercase">Issued Certificates/Transcripts</span>
                  <div className="text-2xl font-black text-slate-900 dark:text-white mt-1 tabular-nums">
                    {issuedDocs.length}
                  </div>
                  <span className="text-[11px] text-slate-500">Registrar Registry</span>
                </div>

                <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs">
                  <span className="text-xs font-bold text-slate-500 uppercase">Total Revenue Settled</span>
                  <div className="text-2xl font-black text-emerald-900 dark:text-amber-400 mt-1 tabular-nums">
                    ₦{Number(stats?.totalRevenue || payments.reduce((a, b) => a + b.amount, 0) || 100000).toLocaleString('en-NG')}
                  </div>
                  <span className="text-[11px] text-emerald-700 font-semibold">Verified via Remita</span>
                </div>
              </div>

              <Suspense fallback={<div className="grid grid-cols-1 lg:grid-cols-2 gap-6" role="status" aria-label="Loading analytics charts"><div className="h-72 rounded-2xl bg-slate-100 dark:bg-slate-800 animate-pulse" /><div className="h-72 rounded-2xl bg-slate-100 dark:bg-slate-800 animate-pulse" /></div>}>
                <AdminAnalyticsCharts
                  enrollmentData={enrollmentData}
                  financialData={financialData}
                  colors={COLORS}
                />
              </Suspense>
            </div>
          )}

          {/* ==================== 1.5 DEAN: SCHOOL GOVERNANCE & PROGRESSION ==================== */}
          {safeActiveSubTab === 'dean_portal' && (() => {
            const managedSchools = isSuperAdmin
              ? schools
              : schools.filter((s) => s.deanUserId === user?.id || s.id === user?.schoolId);
            const managedSchoolIds = new Set(managedSchools.map((s) => s.id));
            const managedDepts = isSuperAdmin
              ? departments
              : departments.filter((d) => (d.schoolId ? managedSchoolIds.has(d.schoolId) : d.id === user?.departmentId));
            const managedDeptIds = new Set(managedDepts.map((d) => d.id));
            const managedProgs = programmes.filter((p) => managedDeptIds.has(p.departmentId));
            const pendingAdvReqs = advancementRequests.filter((r) => r.status === 'PENDING');
            const openComplaints = complaints.filter((c) => c.status === 'SUBMITTED' || c.status === 'UNDER_REVIEW');

            return (
              <div className="space-y-6">
                <div className="bg-linear-to-r from-emerald-950 via-emerald-900 to-slate-900 text-white rounded-2xl border border-amber-500/30 p-6 shadow-md space-y-5">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div>
                      <span className="text-[11px] font-bold uppercase tracking-wider text-amber-400">
                        School Dean Governance Workspace
                      </span>
                      <h2 className="text-xl font-black mt-1">
                        {managedSchools.length > 0
                          ? managedSchools.map((s) => `${s.code} - ${s.name}`).join(' | ')
                          : 'Assigned School Overview'}
                      </h2>
                      <p className="text-xs text-emerald-200 mt-1 max-w-2xl">
                        Review HoD advancement requests, approve graduations, oversee departmental complaints, and switch the active academic semester.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="px-3 py-1.5 rounded-xl bg-white/10 border border-white/15 font-bold">
                        Active: {settings?.currentSession || '2026/2027'} - {settings?.currentSemester || 'First Semester'}
                      </span>
                      <button
                        type="button"
                        onClick={() => setActiveSubTab('complaints')}
                        className="px-3.5 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold cursor-pointer"
                      >
                        Complaints Queue ({openComplaints.length})
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div className="p-3 rounded-xl bg-white/10 border border-white/10">
                      <div className="text-emerald-200">Departments in School</div>
                      <div className="text-2xl font-black text-amber-400 mt-0.5 tabular-nums">{managedDepts.length}</div>
                    </div>
                    <div className="p-3 rounded-xl bg-white/10 border border-white/10">
                      <div className="text-emerald-200">Accredited Programmes</div>
                      <div className="text-2xl font-black text-amber-400 mt-0.5 tabular-nums">{managedProgs.length}</div>
                    </div>
                    <div className="p-3 rounded-xl bg-white/10 border border-white/10">
                      <div className="text-emerald-200">Pending HoD Advancements</div>
                      <div className="text-2xl font-black text-amber-400 mt-0.5 tabular-nums">{pendingAdvReqs.length}</div>
                    </div>
                    <div className="p-3 rounded-xl bg-white/10 border border-white/10">
                      <div className="text-emerald-200">Open Result Complaints</div>
                      <div className="text-2xl font-black text-amber-400 mt-0.5 tabular-nums">{openComplaints.length}</div>
                    </div>
                  </div>
                </div>

                <ProgressionDashboard onDataChanged={() => void loadData()} />
              </div>
            );
          })()}

          {/* ==================== 2. 4-LEVEL HIERARCHY: SCHOOLS, DEPARTMENTS, PROGRAMMES & COURSES ==================== */}
          {safeActiveSubTab === 'registrar_academics' && (
            <div className="space-y-6">
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                      4-Level Academic Hierarchy - School &gt; Department &gt; Programme &gt; Course
                    </span>
                    <h2 className="text-lg font-black text-slate-900 dark:text-white">
                      Schools, Departments, Programmes &amp; Course Curriculum
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {role === 'REGISTRAR'
                        ? 'Manage academic departments and programmes. Course creation, editing, and publishing are managed by HODs and Academic Administrators.'
                        : 'Organize schools, departments, programmes, and published courses across the 4-level institutional hierarchy.'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    {isSuperAdmin && (
                      <button
                        onClick={() => openSchoolModal()}
                        className="px-3.5 py-2 bg-emerald-950 hover:bg-emerald-900 text-amber-300 font-bold text-xs rounded-xl flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                      >
                        <Plus className="w-4 h-4" /> Create School
                      </button>
                    )}
                    <button
                      onClick={() => openDeptModal()}
                      className="px-3.5 py-2 bg-slate-800 hover:bg-slate-900 text-white font-bold text-xs rounded-xl flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <Plus className="w-4 h-4" /> Create Department
                    </button>
                    <button
                      onClick={() => openProgModal()}
                      className="px-3.5 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs rounded-xl flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <Plus className="w-4 h-4" /> Create Programme
                    </button>
                    {role !== 'REGISTRAR' && (
                      <button
                        onClick={() => openCourseModal()}
                        className="px-3.5 py-2 bg-emerald-800 hover:bg-emerald-900 text-white font-bold text-xs rounded-xl flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                      >
                        <Plus className="w-4 h-4" /> Create Course
                      </button>
                    )}
                  </div>
                </div>

                {/* 4-Level Breadcrumb Bar */}
                <div className="flex flex-wrap items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setAcadSchoolFilter('');
                      setAcadDeptFilter('');
                      setAcadProgFilter('');
                    }}
                    className={`font-bold cursor-pointer hover:underline ${
                      !acadSchoolFilter && !acadDeptFilter && !acadProgFilter
                        ? 'text-emerald-800 dark:text-emerald-300'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    All Schools ({schools.length})
                  </button>
                  {acadSchoolFilter && (
                    <>
                      <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                      <button
                        type="button"
                        onClick={() => {
                          setAcadDeptFilter('');
                          setAcadProgFilter('');
                        }}
                        className="font-bold text-emerald-800 dark:text-emerald-300 hover:underline cursor-pointer"
                      >
                        {schools.find((s) => s.id === acadSchoolFilter)?.name || acadSchoolFilter}
                      </button>
                    </>
                  )}
                  {acadDeptFilter && (
                    <>
                      <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                      <button
                        type="button"
                        onClick={() => setAcadProgFilter('')}
                        className="font-bold text-emerald-800 dark:text-emerald-300 hover:underline cursor-pointer"
                      >
                        {departments.find((d) => d.id === acadDeptFilter)?.name || acadDeptFilter}
                      </button>
                    </>
                  )}
                  {acadProgFilter && (
                    <>
                      <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                      <span className="font-bold text-amber-700 dark:text-amber-300">
                        {programmes.find((p) => p.id === acadProgFilter)?.name || acadProgFilter}
                      </span>
                    </>
                  )}
                </div>

                <WildcardFilterBar
                  query={acadQuery}
                  onQueryChange={setAcadQuery}
                  placeholder="Wildcard filter schools, departments, programmes & courses (e.g. AGT*, *Fisheries*, ND*)..."
                  totalCount={schools.length + departments.length + programmes.length + courses.length}
                  filteredCount={filteredSchools.length + filteredDepartments.length + filteredProgrammes.length + filteredAcadCourses.length}
                  facets={[
                    {
                      key: 'school',
                      label: 'School',
                      value: acadSchoolFilter,
                      onChange: (val) => {
                        setAcadSchoolFilter(val);
                        setAcadDeptFilter('');
                        setAcadProgFilter('');
                      },
                      options: schools.map((s) => ({ value: s.id, label: `${s.code} - ${s.name}` })),
                    },
                    {
                      key: 'dept',
                      label: 'Department',
                      value: acadDeptFilter,
                      onChange: (val) => {
                        setAcadDeptFilter(val);
                        setAcadProgFilter('');
                      },
                      options: departments
                        .filter((d) => !acadSchoolFilter || d.schoolId === acadSchoolFilter)
                        .map((d) => ({ value: d.id, label: `${d.code} - ${d.name}` })),
                    },
                    {
                      key: 'level',
                      label: 'Course Level',
                      value: acadLevelFilter,
                      onChange: setAcadLevelFilter,
                      options: [
                        { value: 'Basic Year 1', label: 'Basic Year 1' },
                        { value: 'ND I', label: 'ND I' },
                        { value: 'ND II', label: 'ND II' },
                        { value: 'HND I', label: 'HND I' },
                        { value: 'HND II', label: 'HND II' },
                      ],
                    },
                  ]}
                />
              </div>

              {/* Schools Table */}
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-3">
                <h3 className="text-sm font-black text-slate-900 dark:text-white">
                  Academic Schools ({filteredSchools.length})
                </h3>
                <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 uppercase font-bold text-[11px]">
                      <tr>
                        <th className="p-3">Code</th>
                        <th className="p-3">School Name</th>
                        <th className="p-3">Dean</th>
                        <th className="p-3 text-center">Departments</th>
                        <th className="p-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {filteredSchools.map((sch) => {
                        const deptCount = departments.filter((d) => d.schoolId === sch.id).length;
                        return (
                          <tr key={sch.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                            <td className="p-3 font-mono font-bold text-emerald-800 dark:text-emerald-400">
                              {sch.code}
                            </td>
                            <td className="p-3">
                              <button
                                type="button"
                                onClick={() => {
                                  setAcadSchoolFilter(sch.id);
                                  setAcadDeptFilter('');
                                  setAcadProgFilter('');
                                }}
                                className="font-bold text-slate-900 dark:text-white hover:text-emerald-700 cursor-pointer text-left"
                              >
                                {sch.name}
                              </button>
                            </td>
                            <td className="p-3 text-slate-600 dark:text-slate-300">
                              {sch.deanName || 'Unassigned'}
                            </td>
                            <td className="p-3 text-center font-bold tabular-nums">{deptCount}</td>
                            <td className="p-3 text-right whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => {
                                  setAcadSchoolFilter(sch.id);
                                  setAcadDeptFilter('');
                                  setAcadProgFilter('');
                                }}
                                className="px-2 py-1 text-[11px] font-bold bg-slate-100 dark:bg-slate-800 rounded mr-1 cursor-pointer"
                              >
                                Drill Down
                              </button>
                              {isSuperAdmin && (
                                <>
                                  <button
                                    onClick={() => openSchoolModal(sch)}
                                    className="p-1.5 text-amber-600 hover:bg-amber-50 rounded-lg cursor-pointer"
                                    title="Edit School"
                                  >
                                    <Edit className="w-3.5 h-3.5" />
                                  </button>
                                  {renderDeleteButton(`sch-${sch.id}`, async () => {
                                    await api.deleteSchool(sch.id);
                                    setConfirmDeleteKey(null);
                                    notify('School deleted.');
                                    loadData();
                                  })}
                                </>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Departments Table */}
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-3">
                <h3 className="text-sm font-black text-slate-900 dark:text-white">
                  Academic Departments ({filteredDepartments.length})
                </h3>
                <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 uppercase font-bold text-[11px]">
                      <tr>
                        <th className="p-3">Code</th>
                        <th className="p-3">Department Name</th>
                        <th className="p-3">School</th>
                        <th className="p-3 text-center">Programmes</th>
                        <th className="p-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {filteredDepartments.map((dept) => {
                        const deptProgCount = programmes.filter((p) => p.departmentId === dept.id).length;
                        const sch = schools.find((s) => s.id === dept.schoolId);
                        return (
                          <tr key={dept.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                            <td className="p-3 font-mono font-bold text-emerald-800 dark:text-emerald-400">
                              {dept.code}
                            </td>
                            <td className="p-3">
                              <button
                                type="button"
                                onClick={() => {
                                  if (dept.schoolId) setAcadSchoolFilter(dept.schoolId);
                                  setAcadDeptFilter(dept.id);
                                  setAcadProgFilter('');
                                }}
                                className="font-bold text-slate-900 dark:text-white hover:text-emerald-700 cursor-pointer text-left"
                              >
                                {dept.name}
                              </button>
                            </td>
                            <td className="p-3 text-slate-600 dark:text-slate-300">
                              {sch?.name || dept.schoolId || '-'}
                            </td>
                            <td className="p-3 text-center font-bold tabular-nums">{deptProgCount}</td>
                            <td className="p-3 text-right whitespace-nowrap">
                              <button
                                onClick={() => openDeptModal(dept)}
                                className="p-1.5 text-amber-600 hover:bg-amber-50 rounded-lg cursor-pointer"
                                title="Edit Department"
                              >
                                <Edit className="w-3.5 h-3.5" />
                              </button>
                              {renderDeleteButton(`dept-${dept.id}`, async () => {
                                await api.deleteDepartment(dept.id);
                                setConfirmDeleteKey(null);
                                notify('Department deleted.');
                                loadData();
                              })}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Programmes Table */}
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-3">
                <h3 className="text-sm font-black text-slate-900 dark:text-white">
                  Academic Programmes ({filteredProgrammes.length})
                </h3>
                <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 uppercase font-bold text-[11px]">
                      <tr>
                        <th className="p-3">Code</th>
                        <th className="p-3">Programme Name</th>
                        <th className="p-3">Department</th>
                        <th className="p-3">Qualification</th>
                        <th className="p-3 text-center">Duration</th>
                        <th className="p-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {filteredProgrammes.map((prog) => {
                        const dept = departments.find((d) => d.id === prog.departmentId);
                        return (
                          <tr key={prog.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                            <td className="p-3 font-mono font-bold text-emerald-800 dark:text-emerald-400">
                              {prog.code}
                            </td>
                            <td className="p-3">
                              <button
                                type="button"
                                onClick={() => {
                                  if (dept?.schoolId) setAcadSchoolFilter(dept.schoolId);
                                  setAcadDeptFilter(prog.departmentId);
                                  setAcadProgFilter(prog.id);
                                }}
                                className="font-bold text-slate-900 dark:text-white hover:text-emerald-700 cursor-pointer text-left"
                              >
                                {prog.name}
                              </button>
                            </td>
                            <td className="p-3 text-slate-600 dark:text-slate-300">{dept?.name || prog.departmentId}</td>
                            <td className="p-3">
                              <span className="px-2 py-0.5 bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 rounded font-bold text-[11px]">
                                {prog.certificationLevel || prog.qualification}
                              </span>
                            </td>
                            <td className="p-3 text-center tabular-nums">{prog.durationYears} yr(s)</td>
                            <td className="p-3 text-right whitespace-nowrap">
                              <button
                                onClick={() => openProgModal(prog)}
                                className="p-1.5 text-amber-600 hover:bg-amber-50 rounded-lg cursor-pointer"
                                title="Edit Programme"
                              >
                                <Edit className="w-3.5 h-3.5" />
                              </button>
                              {renderDeleteButton(`prog-${prog.id}`, async () => {
                                await api.deleteProgramme(prog.id);
                                setConfirmDeleteKey(null);
                                notify('Programme deleted.');
                                loadData();
                              })}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Courses Table */}
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-black text-slate-900 dark:text-white">
                    Curriculum Courses ({filteredAcadCourses.length})
                  </h3>
                  {role === 'REGISTRAR' && (
                    <span className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[11px] font-semibold">
                      Read-Only View - Course creation &amp; publishing managed by HOD
                    </span>
                  )}
                </div>
                <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 uppercase font-bold text-[11px]">
                      <tr>
                        <th className="p-3">Code</th>
                        <th className="p-3">Course Title</th>
                        <th className="p-3">Department</th>
                        <th className="p-3">Programme</th>
                        <th className="p-3 text-center">Units</th>
                        <th className="p-3">Level - Semester</th>
                        <th className="p-3">Status</th>
                        <th className="p-3">Assigned Lecturer</th>
                        <th className="p-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {filteredAcadCourses.map((crs) => {
                        const dept = departments.find((d) => d.id === crs.departmentId);
                        const prog = programmes.find((p) => p.id === crs.programmeId);
                        const isPub = crs.isPublished !== false;
                        return (
                          <tr key={crs.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                            <td className="p-3 font-mono font-bold text-emerald-900 dark:text-emerald-400">
                              {crs.code}
                            </td>
                            <td className="p-3 font-semibold text-slate-900 dark:text-white">{crs.title}</td>
                            <td className="p-3 text-slate-600 dark:text-slate-300">{dept?.code || crs.departmentId}</td>
                            <td className="p-3 text-slate-600 dark:text-slate-300">{prog?.code || crs.programmeId || '-'}</td>
                            <td className="p-3 text-center font-bold tabular-nums">{crs.creditUnits}</td>
                            <td className="p-3 text-slate-600 dark:text-slate-300">
                              {crs.level} - {crs.semester}
                            </td>
                            <td className="p-3">
                              <span
                                className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                  isPub
                                    ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                    : 'bg-slate-100 text-slate-600 border border-slate-200'
                                }`}
                              >
                                {isPub ? 'Published' : 'Draft'}
                              </span>
                            </td>
                            <td className="p-3 text-slate-700 dark:text-slate-300">
                              {crs.lecturerName || 'Unassigned (Pending HOD)'}
                            </td>
                            <td className="p-3 text-right whitespace-nowrap space-x-1">
                              <button
                                type="button"
                                onClick={() => void openCourseReportModal(crs)}
                                className="px-2 py-1 text-[11px] font-bold bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200 rounded cursor-pointer"
                                title="View Registered vs Not-Registered Report"
                              >
                                Reg Report
                              </button>
                              {role !== 'REGISTRAR' && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => void handleToggleCoursePublish(crs)}
                                    className="px-2 py-1 text-[11px] font-bold bg-slate-100 hover:bg-slate-200 text-slate-800 rounded cursor-pointer"
                                  >
                                    {isPub ? 'Unpublish' : 'Publish'}
                                  </button>
                                  <button
                                    onClick={() => openCourseModal(crs)}
                                    className="p-1.5 text-amber-600 hover:bg-amber-50 rounded-lg cursor-pointer"
                                    title="Edit Course"
                                  >
                                    <Edit className="w-3.5 h-3.5" />
                                  </button>
                                  {renderDeleteButton(`crs-${crs.id}`, async () => {
                                    await api.deleteCourse(crs.id);
                                    setConfirmDeleteKey(null);
                                    notify('Course deleted.');
                                    loadData();
                                  })}
                                </>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* ==================== 3. HOD: COURSES, PUBLISHING & LECTURER ALLOCATION ==================== */}
          {safeActiveSubTab === 'hod_allocation' && (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                    Head of Department (HOD) Workflow
                  </span>
                  <h2 className="text-lg font-black text-slate-900 dark:text-white">
                    Departmental Course Authoring, Publishing &amp; Lecturer Allocation
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Create, edit, publish/unpublish departmental courses, inspect registration coverage reports, and assign lecturers.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => openCourseModal()}
                  className="px-4 py-2 bg-emerald-800 hover:bg-emerald-900 text-white font-bold text-xs rounded-xl flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-4 h-4" /> Create Course
                </button>
              </div>

              <WildcardFilterBar
                query={hodQuery}
                onQueryChange={setHodQuery}
                placeholder="Wildcard filter courses or lecturers (e.g. AGT*, *Okon*)..."
                totalCount={filteredHodCourses.length}
                filteredCount={filteredHodCourses.length}
                facets={
                  user?.role === 'HOD'
                    ? []
                    : [
                        {
                          key: 'dept',
                          label: 'Department',
                          value: hodDeptFilter,
                          onChange: setHodDeptFilter,
                          options: departments.map((d) => ({ value: d.id, label: d.name })),
                        },
                      ]
                }
              />

              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 uppercase font-bold text-[11px]">
                    <tr>
                      <th className="p-3">Course &amp; Full Title</th>
                      <th className="p-3">Level - Semester</th>
                      <th className="p-3">Publish</th>
                      <th className="p-3">Current Lecturer</th>
                      <th className="p-3">Assign To Lecturer</th>
                      <th className="p-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {filteredHodCourses.map((crs) => {
                      const dept = departments.find((d) => d.id === crs.departmentId);
                      const isPub = crs.isPublished !== false;
                      return (
                      <tr key={crs.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                        <td className="p-3">
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-bold text-emerald-900 dark:text-emerald-400">{crs.code}</span>
                            {dept?.code && (
                              <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-bold text-slate-600 dark:text-slate-300">
                                {dept.code}
                              </span>
                            )}
                          </div>
                          <div className="font-semibold text-slate-900 dark:text-white">{crs.title}</div>
                        </td>
                        <td className="p-3 text-slate-600 dark:text-slate-300">
                          {crs.level} - {crs.semester} ({crs.creditUnits}U)
                        </td>
                        <td className="p-3">
                          <button
                            type="button"
                            onClick={() => void handleToggleCoursePublish(crs)}
                            className={`px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer ${
                              isPub
                                ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                                : 'bg-slate-100 text-slate-600 border border-slate-300'
                            }`}
                          >
                            {isPub ? 'Published' : 'Unpublished'}
                          </button>
                        </td>
                        <td className="p-3">
                          <span
                            className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                              crs.lecturerId
                                ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                : 'bg-amber-50 text-amber-800 border border-amber-200'
                            }`}
                          >
                            {crs.lecturerName || 'Unassigned'}
                          </span>
                        </td>
                        <td className="p-3">
                          <select
                            value={hodLecturerSelection[crs.id] ?? crs.lecturerId ?? ''}
                            onChange={(e) =>
                              setHodLecturerSelection((prev) => ({ ...prev, [crs.id]: e.target.value }))
                            }
                            className="w-full max-w-[200px] p-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                          >
                            <option value="">-- Select Lecturer --</option>
                            {lecturers.map((l) => (
                              <option key={l.id} value={l.id}>
                                {l.fullName} ({l.role})
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="p-3 text-right whitespace-nowrap space-x-1">
                          <button
                            onClick={() => handleAssignLecturer(crs)}
                            className="px-2.5 py-1.5 bg-emerald-800 hover:bg-emerald-900 text-white font-bold rounded-lg text-[11px] cursor-pointer whitespace-nowrap"
                          >
                            Assign
                          </button>
                          <button
                            type="button"
                            onClick={() => void openCourseReportModal(crs)}
                            className="px-2 py-1.5 bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200 font-bold rounded-lg text-[11px] cursor-pointer whitespace-nowrap"
                          >
                            Reg Report
                          </button>
                          <button
                            onClick={() => openCourseModal(crs)}
                            className="p-1.5 text-amber-600 hover:bg-amber-50 rounded-lg cursor-pointer"
                            title="Edit Course"
                          >
                            <Edit className="w-3.5 h-3.5" />
                          </button>
                          {renderDeleteButton(`hod-crs-${crs.id}`, async () => {
                            await api.deleteCourse(crs.id);
                            setConfirmDeleteKey(null);
                            notify('Course deleted.');
                            loadData();
                          })}
                        </td>
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ==================== 4. EXAM OFFICER APPROVALS (COURSE REGS + RESULTS) ==================== */}
          {safeActiveSubTab === 'exam_approvals' && (
            <div className="space-y-6">
              {/* Panel A: HOD course registration approval; full-access roles may also review */}
              {user?.role !== 'EXAM_OFFICER' && <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-4">
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                    HOD Registration Approval
                  </span>
                  <h2 className="text-lg font-black text-slate-900 dark:text-white">
                    Course Reg. and Results Approvals
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Verify and approve courses registered by students before exam clearance slips are finalized.
                  </p>
                </div>

                <WildcardFilterBar
                  query={examRegQuery}
                  onQueryChange={setExamRegQuery}
                  placeholder="Wildcard filter registrations (e.g. *Eghosa*, EDOCASTI/*)..."
                  totalCount={registrations.length}
                  filteredCount={filteredRegistrations.length}
                  facets={[
                    {
                      key: 'status',
                      label: 'Status',
                      value: examRegStatusFilter,
                      onChange: setExamRegStatusFilter,
                      options: [
                        { value: 'SUBMITTED', label: 'Pending Approval (SUBMITTED)' },
                        { value: 'APPROVED_BY_HOD', label: 'Approved by HOD' },
                        { value: 'REJECTED', label: 'Rejected' },
                      ],
                    },
                  ]}
                />

                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 dark:border-emerald-900/60 dark:bg-emerald-950/30">
                  <div className="flex items-center gap-3 text-xs text-slate-700 dark:text-slate-200">
                    <label className="inline-flex items-center gap-2 font-semibold">
                      <input
                        type="checkbox"
                        checked={allPendingRegistrationsSelected}
                        disabled={pendingFilteredRegistrationIds.length === 0}
                        onChange={(e) =>
                          setSelectedRegistrationIds((current) =>
                            e.target.checked
                              ? Array.from(new Set([...current, ...pendingFilteredRegistrationIds]))
                              : current.filter((id) => !pendingFilteredRegistrationIds.includes(id))
                          )
                        }
                        className="h-4 w-4 rounded border-slate-300"
                      />
                      Select all filtered pending ({pendingFilteredRegistrationIds.length})
                    </label>
                    <span>{selectedRegistrationIds.filter((id) => pendingFilteredRegistrationIds.includes(id)).length} selected</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleBulkApproveRegistrations(selectedRegistrationIds)}
                    disabled={!selectedRegistrationIds.some((id) => pendingFilteredRegistrationIds.includes(id))}
                    className="px-4 py-2 bg-emerald-800 hover:bg-emerald-900 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold text-xs rounded-lg inline-flex items-center gap-2"
                  >
                    <CheckCheck className="w-4 h-4" /> Approve Selected Registrations
                  </button>
                </div>

                <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 uppercase font-bold text-[11px]">
                      <tr>
                        <th className="p-3">Select</th>
                        <th className="p-3">Student</th>
                        <th className="p-3">Level - Period</th>
                        <th className="p-3">Registered Course Details</th>
                        <th className="p-3 text-center">Credits</th>
                        <th className="p-3">Status</th>
                        <th className="p-3 text-right">HOD Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {filteredRegistrations.map((reg) => {
                        const std = students.find((s) => s.id === reg.studentId);
                        const isPending = reg.status === 'SUBMITTED';
                        const isApproved = reg.status === 'APPROVED_BY_HOD';
                        return (
                          <tr key={reg.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                            <td className="p-3">
                              {isPending ? (
                                <input
                                  type="checkbox"
                                  aria-label={`Select registration for ${std?.fullName || reg.studentId}`}
                                  checked={selectedRegistrationIds.includes(reg.id)}
                                  onChange={(e) =>
                                    setSelectedRegistrationIds((current) =>
                                      e.target.checked
                                        ? [...current, reg.id]
                                        : current.filter((id) => id !== reg.id)
                                    )
                                  }
                                  className="h-4 w-4 rounded border-slate-300"
                                />
                              ) : <span className="text-slate-300">-</span>}
                            </td>
                            <td className="p-3">
                              <div className="font-bold text-slate-900 dark:text-white">
                                {std?.fullName || reg.studentId}
                              </div>
                              <div className="font-mono text-[11px] text-slate-500">
                                {std?.matricNumber || ''}
                              </div>
                            </td>
                            <td className="p-3 text-slate-600 dark:text-slate-300">
                              {reg.level} - {reg.session} ({reg.semester})
                            </td>
                            <td className="p-3">
                              <button
                                type="button"
                                onClick={() => setReviewRegistration(reg)}
                                className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-emerald-900 font-bold text-xs hover:bg-emerald-100 dark:bg-emerald-950/30 dark:border-emerald-800 dark:text-emerald-300"
                              >
                                Review Courses ({reg.courseIds.length})
                              </button>
                            </td>
                            <td className="p-3 text-center font-bold tabular-nums">{reg.totalCredits}</td>
                            <td className="p-3">
                              <span
                                className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                                  isApproved
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : reg.status === 'REJECTED'
                                    ? 'bg-red-100 text-red-800'
                                    : 'bg-amber-100 text-amber-800'
                                }`}
                              >
                                {reg.status}
                              </span>
                              {reg.status === 'REJECTED' && reg.rejectionComment && (
                                <div className="mt-1 text-[10px] text-red-700 max-w-[200px] truncate" title={reg.rejectionComment}>
                                  Reason: {reg.rejectionComment}
                                </div>
                              )}
                            </td>
                            <td className="p-3 text-right space-x-1.5 whitespace-nowrap">
                              {isPending && (
                                <button
                                  onClick={() => handleApproveRegistration(reg.id)}
                                  className="px-2.5 py-1 bg-emerald-800 hover:bg-emerald-900 text-white font-bold rounded text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <CheckCircle className="w-3 h-3" /> Approve
                                </button>
                              )}
                              {isPending && (
                                <button
                                  type="button"
                                  onClick={() => handleOpenRejectRegistration(reg)}
                                  className="px-2.5 py-1 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 font-bold rounded text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <XCircle className="w-3 h-3" /> Reject
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>}

              {/* Panel B: Exam Officer result moderation and publication */}
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <span className="text-[11px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                      {user?.role === 'HOD' ? 'HOD Approval Gate 1' : 'Examination Officer Gate 2'}
                    </span>
                    <h2 className="text-lg font-black text-slate-900 dark:text-white">
                      {user?.role === 'HOD' ? 'Departmental Result Review & Approval' : 'Lecturer CA &amp; Exam Score Moderation &amp; Publishing'}
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {user?.role === 'HOD' ? 'Review results submitted by lecturers in your department and approve them for Exam Officer moderation. Students cannot see results at this stage.' : 'Only HOD-approved results are eligible for Exam Officer moderation and publication. Students see results only after publication.'}
                    </p>
                  </div>

                  {user?.role !== 'HOD' && filteredExamResults.some((r) => r.status === 'HOD_APPROVED') && (
                    <button
                      type="button"
                      disabled={publishingResults}
                      onClick={() =>
                        handleBulkPublishResults(
                          filteredExamResults.filter((r) => r.status === 'HOD_APPROVED').map((r) => r.id)
                        )
                      }
                      className="px-4 py-2 bg-emerald-800 hover:bg-emerald-900 disabled:opacity-60 disabled:cursor-not-allowed text-white font-bold text-xs rounded-xl flex items-center gap-1.5 cursor-pointer shadow-xs whitespace-nowrap"
                    >
                      <CheckCheck className="w-4 h-4 text-amber-300" />
                      {publishingResults ? 'Publishing...' : 'Moderate & Publish All HOD-Approved'}
                      {' '}({filteredExamResults.filter((r) => r.status === 'HOD_APPROVED').length})
                    </button>
                  )}
                </div>

                <WildcardFilterBar
                  query={examResQuery}
                  onQueryChange={setExamResQuery}
                  placeholder="Wildcard filter results (e.g. AGT*, *Blessing*, A)..."
                  totalCount={results.length}
                  filteredCount={filteredExamResults.length}
                  facets={[
                    {
                      key: 'course',
                      label: 'Course',
                      value: examResCourseFilter,
                      onChange: setExamResCourseFilter,
                      options: courses.map((c) => ({ value: c.id, label: `${c.code} - ${c.title}` })),
                    },
                    {
                      key: 'status',
                      label: 'Status',
                      value: examResStatusFilter,
                      onChange: setExamResStatusFilter,
                      options: [
                        { value: 'SUBMITTED', label: 'Awaiting HOD Approval' },
                        { value: 'HOD_APPROVED', label: 'Awaiting Exam Officer Moderation' },
                        { value: 'RETURNED_FOR_CORRECTION', label: 'Returned for Correction' },
                        { value: 'REJECTED', label: 'Rejected' },
                        { value: 'PUBLISHED', label: 'Published to Students' },
                        { value: 'DRAFT', label: 'Draft' },
                      ],
                    },
                  ]}
                />

                {(user?.role === 'HOD' || isSuperAdmin) && (
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-4">
                        <p className="text-xs font-semibold text-slate-500">Students with passing results (40+)</p>
                        <p className="text-2xl font-black text-emerald-700 dark:text-emerald-400">
                          {new Set(filteredExamResults.filter((r) => Number(r.totalScore) >= 40).map((r) => r.studentId)).size}
                        </p>
                      </div>
                      <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-4">
                        <p className="text-xs font-semibold text-slate-500">Students with failing results (below 40)</p>
                        <p className="text-2xl font-black text-rose-700 dark:text-rose-400">
                          {new Set(filteredExamResults.filter((r) => Number(r.totalScore) < 40).map((r) => r.studentId)).size}
                        </p>
                      </div>
                      <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-4">
                        <p className="text-xs font-semibold text-slate-500">Awaiting HOD approval</p>
                        <p className="text-2xl font-black text-slate-900 dark:text-white">
                          {filteredExamResults.filter((r) => r.status === 'SUBMITTED').length}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 p-3">
                      <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={
                            filteredExamResults.filter((r) => r.status === 'SUBMITTED').length > 0 &&
                            filteredExamResults.filter((r) => r.status === 'SUBMITTED').every((r) => selectedHodResultIds.includes(r.id))
                          }
                          onChange={(event) => {
                            const eligibleIds = filteredExamResults.filter((r) => r.status === 'SUBMITTED').map((r) => r.id);
                            setSelectedHodResultIds(event.target.checked ? eligibleIds : []);
                          }}
                          className="h-4 w-4 rounded border-slate-300"
                        />
                        Select all awaiting HOD approval
                      </label>
                      <div className="flex items-center gap-3">
                        <span className="text-xs text-slate-600 dark:text-slate-300">
                          {selectedHodResultIds.filter((id) => filteredExamResults.some((r) => r.id === id && r.status === 'SUBMITTED')).length} selected
                        </span>
                        <button
                          type="button"
                          disabled={approvingHodResults || !selectedHodResultIds.some((id) => filteredExamResults.some((r) => r.id === id && r.status === 'SUBMITTED'))}
                          onClick={handleBulkHodApproveResults}
                          className="px-4 py-2 bg-emerald-800 hover:bg-emerald-900 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold text-xs rounded-lg cursor-pointer"
                        >
                          {approvingHodResults ? 'Approving...' : 'Approve Selected for Exam Moderation'}
                        </button>
                      </div>
                    </div>
                    <p className="text-[11px] text-slate-500">
                      Pass/fail figures count distinct students represented in the current filtered results. A student may appear in both groups when different course results have different outcomes.
                    </p>
                  </div>
                )}

                {(user?.role === 'EXAM_OFFICER' || isSuperAdmin) && (
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-4">
                        <p className="text-xs font-semibold text-slate-500">Students with passing results (40+)</p>
                        <p className="text-2xl font-black text-emerald-700 dark:text-emerald-400">
                          {new Set(filteredExamResults.filter((r) => Number(r.totalScore) >= 40).map((r) => r.studentId)).size}
                        </p>
                      </div>
                      <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-4">
                        <p className="text-xs font-semibold text-slate-500">Students with failing results (below 40)</p>
                        <p className="text-2xl font-black text-rose-700 dark:text-rose-400">
                          {new Set(filteredExamResults.filter((r) => Number(r.totalScore) < 40).map((r) => r.studentId)).size}
                        </p>
                      </div>
                      <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-4">
                        <p className="text-xs font-semibold text-slate-500">Awaiting Exam Officer moderation</p>
                        <p className="text-2xl font-black text-slate-900 dark:text-white">
                          {filteredExamResults.filter((r) => r.status === 'HOD_APPROVED').length}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 p-3">
                      <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={
                            filteredExamResults.filter((r) => r.status === 'HOD_APPROVED').length > 0 &&
                            filteredExamResults.filter((r) => r.status === 'HOD_APPROVED').every((r) => selectedExamOfficerResultIds.includes(r.id))
                          }
                          onChange={(event) => {
                            const eligibleIds = filteredExamResults.filter((r) => r.status === 'HOD_APPROVED').map((r) => r.id);
                            setSelectedExamOfficerResultIds(event.target.checked ? eligibleIds : []);
                          }}
                          className="h-4 w-4 rounded border-slate-300"
                        />
                        Select all awaiting Exam Officer moderation
                      </label>
                      <div className="flex items-center gap-3">
                        <span className="text-xs text-slate-600 dark:text-slate-300">
                          {selectedExamOfficerResultIds.filter((id) => filteredExamResults.some((r) => r.id === id && r.status === 'HOD_APPROVED')).length} selected
                        </span>
                        <button
                          type="button"
                          disabled={publishingResults || !selectedExamOfficerResultIds.some((id) => filteredExamResults.some((r) => r.id === id && r.status === 'HOD_APPROVED'))}
                          onClick={() => handleBulkPublishResults(selectedExamOfficerResultIds)}
                          className="px-4 py-2 bg-emerald-800 hover:bg-emerald-900 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold text-xs rounded-lg cursor-pointer"
                        >
                          {publishingResults ? 'Moderating & Publishing...' : 'Moderate & Publish Selected'}
                        </button>
                      </div>
                    </div>
                    <p className="text-[11px] text-slate-500">
                      Pass/fail figures count distinct students represented in the current filtered results. A student may appear in both groups across different courses.
                    </p>
                  </div>
                )}

                <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 uppercase font-bold text-[11px]">
                      <tr>
                        {(user?.role === 'HOD' || isSuperAdmin) && <th className="p-3"><span className="sr-only">Select HOD results</span></th>}
                        {(user?.role === 'EXAM_OFFICER' || isSuperAdmin) && <th className="p-3"><span className="sr-only">Select Exam Officer results</span></th>}
                        <th className="p-3">Course</th>
                        <th className="p-3">Matric No</th>
                        <th className="p-3">Student Name</th>
                        <th className="p-3 text-center">CA / Exam</th>
                        <th className="p-3 text-center">Total</th>
                        <th className="p-3 text-center">Grade</th>
                        <th className="p-3">Status</th>
                        <th className="p-3 text-right">{user?.role === 'HOD' ? 'HOD Action' : 'Exam Officer Action'}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {filteredExamResults.map((r) => {
                        const crs = courses.find((c) => c.id === r.courseId);
                        return (
                          <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                            {(user?.role === 'HOD' || isSuperAdmin) && (
                              <td className="p-3">
                                {r.status === 'SUBMITTED' ? (
                                  <input
                                    type="checkbox"
                                    aria-label={`Select result for ${r.matricNumber}`}
                                    checked={selectedHodResultIds.includes(r.id)}
                                    onChange={(event) => setSelectedHodResultIds((current) =>
                                      event.target.checked
                                        ? [...new Set([...current, r.id])]
                                        : current.filter((id) => id !== r.id)
                                    )}
                                    className="h-4 w-4 rounded border-slate-300"
                                  />
                                ) : null}
                              </td>
                            )}
                            {(user?.role === 'EXAM_OFFICER' || isSuperAdmin) && (
                              <td className="p-3">
                                {r.status === 'HOD_APPROVED' ? (
                                  <input
                                    type="checkbox"
                                    aria-label={`Select result for ${r.matricNumber}`}
                                    checked={selectedExamOfficerResultIds.includes(r.id)}
                                    onChange={(event) => setSelectedExamOfficerResultIds((current) =>
                                      event.target.checked
                                        ? [...new Set([...current, r.id])]
                                        : current.filter((id) => id !== r.id)
                                    )}
                                    className="h-4 w-4 rounded border-slate-300"
                                  />
                                ) : null}
                              </td>
                            )}
                            <td className="p-3">
                              <div className="font-bold font-mono text-emerald-900 dark:text-emerald-400">
                                {r.courseCode || crs?.code || r.courseId}
                              </div>
                              <div className="text-[11px] text-slate-500 max-w-[180px] truncate" title={r.courseTitle || crs?.title}>
                                {r.courseTitle || crs?.title || ''}
                              </div>
                            </td>
                            <td className="p-3 font-mono text-slate-600 dark:text-slate-300">{r.matricNumber}</td>
                            <td className="p-3 font-semibold uppercase text-slate-900 dark:text-white">
                              {r.studentName}
                            </td>
                            <td className="p-3 text-center tabular-nums">
                              {r.caScore} / {r.examScore}
                            </td>
                            <td className="p-3 text-center font-bold tabular-nums">{r.totalScore}</td>
                            <td className="p-3 text-center font-black text-emerald-800 dark:text-emerald-400">
                              {r.grade}
                            </td>
                            <td className="p-3">
                              <span
                                className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                                  r.status === 'PUBLISHED'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : r.status === 'REJECTED'
                                    ? 'bg-red-100 text-red-800'
                                    : r.status === 'RETURNED_FOR_CORRECTION'
                                    ? 'bg-orange-100 text-orange-800'
                                    : 'bg-amber-100 text-amber-800'
                                }`}
                              >
                                {r.status}
                              </span>
                              {(r.rejectionComment || r.returnedComment || r.moderationComment) && (
                                <div className="mt-1 text-[10px] text-slate-500 max-w-[180px] truncate" title={r.rejectionComment || r.returnedComment || r.moderationComment}>
                                  {r.returnedComment || r.rejectionComment || r.moderationComment}
                                </div>
                              )}
                            </td>
                            <td className="p-3 text-right space-x-1.5 whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => openResultReviewModal(r)}
                                className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 font-semibold rounded text-xs inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Eye className="w-3 h-3" /> Review Result
                              </button>
                              {isExactSuperAdmin && (
                                <button
                                  type="button"
                                  onClick={() => openSuperAdminOverrideModal(r)}
                                  className="px-2.5 py-1 bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/40 dark:hover:bg-amber-950/70 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800 font-semibold rounded text-xs inline-flex items-center gap-1 cursor-pointer"
                                  title="Super Admin score override"
                                >
                                  <Edit className="w-3 h-3" /> Override Scores
                                </button>
                              )}
                              {(user?.role === 'HOD' || isSuperAdmin) && r.status === 'SUBMITTED' && (
                                <button
                                  type="button"
                                  onClick={() => handleHodApproveResult(r.id)}
                                  className="px-2.5 py-1 bg-emerald-800 hover:bg-emerald-900 text-white font-semibold rounded text-xs cursor-pointer shadow-2xs whitespace-nowrap"
                                >
                                  Approve
                                </button>
                              )}
                              {user?.role !== 'HOD' && r.status === 'HOD_APPROVED' && (
                                <button
                                  type="button"
                                  onClick={() => handlePublishResult(r.id)}
                                  className="px-2.5 py-1 bg-emerald-800 hover:bg-emerald-900 text-white font-semibold rounded text-xs cursor-pointer shadow-2xs whitespace-nowrap"
                                >
                                  Publish
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* ==================== 4.2 RESULT COMPLAINTS WORKFLOW ==================== */}
          {safeActiveSubTab === 'complaints' && (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                    Academic Result Review Queue
                  </span>
                  <h2 className="text-lg font-black text-slate-900 dark:text-white">
                    Student Result Complaints &amp; Resolution Workflow
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Inspect student result queries, review uploaded evidence, and record official resolution notes.
                  </p>
                </div>
                <span className="px-3 py-1 bg-slate-100 dark:bg-slate-800 rounded-xl text-xs font-bold">
                  {filteredComplaints.length} Complaint(s)
                </span>
              </div>

              <WildcardFilterBar
                query={complaintQuery}
                onQueryChange={setComplaintQuery}
                placeholder="Filter by course code, student name, matric number, or complaint type..."
                totalCount={complaints.length}
                filteredCount={filteredComplaints.length}
                facets={[
                  {
                    key: 'status',
                    label: 'Status',
                    value: complaintStatusFilter,
                    onChange: setComplaintStatusFilter,
                    options: [
                      { value: 'SUBMITTED', label: 'Submitted' },
                      { value: 'UNDER_REVIEW', label: 'Under Review' },
                      { value: 'RESOLVED', label: 'Resolved' },
                      { value: 'REJECTED', label: 'Rejected' },
                    ],
                  },
                ]}
              />

              <div className="space-y-3">
                {filteredComplaints.length === 0 ? (
                  <div className="p-8 text-center rounded-xl border border-dashed border-slate-300 dark:border-slate-700 text-xs text-slate-500">
                    No result complaints match the current filter.
                  </div>
                ) : (
                  filteredComplaints.map((cmp) => {
                    const notesVal = complaintNotesById[cmp.id] ?? cmp.resolutionNotes ?? '';
                    const isBusy = complaintBusyId === cmp.id;
                    return (
                      <div
                        key={cmp.id}
                        className="p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 space-y-3 text-xs"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono font-bold text-emerald-900 dark:text-emerald-300">
                                {cmp.courseCode}
                              </span>
                              <span className="font-bold text-slate-900 dark:text-white">{cmp.courseTitle}</span>
                              <span className="px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 font-bold text-[10px]">
                                {cmp.complaintType}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500 mt-1">
                              Student: <strong>{cmp.studentName}</strong> ({cmp.matricNumber}) - {cmp.session} - {cmp.semester}
                            </div>
                          </div>
                          <span
                            className={`px-2.5 py-1 rounded-lg font-bold text-[11px] ${
                              cmp.status === 'RESOLVED'
                                ? 'bg-emerald-100 text-emerald-800'
                                : cmp.status === 'REJECTED'
                                  ? 'bg-red-100 text-red-800'
                                  : cmp.status === 'UNDER_REVIEW'
                                    ? 'bg-sky-100 text-sky-800'
                                    : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {cmp.status.replace(/_/g, ' ')}
                          </span>
                        </div>

                        <p className="text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 p-3 rounded-lg border border-slate-200 dark:border-slate-700">
                          {cmp.details}
                        </p>

                        {(cmp.supportingDocument || cmp.supportingDocumentUrl) && (
                          <div className="flex items-center gap-2">
                            <a
                              href={cmp.supportingDocumentUrl || cmp.supportingDocument}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1.5 text-sky-700 dark:text-sky-400 font-bold hover:underline"
                            >
                              <Eye className="w-3.5 h-3.5" /> View Supporting Attachment
                            </a>
                          </div>
                        )}

                        <div className="grid grid-cols-1 md:grid-cols-[1fr_auto] gap-2 items-center">
                          <input
                            type="text"
                            value={notesVal}
                            onChange={(e) =>
                              setComplaintNotesById((prev) => ({ ...prev, [cmp.id]: e.target.value }))
                            }
                            placeholder="Enter official resolution notes (required for Resolve / Reject)..."
                            className="w-full p-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                          />
                          <div className="flex flex-wrap items-center gap-1.5">
                            {cmp.status === 'SUBMITTED' && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleUpdateComplaintStatus(cmp, 'UNDER_REVIEW')}
                                className="px-3 py-1.5 bg-sky-700 hover:bg-sky-800 text-white font-bold rounded-lg cursor-pointer disabled:opacity-50"
                              >
                                Mark Under Review
                              </button>
                            )}
                            {cmp.status !== 'RESOLVED' && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleUpdateComplaintStatus(cmp, 'RESOLVED')}
                                className="px-3 py-1.5 bg-emerald-800 hover:bg-emerald-900 text-white font-bold rounded-lg cursor-pointer disabled:opacity-50"
                              >
                                Resolve
                              </button>
                            )}
                            {cmp.status !== 'REJECTED' && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleUpdateComplaintStatus(cmp, 'REJECTED')}
                                className="px-3 py-1.5 bg-red-700 hover:bg-red-800 text-white font-bold rounded-lg cursor-pointer disabled:opacity-50"
                              >
                                Reject
                              </button>
                            )}
                          </div>
                        </div>

                        {cmp.resolvedBy && (
                          <div className="text-[11px] text-slate-500">
                            Handled by: <strong>{cmp.resolvedBy}</strong>
                            {cmp.resolvedAt ? ` - ${new Date(cmp.resolvedAt).toLocaleString('en-GB')}` : ''}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {/* ==================== 4.5. ACADEMIC PROGRESSION ==================== */}
          {safeActiveSubTab === 'progression' && (
            <ProgressionDashboard onDataChanged={() => void loadData()} />
          )}

          {/* ==================== 5. REGISTRAR: TRANSCRIPTS & FINAL CERTIFICATES ==================== */}
          {safeActiveSubTab === 'registrar_docs' && (
            <div className="space-y-6">
              {/* Generate Form */}
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-4">
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                    Office of the College Registrar
                  </span>
                  <h2 className="text-lg font-black text-slate-900 dark:text-white">
                    Generate Student Transcript, Statement of Result &amp; Final Certificate
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Generating a Transcript, Statement of Result or Final Certificate automatically issues its catalogue-based invoice. Students unlock and download the document after payment is verified.
                  </p>
                </div>

                <form onSubmit={handleGenerateDocument} className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                  <div className="lg:col-span-2">
                    <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                      Select Matriculated Student *
                    </label>
                    <select
                      required
                      value={docForm.studentId}
                      onChange={(e) => {
                        setDocForm({ ...docForm, studentId: e.target.value });
                        setDocFeedback(null);
                      }}
                      className="w-full p-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                    >
                      <option value="">-- Choose Student --</option>
                      {students.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.fullName} ({s.matricNumber} - {s.progressionStage === 'GRADUATED' ? 'GRADUATED' : s.level} - CGPA {Number(s.cgpa).toFixed(2)})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                      Document Type *
                    </label>
                    <select
                      value={docForm.type}
                      onChange={(e) => {
                        const t = e.target.value as 'TRANSCRIPT' | 'FINAL_CERTIFICATE' | 'STATEMENT_OF_RESULT';
                        setDocFeedback(null);
                        setDocForm({
                          ...docForm,
                          type: t,
                        });
                      }}
                      className="w-full p-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                    >
                      <option value="TRANSCRIPT">Official Academic Transcript</option>
                  <option value="STATEMENT_OF_RESULT">Official Statement of Result</option>
                      <option value="FINAL_CERTIFICATE">Final Diploma Certificate</option>
                    </select>
                  </div>

                  <div>
                    <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                      Authoritative Bursary Fee (₦)
                    </label>
                    <div className="w-full p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70">
                      {!docForm.studentId ? (
                        <span className="text-slate-400">Select a student to resolve fee</span>
                      ) : docEligibilityLoading ? (
                        <span className="text-slate-500">Resolving from Bursary Catalog...</span>
                      ) : docEligibility?.paymentGate?.documentFeeAmount !== null &&
                        docEligibility?.paymentGate?.documentFeeAmount !== undefined ? (
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-bold text-slate-900 dark:text-white">
                            ₦{Number(docEligibility.paymentGate.documentFeeAmount).toLocaleString('en-NG')}
                          </span>
                          <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                            {docEligibility.paymentGate.documentFeeSource === 'EXISTING_INVOICE_SNAPSHOT'
                              ? 'Invoice Snapshot'
                              : 'Bursary Catalog'}
                          </span>
                        </div>
                      ) : (
                        <span className="font-bold text-red-700 dark:text-red-400">
                          Fee Not Active / Unconfigured
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="lg:col-span-2">
                    <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                      Classification Override (Optional)
                    </label>
                    <input
                      type="text"
                      value={docForm.classification}
                      onChange={(e) => setDocForm({ ...docForm, classification: e.target.value })}
                      placeholder="Auto-computed from CGPA (e.g. Distinction, Upper Credit)..."
                      className="w-full p-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                    />
                  </div>

                  <div className="lg:col-span-2">
                    <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                      Registrar Remarks
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={docForm.remarks}
                        onChange={(e) => setDocForm({ ...docForm, remarks: e.target.value })}
                        placeholder="e.g. Verified for NYSC / Institutional Transfer"
                        className="flex-1 p-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                      />
                      <button
                        type="submit"
                        disabled={
                          docGenerating ||
                          !docForm.studentId ||
                          docEligibilityLoading ||
                          Boolean(docEligibility?.paymentGate?.documentFeeError)
                        }
                        className="px-4 py-2.5 bg-emerald-800 hover:bg-emerald-900 text-white font-bold rounded-xl cursor-pointer whitespace-nowrap disabled:opacity-50"
                      >
                        {docGenerating ? 'Generating...' : 'Generate Document'}
                      </button>
                    </div>
                  </div>
                </form>

                {/* Live Student Eligibility & Payment Reconciliation Panel */}
                {docForm.studentId && (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/40 p-4 text-xs space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-black uppercase tracking-wider text-slate-700 dark:text-slate-200">
                        Live Academic &amp; Financial Readiness Check ({docForm.type === 'FINAL_CERTIFICATE' ? 'Final Certificate' : docForm.type === 'STATEMENT_OF_RESULT' ? 'Statement of Result' : 'Transcript'})
                      </span>
                      {docEligibilityLoading ? (
                        <span className="text-slate-500 font-semibold">Reconciling ledger &amp; graduation standing...</span>
                      ) : docEligibility ? (
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                            docEligibility.alreadyIssued
                              ? 'bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-200'
                              : docEligibility.paymentGate?.eligible && (docForm.type !== 'FINAL_CERTIFICATE' || docEligibility.certificateAllowed)
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
                              : 'bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200'
                          }`}
                        >
                          {docEligibility.alreadyIssued
                            ? 'Already Issued'
                            : docEligibility.paymentGate?.documentFeeError
                            ? 'Blocked - Bursary Fee Catalog Unconfigured'
                            : docForm.type === 'FINAL_CERTIFICATE' && !docEligibility.certificateAllowed
                            ? 'Blocked - Not Yet Graduated'
                            : docEligibility.paymentGate?.eligible
                            ? 'Ready to Generate'
                            : `Blocked - ${docEligibility.paymentGate?.blockingItems?.length || 1} Unpaid Fee Item(s)`}
                        </span>
                      ) : null}
                    </div>

                    {docEligibility && !docEligibilityLoading && (
                      <>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                          <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700">
                            <span className="text-[10px] font-bold uppercase text-slate-500 block">Graduation Stage</span>
                            <span className="font-bold text-slate-900 dark:text-white">
                              {docEligibility.currentStage}
                              {docEligibility.graduationClass ? ` (${docEligibility.graduationClass})` : ''}
                            </span>
                          </div>
                          <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 tabular-nums">
                            <span className="text-[10px] font-bold uppercase text-slate-500 block">Total Settled</span>
                            <span className="font-bold text-emerald-700 dark:text-emerald-400">
                              ₦{Number(docEligibility.paymentGate?.totalPaidAll || 0).toLocaleString('en-NG')}
                            </span>
                          </div>
                          <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 tabular-nums">
                            <span className="text-[10px] font-bold uppercase text-slate-500 block">Compulsory Balance</span>
                            <span className={`font-bold ${Number(docEligibility.paymentGate?.totalOutstandingCompulsory || 0) > 0 ? 'text-red-700 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
                              ₦{Number(docEligibility.paymentGate?.totalOutstandingCompulsory || 0).toLocaleString('en-NG')}
                            </span>
                          </div>
                          <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700">
                            <span className="text-[10px] font-bold uppercase text-slate-500 block">Document Fee Invoice</span>
                            <span className="font-bold text-slate-900 dark:text-white">
                              {docEligibility.paymentGate?.documentFeeStatus || 'NOT_YET_ISSUED'}
                            </span>
                          </div>
                        </div>

                        {docEligibility.paymentGate?.documentFeeError && (
                          <div className="p-2.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-red-900 dark:text-red-200">
                            <strong>Bursary Fee Catalog Requirement:</strong>{' '}
                            {docEligibility.paymentGate.documentFeeError}
                          </div>
                        )}

                        {docForm.type === 'FINAL_CERTIFICATE' && !docEligibility.certificateAllowed && (
                          <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <strong>Graduation Check:</strong> {docEligibility.blockedGraduationReason || 'Final certificate can only be issued to graduated students.'}
                            </div>
                            {docEligibility.graduationEligible && (
                              <button
                                type="button"
                                onClick={() => setActiveSubTab('progression')}
                                className="px-3 py-1 rounded-lg bg-emerald-800 hover:bg-emerald-900 text-white font-bold text-[11px] cursor-pointer shrink-0"
                              >
                                Go to Academic Progression - Graduation Review
                              </button>
                            )}
                          </div>
                        )}

                        {Array.isArray(docEligibility.paymentGate?.blockingItems) && docEligibility.paymentGate.blockingItems.length > 0 && (
                          <div className="p-2.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-red-900 dark:text-red-200 space-y-1">
                            <div className="font-bold">Unpaid / Blocking Fee Items:</div>
                            <ul className="list-disc pl-4 space-y-0.5">
                              {docEligibility.paymentGate.blockingItems.map((item: any) => (
                                <li key={item.id}>
                                  {item.title} ({item.session}) - Due ₦{Number(item.amountDue || 0).toLocaleString('en-NG')}, Paid ₦{Number(item.amountPaid || 0).toLocaleString('en-NG')}, Balance <strong>₦{Number(item.balanceRemaining || 0).toLocaleString('en-NG')}</strong>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {Array.isArray(docEligibility.paymentGate?.pendingVerificationItems) && docEligibility.paymentGate.pendingVerificationItems.length > 0 && (
                          <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200">
                            <strong>Pending Bursary Verification:</strong>{' '}
                            {docEligibility.paymentGate.pendingVerificationItems
                              .map((p: any) => `${p.title} (₦${Number(p.amount || 0).toLocaleString('en-NG')}, Ref: ${p.reference})`)
                              .join('; ')}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                {docFeedback && (
                  <div
                    role="alert"
                    className={`p-3.5 rounded-xl border text-xs font-semibold flex items-start justify-between gap-3 ${
                      docFeedback.type === 'error'
                        ? 'bg-red-50 dark:bg-red-950/60 border-red-300 dark:border-red-800 text-red-900 dark:text-red-200'
                        : 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
                    }`}
                  >
                    <div className="space-y-1">
                      <div>{docFeedback.text}</div>
                      {Array.isArray(docFeedback.blockingItems) && docFeedback.blockingItems.length > 0 && (
                        <ul className="list-disc pl-4 font-normal">
                          {docFeedback.blockingItems.map((item: any) => (
                            <li key={item.id}>
                              {item.title}: Balance ₦{Number(item.balanceRemaining || 0).toLocaleString('en-NG')}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setDocFeedback(null)}
                      className="font-bold cursor-pointer shrink-0"
                    >
                      X
                    </button>
                  </div>
                )}
              </div>

              {/* Issued Documents Register */}
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-4">
                <h3 className="text-sm font-black text-slate-900 dark:text-white">
                  Issued Transcripts, Statements of Result &amp; Final Certificates ({issuedDocs.length})
                </h3>

                <WildcardFilterBar
                  query={docQuery}
                  onQueryChange={setDocQuery}
                  placeholder="Wildcard filter documents (e.g. EDOCASTI-TR*, *PAID*, *Blessing*)..."
                  totalCount={issuedDocs.length}
                  filteredCount={filteredIssuedDocs.length}
                  facets={[
                    {
                      key: 'type',
                      label: 'Document Type',
                      value: docTypeFilter,
                      onChange: setDocTypeFilter,
                      options: [
                        { value: 'TRANSCRIPT', label: 'Transcripts' },
                        { value: 'FINAL_CERTIFICATE', label: 'Final Certificates' },
                        { value: 'STATEMENT_OF_RESULT', label: 'Statements of Result' },
                      ],
                    },
                  ]}
                />

                <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 uppercase font-bold text-[11px]">
                      <tr>
                        <th className="p-3">Doc Ref</th>
                        <th className="p-3">Type</th>
                        <th className="p-3">Student &amp; Matric</th>
                        <th className="p-3">Classification</th>
                        <th className="p-3 text-right">Fee (₦)</th>
                        <th className="p-3">Payment Gate</th>
                        <th className="p-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {filteredIssuedDocs.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="p-6 text-center text-slate-500">
                            No transcripts, statements of result or certificates generated yet. Use the form above to issue one.
                          </td>
                        </tr>
                      ) : (
                        filteredIssuedDocs.map((doc) => (
                          <tr key={doc.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                            <td className="p-3 font-mono font-bold text-emerald-900 dark:text-emerald-400">
                              {doc.documentNumber}
                            </td>
                            <td className="p-3 font-bold">
                              {doc.type === 'FINAL_CERTIFICATE' ? 'Final Certificate' : doc.type === 'STATEMENT_OF_RESULT' ? 'Statement of Result' : 'Transcript'}
                            </td>
                            <td className="p-3">
                              <div className="font-bold text-slate-900 dark:text-white">{doc.studentName}</div>
                              <div className="font-mono text-[11px] text-slate-500">{doc.matricNumber}</div>
                            </td>
                            <td className="p-3">
                              {doc.classification} (CGPA {Number(doc.cgpa).toFixed(2)})
                            </td>
                            <td className="p-3 text-right font-mono font-bold tabular-nums">
                              ₦{Number(doc.feeAmount).toLocaleString('en-NG')}
                            </td>
                            <td className="p-3">
                              <span
                                className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                                  doc.paymentStatus === 'PAID'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : 'bg-amber-100 text-amber-800'
                                }`}
                              >
                                {doc.paymentStatus || 'UNPAID'}
                              </span>
                            </td>
                            <td className="p-3 text-right space-x-1 whitespace-nowrap">
                              {user?.role === 'SUPER_ADMIN' &&
                                ['TRANSCRIPT', 'FINAL_CERTIFICATE', 'STATEMENT_OF_RESULT'].includes(doc.type) && (
                                  <button
                                    onClick={() => onOpenPrintModal(doc.type, {
                                      ...doc,
                                      __currentCmsPreview: true,
                                      __currentCmsRegistrarName: usersList.find(u => u.role === 'REGISTRAR' && u.isActive !== false)?.fullName || '',
                                      __currentCmsExamOfficerName: usersList.find(u => u.role === 'EXAM_OFFICER' && u.isActive !== false)?.fullName || ''
                                    })}
                                    className="px-2.5 py-1 bg-amber-100 hover:bg-amber-200 text-amber-900 rounded text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    Preview Current CMS
                                  </button>
                                )}
                              <button
                                onClick={() => onOpenPrintModal(doc.type, doc)}
                                className="px-2.5 py-1 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-800 dark:text-slate-100 rounded text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Printer className="w-3 h-3" /> Preview / Print
                              </button>
                              {renderDeleteButton(`doc-${doc.id}`, async () => {
                                await api.deleteIssuedDocument(doc.id);
                                setConfirmDeleteKey(null);
                                notify('Issued document removed.');
                                loadData();
                              })}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* ==================== 6. BURSARY & FEE LEDGER ==================== */}
          {safeActiveSubTab === 'finance' && (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-black text-slate-900 dark:text-white">
                    Bursary Fee Schedules, Invoices &amp; Payments
                  </h2>
                  <p className="text-xs text-slate-500">
                    Manage institutional fee schedules, issue custom student invoices, and reconcile payment receipts.
                  </p>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    onClick={() => {
                      setFinanceSubView('new_catalog');
                      setNewFeeEditingId(null);
                      setNewFeeEditingCode(null);
                    }}
                    className="px-3 py-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs rounded-xl flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Fee Item
                  </button>
                  <button
                    onClick={() => {
                      setInvoiceForm({
                        studentId: students[0]?.id || '',
                        title: '',
                        amount: 25000,
                        session: settingsForm.currentSession,
                        dueDate: '2026-06-30',
                      });
                      setInvoiceModalOpen(true);
                    }}
                    className="px-3 py-1.5 bg-emerald-800 hover:bg-emerald-900 text-white font-bold text-xs rounded-xl flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> Issue Student Invoice
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
                {(['schedules', 'new_schedules', 'invoices', 'payments', 'waivers', 'new_catalog', 'admission_retries'] as const).filter((view) => view !== 'admission_retries' || canManageAdmissionFeeActivations).map((view) => (
                  <button
                    key={view}
                    onClick={() => setFinanceSubView(view)}
                    className={`px-3.5 py-1.5 rounded-lg text-xs font-bold capitalize cursor-pointer ${
                      financeSubView === view
                        ? 'bg-emerald-800 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {view === 'schedules'
                      ? `Legacy Schedules (${feeSchedules.length})`
                      : view === 'new_schedules'
                      ? `Programme Fee Schedules (${newFeeSchedules.length})`
                      : view === 'invoices'
                      ? `Invoices (${invoices.length})`
                      : view === 'payments'
                      ? `Payments (${payments.length})`
                      : view === 'waivers'
                      ? `Waivers & Student Ledger (${feeWaivers.filter((w) => w.isActive !== false).length})`
                      : view === 'new_catalog'
                      ? 'Fee Items'
                      : 'Admission Fee Activations'}
                  </button>
                ))}
              </div>

              <WildcardFilterBar
                query={financeQuery}
                onQueryChange={setFinanceQuery}
                placeholder="Wildcard filter finance records (e.g. *Tuition*, INV-*, PAID)..."
              />

              {financeSubView === 'new_catalog' && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="font-bold text-slate-900 dark:text-white">Fee Items</h3>
                      <p className="text-xs text-slate-500">Create a fee once and assign who should pay it in the same form.</p>
                    </div>
                    <button
                      type="button"
                      disabled={newFeeBusy}
                      onClick={async () => {
                        setNewFeeBusy(true);
                        setNewFeeError('');
                        try {
                          if (isExactSuperAdmin) {
                            try {
                              const designationResult = await api.getFeeDesignations({ includeInactive: true });
                              setNewFeeDesignations(designationResult.designations || []);
                            } catch (designationError: any) {
                              notify(designationError.message || 'Unable to load fee designations.', 'error');
                            }
                          }

                          const result = await api.getNewFeeCatalog({ includeInactive: true });
                          setNewFeeCatalog(result.items || []);
const assignmentResult = await api.getFeeWorkflowAssignments();
                          setWorkflowAssignments(assignmentResult.data || []);
                          const workflowOptionsResult = await api.getFeeWorkflowKeyOptions();
                          setWorkflowKeyOptions(workflowOptionsResult.data || []);
                          const scheduleResult = await api.getNewFeeSchedules({ includeInactive: true });
                          const schedules = scheduleResult.schedules || [];
                          setNewFeeSchedules(schedules);
                          const details = await Promise.all(schedules.map(async (schedule) => ({ schedule, detail: await api.getNewFeeSchedule(schedule.id) })));
                          const preview: Record<string, Array<{ scheduleId: string; programmeName: string; session: string; level: string; status: string }>> = {};
                          for (const entry of details) {
                            for (const scheduleItem of entry.detail.items || []) {
                              const programme = programmes.find((candidate) => candidate.id === entry.schedule.programmeId);
                              const rows = preview[scheduleItem.feeCatalogItemId] || [];
                              rows.push({ scheduleId: entry.schedule.id, programmeName: programme?.name || entry.schedule.programmeId, session: entry.schedule.session, level: entry.schedule.level, status: entry.schedule.status });
                              preview[scheduleItem.feeCatalogItemId] = rows;
                            }
                          }
                          setNewFeeAssignmentPreview(preview);
                        } catch (error: any) {
                          setNewFeeError(error.message || 'Unable to load the new fee catalog.');
                        } finally {
                          setNewFeeBusy(false);
                        }
                      }}
                      className="px-3 py-2 rounded-lg text-xs font-bold bg-slate-800 text-white disabled:opacity-50"
                    >
                      {newFeeBusy ? 'Loading...' : 'Refresh Catalog'}
                    </button>
                  </div>

                  {newFeeError && (
                    <div className="rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 p-3 text-xs text-amber-800 dark:text-amber-200">
                      {newFeeError}
                      {newFeeError.includes('503') && ' The fee-management feature flag is still disabled, as intended during this UI stage.'}
                    </div>
                  )}

                  {!(role === 'BURSAR' || isExactSuperAdmin) && (
                    <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/40 p-3 text-xs text-slate-600 dark:text-slate-300">
                      Read-only view: Only authorized <strong>Bursary (BURSAR)</strong> personnel can create, designate, edit, or activate/deactivate items in the PostgreSQL Fee Catalog.
                    </div>
                  )}

                  {isExactSuperAdmin && (
                    <section className="rounded-xl border border-indigo-200 dark:border-indigo-800 p-4 space-y-4">
                      <h4 className="font-bold text-sm">Fee Designation Manager</h4>
                      <p className="text-xs text-slate-500">Manage the options available in the Fee Item designation dropdown.</p>

                      <form
                        className="grid grid-cols-1 md:grid-cols-2 gap-3"
                        onSubmit={async (event) => {
                          event.preventDefault();
                          const code = designationForm.code.trim().toUpperCase();
                          const displayName = designationForm.displayName.trim();
                          if (!designationEditingCode && !/^[A-Z0-9_]{1,64}$/.test(code)) {
                            notify('Use uppercase letters, numbers and underscores for the code.', 'error');
                            return;
                          }
                          if (!displayName) {
                            notify('Enter a designation name.', 'error');
                            return;
                          }
                          try {
                            if (designationEditingCode) {
                              await api.updateFeeDesignation(designationEditingCode, {
                                displayName,
                                description: designationForm.description.trim()
                              });
                              if (designationForm.amount.trim()) {
                                const amount = Number(designationForm.amount);
                                if (!Number.isFinite(amount) || amount <= 0) {
                                  notify('Enter a valid positive amount.', 'error');
                                  return;
                                }
                                await api.updateFeeDesignationAmount(designationEditingCode, amount);
                              }
                              notify('Designation updated.');
                            } else {
                              await api.createFeeDesignation({
                                code,
                                displayName,
                                description: designationForm.description.trim()
                              });
                              notify('Designation created.');
                            }
                            const result = await api.getFeeDesignations({ includeInactive: true });
                            setNewFeeDesignations(result.designations || []);
                            setDesignationForm({ code: '', displayName: '', description: '', amount: '' });
                            setDesignationEditingCode(null);
                          } catch (error: any) {
                            notify(error.message || 'Unable to save designation.', 'error');
                          }
                        }}
                      >
                        {!designationEditingCode && (
                          <input required value={designationForm.code}
                            onChange={(event) => setDesignationForm({ ...designationForm, code: event.target.value.toUpperCase() })}
                            placeholder="Code e.g. LABORATORY_FEE"
                            className="rounded-lg border p-2 text-sm bg-transparent" />
                        )}
                        {designationEditingCode && (
                          <div className="rounded-lg bg-slate-100 dark:bg-slate-800 p-2 text-xs">
                            Code: {designationEditingCode} (locked)
                          </div>
                        )}
                        <input required value={designationForm.displayName}
                          onChange={(event) => setDesignationForm({ ...designationForm, displayName: event.target.value })}
                          placeholder="Display name" className="rounded-lg border p-2 text-sm bg-transparent" />
                        <input value={designationForm.description}
                          onChange={(event) => setDesignationForm({ ...designationForm, description: event.target.value })}
                          placeholder="Description (optional)" className="rounded-lg border p-2 text-sm bg-transparent" />
                        {designationEditingCode && (
                          <input type="number" min="0.01" step="0.01" value={designationForm.amount}
                            onChange={(event) => setDesignationForm({ ...designationForm, amount: event.target.value })}
                            placeholder="New amount (optional)" className="rounded-lg border p-2 text-sm bg-transparent" />
                        )}
                        <div className="md:col-span-2 flex gap-2">
                          <button type="submit" className="rounded-lg bg-indigo-700 text-white px-4 py-2 text-xs font-bold">
                            {designationEditingCode ? 'Save Changes' : 'Add Designation'}
                          </button>
                          {designationEditingCode && (
                            <button type="button" onClick={() => {
                              setDesignationEditingCode(null);
                              setDesignationForm({ code: '', displayName: '', description: '', amount: '' });
                            }} className="rounded-lg border px-4 py-2 text-xs">Cancel</button>
                          )}
                        </div>
                      </form>

                      <div className="space-y-2">
                        <div className="text-xs font-bold">Registered Designations ({newFeeDesignations.length})</div>
                        {newFeeDesignations.map((designation) => (
                          <div key={designation.code} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
                            <div>
                              <div className="text-sm font-semibold">
                                {designation.displayName}
                                {designation.isSystem && <span className="ml-2 text-indigo-600 text-[10px]">SYSTEM</span>}
                              </div>
                              <div className="text-xs font-mono text-slate-500">{designation.code}</div>
                              <div className="text-xs text-slate-500">
                                {designation.amount == null ? 'No amount configured' : `₦${Number(designation.amount).toLocaleString('en-NG')}`}
                                {' - '}{designation.isActive ? 'Active' : 'Inactive'}
                              </div>
                            </div>
                            <div className="flex flex-wrap gap-2">
                              {!designation.isSystem && (
                                <button type="button" className="rounded border px-3 py-1 text-xs"
                                  onClick={() => {
                                    setDesignationEditingCode(designation.code);
                                    setDesignationForm({
                                      code: designation.code,
                                      displayName: designation.displayName,
                                      description: designation.description || '',
                                      amount: designation.amount == null ? '' : String(designation.amount)
                                    });
                                  }}>Edit</button>
                              )}
                              <button type="button" className="rounded border px-3 py-1 text-xs"
                                onClick={async () => {
                                  try {
                                    await api.setFeeDesignationActive(designation.code, !designation.isActive);
                                    const result = await api.getFeeDesignations({ includeInactive: true });
                                    setNewFeeDesignations(result.designations || []);
                                    notify('Designation status updated.');
                                  } catch (error: any) {
                                    notify(error.message || 'Unable to update status.', 'error');
                                  }
                                }}>{designation.isActive ? 'Deactivate' : 'Activate'}</button>
                              <button type="button" className="rounded border border-red-300 px-3 py-1 text-xs text-red-700"
                                  onClick={async () => {
                                    if (!(await showConfirm(`Permanently delete "${designation.displayName}"? Linked Fee Items will be retained with their designation cleared only when no historical records depend on them.`))) return;
                                    try {
                                      const deletionResult: any = await api.deleteFeeDesignation(designation.code);
                                      const outcome = deletionResult?.data ?? deletionResult;
                                      const result = await api.getFeeDesignations({ includeInactive: true });
                                      setNewFeeDesignations(result.designations || []);

                                      if (outcome?.archived) {
                                        notify('Designation archived because it is referenced by existing fee items. Historical records were preserved.');
                                      } else if (outcome?.deleted) {
                                        notify("Designation permanently deleted. Linked Fee Items were retained with their designation cleared.");
                                      } else {
                                        notify('Designation removal processed. The list has been refreshed.');
                                      }
                                    } catch (error: any) {
                                      notify(error.message || 'Unable to permanently delete this designation.', 'error');
                                    }
                                  }}>Delete</button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}
                  {isExactSuperAdmin && (
                    <>
                    <section className="rounded-xl border border-indigo-200 dark:border-indigo-800 p-4 space-y-4">
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <h4 className="font-bold text-sm">Workflow Fee Assignments</h4>
                          <p className="text-xs text-slate-500">
                            Connect any Fee Item to a workflow and optional context.
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={workflowAssignmentBusy}
                          onClick={async () => {
                            setWorkflowAssignmentBusy(true);
                            try {
                              const result = await api.getFeeWorkflowAssignments();
                              setWorkflowAssignments(result.data || []);
                            const optionsResult = await api.getFeeWorkflowKeyOptions();
                            setWorkflowKeyOptions(optionsResult.data || []);
                              notify('Workflow assignments refreshed.');
                            } catch (error: any) {
                              notify(error.message || 'Unable to load workflow assignments.', 'error');
                            } finally {
                              setWorkflowAssignmentBusy(false);
                            }
                          }}
                          className="rounded-lg border px-3 py-2 text-xs font-bold disabled:opacity-50"
                        >
                          Refresh
                        </button>
                      </div>

                      <form
                        className="grid grid-cols-1 md:grid-cols-2 gap-3"
                        onSubmit={async (event) => {
                          event.preventDefault();
                          if (!workflowForm.workflowKey.trim() || !workflowForm.feeCatalogItemId) {
                            notify('Enter a workflow key and select a Fee Item.', 'error');
                            return;
                          }
                          setWorkflowAssignmentBusy(true);
                          try {
                            const payload = {
                              workflowKey: workflowForm.workflowKey.trim(),
                              contextKey: workflowForm.contextKey.trim(),
                              feeCatalogItemId: workflowForm.feeCatalogItemId,
                              isActive: workflowForm.isActive,
                            };

                            if (editingWorkflowAssignmentId) {
                              await api.updateFeeWorkflowAssignment(editingWorkflowAssignmentId, payload);
                            } else {
                              await api.saveFeeWorkflowAssignment(payload);
                            }
                            const result = await api.getFeeWorkflowAssignments();
                            setWorkflowAssignments(result.data || []);
                            const optionsResult = await api.getFeeWorkflowKeyOptions();
                            setWorkflowKeyOptions(optionsResult.data || []);
                            setWorkflowForm({ workflowKey: '', contextKey: '', feeCatalogItemId: '', isActive: true });
                            setEditingWorkflowAssignmentId(null);
                            notify('Workflow fee assignment saved.');
                          } catch (error: any) {
                            notify(error.message || 'Unable to save workflow assignment.', 'error');
                          } finally {
                            setWorkflowAssignmentBusy(false);
                          }
                        }}
                      >
                        <select
                          required
                          value={workflowForm.workflowKey}
                          onChange={(event) => {
                            const workflowKey = event.target.value;
                            const firstContext = workflowKeyOptions.find(
                              (option) => option.workflowKey === workflowKey && option.isActive
                            )?.contextKey || '';
                            setWorkflowForm({ ...workflowForm, workflowKey, contextKey: firstContext });
                          }}
                          className="rounded-lg border p-2 text-sm bg-transparent"
                        >
                          <option value="">Select Workflow Key</option>
                          {[...new Set(workflowKeyOptions.filter((option) => option.isActive).map((option) => option.workflowKey))].map((key) => (
                            <option key={key} value={key}>{key}</option>
                          ))}
                        </select>
                        <select
                          required
                          value={workflowForm.contextKey}
                          onChange={(event) => setWorkflowForm({ ...workflowForm, contextKey: event.target.value })}
                          className="rounded-lg border p-2 text-sm bg-transparent"
                        >
                          <option value="">Select Context Key</option>
                          {workflowKeyOptions
                            .filter((option) => option.workflowKey === workflowForm.workflowKey && option.isActive)
                            .map((option) => (
                              <option key={option.id} value={option.contextKey}>{option.contextKey}</option>
                            ))}
                        </select>
                        <select
                          required
                          value={workflowForm.feeCatalogItemId}
                          onChange={(event) => setWorkflowForm({ ...workflowForm, feeCatalogItemId: event.target.value })}
                          className="rounded-lg border p-2 text-sm bg-transparent"
                        >
                          <option value="">Select Fee Item</option>
                          {newFeeCatalog.filter((item) => item.isActive).map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.name} - {Number(item.amount).toLocaleString()}
                            </option>
                          ))}
                        </select>
                        <label className="flex items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            checked={workflowForm.isActive}
                            onChange={(event) => setWorkflowForm({ ...workflowForm, isActive: event.target.checked })}
                          />
                          Assignment active
                        </label>
                        <div className="md:col-span-2">
                          <button
                            type="submit"
                            disabled={workflowAssignmentBusy}
                            className="rounded-lg bg-indigo-700 text-white px-4 py-2 text-xs font-bold disabled:opacity-50"
                          >
                            {editingWorkflowAssignmentId ? 'Update Assignment' : 'Save Assignment'}
                          </button>
                          {editingWorkflowAssignmentId && (
                            <button
                              type="button"
                              disabled={workflowAssignmentBusy}
                              onClick={() => {
                                setEditingWorkflowAssignmentId(null);
                                setWorkflowForm({ workflowKey: '', contextKey: '', feeCatalogItemId: '', isActive: true });
                              }}
                              className="ml-2 rounded-lg border px-4 py-2 text-xs font-bold"
                            >
                              Cancel Edit
                            </button>
                          )}
                        </div>
                      </form>

                      <div className="space-y-2">
                        {workflowAssignments.map((assignment) => (
                          <div key={assignment.id} className="flex flex-col md:flex-row md:items-center justify-between gap-3 rounded-lg border border-slate-200 dark:border-slate-700 p-3">
                            <div>
                              <div className="font-bold text-sm">
                                {assignment.workflowKey}{assignment.contextKey ? ` / ${assignment.contextKey}` : ''}
                              </div>
                              <div className="text-xs text-slate-500">
                                {assignment.feeItem
                                  ? `${assignment.feeItem.name} - ₦${Number(assignment.feeItem.amount).toLocaleString()}`
                                  : 'No Fee Item assigned'}
                              </div>
                              <div className="text-[10px] text-slate-500">
                                {assignment.isActive ? 'Active' : 'Inactive'}
                              </div>
                            </div>
                            <div className="flex gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingWorkflowAssignmentId(assignment.id);
                                  setWorkflowForm({
                                    workflowKey: assignment.workflowKey,
                                    contextKey: assignment.contextKey,
                                    feeCatalogItemId: assignment.feeCatalogItemId || '',
                                    isActive: assignment.isActive,
                                  });
                                }}
                                className="rounded-lg border px-3 py-2 text-xs font-bold"
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                disabled={workflowAssignmentBusy}
                                onClick={async () => {
                                  if (!(await showConfirm('Delete this workflow assignment? Historical fee and payment records will remain.'))) return;
                                  setWorkflowAssignmentBusy(true);
                                  try {
                                    await api.deleteFeeWorkflowAssignment(assignment.id);
                                    const result = await api.getFeeWorkflowAssignments();
                                    setWorkflowAssignments(result.data || []);
                            const optionsResult = await api.getFeeWorkflowKeyOptions();
                            setWorkflowKeyOptions(optionsResult.data || []);
                                    notify('Workflow assignment deleted.');
                                  } catch (error: any) {
                                    notify(error.message || 'Unable to delete workflow assignment.', 'error');
                                  } finally {
                                    setWorkflowAssignmentBusy(false);
                                  }
                                }}
                                className="rounded-lg border border-red-300 text-red-700 dark:text-red-300 px-3 py-2 text-xs font-bold disabled:opacity-50"
                              >
                                Delete
                              </button>
                            </div>
                          </div>
                        ))}
                        {workflowAssignments.length === 0 && (
                          <p className="text-xs text-slate-500">No workflow assignments loaded. Select Refresh.</p>
                        )}
                      </div>
                    </section>
                  <section className="mt-6 rounded-xl border border-slate-200 dark:border-slate-700 p-4 space-y-4">
                    <div>
                      <h4 className="font-bold text-sm">Workflow Key & Context Manager</h4>
                      <p className="text-xs text-slate-500 mt-1">
                        Manage the valid workflow and context combinations available in workflow assignments.
                      </p>
                    </div>

                    <form
                      onSubmit={async (event) => {
                        event.preventDefault();
                        const workflowKey = workflowKeyOptionForm.workflowKey.trim();
                        const contextKey = workflowKeyOptionForm.contextKey.trim();

                        if (!workflowKey || !contextKey) {
                          setWorkflowKeyOptionError('Both Workflow Key and Context Key are required.');
                          return;
                        }

                        setWorkflowAssignmentBusy(true);
                        setWorkflowKeyOptionError('');

                        try {
                          if (editingWorkflowKeyOptionId) {
                            const existing = workflowKeyOptions.find(
                              (option) => option.id === editingWorkflowKeyOptionId
                            );

                            await api.updateFeeWorkflowKeyOption(editingWorkflowKeyOptionId, {
                              workflowKey,
                              contextKey,
                              isActive: existing?.isActive ?? true,
                            });
                          } else {
                            await api.createFeeWorkflowKeyOption({ workflowKey, contextKey });
                          }

                          const result = await api.getFeeWorkflowKeyOptions();
                          setWorkflowKeyOptions(result.data || []);
                          setWorkflowKeyOptionForm({ workflowKey: '', contextKey: '' });
                          setEditingWorkflowKeyOptionId(null);
                        } catch (error) {
                          setWorkflowKeyOptionError(
                            error instanceof Error ? error.message : 'Unable to save workflow key option.'
                          );
                        } finally {
                          setWorkflowAssignmentBusy(false);
                        }
                      }}
                      className="grid grid-cols-1 md:grid-cols-3 gap-3"
                    >
                      <input
                        required
                        value={workflowKeyOptionForm.workflowKey}
                        onChange={(event) => setWorkflowKeyOptionForm({
                          ...workflowKeyOptionForm,
                          workflowKey: event.target.value,
                        })}
                        placeholder="Workflow Key"
                        className="rounded-lg border p-2 text-sm bg-transparent"
                      />
                      <input
                        required
                        value={workflowKeyOptionForm.contextKey}
                        onChange={(event) => setWorkflowKeyOptionForm({
                          ...workflowKeyOptionForm,
                          contextKey: event.target.value,
                        })}
                        placeholder="Context Key"
                        className="rounded-lg border p-2 text-sm bg-transparent"
                      />
                      <div className="flex gap-2">
                        <button
                          type="submit"
                          disabled={workflowAssignmentBusy}
                          className="rounded-lg bg-blue-600 text-white px-4 py-2 text-xs font-bold disabled:opacity-50"
                        >
                          {editingWorkflowKeyOptionId ? 'Update Pair' : 'Add Pair'}
                        </button>
                        {editingWorkflowKeyOptionId && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingWorkflowKeyOptionId(null);
                              setWorkflowKeyOptionForm({ workflowKey: '', contextKey: '' });
                              setWorkflowKeyOptionError('');
                            }}
                            className="rounded-lg border px-3 py-2 text-xs"
                          >
                            Cancel
                          </button>
                        )}
                      </div>
                    </form>

                    {workflowKeyOptionError && (
                      <p className="text-xs text-red-600 dark:text-red-400">{workflowKeyOptionError}</p>
                    )}

                    <div className="space-y-2">
                      {workflowKeyOptions.length === 0 && (
                        <p className="text-xs text-slate-500">No workflow/context pairs configured.</p>
                      )}

                      {workflowKeyOptions.map((option) => (
                        <div
                          key={option.id}
                          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 dark:border-slate-700 p-3"
                        >
                          <div>
                            <p className="text-sm font-semibold">
                              {option.workflowKey} / {option.contextKey}
                            </p>
                            <p className={`text-xs ${option.isActive ? 'text-green-600' : 'text-slate-500'}`}>
                              {option.isActive ? 'Active' : 'Inactive'}
                            </p>
                          </div>

                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              disabled={workflowAssignmentBusy}
                              onClick={() => {
                                setEditingWorkflowKeyOptionId(option.id);
                                setWorkflowKeyOptionForm({
                                  workflowKey: option.workflowKey,
                                  contextKey: option.contextKey,
                                });
                                setWorkflowKeyOptionError('');
                              }}
                              className="rounded-lg border px-3 py-2 text-xs font-semibold disabled:opacity-50"
                            >
                              Edit
                            </button>

                            <button
                              type="button"
                              disabled={workflowAssignmentBusy}
                              onClick={async () => {
                                setWorkflowAssignmentBusy(true);
                                setWorkflowKeyOptionError('');
                                try {
                                  await api.updateFeeWorkflowKeyOption(option.id, {
                                    workflowKey: option.workflowKey,
                                    contextKey: option.contextKey,
                                    isActive: !option.isActive,
                                  });
                                  const result = await api.getFeeWorkflowKeyOptions();
                                  setWorkflowKeyOptions(result.data || []);
                                } catch (error) {
                                  setWorkflowKeyOptionError(
                                    error instanceof Error ? error.message : 'Unable to update option status.'
                                  );
                                } finally {
                                  setWorkflowAssignmentBusy(false);
                                }
                              }}
                              className="rounded-lg border px-3 py-2 text-xs font-semibold disabled:opacity-50"
                            >
                              {option.isActive ? 'Deactivate' : 'Activate'}
                            </button>

                            <button
                              type="button"
                              disabled={workflowAssignmentBusy}
                              onClick={async () => {
                                setWorkflowAssignmentBusy(true);
                                setWorkflowKeyOptionError('');
                                try {
                                  await api.deleteFeeWorkflowKeyOption(option.id);
                                  const result = await api.getFeeWorkflowKeyOptions();
                                  setWorkflowKeyOptions(result.data || []);
                                  if (editingWorkflowKeyOptionId === option.id) {
                                    setEditingWorkflowKeyOptionId(null);
                                    setWorkflowKeyOptionForm({ workflowKey: '', contextKey: '' });
                                  }
                                } catch (error) {
                                  setWorkflowKeyOptionError(
                                    error instanceof Error ? error.message : 'Unable to delete option. Check whether an assignment still uses it.'
                                  );
                                } finally {
                                  setWorkflowAssignmentBusy(false);
                                }
                              }}
                              className="rounded-lg border border-red-300 text-red-700 dark:text-red-300 px-3 py-2 text-xs font-semibold disabled:opacity-50"
                            >
                              Delete
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                    </>
                  )}
                  {(role === 'BURSAR' || isExactSuperAdmin) && (
                    <form
                      className="grid grid-cols-1 md:grid-cols-2 gap-3 rounded-xl border border-slate-200 dark:border-slate-700 p-4"
                      onSubmit={async (event) => {
                        event.preventDefault();
                        const amount = Number(newFeeForm.amount);
                        if (!newFeeForm.name.trim() || !Number.isFinite(amount) || amount <= 0) {
                          notify('Enter a fee name and a valid amount greater than zero.', 'error');
                          return;
                        }

                        setNewFeeBusy(true);
                        setNewFeeError('');
                        let createdFeeWasSaved = false;
                        try {
                          if (newFeeEditingId) {
                            if (!newFeeForm.chargeMode) { notify('Choose how this existing fee should be charged before saving.', 'error'); return; }
                            if (newFeeForm.chargeMode === 'ACADEMIC' && newFeeForm.scope !== 'GENERAL' && !newFeeForm.programmeId) {
                              notify('Select the programme for this Fee Item scope.', 'error');
                              return;
                            }
                            if (newFeeForm.chargeMode === 'ACADEMIC' && newFeeForm.scope === 'PROGRAMME_LEVEL' && !newFeeForm.level) {
                              notify('Select the programme level for this Fee Item scope.', 'error');
                              return;
                            }
                            await api.updateNewFeeCatalogItem(newFeeEditingId, {
                              name: newFeeForm.name.trim(),
                              amount,
                              feeType: newFeeForm.feeType,
                              category: newFeeForm.category,
                              description: newFeeForm.description,
                              feeCode: newFeeForm.feeCode || null,
                              chargeMode: newFeeForm.chargeMode as 'ACADEMIC' | 'ON_REQUEST',
                              scope: newFeeForm.chargeMode === 'ACADEMIC'
                                ? {
                                    type: newFeeForm.scope,
                                    ...(newFeeForm.scope !== 'GENERAL' ? { programmeId: newFeeForm.programmeId } : {}),
                                    ...(newFeeForm.scope === 'PROGRAMME_LEVEL' ? { level: newFeeForm.level } : {}),
                                  }
                                : undefined,
                            });
                            notify('Fee catalog item updated.');
                          } else {
                            if (!newFeeForm.chargeMode) { notify('Choose how this fee should be charged.', 'error'); return; }
                            if (newFeeForm.chargeMode === 'ACADEMIC' && newFeeForm.scope === 'GENERAL' && programmes.length === 0) {
                              notify('There are no programmes available for general fee assignment.', 'error');
                              return;
                            }
                            if (newFeeForm.chargeMode === 'ACADEMIC' && newFeeForm.scope !== 'GENERAL' && !newFeeForm.programmeId) {
                              notify('Select a programme for this fee.', 'error');
                              return;
                            }
                            if (!newFeeForm.session.trim()) {
                              notify('Enter the academic session for this fee.', 'error');
                              return;
                            }
                            const created = await api.createNewFeeCatalogItem({
                              name: newFeeForm.name.trim(),
                              amount,
                              feeType: newFeeForm.feeType,
                              category: newFeeForm.category,
                              description: newFeeForm.description,
                              feeCode: newFeeForm.feeCode || null,
                              chargeMode: ['TRANSCRIPT_PROCESSING_FEE', 'FINAL_GRADUATION_CERTIFICATE_FEE', 'ACCEPTANCE_FEE', 'APPLICATION_FEE_BASIC', 'APPLICATION_FEE_ND', 'APPLICATION_FEE_HND'].includes(newFeeForm.feeCode) ? null : newFeeForm.chargeMode,
                            });
                            createdFeeWasSaved = true;
                            const requestBasedCode = [
                              'TRANSCRIPT_PROCESSING_FEE',
                              'FINAL_GRADUATION_CERTIFICATE_FEE',
                              'ACCEPTANCE_FEE',
                              'APPLICATION_FEE_BASIC',
                              'APPLICATION_FEE_ND',
                              'APPLICATION_FEE_HND',
                            ].includes(newFeeForm.feeCode);
                            if (newFeeForm.chargeMode === 'ACADEMIC' && !requestBasedCode) {

                              const targetProgrammes = newFeeForm.scope === 'GENERAL'
                                ? programmes
                                : programmes.filter((programme) => programme.id === newFeeForm.programmeId);

                              if (!targetProgrammes.length) {
                                throw new Error('No matching programme was found. The fee item was created, but no billing rules were assigned.');
                              }
                              let linkedSchedules = 0;
                              let skippedProgrammes = 0;
                              for (const programme of targetProgrammes) {
                                const validProgrammeLevels = getFeeLevelsForProgramme(programme);
                                const targetLevels = newFeeForm.scope === 'PROGRAMME_LEVEL'
                                  ? (validProgrammeLevels.includes(newFeeForm.level) ? [newFeeForm.level] : [])
                                  : validProgrammeLevels;

                                if (!targetLevels.length) {
                                  skippedProgrammes += 1;
                                  continue;
                                }
                                for (const level of targetLevels) {
                                  let schedules = await api.getNewFeeSchedules({ includeInactive: true });
                                  let schedule = (schedules.schedules || []).find((entry) => entry.isActive && entry.programmeId === programme.id && entry.session === newFeeForm.session.trim() && entry.level === level);
                                  if (!schedule) {
                                    await api.createNewFeeSchedule({ programmeId: programme.id, session: newFeeForm.session.trim(), level });
                                    schedules = await api.getNewFeeSchedules({ includeInactive: true });
                                    schedule = (schedules.schedules || []).find((entry) => entry.isActive && entry.programmeId === programme.id && entry.session === newFeeForm.session.trim() && entry.level === level);
                                  }
                                  if (!schedule) throw new Error('Could not prepare the billing schedule for ' + programme.name + ' - ' + level + '.');
                                  const detail = await api.getNewFeeSchedule(schedule.id);
                                  const alreadyLinked = (detail.items || []).some((item) => item.feeCatalogItemId === created.item.id);
                                  if (!alreadyLinked) {
                                    const wasPublished = schedule.status === 'PUBLISHED';
                                    if (wasPublished) await api.unpublishNewFeeSchedule(schedule.id);
                                    try {
                                      await api.addNewFeeScheduleItem(schedule.id, { feeCatalogItemId: created.item.id, allocationPriority: 100 });
                                      await api.publishNewFeeSchedule(schedule.id);
                                    } catch (updateError: any) {
                                      if (wasPublished) {
                                        try {
                                          const current = await api.getNewFeeSchedule(schedule.id);
                                          if (current.schedule?.status !== 'PUBLISHED') {
                                            await api.publishNewFeeSchedule(schedule.id);
                                          }
                                          const restored = await api.getNewFeeSchedule(schedule.id);
                                          if (restored.schedule?.status !== 'PUBLISHED') {
                                            throw new Error('The schedule is still not published after the recovery attempt.');
                                          }
                                          const itemIsLinked = (restored.items || []).some(
                                            (item) => item.feeCatalogItemId === created.item.id
                                          );
                                          if (!itemIsLinked) {
                                            throw new Error('The schedule was republished, but the fee item is not present.');
                                          }
                                        } catch (recoveryError: any) {
                                          const originalMessage = updateError instanceof Error ? updateError.message : String(updateError);
                                          const recoveryMessage = recoveryError instanceof Error ? recoveryError.message : String(recoveryError);
                                          throw new Error('Fee item linking failed: ' + originalMessage + '. The previous published state could not be confirmed or restored for schedule ' + schedule.id + ' (' + programme.name + ' / ' + level + '). Recovery error: ' + recoveryMessage);
                                        }
                                      } else {
                                        throw updateError;
                                      }
                                    }
                                  }
                                  linkedSchedules += 1;
                                }
                              }
                              if (!linkedSchedules) {
                                throw new Error('The fee item was created, but no valid programme/level billing groups were available.');
                              }
                              notify('Fee item created and assigned to ' + linkedSchedules + ' programme/level billing group(s).' + (skippedProgrammes ? ' Skipped ' + skippedProgrammes + ' programme(s) without a verified fee level.' : '') + ' Student obligations will be generated by the normal admission or session-activation process.');
                            } else if (requestBasedCode) {
                              notify('Fee item created. Its designated admission/document workflow will charge it when applicable.');
                            } else {
                              notify('Fee item created. It is available for individual invoices when the service is requested.');
                            }
                          }

                          setNewFeeEditingId(null);
                          setNewFeeEditingCode(null);
                          setNewFeeForm({
                            name: '',
                            amount: '0',
                            feeType: 'PER_SESSION',
                            category: 'COMPULSORY',
                            description: '',
                            feeCode: '',
                            chargeMode: 'ACADEMIC',
                            scope: 'PROGRAMME_LEVEL',
                            programmeId: '',
                            level: 'ND I',
                            session: settingsForm.currentSession || '2026/2027',
                          });
                          const result = await api.getNewFeeCatalog({ includeInactive: true });
                    setNewFeeCatalog(result.items || []);
                    if (isExactSuperAdmin) {
                      const designationResult = await api.getFeeDesignations({ includeInactive: true });
                      setNewFeeDesignations(designationResult.designations || []);
                    }
                        } catch (error: any) {
                          if (createdFeeWasSaved) {
                            setNewFeeError('The fee item was saved, but its billing rules could not be fully updated: ' + (error.message || 'Unknown error') + '. The item has been refreshed in the list; do not create it again.');
                            setNewFeeEditingId(null);
                            setNewFeeEditingCode(null);
                            setNewFeeForm({ name: '', amount: '0', feeType: 'PER_SESSION', category: 'COMPULSORY', description: '', feeCode: '', chargeMode: 'ACADEMIC', scope: 'PROGRAMME_LEVEL', programmeId: '', level: 'ND I', session: settingsForm.currentSession || '2026/2027' });
                            try {
                              const savedItems = await api.getNewFeeCatalog({ includeInactive: true });
                              setNewFeeCatalog(savedItems.items || []);
                            } catch { /* retain the original billing-rule error */ }
                          } else {
                            setNewFeeError(error.message || 'Unable to save the fee item.');
                          }
                        } finally {
                          setNewFeeBusy(false);
                        }
                      }}
                    >
                      <div className="md:col-span-2 font-bold text-sm text-slate-800 dark:text-white">
                        {newFeeEditingId ? 'Edit Fee Item' : 'Add Fee Item'}
                      </div>
                      {newFeeEditingId && (
                        <p className="md:col-span-2 text-xs text-slate-500 dark:text-slate-400">
                          Update the charging mode here. Use the saved assignment preview below to open and edit the actual programme, level and session schedules.
                        </p>
                      )}

                      <input
                        required
                        value={newFeeForm.name}
                        onChange={(event) => setNewFeeForm({ ...newFeeForm, name: event.target.value })}
                        placeholder="Fee name"
                        className="rounded-lg border border-slate-300 dark:border-slate-600 bg-transparent p-2 text-sm"
                      />

                      <input
                        required
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={newFeeForm.amount}
                        onChange={(event) => setNewFeeForm({ ...newFeeForm, amount: event.target.value })}
                        placeholder="Amount"
                        className="rounded-lg border border-slate-300 dark:border-slate-600 bg-transparent p-2 text-sm"
                      />

                      <select
                        value={newFeeForm.feeType}
                        onChange={(event) => setNewFeeForm({ ...newFeeForm, feeType: event.target.value as 'ONE_TIME' | 'PER_SESSION' })}
                        className="rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 p-2 text-sm"
                      >
                        <option value="PER_SESSION">Per Session</option>
                        <option value="ONE_TIME">One Time</option>
                      </select>

                      <select
                        value={newFeeForm.category}
                        onChange={(event) => setNewFeeForm({ ...newFeeForm, category: event.target.value as 'COMPULSORY' | 'OPTIONAL' })}
                        className="rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 p-2 text-sm"
                      >
                        <option value="COMPULSORY">Compulsory</option>
                        <option value="OPTIONAL">Optional</option>
                      </select>

                      <div className="md:col-span-2 grid grid-cols-1 md:grid-cols-2 gap-3 rounded-lg bg-slate-50 dark:bg-slate-800/40 p-3">
                          <div className="md:col-span-2 text-xs font-bold text-slate-800 dark:text-slate-100">How should this fee be charged?</div>
                          <select required value={newFeeForm.chargeMode} onChange={(event) => setNewFeeForm({ ...newFeeForm, chargeMode: event.target.value as '' | 'ACADEMIC' | 'ON_REQUEST' })} className="rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 p-2 text-sm">
                            {newFeeEditingId && <option value="">Needs classification - choose a mode</option>}
                            <option value="ACADEMIC">Automatically through student billing</option>
                            <option value="ON_REQUEST">Only when a student requests the service</option>
                          </select>
                          {newFeeForm.chargeMode === 'ACADEMIC' && (
                          <>
                          <select value={newFeeForm.scope} onChange={(event) => setNewFeeForm({ ...newFeeForm, scope: event.target.value as 'GENERAL' | 'PROGRAMME' | 'PROGRAMME_LEVEL' })} className="rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 p-2 text-sm">
                            <option value="GENERAL">General - all programmes and levels</option>
                            <option value="PROGRAMME">Specific programme - all levels</option>
                            <option value="PROGRAMME_LEVEL">Specific programme and level</option>
                          </select>
                          {newFeeForm.scope !== 'GENERAL' && (
                            <select required value={newFeeForm.programmeId} onChange={(event) => { const programmeId = event.target.value; const selectedProgramme = programmes.find((programme) => programme.id === programmeId); const levels = getFeeLevelsForProgramme(selectedProgramme); setNewFeeForm({ ...newFeeForm, programmeId, level: levels[0] || '' }); }} className="rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 p-2 text-sm">
                              <option value="">Select Programme</option>
                              {programmes.map((programme) => <option key={programme.id} value={programme.id}>{programme.name}</option>)}
                            </select>
                          )}
                          {newFeeForm.scope === 'PROGRAMME_LEVEL' && (
                            <select required value={newFeeForm.level} onChange={(event) => setNewFeeForm({ ...newFeeForm, level: event.target.value })} className="rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 p-2 text-sm">
                              {getFeeLevelsForProgramme(programmes.find((programme) => programme.id === newFeeForm.programmeId)).length > 0
                                ? getFeeLevelsForProgramme(programmes.find((programme) => programme.id === newFeeForm.programmeId)).map((level) => <option key={level} value={level}>{level}</option>)
                                : <option value="">No verified fee levels available</option>}
                            </select>
                          )}
                          {!newFeeEditingId && (
                            <input required value={newFeeForm.session} onChange={(event) => setNewFeeForm({ ...newFeeForm, session: event.target.value })} placeholder="Academic session (e.g. 2026/2027)" className="rounded-lg border border-slate-300 dark:border-slate-600 bg-transparent p-2 text-sm" />
                          )}
                          <p className="md:col-span-2 text-[11px] text-slate-500">
                            {newFeeEditingId
                              ? 'The selected scope is synchronized across all currently published, active programme schedules in every session. Existing student obligations and payment history are not changed.'
                              : 'General and programme-wide fees are assigned to every applicable level. Student obligations are generated by the normal admission or session-activation process.'}
                          </p>
                          {newFeeEditingId && newFeeScopeNotice && (
                            <p className="md:col-span-2 text-xs text-amber-700 dark:text-amber-300">
                              {newFeeScopeNotice}
                            </p>
                          )}
                          </>
                          )}
                          {newFeeForm.chargeMode === 'ON_REQUEST' && <p className="md:col-span-2 text-[11px] text-slate-500">This fee will not be added to every student's bill. It remains available for an individual invoice when the service is requested.</p>}
                        </div>

                      <div className="md:col-span-2">
                        <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                          System Fee Designation {newFeeEditingId ? '(Permanent - Locked During Edit)' : '(Optional)'}
                        </label>
                        <select
  disabled={!!newFeeEditingId}
  value={newFeeForm.feeCode}
  onChange={(event) =>
    setNewFeeForm({ ...newFeeForm, feeCode: event.target.value })
  }
  className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 p-2 text-sm"
>
  <option value="">Standard Fee (No System Code)</option>
  {newFeeDesignations
    .filter((designation) =>
      designation.isActive || designation.code === newFeeForm.feeCode
    )
    .map((designation) => (
      <option key={designation.code} value={designation.code}>
        {designation.code} - {designation.displayName}
      </option>
    ))}
</select>
                      </div>

                      <textarea
                        value={newFeeForm.description}
                        onChange={(event) => setNewFeeForm({ ...newFeeForm, description: event.target.value })}
                        placeholder="Description (optional)"
                        rows={2}
                        className="md:col-span-2 rounded-lg border border-slate-300 dark:border-slate-600 bg-transparent p-2 text-sm"
                      />

                      <div className="md:col-span-2 flex gap-2">
                        <button
                          type="submit"
                          disabled={newFeeBusy}
                          className="px-4 py-2 rounded-lg bg-emerald-800 text-white text-xs font-bold disabled:opacity-50"
                        >
                          {newFeeEditingId ? 'Save Changes' : 'Create Fee'}
                        </button>
                        {newFeeEditingId && (
                          <button
                            type="button"
                            onClick={() => {
                              setNewFeeEditingId(null);
                              setNewFeeEditingCode(null);
                              setNewFeeScopeNotice('');
                              setNewFeeForm({
                                name: '',
                                amount: '0',
                                feeType: 'PER_SESSION',
                                category: 'COMPULSORY',
                                description: '',
                                feeCode: '',
                                chargeMode: 'ACADEMIC',
                                scope: 'PROGRAMME_LEVEL',
                                programmeId: '',
                                level: 'ND I',
                                session: settingsForm.currentSession || '2026/2027',
                              });
                            }}
                            className="px-4 py-2 rounded-lg bg-slate-200 dark:bg-slate-700 text-xs font-bold"
                          >
                            Cancel Edit
                          </button>
                        )}
                      </div>
                    </form>
                  )}

                  <div className="overflow-x-auto border border-slate-200 dark:border-slate-700 rounded-xl">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-100 dark:bg-slate-800 uppercase">
                        <tr>
                          <th className="p-3">Fee</th>
                          <th className="p-3">System Code</th>
                          <th className="p-3">Amount</th>
                          <th className="p-3">Type</th>
                          <th className="p-3">Category</th>
                          <th className="p-3">Status</th>
                          {(role === 'BURSAR' || isExactSuperAdmin) && <th className="p-3">Actions</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {newFeeCatalog.map((item) => (
                          <tr key={item.id} className="border-t border-slate-200 dark:border-slate-700">
                            <td className="p-3">
                              <div className="font-bold">{item.name}</div>
                              {item.description && <div className="text-slate-500">{item.description}</div>}
                              <div className="mt-1 text-[10px] text-slate-500">
                                Charging: {item.feeCode ? 'Dedicated workflow' : item.chargeMode === 'ACADEMIC' ? 'Automatic student billing' : item.chargeMode === 'ON_REQUEST' ? 'On request' : 'Needs classification'}
                              </div>
                              <div className="mt-1 text-[10px] text-slate-600 dark:text-slate-300">
                                Saved assignments: {(newFeeAssignmentPreview[item.id] || []).length === 0 ? 'None found' : (newFeeAssignmentPreview[item.id] || []).map((a) => `${a.programmeName} - ${a.level} - ${a.session} (${a.status})`).join('; ')}
                              </div>
                              {(role === 'BURSAR' || isExactSuperAdmin) && (
                                <div className="mt-1 flex flex-wrap gap-2">
                                  {(newFeeAssignmentPreview[item.id] || []).map((assignment) => (
                                    <button key={assignment.scheduleId} type="button" className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400" onClick={async () => {
                                      setNewFeeBusy(true);
                                      setNewFeeError('');
                                      try {
                                        const detail = await api.getNewFeeSchedule(assignment.scheduleId);
                                        setSelectedNewSchedule(detail.schedule || null);
                                        setSelectedNewScheduleItems(detail.items || []);
                                        const list = await api.getNewFeeSchedules({ includeInactive: true });
                                        setNewFeeSchedules(list.schedules || []);
                                        setFinanceSubView('new_schedules');
                                        notify('Opened the saved schedule. Unpublish it before changing its items if it is currently published.');
                                      } catch (error: any) { setNewFeeError(error.message || 'Unable to open saved assignment.'); }
                                      finally { setNewFeeBusy(false); }
                                    }}>Edit {assignment.level} - {assignment.session}</button>
                                  ))}
                                  {(newFeeAssignmentPreview[item.id] || []).length === 0 && (
                                    <button type="button" className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400" onClick={async () => {
                                      setNewFeeBusy(true);
                                      setNewFeeError('');
                                      try {
                                        const list = await api.getNewFeeSchedules({ includeInactive: true });
                                        setNewFeeSchedules(list.schedules || []);
                                        setSelectedNewSchedule(null);
                                        setSelectedNewScheduleItems([]);
                                        setFinanceSubView('new_schedules');
                                      } catch (error: any) { setNewFeeError(error.message || 'Unable to load schedule manager.'); }
                                      finally { setNewFeeBusy(false); }
                                    }}>Manage assignments</button>
                                  )}
                                </div>
                              )}

                            </td>
                            <td className="p-3">
                              {item.feeCode ? (
                                <span className="inline-flex px-2 py-0.5 rounded font-mono text-[10px] font-bold bg-indigo-50 text-indigo-800 border border-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-200 dark:border-indigo-800">
                                  {item.feeCode}
                                </span>
                              ) : (
                                <span className="text-slate-400">Standard</span>
                              )}
                            </td>
                            <td className="p-3 font-mono font-semibold">₦{Number(item.amount).toLocaleString()}</td>
                            <td className="p-3">{item.feeType === 'ONE_TIME' ? 'One Time' : 'Per Session'}</td>
                            <td className="p-3">{item.category}</td>
                            <td className="p-3">{item.isActive ? 'Active' : 'Inactive'}</td>
                            {(role === 'BURSAR' || isExactSuperAdmin) && (
                              <td className="p-3">
                                <div className="flex flex-wrap items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      setNewFeeBusy(true);
                                      setNewFeeError('');
                                      setNewFeeScopeNotice('');

                                      try {
                                        const list = await api.getNewFeeSchedules({
                                          includeInactive: false,
                                        });

                                        const publishedSchedules = (list.schedules || []).filter(
                                          (schedule) => schedule.isActive && schedule.status === 'PUBLISHED'
                                        );

                                        const details = await Promise.all(
                                          publishedSchedules.map(async (schedule) => ({
                                            schedule,
                                            detail: await api.getNewFeeSchedule(schedule.id),
                                          }))
                                        );

                                        const assigned = details.filter(({ detail }) =>
                                          (detail.items || []).some(
                                            (scheduleItem) => scheduleItem.feeCatalogItemId === item.id
                                          )
                                        );

                                        let scope: 'GENERAL' | 'PROGRAMME' | 'PROGRAMME_LEVEL' = 'PROGRAMME_LEVEL';
                                        let programmeId = '';
                                        let level = 'ND I';
                                        let notice = '';

                                        if (publishedSchedules.length > 0 && assigned.length > 0) {
                                          const programmeIds = [...new Set(
                                            assigned.map(({ schedule }) => schedule.programmeId)
                                          )];

                                          if (assigned.length === publishedSchedules.length) {
                                            scope = 'GENERAL';
                                          } else if (programmeIds.length === 1) {
                                            const candidateProgrammeId = programmeIds[0];
                                            const programmeSchedules = publishedSchedules.filter(
                                              (schedule) => schedule.programmeId === candidateProgrammeId
                                            );

                                            if (assigned.length === programmeSchedules.length) {
                                              scope = 'PROGRAMME';
                                              programmeId = candidateProgrammeId;
                                            } else {
                                              const levels = [...new Set(
                                                assigned.map(({ schedule }) => schedule.level)
                                              )];

                                              if (levels.length === 1) {
                                                const candidateLevel = levels[0];
                                                const levelSchedules = publishedSchedules.filter(
                                                  (schedule) =>
                                                    schedule.programmeId === candidateProgrammeId &&
                                                    schedule.level === candidateLevel
                                                );

                                                if (assigned.length === levelSchedules.length) {
                                                  scope = 'PROGRAMME_LEVEL';
                                                  programmeId = candidateProgrammeId;
                                                  level = candidateLevel;
                                                } else {
                                                  notice = 'This Fee Item has a partial or custom schedule assignment. Choose the intended scope before saving.';
                                                }
                                              } else {
                                                notice = 'This Fee Item has a partial or custom schedule assignment. Choose the intended scope before saving.';
                                              }
                                            }
                                          } else {
                                            notice = 'This Fee Item has a partial or custom schedule assignment. Choose the intended scope before saving.';
                                          }
                                        } else {
                                          notice = 'This Fee Item is not assigned to a currently published active schedule. Choose its intended scope before saving.';
                                        }

                                        setNewFeeScopeNotice(notice);
                                        setNewFeeEditingId(item.id);
                                        setNewFeeEditingCode(item.feeCode || null);
                                        setNewFeeForm({
                                          name: item.name,
                                          amount: String(item.amount),
                                          feeType: item.feeType,
                                          category: item.category,
                                          description: item.description || '',
                                          feeCode: item.feeCode || '',
                                          chargeMode: item.chargeMode || '',
                                          scope,
                                          programmeId,
                                          level,
                                          session: settingsForm.currentSession || '2026/2027',
                                        });
                                      } catch (error: any) {
                                        setNewFeeError(error.message || 'Unable to inspect the Fee Item schedule scope.');
                                      } finally {
                                        setNewFeeBusy(false);
                                      }
                                    }}
                                    className="text-emerald-700 dark:text-emerald-400 font-bold"
                                  >
                                    Edit
                                  </button>
                                  {!item.feeCode && (
                                    <select
                                      aria-label={`Designate fee code for ${item.name}`}
                                      defaultValue=""
                                      disabled={newFeeBusy}
                                      onChange={async (event) => {
                                        const chosenCode = event.target.value;
                                        event.target.value = '';
                                        if (!chosenCode) return;
                                        setNewFeeBusy(true);
                                        setNewFeeError('');
                                        try {
                                          await api.designateNewFeeCatalogItem(item.id, chosenCode);
                                          const refreshed = await api.getNewFeeCatalog({ includeInactive: true });
                                          setNewFeeCatalog(refreshed.items || []);
                                          notify(`Designated "${item.name}" as ${chosenCode}.`);
                                        } catch (error: any) {
                                          setNewFeeError(error.message || 'Unable to designate fee code.');
                                        } finally {
                                          setNewFeeBusy(false);
                                        }
                                      }}
                                      className="rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-1.5 py-0.5 text-[11px] font-semibold"
                                    >
                                      <option value="">Designate Code...</option>
                                      {newFeeDesignations
                                        .filter((designation) => designation.isActive)
                                        .map((designation) => (
                                          <option key={designation.code} value={designation.code}>
                                            {designation.code}
                                          </option>
                                        ))}
                                    </select>
                                  )}
                                  <button
                                    type="button"
                                    disabled={newFeeBusy}
                                    onClick={async () => {
                                      setNewFeeBusy(true);
                                      setNewFeeError('');
                                      try {
                                        await api.updateNewFeeCatalogItem(item.id, { isActive: !item.isActive });
                                        const result = await api.getNewFeeCatalog({ includeInactive: true });
                    setNewFeeCatalog(result.items || []);
                    if (isExactSuperAdmin) {
                      const designationResult = await api.getFeeDesignations({ includeInactive: true });
                      setNewFeeDesignations(designationResult.designations || []);
                    }
                                        notify(item.isActive ? 'Fee item deactivated.' : 'Fee item activated.');
                                      } catch (error: any) {
                                        setNewFeeError(error.message || 'Unable to change fee status.');
                                      } finally {
                                        setNewFeeBusy(false);
                                      }
                                    }}
                                    className="text-amber-700 dark:text-amber-400 font-bold disabled:opacity-50"
                                  >
                                    {item.isActive ? 'Deactivate' : 'Activate'}
                                  </button>
                                  {isExactSuperAdmin && (
                                  <button
                                    type="button"
                                    disabled={newFeeBusy}
                                    onClick={async () => {
                                      if (!(await showConfirm(`Permanently delete "${item.name}"? Deletion is blocked if invoices, payments, schedules, or other records depend on it.`))) return;
                                      setNewFeeBusy(true);
                                      setNewFeeError('');
                                      try {
                                        await api.deleteNewFeeCatalogItem(item.id);
                                        const refreshed = await api.getNewFeeCatalog({ includeInactive: true });
                                        setNewFeeCatalog(refreshed.items || []);
                                        notify('Fee Item permanently deleted. Audit history is preserved.');
                                      } catch (error: any) {
                                        setNewFeeError(error.message || 'Unable to delete fee item.');
                                      } finally {
                                        setNewFeeBusy(false);
                                      }
                                    }}
                                    className="text-red-700 dark:text-red-400 font-bold disabled:opacity-50"
                                  >
                                    Permanently Delete Fee Item
                                  </button>
                                  )}
                                </div>
                              </td>
                            )}
                          </tr>
                        ))}
                        {newFeeCatalog.length === 0 && (
                          <tr>
                            <td colSpan={(role === 'BURSAR' || isExactSuperAdmin) ? 7 : 6} className="p-5 text-center text-slate-500">
                              No fee catalog records loaded. Use Refresh Catalog to load records.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {financeSubView === 'new_schedules' && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="font-bold text-slate-900 dark:text-white">Programme Fee Schedules</h3>
                      <p className="text-xs text-slate-500">Build fee schedules by programme, academic session and level.</p>
                    </div>
                    <button
                      type="button"
                      disabled={newFeeBusy}
                      onClick={async () => {
                        setNewFeeBusy(true);
                        setNewFeeError('');
                        try {
                          const result = await api.getNewFeeSchedules({ includeInactive: true });
                          setNewFeeSchedules(result.schedules || []);
                        } catch (error: any) {
                          setNewFeeError(error.message || 'Unable to load programme fee schedules.');
                        } finally {
                          setNewFeeBusy(false);
                        }
                      }}
                      className="px-3 py-2 rounded-lg text-xs font-bold bg-slate-800 text-white disabled:opacity-50"
                    >
                      {newFeeBusy ? 'Loading...' : 'Refresh Schedules'}
                    </button>
                  </div>

                  {newFeeError && (
                    <div className="rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 p-3 text-xs text-amber-800 dark:text-amber-200">
                      {newFeeError}
                      {newFeeError.includes('503') && ' The fee-management feature flag is still disabled.'}
                    </div>
                  )}

                  {['SUPER_ADMIN', 'BURSAR', 'RECTOR'].includes(role) && (
                    <form
                      className="grid grid-cols-1 md:grid-cols-4 gap-2 rounded-xl border border-slate-200 dark:border-slate-700 p-4"
                      onSubmit={async (event) => {
                        event.preventDefault();
                        if (!newScheduleForm.programmeId || !newScheduleForm.session.trim() || !newScheduleForm.level.trim()) {
                          notify('Select a programme and enter the session and level.', 'error');
                          return;
                        }
                        setNewFeeBusy(true);
                        setNewFeeError('');
                        try {
                          await api.createNewFeeSchedule({
                            programmeId: newScheduleForm.programmeId,
                            session: newScheduleForm.session.trim(),
                            level: newScheduleForm.level.trim(),
                          });
                          const result = await api.getNewFeeSchedules({ includeInactive: true });
                          setNewFeeSchedules(result.schedules || []);
                          notify('Draft programme fee schedule created.');
                        } catch (error: any) {
                          setNewFeeError(error.message || 'Unable to create programme fee schedule.');
                        } finally {
                          setNewFeeBusy(false);
                        }
                      }}
                    >
                      <select
                        required
                        value={newScheduleForm.programmeId}
                        onChange={(event) => setNewScheduleForm({ ...newScheduleForm, programmeId: event.target.value })}
                        className="rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 p-2 text-sm"
                      >
                        <option value="">Select Programme</option>
                        {programmes.map((programme) => (
                          <option key={programme.id} value={programme.id}>{programme.name}</option>
                        ))}
                      </select>
                      <input
                        required
                        value={newScheduleForm.session}
                        onChange={(event) => setNewScheduleForm({ ...newScheduleForm, session: event.target.value })}
                        placeholder="Academic session"
                        className="rounded-lg border border-slate-300 dark:border-slate-600 bg-transparent p-2 text-sm"
                      />
                      <select
                        value={newScheduleForm.level}
                        onChange={(event) => setNewScheduleForm({ ...newScheduleForm, level: event.target.value })}
                        className="rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 p-2 text-sm"
                      >
                        <option>ND I</option>
                        <option>ND II</option>
                        <option>HND I</option>
                        <option>HND II</option>
                        <option>Certificate</option>
                      </select>
                      <button
                        type="submit"
                        disabled={newFeeBusy}
                        className="rounded-lg bg-emerald-800 text-white p-2 text-xs font-bold disabled:opacity-50"
                      >
                        Create Draft
                      </button>
                    </form>
                  )}

                  {editingNewScheduleId && ['SUPER_ADMIN', 'BURSAR', 'RECTOR'].includes(role) && (
                    <form
                      className="grid grid-cols-1 md:grid-cols-4 gap-2 rounded-xl border border-sky-300 dark:border-sky-800 p-4 mb-4"
                      onSubmit={async (event) => {
                        event.preventDefault();
                        if (!editNewScheduleForm.programmeId || !editNewScheduleForm.session.trim() || !editNewScheduleForm.level.trim()) {
                          notify('Select a programme and enter the session and level.', 'error');
                          return;
                        }
                        setNewFeeBusy(true);
                        setNewFeeError('');
                        try {
                          await api.updateNewFeeSchedule(editingNewScheduleId, {
                            programmeId: editNewScheduleForm.programmeId,
                            session: editNewScheduleForm.session.trim(),
                            level: editNewScheduleForm.level.trim(),
                          });
                          const result = await api.getNewFeeSchedules({ includeInactive: true });
                          setNewFeeSchedules(result.schedules || []);
                          setEditingNewScheduleId(null);
                          notify('Draft schedule updated. Its Fee Items and amounts were preserved.');
                        } catch (error: any) {
                          setNewFeeError(error.message || 'Unable to update draft schedule.');
                        } finally {
                          setNewFeeBusy(false);
                        }
                      }}
                    >
                      <select
                        required
                        value={editNewScheduleForm.programmeId}
                        onChange={(event) => setEditNewScheduleForm({ ...editNewScheduleForm, programmeId: event.target.value })}
                        className="rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 p-2 text-sm"
                      >
                        <option value="">Select Programme</option>
                        {programmes.map((programme) => (
                          <option key={programme.id} value={programme.id}>{programme.name}</option>
                        ))}
                      </select>
                      <input
                        required
                        value={editNewScheduleForm.session}
                        onChange={(event) => setEditNewScheduleForm({ ...editNewScheduleForm, session: event.target.value })}
                        placeholder="Academic session"
                        className="rounded-lg border border-slate-300 dark:border-slate-600 bg-transparent p-2 text-sm"
                      />
                      <select
                        value={editNewScheduleForm.level}
                        onChange={(event) => setEditNewScheduleForm({ ...editNewScheduleForm, level: event.target.value })}
                        className="rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 p-2 text-sm"
                      >
                        <option>ND I</option>
                        <option>ND II</option>
                        <option>HND I</option>
                        <option>HND II</option>
                        <option>Certificate</option>
                      </select>
                      <div className="flex gap-2">
                        <button type="submit" disabled={newFeeBusy} className="rounded-lg bg-sky-700 text-white p-2 text-xs font-bold disabled:opacity-50">Save Schedule</button>
                        <button type="button" disabled={newFeeBusy} onClick={() => setEditingNewScheduleId(null)} className="rounded-lg border border-slate-300 dark:border-slate-600 p-2 text-xs font-bold">Cancel</button>
                      </div>
                    </form>
                  )}
                  <div className="overflow-x-auto border border-slate-200 dark:border-slate-700 rounded-xl">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-100 dark:bg-slate-800 uppercase">
                        <tr>
                          <th className="p-3">Programme</th>
                          <th className="p-3">Session</th>
                          <th className="p-3">Level</th>
                          <th className="p-3">Items</th>
                          <th className="p-3">Total</th>
                          <th className="p-3">Status</th>
                          <th className="p-3">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {newFeeSchedules.map((schedule) => (
                          <tr key={schedule.id} className="border-t border-slate-200 dark:border-slate-700">
                            <td className="p-3">{programmes.find((p) => p.id === schedule.programmeId)?.name || schedule.programmeId}</td>
                            <td className="p-3">{schedule.session}</td>
                            <td className="p-3">{schedule.level}</td>
                            <td className="p-3">{schedule.itemCount}</td>
                            <td className="p-3">{Number(schedule.totalAmount).toLocaleString()}</td>
                            <td className="p-3">
                              {schedule.status} / {schedule.isActive ? 'Active' : 'Inactive'}
                            </td>
                            <td className="p-3">
                              <div className="flex flex-wrap gap-2">
                                <button
                                  type="button"
                                  onClick={async () => {
                                    setNewFeeBusy(true);
                                    setNewFeeError('');
                                    try {
                                      const result = await api.getNewFeeSchedule(schedule.id);
                                      setSelectedNewSchedule(result.schedule || schedule);
                                      setSelectedNewScheduleItems(result.items || []);
                                    } catch (error: any) {
                                      setNewFeeError(error.message || 'Unable to load schedule details.');
                                    } finally {
                                      setNewFeeBusy(false);
                                    }
                                  }}
                                  className="font-bold text-emerald-700 dark:text-emerald-400"
                                >
                                  View Items
                                </button>
                                {['SUPER_ADMIN', 'BURSAR', 'RECTOR'].includes(role) && (
                                  <>
                                    {schedule.status === 'DRAFT' && (
                                      <button
                                        type="button"
                                        disabled={newFeeBusy}
                                        onClick={() => {
                                          setEditingNewScheduleId(schedule.id);
                                          setEditNewScheduleForm({
                                            programmeId: schedule.programmeId,
                                            session: schedule.session,
                                            level: schedule.level,
                                          });
                                          setNewFeeError('');
                                        }}
                                        className="font-bold text-indigo-700 dark:text-indigo-400"
                                      >
                                        Edit Schedule
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      disabled={newFeeBusy}
                                      onClick={async () => {
                                        setNewFeeBusy(true);
                                        setNewFeeError('');
                                        try {
                                          await api.cloneNewFeeSchedule(schedule.id);
                                          const result = await api.getNewFeeSchedules({ includeInactive: true });
                                          setNewFeeSchedules(result.schedules || []);
                                          notify('Schedule cloned as a draft.');
                                        } catch (error: any) {
                                          setNewFeeError(error.message || 'Unable to clone schedule.');
                                        } finally {
                                          setNewFeeBusy(false);
                                        }
                                      }}
                                      className="font-bold text-sky-700 dark:text-sky-400"
                                    >
                                      Clone
                                    </button>
                                    <button
                                      type="button"
                                      disabled={newFeeBusy}
                                      onClick={async () => {
                                        setNewFeeBusy(true);
                                        setNewFeeError('');
                                        try {
                                          if (schedule.status === 'PUBLISHED') {
                                            await api.unpublishNewFeeSchedule(schedule.id);
                                          } else {
                                            await api.publishNewFeeSchedule(schedule.id);
                                          }
                                          const result = await api.getNewFeeSchedules({ includeInactive: true });
                                          setNewFeeSchedules(result.schedules || []);
                                          notify(schedule.status === 'PUBLISHED' ? 'Schedule returned to draft.' : 'Schedule published.');
                                        } catch (error: any) {
                                          setNewFeeError(error.message || 'Unable to change publication status.');
                                        } finally {
                                          setNewFeeBusy(false);
                                        }
                                      }}
                                      className="font-bold text-amber-700 dark:text-amber-400"
                                    >
                                      {schedule.status === 'PUBLISHED' ? 'Unpublish' : 'Publish'}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={newFeeBusy}
                                      onClick={async () => {
                                        setNewFeeBusy(true);
                                        setNewFeeError('');
                                        try {
                                          await api.setNewFeeScheduleActive(schedule.id, !schedule.isActive);
                                          const result = await api.getNewFeeSchedules({ includeInactive: true });
                                          setNewFeeSchedules(result.schedules || []);
                                          notify(schedule.isActive ? 'Schedule deactivated.' : 'Schedule activated.');
                                        } catch (error: any) {
                                          setNewFeeError(error.message || 'Unable to change schedule activation.');
                                        } finally {
                                          setNewFeeBusy(false);
                                        }
                                      }}
                                      className="font-bold text-red-700 dark:text-red-400"
                                    >
                                      {schedule.isActive ? 'Deactivate' : 'Activate'}
                                    </button>
                                    {isExactSuperAdmin && (
                                      <button
                                        type="button"
                                        disabled={newFeeBusy}
                                        onClick={async () => {
                                          const confirmed = await showConfirm(
                                            `Permanently delete the ${schedule.session} ${schedule.level} fee schedule for ${programmes.find((p) => p.id === schedule.programmeId)?.name || schedule.programmeId}?\n\nThis applies even if the schedule is published or has been used. Its saved fee item names and amounts and historical financial records will be retained; schedule references will be detached. This action cannot be undone.`
                                          );
                                          if (!confirmed) return;

                                          setNewFeeBusy(true);
                                          setNewFeeError('');
                                          try {
                                            await api.deleteNewFeeSchedule(schedule.id);
                                            const result = await api.getNewFeeSchedules({ includeInactive: true });
                                            setNewFeeSchedules(result.schedules || []);

                                            if (selectedNewSchedule?.id === schedule.id) {
                                              setSelectedNewSchedule(null);
                                              setSelectedNewScheduleItems([]);
                                            }

                                            notify('Programme fee schedule permanently deleted. Historical snapshots and audit history are preserved.');
                                          } catch (error: any) {
                                            setNewFeeError(error.message || 'Unable to permanently delete schedule.');
                                          } finally {
                                            setNewFeeBusy(false);
                                          }
                                        }}
                                        className="font-bold text-red-700 dark:text-red-400"
                                      >
                                        Delete Permanently
                                      </button>
                                    )}
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                        {newFeeSchedules.length === 0 && (
                          <tr><td colSpan={7} className="p-5 text-center text-slate-500">No new fee schedules loaded. Use Refresh Schedules to load records.</td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>

                  {selectedNewSchedule && (
                    <div className="space-y-3 rounded-xl border border-slate-200 dark:border-slate-700 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h4 className="font-bold text-slate-900 dark:text-white">Schedule Items</h4>
                          <p className="text-xs text-slate-500">
                            {selectedNewSchedule.session} - {selectedNewSchedule.level} - {selectedNewSchedule.status}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedNewSchedule(null);
                            setSelectedNewScheduleItems([]);
                          }}
                          className="text-xs font-bold text-slate-600 dark:text-slate-300"
                        >
                          Close Details
                        </button>
                      </div>

                      {['SUPER_ADMIN', 'BURSAR', 'RECTOR'].includes(role) && selectedNewSchedule.status === 'DRAFT' && selectedNewSchedule.isActive && (
                        <form
                          className="grid grid-cols-1 md:grid-cols-4 gap-2"
                          onSubmit={async (event) => {
                            event.preventDefault();
                            if (!newScheduleItemForm.feeCatalogItemId) {
                              notify('Select a fee catalog item.', 'error');
                              return;
                            }
                            const priority = Number(newScheduleItemForm.allocationPriority);
                            if (!Number.isInteger(priority) || priority < 0) {
                              notify('Enter a non-negative whole-number priority.', 'error');
                              return;
                            }                            setNewFeeBusy(true);
                            setNewFeeError('');
                            try {
                              await api.addNewFeeScheduleItem(selectedNewSchedule.id, {
                                feeCatalogItemId: newScheduleItemForm.feeCatalogItemId,
                                allocationPriority: priority,
                              });
                              const detail = await api.getNewFeeSchedule(selectedNewSchedule.id);
                              setSelectedNewSchedule(detail.schedule || selectedNewSchedule);
                              setSelectedNewScheduleItems(detail.items || []);
                              const list = await api.getNewFeeSchedules({ includeInactive: true });
                              setNewFeeSchedules(list.schedules || []);
                              setNewScheduleItemForm({
                                feeCatalogItemId: '',
                                allocationPriority: '100',
                              });
                              notify('Fee item added to draft schedule.');
                            } catch (error: any) {
                              setNewFeeError(error.message || 'Unable to add schedule item.');
                            } finally {
                              setNewFeeBusy(false);
                            }
                          }}
                        >
                          <select
                            required
                            value={newScheduleItemForm.feeCatalogItemId}
                            onChange={(event) => setNewScheduleItemForm({ ...newScheduleItemForm, feeCatalogItemId: event.target.value })}
                            className="rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 p-2 text-sm"
                          >
                            <option value="">Select active catalog fee</option>
                            {newFeeCatalog.filter((item) => item.isActive).map((item) => (
                              <option key={item.id} value={item.id}>{item.name} - {Number(item.amount).toLocaleString()}</option>
                            ))}
                          </select>
                          
                          <input
                            type="number"
                            min="0"
                            step="1"
                            value={newScheduleItemForm.allocationPriority}
                            onChange={(event) => setNewScheduleItemForm({ ...newScheduleItemForm, allocationPriority: event.target.value })}
                            placeholder="Allocation priority"
                            className="rounded-lg border border-slate-300 dark:border-slate-600 bg-transparent p-2 text-sm"
                          />
                          <button type="submit" disabled={newFeeBusy} className="rounded-lg bg-emerald-800 text-white p-2 text-xs font-bold disabled:opacity-50">
                            Add Fee Item
                          </button>
                        </form>
                      )}

                      <div className="overflow-x-auto">
                        <table className="w-full text-xs text-left">
                          <thead className="bg-slate-100 dark:bg-slate-800">
                            <tr>
                              <th className="p-2">Fee</th>
                              <th className="p-2">Category</th>
                              <th className="p-2">Base Amount</th>
                              
                              <th className="p-2">Effective</th>
                              <th className="p-2">Priority</th>
                              {['SUPER_ADMIN', 'BURSAR', 'RECTOR'].includes(role) && selectedNewSchedule.status === 'DRAFT' && <th className="p-2">Action</th>}
                            </tr>
                          </thead>
                          <tbody>
                            {selectedNewScheduleItems.map((item) => (
                              <tr key={item.id} className="border-t border-slate-200 dark:border-slate-700">
                                <td className="p-2">{item.feeNameSnapshot}</td>
                                <td className="p-2">{item.feeCategorySnapshot}</td>
                                <td className="p-2">{Number(item.baseAmountSnapshot).toLocaleString()}</td>
                                
                                <td className="p-2 font-bold">{Number(item.effectiveAmount).toLocaleString()}</td>
                                <td className="p-2">
                                  {editingNewScheduleItemId === item.id ? (
                                    <input
                                      type="number"
                                      min="0"
                                      step="1"
                                      value={editingNewScheduleItemForm.allocationPriority}
                                      onChange={(event) => setEditingNewScheduleItemForm({ ...editingNewScheduleItemForm, allocationPriority: event.target.value })}
                                      className="w-20 rounded border border-slate-300 dark:border-slate-600 bg-transparent p-1"
                                    />
                                  ) : item.allocationPriority}
                                </td>
                                {['SUPER_ADMIN', 'BURSAR', 'RECTOR'].includes(role) && selectedNewSchedule.status === 'DRAFT' && (
                                  <td className="p-2">
                                    <div className="flex flex-wrap items-center gap-2">
                                      {editingNewScheduleItemId === item.id ? (
                                        <>
                                          <button
                                            type="button"
                                            disabled={newFeeBusy}
                                            onClick={async () => {
                                              const priority = Number(editingNewScheduleItemForm.allocationPriority);

                                              if (!Number.isInteger(priority) || priority < 0 || priority > 2147483647) {
                                                notify('Enter a whole-number priority from 0 to 2147483647.', 'error');
                                                return;
                                              }
                                              setNewFeeBusy(true);
                                              setNewFeeError('');
                                              try {
                                                await api.updateNewFeeScheduleItem(selectedNewSchedule.id, item.id, {
                                                  allocationPriority: priority,
                                                });
                                                const detail = await api.getNewFeeSchedule(selectedNewSchedule.id);
                                                setSelectedNewSchedule(detail.schedule || selectedNewSchedule);
                                                setSelectedNewScheduleItems(detail.items || []);
                                                const list = await api.getNewFeeSchedules({ includeInactive: true });
                                                setNewFeeSchedules(list.schedules || []);
                                                setEditingNewScheduleItemId(null);
                                                notify('Schedule item updated.');
                                              } catch (error: any) {
                                                setNewFeeError(error.message || 'Unable to update schedule item.');
                                              } finally {
                                                setNewFeeBusy(false);
                                              }
                                            }}
                                            className="font-bold text-emerald-700 dark:text-emerald-400 disabled:opacity-50"
                                          >
                                            Save
                                          </button>
                                          <button
                                            type="button"
                                            disabled={newFeeBusy}
                                            onClick={() => setEditingNewScheduleItemId(null)}
                                            className="font-bold text-slate-600 dark:text-slate-300"
                                          >
                                            Cancel
                                          </button>
                                        </>
                                      ) : (
                                        <>
                                          <button
                                            type="button"
                                            disabled={newFeeBusy}
                                            onClick={() => {
                                              setEditingNewScheduleItemForm({
                                                allocationPriority: String(item.allocationPriority),
                                              });
                                              setEditingNewScheduleItemId(item.id);
                                            }}
                                            className="font-bold text-blue-700 dark:text-blue-400 disabled:opacity-50"
                                          >
                                            Edit
                                          </button>
                                          <button
                                            type="button"
                                            disabled={newFeeBusy}
                                            onClick={async () => {
                                              setNewFeeBusy(true);
                                              setNewFeeError('');
                                              try {
                                                await api.removeNewFeeScheduleItem(selectedNewSchedule.id, item.id);
                                                const detail = await api.getNewFeeSchedule(selectedNewSchedule.id);
                                                setSelectedNewSchedule(detail.schedule || selectedNewSchedule);
                                                setSelectedNewScheduleItems(detail.items || []);
                                                const list = await api.getNewFeeSchedules({ includeInactive: true });
                                                setNewFeeSchedules(list.schedules || []);
                                                notify('Schedule item removed.');
                                              } catch (error: any) {
                                                setNewFeeError(error.message || 'Unable to remove schedule item.');
                                              } finally {
                                                setNewFeeBusy(false);
                                              }
                                            }}
                                            className="font-bold text-red-700 dark:text-red-400 disabled:opacity-50"
                                          >
                                            Remove
                                          </button>
                                        </>
                                      )}
                                    </div>
                                  </td>
                                )}
                              </tr>
                            ))}
                            {selectedNewScheduleItems.length === 0 && (
                              <tr><td colSpan={7} className="p-3 text-center text-slate-500">No items have been added to this schedule.</td></tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              )}
              {financeSubView === 'admission_retries' && canManageAdmissionFeeActivations && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="font-bold text-slate-900 dark:text-white">
                        Admission Fee Activation Monitor
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Review pending or failed fee activations. Retry each record individually after checking its status.
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={admissionRetryBusy}
                      onClick={async () => {
                        setAdmissionRetryBusy(true);
                        setAdmissionRetryError('');
                        try {
                          const result = await api.getRetryableAdmissionFeeActivations(100);
                          setAdmissionRetryItems(result.items || []);
                        } catch (error) {
                          setAdmissionRetryError(
                            error instanceof Error ? error.message : 'Could not load admission fee activations.'
                          );
                        } finally {
                          setAdmissionRetryBusy(false);
                        }
                      }}
                      className="px-3 py-2 rounded-lg bg-slate-800 text-white text-xs font-bold disabled:opacity-50"
                    >
                      {admissionRetryBusy ? 'Loading...' : 'Refresh Activations'}
                    </button>
                  </div>

                  {admissionRetryError && (
                    <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">
                      {admissionRetryError}
                    </div>
                  )}

                  <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                        <tr>
                          <th className="p-3">Application ID</th>
                          <th className="p-3">Student ID</th>
                          <th className="p-3">Programme</th>
                          <th className="p-3">Session / Level</th>
                          <th className="p-3">Status</th>
                          <th className="p-3">Attempts</th>
                          <th className="p-3">Last Error Code</th>
                          <th className="p-3">Last Activation</th>
                          <th className="p-3">Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {admissionRetryItems.length === 0 ? (
                          <tr>
                            <td colSpan={9} className="p-6 text-center text-slate-500">
                              No retryable admission fee activations loaded. Select Refresh Activations to check.
                            </td>
                          </tr>
                        ) : admissionRetryItems.map((item) => (
                          <tr key={item.applicationId} className="border-t border-slate-200 dark:border-slate-800">
                            <td className="p-3 font-mono">{item.applicationId}</td>
                            <td className="p-3 font-mono">{item.studentId}</td>
                            <td className="p-3">{item.programmeId}</td>
                            <td className="p-3">
                              <div>{item.academicSession}</div>
                              <div className="text-slate-500">{item.level}</div>
                            </td>
                            <td className="p-3">
                              <span className={`rounded px-2 py-1 font-bold ${
                                item.status === 'FAILED'
                                  ? 'bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-300'
                                  : 'bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
                              }`}>
                                {item.status}
                              </span>
                            </td>
                            <td className="p-3">{item.attempts}</td>
                            <td className="p-3">{item.lastError || '-'}</td>
                            <td className="p-3">
                              {item.activatedAt ? new Date(item.activatedAt).toLocaleString() : '-'}
                            </td>
                            <td className="p-3">
                              <button
                                type="button"
                                disabled={admissionRetryBusy || admissionRetryingId !== null}
                                onClick={async () => {
                                  setAdmissionRetryingId(item.applicationId);
                                  setAdmissionRetryError('');
                                  try {
                                    await api.retryAdmissionFeeActivation(item.applicationId);
                                    const refreshed = await api.getRetryableAdmissionFeeActivations(100);
                                    setAdmissionRetryItems(refreshed.items || []);
                                  } catch (error) {
                                    setAdmissionRetryError(
                                      error instanceof Error ? error.message : 'The activation retry did not complete.'
                                    );
                                  } finally {
                                    setAdmissionRetryingId(null);
                                  }
                                }}
                                className="rounded-lg bg-emerald-800 px-3 py-1.5 font-bold text-white disabled:opacity-50"
                              >
                                {admissionRetryingId === item.applicationId ? 'Retrying...' : 'Retry'}
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
              {financeSubView === 'schedules' && (
                <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 uppercase font-bold text-[11px]">
                      <tr>
                        <th className="p-3">Fee Title</th>
                        <th className="p-3">Programme</th>
                        <th className="p-3">Category</th>
                        <th className="p-3">Level</th>
                        <th className="p-3">Session</th>
                        <th className="p-3 text-right">Amount (₦)</th>

                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {feeSchedules
                        .filter((f) => matchesWildcard(financeQuery, f.title, f.category, f.level, f.amount))
                        .map((f) => (
                          <tr key={f.id}>
                            <td className="p-3 font-bold text-slate-900 dark:text-white">{f.title}</td>
                            <td className="p-3">{programmes.find((p) => p.id === f.programmeId)?.code || 'General'}</td>
                            <td className="p-3">{f.category}</td>
                            <td className="p-3">{f.level || 'All'}</td>
                            <td className="p-3">{f.session}</td>
                            <td className="p-3 text-right font-mono font-bold tabular-nums">
                              ₦{Number(f.amount).toLocaleString('en-NG')}
                            </td>

                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              )}

              {financeSubView === 'invoices' && (
                <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 uppercase font-bold text-[11px]">
                      <tr>
                        <th className="p-3">Invoice No</th>
                        <th className="p-3">Student</th>
                        <th className="p-3">Title</th>
                        <th className="p-3 text-right">Amount</th>
                        <th className="p-3">Status</th>
                        <th className="p-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {invoices
                        .filter((inv) => {
                          const std = students.find((s) => s.id === inv.studentId);
                          return matchesWildcard(financeQuery, inv.invoiceNumber, inv.title, inv.status, std?.fullName, std?.matricNumber);
                        })
                        .map((inv) => {
                          const std = students.find((s) => s.id === inv.studentId);
                          const isConsolidatedGrouping =
                            Boolean(inv.isConsolidatedGrouping) ||
                            /academic session consolidated fees|consolidated college fees/i.test(inv.title || '');
                          return (
                            <tr key={inv.id}>
                              <td className="p-3 font-mono font-bold text-emerald-900 dark:text-emerald-400">
                                {inv.invoiceNumber}
                              </td>
                              <td className="p-3">
                                <div className="font-bold">{std?.fullName || inv.studentId}</div>
                                <div className="text-[11px] font-mono text-slate-500">{std?.matricNumber}</div>
                              </td>
                              <td className="p-3">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span>{inv.title}</span>
                                  {isConsolidatedGrouping && (
                                    <span
                                      title="Settlement grouping record for itemized session fees (never counted twice in student fee balances)"
                                      className="px-1.5 py-0.5 rounded bg-sky-50 text-sky-800 border border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800 text-[10px] font-bold"
                                    >
                                      Consolidated Grouping / Settlement
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="p-3 text-right font-mono font-bold tabular-nums">
                                ₦{Number(inv.amount).toLocaleString('en-NG')}
                              </td>
                              <td className="p-3">
                                <span
                                  className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                                    inv.status === 'PAID'
                                      ? 'bg-emerald-100 text-emerald-800'
                                      : 'bg-amber-100 text-amber-800'
                                  }`}
                                >
                                  {inv.status}
                                </span>
                              </td>
                              <td className="p-3 text-right whitespace-nowrap space-x-1">
                                {inv.status !== 'PAID' && (
                                  <button
                                    onClick={async () => {
                                      await api.updateInvoice(inv.id, { status: 'PAID', amountPaid: inv.amount });
                                      notify('Invoice marked as PAID.');
                                      loadData();
                                    }}
                                    className="px-2 py-1 bg-emerald-800 text-white rounded text-[10px] font-bold cursor-pointer"
                                  >
                                    Mark Paid
                                  </button>
                                )}
                                {renderDeleteButton(`inv-${inv.id}`, async () => {
                                  await api.deleteInvoice(inv.id);
                                  setConfirmDeleteKey(null);
                                  notify('Invoice deleted.');
                                  loadData();
                                })}
                              </td>
                            </tr>
                          );
                        })}
                    </tbody>
                  </table>
                </div>
              )}

              {financeSubView === 'payments' && (
                <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 uppercase font-bold text-[11px]">
                      <tr>
                        <th className="p-3">Transaction Ref</th>
                        <th className="p-3">Student</th>
                        <th className="p-3">Amount</th>
                        <th className="p-3">Channel</th>
                        <th className="p-3">Provider Ref</th>
                        <th className="p-3">Date</th>
                        <th className="p-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {payments
                        .filter((p) => matchesWildcard(financeQuery, p.reference, p.providerReference, p.channel, p.studentId))
                        .map((p) => {
                          const std = students.find((s) => s.id === p.studentId);
                          return (
                            <tr key={p.id}>
                              <td className="p-3 font-mono font-bold text-emerald-900 dark:text-emerald-400">
                                {p.reference}
                              </td>
                              <td className="p-3">{std?.fullName || p.studentId}</td>
                              <td className="p-3 font-black tabular-nums">
                                ₦{Number(p.amount).toLocaleString('en-NG')}
                              </td>
                              <td className="p-3">{p.channel}</td>
                              <td className="p-3 font-mono text-slate-500">{p.providerReference}</td>
                              <td className="p-3">{new Date(p.paidAt).toLocaleDateString('en-GB')}</td>
                              <td className="p-3 text-right whitespace-nowrap space-x-1">
                                <button
                                  onClick={() => onOpenPrintModal('PAYMENT_RECEIPT', { ...p, student: std })}
                                  className="px-2.5 py-1 text-xs bg-slate-100 dark:bg-slate-800 rounded font-semibold cursor-pointer"
                                >
                                  Receipt
                                </button>
                                {user?.role === 'SUPER_ADMIN' && (
                                  <button
                                    type="button"
                                    onClick={() => onOpenPrintModal('PAYMENT_RECEIPT', {
                                      ...p,
                                      student: std,
                                      __currentCmsPreview: true
                                    })}
                                    className="px-2.5 py-1 text-xs bg-amber-100 text-amber-900 dark:bg-amber-900/30 dark:text-amber-200 rounded font-semibold cursor-pointer"
                                  >
                                    Preview Current CMS
                                  </button>
                                )}
                                {user?.role === 'SUPER_ADMIN' && (
                                  <button
                                    type="button"
                                    onClick={() => setEditingPaymentReceipt({
                                      payment: p,
                                      studentName: (p as any).receiptDetails?.studentName || std?.fullName || '',
                                      matricNumber: (p as any).receiptDetails?.matricNumber || std?.matricNumber || '',
                                      feeDescription: (p as any).receiptDetails?.feeDescription || p.feeTitle || '',
                                      payerName: (p as any).receiptDetails?.payerName || '',
                                      reason: ''
                                    })}
                                    className="px-2.5 py-1 text-xs bg-amber-100 text-amber-900 dark:bg-amber-900/30 dark:text-amber-200 rounded font-semibold cursor-pointer"
                                  >
                                    Edit Receipt
                                  </button>
                                )}
                                {isSuperAdmin &&
                                  renderDeleteButton(`pay-${p.id}`, async () => {
                                    await api.deletePayment(p.id);
                                    setConfirmDeleteKey(null);
                                    notify('Payment transaction deleted.');
                                    loadData();
                                  })}
                              </td>
                            </tr>
                          );
                        })}
                    </tbody>
                  </table>
                </div>
              )}

              {editingPaymentReceipt && (
                <div className="fixed inset-0 z-[100] bg-black/60 flex items-center justify-center p-4">
                  <div className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-xl bg-white dark:bg-slate-900 shadow-2xl border border-slate-200 dark:border-slate-700">
                    <div className="p-5 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between">
                      <div>
                        <h3 className="text-lg font-bold text-slate-900 dark:text-white">Correct Receipt Details</h3>
                        <p className="text-xs text-slate-500 mt-1">Presentation metadata only. The verified payment will not be changed.</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => !receiptEditBusy && setEditingPaymentReceipt(null)}
                        disabled={receiptEditBusy}
                        className="text-slate-500 hover:text-slate-900 text-xl"
                        aria-label="Close"
                      >
                        -
                      </button>
                    </div>

                    <div className="p-5 space-y-4">
                      <div className="rounded-lg bg-slate-50 dark:bg-slate-800 p-3 text-xs">
                        <div><strong>Transaction reference:</strong> {editingPaymentReceipt.payment.reference || editingPaymentReceipt.payment.id}</div>
                        <div><strong>Payment amount:</strong> ₦{Number(editingPaymentReceipt.payment.amount || 0).toLocaleString('en-NG')}</div>
                        <div><strong>Status:</strong> {editingPaymentReceipt.payment.status}</div>
                      </div>

                      <label className="block text-sm font-semibold">
                        Student name
                        <input
                          value={editingPaymentReceipt.studentName}
                          onChange={(e) => setEditingPaymentReceipt(v => v ? {...v, studentName: e.target.value} : v)}
                          maxLength={200}
                          className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-950 p-2.5 font-normal"
                        />
                      </label>

                      <label className="block text-sm font-semibold">
                        Matriculation number
                        <input
                          value={editingPaymentReceipt.matricNumber}
                          onChange={(e) => setEditingPaymentReceipt(v => v ? {...v, matricNumber: e.target.value} : v)}
                          maxLength={80}
                          className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-950 p-2.5 font-normal"
                        />
                      </label>

                      <label className="block text-sm font-semibold">
                        Fee description
                        <input
                          value={editingPaymentReceipt.feeDescription}
                          onChange={(e) => setEditingPaymentReceipt(v => v ? {...v, feeDescription: e.target.value} : v)}
                          maxLength={255}
                          className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-950 p-2.5 font-normal"
                        />
                      </label>

                      <label className="block text-sm font-semibold">
                        Payer name
                        <input
                          value={editingPaymentReceipt.payerName}
                          onChange={(e) => setEditingPaymentReceipt(v => v ? {...v, payerName: e.target.value} : v)}
                          maxLength={200}
                          className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-950 p-2.5 font-normal"
                        />
                      </label>

                      <label className="block text-sm font-semibold">
                        Reason for correction <span className="text-red-600">*</span>
                        <textarea
                          value={editingPaymentReceipt.reason}
                          onChange={(e) => setEditingPaymentReceipt(v => v ? {...v, reason: e.target.value} : v)}
                          minLength={5}
                          maxLength={1000}
                          rows={3}
                          placeholder="Explain why these receipt details need correction."
                          className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-950 p-2.5 font-normal"
                        />
                      </label>

                      <div className="flex justify-end gap-2 pt-2">
                        <button
                          type="button"
                          disabled={receiptEditBusy}
                          onClick={() => setEditingPaymentReceipt(null)}
                          className="px-4 py-2 rounded-lg border border-slate-300 text-sm font-semibold"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={receiptEditBusy}
                          onClick={async () => {
                            const edit = editingPaymentReceipt;
                            if (!edit) return;

                            if (!edit.studentName.trim() || !edit.feeDescription.trim() || edit.reason.trim().length < 5) {
                              notify('Student name, fee description and a correction reason of at least 5 characters are required.');
                              return;
                            }

                            setReceiptEditBusy(true);
                            try {
                              await api.updatePaymentReceiptDetails(String(edit.payment.id), {
                                studentName: edit.studentName,
                                matricNumber: edit.matricNumber,
                                feeDescription: edit.feeDescription,
                                payerName: edit.payerName,
                                reason: edit.reason
                              });
                              setEditingPaymentReceipt(null);
                              notify('Receipt details corrected. The payment transaction was not changed.');
                              loadData();
                            } catch (error: any) {
                              notify(error?.message || 'Unable to update receipt details.');
                            } finally {
                              setReceiptEditBusy(false);
                            }
                          }}
                          className="px-4 py-2 rounded-lg bg-emerald-700 text-white text-sm font-semibold disabled:opacity-50"
                        >
                          {receiptEditBusy ? 'Saving...' : 'Save Receipt Correction'}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {financeSubView === 'waivers' && (
                <div className="space-y-5">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-end rounded-xl border border-slate-200 dark:border-slate-800 p-4 bg-slate-50/60 dark:bg-slate-800/30 text-xs">
                    <div>
                      <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">
                        Inspect Student Fee Ledger &amp; Grant Waiver
                      </label>
                      <select
                        value={ledgerStudentId}
                        onChange={(e) => void loadStudentFeeLedger(e.target.value)}
                        className="w-full p-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                      >
                        <option value="">-- Choose Student --</option>
                        {students.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.fullName} ({s.matricNumber} - {s.level})
                          </option>
                        ))}
                      </select>
                    </div>
                    {selectedStudentLedger && (
                      <div className="grid grid-cols-3 gap-2 tabular-nums">
                        <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700">
                          <div className="text-[10px] text-slate-500 uppercase">Applicable</div>
                          <div className="font-black">₦{selectedStudentLedger.totalApplicableAll.toLocaleString('en-NG')}</div>
                        </div>
                        <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700">
                          <div className="text-[10px] text-slate-500 uppercase">Waived</div>
                          <div className="font-black text-sky-700">₦{selectedStudentLedger.totalWaivedAll.toLocaleString('en-NG')}</div>
                        </div>
                        <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700">
                          <div className="text-[10px] text-slate-500 uppercase">Balance</div>
                          <div className="font-black text-amber-800">₦{selectedStudentLedger.totalOutstandingAll.toLocaleString('en-NG')}</div>
                        </div>
                      </div>
                    )}
                  </div>

                  {selectedStudentLedger && (
                    <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                      {user?.role === 'SUPER_ADMIN' && (
                        <form
                          onSubmit={handleCorrectFeeStatus}
                          className="lg:col-span-1 rounded-xl border border-amber-200 bg-amber-50/40 p-4 space-y-3"
                        >
                          <div>
                            <h3 className="font-semibold text-gray-900">Administrative Fee Status Correction</h3>
                            <p className="text-xs text-gray-600 mt-1">
                              Correct one fee item only. Setting UNPAID reopens its full configured amount and closes pending checkout attempts. Historical payments, allocations and receipts remain unchanged.
                            </p>
                          </div>

                          <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">
                              Student fee item
                            </label>
                            <select
                              value={feeStatusForm.feeItemId}
                              onChange={(e) =>
                                setFeeStatusForm((prev) => ({ ...prev, feeItemId: e.target.value }))
                              }
                              className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
                              required
                            >
                              <option value="">Select fee item</option>
                              {selectedStudentLedger.items.map((item: any) => (
                                <option key={item.id} value={item.id}>
                                  {item.title} - {item.status}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">
                              Corrected status
                            </label>
                            <select
                              value={feeStatusForm.status}
                              onChange={(e) =>
                                setFeeStatusForm((prev) => ({
                                  ...prev,
                                  status: e.target.value as 'PAID' | 'UNPAID',
                                }))
                              }
                              className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
                            >
                              <option value="PAID">PAID</option>
                              <option value="UNPAID">UNPAID - Reset full configured balance</option>
                            </select>
                          </div>

                          <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">
                              Mandatory reason
                            </label>
                            <textarea
                              value={feeStatusForm.reason}
                              onChange={(e) =>
                                setFeeStatusForm((prev) => ({ ...prev, reason: e.target.value }))
                              }
                              minLength={3}
                              required
                              rows={3}
                              className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
                              placeholder="Explain why this fee status requires correction"
                            />
                          </div>

                          <button
                            type="submit"
                            disabled={
                              feeStatusBusy ||
                              !feeStatusForm.feeItemId ||
                              feeStatusForm.reason.trim().length < 3
                            }
                            className="w-full rounded-lg bg-amber-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
                          >
                            {feeStatusBusy ? 'Applying correction...' : 'Correct fee status'}
                          </button>
                        </form>
                      )}

                      <form onSubmit={handleGrantWaiver} className="lg:col-span-1 rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 text-xs">
                        <h3 className="font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                          <Tag className="w-4 h-4 text-emerald-700" /> Apply Fee Waiver
                        </h3>
                        <div>
                          <label className="block font-semibold mb-1">Fee Item *</label>
                          <select
                            required
                            value={waiverForm.feeItemId}
                            onChange={(e) => {
                              const item = selectedStudentLedger.items.find((i) => i.id === e.target.value);
                              setWaiverForm({
                                ...waiverForm,
                                feeItemId: e.target.value,
                                amount: item ? String(item.balanceRemaining) : waiverForm.amount,
                              });
                            }}
                            className="w-full p-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                          >
                            <option value="">-- Select Fee Item --</option>
                            {selectedStudentLedger.items
                              .filter((i) => i.balanceRemaining > 0)
                              .map((i) => (
                                <option key={i.id} value={i.id}>
                                  {i.title} (Bal: ₦{i.balanceRemaining.toLocaleString('en-NG')})
                                </option>
                              ))}
                          </select>
                        </div>
                        <div>
                          <label className="block font-semibold mb-1">Waiver Amount (₦) *</label>
                          <input
                            type="number"
                            min={1}
                            required
                            value={waiverForm.amount}
                            onChange={(e) => setWaiverForm({ ...waiverForm, amount: e.target.value })}
                            className="w-full p-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                          />
                        </div>
                        <div>
                          <label className="block font-semibold mb-1">Justification / Scholarship Ref *</label>
                          <textarea
                            rows={2}
                            required
                            value={waiverForm.reason}
                            onChange={(e) => setWaiverForm({ ...waiverForm, reason: e.target.value })}
                            placeholder="e.g. Rector Merit Scholarship / Bursary Approved Exemption"
                            className="w-full p-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                          />
                        </div>
                        <button
                          type="submit"
                          disabled={waiverBusy || !waiverForm.feeItemId}
                          className="w-full py-2 rounded-lg bg-emerald-800 hover:bg-emerald-900 text-white font-bold disabled:opacity-50 cursor-pointer"
                        >
                          {waiverBusy ? 'Applying...' : 'Approve & Apply Waiver'}
                        </button>
                      </form>

                      <div className="lg:col-span-2 overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                        <table className="w-full text-xs text-left">
                          <thead className="bg-slate-100 dark:bg-slate-800 font-bold uppercase text-[11px]">
                            <tr>
                              <th className="p-2.5">Fee Item</th>
                              <th className="p-2.5 text-right">Amount</th>
                              <th className="p-2.5 text-right">Paid</th>
                              <th className="p-2.5 text-right">Waived</th>
                              <th className="p-2.5 text-right">Balance</th>
                              <th className="p-2.5">Status</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
                            {selectedStudentLedger.items.map((item) => (
                              <tr key={item.id}>
                                <td className="p-2.5 font-semibold">{item.title}</td>
                                <td className="p-2.5 text-right">₦{item.amountDue.toLocaleString('en-NG')}</td>
                                <td className="p-2.5 text-right text-emerald-700">₦{item.amountPaid.toLocaleString('en-NG')}</td>
                                <td className="p-2.5 text-right text-sky-700">₦{item.amountWaived.toLocaleString('en-NG')}</td>
                                <td className="p-2.5 text-right font-bold">₦{item.balanceRemaining.toLocaleString('en-NG')}</td>
                                <td className="p-2.5 font-bold">{item.status}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-100 dark:bg-slate-800 font-bold uppercase text-[11px]">
                        <tr>
                          <th className="p-3">Student</th>
                          <th className="p-3">Fee Item</th>
                          <th className="p-3 text-right">Waived Amount</th>
                          <th className="p-3">Reason</th>
                          <th className="p-3">Approved By</th>
                          <th className="p-3">Status</th>
                          <th className="p-3 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                        {feeWaivers.length === 0 ? (
                          <tr>
                            <td colSpan={7} className="p-6 text-center text-slate-500">
                              No fee waivers granted yet. Select a student above to inspect their fee ledger and grant a waiver.
                            </td>
                          </tr>
                        ) : (
                          feeWaivers.map((w) => {
                            const std = students.find((s) => s.id === w.studentId);
                            return (
                              <tr key={w.id}>
                                <td className="p-3 font-semibold">{std ? `${std.fullName} (${std.matricNumber})` : w.studentId}</td>
                                <td className="p-3 font-mono">{w.feeItemId}</td>
                                <td className="p-3 text-right font-mono font-bold">₦{Number(w.amount).toLocaleString('en-NG')}</td>
                                <td className="p-3">{w.reason}</td>
                                <td className="p-3 text-slate-500">{w.grantedBy}</td>
                                <td className="p-3">
                                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${w.isActive !== false ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'}`}>
                                    {w.isActive !== false ? 'ACTIVE' : 'REVOKED'}
                                  </span>
                                </td>
                                <td className="p-3 text-right">
                                  {w.isActive !== false && (
                                    <button
                                      type="button"
                                      disabled={waiverBusy}
                                      onClick={() => void handleRevokeWaiver(w.id)}
                                      className="px-2.5 py-1 rounded bg-red-50 text-red-700 border border-red-200 text-[11px] font-bold cursor-pointer"
                                    >
                                      Revoke
                                    </button>
                                  )}
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ==================== 7. SUPER ADMIN GLOBAL CRUD HUB ==================== */}
          {safeActiveSubTab === 'global_crud' && (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                    Super Admin Global Data Controller
                  </span>
                  <h2 className="text-lg font-black text-slate-900 dark:text-white">
                    Full Create / Read / Update / Delete Across All Collections
                  </h2>
                </div>
                {['users', 'students', 'invoices'].includes(
                  crudEntity
                ) && (
                  <button
                    onClick={openGlobalCrudCreate}
                    className="px-4 py-2 bg-emerald-800 hover:bg-emerald-900 text-white font-bold text-xs rounded-xl flex items-center gap-1.5 cursor-pointer"
                  >
                    <Plus className="w-4 h-4" /> Create New {crudEntity}
                  </button>
                )}
              </div>

              {/* Entity Selector Pills */}
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    ['students', `Students (${students.length})`],
                    ['users', `Users (${usersList.length})`],
                    ['applications', `Applications (${applications.length})`],

                    ['registrations', `Registrations (${registrations.length})`],
                    ['results', `Results (${results.length})`],
                    ['feeSchedules', `Fees (${feeSchedules.length})`],
                    ['invoices', `Invoices (${invoices.length})`],
                    ['documents', `Transcripts/Certs (${issuedDocs.length})`],
                    ['attendance', `Attendance (${attendance.length})`],
                    ['tickets', `Tickets (${tickets.length})`],
                  ] as Array<[CrudEntity, string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    onClick={() => {
                      setCrudEntity(key);
                      setConfirmDeleteKey(null);
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer border transition ${
                      crudEntity === key
                        ? 'bg-emerald-900 text-amber-300 border-emerald-900'
                        : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <WildcardFilterBar
                query={crudQuery}
                onQueryChange={setCrudQuery}
                placeholder={`Wildcard search inside ${crudEntity} (supports * and ?)...`}
                filteredCount={crudRecords.length}
              />

              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                {crudEntity === 'results' ? (
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 uppercase font-bold text-[11px]">
                      <tr>
                        <th className="p-3">ID</th>
                        <th className="p-3">Student</th>
                        <th className="p-3">Course</th>
                        <th className="p-3">Score / Grade</th>
                        <th className="p-3">Units &amp; Term</th>
                        <th className="p-3">Status</th>
                        <th className="p-3 text-right">CRUD Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {crudRecords.map((item) => {
                        const resolved = resolveCrudResultDisplay(item, {
                          studentById,
                          userById,
                          courseById,
                        });
                        return (
                          <tr key={item.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                            <td className="p-3 font-mono text-[11px] text-slate-500">{item.id}</td>
                            <td className="p-3">
                              <div
                                className={`font-bold ${
                                  resolved.studentMissing
                                    ? 'text-amber-700 dark:text-amber-400'
                                    : 'text-slate-900 dark:text-white'
                                }`}
                              >
                                {resolved.studentFullName}
                              </div>
                              <div className="font-mono text-[11px] text-slate-500">
                                {resolved.matricNumber}
                              </div>
                            </td>
                            <td className="p-3">
                              <div
                                className={`font-bold ${
                                  resolved.courseMissing
                                    ? 'text-amber-700 dark:text-amber-400'
                                    : 'text-slate-900 dark:text-white'
                                }`}
                              >
                                {resolved.courseTitle}
                              </div>
                              <div className="font-mono text-[11px] text-slate-500">
                                {resolved.courseCode}
                              </div>
                            </td>
                            <td className="p-3 tabular-nums">
                              <div className="font-bold text-slate-900 dark:text-white">
                                {resolved.totalScore !== null
                                  ? `${resolved.totalScore}${resolved.grade ? ` (${resolved.grade})` : ''}`
                                  : 'Pending'}
                              </div>
                              {resolved.caScore !== null && resolved.examScore !== null && (
                                <div className="text-[11px] text-slate-500">
                                  CA {resolved.caScore} - Exam {resolved.examScore}
                                </div>
                              )}
                            </td>
                            <td className="p-3 text-slate-600 dark:text-slate-300">
                              <div>
                                {resolved.creditUnits !== null ? `${resolved.creditUnits} Units` : 'Units N/A'}
                                {resolved.level ? ` - ${resolved.level}` : ''}
                              </div>
                              <div className="text-[11px] text-slate-500">
                                {[resolved.semester, resolved.session].filter(Boolean).join(' - ') || '-'}
                              </div>
                            </td>
                            <td className="p-3">
                              <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-bold">
                                {resolved.status || 'UNKNOWN'}
                              </span>
                            </td>
                            <td className="p-3 text-right whitespace-nowrap space-x-1">
                              <button
                                onClick={() => openGlobalCrudEdit(item)}
                                className="px-2.5 py-1 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Edit className="w-3 h-3" /> Edit
                              </button>
                              {renderDeleteButton(`crud-${crudEntity}-${item.id}`, () =>
                                handleGlobalCrudDelete(crudEntity, item.id)
                              )}
                            </td>
                          </tr>
                        );
                      })}
                      {crudRecords.length === 0 && (
                        <tr>
                          <td colSpan={7} className="p-6 text-center text-slate-500">
                            No matching result records found.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                ) : (
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 uppercase font-bold text-[11px]">
                      <tr>
                        <th className="p-3">ID</th>
                        <th className="p-3">Primary Label</th>
                        <th className="p-3">Key Attributes</th>
                        <th className="p-3 text-right">CRUD Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {crudRecords.map((item) => {
                        const primary =
                          item.fullName ||
                          item.title ||
                          item.name ||
                          item.subject ||
                          item.invoiceNumber ||
                          item.documentNumber ||
                          item.applicationNumber ||
                          item.matricNumber ||
                          item.topic ||
                          item.id;
                        const secondary =
                          item.email ||
                          item.code ||
                          item.matricNumber ||
                          item.status ||
                          item.level ||
                          item.session ||
                          '';
                        return (
                          <tr key={item.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                            <td className="p-3 font-mono text-[11px] text-slate-500">{item.id}</td>
                            <td className="p-3 font-bold text-slate-900 dark:text-white">{primary}</td>
                            <td className="p-3 text-slate-600 dark:text-slate-300 max-w-md truncate">
                              {secondary}{' '}
                              {item.role
                                ? `X ${item.role}`
                                : item.creditUnits !== undefined
                                ? `X ${item.creditUnits} Units${item.level ? ` - ${item.level}` : ''}${item.semester ? ` - ${item.semester}` : ''}`
                                : item.amount !== undefined
                                ? `X ₦${Number(item.amount).toLocaleString('en-NG')}`
                                : item.totalScore !== undefined
                                ? `X ${item.totalScore} (${item.grade})`
                                : ''}
                            </td>
                            <td className="p-3 text-right whitespace-nowrap space-x-1">
                              {isExactSuperAdmin &&
                                (crudEntity === 'users' || crudEntity === 'students' || crudEntity === 'applications') &&
                                (() => {
                                  const targetUserId = crudEntity === 'users' ? item.id : item.userId;
                                  const isDisabled = item.isLocked || item.isActive === false;
                                  if (!targetUserId || targetUserId === user?.id || isDisabled) return null;
                                  return (
                                    <button
                                      onClick={() => void actAsUser(targetUserId).catch((err: any) => notify(err?.message || 'Unable to switch user.'))}
                                      className="px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 rounded text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                                      title="Act on behalf of this account"
                                    >
                                      <UserCheck className="w-3 h-3" /> Act As
                                    </button>
                                  );
                                })()}
                              <button
                                onClick={() => openGlobalCrudEdit(item)}
                                className="px-2.5 py-1 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Edit className="w-3 h-3" /> Edit
                              </button>
                              {renderDeleteButton(`crud-${crudEntity}-${item.id}`, () =>
                                handleGlobalCrudDelete(crudEntity, item.id)
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>

              {user?.role === 'SUPER_ADMIN' && (
                <div className="rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50/60 dark:bg-amber-950/20 p-4 space-y-3">
                  <div>
                    <h3 className="text-sm font-black text-slate-900 dark:text-white">Clear Results for One Student</h3>
                    <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                      Permanently removes that student's result records and resets cached CGPA and earned credits. The student account and course registrations are retained.
                    </p>
                  </div>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <select
                      value={clearResultsStudentId}
                      onChange={(event) => {
                        setClearResultsStudentId(event.target.value);
                        setConfirmClearStudentResults(false);
                      }}
                      className="min-w-0 flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                    >
                      <option value="">Select a student by matric number</option>
                      {students.map((student) => (
                        <option key={student.id} value={student.id}>
                          {student.matricNumber} - {student.id}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={!clearResultsStudentId || clearingStudentResults}
                      onClick={() => setConfirmClearStudentResults(true)}
                      className="px-4 py-2 rounded-lg bg-rose-700 hover:bg-rose-800 disabled:opacity-50 text-white text-xs font-bold"
                    >
                      Clear Student Results
                    </button>
                  </div>
                  {confirmClearStudentResults && (
                    <div className="rounded-lg border border-rose-300 dark:border-rose-800 bg-white dark:bg-slate-900 p-3 space-y-2">
                      <p className="text-xs font-semibold text-rose-800 dark:text-rose-300">
                        Confirm permanent deletion of all result records for {students.find((student) => student.id === clearResultsStudentId)?.matricNumber || 'the selected student'}? This cannot be undone from this screen.
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={clearingStudentResults}
                          onClick={handleClearStudentResults}
                          className="px-4 py-2 rounded-lg bg-rose-700 hover:bg-rose-800 disabled:opacity-50 text-white text-xs font-bold"
                        >
                          {clearingStudentResults ? 'Clearing...' : 'Yes, Clear All Results'}
                        </button>
                        <button
                          type="button"
                          disabled={clearingStudentResults}
                          onClick={() => setConfirmClearStudentResults(false)}
                          className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

            </div>
          )}

          {/* ==================== 8. USERS & RBAC ==================== */}
          {safeActiveSubTab === 'users' && (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 shadow-xs space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="text-lg font-black text-slate-900 dark:text-white">
                    User Account &amp; Role Management
                  </h2>
                  <p className="text-xs text-slate-500">
                    Provision institutional staff, update roles, lock/unlock accounts, or remove records.
                  </p>
                </div>

                <button
                  onClick={() => openUserModal()}
                  className="px-4 py-2 bg-emerald-800 hover:bg-emerald-900 text-white font-bold text-xs rounded-xl flex items-center gap-1.5 cursor-pointer shadow-xs"
                >
                  <Plus className="w-4 h-4" /> Provision New Account
                </button>
              </div>

              <WildcardFilterBar
                query={usersQuery}
                onQueryChange={setUsersQuery}
                placeholder="Wildcard filter users (e.g. *registrar*, *@edocasti*)..."
                totalCount={usersList.length}
                filteredCount={filteredUsers.length}
                facets={[
                  {
                    key: 'role',
                    label: 'Role',
                    value: usersRoleFilter,
                    onChange: setUsersRoleFilter,
                    options: ALL_OFFICIAL_ROLES.map((r) => ({ value: r, label: r })),
                  },
                ]}
              />

              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 uppercase font-bold text-[11px]">
                    <tr>
                      <th className="p-3">User</th>
                      <th className="p-3">Email</th>
                      <th className="p-3">Role</th>
                      <th className="p-3">Status</th>
                      <th className="p-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {filteredUsers.map((u) => (
                      <tr key={u.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                        <td className="p-3 font-semibold text-slate-900 dark:text-white">{u.fullName}</td>
                        <td className="p-3 font-mono text-slate-600 dark:text-slate-300">{u.email}</td>
                        <td className="p-3">
                          {isExactSuperAdmin ? (
                            <select
                              aria-label={`Change role for ${u.fullName}`}
                              value={u.role}
                              disabled={u.id === user?.id}
                              onChange={(e) => {
                                const nextRole = e.target.value as UserRole;
                                if (nextRole && nextRole !== u.role) {
                                  setRoleChangeTarget({ user: u, newRole: nextRole });
                                }
                              }}
                              className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-[11px] font-bold disabled:opacity-60"
                            >
                              {[
                                'SUPER_ADMIN',
                                'INSTITUTION_ADMIN',
                                'RECTOR',
                                'REGISTRAR',
                                'DEAN',
                                'BURSAR',
                                'ADMISSIONS_OFFICER',
                                'EXAM_OFFICER',
                                'HOD',
                                'LECTURER',
                                'STUDENT',
                                'APPLICANT',
                              ].map((r) => (
                                <option key={r} value={r}>
                                  {r}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <span className="px-2 py-0.5 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded text-[11px] font-bold">
                              {u.role}
                            </span>
                          )}
                        </td>
                        <td className="p-3">
                          {u.isLocked ? (
                            <span className="text-red-700 font-bold flex items-center gap-1">
                              <Lock className="w-3.5 h-3.5" /> Locked
                            </span>
                          ) : (
                            <span className="text-emerald-700 font-bold flex items-center gap-1">
                              <CheckCircle className="w-3.5 h-3.5" /> Active
                            </span>
                          )}
                        </td>
                        <td className="p-3 text-right whitespace-nowrap space-x-1">
                          {isExactSuperAdmin && u.id !== user?.id && !u.isLocked && u.isActive !== false && (
                            <button
                              onClick={() => void actAsUser(u.id).catch((err: any) => notify(err?.message || 'Unable to switch user.'))}
                              className="px-2.5 py-1 text-[11px] font-bold bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 rounded inline-flex items-center gap-1 cursor-pointer"
                              title="Act on behalf of this user"
                            >
                              <UserCheck className="w-3 h-3" /> Act As
                            </button>
                          )}
                          <button
                            onClick={() => openUserModal(u)}
                            className="p-1.5 text-amber-600 hover:bg-amber-50 rounded-lg cursor-pointer"
                            title="Edit User"
                          >
                            <Edit className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={async () => {
                              await api.toggleUserStatus(u.id, { isLocked: !u.isLocked });
                              loadData();
                            }}
                            className="px-2.5 py-1 text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 rounded cursor-pointer"
                          >
                            {u.isLocked ? (
                              <span className="inline-flex items-center gap-1">
                                <Unlock className="w-3 h-3" /> Unlock
                              </span>
                            ) : (
                              'Lock'
                            )}
                          </button>
                          {isSuperAdmin &&
                            u.id !== user?.id &&
                            renderDeleteButton(`usr-${u.id}`, async () => {
                              await api.deleteUser(u.id);
                              setConfirmDeleteKey(null);
                              notify('User deleted.');
                              loadData();
                            })}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ==================== 9. BRANDING, STAMP, SIGNATURES & ACADEMIC RULES ==================== */}
          {safeActiveSubTab === 'settings' && (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 sm:p-8 shadow-xs">
              <div>
                <h2 className="text-lg font-black text-slate-900 dark:text-white">
                  Institutional Branding, Official Stamp, Signatures &amp; Rules
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Super Admin controls for institution logo, official college stamp, Registrar/Rector/Bursar signatures, document fees, and grading weights.
                </p>
              </div>

              <form onSubmit={handleSaveSettings} className="space-y-6 mt-6 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-slate-700 dark:text-slate-300 font-semibold mb-1">
                      Institution Full Name
                    </label>
                    <input
                      type="text"
                      value={settingsForm.institutionName}
                      onChange={(e) => setSettingsForm({ ...settingsForm, institutionName: e.target.value })}
                      className="w-full p-2.5 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-700 dark:text-slate-300 font-semibold mb-1">
                      Acronym / Short Name
                    </label>
                    <input
                      type="text"
                      value={settingsForm.shortName}
                      onChange={(e) => setSettingsForm({ ...settingsForm, shortName: e.target.value })}
                      className="w-full p-2.5 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-700 dark:text-slate-300 font-semibold mb-1">
                      Current Academic Session
                    </label>
                    <input
                      type="text"
                      value={settingsForm.currentSession}
                      onChange={(e) => setSettingsForm({ ...settingsForm, currentSession: e.target.value })}
                      className="w-full p-2.5 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-700 dark:text-slate-300 font-semibold mb-1">
                      Current Academic Period
                    </label>
                    <select
                      value={settingsForm.currentSemester}
                      onChange={(e) => setSettingsForm({ ...settingsForm, currentSemester: e.target.value })}
                      className="w-full p-2.5 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800 text-xs"
                    >
                      <option value="First Semester">First Semester</option>
                      <option value="Second Semester">Second Semester</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-700 dark:text-slate-300 font-semibold mb-1">
                      CA Maximum Mark
                    </label>
                    <input
                      type="number"
                      value={settingsForm.caMaxMarks}
                      onChange={(e) => setSettingsForm({ ...settingsForm, caMaxMarks: Number(e.target.value) })}
                      className="w-full p-2.5 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-700 dark:text-slate-300 font-semibold mb-1">
                      Exam Maximum Mark
                    </label>
                    <input
                      type="number"
                      value={settingsForm.examMaxMarks}
                      onChange={(e) => setSettingsForm({ ...settingsForm, examMaxMarks: Number(e.target.value) })}
                      className="w-full p-2.5 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800 text-xs"
                    />
                  </div>

                  <div className="sm:col-span-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/40 p-3 text-xs text-slate-600 dark:text-slate-300">
                    <strong>Document Processing Fees:</strong> Official Transcript, Statement of Result and Final Graduation Certificate fees are managed exclusively by the{' '}
                    <strong>Bursary Fee Catalog</strong> (<span className="font-mono">TRANSCRIPT_PROCESSING_FEE</span> and{' '}
                    <span className="font-mono">FINAL_GRADUATION_CERTIFICATE_FEE</span>, <span className="font-mono">STATEMENT_OF_RESULT_FEE</span>).
                  </div>
                </div>

                {/* Editable Images: Logo, College Stamp, Signatures */}
                <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-4">
                  <h3 className="text-sm font-black text-slate-900 dark:text-white">
                    Editable Institutional Logo, Official College Stamp &amp; Signatures
                  </h3>

                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {(
                      [
                        ['logoUrl', 'Institution Official Logo'],
                        ['schoolStampUrl', 'Official College Stamp'],
                        ['registrarSignatureUrl', 'Registrar Signature'],
                        ['rectorSignatureUrl', 'Rector Signature'],
                        ['bursarSignatureUrl', 'Bursar Signature'],
                      ] as const
                    ).map(([field, label]) => (
                      <div
                        key={field}
                        className="p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50 space-y-2.5"
                      >
                        <div className="font-bold text-slate-800 dark:text-slate-100">{label}</div>
                        <div className="h-20 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-700 flex items-center justify-center p-2">
                          {settingsForm[field] ? (
                            <img src={settingsForm[field]} alt={label} className="max-h-16 object-contain" />
                          ) : (
                            <span className="text-[11px] text-slate-400">Using default vector seal</span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <label className="px-2.5 py-1.5 bg-emerald-800 hover:bg-emerald-900 text-white rounded-lg font-bold text-[11px] flex items-center gap-1 cursor-pointer">
                            <Upload className="w-3 h-3" /> Upload PNG/JPG
                            <input
                              type="file"
                              accept="image/*"
                              onChange={(e) => handleImageSettingUpload(field, e.target.files?.[0])}
                              className="hidden"
                            />
                          </label>
                          {settingsForm[field] && (
                            <button
                              type="button"
                              onClick={() => setSettingsForm((prev) => ({ ...prev, [field]: '' }))}
                              className="px-2.5 py-1.5 bg-red-50 text-red-700 border border-red-200 rounded-lg font-bold text-[11px] cursor-pointer"
                            >
                              Reset
                            </button>
                          )}
                        </div>
                        <input
                          type="text"
                          value={settingsForm[field]}
                          onChange={(e) => setSettingsForm({ ...settingsForm, [field]: e.target.value })}
                          placeholder="Or paste image URL..."
                          className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 text-[11px]"
                        />
                      </div>
                    ))}
                  </div>
                </div>

                <div className="space-y-2.5 pt-3 border-t border-slate-200 dark:border-slate-800">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settingsForm.admissionsOpen}
                      onChange={(e) => setSettingsForm({ ...settingsForm, admissionsOpen: e.target.checked })}
                      className="w-4 h-4 text-emerald-600 rounded"
                    />
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      Allow Online Admission Applications (Admissions Open)
                    </span>
                  </label>

                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settingsForm.courseRegistrationOpen}
                      onChange={(e) =>
                        setSettingsForm({ ...settingsForm, courseRegistrationOpen: e.target.checked })
                      }
                      className="w-4 h-4 text-emerald-600 rounded"
                    />
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      Allow Online Student Course Registration
                    </span>
                  </label>
                </div>

                <div className="pt-2">
                  <button
                    type="submit"
                    disabled={loading}
                    className="px-6 py-2.5 bg-emerald-800 hover:bg-emerald-900 text-white font-bold rounded-xl cursor-pointer shadow-sm text-xs"
                  >
                    Save All Branding &amp; Rules
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* ==================== 10. CMS ==================== */}
          {safeActiveSubTab === 'cms' && <ContentManagementModule />}
          {safeActiveSubTab === 'document_studio' && isExactSuperAdmin && <DocumentStudio />}

          {/* ==================== 11. AUDIT TRAIL ==================== */}
          {safeActiveSubTab === 'audit' && (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 shadow-xs space-y-4">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div>
                  <h2 className="text-lg font-black text-slate-900 dark:text-white">
                    Security &amp; Operational Audit Trail
                  </h2>
                  <p className="text-xs text-slate-500">
                    Tamper-resistant audit log capturing logins, grade submissions, document generation, and settings edits.
                  </p>
                </div>
                <span className="px-3 py-1 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-mono font-bold rounded-lg">
                  {filteredAuditLogs.length} Events
                </span>
              </div>

              <WildcardFilterBar
                query={auditQuery}
                onQueryChange={setAuditQuery}
                placeholder="Wildcard filter audit events (e.g. *TRANSCRIPT*, *registrar*, RESULT_*)..."
                totalCount={auditLogs.length}
                filteredCount={filteredAuditLogs.length}
              />

              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 uppercase font-bold text-[11px]">
                    <tr>
                      <th className="p-3">Timestamp</th>
                      <th className="p-3">Actor / Email</th>
                      <th className="p-3">Action</th>
                      <th className="p-3">Resource</th>
                      <th className="p-3">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800 font-mono text-[11px]">
                    {filteredAuditLogs.map((log) => (
                      <tr key={log.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                        <td className="p-3 text-slate-500 whitespace-nowrap">
                          {new Date(log.timestamp).toLocaleString('en-GB')}
                        </td>
                        <td className="p-3 font-semibold text-slate-800 dark:text-slate-200">
                          {log.userEmail || 'SYSTEM'}
                        </td>
                        <td className="p-3">
                          <span className="px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 font-bold border border-emerald-200 dark:border-emerald-800">
                            {log.action}
                          </span>
                        </td>
                        <td className="p-3 text-slate-600 dark:text-slate-300">{log.resource}</td>
                        <td className="p-3 text-slate-500 max-w-xs truncate" title={JSON.stringify(log.details)}>
                          {JSON.stringify(log.details)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Exam Officer: Student Course Registration Review */}
      {reviewRegistration && (() => {
        const reviewStudent = students.find((student) => student.id === reviewRegistration.studentId);
        return (
          <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/70 p-4" role="dialog" aria-modal="true" aria-labelledby="registration-review-title">
            <div className="w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-700 dark:bg-slate-900">
              <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4 dark:border-slate-700">
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">HOD - Gate 1</p>
                  <h2 id="registration-review-title" className="mt-1 text-lg font-black text-slate-900 dark:text-white">Registered Course Review</h2>
                  <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{reviewStudent?.fullName || reviewRegistration.studentId}</p>
                  <p className="text-xs text-slate-500">{reviewStudent?.matricNumber || 'Matric number unavailable'} - {reviewRegistration.level} - {reviewRegistration.session} - {reviewRegistration.semester}</p>
                </div>
                <button type="button" onClick={() => setReviewRegistration(null)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-700 hover:bg-slate-100 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800" aria-label="Close course review">X</button>
              </div>

              <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700">
                <table className="w-full min-w-[620px] text-left text-sm">
                  <thead className="bg-slate-100 text-[11px] uppercase text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    <tr>
                      <th className="p-3">#</th><th className="p-3">Course code</th><th className="p-3">Course title</th><th className="p-3">Level</th><th className="p-3">Semester</th><th className="p-3 text-center">Units</th><th className="p-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                    {reviewRegistration.courseIds.map((courseId, index) => {
                      const course = courses.find((item) => item.id === courseId);
                      return (
                        <tr key={courseId}>
                          <td className="p-3 text-slate-500">{index + 1}</td>
                          <td className="p-3 font-mono font-bold text-emerald-800 dark:text-emerald-300">{course?.code || courseId}</td>
                          <td className="p-3 font-semibold text-slate-900 dark:text-white">{course?.title || 'Course details unavailable'}</td>
                          <td className="p-3 text-slate-600 dark:text-slate-300">{course?.level || reviewRegistration.level}</td>
                          <td className="p-3 text-slate-600 dark:text-slate-300">{course?.semester || reviewRegistration.semester}</td>
                          <td className="p-3 text-center font-bold tabular-nums">{course?.creditUnits ?? '-'}</td>
                          <td className="p-3 text-right whitespace-nowrap">
                            {reviewRegistration.status === 'SUBMITTED' && editingRegistrationCourseId === courseId ? (
                              <div className="flex min-w-[230px] items-center justify-end gap-2">
                                <select
                                  value={replacementRegistrationCourseId}
                                  onChange={(event) => setReplacementRegistrationCourseId(event.target.value)}
                                  disabled={registrationCourseBusy}
                                  className="max-w-[180px] rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-800 dark:border-slate-600 dark:bg-slate-800 dark:text-white"
                                  aria-label={`Replace ${course?.code || courseId} with another course`}
                                >
                                  <option value="">Choose replacement</option>
                                  {courses
                                    .filter((item) =>
                                      item.id !== courseId &&
                                      !reviewRegistration.courseIds.includes(item.id) &&
                                      normalizeCourseLevel(item.level) === normalizeCourseLevel(reviewRegistration.level)
                                    )
                                    .sort((a, b) => {
                                      const aSameSemester = normalizeCourseSemester(a.semester) === normalizeCourseSemester(reviewRegistration.semester);
                                      const bSameSemester = normalizeCourseSemester(b.semester) === normalizeCourseSemester(reviewRegistration.semester);
                                      return Number(bSameSemester) - Number(aSameSemester) || a.code.localeCompare(b.code);
                                    })
                                    .map((item) => (
                                      <option key={item.id} value={item.id}>
                                        {item.code} - {item.title} ({item.semester || 'Semester not set'})
                                      </option>
                                    ))}
                                </select>
                                <button type="button" onClick={handleSaveRegistrationCourse} disabled={registrationCourseBusy || !replacementRegistrationCourseId} className="rounded bg-emerald-700 px-2 py-1.5 text-[11px] font-bold text-white disabled:opacity-50">Save</button>
                                <button type="button" onClick={() => { setEditingRegistrationCourseId(null); setReplacementRegistrationCourseId(''); }} disabled={registrationCourseBusy} className="rounded border border-slate-300 px-2 py-1.5 text-[11px] font-bold text-slate-600 dark:border-slate-600 dark:text-slate-200">Cancel</button>
                              </div>
                            ) : reviewRegistration.status === 'SUBMITTED' ? (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => { setEditingRegistrationCourseId(courseId); setReplacementRegistrationCourseId(''); }}
                                  disabled={registrationCourseBusy}
                                  className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-[11px] font-bold text-blue-700 hover:bg-blue-100 disabled:opacity-50 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-300"
                                ><Edit className="h-3 w-3" /> Edit</button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteRegistrationCourse(courseId)}
                                  disabled={registrationCourseBusy}
                                  className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] font-bold text-red-700 hover:bg-red-100 disabled:opacity-50 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300"
                                ><Trash2 className="h-3 w-3" /> Delete</button>
                              </div>
                            ) : <span className="text-[11px] text-slate-400">Locked</span>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot className="bg-slate-50 dark:bg-slate-800">
                    <tr><td colSpan={6} className="p-3 text-right font-bold text-slate-700 dark:text-slate-200">Total registered credits</td><td className="p-3 text-center font-black text-emerald-800 dark:text-emerald-300">{reviewRegistration.totalCredits}</td></tr>
                  </tfoot>
                </table>
              </div>

              {reviewRegistration.status === 'SUBMITTED' && courses.filter((item) =>
                !reviewRegistration.courseIds.includes(item.id) &&
                normalizeCourseLevel(item.level) === normalizeCourseLevel(reviewRegistration.level)
              ).length === 0 && (
                <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                  No other courses are currently available for {reviewRegistration.level}. Add another course under Registrar: Depts, Programmes &amp; Courses, then refresh this review to make it available as a replacement.
                </p>
              )}

              {reviewRegistration.status === 'REJECTED' && reviewRegistration.rejectionComment && (
                <div className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-900">
                  <strong>Rejection Reason:</strong> {reviewRegistration.rejectionComment}
                  {reviewRegistration.rejectedBy ? ` (by ${reviewRegistration.rejectedBy})` : ''}
                </div>
              )}

              <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-bold text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">{reviewRegistration.status}</span>
                <div className="flex items-center gap-2">
                  {reviewRegistration.status === 'SUBMITTED' && (
                    <button
                      type="button"
                      onClick={() => handleOpenRejectRegistration(reviewRegistration)}
                      className="rounded-lg bg-red-700 hover:bg-red-800 px-4 py-2 text-xs font-bold text-white"
                    >
                      Reject Registration
                    </button>
                  )}
                  <button type="button" onClick={() => setReviewRegistration(null)} className="rounded-lg bg-slate-800 px-4 py-2 text-xs font-bold text-white hover:bg-slate-700 dark:bg-slate-700">Close review</button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Course Registration Rejection Confirmation Modal (Mandatory Comment) */}
      {rejectRegModal && (() => {
        const regStudent = students.find((s) => s.id === rejectRegModal.studentId);
        return (
          <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/70 p-4" role="dialog" aria-modal="true">
            <form
              onSubmit={handleConfirmRejectRegistration}
              className="w-full max-w-md rounded-2xl border border-red-200 dark:border-red-900 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-2xl"
            >
              <div className="flex items-start justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
                <div>
                  <h3 className="text-base font-black text-slate-900 dark:text-white flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-red-600" /> Reject Course Registration
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {regStudent?.fullName || rejectRegModal.studentId} ({regStudent?.matricNumber || ''}) - {rejectRegModal.semester}
                  </p>
                </div>
                <button type="button" onClick={() => setRejectRegModal(null)} disabled={rejectRegBusy} className="text-slate-400 cursor-pointer">X</button>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-300">
                Enter the reason for rejecting this course registration. The student will see this comment and be able to edit and resubmit their courses.
              </p>
              <div>
                <label className="block text-xs font-bold mb-1">Rejection Comment *</label>
                <textarea
                  required
                  rows={3}
                  value={rejectRegComment}
                  onChange={(e) => setRejectRegComment(e.target.value)}
                  placeholder="e.g. Maximum 24 credit units exceeded or missing core prerequisite course."
                  className="w-full p-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setRejectRegModal(null)}
                  disabled={rejectRegBusy}
                  className="px-4 py-2 rounded-lg border text-xs font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={rejectRegBusy || rejectRegComment.trim().length < 3}
                  className="px-4 py-2 rounded-lg bg-red-700 hover:bg-red-800 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                >
                  {rejectRegBusy ? 'Rejecting...' : 'Confirm Reject Registration'}
                </button>
              </div>
            </form>
          </div>
        );
      })()}

      {/* Result Review & Moderation Modal (Gate 1 & Gate 2) */}
      {reviewResultModal && (() => {
        const crs = courses.find((c) => c.id === reviewResultModal.courseId);
        const modCaNum = Number(resultModCa);
        const modExamNum = Number(resultModExam);
        const modTotal = (Number.isFinite(modCaNum) ? modCaNum : 0) + (Number.isFinite(modExamNum) ? modExamNum : 0);
        const marksChanged =
          Number.isFinite(modCaNum) &&
          Number.isFinite(modExamNum) &&
          (modCaNum !== Number(reviewResultModal.caScore) || modExamNum !== Number(reviewResultModal.examScore));
        const isHodGate = user?.role === 'HOD' || (isSuperAdmin && reviewResultModal.status === 'SUBMITTED');
        const isExamOfficerGate = user?.role === 'EXAM_OFFICER' || (isSuperAdmin && reviewResultModal.status !== 'SUBMITTED');

        return (
          <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/70 p-4 overflow-y-auto" role="dialog" aria-modal="true">
            <div className="w-full max-w-2xl max-h-[92vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5 shadow-2xl text-xs">
              <div className="flex items-start justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">
                    {reviewResultModal.status === 'SUBMITTED' ? 'Gate 1 - HOD Departmental Review' : 'Gate 2 - Exam Officer Moderation'}
                  </span>
                  <h3 className="text-lg font-black text-slate-900 dark:text-white">
                    Result Review: {reviewResultModal.courseCode || crs?.code || reviewResultModal.courseId} - {reviewResultModal.courseTitle || crs?.title || 'Academic Course'}
                  </h3>
                  <p className="text-slate-500 mt-0.5">
                    {reviewResultModal.studentName} ({reviewResultModal.matricNumber}) - {reviewResultModal.session} - {reviewResultModal.courseSemester || crs?.semester || reviewResultModal.semester}
                  </p>
                </div>
                <button type="button" onClick={() => setReviewResultModal(null)} disabled={resultModBusy} className="text-slate-400 cursor-pointer">X</button>
              </div>

              {/* Score & Validation Summary */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 tabular-nums">
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                  <div className="text-[10px] text-slate-500 uppercase">CA Score</div>
                  <div className="text-base font-black">{reviewResultModal.caScore} / {settingsForm.caMaxMarks || 40}</div>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                  <div className="text-[10px] text-slate-500 uppercase">Exam Score</div>
                  <div className="text-base font-black">{reviewResultModal.examScore} / {settingsForm.examMaxMarks || 60}</div>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                  <div className="text-[10px] text-slate-500 uppercase">Total</div>
                  <div className="text-base font-black">{reviewResultModal.totalScore} / 100</div>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                  <div className="text-[10px] text-slate-500 uppercase">Grade / GP</div>
                  <div className="text-base font-black text-emerald-700">{reviewResultModal.grade} ({Number(reviewResultModal.gradePoint).toFixed(2)})</div>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                  <div className="text-[10px] text-slate-500 uppercase">Standing</div>
                  <div className={`text-sm font-black ${Number(reviewResultModal.totalScore) >= 40 ? 'text-emerald-700' : 'text-red-700'}`}>
                    {Number(reviewResultModal.totalScore) >= 40 ? 'PASS' : 'FAIL'} - {reviewResultModal.creditUnits || crs?.creditUnits || 0}U
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-1 bg-slate-50/50 dark:bg-slate-800/30">
                <div><strong>Status:</strong> {reviewResultModal.status}</div>
                <div><strong>Submitted by:</strong> {reviewResultModal.submittedBy || 'Lecturer'}{reviewResultModal.submittedAt ? ` (${new Date(reviewResultModal.submittedAt).toLocaleString('en-GB')})` : ''}</div>
                {reviewResultModal.hodApprovedBy && (
                  <div><strong>HOD Approved by:</strong> {reviewResultModal.hodApprovedBy}{reviewResultModal.hodApprovedAt ? ` (${new Date(reviewResultModal.hodApprovedAt).toLocaleString('en-GB')})` : ''}</div>
                )}
              </div>

              {/* Exam Officer Score Moderation Inputs (when Gate 2 & not published) */}
              {isExamOfficerGate && (reviewResultModal.status === 'HOD_APPROVED' || reviewResultModal.status === 'RETURNED_FOR_CORRECTION') && (
                <div className="rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50/50 dark:bg-amber-950/20 p-4 space-y-3">
                  <div className="font-bold text-slate-900 dark:text-white">
                    Exam Officer Score Adjustment (Optional - Audited)
                  </div>
                  <div className="grid grid-cols-3 gap-3">
                    <div>
                      <label className="block font-semibold mb-1">CA (0-{settingsForm.caMaxMarks || 40})</label>
                      <input
                        type="number"
                        min={0}
                        max={settingsForm.caMaxMarks || 40}
                        value={resultModCa}
                        onChange={(e) => setResultModCa(e.target.value)}
                        className="w-full p-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-bold"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">Exam (0-{settingsForm.examMaxMarks || 60})</label>
                      <input
                        type="number"
                        min={0}
                        max={settingsForm.examMaxMarks || 60}
                        value={resultModExam}
                        onChange={(e) => setResultModExam(e.target.value)}
                        className="w-full p-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-bold"
                      />
                    </div>
                    <div className="flex flex-col justify-end p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700">
                      <span className="text-[10px] text-slate-500">Moderated Total</span>
                      <span className="font-black text-sm">{modTotal} / 100</span>
                    </div>
                  </div>
                </div>
              )}

              {/* Moderation / Audit History */}
              {Array.isArray(reviewResultModal.moderationHistory) && reviewResultModal.moderationHistory.length > 0 && (
                <div className="space-y-1.5">
                  <div className="font-bold text-slate-700 dark:text-slate-300">Moderation &amp; Review History</div>
                  <div className="max-h-36 overflow-y-auto space-y-1.5">
                    {reviewResultModal.moderationHistory.map((h, idx) => (
                      <div key={idx} className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex justify-between gap-2">
                        <div>
                          <span className="font-bold">{h.action}</span> ({h.fromStatus} - {h.toStatus}) by {h.actorEmail || h.actorRole || 'Staff'}
                          {h.comment && <div className="text-slate-600 dark:text-slate-300 mt-0.5">{h.comment}</div>}
                        </div>
                        <span className="text-[10px] text-slate-500 whitespace-nowrap">
                          {new Date(h.timestamp).toLocaleString('en-GB')}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Review Comment Box (required for Reject, Return, or Score Moderation) */}
              {reviewResultModal.status !== 'PUBLISHED' && (
                <div>
                  <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">
                    Review / Moderation Comment (Required for Reject, Return, or Score Change)
                  </label>
                  <textarea
                    rows={3}
                    value={resultActionComment}
                    onChange={(e) => setResultActionComment(e.target.value)}
                    placeholder="Enter specific academic review comment, correction instruction, or moderation reason..."
                    className="w-full p-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                  />
                </div>
              )}

              <div className="flex flex-wrap justify-between items-center gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  disabled={resultModBusy}
                  onClick={() => setReviewResultModal(null)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <div className="flex flex-wrap gap-2">
                  {/* Gate 1 HOD Actions */}
                  {isHodGate && reviewResultModal.status === 'SUBMITTED' && (
                    <>
                      <button
                        type="button"
                        disabled={resultModBusy || resultActionComment.trim().length < 3}
                        onClick={() => void handleResultModalAction('REJECT')}
                        className="px-3.5 py-2 rounded-lg bg-red-700 hover:bg-red-800 text-white font-bold disabled:opacity-40 cursor-pointer"
                      >
                        Reject Result
                      </button>
                      <button
                        type="button"
                        disabled={resultModBusy}
                        onClick={() => void handleResultModalAction('HOD_APPROVE')}
                        className="px-3.5 py-2 rounded-lg bg-emerald-800 hover:bg-emerald-900 text-white font-bold disabled:opacity-40 cursor-pointer"
                      >
                        Approve for Exam Moderation
                      </button>
                    </>
                  )}

                  {/* Gate 2 Exam Officer Actions */}
                  {isExamOfficerGate && reviewResultModal.status === 'HOD_APPROVED' && (
                    <>
                      <button
                        type="button"
                        disabled={resultModBusy || resultActionComment.trim().length < 3}
                        onClick={() => void handleResultModalAction('RETURN')}
                        className="px-3 py-2 rounded-lg bg-orange-600 hover:bg-orange-700 text-white font-bold disabled:opacity-40 cursor-pointer"
                      >
                        Return for Correction
                      </button>
                      <button
                        type="button"
                        disabled={resultModBusy || resultActionComment.trim().length < 3}
                        onClick={() => void handleResultModalAction('REJECT')}
                        className="px-3 py-2 rounded-lg bg-red-700 hover:bg-red-800 text-white font-bold disabled:opacity-40 cursor-pointer"
                      >
                        Reject Result
                      </button>
                      {marksChanged ? (
                        <>
                          <button
                            type="button"
                            disabled={resultModBusy || resultActionComment.trim().length < 3}
                            onClick={() => void handleResultModalAction('MODERATE_ONLY')}
                            className="px-3 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold disabled:opacity-40 cursor-pointer"
                          >
                            Save Moderated Scores
                          </button>
                          <button
                            type="button"
                            disabled={resultModBusy || resultActionComment.trim().length < 3}
                            onClick={() => void handleResultModalAction('MODERATE_AND_PUBLISH')}
                            className="px-3.5 py-2 rounded-lg bg-emerald-800 hover:bg-emerald-900 text-white font-bold disabled:opacity-40 cursor-pointer"
                          >
                            Moderate &amp; Publish
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={resultModBusy}
                          onClick={() => void handleResultModalAction('PUBLISH')}
                          className="px-3.5 py-2 rounded-lg bg-emerald-800 hover:bg-emerald-900 text-white font-bold disabled:opacity-40 cursor-pointer"
                        >
                          Approve &amp; Publish
                        </button>
                      )}
                    </>
                  )}
                  {/* Super Admin Direct Override Trigger (including PUBLISHED results) */}
                  {isExactSuperAdmin && (
                    <button
                      type="button"
                      disabled={resultModBusy}
                      onClick={() => openSuperAdminOverrideModal(reviewResultModal)}
                      className="px-3.5 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold disabled:opacity-40 cursor-pointer"
                    >
                      Super Admin Override Scores
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Super Admin Result Score Override Modal (including PUBLISHED results) */}
      {overrideResultTarget && (() => {
        const crs = courses.find((c) => c.id === overrideResultTarget.courseId);
        const caMax = Number(settingsForm.caMaxMarks || 40);
        const examMax = Number(settingsForm.examMaxMarks || 60);
        const isPublished =
          String(overrideResultTarget.status || '').trim().toUpperCase() === 'PUBLISHED';

        const parsedCa = parseStrictScoreInput(overrideCaScore);
        const parsedExam = parseStrictScoreInput(overrideExamScore);
        const caValid = Number.isFinite(parsedCa) && parsedCa >= 0 && parsedCa <= caMax;
        const examValid = Number.isFinite(parsedExam) && parsedExam >= 0 && parsedExam <= examMax;
        const validNumbers = caValid && examValid;

        const nextTotal = validNumbers
          ? Math.round(Math.max(0, Math.min(100, parsedCa + parsedExam)) * 100) / 100
          : null;
        const preview = nextTotal !== null ? previewResultGrade(nextTotal) : null;

        const currentTotalNum = Number(overrideResultTarget.totalScore ?? 0);
        const currentGradeInfo = overrideResultTarget.grade
          ? {
              grade: overrideResultTarget.grade,
              gradePoint: Number(
                overrideResultTarget.gradePoint ?? previewResultGrade(currentTotalNum).gradePoint
              ),
            }
          : previewResultGrade(currentTotalNum);

        const trimmedReason = overrideReason.trim();
        const reasonValid = trimmedReason.length >= 5;
        const publishedConfirmValid = !isPublished || overrideConfirmPublished;
        const canSubmitOverride =
          !overrideBusy && caValid && examValid && reasonValid && publishedConfirmValid;

        const unmetRequirements: string[] = [];
        if (!caValid) unmetRequirements.push(`Enter a valid CA score between 0 and ${caMax}.`);
        if (!examValid) unmetRequirements.push(`Enter a valid Exam score between 0 and ${examMax}.`);
        if (!reasonValid) {
          unmetRequirements.push(
            `Enter at least 5 characters for the override justification (${trimmedReason.length}/5).`
          );
        }
        if (isPublished && !overrideConfirmPublished) {
          unmetRequirements.push('Confirm modification of this PUBLISHED result record.');
        }

        return (
          <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/75 p-4" role="dialog" aria-modal="true" aria-labelledby="superadmin-override-title">
            <form
              noValidate
              onSubmit={handleSubmitSuperAdminOverride}
              className="w-full max-w-lg max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden rounded-2xl border border-amber-300 dark:border-amber-800 bg-white dark:bg-slate-900 shadow-2xl text-xs"
            >
              <div className="shrink-0 flex items-start justify-between gap-3 px-6 py-4 border-b border-slate-200 dark:border-slate-800 bg-amber-50/70 dark:bg-amber-950/30">
                <div>
                  <span className="text-[10px] font-black uppercase tracking-wider text-amber-800 dark:text-amber-300">
                    Super Admin Audited Score Override
                  </span>
                  <h3 id="superadmin-override-title" className="text-base font-black text-slate-900 dark:text-white mt-0.5">
                    {overrideResultTarget.courseCode || crs?.code || overrideResultTarget.courseId} - {overrideResultTarget.courseTitle || crs?.title || 'Course'}
                  </h3>
                  <p className="text-slate-600 dark:text-slate-300 mt-0.5">
                    {overrideResultTarget.studentName} ({overrideResultTarget.matricNumber}) - {overrideResultTarget.session} - {overrideResultTarget.courseSemester || crs?.semester || overrideResultTarget.semester}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={overrideBusy}
                  onClick={() => {
                    setOverrideResultTarget(null);
                    setOverrideError(null);
                  }}
                  className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 font-bold cursor-pointer disabled:opacity-50"
                  aria-label="Close score override modal"
                >
                  X
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-6 space-y-4">
                {isPublished && (
                  <div className="p-3.5 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-950 dark:text-amber-100 space-y-2">
                    <div className="font-bold flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
                      Published Academic Result Warning
                    </div>
                    <p className="leading-relaxed">
                      This record is already <strong>PUBLISHED</strong>. Saving an override immediately updates the student&apos;s statement of results, CGPA, and graduation standing while preserving publication metadata and logging <span className="font-mono">SUPER_ADMIN_RESULT_OVERRIDE</span>.
                    </p>
                    <label className="flex items-start gap-2 pt-1 font-semibold cursor-pointer">
                      <input
                        type="checkbox"
                        disabled={overrideBusy}
                        checked={overrideConfirmPublished}
                        onChange={(e) => {
                          setOverrideConfirmPublished(e.target.checked);
                          if (overrideError) setOverrideError(null);
                        }}
                        className="mt-0.5 h-4 w-4 rounded border-amber-400 text-amber-700"
                      />
                      <span>I confirm I am intentionally modifying a published result record.</span>
                    </label>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">
                      CA Score (0-{caMax}) *
                    </label>
                    <input
                      type="number"
                      required
                      disabled={overrideBusy}
                      min={0}
                      max={caMax}
                      step="any"
                      value={overrideCaScore}
                      onChange={(e) => {
                        setOverrideCaScore(e.target.value);
                        if (overrideError) setOverrideError(null);
                      }}
                      className={`w-full p-2.5 rounded-lg border bg-white dark:bg-slate-800 font-mono font-bold text-sm ${
                        caValid
                          ? 'border-slate-300 dark:border-slate-700'
                          : 'border-red-400 dark:border-red-700'
                      }`}
                    />
                    {!caValid && (
                      <p className="text-[11px] text-red-600 dark:text-red-400 mt-1">
                        Enter a valid score between 0 and {caMax}.
                      </p>
                    )}
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">
                      Exam Score (0-{examMax}) *
                    </label>
                    <input
                      type="number"
                      required
                      disabled={overrideBusy}
                      min={0}
                      max={examMax}
                      step="any"
                      value={overrideExamScore}
                      onChange={(e) => {
                        setOverrideExamScore(e.target.value);
                        if (overrideError) setOverrideError(null);
                      }}
                      className={`w-full p-2.5 rounded-lg border bg-white dark:bg-slate-800 font-mono font-bold text-sm ${
                        examValid
                          ? 'border-slate-300 dark:border-slate-700'
                          : 'border-red-400 dark:border-red-700'
                      }`}
                    />
                    {!examValid && (
                      <p className="text-[11px] text-red-600 dark:text-red-400 mt-1">
                        Enter a valid score between 0 and {examMax}.
                      </p>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 tabular-nums">
                  <div>
                    <div className="text-[10px] font-bold uppercase text-slate-500">Current Score</div>
                    <div className="font-black text-sm text-slate-700 dark:text-slate-200 mt-0.5">
                      {currentTotalNum} / 100 - {currentGradeInfo.grade} ({currentGradeInfo.gradePoint.toFixed(2)})
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-400">New Computed Score</div>
                    <div className="font-black text-sm text-emerald-900 dark:text-emerald-300 mt-0.5">
                      {preview && nextTotal !== null
                        ? `${nextTotal} / 100 - ${preview.grade} (${preview.gradePoint.toFixed(2)}) - ${nextTotal >= 40 ? 'PASS' : 'FAIL'}`
                        : 'Enter valid CA & Exam scores'}
                    </div>
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block font-bold text-slate-700 dark:text-slate-200">
                      Override Justification / Audit Reason * (min 5 characters)
                    </label>
                    <span
                      className={`text-[11px] font-mono font-bold ${
                        reasonValid ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {trimmedReason.length}/5 min
                    </span>
                  </div>
                  <textarea
                    required
                    disabled={overrideBusy}
                    minLength={5}
                    rows={3}
                    value={overrideReason}
                    onChange={(e) => {
                      setOverrideReason(e.target.value);
                      if (overrideError) setOverrideError(null);
                    }}
                    placeholder="e.g. Senate-approved remarking correction per academic board memo..."
                    className={`w-full p-2.5 rounded-xl border bg-white dark:bg-slate-800 text-xs ${
                      trimmedReason.length === 0 || reasonValid
                        ? 'border-slate-300 dark:border-slate-700'
                        : 'border-amber-400 dark:border-amber-700'
                    }`}
                  />
                </div>

                {unmetRequirements.length > 0 && !overrideBusy && (
                  <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 text-slate-700 dark:text-slate-300 space-y-1">
                    <div className="font-bold text-[11px] uppercase tracking-wider text-slate-600 dark:text-slate-300">
                      Required before confirming override
                    </div>
                    <ul className="list-disc pl-4 space-y-0.5 text-[11px]">
                      {unmetRequirements.map((reqText, idx) => (
                        <li key={idx}>{reqText}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {overrideError && (
                  <div
                    role="alert"
                    className="p-3 rounded-xl border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/60 text-red-900 dark:text-red-200 font-semibold"
                  >
                    {overrideError}
                  </div>
                )}
              </div>

              <div className="shrink-0 flex justify-end gap-2 px-6 py-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900">
                <button
                  type="button"
                  disabled={overrideBusy}
                  onClick={() => {
                    setOverrideResultTarget(null);
                    setOverrideError(null);
                  }}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 font-bold cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!canSubmitOverride}
                  title={unmetRequirements.join(' ')}
                  className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  {overrideBusy ? 'Saving Override...' : 'Confirm Score Override'}
                </button>
              </div>
            </form>
          </div>
        );
      })()}

      {/* Super Admin Role Promotion / Demotion Confirmation Modal */}
      {roleChangeTarget && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/70 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-2xl text-xs">
            <h3 className="text-base font-black text-slate-900 dark:text-white">
              Confirm User Role Change
            </h3>
            <p className="text-slate-600 dark:text-slate-300">
              You are about to update permissions for <strong>{roleChangeTarget.user.fullName}</strong> ({roleChangeTarget.user.email}):
            </p>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-between font-mono font-bold">
              <span className="text-slate-600 dark:text-slate-300">{roleChangeTarget.user.role}</span>
              <span>-</span>
              <span className="text-emerald-700 dark:text-emerald-400">{roleChangeTarget.newRole}</span>
            </div>
            <p className="text-[11px] text-slate-500">
              This role change will be recorded in the security audit trail under <span className="font-mono">USER_ROLE_CHANGED</span>.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={roleChangeBusy}
                onClick={() => setRoleChangeTarget(null)}
                className="px-4 py-2 rounded-lg border font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={roleChangeBusy}
                onClick={() => void handleConfirmRoleChange()}
                className="px-4 py-2 rounded-lg bg-emerald-800 hover:bg-emerald-900 text-white font-bold disabled:opacity-50 cursor-pointer"
              >
                {roleChangeBusy ? 'Updating Role...' : 'Confirm Role Change'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== MODALS ==================== */}

      {/* School Create/Edit Modal */}
      {schoolModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 overflow-hidden">
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-md w-full max-h-[90vh] flex flex-col overflow-hidden p-6 space-y-4 border border-slate-200 dark:border-slate-800 shadow-2xl">
            <div className="flex justify-between items-center border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="font-bold text-slate-900 dark:text-white text-sm">
                {editingSchoolId ? 'Edit Academic School' : 'Create Academic School'}
              </h3>
              <button onClick={() => setSchoolModalOpen(false)} className="text-slate-400 cursor-pointer">
                X
              </button>
            </div>
            <form onSubmit={handleSaveSchool} className="space-y-3 text-xs overflow-y-auto">
              <div>
                <label className="block font-semibold mb-1">School Code *</label>
                <input
                  type="text"
                  required
                  value={schoolForm.code}
                  onChange={(e) => setSchoolForm({ ...schoolForm, code: e.target.value })}
                  placeholder="e.g. AGRIC"
                  className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg font-mono uppercase bg-white dark:bg-slate-800"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">School Name *</label>
                <input
                  type="text"
                  required
                  value={schoolForm.name}
                  onChange={(e) => setSchoolForm({ ...schoolForm, name: e.target.value })}
                  placeholder="e.g. School of Agricultural Technology"
                  className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Assign School Dean</label>
                <select
                  value={schoolForm.deanUserId}
                  onChange={(e) => setSchoolForm({ ...schoolForm, deanUserId: e.target.value })}
                  className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                >
                  <option value="">-- Unassigned --</option>
                  {usersList
                    .filter((u) => u.role === 'DEAN')
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.fullName} ({u.email})
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">Description</label>
                <textarea
                  rows={2}
                  value={schoolForm.description}
                  onChange={(e) => setSchoolForm({ ...schoolForm, description: e.target.value })}
                  className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                />
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setSchoolModalOpen(false)}
                  className="px-3 py-1.5 bg-slate-100 dark:bg-slate-800 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 bg-emerald-800 text-white font-bold rounded-lg cursor-pointer"
                >
                  {editingSchoolId ? 'Save School' : 'Create School'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Registrar: Department Modal */}
      {deptModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 overflow-hidden">
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-md w-full max-h-[90vh] flex flex-col overflow-hidden p-6 space-y-4 border border-slate-200 dark:border-slate-800 shadow-2xl">
            <div className="flex justify-between items-center border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="font-bold text-slate-900 dark:text-white text-sm">
                {editingDeptId ? 'Edit Academic Department' : 'Create New Department'}
              </h3>
              <button onClick={() => setDeptModalOpen(false)} className="text-slate-400 cursor-pointer">
                X
              </button>
            </div>
            <form onSubmit={handleSaveDepartment} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold mb-1">Parent School *</label>
                <select
                  required
                  value={deptForm.schoolId}
                  onChange={(e) => setDeptForm({ ...deptForm, schoolId: e.target.value })}
                  className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                >
                  <option value="">-- Select School --</option>
                  {schools.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.code} - {s.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">Department Code *</label>
                <input
                  type="text"
                  required
                  value={deptForm.code}
                  onChange={(e) => setDeptForm({ ...deptForm, code: e.target.value })}
                  placeholder="e.g. AGT"
                  className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg font-mono uppercase bg-white dark:bg-slate-800"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Department Name *</label>
                <input
                  type="text"
                  required
                  value={deptForm.name}
                  onChange={(e) => setDeptForm({ ...deptForm, name: e.target.value })}
                  placeholder="e.g. Agricultural Technology"
                  className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Description</label>
                <textarea
                  rows={3}
                  value={deptForm.description}
                  onChange={(e) => setDeptForm({ ...deptForm, description: e.target.value })}
                  placeholder="Departmental academic focus..."
                  className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                />
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setDeptModalOpen(false)}
                  className="px-3 py-1.5 bg-slate-100 dark:bg-slate-800 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 bg-emerald-800 text-white font-bold rounded-lg cursor-pointer"
                >
                  {editingDeptId ? 'Save Department' : 'Create Department'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Registrar: Programme Modal */}
      {progModalOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/60 p-4 overflow-hidden">
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-md w-full max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden border border-slate-200 dark:border-slate-800 shadow-2xl">
            <div className="shrink-0 flex justify-between items-center px-6 py-4 border-b border-slate-100 dark:border-slate-800">
              <h3 className="font-bold text-slate-900 dark:text-white text-sm">
                {editingProgId ? 'Edit Academic Programme' : 'Registrar: Create New Programme'}
              </h3>
              <button onClick={() => setProgModalOpen(false)} className="text-slate-400 cursor-pointer" aria-label="Close programme modal">
                X
              </button>
            </div>
            <form onSubmit={handleSaveProgramme} className="flex-1 flex flex-col min-h-0 text-xs">
              <div className="flex-1 overflow-y-auto px-6 py-4 space-y-3">
                <div>
                  <label className="block font-semibold mb-1">1. Department *</label>
                  <select
                    required
                    value={progForm.departmentId}
                    onChange={(e) => {
                      const nextDeptId = e.target.value;
                      setProgForm((prev) => ({
                        ...prev,
                        departmentId: nextDeptId,
                        code: buildProgrammeCode(nextDeptId, prev.qualification) || prev.code,
                      }));
                    }}
                    className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                  >
                    <option value="">-- Select Department --</option>
                    {departments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.code} - {d.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">2. Programme Code *</label>
                  <input
                    type="text"
                    required
                    value={progForm.code}
                    onChange={(e) => setProgForm({ ...progForm, code: e.target.value })}
                    placeholder="e.g. ND-CROP"
                    className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg font-mono uppercase bg-white dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">3. Programme Name *</label>
                  <input
                    type="text"
                    required
                    value={progForm.name}
                    onChange={(e) => setProgForm({ ...progForm, name: e.target.value })}
                    placeholder="e.g. ND Crop Production Technology"
                    className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">4. Qualification *</label>
                  <select
                    required
                    value={progForm.qualification}
                    onChange={(e) => {
                      const nextQual = e.target.value as Programme['qualification'];
                      setProgForm((prev) => ({
                        ...prev,
                        qualification: nextQual,
                        code: buildProgrammeCode(prev.departmentId, nextQual) || prev.code,
                      }));
                    }}
                    className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                  >
                    <option value="Basic">Basic Certificate</option>
                    <option value="ND">ND</option>
                    <option value="HND">HND</option>
                    <option value="Certificate">Certificate</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">5. Duration (Years) *</label>
                  <input
                    type="number"
                    required
                    min={1}
                    max={5}
                    value={progForm.durationYears}
                    onChange={(e) => setProgForm({ ...progForm, durationYears: Number(e.target.value) })}
                    className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">6. Description</label>
                  <textarea
                    rows={2}
                    value={progForm.description}
                    onChange={(e) => setProgForm({ ...progForm, description: e.target.value })}
                    className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                  />
                </div>

                <details className="rounded-xl border border-slate-200 dark:border-slate-700 p-3">
                  <summary className="font-bold text-slate-700 dark:text-slate-200 cursor-pointer">
                    Advanced: Entry Requirements &amp; Academic Structure
                  </summary>
                  <div className="mt-3 space-y-3">
                    <div>
                      <label className="block font-semibold mb-1">Entry Requirements (1 per line)</label>
                      <textarea
                        rows={2}
                        value={progForm.requirementsText}
                        onChange={(e) => setProgForm({ ...progForm, requirementsText: e.target.value })}
                        className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                      />
                    </div>
                    <div className="border rounded-xl p-3 space-y-3 border-slate-200 dark:border-slate-700">
                      <div>
                        <label className="block font-bold mb-1">Academic Structure</label>
                        <p className="text-slate-500">Configure stages and periods for this programme.</p>
                      </div>

                      {academicStructureForm.stages.map((stage, stageIndex) => (
                        <div key={stageIndex} className="border rounded-lg p-3 space-y-2 border-slate-200 dark:border-slate-700">
                          <div className="grid grid-cols-3 gap-2">
                            <div>
                              <label className="block mb-1">Stage Code</label>
                              <input value={stage.code}
                                onChange={(e) => setAcademicStructureForm(prev => ({
                                  stages: prev.stages.map((s, i) => i === stageIndex ? { ...s, code: e.target.value } : s)
                                }))}
                                className="w-full p-2 border rounded bg-white dark:bg-slate-800" />
                            </div>
                            <div>
                              <label className="block mb-1">Stage Label</label>
                              <input value={stage.label}
                                onChange={(e) => setAcademicStructureForm(prev => ({
                                  stages: prev.stages.map((s, i) => i === stageIndex ? { ...s, label: e.target.value } : s)
                                }))}
                                className="w-full p-2 border rounded bg-white dark:bg-slate-800" />
                            </div>
                            <div>
                              <label className="block mb-1">Year Index</label>
                              <input type="number" min={1} value={stage.yearIndex}
                                onChange={(e) => setAcademicStructureForm(prev => ({
                                  stages: prev.stages.map((s, i) => i === stageIndex ? { ...s, yearIndex: Number(e.target.value) } : s)
                                }))}
                                className="w-full p-2 border rounded bg-white dark:bg-slate-800" />
                            </div>
                          </div>

                          <div className="space-y-2">
                            {stage.periods.map((period, periodIndex) => (
                              <div key={periodIndex} className="grid grid-cols-[1fr_1fr_auto] gap-2">
                                <input value={period.code}
                                  onChange={(e) => setAcademicStructureForm(prev => ({
                                    stages: prev.stages.map((s, i) => i === stageIndex ? {
                                      ...s, periods: s.periods.map((p, j) => j === periodIndex ? { ...p, code: e.target.value } : p)
                                    } : s)
                                  }))}
                                  placeholder="Period code"
                                  className="w-full p-2 border rounded bg-white dark:bg-slate-800" />
                                <input value={period.label}
                                  onChange={(e) => setAcademicStructureForm(prev => ({
                                    stages: prev.stages.map((s, i) => i === stageIndex ? {
                                      ...s, periods: s.periods.map((p, j) => j === periodIndex ? { ...p, label: e.target.value } : p)
                                    } : s)
                                  }))}
                                  placeholder="Period label"
                                  className="w-full p-2 border rounded bg-white dark:bg-slate-800" />
                                <button type="button"
                                  onClick={() => setAcademicStructureForm(prev => ({
                                    stages: prev.stages.map((s, i) => i === stageIndex ? { ...s, periods: s.periods.filter((_, j) => j !== periodIndex) } : s)
                                  }))}
                                  disabled={stage.periods.length <= 1}
                                  className="px-2 rounded bg-rose-100 text-rose-700 disabled:opacity-40">x</button>
                              </div>
                            ))}
                          </div>

                          <div className="flex justify-between">
                            <button type="button" onClick={() => setAcademicStructureForm(prev => ({
                              stages: prev.stages.map((s, i) => i === stageIndex ? {
                                ...s, periods: [...s.periods, { code: `P${s.periods.length + 1}`, label: `Period ${s.periods.length + 1}` }]
                              } : s)
                            }))} className="px-2 py-1 rounded bg-slate-100 dark:bg-slate-800">+ Add Period</button>
                            <button type="button" onClick={() => setAcademicStructureForm(prev => ({
                              stages: prev.stages.filter((_, i) => i !== stageIndex)
                            }))} disabled={academicStructureForm.stages.length <= 1} className="px-2 py-1 rounded bg-rose-100 text-rose-700 disabled:opacity-40">Remove Stage</button>
                          </div>
                        </div>
                      ))}

                      <button type="button" onClick={() => setAcademicStructureForm(prev => ({
                        stages: [...prev.stages, {
                          code: `STAGE-${prev.stages.length + 1}`,
                          label: `Stage ${prev.stages.length + 1}`,
                          yearIndex: prev.stages.length + 1,
                          periods: [{ code: 'P1', label: 'Period 1' }, { code: 'P2', label: 'Period 2' }],
                        }]
                      }))} className="px-3 py-2 rounded bg-emerald-100 text-emerald-800 font-bold">+ Add Stage</button>
                    </div>
                  </div>
                </details>
              </div>
              <div className="shrink-0 flex justify-end gap-2 px-6 py-4 border-t border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900">
                <button
                  type="button"
                  onClick={() => setProgModalOpen(false)}
                  className="px-3 py-1.5 bg-slate-100 dark:bg-slate-800 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 bg-emerald-800 text-white font-bold rounded-lg cursor-pointer"
                >
                  {editingProgId ? 'Save Changes' : 'Create Programme'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Registrar: Course Modal */}
      {courseModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 overflow-hidden">
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-md w-full max-h-[90vh] flex flex-col overflow-hidden p-6 space-y-4 border border-slate-200 dark:border-slate-800 shadow-2xl">
            <div className="flex justify-between items-center border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="font-bold text-slate-900 dark:text-white text-sm">
                {editingCourseId ? 'Edit Academic Course' : 'Registrar: Create New Course'}
              </h3>
              <button onClick={() => setCourseModalOpen(false)} className="text-slate-400 cursor-pointer">
                X
              </button>
            </div>
            <form onSubmit={handleSaveCourse} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold mb-1">Course Code *</label>
                  <input
                    type="text"
                    required
                    value={courseForm.code}
                    onChange={(e) => setCourseForm({ ...courseForm, code: e.target.value })}
                    placeholder="e.g. AGT 114"
                    className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg font-mono uppercase bg-white dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Credit Units *</label>
                  <input
                    type="number"
                    min={1}
                    max={6}
                    required
                    value={courseForm.creditUnits}
                    onChange={(e) => setCourseForm({ ...courseForm, creditUnits: Number(e.target.value) })}
                    className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold mb-1">Course Title *</label>
                <input
                  type="text"
                  required
                  value={courseForm.title}
                  onChange={(e) => setCourseForm({ ...courseForm, title: e.target.value })}
                  placeholder="e.g. Introduction to Crop Protection"
                  className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold mb-1">Department *</label>
                  <select
                    required
                    value={courseForm.departmentId}
                    onChange={(e) => {
                      const nextDeptId = e.target.value;
                      const nextDept = departments.find((d) => d.id === nextDeptId);
                      const matchingProgs = programmes.filter((p) => p.departmentId === nextDeptId);
                      const keepsProgramme = matchingProgs.some((p) => p.id === courseForm.programmeId);
                      setCourseForm((prev) => ({
                        ...prev,
                        departmentId: nextDeptId,
                        programmeId: keepsProgramme ? prev.programmeId : (matchingProgs[0]?.id || ''),
                        code:
                          !editingCourseId && nextDept?.code
                            ? `${nextDept.code.toUpperCase()} `
                            : prev.code,
                      }));
                    }}
                    className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                  >
                    <option value="">-- Select Department --</option>
                    {departments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">Programme *</label>
                  <select
                    required
                    value={courseForm.programmeId}
                    onChange={(e) => setCourseForm({ ...courseForm, programmeId: e.target.value })}
                    className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                  >
                    <option value="">-- Select Programme --</option>
                    {programmes
                      .filter((p) => !courseForm.departmentId || p.departmentId === courseForm.departmentId)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold mb-1">Level</label>
                  <select
                    value={courseForm.level}
                    onChange={(e) => setCourseForm({ ...courseForm, level: e.target.value })}
                    className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                  >
                    <option value="Basic Year 1">Basic Year 1</option>
                    <option value="ND I">ND I</option>
                    <option value="ND II">ND II</option>
                    <option value="HND I">HND I</option>
                    <option value="HND II">HND II</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">Semester</label>
                  <select
                    value={courseForm.semester}
                    onChange={(e) => setCourseForm({ ...courseForm, semester: e.target.value as any })}
                    className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                  >
                    <option value="First Semester">First Semester</option>
                    <option value="Second Semester">Second Semester</option>
                  </select>
                </div>
              </div>
              {(isSuperAdmin || user?.role === 'HOD') && (
                <div>
                  <label className="block font-semibold mb-1">Assign Lecturer (Optional)</label>
                  <select
                    value={courseForm.lecturerId}
                    onChange={(e) => setCourseForm({ ...courseForm, lecturerId: e.target.value })}
                    className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                  >
                    <option value="">-- Unassigned (Pending Allocation) --</option>
                    {lecturers.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.fullName} ({l.role})
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setCourseModalOpen(false)}
                  className="px-3 py-1.5 bg-slate-100 dark:bg-slate-800 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 bg-emerald-800 text-white font-bold rounded-lg cursor-pointer"
                >
                  {editingCourseId ? 'Save Course' : 'Create Course'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* User Create/Edit Modal */}
      {showUserModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 overflow-hidden">
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-md w-full max-h-[90vh] flex flex-col overflow-hidden p-6 space-y-4 border border-slate-200 dark:border-slate-800 shadow-2xl">
            <div className="flex justify-between items-center border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="font-bold text-slate-900 dark:text-white text-sm">
                {editingUserId ? 'Edit Institutional User' : 'Provision New Institutional Account'}
              </h3>
              <button onClick={() => setShowUserModal(false)} className="text-slate-400 cursor-pointer">
                X
              </button>
            </div>
            <form onSubmit={handleSaveUser} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold mb-1">Full Name &amp; Title *</label>
                <input
                  type="text"
                  required
                  value={userForm.fullName}
                  onChange={(e) => setUserForm({ ...userForm, fullName: e.target.value })}
                  className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                />
              </div>
              {!editingUserId && (
                <>
                  <div>
                    <label className="block font-semibold mb-1">Email *</label>
                    <input
                      type="email"
                      required
                      value={userForm.email}
                      onChange={(e) => setUserForm({ ...userForm, email: e.target.value })}
                      className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold mb-1">Initial Password *</label>
                    <input
                      type="password"
                      required
                      value={userForm.password}
                      onChange={(e) => setUserForm({ ...userForm, password: e.target.value })}
                      className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                    />
                  </div>
                </>
              )}
              <div>
                <label className="block font-semibold mb-1">Role *</label>
                <select
                  value={userForm.role}
                  disabled={!isExactSuperAdmin && userForm.role === 'SUPER_ADMIN'}
                  onChange={(e) => setUserForm({ ...userForm, role: e.target.value as any })}
                  className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                >
                  <option value="LECTURER">LECTURER</option>
                  <option value="HOD">HOD</option>
                  <option value="DEAN">DEAN</option>
                  <option value="EXAM_OFFICER">EXAM_OFFICER</option>
                  <option value="REGISTRAR">REGISTRAR</option>
                  <option value="BURSAR">BURSAR</option>
                  <option value="ADMISSIONS_OFFICER">ADMISSIONS_OFFICER</option>
                  <option value="RECTOR">RECTOR</option>
                  <option value="INSTITUTION_ADMIN">INSTITUTION_ADMIN</option>
                  {isExactSuperAdmin && <option value="SUPER_ADMIN">SUPER_ADMIN</option>}
                  <option value="STUDENT">STUDENT</option>
                  <option value="APPLICANT">APPLICANT</option>
                </select>
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowUserModal(false)}
                  className="px-3 py-1.5 bg-slate-100 dark:bg-slate-800 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 bg-emerald-800 text-white font-bold rounded-lg cursor-pointer"
                >
                  {editingUserId ? 'Update User' : 'Provision Account'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Invoice Modal */}
      {invoiceModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 overflow-hidden">
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-md w-full max-h-[90vh] flex flex-col overflow-hidden p-6 space-y-4 border border-slate-200 dark:border-slate-800 shadow-2xl">
            <div className="flex justify-between items-center border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="font-bold text-slate-900 dark:text-white text-sm">Issue Student Invoice</h3>
              <button onClick={() => setInvoiceModalOpen(false)} className="text-slate-400 cursor-pointer">
                X
              </button>
            </div>
            <form onSubmit={handleCreateInvoice} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold mb-1">Student *</label>
                <select
                  required
                  value={invoiceForm.studentId}
                  onChange={(e) => setInvoiceForm({ ...invoiceForm, studentId: e.target.value })}
                  className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                >
                  <option value="">-- Choose Student --</option>
                  {students.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.fullName} ({s.matricNumber})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">Invoice Description *</label>
                <input
                  type="text"
                  required
                  value={invoiceForm.title}
                  onChange={(e) => setInvoiceForm({ ...invoiceForm, title: e.target.value })}
                  placeholder="e.g. Field Practicum & Laboratory Levy"
                  className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold mb-1">Amount (₦) *</label>
                  <input
                    type="number"
                    required
                    value={invoiceForm.amount}
                    onChange={(e) => setInvoiceForm({ ...invoiceForm, amount: Number(e.target.value) })}
                    className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Due Date</label>
                  <input
                    type="text"
                    value={invoiceForm.dueDate}
                    onChange={(e) => setInvoiceForm({ ...invoiceForm, dueDate: e.target.value })}
                    className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setInvoiceModalOpen(false)}
                  className="px-3 py-1.5 bg-slate-100 dark:bg-slate-800 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button type="submit" className="px-4 py-1.5 bg-emerald-800 text-white font-bold rounded-lg cursor-pointer">
                  Issue Invoice
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Super Admin Generic CRUD Create/Edit Modal */}
      {crudModalOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/60 p-4 overflow-y-auto">
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-lg w-full max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden p-6 space-y-4 border border-slate-200 dark:border-slate-800 shadow-2xl">
            <div className="shrink-0 flex justify-between items-center border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="font-bold text-slate-900 dark:text-white text-sm capitalize">
                {crudMode === 'create' ? `Create New ${crudEntity}` : `Edit ${crudEntity} Record`}
              </h3>
              <button onClick={() => setCrudModalOpen(false)} className="text-slate-400 cursor-pointer">
                X
              </button>
            </div>
            <form onSubmit={handleGlobalCrudSave} className="space-y-3 text-xs overflow-y-auto flex-1 min-h-0 pr-1">
              {Object.entries(crudDraft)
                .filter(([key, val]) => {
                  if (key === 'id' || typeof val === 'object') return false;

                  if (
                    crudEntity === 'documents' &&
                    [
                      'feeAmount',
                      'feeCatalogItemId',
                      'feeCodeSnapshot',
                      'feeNameSnapshot',
                      'invoiceId',
                      'paymentStatus',
                    ].includes(key)
                  ) {
                    return false;
                  }
                  return true;
                })
                .map(([key, val]) => (
                  <div key={key}>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      {key}
                    </label>
                    {key === 'departmentId' ? (
                      <select
                        value={String(val ?? '')}
                        onChange={(e) => {
                          const nextDeptId = e.target.value;
                          setCrudDraft((prev) => ({
                            ...prev,
                            departmentId: nextDeptId,
                          }));
                        }}
                        className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                      >
                        <option value="">-- Select Department --</option>
                        {departments.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.code} - {d.name}
                          </option>
                        ))}
                      </select>
                    ) : key === 'programmeId' ? (
                      <select
                        value={String(val ?? '')}
                        onChange={(e) => setCrudDraft({ ...crudDraft, programmeId: e.target.value })}
                        className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                      >
                        <option value="">-- Select Programme --</option>
                        {programmes
                          .filter((p) => !crudDraft.departmentId || p.departmentId === crudDraft.departmentId)
                          .map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.code} - {p.name}
                            </option>
                          ))}
                      </select>
                    ) : key === 'qualification' ? (
                      <select
                        value={String(val ?? 'ND')}
                        onChange={(e) =>
                          setCrudDraft((prev) => ({
                            ...prev,
                            qualification: e.target.value,
                          }))
                        }
                        className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                      >
                        <option value="Basic">Basic</option>
                        <option value="ND">ND</option>
                        <option value="HND">HND</option>
                        <option value="Certificate">Certificate</option>
                      </select>
                    ) : key === 'level' ? (
                      <select
                        value={String(val ?? 'ND I')}
                        onChange={(e) => setCrudDraft({ ...crudDraft, level: e.target.value })}
                        className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                      >
                        {['Basic Year 1', 'ND I', 'ND II', 'HND I', 'HND II'].includes(String(val ?? 'ND I')) ? null : (
                          <option value={String(val)}>{String(val)}</option>
                        )}
                        <option value="Basic Year 1">Basic Year 1</option>
                        <option value="ND I">ND I</option>
                        <option value="ND II">ND II</option>
                        <option value="HND I">HND I</option>
                        <option value="HND II">HND II</option>
                      </select>
                    ) : key === 'role' ? (
                      <select
                        value={String(val ?? 'LECTURER')}
                        onChange={(e) => setCrudDraft({ ...crudDraft, role: e.target.value })}
                        className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                      >
                        {val && !ALL_OFFICIAL_ROLES.includes(String(val) as UserRole) && (
                          <option value={String(val)}>{String(val)}</option>
                        )}
                        {ALL_OFFICIAL_ROLES.map((r) => (
                          <option key={r} value={r}>
                            {r}
                          </option>
                        ))}
                      </select>
                    ) : key === 'semester' ? (
                      <select
                        value={String(val ?? 'First Semester')}
                        onChange={(e) => setCrudDraft({ ...crudDraft, semester: e.target.value })}
                        className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                      >
                        <option value="First Semester">First Semester</option>
                        <option value="Second Semester">Second Semester</option>
                      </select>
                    ) : key === 'lecturerId' ? (
                      <select
                        value={String(val ?? '')}
                        onChange={(e) => {
                          const nextLectId = e.target.value;
                          const lect = lecturers.find((l) => l.id === nextLectId);
                          setCrudDraft({
                            ...crudDraft,
                            lecturerId: nextLectId,
                            lecturerName: lect ? lect.fullName : 'Unassigned (Pending HOD Allocation)',
                          });
                        }}
                        className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                      >
                        <option value="">-- Unassigned --</option>
                        {lecturers.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.fullName} ({l.role})
                          </option>
                        ))}
                      </select>
                    ) : typeof val === 'boolean' ? (
                      <input
                        type="checkbox"
                        checked={val}
                        onChange={(e) => setCrudDraft({ ...crudDraft, [key]: e.target.checked })}
                        className="w-4 h-4 text-emerald-700 rounded"
                      />
                    ) : typeof val === 'number' ? (
                      <input
                        type="number"
                        step="any"
                        value={val}
                        onChange={(e) => setCrudDraft({ ...crudDraft, [key]: Number(e.target.value) })}
                        className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                      />
                    ) : (
                      <input
                        type="text"
                        value={String(val ?? '')}
                        onChange={(e) => setCrudDraft({ ...crudDraft, [key]: e.target.value })}
                        className="w-full p-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800"
                      />
                    )}
                  </div>
                ))}

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setCrudModalOpen(false)}
                  className="px-3 py-1.5 bg-slate-100 dark:bg-slate-800 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 bg-emerald-800 text-white font-bold rounded-lg cursor-pointer"
                >
                  Save {crudEntity}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Course Registration Report Modal (Registered vs Not-Registered) */}
      {(courseReportModal || courseReportLoading) && (
        <div className="fixed inset-0 z-[75] flex items-center justify-center bg-slate-900/60 p-4 overflow-hidden">
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-3xl w-full max-h-[85vh] flex flex-col overflow-hidden border border-slate-200 dark:border-slate-800 shadow-2xl">
            <div className="shrink-0 flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800">
              <div>
                <h3 className="font-bold text-slate-900 dark:text-white text-sm">
                  {courseReportLoading
                    ? 'Loading Course Registration Report...'
                    : `Course Registration Report - ${courseReportModal?.course.code} (${courseReportModal?.course.title})`}
                </h3>
                {courseReportModal && (
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {courseReportModal.session} - {courseReportModal.semester} - Registered:{' '}
                    <strong className="text-emerald-700">{courseReportModal.registeredStudents.length}</strong> - Not Registered:{' '}
                    <strong className="text-amber-700">{courseReportModal.notRegisteredStudents.length}</strong>
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setCourseReportModal(null);
                  setCourseReportLoading(false);
                }}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                X
              </button>
            </div>

            {courseReportModal && (
              <div className="flex-1 overflow-y-auto p-6 space-y-4 text-xs">
                <div className="flex items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
                  <button
                    type="button"
                    onClick={() => setCourseReportTab('REGISTERED')}
                    className={`px-3 py-1.5 rounded-lg font-bold cursor-pointer ${
                      courseReportTab === 'REGISTERED'
                        ? 'bg-emerald-800 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    Registered Students ({courseReportModal.registeredStudents.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setCourseReportTab('NOT_REGISTERED')}
                    className={`px-3 py-1.5 rounded-lg font-bold cursor-pointer ${
                      courseReportTab === 'NOT_REGISTERED'
                        ? 'bg-amber-600 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    Not Registered ({courseReportModal.notRegisteredStudents.length})
                  </button>
                </div>

                {courseReportTab === 'REGISTERED' ? (
                  <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                    <table className="w-full text-left">
                      <thead className="bg-slate-100 dark:bg-slate-800 font-bold uppercase text-[11px]">
                        <tr>
                          <th className="p-3">Matric Number</th>
                          <th className="p-3">Full Name</th>
                          <th className="p-3">Level</th>
                          <th className="p-3">Approval Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                        {courseReportModal.registeredStudents.length === 0 ? (
                          <tr>
                            <td colSpan={4} className="p-6 text-center text-slate-500">
                              No students have registered for this course yet.
                            </td>
                          </tr>
                        ) : (
                          courseReportModal.registeredStudents.map((st: any) => (
                            <tr key={st.id}>
                              <td className="p-3 font-mono font-bold text-emerald-800 dark:text-emerald-400">
                                {st.matricNumber}
                              </td>
                              <td className="p-3 font-semibold">{st.fullName}</td>
                              <td className="p-3">{st.level}</td>
                              <td className="p-3">
                                <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-bold text-[10px]">
                                  {st.registrationStatus || 'REGISTERED'}
                                </span>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                    <table className="w-full text-left">
                      <thead className="bg-slate-100 dark:bg-slate-800 font-bold uppercase text-[11px]">
                        <tr>
                          <th className="p-3">Matric Number</th>
                          <th className="p-3">Full Name</th>
                          <th className="p-3">Level</th>
                          <th className="p-3">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                        {courseReportModal.notRegisteredStudents.length === 0 ? (
                          <tr>
                            <td colSpan={4} className="p-6 text-center text-slate-500">
                              All eligible students in this programme/level have registered.
                            </td>
                          </tr>
                        ) : (
                          courseReportModal.notRegisteredStudents.map((st: any) => (
                            <tr key={st.id}>
                              <td className="p-3 font-mono font-bold text-amber-700">{st.matricNumber}</td>
                              <td className="p-3 font-semibold">{st.fullName}</td>
                              <td className="p-3">{st.level}</td>
                              <td className="p-3">
                                <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-800 font-bold text-[10px]">
                                  NOT-REGISTERED
                                </span>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};




