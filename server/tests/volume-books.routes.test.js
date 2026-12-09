import { describe, it, expect, vi, beforeEach } from 'vitest'
import request from 'supertest'
import { PDFDocument } from 'pdf-lib'

let mockSessionRole = 'editor'

vi.mock('../src/modules/auth/auth.service.js', async () => {
  const actual = await vi.importActual('../src/modules/auth/auth.service.js')
  return {
    ...actual,
    findSession: vi.fn(async (tokenHash) => {
      if (!tokenHash) return null
      return {
        id: 'test-session',
        uid: '00000000-0000-0000-0000-000000000099',
        role_name: mockSessionRole,
        account_status: 'active',
      }
    }),
    touchSession: vi.fn().mockResolvedValue(undefined),
  }
})

vi.mock('../src/config/db.js', () => ({
  default: {
    query: vi.fn(),
    connect: vi.fn(),
  },
}))

vi.mock('../src/modules/publications/volume-book.storage.js', async () => {
  const actual = await vi.importActual('../src/modules/publications/volume-book.storage.js')
  return {
    ...actual,
    fetchCloudinaryPdfBuffer: vi.fn(),
    uploadVolumeBookPdf: vi.fn(),
    verifyVolumeBookAsset: vi.fn(),
  }
})

import pool from '../src/config/db.js'
import app from '../src/app.js'
import * as volumeBookStorage from '../src/modules/publications/volume-book.storage.js'
import {
  generateVolumeBookVersion,
  publishVolumeBookVersion,
  retryVolumeBook,
  detectVolumeBookStaleness,
  getVolumeBookDetails,
} from '../src/modules/publications/volume-book.service.js'
import {
  extractErrorDetails,
  fetchUrlBufferWithRetry,
  withCloudinaryRetry,
} from '../src/modules/publications/volume-book.storage.js'

function signRoleToken(role) {
  mockSessionRole = role
  return `mock-session-token-${role}`
}

async function makeTestPdf(pages = 2) {
  const doc = await PDFDocument.create()
  for (let i = 0; i < pages; i++) {
    doc.addPage([595.28, 841.89]).drawText(`Page ${i + 1}`, { x: 60, y: 500, size: 12 })
  }
  return Buffer.from(await doc.save())
}

describe('Volume Books API Authorization, Public Visibility & Lifecycle Safety', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    pool.query.mockResolvedValue({ rows: [] })
  })

  it('denies anonymous, author, reviewer, and moderator access to protected volume-book endpoints', async () => {
    await request(app).get('/api/volume-books').expect(401)
    await request(app).post('/api/volume-books/2026/1/generate').expect(401)

    for (const role of ['author', 'reviewer', 'moderator']) {
      const token = signRoleToken(role)
      await request(app)
        .get('/api/volume-books')
        .set('Authorization', `Bearer ${token}`)
        .expect(403)
      await request(app)
        .post('/api/volume-books/2026/1/generate')
        .set('Authorization', `Bearer ${token}`)
        .expect(403)
      await request(app)
        .post('/api/volume-books/versions/00000000-0000-0000-0000-000000000001/publish')
        .set('Authorization', `Bearer ${token}`)
        .expect(403)
      await request(app)
        .put('/api/volume-books/2026/1/order')
        .set('Authorization', `Bearer ${token}`)
        .send({ ordered_manuscript_ids: ['a'] })
        .expect(403)
    }
  })

  it('allows editor and admin access to volume-book listing and public endpoints expose only published current books', async () => {
    pool.query.mockImplementation((sql) => {
      if (sql.includes('FROM volume_keys')) {
        return Promise.resolve({ rows: [] })
      }
      if (sql.includes('FROM journal_volume_books') && sql.includes("status = 'published'")) {
        return Promise.resolve({ rows: [] })
      }
      return Promise.resolve({ rows: [] })
    })

    const editorToken = signRoleToken('editor')
    await request(app)
      .get('/api/volume-books')
      .set('Authorization', `Bearer ${editorToken}`)
      .expect(200)

    const adminToken = signRoleToken('admin')
    await request(app)
      .get('/api/volume-books')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200)

    // Public endpoints return empty array / 404 when no current published volume book exists
    const pubList = await request(app).get('/api/public/volume-books').expect(200)
    expect(pubList.body).toEqual([])

    await request(app).get('/api/public/volume-books/2026/1').expect(404)
  })

  it('rejects concurrent generation when an active generating build is already running', async () => {
    const mockClient = {
      query: vi.fn((sql) => {
        if (sql.includes("status = 'generating'")) {
          return Promise.resolve({ rows: [{ id: 'vb-1', version: 1 }] })
        }
        return Promise.resolve({ rows: [] })
      }),
      release: vi.fn(),
    }
    pool.connect.mockResolvedValueOnce(mockClient)

    await expect(
      generateVolumeBookVersion(2026, 1, 'editor-1')
    ).rejects.toThrow(/already generating/)
    expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK')
  })

  it('marks volume book failed cleanly if Cloudinary upload fails, leaving no partial snapshot', async () => {
    const pdfBuf = await makeTestPdf(2)
    const initClient = {
      query: vi.fn((sql) => {
        if (sql.includes('FROM publications p')) {
          return Promise.resolve({
            rows: [
              {
                publication_id: 'pub-1',
                manuscript_id: 'ms-1',
                volume: 1,
                issue: 1,
                publication_year: 2026,
                published_at: '2026-01-10T00:00:00Z',
                title: 'Test Paper',
                submission_number: 'IJIDCR-26-00001',
                document_status: 'ready',
                document_file_id: 'mf-1',
                mf_id: 'mf-1',
                mf_file_type: 'published_manuscript',
                mf_original_filename: 'IJIDCR-26-00001-published.pdf',
                mf_public_id: 'published-manuscripts/2026/IJIDCR-26-00001/manuscript-IJIDCR-26-00001',
                mf_resource_type: 'raw',
                mf_format: 'pdf',
                mf_mime_type: 'application/pdf',
                mf_is_accessible: true,
                authors: [],
              },
            ],
          })
        }
        if (sql.includes('INSERT INTO journal_volume_books')) {
          return Promise.resolve({ rows: [{ id: 'vb-failed-1', version: 1 }] })
        }
        return Promise.resolve({ rows: [] })
      }),
      release: vi.fn(),
    }
    pool.connect.mockResolvedValueOnce(initClient)

    volumeBookStorage.fetchCloudinaryPdfBuffer.mockResolvedValueOnce(pdfBuf)
    volumeBookStorage.uploadVolumeBookPdf.mockRejectedValueOnce(new Error('Cloudinary 503'))

    await expect(
      generateVolumeBookVersion(2026, 1, 'editor-1')
    ).rejects.toThrow(/Cloudinary 503/)

    expect(pool.query).toHaveBeenCalledWith(
      expect.stringContaining("SET status = 'failed'"),
      ['vb-failed-1', 'Cloudinary 503']
    )
  })

  it('tracks partial completion if an individual article PDF regeneration fails after volume release and supports idempotent retry', async () => {
    const bookRow = {
      id: 'vb-pub-1',
      publication_year: 2026,
      volume: 1,
      version: 1,
      status: 'ready',
      is_current: false,
      public_id: 'journal/volume-books/2026/volume-1/v1/ijidcr-vol-1-2026-v1',
      resource_type: 'raw',
      file_size_bytes: 5000,
    }

    const pubClient = {
      query: vi.fn((sql) => {
        if (sql.includes('FROM journal_volume_books WHERE id = $1 FOR UPDATE')) {
          return Promise.resolve({ rows: [bookRow] })
        }
        if (sql.includes('FROM journal_volume_book_articles jvba')) {
          return Promise.resolve({
            rows: [
              {
                id: 'vba-1',
                publication_id: 'pub-1',
                manuscript_id: 'ms-1',
                live_pub_id: 'pub-1',
                live_status: 'published',
                live_year: 2026,
                live_volume: 1,
                source_file_id: 'mf-1',
                live_document_file_id: 'mf-1',
              },
              {
                id: 'vba-2',
                publication_id: 'pub-2',
                manuscript_id: 'ms-2',
                live_pub_id: 'pub-2',
                live_status: 'published',
                live_year: 2026,
                live_volume: 1,
                source_file_id: 'mf-2',
                live_document_file_id: 'mf-2',
              },
            ],
          })
        }
        if (sql.includes('FROM publications p') && sql.includes('JOIN manuscripts m')) {
          return Promise.resolve({
            rows: [
              { id: 'pub-1', submission_number: 'SUB-1' },
              { id: 'pub-2', submission_number: 'SUB-2' },
            ],
          })
        }
        return Promise.resolve({ rows: [] })
      }),
      release: vi.fn(),
    }
    pool.connect.mockResolvedValueOnce(pubClient)

    let currentSyncStatus = 'syncing'
    let art2Status = 'pending'

    pool.query.mockImplementation((sql, params) => {
      if (sql.includes('SELECT publication_year, volume, status, is_current')) {
        return Promise.resolve({ rows: [bookRow] })
      }
      if (sql.includes('SELECT * FROM journal_volume_books WHERE id = $1')) {
        return Promise.resolve({
          rows: [{ ...bookRow, status: 'published', is_current: true, article_pdf_sync_status: currentSyncStatus }],
        })
      }
      if (sql.includes('SELECT * FROM journal_volume_book_articles')) {
        return Promise.resolve({
          rows: [
            { id: 'vba-1', manuscript_id: 'ms-1', start_page: 1, end_page: 2, submission_number: 'SUB-1', article_title: 'Paper 1', individual_pdf_status: 'pending' },
            { id: 'vba-2', manuscript_id: 'ms-2', start_page: 3, end_page: 4, submission_number: 'SUB-2', article_title: 'Paper 2', individual_pdf_status: art2Status },
          ],
        })
      }
      if (sql.includes('UPDATE journal_volume_books') && sql.includes('article_pdf_sync_status = $2')) {
        currentSyncStatus = params[1]
        return Promise.resolve({
          rows: [{ ...bookRow, status: 'published', is_current: true, article_pdf_sync_status: params[1], article_pdf_sync_error: params[2] }],
        })
      }
      return Promise.resolve({ rows: [] })
    })

    volumeBookStorage.verifyVolumeBookAsset.mockResolvedValue({ verified: true })

    const regenerator = vi
      .fn()
      .mockResolvedValueOnce({ success: true, file_id: 'mf-1b', public_id: 'pub-1b' })
      .mockResolvedValueOnce({ success: false, error: 'LibreOffice timeout' })

    const releaseRes = await publishVolumeBookVersion('vb-pub-1', 'editor-1', {
      articlePdfRegenerator: regenerator,
    })

    expect(releaseRes.volume_book.status).toBe('published')
    expect(releaseRes.sync_summary.status).toBe('partial')
    expect(releaseRes.sync_summary.updated).toBe(1)
    expect(releaseRes.sync_summary.failed).toBe(1)

    // Now test idempotent retry: only ms-2 should be regenerated when art1 is already 'updated'
    pool.query.mockImplementation((sql, params) => {
      if (sql.includes('SELECT * FROM journal_volume_books WHERE id = $1')) {
        return Promise.resolve({
          rows: [{ ...bookRow, status: 'published', is_current: true, article_pdf_sync_status: 'partial' }],
        })
      }
      if (sql.includes('SELECT * FROM journal_volume_book_articles')) {
        return Promise.resolve({
          rows: [
            { id: 'vba-1', manuscript_id: 'ms-1', start_page: 1, end_page: 2, submission_number: 'SUB-1', article_title: 'Paper 1', individual_pdf_status: 'updated' },
            { id: 'vba-2', manuscript_id: 'ms-2', start_page: 3, end_page: 4, submission_number: 'SUB-2', article_title: 'Paper 2', individual_pdf_status: 'failed' },
          ],
        })
      }
      if (sql.includes('UPDATE journal_volume_books') && sql.includes('article_pdf_sync_status = $2')) {
        return Promise.resolve({
          rows: [{ ...bookRow, status: 'published', is_current: true, article_pdf_sync_status: params[1] }],
        })
      }
      return Promise.resolve({ rows: [] })
    })

    const retryRegenerator = vi.fn().mockResolvedValueOnce({ success: true, file_id: 'mf-2b', public_id: 'pub-2b' })
    const retryRes = await retryVolumeBook('vb-pub-1', 'editor-1', {
      articlePdfRegenerator: retryRegenerator,
    })

    expect(retryRegenerator).toHaveBeenCalledTimes(1)
    expect(retryRegenerator).toHaveBeenCalledWith('ms-2', 'editor-1', expect.any(Object))
    expect(retryRes.sync_summary.status).toBe('completed')
  })

  it('detects stale snapshots when an article is deleted, moved to another volume, or a new article is published', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [{ id: 'vb-1', publication_year: 2026, volume: 1 }] })
      .mockResolvedValueOnce({
        rows: [
          {
            publication_id: 'pub-1',
            submission_number: 'IJIDCR-26-00001',
            article_title: 'Deleted Paper',
            live_pub_id: null,
            live_status: null,
          },
          {
            publication_id: 'pub-2',
            submission_number: 'IJIDCR-26-00002',
            article_title: 'Moved Paper',
            live_pub_id: 'pub-2',
            live_status: 'published',
            live_year: 2026,
            live_volume: 2,
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          { id: 'pub-3', submission_number: 'IJIDCR-26-00003', title: 'Newly Published Paper' },
        ],
      })

    const staleness = await detectVolumeBookStaleness('vb-1')
    expect(staleness.is_stale).toBe(true)
    expect(staleness.stale_reasons.length).toBe(3)
    expect(staleness.stale_reasons.join(' ')).toMatch(/deleted or unpublished/i)
    expect(staleness.stale_reasons.join(' ')).toMatch(/moved to Vol\. 2/i)
    expect(staleness.stale_reasons.join(' ')).toMatch(/New published article/i)
  })

  it('marks ready v2 non-stale in getVolumeBookDetails even when current published v1 is stale due to a deleted article', async () => {
    const v2Row = {
      id: 'vb-2',
      publication_year: 2026,
      volume: 4,
      version: 2,
      status: 'ready',
      is_current: false,
      total_articles: 2,
      total_article_pages: 4,
      front_matter_pages: 2,
      total_book_pages: 6,
      public_id: 'journal/volume-books/2026/volume-4/v2/book',
    }
    const v1Row = {
      id: 'vb-1',
      publication_year: 2026,
      volume: 4,
      version: 1,
      status: 'published',
      is_current: true,
      total_articles: 3,
      total_article_pages: 6,
      front_matter_pages: 2,
      total_book_pages: 8,
      public_id: 'journal/volume-books/2026/volume-4/v1/book',
    }

    pool.query.mockImplementation((sql, params) => {
      if (sql.includes('FROM journal_volume_books') && sql.includes('ORDER BY version DESC')) {
        return Promise.resolve({ rows: [v2Row, v1Row] })
      }
      if (sql.includes('FROM journal_volume_book_articles') && sql.includes('WHERE volume_book_id = $1') && !sql.includes('LEFT JOIN')) {
        if (params[0] === 'vb-2') {
          return Promise.resolve({
            rows: [
              { id: 'a1', manuscript_id: 'm1', start_page: 1, end_page: 2 },
              { id: 'a3', manuscript_id: 'm3', start_page: 3, end_page: 4 },
            ],
          })
        }
        return Promise.resolve({
          rows: [
            { id: 'a1', manuscript_id: 'm1', start_page: 1, end_page: 2 },
            { id: 'a2', manuscript_id: null, source_manuscript_deleted: true, start_page: 3, end_page: 4 },
            { id: 'a3', manuscript_id: 'm3', start_page: 5, end_page: 6 },
          ],
        })
      }
      if (sql.includes('SELECT * FROM journal_volume_books WHERE id = $1')) {
        return Promise.resolve({ rows: [params[0] === 'vb-2' ? v2Row : v1Row] })
      }
      if (sql.includes('FROM journal_volume_book_articles jvba')) {
        if (params[0] === 'vb-2') {
          return Promise.resolve({
            rows: [
              { publication_id: 'pub-1', live_pub_id: 'pub-1', live_status: 'published', live_year: 2026, live_volume: 4, submission_number: 'SUB-1' },
              { publication_id: 'pub-3', live_pub_id: 'pub-3', live_status: 'published', live_year: 2026, live_volume: 4, submission_number: 'SUB-3' },
            ],
          })
        }
        return Promise.resolve({
          rows: [
            { publication_id: 'pub-1', live_pub_id: 'pub-1', live_status: 'published', live_year: 2026, live_volume: 4, submission_number: 'SUB-1' },
            { publication_id: null, live_pub_id: null, live_status: null, source_manuscript_deleted: true, submission_number: 'SUB-2', article_title: 'Deleted Paper 2' },
            { publication_id: 'pub-3', live_pub_id: 'pub-3', live_status: 'published', live_year: 2026, live_volume: 4, submission_number: 'SUB-3' },
          ],
        })
      }
      if (sql.includes('FROM publications p') && sql.includes('WHERE m.current_status')) {
        return Promise.resolve({
          rows: [
            { id: 'pub-1', submission_number: 'SUB-1', title: 'Paper 1' },
            { id: 'pub-3', submission_number: 'SUB-3', title: 'Paper 3' },
          ],
        })
      }
      return Promise.resolve({ rows: [] })
    })

    const details = await getVolumeBookDetails(2026, 4)
    const v2 = details.versions.find((v) => v.version === 2)
    const v1 = details.versions.find((v) => v.version === 1)
    expect(v1.is_stale).toBe(true)
    expect(v1.stale_reasons.join(' ')).toMatch(/deleted or unpublished/i)
    expect(v2.status).toBe('ready')
    expect(v2.is_stale).toBe(false)
    expect(v2.stale_reasons).toEqual([])
  })

  it('retries transient Cloudinary fetch/upload timeouts and surfaces detailed 504 errors instead of bare fetch failed / 500', async () => {
    const netErr = new TypeError('fetch failed')
    netErr.cause = Object.assign(new Error('getaddrinfo EAI_AGAIN res.cloudinary.com'), {
      code: 'EAI_AGAIN',
    })
    const extracted = extractErrorDetails(netErr)
    expect(extracted.message).toContain('EAI_AGAIN')
    expect(extracted.message).toContain('res.cloudinary.com')

    const originalFetch = globalThis.fetch
    let attempts = 0
    globalThis.fetch = vi.fn().mockImplementation(async () => {
      attempts += 1
      if (attempts === 1) throw netErr
      return new Response(new Uint8Array([37, 80, 68, 70, 45]), { status: 200 })
    })
    try {
      const buf = await fetchUrlBufferWithRetry('https://example.test/sample.pdf', {
        label: 'sample.pdf',
        timeoutMs: 2000,
        maxAttempts: 2,
      })
      expect(buf.toString('utf8')).toBe('%PDF-')
      expect(attempts).toBe(2)
    } finally {
      globalThis.fetch = originalFetch
    }

    let cloudAttempts = 0
    const res = await withCloudinaryRetry(
      async () => {
        cloudAttempts += 1
        if (cloudAttempts === 1) {
          throw { message: 'Request Timeout', http_code: 499 }
        }
        return { ok: true }
      },
      { label: 'Cloudinary upload test', maxAttempts: 2 }
    )
    expect(res).toEqual({ ok: true })
    expect(cloudAttempts).toBe(2)

    await expect(
      withCloudinaryRetry(
        async () => {
          throw { message: 'Request Timeout', http_code: 499 }
        },
        { label: 'Cloudinary upload test', maxAttempts: 1 }
      )
    ).rejects.toMatchObject({ statusCode: 504 })
  })
})
