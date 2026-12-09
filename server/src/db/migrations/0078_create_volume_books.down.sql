-- 0078_create_volume_books.down.sql

DROP TABLE IF EXISTS journal_volume_draft_orders;
DROP TRIGGER IF EXISTS trg_validate_volume_book_article_membership ON journal_volume_book_articles;
DROP FUNCTION IF EXISTS validate_volume_book_article_membership();
DROP TABLE IF EXISTS journal_volume_book_articles;
DROP TABLE IF EXISTS journal_volume_books;
