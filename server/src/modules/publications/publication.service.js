import { PDFDocument } from 'pdf-lib'
import pool from '../../config/db.js'
import { AppError } from '../../shared/errors/AppError.js'
import { generateToken, buildAppUrl, buildServerUrl } from '../email/email.utils.js'
import { EventKeys } from '../notification/notification.events.js'
import { renderCertificatePdf, formatCertificateName } from './certificate.renderer.js'
import { uploadCertificatePdf } from './certificate.storage.js'
import { buildCertificateQrUrl } from './certificate.urls.js'
import { sendPublicationCertificate } from '../notification/manuscript-notification.service.js'
import { isCertificateGenerationEnabled } from './certificate-config.service.js'

const DEFAULT_VOLUME = 1
const DEFAULT_ISSUE = 1

export const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

export function getCurrentMonthName(date = new Date()) {
  return MONTH_NAMES[date.getMonth()]
}

export function normalizeMonthName(value, fallback = null) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return fallback
  }
  const clean = String(value).trim().toLowerCase()
  const matched = MONTH_NAMES.find((m) => m.toLowerCase() === clean)
  if (!matched) {
    throw new AppError(`Invalid month '${value}'. Must be one of January–December.`, 400)
  }
  return matched
}

function twoDigitYear(value) {
  const num = Number(value)
  if (!Number.isFinite(num)) return '00'
  return String(Math.abs(Math.trunc(num))).padStart(2, '0').slice(-2)
}

function normalizeName(value) {
  return String(value ?? '')
    .replace(/\bundefined\b/gi, '')
    .replace(/\bnull\b/gi, '')
    .replace(/^for\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function isGenericAuthor(name) {
  if (!name) return true
  const lower = String(name).trim().toLowerCase()
  return (
    lower === '' ||
    lower === 'author' ||
    lower === 'author name' ||
    lower === 'undefined' ||
    lower === 'null'
  )
}

export function resolveCertificateAuthorName(author = {}) {
  if (!author) return 'Author'

  // Snapshot name from manuscript_authors
  const snapshotFirst = normalizeName(author.first_name)
  const snapshotLast = normalizeName(author.last_name)
  const snapshotFull = normalizeName([snapshotFirst, snapshotLast].filter(Boolean).join(' '))

  // Profile name from joined user profile
  const profileFirst = normalizeName(
    author.profile_first_name || author.author_profile_first_name || author.user_first_name
  )
  const profileLast = normalizeName(
    author.profile_last_name || author.author_profile_last_name || author.user_last_name
  )
  const profileFull = normalizeName([profileFirst, profileLast].filter(Boolean).join(' '))

  // Profile display name
  const profileDisplayName = normalizeName(
    author.profile_display_name || author.author_display_name || author.display_name
  )

  // Submitter name if joined
  const submitterFirst = normalizeName(author.submitter_first_name)
  const submitterLast = normalizeName(author.submitter_last_name)
  const submitterFull = normalizeName([submitterFirst, submitterLast].filter(Boolean).join(' '))
  const submitterDisplayName = normalizeName(author.submitter_display_name)

  // Explicit passed name
  const explicitName = normalizeName(author.author_name || author.name)

  // 1. Snapshot has non-generic full name with both first and last name
  if (!isGenericAuthor(snapshotFull) && snapshotFirst && snapshotLast) {
    return formatCertificateName(snapshotFull)
  }

  // 2. User profile has non-generic name with both first and last name
  if (!isGenericAuthor(profileFull) && profileFirst && profileLast) {
    return formatCertificateName(profileFull)
  }

  // 3. Submitter has non-generic name with both first and last name
  if (!isGenericAuthor(submitterFull) && submitterFirst && submitterLast) {
    return formatCertificateName(submitterFull)
  }

  // 4. Snapshot non-generic name (even if single name)
  if (!isGenericAuthor(snapshotFull)) {
    return formatCertificateName(snapshotFull)
  }

  // 5. Profile non-generic name
  if (!isGenericAuthor(profileFull)) {
    return formatCertificateName(profileFull)
  }

  // 6. Profile display name
  if (!isGenericAuthor(profileDisplayName)) {
    return formatCertificateName(profileDisplayName)
  }

  // 7. Submitter single/display name
  if (!isGenericAuthor(submitterFull)) {
    return formatCertificateName(submitterFull)
  }
  if (!isGenericAuthor(submitterDisplayName)) {
    return formatCertificateName(submitterDisplayName)
  }

  // 8. Explicit author_name / name
  if (!isGenericAuthor(explicitName)) {
    return formatCertificateName(explicitName)
  }

  // 9. Derive from email username if available
  const email = author.email || author.profile_email || author.author_profile_email
  if (email && typeof email === 'string' && email.includes('@')) {
    const localPart = email.split('@')[0].replace(/[._0-9-]+/g, ' ').trim()
    if (!isGenericAuthor(localPart)) {
      return formatCertificateName(localPart)
    }
  }

  return 'Author'
}

/**
 * Certificate No. = AIRP-{YY}-{ARTICLE_NO}, reusing the existing Article No.
 * (manuscripts.submission_number). No separate certificate sequence is used.
 *
 * Example: submission_number = IJIDCR-26-00001, year = 2026
 *          -> AIRP-26-IJIDCR-26-00001
 */
export function buildCertificateNumber(submissionNumber, publicationYear) {
  const articleNo = String(submissionNumber || '').trim()
  if (!articleNo) {
    throw new AppError('Article Number (submission_number) is missing.', 400)
  }
  return `AIRP-${twoDigitYear(publicationYear)}-${articleNo}`
}

export function validatePublicationMetadata(metadata = {}) {
  const volume =
    metadata.volume === undefined || metadata.volume === null || metadata.volume === ''
      ? DEFAULT_VOLUME
      : Number(metadata.volume)
  const issue =
    metadata.issue === undefined || metadata.issue === null || metadata.issue === ''
      ? DEFAULT_ISSUE
      : Number(metadata.issue)

  if (!Number.isInteger(volume) || volume <= 0) {
    throw new AppError('Volume must be a positive integer.', 400)
  }
  if (!Number.isInteger(issue) || issue <= 0) {
    throw new AppError('Issue must be a positive integer.', 400)
  }

  const doi = metadata.doi && typeof metadata.doi === 'string' ? metadata.doi.trim() || null : null
  const articleUrl =
    metadata.article_url && typeof metadata.article_url === 'string'
      ? metadata.article_url.trim() || null
      : null

  const defaultMonth = getCurrentMonthName()
  const rawFrom = metadata.published_month_from ?? metadata.from_month ?? metadata.month_from
  const rawTo = metadata.published_month_to ?? metadata.to_month ?? metadata.month_to
  const publishedMonthFrom = normalizeMonthName(rawFrom, defaultMonth)
  const publishedMonthTo = normalizeMonthName(rawTo, publishedMonthFrom)

  return {
    volume,
    issue,
    publicationYear: new Date().getFullYear(),
    publishedMonthFrom,
    publishedMonthTo,
    doi,
    articleUrl,
  }
}

async function writeWorkflowLog(target, { manuscriptId, eventName, status, payload, errorMessage }) {
  await target.query(
    `INSERT INTO workflow_logs (workflow_name, manuscript_id, event_name, source, status, payload, error_message)
     VALUES ('publication', $1, $2, 'publish', $3, $4, $5)`,
    [manuscriptId, eventName, status, JSON.stringify(payload || {}), errorMessage || null]
  )
}

/**
 * Creates or updates the authoritative publication record.
 * Concurrency-safe & idempotent: updates missing DOI fields for pre-existing rows
 * without ever overwriting an already assigned DOI.
 */
export async function createPublicationRow(client, {
  manuscriptId,
  editorId,
  volume,
  issue,
  publicationYear,
  publishedMonthFrom = null,
  publishedMonthTo = null,
  doi = null,
  doiSuffix = null,
  doiStatus = 'not_assigned',
  doiEnvironment = 'test',
  doiBatchId = null,
  doiDepositFilename = null,
  articleUrl = null,
}) {
  const result = await client.query(
    `INSERT INTO publications
       (manuscript_id, volume, issue, publication_year, published_month_from, published_month_to, doi, doi_suffix, doi_status, doi_environment, doi_batch_id, doi_deposit_filename, article_url, published_at, published_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, now(), $14)
     ON CONFLICT (manuscript_id) DO UPDATE
       SET volume = EXCLUDED.volume,
           issue = EXCLUDED.issue,
           publication_year = EXCLUDED.publication_year,
           published_month_from = COALESCE(EXCLUDED.published_month_from, publications.published_month_from),
           published_month_to = COALESCE(EXCLUDED.published_month_to, publications.published_month_to),
           doi = COALESCE(publications.doi, EXCLUDED.doi),
           doi_suffix = COALESCE(publications.doi_suffix, EXCLUDED.doi_suffix),
           doi_status = CASE
             WHEN publications.doi IS NULL AND EXCLUDED.doi IS NOT NULL THEN EXCLUDED.doi_status
             ELSE publications.doi_status
           END,
           doi_environment = COALESCE(publications.doi_environment, EXCLUDED.doi_environment),
           doi_batch_id = COALESCE(publications.doi_batch_id, EXCLUDED.doi_batch_id),
           doi_deposit_filename = COALESCE(publications.doi_deposit_filename, EXCLUDED.doi_deposit_filename),
           article_url = COALESCE(publications.article_url, EXCLUDED.article_url),
           published_by = COALESCE(publications.published_by, EXCLUDED.published_by),
           updated_at = now()
     RETURNING *`,
    [
      manuscriptId,
      volume,
      issue,
      publicationYear,
      publishedMonthFrom,
      publishedMonthTo,
      doi,
      doiSuffix,
      doiStatus,
      doiEnvironment,
      doiBatchId,
      doiDepositFilename,
      articleUrl,
      editorId,
    ]
  )
  return result.rows[0]
}

/**
 * Creates one certificate record per manuscript author inside the publish
 * transaction. Idempotent per (manuscript_id, author_id). Verification tokens
 * are unpredictable random base64url strings. Certificate rows are created as
 * 'pending'; PDF generation happens after commit so storage/email failures
 * never corrupt the transaction.
 */
export async function createCertificateRows(client, { manuscriptId, submissionNumber, publicationYear }) {
  // Serialize certificate row creation per manuscript to prevent concurrent duplicate allocations
  await client.query(`SELECT id FROM manuscripts WHERE id = $1 FOR UPDATE`, [manuscriptId])

  // Sync any authors with missing user_id or first/last name with users table
  await client.query(`
    UPDATE manuscript_authors ma
    SET user_id = COALESCE(ma.user_id, u.id),
        first_name = COALESCE(NULLIF(TRIM(ma.first_name), ''), NULLIF(TRIM(ma.first_name), 'Author'), u.first_name),
        last_name = COALESCE(NULLIF(TRIM(ma.last_name), ''), u.last_name),
        institution = COALESCE(NULLIF(TRIM(ma.institution), ''), u.institution),
        department = COALESCE(NULLIF(TRIM(ma.department), ''), u.department),
        country = COALESCE(NULLIF(TRIM(ma.country), ''), u.country),
        orcid_id = COALESCE(ma.orcid_id, u.orcid_id)
    FROM users u
    WHERE ma.manuscript_id = $1
      AND (ma.user_id = u.id OR (ma.user_id IS NULL AND LOWER(TRIM(ma.email)) = LOWER(TRIM(u.email))))
  `, [manuscriptId])

  let authorsResult = await client.query(
    `SELECT id FROM manuscript_authors
     WHERE manuscript_id = $1
     ORDER BY author_order ASC`,
    [manuscriptId]
  )
  let authors = authorsResult.rows

  if (authors.length === 0) {
    const submitterRes = await client.query(
      `SELECT u.id, u.first_name, u.last_name, u.display_name, u.email, u.institution, u.department, u.country, u.orcid_id
       FROM manuscripts m
       JOIN users u ON u.id = m.submitted_by
       WHERE m.id = $1`,
      [manuscriptId]
    )
    if (submitterRes.rows.length > 0) {
      const u = submitterRes.rows[0]
      let fName = u.first_name?.trim() || ''
      let lName = u.last_name?.trim() || ''
      if (!fName && !lName && u.display_name) {
        const parts = u.display_name.trim().split(/\s+/)
        fName = parts[0] || ''
        lName = parts.slice(1).join(' ') || ''
      }
      const ins = await client.query(
        `INSERT INTO manuscript_authors
           (manuscript_id, user_id, author_order, first_name, last_name, email, institution, department, country, orcid_id, is_corresponding)
         VALUES ($1, $2, 1, $3, $4, $5, $6, $7, $8, $9, true)
         RETURNING id`,
        [manuscriptId, u.id, fName || 'Author', lName || '', u.email, u.institution, u.department, u.country, u.orcid_id]
      )
      if (ins.rows[0]) {
        authors = [ins.rows[0]]
      }
    }
  }

  // If single author with generic Author name, sync from manuscript submitter
  await client.query(`
    UPDATE manuscript_authors ma
    SET user_id = COALESCE(ma.user_id, u.id),
        first_name = COALESCE(NULLIF(TRIM(u.first_name), ''), ma.first_name),
        last_name = COALESCE(NULLIF(TRIM(u.last_name), ''), ma.last_name)
    FROM manuscripts m
    JOIN users u ON u.id = m.submitted_by
    WHERE ma.manuscript_id = $1
      AND ma.manuscript_id = m.id
      AND (ma.first_name IS NULL OR TRIM(ma.first_name) = '' OR LOWER(TRIM(ma.first_name)) = 'author')
      AND (SELECT COUNT(*) FROM manuscript_authors sub_ma WHERE sub_ma.manuscript_id = ma.manuscript_id) = 1
  `, [manuscriptId])

  // Preserve any previously allocated certificate number for this manuscript across retries
  const existingNumberRes = await client.query(
    `SELECT certificate_number
     FROM publication_certificates
     WHERE manuscript_id = $1
     ORDER BY created_at ASC
     LIMIT 1`,
    [manuscriptId]
  )

  const validSubNumber = submissionNumber || `SUB-${String(manuscriptId).slice(0, 8).toUpperCase()}`
  const certificateNumber =
    existingNumberRes.rows[0]?.certificate_number ||
    buildCertificateNumber(validSubNumber, publicationYear)

  if (!existingNumberRes.rows[0]?.certificate_number) {
    const collisionRes = await client.query(
      `SELECT manuscript_id
       FROM publication_certificates
       WHERE certificate_number = $1
         AND manuscript_id <> $2
       LIMIT 1`,
      [certificateNumber, manuscriptId]
    )
    if (collisionRes.rows.length > 0) {
      throw new AppError(`Certificate number '${certificateNumber}' is already allocated to another manuscript.`, 409)
    }
  }

  const certificates = []

  for (const author of authors) {
    const token = generateToken('long')
    const result = await client.query(
      `INSERT INTO publication_certificates
         (manuscript_id, author_id, certificate_number, verification_token, status, pdf_status, email_status, workflow_status)
       VALUES ($1, $2, $3, $4, 'pending', 'pending', 'pending', 'pending')
       ON CONFLICT (manuscript_id, author_id) DO NOTHING
       RETURNING *`,
      [manuscriptId, author.id, certificateNumber, token]
    )
    if (result.rows[0]) certificates.push(result.rows[0])
  }

  return { authors, certificates, certificateNumber }
}

export async function getPublicationForManuscript(manuscriptId) {
  const result = await pool.query('SELECT * FROM publications WHERE manuscript_id = $1', [manuscriptId])
  return result.rows[0] || null
}

async function loadPublicationContext(manuscriptId) {
  let publication = await getPublicationForManuscript(manuscriptId)
  if (!publication) {
    const client = await pool.connect()
    try {
      publication = await createPublicationRow(client, {
        manuscriptId,
        editorId: null,
        volume: DEFAULT_VOLUME,
        issue: DEFAULT_ISSUE,
        publicationYear: new Date().getFullYear(),
        doi: null,
        articleUrl: null,
      })
    } finally {
      client.release()
    }
  }

  const manuscriptResult = await pool.query(
    `SELECT m.id, m.title, m.submission_number, m.current_status, m.submitted_by,
            j.name AS journal_name, j.short_name AS journal_short_name,
            j.publisher_name, j.issn_print, j.issn_online
     FROM manuscripts m
     LEFT JOIN journals j ON j.id = m.journal_id
     WHERE m.id = $1`,
    [manuscriptId]
  )
  if (manuscriptResult.rows.length === 0) {
    throw new AppError('Manuscript not found.', 404)
  }

  return { publication, manuscript: manuscriptResult.rows[0] }
}

async function loadCertificateContextByToken(token) {
  const result = await pool.query(
    `SELECT pc.id, pc.manuscript_id, pc.author_id, pc.certificate_number, pc.verification_token,
            pc.status, pc.pdf_file_url, pc.cloudinary_public_id,
            m.title AS manuscript_title, m.submission_number, m.submitted_by,
            p.volume, p.issue, p.publication_year, p.publication_date, p.doi, p.article_url,
            ma.first_name, ma.last_name, ma.email,
            COALESCE(u.display_name, sub.display_name) AS profile_display_name,
            COALESCE(u.first_name, sub.first_name) AS profile_first_name,
            COALESCE(u.last_name, sub.last_name) AS profile_last_name,
            COALESCE(u.email, sub.email) AS profile_email,
            sub.first_name AS submitter_first_name,
            sub.last_name AS submitter_last_name,
            sub.display_name AS submitter_display_name,
            j.name AS journal_name, j.short_name AS journal_short_name,
            j.publisher_name, j.issn_print, j.issn_online
     FROM publication_certificates pc
     JOIN manuscripts m ON m.id = pc.manuscript_id
     JOIN publications p ON p.manuscript_id = pc.manuscript_id
     JOIN manuscript_authors ma ON ma.id = pc.author_id
     LEFT JOIN users u ON u.id = ma.user_id OR (ma.user_id IS NULL AND LOWER(TRIM(u.email)) = LOWER(TRIM(ma.email)))
     LEFT JOIN users sub ON sub.id = m.submitted_by
     LEFT JOIN journals j ON j.id = m.journal_id
     WHERE pc.verification_token = $1
     LIMIT 1`,
    [token]
  )

  return result.rows[0] || null
}

export async function validateCertificatePdfBuffer(pdfBuffer) {
  if (!Buffer.isBuffer(pdfBuffer) || pdfBuffer.length < 500) {
    throw new AppError('Generated certificate PDF buffer is empty or truncated.', 500)
  }
  const magic = pdfBuffer.subarray(0, 5).toString('utf-8')
  if (!magic.startsWith('%PDF')) {
    throw new AppError('Generated certificate output is not a valid PDF document.', 500)
  }
  const doc = await PDFDocument.load(pdfBuffer)
  if (doc.getPageCount() < 1) {
    throw new AppError('Generated certificate PDF contains zero pages.', 500)
  }
  return true
}

function computeBackoffDelayMinutes(attemptCount) {
  const n = Math.max(1, Number(attemptCount) || 1)
  return Math.min(30, 2 ** (n - 1))
}

async function generateAndStoreCertificate({ publication, manuscript, certificate }) {
  // Reuse already valid generated PDF without creating a duplicate document
  if (certificate.pdf_status === 'generated' && certificate.pdf_file_url && certificate.generated_at) {
    return { certificate, reused: true }
  }

  const authorName = resolveCertificateAuthorName(certificate)

  const context = {
    authorName,
    articleTitle: manuscript.title || 'Untitled Article',
    journalName: manuscript.journal_name || manuscript.journal_short_name || 'International Journal of Intelligent Digital Computing Research',
    journalShortName: manuscript.journal_short_name || 'IJIDCR',
    publisherName: manuscript.publisher_name || 'IJIDCR Publishing',
    volume: publication.volume || DEFAULT_VOLUME,
    issue: publication.issue || DEFAULT_ISSUE,
    year: publication.publication_year || new Date().getFullYear(),
    publicationDate: publication.publication_date || new Date(),
    certificateNumber: certificate.certificate_number,
    submissionNumber: manuscript.submission_number,
    verificationUrl: buildCertificateQrUrl(certificate.verification_token),
    doi: publication.doi || '',
    issn: manuscript.issn_print || manuscript.issn_online || '',
  }

  await pool.query(
    `UPDATE publication_certificates
     SET pdf_status = 'processing',
         workflow_status = 'processing',
         pdf_attempt_count = pdf_attempt_count + 1,
         processing_started_at = COALESCE(processing_started_at, now()),
         updated_at = now()
     WHERE id = $1 AND status <> 'revoked'`,
    [certificate.id]
  )

  const pdfBuffer = await renderCertificatePdf(context)
  await validateCertificatePdfBuffer(pdfBuffer)

  let publicId = null
  let secureUrl = null

  try {
    const uploadRes = await uploadCertificatePdf({
      pdfBuffer,
      year: publication.publication_year,
      submissionNumber: manuscript.submission_number,
      authorId: certificate.author_id,
    })
    publicId = uploadRes.publicId
    secureUrl = uploadRes.secureUrl
  } catch (storageErr) {
    console.warn('[PUBLICATION] Cloudinary upload fallback to data URL:', storageErr.message)
    secureUrl = `data:application/pdf;base64,${pdfBuffer.toString('base64')}`
    publicId = null
  }

  const result = await pool.query(
    `UPDATE publication_certificates
     SET status = 'active',
         pdf_status = 'generated',
         pdf_error = NULL,
         last_error = NULL,
         pdf_file_url = $1,
         cloudinary_public_id = $2,
         generated_at = COALESCE(generated_at, now()),
         updated_at = now()
     WHERE id = $3 AND status <> 'revoked'
     RETURNING *`,
    [secureUrl, publicId, certificate.id]
  )

  await writeWorkflowLog(pool, {
    manuscriptId: manuscript.id,
    eventName: 'certificate_generated',
    status: 'success',
    payload: {
      certificate_id: certificate.id,
      certificate_number: certificate.certificate_number,
      public_id: publicId,
    },
  })

  return { certificate: result.rows[0] || certificate, reused: false }
}

async function markCertificateFailed(certificateId, manuscriptId, errorMessage, attemptCount = 1) {
  const backoffMin = computeBackoffDelayMinutes(attemptCount)
  await pool.query(
    `UPDATE publication_certificates
     SET status = 'failed',
         pdf_status = 'failed',
         workflow_status = 'failed',
         pdf_error = $2,
         last_error = $2,
         email_status = CASE WHEN email_status = 'sending' THEN 'pending' ELSE email_status END,
         processing_started_at = NULL,
         processing_owner = NULL,
         next_attempt_at = now() + ($3 * interval '1 minute'),
         updated_at = now()
     WHERE id = $1 AND status <> 'revoked'`,
    [certificateId, errorMessage, backoffMin]
  )
  await writeWorkflowLog(pool, {
    manuscriptId,
    eventName: 'certificate_generation_failed',
    status: 'failed',
    payload: { certificate_id: certificateId },
    errorMessage,
  })
}

async function releaseClaimAsDeferred(certificateRow) {
  await pool.query(
    `UPDATE publication_certificates
     SET workflow_status = CASE
           WHEN pdf_status = 'generated' AND email_status = 'sent' THEN 'completed'
           WHEN pdf_status = 'failed' OR email_status = 'failed' THEN 'failed'
           ELSE 'pending'
         END,
         processing_started_at = NULL,
         processing_owner = NULL,
         updated_at = now()
     WHERE id = $1 AND workflow_status = 'processing'`,
    [certificateRow.id]
  )
}

async function deliverCertificateEmailForRecord({ manuscript, certificate, triggerNotifications }) {
  if (!triggerNotifications) {
    if (certificate.email_status === 'sent') {
      await pool.query(
        `UPDATE publication_certificates
         SET workflow_status = 'completed',
             last_error = NULL,
             processing_started_at = NULL,
             processing_owner = NULL,
             updated_at = now()
         WHERE id = $1`,
        [certificate.id]
      )
      return { email_status: 'sent', workflow_status: 'completed' }
    }
    await pool.query(
      `UPDATE publication_certificates
       SET workflow_status = 'pending',
           processing_started_at = NULL,
           processing_owner = NULL,
           updated_at = now()
       WHERE id = $1 AND status <> 'revoked'`,
      [certificate.id]
    )
    return { email_status: certificate.email_status || 'pending', workflow_status: 'pending' }
  }

  if (certificate.email_status === 'sent') {
    await pool.query(
      `UPDATE publication_certificates
       SET workflow_status = 'completed',
           email_error = NULL,
           last_error = NULL,
           processing_started_at = NULL,
           processing_owner = NULL,
           updated_at = now()
       WHERE id = $1`,
      [certificate.id]
    )
    return { email_status: 'sent', workflow_status: 'completed', reused: true }
  }

  // Stop before sending email if admin turned OFF the toggle in the middle of processing
  if (!(await isCertificateGenerationEnabled())) {
    await pool.query(
      `UPDATE publication_certificates
       SET workflow_status = 'pending',
           processing_started_at = NULL,
           processing_owner = NULL,
           updated_at = now()
       WHERE id = $1`,
      [certificate.id]
    )
    return { email_status: 'pending', workflow_status: 'pending', skipped: true, reason: 'certificate_generation_disabled' }
  }

  // Check existing notification delivery log to avoid duplicate resends after ambiguous outcomes
  const eventKey = EventKeys.publicationCertificate(manuscript.id, certificate.author_id)
  const existingNotif = await pool.query(
    `SELECT status, sent_at
     FROM email_notifications
     WHERE event_key = $1
     LIMIT 1`,
    [eventKey]
  ).catch(() => ({ rows: [] }))

  if (existingNotif.rows?.[0]?.status === 'sent') {
    await pool.query(
      `UPDATE publication_certificates
       SET email_status = 'sent',
           email_sent_at = COALESCE(email_sent_at, $2, now()),
           email_error = NULL,
           last_error = NULL,
           workflow_status = 'completed',
           processing_started_at = NULL,
           processing_owner = NULL,
           updated_at = now()
       WHERE id = $1`,
      [certificate.id, existingNotif.rows[0].sent_at || null]
    )
    return { email_status: 'sent', workflow_status: 'completed', reused: true }
  }

  await pool.query(
    `UPDATE publication_certificates
     SET email_status = 'sending',
         email_attempt_count = email_attempt_count + 1,
         updated_at = now()
     WHERE id = $1 AND status <> 'revoked'`,
    [certificate.id]
  )

  const delivery = await sendPublicationCertificate(manuscript.id, certificate.author_id)

  if (delivery?.success && !delivery?.skipped) {
    await pool.query(
      `UPDATE publication_certificates
       SET email_status = 'sent',
           email_sent_at = COALESCE(email_sent_at, now()),
           email_error = NULL,
           last_error = NULL,
           workflow_status = 'completed',
           processing_started_at = NULL,
           processing_owner = NULL,
           updated_at = now()
       WHERE id = $1`,
      [certificate.id]
    )
    await writeWorkflowLog(pool, {
      manuscriptId: manuscript.id,
      eventName: 'certificate_email_sent',
      status: 'success',
      payload: {
        certificate_id: certificate.id,
        certificate_number: certificate.certificate_number,
        provider_message_id: delivery.provider_message_id || null,
      },
    })
    return { email_status: 'sent', workflow_status: 'completed' }
  }

  if (delivery?.reason === 'already_sent') {
    await pool.query(
      `UPDATE publication_certificates
       SET email_status = 'sent',
           email_sent_at = COALESCE(email_sent_at, now()),
           email_error = NULL,
           last_error = NULL,
           workflow_status = 'completed',
           processing_started_at = NULL,
           processing_owner = NULL,
           updated_at = now()
       WHERE id = $1`,
      [certificate.id]
    )
    return { email_status: 'sent', workflow_status: 'completed', reused: true }
  }

  if (delivery?.reason === 'already_sending') {
    await pool.query(
      `UPDATE publication_certificates
       SET email_status = 'sending',
           workflow_status = 'processing',
           processing_started_at = NULL,
           processing_owner = NULL,
           updated_at = now()
       WHERE id = $1`,
      [certificate.id]
    )
    return { email_status: 'sending', workflow_status: 'processing', skipped: true }
  }

  if (delivery?.skipped && delivery?.reason === 'email_disabled') {
    await pool.query(
      `UPDATE publication_certificates
       SET email_status = 'pending',
           email_error = 'email_disabled',
           workflow_status = 'pending',
           processing_started_at = NULL,
           processing_owner = NULL,
           next_attempt_at = now() + interval '15 minutes',
           updated_at = now()
       WHERE id = $1`,
      [certificate.id]
    )
    return { email_status: 'pending', workflow_status: 'pending', skipped: true, reason: 'email_disabled' }
  }

  const emailErrMsg = delivery?.error || delivery?.reason || 'Email delivery failed'
  const nextAttempts = (Number(certificate.email_attempt_count) || 0) + 1
  const backoffMin = computeBackoffDelayMinutes(nextAttempts)
  await pool.query(
    `UPDATE publication_certificates
     SET email_status = 'failed',
         email_error = $2,
         last_error = $2,
         workflow_status = 'failed',
         processing_started_at = NULL,
         processing_owner = NULL,
         next_attempt_at = now() + ($3 * interval '1 minute'),
         updated_at = now()
     WHERE id = $1`,
    [certificate.id, emailErrMsg, backoffMin]
  )
  await writeWorkflowLog(pool, {
    manuscriptId: manuscript.id,
    eventName: 'certificate_email_failed',
    status: 'failed',
    payload: { certificate_id: certificate.id },
    errorMessage: emailErrMsg,
  })
  return { email_status: 'failed', workflow_status: 'failed', error: emailErrMsg }
}

async function processLoadedCertificate({ publication, manuscript, certificate, triggerNotifications = true }) {
  if (certificate.status === 'revoked') {
    return { certificate_id: certificate.id, status: 'revoked', skipped: true }
  }

  if (!(await isCertificateGenerationEnabled())) {
    await releaseClaimAsDeferred(certificate)
    return {
      certificate_id: certificate.id,
      status: certificate.status,
      pdf_status: certificate.pdf_status || 'pending',
      email_status: certificate.email_status || 'pending',
      workflow_status: 'pending',
      skipped: true,
      reason: 'certificate_generation_disabled',
    }
  }

  let updatedCert = certificate
  let pdfReused = false

  try {
    const genRes = await generateAndStoreCertificate({ publication, manuscript, certificate })
    updatedCert = genRes.certificate
    pdfReused = genRes.reused
  } catch (err) {
    await markCertificateFailed(certificate.id, manuscript.id, err.message, (Number(certificate.pdf_attempt_count) || 0) + 1)
    return {
      certificate_id: certificate.id,
      status: 'failed',
      pdf_status: 'failed',
      email_status: certificate.email_status === 'sent' ? 'sent' : 'pending',
      workflow_status: 'failed',
      error: err.message,
    }
  }

  let emailOutcome = {
    email_status: updatedCert.email_status || 'pending',
    workflow_status: updatedCert.email_status === 'sent' ? 'completed' : 'pending',
  }

  try {
    emailOutcome = await deliverCertificateEmailForRecord({
      manuscript,
      certificate: updatedCert,
      triggerNotifications,
    })
  } catch (err) {
    console.error(`[PUBLICATION] Certificate notification failed for ${certificate.id}:`, err.message)
    await pool.query(
      `UPDATE publication_certificates
       SET email_status = 'failed',
           email_error = $2,
           last_error = $2,
           workflow_status = 'failed',
           processing_started_at = NULL,
           processing_owner = NULL,
           updated_at = now()
       WHERE id = $1`,
      [certificate.id, err.message]
    )
    emailOutcome = { email_status: 'failed', workflow_status: 'failed', error: err.message }
  }

  return {
    certificate_id: certificate.id,
    certificate_number: updatedCert.certificate_number,
    status: updatedCert.status,
    pdf_status: updatedCert.pdf_status || 'generated',
    pdf_reused: pdfReused,
    ...emailOutcome,
  }
}

/**
 * Processes a single certificate row by ID (used by the background pending worker).
 */
export async function processSingleCertificateRecord(certificateId, { triggerNotifications = true } = {}) {
  const rowRes = await pool.query(
    `SELECT pc.*,
            m.id AS manuscript_id, m.title, m.submission_number, m.current_status, m.submitted_by,
            ma.user_id, ma.first_name, ma.last_name, ma.email, ma.author_order,
            COALESCE(u.display_name, sub.display_name) AS profile_display_name,
            COALESCE(u.first_name, sub.first_name) AS profile_first_name,
            COALESCE(u.last_name, sub.last_name) AS profile_last_name,
            COALESCE(u.email, sub.email) AS profile_email,
            sub.first_name AS submitter_first_name,
            sub.last_name AS submitter_last_name,
            sub.display_name AS submitter_display_name,
            j.name AS journal_name, j.short_name AS journal_short_name,
            j.publisher_name, j.issn_print, j.issn_online
     FROM publication_certificates pc
     JOIN manuscripts m ON m.id = pc.manuscript_id
     JOIN manuscript_authors ma ON ma.id = pc.author_id
     LEFT JOIN users u ON u.id = ma.user_id OR (ma.user_id IS NULL AND LOWER(TRIM(u.email)) = LOWER(TRIM(ma.email)))
     LEFT JOIN users sub ON sub.id = m.submitted_by
     LEFT JOIN journals j ON j.id = m.journal_id
     WHERE pc.id = $1
     LIMIT 1`,
    [certificateId]
  )

  if (rowRes.rows.length === 0) {
    return { certificate_id: certificateId, skipped: true, reason: 'not_found' }
  }

  const cert = rowRes.rows[0]
  if (cert.current_status !== 'published') {
    await releaseClaimAsDeferred(cert)
    return { certificate_id: certificateId, skipped: true, reason: 'manuscript_not_published' }
  }

  const { publication, manuscript } = await loadPublicationContext(cert.manuscript_id)
  return await processLoadedCertificate({
    publication,
    manuscript,
    certificate: cert,
    triggerNotifications,
  })
}

/**
 * Generates, stores and finalizes ('active') certificate PDFs for a published
 * manuscript when Certificate Generation is enabled. Leaves rows in retryable
 * pending/failed states cleanly when disabled or on failure.
 */
export async function generateCertificatesForManuscript(manuscriptId, { triggerNotifications = true } = {}) {
  if (!(await isCertificateGenerationEnabled())) {
    return {
      manuscript_id: manuscriptId,
      skipped: true,
      reason: 'certificate_generation_disabled',
      results: [],
    }
  }

  const { publication, manuscript } = await loadPublicationContext(manuscriptId)

  // Sync any authors with missing user_id or first/last name with users table
  await pool.query(`
    UPDATE manuscript_authors ma
    SET user_id = COALESCE(ma.user_id, u.id),
        first_name = COALESCE(NULLIF(TRIM(ma.first_name), ''), NULLIF(TRIM(ma.first_name), 'Author'), u.first_name),
        last_name = COALESCE(NULLIF(TRIM(ma.last_name), ''), u.last_name),
        institution = COALESCE(NULLIF(TRIM(ma.institution), ''), u.institution),
        department = COALESCE(NULLIF(TRIM(ma.department), ''), u.department),
        country = COALESCE(NULLIF(TRIM(ma.country), ''), u.country),
        orcid_id = COALESCE(ma.orcid_id, u.orcid_id)
    FROM users u
    WHERE ma.manuscript_id = $1
      AND (ma.user_id = u.id OR (ma.user_id IS NULL AND LOWER(TRIM(ma.email)) = LOWER(TRIM(u.email))))
  `, [manuscriptId])

  // Ensure author rows exist
  const authorCheck = await pool.query(
    `SELECT id FROM manuscript_authors WHERE manuscript_id = $1`,
    [manuscriptId]
  )
  if (authorCheck.rows.length === 0) {
    const client = await pool.connect()
    try {
      await createCertificateRows(client, {
        manuscriptId,
        submissionNumber: manuscript.submission_number,
        publicationYear: publication.publication_year || new Date().getFullYear(),
      })
    } finally {
      client.release()
    }
  }

  // Ensure pending certificate rows exist if none exist
  const existingCerts = await pool.query(
    `SELECT COUNT(*) AS count FROM publication_certificates WHERE manuscript_id = $1`,
    [manuscriptId]
  )
  if (parseInt(existingCerts.rows[0].count, 10) === 0) {
    const client = await pool.connect()
    try {
      await createCertificateRows(client, {
        manuscriptId,
        submissionNumber: manuscript.submission_number,
        publicationYear: publication.publication_year || new Date().getFullYear(),
      })
    } finally {
      client.release()
    }
  }

  const certificateResult = await pool.query(
    `SELECT pc.id, pc.author_id, pc.certificate_number, pc.verification_token, pc.status,
            pc.pdf_status, pc.email_status, pc.workflow_status, pc.pdf_file_url,
            pc.cloudinary_public_id, pc.generated_at, pc.pdf_attempt_count, pc.email_attempt_count,
            ma.user_id, ma.first_name, ma.last_name, ma.email, ma.author_order,
            COALESCE(u.display_name, sub.display_name) AS profile_display_name,
            COALESCE(u.first_name, sub.first_name) AS profile_first_name,
            COALESCE(u.last_name, sub.last_name) AS profile_last_name,
            COALESCE(u.email, sub.email) AS profile_email,
            sub.first_name AS submitter_first_name,
            sub.last_name AS submitter_last_name,
            sub.display_name AS submitter_display_name
     FROM publication_certificates pc
     JOIN manuscript_authors ma ON ma.id = pc.author_id
     JOIN manuscripts m ON m.id = pc.manuscript_id
     LEFT JOIN users u ON u.id = ma.user_id OR (ma.user_id IS NULL AND LOWER(TRIM(u.email)) = LOWER(TRIM(ma.email)))
     LEFT JOIN users sub ON sub.id = m.submitted_by
     WHERE pc.manuscript_id = $1
       AND pc.status <> 'revoked'
       AND (
         pc.status IN ('pending', 'failed')
         OR pc.pdf_status IN ('pending', 'failed')
         OR (pc.pdf_status = 'generated' AND pc.email_status IN ('pending', 'failed'))
       )
     ORDER BY ma.author_order ASC`,
    [manuscriptId]
  )

  const results = []
  for (const certificate of certificateResult.rows) {
    const outcome = await processLoadedCertificate({
      publication,
      manuscript,
      certificate,
      triggerNotifications,
    })
    results.push(outcome)
  }

  return { manuscript_id: manuscriptId, results }
}

/**
 * Returns the authenticated author's own certificate for a manuscript.
 */
export async function getMyCertificate(manuscriptId, userId, user = {}) {
  const isPrivileged =
    user?.role_name === 'admin' ||
    user?.role_name === 'editor' ||
    user?.account_role_name === 'admin' ||
    user?.account_role_name === 'editor' ||
    user?.role === 'admin' ||
    user?.role === 'editor'

  // Validate manuscript and author access
  let manuscriptRes
  if (isPrivileged) {
    manuscriptRes = await pool.query(
      `SELECT m.id, m.title, m.submission_number, m.current_status, m.submitted_by
       FROM manuscripts m
       WHERE m.id = $1
       LIMIT 1`,
      [manuscriptId]
    )
  } else {
    manuscriptRes = await pool.query(
      `SELECT m.id, m.title, m.submission_number, m.current_status, m.submitted_by
       FROM manuscripts m
       JOIN users u ON u.id = $2
       LEFT JOIN manuscript_authors ma ON ma.manuscript_id = m.id
       WHERE m.id = $1 AND (m.submitted_by = u.id OR ma.user_id = u.id OR LOWER(TRIM(ma.email)) = LOWER(TRIM(u.email)))
       LIMIT 1`,
      [manuscriptId, userId]
    )
  }

  if (manuscriptRes.rows.length === 0) {
    throw new AppError('Manuscript not found.', 404)
  }

  const manuscript = manuscriptRes.rows[0]

  if (manuscript.current_status !== 'published') {
    throw new AppError('No certificate is available for this manuscript yet.', 400)
  }

  // Ensure publication row exists
  let publication = await getPublicationForManuscript(manuscriptId)
  if (!publication) {
    const client = await pool.connect()
    try {
      publication = await createPublicationRow(client, {
        manuscriptId,
        editorId: null,
        volume: DEFAULT_VOLUME,
        issue: DEFAULT_ISSUE,
        publicationYear: new Date().getFullYear(),
        doi: null,
        articleUrl: null,
      })
    } finally {
      client.release()
    }
  }

  // Ensure author records exist
  const authorCountRes = await pool.query(
    `SELECT COUNT(*) AS count FROM manuscript_authors WHERE manuscript_id = $1`,
    [manuscriptId]
  )
  if (parseInt(authorCountRes.rows[0].count, 10) === 0) {
    const client = await pool.connect()
    try {
      const uRes = await client.query('SELECT first_name, last_name, email FROM users WHERE id = $1', [manuscript.submitted_by || userId])
      const u = uRes.rows[0] || {}
      await client.query(
        `INSERT INTO manuscript_authors (manuscript_id, user_id, author_order, first_name, last_name, email, is_corresponding)
         VALUES ($1, $2, 1, $3, $4, $5, true)`,
        [manuscriptId, manuscript.submitted_by || userId, u.first_name || 'Author', u.last_name || '', u.email || 'author@example.com']
      )
    } finally {
      client.release()
    }
  }

  // Ensure certificate rows exist
  const certCountRes = await pool.query(
    `SELECT COUNT(*) AS count FROM publication_certificates WHERE manuscript_id = $1`,
    [manuscriptId]
  )
  if (parseInt(certCountRes.rows[0].count, 10) === 0) {
    const client = await pool.connect()
    try {
      await createCertificateRows(client, {
        manuscriptId,
        submissionNumber: manuscript.submission_number,
        publicationYear: publication.publication_year || new Date().getFullYear(),
      })
    } finally {
      client.release()
    }
  }

  // Sync any authors with missing user_id or first/last name with users table
  await pool.query(`
    UPDATE manuscript_authors ma
    SET user_id = COALESCE(ma.user_id, u.id),
        first_name = COALESCE(NULLIF(TRIM(ma.first_name), ''), NULLIF(TRIM(ma.first_name), 'Author'), u.first_name),
        last_name = COALESCE(NULLIF(TRIM(ma.last_name), ''), u.last_name),
        institution = COALESCE(NULLIF(TRIM(ma.institution), ''), u.institution),
        department = COALESCE(NULLIF(TRIM(ma.department), ''), u.department),
        country = COALESCE(NULLIF(TRIM(ma.country), ''), u.country),
        orcid_id = COALESCE(ma.orcid_id, u.orcid_id)
    FROM users u
    WHERE ma.manuscript_id = $1
      AND (ma.user_id = u.id OR (ma.user_id IS NULL AND LOWER(TRIM(ma.email)) = LOWER(TRIM(u.email))))
  `, [manuscriptId])

  // Fetch certificate for this user
  let result = await pool.query(
    `SELECT pc.id, pc.certificate_number, pc.verification_token, pc.pdf_file_url,
            pc.cloudinary_public_id, pc.status, pc.pdf_status, pc.email_status, pc.workflow_status,
            pc.email_sent_at, pc.generated_at, pc.revoked_at, pc.revocation_reason,
            m.title AS manuscript_title, m.submission_number,
            p.volume, p.issue, p.publication_year, p.publication_date, p.doi, p.article_url,
            ma.first_name, ma.last_name, ma.email,
            COALESCE(au.display_name, u.display_name, sub.display_name) AS profile_display_name,
            COALESCE(au.first_name, u.first_name, sub.first_name) AS profile_first_name,
            COALESCE(au.last_name, u.last_name, sub.last_name) AS profile_last_name,
            COALESCE(au.email, u.email, sub.email) AS profile_email,
            au.display_name AS author_display_name,
            au.first_name AS author_profile_first_name,
            au.last_name AS author_profile_last_name,
            au.email AS author_profile_email,
            sub.first_name AS submitter_first_name,
            sub.last_name AS submitter_last_name,
            sub.display_name AS submitter_display_name,
            j.name AS journal_name, j.short_name AS journal_short_name,
            j.publisher_name, j.issn_print, j.issn_online
     FROM publication_certificates pc
     JOIN manuscripts m ON m.id = pc.manuscript_id
     JOIN publications p ON p.manuscript_id = pc.manuscript_id
     JOIN manuscript_authors ma ON ma.id = pc.author_id
     JOIN users u ON u.id = $2
     LEFT JOIN users au ON au.id = ma.user_id OR (ma.user_id IS NULL AND LOWER(TRIM(au.email)) = LOWER(TRIM(ma.email)))
     LEFT JOIN users sub ON sub.id = m.submitted_by
     LEFT JOIN journals j ON j.id = m.journal_id
     WHERE pc.manuscript_id = $1
       AND (ma.user_id = u.id OR LOWER(TRIM(ma.email)) = LOWER(TRIM(u.email)) OR m.submitted_by = u.id)
     ORDER BY (ma.user_id = u.id) DESC, (LOWER(TRIM(ma.email)) = LOWER(TRIM(u.email))) DESC, ma.is_corresponding DESC, ma.author_order ASC
     LIMIT 1`,
    [manuscriptId, userId]
  )

  if (result.rows.length === 0) {
    result = await pool.query(
      `SELECT pc.id, pc.certificate_number, pc.verification_token, pc.pdf_file_url,
              pc.cloudinary_public_id, pc.status, pc.pdf_status, pc.email_status, pc.workflow_status,
              pc.email_sent_at, pc.generated_at, pc.revoked_at, pc.revocation_reason,
              m.title AS manuscript_title, m.submission_number,
              p.volume, p.issue, p.publication_year, p.publication_date, p.doi, p.article_url,
              ma.first_name, ma.last_name, ma.email,
              COALESCE(au.display_name, sub.display_name) AS profile_display_name,
              COALESCE(au.first_name, sub.first_name) AS profile_first_name,
              COALESCE(au.last_name, sub.last_name) AS profile_last_name,
              COALESCE(au.email, sub.email) AS profile_email,
              au.display_name AS author_display_name,
              au.first_name AS author_profile_first_name,
              au.last_name AS author_profile_last_name,
              au.email AS author_profile_email,
              sub.first_name AS submitter_first_name,
              sub.last_name AS submitter_last_name,
              sub.display_name AS submitter_display_name,
              j.name AS journal_name, j.short_name AS journal_short_name,
              j.publisher_name, j.issn_print, j.issn_online
       FROM publication_certificates pc
       JOIN manuscripts m ON m.id = pc.manuscript_id
       JOIN publications p ON p.manuscript_id = pc.manuscript_id
       JOIN manuscript_authors ma ON ma.id = pc.author_id
       LEFT JOIN users au ON au.id = ma.user_id OR (ma.user_id IS NULL AND LOWER(TRIM(au.email)) = LOWER(TRIM(ma.email)))
       LEFT JOIN users sub ON sub.id = m.submitted_by
       LEFT JOIN journals j ON j.id = m.journal_id
       WHERE pc.manuscript_id = $1
       ORDER BY ma.is_corresponding DESC, ma.author_order ASC
       LIMIT 1`,
      [manuscriptId]
    )
  }

  if (result.rows.length === 0) {
    throw new AppError('Certificate not found.', 404)
  }

  let row = result.rows[0]

  if (row.status !== 'active' && (await isCertificateGenerationEnabled())) {
    try {
      await generateCertificatesForManuscript(manuscriptId, { triggerNotifications: false })
      const refreshed = await pool.query(
        `SELECT * FROM publication_certificates WHERE id = $1`,
        [row.id]
      )
      if (refreshed.rows[0]) {
        row.status = refreshed.rows[0].status
        row.pdf_status = refreshed.rows[0].pdf_status
        row.email_status = refreshed.rows[0].email_status
        row.workflow_status = refreshed.rows[0].workflow_status
        row.pdf_file_url = refreshed.rows[0].pdf_file_url
        row.cloudinary_public_id = refreshed.rows[0].cloudinary_public_id
        row.generated_at = refreshed.rows[0].generated_at
        row.email_sent_at = refreshed.rows[0].email_sent_at
      }
    } catch (err) {
      console.error('[PUBLICATION] Lazy certificate generation failed:', err.message)
    }
  }

  const isActive = row.status === 'active'
  const downloadUrl = isActive ? `/api/publications/manuscripts/${manuscriptId}/certificate/download` : null
  const resolvedAuthorName = resolveCertificateAuthorName(row)

  return {
    id: row.id,
    certificate_number: row.certificate_number,
    verification_token: row.verification_token,
    status: row.status,
    pdf_status: row.pdf_status || (isActive ? 'generated' : 'pending'),
    email_status: row.email_status || 'pending',
    workflow_status: row.workflow_status || (isActive ? 'completed' : 'pending'),
    email_sent_at: row.email_sent_at || null,
    manuscript_title: row.manuscript_title,
    submission_number: row.submission_number,
    volume: row.volume,
    issue: row.issue,
    publication_year: row.publication_year,
    publication_date: row.publication_date,
    doi: row.doi,
    article_url: row.article_url,
    author: {
      first_name: row.first_name || row.profile_first_name || row.submitter_first_name,
      last_name: row.last_name || row.profile_last_name || row.submitter_last_name,
      email: row.email || row.profile_email,
      display_name: row.profile_display_name || row.author_display_name,
      name: resolvedAuthorName,
    },
    author_name: resolvedAuthorName,
    journal_name: row.journal_name,
    journal_short_name: row.journal_short_name,
    publisher_name: row.publisher_name,
    issn_print: row.issn_print,
    issn_online: row.issn_online,
    generated_at: row.generated_at,
    revoked_at: row.revoked_at,
    pdf_url: isActive ? row.pdf_file_url : null,
    download_url: downloadUrl,
    verification_url: buildAppUrl(`/verify/${row.verification_token}`),
  }
}

/**
 * Downloads the freshly rendered certificate PDF directly for the authenticated user.
 */
export async function downloadMyCertificatePdf(manuscriptId, userId, user = {}) {
  const certInfo = await getMyCertificate(manuscriptId, userId, user)
  if (!certInfo || certInfo.status !== 'active') {
    throw new AppError('Certificate is not available for download.', 404)
  }

  const { publication, manuscript } = await loadPublicationContext(manuscriptId)

  const authorName = certInfo.author_name || certInfo.author?.name || resolveCertificateAuthorName(certInfo)

  const context = {
    authorName,
    articleTitle: certInfo.manuscript_title || manuscript.title || 'Untitled Article',
    journalName: certInfo.journal_name || manuscript.journal_name || 'International Journal of Intelligent Digital Computing Research',
    journalShortName: certInfo.journal_short_name || manuscript.journal_short_name || 'IJIDCR',
    publisherName: certInfo.publisher_name || manuscript.publisher_name || 'IJIDCR Publishing',
    volume: certInfo.volume || publication.volume || DEFAULT_VOLUME,
    issue: certInfo.issue || publication.issue || DEFAULT_ISSUE,
    year: certInfo.publication_year || publication.publication_year || new Date().getFullYear(),
    publicationDate: certInfo.publication_date || publication.publication_date || new Date(),
    certificateNumber: certInfo.certificate_number,
    submissionNumber: certInfo.submission_number || manuscript.submission_number,
    verificationUrl: buildCertificateQrUrl(certInfo.verification_token),
    doi: certInfo.doi || publication.doi || '',
    issn: certInfo.issn_print || certInfo.issn_online || '',
  }

  const pdfBuffer = await renderCertificatePdf(context)
  return {
    pdfBuffer,
    filename: `Certificate-${certInfo.certificate_number || 'Publication'}.pdf`,
  }
}

/**
 * Downloads a freshly rendered certificate PDF using the public verification token.
 * This avoids depending on the cached Cloudinary delivery URL.
 */
export async function downloadPublicCertificatePdf(token) {
  const certInfo = await loadCertificateContextByToken(token)
  if (!certInfo) {
    throw new AppError('Certificate not found.', 404)
  }
  if (certInfo.status !== 'active') {
    throw new AppError('Certificate is not available for download.', 404)
  }

  const context = {
    authorName: resolveCertificateAuthorName(certInfo),
    articleTitle: certInfo.manuscript_title || 'Untitled Article',
    journalName: certInfo.journal_name || certInfo.journal_short_name || 'International Journal of Intelligent Digital Computing Research',
    journalShortName: certInfo.journal_short_name || 'IJIDCR',
    publisherName: certInfo.publisher_name || 'IJIDCR Publishing',
    volume: certInfo.volume || DEFAULT_VOLUME,
    issue: certInfo.issue || DEFAULT_ISSUE,
    year: certInfo.publication_year || new Date().getFullYear(),
    publicationDate: certInfo.publication_date || new Date(),
    certificateNumber: certInfo.certificate_number,
    submissionNumber: certInfo.submission_number,
    verificationUrl: buildCertificateQrUrl(certInfo.verification_token),
    doi: certInfo.doi || '',
    issn: certInfo.issn_print || certInfo.issn_online || '',
  }

  const pdfBuffer = await renderCertificatePdf(context)
  return {
    pdfBuffer,
    filename: `Certificate-${certInfo.certificate_number || 'Publication'}.pdf`,
  }
}

/**
 * Public certificate verification. Exposes public information only.
 */
export async function getCertificateVerification(token) {
  if (!token) {
    throw new AppError('Verification token is required.', 400)
  }

  const result = await pool.query(
    `SELECT pc.status, pc.certificate_number, pc.revoked_at, pc.revocation_reason, pc.generated_at,
            m.title AS manuscript_title, m.submission_number,
            p.volume, p.issue, p.publication_year, p.publication_date, p.doi,
            ma.first_name, ma.last_name, ma.email,
            COALESCE(au.display_name, sub.display_name) AS profile_display_name,
            COALESCE(au.first_name, sub.first_name) AS profile_first_name,
            COALESCE(au.last_name, sub.last_name) AS profile_last_name,
            COALESCE(au.email, sub.email) AS profile_email,
            au.display_name AS author_display_name,
            au.first_name AS author_profile_first_name,
            au.last_name AS author_profile_last_name,
            au.email AS author_profile_email,
            sub.first_name AS submitter_first_name,
            sub.last_name AS submitter_last_name,
            sub.display_name AS submitter_display_name,
            j.name AS journal_name, j.short_name AS journal_short_name,
            j.issn_print, j.issn_online
     FROM publication_certificates pc
     JOIN manuscripts m ON m.id = pc.manuscript_id
     JOIN publications p ON p.manuscript_id = pc.manuscript_id
     JOIN manuscript_authors ma ON ma.id = pc.author_id
     LEFT JOIN users au ON au.id = ma.user_id OR (ma.user_id IS NULL AND LOWER(TRIM(au.email)) = LOWER(TRIM(ma.email)))
     LEFT JOIN users sub ON sub.id = m.submitted_by
     LEFT JOIN journals j ON j.id = m.journal_id
     WHERE pc.verification_token = $1`,
    [token]
  )

  if (result.rows.length === 0) {
    return { status: 'invalid' }
  }

  const row = result.rows[0]
  const certStatus = row.status === 'active' ? 'active' : row.status === 'revoked' ? 'revoked' : 'unavailable'
  const resolvedAuthorName = resolveCertificateAuthorName(row)

  return {
    status: certStatus,
    certificate_number: row.certificate_number,
    manuscript: { title: row.manuscript_title, submission_number: row.submission_number },
    author: {
      first_name: row.first_name || row.profile_first_name || row.submitter_first_name,
      last_name: row.last_name || row.profile_last_name || row.submitter_last_name,
      email: row.email || row.profile_email,
      display_name: row.profile_display_name || row.author_display_name,
      name: resolvedAuthorName,
    },
    author_name: resolvedAuthorName,
    publication: {
      volume: row.volume,
      issue: row.issue,
      year: row.publication_year,
      date: row.publication_date,
      doi: row.doi,
    },
    download_url: buildServerUrl(`/api/public/verify/${token}/download`),
    journal: {
      name: row.journal_name,
      short_name: row.journal_short_name,
      issn_print: row.issn_print,
      issn_online: row.issn_online,
    },
    revoked_at: row.revoked_at,
  }
}

/**
 * Certificate management list for editors/admins.
 */
export async function getCertificatesForManuscript(manuscriptId) {
  const result = await pool.query(
    `SELECT pc.id, pc.certificate_number, pc.verification_token, pc.status,
            pc.pdf_status, pc.email_status, pc.workflow_status,
            pc.pdf_error, pc.email_error, pc.last_error, pc.email_sent_at,
            pc.generated_at, pc.revoked_at, pc.revocation_reason, pc.pdf_file_url,
            ma.first_name, ma.last_name, ma.email, ma.user_id,
            COALESCE(u.display_name, sub.display_name) AS profile_display_name,
            COALESCE(u.first_name, sub.first_name) AS profile_first_name,
            COALESCE(u.last_name, sub.last_name) AS profile_last_name,
            sub.first_name AS submitter_first_name,
            sub.last_name AS submitter_last_name,
            sub.display_name AS submitter_display_name
     FROM publication_certificates pc
     JOIN manuscript_authors ma ON ma.id = pc.author_id
     JOIN manuscripts m ON m.id = pc.manuscript_id
     LEFT JOIN users u ON u.id = ma.user_id OR (ma.user_id IS NULL AND LOWER(TRIM(u.email)) = LOWER(TRIM(ma.email)))
     LEFT JOIN users sub ON sub.id = m.submitted_by
     WHERE pc.manuscript_id = $1
     ORDER BY ma.author_order ASC`,
    [manuscriptId]
  )
  return result.rows.map((row) => ({
    ...row,
    author_name: resolveCertificateAuthorName(row),
  }))
}

/**
 * Revokes an active certificate (authorized editors/admins).
 */
export async function revokeCertificate(certificateId, userId, reason) {
  const result = await pool.query(
    `UPDATE publication_certificates
     SET status = 'revoked', revoked_at = now(), revocation_reason = $1, updated_at = now()
     WHERE id = $2
     RETURNING *`,
    [reason || null, certificateId]
  )

  if (result.rows.length === 0) {
    throw new AppError('Certificate not found.', 404)
  }
  const certificate = result.rows[0]

  await writeWorkflowLog(pool, {
    manuscriptId: certificate.manuscript_id,
    eventName: 'certificate_revoked',
    status: 'success',
    payload: {
      certificate_id: certificate.id,
      certificate_number: certificate.certificate_number,
      revoked_by: userId,
    },
  })

  await pool.query(
    `INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, new_values)
     VALUES ($1, 'certificate_revoked', 'publication_certificates', $2, $3)`,
    [userId, certificate.id, JSON.stringify({ certificate_number: certificate.certificate_number, reason: reason || null })]
  )

  return certificate
}
