-- 0079_harden_volume_deletion_and_staleness.down.sql

CREATE OR REPLACE FUNCTION validate_volume_book_article_membership()
RETURNS TRIGGER AS $$
DECLARE
  book_year INTEGER;
  book_vol INTEGER;
  pub_year INTEGER;
  pub_vol INTEGER;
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

  IF NEW.publication_id IS NOT NULL THEN
    SELECT publication_year, volume INTO pub_year, pub_vol
    FROM publications
    WHERE id = NEW.publication_id;

    IF pub_year IS NULL THEN
      RAISE EXCEPTION 'Referenced publication % does not exist', NEW.publication_id;
    END IF;

    IF pub_year <> book_year OR pub_vol <> book_vol THEN
      RAISE EXCEPTION 'Publication % (% / %) does not belong to volume book (% / %)',
        NEW.publication_id, pub_year, pub_vol, book_year, book_vol;
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

ALTER TABLE journal_volume_book_articles
  DROP COLUMN IF EXISTS source_manuscript_deleted;
