-- 0080_add_volume_pagination_to_publications.down.sql

DROP INDEX IF EXISTS idx_publications_volume_book;

ALTER TABLE publications
  DROP CONSTRAINT IF EXISTS chk_publications_volume_page_range;

ALTER TABLE publications
  DROP COLUMN IF EXISTS volume_book_id,
  DROP COLUMN IF EXISTS volume_end_page,
  DROP COLUMN IF EXISTS volume_start_page;
