import { db, utcNowIso } from '../db';

const MANIFEST_KEY = 'demoSeedManifest';

function assertDemoControlsEnabled(): void {
  if (
    process.env.EDOCASTI_DISABLE_DEMO_CONTROLS === 'true' ||
    process.env.EDOCASTI_ENABLE_DEMO_CONTROLS !== 'true'
  ) {
    throw new Error('Demo data controls are disabled unless explicitly enabled.');
  }
}

function stableSnapshot(value: any): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableSnapshot(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableSnapshot(value[k])}`).join(',')}}`;
}

export function getDemoSeedStatus() {
  assertDemoControlsEnabled();
  const state = db.getState();
  const manifest = state[MANIFEST_KEY];
  const conflicts: Array<{ collection: string; id: string; issue: string; changedFields: string[] }> = [];

  for (const change of manifest?.changes || []) {
    const col = change.collection;
    const recId = change.id;
    const current = (state[col] || []).find((r: any) => r.id === recId);
    if (!current) {
      conflicts.push({ collection: col, id: recId, issue: 'missing', changedFields: [] });
      continue;
    }
    if (stableSnapshot(current) === stableSnapshot(change.after)) {
      continue;
    }
    const afterDict = change.after || {};
    const keys = Array.from(new Set([...Object.keys(afterDict), ...Object.keys(current)])).sort();
    const changedFields = keys.filter(
      (k) => stableSnapshot(current[k]) !== stableSnapshot(afterDict[k])
    );
    conflicts.push({ collection: col, id: recId, issue: 'changed', changedFields });
  }

  return {
    success: true,
    seeded: Boolean(manifest),
    createdAt: manifest ? manifest.createdAt : null,
    recordCount: manifest ? (manifest.changes || []).length : 0,
    conflicts,
    counts: {
      users: (state.users || []).length,
      departments: (state.departments || []).length,
      programmes: (state.programmes || []).length,
      courses: (state.courses || []).length,
      students: (state.students || []).length,
      registrations: (state.registrations || []).length,
      results: (state.results || []).length,
      invoices: (state.invoices || []).length,
    },
  };
}

export function seedDemoAcademicData(actor: { id: string; email: string }) {
  assertDemoControlsEnabled();
  const state = db.getState();
  if (state[MANIFEST_KEY]) {
    throw new Error('Demo data is already seeded. Unseed it before running Seed again.');
  }

  const users = state.users || [];
  const hod = users.find((u: any) => u.id === 'usr-hod-agric' && u.role === 'HOD');
  const lecturer = users.find((u: any) => u.id === 'usr-lecturer-agric' && u.role === 'LECTURER');
  const studentUser = users.find((u: any) => u.id === 'usr-student-1' && u.role === 'STUDENT');
  const examOfficer = users.find((u: any) => u.id === 'usr-examofficer' && u.role === 'EXAM_OFFICER');

  if (!hod || !lecturer || !studentUser || !examOfficer) {
    throw new Error(
      'Required demo user accounts are missing. Restore the standard HOD, Lecturer, Student and Exam Officer accounts first.'
    );
  }

  if (hod.departmentId !== 'dept-agric' || lecturer.departmentId !== 'dept-agric') {
    throw new Error(
      'The HOD and Lecturer demo accounts are not linked to the expected Agriculture department. No records were changed.'
    );
  }

  const courseIds = Array.from({ length: 8 }, (_, idx) =>
    idx === 0 ? 'demo-e2e-course-agric' : `demo-e2e-course-agric-${String(idx + 1).padStart(2, '0')}`
  );
  const existingDept = (state.departments || []).find((d: any) => d.id === 'dept-agric');
  const idsToCheck = [
    ...(existingDept ? [] : ['dept-agric']),
    'demo-e2e-programme-agric',
    ...courseIds,
    'demo-e2e-student-agric',
    'demo-e2e-registration-agric',
    'demo-e2e-result-agric',
  ];

  const preservedStudent = (state.students || []).find((r: any) => r.id === 'demo-e2e-student-agric');
  if (preservedStudent && preservedStudent.userId !== studentUser.id) {
    throw new Error('The existing demo student record is linked to a different account. Refusing to overwrite it.');
  }

  const existingIds = new Set([
    ...(state.departments || []).map((r: any) => r.id),
    ...(state.programmes || []).map((r: any) => r.id),
    ...(state.courses || []).map((r: any) => r.id),
    ...(state.students || []).filter((r: any) => r.id !== 'demo-e2e-student-agric').map((r: any) => r.id),
    ...(state.registrations || []).map((r: any) => r.id),
    ...(state.results || []).map((r: any) => r.id),
  ]);

  if (idsToCheck.some((id) => existingIds.has(id))) {
    throw new Error(
      'A demo seed identifier already exists without a matching seed manifest. Refusing to overwrite existing data.'
    );
  }

  const changes: Array<{ collection: string; id: string; before: any; after: any }> = [];
  const add = (collection: string, record: Record<string, any>) => {
    if (!Array.isArray(state[collection])) state[collection] = [];
    state[collection].push(record);
    changes.push({
      collection,
      id: record.id,
      before: null,
      after: JSON.parse(JSON.stringify(record)),
    });
  };

  const now = utcNowIso();
  const department = existingDept || {
    id: 'dept-agric',
    code: 'E2E-AGRIC',
    name: '[DEMO] Agriculture Department',
    hodId: hod.id,
  };
  const programme = {
    id: 'demo-e2e-programme-agric',
    departmentId: department.id,
    code: 'E2E-NDAG',
    name: '[DEMO] National Diploma in Agriculture',
    qualification: 'ND',
    semester: 'First Semester',
    durationYears: 2,
    description: 'Automated staging workflow test programme.',
    requirements: [],
  };

  const courseSpecs = [
    { code: 'E2E-AGR101', title: '[DEMO] Introduction to Agriculture', creditUnits: 2 },
    { code: 'E2E-AGR103', title: '[DEMO] Principles of Crop Production', creditUnits: 2 },
    { code: 'E2E-AGR105', title: '[DEMO] Principles of Animal Production', creditUnits: 2 },
    { code: 'E2E-AGR107', title: '[DEMO] Soil Science Fundamentals', creditUnits: 2 },
    { code: 'E2E-AGR109', title: '[DEMO] Agricultural Economics', creditUnits: 2 },
    { code: 'E2E-AGR111', title: '[DEMO] Farm Power and Machinery', creditUnits: 2 },
    { code: 'E2E-AGR113', title: '[DEMO] Agricultural Extension', creditUnits: 2 },
    { code: 'E2E-AGR115', title: '[DEMO] Basic Farm Management', creditUnits: 2 },
  ];

  const courses = courseSpecs.map((spec, idx) => ({
    id: courseIds[idx],
    departmentId: department.id,
    programmeId: programme.id,
    code: spec.code,
    title: spec.title,
    creditUnits: spec.creditUnits,
    level: 'ND I',
    semester: 'First Semester',
    lecturerId: lecturer.id,
    lecturerName: lecturer.fullName,
    isCompulsory: true,
  }));
  const course = courses[0];
  const currentSession = state.settings?.currentSession || '2025/2026';

  const student = preservedStudent || {
    id: 'demo-e2e-student-agric',
    matricNumber: 'E2E/ND/2026/001',
    userId: studentUser.id,
    programmeId: programme.id,
    departmentId: department.id,
    level: 'ND I',
    sessionAdmitted: currentSession,
    academicStatus: 'Good Standing',
    progressionStage: 'ND_I',
    progressionStatus: 'ACTIVE',
    extensionYear: 0,
    gender: 'Not specified',
    dob: '2000-01-01',
    emergencyContact: 'Staging demo only',
    nextOfKin: 'Staging demo only',
    cgpa: 0,
    totalCreditsEarned: 0,
    acceptanceFeePaid: false,
    acceptanceFeeAmount: 15000,
  };

  const registration = {
    id: 'demo-e2e-registration-agric',
    studentId: student.id,
    session: currentSession,
    semester: 'First Semester',
    level: 'ND I',
    courseIds: courses.map((c) => c.id),
    totalCredits: courses.reduce((sum, c) => sum + c.creditUnits, 0),
    status: 'SUBMITTED',
    createdAt: now,
  };

  const result = {
    id: 'demo-e2e-result-agric',
    courseId: course.id,
    studentId: student.id,
    matricNumber: student.matricNumber,
    studentName: studentUser.fullName,
    session: registration.session,
    semester: registration.semester,
    caScore: 24,
    examScore: 56,
    totalScore: 80,
    grade: 'A',
    gradePoint: 5,
    status: 'SUBMITTED',
    submittedBy: `${lecturer.fullName} (${lecturer.role})`,
  };

  if (!existingDept) add('departments', department);
  add('programmes', programme);
  for (const item of courses) add('courses', item);
  if (!preservedStudent) add('students', student);
  add('registrations', registration);
  add('results', result);

  const examOfficerBefore = JSON.parse(JSON.stringify(examOfficer));
  examOfficer.departmentId = department.id;
  changes.push({
    collection: 'users',
    id: examOfficer.id,
    before: examOfficerBefore,
    after: JSON.parse(JSON.stringify(examOfficer)),
  });

  state[MANIFEST_KEY] = { version: 1, createdAt: now, changes };
  db.saveState();
  db.logAudit({
    userId: actor.id,
    userEmail: actor.email,
    action: 'STAGING_DEMO_DATA_SEEDED',
    resource: 'STAGING_DEMO_DATA',
    details: { recordCount: changes.length, ids: changes.map((c) => c.id) },
  });

  return { success: true, message: 'Demo academic workflow data created.', recordCount: changes.length };
}

export function unseedDemoAcademicData(actor: { id: string; email: string }) {
  assertDemoControlsEnabled();
  const state = db.getState();
  const manifest = state[MANIFEST_KEY];
  if (!manifest) {
    throw new Error('No tracked demo data is currently seeded.');
  }

  for (const change of manifest.changes || []) {
    const current = (state[change.collection] || []).find((r: any) => r.id === change.id);
    if (!current || stableSnapshot(current) !== stableSnapshot(change.after)) {
      throw new Error(
        'Unseed stopped safely: one or more seeded records have been edited or removed. No records were deleted. Review the demo records before trying again.'
      );
    }
  }

  for (const change of [...(manifest.changes || [])].reverse()) {
    const records: any[] = state[change.collection] || [];
    const idx = records.findIndex((r) => r.id === change.id);
    if (change.before === null) {
      if (idx !== -1) records.splice(idx, 1);
    } else if (idx !== -1) {
      records[idx] = change.before;
    }
  }

  delete state[MANIFEST_KEY];
  db.saveState();
  db.logAudit({
    userId: actor.id,
    userEmail: actor.email,
    action: 'STAGING_DEMO_DATA_UNSEEDED',
    resource: 'STAGING_DEMO_DATA',
    details: {
      recordCount: (manifest.changes || []).length,
      ids: (manifest.changes || []).map((c: any) => c.id),
    },
  });

  return {
    success: true,
    message: 'Tracked demo data removed; pre-existing account settings restored.',
    recordCount: (manifest.changes || []).length,
  };
}

export function preserveEditedDemoStudentAndClean(actor: { id: string; email: string }) {
  assertDemoControlsEnabled();
  const state = db.getState();
  const manifest = state[MANIFEST_KEY];
  if (!manifest) {
    throw new Error('No tracked demo data is currently seeded.');
  }

  const studentChange = (manifest.changes || []).find(
    (c: any) => c.collection === 'students' && c.id === 'demo-e2e-student-agric'
  );
  if (!studentChange || studentChange.before !== null) {
    throw new Error('The tracked demo student is not in the expected seed-created state. No records were changed.');
  }

  const currentStudent = (state.students || []).find((r: any) => r.id === studentChange.id);
  if (!currentStudent || currentStudent.userId !== 'usr-student-1') {
    throw new Error('The demo student record is missing or linked to an unexpected account. No records were changed.');
  }

  const currentWithoutPhoto = { ...currentStudent };
  const originalWithoutPhoto = { ...studentChange.after };
  delete currentWithoutPhoto.photoUrl;
  delete originalWithoutPhoto.photoUrl;
  if (stableSnapshot(currentWithoutPhoto) !== stableSnapshot(originalWithoutPhoto)) {
    throw new Error('The demo student has changes beyond photoUrl. No records were changed.');
  }

  for (const change of manifest.changes || []) {
    if (change === studentChange) continue;
    const current = (state[change.collection] || []).find((r: any) => r.id === change.id);
    if (!current || stableSnapshot(current) !== stableSnapshot(change.after)) {
      throw new Error(
        'Other seeded records have also changed or are missing. No records were changed; review the conflict report first.'
      );
    }
  }

  for (const change of [...(manifest.changes || [])].reverse()) {
    if (change === studentChange) continue;
    const records: any[] = state[change.collection] || [];
    const idx = records.findIndex((r) => r.id === change.id);
    if (change.before === null) {
      if (idx !== -1) records.splice(idx, 1);
    } else if (idx !== -1) {
      records[idx] = change.before;
    }
  }

  const removedCount = (manifest.changes || []).length - 1;
  delete state[MANIFEST_KEY];
  db.saveState();
  db.logAudit({
    userId: actor.id,
    userEmail: actor.email,
    action: 'STAGING_DEMO_DATA_CLEANED_PRESERVING_STUDENT',
    resource: 'STAGING_DEMO_DATA',
    details: {
      preservedStudentId: studentChange.id,
      preservedField: 'photoUrl',
      removedChangeCount: removedCount,
    },
  });

  return {
    success: true,
    message:
      'Unchanged demo records were removed. The edited student record and photo were preserved; Seed can now recreate the academic workflow around that student.',
    recordCount: removedCount,
    preservedStudentId: studentChange.id,
  };
}

export function emptyDatabaseExceptUsers(actor: { id: string; email: string }) {
  assertDemoControlsEnabled();
  const state = db.getState();

  const keysToClear = [
    'departments',
    'programmes',
    'courses',
    'applications',
    'students',
    'registrations',
    'results',
    'feeSchedules',
    'invoices',
    'payments',
    'attendance',
    'supportTickets',
    'progressionHistory',
    'issuedDocuments',
  ];

  const removedCounts: Record<string, number> = {};
  for (const k of keysToClear) {
    removedCounts[k] = (state[k] || []).length;
  }

  for (const k of [
    ...keysToClear,
    'feeCatalogItems',
    'programFeeSchedules',
    'programFeeScheduleItems',
    'studentFeeObligations',
    'studentPayments',
    'studentPaymentAllocations',
  ]) {
    state[k] = [];
  }

  delete state[MANIFEST_KEY];
  db.saveState();
  db.logAudit({
    userId: actor.id,
    userEmail: actor.email,
    action: 'DATABASE_EMPTIED_EXCEPT_USERS',
    resource: 'DATABASE',
    details: {
      preservedUsersCount: (state.users || []).length,
      removedCounts,
    },
  });

  const totalRemoved = Object.values(removedCounts).reduce((a, b) => a + b, 0);
  return {
    success: true,
    message: `Database emptied (${totalRemoved} records removed). ${(state.users || []).length} user account(s) preserved.`,
    preservedUsersCount: (state.users || []).length,
    recordCount: totalRemoved,
  };
}

export function reseedDatabaseDefaultsPreservingUsers(actor: { id: string; email: string }) {
  assertDemoControlsEnabled();
  const state = db.getState();
  const fresh = db.generateSeedData();

  if (!Array.isArray(state.users)) state.users = [];
  const preservedIds = new Set(state.users.map((u: any) => u.id));
  for (const defaultUser of fresh.users) {
    if (!preservedIds.has(defaultUser.id)) {
      state.users.push(defaultUser);
    }
  }

  for (const k of [
    'departments',
    'programmes',
    'courses',
    'applications',
    'students',
    'registrations',
    'results',
    'feeSchedules',
    'invoices',
    'payments',
    'attendance',
    'supportTickets',
    'progressionHistory',
    'issuedDocuments',
    'feeCatalogItems',
    'programFeeSchedules',
    'programFeeScheduleItems',
    'studentFeeObligations',
    'studentPayments',
    'studentPaymentAllocations',
  ]) {
    state[k] = fresh[k] ?? [];
  }

  delete state[MANIFEST_KEY];
  db.saveState();
  db.logAudit({
    userId: actor.id,
    userEmail: actor.email,
    action: 'DATABASE_RESEEDED_PRESERVING_USERS',
    resource: 'DATABASE',
    details: {
      preservedUsersCount: state.users.length,
      departments: state.departments.length,
      programmes: state.programmes.length,
      courses: state.courses.length,
      students: state.students.length,
    },
  });

  return {
    success: true,
    message: `Full default portal data reseeded cleanly while preserving ${state.users.length} user account(s).`,
    recordCount:
      state.departments.length +
      state.programmes.length +
      state.courses.length +
      state.students.length,
  };
}

export function seedGeneralAgricDepartmentAndProgramme(actor: { id: string; email: string }) {
  assertDemoControlsEnabled();
  const state = db.getState();
  if (!Array.isArray(state.departments)) state.departments = [];
  if (!Array.isArray(state.programmes)) state.programmes = [];
  if (!Array.isArray(state.courses)) state.courses = [];

  const targetDeptCode = 'ECASTI-GA';
  const targetDeptName = 'General Agriculture';
  const targetDeptDesc =
    'Agricultutral Technology is an aspect of Agriculture that deals with all aspect of agriculture.';

  let dept = state.departments.find(
    (d: any) => String(d.code || '').trim().toUpperCase() === targetDeptCode
  );
  let deptStatus: 'Created' | 'Already Exists' = 'Already Exists';
  if (!dept) {
    dept = {
      id: 'dept-ecasti-ga',
      code: targetDeptCode,
      name: targetDeptName,
      description: targetDeptDesc,
    };
    state.departments.push(dept);
    deptStatus = 'Created';
  } else if (!dept.description) {
    dept.description = targetDeptDesc;
  }

  const targetProgCode = 'ECASTI-AT';
  const targetProgName = 'Agricultutral Technology';
  const targetProgDesc =
    'Agricultutral Technology is an aspect of Agriculture that deals with agricultural products enhancement.';

  let prog = state.programmes.find(
    (p: any) => String(p.code || '').trim().toUpperCase() === targetProgCode
  );
  let progStatus: 'Created' | 'Already Exists' = 'Already Exists';
  if (!prog) {
    prog = {
      id: 'prog-ecasti-at',
      departmentId: dept.id,
      code: targetProgCode,
      name: targetProgName,
      qualification: 'ND',
      durationYears: 2,
      description: targetProgDesc,
      requirements: [
        '5 O-level credits including English Language, Mathematics, Agricultural Science or Biology, Chemistry, and one other relevant science subject',
      ],
    };
    state.programmes.push(prog);
    progStatus = 'Created';
  } else {
    if (!prog.departmentId) prog.departmentId = dept.id;
    if (!prog.description) prog.description = targetProgDesc;
  }

  const courseSpecs: Array<{
    code: string;
    title: string;
    level: 'ND I' | 'ND II';
    semester: 'First Semester' | 'Second Semester';
  }> = [
    // ND I First Semester
    { code: 'ECASTI-AT-NDI-FS-01', title: 'ND I First Simester Course 1', level: 'ND I', semester: 'First Semester' },
    { code: 'ECASTI-AT-NDI-FS-02', title: 'ND I First Simester Course 2', level: 'ND I', semester: 'First Semester' },
    { code: 'ECASTI-AT-NDI-FS-03', title: 'ND I First Simester Course 3', level: 'ND I', semester: 'First Semester' },
    // ND I Second Semester
    { code: 'ECASTI-AT-NDI-SS-01', title: 'ND I Second Simester Course 1', level: 'ND I', semester: 'Second Semester' },
    { code: 'ECASTI-AT-NDI-SS-02', title: 'ND I Second Simester Course 2', level: 'ND I', semester: 'Second Semester' },
    { code: 'ECASTI-AT-NDI-SS-03', title: 'ND I Second Simester Course 3', level: 'ND I', semester: 'Second Semester' },
    // ND II First Semester
    { code: 'ECASTI-AT-NDII-FS-01', title: 'ND II First Simester Course 1', level: 'ND II', semester: 'First Semester' },
    { code: 'ECASTI-AT-NDII-FS-02', title: 'ND II First Simester Course 2', level: 'ND II', semester: 'First Semester' },
    { code: 'ECASTI-AT-NDII-FS-03', title: 'ND II First Simister Course 3', level: 'ND II', semester: 'First Semester' },
    // ND II Second Semester
    { code: 'ECASTI-AT-NDII-SS-01', title: 'ND II Second Simester Course 1', level: 'ND II', semester: 'Second Semester' },
    { code: 'ECASTI-AT-NDII-SS-02', title: 'ND II Second Simester Course 2', level: 'ND II', semester: 'Second Semester' },
    { code: 'ECASTI-AT-NDII-SS-03', title: 'ND II Second Simester Course 3', level: 'ND II', semester: 'Second Semester' },
  ];

  const seededCourses: Array<{
    id: string;
    code: string;
    title: string;
    level: 'ND I' | 'ND II';
    semester: 'First Semester' | 'Second Semester';
    creditUnits: number;
    status: 'Created' | 'Already Exists';
  }> = [];

  for (const spec of courseSpecs) {
    const existing = state.courses.find(
      (c: any) => String(c.code || '').trim().toUpperCase() === spec.code.toUpperCase()
    );
    if (!existing) {
      const id = `crs-${spec.code.toLowerCase()}`;
      const record = {
        id,
        departmentId: dept.id,
        programmeId: prog.id,
        code: spec.code,
        title: spec.title,
        creditUnits: 3,
        level: spec.level,
        semester: spec.semester,
        lecturerId: null,
        lecturerName: 'Unassigned (Pending HOD Allocation)',
        isCompulsory: true,
      };
      state.courses.push(record);
      seededCourses.push({
        id: record.id,
        code: record.code,
        title: record.title,
        level: spec.level,
        semester: spec.semester,
        creditUnits: record.creditUnits,
        status: 'Created',
      });
    } else {
      seededCourses.push({
        id: existing.id,
        code: existing.code,
        title: existing.title,
        level: existing.level || spec.level,
        semester: existing.semester || spec.semester,
        creditUnits: Number(existing.creditUnits ?? 3),
        status: 'Already Exists',
      });
    }
  }

  db.saveState();
  db.logAudit({
    userId: actor.id,
    userEmail: actor.email,
    action: 'SEED_GENERAL_AGRIC_COMPLETED',
    resource: 'ACADEMIC_CATALOGUE',
    details: {
      departmentCode: dept.code,
      departmentStatus: deptStatus,
      programmeCode: prog.code,
      programmeStatus: progStatus,
      totalCourses: seededCourses.length,
      createdCourses: seededCourses.filter((c) => c.status === 'Created').length,
      existingCourses: seededCourses.filter((c) => c.status === 'Already Exists').length,
    },
  });

  const groupKeys: Array<{ level: 'ND I' | 'ND II'; semester: 'First Semester' | 'Second Semester' }> = [
    { level: 'ND I', semester: 'First Semester' },
    { level: 'ND I', semester: 'Second Semester' },
    { level: 'ND II', semester: 'First Semester' },
    { level: 'ND II', semester: 'Second Semester' },
  ];

  const coursesByGroup = groupKeys.map((g) => ({
    level: g.level,
    semester: g.semester,
    courses: seededCourses.filter((c) => c.level === g.level && c.semester === g.semester),
  }));

  const createdCoursesCount = seededCourses.filter((c) => c.status === 'Created').length;
  const existingCoursesCount = seededCourses.filter((c) => c.status === 'Already Exists').length;

  return {
    success: true,
    message:
      createdCoursesCount === 0 && deptStatus === 'Already Exists' && progStatus === 'Already Exists'
        ? 'Verified General Agriculture department, Agricultural Technology programme, and all 12 ND courses (already up to date).'
        : `Seed completed: General Agriculture (${deptStatus}), Agricultural Technology (${progStatus}), ${createdCoursesCount} course(s) created, ${existingCoursesCount} already existed.`,
    department: {
      id: dept.id,
      code: dept.code,
      name: dept.name,
      status: deptStatus,
    },
    programme: {
      id: prog.id,
      code: prog.code,
      name: prog.name,
      qualification: prog.qualification || 'ND',
      durationYears: Number(prog.durationYears || 2),
      departmentId: prog.departmentId,
      status: progStatus,
    },
    courses: seededCourses,
    coursesByGroup,
    totalCourses: seededCourses.length,
    createdCoursesCount,
    existingCoursesCount,
  };
}
