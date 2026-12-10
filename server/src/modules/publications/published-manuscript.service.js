import pool from '../../config/db.js'
import cloudinary from '../../config/cloudinary.js'
import { PDFDocument } from 'pdf-lib'
import { AppError } from '../../shared/errors/AppError.js'
import { buildCertificateNumber } from './publication.service.js'
import { convertDocxToPdf } from './document-converter.js'
import {
  renderBrandedManuscriptPdf,
  stampPublishedManuscriptHeadersAndOrcid,
  stampCrossrefLogoOnPage1,
} from './published-manuscript.renderer.js'
import { renderPublicationDocx, deriveCanonicalDoiUrl } from './publication-docx.renderer.js'
import { formatVolumePaginationLabel } from './volume-pagination.utils.js'
import {
  uploadPublishedManuscriptPdf,
  getPublishedManuscriptDownloadUrl,
  getPublishedManuscriptViewUrl,
} from './published-manuscript.storage.js'
import { destroyCloudinaryAsset } from '../manuscripts/files.service.js'
import { fetchUrlBufferWithRetry, withCloudinaryRetry } from './volume-book.storage.js'

async function writeWorkflowLog(client, { manuscriptId, eventName, status, payload, errorMessage }) {
  const query = `
    INSERT INTO workflow_logs (workflow_name, manuscript_id, event_name, source, status, payload, error_message)
    VALUES ('published_manuscript', $1, $2, 'generator', $3, $4, $5)
  `
  const target = client || pool
  await target.query(query, [
    manuscriptId,
    eventName,
    status,
    JSON.stringify(payload || {}),
    errorMessage || null,
  ])
}

/**
 * Resolves the official author-submitted source file for the accepted manuscript.
 * Rejects unsupported or missing files; never selects an existing published_manuscript.
 */
export async function resolveManuscriptSourceFile(manuscriptId, versionId = null) {
  const result = await pool.query(
    `SELECT mf.*
     FROM manuscript_files mf
     WHERE mf.manuscript_id = $1
       AND mf.file_type IN ('main_manuscript', 'manuscript')
       AND mf.is_accessible = true
     ORDER BY
       CASE WHEN $2::uuid IS NOT NULL AND mf.version_id = $2::uuid THEN 0 ELSE 1 END ASC,
       mf.uploaded_at DESC
     LIMIT 1`,
    [manuscriptId, versionId]
  )

  if (result.rows.length > 0) {
    return result.rows[0]
  }

  // Fallback: check any accessible file that is DOCX or PDF and NOT a published_manuscript
  const fallbackResult = await pool.query(
    `SELECT mf.*
     FROM manuscript_files mf
     WHERE mf.manuscript_id = $1
       AND mf.file_type != 'published_manuscript'
       AND mf.is_accessible = true
       AND (
         LOWER(mf.format) IN ('docx', 'doc', 'pdf')
         OR LOWER(mf.original_filename) LIKE '%.docx'
         OR LOWER(mf.original_filename) LIKE '%.doc'
         OR LOWER(mf.original_filename) LIKE '%.pdf'
       )
     ORDER BY
       CASE WHEN $2::uuid IS NOT NULL AND mf.version_id = $2::uuid THEN 0 ELSE 1 END ASC,
       mf.uploaded_at DESC
     LIMIT 1`,
    [manuscriptId, versionId]
  )

  return fallbackResult.rows[0] || null
}

/**
 * Downloads a source file buffer from Cloudinary or external URL.
 */
async function fetchSourceBuffer(file) {
  if (!file || !file.public_id) {
    throw new AppError('Source manuscript file has no storage public ID.', 400)
  }

  const resourceType = file.resource_type || 'raw'
  const downloadUrl = cloudinary.url(file.public_id, {
    resource_type: resourceType,
    secure: true,
  })

  if (!downloadUrl) {
    throw new AppError('Failed to generate download URL for source manuscript file.', 500)
  }

  return fetchUrlBufferWithRetry(downloadUrl, {
    label: `source document '${file.public_id}'`,
    timeoutMs: 20000,
    maxAttempts: 3,
  })
}

/**
 * Loads publication context, journal details, certificate number, and source file.
 */
export async function loadManuscriptPublicationContext(manuscriptId) {
  const manuscriptRes = await pool.query(
    `SELECT m.id, m.title, m.abstract, m.keywords, m.article_type, m.submission_number,
            m.current_status, m.current_version_id, m.submitted_at,
            m.conflict_of_interest, m.ethics_approval, m.funding, m.acknowledgements, m.data_availability,
            c.name AS category_name,
            c.name AS subject_category,
            j.id AS journal_id, j.name AS journal_name, j.short_name AS journal_short_name,
            j.publisher_name, j.issn_print, j.issn_online, j.website_url, j.logo_url
     FROM manuscripts m
     LEFT JOIN categories c ON c.id = m.category_id
     LEFT JOIN journals j ON j.id = m.journal_id
     WHERE m.id = $1`,
    [manuscriptId]
  )

  if (manuscriptRes.rows.length === 0) {
    throw new AppError('Manuscript not found.', 404)
  }

  const manuscript = manuscriptRes.rows[0]

  const pubRes = await pool.query(
    `SELECT * FROM publications WHERE manuscript_id = $1`,
    [manuscriptId]
  )

  const publication = pubRes.rows[0] || {
    volume: 1,
    issue: 1,
    publication_year: new Date().getFullYear(),
    document_status: 'pending',
  }

  // Load released volume-wide pagination range from the current published volume book, if any.
  // Verify manuscript is published, has a publications record, and matches the latest
  // published volume book for its (publication_year, volume, issue) using stable DB IDs.
  let activeVolPage = null
  if (manuscript.current_status === 'published' && publication.id) {
    const volPageRes = await pool
      .query(
        `SELECT jvba.start_page,
                jvba.end_page,
                jvba.page_count,
                jvba.volume_book_id,
                jvb.version AS volume_book_version
         FROM journal_volume_book_articles jvba
         JOIN journal_volume_books jvb ON jvb.id = jvba.volume_book_id
         WHERE jvb.publication_year = $3
           AND jvb.volume = $4
           AND jvb.is_current = true
           AND jvb.status = 'published'
           AND COALESCE(jvba.source_manuscript_deleted, false) = false
           AND (
             (jvba.publication_id = $2::uuid AND ($1::uuid IS NULL OR jvba.manuscript_id IS NULL OR jvba.manuscript_id = $1::uuid))
             OR (jvba.publication_id IS NULL AND jvba.manuscript_id = $1::uuid)
           )
           AND ($5::integer IS NULL OR jvba.issue IS NULL OR jvba.issue = $5::integer)
         ORDER BY jvb.version DESC, jvb.published_at DESC NULLS LAST, jvba.article_order ASC
         LIMIT 1`,
        [
          manuscriptId,
          publication.id,
          publication.publication_year,
          publication.volume,
          publication.issue ?? null,
        ]
      )
      .catch(() => ({ rows: [] }))

    activeVolPage = volPageRes?.rows?.[0] || null
  }

  const startPage = activeVolPage ? Number(activeVolPage.start_page) : null
  const manifestPageCount = activeVolPage ? Number(activeVolPage.page_count) : null
  const computedEnd =
    Number.isInteger(startPage) && startPage >= 1 && Number.isInteger(manifestPageCount) && manifestPageCount >= 1
      ? startPage + manifestPageCount - 1
      : (activeVolPage ? Number(activeVolPage.end_page) : null)

  if (
    Number.isInteger(startPage) &&
    startPage >= 1 &&
    Number.isInteger(computedEnd) &&
    computedEnd >= startPage
  ) {
    publication.volume_start_page = startPage
    publication.volume_end_page = computedEnd
    publication.volume_page_count =
      Number.isInteger(manifestPageCount) && manifestPageCount >= 1
        ? manifestPageCount
        : (computedEnd - startPage + 1)
    publication.volume_pagination_label = formatVolumePaginationLabel(startPage, computedEnd)
    publication.volume_book_id = activeVolPage.volume_book_id || null
  } else {
    publication.volume_start_page = null
    publication.volume_end_page = null
    publication.volume_page_count = null
    publication.volume_pagination_label = null
    publication.volume_book_id = null
  }

  // Load authors with resolved orcid_id from manuscript_authors and users
  const authorsRes = await pool.query(
    `SELECT ma.id, ma.first_name, ma.last_name, ma.email, ma.institution, ma.department, ma.country,
            COALESCE(u.orcid_id, ma.orcid_id) AS orcid_id,
            ma.is_corresponding, ma.author_order, ma.contribution_roles
     FROM manuscript_authors ma
     LEFT JOIN users u ON u.id = ma.user_id
     WHERE ma.manuscript_id = $1
     ORDER BY ma.author_order ASC`,
    [manuscriptId]
  )
  const authors = authorsRes.rows || []

  // Load acceptance date from editorial_decisions or status history
  let acceptedDate = null
  const acceptRes = await pool.query(
    `SELECT created_at
     FROM editorial_decisions
     WHERE manuscript_id = $1 AND decision = 'accept'
     ORDER BY created_at DESC
     LIMIT 1`,
    [manuscriptId]
  )
  if (acceptRes.rows.length > 0) {
    acceptedDate = acceptRes.rows[0].created_at
  } else {
    const historyRes = await pool.query(
      `SELECT created_at
       FROM manuscript_status_history
       WHERE manuscript_id = $1 AND to_status = 'accepted'
       ORDER BY created_at DESC
       LIMIT 1`,
      [manuscriptId]
    )
    acceptedDate = historyRes.rows[0]?.created_at || publication.published_at || manuscript.updated_at || null
  }

  // Load revision date if applicable
  const revisionRes = await pool.query(
    `SELECT rr.submitted_at
     FROM revision_responses rr
     JOIN revision_requests rq ON rq.id = rr.revision_request_id
     WHERE rq.manuscript_id = $1 AND rr.submitted_at IS NOT NULL
     ORDER BY rr.submitted_at DESC
     LIMIT 1`,
    [manuscriptId]
  )

  const receivedDate = manuscript.submitted_at || manuscript.created_at || null

  const publishedDate =
    publication.publication_date ||
    publication.published_at ||
    (publication.document_status === 'published' ? publication.updated_at : null)

  const dates = {
    received: receivedDate,
    revised: revisionRes.rows[0]?.submitted_at || null,
    accepted: acceptedDate || receivedDate || new Date().toISOString(),
    published: publishedDate || acceptedDate || new Date().toISOString(),
  }

  // Load existing certificate number from publication_certificates
  const certRes = await pool.query(
    `SELECT certificate_number
     FROM publication_certificates
     WHERE manuscript_id = $1
     ORDER BY created_at ASC
     LIMIT 1`,
    [manuscriptId]
  )

  const certificateNumber =
    certRes.rows[0]?.certificate_number ||
    buildCertificateNumber(
      manuscript.submission_number || `SUB-${String(manuscriptId).slice(0, 8).toUpperCase()}`,
      publication.publication_year || new Date().getFullYear()
    )

  const journal = {
    name: manuscript.journal_name,
    short_name: manuscript.journal_short_name,
    publisher_name: manuscript.publisher_name,
    issn_print: manuscript.issn_print,
    issn_online: manuscript.issn_online,
    website_url: manuscript.website_url,
    logo_url: manuscript.logo_url,
  }

  return {
    manuscript,
    publication,
    certificateNumber,
    journal,
    authors,
    dates,
  }
}

/**
 * Removes the existing Crossref badge icon, stamps the new Crossref logo on page 1
 * (using metadata-from-crossref-logo-200.svg), and attaches an interactive clickable
 * Link annotation directly over the logo area pointing to the canonical DOI URL.
 *
 * @param {Buffer} pdfBuffer - Input PDF buffer
 * @param {string} [doiUrl] - Canonical DOI URL (e.g. https://doi.org/10.68968/...)
 * @returns {Promise<Buffer>} Modified PDF buffer
 */
export async function stampCrossrefLinkAnnotation(pdfBuffer, doiUrl = null, options = {}) {
  if (!Buffer.isBuffer(pdfBuffer) || pdfBuffer.length === 0) {
    return pdfBuffer
  }

  try {
    const pdfDoc = await PDFDocument.load(pdfBuffer)
    const pages = pdfDoc.getPages()
    if (pages.length === 0) return pdfBuffer

    const firstPage = pages[0]
    await stampCrossrefLogoOnPage1(pdfDoc, firstPage, doiUrl, options)

    const modifiedBytes = await pdfDoc.save()
    return Buffer.from(modifiedBytes)
  } catch {
    // If stamping fails, return original pdfBuffer gracefully
    return pdfBuffer
  }
}

function applyVolumePaginationOverride(publication, volumePagination) {
  if (volumePagination === null) {
    publication.volume_start_page = null
    publication.volume_end_page = null
    publication.volume_page_count = null
    publication.volume_pagination_label = null
    publication.volume_book_id = null
    return
  }
  if (!volumePagination || typeof volumePagination !== 'object') {
    return
  }

  const start = Number(volumePagination.start_page)
  const count = Number(volumePagination.page_count)
  const end =
    Number.isInteger(count) && count >= 1 && Number.isInteger(start) && start >= 1
      ? start + count - 1
      : Number(volumePagination.end_page)

  if (Number.isInteger(start) && start >= 1 && Number.isInteger(end) && end >= start) {
    publication.volume_start_page = start
    publication.volume_end_page = end
    publication.volume_page_count = Number.isInteger(count) && count >= 1 ? count : (end - start + 1)
    publication.volume_pagination_label = formatVolumePaginationLabel(start, end)
    if (volumePagination.volume_book_id !== undefined) {
      publication.volume_book_id = volumePagination.volume_book_id || null
    }
  }
}

/**
 * Renders the branded published PDF buffer in memory without mutating database state
 * or uploading to external storage. Used both by single-article generation and by
 * volume-book version compilation so volume articles carry exact recalculated page ranges.
 */
export async function renderPublishedManuscriptPdfBuffer(manuscriptId, options = {}) {
  const context = options.context || await loadManuscriptPublicationContext(manuscriptId)
  const { manuscript, publication, certificateNumber, journal } = context

  if (options.volumePagination !== undefined) {
    applyVolumePaginationOverride(publication, options.volumePagination)
  }

  let sourceBuffer = options.sourceBuffer || null
  let format = (options.sourceExtension || '').toLowerCase()
  let sourceFile = null
  const sourceLoader = options.sourceLoader || fetchSourceBuffer

  if (!sourceBuffer) {
    sourceFile = await resolveManuscriptSourceFile(manuscriptId, manuscript.current_version_id)
    if (!sourceFile) {
      throw new AppError(
        'No accessible author manuscript file (DOCX or PDF) found for publication.',
        404
      )
    }

    format = (sourceFile.format || '').toLowerCase()
    if (!format && sourceFile.original_filename) {
      const parts = sourceFile.original_filename.split('.')
      format = parts.length > 1 ? parts.pop().toLowerCase() : ''
    }

    sourceBuffer = await sourceLoader(sourceFile)
  }

  if (!['docx', 'doc', 'pdf'].includes(format)) {
    throw new AppError(
      `Unsupported source file format '${format}'. Only DOCX and PDF manuscripts are supported for publication.`,
      400
    )
  }

  let finalPdfBuffer = null

  if (format === 'docx' || format === 'doc') {
    const formattedDocxBuffer = await renderPublicationDocx({
      sourceDocxBuffer: sourceBuffer,
      context: {
        ...context,
        authors: context.authors || [],
        dates: context.dates || {},
      },
    })

    finalPdfBuffer = await convertDocxToPdf(formattedDocxBuffer, { originalExtension: 'docx' })

    finalPdfBuffer = await stampPublishedManuscriptHeadersAndOrcid({
      pdfBuffer: finalPdfBuffer,
      authors: context.authors || [],
      journal,
      manuscript,
      publication,
    })
  } else if (format === 'pdf') {
    finalPdfBuffer = await renderBrandedManuscriptPdf({
      pdfBuffer: sourceBuffer,
      journal,
      manuscript,
      publication,
      certificateNumber,
      authors: context.authors || [],
    })
  }

  const rawDoi = publication.doi || manuscript.doi || ''
  const { doiUrl } = deriveCanonicalDoiUrl(rawDoi, manuscript.submission_number, manuscript.id)
  finalPdfBuffer = await stampCrossrefLinkAnnotation(finalPdfBuffer, doiUrl)

  if (!Buffer.isBuffer(finalPdfBuffer) || finalPdfBuffer.length < 500) {
    throw new AppError('Generated publication PDF document is empty or invalid.', 500)
  }

  const pdfMagic = finalPdfBuffer.slice(0, 5).toString('utf-8')
  if (!pdfMagic.startsWith('%PDF')) {
    throw new AppError('Invalid PDF format produced by document generator.', 500)
  }

  return {
    pdfBuffer: finalPdfBuffer,
    context,
    manuscript,
    publication,
    certificateNumber,
    journal,
    sourceFile,
  }
}

/**
 * Generates the official branded published PDF for an accepted manuscript.
 *
 * @param {string} manuscriptId
 * @param {string} [editorId]
 * @param {Object} [options]
 * @param {Buffer} [options.sourceBuffer] - Optional direct buffer (useful for unit tests)
 * @param {string} [options.sourceExtension] - Optional file format extension
 * @returns {Promise<Object>} Generation result
 */
export async function generatePublishedManuscriptPdf(manuscriptId, editorId = null, options = {}) {
  const context = await loadManuscriptPublicationContext(manuscriptId)
  const { manuscript, publication, certificateNumber } = context

  if (options.volumePagination !== undefined) {
    applyVolumePaginationOverride(publication, options.volumePagination)
  }

  const preserveWorkingPdfOnFailure = Boolean(
    options.preserveWorkingPdfOnFailure &&
    publication.document_status === 'ready' &&
    publication.document_file_id
  )

  if (!preserveWorkingPdfOnFailure) {
    // Mark publication document status as processing
    await pool.query(
      `UPDATE publications
       SET document_status = 'processing',
           document_error = NULL
       WHERE manuscript_id = $1`,
      [manuscriptId]
    )
  }

  await writeWorkflowLog(pool, {
    manuscriptId,
    eventName: options.volumePagination
      ? 'document_pagination_regeneration_started'
      : 'document_generation_started',
    status: 'processing',
    payload: {
      submission_number: manuscript.submission_number,
      certificate_number: certificateNumber,
      volume_start_page: publication.volume_start_page,
      volume_end_page: publication.volume_end_page,
    },
  })

  try {
    const rendered = await renderPublishedManuscriptPdfBuffer(manuscriptId, {
      ...options,
      context,
    })
    const finalPdfBuffer = rendered.pdfBuffer

    const uploader = options.uploader || uploadPublishedManuscriptPdf
    const versionTag =
      options.versionTag ||
      (publication.volume_start_page && publication.volume_end_page
        ? `p${publication.volume_start_page}-${publication.volume_end_page}-${Date.now()}`
        : (publication.document_file_id ? `v-${Date.now()}` : null))

    // Step 3: Upload branded PDF to Cloudinary
    const uploadResult = await withCloudinaryRetry(
      () =>
        uploader({
          pdfBuffer: finalPdfBuffer,
          year: publication.publication_year || new Date().getFullYear(),
          submissionNumber: manuscript.submission_number,
          versionTag,
        }),
      { label: `Cloudinary individual PDF upload (${manuscript.submission_number || manuscriptId})`, maxAttempts: 2 }
    )

    const finalFilename = `${manuscript.submission_number || 'manuscript'}-published.pdf`

    // Step 4: Persist in manuscript_files
    const client = await pool.connect()
    let savedFile = null
    let supersededAssets = []
    try {
      await client.query('BEGIN')

      // Insert or update manuscript_files record
      const fileInsert = await client.query(
        `INSERT INTO manuscript_files
           (manuscript_id, version_id, file_type, original_filename, storage_provider,
            public_id, resource_type, format, mime_type, file_size_bytes, sha256_checksum,
            uploaded_by, is_accessible)
         VALUES ($1, $2, 'published_manuscript', $3, 'cloudinary', $4, $5, 'pdf', 'application/pdf', $6, $7, $8, true)
         ON CONFLICT (public_id) DO UPDATE
           SET original_filename = EXCLUDED.original_filename,
               file_size_bytes = EXCLUDED.file_size_bytes,
               sha256_checksum = EXCLUDED.sha256_checksum,
               uploaded_at = now(),
               is_accessible = true
         RETURNING *`,
        [
          manuscriptId,
          manuscript.current_version_id || null,
          finalFilename,
          uploadResult.publicId,
          uploadResult.resourceType,
          uploadResult.fileSizeBytes,
          uploadResult.sha256Checksum,
          editorId,
        ]
      )
      savedFile = fileInsert.rows[0]

      const oldFilesRes = await client.query(
        `SELECT mf.public_id, mf.resource_type, mf.format, mf.mime_type
         FROM manuscript_files mf
         WHERE mf.manuscript_id = $1
           AND mf.file_type = 'published_manuscript'
           AND mf.id != $2
           AND mf.public_id IS NOT NULL
           AND mf.public_id != $3
           AND NOT EXISTS (
             SELECT 1 FROM journal_volume_book_articles jvba
             WHERE jvba.source_public_id = mf.public_id
           )`,
        [manuscriptId, savedFile.id, savedFile.public_id]
      )
      supersededAssets = oldFilesRes.rows

      // Invalidate any other older published_manuscript records for this manuscript
      await client.query(
        `DELETE FROM manuscript_files
         WHERE manuscript_id = $1
           AND file_type = 'published_manuscript'
           AND id != $2`,
        [manuscriptId, savedFile.id]
      )

      // Update publications record (keep synced volume pagination aligned with manifest)
      if (options.volumePagination !== null) {
        await client.query(
          `UPDATE publications
           SET document_status = 'ready',
               document_file_id = $2,
               document_error = NULL,
               document_generated_at = now(),
               volume_start_page = $3,
               volume_end_page = $4,
               volume_book_id = $5::uuid
           WHERE manuscript_id = $1`,
          [
            manuscriptId,
            savedFile.id,
            publication.volume_start_page ?? null,
            publication.volume_end_page ?? null,
            publication.volume_book_id ?? null,
          ]
        )
      } else {
        await client.query(
          `UPDATE publications
           SET document_status = 'ready',
               document_file_id = $2,
               document_error = NULL,
               document_generated_at = now()
           WHERE manuscript_id = $1`,
          [manuscriptId, savedFile.id]
        )
      }

      await writeWorkflowLog(client, {
        manuscriptId,
        eventName: 'document_generation_succeeded',
        status: 'success',
        payload: {
          file_id: savedFile.id,
          public_id: savedFile.public_id,
          file_size_bytes: savedFile.file_size_bytes,
          certificate_number: certificateNumber,
        },
      })

      await client.query('COMMIT')
    } catch (err) {
      await client.query('ROLLBACK')
      throw err
    } finally {
      client.release()
    }

    if (supersededAssets.length > 0 && !options.uploader) {
      await Promise.allSettled(supersededAssets.map((asset) => destroyCloudinaryAsset(asset)))
    }

    return {
      success: true,
      document_status: 'ready',
      file_id: savedFile.id,
      public_id: savedFile.public_id,
      download_url: getPublishedManuscriptDownloadUrl(savedFile.public_id),
      view_url: getPublishedManuscriptViewUrl(savedFile.public_id),
      certificate_number: certificateNumber,
    }
  } catch (err) {
    const safeError = err.message || 'Unknown publication PDF generation failure'

    if (!preserveWorkingPdfOnFailure) {
      await pool.query(
        `UPDATE publications
         SET document_status = 'failed',
             document_error = $2
         WHERE manuscript_id = $1`,
        [manuscriptId, safeError]
      )
    }

    await writeWorkflowLog(pool, {
      manuscriptId,
      eventName: options.volumePagination
        ? 'document_pagination_regeneration_failed'
        : 'document_generation_failed',
      status: 'failed',
      payload: {
        error: safeError,
        preserved_prior_pdf: preserveWorkingPdfOnFailure,
      },
      errorMessage: safeError,
    })

    return {
      success: false,
      document_status: 'failed',
      error: safeError,
    }
  }
}

/**
 * Authenticated retry action for editors/admins to regenerate a publication PDF.
 * Never sends duplicate author notifications.
 */
export async function reprocessPublishedManuscript(manuscriptId, editorId) {
  const result = await generatePublishedManuscriptPdf(manuscriptId, editorId)
  if (!result.success) {
    throw new AppError(result.error || 'Failed to reprocess published manuscript document.', 500)
  }
  return result
}

/**
 * Returns current published document status for editors.
 */
export async function getPublishedManuscriptStatus(manuscriptId) {
  const result = await pool.query(
    `SELECT p.document_status,
            p.document_error,
            p.document_generated_at,
            mf.id AS file_id,
            mf.public_id,
            mf.file_size_bytes,
            mf.uploaded_at
     FROM publications p
     LEFT JOIN manuscript_files mf ON mf.id = p.document_file_id
     WHERE p.manuscript_id = $1`,
    [manuscriptId]
  )

  if (result.rows.length === 0) {
    return {
      status: 'pending',
      error: null,
      generated_at: null,
      file_id: null,
      download_url: null,
    }
  }

  const row = result.rows[0]
  return {
    status: row.document_status || 'pending',
    error: row.document_error || null,
    generated_at: row.document_generated_at || null,
    file_id: row.file_id || null,
    download_url: row.public_id ? getPublishedManuscriptDownloadUrl(row.public_id) : null,
    view_url: row.public_id ? getPublishedManuscriptViewUrl(row.public_id) : null,
  }
}
