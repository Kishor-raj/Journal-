import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../src/config/db.js', () => ({
  default: {
    query: vi.fn(),
  },
}))

vi.mock('../src/modules/email/email.service.js', () => ({
  sendEmail: vi.fn(),
}))

import pool from '../src/config/db.js'
import { sendEmail } from '../src/modules/email/email.service.js'
import { enqueueNotification, retryNotification } from '../src/modules/notification/notification.service.js'

const mockTemplate = {
  id: 1,
  template_key: 'submission_received',
  subject: 'Submission received',
  body_html: '<p>Hello</p>',
  body_text: 'Hello',
  is_active: true,
}

const mockUser = {
  id: 'u1',
  email: 'author@example.com',
  first_name: 'Jane',
  last_name: 'Doe',
}

/**
 * Default (non-once) mock resolution for pool.query so that every
 * call returns a usable shape regardless of exact call ordering.
 */
function happyPool() {
  return { rows: [{ id: 'n1', attempt_count: 0 }] }
}

describe('enqueueNotification idempotency & retry logic', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // Default returns for pool.query so ordering doesn't blow up:
    pool.query.mockReset()
    pool.query.mockImplementation(() => Promise.resolve({ rows: [] }))
  })

  it('marks previously-sent notifications as skipped (idempotency)', async () => {
    // First query = event_key attempt lookup
    pool.query.mockResolvedValueOnce({ rows: [] }) // attempt lookup (none yet)
    // template lookup -> finds template
    pool.query.mockResolvedValueOnce({ rows: [mockTemplate] })
    // user lookup
    pool.query.mockResolvedValueOnce({ rows: [mockUser] })
    // workflow_log email_send_attempted insert
    pool.query.mockResolvedValueOnce(happyPool())
    // upsertEmailNotification SELECT existing -> status sent => skip
    pool.query.mockResolvedValueOnce({ rows: [{ id: 'notif1', status: 'sent' }] })

    const result = await enqueueNotification('submission_received', 'u1', {
      manuscript_id: 'm1',
      recipient_email: 'author@example.com',
    })

    expect(sendEmail).not.toHaveBeenCalled()
    expect(result.skipped).toBe(true)
  })

  it('sets status to failed for a permanent provider error', async () => {
    pool.query.mockResolvedValueOnce({ rows: [] }) // attempt lookup
    pool.query.mockResolvedValueOnce({ rows: [mockTemplate] }) // template
    pool.query.mockResolvedValueOnce({ rows: [mockUser] }) // user
    // workflow_log email_send_attempted
    pool.query.mockResolvedValueOnce(happyPool())
    // upsertEmailNotification SELECT existing -> none (rows empty)
    pool.query.mockResolvedValueOnce({ rows: [] })
    // upsert insert -> returns id
    pool.query.mockResolvedValueOnce(happyPool())

    sendEmail.mockResolvedValueOnce({
      success: false,
      isPermanent: true,
      error: 'Email address not found',
    })

    const result = await enqueueNotification('submission_received', 'u1', {
      manuscript_id: 'm1',
      recipient_email: 'author@example.com',
    })

    expect(result.success).toBe(false)
    expect(result.status).toBe('failed')
    expect(result.is_permanent).toBe(true)
  })

  it('sets status to retrying for a transient provider error', async () => {
    pool.query.mockResolvedValueOnce({ rows: [] }) // attempt lookup
    pool.query.mockResolvedValueOnce({ rows: [mockTemplate] }) // template
    pool.query.mockResolvedValueOnce({ rows: [mockUser] }) // user
    pool.query.mockResolvedValueOnce(happyPool()) // email_send_attempted log
    pool.query.mockResolvedValueOnce({ rows: [] }) // upsert select -> none
    pool.query.mockResolvedValueOnce(happyPool()) // upsert insert

    sendEmail.mockResolvedValueOnce({
      success: false,
      isPermanent: false,
      error: 'Service temporarily unavailable',
    })

    const result = await enqueueNotification('submission_received', 'u1', {
      manuscript_id: 'm1',
      recipient_email: 'author@example.com',
    })

    expect(result.success).toBe(false)
    expect(result.status).toBe('retrying')
    expect(result.is_permanent).toBe(false)
  })

  it('classifies a transient-looking error as failed when permanent', async () => {
    pool.query.mockResolvedValueOnce({ rows: [] }) // attempt lookup
    pool.query.mockResolvedValueOnce({ rows: [mockTemplate] }) // template
    pool.query.mockResolvedValueOnce({ rows: [mockUser] }) // user
    pool.query.mockResolvedValueOnce(happyPool()) // email_send_attempted log
    pool.query.mockResolvedValueOnce({ rows: [] }) // upsert select -> none
    pool.query.mockResolvedValueOnce(happyPool()) // upsert insert

    sendEmail.mockResolvedValueOnce({
      success: false,
      isPermanent: undefined,
      error: 'domain not verified',
    })

    const result = await enqueueNotification('submission_received', 'u1', {
      manuscript_id: 'm1',
      recipient_email: 'author@example.com',
    })

    expect(result.status).toBe('failed')
    expect(result.is_permanent).toBe(true)
  })

  it('is a no-op for missing templates', async () => {
    pool.query.mockResolvedValueOnce({ rows: [] }) // attempt lookup
    pool.query.mockResolvedValueOnce({ rows: [] }) // template lookup -> none
    const result = await enqueueNotification('submission_received', 'u1', {
      manuscript_id: 'm1',
      recipient_email: 'author@example.com',
    })
    expect(result.success).toBe(false)
    expect(result.skipped).toBe(true)
    expect(result.reason).toBe('template_not_found')
  })

  it('enqueues reviewer_invitation notification with correct variables and template key', async () => {
    const reviewerTemplate = {
      id: 2,
      template_key: 'reviewer_invitation',
      subject: 'Review Invitation: {{manuscript_title}}',
      body_html: '<p>Dear {{reviewer_name}}, please review {{manuscript_title}} by {{review_deadline}}. Link: {{invitation_url}}</p>',
      body_text: 'Dear {{reviewer_name}}, please review {{manuscript_title}}.',
      is_active: true,
    }

    pool.query.mockResolvedValueOnce({ rows: [] }) // attempt lookup
    pool.query.mockResolvedValueOnce({ rows: [reviewerTemplate] }) // template
    pool.query.mockResolvedValueOnce({ rows: [{ id: 'rev-user-1', email: 'reviewer@example.com', display_name: 'Dr. Reviewer' }] }) // user
    pool.query.mockResolvedValueOnce(happyPool()) // workflow_log
    pool.query.mockResolvedValueOnce({ rows: [] }) // upsert select
    pool.query.mockResolvedValueOnce(happyPool()) // upsert insert

    sendEmail.mockResolvedValueOnce({
      success: true,
      providerMessageId: 'msg_reviewer_inv_123',
    })

    const result = await enqueueNotification('reviewer_invitation', 'rev-user-1', {
      manuscript_id: 'm1',
      assignment_id: 'asg-1',
      invitation_id: 'inv-1',
      recipient_email: 'reviewer@example.com',
      reviewer_name: 'Dr. Reviewer',
      editor_name: 'Dr. Chief Editor',
      manuscript_title: 'Quantum Machine Learning in Cybersecurity',
      submission_number: 'IJIDCR-2026-0001',
      journal_name: 'IJIDCR',
      review_deadline: '2026-11-15',
      invitation_url: 'https://ijidcr-asgard.in/reviewer/invitations/inv-1?token=secure123',
    })

    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({
      to: 'reviewer@example.com',
      subject: 'Review Invitation: Quantum Machine Learning in Cybersecurity',
      html: expect.stringContaining('Quantum Machine Learning in Cybersecurity'),
      idempotencyKey: 'review-invite:asg-1:inv-1',
    }))
    expect(result.success).toBe(true)
    expect(result.provider_message_id).toBe('msg_reviewer_inv_123')
  })

  it('skips in-flight sending notifications to prevent concurrent duplicate sends', async () => {
    pool.query.mockResolvedValueOnce({ rows: [{ attempt_count: 0 }] }) // attempt lookup
    pool.query.mockResolvedValueOnce({ rows: [mockTemplate] }) // template
    pool.query.mockResolvedValueOnce({ rows: [mockUser] }) // user
    pool.query.mockResolvedValueOnce(happyPool()) // workflow_log
    pool.query.mockResolvedValueOnce({
      rows: [{ id: 'notif-inflight', status: 'sending', updated_at: new Date().toISOString() }],
    })

    const result = await enqueueNotification('submission_received', 'u1', {
      manuscript_id: 'm1',
      recipient_email: 'author@example.com',
    })

    expect(sendEmail).not.toHaveBeenCalled()
    expect(result.skipped).toBe(true)
    expect(result.reason).toBe('already_sending')
  })

  it('skips when atomic insert/claim loses a race condition', async () => {
    pool.query.mockResolvedValueOnce({ rows: [] }) // attempt lookup
    pool.query.mockResolvedValueOnce({ rows: [mockTemplate] }) // template
    pool.query.mockResolvedValueOnce({ rows: [mockUser] }) // user
    pool.query.mockResolvedValueOnce(happyPool()) // workflow_log
    pool.query.mockResolvedValueOnce({ rows: [] }) // upsert select -> none
    pool.query.mockResolvedValueOnce({ rows: [] }) // upsert insert ON CONFLICT WHERE -> lost race (0 rows)

    const result = await enqueueNotification('submission_received', 'u1', {
      manuscript_id: 'm1',
      recipient_email: 'author@example.com',
    })

    expect(sendEmail).not.toHaveBeenCalled()
    expect(result.skipped).toBe(true)
    expect(result.reason).toBe('already_sending')
  })

  it('retryNotification skips notifications already in sending state and updates claimed row in place', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [{ id: 'notif-1', status: 'sending', attempt_count: 1 }],
    })

    const skippedRes = await retryNotification('notif-1')
    expect(skippedRes.skipped).toBe(true)
    expect(skippedRes.reason).toBe('already_sending')
    expect(sendEmail).not.toHaveBeenCalled()

    pool.query.mockReset()
    pool.query.mockImplementation(() => Promise.resolve({ rows: [] }))
    pool.query
      .mockResolvedValueOnce({ rows: [{ id: 'notif-null-key', status: 'retrying', attempt_count: 1, event_key: null, template_key: 'reviewer_invitation', recipient_user_id: 'u2', recipient_email: 'rev@example.com', manuscript_id: 'm1', data: { reviewer_name: 'Dr. Rev', invitation_url: 'https://example.com/inv' } }] }) // SELECT
      .mockResolvedValueOnce({ rows: [{ id: 'notif-null-key', status: 'sending', attempt_count: 1, event_key: null, template_key: 'reviewer_invitation', recipient_user_id: 'u2', recipient_email: 'rev@example.com', manuscript_id: 'm1', data: { reviewer_name: 'Dr. Rev', invitation_url: 'https://example.com/inv' } }] }) // UPDATE claim
      .mockResolvedValueOnce({ rows: [mockTemplate] }) // template
      .mockResolvedValueOnce({ rows: [{ email: 'rev@example.com', first_name: 'Rev' }] }) // user
      .mockResolvedValueOnce(happyPool()) // workflow_log attempted
      .mockResolvedValueOnce(happyPool()) // workflow_log sent
      .mockResolvedValueOnce({ rows: [{ id: 'notif-null-key' }] }) // post-send UPDATE WHERE id = $9

    sendEmail.mockResolvedValueOnce({ success: true, providerMessageId: 'msg-retry-1' })

    const retryRes = await retryNotification('notif-null-key')
    expect(retryRes.success).toBe(true)
    expect(sendEmail).toHaveBeenCalledTimes(1)
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({
      idempotencyKey: 'notif:notif-null-key',
    }))
    // Verify post-send update targeted the exact claimed row ID rather than inserting a duplicate
    const lastQueryCall = pool.query.mock.calls.at(-1)
    expect(lastQueryCall[0]).toContain('WHERE id = $9')
    expect(lastQueryCall[1]).toContain('notif-null-key')
  })
})