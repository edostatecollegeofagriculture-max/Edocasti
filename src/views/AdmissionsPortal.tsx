import React, { useState, useEffect } from 'react';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import { AdmissionApplication, ApplicantDocument, Programme } from '../types';
import {
  FileText,
  CheckCircle,
  Award,
  Send,
  Printer,
  Upload,
  UserCheck,
  Lock,
  Eye,
  XCircle,
  AlertTriangle,
  History,
  ExternalLink,
  Plus,
  Trash2,
  Download,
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

export const AdmissionsPortal: React.FC<Props> = ({
  onOpenPrintModal,
  onGoToStudentWorkspace,
  onOpenLoginModal,
  initialSection,
  forceApplicantView = false,
}) => {
  const { user, settings, updateSessionUser, actAsUser } = useAuth();
  const [programmes, setProgrammes] = useState<Programme[]>([]);

  const [selectedProgrammeId, setSelectedProgrammeId] = useState<string | null>(null);
  const [showApplicationForm, setShowApplicationForm] = useState(initialSection === 'form');
  const [myApp, setMyApp] = useState<AdmissionApplication | null>(null);
  const [allApps, setAllApps] = useState<AdmissionApplication[]>([]);
  const [selectedApp, setSelectedApp] = useState<AdmissionApplication | null>(null);
  const [profileModalApp, setProfileModalApp] = useState<AdmissionApplication | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [rejectModalApp, setRejectModalApp] = useState<AdmissionApplication | null>(null);
  const [rejectComment, setRejectComment] = useState('');
  const [decisionSaving, setDecisionSaving] = useState(false);
  const [loading, setLoading] = useState(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [supportingDocs, setSupportingDocs] = useState<
    Array<{ localId: string; label: string; doc?: ApplicantDocument; uploading?: boolean; error?: string }>
  >([]);
  const [docDownloadBusyId, setDocDownloadBusyId] = useState<string | null>(null);

  // Wildcard Filter state for Staff Applicant Register
  const [appWildcard, setAppWildcard] = useState('');
  const [appStatusFilter, setAppStatusFilter] = useState('');
  const [appProgrammeFilter, setAppProgrammeFilter] = useState('');

  // Form State
  const [formData, setFormData] = useState({
    firstName: '',
    lastName: '',
    otherNames: '',
    gender: '',
    dob: '',
    phone: '',
    photoUrl: '',
    programmeId: '',
    stateOfOrigin: '',
    lga: '',
    residentialAddress: '',
    examType: '',
    examNumber: '',
  });

  const locationData = (() => { try { return settings?.nigeriaLocationDataJson ? JSON.parse(settings.nigeriaLocationDataJson) as Record<string,string[]> : NIGERIA_LGAS; } catch { return NIGERIA_LGAS; } })();
  const stateOptions = Object.keys(locationData).sort((a,b)=>a.localeCompare(b));
  const lgaOptions = formData.stateOfOrigin ? (locationData[formData.stateOfOrigin] || []) : [];

  // Start with empty rows so applicants enter their own verified O-Level results.
  const [oLevelResults, setOLevelResults] = useState([
    { id: 1, subject: '', grade: '' },
    { id: 2, subject: '', grade: '' },
    { id: 3, subject: '', grade: '' },
    { id: 4, subject: '', grade: '' },
    { id: 5, subject: '', grade: '' },
  ]);

  const oLevelSubjects = [
    'Agricultural Science',
    'Arabic',
    'Art',
    'Basic Electricity',
    'Biology',
    'Business Studies',
    'Chemistry',
    'Civic Education',
    'Commerce',
    'Computer Studies',
    'Data Processing',
    'Economics',
    'English Language',
    'Financial Accounting',
    'Food and Nutrition',
    'Further Mathematics',
    'Geography',
    'Government',
    'Hausa',
    'Health Education',
    'History',
    'Igbo',
    'Literature in English',
    'Mathematics',
    'Marketing',
    'Physical Education',
    'Physics',
    'Technical Drawing',
    'Yoruba',
  ];

  const updateOLevelResult = (id: number, field: 'subject' | 'grade', value: string) => {
    setOLevelResults((current) =>
      current.map((item) => (item.id === id ? { ...item, [field]: value } : item))
    );
  };

  const addOLevelSubject = () => {
    const availableSubject = oLevelSubjects.find(
      (subject) => !oLevelResults.some((result) => result.subject === subject)
    );
    setOLevelResults((current) => [
      ...current,
      {
        id: Date.now(),
        subject: availableSubject || '',
        grade: 'C6',
      },
    ]);
  };

  const removeOLevelSubject = (id: number) => {
    setOLevelResults((current) =>
      current.length > 5 ? current.filter((item) => item.id !== id) : current
    );
  };

  // Review decision state for staff
  const [decisionStatus, setDecisionStatus] = useState<'OFFERED' | 'REJECTED' | 'UNDER_REVIEW'>('OFFERED');
  const [screeningNotes, setScreeningNotes] = useState('');

  const isStaff =
    !forceApplicantView &&
    !!user &&
    ['SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR', 'ADMISSIONS_OFFICER', 'EXAM_OFFICER'].includes(user.role);

  const loadData = async () => {
    setLoading(true);
    try {
      const progRes = await api.getProgrammes();
      if (progRes.success) setProgrammes(progRes.programmes);

      if (user) {
        if (isStaff) {
          const appsRes = await api.getApplications();
          if (appsRes.success) setAllApps(appsRes.applications);
        } else {
          try {
            const myRes = await api.getMyApplication();
            if (myRes.success) {
              setMyApp(myRes.application);
              if (Array.isArray(myRes.application?.uploadedDocuments)) {
                setSupportingDocs(
                  myRes.application.uploadedDocuments.map((d: ApplicantDocument, idx: number) => ({
                    localId: d.id || `doc-row-${idx}-${Date.now()}`,
                    label: d.label || d.fileName || '',
                    doc: d,
                  }))
                );
              }
            }
          } catch {
            setMyApp(null);
          }
        }
      }
    } catch (err: any) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [user]);

  useEffect(() => {
    if (initialSection === 'programmes') setShowApplicationForm(false);
    if (initialSection === 'form') setShowApplicationForm(true);
  }, [initialSection]);

  const isPhotoLocked = Boolean(
    user?.photoLocked ||
      user?.role === 'STUDENT' ||
      myApp?.status === 'OFFERED' ||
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
      setFormData((prev) => ({ ...prev, photoUrl: dataUrl }));
    } catch (err: any) {
      setErrorMsg(err.message || 'Could not process selected photo.');
    }
  };

  const addSupportingDocRow = () => {
    setSupportingDocs((prev) => [
      ...prev,
      { localId: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, label: '' },
    ]);
  };

  const updateSupportingDocLabel = (localId: string, label: string) => {
    setSupportingDocs((prev) =>
      prev.map((row) => (row.localId === localId ? { ...row, label, error: undefined } : row))
    );
  };

  const removeSupportingDocRow = (localId: string) => {
    setSupportingDocs((prev) => prev.filter((row) => row.localId !== localId));
  };

  const handleSupportingDocUpload = async (localId: string, file: File | undefined) => {
    if (!file) return;
    const row = supportingDocs.find((r) => r.localId === localId);
    const trimmedLabel = (row?.label || '').trim();
    if (!trimmedLabel) {
      setSupportingDocs((prev) =>
        prev.map((r) =>
          r.localId === localId
            ? { ...r, error: 'Please specify the document name before uploading a file.' }
            : r
        )
      );
      return;
    }

    const lowerName = file.name.toLowerCase();
    const isAccepted =
      file.type === 'application/pdf' ||
      file.type === 'image/jpeg' ||
      file.type === 'image/png' ||
      lowerName.endsWith('.pdf') ||
      lowerName.endsWith('.jpg') ||
      lowerName.endsWith('.jpeg') ||
      lowerName.endsWith('.png');
    if (!isAccepted) {
      setSupportingDocs((prev) =>
        prev.map((r) =>
          r.localId === localId
            ? { ...r, error: 'Accepted formats are PDF, JPG, and PNG only.' }
            : r
        )
      );
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setSupportingDocs((prev) =>
        prev.map((r) =>
          r.localId === localId
            ? { ...r, error: 'File exceeds the 5MB limit.' }
            : r
        )
      );
      return;
    }

    setSupportingDocs((prev) =>
      prev.map((r) => (r.localId === localId ? { ...r, uploading: true, error: undefined } : r))
    );

    try {
      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Could not read the selected file.'));
        reader.readAsDataURL(file);
      });

      const res = await api.uploadAdmissionDocument({
        fileName: file.name,
        label: trimmedLabel,
        mimeType: file.type || 'application/octet-stream',
        base64Data,
      });

      if (res.success && res.document) {
        setSupportingDocs((prev) =>
          prev.map((r) =>
            r.localId === localId
              ? {
                  ...r,
                  uploading: false,
                  error: undefined,
                  doc: {
                    id: res.document.id,
                    label: trimmedLabel,
                    type: res.document.mimeType,
                    fileName: res.document.fileName,
                    mimeType: res.document.mimeType,
                    fileSize: res.document.fileSize,
                    url: res.document.url,
                    uploadedAt: res.document.uploadedAt,
                  },
                }
              : r
          )
        );
      }
    } catch (err: any) {
      setSupportingDocs((prev) =>
        prev.map((r) =>
          r.localId === localId
            ? { ...r, uploading: false, error: err?.message || 'Document upload failed.' }
            : r
        )
      );
    }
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

  const handleSubmitApplication = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onOpenLoginModal();
      return;
    }

    const completedSubjects = oLevelResults.filter(
      (result) => result.subject.trim() && result.grade
    );
    if (completedSubjects.length < 5) {
      setErrorMsg('Please provide at least five O-Level subjects and grades.');
      return;
    }
    const selectedSubjects = completedSubjects.map((result) => result.subject.trim().toLowerCase());
    if (new Set(selectedSubjects).size !== selectedSubjects.length) {
      setErrorMsg('Please select each O-Level subject only once.');
      return;
    }

    if (supportingDocs.some((row) => row.uploading)) {
      setErrorMsg('Please wait for all supporting documents to finish uploading before submitting.');
      return;
    }
    for (const row of supportingDocs) {
      const cleanLabel = row.label.trim();
      if (!cleanLabel) {
        setErrorMsg('Each added supporting document row must include a document name.');
        return;
      }
      if (!row.doc?.url) {
        setErrorMsg(`Please upload a PDF, JPG, or PNG file for "${cleanLabel}".`);
        return;
      }
    }

    setLoading(true);
    setErrorMsg(null);
    try {
      const payload = {
        firstName: formData.firstName,
        lastName: formData.lastName,
        otherNames: formData.otherNames,
        gender: formData.gender,
        dob: formData.dob,
        phone: formData.phone,
        photoUrl: formData.photoUrl || user.photoUrl || '',
        programmeId: formData.programmeId,
        stateOfOrigin: formData.stateOfOrigin,
        lga: formData.lga,
        residentialAddress: formData.residentialAddress,
        oLevelResults: oLevelResults.map(({ subject, grade }) => ({
          subject,
          grade,
          examNumber: formData.examNumber,
          examType: formData.examType,
        })),
        uploadedDocuments: supportingDocs.map((row) => ({
          ...row.doc!,
          label: row.label.trim(),
        })),
      };

      const res = await api.submitApplication(payload);
      if (res.success) {
        setMyApp(res.application);
        setSuccessMsg('Your admission application has been submitted successfully! Check your status below.');
      }
    } catch (err: any) {
      setErrorMsg(err.message || 'Submission failed');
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

  const handleOpenRejectModal = (app: AdmissionApplication) => {
    setRejectModalApp(app);
    setRejectComment(app.status === 'REJECTED' && app.screeningNotes ? app.screeningNotes : '');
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
        status: 'REJECTED',
        screeningNotes: comment,
      });
      if (res.success) {
        const updatedApp = res.application;
        setSuccessMsg(
          `Application ${updatedApp.applicationNumber} marked REJECTED. Official reason recorded on the applicant portal (${updatedApp.notificationStatus || 'PORTAL_RECORDED'}).`
        );
        setRejectModalApp(null);
        setRejectComment('');
        setSelectedApp(null);
        if (profileModalApp?.id === updatedApp.id) {
          setProfileModalApp(updatedApp);
        }
        await loadData();
      }
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to reject application');
    } finally {
      setDecisionSaving(false);
    }
  };

  const handleDecisionSubmit = async (appId: string) => {
    const trimmedNotes = screeningNotes.trim();
    if (decisionStatus === 'REJECTED' && trimmedNotes.length < 3) {
      setErrorMsg('Please enter a mandatory rejection reason / comment before declining an application.');
      return;
    }
    setDecisionSaving(true);
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await api.reviewApplication(appId, {
        status: decisionStatus,
        screeningNotes: trimmedNotes || 'Candidate screened and vetted against institutional quotas.',
      });
      if (res.success) {
        const updatedApp = res.application;
        setSuccessMsg(
          `Decision '${decisionStatus}' recorded for application ${updatedApp.applicationNumber} (${updatedApp.notificationStatus || 'PORTAL_RECORDED'}).`
        );
        setSelectedApp(null);
        if (profileModalApp?.id === updatedApp.id) {
          setProfileModalApp(updatedApp);
        }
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
    try {
      const res = await api.acceptOffer(appId);
      if (res.success) {
        if (res.token && res.user) {
          updateSessionUser(res.token, res.user);
        }
        setSuccessMsg(
          `Congratulations! Offer accepted & account migrated to Student (${res.student?.matricNumber || ''}).`
        );
        setTimeout(() => {
          onGoToStudentWorkspace();
        }, 900);
      }
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to accept offer');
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
    const progName = programmes.find((p) => p.id === app.programmeId)?.name || '';
    return matchesWildcard(
      appWildcard,
      app.applicationNumber,
      app.firstName,
      app.lastName,
      app.email,
      app.stateOfOrigin,
      app.status,
      progName
    );
  });

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
      {/* Title */}
      <div className="border-b border-slate-200 pb-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <span className="text-xs font-bold uppercase tracking-wider text-emerald-800">
            Admissions Registry
          </span>
          <h1 className="text-2xl font-bold text-slate-900 mt-0.5">
            {isStaff ? 'Admissions Committee Screening Portal' : '2025/2026 Online Admission & Screening'}
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Official National Diploma (ND) and Higher National Diploma (HND) application processing.
          </p>
        </div>

        {myApp && (
          <button
            onClick={() => onOpenPrintModal('APPLICATION_SLIP', { ...myApp, programmeName: programmes.find((p) => p.id === myApp.programmeId)?.name })}
            className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold text-xs rounded-lg flex items-center gap-1.5 transition cursor-pointer"
          >
            <Printer className="w-4 h-4" /> Print Application Slip
          </button>
        )}
      </div>

      {successMsg && (
        <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-800 flex items-center justify-between">
          <span>{successMsg}</span>
          <button onClick={() => setSuccessMsg(null)} className="font-bold text-emerald-600">✕</button>
        </div>
      )}

      {errorMsg && (
        <div className="p-4 bg-red-50 border border-red-200 rounded-xl text-xs text-red-800 flex items-center justify-between">
          <span>{errorMsg}</span>
          <button onClick={() => setErrorMsg(null)} className="font-bold text-red-600">✕</button>
        </div>
      )}

      {/* STAFF VIEW: Applications Table */}
      {isStaff && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs overflow-hidden space-y-4 p-6">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">Submitted Applicant Register</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">Screen credentials, inspect O-Level grades, and record admission decisions.</p>
            </div>
            <span className="px-3 py-1 bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 text-xs font-bold rounded-lg">
              Total Applicants: {allApps.length}
            </span>
          </div>

          <WildcardFilterBar
            query={appWildcard}
            onQueryChange={setAppWildcard}
            placeholder="Wildcard filter applicants (*Name*, EDOCASTI/2025/*, *Edo*)..."
            totalCount={allApps.length}
            filteredCount={filteredApps.length}
            facets={[
              {
                key: 'status',
                label: 'Status',
                value: appStatusFilter,
                onChange: setAppStatusFilter,
                options: ['SUBMITTED', 'UNDER_REVIEW', 'OFFERED', 'ACCEPTED', 'REJECTED'].map((s) => ({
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
                  <th className="p-3">Applicant Name</th>
                  <th className="p-3">Programme</th>
                  <th className="p-3">O-Level Highlights</th>
                  <th className="p-3">Status</th>
                  <th className="p-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {filteredApps.map((app) => (
                  <tr key={app.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/60">
                    <td className="p-3 font-mono font-bold text-emerald-900 dark:text-emerald-400">{app.applicationNumber}</td>
                    <td className="p-3 font-semibold text-slate-900 dark:text-white uppercase">
                      <div className="flex items-center gap-2">
                        {app.photoUrl && (
                          <img src={app.photoUrl} alt={app.firstName} className="w-7 h-7 rounded-md object-cover border border-slate-300" />
                        )}
                        <span>{app.firstName} {app.lastName}</span>
                      </div>
                    </td>
                    <td className="p-3 text-slate-700 dark:text-slate-300">
                      {programmes.find((p) => p.id === app.programmeId)?.name || 'Agricultural Technology'}
                    </td>
                    <td className="p-3">
                      <span className="text-[11px] bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded text-slate-700 dark:text-slate-300 font-mono">
                        {app.oLevelResults?.length || 5} Subjects Verified
                      </span>
                    </td>
                    <td className="p-3">
                      <span
                        className={`px-2.5 py-1 text-[11px] font-bold rounded-full ${
                          app.status === 'OFFERED'
                            ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300'
                            : app.status === 'ACCEPTED'
                            ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300'
                            : app.status === 'REJECTED'
                            ? 'bg-red-100 dark:bg-red-950/60 text-red-800 dark:text-red-300'
                            : 'bg-blue-100 dark:bg-blue-950/60 text-blue-800 dark:text-blue-300'
                        }`}
                      >
                        {app.status}
                      </span>
                    </td>
                    <td className="p-3 text-right space-x-1.5 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => void handleOpenFullProfile(app)}
                        className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 font-semibold rounded cursor-pointer text-xs inline-flex items-center gap-1"
                      >
                        <Eye className="w-3 h-3" /> View Full Profile
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedApp(app);
                          setDecisionStatus(app.status === 'REJECTED' ? 'REJECTED' : 'OFFERED');
                          setScreeningNotes(app.screeningNotes || '');
                        }}
                        className="px-2.5 py-1 bg-emerald-800 hover:bg-emerald-900 dark:bg-emerald-700 dark:hover:bg-emerald-600 text-white font-semibold rounded cursor-pointer text-xs"
                      >
                        Screen &amp; Decide
                      </button>
                      {app.status !== 'ACCEPTED' && app.status !== 'REJECTED' && (
                        <button
                          type="button"
                          onClick={() => handleOpenRejectModal(app)}
                          className="px-2.5 py-1 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 font-semibold rounded cursor-pointer text-xs inline-flex items-center gap-1"
                        >
                          <XCircle className="w-3 h-3" /> Reject
                        </button>
                      )}
                      {app.status === 'OFFERED' && (
                        <button
                          onClick={() => handleStaffMigrateStudent(app.id)}
                          className="px-2.5 py-1 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold rounded cursor-pointer text-xs inline-flex items-center gap-1"
                          title="Migrate applicant directly to active Student account"
                        >
                          <UserCheck className="w-3 h-3" /> Migrate
                        </button>
                      )}
                      {user?.role === 'SUPER_ADMIN' && app.userId && app.userId !== user.id && (
                        <button
                          onClick={() => void actAsUser(app.userId)}
                          className="px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 font-semibold rounded cursor-pointer text-xs inline-flex items-center gap-1"
                          title="Act on behalf of this applicant"
                        >
                          <UserCheck className="w-3 h-3" /> Act As
                        </button>
                      )}
                      <button
                        onClick={() => onOpenPrintModal('ADMISSION_LETTER', { ...app, programmeName: programmes.find((p) => p.id === app.programmeId)?.name })}
                        className="px-2.5 py-1 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded cursor-pointer text-xs"
                      >
                        Letter
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Decision Modal / Drawer */}
          {selectedApp && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
              <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-xl w-full p-6 space-y-4 border border-slate-200 dark:border-slate-800 shadow-2xl">
                <div className="flex justify-between items-start border-b border-slate-100 dark:border-slate-800 pb-3">
                  <div>
                    <h3 className="font-bold text-slate-900 dark:text-white text-base">
                      Screening Application: {selectedApp.applicationNumber}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 uppercase">
                      {selectedApp.firstName} {selectedApp.lastName} • {selectedApp.stateOfOrigin} ({selectedApp.lga})
                    </p>
                  </div>
                  <button onClick={() => setSelectedApp(null)} className="text-slate-400 hover:text-slate-700 dark:hover:text-white">✕</button>
                </div>

                <div className="space-y-3">
                  <div>
                    <span className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase block mb-1">
                      Submitted O-Level Results (WAEC/NECO):
                    </span>
                    <div className="grid grid-cols-2 gap-2 text-xs bg-slate-50 dark:bg-slate-800/60 p-3 rounded-lg border border-slate-200 dark:border-slate-700">
                      {selectedApp.oLevelResults?.map((r, i) => (
                        <div key={i} className="flex justify-between border-b border-slate-200 dark:border-slate-700 pb-1">
                          <span className="text-slate-600 dark:text-slate-400">{r.subject}:</span>
                          <span className="font-bold font-mono text-emerald-800 dark:text-emerald-400">{r.grade}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase block mb-1">
                      Admission Decision
                    </label>
                    <select
                      value={decisionStatus}
                      onChange={(e: any) => setDecisionStatus(e.target.value)}
                      className="w-full text-xs p-2 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg"
                    >
                      <option value="OFFERED">Grant Provisional Offer of Admission (OFFERED)</option>
                      <option value="UNDER_REVIEW">Place Under Review (UNDER_REVIEW)</option>
                      <option value="REJECTED">Decline Application (REJECTED)</option>
                    </select>
                  </div>

                  <div>
                    <label className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase block mb-1">
                      Screening Notes &amp; Comments {decisionStatus === 'REJECTED' ? '*' : ''}
                    </label>
                    <textarea
                      rows={3}
                      value={screeningNotes}
                      onChange={(e) => setScreeningNotes(e.target.value)}
                      placeholder={
                        decisionStatus === 'REJECTED'
                          ? 'Required: specify the exact academic or documentary reason for rejecting this application...'
                          : 'Add official screening comments regarding qualification eligibility...'
                      }
                      className="w-full text-xs p-2 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg"
                    />
                  </div>
                </div>

                <div className="flex justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={() => setSelectedApp(null)}
                    disabled={decisionSaving}
                    className="px-4 py-2 text-xs bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 rounded-lg font-semibold cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={decisionSaving || (decisionStatus === 'REJECTED' && screeningNotes.trim().length < 3)}
                    onClick={() => handleDecisionSubmit(selectedApp.id)}
                    className={`px-4 py-2 text-xs font-semibold rounded-lg cursor-pointer disabled:opacity-50 ${
                      decisionStatus === 'REJECTED'
                        ? 'bg-red-700 hover:bg-red-800 text-white'
                        : 'bg-emerald-800 hover:bg-emerald-900 dark:bg-emerald-700 dark:hover:bg-emerald-600 text-white'
                    }`}
                  >
                    {decisionSaving ? 'Saving...' : 'Confirm & Publish Decision'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Full Applicant Profile Modal (Personal Data, Contact, Origin, O-Level, Docs, Screening History) */}
          {profileModalApp && (
            <div
              className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/70 p-4"
              role="dialog"
              aria-modal="true"
              aria-labelledby="applicant-full-profile-title"
            >
              <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-4xl w-full max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden border border-slate-200 dark:border-slate-800 shadow-2xl">
                <div className="shrink-0 flex flex-wrap justify-between items-start gap-4 p-5 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                  <div className="flex items-center gap-4">
                    <div className="w-16 h-20 rounded-xl border-2 border-emerald-700 bg-slate-100 dark:bg-slate-800 overflow-hidden flex items-center justify-center shrink-0">
                      {profileModalApp.photoUrl ? (
                        <img
                          src={profileModalApp.photoUrl}
                          alt={`${profileModalApp.firstName} ${profileModalApp.lastName}`}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <span className="text-[10px] text-slate-400 text-center px-1">No Photo</span>
                      )}
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-bold text-emerald-800 dark:text-emerald-400">
                          {profileModalApp.applicationNumber}
                        </span>
                        <span
                          className={`px-2 py-0.5 text-[10px] font-bold rounded-full ${
                            profileModalApp.status === 'OFFERED'
                              ? 'bg-amber-100 text-amber-800'
                              : profileModalApp.status === 'ACCEPTED'
                              ? 'bg-emerald-100 text-emerald-800'
                              : profileModalApp.status === 'REJECTED'
                              ? 'bg-red-100 text-red-800'
                              : 'bg-blue-100 text-blue-800'
                          }`}
                        >
                          {profileModalApp.status}
                        </span>
                      </div>
                      <h3 id="applicant-full-profile-title" className="text-lg font-black text-slate-900 dark:text-white uppercase mt-0.5">
                        {profileModalApp.firstName} {profileModalApp.otherNames || ''} {profileModalApp.lastName}
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {profileModalApp.programmeName || programmes.find((p) => p.id === profileModalApp.programmeId)?.name || profileModalApp.programmeId} · Applied{' '}
                        {profileModalApp.submittedAt ? new Date(profileModalApp.submittedAt).toLocaleDateString('en-GB') : 'Not yet submitted'}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setProfileModalApp(null)}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
                  >
                    ✕ Close
                  </button>
                </div>

                <div className="flex-1 min-h-0 p-5 overflow-y-auto space-y-5 text-xs">
                  {profileLoading && (
                    <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-semibold">
                      Loading verified applicant dossier...
                    </div>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {/* Personal Information */}
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2 bg-slate-50/50 dark:bg-slate-800/30">
                      <h4 className="font-black uppercase tracking-wider text-[11px] text-emerald-800 dark:text-emerald-400">
                        Personal Information
                      </h4>
                      <div className="grid grid-cols-2 gap-y-1.5 gap-x-3">
                        <span className="text-slate-500">Full Name:</span>
                        <span className="font-semibold text-slate-900 dark:text-white uppercase">
                          {profileModalApp.firstName} {profileModalApp.otherNames || ''} {profileModalApp.lastName}
                        </span>
                        <span className="text-slate-500">Gender:</span>
                        <span className="font-semibold">{profileModalApp.gender || 'Not specified'}</span>
                        <span className="text-slate-500">Date of Birth:</span>
                        <span className="font-semibold font-mono">{profileModalApp.dob || 'Not specified'}</span>
                        <span className="text-slate-500">Applicant ID:</span>
                        <span className="font-mono">{profileModalApp.userId || profileModalApp.id}</span>
                      </div>
                    </div>

                    {/* Contact & Address */}
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2 bg-slate-50/50 dark:bg-slate-800/30">
                      <h4 className="font-black uppercase tracking-wider text-[11px] text-emerald-800 dark:text-emerald-400">
                        Contact &amp; Residential Address
                      </h4>
                      <div className="grid grid-cols-2 gap-y-1.5 gap-x-3">
                        <span className="text-slate-500">Email Address:</span>
                        <span className="font-mono font-semibold break-all">{profileModalApp.email}</span>
                        <span className="text-slate-500">Phone Number:</span>
                        <span className="font-mono font-semibold">{profileModalApp.phone || 'Not provided'}</span>
                        <span className="text-slate-500">Residential Address:</span>
                        <span className="font-semibold">{profileModalApp.residentialAddress || 'Not provided'}</span>
                      </div>
                    </div>

                    {/* Origin & Identity */}
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2 bg-slate-50/50 dark:bg-slate-800/30">
                      <h4 className="font-black uppercase tracking-wider text-[11px] text-emerald-800 dark:text-emerald-400">
                        Origin &amp; Identity
                      </h4>
                      <div className="grid grid-cols-2 gap-y-1.5 gap-x-3">
                        <span className="text-slate-500">State of Origin:</span>
                        <span className="font-semibold">{profileModalApp.stateOfOrigin || 'Not specified'}</span>
                        <span className="text-slate-500">LGA of Origin:</span>
                        <span className="font-semibold">{profileModalApp.lga || 'Not specified'}</span>
                        <span className="text-slate-500">Nationality:</span>
                        <span className="font-semibold">{profileModalApp.nationality || 'Nigerian'}</span>
                      </div>
                    </div>

                    {/* Programme & Academic Qualifications */}
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2 bg-slate-50/50 dark:bg-slate-800/30">
                      <h4 className="font-black uppercase tracking-wider text-[11px] text-emerald-800 dark:text-emerald-400">
                        Programme &amp; Entry Qualifications
                      </h4>
                      <div className="grid grid-cols-2 gap-y-1.5 gap-x-3">
                        <span className="text-slate-500">Programme:</span>
                        <span className="font-semibold">
                          {profileModalApp.programmeName || programmes.find((p) => p.id === profileModalApp.programmeId)?.name || '—'}
                        </span>
                        <span className="text-slate-500">Exam Body / No:</span>
                        <span className="font-mono font-semibold">
                          {profileModalApp.oLevelResults?.[0]?.examType || 'SSCE'} · {profileModalApp.oLevelResults?.[0]?.examNumber || 'N/A'}
                        </span>
                        <span className="text-slate-500">Reviewed By:</span>
                        <span className="font-semibold">{profileModalApp.reviewedBy || 'Pending Review'}</span>
                        <span className="text-slate-500">Decision Date:</span>
                        <span className="font-semibold">
                          {profileModalApp.decisionAt ? new Date(profileModalApp.decisionAt).toLocaleString('en-GB') : '—'}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* O-Level Results Table */}
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                    <div className="bg-slate-100 dark:bg-slate-800 px-4 py-2.5 font-black uppercase tracking-wider text-[11px] text-slate-700 dark:text-slate-200">
                      Submitted O-Level Examination Results ({profileModalApp.oLevelResults?.length || 0} Subjects)
                    </div>
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 font-bold">
                        <tr>
                          <th className="p-2.5">Subject</th>
                          <th className="p-2.5">Exam Body</th>
                          <th className="p-2.5">Exam Number</th>
                          <th className="p-2.5 text-center">Grade</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                        {(profileModalApp.oLevelResults || []).map((row, idx) => (
                          <tr key={`${row.subject}-${idx}`}>
                            <td className="p-2.5 font-semibold text-slate-900 dark:text-white">{row.subject}</td>
                            <td className="p-2.5 font-mono">{row.examType || 'SSCE'}</td>
                            <td className="p-2.5 font-mono">{row.examNumber || '—'}</td>
                            <td className="p-2.5 text-center font-mono font-black text-emerald-800 dark:text-emerald-400">
                              {row.grade}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Uploaded Documents */}
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5">
                    <h4 className="font-black uppercase tracking-wider text-[11px] text-emerald-800 dark:text-emerald-400">
                      Uploaded Credentials &amp; Passport Photo
                    </h4>
                    <div className="flex flex-wrap gap-2">
                      {profileModalApp.photoUrl && (
                        <a
                          href={profileModalApp.photoUrl}
                          download={`passport-${profileModalApp.applicationNumber.replace(/\//g, '-')}.jpg`}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-semibold hover:bg-slate-100"
                        >
                          <ExternalLink className="w-3.5 h-3.5" /> Download Passport Photograph
                        </a>
                      )}
                    </div>
                    {Array.isArray(profileModalApp.uploadedDocuments) && profileModalApp.uploadedDocuments.length > 0 ? (
                      <div className="space-y-2 pt-1">
                        {profileModalApp.uploadedDocuments.map((doc) => (
                          <div
                            key={doc.id}
                            className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg border border-emerald-200 dark:border-emerald-900/50 bg-emerald-50/70 dark:bg-emerald-950/30"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <FileText className="w-4 h-4 text-emerald-700 shrink-0" />
                              <div className="min-w-0">
                                <div className="font-bold text-slate-900 dark:text-white truncate">
                                  {doc.label || doc.fileName || 'Supporting Document'}
                                </div>
                                <div className="text-[11px] text-slate-500 truncate">
                                  {doc.fileName || 'Attachment'}
                                  {doc.fileSize ? ` · ${Math.max(1, Math.round(doc.fileSize / 1024))} KB` : ''}
                                </div>
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={docDownloadBusyId === doc.id}
                                onClick={() => void handleProtectedDocAction(doc, 'view')}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-semibold hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                              >
                                <Eye className="w-3 h-3" /> View
                              </button>
                              <button
                                type="button"
                                disabled={docDownloadBusyId === doc.id}
                                onClick={() => void handleProtectedDocAction(doc, 'download')}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-800 text-white font-semibold hover:bg-emerald-900 cursor-pointer disabled:opacity-50"
                              >
                                <Download className="w-3 h-3" /> Download
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-slate-500">No additional PDF/scan credential attachments uploaded on file.</p>
                    )}
                  </div>

                  {/* Screening History & Current Notes */}
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2">
                    <h4 className="font-black uppercase tracking-wider text-[11px] text-emerald-800 dark:text-emerald-400 flex items-center gap-1.5">
                      <History className="w-3.5 h-3.5" /> Screening Notes &amp; Audit History
                    </h4>
                    {profileModalApp.screeningNotes && (
                      <div className={`p-3 rounded-lg border text-xs ${
                        profileModalApp.status === 'REJECTED'
                          ? 'bg-red-50 border-red-200 text-red-900'
                          : 'bg-slate-50 border-slate-200 text-slate-800 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-200'
                      }`}>
                        <span className="font-bold">Latest Screening Note: </span>
                        {profileModalApp.screeningNotes}
                      </div>
                    )}
                    {Array.isArray(profileModalApp.screeningHistory) && profileModalApp.screeningHistory.length > 0 ? (
                      <div className="space-y-2">
                        {profileModalApp.screeningHistory.map((entry, idx) => (
                          <div key={idx} className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex flex-wrap justify-between gap-2">
                            <div>
                              <span className="font-bold">{entry.status}</span> · by {entry.actorEmail || entry.actorRole || entry.actorId || 'Officer'}
                              {entry.notes && <p className="text-slate-600 dark:text-slate-300 mt-0.5">{entry.notes}</p>}
                            </div>
                            <span className="text-[11px] text-slate-500 font-mono">
                              {entry.timestamp ? new Date(entry.timestamp).toLocaleString('en-GB') : '—'}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-slate-500">No prior screening actions recorded yet.</p>
                    )}
                  </div>
                </div>

                <div className="shrink-0 p-4 border-t border-slate-200 dark:border-slate-800 flex flex-wrap justify-between items-center gap-2 bg-slate-50 dark:bg-slate-900">
                  <button
                    type="button"
                    onClick={() => setProfileModalApp(null)}
                    className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-bold cursor-pointer"
                  >
                    Close
                  </button>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedApp(profileModalApp);
                        setDecisionStatus(profileModalApp.status === 'REJECTED' ? 'REJECTED' : 'OFFERED');
                        setScreeningNotes(profileModalApp.screeningNotes || '');
                      }}
                      className="px-4 py-2 rounded-lg bg-emerald-800 hover:bg-emerald-900 text-white text-xs font-bold cursor-pointer"
                    >
                      Screen / Grant Admission
                    </button>
                    {profileModalApp.status !== 'ACCEPTED' && profileModalApp.status !== 'REJECTED' && (
                      <button
                        type="button"
                        onClick={() => handleOpenRejectModal(profileModalApp)}
                        className="px-4 py-2 rounded-lg bg-red-700 hover:bg-red-800 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <XCircle className="w-3.5 h-3.5" /> Reject Application
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Mandatory-Comment Reject Application Confirmation Modal */}
          {rejectModalApp && (
            <div
              className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/70 p-4"
              role="dialog"
              aria-modal="true"
              aria-labelledby="reject-application-title"
            >
              <form
                onSubmit={handleConfirmReject}
                className="bg-white dark:bg-slate-900 rounded-2xl max-w-lg w-full p-6 space-y-4 border border-red-200 dark:border-red-900 shadow-2xl"
              >
                <div className="flex items-start justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-xl bg-red-100 text-red-700 flex items-center justify-center shrink-0">
                      <AlertTriangle className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 id="reject-application-title" className="text-base font-black text-slate-900 dark:text-white">
                        Reject Admission Application
                      </h3>
                      <p className="text-xs text-slate-500">
                        Ref: <span className="font-mono font-bold">{rejectModalApp.applicationNumber}</span> ·{' '}
                        <span className="uppercase font-semibold">{rejectModalApp.firstName} {rejectModalApp.lastName}</span>
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setRejectModalApp(null)}
                    disabled={decisionSaving}
                    className="text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    ✕
                  </button>
                </div>

                <p className="text-xs text-slate-600 dark:text-slate-300">
                  Declining an application requires an explicit reason that will be saved to the admission audit trail and shown on the applicant&apos;s portal status card.
                </p>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                    Rejection Reason / Screening Comment *
                  </label>
                  <textarea
                    required
                    rows={4}
                    value={rejectComment}
                    onChange={(e) => setRejectComment(e.target.value)}
                    placeholder="e.g. Does not meet minimum 5 O-Level credit passes including English Language and Mathematics."
                    className="w-full p-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                  />
                </div>

                <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={() => setRejectModalApp(null)}
                    disabled={decisionSaving}
                    className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-bold cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={decisionSaving || rejectComment.trim().length < 3}
                    className="px-4 py-2 rounded-lg bg-red-700 hover:bg-red-800 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                  >
                    {decisionSaving ? 'Recording Rejection...' : 'Confirm Reject Application'}
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      )}

      {/* APPLICANT VIEW: Application Status or Admission Form */}
      {!isStaff && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* Status Tracker Card (if application exists) */}
          <div className="lg:col-span-1 space-y-4">
            <div className="bg-white rounded-2xl p-6 border border-slate-200 shadow-xs space-y-4">
              <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <FileText className="w-4 h-4 text-emerald-800" /> Application Status
              </h2>

              {myApp ? (
                <div className="space-y-4">
                  <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2 text-xs">
                    <div className="flex justify-between">
                      <span className="text-slate-500">Reference:</span>
                      <span className="font-mono font-bold text-emerald-900">{myApp.applicationNumber}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Applicant:</span>
                      <span className="font-semibold uppercase">{myApp.firstName} {myApp.lastName}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Programme:</span>
                      <span className="font-semibold text-right">
                        {programmes.find((p) => p.id === myApp.programmeId)?.name || 'Agricultural Technology'}
                      </span>
                    </div>
                    <div className="flex justify-between items-center pt-2 border-t border-slate-200">
                      <span className="text-slate-500 font-semibold">Status:</span>
                      <span
                        className={`px-2.5 py-0.5 font-bold rounded-full text-[11px] ${
                          myApp.status === 'OFFERED'
                            ? 'bg-amber-100 text-amber-800'
                            : myApp.status === 'ACCEPTED'
                            ? 'bg-emerald-100 text-emerald-800'
                            : myApp.status === 'REJECTED'
                            ? 'bg-red-100 text-red-800'
                            : 'bg-blue-100 text-blue-800'
                        }`}
                      >
                        {myApp.status}
                      </span>
                    </div>
                    {(myApp.status === 'OFFERED' || myApp.status === 'ACCEPTED') && (
                      <div className="flex items-center gap-1.5 pt-2 border-t border-slate-200 text-[11px] text-slate-600 font-medium">
                        <Lock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                        <span>Passport photograph is locked following admission offer.</span>
                      </div>
                    )}
                    {Array.isArray(myApp.uploadedDocuments) && myApp.uploadedDocuments.length > 0 && (
                      <div className="pt-2 border-t border-slate-200 space-y-1.5">
                        <span className="text-[11px] font-bold text-slate-700 block">
                          Supporting Documents ({myApp.uploadedDocuments.length})
                        </span>
                        <div className="space-y-1">
                          {myApp.uploadedDocuments.map((doc) => (
                            <div key={doc.id} className="flex items-center justify-between gap-2 text-[11px] bg-white px-2.5 py-1.5 rounded border border-slate-200">
                              <span className="truncate font-semibold text-slate-800">{doc.label || doc.fileName}</span>
                              <button
                                type="button"
                                onClick={() => void handleProtectedDocAction(doc, 'download')}
                                className="text-emerald-800 font-bold hover:underline shrink-0 cursor-pointer"
                              >
                                Download
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {myApp.status === 'OFFERED' && (
                    <div className="p-4 bg-emerald-50 border border-emerald-300 rounded-xl space-y-3">
                      <div className="flex items-center gap-2 text-emerald-900 font-bold text-sm">
                        <Award className="w-5 h-5 text-amber-600" /> Provisional Offer Ready!
                      </div>
                      <p className="text-xs text-slate-600 leading-relaxed">
                        You have been officially offered admission into EDOCASTI. Accept the offer below to proceed to matriculation and student profile activation.
                      </p>

                      <div className="flex flex-col gap-2 pt-1">
                        <button
                          onClick={() => onOpenPrintModal('ADMISSION_LETTER', myApp)}
                          className="w-full py-2 bg-white hover:bg-slate-50 text-emerald-800 font-bold text-xs rounded-lg border border-emerald-300 flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <Printer className="w-4 h-4" /> View / Print Offer Letter
                        </button>

                        <button
                          onClick={() => handleAcceptOffer(myApp.id)}
                          className="w-full py-2 bg-emerald-800 hover:bg-emerald-900 text-white font-bold text-xs rounded-lg flex items-center justify-center gap-1.5 shadow-sm cursor-pointer"
                        >
                          <CheckCircle className="w-4 h-4" /> Accept Admission Offer Now
                        </button>
                      </div>
                    </div>
                  )}

                  {myApp.status === 'ACCEPTED' && (
                    <div className="p-4 bg-emerald-100 border border-emerald-300 rounded-xl space-y-2 text-xs text-emerald-900">
                      <div className="font-bold flex items-center gap-1">
                        <CheckCircle className="w-4 h-4" /> Admission Offer Accepted
                      </div>
                      <p>Your student profile is active. You can now access course registration and fee settlement.</p>
                      <button
                        onClick={onGoToStudentWorkspace}
                        className="w-full py-2 bg-emerald-800 text-white font-semibold rounded-lg mt-2 cursor-pointer"
                      >
                        Go to Student Workspace →
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-center py-6 text-xs text-slate-500 space-y-3">
                  <p>You have not submitted an admission application yet for the {settings?.currentSession || '2025/2026'} academic session.</p>
                  <p className="text-slate-400">Fill in the form on the right to apply.</p>
                </div>
              )}
            </div>

            <div className="bg-amber-50 rounded-2xl p-4 border border-amber-200 text-xs text-amber-900 space-y-2">
              <span className="font-bold uppercase tracking-wider block">Admissions Helpdesk</span>
              <p>For inquiries regarding O-Level subject combinations, contact the admissions office at <strong>{settings?.contactEmail || 'admissions@edocasti.edu.ng'}</strong>.</p>
            </div>
          </div>

          {/* Programme catalogue: applicants review programme requirements before opening the form. */}
          {!myApp && !showApplicationForm && (
            <div className="lg:col-span-2 space-y-5">
              <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-6 space-y-2">
                <span className="text-xs font-bold uppercase tracking-wider text-emerald-800">Available Programmes</span>
                <h2 className="text-xl font-bold text-slate-900">Choose a Programme</h2>
                <p className="text-sm text-slate-600">Review each programme's description, duration and admission requirements before applying.</p>
              </div>
              {programmes.length === 0 ? (
                <div className="bg-white rounded-xl border border-slate-200 p-6 text-sm text-slate-600">
                  {loading ? 'Loading available programmes…' : 'No programmes are currently published for admission. Please contact the Admissions Office.'}
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {programmes.map((programme) => (
                    <article key={programme.id} className="bg-white rounded-2xl border border-slate-200 shadow-xs p-5 flex flex-col gap-3">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-800">{programme.qualification}</span>
                          <h3 className="text-base font-bold text-slate-900 mt-1">{programme.name}</h3>
                          <p className="text-xs text-slate-500 mt-1">{programme.code} · {programme.durationYears} {programme.durationYears === 1 ? 'year' : 'years'}</p>
                        </div>
                        <span className="shrink-0 rounded-lg bg-emerald-50 text-emerald-800 px-2.5 py-1 text-[11px] font-bold">{programme.qualification}</span>
                      </div>
                      <p className="text-sm text-slate-600 leading-relaxed">{programme.description}</p>
                      <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-2">
                        <h4 className="text-xs font-bold uppercase tracking-wider text-slate-800">Admission Requirements</h4>
                        {programme.requirements?.length ? (
                          <ul className="list-disc pl-5 space-y-1 text-xs text-slate-700">
                            {programme.requirements.map((requirement, index) => <li key={index}>{requirement}</li>)}
                          </ul>
                        ) : (
                          <p className="text-xs text-slate-500">Specific requirements have not yet been provided. Contact the Admissions Office to confirm eligibility before applying.</p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedProgrammeId(programme.id);
                          setFormData((current) => ({ ...current, programmeId: programme.id }));
                          setShowApplicationForm(true);
                          window.scrollTo({ top: 0, behavior: 'smooth' });
                        }}
                        className="mt-auto w-full rounded-xl bg-emerald-800 hover:bg-emerald-900 text-white font-bold text-sm py-3 cursor-pointer"
                      >
                        Apply for this Programme
                      </button>
                    </article>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Application form is shown only after an applicant selects a programme. */}
          {!myApp && showApplicationForm && (
            <div className="lg:col-span-2">
              <div className="bg-white rounded-2xl p-6 sm:p-8 border border-slate-200 shadow-xs space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <span className="text-xs font-bold text-emerald-800 uppercase tracking-wider">
                  Online Screening Form
                </span>
                <h2 className="text-xl font-bold text-slate-900 mt-0.5">
                  Application for {programmes.find((programme) => programme.id === (selectedProgrammeId || formData.programmeId))?.name || 'Selected Programme'}
                </h2>
                <p className="text-xs text-slate-500 mt-1">Complete the applicant information and O-Level results for the programme you selected.</p>
                </div>
                <button type="button" onClick={() => setShowApplicationForm(false)} className="px-3 py-2 text-xs font-semibold rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer">Back to programmes</button>
              </div>

              <form onSubmit={handleSubmitApplication} className="space-y-6 text-xs">
                {/* Step 1: Biodata & Passport Photo */}
                <div className="space-y-3 border-b border-slate-100 pb-5">
                  <h3 className="font-bold uppercase tracking-wider text-[11px] text-emerald-800">
                    1. Applicant Personal Information &amp; Passport Photo
                  </h3>
                  <div className="flex flex-wrap items-center gap-4 p-3 rounded-xl bg-slate-50 border border-slate-200">
                    <div className="w-16 h-20 rounded-lg border-2 border-emerald-700 bg-white overflow-hidden flex items-center justify-center shrink-0">
                      {formData.photoUrl ? (
                        <img
                          src={formData.photoUrl}
                          alt="Applicant Passport"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <span className="text-[10px] text-slate-400 text-center px-1">No Photo</span>
                      )}
                    </div>
                    <div className="space-y-1 flex-1 min-w-[200px]">
                      <div className="font-bold text-slate-800">Upload Passport Photograph</div>
                      <p className="text-[11px] text-slate-500">
                        Automatically used on your Admission Letter, Student ID Card, and Transcript upon matriculation.
                      </p>
                      {isPhotoLocked ? (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-200 text-slate-700 font-semibold rounded-lg">
                          <Lock className="w-3.5 h-3.5 text-amber-600" /> Passport Photo Locked After Admission Offer
                        </span>
                      ) : (
                        <label className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-800 hover:bg-emerald-900 text-white font-semibold rounded-lg cursor-pointer">
                          <Upload className="w-3.5 h-3.5" /> Select Passport Photo
                          <input type="file" accept="image/*" onChange={handlePhotoUpload} className="hidden" />
                        </label>
                      )}
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-slate-600 font-semibold mb-1">First Name</label>
                      <input
                        type="text"
                        required
                        value={formData.firstName}
                        onChange={(e) => setFormData({ ...formData, firstName: e.target.value })}
                        className="w-full p-2.5 border border-slate-300 rounded-lg text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-600 font-semibold mb-1">Last Name / Surname</label>
                      <input
                        type="text"
                        required
                        value={formData.lastName}
                        onChange={(e) => setFormData({ ...formData, lastName: e.target.value })}
                        className="w-full p-2.5 border border-slate-300 rounded-lg text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-600 font-semibold mb-1">Gender</label>
                      <select
                        value={formData.gender}
                        onChange={(e) => setFormData({ ...formData, gender: e.target.value })}
                        className="w-full p-2.5 border border-slate-300 rounded-lg text-xs"
                      >
                        <option value="Male">Male</option>
                        <option value="Female">Female</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-slate-600 font-semibold mb-1">Date of Birth</label>
                      <input
                        type="date"
                        required
                        value={formData.dob}
                        onChange={(e) => setFormData({ ...formData, dob: e.target.value })}
                        className="w-full p-2.5 border border-slate-300 rounded-lg text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-600 font-semibold mb-1">State of Origin</label>
                      <select required value={formData.stateOfOrigin} onChange={(e) => setFormData({ ...formData, stateOfOrigin: e.target.value, lga: '' })} className="w-full p-2.5 border border-slate-300 rounded-lg text-xs bg-white">
                        <option value="">Select state / FCT</option>
                        {stateOptions.map((state) => <option key={state} value={state}>{state}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="block text-slate-600 font-semibold mb-1">LGA of Origin</label>
                      <select required disabled={!formData.stateOfOrigin} value={formData.lga} onChange={(e) => setFormData({ ...formData, lga: e.target.value })} className="w-full p-2.5 border border-slate-300 rounded-lg text-xs bg-white disabled:bg-slate-100">
                        <option value="">{formData.stateOfOrigin ? 'Select LGA' : 'Select state first'}</option>
                        {lgaOptions.map((lga) => <option key={lga} value={lga}>{lga}</option>)}
                      </select>
                    </div>
                  </div>
                </div>

                {/* Step 2: Programme Choice */}
                <div className="space-y-3 border-b border-slate-100 pb-5">
                  <h3 className="font-bold text-slate-800 uppercase tracking-wider text-[11px] text-emerald-800">
                    2. Programme of Choice
                  </h3>
                  <div>
                    <label className="block text-slate-600 font-semibold mb-1">Select Academic Programme</label>
                    <select
                      value={formData.programmeId}
                      onChange={(e) => setFormData({ ...formData, programmeId: e.target.value })}
                      className="w-full p-2.5 border border-slate-300 rounded-lg text-xs bg-white"
                    >
                      {programmes.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.qualification} - {p.durationYears} Years)
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Step 3: O-Level Examination Grades */}
                <div className="space-y-3 border-b border-slate-100 pb-5">
                  <h3 className="font-bold text-slate-800 uppercase tracking-wider text-[11px] text-emerald-800">
                    3. O-Level Examination Records (WAEC / NECO / NABTEB)
                  </h3>

                  <div className="grid grid-cols-2 gap-3 mb-3">
                    <div>
                      <label className="block text-slate-600 font-semibold mb-1">Examination Body</label>
                      <select
                        value={formData.examType}
                        onChange={(e) => setFormData({ ...formData, examType: e.target.value })}
                        className="w-full p-2.5 border border-slate-300 rounded-lg text-xs"
                      >
                        <option value="WAEC">WAEC (SSCE)</option>
                        <option value="NECO">NECO (SSCE)</option>
                        <option value="NABTEB">NABTEB</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-slate-600 font-semibold mb-1">Candidate Exam Number</label>
                      <input
                        type="text"
                        required
                        value={formData.examNumber}
                        onChange={(e) => setFormData({ ...formData, examNumber: e.target.value })}
                        placeholder="e.g. 4201992011"
                        className="w-full p-2.5 border border-slate-300 rounded-lg text-xs font-mono"
                      />
                    </div>
                  </div>

                  <div className="space-y-3 bg-slate-50 p-4 rounded-xl border border-slate-200">
                    <div className="grid grid-cols-12 gap-2 font-semibold text-slate-600 pb-1">
                      <span className="col-span-7">Subject Name</span>
                      <span className="col-span-4">Grade Attained</span>
                      <span className="col-span-1" aria-label="Remove subject"></span>
                    </div>

                    {oLevelResults.map((result, index) => (
                      <div key={result.id} className="grid grid-cols-12 gap-2 items-center">
                        <select
                          required
                          value={result.subject}
                          onChange={(e) => updateOLevelResult(result.id, 'subject', e.target.value)}
                          className="col-span-7 min-w-0 p-2 bg-white border border-slate-300 rounded text-xs"
                        >
                          <option value="">Select subject</option>
                          {oLevelSubjects.map((subject) => (
                            <option
                              key={subject}
                              value={subject}
                              disabled={
                                oLevelResults.some(
                                  (item) => item.id !== result.id && item.subject === subject
                                )
                              }
                            >
                              {subject}
                            </option>
                          ))}
                        </select>

                        <select
                          required
                          value={result.grade}
                          onChange={(e) => updateOLevelResult(result.id, 'grade', e.target.value)}
                          className="col-span-4 min-w-0 p-2 bg-white border border-slate-300 rounded text-xs font-bold font-mono"
                        >
                          {['A1', 'B2', 'B3', 'C4', 'C5', 'C6', 'D7', 'E8', 'F9'].map((grade) => (
                            <option key={grade} value={grade}>{grade}</option>
                          ))}
                        </select>

                        <button
                          type="button"
                          onClick={() => removeOLevelSubject(result.id)}
                          disabled={oLevelResults.length <= 5}
                          title={oLevelResults.length <= 5 ? 'At least five subjects are required' : `Remove subject ${index + 1}`}
                          className="col-span-1 text-red-600 hover:text-red-800 disabled:text-slate-300 disabled:cursor-not-allowed font-bold"
                          aria-label={`Remove subject ${index + 1}`}
                        >
                          ×
                        </button>
                      </div>
                    ))}

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                      <span className="text-[11px] text-slate-500">
                        {oLevelResults.length} subjects added. At least five are required.
                      </span>
                      <button
                        type="button"
                        onClick={addOLevelSubject}
                        disabled={oLevelResults.length >= oLevelSubjects.length}
                        className="px-3 py-2 bg-white border border-emerald-700 text-emerald-800 hover:bg-emerald-50 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg text-xs font-bold"
                      >
                        + Add Subject
                      </button>
                    </div>
                  </div>
                </div>

                {/* Step 4: Additional Supporting Documents */}
                <div className="space-y-3 border-b border-slate-100 pb-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h3 className="font-bold text-slate-800 uppercase tracking-wider text-[11px] text-emerald-800">
                        4. Additional Supporting Documents
                      </h3>
                      <p className="text-xs text-slate-600 mt-1">
                        Upload any additional documents required to support your admission application. You can specify the document name before uploading it.
                      </p>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        Accepted formats: PDF, JPG and PNG. Upload clear, readable documents.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={addSupportingDocRow}
                      className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-emerald-700 text-emerald-800 hover:bg-emerald-50 rounded-lg text-xs font-bold cursor-pointer shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5" /> Add Supporting Document
                    </button>
                  </div>

                  {supportingDocs.length > 0 && (
                    <div className="space-y-3 bg-slate-50 p-4 rounded-xl border border-slate-200">
                      {supportingDocs.map((row, idx) => (
                        <div
                          key={row.localId}
                          className="bg-white rounded-xl border border-slate-200 p-3 space-y-2"
                        >
                          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                            <div className="md:col-span-5">
                              <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                                Document Name *
                              </label>
                              <input
                                type="text"
                                value={row.label}
                                onChange={(e) => updateSupportingDocLabel(row.localId, e.target.value)}
                                placeholder="e.g. Birth Certificate, LGA Certificate, Testimonial"
                                className="w-full p-2 bg-white border border-slate-300 rounded-lg text-xs"
                              />
                            </div>

                            <div className="md:col-span-5">
                              <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                                File Attachment (PDF, JPG, PNG · max 5MB)
                              </label>
                              <label
                                className={`inline-flex items-center gap-2 px-3 py-2 rounded-lg border text-xs font-bold cursor-pointer w-full justify-center ${
                                  !row.label.trim()
                                    ? 'border-slate-200 bg-slate-100 text-slate-400'
                                    : row.doc
                                    ? 'border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100'
                                    : 'border-emerald-700 bg-white text-emerald-800 hover:bg-emerald-50'
                                }`}
                                onClick={(ev) => {
                                  if (!row.label.trim()) {
                                    ev.preventDefault();
                                    setSupportingDocs((prev) =>
                                      prev.map((r) =>
                                        r.localId === row.localId
                                          ? { ...r, error: 'Enter the document name first before uploading.' }
                                          : r
                                      )
                                    );
                                  }
                                }}
                              >
                                <Upload className="w-3.5 h-3.5 shrink-0" />
                                <span className="truncate">
                                  {row.uploading
                                    ? 'Uploading...'
                                    : row.doc
                                    ? `Replace (${row.doc.fileName})`
                                    : 'Upload File'}
                                </span>
                                <input
                                  type="file"
                                  accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                                  disabled={row.uploading}
                                  onChange={(e) => {
                                    const file = e.target.files?.[0];
                                    e.target.value = '';
                                    void handleSupportingDocUpload(row.localId, file);
                                  }}
                                  className="hidden"
                                />
                              </label>
                            </div>

                            <div className="md:col-span-2 flex justify-end">
                              <button
                                type="button"
                                onClick={() => removeSupportingDocRow(row.localId)}
                                className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-red-200 text-red-700 hover:bg-red-50 text-xs font-bold cursor-pointer"
                                aria-label={`Remove supporting document ${idx + 1}`}
                              >
                                <Trash2 className="w-3.5 h-3.5" /> Remove
                              </button>
                            </div>
                          </div>

                          {row.doc && (
                            <div className="flex items-center justify-between text-[11px] text-emerald-800 bg-emerald-50/70 px-2.5 py-1.5 rounded-lg border border-emerald-200">
                              <span className="font-semibold truncate">
                                ✓ Uploaded: {row.doc.fileName}
                                {row.doc.fileSize ? ` (${Math.max(1, Math.round(row.doc.fileSize / 1024))} KB)` : ''}
                              </span>
                            </div>
                          )}

                          {row.error && (
                            <p className="text-[11px] font-semibold text-red-700">{row.error}</p>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="pt-2">
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full py-3 bg-emerald-800 hover:bg-emerald-900 text-white font-bold rounded-xl text-sm transition flex items-center justify-center gap-2 cursor-pointer shadow-md"
                  >
                    <Send className="w-4 h-4" />
                    {myApp ? 'Update & Re-Submit Application' : 'Submit Admission Application Online'}
                  </button>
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
