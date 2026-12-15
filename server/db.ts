import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { getPgClient, testPostgresConnection } from './neon';
import { SqliteStateStore } from './persistence/sqliteStateStore';
import { MysqlStateStore } from './persistence/mysqlStateStore';
import { validateProductionEnvironment } from './productionReadiness';

const CONFIGURED_DATABASE_ADAPTER =
  (process.env.EDOCASTI_DATABASE_ADAPTER || '').trim().toLowerCase() ||
  (process.env.EDOCASTI_USE_POSTGRES_STATE === 'true'
    ? 'postgres'
    : process.env.NODE_ENV === 'production'
      ? 'mysql'
      : process.env.NODE_ENV === 'test' && process.env.EDOCASTI_DATA_FILE
        ? 'json'
        : 'sqlite');

const DB_FILE = path.resolve(
  process.cwd(),
  process.env.EDOCASTI_DATA_FILE ||
    path.join('data', CONFIGURED_DATABASE_ADAPTER === 'sqlite' ? 'edocasti.sqlite' : 'edocasti_db.json')
);
const DATA_DIR = path.dirname(DB_FILE);

export function utcNowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function hashPassword(password: string): string {
  const salt = bcrypt.genSaltSync(10);
  return bcrypt.hashSync(password, salt);
}

export function verifyPassword(password: string, passwordHash: string): boolean {
  try {
    return bcrypt.compareSync(password, passwordHash);
  } catch {
    return false;
  }
}

export function isPlaceholderCourseTitle(title: unknown): boolean {
  const clean = String(title || '').trim();
  if (clean.length < 4) return true;
  if (/^(FS|SS)\s+Course(\s*\d+)?$/i.test(clean)) return true;
  if (/^ECASTI[A-Z0-9_-]*$/i.test(clean)) return true;
  if (/^(TBD|TBA|Course\s+\d+|Untitled.*)$/i.test(clean)) return true;
  return false;
}

export function computeGradeAndPoints(total: number): { grade: string; gradePoint: number } {
  if (total >= 70) return { grade: 'A', gradePoint: 5.0 };
  if (total >= 60) return { grade: 'B', gradePoint: 4.0 };
  if (total >= 50) return { grade: 'C', gradePoint: 3.0 };
  if (total >= 45) return { grade: 'D', gradePoint: 2.0 };
  if (total >= 40) return { grade: 'E', gradePoint: 1.0 };
  return { grade: 'F', gradePoint: 0.0 };
}

const MOJIBAKE_REPLACEMENTS: Array<[string, string]> = [
  ['Ã°Å¸â€˜Â¨Ã¢â‚¬ Ã°Å¸ Â«', 'ðŸ‘¨â€ðŸ«'],
  ['Ã¢â€šÂ¦', 'â‚¦'],
  ['Ã‚Â·', 'Â·'],
  ['Ã¢â‚¬â€', 'â€”'],
  ['Ã¢â‚¬â€œ', 'â€“'],
  ['Ã¢Å“â€¢', 'âœ•'],
  ['Ã¢Å“â€œ', 'âœ“'],
  ['Ã¢â‚¬Â¢', 'â€¢'],
  ['Ã¢â‚¬â„¢', 'â€™'],
  ['Ã¢â‚¬Ëœ', 'â€˜'],
  ['Ã¢â‚¬Å“', 'â€œ'],
  ['Ã¢â‚¬\u009d', 'â€'],
];

function repairMojibakeText(input: string): { value: string; changed: boolean } {
  let out = input;
  let changed = false;
  for (const [broken, fixed] of MOJIBAKE_REPLACEMENTS) {
    if (out.includes(broken)) {
      out = out.split(broken).join(fixed);
      changed = true;
    }
  }
  return { value: out, changed };
}

function repairMojibakeInValue(val: any): { value: any; changed: boolean } {
  if (typeof val === 'string') {
    return repairMojibakeText(val);
  }
  if (Array.isArray(val)) {
    let anyChanged = false;
    const mapped = val.map((item) => {
      const res = repairMojibakeInValue(item);
      if (res.changed) anyChanged = true;
      return res.value;
    });
    return { value: anyChanged ? mapped : val, changed: anyChanged };
  }
  if (val && typeof val === 'object') {
    let anyChanged = false;
    for (const key of Object.keys(val)) {
      const res = repairMojibakeInValue(val[key]);
      if (res.changed) {
        val[key] = res.value;
        anyChanged = true;
      }
    }
    return { value: val, changed: anyChanged };
  }
  return { value: val, changed: false };
}

function isConsolidatedSessionInvoiceTitle(title: unknown): boolean {
  const clean = String(title || '');
  return (
    /consolidated\s+(college\s+)?fees/i.test(clean) ||
    (/\bconsolidated\b/i.test(clean) && /\bfees\b/i.test(clean))
  );
}

class DatabaseEngine {
  private readonly databaseAdapter = CONFIGURED_DATABASE_ADAPTER;
  private usePostgresState = this.databaseAdapter === 'postgres' || process.env.EDOCASTI_USE_POSTGRES_STATE === 'true';
  private useSqliteState = this.databaseAdapter === 'sqlite' && !this.usePostgresState;
  private useMysqlState = this.databaseAdapter === 'mysql';
  private useJsonState = this.databaseAdapter === 'json';
  private postgresStateReady = false;
  private postgresRevision = 0;
  private postgresWriteQueue: Promise<void> = Promise.resolve();
  private postgresWriteError: Error | null = null;
  private sqliteStateStore: SqliteStateStore | null = null;
  private sqliteStateReady = false;
  private sqliteRevision = 0;
  private mysqlStateStore: MysqlStateStore | null = null;
  private mysqlStateReady = false;
  private mysqlRevision = 0;
  private mysqlWriteQueue: Promise<void> = Promise.resolve();
  private mysqlWriteError: Error | null = null;
  private state: Record<string, any>;

  constructor() {
    // Validate production persistence before any local filesystem or database work.
    validateProductionEnvironment();
    if (!['sqlite', 'mysql', 'postgres', 'json'].includes(this.databaseAdapter)) {
      throw new Error(`[EDOCASTI] Unsupported database adapter "${this.databaseAdapter}".`);
    }
    if (
      process.env.EDOCASTI_READ_ONLY_DATA !== 'true' &&
      (this.useSqliteState || this.useJsonState)
    ) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    this.state = this.loadDatabase();
  }

  private reconcileLoadedState(parsed: Record<string, any>, allowKnownLegacyDefaults = false): boolean {
    let dirty = false;

    const mojibakeCheck = repairMojibakeInValue(parsed);
    if (mojibakeCheck.changed) {
      dirty = true;
    }

    // Tag legacy/consolidated grouping invoices so itemized fee schedules are never double-counted
    for (const inv of parsed.invoices || []) {
      if (inv && !inv.isConsolidatedGrouping && isConsolidatedSessionInvoiceTitle(inv.title)) {
        inv.isConsolidatedGrouping = true;
        dirty = true;
      }
    }

    // Reconcile any erroneously auto-approved ND II registrations that lack genuine HOD approval metadata
    // and contain only ND I courses, without affecting legitimate ND I approvals or genuine ND II registrations
    const courseLevelById = new Map<string, string>(
      (parsed.courses || []).map((c: any) => [String(c.id), String(c.level || '')])
    );
    if (Array.isArray(parsed.registrations)) {
      const originalLen = parsed.registrations.length;
      parsed.registrations = parsed.registrations.filter((reg: any) => {
        if (!reg || reg.level !== 'ND II' || reg.status !== 'APPROVED_BY_HOD') return true;
        const hasGenuineApproval = Boolean(reg.approvedBy || reg.approvedAt);
        const cids: string[] = Array.isArray(reg.courseIds) ? reg.courseIds : [];
        const allCoursesAreNd1 =
          cids.length > 0 && cids.every((cid) => courseLevelById.get(String(cid)) === 'ND I');
        if (!hasGenuineApproval && allCoursesAreNd1) {
          return false;
        }
        return true;
      });
      if (parsed.registrations.length !== originalLen) {
        dirty = true;
      }
    }

    // Reconcile 4-level hierarchy: ensure schoolId exists on departments, programmes, courses, and students
    const deptById = new Map<string, any>((parsed.departments || []).map((d: any) => [d.id, d]));
    const progById = new Map<string, any>((parsed.programmes || []).map((p: any) => [p.id, p]));
    for (const dept of parsed.departments || []) {
      if (!dept.schoolId) {
        dept.schoolId = 'sch-agric';
        dirty = true;
      }
    }
    for (const prog of parsed.programmes || []) {
      if (!prog.schoolId) {
        prog.schoolId = deptById.get(prog.departmentId)?.schoolId || 'sch-agric';
        dirty = true;
      }
      const isApprovedLegacyProgramme =
        allowKnownLegacyDefaults &&
        prog.id === 'prog-ecasti-at' &&
        prog.departmentId === 'dept-ecasti-ga' &&
        prog.qualification === 'ND' &&
        prog.schoolId === 'sch-agric';

      if (!prog.certificationLevel) {
        prog.certificationLevel =
          prog.qualification === 'HND' ? 'HND' : prog.qualification === 'ND' ? 'ND' : 'Basic';
        if (!isApprovedLegacyProgramme) dirty = true;
      }
      if (prog.isActive === undefined) {
        prog.isActive = true;
        if (!isApprovedLegacyProgramme) dirty = true;
      }
    }
    const approvedLegacyCourseIds = new Set([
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
    ]);

    for (const crs of parsed.courses || []) {
      if (!crs.schoolId) {
        const p = progById.get(crs.programmeId);
        const d = deptById.get(crs.departmentId);
        crs.schoolId = p?.schoolId || d?.schoolId || 'sch-agric';
        dirty = true;
      }

      const isApprovedLegacyCourse =
        allowKnownLegacyDefaults &&
        approvedLegacyCourseIds.has(crs.id) &&
        crs.programmeId === 'prog-ecasti-at' &&
        crs.departmentId === 'dept-ecasti-ga' &&
        crs.schoolId === 'sch-agric';

      if (crs.isPublished === undefined) {
        crs.isPublished = true;
        if (!isApprovedLegacyCourse) dirty = true;
      }
    }
    for (const stu of parsed.students || []) {
      if (!stu.schoolId) {
        const p = progById.get(stu.programmeId);
        const d = deptById.get(stu.departmentId);
        stu.schoolId = p?.schoolId || d?.schoolId || 'sch-agric';
        dirty = true;
      }
    }

    return dirty;
  }

  public async initializePersistentStore(): Promise<void> {
    if (this.useSqliteState) {
      this.sqliteStateReady = false;
      const store = new SqliteStateStore(DB_FILE);
      try {
        const hadExistingState = store.hasState();
        const snapshot = store.initialize(this.generateSeedData());
        this.state = snapshot.state;
        this.sqliteRevision = snapshot.revision;

        if (this.reconcileLoadedState(this.state, hadExistingState)) {
          if (hadExistingState) {
            throw new Error(
              '[EDOCASTI] SQLite application state requires reconciliation. Startup will not modify durable records. Review and apply a separately approved maintenance operation before restarting.'
            );
          }

          // First-time local seed initialization only.
          this.sqliteRevision = store.save(this.state, this.sqliteRevision);
        }
        this.sqliteStateStore = store;
        this.sqliteStateReady = true;
        console.log('[EDOCASTI] Loaded local application state from SQLite.');
      } catch (error) {
        store.close();
        throw error;
      }
      return;
    }

    if (this.useMysqlState) {
      this.mysqlStateReady = false;
      this.mysqlRevision = 0;
      this.mysqlWriteError = null;
      this.mysqlWriteQueue = Promise.resolve();
      const databaseUrl = (process.env.DATABASE_URL || '').trim();
      const expectedDatabaseName = (process.env.EDOCASTI_EXPECTED_DATABASE_NAME || '').trim();
      const expectedDatabaseHost = (process.env.EDOCASTI_EXPECTED_DATABASE_HOST || '').trim();
      const requireTls = process.env.MYSQL_SSL === 'true';
      const store = new MysqlStateStore(databaseUrl, expectedDatabaseName, expectedDatabaseHost, requireTls);
      try {
        const snapshot = await store.initialize();
        this.state = snapshot.state;
        if (this.reconcileLoadedState(this.state)) {
          throw new Error('[EDOCASTI] MySQL application state requires reconciliation. Startup will not modify production records.');
        }
        this.mysqlRevision = snapshot.revision;
        this.mysqlStateStore = store;
        this.mysqlStateReady = true;
        console.log('[EDOCASTI] Loaded durable application state from MySQL.');
      } catch (error) {
        await store.close().catch(() => {});
        throw error;
      }
      return;
    }

    if (!this.usePostgresState) return;

    this.postgresStateReady = false;
    this.postgresRevision = 0;
    this.postgresWriteError = null;
    this.postgresWriteQueue = Promise.resolve();

    const client = await getPgClient();
    if (!client) {
      throw new Error(
        '[EDOCASTI] PostgreSQL state is enabled, but no verified database connection is available.'
      );
    }

    try {
      await client.query('BEGIN');
await client.query(
        "SELECT pg_advisory_xact_lock(hashtext('ecasti-json-state-v2'))"
      );

      const res = await client.query(
        'SELECT state, revision FROM ecasti_application_state WHERE singleton_id = 1 FOR UPDATE'
      );

      if (res.rows.length > 1) {
        throw new Error('[EDOCASTI] Persistent state contains multiple singleton rows.');
      }

      if (res.rows.length === 1) {
        const raw = res.rows[0].state;
        this.state = typeof raw === 'string' ? JSON.parse(raw) : raw;

        const revision = Number(res.rows[0].revision);
        if (!Number.isSafeInteger(revision) || revision < 1) {
          throw new Error('[EDOCASTI] Persistent state has an invalid revision.');
        }

        this.postgresRevision = revision;

        const reconciled = this.reconcileLoadedState(this.state);

        if (reconciled) {
          throw new Error(
            '[EDOCASTI] Persistent state requires reconciliation. Startup will not modify durable records. Review and apply a separately approved maintenance operation before restarting.'
          );
        }

        console.log('[EDOCASTI] Loaded durable application state from PostgreSQL.');
      } else {
        throw new Error(
          '[EDOCASTI] PostgreSQL state table is empty. Refusing to initialize from generated seed data. Run the separately reviewed JSON-to-PostgreSQL migration after verifying the target database and source data.'
        );
      }

      await client.query('COMMIT');
      this.postgresStateReady = true;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      this.postgresStateReady = false;
      this.postgresRevision = 0;
      console.error('[EDOCASTI] PostgreSQL persistent state initialization failed:', err);
      throw err;
    } finally {
      client.release();
    }
  }

  private loadDatabase(): Record<string, any> {
    // PostgreSQL mode must not import or reconcile local JSON state.
    if (this.usePostgresState || this.useMysqlState || this.useSqliteState) {
      return this.generateSeedData();
    }
    if (fs.existsSync(DB_FILE)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));

        // READ-ONLY DATA MODE: load existing data without seed or reconciliation changes.
        if (process.env.EDOCASTI_READ_ONLY_DATA === 'true') {
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('Existing data file does not contain a valid database object.');
          }
          console.log('[EDOCASTI] Read-only data mode: loaded existing JSON without modifications.');
          return parsed;
        }

        let dirty = false;
        const fresh = this.generateSeedData();

        if (!parsed.schools || parsed.schools.length === 0) {
          parsed.schools = fresh.schools;
          dirty = true;
        }
        if (!parsed.departments || parsed.departments.length === 0) {
          parsed.departments = fresh.departments;
          dirty = true;
        } else {
          const existingDeptIds = new Set(parsed.departments.map((d: any) => d.id));
          for (const d of fresh.departments) {
            const existing = parsed.departments.find((x: any) => x.id === d.id);
            if (!existing) {
              parsed.departments.push(d);
              dirty = true;
            } else if (!existing.schoolId) {
              existing.schoolId = d.schoolId;
              dirty = true;
            }
          }
          void existingDeptIds;
        }
        if (!parsed.programmes || parsed.programmes.length === 0) {
          parsed.programmes = fresh.programmes;
          dirty = true;
        } else {
          const freshProgIds = new Set(fresh.programmes.map((p: any) => p.id));
          const usedProgIds = new Set([
            ...(parsed.students || []).map((s: any) => s.programmeId),
            ...(parsed.applications || []).map((a: any) => a.programmeId),
            ...(parsed.courses || []).map((c: any) => c.programmeId),
          ]);
          for (const p of fresh.programmes) {
            const existing = parsed.programmes.find((x: any) => x.id === p.id);
            if (!existing) {
              parsed.programmes.push(p);
              dirty = true;
            } else {
              if (!existing.schoolId) {
                existing.schoolId = p.schoolId;
                dirty = true;
              }
              if (!existing.certificationLevel) {
                existing.certificationLevel = p.certificationLevel;
                dirty = true;
              }
              if (existing.name !== p.name && !parsed._v2AcademicMigrationApplied) {
                existing.name = p.name;
                dirty = true;
              }
              if (existing.isActive === undefined) {
                existing.isActive = true;
                dirty = true;
              }
            }
          }
          // Mark older unreferenced seed programmes inactive so Step 1 dropdowns match exact 3 Basic + 16 ND + 5 HND list
          if (!parsed._v2AcademicMigrationApplied) {
            for (const existing of parsed.programmes) {
              if (!freshProgIds.has(existing.id) && !usedProgIds.has(existing.id)) {
                existing.isActive = false;
                dirty = true;
              }
            }
          }
        }
        if (!parsed.courses || parsed.courses.length === 0) {
          parsed.courses = fresh.courses;
          dirty = true;
        } else {
          const existingCourseIds = new Set(parsed.courses.map((c: any) => c.id));
          for (const c of fresh.courses) {
            if (!existingCourseIds.has(c.id)) {
              parsed.courses.push(c);
              dirty = true;
            }
          }
        }
        if (!parsed.users || parsed.users.length === 0) {
          parsed.users = fresh.users;
          dirty = true;
        } else {
          const existingEmails = new Set(
            parsed.users.map((u: any) => String(u.email || '').toLowerCase())
          );
          for (const u of fresh.users) {
            const match = parsed.users.find(
              (x: any) => String(x.email || '').toLowerCase() === String(u.email).toLowerCase()
            );
            if (!match && !existingEmails.has(String(u.email).toLowerCase())) {
              parsed.users.push(u);
              dirty = true;
            } else if (match) {
              if (!match.username && u.username) {
                match.username = u.username;
                dirty = true;
              }
              if (!match.schoolId && u.schoolId) {
                match.schoolId = u.schoolId;
                dirty = true;
              }
            }
          }
        }

        const listKeys = [
          'applications',
          'students',
          'registrations',
          'results',
          'feeSchedules',
          'invoices',
          'payments',
          'attendance',
          'supportTickets',
          'auditLogs',
          'newsArticles',
          'progressionHistory',
          'sliderSlides',
          'issuedDocuments',
          'feeCatalogItems',
          'programFeeSchedules',
          'programFeeScheduleItems',
          'studentFeeObligations',
          'studentPayments',
          'studentPaymentAllocations',
          'passwordResetTokens',
          'feeWaivers',
          'supportingDocumentConfigs',
          'resultComplaints',
          'advancementRequests',
          'guestUploadedDocuments',
        ];
        for (const key of listKeys) {
          if (parsed[key] === undefined || parsed[key] === null || (key === 'supportingDocumentConfigs' && parsed[key].length === 0)) {
            parsed[key] = fresh[key] ?? [];
            dirty = true;
          }
        }

        // Repair any legacy abbreviated/placeholder course titles using official seed titles where known
        const seedCourseByCode = new Map<string, string>(
          (fresh.courses || []).map((c: any) => [String(c.code || '').trim().toUpperCase(), String(c.title || '').trim()])
        );
        for (const crs of parsed.courses || []) {
          if (isPlaceholderCourseTitle(crs.title)) {
            const official = seedCourseByCode.get(String(crs.code || '').trim().toUpperCase());
            if (official) {
              crs.title = official;
              dirty = true;
            }
          }
        }

        if (!parsed.settings || typeof parsed.settings !== 'object') {
          parsed.settings = fresh.settings;
          dirty = true;
        } else {
          const settingsDefaults: Record<string, any> = {
            transcriptFee: 10000,
            certificateFee: 25000,
            basicApplicationFee: fresh.settings.basicApplicationFee,
            ndApplicationFee: fresh.settings.ndApplicationFee,
            hndApplicationFee: fresh.settings.hndApplicationFee,
            acceptanceFee: fresh.settings.acceptanceFee,
            lateRegistrationFee: fresh.settings.lateRegistrationFee,
            bankName: fresh.settings.bankName,
            bankAccountNumber: fresh.settings.bankAccountNumber,
            bankAccountName: fresh.settings.bankAccountName,
            applicationOpenDate: fresh.settings.applicationOpenDate,
            applicationCloseDate: fresh.settings.applicationCloseDate,
            registrationDeadline: fresh.settings.registrationDeadline,
            minJambScore: fresh.settings.minJambScore,
            minOLevelCredits: fresh.settings.minOLevelCredits,
            admissionLetterTemplate: fresh.settings.admissionLetterTemplate,
            notAdmittedDefaultReason: fresh.settings.notAdmittedDefaultReason,
          };
          for (const [k, v] of Object.entries(settingsDefaults)) {
            if (parsed.settings[k] === undefined) {
              parsed.settings[k] = v;
              dirty = true;
            }
          }
          if (!parsed._v2AcademicMigrationApplied && parsed.settings.currentSession === '2025/2026') {
            parsed.settings.currentSession = '2026/2027';
            dirty = true;
          }
        }

        if (!parsed.pageContent || typeof parsed.pageContent !== 'object') {
          parsed.pageContent = fresh.pageContent;
          dirty = true;
        } else {
          for (const key of [
            'howToApplyTitle',
            'howToApplySteps',
            'requirementsSummaryText',
            'applicationSuccessMessage',
            'contactPageTitle',
            'contactOfficeHours',
          ]) {
            if (parsed.pageContent[key] === undefined) {
              parsed.pageContent[key] = fresh.pageContent[key];
              dirty = true;
            }
          }
        }

        if (!parsed._v2AcademicMigrationApplied) {
          parsed._v2AcademicMigrationApplied = true;
          dirty = true;
        }

        if (this.reconcileLoadedState(parsed)) {
          dirty = true;
        }

        if (dirty) {
          this.saveState(parsed);
        }
        return parsed;
      } catch (err) {
        if (process.env.EDOCASTI_READ_ONLY_DATA === 'true') {
          throw new Error(`[EDOCASTI] Read-only data mode refused to start: ${err}`);
        }
        console.warn(`[EDOCASTI] Failed to read ${DB_FILE} (${err}); creating fresh seed.`);
      }
    }

    if (process.env.EDOCASTI_READ_ONLY_DATA === 'true') {
      throw new Error(`[EDOCASTI] Read-only data mode refused to start: data file is missing (${DB_FILE}).`);
    }

    const seed = this.generateSeedData();
    this.saveState(seed);
    return seed;
  }

  public isPersistentStoreReady(): boolean {
    if (this.usePostgresState) return this.postgresStateReady;
    if (this.useMysqlState) return this.mysqlStateReady;
    if (this.useSqliteState) return this.sqliteStateReady;
    return true;
  }

  public getDatabaseAdapter(): string {
    if (this.usePostgresState) return 'postgres';
    if (this.useMysqlState) return 'mysql';
    if (this.useSqliteState) return 'sqlite';
    return 'json';
  }

  public requiresWriteFlush(): boolean {
    return this.usePostgresState || this.useMysqlState;
  }

  public async testDatabaseConnection(): Promise<boolean> {
    try {
      if (this.useMysqlState) {
        return Boolean(this.mysqlStateStore && this.mysqlStateReady && await this.mysqlStateStore.testConnection());
      }
      if (this.useSqliteState) {
        if (!this.sqliteStateStore || !this.sqliteStateReady) return false;
        this.sqliteStateStore.read();
        return true;
      }
      if (this.usePostgresState) return await testPostgresConnection();
      return fs.existsSync(DB_FILE);
    } catch {
      return false;
    }
  }

  public async closePersistentStore(): Promise<void> {
    if (this.sqliteStateStore) {
      this.sqliteStateStore.close();
      this.sqliteStateStore = null;
      this.sqliteStateReady = false;
    }
    if (this.mysqlStateStore) {
      await this.mysqlStateStore.close();
      this.mysqlStateStore = null;
      this.mysqlStateReady = false;
    }
  }

  public getState(): Record<string, any> {
    const unavailable =
      (this.usePostgresState && (!this.postgresStateReady || this.postgresWriteError)) ||
      (this.useMysqlState && (!this.mysqlStateReady || this.mysqlWriteError)) ||
      (this.useSqliteState && !this.sqliteStateReady);
    if (unavailable) {
      const adapter = this.getDatabaseAdapter().toUpperCase();
      const cause = this.mysqlWriteError || this.postgresWriteError || undefined;
      throw new Error(
        `[EDOCASTI] Durable application state is unavailable because ${adapter} persistence is not healthy. Restart only after the persistence failure is investigated.`,
        cause ? { cause } : undefined
      );
    }
    return this.state;
  }

  public saveState(customState?: Record<string, any>): void {
    if (process.env.EDOCASTI_READ_ONLY_DATA === 'true') {
      throw new Error('[EDOCASTI] Write blocked: read-only data mode is enabled.');
    }
    const toSave = customState ?? this.state;
    const snapshot = JSON.stringify(toSave);

    if (this.useSqliteState) {
      if (!this.sqliteStateReady || !this.sqliteStateStore) {
        throw new Error('[EDOCASTI] SQLite state is not initialized; refusing to discard a state write.');
      }
      try {
        this.sqliteRevision = this.sqliteStateStore.save(toSave, this.sqliteRevision);
      } catch (err) {
        this.sqliteStateReady = false;
        throw err;
      }
      return;
    }

    if (this.useMysqlState) {
      if (!this.mysqlStateReady || !this.mysqlStateStore || this.mysqlWriteError) {
        throw new Error('[EDOCASTI] MySQL state is not initialized or is in a failed persistence state.');
      }
      const task = this.mysqlWriteQueue.then(async () => {
        if (this.mysqlWriteError) throw this.mysqlWriteError;
        await this.persistStateToMysql(snapshot);
      });
      this.mysqlWriteQueue = task.catch((err: unknown) => {
        this.mysqlWriteError = err instanceof Error ? err : new Error(String(err));
        this.mysqlStateReady = false;
      });
      return;
    }

    if (this.usePostgresState) {
      if (!this.postgresStateReady) {
        throw new Error('[EDOCASTI] PostgreSQL state is not initialized; refusing to discard a state write.');
      }
      if (this.postgresWriteError) {
        throw new Error('[EDOCASTI] PostgreSQL persistence is in a failed state. Flush/restart is required.', {
          cause: this.postgresWriteError,
        });
      }
      const task = this.postgresWriteQueue.then(async () => {
        if (this.postgresWriteError) throw this.postgresWriteError;
        await this.persistStateToPostgres(snapshot);
      });
      this.postgresWriteQueue = task.catch((err: unknown) => {
        this.postgresWriteError = err instanceof Error ? err : new Error(String(err));
        this.postgresStateReady = false;
      });
      return;
    }

    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmpFile = `${DB_FILE}.tmp`;
    fs.writeFileSync(tmpFile, snapshot, 'utf-8');
    fs.renameSync(tmpFile, DB_FILE);
  }

  public async flushPendingWrites(): Promise<void> {
    if (this.useMysqlState) {
      await this.mysqlWriteQueue;
      if (this.mysqlWriteError) {
        throw new Error('[EDOCASTI] MySQL persistence failed. Pending writes cannot be confirmed.', {
          cause: this.mysqlWriteError,
        });
      }
      if (!this.mysqlStateReady) {
        throw new Error('[EDOCASTI] Cannot flush: MySQL state is not initialized or is unavailable.');
      }
      return;
    }
    if (!this.usePostgresState) return;
    await this.postgresWriteQueue;
    if (this.postgresWriteError) {
      throw new Error('[EDOCASTI] PostgreSQL persistence failed. Pending writes cannot be confirmed.', {
        cause: this.postgresWriteError,
      });
    }
    if (!this.postgresStateReady) {
      throw new Error('[EDOCASTI] Cannot flush: PostgreSQL state is not initialized or is unavailable.');
    }
  }

  private async persistStateToMysql(snapshot: string): Promise<void> {
    if (!this.mysqlStateReady || !this.mysqlStateStore) {
      throw new Error('[EDOCASTI] MySQL state is not ready for persistence.');
    }
    this.mysqlRevision = await this.mysqlStateStore.save(JSON.parse(snapshot), this.mysqlRevision);
  }

  private async persistStateToPostgres(snapshot: string): Promise<void> {
    if (!this.postgresStateReady) {
      throw new Error('[EDOCASTI] PostgreSQL state is not ready for persistence.');
    }

    const client = await getPgClient();

    if (!client) {
      throw new Error('[EDOCASTI] No verified PostgreSQL connection is available for state persistence.');
    }

    try {
      const expectedRevision = this.postgresRevision;

      const result = await client.query(
        `UPDATE ecasti_application_state
            SET state = $1::jsonb,
                revision = revision + 1,
                updated_at = NOW()
          WHERE singleton_id = 1
            AND revision = $2
          RETURNING revision`,
        [snapshot, expectedRevision]
      );

      if (result.rowCount !== 1 || result.rows.length !== 1) {
        throw new Error(
          '[EDOCASTI] Persistent-state revision conflict or missing singleton row. Write refused.'
        );
      }

      const nextRevision = Number(result.rows[0].revision);

      if (
        !Number.isSafeInteger(nextRevision) ||
        nextRevision !== expectedRevision + 1
      ) {
        throw new Error('[EDOCASTI] PostgreSQL returned an unexpected state revision.');
      }

      this.postgresRevision = nextRevision;
    } finally {
      client.release();
    }
  }
  public logAudit(params: {
    action: string;
    resource: string;
    details: Record<string, any>;
    userId?: string | null;
    userEmail?: string | null;
    ipAddress?: string | null;
  }): Record<string, any> {
    const suffix = crypto.randomBytes(3).toString('hex').slice(0, 5);
    const entry = {
      id: `AUD-${Date.now()}-${suffix}`,
      timestamp: utcNowIso(),
      userId: params.userId ?? null,
      userEmail: params.userEmail ?? null,
      action: params.action,
      resource: params.resource,
      details: params.details,
      ipAddress: params.ipAddress ?? null,
    };
    if (!Array.isArray(this.state.auditLogs)) {
      this.state.auditLogs = [];
    }
    this.state.auditLogs.unshift(entry);
    if (this.state.auditLogs.length > 2000) {
      this.state.auditLogs = this.state.auditLogs.slice(0, 2000);
    }
    this.saveState();
    return entry;
  }

  public generateSeedData(): Record<string, any> {
    const passwordHash = hashPassword('Password123!');

    const settings = {
      id: 'default',
      institutionName: 'Edo State College of Agriculture, Science and Technology, Iguoriakhi',
      shortName: 'EDOCASTI',
      motto: 'Excellence in Agriculture, Science & Technology',
      state: 'Edo State',
      country: 'Nigeria',
      currentSession: '2026/2027',
      currentSemester: 'First Semester',
      admissionsOpen: true,
      courseRegistrationOpen: true,
      feePaymentRequiredForReg: true,
      contactEmail: 'info@edocasti.edu.ng',
      contactPhone: '+234 803 000 1234',
      address: 'Iguoriakhi Campus, Benin-Lagos Expressway, Edo State, Nigeria',
      caMaxMarks: 40,
      examMaxMarks: 60,
      transcriptFee: 10000,
      certificateFee: 25000,
      basicApplicationFee: 5000,
      ndApplicationFee: 7500,
      hndApplicationFee: 10000,
      acceptanceFee: 15000,
      lateRegistrationFee: 2500,
      bankName: 'Zenith Bank',
      bankAccountNumber: '1229030737',
      bankAccountName: 'Edo State College of Agriculture and Natural Resources, Iguoriakhi',
      applicationOpenDate: '2026-03-01',
      applicationCloseDate: '2026-12-31',
      registrationDeadline: '2026-12-31',
      minJambScore: 100,
      minOLevelCredits: 4,
      admissionLetterTemplate:
        'Congratulations! Following your successful screening for the {{session}} academic session, you are hereby offered Provisional Admission into {{programmeName}} ({{certificationLevel}}) in the Department of {{departmentName}}, {{schoolName}} at Edo State College of Agriculture, Science and Technology, Iguoriakhi. Your Matriculation Number is {{matricNumber}}.',
      notAdmittedDefaultReason:
        'Candidate did not meet the minimum cut-off / O-Level or quota requirements for the selected programme.',
    };

    const schools = [
      {
        id: 'sch-agric',
        code: 'AGR',
        name: 'School of Agriculture & Natural Resources',
        description: 'Crop production, animal health, fisheries, agribusiness, agricultural extension, and Basic agricultural technology.',
        deanId: 'usr-dean-agric',
        deanName: 'Prof. Osaretin Ekhator',
      },
      {
        id: 'sch-science',
        code: 'SCI',
        name: 'School of Applied Sciences & Computing',
        description: 'Science laboratory technology, food science, statistics, computer science, library science, and Basic applied sciences.',
        deanId: 'usr-dean-science',
        deanName: 'Dr. (Mrs) Adesuwa Igiebor',
      },
      {
        id: 'sch-mgmt',
        code: 'MGT',
        name: 'School of Management & Social Sciences',
        description: 'Accountancy, business administration, public administration, social development, and Basic management sciences.',
        deanId: 'usr-dean-mgmt',
        deanName: 'Dr. Ehigiator Omoregie',
      },
      {
        id: 'sch-eng',
        code: 'ENG',
        name: 'School of Engineering & Environmental Technology',
        description: 'Agricultural & bio-environmental engineering, hydrology, forestry, and wildlife & eco-tourism management.',
        deanId: 'usr-dean-eng',
        deanName: 'Engr. Dr. Efosa Imade',
      },
    ];

    const departments = [
      { id: 'dept-agric', schoolId: 'sch-agric', code: 'AGT', name: 'Agricultural Technology & Crop Production', hodId: 'usr-hod-agric', hodName: 'Dr. Monday Osa-Egharevba' },
      { id: 'dept-animal', schoolId: 'sch-agric', code: 'AHP', name: 'Animal Health & Production Technology' },
      { id: 'dept-fish', schoolId: 'sch-agric', code: 'FIS', name: 'Fisheries & Aquaculture Technology' },
      { id: 'dept-agribus', schoolId: 'sch-agric', code: 'ABM', name: 'Agribusiness Management' },
      { id: 'dept-agext', schoolId: 'sch-agric', code: 'AER', name: 'Agricultural Extension & Rural Development' },
      { id: 'dept-basic-agric', schoolId: 'sch-agric', code: 'BATE', name: 'Basic Agricultural Technology & Engineering' },
      { id: 'dept-cs', schoolId: 'sch-science', code: 'COM', name: 'Computer Science' },
      { id: 'dept-slt', schoolId: 'sch-science', code: 'SLT', name: 'Science Laboratory Technology' },
      { id: 'dept-food', schoolId: 'sch-science', code: 'FST', name: 'Food Science & Technology' },
      { id: 'dept-statistics', schoolId: 'sch-science', code: 'STA', name: 'Statistics' },
      { id: 'dept-lis', schoolId: 'sch-science', code: 'LIS', name: 'Library and Information Science' },
      { id: 'dept-basic-science', schoolId: 'sch-science', code: 'ASCOM', name: 'Basic Applied Sciences & Computing' },
      { id: 'dept-accountancy', schoolId: 'sch-mgmt', code: 'ACC', name: 'Accountancy' },
      { id: 'dept-busadmin', schoolId: 'sch-mgmt', code: 'BAM', name: 'Business Administration & Management' },
      { id: 'dept-pubadmin', schoolId: 'sch-mgmt', code: 'PAD', name: 'Public Administration' },
      { id: 'dept-socdev', schoolId: 'sch-mgmt', code: 'SDV', name: 'Social Development' },
      { id: 'dept-basic-mgmt', schoolId: 'sch-mgmt', code: 'BMS', name: 'Basic Management Sciences' },
      { id: 'dept-eng', schoolId: 'sch-eng', code: 'ABE', name: 'Agricultural & Bio-Environmental Engineering' },
      { id: 'dept-hydrology', schoolId: 'sch-eng', code: 'HWR', name: 'Hydrology & Water Resources Management' },
      { id: 'dept-wildlife', schoolId: 'sch-eng', code: 'WEM', name: 'Wildlife & Eco-Tourism Management' },
      { id: 'dept-forestry', schoolId: 'sch-eng', code: 'FET', name: 'Forestry & Environmental Technology' },
    ];

    const programmes = [
      // BASIC CERTIFICATE (1 Year, 2 Semesters) - 3 Programmes
      {
        id: 'prog-basic-bate',
        schoolId: 'sch-agric',
        departmentId: 'dept-basic-agric',
        code: 'BASIC-BATE',
        name: 'Basic in Agricultural Technology and Engineering (BATE)',
        qualification: 'Basic',
        certificationLevel: 'Basic',
        semester: 'First Semester',
        durationYears: 1,
        description: 'Foundation 1-year certificate programme preparing candidates for agricultural sciences and engineering.',
        requirements: ['Minimum of Four (4) Credits in relevant subjects or Primary/JSCE/BECE/SSCE Attempted (Awaiting Result accepted)'],
        isActive: true,
      },
      {
        id: 'prog-basic-ascom',
        schoolId: 'sch-science',
        departmentId: 'dept-basic-science',
        code: 'BASIC-ASCOM',
        name: 'Basic in Applied Sciences and Computing (ASCOM)',
        qualification: 'Basic',
        certificationLevel: 'Basic',
        semester: 'First Semester',
        durationYears: 1,
        description: 'Foundation 1-year certificate programme in applied sciences, mathematics, and introductory computing.',
        requirements: ['Minimum of Four (4) Credits in relevant subjects or Primary/JSCE/BECE/SSCE Attempted (Awaiting Result accepted)'],
        isActive: true,
      },
      {
        id: 'prog-basic-bms',
        schoolId: 'sch-mgmt',
        departmentId: 'dept-basic-mgmt',
        code: 'BASIC-BMS',
        name: 'Basic in Management Sciences (BMS)',
        qualification: 'Basic',
        certificationLevel: 'Basic',
        semester: 'First Semester',
        durationYears: 1,
        description: 'Foundation 1-year certificate programme in accounting, commerce, and management fundamentals.',
        requirements: ['Minimum of Four (4) Credits in relevant subjects or Primary/JSCE/BECE/SSCE Attempted (Awaiting Result accepted)'],
        isActive: true,
      },

      // NATIONAL DIPLOMA (ND) - 16 Programmes
      {
        id: 'prog-nd-agric',
        schoolId: 'sch-agric',
        departmentId: 'dept-agric',
        code: 'ND-AGT',
        name: 'ND Agricultural Technology',
        qualification: 'ND',
        certificationLevel: 'ND',
        semester: 'First Semester',
        durationYears: 2,
        description: 'Comprehensive practical training in modern mechanized farming, soil science, and crop production.',
        requirements: ['JAMB score 100+', 'Minimum 4 O-Level credits including English and Mathematics in max 2 sittings'],
        isActive: true,
      },
      {
        id: 'prog-nd-animal',
        schoolId: 'sch-agric',
        departmentId: 'dept-animal',
        code: 'ND-AHP',
        name: 'ND Animal Health and Production Technology',
        qualification: 'ND',
        certificationLevel: 'ND',
        semester: 'First Semester',
        durationYears: 2,
        description: 'Livestock management, veterinary hygiene, ruminant and poultry nutrition, and breeding.',
        requirements: ['JAMB score 100+', 'Minimum 4 O-Level credits including English and Mathematics in max 2 sittings'],
        isActive: true,
      },
      {
        id: 'prog-nd-fish',
        schoolId: 'sch-agric',
        departmentId: 'dept-fish',
        code: 'ND-FIS',
        name: 'ND Fisheries Technology',
        qualification: 'ND',
        certificationLevel: 'ND',
        semester: 'First Semester',
        durationYears: 2,
        description: 'Hatchery operations, fish feed formulation, pond management, and aquatic biology.',
        requirements: ['JAMB score 100+', 'Minimum 4 O-Level credits including English and Mathematics in max 2 sittings'],
        isActive: true,
      },
      {
        id: 'prog-nd-hydro',
        schoolId: 'sch-eng',
        departmentId: 'dept-hydrology',
        code: 'ND-HWR',
        name: 'ND Hydrology and Water Resources Management Technology',
        qualification: 'ND',
        certificationLevel: 'ND',
        semester: 'First Semester',
        durationYears: 2,
        description: 'Hydrological measurement, watershed conservation, irrigation water resources, and hydrogeology.',
        requirements: ['JAMB score 100+', 'Minimum 4 O-Level credits including English and Mathematics in max 2 sittings'],
        isActive: true,
      },
      {
        id: 'prog-nd-wildlife',
        schoolId: 'sch-eng',
        departmentId: 'dept-wildlife',
        code: 'ND-WEM',
        name: 'ND Wildlife and Eco-Tourism Management',
        qualification: 'ND',
        certificationLevel: 'ND',
        semester: 'First Semester',
        durationYears: 2,
        description: 'Biodiversity conservation, protected area management, wildlife ecology, and sustainable eco-tourism.',
        requirements: ['JAMB score 100+', 'Minimum 4 O-Level credits including English and Mathematics in max 2 sittings'],
        isActive: true,
      },
      {
        id: 'prog-nd-forestry',
        schoolId: 'sch-eng',
        departmentId: 'dept-forestry',
        code: 'ND-FET',
        name: 'ND Forestry and Environmental Technology',
        qualification: 'ND',
        certificationLevel: 'ND',
        semester: 'First Semester',
        durationYears: 2,
        description: 'Silviculture, agroforestry systems, environmental protection, and timber resource management.',
        requirements: ['JAMB score 100+', 'Minimum 4 O-Level credits including English and Mathematics in max 2 sittings'],
        isActive: true,
      },
      {
        id: 'prog-nd-slt',
        schoolId: 'sch-science',
        departmentId: 'dept-slt',
        code: 'ND-SLT',
        name: 'ND Science Laboratory Technology',
        qualification: 'ND',
        certificationLevel: 'ND',
        semester: 'First Semester',
        durationYears: 2,
        description: 'Applied biochemistry, analytical chemistry, microbiological techniques, and instrumentation.',
        requirements: ['JAMB score 100+', 'Minimum 4 O-Level credits including English and Mathematics in max 2 sittings'],
        isActive: true,
      },
      {
        id: 'prog-nd-fst',
        schoolId: 'sch-science',
        departmentId: 'dept-food',
        code: 'ND-FST',
        name: 'ND Food Science and Technology',
        qualification: 'ND',
        certificationLevel: 'ND',
        semester: 'First Semester',
        durationYears: 2,
        description: 'Food processing, quality assurance, preservation biotechnology, and post-harvest engineering.',
        requirements: ['JAMB score 100+', 'Minimum 4 O-Level credits including English and Mathematics in max 2 sittings'],
        isActive: true,
      },
      {
        id: 'prog-nd-stats',
        schoolId: 'sch-science',
        departmentId: 'dept-statistics',
        code: 'ND-STA',
        name: 'ND Statistics',
        qualification: 'ND',
        certificationLevel: 'ND',
        semester: 'First Semester',
        durationYears: 2,
        description: 'Statistical inference, biostatistics, survey sampling, and data analysis.',
        requirements: ['JAMB score 100+', 'Minimum 4 O-Level credits including English and Mathematics in max 2 sittings'],
        isActive: true,
      },
      {
        id: 'prog-nd-cs',
        schoolId: 'sch-science',
        departmentId: 'dept-cs',
        code: 'ND-COM',
        name: 'ND Computer Science',
        qualification: 'ND',
        certificationLevel: 'ND',
        semester: 'First Semester',
        durationYears: 2,
        description: 'Programming, web systems, database design, computer hardware, and agro-informatics.',
        requirements: ['JAMB score 100+', 'Minimum 4 O-Level credits including English and Mathematics in max 2 sittings'],
        isActive: true,
      },
      {
        id: 'prog-nd-acct',
        schoolId: 'sch-mgmt',
        departmentId: 'dept-accountancy',
        code: 'ND-ACC',
        name: 'ND Accountancy',
        qualification: 'ND',
        certificationLevel: 'ND',
        semester: 'First Semester',
        durationYears: 2,
        description: 'Financial accounting, cost accounting, taxation, auditing, and public sector finance.',
        requirements: ['JAMB score 100+', 'Minimum 4 O-Level credits including English and Mathematics in max 2 sittings'],
        isActive: true,
      },
      {
        id: 'prog-nd-bam',
        schoolId: 'sch-mgmt',
        departmentId: 'dept-busadmin',
        code: 'ND-BAM',
        name: 'ND Business Administration and Management',
        qualification: 'ND',
        certificationLevel: 'ND',
        semester: 'First Semester',
        durationYears: 2,
        description: 'Enterprise management, marketing principles, organizational behaviour, and entrepreneurship.',
        requirements: ['JAMB score 100+', 'Minimum 4 O-Level credits including English and Mathematics in max 2 sittings'],
        isActive: true,
      },
      {
        id: 'prog-nd-pad',
        schoolId: 'sch-mgmt',
        departmentId: 'dept-pubadmin',
        code: 'ND-PAD',
        name: 'ND Public Administration',
        qualification: 'ND',
        certificationLevel: 'ND',
        semester: 'First Semester',
        durationYears: 2,
        description: 'Public policy, local government administration, administrative law, and governance.',
        requirements: ['JAMB score 100+', 'Minimum 4 O-Level credits including English and Mathematics in max 2 sittings'],
        isActive: true,
      },
      {
        id: 'prog-nd-lis',
        schoolId: 'sch-science',
        departmentId: 'dept-lis',
        code: 'ND-LIS',
        name: 'ND Library and Information Science',
        qualification: 'ND',
        certificationLevel: 'ND',
        semester: 'First Semester',
        durationYears: 2,
        description: 'Cataloguing, classification, digital archives, information retrieval, and knowledge systems.',
        requirements: ['JAMB score 100+', 'Minimum 4 O-Level credits including English and Mathematics in max 2 sittings'],
        isActive: true,
      },
      {
        id: 'prog-nd-socdev',
        schoolId: 'sch-mgmt',
        departmentId: 'dept-socdev',
        code: 'ND-SDV',
        name: 'ND Social Development',
        qualification: 'ND',
        certificationLevel: 'ND',
        semester: 'First Semester',
        durationYears: 2,
        description: 'Community development, social welfare administration, youth empowerment, and rural sociology.',
        requirements: ['JAMB score 100+', 'Minimum 4 O-Level credits including English and Mathematics in max 2 sittings'],
        isActive: true,
      },
      {
        id: 'prog-nd-eng',
        schoolId: 'sch-eng',
        departmentId: 'dept-eng',
        code: 'ND-ABE',
        name: 'ND Agricultural and Bio-Environmental Engineering',
        qualification: 'ND',
        certificationLevel: 'ND',
        semester: 'First Semester',
        durationYears: 2,
        description: 'Irrigation architecture, tractor maintenance, bio-energy systems, and soil conservation infrastructure.',
        requirements: ['JAMB score 100+', 'Minimum 4 O-Level credits including English and Mathematics in max 2 sittings'],
        isActive: true,
      },

      // HIGHER NATIONAL DIPLOMA (HND) - 5 Programmes
      {
        id: 'prog-hnd-crop',
        schoolId: 'sch-agric',
        departmentId: 'dept-agric',
        code: 'HND-CPT',
        name: 'HND Crop Production Technology',
        qualification: 'HND',
        certificationLevel: 'HND',
        semester: 'First Semester',
        durationYears: 2,
        description: 'Advanced agronomy, plant breeding, crop protection, and precision farm production.',
        requirements: ['ND/NCE in relevant discipline with 1 Year IT', 'Minimum 4 O-Level credits including English and Mathematics'],
        isActive: true,
      },
      {
        id: 'prog-hnd-animal',
        schoolId: 'sch-agric',
        departmentId: 'dept-animal',
        code: 'HND-APT',
        name: 'HND Animal Production Technology',
        qualification: 'HND',
        certificationLevel: 'HND',
        semester: 'First Semester',
        durationYears: 2,
        description: 'Advanced livestock nutrition, genetics, pasture management, and commercial herd systems.',
        requirements: ['ND/NCE in relevant discipline with 1 Year IT', 'Minimum 4 O-Level credits including English and Mathematics'],
        isActive: true,
      },
      {
        id: 'prog-hnd-aqua',
        schoolId: 'sch-agric',
        departmentId: 'dept-fish',
        code: 'HND-AFT',
        name: 'HND Aquaculture and Fisheries Technology',
        qualification: 'HND',
        certificationLevel: 'HND',
        semester: 'First Semester',
        durationYears: 2,
        description: 'Commercial hatchery engineering, fish pathology, water quality control, and aquaculture enterprise.',
        requirements: ['ND/NCE in relevant discipline with 1 Year IT', 'Minimum 4 O-Level credits including English and Mathematics'],
        isActive: true,
      },
      {
        id: 'prog-hnd-agribus',
        schoolId: 'sch-agric',
        departmentId: 'dept-agribus',
        code: 'HND-ABM',
        name: 'HND Agribusiness Management',
        qualification: 'HND',
        certificationLevel: 'HND',
        semester: 'First Semester',
        durationYears: 2,
        description: 'Agricultural value chain finance, commodity export logistics, farm accounting, and enterprise leadership.',
        requirements: ['ND/NCE in relevant discipline with 1 Year IT', 'Minimum 4 O-Level credits including English and Mathematics'],
        isActive: true,
      },
      {
        id: 'prog-hnd-agext',
        schoolId: 'sch-agric',
        departmentId: 'dept-agext',
        code: 'HND-AER',
        name: 'HND Agricultural Extension and Rural Development',
        qualification: 'HND',
        certificationLevel: 'HND',
        semester: 'First Semester',
        durationYears: 2,
        description: 'Rural innovation diffusion, participatory extension methods, cooperative development, and agricultural communication.',
        requirements: ['ND/NCE in relevant discipline with 1 Year IT', 'Minimum 4 O-Level credits including English and Mathematics'],
        isActive: true,
      },
    ];

    const users = [
      {
        id: 'usr-superadmin',
        email: 'superadmin@edocasti.edu.ng',
        username: 'superadmin',
        passwordHash,
        fullName: 'Engr. Osasere Igbinedion',
        role: 'SUPER_ADMIN',
        phone: '+234 802 111 2233',
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: '2025-01-10T08:00:00Z',
      },
      {
        id: 'usr-admin',
        email: 'admin@edocasti.edu.ng',
        username: 'admin',
        passwordHash,
        fullName: 'Dr. (Mrs) Ekiomado Omoruyi',
        role: 'INSTITUTION_ADMIN',
        phone: '+234 803 222 3344',
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: '2025-01-11T08:00:00Z',
      },
      {
        id: 'usr-rector',
        email: 'rector@edocasti.edu.ng',
        username: 'rector',
        passwordHash,
        fullName: 'Prof. Patrick O. Aghimien',
        role: 'RECTOR',
        phone: '+234 805 333 4455',
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: '2025-01-10T09:00:00Z',
      },
      {
        id: 'usr-registrar',
        email: 'registrar@edocasti.edu.ng',
        username: 'registrar',
        passwordHash,
        fullName: 'Barr. Itohan Edokpayi',
        role: 'REGISTRAR',
        phone: '+234 806 444 5566',
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: '2025-01-12T08:30:00Z',
      },
      {
        id: 'usr-dean-agric',
        email: 'dean.agric@edocasti.edu.ng',
        username: 'dean.agric',
        passwordHash,
        fullName: 'Prof. Osaretin Ekhator',
        role: 'DEAN',
        schoolId: 'sch-agric',
        phone: '+234 806 711 2201',
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: '2025-01-12T08:40:00Z',
      },
      {
        id: 'usr-dean-science',
        email: 'dean.science@edocasti.edu.ng',
        username: 'dean.science',
        passwordHash,
        fullName: 'Dr. (Mrs) Adesuwa Igiebor',
        role: 'DEAN',
        schoolId: 'sch-science',
        phone: '+234 806 711 2202',
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: '2025-01-12T08:41:00Z',
      },
      {
        id: 'usr-dean-mgmt',
        email: 'dean.mgmt@edocasti.edu.ng',
        username: 'dean.mgmt',
        passwordHash,
        fullName: 'Dr. Ehigiator Omoregie',
        role: 'DEAN',
        schoolId: 'sch-mgmt',
        phone: '+234 806 711 2203',
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: '2025-01-12T08:42:00Z',
      },
      {
        id: 'usr-dean-eng',
        email: 'dean.eng@edocasti.edu.ng',
        username: 'dean.eng',
        passwordHash,
        fullName: 'Engr. Dr. Efosa Imade',
        role: 'DEAN',
        schoolId: 'sch-eng',
        phone: '+234 806 711 2204',
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: '2025-01-12T08:43:00Z',
      },
      {
        id: 'usr-admissions',
        email: 'admissions@edocasti.edu.ng',
        username: 'admissions',
        passwordHash,
        fullName: 'Mr. Jude Osahon',
        role: 'ADMISSIONS_OFFICER',
        phone: '+234 807 555 6677',
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: '2025-01-12T09:00:00Z',
      },
      {
        id: 'usr-hod-agric',
        email: 'hod.agric@edocasti.edu.ng',
        username: 'hod.agric',
        passwordHash,
        fullName: 'Dr. Monday Osa-Egharevba',
        role: 'HOD',
        schoolId: 'sch-agric',
        departmentId: 'dept-agric',
        phone: '+234 808 666 7788',
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: '2025-01-12T10:00:00Z',
      },
      {
        id: 'usr-examofficer',
        email: 'examofficer@edocasti.edu.ng',
        username: 'examofficer',
        passwordHash,
        fullName: 'Dr. (Mrs) Osarugue Iyoha',
        role: 'EXAM_OFFICER',
        phone: '+234 808 222 5533',
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: '2025-01-12T10:30:00Z',
      },
      {
        id: 'usr-lecturer-agric',
        email: 'lecturer.agric@edocasti.edu.ng',
        username: 'lecturer.agric',
        passwordHash,
        fullName: 'Dr. Osaze Obanor',
        role: 'LECTURER',
        schoolId: 'sch-agric',
        departmentId: 'dept-agric',
        phone: '+234 809 777 8899',
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: '2025-01-14T08:00:00Z',
      },
      {
        id: 'usr-lecturer-cs',
        email: 'lecturer.cs@edocasti.edu.ng',
        username: 'lecturer.cs',
        passwordHash,
        fullName: 'Engr. Joy Akhere',
        role: 'LECTURER',
        schoolId: 'sch-science',
        departmentId: 'dept-cs',
        phone: '+234 802 888 9900',
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: '2025-01-14T08:30:00Z',
      },
      {
        id: 'usr-bursar',
        email: 'bursar@edocasti.edu.ng',
        username: 'bursar',
        passwordHash,
        fullName: 'Mr. Festus Ojo (FCA)',
        role: 'BURSAR',
        phone: '+234 803 999 0011',
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: '2025-01-12T11:00:00Z',
      },
      {
        id: 'usr-student-1',
        email: 'student.agric@edocasti.edu.ng',
        username: 'student.agric',
        passwordHash,
        fullName: 'Blessing Osasogie Omorodion',
        role: 'STUDENT',
        phone: '+234 810 111 2233',
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: '2025-02-01T10:00:00Z',
      },
      {
        id: 'usr-student-2',
        email: 'student.cs@edocasti.edu.ng',
        username: 'student.cs',
        passwordHash,
        fullName: 'Emanuel Kelvin Igbinoba',
        role: 'STUDENT',
        phone: '+234 812 222 3344',
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: '2025-02-01T10:30:00Z',
      },
      {
        id: 'usr-applicant-1',
        email: 'applicant.jerry@gmail.com',
        username: 'applicant.jerry',
        passwordHash,
        fullName: 'Jerry Osamudiamen Idahosa',
        role: 'APPLICANT',
        phone: '+234 814 333 4455',
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: '2025-03-01T12:00:00Z',
      },
    ];

    const supportingDocumentConfigs = [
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
        allowedFileTypes: ['PDF', 'JPG', 'JPEG', 'PNG'],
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
        allowedFileTypes: ['PDF', 'JPG', 'JPEG', 'PNG'],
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
        allowedFileTypes: ['PDF', 'JPG', 'JPEG', 'PNG'],
        maxSizeMb: 5,
        displayOrder: 4,
        isActive: true,
      },
      // BASIC
      {
        id: 'doccfg-basic-lastschool',
        code: 'BASIC_LAST_SCHOOL_CERT',
        name: 'Last School Certificate / Testimonial (or JSCE/BECE Result)',
        description: 'Last school testimonial, certificate, or JSCE/BECE result.',
        appliesTo: 'BASIC',
        isCompulsory: true,
        allowedFileTypes: ['PDF', 'JPG', 'JPEG', 'PNG'],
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
        allowedFileTypes: ['PDF', 'JPG', 'JPEG', 'PNG'],
        maxSizeMb: 5,
        displayOrder: 6,
        isActive: true,
      },
      // ND
      {
        id: 'doccfg-nd-ssce',
        code: 'ND_SSCE_RESULT',
        name: 'SSCE Result',
        description: 'Clear scan of SSCE/WAEC/NECO/GCE result (NOT screenshot). If Awaiting Result, upload JAMB Slip + Awaiting Result Declaration.',
        appliesTo: 'ND',
        isCompulsory: true,
        requiresAwaitingResultAlternative: true,
        allowedFileTypes: ['PDF', 'JPG', 'JPEG', 'PNG'],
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
        allowedFileTypes: ['PDF', 'JPG', 'JPEG', 'PNG'],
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
        allowedFileTypes: ['PDF', 'JPG', 'JPEG', 'PNG'],
        maxSizeMb: 5,
        displayOrder: 7,
        isActive: true,
      },
      // HND
      {
        id: 'doccfg-hnd-ssce',
        code: 'HND_SSCE_RESULT',
        name: 'SSCE Result',
        description: 'Clear scan of O-Level WAEC/NECO/GCE certificate or statement.',
        appliesTo: 'HND',
        isCompulsory: true,
        allowedFileTypes: ['PDF', 'JPG', 'JPEG', 'PNG'],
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
        allowedFileTypes: ['PDF', 'JPG', 'JPEG', 'PNG'],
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
        allowedFileTypes: ['PDF', 'JPG', 'JPEG', 'PNG'],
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
        allowedFileTypes: ['PDF', 'JPG', 'JPEG', 'PNG'],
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
        allowedFileTypes: ['PDF', 'JPG', 'JPEG', 'PNG'],
        maxSizeMb: 5,
        displayOrder: 9,
        isActive: true,
      },
    ];

    const courses = [
      {
        id: 'crs-agt111',
        departmentId: 'dept-agric',
        programmeId: 'prog-nd-agric',
        code: 'AGT 111',
        title: 'Introduction to Agricultural Science & Agronomy',
        creditUnits: 3,
        level: 'ND I',
        semester: 'First Semester',
        lecturerId: 'usr-lecturer-agric',
        lecturerName: 'Dr. Osaze Obanor',
        isCompulsory: true,
      },
      {
        id: 'crs-agt112',
        departmentId: 'dept-agric',
        programmeId: 'prog-nd-agric',
        code: 'AGT 112',
        title: 'Principles of Crop Production & Soil Fertility',
        creditUnits: 3,
        level: 'ND I',
        semester: 'First Semester',
        lecturerId: 'usr-lecturer-agric',
        lecturerName: 'Dr. Osaze Obanor',
        isCompulsory: true,
      },
      {
        id: 'crs-agt113',
        departmentId: 'dept-agric',
        programmeId: 'prog-nd-agric',
        code: 'AGT 113',
        title: 'Farm Workshop Practice & Safety',
        creditUnits: 2,
        level: 'ND I',
        semester: 'First Semester',
        lecturerId: 'usr-hod-agric',
        lecturerName: 'Dr. Monday Osa-Egharevba',
        isCompulsory: true,
      },
      {
        id: 'crs-gns101',
        departmentId: 'dept-agric',
        programmeId: 'prog-nd-agric',
        code: 'GNS 101',
        title: 'Use of English & Communication Skills I',
        creditUnits: 2,
        level: 'ND I',
        semester: 'First Semester',
        lecturerName: 'General Studies Unit',
        isCompulsory: true,
      },
      {
        id: 'crs-agt121',
        departmentId: 'dept-agric',
        programmeId: 'prog-nd-agric',
        code: 'AGT 121',
        title: 'Soil Conservation & Irrigation Fundamentals',
        creditUnits: 3,
        level: 'ND I',
        semester: 'Second Semester',
        lecturerId: 'usr-lecturer-agric',
        lecturerName: 'Dr. Osaze Obanor',
        isCompulsory: true,
      },
      {
        id: 'crs-agt122',
        departmentId: 'dept-agric',
        programmeId: 'prog-nd-agric',
        code: 'AGT 122',
        title: 'Agricultural Economics & Farm Extension',
        creditUnits: 2,
        level: 'ND I',
        semester: 'Second Semester',
        lecturerId: 'usr-lecturer-agric',
        lecturerName: 'Dr. Osaze Obanor',
        isCompulsory: true,
      },
      {
        id: 'crs-agt211',
        departmentId: 'dept-agric',
        programmeId: 'prog-nd-agric',
        code: 'AGT 211',
        title: 'Mechanized Crop Production & Weed Management',
        creditUnits: 3,
        level: 'ND II',
        semester: 'First Semester',
        lecturerId: 'usr-lecturer-agric',
        lecturerName: 'Dr. Osaze Obanor',
        isCompulsory: true,
      },
      {
        id: 'crs-agt221',
        departmentId: 'dept-agric',
        programmeId: 'prog-nd-agric',
        code: 'AGT 221',
        title: 'Post-Harvest Technology & Agricultural Project',
        creditUnits: 4,
        level: 'ND II',
        semester: 'Second Semester',
        lecturerId: 'usr-hod-agric',
        lecturerName: 'Dr. Monday Osa-Egharevba',
        isCompulsory: true,
      },
      {
        id: 'crs-com111',
        departmentId: 'dept-cs',
        programmeId: 'prog-nd-cs',
        code: 'COM 111',
        title: 'Introduction to Computing & Logic',
        creditUnits: 3,
        level: 'ND I',
        semester: 'First Semester',
        lecturerId: 'usr-lecturer-cs',
        lecturerName: 'Engr. Joy Akhere',
        isCompulsory: true,
      },
      {
        id: 'crs-com112',
        departmentId: 'dept-cs',
        programmeId: 'prog-nd-cs',
        code: 'COM 112',
        title: 'Computer Programming Using Python',
        creditUnits: 3,
        level: 'ND I',
        semester: 'First Semester',
        lecturerId: 'usr-lecturer-cs',
        lecturerName: 'Engr. Joy Akhere',
        isCompulsory: true,
      },
      {
        id: 'crs-com121',
        departmentId: 'dept-cs',
        programmeId: 'prog-nd-cs',
        code: 'COM 121',
        title: 'Database Design & Relational Systems',
        creditUnits: 3,
        level: 'ND I',
        semester: 'Second Semester',
        lecturerId: 'usr-lecturer-cs',
        lecturerName: 'Engr. Joy Akhere',
        isCompulsory: true,
      },
      {
        id: 'crs-com211',
        departmentId: 'dept-cs',
        programmeId: 'prog-nd-cs',
        code: 'COM 211',
        title: 'Software Engineering & Systems Analysis',
        creditUnits: 3,
        level: 'ND II',
        semester: 'First Semester',
        lecturerId: 'usr-lecturer-cs',
        lecturerName: 'Engr. Joy Akhere',
        isCompulsory: true,
      },
      {
        id: 'crs-com221',
        departmentId: 'dept-cs',
        programmeId: 'prog-nd-cs',
        code: 'COM 221',
        title: 'Applied Agro-Informatics Project',
        creditUnits: 4,
        level: 'ND II',
        semester: 'Second Semester',
        lecturerId: 'usr-lecturer-cs',
        lecturerName: 'Engr. Joy Akhere',
        isCompulsory: true,
      },
      {
        id: 'crs-slt111',
        departmentId: 'dept-slt',
        programmeId: 'prog-nd-slt',
        code: 'SLT 111',
        title: 'Laboratory Techniques & Chemical Safety',
        creditUnits: 3,
        level: 'ND I',
        semester: 'First Semester',
        lecturerName: 'SLT Faculty',
        isCompulsory: true,
      },
      {
        id: 'crs-ahp111',
        departmentId: 'dept-animal',
        programmeId: 'prog-nd-animal',
        code: 'AHP 111',
        title: 'Anatomy and Physiology of Farm Animals',
        creditUnits: 3,
        level: 'ND I',
        semester: 'First Semester',
        lecturerName: 'Animal Health Faculty',
        isCompulsory: true,
        isPublished: true,
      },
    ];

    // Ensure every one of the 24 programmes has First & Second Semester courses with schoolId and isPublished
    const existingCourseProgSem = new Set(
      courses.map((c: any) => `${c.programmeId}|${c.level}|${c.semester}`)
    );
    for (const crs of courses as any[]) {
      const p = programmes.find((x) => x.id === crs.programmeId);
      if (!crs.schoolId) crs.schoolId = p?.schoolId || 'sch-agric';
      if (crs.isPublished === undefined) crs.isPublished = true;
    }
    for (const prog of programmes) {
      const codePrefix = prog.code.replace(/^(BASIC-|ND-|HND-)/, '');
      const levels =
        prog.certificationLevel === 'Basic'
          ? ['Basic I']
          : prog.certificationLevel === 'ND'
          ? ['ND I', 'ND II']
          : ['HND I', 'HND II'];
      for (let li = 0; li < levels.length; li++) {
        const lvl = levels[li];
        const yearNum = li + 1;
        for (let si = 0; si < 2; si++) {
          const sem = si === 0 ? 'First Semester' : 'Second Semester';
          const key = `${prog.id}|${lvl}|${sem}`;
          if (!existingCourseProgSem.has(key)) {
            const semNum = si + 1;
            const cleanProgTitle = prog.name.replace(/^(Basic in |ND |HND )/, '');
            courses.push({
              id: `crs-${prog.id}-${yearNum}${semNum}`,
              schoolId: prog.schoolId,
              departmentId: prog.departmentId,
              programmeId: prog.id,
              code: `${codePrefix} ${yearNum}${semNum}1`,
              title: `${cleanProgTitle} ${si === 0 ? 'Principles' : 'Applied Practice'} ${yearNum === 1 ? 'I' : 'II'}`,
              creditUnits: 3,
              level: lvl,
              semester: sem,
              lecturerName: `${cleanProgTitle} Faculty`,
              isCompulsory: true,
              isPublished: true,
            } as any);
            existingCourseProgSem.add(key);
          }
        }
      }
    }

    const students = [
      {
        id: 'std-1',
        matricNumber: 'EDOCASTI/ND/2024/0101',
        userId: 'usr-student-1',
        programmeId: 'prog-nd-agric',
        departmentId: 'dept-agric',
        level: 'ND I',
        sessionAdmitted: '2024/2025',
        academicStatus: 'Good Standing',
        progressionStage: 'ND_I',
        progressionStatus: 'ACTIVE',
        extensionYear: 0,
        gender: 'Female',
        dob: '2004-05-18',
        emergencyContact: 'Mr. Peter Omorodion (+234 803 444 8899)',
        nextOfKin: 'Mrs. Victoria Omorodion (Mother)',
        cgpa: 3.75,
        totalCreditsEarned: 22,
        acceptanceFeePaid: false,
        acceptanceFeeAmount: 15000,
      },
      {
        id: 'std-2',
        matricNumber: 'EDOCASTI/ND/2024/0202',
        userId: 'usr-student-2',
        programmeId: 'prog-nd-cs',
        departmentId: 'dept-cs',
        level: 'ND I',
        sessionAdmitted: '2024/2025',
        academicStatus: 'Good Standing',
        progressionStage: 'ND_I',
        progressionStatus: 'ACTIVE',
        extensionYear: 0,
        gender: 'Male',
        dob: '2003-11-24',
        emergencyContact: 'Chief G. O. Igbinoba (+234 802 555 7711)',
        nextOfKin: 'Chief G. O. Igbinoba (Father)',
        cgpa: 4.15,
        totalCreditsEarned: 24,
        acceptanceFeePaid: false,
        acceptanceFeeAmount: 15000,
      },
    ];

    const applications = [
      {
        id: 'app-001',
        applicationNumber: 'EDOCASTI/2025/APP-00109',
        userId: 'usr-applicant-1',
        programmeId: 'prog-nd-agric',
        session: '2025/2026',
        firstName: 'Jerry',
        lastName: 'Idahosa',
        otherNames: 'Osamudiamen',
        gender: 'Male',
        dob: '2005-08-14',
        phone: '+234 814 333 4455',
        email: 'applicant.jerry@gmail.com',
        stateOfOrigin: 'Edo State',
        lga: 'Oredo',
        residentialAddress: '14 Stadium Road, Benin City, Edo State',
        oLevelResults: [
          { subject: 'English Language', grade: 'C4', examNumber: '420199201', examType: 'WAEC' },
          { subject: 'Mathematics', grade: 'B3', examNumber: '420199201', examType: 'WAEC' },
          { subject: 'Agricultural Science', grade: 'A1', examNumber: '420199201', examType: 'WAEC' },
          { subject: 'Biology', grade: 'B2', examNumber: '420199201', examType: 'WAEC' },
          { subject: 'Chemistry', grade: 'C5', examNumber: '420199201', examType: 'WAEC' },
        ],
        status: 'OFFERED',
        screeningNotes: 'Candidate meets all departmental O-Level requirements with strong performance in Agric Science and Biology.',
        reviewedBy: 'Mr. Jude Osahon (Admissions Officer)',
        submittedAt: '2025-03-05T14:22:00Z',
        decisionAt: '2025-03-12T10:00:00Z',
      },
      {
        id: 'app-002',
        applicationNumber: 'EDOCASTI/2025/APP-00110',
        userId: 'usr-superadmin',
        programmeId: 'prog-nd-cs',
        session: '2025/2026',
        firstName: 'Courage',
        lastName: 'Enabulele',
        otherNames: 'Nosa',
        gender: 'Female',
        dob: '2005-03-20',
        phone: '+234 809 111 9922',
        email: 'courage.enabs@gmail.com',
        stateOfOrigin: 'Edo State',
        lga: 'Ikpoba-Okha',
        residentialAddress: '8 Upper Sakponba Road, Benin City',
        oLevelResults: [
          { subject: 'English Language', grade: 'B3', examNumber: '51928371', examType: 'NECO' },
          { subject: 'Mathematics', grade: 'A1', examNumber: '51928371', examType: 'NECO' },
          { subject: 'Physics', grade: 'B2', examNumber: '51928371', examType: 'NECO' },
          { subject: 'Chemistry', grade: 'B3', examNumber: '51928371', examType: 'NECO' },
          { subject: 'Computer Studies', grade: 'A1', examNumber: '51928371', examType: 'NECO' },
        ],
        status: 'SUBMITTED',
        screeningNotes: 'Pending credential verification by Admissions committee.',
        submittedAt: '2025-03-08T09:15:00Z',
      },
    ];

    const feeSchedules = [
      { id: 'fee-nd1-tuit', programmeId: 'prog-nd-agric', level: 'ND I', session: '2025/2026', title: 'ND Agricultural Technology Tuition Fee', category: 'Tuition', amount: 45000 },
      { id: 'fee-nd1-cs-tuit', programmeId: 'prog-nd-cs', level: 'ND I', session: '2025/2026', title: 'ND Computer Science Tuition Fee', category: 'Tuition', amount: 48000 },
      { id: 'fee-nd1-acc', level: 'ND I', session: '2025/2026', title: 'Admission Acceptance Fee', category: 'Acceptance', amount: 15000 },
      { id: 'fee-nd1-lab', level: 'ND I', session: '2025/2026', title: 'Practical Farm & Laboratory Levy', category: 'Laboratory', amount: 12500 },
      { id: 'fee-nd1-ict', level: 'ND I', session: '2025/2026', title: 'ICT & Portal Service Fee', category: 'Registration', amount: 7500 },
    ];

    const invoices = [
      {
        id: 'inv-001',
        invoiceNumber: 'INV/2025/08191',
        studentId: 'std-1',
        session: '2025/2026',
        title: 'ND I 2025/2026 Consolidated College Fees',
        amount: 65000,
        amountPaid: 65000,
        status: 'PAID',
        dueDate: '2025-11-30',
        createdAt: '2025-10-01T08:00:00Z',
      },
      {
        id: 'inv-002',
        invoiceNumber: 'INV/2025/08192',
        studentId: 'std-2',
        session: '2025/2026',
        title: 'ND I 2025/2026 Consolidated College Fees',
        amount: 65000,
        amountPaid: 35000,
        status: 'PARTIAL',
        dueDate: '2025-11-30',
        createdAt: '2025-10-01T08:00:00Z',
      },
    ];

    const payments = [
      {
        id: 'pay-001',
        reference: 'EDOCASTI-TX-882190',
        invoiceId: 'inv-001',
        studentId: 'std-1',
        amount: 65000,
        channel: 'Remita',
        status: 'VERIFIED',
        providerReference: 'RRR-3991-8821-002',
        paidAt: '2025-10-05T11:45:00Z',
        verifiedBy: 'Mr. Festus Ojo (Bursar)',
      },
      {
        id: 'pay-002',
        reference: 'EDOCASTI-TX-882191',
        invoiceId: 'inv-002',
        studentId: 'std-2',
        amount: 35000,
        channel: 'Interswitch',
        status: 'VERIFIED',
        providerReference: 'ISW-9921-7712',
        paidAt: '2025-10-10T14:30:00Z',
        verifiedBy: 'Mr. Festus Ojo (Bursar)',
      },
    ];

    const registrations = [
      {
        id: 'reg-001',
        studentId: 'std-1',
        session: '2025/2026',
        semester: 'First Semester',
        level: 'ND I',
        courseIds: ['crs-agt111', 'crs-agt112', 'crs-agt113', 'crs-gns101'],
        totalCredits: 10,
        status: 'APPROVED_BY_HOD',
        approvedAt: '2025-10-15T10:00:00Z',
        approvedBy: 'Dr. Monday Osa-Egharevba (HOD)',
        createdAt: '2025-10-12T09:00:00Z',
      },
    ];

    const results = [
      {
        id: 'res-001',
        courseId: 'crs-agt111',
        studentId: 'std-1',
        matricNumber: 'EDOCASTI/ND/2024/0101',
        studentName: 'Blessing Osasogie Omorodion',
        session: '2025/2026',
        semester: 'First Semester',
        caScore: 34,
        examScore: 48,
        totalScore: 82,
        grade: 'A',
        gradePoint: 5.0,
        status: 'PUBLISHED',
        submittedBy: 'Dr. Osaze Obanor',
        verifiedBy: 'Dr. Monday Osa-Egharevba',
        approvedBy: 'Senate / Academic Board',
        publishedAt: '2026-02-10T12:00:00Z',
      },
      {
        id: 'res-002',
        courseId: 'crs-agt112',
        studentId: 'std-1',
        matricNumber: 'EDOCASTI/ND/2024/0101',
        studentName: 'Blessing Osasogie Omorodion',
        session: '2025/2026',
        semester: 'First Semester',
        caScore: 28,
        examScore: 41,
        totalScore: 69,
        grade: 'B',
        gradePoint: 4.0,
        status: 'PUBLISHED',
        submittedBy: 'Dr. Osaze Obanor',
        verifiedBy: 'Dr. Monday Osa-Egharevba',
        approvedBy: 'Senate / Academic Board',
        publishedAt: '2026-02-10T12:00:00Z',
      },
      {
        id: 'res-003',
        courseId: 'crs-com111',
        studentId: 'std-2',
        matricNumber: 'EDOCASTI/ND/2024/0202',
        studentName: 'Emanuel Kelvin Igbinoba',
        session: '2025/2026',
        semester: 'First Semester',
        caScore: 36,
        examScore: 50,
        totalScore: 86,
        grade: 'A',
        gradePoint: 5.0,
        status: 'PUBLISHED',
        submittedBy: 'Engr. Joy Akhere',
        verifiedBy: 'Head of Department',
        approvedBy: 'Senate / Academic Board',
        publishedAt: '2026-02-10T12:00:00Z',
      },
    ];

    const attendance = [
      {
        id: 'att-001',
        courseId: 'crs-agt111',
        lecturerId: 'usr-lecturer-agric',
        date: '2025-10-18',
        type: 'Field Practical',
        topic: 'Soil Profiling and Soil Horizon Identification at College Research Farm',
        records: [
          {
            studentId: 'std-1',
            matricNumber: 'EDOCASTI/ND/2024/0101',
            studentName: 'Blessing Osasogie Omorodion',
            isPresent: true,
          },
        ],
      },
      {
        id: 'att-002',
        courseId: 'crs-com112',
        lecturerId: 'usr-lecturer-cs',
        date: '2025-10-20',
        type: 'Laboratory',
        topic: 'Data Types, Control Structures, and Functional Programming in Python',
        records: [
          {
            studentId: 'std-2',
            matricNumber: 'EDOCASTI/ND/2024/0202',
            studentName: 'Emanuel Kelvin Igbinoba',
            isPresent: true,
          },
        ],
      },
    ];

    const supportTickets = [
      {
        id: 'tkt-001',
        ticketNumber: 'TKT-2025-0041',
        userId: 'usr-student-1',
        userName: 'Blessing Osasogie Omorodion',
        userEmail: 'student.agric@edocasti.edu.ng',
        subject: 'Course Registration Slip print request after addition of elective',
        category: 'Course Registration',
        priority: 'MEDIUM',
        status: 'RESOLVED',
        messages: [
          {
            sender: 'Blessing Osasogie Omorodion',
            role: 'STUDENT',
            message: 'Good day Registry, my HOD approved my course registration but I need to ensure GNS 101 reflects correctly on my printed slip.',
            timestamp: '2025-10-16T11:00:00Z',
          },
          {
            sender: 'Registry Helpdesk',
            role: 'REGISTRAR',
            message: 'Hello Blessing, your course registration record has been updated and synchronized. You can now download the official slip directly from your portal dashboard.',
            timestamp: '2025-10-16T14:30:00Z',
          },
        ],
        createdAt: '2025-10-16T11:00:00Z',
      },
    ];

    const auditLogs = [
      {
        id: 'AUD-001',
        timestamp: '2025-01-10T08:00:00Z',
        userId: 'usr-superadmin',
        userEmail: 'superadmin@edocasti.edu.ng',
        action: 'SYSTEM_INITIALIZATION',
        resource: 'INSTITUTION_PROFILE',
        details: { message: 'Initialized EDOCASTI Portal system database and security core.' },
      },
      {
        id: 'AUD-002',
        timestamp: '2025-03-12T10:00:00Z',
        userId: 'usr-admissions',
        userEmail: 'admissions@edocasti.edu.ng',
        action: 'ADMISSION_OFFER_ISSUED',
        resource: 'APPLICATION_001',
        details: { applicantName: 'Jerry Idahosa', programme: 'ND-AGT', decision: 'OFFERED' },
      },
      {
        id: 'AUD-003',
        timestamp: '2025-10-05T11:45:00Z',
        userId: 'usr-bursar',
        userEmail: 'bursar@edocasti.edu.ng',
        action: 'PAYMENT_VERIFIED',
        resource: 'INV/2025/08191',
        details: { amount: 65000, reference: 'EDOCASTI-TX-882190', channel: 'Remita' },
      },
    ];

    const newsArticles = [
      {
        id: 'news-001',
        title: 'Edo State Government Commissions Modernized Greenhouse & Tractor Mechanization Hub at Iguoriakhi',
        slug: 'edo-govt-commissions-modern-greenhouse-hub',
        summary: 'His Excellency commissions expanded 1,500-acre smart irrigation demonstration perimeter, automated climate greenhouses, and heavy farm equipment workshops.',
        content: 'In fulfillment of the agricultural transformation blueprint for Edo State, the executive governor has officially commissioned the expanded Iguoriakhi Campus mechanization complex. The modern infrastructure provides students of Agricultural Technology, Bio-Environmental Engineering, and Agronomy with hands-on exposure to mechanized seeders, automated harvesters, and solar-powered drip irrigation grids.',
        category: 'Research & Farm',
        isFeaturedInSlider: true,
        status: 'PUBLISHED',
        author: 'Information & Protocol Directorate',
        publishedAt: '2025-10-10T09:00:00Z',
        views: 1240,
      },
      {
        id: 'news-002',
        title: 'Academic Board Announces 2025/2026 Online Screening & Admission Criteria',
        slug: 'academic-board-releases-admissions-guidelines',
        summary: 'Prospective National Diploma (ND) and Higher National Diploma (HND) candidates can now apply and track real-time O-Level vetting online.',
        content: 'The College Admissions Committee wishes to inform the general public and prospective applicants that online registration for the 2025/2026 academic session has formally commenced. All candidates with minimum requirements in WAEC/NECO/NABTEB are invited to upload their biodata and examination credentials directly through the integrated portal.',
        category: 'Admissions',
        isFeaturedInSlider: true,
        status: 'PUBLISHED',
        author: 'Office of the College Registrar',
        publishedAt: '2025-10-08T11:30:00Z',
        views: 3820,
      },
      {
        id: 'news-003',
        title: 'EDOCASTI Computer Science & Agro-Informatics Faculty Deploys AI Crop Disease Diagnostics Model',
        slug: 'cs-department-deploys-ai-crop-diagnostics',
        summary: 'Innovative collaboration between Department of Computer Science and Department of Agricultural Technology yields real-time cassava and maize blight detection tool.',
        content: 'Staff and student researchers from the Department of Computer Science & Software Systems, in active collaboration with the Department of Agricultural Technology, have launched a pilot mobile-ready machine learning model capable of detecting early fungal blight and pest infestation from smartphone farm photos.',
        category: 'Research & Farm',
        isFeaturedInSlider: false,
        status: 'PUBLISHED',
        author: 'ICT & Applied Innovation Centre',
        publishedAt: '2025-09-28T14:15:00Z',
        views: 890,
      },
      {
        id: 'news-004',
        title: 'Bursary Notice: Seamless Remita Electronic Payment Reconciliation for Consolidated Fees',
        slug: 'bursary-electronic-fee-reconciliation-guidelines',
        summary: 'Students are advised to generate authenticated invoices via the portal and verify payments instantly without physical bank queuing.',
        content: 'The Bursary Directorate has streamlined all student fees collections. Payment references (RRR) are dynamically generated per enrolled semester, allowing instant verification and automated production of printable electronic bursary receipts recognized for examination hall clearance.',
        category: 'Notice',
        isFeaturedInSlider: false,
        status: 'PUBLISHED',
        author: 'Directorate of Bursary & Accounts',
        publishedAt: '2025-09-20T08:00:00Z',
        views: 1750,
      },
    ];

    const sliderSlides = [
      {
        id: 'slide-01',
        title: 'Excellence in Agricultural Mechanization & Food Security',
        subtitle: 'Empowering Nigeriaâ€™s next generation of agronomists, bio-environmental engineers, and agro-technologists with world-class practical skills at Iguoriakhi Main Campus.',
        badge: '2025/2026 Admissions Open',
        bgGradient: 'from-emerald-950 via-emerald-900 to-slate-950',
        accentColor: 'amber-400',
        ctaText: 'Apply for Admission Online',
        ctaTab: 'admissions',
        ctaSubSection: 'form',
        iconName: 'Sparkles',
        order: 1,
        isActive: true,
      },
      {
        id: 'slide-02',
        title: '1,500-Acre Demonstration Farms & Modernized Greenhouses',
        subtitle: 'From automated drip-line irrigation to high-yield cassava multiplication and commercial poultry breeding, experience cutting-edge hands-on technical education.',
        badge: 'Research & Field Practicum',
        bgGradient: 'from-green-950 via-emerald-900 to-amber-950',
        accentColor: 'amber-300',
        ctaText: 'Explore Academic Programmes',
        ctaTab: 'public',
        ctaSubSection: 'programmes',
        iconName: 'Tractor',
        order: 2,
        isActive: true,
      },
      {
        id: 'slide-03',
        title: 'Fully Integrated Student Lifecycle & Digital Services',
        subtitle: 'Register semester course units, download HOD-cleared slips, check Senate-approved grades, settle fees via Remita, and access official transcripts 24/7.',
        badge: '100% Digital Campus',
        bgGradient: 'from-slate-950 via-emerald-950 to-slate-900',
        accentColor: 'emerald-400',
        ctaText: 'Enter Student Portal',
        ctaTab: 'student',
        ctaSubSection: 'courses',
        iconName: 'GraduationCap',
        order: 3,
        isActive: true,
      },
    ];

    const pageContent = {
      portalBannerText: 'Edo State College of Agriculture, Science and Technology, Iguoriakhi',
      portalBadgeText: 'Official Portal',
      newsSectionKicker: 'Official Press Releases & College News',
      newsSectionHeading: 'Latest from the Campus & Research Stations',
      rectorName: 'Prof. Patrick O. Aghimien',
      rectorTitle: 'Rector & Provost',
      rectorInstitution: 'Edo State College of Agriculture, Science and Technology, Iguoriakhi',
      rectorKicker: 'Leadership & Institutional Mission',
      rectorHeadline: 'Fostering Practical Innovation in Agronomy, Food Security & Technology',
      rectorParagraph1: 'At EDOCASTI, we are committed to producing graduates equipped with real-world technical competence. Our curricula blend rigorous classroom theory with mandatory field operations on our modernized 1,500-acre research farms, advanced science laboratories, and high-performance computing centers.',
      rectorParagraph2: 'Through this portal, all institutional operationsâ€”from transparent online admissions, fee settlements, continuous assessment entries, and transcript issuanceâ€”are fully integrated, transparent, and auditable.',
      rectorCtaText: 'Apply for 2025/2026 Session',
      rectorAvatarEmoji: 'ðŸ‘¨â€ðŸ«',
      programmesSectionKicker: 'Academic Offerings',
      programmesSectionHeading: 'Departments & Academic Programmes',
      programmesSectionSubheading: 'Explore our departments and accredited National Diploma (ND) and Higher National Diploma (HND) programmes.',
      calendarSectionKicker: 'Official Schedule',
      calendarSectionHeading: '2025/2026 Academic Calendar Highlights',
      calendarItems: [
        {
          id: 'cal-1',
          title: 'Admission & Screening',
          description: 'Online screening portal open for all UTME and direct ND/HND applicants across Edo State.',
          statusLabel: 'Ongoing',
        },
        {
          id: 'cal-2',
          title: 'Course Registration & Lectures',
          description: 'Course enrollment, timetable release, and mandatory farm workshop inductions for ND I and ND II.',
          statusLabel: 'Registration Open',
        },
        {
          id: 'cal-3',
          title: 'Continuous Assessment & Exams',
          description: 'Continuous assessment tests (40%), followed by semester written and laboratory practical examinations (60%).',
          statusLabel: 'Scheduled',
        },
      ],
      faqSectionKicker: 'Help & Guidance',
      faqSectionHeading: 'Frequently Asked Questions',
      faqs: [
        {
          id: 'faq-1',
          q: 'What are the basic admission requirements for National Diploma (ND) programmes?',
          a: 'Candidates must possess at least five (5) credit passes in SSCE/WAEC/NECO/NABTEB at not more than two sittings, including English Language, Mathematics, and three science subjects relevant to the chosen course (such as Agricultural Science/Biology, Chemistry, Physics).',
        },
        {
          id: 'faq-2',
          q: 'Is the admission form screening done entirely online?',
          a: 'Yes. Eligible candidates complete the online biodata, enter their verified O-Level grades, upload documents, and track their screening status directly through this portal.',
        },
        {
          id: 'faq-3',
          q: 'Where is the main campus of EDOCASTI located?',
          a: 'The college main campus is located along Benin-Lagos Expressway at Iguoriakhi, Ovia South-West LGA, Edo State, Nigeria, equipped with research farms and demonstration facilities.',
        },
        {
          id: 'faq-4',
          q: 'How do admitted students receive their admission letters and matriculate?',
          a: 'Once an applicant receives a provisional offer on the portal, they accept the offer online, settle the institutional acceptance fee, receive their matriculation number, and print their official admission letter.',
        },
      ],
      howToApplyTitle: 'How to Apply for 2026/2027 Admissions',
      howToApplySteps: [
        'Select your Certification Level (Basic Certificate, ND, or HND) and choose your First & Second Choice programmes.',
        'Fill in your Personal Details, Next of Kin, and Conditional Academic Qualifications (4 O-Level Credits rule; Awaiting Result allowed).',
        'Upload all compulsory supporting documents and pay the non-refundable application fee into Zenith Bank (1229030737).',
        'Preview all entries, sign the declaration, submit to receive your Application Number (ECANR/2026/...), and track your admission status.',
      ],
      requirementsSummaryText:
        'Minimum of Four (4) Credits in relevant subject areas. SSCE, WAEC, NECO and GCE are acceptable. Awaiting Result candidates can apply! ND requires a minimum JAMB score of 100. HND requires ND/NCE plus 1 Year Industrial Training (IT).',
      applicationSuccessMessage:
        'Your application has been successfully submitted to Edo State College of Agriculture, Science and Technology, Iguoriakhi. Please print your Application Slip and monitor your portal for admission screening updates.',
      contactPageTitle: 'Admissions & Campus Registry Helpdesk',
      contactOfficeHours: 'Monday â€“ Friday, 8:00 AM â€“ 4:00 PM WAT',
      footerBrandTitle: 'EDOCASTI PORTAL',
      footerBrandSubtitle: 'Edo State College of Agriculture, Science & Technology, Iguoriakhi',
      footerDescription: 'Official integrated educational management information system for Iguoriakhi Main Campus, Edo State, Nigeria. Accredited by NBTE.',
      footerLocationHeading: 'Main Campus Location',
      footerLocationAddress: 'Iguoriakhi Main Campus, Benin-Lagos Expressway, Ovia South-West LGA, Edo State, Nigeria.',
      footerContactHeading: 'Helpdesk & Admissions',
      sectionOrder: ['hero', 'news', 'rector', 'programmes', 'calendar', 'faqs', 'footer'],
      hiddenSections: [],
      customSections: [],
    };

    return JSON.parse(
      JSON.stringify({
        settings,
        schools,
        users,
        departments,
        programmes,
        courses,
        supportingDocumentConfigs,
        applications,
        students,
        registrations,
        results,
        resultComplaints: [],
        advancementRequests: [],
        guestUploadedDocuments: [],
        feeSchedules,
        invoices,
        payments,
        attendance,
        supportTickets,
        auditLogs,
        newsArticles,
        progressionHistory: [],
        sliderSlides,
        pageContent,
        issuedDocuments: [],
        feeCatalogItems: [],
        programFeeSchedules: [],
        programFeeScheduleItems: [],
        studentFeeObligations: [],
        studentPayments: [],
        studentPaymentAllocations: [],
        passwordResetTokens: [],
        feeWaivers: [],
        _v2AcademicMigrationApplied: true,
      })
    );
  }
}

export const db = new DatabaseEngine();

export function requireSetting(state: any, key: string, label: string): any {
  const val = state.settings?.[key];
  if (val === undefined || val === null || val === '') {
    throw new Error('CMS_CONFIG_MISSING: The ' + label + ' (' + key + ') is not configured in the CMS.');
  }
  return val;
}
