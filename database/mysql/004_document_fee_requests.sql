-- Per-request document fee obligations.
-- Each transcript request gets its own fee obligation so a student can request
-- multiple transcripts without weakening one-time admission fee uniqueness.
-- Review and apply manually after a verified backup. Never run at startup.

ALTER TABLE student_fee_obligations
  DROP CHECK chk_obligation_source,
  ADD CONSTRAINT chk_obligation_source
    CHECK (source IN ('ADMISSION', 'NEW_SESSION', 'DOCUMENT_REQUEST'));

CREATE TABLE student_document_requests (
  id VARCHAR(191) NOT NULL,
  document_id VARCHAR(191) NOT NULL,
  student_id VARCHAR(191) NOT NULL,
  document_type VARCHAR(32) NOT NULL,
  fee_catalog_item_id VARCHAR(191) NOT NULL,
  fee_obligation_id VARCHAR(191) NOT NULL,
  amount_snapshot DECIMAL(12,2) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'PENDING_PAYMENT',
  created_by VARCHAR(191) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  issued_at DATETIME(3) NULL,
  certificate_guard TINYINT GENERATED ALWAYS AS (
    CASE WHEN document_type = 'FINAL_CERTIFICATE' THEN 1 ELSE NULL END
  ) STORED,
  pending_transcript_guard TINYINT GENERATED ALWAYS AS (
    CASE WHEN document_type = 'TRANSCRIPT' AND status IN ('PENDING_PAYMENT', 'PAID') THEN 1 ELSE NULL END
  ) STORED,
  PRIMARY KEY (id),
  UNIQUE KEY uq_document_request_document (document_id),
  UNIQUE KEY uq_document_request_obligation (fee_obligation_id),
  UNIQUE KEY uq_student_final_certificate_request (student_id, certificate_guard),
  UNIQUE KEY uq_student_pending_transcript_request (student_id, pending_transcript_guard),
  KEY idx_student_document_requests_student (student_id, document_type, created_at),
  KEY idx_student_document_requests_status (status, created_at),
  CONSTRAINT fk_document_request_fee_catalog
    FOREIGN KEY (fee_catalog_item_id) REFERENCES fee_catalog(id) ON DELETE RESTRICT,
  CONSTRAINT fk_document_request_fee_obligation
    FOREIGN KEY (fee_obligation_id) REFERENCES student_fee_obligations(id) ON DELETE RESTRICT,
  CONSTRAINT chk_document_request_type
    CHECK (document_type IN ('TRANSCRIPT', 'FINAL_CERTIFICATE')),
  CONSTRAINT chk_document_request_amount CHECK (amount_snapshot > 0),
  CONSTRAINT chk_document_request_status
    CHECK (status IN ('PENDING_PAYMENT', 'PAID', 'ISSUED', 'CANCELLED')),
  CONSTRAINT chk_document_request_issued
    CHECK ((status = 'ISSUED' AND issued_at IS NOT NULL) OR
           (status <> 'ISSUED' AND issued_at IS NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
