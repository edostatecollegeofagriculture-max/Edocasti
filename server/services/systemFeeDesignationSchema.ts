import type { DatabaseSync } from 'node:sqlite';

// Explicit local initialization only; not invoked by production startup.
export function initializeSqliteSystemFeeDesignationSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS system_fee_designations (
      code TEXT PRIMARY KEY CHECK (length(code) BETWEEN 1 AND 64 AND code NOT GLOB '*[^A-Z0-9_]*'),
      label TEXT NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 150),
      scope TEXT NOT NULL CHECK (scope IN ('DOCUMENT', 'ADMISSIONS')),
      is_protected INTEGER NOT NULL DEFAULT 0 CHECK (is_protected IN (0, 1)),
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT OR IGNORE INTO system_fee_designations
      (code,label,scope,is_protected,is_active,created_at,updated_at)
    VALUES
      ('TRANSCRIPT_PROCESSING_FEE','Official Transcript Processing Fee','DOCUMENT',1,1,datetime('now'),datetime('now')),
      ('FINAL_GRADUATION_CERTIFICATE_FEE','Final Graduation Certificate Issuance Fee','DOCUMENT',1,1,datetime('now'),datetime('now')),
      ('ACCEPTANCE_FEE','Acceptance Fee','ADMISSIONS',1,1,datetime('now'),datetime('now'));
  `);
}
