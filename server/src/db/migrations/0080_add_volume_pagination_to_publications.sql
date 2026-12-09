-- 0080_add_volume_pagination_to_publications.sql
-- Stores authoritative Volume Pagination synced from the latest published journal_volume_books version
-- directly on individual publications records for consistent PDF, API, and Archives synchronization.

ALTER TABLE publications
  ADD COLUMN IF NOT EXISTS volume_start_page INTEGER,
  ADD COLUMN IF NOT EXISTS volume_end_page INTEGER,
  ADD COLUMN IF NOT EXISTS volume_book_id UUID REFERENCES journal_volume_books(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_publications_volume_page_range'
  ) THEN
    ALTER TABLE publications
      ADD CONSTRAINT chk_publications_volume_page_range CHECK (
        (volume_start_page IS NULL AND volume_end_page IS NULL)
        OR (volume_start_page >= 1 AND volume_end_page >= volume_start_page)
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_publications_volume_book
  ON publications(volume_book_id);

-- Backfill existing published articles from currently published (is_current = true) volume books
UPDATE publications p
SET volume_start_page = jvba.start_page,
    volume_end_page = jvba.end_page,
    volume_book_id = jvb.id
FROM journal_volume_book_articles jvba
JOIN journal_volume_books jvb ON jvb.id = jvba.volume_book_id
WHERE jvb.is_current = true
  AND jvb.status = 'published'
  AND jvba.manuscript_id = p.manuscript_id
  AND jvba.publication_year = p.publication_year
  AND jvba.volume = p.volume;
