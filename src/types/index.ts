export type UserRole =
  | 'SUPER_ADMIN'
  | 'INSTITUTION_ADMIN'
  | 'RECTOR'
  | 'REGISTRAR'
  | 'DEAN'
  | 'ADMISSIONS_OFFICER'
  | 'HOD'
  | 'LECTURER'
  | 'EXAM_OFFICER'
  | 'BURSAR'
  | 'STUDENT'
  | 'APPLICANT';

export type CertificationLevel = 'Basic' | 'ND' | 'HND';

export interface User {
  id: string;
  email: string;
  username?: string;
  fullName: string;
  role: UserRole;
  phone?: string;
  photoUrl?: string;
  signatureUrl?: string;
  designation?: string;
  isActive?: boolean;
  isLocked?: boolean;
  schoolId?: string;
  departmentId?: string;
  photoLocked?: boolean;
  createdAt?: string;
  lastLogin?: string;
}

export interface School {
  id: string;
  code: string;
  name: string;
  description?: string;
  deanId?: string;
  deanUserId?: string;
  deanName?: string;
  isActive?: boolean;
}

export interface SupportingDocumentConfig {
  id: string;
  key?: string;
  code?: string;
  name: string;
  description?: string;
  appliesTo: 'ALL' | 'BASIC' | 'ND' | 'HND';
  isCompulsory: boolean;
  isOptionalAfterAdmission?: boolean;
  requiresAwaitingResultAlternative?: boolean;
  allowedFileTypes: string[];
  maxSizeMb: number;
  displayOrder: number;
  isActive: boolean;
  notes?: string;
}

export interface InstitutionSettings {
  id: string;
  institutionName: string;
  shortName: string;
  motto: string;
  state: string;
  country: string;
  currentSession: string;
  currentSemester: string;
  admissionsOpen: boolean;
  courseRegistrationOpen: boolean;
  feePaymentRequiredForReg: boolean;
  contactEmail: string;
  contactPhone: string;
  websiteUrl?: string;
  address: string;
  caMaxMarks: number;
  examMaxMarks: number;
  transcriptFee?: number;
  certificateFee?: number;
  basicApplicationFee?: number;
  ndApplicationFee?: number;
  hndApplicationFee?: number;
  acceptanceFee?: number;
  lateRegistrationFee?: number;
  bankName?: string;
  bankAccountNumber?: string;
  bankAccountName?: string;
  applicationOpenDate?: string;
  applicationCloseDate?: string;
  registrationDeadline?: string;
  minJambScore?: number;
  minOLevelCredits?: number;
  admissionLetterTemplate?: string;
  admissionLetterFooter?: string;
  admissionLetterHeading?: string;
  resultSlipHeading?: string;
  statementOfResultHeading?: string;
  transcriptHeading?: string;
  finalCertificateHeading?: string;
  admissionLetterRegistrarUserId?: string;
  studentIdCardRegistrarUserId?: string;
  studentIdCardRectorUserId?: string;
  resultSlipRegistrarUserId?: string;
  resultSlipExamOfficerUserId?: string;
  statementOfResultRegistrarUserId?: string;
  statementOfResultExamOfficerUserId?: string;
  transcriptRegistrarUserId?: string;
  transcriptRectorUserId?: string;
  finalCertificateRegistrarUserId?: string;
  finalCertificateRectorUserId?: string;
  paymentReceiptBursarUserId?: string;
  notAdmittedDefaultReason?: string;
  logoUrl?: string;
  /** Global application background logo opacity, stored as a 0–1 value. */
  logoWatermarkOpacity?: number;
  /** Optional editable JSON mapping of Nigerian states to LGAs. */
  nigeriaLocationDataJson?: string;
  registrarSignatureUrl?: string;
  rectorSignatureUrl?: string;
  bursarSignatureUrl?: string;
  schoolStampUrl?: string;

  resultSlipTemplate?: string;
  resultSlipFooter?: string;
  resultSlipRegistrarName?: string;
  resultSlipRegistrarTitle?: string;
  resultSlipRegistrarSignatureUrl?: string;
  resultSlipExamOfficerName?: string;
  resultSlipExamOfficerTitle?: string;
  resultSlipExamOfficerSignatureUrl?: string;
  resultSlipSchoolStampUrl?: string;

  statementOfResultTemplate?: string;
  statementOfResultFooter?: string;
  statementOfResultRegistrarName?: string;
  statementOfResultRegistrarTitle?: string;
  statementOfResultRegistrarSignatureUrl?: string;
  statementOfResultExamOfficerName?: string;
  statementOfResultExamOfficerTitle?: string;
  statementOfResultExamOfficerSignatureUrl?: string;
  statementOfResultSchoolStampUrl?: string;

  studentIdCardHeader?: string;
  studentIdCardBackHeader?: string;
  studentIdCardTemplate?: string;
  studentIdCardFooter?: string;
  studentIdCardRegistrarName?: string;
  studentIdCardRegistrarTitle?: string;
  studentIdCardRegistrarSignatureUrl?: string;
  studentIdCardRectorName?: string;
  studentIdCardRectorTitle?: string;
  studentIdCardRectorSignatureUrl?: string;
  studentIdCardSchoolStampUrl?: string;

  transcriptTemplate?: string;
  transcriptFooter?: string;
  transcriptRegistrarName?: string;
  transcriptRegistrarTitle?: string;
  transcriptRegistrarSignatureUrl?: string;
  transcriptRectorName?: string;
  transcriptRectorTitle?: string;
  transcriptRectorSignatureUrl?: string;
  transcriptSchoolStampUrl?: string;

  finalCertificateTemplate?: string;
  finalCertificateFooter?: string;
  finalCertificateRegistrarName?: string;
  finalCertificateRegistrarTitle?: string;
  finalCertificateRegistrarSignatureUrl?: string;
  finalCertificateRectorName?: string;
  finalCertificateRectorTitle?: string;
  finalCertificateRectorSignatureUrl?: string;
  finalCertificateSchoolStampUrl?: string;
  paymentReceiptHeading?: string;
  paymentReceiptTemplate?: string;
  paymentReceiptFooter?: string;
  paymentReceiptBursarName?: string;
  paymentReceiptBursarTitle?: string;
  paymentReceiptBursarSignatureUrl?: string;
  paymentReceiptSchoolStampUrl?: string;
}

export interface Department {
  id: string;
  schoolId?: string;
  code: string;
  name: string;
  description?: string;
  hodId?: string;
  hodName?: string;
}

export interface AcademicPeriod {
  code: string;
  label: string;
}

export interface AcademicStage {
  code: string;
  label: string;
  yearIndex: number;
  periods: AcademicPeriod[];
}

export interface ProgrammeAcademicStructure {
  stages: AcademicStage[];
}

export interface Programme {
  id: string;
  schoolId?: string;
  departmentId: string;
  code: string;
  name: string;
  qualification: 'ND' | 'HND' | 'Certificate' | 'Basic';
  certificationLevel?: CertificationLevel;
  semester?: 'First Semester' | 'Second Semester';
  durationYears: number;
  description: string;
  requirements: string[];
  academicStructure?: ProgrammeAcademicStructure;
  isActive?: boolean;
}

export interface Course {
  id: string;
  schoolId?: string;
  departmentId: string;
  programmeId: string;
  code: string;
  title: string;
  creditUnits: number;
  level: string;
  semester: 'First Semester' | 'Second Semester';
  lecturerId?: string;
  lecturerName?: string;
  isCompulsory: boolean;
  isPublished?: boolean;
}

export interface ApplicantDocument {
  id: string;
  configId?: string;
  configKey?: string;
  code?: string;
  label: string;
  type?: string;
  fileName?: string;
  mimeType?: string;
  fileSize?: number;
  url: string;
  uploadedAt?: string;
  verificationStatus?: 'PENDING' | 'VERIFIED' | 'REJECTED';
  rejectionReason?: string;
  verifiedBy?: string;
  verifiedAt?: string;
  isPostAdmission?: boolean;
}

export interface ScreeningHistoryEntry {
  id: string;
  status: string;
  notes?: string;
  actorId?: string;
  actorEmail?: string;
  actorRole?: string;
  timestamp: string;
}

export interface OLevelSitting {
  sittingType?: 'FIRST' | 'SECOND' | string;
  examName: string;
  examNumber: string;
  examType: 'WAEC' | 'NECO' | 'GCE' | string;
  examYear?: string;
  subjects: Array<{ subject: string; grade: string }>;
}

export interface ApplicationAcademicDetails {
  // Basic
  highestQualification?: string;
  lastSchool?: string;
  yearCompleted?: string;
  awaitingResult?: boolean;
  awaitingExamType?: string;
  awaitingExpectedYear?: string;
  // ND / HND JAMB
  jambNumber?: string;
  jambRegNumber?: string;
  jambYear?: string;
  jambScore?: number | string;
  // O-Level sittings
  firstSitting?: OLevelSitting;
  secondSitting?: OLevelSitting | null;
  // HND specific
  previousQualification?: string;
  previousInstitution?: string;
  courseStudiedInNd?: string;
  ndGraduationYear?: string;
  ndGrade?: 'Distinction' | 'Upper Credit' | 'Lower Credit' | 'Pass' | string;
  ndCertificateNumber?: string;
  itOrganisationName?: string;
  itDuration?: string;
  itCompletionYear?: string;
  passGradeFlag?: boolean;
}

export interface ApplicationPaymentDetails {
  paymentMethod?: 'Bank Transfer' | 'Bank Deposit' | 'Online Pay' | string;
  bankName?: string;
  accountNumber?: string;
  accountName?: string;
  transactionReference?: string;
  feeAmount?: number;
  feeAmountSnapshot?: number;
  currency?: string;
  proofDocumentId?: string;
  paidAt?: string;
}

export interface NextOfKinDetails {
  firstName?: string;
  lastName?: string;
  middleName?: string;
  relationship?: string;
  email?: string;
  phone?: string;
  address?: string;
}

export interface AdmissionApplication {
  id: string;
  applicationNumber: string;
  userId: string;
  certificationLevel?: CertificationLevel;
  schoolId?: string;
  departmentId?: string;
  programmeId: string;
  programmeName?: string;
  secondChoiceProgrammeId?: string;
  secondChoiceProgrammeName?: string;
  entryMode?: 'Full-Time' | 'Part-Time' | string;
  session: string;
  firstName: string;
  lastName: string;
  middleName?: string;
  otherNames?: string;
  username?: string;
  gender: string;
  dob: string;
  age?: number;
  phone: string;
  email: string;
  photoUrl?: string;
  nationality?: string;
  country?: string;
  stateOfOrigin: string;
  lga: string;
  maritalStatus?: string;
  religion?: string;
  hasDisability?: boolean;
  disabilityDetails?: string;
  permanentAddress?: string;
  permanentHomeAddress?: string;
  residentialAddress: string;
  previousSchool?: string;
  yearOfGraduation?: string;
  referralSource?: string;
  guardianName?: string;
  guardianPhone?: string;
  // Next of Kin
  nextOfKin?: string | NextOfKinDetails;
  nextOfKinFirstName?: string;
  nextOfKinLastName?: string;
  nextOfKinMiddleName?: string;
  nextOfKinRelationship?: string;
  nextOfKinEmail?: string;
  nextOfKinPhone?: string;
  nextOfKinAddress?: string;
  // Qualifications
  jambNumber?: string;
  jambScore?: string | number;
  oLevelResults: Array<{ subject: string; grade: string; examNumber: string; examType: string }>;
  academicDetails?: ApplicationAcademicDetails;
  paymentDetails?: ApplicationPaymentDetails;
  uploadedDocuments?: ApplicantDocument[];
  screeningHistory?: ScreeningHistoryEntry[];
  notificationStatus?: string;
  flags?: string[];
  status:
    | 'DRAFT'
    | 'SUBMITTED'
    | 'UNDER_REVIEW'
    | 'PENDING'
    | 'ADMITTED'
    | 'NOT_ADMITTED'
    | 'WAITLISTED'
    | 'OFFERED'
    | 'ACCEPTED'
    | 'REJECTED';
  admissionDecisionStatus?: 'ADMITTED' | 'NOT_ADMITTED' | 'WAITLISTED' | null;
  admissionDecisionAt?: string;
  admissionDecisionBy?: string;
  admissionLetterRegistrarNameSnapshot?: string;
  rejectionReason?: string;
  screeningNotes?: string;
  reviewedBy?: string;
  submittedAt?: string;
  decisionAt?: string;
  declarationAccepted?: boolean;
  signatureName?: string;
  declaredAt?: string;
  isLocked?: boolean;
  isUnlockedForEdit?: boolean;
  admittedMatricNumber?: string;
  acceptanceFeePaid?: boolean;
  acceptancePaymentRef?: string;
  acceptancePaidAt?: string;
  offerResponse?: 'ACCEPTED' | 'DECLINED' | null;
  offerRespondedAt?: string;
}

export interface ProgressionHistoryEntry {
  id: string;
  sequence: number;
  fromStage: string | null;
  toStage: string;
  fromStatus: string | null;
  toStatus: string;
  session: string;
  extensionYear: number;
  decisionType: string;
  reason: string | null;
  decidedBy: string | null;
  approvedBy: string | null;
  date: string;
}

export interface AdvancementRequest {
  id: string;
  studentId: string;
  studentName?: string;
  matricNumber?: string;
  schoolId?: string;
  departmentId?: string;
  programmeId?: string;
  fromLevel: string;
  targetSession: string;
  initiatedByUserId: string;
  initiatedByName: string;
  initiatedByRole: string;
  notes?: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  reviewedByUserId?: string;
  reviewedByName?: string;
  reviewNotes?: string;
  createdAt: string;
  reviewedAt?: string;
}

export interface Student {
  id: string;
  matricNumber: string;
  userId: string;
  fullName?: string;
  email?: string;
  phone?: string;
  photoUrl?: string;
  schoolId?: string;
  schoolName?: string;
  programmeId: string;
  programmeName?: string;
  departmentId: string;
  departmentName?: string;
  level: string;
  sessionAdmitted: string;
  academicStatus: 'Good Standing' | 'Probation' | 'Suspended' | 'Graduated';
  progressionStage?: string;
  progressionStatus?: string;
  extensionYear?: number;
  graduationClass?: string;
  graduationDate?: string;
  graduationSession?: string;
  graduationQualification?: string;
  graduationStatus?: string;
  graduationApprovedBy?: string;
  progressionSession?: string;
  gender: string;
  dob: string;
  emergencyContact: string;
  nextOfKin: string;
  cgpa: number;
  totalCreditsEarned: number;
  acceptanceFeePaid?: boolean;
  acceptancePaidAt?: string;
  acceptancePaymentRef?: string;
  acceptanceFeeAmount?: number;
  idCardEligible?: boolean;
  totalOutstandingCompulsory?: number;
  outstandingCompulsoryItems?: Array<{ id: string; title: string; balance: number }>;
  postAdmissionDocuments?: ApplicantDocument[];
}

export interface CourseRegistration {
  id: string;
  studentId: string;
  session: string;
  semester: string;
  level: string;
  courseIds: string[];
  totalCredits: number;
  status: 'SUBMITTED' | 'APPROVED_BY_HOD' | 'REJECTED';
  approvedAt?: string;
  approvedBy?: string;
  rejectionComment?: string;
  rejectedBy?: string;
  rejectedAt?: string;
  notificationStatus?: string;
  crossProgrammeOverride?: boolean;
  statusHistory?: Array<{
    status: string;
    actorId?: string;
    actorEmail?: string;
    actorRole?: string;
    comment?: string;
    timestamp: string;
  }>;
  createdAt: string;
}

export interface ResultModerationEntry {
  id: string;
  action: string;
  fromStatus?: string;
  toStatus: string;
  actorId?: string;
  actorEmail?: string;
  actorRole?: string;
  comment?: string;
  previousScores?: { caScore: number; examScore: number; totalScore: number; grade: string };
  updatedScores?: { caScore: number; examScore: number; totalScore: number; grade: string };
  timestamp: string;
}

export interface AssessmentResult {
  id: string;
  courseId: string;
  courseCode?: string;
  courseTitle?: string;
  courseLevel?: string;
  courseSemester?: 'First Semester' | 'Second Semester' | string;
  creditUnits?: number;
  studentId: string;
  matricNumber: string;
  studentName: string;
  session: string;
  semester: string;
  caScore?: number | null;
  examScore?: number | null;
  totalScore: number | null;
  grade: string | null;
  gradePoint: number | null;
  remark?: 'Pass' | 'Fail' | string;
  status:
    | 'DRAFT'
    | 'SUBMITTED'
    | 'HOD_APPROVED'
    | 'VERIFIED'
    | 'APPROVED'
    | 'PUBLISHED'
    | 'REJECTED'
    | 'RETURNED_FOR_CORRECTION';
  submittedBy?: string;
  submittedAt?: string;
  hodApprovedBy?: string;
  hodApprovedAt?: string;
  rejectionComment?: string;
  rejectedBy?: string;
  rejectedAt?: string;
  returnedComment?: string;
  returnedBy?: string;
  returnedAt?: string;
  moderatedBy?: string;
  moderatedAt?: string;
  moderationComment?: string;
  moderationHistory?: ResultModerationEntry[];
  verifiedBy?: string;
  approvedBy?: string;
  publishedAt?: string;
  superAdminOverriddenBy?: string;
  superAdminOverriddenAt?: string;
  lastOverrideReason?: string;
}

export type ComplaintType =
  | 'Missing Result'
  | 'Wrong Grade'
  | 'Wrong Score'
  | 'Course Not Registered But Result Shown'
  | 'Other';

export type ComplaintStatus = 'SUBMITTED' | 'UNDER_REVIEW' | 'RESOLVED' | 'REJECTED';

export interface ResultComplaint {
  id: string;
  complaintNumber?: string;
  studentId: string;
  studentUserId?: string;
  matricNumber: string;
  studentName: string;
  schoolId?: string;
  departmentId?: string;
  courseId: string;
  courseCode: string;
  courseTitle: string;
  session: string;
  semester: string;
  resultId?: string | null;
  complaintType: ComplaintType;
  details: string;
  supportingDocument?: string;
  supportingDocumentUrl?: string;
  supportingDocumentName?: string;
  status: ComplaintStatus;
  resolutionNotes?: string;
  resolvedBy?: string;
  handledByUserId?: string;
  handledByName?: string;
  handledByRole?: string;
  studentNotified?: boolean;
  createdAt: string;
  updatedAt?: string;
  resolvedAt?: string;
}

export interface FeeSchedule {
  id: string;
  programmeId?: string;
  level?: string;
  session: string;
  title: string;
  category: string;
  amount: number;
}

export interface Invoice {
  id: string;
  invoiceNumber: string;
  studentId: string;
  session: string;
  title: string;
  amount: number;
  amountPaid: number;
  status: 'UNPAID' | 'PARTIAL' | 'PAID';
  isConsolidatedGrouping?: boolean;
  feeCatalogItemId?: string;
  feeCodeSnapshot?: string;
  feeNameSnapshot?: string;
  dueDate: string;
  createdAt: string;
}

export interface PaymentTransaction {
  id: string;
  reference: string;
  invoiceId: string;
  feeItemId?: string;
  feeTitle?: string;
  studentId: string;
  amount: number;
  channel: string;
  status: 'VERIFIED' | 'PENDING' | 'REJECTED';
  providerReference: string;
  paidAt: string;
  verifiedBy?: string;
}

export interface FeeWaiver {
  id: string;
  studentId: string;
  feeItemId: string;
  feeTitle?: string;
  amount: number;
  reason: string;
  grantedBy: string;
  grantedAt: string;
  isActive: boolean;
  revokedBy?: string;
  revokedAt?: string;
}

export interface FeeLedgerItem {
  id: string;
  sourceType: 'ACCEPTANCE' | 'SCHEDULE' | 'INVOICE' | 'OBLIGATION';
  sourceId: string;
  invoiceId?: string;
  title: string;
  category: string;
  feeCode?: string;
  session: string;
  level?: string;
  dueDate?: string;
  isCompulsory: boolean;
  amountDue: number;
  amountPaid: number;
  amountWaived: number;
  balanceRemaining: number;
  status: 'PAID' | 'PARTIAL' | 'UNPAID' | 'WAIVED';
  lastPaymentRef?: string;
  lastPaidAt?: string;
  waiverReason?: string;
  adminStatusOverride?: {
    status: 'PAID' | 'UNPAID';
    reason: string;
    correctedAt: string;
    correctedBy: string;
  };
}

export interface StudentFeeSummary {
  studentId: string;
  session: string;
  level: string;
  items: FeeLedgerItem[];
  paidItems: FeeLedgerItem[];
  outstandingItems: FeeLedgerItem[];
  outstandingCompulsoryItems: FeeLedgerItem[];
  totalApplicableAll: number;
  totalPaidAll: number;
  totalWaivedAll: number;
  totalOutstandingAll: number;
  totalApplicableCompulsory: number;
  totalPaidCompulsory: number;
  totalWaivedCompulsory: number;
  totalOutstandingCompulsory: number;
  acceptanceFeePaid: boolean;
  acceptanceFeeAmount?: number;
  idCardEligible: boolean;
  payments: PaymentTransaction[];
  pendingPayments?: Array<{
    id: string;
    reference: string;
    invoiceId?: string;
    feeItemId?: string;
    title: string;
    amount: number;
    channel: string;
    status: string;
    createdAt?: string;
  }>;
  totalPendingVerification?: number;
  waivers: FeeWaiver[];
  reconciliationNotes?: string[];
}

export interface BulkAdvanceResultItem {
  studentId: string;
  matricNumber?: string;
  fullName?: string;
  status: 'ADVANCED' | 'SKIPPED' | 'FAILED';
  decisionType?: string;
  fromStage?: string;
  toStage?: string;
  reason: string;
}

export interface BulkAdvanceSummary {
  success: boolean;
  academicSession: string;
  totalRequested: number;
  advancedCount: number;
  skippedCount: number;
  failedCount: number;
  results: BulkAdvanceResultItem[];
}

export interface AttendanceSession {
  id: string;
  courseId: string;
  lecturerId: string;
  date: string;
  type: 'Lecture' | 'Laboratory' | 'Field Practical' | 'Workshop';
  topic: string;
  records: Array<{ studentId: string; matricNumber: string; studentName: string; isPresent: boolean }>;
}

export interface AuditLog {
  id: string;
  timestamp: string;
  userId?: string;
  userEmail?: string;
  action: string;
  resource: string;
  details: Record<string, any>;
  ipAddress?: string;
}

export interface SupportTicket {
  id: string;
  ticketNumber: string;
  userId: string;
  userName: string;
  userEmail: string;
  subject: string;
  category: string;
  priority: 'LOW' | 'MEDIUM' | 'HIGH';
  status: 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED';
  messages: Array<{ sender: string; role: string; message: string; timestamp: string }>;
  createdAt: string;
}

export interface NewsArticle {
  id: string;
  title: string;
  slug: string;
  summary: string;
  content: string;
  category: 'Admissions' | 'Academics' | 'Research & Farm' | 'Campus Life' | 'Notice';
  imageUrl?: string;
  isFeaturedInSlider: boolean;
  status: 'PUBLISHED' | 'DRAFT' | 'ARCHIVED';
  author: string;
  publishedAt: string;
  views: number;
}

export interface HeroSlide {
  id: string;
  title: string;
  subtitle: string;
  badge: string;
  bgGradient: string;
  accentColor: string;
  bgColor?: string;
  bgSecondaryColor?: string;
  textColor?: string;
  subtitleColor?: string;
  accentHex?: string;
  ctaBgColor?: string;
  ctaTextColor?: string;
  secondaryBtnBgColor?: string;
  secondaryBtnTextColor?: string;
  footerBarBgColor?: string;
  imageUrl?: string;
  ctaText: string;
  ctaTab: string;
  ctaSubSection: string;
  iconName: string;
  order: number;
  isActive: boolean;
}

export interface CalendarHighlight {
  id: string;
  title: string;
  description: string;
  statusLabel: string;
  backgroundColor?: string;
  borderColor?: string;
  titleColor?: string;
  descriptionColor?: string;
  statusColor?: string;
  iconColor?: string;
}

export interface FaqItem {
  id: string;
  q: string;
  a: string;
}

export interface CustomPageSection {
  id: string;
  kicker: string;
  title: string;
  body: string;
  ctaText: string;
  ctaTab: string;
  imageUrl?: string;
  style: 'light' | 'emerald' | 'dark';
  isVisible: boolean;
}

export interface PageContent {
  portalBannerText: string;
  portalBadgeText: string;
  newsSectionKicker: string;
  newsSectionHeading: string;
  rectorName: string;
  rectorTitle: string;
  rectorInstitution: string;
  rectorKicker: string;
  rectorHeadline: string;
  rectorParagraph1: string;
  rectorParagraph2: string;
  rectorCtaText: string;
  rectorAvatarEmoji: string;
  rectorPhotoUrl?: string;
  rectorBackgroundImageUrl?: string;
  rectorBgColor?: string;
  rectorBgSecondaryColor?: string;
  rectorTextColor?: string;
  rectorSubtitleColor?: string;
  rectorAccentHex?: string;
  rectorBorderColor?: string;
  rectorButtonBgColor?: string;
  rectorButtonTextColor?: string;
  programmesSectionKicker?: string;
  programmesSectionHeading?: string;
  programmesSectionSubheading?: string;
  calendarSectionKicker: string;
  calendarSectionHeading: string;
  calendarCurrentPeriodLabel?: string;
  calendarCurrentPeriodText?: string;
  calendarAddHighlightLabel?: string;
  calendarBackgroundImageUrl?: string;
  calendarKickerColor?: string;
  calendarHeadingColor?: string;
  calendarButtonBgColor?: string;
  calendarButtonTextColor?: string;
  calendarBgColor?: string;
  calendarBgSecondaryColor?: string;
  calendarTextColor?: string;
  calendarAccentColor?: string;
  calendarCardBgColor?: string;
  calendarCardBorderColor?: string;
  calendarItems: CalendarHighlight[];
  faqSectionKicker: string;
  faqSectionHeading: string;
  faqs: FaqItem[];
  howToApplyTitle?: string;
  howToApplySteps?: string[];
  requirementsSummaryText?: string;
  applicationSuccessMessage?: string;
  contactPageTitle?: string;
  contactOfficeHours?: string;
  footerBrandTitle: string;
  footerBrandSubtitle: string;
  footerDescription: string;
  footerLocationHeading: string;
  footerLocationAddress: string;
  footerContactHeading: string;
  footerContactPhone?: string;
  footerContactEmail?: string;
  footerBackgroundImageUrl?: string;
  footerBgColor?: string;
  footerBgSecondaryColor?: string;
  footerTextColor?: string;
  footerSubtitleColor?: string;
  footerAccentColor?: string;
  footerBorderColor?: string;
  footerIconColor?: string;
  headerBackgroundImageUrl?: string;
  headerBgColor?: string;
  headerBgSecondaryColor?: string;
  headerTextColor?: string;
  headerSubtitleColor?: string;
  headerAccentColor?: string;
  headerNavBgColor?: string;
  headerNavTextColor?: string;
  headerBorderColor?: string;
  sectionOrder: string[];
  hiddenSections: string[];
  customSections: CustomPageSection[];
}

export interface IssuedDocument {
  id: string;
  studentId: string;
  matricNumber: string;
  studentName: string;
  programmeName: string;
  departmentName?: string;
  level?: string;
  photoUrl?: string;
  type: 'TRANSCRIPT' | 'FINAL_CERTIFICATE' | 'STATEMENT_OF_RESULT';
  documentNumber: string;
  title: string;
  session: string;
  cgpa: number;
  classification: string;
  remarks?: string;
  feeAmount: number;
  invoiceId: string;
  paymentStatus?: 'UNPAID' | 'PARTIAL' | 'PAID';
  acceptanceFeePaid?: boolean;
  acceptanceFeeAmount?: number;
  isUnlocked?: boolean;
  generatedBy: string;
  generatedAt: string;
  resultsSnapshot?: AssessmentResult[];
  hideScoreBreakdown?: boolean;
}

