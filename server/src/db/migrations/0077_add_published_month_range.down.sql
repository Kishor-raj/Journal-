-- 0077_add_published_month_range.down.sql
ALTER TABLE publications
  DROP COLUMN IF EXISTS published_month_from,
  DROP COLUMN IF EXISTS published_month_to;
