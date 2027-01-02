-- EDOCASTI PostgreSQL post-admission clearance persistence.
-- Manual migration only. Do not add to the automatic request/startup migration allowlist.
-- The JSONB payloads preserve the complete legacy clearance/correction records.

BEGIN;

ALTER TABLE admission_applications
  ADD COLUMN IF NOT EXISTS admission_decision_status TEXT;

CREATE TABLE IF NOT EXISTS student_clearances (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL UNIQUE REFERENCES students(id) ON DELETE RESTRICT,
  status TEXT NOT NULL CHECK (status IN ('NOT_STARTED', 'PAYMENT_REQUIRED', 'ELIGIBLE', 'ISSUED', 'REVOKED')),
  clearance_reference TEXT NOT NULL UNIQUE,
  payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS fee_status_corrections (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL,
  fee_item_id TEXT NOT NULL,
  status TEXT NOT NULL,
  corrected_at TIMESTAMPTZ NOT NULL,
  payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object')
);

CREATE INDEX IF NOT EXISTS idx_fee_status_corrections_student_item_time
  ON fee_status_corrections (student_id, fee_item_id, corrected_at DESC);

CREATE TABLE IF NOT EXISTS ecasti_application_settings (
  setting_key TEXT PRIMARY KEY,
  setting_value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Backfill the additional admission decision field from the existing state
-- envelope by immutable application ID only. Never infer ADMITTED from ACCEPTED.
DO $migration$
BEGIN
  IF to_regclass('public.ecasti_application_state') IS NOT NULL THEN
    UPDATE admission_applications AS target
       SET admission_decision_status = NULLIF(BTRIM(source.application->>'admissionDecisionStatus'), '')
      FROM ecasti_application_state AS envelope
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(envelope.state->'applications') = 'array'
             THEN envelope.state->'applications' ELSE '[]'::jsonb END
      ) AS source(application)
     WHERE source.application->>'id' = target.id
       AND target.admission_decision_status IS NULL
       AND NULLIF(BTRIM(source.application->>'admissionDecisionStatus'), '') IS NOT NULL;

    INSERT INTO student_clearances (id, student_id, status, clearance_reference, payload, created_at, updated_at)
    SELECT
      item.record->>'id',
      item.record->>'studentId',
      item.record->>'status',
      item.record->>'clearanceReference',
      item.record,
      COALESCE(NULLIF(item.record->>'createdAt', '')::timestamptz, NOW()),
      COALESCE(NULLIF(item.record->>'updatedAt', '')::timestamptz, NOW())
    FROM ecasti_application_state AS envelope
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(envelope.state->'studentClearances') = 'array'
           THEN envelope.state->'studentClearances' ELSE '[]'::jsonb END
    ) AS item(record)
    WHERE NULLIF(item.record->>'id', '') IS NOT NULL
      AND NULLIF(item.record->>'studentId', '') IS NOT NULL
      AND NULLIF(item.record->>'clearanceReference', '') IS NOT NULL
      AND item.record->>'status' IN ('NOT_STARTED', 'PAYMENT_REQUIRED', 'ELIGIBLE', 'ISSUED', 'REVOKED')
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO fee_status_corrections (id, student_id, fee_item_id, status, corrected_at, payload)
    SELECT
      item.record->>'id',
      item.record->>'studentId',
      item.record->>'feeItemId',
      item.record->>'status',
      COALESCE(NULLIF(item.record->>'correctedAt', '')::timestamptz, NOW()),
      item.record
    FROM ecasti_application_state AS envelope
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(envelope.state->'feeStatusCorrections') = 'array'
           THEN envelope.state->'feeStatusCorrections' ELSE '[]'::jsonb END
    ) AS item(record)
    WHERE NULLIF(item.record->>'id', '') IS NOT NULL
      AND NULLIF(item.record->>'studentId', '') IS NOT NULL
      AND NULLIF(item.record->>'feeItemId', '') IS NOT NULL
      AND NULLIF(item.record->>'correctedAt', '') IS NOT NULL
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO ecasti_application_settings (setting_key, setting_value)
    SELECT key, value
      FROM ecasti_application_state AS envelope
      CROSS JOIN LATERAL jsonb_each(
        CASE WHEN jsonb_typeof(envelope.state->'settings') = 'object'
             THEN envelope.state->'settings' ELSE '{}'::jsonb END
      ) AS setting(key, value)
     WHERE key IN ('currentSession', 'currentSemester')
    ON CONFLICT (setting_key) DO NOTHING;
  END IF;
END
$migration$;

CREATE INDEX IF NOT EXISTS idx_student_clearances_status ON student_clearances (status, updated_at DESC);

COMMENT ON TABLE student_clearances IS
  'Relational current clearance state plus full immutable-compatible JSONB record payload. Issued and revoked history must not be discarded.';
COMMENT ON TABLE fee_status_corrections IS
  'Administrative fee status correction history, preserving the complete original correction payload and correction timestamp.';
COMMENT ON TABLE ecasti_application_settings IS
  'Small set of institution settings required by relational workflows; values are retained as JSONB.';

COMMIT;