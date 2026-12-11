-- 0081_add_certificate_generation_toggle_and_tracking.sql
-- Adds the independent certificate_generation_enabled system setting and
-- independent PDF/email/workflow status tracking columns on publication_certificates.

INSERT INTO system_settings (setting_key, setting_value, description)
VALUES (
  'certificate_generation_enabled',
  'true'::jsonb,
  'Controls whether publication certificate PDF generation and certificate-available author emails are enabled.'
)
ON CONFLICT (setting_key) DO NOTHING;

ALTER TABLE publication_certificates
  ADD COLUMN IF NOT EXISTS pdf_status VARCHAR(20) NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS email_status VARCHAR(20) NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS workflow_status VARCHAR(20) NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS pdf_error TEXT,
  ADD COLUMN IF NOT EXISTS email_error TEXT,
  ADD COLUMN IF NOT EXISTS last_error TEXT,
  ADD COLUMN IF NOT EXISTS email_sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS pdf_attempt_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS email_attempt_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS processing_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS processing_owner VARCHAR(100),
  ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_pub_certs_pdf_status'
  ) THEN
    ALTER TABLE publication_certificates
      ADD CONSTRAINT chk_pub_certs_pdf_status
      CHECK (pdf_status IN ('pending', 'processing', 'generated', 'failed'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_pub_certs_email_status'
  ) THEN
    ALTER TABLE publication_certificates
      ADD CONSTRAINT chk_pub_certs_email_status
      CHECK (email_status IN ('pending', 'sending', 'sent', 'failed'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_pub_certs_workflow_status'
  ) THEN
    ALTER TABLE publication_certificates
      ADD CONSTRAINT chk_pub_certs_workflow_status
      CHECK (workflow_status IN ('pending', 'processing', 'completed', 'failed'));
  END IF;
END $$;

-- Backfill existing certificate rows without re-emailing historical active certificates
UPDATE publication_certificates pc
SET
  pdf_status = CASE
    WHEN pc.status = 'active' THEN 'generated'
    WHEN pc.status = 'failed' THEN 'failed'
    WHEN pc.status = 'revoked' AND pc.generated_at IS NOT NULL THEN 'generated'
    ELSE 'pending'
  END,
  email_status = CASE
    WHEN pc.status = 'active' THEN CASE
      WHEN EXISTS (
        SELECT 1 FROM email_notifications en
        WHERE en.event_key = ('manuscript:' || pc.manuscript_id::text || ':certificate:' || pc.author_id::text)
          AND en.status = 'failed'
      ) THEN 'failed'
      ELSE 'sent'
    END
    ELSE 'pending'
  END,
  email_sent_at = CASE
    WHEN pc.status = 'active' THEN COALESCE(
      pc.email_sent_at,
      (
        SELECT en.sent_at
        FROM email_notifications en
        WHERE en.event_key = ('manuscript:' || pc.manuscript_id::text || ':certificate:' || pc.author_id::text)
          AND en.status = 'sent'
        LIMIT 1
      ),
      pc.generated_at
    )
    ELSE pc.email_sent_at
  END,
  workflow_status = CASE
    WHEN pc.status = 'active' THEN 'completed'
    WHEN pc.status = 'failed' THEN 'failed'
    WHEN pc.status = 'revoked' AND pc.generated_at IS NOT NULL THEN 'completed'
    WHEN pc.status = 'revoked' THEN 'failed'
    ELSE 'pending'
  END
WHERE pc.pdf_status = 'pending'
  AND pc.email_status = 'pending'
  AND pc.workflow_status = 'pending';

CREATE INDEX IF NOT EXISTS idx_publication_certificates_queue
  ON publication_certificates (workflow_status, pdf_status, email_status, next_attempt_at)
  WHERE status <> 'revoked';
