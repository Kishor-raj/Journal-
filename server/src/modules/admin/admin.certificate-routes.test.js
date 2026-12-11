import { describe, it, expect, vi, beforeEach } from 'vitest'
import express from 'express'
import request from 'supertest'

let mockUserRole = 'admin'
const mockGetCertSettings = vi.fn()
const mockSetCertEnabled = vi.fn()

vi.mock('../../middleware/authenticate.js', () => ({
  authenticate: (req, _res, next) => {
    req.user = { uid: '00000000-0000-0000-0000-000000000001', role_name: mockUserRole }
    next()
  },
}))

vi.mock('../../middleware/authorize.js', () => ({
  requireRole: (...roles) => (req, res, next) => {
    if (!roles.includes(req.user?.role_name)) {
      return res.status(403).json({ error: 'Insufficient permissions' })
    }
    next()
  },
}))

vi.mock('../publications/crossref-config.service.js', () => ({
  getAutomatedCrossrefSettings: vi.fn(),
  setAutomatedCrossrefEnabled: vi.fn(),
}))

vi.mock('../publications/certificate-config.service.js', () => ({
  getCertificateGenerationSettings: (...args) => mockGetCertSettings(...args),
  setCertificateGenerationEnabled: (...args) => mockSetCertEnabled(...args),
}))

vi.mock('./admin.publications.service.js', () => ({
  listPublishedDocuments: vi.fn(),
  deletePublishedDocument: vi.fn(),
}))

import adminRoutes from './admin.routes.js'

function makeApp() {
  const app = express()
  app.use(express.json())
  app.use('/api/admin', adminRoutes)
  app.use((err, _req, res, _next) => {
    res.status(err.statusCode || 500).json({ error: err.message })
  })
  return app
}

describe('Admin Certificate Generation Settings Routes', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUserRole = 'admin'
  })

  it('GET /api/admin/certificate-settings returns settings for admin', async () => {
    const payload = {
      certificate_generation_enabled: true,
      job_counts: { pending: 0, processing: 0, completed: 2, failed: 0 },
    }
    mockGetCertSettings.mockResolvedValueOnce(payload)

    const res = await request(makeApp()).get('/api/admin/certificate-settings')
    expect(res.status).toBe(200)
    expect(res.body).toEqual(payload)
  })

  it('PATCH /api/admin/certificate-settings validates boolean input', async () => {
    const res = await request(makeApp())
      .patch('/api/admin/certificate-settings')
      .send({ certificate_generation_enabled: 'yes' })

    expect(res.status).toBe(400)
    expect(mockSetCertEnabled).not.toHaveBeenCalled()
  })

  it('PATCH /api/admin/certificate-settings toggles Certificate Generation OFF and ON', async () => {
    mockSetCertEnabled.mockResolvedValueOnce({
      certificate_generation_enabled: false,
      queued_on_enable: 0,
    })
    const offRes = await request(makeApp())
      .patch('/api/admin/certificate-settings')
      .send({ certificate_generation_enabled: false })
    expect(offRes.status).toBe(200)
    expect(offRes.body.certificate_generation_enabled).toBe(false)

    mockSetCertEnabled.mockResolvedValueOnce({
      certificate_generation_enabled: true,
      queued_on_enable: 3,
    })
    const onRes = await request(makeApp())
      .patch('/api/admin/certificate-settings')
      .send({ certificate_generation_enabled: true })
    expect(onRes.status).toBe(200)
    expect(onRes.body.certificate_generation_enabled).toBe(true)
    expect(onRes.body.queued_on_enable).toBe(3)
  })

  it('blocks non-admin users from accessing or mutating certificate settings', async () => {
    mockUserRole = 'editor'
    const getRes = await request(makeApp()).get('/api/admin/certificate-settings')
    expect(getRes.status).toBe(403)

    const patchRes = await request(makeApp())
      .patch('/api/admin/certificate-settings')
      .send({ certificate_generation_enabled: false })
    expect(patchRes.status).toBe(403)
    expect(mockSetCertEnabled).not.toHaveBeenCalled()
  })
})
