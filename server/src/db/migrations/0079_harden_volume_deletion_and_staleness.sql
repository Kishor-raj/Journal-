-- 0079_harden_volume_deletion_and_staleness.sql
-- Tracks deleted source manuscripts on historical volume snapshots and enforces
-- that new volume article manifest rows only reference live published manuscripts.

ALTER TABLE journal_volume_book_articles
  ADD COLUMN IF NOT EXISTS source_manuscript_deleted BOOLEAN NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION validate_volume_book_article_membership()
RETURNS TRIGGER AS $$
DECLARE
  book_year INTEGER;
  book_vol INTEGER;
  pub_year INTEGER;
  pub_vol INTEGER;
  pub_ms_id UUID;
  ms_status TEXT;
BEGIN
  SELECT publication_year, volume INTO book_year, book_vol
  FROM journal_volume_books
  WHERE id = NEW.volume_book_id;

  IF book_year IS NULL THEN
    RAISE EXCEPTION 'Referenced volume book % does not exist', NEW.volume_book_id;
  END IF;

  IF NEW.publication_year <> book_year OR NEW.volume <> book_vol THEN
    RAISE EXCEPTION 'Snapshot year/volume (% / %) does not match volume book (% / %)',
      NEW.publication_year, NEW.volume, book_year, book_vol;
  END IF;

  IF NEW.publication_id IS NULL OR NEW.manuscript_id IS NULL THEN
    RAISE EXCEPTION 'Volume book article manifest requires non-null publication_id and manuscript_id';
  END IF;

  IF NEW.source_manuscript_deleted THEN
    RAISE EXCEPTION 'Cannot include deleted manuscript % in a volume book snapshot', NEW.manuscript_id;
  END IF;

  SELECT p.publication_year, p.volume, p.manuscript_id, m.current_status
    INTO pub_year, pub_vol, pub_ms_id, ms_status
  FROM publications p
  JOIN manuscripts m ON m.id = p.manuscript_id
  WHERE p.id = NEW.publication_id;

  IF pub_year IS NULL THEN
    RAISE EXCEPTION 'Referenced publication % does not exist', NEW.publication_id;
  END IF;

  IF pub_ms_id <> NEW.manuscript_id THEN
    RAISE EXCEPTION 'Publication % belongs to manuscript %, not %',
      NEW.publication_id, pub_ms_id, NEW.manuscript_id;
  END IF;

  IF ms_status <> 'published' THEN
    RAISE EXCEPTION 'Manuscript % must have published status to be included in a volume book (got %)',
      NEW.manuscript_id, ms_status;
  END IF;

  IF pub_year <> book_year OR pub_vol <> book_vol THEN
    RAISE EXCEPTION 'Publication % (% / %) does not belong to volume book (% / %)',
      NEW.publication_id, pub_year, pub_vol, book_year, book_vol;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
