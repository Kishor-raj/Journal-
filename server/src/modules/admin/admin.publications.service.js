import pool from '../../config/db.js'
import { AppError } from '../../shared/errors/AppError.js'
import { destroyCloudinaryAsset } from '../manuscripts/files.service.js'
import { buildCanonicalDoiUrl } from '../publications/doi.service.js'
import {
  getPublishedManuscriptDownloadUrl,
  getPublishedManuscriptViewUrl,
} from '../publications/published-manuscript.storage.js'

/**
 * Lists published manuscripts across the journal with metadata, authors, DOI, and PDF URLs.
 */
export async function listPublishedDocuments({ page = 1, limit = 20, search = '', year = '', volume = '' } = {}) {
  const perPage = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100)
  const currentPage = Math.max(parseInt(page, 10) || 1, 1)
  const offset = (currentPage - 1) * perPage

  const conditions = [`m.current_status = 'published'`]
  const params = []

  if (search && String(search).trim()) {
    params.push(`%${String(search).trim()}%`)
    const idx = params.length
    conditions.push(`(
      m.title ILIKE $${idx}
      OR m.submission_number ILIKE $${idx}
      OR p.doi ILIKE $${idx}
      OR u.display_name ILIKE $${idx}
      OR u.email ILIKE $${idx}
      OR EXISTS (
        SELECT 1 FROM manuscript_authors ma2
        WHERE ma2.manuscript_id = m.id
          AND (ma2.first_name ILIKE $${idx} OR ma2.last_name ILIKE $${idx} OR ma2.email ILIKE $${idx})
      )
    )`)
  }

  if (year !== '' && year !== undefined && year !== null && year !== 'all') {
    const parsedYear = parseInt(year, 10)
    if (!Number.isNaN(parsedYear)) {
      params.push(parsedYear)
      conditions.push(`p.publication_year = $${params.length}`)
    }
  }

  if (volume !== '' && volume !== undefined && volume !== null && volume !== 'all') {
    const parsedVolume = parseInt(volume, 10)
    if (!Number.isNaN(parsedVolume)) {
      params.push(parsedVolume)
      conditions.push(`p.volume = $${params.length}`)
    }
  }

  const whereClause = `WHERE ${conditions.join(' AND ')}`

  const countResult = await pool.query(
    `SELECT COUNT(DISTINCT m.id)::int AS total
     FROM manuscripts m
     LEFT JOIN users u ON u.id = m.submitted_by
     LEFT JOIN publications p ON p.manuscript_id = m.id
     ${whereClause}`,
    params
  )

  const listParams = [...params, perPage, offset]
  const limitParam = `$${listParams.length - 1}`
  const offsetParam = `$${listParams.length}`

  const result = await pool.query(
    `SELECT
       m.id,
       m.title,
       m.abstract,
       m.submission_number,
       m.current_status,
       m.submitted_at,
       m.updated_at,
       COALESCE(c.name, 'Research Article') AS category,
       COALESCE(u.display_name, NULLIF(TRIM(CONCAT(u.first_name, ' ', u.last_name)), ''), u.email) AS primary_author,
       u.email AS author_email,
       p.id AS publication_id,
       p.volume,
       p.issue,
       p.publication_year,
       p.published_month_from,
       p.published_month_to,
       COALESCE(p.published_at, m.updated_at) AS published_at,
       p.doi,
       p.doi_status,
       p.doi_environment,
       p.article_url,
       p.document_status,
       p.document_error,
       p.document_generated_at,
       mf.id AS document_file_id,
       mf.public_id AS document_public_id,
       mf.original_filename AS document_filename,
       mf.file_size_bytes AS document_file_size_bytes,
       COALESCE(
         (
           SELECT json_agg(
             json_build_object(
               'id', ma.id,
               'first_name', COALESCE(NULLIF(TRIM(au.first_name), ''), ma.first_name),
               'last_name', COALESCE(NULLIF(TRIM(au.last_name), ''), ma.last_name),
               'is_corresponding', ma.is_corresponding
             )
             ORDER BY ma.author_order
           )
           FROM manuscript_authors ma
           LEFT JOIN users au ON au.id = ma.user_id
           WHERE ma.manuscript_id = m.id
         ),
         '[]'
       ) AS authors
     FROM manuscripts m
     LEFT JOIN categories c ON c.id = m.category_id
     LEFT JOIN users u ON u.id = m.submitted_by
     LEFT JOIN publications p ON p.manuscript_id = m.id
     LEFT JOIN LATERAL (
       SELECT mf_inner.id, mf_inner.public_id, mf_inner.original_filename, mf_inner.file_size_bytes
       FROM manuscript_files mf_inner
       WHERE mf_inner.manuscript_id = m.id
         AND (
           mf_inner.id = p.document_file_id
           OR (
             mf_inner.file_type = 'published_manuscript'
             AND mf_inner.is_accessible = true
             AND (
               LOWER(mf_inner.format) = 'pdf'
               OR mf_inner.mime_type = 'application/pdf'
               OR LOWER(mf_inner.original_filename) LIKE '%.pdf'
             )
           )
         )
       ORDER BY
         CASE WHEN mf_inner.id = p.document_file_id THEN 0 ELSE 1 END ASC,
         mf_inner.uploaded_at DESC
       LIMIT 1
     ) mf ON true
     ${whereClause}
     ORDER BY COALESCE(p.published_at, m.updated_at) DESC
     LIMIT ${limitParam} OFFSET ${offsetParam}`,
    listParams
  )

  const documents = result.rows.map((row) => ({
    ...row,
    doi_url: row.doi ? buildCanonicalDoiUrl(row.doi) : null,
    view_url: row.document_public_id ? getPublishedManuscriptViewUrl(row.document_public_id) : null,
    download_url: row.document_public_id ? getPublishedManuscriptDownloadUrl(row.document_public_id) : null,
  }))

  const total = countResult.rows[0]?.total || 0
  return {
    documents,
    total,
    page: currentPage,
    limit: perPage,
    pages: Math.max(1, Math.ceil(total / perPage)),
  }
}

/**
 * Permanently deletes a published document and all associated publication,
 * Crossref job, certificate, manuscript, and storage records across the journal site.
 */
export async function deletePublishedDocument(manuscriptId, adminUserId, { ip } = {}) {
  const client = await pool.connect()
  let deletedMeta = null
  const cloudinaryAssets = []

  try {
    await client.query('BEGIN')

    const msResult = await client.query(
      `SELECT id, title, submission_number, current_status
       FROM manuscripts
       WHERE id = $1
       FOR UPDATE`,
      [manuscriptId]
    )

    if (msResult.rows.length === 0) {
      throw new AppError('Published document not found', 404)
    }

    const manuscript = msResult.rows[0]
    if (manuscript.current_status !== 'published') {
      throw new AppError('Only published documents can be deleted from this section', 400)
    }

    const pubResult = await client.query(
      `SELECT id, doi, volume, issue, publication_year
       FROM publications
       WHERE manuscript_id = $1
       FOR UPDATE`,
      [manuscriptId]
    )
    const publication = pubResult.rows[0] || null

    const filesResult = await client.query(
      `SELECT public_id, resource_type, format, mime_type
       FROM manuscript_files
       WHERE manuscript_id = $1 AND public_id IS NOT NULL`,
      [manuscriptId]
    )
    for (const f of filesResult.rows) {
      cloudinaryAssets.push(f)
    }

    const certFilesResult = await client.query(
      `SELECT cloudinary_public_id AS public_id
       FROM publication_certificates
       WHERE manuscript_id = $1 AND cloudinary_public_id IS NOT NULL`,
      [manuscriptId]
    )
    for (const c of certFilesResult.rows) {
      cloudinaryAssets.push({
        public_id: c.public_id,
        resource_type: 'raw',
        format: 'pdf',
        mime_type: 'application/pdf',
      })
    }

    // Preserve historical volume book snapshots & PDFs while explicitly flagging deleted membership
    // and removing any stale draft ordering entry for the deleted manuscript.
    if (publication) {
      await client.query(
        `UPDATE journal_volume_book_articles
         SET source_manuscript_deleted = true,
             updated_at = now()
         WHERE manuscript_id = $1 OR publication_id = $2`,
        [manuscriptId, publication.id]
      )
    } else {
      await client.query(
        `UPDATE journal_volume_book_articles
         SET source_manuscript_deleted = true,
             updated_at = now()
         WHERE manuscript_id = $1`,
        [manuscriptId]
      )
    }

    await client.query(
      `DELETE FROM journal_volume_draft_orders WHERE manuscript_id = $1`,
      [manuscriptId]
    )

    // Remove RESTRICT-constrained Crossref jobs and publication record before deleting manuscript
    if (publication) {
      await client.query(
        `DELETE FROM crossref_deposit_jobs
         WHERE manuscript_id = $1 OR publication_id = $2`,
        [manuscriptId, publication.id]
      )
      await client.query(
        `UPDATE publications SET document_file_id = NULL WHERE id = $1`,
        [publication.id]
      )
      await client.query(
        `DELETE FROM publications WHERE id = $1`,
        [publication.id]
      )
    } else {
      await client.query(
        `DELETE FROM crossref_deposit_jobs WHERE manuscript_id = $1`,
        [manuscriptId]
      )
    }

    await client.query(
      `DELETE FROM publication_certificates WHERE manuscript_id = $1`,
      [manuscriptId]
    )

    await client.query(
      `UPDATE email_notifications
       SET status = 'cancelled',
           last_error = 'published document deleted by admin',
           updated_at = now()
       WHERE manuscript_id = $1
         AND status IN ('queued', 'retrying', 'sending')`,
      [manuscriptId]
    )

    await client.query(
      `UPDATE manuscripts SET current_version_id = NULL WHERE id = $1`,
      [manuscriptId]
    )

    await client.query(
      `DELETE FROM manuscripts WHERE id = $1`,
      [manuscriptId]
    )

    // Compact remaining article_order values in journal_volume_draft_orders so no gaps remain
    if (publication?.publication_year && publication?.volume) {
      await client.query(
        `UPDATE journal_volume_draft_orders
         SET article_order = article_order + 100000
         WHERE publication_year = $1 AND volume = $2`,
        [publication.publication_year, publication.volume]
      )
      await client.query(
        `WITH ranked AS (
           SELECT id, ROW_NUMBER() OVER (ORDER BY article_order ASC, created_at ASC) AS new_order
           FROM journal_volume_draft_orders
           WHERE publication_year = $1 AND volume = $2
         )
         UPDATE journal_volume_draft_orders o
         SET article_order = ranked.new_order
         FROM ranked
         WHERE o.id = ranked.id`,
        [publication.publication_year, publication.volume]
      )
    }

    deletedMeta = {
      manuscript_id: manuscript.id,
      submission_number: manuscript.submission_number,
      title: manuscript.title,
      publication_id: publication?.id || null,
      doi: publication?.doi || null,
      volume: publication?.volume || null,
      issue: publication?.issue || null,
      publication_year: publication?.publication_year || null,
    }

    await client.query(
      `INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, old_values, new_values, ip_address)
       VALUES ($1, 'published_document_deleted', 'manuscripts', $2, $3, $4, $5)`,
      [
        adminUserId,
        manuscriptId,
        JSON.stringify(deletedMeta),
        JSON.stringify({ deleted_from_site: true }),
        ip || null,
      ]
    )

    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }

  // Best-effort cleanup of stored PDF/source assets in Cloudinary after transaction commits
  if (cloudinaryAssets.length > 0) {
    await Promise.allSettled(cloudinaryAssets.map((asset) => destroyCloudinaryAsset(asset)))
  }

  return {
    success: true,
    message: 'Published document deleted from the journal site.',
    deleted: deletedMeta,
  }
}
