import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../src/config/db.js', () => ({
  default: {
    query: vi.fn(),
    connect: vi.fn(),
  },
}))

vi.mock('../src/modules/notification/notification.service.js', () => ({
  enqueueNotification: vi.fn(),
  getNotificationTemplates: vi.fn().mockResolvedValue([]),
}))

vi.mock('../src/shared/utils/conflictCheck.js', () => ({
  isConflicted: vi.fn().mockResolvedValue(false),
}))

import pool from '../src/config/db.js'
import { enqueueNotification } from '../src/modules/notification/notification.service.js'
import { inviteReviewer, resendInvitation } from '../src/modules/editorial/editorial.service.js'
import { processFailedEmails, processQueuedEmails, cancelDuplicatePendingNotifications } from '../src/modules/notification/email.worker.js'
import {
  sendMinorRevisionRequested,
  sendMajorRevisionRequested,
  sendEditorialAccepted,
  sendEditorialRejected,
} from '../src/modules/notification/manuscript-notification.service.js'

describe('Email deduplication across reviewer invitations, worker, and decisions', () => {
  let mockClient

  beforeEach(() => {
    vi.clearAllMocks()
    pool.query.mockReset()
    pool.query.mockImplementation(() => Promise.resolve({ rows: [], rowCount: 0 }))
    mockClient = {
      query: vi.fn(),
      release: vi.fn(),
    }
    pool.connect.mockResolvedValue(mockClient)
  })

  it('inviteReviewer passes assignment_id and invitation_id to enqueueNotification for idempotency', async () => {
    mockClient.query
      .mockResolvedValueOnce({}) // BEGIN
      .mockResolvedValueOnce({ rows: [{ id: 'm-1', current_status: 'editor_assignment', revision_round: 1 }] }) // SELECT manuscript FOR UPDATE
      .mockResolvedValueOnce({ rows: [{ editor_id: 'ed-1' }], rowCount: 1 }) // SELECT editorial_assignments
      .mockResolvedValueOnce({ rows: [{ id: 'rev-1' }] }) // SELECT active reviewer
      .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // SELECT existing pending invitation
      .mockResolvedValueOnce({ rows: [{ id: 'asg-1' }] }) // INSERT reviewer_assignments
      .mockResolvedValueOnce({ rows: [{ id: 'inv-1' }] }) // INSERT reviewer_invitations
      .mockResolvedValueOnce({}) // UPDATE manuscripts status
      .mockResolvedValueOnce({ rowCount: 1 }) // SELECT active reviewers
      .mockResolvedValueOnce({}) // logWorkflow
      .mockResolvedValueOnce({}) // logAudit
      .mockResolvedValueOnce({}) // user_activity
      .mockResolvedValueOnce({}) // COMMIT

    pool.query
      .mockResolvedValueOnce({ rows: [{ email: 'rev@example.com', display_name: 'Dr. Rev' }] }) // reviewer
      .mockResolvedValueOnce({ rows: [{ name: 'IJIDCR' }] }) // journal
      .mockResolvedValueOnce({ rows: [{ display_name: 'Dr. Ed' }] }) // editor
      .mockResolvedValueOnce({ rows: [{ title: 'Paper Title', submission_number: 'IJIDCR-26-0001' }] }) // manuscript

    enqueueNotification.mockResolvedValueOnce({ success: true, provider_message_id: 'msg-1' })

    const res = await inviteReviewer('m-1', 'ed-1', 'rev-1', '2026-12-30')

    expect(res.success).toBe(true)
    expect(enqueueNotification).toHaveBeenCalledWith(
      'reviewer_invitation',
      'rev-1',
      expect.objectContaining({
        manuscript_id: 'm-1',
        assignment_id: 'asg-1',
        invitation_id: 'inv-1',
      })
    )
  })

  it('resendInvitation blocks duplicate resend within 60 seconds and passes resend_count when allowed', async () => {
    // 1. Rapid resend within 60s -> 429
    mockClient.query
      .mockResolvedValueOnce({}) // BEGIN
      .mockResolvedValueOnce({ rows: [{ id: 'asg-1', manuscript_id: 'm-1', reviewer_id: 'rev-1', assignment_status: 'invited', due_at: new Date() }] })
      .mockResolvedValueOnce({ rowCount: 1 }) // editorAuth
      .mockResolvedValueOnce({
        rows: [{
          id: 'inv-1',
          response: null,
          resend_count: 1,
          last_resent_at: new Date(Date.now() - 10_000).toISOString(),
        }],
      })
      .mockResolvedValueOnce({}) // ROLLBACK

    await expect(resendInvitation('m-1', 'ed-1', 'asg-1')).rejects.toMatchObject({ statusCode: 429 })
    expect(enqueueNotification).not.toHaveBeenCalled()

    // 2. Resend after cooldown -> passes resend_count = 2
    mockClient.query.mockReset()
    mockClient.query
      .mockResolvedValueOnce({}) // BEGIN
      .mockResolvedValueOnce({ rows: [{ id: 'asg-1', manuscript_id: 'm-1', reviewer_id: 'rev-1', assignment_status: 'invited', due_at: new Date() }] })
      .mockResolvedValueOnce({ rowCount: 1 }) // editorAuth
      .mockResolvedValueOnce({
        rows: [{
          id: 'inv-1',
          response: null,
          resend_count: 1,
          last_resent_at: new Date(Date.now() - 120_000).toISOString(),
        }],
      })
      .mockResolvedValueOnce({ rows: [{ resend_count: 2 }] }) // UPDATE reviewer_invitations RETURNING resend_count
      .mockResolvedValueOnce({ rows: [{ email: 'rev@example.com' }] }) // reviewer email
      .mockResolvedValueOnce({}) // logWorkflow
      .mockResolvedValueOnce({}) // logAudit
      .mockResolvedValueOnce({}) // COMMIT

    pool.query.mockReset()
    pool.query
      .mockResolvedValueOnce({ rows: [{ email: 'rev@example.com', display_name: 'Dr. Rev' }] })
      .mockResolvedValueOnce({ rows: [{ name: 'IJIDCR' }] })
      .mockResolvedValueOnce({ rows: [{ display_name: 'Dr. Ed' }] })
      .mockResolvedValueOnce({ rows: [{ title: 'Paper Title', submission_number: 'IJIDCR-26-0001' }] })

    enqueueNotification.mockResolvedValueOnce({ success: true, provider_message_id: 'msg-2' })

    const res = await resendInvitation('m-1', 'ed-1', 'asg-1')
    expect(res.success).toBe(true)
    expect(enqueueNotification).toHaveBeenCalledWith(
      'reviewer_invitation',
      'rev-1',
      expect.objectContaining({
        assignment_id: 'asg-1',
        invitation_id: 'inv-1',
        resend_count: 2,
      })
    )
  })

  it('email worker claims queued and retrying notifications atomically with _claimedNotificationId', async () => {
    const claimedQueued = {
      id: 'q-1',
      template_key: 'reviewer_invitation',
      recipient_user_id: 'rev-1',
      recipient_email: 'rev@example.com',
      manuscript_id: 'm-1',
      event_key: null,
      data: { invitation_url: 'https://example.com/inv' },
    }

    pool.query
      .mockResolvedValueOnce({ rows: [] }) // cancelOrphanedNotifications
      .mockResolvedValueOnce({ rows: [] }) // recoverStuckSendingEmails
      .mockResolvedValueOnce({ rows: [] }) // cancelDuplicatePendingNotifications
      .mockResolvedValueOnce({ rows: [claimedQueued] }) // atomic WITH claimed ... UPDATE ... RETURNING

    enqueueNotification.mockResolvedValueOnce({ success: true })

    const queuedRes = await processQueuedEmails(10)
    expect(queuedRes.total).toBe(1)
    expect(enqueueNotification).toHaveBeenCalledWith(
      'reviewer_invitation',
      'rev-1',
      expect.objectContaining({
        _claimedNotificationId: 'q-1',
        invitation_url: 'https://example.com/inv',
      })
    )

    vi.clearAllMocks()
    pool.query.mockReset()

    const retryingRow = {
      id: 'r-1',
      template_key: 'reviewer_invitation',
      recipient_user_id: 'rev-1',
      recipient_email: 'rev@example.com',
      manuscript_id: 'm-1',
      event_key: 'review-invite:asg-1:inv-1',
      attempt_count: 1,
      failed_at: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
      data: { assignment_id: 'asg-1', invitation_id: 'inv-1' },
    }

    pool.query
      .mockResolvedValueOnce({ rows: [] }) // recoverStuckSendingEmails
      .mockResolvedValueOnce({ rows: [] }) // cancelDuplicatePendingNotifications
      .mockResolvedValueOnce({ rows: [retryingRow] }) // SELECT retrying rows
      .mockResolvedValueOnce({ rows: [] }) // atomic claim lost to another worker

    const retrySkipped = await processFailedEmails(10)
    expect(retrySkipped.processed).toHaveLength(0)
    expect(enqueueNotification).not.toHaveBeenCalled()
  })

  it('decision notifications forward decisionId so distinct rounds are not suppressed', async () => {
    const baseMs = {
      id: 'm-1',
      title: 'Paper',
      submission_number: 'M-1',
      journal_id: 'j-1',
      submitted_by: 'u-1',
      journal_name: 'IJIDCR',
    }
    const baseUser = { id: 'u-1', email: 'a@example.com', first_name: 'Jane', last_name: 'Doe' }

    for (const [fn, decisionType, decisionId] of [
      [sendEditorialAccepted, 'accept', 'dec-accept'],
      [sendEditorialRejected, 'reject', 'dec-reject'],
      [sendMinorRevisionRequested, 'minor_revision', 'dec-minor'],
      [sendMajorRevisionRequested, 'major_revision', 'dec-major'],
    ]) {
      vi.clearAllMocks()
      pool.query.mockReset()
      pool.query
        .mockResolvedValueOnce({ rows: [baseMs] })
        .mockResolvedValueOnce({ rows: [baseUser] })
        .mockResolvedValueOnce({
          rows: [{ id: decisionId, decision: decisionType, comments_to_author: 'Notes', decision_date: new Date() }],
        })
      if (decisionType.includes('revision')) {
        pool.query.mockResolvedValueOnce({ rows: [{ instructions: 'Fix figs', due_at: new Date() }] })
      }
      enqueueNotification.mockResolvedValueOnce({ success: true })

      await fn('m-1', decisionId)
      expect(enqueueNotification).toHaveBeenCalledWith(
        expect.any(String),
        'u-1',
        expect.objectContaining({ decisionId })
      )
    }
  })

  it('cancelDuplicatePendingNotifications cancels both event_key duplicates and legacy NULL event_key duplicates', async () => {
    pool.query.mockResolvedValueOnce({ rows: [{ id: 'dup-1' }, { id: 'dup-2' }] })

    const cancelled = await cancelDuplicatePendingNotifications()

    expect(cancelled).toBe(2)
    const [sql] = pool.query.mock.calls[0]
    expect(sql).toContain("SET status = 'cancelled'")
    expect(sql).toContain('en.event_key IS NOT NULL')
    expect(sql).toContain('en.event_key IS NULL')
    expect(sql).toContain('en2.sent_at >= en.created_at')
  })
})
