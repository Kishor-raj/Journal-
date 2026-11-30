import { describe, it, expect, vi, beforeEach } from 'vitest'

let currentRole = 'admin'
const mockGetSettings = vi.fn()
const mockSetEnabled = vi.fn()

vi.mock('../../middleware/authenticate.js', () => ({
  authenticate: (req, _res, next) => {
    req.user = { uid: 'admin-1', role: currentRole }
    next()
  },
}))

vi.mock('../../middleware/authorize.js', () => ({
  requireRole: (...roles) => (req, res, next) => {
    if (!roles.includes(req.user?.role)) {
      return res.status(403).json({ error: 'Forbidden' })
    }
    next()
  },
}))

vi.mock('../publications/crossref-config.service.js', () => ({
  getAutomatedCrossrefSettings: (...args) => mockGetSettings(...args),
  setAutomatedCrossrefEnabled: (...args) => mockSetEnabled(...args),
}))

import 'express-async-errors'
import request from 'supertest'
import express from 'express'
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

describe('admin routes — automated Crossref settings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    currentRole = 'admin'
  })

  it('GET /api/admin/crossref-settings returns settings for admin', async () => {
    const payload = { automated_crossref_enabled: true, environment: 'test', job_counts: { active_total: 0 } }
    mockGetSettings.mockResolvedValueOnce(payload)

    const res = await request(makeApp()).get('/api/admin/crossref-settings')
    expect(res.status).toBe(200)
    expect(res.body).toEqual(payload)
  })

  it('PATCH /api/admin/crossref-settings validates boolean input', async () => {
    const res = await request(makeApp())
      .patch('/api/admin/crossref-settings')
      .send({ automated_crossref_enabled: 'yes' })

    expect(res.status).toBe(400)
    expect(mockSetEnabled).not.toHaveBeenCalled()
  })

  it('PATCH /api/admin/crossref-settings toggles automated Crossref OFF and ON', async () => {
    mockSetEnabled.mockResolvedValueOnce({ automated_crossref_enabled: false })
    const res = await request(makeApp())
      .patch('/api/admin/crossref-settings')
      .send({ automated_crossref_enabled: false })

    expect(res.status).toBe(200)
    expect(res.body.automated_crossref_enabled).toBe(false)
    expect(mockSetEnabled).toHaveBeenCalledWith(false, 'admin-1', expect.any(Object))
  })

  it('blocks non-admin users from accessing crossref settings', async () => {
    currentRole = 'editor'
    const res = await request(makeApp())
      .patch('/api/admin/crossref-settings')
      .send({ automated_crossref_enabled: false })

    expect(res.status).toBe(403)
    expect(mockSetEnabled).not.toHaveBeenCalled()
  })
})
