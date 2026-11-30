import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockPoolQuery = vi.fn()
const mockPoolConnect = vi.fn()
const mockClientQuery = vi.fn()
const mockClientRelease = vi.fn()
const mockSubmitCrossrefDeposit = vi.fn()
const mockFetchCrossrefSubmissionLog = vi.fn()
const mockGeneratePublishedManuscriptPdf = vi.fn()
const mockGenerateCertificatesForManuscript = vi.fn()
const mockCreatePublicationRow = vi.fn()
const mockCreateCertificateRows = vi.fn()
const mockAllocateDoiForPublication = vi.fn()

vi.mock('../../config/db.js', () => ({
  default: {
    query: (...args) => mockPoolQuery(...args),
    connect: (...args) => mockPoolConnect(...args),
  },
}))

vi.mock('./crossref.service.js', () => ({
  generateCrossrefDepositXml: vi.fn(() => '<xml />'),
  submitCrossrefDeposit: (...args) => mockSubmitCrossrefDeposit(...args),
  fetchCrossrefSubmissionLog: (...args) => mockFetchCrossrefSubmissionLog(...args),
  parseCrossrefSubmissionLog: vi.fn(),
}))

vi.mock('./published-manuscript.service.js', () => ({
  generatePublishedManuscriptPdf: (...args) => mockGeneratePublishedManuscriptPdf(...args),
  reprocessPublishedManuscript: vi.fn(),
  getPublishedManuscriptStatus: vi.fn(),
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
}))

vi.mock('./doi.service.js', () => ({
  allocateDoiForPublication: (...args) => mockAllocateDoiForPublication(...args),
  buildArticleLandingUrl: vi.fn((id) => `https://ijidcr-asgard.in/articles/${id}`),
  buildCanonicalDoiUrl: vi.fn((doi) => (doi ? `https://doi.org/${doi}` : null)),
  getDoiDetailsForManuscript: vi.fn(),
}))

import {
  parseBooleanSetting,
  isAutomatedCrossrefEnabled,
  setAutomatedCrossrefEnabled,
} from './crossref-config.service.js'
import {
  runCrossrefWorkerOnce,
  processQueuedCrossrefJobs,
  processPendingCrossrefVerifications,
  retryCrossrefDeposit,
} from './crossref.worker.js'
import { publishManuscript } from '../editorial/editorial.service.js'

describe('Automated Crossref Config & Toggle Safety', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPoolConnect.mockResolvedValue({
      query: mockClientQuery,
      release: mockClientRelease,
    })
  })

  describe('parseBooleanSetting & isAutomatedCrossrefEnabled', () => {
    it('parses boolean, string, and object settings accurately', () => {
      expect(parseBooleanSetting(true)).toBe(true)
      expect(parseBooleanSetting(false)).toBe(false)
      expect(parseBooleanSetting('false')).toBe(false)
      expect(parseBooleanSetting('TRUE')).toBe(true)
      expect(parseBooleanSetting({ enabled: false })).toBe(false)
      expect(parseBooleanSetting(null, true)).toBe(true)
    })

    it('reads persisted value from system_settings', async () => {
      mockPoolQuery.mockResolvedValueOnce({ rows: [{ setting_value: false }] })
      expect(await isAutomatedCrossrefEnabled()).toBe(false)

      mockPoolQuery.mockResolvedValueOnce({ rows: [{ setting_value: true }] })
      expect(await isAutomatedCrossrefEnabled()).toBe(true)
    })

    it('defaults to true when row is absent or system_settings table is not yet migrated (42P01)', async () => {
      mockPoolQuery.mockResolvedValueOnce({ rows: [] })
      expect(await isAutomatedCrossrefEnabled()).toBe(true)

      mockPoolQuery.mockRejectedValueOnce(Object.assign(new Error('missing table'), { code: '42P01' }))
      expect(await isAutomatedCrossrefEnabled()).toBe(true)
    })

    it('rethrows unexpected database errors instead of silently overriding state', async () => {
      mockPoolQuery.mockRejectedValueOnce(new Error('connection refused'))
      await expect(isAutomatedCrossrefEnabled()).rejects.toThrow('connection refused')
    })
  })

  describe('setAutomatedCrossrefEnabled', () => {
    it('rejects non-boolean values with 400', async () => {
      await expect(setAutomatedCrossrefEnabled('false', 'admin-1')).rejects.toThrow(/must be a boolean/i)
      await expect(setAutomatedCrossrefEnabled(null, 'admin-1')).rejects.toThrow(/must be a boolean/i)
    })

    it('updates system_settings and writes audit + workflow logs inside a transaction', async () => {
      mockClientQuery
        .mockResolvedValueOnce({}) // BEGIN
        .mockResolvedValueOnce({ rows: [{ setting_value: true }] }) // SELECT ... FOR UPDATE
        .mockResolvedValueOnce({}) // INSERT/UPSERT system_settings
        .mockResolvedValueOnce({}) // audit_logs
        .mockResolvedValueOnce({}) // workflow_logs
        .mockResolvedValueOnce({}) // COMMIT

      mockPoolQuery
        .mockResolvedValueOnce({ rows: [{ setting_value: false, updated_at: '2026-11-30T10:00:00Z', updated_by: 'admin-1', updated_by_name: 'Admin' }] })
        .mockResolvedValueOnce({ rows: [{ status: 'queued', count: 2 }] })
        .mockResolvedValueOnce({ rows: [{ count: 1 }] })

      const res = await setAutomatedCrossrefEnabled(false, 'admin-1', { ip: '127.0.0.1' })

      expect(res.automated_crossref_enabled).toBe(false)
      expect(res.job_counts.queued).toBe(2)
      expect(res.job_counts.active_total).toBe(2)
      expect(res.job_counts.pending_without_doi).toBe(1)
      expect(mockClientQuery).toHaveBeenCalledWith('COMMIT')
      expect(mockClientRelease).toHaveBeenCalled()
    })

    it('allocates DOIs and queues Crossref jobs for pending publications when toggled ON', async () => {
      mockClientQuery
        .mockResolvedValueOnce({}) // BEGIN
        .mockResolvedValueOnce({ rows: [{ setting_value: false }] }) // SELECT ... FOR UPDATE
        .mockResolvedValueOnce({}) // UPSERT system_settings
        .mockResolvedValueOnce({
          rows: [
            { publication_id: 'pub-10', manuscript_id: 'ms-10' },
          ],
        }) // SELECT pending publications without DOI
        .mockResolvedValueOnce({ rowCount: 1 }) // UPDATE publications
        .mockResolvedValueOnce({}) // INSERT INTO crossref_deposit_jobs
        .mockResolvedValueOnce({}) // audit_logs
        .mockResolvedValueOnce({}) // workflow_logs
        .mockResolvedValueOnce({}) // COMMIT

      mockAllocateDoiForPublication.mockResolvedValueOnce({
        doi: '10.68968/IJIDCR_00010',
        doiSuffix: 'IJIDCR_00010',
        doiStatus: 'reserved',
        doiEnvironment: 'test',
        articleUrl: 'https://ijidcr-asgard.in/articles/ms-10',
      })

      mockPoolQuery
        .mockResolvedValueOnce({ rows: [{ setting_value: true, updated_at: '2026-11-30T10:05:00Z', updated_by: 'admin-1', updated_by_name: 'Admin' }] })
        .mockResolvedValueOnce({ rows: [{ status: 'queued', count: 1 }] })
        .mockResolvedValueOnce({ rows: [{ count: 0 }] })

      const res = await setAutomatedCrossrefEnabled(true, 'admin-1', { ip: '127.0.0.1' })

      expect(res.automated_crossref_enabled).toBe(true)
      expect(res.queued_on_enable).toBe(1)
      expect(res.job_counts.queued).toBe(1)
      expect(res.job_counts.pending_without_doi).toBe(0)
      expect(mockAllocateDoiForPublication).toHaveBeenCalledWith(expect.any(Object), 'ms-10')
      const insertedJob = mockClientQuery.mock.calls.some(([sql]) =>
        String(sql).includes('INSERT INTO crossref_deposit_jobs')
      )
      expect(insertedJob).toBe(true)
    })
  })

  describe('Crossref Worker & Retry Gating', () => {
    it('runCrossrefWorkerOnce skips all deposit & verification work when disabled', async () => {
      mockPoolQuery
        .mockResolvedValueOnce({ rows: [] }) // crash-recovery UPDATE
        .mockResolvedValueOnce({ rows: [{ setting_value: false }] }) // isAutomatedCrossrefEnabled

      const res = await runCrossrefWorkerOnce()
      expect(res.skipped).toBe(true)
      expect(res.reason).toBe('automated_crossref_disabled')
      expect(mockSubmitCrossrefDeposit).not.toHaveBeenCalled()
      expect(mockFetchCrossrefSubmissionLog).not.toHaveBeenCalled()
    })

    it('processQueuedCrossrefJobs and processPendingCrossrefVerifications return skipped when disabled', async () => {
      mockPoolQuery.mockResolvedValue({ rows: [{ setting_value: false }] })

      const qRes = await processQueuedCrossrefJobs(5)
      const vRes = await processPendingCrossrefVerifications(5)

      expect(qRes.skipped).toBe(true)
      expect(vRes.skipped).toBe(true)
      expect(mockPoolConnect).not.toHaveBeenCalled()
    })

    it('restores claimed job back to queued without submitting if admin toggles OFF mid-tick', async () => {
      mockPoolQuery
        .mockResolvedValueOnce({ rows: [{ setting_value: true }] }) // initial check ON
        .mockResolvedValueOnce({ rows: [{ setting_value: false }] }) // mid-tick re-check OFF
        .mockResolvedValueOnce({ rows: [] }) // restore job to queued

      mockClientQuery
        .mockResolvedValueOnce({}) // BEGIN
        .mockResolvedValueOnce({ rows: [{ id: 'job-1' }] }) // SELECT queued
        .mockResolvedValueOnce({}) // UPDATE submitting
        .mockResolvedValueOnce({
          rows: [
            {
              id: 'job-1',
              manuscript_id: 'ms-1',
              publication_id: 'pub-1',
              doi: '10.68968/IJIDCR_00001',
              batch_id: 'b-1',
              deposit_filename: 'b-1.xml',
              environment: 'test',
              attempt_count: 0,
              max_attempts: 5,
            },
          ],
        })
        .mockResolvedValueOnce({}) // COMMIT

      const res = await processQueuedCrossrefJobs(5)
      expect(res.results).toEqual([{ job_id: 'job-1', status: 'paused_by_admin' }])
      expect(mockSubmitCrossrefDeposit).not.toHaveBeenCalled()
    })

    it('retryCrossrefDeposit rejects with 409 when automated Crossref is disabled', async () => {
      mockClientQuery
        .mockResolvedValueOnce({}) // BEGIN
        .mockResolvedValueOnce({ rows: [{ setting_value: false }] }) // isAutomatedCrossrefEnabled(client)
        .mockResolvedValueOnce({}) // ROLLBACK

      await expect(retryCrossrefDeposit('ms-1', 'editor-1')).rejects.toMatchObject({
        statusCode: 409,
        message: expect.stringMatching(/turned off/i),
      })
      expect(mockClientRelease).toHaveBeenCalled()
    })
  })

  describe('publishManuscript Gating', () => {
    it('publishes manuscript WITHOUT allocating DOI or queuing Crossref job when disabled', async () => {
      mockClientQuery
        .mockResolvedValueOnce({}) // BEGIN
        .mockResolvedValueOnce({
          rowCount: 1,
          rows: [{ id: 'ms-1', title: 'Test Paper', submission_number: 'IJIDCR-26-00010', current_status: 'accepted' }],
        }) // SELECT manuscript FOR UPDATE
        .mockResolvedValueOnce({}) // UPDATE manuscripts status
        .mockResolvedValueOnce({}) // INSERT manuscript_status_history
        .mockResolvedValueOnce({ rows: [{ setting_value: false }] }) // isAutomatedCrossrefEnabled(client) -> OFF
        .mockResolvedValueOnce({ rows: [] }) // SELECT existing publication FOR UPDATE
        .mockResolvedValueOnce({}) // audit_logs
        .mockResolvedValueOnce({}) // user_activity
        .mockResolvedValueOnce({}) // workflow_logs
        .mockResolvedValueOnce({}) // COMMIT

      mockCreatePublicationRow.mockResolvedValueOnce({
        id: 'pub-1',
        publication_year: 2026,
      })
      mockCreateCertificateRows.mockResolvedValueOnce({ certificates: [{ id: 'cert-1' }] })
      mockGenerateCertificatesForManuscript.mockResolvedValueOnce({ results: [{ status: 'active' }] })
      mockGeneratePublishedManuscriptPdf.mockResolvedValueOnce({ success: true, document_status: 'ready' })

      const result = await publishManuscript('ms-1', 'editor-1', { volume: 1, issue: 1 })

      expect(result.success).toBe(true)
      expect(result.automated_crossref_enabled).toBe(false)
      expect(result.doi).toBeNull()
      expect(result.doi_status).toBe('not_assigned')
      expect(mockAllocateDoiForPublication).not.toHaveBeenCalled()

      const insertedCrossrefJob = mockClientQuery.mock.calls.some(([sql]) =>
        String(sql).includes('INSERT INTO crossref_deposit_jobs')
      )
      expect(insertedCrossrefJob).toBe(false)
    })

    it('allocates DOI and queues Crossref job when enabled', async () => {
      mockClientQuery
        .mockResolvedValueOnce({}) // BEGIN
        .mockResolvedValueOnce({
          rowCount: 1,
          rows: [{ id: 'ms-2', title: 'Test Paper 2', submission_number: 'IJIDCR-26-00011', current_status: 'accepted' }],
        })
        .mockResolvedValueOnce({}) // UPDATE manuscripts
        .mockResolvedValueOnce({}) // INSERT status history
        .mockResolvedValueOnce({ rows: [{ setting_value: true }] }) // isAutomatedCrossrefEnabled(client) -> ON
        .mockResolvedValueOnce({}) // INSERT INTO crossref_deposit_jobs
        .mockResolvedValueOnce({}) // audit_logs
        .mockResolvedValueOnce({}) // user_activity
        .mockResolvedValueOnce({}) // workflow_logs
        .mockResolvedValueOnce({}) // COMMIT

      mockAllocateDoiForPublication.mockResolvedValueOnce({
        doi: '10.68968/IJIDCR_00011',
        doiSuffix: 'IJIDCR_00011',
        doiStatus: 'reserved',
        doiEnvironment: 'test',
        articleUrl: 'https://ijidcr-asgard.in/articles/ms-2',
      })
      mockCreatePublicationRow.mockResolvedValueOnce({
        id: 'pub-2',
        publication_year: 2026,
      })
      mockCreateCertificateRows.mockResolvedValueOnce({ certificates: [{ id: 'cert-2' }] })
      mockGenerateCertificatesForManuscript.mockResolvedValueOnce({ results: [{ status: 'active' }] })
      mockGeneratePublishedManuscriptPdf.mockResolvedValueOnce({ success: true, document_status: 'ready' })

      const result = await publishManuscript('ms-2', 'editor-1', { volume: 1, issue: 1 })

      expect(result.success).toBe(true)
      expect(result.automated_crossref_enabled).toBe(true)
      expect(result.doi).toBe('10.68968/IJIDCR_00011')
      expect(result.doi_status).toBe('reserved')
      expect(mockAllocateDoiForPublication).toHaveBeenCalledTimes(1)

      const insertedCrossrefJob = mockClientQuery.mock.calls.some(([sql]) =>
        String(sql).includes('INSERT INTO crossref_deposit_jobs')
      )
      expect(insertedCrossrefJob).toBe(true)
    })
  })
})
