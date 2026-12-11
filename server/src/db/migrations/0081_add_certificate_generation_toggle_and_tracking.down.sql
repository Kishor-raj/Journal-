-- 0081_add_certificate_generation_toggle_and_tracking.down.sql

DROP INDEX IF EXISTS idx_publication_certificates_queue;

ALTER TABLE publication_certificates
  DROP CONSTRAINT IF EXISTS chk_pub_certs_workflow_status,
  DROP CONSTRAINT IF EXISTS chk_pub_certs_email_status,
  DROP CONSTRAINT IF EXISTS chk_pub_certs_pdf_status;

ALTER TABLE publication_certificates
  DROP COLUMN IF EXISTS next_attempt_at,
  DROP COLUMN IF EXISTS processing_owner,
  DROP COLUMN IF EXISTS processing_started_at,
  DROP COLUMN IF EXISTS email_attempt_count,
  DROP COLUMN IF EXISTS pdf_attempt_count,
  DROP COLUMN IF EXISTS email_sent_at,
  DROP COLUMN IF EXISTS last_error,
  DROP COLUMN IF EXISTS email_error,
  DROP COLUMN IF EXISTS pdf_error,
  DROP COLUMN IF EXISTS workflow_status,
  DROP COLUMN IF EXISTS email_status,
  DROP COLUMN IF EXISTS pdf_status;

DELETE FROM system_settings WHERE setting_key = 'certificate_generation_enabled';
