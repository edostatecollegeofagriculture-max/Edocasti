// server.ts
import "dotenv/config";
import fs4 from "node:fs";
import path4 from "node:path";
import express from "express";

// server/db.ts
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";

// server/neon.ts
import dotenv from "dotenv";
import pg from "pg";
dotenv.config({ override: true });
var { Pool } = pg;
var DATABASE_URL = (process.env.DATABASE_URL || "").trim();
var pgPool = null;
var pgPoolOverride = null;
var postgresDisabled = false;
if (DATABASE_URL) {
  try {
    const pool = new Pool({
      connectionString: DATABASE_URL,
      max: 5,
      connectionTimeoutMillis: 15e3,
      idleTimeoutMillis: 3e4,
      ssl: { rejectUnauthorized: false }
    });
    pool.on("error", (err) => {
      console.warn("[EDOCASTI] PostgreSQL pool idle-connection error:", err?.message || err);
    });
    pgPool = pool;
  } catch (err) {
    console.warn("[EDOCASTI] PostgreSQL pool init skipped - using local store:", err);
    pgPool = null;
  }
} else {
  console.log("[EDOCASTI] DATABASE_URL not configured - using local JSON/in-memory store.");
}
function isPostgresConfigured() {
  return Boolean(pgPoolOverride || DATABASE_URL && pgPool && !postgresDisabled);
}
async function getPgClient() {
  if (pgPoolOverride) {
    return await pgPoolOverride.connect();
  }
  if (!pgPool) return null;
  try {
    const client = await pgPool.connect();
    postgresDisabled = false;
    return client;
  } catch (err) {
    const msg = String(err?.message || err || "");
    const isHardFailure = msg.includes("password authentication failed") || msg.includes("database") && msg.includes("does not exist") || msg.includes("role") && msg.includes("does not exist");
    if (isHardFailure) {
      console.warn(
        "[EDOCASTI] PostgreSQL hard-failure (auth/config) - disabling until restart:",
        msg
      );
      postgresDisabled = true;
    } else {
      console.warn(
        "[EDOCASTI] PostgreSQL transient connection failure - will retry next call:",
        msg
      );
    }
    return null;
  }
}
async function testPostgresConnection() {
  if (pgPoolOverride) {
    try {
      const res = await pgPoolOverride.query("SELECT 1 AS connected");
      return Boolean(res.rows?.[0]?.connected === 1);
    } catch {
      return false;
    }
  }
  if (!pgPool) return false;
  try {
    const res = await pgPool.query("SELECT 1 AS connected");
    postgresDisabled = false;
    return Boolean(res.rows?.[0]?.connected === 1);
  } catch (err) {
    const msg = String(err?.message || err || "");
    if (msg.includes("password authentication failed") || msg.includes("database") && msg.includes("does not exist") || msg.includes("role") && msg.includes("does not exist")) {
      postgresDisabled = true;
    }
    return false;
  }
}

// server/db.ts
var DB_FILE = path.resolve(
  process.cwd(),
  process.env.EDOCASTI_DATA_FILE || path.join("data", "edocasti_db.json")
);
var DATA_DIR = path.dirname(DB_FILE);
function utcNowIso() {
  return (/* @__PURE__ */ new Date()).toISOString().replace(/\.\d{3}Z$/, "Z");
}
function hashPassword(password) {
  const salt = bcrypt.genSaltSync(10);
  return bcrypt.hashSync(password, salt);
}
function verifyPassword(password, passwordHash) {
  try {
    return bcrypt.compareSync(password, passwordHash);
  } catch {
    return false;
  }
}
function isPlaceholderCourseTitle(title) {
  const clean = String(title || "").trim();
  if (clean.length < 4) return true;
  if (/^(FS|SS)\s+Course(\s*\d+)?$/i.test(clean)) return true;
  if (/^ECASTI[A-Z0-9_-]*$/i.test(clean)) return true;
  if (/^(TBD|TBA|Course\s+\d+|Untitled.*)$/i.test(clean)) return true;
  return false;
}
function computeGradeAndPoints(total) {
  if (total >= 70) return { grade: "A", gradePoint: 5 };
  if (total >= 60) return { grade: "B", gradePoint: 4 };
  if (total >= 50) return { grade: "C", gradePoint: 3 };
  if (total >= 45) return { grade: "D", gradePoint: 2 };
  if (total >= 40) return { grade: "E", gradePoint: 1 };
  return { grade: "F", gradePoint: 0 };
}
var MOJIBAKE_REPLACEMENTS = [
  ["\xF0\u0178\u2018\xA8\xE2\u20AC \xF0\u0178 \xAB", "\u{1F468}\u200D\u{1F3EB}"],
  ["\xE2\u201A\xA6", "\u20A6"],
  ["\xC2\xB7", "\xB7"],
  ["\xE2\u20AC\u201D", "\u2014"],
  ["\xE2\u20AC\u201C", "\u2013"],
  ["\xE2\u0153\u2022", "\u2715"],
  ["\xE2\u0153\u201C", "\u2713"],
  ["\xE2\u20AC\xA2", "\u2022"],
  ["\xE2\u20AC\u2122", "\u2019"],
  ["\xE2\u20AC\u02DC", "\u2018"],
  ["\xE2\u20AC\u0153", "\u201C"],
  ["\xE2\u20AC\x9D", "\u201D"]
];
function repairMojibakeText(input) {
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
function repairMojibakeInValue(val) {
  if (typeof val === "string") {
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
  if (val && typeof val === "object") {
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
function isConsolidatedSessionInvoiceTitle(title) {
  const clean = String(title || "");
  return /consolidated\s+(college\s+)?fees/i.test(clean) || /\bconsolidated\b/i.test(clean) && /\bfees\b/i.test(clean);
}
var DatabaseEngine = class {
  constructor() {
    this.usePostgresState = process.env.EDOCASTI_USE_POSTGRES_STATE === "true";
    if (process.env.EDOCASTI_READ_ONLY_DATA !== "true") {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    this.state = this.loadDatabase();
  }
  reconcileLoadedState(parsed) {
    let dirty = false;
    const mojibakeCheck = repairMojibakeInValue(parsed);
    if (mojibakeCheck.changed) {
      dirty = true;
    }
    for (const inv of parsed.invoices || []) {
      if (inv && !inv.isConsolidatedGrouping && isConsolidatedSessionInvoiceTitle(inv.title)) {
        inv.isConsolidatedGrouping = true;
        dirty = true;
      }
    }
    const courseLevelById = new Map(
      (parsed.courses || []).map((c) => [String(c.id), String(c.level || "")])
    );
    if (Array.isArray(parsed.registrations)) {
      const originalLen = parsed.registrations.length;
      parsed.registrations = parsed.registrations.filter((reg) => {
        if (!reg || reg.level !== "ND II" || reg.status !== "APPROVED_BY_HOD") return true;
        const hasGenuineApproval = Boolean(reg.approvedBy || reg.approvedAt);
        const cids = Array.isArray(reg.courseIds) ? reg.courseIds : [];
        const allCoursesAreNd1 = cids.length > 0 && cids.every((cid) => courseLevelById.get(String(cid)) === "ND I");
        if (!hasGenuineApproval && allCoursesAreNd1) {
          return false;
        }
        return true;
      });
      if (parsed.registrations.length !== originalLen) {
        dirty = true;
      }
    }
    const deptById = new Map((parsed.departments || []).map((d) => [d.id, d]));
    const progById = new Map((parsed.programmes || []).map((p) => [p.id, p]));
    for (const dept of parsed.departments || []) {
      if (!dept.schoolId) {
        dept.schoolId = "sch-agric";
        dirty = true;
      }
    }
    for (const prog of parsed.programmes || []) {
      if (!prog.schoolId) {
        prog.schoolId = deptById.get(prog.departmentId)?.schoolId || "sch-agric";
        dirty = true;
      }
      if (!prog.certificationLevel) {
        prog.certificationLevel = prog.qualification === "HND" ? "HND" : prog.qualification === "ND" ? "ND" : "Basic";
        dirty = true;
      }
      if (prog.isActive === void 0) {
        prog.isActive = true;
        dirty = true;
      }
    }
    for (const crs of parsed.courses || []) {
      if (!crs.schoolId) {
        const p = progById.get(crs.programmeId);
        const d = deptById.get(crs.departmentId);
        crs.schoolId = p?.schoolId || d?.schoolId || "sch-agric";
        dirty = true;
      }
      if (crs.isPublished === void 0) {
        crs.isPublished = true;
        dirty = true;
      }
    }
    for (const stu of parsed.students || []) {
      if (!stu.schoolId) {
        const p = progById.get(stu.programmeId);
        const d = deptById.get(stu.departmentId);
        stu.schoolId = p?.schoolId || d?.schoolId || "sch-agric";
        dirty = true;
      }
    }
    return dirty;
  }
  async initializePersistentStore() {
    if (!this.usePostgresState) return;
    const client = await getPgClient();
    if (!client) return;
    try {
      await client.query("BEGIN");
      await client.query(`
        CREATE TABLE IF NOT EXISTS ecasti_application_state (
          singleton_id SMALLINT PRIMARY KEY CHECK (singleton_id = 1),
          state JSONB NOT NULL,
          revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await client.query("SELECT pg_advisory_xact_lock(hashtext('ecasti-json-state-v2'))");
      const res = await client.query("SELECT state FROM ecasti_application_state WHERE singleton_id = 1");
      if (res.rows.length > 0) {
        const raw = res.rows[0].state;
        this.state = typeof raw === "string" ? JSON.parse(raw) : raw;
        const reconciled = this.reconcileLoadedState(this.state);
        if (reconciled) {
          await client.query(
            `UPDATE ecasti_application_state
                SET state = $1::jsonb, revision = revision + 1, updated_at = NOW()
              WHERE singleton_id = 1`,
            [JSON.stringify(this.state)]
          );
        }
        console.log("[EDOCASTI] Loaded durable application state from PostgreSQL.");
      } else {
        await client.query(
          "INSERT INTO ecasti_application_state (singleton_id, state) VALUES (1, $1::jsonb)",
          [JSON.stringify(this.state)]
        );
        console.log("[EDOCASTI] Initialized PostgreSQL from current in-memory state.");
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {
      });
      console.warn("[EDOCASTI] PostgreSQL persistent state init skipped:", err);
    } finally {
      client.release();
    }
  }
  loadDatabase() {
    if (fs.existsSync(DB_FILE)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(DB_FILE, "utf-8"));
        if (process.env.EDOCASTI_READ_ONLY_DATA === "true") {
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            throw new Error("Existing data file does not contain a valid database object.");
          }
          console.log("[EDOCASTI] Read-only data mode: loaded existing JSON without modifications.");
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
          const existingDeptIds = new Set(parsed.departments.map((d) => d.id));
          for (const d of fresh.departments) {
            const existing = parsed.departments.find((x) => x.id === d.id);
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
          const freshProgIds = new Set(fresh.programmes.map((p) => p.id));
          const usedProgIds = /* @__PURE__ */ new Set([
            ...(parsed.students || []).map((s) => s.programmeId),
            ...(parsed.applications || []).map((a) => a.programmeId),
            ...(parsed.courses || []).map((c) => c.programmeId)
          ]);
          for (const p of fresh.programmes) {
            const existing = parsed.programmes.find((x) => x.id === p.id);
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
              if (existing.isActive === void 0) {
                existing.isActive = true;
                dirty = true;
              }
            }
          }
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
          const existingCourseIds = new Set(parsed.courses.map((c) => c.id));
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
            parsed.users.map((u) => String(u.email || "").toLowerCase())
          );
          for (const u of fresh.users) {
            const match = parsed.users.find(
              (x) => String(x.email || "").toLowerCase() === String(u.email).toLowerCase()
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
          "applications",
          "students",
          "registrations",
          "results",
          "feeSchedules",
          "invoices",
          "payments",
          "attendance",
          "supportTickets",
          "auditLogs",
          "newsArticles",
          "progressionHistory",
          "sliderSlides",
          "issuedDocuments",
          "feeCatalogItems",
          "programFeeSchedules",
          "programFeeScheduleItems",
          "studentFeeObligations",
          "studentPayments",
          "studentPaymentAllocations",
          "passwordResetTokens",
          "feeWaivers",
          "supportingDocumentConfigs",
          "resultComplaints",
          "advancementRequests",
          "guestUploadedDocuments"
        ];
        for (const key of listKeys) {
          if (parsed[key] === void 0 || parsed[key] === null || key === "supportingDocumentConfigs" && parsed[key].length === 0) {
            parsed[key] = fresh[key] ?? [];
            dirty = true;
          }
        }
        const seedCourseByCode = new Map(
          (fresh.courses || []).map((c) => [String(c.code || "").trim().toUpperCase(), String(c.title || "").trim()])
        );
        for (const crs of parsed.courses || []) {
          if (isPlaceholderCourseTitle(crs.title)) {
            const official = seedCourseByCode.get(String(crs.code || "").trim().toUpperCase());
            if (official) {
              crs.title = official;
              dirty = true;
            }
          }
        }
        if (!parsed.settings || typeof parsed.settings !== "object") {
          parsed.settings = fresh.settings;
          dirty = true;
        } else {
          const settingsDefaults = {
            transcriptFee: 1e4,
            certificateFee: 25e3,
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
            notAdmittedDefaultReason: fresh.settings.notAdmittedDefaultReason
          };
          for (const [k, v] of Object.entries(settingsDefaults)) {
            if (parsed.settings[k] === void 0) {
              parsed.settings[k] = v;
              dirty = true;
            }
          }
          if (!parsed._v2AcademicMigrationApplied && parsed.settings.currentSession === "2025/2026") {
            parsed.settings.currentSession = "2026/2027";
            dirty = true;
          }
        }
        if (!parsed.pageContent || typeof parsed.pageContent !== "object") {
          parsed.pageContent = fresh.pageContent;
          dirty = true;
        } else {
          for (const key of [
            "howToApplyTitle",
            "howToApplySteps",
            "requirementsSummaryText",
            "applicationSuccessMessage",
            "contactPageTitle",
            "contactOfficeHours"
          ]) {
            if (parsed.pageContent[key] === void 0) {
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
        if (process.env.EDOCASTI_READ_ONLY_DATA === "true") {
          throw new Error(`[EDOCASTI] Read-only data mode refused to start: ${err}`);
        }
        console.warn(`[EDOCASTI] Failed to read ${DB_FILE} (${err}); creating fresh seed.`);
      }
    }
    if (process.env.EDOCASTI_READ_ONLY_DATA === "true") {
      throw new Error(`[EDOCASTI] Read-only data mode refused to start: data file is missing (${DB_FILE}).`);
    }
    const seed = this.generateSeedData();
    this.saveState(seed);
    return seed;
  }
  getState() {
    return this.state;
  }
  saveState(customState) {
    if (process.env.EDOCASTI_READ_ONLY_DATA === "true") {
      throw new Error("[EDOCASTI] Write blocked: read-only data mode is enabled.");
    }
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const toSave = customState ?? this.state;
    const snapshot = JSON.stringify(toSave);
    const tmpFile = `${DB_FILE}.tmp`;
    fs.writeFileSync(tmpFile, snapshot, "utf-8");
    fs.renameSync(tmpFile, DB_FILE);
    if (this.usePostgresState) {
      void this.persistStateToPostgres(snapshot);
    }
  }
  async persistStateToPostgres(snapshot) {
    const client = await getPgClient();
    if (!client) return;
    try {
      await client.query(
        `UPDATE ecasti_application_state
            SET state = $1::jsonb, revision = revision + 1, updated_at = NOW()
          WHERE singleton_id = 1`,
        [snapshot]
      );
    } catch (err) {
      console.warn("[EDOCASTI] Failed to persist state to PostgreSQL:", err);
    } finally {
      client.release();
    }
  }
  logAudit(params) {
    const suffix = crypto.randomBytes(3).toString("hex").slice(0, 5);
    const entry = {
      id: `AUD-${Date.now()}-${suffix}`,
      timestamp: utcNowIso(),
      userId: params.userId ?? null,
      userEmail: params.userEmail ?? null,
      action: params.action,
      resource: params.resource,
      details: params.details,
      ipAddress: params.ipAddress ?? null
    };
    if (!Array.isArray(this.state.auditLogs)) {
      this.state.auditLogs = [];
    }
    this.state.auditLogs.unshift(entry);
    if (this.state.auditLogs.length > 2e3) {
      this.state.auditLogs = this.state.auditLogs.slice(0, 2e3);
    }
    this.saveState();
    return entry;
  }
  generateSeedData() {
    const passwordHash = hashPassword("Password123!");
    const settings = {
      id: "default",
      institutionName: "Edo State College of Agriculture, Science and Technology, Iguoriakhi",
      shortName: "EDOCASTI",
      motto: "Excellence in Agriculture, Science & Technology",
      state: "Edo State",
      country: "Nigeria",
      currentSession: "2026/2027",
      currentSemester: "First Semester",
      admissionsOpen: true,
      courseRegistrationOpen: true,
      feePaymentRequiredForReg: true,
      contactEmail: "info@edocasti.edu.ng",
      contactPhone: "+234 803 000 1234",
      address: "Iguoriakhi Campus, Benin-Lagos Expressway, Edo State, Nigeria",
      caMaxMarks: 40,
      examMaxMarks: 60,
      transcriptFee: 1e4,
      certificateFee: 25e3,
      basicApplicationFee: 5e3,
      ndApplicationFee: 7500,
      hndApplicationFee: 1e4,
      acceptanceFee: 15e3,
      lateRegistrationFee: 2500,
      bankName: "Zenith Bank",
      bankAccountNumber: "1229030737",
      bankAccountName: "Edo State College of Agriculture and Natural Resources, Iguoriakhi",
      applicationOpenDate: "2026-03-01",
      applicationCloseDate: "2026-12-31",
      registrationDeadline: "2026-12-31",
      minJambScore: 100,
      minOLevelCredits: 4,
      admissionLetterTemplate: "Congratulations! Following your successful screening for the {{session}} academic session, you are hereby offered Provisional Admission into {{programmeName}} ({{certificationLevel}}) in the Department of {{departmentName}}, {{schoolName}} at Edo State College of Agriculture, Science and Technology, Iguoriakhi. Your Matriculation Number is {{matricNumber}}.",
      notAdmittedDefaultReason: "Candidate did not meet the minimum cut-off / O-Level or quota requirements for the selected programme."
    };
    const schools = [
      {
        id: "sch-agric",
        code: "AGR",
        name: "School of Agriculture & Natural Resources",
        description: "Crop production, animal health, fisheries, agribusiness, agricultural extension, and Basic agricultural technology.",
        deanId: "usr-dean-agric",
        deanName: "Prof. Osaretin Ekhator"
      },
      {
        id: "sch-science",
        code: "SCI",
        name: "School of Applied Sciences & Computing",
        description: "Science laboratory technology, food science, statistics, computer science, library science, and Basic applied sciences.",
        deanId: "usr-dean-science",
        deanName: "Dr. (Mrs) Adesuwa Igiebor"
      },
      {
        id: "sch-mgmt",
        code: "MGT",
        name: "School of Management & Social Sciences",
        description: "Accountancy, business administration, public administration, social development, and Basic management sciences.",
        deanId: "usr-dean-mgmt",
        deanName: "Dr. Ehigiator Omoregie"
      },
      {
        id: "sch-eng",
        code: "ENG",
        name: "School of Engineering & Environmental Technology",
        description: "Agricultural & bio-environmental engineering, hydrology, forestry, and wildlife & eco-tourism management.",
        deanId: "usr-dean-eng",
        deanName: "Engr. Dr. Efosa Imade"
      }
    ];
    const departments = [
      { id: "dept-agric", schoolId: "sch-agric", code: "AGT", name: "Agricultural Technology & Crop Production", hodId: "usr-hod-agric", hodName: "Dr. Monday Osa-Egharevba" },
      { id: "dept-animal", schoolId: "sch-agric", code: "AHP", name: "Animal Health & Production Technology" },
      { id: "dept-fish", schoolId: "sch-agric", code: "FIS", name: "Fisheries & Aquaculture Technology" },
      { id: "dept-agribus", schoolId: "sch-agric", code: "ABM", name: "Agribusiness Management" },
      { id: "dept-agext", schoolId: "sch-agric", code: "AER", name: "Agricultural Extension & Rural Development" },
      { id: "dept-basic-agric", schoolId: "sch-agric", code: "BATE", name: "Basic Agricultural Technology & Engineering" },
      { id: "dept-cs", schoolId: "sch-science", code: "COM", name: "Computer Science" },
      { id: "dept-slt", schoolId: "sch-science", code: "SLT", name: "Science Laboratory Technology" },
      { id: "dept-food", schoolId: "sch-science", code: "FST", name: "Food Science & Technology" },
      { id: "dept-statistics", schoolId: "sch-science", code: "STA", name: "Statistics" },
      { id: "dept-lis", schoolId: "sch-science", code: "LIS", name: "Library and Information Science" },
      { id: "dept-basic-science", schoolId: "sch-science", code: "ASCOM", name: "Basic Applied Sciences & Computing" },
      { id: "dept-accountancy", schoolId: "sch-mgmt", code: "ACC", name: "Accountancy" },
      { id: "dept-busadmin", schoolId: "sch-mgmt", code: "BAM", name: "Business Administration & Management" },
      { id: "dept-pubadmin", schoolId: "sch-mgmt", code: "PAD", name: "Public Administration" },
      { id: "dept-socdev", schoolId: "sch-mgmt", code: "SDV", name: "Social Development" },
      { id: "dept-basic-mgmt", schoolId: "sch-mgmt", code: "BMS", name: "Basic Management Sciences" },
      { id: "dept-eng", schoolId: "sch-eng", code: "ABE", name: "Agricultural & Bio-Environmental Engineering" },
      { id: "dept-hydrology", schoolId: "sch-eng", code: "HWR", name: "Hydrology & Water Resources Management" },
      { id: "dept-wildlife", schoolId: "sch-eng", code: "WEM", name: "Wildlife & Eco-Tourism Management" },
      { id: "dept-forestry", schoolId: "sch-eng", code: "FET", name: "Forestry & Environmental Technology" }
    ];
    const programmes = [
      // BASIC CERTIFICATE (1 Year, 2 Semesters) - 3 Programmes
      {
        id: "prog-basic-bate",
        schoolId: "sch-agric",
        departmentId: "dept-basic-agric",
        code: "BASIC-BATE",
        name: "Basic in Agricultural Technology and Engineering (BATE)",
        qualification: "Basic",
        certificationLevel: "Basic",
        semester: "First Semester",
        durationYears: 1,
        description: "Foundation 1-year certificate programme preparing candidates for agricultural sciences and engineering.",
        requirements: ["Minimum of Four (4) Credits in relevant subjects or Primary/JSCE/BECE/SSCE Attempted (Awaiting Result accepted)"],
        isActive: true
      },
      {
        id: "prog-basic-ascom",
        schoolId: "sch-science",
        departmentId: "dept-basic-science",
        code: "BASIC-ASCOM",
        name: "Basic in Applied Sciences and Computing (ASCOM)",
        qualification: "Basic",
        certificationLevel: "Basic",
        semester: "First Semester",
        durationYears: 1,
        description: "Foundation 1-year certificate programme in applied sciences, mathematics, and introductory computing.",
        requirements: ["Minimum of Four (4) Credits in relevant subjects or Primary/JSCE/BECE/SSCE Attempted (Awaiting Result accepted)"],
        isActive: true
      },
      {
        id: "prog-basic-bms",
        schoolId: "sch-mgmt",
        departmentId: "dept-basic-mgmt",
        code: "BASIC-BMS",
        name: "Basic in Management Sciences (BMS)",
        qualification: "Basic",
        certificationLevel: "Basic",
        semester: "First Semester",
        durationYears: 1,
        description: "Foundation 1-year certificate programme in accounting, commerce, and management fundamentals.",
        requirements: ["Minimum of Four (4) Credits in relevant subjects or Primary/JSCE/BECE/SSCE Attempted (Awaiting Result accepted)"],
        isActive: true
      },
      // NATIONAL DIPLOMA (ND) - 16 Programmes
      {
        id: "prog-nd-agric",
        schoolId: "sch-agric",
        departmentId: "dept-agric",
        code: "ND-AGT",
        name: "ND Agricultural Technology",
        qualification: "ND",
        certificationLevel: "ND",
        semester: "First Semester",
        durationYears: 2,
        description: "Comprehensive practical training in modern mechanized farming, soil science, and crop production.",
        requirements: ["JAMB score 100+", "Minimum 4 O-Level credits including English and Mathematics in max 2 sittings"],
        isActive: true
      },
      {
        id: "prog-nd-animal",
        schoolId: "sch-agric",
        departmentId: "dept-animal",
        code: "ND-AHP",
        name: "ND Animal Health and Production Technology",
        qualification: "ND",
        certificationLevel: "ND",
        semester: "First Semester",
        durationYears: 2,
        description: "Livestock management, veterinary hygiene, ruminant and poultry nutrition, and breeding.",
        requirements: ["JAMB score 100+", "Minimum 4 O-Level credits including English and Mathematics in max 2 sittings"],
        isActive: true
      },
      {
        id: "prog-nd-fish",
        schoolId: "sch-agric",
        departmentId: "dept-fish",
        code: "ND-FIS",
        name: "ND Fisheries Technology",
        qualification: "ND",
        certificationLevel: "ND",
        semester: "First Semester",
        durationYears: 2,
        description: "Hatchery operations, fish feed formulation, pond management, and aquatic biology.",
        requirements: ["JAMB score 100+", "Minimum 4 O-Level credits including English and Mathematics in max 2 sittings"],
        isActive: true
      },
      {
        id: "prog-nd-hydro",
        schoolId: "sch-eng",
        departmentId: "dept-hydrology",
        code: "ND-HWR",
        name: "ND Hydrology and Water Resources Management Technology",
        qualification: "ND",
        certificationLevel: "ND",
        semester: "First Semester",
        durationYears: 2,
        description: "Hydrological measurement, watershed conservation, irrigation water resources, and hydrogeology.",
        requirements: ["JAMB score 100+", "Minimum 4 O-Level credits including English and Mathematics in max 2 sittings"],
        isActive: true
      },
      {
        id: "prog-nd-wildlife",
        schoolId: "sch-eng",
        departmentId: "dept-wildlife",
        code: "ND-WEM",
        name: "ND Wildlife and Eco-Tourism Management",
        qualification: "ND",
        certificationLevel: "ND",
        semester: "First Semester",
        durationYears: 2,
        description: "Biodiversity conservation, protected area management, wildlife ecology, and sustainable eco-tourism.",
        requirements: ["JAMB score 100+", "Minimum 4 O-Level credits including English and Mathematics in max 2 sittings"],
        isActive: true
      },
      {
        id: "prog-nd-forestry",
        schoolId: "sch-eng",
        departmentId: "dept-forestry",
        code: "ND-FET",
        name: "ND Forestry and Environmental Technology",
        qualification: "ND",
        certificationLevel: "ND",
        semester: "First Semester",
        durationYears: 2,
        description: "Silviculture, agroforestry systems, environmental protection, and timber resource management.",
        requirements: ["JAMB score 100+", "Minimum 4 O-Level credits including English and Mathematics in max 2 sittings"],
        isActive: true
      },
      {
        id: "prog-nd-slt",
        schoolId: "sch-science",
        departmentId: "dept-slt",
        code: "ND-SLT",
        name: "ND Science Laboratory Technology",
        qualification: "ND",
        certificationLevel: "ND",
        semester: "First Semester",
        durationYears: 2,
        description: "Applied biochemistry, analytical chemistry, microbiological techniques, and instrumentation.",
        requirements: ["JAMB score 100+", "Minimum 4 O-Level credits including English and Mathematics in max 2 sittings"],
        isActive: true
      },
      {
        id: "prog-nd-fst",
        schoolId: "sch-science",
        departmentId: "dept-food",
        code: "ND-FST",
        name: "ND Food Science and Technology",
        qualification: "ND",
        certificationLevel: "ND",
        semester: "First Semester",
        durationYears: 2,
        description: "Food processing, quality assurance, preservation biotechnology, and post-harvest engineering.",
        requirements: ["JAMB score 100+", "Minimum 4 O-Level credits including English and Mathematics in max 2 sittings"],
        isActive: true
      },
      {
        id: "prog-nd-stats",
        schoolId: "sch-science",
        departmentId: "dept-statistics",
        code: "ND-STA",
        name: "ND Statistics",
        qualification: "ND",
        certificationLevel: "ND",
        semester: "First Semester",
        durationYears: 2,
        description: "Statistical inference, biostatistics, survey sampling, and data analysis.",
        requirements: ["JAMB score 100+", "Minimum 4 O-Level credits including English and Mathematics in max 2 sittings"],
        isActive: true
      },
      {
        id: "prog-nd-cs",
        schoolId: "sch-science",
        departmentId: "dept-cs",
        code: "ND-COM",
        name: "ND Computer Science",
        qualification: "ND",
        certificationLevel: "ND",
        semester: "First Semester",
        durationYears: 2,
        description: "Programming, web systems, database design, computer hardware, and agro-informatics.",
        requirements: ["JAMB score 100+", "Minimum 4 O-Level credits including English and Mathematics in max 2 sittings"],
        isActive: true
      },
      {
        id: "prog-nd-acct",
        schoolId: "sch-mgmt",
        departmentId: "dept-accountancy",
        code: "ND-ACC",
        name: "ND Accountancy",
        qualification: "ND",
        certificationLevel: "ND",
        semester: "First Semester",
        durationYears: 2,
        description: "Financial accounting, cost accounting, taxation, auditing, and public sector finance.",
        requirements: ["JAMB score 100+", "Minimum 4 O-Level credits including English and Mathematics in max 2 sittings"],
        isActive: true
      },
      {
        id: "prog-nd-bam",
        schoolId: "sch-mgmt",
        departmentId: "dept-busadmin",
        code: "ND-BAM",
        name: "ND Business Administration and Management",
        qualification: "ND",
        certificationLevel: "ND",
        semester: "First Semester",
        durationYears: 2,
        description: "Enterprise management, marketing principles, organizational behaviour, and entrepreneurship.",
        requirements: ["JAMB score 100+", "Minimum 4 O-Level credits including English and Mathematics in max 2 sittings"],
        isActive: true
      },
      {
        id: "prog-nd-pad",
        schoolId: "sch-mgmt",
        departmentId: "dept-pubadmin",
        code: "ND-PAD",
        name: "ND Public Administration",
        qualification: "ND",
        certificationLevel: "ND",
        semester: "First Semester",
        durationYears: 2,
        description: "Public policy, local government administration, administrative law, and governance.",
        requirements: ["JAMB score 100+", "Minimum 4 O-Level credits including English and Mathematics in max 2 sittings"],
        isActive: true
      },
      {
        id: "prog-nd-lis",
        schoolId: "sch-science",
        departmentId: "dept-lis",
        code: "ND-LIS",
        name: "ND Library and Information Science",
        qualification: "ND",
        certificationLevel: "ND",
        semester: "First Semester",
        durationYears: 2,
        description: "Cataloguing, classification, digital archives, information retrieval, and knowledge systems.",
        requirements: ["JAMB score 100+", "Minimum 4 O-Level credits including English and Mathematics in max 2 sittings"],
        isActive: true
      },
      {
        id: "prog-nd-socdev",
        schoolId: "sch-mgmt",
        departmentId: "dept-socdev",
        code: "ND-SDV",
        name: "ND Social Development",
        qualification: "ND",
        certificationLevel: "ND",
        semester: "First Semester",
        durationYears: 2,
        description: "Community development, social welfare administration, youth empowerment, and rural sociology.",
        requirements: ["JAMB score 100+", "Minimum 4 O-Level credits including English and Mathematics in max 2 sittings"],
        isActive: true
      },
      {
        id: "prog-nd-eng",
        schoolId: "sch-eng",
        departmentId: "dept-eng",
        code: "ND-ABE",
        name: "ND Agricultural and Bio-Environmental Engineering",
        qualification: "ND",
        certificationLevel: "ND",
        semester: "First Semester",
        durationYears: 2,
        description: "Irrigation architecture, tractor maintenance, bio-energy systems, and soil conservation infrastructure.",
        requirements: ["JAMB score 100+", "Minimum 4 O-Level credits including English and Mathematics in max 2 sittings"],
        isActive: true
      },
      // HIGHER NATIONAL DIPLOMA (HND) - 5 Programmes
      {
        id: "prog-hnd-crop",
        schoolId: "sch-agric",
        departmentId: "dept-agric",
        code: "HND-CPT",
        name: "HND Crop Production Technology",
        qualification: "HND",
        certificationLevel: "HND",
        semester: "First Semester",
        durationYears: 2,
        description: "Advanced agronomy, plant breeding, crop protection, and precision farm production.",
        requirements: ["ND/NCE in relevant discipline with 1 Year IT", "Minimum 4 O-Level credits including English and Mathematics"],
        isActive: true
      },
      {
        id: "prog-hnd-animal",
        schoolId: "sch-agric",
        departmentId: "dept-animal",
        code: "HND-APT",
        name: "HND Animal Production Technology",
        qualification: "HND",
        certificationLevel: "HND",
        semester: "First Semester",
        durationYears: 2,
        description: "Advanced livestock nutrition, genetics, pasture management, and commercial herd systems.",
        requirements: ["ND/NCE in relevant discipline with 1 Year IT", "Minimum 4 O-Level credits including English and Mathematics"],
        isActive: true
      },
      {
        id: "prog-hnd-aqua",
        schoolId: "sch-agric",
        departmentId: "dept-fish",
        code: "HND-AFT",
        name: "HND Aquaculture and Fisheries Technology",
        qualification: "HND",
        certificationLevel: "HND",
        semester: "First Semester",
        durationYears: 2,
        description: "Commercial hatchery engineering, fish pathology, water quality control, and aquaculture enterprise.",
        requirements: ["ND/NCE in relevant discipline with 1 Year IT", "Minimum 4 O-Level credits including English and Mathematics"],
        isActive: true
      },
      {
        id: "prog-hnd-agribus",
        schoolId: "sch-agric",
        departmentId: "dept-agribus",
        code: "HND-ABM",
        name: "HND Agribusiness Management",
        qualification: "HND",
        certificationLevel: "HND",
        semester: "First Semester",
        durationYears: 2,
        description: "Agricultural value chain finance, commodity export logistics, farm accounting, and enterprise leadership.",
        requirements: ["ND/NCE in relevant discipline with 1 Year IT", "Minimum 4 O-Level credits including English and Mathematics"],
        isActive: true
      },
      {
        id: "prog-hnd-agext",
        schoolId: "sch-agric",
        departmentId: "dept-agext",
        code: "HND-AER",
        name: "HND Agricultural Extension and Rural Development",
        qualification: "HND",
        certificationLevel: "HND",
        semester: "First Semester",
        durationYears: 2,
        description: "Rural innovation diffusion, participatory extension methods, cooperative development, and agricultural communication.",
        requirements: ["ND/NCE in relevant discipline with 1 Year IT", "Minimum 4 O-Level credits including English and Mathematics"],
        isActive: true
      }
    ];
    const users = [
      {
        id: "usr-superadmin",
        email: "superadmin@edocasti.edu.ng",
        username: "superadmin",
        passwordHash,
        fullName: "Engr. Osasere Igbinedion",
        role: "SUPER_ADMIN",
        phone: "+234 802 111 2233",
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: "2025-01-10T08:00:00Z"
      },
      {
        id: "usr-admin",
        email: "admin@edocasti.edu.ng",
        username: "admin",
        passwordHash,
        fullName: "Dr. (Mrs) Ekiomado Omoruyi",
        role: "INSTITUTION_ADMIN",
        phone: "+234 803 222 3344",
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: "2025-01-11T08:00:00Z"
      },
      {
        id: "usr-rector",
        email: "rector@edocasti.edu.ng",
        username: "rector",
        passwordHash,
        fullName: "Prof. Patrick O. Aghimien",
        role: "RECTOR",
        phone: "+234 805 333 4455",
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: "2025-01-10T09:00:00Z"
      },
      {
        id: "usr-registrar",
        email: "registrar@edocasti.edu.ng",
        username: "registrar",
        passwordHash,
        fullName: "Barr. Itohan Edokpayi",
        role: "REGISTRAR",
        phone: "+234 806 444 5566",
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: "2025-01-12T08:30:00Z"
      },
      {
        id: "usr-dean-agric",
        email: "dean.agric@edocasti.edu.ng",
        username: "dean.agric",
        passwordHash,
        fullName: "Prof. Osaretin Ekhator",
        role: "DEAN",
        schoolId: "sch-agric",
        phone: "+234 806 711 2201",
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: "2025-01-12T08:40:00Z"
      },
      {
        id: "usr-dean-science",
        email: "dean.science@edocasti.edu.ng",
        username: "dean.science",
        passwordHash,
        fullName: "Dr. (Mrs) Adesuwa Igiebor",
        role: "DEAN",
        schoolId: "sch-science",
        phone: "+234 806 711 2202",
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: "2025-01-12T08:41:00Z"
      },
      {
        id: "usr-dean-mgmt",
        email: "dean.mgmt@edocasti.edu.ng",
        username: "dean.mgmt",
        passwordHash,
        fullName: "Dr. Ehigiator Omoregie",
        role: "DEAN",
        schoolId: "sch-mgmt",
        phone: "+234 806 711 2203",
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: "2025-01-12T08:42:00Z"
      },
      {
        id: "usr-dean-eng",
        email: "dean.eng@edocasti.edu.ng",
        username: "dean.eng",
        passwordHash,
        fullName: "Engr. Dr. Efosa Imade",
        role: "DEAN",
        schoolId: "sch-eng",
        phone: "+234 806 711 2204",
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: "2025-01-12T08:43:00Z"
      },
      {
        id: "usr-admissions",
        email: "admissions@edocasti.edu.ng",
        username: "admissions",
        passwordHash,
        fullName: "Mr. Jude Osahon",
        role: "ADMISSIONS_OFFICER",
        phone: "+234 807 555 6677",
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: "2025-01-12T09:00:00Z"
      },
      {
        id: "usr-hod-agric",
        email: "hod.agric@edocasti.edu.ng",
        username: "hod.agric",
        passwordHash,
        fullName: "Dr. Monday Osa-Egharevba",
        role: "HOD",
        schoolId: "sch-agric",
        departmentId: "dept-agric",
        phone: "+234 808 666 7788",
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: "2025-01-12T10:00:00Z"
      },
      {
        id: "usr-examofficer",
        email: "examofficer@edocasti.edu.ng",
        username: "examofficer",
        passwordHash,
        fullName: "Dr. (Mrs) Osarugue Iyoha",
        role: "EXAM_OFFICER",
        phone: "+234 808 222 5533",
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: "2025-01-12T10:30:00Z"
      },
      {
        id: "usr-lecturer-agric",
        email: "lecturer.agric@edocasti.edu.ng",
        username: "lecturer.agric",
        passwordHash,
        fullName: "Dr. Osaze Obanor",
        role: "LECTURER",
        schoolId: "sch-agric",
        departmentId: "dept-agric",
        phone: "+234 809 777 8899",
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: "2025-01-14T08:00:00Z"
      },
      {
        id: "usr-lecturer-cs",
        email: "lecturer.cs@edocasti.edu.ng",
        username: "lecturer.cs",
        passwordHash,
        fullName: "Engr. Joy Akhere",
        role: "LECTURER",
        schoolId: "sch-science",
        departmentId: "dept-cs",
        phone: "+234 802 888 9900",
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: "2025-01-14T08:30:00Z"
      },
      {
        id: "usr-bursar",
        email: "bursar@edocasti.edu.ng",
        username: "bursar",
        passwordHash,
        fullName: "Mr. Festus Ojo (FCA)",
        role: "BURSAR",
        phone: "+234 803 999 0011",
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: "2025-01-12T11:00:00Z"
      },
      {
        id: "usr-student-1",
        email: "student.agric@edocasti.edu.ng",
        username: "student.agric",
        passwordHash,
        fullName: "Blessing Osasogie Omorodion",
        role: "STUDENT",
        phone: "+234 810 111 2233",
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: "2025-02-01T10:00:00Z"
      },
      {
        id: "usr-student-2",
        email: "student.cs@edocasti.edu.ng",
        username: "student.cs",
        passwordHash,
        fullName: "Emanuel Kelvin Igbinoba",
        role: "STUDENT",
        phone: "+234 812 222 3344",
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: "2025-02-01T10:30:00Z"
      },
      {
        id: "usr-applicant-1",
        email: "applicant.jerry@gmail.com",
        username: "applicant.jerry",
        passwordHash,
        fullName: "Jerry Osamudiamen Idahosa",
        role: "APPLICANT",
        phone: "+234 814 333 4455",
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: "2025-03-01T12:00:00Z"
      }
    ];
    const supportingDocumentConfigs = [
      {
        id: "doccfg-passport",
        code: "PASSPORT_PHOTO",
        name: "Passport Photograph",
        description: "Recent passport photograph on a plain white background (JPG/PNG, max 2MB).",
        appliesTo: "ALL",
        isCompulsory: true,
        allowedFileTypes: ["JPG", "JPEG", "PNG"],
        maxSizeMb: 2,
        displayOrder: 1,
        isActive: true
      },
      {
        id: "doccfg-birth",
        code: "BIRTH_CERT",
        name: "Birth Certificate / Age Declaration",
        description: "Official Birth Certificate or Sworn Age Declaration.",
        appliesTo: "ALL",
        isCompulsory: true,
        allowedFileTypes: ["PDF", "JPG", "JPEG", "PNG"],
        maxSizeMb: 5,
        displayOrder: 2,
        isActive: true
      },
      {
        id: "doccfg-lga",
        code: "LGA_ORIGIN",
        name: "Local Government Identification / Certificate of Origin",
        description: "Local Government Area identification or Certificate of Origin.",
        appliesTo: "ALL",
        isCompulsory: true,
        allowedFileTypes: ["PDF", "JPG", "JPEG", "PNG"],
        maxSizeMb: 5,
        displayOrder: 3,
        isActive: true
      },
      {
        id: "doccfg-payment",
        code: "PAYMENT_RECEIPT",
        name: "Proof of Payment / Application Fee Receipt",
        description: "Bank transfer receipt, deposit teller, or online payment confirmation.",
        appliesTo: "ALL",
        isCompulsory: true,
        allowedFileTypes: ["PDF", "JPG", "JPEG", "PNG"],
        maxSizeMb: 5,
        displayOrder: 4,
        isActive: true
      },
      // BASIC
      {
        id: "doccfg-basic-lastschool",
        code: "BASIC_LAST_SCHOOL_CERT",
        name: "Last School Certificate / Testimonial (or JSCE/BECE Result)",
        description: "Last school testimonial, certificate, or JSCE/BECE result.",
        appliesTo: "BASIC",
        isCompulsory: true,
        allowedFileTypes: ["PDF", "JPG", "JPEG", "PNG"],
        maxSizeMb: 5,
        displayOrder: 5,
        isActive: true
      },
      {
        id: "doccfg-basic-primary",
        code: "PRIMARY_SCHOOL_CERT",
        name: "Primary School Certificate",
        description: "First School Leaving Certificate (Optional if available).",
        appliesTo: "BASIC",
        isCompulsory: false,
        allowedFileTypes: ["PDF", "JPG", "JPEG", "PNG"],
        maxSizeMb: 5,
        displayOrder: 6,
        isActive: true
      },
      // ND
      {
        id: "doccfg-nd-ssce",
        code: "ND_SSCE_RESULT",
        name: "SSCE Result",
        description: "Clear scan of SSCE/WAEC/NECO/GCE result (NOT screenshot). If Awaiting Result, upload JAMB Slip + Awaiting Result Declaration.",
        appliesTo: "ND",
        isCompulsory: true,
        requiresAwaitingResultAlternative: true,
        allowedFileTypes: ["PDF", "JPG", "JPEG", "PNG"],
        maxSizeMb: 5,
        displayOrder: 5,
        isActive: true
      },
      {
        id: "doccfg-nd-jamb",
        code: "ND_JAMB_SLIP",
        name: "JAMB Result Slip",
        description: "Official UTME/JAMB result slip showing score (minimum 100).",
        appliesTo: "ND",
        isCompulsory: true,
        allowedFileTypes: ["PDF", "JPG", "JPEG", "PNG"],
        maxSizeMb: 5,
        displayOrder: 6,
        isActive: true
      },
      {
        id: "doccfg-nd-jamb-adm",
        code: "ND_JAMB_ADMISSION_LETTER",
        name: "JAMB Admission Letter",
        description: "Optional during application; compulsory post-admission in Student Portal.",
        appliesTo: "ND",
        isCompulsory: false,
        isOptionalAfterAdmission: true,
        allowedFileTypes: ["PDF", "JPG", "JPEG", "PNG"],
        maxSizeMb: 5,
        displayOrder: 7,
        isActive: true
      },
      // HND
      {
        id: "doccfg-hnd-ssce",
        code: "HND_SSCE_RESULT",
        name: "SSCE Result",
        description: "Clear scan of O-Level WAEC/NECO/GCE certificate or statement.",
        appliesTo: "HND",
        isCompulsory: true,
        allowedFileTypes: ["PDF", "JPG", "JPEG", "PNG"],
        maxSizeMb: 5,
        displayOrder: 5,
        isActive: true
      },
      {
        id: "doccfg-hnd-nd-cert",
        code: "HND_ND_CERTIFICATE",
        name: "ND Certificate (or ND Statement of Result)",
        description: "National Diploma Certificate or Official Statement of Result.",
        appliesTo: "HND",
        isCompulsory: true,
        allowedFileTypes: ["PDF", "JPG", "JPEG", "PNG"],
        maxSizeMb: 5,
        displayOrder: 6,
        isActive: true
      },
      {
        id: "doccfg-hnd-transcript",
        code: "HND_ND_TRANSCRIPT",
        name: "ND Transcript / Statement of Result",
        description: "Official ND academic transcript or grade statement.",
        appliesTo: "HND",
        isCompulsory: true,
        allowedFileTypes: ["PDF", "JPG", "JPEG", "PNG"],
        maxSizeMb: 5,
        displayOrder: 7,
        isActive: true
      },
      {
        id: "doccfg-hnd-it",
        code: "HND_IT_LETTER",
        name: "Industrial Training (IT) Completion Letter",
        description: "Signed 1-Year Industrial Training / SIWES completion attestation letter.",
        appliesTo: "HND",
        isCompulsory: true,
        allowedFileTypes: ["PDF", "JPG", "JPEG", "PNG"],
        maxSizeMb: 5,
        displayOrder: 8,
        isActive: true
      },
      {
        id: "doccfg-hnd-jamb",
        code: "HND_JAMB_ADMISSION_LETTER",
        name: "ND JAMB / Admission Letter",
        description: "Optional ND JAMB admission letter for institutional archive.",
        appliesTo: "HND",
        isCompulsory: false,
        allowedFileTypes: ["PDF", "JPG", "JPEG", "PNG"],
        maxSizeMb: 5,
        displayOrder: 9,
        isActive: true
      }
    ];
    const courses = [
      {
        id: "crs-agt111",
        departmentId: "dept-agric",
        programmeId: "prog-nd-agric",
        code: "AGT 111",
        title: "Introduction to Agricultural Science & Agronomy",
        creditUnits: 3,
        level: "ND I",
        semester: "First Semester",
        lecturerId: "usr-lecturer-agric",
        lecturerName: "Dr. Osaze Obanor",
        isCompulsory: true
      },
      {
        id: "crs-agt112",
        departmentId: "dept-agric",
        programmeId: "prog-nd-agric",
        code: "AGT 112",
        title: "Principles of Crop Production & Soil Fertility",
        creditUnits: 3,
        level: "ND I",
        semester: "First Semester",
        lecturerId: "usr-lecturer-agric",
        lecturerName: "Dr. Osaze Obanor",
        isCompulsory: true
      },
      {
        id: "crs-agt113",
        departmentId: "dept-agric",
        programmeId: "prog-nd-agric",
        code: "AGT 113",
        title: "Farm Workshop Practice & Safety",
        creditUnits: 2,
        level: "ND I",
        semester: "First Semester",
        lecturerId: "usr-hod-agric",
        lecturerName: "Dr. Monday Osa-Egharevba",
        isCompulsory: true
      },
      {
        id: "crs-gns101",
        departmentId: "dept-agric",
        programmeId: "prog-nd-agric",
        code: "GNS 101",
        title: "Use of English & Communication Skills I",
        creditUnits: 2,
        level: "ND I",
        semester: "First Semester",
        lecturerName: "General Studies Unit",
        isCompulsory: true
      },
      {
        id: "crs-agt121",
        departmentId: "dept-agric",
        programmeId: "prog-nd-agric",
        code: "AGT 121",
        title: "Soil Conservation & Irrigation Fundamentals",
        creditUnits: 3,
        level: "ND I",
        semester: "Second Semester",
        lecturerId: "usr-lecturer-agric",
        lecturerName: "Dr. Osaze Obanor",
        isCompulsory: true
      },
      {
        id: "crs-agt122",
        departmentId: "dept-agric",
        programmeId: "prog-nd-agric",
        code: "AGT 122",
        title: "Agricultural Economics & Farm Extension",
        creditUnits: 2,
        level: "ND I",
        semester: "Second Semester",
        lecturerId: "usr-lecturer-agric",
        lecturerName: "Dr. Osaze Obanor",
        isCompulsory: true
      },
      {
        id: "crs-agt211",
        departmentId: "dept-agric",
        programmeId: "prog-nd-agric",
        code: "AGT 211",
        title: "Mechanized Crop Production & Weed Management",
        creditUnits: 3,
        level: "ND II",
        semester: "First Semester",
        lecturerId: "usr-lecturer-agric",
        lecturerName: "Dr. Osaze Obanor",
        isCompulsory: true
      },
      {
        id: "crs-agt221",
        departmentId: "dept-agric",
        programmeId: "prog-nd-agric",
        code: "AGT 221",
        title: "Post-Harvest Technology & Agricultural Project",
        creditUnits: 4,
        level: "ND II",
        semester: "Second Semester",
        lecturerId: "usr-hod-agric",
        lecturerName: "Dr. Monday Osa-Egharevba",
        isCompulsory: true
      },
      {
        id: "crs-com111",
        departmentId: "dept-cs",
        programmeId: "prog-nd-cs",
        code: "COM 111",
        title: "Introduction to Computing & Logic",
        creditUnits: 3,
        level: "ND I",
        semester: "First Semester",
        lecturerId: "usr-lecturer-cs",
        lecturerName: "Engr. Joy Akhere",
        isCompulsory: true
      },
      {
        id: "crs-com112",
        departmentId: "dept-cs",
        programmeId: "prog-nd-cs",
        code: "COM 112",
        title: "Computer Programming Using Python",
        creditUnits: 3,
        level: "ND I",
        semester: "First Semester",
        lecturerId: "usr-lecturer-cs",
        lecturerName: "Engr. Joy Akhere",
        isCompulsory: true
      },
      {
        id: "crs-com121",
        departmentId: "dept-cs",
        programmeId: "prog-nd-cs",
        code: "COM 121",
        title: "Database Design & Relational Systems",
        creditUnits: 3,
        level: "ND I",
        semester: "Second Semester",
        lecturerId: "usr-lecturer-cs",
        lecturerName: "Engr. Joy Akhere",
        isCompulsory: true
      },
      {
        id: "crs-com211",
        departmentId: "dept-cs",
        programmeId: "prog-nd-cs",
        code: "COM 211",
        title: "Software Engineering & Systems Analysis",
        creditUnits: 3,
        level: "ND II",
        semester: "First Semester",
        lecturerId: "usr-lecturer-cs",
        lecturerName: "Engr. Joy Akhere",
        isCompulsory: true
      },
      {
        id: "crs-com221",
        departmentId: "dept-cs",
        programmeId: "prog-nd-cs",
        code: "COM 221",
        title: "Applied Agro-Informatics Project",
        creditUnits: 4,
        level: "ND II",
        semester: "Second Semester",
        lecturerId: "usr-lecturer-cs",
        lecturerName: "Engr. Joy Akhere",
        isCompulsory: true
      },
      {
        id: "crs-slt111",
        departmentId: "dept-slt",
        programmeId: "prog-nd-slt",
        code: "SLT 111",
        title: "Laboratory Techniques & Chemical Safety",
        creditUnits: 3,
        level: "ND I",
        semester: "First Semester",
        lecturerName: "SLT Faculty",
        isCompulsory: true
      },
      {
        id: "crs-ahp111",
        departmentId: "dept-animal",
        programmeId: "prog-nd-animal",
        code: "AHP 111",
        title: "Anatomy and Physiology of Farm Animals",
        creditUnits: 3,
        level: "ND I",
        semester: "First Semester",
        lecturerName: "Animal Health Faculty",
        isCompulsory: true,
        isPublished: true
      }
    ];
    const existingCourseProgSem = new Set(
      courses.map((c) => `${c.programmeId}|${c.level}|${c.semester}`)
    );
    for (const crs of courses) {
      const p = programmes.find((x) => x.id === crs.programmeId);
      if (!crs.schoolId) crs.schoolId = p?.schoolId || "sch-agric";
      if (crs.isPublished === void 0) crs.isPublished = true;
    }
    for (const prog of programmes) {
      const codePrefix = prog.code.replace(/^(BASIC-|ND-|HND-)/, "");
      const levels = prog.certificationLevel === "Basic" ? ["Basic I"] : prog.certificationLevel === "ND" ? ["ND I", "ND II"] : ["HND I", "HND II"];
      for (let li = 0; li < levels.length; li++) {
        const lvl = levels[li];
        const yearNum = li + 1;
        for (let si = 0; si < 2; si++) {
          const sem = si === 0 ? "First Semester" : "Second Semester";
          const key = `${prog.id}|${lvl}|${sem}`;
          if (!existingCourseProgSem.has(key)) {
            const semNum = si + 1;
            const cleanProgTitle = prog.name.replace(/^(Basic in |ND |HND )/, "");
            courses.push({
              id: `crs-${prog.id}-${yearNum}${semNum}`,
              schoolId: prog.schoolId,
              departmentId: prog.departmentId,
              programmeId: prog.id,
              code: `${codePrefix} ${yearNum}${semNum}1`,
              title: `${cleanProgTitle} ${si === 0 ? "Principles" : "Applied Practice"} ${yearNum === 1 ? "I" : "II"}`,
              creditUnits: 3,
              level: lvl,
              semester: sem,
              lecturerName: `${cleanProgTitle} Faculty`,
              isCompulsory: true,
              isPublished: true
            });
            existingCourseProgSem.add(key);
          }
        }
      }
    }
    const students = [
      {
        id: "std-1",
        matricNumber: "EDOCASTI/ND/2024/0101",
        userId: "usr-student-1",
        programmeId: "prog-nd-agric",
        departmentId: "dept-agric",
        level: "ND I",
        sessionAdmitted: "2024/2025",
        academicStatus: "Good Standing",
        progressionStage: "ND_I",
        progressionStatus: "ACTIVE",
        extensionYear: 0,
        gender: "Female",
        dob: "2004-05-18",
        emergencyContact: "Mr. Peter Omorodion (+234 803 444 8899)",
        nextOfKin: "Mrs. Victoria Omorodion (Mother)",
        cgpa: 3.75,
        totalCreditsEarned: 22,
        acceptanceFeePaid: false,
        acceptanceFeeAmount: 15e3
      },
      {
        id: "std-2",
        matricNumber: "EDOCASTI/ND/2024/0202",
        userId: "usr-student-2",
        programmeId: "prog-nd-cs",
        departmentId: "dept-cs",
        level: "ND I",
        sessionAdmitted: "2024/2025",
        academicStatus: "Good Standing",
        progressionStage: "ND_I",
        progressionStatus: "ACTIVE",
        extensionYear: 0,
        gender: "Male",
        dob: "2003-11-24",
        emergencyContact: "Chief G. O. Igbinoba (+234 802 555 7711)",
        nextOfKin: "Chief G. O. Igbinoba (Father)",
        cgpa: 4.15,
        totalCreditsEarned: 24,
        acceptanceFeePaid: false,
        acceptanceFeeAmount: 15e3
      }
    ];
    const applications = [
      {
        id: "app-001",
        applicationNumber: "EDOCASTI/2025/APP-00109",
        userId: "usr-applicant-1",
        programmeId: "prog-nd-agric",
        session: "2025/2026",
        firstName: "Jerry",
        lastName: "Idahosa",
        otherNames: "Osamudiamen",
        gender: "Male",
        dob: "2005-08-14",
        phone: "+234 814 333 4455",
        email: "applicant.jerry@gmail.com",
        stateOfOrigin: "Edo State",
        lga: "Oredo",
        residentialAddress: "14 Stadium Road, Benin City, Edo State",
        oLevelResults: [
          { subject: "English Language", grade: "C4", examNumber: "420199201", examType: "WAEC" },
          { subject: "Mathematics", grade: "B3", examNumber: "420199201", examType: "WAEC" },
          { subject: "Agricultural Science", grade: "A1", examNumber: "420199201", examType: "WAEC" },
          { subject: "Biology", grade: "B2", examNumber: "420199201", examType: "WAEC" },
          { subject: "Chemistry", grade: "C5", examNumber: "420199201", examType: "WAEC" }
        ],
        status: "OFFERED",
        screeningNotes: "Candidate meets all departmental O-Level requirements with strong performance in Agric Science and Biology.",
        reviewedBy: "Mr. Jude Osahon (Admissions Officer)",
        submittedAt: "2025-03-05T14:22:00Z",
        decisionAt: "2025-03-12T10:00:00Z"
      },
      {
        id: "app-002",
        applicationNumber: "EDOCASTI/2025/APP-00110",
        userId: "usr-superadmin",
        programmeId: "prog-nd-cs",
        session: "2025/2026",
        firstName: "Courage",
        lastName: "Enabulele",
        otherNames: "Nosa",
        gender: "Female",
        dob: "2005-03-20",
        phone: "+234 809 111 9922",
        email: "courage.enabs@gmail.com",
        stateOfOrigin: "Edo State",
        lga: "Ikpoba-Okha",
        residentialAddress: "8 Upper Sakponba Road, Benin City",
        oLevelResults: [
          { subject: "English Language", grade: "B3", examNumber: "51928371", examType: "NECO" },
          { subject: "Mathematics", grade: "A1", examNumber: "51928371", examType: "NECO" },
          { subject: "Physics", grade: "B2", examNumber: "51928371", examType: "NECO" },
          { subject: "Chemistry", grade: "B3", examNumber: "51928371", examType: "NECO" },
          { subject: "Computer Studies", grade: "A1", examNumber: "51928371", examType: "NECO" }
        ],
        status: "SUBMITTED",
        screeningNotes: "Pending credential verification by Admissions committee.",
        submittedAt: "2025-03-08T09:15:00Z"
      }
    ];
    const feeSchedules = [
      { id: "fee-nd1-tuit", programmeId: "prog-nd-agric", level: "ND I", session: "2025/2026", title: "ND Agricultural Technology Tuition Fee", category: "Tuition", amount: 45e3 },
      { id: "fee-nd1-cs-tuit", programmeId: "prog-nd-cs", level: "ND I", session: "2025/2026", title: "ND Computer Science Tuition Fee", category: "Tuition", amount: 48e3 },
      { id: "fee-nd1-acc", level: "ND I", session: "2025/2026", title: "Admission Acceptance Fee", category: "Acceptance", amount: 15e3 },
      { id: "fee-nd1-lab", level: "ND I", session: "2025/2026", title: "Practical Farm & Laboratory Levy", category: "Laboratory", amount: 12500 },
      { id: "fee-nd1-ict", level: "ND I", session: "2025/2026", title: "ICT & Portal Service Fee", category: "Registration", amount: 7500 }
    ];
    const invoices = [
      {
        id: "inv-001",
        invoiceNumber: "INV/2025/08191",
        studentId: "std-1",
        session: "2025/2026",
        title: "ND I 2025/2026 Consolidated College Fees",
        amount: 65e3,
        amountPaid: 65e3,
        status: "PAID",
        dueDate: "2025-11-30",
        createdAt: "2025-10-01T08:00:00Z"
      },
      {
        id: "inv-002",
        invoiceNumber: "INV/2025/08192",
        studentId: "std-2",
        session: "2025/2026",
        title: "ND I 2025/2026 Consolidated College Fees",
        amount: 65e3,
        amountPaid: 35e3,
        status: "PARTIAL",
        dueDate: "2025-11-30",
        createdAt: "2025-10-01T08:00:00Z"
      }
    ];
    const payments = [
      {
        id: "pay-001",
        reference: "EDOCASTI-TX-882190",
        invoiceId: "inv-001",
        studentId: "std-1",
        amount: 65e3,
        channel: "Remita",
        status: "VERIFIED",
        providerReference: "RRR-3991-8821-002",
        paidAt: "2025-10-05T11:45:00Z",
        verifiedBy: "Mr. Festus Ojo (Bursar)"
      },
      {
        id: "pay-002",
        reference: "EDOCASTI-TX-882191",
        invoiceId: "inv-002",
        studentId: "std-2",
        amount: 35e3,
        channel: "Interswitch",
        status: "VERIFIED",
        providerReference: "ISW-9921-7712",
        paidAt: "2025-10-10T14:30:00Z",
        verifiedBy: "Mr. Festus Ojo (Bursar)"
      }
    ];
    const registrations = [
      {
        id: "reg-001",
        studentId: "std-1",
        session: "2025/2026",
        semester: "First Semester",
        level: "ND I",
        courseIds: ["crs-agt111", "crs-agt112", "crs-agt113", "crs-gns101"],
        totalCredits: 10,
        status: "APPROVED_BY_HOD",
        approvedAt: "2025-10-15T10:00:00Z",
        approvedBy: "Dr. Monday Osa-Egharevba (HOD)",
        createdAt: "2025-10-12T09:00:00Z"
      }
    ];
    const results = [
      {
        id: "res-001",
        courseId: "crs-agt111",
        studentId: "std-1",
        matricNumber: "EDOCASTI/ND/2024/0101",
        studentName: "Blessing Osasogie Omorodion",
        session: "2025/2026",
        semester: "First Semester",
        caScore: 34,
        examScore: 48,
        totalScore: 82,
        grade: "A",
        gradePoint: 5,
        status: "PUBLISHED",
        submittedBy: "Dr. Osaze Obanor",
        verifiedBy: "Dr. Monday Osa-Egharevba",
        approvedBy: "Senate / Academic Board",
        publishedAt: "2026-02-10T12:00:00Z"
      },
      {
        id: "res-002",
        courseId: "crs-agt112",
        studentId: "std-1",
        matricNumber: "EDOCASTI/ND/2024/0101",
        studentName: "Blessing Osasogie Omorodion",
        session: "2025/2026",
        semester: "First Semester",
        caScore: 28,
        examScore: 41,
        totalScore: 69,
        grade: "B",
        gradePoint: 4,
        status: "PUBLISHED",
        submittedBy: "Dr. Osaze Obanor",
        verifiedBy: "Dr. Monday Osa-Egharevba",
        approvedBy: "Senate / Academic Board",
        publishedAt: "2026-02-10T12:00:00Z"
      },
      {
        id: "res-003",
        courseId: "crs-com111",
        studentId: "std-2",
        matricNumber: "EDOCASTI/ND/2024/0202",
        studentName: "Emanuel Kelvin Igbinoba",
        session: "2025/2026",
        semester: "First Semester",
        caScore: 36,
        examScore: 50,
        totalScore: 86,
        grade: "A",
        gradePoint: 5,
        status: "PUBLISHED",
        submittedBy: "Engr. Joy Akhere",
        verifiedBy: "Head of Department",
        approvedBy: "Senate / Academic Board",
        publishedAt: "2026-02-10T12:00:00Z"
      }
    ];
    const attendance = [
      {
        id: "att-001",
        courseId: "crs-agt111",
        lecturerId: "usr-lecturer-agric",
        date: "2025-10-18",
        type: "Field Practical",
        topic: "Soil Profiling and Soil Horizon Identification at College Research Farm",
        records: [
          {
            studentId: "std-1",
            matricNumber: "EDOCASTI/ND/2024/0101",
            studentName: "Blessing Osasogie Omorodion",
            isPresent: true
          }
        ]
      },
      {
        id: "att-002",
        courseId: "crs-com112",
        lecturerId: "usr-lecturer-cs",
        date: "2025-10-20",
        type: "Laboratory",
        topic: "Data Types, Control Structures, and Functional Programming in Python",
        records: [
          {
            studentId: "std-2",
            matricNumber: "EDOCASTI/ND/2024/0202",
            studentName: "Emanuel Kelvin Igbinoba",
            isPresent: true
          }
        ]
      }
    ];
    const supportTickets = [
      {
        id: "tkt-001",
        ticketNumber: "TKT-2025-0041",
        userId: "usr-student-1",
        userName: "Blessing Osasogie Omorodion",
        userEmail: "student.agric@edocasti.edu.ng",
        subject: "Course Registration Slip print request after addition of elective",
        category: "Course Registration",
        priority: "MEDIUM",
        status: "RESOLVED",
        messages: [
          {
            sender: "Blessing Osasogie Omorodion",
            role: "STUDENT",
            message: "Good day Registry, my HOD approved my course registration but I need to ensure GNS 101 reflects correctly on my printed slip.",
            timestamp: "2025-10-16T11:00:00Z"
          },
          {
            sender: "Registry Helpdesk",
            role: "REGISTRAR",
            message: "Hello Blessing, your course registration record has been updated and synchronized. You can now download the official slip directly from your portal dashboard.",
            timestamp: "2025-10-16T14:30:00Z"
          }
        ],
        createdAt: "2025-10-16T11:00:00Z"
      }
    ];
    const auditLogs = [
      {
        id: "AUD-001",
        timestamp: "2025-01-10T08:00:00Z",
        userId: "usr-superadmin",
        userEmail: "superadmin@edocasti.edu.ng",
        action: "SYSTEM_INITIALIZATION",
        resource: "INSTITUTION_PROFILE",
        details: { message: "Initialized EDOCASTI Portal system database and security core." }
      },
      {
        id: "AUD-002",
        timestamp: "2025-03-12T10:00:00Z",
        userId: "usr-admissions",
        userEmail: "admissions@edocasti.edu.ng",
        action: "ADMISSION_OFFER_ISSUED",
        resource: "APPLICATION_001",
        details: { applicantName: "Jerry Idahosa", programme: "ND-AGT", decision: "OFFERED" }
      },
      {
        id: "AUD-003",
        timestamp: "2025-10-05T11:45:00Z",
        userId: "usr-bursar",
        userEmail: "bursar@edocasti.edu.ng",
        action: "PAYMENT_VERIFIED",
        resource: "INV/2025/08191",
        details: { amount: 65e3, reference: "EDOCASTI-TX-882190", channel: "Remita" }
      }
    ];
    const newsArticles = [
      {
        id: "news-001",
        title: "Edo State Government Commissions Modernized Greenhouse & Tractor Mechanization Hub at Iguoriakhi",
        slug: "edo-govt-commissions-modern-greenhouse-hub",
        summary: "His Excellency commissions expanded 1,500-acre smart irrigation demonstration perimeter, automated climate greenhouses, and heavy farm equipment workshops.",
        content: "In fulfillment of the agricultural transformation blueprint for Edo State, the executive governor has officially commissioned the expanded Iguoriakhi Campus mechanization complex. The modern infrastructure provides students of Agricultural Technology, Bio-Environmental Engineering, and Agronomy with hands-on exposure to mechanized seeders, automated harvesters, and solar-powered drip irrigation grids.",
        category: "Research & Farm",
        isFeaturedInSlider: true,
        status: "PUBLISHED",
        author: "Information & Protocol Directorate",
        publishedAt: "2025-10-10T09:00:00Z",
        views: 1240
      },
      {
        id: "news-002",
        title: "Academic Board Announces 2025/2026 Online Screening & Admission Criteria",
        slug: "academic-board-releases-admissions-guidelines",
        summary: "Prospective National Diploma (ND) and Higher National Diploma (HND) candidates can now apply and track real-time O-Level vetting online.",
        content: "The College Admissions Committee wishes to inform the general public and prospective applicants that online registration for the 2025/2026 academic session has formally commenced. All candidates with minimum requirements in WAEC/NECO/NABTEB are invited to upload their biodata and examination credentials directly through the integrated portal.",
        category: "Admissions",
        isFeaturedInSlider: true,
        status: "PUBLISHED",
        author: "Office of the College Registrar",
        publishedAt: "2025-10-08T11:30:00Z",
        views: 3820
      },
      {
        id: "news-003",
        title: "EDOCASTI Computer Science & Agro-Informatics Faculty Deploys AI Crop Disease Diagnostics Model",
        slug: "cs-department-deploys-ai-crop-diagnostics",
        summary: "Innovative collaboration between Department of Computer Science and Department of Agricultural Technology yields real-time cassava and maize blight detection tool.",
        content: "Staff and student researchers from the Department of Computer Science & Software Systems, in active collaboration with the Department of Agricultural Technology, have launched a pilot mobile-ready machine learning model capable of detecting early fungal blight and pest infestation from smartphone farm photos.",
        category: "Research & Farm",
        isFeaturedInSlider: false,
        status: "PUBLISHED",
        author: "ICT & Applied Innovation Centre",
        publishedAt: "2025-09-28T14:15:00Z",
        views: 890
      },
      {
        id: "news-004",
        title: "Bursary Notice: Seamless Remita Electronic Payment Reconciliation for Consolidated Fees",
        slug: "bursary-electronic-fee-reconciliation-guidelines",
        summary: "Students are advised to generate authenticated invoices via the portal and verify payments instantly without physical bank queuing.",
        content: "The Bursary Directorate has streamlined all student fees collections. Payment references (RRR) are dynamically generated per enrolled semester, allowing instant verification and automated production of printable electronic bursary receipts recognized for examination hall clearance.",
        category: "Notice",
        isFeaturedInSlider: false,
        status: "PUBLISHED",
        author: "Directorate of Bursary & Accounts",
        publishedAt: "2025-09-20T08:00:00Z",
        views: 1750
      }
    ];
    const sliderSlides = [
      {
        id: "slide-01",
        title: "Excellence in Agricultural Mechanization & Food Security",
        subtitle: "Empowering Nigeria\u2019s next generation of agronomists, bio-environmental engineers, and agro-technologists with world-class practical skills at Iguoriakhi Main Campus.",
        badge: "2025/2026 Admissions Open",
        bgGradient: "from-emerald-950 via-emerald-900 to-slate-950",
        accentColor: "amber-400",
        ctaText: "Apply for Admission Online",
        ctaTab: "admissions",
        ctaSubSection: "form",
        iconName: "Sparkles",
        order: 1,
        isActive: true
      },
      {
        id: "slide-02",
        title: "1,500-Acre Demonstration Farms & Modernized Greenhouses",
        subtitle: "From automated drip-line irrigation to high-yield cassava multiplication and commercial poultry breeding, experience cutting-edge hands-on technical education.",
        badge: "Research & Field Practicum",
        bgGradient: "from-green-950 via-emerald-900 to-amber-950",
        accentColor: "amber-300",
        ctaText: "Explore Academic Programmes",
        ctaTab: "public",
        ctaSubSection: "programmes",
        iconName: "Tractor",
        order: 2,
        isActive: true
      },
      {
        id: "slide-03",
        title: "Fully Integrated Student Lifecycle & Digital Services",
        subtitle: "Register semester course units, download HOD-cleared slips, check Senate-approved grades, settle fees via Remita, and access official transcripts 24/7.",
        badge: "100% Digital Campus",
        bgGradient: "from-slate-950 via-emerald-950 to-slate-900",
        accentColor: "emerald-400",
        ctaText: "Enter Student Portal",
        ctaTab: "student",
        ctaSubSection: "courses",
        iconName: "GraduationCap",
        order: 3,
        isActive: true
      }
    ];
    const pageContent = {
      portalBannerText: "Edo State College of Agriculture, Science and Technology, Iguoriakhi",
      portalBadgeText: "Official Portal",
      newsSectionKicker: "Official Press Releases & College News",
      newsSectionHeading: "Latest from the Campus & Research Stations",
      rectorName: "Prof. Patrick O. Aghimien",
      rectorTitle: "Rector & Provost",
      rectorInstitution: "Edo State College of Agriculture, Science and Technology, Iguoriakhi",
      rectorKicker: "Leadership & Institutional Mission",
      rectorHeadline: "Fostering Practical Innovation in Agronomy, Food Security & Technology",
      rectorParagraph1: "At EDOCASTI, we are committed to producing graduates equipped with real-world technical competence. Our curricula blend rigorous classroom theory with mandatory field operations on our modernized 1,500-acre research farms, advanced science laboratories, and high-performance computing centers.",
      rectorParagraph2: "Through this portal, all institutional operations\u2014from transparent online admissions, fee settlements, continuous assessment entries, and transcript issuance\u2014are fully integrated, transparent, and auditable.",
      rectorCtaText: "Apply for 2025/2026 Session",
      rectorAvatarEmoji: "\u{1F468}\u200D\u{1F3EB}",
      programmesSectionKicker: "Academic Offerings",
      programmesSectionHeading: "Departments & Academic Programmes",
      programmesSectionSubheading: "Explore our departments and accredited National Diploma (ND) and Higher National Diploma (HND) programmes.",
      calendarSectionKicker: "Official Schedule",
      calendarSectionHeading: "2025/2026 Academic Calendar Highlights",
      calendarItems: [
        {
          id: "cal-1",
          title: "Admission & Screening",
          description: "Online screening portal open for all UTME and direct ND/HND applicants across Edo State.",
          statusLabel: "Ongoing"
        },
        {
          id: "cal-2",
          title: "Course Registration & Lectures",
          description: "Course enrollment, timetable release, and mandatory farm workshop inductions for ND I and ND II.",
          statusLabel: "Registration Open"
        },
        {
          id: "cal-3",
          title: "Continuous Assessment & Exams",
          description: "Continuous assessment tests (40%), followed by semester written and laboratory practical examinations (60%).",
          statusLabel: "Scheduled"
        }
      ],
      faqSectionKicker: "Help & Guidance",
      faqSectionHeading: "Frequently Asked Questions",
      faqs: [
        {
          id: "faq-1",
          q: "What are the basic admission requirements for National Diploma (ND) programmes?",
          a: "Candidates must possess at least five (5) credit passes in SSCE/WAEC/NECO/NABTEB at not more than two sittings, including English Language, Mathematics, and three science subjects relevant to the chosen course (such as Agricultural Science/Biology, Chemistry, Physics)."
        },
        {
          id: "faq-2",
          q: "Is the admission form screening done entirely online?",
          a: "Yes. Eligible candidates complete the online biodata, enter their verified O-Level grades, upload documents, and track their screening status directly through this portal."
        },
        {
          id: "faq-3",
          q: "Where is the main campus of EDOCASTI located?",
          a: "The college main campus is located along Benin-Lagos Expressway at Iguoriakhi, Ovia South-West LGA, Edo State, Nigeria, equipped with research farms and demonstration facilities."
        },
        {
          id: "faq-4",
          q: "How do admitted students receive their admission letters and matriculate?",
          a: "Once an applicant receives a provisional offer on the portal, they accept the offer online, settle the institutional acceptance fee, receive their matriculation number, and print their official admission letter."
        }
      ],
      howToApplyTitle: "How to Apply for 2026/2027 Admissions",
      howToApplySteps: [
        "Select your Certification Level (Basic Certificate, ND, or HND) and choose your First & Second Choice programmes.",
        "Fill in your Personal Details, Next of Kin, and Conditional Academic Qualifications (4 O-Level Credits rule; Awaiting Result allowed).",
        "Upload all compulsory supporting documents and pay the non-refundable application fee into Zenith Bank (1229030737).",
        "Preview all entries, sign the declaration, submit to receive your Application Number (ECANR/2026/...), and track your admission status."
      ],
      requirementsSummaryText: "Minimum of Four (4) Credits in relevant subject areas. SSCE, WAEC, NECO and GCE are acceptable. Awaiting Result candidates can apply! ND requires a minimum JAMB score of 100. HND requires ND/NCE plus 1 Year Industrial Training (IT).",
      applicationSuccessMessage: "Your application has been successfully submitted to Edo State College of Agriculture, Science and Technology, Iguoriakhi. Please print your Application Slip and monitor your portal for admission screening updates.",
      contactPageTitle: "Admissions & Campus Registry Helpdesk",
      contactOfficeHours: "Monday \u2013 Friday, 8:00 AM \u2013 4:00 PM WAT",
      footerBrandTitle: "EDOCASTI PORTAL",
      footerBrandSubtitle: "Edo State College of Agriculture, Science & Technology, Iguoriakhi",
      footerDescription: "Official integrated educational management information system for Iguoriakhi Main Campus, Edo State, Nigeria. Accredited by NBTE.",
      footerLocationHeading: "Main Campus Location",
      footerLocationAddress: "Iguoriakhi Main Campus, Benin-Lagos Expressway, Ovia South-West LGA, Edo State, Nigeria.",
      footerContactHeading: "Helpdesk & Admissions",
      sectionOrder: ["hero", "news", "rector", "programmes", "calendar", "faqs", "footer"],
      hiddenSections: [],
      customSections: []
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
        _v2AcademicMigrationApplied: true
      })
    );
  }
};
var db = new DatabaseEngine();

// server/routes/api.ts
import crypto5 from "node:crypto";
import fs2 from "node:fs";
import path2 from "node:path";
import jwt2 from "jsonwebtoken";
import { Router } from "express";

// server/auth.ts
import crypto2 from "node:crypto";
import jwt from "jsonwebtoken";
function getJwtSecret() {
  const secret = process.env.JWT_SECRET || "";
  if (secret && secret.length >= 32) {
    return secret;
  }
  console.log("[EDOCASTI] JWT_SECRET not set \u2014 using ephemeral process secret.");
  return crypto2.randomBytes(32).toString("hex");
}
var JWT_SECRET = getJwtSecret();
var PERMISSION_DENIED_MESSAGE = "You do not have permission";
var INSTITUTION_WIDE_ROLES = /* @__PURE__ */ new Set([
  "SUPER_ADMIN",
  "INSTITUTION_ADMIN",
  "REGISTRAR",
  "RECTOR"
]);
function getDepartmentSchoolId(state, departmentId) {
  if (!departmentId) return null;
  const dept = (state.departments || []).find((d) => d.id === departmentId);
  return dept?.schoolId || null;
}
function getStudentSchoolId(state, student) {
  if (student?.schoolId) return student.schoolId;
  if (student?.departmentId) {
    const fromDept = getDepartmentSchoolId(state, student.departmentId);
    if (fromDept) return fromDept;
  }
  if (student?.programmeId) {
    const prog = (state.programmes || []).find((p) => p.id === student.programmeId);
    if (prog?.schoolId) return prog.schoolId;
    if (prog?.departmentId) return getDepartmentSchoolId(state, prog.departmentId);
  }
  return null;
}
function canDeanAccessSchoolRecord(state, actor, schoolId, departmentId) {
  if (!actor || actor.role !== "DEAN") return false;
  if (!actor.schoolId) return false;
  const resolvedSchoolId = schoolId || getDepartmentSchoolId(state, departmentId);
  return Boolean(resolvedSchoolId && resolvedSchoolId === actor.schoolId);
}
function hasRequiredAcademicRole(actor, allowedRoles) {
  if (!actor) return false;
  const role = actor.role;
  return role === "SUPER_ADMIN" || role === "RECTOR" || allowedRoles.includes(role);
}
function canReadStudentAcademicRecord(actor, student) {
  if (!actor) return false;
  const role = actor.role;
  if (INSTITUTION_WIDE_ROLES.has(role)) return true;
  if (role === "DEAN") {
    const state = db.getState();
    const stuSchool = getStudentSchoolId(state, student);
    return Boolean(actor.schoolId && stuSchool && actor.schoolId === stuSchool);
  }
  if (role === "HOD" || role === "EXAM_OFFICER") {
    return Boolean(actor.departmentId && actor.departmentId === student.departmentId);
  }
  if (role === "STUDENT") {
    return actor.id === student.userId;
  }
  return false;
}
function canSubmitOwnStudentException(actor, student) {
  if (!actor) return false;
  if (actor.role === "STUDENT") {
    return actor.id === student.userId;
  }
  return INSTITUTION_WIDE_ROLES.has(actor.role);
}
function canApproveExtensionYearThreeManagementPass(actor) {
  return Boolean(actor && (actor.role === "RECTOR" || actor.role === "SUPER_ADMIN"));
}
function canHodApproveResult(actor, course, result) {
  if (!actor || !result || result.status !== "SUBMITTED") return false;
  if (["SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR"].includes(actor.role)) return true;
  return Boolean(
    actor.role === "HOD" && actor.departmentId && course && course.departmentId === actor.departmentId
  );
}
function canExamOfficerModerateResult(actor, _course, result) {
  if (!actor || !result || result.status !== "HOD_APPROVED") return false;
  return ["SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "EXAM_OFFICER"].includes(actor.role);
}
function isHodApprovedForPublication(result) {
  return Boolean(result && result.status === "HOD_APPROVED");
}
function canManageStagingDemoData(role) {
  return role === "SUPER_ADMIN";
}
function generateToken(user, impersonatedBy) {
  const payload = {
    sub: user.id,
    email: user.email,
    role: user.role,
    fullName: user.fullName
  };
  if (impersonatedBy) {
    payload.impersonatedBy = impersonatedBy;
  }
  return jwt.sign(payload, JWT_SECRET, { algorithm: "HS256", expiresIn: "8h" });
}
function authenticateToken(req, res, next) {
  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  if (!token) {
    return res.status(401).json({ success: false, message: "Authentication required. No token provided." });
  }
  try {
    const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ["HS256"] });
    const userId = decoded.sub;
    const user = (db.getState().users || []).find((u) => u.id === userId);
    if (!user) {
      return res.status(401).json({ success: false, message: "User record not found." });
    }
    if (user.isActive === false) {
      return res.status(403).json({ success: false, message: "User account is deactivated. Contact administrator." });
    }
    if (user.isLocked) {
      return res.status(403).json({ success: false, message: "User account is locked due to security policy." });
    }
    req.user = user;
    req.impersonatedBy = typeof decoded.impersonatedBy === "string" ? decoded.impersonatedBy : void 0;
    return next();
  } catch {
    return res.status(401).json({ success: false, message: "Invalid or expired token." });
  }
}
function requireRoles(...allowedRoles) {
  return (req, res, next) => {
    const user = req.user;
    if (!user) {
      return res.status(401).json({ success: false, message: "Authentication required." });
    }
    if (!hasRequiredAcademicRole(user, allowedRoles)) {
      return res.status(403).json({
        success: false,
        message: PERMISSION_DENIED_MESSAGE
      });
    }
    return next();
  };
}

// server/services/acceptanceFee.ts
var DEFAULT_ACCEPTANCE_FEE = 15e3;
var ALLOWED_CHANNELS = /* @__PURE__ */ new Set(["Remita", "Bank Transfer", "Interswitch", "Card"]);
function resolveAcceptanceFeeAmount(state, student) {
  const cmsAcceptanceFee = Number(state.settings?.acceptanceFee || 0);
  const fallbackFee = Number.isFinite(cmsAcceptanceFee) && cmsAcceptanceFee > 0 ? cmsAcceptanceFee : DEFAULT_ACCEPTANCE_FEE;
  const schedules = (state.feeSchedules || []).filter(
    (fee) => String(fee.category || "").trim().toLowerCase() === "acceptance" && typeof fee.amount === "number" && fee.amount > 0
  );
  if (schedules.length === 0) return fallbackFee;
  if (student) {
    const currentSession = state.settings?.currentSession;
    for (const fee of schedules) {
      if (fee.programmeId === student.programmeId && (!fee.level || fee.level === "All" || fee.level === student.level) && (!fee.session || fee.session === student.sessionAdmitted || fee.session === currentSession)) {
        return Number(fee.amount);
      }
    }
    for (const fee of schedules) {
      if (fee.programmeId === student.programmeId) {
        return Number(fee.amount);
      }
    }
    for (const fee of schedules) {
      if (!fee.programmeId && (!fee.level || fee.level === "All" || fee.level === student.level)) {
        return Number(fee.amount);
      }
    }
  }
  return fallbackFee || Number(schedules[0]?.amount || DEFAULT_ACCEPTANCE_FEE);
}
function hasStudentPaidAcceptanceFee(state, student) {
  if (!student) return false;
  if (student.acceptanceFeePaid === true) return true;
  const studentId = student.id;
  for (const inv of state.invoices || []) {
    if (inv.studentId === studentId && inv.status === "PAID" && (String(inv.id || "").startsWith("inv-acc-") || String(inv.title || "").toLowerCase().includes("acceptance"))) {
      return true;
    }
  }
  for (const ob of state.studentFeeObligations || []) {
    if (ob.studentId === studentId && Number(ob.balance || 0) <= 0 && ob.status === "PAID" && String(ob.feeNameSnapshot || "").toLowerCase().includes("acceptance")) {
      return true;
    }
  }
  return false;
}
function settleStudentAcceptanceFeeMock(state, student, requestedChannel) {
  const existingAmount = student.acceptanceFeeAmount;
  const amount = existingAmount && Number(existingAmount) > 0 ? Number(existingAmount) : resolveAcceptanceFeeAmount(state, student);
  const studentId = student.id;
  if (!Array.isArray(state.invoices)) state.invoices = [];
  if (!Array.isArray(state.payments)) state.payments = [];
  const invoices = state.invoices;
  const payments = state.payments;
  const existingPaidInv = invoices.find(
    (inv) => inv.studentId === studentId && inv.status === "PAID" && (String(inv.id || "").startsWith("inv-acc-") || String(inv.title || "").toLowerCase().includes("acceptance"))
  );
  const nowMs = Date.now();
  const nowIso = utcNowIso();
  const currentSession = state.settings?.currentSession || student.sessionAdmitted || "2025/2026";
  if (hasStudentPaidAcceptanceFee(state, student)) {
    const existingTx = payments.find(
      (p) => p.studentId === studentId && (existingPaidInv && p.invoiceId === existingPaidInv.id || student.acceptancePaymentRef && p.reference === student.acceptancePaymentRef)
    );
    student.acceptanceFeePaid = true;
    student.acceptanceFeeAmount = amount;
    const invObj = existingPaidInv || {
      id: `inv-acc-settled-${studentId}`,
      invoiceNumber: `INV/${String(currentSession).slice(0, 4)}/ACC-${String(studentId).slice(-4)}`,
      studentId,
      session: currentSession,
      title: "Admission Acceptance Fee",
      amount,
      amountPaid: amount,
      status: "PAID",
      dueDate: nowIso.split("T")[0],
      createdAt: student.acceptancePaidAt || nowIso
    };
    const txObj = existingTx || {
      id: `pay-acc-${nowMs}`,
      reference: student.acceptancePaymentRef || `EDOCASTI-ACC-${String(nowMs).slice(-6)}`,
      invoiceId: invObj.id,
      studentId,
      amount,
      channel: "Remita",
      status: "VERIFIED",
      providerReference: `RRR-ACC-${String(nowMs).slice(-6)}`,
      paidAt: student.acceptancePaidAt || nowIso,
      verifiedBy: "Mock Payment Gateway Reconciler"
    };
    return { student, invoice: invObj, transaction: txObj, alreadyPaid: true };
  }
  const channel = requestedChannel && ALLOWED_CHANNELS.has(requestedChannel) ? requestedChannel : "Remita";
  let invoice = invoices.find(
    (inv) => inv.studentId === studentId && inv.status !== "PAID" && (String(inv.id || "").startsWith("inv-acc-") || String(inv.title || "").toLowerCase().includes("acceptance"))
  );
  if (!invoice) {
    invoice = {
      id: `inv-acc-${nowMs}`,
      invoiceNumber: `INV/${String(currentSession).slice(0, 4)}/${Math.floor(1e4 + Math.random() * 9e4)}`,
      studentId,
      session: currentSession,
      title: "Admission Acceptance Fee (Clearance)",
      amount,
      amountPaid: amount,
      status: "PAID",
      dueDate: nowIso.split("T")[0],
      createdAt: nowIso
    };
    invoices.unshift(invoice);
  } else {
    invoice.amountPaid = invoice.amount;
    invoice.status = "PAID";
  }
  const ref = `EDOCASTI-ACC-${String(nowMs).slice(-6)}${Math.floor(100 + Math.random() * 900)}`;
  const transaction = {
    id: `pay-acc-${nowMs}`,
    reference: ref,
    invoiceId: invoice.id,
    studentId,
    amount: invoice.amount,
    channel,
    status: "VERIFIED",
    providerReference: `MOCK-RRR-${Math.floor(1e3 + Math.random() * 9e3)}-${String(nowMs).slice(-4)}`,
    paidAt: nowIso,
    verifiedBy: "Mock Acceptance Gateway Reconciler"
  };
  payments.unshift(transaction);
  student.acceptanceFeePaid = true;
  student.acceptancePaidAt = nowIso;
  student.acceptancePaymentRef = ref;
  student.acceptanceFeeAmount = invoice.amount;
  return { student, invoice, transaction, alreadyPaid: false };
}

// server/services/fees.ts
import crypto3 from "node:crypto";
function reqText(value, field, maxLen = 150) {
  if (typeof value !== "string") {
    throw new Error(`${field} must be text.`);
  }
  const res = value.trim();
  if (!res) {
    throw new Error(`${field} is required.`);
  }
  if (res.length > maxLen) {
    throw new Error(`${field} cannot exceed ${maxLen} characters.`);
  }
  return res;
}
function validateAmount(value, field = "Fee amount") {
  if (typeof value === "boolean" || typeof value !== "number") {
    throw new Error(`${field} must be a positive number.`);
  }
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${field} must be a positive number.`);
  }
  const rounded = Math.round(value * 100) / 100;
  if (Math.abs(value - rounded) > 1e-7) {
    throw new Error(`${field} cannot have more than two decimal places.`);
  }
  return rounded;
}
function money(value) {
  const val = Number(value);
  if (!Number.isFinite(val)) {
    throw new Error("Invalid monetary value returned by the database.");
  }
  return Math.round(val * 100) / 100;
}
function isoOrNull(val) {
  if (val === null || val === void 0) return null;
  if (val instanceof Date) {
    return val.toISOString().replace(/\.\d{3}Z$/, "Z");
  }
  return String(val);
}
async function writeFeeAuditLog(client, actorUserId, action, resourceType, resourceId = null, details = null, ipAddress = null) {
  const actor = (actorUserId || "").trim();
  const act = (action || "").trim();
  const resType = (resourceType || "").trim();
  if (!actor || !act || !resType) {
    throw new Error("Fee audit requires an actor user ID, action and resource type.");
  }
  if (act.length > 100 || resType.length > 100) {
    throw new Error("Fee audit action or resource type is too long.");
  }
  const resId = (resourceId || "").trim() || null;
  const ipAddr = (ipAddress || "").trim() || null;
  const det = details !== null && details !== void 0 ? details : {};
  if (typeof det !== "object" || Array.isArray(det)) {
    throw new Error("Fee audit details must be a JSON object.");
  }
  await client.query(
    `
    INSERT INTO fee_audit_logs (
      id, actor_user_id, action, resource_type, resource_id, details, ip_address
    )
    VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
    `,
    [crypto3.randomUUID(), actor, act, resType, resId, JSON.stringify(det), ipAddr]
  );
}
var DOCUMENT_FEE_CODES = {
  TRANSCRIPT: "TRANSCRIPT_PROCESSING_FEE",
  FINAL_CERTIFICATE: "FINAL_GRADUATION_CERTIFICATE_FEE"
};
var ALLOWED_DESIGNATED_FEE_CODES = /* @__PURE__ */ new Set([
  DOCUMENT_FEE_CODES.TRANSCRIPT,
  DOCUMENT_FEE_CODES.FINAL_CERTIFICATE
]);
var DocumentFeeCatalogError = class extends Error {
  constructor(code, statusCode, feeCode, message) {
    super(message);
    this.name = "DocumentFeeCatalogError";
    this.code = code;
    this.statusCode = statusCode;
    this.feeCode = feeCode;
  }
};
function normalizeOptionalFeeCode(value) {
  if (value === void 0 || value === null) return null;
  if (typeof value !== "string") {
    throw new Error("Fee code must be text.");
  }
  const clean = value.trim().toUpperCase();
  if (!clean) return null;
  if (!ALLOWED_DESIGNATED_FEE_CODES.has(clean)) {
    throw new Error(
      `Invalid fee code "${clean}". Allowed designated codes are ${DOCUMENT_FEE_CODES.TRANSCRIPT} and ${DOCUMENT_FEE_CODES.FINAL_CERTIFICATE}.`
    );
  }
  return clean;
}
function normalizeRequiredFeeCode(value) {
  const code = normalizeOptionalFeeCode(value);
  if (!code) {
    throw new Error(
      `A valid designated fee code is required (${DOCUMENT_FEE_CODES.TRANSCRIPT} or ${DOCUMENT_FEE_CODES.FINAL_CERTIFICATE}).`
    );
  }
  return code;
}
function mapCatalogRow(row) {
  return {
    id: row.id,
    name: row.name,
    amount: Number(row.amount),
    feeType: row.fee_type,
    category: row.category,
    isActive: Boolean(row.is_active),
    description: row.description,
    feeCode: row.fee_code ?? null,
    createdAt: isoOrNull(row.created_at),
    updatedAt: isoOrNull(row.updated_at)
  };
}
async function listFeeCatalogItems(includeInactive = false) {
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    const res = await client.query(
      `
      SELECT id, name, amount, fee_type, category, is_active,
             description, fee_code, created_at, updated_at
        FROM fee_catalog
       WHERE ($1::boolean OR is_active = TRUE)
       ORDER BY created_at DESC, name ASC
      `,
      [includeInactive]
    );
    return res.rows.map(mapCatalogRow);
  } finally {
    client.release();
  }
}
async function createFeeCatalogItem(params) {
  const actor = reqText(params.actorUserId, "Actor user ID", 256);
  const cleanName = reqText(params.name, "Fee name");
  const cleanAmount = validateAmount(params.amount);
  if (params.feeType !== "ONE_TIME" && params.feeType !== "PER_SESSION") {
    throw new Error("Invalid fee type.");
  }
  if (params.category !== "COMPULSORY" && params.category !== "OPTIONAL") {
    throw new Error("Invalid fee category.");
  }
  const cleanFeeCode = normalizeOptionalFeeCode(params.feeCode);
  let cleanDesc = "";
  if (params.description !== void 0 && params.description !== null) {
    if (typeof params.description !== "string" || params.description.length > 5e3) {
      throw new Error("Description cannot exceed 5000 characters.");
    }
    cleanDesc = params.description.trim();
  }
  const itemId = crypto3.randomUUID();
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    await client.query("BEGIN");
    if (cleanFeeCode) {
      const dupCheck = await client.query(
        "SELECT id, name FROM fee_catalog WHERE fee_code = $1 FOR SHARE",
        [cleanFeeCode]
      );
      if (dupCheck.rows.length > 0) {
        const err = new Error(
          `Another fee catalog item ("${dupCheck.rows[0].name}") is already designated as ${cleanFeeCode}.`
        );
        err.statusCode = 409;
        throw err;
      }
    }
    const res = await client.query(
      `
      INSERT INTO fee_catalog (
        id, name, amount, fee_type, category, is_active,
        description, fee_code, created_at, updated_at
      )
      VALUES ($1, $2, $3, $4, $5, TRUE, $6, $7, NOW(), NOW())
      RETURNING id, name, amount, fee_type, category, is_active,
                description, fee_code, created_at, updated_at
      `,
      [itemId, cleanName, cleanAmount, params.feeType, params.category, cleanDesc, cleanFeeCode]
    );
    const item = mapCatalogRow(res.rows[0]);
    await writeFeeAuditLog(
      client,
      actor,
      "FEE_CATALOG_CREATED",
      "FEE_CATALOG_ITEM",
      itemId,
      {
        name: cleanName,
        amount: cleanAmount,
        feeType: params.feeType,
        category: params.category,
        feeCode: cleanFeeCode
      },
      params.ipAddress ?? null
    );
    await client.query("COMMIT");
    return item;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
    });
    if (err?.code === "23505") {
      const dupErr = new Error(
        `Another fee catalog item is already designated with code ${cleanFeeCode}.`
      );
      dupErr.statusCode = 409;
      throw dupErr;
    }
    throw err;
  } finally {
    client.release();
  }
}
async function updateFeeCatalogItem(actorUserId, itemId, updates, ipAddress = null) {
  const actor = reqText(actorUserId, "Actor user ID", 256);
  const cid = reqText(itemId, "Fee catalog ID", 256);
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    await client.query("BEGIN");
    const existingRes = await client.query(
      `
      SELECT id, name, amount, fee_type, category, is_active,
             description, fee_code, created_at, updated_at
        FROM fee_catalog
       WHERE id = $1 FOR UPDATE
      `,
      [cid]
    );
    if (existingRes.rows.length === 0) {
      throw new Error("Fee catalog item was not found.");
    }
    const existing = mapCatalogRow(existingRes.rows[0]);
    if ("feeCode" in updates && updates.feeCode !== existing.feeCode) {
      const err = new Error(
        "Designated fee identifiers cannot be changed or reassigned through ordinary fee editing."
      );
      err.statusCode = 400;
      throw err;
    }
    const name = "name" in updates ? reqText(updates.name, "Fee name") : existing.name;
    const amount = "amount" in updates ? validateAmount(updates.amount) : existing.amount;
    const feeType = "feeType" in updates ? updates.feeType : existing.feeType;
    if (feeType !== "ONE_TIME" && feeType !== "PER_SESSION") {
      throw new Error("Invalid fee type.");
    }
    const category = "category" in updates ? updates.category : existing.category;
    if (category !== "COMPULSORY" && category !== "OPTIONAL") {
      throw new Error("Invalid fee category.");
    }
    const isActive = "isActive" in updates ? updates.isActive : existing.isActive;
    if (typeof isActive !== "boolean") {
      throw new Error("Active status must be true or false.");
    }
    let description = existing.description;
    if ("description" in updates) {
      const descVal = updates.description;
      if (descVal === null || descVal === void 0) {
        description = "";
      } else if (typeof descVal !== "string" || descVal.length > 5e3) {
        throw new Error("Description cannot exceed 5000 characters.");
      } else {
        description = descVal.trim();
      }
    }
    const updatedRes = await client.query(
      `
      UPDATE fee_catalog
         SET name = $1, amount = $2, fee_type = $3,
             category = $4, is_active = $5,
             description = $6, updated_at = NOW()
       WHERE id = $7
       RETURNING id, name, amount, fee_type, category, is_active,
                 description, fee_code, created_at, updated_at
      `,
      [name, amount, feeType, category, isActive, description, cid]
    );
    const item = mapCatalogRow(updatedRes.rows[0]);
    const changed = ["name", "amount", "feeType", "category", "isActive", "description"].filter(
      (k) => k in updates
    );
    await writeFeeAuditLog(
      client,
      actor,
      "FEE_CATALOG_UPDATED",
      "FEE_CATALOG_ITEM",
      cid,
      { changedFields: changed, feeCode: existing.feeCode },
      ipAddress
    );
    await client.query("COMMIT");
    return item;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
    });
    throw err;
  } finally {
    client.release();
  }
}
async function designateFeeCatalogItem(actorUserId, itemId, feeCodeInput, ipAddress = null) {
  const actor = reqText(actorUserId, "Actor user ID", 256);
  const cid = reqText(itemId, "Fee catalog ID", 256);
  const targetCode = normalizeRequiredFeeCode(feeCodeInput);
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    await client.query("BEGIN");
    const existingRes = await client.query(
      `
      SELECT id, name, amount, fee_type, category, is_active,
             description, fee_code, created_at, updated_at
        FROM fee_catalog
       WHERE id = $1 FOR UPDATE
      `,
      [cid]
    );
    if (existingRes.rows.length === 0) {
      throw new Error("Fee catalog item was not found.");
    }
    const existing = mapCatalogRow(existingRes.rows[0]);
    if (existing.feeCode) {
      const err = new Error(
        `This fee catalog item already carries permanent designation ${existing.feeCode} and cannot be reassigned.`
      );
      err.statusCode = 409;
      throw err;
    }
    const dupRes = await client.query(
      "SELECT id, name FROM fee_catalog WHERE fee_code = $1 AND id <> $2 FOR SHARE",
      [targetCode, cid]
    );
    if (dupRes.rows.length > 0) {
      const err = new Error(
        `Another fee catalog item ("${dupRes.rows[0].name}") is already designated as ${targetCode}.`
      );
      err.statusCode = 409;
      throw err;
    }
    const updRes = await client.query(
      `
      UPDATE fee_catalog
         SET fee_code = $1, updated_at = NOW()
       WHERE id = $2
       RETURNING id, name, amount, fee_type, category, is_active,
                 description, fee_code, created_at, updated_at
      `,
      [targetCode, cid]
    );
    const item = mapCatalogRow(updRes.rows[0]);
    await writeFeeAuditLog(
      client,
      actor,
      "FEE_CATALOG_DESIGNATED",
      "FEE_CATALOG_ITEM",
      cid,
      { name: item.name, feeCode: targetCode, amount: item.amount },
      ipAddress
    );
    await client.query("COMMIT");
    return item;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
    });
    if (err?.code === "23505") {
      const dupErr = new Error(
        `Another fee catalog item is already designated with code ${targetCode}.`
      );
      dupErr.statusCode = 409;
      throw dupErr;
    }
    throw err;
  } finally {
    client.release();
  }
}
async function resolveDesignatedDocumentFee(docType) {
  const feeCode = DOCUMENT_FEE_CODES[docType];
  const label = docType === "TRANSCRIPT" ? "Transcript processing fee" : "Final graduation certificate issuance fee";
  const client = await getPgClient();
  if (!client) {
    throw new DocumentFeeCatalogError(
      "DOCUMENT_FEE_CATALOG_UNAVAILABLE",
      503,
      feeCode,
      `Cannot resolve ${label} (${feeCode}): PostgreSQL Bursary Fee Catalog is unavailable.`
    );
  }
  try {
    const res = await client.query(
      `
      SELECT id, name, amount, fee_type, category, is_active,
             description, fee_code, created_at, updated_at
        FROM fee_catalog
       WHERE fee_code = $1
      `,
      [feeCode]
    );
    if (res.rows.length === 0) {
      throw new DocumentFeeCatalogError(
        "DOCUMENT_FEE_NOT_DESIGNATED",
        409,
        feeCode,
        `${label} is not configured in the Bursary Fee Catalog. Bursary must create and activate a fee catalog item designated as ${feeCode}.`
      );
    }
    if (res.rows.length > 1) {
      throw new DocumentFeeCatalogError(
        "DOCUMENT_FEE_DUPLICATE_DESIGNATION",
        409,
        feeCode,
        `Multiple Bursary Fee Catalog items are designated as ${feeCode}. Ensure only one item holds ${feeCode}.`
      );
    }
    const row = res.rows[0];
    if (!row.is_active) {
      throw new DocumentFeeCatalogError(
        "DOCUMENT_FEE_INACTIVE",
        409,
        feeCode,
        `${label} (${feeCode}, "${row.name}") is currently inactive in the Bursary Fee Catalog.`
      );
    }
    const numericAmount = Number(row.amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      throw new DocumentFeeCatalogError(
        "DOCUMENT_FEE_INVALID_AMOUNT",
        409,
        feeCode,
        `${label} (${feeCode}) has an invalid monetary amount in the Bursary Fee Catalog.`
      );
    }
    const item = mapCatalogRow(row);
    item.amount = money(numericAmount);
    return item;
  } finally {
    client.release();
  }
}
async function resolveDocumentCatalogFeeSafe(docType) {
  try {
    const item = await resolveDesignatedDocumentFee(docType);
    return {
      ok: true,
      feeCatalogItemId: item.id,
      feeCode: item.feeCode,
      feeName: item.name,
      amount: item.amount
    };
  } catch (err) {
    if (err instanceof DocumentFeeCatalogError) {
      return {
        ok: false,
        errorCode: err.code,
        feeCode: err.feeCode,
        message: err.message,
        statusCode: err.statusCode
      };
    }
    const feeCode = DOCUMENT_FEE_CODES[docType];
    return {
      ok: false,
      errorCode: "DOCUMENT_FEE_CATALOG_UNAVAILABLE",
      feeCode,
      message: `Unable to resolve designated Bursary catalog fee (${feeCode}).`,
      statusCode: 503
    };
  }
}
async function deleteFeeCatalogItem(itemId, actorUserId, ipAddress = null) {
  const cid = reqText(itemId, "Fee catalog ID", 256);
  const actor = reqText(actorUserId, "Actor user ID", 256);
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    await client.query("BEGIN");
    const found = await client.query("SELECT id FROM fee_catalog WHERE id = $1 FOR UPDATE", [cid]);
    if (found.rows.length === 0) {
      throw new Error("Fee catalog item was not found.");
    }
    const usedRes = await client.query(
      `
      SELECT (
        EXISTS (SELECT 1 FROM program_fee_schedule_items WHERE fee_catalog_item_id = $1)
        OR EXISTS (SELECT 1 FROM student_fee_obligations WHERE fee_catalog_item_id = $1)
      ) AS is_used
      `,
      [cid]
    );
    const isUsed = Boolean(usedRes.rows[0]?.is_used);
    if (isUsed) {
      await client.query("UPDATE fee_catalog SET is_active = FALSE, updated_at = NOW() WHERE id = $1", [cid]);
      await writeFeeAuditLog(
        client,
        actor,
        "FEE_CATALOG_DEACTIVATED",
        "FEE_CATALOG_ITEM",
        cid,
        { reason: "Item is referenced by a schedule or student obligation." },
        ipAddress
      );
      await client.query("COMMIT");
      return { id: cid, deleted: false, deactivated: true };
    }
    await client.query("DELETE FROM fee_catalog WHERE id = $1", [cid]);
    await writeFeeAuditLog(
      client,
      actor,
      "FEE_CATALOG_DELETED",
      "FEE_CATALOG_ITEM",
      cid,
      { reason: "Item had no schedule or student obligation references." },
      ipAddress
    );
    await client.query("COMMIT");
    return { id: cid, deleted: true, deactivated: false };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
    });
    throw err;
  } finally {
    client.release();
  }
}
function mapScheduleSummary(row) {
  return {
    id: String(row.id),
    programmeId: String(row.programme_id),
    session: String(row.session),
    level: String(row.level),
    status: String(row.status),
    isActive: Boolean(row.is_active),
    createdAt: isoOrNull(row.created_at),
    publishedAt: isoOrNull(row.published_at),
    createdBy: String(row.created_by),
    itemCount: Number(row.item_count),
    totalAmount: Number(row.total_amount)
  };
}
function mapScheduleItem(row) {
  const baseAmount = Number(row.base_amount_snapshot);
  const override = row.amount_override === null || row.amount_override === void 0 ? null : Number(row.amount_override);
  return {
    id: String(row.id),
    scheduleId: String(row.schedule_id),
    feeCatalogItemId: String(row.fee_catalog_item_id),
    baseAmountSnapshot: baseAmount,
    amountOverride: override,
    effectiveAmount: override !== null ? override : baseAmount,
    feeNameSnapshot: String(row.fee_name_snapshot),
    feeCategorySnapshot: row.fee_category_snapshot,
    feeTypeSnapshot: row.fee_type_snapshot,
    allocationPriority: Number(row.allocation_priority)
  };
}
function validatePriority(val) {
  const priority = val === null || val === void 0 ? 100 : val;
  if (typeof priority === "boolean" || typeof priority !== "number" || !Number.isInteger(priority) || priority < 0 || priority > 2147483647) {
    throw new Error("Allocation priority must be a non-negative whole number.");
  }
  return priority;
}
async function lockDraftSchedule(client, scheduleId) {
  const sid = reqText(scheduleId, "Schedule ID");
  const res = await client.query(
    "SELECT id, status, is_active FROM program_fee_schedule WHERE id = $1 FOR UPDATE",
    [sid]
  );
  if (res.rows.length === 0) {
    throw new Error("Fee schedule was not found.");
  }
  const schedule = res.rows[0];
  if (schedule.status !== "DRAFT") {
    throw new Error("Published schedules cannot be edited. Unpublish the schedule first.");
  }
  return schedule;
}
async function listProgramFeeSchedules(includeInactive = false) {
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    const res = await client.query(
      `
      SELECT s.id, s.programme_id, s.session, s.level, s.status,
             s.is_active, s.created_at, s.published_at, s.created_by,
             COUNT(si.id)::integer AS item_count,
             COALESCE(SUM(COALESCE(si.amount_override, si.base_amount_snapshot)), 0)::numeric(12,2) AS total_amount
        FROM program_fee_schedule s
        LEFT JOIN program_fee_schedule_items si ON si.schedule_id = s.id
       WHERE ($1::boolean = TRUE OR s.is_active = TRUE)
       GROUP BY s.id
       ORDER BY s.created_at DESC
      `,
      [includeInactive]
    );
    return res.rows.map(mapScheduleSummary);
  } finally {
    client.release();
  }
}
async function getProgramFeeSchedule(scheduleId) {
  const sid = reqText(scheduleId, "Schedule ID");
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    const schedRes = await client.query(
      `
      SELECT s.id, s.programme_id, s.session, s.level, s.status,
             s.is_active, s.created_at, s.published_at, s.created_by,
             COUNT(si.id)::integer AS item_count,
             COALESCE(SUM(COALESCE(si.amount_override, si.base_amount_snapshot)), 0)::numeric(12,2) AS total_amount
        FROM program_fee_schedule s
        LEFT JOIN program_fee_schedule_items si ON si.schedule_id = s.id
       WHERE s.id = $1
       GROUP BY s.id
      `,
      [sid]
    );
    if (schedRes.rows.length === 0) {
      throw new Error("Fee schedule was not found.");
    }
    const itemsRes = await client.query(
      `
      SELECT * FROM program_fee_schedule_items
       WHERE schedule_id = $1
       ORDER BY CASE fee_category_snapshot WHEN 'COMPULSORY' THEN 0 ELSE 1 END,
                allocation_priority ASC, fee_name_snapshot ASC
      `,
      [sid]
    );
    return {
      schedule: mapScheduleSummary(schedRes.rows[0]),
      items: itemsRes.rows.map(mapScheduleItem)
    };
  } finally {
    client.release();
  }
}
async function createProgramFeeSchedule(params) {
  const actor = reqText(params.actorUserId, "Actor user ID");
  const pid = reqText(params.programmeId, "Programme ID");
  const sess = reqText(params.session, "Academic session");
  const lvl = reqText(params.level, "Level");
  const sid = crypto3.randomUUID();
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    await client.query("BEGIN");
    try {
      await client.query(
        `
        INSERT INTO program_fee_schedule (
          id, programme_id, session, level, status, is_active, created_at, created_by
        )
        VALUES ($1, $2, $3, $4, 'DRAFT', TRUE, NOW(), $5)
        `,
        [sid, pid, sess, lvl, actor]
      );
    } catch (err) {
      if (err?.code === "23505") {
        throw new Error(
          "An active schedule already exists for this programme, session and level. Deactivate it before creating another."
        );
      }
      throw err;
    }
    await writeFeeAuditLog(
      client,
      actor,
      "FEE_SCHEDULE_CREATED",
      "PROGRAM_FEE_SCHEDULE",
      sid,
      { programmeId: pid, session: sess, level: lvl },
      params.ipAddress ?? null
    );
    await client.query("COMMIT");
    return { id: sid };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
    });
    throw err;
  } finally {
    client.release();
  }
}
async function addFeeScheduleItem(params) {
  const actor = reqText(params.actorUserId, "Actor user ID");
  const sid = reqText(params.scheduleId, "Schedule ID");
  const catId = reqText(params.feeCatalogItemId, "Fee catalog item ID");
  const override = params.amountOverride === null || params.amountOverride === void 0 ? null : validateAmount(params.amountOverride, "Amount override");
  const priority = validatePriority(params.allocationPriority);
  const itemId = crypto3.randomUUID();
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    await client.query("BEGIN");
    await lockDraftSchedule(client, sid);
    const catRes = await client.query(
      "SELECT id, name, amount, fee_type, category FROM fee_catalog WHERE id = $1 AND is_active = TRUE FOR SHARE",
      [catId]
    );
    if (catRes.rows.length === 0) {
      throw new Error("Active fee catalog item was not found.");
    }
    const catalog = catRes.rows[0];
    const baseAmount = Number(catalog.amount);
    const effectiveAmount = override !== null ? override : baseAmount;
    await client.query(
      `
      INSERT INTO program_fee_schedule_items (
        id, schedule_id, fee_catalog_item_id, amount_override, base_amount_snapshot,
        fee_name_snapshot, fee_category_snapshot, fee_type_snapshot, allocation_priority
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      `,
      [
        itemId,
        sid,
        catId,
        override,
        baseAmount,
        catalog.name,
        catalog.category,
        catalog.fee_type,
        priority
      ]
    );
    await writeFeeAuditLog(
      client,
      actor,
      "FEE_SCHEDULE_ITEM_ADDED",
      "PROGRAM_FEE_SCHEDULE",
      sid,
      {
        scheduleItemId: itemId,
        feeCatalogItemId: catId,
        baseAmountSnapshot: baseAmount,
        amountOverride: override,
        effectiveAmount,
        allocationPriority: priority
      },
      params.ipAddress ?? null
    );
    await client.query("COMMIT");
    return { id: itemId, effectiveAmount };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
    });
    throw err;
  } finally {
    client.release();
  }
}
async function updateFeeScheduleItem(params) {
  const actor = reqText(params.actorUserId, "Actor user ID");
  const sid = reqText(params.scheduleId, "Schedule ID");
  const iid = reqText(params.itemId, "Schedule item ID");
  const hasOverride = "amountOverride" in params.updates;
  const hasPriority = params.updates.allocationPriority !== void 0 && params.updates.allocationPriority !== null;
  const reqOverride = hasOverride ? params.updates.amountOverride === null || params.updates.amountOverride === void 0 ? null : validateAmount(params.updates.amountOverride, "Amount override") : null;
  const reqPriority = hasPriority ? validatePriority(Number(params.updates.allocationPriority)) : null;
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    await client.query("BEGIN");
    await lockDraftSchedule(client, sid);
    const existingRes = await client.query(
      `
      SELECT id, base_amount_snapshot, amount_override, allocation_priority
        FROM program_fee_schedule_items
       WHERE id = $1 AND schedule_id = $2 FOR UPDATE
      `,
      [iid, sid]
    );
    if (existingRes.rows.length === 0) {
      throw new Error("Schedule item was not found.");
    }
    const existing = existingRes.rows[0];
    const amountOverride = hasOverride ? reqOverride : existing.amount_override === null || existing.amount_override === void 0 ? null : Number(existing.amount_override);
    const priority = hasPriority ? reqPriority : Number(existing.allocation_priority);
    await client.query(
      "UPDATE program_fee_schedule_items SET amount_override = $1, allocation_priority = $2 WHERE id = $3 AND schedule_id = $4",
      [amountOverride, priority, iid, sid]
    );
    const effectiveAmount = amountOverride !== null ? amountOverride : Number(existing.base_amount_snapshot);
    await writeFeeAuditLog(
      client,
      actor,
      "FEE_SCHEDULE_ITEM_UPDATED",
      "PROGRAM_FEE_SCHEDULE",
      sid,
      {
        scheduleItemId: iid,
        amountOverride,
        allocationPriority: priority,
        effectiveAmount,
        changedAmountOverride: hasOverride,
        changedAllocationPriority: hasPriority
      },
      params.ipAddress ?? null
    );
    await client.query("COMMIT");
    return { id: iid, effectiveAmount };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
    });
    throw err;
  } finally {
    client.release();
  }
}
async function removeFeeScheduleItem(params) {
  const actor = reqText(params.actorUserId, "Actor user ID");
  const sid = reqText(params.scheduleId, "Schedule ID");
  const iid = reqText(params.itemId, "Schedule item ID");
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    await client.query("BEGIN");
    await lockDraftSchedule(client, sid);
    const delRes = await client.query(
      "DELETE FROM program_fee_schedule_items WHERE id = $1 AND schedule_id = $2 RETURNING id, fee_catalog_item_id",
      [iid, sid]
    );
    if (delRes.rows.length === 0) {
      throw new Error("Schedule item was not found.");
    }
    await writeFeeAuditLog(
      client,
      actor,
      "FEE_SCHEDULE_ITEM_REMOVED",
      "PROGRAM_FEE_SCHEDULE",
      sid,
      { scheduleItemId: iid, feeCatalogItemId: delRes.rows[0].fee_catalog_item_id },
      params.ipAddress ?? null
    );
    await client.query("COMMIT");
    return { id: iid, removed: true };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
    });
    throw err;
  } finally {
    client.release();
  }
}
async function cloneProgramFeeSchedule(params) {
  const actor = reqText(params.actorUserId, "Actor user ID");
  const srcId = reqText(params.sourceScheduleId, "Source schedule ID");
  const newId2 = crypto3.randomUUID();
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    await client.query("BEGIN");
    const srcRes = await client.query(
      "SELECT id, programme_id, session, level FROM program_fee_schedule WHERE id = $1 FOR SHARE",
      [srcId]
    );
    if (srcRes.rows.length === 0) {
      throw new Error("Source fee schedule was not found.");
    }
    const src = srcRes.rows[0];
    const pid = params.programmeId ? reqText(params.programmeId, "Programme ID") : String(src.programme_id);
    const sess = params.session ? reqText(params.session, "Academic session") : String(src.session);
    const lvl = params.level ? reqText(params.level, "Level") : String(src.level);
    await client.query(
      `
      INSERT INTO program_fee_schedule (
        id, programme_id, session, level, status, is_active, created_at, created_by
      )
      VALUES ($1, $2, $3, $4, 'DRAFT', FALSE, NOW(), $5)
      `,
      [newId2, pid, sess, lvl, actor]
    );
    await client.query(
      `
      INSERT INTO program_fee_schedule_items (
        id, schedule_id, fee_catalog_item_id, amount_override, base_amount_snapshot,
        fee_name_snapshot, fee_category_snapshot, fee_type_snapshot, allocation_priority
      )
      SELECT gen_random_uuid()::text, $1, fee_catalog_item_id, amount_override, base_amount_snapshot,
             fee_name_snapshot, fee_category_snapshot, fee_type_snapshot, allocation_priority
        FROM program_fee_schedule_items
       WHERE schedule_id = $2
      `,
      [newId2, srcId]
    );
    await writeFeeAuditLog(
      client,
      actor,
      "FEE_SCHEDULE_CLONED",
      "PROGRAM_FEE_SCHEDULE",
      newId2,
      { sourceScheduleId: srcId, programmeId: pid, session: sess, level: lvl, isActive: false },
      params.ipAddress ?? null
    );
    await client.query("COMMIT");
    return { id: newId2, isActive: false };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
    });
    throw err;
  } finally {
    client.release();
  }
}
async function publishProgramFeeSchedule(scheduleId, actorUserId, ipAddress = null) {
  const actor = reqText(actorUserId, "Actor user ID");
  const sid = reqText(scheduleId, "Schedule ID");
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    await client.query("BEGIN");
    const rowRes = await client.query(
      "SELECT id, status, is_active FROM program_fee_schedule WHERE id = $1 FOR UPDATE",
      [sid]
    );
    if (rowRes.rows.length === 0) {
      throw new Error("Fee schedule was not found.");
    }
    const row = rowRes.rows[0];
    if (!row.is_active) {
      throw new Error("Activate the schedule before publishing it.");
    }
    if (row.status === "PUBLISHED") {
      throw new Error("This fee schedule is already published.");
    }
    const cntRes = await client.query(
      "SELECT COUNT(*)::integer AS item_count FROM program_fee_schedule_items WHERE schedule_id = $1",
      [sid]
    );
    if (Number(cntRes.rows[0].item_count) < 1) {
      throw new Error("Add at least one fee item before publishing the schedule.");
    }
    await client.query(
      "UPDATE program_fee_schedule SET status = 'PUBLISHED', published_at = NOW() WHERE id = $1",
      [sid]
    );
    await writeFeeAuditLog(
      client,
      actor,
      "FEE_SCHEDULE_PUBLISHED",
      "PROGRAM_FEE_SCHEDULE",
      sid,
      { status: "PUBLISHED" },
      ipAddress
    );
    await client.query("COMMIT");
    return { id: sid, status: "PUBLISHED" };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
    });
    throw err;
  } finally {
    client.release();
  }
}
async function unpublishProgramFeeSchedule(scheduleId, actorUserId, ipAddress = null) {
  const actor = reqText(actorUserId, "Actor user ID");
  const sid = reqText(scheduleId, "Schedule ID");
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    await client.query("BEGIN");
    const rowRes = await client.query(
      "SELECT id, status FROM program_fee_schedule WHERE id = $1 FOR UPDATE",
      [sid]
    );
    if (rowRes.rows.length === 0) {
      throw new Error("Fee schedule was not found.");
    }
    if (rowRes.rows[0].status !== "PUBLISHED") {
      throw new Error("Only published schedules can be unpublished.");
    }
    await client.query(
      "UPDATE program_fee_schedule SET status = 'DRAFT', published_at = NULL WHERE id = $1",
      [sid]
    );
    await writeFeeAuditLog(
      client,
      actor,
      "FEE_SCHEDULE_UNPUBLISHED",
      "PROGRAM_FEE_SCHEDULE",
      sid,
      { status: "DRAFT" },
      ipAddress
    );
    await client.query("COMMIT");
    return { id: sid, status: "DRAFT" };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
    });
    throw err;
  } finally {
    client.release();
  }
}
async function setFeeScheduleActive(scheduleId, active, actorUserId, ipAddress = null) {
  const actor = reqText(actorUserId, "Actor user ID");
  const sid = reqText(scheduleId, "Schedule ID");
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    await client.query("BEGIN");
    const rowRes = await client.query(
      "SELECT id, status, is_active FROM program_fee_schedule WHERE id = $1 FOR UPDATE",
      [sid]
    );
    if (rowRes.rows.length === 0) {
      throw new Error("Fee schedule was not found.");
    }
    const row = rowRes.rows[0];
    if (Boolean(row.is_active) === active) {
      throw new Error(active ? "This schedule is already active." : "This schedule is already inactive.");
    }
    if (active && row.status !== "DRAFT") {
      throw new Error("An inactive schedule must be a draft before it can be activated.");
    }
    if (!active) {
      await client.query(
        "UPDATE program_fee_schedule SET is_active = FALSE, status = 'DRAFT', published_at = NULL WHERE id = $1",
        [sid]
      );
    } else {
      try {
        await client.query("UPDATE program_fee_schedule SET is_active = TRUE WHERE id = $1", [sid]);
      } catch (err) {
        if (err?.code === "23505") {
          throw new Error(
            "Another active schedule already exists for this programme, session and level. Deactivate it first."
          );
        }
        throw err;
      }
    }
    await writeFeeAuditLog(
      client,
      actor,
      active ? "FEE_SCHEDULE_ACTIVATED" : "FEE_SCHEDULE_DEACTIVATED",
      "PROGRAM_FEE_SCHEDULE",
      sid,
      { isActive: active, status: "DRAFT" },
      ipAddress
    );
    await client.query("COMMIT");
    return { id: sid, isActive: active };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
    });
    throw err;
  } finally {
    client.release();
  }
}
async function getStudentFeesPg(studentId) {
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    const res = await client.query(
      `
      SELECT id, student_id, programme_id, session, level, fee_catalog_item_id,
             fee_name_snapshot, fee_type_snapshot, fee_category_snapshot,
             allocation_priority_snapshot, amount_due, amount_paid, balance,
             status, due_date, source, generated_at
        FROM student_fee_obligations
       WHERE student_id = $1
       ORDER BY session DESC, allocation_priority_snapshot ASC, generated_at ASC, id ASC
      `,
      [studentId]
    );
    return res.rows;
  } finally {
    client.release();
  }
}
async function getStudentPaymentHistoryPg(studentId) {
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    const payRes = await client.query(
      `
      SELECT p.id, p.receipt_number, p.student_id, p.amount, p.method,
             p.recorded_by, p.recorded_at, p.notes, p.session,
             p.allocation_category, p.fee_catalog_item_id
        FROM student_payments p
       WHERE p.student_id = $1
       ORDER BY p.recorded_at DESC, p.id DESC
      `,
      [studentId]
    );
    const allocRes = await client.query(
      `
      SELECT a.id, a.payment_id, a.obligation_id, a.fee_catalog_item_id,
             a.fee_name_snapshot, a.fee_category_snapshot, a.amount_allocated
        FROM student_payment_allocations a
        INNER JOIN student_payments p ON p.id = a.payment_id
       WHERE p.student_id = $1
       ORDER BY p.recorded_at DESC, a.id ASC
      `,
      [studentId]
    );
    return { payments: payRes.rows, allocations: allocRes.rows };
  } finally {
    client.release();
  }
}
function makeReceiptNumber() {
  const day = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10).replace(/-/g, "");
  const suffix = crypto3.randomBytes(5).toString("hex").toUpperCase();
  return `EDO-FEE-${day}-${suffix}`;
}
async function recordFeePayment(params) {
  const sid = (params.studentId || "").trim();
  const recBy = (params.recordedBy || "").trim();
  const meth = (params.method || "").trim();
  const idem = (params.idempotencyKey || "").trim();
  const cleanAmount = validateAmount(params.amount, "Payment amount");
  if (!sid || !recBy || !meth || !idem) {
    throw new Error("Student, payment method, recording user and idempotency key are required.");
  }
  if (idem.length > 200) {
    throw new Error("Idempotency key is too long.");
  }
  const allocCat = params.allocationCategory ?? null;
  if (allocCat !== null && allocCat !== "COMPULSORY" && allocCat !== "OPTIONAL") {
    throw new Error("Payment category must be COMPULSORY or OPTIONAL.");
  }
  const feeCatId = (params.feeCatalogItemId || "").trim() || null;
  if (feeCatId && feeCatId.length > 256) {
    throw new Error("Fee item ID is too long.");
  }
  if (allocCat && feeCatId) {
    throw new Error("Select either a payment category or an individual fee item, not both.");
  }
  const cleanNotes = typeof params.notes === "string" && params.notes.trim() ? params.notes.trim() : null;
  const cleanSession = typeof params.session === "string" && params.session.trim() ? params.session.trim() : null;
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    await client.query("BEGIN");
    const existingRes = await client.query(
      `
      SELECT id, receipt_number, student_id, amount, method, recorded_by,
             recorded_at, notes, session, allocation_category, fee_catalog_item_id
        FROM student_payments
       WHERE idempotency_key = $1
      `,
      [idem]
    );
    if (existingRes.rows.length > 0) {
      const existing = existingRes.rows[0];
      const same = existing.student_id === sid && money(existing.amount) === cleanAmount && existing.method === meth && existing.recorded_by === recBy && (existing.notes || null) === cleanNotes && (existing.session || null) === cleanSession && (existing.allocation_category || null) === allocCat && (existing.fee_catalog_item_id || null) === feeCatId;
      if (!same) {
        throw new Error("This idempotency key has already been used for a different payment request.");
      }
      const allocRes = await client.query(
        `
        SELECT obligation_id, fee_catalog_item_id, fee_name_snapshot,
               fee_category_snapshot, amount_allocated
          FROM student_payment_allocations
         WHERE payment_id = $1
         ORDER BY id
        `,
        [existing.id]
      );
      await client.query("COMMIT");
      return {
        id: existing.id,
        receiptNumber: existing.receipt_number,
        studentId: existing.student_id,
        amount: money(existing.amount),
        method: existing.method,
        recordedBy: existing.recorded_by,
        recordedAt: isoOrNull(existing.recorded_at),
        allocations: allocRes.rows.map((r) => ({
          obligationId: r.obligation_id,
          feeCatalogItemId: r.fee_catalog_item_id,
          feeName: r.fee_name_snapshot,
          category: r.fee_category_snapshot,
          amountAllocated: money(r.amount_allocated)
        }))
      };
    }
    const obRes = await client.query(
      `
      SELECT id, fee_catalog_item_id, fee_name_snapshot, fee_category_snapshot,
             allocation_priority_snapshot, amount_due, amount_paid, balance, due_date, generated_at
        FROM student_fee_obligations
       WHERE student_id = $1 AND balance > 0
         AND ($2::text IS NULL OR fee_category_snapshot = $2)
         AND ($3::text IS NULL OR fee_catalog_item_id = $3)
       ORDER BY CASE fee_category_snapshot WHEN 'COMPULSORY' THEN 0 ELSE 1 END ASC,
                allocation_priority_snapshot ASC, due_date ASC NULLS LAST,
                generated_at ASC, id ASC
       FOR UPDATE
      `,
      [sid, allocCat, feeCatId]
    );
    const obligations = obRes.rows;
    const totalOutstanding = Math.round(obligations.reduce((sum, r) => sum + money(r.balance), 0) * 100) / 100;
    if (cleanAmount > totalOutstanding) {
      throw new Error(
        `Payment exceeds the student's outstanding balance of ${totalOutstanding.toFixed(2)}.`
      );
    }
    if (totalOutstanding <= 0) {
      throw new Error("This student has no outstanding fee obligations.");
    }
    const paymentId = crypto3.randomUUID();
    const receiptNumber = makeReceiptNumber();
    const recordedAt = /* @__PURE__ */ new Date();
    const payInsert = await client.query(
      `
      INSERT INTO student_payments (
        id, receipt_number, idempotency_key, student_id, amount, method,
        recorded_by, recorded_at, notes, session, allocation_category, fee_catalog_item_id
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
      RETURNING id
      `,
      [
        paymentId,
        receiptNumber,
        idem,
        sid,
        cleanAmount,
        meth,
        recBy,
        recordedAt.toISOString(),
        cleanNotes,
        cleanSession,
        allocCat,
        feeCatId
      ]
    );
    if ((payInsert.rowCount ?? payInsert.rows.length) !== 1) {
      throw new Error("Payment record could not be created.");
    }
    let remaining = cleanAmount;
    const allocations = [];
    for (const ob of obligations) {
      if (remaining <= 0) break;
      const balance = money(ob.balance);
      const allocated = Math.round(Math.min(balance, remaining) * 100) / 100;
      if (allocated <= 0) continue;
      const newPaid = Math.round((money(ob.amount_paid) + allocated) * 100) / 100;
      const newBalance = Math.round((balance - allocated) * 100) / 100;
      const status = newBalance === 0 ? "PAID" : newPaid > 0 ? "PARTIALLY_PAID" : "UNPAID";
      await client.query(
        "UPDATE student_fee_obligations SET amount_paid = $1, balance = $2, status = $3 WHERE id = $4",
        [newPaid, newBalance, status, ob.id]
      );
      await client.query(
        `
        INSERT INTO student_payment_allocations (
          id, payment_id, obligation_id, fee_catalog_item_id,
          fee_name_snapshot, fee_category_snapshot, amount_allocated
        )
        VALUES ($1,$2,$3,$4,$5,$6,$7)
        `,
        [
          crypto3.randomUUID(),
          paymentId,
          ob.id,
          ob.fee_catalog_item_id,
          ob.fee_name_snapshot,
          ob.fee_category_snapshot,
          allocated
        ]
      );
      allocations.push({
        obligationId: ob.id,
        feeCatalogItemId: ob.fee_catalog_item_id,
        feeName: ob.fee_name_snapshot,
        category: ob.fee_category_snapshot,
        amountAllocated: allocated
      });
      remaining = Math.round((remaining - allocated) * 100) / 100;
    }
    if (remaining !== 0) {
      throw new Error("Payment could not be fully allocated across student fee obligations.");
    }
    await writeFeeAuditLog(
      client,
      recBy,
      "STUDENT_FEE_PAYMENT_RECORDED",
      "STUDENT_PAYMENT",
      paymentId,
      {
        receiptNumber,
        studentId: sid,
        amount: cleanAmount,
        method: meth,
        allocationCategory: allocCat,
        feeCatalogItemId: feeCatId,
        allocationCount: allocations.length
      },
      params.ipAddress ?? null
    );
    await client.query("COMMIT");
    return {
      id: paymentId,
      receiptNumber,
      studentId: sid,
      amount: cleanAmount,
      method: meth,
      recordedBy: recBy,
      recordedAt: isoOrNull(recordedAt),
      allocations
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
    });
    if (err?.code === "23505") {
      throw new Error(
        "This payment request may already have been processed. Check its idempotency key before retrying."
      );
    }
    throw err;
  } finally {
    client.release();
  }
}
async function generateStudentFeeObligations(studentId, programmeId, session, level, source, actorUserId, ipAddress = null) {
  const actor = reqText(actorUserId, "Actor user ID");
  const sid = reqText(studentId, "Student ID");
  const pid = reqText(programmeId, "Programme ID");
  const sess = reqText(session, "Academic session");
  const lvl = reqText(level, "Student level");
  if (source !== "ADMISSION" && source !== "NEW_SESSION") {
    throw new Error("Invalid obligation generation source.");
  }
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    await client.query("BEGIN");
    const schedRes = await client.query(
      `
      SELECT id FROM program_fee_schedule
       WHERE programme_id = $1 AND session = $2 AND level = $3
         AND status = 'PUBLISHED' AND is_active = TRUE
       FOR SHARE
      `,
      [pid, sess, lvl]
    );
    if (schedRes.rows.length === 0) {
      throw new Error(
        "No active published fee schedule exists for this programme, session and level."
      );
    }
    const schedId = schedRes.rows[0].id;
    const feeCond = source === "ADMISSION" ? "" : "AND item.fee_type_snapshot = 'PER_SESSION'";
    const cntRes = await client.query(
      `
      SELECT COUNT(*)::integer AS candidate_count
        FROM program_fee_schedule_items AS item
       WHERE item.schedule_id = $1 ${feeCond}
      `,
      [schedId]
    );
    const candidateCount = Number(cntRes.rows[0].candidate_count);
    if (candidateCount < 1) {
      throw new Error(
        source === "ADMISSION" ? "The published schedule has no fee items." : "The published schedule has no per-session fee items for this session."
      );
    }
    const insRes = await client.query(
      `
      INSERT INTO student_fee_obligations (
        id, student_id, programme_id, session, level, fee_catalog_item_id,
        fee_name_snapshot, fee_category_snapshot, fee_type_snapshot,
        allocation_priority_snapshot, amount_due, amount_paid, balance,
        status, due_date, source, generated_at
      )
      SELECT gen_random_uuid()::text, $1, $2, $3, $4, item.fee_catalog_item_id,
             item.fee_name_snapshot, item.fee_category_snapshot, item.fee_type_snapshot,
             item.allocation_priority, COALESCE(item.amount_override, item.base_amount_snapshot),
             0, COALESCE(item.amount_override, item.base_amount_snapshot),
             'UNPAID', NULL, $5, NOW()
        FROM program_fee_schedule_items AS item
       WHERE item.schedule_id = $6 ${feeCond}
       ON CONFLICT DO NOTHING
       RETURNING id, amount_due
      `,
      [sid, pid, sess, lvl, source, schedId]
    );
    const inserted = insRes.rows;
    const obligationIds = inserted.map((r) => r.id);
    const totalAmount = Math.round(inserted.reduce((sum, r) => sum + Number(r.amount_due), 0) * 100) / 100;
    const generatedCount = inserted.length;
    const skippedCount = candidateCount - generatedCount;
    if (generatedCount > 0) {
      await writeFeeAuditLog(
        client,
        actor,
        "STUDENT_FEE_OBLIGATIONS_GENERATED",
        "STUDENT",
        sid,
        {
          scheduleId: schedId,
          programmeId: pid,
          session: sess,
          level: lvl,
          source,
          generatedCount,
          skippedCount,
          totalAmount
        },
        ipAddress
      );
    }
    await client.query("COMMIT");
    return {
      studentId: sid,
      scheduleId: schedId,
      session: sess,
      source,
      generatedCount,
      skippedCount,
      totalAmount,
      obligationIds
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
    });
    throw err;
  } finally {
    client.release();
  }
}
async function activateAdmissionFeeObligations(params) {
  const appId = reqText(params.applicationId, "Application ID", 200);
  const sid = reqText(params.studentId, "Student ID", 200);
  const pid = reqText(params.programmeId, "Programme ID", 200);
  const sess = reqText(params.session, "Academic session", 200);
  const lvl = reqText(params.level, "Student level", 200);
  const actor = reqText(params.activatedBy, "Activating user ID", 200);
  const ipAddr = (params.ipAddress || "").trim() || null;
  const lockClient = await getPgClient();
  if (!lockClient) throw new Error("PostgreSQL is not configured.");
  let lockAcquired = false;
  try {
    await lockClient.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [appId]);
    lockAcquired = true;
    let alreadyCompleted = false;
    const client = await getPgClient();
    if (!client) throw new Error("PostgreSQL is not configured.");
    try {
      await client.query("BEGIN");
      await client.query(
        `
        INSERT INTO admission_fee_activation_ledger (
          application_id, student_id, programme_id, academic_session, level, status, activated_by
        )
        VALUES ($1,$2,$3,$4,$5,'PENDING',$6)
        ON CONFLICT (application_id) DO NOTHING
        `,
        [appId, sid, pid, sess, lvl, actor]
      );
      const rowRes = await client.query(
        `
        SELECT application_id, student_id, programme_id, academic_session, level, status
          FROM admission_fee_activation_ledger
         WHERE application_id = $1 FOR UPDATE
        `,
        [appId]
      );
      if (rowRes.rows.length === 0) {
        throw new Error("Admission activation ledger record could not be loaded.");
      }
      const row = rowRes.rows[0];
      if (row.student_id !== sid || row.programme_id !== pid || row.academic_session !== sess || row.level !== lvl) {
        throw new Error("Admission activation details do not match the existing ledger record.");
      }
      if (row.status === "COMPLETED") {
        alreadyCompleted = true;
      } else {
        await client.query(
          `
          UPDATE admission_fee_activation_ledger
             SET status = 'PENDING', attempts = attempts + 1, last_error = NULL, updated_at = NOW()
           WHERE application_id = $1
          `,
          [appId]
        );
        await writeFeeAuditLog(
          client,
          actor,
          "ADMISSION_FEE_ACTIVATION_STARTED",
          "ADMISSION_FEE_ACTIVATION",
          appId,
          { studentId: sid, programmeId: pid, session: sess, level: lvl },
          ipAddr
        );
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {
      });
      throw err;
    } finally {
      client.release();
    }
    if (alreadyCompleted) {
      return {
        applicationId: appId,
        studentId: sid,
        status: "COMPLETED",
        alreadyCompleted: true,
        obligations: null
      };
    }
    let obligations;
    try {
      obligations = await generateStudentFeeObligations(
        sid,
        pid,
        sess,
        lvl,
        "ADMISSION",
        actor,
        ipAddr
      );
    } catch {
      const fClient = await getPgClient();
      if (fClient) {
        try {
          await fClient.query("BEGIN");
          await fClient.query(
            `
            UPDATE admission_fee_activation_ledger
               SET status = 'FAILED', last_error = $1, completed_at = NULL, updated_at = NOW()
             WHERE application_id = $2
            `,
            ["FEE_OBLIGATION_GENERATION_FAILED", appId]
          );
          await writeFeeAuditLog(
            fClient,
            actor,
            "ADMISSION_FEE_ACTIVATION_FAILED",
            "ADMISSION_FEE_ACTIVATION",
            appId,
            { studentId: sid, errorCode: "FEE_OBLIGATION_GENERATION_FAILED" },
            ipAddr
          );
          await fClient.query("COMMIT");
        } catch {
          await fClient.query("ROLLBACK").catch(() => {
          });
        } finally {
          fClient.release();
        }
      }
      throw new Error(
        "Fee obligation generation failed. The admission activation is recorded for retry."
      );
    }
    const cClient = await getPgClient();
    if (cClient) {
      try {
        await cClient.query("BEGIN");
        const upd = await cClient.query(
          `
          UPDATE admission_fee_activation_ledger
             SET status = 'COMPLETED', last_error = NULL, completed_at = NOW(), updated_at = NOW()
           WHERE application_id = $1 AND status = 'PENDING'
          `,
          [appId]
        );
        if ((upd.rowCount ?? 0) !== 1) {
          throw new Error("Admission activation could not be marked as completed.");
        }
        await writeFeeAuditLog(
          cClient,
          actor,
          "ADMISSION_FEE_ACTIVATION_COMPLETED",
          "ADMISSION_FEE_ACTIVATION",
          appId,
          {
            studentId: sid,
            programmeId: pid,
            session: sess,
            level: lvl,
            generatedCount: obligations.generatedCount,
            skippedCount: obligations.skippedCount,
            totalAmount: obligations.totalAmount
          },
          ipAddr
        );
        await cClient.query("COMMIT");
      } catch (err) {
        await cClient.query("ROLLBACK").catch(() => {
        });
        throw err;
      } finally {
        cClient.release();
      }
    }
    return {
      applicationId: appId,
      studentId: sid,
      status: "COMPLETED",
      alreadyCompleted: false,
      obligations
    };
  } finally {
    if (lockAcquired) {
      await lockClient.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [appId]).catch(() => {
      });
    }
    lockClient.release();
  }
}
async function listRetryableAdmissionFeeActivations(limit = 50) {
  const safeLimit = Math.min(Math.max(Number.isFinite(limit) ? Math.trunc(limit) : 50, 1), 200);
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    const res = await client.query(
      `
      SELECT application_id AS "applicationId", student_id AS "studentId",
             programme_id AS "programmeId", academic_session AS "academicSession",
             level, status, attempts, last_error AS "lastError", activated_at AS "activatedAt"
        FROM admission_fee_activation_ledger
       WHERE status IN ('PENDING', 'FAILED')
       ORDER BY created_at ASC
       LIMIT $1
      `,
      [safeLimit]
    );
    return res.rows.map((r) => ({
      ...r,
      attempts: Number(r.attempts),
      activatedAt: isoOrNull(r.activatedAt)
    }));
  } finally {
    client.release();
  }
}

// server/services/studentFinance.ts
var COMPULSORY_CATEGORIES = /* @__PURE__ */ new Set([
  "acceptance",
  "tuition",
  "laboratory",
  "registration",
  "examination",
  "compulsory"
]);
function normalizeMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n * 100) / 100;
}
function baseLevel(level) {
  const clean = String(level || "").trim();
  if (/^ND\s*II/i.test(clean)) return "ND II";
  if (/^ND\s*I\b/i.test(clean)) return "ND I";
  if (/^HND\s*II/i.test(clean)) return "HND II";
  if (/^HND\s*I\b/i.test(clean)) return "HND I";
  return clean;
}
function extractLevelFromTitle(title) {
  const clean = String(title || "").trim();
  const match = /\b(HND\s*II|HND\s*I|ND\s*II|ND\s*I)\b/i.exec(clean);
  return match ? baseLevel(match[1]) : "";
}
function isConsolidatedGroupingInvoice(invoice) {
  if (!invoice) return false;
  if (invoice.isConsolidatedGrouping === true) return true;
  const clean = String(invoice.title || "");
  return /consolidated\s+(college\s+)?fees/i.test(clean) || /\bconsolidated\b/i.test(clean) && /\bfees\b/i.test(clean);
}
function isAcceptanceTitleOrCategory(value) {
  return /acceptance/i.test(String(value || ""));
}
function inferDocumentTypeFromInvoice(invoice) {
  if (!invoice) return void 0;
  if (invoice.documentType === "TRANSCRIPT" || invoice.documentType === "FINAL_CERTIFICATE") {
    return invoice.documentType;
  }
  const title = String(invoice.title || "").toLowerCase();
  if (title.includes("transcript")) return "TRANSCRIPT";
  if (title.includes("certificate") || title.includes("diploma")) return "FINAL_CERTIFICATE";
  return void 0;
}
function isDocumentProcessingInvoice(invoice) {
  if (!invoice) return false;
  if (String(invoice.id || "").startsWith("inv-doc-")) return true;
  return Boolean(inferDocumentTypeFromInvoice(invoice));
}
function isScheduleCompulsory(schedule) {
  if (typeof schedule.isCompulsory === "boolean") return schedule.isCompulsory;
  const cat = String(schedule.category || "").trim().toLowerCase();
  if (COMPULSORY_CATEGORIES.has(cat)) return true;
  if (["hostel", "optional", "accommodation", "excursion"].includes(cat)) return false;
  return true;
}
function isInvoiceCompulsory(invoice) {
  if (typeof invoice.isCompulsory === "boolean") return invoice.isCompulsory;
  if (isDocumentProcessingInvoice(invoice)) return false;
  const title = String(invoice.title || "").toLowerCase();
  if (title.includes("hostel") || title.includes("optional") || title.includes("accommodation") || title.includes("excursion")) {
    return false;
  }
  return true;
}
function isVerifiedPayment(p) {
  return Boolean(p && String(p.status || "").toUpperCase() === "VERIFIED");
}
function isPendingPayment(p) {
  if (!p) return false;
  const st = String(p.status || "").toUpperCase();
  return st === "PENDING" || st === "PENDING_VERIFICATION" || st === "SUBMITTED";
}
function normalizeTextKey(val) {
  return String(val || "").trim().toLowerCase().replace(/\s+/g, " ");
}
function selectAuthoritativeSchedules(state, programmeId, level, session) {
  const targetBase = baseLevel(level);
  const matching = (state.feeSchedules || []).filter((f) => {
    if (f.programmeId && programmeId && f.programmeId !== programmeId) return false;
    if (f.level && f.level !== "All") {
      if (f.level !== level && baseLevel(f.level) !== targetBase) return false;
    }
    if (f.session && session && f.session !== session) return false;
    return true;
  });
  const progCats = new Set(
    matching.filter((fee) => programmeId && fee.programmeId === programmeId).map((fee) => String(fee.category || "").trim().toLowerCase())
  );
  return matching.filter(
    (fee) => Boolean(fee.programmeId) || !progCats.has(String(fee.category || "").trim().toLowerCase())
  );
}
function isAcceptancePayment(p) {
  if (!p) return false;
  return isAcceptanceTitleOrCategory(
    p.feeTitle || p.purpose || p.paymentType || p.title || p.description || p.category
  );
}
function getStudentVerifiedAcceptance(state, student, studentInvoices, verifiedPayments) {
  const acceptanceFeeItemId = `acceptance-${student.id}`;
  const acceptanceInvoices = studentInvoices.filter(
    (inv) => isAcceptanceTitleOrCategory(inv.title)
  );
  const acceptancePayments = verifiedPayments.filter(
    (p) => p.feeItemId === acceptanceFeeItemId || acceptanceInvoices.some((inv) => inv.id === p.invoiceId) || isAcceptancePayment(p) || student.acceptancePaymentRef && p.reference === student.acceptancePaymentRef
  );
  const uniqueAccPayIds = /* @__PURE__ */ new Set();
  const uniqueAccPayments = [];
  for (const p of acceptancePayments) {
    const pid = String(p.id || p.reference || "");
    if (pid && uniqueAccPayIds.has(pid)) continue;
    if (pid) uniqueAccPayIds.add(pid);
    uniqueAccPayments.push(p);
  }
  const resolvedAcceptanceAmount = normalizeMoney(
    student.acceptanceFeeAmount || resolveAcceptanceFeeAmount(state, student.programmeId)
  );
  const verifiedSum = normalizeMoney(
    uniqueAccPayments.reduce((sum, p) => sum + normalizeMoney(p.amount), 0)
  );
  const accInvVerifiedPaid = acceptanceInvoices.reduce((sum, inv) => {
    const directPaid = verifiedPayments.filter((p) => p.invoiceId === inv.id).reduce((s, p) => s + normalizeMoney(p.amount), 0);
    return sum + (directPaid > 0 ? directPaid : inv.status === "PAID" ? normalizeMoney(inv.amountPaid || inv.amount) : 0);
  }, 0);
  const acceptanceAmount = Math.max(resolvedAcceptanceAmount, verifiedSum, accInvVerifiedPaid);
  let paidAmount = Math.max(verifiedSum, accInvVerifiedPaid);
  if (student.acceptanceFeePaid) {
    paidAmount = Math.max(paidAmount, acceptanceAmount);
  }
  paidAmount = Math.min(acceptanceAmount, paidAmount);
  return {
    acceptanceFeeItemId,
    acceptanceAmount,
    acceptanceInvoices,
    acceptancePayments: uniqueAccPayments,
    paidAmount
  };
}
function partitionDeduplicatedInvoices(studentInvoices) {
  const active = [];
  const supersededIds = /* @__PURE__ */ new Set();
  const seenKeys = /* @__PURE__ */ new Map();
  const sorted = [...studentInvoices].sort((a, b) => {
    const paidDiff = (b.status === "PAID" ? 1 : 0) - (a.status === "PAID" ? 1 : 0);
    if (paidDiff !== 0) return paidDiff;
    const amtPaidDiff = normalizeMoney(b.amountPaid) - normalizeMoney(a.amountPaid);
    if (amtPaidDiff !== 0) return amtPaidDiff;
    return String(a.createdAt || "").localeCompare(String(b.createdAt || ""));
  });
  for (const inv of sorted) {
    if (!inv || inv.isSupersededDuplicate) {
      if (inv?.id) supersededIds.add(String(inv.id));
      continue;
    }
    const docType = isDocumentProcessingInvoice(inv) ? inferDocumentTypeFromInvoice(inv) : void 0;
    const key = docType ? `DOC:${docType}` : isConsolidatedGroupingInvoice(inv) ? `CONSOLIDATED:${String(inv.session || "").trim()}:${extractLevelFromTitle(inv.title) || "ALL"}` : `INV:${normalizeTextKey(inv.title)}:${String(inv.session || "").trim()}:${normalizeMoney(inv.amount)}`;
    if (seenKeys.has(key)) {
      supersededIds.add(String(inv.id));
      continue;
    }
    seenKeys.set(key, inv);
    active.push(inv);
  }
  return { activeInvoices: active, supersededIds };
}
function reconcileStudentInvoicesAndPayments(state, student) {
  let changed = false;
  const notes = [];
  const allInvoices = (state.invoices || []).filter(
    (inv) => inv.studentId === student.id
  );
  if (allInvoices.length === 0) {
    return { changed, notes };
  }
  const verifiedPayments = (state.payments || []).filter(
    (p) => p.studentId === student.id && isVerifiedPayment(p)
  );
  const activeWaivers = (state.feeWaivers || []).filter(
    (w) => w.studentId === student.id && w.isActive !== false
  );
  const allocations = (state.studentPaymentAllocations || []).filter(
    (a) => a.studentId === student.id
  );
  const accInfo = getStudentVerifiedAcceptance(state, student, allInvoices, verifiedPayments);
  const usedPaymentKeysForNonConsolidated = /* @__PURE__ */ new Set();
  for (const inv of allInvoices) {
    if (isConsolidatedGroupingInvoice(inv)) continue;
    const itemId = `invoice-${inv.id}`;
    const invPayments = verifiedPayments.filter(
      (p) => p.feeItemId === itemId || p.invoiceId === inv.id
    );
    for (const p of invPayments) {
      usedPaymentKeysForNonConsolidated.add(String(p.id || p.reference || ""));
    }
    const allocSum = allocations.filter((a) => a.invoiceId === inv.id).reduce((s, a) => s + normalizeMoney(a.amount), 0);
    const verifiedSum = normalizeMoney(
      invPayments.reduce((s, p) => s + normalizeMoney(p.amount), 0)
    );
    const effectivePaid = Math.min(
      normalizeMoney(inv.amount),
      Math.max(verifiedSum, allocSum, normalizeMoney(inv.legacyVerifiedPaid))
    );
    const waiverSum = activeWaivers.filter((w) => w.feeItemId === itemId).reduce((s, w) => s + normalizeMoney(w.amount), 0);
    const settled = Math.min(normalizeMoney(inv.amount), normalizeMoney(effectivePaid + waiverSum));
    if (effectivePaid > normalizeMoney(inv.amountPaid)) {
      inv.amountPaid = effectivePaid;
      changed = true;
    }
    if (settled >= normalizeMoney(inv.amount) && inv.status !== "PAID" && normalizeMoney(inv.amount) > 0) {
      inv.status = "PAID";
      inv.reconciledAt = utcNowIso();
      inv.reconciledBy = "Authoritative Payment Reconciliation";
      changed = true;
      notes.push(`Invoice ${inv.invoiceNumber || inv.id} reconciled to PAID from verified records.`);
    }
  }
  const { activeInvoices } = partitionDeduplicatedInvoices(allInvoices);
  const consolidatedActive = activeInvoices.filter((inv) => isConsolidatedGroupingInvoice(inv));
  const unlinkedSchoolFeePayments = verifiedPayments.filter((p) => {
    const key = String(p.id || p.reference || "");
    if (key && usedPaymentKeysForNonConsolidated.has(key)) return false;
    if (isAcceptancePayment(p) || p.feeItemId === accInfo.acceptanceFeeItemId) return false;
    if (isDocumentProcessingInvoice({ title: p.feeTitle, id: p.invoiceId })) return false;
    const linkedInv = p.invoiceId ? allInvoices.find((i) => i.id === p.invoiceId) : null;
    if (linkedInv && !isConsolidatedGroupingInvoice(linkedInv)) return false;
    if (p.feeItemId && String(p.feeItemId).startsWith("invoice-")) return false;
    return true;
  });
  const claimedUnlinkedPaymentIds = /* @__PURE__ */ new Set();
  for (const inv of consolidatedActive) {
    const invLevel = extractLevelFromTitle(inv.title) || String(student.level || "ND I");
    const invSession = String(inv.session || student.progressionSession || state.settings?.currentSession || "");
    const invAmount = normalizeMoney(inv.amount);
    const directPayments = verifiedPayments.filter((p) => p.invoiceId === inv.id);
    const directIds = new Set(directPayments.map((p) => String(p.id || p.reference || "")));
    const matchingAllSchedules = selectAuthoritativeSchedules(state, student.programmeId, invLevel, invSession);
    const nonAccSchedules = matchingAllSchedules.filter(
      (f) => !isAcceptanceTitleOrCategory(f.category) && !isAcceptanceTitleOrCategory(f.title)
    );
    const nonAccScheduleIds = new Set(nonAccSchedules.map((s) => `schedule-${s.id}`));
    const constituentSchedPayments = verifiedPayments.filter((p) => {
      const pid = String(p.id || p.reference || "");
      if (directIds.has(pid)) return false;
      return Boolean(p.feeItemId && nonAccScheduleIds.has(String(p.feeItemId)));
    });
    const eligibleUnlinked = unlinkedSchoolFeePayments.filter((p) => {
      const pid = String(p.id || p.reference || "");
      if (directIds.has(pid) || claimedUnlinkedPaymentIds.has(pid)) return false;
      if (p.invoiceId && p.invoiceId !== inv.id) return false;
      if (p.feeItemId && !nonAccScheduleIds.has(String(p.feeItemId))) return false;
      if (p.session && invSession && p.session !== invSession) return false;
      return true;
    });
    const directSum = normalizeMoney(
      directPayments.reduce((s, p) => s + normalizeMoney(p.amount), 0)
    );
    const schedSum = normalizeMoney(
      constituentSchedPayments.reduce((s, p) => s + normalizeMoney(p.amount), 0)
    );
    let unlinkedApplied = 0;
    for (const p of eligibleUnlinked) {
      const pid = String(p.id || p.reference || "");
      const amt = normalizeMoney(p.amount);
      if (amt <= 0) continue;
      if (directSum + schedSum + unlinkedApplied < invAmount) {
        unlinkedApplied = normalizeMoney(unlinkedApplied + amt);
        if (pid) claimedUnlinkedPaymentIds.add(pid);
      }
    }
    const schoolFeeVerifiedPaid = normalizeMoney(
      Math.max(
        directSum + schedSum + unlinkedApplied,
        typeof inv.legacyCredit === "number" ? normalizeMoney(inv.legacyCredit) : 0
      )
    );
    const nonAccSchedTotal = normalizeMoney(
      nonAccSchedules.reduce((s, f) => s + normalizeMoney(f.amount), 0)
    );
    const hasAcceptanceScheduleInScope = matchingAllSchedules.some(
      (f) => isAcceptanceTitleOrCategory(f.category) || isAcceptanceTitleOrCategory(f.title)
    );
    const bundleIncludesAcceptance = inv.includesAcceptance === true || nonAccSchedules.length > 0 && accInfo.acceptanceAmount > 0 && (hasAcceptanceScheduleInScope || invAmount >= nonAccSchedTotal + accInfo.acceptanceAmount - 0.01) || nonAccSchedules.length === 0 && accInfo.acceptanceAmount > 0 && accInfo.paidAmount >= accInfo.acceptanceAmount && schoolFeeVerifiedPaid > 0 && Math.abs(invAmount - schoolFeeVerifiedPaid - accInfo.acceptanceAmount) < 0.01;
    const acceptanceAlreadyInDirect = accInfo.acceptancePayments.some(
      (p) => directIds.has(String(p.id || p.reference || ""))
    );
    const separateAcceptanceCredit = bundleIncludesAcceptance && !acceptanceAlreadyInDirect ? accInfo.paidAmount : 0;
    const invWaivers = activeWaivers.filter(
      (w) => w.feeItemId === `invoice-${inv.id}` || nonAccScheduleIds.has(String(w.feeItemId || "")) || bundleIncludesAcceptance && w.feeItemId === accInfo.acceptanceFeeItemId
    ).reduce((s, w) => s + normalizeMoney(w.amount), 0);
    const totalVerifiedTowardInv = Math.min(
      invAmount,
      normalizeMoney(schoolFeeVerifiedPaid + separateAcceptanceCredit)
    );
    const totalSettledTowardInv = Math.min(
      invAmount,
      normalizeMoney(totalVerifiedTowardInv + invWaivers)
    );
    inv.includesAcceptance = bundleIncludesAcceptance;
    if (totalVerifiedTowardInv > normalizeMoney(inv.amountPaid)) {
      inv.amountPaid = totalVerifiedTowardInv;
      changed = true;
    }
    if (invAmount > 0 && totalSettledTowardInv >= invAmount && inv.status !== "PAID") {
      inv.status = "PAID";
      inv.reconciledAt = utcNowIso();
      inv.reconciledBy = "Authoritative Payment Reconciliation";
      inv.reconciledNotes = bundleIncludesAcceptance ? `Reconciled \u20A6${schoolFeeVerifiedPaid.toLocaleString("en-NG")} verified school fee payment(s) + \u20A6${separateAcceptanceCredit.toLocaleString("en-NG")} verified acceptance fee${invWaivers > 0 ? ` + \u20A6${invWaivers.toLocaleString("en-NG")} waiver` : ""}.` : `Reconciled \u20A6${schoolFeeVerifiedPaid.toLocaleString("en-NG")} verified payment(s)${invWaivers > 0 ? ` + \u20A6${invWaivers.toLocaleString("en-NG")} waiver` : ""}.`;
      changed = true;
      notes.push(`Consolidated invoice ${inv.invoiceNumber || inv.id}: ${inv.reconciledNotes}`);
    } else if (totalSettledTowardInv > 0 && totalSettledTowardInv < invAmount && inv.status === "UNPAID") {
      inv.status = "PARTIAL";
      changed = true;
    }
  }
  return { changed, notes };
}
function buildStudentFeeSummary(state, student) {
  const { notes: reconciliationNotes } = reconcileStudentInvoicesAndPayments(state, student);
  const session = student.progressionSession || state.settings?.currentSession || "2025/2026";
  const studentLevel = String(student.level || "ND I");
  const studentBaseLevel = baseLevel(studentLevel);
  const allStudentInvoices = (state.invoices || []).filter(
    (inv) => inv.studentId === student.id
  );
  const { activeInvoices: studentInvoices } = partitionDeduplicatedInvoices(allStudentInvoices);
  const verifiedPayments = (state.payments || []).filter(
    (p) => p.studentId === student.id && isVerifiedPayment(p)
  );
  const pendingPaymentsRaw = (state.payments || []).filter(
    (p) => p.studentId === student.id && isPendingPayment(p)
  );
  const activeWaivers = (state.feeWaivers || []).filter(
    (w) => w.studentId === student.id && w.isActive !== false
  );
  const accInfo = getStudentVerifiedAcceptance(state, student, allStudentInvoices, verifiedPayments);
  const items = [
    {
      id: accInfo.acceptanceFeeItemId,
      sourceType: "ACCEPTANCE",
      sourceId: student.id,
      invoiceId: accInfo.acceptanceInvoices[0]?.id,
      title: "Admission Acceptance Fee",
      category: "Acceptance",
      session: student.sessionAdmitted || session,
      level: "Entry",
      isCompulsory: true,
      amountDue: accInfo.acceptanceAmount,
      amountPaid: accInfo.paidAmount,
      amountWaived: 0,
      balanceRemaining: 0,
      status: "UNPAID",
      lastPaymentRef: accInfo.acceptancePayments[accInfo.acceptancePayments.length - 1]?.reference || student.acceptancePaymentRef,
      lastPaidAt: accInfo.acceptancePayments[accInfo.acceptancePayments.length - 1]?.paidAt || student.acceptancePaidAt
    }
  ];
  const matchingSchedules = selectAuthoritativeSchedules(
    state,
    student.programmeId,
    studentLevel,
    session
  ).filter(
    (f) => !isAcceptanceTitleOrCategory(f.category) && !isAcceptanceTitleOrCategory(f.title)
  );
  const consolidatedInvoices = studentInvoices.filter((inv) => isConsolidatedGroupingInvoice(inv));
  const currentScopeConsolidated = consolidatedInvoices.filter((inv) => {
    if (matchingSchedules.length === 0) return false;
    const invSession = String(inv.session || "").trim();
    const invLvl = extractLevelFromTitle(inv.title);
    const sameSession = !invSession || invSession === session;
    const sameLevel = !invLvl || invLvl === studentBaseLevel;
    return sameSession && sameLevel;
  });
  const currentScopeInvIds = new Set(currentScopeConsolidated.map((i) => i.id));
  let unallocatedConsolidatedCredit = currentScopeConsolidated.reduce((sum, inv) => {
    if (typeof inv.legacyCredit === "number") {
      return sum + normalizeMoney(inv.legacyCredit);
    }
    const taggedOnThisInv = verifiedPayments.filter((p) => p.feeItemId && p.invoiceId === inv.id).reduce((s, p) => s + normalizeMoney(p.amount), 0);
    const nonAccPaid = Math.max(
      0,
      normalizeMoney(inv.amountPaid) - (inv.includesAcceptance ? accInfo.paidAmount : 0) - taggedOnThisInv
    );
    return sum + nonAccPaid;
  }, 0);
  unallocatedConsolidatedCredit = normalizeMoney(unallocatedConsolidatedCredit);
  const categoryOrder = (cat) => {
    const c = String(cat || "").toLowerCase();
    if (c === "tuition") return 1;
    if (c === "registration") return 2;
    if (c === "laboratory") return 3;
    return 4;
  };
  const orderedSchedules = [...matchingSchedules].sort(
    (a, b) => categoryOrder(a.category) - categoryOrder(b.category)
  );
  for (const sched of orderedSchedules) {
    const itemId = `schedule-${sched.id}`;
    const amountDue = normalizeMoney(sched.amount);
    const directPayments = verifiedPayments.filter((p) => p.feeItemId === itemId);
    let paid = normalizeMoney(
      directPayments.reduce((sum, p) => sum + normalizeMoney(p.amount), 0)
    );
    const remainingBeforeCredit = Math.max(0, amountDue - paid);
    if (remainingBeforeCredit > 0 && unallocatedConsolidatedCredit > 0 && isScheduleCompulsory(sched)) {
      const creditUsed = Math.min(remainingBeforeCredit, unallocatedConsolidatedCredit);
      paid = normalizeMoney(paid + creditUsed);
      unallocatedConsolidatedCredit = normalizeMoney(unallocatedConsolidatedCredit - creditUsed);
    }
    items.push({
      id: itemId,
      sourceType: "SCHEDULE",
      sourceId: sched.id,
      invoiceId: currentScopeConsolidated[0]?.id || consolidatedInvoices[0]?.id,
      title: sched.title,
      category: sched.category || "Tuition",
      session: sched.session || session,
      level: sched.level || studentLevel,
      isCompulsory: isScheduleCompulsory(sched),
      amountDue,
      amountPaid: Math.min(amountDue, paid),
      amountWaived: 0,
      balanceRemaining: 0,
      status: "UNPAID",
      lastPaymentRef: directPayments[directPayments.length - 1]?.reference,
      lastPaidAt: directPayments[directPayments.length - 1]?.paidAt
    });
  }
  const nonAcceptanceScheduleTotal = orderedSchedules.reduce(
    (sum, sched) => sum + normalizeMoney(sched.amount),
    0
  );
  const consolidatedAssessedTotal = currentScopeConsolidated.reduce(
    (sum, inv) => sum + normalizeMoney(inv.amount),
    0
  );
  if (unallocatedConsolidatedCredit > 0 && items[0]?.sourceType === "ACCEPTANCE" && items[0].amountPaid < items[0].amountDue && consolidatedAssessedTotal > nonAcceptanceScheduleTotal) {
    const accCredit = Math.min(
      items[0].amountDue - items[0].amountPaid,
      unallocatedConsolidatedCredit
    );
    items[0].amountPaid = normalizeMoney(items[0].amountPaid + accCredit);
    unallocatedConsolidatedCredit = normalizeMoney(unallocatedConsolidatedCredit - accCredit);
  }
  for (const inv of consolidatedInvoices) {
    if (currentScopeInvIds.has(inv.id)) continue;
    const invAmount = normalizeMoney(inv.amount);
    const invLevel = extractLevelFromTitle(inv.title) || studentLevel;
    const acceptanceSlice = inv.includesAcceptance ? Math.min(invAmount, accInfo.acceptanceAmount) : 0;
    const netAmountDue = Math.max(0, normalizeMoney(invAmount - acceptanceSlice));
    if (netAmountDue <= 0) continue;
    const directPayments = verifiedPayments.filter(
      (p) => !isAcceptancePayment(p) && (p.invoiceId === inv.id || p.feeItemId === `invoice-${inv.id}` || !p.invoiceId && !p.feeItemId && !isDocumentProcessingInvoice({ title: p.feeTitle }) && (!p.session || !inv.session || p.session === inv.session))
    );
    const acceptancePaidPortion = inv.includesAcceptance ? Math.min(acceptanceSlice, accInfo.paidAmount) : 0;
    const reconciledTotalPaid = normalizeMoney(inv.amountPaid);
    const netPaidFromInv = Math.max(0, normalizeMoney(reconciledTotalPaid - acceptancePaidPortion));
    const directVerifiedPaid = normalizeMoney(
      directPayments.reduce((s, p) => s + normalizeMoney(p.amount), 0)
    );
    let paid = Math.max(netPaidFromInv, directVerifiedPaid);
    if (inv.status === "PAID") {
      paid = Math.max(paid, netAmountDue);
    }
    paid = Math.min(netAmountDue, paid);
    items.push({
      id: `invoice-${inv.id}`,
      sourceType: "INVOICE",
      sourceId: inv.id,
      invoiceId: inv.id,
      title: inv.includesAcceptance ? `${inv.title} (Tuition & Session Levies)` : inv.title,
      category: "Consolidated Session Fees",
      session: inv.session || session,
      level: invLevel,
      dueDate: inv.dueDate,
      isCompulsory: isInvoiceCompulsory(inv),
      amountDue: netAmountDue,
      amountPaid: paid,
      amountWaived: 0,
      balanceRemaining: 0,
      status: "UNPAID",
      lastPaymentRef: directPayments[directPayments.length - 1]?.reference,
      lastPaidAt: directPayments[directPayments.length - 1]?.paidAt
    });
  }
  for (const inv of studentInvoices) {
    if (isConsolidatedGroupingInvoice(inv) || isAcceptanceTitleOrCategory(inv.title)) {
      continue;
    }
    const itemId = `invoice-${inv.id}`;
    const amountDue = normalizeMoney(inv.amount);
    const invPayments = verifiedPayments.filter(
      (p) => p.feeItemId === itemId || p.invoiceId === inv.id
    );
    const paymentsSum = normalizeMoney(
      invPayments.reduce((sum, p) => sum + normalizeMoney(p.amount), 0)
    );
    let paid = Math.max(normalizeMoney(inv.amountPaid), paymentsSum);
    if (inv.status === "PAID") {
      paid = Math.max(paid, amountDue);
    }
    paid = Math.min(amountDue, paid);
    const docType = inferDocumentTypeFromInvoice(inv);
    const isDocFee = isDocumentProcessingInvoice(inv);
    items.push({
      id: itemId,
      sourceType: "INVOICE",
      sourceId: inv.id,
      invoiceId: inv.id,
      title: inv.title,
      category: isDocFee ? "Document Processing" : "Invoice",
      session: inv.session || session,
      level: studentLevel,
      dueDate: inv.dueDate,
      isCompulsory: isInvoiceCompulsory(inv),
      isDocumentFee: isDocFee,
      documentType: docType,
      amountDue,
      amountPaid: paid,
      amountWaived: 0,
      balanceRemaining: 0,
      status: "UNPAID",
      lastPaymentRef: invPayments[invPayments.length - 1]?.reference,
      lastPaidAt: invPayments[invPayments.length - 1]?.paidAt
    });
  }
  const existingTitlesLower = new Set(
    items.map((it) => `${normalizeTextKey(it.title)}|${it.session}`)
  );
  for (const ob of state.studentFeeObligations || []) {
    if (!ob || ob.studentId !== student.id) continue;
    const obTitle = String(ob.feeNameSnapshot || ob.title || "Fee Obligation");
    const obSession = String(ob.session || session);
    const obKey = `${normalizeTextKey(obTitle)}|${obSession}`;
    if (existingTitlesLower.has(obKey)) continue;
    const amountDue = normalizeMoney(ob.amountDue);
    const amountPaid = Math.min(amountDue, normalizeMoney(ob.amountPaid));
    const isComp = String(ob.feeCategorySnapshot || "COMPULSORY").toUpperCase() === "COMPULSORY";
    items.push({
      id: `obligation-${ob.id}`,
      sourceType: "OBLIGATION",
      sourceId: ob.id,
      title: obTitle,
      category: isComp ? "Compulsory Fee" : "Optional Fee",
      session: obSession,
      level: ob.level || studentLevel,
      isCompulsory: isComp,
      amountDue,
      amountPaid,
      amountWaived: 0,
      balanceRemaining: 0,
      status: "UNPAID"
    });
  }
  for (const item of items) {
    const itemWaivers = activeWaivers.filter(
      (w) => w.feeItemId === item.id || item.invoiceId && w.feeItemId === `invoice-${item.invoiceId}` || item.sourceType === "OBLIGATION" && w.feeItemId === item.sourceId
    );
    const rawWaived = itemWaivers.reduce((sum, w) => sum + normalizeMoney(w.amount), 0);
    const maxWaivable = Math.max(0, normalizeMoney(item.amountDue - item.amountPaid));
    const waived = Math.min(maxWaivable, normalizeMoney(rawWaived));
    item.amountWaived = waived;
    item.waiverReason = itemWaivers.map((w) => w.reason).filter(Boolean).join("; ") || void 0;
    if (item.sourceType === "OBLIGATION") {
      const ob = (state.studentFeeObligations || []).find((o) => o.id === item.sourceId);
      const explicitBal = ob && ob.balance !== void 0 ? normalizeMoney(ob.balance) : item.amountDue - item.amountPaid;
      item.balanceRemaining = Math.max(0, normalizeMoney(Math.min(item.amountDue - item.amountPaid, explicitBal) - item.amountWaived));
    } else {
      item.balanceRemaining = Math.max(
        0,
        normalizeMoney(item.amountDue - item.amountPaid - item.amountWaived)
      );
    }
    if (item.balanceRemaining <= 0) {
      item.status = item.amountWaived > 0 && item.amountPaid <= 0 ? "WAIVED" : "PAID";
    } else if (item.amountPaid > 0 || item.amountWaived > 0) {
      item.status = "PARTIAL";
    } else {
      item.status = "UNPAID";
    }
  }
  const paidItems = items.filter((item) => item.balanceRemaining <= 0);
  const outstandingItems = items.filter((item) => item.balanceRemaining > 0);
  const outstandingCompulsoryItems = outstandingItems.filter((item) => item.isCompulsory);
  const sumBy = (arr, fn) => normalizeMoney(arr.reduce((sum, item) => sum + fn(item), 0));
  const compulsoryItems = items.filter((i) => i.isCompulsory);
  const totalOutstandingCompulsory = sumBy(compulsoryItems, (i) => i.balanceRemaining);
  const acceptanceItem = items.find((i) => i.sourceType === "ACCEPTANCE");
  const acceptanceFeePaid = Boolean(
    student.acceptanceFeePaid || acceptanceItem && acceptanceItem.balanceRemaining <= 0
  );
  const sortedPayments = [...verifiedPayments].sort(
    (a, b) => new Date(b.paidAt || 0).getTime() - new Date(a.paidAt || 0).getTime()
  );
  const pendingStudentPayments = [
    ...pendingPaymentsRaw.map((p) => ({
      id: String(p.id),
      reference: String(p.reference || p.id),
      invoiceId: p.invoiceId ? String(p.invoiceId) : void 0,
      feeItemId: p.feeItemId ? String(p.feeItemId) : void 0,
      title: String(p.feeTitle || "Pending Fee Payment"),
      amount: normalizeMoney(p.amount),
      channel: String(p.channel || "Gateway"),
      status: String(p.status || "PENDING"),
      createdAt: p.paidAt || p.createdAt
    })),
    ...(state.studentPayments || []).filter((p) => p.studentId === student.id && isPendingPayment(p)).map((p) => ({
      id: String(p.id),
      reference: String(p.reference || p.id),
      title: String(p.feeTitle || "Pending Obligation Payment"),
      amount: normalizeMoney(p.amount),
      channel: String(p.channel || "Gateway"),
      status: String(p.status || "PENDING"),
      createdAt: p.createdAt
    }))
  ];
  const totalPendingVerification = normalizeMoney(
    pendingStudentPayments.reduce((s, p) => s + p.amount, 0)
  );
  return {
    studentId: student.id,
    session,
    level: studentLevel,
    items,
    paidItems,
    outstandingItems,
    outstandingCompulsoryItems,
    totalApplicableAll: sumBy(items, (i) => i.amountDue),
    totalPaidAll: sumBy(items, (i) => i.amountPaid),
    totalWaivedAll: sumBy(items, (i) => i.amountWaived),
    totalOutstandingAll: sumBy(items, (i) => i.balanceRemaining),
    totalApplicableCompulsory: sumBy(compulsoryItems, (i) => i.amountDue),
    totalPaidCompulsory: sumBy(compulsoryItems, (i) => i.amountPaid),
    totalWaivedCompulsory: sumBy(compulsoryItems, (i) => i.amountWaived),
    totalOutstandingCompulsory,
    acceptanceFeePaid,
    idCardEligible: totalOutstandingCompulsory <= 0,
    payments: sortedPayments,
    pendingPayments: pendingStudentPayments,
    totalPendingVerification,
    waivers: activeWaivers,
    reconciliationNotes
  };
}
function evaluateDocumentPaymentGate(state, student, docType, catalogFeeResolution) {
  const summary = buildStudentFeeSummary(state, student);
  const expectedCode = docType === "TRANSCRIPT" ? "TRANSCRIPT_PROCESSING_FEE" : "FINAL_GRADUATION_CERTIFICATE_FEE";
  const resolution = catalogFeeResolution ?? {
    ok: false,
    errorCode: "DOCUMENT_FEE_NOT_RESOLVED",
    feeCode: expectedCode,
    message: `Authoritative Bursary Fee Catalog fee (${expectedCode}) could not be resolved.`
  };
  const studentInvoices = (state.invoices || []).filter(
    (inv) => inv.studentId === student.id && !inv.isSupersededDuplicate
  );
  const { activeInvoices } = partitionDeduplicatedInvoices(studentInvoices);
  const existingDocInvoice = activeInvoices.find(
    (inv) => isDocumentProcessingInvoice(inv) && inferDocumentTypeFromInvoice(inv) === docType
  ) || null;
  const existingDocFeeItem = existingDocInvoice ? summary.items.find((it) => it.invoiceId === existingDocInvoice.id || it.sourceId === existingDocInvoice.id) : void 0;
  let documentFeeStatus = "NOT_YET_ISSUED";
  let documentFeeAmount = resolution.ok ? normalizeMoney(resolution.amount) : null;
  let documentFeeCatalogItemId = resolution.ok ? resolution.feeCatalogItemId : null;
  let documentFeeName = resolution.ok ? resolution.feeName : null;
  let documentFeeSource = resolution.ok ? "BURSARY_FEE_CATALOG" : "UNAVAILABLE";
  const documentFeeError = resolution.ok ? null : resolution.message;
  const documentFeeErrorCode = resolution.ok ? null : resolution.errorCode;
  if (existingDocInvoice) {
    documentFeeAmount = normalizeMoney(existingDocInvoice.amount);
    documentFeeSource = "EXISTING_INVOICE_SNAPSHOT";
    if (existingDocInvoice.feeCatalogItemId) {
      documentFeeCatalogItemId = String(existingDocInvoice.feeCatalogItemId);
    }
    if (existingDocInvoice.feeNameSnapshot || existingDocInvoice.title) {
      documentFeeName = String(existingDocInvoice.feeNameSnapshot || existingDocInvoice.title);
    }
    if (existingDocFeeItem) {
      documentFeeStatus = existingDocFeeItem.status === "WAIVED" ? "PAID" : existingDocFeeItem.status;
    } else if (existingDocInvoice.status === "PAID") {
      documentFeeStatus = "PAID";
    } else if (normalizeMoney(existingDocInvoice.amountPaid) > 0) {
      documentFeeStatus = "PARTIAL";
    } else {
      documentFeeStatus = "UNPAID";
    }
  }
  const blockingItems = summary.outstandingCompulsoryItems.filter((item) => {
    if (item.isDocumentFee) {
      return false;
    }
    return item.balanceRemaining > 0;
  });
  const pendingVerificationItems = summary.pendingPayments.filter((p) => {
    if (!p.invoiceId) return true;
    const inv = studentInvoices.find((i) => i.id === p.invoiceId);
    if (!inv) return true;
    if (isDocumentProcessingInvoice(inv) && inferDocumentTypeFromInvoice(inv) !== docType) {
      return false;
    }
    return true;
  });
  const statusLines = [];
  const docLabel = docType === "TRANSCRIPT" ? "Transcript processing fee" : "Final certificate fee";
  if (existingDocInvoice && documentFeeAmount !== null) {
    statusLines.push(
      `${docLabel}: \u20A6${documentFeeAmount.toLocaleString("en-NG")} \u2013 ${documentFeeStatus}`
    );
  } else if (resolution.ok) {
    statusLines.push(
      `${docLabel} (${resolution.feeName} [${resolution.feeCode}]): \u20A6${resolution.amount.toLocaleString("en-NG")} (invoice issued upon generation)`
    );
  }
  if (!resolution.ok) {
    statusLines.push(`Document fee configuration error: ${resolution.message}`);
  }
  for (const item of blockingItems) {
    statusLines.push(
      `Outstanding applicable fee: ${item.title} (${item.session}) \u2013 \u20A6${item.balanceRemaining.toLocaleString("en-NG")}`
    );
  }
  for (const p of pendingVerificationItems) {
    statusLines.push(
      `Payment verification pending: ${p.title} (\u20A6${p.amount.toLocaleString("en-NG")} \xB7 Ref ${p.reference})`
    );
  }
  if (blockingItems.length === 0 && resolution.ok) {
    statusLines.push("No outstanding applicable general fees \u2013 Ready for issuance.");
  }
  return {
    eligible: blockingItems.length === 0 && resolution.ok,
    docType,
    blockingItems,
    pendingVerificationItems,
    existingDocumentInvoice: existingDocInvoice,
    documentFeeStatus,
    documentFeeAmount,
    documentFeeCode: resolution.feeCode || expectedCode,
    documentFeeCatalogItemId,
    documentFeeName,
    documentFeeSource,
    documentFeeError,
    documentFeeErrorCode,
    summary,
    statusLines
  };
}
function recordFeeItemPaymentEffects(state, student, item, amountToPay, channel, actorName) {
  const now = utcNowIso();
  const suffix = Math.floor(1e5 + Math.random() * 899999);
  const reference = `EDOCASTI-TX-${suffix}`;
  const providerReference = `${channel === "Interswitch" ? "ISW" : "RRR"}-${Math.floor(1e3 + Math.random() * 9e3)}-${suffix}`;
  if (!Array.isArray(state.payments)) state.payments = [];
  const payment = {
    id: `pay-${Date.now()}-${Math.floor(Math.random() * 1e3)}`,
    reference,
    invoiceId: item.invoiceId || "",
    feeItemId: item.id,
    feeTitle: item.title,
    studentId: student.id,
    amount: normalizeMoney(amountToPay),
    channel,
    status: "VERIFIED",
    providerReference,
    paidAt: now,
    verifiedBy: actorName
  };
  state.payments.push(payment);
  if (item.sourceType === "ACCEPTANCE") {
    student.acceptanceFeePaid = true;
    student.acceptancePaidAt = now;
    student.acceptancePaymentRef = reference;
    student.acceptanceFeeAmount = item.amountDue;
    const accInv = (state.invoices || []).find(
      (inv) => inv.studentId === student.id && isAcceptanceTitleOrCategory(inv.title)
    );
    if (accInv) {
      accInv.amountPaid = accInv.amount;
      accInv.status = "PAID";
    }
    for (const doc of state.issuedDocuments || []) {
      if (doc.studentId === student.id && doc.type === "FINAL_CERTIFICATE") {
        doc.acceptanceFeePaid = true;
        doc.isUnlocked = doc.paymentStatus === "PAID";
      }
    }
  } else if (item.sourceType === "INVOICE") {
    const inv = (state.invoices || []).find((i) => i.id === item.sourceId);
    if (inv) {
      inv.amountPaid = Math.min(
        normalizeMoney(inv.amount),
        normalizeMoney(Number(inv.amountPaid || 0) + amountToPay)
      );
      inv.status = inv.amountPaid >= inv.amount ? "PAID" : "PARTIAL";
    }
    for (const doc of state.issuedDocuments || []) {
      if (doc.invoiceId === item.sourceId) {
        doc.paymentStatus = inv?.status === "PAID" ? "PAID" : doc.paymentStatus;
        doc.isUnlocked = doc.paymentStatus === "PAID" && (doc.type !== "FINAL_CERTIFICATE" || Boolean(student.acceptanceFeePaid));
      }
    }
  } else if (item.sourceType === "OBLIGATION") {
    const ob = (state.studentFeeObligations || []).find((o) => o.id === item.sourceId);
    if (ob) {
      ob.amountPaid = Math.min(
        normalizeMoney(ob.amountDue),
        normalizeMoney(Number(ob.amountPaid || 0) + amountToPay)
      );
      ob.balance = Math.max(0, normalizeMoney(Number(ob.amountDue || 0) - ob.amountPaid));
      ob.status = ob.balance <= 0 ? "PAID" : "PARTIAL";
    }
  } else if (item.sourceType === "SCHEDULE" && item.invoiceId) {
    const inv = (state.invoices || []).find((i) => i.id === item.invoiceId);
    if (inv) {
      if (typeof inv.legacyCredit !== "number") {
        const taggedBefore = (state.payments || []).filter(
          (p) => p.id !== payment.id && p.status === "VERIFIED" && p.feeItemId && p.invoiceId === inv.id
        ).reduce((s, p) => s + normalizeMoney(p.amount), 0);
        inv.legacyCredit = Math.max(0, normalizeMoney(Number(inv.amountPaid || 0) - taggedBefore));
      }
      inv.amountPaid = Math.min(
        normalizeMoney(inv.amount),
        normalizeMoney(Number(inv.amountPaid || 0) + amountToPay)
      );
      inv.status = inv.amountPaid >= inv.amount ? "PAID" : "PARTIAL";
    }
  }
  return payment;
}
function payIndividualFeeItem(state, student, feeItemId, channel, actorName) {
  const before = buildStudentFeeSummary(state, student);
  const item = before.items.find((i) => i.id === feeItemId);
  if (!item) {
    const err = new Error("Selected fee item was not found for your account.");
    err.statusCode = 404;
    throw err;
  }
  if (item.balanceRemaining <= 0) {
    const err = new Error(`${item.title} has already been settled.`);
    err.statusCode = 409;
    throw err;
  }
  const payment = recordFeeItemPaymentEffects(
    state,
    student,
    item,
    item.balanceRemaining,
    channel,
    actorName
  );
  const summary = buildStudentFeeSummary(state, student);
  return { payment, summary, paidItem: item };
}
function payConsolidatedOutstanding(state, student, includeOptional, channel, actorName) {
  const before = buildStudentFeeSummary(state, student);
  const targetItems = includeOptional ? before.outstandingItems : before.outstandingCompulsoryItems;
  if (targetItems.length === 0) {
    const err = new Error("There are no outstanding fees remaining to pay.");
    err.statusCode = 409;
    throw err;
  }
  const payments = [];
  for (const item of targetItems) {
    if (item.balanceRemaining <= 0) continue;
    const p = recordFeeItemPaymentEffects(
      state,
      student,
      item,
      item.balanceRemaining,
      channel,
      actorName
    );
    payments.push(p);
  }
  const summary = buildStudentFeeSummary(state, student);
  const totalPaidNow = normalizeMoney(
    payments.reduce((sum, p) => sum + normalizeMoney(p.amount), 0)
  );
  return { payments, totalPaidNow, paidItemCount: payments.length, summary };
}
function syncFeeWaiverCollection(state) {
  if (!Array.isArray(state.feeWaivers)) {
    state.feeWaivers = [];
  }
  return state.feeWaivers;
}

// server/services/demoData.ts
var MANIFEST_KEY = "demoSeedManifest";
function assertDemoControlsEnabled() {
  if (process.env.EDOCASTI_DISABLE_DEMO_CONTROLS === "true") {
    throw new Error("Demo data controls have been disabled in this environment.");
  }
}
function stableSnapshot(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableSnapshot(item)).join(",")}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableSnapshot(value[k])}`).join(",")}}`;
}
function getDemoSeedStatus() {
  assertDemoControlsEnabled();
  const state = db.getState();
  const manifest = state[MANIFEST_KEY];
  const conflicts = [];
  for (const change of manifest?.changes || []) {
    const col = change.collection;
    const recId = change.id;
    const current = (state[col] || []).find((r) => r.id === recId);
    if (!current) {
      conflicts.push({ collection: col, id: recId, issue: "missing", changedFields: [] });
      continue;
    }
    if (stableSnapshot(current) === stableSnapshot(change.after)) {
      continue;
    }
    const afterDict = change.after || {};
    const keys = Array.from(/* @__PURE__ */ new Set([...Object.keys(afterDict), ...Object.keys(current)])).sort();
    const changedFields = keys.filter(
      (k) => stableSnapshot(current[k]) !== stableSnapshot(afterDict[k])
    );
    conflicts.push({ collection: col, id: recId, issue: "changed", changedFields });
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
      invoices: (state.invoices || []).length
    }
  };
}
function seedDemoAcademicData(actor) {
  assertDemoControlsEnabled();
  const state = db.getState();
  if (state[MANIFEST_KEY]) {
    throw new Error("Demo data is already seeded. Unseed it before running Seed again.");
  }
  const users = state.users || [];
  const hod = users.find((u) => u.id === "usr-hod-agric" && u.role === "HOD");
  const lecturer = users.find((u) => u.id === "usr-lecturer-agric" && u.role === "LECTURER");
  const studentUser = users.find((u) => u.id === "usr-student-1" && u.role === "STUDENT");
  const examOfficer = users.find((u) => u.id === "usr-examofficer" && u.role === "EXAM_OFFICER");
  if (!hod || !lecturer || !studentUser || !examOfficer) {
    throw new Error(
      "Required demo user accounts are missing. Restore the standard HOD, Lecturer, Student and Exam Officer accounts first."
    );
  }
  if (hod.departmentId !== "dept-agric" || lecturer.departmentId !== "dept-agric") {
    throw new Error(
      "The HOD and Lecturer demo accounts are not linked to the expected Agriculture department. No records were changed."
    );
  }
  const courseIds = Array.from(
    { length: 8 },
    (_, idx) => idx === 0 ? "demo-e2e-course-agric" : `demo-e2e-course-agric-${String(idx + 1).padStart(2, "0")}`
  );
  const existingDept = (state.departments || []).find((d) => d.id === "dept-agric");
  const idsToCheck = [
    ...existingDept ? [] : ["dept-agric"],
    "demo-e2e-programme-agric",
    ...courseIds,
    "demo-e2e-student-agric",
    "demo-e2e-registration-agric",
    "demo-e2e-result-agric"
  ];
  const preservedStudent = (state.students || []).find((r) => r.id === "demo-e2e-student-agric");
  if (preservedStudent && preservedStudent.userId !== studentUser.id) {
    throw new Error("The existing demo student record is linked to a different account. Refusing to overwrite it.");
  }
  const existingIds = /* @__PURE__ */ new Set([
    ...(state.departments || []).map((r) => r.id),
    ...(state.programmes || []).map((r) => r.id),
    ...(state.courses || []).map((r) => r.id),
    ...(state.students || []).filter((r) => r.id !== "demo-e2e-student-agric").map((r) => r.id),
    ...(state.registrations || []).map((r) => r.id),
    ...(state.results || []).map((r) => r.id)
  ]);
  if (idsToCheck.some((id) => existingIds.has(id))) {
    throw new Error(
      "A demo seed identifier already exists without a matching seed manifest. Refusing to overwrite existing data."
    );
  }
  const changes = [];
  const add = (collection, record) => {
    if (!Array.isArray(state[collection])) state[collection] = [];
    state[collection].push(record);
    changes.push({
      collection,
      id: record.id,
      before: null,
      after: JSON.parse(JSON.stringify(record))
    });
  };
  const now = utcNowIso();
  const department = existingDept || {
    id: "dept-agric",
    code: "E2E-AGRIC",
    name: "[DEMO] Agriculture Department",
    hodId: hod.id
  };
  const programme = {
    id: "demo-e2e-programme-agric",
    departmentId: department.id,
    code: "E2E-NDAG",
    name: "[DEMO] National Diploma in Agriculture",
    qualification: "ND",
    semester: "First Semester",
    durationYears: 2,
    description: "Automated staging workflow test programme.",
    requirements: []
  };
  const courseSpecs = [
    { code: "E2E-AGR101", title: "[DEMO] Introduction to Agriculture", creditUnits: 2 },
    { code: "E2E-AGR103", title: "[DEMO] Principles of Crop Production", creditUnits: 2 },
    { code: "E2E-AGR105", title: "[DEMO] Principles of Animal Production", creditUnits: 2 },
    { code: "E2E-AGR107", title: "[DEMO] Soil Science Fundamentals", creditUnits: 2 },
    { code: "E2E-AGR109", title: "[DEMO] Agricultural Economics", creditUnits: 2 },
    { code: "E2E-AGR111", title: "[DEMO] Farm Power and Machinery", creditUnits: 2 },
    { code: "E2E-AGR113", title: "[DEMO] Agricultural Extension", creditUnits: 2 },
    { code: "E2E-AGR115", title: "[DEMO] Basic Farm Management", creditUnits: 2 }
  ];
  const courses = courseSpecs.map((spec, idx) => ({
    id: courseIds[idx],
    departmentId: department.id,
    programmeId: programme.id,
    code: spec.code,
    title: spec.title,
    creditUnits: spec.creditUnits,
    level: "ND I",
    semester: "First Semester",
    lecturerId: lecturer.id,
    lecturerName: lecturer.fullName,
    isCompulsory: true
  }));
  const course = courses[0];
  const currentSession = state.settings?.currentSession || "2025/2026";
  const student = preservedStudent || {
    id: "demo-e2e-student-agric",
    matricNumber: "E2E/ND/2026/001",
    userId: studentUser.id,
    programmeId: programme.id,
    departmentId: department.id,
    level: "ND I",
    sessionAdmitted: currentSession,
    academicStatus: "Good Standing",
    progressionStage: "ND_I",
    progressionStatus: "ACTIVE",
    extensionYear: 0,
    gender: "Not specified",
    dob: "2000-01-01",
    emergencyContact: "Staging demo only",
    nextOfKin: "Staging demo only",
    cgpa: 0,
    totalCreditsEarned: 0,
    acceptanceFeePaid: false,
    acceptanceFeeAmount: 15e3
  };
  const registration = {
    id: "demo-e2e-registration-agric",
    studentId: student.id,
    session: currentSession,
    semester: "First Semester",
    level: "ND I",
    courseIds: courses.map((c) => c.id),
    totalCredits: courses.reduce((sum, c) => sum + c.creditUnits, 0),
    status: "SUBMITTED",
    createdAt: now
  };
  const result = {
    id: "demo-e2e-result-agric",
    courseId: course.id,
    studentId: student.id,
    matricNumber: student.matricNumber,
    studentName: studentUser.fullName,
    session: registration.session,
    semester: registration.semester,
    caScore: 24,
    examScore: 56,
    totalScore: 80,
    grade: "A",
    gradePoint: 5,
    status: "SUBMITTED",
    submittedBy: `${lecturer.fullName} (${lecturer.role})`
  };
  if (!existingDept) add("departments", department);
  add("programmes", programme);
  for (const item of courses) add("courses", item);
  if (!preservedStudent) add("students", student);
  add("registrations", registration);
  add("results", result);
  const examOfficerBefore = JSON.parse(JSON.stringify(examOfficer));
  examOfficer.departmentId = department.id;
  changes.push({
    collection: "users",
    id: examOfficer.id,
    before: examOfficerBefore,
    after: JSON.parse(JSON.stringify(examOfficer))
  });
  state[MANIFEST_KEY] = { version: 1, createdAt: now, changes };
  db.saveState();
  db.logAudit({
    userId: actor.id,
    userEmail: actor.email,
    action: "STAGING_DEMO_DATA_SEEDED",
    resource: "STAGING_DEMO_DATA",
    details: { recordCount: changes.length, ids: changes.map((c) => c.id) }
  });
  return { success: true, message: "Demo academic workflow data created.", recordCount: changes.length };
}
function unseedDemoAcademicData(actor) {
  assertDemoControlsEnabled();
  const state = db.getState();
  const manifest = state[MANIFEST_KEY];
  if (!manifest) {
    throw new Error("No tracked demo data is currently seeded.");
  }
  for (const change of manifest.changes || []) {
    const current = (state[change.collection] || []).find((r) => r.id === change.id);
    if (!current || stableSnapshot(current) !== stableSnapshot(change.after)) {
      throw new Error(
        "Unseed stopped safely: one or more seeded records have been edited or removed. No records were deleted. Review the demo records before trying again."
      );
    }
  }
  for (const change of [...manifest.changes || []].reverse()) {
    const records = state[change.collection] || [];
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
    action: "STAGING_DEMO_DATA_UNSEEDED",
    resource: "STAGING_DEMO_DATA",
    details: {
      recordCount: (manifest.changes || []).length,
      ids: (manifest.changes || []).map((c) => c.id)
    }
  });
  return {
    success: true,
    message: "Tracked demo data removed; pre-existing account settings restored.",
    recordCount: (manifest.changes || []).length
  };
}
function preserveEditedDemoStudentAndClean(actor) {
  assertDemoControlsEnabled();
  const state = db.getState();
  const manifest = state[MANIFEST_KEY];
  if (!manifest) {
    throw new Error("No tracked demo data is currently seeded.");
  }
  const studentChange = (manifest.changes || []).find(
    (c) => c.collection === "students" && c.id === "demo-e2e-student-agric"
  );
  if (!studentChange || studentChange.before !== null) {
    throw new Error("The tracked demo student is not in the expected seed-created state. No records were changed.");
  }
  const currentStudent = (state.students || []).find((r) => r.id === studentChange.id);
  if (!currentStudent || currentStudent.userId !== "usr-student-1") {
    throw new Error("The demo student record is missing or linked to an unexpected account. No records were changed.");
  }
  const currentWithoutPhoto = { ...currentStudent };
  const originalWithoutPhoto = { ...studentChange.after };
  delete currentWithoutPhoto.photoUrl;
  delete originalWithoutPhoto.photoUrl;
  if (stableSnapshot(currentWithoutPhoto) !== stableSnapshot(originalWithoutPhoto)) {
    throw new Error("The demo student has changes beyond photoUrl. No records were changed.");
  }
  for (const change of manifest.changes || []) {
    if (change === studentChange) continue;
    const current = (state[change.collection] || []).find((r) => r.id === change.id);
    if (!current || stableSnapshot(current) !== stableSnapshot(change.after)) {
      throw new Error(
        "Other seeded records have also changed or are missing. No records were changed; review the conflict report first."
      );
    }
  }
  for (const change of [...manifest.changes || []].reverse()) {
    if (change === studentChange) continue;
    const records = state[change.collection] || [];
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
    action: "STAGING_DEMO_DATA_CLEANED_PRESERVING_STUDENT",
    resource: "STAGING_DEMO_DATA",
    details: {
      preservedStudentId: studentChange.id,
      preservedField: "photoUrl",
      removedChangeCount: removedCount
    }
  });
  return {
    success: true,
    message: "Unchanged demo records were removed. The edited student record and photo were preserved; Seed can now recreate the academic workflow around that student.",
    recordCount: removedCount,
    preservedStudentId: studentChange.id
  };
}
function emptyDatabaseExceptUsers(actor) {
  assertDemoControlsEnabled();
  const state = db.getState();
  const keysToClear = [
    "departments",
    "programmes",
    "courses",
    "applications",
    "students",
    "registrations",
    "results",
    "feeSchedules",
    "invoices",
    "payments",
    "attendance",
    "supportTickets",
    "progressionHistory",
    "issuedDocuments"
  ];
  const removedCounts = {};
  for (const k of keysToClear) {
    removedCounts[k] = (state[k] || []).length;
  }
  for (const k of [
    ...keysToClear,
    "feeCatalogItems",
    "programFeeSchedules",
    "programFeeScheduleItems",
    "studentFeeObligations",
    "studentPayments",
    "studentPaymentAllocations"
  ]) {
    state[k] = [];
  }
  delete state[MANIFEST_KEY];
  db.saveState();
  db.logAudit({
    userId: actor.id,
    userEmail: actor.email,
    action: "DATABASE_EMPTIED_EXCEPT_USERS",
    resource: "DATABASE",
    details: {
      preservedUsersCount: (state.users || []).length,
      removedCounts
    }
  });
  const totalRemoved = Object.values(removedCounts).reduce((a, b) => a + b, 0);
  return {
    success: true,
    message: `Database emptied (${totalRemoved} records removed). ${(state.users || []).length} user account(s) preserved.`,
    preservedUsersCount: (state.users || []).length,
    recordCount: totalRemoved
  };
}
function reseedDatabaseDefaultsPreservingUsers(actor) {
  assertDemoControlsEnabled();
  const state = db.getState();
  const fresh = db.generateSeedData();
  if (!Array.isArray(state.users)) state.users = [];
  const preservedIds = new Set(state.users.map((u) => u.id));
  for (const defaultUser of fresh.users) {
    if (!preservedIds.has(defaultUser.id)) {
      state.users.push(defaultUser);
    }
  }
  for (const k of [
    "departments",
    "programmes",
    "courses",
    "applications",
    "students",
    "registrations",
    "results",
    "feeSchedules",
    "invoices",
    "payments",
    "attendance",
    "supportTickets",
    "progressionHistory",
    "issuedDocuments",
    "feeCatalogItems",
    "programFeeSchedules",
    "programFeeScheduleItems",
    "studentFeeObligations",
    "studentPayments",
    "studentPaymentAllocations"
  ]) {
    state[k] = fresh[k] ?? [];
  }
  delete state[MANIFEST_KEY];
  db.saveState();
  db.logAudit({
    userId: actor.id,
    userEmail: actor.email,
    action: "DATABASE_RESEEDED_PRESERVING_USERS",
    resource: "DATABASE",
    details: {
      preservedUsersCount: state.users.length,
      departments: state.departments.length,
      programmes: state.programmes.length,
      courses: state.courses.length,
      students: state.students.length
    }
  });
  return {
    success: true,
    message: `Full default portal data reseeded cleanly while preserving ${state.users.length} user account(s).`,
    recordCount: state.departments.length + state.programmes.length + state.courses.length + state.students.length
  };
}
function seedGeneralAgricDepartmentAndProgramme(actor) {
  const state = db.getState();
  if (!Array.isArray(state.departments)) state.departments = [];
  if (!Array.isArray(state.programmes)) state.programmes = [];
  if (!Array.isArray(state.courses)) state.courses = [];
  const targetDeptCode = "ECASTI-GA";
  const targetDeptName = "General Agriculture";
  const targetDeptDesc = "Agricultutral Technology is an aspect of Agriculture that deals with all aspect of agriculture.";
  let dept = state.departments.find(
    (d) => String(d.code || "").trim().toUpperCase() === targetDeptCode
  );
  let deptStatus = "Already Exists";
  if (!dept) {
    dept = {
      id: "dept-ecasti-ga",
      code: targetDeptCode,
      name: targetDeptName,
      description: targetDeptDesc
    };
    state.departments.push(dept);
    deptStatus = "Created";
  } else if (!dept.description) {
    dept.description = targetDeptDesc;
  }
  const targetProgCode = "ECASTI-AT";
  const targetProgName = "Agricultutral Technology";
  const targetProgDesc = "Agricultutral Technology is an aspect of Agriculture that deals with agricultural products enhancement.";
  let prog = state.programmes.find(
    (p) => String(p.code || "").trim().toUpperCase() === targetProgCode
  );
  let progStatus = "Already Exists";
  if (!prog) {
    prog = {
      id: "prog-ecasti-at",
      departmentId: dept.id,
      code: targetProgCode,
      name: targetProgName,
      qualification: "ND",
      durationYears: 2,
      description: targetProgDesc,
      requirements: [
        "5 O-level credits including English Language, Mathematics, Agricultural Science or Biology, Chemistry, and one other relevant science subject"
      ]
    };
    state.programmes.push(prog);
    progStatus = "Created";
  } else {
    if (!prog.departmentId) prog.departmentId = dept.id;
    if (!prog.description) prog.description = targetProgDesc;
  }
  const courseSpecs = [
    // ND I First Semester
    { code: "ECASTI-AT-NDI-FS-01", title: "ND I First Simester Course 1", level: "ND I", semester: "First Semester" },
    { code: "ECASTI-AT-NDI-FS-02", title: "ND I First Simester Course 2", level: "ND I", semester: "First Semester" },
    { code: "ECASTI-AT-NDI-FS-03", title: "ND I First Simester Course 3", level: "ND I", semester: "First Semester" },
    // ND I Second Semester
    { code: "ECASTI-AT-NDI-SS-01", title: "ND I Second Simester Course 1", level: "ND I", semester: "Second Semester" },
    { code: "ECASTI-AT-NDI-SS-02", title: "ND I Second Simester Course 2", level: "ND I", semester: "Second Semester" },
    { code: "ECASTI-AT-NDI-SS-03", title: "ND I Second Simester Course 3", level: "ND I", semester: "Second Semester" },
    // ND II First Semester
    { code: "ECASTI-AT-NDII-FS-01", title: "ND II First Simester Course 1", level: "ND II", semester: "First Semester" },
    { code: "ECASTI-AT-NDII-FS-02", title: "ND II First Simester Course 2", level: "ND II", semester: "First Semester" },
    { code: "ECASTI-AT-NDII-FS-03", title: "ND II First Simister Course 3", level: "ND II", semester: "First Semester" },
    // ND II Second Semester
    { code: "ECASTI-AT-NDII-SS-01", title: "ND II Second Simester Course 1", level: "ND II", semester: "Second Semester" },
    { code: "ECASTI-AT-NDII-SS-02", title: "ND II Second Simester Course 2", level: "ND II", semester: "Second Semester" },
    { code: "ECASTI-AT-NDII-SS-03", title: "ND II Second Simester Course 3", level: "ND II", semester: "Second Semester" }
  ];
  const seededCourses = [];
  for (const spec of courseSpecs) {
    const existing = state.courses.find(
      (c) => String(c.code || "").trim().toUpperCase() === spec.code.toUpperCase()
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
        lecturerName: "Unassigned (Pending HOD Allocation)",
        isCompulsory: true
      };
      state.courses.push(record);
      seededCourses.push({
        id: record.id,
        code: record.code,
        title: record.title,
        level: spec.level,
        semester: spec.semester,
        creditUnits: record.creditUnits,
        status: "Created"
      });
    } else {
      seededCourses.push({
        id: existing.id,
        code: existing.code,
        title: existing.title,
        level: existing.level || spec.level,
        semester: existing.semester || spec.semester,
        creditUnits: Number(existing.creditUnits ?? 3),
        status: "Already Exists"
      });
    }
  }
  db.saveState();
  db.logAudit({
    userId: actor.id,
    userEmail: actor.email,
    action: "SEED_GENERAL_AGRIC_COMPLETED",
    resource: "ACADEMIC_CATALOGUE",
    details: {
      departmentCode: dept.code,
      departmentStatus: deptStatus,
      programmeCode: prog.code,
      programmeStatus: progStatus,
      totalCourses: seededCourses.length,
      createdCourses: seededCourses.filter((c) => c.status === "Created").length,
      existingCourses: seededCourses.filter((c) => c.status === "Already Exists").length
    }
  });
  const groupKeys = [
    { level: "ND I", semester: "First Semester" },
    { level: "ND I", semester: "Second Semester" },
    { level: "ND II", semester: "First Semester" },
    { level: "ND II", semester: "Second Semester" }
  ];
  const coursesByGroup = groupKeys.map((g) => ({
    level: g.level,
    semester: g.semester,
    courses: seededCourses.filter((c) => c.level === g.level && c.semester === g.semester)
  }));
  const createdCoursesCount = seededCourses.filter((c) => c.status === "Created").length;
  const existingCoursesCount = seededCourses.filter((c) => c.status === "Already Exists").length;
  return {
    success: true,
    message: createdCoursesCount === 0 && deptStatus === "Already Exists" && progStatus === "Already Exists" ? "Verified General Agriculture department, Agricultural Technology programme, and all 12 ND courses (already up to date)." : `Seed completed: General Agriculture (${deptStatus}), Agricultural Technology (${progStatus}), ${createdCoursesCount} course(s) created, ${existingCoursesCount} already existed.`,
    department: {
      id: dept.id,
      code: dept.code,
      name: dept.name,
      status: deptStatus
    },
    programme: {
      id: prog.id,
      code: prog.code,
      name: prog.name,
      qualification: prog.qualification || "ND",
      durationYears: Number(prog.durationYears || 2),
      departmentId: prog.departmentId,
      status: progStatus
    },
    courses: seededCourses,
    coursesByGroup,
    totalCourses: seededCourses.length,
    createdCoursesCount,
    existingCoursesCount
  };
}

// server/services/progression.ts
import crypto4 from "node:crypto";
var ND_PASS_MARK = 40;
var MAX_SOURCE_AGE_SECONDS = 24 * 60 * 60;
function computeHonoursClassFromCgpa(cgpa) {
  if (cgpa >= 3.5) return "Distinction";
  if (cgpa >= 3) return "Upper Credit";
  if (cgpa >= 2.5) return "Lower Credit";
  if (cgpa >= 2) return "Pass";
  return "Third Class";
}
function normalizeNdCourseLevel(raw) {
  const clean = String(raw || "").trim().toUpperCase().replace(/\s+/g, " ");
  if (clean === "BASIC I" || clean === "BASIC 1" || clean === "BASIC_I" || clean === "BASIC") return "Basic I";
  if (clean === "ND I" || clean === "ND 1" || clean === "ND_I" || clean === "ND1") return "ND I";
  if (clean === "ND II" || clean === "ND 2" || clean === "ND_II" || clean === "ND2") return "ND II";
  if (clean === "HND I" || clean === "HND 1" || clean === "HND_I" || clean === "HND1") return "HND I";
  if (clean === "HND II" || clean === "HND 2" || clean === "HND_II" || clean === "HND2") return "HND II";
  return String(raw || "").trim();
}
function resolveStudentCurrentStage(student) {
  const rawStage = String(student.progressionStage || "").trim().toUpperCase();
  const rawStatus = String(student.progressionStatus || "").trim().toUpperCase();
  if (rawStage === "GRADUATED" || rawStatus === "GRADUATED" || student.academicStatus === "Graduated") {
    return "GRADUATED";
  }
  if (rawStage === "EXTENSION_1" || rawStage === "EXTENSION_2" || rawStage === "EXTENSION_3") {
    return rawStage;
  }
  if (rawStage === "BASIC_I" || rawStage === "BASIC I") return "BASIC_I";
  if (rawStage === "HND_II" || rawStage === "HND II" || rawStage === "HND 2") return "HND_II";
  if (rawStage === "HND_I" || rawStage === "HND I" || rawStage === "HND 1") return "HND_I";
  if (rawStage === "ND_II" || rawStage === "ND II" || rawStage === "ND 2") return "ND_II";
  if (rawStage === "ND_I" || rawStage === "ND I" || rawStage === "ND 1") return "ND_I";
  const normLevel = normalizeNdCourseLevel(student.level);
  if (/EXT\.?\s*YEAR/i.test(String(student.level || ""))) {
    const extNum = Number(student.extensionYear || 0);
    if (extNum >= 1 && extNum <= 3) return `EXTENSION_${extNum}`;
    return normLevel.startsWith("HND") ? "HND_II" : "ND_II";
  }
  if (normLevel === "Basic I") return "BASIC_I";
  if (normLevel === "HND II") return "HND_II";
  if (normLevel === "HND I") return "HND_I";
  if (normLevel === "ND II") return "ND_II";
  return "ND_I";
}
function evaluateCourseResults(results, passMark) {
  const published = results.filter((r) => r.status === "PUBLISHED").sort(
    (a, b) => `${b.session || ""}|${b.semester || ""}`.localeCompare(`${a.session || ""}|${a.semester || ""}`)
  );
  const passing = published.find((r) => Number.isFinite(Number(r.totalScore)) && Number(r.totalScore) >= passMark);
  if (passing) {
    const out = {
      status: "PASSED",
      publishedScore: Number(passing.totalScore)
    };
    if (passing.grade !== void 0 && passing.grade !== null) {
      out.publishedGrade = passing.grade;
    }
    return out;
  }
  if (published.length > 0) {
    const latest = published[0];
    const out = {
      status: "FAILED",
      publishedScore: Number(latest.totalScore)
    };
    if (latest.grade !== void 0 && latest.grade !== null) {
      out.publishedGrade = latest.grade;
    }
    return out;
  }
  return { status: results.length > 0 ? "UNPUBLISHED_RESULT" : "MISSING_RESULT" };
}
function evaluateNdGraduationEligibility(state, studentId) {
  const student = (state.students || []).find((s) => s.id === studentId);
  if (!student) {
    throw new Error("Student record not found.");
  }
  const programmeObj = (state.programmes || []).find((p) => p.id === student.programmeId);
  const certLevel = programmeObj?.certificationLevel || (programmeObj?.qualification === "HND" ? "HND" : programmeObj?.qualification === "Basic" || programmeObj?.qualification === "Certificate" ? "Basic" : "ND");
  const stageLevels = certLevel === "Basic" ? /* @__PURE__ */ new Set(["Basic I"]) : certLevel === "HND" ? /* @__PURE__ */ new Set(["HND I", "HND II"]) : /* @__PURE__ */ new Set(["ND I", "ND II"]);
  const requiredCourses = (state.courses || []).filter(
    (c) => c.programmeId === student.programmeId && c.isCompulsory === true && stageLevels.has(normalizeNdCourseLevel(c.level))
  );
  const unmappedCompulsory = (state.courses || []).filter(
    (c) => !c.programmeId && c.departmentId === student.departmentId && c.isCompulsory === true && stageLevels.has(normalizeNdCourseLevel(c.level))
  );
  const warnings = [];
  if (requiredCourses.length === 0) {
    warnings.push(
      `No compulsory ${certLevel} courses are explicitly assigned to this programme. Graduation eligibility cannot be confirmed.`
    );
  }
  if (unmappedCompulsory.length > 0) {
    warnings.push(
      `${unmappedCompulsory.length} compulsory ${certLevel} course(s) in the student's department are not assigned to a programme. Review course configuration.`
    );
  }
  const describeUnpublishedWorkflow = (result) => {
    const st = String(result.status || "SUBMITTED");
    if (st === "SUBMITTED") return "Scores submitted by lecturer \u2014 awaiting HOD review";
    if (st === "HOD_APPROVED") return "Approved by HOD \u2014 awaiting Exam Officer moderation & publication";
    if (st === "RETURNED_FOR_CORRECTION") return "Returned to lecturer for correction \u2014 awaiting resubmission";
    if (st === "REJECTED") return "Rejected during review \u2014 awaiting lecturer resubmission";
    if (st === "DRAFT") return "Draft score saved \u2014 not yet submitted by lecturer";
    return "Awaiting official result publication";
  };
  const allResults = state.results || [];
  const coursesChecks = requiredCourses.map((course) => {
    const normLevel = normalizeNdCourseLevel(course.level);
    const courseResults = allResults.filter((r) => r.studentId === studentId && r.courseId === course.id);
    const published = courseResults.filter((r) => r.status === "PUBLISHED").sort(
      (a, b) => `${b.session || ""}|${b.semester || ""}`.localeCompare(`${a.session || ""}|${a.semester || ""}`)
    );
    const passing = published.find((r) => Number(r.totalScore || 0) >= ND_PASS_MARK);
    if (passing) {
      return {
        courseId: course.id,
        code: course.code,
        title: course.title,
        level: normLevel,
        semester: course.semester,
        status: "PASSED",
        latestResultStatus: "PUBLISHED",
        statusDescription: `Passed (${passing.grade || "Pass"})`,
        publishedScore: Number(passing.totalScore),
        publishedGrade: passing.grade
      };
    }
    const latestPublished = published[0];
    if (latestPublished) {
      return {
        courseId: course.id,
        code: course.code,
        title: course.title,
        level: normLevel,
        semester: course.semester,
        status: "FAILED",
        latestResultStatus: "PUBLISHED",
        statusDescription: `Published score ${Number(latestPublished.totalScore)} (${latestPublished.grade || "F"}) is below ${ND_PASS_MARK}% pass mark`,
        publishedScore: Number(latestPublished.totalScore),
        publishedGrade: latestPublished.grade
      };
    }
    if (courseResults.length > 0) {
      const sortedAny = [...courseResults].sort(
        (a, b) => String(b.submittedAt || b.session || "").localeCompare(String(a.submittedAt || a.session || ""))
      );
      const latestAny = sortedAny[0];
      return {
        courseId: course.id,
        code: course.code,
        title: course.title,
        level: normLevel,
        semester: course.semester,
        status: "UNPUBLISHED_RESULT",
        latestResultStatus: String(latestAny.status || "SUBMITTED"),
        latestSession: latestAny.session || null,
        latestSemester: latestAny.semester || course.semester,
        statusDescription: describeUnpublishedWorkflow(latestAny)
      };
    }
    return {
      courseId: course.id,
      code: course.code,
      title: course.title,
      level: normLevel,
      semester: course.semester,
      status: "MISSING_RESULT",
      latestResultStatus: null,
      statusDescription: "No published or submitted result on record yet"
    };
  });
  const passedCount = coursesChecks.filter((c) => c.status === "PASSED").length;
  const failedCount = coursesChecks.filter((c) => c.status === "FAILED").length;
  const missingCount = coursesChecks.filter((c) => c.status === "MISSING_RESULT").length;
  const unpublishedCount = coursesChecks.filter((c) => c.status === "UNPUBLISHED_RESULT").length;
  const outstandingCount = coursesChecks.length - passedCount;
  const nd1Courses = coursesChecks.filter((c) => c.level === "ND I");
  const nd2Courses = coursesChecks.filter((c) => c.level === "ND II");
  const nd1Total = nd1Courses.length;
  const nd1Passed = nd1Courses.filter((c) => c.status === "PASSED").length;
  const nd2Total = nd2Courses.length;
  const nd2Passed = nd2Courses.filter((c) => c.status === "PASSED").length;
  const currentStage = resolveStudentCurrentStage(student);
  const progressionStatus = student.progressionStatus || (currentStage === "GRADUATED" ? "GRADUATED" : currentStage.startsWith("EXTENSION_") ? "EXTENSION" : "ACTIVE");
  let extensionYear = student.extensionYear;
  if (extensionYear === void 0 || extensionYear === null) {
    extensionYear = currentStage === "EXTENSION_1" ? 1 : currentStage === "EXTENSION_2" ? 2 : currentStage === "EXTENSION_3" ? 3 : 0;
  }
  const configurationValid = requiredCourses.length > 0 && unmappedCompulsory.length === 0;
  const preliminaryEligible = configurationValid && outstandingCount === 0;
  const isFirstYearOfTwoYear = currentStage === "ND_I" || currentStage === "HND_I";
  const atFinalStage = !isFirstYearOfTwoYear;
  const eligible = preliminaryEligible && atFinalStage && progressionStatus !== "WITHDRAWN";
  if (isFirstYearOfTwoYear) {
    warnings.push(`Student is currently in ${certLevel} I. Graduation evaluation occurs from ${certLevel} II onward.`);
  } else if (outstandingCount > 0 && currentStage === "EXTENSION_3") {
    warnings.push(
      `Student has reached 3 extension years with ${outstandingCount} outstanding compulsory course(s). Advancing this session will graduate the student with Third Class.`
    );
  } else if (outstandingCount > 0) {
    warnings.push(
      `${outstandingCount} compulsory ND I/ND II course(s) are still outstanding. Student will enter Extension until all compulsory courses are passed (up to 3 years, then Third Class).`
    );
  }
  const outstandingRequirements = coursesChecks.filter((c) => c.status !== "PASSED").map((c) => ({
    courseId: c.courseId,
    code: c.code,
    title: c.title,
    level: c.level,
    semester: c.semester,
    status: c.status,
    reasonCategory: c.status,
    latestResultStatus: c.latestResultStatus,
    statusDescription: c.statusDescription
  }));
  const requirementsChecklist = [
    {
      key: "nd1_compulsory",
      label: "ND I Compulsory Courses Passed",
      met: nd1Total > 0 && nd1Passed === nd1Total,
      detail: nd1Total > 0 ? `${nd1Passed} of ${nd1Total} passed` : "No ND I compulsory courses mapped"
    },
    {
      key: "nd2_compulsory",
      label: "ND II Compulsory Courses Passed",
      met: nd2Total > 0 && nd2Passed === nd2Total,
      detail: nd2Total > 0 ? `${nd2Passed} of ${nd2Total} passed` : "No ND II compulsory courses mapped"
    },
    {
      key: "results_published",
      label: "All Compulsory Results Published",
      met: missingCount === 0 && unpublishedCount === 0 && configurationValid,
      detail: missingCount === 0 && unpublishedCount === 0 ? "All compulsory course results are published" : `${unpublishedCount} awaiting publication, ${missingCount} missing result(s)`
    },
    {
      key: "failed_courses_cleared",
      label: "Zero Failed Compulsory Courses",
      met: failedCount === 0 && configurationValid,
      detail: failedCount === 0 ? "No failed compulsory courses" : `${failedCount} failed compulsory course(s) require resit/clearance`
    },
    {
      key: "graduation_stage",
      label: "Eligible for Graduation Review",
      met: currentStage === "GRADUATED" || eligible,
      detail: currentStage === "GRADUATED" ? `Graduated (${student.graduationClass || "Approved"})` : currentStage === "ND_I" ? "Student must complete ND I and advance to ND II first" : eligible ? "All academic graduation requirements met" : "Blocked until outstanding compulsory courses are cleared"
    }
  ];
  let blockedReason = null;
  let assessmentHeadline = "Academic Standing Under Review";
  const nextSteps = [];
  if (currentStage === "GRADUATED") {
    assessmentHeadline = `Graduated (${student.graduationClass || "Approved"})`;
    nextSteps.push("All ND graduation requirements have been completed.");
  } else if (progressionStatus === "WITHDRAWN") {
    assessmentHeadline = "Withdrawn \u2014 Progression Halted";
    blockedReason = "Your student status is marked Withdrawn.";
    nextSteps.push("Contact the Office of the College Registrar for academic standing inquiries.");
  } else if (!configurationValid) {
    assessmentHeadline = "Curriculum Configuration Pending";
    blockedReason = warnings[0] || "Compulsory programme courses must be fully configured before graduation clearance.";
    nextSteps.push("Contact your HOD or the Registry to verify compulsory courses for your programme.");
  } else if (currentStage === "ND_I" || currentStage === "HND_I") {
    const yearOneLabel = certLevel === "HND" ? "HND I" : "ND I";
    const yearTwoLabel = certLevel === "HND" ? "HND II" : "ND II";
    const yearOneCourses = coursesChecks.filter((c) => c.level === yearOneLabel);
    const y1Total = yearOneCourses.length;
    const y1Passed = yearOneCourses.filter((c) => c.status === "PASSED").length;
    assessmentHeadline = y1Passed === y1Total && y1Total > 0 ? `${yearOneLabel} Compulsory Courses Cleared \u2014 Eligible to Advance to ${yearTwoLabel}` : `${yearOneLabel} In Progress (${y1Passed}/${y1Total} ${yearOneLabel} compulsory courses passed)`;
    if (y1Total - y1Passed > 0) {
      blockedReason = `${y1Total - y1Passed} ${yearOneLabel} compulsory course(s) do not yet have published passing grades.`;
      nextSteps.push(`Ensure all ${yearOneLabel} registered courses have scores submitted, HOD-approved, and published by the Exam Officer.`);
    } else {
      nextSteps.push(`Eligible for Dean advancement to ${yearTwoLabel} at the close of the ${yearOneLabel} session.`);
    }
  } else if (eligible) {
    assessmentHeadline = `Eligible for ${certLevel} Graduation`;
    nextSteps.push(`All compulsory ${certLevel} courses are passed and published. Ready for Dean graduation approval.`);
  } else {
    assessmentHeadline = progressionStatus === "EXTENSION" ? `Extension Year ${extensionYear || 1} \u2014 ${outstandingCount} Outstanding Compulsory Course(s)` : `Not Yet Eligible for Graduation \u2014 ${outstandingCount} Outstanding Course(s)`;
    const parts = [];
    if (unpublishedCount > 0) parts.push(`${unpublishedCount} awaiting publication`);
    if (missingCount > 0) parts.push(`${missingCount} without submitted results`);
    if (failedCount > 0) parts.push(`${failedCount} failed (below ${ND_PASS_MARK}%)`);
    blockedReason = `Graduation is currently blocked because ${outstandingCount} compulsory course(s) are not yet passed (${parts.join(", ")}).`;
    if (unpublishedCount > 0) {
      nextSteps.push("Follow up with your Department/HOD and Exam Officer for publication of submitted results.");
    }
    if (missingCount > 0) {
      nextSteps.push("Register and sit any outstanding compulsory courses whose results are missing.");
    }
    if (failedCount > 0) {
      nextSteps.push("Retake and pass all failed compulsory courses (minimum score 40%).");
    }
  }
  const programme = (state.programmes || []).find((p) => p.id === student.programmeId);
  const department = (state.departments || []).find((d) => d.id === student.departmentId);
  const qualification = programme?.qualification || "ND";
  const minCgpaConfigured = Number(
    programme?.minCgpa ?? state.settings?.minGraduationCgpa ?? 0
  );
  const cgpaVal = Number(student.cgpa || 0);
  const minCgpaMet = !Number.isFinite(minCgpaConfigured) || minCgpaConfigured <= 0 || cgpaVal >= minCgpaConfigured;
  if (!minCgpaMet && preliminaryEligible && atFinalStage) {
    warnings.push(
      `Current CGPA (${cgpaVal.toFixed(2)}) is below the configured minimum graduation CGPA (${minCgpaConfigured.toFixed(2)}).`
    );
  }
  const effectiveEligible = eligible && minCgpaMet;
  const nonGraduatingReasons = [];
  let nonGraduatingCategory = "NONE";
  if (currentStage !== "GRADUATED") {
    if (progressionStatus === "WITHDRAWN") {
      nonGraduatingCategory = "WITHDRAWN";
      nonGraduatingReasons.push("Student academic status is Withdrawn");
    } else if (!configurationValid) {
      nonGraduatingCategory = "INCOMPLETE_PROGRAMME_REQUIREMENTS";
      nonGraduatingReasons.push(
        requiredCourses.length === 0 ? "Incomplete programme requirements (no compulsory ND courses configured)" : "Incomplete programme requirements (unmapped compulsory departmental courses)"
      );
    } else {
      if (failedCount > 0) {
        nonGraduatingCategory = "FAILED_COMPULSORY_COURSE";
        nonGraduatingReasons.push(`Failed compulsory course (${failedCount})`);
      }
      const underReviewCount = coursesChecks.filter(
        (c) => c.status === "UNPUBLISHED_RESULT" && ["SUBMITTED", "HOD_APPROVED", "RETURNED_FOR_CORRECTION", "REJECTED"].includes(
          String(c.latestResultStatus || "")
        )
      ).length;
      const awaitingPubCount = unpublishedCount - underReviewCount;
      if (unpublishedCount > 0) {
        if (nonGraduatingCategory === "NONE") {
          nonGraduatingCategory = underReviewCount > 0 && awaitingPubCount === 0 ? "RESULT_UNDER_REVIEW" : "AWAITING_RESULT_PUBLICATION";
        }
        if (underReviewCount > 0) {
          nonGraduatingReasons.push(`Result under review (${underReviewCount})`);
        }
        if (awaitingPubCount > 0) {
          nonGraduatingReasons.push(`Awaiting result publication (${awaitingPubCount})`);
        }
      }
      if (missingCount > 0) {
        if (nonGraduatingCategory === "NONE") {
          nonGraduatingCategory = "OUTSTANDING_COMPULSORY_COURSE";
        }
        nonGraduatingReasons.push(`Outstanding compulsory course (${missingCount} without result)`);
      }
      if (!minCgpaMet) {
        if (nonGraduatingCategory === "NONE") {
          nonGraduatingCategory = "INCOMPLETE_PROGRAMME_REQUIREMENTS";
        }
        nonGraduatingReasons.push(
          `Minimum CGPA requirement (${minCgpaConfigured.toFixed(2)}) not met`
        );
      }
      if ((currentStage === "ND_I" || currentStage === "HND_I") && nonGraduatingReasons.length === 0) {
        nonGraduatingCategory = "INCOMPLETE_PROGRAMME_REQUIREMENTS";
        nonGraduatingReasons.push(`Currently in ${certLevel} I (awaiting advancement to ${certLevel} II)`);
      } else if (currentStage === "ND_I" || currentStage === "HND_I") {
        nonGraduatingReasons.push(`Currently in ${certLevel} I`);
      }
    }
  }
  const currentSession = String(
    student.progressionSession || state.settings?.currentSession || "2025/2026"
  );
  const allCompulsoryPublished = missingCount === 0 && unpublishedCount === 0 && configurationValid;
  const projectedGraduationClass = currentStage === "GRADUATED" ? student.graduationClass ?? computeHonoursClassFromCgpa(cgpaVal) : effectiveEligible ? computeHonoursClassFromCgpa(cgpaVal) : null;
  return {
    studentId,
    programmeId: student.programmeId,
    programmeName: programme?.name || null,
    departmentName: department?.name || null,
    qualification,
    cgpa: cgpaVal,
    eligible: effectiveEligible,
    preliminaryEligible: preliminaryEligible && minCgpaMet,
    eligibilityBasis: "LIVE_EVALUATION",
    configurationValid,
    allCompulsoryPublished,
    passMark: ND_PASS_MARK,
    requiredCourseCount: coursesChecks.length,
    passedCourseCount: passedCount,
    outstandingCourseCount: outstandingCount,
    missingResultCount: missingCount,
    unpublishedResultCount: unpublishedCount,
    failedCourseCount: failedCount,
    unmappedCompulsoryCourseCount: unmappedCompulsory.length,
    nd1TotalCount: nd1Total,
    nd1PassedCount: nd1Passed,
    nd2TotalCount: nd2Total,
    nd2PassedCount: nd2Passed,
    currentStage,
    progressionStatus,
    currentSession,
    extensionYear,
    graduationClass: student.graduationClass ?? null,
    projectedGraduationClass,
    graduationDate: student.graduationDate ?? null,
    graduationSession: student.graduationSession ?? null,
    graduationQualification: student.graduationQualification ?? (currentStage === "GRADUATED" ? qualification : null),
    graduationApprovedBy: student.graduationApprovedBy ?? null,
    nonGraduatingCategory,
    nonGraduatingReasons,
    assessmentHeadline,
    blockedReason,
    nextSteps,
    outstandingRequirements,
    requirementsChecklist,
    courses: coursesChecks,
    warnings
  };
}
function advanceLiveStudentProgression(state, studentId, academicSession, decidedBy, decisionMethod = "INDIVIDUAL") {
  const student = (state.students || []).find((s) => s.id === studentId);
  if (!student) {
    throw new Error("Student record not found.");
  }
  const programme = (state.programmes || []).find((p) => p.id === student.programmeId);
  if (!programme) {
    throw new Error("Student programme not found.");
  }
  const certLevel = programme.certificationLevel || (programme.qualification === "HND" ? "HND" : programme.qualification === "Basic" || programme.qualification === "Certificate" ? "Basic" : "ND");
  if (!Array.isArray(state.progressionHistory)) {
    state.progressionHistory = [];
  }
  const historyList = state.progressionHistory;
  const currentStage = resolveStudentCurrentStage(student);
  const currentStatus = student.progressionStatus || (currentStage === "GRADUATED" ? "GRADUATED" : currentStage.startsWith("EXTENSION_") ? "EXTENSION" : "ACTIVE");
  if (currentStage === "GRADUATED") {
    throw new Error("Student has already graduated and cannot be advanced further.");
  }
  if (currentStatus === "WITHDRAWN") {
    throw new Error("Withdrawn students cannot be advanced.");
  }
  if (historyList.some((h) => h.studentId === studentId && h.session === academicSession)) {
    throw new Error(`A progression decision has already been recorded for session ${academicSession}.`);
  }
  const eligibility = evaluateNdGraduationEligibility(state, studentId);
  const outstandingCourseIds = eligibility.courses.filter((c) => c.status !== "PASSED").map((c) => c.courseId);
  let nextExtYear = Number(student.extensionYear || 0);
  let graduationClass = student.graduationClass;
  let toStage = "";
  let toStatus = "";
  let decisionType = "";
  let reason = "";
  if (currentStage === "BASIC_I") {
    if (eligibility.configurationValid && eligibility.outstandingCourseCount === 0) {
      toStage = "GRADUATED";
      toStatus = "GRADUATED";
      nextExtYear = 0;
      decisionType = "GRADUATED";
      graduationClass = computeHonoursClassFromCgpa(Number(student.cgpa || 0));
      reason = `Passed all ${eligibility.requiredCourseCount} required Basic Certificate courses and graduated (${graduationClass}).`;
      student.academicStatus = "Graduated";
      student.graduationClass = graduationClass;
    } else {
      toStage = "EXTENSION_1";
      toStatus = "EXTENSION";
      nextExtYear = 1;
      decisionType = "EXTENDED_YEAR_1";
      reason = `${eligibility.outstandingCourseCount} compulsory Basic Certificate course(s) outstanding; placed on Extension Year 1.`;
      student.level = "Basic I (Ext. Year 1)";
    }
  } else if (currentStage === "ND_I") {
    toStage = "ND_II";
    toStatus = "ACTIVE";
    nextExtYear = 0;
    decisionType = "PROMOTED_TO_ND_II";
    reason = "Completed ND I academic session and promoted to ND II.";
    student.level = "ND II";
  } else if (currentStage === "HND_I") {
    toStage = "HND_II";
    toStatus = "ACTIVE";
    nextExtYear = 0;
    decisionType = "PROMOTED_TO_HND_II";
    reason = "Completed HND I academic session and promoted to HND II.";
    student.level = "HND II";
  } else if (currentStage === "ND_II" || currentStage === "HND_II") {
    if (eligibility.configurationValid && eligibility.outstandingCourseCount === 0) {
      toStage = "GRADUATED";
      toStatus = "GRADUATED";
      nextExtYear = 0;
      decisionType = "GRADUATED";
      graduationClass = computeHonoursClassFromCgpa(Number(student.cgpa || 0));
      reason = `Passed all ${eligibility.requiredCourseCount} required ${certLevel} courses and graduated (${graduationClass}).`;
      student.academicStatus = "Graduated";
      student.graduationClass = graduationClass;
    } else {
      toStage = "EXTENSION_1";
      toStatus = "EXTENSION";
      nextExtYear = 1;
      decisionType = "EXTENDED_YEAR_1";
      reason = eligibility.requiredCourseCount === 0 ? `No compulsory ${certLevel} curriculum configured; placed on Extension Year 1.` : `${eligibility.outstandingCourseCount} compulsory ${certLevel} course(s) outstanding; placed on Extension Year 1.`;
      student.level = `${certLevel} II (Ext. Year 1)`;
    }
  } else if (currentStage === "EXTENSION_1") {
    if (eligibility.configurationValid && eligibility.outstandingCourseCount === 0) {
      toStage = "GRADUATED";
      toStatus = "GRADUATED";
      nextExtYear = 1;
      decisionType = "GRADUATED";
      graduationClass = computeHonoursClassFromCgpa(Number(student.cgpa || 0));
      reason = `Cleared all compulsory ND I & ND II courses during Extension Year 1 and graduated (${graduationClass}).`;
      student.academicStatus = "Graduated";
      student.graduationClass = graduationClass;
    } else {
      toStage = "EXTENSION_2";
      toStatus = "EXTENSION";
      nextExtYear = 2;
      decisionType = "EXTENDED_YEAR_2";
      reason = `${eligibility.outstandingCourseCount} compulsory course(s) still outstanding after Extension Year 1; moved to Extension Year 2.`;
      student.level = "ND II (Ext. Year 2)";
    }
  } else if (currentStage === "EXTENSION_2") {
    if (eligibility.configurationValid && eligibility.outstandingCourseCount === 0) {
      toStage = "GRADUATED";
      toStatus = "GRADUATED";
      nextExtYear = 2;
      decisionType = "GRADUATED";
      graduationClass = computeHonoursClassFromCgpa(Number(student.cgpa || 0));
      reason = `Cleared all compulsory ND I & ND II courses during Extension Year 2 and graduated (${graduationClass}).`;
      student.academicStatus = "Graduated";
      student.graduationClass = graduationClass;
    } else {
      toStage = "EXTENSION_3";
      toStatus = "EXTENSION";
      nextExtYear = 3;
      decisionType = "EXTENDED_YEAR_3";
      reason = `${eligibility.outstandingCourseCount} compulsory course(s) still outstanding after Extension Year 2; moved to Extension Year 3 (final extension year).`;
      student.level = "ND II (Ext. Year 3)";
    }
  } else {
    if (eligibility.configurationValid && eligibility.outstandingCourseCount === 0) {
      toStage = "GRADUATED";
      toStatus = "GRADUATED";
      nextExtYear = 3;
      decisionType = "GRADUATED";
      graduationClass = computeHonoursClassFromCgpa(Number(student.cgpa || 0));
      reason = `Cleared all compulsory ND I & ND II courses during Extension Year 3 and graduated (${graduationClass}).`;
      student.academicStatus = "Graduated";
      student.graduationClass = graduationClass;
    } else {
      toStage = "GRADUATED";
      toStatus = "GRADUATED";
      nextExtYear = 3;
      decisionType = "THIRD_CLASS_POLICY_GRADUATION";
      graduationClass = "Third Class";
      reason = "Could not pass all required ND I & ND II courses after 3 extension years; issued Third Class per institutional policy.";
      student.academicStatus = "Graduated";
      student.graduationClass = "Third Class";
      student.level = "ND II (Third Class)";
    }
  }
  student.progressionStage = toStage;
  student.progressionStatus = toStatus;
  student.extensionYear = nextExtYear;
  student.progressionSession = academicSession;
  if (toStage === "GRADUATED") {
    student.graduationDate = student.graduationDate || utcNowIso();
    student.graduationSession = student.graduationSession || academicSession;
    student.graduatingProgrammeId = student.programmeId;
    student.graduationQualification = programme.qualification;
  }
  const existingEntries = historyList.filter((h) => h.studentId === studentId);
  const historyId = `prgh-${Date.now()}-${Math.floor(Math.random() * 1e3)}`;
  const historyEntry = {
    id: historyId,
    studentId,
    sequence: existingEntries.length + 1,
    fromStage: currentStage,
    toStage,
    fromStatus: currentStatus,
    toStatus,
    session: academicSession,
    extensionYear: nextExtYear,
    decisionType,
    decisionMethod,
    graduationClass,
    reason,
    decidedBy,
    date: utcNowIso()
  };
  historyList.push(historyEntry);
  const updatedEligibility = evaluateNdGraduationEligibility(state, studentId);
  return {
    decision: {
      studentId,
      academicSession,
      fromStage: currentStage,
      toStage,
      fromStatus: currentStatus,
      toStatus,
      extensionYear: nextExtYear,
      decisionType,
      decisionMethod,
      graduationClass,
      reason,
      outstandingCourseIds,
      historyId
    },
    eligibility: updatedEligibility
  };
}
function resolveAuthoritativeGraduationSession(state, student, explicitSession) {
  if (explicitSession && explicitSession.trim()) return explicitSession.trim();
  if (student.graduationSession && String(student.graduationSession).trim()) {
    return String(student.graduationSession).trim();
  }
  const publishedSessions = (state.results || []).filter((r) => r.studentId === student.id && r.status === "PUBLISHED" && r.session).map((r) => String(r.session).trim()).filter(Boolean).sort((a, b) => b.localeCompare(a));
  if (publishedSessions.length > 0) return publishedSessions[0];
  if (student.progressionSession && String(student.progressionSession).trim()) {
    return String(student.progressionSession).trim();
  }
  return String(state.settings?.currentSession || "2025/2026");
}
function syncStudentCgpaFromPublished(state, student) {
  const publishedResults = (state.results || []).filter(
    (r) => r.studentId === student.id && r.status === "PUBLISHED"
  );
  if (publishedResults.length === 0) {
    student.cgpa = 0;
    student.totalCreditsEarned = 0;
    return;
  }
  let totalWeighted = 0;
  let totalUnits = 0;
  let earnedCredits = 0;
  for (const r of publishedResults) {
    const crs = (state.courses || []).find((c) => c.id === r.courseId);
    const units = crs ? Number.parseInt(String(crs.creditUnits ?? 3), 10) : 3;
    const gp = Number(r.gradePoint || 0);
    totalWeighted += gp * units;
    totalUnits += units;
    if (gp > 0) earnedCredits += units;
  }
  if (totalUnits > 0) {
    student.cgpa = Math.round(totalWeighted / totalUnits * 100) / 100;
    student.totalCreditsEarned = earnedCredits;
  }
}
function approveStudentGraduation(state, studentId, params) {
  const student = (state.students || []).find((s) => s.id === studentId);
  if (!student) {
    throw new Error("Student record not found.");
  }
  const programme = (state.programmes || []).find((p) => p.id === student.programmeId);
  if (!programme) {
    throw new Error("Student programme not found.");
  }
  const certLevel = programme.certificationLevel || (programme.qualification === "HND" ? "HND" : programme.qualification === "Basic" || programme.qualification === "Certificate" ? "Basic" : "ND");
  if (!Array.isArray(state.progressionHistory)) {
    state.progressionHistory = [];
  }
  const historyList = state.progressionHistory;
  syncStudentCgpaFromPublished(state, student);
  const currentStage = resolveStudentCurrentStage(student);
  const currentStatus = student.progressionStatus || (currentStage === "GRADUATED" ? "GRADUATED" : currentStage.startsWith("EXTENSION_") ? "EXTENSION" : "ACTIVE");
  if (currentStage === "GRADUATED" || currentStatus === "GRADUATED" || student.academicStatus === "Graduated") {
    throw new Error("Student has already graduated. Duplicate graduation approval is not permitted.");
  }
  if (currentStatus === "WITHDRAWN") {
    throw new Error("Withdrawn students cannot be approved for graduation.");
  }
  const eligibility = evaluateNdGraduationEligibility(state, studentId);
  if (currentStage === "ND_I" || currentStage === "HND_I") {
    throw new Error(`Student is currently in ${certLevel} I and must advance to ${certLevel} II before graduation approval.`);
  }
  if (!eligibility.configurationValid) {
    throw new Error(
      eligibility.blockedReason || `Compulsory ${certLevel} curriculum requirements are not fully configured for this programme.`
    );
  }
  if (eligibility.unpublishedResultCount > 0 || eligibility.missingResultCount > 0) {
    throw new Error(
      `All compulsory results must be published before graduation approval (${eligibility.unpublishedResultCount} unpublished, ${eligibility.missingResultCount} missing).`
    );
  }
  if (eligibility.failedCourseCount > 0 || eligibility.outstandingCourseCount > 0 || !eligibility.eligible) {
    throw new Error(
      eligibility.blockedReason || `Student has ${eligibility.outstandingCourseCount} outstanding compulsory course(s) and is not yet eligible for graduation.`
    );
  }
  const now = utcNowIso();
  const gradSession = resolveAuthoritativeGraduationSession(state, student, params.academicSession);
  const gradClass = computeHonoursClassFromCgpa(Number(student.cgpa || 0));
  const cleanNotes = typeof params.notes === "string" && params.notes.trim() ? params.notes.trim() : null;
  student.progressionStage = "GRADUATED";
  student.progressionStatus = "GRADUATED";
  student.academicStatus = "Graduated";
  student.graduationClass = gradClass;
  student.graduationDate = now;
  student.graduationSession = gradSession;
  student.graduatingProgrammeId = student.programmeId;
  student.graduationQualification = programme.qualification;
  student.graduationApprovedBy = params.approvedBy;
  student.graduationApprovedById = params.approvedByUserId || null;
  student.graduationApprovalNotes = cleanNotes;
  student.progressionSession = gradSession;
  const existingEntries = historyList.filter((h) => h.studentId === studentId);
  const historyId = `prgh-${Date.now()}-${Math.floor(Math.random() * 1e3)}`;
  const reasonText = cleanNotes || `Approved by ${params.approvedBy} after passing all ${eligibility.requiredCourseCount} required ${certLevel} compulsory courses (${gradClass}, CGPA ${Number(student.cgpa || 0).toFixed(2)}).`;
  const historyEntry = {
    id: historyId,
    studentId,
    sequence: existingEntries.length + 1,
    fromStage: currentStage,
    toStage: "GRADUATED",
    fromStatus: currentStatus,
    toStatus: "GRADUATED",
    session: gradSession,
    extensionYear: Number(student.extensionYear || 0),
    decisionType: "GRADUATION_APPROVED",
    decisionMethod: "DEAN_APPROVAL",
    graduationClass: gradClass,
    reason: reasonText,
    notes: cleanNotes,
    decidedBy: params.approvedBy,
    approvedBy: params.approvedBy,
    date: now
  };
  historyList.push(historyEntry);
  const updatedEligibility = evaluateNdGraduationEligibility(state, studentId);
  return {
    decision: {
      studentId,
      academicSession: gradSession,
      fromStage: currentStage,
      toStage: "GRADUATED",
      fromStatus: currentStatus,
      toStatus: "GRADUATED",
      extensionYear: Number(student.extensionYear || 0),
      decisionType: "GRADUATION_APPROVED",
      decisionMethod: "DEAN_APPROVAL",
      graduationClass: gradClass,
      graduationDate: now,
      approvedBy: params.approvedBy,
      reason: reasonText,
      outstandingCourseIds: [],
      historyId
    },
    eligibility: updatedEligibility,
    student
  };
}
function reassessAndSyncNdGraduation(state, studentId, options = {}) {
  const student = (state.students || []).find((s) => s.id === studentId);
  if (!student) {
    throw new Error("Student record not found.");
  }
  const programme = (state.programmes || []).find((p) => p.id === student.programmeId);
  if (!programme) {
    return {
      changed: false,
      transitioned: false,
      reverted: false,
      studentId,
      eligibility: evaluateNdGraduationEligibility(state, studentId)
    };
  }
  syncStudentCgpaFromPublished(state, student);
  let eligibility = evaluateNdGraduationEligibility(state, studentId);
  if (!Array.isArray(state.progressionHistory)) {
    state.progressionHistory = [];
  }
  const historyList = state.progressionHistory;
  const existingEntries = historyList.filter((h) => h.studentId === studentId);
  const currentStage = eligibility.currentStage;
  let changed = false;
  let transitioned = false;
  let reverted = false;
  if (options.autoGraduateEligible === true && eligibility.eligible && currentStage !== "GRADUATED") {
    const approved = approveStudentGraduation(state, studentId, {
      academicSession: options.academicSession,
      approvedBy: options.actor || "Academic Graduation Engine"
    });
    changed = true;
    transitioned = true;
    eligibility = approved.eligibility;
  } else if (currentStage === "GRADUATED") {
    const lastGradEntry = [...existingEntries].reverse().find((h) => h.toStage === "GRADUATED");
    const isPolicyThirdClassOrMgmt = lastGradEntry?.decisionType === "THIRD_CLASS_POLICY_GRADUATION" || lastGradEntry?.decisionType === "MANAGEMENT_APPROVED_PASS";
    if (lastGradEntry && !isPolicyThirdClassOrMgmt && (!eligibility.configurationValid || eligibility.outstandingCourseCount > 0 || !eligibility.eligible)) {
      const now = utcNowIso();
      const targetStage = Number(student.extensionYear || 0) > 0 ? `EXTENSION_${Math.min(3, Number(student.extensionYear || 1))}` : "ND_II";
      const targetStatus = targetStage.startsWith("EXTENSION_") ? "EXTENSION" : "ACTIVE";
      student.progressionStage = targetStage;
      student.progressionStatus = targetStatus;
      student.academicStatus = "Good Standing";
      student.level = targetStage === "ND_II" ? "ND II" : `ND II (Ext. Year ${student.extensionYear || 1})`;
      delete student.graduationDate;
      delete student.graduationClass;
      historyList.push({
        id: `prgh-${Date.now()}-${Math.floor(Math.random() * 1e3)}`,
        studentId,
        sequence: existingEntries.length + 1,
        fromStage: "GRADUATED",
        toStage: targetStage,
        fromStatus: "GRADUATED",
        toStatus: targetStatus,
        session: student.progressionSession || String(state.settings?.currentSession || "2025/2026"),
        extensionYear: Number(student.extensionYear || 0),
        decisionType: "GRADUATION_REASSESSED_REOPENED",
        decisionMethod: "AUTOMATIC",
        reason: `Graduation status reopened because ${eligibility.outstandingCourseCount} compulsory course requirement(s) are no longer cleared.`,
        decidedBy: options.actor || "Academic Graduation Engine (Dynamic Reassessment)",
        trigger: options.trigger || "DYNAMIC_REASSESSMENT",
        date: now
      });
      changed = true;
      reverted = true;
      eligibility = evaluateNdGraduationEligibility(state, studentId);
    } else {
      if (!student.graduationDate) {
        student.graduationDate = lastGradEntry?.date || utcNowIso();
        changed = true;
      }
      if (!student.graduationSession) {
        student.graduationSession = lastGradEntry?.session || resolveAuthoritativeGraduationSession(state, student, options.academicSession);
        changed = true;
      }
      if (!student.graduatingProgrammeId) {
        student.graduatingProgrammeId = student.programmeId;
        changed = true;
      }
      if (!student.graduationQualification) {
        student.graduationQualification = programme.qualification;
        changed = true;
      }
      if (!student.graduationApprovedBy && (lastGradEntry?.approvedBy || lastGradEntry?.decidedBy)) {
        student.graduationApprovedBy = lastGradEntry.approvedBy || lastGradEntry.decidedBy;
        changed = true;
      }
      const computedClass = computeHonoursClassFromCgpa(Number(student.cgpa || 0));
      if (!student.graduationClass || !isPolicyThirdClassOrMgmt && eligibility.outstandingCourseCount === 0 && student.graduationClass !== computedClass) {
        student.graduationClass = computedClass;
        changed = true;
      }
      if (student.progressionStatus !== "GRADUATED") {
        student.progressionStatus = "GRADUATED";
        changed = true;
      }
      if (student.academicStatus !== "Graduated") {
        student.academicStatus = "Graduated";
        changed = true;
      }
      if (changed) {
        eligibility = evaluateNdGraduationEligibility(state, studentId);
      }
    }
  }
  return {
    changed,
    transitioned,
    reverted,
    studentId,
    eligibility
  };
}
function reassessAllNdStudentsGraduation(state, options = {}) {
  let anyChanged = false;
  let transitionedCount = 0;
  let revertedCount = 0;
  for (const s of state.students || []) {
    const res = reassessAndSyncNdGraduation(state, s.id, options);
    if (res.changed) anyChanged = true;
    if (res.transitioned) transitionedCount += 1;
    if (res.reverted) revertedCount += 1;
  }
  return {
    changed: anyChanged,
    transitionedCount,
    revertedCount
  };
}
function newId(prefix) {
  return `${prefix}-${crypto4.randomUUID()}`;
}
function reqText2(value, label, maxLen = 200) {
  if (typeof value !== "string") {
    throw new Error(`${label} is required.`);
  }
  const val = value.trim();
  if (!val || val.length > maxLen) {
    throw new Error(`${label} is invalid.`);
  }
  return val;
}
function isoOrNull2(val) {
  if (val === null || val === void 0) return null;
  if (val instanceof Date) {
    return val.toISOString().replace(/\.\d{3}Z$/, "Z");
  }
  return String(val);
}
function mapMappingSummary(row) {
  return {
    id: String(row.id),
    programmeId: String(row.programme_id),
    cohortSession: String(row.cohort_session),
    version: Number(row.version),
    status: String(row.status),
    preparedBy: String(row.prepared_by),
    isCurrent: Boolean(row.is_current),
    createdAt: isoOrNull2(row.created_at),
    submittedAt: isoOrNull2(row.submitted_at),
    approvedBy: row.approved_by ? String(row.approved_by) : null,
    approvedAt: isoOrNull2(row.approved_at),
    rejectionReason: row.rejection_reason ? String(row.rejection_reason) : null,
    courseCount: Number(row.course_count || 0)
  };
}
async function listCurriculumMappings(params = {}) {
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    const values = [];
    const where = [];
    if (params.programmeId) {
      values.push(params.programmeId);
      where.push(`m.programme_id = $${values.length}`);
    } else if (params.programmeIds !== void 0 && params.programmeIds !== null) {
      if (params.programmeIds.length === 0) return [];
      values.push(params.programmeIds);
      where.push(`m.programme_id = ANY($${values.length}::text[])`);
    }
    if (params.cohortSession) {
      values.push(params.cohortSession);
      where.push(`m.cohort_session = $${values.length}`);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const res = await client.query(
      `
      SELECT m.*, COUNT(mc.id)::int AS course_count
        FROM academic_curriculum_mappings m
        LEFT JOIN academic_curriculum_mapping_courses mc ON mc.mapping_id = m.id
        ${whereSql}
       GROUP BY m.id
       ORDER BY m.programme_id, m.cohort_session, m.version DESC
      `,
      values
    );
    return res.rows.map(mapMappingSummary);
  } finally {
    client.release();
  }
}
async function getCurriculumMapping(mappingIdInput) {
  const mappingId = reqText2(mappingIdInput, "Mapping ID");
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    const res = await client.query(
      `
      SELECT m.*, COUNT(mc.id)::int AS course_count
        FROM academic_curriculum_mappings m
        LEFT JOIN academic_curriculum_mapping_courses mc ON mc.mapping_id = m.id
       WHERE m.id = $1
       GROUP BY m.id
      `,
      [mappingId]
    );
    if (res.rows.length === 0) return null;
    const coursesRes = await client.query(
      `
      SELECT id, course_id AS "courseId",
             course_code_snapshot AS "courseCode",
             course_title_snapshot AS "courseTitle",
             stage_code_snapshot AS "stageCode",
             stage_label_snapshot AS "stageLabel",
             period_code_snapshot AS "periodCode",
             period_label_snapshot AS "periodLabel",
             classification_snapshot AS classification,
             course_level_snapshot AS level,
             semester_snapshot AS semester,
             credit_units_snapshot AS "creditUnits",
             is_compulsory_snapshot AS compulsory
        FROM academic_curriculum_mapping_courses
       WHERE mapping_id = $1
       ORDER BY stage_code_snapshot, period_code_snapshot, course_code_snapshot
      `,
      [mappingId]
    );
    const summary = mapMappingSummary(res.rows[0]);
    summary.courses = coursesRes.rows;
    return summary;
  } finally {
    client.release();
  }
}
async function createCurriculumMapping(programmeIdInput, cohortSessionInput, preparedByInput) {
  const programmeId = reqText2(programmeIdInput, "Programme ID");
  const cohortSession = reqText2(cohortSessionInput, "Cohort session");
  const preparedBy = reqText2(preparedByInput, "Preparer ID");
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
      `${programmeId}:${cohortSession}`
    ]);
    const verRes = await client.query(
      `
      SELECT COALESCE(MAX(version), 0)::int + 1 AS next_version
        FROM academic_curriculum_mappings
       WHERE programme_id = $1 AND cohort_session = $2
      `,
      [programmeId, cohortSession]
    );
    const nextVer = Number(verRes.rows[0].next_version);
    const mid = newId("curriculum");
    const insRes = await client.query(
      `
      INSERT INTO academic_curriculum_mappings
        (id, programme_id, cohort_session, version, status, prepared_by)
      VALUES ($1, $2, $3, $4, 'DRAFT', $5)
      RETURNING *
      `,
      [mid, programmeId, cohortSession, nextVer, preparedBy]
    );
    const row = { ...insRes.rows[0], course_count: 0 };
    await client.query("COMMIT");
    return mapMappingSummary(row);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
    });
    throw err;
  } finally {
    client.release();
  }
}
async function addCurriculumCourse(mappingIdInput, course) {
  const mappingId = reqText2(mappingIdInput, "Mapping ID");
  const courseId = reqText2(course.courseId, "Course ID");
  const stageCode = reqText2(course.stageCode, "Stage code");
  const stageLabel = reqText2(course.stageLabel, "Stage label");
  const periodCode = reqText2(course.periodCode, "Period code");
  const periodLabel = reqText2(course.periodLabel, "Period label");
  const classification = course.classification;
  if (classification !== "COMPULSORY" && classification !== "ELECTIVE" && classification !== "OPTIONAL") {
    throw new Error("Course classification is invalid.");
  }
  const creditUnits = Number(course.creditUnits ?? -1);
  if (!Number.isFinite(creditUnits) || creditUnits < 0) {
    throw new Error("Course credit units are invalid.");
  }
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    await client.query("BEGIN");
    const mRes = await client.query(
      "SELECT status FROM academic_curriculum_mappings WHERE id = $1 FOR UPDATE",
      [mappingId]
    );
    if (mRes.rows.length === 0) {
      throw new Error("Curriculum mapping not found.");
    }
    if (mRes.rows[0].status !== "DRAFT") {
      throw new Error("Courses can only be changed while a mapping is in DRAFT status.");
    }
    const cid = newId("mapping-course");
    await client.query(
      `
      INSERT INTO academic_curriculum_mapping_courses
        (id, mapping_id, course_id, course_code_snapshot,
         course_title_snapshot, course_level_snapshot, semester_snapshot,
         credit_units_snapshot, is_compulsory_snapshot,
         stage_code_snapshot, stage_label_snapshot,
         period_code_snapshot, period_label_snapshot, classification_snapshot)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
      `,
      [
        cid,
        mappingId,
        courseId,
        course.courseCode,
        course.courseTitle,
        course.legacyLevel ?? null,
        course.legacySemester ?? null,
        creditUnits,
        classification === "COMPULSORY",
        stageCode,
        stageLabel,
        periodCode,
        periodLabel,
        classification
      ]
    );
    await client.query("COMMIT");
    return {
      id: cid,
      mappingId,
      courseId,
      stageCode,
      periodCode,
      classification
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
    });
    throw err;
  } finally {
    client.release();
  }
}
async function removeCurriculumCourse(mappingIdInput, courseIdInput) {
  const mappingId = reqText2(mappingIdInput, "Mapping ID");
  const courseId = reqText2(courseIdInput, "Course ID");
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    await client.query("BEGIN");
    const mRes = await client.query(
      "SELECT status FROM academic_curriculum_mappings WHERE id = $1 FOR UPDATE",
      [mappingId]
    );
    if (mRes.rows.length === 0) {
      throw new Error("Curriculum mapping not found.");
    }
    if (mRes.rows[0].status !== "DRAFT") {
      throw new Error("Courses can only be changed while a mapping is in DRAFT status.");
    }
    const delRes = await client.query(
      "DELETE FROM academic_curriculum_mapping_courses WHERE mapping_id = $1 AND course_id = $2 RETURNING id",
      [mappingId, courseId]
    );
    if ((delRes.rowCount ?? delRes.rows.length) !== 1) {
      throw new Error("Course is not part of this curriculum mapping.");
    }
    await client.query("COMMIT");
    return { mappingId, courseId, removed: true };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
    });
    throw err;
  } finally {
    client.release();
  }
}
async function submitCurriculumMapping(mappingIdInput, actorIdInput) {
  const mappingId = reqText2(mappingIdInput, "Mapping ID");
  const actorId = reqText2(actorIdInput, "Actor ID");
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    await client.query("BEGIN");
    const mRes = await client.query(
      "SELECT status, prepared_by FROM academic_curriculum_mappings WHERE id = $1 FOR UPDATE",
      [mappingId]
    );
    if (mRes.rows.length === 0) {
      throw new Error("Curriculum mapping not found.");
    }
    const m = mRes.rows[0];
    if (m.status !== "DRAFT") {
      throw new Error("Only a DRAFT mapping can be submitted.");
    }
    if (m.prepared_by !== actorId) {
      throw new Error("Only the mapping preparer may submit this draft.");
    }
    const cntRes = await client.query(
      `
      SELECT COUNT(*)::int AS count,
             COUNT(*) FILTER (WHERE is_compulsory_snapshot = TRUE)::int AS compulsory_count
        FROM academic_curriculum_mapping_courses WHERE mapping_id = $1
      `,
      [mappingId]
    );
    const counts = cntRes.rows[0];
    if (Number(counts.count) < 1 || Number(counts.compulsory_count) < 1) {
      throw new Error(
        "Add at least one course, including at least one compulsory course, before submitting the mapping."
      );
    }
    await client.query(
      "UPDATE academic_curriculum_mappings SET status = 'SUBMITTED', submitted_at = NOW() WHERE id = $1",
      [mappingId]
    );
    await client.query(
      `
      INSERT INTO academic_curriculum_mapping_reviews
        (id, mapping_id, action, actor_user_id, reason)
      VALUES ($1, $2, 'SUBMITTED', $3, $4)
      `,
      [newId("mapping-review"), mappingId, actorId, "Submitted for Registrar review"]
    );
    await client.query("COMMIT");
    return { mappingId, status: "SUBMITTED" };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
    });
    throw err;
  } finally {
    client.release();
  }
}
async function reviewCurriculumMapping(mappingIdInput, reviewerIdInput, decision, reasonInput) {
  const mappingId = reqText2(mappingIdInput, "Mapping ID");
  const reviewerId = reqText2(reviewerIdInput, "Reviewer ID");
  const reason = (reasonInput || "").trim() || null;
  if (decision !== "APPROVE" && decision !== "REJECT") {
    throw new Error("Review decision must be APPROVE or REJECT.");
  }
  if (decision === "REJECT" && !reason) {
    throw new Error("A rejection reason is required.");
  }
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
      `curriculum-review:${mappingId}`
    ]);
    const mRes = await client.query(
      "SELECT * FROM academic_curriculum_mappings WHERE id = $1 FOR UPDATE",
      [mappingId]
    );
    if (mRes.rows.length === 0) {
      throw new Error("Curriculum mapping not found.");
    }
    const mapping = mRes.rows[0];
    if (mapping.status !== "SUBMITTED") {
      throw new Error("Only a SUBMITTED mapping can be reviewed.");
    }
    if (mapping.prepared_by === reviewerId) {
      throw new Error("The preparer cannot review their own curriculum mapping.");
    }
    const cntRes = await client.query(
      `
      SELECT COUNT(*)::int AS count,
             COUNT(*) FILTER (WHERE is_compulsory_snapshot = TRUE)::int AS compulsory_count
        FROM academic_curriculum_mapping_courses WHERE mapping_id = $1
      `,
      [mappingId]
    );
    const counts = cntRes.rows[0];
    if (Number(counts.count) < 1 || Number(counts.compulsory_count) < 1) {
      throw new Error(
        "A curriculum mapping must contain at least one course, including at least one compulsory course."
      );
    }
    if (decision === "APPROVE") {
      const currRes = await client.query(
        `
        SELECT id FROM academic_curriculum_mappings
         WHERE programme_id = $1 AND cohort_session = $2 AND is_current = TRUE
         FOR UPDATE
        `,
        [mapping.programme_id, mapping.cohort_session]
      );
      const makeCurrent = currRes.rows.length === 0;
      await client.query(
        `
        UPDATE academic_curriculum_mappings
           SET status = 'APPROVED', approved_by = $1, approved_at = NOW(), is_current = $2
         WHERE id = $3
        `,
        [reviewerId, makeCurrent, mappingId]
      );
      await client.query(
        `
        INSERT INTO academic_curriculum_mapping_reviews (id, mapping_id, action, actor_user_id)
        VALUES ($1, $2, 'APPROVED', $3)
        `,
        [newId("mapping-review"), mappingId, reviewerId]
      );
      await client.query("COMMIT");
      return {
        mappingId,
        status: "APPROVED",
        isCurrent: makeCurrent,
        activationPending: !makeCurrent,
        message: makeCurrent ? "Curriculum mapping approved and set as current for this programme and cohort." : "Curriculum mapping approved. An existing current mapping remains active; student assignments must be transferred through the controlled cohort transition before this version can become current."
      };
    }
    await client.query(
      "UPDATE academic_curriculum_mappings SET status = 'REJECTED', rejection_reason = $1 WHERE id = $2",
      [reason, mappingId]
    );
    await client.query(
      `
      INSERT INTO academic_curriculum_mapping_reviews (id, mapping_id, action, actor_user_id, reason)
      VALUES ($1, $2, 'REJECTED', $3, $4)
      `,
      [newId("mapping-review"), mappingId, reviewerId, reason]
    );
    await client.query("COMMIT");
    return { mappingId, status: "REJECTED" };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
    });
    throw err;
  } finally {
    client.release();
  }
}
async function assignStudentCurriculum(params) {
  const studentId = reqText2(params.studentId, "Student ID");
  const programmeId = reqText2(params.programmeId, "Programme ID");
  const cohortSession = reqText2(params.cohortSession, "Cohort session");
  const assignedBy = reqText2(params.assignedBy, "Assigner ID");
  const ledgerKey = `curriculum-assignment:${studentId}:${programmeId}:${cohortSession}`;
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
      `student-curriculum-assignment:${studentId}`
    ]);
    const existingRes = await client.query(
      `
      SELECT a.id, a.programme_id, a.cohort_session, a.mapping_id,
             a.is_current, a.assigned_at, a.assigned_by
        FROM student_academic_curriculum_assignments a
       WHERE a.student_id = $1
       ORDER BY a.is_current DESC, a.assigned_at DESC
       LIMIT 1
       FOR UPDATE
      `,
      [studentId]
    );
    const existing = existingRes.rows[0];
    if (existing) {
      if (existing.programme_id !== programmeId || existing.cohort_session !== cohortSession) {
        throw new Error(
          "The student already has a curriculum assignment for a different programme or admission cohort. Registry review is required."
        );
      }
      const reqCountRes = await client.query(
        "SELECT COUNT(*)::int AS count FROM student_academic_required_courses WHERE student_id = $1 AND is_required = TRUE",
        [studentId]
      );
      const reqCount = Number(reqCountRes.rows[0].count);
      if (reqCount < 1) {
        throw new Error(
          "An existing student assignment has no effective required-course snapshots. Registry review is required."
        );
      }
      if (existing.is_current) {
        const ledgerRes2 = await client.query(
          `
          SELECT id, status, mapping_id
            FROM academic_curriculum_assignment_ledger
           WHERE student_id = $1 AND programme_id = $2 AND cohort_session = $3
           FOR UPDATE
          `,
          [studentId, programmeId, cohortSession]
        );
        const existingLedger = ledgerRes2.rows[0];
        if (existingLedger) {
          if (existingLedger.status === "REVIEW_REQUIRED" || existingLedger.status === "FAILED") {
            await client.query(
              `
              UPDATE academic_curriculum_assignment_ledger
                 SET status = 'PENDING', mapping_id = NULL, attempt_count = attempt_count + 1,
                     last_attempt_at = NOW(), assigned_at = NULL, review_reason = NULL,
                     error_code = NULL, updated_at = NOW()
               WHERE id = $1
              `,
              [existingLedger.id]
            );
          }
          if (existingLedger.status !== "ASSIGNED" || existingLedger.mapping_id !== existing.mapping_id) {
            await client.query(
              `
              UPDATE academic_curriculum_assignment_ledger
                 SET status = 'ASSIGNED', mapping_id = $1,
                     assigned_at = COALESCE(assigned_at, $2),
                     review_reason = NULL, error_code = NULL, updated_at = NOW()
               WHERE id = $3
              `,
              [existing.mapping_id, existing.assigned_at, existingLedger.id]
            );
          }
        } else {
          await client.query(
            `
            INSERT INTO academic_curriculum_assignment_ledger
              (id, student_id, programme_id, cohort_session, idempotency_key,
               status, mapping_id, attempt_count, last_attempt_at, assigned_at)
            VALUES ($1, $2, $3, $4, $5, 'ASSIGNED', $6, 1, NOW(), $7)
            `,
            [
              newId("assignment-ledger"),
              studentId,
              programmeId,
              cohortSession,
              ledgerKey,
              existing.mapping_id,
              existing.assigned_at
            ]
          );
        }
      }
      await client.query("COMMIT");
      return {
        status: "ALREADY_ASSIGNED",
        assignmentId: String(existing.id),
        mappingId: String(existing.mapping_id),
        programmeId,
        cohortSession,
        isCurrent: Boolean(existing.is_current),
        requiredCourseCount: reqCount
      };
    }
    const ledgerRes = await client.query(
      `
      SELECT id, status FROM academic_curriculum_assignment_ledger
       WHERE student_id = $1 AND programme_id = $2 AND cohort_session = $3
       FOR UPDATE
      `,
      [studentId, programmeId, cohortSession]
    );
    const ledger = ledgerRes.rows[0];
    const mappingRes = await client.query(
      `
      SELECT id FROM academic_curriculum_mappings
       WHERE programme_id = $1 AND cohort_session = $2
         AND status = 'APPROVED' AND is_current = TRUE
       ORDER BY version DESC LIMIT 1 FOR SHARE
      `,
      [programmeId, cohortSession]
    );
    const mappingRow = mappingRes.rows[0];
    if (!mappingRow) {
      const reviewReason = "No current approved curriculum mapping exists for this programme and admission cohort.";
      if (ledger && ledger.status === "ASSIGNED") {
        throw new Error(
          "The assignment ledger indicates completion but no student assignment exists. Registry review is required."
        );
      }
      if (ledger) {
        if (ledger.status === "FAILED") {
          await client.query(
            `
            UPDATE academic_curriculum_assignment_ledger
               SET status = 'PENDING', mapping_id = NULL, attempt_count = attempt_count + 1,
                   last_attempt_at = NOW(), assigned_at = NULL, review_reason = NULL,
                   error_code = NULL, updated_at = NOW()
             WHERE id = $1
            `,
            [ledger.id]
          );
        }
        await client.query(
          `
          UPDATE academic_curriculum_assignment_ledger
             SET status = 'REVIEW_REQUIRED', mapping_id = NULL,
                 attempt_count = attempt_count + CASE WHEN $1 THEN 0 ELSE 1 END,
                 last_attempt_at = NOW(), assigned_at = NULL,
                 review_reason = $2, error_code = NULL, updated_at = NOW()
           WHERE id = $3
          `,
          [ledger.status === "FAILED", reviewReason, ledger.id]
        );
      } else {
        await client.query(
          `
          INSERT INTO academic_curriculum_assignment_ledger
            (id, student_id, programme_id, cohort_session, idempotency_key,
             status, attempt_count, last_attempt_at, review_reason)
          VALUES ($1, $2, $3, $4, $5, 'REVIEW_REQUIRED', 1, NOW(), $6)
          `,
          [
            newId("assignment-ledger"),
            studentId,
            programmeId,
            cohortSession,
            ledgerKey,
            reviewReason
          ]
        );
      }
      await client.query("COMMIT");
      return {
        status: "REVIEW_REQUIRED",
        programmeId,
        cohortSession,
        message: reviewReason
      };
    }
    const mappingId = String(mappingRow.id);
    const mcRes = await client.query(
      `
      SELECT id, course_id, course_code_snapshot, course_title_snapshot,
             course_level_snapshot, semester_snapshot, credit_units_snapshot,
             stage_code_snapshot, stage_label_snapshot,
             period_code_snapshot, period_label_snapshot, classification_snapshot
        FROM academic_curriculum_mapping_courses
       WHERE mapping_id = $1 AND classification_snapshot = 'COMPULSORY'
       ORDER BY stage_code_snapshot, period_code_snapshot, course_code_snapshot
      `,
      [mappingId]
    );
    const mappingCourses = mcRes.rows;
    if (mappingCourses.length === 0) {
      throw new Error(
        "The current approved mapping has no compulsory course snapshots. Registry review is required."
      );
    }
    const assignmentId = newId("student-curriculum-assignment");
    await client.query(
      `
      INSERT INTO student_academic_curriculum_assignments
        (id, student_id, programme_id, cohort_session, mapping_id, is_current, assigned_by)
      VALUES ($1, $2, $3, $4, $5, TRUE, $6)
      `,
      [assignmentId, studentId, programmeId, cohortSession, mappingId, assignedBy]
    );
    for (const c of mappingCourses) {
      await client.query(
        `
        INSERT INTO student_academic_required_courses
          (id, student_id, programme_id, cohort_session, course_id,
           course_code_snapshot, course_title_snapshot, course_level_snapshot,
           semester_snapshot, credit_units_snapshot, is_required, mapping_course_id,
           stage_code_snapshot, stage_label_snapshot,
           period_code_snapshot, period_label_snapshot, classification_snapshot)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,TRUE,$11,$12,$13,$14,$15,$16)
        `,
        [
          newId("student-required-course"),
          studentId,
          programmeId,
          cohortSession,
          c.course_id,
          c.course_code_snapshot,
          c.course_title_snapshot,
          c.course_level_snapshot,
          c.semester_snapshot,
          c.credit_units_snapshot,
          c.id,
          c.stage_code_snapshot,
          c.stage_label_snapshot,
          c.period_code_snapshot,
          c.period_label_snapshot,
          c.classification_snapshot
        ]
      );
    }
    if (ledger) {
      const retrying = ledger.status === "REVIEW_REQUIRED" || ledger.status === "FAILED";
      if (retrying) {
        await client.query(
          `
          UPDATE academic_curriculum_assignment_ledger
             SET status = 'PENDING', mapping_id = NULL, attempt_count = attempt_count + 1,
                 last_attempt_at = NOW(), assigned_at = NULL, review_reason = NULL,
                 error_code = NULL, updated_at = NOW()
           WHERE id = $1
          `,
          [ledger.id]
        );
      }
      await client.query(
        `
        UPDATE academic_curriculum_assignment_ledger
           SET status = 'ASSIGNED', mapping_id = $1,
               attempt_count = attempt_count + CASE WHEN $2 THEN 0 ELSE 1 END,
               last_attempt_at = NOW(), assigned_at = NOW(),
               review_reason = NULL, error_code = NULL, updated_at = NOW()
         WHERE id = $3
        `,
        [mappingId, retrying, ledger.id]
      );
    } else {
      await client.query(
        `
        INSERT INTO academic_curriculum_assignment_ledger
          (id, student_id, programme_id, cohort_session, idempotency_key,
           status, mapping_id, attempt_count, last_attempt_at, assigned_at)
        VALUES ($1, $2, $3, $4, $5, 'ASSIGNED', $6, 1, NOW(), NOW())
        `,
        [
          newId("assignment-ledger"),
          studentId,
          programmeId,
          cohortSession,
          ledgerKey,
          mappingId
        ]
      );
    }
    await client.query("COMMIT");
    return {
      status: "ASSIGNED",
      assignmentId,
      mappingId,
      programmeId,
      cohortSession,
      isCurrent: true,
      requiredCourseCount: mappingCourses.length
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
    });
    throw err;
  } finally {
    client.release();
  }
}
async function getStudentCurriculumAssignment(studentIdInput) {
  const studentId = reqText2(studentIdInput, "Student ID");
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    const aRes = await client.query(
      `
      SELECT a.id, a.student_id, a.programme_id, a.cohort_session,
             a.mapping_id, a.is_current, a.assigned_by, a.assigned_at,
             m.version AS mapping_version, m.status AS mapping_status
        FROM student_academic_curriculum_assignments a
        JOIN academic_curriculum_mappings m ON m.id = a.mapping_id
       WHERE a.student_id = $1
       ORDER BY a.is_current DESC, a.assigned_at DESC
       LIMIT 1
      `,
      [studentId]
    );
    const ledgerRes = await client.query(
      `
      SELECT status, attempt_count, last_attempt_at, review_reason, assigned_at
        FROM academic_curriculum_assignment_ledger
       WHERE student_id = $1
       ORDER BY updated_at DESC
       LIMIT 1
      `,
      [studentId]
    );
    const assignment = aRes.rows[0] || null;
    const ledger = ledgerRes.rows[0] || null;
    if (!assignment) {
      return { assignment: null, courses: [], ledger };
    }
    const coursesRes = await client.query(
      `
      SELECT id, course_id AS "courseId",
             course_code_snapshot AS "courseCode",
             course_title_snapshot AS "courseTitle",
             stage_code_snapshot AS "stageCode",
             stage_label_snapshot AS "stageLabel",
             period_code_snapshot AS "periodCode",
             period_label_snapshot AS "periodLabel",
             classification_snapshot AS classification,
             course_level_snapshot AS level,
             semester_snapshot AS semester,
             credit_units_snapshot AS "creditUnits",
             is_required AS "isRequired"
        FROM student_academic_required_courses
       WHERE student_id = $1
       ORDER BY stage_code_snapshot NULLS LAST, period_code_snapshot NULLS LAST, course_code_snapshot
      `,
      [studentId]
    );
    return {
      assignment,
      courses: coursesRes.rows,
      ledger
    };
  } finally {
    client.release();
  }
}
async function listStudentCurriculumExceptions(studentIdInput) {
  const studentId = reqText2(studentIdInput, "Student ID", 200);
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    const res = await client.query(
      `
      SELECT id, student_id AS "studentId", mapping_id AS "mappingId",
             action, course_id AS "courseId", course_code_snapshot AS "courseCode",
             course_title_snapshot AS "courseTitle", course_level_snapshot AS level,
             semester_snapshot AS semester, credit_units_snapshot AS "creditUnits",
             reason, status, submitted_by AS "submittedBy", submitted_at AS "submittedAt",
             reviewed_by AS "reviewedBy", reviewed_at AS "reviewedAt",
             review_reason AS "reviewReason"
        FROM academic_student_curriculum_exceptions
       WHERE student_id = $1
       ORDER BY submitted_at DESC
      `,
      [studentId]
    );
    return res.rows;
  } finally {
    client.release();
  }
}
async function submitStudentCurriculumException(params) {
  const studentId = reqText2(params.studentId, "Student ID", 200);
  const courseId = reqText2(params.courseId, "Course ID", 200);
  const submittedBy = reqText2(params.submittedBy, "Submitter ID", 200);
  const reason = reqText2(params.reason, "Exception reason", 500);
  const courseCode = reqText2(params.courseCode, "Course code", 80);
  const courseTitle = reqText2(params.courseTitle, "Course title", 250);
  const level = reqText2(params.level, "Course level", 20);
  const semester = reqText2(params.semester, "Semester", 30);
  const action = params.action;
  if (action !== "ADD_COURSE" && action !== "EXCLUDE_COURSE") {
    throw new Error("Exception action must be ADD_COURSE or EXCLUDE_COURSE.");
  }
  if (level !== "ND I" && level !== "ND II") {
    throw new Error("Only ND I and ND II courses can be used for curriculum exceptions.");
  }
  if (semester !== "First Semester" && semester !== "Second Semester") {
    throw new Error("Course semester is invalid.");
  }
  if (!Number.isInteger(params.creditUnits) || params.creditUnits <= 0) {
    throw new Error("Course credit units are invalid.");
  }
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
      `student-curriculum-exception:${studentId}`
    ]);
    const currRes = await client.query(
      `
      SELECT a.mapping_id, a.programme_id, a.cohort_session
        FROM student_academic_curriculum_assignments a
        JOIN academic_curriculum_mappings m ON m.id = a.mapping_id
       WHERE a.student_id = $1 AND a.is_current = TRUE
         AND m.status = 'APPROVED' AND m.is_current = TRUE
       FOR UPDATE OF a
      `,
      [studentId]
    );
    if (currRes.rows.length === 0) {
      throw new Error(
        "The student must have a current approved curriculum assignment before submitting an exception."
      );
    }
    const current = currRes.rows[0];
    const mapRes = await client.query(
      `
      SELECT id, course_code_snapshot, course_title_snapshot,
             course_level_snapshot, semester_snapshot, credit_units_snapshot
        FROM academic_curriculum_mapping_courses
       WHERE mapping_id = $1 AND course_id = $2
      `,
      [current.mapping_id, courseId]
    );
    const mapped = mapRes.rows[0];
    if (action === "EXCLUDE_COURSE") {
      if (!mapped) {
        throw new Error(
          "EXCLUDE_COURSE must reference a compulsory course in the student current curriculum mapping."
        );
      }
      if (mapped.course_code_snapshot !== courseCode || mapped.course_title_snapshot !== courseTitle || mapped.course_level_snapshot !== level || mapped.semester_snapshot !== semester || Number(mapped.credit_units_snapshot) !== params.creditUnits) {
        throw new Error("Course details do not match the assigned curriculum snapshot.");
      }
      const reqRes = await client.query(
        "SELECT id, is_required FROM student_academic_required_courses WHERE student_id = $1 AND course_id = $2 FOR UPDATE",
        [studentId, courseId]
      );
      if (reqRes.rows.length === 0 || !reqRes.rows[0].is_required) {
        throw new Error("The mapped course is not currently an effective requirement for this student.");
      }
    } else {
      if (mapped) {
        throw new Error("ADD_COURSE must be a course not already included in the assigned curriculum.");
      }
      const dupRes = await client.query(
        "SELECT 1 FROM student_academic_required_courses WHERE student_id = $1 AND course_id = $2",
        [studentId, courseId]
      );
      if (dupRes.rows.length > 0) {
        throw new Error("This course already exists in the student requirement snapshot.");
      }
    }
    const exceptionId = newId("student-curriculum-exception");
    await client.query(
      `
      INSERT INTO academic_student_curriculum_exceptions
        (id, student_id, mapping_id, action, course_id, course_code_snapshot,
         course_title_snapshot, course_level_snapshot, semester_snapshot,
         credit_units_snapshot, is_compulsory_snapshot, reason, status, submitted_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,TRUE,$11,'SUBMITTED',$12)
      `,
      [
        exceptionId,
        studentId,
        current.mapping_id,
        action,
        courseId,
        courseCode,
        courseTitle,
        level,
        semester,
        params.creditUnits,
        reason,
        submittedBy
      ]
    );
    await client.query(
      `
      INSERT INTO academic_student_curriculum_exception_reviews
        (id, exception_id, action, actor_user_id, reason)
      VALUES ($1,$2,'SUBMITTED',$3,$4)
      `,
      [newId("exception-review"), exceptionId, submittedBy, reason]
    );
    await client.query("COMMIT");
    return {
      id: exceptionId,
      studentId,
      mappingId: String(current.mapping_id),
      action,
      courseId,
      status: "SUBMITTED"
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
    });
    throw err;
  } finally {
    client.release();
  }
}
async function reviewStudentCurriculumException(exceptionIdInput, reviewerIdInput, decision, reviewReasonInput) {
  const exceptionId = reqText2(exceptionIdInput, "Exception ID", 200);
  const reviewerId = reqText2(reviewerIdInput, "Reviewer ID", 200);
  if (decision !== "APPROVE" && decision !== "REJECT") {
    throw new Error("Decision must be APPROVE or REJECT.");
  }
  const reviewReason = (reviewReasonInput || "").trim() || null;
  if (decision === "REJECT" && !reviewReason) {
    throw new Error("A reason is required when rejecting an exception.");
  }
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
      `student-curriculum-exception-review:${exceptionId}`
    ]);
    const exRes = await client.query(
      "SELECT * FROM academic_student_curriculum_exceptions WHERE id = $1 FOR UPDATE",
      [exceptionId]
    );
    if (exRes.rows.length === 0) {
      throw new Error("Curriculum exception not found.");
    }
    const exception = exRes.rows[0];
    if (exception.status !== "SUBMITTED") {
      throw new Error("Only a SUBMITTED exception can be reviewed.");
    }
    if (exception.submitted_by === reviewerId) {
      throw new Error("The submitter cannot review their own curriculum exception.");
    }
    const nextStatus = decision === "APPROVE" ? "APPROVED" : "REJECTED";
    await client.query(
      `
      UPDATE academic_student_curriculum_exceptions
         SET status = $1, reviewed_by = $2, reviewed_at = NOW(), review_reason = $3
       WHERE id = $4
      `,
      [nextStatus, reviewerId, reviewReason, exceptionId]
    );
    await client.query(
      `
      INSERT INTO academic_student_curriculum_exception_reviews
        (id, exception_id, action, actor_user_id, reason)
      VALUES ($1,$2,$3,$4,$5)
      `,
      [newId("exception-review"), exceptionId, nextStatus, reviewerId, reviewReason]
    );
    if (decision === "APPROVE" && exception.action === "ADD_COURSE") {
      const aRes = await client.query(
        `
        SELECT programme_id, cohort_session
          FROM student_academic_curriculum_assignments
         WHERE student_id = $1 AND mapping_id = $2 AND is_current = TRUE
         FOR UPDATE
        `,
        [exception.student_id, exception.mapping_id]
      );
      if (aRes.rows.length === 0) {
        throw new Error(
          "The student curriculum assignment is no longer current; Registry review is required."
        );
      }
      const assignment = aRes.rows[0];
      await client.query(
        `
        INSERT INTO student_academic_required_courses
          (id, student_id, programme_id, cohort_session, course_id,
           course_code_snapshot, course_title_snapshot, course_level_snapshot,
           semester_snapshot, credit_units_snapshot, is_required, exception_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,TRUE,$11)
        `,
        [
          newId("student-required-course"),
          exception.student_id,
          assignment.programme_id,
          assignment.cohort_session,
          exception.course_id,
          exception.course_code_snapshot,
          exception.course_title_snapshot,
          exception.course_level_snapshot,
          exception.semester_snapshot,
          exception.credit_units_snapshot,
          exceptionId
        ]
      );
    }
    if (decision === "APPROVE" && exception.action === "EXCLUDE_COURSE") {
      const updRes = await client.query(
        `
        UPDATE student_academic_required_courses
           SET is_required = FALSE, exception_id = $1
         WHERE student_id = $2 AND course_id = $3
           AND mapping_course_id IS NOT NULL AND is_required = TRUE
         RETURNING id
        `,
        [exceptionId, exception.student_id, exception.course_id]
      );
      if ((updRes.rowCount ?? updRes.rows.length) !== 1) {
        throw new Error(
          "The mapped required course could not be excluded; Registry review is required."
        );
      }
    }
    await client.query("COMMIT");
    return {
      exceptionId,
      status: nextStatus,
      action: exception.action,
      studentId: String(exception.student_id)
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
    });
    throw err;
  } finally {
    client.release();
  }
}
async function initializeStudentProgressionPg(params) {
  const studentId = reqText2(params.studentId, "Student ID");
  const programmeId = reqText2(params.programmeId, "Programme ID");
  const academicSession = reqText2(params.academicSession, "Academic session");
  const decidedBy = reqText2(params.decidedBy, "Decision maker");
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
      `progression:${studentId}`
    ]);
    const exRes = await client.query(
      "SELECT programme_id, current_stage, progression_status, current_session, extension_year FROM student_academic_progression WHERE student_id = $1 FOR UPDATE",
      [studentId]
    );
    if (exRes.rows.length > 0) {
      const existing = exRes.rows[0];
      if (existing.programme_id !== programmeId) {
        throw new Error("The existing progression programme does not match the student programme.");
      }
      await client.query("COMMIT");
      return { created: false, progression: existing };
    }
    const aRes = await client.query(
      `
      SELECT a.programme_id, COUNT(r.id)::int AS required_count
        FROM student_academic_curriculum_assignments a
        LEFT JOIN student_academic_required_courses r
          ON r.student_id = a.student_id AND r.is_required = TRUE
       WHERE a.student_id = $1 AND a.is_current = TRUE
       GROUP BY a.programme_id
      `,
      [studentId]
    );
    if (aRes.rows.length === 0) {
      throw new Error(
        "A current approved curriculum assignment is required before progression can be initialized."
      );
    }
    const assignment = aRes.rows[0];
    if (assignment.programme_id !== programmeId) {
      throw new Error("The curriculum assignment programme does not match the student programme.");
    }
    if (Number(assignment.required_count) < 1) {
      throw new Error("The student has no effective required-course snapshots.");
    }
    const progressionId = newId("progression");
    const historyId = newId("progression-history");
    await client.query(
      `
      INSERT INTO student_academic_progression
        (id, student_id, programme_id, current_stage, progression_status, current_session, extension_year)
      VALUES ($1, $2, $3, 'ND_I', 'ACTIVE', $4, 0)
      `,
      [progressionId, studentId, programmeId, academicSession]
    );
    await client.query(
      `
      INSERT INTO academic_progression_history
        (id, student_id, programme_id, from_stage, to_stage, from_status, to_status,
         academic_session, extension_year, decision_type, outstanding_course_ids,
         missing_result_course_ids, reason, decided_by, idempotency_key)
      VALUES ($1, $2, $3, NULL, 'ND_I', NULL, 'ACTIVE', $4, 0, 'INITIAL_RECORD',
              '[]'::jsonb, '[]'::jsonb, 'Initial ND academic progression record',
              $5, $6)
      `,
      [
        historyId,
        studentId,
        programmeId,
        academicSession,
        decidedBy,
        `progression-initial:${studentId}`
      ]
    );
    await client.query("COMMIT");
    return {
      created: true,
      progression: {
        id: progressionId,
        student_id: studentId,
        programme_id: programmeId,
        current_stage: "ND_I",
        progression_status: "ACTIVE",
        current_session: academicSession,
        extension_year: 0
      }
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
    });
    throw err;
  } finally {
    client.release();
  }
}
async function getAcademicResultSourceFreshness() {
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    const res = await client.query(`
      SELECT source_name, last_successful_sync_at, source_watermark,
             is_complete, failure_reason
        FROM academic_result_source_sync
       WHERE id = 'primary'
    `);
    if (res.rows.length === 0) {
      throw new Error("Academic result source freshness has not been initialized.");
    }
    const row = res.rows[0];
    let lastSync = row.last_successful_sync_at;
    let fresh = false;
    let lastSyncIso = null;
    if (lastSync !== null && lastSync !== void 0) {
      const dateObj = lastSync instanceof Date ? lastSync : new Date(String(lastSync));
      lastSyncIso = dateObj.toISOString().replace(/\.\d{3}Z$/, "Z");
      const ageSeconds = (Date.now() - dateObj.getTime()) / 1e3;
      fresh = ageSeconds <= MAX_SOURCE_AGE_SECONDS;
    }
    const isComplete = Boolean(row.is_complete);
    return {
      sourceName: String(row.source_name),
      lastSuccessfulSyncAt: lastSyncIso,
      sourceWatermark: row.source_watermark ? String(row.source_watermark) : null,
      isComplete,
      isFresh: isComplete && fresh,
      failureReason: row.failure_reason ? String(row.failure_reason) : null
    };
  } finally {
    client.release();
  }
}
async function listAuthoritativePublishedAcademicResults(params = {}) {
  const freshness = await getAcademicResultSourceFreshness();
  if (!freshness.isFresh || !freshness.sourceWatermark) {
    throw new Error("AUTHORITATIVE_RESULT_SOURCE_UNAVAILABLE");
  }
  const conditions = [];
  const values = [];
  if (params.studentId) {
    values.push(reqText2(params.studentId, "Student ID"));
    conditions.push(`student_id = $${values.length}`);
  }
  if (params.courseId) {
    values.push(reqText2(params.courseId, "Course ID"));
    conditions.push(`course_id = $${values.length}`);
  }
  if (params.academicSession) {
    values.push(reqText2(params.academicSession, "Academic session", 40));
    conditions.push(`academic_session = $${values.length}`);
  }
  if (params.semester) {
    if (params.semester !== "First Semester" && params.semester !== "Second Semester") {
      throw new Error("Semester is invalid.");
    }
    values.push(params.semester);
    conditions.push(`semester = $${values.length}`);
  }
  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    const res = await client.query(
      `
      SELECT result_attempt_id, legacy_result_id, student_id, course_id,
             academic_session, semester, attempt_number, ca_score,
             exam_score, total_score, grade, grade_point, published_at
        FROM academic_authoritative_published_results
        ${whereSql}
       ORDER BY student_id, course_id, academic_session, semester, attempt_number
      `,
      values
    );
    return { freshness, results: res.rows };
  } finally {
    client.release();
  }
}
async function listAcademicResultAttempts(params = {}) {
  const conditions = [];
  const values = [];
  if (params.studentId) {
    values.push(reqText2(params.studentId, "Student ID"));
    conditions.push(`a.student_id = $${values.length}`);
  }
  if (params.courseId) {
    values.push(reqText2(params.courseId, "Course ID"));
    conditions.push(`a.course_id = $${values.length}`);
  }
  if (params.academicSession) {
    values.push(reqText2(params.academicSession, "Academic session", 40));
    conditions.push(`a.academic_session = $${values.length}`);
  }
  if (params.semester) {
    if (params.semester !== "First Semester" && params.semester !== "Second Semester") {
      throw new Error("Semester is invalid.");
    }
    values.push(params.semester);
    conditions.push(`a.semester = $${values.length}`);
  }
  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    const res = await client.query(
      `
      SELECT a.id AS result_attempt_id, a.legacy_result_id, a.student_id,
             a.course_id, a.academic_session, a.semester, a.attempt_number,
             a.ca_score, a.exam_score, a.total_score, a.grade, a.grade_point,
             a.entered_by, a.created_at, latest.event_type AS latest_event_type,
             latest.actor_user_id AS latest_event_actor_user_id,
             latest.reason AS latest_event_reason, latest.created_at AS latest_event_at
        FROM academic_result_attempts a
        LEFT JOIN LATERAL (
          SELECT e.event_type, e.actor_user_id, e.reason, e.created_at
            FROM academic_result_events e
           WHERE e.result_attempt_id = a.id
           ORDER BY e.event_sequence DESC LIMIT 1
        ) latest ON TRUE
        ${whereSql}
       ORDER BY a.student_id, a.course_id, a.academic_session, a.semester, a.attempt_number
      `,
      values
    );
    return res.rows;
  } finally {
    client.release();
  }
}
async function appendAcademicResultEvent(params) {
  const resultAttemptId = reqText2(params.resultAttemptId, "Result attempt ID");
  const actorUserId = reqText2(params.actorUserId, "Actor ID");
  const idempotencyKey = reqText2(params.idempotencyKey, "Idempotency key", 200);
  const cleanReason = (params.reason || "").trim() || null;
  const allowedEvents = /* @__PURE__ */ new Set([
    "SUBMITTED",
    "VERIFIED",
    "APPROVED",
    "PUBLISHED",
    "INVALIDATED",
    "CANCELLED"
  ]);
  if (!allowedEvents.has(params.eventType)) {
    throw new Error("Academic result event type is invalid.");
  }
  if ((params.eventType === "INVALIDATED" || params.eventType === "CANCELLED") && !cleanReason) {
    throw new Error("A reason is required to invalidate or cancel a published result.");
  }
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    await client.query("BEGIN");
    const existingRes = await client.query(
      `
      SELECT id, result_attempt_id, event_type, actor_user_id, reason, created_at
        FROM academic_result_events
       WHERE idempotency_key = $1
      `,
      [idempotencyKey]
    );
    if (existingRes.rows.length > 0) {
      const existing = existingRes.rows[0];
      if (existing.result_attempt_id !== resultAttemptId || existing.event_type !== params.eventType || existing.actor_user_id !== actorUserId || (existing.reason || null) !== cleanReason) {
        throw new Error("Idempotency key was already used for a different result event.");
      }
      await client.query("COMMIT");
      return { created: false, event: existing };
    }
    const attRes = await client.query(
      "SELECT id FROM academic_result_attempts WHERE id = $1 FOR UPDATE",
      [resultAttemptId]
    );
    if (attRes.rows.length === 0) {
      throw new Error("Academic result attempt not found.");
    }
    const insRes = await client.query(
      `
      INSERT INTO academic_result_events
        (id, result_attempt_id, event_type, actor_user_id, reason, idempotency_key)
      VALUES ($1,$2,$3,$4,$5,$6)
      RETURNING id, result_attempt_id, event_type, actor_user_id, reason, created_at
      `,
      [
        newId("result-event"),
        resultAttemptId,
        params.eventType,
        actorUserId,
        cleanReason,
        idempotencyKey
      ]
    );
    await client.query("COMMIT");
    return { created: true, event: insRes.rows[0] };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
    });
    throw err;
  } finally {
    client.release();
  }
}
async function approveExtensionYearThreeManagementPass(params) {
  const studentId = reqText2(params.studentId, "Student ID");
  const academicSession = reqText2(params.academicSession, "Academic session");
  const approverUserId = reqText2(params.approverUserId, "Approver ID");
  const reason = reqText2(params.reason, "Management-pass reason");
  const outstanding = Array.from(
    new Set(params.outstandingCourseIds.map((c) => reqText2(c, "Outstanding course ID")))
  );
  const missing = Array.from(
    new Set(params.missingResultCourseIds.map((c) => reqText2(c, "Missing-result course ID")))
  );
  if (outstanding.length === 0) {
    throw new Error("Management pass is available only when required courses remain outstanding.");
  }
  if (missing.some((c) => !outstanding.includes(c))) {
    throw new Error("Missing-result courses must also be listed as outstanding.");
  }
  const client = await getPgClient();
  if (!client) throw new Error("PostgreSQL is not configured.");
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
      `progression:${studentId}`
    ]);
    const pRes = await client.query(
      "SELECT * FROM student_academic_progression WHERE student_id = $1 FOR UPDATE",
      [studentId]
    );
    if (pRes.rows.length === 0) {
      throw new Error("Student progression record not found.");
    }
    const current = pRes.rows[0];
    if (current.current_stage !== "EXTENSION_3" || current.progression_status !== "EXTENSION" || Number(current.extension_year) !== 3) {
      throw new Error("Management pass is available only to students currently in Extension Year 3.");
    }
    const reqRes = await client.query(
      "SELECT course_id, programme_id FROM student_academic_required_courses WHERE student_id = $1 AND is_required = TRUE",
      [studentId]
    );
    if (reqRes.rows.length === 0) {
      throw new Error("No effective required-course snapshots exist for this student.");
    }
    const reqIds = new Set(reqRes.rows.map((r) => String(r.course_id)));
    if (reqRes.rows.some((r) => r.programme_id !== current.programme_id)) {
      throw new Error("The progression programme does not match the student required-course snapshots.");
    }
    if (outstanding.some((c) => !reqIds.has(c))) {
      throw new Error("An outstanding course does not belong to the student required-course snapshots.");
    }
    const historyId = newId("progression-history");
    const key = `management-pass:${studentId}`;
    await client.query(
      `
      INSERT INTO academic_progression_history
        (id, student_id, programme_id, from_stage, to_stage, from_status, to_status,
         academic_session, extension_year, decision_type, outstanding_course_ids,
         missing_result_course_ids, reason, decided_by, approved_by, idempotency_key)
      VALUES ($1,$2,$3,'EXTENSION_3','GRADUATED','EXTENSION','GRADUATED',
              $4,3,'MANAGEMENT_APPROVED_PASS',$5::jsonb,$6::jsonb,$7,$8,$9,$10)
      `,
      [
        historyId,
        studentId,
        current.programme_id,
        academicSession,
        JSON.stringify(outstanding),
        JSON.stringify(missing),
        reason,
        approverUserId,
        approverUserId,
        key
      ]
    );
    await client.query(
      `
      UPDATE student_academic_progression
         SET current_stage = 'GRADUATED', progression_status = 'GRADUATED',
             current_session = $1, updated_at = NOW()
       WHERE student_id = $2
      `,
      [academicSession, studentId]
    );
    await client.query(
      `
      INSERT INTO academic_management_pass_approvals
        (id, student_id, extension_year, approved_by, approval_reason, history_id)
      VALUES ($1,$2,3,$3,$4,$5)
      `,
      [newId("management-pass-approval"), studentId, approverUserId, reason, historyId]
    );
    await client.query("COMMIT");
    return {
      studentId,
      status: "GRADUATED",
      decisionType: "MANAGEMENT_APPROVED_PASS",
      historyId
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
    });
    throw err;
  } finally {
    client.release();
  }
}

// server/routes/api.ts
var apiRouter = Router();
apiRouter.use((req, res, next) => {
  if (process.env.EDOCASTI_READ_ONLY_DATA === "true" && !["GET", "HEAD", "OPTIONS"].includes(req.method.toUpperCase())) {
    return res.status(403).json({
      success: false,
      message: "This application is running in read-only inspection mode."
    });
  }
  next();
});
function clientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded || req.ip || "unknown";
  return String(raw).split(",")[0].trim();
}
function requireExactSuperAdmin(req, res, next) {
  const actor = req.user;
  if (!actor) {
    return res.status(401).json({ success: false, message: "Authentication required." });
  }
  if (!canManageStagingDemoData(actor.role)) {
    return res.status(403).json({
      success: false,
      message: "Only the SUPER_ADMIN role may manage staging demo data."
    });
  }
  return next();
}
function isProfilePhotoLocked(state, user) {
  if (!user) return false;
  const userId = user.id;
  if (user.role === "STUDENT") return true;
  if ((state.students || []).some((s) => s.userId === userId)) return true;
  if ((state.applications || []).some(
    (a) => a.userId === userId && (a.status === "OFFERED" || a.status === "ACCEPTED" || a.status === "ADMITTED") && !a.isUnlockedForEdit
  )) {
    return true;
  }
  return false;
}
function serializeAuthUser(state, user) {
  return {
    id: user.id,
    username: user.username || "",
    email: user.email,
    fullName: user.fullName,
    role: user.role,
    phone: user.phone,
    photoUrl: user.photoUrl,
    schoolId: user.schoolId || (user.departmentId ? getDepartmentSchoolId(state, user.departmentId) : void 0),
    departmentId: user.departmentId,
    photoLocked: isProfilePhotoLocked(state, user),
    createdAt: user.createdAt,
    lastLogin: user.lastLogin
  };
}
function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}
var ALLOWED_USER_ROLES = /* @__PURE__ */ new Set([
  "SUPER_ADMIN",
  "INSTITUTION_ADMIN",
  "RECTOR",
  "REGISTRAR",
  "DEAN",
  "ADMISSIONS_OFFICER",
  "HOD",
  "LECTURER",
  "EXAM_OFFICER",
  "BURSAR",
  "STUDENT",
  "APPLICANT"
]);
function countActiveSuperAdmins(state) {
  return (state.users || []).filter(
    (u) => u.role === "SUPER_ADMIN" && u.isActive !== false && !u.isLocked
  ).length;
}
function enrichResultWithCourse(state, r) {
  const course = (state.courses || []).find((c) => c.id === r.courseId);
  return {
    ...r,
    courseCode: course?.code || r.courseCode || r.courseId,
    courseTitle: course?.title || r.courseTitle || "Untitled Course",
    creditUnits: course ? Number(course.creditUnits ?? 3) : Number(r.creditUnits ?? 3),
    courseLevel: course?.level || r.level || "",
    courseSemester: course?.semester || r.semester || "First Semester"
  };
}
function sanitizeResultForStudent(state, r) {
  const enriched = enrichResultWithCourse(state, r);
  const isPublished = r.status === "PUBLISHED";
  const gradePoint = isPublished ? Number(enriched.gradePoint ?? 0) : null;
  const remark = isPublished ? gradePoint !== null && gradePoint > 0 ? "Pass" : "Fail" : null;
  return {
    id: enriched.id,
    courseId: enriched.courseId,
    courseCode: enriched.courseCode,
    courseTitle: enriched.courseTitle,
    creditUnits: enriched.creditUnits,
    courseLevel: enriched.courseLevel,
    courseSemester: enriched.courseSemester,
    studentId: enriched.studentId,
    matricNumber: enriched.matricNumber,
    studentName: enriched.studentName,
    session: enriched.session,
    semester: enriched.courseSemester || enriched.semester,
    totalScore: isPublished ? enriched.totalScore : null,
    grade: isPublished ? enriched.grade : null,
    gradePoint,
    remark,
    status: enriched.status,
    publishedAt: isPublished ? enriched.publishedAt : void 0,
    hideScoreBreakdown: true
  };
}
function resolveOptionalUserFromReq(req) {
  const authHeader = String(req.headers.authorization || "");
  const queryToken = typeof req.query?.token === "string" ? req.query.token : "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : queryToken;
  if (!token) return null;
  try {
    const decoded = jwt2.verify(token, JWT_SECRET, { algorithms: ["HS256"] });
    const user = (db.getState().users || []).find((u) => u.id === decoded.sub);
    if (!user || user.isActive === false || user.isLocked) return null;
    return user;
  } catch {
    return null;
  }
}
apiRouter.get(
  "/staging/demo-data/status",
  authenticateToken,
  requireExactSuperAdmin,
  (_req, res) => {
    try {
      return res.json(getDemoSeedStatus());
    } catch (err) {
      return res.status(403).json({
        success: false,
        message: err?.message || "Demo data controls unavailable."
      });
    }
  }
);
apiRouter.post(
  "/staging/demo-data/seed",
  authenticateToken,
  requireExactSuperAdmin,
  (req, res) => {
    try {
      const actor = req.user;
      return res.json(seedDemoAcademicData({ id: actor.id, email: actor.email }));
    } catch (err) {
      return res.status(409).json({
        success: false,
        message: err?.message || "Unable to seed demo data."
      });
    }
  }
);
apiRouter.post(
  "/staging/demo-data/unseed",
  authenticateToken,
  requireExactSuperAdmin,
  (req, res) => {
    try {
      const actor = req.user;
      return res.json(unseedDemoAcademicData({ id: actor.id, email: actor.email }));
    } catch (err) {
      return res.status(409).json({
        success: false,
        message: err?.message || "Unable to unseed demo data."
      });
    }
  }
);
apiRouter.post(
  "/staging/demo-data/preserve-student-cleanup",
  authenticateToken,
  requireExactSuperAdmin,
  (req, res) => {
    try {
      const actor = req.user;
      return res.json(preserveEditedDemoStudentAndClean({ id: actor.id, email: actor.email }));
    } catch (err) {
      return res.status(409).json({
        success: false,
        message: err?.message || "Unable to safely clean demo data."
      });
    }
  }
);
apiRouter.post(
  "/staging/demo-data/empty-except-users",
  authenticateToken,
  requireExactSuperAdmin,
  (req, res) => {
    try {
      const actor = req.user;
      return res.json(emptyDatabaseExceptUsers({ id: actor.id, email: actor.email }));
    } catch (err) {
      return res.status(400).json({
        success: false,
        message: err?.message || "Unable to empty database."
      });
    }
  }
);
apiRouter.post(
  "/staging/demo-data/reseed-defaults",
  authenticateToken,
  requireExactSuperAdmin,
  (req, res) => {
    try {
      const actor = req.user;
      return res.json(reseedDatabaseDefaultsPreservingUsers({ id: actor.id, email: actor.email }));
    } catch (err) {
      return res.status(400).json({
        success: false,
        message: err?.message || "Unable to reseed default data."
      });
    }
  }
);
apiRouter.post(
  "/staging/demo-data/seed-general-agric",
  authenticateToken,
  requireExactSuperAdmin,
  (req, res) => {
    try {
      const actor = req.user;
      return res.json(seedGeneralAgricDepartmentAndProgramme({ id: actor.id, email: actor.email }));
    } catch (err) {
      return res.status(400).json({
        success: false,
        message: err?.message || "Unable to seed General Agriculture programme data."
      });
    }
  }
);
apiRouter.get(
  "/search",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN"),
  (req, res) => {
    const q = String(req.query.q || "").trim().toLowerCase();
    const state = db.getState();
    const matchedStudents = [];
    for (const s of state.students || []) {
      const u = (state.users || []).find((usr) => usr.id === s.userId);
      const prog = (state.programmes || []).find((p) => p.id === s.programmeId);
      const item = {
        id: s.id,
        matricNumber: s.matricNumber || "",
        fullName: u ? u.fullName || "Student" : "Student",
        email: u ? u.email || "" : "",
        programmeName: prog ? prog.name || "" : "",
        level: s.level,
        cgpa: s.cgpa,
        type: "STUDENT"
      };
      if (!q || item.fullName.toLowerCase().includes(q) || item.matricNumber.toLowerCase().includes(q) || item.programmeName.toLowerCase().includes(q) || item.email.toLowerCase().includes(q)) {
        matchedStudents.push(item);
        if (matchedStudents.length >= 6) break;
      }
    }
    const matchedApplicants = [];
    for (const a of state.applications || []) {
      const prog = (state.programmes || []).find((p) => p.id === a.programmeId);
      const item = {
        id: a.id,
        applicationNumber: a.applicationNumber || "",
        fullName: `${a.firstName || ""} ${a.lastName || ""}`.trim(),
        email: a.email || "",
        programmeName: prog ? prog.name || "" : "",
        status: a.status,
        type: "APPLICANT"
      };
      if (!q || item.fullName.toLowerCase().includes(q) || item.applicationNumber.toLowerCase().includes(q) || item.programmeName.toLowerCase().includes(q) || item.email.toLowerCase().includes(q)) {
        matchedApplicants.push(item);
        if (matchedApplicants.length >= 6) break;
      }
    }
    const matchedCourses = [];
    for (const c of state.courses || []) {
      if (!q || String(c.code || "").toLowerCase().includes(q) || String(c.title || "").toLowerCase().includes(q) || String(c.lecturerName || "").toLowerCase().includes(q)) {
        matchedCourses.push({
          id: c.id,
          code: c.code,
          title: c.title,
          creditUnits: c.creditUnits,
          level: c.level,
          semester: c.semester,
          lecturerName: c.lecturerName,
          type: "COURSE"
        });
        if (matchedCourses.length >= 6) break;
      }
    }
    const standardDocuments = [
      {
        id: "doc-admission",
        title: "Provisional Offer of Admission Letter",
        category: "Admissions Office",
        slipType: "ADMISSION_LETTER",
        description: "Official letter for accepted candidates with security seal",
        type: "DOCUMENT"
      },
      {
        id: "doc-reg",
        title: "Course Registration & Examination Clearance Slip",
        category: "Academic Registry",
        slipType: "COURSE_REGISTRATION",
        description: "Semester approved course enrollment signed by HOD",
        type: "DOCUMENT"
      },
      {
        id: "doc-receipt",
        title: "Official Bursary Electronic Payment Receipt",
        category: "Bursary & Accounts",
        slipType: "PAYMENT_RECEIPT",
        description: "Verified Remita payment acknowledgment and clearance slip",
        type: "DOCUMENT"
      },
      {
        id: "doc-result",
        title: "Official Statement of Academic Results / Transcript",
        category: "Examination Office",
        slipType: "RESULT_SLIP",
        description: "Senate moderated semester grades and CGPA transcript",
        type: "DOCUMENT"
      },
      {
        id: "doc-idcard",
        title: "Student Identity Card Credential",
        category: "Security & Registry",
        slipType: "STUDENT_ID",
        description: "Digital institutional barcode ID card",
        type: "DOCUMENT"
      }
    ].filter(
      (d) => !q || d.title.toLowerCase().includes(q) || d.category.toLowerCase().includes(q) || d.description.toLowerCase().includes(q)
    );
    const portalSections = [
      { title: "Public College Overview", tab: "public", subSection: "overview", description: "About EDOCASTI, departments, mission and campuses" },
      { title: "Departments & Academic Programmes", tab: "public", subSection: "programmes", description: "Agricultural, Applied Science and Engineering courses" },
      { title: "Online Admission Screening Form", tab: "admissions", subSection: "form", description: "Submit biodata and O-Level WAEC/NECO results" },
      { title: "Applicant Screening Register", tab: "admissions", subSection: "screening", description: "Vetting queue for Admissions Committee & Registrar" },
      { title: "Student Course Registration", tab: "student", subSection: "courses", description: "Enroll semester credit units and submit to HOD" },
      { title: "Semester Published Results", tab: "student", subSection: "results", description: "View CGPA breakdown and Senate approved grades" },
      { title: "Bursary Fee Settlement", tab: "student", subSection: "finance", description: "Pay tuition fees online via Remita" },
      { title: "Continuous Assessment Grade Entry", tab: "lecturer", subSection: "scores", description: "Lecturer marks input for CA (40) and Exam (60)" },
      { title: "Practical Farm & Lab Attendance", tab: "lecturer", subSection: "attendance", description: "Register attendees for demonstration farms & workshops" },
      { title: "Executive Management Analytics", tab: "admin", subSection: "analytics", description: "Institutional KPIs, revenue and departmental charts" },
      { title: "Institutional Settings & Session", tab: "admin", subSection: "settings", description: "Configure academic session, semester and registration windows" },
      { title: "User Roles & Access Control (RBAC)", tab: "admin", subSection: "users", description: "Manage accounts, lockouts and role provisioning" },
      { title: "Security & Governance Audit Trail", tab: "admin", subSection: "audit", description: "Tamper-resistant activity logs of all critical actions" },
      { title: "Content Management Module (CMS)", tab: "admin", subSection: "cms", description: "Publish news articles, manage bulletins and hero slideshow" },
      { title: "College News & Press Releases", tab: "public", subSection: "news", description: "Official announcements, agriculture research news and campus notices" }
    ].filter(
      (s) => !q || s.title.toLowerCase().includes(q) || s.description.toLowerCase().includes(q) || s.tab.toLowerCase().includes(q)
    );
    return res.json({
      success: true,
      query: q,
      results: {
        students: matchedStudents,
        applicants: matchedApplicants,
        courses: matchedCourses,
        documents: standardDocuments,
        sections: portalSections
      }
    });
  }
);
apiRouter.post("/auth/login", (req, res) => {
  const { email, username, identifier, password } = req.body || {};
  const loginRaw = String(identifier || email || username || "").trim();
  if (!loginRaw || !password) {
    return res.status(400).json({ success: false, message: "Email/username and password are required." });
  }
  const state = db.getState();
  const reqEmail = loginRaw.toLowerCase();
  const normalizedReqEmail = reqEmail.replace("@edocasti.edu.ng", "@edocas.edu.ng");
  const user = (state.users || []).find((u) => {
    const uEmail = String(u.email || "").toLowerCase().trim();
    const uUsername = String(u.username || "").toLowerCase().trim();
    return uEmail === reqEmail || uUsername && uUsername === reqEmail || uEmail.replace("@edocasti.edu.ng", "@edocas.edu.ng") === normalizedReqEmail;
  });
  const ip = clientIp(req);
  if (!user) {
    db.logAudit({
      action: "LOGIN_FAILED",
      resource: "AUTH",
      details: { email, reason: "User not found" },
      ipAddress: ip
    });
    return res.status(401).json({ success: false, message: "Invalid email or password." });
  }
  if (user.isLocked) {
    db.logAudit({
      userId: user.id,
      userEmail: user.email,
      action: "LOGIN_BLOCKED_LOCKED",
      resource: "AUTH",
      details: { email },
      ipAddress: ip
    });
    return res.status(403).json({
      success: false,
      message: "Account is locked. Please contact the ICT Administrator."
    });
  }
  if (user.isActive === false) {
    return res.status(403).json({ success: false, message: "Account is deactivated." });
  }
  if (!verifyPassword(String(password), String(user.passwordHash || ""))) {
    user.failedLoginAttempts = Number(user.failedLoginAttempts || 0) + 1;
    if (user.failedLoginAttempts >= 5) {
      user.isLocked = true;
    }
    db.saveState();
    db.logAudit({
      userId: user.id,
      userEmail: user.email,
      action: "LOGIN_FAILED_PASSWORD",
      resource: "AUTH",
      details: { email, attempts: user.failedLoginAttempts },
      ipAddress: ip
    });
    return res.status(401).json({
      success: false,
      message: user.isLocked ? "Account locked after 5 failed attempts." : "Invalid email or password."
    });
  }
  user.failedLoginAttempts = 0;
  user.lastLogin = utcNowIso();
  db.saveState();
  const token = generateToken(user);
  db.logAudit({
    userId: user.id,
    userEmail: user.email,
    action: "LOGIN_SUCCESS",
    resource: "AUTH",
    details: { role: user.role },
    ipAddress: ip
  });
  return res.json({
    success: true,
    token,
    user: serializeAuthUser(state, user)
  });
});
apiRouter.post("/auth/register-applicant", (req, res) => {
  const { email, password, fullName, phone, photoUrl, username } = req.body || {};
  if (!email || !password || !fullName) {
    return res.status(400).json({
      success: false,
      message: "Email, password, and full name are required."
    });
  }
  const state = db.getState();
  const cleanEmail = String(email).toLowerCase().trim();
  const cleanUsername = String(username || cleanEmail.split("@")[0] || "").toLowerCase().trim();
  if ((state.users || []).some((u) => String(u.email || "").toLowerCase() === cleanEmail)) {
    return res.status(409).json({
      success: false,
      message: "An account with this email address already exists."
    });
  }
  if (cleanUsername && (state.users || []).some((u) => String(u.username || "").toLowerCase() === cleanUsername)) {
    return res.status(409).json({
      success: false,
      message: "This username is already taken."
    });
  }
  const newUser = {
    id: `usr-app-${Date.now()}`,
    username: cleanUsername || void 0,
    email: cleanEmail,
    passwordHash: hashPassword(String(password)),
    fullName: String(fullName).trim(),
    phone: phone || "",
    photoUrl: photoUrl || "",
    role: "APPLICANT",
    isActive: true,
    isLocked: false,
    failedLoginAttempts: 0,
    createdAt: utcNowIso()
  };
  if (!Array.isArray(state.users)) state.users = [];
  state.users.push(newUser);
  db.saveState();
  db.logAudit({
    userId: newUser.id,
    userEmail: newUser.email,
    action: "APPLICANT_ACCOUNT_CREATED",
    resource: "USER",
    details: { fullName: newUser.fullName },
    ipAddress: clientIp(req)
  });
  const token = generateToken(newUser);
  return res.status(201).json({
    success: true,
    token,
    user: serializeAuthUser(state, newUser)
  });
});
apiRouter.get("/auth/me", authenticateToken, (req, res) => {
  const state = db.getState();
  return res.json({
    success: true,
    user: serializeAuthUser(state, req.user)
  });
});
apiRouter.put("/auth/profile", authenticateToken, (req, res) => {
  const state = db.getState();
  const user = (state.users || []).find((u) => u.id === req.user.id);
  if (!user) {
    return res.status(404).json({ success: false, message: "User not found." });
  }
  const body = req.body || {};
  const std = (state.students || []).find((s) => s.userId === user.id);
  const app = (state.applications || []).find((a) => a.userId === user.id);
  if ("photoUrl" in body && body.photoUrl !== void 0 && body.photoUrl !== null) {
    const photoUrl = String(body.photoUrl);
    const existingPhotos = /* @__PURE__ */ new Set([
      String(user.photoUrl || ""),
      String(std?.photoUrl || ""),
      String(app?.photoUrl || "")
    ]);
    if (isProfilePhotoLocked(state, user) && (!existingPhotos.has(photoUrl) || photoUrl !== String(user.photoUrl || ""))) {
      return res.status(403).json({
        success: false,
        message: "Profile picture cannot be modified after admission has been offered."
      });
    }
  }
  if ("fullName" in body && body.fullName !== void 0 && body.fullName !== null) {
    user.fullName = String(body.fullName).trim();
  }
  if ("phone" in body && body.phone !== void 0 && body.phone !== null) {
    user.phone = body.phone;
  }
  if ("photoUrl" in body && body.photoUrl !== void 0 && body.photoUrl !== null && !isProfilePhotoLocked(state, user)) {
    const photoUrl = body.photoUrl;
    user.photoUrl = photoUrl;
    if (std) std.photoUrl = photoUrl;
    if (app) app.photoUrl = photoUrl;
  }
  db.saveState();
  return res.json({
    success: true,
    user: serializeAuthUser(state, user)
  });
});
apiRouter.post("/auth/change-password", authenticateToken, (req, res) => {
  const { currentPassword = "", newPassword = "" } = req.body || {};
  const user = req.user;
  if (!verifyPassword(String(currentPassword), String(user.passwordHash || ""))) {
    return res.status(400).json({ success: false, message: "Incorrect current password." });
  }
  if (!newPassword || String(newPassword).length < 6) {
    return res.status(400).json({
      success: false,
      message: "New password must be at least 6 characters."
    });
  }
  user.passwordHash = hashPassword(String(newPassword));
  db.saveState();
  db.logAudit({
    userId: user.id,
    userEmail: user.email,
    action: "PASSWORD_CHANGED",
    resource: "AUTH",
    details: {},
    ipAddress: clientIp(req)
  });
  return res.json({ success: true, message: "Password updated successfully." });
});
apiRouter.post("/auth/forgot-password", (req, res) => {
  const cleanEmail = String((req.body || {}).email || "").toLowerCase().trim();
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return res.status(400).json({
      success: false,
      message: "Please enter a valid email address."
    });
  }
  const state = db.getState();
  if (!Array.isArray(state.passwordResetTokens)) {
    state.passwordResetTokens = [];
  }
  const nowMs = Date.now();
  state.passwordResetTokens = state.passwordResetTokens.filter(
    (t) => !t.usedAt && new Date(t.expiresAt).getTime() > nowMs
  );
  const user = (state.users || []).find(
    (u) => String(u.email || "").toLowerCase() === cleanEmail
  );
  let devResetToken;
  if (user && user.isActive !== false) {
    const rawToken = crypto5.randomBytes(32).toString("hex");
    const tokenHash = crypto5.createHash("sha256").update(rawToken).digest("hex");
    const expiresAt = new Date(nowMs + 15 * 60 * 1e3).toISOString().replace(/\.\d{3}Z$/, "Z");
    state.passwordResetTokens = state.passwordResetTokens.filter(
      (t) => t.userId !== user.id
    );
    state.passwordResetTokens.push({
      id: `prt-${nowMs}-${randomInt(100, 999)}`,
      userId: user.id,
      email: user.email,
      tokenHash,
      expiresAt,
      createdAt: utcNowIso(),
      usedAt: null
    });
    db.saveState();
    db.logAudit({
      userId: user.id,
      userEmail: user.email,
      action: "PASSWORD_RESET_REQUESTED",
      resource: "AUTH",
      details: { expiresAt },
      ipAddress: clientIp(req)
    });
    const isProd = process.env.NODE_ENV === "production";
    const disableDemo = process.env.EDOCASTI_DISABLE_DEMO_CONTROLS === "true";
    if (!isProd && !disableDemo) {
      devResetToken = rawToken;
    }
  } else {
    db.saveState();
  }
  return res.json({
    success: true,
    message: "If an active account matches that email address, a time-limited reset token has been generated (15-minute expiry). In environments without an outbound email relay, contact the ICT/Registry Helpdesk for your reset token.",
    ...devResetToken ? {
      devResetToken,
      expiresInMinutes: 15,
      deliveryMode: "STAGING_PREVIEW"
    } : {}
  });
});
apiRouter.post("/auth/reset-password", (req, res) => {
  const { token = "", newPassword = "" } = req.body || {};
  const cleanToken = String(token || "").trim();
  const cleanPassword = String(newPassword || "");
  if (!cleanToken || cleanToken.length < 16) {
    return res.status(400).json({
      success: false,
      message: "A valid password reset token is required."
    });
  }
  if (cleanPassword.length < 6) {
    return res.status(400).json({
      success: false,
      message: "New password must be at least 6 characters long."
    });
  }
  const state = db.getState();
  if (!Array.isArray(state.passwordResetTokens)) {
    state.passwordResetTokens = [];
  }
  const tokenHash = crypto5.createHash("sha256").update(cleanToken).digest("hex");
  const record = state.passwordResetTokens.find((t) => t.tokenHash === tokenHash);
  if (!record || record.usedAt) {
    return res.status(400).json({
      success: false,
      message: "This password reset token is invalid or has already been used."
    });
  }
  if (new Date(record.expiresAt).getTime() <= Date.now()) {
    return res.status(400).json({
      success: false,
      message: "This password reset token has expired. Please request a new reset token."
    });
  }
  const user = (state.users || []).find((u) => u.id === record.userId);
  if (!user || user.isActive === false) {
    return res.status(404).json({
      success: false,
      message: "Account associated with this reset token was not found or is inactive."
    });
  }
  user.passwordHash = hashPassword(cleanPassword);
  user.failedLoginAttempts = 0;
  user.isLocked = false;
  record.usedAt = utcNowIso();
  state.passwordResetTokens = state.passwordResetTokens.filter(
    (t) => t.userId !== user.id || t.id === record.id
  );
  db.saveState();
  db.logAudit({
    userId: user.id,
    userEmail: user.email,
    action: "PASSWORD_RESET_COMPLETED",
    resource: "AUTH",
    details: { tokenId: record.id },
    ipAddress: clientIp(req)
  });
  return res.json({
    success: true,
    message: "Your password has been reset successfully. You can now sign in with your new password."
  });
});
apiRouter.get("/settings", (_req, res) => {
  return res.json({ success: true, settings: db.getState().settings || {} });
});
apiRouter.put(
  "/settings",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN"),
  (req, res) => {
    const body = { ...req.body || {} };
    delete body.transcriptFee;
    delete body.certificateFee;
    const state = db.getState();
    state.settings = { ...state.settings || {}, ...body, id: "default" };
    db.saveState();
    const actor = req.user;
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "SETTINGS_UPDATED",
      resource: "INSTITUTION_PROFILE",
      details: { updatedFields: Object.keys(body) },
      ipAddress: clientIp(req)
    });
    return res.json({ success: true, settings: state.settings });
  }
);
apiRouter.put(
  "/academics/current-period",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "DEAN"),
  (req, res) => {
    const body = req.body || {};
    const currentSession = typeof body.currentSession === "string" ? body.currentSession.trim() : "";
    const currentSemester = typeof body.currentSemester === "string" ? body.currentSemester.trim() : "";
    if (!currentSession || currentSession.length > 40) {
      return res.status(400).json({
        success: false,
        message: "A valid academic session (e.g. 2025/2026) is required."
      });
    }
    if (currentSemester !== "First Semester" && currentSemester !== "Second Semester") {
      return res.status(400).json({
        success: false,
        message: "Academic semester must be First Semester or Second Semester."
      });
    }
    const state = db.getState();
    const prevSession = state.settings?.currentSession || "";
    const prevSemester = state.settings?.currentSemester || "";
    state.settings = {
      ...state.settings || {},
      id: "default",
      currentSession,
      currentSemester
    };
    db.saveState();
    const actor = req.user;
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "ACADEMIC_PERIOD_UPDATED",
      resource: "INSTITUTION_PROFILE",
      details: {
        fromSession: prevSession,
        fromSemester: prevSemester,
        currentSession,
        currentSemester
      },
      ipAddress: clientIp(req)
    });
    return res.json({ success: true, settings: state.settings });
  }
);
apiRouter.get(
  "/users",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN"),
  (req, res) => {
    const role = req.query.role;
    const search = req.query.search;
    let users = (db.getState().users || []).map((u) => ({
      id: u.id,
      username: u.username || "",
      email: u.email,
      fullName: u.fullName,
      role: u.role,
      phone: u.phone,
      photoUrl: u.photoUrl,
      schoolId: u.schoolId,
      departmentId: u.departmentId,
      isActive: u.isActive !== false,
      isLocked: Boolean(u.isLocked),
      createdAt: u.createdAt,
      lastLogin: u.lastLogin
    }));
    if (role) {
      users = users.filter((u) => u.role === role);
    }
    if (search) {
      const q = String(search).toLowerCase();
      users = users.filter(
        (u) => String(u.fullName || "").toLowerCase().includes(q) || String(u.email || "").toLowerCase().includes(q) || String(u.username || "").toLowerCase().includes(q)
      );
    }
    return res.json({ success: true, users });
  }
);
apiRouter.post(
  "/users",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN"),
  (req, res) => {
    const body = req.body || {};
    const { email, password, fullName, role } = body;
    if (!email || !password || !fullName || !role) {
      return res.status(400).json({
        success: false,
        message: "All required fields must be provided."
      });
    }
    const cleanRole = String(role).trim();
    if (!ALLOWED_USER_ROLES.has(cleanRole)) {
      return res.status(400).json({
        success: false,
        message: "Invalid user role specified."
      });
    }
    const actor = req.user;
    if (cleanRole === "SUPER_ADMIN" && actor.role !== "SUPER_ADMIN") {
      return res.status(403).json({
        success: false,
        message: "Only a SUPER_ADMIN may create or assign the SUPER_ADMIN role."
      });
    }
    const state = db.getState();
    const cleanEmail = String(email).toLowerCase().trim();
    const cleanUsername = body.username ? String(body.username).toLowerCase().trim() : void 0;
    if ((state.users || []).some((u) => String(u.email || "").toLowerCase() === cleanEmail)) {
      return res.status(409).json({
        success: false,
        message: "User with this email already exists."
      });
    }
    const newUser = {
      id: `usr-${Date.now()}`,
      username: cleanUsername,
      email: cleanEmail,
      passwordHash: hashPassword(String(password)),
      fullName: String(fullName).trim(),
      role: cleanRole,
      phone: body.phone || "",
      schoolId: body.schoolId || (body.departmentId ? getDepartmentSchoolId(state, body.departmentId) : void 0),
      departmentId: body.departmentId,
      isActive: true,
      isLocked: false,
      failedLoginAttempts: 0,
      createdAt: utcNowIso()
    };
    if (!Array.isArray(state.users)) state.users = [];
    state.users.push(newUser);
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "USER_CREATED",
      resource: "USER",
      details: { newUserId: newUser.id, role: newUser.role, email: newUser.email },
      ipAddress: clientIp(req)
    });
    return res.status(201).json({
      success: true,
      user: {
        id: newUser.id,
        username: newUser.username || "",
        email: newUser.email,
        fullName: newUser.fullName,
        role: newUser.role,
        schoolId: newUser.schoolId,
        departmentId: newUser.departmentId
      }
    });
  }
);
apiRouter.patch(
  "/users/:userId/status",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN"),
  (req, res) => {
    const userId = String(req.params.userId || "");
    const body = req.body || {};
    const state = db.getState();
    const user = (state.users || []).find((u) => u.id === userId);
    if (!user) {
      return res.status(404).json({ success: false, message: "User not found." });
    }
    const actor = req.user;
    if (user.role === "SUPER_ADMIN" && actor.role !== "SUPER_ADMIN") {
      return res.status(403).json({
        success: false,
        message: "Only a SUPER_ADMIN may modify a SUPER_ADMIN account."
      });
    }
    if (user.role === "SUPER_ADMIN") {
      const willDeactivate = body.isActive === false;
      const willLock = body.isLocked === true;
      if ((willDeactivate || willLock) && user.id === actor.id) {
        return res.status(400).json({
          success: false,
          message: "You cannot deactivate or lock your own SUPER_ADMIN account."
        });
      }
      if ((willDeactivate || willLock) && countActiveSuperAdmins(state) <= 1) {
        return res.status(409).json({
          success: false,
          message: "The last active SUPER_ADMIN account cannot be deactivated or locked."
        });
      }
    }
    if (typeof body.isActive === "boolean") {
      user.isActive = body.isActive;
    }
    if (typeof body.isLocked === "boolean") {
      user.isLocked = body.isLocked;
      if (!body.isLocked) {
        user.failedLoginAttempts = 0;
      }
    }
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "USER_STATUS_UPDATED",
      resource: "USER",
      details: { targetUserId: user.id, isActive: user.isActive, isLocked: user.isLocked },
      ipAddress: clientIp(req)
    });
    return res.json({ success: true, message: "User status updated successfully." });
  }
);
apiRouter.put(
  "/users/:userId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN"),
  (req, res) => {
    const userId = String(req.params.userId || "");
    const state = db.getState();
    const user = (state.users || []).find((u) => u.id === userId);
    if (!user) {
      return res.status(404).json({ success: false, message: "User not found." });
    }
    const actor = req.user;
    const body = req.body || {};
    const previousRole = user.role;
    const requestedRole = body.role !== void 0 && body.role !== null ? String(body.role).trim() : user.role;
    if (!ALLOWED_USER_ROLES.has(requestedRole)) {
      return res.status(400).json({
        success: false,
        message: "Invalid target role specified."
      });
    }
    if ((previousRole === "SUPER_ADMIN" || requestedRole === "SUPER_ADMIN") && actor.role !== "SUPER_ADMIN") {
      return res.status(403).json({
        success: false,
        message: "Only a SUPER_ADMIN may assign or modify the SUPER_ADMIN role."
      });
    }
    if (user.id === actor.id && requestedRole !== previousRole) {
      return res.status(400).json({
        success: false,
        message: "You cannot change or demote your own role while signed in."
      });
    }
    if (previousRole === "SUPER_ADMIN" && (requestedRole !== "SUPER_ADMIN" || body.isActive === false || body.isLocked === true) && countActiveSuperAdmins(state) <= 1) {
      return res.status(409).json({
        success: false,
        message: "Cannot demote or deactivate the last active SUPER_ADMIN account."
      });
    }
    if (body.fullName !== void 0 && body.fullName !== null) {
      user.fullName = String(body.fullName).trim();
    }
    if (body.email !== void 0 && body.email !== null) {
      user.email = String(body.email).toLowerCase().trim();
    }
    if (body.role !== void 0 && body.role !== null) {
      user.role = requestedRole;
    }
    if (body.phone !== void 0 && body.phone !== null) {
      user.phone = body.phone;
    }
    if (body.photoUrl !== void 0 && body.photoUrl !== null) {
      user.photoUrl = body.photoUrl;
    }
    if ("schoolId" in body) {
      user.schoolId = body.schoolId;
    }
    if ("departmentId" in body) {
      user.departmentId = body.departmentId;
      if (!("schoolId" in body) && body.departmentId) {
        user.schoolId = getDepartmentSchoolId(state, body.departmentId) || user.schoolId;
      }
    }
    if ("username" in body && body.username !== void 0 && body.username !== null) {
      user.username = String(body.username).toLowerCase().trim();
    }
    if (typeof body.isActive === "boolean") {
      user.isActive = body.isActive;
    }
    if (typeof body.isLocked === "boolean") {
      user.isLocked = body.isLocked;
      if (!body.isLocked) user.failedLoginAttempts = 0;
    }
    db.saveState();
    if (previousRole !== user.role) {
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: "USER_ROLE_CHANGED",
        resource: "USER",
        details: {
          targetUserId: user.id,
          targetEmail: user.email,
          targetName: user.fullName,
          previousRole,
          newRole: user.role
        },
        ipAddress: clientIp(req)
      });
    }
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "USER_UPDATED",
      resource: "USER",
      details: { targetUserId: user.id, fullName: user.fullName, role: user.role },
      ipAddress: clientIp(req)
    });
    return res.json({
      success: true,
      user: {
        id: user.id,
        username: user.username || "",
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        phone: user.phone,
        photoUrl: user.photoUrl,
        schoolId: user.schoolId,
        departmentId: user.departmentId,
        isActive: user.isActive,
        isLocked: user.isLocked
      }
    });
  }
);
apiRouter.post(
  "/users/:userId/impersonate",
  authenticateToken,
  requireExactSuperAdmin,
  (req, res) => {
    const userId = String(req.params.userId || "");
    const actor = req.user;
    const state = db.getState();
    const target = (state.users || []).find((u) => u.id === userId);
    if (!target) {
      return res.status(404).json({ success: false, message: "Target user not found." });
    }
    if (target.isActive === false) {
      return res.status(400).json({ success: false, message: "Cannot act as a deactivated user account." });
    }
    if (target.isLocked) {
      return res.status(400).json({
        success: false,
        message: "Cannot act as a locked user account. Unlock the account first."
      });
    }
    const token = generateToken(target, actor.id);
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "USER_IMPERSONATION_STARTED",
      resource: "USER",
      details: {
        targetUserId: target.id,
        targetEmail: target.email,
        targetRole: target.role,
        impersonatedBy: actor.email
      },
      ipAddress: clientIp(req)
    });
    return res.json({
      success: true,
      token,
      user: serializeAuthUser(state, target)
    });
  }
);
apiRouter.delete(
  "/users/:userId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN"),
  (req, res) => {
    const userId = String(req.params.userId || "");
    const actor = req.user;
    if (userId === actor.id) {
      return res.status(400).json({
        success: false,
        message: "You cannot delete your own currently active account."
      });
    }
    const state = db.getState();
    const users = state.users || [];
    const idx = users.findIndex((u) => u.id === userId);
    if (idx === -1) {
      return res.status(404).json({ success: false, message: "User not found." });
    }
    const target = users[idx];
    if (target.role === "SUPER_ADMIN" && actor.role !== "SUPER_ADMIN") {
      return res.status(403).json({
        success: false,
        message: "Only a SUPER_ADMIN may delete a SUPER_ADMIN account."
      });
    }
    if (target.role === "SUPER_ADMIN" && countActiveSuperAdmins(state) <= 1) {
      return res.status(409).json({
        success: false,
        message: "Cannot delete the last active SUPER_ADMIN account."
      });
    }
    const [removed] = users.splice(idx, 1);
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "USER_DELETED",
      resource: "USER",
      details: { targetUserId: userId, email: removed?.email },
      ipAddress: clientIp(req)
    });
    return res.json({ success: true, message: "User account deleted." });
  }
);
apiRouter.get("/academics/schools", (_req, res) => {
  return res.json({ success: true, schools: db.getState().schools || [] });
});
apiRouter.post(
  "/academics/schools",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR"),
  (req, res) => {
    const body = req.body || {};
    const { code, name } = body;
    if (!code || !name) {
      return res.status(400).json({ success: false, message: "School code and name are required." });
    }
    const state = db.getState();
    if (!Array.isArray(state.schools)) state.schools = [];
    const newSchool = {
      id: `sch-${Date.now()}`,
      code: String(code).toUpperCase().trim(),
      name: String(name).trim(),
      deanUserId: body.deanUserId || void 0,
      deanName: body.deanName || void 0,
      description: String(body.description || "").trim(),
      isActive: body.isActive !== false
    };
    state.schools.push(newSchool);
    db.saveState();
    return res.status(201).json({ success: true, school: newSchool });
  }
);
apiRouter.put(
  "/academics/schools/:schoolId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR"),
  (req, res) => {
    const schoolId = String(req.params.schoolId || "");
    const state = db.getState();
    const school = (state.schools || []).find((s) => s.id === schoolId);
    if (!school) return res.status(404).json({ success: false, message: "School not found." });
    const body = req.body || {};
    if (body.code !== void 0) school.code = String(body.code).toUpperCase().trim();
    if (body.name !== void 0) school.name = String(body.name).trim();
    if (body.description !== void 0) school.description = String(body.description).trim();
    if ("deanUserId" in body) {
      school.deanUserId = body.deanUserId || void 0;
      const dean = (state.users || []).find((u) => u.id === body.deanUserId);
      school.deanName = dean ? dean.fullName : body.deanName || void 0;
    }
    if (typeof body.isActive === "boolean") school.isActive = body.isActive;
    db.saveState();
    return res.json({ success: true, school });
  }
);
apiRouter.delete(
  "/academics/schools/:schoolId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR"),
  (req, res) => {
    const schoolId = String(req.params.schoolId || "");
    const schools = db.getState().schools || [];
    const idx = schools.findIndex((s) => s.id === schoolId);
    if (idx === -1) return res.status(404).json({ success: false, message: "School not found." });
    schools.splice(idx, 1);
    db.saveState();
    return res.json({ success: true, message: "School deleted." });
  }
);
apiRouter.get("/academics/departments", (req, res) => {
  const schoolId = req.query.schoolId;
  let departments = db.getState().departments || [];
  if (schoolId) {
    departments = departments.filter((d) => d.schoolId === schoolId);
  }
  return res.json({ success: true, departments });
});
apiRouter.get("/academics/programmes", (req, res) => {
  const schoolId = req.query.schoolId;
  const deptId = req.query.departmentId;
  const certLevel = req.query.certificationLevel;
  const activeOnly = req.query.activeOnly === "true";
  const state = db.getState();
  let programmes = state.programmes || [];
  if (schoolId) {
    programmes = programmes.filter(
      (p) => (p.schoolId || getDepartmentSchoolId(state, p.departmentId)) === schoolId
    );
  }
  if (deptId) {
    programmes = programmes.filter((p) => p.departmentId === deptId);
  }
  if (certLevel) {
    const norm = certLevel.toUpperCase();
    programmes = programmes.filter(
      (p) => String(p.certificationLevel || p.qualification || "").toUpperCase() === norm
    );
  }
  if (activeOnly) {
    programmes = programmes.filter((p) => p.isActive !== false);
  }
  return res.json({ success: true, programmes });
});
apiRouter.get("/academics/courses", (req, res) => {
  const schoolId = req.query.schoolId;
  const deptId = req.query.departmentId;
  const progId = req.query.programmeId;
  const level = req.query.level;
  const semester = req.query.semester;
  const publishedOnly = req.query.publishedOnly === "true";
  const state = db.getState();
  let courses = state.courses || [];
  if (schoolId) {
    courses = courses.filter(
      (c) => (c.schoolId || getDepartmentSchoolId(state, c.departmentId)) === schoolId
    );
  }
  if (deptId) courses = courses.filter((c) => c.departmentId === deptId);
  if (progId) courses = courses.filter((c) => c.programmeId === progId);
  if (level) courses = courses.filter((c) => c.level === level);
  if (semester) courses = courses.filter((c) => c.semester === semester);
  if (publishedOnly) courses = courses.filter((c) => c.isPublished !== false);
  return res.json({ success: true, courses });
});
apiRouter.get(
  "/academics/my-courses",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "DEAN", "HOD", "LECTURER"),
  (req, res) => {
    const state = db.getState();
    const allCourses = state.courses || [];
    const actor = req.user;
    if (["SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR"].includes(actor.role)) {
      return res.json({ success: true, courses: allCourses });
    }
    if (actor.role === "DEAN") {
      const courses2 = allCourses.filter(
        (c) => canDeanAccessSchoolRecord(state, actor, c.schoolId, c.departmentId)
      );
      return res.json({ success: true, courses: courses2 });
    }
    if (actor.role === "HOD") {
      const courses2 = allCourses.filter((c) => c.departmentId === actor.departmentId);
      return res.json({ success: true, courses: courses2 });
    }
    const courses = allCourses.filter((c) => c.lecturerId === actor.id);
    return res.json({ success: true, courses });
  }
);
apiRouter.get(
  "/academics/courses/:courseId/roster",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "DEAN", "HOD", "LECTURER"),
  (req, res) => {
    const courseId = String(req.params.courseId || "").trim();
    const sessionFilter = String(req.query.session || "").trim();
    const state = db.getState();
    const course = (state.courses || []).find((c) => c.id === courseId);
    if (!course) {
      return res.status(404).json({ success: false, message: "Course not found." });
    }
    const actor = req.user;
    if (actor.role === "LECTURER" && course.lecturerId !== actor.id) {
      return res.status(403).json({
        success: false,
        message: "You can only access rosters for courses assigned to you."
      });
    }
    if (actor.role === "HOD" && course.departmentId !== actor.departmentId) {
      return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
    }
    if (actor.role === "DEAN" && !canDeanAccessSchoolRecord(state, actor, course.schoolId, course.departmentId)) {
      return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
    }
    const approvedRegs = (state.registrations || []).filter(
      (r) => (r.status === "APPROVED_BY_HOD" || r.status === "SUBMITTED") && Array.isArray(r.courseIds) && r.courseIds.includes(course.id) && (!sessionFilter || r.session === sessionFilter)
    );
    const regByStudentId = /* @__PURE__ */ new Map();
    for (const reg of approvedRegs) {
      const prev = regByStudentId.get(reg.studentId);
      if (!prev || String(reg.approvedAt || reg.createdAt || "") > String(prev.approvedAt || prev.createdAt || "")) {
        regByStudentId.set(reg.studentId, reg);
      }
    }
    const students = [];
    for (const [studentId, reg] of regByStudentId.entries()) {
      const student = (state.students || []).find((s) => s.id === studentId);
      if (!student) continue;
      const user = (state.users || []).find((u) => u.id === student.userId);
      const prog = (state.programmes || []).find((p) => p.id === student.programmeId);
      const dept = (state.departments || []).find((d) => d.id === student.departmentId);
      students.push({
        id: student.id,
        matricNumber: student.matricNumber,
        fullName: user?.fullName || "Student",
        level: student.level,
        programmeId: student.programmeId,
        programmeName: prog?.name || null,
        departmentId: student.departmentId,
        departmentName: dept?.name || null,
        registrationId: reg.id,
        registrationStatus: reg.status,
        registrationSession: reg.session,
        registrationSemester: reg.semester,
        registrationLevel: reg.level
      });
    }
    students.sort(
      (a, b) => String(a.matricNumber || "").localeCompare(String(b.matricNumber || ""))
    );
    const courseResults = (state.results || []).filter(
      (r) => r.courseId === course.id && (!sessionFilter || r.session === sessionFilter)
    ).map((r) => enrichResultWithCourse(state, r));
    return res.json({
      success: true,
      course,
      students,
      results: courseResults
    });
  }
);
apiRouter.get(
  "/academics/lecturers",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "DEAN", "REGISTRAR", "HOD"),
  (req, res) => {
    const state = db.getState();
    const lecturers = (state.users || []).filter(
      (u) => u.role === "LECTURER" && u.isActive !== false
    );
    if (req.user.role === "HOD" && req.user.departmentId) {
      const deptId = req.user.departmentId;
      lecturers.sort((a, b) => {
        const aRank = a.departmentId === deptId ? 0 : 1;
        const bRank = b.departmentId === deptId ? 0 : 1;
        if (aRank !== bRank) return aRank - bRank;
        return String(a.fullName || "").toLowerCase().localeCompare(String(b.fullName || "").toLowerCase());
      });
    }
    return res.json({
      success: true,
      lecturers: lecturers.map((l) => ({
        id: l.id,
        fullName: l.fullName,
        email: l.email,
        role: l.role,
        departmentId: l.departmentId
      }))
    });
  }
);
apiRouter.post(
  "/academics/courses",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "HOD"),
  (req, res) => {
    const body = req.body || {};
    const actor = req.user;
    const deptId = body.departmentId || (actor.role === "HOD" ? actor.departmentId : "");
    const { programmeId: progId, code, title, creditUnits } = body;
    if (actor.role === "HOD") {
      if (!actor.departmentId || deptId !== actor.departmentId) {
        return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
      }
    }
    if (!deptId || !progId || !code || !title || !creditUnits) {
      return res.status(400).json({
        success: false,
        message: "Department, programme, course code, title, and credit units are required."
      });
    }
    if (isPlaceholderCourseTitle(title)) {
      return res.status(400).json({
        success: false,
        message: "Please provide the full official course title instead of an abbreviation or placeholder code."
      });
    }
    const state = db.getState();
    const dept = (state.departments || []).find((d) => d.id === deptId);
    if (!dept) {
      return res.status(400).json({ success: false, message: "Selected department does not exist." });
    }
    const prog = (state.programmes || []).find((p) => p.id === progId);
    if (!prog) {
      return res.status(400).json({ success: false, message: "Selected programme does not exist." });
    }
    if (prog.departmentId !== deptId) {
      return res.status(400).json({
        success: false,
        message: "Selected programme does not belong to the selected department."
      });
    }
    const reqLecturerId = body.lecturerId;
    let lecturerId = null;
    let lecturerName = "Unassigned (Pending HOD Allocation)";
    if (reqLecturerId && ["SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "HOD"].includes(actor.role)) {
      const lecturerUser = (state.users || []).find(
        (u) => u.id === reqLecturerId && u.role === "LECTURER" && u.isActive !== false
      );
      if (!lecturerUser) {
        return res.status(400).json({ success: false, message: "Select an active lecturer account." });
      }
      lecturerId = lecturerUser.id;
      lecturerName = lecturerUser.fullName;
    }
    const cleanSlug = String(code).toLowerCase().replace(/[^a-z0-9]/g, "");
    const newCourse = {
      id: `crs-${cleanSlug}-${String(Date.now()).slice(-4)}`,
      schoolId: dept.schoolId || prog.schoolId || "",
      departmentId: deptId,
      programmeId: progId,
      code: String(code).toUpperCase().trim(),
      title: String(title).trim(),
      creditUnits: Number.parseInt(String(creditUnits), 10),
      level: body.level || "ND I",
      semester: body.semester || "First Semester",
      lecturerId,
      lecturerName,
      isCompulsory: body.isCompulsory !== void 0 && body.isCompulsory !== null ? Boolean(body.isCompulsory) : true,
      isPublished: body.isPublished !== false
    };
    if (!Array.isArray(state.courses)) state.courses = [];
    state.courses.push(newCourse);
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "COURSE_CREATED",
      resource: "COURSE",
      details: {
        code: newCourse.code,
        title: newCourse.title,
        departmentId: deptId,
        programmeId: progId
      },
      ipAddress: clientIp(req)
    });
    return res.status(201).json({ success: true, course: newCourse });
  }
);
apiRouter.put(
  "/academics/courses/:courseId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "HOD"),
  (req, res) => {
    const courseId = String(req.params.courseId || "");
    const state = db.getState();
    const course = (state.courses || []).find((c) => c.id === courseId);
    if (!course) {
      return res.status(404).json({ success: false, message: "Course not found." });
    }
    const actor = req.user;
    const body = req.body || {};
    const nextDeptId = body.departmentId !== void 0 && body.departmentId !== null ? String(body.departmentId).trim() : course.departmentId;
    const nextProgId = body.programmeId !== void 0 && body.programmeId !== null ? String(body.programmeId).trim() : course.programmeId || "";
    if (actor.role === "HOD") {
      if (!actor.departmentId || course.departmentId !== actor.departmentId || nextDeptId !== actor.departmentId) {
        return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
      }
    }
    if (!nextDeptId || !nextProgId) {
      return res.status(400).json({
        success: false,
        message: "Course must be linked to both a department and a programme."
      });
    }
    const dept = (state.departments || []).find((d) => d.id === nextDeptId);
    if (!dept) {
      return res.status(400).json({ success: false, message: "Selected department does not exist." });
    }
    const prog = (state.programmes || []).find((p) => p.id === nextProgId);
    if (!prog) {
      return res.status(400).json({ success: false, message: "Selected programme does not exist." });
    }
    if (prog.departmentId !== nextDeptId) {
      return res.status(400).json({
        success: false,
        message: "Selected programme does not belong to the selected department."
      });
    }
    if ("lecturerId" in body) {
      const reqLecturerId = body.lecturerId || null;
      if (["SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "HOD"].includes(actor.role)) {
        if (reqLecturerId) {
          const lecturerUser = (state.users || []).find(
            (u) => u.id === reqLecturerId && u.role === "LECTURER" && u.isActive !== false
          );
          if (!lecturerUser) {
            return res.status(400).json({ success: false, message: "Select an active lecturer account." });
          }
          course.lecturerId = lecturerUser.id;
          course.lecturerName = lecturerUser.fullName;
        } else {
          course.lecturerId = null;
          course.lecturerName = "Unassigned (Pending HOD Allocation)";
        }
      }
    }
    course.schoolId = dept.schoolId || prog.schoolId || course.schoolId || "";
    course.departmentId = nextDeptId;
    course.programmeId = nextProgId;
    if (body.code !== void 0 && body.code !== null) course.code = String(body.code).toUpperCase().trim();
    if (body.title !== void 0 && body.title !== null) {
      if (isPlaceholderCourseTitle(body.title)) {
        return res.status(400).json({
          success: false,
          message: "Please provide the full official course title instead of an abbreviation or placeholder code."
        });
      }
      course.title = String(body.title).trim();
    }
    if (body.creditUnits !== void 0 && body.creditUnits !== null) {
      course.creditUnits = Number.parseInt(String(body.creditUnits), 10);
    }
    if (body.level !== void 0 && body.level !== null) course.level = body.level;
    if (body.semester !== void 0 && body.semester !== null) course.semester = body.semester;
    if (typeof body.isCompulsory === "boolean") course.isCompulsory = body.isCompulsory;
    if (typeof body.isPublished === "boolean") course.isPublished = body.isPublished;
    reassessAllNdStudentsGraduation(state, {
      actor: `${actor.fullName} (${actor.role})`,
      trigger: "CURRICULUM_COURSE_UPDATED"
    });
    db.saveState();
    return res.json({ success: true, course });
  }
);
apiRouter.patch(
  "/academics/courses/:courseId/publish",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "HOD"),
  (req, res) => {
    const courseId = String(req.params.courseId || "");
    const state = db.getState();
    const course = (state.courses || []).find((c) => c.id === courseId);
    if (!course) {
      return res.status(404).json({ success: false, message: "Course not found." });
    }
    const actor = req.user;
    if (actor.role === "HOD" && (!actor.departmentId || course.departmentId !== actor.departmentId)) {
      return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
    }
    const nextPublished = typeof (req.body || {}).isPublished === "boolean" ? (req.body || {}).isPublished : course.isPublished === false;
    course.isPublished = Boolean(nextPublished);
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: course.isPublished ? "COURSE_PUBLISHED" : "COURSE_UNPUBLISHED",
      resource: "COURSE",
      details: { courseId: course.id, code: course.code, isPublished: course.isPublished },
      ipAddress: clientIp(req)
    });
    return res.json({ success: true, course });
  }
);
apiRouter.patch(
  "/academics/courses/:courseId/assign-lecturer",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "HOD"),
  (req, res) => {
    const courseId = String(req.params.courseId || "");
    const lecturerId = (req.body || {}).lecturerId;
    const state = db.getState();
    const course = (state.courses || []).find((c) => c.id === courseId);
    if (!course) {
      return res.status(404).json({ success: false, message: "Course not found." });
    }
    const actor = req.user;
    if (actor.role === "HOD") {
      const actorDept = actor.departmentId;
      const deptExists = Boolean(actorDept && (state.departments || []).some((d) => d.id === actorDept));
      if (deptExists && course.departmentId !== actorDept) {
        return res.status(403).json({
          success: false,
          message: PERMISSION_DENIED_MESSAGE
        });
      }
    }
    const lecturerUser = lecturerId ? (state.users || []).find(
      (u) => u.id === lecturerId && u.role === "LECTURER" && u.isActive !== false
    ) : null;
    if (lecturerId && !lecturerUser) {
      return res.status(400).json({ success: false, message: "Select an active lecturer account." });
    }
    course.lecturerId = lecturerUser ? lecturerUser.id : null;
    course.lecturerName = lecturerUser ? lecturerUser.fullName : "Unassigned (Pending HOD Allocation)";
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "COURSE_LECTURER_ASSIGNED",
      resource: "COURSE",
      details: { courseId: course.id, code: course.code, lecturerName: course.lecturerName },
      ipAddress: clientIp(req)
    });
    return res.json({ success: true, course });
  }
);
apiRouter.delete(
  "/academics/courses/:courseId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "HOD"),
  (req, res) => {
    const courseId = String(req.params.courseId || "");
    const state = db.getState();
    const courses = state.courses || [];
    const idx = courses.findIndex((c) => c.id === courseId);
    if (idx === -1) {
      return res.status(404).json({ success: false, message: "Course not found." });
    }
    const actor = req.user;
    if (actor.role === "HOD" && (!actor.departmentId || courses[idx].departmentId !== actor.departmentId)) {
      return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
    }
    courses.splice(idx, 1);
    reassessAllNdStudentsGraduation(state, {
      actor: `${actor.fullName} (${actor.role})`,
      trigger: "CURRICULUM_COURSE_DELETED"
    });
    db.saveState();
    return res.json({ success: true, message: "Course deleted." });
  }
);
apiRouter.post(
  "/academics/departments",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR"),
  (req, res) => {
    const body = req.body || {};
    const { code, name, description, schoolId, hodId } = body;
    if (!code || !name) {
      return res.status(400).json({
        success: false,
        message: "Department code and name are required."
      });
    }
    const newDept = {
      id: `dept-${Date.now()}`,
      schoolId: schoolId || "sch-agric",
      code: String(code).toUpperCase().trim(),
      name: String(name).trim()
    };
    if (hodId) newDept.hodId = String(hodId);
    if (description !== void 0 && description !== null) {
      newDept.description = String(description).trim();
    }
    const state = db.getState();
    if (!Array.isArray(state.departments)) state.departments = [];
    state.departments.push(newDept);
    db.saveState();
    const actor = req.user;
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "DEPARTMENT_CREATED",
      resource: "DEPARTMENT",
      details: { code: newDept.code, name: newDept.name, schoolId: newDept.schoolId },
      ipAddress: clientIp(req)
    });
    return res.status(201).json({ success: true, department: newDept });
  }
);
apiRouter.put(
  "/academics/departments/:deptId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR"),
  (req, res) => {
    const deptId = String(req.params.deptId || "");
    const dept = (db.getState().departments || []).find((d) => d.id === deptId);
    if (!dept) {
      return res.status(404).json({ success: false, message: "Department not found." });
    }
    const body = req.body || {};
    if (body.schoolId !== void 0 && body.schoolId !== null) dept.schoolId = String(body.schoolId);
    if ("hodId" in body) dept.hodId = body.hodId || void 0;
    if (body.code !== void 0 && body.code !== null) dept.code = String(body.code).toUpperCase().trim();
    if (body.name !== void 0 && body.name !== null) dept.name = String(body.name).trim();
    if (body.description !== void 0 && body.description !== null) {
      dept.description = String(body.description).trim();
    }
    db.saveState();
    return res.json({ success: true, department: dept });
  }
);
apiRouter.delete(
  "/academics/departments/:deptId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR"),
  (req, res) => {
    const deptId = String(req.params.deptId || "");
    const depts = db.getState().departments || [];
    const idx = depts.findIndex((d) => d.id === deptId);
    if (idx === -1) {
      return res.status(404).json({ success: false, message: "Department not found." });
    }
    depts.splice(idx, 1);
    db.saveState();
    return res.json({ success: true, message: "Department deleted." });
  }
);
function isValidProgrammeAcademicStructure(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const stages = value.stages;
  if (!Array.isArray(stages) || stages.length === 0) return false;
  for (const st of stages) {
    if (!st || typeof st !== "object" || typeof st.code !== "string" || typeof st.label !== "string" || typeof st.yearIndex !== "number" || !Number.isInteger(st.yearIndex) || !Array.isArray(st.periods) || st.periods.length === 0) {
      return false;
    }
    for (const pr of st.periods) {
      if (!pr || typeof pr !== "object" || typeof pr.code !== "string" || typeof pr.label !== "string") {
        return false;
      }
    }
  }
  return true;
}
apiRouter.post(
  "/academics/programmes",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR"),
  (req, res) => {
    const body = req.body || {};
    const { departmentId: deptId, code, name } = body;
    if (!deptId || !code || !name) {
      return res.status(400).json({
        success: false,
        message: "Department, code, and name are required."
      });
    }
    const state = db.getState();
    const dept = (state.departments || []).find((d) => d.id === deptId);
    if (!dept) {
      return res.status(400).json({ success: false, message: "Selected department does not exist." });
    }
    const academicStructure = body.academicStructure;
    if ("academicStructure" in body && academicStructure !== void 0 && academicStructure !== null && !isValidProgrammeAcademicStructure(academicStructure)) {
      return res.status(400).json({ success: false, message: "Invalid academic structure." });
    }
    const qual = body.qualification || body.certificationLevel || "ND";
    const newProg = {
      id: `prog-${Date.now()}`,
      schoolId: body.schoolId || dept.schoolId || "sch-agric",
      departmentId: deptId,
      code: String(code).toUpperCase().trim(),
      name: String(name).trim(),
      qualification: qual,
      certificationLevel: qual,
      durationYears: Number.parseInt(String(body.durationYears || (qual === "Basic" ? 1 : 2)), 10),
      description: String(body.description || "").trim(),
      requirements: Array.isArray(body.requirements) ? body.requirements : [],
      isActive: body.isActive !== false
    };
    if (body.semester === "First Semester" || body.semester === "Second Semester") {
      newProg.semester = body.semester;
    }
    if (academicStructure !== void 0 && academicStructure !== null) {
      newProg.academicStructure = academicStructure;
    }
    if (!Array.isArray(state.programmes)) state.programmes = [];
    state.programmes.push(newProg);
    db.saveState();
    const actor = req.user;
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "PROGRAMME_CREATED",
      resource: "PROGRAMME",
      details: { code: newProg.code, name: newProg.name, departmentId: deptId },
      ipAddress: clientIp(req)
    });
    return res.status(201).json({ success: true, programme: newProg });
  }
);
apiRouter.put(
  "/academics/programmes/:progId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR"),
  (req, res) => {
    const progId = String(req.params.progId || "");
    const state = db.getState();
    const prog = (state.programmes || []).find((p) => p.id === progId);
    if (!prog) {
      return res.status(404).json({ success: false, message: "Programme not found." });
    }
    const body = req.body || {};
    if ("academicStructure" in body && body.academicStructure !== void 0 && body.academicStructure !== null && !isValidProgrammeAcademicStructure(body.academicStructure)) {
      return res.status(400).json({ success: false, message: "Invalid academic structure." });
    }
    if (body.departmentId !== void 0 && body.departmentId !== null) {
      const dept = (state.departments || []).find((d) => d.id === body.departmentId);
      if (!dept) {
        return res.status(400).json({ success: false, message: "Selected department does not exist." });
      }
      prog.departmentId = body.departmentId;
      prog.schoolId = body.schoolId || dept.schoolId || prog.schoolId;
    }
    if (body.schoolId !== void 0 && body.schoolId !== null) prog.schoolId = body.schoolId;
    if (body.code !== void 0 && body.code !== null) prog.code = String(body.code).toUpperCase().trim();
    if (body.name !== void 0 && body.name !== null) prog.name = String(body.name).trim();
    if (body.qualification !== void 0 && body.qualification !== null) {
      prog.qualification = body.qualification;
      prog.certificationLevel = body.qualification;
    }
    if (body.certificationLevel !== void 0 && body.certificationLevel !== null) {
      prog.certificationLevel = body.certificationLevel;
      prog.qualification = body.certificationLevel;
    }
    if (typeof body.isActive === "boolean") prog.isActive = body.isActive;
    if (body.semester === "First Semester" || body.semester === "Second Semester") {
      prog.semester = body.semester;
    } else if (body.semester === null || body.semester === "") {
      delete prog.semester;
    }
    if (body.durationYears !== void 0 && body.durationYears !== null) {
      prog.durationYears = Number.parseInt(String(body.durationYears), 10);
    }
    if (body.description !== void 0 && body.description !== null) {
      prog.description = String(body.description).trim();
    }
    if (Array.isArray(body.requirements)) prog.requirements = body.requirements;
    if (body.academicStructure !== void 0 && body.academicStructure !== null) {
      prog.academicStructure = body.academicStructure;
    }
    db.saveState();
    return res.json({ success: true, programme: prog });
  }
);
apiRouter.delete(
  "/academics/programmes/:progId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR"),
  (req, res) => {
    const progId = String(req.params.progId || "");
    const progs = db.getState().programmes || [];
    const idx = progs.findIndex((p) => p.id === progId);
    if (idx === -1) {
      return res.status(404).json({ success: false, message: "Programme not found." });
    }
    progs.splice(idx, 1);
    db.saveState();
    return res.json({ success: true, message: "Programme deleted." });
  }
);
apiRouter.get("/cms/supporting-documents", (req, res) => {
  const appliesTo = req.query.appliesTo;
  const activeOnly = req.query.activeOnly === "true";
  let configs = [...db.getState().supportingDocumentConfigs || []];
  if (activeOnly) {
    configs = configs.filter((c) => c.isActive !== false);
  }
  if (appliesTo) {
    const norm = appliesTo.toUpperCase();
    configs = configs.filter((c) => c.appliesTo === "ALL" || String(c.appliesTo || "").toUpperCase() === norm);
  }
  configs.sort((a, b) => Number(a.displayOrder || 0) - Number(b.displayOrder || 0));
  configs = configs.map((c) => ({ ...c, key: c.key || c.code || c.id, code: c.code || c.key || c.id }));
  return res.json({ success: true, configs });
});
apiRouter.post(
  "/cms/supporting-documents",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN"),
  (req, res) => {
    const body = req.body || {};
    const name = String(body.name || "").trim();
    if (!name) {
      return res.status(400).json({ success: false, message: "Document name is required." });
    }
    const state = db.getState();
    if (!Array.isArray(state.supportingDocumentConfigs)) state.supportingDocumentConfigs = [];
    const key = String(body.key || body.code || name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, ""));
    const cfg = {
      id: `doccfg-${Date.now()}`,
      key,
      code: String(body.code || key).toUpperCase(),
      name,
      description: String(body.description || "").trim(),
      appliesTo: String(body.appliesTo || "ALL").toUpperCase(),
      isCompulsory: body.isCompulsory !== false,
      allowedFileTypes: Array.isArray(body.allowedFileTypes) && body.allowedFileTypes.length > 0 ? body.allowedFileTypes : ["pdf", "jpg", "jpeg", "png"],
      maxSizeMb: Math.max(0.5, Number(body.maxSizeMb || 5)),
      displayOrder: Number(body.displayOrder || state.supportingDocumentConfigs.length + 1),
      isActive: body.isActive !== false,
      notes: String(body.notes || "").trim() || void 0
    };
    state.supportingDocumentConfigs.push(cfg);
    db.saveState();
    return res.status(201).json({ success: true, config: cfg });
  }
);
apiRouter.put(
  "/cms/supporting-documents/:docConfigId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN"),
  (req, res) => {
    const id = String(req.params.docConfigId || "");
    const state = db.getState();
    const cfg = (state.supportingDocumentConfigs || []).find((c) => c.id === id);
    if (!cfg) return res.status(404).json({ success: false, message: "Document configuration not found." });
    const body = req.body || {};
    if (body.name !== void 0) cfg.name = String(body.name).trim();
    if (body.description !== void 0) cfg.description = String(body.description).trim();
    if (body.appliesTo !== void 0) cfg.appliesTo = String(body.appliesTo).toUpperCase();
    if (typeof body.isCompulsory === "boolean") cfg.isCompulsory = body.isCompulsory;
    if (Array.isArray(body.allowedFileTypes) && body.allowedFileTypes.length > 0) {
      cfg.allowedFileTypes = body.allowedFileTypes;
    }
    if (body.maxSizeMb !== void 0) cfg.maxSizeMb = Math.max(0.5, Number(body.maxSizeMb || 5));
    if (body.displayOrder !== void 0) cfg.displayOrder = Number(body.displayOrder || 1);
    if (typeof body.isActive === "boolean") cfg.isActive = body.isActive;
    if (body.notes !== void 0) cfg.notes = String(body.notes).trim();
    db.saveState();
    return res.json({ success: true, config: cfg });
  }
);
apiRouter.delete(
  "/cms/supporting-documents/:docConfigId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN"),
  (req, res) => {
    const id = String(req.params.docConfigId || "");
    const list = db.getState().supportingDocumentConfigs || [];
    const idx = list.findIndex((c) => c.id === id);
    if (idx === -1) return res.status(404).json({ success: false, message: "Document configuration not found." });
    list.splice(idx, 1);
    db.saveState();
    return res.json({ success: true, message: "Supporting document rule deleted." });
  }
);
function calculateAdmissionFeeTotal(state, programmeId, level, session) {
  const applicable = [];
  for (const fee of state.feeSchedules || []) {
    const amt = Number(fee.amount);
    if (!Number.isFinite(amt)) continue;
    if (fee.session === session && (!fee.level || fee.level === "All" || fee.level === level) && (!fee.programmeId || fee.programmeId === programmeId) && amt >= 0) {
      applicable.push(fee);
    }
  }
  const progCats = new Set(
    applicable.filter((fee) => fee.programmeId === programmeId).map((fee) => String(fee.category || "").trim().toLowerCase())
  );
  const toCharge = applicable.filter(
    (fee) => Boolean(fee.programmeId) || !progCats.has(String(fee.category || "").trim().toLowerCase())
  );
  if (toCharge.length === 0) {
    const acc = Number(state.settings?.acceptanceFee || 15e3);
    return acc + 45e3;
  }
  const total = toCharge.reduce((sum, f) => sum + Number(f.amount), 0);
  return total > 0 ? total : Number(state.settings?.acceptanceFee || 15e3) + 45e3;
}
function isFeeManagementEnabled() {
  return process.env.FEE_MANAGEMENT_ENABLED === "true";
}
function buildMatriculationNumber(state, qual, session) {
  const levelCode = qual.toUpperCase() === "BASIC" ? "BASIC" : qual.toUpperCase() === "HND" ? "HND" : "ND";
  const year = String(session || "2026").slice(0, 4);
  const seq = String((state.students || []).length + 1).padStart(4, "0");
  return `ECANR/${year}/${levelCode}/${seq}`;
}
function migrateApplicantToStudent(state, app, applicantUser, createLegacyInvoice = true) {
  const prog = (state.programmes || []).find((p) => p.id === app.programmeId);
  const dept = (state.departments || []).find((d) => d.id === prog?.departmentId);
  const existingStudent = (state.students || []).find((s) => s.userId === applicantUser.id);
  if (existingStudent) {
    if (!existingStudent.photoUrl && (app.photoUrl || applicantUser.photoUrl)) {
      existingStudent.photoUrl = app.photoUrl || applicantUser.photoUrl;
    }
    applicantUser.role = "STUDENT";
    return existingStudent;
  }
  const admissionSession = String(app.session || state.settings?.currentSession || "2026/2027").trim();
  const qual = prog?.certificationLevel || prog?.qualification || app.certificationLevel || "ND";
  const admissionLevel = `${qual} I`;
  const stage = qual === "Basic" ? "BASIC_I" : qual === "HND" ? "HND_I" : "ND_I";
  const matric = app.admittedMatricNumber || buildMatriculationNumber(state, qual, admissionSession);
  const nok = app.nextOfKin ? `${app.nextOfKin.firstName || ""} ${app.nextOfKin.lastName || ""} (${app.nextOfKin.relationship || "Next of Kin"})`.trim() : "Parent/Guardian";
  const nowMs = Date.now();
  const studentRecord = {
    id: `std-${nowMs}`,
    matricNumber: matric,
    userId: applicantUser.id,
    photoUrl: app.photoUrl || applicantUser.photoUrl || "",
    schoolId: dept?.schoolId || prog?.schoolId || app.schoolId || "sch-agric",
    programmeId: app.programmeId,
    departmentId: dept ? dept.id : "dept-agric",
    level: admissionLevel,
    sessionAdmitted: admissionSession,
    progressionSession: admissionSession,
    academicStatus: "Good Standing",
    progressionStage: stage,
    progressionStatus: "ACTIVE",
    extensionYear: 0,
    gender: app.gender,
    dob: app.dob,
    emergencyContact: app.nextOfKin?.phone || app.phone,
    nextOfKin: nok,
    cgpa: 0,
    totalCreditsEarned: 0,
    acceptanceFeePaid: Boolean(app.acceptanceFeePaid),
    acceptanceFeeAmount: Number(state.settings?.acceptanceFee || resolveAcceptanceFeeAmount(state)),
    postAdmissionDocuments: Array.isArray(app.uploadedDocuments) ? app.uploadedDocuments.map((d) => ({ ...d })) : []
  };
  if (!Array.isArray(state.students)) state.students = [];
  state.students.push(studentRecord);
  applicantUser.role = "STUDENT";
  if (!applicantUser.photoUrl && app.photoUrl) {
    applicantUser.photoUrl = app.photoUrl;
  }
  if (createLegacyInvoice) {
    const legacyTotal = calculateAdmissionFeeTotal(state, app.programmeId, admissionLevel, admissionSession) || 6e4;
    const includesAcceptanceInLegacy = (state.feeSchedules || []).some(
      (fee) => fee.session === admissionSession && (!fee.level || fee.level === "All" || fee.level === admissionLevel) && (!fee.programmeId || fee.programmeId === app.programmeId) && String(fee.category || "").trim().toLowerCase() === "acceptance"
    );
    const due = new Date(Date.now() + 30 * 86400 * 1e3).toISOString().slice(0, 10);
    const inv = {
      id: `inv-${nowMs}`,
      invoiceNumber: `INV/${admissionSession.slice(0, 4)}/${randomInt(1e4, 99999)}`,
      studentId: studentRecord.id,
      session: admissionSession,
      title: `${studentRecord.level} Academic Session Consolidated Fees`,
      amount: legacyTotal,
      amountPaid: 0,
      status: "UNPAID",
      isConsolidatedGrouping: true,
      includesAcceptance: includesAcceptanceInLegacy,
      dueDate: due,
      createdAt: utcNowIso()
    };
    if (!Array.isArray(state.invoices)) state.invoices = [];
    state.invoices.push(inv);
  }
  return studentRecord;
}
async function attemptAdmissionFeeActivation(app, student, actorUserId, ipAddress) {
  if (!app.feeActivationRequiredAt) return true;
  try {
    const prog = (db.getState().programmes || []).find((p) => p.id === app.programmeId);
    const level = student.level || `${prog?.qualification || "ND"} I`;
    await activateAdmissionFeeObligations({
      applicationId: app.id,
      studentId: student.id,
      programmeId: app.programmeId,
      session: app.session,
      level,
      activatedBy: actorUserId,
      ipAddress: ipAddress || "unknown"
    });
    return true;
  } catch {
    return false;
  }
}
apiRouter.get(
  "/admissions",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "REGISTRAR", "ADMISSIONS_OFFICER", "EXAM_OFFICER", "DEAN"),
  (req, res) => {
    const status = req.query.status;
    const progId = req.query.programmeId;
    const session = req.query.session;
    const state = db.getState();
    let apps = state.applications || [];
    if (req.user.role === "DEAN") {
      apps = apps.filter((a) => {
        const p = (state.programmes || []).find((pr) => pr.id === a.programmeId);
        return canDeanAccessSchoolRecord(state, req.user, a.schoolId || p?.schoolId, p?.departmentId);
      });
    }
    if (status) apps = apps.filter((a) => a.status === status);
    if (progId) apps = apps.filter((a) => a.programmeId === progId);
    if (session) apps = apps.filter((a) => a.session === session);
    const enriched = apps.map((a) => {
      const prog = (state.programmes || []).find((p) => p.id === a.programmeId);
      return {
        ...a,
        programmeName: prog ? prog.name : a.programmeName || a.programmeId
      };
    });
    return res.json({ success: true, applications: enriched });
  }
);
apiRouter.get("/admissions/my-application", authenticateToken, (req, res) => {
  const state = db.getState();
  const app = (state.applications || []).find((a) => a.userId === req.user.id);
  if (!app) {
    return res.status(404).json({
      success: false,
      message: "No application record found for this user."
    });
  }
  const prog = (state.programmes || []).find((p) => p.id === app.programmeId);
  return res.json({
    success: true,
    application: {
      ...app,
      programmeName: prog ? prog.name : app.programmeName || app.programmeId
    }
  });
});
apiRouter.get(
  "/admissions/fee-activation-retries",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "ADMISSIONS_OFFICER"),
  async (req, res) => {
    if (!isFeeManagementEnabled()) {
      return res.status(503).json({
        success: false,
        message: "The new fee management system is not enabled."
      });
    }
    try {
      const rawLimit = String(req.query.limit || "50");
      const limit = /^\d+$/.test(rawLimit) ? Number.parseInt(rawLimit, 10) : 50;
      const items = await listRetryableAdmissionFeeActivations(limit);
      return res.json({ success: true, items });
    } catch {
      return res.status(500).json({
        success: false,
        message: "Admission fee activation records could not be loaded."
      });
    }
  }
);
var ADMISSION_UPLOAD_DIR = path2.resolve(process.cwd(), "data", "uploads", "admissions");
var MAX_ADMISSION_DOC_BYTES = 5 * 1024 * 1024;
var ADMISSION_STAFF_ROLES = /* @__PURE__ */ new Set([
  "SUPER_ADMIN",
  "INSTITUTION_ADMIN",
  "RECTOR",
  "REGISTRAR",
  "ADMISSIONS_OFFICER",
  "EXAM_OFFICER",
  "DEAN"
]);
function detectAllowedDocumentType(buffer) {
  if (buffer.length >= 5 && buffer.subarray(0, 5).toString("ascii") === "%PDF-") {
    return { ext: ".pdf", mimeType: "application/pdf" };
  }
  if (buffer.length >= 3 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255) {
    return { ext: ".jpg", mimeType: "image/jpeg" };
  }
  if (buffer.length >= 8 && buffer[0] === 137 && buffer[1] === 80 && buffer[2] === 78 && buffer[3] === 71 && buffer[4] === 13 && buffer[5] === 10 && buffer[6] === 26 && buffer[7] === 10) {
    return { ext: ".png", mimeType: "image/png" };
  }
  return null;
}
function sanitizeUploadedDocumentList(rawDocs) {
  if (rawDocs === void 0 || rawDocs === null) return { docs: [] };
  if (!Array.isArray(rawDocs)) {
    return { docs: [], error: "Supporting documents must be a valid list." };
  }
  const clean = [];
  for (const item of rawDocs) {
    if (!item || typeof item !== "object") {
      return { docs: [], error: "Each supporting document entry must be an object." };
    }
    const label = String(item.label || "").trim();
    const url = String(item.url || "").trim();
    const fileName = String(item.fileName || "").trim();
    const id = String(item.id || "").trim();
    if (!label) {
      return {
        docs: [],
        error: "Each additional supporting document must include a document name."
      };
    }
    if (!url || !fileName || !id) {
      return {
        docs: [],
        error: `Please upload a valid file for supporting document "${label}".`
      };
    }
    clean.push({
      id,
      configId: item.configId || void 0,
      configKey: item.configKey || void 0,
      label,
      fileName,
      mimeType: String(item.mimeType || "application/octet-stream"),
      fileSize: Number(item.fileSize || 0) || void 0,
      url,
      uploadedAt: String(item.uploadedAt || utcNowIso()),
      verificationStatus: item.verificationStatus || "PENDING",
      rejectionReason: item.rejectionReason || void 0
    });
  }
  return { docs: clean };
}
function handleDocumentUploadPayload(state, body, uploaderUserId) {
  if (process.env.EDOCASTI_READ_ONLY_DATA === "true") {
    return {
      status: 403,
      payload: { success: false, message: "Uploads are disabled in read-only mode." }
    };
  }
  const label = String(body.label || "").trim();
  const configId = body.configId ? String(body.configId).trim() : "";
  const configKey = body.configKey ? String(body.configKey).trim() : "";
  const fileName = path2.basename(String(body.fileName || "").trim());
  const rawBase64 = String(body.base64Data || "").trim();
  if (!label || label.length > 120) {
    return { status: 400, payload: { success: false, message: "A document name (up to 120 characters) is required." } };
  }
  if (!fileName || !rawBase64) {
    return { status: 400, payload: { success: false, message: "A valid file name and file payload are required." } };
  }
  const docConfig = (state.supportingDocumentConfigs || []).find(
    (c) => configId && c.id === configId || configKey && (c.key === configKey || c.code === configKey)
  );
  const maxBytes = docConfig?.maxSizeMb ? Number(docConfig.maxSizeMb) * 1024 * 1024 : MAX_ADMISSION_DOC_BYTES;
  const base64Payload = rawBase64.includes(",") ? rawBase64.split(",").slice(1).join(",") : rawBase64;
  let buffer;
  try {
    buffer = Buffer.from(base64Payload, "base64");
  } catch {
    return { status: 400, payload: { success: false, message: "Invalid file encoding." } };
  }
  if (!buffer || buffer.length === 0) {
    return { status: 400, payload: { success: false, message: "Uploaded file is empty." } };
  }
  if (buffer.length > maxBytes) {
    const maxMbLabel = docConfig?.maxSizeMb || 5;
    return {
      status: 400,
      payload: { success: false, message: `Uploaded file "${label}" exceeds the ${maxMbLabel}MB size limit.` }
    };
  }
  const detected = detectAllowedDocumentType(buffer);
  if (!detected) {
    return {
      status: 400,
      payload: { success: false, message: "Accepted formats are PDF, JPG, and PNG only." }
    };
  }
  if (docConfig && Array.isArray(docConfig.allowedFileTypes) && docConfig.allowedFileTypes.length > 0) {
    const allowedExts = new Set(
      docConfig.allowedFileTypes.map((t) => t.toLowerCase().replace(".", "").replace("jpeg", "jpg"))
    );
    const detectedNorm = detected.ext.replace(".", "").replace("jpeg", "jpg");
    if (!allowedExts.has(detectedNorm)) {
      return {
        status: 400,
        payload: {
          success: false,
          message: `Invalid file type for "${docConfig.name}". Allowed: ${docConfig.allowedFileTypes.join(", ").toUpperCase()}.`
        }
      };
    }
  }
  const docId = `doc-${crypto5.randomUUID()}`;
  const draftToken = crypto5.randomBytes(16).toString("hex");
  const storedName = `${crypto5.randomUUID()}${detected.ext}`;
  fs2.mkdirSync(ADMISSION_UPLOAD_DIR, { recursive: true });
  const targetPath = path2.resolve(ADMISSION_UPLOAD_DIR, storedName);
  if (!targetPath.startsWith(ADMISSION_UPLOAD_DIR + path2.sep)) {
    return { status: 400, payload: { success: false, message: "Invalid storage path." } };
  }
  fs2.writeFileSync(targetPath, buffer);
  if (!Array.isArray(state.uploadedDocuments)) state.uploadedDocuments = [];
  const now = utcNowIso();
  state.uploadedDocuments.push({
    id: docId,
    uploadedByUserId: uploaderUserId,
    draftToken,
    configId: docConfig?.id || configId || void 0,
    configKey: docConfig?.key || docConfig?.code || configKey || void 0,
    label,
    fileName,
    storedName,
    mimeType: detected.mimeType,
    fileSize: buffer.length,
    uploadedAt: now
  });
  db.saveState();
  return {
    status: 201,
    payload: {
      success: true,
      draftToken,
      document: {
        id: docId,
        configId: docConfig?.id || configId || void 0,
        configKey: docConfig?.key || docConfig?.code || configKey || void 0,
        label,
        fileName,
        mimeType: detected.mimeType,
        fileSize: buffer.length,
        url: uploaderUserId === "guest" ? `/api/v1/admissions/documents/${docId}?draftToken=${draftToken}` : `/api/v1/admissions/documents/${docId}`,
        uploadedAt: now,
        verificationStatus: "PENDING"
      }
    }
  };
}
apiRouter.post("/admissions/upload-guest-document", (req, res) => {
  const state = db.getState();
  const actor = resolveOptionalUserFromReq(req);
  const result = handleDocumentUploadPayload(state, req.body || {}, actor ? actor.id : "guest");
  return res.status(result.status).json(result.payload);
});
apiRouter.post(
  "/admissions/upload-document",
  authenticateToken,
  (req, res) => {
    const state = db.getState();
    const result = handleDocumentUploadPayload(state, req.body || {}, req.user.id);
    if (result.status === 201) {
      const doc = result.payload.document;
      db.logAudit({
        userId: req.user.id,
        userEmail: req.user.email,
        action: "ADMISSION_DOCUMENT_UPLOADED",
        resource: "ADMISSION_DOCUMENT",
        details: { documentId: doc.id, label: doc.label, fileName: doc.fileName, mimeType: doc.mimeType, fileSize: doc.fileSize },
        ipAddress: clientIp(req)
      });
    }
    return res.status(result.status).json(result.payload);
  }
);
apiRouter.get("/admissions/documents/:docId", (req, res) => {
  const docId = String(req.params.docId || "").trim();
  if (!docId || !/^[a-zA-Z0-9_-]+$/.test(docId)) {
    return res.status(400).json({ success: false, message: "Invalid document ID." });
  }
  const state = db.getState();
  const record = (state.uploadedDocuments || []).find((d) => d.id === docId);
  if (!record) {
    return res.status(404).json({ success: false, message: "Document not found." });
  }
  const draftToken = String(req.query.draftToken || req.headers["x-draft-token"] || "");
  const actor = resolveOptionalUserFromReq(req);
  const draftAuthorized = Boolean(draftToken && record.draftToken && draftToken === record.draftToken);
  if (!actor && !draftAuthorized) {
    return res.status(401).json({ success: false, message: "Authentication required to view this document." });
  }
  if (actor) {
    const ownsLinkedApp = (state.applications || []).some(
      (a) => a.userId === actor.id && Array.isArray(a.uploadedDocuments) && a.uploadedDocuments.some((d) => d.id === docId)
    );
    const isAdminOrOwner = ADMISSION_STAFF_ROLES.has(actor.role) || record.uploadedByUserId === actor.id || ownsLinkedApp || draftAuthorized;
    if (!isAdminOrOwner) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to access this supporting document."
      });
    }
  }
  const targetPath = path2.resolve(ADMISSION_UPLOAD_DIR, String(record.storedName || ""));
  if (!targetPath.startsWith(ADMISSION_UPLOAD_DIR + path2.sep) || !fs2.existsSync(targetPath)) {
    return res.status(404).json({ success: false, message: "Document file not found on storage." });
  }
  const safeFileName = path2.basename(String(record.fileName || "document")).replace(/["\r\n]/g, "_");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Type", record.mimeType || "application/octet-stream");
  res.setHeader("Content-Disposition", `inline; filename="${safeFileName}"`);
  return res.sendFile(targetPath);
});
var CREDIT_GRADES = /* @__PURE__ */ new Set(["A1", "B2", "B3", "C4", "C5", "C6"]);
function countOLevelCreditsFromSitting(academicDetails) {
  const subjects = [];
  if (academicDetails.firstSitting?.subjects) {
    for (const s of academicDetails.firstSitting.subjects) subjects.push(s);
  }
  if (academicDetails.secondSitting?.subjects) {
    for (const s of academicDetails.secondSitting.subjects) subjects.push(s);
  }
  let creditCount = 0;
  let hasEnglishCredit = false;
  let hasMathCredit = false;
  for (const s of subjects) {
    const grade = String(s.grade || "").toUpperCase().trim();
    const subj = String(s.subject || "").toLowerCase().trim();
    if (CREDIT_GRADES.has(grade)) {
      creditCount += 1;
      if (subj.includes("english")) hasEnglishCredit = true;
      if (subj.includes("math")) hasMathCredit = true;
    }
  }
  return { creditCount, hasEnglishCredit, hasMathCredit };
}
apiRouter.post("/admissions/apply", (req, res) => {
  const state = db.getState();
  const body = req.body || {};
  let user = resolveOptionalUserFromReq(req);
  let issuedToken;
  if (!Array.isArray(state.applications)) state.applications = [];
  if (!Array.isArray(state.users)) state.users = [];
  if (!user) {
    const email = String(body.email || "").toLowerCase().trim();
    const username = String(body.username || "").toLowerCase().trim();
    const password = String(body.password || "");
    const confirmPassword = String(body.confirmPassword || "");
    const fullName = `${String(body.firstName || "").trim()} ${String(body.middleName || "").trim()} ${String(body.lastName || "").trim()}`.replace(/\s+/g, " ").trim();
    if (!email || !username || !password || !fullName) {
      return res.status(400).json({
        success: false,
        message: "First Name, Last Name, Username, Email Address, and Password are required."
      });
    }
    if (password.length < 6) {
      return res.status(400).json({ success: false, message: "Password must be at least 6 characters." });
    }
    if (confirmPassword && password !== confirmPassword) {
      return res.status(400).json({ success: false, message: "Password and Confirm Password do not match." });
    }
    const duplicateUser = state.users.find(
      (u) => String(u.email || "").toLowerCase() === email || u.username && String(u.username).toLowerCase() === username
    );
    if (duplicateUser) {
      return res.status(409).json({
        success: false,
        message: "An account with this email or username already exists. Please sign in to continue or update your application."
      });
    }
    user = {
      id: `usr-app-${Date.now()}`,
      username,
      email,
      passwordHash: hashPassword(password),
      fullName,
      phone: String(body.phone || "").trim(),
      photoUrl: body.photoUrl || "",
      role: "APPLICANT",
      isActive: true,
      isLocked: false,
      failedLoginAttempts: 0,
      createdAt: utcNowIso()
    };
    state.users.push(user);
    issuedToken = generateToken(user);
  }
  const apps = state.applications;
  const existing = apps.find((a) => a.userId === user.id);
  if (existing && (existing.status === "ADMITTED" || existing.status === "OFFERED" || existing.status === "ACCEPTED") && !existing.isUnlockedForEdit) {
    return res.status(403).json({
      success: false,
      message: "Your admission application is locked because admission has been offered. Contact the Registrar if edits are required."
    });
  }
  const settings = state.settings || {};
  const isV2 = Boolean(body.v2Application || body.certificationLevel || body.academicDetails || body.nextOfKin || body.paymentDetails);
  const currentSession = String(body.session || settings.currentSession || "2026/2027").trim();
  const programmeId = String(body.programmeId || existing?.programmeId || "prog-nd-agric").trim();
  const programme = (state.programmes || []).find((p) => p.id === programmeId);
  if (!programme) {
    return res.status(400).json({ success: false, message: "Selected programme does not exist." });
  }
  const certLevel = String(
    body.certificationLevel || programme.certificationLevel || programme.qualification || "ND"
  );
  const entryMode = body.entryMode === "Part-Time" ? "Part-Time" : "Full-Time";
  if (body.secondChoiceProgrammeId) {
    const secondProg = (state.programmes || []).find((p) => p.id === body.secondChoiceProgrammeId);
    if (!secondProg) {
      return res.status(400).json({ success: false, message: "Selected second choice programme does not exist." });
    }
    const secondLevel = secondProg.certificationLevel || secondProg.qualification;
    if (String(secondLevel).toLowerCase() !== String(certLevel).toLowerCase()) {
      return res.status(400).json({
        success: false,
        message: "Second choice course must belong to the same certification level."
      });
    }
  }
  const parsedDocs = "uploadedDocuments" in body ? sanitizeUploadedDocumentList(body.uploadedDocuments) : { docs: Array.isArray(existing?.uploadedDocuments) ? existing.uploadedDocuments : [] };
  if (parsedDocs.error) {
    return res.status(400).json({ success: false, message: parsedDocs.error });
  }
  const flags = [];
  if (isV2) {
    if (!body.firstName || !body.lastName || !body.gender || !body.dob || !body.phone || !body.email || !body.stateOfOrigin || !body.lga || !body.permanentHomeAddress) {
      return res.status(400).json({
        success: false,
        message: "Please complete all compulsory personal details fields."
      });
    }
    const nok = body.nextOfKin || {};
    if (!nok.firstName || !nok.lastName || !nok.relationship || !nok.phone || !nok.address) {
      return res.status(400).json({
        success: false,
        message: "Please complete all compulsory Next of Kin fields."
      });
    }
    const acad = body.academicDetails || {};
    const awaitingResult = Boolean(acad.awaitingResult);
    const minCredits = Number(settings.minOLevelCredits ?? 4);
    const minJamb = Number(settings.minJambScore ?? 100);
    if (certLevel === "ND") {
      const jambNum = acad.jambRegNumber || acad.jambNumber;
      if (!jambNum || !acad.jambYear || acad.jambScore === void 0 || acad.jambScore === null || acad.jambScore === "") {
        return res.status(400).json({
          success: false,
          message: "JAMB Registration Number, JAMB Year, and JAMB Score are compulsory for ND applicants."
        });
      }
      if (Number(acad.jambScore) < minJamb) {
        return res.status(400).json({
          success: false,
          message: `Minimum JAMB score for ND is ${minJamb}`
        });
      }
      if (awaitingResult) {
        flags.push("Awaiting Result");
      } else {
        if (!acad.firstSitting?.examName || !acad.firstSitting?.examNumber || !acad.firstSitting?.examType) {
          return res.status(400).json({
            success: false,
            message: "First Sitting O-Level details (Exam Name, Exam Number, Exam Type) are compulsory for ND applicants."
          });
        }
        const check = countOLevelCreditsFromSitting(acad);
        if (check.creditCount < minCredits || !check.hasEnglishCredit || !check.hasMathCredit) {
          return res.status(400).json({
            success: false,
            message: `Minimum ${minCredits} credits including English and Mathematics in not more than 2 sittings required (or select Awaiting Result).`
          });
        }
      }
    } else if (certLevel === "HND") {
      const hnd = acad.hndDetails || acad;
      const gradYear = hnd.yearOfGraduation || hnd.ndGraduationYear;
      if (!hnd.previousQualification || !hnd.previousInstitution || !hnd.courseStudiedInNd || !gradYear || !hnd.ndGrade || !hnd.ndCertificateNumber) {
        return res.status(400).json({
          success: false,
          message: "Previous ND/NCE qualification details and Certificate Number are compulsory for HND applicants."
        });
      }
      if (hnd.ndGrade === "Pass") {
        flags.push("Pass grade - may require 2 years IT or Pre-HND");
      }
      if (awaitingResult) {
        flags.push("Awaiting Result");
      } else {
        const check = countOLevelCreditsFromSitting(acad);
        if (check.creditCount < minCredits || !check.hasEnglishCredit || !check.hasMathCredit) {
          return res.status(400).json({
            success: false,
            message: `Minimum ${minCredits} credits including English and Mathematics in not more than 2 sittings required.`
          });
        }
      }
    } else if (certLevel === "Basic") {
      if (awaitingResult) {
        flags.push("Awaiting Result");
      }
    }
    const levelNorm = certLevel.toUpperCase();
    const activeConfigs = (state.supportingDocumentConfigs || []).filter(
      (c) => c.isActive !== false && c.isCompulsory === true && (c.key || c.code) !== "jamb_admission_letter" && (c.key || c.code) !== "ND_JAMB_ADMISSION_LETTER" && (c.appliesTo === "ALL" || String(c.appliesTo || "").toUpperCase() === levelNorm)
    );
    for (const cfg of activeConfigs) {
      const cfgKey = cfg.key || cfg.code || cfg.id;
      const matched = parsedDocs.docs.some(
        (d) => d.configId === cfg.id || cfgKey && d.configKey === cfgKey || String(d.label || "").toLowerCase() === String(cfg.name || "").toLowerCase()
      );
      if (!matched) {
        return res.status(400).json({
          success: false,
          message: `Missing Compulsory Document: ${cfg.name}`
        });
      }
    }
    const pay = body.paymentDetails || {};
    if (!pay.paymentMethod || !String(pay.transactionReference || "").trim()) {
      return res.status(400).json({
        success: false,
        message: "Application fee payment method and transaction reference / teller number are required."
      });
    }
    if (!body.declarationAccepted || !String(body.applicantSignature || "").trim()) {
      return res.status(400).json({
        success: false,
        message: "You must accept the declaration and enter your full name signature before submitting."
      });
    }
  }
  const passportDoc = parsedDocs.docs.find(
    (d) => d.configKey === "passport_photo" || d.configKey === "PASSPORT_PHOTO" || String(d.label || "").toLowerCase().includes("passport")
  );
  const resolvedPhoto = body.photoUrl || passportDoc?.url || existing?.photoUrl || user.photoUrl || "";
  if (resolvedPhoto && !isProfilePhotoLocked(state, user)) {
    const usr = (state.users || []).find((u) => u.id === user.id);
    if (usr) usr.photoUrl = resolvedPhoto;
  }
  const levelCode = certLevel.toUpperCase() === "BASIC" ? "BASIC" : certLevel.toUpperCase() === "HND" ? "HND" : "ND";
  const sessionYear = currentSession.slice(0, 4);
  const appNumber = existing?.applicationNumber?.startsWith("ECANR/") ? existing.applicationNumber : `ECANR/${sessionYear}/${levelCode}/${String(apps.length + 1).padStart(4, "0")}`;
  const cmsFeeAmount = certLevel === "Basic" ? Number(settings.basicApplicationFee ?? 5e3) : certLevel === "HND" ? Number(settings.hndApplicationFee ?? 1e4) : Number(settings.ndApplicationFee ?? 7500);
  const dobDate = body.dob ? new Date(body.dob) : null;
  const computedAge = dobDate && !Number.isNaN(dobDate.getTime()) ? Math.max(0, (/* @__PURE__ */ new Date()).getUTCFullYear() - dobDate.getUTCFullYear()) : body.age;
  const now = utcNowIso();
  const appData = {
    ...existing || {},
    id: existing ? existing.id : `app-${Date.now()}`,
    applicationNumber: appNumber,
    userId: user.id,
    certificationLevel: certLevel,
    schoolId: programme.schoolId || getDepartmentSchoolId(state, programme.departmentId) || "",
    departmentId: programme.departmentId,
    programmeId,
    secondChoiceProgrammeId: body.secondChoiceProgrammeId || void 0,
    entryMode,
    session: currentSession,
    firstName: body.firstName || String(user.fullName || "Applicant").split(" ")[0],
    lastName: body.lastName || String(user.fullName || "").split(" ").slice(1).join(" "),
    middleName: body.middleName || body.otherNames || "",
    otherNames: body.otherNames || body.middleName || "",
    username: user.username || body.username || "",
    gender: body.gender || "Male",
    dob: body.dob || "2005-01-01",
    age: computedAge,
    phone: body.phone || user.phone || "",
    email: body.email || user.email,
    photoUrl: resolvedPhoto,
    nationality: body.nationality || "Nigerian",
    country: body.country || "Nigeria",
    stateOfOrigin: body.stateOfOrigin || "Edo State",
    lga: body.lga || "Oredo",
    maritalStatus: body.maritalStatus || "Single",
    religion: body.religion || "",
    hasDisability: Boolean(body.hasDisability),
    disabilityDetails: body.disabilityDetails || "",
    permanentHomeAddress: body.permanentHomeAddress || body.residentialAddress || "",
    residentialAddress: body.residentialAddress || body.permanentHomeAddress || "",
    previousSchoolAttended: body.previousSchoolAttended || "",
    yearOfGraduation: body.yearOfGraduation || "",
    howDidYouHearAboutUs: body.howDidYouHearAboutUs || "",
    guardianName: body.guardianName || "",
    guardianPhone: body.guardianPhone || "",
    nextOfKin: body.nextOfKin || existing?.nextOfKin,
    academicDetails: body.academicDetails || existing?.academicDetails,
    oLevelResults: body.oLevelResults || (body.academicDetails?.firstSitting?.subjects ? body.academicDetails.firstSitting.subjects.map((s) => ({
      subject: s.subject,
      grade: s.grade,
      examNumber: body.academicDetails.firstSitting.examNumber,
      examType: body.academicDetails.firstSitting.examType
    })) : existing?.oLevelResults || []),
    uploadedDocuments: parsedDocs.docs,
    paymentDetails: body.paymentDetails ? {
      feeAmount: cmsFeeAmount,
      paymentMethod: body.paymentDetails.paymentMethod,
      transactionReference: String(body.paymentDetails.transactionReference || "").trim(),
      proofDocumentId: body.paymentDetails.proofDocumentId || void 0,
      proofDocumentUrl: body.paymentDetails.proofDocumentUrl || void 0,
      paymentDate: body.paymentDetails.paymentDate || now
    } : existing?.paymentDetails,
    declarationAccepted: Boolean(body.declarationAccepted ?? true),
    applicantSignature: String(body.applicantSignature || `${body.firstName || ""} ${body.lastName || ""}`).trim(),
    declarationDate: now,
    status: isV2 ? "PENDING" : "SUBMITTED",
    stageStatus: "SUBMITTED",
    flags: flags.length > 0 ? flags : void 0,
    isUnlockedForEdit: false,
    submittedAt: now,
    screeningNotes: flags.length > 0 ? `Flags: ${flags.join("; ")}` : "Your application is under review."
  };
  if (existing) {
    const idx = apps.findIndex((a) => a.id === existing.id);
    apps[idx] = appData;
  } else {
    apps.push(appData);
  }
  db.saveState();
  db.logAudit({
    userId: user.id,
    userEmail: user.email,
    action: "ADMISSION_APPLICATION_SUBMITTED",
    resource: "APPLICATION",
    details: {
      applicationNumber: appNumber,
      certificationLevel: certLevel,
      programmeId,
      supportingDocumentsCount: parsedDocs.docs.length,
      flags
    },
    ipAddress: clientIp(req)
  });
  return res.json({
    success: true,
    application: appData,
    ...issuedToken ? { token: issuedToken, user: serializeAuthUser(state, user) } : {}
  });
});
apiRouter.patch(
  "/admissions/:appId/documents/:docId/verify",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "REGISTRAR", "ADMISSIONS_OFFICER"),
  (req, res) => {
    const appId = String(req.params.appId || "");
    const docId = String(req.params.docId || "");
    const state = db.getState();
    const app = (state.applications || []).find((a) => a.id === appId);
    if (!app) return res.status(404).json({ success: false, message: "Application not found." });
    const doc = (app.uploadedDocuments || []).find((d) => d.id === docId);
    if (!doc) return res.status(404).json({ success: false, message: "Document not found on application." });
    const status = String((req.body || {}).verificationStatus || "").toUpperCase();
    if (!["VERIFIED", "REJECTED", "PENDING"].includes(status)) {
      return res.status(400).json({ success: false, message: "Status must be VERIFIED, REJECTED, or PENDING." });
    }
    const reason = String((req.body || {}).rejectionReason || "").trim();
    if (status === "REJECTED" && reason.length < 3) {
      return res.status(400).json({ success: false, message: "Provide a clear reason when rejecting a document." });
    }
    doc.verificationStatus = status;
    doc.rejectionReason = status === "REJECTED" ? reason : void 0;
    doc.verifiedBy = `${req.user.fullName} (${req.user.role})`;
    doc.verifiedAt = utcNowIso();
    db.saveState();
    return res.json({ success: true, application: app, document: doc });
  }
);
apiRouter.post(
  "/admissions/:appId/reupload-document",
  authenticateToken,
  (req, res) => {
    const appId = String(req.params.appId || "");
    const state = db.getState();
    const app = (state.applications || []).find((a) => a.id === appId && a.userId === req.user.id);
    if (!app) return res.status(404).json({ success: false, message: "Application not found or unauthorized." });
    const { replaceDocId, newDocument } = req.body || {};
    if (!newDocument || !newDocument.id || !newDocument.url) {
      return res.status(400).json({ success: false, message: "A replacement document payload is required." });
    }
    if (!Array.isArray(app.uploadedDocuments)) app.uploadedDocuments = [];
    const idx = app.uploadedDocuments.findIndex((d) => d.id === replaceDocId);
    const updatedEntry = {
      ...newDocument,
      verificationStatus: "PENDING",
      rejectionReason: void 0,
      uploadedAt: utcNowIso()
    };
    if (idx !== -1) {
      app.uploadedDocuments[idx] = updatedEntry;
    } else {
      app.uploadedDocuments.push(updatedEntry);
    }
    db.saveState();
    return res.json({ success: true, application: app });
  }
);
apiRouter.patch(
  "/admissions/:appId/unlock",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "REGISTRAR"),
  (req, res) => {
    const appId = String(req.params.appId || "");
    const state = db.getState();
    const app = (state.applications || []).find((a) => a.id === appId);
    if (!app) return res.status(404).json({ success: false, message: "Application not found." });
    app.isUnlockedForEdit = Boolean((req.body || {}).unlocked ?? true);
    db.saveState();
    db.logAudit({
      userId: req.user.id,
      userEmail: req.user.email,
      action: app.isUnlockedForEdit ? "APPLICATION_UNLOCKED_FOR_EDIT" : "APPLICATION_LOCKED",
      resource: "APPLICATION",
      details: { applicationId: app.id, applicationNumber: app.applicationNumber },
      ipAddress: clientIp(req)
    });
    return res.json({ success: true, application: app });
  }
);
apiRouter.put(
  "/admissions/:appId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "ADMISSIONS_OFFICER"),
  (req, res) => {
    const appId = String(req.params.appId || "");
    const app = (db.getState().applications || []).find((a) => a.id === appId);
    if (!app) {
      return res.status(404).json({ success: false, message: "Application not found." });
    }
    const body = req.body || {};
    if ("uploadedDocuments" in body) {
      const parsedDocs = sanitizeUploadedDocumentList(body.uploadedDocuments);
      if (parsedDocs.error) {
        return res.status(400).json({ success: false, message: parsedDocs.error });
      }
      body.uploadedDocuments = parsedDocs.docs;
    }
    const savedId = app.id;
    Object.assign(app, body);
    app.id = savedId;
    db.saveState();
    return res.json({ success: true, application: app });
  }
);
apiRouter.delete(
  "/admissions/:appId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN"),
  (req, res) => {
    const appId = String(req.params.appId || "");
    const apps = db.getState().applications || [];
    const idx = apps.findIndex((a) => a.id === appId);
    if (idx === -1) {
      return res.status(404).json({ success: false, message: "Application not found." });
    }
    apps.splice(idx, 1);
    db.saveState();
    return res.json({ success: true, message: "Application deleted." });
  }
);
apiRouter.get(
  "/admissions/:appId",
  authenticateToken,
  (req, res) => {
    const appId = String(req.params.appId || "");
    const state = db.getState();
    const app = (state.applications || []).find((a) => a.id === appId);
    if (!app) {
      return res.status(404).json({ success: false, message: "Application not found." });
    }
    const actor = req.user;
    const allowedStaff = /* @__PURE__ */ new Set([
      "SUPER_ADMIN",
      "INSTITUTION_ADMIN",
      "RECTOR",
      "REGISTRAR",
      "ADMISSIONS_OFFICER",
      "EXAM_OFFICER",
      "DEAN"
    ]);
    if (!allowedStaff.has(actor.role) && app.userId !== actor.id) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to view this applicant profile."
      });
    }
    const prog = (state.programmes || []).find((p) => p.id === app.programmeId);
    const linkedUser = (state.users || []).find((u) => u.id === app.userId);
    const enriched = {
      ...app,
      programmeName: prog ? prog.name : app.programmeName || app.programmeId,
      phone: app.phone || linkedUser?.phone || "",
      email: app.email || linkedUser?.email || "",
      photoUrl: app.photoUrl || linkedUser?.photoUrl || "",
      uploadedDocuments: Array.isArray(app.uploadedDocuments) ? app.uploadedDocuments : [],
      screeningHistory: Array.isArray(app.screeningHistory) ? app.screeningHistory : []
    };
    if (allowedStaff.has(actor.role)) {
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: "ADMISSION_PROFILE_VIEWED",
        resource: "APPLICATION",
        details: { applicationId: app.id, applicationNumber: app.applicationNumber },
        ipAddress: clientIp(req)
      });
    }
    return res.json({ success: true, application: enriched });
  }
);
apiRouter.patch(
  "/admissions/:appId/decision",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "REGISTRAR", "ADMISSIONS_OFFICER", "EXAM_OFFICER"),
  (req, res) => {
    const appId = String(req.params.appId || "");
    const { status, screeningNotes } = req.body || {};
    const validStatuses = /* @__PURE__ */ new Set(["PENDING", "UNDER_REVIEW", "WAITLISTED", "ADMITTED", "OFFERED", "NOT_ADMITTED", "REJECTED"]);
    if (!validStatuses.has(String(status || ""))) {
      return res.status(400).json({
        success: false,
        message: "Decision status must be PENDING, UNDER_REVIEW, WAITLISTED, ADMITTED, OFFERED, NOT_ADMITTED, or REJECTED."
      });
    }
    const cleanNotes = typeof screeningNotes === "string" ? screeningNotes.trim() : "";
    if ((status === "REJECTED" || status === "NOT_ADMITTED") && cleanNotes.length < 3) {
      return res.status(400).json({
        success: false,
        message: "A clear reason / comment is required before declining an application."
      });
    }
    const state = db.getState();
    const app = (state.applications || []).find((a) => a.id === appId);
    if (!app) {
      return res.status(404).json({ success: false, message: "Application not found." });
    }
    if (app.status === "ACCEPTED" && (status === "REJECTED" || status === "NOT_ADMITTED")) {
      return res.status(409).json({
        success: false,
        message: "An accepted admission offer cannot be rejected."
      });
    }
    const actor = req.user;
    const now = utcNowIso();
    app.status = status;
    if (cleanNotes) {
      app.screeningNotes = cleanNotes;
    }
    app.reviewedBy = `${actor.fullName} (${actor.role})`;
    app.decisionAt = now;
    app.notificationStatus = "PORTAL_STATUS_RECORDED";
    if (status === "ADMITTED" || status === "OFFERED") {
      const prog = (state.programmes || []).find((p) => p.id === app.programmeId);
      const dept = (state.departments || []).find((d) => d.id === prog?.departmentId);
      const school = (state.schools || []).find((s) => s.id === (dept?.schoolId || prog?.schoolId));
      const qual = prog?.certificationLevel || prog?.qualification || app.certificationLevel || "ND";
      if (!app.admittedMatricNumber) {
        app.admittedMatricNumber = buildMatriculationNumber(state, qual, app.session || state.settings?.currentSession || "2026/2027");
      }
      app.isUnlockedForEdit = false;
      const tpl = state.settings?.admissionLetterTemplate || "Congratulations {{fullName}}! You have been offered provisional admission into {{programmeName}} ({{departmentName}}, {{schoolName}}) for the {{session}} Academic Session. Matriculation Number: {{matricNumber}}.";
      const fullName = `${app.firstName || ""} ${app.middleName || ""} ${app.lastName || ""}`.replace(/\s+/g, " ").trim();
      app.admissionLetterRendered = tpl.replace(/\{\{fullName\}\}/g, fullName).replace(/\{\{programmeName\}\}/g, prog?.name || app.programmeName || "Programme").replace(/\{\{departmentName\}\}/g, dept?.name || "Academic Department").replace(/\{\{schoolName\}\}/g, school?.name || "Academic School").replace(/\{\{session\}\}/g, app.session || "2026/2027").replace(/\{\{matricNumber\}\}/g, app.admittedMatricNumber);
    }
    if (!Array.isArray(app.screeningHistory)) {
      app.screeningHistory = [];
    }
    app.screeningHistory.push({
      id: `scr-${Date.now()}-${randomInt(100, 999)}`,
      status,
      notes: cleanNotes || app.screeningNotes || void 0,
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      timestamp: now
    });
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "ADMISSION_DECISION_RECORDED",
      resource: "APPLICATION",
      details: {
        applicationId: appId,
        applicationNumber: app.applicationNumber,
        status,
        matricNumber: app.admittedMatricNumber || null,
        reason: cleanNotes || null,
        decisionBy: app.reviewedBy
      },
      ipAddress: clientIp(req)
    });
    return res.json({ success: true, application: app });
  }
);
apiRouter.post("/admissions/:appId/decline-offer", authenticateToken, (req, res) => {
  const appId = String(req.params.appId || "");
  const state = db.getState();
  const app = (state.applications || []).find((a) => a.id === appId && a.userId === req.user.id);
  if (!app) return res.status(404).json({ success: false, message: "Application not found or unauthorized." });
  if (app.status !== "ADMITTED" && app.status !== "OFFERED") {
    return res.status(400).json({ success: false, message: "Only offered/admitted applications can be declined." });
  }
  app.offerResponse = "DECLINED";
  app.offerRespondedAt = utcNowIso();
  db.saveState();
  return res.json({ success: true, application: app, message: "Admission offer declined." });
});
apiRouter.post("/admissions/:appId/pay-acceptance", authenticateToken, (req, res) => {
  const appId = String(req.params.appId || "");
  const state = db.getState();
  const user = req.user;
  const app = (state.applications || []).find((a) => a.id === appId && a.userId === user.id);
  if (!app) return res.status(404).json({ success: false, message: "Application not found or unauthorized." });
  if (!["ADMITTED", "OFFERED", "ACCEPTED"].includes(app.status)) {
    return res.status(400).json({ success: false, message: "Acceptance fee can only be paid after admission is offered." });
  }
  const body = req.body || {};
  const paymentMethod = String(body.paymentMethod || "Bank Transfer").trim();
  const transactionReference = String(body.transactionReference || "").trim();
  if (!transactionReference) {
    return res.status(400).json({ success: false, message: "Transaction reference or teller number is required." });
  }
  const feeAmount = Number(state.settings?.acceptanceFee || 15e3);
  app.acceptanceFeePaid = true;
  app.acceptancePaymentDetails = {
    feeAmount,
    paymentMethod,
    transactionReference,
    proofDocumentUrl: body.proofDocumentUrl || void 0,
    paidAt: utcNowIso()
  };
  let studentRecord = (state.students || []).find((s) => s.userId === user.id);
  if (studentRecord) {
    studentRecord.acceptanceFeePaid = true;
    studentRecord.acceptancePaymentRef = transactionReference;
    studentRecord.acceptancePaidAt = utcNowIso();
    studentRecord.acceptanceFeeAmount = feeAmount;
  } else {
    app.status = "ACCEPTED";
    app.offerResponse = "ACCEPTED";
    const applicantUser = (state.users || []).find((u) => u.id === user.id) || user;
    studentRecord = migrateApplicantToStudent(state, app, applicantUser, true);
    studentRecord.acceptanceFeePaid = true;
    studentRecord.acceptancePaymentRef = transactionReference;
  }
  db.saveState();
  const newToken = generateToken((state.users || []).find((u) => u.id === user.id) || user, req.impersonatedBy);
  return res.json({
    success: true,
    message: "Acceptance fee recorded and Student Portal access unlocked.",
    application: app,
    student: studentRecord,
    token: newToken,
    user: serializeAuthUser(state, (state.users || []).find((u) => u.id === user.id) || user)
  });
});
apiRouter.post("/admissions/:appId/accept-offer", authenticateToken, async (req, res) => {
  const appId = String(req.params.appId || "");
  const user = req.user;
  const state = db.getState();
  const app = (state.applications || []).find((a) => a.id === appId && a.userId === user.id);
  if (!app) {
    return res.status(404).json({ success: false, message: "Application not found or unauthorized." });
  }
  if (app.status !== "OFFERED" && app.status !== "ADMITTED") {
    return res.status(400).json({ success: false, message: "Only offered/admitted applications can be accepted." });
  }
  if (!String(app.session || "").trim()) {
    app.session = state.settings?.currentSession || "2026/2027";
  }
  const feeEnabled = isFeeManagementEnabled();
  const existingStudent = (state.students || []).some((s) => s.userId === user.id);
  const applicantUser = (state.users || []).find((u) => u.id === user.id) || user;
  try {
    app.status = "ACCEPTED";
    app.offerResponse = "ACCEPTED";
    app.offerRespondedAt = utcNowIso();
    const studentRecord = migrateApplicantToStudent(state, app, applicantUser, !feeEnabled);
    if (feeEnabled && !existingStudent) {
      app.feeActivationRequiredAt = utcNowIso();
    }
    db.saveState();
    const newToken = generateToken(applicantUser, req.impersonatedBy);
    let auditLogged = true;
    const ip = clientIp(req);
    try {
      db.logAudit({
        userId: applicantUser.id,
        userEmail: applicantUser.email,
        action: "ADMISSION_OFFER_ACCEPTED",
        resource: "APPLICATION",
        details: {
          matricNumber: studentRecord.matricNumber,
          studentId: studentRecord.id,
          feeActivationRequired: Boolean(app.feeActivationRequiredAt)
        },
        ipAddress: ip
      });
    } catch {
      auditLogged = false;
    }
    const activationOk = await attemptAdmissionFeeActivation(app, studentRecord, applicantUser.id, ip);
    const activationPending = Boolean(app.feeActivationRequiredAt) && !activationOk;
    const msg = activationPending ? "Admission accepted. Fee activation is pending and can be retried by an authorised administrator." : !auditLogged ? "Admission accepted, but its audit entry could not be saved. Please notify an administrator." : "Admission offer accepted successfully! Account migrated to Student.";
    return res.status(activationPending ? 202 : 200).json({
      success: true,
      feeActivationPending: activationPending,
      message: msg,
      auditWarning: !auditLogged,
      student: studentRecord,
      token: newToken,
      user: serializeAuthUser(state, applicantUser)
    });
  } catch {
    return res.status(500).json({
      success: false,
      message: "Admission processing could not be completed. Please contact the admissions office."
    });
  }
});
apiRouter.post(
  "/admissions/:appId/migrate-student",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "ADMISSIONS_OFFICER"),
  async (req, res) => {
    const appId = String(req.params.appId || "");
    const state = db.getState();
    const app = (state.applications || []).find((a) => a.id === appId);
    if (!app) {
      return res.status(404).json({ success: false, message: "Application not found." });
    }
    const applicantUser = (state.users || []).find((u) => u.id === app.userId);
    if (!applicantUser) {
      return res.status(404).json({ success: false, message: "Linked applicant user account not found." });
    }
    if (app.status !== "OFFERED" && app.status !== "ACCEPTED") {
      return res.status(409).json({
        success: false,
        message: "Only offered or already accepted applications can be migrated."
      });
    }
    if (!String(app.session || "").trim()) {
      return res.status(400).json({
        success: false,
        message: "The application admission session is missing."
      });
    }
    const feeEnabled = isFeeManagementEnabled();
    const programme = (state.programmes || []).find((p) => p.id === app.programmeId);
    const admissionLevel = `${programme?.qualification || "ND"} I`;
    const existingStudent = (state.students || []).some((s) => s.userId === applicantUser.id);
    if (!feeEnabled) {
      const total = calculateAdmissionFeeTotal(state, app.programmeId, admissionLevel, app.session);
      if (total === null) {
        const progCode = programme?.code || "this programme";
        return res.status(400).json({
          success: false,
          message: `No applicable legacy fee schedule is configured for ${progCode} (${admissionLevel}) for ${app.session}.`
        });
      }
    }
    const actor = req.user;
    const ip = clientIp(req);
    try {
      app.status = "ACCEPTED";
      const studentRecord = migrateApplicantToStudent(state, app, applicantUser, !feeEnabled);
      if (feeEnabled && !existingStudent) {
        app.feeActivationRequiredAt = utcNowIso();
      }
      db.saveState();
      let auditLogged = true;
      try {
        db.logAudit({
          userId: actor.id,
          userEmail: actor.email,
          action: "APPLICANT_MIGRATED_TO_STUDENT",
          resource: "STUDENT",
          details: {
            studentId: studentRecord.id,
            matricNumber: studentRecord.matricNumber,
            feeActivationRequired: Boolean(app.feeActivationRequiredAt)
          },
          ipAddress: ip
        });
      } catch {
        auditLogged = false;
      }
      const activationOk = await attemptAdmissionFeeActivation(app, studentRecord, actor.id, ip);
      const activationPending = Boolean(app.feeActivationRequiredAt) && !activationOk;
      const msg = activationPending ? "Student migration completed. Fee activation is pending and can be retried by an authorised administrator." : !auditLogged ? "Student migration completed, but its audit entry could not be saved. Please notify an administrator." : "Applicant migrated successfully.";
      return res.status(activationPending ? 202 : 200).json({
        success: true,
        feeActivationPending: activationPending,
        message: msg,
        auditWarning: !auditLogged,
        student: studentRecord,
        application: app
      });
    } catch {
      return res.status(500).json({
        success: false,
        message: "Student migration could not be completed. Please try again or contact support."
      });
    }
  }
);
apiRouter.post(
  "/admissions/:appId/retry-fee-activation",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "ADMISSIONS_OFFICER"),
  async (req, res) => {
    if (!isFeeManagementEnabled()) {
      return res.status(503).json({
        success: false,
        message: "The new fee management system is not enabled."
      });
    }
    const appId = String(req.params.appId || "");
    const state = db.getState();
    const app = (state.applications || []).find((a) => a.id === appId);
    if (!app) {
      return res.status(404).json({ success: false, message: "Application not found." });
    }
    if (app.status !== "ACCEPTED" || !app.feeActivationRequiredAt) {
      return res.status(409).json({
        success: false,
        message: "This application is not marked for new fee activation."
      });
    }
    const student = (state.students || []).find((s) => s.userId === app.userId);
    if (!student || student.programmeId !== app.programmeId) {
      return res.status(409).json({
        success: false,
        message: "The accepted application does not have a matching student record."
      });
    }
    const succeeded = await attemptAdmissionFeeActivation(app, student, req.user.id, clientIp(req));
    if (!succeeded) {
      return res.status(503).json({
        success: false,
        message: "Fee activation is still pending. Check the fee database and retry later."
      });
    }
    return res.json({
      success: true,
      feeActivationPending: false,
      message: "Admission fee obligations activated successfully.",
      applicationId: app.id,
      studentId: student.id
    });
  }
);
apiRouter.get("/students/me", authenticateToken, (req, res) => {
  const user = req.user;
  const state = db.getState();
  const student = (state.students || []).find((s) => s.userId === user.id);
  if (!student) {
    return res.status(404).json({ success: false, message: "Student profile not found." });
  }
  const gradSync = reassessAndSyncNdGraduation(state, student.id, {
    actor: `${user.fullName} (${user.role})`,
    trigger: "STUDENT_ME_LOAD"
  });
  const rec = reconcileStudentInvoicesAndPayments(state, student);
  if (gradSync.changed || rec.changed) {
    db.saveState();
  }
  const prog = (state.programmes || []).find((p) => p.id === student.programmeId);
  const dept = (state.departments || []).find((d) => d.id === student.departmentId);
  const app = (state.applications || []).find((a) => a.userId === user.id);
  const feeSummary = buildStudentFeeSummary(state, student);
  const acceptanceAmount = student.acceptanceFeeAmount || resolveAcceptanceFeeAmount(state, student);
  return res.json({
    success: true,
    student: {
      ...student,
      fullName: user.fullName,
      email: user.email,
      phone: user.phone,
      photoUrl: student.photoUrl || user.photoUrl || app?.photoUrl || "",
      programmeName: prog ? prog.name : null,
      departmentName: dept ? dept.name : null,
      graduationStatus: gradSync.eligibility.currentStage === "GRADUATED" ? "GRADUATED" : "NOT_GRADUATED",
      acceptanceFeePaid: feeSummary.acceptanceFeePaid,
      acceptanceFeeAmount: acceptanceAmount,
      idCardEligible: feeSummary.idCardEligible,
      totalOutstandingCompulsory: feeSummary.totalOutstandingCompulsory,
      outstandingCompulsoryItems: feeSummary.outstandingCompulsoryItems.map((item) => ({
        id: item.id,
        title: item.title,
        balance: item.balanceRemaining
      }))
    }
  });
});
apiRouter.get("/students/me/id-card", authenticateToken, (req, res) => {
  const user = req.user;
  const state = db.getState();
  const student = (state.students || []).find((s) => s.userId === user.id);
  if (!student) {
    return res.status(404).json({ success: false, message: "Student profile not found." });
  }
  const feeSummary = buildStudentFeeSummary(state, student);
  const acceptanceAmount = student.acceptanceFeeAmount || resolveAcceptanceFeeAmount(state, student);
  if (feeSummary.totalOutstandingCompulsory > 0) {
    db.logAudit({
      userId: user.id,
      userEmail: user.email,
      action: "ID_CARD_ACCESS_DENIED",
      resource: "STUDENT_ID_CARD",
      details: {
        studentId: student.id,
        totalOutstandingCompulsory: feeSummary.totalOutstandingCompulsory,
        unpaidItems: feeSummary.outstandingCompulsoryItems.map((i) => ({
          id: i.id,
          title: i.title,
          balance: i.balanceRemaining
        }))
      },
      ipAddress: clientIp(req)
    });
    return res.status(403).json({
      success: false,
      code: "COMPULSORY_FEES_REQUIRED",
      acceptanceFeeAmount: acceptanceAmount,
      totalOutstandingCompulsory: feeSummary.totalOutstandingCompulsory,
      outstandingCompulsoryItems: feeSummary.outstandingCompulsoryItems.map((i) => ({
        id: i.id,
        title: i.title,
        balance: i.balanceRemaining
      })),
      message: "Your Student ID Card is locked until all compulsory school and departmental fees are paid in full."
    });
  }
  const prog = (state.programmes || []).find((p) => p.id === student.programmeId);
  const dept = (state.departments || []).find((d) => d.id === student.departmentId);
  const app = (state.applications || []).find((a) => a.userId === user.id);
  db.logAudit({
    userId: user.id,
    userEmail: user.email,
    action: "ID_CARD_ACCESSED",
    resource: "STUDENT_ID_CARD",
    details: { studentId: student.id, matricNumber: student.matricNumber },
    ipAddress: clientIp(req)
  });
  return res.json({
    success: true,
    student: {
      ...student,
      fullName: user.fullName,
      email: user.email,
      phone: user.phone,
      photoUrl: student.photoUrl || user.photoUrl || app?.photoUrl || "",
      programmeName: prog ? prog.name : null,
      departmentName: dept ? dept.name : null,
      acceptanceFeePaid: true,
      acceptanceFeeAmount: acceptanceAmount,
      idCardEligible: true,
      totalOutstandingCompulsory: 0,
      outstandingCompulsoryItems: []
    }
  });
});
apiRouter.get("/students/me/documents", authenticateToken, (req, res) => {
  const state = db.getState();
  const student = (state.students || []).find((s) => s.userId === req.user.id);
  if (!student) {
    return res.status(404).json({ success: false, message: "Student profile not found." });
  }
  const app = (state.applications || []).find((a) => a.userId === req.user.id);
  const docs = Array.isArray(student.postAdmissionDocuments) ? student.postAdmissionDocuments : Array.isArray(app?.uploadedDocuments) ? app.uploadedDocuments : [];
  return res.json({ success: true, documents: docs });
});
apiRouter.post("/students/me/documents", authenticateToken, (req, res) => {
  const state = db.getState();
  const student = (state.students || []).find((s) => s.userId === req.user.id);
  if (!student) {
    return res.status(404).json({ success: false, message: "Student profile not found." });
  }
  const result = handleDocumentUploadPayload(state, req.body || {}, req.user.id);
  if (result.status !== 201) {
    return res.status(result.status).json(result.payload);
  }
  if (!Array.isArray(student.postAdmissionDocuments)) {
    const app = (state.applications || []).find((a) => a.userId === req.user.id);
    student.postAdmissionDocuments = Array.isArray(app?.uploadedDocuments) ? [...app.uploadedDocuments] : [];
  }
  const doc = result.payload.document;
  const existingIdx = student.postAdmissionDocuments.findIndex(
    (d) => doc.configKey && d.configKey === doc.configKey || d.label === doc.label
  );
  if (existingIdx !== -1) {
    student.postAdmissionDocuments[existingIdx] = doc;
  } else {
    student.postAdmissionDocuments.push(doc);
  }
  db.saveState();
  return res.status(201).json({ success: true, document: doc, documents: student.postAdmissionDocuments });
});
apiRouter.get(
  "/students",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "DEAN", "REGISTRAR", "BURSAR", "LECTURER", "HOD"),
  (req, res) => {
    const deptId = req.query.departmentId;
    const progId = req.query.programmeId;
    const level = req.query.level;
    const search = req.query.search;
    const state = db.getState();
    const syncOutcome = reassessAllNdStudentsGraduation(state, {
      actor: `${req.user.fullName} (${req.user.role})`,
      trigger: "STUDENTS_ROSTER_LOAD"
    });
    if (syncOutcome.changed) {
      db.saveState();
    }
    let students = (state.students || []).map((std) => {
      const usr = (state.users || []).find((u) => u.id === std.userId);
      const app = (state.applications || []).find((a) => a.userId === std.userId);
      const prog = (state.programmes || []).find((p) => p.id === std.programmeId);
      const dept = (state.departments || []).find((d) => d.id === std.departmentId);
      return {
        ...std,
        schoolId: std.schoolId || dept?.schoolId || prog?.schoolId || "",
        fullName: usr ? usr.fullName || "Unknown Student" : "Unknown Student",
        email: usr ? usr.email || "" : "",
        phone: usr ? usr.phone || "" : "",
        photoUrl: std.photoUrl || usr?.photoUrl || app?.photoUrl || "",
        programmeName: prog ? prog.name || "" : "",
        departmentName: dept ? dept.name || "" : "",
        graduationStatus: std.progressionStage === "GRADUATED" || std.progressionStatus === "GRADUATED" || std.academicStatus === "Graduated" ? "GRADUATED" : "NOT_GRADUATED",
        acceptanceFeePaid: hasStudentPaidAcceptanceFee(state, std),
        acceptanceFeeAmount: std.acceptanceFeeAmount || resolveAcceptanceFeeAmount(state, std)
      };
    });
    if (deptId) students = students.filter((s) => s.departmentId === deptId);
    if (progId) students = students.filter((s) => s.programmeId === progId);
    if (level) students = students.filter((s) => s.level === level);
    if (search) {
      const q = String(search).toLowerCase();
      students = students.filter(
        (s) => String(s.fullName || "").toLowerCase().includes(q) || String(s.matricNumber || "").toLowerCase().includes(q)
      );
    }
    const role = req.user.role;
    if (role === "DEAN") {
      students = students.filter(
        (s) => canDeanAccessSchoolRecord(state, req.user, s.schoolId, s.departmentId)
      );
    }
    if (role === "HOD") {
      const actorDept = req.user.departmentId;
      students = actorDept ? students.filter((s) => s.departmentId === actorDept) : [];
    }
    if (role === "LECTURER") {
      const assignedCourseIds = new Set(
        (state.courses || []).filter((c) => c.lecturerId === req.user.id).map((c) => c.id)
      );
      const enrolledStudentIds = new Set(
        (state.registrations || []).filter(
          (r) => (r.status === "APPROVED_BY_HOD" || r.status === "SUBMITTED") && (r.courseIds || []).some((cid) => assignedCourseIds.has(cid))
        ).map((r) => r.studentId)
      );
      students = students.filter((s) => enrolledStudentIds.has(s.id));
    }
    if (role === "EXAM_OFFICER") {
      const actorDept = req.user.departmentId;
      students = actorDept ? students.filter((s) => s.departmentId === actorDept) : [];
    }
    if (["HOD", "EXAM_OFFICER", "LECTURER", "BURSAR"].includes(role)) {
      students = students.map((s) => ({
        ...s,
        email: "",
        phone: "",
        photoUrl: "",
        gender: "",
        dob: "",
        emergencyContact: "",
        nextOfKin: ""
      }));
    }
    return res.json({ success: true, students });
  }
);
apiRouter.post(
  "/students",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "REGISTRAR"),
  (req, res) => {
    const body = req.body || {};
    const { fullName, email, programmeId } = body;
    if (!fullName || !email || !programmeId) {
      return res.status(400).json({
        success: false,
        message: "Full name, email, and programme are required."
      });
    }
    const state = db.getState();
    const cleanEmail = String(email).toLowerCase().trim();
    let user = (state.users || []).find((u) => String(u.email || "").toLowerCase() === cleanEmail);
    const nowMs = Date.now();
    if (!user) {
      user = {
        id: `usr-std-${nowMs}`,
        email: cleanEmail,
        passwordHash: hashPassword(String(body.password || "Password123!")),
        fullName: String(fullName).trim(),
        role: "STUDENT",
        phone: body.phone || "",
        photoUrl: body.photoUrl || "",
        isActive: true,
        isLocked: false,
        failedLoginAttempts: 0,
        createdAt: utcNowIso()
      };
      if (!Array.isArray(state.users)) state.users = [];
      state.users.push(user);
    } else {
      user.role = "STUDENT";
      if (body.photoUrl) user.photoUrl = body.photoUrl;
    }
    const prog = (state.programmes || []).find((p) => p.id === programmeId);
    const dept = (state.departments || []).find((d) => d.id === prog?.departmentId);
    const qual = prog?.qualification || "ND";
    const currentSession = state.settings?.currentSession || "2025/2026";
    const matric = `EDOCASTI/${qual}/${currentSession.slice(0, 4)}/${String((state.students || []).length + 101).padStart(4, "0")}`;
    const student = {
      id: `std-${nowMs}`,
      matricNumber: matric,
      userId: user.id,
      photoUrl: body.photoUrl || user.photoUrl || "",
      programmeId,
      departmentId: dept ? dept.id : "dept-agric",
      level: body.level || `${qual} I`,
      sessionAdmitted: currentSession,
      academicStatus: "Good Standing",
      progressionStage: "ND_I",
      progressionStatus: "ACTIVE",
      extensionYear: 0,
      gender: body.gender || "Male",
      dob: body.dob || "2004-01-01",
      emergencyContact: body.phone || "",
      nextOfKin: "Parent/Guardian",
      cgpa: 0,
      totalCreditsEarned: 0
    };
    if (!Array.isArray(state.students)) state.students = [];
    state.students.push(student);
    db.saveState();
    return res.status(201).json({ success: true, student });
  }
);
apiRouter.put(
  "/students/:studentId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "REGISTRAR"),
  (req, res) => {
    const studentId = String(req.params.studentId || "");
    const state = db.getState();
    const student = (state.students || []).find((s) => s.id === studentId);
    if (!student) {
      return res.status(404).json({ success: false, message: "Student not found." });
    }
    const body = req.body || {};
    if (body.matricNumber !== void 0 && body.matricNumber !== null) {
      student.matricNumber = String(body.matricNumber).trim();
    }
    if (body.level !== void 0 && body.level !== null) student.level = body.level;
    if (body.academicStatus !== void 0 && body.academicStatus !== null) {
      student.academicStatus = body.academicStatus;
    }
    if (body.cgpa !== void 0 && body.cgpa !== null) student.cgpa = Number(body.cgpa);
    if (body.totalCreditsEarned !== void 0 && body.totalCreditsEarned !== null) {
      student.totalCreditsEarned = Number(body.totalCreditsEarned);
    }
    if (body.emergencyContact !== void 0 && body.emergencyContact !== null) {
      student.emergencyContact = body.emergencyContact;
    }
    if (body.nextOfKin !== void 0 && body.nextOfKin !== null) student.nextOfKin = body.nextOfKin;
    if (body.photoUrl !== void 0 && body.photoUrl !== null) student.photoUrl = body.photoUrl;
    if (body.programmeId !== void 0 && body.programmeId !== null) student.programmeId = body.programmeId;
    if (body.departmentId !== void 0 && body.departmentId !== null) student.departmentId = body.departmentId;
    const usr = (state.users || []).find((u) => u.id === student.userId);
    if (usr) {
      if (body.fullName !== void 0 && body.fullName !== null) usr.fullName = String(body.fullName).trim();
      if (body.phone !== void 0 && body.phone !== null) usr.phone = body.phone;
      if (body.photoUrl !== void 0 && body.photoUrl !== null) usr.photoUrl = body.photoUrl;
    }
    db.saveState();
    return res.json({ success: true, student });
  }
);
apiRouter.delete(
  "/students/:studentId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN"),
  (req, res) => {
    const studentId = String(req.params.studentId || "");
    const students = db.getState().students || [];
    const idx = students.findIndex((s) => s.id === studentId);
    if (idx === -1) {
      return res.status(404).json({ success: false, message: "Student not found." });
    }
    students.splice(idx, 1);
    db.saveState();
    return res.json({ success: true, message: "Student record deleted." });
  }
);
function hodCanAccessReg(state, actor, reg) {
  const deptId = actor.departmentId;
  if (!deptId) return false;
  const regStudent = (state.students || []).find((s) => s.id === reg.studentId);
  const allowedCourseIds = new Set(
    (state.courses || []).filter((c) => c.departmentId === deptId).map((c) => c.id)
  );
  return Boolean(
    regStudent && regStudent.departmentId === deptId || (reg.courseIds || []).every((cid) => allowedCourseIds.has(cid))
  );
}
apiRouter.get(
  "/registrations",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "DEAN", "HOD", "LECTURER", "REGISTRAR"),
  (req, res) => {
    const session = req.query.session;
    const semester = req.query.semester;
    const studentId = req.query.studentId;
    const state = db.getState();
    let regs = state.registrations || [];
    const actor = req.user;
    const role = actor.role;
    if (role === "DEAN") {
      regs = regs.filter((r) => {
        const regStudent = (state.students || []).find((s) => s.id === r.studentId);
        return regStudent && canDeanAccessSchoolRecord(state, actor, regStudent.schoolId, regStudent.departmentId);
      });
    }
    if (role === "HOD") {
      const deptId = actor.departmentId;
      const deptCourseIds = new Set(
        (state.courses || []).filter((c) => c.departmentId === deptId).map((c) => c.id)
      );
      if (deptId) {
        regs = regs.filter((r) => {
          const regStudent = (state.students || []).find((s) => s.id === r.studentId);
          return regStudent && regStudent.departmentId === deptId || (r.courseIds || []).every((cid) => deptCourseIds.has(cid));
        });
      } else {
        regs = [];
      }
    }
    if (role === "LECTURER") {
      const assignedCourseIds = new Set(
        (state.courses || []).filter((c) => c.lecturerId === actor.id).map((c) => c.id)
      );
      regs = regs.filter(
        (r) => r.status === "APPROVED_BY_HOD" && (r.courseIds || []).some((cid) => assignedCourseIds.has(cid))
      ).map((r) => ({
        ...r,
        courseIds: (r.courseIds || []).filter((cid) => assignedCourseIds.has(cid))
      }));
    }
    if (session) regs = regs.filter((r) => r.session === session);
    if (semester) regs = regs.filter((r) => r.semester === semester);
    if (studentId) regs = regs.filter((r) => r.studentId === studentId);
    const enriched = regs.map((reg) => {
      const student = (state.students || []).find((s) => s.id === reg.studentId);
      const usr = student ? (state.users || []).find((u) => u.id === student.userId) : null;
      const courses = (reg.courseIds || []).map((cid) => (state.courses || []).find((item) => item.id === cid)).filter(Boolean).map((c) => ({
        id: c.id,
        code: c.code,
        title: c.title,
        creditUnits: c.creditUnits,
        level: c.level,
        semester: c.semester,
        lecturerName: c.lecturerName
      }));
      const prog = student ? (state.programmes || []).find((p) => p.id === student.programmeId) : null;
      const dept = student ? (state.departments || []).find((d) => d.id === student.departmentId) : null;
      return {
        ...reg,
        studentName: usr ? usr.fullName || "Unknown Student" : "Unknown Student",
        matricNumber: student ? student.matricNumber || "" : "",
        programmeName: prog ? prog.name || "" : "",
        departmentName: dept ? dept.name || "" : "",
        courses
      };
    });
    return res.json({ success: true, registrations: enriched });
  }
);
apiRouter.get(
  "/registrations/course-report",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "DEAN", "HOD", "REGISTRAR"),
  (req, res) => {
    const courseId = String(req.query.courseId || "").trim();
    const state = db.getState();
    const course = (state.courses || []).find((c) => c.id === courseId);
    if (!course) return res.status(404).json({ success: false, message: "Course not found." });
    const actor = req.user;
    if (actor.role === "HOD" && course.departmentId !== actor.departmentId) {
      return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
    }
    if (actor.role === "DEAN" && !canDeanAccessSchoolRecord(state, actor, course.schoolId, course.departmentId)) {
      return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
    }
    const activeSession = String(req.query.session || state.settings?.currentSession || "2026/2027").trim();
    const activeSemester = String(req.query.semester || course.semester || state.settings?.currentSemester || "First Semester").trim();
    const cohortStudents = (state.students || []).filter(
      (s) => s.programmeId === course.programmeId && String(s.level || "").trim() === String(course.level || "").trim() && s.progressionStatus !== "GRADUATED" && s.progressionStage !== "GRADUATED"
    );
    const regMap = /* @__PURE__ */ new Map();
    for (const reg of state.registrations || []) {
      if (reg.session === activeSession && reg.semester === activeSemester && Array.isArray(reg.courseIds) && reg.courseIds.includes(courseId) && reg.status !== "REJECTED") {
        regMap.set(reg.studentId, reg);
      }
    }
    const registeredStudents = [];
    const notRegisteredStudents = [];
    for (const s of cohortStudents) {
      const u = (state.users || []).find((usr) => usr.id === s.userId);
      const reg = regMap.get(s.id);
      const summary = {
        id: s.id,
        matricNumber: s.matricNumber,
        fullName: u?.fullName || "Student",
        level: s.level,
        status: reg ? "REGISTERED" : "NOT-REGISTERED",
        registrationStatus: reg?.status || null,
        submittedAt: reg?.createdAt || null
      };
      if (reg) registeredStudents.push(summary);
      else notRegisteredStudents.push(summary);
    }
    return res.json({
      success: true,
      course,
      session: activeSession,
      semester: activeSemester,
      registeredStudents,
      notRegisteredStudents
    });
  }
);
apiRouter.get("/registrations/my-registration", authenticateToken, (req, res) => {
  const state = db.getState();
  const student = (state.students || []).find((s) => s.userId === req.user.id);
  if (!student) {
    return res.status(404).json({ success: false, message: "Student record not found." });
  }
  const qSem = String(req.query.semester || "").trim();
  const qSession = String(req.query.session || "").trim();
  const targetSemester = qSem || state.settings?.currentSemester || "First Semester";
  const activeLevel = String(student.level || "").trim();
  const activeSession = qSession || String(student.progressionSession || state.settings?.currentSession || "").trim();
  const studentRegs = (state.registrations || []).filter(
    (r) => r.studentId === student.id && r.session === activeSession && String(r.level || "").trim() === activeLevel
  );
  const reg = studentRegs.find((r) => r.semester === targetSemester) || null;
  return res.json({
    success: true,
    registration: reg,
    registrations: studentRegs,
    activeLevel,
    activeSession,
    activeSemester: state.settings?.currentSemester || "First Semester",
    registrationDeadline: state.settings?.registrationDeadline || ""
  });
});
apiRouter.post("/registrations/register", authenticateToken, (req, res) => {
  const state = db.getState();
  const student = (state.students || []).find((s) => s.userId === req.user.id);
  if (!student) {
    return res.status(403).json({
      success: false,
      message: "Only active students can register courses."
    });
  }
  if (student.progressionStatus === "GRADUATED" || student.progressionStage === "GRADUATED" || student.academicStatus === "Graduated") {
    return res.status(403).json({
      success: false,
      message: "Graduated students cannot register for new courses."
    });
  }
  const settings = state.settings || {};
  const deadline = String(settings.registrationDeadline || "").trim();
  if (deadline) {
    const todayStr = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
    if (todayStr > deadline) {
      return res.status(403).json({
        success: false,
        code: "REGISTRATION_CLOSED",
        message: "Registration Closed"
      });
    }
  }
  const body = req.body || {};
  const courseIds = body.courseIds;
  const activeSemester = settings.currentSemester || "First Semester";
  if (body.semester && String(body.semester).trim() !== activeSemester) {
    return res.status(400).json({
      success: false,
      message: `Course registration is locked to the institution's single active semester: ${activeSemester}.`
    });
  }
  const targetSemester = activeSemester;
  if (!Array.isArray(courseIds) || courseIds.length === 0) {
    return res.status(400).json({ success: false, message: "Must select at least one course." });
  }
  const uniqueIds = Array.from(new Set(courseIds.map((cid) => String(cid))));
  const courses = (state.courses || []).filter((c) => uniqueIds.includes(c.id));
  if (courses.length !== uniqueIds.length) {
    return res.status(400).json({
      success: false,
      message: "One or more selected courses are invalid."
    });
  }
  const unpublishedCourse = courses.find((c) => c.isPublished === false);
  if (unpublishedCourse) {
    return res.status(400).json({
      success: false,
      message: `Course ${unpublishedCourse.code} is not currently published for registration.`
    });
  }
  const wrongProg = courses.find((c) => c.programmeId && c.programmeId !== student.programmeId);
  if (wrongProg && !body.crossProgrammeOverride) {
    return res.status(400).json({
      success: false,
      message: `Course ${wrongProg.code} does not belong to your programme.`
    });
  }
  const wrongSem = courses.find((c) => c.semester !== targetSemester);
  if (wrongSem) {
    return res.status(400).json({
      success: false,
      message: `Course ${wrongSem.code} belongs to ${wrongSem.semester}, not ${targetSemester}.`
    });
  }
  const isExtensionStudent = String(student.level || "").includes("Ext") || student.progressionStatus === "EXTENSION";
  if (!isExtensionStudent) {
    const wrongLevel = courses.find(
      (c) => c.level && String(c.level).trim() !== String(student.level || "").trim()
    );
    if (wrongLevel) {
      return res.status(400).json({
        success: false,
        message: `Course ${wrongLevel.code} (${wrongLevel.level}) does not match your current academic level (${student.level}).`
      });
    }
  }
  const totalCredits = courses.reduce((sum, c) => sum + Number.parseInt(String(c.creditUnits || 0), 10), 0);
  const currentSession = String(settings.currentSession || student.progressionSession || "2026/2027").trim();
  const activeLevel = String(student.level || "").trim();
  if (!Array.isArray(state.registrations)) state.registrations = [];
  const regs = state.registrations;
  const existing = regs.find(
    (r) => r.studentId === student.id && r.session === currentSession && String(r.level || "").trim() === activeLevel && r.semester === targetSemester
  );
  if (existing && existing.status !== "REJECTED") {
    return res.status(409).json({
      success: false,
      message: `Your ${activeLevel} ${targetSemester} course registration has already been submitted. It cannot be changed unless rejected by your HOD.`,
      registration: existing
    });
  }
  const actor = req.user;
  const now = utcNowIso();
  const prevHistory = Array.isArray(existing?.statusHistory) ? existing.statusHistory : [];
  const regData = {
    id: existing ? existing.id : `reg-${Date.now()}`,
    studentId: student.id,
    session: currentSession,
    semester: targetSemester,
    level: activeLevel,
    courseIds: uniqueIds,
    totalCredits,
    status: "SUBMITTED",
    statusHistory: [
      ...prevHistory,
      {
        status: "SUBMITTED",
        actorId: actor.id,
        actorEmail: actor.email,
        actorRole: actor.role,
        comment: existing ? "Resubmitted after rejection." : "Submitted for HOD review.",
        timestamp: now
      }
    ],
    createdAt: existing?.createdAt || now
  };
  if (existing) {
    const idx = regs.findIndex((r) => r.id === existing.id);
    regs[idx] = regData;
  } else {
    regs.push(regData);
  }
  db.saveState();
  db.logAudit({
    userId: actor.id,
    userEmail: actor.email,
    action: "COURSE_REGISTRATION_SUBMITTED",
    resource: "REGISTRATION",
    details: { level: activeLevel, session: currentSession, semester: targetSemester, totalCredits, coursesCount: uniqueIds.length },
    ipAddress: clientIp(req)
  });
  return res.json({ success: true, registration: regData });
});
apiRouter.post(
  "/registrations/approve-bulk",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "HOD"),
  (req, res) => {
    const body = req.body || {};
    const { registrationIds: regIds, session, semester } = body;
    if (!Array.isArray(regIds) && !session && !semester) {
      return res.status(400).json({
        success: false,
        message: "Provide registrationIds or a session/semester filter."
      });
    }
    const state = db.getState();
    const selectedIds = Array.isArray(regIds) ? new Set(regIds) : null;
    const now = utcNowIso();
    let approvedCount = 0;
    const actor = req.user;
    const isHod = actor.role === "HOD";
    for (const reg of state.registrations || []) {
      const selected = selectedIds !== null ? selectedIds.has(reg.id) : (!session || reg.session === session) && (!semester || reg.semester === semester);
      const withinDept = !isHod || hodCanAccessReg(state, actor, reg);
      if (selected && withinDept && reg.status === "SUBMITTED") {
        reg.status = "APPROVED_BY_HOD";
        reg.approvedAt = now;
        reg.approvedBy = `${actor.fullName} (${actor.role})`;
        approvedCount += 1;
      }
    }
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "COURSE_REGISTRATIONS_BULK_APPROVED",
      resource: "REGISTRATION",
      details: {
        approvedCount,
        registrationIds: Array.isArray(regIds) ? regIds : null,
        session,
        semester
      },
      ipAddress: clientIp(req)
    });
    return res.json({ success: true, approvedCount });
  }
);
apiRouter.patch(
  "/registrations/:regId/approve",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "HOD"),
  (req, res) => {
    const regId = String(req.params.regId || "");
    const state = db.getState();
    const reg = (state.registrations || []).find((r) => r.id === regId);
    if (!reg) {
      return res.status(404).json({ success: false, message: "Registration not found." });
    }
    const actor = req.user;
    if (actor.role === "HOD" && !hodCanAccessReg(state, actor, reg)) {
      return res.status(403).json({
        success: false,
        message: "You can only approve registrations for your department."
      });
    }
    if (reg.status === "APPROVED_BY_HOD") {
      return res.status(409).json({
        success: false,
        message: "This registration has already been approved."
      });
    }
    if (reg.status !== "SUBMITTED") {
      return res.status(400).json({
        success: false,
        message: "Only submitted registrations can be approved."
      });
    }
    reg.status = "APPROVED_BY_HOD";
    reg.approvedAt = utcNowIso();
    reg.approvedBy = `${actor.fullName} (${actor.role})`;
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "COURSE_REGISTRATION_APPROVED",
      resource: "REGISTRATION",
      details: { registrationId: regId, approvedBy: reg.approvedBy },
      ipAddress: clientIp(req)
    });
    return res.json({ success: true, registration: reg });
  }
);
apiRouter.patch(
  "/registrations/:regId/reject",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "HOD"),
  (req, res) => {
    const regId = String(req.params.regId || "");
    const state = db.getState();
    const reg = (state.registrations || []).find((r) => r.id === regId);
    if (!reg) {
      return res.status(404).json({ success: false, message: "Registration not found." });
    }
    const actor = req.user;
    if (actor.role === "HOD" && !hodCanAccessReg(state, actor, reg)) {
      return res.status(403).json({
        success: false,
        message: "You can only reject registrations for your department."
      });
    }
    if (reg.status === "REJECTED") {
      return res.status(409).json({
        success: false,
        message: "This course registration has already been rejected."
      });
    }
    if (reg.status !== "SUBMITTED") {
      return res.status(400).json({
        success: false,
        message: "Only submitted registrations can be rejected."
      });
    }
    const body = req.body || {};
    const rawComment = typeof body.comment === "string" ? body.comment : typeof body.reason === "string" ? body.reason : "";
    const comment = rawComment.trim();
    if (comment.length < 3) {
      return res.status(400).json({
        success: false,
        message: "A clear rejection comment is required when rejecting a course registration."
      });
    }
    const now = utcNowIso();
    reg.status = "REJECTED";
    reg.rejectionComment = comment;
    reg.rejectedBy = `${actor.fullName} (${actor.role})`;
    reg.rejectedAt = now;
    reg.notificationStatus = "PORTAL_STATUS_RECORDED";
    delete reg.approvedAt;
    delete reg.approvedBy;
    if (!Array.isArray(reg.statusHistory)) {
      reg.statusHistory = [];
    }
    reg.statusHistory.push({
      status: "REJECTED",
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      comment,
      timestamp: now
    });
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "COURSE_REGISTRATION_REJECTED",
      resource: "REGISTRATION",
      details: {
        registrationId: regId,
        studentId: reg.studentId,
        rejectedBy: reg.rejectedBy,
        comment
      },
      ipAddress: clientIp(req)
    });
    return res.json({ success: true, registration: reg });
  }
);
apiRouter.put(
  "/registrations/:regId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "HOD"),
  (req, res) => {
    const regId = String(req.params.regId || "");
    const state = db.getState();
    const reg = (state.registrations || []).find((r) => r.id === regId);
    if (!reg) {
      return res.status(404).json({ success: false, message: "Registration not found." });
    }
    const actor = req.user;
    if (actor.role === "HOD" && !hodCanAccessReg(state, actor, reg)) {
      return res.status(403).json({
        success: false,
        message: "You can only edit registrations for your department."
      });
    }
    if (reg.status === "APPROVED_BY_HOD") {
      return res.status(409).json({
        success: false,
        message: "Approved registrations are locked against changes."
      });
    }
    const body = req.body || {};
    if ("courseIds" in body) {
      const cids = body.courseIds;
      if (!Array.isArray(cids) || cids.length === 0) {
        return res.status(400).json({
          success: false,
          message: "At least one course must be selected."
        });
      }
      const courses = (state.courses || []).filter((c) => cids.includes(c.id));
      if (courses.length !== new Set(cids).size) {
        return res.status(400).json({
          success: false,
          message: "One or more selected courses are invalid."
        });
      }
      reg.courseIds = cids;
      reg.totalCredits = courses.reduce(
        (sum, c) => sum + Number.parseInt(String(c.creditUnits || 0), 10),
        0
      );
    }
    db.saveState();
    return res.json({ success: true, registration: reg });
  }
);
apiRouter.delete(
  "/registrations/:regId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN"),
  (req, res) => {
    const regId = String(req.params.regId || "");
    const regs = db.getState().registrations || [];
    const idx = regs.findIndex((r) => r.id === regId);
    if (idx === -1) {
      return res.status(404).json({ success: false, message: "Registration not found." });
    }
    regs.splice(idx, 1);
    db.saveState();
    return res.json({ success: true, message: "Registration deleted." });
  }
);
function recalculateStudentAcademicTotals(state, studentId) {
  const studentResults = (state.results || []).filter(
    (r) => r.studentId === studentId && r.status === "PUBLISHED"
  );
  const student = (state.students || []).find((s) => s.id === studentId);
  if (!student) return;
  if (studentResults.length === 0) {
    student.cgpa = 0;
    student.totalCreditsEarned = 0;
    return;
  }
  let totalWeighted = 0;
  let totalUnits = 0;
  let earnedCredits = 0;
  for (const r of studentResults) {
    const crs = (state.courses || []).find((c) => c.id === r.courseId);
    const units = crs ? Number.parseInt(String(crs.creditUnits ?? 3), 10) : 3;
    const gp = Number(r.gradePoint || 0);
    totalWeighted += gp * units;
    totalUnits += units;
    if (gp > 0) earnedCredits += units;
  }
  if (totalUnits > 0) {
    student.cgpa = Math.round(totalWeighted / totalUnits * 100) / 100;
    student.totalCreditsEarned = earnedCredits;
  }
}
apiRouter.get(
  "/results",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "EXAM_OFFICER", "DEAN", "HOD", "LECTURER"),
  (req, res) => {
    const courseId = req.query.courseId;
    const session = req.query.session;
    const semester = req.query.semester;
    const studentId = req.query.studentId;
    const status = req.query.status;
    const state = db.getState();
    let results = state.results || [];
    if (courseId) results = results.filter((r) => r.courseId === courseId);
    if (session) results = results.filter((r) => r.session === session);
    if (semester) results = results.filter((r) => r.semester === semester);
    if (studentId) results = results.filter((r) => r.studentId === studentId);
    if (status) results = results.filter((r) => r.status === status);
    const actor = req.user;
    const role = actor.role;
    if (role === "LECTURER") {
      const assignedIds = new Set(
        (state.courses || []).filter((c) => c.lecturerId === actor.id).map((c) => c.id)
      );
      results = results.filter((r) => assignedIds.has(r.courseId));
    }
    if (role === "HOD") {
      const deptId = actor.departmentId;
      const deptCourseIds = new Set(
        (state.courses || []).filter((c) => c.departmentId === deptId).map((c) => c.id)
      );
      results = deptId ? results.filter((r) => deptCourseIds.has(r.courseId)) : [];
    }
    if (role === "DEAN") {
      results = results.filter((r) => {
        const c = (state.courses || []).find((crs) => crs.id === r.courseId);
        return c && canDeanAccessSchoolRecord(state, actor, c.schoolId, c.departmentId);
      });
    }
    return res.json({
      success: true,
      results: results.map((r) => enrichResultWithCourse(state, r))
    });
  }
);
apiRouter.get(
  "/results/neon-attempts",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "LECTURER", "EXAM_OFFICER"),
  async (req, res) => {
    try {
      const state = db.getState();
      const allowedStatuses = /* @__PURE__ */ new Set([
        "SUBMITTED",
        "VERIFIED",
        "APPROVED",
        "PUBLISHED",
        "INVALIDATED",
        "CANCELLED"
      ]);
      for (const [label, maxLen] of [
        ["studentId", 200],
        ["courseId", 200],
        ["session", 40]
      ]) {
        if (label in req.query) {
          const val = String(req.query[label] || "");
          if (!val.trim() || val.trim().length > maxLen) {
            return res.status(400).json({ success: false, message: `Invalid ${label} filter.` });
          }
        }
      }
      const semArg = req.query.semester;
      if (semArg !== void 0 && semArg !== "First Semester" && semArg !== "Second Semester") {
        return res.status(400).json({ success: false, message: "Invalid semester filter." });
      }
      const statusArg = req.query.status;
      if (statusArg !== void 0 && !allowedStatuses.has(statusArg)) {
        return res.status(400).json({ success: false, message: "Invalid result status filter." });
      }
      const attempts = await listAcademicResultAttempts({
        studentId: String(req.query.studentId || "").trim() || null,
        courseId: String(req.query.courseId || "").trim() || null,
        academicSession: String(req.query.session || "").trim() || null,
        semester: semArg || null
      });
      const actor = req.user;
      const assignedCourseIds = actor.role === "LECTURER" ? new Set((state.courses || []).filter((c) => c.lecturerId === actor.id).map((c) => c.id)) : null;
      const out = [];
      for (const att of attempts) {
        if (assignedCourseIds !== null && !assignedCourseIds.has(String(att.course_id))) continue;
        if (statusArg !== void 0 && att.latest_event_type !== statusArg) continue;
        const student = (state.students || []).find((s) => s.id === att.student_id);
        const usr = student ? (state.users || []).find((u) => u.id === student.userId) : null;
        out.push({
          id: att.result_attempt_id,
          legacyResultId: att.legacy_result_id,
          courseId: att.course_id,
          studentId: att.student_id,
          matricNumber: student ? student.matricNumber || "" : "",
          studentName: usr ? usr.fullName || "Student" : "Student",
          session: att.academic_session,
          semester: att.semester,
          attemptNumber: att.attempt_number,
          caScore: Number(att.ca_score),
          examScore: Number(att.exam_score),
          totalScore: Number(att.total_score),
          grade: att.grade,
          gradePoint: Number(att.grade_point),
          status: att.latest_event_type,
          submittedBy: att.entered_by,
          latestEvent: {
            actorUserId: att.latest_event_actor_user_id,
            reason: att.latest_event_reason,
            at: att.latest_event_at
          },
          createdAt: att.created_at
        });
      }
      return res.json({ success: true, results: out, source: "NEON_ATTEMPT_LEDGER" });
    } catch {
      return res.status(503).json({
        success: false,
        message: "Neon result attempts are temporarily unavailable."
      });
    }
  }
);
apiRouter.post(
  "/results/neon-attempts/:attemptId/events",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "EXAM_OFFICER"),
  async (req, res) => {
    const cleanId = String(req.params.attemptId || "").trim();
    const { eventType, idempotencyKey: idem, reason } = req.body || {};
    if (!cleanId || cleanId.length > 200) {
      return res.status(400).json({ success: false, message: "A valid result attempt ID is required." });
    }
    if (eventType !== "VERIFIED" && eventType !== "APPROVED" && eventType !== "PUBLISHED") {
      return res.status(400).json({
        success: false,
        message: "Only VERIFIED, APPROVED, or PUBLISHED events may be recorded here."
      });
    }
    if (typeof idem !== "string" || !idem.trim() || idem.trim().length > 200) {
      return res.status(400).json({ success: false, message: "A valid idempotency key is required." });
    }
    if (reason !== void 0 && reason !== null && (typeof reason !== "string" || reason.length > 1e3)) {
      return res.status(400).json({
        success: false,
        message: "The reason must be text no longer than 1000 characters."
      });
    }
    const actor = req.user;
    try {
      const outcome = await appendAcademicResultEvent({
        resultAttemptId: cleanId,
        eventType,
        actorUserId: actor.id,
        idempotencyKey: idem.trim(),
        reason: typeof reason === "string" ? reason.trim() : null
      });
      if (outcome.created) {
        try {
          db.logAudit({
            userId: actor.id,
            userEmail: actor.email,
            action: `ACADEMIC_RESULT_${eventType}`,
            resource: "ACADEMIC_RESULT_ATTEMPT",
            details: { resultAttemptId: cleanId, eventId: outcome.event.id },
            ipAddress: clientIp(req)
          });
        } catch {
        }
      }
      const ev = outcome.event;
      return res.status(outcome.created ? 201 : 200).json({
        success: true,
        created: outcome.created,
        event: {
          id: ev.id,
          resultAttemptId: ev.result_attempt_id,
          eventType: ev.event_type,
          actorUserId: ev.actor_user_id,
          createdAt: ev.created_at
        }
      });
    } catch (err) {
      if (err?.message === "Academic result attempt not found.") {
        return res.status(404).json({ success: false, message: "Academic result attempt not found." });
      }
      return res.status(409).json({
        success: false,
        message: "The result workflow transition was rejected. Check the current stage and use a new idempotency key only for a new action."
      });
    }
  }
);
apiRouter.get("/results/my-results", authenticateToken, (req, res) => {
  const state = db.getState();
  const student = (state.students || []).find((s) => s.userId === req.user.id);
  if (!student) {
    return res.status(404).json({ success: false, message: "Student record not found." });
  }
  const out = (state.results || []).filter((r) => r.studentId === student.id).map((r) => sanitizeResultForStudent(state, r));
  return res.json({ success: true, results: out });
});
apiRouter.get("/complaints", authenticateToken, (req, res) => {
  const state = db.getState();
  const actor = req.user;
  const role = actor.role;
  let complaints = [...state.resultComplaints || []];
  if (role === "STUDENT") {
    const std = (state.students || []).find((s) => s.userId === actor.id);
    complaints = std ? complaints.filter((c) => c.studentId === std.id) : [];
  } else if (role === "LECTURER") {
    const myCourseIds = new Set(
      (state.courses || []).filter((c) => c.lecturerId === actor.id).map((c) => c.id)
    );
    complaints = complaints.filter((c) => myCourseIds.has(c.courseId));
  } else if (role === "HOD") {
    complaints = actor.departmentId ? complaints.filter((c) => c.departmentId === actor.departmentId) : [];
  } else if (role === "DEAN") {
    complaints = complaints.filter(
      (c) => canDeanAccessSchoolRecord(state, actor, c.schoolId, c.departmentId)
    );
  } else if (!["SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "EXAM_OFFICER", "REGISTRAR"].includes(role)) {
    return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
  }
  return res.json({ success: true, complaints });
});
apiRouter.post("/complaints", authenticateToken, (req, res) => {
  const state = db.getState();
  const actor = req.user;
  const student = (state.students || []).find((s) => s.userId === actor.id);
  if (actor.role !== "STUDENT" || !student) {
    return res.status(403).json({
      success: false,
      message: "Only students may submit result complaints."
    });
  }
  const body = req.body || {};
  const courseId = String(body.courseId || "").trim();
  const complaintType = String(body.complaintType || "").trim();
  const details = String(body.details || "").trim();
  const session = String(body.session || state.settings?.currentSession || "2026/2027").trim();
  const semester = String(body.semester || state.settings?.currentSemester || "First Semester").trim();
  if (!courseId || !complaintType || details.length < 5) {
    return res.status(400).json({
      success: false,
      message: "Course, complaint type, and detailed description (min 5 characters) are required."
    });
  }
  const course = (state.courses || []).find((c) => c.id === courseId);
  if (!course) {
    return res.status(404).json({ success: false, message: "Course not found." });
  }
  if (!Array.isArray(state.resultComplaints)) state.resultComplaints = [];
  const duplicate = state.resultComplaints.find(
    (c) => c.studentId === student.id && c.courseId === courseId && c.session === session && c.semester === semester && (c.status === "SUBMITTED" || c.status === "UNDER_REVIEW")
  );
  if (duplicate) {
    return res.status(409).json({
      success: false,
      message: "An active complaint for this course and session is already under review."
    });
  }
  const complaint = {
    id: `cmp-${Date.now()}`,
    studentId: student.id,
    studentName: actor.fullName,
    matricNumber: student.matricNumber,
    courseId: course.id,
    courseCode: course.code,
    courseTitle: course.title,
    schoolId: course.schoolId || getDepartmentSchoolId(state, course.departmentId) || student.schoolId || "",
    departmentId: course.departmentId || student.departmentId,
    session,
    semester,
    complaintType,
    details,
    supportingDocument: body.supportingDocument || void 0,
    status: "SUBMITTED",
    createdAt: utcNowIso()
  };
  state.resultComplaints.unshift(complaint);
  db.saveState();
  db.logAudit({
    userId: actor.id,
    userEmail: actor.email,
    action: "RESULT_COMPLAINT_SUBMITTED",
    resource: "RESULT_COMPLAINT",
    details: { complaintId: complaint.id, courseCode: course.code, complaintType, session, semester },
    ipAddress: clientIp(req)
  });
  return res.status(201).json({ success: true, complaint });
});
apiRouter.patch(
  "/complaints/:complaintId/status",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "DEAN", "HOD", "EXAM_OFFICER", "LECTURER"),
  (req, res) => {
    const complaintId = String(req.params.complaintId || "");
    const state = db.getState();
    const complaint = (state.resultComplaints || []).find((c) => c.id === complaintId);
    if (!complaint) return res.status(404).json({ success: false, message: "Complaint not found." });
    const actor = req.user;
    if (actor.role === "HOD" && complaint.departmentId !== actor.departmentId) {
      return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
    }
    if (actor.role === "DEAN" && !canDeanAccessSchoolRecord(state, actor, complaint.schoolId, complaint.departmentId)) {
      return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
    }
    if (actor.role === "LECTURER") {
      const course = (state.courses || []).find((c) => c.id === complaint.courseId);
      if (!course || course.lecturerId !== actor.id) {
        return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
      }
    }
    const body = req.body || {};
    const nextStatus = String(body.status || "").toUpperCase();
    if (!["UNDER_REVIEW", "RESOLVED", "REJECTED"].includes(nextStatus)) {
      return res.status(400).json({ success: false, message: "Status must be UNDER_REVIEW, RESOLVED, or REJECTED." });
    }
    const resolutionNotes = String(body.resolutionNotes || "").trim();
    if ((nextStatus === "RESOLVED" || nextStatus === "REJECTED") && resolutionNotes.length < 3) {
      return res.status(400).json({ success: false, message: "Provide resolution notes when resolving or rejecting a complaint." });
    }
    complaint.status = nextStatus;
    if (resolutionNotes) complaint.resolutionNotes = resolutionNotes;
    complaint.resolvedBy = `${actor.fullName} (${actor.role})`;
    if (nextStatus === "RESOLVED" || nextStatus === "REJECTED") {
      complaint.resolvedAt = utcNowIso();
    }
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "RESULT_COMPLAINT_UPDATED",
      resource: "RESULT_COMPLAINT",
      details: { complaintId: complaint.id, status: nextStatus, resolvedBy: complaint.resolvedBy },
      ipAddress: clientIp(req)
    });
    return res.json({ success: true, complaint });
  }
);
apiRouter.post(
  "/results/score-entry",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "LECTURER"),
  (req, res) => {
    const body = req.body || {};
    const { courseId, studentId } = body;
    if (!courseId || !studentId) {
      return res.status(400).json({
        success: false,
        message: "Course and student must be specified."
      });
    }
    const state = db.getState();
    const targetCourse = (state.courses || []).find((c) => c.id === courseId);
    if (!targetCourse) {
      return res.status(404).json({ success: false, message: "Course not found." });
    }
    const actor = req.user;
    if (actor.role === "LECTURER" && targetCourse.lecturerId !== actor.id) {
      return res.status(403).json({
        success: false,
        message: "You can only enter scores for courses assigned to you."
      });
    }
    const settings = state.settings || {};
    const approvedReg = (state.registrations || []).find(
      (r) => r.studentId === studentId && r.status === "APPROVED_BY_HOD" && Array.isArray(r.courseIds) && r.courseIds.includes(courseId)
    );
    const targetSession = body.session || approvedReg?.session || settings.currentSession || "2025/2026";
    const targetSemester = targetCourse.semester || body.semester || settings.currentSemester || "First Semester";
    const caMax = Number(settings.caMaxMarks ?? 40);
    const exMax = Number(settings.examMaxMarks ?? 60);
    const ca = Math.max(0, Math.min(Number(body.caScore || 0), caMax));
    const ex = Math.max(0, Math.min(Number(body.examScore || 0), exMax));
    const total = ca + ex;
    const gpInfo = computeGradeAndPoints(total);
    if (!Array.isArray(state.results)) state.results = [];
    const results = state.results;
    const existing = results.find(
      (r) => r.courseId === courseId && r.studentId === studentId && r.session === targetSession && (r.semester === targetSemester || targetCourse.semester === r.semester)
    );
    const now = utcNowIso();
    const prevHistory = Array.isArray(existing?.moderationHistory) ? existing.moderationHistory : [];
    const resultRecord = {
      id: existing ? existing.id : `res-${Date.now()}-${randomInt(0, 99)}`,
      courseId,
      studentId,
      matricNumber: body.matricNumber || existing?.matricNumber || "EDOCASTI/ND/2024/0000",
      studentName: body.studentName || existing?.studentName || "Student",
      session: targetSession,
      semester: targetSemester,
      caScore: ca,
      examScore: ex,
      totalScore: total,
      grade: gpInfo.grade,
      gradePoint: gpInfo.gradePoint,
      status: "SUBMITTED",
      submittedBy: `${actor.fullName} (${actor.role})`,
      submittedAt: now,
      moderationHistory: [
        ...prevHistory,
        {
          id: `mod-${Date.now()}-${randomInt(100, 999)}`,
          action: existing ? "RESUBMITTED" : "SUBMITTED",
          fromStatus: existing?.status,
          toStatus: "SUBMITTED",
          actorId: actor.id,
          actorEmail: actor.email,
          actorRole: actor.role,
          comment: existing ? `Resubmitted scores (CA ${ca}, Exam ${ex}, Total ${total}).` : `Submitted scores (CA ${ca}, Exam ${ex}, Total ${total}).`,
          updatedScores: { caScore: ca, examScore: ex, totalScore: total, grade: gpInfo.grade },
          timestamp: now
        }
      ]
    };
    if (existing) {
      const idx = results.findIndex((r) => r.id === existing.id);
      results[idx] = resultRecord;
    } else {
      results.push(resultRecord);
    }
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "RESULT_SCORE_ENTERED",
      resource: "RESULT",
      details: { courseId, studentId, ca, exam: ex, total, grade: gpInfo.grade },
      ipAddress: clientIp(req)
    });
    return res.json({ success: true, result: enrichResultWithCourse(state, resultRecord) });
  }
);
apiRouter.post(
  "/results/hod-approve-bulk",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "HOD"),
  (req, res) => {
    const body = req.body || {};
    const { resultIds, courseId } = body;
    if (resultIds !== void 0 && resultIds !== null && (!Array.isArray(resultIds) || resultIds.some((i) => typeof i !== "string"))) {
      return res.status(400).json({
        success: false,
        message: "Result IDs must be an array of valid IDs."
      });
    }
    const requestedIds = new Set(resultIds || []);
    const hasCourse = typeof courseId === "string" && courseId.trim().length > 0;
    if (requestedIds.size === 0 && !hasCourse) {
      return res.status(400).json({
        success: false,
        message: "Select submitted results or specify a course."
      });
    }
    const actor = req.user;
    const isAdminOverride = ["SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR"].includes(actor.role);
    const deptId = actor.departmentId;
    if (!isAdminOverride && !deptId) {
      return res.status(403).json({
        success: false,
        message: "Your account has no assigned department."
      });
    }
    const state = db.getState();
    const deptCourseIds = new Set(
      (state.courses || []).filter((c) => isAdminOverride || c.departmentId === deptId).map((c) => c.id)
    );
    if (!isAdminOverride && hasCourse && !deptCourseIds.has(courseId)) {
      return res.status(403).json({
        success: false,
        message: "You can only approve results for courses in your department."
      });
    }
    const now = utcNowIso();
    const eligible = [];
    for (const r of state.results || []) {
      const crs = (state.courses || []).find((c) => c.id === r.courseId);
      if (canHodApproveResult(actor, crs, r) && (isAdminOverride || deptCourseIds.has(r.courseId)) && (requestedIds.has(r.id) || hasCourse && r.courseId === courseId)) {
        eligible.push(r);
      }
    }
    for (const r of eligible) {
      r.status = "HOD_APPROVED";
      r.hodApprovedAt = now;
      r.hodApprovedBy = `${actor.fullName} (${actor.role})`;
    }
    if (eligible.length > 0) db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "RESULTS_HOD_BULK_APPROVED",
      resource: "RESULT",
      details: { count: eligible.length, resultIds: eligible.map((r) => r.id) },
      ipAddress: clientIp(req)
    });
    return res.json({
      success: true,
      approvedCount: eligible.length,
      skippedCount: Math.max(0, requestedIds.size - eligible.length)
    });
  }
);
apiRouter.post(
  "/results/approve-bulk",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "EXAM_OFFICER"),
  (req, res) => {
    const body = req.body || {};
    const { resultIds, courseId } = body;
    if (resultIds !== void 0 && resultIds !== null && (!Array.isArray(resultIds) || resultIds.some((i) => typeof i !== "string"))) {
      return res.status(400).json({
        success: false,
        message: "Result IDs must be an array of valid IDs."
      });
    }
    const requestedIds = new Set(resultIds || []);
    const hasCourse = typeof courseId === "string" && courseId.trim().length > 0;
    if (requestedIds.size === 0 && !hasCourse) {
      return res.status(400).json({
        success: false,
        message: "Select submitted results or specify a course."
      });
    }
    const state = db.getState();
    const actor = req.user;
    const now = utcNowIso();
    const touchedStudents = /* @__PURE__ */ new Set();
    const eligible = [];
    for (const r of state.results || []) {
      if (!isHodApprovedForPublication(r)) continue;
      if (actor.role === "EXAM_OFFICER") {
        const crs = (state.courses || []).find((c) => c.id === r.courseId);
        if (!canExamOfficerModerateResult(actor, crs, r)) continue;
      }
      if (requestedIds.has(r.id) || hasCourse && r.courseId === courseId) {
        eligible.push(r);
      }
    }
    for (const r of eligible) {
      r.status = "PUBLISHED";
      r.publishedAt = now;
      r.approvedBy = `${actor.fullName} (${actor.role})`;
      touchedStudents.add(r.studentId);
    }
    for (const sid of touchedStudents) {
      recalculateStudentAcademicTotals(state, sid);
      reassessAndSyncNdGraduation(state, sid, {
        actor: `${actor.fullName} (${actor.role})`,
        trigger: "RESULTS_BULK_PUBLISHED"
      });
    }
    if (eligible.length > 0) db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "RESULTS_BULK_APPROVED",
      resource: "RESULT",
      details: {
        count: eligible.length,
        requestedCount: requestedIds.size,
        courseId: hasCourse ? courseId : null,
        resultIds: eligible.map((r) => r.id)
      },
      ipAddress: clientIp(req)
    });
    return res.json({
      success: true,
      approvedCount: eligible.length,
      skippedCount: Math.max(0, requestedIds.size - eligible.length)
    });
  }
);
apiRouter.delete(
  "/results/student/:studentId",
  authenticateToken,
  requireRoles("SUPER_ADMIN"),
  (req, res) => {
    const studentId = String(req.params.studentId || "");
    const state = db.getState();
    const student = (state.students || []).find((s) => s.id === studentId);
    if (!student) {
      return res.status(404).json({ success: false, message: "Student not found." });
    }
    const originalCount = (state.results || []).length;
    state.results = (state.results || []).filter((r) => r.studentId !== studentId);
    const deletedCount = originalCount - state.results.length;
    student.cgpa = 0;
    student.totalCreditsEarned = 0;
    const actor = req.user;
    reassessAndSyncNdGraduation(state, studentId, {
      actor: `${actor.fullName} (${actor.role})`,
      trigger: "STUDENT_RESULTS_CLEARED"
    });
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "STUDENT_RESULTS_CLEARED",
      resource: "RESULT",
      details: {
        studentId: student.id,
        matricNumber: student.matricNumber,
        studentName: student.matricNumber,
        deletedCount
      },
      ipAddress: clientIp(req)
    });
    return res.json({
      success: true,
      message: deletedCount > 0 ? "Student results cleared." : "No result records were found for this student.",
      deletedCount
    });
  }
);
apiRouter.patch(
  "/results/:resId/hod-approve",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "HOD"),
  (req, res) => {
    const resId = String(req.params.resId || "");
    const state = db.getState();
    const result = (state.results || []).find((r) => r.id === resId);
    if (!result) {
      return res.status(404).json({ success: false, message: "Result not found." });
    }
    const actor = req.user;
    const course = (state.courses || []).find((c) => c.id === result.courseId);
    if (!canHodApproveResult(actor, course, result)) {
      return res.status(403).json({
        success: false,
        message: "You can only approve submitted results for courses in your department."
      });
    }
    const now = utcNowIso();
    const prevStatus = result.status;
    result.status = "HOD_APPROVED";
    result.hodApprovedAt = now;
    result.hodApprovedBy = `${actor.fullName} (${actor.role})`;
    delete result.rejectionComment;
    delete result.rejectedBy;
    delete result.rejectedAt;
    delete result.returnedComment;
    delete result.returnedBy;
    delete result.returnedAt;
    if (!Array.isArray(result.moderationHistory)) result.moderationHistory = [];
    result.moderationHistory.push({
      id: `mod-${Date.now()}-${randomInt(100, 999)}`,
      action: "HOD_APPROVED",
      fromStatus: prevStatus,
      toStatus: "HOD_APPROVED",
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      comment: typeof (req.body || {}).comment === "string" && (req.body || {}).comment.trim() ? (req.body || {}).comment.trim() : "Approved by HOD for Exam Officer moderation.",
      timestamp: now
    });
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "RESULT_HOD_APPROVED",
      resource: "RESULT",
      details: { resultId: result.id, courseId: result.courseId, studentId: result.studentId },
      ipAddress: clientIp(req)
    });
    return res.json({ success: true, result: enrichResultWithCourse(state, result) });
  }
);
apiRouter.patch(
  "/results/:resId/reject",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "HOD", "EXAM_OFFICER"),
  (req, res) => {
    const resId = String(req.params.resId || "");
    const state = db.getState();
    const result = (state.results || []).find((r) => r.id === resId);
    if (!result) {
      return res.status(404).json({ success: false, message: "Result not found." });
    }
    const actor = req.user;
    const course = (state.courses || []).find((c) => c.id === result.courseId);
    if (actor.role === "HOD") {
      if (!canHodApproveResult(actor, course, result)) {
        return res.status(403).json({
          success: false,
          message: "HODs can only reject SUBMITTED results for courses in their department."
        });
      }
    } else if (actor.role === "EXAM_OFFICER") {
      if (!isHodApprovedForPublication(result)) {
        return res.status(409).json({
          success: false,
          message: "Exam Officers can only reject HOD-approved results pending moderation."
        });
      }
      if (!canExamOfficerModerateResult(actor, course, result)) {
        return res.status(403).json({
          success: false,
          message: "You do not have moderation permission for this result."
        });
      }
    } else if (!["SUBMITTED", "HOD_APPROVED"].includes(result.status)) {
      return res.status(409).json({
        success: false,
        message: "Only submitted or HOD-approved results can be rejected."
      });
    }
    const body = req.body || {};
    const rawComment = typeof body.comment === "string" ? body.comment : typeof body.reason === "string" ? body.reason : "";
    const comment = rawComment.trim();
    if (comment.length < 3) {
      return res.status(400).json({
        success: false,
        message: "A clear rejection comment is required."
      });
    }
    const now = utcNowIso();
    const prevStatus = result.status;
    result.status = "REJECTED";
    result.rejectionComment = comment;
    result.rejectedBy = `${actor.fullName} (${actor.role})`;
    result.rejectedAt = now;
    if (!Array.isArray(result.moderationHistory)) result.moderationHistory = [];
    result.moderationHistory.push({
      id: `mod-${Date.now()}-${randomInt(100, 999)}`,
      action: "REJECTED",
      fromStatus: prevStatus,
      toStatus: "REJECTED",
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      comment,
      timestamp: now
    });
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "RESULT_REJECTED",
      resource: "RESULT",
      details: {
        resultId: result.id,
        courseId: result.courseId,
        studentId: result.studentId,
        fromStatus: prevStatus,
        rejectedBy: result.rejectedBy,
        comment
      },
      ipAddress: clientIp(req)
    });
    return res.json({ success: true, result: enrichResultWithCourse(state, result) });
  }
);
apiRouter.patch(
  "/results/:resId/return",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "EXAM_OFFICER"),
  (req, res) => {
    const resId = String(req.params.resId || "");
    const state = db.getState();
    const result = (state.results || []).find((r) => r.id === resId);
    if (!result) {
      return res.status(404).json({ success: false, message: "Result not found." });
    }
    if (!isHodApprovedForPublication(result)) {
      return res.status(409).json({
        success: false,
        message: "Only HOD-approved results pending moderation can be returned for correction."
      });
    }
    const actor = req.user;
    const course = (state.courses || []).find((c) => c.id === result.courseId);
    if (actor.role === "EXAM_OFFICER" && !canExamOfficerModerateResult(actor, course, result)) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to moderate this result."
      });
    }
    const body = req.body || {};
    const rawComment = typeof body.comment === "string" ? body.comment : typeof body.reason === "string" ? body.reason : "";
    const comment = rawComment.trim();
    if (comment.length < 3) {
      return res.status(400).json({
        success: false,
        message: "A clear correction note is required when returning a result for correction."
      });
    }
    const now = utcNowIso();
    const prevStatus = result.status;
    result.status = "RETURNED_FOR_CORRECTION";
    result.returnedComment = comment;
    result.returnedBy = `${actor.fullName} (${actor.role})`;
    result.returnedAt = now;
    if (!Array.isArray(result.moderationHistory)) result.moderationHistory = [];
    result.moderationHistory.push({
      id: `mod-${Date.now()}-${randomInt(100, 999)}`,
      action: "RETURNED_FOR_CORRECTION",
      fromStatus: prevStatus,
      toStatus: "RETURNED_FOR_CORRECTION",
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      comment,
      timestamp: now
    });
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "RESULT_RETURNED_FOR_CORRECTION",
      resource: "RESULT",
      details: {
        resultId: result.id,
        courseId: result.courseId,
        studentId: result.studentId,
        returnedBy: result.returnedBy,
        comment
      },
      ipAddress: clientIp(req)
    });
    return res.json({ success: true, result: enrichResultWithCourse(state, result) });
  }
);
apiRouter.patch(
  "/results/:resId/moderate",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "EXAM_OFFICER"),
  (req, res) => {
    const resId = String(req.params.resId || "");
    const state = db.getState();
    const resItem = (state.results || []).find((r) => r.id === resId);
    if (!resItem) {
      return res.status(404).json({ success: false, message: "Result not found." });
    }
    if (!isHodApprovedForPublication(resItem)) {
      return res.status(409).json({
        success: false,
        message: "Only HOD-approved results can be moderated here."
      });
    }
    const actor = req.user;
    const course = (state.courses || []).find((c) => c.id === resItem.courseId);
    if (actor.role === "EXAM_OFFICER" && !canExamOfficerModerateResult(actor, course, resItem)) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to moderate this result."
      });
    }
    const body = req.body || {};
    const settings = state.settings || {};
    const caMax = Number(settings.caMaxMarks ?? 40);
    const exMax = Number(settings.examMaxMarks ?? 60);
    const prevScores = {
      caScore: Number(resItem.caScore || 0),
      examScore: Number(resItem.examScore || 0),
      totalScore: Number(resItem.totalScore || 0),
      grade: String(resItem.grade || "F")
    };
    const nextCa = body.caScore !== void 0 && body.caScore !== null ? Math.max(0, Math.min(Number(body.caScore), caMax)) : prevScores.caScore;
    const nextExam = body.examScore !== void 0 && body.examScore !== null ? Math.max(0, Math.min(Number(body.examScore), exMax)) : prevScores.examScore;
    const scoresChanged = nextCa !== prevScores.caScore || nextExam !== prevScores.examScore;
    const comment = typeof body.moderationComment === "string" ? body.moderationComment.trim() : "";
    if (scoresChanged && comment.length < 3) {
      return res.status(400).json({
        success: false,
        message: "A moderation comment explaining the score adjustment is required."
      });
    }
    const now = utcNowIso();
    resItem.caScore = nextCa;
    resItem.examScore = nextExam;
    resItem.totalScore = nextCa + nextExam;
    const gpInfo = computeGradeAndPoints(resItem.totalScore);
    resItem.grade = gpInfo.grade;
    resItem.gradePoint = gpInfo.gradePoint;
    resItem.moderatedBy = `${actor.fullName} (${actor.role})`;
    resItem.moderatedAt = now;
    if (comment) resItem.moderationComment = comment;
    const updatedScores = {
      caScore: resItem.caScore,
      examScore: resItem.examScore,
      totalScore: resItem.totalScore,
      grade: resItem.grade
    };
    if (!Array.isArray(resItem.moderationHistory)) resItem.moderationHistory = [];
    const willPublish = Boolean(body.publish);
    resItem.moderationHistory.push({
      id: `mod-${Date.now()}-${randomInt(100, 999)}`,
      action: willPublish ? "MODERATED_AND_PUBLISHED" : "MODERATED",
      fromStatus: resItem.status,
      toStatus: willPublish ? "PUBLISHED" : resItem.status,
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      comment: comment || "Exam Officer moderation review completed.",
      previousScores: scoresChanged ? prevScores : void 0,
      updatedScores,
      timestamp: now
    });
    if (willPublish) {
      resItem.status = "PUBLISHED";
      resItem.publishedAt = now;
      resItem.approvedBy = `${actor.fullName} (${actor.role})`;
    }
    if (willPublish || resItem.status === "PUBLISHED") {
      recalculateStudentAcademicTotals(state, resItem.studentId);
      reassessAndSyncNdGraduation(state, resItem.studentId, {
        actor: `${actor.fullName} (${actor.role})`,
        trigger: "RESULT_MODERATED_PUBLISHED"
      });
    }
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: willPublish ? "RESULT_MODERATED_AND_PUBLISHED" : "RESULT_MODERATED",
      resource: "RESULT",
      details: {
        resultId: resId,
        courseId: resItem.courseId,
        studentId: resItem.studentId,
        scoresChanged,
        previousScores: scoresChanged ? prevScores : void 0,
        updatedScores,
        comment: comment || null
      },
      ipAddress: clientIp(req)
    });
    return res.json({ success: true, result: enrichResultWithCourse(state, resItem) });
  }
);
apiRouter.patch(
  "/results/:resId/publish",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "EXAM_OFFICER"),
  (req, res) => {
    const resId = String(req.params.resId || "");
    const state = db.getState();
    const resItem = (state.results || []).find((r) => r.id === resId);
    if (!resItem) {
      return res.status(404).json({ success: false, message: "Result not found." });
    }
    if (!isHodApprovedForPublication(resItem)) {
      return res.status(409).json({
        success: false,
        message: "Results must be approved by the HOD before Exam Officer moderation and publication."
      });
    }
    const actor = req.user;
    if (actor.role === "EXAM_OFFICER") {
      const course = (state.courses || []).find((c) => c.id === resItem.courseId);
      if (!canExamOfficerModerateResult(actor, course, resItem)) {
        return res.status(403).json({
          success: false,
          message: "You can only moderate HOD-approved results for your department."
        });
      }
    }
    const now = utcNowIso();
    const prevStatus = resItem.status;
    resItem.status = "PUBLISHED";
    resItem.publishedAt = now;
    resItem.approvedBy = `${actor.fullName} (${actor.role})`;
    if (!Array.isArray(resItem.moderationHistory)) resItem.moderationHistory = [];
    resItem.moderationHistory.push({
      id: `mod-${Date.now()}-${randomInt(100, 999)}`,
      action: "PUBLISHED",
      fromStatus: prevStatus,
      toStatus: "PUBLISHED",
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      comment: "Moderated and published by Exam Officer.",
      timestamp: now
    });
    recalculateStudentAcademicTotals(state, resItem.studentId);
    reassessAndSyncNdGraduation(state, resItem.studentId, {
      actor: `${actor.fullName} (${actor.role})`,
      trigger: "RESULT_PUBLISHED"
    });
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "RESULT_APPROVED_AND_PUBLISHED",
      resource: "RESULT",
      details: { resultId: resId, courseId: resItem.courseId, studentId: resItem.studentId },
      ipAddress: clientIp(req)
    });
    return res.json({ success: true, result: enrichResultWithCourse(state, resItem) });
  }
);
apiRouter.put(
  "/results/:resId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "LECTURER"),
  (req, res) => {
    const resId = String(req.params.resId || "");
    const state = db.getState();
    const resItem = (state.results || []).find((r) => r.id === resId);
    if (!resItem) {
      return res.status(404).json({ success: false, message: "Result not found." });
    }
    const actor = req.user;
    const course = (state.courses || []).find((c) => c.id === resItem.courseId);
    if (actor.role === "LECTURER" && (!course || course.lecturerId !== actor.id)) {
      return res.status(403).json({
        success: false,
        message: "You can only update results for courses assigned to you."
      });
    }
    const body = req.body || {};
    if (body.status !== void 0 && body.status !== null) {
      if (actor.role === "LECTURER") {
        return res.status(403).json({
          success: false,
          message: "Lecturers cannot approve or publish results."
        });
      }
      return res.status(400).json({
        success: false,
        message: "Result status can only be changed through the approval workflow."
      });
    }
    const prevStatus = resItem.status;
    const settings = state.settings || {};
    if (body.caScore !== void 0 && body.caScore !== null) {
      resItem.caScore = Math.max(0, Math.min(Number(body.caScore), Number(settings.caMaxMarks ?? 40)));
    }
    if (body.examScore !== void 0 && body.examScore !== null) {
      resItem.examScore = Math.max(0, Math.min(Number(body.examScore), Number(settings.examMaxMarks ?? 60)));
    }
    const now = utcNowIso();
    resItem.totalScore = Number(resItem.caScore || 0) + Number(resItem.examScore || 0);
    const gpInfo = computeGradeAndPoints(resItem.totalScore);
    resItem.grade = gpInfo.grade;
    resItem.gradePoint = gpInfo.gradePoint;
    resItem.status = "SUBMITTED";
    resItem.submittedBy = `${actor.fullName} (${actor.role})`;
    resItem.submittedAt = now;
    if (course?.semester) {
      resItem.semester = course.semester;
    }
    delete resItem.hodApprovedBy;
    delete resItem.hodApprovedAt;
    delete resItem.approvedBy;
    delete resItem.publishedAt;
    delete resItem.rejectionComment;
    delete resItem.rejectedBy;
    delete resItem.rejectedAt;
    delete resItem.returnedComment;
    delete resItem.returnedBy;
    delete resItem.returnedAt;
    if (!Array.isArray(resItem.moderationHistory)) resItem.moderationHistory = [];
    resItem.moderationHistory.push({
      id: `mod-${Date.now()}-${randomInt(100, 999)}`,
      action: "RESUBMITTED",
      fromStatus: prevStatus,
      toStatus: "SUBMITTED",
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      comment: `Scores updated and resubmitted (CA ${resItem.caScore}, Exam ${resItem.examScore}, Total ${resItem.totalScore}).`,
      updatedScores: {
        caScore: resItem.caScore,
        examScore: resItem.examScore,
        totalScore: resItem.totalScore,
        grade: resItem.grade
      },
      timestamp: now
    });
    recalculateStudentAcademicTotals(state, resItem.studentId);
    reassessAndSyncNdGraduation(state, resItem.studentId, {
      actor: `${actor.fullName} (${actor.role})`,
      trigger: "RESULT_RESUBMITTED"
    });
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "RESULT_RESUBMITTED",
      resource: "RESULT",
      details: {
        resultId: resId,
        courseId: resItem.courseId,
        studentId: resItem.studentId,
        fromStatus: prevStatus,
        caScore: resItem.caScore,
        examScore: resItem.examScore,
        totalScore: resItem.totalScore
      },
      ipAddress: clientIp(req)
    });
    return res.json({ success: true, result: enrichResultWithCourse(state, resItem) });
  }
);
apiRouter.patch(
  "/results/:resId/superadmin-override",
  authenticateToken,
  (req, res) => {
    const actor = req.user;
    const resId = String(req.params.resId || "").trim();
    if (actor.role !== "SUPER_ADMIN") {
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: "RESULT_SUPERADMIN_OVERRIDE_DENIED",
        resource: "RESULT",
        details: { resultId: resId, attemptedRole: actor.role },
        ipAddress: clientIp(req)
      });
      return res.status(403).json({
        success: false,
        message: "Only SUPER_ADMIN may override scores on published or moderated results."
      });
    }
    const state = db.getState();
    const resItem = (state.results || []).find((r) => r.id === resId);
    if (!resItem) {
      return res.status(404).json({ success: false, message: "Result record not found." });
    }
    const body = req.body || {};
    const settings = state.settings || {};
    const caMax = Number(settings.caMaxMarks ?? 40);
    const exMax = Number(settings.examMaxMarks ?? 60);
    const parseOverrideScore = (incoming, existing) => {
      if (incoming === void 0 || incoming === null) {
        return Number(existing);
      }
      if (typeof incoming === "string") {
        const trimmed = incoming.trim();
        if (trimmed === "") return Number.NaN;
        return Number(trimmed);
      }
      if (typeof incoming === "number") {
        return incoming;
      }
      return Number.NaN;
    };
    const rawCa = parseOverrideScore(body.caScore, resItem.caScore);
    const rawExam = parseOverrideScore(body.examScore, resItem.examScore);
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (!Number.isFinite(rawCa) || rawCa < 0 || rawCa > caMax) {
      return res.status(400).json({
        success: false,
        message: `CA score must be a valid number between 0 and ${caMax}.`
      });
    }
    if (!Number.isFinite(rawExam) || rawExam < 0 || rawExam > exMax) {
      return res.status(400).json({
        success: false,
        message: `Exam score must be a valid number between 0 and ${exMax}.`
      });
    }
    if (reason.length < 5) {
      return res.status(400).json({
        success: false,
        message: "A clear override reason (at least 5 characters) is required."
      });
    }
    const isPublished = String(resItem.status || "").trim().toUpperCase() === "PUBLISHED";
    if (isPublished && body.confirmPublished !== true) {
      return res.status(400).json({
        success: false,
        message: "Explicit confirmation is required before overriding a PUBLISHED result record."
      });
    }
    const previousScores = {
      caScore: Number(resItem.caScore || 0),
      examScore: Number(resItem.examScore || 0),
      totalScore: Number(resItem.totalScore || 0),
      grade: resItem.grade,
      gradePoint: Number(resItem.gradePoint || 0)
    };
    const totalScore = Math.round((rawCa + rawExam) * 100) / 100;
    const gpInfo = computeGradeAndPoints(totalScore);
    const now = utcNowIso();
    resItem.caScore = rawCa;
    resItem.examScore = rawExam;
    resItem.totalScore = totalScore;
    resItem.grade = gpInfo.grade;
    resItem.gradePoint = gpInfo.gradePoint;
    resItem.superAdminOverriddenBy = `${actor.fullName} (${actor.role})`;
    resItem.superAdminOverriddenAt = now;
    resItem.lastOverrideReason = reason;
    if (!Array.isArray(resItem.moderationHistory)) {
      resItem.moderationHistory = [];
    }
    resItem.moderationHistory.push({
      id: `mod-${Date.now()}-${randomInt(100, 999)}`,
      action: "SUPER_ADMIN_OVERRIDE",
      fromStatus: resItem.status,
      toStatus: resItem.status,
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      comment: reason,
      previousScores,
      updatedScores: {
        caScore: rawCa,
        examScore: rawExam,
        totalScore,
        grade: gpInfo.grade,
        gradePoint: gpInfo.gradePoint
      },
      timestamp: now
    });
    recalculateStudentAcademicTotals(state, resItem.studentId);
    const gradOutcome = reassessAndSyncNdGraduation(state, resItem.studentId, {
      actor: `${actor.fullName} (${actor.role})`,
      trigger: "SUPER_ADMIN_RESULT_OVERRIDE"
    });
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "SUPER_ADMIN_RESULT_OVERRIDE",
      resource: "RESULT",
      details: {
        legacyActionAlias: "RESULT_SUPERADMIN_OVERRIDE",
        resultId: resId,
        studentId: resItem.studentId,
        courseId: resItem.courseId,
        preservedStatus: resItem.status,
        previousScores,
        updatedScores: {
          caScore: rawCa,
          examScore: rawExam,
          totalScore,
          grade: gpInfo.grade,
          gradePoint: gpInfo.gradePoint
        },
        reason,
        graduationTransitioned: gradOutcome.transitioned,
        graduationReverted: gradOutcome.reverted
      },
      ipAddress: clientIp(req)
    });
    return res.json({
      success: true,
      result: enrichResultWithCourse(state, resItem),
      studentProgression: {
        currentStage: gradOutcome.eligibility.currentStage,
        progressionStatus: gradOutcome.eligibility.progressionStatus,
        graduationClass: gradOutcome.eligibility.graduationClass,
        eligible: gradOutcome.eligibility.eligible
      }
    });
  }
);
apiRouter.delete(
  "/results/:resId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "EXAM_OFFICER"),
  (req, res) => {
    const resId = String(req.params.resId || "");
    const state = db.getState();
    const results = state.results || [];
    const idx = results.findIndex((r) => r.id === resId);
    if (idx === -1) {
      return res.status(404).json({ success: false, message: "Result not found." });
    }
    const deleted = results[idx];
    results.splice(idx, 1);
    if (deleted?.studentId) {
      recalculateStudentAcademicTotals(state, deleted.studentId);
      const actor = req.user;
      reassessAndSyncNdGraduation(state, deleted.studentId, {
        actor: `${actor.fullName} (${actor.role})`,
        trigger: "RESULT_DELETED"
      });
    }
    db.saveState();
    return res.json({ success: true, message: "Result record deleted." });
  }
);
apiRouter.get(
  "/documents",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "REGISTRAR"),
  (_req, res) => {
    const state = db.getState();
    const docs = (state.issuedDocuments || []).map((doc) => {
      const inv = (state.invoices || []).find((i) => i.id === doc.invoiceId);
      const published = (state.results || []).filter((r) => r.studentId === doc.studentId && r.status === "PUBLISHED").map((r) => {
        const crs = (state.courses || []).find((c) => c.id === r.courseId);
        return {
          ...r,
          courseCode: crs ? crs.code : r.courseId,
          courseTitle: crs ? crs.title : "Course",
          creditUnits: crs ? crs.creditUnits ?? 3 : 3
        };
      });
      return {
        ...doc,
        paymentStatus: inv ? inv.status || "UNPAID" : "UNPAID",
        resultsSnapshot: published
      };
    });
    return res.json({ success: true, documents: docs });
  }
);
apiRouter.get("/documents/my-documents", authenticateToken, (req, res) => {
  const state = db.getState();
  const student = (state.students || []).find((s) => s.userId === req.user.id);
  if (!student) {
    return res.status(404).json({ success: false, message: "Student profile not found." });
  }
  const usr = (state.users || []).find((u) => u.id === student.userId);
  const admissionApp = (state.applications || []).find(
    (a) => a.userId === student.userId && a.status === "ACCEPTED"
  );
  const programme = (state.programmes || []).find((p) => p.id === student.programmeId);
  const department = (state.departments || []).find((d) => d.id === student.departmentId);
  const admissionLetter = [];
  if (admissionApp) {
    const fallbackName = `${admissionApp.firstName || ""} ${admissionApp.lastName || ""}`.trim();
    admissionLetter.push({
      id: `admission-${admissionApp.id}`,
      studentId: student.id,
      type: "ADMISSION_LETTER",
      title: "Official Admission Letter",
      documentNumber: admissionApp.applicationNumber,
      matricNumber: student.matricNumber,
      studentName: usr?.fullName || fallbackName,
      programmeName: programme ? programme.name : "National Diploma Programme",
      departmentName: department ? department.name || "" : "",
      level: student.level,
      photoUrl: student.photoUrl || usr?.photoUrl || admissionApp.photoUrl || "",
      session: admissionApp.session,
      generatedAt: admissionApp.decisionAt || admissionApp.submittedAt,
      generatedBy: admissionApp.reviewedBy || "Admissions Office",
      paymentStatus: "NOT_REQUIRED",
      isUnlocked: true,
      remarks: "Admission offer accepted. This letter confirms the student admission."
    });
  }
  const acceptancePaid = hasStudentPaidAcceptanceFee(state, student);
  const acceptanceAmount = student.acceptanceFeeAmount || resolveAcceptanceFeeAmount(state, student);
  const issuedDocs = [];
  for (const doc of state.issuedDocuments || []) {
    if (doc.studentId !== student.id) continue;
    const inv = (state.invoices || []).find((i) => i.id === doc.invoiceId);
    const payStatus = inv ? inv.status || "UNPAID" : "UNPAID";
    const reqAcc = doc.type === "FINAL_CERTIFICATE";
    const isUnlocked = payStatus === "PAID" && (!reqAcc || acceptancePaid);
    let publishedResults = null;
    if (isUnlocked) {
      publishedResults = (state.results || []).filter((r) => r.studentId === student.id && r.status === "PUBLISHED").map((r) => sanitizeResultForStudent(state, r));
    }
    const item = {
      ...doc,
      photoUrl: doc.photoUrl || student.photoUrl || usr?.photoUrl || "",
      paymentStatus: payStatus,
      acceptanceFeePaid: acceptancePaid,
      acceptanceFeeAmount: acceptanceAmount,
      isUnlocked
    };
    if (publishedResults !== null) {
      item.resultsSnapshot = publishedResults;
    }
    issuedDocs.push(item);
  }
  return res.json({
    success: true,
    documents: [...admissionLetter, ...issuedDocs],
    acceptanceFeePaid: acceptancePaid,
    acceptanceFeeAmount: acceptanceAmount
  });
});
apiRouter.post(
  "/documents/generate",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "REGISTRAR"),
  async (req, res) => {
    const body = req.body || {};
    const { studentId, type: docType, remarks, classification } = body;
    const actor = req.user;
    if ("feeAmount" in body && body.feeAmount !== void 0 && body.feeAmount !== null) {
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: "DOCUMENT_FEE_OVERRIDE_REJECTED",
        resource: "DOCUMENT",
        details: {
          studentId: studentId || null,
          type: docType || null,
          attemptedFeeAmount: body.feeAmount,
          endpoint: "POST /api/v1/documents/generate"
        },
        ipAddress: clientIp(req)
      });
      return res.status(403).json({
        success: false,
        code: "DOCUMENT_FEE_OVERRIDE_FORBIDDEN",
        message: "Document processing fees are controlled exclusively by the Bursary Fee Catalog and cannot be supplied or overridden during document generation."
      });
    }
    if (!studentId || docType !== "TRANSCRIPT" && docType !== "FINAL_CERTIFICATE") {
      return res.status(400).json({
        success: false,
        message: "Valid studentId and document type (TRANSCRIPT or FINAL_CERTIFICATE) are required."
      });
    }
    const state = db.getState();
    const student = (state.students || []).find((s) => s.id === studentId);
    if (!student) {
      return res.status(404).json({ success: false, message: "Student not found." });
    }
    const existing = (state.issuedDocuments || []).find(
      (d) => d.studentId === studentId && d.type === docType
    );
    if (existing) {
      const label = docType === "TRANSCRIPT" ? "Transcript" : "Final Certificate";
      return res.status(409).json({
        success: false,
        message: `${label} has already been generated for this student.`
      });
    }
    const gradSync = reassessAndSyncNdGraduation(state, studentId, {
      actor: `${actor.fullName} (${actor.role})`,
      trigger: `LEGACY_DOCUMENT_GENERATION_${docType}`
    });
    const rec = reconcileStudentInvoicesAndPayments(state, student);
    if (gradSync.changed || rec.changed) {
      db.saveState();
    }
    if (docType === "FINAL_CERTIFICATE") {
      const eligibility = gradSync.eligibility;
      if (eligibility.currentStage !== "GRADUATED") {
        return res.status(409).json({
          success: false,
          message: eligibility.eligible ? "Final certificate can only be issued to graduated students. Student has met all academic graduation requirements \u2014 approve graduation in Registrar: Academic Progression \u2192 Graduation Review first." : eligibility.blockedReason ? `Final certificate can only be issued to graduated students. ${eligibility.blockedReason}` : "Final certificate can only be issued to graduated students.",
          currentStage: eligibility.currentStage,
          graduationEligible: eligibility.eligible,
          nonGraduatingReasons: eligibility.nonGraduatingReasons
        });
      }
    }
    const catalogResolution = await resolveDocumentCatalogFeeSafe(docType);
    if (!catalogResolution.ok) {
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: "DOCUMENT_GENERATION_BLOCKED_UNCONFIGURED_FEE",
        resource: "DOCUMENT",
        details: {
          studentId,
          type: docType,
          feeCode: catalogResolution.feeCode,
          errorCode: catalogResolution.errorCode,
          reason: catalogResolution.message
        },
        ipAddress: clientIp(req)
      });
      return res.status(catalogResolution.statusCode).json({
        success: false,
        code: catalogResolution.errorCode,
        feeCode: catalogResolution.feeCode,
        message: catalogResolution.message
      });
    }
    const gate = evaluateDocumentPaymentGate(state, student, docType, catalogResolution);
    if (!gate.eligible) {
      const docLabel = docType === "FINAL_CERTIFICATE" ? "certificate" : "transcript";
      const detailText = gate.blockingItems.map((b) => `${b.title}: \u20A6${b.balanceRemaining.toLocaleString("en-NG")}`).join("; ");
      return res.status(409).json({
        success: false,
        message: `Cannot generate ${docLabel}: ${gate.blockingItems.length} unpaid fee item(s) \u2014 ${detailText}.`,
        blockingItems: gate.blockingItems,
        pendingVerificationItems: gate.pendingVerificationItems,
        statusLines: gate.statusLines
      });
    }
    const usr = (state.users || []).find((u) => u.id === student.userId);
    const prog = (state.programmes || []).find((p) => p.id === student.programmeId);
    const dept = (state.departments || []).find((d) => d.id === student.departmentId);
    const app = (state.applications || []).find((a) => a.userId === student.userId);
    const settings = state.settings || {};
    const nowMs = Date.now();
    const currentSession = settings.currentSession || "2025/2026";
    if (!Array.isArray(state.invoices)) state.invoices = [];
    let inv = gate.existingDocumentInvoice;
    if (!inv) {
      inv = {
        id: `inv-doc-${nowMs}`,
        invoiceNumber: `INV/${currentSession.slice(0, 4)}/${randomInt(1e4, 99999)}`,
        studentId: student.id,
        session: currentSession,
        documentType: docType,
        title: catalogResolution.feeName || (docType === "TRANSCRIPT" ? "Official Academic Transcript Processing Fee" : "Final Graduation Certificate Issuance Fee"),
        amount: catalogResolution.amount,
        amountPaid: 0,
        status: "UNPAID",
        feeCatalogItemId: catalogResolution.feeCatalogItemId,
        feeCodeSnapshot: catalogResolution.feeCode,
        feeNameSnapshot: catalogResolution.feeName,
        dueDate: new Date(Date.now() + 30 * 86400 * 1e3).toISOString().slice(0, 10),
        createdAt: utcNowIso()
      };
      state.invoices.push(inv);
    }
    if (!Array.isArray(state.issuedDocuments)) state.issuedDocuments = [];
    const issuedList = state.issuedDocuments;
    const prefix = docType === "TRANSCRIPT" ? "TRN" : "CERT";
    const docNumber = `${prefix}/EDOCASTI/${(/* @__PURE__ */ new Date()).getUTCFullYear()}/${String(issuedList.length + 1).padStart(4, "0")}`;
    const cgpaVal = Number(student.cgpa || 0);
    const acceptancePaid = hasStudentPaidAcceptanceFee(state, student);
    const isInvPaid = inv.status === "PAID";
    const snapshotFeeAmount = Number(inv.amount);
    const snapshotCatalogItemId = inv.feeCatalogItemId || catalogResolution.feeCatalogItemId;
    const snapshotFeeCode = inv.feeCodeSnapshot || catalogResolution.feeCode;
    const snapshotFeeName = inv.feeNameSnapshot || catalogResolution.feeName;
    const doc = {
      id: `doc-${nowMs}`,
      studentId: student.id,
      matricNumber: student.matricNumber,
      studentName: usr ? usr.fullName || "Student" : "Student",
      programmeName: prog ? prog.name || "National Diploma Programme" : "National Diploma Programme",
      departmentName: dept ? dept.name || "" : "",
      qualification: prog?.qualification || "ND",
      level: student.level,
      photoUrl: student.photoUrl || usr?.photoUrl || app?.photoUrl || "",
      type: docType,
      documentNumber: docNumber,
      title: docType === "TRANSCRIPT" ? "Official Academic Transcript" : "Final Diploma / Graduation Certificate",
      session: docType === "FINAL_CERTIFICATE" ? student.graduationSession || currentSession : currentSession,
      graduationDate: student.graduationDate || void 0,
      cgpa: cgpaVal,
      classification: classification || student.graduationClass || computeHonoursClassFromCgpa(cgpaVal),
      remarks: remarks || "Completed all academic & practical requirements in good standing.",
      feeAmount: snapshotFeeAmount,
      feeCatalogItemId: snapshotCatalogItemId,
      feeCodeSnapshot: snapshotFeeCode,
      feeNameSnapshot: snapshotFeeName,
      invoiceId: inv.id,
      paymentStatus: isInvPaid ? "PAID" : inv.status || "UNPAID",
      isUnlocked: isInvPaid && (docType !== "FINAL_CERTIFICATE" || acceptancePaid),
      generatedBy: `${actor.fullName} (${actor.role})`,
      generatedAt: utcNowIso()
    };
    issuedList.unshift(doc);
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: `${docType}_GENERATED`,
      resource: "ISSUED_DOCUMENT",
      details: {
        documentNumber: docNumber,
        studentId: student.id,
        feeAmount: doc.feeAmount,
        feeCatalogItemId: snapshotCatalogItemId,
        feeCode: snapshotFeeCode
      },
      ipAddress: clientIp(req)
    });
    return res.status(201).json({
      success: true,
      document: doc,
      invoice: inv
    });
  }
);
apiRouter.put(
  "/documents/:docId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "REGISTRAR"),
  (req, res) => {
    const docId = String(req.params.docId || "");
    const state = db.getState();
    const doc = (state.issuedDocuments || []).find((d) => d.id === docId);
    if (!doc) {
      return res.status(404).json({ success: false, message: "Document not found." });
    }
    const body = req.body || {};
    const actor = req.user;
    if ("feeAmount" in body && body.feeAmount !== void 0 && body.feeAmount !== null) {
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: "DOCUMENT_FEE_OVERRIDE_REJECTED",
        resource: "ISSUED_DOCUMENT",
        details: {
          documentId: doc.id,
          documentNumber: doc.documentNumber,
          attemptedFeeAmount: body.feeAmount,
          endpoint: "PUT /api/v1/documents/:docId"
        },
        ipAddress: clientIp(req)
      });
      return res.status(403).json({
        success: false,
        code: "DOCUMENT_FEE_OVERRIDE_FORBIDDEN",
        message: "Document processing fees are controlled exclusively by the Bursary Fee Catalog and cannot be altered through document editing."
      });
    }
    if (body.classification !== void 0 && body.classification !== null) {
      doc.classification = body.classification;
    }
    if (body.remarks !== void 0 && body.remarks !== null) {
      doc.remarks = body.remarks;
    }
    db.saveState();
    return res.json({ success: true, document: doc });
  }
);
apiRouter.delete(
  "/documents/:docId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "REGISTRAR"),
  (req, res) => {
    const docId = String(req.params.docId || "");
    const docs = db.getState().issuedDocuments || [];
    const idx = docs.findIndex((d) => d.id === docId);
    if (idx === -1) {
      return res.status(404).json({ success: false, message: "Document not found." });
    }
    docs.splice(idx, 1);
    db.saveState();
    return res.json({ success: true, message: "Issued document deleted." });
  }
);
var ALLOWED_FEE_LEVELS = /* @__PURE__ */ new Set(["All", "ND I", "ND II", "HND I", "HND II"]);
var ALLOWED_FEE_CATS = /* @__PURE__ */ new Set(["Tuition", "Acceptance", "Registration", "Laboratory", "Hostel", "Other"]);
apiRouter.get("/finance/fee-schedules", (_req, res) => {
  return res.json({ success: true, feeSchedules: db.getState().feeSchedules || [] });
});
apiRouter.post(
  "/finance/fee-schedules",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "BURSAR"),
  (req, res) => {
    const body = req.body || {};
    const state = db.getState();
    const cleanTitle = String(body.title || "").trim();
    const cleanCategory = String(body.category || "").trim();
    const cleanSession = String(body.session || state.settings?.currentSession || "").trim();
    const cleanLevel = String(body.level || "All").trim();
    const amount = body.amount;
    const programmeId = body.programmeId;
    if (!cleanTitle || !cleanCategory || amount === void 0 || amount === null || !cleanSession) {
      return res.status(400).json({
        success: false,
        message: "Fee title, category, amount, and academic session are required."
      });
    }
    if (!ALLOWED_FEE_CATS.has(cleanCategory)) {
      return res.status(400).json({ success: false, message: "Select a valid fee category." });
    }
    const numAmount = Number(amount);
    if (!Number.isFinite(numAmount) || numAmount < 0) {
      return res.status(400).json({
        success: false,
        message: "Fee amount must be a valid non-negative number."
      });
    }
    if (!ALLOWED_FEE_LEVELS.has(cleanLevel)) {
      return res.status(400).json({ success: false, message: "Select a valid fee level." });
    }
    if (cleanCategory === "Tuition" && !programmeId) {
      return res.status(400).json({
        success: false,
        message: "Tuition fee schedules must be linked to a specific academic programme."
      });
    }
    if (programmeId && !(state.programmes || []).some((p) => p.id === String(programmeId))) {
      return res.status(400).json({
        success: false,
        message: "The selected programme does not exist."
      });
    }
    const newFee = {
      id: `fee-${Date.now()}`,
      programmeId: programmeId ? String(programmeId) : null,
      title: cleanTitle,
      category: cleanCategory,
      level: cleanLevel,
      session: cleanSession,
      amount: numAmount
    };
    if (!Array.isArray(state.feeSchedules)) state.feeSchedules = [];
    state.feeSchedules.push(newFee);
    db.saveState();
    return res.status(201).json({ success: true, feeSchedule: newFee });
  }
);
apiRouter.put(
  "/finance/fee-schedules/:feeId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "BURSAR"),
  (req, res) => {
    const feeId = String(req.params.feeId || "");
    const state = db.getState();
    const fee = (state.feeSchedules || []).find((f) => f.id === feeId);
    if (!fee) {
      return res.status(404).json({ success: false, message: "Fee schedule item not found." });
    }
    const body = req.body || {};
    const updated = { ...fee };
    if ("title" in body && body.title !== void 0 && body.title !== null) {
      updated.title = String(body.title).trim();
    }
    if ("category" in body && body.category !== void 0 && body.category !== null) {
      const cat = String(body.category).trim();
      if (!ALLOWED_FEE_CATS.has(cat)) {
        return res.status(400).json({ success: false, message: "Select a valid fee category." });
      }
      updated.category = cat;
    }
    if ("level" in body && body.level !== void 0 && body.level !== null) {
      updated.level = String(body.level).trim();
    }
    if ("session" in body && body.session !== void 0 && body.session !== null) {
      updated.session = String(body.session).trim();
    }
    if ("programmeId" in body) {
      updated.programmeId = body.programmeId ? String(body.programmeId) : null;
    }
    if ("amount" in body && body.amount !== void 0 && body.amount !== null) {
      updated.amount = body.amount;
    }
    if (!updated.title) {
      return res.status(400).json({ success: false, message: "Fee title cannot be empty." });
    }
    if (!updated.category) {
      return res.status(400).json({ success: false, message: "Fee category cannot be empty." });
    }
    if (!updated.session) {
      return res.status(400).json({ success: false, message: "Academic session cannot be empty." });
    }
    if (!ALLOWED_FEE_LEVELS.has(String(updated.level || "All"))) {
      return res.status(400).json({ success: false, message: "Select a valid fee level." });
    }
    const amt = Number(updated.amount);
    if (!Number.isFinite(amt) || amt < 0) {
      return res.status(400).json({
        success: false,
        message: "Fee amount must be a valid non-negative number."
      });
    }
    updated.amount = amt;
    if (updated.category === "Tuition" && !updated.programmeId) {
      return res.status(400).json({
        success: false,
        message: "Tuition fee schedules must be linked to a specific academic programme."
      });
    }
    if (updated.programmeId && !(state.programmes || []).some((p) => p.id === updated.programmeId)) {
      return res.status(400).json({
        success: false,
        message: "The selected programme does not exist."
      });
    }
    Object.assign(fee, updated);
    db.saveState();
    return res.json({ success: true, feeSchedule: fee });
  }
);
apiRouter.delete(
  "/finance/fee-schedules/:feeId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "BURSAR"),
  (req, res) => {
    const feeId = String(req.params.feeId || "");
    const schedules = db.getState().feeSchedules || [];
    const idx = schedules.findIndex((f) => f.id === feeId);
    if (idx === -1) {
      return res.status(404).json({ success: false, message: "Fee schedule item not found." });
    }
    schedules.splice(idx, 1);
    db.saveState();
    return res.json({ success: true, message: "Fee item deleted." });
  }
);
apiRouter.get("/finance/invoices", authenticateToken, (req, res) => {
  const user = req.user;
  if (user.role !== "STUDENT" && !["SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "BURSAR"].includes(user.role)) {
    return res.status(403).json({
      success: false,
      message: "You do not have permission to view the fee ledger."
    });
  }
  const state = db.getState();
  let invoices = state.invoices || [];
  if (user.role === "STUDENT") {
    const student = (state.students || []).find((s) => s.userId === user.id);
    const sid = student ? student.id : null;
    invoices = invoices.filter((i) => i.studentId === sid);
  } else if (req.query.studentId) {
    const sid = String(req.query.studentId);
    invoices = invoices.filter((i) => i.studentId === sid);
  }
  return res.json({ success: true, invoices });
});
apiRouter.post("/finance/pay", authenticateToken, (req, res) => {
  const { invoiceId, channel } = req.body || {};
  const state = db.getState();
  const invoice = (state.invoices || []).find((i) => i.id === invoiceId);
  const actor = req.user;
  const payingStudent = (state.students || []).find((s) => s.userId === actor.id);
  if (actor.role !== "STUDENT" || !payingStudent) {
    return res.status(403).json({
      success: false,
      message: "You can only pay invoices assigned to your own student account."
    });
  }
  if (!invoice) {
    return res.status(404).json({ success: false, message: "Invoice not found." });
  }
  if (invoice.studentId !== payingStudent.id) {
    return res.status(403).json({
      success: false,
      message: "You can only pay invoices assigned to your own student account."
    });
  }
  const remaining = Number(invoice.amount || 0) - Number(invoice.amountPaid || 0);
  if (remaining <= 0) {
    return res.status(400).json({ success: false, message: "Invoice is already fully settled." });
  }
  const nowMs = Date.now();
  const ref = `EDOCASTI-TX-${String(nowMs).slice(-6)}${randomInt(100, 999)}`;
  const paidAt = utcNowIso();
  const tx = {
    id: `pay-${nowMs}`,
    reference: ref,
    invoiceId: invoice.id,
    studentId: invoice.studentId,
    amount: remaining,
    channel: channel || "Remita",
    status: "VERIFIED",
    providerReference: `RRR-${randomInt(1e3, 9999)}-${String(nowMs).slice(-4)}`,
    paidAt,
    verifiedBy: "Automated Gateway Reconciler"
  };
  invoice.amountPaid = invoice.amount;
  invoice.status = "PAID";
  if (String(invoice.id).startsWith("inv-acc-") || String(invoice.title || "").toLowerCase().includes("acceptance")) {
    payingStudent.acceptanceFeePaid = true;
    payingStudent.acceptancePaidAt = paidAt;
    payingStudent.acceptancePaymentRef = ref;
    payingStudent.acceptanceFeeAmount = invoice.amount;
  }
  if (!Array.isArray(state.payments)) state.payments = [];
  state.payments.unshift(tx);
  db.saveState();
  db.logAudit({
    userId: actor.id,
    userEmail: actor.email,
    action: "PAYMENT_SETTLED_VERIFIED",
    resource: "FINANCE",
    details: { invoiceId: invoice.id, reference: ref, amount: remaining, channel: tx.channel },
    ipAddress: clientIp(req)
  });
  return res.json({
    success: true,
    message: "Payment verified and receipt generated successfully.",
    transaction: tx,
    invoice
  });
});
apiRouter.post("/finance/pay-acceptance", authenticateToken, (req, res) => {
  const state = db.getState();
  const actor = req.user;
  const student = (state.students || []).find((s) => s.userId === actor.id);
  if (actor.role !== "STUDENT" || !student) {
    return res.status(403).json({
      success: false,
      message: "Only active students can settle their admission acceptance fee."
    });
  }
  const body = req.body || {};
  const channel = typeof body.channel === "string" ? body.channel.trim() : void 0;
  const result = settleStudentAcceptanceFeeMock(state, student, channel);
  db.saveState();
  db.logAudit({
    userId: actor.id,
    userEmail: actor.email,
    action: result.alreadyPaid ? "ACCEPTANCE_FEE_PAYMENT_CHECKED" : "ACCEPTANCE_FEE_PAID_MOCK",
    resource: "FINANCE",
    details: {
      studentId: student.id,
      invoiceId: result.invoice.id,
      reference: result.transaction.reference,
      amount: result.transaction.amount,
      channel: result.transaction.channel
    },
    ipAddress: clientIp(req)
  });
  return res.json({
    success: true,
    message: result.alreadyPaid ? "Admission Acceptance Fee has already been settled." : "Mock Acceptance Fee payment verified! Your Student ID Card and Final Certificate access are now unlocked.",
    alreadyPaid: result.alreadyPaid,
    student: {
      ...result.student,
      acceptanceFeePaid: true,
      acceptanceFeeAmount: result.invoice.amount
    },
    invoice: result.invoice,
    transaction: result.transaction
  });
});
apiRouter.get("/finance/my-fee-summary", authenticateToken, (req, res) => {
  const user = req.user;
  const state = db.getState();
  const student = (state.students || []).find((s) => s.userId === user.id);
  if (!student) {
    return res.status(404).json({ success: false, message: "Student profile not found." });
  }
  const rec = reconcileStudentInvoicesAndPayments(state, student);
  if (rec.changed) db.saveState();
  const summary = buildStudentFeeSummary(state, student);
  return res.json({ success: true, summary });
});
apiRouter.get(
  "/finance/students/:studentId/fee-summary",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "REGISTRAR", "BURSAR"),
  (req, res) => {
    const studentId = String(req.params.studentId || "");
    const state = db.getState();
    const student = (state.students || []).find((s) => s.id === studentId);
    if (!student) {
      return res.status(404).json({ success: false, message: "Student not found." });
    }
    const rec = reconcileStudentInvoicesAndPayments(state, student);
    if (rec.changed) db.saveState();
    const summary = buildStudentFeeSummary(state, student);
    return res.json({ success: true, summary });
  }
);
apiRouter.post("/finance/pay-item", authenticateToken, (req, res) => {
  const state = db.getState();
  const actor = req.user;
  const student = (state.students || []).find((s) => s.userId === actor.id);
  if (actor.role !== "STUDENT" || !student) {
    return res.status(403).json({
      success: false,
      message: "Only active students can pay items on their own fee ledger."
    });
  }
  const body = req.body || {};
  const feeItemId = typeof body.feeItemId === "string" ? body.feeItemId.trim() : "";
  const channel = typeof body.channel === "string" && body.channel.trim() ? body.channel.trim() : "Remita";
  if (!feeItemId) {
    return res.status(400).json({ success: false, message: "A valid feeItemId is required." });
  }
  try {
    const outcome = payIndividualFeeItem(
      state,
      student,
      feeItemId,
      channel,
      `${actor.fullName} (Self-Service)`
    );
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "FEE_ITEM_PAID_VERIFIED",
      resource: "FINANCE",
      details: {
        studentId: student.id,
        feeItemId,
        feeTitle: outcome.paidItem.title,
        amount: outcome.payment.amount,
        reference: outcome.payment.reference,
        channel,
        remainingCompulsory: outcome.summary.totalOutstandingCompulsory
      },
      ipAddress: clientIp(req)
    });
    return res.json({
      success: true,
      message: `${outcome.paidItem.title} (\u20A6${Number(outcome.payment.amount).toLocaleString("en-NG")}) settled successfully.`,
      payment: outcome.payment,
      summary: outcome.summary
    });
  } catch (err) {
    return res.status(err?.statusCode || 400).json({
      success: false,
      message: err?.message || "Unable to process individual fee payment."
    });
  }
});
apiRouter.post("/finance/pay-consolidated", authenticateToken, (req, res) => {
  const state = db.getState();
  const actor = req.user;
  const student = (state.students || []).find((s) => s.userId === actor.id);
  if (actor.role !== "STUDENT" || !student) {
    return res.status(403).json({
      success: false,
      message: "Only active students can pay their consolidated fee balance."
    });
  }
  const body = req.body || {};
  const includeOptional = body.includeOptional !== false;
  const channel = typeof body.channel === "string" && body.channel.trim() ? body.channel.trim() : "Remita";
  try {
    const outcome = payConsolidatedOutstanding(
      state,
      student,
      includeOptional,
      channel,
      `${actor.fullName} (Consolidated Checkout)`
    );
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "CONSOLIDATED_FEES_PAID_VERIFIED",
      resource: "FINANCE",
      details: {
        studentId: student.id,
        includeOptional,
        paidItemCount: outcome.paidItemCount,
        totalPaidNow: outcome.totalPaidNow,
        references: outcome.payments.map((p) => p.reference),
        channel,
        idCardEligible: outcome.summary.idCardEligible
      },
      ipAddress: clientIp(req)
    });
    return res.json({
      success: true,
      message: `Consolidated payment of \u20A6${Number(outcome.totalPaidNow).toLocaleString("en-NG")} settled across ${outcome.paidItemCount} outstanding item(s).`,
      totalPaidNow: outcome.totalPaidNow,
      paidItemCount: outcome.paidItemCount,
      payments: outcome.payments,
      summary: outcome.summary
    });
  } catch (err) {
    return res.status(err?.statusCode || 400).json({
      success: false,
      message: err?.message || "Unable to process consolidated fee payment."
    });
  }
});
apiRouter.get(
  "/finance/waivers",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "BURSAR"),
  (req, res) => {
    const state = db.getState();
    const waivers = syncFeeWaiverCollection(state);
    const studentId = req.query.studentId;
    const filtered = studentId ? waivers.filter((w) => w.studentId === studentId) : waivers;
    return res.json({ success: true, waivers: filtered });
  }
);
apiRouter.post(
  "/finance/waivers",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "BURSAR"),
  (req, res) => {
    const body = req.body || {};
    const studentId = String(body.studentId || "").trim();
    const feeItemId = String(body.feeItemId || "").trim();
    const reason = String(body.reason || "").trim();
    const amount = Number(body.amount);
    if (!studentId || !feeItemId || !Number.isFinite(amount) || amount <= 0 || reason.length < 3) {
      return res.status(400).json({
        success: false,
        message: "Student, fee item, positive waiver amount, and reason are required."
      });
    }
    const state = db.getState();
    const student = (state.students || []).find((s) => s.id === studentId);
    if (!student) {
      return res.status(404).json({ success: false, message: "Student not found." });
    }
    const summary = buildStudentFeeSummary(state, student);
    const targetItem = summary.items.find((i) => i.id === feeItemId);
    if (!targetItem) {
      return res.status(404).json({ success: false, message: "Fee item not found on this student ledger." });
    }
    if (targetItem.balanceRemaining <= 0) {
      return res.status(409).json({ success: false, message: "Fee item already has zero remaining balance." });
    }
    const actor = req.user;
    const waivers = syncFeeWaiverCollection(state);
    const waiverAmount = Math.min(amount, targetItem.balanceRemaining);
    const waiver = {
      id: `waiv-${Date.now()}-${randomInt(100, 999)}`,
      studentId,
      feeItemId,
      feeTitle: targetItem.title,
      amount: waiverAmount,
      reason,
      grantedBy: `${actor.fullName} (${actor.role})`,
      grantedAt: utcNowIso(),
      isActive: true
    };
    waivers.unshift(waiver);
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "FEE_WAIVER_GRANTED",
      resource: "FINANCE",
      details: { waiverId: waiver.id, studentId, feeItemId, amount: waiverAmount, reason },
      ipAddress: clientIp(req)
    });
    return res.status(201).json({
      success: true,
      waiver,
      summary: buildStudentFeeSummary(state, student)
    });
  }
);
apiRouter.delete(
  "/finance/waivers/:waiverId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "BURSAR"),
  (req, res) => {
    const waiverId = String(req.params.waiverId || "");
    const state = db.getState();
    const waivers = syncFeeWaiverCollection(state);
    const waiver = waivers.find((w) => w.id === waiverId);
    if (!waiver) {
      return res.status(404).json({ success: false, message: "Waiver record not found." });
    }
    const actor = req.user;
    waiver.isActive = false;
    waiver.revokedBy = `${actor.fullName} (${actor.role})`;
    waiver.revokedAt = utcNowIso();
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "FEE_WAIVER_REVOKED",
      resource: "FINANCE",
      details: { waiverId, studentId: waiver.studentId, feeItemId: waiver.feeItemId },
      ipAddress: clientIp(req)
    });
    return res.json({ success: true, message: "Fee waiver revoked." });
  }
);
apiRouter.get(
  "/finance/payments",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "BURSAR"),
  (_req, res) => {
    return res.json({ success: true, payments: db.getState().payments || [] });
  }
);
apiRouter.post(
  "/finance/invoices",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "BURSAR"),
  (req, res) => {
    const body = req.body || {};
    const { studentId, title, amount } = body;
    if (!studentId || !title || amount === void 0 || amount === null) {
      return res.status(400).json({
        success: false,
        message: "Student, title, and amount are required."
      });
    }
    const state = db.getState();
    const currentSession = state.settings?.currentSession || "2025/2026";
    const status = body.status || "UNPAID";
    const numAmt = Number(amount);
    const inv = {
      id: `inv-${Date.now()}`,
      invoiceNumber: `INV/${currentSession.slice(0, 4)}/${randomInt(1e4, 99999)}`,
      studentId,
      session: body.session || currentSession,
      title: String(title).trim(),
      amount: numAmt,
      amountPaid: status === "PAID" ? numAmt : 0,
      status,
      dueDate: body.dueDate || new Date(Date.now() + 30 * 86400 * 1e3).toISOString().slice(0, 10),
      createdAt: utcNowIso()
    };
    if (!Array.isArray(state.invoices)) state.invoices = [];
    state.invoices.unshift(inv);
    db.saveState();
    return res.status(201).json({ success: true, invoice: inv });
  }
);
apiRouter.put(
  "/finance/invoices/:invId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "BURSAR"),
  (req, res) => {
    const invId = String(req.params.invId || "");
    const inv = (db.getState().invoices || []).find((i) => i.id === invId);
    if (!inv) {
      return res.status(404).json({ success: false, message: "Invoice not found." });
    }
    const body = req.body || {};
    if (body.title !== void 0 && body.title !== null) inv.title = String(body.title).trim();
    if (body.amount !== void 0 && body.amount !== null) inv.amount = Number(body.amount);
    if (body.amountPaid !== void 0 && body.amountPaid !== null) inv.amountPaid = Number(body.amountPaid);
    if (body.status !== void 0 && body.status !== null) inv.status = body.status;
    if (body.dueDate !== void 0 && body.dueDate !== null) inv.dueDate = body.dueDate;
    if (body.session !== void 0 && body.session !== null) inv.session = body.session;
    db.saveState();
    return res.json({ success: true, invoice: inv });
  }
);
apiRouter.delete(
  "/finance/invoices/:invId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "BURSAR"),
  (req, res) => {
    const invId = String(req.params.invId || "");
    const invoices = db.getState().invoices || [];
    const idx = invoices.findIndex((item) => item.id === invId);
    if (idx === -1) {
      return res.status(404).json({ success: false, message: "Invoice not found." });
    }
    invoices.splice(idx, 1);
    db.saveState();
    return res.json({ success: true, message: "Invoice deleted." });
  }
);
apiRouter.delete(
  "/finance/payments/:payId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "BURSAR"),
  (req, res) => {
    const payId = String(req.params.payId || "");
    const payments = db.getState().payments || [];
    const idx = payments.findIndex((p) => p.id === payId);
    if (idx === -1) {
      return res.status(404).json({ success: false, message: "Payment not found." });
    }
    payments.splice(idx, 1);
    db.saveState();
    return res.json({ success: true, message: "Payment record deleted." });
  }
);
apiRouter.get("/attendance", authenticateToken, (req, res) => {
  const user = req.user;
  if (!["SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "LECTURER"].includes(user.role)) {
    return res.status(403).json({
      success: false,
      message: "You do not have permission to view attendance records."
    });
  }
  const state = db.getState();
  let records = state.attendance || [];
  if (user.role === "LECTURER") {
    const assigned = new Set(
      (state.courses || []).filter((c) => c.lecturerId === user.id).map((c) => c.id)
    );
    records = records.filter((r) => assigned.has(r.courseId));
  }
  const cid = req.query.courseId;
  if (cid) records = records.filter((r) => r.courseId === cid);
  return res.json({ success: true, attendance: records });
});
apiRouter.post(
  "/attendance",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "LECTURER"),
  (req, res) => {
    const body = req.body || {};
    const { courseId, topic } = body;
    if (!courseId || !topic) {
      return res.status(400).json({ success: false, message: "Course and topic are required." });
    }
    const state = db.getState();
    const course = (state.courses || []).find((c) => c.id === courseId);
    if (!course) {
      return res.status(404).json({ success: false, message: "Course not found." });
    }
    const actor = req.user;
    if (actor.role === "LECTURER" && course.lecturerId !== actor.id) {
      return res.status(403).json({
        success: false,
        message: "You can only record attendance for courses assigned to you."
      });
    }
    const records = body.records || [];
    const newSession = {
      id: `att-${Date.now()}`,
      courseId,
      lecturerId: actor.id,
      date: (/* @__PURE__ */ new Date()).toISOString().slice(0, 10),
      type: body.type || "Lecture",
      topic,
      records
    };
    if (!Array.isArray(state.attendance)) state.attendance = [];
    state.attendance.unshift(newSession);
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "ATTENDANCE_SESSION_RECORDED",
      resource: "ATTENDANCE",
      details: { courseId, topic, attendeesCount: records.length },
      ipAddress: clientIp(req)
    });
    return res.status(201).json({ success: true, session: newSession });
  }
);
apiRouter.put(
  "/attendance/:attId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "LECTURER", "HOD"),
  (req, res) => {
    const attId = String(req.params.attId || "");
    const session = (db.getState().attendance || []).find((a) => a.id === attId);
    if (!session) {
      return res.status(404).json({ success: false, message: "Attendance session not found." });
    }
    if (req.user.role === "LECTURER" && session.lecturerId !== req.user.id) {
      return res.status(403).json({
        success: false,
        message: "You can only update attendance sessions you recorded."
      });
    }
    const body = req.body || {};
    if (body.topic !== void 0 && body.topic !== null) session.topic = String(body.topic).trim();
    if (body.type !== void 0 && body.type !== null) session.type = body.type;
    if (body.date !== void 0 && body.date !== null) session.date = body.date;
    db.saveState();
    return res.json({ success: true, session });
  }
);
apiRouter.delete(
  "/attendance/:attId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN"),
  (req, res) => {
    const attId = String(req.params.attId || "");
    const attendance = db.getState().attendance || [];
    const idx = attendance.findIndex((a) => a.id === attId);
    if (idx === -1) {
      return res.status(404).json({ success: false, message: "Attendance session not found." });
    }
    attendance.splice(idx, 1);
    db.saveState();
    return res.json({ success: true, message: "Attendance session deleted." });
  }
);
apiRouter.get("/support", authenticateToken, (req, res) => {
  const user = req.user;
  const role = user.role;
  let tickets = db.getState().supportTickets || [];
  if (role === "STUDENT" || role === "APPLICANT") {
    tickets = tickets.filter((t) => t.userId === user.id);
  } else if (role === "BURSAR") {
    tickets = tickets.filter((t) => t.category === "Bursary & Payments");
  } else if (role === "ADMISSIONS_OFFICER") {
    tickets = tickets.filter((t) => t.category === "Admissions");
  } else if (role === "REGISTRAR") {
    tickets = tickets.filter(
      (t) => t.category === "Course Registration" || t.category === "Results"
    );
  } else if (!["SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR"].includes(role)) {
    return res.status(403).json({
      success: false,
      message: "You do not have permission to view support queues."
    });
  }
  return res.json({ success: true, tickets });
});
apiRouter.post("/support", authenticateToken, (req, res) => {
  const user = req.user;
  const body = req.body || {};
  const { subject, message } = body;
  if (!subject || !message) {
    return res.status(400).json({
      success: false,
      message: "Subject and message are required."
    });
  }
  const state = db.getState();
  if (!Array.isArray(state.supportTickets)) state.supportTickets = [];
  const tickets = state.supportTickets;
  const ticketNumber = `TKT-${(/* @__PURE__ */ new Date()).getUTCFullYear()}-${String(tickets.length + 42).padStart(4, "0")}`;
  const category = body.category || "Admissions";
  const ticket = {
    id: `tkt-${Date.now()}`,
    ticketNumber,
    userId: user.id,
    userName: user.fullName,
    userEmail: user.email,
    subject: String(subject).trim(),
    category,
    priority: body.priority || "MEDIUM",
    status: "OPEN",
    messages: [
      {
        sender: user.fullName,
        role: user.role,
        message: String(message).trim(),
        timestamp: utcNowIso()
      }
    ],
    createdAt: utcNowIso()
  };
  tickets.unshift(ticket);
  db.saveState();
  db.logAudit({
    userId: user.id,
    userEmail: user.email,
    action: "SUPPORT_TICKET_CREATED",
    resource: "SUPPORT",
    details: { ticketNumber, category, subject },
    ipAddress: clientIp(req)
  });
  return res.status(201).json({ success: true, ticket });
});
apiRouter.post("/support/:ticketId/reply", authenticateToken, (req, res) => {
  const ticketId = String(req.params.ticketId || "");
  const message = String((req.body || {}).message || "");
  const user = req.user;
  const ticket = (db.getState().supportTickets || []).find((t) => t.id === ticketId);
  if (!ticket) {
    return res.status(404).json({ success: false, message: "Ticket not found." });
  }
  const supportRoles = /* @__PURE__ */ new Set([
    "SUPER_ADMIN",
    "INSTITUTION_ADMIN",
    "RECTOR",
    "REGISTRAR",
    "ADMISSIONS_OFFICER",
    "BURSAR"
  ]);
  if (ticket.userId !== user.id && !supportRoles.has(user.role)) {
    return res.status(403).json({
      success: false,
      message: "You can only reply to your own ticket or an authorized support queue."
    });
  }
  if (ticket.userId !== user.id && user.role === "BURSAR" && ticket.category !== "Bursary & Payments") {
    return res.status(403).json({
      success: false,
      message: "This ticket is outside the Bursar support queue."
    });
  }
  if (ticket.userId !== user.id && user.role === "ADMISSIONS_OFFICER" && ticket.category !== "Admissions") {
    return res.status(403).json({
      success: false,
      message: "This ticket is outside the Admissions support queue."
    });
  }
  if (ticket.userId !== user.id && user.role === "REGISTRAR" && ticket.category !== "Course Registration" && ticket.category !== "Results") {
    return res.status(403).json({
      success: false,
      message: "This ticket is outside the Registry support queue."
    });
  }
  if (!Array.isArray(ticket.messages)) ticket.messages = [];
  ticket.messages.push({
    sender: user.fullName,
    role: user.role,
    message: message.trim(),
    timestamp: utcNowIso()
  });
  if (user.role !== "STUDENT" && user.role !== "APPLICANT" && ticket.status === "OPEN") {
    ticket.status = "IN_PROGRESS";
  }
  db.saveState();
  return res.json({ success: true, ticket });
});
apiRouter.patch(
  "/support/:ticketId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "REGISTRAR", "ADMISSIONS_OFFICER", "BURSAR"),
  (req, res) => {
    const ticketId = String(req.params.ticketId || "");
    const ticket = (db.getState().supportTickets || []).find((t) => t.id === ticketId);
    if (!ticket) {
      return res.status(404).json({ success: false, message: "Ticket not found." });
    }
    const role = req.user.role;
    if (role === "BURSAR" && ticket.category !== "Bursary & Payments") {
      return res.status(403).json({
        success: false,
        message: "This ticket is outside the Bursar support queue."
      });
    }
    if (role === "ADMISSIONS_OFFICER" && ticket.category !== "Admissions") {
      return res.status(403).json({
        success: false,
        message: "This ticket is outside the Admissions support queue."
      });
    }
    if (role === "REGISTRAR" && ticket.category !== "Course Registration" && ticket.category !== "Results") {
      return res.status(403).json({
        success: false,
        message: "This ticket is outside the Registry support queue."
      });
    }
    const body = req.body || {};
    if (body.status !== void 0 && body.status !== null) ticket.status = body.status;
    if (body.priority !== void 0 && body.priority !== null) ticket.priority = body.priority;
    if (body.subject !== void 0 && body.subject !== null) ticket.subject = String(body.subject).trim();
    if (body.category !== void 0 && body.category !== null) ticket.category = body.category;
    db.saveState();
    return res.json({ success: true, ticket });
  }
);
apiRouter.delete(
  "/support/:ticketId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN"),
  (req, res) => {
    const ticketId = String(req.params.ticketId || "");
    const tickets = db.getState().supportTickets || [];
    const idx = tickets.findIndex((t) => t.id === ticketId);
    if (idx === -1) {
      return res.status(404).json({ success: false, message: "Ticket not found." });
    }
    tickets.splice(idx, 1);
    db.saveState();
    return res.json({ success: true, message: "Support ticket deleted." });
  }
);
apiRouter.get(
  "/audit",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN"),
  (req, res) => {
    const action = req.query.action;
    const search = req.query.search;
    const rawLimit = Number.parseInt(String(req.query.limit || "50"), 10);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 50;
    let logs = db.getState().auditLogs || [];
    if (action) logs = logs.filter((l) => l.action === action);
    if (search) {
      const q = String(search).toLowerCase();
      logs = logs.filter(
        (l) => String(l.action || "").toLowerCase().includes(q) || String(l.userEmail || "").toLowerCase().includes(q) || String(l.resource || "").toLowerCase().includes(q)
      );
    }
    return res.json({ success: true, logs: logs.slice(0, limit) });
  }
);
apiRouter.get(
  "/dashboard/stats",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR"),
  (_req, res) => {
    const state = db.getState();
    const staffCount = (state.users || []).filter(
      (u) => ["LECTURER", "HOD", "REGISTRAR", "BURSAR"].includes(u.role)
    ).length;
    const totalRevenue = (state.payments || []).filter((p) => p.status === "VERIFIED").reduce((sum, p) => sum + Number(p.amount || 0), 0);
    const pendingApps = (state.applications || []).filter(
      (a) => ["SUBMITTED", "UNDER_REVIEW"].includes(a.status)
    ).length;
    const pendingRegs = (state.registrations || []).filter(
      (r) => r.status === "SUBMITTED"
    ).length;
    return res.json({
      success: true,
      stats: {
        studentsCount: (state.students || []).length,
        applicantsCount: (state.applications || []).length,
        staffCount,
        coursesCount: (state.courses || []).length,
        totalRevenue,
        pendingApplications: pendingApps,
        pendingRegistrations: pendingRegs,
        departmentsCount: (state.departments || []).length,
        programmesCount: (state.programmes || []).length
      }
    });
  }
);
apiRouter.get("/cms/news", (req, res) => {
  const category = req.query.category;
  const status = req.query.status;
  const sliderOnly = req.query.sliderOnly;
  const search = req.query.search;
  let articles = [...db.getState().newsArticles || []];
  if (category && category !== "ALL") {
    articles = articles.filter((a) => a.category === category);
  }
  if (status && status !== "ALL") {
    articles = articles.filter((a) => a.status === status);
  }
  if (sliderOnly === "true") {
    articles = articles.filter((a) => Boolean(a.isFeaturedInSlider) && a.status === "PUBLISHED");
  }
  if (search) {
    const q = String(search).toLowerCase();
    articles = articles.filter(
      (a) => String(a.title || "").toLowerCase().includes(q) || String(a.summary || "").toLowerCase().includes(q) || String(a.content || "").toLowerCase().includes(q) || String(a.author || "").toLowerCase().includes(q)
    );
  }
  articles.sort(
    (a, b) => String(b.publishedAt || "").localeCompare(String(a.publishedAt || ""))
  );
  return res.json({ success: true, articles });
});
apiRouter.get("/cms/news/:newsId", (req, res) => {
  const newsId = String(req.params.newsId || "");
  const article = (db.getState().newsArticles || []).find(
    (a) => a.id === newsId || a.slug === newsId
  );
  if (!article) {
    return res.status(404).json({ success: false, message: "Article not found." });
  }
  article.views = Number(article.views || 0) + 1;
  db.saveState();
  return res.json({ success: true, article });
});
apiRouter.post(
  "/cms/news",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN"),
  (req, res) => {
    const body = req.body || {};
    const { title, summary, content } = body;
    if (!title || !summary || !content) {
      return res.status(400).json({
        success: false,
        message: "Title, summary, and content are required."
      });
    }
    const slug = String(title).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)+/g, "").slice(0, 80);
    const actor = req.user;
    const newArticle = {
      id: `news-${Date.now()}`,
      title: String(title).trim(),
      slug: `${slug}-${randomInt(0, 999)}`,
      summary: String(summary).trim(),
      content: String(content).trim(),
      category: body.category || "Academics",
      imageUrl: body.imageUrl || "",
      isFeaturedInSlider: Boolean(body.isFeaturedInSlider),
      status: body.status || "PUBLISHED",
      author: body.author ? String(body.author).trim() : actor.fullName,
      publishedAt: utcNowIso(),
      views: 0
    };
    const state = db.getState();
    if (!Array.isArray(state.newsArticles)) state.newsArticles = [];
    state.newsArticles.unshift(newArticle);
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "NEWS_ARTICLE_CREATED",
      resource: "CMS_NEWS",
      details: { articleId: newArticle.id, title: newArticle.title, status: newArticle.status },
      ipAddress: clientIp(req)
    });
    return res.status(201).json({ success: true, article: newArticle });
  }
);
apiRouter.put(
  "/cms/news/:newsId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN"),
  (req, res) => {
    const newsId = String(req.params.newsId || "");
    const article = (db.getState().newsArticles || []).find((a) => a.id === newsId);
    if (!article) {
      return res.status(404).json({ success: false, message: "Article not found." });
    }
    const body = req.body || {};
    if (body.title) article.title = String(body.title).trim();
    if (body.summary) article.summary = String(body.summary).trim();
    if (body.content) article.content = String(body.content).trim();
    if (body.category) article.category = body.category;
    if ("imageUrl" in body && body.imageUrl !== void 0 && body.imageUrl !== null) {
      article.imageUrl = body.imageUrl;
    }
    if ("isFeaturedInSlider" in body && body.isFeaturedInSlider !== void 0 && body.isFeaturedInSlider !== null) {
      article.isFeaturedInSlider = Boolean(body.isFeaturedInSlider);
    }
    if (body.status) article.status = body.status;
    if (body.author) article.author = String(body.author).trim();
    db.saveState();
    const actor = req.user;
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "NEWS_ARTICLE_UPDATED",
      resource: "CMS_NEWS",
      details: { articleId: article.id, title: article.title },
      ipAddress: clientIp(req)
    });
    return res.json({ success: true, article });
  }
);
apiRouter.delete(
  "/cms/news/:newsId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN"),
  (req, res) => {
    const newsId = String(req.params.newsId || "");
    const articles = db.getState().newsArticles || [];
    const idx = articles.findIndex((a) => a.id === newsId);
    if (idx === -1) {
      return res.status(404).json({ success: false, message: "Article not found." });
    }
    const [removed] = articles.splice(idx, 1);
    db.saveState();
    const actor = req.user;
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "NEWS_ARTICLE_DELETED",
      resource: "CMS_NEWS",
      details: { articleId: newsId, title: removed?.title },
      ipAddress: clientIp(req)
    });
    return res.json({ success: true, message: "Article deleted successfully." });
  }
);
apiRouter.patch(
  "/cms/news/:newsId/toggle-slider",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN"),
  (req, res) => {
    const newsId = String(req.params.newsId || "");
    const article = (db.getState().newsArticles || []).find((a) => a.id === newsId);
    if (!article) {
      return res.status(404).json({ success: false, message: "Article not found." });
    }
    article.isFeaturedInSlider = !Boolean(article.isFeaturedInSlider);
    db.saveState();
    return res.json({ success: true, isFeaturedInSlider: article.isFeaturedInSlider });
  }
);
apiRouter.get("/cms/slides", (req, res) => {
  let slides = [...db.getState().sliderSlides || []];
  if (req.query.activeOnly === "true") {
    slides = slides.filter((s) => Boolean(s.isActive));
  }
  slides.sort((a, b) => Number(a.order || 0) - Number(b.order || 0));
  return res.json({ success: true, slides });
});
apiRouter.post(
  "/cms/slides",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN"),
  (req, res) => {
    const body = req.body || {};
    const { title, subtitle } = body;
    if (!title || !subtitle) {
      return res.status(400).json({
        success: false,
        message: "Title and subtitle are required."
      });
    }
    const state = db.getState();
    if (!Array.isArray(state.sliderSlides)) state.sliderSlides = [];
    const slides = state.sliderSlides;
    const newSlide = {
      id: `slide-${Date.now()}`,
      title: String(title).trim(),
      subtitle: String(subtitle).trim(),
      badge: body.badge || "College Update",
      bgGradient: body.bgGradient || "from-emerald-950 via-emerald-900 to-slate-950",
      accentColor: body.accentColor || "amber-400",
      bgColor: body.bgColor || "",
      bgSecondaryColor: body.bgSecondaryColor || "",
      textColor: body.textColor || "",
      subtitleColor: body.subtitleColor || "",
      accentHex: body.accentHex || "",
      ctaBgColor: body.ctaBgColor || "",
      ctaTextColor: body.ctaTextColor || "",
      secondaryBtnBgColor: body.secondaryBtnBgColor || "",
      secondaryBtnTextColor: body.secondaryBtnTextColor || "",
      footerBarBgColor: body.footerBarBgColor || "",
      imageUrl: body.imageUrl || "",
      ctaText: body.ctaText || "Learn More",
      ctaTab: body.ctaTab || "public",
      ctaSubSection: body.ctaSubSection || "overview",
      iconName: body.iconName || "Sparkles",
      order: body.order !== void 0 && body.order !== null ? Number.parseInt(String(body.order), 10) : slides.length + 1,
      isActive: body.isActive !== void 0 && body.isActive !== null ? Boolean(body.isActive) : true
    };
    slides.push(newSlide);
    db.saveState();
    const actor = req.user;
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "HERO_SLIDE_CREATED",
      resource: "CMS_SLIDER",
      details: { slideId: newSlide.id, title: newSlide.title },
      ipAddress: clientIp(req)
    });
    return res.status(201).json({ success: true, slide: newSlide });
  }
);
apiRouter.put(
  "/cms/slides/:slideId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN"),
  (req, res) => {
    const slideId = String(req.params.slideId || "");
    const slide = (db.getState().sliderSlides || []).find((s) => s.id === slideId);
    if (!slide) {
      return res.status(404).json({ success: false, message: "Slide not found." });
    }
    const body = req.body || {};
    for (const field of ["title", "subtitle", "badge", "ctaText"]) {
      if (body[field] !== void 0 && body[field] !== null) {
        slide[field] = String(body[field]).trim();
      }
    }
    for (const field of [
      "bgGradient",
      "accentColor",
      "bgColor",
      "bgSecondaryColor",
      "textColor",
      "subtitleColor",
      "accentHex",
      "ctaBgColor",
      "ctaTextColor",
      "secondaryBtnBgColor",
      "secondaryBtnTextColor",
      "footerBarBgColor",
      "imageUrl",
      "ctaTab",
      "ctaSubSection",
      "iconName"
    ]) {
      if (field in body && body[field] !== void 0 && body[field] !== null) {
        slide[field] = body[field];
      }
    }
    if (body.order !== void 0 && body.order !== null) {
      slide.order = Number.parseInt(String(body.order), 10);
    }
    if (body.isActive !== void 0 && body.isActive !== null) {
      slide.isActive = Boolean(body.isActive);
    }
    db.saveState();
    const actor = req.user;
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "HERO_SLIDE_UPDATED",
      resource: "CMS_SLIDER",
      details: { slideId: slide.id, title: slide.title },
      ipAddress: clientIp(req)
    });
    return res.json({ success: true, slide });
  }
);
apiRouter.delete(
  "/cms/slides/:slideId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN"),
  (req, res) => {
    const slideId = String(req.params.slideId || "");
    const slides = db.getState().sliderSlides || [];
    const idx = slides.findIndex((s) => s.id === slideId);
    if (idx === -1) {
      return res.status(404).json({ success: false, message: "Slide not found." });
    }
    const [removed] = slides.splice(idx, 1);
    db.saveState();
    const actor = req.user;
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "HERO_SLIDE_DELETED",
      resource: "CMS_SLIDER",
      details: { slideId, title: removed?.title },
      ipAddress: clientIp(req)
    });
    return res.json({ success: true, message: "Slide deleted successfully." });
  }
);
apiRouter.get("/cms/page-content", (_req, res) => {
  return res.json({ success: true, pageContent: db.getState().pageContent || {} });
});
apiRouter.put(
  "/cms/page-content",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN"),
  (req, res) => {
    const body = req.body || {};
    const state = db.getState();
    const updated = { ...state.pageContent || {}, ...body };
    state.pageContent = updated;
    db.saveState();
    const actor = req.user;
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "PAGE_CONTENT_UPDATED",
      resource: "CMS_PAGE_BUILDER",
      details: { updatedFields: Object.keys(body) },
      ipAddress: clientIp(req)
    });
    return res.json({ success: true, pageContent: updated });
  }
);
var api_default = apiRouter;

// server/routes/documentsV2.ts
import crypto6 from "node:crypto";
import { Router as Router2 } from "express";
var documentsV2Router = Router2();
function clientIp2(req) {
  const forwarded = req.headers["x-forwarded-for"];
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded || req.ip || "unknown";
  return String(raw).split(",")[0].trim();
}
documentsV2Router.get(
  "/",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "REGISTRAR"),
  (_req, res) => {
    const state = db.getState();
    const docs = (state.issuedDocuments || []).map((doc) => {
      const inv = (state.invoices || []).find((i) => i.id === doc.invoiceId);
      const publishedResults = (state.results || []).filter((r) => r.studentId === doc.studentId && r.status === "PUBLISHED").map((r) => {
        const crs = (state.courses || []).find((c) => c.id === r.courseId);
        return {
          ...r,
          courseCode: crs ? crs.code : r.courseId,
          courseTitle: crs ? crs.title : "Course",
          creditUnits: crs ? crs.creditUnits ?? 3 : 3
        };
      });
      return {
        ...doc,
        paymentStatus: inv ? inv.status || "UNPAID" : "UNPAID",
        resultsSnapshot: publishedResults
      };
    });
    return res.json({ success: true, documents: docs });
  }
);
documentsV2Router.get(
  "/eligibility/:studentId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "REGISTRAR"),
  async (req, res) => {
    const studentId = String(req.params.studentId || "").trim();
    const rawType = String(req.query.type || "TRANSCRIPT").toUpperCase();
    const docType = rawType === "FINAL_CERTIFICATE" ? "FINAL_CERTIFICATE" : "TRANSCRIPT";
    const state = db.getState();
    const student = (state.students || []).find((s) => s.id === studentId);
    if (!student) {
      return res.status(404).json({ success: false, message: "Student not found." });
    }
    const actor = req.user;
    const gradSync = reassessAndSyncNdGraduation(state, studentId, {
      actor: `${actor.fullName} (${actor.role})`,
      trigger: "REGISTRAR_DOCUMENT_ELIGIBILITY_CHECK"
    });
    const rec = reconcileStudentInvoicesAndPayments(state, student);
    if (gradSync.changed || rec.changed) {
      db.saveState();
    }
    const catalogResolution = await resolveDocumentCatalogFeeSafe(docType);
    const gate = evaluateDocumentPaymentGate(state, student, docType, catalogResolution);
    const existingDoc = (state.issuedDocuments || []).find(
      (d) => d.studentId === studentId && d.type === docType
    );
    return res.json({
      success: true,
      studentId,
      docType,
      alreadyIssued: Boolean(existingDoc),
      existingDocument: existingDoc || null,
      currentStage: gradSync.eligibility.currentStage,
      progressionStatus: gradSync.eligibility.progressionStatus,
      graduationEligible: gradSync.eligibility.eligible,
      certificateAllowed: gradSync.eligibility.currentStage === "GRADUATED",
      graduationClass: gradSync.eligibility.graduationClass,
      graduationDate: gradSync.eligibility.graduationDate,
      graduationSession: gradSync.eligibility.graduationSession,
      graduationApprovedBy: gradSync.eligibility.graduationApprovedBy || student.graduationApprovedBy || null,
      blockedGraduationReason: gradSync.eligibility.currentStage !== "GRADUATED" && gradSync.eligibility.eligible ? "Final certificate can only be issued to graduated students. Student has met all academic graduation requirements \u2014 approve graduation in Registrar: Academic Progression \u2192 Graduation Review first." : gradSync.eligibility.blockedReason,
      nonGraduatingReasons: gradSync.eligibility.nonGraduatingReasons,
      paymentGate: {
        eligible: gate.eligible,
        blockingItems: gate.blockingItems,
        pendingVerificationItems: gate.pendingVerificationItems,
        existingDocumentInvoice: gate.existingDocumentInvoice,
        documentFeeStatus: gate.documentFeeStatus,
        documentFeeAmount: gate.documentFeeAmount,
        documentFeeCode: gate.documentFeeCode,
        documentFeeCatalogItemId: gate.documentFeeCatalogItemId,
        documentFeeName: gate.documentFeeName,
        documentFeeSource: gate.documentFeeSource,
        documentFeeError: gate.documentFeeError,
        documentFeeErrorCode: gate.documentFeeErrorCode,
        statusLines: gate.statusLines,
        totalApplicableAll: gate.summary.totalApplicableAll,
        totalPaidAll: gate.summary.totalPaidAll,
        totalWaivedAll: gate.summary.totalWaivedAll,
        totalOutstandingAll: gate.summary.totalOutstandingAll,
        totalOutstandingCompulsory: gate.summary.totalOutstandingCompulsory,
        idCardEligible: gate.summary.idCardEligible
      }
    });
  }
);
documentsV2Router.get("/my-documents", authenticateToken, (req, res) => {
  const state = db.getState();
  const user = req.user;
  const student = (state.students || []).find((s) => s.userId === user.id);
  if (!student) {
    return res.status(404).json({ success: false, message: "Student profile not found." });
  }
  const rec = reconcileStudentInvoicesAndPayments(state, student);
  if (rec.changed) {
    db.saveState();
  }
  const usr = (state.users || []).find((u) => u.id === student.userId);
  const admissionApp = (state.applications || []).find(
    (a) => a.userId === student.userId && a.status === "ACCEPTED"
  );
  const programme = (state.programmes || []).find((p) => p.id === student.programmeId);
  const department = (state.departments || []).find((d) => d.id === student.departmentId);
  const admissionLetter = [];
  if (admissionApp) {
    const fallbackName = `${admissionApp.firstName || ""} ${admissionApp.lastName || ""}`.trim();
    admissionLetter.push({
      id: `admission-${admissionApp.id}`,
      studentId: student.id,
      type: "ADMISSION_LETTER",
      title: "Official Admission Letter",
      documentNumber: admissionApp.applicationNumber,
      matricNumber: student.matricNumber,
      studentName: (usr ? usr.fullName : null) || fallbackName,
      programmeName: programme ? programme.name : "National Diploma Programme",
      departmentName: department ? department.name || "" : "",
      level: student.level,
      photoUrl: student.photoUrl || (usr ? usr.photoUrl : "") || admissionApp.photoUrl || "",
      session: admissionApp.session,
      generatedAt: admissionApp.decisionAt || admissionApp.submittedAt,
      generatedBy: admissionApp.reviewedBy || "Admissions Office",
      paymentStatus: "NOT_REQUIRED",
      isUnlocked: true,
      remarks: "Admission offer accepted. This letter confirms the student admission."
    });
  }
  const acceptancePaid = hasStudentPaidAcceptanceFee(state, student);
  const acceptanceFeeAmount = student.acceptanceFeeAmount || resolveAcceptanceFeeAmount(state, student);
  const issuedDocs = [];
  for (const doc of state.issuedDocuments || []) {
    if (doc.studentId !== student.id) continue;
    const inv = (state.invoices || []).find((i) => i.id === doc.invoiceId);
    const paymentStatus = inv ? inv.status || "UNPAID" : "UNPAID";
    const requiresAcceptance = doc.type === "FINAL_CERTIFICATE";
    const isUnlocked = paymentStatus === "PAID" && (!requiresAcceptance || acceptancePaid);
    let publishedResults;
    if (isUnlocked) {
      publishedResults = (state.results || []).filter((r) => r.studentId === student.id && r.status === "PUBLISHED").map((r) => {
        const crs = (state.courses || []).find((c) => c.id === r.courseId);
        const totalScore = r.totalScore !== void 0 && r.totalScore !== null ? Number(r.totalScore) : null;
        return {
          id: r.id,
          courseId: r.courseId,
          courseCode: crs ? crs.code : r.courseId,
          courseTitle: crs ? crs.title : "Academic Course",
          creditUnits: crs ? crs.creditUnits ?? 3 : 3,
          session: r.session,
          semester: r.semester,
          totalScore,
          grade: r.grade || null,
          gradePoint: r.gradePoint ?? null,
          remark: totalScore !== null ? totalScore >= 40 ? "Pass" : "Fail" : "Pending",
          status: r.status
        };
      });
    }
    const item = {
      ...doc,
      photoUrl: doc.photoUrl || student.photoUrl || (usr ? usr.photoUrl : "") || "",
      paymentStatus,
      acceptanceFeePaid: acceptancePaid,
      acceptanceFeeAmount,
      isUnlocked,
      hideScoreBreakdown: true
    };
    if (publishedResults !== void 0) {
      item.resultsSnapshot = publishedResults;
    }
    issuedDocs.push(item);
  }
  return res.json({
    success: true,
    documents: [...admissionLetter, ...issuedDocs],
    acceptanceFeePaid: acceptancePaid,
    acceptanceFeeAmount
  });
});
documentsV2Router.post(
  "/generate",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "REGISTRAR"),
  async (req, res) => {
    const body = req.body || {};
    const studentId = body.studentId;
    const docType = body.type;
    const remarks = body.remarks;
    const classification = body.classification;
    const actor = req.user;
    const ip = clientIp2(req);
    if ("feeAmount" in body && body.feeAmount !== void 0 && body.feeAmount !== null) {
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: "DOCUMENT_FEE_OVERRIDE_REJECTED",
        resource: "DOCUMENT",
        details: {
          studentId: studentId || null,
          type: docType || null,
          attemptedFeeAmount: body.feeAmount,
          endpoint: "POST /api/v1/documents-v2/generate"
        },
        ipAddress: ip
      });
      return res.status(403).json({
        success: false,
        code: "DOCUMENT_FEE_OVERRIDE_FORBIDDEN",
        message: "Document processing fees are controlled exclusively by the Bursary Fee Catalog and cannot be supplied or overridden during document generation."
      });
    }
    if (!studentId || docType !== "TRANSCRIPT" && docType !== "FINAL_CERTIFICATE") {
      return res.status(400).json({
        success: false,
        message: "Valid studentId and document type (TRANSCRIPT or FINAL_CERTIFICATE) are required."
      });
    }
    const state = db.getState();
    const student = (state.students || []).find((s) => s.id === studentId);
    if (!student) {
      return res.status(404).json({ success: false, message: "Student not found." });
    }
    const usr = (state.users || []).find((u) => u.id === student.userId);
    const prog = (state.programmes || []).find((p) => p.id === student.programmeId);
    const dept = (state.departments || []).find((d) => d.id === student.departmentId);
    const app = (state.applications || []).find((a) => a.userId === student.userId);
    const existing = (state.issuedDocuments || []).find(
      (d) => d.studentId === studentId && d.type === docType
    );
    if (existing) {
      const label = docType === "TRANSCRIPT" ? "Transcript" : "Final Certificate";
      return res.status(409).json({
        success: false,
        message: `${label} has already been generated for this student.`
      });
    }
    const gradSync = reassessAndSyncNdGraduation(state, studentId, {
      actor: `${actor.fullName} (${actor.role})`,
      trigger: `DOCUMENT_GENERATION_${docType}`
    });
    const rec = reconcileStudentInvoicesAndPayments(state, student);
    if (gradSync.changed || rec.changed) {
      db.saveState();
    }
    if (docType === "FINAL_CERTIFICATE") {
      const eligibility = gradSync.eligibility;
      if (eligibility.currentStage !== "GRADUATED") {
        db.logAudit({
          userId: actor.id,
          userEmail: actor.email,
          action: "DOCUMENT_GENERATION_BLOCKED_NOT_GRADUATED",
          resource: "DOCUMENT",
          details: {
            studentId,
            type: docType,
            currentStage: eligibility.currentStage,
            blockedReason: eligibility.blockedReason,
            nonGraduatingReasons: eligibility.nonGraduatingReasons
          },
          ipAddress: ip
        });
        return res.status(409).json({
          success: false,
          message: eligibility.eligible ? "Final certificate can only be issued to graduated students. Student has met all academic graduation requirements \u2014 approve graduation in Registrar: Academic Progression \u2192 Graduation Review first." : eligibility.blockedReason ? `Final certificate can only be issued to graduated students. ${eligibility.blockedReason}` : "Final certificate can only be issued to graduated students.",
          currentStage: eligibility.currentStage,
          graduationEligible: eligibility.eligible,
          nonGraduatingReasons: eligibility.nonGraduatingReasons
        });
      }
    }
    const catalogResolution = await resolveDocumentCatalogFeeSafe(docType);
    if (!catalogResolution.ok) {
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: "DOCUMENT_GENERATION_BLOCKED_UNCONFIGURED_FEE",
        resource: "DOCUMENT",
        details: {
          studentId,
          type: docType,
          feeCode: catalogResolution.feeCode,
          errorCode: catalogResolution.errorCode,
          reason: catalogResolution.message
        },
        ipAddress: ip
      });
      return res.status(catalogResolution.statusCode).json({
        success: false,
        code: catalogResolution.errorCode,
        feeCode: catalogResolution.feeCode,
        message: catalogResolution.message
      });
    }
    const gate = evaluateDocumentPaymentGate(state, student, docType, catalogResolution);
    if (!gate.eligible) {
      const unpaidObligations = gate.blockingItems.filter((b) => b.sourceType === "OBLIGATION");
      const unpaidOthers = gate.blockingItems.filter((b) => b.sourceType !== "OBLIGATION");
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: "DOCUMENT_GENERATION_BLOCKED_UNPAID_FEES",
        resource: "DOCUMENT",
        details: {
          studentId,
          type: docType,
          blockingItemCount: gate.blockingItems.length,
          blockingItems: gate.blockingItems.map((b) => ({
            id: b.id,
            title: b.title,
            session: b.session,
            amountDue: b.amountDue,
            amountPaid: b.amountPaid,
            amountWaived: b.amountWaived,
            balance: b.balanceRemaining
          })),
          pendingVerificationCount: gate.pendingVerificationItems.length
        },
        ipAddress: ip
      });
      const docLabel = docType === "FINAL_CERTIFICATE" ? "certificate" : "transcript";
      const detailText = gate.blockingItems.map((b) => `${b.title}: \u20A6${b.balanceRemaining.toLocaleString("en-NG")}`).join("; ");
      const pendingSuffix = gate.pendingVerificationItems.length > 0 ? ` (${gate.pendingVerificationItems.length} pending payment(s) awaiting verification)` : "";
      return res.status(409).json({
        success: false,
        message: `Cannot generate ${docLabel}: ${gate.blockingItems.length} unpaid fee item(s) \u2014 ${detailText}${pendingSuffix}.`,
        blockingItems: gate.blockingItems,
        pendingVerificationItems: gate.pendingVerificationItems,
        statusLines: gate.statusLines,
        unpaidObligations: unpaidObligations.map((o) => ({
          kind: "OBLIGATION",
          id: o.sourceId,
          feeName: o.title,
          session: o.session,
          level: o.level,
          amountDue: o.amountDue,
          amountPaid: o.amountPaid,
          balance: o.balanceRemaining
        })),
        unpaidInvoices: unpaidOthers.map((i) => ({
          kind: i.sourceType,
          id: i.sourceId,
          feeName: i.title,
          session: i.session,
          amountDue: i.amountDue,
          amountPaid: i.amountPaid,
          balance: i.balanceRemaining
        }))
      });
    }
    const settings = state.settings || {};
    const nowMs = Date.now();
    const currentSession = settings.currentSession || "2025/2026";
    if (!Array.isArray(state.invoices)) state.invoices = [];
    let inv = gate.existingDocumentInvoice;
    if (!inv) {
      inv = {
        id: `inv-doc-${nowMs}`,
        invoiceNumber: `INV/${currentSession.slice(0, 4)}/${crypto6.randomInt(1e4, 99999)}`,
        studentId: student.id,
        session: currentSession,
        documentType: docType,
        title: catalogResolution.feeName || (docType === "TRANSCRIPT" ? "Official Academic Transcript Processing Fee" : "Final Graduation Certificate Issuance Fee"),
        amount: catalogResolution.amount,
        amountPaid: 0,
        status: "UNPAID",
        feeCatalogItemId: catalogResolution.feeCatalogItemId,
        feeCodeSnapshot: catalogResolution.feeCode,
        feeNameSnapshot: catalogResolution.feeName,
        dueDate: new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10),
        createdAt: utcNowIso()
      };
      state.invoices.push(inv);
    }
    if (!Array.isArray(state.issuedDocuments)) state.issuedDocuments = [];
    const issuedList = state.issuedDocuments;
    const prefix = docType === "TRANSCRIPT" ? "TRN" : "CERT";
    const year = (/* @__PURE__ */ new Date()).getUTCFullYear();
    const docNumber = `${prefix}/EDOCASTI/${year}/${String(issuedList.length + 1).padStart(4, "0")}`;
    const cgpaVal = Number(student.cgpa || 0);
    const acceptancePaid = hasStudentPaidAcceptanceFee(state, student);
    const isInvPaid = inv.status === "PAID";
    const snapshotFeeAmount = Number(inv.amount);
    const snapshotCatalogItemId = inv.feeCatalogItemId || catalogResolution.feeCatalogItemId;
    const snapshotFeeCode = inv.feeCodeSnapshot || catalogResolution.feeCode;
    const snapshotFeeName = inv.feeNameSnapshot || catalogResolution.feeName;
    const doc = {
      id: `doc-${nowMs}`,
      studentId: student.id,
      matricNumber: student.matricNumber,
      studentName: usr ? usr.fullName || "Student" : "Student",
      programmeName: prog ? prog.name || "National Diploma Programme" : "National Diploma Programme",
      departmentName: dept ? dept.name || "" : "",
      qualification: prog?.qualification || "ND",
      level: student.level,
      photoUrl: student.photoUrl || (usr ? usr.photoUrl : "") || (app ? app.photoUrl : "") || "",
      type: docType,
      documentNumber: docNumber,
      title: docType === "TRANSCRIPT" ? "Official Academic Transcript" : "Final Diploma / Graduation Certificate",
      session: docType === "FINAL_CERTIFICATE" ? student.graduationSession || currentSession : currentSession,
      graduationDate: student.graduationDate || void 0,
      cgpa: cgpaVal,
      classification: classification || student.graduationClass || computeHonoursClassFromCgpa(cgpaVal),
      remarks: remarks || "Completed all academic & practical requirements in good standing.",
      feeAmount: snapshotFeeAmount,
      feeCatalogItemId: snapshotCatalogItemId,
      feeCodeSnapshot: snapshotFeeCode,
      feeNameSnapshot: snapshotFeeName,
      invoiceId: inv.id,
      paymentStatus: isInvPaid ? "PAID" : inv.status || "UNPAID",
      isUnlocked: isInvPaid && (docType !== "FINAL_CERTIFICATE" || acceptancePaid),
      generatedBy: `${actor.fullName} (${actor.role})`,
      generatedAt: utcNowIso()
    };
    issuedList.unshift(doc);
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: `${docType}_GENERATED`,
      resource: "ISSUED_DOCUMENT",
      details: {
        documentNumber: docNumber,
        studentId: student.id,
        feeAmount: doc.feeAmount,
        feeCatalogItemId: snapshotCatalogItemId,
        feeCode: snapshotFeeCode,
        invoiceId: inv.id,
        paymentStatus: doc.paymentStatus
      },
      ipAddress: ip
    });
    return res.status(201).json({
      success: true,
      document: { ...doc, paymentStatus: inv.status },
      invoice: inv
    });
  }
);
documentsV2Router.put(
  "/:docId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "REGISTRAR"),
  (req, res) => {
    const state = db.getState();
    const doc = (state.issuedDocuments || []).find((d) => d.id === req.params.docId);
    if (!doc) {
      return res.status(404).json({ success: false, message: "Document not found." });
    }
    const body = req.body || {};
    const actor = req.user;
    const ip = clientIp2(req);
    if ("feeAmount" in body && body.feeAmount !== void 0 && body.feeAmount !== null) {
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: "DOCUMENT_FEE_OVERRIDE_REJECTED",
        resource: "ISSUED_DOCUMENT",
        details: {
          documentId: doc.id,
          documentNumber: doc.documentNumber,
          attemptedFeeAmount: body.feeAmount,
          endpoint: "PUT /api/v1/documents-v2/:docId"
        },
        ipAddress: ip
      });
      return res.status(403).json({
        success: false,
        code: "DOCUMENT_FEE_OVERRIDE_FORBIDDEN",
        message: "Document processing fees are controlled exclusively by the Bursary Fee Catalog and cannot be altered through document editing."
      });
    }
    if (body.classification !== void 0 && body.classification !== null) {
      doc.classification = body.classification;
    }
    if (body.remarks !== void 0 && body.remarks !== null) {
      doc.remarks = body.remarks;
    }
    db.saveState();
    return res.json({ success: true, document: doc });
  }
);
documentsV2Router.delete(
  "/:docId",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "REGISTRAR"),
  (req, res) => {
    const docs = db.getState().issuedDocuments || [];
    const idx = docs.findIndex((d) => d.id === req.params.docId);
    if (idx === -1) {
      return res.status(404).json({ success: false, message: "Document not found." });
    }
    docs.splice(idx, 1);
    db.saveState();
    return res.json({ success: true, message: "Issued document deleted." });
  }
);
var documentsV2_default = documentsV2Router;

// server/routes/fees.ts
import { Router as Router3 } from "express";
var feesRouter = Router3();
var MANAGERS = ["BURSAR"];
var VIEW_ROLES = [
  "SUPER_ADMIN",
  "BURSAR",
  "INSTITUTION_ADMIN",
  "RECTOR",
  "REGISTRAR",
  "ADMISSIONS_OFFICER",
  "HOD",
  "LECTURER",
  "EXAM_OFFICER"
];
function requireBursaryAuthority(req, res, next) {
  const user = req.user;
  if (!user) {
    return res.status(401).json({ success: false, message: "Authentication required." });
  }
  if (!MANAGERS.includes(user.role)) {
    return res.status(403).json({
      success: false,
      code: "BURSAR_AUTHORITY_REQUIRED",
      message: `Forbidden. Only authorized Bursary personnel may manage fee catalog items, schedules, and fee designations (role '${user.role}' is not permitted).`
    });
  }
  return next();
}
function clientIp3(req) {
  const forwarded = req.headers["x-forwarded-for"];
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded || req.ip || "unknown";
  return String(raw).split(",")[0].trim();
}
feesRouter.use((req, res, next) => {
  if (req.method === "OPTIONS") return next();
  return authenticateToken(req, res, () => {
    if (process.env.FEE_MANAGEMENT_ENABLED !== "true") {
      return res.status(503).json({
        success: false,
        code: "FEE_MANAGEMENT_DISABLED",
        message: "The fee management system is not currently available."
      });
    }
    return next();
  });
});
function handleFeeError(res, err) {
  const msg = err instanceof Error ? err.message : String(err || "");
  const explicitStatus = err && typeof err.statusCode === "number" ? Number(err.statusCode) : null;
  if (explicitStatus && explicitStatus >= 400 && explicitStatus < 600) {
    return res.status(explicitStatus).json({ success: false, message: msg });
  }
  if (msg.includes("Authentication required")) {
    return res.status(401).json({ success: false, message: "Authentication is required." });
  }
  if (msg.includes("not permitted") || msg.includes("only access your own")) {
    return res.status(403).json({
      success: false,
      message: "You are not permitted to access this fee record."
    });
  }
  if (msg.includes("required") || msg.includes("must be") || msg.includes("too long") || msg.includes("cannot") || msg.startsWith("Invalid ")) {
    return res.status(400).json({ success: false, message: msg });
  }
  if (msg.includes("not found") || msg.includes("was not found")) {
    return res.status(404).json({ success: false, message: msg });
  }
  if (msg.includes("already") || msg.includes("published") || msg.includes("active schedule")) {
    return res.status(409).json({ success: false, message: msg });
  }
  return res.status(500).json({
    success: false,
    message: "The fee operation could not be completed."
  });
}
function bodyObject(req) {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    throw new Error("A valid request body is required.");
  }
  return req.body;
}
function reqString(val, field) {
  if (typeof val !== "string" || !val.trim()) {
    throw new Error(`${field} is required.`);
  }
  const s = val.trim();
  if (s.length > 256) {
    throw new Error(`${field} is too long.`);
  }
  return s;
}
function reqAmount(val) {
  if (typeof val === "boolean" || typeof val !== "number") {
    throw new Error("Amount must be positive and have no more than two decimal places.");
  }
  if (!Number.isFinite(val) || val <= 0 || Math.round(val * 100) !== val * 100) {
    throw new Error("Amount must be positive and have no more than two decimal places.");
  }
  return val;
}
function optionalBool(val, defaultVal = false) {
  if (val === void 0 || val === null || val === "") return defaultVal;
  if (val === true || val === "true") return true;
  if (val === false || val === "false") return false;
  throw new Error("Expected a true or false value.");
}
function validateProgrammeExists(programmeId) {
  const pid = reqString(programmeId, "Programme ID");
  if (!(db.getState().programmes || []).some((p) => p.id === pid)) {
    throw new Error("Selected programme was not found.");
  }
  return pid;
}
function resolveStudentId(user, requestedStudentId) {
  if (!user) throw new Error("Authentication required.");
  if (user.role === "STUDENT") {
    const student = (db.getState().students || []).find((s) => s.userId === user.id);
    if (!student) throw new Error("Student record was not found.");
    if (requestedStudentId && requestedStudentId !== student.id) {
      throw new Error("You can only access your own fee records.");
    }
    return student.id;
  }
  if (!VIEW_ROLES.includes(user.role)) {
    throw new Error("You are not permitted to view fee records.");
  }
  return reqString(requestedStudentId, "Student ID");
}
feesRouter.get("/catalog", requireRoles(...VIEW_ROLES), async (req, res) => {
  try {
    const includeInactive = optionalBool(req.query.includeInactive);
    if (includeInactive && !VIEW_ROLES.includes(req.user?.role)) {
      return res.status(403).json({ success: false, message: "You cannot view inactive fee items." });
    }
    const items = await listFeeCatalogItems(includeInactive);
    return res.json({ success: true, items });
  } catch (err) {
    return handleFeeError(res, err);
  }
});
feesRouter.post("/catalog", requireBursaryAuthority, async (req, res) => {
  try {
    const body = bodyObject(req);
    const item = await createFeeCatalogItem({
      actorUserId: req.user.id,
      name: reqString(body.name, "Fee name"),
      amount: reqAmount(body.amount),
      feeType: reqString(body.feeType, "Fee type"),
      category: reqString(body.category, "Fee category"),
      description: typeof body.description === "string" ? body.description : null,
      feeCode: body.feeCode === void 0 || body.feeCode === null ? null : typeof body.feeCode === "string" ? body.feeCode : String(body.feeCode),
      ipAddress: clientIp3(req)
    });
    return res.status(201).json({ success: true, item });
  } catch (err) {
    return handleFeeError(res, err);
  }
});
feesRouter.patch("/catalog/:itemId", requireBursaryAuthority, async (req, res) => {
  try {
    const body = bodyObject(req);
    const cid = reqString(req.params.itemId, "Fee catalog ID");
    const updates = {};
    for (const field of ["name", "amount", "feeType", "category", "isActive", "description", "feeCode"]) {
      if (field in body) updates[field] = body[field];
    }
    if ("amount" in updates) {
      updates.amount = reqAmount(updates.amount);
    }
    const item = await updateFeeCatalogItem(req.user.id, cid, updates, clientIp3(req));
    return res.json({ success: true, item });
  } catch (err) {
    return handleFeeError(res, err);
  }
});
feesRouter.post("/catalog/:itemId/designate", requireBursaryAuthority, async (req, res) => {
  try {
    const body = bodyObject(req);
    const cid = reqString(req.params.itemId, "Fee catalog ID");
    const item = await designateFeeCatalogItem(req.user.id, cid, body.feeCode, clientIp3(req));
    return res.json({ success: true, item });
  } catch (err) {
    return handleFeeError(res, err);
  }
});
feesRouter.delete("/catalog/:itemId", requireBursaryAuthority, async (req, res) => {
  try {
    const result = await deleteFeeCatalogItem(
      reqString(req.params.itemId, "Fee catalog ID"),
      req.user.id,
      clientIp3(req)
    );
    return res.json({ success: true, result });
  } catch (err) {
    return handleFeeError(res, err);
  }
});
feesRouter.get("/schedules", requireRoles(...VIEW_ROLES), async (req, res) => {
  try {
    const includeInactive = optionalBool(req.query.includeInactive);
    const schedules = await listProgramFeeSchedules(includeInactive);
    return res.json({ success: true, schedules });
  } catch (err) {
    return handleFeeError(res, err);
  }
});
feesRouter.get("/schedules/:scheduleId", requireRoles(...VIEW_ROLES), async (req, res) => {
  try {
    const result = await getProgramFeeSchedule(reqString(req.params.scheduleId, "Schedule ID"));
    return res.json({ success: true, ...result });
  } catch (err) {
    return handleFeeError(res, err);
  }
});
feesRouter.post("/schedules", requireBursaryAuthority, async (req, res) => {
  try {
    const body = bodyObject(req);
    const result = await createProgramFeeSchedule({
      programmeId: validateProgrammeExists(body.programmeId),
      session: reqString(body.session, "Academic session"),
      level: reqString(body.level, "Level"),
      actorUserId: req.user.id,
      ipAddress: clientIp3(req)
    });
    return res.status(201).json({ success: true, ...result });
  } catch (err) {
    return handleFeeError(res, err);
  }
});
feesRouter.post("/schedules/:scheduleId/items", requireBursaryAuthority, async (req, res) => {
  try {
    const body = bodyObject(req);
    const amountOverride = "amountOverride" in body && body.amountOverride !== null && body.amountOverride !== void 0 ? reqAmount(body.amountOverride) : null;
    const priority = body.allocationPriority !== void 0 && body.allocationPriority !== null ? Number(body.allocationPriority) : null;
    const result = await addFeeScheduleItem({
      scheduleId: reqString(req.params.scheduleId, "Schedule ID"),
      feeCatalogItemId: reqString(body.feeCatalogItemId, "Fee catalog item ID"),
      amountOverride,
      allocationPriority: priority,
      actorUserId: req.user.id,
      ipAddress: clientIp3(req)
    });
    return res.status(201).json({ success: true, ...result });
  } catch (err) {
    return handleFeeError(res, err);
  }
});
feesRouter.patch("/schedules/:scheduleId/items/:itemId", requireBursaryAuthority, async (req, res) => {
  try {
    const body = bodyObject(req);
    const updates = {};
    if ("amountOverride" in body) {
      updates.amountOverride = body.amountOverride === null || body.amountOverride === void 0 ? null : reqAmount(body.amountOverride);
    }
    if (body.allocationPriority !== void 0 && body.allocationPriority !== null) {
      updates.allocationPriority = Number(body.allocationPriority);
    }
    const result = await updateFeeScheduleItem({
      scheduleId: reqString(req.params.scheduleId, "Schedule ID"),
      itemId: reqString(req.params.itemId, "Schedule item ID"),
      updates,
      actorUserId: req.user.id,
      ipAddress: clientIp3(req)
    });
    return res.json({ success: true, ...result });
  } catch (err) {
    return handleFeeError(res, err);
  }
});
feesRouter.delete("/schedules/:scheduleId/items/:itemId", requireBursaryAuthority, async (req, res) => {
  try {
    const result = await removeFeeScheduleItem({
      scheduleId: reqString(req.params.scheduleId, "Schedule ID"),
      itemId: reqString(req.params.itemId, "Schedule item ID"),
      actorUserId: req.user.id,
      ipAddress: clientIp3(req)
    });
    return res.json({ success: true, ...result });
  } catch (err) {
    return handleFeeError(res, err);
  }
});
feesRouter.post("/schedules/:scheduleId/clone", requireBursaryAuthority, async (req, res) => {
  try {
    const body = bodyObject(req);
    const result = await cloneProgramFeeSchedule({
      sourceScheduleId: reqString(req.params.scheduleId, "Source schedule ID"),
      programmeId: body.programmeId === void 0 || body.programmeId === null ? null : validateProgrammeExists(body.programmeId),
      session: body.session === void 0 || body.session === null ? null : reqString(body.session, "Academic session"),
      level: body.level === void 0 || body.level === null ? null : reqString(body.level, "Level"),
      actorUserId: req.user.id,
      ipAddress: clientIp3(req)
    });
    return res.status(201).json({ success: true, ...result });
  } catch (err) {
    return handleFeeError(res, err);
  }
});
feesRouter.post("/schedules/:scheduleId/publish", requireBursaryAuthority, async (req, res) => {
  try {
    const result = await publishProgramFeeSchedule(
      reqString(req.params.scheduleId, "Schedule ID"),
      req.user.id,
      clientIp3(req)
    );
    return res.json({ success: true, ...result });
  } catch (err) {
    return handleFeeError(res, err);
  }
});
feesRouter.post("/schedules/:scheduleId/unpublish", requireBursaryAuthority, async (req, res) => {
  try {
    const result = await unpublishProgramFeeSchedule(
      reqString(req.params.scheduleId, "Schedule ID"),
      req.user.id,
      clientIp3(req)
    );
    return res.json({ success: true, ...result });
  } catch (err) {
    return handleFeeError(res, err);
  }
});
feesRouter.patch("/schedules/:scheduleId/active", requireBursaryAuthority, async (req, res) => {
  try {
    const body = bodyObject(req);
    if (typeof body.active !== "boolean") {
      throw new Error("Active must be true or false.");
    }
    const result = await setFeeScheduleActive(
      reqString(req.params.scheduleId, "Schedule ID"),
      body.active,
      req.user.id,
      clientIp3(req)
    );
    return res.json({ success: true, ...result });
  } catch (err) {
    return handleFeeError(res, err);
  }
});
feesRouter.get("/students/me/fees", async (req, res) => {
  try {
    const studentId = resolveStudentId(req.user);
    const obligations = await getStudentFeesPg(studentId);
    return res.json({ success: true, studentId, obligations });
  } catch (err) {
    return handleFeeError(res, err);
  }
});
feesRouter.get("/students/:studentId/fees", async (req, res) => {
  try {
    const resolved = resolveStudentId(req.user, reqString(req.params.studentId, "Student ID"));
    const obligations = await getStudentFeesPg(resolved);
    return res.json({ success: true, studentId: resolved, obligations });
  } catch (err) {
    return handleFeeError(res, err);
  }
});
feesRouter.post("/payments", requireBursaryAuthority, async (req, res) => {
  try {
    const body = bodyObject(req);
    const user = req.user;
    const headerIdem = req.headers["idempotency-key"];
    const idem = reqString(
      (Array.isArray(headerIdem) ? headerIdem[0] : headerIdem) || body.idempotencyKey,
      "Idempotency key"
    );
    const studentId = reqString(body.studentId, "Student ID");
    if (!(db.getState().students || []).some((s) => s.id === studentId)) {
      throw new Error("Student record was not found.");
    }
    let allocCat = null;
    if ("allocationCategory" in body) {
      if (body.allocationCategory !== "COMPULSORY" && body.allocationCategory !== "OPTIONAL") {
        throw new Error("Allocation category must be COMPULSORY or OPTIONAL.");
      }
      allocCat = body.allocationCategory;
    }
    let feeCatId = null;
    if ("feeCatalogItemId" in body) {
      feeCatId = reqString(body.feeCatalogItemId, "Fee catalog item ID");
    }
    if (allocCat && feeCatId) {
      throw new Error("Payment cannot specify both an allocation category and a fee item.");
    }
    const payment = await recordFeePayment({
      studentId,
      amount: reqAmount(body.amount),
      method: reqString(body.method, "Payment method"),
      recordedBy: user.id,
      idempotencyKey: idem,
      notes: typeof body.notes === "string" ? body.notes : null,
      session: typeof body.session === "string" ? body.session : null,
      ipAddress: clientIp3(req),
      allocationCategory: allocCat,
      feeCatalogItemId: feeCatId
    });
    return res.status(201).json({ success: true, payment });
  } catch (err) {
    return handleFeeError(res, err);
  }
});
feesRouter.get("/students/me/payments", async (req, res) => {
  try {
    const studentId = resolveStudentId(req.user);
    const history = await getStudentPaymentHistoryPg(studentId);
    return res.json({ success: true, studentId, ...history });
  } catch (err) {
    return handleFeeError(res, err);
  }
});
feesRouter.get("/students/:studentId/payments", async (req, res) => {
  try {
    const resolved = resolveStudentId(req.user, reqString(req.params.studentId, "Student ID"));
    const history = await getStudentPaymentHistoryPg(resolved);
    return res.json({ success: true, studentId: resolved, ...history });
  } catch (err) {
    return handleFeeError(res, err);
  }
});
var fees_default = feesRouter;

// server/routes/progression.ts
import { Router as Router4 } from "express";
var progressionRouter = Router4();
var utcNowIso2 = () => (/* @__PURE__ */ new Date()).toISOString();
var MAPPING_READERS = [
  "SUPER_ADMIN",
  "INSTITUTION_ADMIN",
  "RECTOR",
  "REGISTRAR",
  "HOD",
  "EXAM_OFFICER"
];
var MAPPING_PREPARERS = ["SUPER_ADMIN", "INSTITUTION_ADMIN", "HOD", "REGISTRAR"];
function clientIp4(req) {
  const forwarded = req.headers["x-forwarded-for"];
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded || req.ip || "unknown";
  return String(raw).split(",")[0].trim();
}
function hasProgrammeScope(user, programmeId) {
  if (!user) return false;
  const role = user.role;
  if (["SUPER_ADMIN", "INSTITUTION_ADMIN", "REGISTRAR", "RECTOR"].includes(role)) {
    return true;
  }
  const state = db.getState();
  const programme = (state.programmes || []).find((p) => p.id === programmeId);
  if (!programme) return false;
  if (role === "HOD" || role === "EXAM_OFFICER") {
    return Boolean(user.departmentId && user.departmentId === programme.departmentId);
  }
  return false;
}
function readableProgrammeIds(user) {
  if (!user) return [];
  const role = user.role;
  if (["SUPER_ADMIN", "INSTITUTION_ADMIN", "REGISTRAR", "RECTOR"].includes(role)) {
    return null;
  }
  if (role === "HOD" || role === "EXAM_OFFICER") {
    const deptId = user.departmentId;
    if (!deptId) return [];
    return (db.getState().programmes || []).filter((p) => p.departmentId === deptId).map((p) => p.id);
  }
  return [];
}
function sendMappingError(res, err) {
  const message = err instanceof Error && err.message ? err.message : "The curriculum mapping request could not be completed.";
  const notFound = /not found|not part of/i.test(message);
  const conflict = /only a |only the |cannot |must be |already |current mapping|review their own|at least one|rejection reason/i.test(
    message
  );
  const status = notFound ? 404 : conflict ? 409 : 400;
  return res.status(status).json({ success: false, message });
}
progressionRouter.get(
  "/students",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "REGISTRAR", "RECTOR", "DEAN", "HOD"),
  (req, res) => {
    try {
      const state = db.getState();
      const actor = req.user;
      const syncOutcome = reassessAllNdStudentsGraduation(state, {
        actor: `${actor.fullName} (${actor.role})`,
        trigger: "PROGRESSION_ROSTER_LOAD"
      });
      if (syncOutcome.changed) {
        db.saveState();
      }
      let sourceStudents = state.students || [];
      if (actor.role === "DEAN") {
        const schoolId = actor.schoolId;
        sourceStudents = schoolId ? sourceStudents.filter((s) => getStudentSchoolId(state, s) === schoolId) : [];
      } else if (actor.role === "HOD") {
        const deptId = actor.departmentId;
        sourceStudents = deptId ? sourceStudents.filter((s) => s.departmentId === deptId) : [];
      }
      const issuedDocs = state.issuedDocuments || [];
      const invoices = state.invoices || [];
      const students = sourceStudents.map((s) => {
        const user = (state.users || []).find((u) => u.id === s.userId);
        const prog = (state.programmes || []).find((p) => p.id === s.programmeId);
        const dept = (state.departments || []).find((d) => d.id === s.departmentId);
        const eligibility = evaluateNdGraduationEligibility(state, s.id);
        const feeSummary = buildStudentFeeSummary(state, s);
        const certDoc = issuedDocs.find(
          (d) => d.studentId === s.id && d.type === "FINAL_CERTIFICATE"
        );
        const certInv = certDoc ? invoices.find((i) => i.id === certDoc.invoiceId) : null;
        const certificateStatus = certDoc ? certInv?.status === "PAID" || certDoc.paymentStatus === "PAID" ? "ISSUED_PAID" : "ISSUED_UNPAID" : "NOT_ISSUED";
        const transcriptDoc = issuedDocs.find(
          (d) => d.studentId === s.id && d.type === "TRANSCRIPT"
        );
        const transcriptInv = transcriptDoc ? invoices.find((i) => i.id === transcriptDoc.invoiceId) : null;
        const transcriptStatus = transcriptDoc ? transcriptInv?.status === "PAID" || transcriptDoc.paymentStatus === "PAID" ? "ISSUED_PAID" : "ISSUED_UNPAID" : "NOT_ISSUED";
        return {
          id: s.id,
          studentId: s.id,
          matricNumber: s.matricNumber,
          fullName: user ? user.fullName || "Unknown Student" : "Unknown Student",
          programmeId: s.programmeId,
          programme: prog ? prog.name || "Unknown Programme" : "Unknown Programme",
          programmeName: prog ? prog.name || "Unknown Programme" : "Unknown Programme",
          qualification: prog?.qualification || eligibility.qualification || "ND",
          departmentId: s.departmentId,
          departmentName: dept ? dept.name || "" : "",
          level: s.level,
          stage: eligibility.currentStage,
          currentStage: eligibility.currentStage,
          status: eligibility.progressionStatus,
          progressionStatus: eligibility.progressionStatus,
          extensionYear: eligibility.extensionYear,
          graduationClass: eligibility.graduationClass || s.graduationClass || null,
          graduationDate: s.graduationDate || eligibility.graduationDate || null,
          graduationSession: s.graduationSession || eligibility.graduationSession || null,
          graduationApprovedBy: s.graduationApprovedBy || eligibility.graduationApprovedBy || null,
          projectedGraduationClass: eligibility.projectedGraduationClass || null,
          currentSession: eligibility.currentSession || null,
          allCompulsoryPublished: Boolean(eligibility.allCompulsoryPublished),
          publishedCourseCount: Array.isArray(eligibility.courses) ? eligibility.courses.filter((c) => c.latestResultStatus === "PUBLISHED").length : 0,
          graduationStatus: eligibility.currentStage === "GRADUATED" ? "GRADUATED" : "NOT_GRADUATED",
          certificateStatus,
          certificateNumber: certDoc?.documentNumber || null,
          transcriptStatus,
          transcriptNumber: transcriptDoc?.documentNumber || null,
          academicStatus: s.academicStatus,
          cgpa: s.cgpa,
          coursesCount: eligibility.requiredCourseCount,
          passedCourseCount: eligibility.passedCourseCount,
          outstandingCourseCount: eligibility.outstandingCourseCount,
          eligible: eligibility.eligible,
          nonGraduatingCategory: eligibility.nonGraduatingCategory,
          nonGraduatingReasons: eligibility.nonGraduatingReasons,
          compulsoryCleared: feeSummary.totalOutstandingCompulsory <= 0,
          totalOutstandingCompulsory: feeSummary.totalOutstandingCompulsory,
          eligibility
        };
      });
      const graduates = students.filter((st) => st.currentStage === "GRADUATED");
      const nonGraduates = students.filter((st) => st.currentStage !== "GRADUATED");
      const visibleStudentIds = new Set(students.map((st) => st.studentId));
      const studentLookup = new Map(students.map((st) => [st.studentId, st]));
      const approvalHistory = (state.progressionHistory || []).filter(
        (h) => visibleStudentIds.has(h.studentId) && (h.toStage === "GRADUATED" || h.decisionType === "GRADUATION_APPROVED" || h.decisionType === "GRADUATION_REASSESSED_REOPENED")
      ).map((h) => {
        const st = studentLookup.get(h.studentId);
        return {
          ...h,
          matricNumber: st?.matricNumber || null,
          fullName: st?.fullName || "Unknown Student",
          programmeName: st?.programmeName || "Unknown Programme",
          departmentName: st?.departmentName || ""
        };
      }).sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
      const summary = {
        totalStudents: students.length,
        totalGraduates: graduates.length,
        totalGraduationEligible: nonGraduates.filter((st) => st.eligible).length,
        totalNonGraduating: nonGraduates.length,
        outstandingCompulsoryStudents: nonGraduates.filter(
          (st) => (st.eligibility?.outstandingCourseCount ?? 0) > 0
        ).length,
        awaitingResultsStudents: nonGraduates.filter(
          (st) => (st.eligibility?.unpublishedResultCount ?? 0) > 0
        ).length,
        failedCoursesStudents: nonGraduates.filter(
          (st) => (st.eligibility?.failedCourseCount ?? 0) > 0
        ).length,
        certificatesIssued: graduates.filter((st) => st.certificateStatus !== "NOT_ISSUED").length
      };
      return res.json({ success: true, students, summary, approvalHistory });
    } catch {
      return res.status(500).json({ success: false, message: "Failed to load students." });
    }
  }
);
progressionRouter.post(
  "/reassess",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "DEAN", "RECTOR"),
  (req, res) => {
    const actor = req.user;
    const body = req.body || {};
    const studentId = typeof body.studentId === "string" ? body.studentId.trim() : "";
    const state = db.getState();
    const autoGraduateEligible = body.autoGraduateEligible === true;
    if (studentId) {
      const student = (state.students || []).find((s) => s.id === studentId);
      if (!student) {
        return res.status(404).json({ success: false, message: "Student record not found." });
      }
      if (actor.role === "DEAN" && !canDeanAccessSchoolRecord(state, actor, student.schoolId, student.departmentId)) {
        return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
      }
      const outcome = reassessAndSyncNdGraduation(state, studentId, {
        actor: `${actor.fullName} (${actor.role})`,
        trigger: "DEAN_MANUAL_REASSESS",
        autoGraduateEligible
      });
      if (outcome.changed) db.saveState();
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: "GRADUATION_REASSESSMENT_EXECUTED",
        resource: "STUDENT_GRADUATION",
        details: {
          studentId,
          transitioned: outcome.transitioned,
          reverted: outcome.reverted,
          currentStage: outcome.eligibility.currentStage
        },
        ipAddress: clientIp4(req)
      });
      return res.json({ success: true, ...outcome });
    }
    const batch = reassessAllNdStudentsGraduation(state, {
      actor: `${actor.fullName} (${actor.role})`,
      trigger: "REGISTRAR_BATCH_REASSESS",
      autoGraduateEligible
    });
    if (batch.changed) db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "GRADUATION_BATCH_REASSESSMENT_EXECUTED",
      resource: "STUDENT_GRADUATION",
      details: batch,
      ipAddress: clientIp4(req)
    });
    return res.json({ success: true, ...batch });
  }
);
progressionRouter.get(
  "/students/:studentId/eligibility",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "REGISTRAR", "DEAN", "HOD", "RECTOR"),
  (req, res) => {
    try {
      const studentId = String(req.params.studentId || "");
      const state = db.getState();
      const actor = req.user;
      const student = (state.students || []).find((s) => s.id === studentId);
      if (!student) {
        return res.status(404).json({ success: false, message: "Student record not found." });
      }
      if (actor.role === "DEAN" && !canDeanAccessSchoolRecord(state, actor, student.schoolId, student.departmentId)) {
        return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
      }
      if (actor.role === "HOD" && actor.departmentId !== student.departmentId) {
        return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
      }
      const eligibility = evaluateNdGraduationEligibility(state, studentId);
      return res.json({ success: true, eligibility });
    } catch (err) {
      const msg = err instanceof Error && err.message ? err.message : "Unable to evaluate eligibility.";
      const status = msg === "Student record not found." ? 404 : 500;
      return res.status(status).json({ success: false, message: msg });
    }
  }
);
progressionRouter.get(
  "/students/:studentId/snapshot-eligibility",
  authenticateToken,
  (req, res) => {
    const cleanId = String(req.params.studentId || "").trim();
    if (!cleanId || cleanId.length > 200) {
      return res.status(400).json({ success: false, message: "A valid student ID is required." });
    }
    const state = db.getState();
    const student = (state.students || []).find((s) => s.id === cleanId);
    if (!student) {
      return res.status(404).json({ success: false, message: "Student record not found." });
    }
    const actor = req.user;
    if (actor.role === "STUDENT") {
      if (student.userId !== actor.id) {
        return res.status(403).json({
          success: false,
          message: "You can only inspect your own progression eligibility."
        });
      }
    } else {
      const allowedStaff = /* @__PURE__ */ new Set([
        "SUPER_ADMIN",
        "INSTITUTION_ADMIN",
        "REGISTRAR",
        "RECTOR",
        "DEAN",
        "HOD"
      ]);
      if (!allowedStaff.has(actor.role)) {
        return res.status(403).json({
          success: false,
          message: PERMISSION_DENIED_MESSAGE
        });
      }
      if (actor.role === "DEAN" && !canDeanAccessSchoolRecord(state, actor, student.schoolId, student.departmentId)) {
        return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
      }
      if (actor.role === "HOD" && actor.departmentId !== student.departmentId) {
        return res.status(403).json({
          success: false,
          message: PERMISSION_DENIED_MESSAGE
        });
      }
    }
    const syncOutcome = reassessAndSyncNdGraduation(state, cleanId, {
      actor: `${actor.fullName} (${actor.role})`,
      trigger: "SNAPSHOT_ELIGIBILITY_INSPECTION"
    });
    if (syncOutcome.changed) db.saveState();
    return res.json({ success: true, eligibility: syncOutcome.eligibility });
  }
);
progressionRouter.get(
  "/students/:studentId/history",
  authenticateToken,
  (req, res) => {
    const cleanId = String(req.params.studentId || "").trim();
    if (!cleanId || cleanId.length > 200) {
      return res.status(400).json({ success: false, message: "A valid student ID is required." });
    }
    const state = db.getState();
    const student = (state.students || []).find((s) => s.id === cleanId);
    if (!student) {
      return res.status(404).json({ success: false, message: "Student record not found." });
    }
    const user = req.user;
    if (user.role === "STUDENT" && student.userId !== user.id) {
      return res.status(403).json({ success: false, message: "You can only view your own academic history." });
    }
    const allowedStaff = /* @__PURE__ */ new Set([
      "SUPER_ADMIN",
      "INSTITUTION_ADMIN",
      "REGISTRAR",
      "RECTOR",
      "DEAN",
      "HOD"
    ]);
    if (user.role !== "STUDENT" && !allowedStaff.has(user.role)) {
      return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
    }
    if (user.role === "DEAN" && !canDeanAccessSchoolRecord(state, user, student.schoolId, student.departmentId)) {
      return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
    }
    if (user.role === "HOD" && user.departmentId !== student.departmentId) {
      return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
    }
    const syncOutcome = reassessAndSyncNdGraduation(state, cleanId, {
      actor: `${user.fullName} (${user.role})`,
      trigger: "HISTORY_LOAD"
    });
    if (syncOutcome.changed) db.saveState();
    const currentStage = resolveStudentCurrentStage(student);
    const progressionStatus = student.progressionStatus || (currentStage === "GRADUATED" ? "GRADUATED" : currentStage.startsWith("EXTENSION_") ? "EXTENSION" : "ACTIVE");
    const extensionYear = student.extensionYear ?? 0;
    const history = (state.progressionHistory || []).filter((h) => h.studentId === cleanId).slice().sort((a, b) => Number(a.sequence || 0) - Number(b.sequence || 0));
    return res.json({
      success: true,
      studentId: cleanId,
      matricNumber: student.matricNumber,
      currentStage,
      progressionStatus,
      currentSession: student.progressionSession || state.settings?.currentSession,
      extensionYear,
      graduationClass: student.graduationClass || null,
      graduationDate: student.graduationDate || null,
      graduationSession: student.graduationSession || null,
      graduationApprovedBy: student.graduationApprovedBy || null,
      lastUpdated: history.length > 0 ? history[history.length - 1].date : null,
      history
    });
  }
);
progressionRouter.post(
  "/students/:studentId/curriculum-assignment",
  authenticateToken,
  requireRoles("INSTITUTION_ADMIN", "REGISTRAR"),
  async (req, res) => {
    const cleanId = String(req.params.studentId || "").trim();
    if (!cleanId || cleanId.length > 200) {
      return res.status(400).json({ success: false, message: "A valid student ID is required." });
    }
    const state = db.getState();
    const student = (state.students || []).find((s) => s.id === cleanId);
    if (!student) {
      return res.status(404).json({ success: false, message: "Student record not found." });
    }
    const programme = (state.programmes || []).find((p) => p.id === student.programmeId);
    if (!programme || programme.qualification !== "ND") {
      return res.status(422).json({
        success: false,
        message: "Automated curriculum assignment currently supports National Diploma students only."
      });
    }
    if (!student.sessionAdmitted || !student.programmeId) {
      return res.status(422).json({
        success: false,
        message: "The student programme and admission cohort must be complete before curriculum assignment."
      });
    }
    const actor = req.user;
    try {
      const result = await assignStudentCurriculum({
        studentId: student.id,
        programmeId: student.programmeId,
        cohortSession: student.sessionAdmitted,
        assignedBy: actor.id
      });
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: result.status === "REVIEW_REQUIRED" ? "STUDENT_CURRICULUM_ASSIGNMENT_REVIEW_REQUIRED" : "STUDENT_CURRICULUM_ASSIGNED",
        resource: "STUDENT_ACADEMIC_CURRICULUM",
        details: {
          studentId: student.id,
          programmeId: student.programmeId,
          cohortSession: student.sessionAdmitted,
          assignmentId: result.assignmentId,
          mappingId: result.mappingId,
          status: result.status
        },
        ipAddress: clientIp4(req)
      });
      const statusCode = result.status === "REVIEW_REQUIRED" ? 202 : 200;
      return res.status(statusCode).json({ success: true, assignment: result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (/already has a curriculum assignment|existing student assignment|no compulsory course snapshots/i.test(
        msg
      )) {
        return res.status(409).json({ success: false, message: msg });
      }
      return res.status(503).json({
        success: false,
        message: "Curriculum assignment could not be completed. No partial assignment was committed; verify the temporary database and review the assignment constraints."
      });
    }
  }
);
progressionRouter.get(
  "/students/:studentId/curriculum-assignment",
  authenticateToken,
  requireRoles(
    "SUPER_ADMIN",
    "INSTITUTION_ADMIN",
    "REGISTRAR",
    "RECTOR",
    "HOD",
    "EXAM_OFFICER",
    "STUDENT"
  ),
  async (req, res) => {
    const cleanId = String(req.params.studentId || "").trim();
    if (!cleanId || cleanId.length > 200) {
      return res.status(400).json({ success: false, message: "A valid student ID is required." });
    }
    const student = (db.getState().students || []).find((s) => s.id === cleanId);
    if (!student) {
      return res.status(404).json({ success: false, message: "Student record not found." });
    }
    const actor = req.user;
    if (!canReadStudentAcademicRecord(actor, student)) {
      return res.status(403).json({
        success: false,
        message: "You do not have access to this student academic record."
      });
    }
    try {
      const result = await getStudentCurriculumAssignment(cleanId);
      if (actor.role === "STUDENT") {
        return res.json({
          success: true,
          assignment: result.assignment,
          courses: result.courses || []
        });
      }
      return res.json({ success: true, ...result });
    } catch {
      return res.status(503).json({
        success: false,
        message: "Student curriculum assignment data is unavailable. Confirm that migration 006 is installed in the target environment."
      });
    }
  }
);
progressionRouter.get(
  "/students/:studentId/curriculum-exceptions",
  authenticateToken,
  requireRoles(
    "SUPER_ADMIN",
    "INSTITUTION_ADMIN",
    "REGISTRAR",
    "RECTOR",
    "HOD",
    "EXAM_OFFICER",
    "STUDENT"
  ),
  async (req, res) => {
    const cleanId = String(req.params.studentId || "").trim();
    const student = (db.getState().students || []).find((s) => s.id === cleanId);
    if (!student) {
      return res.status(404).json({ success: false, message: "Student record not found." });
    }
    if (!canReadStudentAcademicRecord(req.user, student)) {
      return res.status(403).json({
        success: false,
        message: "You do not have access to this student academic record."
      });
    }
    try {
      const exceptions = await listStudentCurriculumExceptions(cleanId);
      return res.json({ success: true, exceptions });
    } catch {
      return res.status(503).json({
        success: false,
        message: "Curriculum exception data is unavailable. Confirm that migration 006 is installed."
      });
    }
  }
);
progressionRouter.post(
  "/students/:studentId/curriculum-exceptions",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "REGISTRAR", "STUDENT"),
  async (req, res) => {
    const cleanId = String(req.params.studentId || "").trim();
    const state = db.getState();
    const student = (state.students || []).find((s) => s.id === cleanId);
    if (!student) {
      return res.status(404).json({ success: false, message: "Student record not found." });
    }
    const actor = req.user;
    if (!canSubmitOwnStudentException(actor, student)) {
      return res.status(403).json({
        success: false,
        message: "Students may submit exceptions only for their own academic record."
      });
    }
    const programme = (state.programmes || []).find((p) => p.id === student.programmeId);
    if (!programme || programme.qualification !== "ND") {
      return res.status(422).json({
        success: false,
        message: "Curriculum exceptions currently support National Diploma students only."
      });
    }
    const body = req.body || {};
    const action = body.action;
    const courseId = typeof body.courseId === "string" ? body.courseId.trim() : "";
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (action !== "ADD_COURSE" && action !== "EXCLUDE_COURSE" || !courseId || !reason) {
      return res.status(400).json({
        success: false,
        message: "Action, course ID and reason are required."
      });
    }
    const course = (state.courses || []).find((c) => c.id === courseId);
    if (!course) {
      return res.status(404).json({
        success: false,
        message: "Course was not found in the institutional catalogue."
      });
    }
    if (!course.isCompulsory || course.level !== "ND I" && course.level !== "ND II") {
      return res.status(422).json({
        success: false,
        message: "Only compulsory ND I or ND II courses can be used for a curriculum exception."
      });
    }
    if (course.programmeId && course.programmeId !== student.programmeId) {
      return res.status(422).json({
        success: false,
        message: "The selected course belongs to a different programme."
      });
    }
    if (!course.programmeId && course.departmentId !== student.departmentId) {
      return res.status(422).json({
        success: false,
        message: "The selected course is not assigned to the student programme or department."
      });
    }
    try {
      const result = await submitStudentCurriculumException({
        studentId: cleanId,
        courseId: course.id,
        action,
        courseCode: course.code,
        courseTitle: course.title,
        level: course.level,
        semester: course.semester,
        creditUnits: Number(course.creditUnits ?? 3),
        submittedBy: actor.id,
        reason
      });
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: "STUDENT_CURRICULUM_EXCEPTION_SUBMITTED",
        resource: "STUDENT_ACADEMIC_CURRICULUM",
        details: { studentId: cleanId, exceptionId: result.id, action, courseId },
        ipAddress: clientIp4(req)
      });
      return res.status(201).json({ success: true, exception: result });
    } catch (err) {
      const msg = err instanceof Error && err.message ? err.message : "Curriculum exception could not be submitted.";
      const conflict = /already|must have|not currently|not already|no longer current/i.test(msg);
      return res.status(conflict ? 409 : 400).json({ success: false, message: msg });
    }
  }
);
progressionRouter.post(
  "/curriculum-exceptions/:exceptionId/review",
  authenticateToken,
  requireRoles("REGISTRAR", "SUPER_ADMIN"),
  async (req, res) => {
    const body = req.body || {};
    const decision = body.decision;
    const reason = typeof body.reason === "string" ? body.reason.trim() : null;
    if (decision !== "APPROVE" && decision !== "REJECT") {
      return res.status(400).json({ success: false, message: "Decision must be APPROVE or REJECT." });
    }
    if (decision === "REJECT" && !reason) {
      return res.status(400).json({
        success: false,
        message: "A reason is required when rejecting an exception."
      });
    }
    const actor = req.user;
    try {
      const result = await reviewStudentCurriculumException(
        String(req.params.exceptionId || ""),
        actor.id,
        decision,
        reason
      );
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: decision === "APPROVE" ? "STUDENT_CURRICULUM_EXCEPTION_APPROVED" : "STUDENT_CURRICULUM_EXCEPTION_REJECTED",
        resource: "STUDENT_ACADEMIC_CURRICULUM",
        details: {
          exceptionId: result.exceptionId,
          studentId: result.studentId,
          decision,
          action: result.action,
          reason: decision === "REJECT" ? reason : null
        },
        ipAddress: clientIp4(req)
      });
      return res.json({ success: true, result });
    } catch (err) {
      const msg = err instanceof Error && err.message ? err.message : "Curriculum exception review could not be completed.";
      const notFound = /not found/i.test(msg);
      const conflict = /only a |cannot |no longer current|could not be excluded/i.test(msg);
      return res.status(notFound ? 404 : conflict ? 409 : 400).json({ success: false, message: msg });
    }
  }
);
progressionRouter.post(
  "/students/:studentId/progression/initialize",
  authenticateToken,
  requireRoles("INSTITUTION_ADMIN", "REGISTRAR"),
  async (req, res) => {
    const cleanId = String(req.params.studentId || "").trim();
    const body = req.body || {};
    const academicSession = typeof body.academicSession === "string" ? body.academicSession.trim() : "";
    if (!cleanId || !academicSession) {
      return res.status(400).json({
        success: false,
        message: "Student ID and academic session are required."
      });
    }
    const state = db.getState();
    const student = (state.students || []).find((s) => s.id === cleanId);
    if (!student) {
      return res.status(404).json({ success: false, message: "Student record not found." });
    }
    const programme = (state.programmes || []).find((p) => p.id === student.programmeId);
    if (!programme || programme.qualification !== "ND") {
      return res.status(422).json({
        success: false,
        message: "Progression currently supports National Diploma students only."
      });
    }
    const actor = req.user;
    try {
      const result = await initializeStudentProgressionPg({
        studentId: cleanId,
        programmeId: student.programmeId,
        academicSession,
        decidedBy: actor.id
      });
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: result.created ? "STUDENT_PROGRESSION_INITIALIZED" : "STUDENT_PROGRESSION_ALREADY_INITIALIZED",
        resource: "STUDENT_ACADEMIC_PROGRESSION",
        details: { studentId: cleanId, academicSession, created: result.created },
        ipAddress: clientIp4(req)
      });
      return res.status(result.created ? 201 : 200).json({ success: true, ...result });
    } catch (err) {
      const msg = err instanceof Error && err.message ? err.message : "Progression could not be initialized.";
      const status = /required|assignment|programme|snapshots/i.test(msg) ? 409 : 503;
      return res.status(status).json({ success: false, message: msg });
    }
  }
);
function incrementAcademicSession(session) {
  const match = /^(\d{4})\s*\/\s*(\d{4})$/.exec(String(session || "").trim());
  if (!match) return session;
  const start = Number(match[1]) + 1;
  const end = Number(match[2]) + 1;
  return `${start}/${end}`;
}
function switchActiveSemesterAfterAdvancement(state, actor, req) {
  if (!state.settings) state.settings = {};
  const prevSem = String(state.settings.currentSemester || "First Semester");
  const prevSess = String(state.settings.currentSession || "2026/2027");
  let nextSem = prevSem;
  let nextSess = prevSess;
  if (prevSem === "First Semester") {
    nextSem = "Second Semester";
  } else {
    nextSem = "First Semester";
    nextSess = incrementAcademicSession(prevSess);
  }
  state.settings.currentSemester = nextSem;
  state.settings.currentSession = nextSess;
  db.logAudit({
    userId: actor.id,
    userEmail: actor.email,
    action: "ACTIVE_SEMESTER_AUTO_SWITCHED",
    resource: "INSTITUTION_PROFILE",
    details: { fromSession: prevSess, fromSemester: prevSem, currentSession: nextSess, currentSemester: nextSem },
    ipAddress: clientIp4(req)
  });
  return { currentSession: nextSess, currentSemester: nextSem, switched: true };
}
function handleLiveProgressionAdvance(req, res) {
  const cleanId = String(req.params.studentId || "").trim();
  const body = req.body || {};
  const academicSession = typeof body.academicSession === "string" && body.academicSession.trim() ? body.academicSession.trim() : String(db.getState().settings?.currentSession || "2026/2027");
  if (!cleanId || !academicSession) {
    return res.status(400).json({
      success: false,
      message: "Student ID and academic session are required."
    });
  }
  const state = db.getState();
  const student = (state.students || []).find((s) => s.id === cleanId);
  if (!student) {
    return res.status(404).json({ success: false, message: "Student record not found." });
  }
  const actor = req.user;
  if (actor.role === "DEAN" && !canDeanAccessSchoolRecord(state, actor, student.schoolId, student.departmentId)) {
    return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
  }
  if (actor.role === "HOD" && actor.departmentId !== student.departmentId) {
    return res.status(403).json({
      success: false,
      message: PERMISSION_DENIED_MESSAGE
    });
  }
  try {
    const outcome = advanceLiveStudentProgression(
      state,
      cleanId,
      academicSession,
      `${actor.fullName} (${actor.role})`
    );
    const decision = outcome.decision;
    const eligibility = outcome.eligibility;
    const periodUpdate = body.skipAutoSemesterSwitch ? null : switchActiveSemesterAfterAdvancement(state, actor, req);
    db.saveState();
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "STUDENT_PROGRESSION_DECISION_RECORDED",
      resource: "STUDENT_ACADEMIC_PROGRESSION",
      details: {
        studentId: cleanId,
        academicSession,
        fromStage: decision.fromStage,
        toStage: decision.toStage,
        decisionType: decision.decisionType,
        graduationClass: decision.graduationClass,
        outstandingCourseCount: (decision.outstandingCourseIds || []).length,
        historyId: decision.historyId
      },
      ipAddress: clientIp4(req)
    });
    return res.json({
      success: true,
      decision,
      progression: decision,
      eligibility,
      activePeriod: periodUpdate
    });
  } catch (err) {
    const msg = err instanceof Error && err.message ? err.message : "Progression decision could not be recorded.";
    const conflict = /already|graduated|withdrawn|supports/i.test(msg);
    return res.status(conflict ? 409 : 400).json({ success: false, message: msg });
  }
}
progressionRouter.post(
  "/students/:studentId/advance",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "DEAN", "RECTOR"),
  handleLiveProgressionAdvance
);
progressionRouter.post(
  "/students/:studentId/progression/advance",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "DEAN", "RECTOR"),
  handleLiveProgressionAdvance
);
var activeBulkAdvanceLocks = /* @__PURE__ */ new Set();
progressionRouter.post(
  "/bulk-advance",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "DEAN", "RECTOR"),
  (req, res) => {
    const actor = req.user;
    const body = req.body || {};
    const rawIds = Array.isArray(body.studentIds) ? body.studentIds : [];
    const studentIds = Array.from(
      new Set(rawIds.map((id) => String(id || "").trim()).filter(Boolean))
    );
    const academicSession = typeof body.academicSession === "string" && body.academicSession.trim() ? body.academicSession.trim() : String(db.getState().settings?.currentSession || "2026/2027");
    if (studentIds.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Select at least one student for bulk advancement."
      });
    }
    if (studentIds.length > 500) {
      return res.status(400).json({
        success: false,
        message: "Bulk advancement is limited to 500 students per batch."
      });
    }
    const lockKey = `${actor.id}:${academicSession}`;
    if (activeBulkAdvanceLocks.has(lockKey)) {
      return res.status(409).json({
        success: false,
        message: "A bulk advancement batch is already in progress. Please wait for it to finish."
      });
    }
    activeBulkAdvanceLocks.add(lockKey);
    try {
      const state = db.getState();
      const results = [];
      let advancedCount = 0;
      let skippedCount = 0;
      let failedCount = 0;
      for (const studentId of studentIds) {
        const student = (state.students || []).find((s) => s.id === studentId);
        const linkedUser = student ? (state.users || []).find((u) => u.id === student.userId) : null;
        const baseInfo = {
          studentId,
          matricNumber: student?.matricNumber,
          fullName: linkedUser?.fullName || student?.fullName
        };
        if (!student) {
          failedCount += 1;
          results.push({
            ...baseInfo,
            status: "FAILED",
            reason: "Student record not found."
          });
          continue;
        }
        if (actor.role === "DEAN" && !canDeanAccessSchoolRecord(state, actor, student.schoolId, student.departmentId)) {
          failedCount += 1;
          results.push({
            ...baseInfo,
            status: "FAILED",
            reason: PERMISSION_DENIED_MESSAGE
          });
          continue;
        }
        const stage = resolveStudentCurrentStage(student);
        const progStatus = student.progressionStatus || "";
        if (stage === "GRADUATED" || progStatus === "GRADUATED") {
          skippedCount += 1;
          results.push({
            ...baseInfo,
            status: "SKIPPED",
            fromStage: stage,
            reason: "Student has already graduated."
          });
          continue;
        }
        if (progStatus === "WITHDRAWN") {
          skippedCount += 1;
          results.push({
            ...baseInfo,
            status: "SKIPPED",
            fromStage: stage,
            reason: "Withdrawn students cannot be advanced."
          });
          continue;
        }
        if (Array.isArray(state.progressionHistory) && state.progressionHistory.some(
          (h) => h.studentId === studentId && h.session === academicSession
        )) {
          skippedCount += 1;
          results.push({
            ...baseInfo,
            status: "SKIPPED",
            fromStage: stage,
            reason: `Progression decision already recorded for ${academicSession}.`
          });
          continue;
        }
        try {
          const outcome = advanceLiveStudentProgression(
            state,
            studentId,
            academicSession,
            `${actor.fullName} (${actor.role})`,
            "BULK"
          );
          advancedCount += 1;
          results.push({
            ...baseInfo,
            status: "ADVANCED",
            decisionType: outcome.decision.decisionType,
            fromStage: outcome.decision.fromStage,
            toStage: outcome.decision.toStage,
            reason: outcome.decision.reason
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Advancement failed.";
          if (/already|graduated|withdrawn|supports/i.test(msg)) {
            skippedCount += 1;
            results.push({
              ...baseInfo,
              status: "SKIPPED",
              fromStage: stage,
              reason: msg
            });
          } else {
            failedCount += 1;
            results.push({
              ...baseInfo,
              status: "FAILED",
              fromStage: stage,
              reason: msg
            });
          }
        }
      }
      let activePeriod = null;
      if (advancedCount > 0) {
        if (!body.skipAutoSemesterSwitch) {
          activePeriod = switchActiveSemesterAfterAdvancement(state, actor, req);
        }
        db.saveState();
      }
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: "ACADEMIC_PROGRESSION_BULK_ADVANCED",
        resource: "STUDENT_ACADEMIC_PROGRESSION",
        details: {
          academicSession,
          totalRequested: studentIds.length,
          advancedCount,
          skippedCount,
          failedCount
        },
        ipAddress: clientIp4(req)
      });
      return res.json({
        success: true,
        academicSession,
        totalRequested: studentIds.length,
        advancedCount,
        skippedCount,
        failedCount,
        results,
        activePeriod
      });
    } finally {
      activeBulkAdvanceLocks.delete(lockKey);
    }
  }
);
progressionRouter.get(
  "/advancement-requests",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "RECTOR", "DEAN", "HOD"),
  (req, res) => {
    const state = db.getState();
    const actor = req.user;
    let list = [...state.advancementRequests || []];
    if (actor.role === "DEAN") {
      list = list.filter(
        (r) => canDeanAccessSchoolRecord(state, actor, r.schoolId, r.departmentId)
      );
    } else if (actor.role === "HOD") {
      list = list.filter((r) => r.departmentId === actor.departmentId);
    }
    list.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
    return res.json({ success: true, requests: list });
  }
);
progressionRouter.post(
  "/advancement-requests",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "DEAN", "HOD"),
  (req, res) => {
    const state = db.getState();
    const actor = req.user;
    const body = req.body || {};
    const studentIds = Array.isArray(body.studentIds) ? body.studentIds.map((x) => String(x || "").trim()).filter(Boolean) : body.studentId ? [String(body.studentId).trim()] : [];
    if (studentIds.length === 0) {
      return res.status(400).json({ success: false, message: "Select at least one student to initiate advancement." });
    }
    const targetSession = String(body.targetSession || state.settings?.currentSession || "2026/2027").trim();
    if (!Array.isArray(state.advancementRequests)) state.advancementRequests = [];
    const created = [];
    for (const sid of studentIds) {
      const student = (state.students || []).find((s) => s.id === sid);
      if (!student) continue;
      if (actor.role === "HOD" && student.departmentId !== actor.departmentId) {
        return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
      }
      if (actor.role === "DEAN" && !canDeanAccessSchoolRecord(state, actor, student.schoolId, student.departmentId)) {
        return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
      }
      const alreadyPending = state.advancementRequests.some(
        (r) => r.studentId === sid && r.targetSession === targetSession && r.status === "PENDING"
      );
      if (alreadyPending) continue;
      const usr = (state.users || []).find((u) => u.id === student.userId);
      const item = {
        id: `advreq-${Date.now()}-${Math.floor(Math.random() * 1e3)}`,
        studentId: sid,
        studentName: usr?.fullName || student.fullName || "Student",
        matricNumber: student.matricNumber,
        schoolId: getStudentSchoolId(state, student),
        departmentId: student.departmentId,
        programmeId: student.programmeId,
        fromLevel: student.level,
        targetSession,
        initiatedByUserId: actor.id,
        initiatedByName: actor.fullName,
        initiatedByRole: actor.role,
        notes: String(body.notes || "").trim(),
        status: "PENDING",
        createdAt: utcNowIso2()
      };
      state.advancementRequests.push(item);
      created.push(item);
    }
    db.saveState();
    return res.status(201).json({ success: true, requests: created });
  }
);
progressionRouter.patch(
  "/advancement-requests/:requestId/review",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "DEAN", "RECTOR"),
  (req, res) => {
    const requestId = String(req.params.requestId || "").trim();
    const state = db.getState();
    const request = (state.advancementRequests || []).find((r) => r.id === requestId);
    if (!request) {
      return res.status(404).json({ success: false, message: "Advancement request not found." });
    }
    const actor = req.user;
    if (actor.role === "DEAN" && !canDeanAccessSchoolRecord(state, actor, request.schoolId, request.departmentId)) {
      return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
    }
    if (request.status !== "PENDING") {
      return res.status(409).json({ success: false, message: "This advancement request has already been reviewed." });
    }
    const decision = String(req.body?.decision || "").toUpperCase();
    if (decision !== "APPROVE" && decision !== "REJECT") {
      return res.status(400).json({ success: false, message: "Decision must be APPROVE or REJECT." });
    }
    request.reviewedByUserId = actor.id;
    request.reviewedByName = `${actor.fullName} (${actor.role})`;
    request.reviewNotes = String(req.body?.notes || "").trim();
    request.reviewedAt = utcNowIso2();
    let progressionOutcome = null;
    let activePeriod = null;
    if (decision === "APPROVE") {
      try {
        progressionOutcome = advanceLiveStudentProgression(
          state,
          request.studentId,
          request.targetSession,
          request.reviewedByName
        );
        request.status = "APPROVED";
        if (!req.body?.skipAutoSemesterSwitch) {
          activePeriod = switchActiveSemesterAfterAdvancement(state, actor, req);
        }
      } catch (err) {
        return res.status(409).json({
          success: false,
          message: err instanceof Error ? err.message : "Unable to execute advancement."
        });
      }
    } else {
      request.status = "REJECTED";
    }
    db.saveState();
    return res.json({ success: true, request, progression: progressionOutcome, activePeriod });
  }
);
progressionRouter.post(
  "/students/:studentId/approve-graduation",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "DEAN", "RECTOR"),
  (req, res) => {
    const cleanId = String(req.params.studentId || "").trim();
    if (!cleanId) {
      return res.status(400).json({ success: false, message: "Student ID is required." });
    }
    const state = db.getState();
    const student = (state.students || []).find((s) => s.id === cleanId);
    if (!student) {
      return res.status(404).json({ success: false, message: "Student record not found." });
    }
    const actor = req.user;
    if (actor.role === "DEAN" && !canDeanAccessSchoolRecord(state, actor, student.schoolId, student.departmentId)) {
      return res.status(403).json({ success: false, message: PERMISSION_DENIED_MESSAGE });
    }
    const body = req.body || {};
    const academicSession = typeof body.academicSession === "string" && body.academicSession.trim() ? body.academicSession.trim() : void 0;
    const notes = typeof body.notes === "string" && body.notes.trim() ? body.notes.trim() : void 0;
    const actorLabel = `${actor.fullName} (${actor.role})`;
    try {
      const outcome = approveStudentGraduation(state, cleanId, {
        academicSession,
        approvedBy: actorLabel,
        approvedByUserId: actor.id,
        notes
      });
      db.saveState();
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: "STUDENT_GRADUATION_APPROVED",
        resource: "STUDENT_ACADEMIC_PROGRESSION",
        details: {
          studentId: cleanId,
          matricNumber: student.matricNumber,
          academicSession: outcome.decision.academicSession,
          fromStage: outcome.decision.fromStage,
          toStage: outcome.decision.toStage,
          graduationClass: outcome.decision.graduationClass,
          graduationDate: outcome.decision.graduationDate,
          approvedBy: actorLabel,
          historyId: outcome.decision.historyId,
          notes: notes || null
        },
        ipAddress: clientIp4(req)
      });
      const linkedUser = (state.users || []).find((u) => u.id === student.userId);
      return res.json({
        success: true,
        decision: outcome.decision,
        progression: outcome.decision,
        eligibility: outcome.eligibility,
        student: {
          ...outcome.student,
          fullName: linkedUser?.fullName || outcome.student.fullName || "Student"
        }
      });
    } catch (err) {
      const msg = err instanceof Error && err.message ? err.message : "Graduation approval could not be completed.";
      const status = /not found/i.test(msg) ? 404 : /already|withdrawn|not yet eligible|must be published|must advance|only|configured|outstanding|blocked|failed|minimum|passed|required/i.test(msg) ? 409 : 400;
      return res.status(status).json({ success: false, message: msg });
    }
  }
);
progressionRouter.post(
  "/bulk-approve-graduation",
  authenticateToken,
  requireRoles("SUPER_ADMIN", "INSTITUTION_ADMIN", "DEAN", "RECTOR"),
  (req, res) => {
    const actor = req.user;
    const actorLabel = `${actor.fullName} (${actor.role})`;
    const body = req.body || {};
    const rawIds = Array.isArray(body.studentIds) ? body.studentIds : [];
    const studentIds = Array.from(
      new Set(rawIds.map((id) => String(id || "").trim()).filter(Boolean))
    );
    const academicSession = typeof body.academicSession === "string" && body.academicSession.trim() ? body.academicSession.trim() : void 0;
    const notes = typeof body.notes === "string" && body.notes.trim() ? body.notes.trim() : void 0;
    if (studentIds.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Select at least one eligible student for graduation approval."
      });
    }
    if (studentIds.length > 500) {
      return res.status(400).json({
        success: false,
        message: "Batch graduation approval is limited to 500 students per batch."
      });
    }
    const state = db.getState();
    const results = [];
    let approvedCount = 0;
    let skippedCount = 0;
    let failedCount = 0;
    for (const studentId of studentIds) {
      const student = (state.students || []).find((s) => s.id === studentId);
      const linkedUser = student ? (state.users || []).find((u) => u.id === student.userId) : null;
      const baseInfo = {
        studentId,
        matricNumber: student?.matricNumber,
        fullName: linkedUser?.fullName || student?.fullName
      };
      if (!student) {
        failedCount += 1;
        results.push({ ...baseInfo, status: "FAILED", reason: "Student record not found." });
        continue;
      }
      if (actor.role === "DEAN" && !canDeanAccessSchoolRecord(state, actor, student.schoolId, student.departmentId)) {
        failedCount += 1;
        results.push({ ...baseInfo, status: "FAILED", reason: PERMISSION_DENIED_MESSAGE });
        continue;
      }
      try {
        const outcome = approveStudentGraduation(state, studentId, {
          academicSession,
          approvedBy: actorLabel,
          approvedByUserId: actor.id,
          notes
        });
        approvedCount += 1;
        results.push({
          ...baseInfo,
          status: "APPROVED",
          graduationClass: outcome.decision.graduationClass,
          reason: outcome.decision.reason
        });
        db.logAudit({
          userId: actor.id,
          userEmail: actor.email,
          action: "STUDENT_GRADUATION_APPROVED",
          resource: "STUDENT_ACADEMIC_PROGRESSION",
          details: {
            studentId,
            matricNumber: student.matricNumber,
            academicSession: outcome.decision.academicSession,
            graduationClass: outcome.decision.graduationClass,
            approvedBy: actorLabel,
            historyId: outcome.decision.historyId,
            batch: true
          },
          ipAddress: clientIp4(req)
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Graduation approval failed.";
        if (/already|withdrawn|not yet eligible|must be published|must advance|only|configured|outstanding/i.test(msg)) {
          skippedCount += 1;
          results.push({ ...baseInfo, status: "SKIPPED", reason: msg });
        } else {
          failedCount += 1;
          results.push({ ...baseInfo, status: "FAILED", reason: msg });
        }
      }
    }
    if (approvedCount > 0) {
      db.saveState();
    }
    db.logAudit({
      userId: actor.id,
      userEmail: actor.email,
      action: "ACADEMIC_GRADUATION_BULK_APPROVED",
      resource: "STUDENT_ACADEMIC_PROGRESSION",
      details: {
        academicSession: academicSession || state.settings?.currentSession || null,
        totalRequested: studentIds.length,
        approvedCount,
        skippedCount,
        failedCount
      },
      ipAddress: clientIp4(req)
    });
    return res.json({
      success: true,
      totalRequested: studentIds.length,
      approvedCount,
      skippedCount,
      failedCount,
      results
    });
  }
);
progressionRouter.post(
  "/students/:studentId/progression/management-pass",
  authenticateToken,
  async (req, res) => {
    const actor = req.user;
    if (!canApproveExtensionYearThreeManagementPass(actor)) {
      return res.status(403).json({
        success: false,
        message: "Only the Rector or SUPER_ADMIN may approve an Extension Year 3 management pass."
      });
    }
    const cleanId = String(req.params.studentId || "").trim();
    const body = req.body || {};
    const academicSession = typeof body.academicSession === "string" ? body.academicSession.trim() : "";
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (!cleanId || !academicSession || !reason) {
      return res.status(400).json({
        success: false,
        message: "Student ID, academic session and approval reason are required."
      });
    }
    const state = db.getState();
    const student = (state.students || []).find((s) => s.id === cleanId);
    if (!student) {
      return res.status(404).json({ success: false, message: "Student record not found." });
    }
    const prog = (state.programmes || []).find((p) => p.id === student.programmeId);
    if (!prog || prog.qualification !== "ND") {
      return res.status(422).json({
        success: false,
        message: "Management pass currently supports National Diploma students only."
      });
    }
    try {
      const client = await getPgClient();
      if (!client) throw new Error("PostgreSQL is not configured.");
      let reqRows = [];
      try {
        const resReq = await client.query(
          "SELECT course_id FROM student_academic_required_courses WHERE student_id = $1 AND is_required = TRUE",
          [cleanId]
        );
        reqRows = resReq.rows;
      } finally {
        client.release();
      }
      if (reqRows.length === 0) {
        return res.status(409).json({
          success: false,
          message: "No effective required-course snapshots exist for this student."
        });
      }
      const authoritative = await listAuthoritativePublishedAcademicResults({ studentId: cleanId });
      const outstandingCourseIds = [];
      const missingResultCourseIds = [];
      for (const row of reqRows) {
        const cid = String(row.course_id);
        const courseResults = authoritative.results.filter((item) => item.course_id === cid).map((item) => ({
          status: "PUBLISHED",
          totalScore: item.total_score,
          grade: item.grade,
          session: item.academic_session,
          semester: item.semester
        }));
        const evaluation = evaluateCourseResults(courseResults, ND_PASS_MARK);
        if (evaluation.status !== "PASSED") {
          outstandingCourseIds.push(cid);
          if (evaluation.status === "MISSING_RESULT" || evaluation.status === "UNPUBLISHED_RESULT") {
            missingResultCourseIds.push(cid);
          }
        }
      }
      if (outstandingCourseIds.length === 0) {
        return res.status(409).json({
          success: false,
          message: "All effective required courses have published passing results; use normal academic clearance instead."
        });
      }
      const result = await approveExtensionYearThreeManagementPass({
        studentId: cleanId,
        academicSession,
        approverUserId: actor.id,
        reason,
        outstandingCourseIds,
        missingResultCourseIds
      });
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: "STUDENT_EXTENSION_YEAR_THREE_MANAGEMENT_PASS_APPROVED",
        resource: "STUDENT_ACADEMIC_PROGRESSION",
        details: {
          studentId: cleanId,
          academicSession,
          historyId: result.historyId,
          reason,
          actorRole: actor.role,
          actingOnBehalfOf: actor.role === "SUPER_ADMIN" ? "RECTOR" : null
        },
        ipAddress: clientIp4(req)
      });
      return res.json({ success: true, progression: result });
    } catch (err) {
      const msg = err instanceof Error && err.message ? err.message : "Management pass could not be approved.";
      const conflict = /not found|programme|only to students|only be available|Extension Year 3|outstanding course/i.test(
        msg
      );
      return res.status(conflict ? 409 : 503).json({ success: false, message: msg });
    }
  }
);
progressionRouter.get(
  "/curriculum/mappings",
  authenticateToken,
  requireRoles(...MAPPING_READERS),
  async (req, res) => {
    try {
      const programmeId = typeof req.query.programmeId === "string" && req.query.programmeId.trim() ? req.query.programmeId.trim() : null;
      const cohortSession = typeof req.query.cohortSession === "string" && req.query.cohortSession.trim() ? req.query.cohortSession.trim() : null;
      const scopedIds = readableProgrammeIds(req.user);
      if (scopedIds !== null) {
        if (programmeId && !scopedIds.includes(programmeId)) {
          return res.status(403).json({
            success: false,
            message: "You do not have read access to this programme."
          });
        }
        if (scopedIds.length === 0) {
          return res.json({ success: true, mappings: [] });
        }
        const mappings2 = await listCurriculumMappings({
          programmeId,
          programmeIds: programmeId ? null : scopedIds,
          cohortSession
        });
        return res.json({ success: true, mappings: mappings2 });
      }
      const mappings = await listCurriculumMappings({ programmeId, cohortSession });
      return res.json({ success: true, mappings });
    } catch {
      return res.status(503).json({
        success: false,
        message: "Curriculum mapping storage is unavailable. Confirm that migration 006 has been installed in the target environment."
      });
    }
  }
);
progressionRouter.get(
  "/curriculum/mappings/:mappingId",
  authenticateToken,
  requireRoles(...MAPPING_READERS),
  async (req, res) => {
    try {
      const mapping = await getCurriculumMapping(String(req.params.mappingId || ""));
      if (!mapping) {
        return res.status(404).json({ success: false, message: "Curriculum mapping not found." });
      }
      if (!hasProgrammeScope(req.user, mapping.programmeId)) {
        return res.status(403).json({
          success: false,
          message: "You do not have read access to this programme."
        });
      }
      return res.json({ success: true, mapping });
    } catch {
      return res.status(503).json({
        success: false,
        message: "Curriculum mapping storage is unavailable. Confirm that migration 006 has been installed in the target environment."
      });
    }
  }
);
progressionRouter.post(
  "/curriculum/mappings",
  authenticateToken,
  requireRoles(...MAPPING_PREPARERS),
  async (req, res) => {
    const body = req.body || {};
    const programmeId = typeof body.programmeId === "string" ? body.programmeId.trim() : "";
    const cohortSession = typeof body.cohortSession === "string" ? body.cohortSession.trim() : "";
    if (!programmeId || !cohortSession) {
      return res.status(400).json({
        success: false,
        message: "Programme ID and cohort session are required."
      });
    }
    const state = db.getState();
    const programme = (state.programmes || []).find((p) => p.id === programmeId);
    if (!programme) {
      return res.status(404).json({
        success: false,
        message: "Programme not found in the institutional catalogue."
      });
    }
    if (!hasProgrammeScope(req.user, programmeId)) {
      return res.status(403).json({
        success: false,
        message: "You do not have academic authority over this programme."
      });
    }
    const actor = req.user;
    try {
      const mapping = await createCurriculumMapping(programmeId, cohortSession, actor.id);
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: "CURRICULUM_MAPPING_CREATED",
        resource: "ACADEMIC_CURRICULUM_MAPPING",
        details: {
          mappingId: mapping.id,
          programmeId,
          cohortSession,
          version: mapping.version
        },
        ipAddress: clientIp4(req)
      });
      return res.status(201).json({ success: true, mapping });
    } catch (err) {
      return sendMappingError(res, err);
    }
  }
);
progressionRouter.post(
  "/curriculum/mappings/:mappingId/courses",
  authenticateToken,
  requireRoles(...MAPPING_PREPARERS),
  async (req, res) => {
    const mappingId = String(req.params.mappingId || "");
    const body = req.body || {};
    const courseId = typeof body.courseId === "string" ? body.courseId.trim() : "";
    if (!courseId) {
      return res.status(400).json({ success: false, message: "Course ID is required." });
    }
    try {
      const mapping = await getCurriculumMapping(mappingId);
      if (!mapping) {
        return res.status(404).json({ success: false, message: "Curriculum mapping not found." });
      }
      if (!hasProgrammeScope(req.user, mapping.programmeId)) {
        return res.status(403).json({
          success: false,
          message: "You do not have academic authority over this programme."
        });
      }
      if (mapping.status !== "DRAFT") {
        return res.status(409).json({
          success: false,
          message: "Courses can only be changed while a mapping is in DRAFT status."
        });
      }
      const state = db.getState();
      const programme = (state.programmes || []).find((p) => p.id === mapping.programmeId);
      const course = (state.courses || []).find((c) => c.id === courseId);
      if (!programme || !course) {
        return res.status(404).json({
          success: false,
          message: "Programme or course was not found in the institutional catalogue."
        });
      }
      const structure = programme.academicStructure;
      if (!structure || typeof structure !== "object" || !Array.isArray(structure.stages) || structure.stages.length === 0) {
        return res.status(422).json({
          success: false,
          message: "Configure the programme academic stages and periods before creating curriculum mappings."
        });
      }
      const stageCode = typeof body.stageCode === "string" ? body.stageCode.trim() : "";
      const periodCode = typeof body.periodCode === "string" ? body.periodCode.trim() : "";
      const classification = typeof body.classification === "string" ? body.classification.trim().toUpperCase() : "";
      if (!stageCode || !periodCode) {
        return res.status(400).json({
          success: false,
          message: "Stage code and period code are required."
        });
      }
      if (!["COMPULSORY", "ELECTIVE", "OPTIONAL"].includes(classification)) {
        return res.status(400).json({
          success: false,
          message: "Classification must be COMPULSORY, ELECTIVE or OPTIONAL."
        });
      }
      const stage = structure.stages.find((st) => st.code === stageCode);
      if (!stage) {
        return res.status(422).json({
          success: false,
          message: "The selected stage is not configured for this programme."
        });
      }
      const period = (stage.periods || []).find((pr) => pr.code === periodCode);
      if (!period) {
        return res.status(422).json({
          success: false,
          message: "The selected period is not configured within the selected stage."
        });
      }
      if (course.programmeId && course.programmeId !== programme.id) {
        return res.status(422).json({
          success: false,
          message: "The selected course belongs to a different programme."
        });
      }
      if (!course.programmeId && course.departmentId !== programme.departmentId) {
        return res.status(422).json({
          success: false,
          message: "The selected course is not assigned to this programme or its department."
        });
      }
      const legacyLevel = (stage.label === "ND I" || stage.label === "ND II") && course.level === stage.label ? course.level : null;
      const legacySemester = (period.label === "First Semester" || period.label === "Second Semester") && course.semester === period.label ? course.semester : null;
      const result = await addCurriculumCourse(mappingId, {
        courseId: course.id,
        courseCode: course.code,
        courseTitle: course.title,
        stageCode: stage.code,
        stageLabel: stage.label,
        periodCode: period.code,
        periodLabel: period.label,
        classification,
        legacyLevel,
        legacySemester,
        creditUnits: course.creditUnits ?? 3
      });
      const actor = req.user;
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: "CURRICULUM_MAPPING_COURSE_ADDED",
        resource: "ACADEMIC_CURRICULUM_MAPPING",
        details: { mappingId: mapping.id, courseId: course.id, courseCode: course.code },
        ipAddress: clientIp4(req)
      });
      return res.status(201).json({ success: true, course: result });
    } catch (err) {
      return sendMappingError(res, err);
    }
  }
);
progressionRouter.delete(
  "/curriculum/mappings/:mappingId/courses/:courseId",
  authenticateToken,
  requireRoles(...MAPPING_PREPARERS),
  async (req, res) => {
    const mappingId = String(req.params.mappingId || "");
    const courseId = String(req.params.courseId || "");
    try {
      const mapping = await getCurriculumMapping(mappingId);
      if (!mapping) {
        return res.status(404).json({ success: false, message: "Curriculum mapping not found." });
      }
      if (!hasProgrammeScope(req.user, mapping.programmeId)) {
        return res.status(403).json({
          success: false,
          message: "You do not have academic authority over this programme."
        });
      }
      const result = await removeCurriculumCourse(mappingId, courseId);
      const actor = req.user;
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: "CURRICULUM_MAPPING_COURSE_REMOVED",
        resource: "ACADEMIC_CURRICULUM_MAPPING",
        details: { mappingId, courseId },
        ipAddress: clientIp4(req)
      });
      return res.json({ success: true, result });
    } catch (err) {
      return sendMappingError(res, err);
    }
  }
);
progressionRouter.post(
  "/curriculum/mappings/:mappingId/submit",
  authenticateToken,
  requireRoles(...MAPPING_PREPARERS),
  async (req, res) => {
    const mappingId = String(req.params.mappingId || "");
    try {
      const mapping = await getCurriculumMapping(mappingId);
      if (!mapping) {
        return res.status(404).json({ success: false, message: "Curriculum mapping not found." });
      }
      if (!hasProgrammeScope(req.user, mapping.programmeId)) {
        return res.status(403).json({
          success: false,
          message: "You do not have academic authority over this programme."
        });
      }
      const actor = req.user;
      const result = await submitCurriculumMapping(mappingId, actor.id);
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: "CURRICULUM_MAPPING_SUBMITTED",
        resource: "ACADEMIC_CURRICULUM_MAPPING",
        details: { mappingId },
        ipAddress: clientIp4(req)
      });
      return res.json({ success: true, result });
    } catch (err) {
      return sendMappingError(res, err);
    }
  }
);
progressionRouter.post(
  "/curriculum/mappings/:mappingId/review",
  authenticateToken,
  requireRoles("REGISTRAR", "SUPER_ADMIN"),
  async (req, res) => {
    const mappingId = String(req.params.mappingId || "");
    const body = req.body || {};
    const decision = body.decision;
    const reason = typeof body.reason === "string" ? body.reason.trim() : null;
    if (decision !== "APPROVE" && decision !== "REJECT") {
      return res.status(400).json({ success: false, message: "Decision must be APPROVE or REJECT." });
    }
    if (decision === "REJECT" && !reason) {
      return res.status(400).json({
        success: false,
        message: "A reason is required when rejecting a mapping."
      });
    }
    const actor = req.user;
    try {
      const result = await reviewCurriculumMapping(mappingId, actor.id, decision, reason);
      db.logAudit({
        userId: actor.id,
        userEmail: actor.email,
        action: decision === "APPROVE" ? "CURRICULUM_MAPPING_APPROVED" : "CURRICULUM_MAPPING_REJECTED",
        resource: "ACADEMIC_CURRICULUM_MAPPING",
        details: {
          mappingId,
          decision,
          reason: decision === "REJECT" ? reason : null,
          isCurrent: result.isCurrent
        },
        ipAddress: clientIp4(req)
      });
      return res.json({ success: true, result });
    } catch (err) {
      return sendMappingError(res, err);
    }
  }
);
var progression_default = progressionRouter;

// server/services/migrations.ts
import crypto7 from "node:crypto";
import fs3 from "node:fs";
import path3 from "node:path";
var MIGRATIONS_DIR = path3.resolve(process.cwd(), "database", "migrations");
var ALLOWED_MIGRATIONS = [
  "001_fee_management_schema",
  "002_fee_audit_logs",
  "003_fee_schedule_amount_snapshot",
  "004_admission_activation_ledger",
  "005_payment_allocation_scope",
  "011_staging_durable_application_state",
  "012_document_fee_catalog_codes"
];
var BACKFILL_EVIDENCE = {
  "001_fee_management_schema": [
    { table: "fee_catalog" },
    { table: "program_fee_schedule" },
    { table: "student_fee_obligations" }
  ],
  "002_fee_audit_logs": [{ table: "fee_audit_logs" }],
  "003_fee_schedule_amount_snapshot": [{ table: "program_fee_schedule_items" }],
  "004_admission_activation_ledger": [{ table: "admission_fee_activation_ledger" }],
  "005_payment_allocation_scope": [{ table: "student_payment_allocations" }],
  "011_staging_durable_application_state": [{ table: "ecasti_application_state" }],
  "012_document_fee_catalog_codes": [{ table: "fee_catalog", columns: ["fee_code"] }]
};
var DRY_RUN = process.env.EDOCASTI_MIGRATIONS_DRY_RUN === "true";
function sha256(input) {
  return crypto7.createHash("sha256").update(input, "utf8").digest("hex");
}
function loadMigrationFile(name) {
  const filePath = path3.join(MIGRATIONS_DIR, `${name}.sql`);
  if (!fs3.existsSync(filePath)) {
    throw new Error(`Migration file missing: ${filePath}`);
  }
  const sql = fs3.readFileSync(filePath, "utf8");
  return { name, filePath, sql, checksum: sha256(sql) };
}
async function tableExists(table) {
  const client = await getPgClient();
  if (!client) throw new Error("getPgClient returned null during migration backfill");
  try {
    const res = await client.query(
      `SELECT 1 FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name = $1`,
      [table]
    );
    return (res.rows?.length || 0) > 0;
  } finally {
    client.release();
  }
}
async function columnExists(table, column) {
  const client = await getPgClient();
  if (!client) throw new Error("getPgClient returned null during migration backfill");
  try {
    const res = await client.query(
      `SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
      [table, column]
    );
    return (res.rows?.length || 0) > 0;
  } finally {
    client.release();
  }
}
async function ensureLedgerTable() {
  const client = await getPgClient();
  if (!client) throw new Error("getPgClient returned null while creating schema_migrations");
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name          TEXT PRIMARY KEY,
        checksum      TEXT NOT NULL,
        applied_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        backfilled    BOOLEAN NOT NULL DEFAULT FALSE
      )
    `);
  } finally {
    client.release();
  }
}
async function readApplied() {
  const client = await getPgClient();
  if (!client) throw new Error("getPgClient returned null while reading schema_migrations");
  try {
    const res = await client.query(
      `SELECT name, checksum, applied_at, backfilled FROM schema_migrations`
    );
    const map = /* @__PURE__ */ new Map();
    for (const row of res.rows || []) {
      map.set(String(row.name), {
        name: String(row.name),
        checksum: String(row.checksum),
        applied_at: String(row.applied_at),
        backfilled: Boolean(row.backfilled)
      });
    }
    return map;
  } finally {
    client.release();
  }
}
async function recordMigration(name, checksum, backfilled) {
  const client = await getPgClient();
  if (!client) throw new Error("getPgClient returned null while recording migration");
  try {
    await client.query(
      `INSERT INTO schema_migrations (name, checksum, backfilled)
       VALUES ($1, $2, $3)
       ON CONFLICT (name) DO NOTHING`,
      [name, checksum, backfilled]
    );
  } finally {
    client.release();
  }
}
async function shouldBackfill(name) {
  const evidence = BACKFILL_EVIDENCE[name];
  if (!evidence) return false;
  for (const check of evidence) {
    if (!await tableExists(check.table)) return false;
    if (check.columns) {
      for (const col of check.columns) {
        if (!await columnExists(check.table, col)) return false;
      }
    }
  }
  return true;
}
async function backfillExistingSchema(pending, applied) {
  const stillPending = [];
  for (const mig of pending) {
    if (applied.has(mig.name)) continue;
    const canBackfill = await shouldBackfill(mig.name);
    if (canBackfill) {
      if (DRY_RUN) {
        console.log(
          `[EDOCASTI] Migrations DRY RUN: would backfill ${mig.name} (schema already present)`
        );
      } else {
        await recordMigration(mig.name, mig.checksum, true);
        applied.set(mig.name, {
          name: mig.name,
          checksum: mig.checksum,
          applied_at: (/* @__PURE__ */ new Date()).toISOString(),
          backfilled: true
        });
        console.log(`[EDOCASTI] Migrations: backfilled ${mig.name} (pre-existing schema)`);
      }
    } else {
      stillPending.push(mig);
    }
  }
  return stillPending;
}
async function applyMigration(mig) {
  const client = await getPgClient();
  if (!client) throw new Error(`getPgClient returned null while applying ${mig.name}`);
  try {
    await client.query("BEGIN");
    try {
      await client.query(mig.sql);
      await client.query(
        `INSERT INTO schema_migrations (name, checksum, backfilled)
         VALUES ($1, $2, FALSE)`,
        [mig.name, mig.checksum]
      );
      await client.query("COMMIT");
      console.log(`[EDOCASTI] Migrations: applied ${mig.name}`);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    }
  } finally {
    client.release();
  }
}
async function runPendingMigrations() {
  if (!isPostgresConfigured()) {
    console.log(
      "[EDOCASTI] Migrations: DATABASE_URL not configured \xE2\u20AC\u201D skipping migration runner."
    );
    return;
  }
  console.log(
    `[EDOCASTI] Migrations: starting${DRY_RUN ? " (DRY RUN \xE2\u20AC\u201D nothing will be written)" : ""}`
  );
  await ensureLedgerTable();
  const applied = await readApplied();
  const migrationFiles = ALLOWED_MIGRATIONS.map(loadMigrationFile);
  for (const mig of migrationFiles) {
    const existing = applied.get(mig.name);
    if (existing && existing.checksum !== mig.checksum) {
      throw new Error(
        `[EDOCASTI] Migrations: checksum mismatch for ${mig.name}.
  Recorded:  ${existing.checksum}
  On disk:   ${mig.checksum}
This means the migration file was edited after being applied. Fix the file or remove the schema_migrations row manually.`
      );
    }
  }
  const pendingBeforeBackfill = migrationFiles.filter((m) => !applied.has(m.name));
  const pending = await backfillExistingSchema(pendingBeforeBackfill, applied);
  if (pending.length === 0) {
    console.log(
      `[EDOCASTI] Migrations: 0 pending, ${applied.size} already tracked. Schema up to date.`
    );
    return;
  }
  console.log(`[EDOCASTI] Migrations: ${pending.length} pending`);
  for (const mig of pending) {
    if (DRY_RUN) {
      console.log(`[EDOCASTI] Migrations DRY RUN: would apply ${mig.name}`);
    } else {
      await applyMigration(mig);
    }
  }
  console.log("[EDOCASTI] Migrations: complete.");
}

// server.ts
var PORT = Number(process.env.PORT) || 3e3;
var HOST = "127.0.0.1";
var IS_PRODUCTION = process.env.NODE_ENV === "production";
async function startServer() {
  if (process.env.EDOCASTI_READ_ONLY_DATA !== "true") {
    await db.initializePersistentStore();
    await runPendingMigrations();
  } else {
    console.log("[EDOCASTI] Read-only inspection: PostgreSQL initialization and migrations skipped.");
  }
  const app = express();
  app.set("trust proxy", true);
  const corsOriginsRaw = (process.env.CORS_ORIGIN || "").trim();
  const allowedOrigins = corsOriginsRaw ? corsOriginsRaw.split(",").map((o) => o.trim()).filter(Boolean) : null;
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (!allowedOrigins) {
      res.setHeader("Access-Control-Allow-Origin", origin || "*");
    } else if (origin && allowedOrigins.includes(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, Idempotency-Key");
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });
  app.use((req, res, next) => {
    const isApiRequest = /^\/api(?:\/|$)/i.test(req.path);
    if (process.env.EDOCASTI_READ_ONLY_DATA === "true" && isApiRequest && req.method.toUpperCase() !== "OPTIONS") {
      return res.status(403).json({
        success: false,
        message: "API access is disabled in read-only inspection mode."
      });
    }
    next();
  });
  app.use(express.json({ limit: "16mb" }));
  app.use(express.urlencoded({ extended: true, limit: "16mb" }));
  app.get("/api/health", async (_req, res) => {
    const pgConnected = process.env.EDOCASTI_READ_ONLY_DATA === "true" ? false : await testPostgresConnection();
    res.json({
      status: "UP",
      database: pgConnected ? "POSTGRES_CONNECTED" : "LOCAL_JSON_FILE",
      service: "EDOCASTI College Portal API",
      timestamp: utcNowIso()
    });
  });
  app.use("/api/v1/academic-progression", progression_default);
  app.use("/api/v1/documents-v2", documentsV2_default);
  app.use("/api/v1/fees", fees_default);
  app.use("/api/v1", api_default);
  app.use("/api", (_req, res) => {
    res.status(404).json({
      success: false,
      message: "API endpoint not found."
    });
  });
  if (!IS_PRODUCTION) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path4.resolve(process.cwd(), "dist");
    const indexHtml = path4.join(distDir, "index.html");
    if (fs4.existsSync(distDir)) {
      app.use(express.static(distDir, { index: false }));
    }
    app.get("*", (_req, res) => {
      if (fs4.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send("Frontend build not found.");
      }
    });
  }
  app.listen(PORT, HOST, () => {
    console.log(`[EDOCASTI] Server listening on http://${HOST}:${PORT} (${IS_PRODUCTION ? "production" : "development"})`);
  });
}
startServer().catch((err) => {
  console.error("[EDOCASTI] Failed to start server:", err);
  process.exit(1);
});
