import pool from '../../config/db.js'
import cloudinary from '../../config/cloudinary.js'
import { buildCanonicalDoiUrl } from '../publications/doi.service.js'
import { formatVolumePaginationLabel } from '../publications/volume-pagination.utils.js'
import { getVolumeBookDownloadUrl, getVolumeBookViewUrl } from '../publications/volume-book.storage.js'

function buildFileUrls(file) {
  if (!file || !file.public_id) return null

  // Strict PDF-only enforcement for public delivery
  const format = (file.format || '').toLowerCase()
  const mime = (file.mime_type || '').toLowerCase()
  const filename = (file.original_filename || '').toLowerCase()
  const isPdf = format === 'pdf' || mime === 'application/pdf' || filename.endsWith('.pdf')
  if (!isPdf) return null

  const resourceType = file.resource_type || 'raw'
  const options = { resource_type: resourceType, secure: true }
  if (resourceType !== 'raw' && file.format) options.format = file.format

  return {
    id: file.id,
    original_filename: file.original_filename,
    format: file.format,
    mime_type: file.mime_type,
    download_url: cloudinary.url(file.public_id, { ...options, flags: 'attachment' }),
    view_url: cloudinary.url(file.public_id, options),
  }
}

function buildVolumeBookInfo(row) {
  if (!row || !row.vb_id || !row.vb_public_id) return null
  return {
    id: row.vb_id,
    publication_year: Number(row.vb_publication_year),
    volume: Number(row.vb_volume),
    version: Number(row.vb_version),
    status: 'published',
    total_articles: Number(row.vb_total_articles || 0),
    total_article_pages: Number(row.vb_total_article_pages || 0),
    front_matter_pages: Number(row.vb_front_matter_pages || 0),
    total_book_pages: Number(row.vb_total_book_pages || 0),
    published_at: row.vb_published_at || null,
    download_url: getVolumeBookDownloadUrl(row.vb_public_id, row.vb_resource_type || 'raw'),
    view_url: getVolumeBookViewUrl(row.vb_public_id, row.vb_resource_type || 'raw'),
  }
}

function formatPublicArticleRow(r) {
  const fileInfo = buildFileUrls(r.primary_file)
  const startPage = r.volume_start_page ? Number(r.volume_start_page) : null
  const endPage = r.volume_end_page ? Number(r.volume_end_page) : null
  const paginationLabel = formatVolumePaginationLabel(startPage, endPage)
  const volumeBook = buildVolumeBookInfo(r)

  const cleaned = { ...r }
  delete cleaned.vb_id
  delete cleaned.vb_publication_year
  delete cleaned.vb_volume
  delete cleaned.vb_version
  delete cleaned.vb_public_id
  delete cleaned.vb_resource_type
  delete cleaned.vb_total_articles
  delete cleaned.vb_total_article_pages
  delete cleaned.vb_front_matter_pages
  delete cleaned.vb_total_book_pages
  delete cleaned.vb_published_at

  return {
    ...cleaned,
    volume_start_page: paginationLabel ? startPage : null,
    volume_end_page: paginationLabel ? endPage : null,
    volume_pagination_label: paginationLabel,
    volume_book: volumeBook,
    doi_url: r.doi ? buildCanonicalDoiUrl(r.doi) : null,
    file_url: fileInfo?.download_url || null,
    download_url: fileInfo?.download_url || null,
    view_url: fileInfo?.view_url || null,
    original_filename: fileInfo?.original_filename || null,
  }
}

/**
 * Returns all published manuscripts with their authors and primary file download links, ordered newest first.
 */
export async function getPublishedArticles() {
  const { rows } = await pool.query(`
    SELECT
      m.id,
      m.title,
      m.abstract,
      m.keywords,
      m.submission_number,
      m.submitted_at,
      m.updated_at,
      COALESCE(p.published_at, m.updated_at) AS published_at,
      p.volume,
      p.issue,
      p.publication_year,
      p.published_month_from,
      p.published_month_to,
      CASE WHEN jvb.id IS NOT NULL AND jvba.id IS NOT NULL THEN jvba.start_page ELSE NULL END AS volume_start_page,
      CASE WHEN jvb.id IS NOT NULL AND jvba.id IS NOT NULL THEN (jvba.start_page + jvba.page_count - 1) ELSE NULL END AS volume_end_page,
      jvb.id AS vb_id,
      jvb.publication_year AS vb_publication_year,
      jvb.volume AS vb_volume,
      jvb.version AS vb_version,
      jvb.public_id AS vb_public_id,
      jvb.resource_type AS vb_resource_type,
      jvb.total_articles AS vb_total_articles,
      jvb.total_article_pages AS vb_total_article_pages,
      jvb.front_matter_pages AS vb_front_matter_pages,
      jvb.total_book_pages AS vb_total_book_pages,
      jvb.published_at AS vb_published_at,
      CASE
        WHEN p.doi_status = 'registered' AND p.doi_environment = 'production' THEN p.doi
        ELSE NULL
      END AS doi,
      p.article_url,
      COALESCE(c.name, 'Research Article') AS category,
      COALESCE(
        json_agg(
          json_build_object(
            'first_name', COALESCE(NULLIF(TRIM(u.first_name), ''), ma.first_name),
            'last_name',  COALESCE(NULLIF(TRIM(u.last_name), ''), ma.last_name),
            'is_corresponding', ma.is_corresponding
          ) ORDER BY ma.author_order
        ) FILTER (WHERE ma.id IS NOT NULL),
        '[]'
      ) AS authors,
      (
        SELECT json_build_object(
          'id', mf.id,
          'original_filename', mf.original_filename,
          'public_id', mf.public_id,
          'resource_type', mf.resource_type,
          'format', mf.format,
          'mime_type', mf.mime_type
        )
        FROM manuscript_files mf
        WHERE mf.manuscript_id = m.id
          AND (
            mf.id = p.document_file_id
            OR (
              mf.file_type = 'published_manuscript'
              AND (LOWER(mf.format) = 'pdf' OR mf.mime_type = 'application/pdf' OR LOWER(mf.original_filename) LIKE '%.pdf')
            )
          )
          AND mf.is_accessible = true
        ORDER BY
          CASE WHEN mf.id = p.document_file_id THEN 0 ELSE 1 END ASC,
          mf.uploaded_at DESC
        LIMIT 1
      ) AS primary_file
    FROM manuscripts m
    LEFT JOIN categories c ON c.id = m.category_id
    LEFT JOIN manuscript_authors ma ON ma.manuscript_id = m.id
    LEFT JOIN users u ON u.id = ma.user_id
    LEFT JOIN publications p ON p.manuscript_id = m.id
    LEFT JOIN journal_volume_books jvb
      ON jvb.publication_year = p.publication_year
      AND jvb.volume = p.volume
      AND jvb.is_current = true
      AND jvb.status = 'published'
    LEFT JOIN journal_volume_book_articles jvba
      ON jvba.volume_book_id = jvb.id
      AND COALESCE(jvba.source_manuscript_deleted, false) = false
      AND (
        (jvba.publication_id = p.id AND (jvba.manuscript_id IS NULL OR jvba.manuscript_id = m.id))
        OR (jvba.publication_id IS NULL AND jvba.manuscript_id = m.id)
      )
      AND (jvba.issue IS NULL OR p.issue IS NULL OR jvba.issue = p.issue)
    WHERE m.current_status = 'published'
    GROUP BY m.id, c.name, p.published_at, p.volume, p.issue, p.publication_year, p.published_month_from, p.published_month_to, p.doi, p.doi_status, p.doi_environment, p.article_url, p.document_file_id, p.volume_start_page, p.volume_end_page,
             jvba.id, jvba.start_page, jvba.end_page, jvba.page_count, jvb.id, jvb.publication_year, jvb.volume, jvb.version, jvb.public_id, jvb.resource_type, jvb.total_articles, jvb.total_article_pages, jvb.front_matter_pages, jvb.total_book_pages, jvb.published_at
    ORDER BY COALESCE(p.published_at, m.updated_at) DESC
  `)

  return rows.map(formatPublicArticleRow)
}

/**
 * Returns a single published manuscript by ID with authors and primary file download links.
 */
export async function getPublishedArticleById(id) {
  const { rows } = await pool.query(`
    SELECT
      m.id,
      m.title,
      m.abstract,
      m.keywords,
      m.submission_number,
      m.submitted_at,
      m.updated_at,
      COALESCE(p.published_at, m.updated_at) AS published_at,
      p.volume,
      p.issue,
      p.publication_year,
      p.published_month_from,
      p.published_month_to,
      CASE WHEN jvb.id IS NOT NULL AND jvba.id IS NOT NULL THEN jvba.start_page ELSE NULL END AS volume_start_page,
      CASE WHEN jvb.id IS NOT NULL AND jvba.id IS NOT NULL THEN (jvba.start_page + jvba.page_count - 1) ELSE NULL END AS volume_end_page,
      jvb.id AS vb_id,
      jvb.publication_year AS vb_publication_year,
      jvb.volume AS vb_volume,
      jvb.version AS vb_version,
      jvb.public_id AS vb_public_id,
      jvb.resource_type AS vb_resource_type,
      jvb.total_articles AS vb_total_articles,
      jvb.total_article_pages AS vb_total_article_pages,
      jvb.front_matter_pages AS vb_front_matter_pages,
      jvb.total_book_pages AS vb_total_book_pages,
      jvb.published_at AS vb_published_at,
      CASE
        WHEN p.doi_status = 'registered' AND p.doi_environment = 'production' THEN p.doi
        ELSE NULL
      END AS doi,
      p.article_url,
      COALESCE(c.name, 'Research Article') AS category,
      COALESCE(
        json_agg(
          json_build_object(
            'first_name', COALESCE(NULLIF(TRIM(u.first_name), ''), ma.first_name),
            'last_name',  COALESCE(NULLIF(TRIM(u.last_name), ''), ma.last_name),
            'is_corresponding', ma.is_corresponding
          ) ORDER BY ma.author_order
        ) FILTER (WHERE ma.id IS NOT NULL),
        '[]'
      ) AS authors,
      (
        SELECT json_build_object(
          'id', mf.id,
          'original_filename', mf.original_filename,
          'public_id', mf.public_id,
          'resource_type', mf.resource_type,
          'format', mf.format,
          'mime_type', mf.mime_type
        )
        FROM manuscript_files mf
        WHERE mf.manuscript_id = m.id
          AND (
            mf.id = p.document_file_id
            OR (
              mf.file_type = 'published_manuscript'
              AND (LOWER(mf.format) = 'pdf' OR mf.mime_type = 'application/pdf' OR LOWER(mf.original_filename) LIKE '%.pdf')
            )
          )
          AND mf.is_accessible = true
        ORDER BY
          CASE WHEN mf.id = p.document_file_id THEN 0 ELSE 1 END ASC,
          mf.uploaded_at DESC
        LIMIT 1
      ) AS primary_file
    FROM manuscripts m
    LEFT JOIN categories c ON c.id = m.category_id
    LEFT JOIN manuscript_authors ma ON ma.manuscript_id = m.id
    LEFT JOIN users u ON u.id = ma.user_id
    LEFT JOIN publications p ON p.manuscript_id = m.id
    LEFT JOIN journal_volume_books jvb
      ON jvb.publication_year = p.publication_year
      AND jvb.volume = p.volume
      AND jvb.is_current = true
      AND jvb.status = 'published'
    LEFT JOIN journal_volume_book_articles jvba
      ON jvba.volume_book_id = jvb.id
      AND COALESCE(jvba.source_manuscript_deleted, false) = false
      AND (
        (jvba.publication_id = p.id AND (jvba.manuscript_id IS NULL OR jvba.manuscript_id = m.id))
        OR (jvba.publication_id IS NULL AND jvba.manuscript_id = m.id)
      )
      AND (jvba.issue IS NULL OR p.issue IS NULL OR jvba.issue = p.issue)
    WHERE m.id = $1 AND m.current_status = 'published'
    GROUP BY m.id, c.name, p.published_at, p.volume, p.issue, p.publication_year, p.published_month_from, p.published_month_to, p.doi, p.doi_status, p.doi_environment, p.article_url, p.document_file_id, p.volume_start_page, p.volume_end_page,
             jvba.id, jvba.start_page, jvba.end_page, jvba.page_count, jvb.id, jvb.publication_year, jvb.volume, jvb.version, jvb.public_id, jvb.resource_type, jvb.total_articles, jvb.total_article_pages, jvb.front_matter_pages, jvb.total_book_pages, jvb.published_at
  `, [id])

  if (!rows.length) return null
  return formatPublicArticleRow(rows[0])
}

/**
 * Returns the most recently published manuscripts (limited to `limit`).
 * Used for the home-page featured section.
 */
export async function getFeaturedArticles(limit = 6) {
  const { rows } = await pool.query(`
    SELECT
      m.id,
      m.title,
      m.abstract,
      m.keywords,
      m.submission_number,
      m.updated_at,
      COALESCE(p.published_at, m.updated_at) AS published_at,
      p.volume,
      p.issue,
      p.publication_year,
      p.published_month_from,
      p.published_month_to,
      CASE WHEN jvb.id IS NOT NULL AND jvba.id IS NOT NULL THEN jvba.start_page ELSE NULL END AS volume_start_page,
      CASE WHEN jvb.id IS NOT NULL AND jvba.id IS NOT NULL THEN (jvba.start_page + jvba.page_count - 1) ELSE NULL END AS volume_end_page,
      CASE
        WHEN p.doi_status = 'registered' AND p.doi_environment = 'production' THEN p.doi
        ELSE NULL
      END AS doi,
      p.article_url,
      COALESCE(c.name, 'Research Article') AS category,
      COALESCE(
        json_agg(
          json_build_object(
            'first_name', COALESCE(NULLIF(TRIM(u.first_name), ''), ma.first_name),
            'last_name',  COALESCE(NULLIF(TRIM(u.last_name), ''), ma.last_name),
            'is_corresponding', ma.is_corresponding
          ) ORDER BY ma.author_order
        ) FILTER (WHERE ma.id IS NOT NULL),
        '[]'
      ) AS authors,
      (
        SELECT json_build_object(
          'id', mf.id,
          'original_filename', mf.original_filename,
          'public_id', mf.public_id,
          'resource_type', mf.resource_type,
          'format', mf.format,
          'mime_type', mf.mime_type
        )
        FROM manuscript_files mf
        WHERE mf.manuscript_id = m.id
          AND (
            mf.id = p.document_file_id
            OR (
              mf.file_type = 'published_manuscript'
              AND (LOWER(mf.format) = 'pdf' OR mf.mime_type = 'application/pdf' OR LOWER(mf.original_filename) LIKE '%.pdf')
            )
          )
          AND mf.is_accessible = true
        ORDER BY
          CASE WHEN mf.id = p.document_file_id THEN 0 ELSE 1 END ASC,
          mf.uploaded_at DESC
        LIMIT 1
      ) AS primary_file
    FROM manuscripts m
    LEFT JOIN categories c ON c.id = m.category_id
    LEFT JOIN manuscript_authors ma ON ma.manuscript_id = m.id
    LEFT JOIN users u ON u.id = ma.user_id
    LEFT JOIN publications p ON p.manuscript_id = m.id
    LEFT JOIN journal_volume_books jvb
      ON jvb.publication_year = p.publication_year
      AND jvb.volume = p.volume
      AND jvb.is_current = true
      AND jvb.status = 'published'
    LEFT JOIN journal_volume_book_articles jvba
      ON jvba.volume_book_id = jvb.id
      AND COALESCE(jvba.source_manuscript_deleted, false) = false
      AND (
        (jvba.publication_id = p.id AND (jvba.manuscript_id IS NULL OR jvba.manuscript_id = m.id))
        OR (jvba.publication_id IS NULL AND jvba.manuscript_id = m.id)
      )
      AND (jvba.issue IS NULL OR p.issue IS NULL OR jvba.issue = p.issue)
    WHERE m.current_status = 'published'
    GROUP BY m.id, c.name, p.published_at, p.volume, p.issue, p.publication_year, p.published_month_from, p.published_month_to, p.doi, p.doi_status, p.doi_environment, p.article_url, p.document_file_id, p.volume_start_page, p.volume_end_page, jvb.id, jvba.id, jvba.start_page, jvba.end_page, jvba.page_count
    ORDER BY COALESCE(p.published_at, m.updated_at) DESC
    LIMIT $1
  `, [limit])

  return rows.map(r => {
    const fileInfo = buildFileUrls(r.primary_file)
    const startPage = r.volume_start_page ? Number(r.volume_start_page) : null
    const endPage = r.volume_end_page ? Number(r.volume_end_page) : null
    const paginationLabel = formatVolumePaginationLabel(startPage, endPage)
    return {
      ...r,
      volume_start_page: paginationLabel ? startPage : null,
      volume_end_page: paginationLabel ? endPage : null,
      volume_pagination_label: paginationLabel,
      doi_url: r.doi ? buildCanonicalDoiUrl(r.doi) : null,
      file_url: fileInfo?.download_url || null,
      download_url: fileInfo?.download_url || null,
      view_url: fileInfo?.view_url || null,
      original_filename: fileInfo?.original_filename || null,
    }
  })
}

/**
 * Returns only the authors for one published article. Profile fields are
 * joined from the registered user when available, with manuscript snapshots
 * as a safe historical fallback.
 */
export async function getPublishedArticleAuthors(manuscriptId) {
  const { rows } = await pool.query(`
    SELECT
      ma.id,
      ma.user_id,
      ma.author_order,
      ma.is_corresponding,
      COALESCE(u.first_name, ma.first_name) AS first_name,
      COALESCE(u.last_name, ma.last_name) AS last_name,
      COALESCE(u.email, ma.email) AS email,
      COALESCE(u.institution, ma.institution) AS institution,
      COALESCE(u.college, ma.college) AS college,
      COALESCE(u.department, ma.department) AS department,
      COALESCE(u.state, ma.state) AS state,
      COALESCE(u.country, ma.country) AS country,
      COALESCE(u.course, ma.course) AS course,
      COALESCE(u.orcid_id, ma.orcid_id) AS orcid_id
    FROM manuscript_authors ma
    JOIN manuscripts m ON m.id = ma.manuscript_id
    LEFT JOIN users u ON u.id = ma.user_id
    WHERE ma.manuscript_id = $1
      AND m.current_status = 'published'
    ORDER BY ma.author_order
  `, [manuscriptId])

  return rows
}
