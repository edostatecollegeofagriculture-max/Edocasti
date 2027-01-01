-- EDOCASTI PostgreSQL Paystack provider-attempt ledger.
-- Stage 1 schema contract only.
-- This migration is intentionally NOT in the automatic migration allowlist.
-- Do not apply until the PostgreSQL repository, settlement routes, clearance
-- evidence, and end-to-end acceptance tests are implemented and approved.

BEGIN;

CREATE TABLE payment_provider_attempts (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    provider_reference VARCHAR(128) NOT NULL,
    idempotency_key VARCHAR(128) NOT NULL,
    student_id TEXT NOT NULL,
    obligation_id TEXT NOT NULL
        REFERENCES student_fee_obligations(id) ON DELETE RESTRICT,
    amount NUMERIC(12,2) NOT NULL,
    currency CHAR(3) NOT NULL,
    email VARCHAR(254) NOT NULL,
    payment_mode VARCHAR(12) NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'PENDING',
    authorization_url TEXT,
    access_code VARCHAR(128),
    provider_transaction_id BIGINT,
    payment_id TEXT
        REFERENCES student_payments(id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    verified_at TIMESTAMPTZ,

    CONSTRAINT uq_provider_attempt_reference
        UNIQUE (provider, provider_reference),
    CONSTRAINT uq_provider_attempt_idempotency
        UNIQUE (provider, idempotency_key),
    CONSTRAINT uq_provider_transaction_id
        UNIQUE (provider, provider_transaction_id),
    CONSTRAINT uq_provider_attempt_payment
        UNIQUE (payment_id),

    CONSTRAINT chk_provider_attempt_provider
        CHECK (provider = 'PAYSTACK'),
    CONSTRAINT chk_provider_attempt_amount
        CHECK (amount > 0),
    CONSTRAINT chk_provider_attempt_currency
        CHECK (currency = 'NGN'),
    CONSTRAINT chk_provider_attempt_mode
        CHECK (payment_mode IN ('test', 'live')),
    CONSTRAINT chk_provider_attempt_status
        CHECK (status IN ('PENDING', 'VERIFIED', 'FAILED', 'ABANDONED')),
    CONSTRAINT chk_provider_attempt_transaction_id
        CHECK (provider_transaction_id IS NULL OR provider_transaction_id > 0),
    CONSTRAINT chk_provider_attempt_verified_evidence
        CHECK (
            (
                status = 'VERIFIED'
                AND provider_transaction_id IS NOT NULL
                AND payment_id IS NOT NULL
                AND verified_at IS NOT NULL
            )
            OR
            (
                status <> 'VERIFIED'
                AND payment_id IS NULL
                AND verified_at IS NULL
            )
        )
);

CREATE INDEX idx_provider_attempt_student
    ON payment_provider_attempts (student_id, created_at DESC);

CREATE INDEX idx_provider_attempt_obligation
    ON payment_provider_attempts (obligation_id, status);

COMMENT ON TABLE payment_provider_attempts IS
    'Paystack checkout attempts and verified settlement linkage. Mutable attempt state; financial settlement is recorded in student_payments, student_payment_allocations, student_fee_obligations, and fee_audit_logs.';

COMMENT ON COLUMN payment_provider_attempts.provider_transaction_id IS
    'Positive Paystack transaction identifier. PostgreSQL BIGINT is returned as text by node-postgres; compare identifiers without lossy JavaScript number conversion.';

COMMIT;
