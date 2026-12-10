import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import crypto from 'crypto'
import { execFileSync } from 'child_process'
import request from 'supertest'
import { PDFDocument } from 'pdf-lib'
import app from '../src/app.js'
import pool from '../src/config/db.js'
import { generatePublishedManuscriptPdf } from '../src/modules/publications/published-manuscript.service.js'
import {
  previewVolumeBook,
  generateVolumeBookVersion,
  publishVolumeBookVersion,
  retryVolumeBook,
  getVolumeBookDetails,
} from '../src/modules/publications/volume-book.service.js'
import { deletePublishedDocument } from '../src/modules/admin/admin.publications.service.js'
import {
  getPublishedArticles,
  getPublishedArticleById,
} from '../src/modules/public/public.service.js'
import { EN_DASH } from '../src/modules/publications/volume-pagination.utils.js'

const RUN_PG_REGRESSION = process.env.RUN_PG_REGRESSION === '1'

function extractTextWithPdftotext(pdfBuffer, page = null) {
  const args = page ? ['-f', String(page), '-l', String(page), '-', '-'] : ['-', '-']
  return execFileSync('pdftotext', args, {
    input: pdfBuffer,
    encoding: 'utf-8',
    stdio: ['pipe', 'pipe', 'ignore'],
  })
}

async function createTwoPageAuthorPdf(title) {
  const doc = await PDFDocument.create()
  for (let i = 0; i < 2; i++) {
    const p = doc.addPage([595.28, 841.89])
    p.drawText(`${title} — Body Page ${i + 1}`, { x: 60, y: 520, size: 12 })
    if (i === 0) {
      p.drawText('Correspondence', { x: 57.7, y: 580, size: 10 })
      p.drawText('A. Author', { x: 57.7, y: 560, size: 10 })
    }
  }
  return Buffer.from(await doc.save())
}

describe.skipIf(!RUN_PG_REGRESSION)(
  'Mandatory 10-Step Regression: Volume Pagination & Version 2 Publish After Deleting Published Manuscript',
  () => {
    const storedAssets = new Map() // publicId -> Buffer
    const createdUserIds = []
    let categoryId = null
    let journalId = null
    let adminUserId = null
    let authorUserId = null

    const createMockArticleUploader = () => async ({ pdfBuffer, year, submissionNumber, versionTag = null }) => {
      const suffix = versionTag ? `-${versionTag}` : ''
      const publicId = `published-manuscripts/${year}/${submissionNumber}/manuscript-${submissionNumber}${suffix}`
      storedAssets.set(publicId, Buffer.from(pdfBuffer))
      return {
        publicId,
        secureUrl: `https://mock.storage/${publicId}.pdf`,
        resourceType: 'raw',
        format: 'pdf',
        mimeType: 'application/pdf',
        fileSizeBytes: pdfBuffer.length,
        sha256Checksum: crypto.createHash('sha256').update(pdfBuffer).digest('hex'),
      }
    }

    const mockBookUploader = async ({ pdfBuffer, year, volume, version }) => {
      const publicId = `journal/volume-books/${year}/volume-${volume}/v${version}/ijidcr-vol-${volume}-${year}-v${version}`
      storedAssets.set(publicId, Buffer.from(pdfBuffer))
      return {
        publicId,
        secureUrl: `https://mock.storage/${publicId}.pdf`,
        resourceType: 'raw',
        format: 'pdf',
        mimeType: 'application/pdf',
        fileSizeBytes: pdfBuffer.length,
        sha256Checksum: crypto.createHash('sha256').update(pdfBuffer).digest('hex'),
      }
    }

    const mockAssetVerifier = async ({ publicId, expectedBytes }) => {
      const buf = storedAssets.get(publicId)
      if (!buf) throw new Error(`Missing mock asset ${publicId}`)
      if (expectedBytes && buf.length !== expectedBytes) {
        throw new Error(`Byte mismatch for ${publicId}: ${buf.length} != ${expectedBytes}`)
      }
      return { verified: true, bytes: buf.length }
    }

    const mockPdfLoader = async (file) => {
      const buf = storedAssets.get(file.public_id)
      if (!buf) throw new Error(`Mock PDF not found in storage: ${file.public_id}`)
      return buf
    }

    async function seedPublishedPaper({ submissionNumber, title, doi, seqOrder }) {
      const authorPdf = await createTwoPageAuthorPdf(title)
      const msId = crypto.randomUUID()
      const versionId = crypto.randomUUID()
      const fileId = crypto.randomUUID()
      const pubId = crypto.randomUUID()
      const sourcePublicId = `manuscripts/${msId}/source/${submissionNumber}`
      storedAssets.set(sourcePublicId, authorPdf)

      const pubTime = new Date(Date.UTC(2026, 3, 1 + seqOrder)).toISOString()

      await pool.query(
        `INSERT INTO manuscripts
           (id, journal_id, category_id, submitted_by, submission_number, title, abstract, keywords, current_status, submitted_at, article_type)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'published', $9, 'Research Article')`,
        [msId, journalId, categoryId, authorUserId, submissionNumber, title, `Abstract for ${title}`, ['AI', 'Research'], pubTime]
      )
      await pool.query(
        `INSERT INTO manuscript_versions (id, manuscript_id, version_number, title, abstract, submitted_by, is_current)
         VALUES ($1, $2, 1, $3, $4, $5, true)`,
        [versionId, msId, title, `Abstract for ${title}`, authorUserId]
      )
      await pool.query(`UPDATE manuscripts SET current_version_id = $2 WHERE id = $1`, [msId, versionId])
      await pool.query(
        `INSERT INTO manuscript_authors
           (manuscript_id, user_id, first_name, last_name, email, institution, author_order, is_corresponding)
         VALUES ($1, $2, 'Alice', 'Author', 'author@regtest.local', 'IJIDCR Lab', 1, true)`,
        [msId, authorUserId]
      )
      await pool.query(
        `INSERT INTO manuscript_files
           (id, manuscript_id, version_id, file_type, original_filename, storage_provider,
            public_id, resource_type, format, mime_type, file_size_bytes, sha256_checksum, uploaded_by, is_accessible)
         VALUES ($1, $2, $3, 'main_manuscript', $4, 'cloudinary', $5, 'raw', 'pdf', 'application/pdf', $6, $7, $8, true)`,
        [
          fileId,
          msId,
          versionId,
          `${submissionNumber}.pdf`,
          sourcePublicId,
          authorPdf.length,
          crypto.createHash('sha256').update(authorPdf).digest('hex'),
          authorUserId,
        ]
      )
      await pool.query(
        `INSERT INTO publications
           (id, manuscript_id, volume, issue, publication_year, publication_date, published_at, published_by, doi, doi_status, doi_environment, document_status)
         VALUES ($1, $2, 4, 1, 2026, $3, $3, $4, $5, 'registered', 'production', 'pending')`,
        [pubId, msId, pubTime, adminUserId, doi]
      )

      const genRes = await generatePublishedManuscriptPdf(msId, adminUserId, {
        sourceLoader: mockPdfLoader,
        uploader: createMockArticleUploader(),
      })
      expect(genRes.success).toBe(true)

      // Test A (before volume publish): individual PDF has no default page numbers and no Volume Pagination
      const initialPdfText1 = extractTextWithPdftotext(storedAssets.get(genRes.public_id), 1)
      const initialPdfText2 = extractTextWithPdftotext(storedAssets.get(genRes.public_id), 2)
      expect(initialPdfText1).not.toMatch(/Page\s+\d+\s+of\s+\d+/)
      expect(initialPdfText2).not.toMatch(/Page\s+\d+\s+of\s+\d+/)
      expect(initialPdfText1).not.toContain('Volume Pagination')

      return { msId, pubId, submissionNumber, title, initialPublicId: genRes.public_id }
    }

    beforeAll(async () => {
      // Seed users, journal, and category
      adminUserId = crypto.randomUUID()
      authorUserId = crypto.randomUUID()
      createdUserIds.push(adminUserId, authorUserId)

      await pool.query(
        `INSERT INTO users (id, email, first_name, last_name, display_name, account_status, is_email_verified)
         VALUES
           ($1, 'admin@regtest.local', 'Admin', 'Tester', 'Admin Tester', 'active', true),
           ($2, 'author@regtest.local', 'Alice', 'Author', 'Alice Author', 'active', true)`,
        [adminUserId, authorUserId]
      )

      const jRes = await pool.query(`SELECT id FROM journals LIMIT 1`)
      if (jRes.rows.length > 0) {
        journalId = jRes.rows[0].id
      } else {
        journalId = crypto.randomUUID()
        await pool.query(
          `INSERT INTO journals (id, name, short_name, publisher_name, issn_online, website_url)
           VALUES ($1, 'INTERNATIONAL JOURNAL OF INTELLIGENT DIGITAL COMPUTING RESEARCH (IJIDCR)', 'IJIDCR', 'ASGARD INTERNATIONAL RESEARCH PUBLICATION', '2980-4821', 'https://ijidcr-asgard.in/')`,
          [journalId]
        )
      }

      const cRes = await pool.query(`SELECT id FROM categories LIMIT 1`)
      if (cRes.rows.length > 0) {
        categoryId = cRes.rows[0].id
      } else {
        categoryId = crypto.randomUUID()
        await pool.query(`INSERT INTO categories (id, name) VALUES ($1, 'Original Research')`, [categoryId])
      }
    })

    afterAll(async () => {
      await pool.query(`DELETE FROM journal_volume_draft_orders WHERE publication_year = 2026 AND volume = 4`).catch(() => {})
      await pool.query(`DELETE FROM journal_volume_books WHERE publication_year = 2026 AND volume = 4`).catch(() => {})
      await pool.query(`DELETE FROM publications WHERE publication_year = 2026 AND volume = 4`).catch(() => {})
      await pool.query(`DELETE FROM manuscripts WHERE submitted_by = ANY($1::uuid[])`, [createdUserIds]).catch(() => {})
      await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [createdUserIds]).catch(() => {})
    })

    it('executes steps 1–10 cleanly with real DB, triggers, PDF generation, deletion, rebuild, and v2 publish', async () => {
      // Step 1: Publish three 2-page research papers individually in Vol 4 (2026)
      const p1 = await seedPublishedPaper({
        submissionNumber: 'IJIDCR-26-04001',
        title: 'First Quantum Neural Framework',
        doi: '10.68968/IJIDCR_04001',
        seqOrder: 1,
      })
      const p2 = await seedPublishedPaper({
        submissionNumber: 'IJIDCR-26-04002',
        title: 'Second Deleted Research Study',
        doi: '10.68968/IJIDCR_04002',
        seqOrder: 2,
      })
      const p3 = await seedPublishedPaper({
        submissionNumber: 'IJIDCR-26-04003',
        title: 'Third Resilient Distributed Protocol',
        doi: '10.68968/IJIDCR_04003',
        seqOrder: 3,
      })

      // Step 2: Include all three in Volume 4, Version 1
      const v1Gen = await generateVolumeBookVersion(2026, 4, adminUserId, {
        orderedManuscriptIds: [p1.msId, p2.msId, p3.msId],
        pdfLoader: mockPdfLoader,
        uploader: mockBookUploader,
        assetVerifier: mockAssetVerifier,
        articleSourceLoader: mockPdfLoader,
      })
      expect(v1Gen.volume_book.version).toBe(1)
      expect(v1Gen.volume_book.total_articles).toBe(3)
      expect(v1Gen.volume_book.total_article_pages).toBe(6)
      expect(v1Gen.articles.map((a) => [a.submission_number, a.start_page, a.end_page])).toEqual([
        ['IJIDCR-26-04001', 1, 2],
        ['IJIDCR-26-04002', 3, 4],
        ['IJIDCR-26-04003', 5, 6],
      ])

      const v1PdfSnapshotBeforeDelete = Buffer.from(storedAssets.get(v1Gen.volume_book.public_id))

      // Step 3: Publish Version 1
      const articleUploader = createMockArticleUploader()
      const v1Pub = await publishVolumeBookVersion(v1Gen.volume_book.id, adminUserId, {
        assetVerifier: mockAssetVerifier,
        articleUploader,
        articleSourceLoader: mockPdfLoader,
      })
      expect(v1Pub.sync_summary.status).toBe('completed')
      expect(v1Pub.sync_summary.updated).toBe(3)

      // Test A assertions: Confirm publications table & all 3 standalone PDFs + Public Archives API reflect v1
      const pubsAfterV1 = await pool.query(
        `SELECT m.submission_number, p.volume_start_page, p.volume_end_page, p.volume_book_id, mf.public_id
         FROM publications p
         JOIN manuscripts m ON m.id = p.manuscript_id
         JOIN manuscript_files mf ON mf.id = p.document_file_id
         WHERE p.publication_year = 2026 AND p.volume = 4
         ORDER BY m.submission_number`
      )
      expect(pubsAfterV1.rows.map((r) => [r.submission_number, r.volume_start_page, r.volume_end_page, r.volume_book_id])).toEqual([
        ['IJIDCR-26-04001', 1, 2, v1Gen.volume_book.id],
        ['IJIDCR-26-04002', 3, 4, v1Gen.volume_book.id],
        ['IJIDCR-26-04003', 5, 6, v1Gen.volume_book.id],
      ])
      const p1StandalonePublicIdV1 = pubsAfterV1.rows[0].public_id
      const p2StandalonePublicIdV1 = pubsAfterV1.rows[1].public_id
      const p3StandalonePublicIdV1 = pubsAfterV1.rows[2].public_id
      expect(extractTextWithPdftotext(storedAssets.get(p1StandalonePublicIdV1), 1)).toContain('Page 1 of 2')
      expect(extractTextWithPdftotext(storedAssets.get(p1StandalonePublicIdV1), 2)).toContain('Page 2 of 2')
      expect(extractTextWithPdftotext(storedAssets.get(p2StandalonePublicIdV1), 1)).toContain('Page 3 of 4')
      expect(extractTextWithPdftotext(storedAssets.get(p2StandalonePublicIdV1), 2)).toContain('Page 4 of 4')
      const p3StandaloneTextV1 = extractTextWithPdftotext(storedAssets.get(p3StandalonePublicIdV1), 1)
      const p3StandaloneTextV1P2 = extractTextWithPdftotext(storedAssets.get(p3StandalonePublicIdV1), 2)
      expect(p3StandaloneTextV1).not.toContain('Volume Pagination')
      expect(p3StandaloneTextV1).toContain('Vol. 4, Issue 1 (2026)')
      expect(p3StandaloneTextV1).toContain('Page 5 of 6')
      expect(p3StandaloneTextV1P2).toContain('Page 6 of 6')

      const publicResV1 = await request(app).get('/api/public/published')
      expect(publicResV1.status).toBe(200)
      expect(publicResV1.headers['cache-control']).toContain('no-store')
      const vol4ApiV1 = publicResV1.body.filter((a) => a.volume === 4 && a.publication_year === 2026)
      expect(vol4ApiV1.map((a) => [a.submission_number, a.volume_start_page, a.volume_end_page]).sort()).toEqual([
        ['IJIDCR-26-04001', 1, 2],
        ['IJIDCR-26-04002', 3, 4],
        ['IJIDCR-26-04003', 5, 6],
      ])

      const publicP3V1 = await getPublishedArticleById(p3.msId)
      expect(publicP3V1.volume_start_page).toBe(5)
      expect(publicP3V1.volume_end_page).toBe(6)
      expect(publicP3V1.volume_pagination_label).toBe(`Volume Pagination: 5${EN_DASH}6`)

      // Step 4: Delete the second accepted and published manuscript (p2)
      const delRes = await deletePublishedDocument(p2.msId, adminUserId, {})
      expect(delRes.success).toBe(true)

      // Confirm p2 is removed from manuscripts, publications, and draft orders, and remaining draft orders compacted (1, 2)
      const draftOrdersAfterDel = await pool.query(
        `SELECT manuscript_id, article_order FROM journal_volume_draft_orders
         WHERE publication_year = 2026 AND volume = 4 ORDER BY article_order ASC`
      )
      expect(draftOrdersAfterDel.rows.map((r) => [r.manuscript_id, r.article_order])).toEqual([
        [p1.msId, 1],
        [p3.msId, 2],
      ])

      // Confirm V1's historical snapshot preserved p2 metadata with SET NULL & deleted marker
      const v1ArticlesAfterDel = await pool.query(
        `SELECT article_order, manuscript_id, publication_id, source_manuscript_deleted, start_page, end_page, submission_number
         FROM journal_volume_book_articles WHERE volume_book_id = $1 ORDER BY article_order ASC`,
        [v1Gen.volume_book.id]
      )
      expect(v1ArticlesAfterDel.rows).toHaveLength(3)
      expect(v1ArticlesAfterDel.rows[1].manuscript_id).toBeNull()
      expect(v1ArticlesAfterDel.rows[1].publication_id).toBeNull()
      expect(v1ArticlesAfterDel.rows[1].source_manuscript_deleted).toBe(true)
      expect(v1ArticlesAfterDel.rows[1].start_page).toBe(3)
      expect(v1ArticlesAfterDel.rows[1].end_page).toBe(4)

      // Confirm DB trigger rejects inserting deleted p2 into any new manifest
      await expect(
        pool.query(
          `INSERT INTO journal_volume_book_articles
             (volume_book_id, publication_id, manuscript_id, publication_year, volume, issue, article_order, start_page, end_page, page_count, article_title)
           VALUES ($1, $2, $3, 2026, 4, 1, 99, 1, 2, 2, 'Bogus Deleted')`,
          [v1Gen.volume_book.id, p2.pubId, p2.msId]
        )
      ).rejects.toThrow()

      // Step 5: Create Volume 4, Version 2 (even if client passes stale order containing deleted p2!)
      const previewBeforeV2 = await previewVolumeBook(2026, 4, {
        pdfLoader: mockPdfLoader,
      })
      expect(previewBeforeV2.is_stale).toBe(true)
      expect(previewBeforeV2.articles.map((a) => [a.submission_number, a.start_page, a.end_page])).toEqual([
        ['IJIDCR-26-04001', 1, 2],
        ['IJIDCR-26-04003', 3, 4],
      ])

      const v2Gen = await generateVolumeBookVersion(2026, 4, adminUserId, {
        orderedManuscriptIds: [p1.msId, p2.msId, p3.msId],
        pdfLoader: mockPdfLoader,
        uploader: mockBookUploader,
        assetVerifier: mockAssetVerifier,
        articleSourceLoader: mockPdfLoader,
      })

      // Step 6 & 7: Verify deleted p2 excluded and p3 changed from 5–6 to 3–4
      expect(v2Gen.volume_book.version).toBe(2)
      expect(v2Gen.volume_book.status).toBe('ready')
      expect(v2Gen.volume_book.total_articles).toBe(2)
      expect(v2Gen.volume_book.total_article_pages).toBe(4)
      expect(v2Gen.articles.map((a) => [a.submission_number, a.start_page, a.end_page])).toEqual([
        ['IJIDCR-26-04001', 1, 2],
        ['IJIDCR-26-04003', 3, 4],
      ])

      // Step 8: Inspect Version 2 Cover, TOC, and Article pages with pdftotext
      const v2PdfBuf = storedAssets.get(v2Gen.volume_book.public_id)
      const v2Cover = extractTextWithPdftotext(v2PdfBuf, 1)
      expect(v2Cover).toContain('Volume 4 (2026)')
      expect(v2Cover).toContain(`Research Articles: 2`)
      expect(v2Cover).toContain(`Article Pagination: 1${EN_DASH}4`)
      expect(v2Cover).toContain('Edition: Version 2')

      const v2Toc = extractTextWithPdftotext(v2PdfBuf, 2)
      expect(v2Toc).toContain('IJIDCR-26-04001')
      expect(v2Toc).toContain(`1${EN_DASH}2`)
      expect(v2Toc).toContain('IJIDCR-26-04003')
      expect(v2Toc).toContain(`3${EN_DASH}4`)
      expect(v2Toc).not.toContain('IJIDCR-26-04002')
      expect(v2Toc).not.toContain(`5${EN_DASH}6`)

      const v2P3FirstPageIdx = v2Gen.volume_book.front_matter_pages + 3 // 1-based: frontMatter(2) + 3 = page 5
      const v2P3Page1 = extractTextWithPdftotext(v2PdfBuf, v2P3FirstPageIdx)
      const v2P3Page2 = extractTextWithPdftotext(v2PdfBuf, v2P3FirstPageIdx + 1)
      expect(v2P3Page1).toContain('IJIDCR-26-04003')
      expect(v2P3Page1).not.toContain('Volume Pagination:')
      expect(v2P3Page1).toContain('Page 3 of 4')
      expect(v2P3Page2).toContain('Page 4 of 4')
      expect(v2P3Page1).not.toContain('in Volume')

      // Step 9: Verify Version 1 remains unchanged
      const v1Row = await pool.query(`SELECT * FROM journal_volume_books WHERE id = $1`, [v1Gen.volume_book.id])
      expect(v1Row.rows[0].total_articles).toBe(3)
      expect(v1Row.rows[0].total_article_pages).toBe(6)
      expect(Buffer.compare(storedAssets.get(v1Gen.volume_book.public_id), v1PdfSnapshotBeforeDelete)).toBe(0)

      // Test E (draft/ready v2 BEFORE publish must not replace live v1 standalone PDFs)
      const p3BeforeV2Publish = await pool.query(
        `SELECT mf.public_id FROM publications p JOIN manuscript_files mf ON mf.id = p.document_file_id WHERE p.manuscript_id = $1`,
        [p3.msId]
      )
      expect(p3BeforeV2Publish.rows[0].public_id).toBe(p3StandalonePublicIdV1)
      expect(extractTextWithPdftotext(storedAssets.get(p3StandalonePublicIdV1), 1)).toContain('Page 5 of 6')

      // Step 10: Verify Version 2 can be published cleanly and is NOT blocked by v1 staleness
      const detailsBeforePublishV2 = await getVolumeBookDetails(2026, 4)
      const v2Meta = detailsBeforePublishV2.versions.find((v) => v.version === 2)
      const v1Meta = detailsBeforePublishV2.versions.find((v) => v.version === 1)
      expect(v1Meta.is_stale).toBe(true)
      expect(v2Meta.status).toBe('ready')
      expect(v2Meta.is_stale).toBe(false)

      const v2Pub = await publishVolumeBookVersion(v2Gen.volume_book.id, adminUserId, {
        assetVerifier: mockAssetVerifier,
        articleUploader,
        articleSourceLoader: mockPdfLoader,
      })
      expect(v2Pub.volume_book.version).toBe(2)
      expect(v2Pub.volume_book.status).toBe('published')
      expect(v2Pub.volume_book.is_current).toBe(true)
      expect(v2Pub.sync_summary).toMatchObject({ status: 'completed', total: 2, updated: 2, failed: 0 })

      // Verify v1 became superseded while preserving its 3-article snapshot and v1 PDF
      const v1AfterPub = await pool.query(`SELECT status, is_current, total_articles, total_article_pages FROM journal_volume_books WHERE id = $1`, [v1Gen.volume_book.id])
      expect(v1AfterPub.rows[0]).toMatchObject({ status: 'superseded', is_current: false, total_articles: 3, total_article_pages: 6 })
      const v1CoverAfter = extractTextWithPdftotext(storedAssets.get(v1Gen.volume_book.public_id), 1)
      expect(v1CoverAfter).toContain(`Research Articles: 3`)
      expect(v1CoverAfter).toContain(`Article Pagination: 1${EN_DASH}6`)

      // Verify publications DB rows synced atomically to v2 manifest
      const pubsAfterV2 = await pool.query(
        `SELECT m.submission_number, p.volume_start_page, p.volume_end_page, p.volume_book_id, mf.public_id
         FROM publications p
         JOIN manuscripts m ON m.id = p.manuscript_id
         JOIN manuscript_files mf ON mf.id = p.document_file_id
         WHERE p.publication_year = 2026 AND p.volume = 4
         ORDER BY m.submission_number`
      )
      expect(pubsAfterV2.rows.map((r) => [r.submission_number, r.volume_start_page, r.volume_end_page, r.volume_book_id])).toEqual([
        ['IJIDCR-26-04001', 1, 2, v2Gen.volume_book.id],
        ['IJIDCR-26-04003', 3, 4, v2Gen.volume_book.id],
      ])

      // Verify selective regeneration: Paper 1 (unchanged 1–2) reused its existing synced PDF;
      // Paper 3 (changed 5–6 -> 3–4) generated a brand-new public_id while preserving historical v1 artifact
      const p1StandalonePublicIdV2 = pubsAfterV2.rows[0].public_id
      const p3StandalonePublicIdV2 = pubsAfterV2.rows[1].public_id
      expect(p1StandalonePublicIdV2).toBe(p1StandalonePublicIdV1)
      expect(p3StandalonePublicIdV2).not.toBe(p3StandalonePublicIdV1)
      expect(storedAssets.has(p3StandalonePublicIdV1)).toBe(true)

      const p3StandaloneTextV2P1 = extractTextWithPdftotext(storedAssets.get(p3StandalonePublicIdV2), 1)
      const p3StandaloneTextV2P2 = extractTextWithPdftotext(storedAssets.get(p3StandalonePublicIdV2), 2)
      expect(p3StandaloneTextV2P1).not.toContain('Volume Pagination')
      expect(p3StandaloneTextV2P1).toContain('Vol. 4, Issue 1 (2026)')
      expect(p3StandaloneTextV2P1).toContain('10.68968/IJIDCR_04003')
      expect(p3StandaloneTextV2P1).toContain('Page 3 of 4')
      expect(p3StandaloneTextV2P2).toContain('Page 4 of 4')
      expect(p3StandaloneTextV2P1).not.toContain('Page 1 of 2')
      expect(p3StandaloneTextV2P2).not.toContain('Page 2 of 2')
      expect(p3StandaloneTextV2P1).not.toContain('in Volume')

      // Verify Public API + HTTP download route reflect v2 pagination 1–2 and 3–4, no-store headers, and exclude deleted p2
      const publicResV2 = await request(app).get('/api/public/published')
      expect(publicResV2.status).toBe(200)
      expect(publicResV2.headers['cache-control']).toContain('no-store')
      const vol4ApiV2 = publicResV2.body.filter((a) => a.volume === 4 && a.publication_year === 2026)
      expect(vol4ApiV2.map((a) => [a.submission_number, a.volume_start_page, a.volume_end_page, a.volume_pagination_label]).sort()).toEqual([
        ['IJIDCR-26-04001', 1, 2, `Volume Pagination: 1${EN_DASH}2`],
        ['IJIDCR-26-04003', 3, 4, `Volume Pagination: 3${EN_DASH}4`],
      ])

      const downloadRedirect = await request(app).get(`/api/public/published/${p3.msId}/download`)
      expect(downloadRedirect.status).toBe(302)
      expect(downloadRedirect.headers.location).toContain(p3StandalonePublicIdV2)
      expect(downloadRedirect.headers.location).not.toContain(p3StandalonePublicIdV1)

      const deletedApiRes = await request(app).get(`/api/public/published/${p2.msId}`)
      expect(deletedApiRes.status).toBe(404)

      const publicP3V2 = await getPublishedArticleById(p3.msId)
      expect(publicP3V2.volume_start_page).toBe(3)
      expect(publicP3V2.volume_end_page).toBe(4)
      expect(publicP3V2.volume_pagination_label).toBe(`Volume Pagination: 3${EN_DASH}4`)
      expect(publicP3V2.volume_book.version).toBe(2)
      expect(await getPublishedArticleById(p2.msId)).toBeNull()

      // Test E: Simulate individual PDF regeneration failure on v3, ensure sync never falsely marks completed, and retry succeeds
      const v3Gen = await generateVolumeBookVersion(2026, 4, adminUserId, {
        orderedManuscriptIds: [p1.msId, p3.msId],
        pdfLoader: mockPdfLoader,
        uploader: mockBookUploader,
        assetVerifier: mockAssetVerifier,
        articleSourceLoader: mockPdfLoader,
      })
      const partialRes = await publishVolumeBookVersion(v3Gen.volume_book.id, adminUserId, {
        assetVerifier: mockAssetVerifier,
        forceAll: true,
        articlePdfRegenerator: async (msId) => {
          if (msId === p3.msId) throw new Error('Simulated Cloudinary upload outage')
          return { success: true, file_id: null, public_id: p1StandalonePublicIdV2 }
        },
      })
      expect(partialRes.sync_summary.status).toBe('partial')
      expect(partialRes.volume_book.article_pdf_sync_status).toBe('partial')

      const retriedRes = await retryVolumeBook(v3Gen.volume_book.id, adminUserId, {
        articleUploader,
        articleSourceLoader: mockPdfLoader,
      })
      expect(retriedRes.sync_summary.status).toBe('completed')
      expect(retriedRes.volume_book.article_pdf_sync_status).toBe('completed')

      // Verify reprocessing without explicit volumePagination still syncs from latest published volume manifest
      const reprocessedRes = await generatePublishedManuscriptPdf(p3.msId, adminUserId, {
        sourceLoader: mockPdfLoader,
        uploader: articleUploader,
      })
      expect(reprocessedRes.success).toBe(true)
      expect(reprocessedRes.public_id).not.toBe(p3StandalonePublicIdV2)
      expect(extractTextWithPdftotext(storedAssets.get(reprocessedRes.public_id), 1)).toContain('Page 3 of 4')
      expect(extractTextWithPdftotext(storedAssets.get(reprocessedRes.public_id), 2)).toContain('Page 4 of 4')

      const reprocessDownloadRedirect = await request(app).get(`/api/public/published/${p3.msId}/download`)
      expect(reprocessDownloadRedirect.status).toBe(302)
      expect(reprocessDownloadRedirect.headers.location).toContain(reprocessedRes.public_id)

      // Verify issue mismatch does not invent or reuse stale Volume Pagination
      await pool.query(`UPDATE publications SET issue = 2 WHERE manuscript_id = $1`, [p3.msId])
      const mismatchedRes = await generatePublishedManuscriptPdf(p3.msId, adminUserId, {
        sourceLoader: mockPdfLoader,
        uploader: articleUploader,
      })
      expect(mismatchedRes.success).toBe(true)
      expect(extractTextWithPdftotext(storedAssets.get(mismatchedRes.public_id), 1)).not.toMatch(/Page\s+\d+\s+of\s+\d+/)
      await pool.query(`UPDATE publications SET issue = 1 WHERE manuscript_id = $1`, [p3.msId])
    }, 60000)
  }
)
