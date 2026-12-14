import React, { useState, useEffect, useMemo } from 'react';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import {
  AdmissionApplication,
  ApplicantDocument,
  CertificationLevel,
  Department,
  OLevelSitting,
  Programme,
  School,
  SupportingDocumentConfig,
} from '../types';
import {
  FileText,
  CheckCircle,
  Award,
  Send,
  Printer,
  Upload,
  UserCheck,
  Lock,
  Unlock,
  Eye,
  XCircle,
  AlertTriangle,
  History,
  ExternalLink,
  Trash2,
  Download,
  ChevronRight,
  ChevronLeft,
  CreditCard,
  ShieldCheck,
  Edit3,
} from 'lucide-react';
import { WildcardFilterBar } from '../components/WildcardFilterBar';
import { matchesWildcard } from '../utils/wildcard';
import { readImageFileAsDataUrl } from '../utils/imageUpload';
import { NIGERIA_LGAS } from '../utils/nigeriaLocations';

interface Props {
  onOpenPrintModal: (type: any, data: any) => void;
  onGoToStudentWorkspace: () => void;
  onOpenLoginModal: () => void;
  initialSection?: string;
  forceApplicantView?: boolean;
}

const OLEVEL_SUBJECTS = [
  'English Language',
  'Mathematics',
  'Agricultural Science',
  'Biology',
  'Chemistry',
  'Physics',
  'Economics',
  'Geography',
  'Commerce',
  'Financial Accounting',
  'Government',
  'Civic Education',
  'Computer Studies',
  'Data Processing',
  'Food and Nutrition',
  'Further Mathematics',
  'Technical Drawing',
  'Literature in English',
  'Marketing',
  'Business Studies',
  'Health Education',
  'History',
  'Basic Electricity',
  'Arabic',
  'Art',
  'Hausa',
  'Igbo',
  'Yoruba',
];

const OLEVEL_GRADES = ['A1', 'B2', 'B3', 'C4', 'C5', 'C6', 'D7', 'E8', 'F9'];
const CREDIT_GRADES = new Set(['A1', 'B2', 'B3', 'C4', 'C5', 'C6']);

const WIZARD_STEPS = [
  { id: 1, label: '1. Course' },
  { id: 2, label: '2. Personal' },
  { id: 3, label: '3. Next of Kin' },
  { id: 4, label: '4. Qualifications' },
  { id: 5, label: '5. Documents' },
  { id: 6, label: '6. Payment' },
  { id: 7, label: '7. Preview & Submit' },
];

const computeAgeFromDob = (dobStr: string): string => {
  if (!dobStr) return '';
  const dob = new Date(dobStr);
  if (Number.isNaN(dob.getTime())) return '';
  const today = new Date();
  let age = today.getFullYear() - dob.getFullYear();
  const m = today.getMonth() - dob.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < dob.getDate())) age -= 1;
  return age >= 0 ? String(age) : '';
};

const getCfgKey = (cfg: SupportingDocumentConfig): string => cfg.key || cfg.code || cfg.id;

const makeEmptySitting = (sittingType: 'FIRST' | 'SECOND', includeDefaultCore = true): OLevelSitting => ({
  sittingType,
  examName: 'SSCE',
  examNumber: '',
  examType: 'WAEC',
  examYear: '2025',
  subjects: includeDefaultCore
    ? [
        { subject: 'English Language', grade: 'C6' },
        { subject: 'Mathematics', grade: 'C6' },
        { subject: '', grade: 'C6' },
        { subject: '', grade: 'C6' },
        { subject: '', grade: 'C6' },
      ]
    : [
        { subject: '', grade: 'C6' },
        { subject: '', grade: 'C6' },
        { subject: '', grade: 'C6' },
        { subject: '', grade: 'C6' },
      ],
});

export const AdmissionsPortal: React.FC<Props> = ({
  onOpenPrintModal,
  onGoToStudentWorkspace,
  onOpenLoginModal,
  initialSection,
  forceApplicantView = false,
}) => {
  const { user, settings, pageContent, updateSessionUser, actAsUser } = useAuth();

  const [schools, setSchools] = useState<School[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [programmes, setProgrammes] = useState<Programme[]>([]);
  const [docConfigs, setDocConfigs] = useState<SupportingDocumentConfig[]>([]);

  const [showApplicationForm, setShowApplicationForm] = useState(initialSection === 'form');
  const [wizardStep, setWizardStep] = useState<number>(1);
  const [myApp, setMyApp] = useState<AdmissionApplication | null>(null);
  const [allApps, setAllApps] = useState<AdmissionApplication[]>([]);
  const [selectedApp, setSelectedApp] = useState<AdmissionApplication | null>(null);
  const [profileModalApp, setProfileModalApp] = useState<AdmissionApplication | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [rejectModalApp, setRejectModalApp] = useState<AdmissionApplication | null>(null);
  const [rejectComment, setRejectComment] = useState('');
  const [decisionSaving, setDecisionSaving] = useState(false);
  const [docVerifyReason, setDocVerifyReason] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [docDownloadBusyId, setDocDownloadBusyId] = useState<string | null>(null);

  // Acceptance payment modal state (post-admission)
  const [acceptanceMethod, setAcceptanceMethod] = useState<'Bank Transfer' | 'POS / Bank Deposit' | 'Online Card / Remita'>('Bank Transfer');
  const [acceptanceRef, setAcceptanceRef] = useState('');

  // Wildcard Filter state for Staff Applicant Register
  const [appWildcard, setAppWildcard] = useState('');
  const [appStatusFilter, setAppStatusFilter] = useState('');
  const [appProgrammeFilter, setAppProgrammeFilter] = useState('');
  const [appCertFilter, setAppCertFilter] = useState('');

  // Review decision state for staff
  const [decisionStatus, setDecisionStatus] = useState<'ADMITTED' | 'OFFERED' | 'WAITLISTED' | 'PENDING' | 'UNDER_REVIEW' | 'NOT_ADMITTED' | 'REJECTED'>('ADMITTED');
  const [screeningNotes, setScreeningNotes] = useState('');

  // Wizard V2 Form State
  const [certLevel, setCertLevel] = useState<CertificationLevel>('ND');
  const [programmeId, setProgrammeId] = useState<string>('');
  const [secondChoiceProgrammeId, setSecondChoiceProgrammeId] = useState<string>('');
  const [entryMode, setEntryMode] = useState<'Full-Time' | 'Part-Time'>('Full-Time');

  const [personal, setPersonal] = useState({
    firstName: '',
    lastName: '',
    middleName: '',
    username: '',
    password: '',
    confirmPassword: '',
    gender: 'Male',
    dob: '',
    phone: '',
    email: '',
    nationality: 'Nigerian',
    country: 'Nigeria',
    stateOfOrigin: 'Edo',
    lga: '',
    maritalStatus: 'Single',
    religion: '',
    hasDisability: false,
    disabilityDetails: '',
    permanentHomeAddress: '',
    residentialAddress: '',
    previousSchoolAttended: '',
    yearOfGraduation: '',
    howDidYouHearAboutUs: '',
    guardianName: '',
    guardianPhone: '',
    photoUrl: '',
  });

  const [nextOfKin, setNextOfKin] = useState({
    firstName: '',
    lastName: '',
    middleName: '',
    relationship: 'Father' as 'Father' | 'Mother' | 'Guardian' | 'Spouse' | 'Sibling' | 'Other',
    email: '',
    phone: '',
    address: '',
  });

  // Conditional academic qualifications
  const [basicQual, setBasicQual] = useState({
    highestQualification: 'SSCE' as 'Primary' | 'JSCE/BECE' | 'SSCE Attempted' | 'SSCE' | 'Other',
    lastSchool: '',
    yearCompleted: '',
    awaitingResult: false,
    awaitingExamType: 'WAEC',
    awaitingExpectedYear: '2026',
    includeOptionalOLevel: false,
  });

  const [ndQual, setNdQual] = useState({
    jambRegNumber: '',
    jambYear: '2026',
    jambScore: '',
    awaitingResult: false,
    awaitingExamType: 'WAEC',
    awaitingExpectedYear: '2026',
  });

  const [hndQual, setHndQual] = useState({
    previousQualification: 'ND' as 'ND' | 'NCE' | 'Equivalent',
    previousInstitution: '',
    courseStudiedInNd: '',
    yearOfGraduation: '',
    ndGrade: 'Upper Credit' as 'Distinction' | 'Upper Credit' | 'Lower Credit' | 'Pass',
    ndCertificateNumber: '',
    itOrganisationName: '',
    itDuration: '1 Year',
    itCompletionYear: '',
    jambRegNumber: '',
    jambYear: '',
    jambScore: '',
    awaitingResult: false,
    awaitingExamType: 'WAEC',
    awaitingExpectedYear: '2026',
  });

  const [firstSitting, setFirstSitting] = useState<OLevelSitting>(() => makeEmptySitting('FIRST', true));
  const [showSecondSitting, setShowSecondSitting] = useState(false);
  const [secondSitting, setSecondSitting] = useState<OLevelSitting>(() => makeEmptySitting('SECOND', false));

  // Supporting documents keyed by config id/key
  const [uploadedDocsByKey, setUploadedDocsByKey] = useState<Record<string, ApplicantDocument>>({});
  const [uploadingDocKey, setUploadingDocKey] = useState<string | null>(null);
  const [docErrorsByKey, setDocErrorsByKey] = useState<Record<string, string>>({});

  // Payment & declaration
  const [paymentInfo, setPaymentInfo] = useState({
    paymentMethod: 'Bank Transfer' as 'Bank Transfer' | 'POS / Bank Deposit' | 'Online Card / Remita',
    transactionReference: '',
    paymentDate: new Date().toISOString().slice(0, 10),
  });
  const [declarationAccepted, setDeclarationAccepted] = useState(false);
  const [applicantSignature, setApplicantSignature] = useState('');

  const isStaff =
    !forceApplicantView &&
    !!user &&
    ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'REGISTRAR', 'ADMISSIONS_OFFICER', 'EXAM_OFFICER', 'DEAN'].includes(user.role);

  const locationData = useMemo(() => {
    try {
      return settings?.nigeriaLocationDataJson
        ? (JSON.parse(settings.nigeriaLocationDataJson) as Record<string, string[]>)
        : NIGERIA_LGAS;
    } catch {
      return NIGERIA_LGAS;
    }
  }, [settings?.nigeriaLocationDataJson]);

  const stateOptions = useMemo(() => Object.keys(locationData).sort((a, b) => a.localeCompare(b)), [locationData]);
  const lgaOptions = personal.stateOfOrigin ? locationData[personal.stateOfOrigin] || [] : [];

  const cmsSession = settings?.currentSession || '2026/2027';
  const minJambScore = Number(settings?.minJambScore ?? 100);
  const minOLevelCredits = Number(settings?.minOLevelCredits ?? 4);
  const applicationFeeAmount = useMemo(() => {
    if (certLevel === 'Basic') return Number(settings?.basicApplicationFee ?? 5000);
    if (certLevel === 'HND') return Number(settings?.hndApplicationFee ?? 10000);
    return Number(settings?.ndApplicationFee ?? 7500);
  }, [certLevel, settings]);

  const filteredProgrammesForLevel = useMemo(() => {
    return programmes.filter((p) => {
      if (p.isActive === false) return false;
      const lvl = String(p.certificationLevel || p.qualification || '').toUpperCase();
      return lvl === certLevel.toUpperCase();
    });
  }, [programmes, certLevel]);

  const selectedProgrammeObj = useMemo(
    () => programmes.find((p) => p.id === programmeId) || null,
    [programmes, programmeId]
  );
  const selectedDepartmentObj = useMemo(
    () => departments.find((d) => d.id === selectedProgrammeObj?.departmentId) || null,
    [departments, selectedProgrammeObj]
  );
  const selectedSchoolObj = useMemo(
    () => schools.find((s) => s.id === (selectedProgrammeObj?.schoolId || selectedDepartmentObj?.schoolId)) || null,
    [schools, selectedProgrammeObj, selectedDepartmentObj]
  );

  // Applicable CMS supporting document configs for chosen Certification Level
  const applicableDocConfigs = useMemo(() => {
    const levelNorm = certLevel.toUpperCase();
    return docConfigs
      .filter((cfg) => cfg.isActive !== false && (cfg.appliesTo === 'ALL' || cfg.appliesTo.toUpperCase() === levelNorm))
      .sort((a, b) => Number(a.displayOrder || 0) - Number(b.displayOrder || 0));
  }, [docConfigs, certLevel]);

  const compulsoryDocConfigs = useMemo(
    () =>
      applicableDocConfigs.filter((cfg) => {
        // Basic O'Level/Primary optional; ND JAMB Admission Letter optional at application; HND ND JAMB optional
        if (!cfg.isCompulsory) return false;
        return true;
      }),
    [applicableDocConfigs]
  );

  const missingCompulsoryDoc = useMemo(
    () => compulsoryDocConfigs.find((cfg) => !uploadedDocsByKey[getCfgKey(cfg)]?.url),
    [compulsoryDocConfigs, uploadedDocsByKey]
  );

  const uploadedCompulsoryCount = useMemo(
    () => compulsoryDocConfigs.filter((cfg) => Boolean(uploadedDocsByKey[getCfgKey(cfg)]?.url)).length,
    [compulsoryDocConfigs, uploadedDocsByKey]
  );

  const loadData = async () => {
    setLoading(true);
    try {
      const [schRes, deptRes, progRes, cfgRes] = await Promise.all([
        api.getSchools().catch(() => ({ success: false, schools: [] })),
        api.getDepartments().catch(() => ({ success: false, departments: [] })),
        api.getProgrammes().catch(() => ({ success: false, programmes: [] })),
        api.getSupportingDocConfigs({ activeOnly: true }).catch(() => ({ success: false, configs: [] })),
      ]);
      if (schRes.success) setSchools(schRes.schools || []);
      if (deptRes.success) setDepartments(deptRes.departments || []);
      if (progRes.success) setProgrammes(progRes.programmes || []);
      if (cfgRes.success) setDocConfigs(cfgRes.configs || []);

      if (user) {
        if (isStaff) {
          const appsRes = await api.getApplications();
          if (appsRes.success) setAllApps(appsRes.applications || []);
        } else {
          try {
            const myRes = await api.getMyApplication();
            if (myRes.success && myRes.application) {
              setMyApp(myRes.application);
            }
          } catch {
            setMyApp(null);
          }
        }
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [user]);

  useEffect(() => {
    if (user && !isStaff) {
      const parts = String(user.fullName || '').trim().split(/\s+/);
      setPersonal((prev) => ({
        ...prev,
        firstName: prev.firstName || parts[0] || '',
        lastName: prev.lastName || (parts.length > 1 ? parts[parts.length - 1] : ''),
        email: prev.email || user.email || '',
        phone: prev.phone || user.phone || '',
        username: prev.username || user.username || '',
        photoUrl: prev.photoUrl || user.photoUrl || '',
      }));
    }
  }, [user, isStaff]);

  useEffect(() => {
    if (initialSection === 'programmes') setShowApplicationForm(false);
    if (initialSection === 'form') setShowApplicationForm(true);
  }, [initialSection]);

  // Keep programme selection valid when certification level changes
  useEffect(() => {
    if (filteredProgrammesForLevel.length > 0) {
      if (!filteredProgrammesForLevel.some((p) => p.id === programmeId)) {
        setProgrammeId(filteredProgrammesForLevel[0].id);
      }
      if (secondChoiceProgrammeId && (!filteredProgrammesForLevel.some((p) => p.id === secondChoiceProgrammeId) || secondChoiceProgrammeId === programmeId)) {
        setSecondChoiceProgrammeId('');
      }
    }
  }, [certLevel, filteredProgrammesForLevel, programmeId]);

  const isPhotoLocked = Boolean(
    user?.photoLocked ||
      user?.role === 'STUDENT' ||
      myApp?.status === 'OFFERED' ||
      myApp?.status === 'ADMITTED' ||
      myApp?.status === 'ACCEPTED'
  );

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (isPhotoLocked) {
      setErrorMsg('Profile picture cannot be modified after admission has been offered.');
      return;
    }
    try {
      const dataUrl = await readImageFileAsDataUrl(file, { maxDimension: 480, quality: 0.85 });
      setPersonal((prev) => ({ ...prev, photoUrl: dataUrl }));
    } catch (err: any) {
      setErrorMsg(err.message || 'Could not process selected photo.');
    }
  };

  const handleConfigDocUpload = async (cfg: SupportingDocumentConfig, file: File | undefined) => {
    if (!file) return;
    const cfgKey = getCfgKey(cfg);
    const ext = file.name.includes('.') ? file.name.split('.').pop()!.toLowerCase().replace('jpeg', 'jpg') : '';
    const allowed = new Set((cfg.allowedFileTypes || ['pdf', 'jpg', 'png']).map((t) => t.toLowerCase().replace('.', '').replace('jpeg', 'jpg')));
    if (!allowed.has(ext)) {
      setDocErrorsByKey((prev) => ({
        ...prev,
        [cfgKey]: `Invalid file type for ${cfg.name}. Allowed: ${(cfg.allowedFileTypes || []).join(', ').toUpperCase()}.`,
      }));
      return;
    }
    const maxBytes = Number(cfg.maxSizeMb || 5) * 1024 * 1024;
    if (file.size > maxBytes) {
      setDocErrorsByKey((prev) => ({
        ...prev,
        [cfgKey]: `File exceeds ${cfg.maxSizeMb}MB maximum limit for ${cfg.name}.`,
      }));
      return;
    }

    setUploadingDocKey(cfgKey);
    setDocErrorsByKey((prev) => ({ ...prev, [cfgKey]: '' }));

    try {
      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Could not read the selected file.'));
        reader.readAsDataURL(file);
      });

      const uploadPayload = {
        fileName: file.name,
        label: cfg.name,
        mimeType: file.type || 'application/octet-stream',
        base64Data,
        configId: cfg.id,
        configKey: cfgKey,
      };
      const res = user
        ? await api.uploadAdmissionDocument(uploadPayload)
        : await api.uploadGuestAdmissionDocument(uploadPayload);

      if (res.success && res.document) {
        setUploadedDocsByKey((prev) => ({
          ...prev,
          [cfgKey]: {
            id: res.document.id,
            configId: cfg.id,
            configKey: cfgKey,
            label: cfg.name,
            type: res.document.mimeType,
            fileName: res.document.fileName,
            mimeType: res.document.mimeType,
            fileSize: res.document.fileSize,
            url: res.document.url,
            uploadedAt: res.document.uploadedAt,
            verificationStatus: 'PENDING',
          },
        }));
      }
    } catch (err: any) {
      setDocErrorsByKey((prev) => ({
        ...prev,
        [cfgKey]: err?.message || 'Document upload failed.',
      }));
    } finally {
      setUploadingDocKey(null);
    }
  };

  const handleRemoveConfigDoc = (cfgKey: string) => {
    setUploadedDocsByKey((prev) => {
      const next = { ...prev };
      delete next[cfgKey];
      return next;
    });
  };

  const handleProtectedDocAction = async (doc: ApplicantDocument, mode: 'view' | 'download') => {
    setDocDownloadBusyId(doc.id);
    setErrorMsg(null);
    try {
      const { blobUrl } = await api.fetchProtectedDocumentBlobUrl(doc.url);
      if (mode === 'download') {
        const link = document.createElement('a');
        link.href = blobUrl;
        link.download = doc.fileName || `${doc.label || 'supporting-document'}`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 15000);
      } else {
        window.open(blobUrl, '_blank', 'noopener,noreferrer');
        setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to retrieve supporting document.');
    } finally {
      setDocDownloadBusyId(null);
    }
  };

  const countCredits = (s1: OLevelSitting, s2?: OLevelSitting | null) => {
    const rows = [...(s1.subjects || []), ...(s2?.subjects || [])];
    let credits = 0;
    let hasEng = false;
    let hasMath = false;
    for (const r of rows) {
      const g = String(r.grade || '').toUpperCase().trim();
      const s = String(r.subject || '').toLowerCase().trim();
      if (s && CREDIT_GRADES.has(g)) {
        credits += 1;
        if (s.includes('english')) hasEng = true;
        if (s.includes('math')) hasMath = true;
      }
    }
    return { credits, hasEng, hasMath };
  };

  const validateStep = (step: number): string | null => {
    if (step === 1) {
      if (!programmeId) return 'Please select your First Choice Course.';
      if (secondChoiceProgrammeId && secondChoiceProgrammeId === programmeId) {
        return 'First and Second Choice Courses must be different.';
      }
    }
    if (step === 2) {
      if (!personal.firstName.trim() || !personal.lastName.trim()) return 'First Name and Last Name are required.';
      if (!personal.gender || !personal.dob) return 'Gender and Date of Birth are required.';
      if (!personal.phone.trim() || !personal.email.trim()) return 'Phone Number and Email Address are required.';
      if (!personal.stateOfOrigin || !personal.lga) return 'State of Origin and LGA are required.';
      if (!personal.permanentHomeAddress.trim()) return 'Permanent Home Address is required.';
      if (personal.hasDisability && !personal.disabilityDetails.trim()) return 'Please provide disability details.';
      if (!user) {
        if (!personal.username.trim()) return 'Please choose a Username for your applicant portal account.';
        if (personal.password.length < 6) return 'Password must be at least 6 characters.';
        if (personal.password !== personal.confirmPassword) return 'Password and Confirm Password do not match.';
      }
    }
    if (step === 3) {
      if (!nextOfKin.firstName.trim() || !nextOfKin.lastName.trim() || !nextOfKin.phone.trim() || !nextOfKin.address.trim()) {
        return 'Next of Kin First Name, Last Name, Phone Number, and Address are required.';
      }
    }
    if (step === 4) {
      if (certLevel === 'ND') {
        const jScore = Number(ndQual.jambScore);
        if (!ndQual.jambRegNumber.trim() || !ndQual.jambYear.trim() || !ndQual.jambScore.trim()) {
          return 'JAMB Registration Number, Year, and Score are required for ND.';
        }
        if (Number.isNaN(jScore) || jScore < minJambScore) {
          return `Minimum JAMB score for ND is ${minJambScore}`;
        }
        if (!ndQual.awaitingResult) {
          if (!firstSitting.examNumber.trim()) return 'Enter your First Sitting O-Level Exam Number.';
          const { credits, hasEng, hasMath } = countCredits(firstSitting, showSecondSitting ? secondSitting : null);
          if (credits < minOLevelCredits || !hasEng || !hasMath) {
            return `Minimum ${minOLevelCredits} credits including English and Mathematics in not more than 2 sittings required (or select Awaiting Result).`;
          }
        }
      }
      if (certLevel === 'HND') {
        if (!hndQual.previousInstitution.trim() || !hndQual.courseStudiedInNd.trim() || !hndQual.yearOfGraduation.trim() || !hndQual.ndCertificateNumber.trim()) {
          return 'Previous Institution, Course Studied in ND, Year of Graduation, and ND Certificate Number are required.';
        }
        if (!hndQual.itOrganisationName.trim() || !hndQual.itCompletionYear.trim()) {
          return 'Industrial Training (IT) Organisation Name and Completion Year are required.';
        }
        if (!hndQual.awaitingResult) {
          if (!firstSitting.examNumber.trim()) return 'Enter your First Sitting O-Level Exam Number.';
          const { credits, hasEng, hasMath } = countCredits(firstSitting, showSecondSitting ? secondSitting : null);
          if (credits < minOLevelCredits || !hasEng || !hasMath) {
            return `Minimum ${minOLevelCredits} credits including English and Mathematics in not more than 2 sittings required (or select Awaiting Result).`;
          }
        }
      }
    }
    if (step === 5) {
      if (missingCompulsoryDoc) {
        return `Missing Compulsory Document: ${missingCompulsoryDoc.name}`;
      }
    }
    if (step === 6) {
      if (!paymentInfo.transactionReference.trim()) {
        return 'Enter your payment Transaction Reference / Teller Number.';
      }
    }
    return null;
  };

  const handleNextStep = () => {
    const err = validateStep(wizardStep);
    if (err) {
      setErrorMsg(err);
      return;
    }
    setErrorMsg(null);
    setWizardStep((s) => Math.min(7, s + 1));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSubmitApplication = async (e: React.FormEvent) => {
    e.preventDefault();
    for (let s = 1; s <= 6; s++) {
      const err = validateStep(s);
      if (err) {
        setErrorMsg(err);
        setWizardStep(s);
        return;
      }
    }
    if (!declarationAccepted) {
      setErrorMsg('You must accept the official Applicant Declaration before submitting.');
      return;
    }
    if (!applicantSignature.trim()) {
      setErrorMsg('Please type your full name as your electronic signature.');
      return;
    }
    if (missingCompulsoryDoc) {
      setErrorMsg(`Missing Compulsory Document: ${missingCompulsoryDoc.name}`);
      return;
    }

    setLoading(true);
    setErrorMsg(null);
    try {
      const uploadedDocsArray = applicableDocConfigs
        .map((cfg) => uploadedDocsByKey[getCfgKey(cfg)])
        .filter((d): d is ApplicantDocument => Boolean(d && d.url));

      const firstFilled = {
        ...firstSitting,
        subjects: firstSitting.subjects.filter((s) => s.subject.trim() && s.grade),
      };
      const secondFilled = showSecondSitting
        ? {
            ...secondSitting,
            subjects: secondSitting.subjects.filter((s) => s.subject.trim() && s.grade),
          }
        : undefined;

      const receiptDoc =
        uploadedDocsByKey['PAYMENT_RECEIPT'] ||
        uploadedDocsByKey['payment_receipt'] ||
        uploadedDocsArray.find(
          (d) =>
            String(d.configKey || '').toLowerCase().includes('payment') ||
            String(d.label || '').toLowerCase().includes('payment')
        );

      const payload: any = {
        certificationLevel: certLevel,
        programmeId,
        secondChoiceProgrammeId: secondChoiceProgrammeId || undefined,
        session: cmsSession,
        entryMode,
        firstName: personal.firstName.trim(),
        lastName: personal.lastName.trim(),
        middleName: personal.middleName.trim() || undefined,
        otherNames: personal.middleName.trim() || undefined,
        username: personal.username.trim() || undefined,
        password: personal.password || undefined,
        confirmPassword: personal.confirmPassword || undefined,
        gender: personal.gender,
        dob: personal.dob,
        age: Number(computeAgeFromDob(personal.dob)) || undefined,
        phone: personal.phone.trim(),
        email: personal.email.trim(),
        nationality: personal.nationality,
        country: personal.country,
        stateOfOrigin: personal.stateOfOrigin,
        lga: personal.lga,
        maritalStatus: personal.maritalStatus,
        religion: personal.religion,
        hasDisability: personal.hasDisability,
        disabilityDetails: personal.hasDisability ? personal.disabilityDetails : undefined,
        permanentHomeAddress: personal.permanentHomeAddress.trim(),
        residentialAddress: personal.residentialAddress.trim() || personal.permanentHomeAddress.trim(),
        previousSchoolAttended: personal.previousSchoolAttended.trim(),
        yearOfGraduation: personal.yearOfGraduation.trim(),
        howDidYouHearAboutUs: personal.howDidYouHearAboutUs.trim(),
        guardianName: personal.guardianName.trim(),
        guardianPhone: personal.guardianPhone.trim(),
        photoUrl: personal.photoUrl || user?.photoUrl || '',
        nextOfKin,
        academicDetails:
          certLevel === 'Basic'
            ? {
                highestQualification: basicQual.highestQualification,
                lastSchool: basicQual.lastSchool,
                yearCompleted: basicQual.yearCompleted,
                awaitingResult: basicQual.awaitingResult,
                awaitingExamType: basicQual.awaitingResult ? basicQual.awaitingExamType : undefined,
                awaitingExpectedYear: basicQual.awaitingResult ? basicQual.awaitingExpectedYear : undefined,
                firstSitting: basicQual.includeOptionalOLevel && !basicQual.awaitingResult ? firstFilled : undefined,
              }
            : certLevel === 'ND'
            ? {
                jambRegNumber: ndQual.jambRegNumber.trim(),
                jambYear: ndQual.jambYear.trim(),
                jambScore: Number(ndQual.jambScore),
                awaitingResult: ndQual.awaitingResult,
                awaitingExamType: ndQual.awaitingResult ? ndQual.awaitingExamType : undefined,
                awaitingExpectedYear: ndQual.awaitingResult ? ndQual.awaitingExpectedYear : undefined,
                firstSitting: !ndQual.awaitingResult ? firstFilled : undefined,
                secondSitting: !ndQual.awaitingResult ? secondFilled : undefined,
              }
            : {
                previousQualification: hndQual.previousQualification,
                previousInstitution: hndQual.previousInstitution.trim(),
                courseStudiedInNd: hndQual.courseStudiedInNd.trim(),
                yearOfGraduation: hndQual.yearOfGraduation.trim(),
                ndGrade: hndQual.ndGrade,
                ndCertificateNumber: hndQual.ndCertificateNumber.trim(),
                itOrganisationName: hndQual.itOrganisationName.trim(),
                itDuration: hndQual.itDuration.trim() || '1 Year',
                itCompletionYear: hndQual.itCompletionYear.trim(),
                jambRegNumber: hndQual.jambRegNumber.trim() || undefined,
                jambYear: hndQual.jambYear.trim() || undefined,
                jambScore: hndQual.jambScore ? Number(hndQual.jambScore) : undefined,
                awaitingResult: hndQual.awaitingResult,
                awaitingExamType: hndQual.awaitingResult ? hndQual.awaitingExamType : undefined,
                awaitingExpectedYear: hndQual.awaitingResult ? hndQual.awaitingExpectedYear : undefined,
                firstSitting: !hndQual.awaitingResult ? firstFilled : undefined,
                secondSitting: !hndQual.awaitingResult ? secondFilled : undefined,
              },
        oLevelResults: (firstFilled.subjects || []).map((s) => ({
          subject: s.subject,
          grade: s.grade,
          examNumber: firstFilled.examNumber,
          examType: firstFilled.examType,
        })),
        uploadedDocuments: uploadedDocsArray,
        paymentDetails: {
          feeAmount: applicationFeeAmount,
          paymentMethod: paymentInfo.paymentMethod,
          transactionReference: paymentInfo.transactionReference.trim(),
          proofDocumentId: receiptDoc?.id,
          proofDocumentUrl: receiptDoc?.url,
          paymentDate: paymentInfo.paymentDate,
        },
        declarationAccepted,
        applicantSignature: applicantSignature.trim(),
      };

      const res = await api.submitApplication(payload);
      if (res.success && res.application) {
        if (res.token && res.user) {
          updateSessionUser(res.token, res.user);
        }
        setMyApp(res.application);
        setShowApplicationForm(false);
        setSuccessMsg(
          pageContent?.applicationSuccessMessage ||
            `Application ${res.application.applicationNumber} submitted successfully!`
        );
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Submission failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleApplicantReuploadDoc = async (oldDoc: ApplicantDocument, file: File | undefined) => {
    if (!file || !myApp) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read file.'));
        reader.readAsDataURL(file);
      });
      const up = await api.uploadAdmissionDocument({
        fileName: file.name,
        label: oldDoc.label,
        mimeType: file.type || 'application/octet-stream',
        base64Data,
        configId: oldDoc.configId,
        configKey: oldDoc.configKey,
      });
      if (up.success && up.document) {
        const res = await api.reuploadAdmissionDocument(myApp.id, {
          replaceDocId: oldDoc.id,
          newDocument: up.document,
        });
        if (res.success && res.application) {
          setMyApp(res.application);
          setSuccessMsg(`Re-uploaded "${oldDoc.label}" for verification.`);
        }
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to re-upload document.');
    } finally {
      setLoading(false);
    }
  };

  const handleOpenFullProfile = async (app: AdmissionApplication) => {
    setProfileLoading(true);
    setErrorMsg(null);
    setProfileModalApp(app);
    try {
      const res = await api.getApplicationById(app.id);
      if (res.success && res.application) {
        setProfileModalApp(res.application);
      }
    } catch (err: any) {
      setErrorMsg(err.message || 'Unable to load full applicant profile.');
    } finally {
      setProfileLoading(false);
    }
  };

  const handleStaffVerifyDoc = async (
    appId: string,
    docId: string,
    verificationStatus: 'VERIFIED' | 'REJECTED'
  ) => {
    const reason = (docVerifyReason[docId] || '').trim();
    if (verificationStatus === 'REJECTED' && reason.length < 3) {
      setErrorMsg('Enter a short rejection reason next to the document before rejecting it.');
      return;
    }
    setDecisionSaving(true);
    try {
      const res = await api.verifyAdmissionDocument(appId, docId, {
        verificationStatus,
        rejectionReason: verificationStatus === 'REJECTED' ? reason : undefined,
      });
      if (res.success && res.application) {
        setProfileModalApp(res.application);
        setAllApps((prev) => prev.map((a) => (a.id === appId ? res.application : a)));
        setSuccessMsg(`Document marked ${verificationStatus}.`);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to verify document.');
    } finally {
      setDecisionSaving(false);
    }
  };

  const handleToggleUnlock = async (app: AdmissionApplication) => {
    setDecisionSaving(true);
    try {
      const next = !app.isUnlockedForEdit;
      const res = await api.unlockApplication(app.id, next);
      if (res.success && res.application) {
        setProfileModalApp(res.application);
        setAllApps((prev) => prev.map((a) => (a.id === app.id ? res.application : a)));
        setSuccessMsg(
          next
            ? `Application ${app.applicationNumber} unlocked for applicant edits.`
            : `Application ${app.applicationNumber} locked.`
        );
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to toggle lock state.');
    } finally {
      setDecisionSaving(false);
    }
  };

  const handleOpenRejectModal = (app: AdmissionApplication) => {
    setRejectModalApp(app);
    setRejectComment((app.status === 'REJECTED' || app.status === 'NOT_ADMITTED') && app.screeningNotes ? app.screeningNotes : '');
    setErrorMsg(null);
  };

  const handleConfirmReject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectModalApp) return;
    const comment = rejectComment.trim();
    if (comment.length < 3) {
      setErrorMsg('A clear rejection reason / comment (at least 3 characters) is required.');
      return;
    }
    setDecisionSaving(true);
    setErrorMsg(null);
    try {
      const res = await api.reviewApplication(rejectModalApp.id, {
        status: 'NOT_ADMITTED',
        screeningNotes: comment,
      });
      if (res.success) {
        const updatedApp = res.application;
        setSuccessMsg(`Application ${updatedApp.applicationNumber} marked NOT_ADMITTED.`);
        setRejectModalApp(null);
        setRejectComment('');
        setSelectedApp(null);
        if (profileModalApp?.id === updatedApp.id) setProfileModalApp(updatedApp);
        await loadData();
      }
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to record decision');
    } finally {
      setDecisionSaving(false);
    }
  };

  const handleDecisionSubmit = async (appId: string) => {
    const trimmedNotes = screeningNotes.trim();
    if ((decisionStatus === 'REJECTED' || decisionStatus === 'NOT_ADMITTED') && trimmedNotes.length < 3) {
      setErrorMsg('Please enter a mandatory reason / comment before declining an application.');
      return;
    }
    setDecisionSaving(true);
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await api.reviewApplication(appId, {
        status: decisionStatus,
        screeningNotes: trimmedNotes || 'Candidate screened against institutional criteria.',
      });
      if (res.success) {
        const updatedApp = res.application;
        setSuccessMsg(
          `Decision '${decisionStatus}' recorded for application ${updatedApp.applicationNumber}${updatedApp.admittedMatricNumber ? ` · Matric No: ${updatedApp.admittedMatricNumber}` : ''}.`
        );
        setSelectedApp(null);
        if (profileModalApp?.id === updatedApp.id) setProfileModalApp(updatedApp);
        await loadData();
      }
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to record decision');
    } finally {
      setDecisionSaving(false);
      setLoading(false);
    }
  };

  const handleAcceptOffer = async (appId: string) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await api.acceptOffer(appId);
      if (res.success) {
        if (res.token && res.user) updateSessionUser(res.token, res.user);
        setSuccessMsg(
          `Congratulations! Offer accepted & account migrated to Student (${res.student?.matricNumber || ''}).`
        );
        setTimeout(() => onGoToStudentWorkspace(), 900);
      }
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to accept offer');
    } finally {
      setLoading(false);
    }
  };

  const handleDeclineOffer = async (appId: string) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await api.declineOffer(appId);
      if (res.success && res.application) {
        setMyApp(res.application);
        setSuccessMsg('You have declined the admission offer.');
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to decline offer.');
    } finally {
      setLoading(false);
    }
  };

  const handlePayAcceptanceFee = async (appId: string) => {
    if (!acceptanceRef.trim()) {
      setErrorMsg('Enter your Acceptance Fee transaction reference / teller number.');
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await api.payApplicationAcceptanceFee(appId, {
        paymentMethod: acceptanceMethod,
        transactionReference: acceptanceRef.trim(),
      });
      if (res.success) {
        if (res.token && res.user) updateSessionUser(res.token, res.user);
        setMyApp(res.application);
        setSuccessMsg('Acceptance fee verified! Student Portal access unlocked.');
        setTimeout(() => onGoToStudentWorkspace(), 900);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to record acceptance fee.');
    } finally {
      setLoading(false);
    }
  };

  const handleStaffMigrateStudent = async (appId: string) => {
    setLoading(true);
    try {
      const res = await api.migrateApplicantToStudent(appId);
      if (res.success) {
        setSuccessMsg(`Applicant migrated to live Student account (${res.student?.matricNumber}).`);
        loadData();
      }
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to migrate applicant');
    } finally {
      setLoading(false);
    }
  };

  const filteredApps = allApps.filter((app) => {
    if (appStatusFilter && app.status !== appStatusFilter) return false;
    if (appProgrammeFilter && app.programmeId !== appProgrammeFilter) return false;
    if (appCertFilter && String(app.certificationLevel || '').toUpperCase() !== appCertFilter) return false;
    const progName = programmes.find((p) => p.id === app.programmeId)?.name || '';
    return matchesWildcard(
      appWildcard,
      app.applicationNumber,
      app.firstName,
      app.lastName,
      app.email,
      app.stateOfOrigin,
      app.status,
      app.admittedMatricNumber,
      progName
    );
  });

  const renderStatusBadge = (status: string) => {
    const cls =
      status === 'ADMITTED' || status === 'OFFERED'
        ? 'bg-emerald-100 text-emerald-800'
        : status === 'ACCEPTED'
        ? 'bg-emerald-200 text-emerald-950'
        : status === 'WAITLISTED'
        ? 'bg-amber-100 text-amber-900'
        : status === 'NOT_ADMITTED' || status === 'REJECTED'
        ? 'bg-red-100 text-red-800'
        : 'bg-blue-100 text-blue-800';
    return <span className={`px-2.5 py-0.5 font-bold rounded-full text-[11px] ${cls}`}>{status}</span>;
  };

  const renderSittingEditor = (
    title: string,
    sitting: OLevelSitting,
    onChange: (next: OLevelSitting) => void
  ) => (
    <div className="space-y-3 bg-slate-50 dark:bg-slate-800/40 p-4 rounded-xl border border-slate-200 dark:border-slate-700">
      <div className="font-bold text-xs text-emerald-900 dark:text-emerald-400">{title}</div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div>
          <label className="block text-[11px] font-semibold text-slate-600 mb-1">Exam Name *</label>
          <input
            type="text"
            value={sitting.examName}
            onChange={(e) => onChange({ ...sitting, examName: e.target.value })}
            placeholder="e.g. SSCE May/June"
            className="w-full p-2 border border-slate-300 rounded-lg text-xs bg-white"
          />
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-600 mb-1">Exam Type *</label>
          <select
            value={sitting.examType}
            onChange={(e) => onChange({ ...sitting, examType: e.target.value as any })}
            className="w-full p-2 border border-slate-300 rounded-lg text-xs bg-white"
          >
            <option value="WAEC">WAEC</option>
            <option value="NECO">NECO</option>
            <option value="GCE">GCE</option>
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-600 mb-1">Exam Number *</label>
          <input
            type="text"
            value={sitting.examNumber}
            onChange={(e) => onChange({ ...sitting, examNumber: e.target.value })}
            placeholder="e.g. 4251098211"
            className="w-full p-2 border border-slate-300 rounded-lg text-xs font-mono bg-white"
          />
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-600 mb-1">Exam Year</label>
          <input
            type="text"
            value={sitting.examYear || ''}
            onChange={(e) => onChange({ ...sitting, examYear: e.target.value })}
            placeholder="2025"
            className="w-full p-2 border border-slate-300 rounded-lg text-xs font-mono bg-white"
          />
        </div>
      </div>

      <div className="space-y-2 pt-1">
        <div className="grid grid-cols-12 gap-2 text-[11px] font-bold text-slate-600">
          <span className="col-span-7">Subject</span>
          <span className="col-span-4">Grade</span>
          <span className="col-span-1"></span>
        </div>
        {sitting.subjects.map((row, idx) => (
          <div key={idx} className="grid grid-cols-12 gap-2 items-center">
            <select
              value={row.subject}
              onChange={(e) => {
                const next = [...sitting.subjects];
                next[idx] = { ...next[idx], subject: e.target.value };
                onChange({ ...sitting, subjects: next });
              }}
              className="col-span-7 p-2 bg-white border border-slate-300 rounded text-xs"
            >
              <option value="">Select Subject</option>
              {OLEVEL_SUBJECTS.map((subj) => (
                <option key={subj} value={subj}>{subj}</option>
              ))}
            </select>
            <select
              value={row.grade}
              onChange={(e) => {
                const next = [...sitting.subjects];
                next[idx] = { ...next[idx], grade: e.target.value };
                onChange({ ...sitting, subjects: next });
              }}
              className="col-span-4 p-2 bg-white border border-slate-300 rounded text-xs font-mono font-bold"
            >
              {OLEVEL_GRADES.map((g) => (
                <option key={g} value={g}>{g}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => {
                if (sitting.subjects.length <= 4) return;
                onChange({ ...sitting, subjects: sitting.subjects.filter((_, i) => i !== idx) });
              }}
              disabled={sitting.subjects.length <= 4}
              className="col-span-1 text-red-600 font-bold disabled:text-slate-300 cursor-pointer"
            >
              ×
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={() => onChange({ ...sitting, subjects: [...sitting.subjects, { subject: '', grade: 'C6' }] })}
          className="px-3 py-1.5 rounded-lg bg-white border border-emerald-700 text-emerald-800 text-[11px] font-bold hover:bg-emerald-50 cursor-pointer"
        >
          + Add Subject
        </button>
      </div>
    </div>
  );

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
      {/* Header */}
      <div className="border-b border-slate-200 pb-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <span className="text-xs font-bold uppercase tracking-wider text-emerald-800">
            Admissions Registry · {cmsSession} Session
          </span>
          <h1 className="text-2xl font-bold text-slate-900 mt-0.5">
            {isStaff
              ? 'Admissions Committee Screening Portal'
              : `${cmsSession} Online Admission & Screening`}
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Official Basic Certificate, National Diploma (ND), and Higher National Diploma (HND) Admissions — Iguoriakhi.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isStaff && !user && (
            <button
              type="button"
              onClick={onOpenLoginModal}
              className="px-4 py-2 bg-white border border-emerald-800 text-emerald-800 hover:bg-emerald-50 font-bold text-xs rounded-lg cursor-pointer"
            >
              Existing Applicant? Sign In
            </button>
          )}
          {myApp && (
            <button
              type="button"
              onClick={() =>
                onOpenPrintModal('APPLICATION_SLIP', {
                  ...myApp,
                  programmeName: programmes.find((p) => p.id === myApp.programmeId)?.name,
                })
              }
              className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold text-xs rounded-lg flex items-center gap-1.5 transition cursor-pointer"
            >
              <Printer className="w-4 h-4" /> Print Application Slip
            </button>
          )}
        </div>
      </div>

      {successMsg && (
        <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-800 flex items-center justify-between">
          <span>{successMsg}</span>
          <button onClick={() => setSuccessMsg(null)} className="font-bold text-emerald-600 cursor-pointer">✕</button>
        </div>
      )}

      {errorMsg && (
        <div className="p-4 bg-red-50 border border-red-200 rounded-xl text-xs text-red-800 flex items-center justify-between">
          <span>{errorMsg}</span>
          <button onClick={() => setErrorMsg(null)} className="font-bold text-red-600 cursor-pointer">✕</button>
        </div>
      )}

      {/* ==================== STAFF SCREENING REGISTER ==================== */}
      {isStaff && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs overflow-hidden space-y-4 p-6">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">Submitted Applicant Register</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Verify supporting documents, unlock applications when corrections are needed, and publish admission decisions.
              </p>
            </div>
            <span className="px-3 py-1 bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 text-xs font-bold rounded-lg">
              Total Applicants: {allApps.length}
            </span>
          </div>

          <WildcardFilterBar
            query={appWildcard}
            onQueryChange={setAppWildcard}
            placeholder="Wildcard filter applicants (*Name*, ECANR/2026/*, *Edo*)..."
            totalCount={allApps.length}
            filteredCount={filteredApps.length}
            facets={[
              {
                key: 'cert',
                label: 'Level',
                value: appCertFilter,
                onChange: setAppCertFilter,
                options: [
                  { value: 'BASIC', label: 'Basic Certificate' },
                  { value: 'ND', label: 'ND' },
                  { value: 'HND', label: 'HND' },
                ],
              },
              {
                key: 'status',
                label: 'Status',
                value: appStatusFilter,
                onChange: setAppStatusFilter,
                options: ['PENDING', 'ADMITTED', 'WAITLISTED', 'NOT_ADMITTED', 'SUBMITTED', 'UNDER_REVIEW', 'OFFERED', 'ACCEPTED', 'REJECTED'].map((s) => ({
                  value: s,
                  label: s,
                })),
              },
              {
                key: 'prog',
                label: 'Programme',
                value: appProgrammeFilter,
                onChange: setAppProgrammeFilter,
                options: programmes.map((p) => ({ value: p.id, label: p.name })),
              },
            ]}
          />

          <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 uppercase font-bold text-[11px]">
                <tr>
                  <th className="p-3">Ref Number</th>
                  <th className="p-3">Applicant</th>
                  <th className="p-3">Level / Programme</th>
                  <th className="p-3">Flags &amp; Docs</th>
                  <th className="p-3">Status</th>
                  <th className="p-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {filteredApps.map((app) => (
                  <tr key={app.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/60">
                    <td className="p-3 font-mono font-bold text-emerald-900 dark:text-emerald-400">
                      <div>{app.applicationNumber}</div>
                      {app.admittedMatricNumber && (
                        <div className="text-[10px] text-amber-700">{app.admittedMatricNumber}</div>
                      )}
                    </td>
                    <td className="p-3 font-semibold text-slate-900 dark:text-white uppercase">
                      <div className="flex items-center gap-2">
                        {app.photoUrl && (
                          <img src={app.photoUrl} alt={app.firstName} className="w-7 h-7 rounded-md object-cover border border-slate-300" />
                        )}
                        <span>{app.firstName} {app.lastName}</span>
                      </div>
                    </td>
                    <td className="p-3 text-slate-700 dark:text-slate-300">
                      <div className="font-bold text-[10px] uppercase text-emerald-800">
                        {app.certificationLevel || 'ND'} · {app.entryMode || 'Full-Time'}
                      </div>
                      <div>{programmes.find((p) => p.id === app.programmeId)?.name || app.programmeName || 'Programme'}</div>
                    </td>
                    <td className="p-3 space-y-1">
                      <span className="text-[11px] bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded text-slate-700 dark:text-slate-300 font-mono">
                        {(app.uploadedDocuments || []).length} Docs
                      </span>
                      {Array.isArray(app.flags) && app.flags.length > 0 && (
                        <div className="text-[10px] font-bold text-amber-700">{app.flags.join(' · ')}</div>
                      )}
                    </td>
                    <td className="p-3">{renderStatusBadge(app.status)}</td>
                    <td className="p-3 text-right space-x-1.5 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => void handleOpenFullProfile(app)}
                        className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 font-semibold rounded cursor-pointer text-xs inline-flex items-center gap-1"
                      >
                        <Eye className="w-3 h-3" /> Full Profile
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedApp(app);
                          setDecisionStatus(app.status === 'REJECTED' || app.status === 'NOT_ADMITTED' ? 'NOT_ADMITTED' : 'ADMITTED');
                          setScreeningNotes(app.screeningNotes || '');
                        }}
                        className="px-2.5 py-1 bg-emerald-800 hover:bg-emerald-900 text-white font-semibold rounded cursor-pointer text-xs"
                      >
                        Decide
                      </button>
                      {app.status !== 'ACCEPTED' && app.status !== 'REJECTED' && app.status !== 'NOT_ADMITTED' && (
                        <button
                          type="button"
                          onClick={() => handleOpenRejectModal(app)}
                          className="px-2.5 py-1 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 font-semibold rounded cursor-pointer text-xs inline-flex items-center gap-1"
                        >
                          <XCircle className="w-3 h-3" /> Decline
                        </button>
                      )}
                      {(app.status === 'ADMITTED' || app.status === 'OFFERED') && (
                        <button
                          type="button"
                          onClick={() => void handleStaffMigrateStudent(app.id)}
                          className="px-2.5 py-1 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold rounded cursor-pointer text-xs inline-flex items-center gap-1"
                        >
                          <UserCheck className="w-3 h-3" /> Migrate
                        </button>
                      )}
                      {user?.role === 'SUPER_ADMIN' && app.userId && app.userId !== user.id && (
                        <button
                          type="button"
                          onClick={() => void actAsUser(app.userId)}
                          className="px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 font-semibold rounded cursor-pointer text-xs inline-flex items-center gap-1"
                        >
                          Act As
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Decision Modal */}
          {selectedApp && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
              <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-xl w-full p-6 space-y-4 border border-slate-200 dark:border-slate-800 shadow-2xl">
                <div className="flex justify-between items-start border-b border-slate-100 dark:border-slate-800 pb-3">
                  <div>
                    <h3 className="font-bold text-slate-900 dark:text-white text-base">
                      Screening Decision: {selectedApp.applicationNumber}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 uppercase">
                      {selectedApp.firstName} {selectedApp.lastName} · {selectedApp.certificationLevel || 'ND'} · {selectedApp.stateOfOrigin} ({selectedApp.lga})
                    </p>
                  </div>
                  <button onClick={() => setSelectedApp(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer">✕</button>
                </div>

                <div className="space-y-3 text-xs">
                  {selectedApp.academicDetails?.jambScore && (
                    <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900">
                      JAMB Score: <strong>{selectedApp.academicDetails.jambScore}</strong> ({selectedApp.academicDetails.jambRegNumber})
                    </div>
                  )}
                  {Array.isArray(selectedApp.flags) && selectedApp.flags.length > 0 && (
                    <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-300 text-amber-900 font-bold">
                      Flags: {selectedApp.flags.join(' · ')}
                    </div>
                  )}
                  <div>
                    <label className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase block mb-1">
                      Admission Decision
                    </label>
                    <select
                      value={decisionStatus}
                      onChange={(e: any) => setDecisionStatus(e.target.value)}
                      className="w-full text-xs p-2.5 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg"
                    >
                      <option value="ADMITTED">Admit Candidate (ADMITTED — Generates Matric No &amp; Admission Letter)</option>
                      <option value="OFFERED">Offer Provisional Admission (OFFERED)</option>
                      <option value="WAITLISTED">Place on Waitlist (WAITLISTED)</option>
                      <option value="UNDER_REVIEW">Place Under Review (UNDER_REVIEW)</option>
                      <option value="PENDING">Reset to Pending (PENDING)</option>
                      <option value="NOT_ADMITTED">Not Admitted (NOT_ADMITTED)</option>
                    </select>
                  </div>

                  <div>
                    <label className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase block mb-1">
                      Screening Notes &amp; Comments {(decisionStatus === 'REJECTED' || decisionStatus === 'NOT_ADMITTED') ? '*' : ''}
                    </label>
                    <textarea
                      rows={3}
                      value={screeningNotes}
                      onChange={(e) => setScreeningNotes(e.target.value)}
                      placeholder="Enter official screening note or reason..."
                      className="w-full text-xs p-2.5 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg"
                    />
                  </div>
                </div>

                <div className="flex justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={() => setSelectedApp(null)}
                    disabled={decisionSaving}
                    className="px-4 py-2 text-xs bg-slate-100 dark:bg-slate-800 text-slate-700 rounded-lg font-semibold cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={decisionSaving}
                    onClick={() => handleDecisionSubmit(selectedApp.id)}
                    className="px-4 py-2 text-xs font-semibold rounded-lg bg-emerald-800 hover:bg-emerald-900 text-white cursor-pointer disabled:opacity-50"
                  >
                    {decisionSaving ? 'Saving...' : 'Confirm & Publish Decision'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Full Profile Modal (with Per-Doc Verification & Lock/Unlock) */}
          {profileModalApp && (
            <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/70 p-4" role="dialog" aria-modal="true">
              <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-4xl w-full max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden border border-slate-200 dark:border-slate-800 shadow-2xl">
                <div className="shrink-0 flex flex-wrap justify-between items-start gap-4 p-5 border-b border-slate-200 dark:border-slate-800">
                  <div className="flex items-center gap-4">
                    <div className="w-16 h-20 rounded-xl border-2 border-emerald-700 bg-slate-100 overflow-hidden flex items-center justify-center shrink-0">
                      {profileModalApp.photoUrl ? (
                        <img src={profileModalApp.photoUrl} alt={profileModalApp.firstName} className="w-full h-full object-cover" />
                      ) : (
                        <span className="text-[10px] text-slate-400">No Photo</span>
                      )}
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-bold text-emerald-800">{profileModalApp.applicationNumber}</span>
                        {renderStatusBadge(profileModalApp.status)}
                        {profileModalApp.admittedMatricNumber && (
                          <span className="font-mono text-xs px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-bold">
                            {profileModalApp.admittedMatricNumber}
                          </span>
                        )}
                      </div>
                      <h3 className="text-lg font-black text-slate-900 dark:text-white uppercase mt-0.5">
                        {profileModalApp.firstName} {profileModalApp.middleName || profileModalApp.otherNames || ''} {profileModalApp.lastName}
                      </h3>
                      <p className="text-xs text-slate-500">
                        {profileModalApp.certificationLevel || 'ND'} · {profileModalApp.programmeName || programmes.find((p) => p.id === profileModalApp.programmeId)?.name} · {profileModalApp.entryMode || 'Full-Time'}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {(user?.role === 'SUPER_ADMIN' || user?.role === 'INSTITUTION_ADMIN' || user?.role === 'REGISTRAR') && (
                      <button
                        type="button"
                        onClick={() => void handleToggleUnlock(profileModalApp)}
                        disabled={decisionSaving}
                        className="px-3 py-1.5 rounded-lg border border-amber-300 bg-amber-50 text-amber-900 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                      >
                        {profileModalApp.isUnlockedForEdit ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                        {profileModalApp.isUnlockedForEdit ? 'Lock Edits' : 'Unlock Edits'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setProfileModalApp(null)}
                      className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold cursor-pointer"
                    >
                      ✕ Close
                    </button>
                  </div>
                </div>

                <div className="flex-1 min-h-0 p-5 overflow-y-auto space-y-5 text-xs">
                  {profileLoading && <div className="p-3 rounded-lg bg-slate-50 font-semibold">Loading applicant dossier...</div>}

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="rounded-xl border border-slate-200 p-4 space-y-1.5 bg-slate-50/50">
                      <h4 className="font-black uppercase text-[11px] text-emerald-800">Personal &amp; Contact Details</h4>
                      <p><strong>Email:</strong> {profileModalApp.email}</p>
                      <p><strong>Phone:</strong> {profileModalApp.phone}</p>
                      <p><strong>Gender / DOB:</strong> {profileModalApp.gender} · {profileModalApp.dob}</p>
                      <p><strong>Origin:</strong> {profileModalApp.nationality || 'Nigerian'} · {profileModalApp.stateOfOrigin} ({profileModalApp.lga})</p>
                      <p><strong>Address:</strong> {profileModalApp.permanentHomeAddress || profileModalApp.residentialAddress}</p>
                    </div>

                    <div className="rounded-xl border border-slate-200 p-4 space-y-1.5 bg-slate-50/50">
                      <h4 className="font-black uppercase text-[11px] text-emerald-800">Next of Kin &amp; Payment</h4>
                      {profileModalApp.nextOfKin ? (
                        typeof profileModalApp.nextOfKin === 'string' ? (
                          <p><strong>NOK:</strong> {profileModalApp.nextOfKin}</p>
                        ) : (
                          <>
                            <p><strong>NOK:</strong> {profileModalApp.nextOfKin.firstName} {profileModalApp.nextOfKin.lastName} ({profileModalApp.nextOfKin.relationship})</p>
                            <p><strong>NOK Phone / Email:</strong> {profileModalApp.nextOfKin.phone} {profileModalApp.nextOfKin.email || ''}</p>
                            <p><strong>NOK Address:</strong> {profileModalApp.nextOfKin.address}</p>
                          </>
                        )
                      ) : (
                        <p className="text-slate-500">Legacy application (no separate NOK block).</p>
                      )}
                      {profileModalApp.paymentDetails && (
                        <p className="pt-1 border-t border-slate-200">
                          <strong>Fee Paid:</strong> ₦{Number(profileModalApp.paymentDetails.feeAmount ?? profileModalApp.paymentDetails.feeAmountSnapshot ?? 0).toLocaleString('en-NG')} ({profileModalApp.paymentDetails.paymentMethod} · Ref: {profileModalApp.paymentDetails.transactionReference})
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Supporting Documents with Verify / Reject */}
                  <div className="rounded-xl border border-slate-200 p-4 space-y-2.5">
                    <h4 className="font-black uppercase text-[11px] text-emerald-800">Supporting Documents Verification</h4>
                    {(profileModalApp.uploadedDocuments || []).length === 0 ? (
                      <p className="text-slate-500">No documents uploaded.</p>
                    ) : (
                      <div className="space-y-2">
                        {profileModalApp.uploadedDocuments!.map((doc) => (
                          <div key={doc.id} className="p-3 rounded-lg border border-slate-200 bg-slate-50 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div>
                                <div className="font-bold text-slate-900">
                                  {doc.label}{' '}
                                  <span
                                    className={`ml-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                      doc.verificationStatus === 'VERIFIED'
                                        ? 'bg-emerald-100 text-emerald-800'
                                        : doc.verificationStatus === 'REJECTED'
                                        ? 'bg-red-100 text-red-800'
                                        : 'bg-amber-100 text-amber-800'
                                    }`}
                                  >
                                    {doc.verificationStatus || 'PENDING'}
                                  </span>
                                </div>
                                <div className="text-[11px] text-slate-500">{doc.fileName}</div>
                                {doc.rejectionReason && (
                                  <div className="text-[11px] text-red-700 font-semibold">Reason: {doc.rejectionReason}</div>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={docDownloadBusyId === doc.id}
                                  onClick={() => void handleProtectedDocAction(doc, 'view')}
                                  className="px-2.5 py-1 rounded border border-slate-300 bg-white text-slate-700 font-semibold cursor-pointer"
                                >
                                  <Eye className="w-3 h-3 inline mr-1" /> View
                                </button>
                                <button
                                  type="button"
                                  disabled={docDownloadBusyId === doc.id}
                                  onClick={() => void handleProtectedDocAction(doc, 'download')}
                                  className="px-2.5 py-1 rounded bg-slate-800 text-white font-semibold cursor-pointer"
                                >
                                  <Download className="w-3 h-3 inline mr-1" /> Download
                                </button>
                                <button
                                  type="button"
                                  disabled={decisionSaving}
                                  onClick={() => void handleStaffVerifyDoc(profileModalApp.id, doc.id, 'VERIFIED')}
                                  className="px-2.5 py-1 rounded bg-emerald-700 hover:bg-emerald-800 text-white font-semibold cursor-pointer"
                                >
                                  Verify
                                </button>
                              </div>
                            </div>
                            <div className="flex items-center gap-2">
                              <input
                                type="text"
                                value={docVerifyReason[doc.id] || ''}
                                onChange={(e) => setDocVerifyReason((prev) => ({ ...prev, [doc.id]: e.target.value }))}
                                placeholder="Rejection reason (required only if rejecting this document)..."
                                className="flex-1 p-1.5 rounded border border-slate-300 bg-white text-[11px]"
                              />
                              <button
                                type="button"
                                disabled={decisionSaving}
                                onClick={() => void handleStaffVerifyDoc(profileModalApp.id, doc.id, 'REJECTED')}
                                className="px-2.5 py-1 rounded bg-red-600 hover:bg-red-700 text-white font-semibold text-[11px] cursor-pointer"
                              >
                                Reject Doc
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Screening History */}
                  <div className="rounded-xl border border-slate-200 p-4 space-y-2">
                    <h4 className="font-black uppercase text-[11px] text-emerald-800 flex items-center gap-1.5">
                      <History className="w-3.5 h-3.5" /> Screening History
                    </h4>
                    {(profileModalApp.screeningHistory || []).map((entry, idx) => (
                      <div key={idx} className="p-2 rounded bg-slate-50 border border-slate-200 flex justify-between">
                        <div><strong>{entry.status}</strong> · {entry.actorEmail || entry.actorRole} {entry.notes ? `— ${entry.notes}` : ''}</div>
                        <span className="font-mono text-[11px] text-slate-500">{entry.timestamp ? new Date(entry.timestamp).toLocaleString('en-GB') : ''}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="shrink-0 p-4 border-t border-slate-200 flex justify-end gap-2 bg-slate-50">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedApp(profileModalApp);
                      setDecisionStatus('ADMITTED');
                      setScreeningNotes(profileModalApp.screeningNotes || '');
                    }}
                    className="px-4 py-2 rounded-lg bg-emerald-800 text-white text-xs font-bold cursor-pointer"
                  >
                    Screen &amp; Decide
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Reject Modal */}
          {rejectModalApp && (
            <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/70 p-4" role="dialog" aria-modal="true">
              <form onSubmit={handleConfirmReject} className="bg-white rounded-2xl max-w-lg w-full p-6 space-y-4 border border-red-200 shadow-2xl text-xs">
                <div className="flex items-start justify-between border-b pb-3">
                  <div>
                    <h3 className="text-base font-black text-slate-900">Decline Admission Application</h3>
                    <p className="text-slate-500">Ref: {rejectModalApp.applicationNumber}</p>
                  </div>
                  <button type="button" onClick={() => setRejectModalApp(null)} className="text-slate-400 cursor-pointer">✕</button>
                </div>
                <textarea
                  required
                  rows={4}
                  value={rejectComment}
                  onChange={(e) => setRejectComment(e.target.value)}
                  placeholder="Specify clear academic or documentary reason..."
                  className="w-full p-2.5 rounded-xl border border-slate-300"
                />
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setRejectModalApp(null)} className="px-4 py-2 rounded-lg border font-bold cursor-pointer">Cancel</button>
                  <button type="submit" disabled={decisionSaving} className="px-4 py-2 rounded-lg bg-red-700 text-white font-bold cursor-pointer">
                    Confirm Decline
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      )}

      {/* ==================== APPLICANT / GUEST VIEW ==================== */}
      {!isStaff && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* Status Tracker Column */}
          <div className="lg:col-span-1 space-y-4">
            <div className="bg-white rounded-2xl p-6 border border-slate-200 shadow-xs space-y-4">
              <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <FileText className="w-4 h-4 text-emerald-800" /> Application Status
              </h2>

              {myApp ? (
                <div className="space-y-4">
                  <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2 text-xs">
                    <div className="flex justify-between">
                      <span className="text-slate-500">Application ID:</span>
                      <span className="font-mono font-bold text-emerald-900">{myApp.applicationNumber}</span>
                    </div>
                    {myApp.admittedMatricNumber && (
                      <div className="flex justify-between">
                        <span className="text-slate-500">Matric No:</span>
                        <span className="font-mono font-bold text-amber-800">{myApp.admittedMatricNumber}</span>
                      </div>
                    )}
                    <div className="flex justify-between">
                      <span className="text-slate-500">Applicant:</span>
                      <span className="font-semibold uppercase">{myApp.firstName} {myApp.lastName}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Level / Mode:</span>
                      <span className="font-semibold">{myApp.certificationLevel || 'ND'} · {myApp.entryMode || 'Full-Time'}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Programme:</span>
                      <span className="font-semibold text-right">
                        {programmes.find((p) => p.id === myApp.programmeId)?.name || myApp.programmeName}
                      </span>
                    </div>
                    <div className="flex justify-between items-center pt-2 border-t border-slate-200">
                      <span className="text-slate-500 font-semibold">Status:</span>
                      {renderStatusBadge(myApp.status)}
                    </div>
                    {myApp.screeningNotes && (
                      <p className="text-[11px] text-slate-600 pt-1 border-t border-slate-200">
                        <strong>Officer Note:</strong> {myApp.screeningNotes}
                      </p>
                    )}

                    {Array.isArray(myApp.uploadedDocuments) && myApp.uploadedDocuments.length > 0 && (
                      <div className="pt-2 border-t border-slate-200 space-y-1.5">
                        <span className="text-[11px] font-bold text-slate-700 block">
                          Documents ({myApp.uploadedDocuments.length})
                        </span>
                        <div className="space-y-1.5">
                          {myApp.uploadedDocuments.map((doc) => (
                            <div key={doc.id} className="bg-white px-2.5 py-2 rounded border border-slate-200 space-y-1 text-[11px]">
                              <div className="flex items-center justify-between gap-2">
                                <span className="truncate font-semibold text-slate-800">{doc.label || doc.fileName}</span>
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                    doc.verificationStatus === 'VERIFIED'
                                      ? 'bg-emerald-100 text-emerald-800'
                                      : doc.verificationStatus === 'REJECTED'
                                      ? 'bg-red-100 text-red-800'
                                      : 'bg-slate-100 text-slate-600'
                                  }`}
                                >
                                  {doc.verificationStatus || 'PENDING'}
                                </span>
                              </div>
                              {doc.verificationStatus === 'REJECTED' && (
                                <div className="space-y-1">
                                  <p className="text-red-700">{doc.rejectionReason || 'Rejected — please re-upload clear scan.'}</p>
                                  <label className="inline-flex items-center gap-1 px-2 py-1 rounded bg-red-700 text-white font-bold cursor-pointer">
                                    <Upload className="w-3 h-3" /> Re-upload File
                                    <input
                                      type="file"
                                      accept=".pdf,.jpg,.jpeg,.png"
                                      onChange={(e) => {
                                        const f = e.target.files?.[0];
                                        e.target.value = '';
                                        void handleApplicantReuploadDoc(doc, f);
                                      }}
                                      className="hidden"
                                    />
                                  </label>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {(myApp.status === 'ADMITTED' || myApp.status === 'OFFERED') && (
                    <div className="p-4 bg-emerald-50 border border-emerald-300 rounded-xl space-y-3">
                      <div className="flex items-center gap-2 text-emerald-900 font-bold text-sm">
                        <Award className="w-5 h-5 text-amber-600" /> Admission Offered!
                      </div>
                      <p className="text-xs text-slate-600">
                        Matriculation Number: <strong className="font-mono text-emerald-900">{myApp.admittedMatricNumber || 'Assigned'}</strong>
                      </p>

                      <button
                        type="button"
                        onClick={() => onOpenPrintModal('ADMISSION_LETTER', { ...myApp, programmeName: programmes.find((p) => p.id === myApp.programmeId)?.name })}
                        className="w-full py-2 bg-white hover:bg-slate-50 text-emerald-800 font-bold text-xs rounded-lg border border-emerald-300 flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <Printer className="w-4 h-4" /> View / Print Admission Letter
                      </button>

                      {myApp.offerResponse !== 'DECLINED' && (
                        <div className="space-y-2 pt-1 border-t border-emerald-200">
                          <div className="text-[11px] font-bold text-emerald-950">
                            Acceptance Fee: ₦{Number(settings?.acceptanceFee || 15000).toLocaleString('en-NG')} (Account: {settings?.bankName || 'Zenith Bank'} · {settings?.bankAccountNumber || '1229030737'})
                          </div>
                          <select
                            value={acceptanceMethod}
                            onChange={(e) => setAcceptanceMethod(e.target.value as any)}
                            className="w-full p-2 rounded border border-emerald-300 bg-white text-xs"
                          >
                            <option value="Bank Transfer">Bank Transfer</option>
                            <option value="POS / Bank Deposit">POS / Bank Deposit</option>
                            <option value="Online Card / Remita">Online Card / Remita</option>
                          </select>
                          <input
                            type="text"
                            value={acceptanceRef}
                            onChange={(e) => setAcceptanceRef(e.target.value)}
                            placeholder="Acceptance Fee Reference / Teller No..."
                            className="w-full p-2 rounded border border-emerald-300 bg-white text-xs font-mono"
                          />
                          <button
                            type="button"
                            disabled={loading}
                            onClick={() => void handlePayAcceptanceFee(myApp.id)}
                            className="w-full py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs rounded-lg cursor-pointer"
                          >
                            Pay Acceptance Fee &amp; Activate Student Portal
                          </button>
                          <div className="grid grid-cols-2 gap-2">
                            <button
                              type="button"
                              disabled={loading}
                              onClick={() => void handleAcceptOffer(myApp.id)}
                              className="py-2 bg-emerald-800 hover:bg-emerald-900 text-white font-bold text-xs rounded-lg cursor-pointer"
                            >
                              Accept Offer
                            </button>
                            <button
                              type="button"
                              disabled={loading}
                              onClick={() => void handleDeclineOffer(myApp.id)}
                              className="py-2 bg-white hover:bg-red-50 text-red-700 border border-red-200 font-bold text-xs rounded-lg cursor-pointer"
                            >
                              Decline Offer
                            </button>
                          </div>
                        </div>
                      )}
                      {myApp.offerResponse === 'DECLINED' && (
                        <p className="text-xs font-bold text-red-700">You declined this admission offer.</p>
                      )}
                    </div>
                  )}

                  {myApp.status === 'ACCEPTED' && (
                    <div className="p-4 bg-emerald-100 border border-emerald-300 rounded-xl space-y-2 text-xs text-emerald-900">
                      <div className="font-bold flex items-center gap-1">
                        <CheckCircle className="w-4 h-4" /> Admission Offer Accepted
                      </div>
                      <p>Your student profile is active.</p>
                      <button
                        onClick={onGoToStudentWorkspace}
                        className="w-full py-2 bg-emerald-800 text-white font-semibold rounded-lg mt-2 cursor-pointer"
                      >
                        Go to Student Workspace →
                      </button>
                    </div>
                  )}

                  {myApp.isUnlockedForEdit && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowApplicationForm(true);
                        setWizardStep(1);
                      }}
                      className="w-full py-2 bg-amber-500 text-slate-950 font-bold text-xs rounded-lg cursor-pointer"
                    >
                      Edit Unlocked Application
                    </button>
                  )}
                </div>
              ) : (
                <div className="text-center py-6 text-xs text-slate-500 space-y-3">
                  <span className="inline-block px-2.5 py-1 rounded-full bg-amber-100 text-amber-900 font-bold text-[11px]">
                    Not Submitted Yet
                  </span>
                  <p>Start your {cmsSession} application on the right. You can create your applicant login credentials directly in Step 2.</p>
                  {!showApplicationForm && (
                    <button
                      type="button"
                      onClick={() => setShowApplicationForm(true)}
                      className="w-full py-2.5 bg-emerald-800 hover:bg-emerald-900 text-white font-bold rounded-xl cursor-pointer"
                    >
                      Start Online Application Form
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="bg-amber-50 rounded-2xl p-4 border border-amber-200 text-xs text-amber-900 space-y-2">
              <span className="font-bold uppercase tracking-wider block">Admissions Fees ({cmsSession})</span>
              <div className="space-y-1">
                <div className="flex justify-between"><span>Basic Certificate:</span><strong>₦{Number(settings?.basicApplicationFee ?? 5000).toLocaleString('en-NG')}</strong></div>
                <div className="flex justify-between"><span>ND Programme:</span><strong>₦{Number(settings?.ndApplicationFee ?? 7500).toLocaleString('en-NG')}</strong></div>
                <div className="flex justify-between"><span>HND Programme:</span><strong>₦{Number(settings?.hndApplicationFee ?? 10000).toLocaleString('en-NG')}</strong></div>
                <div className="flex justify-between border-t border-amber-200 pt-1"><span>Acceptance Fee:</span><strong>₦{Number(settings?.acceptanceFee ?? 15000).toLocaleString('en-NG')}</strong></div>
              </div>
              <p className="text-[11px] pt-1">
                Bank: <strong>{settings?.bankName || 'Zenith Bank'}</strong> · Acct: <strong className="font-mono">{settings?.bankAccountNumber || '1229030737'}</strong>
              </p>
            </div>
          </div>

          {/* Programme Directory (when form is collapsed and no submitted app yet) */}
          {(!myApp || myApp.isUnlockedForEdit) && !showApplicationForm && (
            <div className="lg:col-span-2 space-y-5">
              <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-6 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <span className="text-xs font-bold uppercase tracking-wider text-emerald-800">
                    EDOCASTI Iguoriakhi · {cmsSession}
                  </span>
                  <h2 className="text-xl font-bold text-slate-900">Choose Your Programme &amp; Apply</h2>
                  <p className="text-xs text-slate-600 mt-1">
                    Browse our 24 accredited Basic Certificate, ND, and HND programmes or jump straight into the 7-step application form.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setShowApplicationForm(true);
                    setWizardStep(1);
                  }}
                  className="px-5 py-2.5 rounded-xl bg-emerald-800 hover:bg-emerald-900 text-white text-xs font-bold cursor-pointer"
                >
                  Open 7-Step Application Form →
                </button>
              </div>

              {(['Basic', 'ND', 'HND'] as CertificationLevel[]).map((lvl) => {
                const progs = programmes.filter(
                  (p) => p.isActive !== false && String(p.certificationLevel || p.qualification || '').toUpperCase() === lvl.toUpperCase()
                );
                if (progs.length === 0) return null;
                return (
                  <div key={lvl} className="space-y-3">
                    <h3 className="text-sm font-black uppercase tracking-wider text-emerald-900">
                      {lvl === 'Basic' ? 'Basic Certificate Programmes (1 Year, 2 Semesters)' : lvl === 'ND' ? 'National Diploma (ND) Programmes' : 'Higher National Diploma (HND) Programmes'} ({progs.length})
                    </h3>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {progs.map((programme) => (
                        <article key={programme.id} className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col gap-2">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <span className="text-[10px] font-bold uppercase text-emerald-800">{programme.code} · {programme.durationYears} {programme.durationYears === 1 ? 'Year' : 'Years'}</span>
                              <h4 className="text-sm font-bold text-slate-900">{programme.name}</h4>
                            </div>
                            <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 text-[10px] font-bold">{lvl}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setCertLevel(lvl);
                              setProgrammeId(programme.id);
                              setShowApplicationForm(true);
                              setWizardStep(1);
                              window.scrollTo({ top: 0, behavior: 'smooth' });
                            }}
                            className="mt-auto w-full rounded-lg bg-emerald-800 hover:bg-emerald-900 text-white font-bold text-xs py-2 cursor-pointer"
                          >
                            Apply for {programme.code}
                          </button>
                        </article>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* 7-STEP APPLICATION WIZARD */}
          {(!myApp || myApp.isUnlockedForEdit) && showApplicationForm && (
            <div className="lg:col-span-2">
              <div className="bg-white rounded-2xl p-6 sm:p-8 border border-slate-200 shadow-xs space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-emerald-800 uppercase tracking-wider">
                        Online Application Wizard ({cmsSession})
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 text-[10px] font-bold">
                        Not Submitted Yet
                      </span>
                    </div>
                    <h2 className="text-lg font-bold text-slate-900 mt-0.5">
                      {WIZARD_STEPS[wizardStep - 1]?.label}
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowApplicationForm(false)}
                    className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Browse Programmes
                  </button>
                </div>

                {/* Progress Stepper */}
                <div className="grid grid-cols-4 sm:grid-cols-7 gap-1.5 text-[11px]">
                  {WIZARD_STEPS.map((st) => (
                    <button
                      key={st.id}
                      type="button"
                      onClick={() => setWizardStep(st.id)}
                      className={`p-2 rounded-lg font-bold text-center transition cursor-pointer ${
                        wizardStep === st.id
                          ? 'bg-emerald-800 text-white shadow-xs'
                          : wizardStep > st.id
                          ? 'bg-emerald-100 text-emerald-900'
                          : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      {st.label}
                    </button>
                  ))}
                </div>

                <form onSubmit={handleSubmitApplication} className="space-y-6 text-xs">
                  {/* STEP 1: COURSE SELECTION */}
                  {wizardStep === 1 && (
                    <div className="space-y-4">
                      <div>
                        <label className="block font-bold text-slate-700 mb-1.5">Certification Level *</label>
                        <div className="grid grid-cols-3 gap-3">
                          {(['Basic', 'ND', 'HND'] as CertificationLevel[]).map((lvl) => (
                            <button
                              key={lvl}
                              type="button"
                              onClick={() => setCertLevel(lvl)}
                              className={`p-3 rounded-xl border-2 text-left transition cursor-pointer ${
                                certLevel === lvl
                                  ? 'border-emerald-800 bg-emerald-50 text-emerald-950'
                                  : 'border-slate-200 hover:border-slate-300'
                              }`}
                            >
                              <div className="font-black text-sm">{lvl === 'Basic' ? 'Basic Certificate' : lvl}</div>
                              <div className="text-[11px] text-slate-500">
                                {lvl === 'Basic' ? '1 Year (No JAMB)' : lvl === 'ND' ? '2 Years (JAMB ≥ ' + minJambScore + ')' : '2 Years (ND + 1Yr IT)'}
                              </div>
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                          <label className="block font-bold text-slate-700 mb-1">First Choice Course ({certLevel}) *</label>
                          <select
                            required
                            value={programmeId}
                            onChange={(e) => setProgrammeId(e.target.value)}
                            className="w-full p-2.5 border border-slate-300 rounded-lg bg-white"
                          >
                            {filteredProgrammesForLevel.map((p) => (
                              <option key={p.id} value={p.id}>{p.name} ({p.code})</option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="block font-bold text-slate-700 mb-1">Second Choice Course (Same {certLevel} Level)</label>
                          <select
                            value={secondChoiceProgrammeId}
                            onChange={(e) => setSecondChoiceProgrammeId(e.target.value)}
                            className="w-full p-2.5 border border-slate-300 rounded-lg bg-white"
                          >
                            <option value="">None Selected</option>
                            {filteredProgrammesForLevel
                              .filter((p) => p.id !== programmeId)
                              .map((p) => (
                                <option key={p.id} value={p.id}>{p.name} ({p.code})</option>
                              ))}
                          </select>
                        </div>

                        <div>
                          <label className="block font-bold text-slate-700 mb-1">Academic Session (CMS Locked)</label>
                          <input
                            type="text"
                            readOnly
                            value={cmsSession}
                            className="w-full p-2.5 border border-slate-200 rounded-lg bg-slate-100 font-bold"
                          />
                        </div>

                        <div>
                          <label className="block font-bold text-slate-700 mb-1">Entry Mode *</label>
                          <select
                            value={entryMode}
                            onChange={(e) => setEntryMode(e.target.value as any)}
                            className="w-full p-2.5 border border-slate-300 rounded-lg bg-white"
                          >
                            <option value="Full-Time">Full-Time</option>
                            <option value="Part-Time">Part-Time</option>
                          </select>
                        </div>
                      </div>

                      {selectedProgrammeObj && (
                        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-950 space-y-1">
                          <div className="text-[11px] font-bold uppercase text-emerald-800">
                            Academic Hierarchy: {selectedSchoolObj?.name || 'School'} › {selectedDepartmentObj?.name || 'Department'} › {selectedProgrammeObj.name}
                          </div>
                          <p className="text-[11px] text-slate-700">{selectedProgrammeObj.description}</p>
                        </div>
                      )}
                    </div>
                  )}

                  {/* STEP 2: PERSONAL DETAILS */}
                  {wizardStep === 2 && (
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center gap-4 p-3 rounded-xl bg-slate-50 border border-slate-200">
                        <div className="w-16 h-20 rounded-lg border-2 border-emerald-700 bg-white overflow-hidden flex items-center justify-center shrink-0">
                          {personal.photoUrl ? (
                            <img src={personal.photoUrl} alt="Passport" className="w-full h-full object-cover" />
                          ) : (
                            <span className="text-[10px] text-slate-400">No Photo</span>
                          )}
                        </div>
                        <div className="space-y-1 flex-1">
                          <div className="font-bold text-slate-800">Passport Photograph</div>
                          <p className="text-[11px] text-slate-500">White background JPG/PNG (max 2MB).</p>
                          <label className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-800 text-white font-semibold rounded-lg cursor-pointer">
                            <Upload className="w-3.5 h-3.5" /> Select Passport Photo
                            <input type="file" accept="image/*" onChange={handlePhotoUpload} className="hidden" />
                          </label>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <label className="block font-semibold mb-1">First Name *</label>
                          <input type="text" required value={personal.firstName} onChange={(e) => setPersonal({ ...personal, firstName: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg" />
                        </div>
                        <div>
                          <label className="block font-semibold mb-1">Middle Name</label>
                          <input type="text" value={personal.middleName} onChange={(e) => setPersonal({ ...personal, middleName: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg" />
                        </div>
                        <div>
                          <label className="block font-semibold mb-1">Last Name *</label>
                          <input type="text" required value={personal.lastName} onChange={(e) => setPersonal({ ...personal, lastName: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg" />
                        </div>
                      </div>

                      {!user && (
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3 rounded-xl bg-emerald-50/70 border border-emerald-200">
                          <div>
                            <label className="block font-semibold mb-1">Portal Username *</label>
                            <input type="text" required value={personal.username} onChange={(e) => setPersonal({ ...personal, username: e.target.value })} placeholder="e.g. osaze2026" className="w-full p-2.5 border border-slate-300 rounded-lg bg-white" />
                          </div>
                          <div>
                            <label className="block font-semibold mb-1">Password *</label>
                            <input type="password" required value={personal.password} onChange={(e) => setPersonal({ ...personal, password: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg bg-white" />
                          </div>
                          <div>
                            <label className="block font-semibold mb-1">Confirm Password *</label>
                            <input type="password" required value={personal.confirmPassword} onChange={(e) => setPersonal({ ...personal, confirmPassword: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg bg-white" />
                          </div>
                        </div>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <label className="block font-semibold mb-1">Gender *</label>
                          <select value={personal.gender} onChange={(e) => setPersonal({ ...personal, gender: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg bg-white">
                            <option value="Male">Male</option>
                            <option value="Female">Female</option>
                          </select>
                        </div>
                        <div>
                          <label className="block font-semibold mb-1">Date of Birth *</label>
                          <input type="date" required value={personal.dob} onChange={(e) => setPersonal({ ...personal, dob: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg" />
                        </div>
                        <div>
                          <label className="block font-semibold mb-1">Age (Auto)</label>
                          <input type="text" readOnly value={computeAgeFromDob(personal.dob)} placeholder="Auto" className="w-full p-2.5 border border-slate-200 rounded-lg bg-slate-100 font-bold" />
                        </div>
                        <div>
                          <label className="block font-semibold mb-1">Phone Number *</label>
                          <input type="tel" required value={personal.phone} onChange={(e) => setPersonal({ ...personal, phone: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg" />
                        </div>
                        <div>
                          <label className="block font-semibold mb-1">Email Address *</label>
                          <input type="email" required value={personal.email} onChange={(e) => setPersonal({ ...personal, email: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg" />
                        </div>
                        <div>
                          <label className="block font-semibold mb-1">Nationality *</label>
                          <input type="text" required value={personal.nationality} onChange={(e) => setPersonal({ ...personal, nationality: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg" />
                        </div>
                        <div>
                          <label className="block font-semibold mb-1">Country *</label>
                          <input type="text" required value={personal.country} onChange={(e) => setPersonal({ ...personal, country: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg" />
                        </div>
                        <div>
                          <label className="block font-semibold mb-1">State of Origin *</label>
                          <select required value={personal.stateOfOrigin} onChange={(e) => setPersonal({ ...personal, stateOfOrigin: e.target.value, lga: '' })} className="w-full p-2.5 border border-slate-300 rounded-lg bg-white">
                            <option value="">Select State</option>
                            {stateOptions.map((st) => <option key={st} value={st}>{st}</option>)}
                          </select>
                        </div>
                        <div>
                          <label className="block font-semibold mb-1">LGA *</label>
                          <select required disabled={!personal.stateOfOrigin} value={personal.lga} onChange={(e) => setPersonal({ ...personal, lga: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg bg-white">
                            <option value="">Select LGA</option>
                            {lgaOptions.map((l) => <option key={l} value={l}>{l}</option>)}
                          </select>
                        </div>
                        <div>
                          <label className="block font-semibold mb-1">Marital Status</label>
                          <select value={personal.maritalStatus} onChange={(e) => setPersonal({ ...personal, maritalStatus: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg bg-white">
                            <option value="Single">Single</option>
                            <option value="Married">Married</option>
                            <option value="Other">Other</option>
                          </select>
                        </div>
                        <div>
                          <label className="block font-semibold mb-1">Religion</label>
                          <input type="text" value={personal.religion} onChange={(e) => setPersonal({ ...personal, religion: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg" />
                        </div>
                        <div>
                          <label className="block font-semibold mb-1">Disability</label>
                          <select value={personal.hasDisability ? 'Yes' : 'No'} onChange={(e) => setPersonal({ ...personal, hasDisability: e.target.value === 'Yes' })} className="w-full p-2.5 border border-slate-300 rounded-lg bg-white">
                            <option value="No">No</option>
                            <option value="Yes">Yes</option>
                          </select>
                        </div>
                      </div>

                      {personal.hasDisability && (
                        <div>
                          <label className="block font-semibold mb-1">Disability Details *</label>
                          <input type="text" required value={personal.disabilityDetails} onChange={(e) => setPersonal({ ...personal, disabilityDetails: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg" />
                        </div>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block font-semibold mb-1">Permanent Home Address *</label>
                          <input type="text" required value={personal.permanentHomeAddress} onChange={(e) => setPersonal({ ...personal, permanentHomeAddress: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg" />
                        </div>
                        <div>
                          <label className="block font-semibold mb-1">Residential Address</label>
                          <input type="text" value={personal.residentialAddress} onChange={(e) => setPersonal({ ...personal, residentialAddress: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg" />
                        </div>
                        <div>
                          <label className="block font-semibold mb-1">Previous School Attended</label>
                          <input type="text" value={personal.previousSchoolAttended} onChange={(e) => setPersonal({ ...personal, previousSchoolAttended: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg" />
                        </div>
                        <div>
                          <label className="block font-semibold mb-1">Year of Graduation</label>
                          <input type="text" value={personal.yearOfGraduation} onChange={(e) => setPersonal({ ...personal, yearOfGraduation: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg" />
                        </div>
                        <div>
                          <label className="block font-semibold mb-1">Guardian / Sponsor Name</label>
                          <input type="text" value={personal.guardianName} onChange={(e) => setPersonal({ ...personal, guardianName: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg" />
                        </div>
                        <div>
                          <label className="block font-semibold mb-1">Guardian Phone</label>
                          <input type="text" value={personal.guardianPhone} onChange={(e) => setPersonal({ ...personal, guardianPhone: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg" />
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block font-semibold mb-1">How Did You Hear About Us?</label>
                          <input type="text" value={personal.howDidYouHearAboutUs} onChange={(e) => setPersonal({ ...personal, howDidYouHearAboutUs: e.target.value })} placeholder="e.g. Radio, Alumni, Social Media, Website" className="w-full p-2.5 border border-slate-300 rounded-lg" />
                        </div>
                      </div>
                    </div>
                  )}

                  {/* STEP 3: NEXT OF KIN */}
                  {wizardStep === 3 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block font-semibold mb-1">Next of Kin First Name *</label>
                        <input type="text" required value={nextOfKin.firstName} onChange={(e) => setNextOfKin({ ...nextOfKin, firstName: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg" />
                      </div>
                      <div>
                        <label className="block font-semibold mb-1">Next of Kin Last Name *</label>
                        <input type="text" required value={nextOfKin.lastName} onChange={(e) => setNextOfKin({ ...nextOfKin, lastName: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg" />
                      </div>
                      <div>
                        <label className="block font-semibold mb-1">Next of Kin Middle Name</label>
                        <input type="text" value={nextOfKin.middleName} onChange={(e) => setNextOfKin({ ...nextOfKin, middleName: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg" />
                      </div>
                      <div>
                        <label className="block font-semibold mb-1">Relationship *</label>
                        <select value={nextOfKin.relationship} onChange={(e) => setNextOfKin({ ...nextOfKin, relationship: e.target.value as any })} className="w-full p-2.5 border border-slate-300 rounded-lg bg-white">
                          {['Father', 'Mother', 'Guardian', 'Spouse', 'Sibling', 'Other'].map((r) => (
                            <option key={r} value={r}>{r}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block font-semibold mb-1">Next of Kin Phone *</label>
                        <input type="tel" required value={nextOfKin.phone} onChange={(e) => setNextOfKin({ ...nextOfKin, phone: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg" />
                      </div>
                      <div>
                        <label className="block font-semibold mb-1">Next of Kin Email</label>
                        <input type="email" value={nextOfKin.email} onChange={(e) => setNextOfKin({ ...nextOfKin, email: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg" />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block font-semibold mb-1">Next of Kin Address *</label>
                        <input type="text" required value={nextOfKin.address} onChange={(e) => setNextOfKin({ ...nextOfKin, address: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg" />
                      </div>
                    </div>
                  )}

                  {/* STEP 4: CONDITIONAL ACADEMIC QUALIFICATIONS */}
                  {wizardStep === 4 && (
                    <div className="space-y-4">
                      <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 font-semibold">
                        Minimum of Four ({minOLevelCredits}) Credits in relevant subject areas. SSCE, WAEC, NECO and GCE are acceptable. Awaiting Result, You Can Apply!
                      </div>

                      {certLevel === 'Basic' && (
                        <div className="space-y-4">
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            <div>
                              <label className="block font-semibold mb-1">Highest Qualification *</label>
                              <select value={basicQual.highestQualification} onChange={(e) => setBasicQual({ ...basicQual, highestQualification: e.target.value as any })} className="w-full p-2.5 border border-slate-300 rounded-lg bg-white">
                                <option value="Primary">Primary</option>
                                <option value="JSCE/BECE">JSCE / BECE</option>
                                <option value="SSCE Attempted">SSCE Attempted</option>
                                <option value="SSCE">SSCE</option>
                                <option value="Other">Other</option>
                              </select>
                            </div>
                            <div>
                              <label className="block font-semibold mb-1">Last School Attended</label>
                              <input type="text" value={basicQual.lastSchool} onChange={(e) => setBasicQual({ ...basicQual, lastSchool: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg" />
                            </div>
                            <div>
                              <label className="block font-semibold mb-1">Year Completed</label>
                              <input type="text" value={basicQual.yearCompleted} onChange={(e) => setBasicQual({ ...basicQual, yearCompleted: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg" />
                            </div>
                          </div>

                          <label className="flex items-center gap-2 font-semibold">
                            <input type="checkbox" checked={basicQual.awaitingResult} onChange={(e) => setBasicQual({ ...basicQual, awaitingResult: e.target.checked })} />
                            Awaiting Result
                          </label>

                          {basicQual.awaitingResult ? (
                            <div className="grid grid-cols-2 gap-3 p-3 rounded-lg bg-slate-50 border">
                              <div>
                                <label className="block font-semibold mb-1">Expected Exam Type</label>
                                <select value={basicQual.awaitingExamType} onChange={(e) => setBasicQual({ ...basicQual, awaitingExamType: e.target.value })} className="w-full p-2 border rounded bg-white">
                                  <option value="WAEC">WAEC</option>
                                  <option value="NECO">NECO</option>
                                  <option value="GCE">GCE</option>
                                  <option value="BECE">BECE</option>
                                </select>
                              </div>
                              <div>
                                <label className="block font-semibold mb-1">Expected Year</label>
                                <input type="text" value={basicQual.awaitingExpectedYear} onChange={(e) => setBasicQual({ ...basicQual, awaitingExpectedYear: e.target.value })} className="w-full p-2 border rounded bg-white" />
                              </div>
                            </div>
                          ) : (
                            <div className="space-y-3">
                              <label className="flex items-center gap-2 font-semibold">
                                <input type="checkbox" checked={basicQual.includeOptionalOLevel} onChange={(e) => setBasicQual({ ...basicQual, includeOptionalOLevel: e.target.checked })} />
                                Add Optional O&apos;Level Sitting
                              </label>
                              {basicQual.includeOptionalOLevel && renderSittingEditor("Optional O'Level Sitting", firstSitting, setFirstSitting)}
                            </div>
                          )}
                        </div>
                      )}

                      {certLevel === 'ND' && (
                        <div className="space-y-4">
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-4 rounded-xl bg-emerald-50/50 border border-emerald-200">
                            <div>
                              <label className="block font-semibold mb-1">JAMB Registration Number *</label>
                              <input type="text" required value={ndQual.jambRegNumber} onChange={(e) => setNdQual({ ...ndQual, jambRegNumber: e.target.value })} placeholder="e.g. 2026901122AB" className="w-full p-2.5 border border-slate-300 rounded-lg font-mono bg-white" />
                            </div>
                            <div>
                              <label className="block font-semibold mb-1">JAMB Year *</label>
                              <input type="text" required value={ndQual.jambYear} onChange={(e) => setNdQual({ ...ndQual, jambYear: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg font-mono bg-white" />
                            </div>
                            <div>
                              <label className="block font-semibold mb-1">JAMB Score * (Min {minJambScore})</label>
                              <input type="number" required value={ndQual.jambScore} onChange={(e) => setNdQual({ ...ndQual, jambScore: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg font-mono bg-white" />
                              {ndQual.jambScore && Number(ndQual.jambScore) < minJambScore && (
                                <p className="text-[11px] font-bold text-red-700 mt-1">Minimum JAMB score for ND is {minJambScore}</p>
                              )}
                            </div>
                          </div>

                          <label className="flex items-center gap-2 font-semibold">
                            <input type="checkbox" checked={ndQual.awaitingResult} onChange={(e) => setNdQual({ ...ndQual, awaitingResult: e.target.checked })} />
                            Awaiting O&apos;Level Result (Flagged for Admissions Review)
                          </label>

                          {ndQual.awaitingResult ? (
                            <div className="grid grid-cols-2 gap-3 p-3 rounded-lg bg-slate-50 border">
                              <div>
                                <label className="block font-semibold mb-1">Awaiting Exam Type</label>
                                <select value={ndQual.awaitingExamType} onChange={(e) => setNdQual({ ...ndQual, awaitingExamType: e.target.value })} className="w-full p-2 border rounded bg-white">
                                  <option value="WAEC">WAEC</option>
                                  <option value="NECO">NECO</option>
                                  <option value="GCE">GCE</option>
                                </select>
                              </div>
                              <div>
                                <label className="block font-semibold mb-1">Expected Year</label>
                                <input type="text" value={ndQual.awaitingExpectedYear} onChange={(e) => setNdQual({ ...ndQual, awaitingExpectedYear: e.target.value })} className="w-full p-2 border rounded bg-white" />
                              </div>
                            </div>
                          ) : (
                            <div className="space-y-4">
                              {renderSittingEditor("First Sitting * (English Language, Mathematics + Relevant Subjects)", firstSitting, setFirstSitting)}
                              {!showSecondSitting ? (
                                <button
                                  type="button"
                                  onClick={() => setShowSecondSitting(true)}
                                  className="px-3.5 py-2 rounded-lg border border-emerald-700 text-emerald-800 font-bold hover:bg-emerald-50 cursor-pointer"
                                >
                                  + Add Second Sitting (Optional)
                                </button>
                              ) : (
                                <div className="space-y-2">
                                  {renderSittingEditor("Second Sitting (Optional)", secondSitting, setSecondSitting)}
                                  <button type="button" onClick={() => setShowSecondSitting(false)} className="text-red-700 font-bold cursor-pointer">
                                    Remove Second Sitting
                                  </button>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      {certLevel === 'HND' && (
                        <div className="space-y-4">
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-4 rounded-xl bg-emerald-50/50 border border-emerald-200">
                            <div>
                              <label className="block font-semibold mb-1">Previous Qualification *</label>
                              <select value={hndQual.previousQualification} onChange={(e) => setHndQual({ ...hndQual, previousQualification: e.target.value as any })} className="w-full p-2.5 border border-slate-300 rounded-lg bg-white">
                                <option value="ND">ND</option>
                                <option value="NCE">NCE</option>
                                <option value="Equivalent">Equivalent</option>
                              </select>
                            </div>
                            <div>
                              <label className="block font-semibold mb-1">Previous Institution *</label>
                              <input type="text" required value={hndQual.previousInstitution} onChange={(e) => setHndQual({ ...hndQual, previousInstitution: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg bg-white" />
                            </div>
                            <div>
                              <label className="block font-semibold mb-1">Course Studied in ND *</label>
                              <input type="text" required value={hndQual.courseStudiedInNd} onChange={(e) => setHndQual({ ...hndQual, courseStudiedInNd: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg bg-white" />
                            </div>
                            <div>
                              <label className="block font-semibold mb-1">Year of Graduation *</label>
                              <input type="text" required value={hndQual.yearOfGraduation} onChange={(e) => setHndQual({ ...hndQual, yearOfGraduation: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg bg-white" />
                            </div>
                            <div>
                              <label className="block font-semibold mb-1">ND Grade / CGPA *</label>
                              <select value={hndQual.ndGrade} onChange={(e) => setHndQual({ ...hndQual, ndGrade: e.target.value as any })} className="w-full p-2.5 border border-slate-300 rounded-lg bg-white">
                                <option value="Distinction">Distinction</option>
                                <option value="Upper Credit">Upper Credit</option>
                                <option value="Lower Credit">Lower Credit</option>
                                <option value="Pass">Pass</option>
                              </select>
                              {hndQual.ndGrade === 'Pass' && (
                                <p className="text-[11px] font-bold text-amber-800 mt-1">
                                  Pass grade - may require 2 years IT or Pre-HND
                                </p>
                              )}
                            </div>
                            <div>
                              <label className="block font-semibold mb-1">ND Certificate Number *</label>
                              <input type="text" required value={hndQual.ndCertificateNumber} onChange={(e) => setHndQual({ ...hndQual, ndCertificateNumber: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg font-mono bg-white" />
                            </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-4 rounded-xl bg-slate-50 border border-slate-200">
                            <div>
                              <label className="block font-semibold mb-1">IT Organisation Name *</label>
                              <input type="text" required value={hndQual.itOrganisationName} onChange={(e) => setHndQual({ ...hndQual, itOrganisationName: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg bg-white" />
                            </div>
                            <div>
                              <label className="block font-semibold mb-1">IT Duration</label>
                              <input type="text" value={hndQual.itDuration} onChange={(e) => setHndQual({ ...hndQual, itDuration: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg bg-white" />
                            </div>
                            <div>
                              <label className="block font-semibold mb-1">IT Completion Year *</label>
                              <input type="text" required value={hndQual.itCompletionYear} onChange={(e) => setHndQual({ ...hndQual, itCompletionYear: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg bg-white" />
                            </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            <div>
                              <label className="block font-semibold mb-1">JAMB Reg No (Optional)</label>
                              <input type="text" value={hndQual.jambRegNumber} onChange={(e) => setHndQual({ ...hndQual, jambRegNumber: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg font-mono" />
                            </div>
                            <div>
                              <label className="block font-semibold mb-1">JAMB Year (Optional)</label>
                              <input type="text" value={hndQual.jambYear} onChange={(e) => setHndQual({ ...hndQual, jambYear: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg" />
                            </div>
                            <div>
                              <label className="block font-semibold mb-1">JAMB Score (Optional)</label>
                              <input type="number" value={hndQual.jambScore} onChange={(e) => setHndQual({ ...hndQual, jambScore: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg" />
                            </div>
                          </div>

                          <label className="flex items-center gap-2 font-semibold">
                            <input type="checkbox" checked={hndQual.awaitingResult} onChange={(e) => setHndQual({ ...hndQual, awaitingResult: e.target.checked })} />
                            Awaiting O&apos;Level Result
                          </label>
                          {!hndQual.awaitingResult && (
                            <div className="space-y-4">
                              {renderSittingEditor("First Sitting * (O'Level)", firstSitting, setFirstSitting)}
                              {!showSecondSitting ? (
                                <button
                                  type="button"
                                  onClick={() => setShowSecondSitting(true)}
                                  className="px-3.5 py-2 rounded-lg border border-emerald-700 text-emerald-800 font-bold hover:bg-emerald-50 cursor-pointer"
                                >
                                  + Add Second Sitting (Optional)
                                </button>
                              ) : (
                                <div className="space-y-2">
                                  {renderSittingEditor("Second Sitting (Optional)", secondSitting, setSecondSitting)}
                                  <button type="button" onClick={() => setShowSecondSitting(false)} className="text-red-700 font-bold cursor-pointer">
                                    Remove Second Sitting
                                  </button>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* STEP 5: COMPULSORY SUPPORTING DOCUMENTS (WIRED TO CMS) */}
                  {wizardStep === 5 && (
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2 p-3.5 rounded-xl bg-emerald-50 border border-emerald-200">
                        <div>
                          <div className="font-bold text-emerald-950">
                            Supporting Documents Checklist ({certLevel})
                          </div>
                          <p className="text-[11px] text-slate-600">
                            All items marked with <span className="text-red-600 font-bold">*</span> are compulsory. Configured in Portal CMS.
                          </p>
                        </div>
                        <span className="px-3 py-1 rounded-full bg-emerald-800 text-white font-bold">
                          {uploadedCompulsoryCount}/{compulsoryDocConfigs.length} Compulsory Uploaded
                        </span>
                      </div>

                      <div className="space-y-3">
                        {applicableDocConfigs.map((cfg) => {
                          const cfgKey = getCfgKey(cfg);
                          const doc = uploadedDocsByKey[cfgKey];
                          const isBusy = uploadingDocKey === cfgKey;
                          const docErr = docErrorsByKey[cfgKey];
                          const acceptAttr = (cfg.allowedFileTypes || ['pdf', 'jpg', 'png']).map((t) => `.${t.replace('.', '')}`).join(',');
                          return (
                            <div
                              key={cfg.id}
                              className={`p-4 rounded-xl border space-y-2 ${
                                doc ? 'border-emerald-300 bg-emerald-50/40' : cfg.isCompulsory ? 'border-slate-300 bg-white' : 'border-slate-200 bg-slate-50/50'
                              }`}
                            >
                              <div className="flex flex-wrap items-start justify-between gap-3">
                                <div>
                                  <div className="font-bold text-slate-900">
                                    {cfg.name}{' '}
                                    {cfg.isCompulsory ? (
                                      <span className="text-red-600">* Compulsory</span>
                                    ) : (
                                      <span className="text-slate-500 text-[11px]">(Optional)</span>
                                    )}
                                  </div>
                                  <p className="text-[11px] text-slate-500">
                                    {cfg.description} · Allowed: {(cfg.allowedFileTypes || []).join(', ').toUpperCase()} · Max {cfg.maxSizeMb}MB
                                  </p>
                                </div>

                                <div className="flex items-center gap-2">
                                  <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-800 hover:bg-emerald-900 text-white font-bold cursor-pointer">
                                    <Upload className="w-3.5 h-3.5" />
                                    {isBusy ? 'Uploading...' : doc ? 'Replace' : 'Upload File'}
                                    <input
                                      type="file"
                                      accept={acceptAttr}
                                      disabled={isBusy}
                                      onChange={(e) => {
                                        const f = e.target.files?.[0];
                                        e.target.value = '';
                                        void handleConfigDocUpload(cfg, f);
                                      }}
                                      className="hidden"
                                    />
                                  </label>
                                  {doc && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => void handleProtectedDocAction(doc, 'view')}
                                        className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-bold cursor-pointer"
                                      >
                                        <Eye className="w-3.5 h-3.5 inline mr-1" /> Preview
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleRemoveConfigDoc(cfgKey)}
                                        className="px-2.5 py-1.5 rounded-lg border border-red-200 text-red-700 font-bold cursor-pointer"
                                      >
                                        <Trash2 className="w-3.5 h-3.5 inline" />
                                      </button>
                                    </>
                                  )}
                                </div>
                              </div>

                              {doc && (
                                <div className="text-[11px] text-emerald-800 font-semibold flex items-center gap-2">
                                  <CheckCircle className="w-3.5 h-3.5" />
                                  {doc.fileName} ({Math.max(1, Math.round((doc.fileSize || 1024) / 1024))} KB)
                                </div>
                              )}
                              {docErr && <p className="text-[11px] font-bold text-red-700">{docErr}</p>}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* STEP 6: PAYMENT DETAILS */}
                  {wizardStep === 6 && (
                    <div className="space-y-4">
                      <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 space-y-2 text-amber-950">
                        <div className="flex items-center justify-between">
                          <span className="font-black text-sm flex items-center gap-1.5">
                            <CreditCard className="w-4 h-4" /> Non-Refundable Application Fee ({certLevel})
                          </span>
                          <span className="text-lg font-black font-mono">₦{applicationFeeAmount.toLocaleString('en-NG')}</span>
                        </div>
                        <p className="text-[11px]">
                          Pay into: <strong>{settings?.bankName || 'Zenith Bank'}</strong> · Account Name:{' '}
                          <strong>{settings?.bankAccountName || 'Edo State College of Agriculture, Science and Technology'}</strong> · Account No:{' '}
                          <strong className="font-mono">{settings?.bankAccountNumber || '1229030737'}</strong>.
                          (Upload your Proof of Payment receipt in Step 5.)
                        </p>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <label className="block font-semibold mb-1">Payment Method *</label>
                          <select
                            value={paymentInfo.paymentMethod}
                            onChange={(e) => setPaymentInfo({ ...paymentInfo, paymentMethod: e.target.value as any })}
                            className="w-full p-2.5 border border-slate-300 rounded-lg bg-white"
                          >
                            <option value="Bank Transfer">Bank Transfer</option>
                            <option value="POS / Bank Deposit">POS / Bank Deposit</option>
                            <option value="Online Card / Remita">Online Card / Remita</option>
                          </select>
                        </div>
                        <div>
                          <label className="block font-semibold mb-1">Transaction Reference / Teller No *</label>
                          <input
                            type="text"
                            required
                            value={paymentInfo.transactionReference}
                            onChange={(e) => setPaymentInfo({ ...paymentInfo, transactionReference: e.target.value })}
                            placeholder="e.g. ZNB-2026-881201"
                            className="w-full p-2.5 border border-slate-300 rounded-lg font-mono"
                          />
                        </div>
                        <div>
                          <label className="block font-semibold mb-1">Payment Date *</label>
                          <input
                            type="date"
                            required
                            value={paymentInfo.paymentDate}
                            onChange={(e) => setPaymentInfo({ ...paymentInfo, paymentDate: e.target.value })}
                            className="w-full p-2.5 border border-slate-300 rounded-lg"
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  {/* STEP 7: REVIEW PREVIEW & DECLARATION SUBMIT */}
                  {wizardStep === 7 && (
                    <div className="space-y-4">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {[
                          { step: 1, title: 'Course Selection', text: `${certLevel} · ${selectedProgrammeObj?.name || ''} · ${entryMode}` },
                          { step: 2, title: 'Personal Details', text: `${personal.firstName} ${personal.lastName} · ${personal.email} · ${personal.stateOfOrigin}` },
                          { step: 3, title: 'Next of Kin', text: `${nextOfKin.firstName} ${nextOfKin.lastName} (${nextOfKin.relationship}) · ${nextOfKin.phone}` },
                          { step: 4, title: 'Qualifications', text: certLevel === 'ND' ? `JAMB ${ndQual.jambScore} · ${ndQual.awaitingResult ? 'Awaiting Result' : 'O-Level Entered'}` : certLevel === 'HND' ? `${hndQual.previousQualification} (${hndQual.ndGrade}) · IT: ${hndQual.itOrganisationName}` : `${basicQual.highestQualification}` },
                          { step: 5, title: 'Supporting Documents', text: `${uploadedCompulsoryCount}/${compulsoryDocConfigs.length} Compulsory Documents Uploaded` },
                          { step: 6, title: 'Payment', text: `₦${applicationFeeAmount.toLocaleString('en-NG')} · ${paymentInfo.paymentMethod} (${paymentInfo.transactionReference || 'Missing Ref'})` },
                        ].map((sec) => (
                          <div key={sec.step} className="p-3 rounded-xl border border-slate-200 bg-slate-50 flex items-start justify-between gap-2">
                            <div>
                              <div className="font-bold text-emerald-900">{sec.title}</div>
                              <div className="text-[11px] text-slate-600">{sec.text}</div>
                            </div>
                            <button
                              type="button"
                              onClick={() => setWizardStep(sec.step)}
                              className="px-2 py-1 rounded border border-slate-300 bg-white text-[11px] font-bold cursor-pointer shrink-0"
                            >
                              <Edit3 className="w-3 h-3 inline mr-0.5" /> Edit
                            </button>
                          </div>
                        ))}
                      </div>

                      {missingCompulsoryDoc && (
                        <div className="p-3.5 rounded-xl border border-red-300 bg-red-50 text-red-900 font-bold flex items-center justify-between gap-2">
                          <span>Missing Compulsory Document: {missingCompulsoryDoc.name}</span>
                          <button type="button" onClick={() => setWizardStep(5)} className="px-3 py-1 rounded bg-red-700 text-white text-[11px] cursor-pointer">
                            Upload Now
                          </button>
                        </div>
                      )}

                      <div className="p-4 rounded-xl border border-emerald-200 bg-emerald-50/60 space-y-3">
                        <div className="font-black text-emerald-950 flex items-center gap-1.5">
                          <ShieldCheck className="w-4 h-4 text-emerald-800" /> Official Applicant Declaration
                        </div>
                        <label className="flex items-start gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={declarationAccepted}
                            onChange={(e) => setDeclarationAccepted(e.target.checked)}
                            className="mt-0.5"
                          />
                          <span className="text-slate-700">
                            I hereby declare that all information and supporting documents provided in this application are true, accurate, and complete. I understand that any falsification will result in immediate disqualification or withdrawal of admission.
                          </span>
                        </label>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="block font-semibold mb-1">Applicant Signature (Type Full Name) *</label>
                            <input
                              type="text"
                              required
                              value={applicantSignature}
                              onChange={(e) => setApplicantSignature(e.target.value)}
                              placeholder={`${personal.firstName} ${personal.lastName}`.trim() || 'Full Legal Name'}
                              className="w-full p-2.5 border border-slate-300 rounded-lg bg-white italic"
                            />
                          </div>
                          <div>
                            <label className="block font-semibold mb-1">Declaration Date (Auto)</label>
                            <input type="text" readOnly value={new Date().toLocaleDateString('en-GB')} className="w-full p-2.5 border border-slate-200 rounded-lg bg-slate-100 font-bold" />
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Wizard Navigation Buttons */}
                  <div className="flex items-center justify-between pt-4 border-t border-slate-200">
                    <button
                      type="button"
                      disabled={wizardStep === 1}
                      onClick={() => setWizardStep((s) => Math.max(1, s - 1))}
                      className="px-4 py-2.5 rounded-xl border border-slate-300 font-bold text-xs flex items-center gap-1 cursor-pointer disabled:opacity-40"
                    >
                      <ChevronLeft className="w-4 h-4" /> Previous
                    </button>

                    {wizardStep < 7 ? (
                      <button
                        type="button"
                        onClick={handleNextStep}
                        className="px-5 py-2.5 rounded-xl bg-emerald-800 hover:bg-emerald-900 text-white font-bold text-xs flex items-center gap-1 cursor-pointer"
                      >
                        Save &amp; Continue <ChevronRight className="w-4 h-4" />
                      </button>
                    ) : (
                      <button
                        type="submit"
                        disabled={loading || Boolean(missingCompulsoryDoc) || !declarationAccepted || !applicantSignature.trim()}
                        className="px-6 py-3 rounded-xl bg-emerald-800 hover:bg-emerald-900 text-white font-bold text-xs flex items-center gap-2 cursor-pointer disabled:opacity-50"
                      >
                        <Send className="w-4 h-4" />
                        {loading ? 'Submitting...' : missingCompulsoryDoc ? `Missing Compulsory Document: ${missingCompulsoryDoc.name}` : 'Submit Application'}
                      </button>
                    )}
                  </div>
                </form>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
