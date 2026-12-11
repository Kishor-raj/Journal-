import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockPoolQuery = vi.fn()
const mockPoolConnect = vi.fn()
const mockClientQuery = vi.fn()
const mockClientRelease = vi.fn()
const mockGenerateCertificatesForManuscript = vi.fn()
const mockCreateCertificateRows = vi.fn()
const mockCreatePublicationRow = vi.fn()
const mockGeneratePublishedManuscriptPdf = vi.fn()
const mockAllocateDoiForPublication = vi.fn()

vi.mock('../../config/db.js', () => ({
  default: {
    query: (...args) => mockPoolQuery(...args),
    connect: (...args) => mockPoolConnect(...args),
  },
}))

vi.mock('./publication.service.js', () => ({
  validatePublicationMetadata: vi.fn((meta = {}) => ({
    volume: Number(meta.volume || 1),
    issue: Number(meta.issue || 1),
    publicationYear: 2026,
    doi: null,
    articleUrl: null,
  })),
  createPublicationRow: (...args) => mockCreatePublicationRow(...args),
  createCertificateRows: (...args) => mockCreateCertificateRows(...args),
  generateCertificatesForManuscript: (...args) => mockGenerateCertificatesForManuscript(...args),
  processSingleCertificateRecord: vi.fn(),
}))

vi.mock('./published-manuscript.service.js', () => ({
  generatePublishedManuscriptPdf: (...args) => mockGeneratePublishedManuscriptPdf(...args),
  reprocessPublishedManuscript: vi.fn(),
  getPublishedManuscriptStatus: vi.fn(),
}))

vi.mock('./doi.service.js', () => ({
  allocateDoiForPublication: (...args) => mockAllocateDoiForPublication(...args),
  buildArticleLandingUrl: vi.fn((id) => `https://ijidcr-asgard.in/articles/${id}`),
  buildCanonicalDoiUrl: vi.fn((doi) => (doi ? `https://doi.org/${doi}` : null)),
  getDoiDetailsForManuscript: vi.fn(),
}))

vi.mock('./crossref.worker.js', () => ({
  retryCrossrefDeposit: vi.fn(),
}))

import {
  isCertificateGenerationEnabled,
  setCertificateGenerationEnabled,
} from './certificate-config.service.js'
import { publishManuscript } from '../editorial/editorial.service.js'

describe('Certificate Generation Toggle Config & Publish Gating', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPoolConnect.mockResolvedValue({
      query: mockClientQuery,
      release: mockClientRelease,
    })
  })

  it('reads persisted value from system_settings and handles missing row or table (42P01)', async () => {
    mockPoolQuery.mockResolvedValueOnce({ rows: [{ setting_value: false }] })
    expect(await isCertificateGenerationEnabled()).toBe(false)

    mockPoolQuery.mockResolvedValueOnce({ rows: [{ setting_value: true }] })
    expect(await isCertificateGenerationEnabled()).toBe(true)

    mockPoolQuery.mockResolvedValueOnce({ rows: [] })
    expect(await isCertificateGenerationEnabled()).toBe(true)

    mockPoolQuery.mockRejectedValueOnce(Object.assign(new Error('missing table'), { code: '42P01' }))
    expect(await isCertificateGenerationEnabled()).toBe(true)
  })

  it('rejects non-boolean values in setCertificateGenerationEnabled', async () => {
    await expect(setCertificateGenerationEnabled('false', 'admin-1')).rejects.toThrow(/must be a boolean/i)
    await expect(setCertificateGenerationEnabled(1, 'admin-1')).rejects.toThrow(/must be a boolean/i)
  })

  it('persists toggle OFF/ON, recovers stale rows and queues pending certificates when ON', async () => {
    mockClientQuery
      .mockResolvedValueOnce({}) // BEGIN
      .mockResolvedValueOnce({ rows: [{ setting_value: true }] }) // SELECT FOR UPDATE
      .mockResolvedValueOnce({}) // UPSERT system_settings
      .mockResolvedValueOnce({}) // audit_logs
      .mockResolvedValueOnce({}) // workflow_logs
      .mockResolvedValueOnce({}) // COMMIT

    mockPoolQuery
      .mockResolvedValueOnce({ rows: [{ setting_value: false }] }) // getCertificateGenerationSettings setting
      .mockResolvedValueOnce({ rows: [] }) // getCertificateGenerationSettings counts

    const offRes = await setCertificateGenerationEnabled(false, 'admin-1', { triggerWorker: false })
    expect(offRes.certificate_generation_enabled).toBe(false)
    expect(offRes.queued_on_enable).toBe(0)

    mockClientQuery
      .mockResolvedValueOnce({}) // BEGIN
      .mockResolvedValueOnce({ rows: [{ setting_value: false }] }) // SELECT FOR UPDATE
      .mockResolvedValueOnce({}) // UPSERT system_settings
      .mockResolvedValueOnce({ rowCount: 0 }) // recover stale processing rows
      .mockResolvedValueOnce({ rowCount: 3 }) // reset next_attempt_at on pending rows
      .mockResolvedValueOnce({}) // audit_logs
      .mockResolvedValueOnce({}) // workflow_logs
      .mockResolvedValueOnce({}) // COMMIT

    mockPoolQuery
      .mockResolvedValueOnce({ rows: [{ setting_value: true }] })
      .mockResolvedValueOnce({
        rows: [{ workflow_status: 'pending', pdf_status: 'pending', email_status: 'pending', count: 3 }],
      })

    const onRes = await setCertificateGenerationEnabled(true, 'admin-1', { triggerWorker: false })
    expect(onRes.certificate_generation_enabled).toBe(true)
    expect(onRes.queued_on_enable).toBe(3)
    expect(onRes.job_counts.pending).toBe(3)
  })

  it('allocates certificate number in publishManuscript while skipping PDF/email when Certificate Generation is OFF and Crossref is ON', async () => {
    mockClientQuery
      .mockResolvedValueOnce({}) // BEGIN
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ id: 'ms-1', title: 'Independent Toggle Paper', submission_number: 'IJIDCR-26-00050', current_status: 'accepted' }],
      })
      .mockResolvedValueOnce({}) // UPDATE manuscripts status
      .mockResolvedValueOnce({}) // manuscript_status_history
      .mockResolvedValueOnce({ rows: [{ setting_value: true }] }) // isAutomatedCrossrefEnabled(client) -> ON
      .mockResolvedValueOnce({}) // INSERT crossref_deposit_jobs
      .mockResolvedValueOnce({}) // audit_logs
      .mockResolvedValueOnce({}) // user_activity
      .mockResolvedValueOnce({}) // workflow_logs
      .mockResolvedValueOnce({}) // COMMIT

    mockAllocateDoiForPublication.mockResolvedValueOnce({
      doi: '10.68968/IJIDCR_00050',
      doiSuffix: 'IJIDCR_00050',
      doiStatus: 'reserved',
      doiEnvironment: 'test',
      articleUrl: 'https://ijidcr-asgard.in/articles/ms-1',
    })
    mockCreatePublicationRow.mockResolvedValueOnce({ id: 'pub-1', publication_year: 2026 })
    mockCreateCertificateRows.mockResolvedValueOnce({
      certificates: [{ id: 'cert-1', certificate_number: 'AIRP-26-IJIDCR-26-00050' }],
    })
    // Post-commit check: Certificate Generation is OFF
    mockPoolQuery
      .mockResolvedValueOnce({ rows: [{ setting_value: false }] }) // isCertificateGenerationEnabled()
      .mockResolvedValueOnce({}) // INSERT certificate_generation_deferred workflow log
    mockGeneratePublishedManuscriptPdf.mockResolvedValueOnce({ success: true, document_status: 'ready' })

    const res = await publishManuscript('ms-1', 'editor-1', { volume: 1, issue: 1 })

    expect(res.success).toBe(true)
    expect(res.automated_crossref_enabled).toBe(true)
    expect(res.doi).toBe('10.68968/IJIDCR_00050')
    expect(res.certificate_generation_enabled).toBe(false)
    expect(res.certificates_created).toBe(1)
    expect(res.certificates_deferred).toBe(1)
    expect(res.certificates_generated).toBe(0)
    expect(mockCreateCertificateRows).toHaveBeenCalledTimes(1)
    expect(mockGenerateCertificatesForManuscript).not.toHaveBeenCalled()
  })
})
