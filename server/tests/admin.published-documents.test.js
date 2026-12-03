import { describe, it, expect, vi, beforeEach } from 'vitest'

let currentRole = 'admin'

const mockDestroyCloudinaryAsset = vi.fn().mockResolvedValue(true)
const mockGetDownloadUrl = vi.fn((pid) => `https://res.cloudinary.com/demo/raw/upload/fl_attachment/${pid}`)
const mockGetViewUrl = vi.fn((pid) => `https://res.cloudinary.com/demo/raw/upload/${pid}`)

const mockClient = {
  query: vi.fn(),
  release: vi.fn(),
}

vi.mock('../src/config/db.js', () => ({
  default: {
    query: vi.fn(),
    connect: vi.fn(),
  },
}))

vi.mock('../src/middleware/authenticate.js', () => ({
  authenticate: (req, _res, next) => {
    req.user = { uid: 'admin-1', role: currentRole }
    next()
  },
}))

vi.mock('../src/middleware/authorize.js', () => ({
  requireRole: (...roles) => (req, res, next) => {
    if (!roles.includes(req.user?.role)) {
      return res.status(403).json({ error: 'Forbidden' })
    }
    next()
  },
}))

vi.mock('../src/modules/manuscripts/files.service.js', () => ({
  destroyCloudinaryAsset: (...args) => mockDestroyCloudinaryAsset(...args),
}))

vi.mock('../src/modules/publications/published-manuscript.storage.js', () => ({
  getPublishedManuscriptDownloadUrl: (...args) => mockGetDownloadUrl(...args),
  getPublishedManuscriptViewUrl: (...args) => mockGetViewUrl(...args),
}))

vi.mock('../src/modules/publications/crossref-config.service.js', () => ({
  getAutomatedCrossrefSettings: vi.fn(),
  setAutomatedCrossrefEnabled: vi.fn(),
}))

import 'express-async-errors'
import express from 'express'
import request from 'supertest'
import pool from '../src/config/db.js'
import adminRoutes from '../src/modules/admin/admin.routes.js'

function makeApp() {
  const app = express()
  app.use(express.json())
  app.use('/api/admin', adminRoutes)
  app.use((err, _req, res, _next) => {
    res.status(err.statusCode || 500).json({ error: err.message })
  })
  return app
}

describe('Admin Published Documents Routes & Service', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    currentRole = 'admin'
    pool.query.mockReset()
    mockClient.query.mockReset()
    pool.connect.mockResolvedValue(mockClient)
  })

  it('lists published documents with view and download URLs for admin', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [{ total: 1 }] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'ms-1',
            title: 'AI in Healthcare',
            submission_number: 'IJIDCR-26-00010',
            current_status: 'published',
            volume: 2,
            issue: 1,
            publication_year: 2026,
            doi: '10.68968/IJIDCR_00010',
            document_status: 'ready',
            document_public_id: 'published-manuscripts/2026/IJIDCR-26-00010/manuscript-IJIDCR-26-00010',
            authors: [{ first_name: 'Jane', last_name: 'Doe', is_corresponding: true }],
          },
        ],
      })

    const res = await request(makeApp()).get('/api/admin/published-documents?search=Healthcare&year=2026')

    expect(res.status).toBe(200)
    expect(res.body.total).toBe(1)
    expect(res.body.documents).toHaveLength(1)
    expect(res.body.documents[0]).toMatchObject({
      id: 'ms-1',
      submission_number: 'IJIDCR-26-00010',
      doi_url: 'https://doi.org/10.68968/IJIDCR_00010',
      view_url: 'https://res.cloudinary.com/demo/raw/upload/published-manuscripts/2026/IJIDCR-26-00010/manuscript-IJIDCR-26-00010',
      download_url: 'https://res.cloudinary.com/demo/raw/upload/fl_attachment/published-manuscripts/2026/IJIDCR-26-00010/manuscript-IJIDCR-26-00010',
    })
  })

  it('rejects non-admin access to published documents endpoints', async () => {
    currentRole = 'editor'
    const listRes = await request(makeApp()).get('/api/admin/published-documents')
    expect(listRes.status).toBe(403)

    const delRes = await request(makeApp()).delete('/api/admin/published-documents/ms-1')
    expect(delRes.status).toBe(403)
  })

  it('returns 400 when attempting to delete a non-published manuscript', async () => {
    mockClient.query
      .mockResolvedValueOnce({}) // BEGIN
      .mockResolvedValueOnce({ rows: [{ id: 'ms-2', title: 'Draft Paper', submission_number: 'IJIDCR-26-00011', current_status: 'accepted' }] })
      .mockResolvedValueOnce({}) // ROLLBACK

    const res = await request(makeApp()).delete('/api/admin/published-documents/ms-2')
    expect(res.status).toBe(400)
    expect(mockDestroyCloudinaryAsset).not.toHaveBeenCalled()
  })

  it('deletes a published document across DB tables, cancels pending emails, audits, and destroys Cloudinary assets', async () => {
    mockClient.query
      .mockResolvedValueOnce({}) // BEGIN
      .mockResolvedValueOnce({ rows: [{ id: 'ms-1', title: 'Published Paper', submission_number: 'IJIDCR-26-00010', current_status: 'published' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'pub-1', doi: '10.68968/IJIDCR_00010', volume: 2, issue: 1, publication_year: 2026 }] })
      .mockResolvedValueOnce({
        rows: [
          { public_id: 'published-manuscripts/2026/IJIDCR-26-00010/manuscript-IJIDCR-26-00010', resource_type: 'raw', format: 'pdf', mime_type: 'application/pdf' },
        ],
      })
      .mockResolvedValueOnce({
        rows: [{ public_id: 'certificates/2026/IJIDCR-26-00010/author-1' }],
      })
      .mockResolvedValueOnce({}) // DELETE crossref_deposit_jobs
      .mockResolvedValueOnce({}) // UPDATE publications SET document_file_id = NULL
      .mockResolvedValueOnce({}) // DELETE publications
      .mockResolvedValueOnce({}) // DELETE publication_certificates
      .mockResolvedValueOnce({}) // UPDATE email_notifications
      .mockResolvedValueOnce({}) // UPDATE manuscripts SET current_version_id = NULL
      .mockResolvedValueOnce({}) // DELETE manuscripts
      .mockResolvedValueOnce({}) // INSERT audit_logs
      .mockResolvedValueOnce({}) // COMMIT

    const res = await request(makeApp()).delete('/api/admin/published-documents/ms-1')

    expect(res.status).toBe(200)
    expect(res.body.success).toBe(true)
    expect(res.body.deleted.manuscript_id).toBe('ms-1')

    const executedSql = mockClient.query.mock.calls.map((c) => String(c[0]))
    expect(executedSql.some((s) => s.includes('DELETE FROM crossref_deposit_jobs'))).toBe(true)
    expect(executedSql.some((s) => s.includes('DELETE FROM publications'))).toBe(true)
    expect(executedSql.some((s) => s.includes('DELETE FROM publication_certificates'))).toBe(true)
    expect(executedSql.some((s) => s.includes('DELETE FROM manuscripts'))).toBe(true)
    expect(executedSql.some((s) => s.includes("'published_document_deleted'"))).toBe(true)

    expect(mockDestroyCloudinaryAsset).toHaveBeenCalledTimes(2)
  })
})
