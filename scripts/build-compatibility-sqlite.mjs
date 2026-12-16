
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const ROOT = process.cwd();
const SOURCE = 'C:\\Users\\EDSG-JOOPSA\\Documents\\Apps\\ecastintdmon\\data\\edocasti_db.json';
const TARGET = path.join(ROOT, 'data', 'edocasti-compatibility-20261215.sqlite');
const EXPECTED_SOURCE_HASH =
  '719648A2A6AFF83D7EC2BD4CDE2D8E7F40BECE74499E227A40E6BAE9C8768535';
const EXPECTED_RECOVERY_HASH =
  'F1F2FE56533F0F53182E19142E97BB6F80D4F87AC5CC7232A1E5106DD8606765';
const RECOVERY = path.join(ROOT, 'data', 'edocasti-recovery-20261215.sqlite');

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
}

function requireArray(state, key) {
  if (!Array.isArray(state[key])) {
    throw new Error(`Source collection "${key}" is missing or is not an array.`);
  }
}

function requireUniqueIds(items, label) {
  const ids = items.map(item => String(item?.id || ''));
  if (ids.some(id => !id) || new Set(ids).size !== ids.length) {
    throw new Error(`${label} contains missing or duplicate IDs.`);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const schools = [
  {
    id: 'sch-agric',
    code: 'AGR',
    name: 'School of Agriculture & Natural Resources',
    description: 'Crop production, animal health, fisheries, agribusiness, agricultural extension, and Basic agricultural technology.',
    isActive: true,
  },
  {
    id: 'sch-science',
    code: 'SCI',
    name: 'School of Applied Sciences & Computing',
    description: 'Science laboratory technology, food science, statistics, computer science, library science, and Basic applied sciences.',
    isActive: true,
  },
  {
    id: 'sch-mgmt',
    code: 'MGT',
    name: 'School of Management & Social Sciences',
    description: 'Accountancy, business administration, public administration, social development, and Basic management sciences.',
    isActive: true,
  },
  {
    id: 'sch-eng',
    code: 'ENG',
    name: 'School of Engineering & Environmental Technology',
    description: 'Agricultural & bio-environmental engineering, hydrology, forestry, and wildlife & eco-tourism management.',
    isActive: true,
  },
];

const pdfImages = ['PDF', 'JPG', 'JPEG', 'PNG'];

const documentConfigs = [
  {
    id: 'doccfg-passport',
    code: 'PASSPORT_PHOTO',
    name: 'Passport Photograph',
    description: 'Recent passport photograph on a plain white background (JPG/PNG, max 2MB).',
    appliesTo: 'ALL',
    isCompulsory: true,
    allowedFileTypes: ['JPG', 'JPEG', 'PNG'],
    maxSizeMb: 2,
    displayOrder: 1,
    isActive: true,
  },
  {
    id: 'doccfg-birth',
    code: 'BIRTH_CERT',
    name: 'Birth Certificate / Age Declaration',
    description: 'Official Birth Certificate or Sworn Age Declaration.',
    appliesTo: 'ALL',
    isCompulsory: true,
    allowedFileTypes: pdfImages,
    maxSizeMb: 5,
    displayOrder: 2,
    isActive: true,
  },
  {
    id: 'doccfg-lga',
    code: 'LGA_ORIGIN',
    name: 'Local Government Identification / Certificate of Origin',
    description: 'Local Government Area identification or Certificate of Origin.',
    appliesTo: 'ALL',
    isCompulsory: true,
    allowedFileTypes: pdfImages,
    maxSizeMb: 5,
    displayOrder: 3,
    isActive: true,
  },
  {
    id: 'doccfg-payment',
    code: 'PAYMENT_RECEIPT',
    name: 'Proof of Payment / Application Fee Receipt',
    description: 'Bank transfer receipt, deposit teller, or online payment confirmation.',
    appliesTo: 'ALL',
    isCompulsory: true,
    allowedFileTypes: pdfImages,
    maxSizeMb: 5,
    displayOrder: 4,
    isActive: true,
  },
  {
    id: 'doccfg-basic-lastschool',
    code: 'BASIC_LAST_SCHOOL_CERT',
    name: 'Last School Certificate / Testimonial (or JSCE/BECE Result)',
    description: 'Last school testimonial, certificate, or JSCE/BECE result.',
    appliesTo: 'BASIC',
    isCompulsory: true,
    allowedFileTypes: pdfImages,
    maxSizeMb: 5,
    displayOrder: 5,
    isActive: true,
  },
  {
    id: 'doccfg-basic-primary',
    code: 'PRIMARY_SCHOOL_CERT',
    name: 'Primary School Certificate',
    description: 'First School Leaving Certificate (Optional if available).',
    appliesTo: 'BASIC',
    isCompulsory: false,
    allowedFileTypes: pdfImages,
    maxSizeMb: 5,
    displayOrder: 6,
    isActive: true,
  },
  {
    id: 'doccfg-nd-ssce',
    code: 'ND_SSCE_RESULT',
    name: 'SSCE Result',
    description: 'Clear scan of SSCE/WAEC/NECO/GCE result (NOT screenshot). If Awaiting Result, upload JAMB Slip + Awaiting Result Declaration.',
    appliesTo: 'ND',
    isCompulsory: true,
    requiresAwaitingResultAlternative: true,
    allowedFileTypes: pdfImages,
    maxSizeMb: 5,
    displayOrder: 5,
    isActive: true,
  },
  {
    id: 'doccfg-nd-jamb',
    code: 'ND_JAMB_SLIP',
    name: 'JAMB Result Slip',
    description: 'Official UTME/JAMB result slip showing score (minimum 100).',
    appliesTo: 'ND',
    isCompulsory: true,
    allowedFileTypes: pdfImages,
    maxSizeMb: 5,
    displayOrder: 6,
    isActive: true,
  },
  {
    id: 'doccfg-nd-jamb-adm',
    code: 'ND_JAMB_ADMISSION_LETTER',
    name: 'JAMB Admission Letter',
    description: 'Optional during application; compulsory post-admission in Student Portal.',
    appliesTo: 'ND',
    isCompulsory: false,
    isOptionalAfterAdmission: true,
    allowedFileTypes: pdfImages,
    maxSizeMb: 5,
    displayOrder: 7,
    isActive: true,
  },
  {
    id: 'doccfg-hnd-ssce',
    code: 'HND_SSCE_RESULT',
    name: 'SSCE Result',
    description: 'Clear scan of O-Level WAEC/NECO/GCE certificate or statement.',
    appliesTo: 'HND',
    isCompulsory: true,
    allowedFileTypes: pdfImages,
    maxSizeMb: 5,
    displayOrder: 5,
    isActive: true,
  },
  {
    id: 'doccfg-hnd-nd-cert',
    code: 'HND_ND_CERTIFICATE',
    name: 'ND Certificate (or ND Statement of Result)',
    description: 'National Diploma Certificate or Official Statement of Result.',
    appliesTo: 'HND',
    isCompulsory: true,
    allowedFileTypes: pdfImages,
    maxSizeMb: 5,
    displayOrder: 6,
    isActive: true,
  },
  {
    id: 'doccfg-hnd-transcript',
    code: 'HND_ND_TRANSCRIPT',
    name: 'ND Transcript / Statement of Result',
    description: 'Official ND academic transcript or grade statement.',
    appliesTo: 'HND',
    isCompulsory: true,
    allowedFileTypes: pdfImages,
    maxSizeMb: 5,
    displayOrder: 7,
    isActive: true,
  },
  {
    id: 'doccfg-hnd-it',
    code: 'HND_IT_LETTER',
    name: 'Industrial Training (IT) Completion Letter',
    description: 'Signed 1-Year Industrial Training / SIWES completion attestation letter.',
    appliesTo: 'HND',
    isCompulsory: true,
    allowedFileTypes: pdfImages,
    maxSizeMb: 5,
    displayOrder: 8,
    isActive: true,
  },
  {
    id: 'doccfg-hnd-jamb',
    code: 'HND_JAMB_ADMISSION_LETTER',
    name: 'ND JAMB / Admission Letter',
    description: 'Optional ND JAMB admission letter for institutional archive.',
    appliesTo: 'HND',
    isCompulsory: false,
    allowedFileTypes: pdfImages,
    maxSizeMb: 5,
    displayOrder: 9,
    isActive: true,
  },
];

function validateAndBuildState(original) {
  for (const key of [
    'users', 'departments', 'programmes', 'courses', 'students',
  ]) {
    requireArray(original, key);
  }

  assert(!Object.hasOwn(original, 'schools') || original.schools == null,
    'Source unexpectedly contains schools. Manual reconciliation is required.');
  assert(!Object.hasOwn(original, 'supportingDocumentConfigs') ||
    original.supportingDocumentConfigs == null ||
    (Array.isArray(original.supportingDocumentConfigs) && original.supportingDocumentConfigs.length === 0),
    'Source unexpectedly contains supporting-document configurations. Manual reconciliation is required.');

  for (const key of ['resultComplaints', 'advancementRequests', 'guestUploadedDocuments']) {
    assert(!Object.hasOwn(original, key) || original[key] == null,
      `Source unexpectedly contains ${key}. Refusing to overwrite it.`);
  }

  const department = original.departments.find(x => x.id === 'dept-ecasti-ga');
  const programme = original.programmes.find(x => x.id === 'prog-ecasti-at');

  assert(original.departments.length === 1 && department,
    'Historical department inventory differs from the inspected source.');
  assert(original.programmes.length === 1 && programme,
    'Historical programme inventory differs from the inspected source.');
  const expectedCourseIds = [
    'crs-ecasti-at-ndi-fs-01',
    'crs-ecasti-at-ndi-fs-02',
    'crs-ecasti-at-ndi-fs-03',
    'crs-ecasti-at-ndi-ss-01',
    'crs-ecasti-at-ndi-ss-02',
    'crs-ecasti-at-ndi-ss-03',
    'crs-ecasti-at-ndii-fs-01',
    'crs-ecasti-at-ndii-fs-02',
    'crs-ecasti-at-ndii-fs-03',
    'crs-ecasti-at-ndii-ss-01',
    'crs-ecasti-at-ndii-ss-02',
    'crs-ecasti-at-ndii-ss-03',
  ];

  const actualCourseIds = original.courses.map(course => course.id).sort();
  assert(
    JSON.stringify(actualCourseIds) === JSON.stringify([...expectedCourseIds].sort()),
    'Historical course IDs differ from the inspected 12-course inventory.'
  );

  assert(original.students.length === 1,
    'Expected exactly one historical student.');
  assert(department.code === 'ECASTI-GA' &&
    department.name === 'General Agriculture',
    'Historical department identity does not match the inspected source.');
  assert(programme.departmentId === department.id,
    'Historical programme-to-department relationship is inconsistent.');

  assert(!department.schoolId || department.schoolId === 'sch-agric',
    'Department already has a conflicting schoolId.');
  assert(!programme.schoolId || programme.schoolId === 'sch-agric',
    'Programme already has a conflicting schoolId.');

  for (const course of original.courses) {
    assert(course.departmentId === department.id &&
      course.programmeId === programme.id,
      `Course ${course.id} has an unexpected historical relationship.`);
    assert(!course.schoolId || course.schoolId === 'sch-agric',
      `Course ${course.id} has a conflicting schoolId.`);
  }

  for (const student of original.students) {
    assert(student.departmentId === department.id &&
      student.programmeId === programme.id,
      `Student ${student.id} has an unexpected academic relationship.`);
    assert(!student.schoolId || student.schoolId === 'sch-agric',
      `Student ${student.id} has a conflicting schoolId.`);
  }

  const state = structuredClone(original);

  state.schools = schools.map(x => ({ ...x }));
  state.supportingDocumentConfigs = documentConfigs.map(x => ({
    ...x,
    allowedFileTypes: [...x.allowedFileTypes],
  }));

  state.resultComplaints = [];
  state.advancementRequests = [];
  state.guestUploadedDocuments = [];

  state.departments[0].schoolId = 'sch-agric';
  state.programmes[0].schoolId = 'sch-agric';

  for (const course of state.courses) course.schoolId = 'sch-agric';
  for (const student of state.students) student.schoolId = 'sch-agric';

  requireUniqueIds(state.schools, 'Schools');
  requireUniqueIds(state.supportingDocumentConfigs, 'Supporting document configurations');

  assert(state.schools.length === 4, 'Unexpected school count.');
  assert(state.supportingDocumentConfigs.length === 14,
    'Unexpected supporting-document configuration count.');

  const schoolIds = new Set(state.schools.map(x => x.id));
  assert(state.departments.every(x => schoolIds.has(x.schoolId)),
    'A department references an unknown school.');
  assert(state.programmes.every(x => schoolIds.has(x.schoolId)),
    'A programme references an unknown school.');
  assert(state.courses.every(x => schoolIds.has(x.schoolId)),
    'A course references an unknown school.');
  assert(state.students.every(x => schoolIds.has(x.schoolId)),
    'A student references an unknown school.');

  return state;
}

function main() {
  assert(fs.existsSync(SOURCE), 'Original JSON source file not found.');
  assert(fs.statSync(SOURCE).isFile(), 'Original source is not a regular file.');

  const sourceHash = sha256(SOURCE);
  assert(sourceHash === EXPECTED_SOURCE_HASH,
    'Original JSON SHA256 mismatch. No output database will be created.');

  assert(fs.existsSync(RECOVERY), 'Expected recovery database is missing.');
  assert(sha256(RECOVERY) === EXPECTED_RECOVERY_HASH,
    'Recovery database hash mismatch. Stop.');

  for (const candidate of [TARGET, `${TARGET}-wal`, `${TARGET}-shm`]) {
    assert(!fs.existsSync(candidate),
      `Target collision: ${candidate}. Nothing will be overwritten.`);
  }

  const raw = fs.readFileSync(SOURCE, 'utf8').replace(/^\uFEFF/, '');
  const original = JSON.parse(raw);
  assert(original && typeof original === 'object' && !Array.isArray(original),
    'Original JSON root must be an object.');

  const state = validateAndBuildState(original);
  const serialized = JSON.stringify(state);

  fs.mkdirSync(path.dirname(TARGET), { recursive: true });

  // Reserve the output path exclusively. On any later error, leave the
  // candidate for inspection; never delete a path that may have changed.
  const reservation = fs.openSync(TARGET, 'wx');
  fs.closeSync(reservation);

  let db;
  try {
    db = new DatabaseSync(TARGET);
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = FULL;');
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec('PRAGMA foreign_keys = ON;');

    db.exec(`
      CREATE TABLE ecasti_application_state (
        singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
        state TEXT NOT NULL CHECK (json_valid(state)),
        revision INTEGER NOT NULL CHECK (revision >= 1),
        updated_at TEXT NOT NULL
      );
    `);

    db.exec('BEGIN IMMEDIATE;');
    try {
      const now = new Date().toISOString();
      const result = db.prepare(`
        INSERT INTO ecasti_application_state
          (singleton_id, state, revision, updated_at)
        VALUES (1, ?, 1, ?)
      `).run(serialized, now);

      assert(Number(result.changes) === 1,
        'Expected exactly one application-state row.');

      db.exec('COMMIT;');
    } catch (error) {
      db.exec('ROLLBACK;');
      throw error;
    }

    const row = db.prepare(`
      SELECT singleton_id, state, revision, updated_at
      FROM ecasti_application_state
    `).get();

    assert(Number(row?.singleton_id) === 1, 'Invalid singleton ID.');
    assert(Number(row?.revision) === 1, 'Invalid initial revision.');
    assert(typeof row?.updated_at === 'string' && row.updated_at.length > 0,
      'Missing update timestamp.');

    const restored = JSON.parse(row.state);
    assert(JSON.stringify(restored) === serialized,
      'Database round-trip does not match the compatibility state.');

    const integrity = db.prepare('PRAGMA integrity_check').all();
    assert(integrity.length === 1 && integrity[0].integrity_check === 'ok',
      'SQLite integrity check failed.');

    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    db.close();
    db = undefined;

    assert(sha256(SOURCE) === EXPECTED_SOURCE_HASH,
      'Original JSON changed during the operation.');
    assert(sha256(RECOVERY) === EXPECTED_RECOVERY_HASH,
      'Recovery database changed during the operation.');

    console.log('\nCOMPATIBILITY DATABASE CREATED AND VERIFIED');
    console.log(`Target: ${TARGET}`);
    console.log(`SHA256: ${sha256(TARGET)}`);
    console.log(`Source SHA256: ${sourceHash}`);
    console.log('Recovery database: unchanged');
    console.log('SQLite integrity: ok');
    console.log('Application-state revision: 1');
    console.log('Schools added: 4');
    console.log('Supporting-document configurations added: 14');
    console.log('Empty workflow collections added: 3');
    console.log(`Departments assigned to sch-agric: ${state.departments.length}`);
    console.log(`Programmes assigned to sch-agric: ${state.programmes.length}`);
    console.log(`Courses assigned to sch-agric: ${state.courses.length}`);
    console.log(`Students assigned to sch-agric: ${state.students.length}`);
    console.log('Dean assignments: intentionally unset');
    console.log('No seed merge, registration repair, invoice repair, or text repair performed.');
  } finally {
    if (db) db.close();
  }
}

try {
  main();
} catch (error) {
  console.error('\nBUILDER STOPPED:', error.message);
  console.error('Any reserved candidate file has been left in place for inspection.');
  process.exitCode = 1;
}
