import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../services/api';

type Status = {
  seeded: boolean;
  createdAt: string | null;
  recordCount: number;
  conflicts: Array<{ collection: string; id: string; issue: 'missing' | 'changed'; changedFields: string[] }>;
  counts?: Record<string, number>;
};

type PendingAction = 'seed' | 'unseed' | 'preserve' | 'empty' | 'reseed' | 'seed-general-agric' | null;

type GeneralAgricSeedSummary = {
  message: string;
  department: { id: string; code: string; name: string; status: 'Created' | 'Already Exists' };
  programme: { id: string; code: string; name: string; qualification: string; status: 'Created' | 'Already Exists' };
  coursesByGroup: Array<{
    groupLabel: string;
    courses: Array<{ id: string; code: string; title: string; level: string; semester: string; status: 'Created' | 'Already Exists' }>;
  }>;
  totalCourses: number;
  createdCoursesCount: number;
  existingCoursesCount: number;
};

interface Props {
  onDataChanged?: () => void;
}

export const SuperAdminDemoDataControls: React.FC<Props> = ({ onDataChanged }) => {
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const [message, setMessage] = useState('');
  const [agricSummary, setAgricSummary] = useState<GeneralAgricSeedSummary | null>(null);

  const refresh = useCallback(async () => {
    try {
      const result = await api.getStagingDemoDataStatus();
      setStatus({
        seeded: result.seeded,
        createdAt: result.createdAt,
        recordCount: result.recordCount,
        conflicts: result.conflicts ?? [],
        counts: result.counts,
      });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to read demo data status.');
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const canPreserveStudent =
    status?.conflicts.length === 1 &&
    status.conflicts[0].collection === 'students' &&
    status.conflicts[0].id === 'demo-e2e-student-agric' &&
    status.conflicts[0].issue === 'changed' &&
    status.conflicts[0].changedFields.length === 1 &&
    status.conflicts[0].changedFields[0] === 'photoUrl';

  const confirmTextMap: Record<Exclude<PendingAction, null>, string> = {
    seed: 'Create labelled academic workflow test records (department, programme, courses, student, registration, result) using existing demo accounts?',
    unseed: 'Remove the tracked demo workflow records? Unseed stops safely if any seeded record has been modified.',
    preserve: 'Preserve the edited demo student record and photo, remove unchanged demo records, and restore Exam Officer account fields?',
    empty: 'Empty all departments, programmes, courses, students, admissions, registrations, results, invoices, and documents while keeping all user accounts intact?',
    reseed: 'Reseed all default college departments, programmes, courses, students, fee schedules, and sample results while preserving existing user accounts?',
    'seed-general-agric':
      'This operation will create or verify the General Agriculture department, Agricultural Technology programme, and its 12 ND courses. Existing matching records will not be duplicated.',
  };

  const executePendingAction = async () => {
    if (!pendingAction) return;
    const action = pendingAction;
    setPendingAction(null);
    setBusy(true);
    setMessage('');
    if (action !== 'seed-general-agric') {
      setAgricSummary(null);
    }
    try {
      let result: { message: string };
      if (action === 'seed') {
        result = await api.seedStagingDemoData();
      } else if (action === 'unseed') {
        result = await api.unseedStagingDemoData();
      } else if (action === 'preserve') {
        result = await api.preserveEditedDemoStudentAndClean();
      } else if (action === 'empty') {
        result = await api.emptyDatabaseExceptUsers();
      } else if (action === 'seed-general-agric') {
        const agricRes = await api.seedGeneralAgricDemoData();
        setAgricSummary({
          message: agricRes.message,
          department: agricRes.department,
          programme: agricRes.programme,
          coursesByGroup: agricRes.coursesByGroup,
          totalCourses: agricRes.totalCourses,
          createdCoursesCount: agricRes.createdCoursesCount,
          existingCoursesCount: agricRes.existingCoursesCount,
        });
        result = agricRes;
      } else {
        result = await api.reseedDefaultPortalData();
      }
      setMessage(result.message);
      await refresh();
      onDataChanged?.();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The database control action failed.');
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-2xl border border-amber-300 bg-amber-50 dark:bg-amber-950/20 dark:border-amber-800 p-5 space-y-3">
      <div>
        <p className="text-[11px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300">
          Super Admin only · Database &amp; Demo Workflow Controls
        </p>
        <h3 className="text-base font-black text-slate-900 dark:text-white">
          Demo Academic Workflow Data &amp; Database Reset
        </h3>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Empty operational data while preserving all user accounts, reseed default college records, or toggle labelled workflow test records (HOD registration approval → Lecturer score entry → HOD result approval → Exam Officer moderation).
        </p>
      </div>

      {status?.counts && (
        <div className="flex flex-wrap gap-2 text-[11px] text-slate-700 dark:text-slate-200">
          <span className="rounded-md bg-white/80 dark:bg-slate-900 px-2.5 py-1 border border-amber-200 dark:border-amber-800">
            Users preserved: <strong>{status.counts.users ?? 0}</strong>
          </span>
          <span className="rounded-md bg-white/80 dark:bg-slate-900 px-2.5 py-1 border border-amber-200 dark:border-amber-800">
            Depts: <strong>{status.counts.departments ?? 0}</strong>
          </span>
          <span className="rounded-md bg-white/80 dark:bg-slate-900 px-2.5 py-1 border border-amber-200 dark:border-amber-800">
            Programmes: <strong>{status.counts.programmes ?? 0}</strong>
          </span>
          <span className="rounded-md bg-white/80 dark:bg-slate-900 px-2.5 py-1 border border-amber-200 dark:border-amber-800">
            Courses: <strong>{status.counts.courses ?? 0}</strong>
          </span>
          <span className="rounded-md bg-white/80 dark:bg-slate-900 px-2.5 py-1 border border-amber-200 dark:border-amber-800">
            Students: <strong>{status.counts.students ?? 0}</strong>
          </span>
          <span className="rounded-md bg-white/80 dark:bg-slate-900 px-2.5 py-1 border border-amber-200 dark:border-amber-800">
            Results: <strong>{status.counts.results ?? 0}</strong>
          </span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2.5">
        <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
          {status === null ? 'Checking status…' : status.seeded ? `Demo workflow seeded · ${status.recordCount} tracked changes` : 'Demo workflow not seeded'}
        </span>
        <button
          type="button"
          disabled={busy || status?.seeded !== false}
          onClick={() => setPendingAction('seed')}
          className="rounded-lg bg-emerald-800 hover:bg-emerald-900 px-3.5 py-2 text-xs font-bold text-white disabled:opacity-50 cursor-pointer"
        >
          {busy ? 'Working…' : 'Seed test data'}
        </button>
        <button
          type="button"
          disabled={busy || status?.seeded !== true}
          onClick={() => setPendingAction('unseed')}
          className="rounded-lg bg-rose-700 hover:bg-rose-800 px-3.5 py-2 text-xs font-bold text-white disabled:opacity-50 cursor-pointer"
        >
          Unseed test data
        </button>
        <button
          type="button"
          disabled={busy || !canPreserveStudent}
          onClick={() => setPendingAction('preserve')}
          className="rounded-lg border border-amber-500 px-3.5 py-2 text-xs font-bold text-amber-900 dark:text-amber-200 disabled:opacity-50 cursor-pointer"
        >
          Preserve student &amp; clean demo data
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => setPendingAction('empty')}
          className="rounded-lg bg-slate-900 hover:bg-slate-800 dark:bg-rose-900 dark:hover:bg-rose-800 px-3.5 py-2 text-xs font-bold text-white disabled:opacity-50 cursor-pointer"
        >
          Empty DB (keep users)
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => setPendingAction('reseed')}
          className="rounded-lg bg-amber-500 hover:bg-amber-400 px-3.5 py-2 text-xs font-bold text-slate-950 disabled:opacity-50 cursor-pointer"
        >
          Reseed full portal data
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => setPendingAction('seed-general-agric')}
          className="rounded-lg bg-teal-700 hover:bg-teal-800 px-3.5 py-2 text-xs font-bold text-white disabled:opacity-50 cursor-pointer"
        >
          {busy ? 'Working…' : 'Seed General Agriculture – Agricultural Technology'}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void refresh()}
          className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
        >
          Refresh
        </button>
      </div>

      {pendingAction && (
        <div className="rounded-xl border border-amber-500 bg-white dark:bg-slate-900 p-3.5 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs font-semibold text-slate-800 dark:text-slate-100 flex-1 min-w-[220px]">
            {confirmTextMap[pendingAction]}
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setPendingAction(null)}
              className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void executePendingAction()}
              className="rounded-lg bg-emerald-800 hover:bg-emerald-900 px-3.5 py-1.5 text-xs font-bold text-white cursor-pointer"
            >
              {pendingAction === 'seed-general-agric' ? 'Confirm Seed' : 'Confirm'}
            </button>
          </div>
        </div>
      )}

      {agricSummary && (
        <div className="rounded-xl border border-teal-300 bg-white dark:bg-slate-900 dark:border-teal-800 p-4 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
            <div>
              <h4 className="font-black text-slate-900 dark:text-white text-sm">
                General Agriculture – Agricultural Technology Seed Summary
              </h4>
              <p className="text-[11px] text-slate-500">
                Total Courses: <strong>{agricSummary.totalCourses}</strong> (Created: {agricSummary.createdCoursesCount}, Already Exists: {agricSummary.existingCoursesCount})
              </p>
            </div>
            <button
              type="button"
              onClick={() => setAgricSummary(null)}
              className="text-[11px] font-semibold text-slate-500 hover:text-slate-800 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-2.5 flex items-center justify-between gap-2">
              <div>
                <span className="text-[10px] uppercase font-bold text-slate-500 block">Department</span>
                <span className="font-bold text-slate-900 dark:text-white">
                  {agricSummary.department.name} ({agricSummary.department.code})
                </span>
              </div>
              <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${agricSummary.department.status === 'Created' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-700'}`}>
                {agricSummary.department.status}
              </span>
            </div>
            <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-2.5 flex items-center justify-between gap-2">
              <div>
                <span className="text-[10px] uppercase font-bold text-slate-500 block">Programme</span>
                <span className="font-bold text-slate-900 dark:text-white">
                  {agricSummary.programme.name} ({agricSummary.programme.code})
                </span>
              </div>
              <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${agricSummary.programme.status === 'Created' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-700'}`}>
                {agricSummary.programme.status}
              </span>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {agricSummary.coursesByGroup.map((grp) => (
              <div key={grp.groupLabel} className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5 space-y-1.5">
                <div className="font-bold text-emerald-800 dark:text-emerald-400 text-[11px] uppercase tracking-wider">
                  {grp.groupLabel} ({grp.courses.length})
                </div>
                <ul className="space-y-1">
                  {grp.courses.map((c) => (
                    <li key={c.id} className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="text-slate-700 dark:text-slate-300">
                        <span className="font-mono font-semibold">{c.code}</span> · {c.title}
                      </span>
                      <span className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-bold ${c.status === 'Created' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'}`}>
                        {c.status}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      )}

      {status?.createdAt && (
        <p className="text-xs text-slate-500">Seeded at {new Date(status.createdAt).toLocaleString()}</p>
      )}

      {status?.conflicts.length ? (
        <div role="status" className="rounded-lg border border-amber-400 bg-white/70 p-3 text-xs text-slate-800 dark:bg-slate-900 dark:text-slate-200">
          <p className="font-bold">Read-only conflict report · {status.conflicts.length} record(s)</p>
          <p className="mt-1">No records were changed by this check. Unseed remains protected until these differences are reviewed.</p>
          {canPreserveStudent && (
            <p className="mt-2 font-semibold">
              The selective cleanup is available because the only difference is the student's photoUrl. It will keep that student record intact and remove only other unchanged demo records.
            </p>
          )}
          <ul className="mt-2 space-y-1">
            {status.conflicts.map((conflict) => (
              <li key={conflict.collection + ':' + conflict.id}>
                <span className="font-semibold">{conflict.collection} / {conflict.id}</span>
                {' — '}
                {conflict.issue === 'missing' ? 'record is missing' : `changed fields: ${conflict.changedFields.join(', ') || 'record differs'}`}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {message && (
        <p role="status" className="text-xs font-semibold text-emerald-900 dark:text-emerald-300 bg-white/80 dark:bg-slate-900 px-3 py-2 rounded-lg border border-amber-200 dark:border-amber-800">
          {message}
        </p>
      )}
    </section>
  );
};
