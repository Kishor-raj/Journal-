-- 0076_create_system_settings.sql
-- Stores persistent runtime platform settings (including the admin toggle for automated Crossref DOI deposits).

CREATE TABLE IF NOT EXISTS system_settings (
  setting_key VARCHAR(100) PRIMARY KEY,
  setting_value JSONB NOT NULL,
  description TEXT,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS update_system_settings_updated_at ON system_settings;
CREATE TRIGGER update_system_settings_updated_at
  BEFORE UPDATE ON system_settings
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

INSERT INTO system_settings (setting_key, setting_value, description)
VALUES (
  'automated_crossref_enabled',
  'true'::jsonb,
  'Controls whether automated Crossref DOI allocation, deposit queuing, and background submission/verification are enabled.'
)
ON CONFLICT (setting_key) DO NOTHING;
