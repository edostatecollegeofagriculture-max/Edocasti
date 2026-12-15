-- EDOCASTI MySQL production state-store schema.
-- Apply only to the explicitly approved TelaHosting database after a verified backup.
-- This DDL creates the state table only; it does not import or seed application data.

CREATE TABLE IF NOT EXISTS ecasti_application_state (
  singleton_id TINYINT UNSIGNED NOT NULL,
  state LONGTEXT NOT NULL,
  revision BIGINT UNSIGNED NOT NULL,
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (singleton_id),
  CONSTRAINT chk_ecasti_state_singleton CHECK (singleton_id = 1),
  CONSTRAINT chk_ecasti_state_revision CHECK (revision >= 1),
  CONSTRAINT chk_ecasti_state_json CHECK (JSON_VALID(state))
) ENGINE=InnoDB
  DEFAULT CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;
