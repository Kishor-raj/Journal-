-- 0077_add_published_month_range.sql
-- Adds published_month_from and published_month_to to publications so editors can specify
-- a published month range (e.g. September to December) displayed on the public Archives page.

ALTER TABLE publications
  ADD COLUMN IF NOT EXISTS published_month_from VARCHAR(20),
  ADD COLUMN IF NOT EXISTS published_month_to VARCHAR(20);
