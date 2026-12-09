-- 0078_create_volume_books.sql
-- Adds versioned volume-book generation, article pagination snapshots, and draft ordering tables.

CREATE TABLE IF NOT EXISTS journal_volume_books (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  publication_year INTEGER NOT NULL CHECK (publication_year >= 1900 AND publication_year <= 2200),
  volume INTEGER NOT NULL CHECK (volume >= 1),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  status VARCHAR(30) NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'generating', 'ready', 'published', 'failed', 'superseded')),
  is_current BOOLEAN NOT NULL DEFAULT false,
  title TEXT,
  storage_provider VARCHAR(30) NOT NULL DEFAULT 'cloudinary',
  public_id TEXT,
  resource_type VARCHAR(20),
  format VARCHAR(20),
  file_size_bytes BIGINT,
  sha256_checksum CHAR(64),
  total_articles INTEGER NOT NULL DEFAULT 0 CHECK (total_articles >= 0),
  total_article_pages INTEGER NOT NULL DEFAULT 0 CHECK (total_article_pages >= 0),
  front_matter_pages INTEGER NOT NULL DEFAULT 0 CHECK (front_matter_pages >= 0),
  total_book_pages INTEGER NOT NULL DEFAULT 0 CHECK (total_book_pages >= 0),
  article_pdf_sync_status VARCHAR(30) NOT NULL DEFAULT 'not_started'
    CHECK (article_pdf_sync_status IN ('not_started', 'syncing', 'completed', 'partial', 'failed')),
  article_pdf_sync_error TEXT,
  error_message TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  published_by UUID REFERENCES users(id) ON DELETE SET NULL,
  generated_at TIMESTAMPTZ,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_journal_volume_books_year_vol_ver UNIQUE (publication_year, volume, version),
  CONSTRAINT chk_journal_volume_books_current_published CHECK (NOT is_current OR status = 'published')
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_journal_volume_books_one_current
  ON journal_volume_books(publication_year, volume)
  WHERE is_current = true;

CREATE INDEX IF NOT EXISTS idx_journal_volume_books_year_vol_status
  ON journal_volume_books(publication_year, volume, status);

CREATE INDEX IF NOT EXISTS idx_journal_volume_books_public_current
  ON journal_volume_books(is_current, status, publication_year DESC, volume DESC);

DROP TRIGGER IF EXISTS update_journal_volume_books_updated_at ON journal_volume_books;
CREATE TRIGGER update_journal_volume_books_updated_at
  BEFORE UPDATE ON journal_volume_books
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TABLE IF NOT EXISTS journal_volume_book_articles (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  volume_book_id UUID NOT NULL REFERENCES journal_volume_books(id) ON DELETE CASCADE,
  publication_id UUID REFERENCES publications(id) ON DELETE SET NULL,
  manuscript_id UUID REFERENCES manuscripts(id) ON DELETE SET NULL,
  publication_year INTEGER NOT NULL CHECK (publication_year >= 1900 AND publication_year <= 2200),
  volume INTEGER NOT NULL CHECK (volume >= 1),
  issue INTEGER NOT NULL CHECK (issue >= 1),
  article_order INTEGER NOT NULL CHECK (article_order >= 1),
  start_page INTEGER NOT NULL CHECK (start_page >= 1),
  end_page INTEGER NOT NULL CHECK (end_page >= start_page),
  page_count INTEGER NOT NULL CHECK (page_count >= 1 AND page_count = end_page - start_page + 1),
  source_file_id UUID REFERENCES manuscript_files(id) ON DELETE SET NULL,
  source_public_id TEXT,
  source_sha256 CHAR(64),
  individual_pdf_status VARCHAR(30) NOT NULL DEFAULT 'pending'
    CHECK (individual_pdf_status IN ('pending', 'updated', 'failed')),
  individual_pdf_error TEXT,
  individual_pdf_updated_at TIMESTAMPTZ,
  article_title TEXT NOT NULL,
  submission_number TEXT,
  doi TEXT,
  authors_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_volume_book_articles_pub UNIQUE (volume_book_id, publication_id),
  CONSTRAINT uq_volume_book_articles_ms UNIQUE (volume_book_id, manuscript_id),
  CONSTRAINT uq_volume_book_articles_order UNIQUE (volume_book_id, article_order)
);

CREATE INDEX IF NOT EXISTS idx_volume_book_articles_book_order
  ON journal_volume_book_articles(volume_book_id, article_order);

CREATE INDEX IF NOT EXISTS idx_volume_book_articles_publication
  ON journal_volume_book_articles(publication_id);

CREATE INDEX IF NOT EXISTS idx_volume_book_articles_manuscript
  ON journal_volume_book_articles(manuscript_id);

DROP TRIGGER IF EXISTS update_journal_volume_book_articles_updated_at ON journal_volume_book_articles;
CREATE TRIGGER update_journal_volume_book_articles_updated_at
  BEFORE UPDATE ON journal_volume_book_articles
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- Enforce that every snapshot article added belongs to the exact same (publication_year, volume)
-- as both its parent journal_volume_books record and its publications row.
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

DROP TRIGGER IF EXISTS trg_validate_volume_book_article_membership ON journal_volume_book_articles;
CREATE TRIGGER trg_validate_volume_book_article_membership
  BEFORE INSERT ON journal_volume_book_articles
  FOR EACH ROW EXECUTE FUNCTION validate_volume_book_article_membership();

-- Stores editor-approved draft ordering for a (publication_year, volume) before generation/release.
CREATE TABLE IF NOT EXISTS journal_volume_draft_orders (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  publication_year INTEGER NOT NULL CHECK (publication_year >= 1900 AND publication_year <= 2200),
  volume INTEGER NOT NULL CHECK (volume >= 1),
  manuscript_id UUID NOT NULL REFERENCES manuscripts(id) ON DELETE CASCADE,
  article_order INTEGER NOT NULL CHECK (article_order >= 1),
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_volume_draft_orders_ms UNIQUE (publication_year, volume, manuscript_id),
  CONSTRAINT uq_volume_draft_orders_order UNIQUE (publication_year, volume, article_order)
);

CREATE INDEX IF NOT EXISTS idx_volume_draft_orders_year_vol
  ON journal_volume_draft_orders(publication_year, volume, article_order);

DROP TRIGGER IF EXISTS update_journal_volume_draft_orders_updated_at ON journal_volume_draft_orders;
CREATE TRIGGER update_journal_volume_draft_orders_updated_at
  BEFORE UPDATE ON journal_volume_draft_orders
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
