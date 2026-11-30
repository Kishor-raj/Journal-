-- 0076_create_system_settings.down.sql
DROP TRIGGER IF EXISTS update_system_settings_updated_at ON system_settings;
DROP TABLE IF EXISTS system_settings;
