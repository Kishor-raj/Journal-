import pool from '../../config/db.js'
import { AppError } from '../../shared/errors/AppError.js'
import { buildCanonicalDoiUrl } from './doi.service.js'
import {
  applyManualArticleOrder,
  calculateVolumePagination,
  formatVolumePaginationRange,
  formatVolumePaginationLabel,
} from './volume-pagination.utils.js'
import {
  fetchCloudinaryPdfBuffer,
  uploadVolumeBookPdf,
  verifyVolumeBookAsset,
  getVolumeBookDownloadUrl,
  getVolumeBookViewUrl,
  extractErrorDetails,
} from './volume-book.storage.js'
import {
  inspectAndValidatePdfBuffer,
  renderVolumeBookPdf,
} from './volume-book.renderer.js'
import {
  generatePublishedManuscriptPdf,
  renderPublishedManuscriptPdfBuffer,
  resolveManuscriptSourceFile,
} from './published-manuscript.service.js'

const LOCK_NAMESPACE = 782026

function isPdfFileRecord(file) {
  if (!file) return false
  const format = String(file.format || '').toLowerCase()
  const mime = String(file.mime_type || '').toLowerCase()
  const name = String(file.original_filename || '').toLowerCase()
  return format === 'pdf' || mime === 'application/pdf' || name.endsWith('.pdf')
}

async function acquireVolumeAdvisoryLock(client, publicationYear, volume) {
  const year = Number(publicationYear)
  const vol = Number(volume)
  if (!Number.isInteger(year) || !Number.isInteger(vol)) {
    throw new AppError('Valid publication_year and volume are required.', 400)
  }
  await client.query('SELECT pg_advisory_xact_lock($1, $2)', [
    LOCK_NAMESPACE,
    year * 1000 + vol,
  ])
}

async function writeVolumeWorkflowLog(client, { eventName, status, payload, errorMessage }) {
  const target = client || pool
  await target.query(
    `INSERT INTO workflow_logs (workflow_name, manuscript_id, event_name, source, status, payload, error_message)
     VALUES ('volume_book', NULL, $1, 'volume_engine', $2, $3, $4)`,
    [eventName, status, JSON.stringify(payload || {}), errorMessage || null]
  )
}

async function writeVolumeAuditLog(client, { actorUserId, action, entityId, oldValues, newValues, ip }) {
  const target = client || pool
  await target.query(
    `INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, old_values, new_values, ip_address)
     VALUES ($1, $2, 'journal_volume_books', $3, $4, $5, $6)`,
    [
      actorUserId || null,
      action,
      entityId || null,
      oldValues ? JSON.stringify(oldValues) : null,
      newValues ? JSON.stringify(newValues) : null,
      ip || null,
    ]
  )
}

/**
 * Loads journal branding metadata for cover/front-matter rendering.
 */
async function loadJournalMetadata(client = pool) {
  const res = await client.query(
    `SELECT id, name, short_name, publisher_name, issn_print, issn_online, website_url, logo_url
     FROM journals
     ORDER BY created_at ASC
     LIMIT 1`
  )
  return res.rows[0] || {}
}

/**
 * Loads all published articles in a (publication_year, volume), checking
 * publications.document_file_id -> manuscript_files strictly.
 */
export async function loadVolumeCandidateArticles(publicationYear, volume, client = pool) {
  const year = parseInt(publicationYear, 10)
  const vol = parseInt(volume, 10)
  if (!Number.isInteger(year) || !Number.isInteger(vol) || vol < 1) {
    throw new AppError('Invalid publication year or volume number.', 400)
  }

  const { rows } = await client.query(
    `SELECT
       p.id AS publication_id,
       p.manuscript_id,
       p.volume,
       p.issue,
       p.publication_year,
       p.published_at,
       p.published_month_from,
       p.published_month_to,
       p.doi,
       p.doi_status,
       p.doi_environment,
       p.document_status,
       p.document_error,
       p.document_file_id,
       p.document_generated_at,
       m.title,
       m.submission_number,
       m.current_status,
       mf.id AS mf_id,
       mf.file_type AS mf_file_type,
       mf.original_filename AS mf_original_filename,
       mf.public_id AS mf_public_id,
       mf.resource_type AS mf_resource_type,
       mf.format AS mf_format,
       mf.mime_type AS mf_mime_type,
       mf.file_size_bytes AS mf_file_size_bytes,
       mf.sha256_checksum AS mf_sha256_checksum,
       mf.is_accessible AS mf_is_accessible,
       COALESCE(
         (
           SELECT json_agg(
             json_build_object(
               'first_name', COALESCE(NULLIF(TRIM(u.first_name), ''), ma.first_name),
               'last_name', COALESCE(NULLIF(TRIM(u.last_name), ''), ma.last_name),
               'is_corresponding', ma.is_corresponding
             ) ORDER BY ma.author_order
           )
           FROM manuscript_authors ma
           LEFT JOIN users u ON u.id = ma.user_id
           WHERE ma.manuscript_id = m.id
         ),
         '[]'
       ) AS authors
     FROM publications p
     JOIN manuscripts m ON m.id = p.manuscript_id
     LEFT JOIN manuscript_files mf ON mf.id = p.document_file_id
     WHERE m.current_status = 'published'
       AND p.publication_year = $1
       AND p.volume = $2`,
    [year, vol]
  )

  const draftOrderRes = await client.query(
    `SELECT manuscript_id, article_order
     FROM journal_volume_draft_orders
     WHERE publication_year = $1 AND volume = $2
     ORDER BY article_order ASC`,
    [year, vol]
  )
  const savedOrderIds = draftOrderRes.rows.map((r) => String(r.manuscript_id))

  const mapped = rows.map((row) => {
    const fileRecord = row.mf_id
      ? {
          id: row.mf_id,
          file_type: row.mf_file_type,
          original_filename: row.mf_original_filename,
          public_id: row.mf_public_id,
          resource_type: row.mf_resource_type,
          format: row.mf_format,
          mime_type: row.mf_mime_type,
          file_size_bytes: row.mf_file_size_bytes,
          sha256_checksum: row.mf_sha256_checksum,
          is_accessible: row.mf_is_accessible,
        }
      : null

    let exclusionReason = null
    if (row.document_status !== 'ready') {
      exclusionReason = `Individual PDF status is '${row.document_status || 'pending'}'${row.document_error ? ` (${row.document_error})` : ''}.`
    } else if (!row.document_file_id || !fileRecord) {
      exclusionReason = 'No final published PDF file is linked to publications.document_file_id.'
    } else if (fileRecord.file_type !== 'published_manuscript') {
      exclusionReason = `Linked file has invalid type '${fileRecord.file_type}' instead of 'published_manuscript'.`
    } else if (!fileRecord.is_accessible) {
      exclusionReason = 'Published PDF file is marked inaccessible.'
    } else if (!isPdfFileRecord(fileRecord)) {
      exclusionReason = 'Linked file is not a valid PDF document.'
    } else if (!fileRecord.public_id) {
      exclusionReason = 'Published PDF file has no storage public_id.'
    }

    const doiUrl = row.doi ? buildCanonicalDoiUrl(row.doi) : null

    return {
      publication_id: row.publication_id,
      manuscript_id: row.manuscript_id,
      volume: Number(row.volume),
      issue: Number(row.issue) || 1,
      publication_year: Number(row.publication_year),
      published_at: row.published_at,
      title: row.title,
      submission_number: row.submission_number,
      doi: row.doi || null,
      doi_url: doiUrl,
      document_status: row.document_status || 'pending',
      document_file_id: row.document_file_id || null,
      file_record: fileRecord,
      authors: Array.isArray(row.authors) ? row.authors : [],
      pdf_ready: exclusionReason === null,
      exclusion_reason: exclusionReason,
    }
  })

  return {
    publicationYear: year,
    volume: vol,
    allPublished: mapped,
    savedOrderIds,
  }
}

/**
 * Checks whether the current published volume book snapshot is stale compared to
 * the live published manuscripts in that (publication_year, volume).
 */
export async function detectVolumeBookStaleness(volumeBookId, client = pool) {
  const bookRes = await client.query(
    `SELECT * FROM journal_volume_books WHERE id = $1`,
    [volumeBookId]
  )
  const book = bookRes.rows[0]
  if (!book) return { is_stale: false, stale_reasons: [] }

  const snapRes = await client.query(
    `SELECT jvba.*,
            p.id AS live_pub_id,
            p.volume AS live_volume,
            p.publication_year AS live_year,
            p.issue AS live_issue,
            p.document_file_id AS live_document_file_id,
            m.current_status AS live_status,
            mf.public_id AS live_public_id,
            mf.sha256_checksum AS live_sha256
     FROM journal_volume_book_articles jvba
     LEFT JOIN publications p ON p.id = jvba.publication_id
     LEFT JOIN manuscripts m ON m.id = jvba.manuscript_id
     LEFT JOIN manuscript_files mf ON mf.id = p.document_file_id
     WHERE jvba.volume_book_id = $1
     ORDER BY jvba.article_order ASC`,
    [volumeBookId]
  )

  const staleReasons = []
  const snapshotPubIds = new Set()

  for (const row of snapRes.rows) {
    if (row.source_manuscript_deleted || !row.live_pub_id || row.live_status !== 'published') {
      staleReasons.push(`Article '${row.submission_number || row.article_title}' was deleted or unpublished.`)
      continue
    }
    snapshotPubIds.add(String(row.live_pub_id))
    if (Number(row.live_year) !== Number(book.publication_year) || Number(row.live_volume) !== Number(book.volume)) {
      staleReasons.push(`Article '${row.submission_number || row.article_title}' moved to Vol. ${row.live_volume} (${row.live_year}).`)
    }
    if (row.issue && row.live_issue && Number(row.live_issue) !== Number(row.issue)) {
      staleReasons.push(`Issue changed for '${row.submission_number || row.article_title}' (was Issue ${row.issue}, now Issue ${row.live_issue}).`)
    }
    const fileChanged =
      (row.source_file_id && row.live_document_file_id && String(row.source_file_id) !== String(row.live_document_file_id)) ||
      (row.source_public_id && row.live_public_id && row.source_public_id !== row.live_public_id)
    if (fileChanged && row.individual_pdf_status !== 'updated') {
      staleReasons.push(`Source PDF changed for '${row.submission_number || row.article_title}'.`)
    }
  }

  // Check if new articles were published into this volume after snapshot creation
  const livePubsRes = await client.query(
    `SELECT p.id, m.submission_number, m.title
     FROM publications p
     JOIN manuscripts m ON m.id = p.manuscript_id
     WHERE m.current_status = 'published'
       AND p.publication_year = $1
       AND p.volume = $2`,
    [book.publication_year, book.volume]
  )

  for (const live of livePubsRes.rows) {
    if (!snapshotPubIds.has(String(live.id))) {
      staleReasons.push(`New published article '${live.submission_number || live.title}' is not included in this volume version.`)
    }
  }

  return {
    is_stale: staleReasons.length > 0,
    stale_reasons: staleReasons,
  }
}

/**
 * Inspects and downloads actual PDFs for eligible candidate articles.
 */
async function inspectCandidatesWithPdfs(candidates, { pdfLoader = fetchCloudinaryPdfBuffer } = {}) {
  const inspected = []
  const errors = []

  for (const candidate of candidates) {
    if (!candidate.pdf_ready) {
      errors.push({
        manuscript_id: candidate.manuscript_id,
        submission_number: candidate.submission_number,
        title: candidate.title,
        reason: candidate.exclusion_reason,
      })
      continue
    }

    try {
      const pdfBuffer = await pdfLoader(candidate.file_record)
      const { pageCount, sha256Checksum } = await inspectAndValidatePdfBuffer(
        pdfBuffer,
        candidate.submission_number || candidate.title
      )
      inspected.push({
        ...candidate,
        pdfBuffer,
        actualPdfPageCount: pageCount,
        sourceSha256: sha256Checksum,
      })
    } catch (err) {
      errors.push({
        manuscript_id: candidate.manuscript_id,
        submission_number: candidate.submission_number,
        title: candidate.title,
        reason: extractErrorDetails(err).message || 'Failed to inspect PDF bytes.',
        statusCode: err?.statusCode || null,
      })
    }
  }

  return { inspected, errors }
}

/**
 * Filters out manuscript IDs from a client-provided ordering list ONLY if those
 * manuscripts were permanently deleted from the database, then applies manual order.
 */
async function orderEligibleCandidates(allPublished, orderedManuscriptIds, savedOrderIds, client = pool) {
  const hasExplicitOrder = Array.isArray(orderedManuscriptIds) && orderedManuscriptIds.length > 0
  if (!hasExplicitOrder) {
    return applyManualArticleOrder(allPublished, savedOrderIds, { strict: false })
  }

  const eligibleSet = new Set(allPublished.map((a) => String(a.manuscript_id)))
  const extraIds = orderedManuscriptIds
    .map((id) => String(id))
    .filter((id) => !eligibleSet.has(id))

  let filteredOrder = orderedManuscriptIds
  if (extraIds.length > 0) {
    const existingRes = await client.query(
      `SELECT id::text AS id FROM manuscripts WHERE id::text = ANY($1::text[])`,
      [extraIds]
    )
    const stillExistsInDb = new Set(existingRes.rows.map((r) => String(r.id)))
    const invalidExisting = extraIds.filter((id) => stillExistsInDb.has(id))
    if (invalidExisting.length > 0) {
      throw new AppError(
        `Manuscript ${invalidExisting[0]} does not belong to this volume or is not eligible`,
        400
      )
    }
    // Strip only IDs whose manuscripts were deleted cleanly from the database
    filteredOrder = orderedManuscriptIds.filter((id) => eligibleSet.has(String(id)))
  }

  try {
    return applyManualArticleOrder(allPublished, filteredOrder, {
      strict: filteredOrder.length > 0,
    })
  } catch (err) {
    throw new AppError(err.message || 'Invalid article ordering.', 400)
  }
}

/**
 * Renders in-memory volume-paginated PDFs for book inclusion without modifying
 * live individual article records or Cloudinary files prior to release.
 */
async function prepareBookArticlesWithUpdatedPagination(
  inspected,
  { publicationYear, volume, articleBookBufferRenderer = null, articleSourceLoader = null } = {}
) {
  let pagination = calculateVolumePagination(inspected, {
    publication_year: publicationYear,
    volume,
  })

  const renderForItem = async (item) => {
    const range = { start_page: item.start_page, end_page: item.end_page }
    if (typeof articleBookBufferRenderer === 'function') {
      return articleBookBufferRenderer(item, range)
    }

    const sourceFile = await resolveManuscriptSourceFile(item.manuscript_id).catch(() => null)
    if (!sourceFile) {
      return null
    }

    const rendered = await renderPublishedManuscriptPdfBuffer(item.manuscript_id, {
      // Complete volume article headers omit inline "Volume Pagination: X–Y" (shown in TOC & bottom-right footer instead),
      // while standalone individual PDFs preserve their existing behavior independently.
      volumePagination: null,
      ...(articleSourceLoader ? { sourceLoader: articleSourceLoader } : {}),
    })
    return rendered?.pdfBuffer || null
  }

  let updatedCandidates = []
  let pageCountChanged = false

  for (const item of pagination.items) {
    const freshBuffer = await renderForItem(item)
    if (Buffer.isBuffer(freshBuffer) && freshBuffer.length > 0) {
      const { pageCount, sha256Checksum } = await inspectAndValidatePdfBuffer(
        freshBuffer,
        item.submission_number || item.title
      )
      if (pageCount !== Number(item.page_count)) {
        pageCountChanged = true
      }
      updatedCandidates.push({
        ...item,
        pdfBuffer: freshBuffer,
        actualPdfPageCount: pageCount,
        sourceSha256: sha256Checksum,
      })
    } else {
      updatedCandidates.push({
        ...item,
        actualPdfPageCount: Number(item.page_count),
      })
    }
  }

  if (pageCountChanged) {
    pagination = calculateVolumePagination(updatedCandidates, {
      publication_year: publicationYear,
      volume,
    })
    const finalItems = []
    for (const item of pagination.items) {
      const freshBuffer = await renderForItem(item)
      if (Buffer.isBuffer(freshBuffer) && freshBuffer.length > 0) {
        const { pageCount, sha256Checksum } = await inspectAndValidatePdfBuffer(
          freshBuffer,
          item.submission_number || item.title
        )
        finalItems.push({
          ...item,
          pdfBuffer: freshBuffer,
          page_count: pageCount,
          actualPdfPageCount: pageCount,
          sourceSha256: sha256Checksum,
        })
      } else {
        finalItems.push(item)
      }
    }
    return calculateVolumePagination(finalItems, {
      publication_year: publicationYear,
      volume,
    })
  }

  return calculateVolumePagination(updatedCandidates, {
    publication_year: publicationYear,
    volume,
  })
}

/**
 * Generates a complete non-mutating preview of a volume's pagination,
 * TOC entries, validation status, and excluded articles.
 */
export async function previewVolumeBook(publicationYear, volume, options = {}) {
  const { orderedManuscriptIds = null, pdfLoader = fetchCloudinaryPdfBuffer } = options
  const { allPublished, savedOrderIds, publicationYear: year, volume: vol } =
    await loadVolumeCandidateArticles(publicationYear, volume)

  const orderedAll = await orderEligibleCandidates(
    allPublished,
    orderedManuscriptIds,
    savedOrderIds
  )

  const readyCandidates = orderedAll.filter((c) => c.pdf_ready)
  const preExcluded = orderedAll
    .filter((c) => !c.pdf_ready)
    .map((c) => ({
      manuscript_id: c.manuscript_id,
      publication_id: c.publication_id,
      submission_number: c.submission_number,
      title: c.title,
      issue: c.issue,
      document_status: c.document_status,
      reason: c.exclusion_reason,
    }))

  const { inspected, errors: pdfInspectionErrors } = await inspectCandidatesWithPdfs(readyCandidates, { pdfLoader })

  const validationErrors = [
    ...preExcluded.map((e) => ({
      manuscript_id: e.manuscript_id,
      submission_number: e.submission_number,
      title: e.title,
      reason: e.reason,
    })),
    ...pdfInspectionErrors,
  ]

  let pagination = { items: [], totalArticles: 0, totalArticlePages: 0 }
  let frontMatterPages = 0
  let totalBookPages = 0

  if (inspected.length > 0) {
    pagination = calculateVolumePagination(inspected, { publication_year: year, volume: vol })
    // Estimate exact front_matter_pages if all articles are valid, or compute from current inspected items
    const journal = await loadJournalMetadata()
    try {
      const rendered = await renderVolumeBookPdf({
        publicationYear: year,
        volume: vol,
        version: 1,
        journal,
        articles: pagination.items,
      })
      frontMatterPages = rendered.frontMatterPages
      totalBookPages = rendered.totalBookPages
    } catch {
      frontMatterPages = Math.max(2, 1 + Math.ceil(pagination.items.length / 8))
      totalBookPages = frontMatterPages + pagination.totalArticlePages
    }
  }

  // Load current & latest volume book status
  const booksRes = await pool.query(
    `SELECT * FROM journal_volume_books
     WHERE publication_year = $1 AND volume = $2
     ORDER BY version DESC`,
    [year, vol]
  )
  const latestBook = booksRes.rows[0] || null
  const currentBook = booksRes.rows.find((b) => b.is_current && b.status === 'published') || null
  const staleness = currentBook
    ? await detectVolumeBookStaleness(currentBook.id)
    : { is_stale: false, stale_reasons: [] }

  const canFinalize =
    allPublished.length > 0 &&
    validationErrors.length === 0 &&
    pagination.items.length === allPublished.length

  // Build ordered preview list combining paginated ready articles and any excluded items
  const paginatedByMs = new Map(pagination.items.map((item) => [String(item.manuscript_id), item]))
  const errorByMs = new Map(validationErrors.map((err) => [String(err.manuscript_id), err]))

  const articlesPreview = orderedAll.map((item, idx) => {
    const paged = paginatedByMs.get(String(item.manuscript_id))
    const err = errorByMs.get(String(item.manuscript_id))
    return {
      publication_id: item.publication_id,
      manuscript_id: item.manuscript_id,
      title: item.title,
      submission_number: item.submission_number,
      issue: item.issue,
      published_at: item.published_at,
      doi: item.doi,
      doi_url: item.doi_url,
      authors: item.authors,
      article_order: paged ? paged.article_order : idx + 1,
      document_status: item.document_status,
      pdf_ready: Boolean(paged),
      validation_error: err?.reason || null,
      actual_page_count: paged ? paged.page_count : null,
      start_page: paged ? paged.start_page : null,
      end_page: paged ? paged.end_page : null,
      volume_pagination_range: paged ? paged.volume_pagination_range : null,
      volume_pagination_label: paged ? paged.volume_pagination_label : null,
      source_file_id: item.document_file_id,
      source_public_id: item.file_record?.public_id || null,
    }
  })

  return {
    publication_year: year,
    volume: vol,
    book_status: latestBook?.status || 'draft',
    latest_version: latestBook ? formatVolumeBookRow(latestBook) : null,
    current_version: currentBook ? formatVolumeBookRow(currentBook) : null,
    is_stale: staleness.is_stale,
    stale_reasons: staleness.stale_reasons,
    can_finalize: canFinalize,
    validation_errors: validationErrors,
    excluded_articles: preExcluded,
    articles: articlesPreview,
    total_published_articles: allPublished.length,
    total_articles: pagination.totalArticles,
    total_article_pages: pagination.totalArticlePages,
    front_matter_pages: frontMatterPages,
    estimated_total_book_pages: totalBookPages,
  }
}

export function formatVolumeBookRow(row) {
  if (!row) return null
  return {
    id: row.id,
    publication_year: Number(row.publication_year),
    volume: Number(row.volume),
    version: Number(row.version),
    status: row.status,
    is_current: Boolean(row.is_current),
    title: row.title || `Volume ${row.volume} (${row.publication_year})`,
    public_id: row.public_id || null,
    resource_type: row.resource_type || 'raw',
    format: row.format || 'pdf',
    file_size_bytes: row.file_size_bytes ? Number(row.file_size_bytes) : null,
    sha256_checksum: row.sha256_checksum || null,
    total_articles: Number(row.total_articles || 0),
    total_article_pages: Number(row.total_article_pages || 0),
    front_matter_pages: Number(row.front_matter_pages || 0),
    total_book_pages: Number(row.total_book_pages || 0),
    article_pdf_sync_status: row.article_pdf_sync_status || 'not_started',
    article_pdf_sync_error: row.article_pdf_sync_error || null,
    error_message: row.error_message || null,
    metadata: row.metadata || {},
    generated_at: row.generated_at || null,
    published_at: row.published_at || null,
    created_at: row.created_at || null,
    updated_at: row.updated_at || null,
    view_url: row.public_id ? getVolumeBookViewUrl(row.public_id, row.resource_type) : null,
    download_url: row.public_id ? getVolumeBookDownloadUrl(row.public_id, row.resource_type) : null,
  }
}

/**
 * Saves an editor-approved draft article order for (publication_year, volume).
 */
export async function saveVolumeDraftOrder(publicationYear, volume, orderedManuscriptIds, userId, { ip } = {}) {
  if (!Array.isArray(orderedManuscriptIds) || orderedManuscriptIds.length === 0) {
    throw new AppError('ordered_manuscript_ids must be a non-empty array.', 400)
  }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await acquireVolumeAdvisoryLock(client, publicationYear, volume)

    const { allPublished, publicationYear: year, volume: vol } =
      await loadVolumeCandidateArticles(publicationYear, volume, client)

    if (allPublished.length === 0) {
      throw new AppError(`No published articles found for Volume ${vol} (${year}).`, 404)
    }

    const ordered = applyManualArticleOrder(allPublished, orderedManuscriptIds, { strict: true })

    await client.query(
      `DELETE FROM journal_volume_draft_orders
       WHERE publication_year = $1 AND volume = $2`,
      [year, vol]
    )

    for (let idx = 0; idx < ordered.length; idx++) {
      await client.query(
        `INSERT INTO journal_volume_draft_orders
           (publication_year, volume, manuscript_id, article_order, updated_by)
         VALUES ($1, $2, $3, $4, $5)`,
        [year, vol, ordered[idx].manuscript_id, idx + 1, userId || null]
      )
    }

    await writeVolumeAuditLog(client, {
      actorUserId: userId,
      action: 'volume_draft_order_updated',
      entityId: null,
      newValues: {
        publication_year: year,
        volume: vol,
        ordered_manuscript_ids: ordered.map((a) => a.manuscript_id),
      },
      ip,
    })

    await client.query('COMMIT')
    return {
      success: true,
      publication_year: year,
      volume: vol,
      ordered_manuscript_ids: ordered.map((a) => a.manuscript_id),
    }
  } catch (err) {
    await client.query('ROLLBACK')
    if (err instanceof AppError) throw err
    throw new AppError(err.message || 'Failed to save volume article order.', 400)
  } finally {
    client.release()
  }
}

/**
 * Generates a new volume book version (Draft -> Generating -> Ready, or Failed on error).
 * Does NOT make the volume book public; release is an explicit separate step.
 */
export async function generateVolumeBookVersion(
  publicationYear,
  volume,
  userId,
  options = {}
) {
  const {
    orderedManuscriptIds = null,
    pdfLoader = fetchCloudinaryPdfBuffer,
    uploader = uploadVolumeBookPdf,
    assetVerifier = verifyVolumeBookAsset,
    articleBookBufferRenderer = null,
    articleSourceLoader = null,
    ip = null,
  } = options

  const year = parseInt(publicationYear, 10)
  const vol = parseInt(volume, 10)
  if (!Number.isInteger(year) || !Number.isInteger(vol) || vol < 1) {
    throw new AppError('Valid publication_year and volume are required.', 400)
  }

  let bookId = null
  let nextVersion = 1

  // Phase A: Acquire lock, validate no active build is running, allocate version in 'generating'
  const initClient = await pool.connect()
  let orderedArticles = []
  let journal = {}
  try {
    await initClient.query('BEGIN')
    await acquireVolumeAdvisoryLock(initClient, year, vol)

    const activeGen = await initClient.query(
      `SELECT id, version FROM journal_volume_books
       WHERE publication_year = $1 AND volume = $2 AND status = 'generating'
       FOR UPDATE`,
      [year, vol]
    )
    if (activeGen.rows.length > 0) {
      throw new AppError(
        `Volume ${vol} (${year}) version ${activeGen.rows[0].version} is already generating.`,
        409
      )
    }

    const { allPublished, savedOrderIds } = await loadVolumeCandidateArticles(year, vol, initClient)
    if (allPublished.length === 0) {
      throw new AppError(`No published articles found for Volume ${vol} (${year}).`, 400)
    }

    orderedArticles = await orderEligibleCandidates(
      allPublished,
      orderedManuscriptIds,
      savedOrderIds,
      initClient
    )

    const notReady = orderedArticles.filter((a) => !a.pdf_ready)
    if (notReady.length > 0) {
      const details = notReady
        .map((a) => `${a.submission_number || a.title}: ${a.exclusion_reason}`)
        .join('; ')
      throw new AppError(`Cannot generate volume book while published articles lack valid PDFs: ${details}`, 400)
    }

    const verRes = await initClient.query(
      `SELECT COALESCE(MAX(version), 0)::int AS max_ver
       FROM journal_volume_books
       WHERE publication_year = $1 AND volume = $2`,
      [year, vol]
    )
    nextVersion = (verRes.rows[0]?.max_ver || 0) + 1

    const insertRes = await initClient.query(
      `INSERT INTO journal_volume_books
         (publication_year, volume, version, status, is_current, title, created_by)
       VALUES ($1, $2, $3, 'generating', false, $4, $5)
       RETURNING *`,
      [year, vol, nextVersion, `Volume ${vol} (${year})`, userId || null]
    )
    bookId = insertRes.rows[0].id
    journal = await loadJournalMetadata(initClient)

    await writeVolumeWorkflowLog(initClient, {
      eventName: 'volume_book_generation_started',
      status: 'processing',
      payload: { volume_book_id: bookId, publication_year: year, volume: vol, version: nextVersion },
    })

    await initClient.query('COMMIT')
  } catch (err) {
    await initClient.query('ROLLBACK')
    throw err
  } finally {
    initClient.release()
  }

  // Phase B: Download & validate PDFs, calculate pagination, render combined PDF, upload & verify
  try {
    const { inspected, errors } = await inspectCandidatesWithPdfs(orderedArticles, { pdfLoader })
    if (errors.length > 0) {
      const msg = errors.map((e) => `${e.submission_number || e.title}: ${e.reason}`).join('; ')
      const isTransientStorageFailure = errors.every((e) => e.statusCode && e.statusCode >= 500)
      throw new AppError(
        `Source PDF validation failed: ${msg}`,
        isTransientStorageFailure ? errors[0].statusCode : 400
      )
    }

    const pagination = await prepareBookArticlesWithUpdatedPagination(inspected, {
      publicationYear: year,
      volume: vol,
      articleBookBufferRenderer,
      articleSourceLoader,
    })
    const generatedAt = new Date()

    const rendered = await renderVolumeBookPdf({
      publicationYear: year,
      volume: vol,
      version: nextVersion,
      journal,
      articles: pagination.items,
      generatedAt,
    })

    const uploadResult = await uploader({
      pdfBuffer: rendered.pdfBuffer,
      year,
      volume: vol,
      version: nextVersion,
    })

    await assetVerifier({
      publicId: uploadResult.publicId,
      resourceType: uploadResult.resourceType,
      expectedBytes: rendered.fileSizeBytes,
    })

    // Phase C: Persist snapshot rows & mark book 'ready' in one transaction
    const saveClient = await pool.connect()
    try {
      await saveClient.query('BEGIN')
      await acquireVolumeAdvisoryLock(saveClient, year, vol)

      const updatedBookRes = await saveClient.query(
        `UPDATE journal_volume_books
         SET status = 'ready',
             public_id = $2,
             resource_type = $3,
             format = $4,
             file_size_bytes = $5,
             sha256_checksum = $6,
             total_articles = $7,
             total_article_pages = $8,
             front_matter_pages = $9,
             total_book_pages = $10,
             error_message = NULL,
             generated_at = $11,
             metadata = $12
         WHERE id = $1
         RETURNING *`,
        [
          bookId,
          uploadResult.publicId,
          uploadResult.resourceType,
          uploadResult.format || 'pdf',
          uploadResult.fileSizeBytes,
          rendered.sha256Checksum,
          pagination.totalArticles,
          pagination.totalArticlePages,
          rendered.frontMatterPages,
          rendered.totalBookPages,
          generatedAt.toISOString(),
          JSON.stringify({
            issues: [...new Set(pagination.items.map((a) => a.issue))].sort((a, b) => a - b),
          }),
        ]
      )

      for (const item of pagination.items) {
        await saveClient.query(
          `INSERT INTO journal_volume_book_articles
             (volume_book_id, publication_id, manuscript_id, publication_year, volume, issue,
              article_order, start_page, end_page, page_count, source_file_id, source_public_id,
              source_sha256, individual_pdf_status, article_title, submission_number, doi, authors_snapshot)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'pending', $14, $15, $16, $17)`,
          [
            bookId,
            item.publication_id,
            item.manuscript_id,
            year,
            vol,
            item.issue,
            item.article_order,
            item.start_page,
            item.end_page,
            item.page_count,
            item.document_file_id,
            item.file_record?.public_id || null,
            item.sourceSha256,
            item.title,
            item.submission_number || null,
            item.doi || null,
            JSON.stringify(item.authors || []),
          ]
        )
      }

      // Sync draft order to match the generated version
      await saveClient.query(
        `DELETE FROM journal_volume_draft_orders WHERE publication_year = $1 AND volume = $2`,
        [year, vol]
      )
      for (const item of pagination.items) {
        await saveClient.query(
          `INSERT INTO journal_volume_draft_orders
             (publication_year, volume, manuscript_id, article_order, updated_by)
           VALUES ($1, $2, $3, $4, $5)`,
          [year, vol, item.manuscript_id, item.article_order, userId || null]
        )
      }

      await writeVolumeAuditLog(saveClient, {
        actorUserId: userId,
        action: 'volume_book_generated',
        entityId: bookId,
        newValues: {
          publication_year: year,
          volume: vol,
          version: nextVersion,
          total_articles: pagination.totalArticles,
          total_article_pages: pagination.totalArticlePages,
          front_matter_pages: rendered.frontMatterPages,
          public_id: uploadResult.publicId,
        },
        ip,
      })

      await writeVolumeWorkflowLog(saveClient, {
        eventName: 'volume_book_generation_succeeded',
        status: 'success',
        payload: {
          volume_book_id: bookId,
          publication_year: year,
          volume: vol,
          version: nextVersion,
          total_book_pages: rendered.totalBookPages,
        },
      })

      await saveClient.query('COMMIT')

      return {
        volume_book: formatVolumeBookRow(updatedBookRes.rows[0]),
        articles: pagination.items.map((a) => ({
          publication_id: a.publication_id,
          manuscript_id: a.manuscript_id,
          submission_number: a.submission_number,
          title: a.title,
          issue: a.issue,
          article_order: a.article_order,
          start_page: a.start_page,
          end_page: a.end_page,
          page_count: a.page_count,
          volume_pagination_range: formatVolumePaginationRange(a.start_page, a.end_page),
          volume_pagination_label: formatVolumePaginationLabel(a.start_page, a.end_page),
        })),
      }
    } catch (dbErr) {
      await saveClient.query('ROLLBACK')
      throw dbErr
    } finally {
      saveClient.release()
    }
  } catch (err) {
    const details = extractErrorDetails(err)
    const safeMsg = details.message || 'Volume book generation failed.'
    await pool.query(
      `UPDATE journal_volume_books
       SET status = 'failed',
           error_message = $2
       WHERE id = $1`,
      [bookId, safeMsg]
    ).catch(() => {})

    await writeVolumeWorkflowLog(pool, {
      eventName: 'volume_book_generation_failed',
      status: 'failed',
      payload: { volume_book_id: bookId, publication_year: year, volume: vol, version: nextVersion },
      errorMessage: safeMsg,
    }).catch(() => {})

    if (err instanceof AppError) throw err
    throw new AppError(safeMsg, details.isTimeout ? 504 : 500)
  }
}

/**
 * Lists all volumes present in `publications` or `journal_volume_books` with summary status.
 */
export async function listVolumesSummary() {
  const { rows } = await pool.query(`
    WITH volume_keys AS (
      SELECT DISTINCT p.publication_year, p.volume
      FROM publications p
      JOIN manuscripts m ON m.id = p.manuscript_id
      WHERE m.current_status = 'published'
      UNION
      SELECT DISTINCT publication_year, volume
      FROM journal_volume_books
    )
    SELECT
      vk.publication_year,
      vk.volume,
      (
        SELECT COUNT(*)::int
        FROM publications p
        JOIN manuscripts m ON m.id = p.manuscript_id
        WHERE m.current_status = 'published'
          AND p.publication_year = vk.publication_year
          AND p.volume = vk.volume
      ) AS published_article_count,
      (
        SELECT COUNT(*)::int
        FROM publications p
        JOIN manuscripts m ON m.id = p.manuscript_id
        LEFT JOIN manuscript_files mf ON mf.id = p.document_file_id
        WHERE m.current_status = 'published'
          AND p.publication_year = vk.publication_year
          AND p.volume = vk.volume
          AND (
            p.document_status != 'ready'
            OR p.document_file_id IS NULL
            OR mf.id IS NULL
            OR mf.is_accessible = false
          )
      ) AS missing_pdf_count,
      COALESCE(
        (
          SELECT json_agg(DISTINCT p.issue ORDER BY p.issue)
          FROM publications p
          JOIN manuscripts m ON m.id = p.manuscript_id
          WHERE m.current_status = 'published'
            AND p.publication_year = vk.publication_year
            AND p.volume = vk.volume
        ),
        '[]'
      ) AS issues,
      (
        SELECT row_to_json(cb)
        FROM (
          SELECT * FROM journal_volume_books b
          WHERE b.publication_year = vk.publication_year
            AND b.volume = vk.volume
            AND b.is_current = true
            AND b.status = 'published'
          LIMIT 1
        ) cb
      ) AS current_book,
      (
        SELECT row_to_json(lb)
        FROM (
          SELECT * FROM journal_volume_books b
          WHERE b.publication_year = vk.publication_year
            AND b.volume = vk.volume
          ORDER BY b.version DESC
          LIMIT 1
        ) lb
      ) AS latest_book
    FROM volume_keys vk
    ORDER BY vk.publication_year DESC, vk.volume DESC
  `)

  const results = []
  for (const r of rows) {
    const currentBook = formatVolumeBookRow(r.current_book)
    const latestBook = formatVolumeBookRow(r.latest_book)
    const staleness = currentBook
      ? await detectVolumeBookStaleness(currentBook.id)
      : { is_stale: false, stale_reasons: [] }

    results.push({
      publication_year: Number(r.publication_year),
      volume: Number(r.volume),
      issues: Array.isArray(r.issues) ? r.issues : [],
      published_article_count: Number(r.published_article_count || 0),
      missing_pdf_count: Number(r.missing_pdf_count || 0),
      status: latestBook?.status || 'draft',
      current_book: currentBook,
      latest_book: latestBook,
      is_stale: staleness.is_stale,
      stale_reasons: staleness.stale_reasons,
    })
  }

  return results
}

/**
 * Returns version history and per-article snapshot details for a volume.
 */
export async function getVolumeBookDetails(publicationYear, volume) {
  const year = parseInt(publicationYear, 10)
  const vol = parseInt(volume, 10)
  if (!Number.isInteger(year) || !Number.isInteger(vol) || vol < 1) {
    throw new AppError('Invalid publication year or volume number.', 400)
  }

  const booksRes = await pool.query(
    `SELECT * FROM journal_volume_books
     WHERE publication_year = $1 AND volume = $2
     ORDER BY version DESC`,
    [year, vol]
  )

  const versions = []
  for (const b of booksRes.rows) {
    const articlesRes = await pool.query(
      `SELECT * FROM journal_volume_book_articles
       WHERE volume_book_id = $1
       ORDER BY article_order ASC`,
      [b.id]
    )
    const formatted = formatVolumeBookRow(b)
    if (b.status === 'ready' || (b.is_current && b.status === 'published')) {
      const staleness = await detectVolumeBookStaleness(b.id)
      formatted.is_stale = staleness.is_stale
      formatted.stale_reasons = staleness.stale_reasons
    } else {
      formatted.is_stale = false
      formatted.stale_reasons = []
    }
    formatted.articles = articlesRes.rows.map((a) => ({
      ...a,
      volume_pagination_range: formatVolumePaginationRange(a.start_page, a.end_page),
      volume_pagination_label: formatVolumePaginationLabel(a.start_page, a.end_page),
    }))
    versions.push(formatted)
  }

  return {
    publication_year: year,
    volume: vol,
    versions,
    current_version: versions.find((v) => v.is_current && v.status === 'published') || null,
    latest_version: versions[0] || null,
  }
}

/**
 * Regenerates standalone article PDFs for any articles in a published volume book
 * whose individual_pdf_status is not yet 'updated'. Idempotent & safe on retries.
 */
export async function syncVolumeArticlePaginationPdfs(volumeBookId, userId, options = {}) {
  const {
    articlePdfRegenerator = generatePublishedManuscriptPdf,
    ip = null,
  } = options

  const bookRes = await pool.query(
    `SELECT * FROM journal_volume_books WHERE id = $1`,
    [volumeBookId]
  )
  const book = bookRes.rows[0]
  if (!book) {
    throw new AppError('Volume book not found.', 404)
  }
  if (book.status !== 'published' || !book.is_current) {
    throw new AppError('Individual article PDFs can only be updated for the current published volume book.', 400)
  }

  await pool.query(
    `UPDATE journal_volume_books
     SET article_pdf_sync_status = 'syncing',
         article_pdf_sync_error = NULL
     WHERE id = $1`,
    [volumeBookId]
  )

  const articlesRes = await pool.query(
    `SELECT * FROM journal_volume_book_articles
     WHERE volume_book_id = $1
     ORDER BY article_order ASC`,
    [volumeBookId]
  )

  // Check if any article already has a live synced individual PDF matching exact (start_page, end_page)
  // from a previously published version in this same (publication_year, volume), so unchanged articles
  // do not need redundant regeneration unless forceAll is requested.
  const prevSyncedByManuscript = new Map()
  if (!options.forceAll) {
    const prevRes = await pool
      .query(
        `SELECT jvba.manuscript_id, jvba.publication_id, jvba.issue, jvba.start_page, jvba.end_page,
                jvba.page_count, jvba.source_file_id, jvba.source_public_id,
                p.document_status, p.document_file_id
         FROM journal_volume_book_articles jvba
         JOIN journal_volume_books jvb ON jvb.id = jvba.volume_book_id
         JOIN publications p ON p.manuscript_id = jvba.manuscript_id
         WHERE jvb.publication_year = $1
           AND jvb.volume = $2
           AND jvb.id != $3
           AND jvb.status IN ('published', 'superseded')
           AND jvba.individual_pdf_status = 'updated'
           AND COALESCE(jvba.source_manuscript_deleted, false) = false
           AND jvba.manuscript_id IS NOT NULL
           AND (jvba.publication_id IS NULL OR jvba.publication_id = p.id)
           AND (jvba.issue IS NULL OR p.issue IS NULL OR jvba.issue = p.issue)
         ORDER BY jvb.version DESC`,
        [book.publication_year, book.volume, volumeBookId]
      )
      .catch(() => ({ rows: [] }))

    for (const r of prevRes?.rows || []) {
      const key = String(r.manuscript_id)
      if (!prevSyncedByManuscript.has(key)) {
        prevSyncedByManuscript.set(key, r)
      }
    }
  }

  const failures = []
  let updatedCount = 0

  for (const art of articlesRes.rows) {
    if (art.individual_pdf_status === 'updated' && !options.forceAll) {
      updatedCount += 1
      continue
    }

    const prevSync = art.manuscript_id ? prevSyncedByManuscript.get(String(art.manuscript_id)) : null
    const paginationUnchangedAndSynced = Boolean(
      !options.forceAll &&
      prevSync &&
      Number(prevSync.start_page) === Number(art.start_page) &&
      Number(prevSync.end_page) === Number(art.end_page) &&
      (!prevSync.page_count || !art.page_count || Number(prevSync.page_count) === Number(art.page_count)) &&
      (!prevSync.issue || !art.issue || Number(prevSync.issue) === Number(art.issue)) &&
      prevSync.document_status === 'ready' &&
      prevSync.document_file_id &&
      prevSync.source_file_id &&
      String(prevSync.document_file_id) === String(prevSync.source_file_id) &&
      (!art.source_file_id || String(art.source_file_id) === String(prevSync.document_file_id))
    )

    if (paginationUnchangedAndSynced) {
      updatedCount += 1
      await pool.query(
        `UPDATE journal_volume_book_articles
         SET individual_pdf_status = 'updated',
             individual_pdf_error = NULL,
             individual_pdf_updated_at = now(),
             source_file_id = COALESCE($2, source_file_id),
             source_public_id = COALESCE($3, source_public_id)
         WHERE id = $1`,
        [art.id, prevSync.source_file_id || null, prevSync.source_public_id || null]
      )
      continue
    }

    if (!art.manuscript_id) {
      const msg = 'Manuscript record is missing.'
      failures.push({
        manuscript_id: null,
        submission_number: art.submission_number,
        title: art.article_title,
        error: msg,
      })
      await pool.query(
        `UPDATE journal_volume_book_articles
         SET individual_pdf_status = 'failed',
             individual_pdf_error = $2
         WHERE id = $1`,
        [art.id, msg]
      )
      continue
    }

    try {
      const res = await articlePdfRegenerator(art.manuscript_id, userId, {
        volumePagination: {
          start_page: art.start_page,
          end_page: Number(art.page_count) >= 1 ? Number(art.start_page) + Number(art.page_count) - 1 : art.end_page,
          page_count: art.page_count,
          volume_book_id: book.id,
          publication_year: book.publication_year,
          volume: book.volume,
          issue: art.issue,
        },
        versionTag: `vol${book.volume}-v${book.version}-p${art.start_page}-${art.end_page}-${Date.now()}`,
        preserveWorkingPdfOnFailure: true,
        ...(options.articleUploader ? { uploader: options.articleUploader } : {}),
        ...(options.articleSourceLoader ? { sourceLoader: options.articleSourceLoader } : {}),
      })

      if (res && res.success) {
        updatedCount += 1
        await pool.query(
          `UPDATE journal_volume_book_articles
           SET individual_pdf_status = 'updated',
               individual_pdf_error = NULL,
               individual_pdf_updated_at = now(),
               source_file_id = COALESCE($2, source_file_id),
               source_public_id = COALESCE($3, source_public_id)
           WHERE id = $1`,
          [art.id, res.file_id || null, res.public_id || null]
        )
      } else {
        const msg = res?.error || 'Individual article PDF regeneration returned failure.'
        failures.push({
          manuscript_id: art.manuscript_id,
          submission_number: art.submission_number,
          title: art.article_title,
          error: msg,
        })
        await pool.query(
          `UPDATE journal_volume_book_articles
           SET individual_pdf_status = 'failed',
               individual_pdf_error = $2
           WHERE id = $1`,
          [art.id, msg]
        )
      }
    } catch (err) {
      const msg = err?.message || 'Individual article PDF regeneration failed.'
      failures.push({
        manuscript_id: art.manuscript_id,
        submission_number: art.submission_number,
        title: art.article_title,
        error: msg,
      })
      await pool.query(
        `UPDATE journal_volume_book_articles
         SET individual_pdf_status = 'failed',
             individual_pdf_error = $2
         WHERE id = $1`,
        [art.id, msg]
      )
    }
  }

  const totalCount = articlesRes.rows.length
  let syncStatus = 'completed'
  let syncError = null
  if (failures.length > 0) {
    syncStatus = updatedCount > 0 ? 'partial' : 'failed'
    syncError = failures.map((f) => `${f.submission_number || f.title}: ${f.error}`).join('; ')
  }

  const finalBookRes = await pool.query(
    `UPDATE journal_volume_books
     SET article_pdf_sync_status = $2,
         article_pdf_sync_error = $3
     WHERE id = $1
     RETURNING *`,
    [volumeBookId, syncStatus, syncError]
  )

  await writeVolumeAuditLog(pool, {
    actorUserId: userId,
    action: syncStatus === 'completed' ? 'volume_article_pdfs_synced' : 'volume_article_pdfs_partial',
    entityId: volumeBookId,
    newValues: {
      sync_status: syncStatus,
      total: totalCount,
      updated: updatedCount,
      failed: failures.length,
    },
    ip,
  })

  await writeVolumeWorkflowLog(pool, {
    eventName: 'volume_article_pdfs_sync_finished',
    status: syncStatus === 'completed' ? 'success' : 'failed',
    payload: {
      volume_book_id: volumeBookId,
      sync_status: syncStatus,
      updated: updatedCount,
      failed: failures.length,
    },
    errorMessage: syncError,
  })

  return {
    volume_book: formatVolumeBookRow(finalBookRes.rows[0]),
    sync_summary: {
      status: syncStatus,
      total: totalCount,
      updated: updatedCount,
      failed: failures.length,
      failures,
    },
  }
}

/**
 * Atomically promotes a 'ready' volume book version to 'published' (and is_current = true),
 * supersedes any prior current version, and triggers standalone article PDF pagination updates.
 */
export async function publishVolumeBookVersion(volumeBookId, userId, options = {}) {
  const { assetVerifier = verifyVolumeBookAsset, ip = null } = options

  const lookup = await pool.query(
    `SELECT publication_year, volume, status, is_current, article_pdf_sync_status
     FROM journal_volume_books
     WHERE id = $1`,
    [volumeBookId]
  )
  if (lookup.rows.length === 0) {
    throw new AppError('Volume book version not found.', 404)
  }

  const targetMeta = lookup.rows[0]

  // Idempotent retry if already current published and only individual PDFs need syncing
  if (targetMeta.status === 'published' && targetMeta.is_current) {
    if (targetMeta.article_pdf_sync_status === 'completed' && !options.forceAll) {
      const details = await getVolumeBookDetails(targetMeta.publication_year, targetMeta.volume)
      return {
        volume_book: details.current_version,
        sync_summary: {
          status: 'completed',
          total: details.current_version?.total_articles || 0,
          updated: details.current_version?.total_articles || 0,
          failed: 0,
          failures: [],
        },
      }
    }
    return syncVolumeArticlePaginationPdfs(volumeBookId, userId, options)
  }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await acquireVolumeAdvisoryLock(client, targetMeta.publication_year, targetMeta.volume)

    const bookRes = await client.query(
      `SELECT * FROM journal_volume_books WHERE id = $1 FOR UPDATE`,
      [volumeBookId]
    )
    const book = bookRes.rows[0]
    if (!book) {
      throw new AppError('Volume book version not found.', 404)
    }

    if (book.status !== 'ready') {
      throw new AppError(
        `Only a 'ready' volume book version can be published (current status: '${book.status}').`,
        409
      )
    }

    if (!book.public_id) {
      throw new AppError('Volume book is missing uploaded PDF storage metadata.', 400)
    }

    const staleness = await detectVolumeBookStaleness(book.id, client)
    if (staleness.is_stale) {
      throw new AppError(
        `This volume book version is stale and must be rebuilt before release: ${staleness.stale_reasons.join(' ')}`,
        409
      )
    }

    await assetVerifier({
      publicId: book.public_id,
      resourceType: book.resource_type || 'raw',
      expectedBytes: book.file_size_bytes ? Number(book.file_size_bytes) : undefined,
    })

    // Supersede any existing current published version for this (publication_year, volume)
    await client.query(
      `UPDATE journal_volume_books
       SET status = 'superseded',
           is_current = false
       WHERE publication_year = $1
         AND volume = $2
         AND is_current = true
         AND id != $3`,
      [book.publication_year, book.volume, book.id]
    )

    await client.query(
      `UPDATE journal_volume_books
       SET status = 'published',
           is_current = true,
           published_by = $2,
           published_at = now(),
           article_pdf_sync_status = 'syncing'
       WHERE id = $1`,
      [book.id, userId || null]
    )

    // Synchronize exact article pagination from this newly published volume version
    // onto matching individual publications records in this (publication_year, volume) only.
    await client.query(
      `UPDATE publications p
       SET volume_start_page = jvba.start_page,
           volume_end_page = (jvba.start_page + jvba.page_count - 1),
           volume_book_id = $1
       FROM journal_volume_book_articles jvba
       JOIN manuscripts m ON m.id = jvba.manuscript_id
       WHERE jvba.volume_book_id = $1
         AND COALESCE(jvba.source_manuscript_deleted, false) = false
         AND (
           (jvba.publication_id = p.id AND (jvba.manuscript_id IS NULL OR jvba.manuscript_id = p.manuscript_id))
           OR (jvba.publication_id IS NULL AND jvba.manuscript_id = p.manuscript_id)
         )
         AND p.publication_year = $2
         AND p.volume = $3
         AND (jvba.issue IS NULL OR p.issue IS NULL OR jvba.issue = p.issue)
         AND m.current_status = 'published'`,
      [book.id, book.publication_year, book.volume]
    )

    // Clear stale pagination on any publication in the same (publication_year, volume)
    // that was excluded/not included in this latest published volume version.
    await client.query(
      `UPDATE publications p
       SET volume_start_page = NULL,
           volume_end_page = NULL,
           volume_book_id = NULL
       WHERE p.publication_year = $2
         AND p.volume = $3
         AND NOT EXISTS (
           SELECT 1
           FROM journal_volume_book_articles jvba
           WHERE jvba.volume_book_id = $1
             AND COALESCE(jvba.source_manuscript_deleted, false) = false
             AND (
               (jvba.publication_id = p.id AND (jvba.manuscript_id IS NULL OR jvba.manuscript_id = p.manuscript_id))
               OR (jvba.publication_id IS NULL AND jvba.manuscript_id = p.manuscript_id)
             )
             AND (jvba.issue IS NULL OR p.issue IS NULL OR jvba.issue = p.issue)
         )`,
      [book.id, book.publication_year, book.volume]
    )

    await writeVolumeAuditLog(client, {
      actorUserId: userId,
      action: 'volume_book_published',
      entityId: book.id,
      newValues: {
        publication_year: book.publication_year,
        volume: book.volume,
        version: book.version,
        public_id: book.public_id,
      },
      ip,
    })

    await writeVolumeWorkflowLog(client, {
      eventName: 'volume_book_published',
      status: 'success',
      payload: {
        volume_book_id: book.id,
        publication_year: book.publication_year,
        volume: book.volume,
        version: book.version,
      },
    })

    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }

  return syncVolumeArticlePaginationPdfs(volumeBookId, userId, options)
}

/**
 * Retries a failed volume book build (by generating a new version) or retries
 * pending/failed standalone article PDF pagination updates on a published book.
 */
export async function retryVolumeBook(volumeBookId, userId, options = {}) {
  const res = await pool.query(
    `SELECT * FROM journal_volume_books WHERE id = $1`,
    [volumeBookId]
  )
  const book = res.rows[0]
  if (!book) {
    throw new AppError('Volume book not found.', 404)
  }

  if (book.status === 'failed') {
    return generateVolumeBookVersion(book.publication_year, book.volume, userId, options)
  }

  if (book.status === 'published' && book.is_current) {
    return syncVolumeArticlePaginationPdfs(book.id, userId, options)
  }

  throw new AppError(
    `Retry is not applicable for volume book in '${book.status}' status.`,
    400
  )
}

export async function getVolumeBookVersionById(volumeBookId) {
  const res = await pool.query(
    `SELECT * FROM journal_volume_books WHERE id = $1`,
    [volumeBookId]
  )
  if (res.rows.length === 0) {
    throw new AppError('Volume book version not found.', 404)
  }
  const book = formatVolumeBookRow(res.rows[0])
  const articlesRes = await pool.query(
    `SELECT * FROM journal_volume_book_articles
     WHERE volume_book_id = $1
     ORDER BY article_order ASC`,
    [volumeBookId]
  )
  const staleness = await detectVolumeBookStaleness(volumeBookId)
  book.is_stale = staleness.is_stale
  book.stale_reasons = staleness.stale_reasons
  book.articles = articlesRes.rows.map((a) => ({
    ...a,
    volume_pagination_range: formatVolumePaginationRange(a.start_page, a.end_page),
    volume_pagination_label: formatVolumePaginationLabel(a.start_page, a.end_page),
  }))
  return book
}

/**
 * Public-safe list of currently released volume books ONLY.
 */
export async function listPublicVolumeBooks() {
  const { rows } = await pool.query(
    `SELECT *
     FROM journal_volume_books
     WHERE is_current = true
       AND status = 'published'
     ORDER BY publication_year DESC, volume DESC`
  )
  return rows.map((row) => {
    const formatted = formatVolumeBookRow(row)
    return {
      id: formatted.id,
      publication_year: formatted.publication_year,
      volume: formatted.volume,
      version: formatted.version,
      status: formatted.status,
      title: formatted.title,
      total_articles: formatted.total_articles,
      total_article_pages: formatted.total_article_pages,
      front_matter_pages: formatted.front_matter_pages,
      total_book_pages: formatted.total_book_pages,
      issues: formatted.metadata?.issues || [],
      published_at: formatted.published_at,
      view_url: formatted.view_url,
      download_url: formatted.download_url,
    }
  })
}

/**
 * Public-safe single current released volume book by (publication_year, volume).
 */
export async function getPublicVolumeBook(publicationYear, volume) {
  const year = parseInt(publicationYear, 10)
  const vol = parseInt(volume, 10)
  if (!Number.isInteger(year) || !Number.isInteger(vol) || vol < 1) {
    return null
  }

  const { rows } = await pool.query(
    `SELECT *
     FROM journal_volume_books
     WHERE publication_year = $1
       AND volume = $2
       AND is_current = true
       AND status = 'published'
     LIMIT 1`,
    [year, vol]
  )
  if (rows.length === 0) return null

  const formatted = formatVolumeBookRow(rows[0])
  return {
    id: formatted.id,
    publication_year: formatted.publication_year,
    volume: formatted.volume,
    version: formatted.version,
    status: formatted.status,
    title: formatted.title,
    total_articles: formatted.total_articles,
    total_article_pages: formatted.total_article_pages,
    front_matter_pages: formatted.front_matter_pages,
    total_book_pages: formatted.total_book_pages,
    issues: formatted.metadata?.issues || [],
    published_at: formatted.published_at,
    view_url: formatted.view_url,
    download_url: formatted.download_url,
  }
}
