import pool from '../../config/db.js'
import { enqueueNotification, getNotificationTemplates } from './notification.service.js'
import { processDraftReminders } from './manuscript-notification.service.js'
import { MAX_RETRY_ATTEMPTS, RETRY_BACKOFF } from './notification.events.js'
import { processPendingWebhooks } from '../ai-email/ai-email.controller.js'
import { startAiEmailWorker } from '../ai-email/ai-email-worker.js'
import { startCrossrefWorker } from '../publications/crossref.worker.js'
import { startCertificateWorker } from '../publications/certificate.worker.js'

const DEFAULT_POLL_INTERVAL_MS = 30 * 1000

export async function recoverStuckSendingEmails() {
  const result = await pool.query(
    `UPDATE email_notifications
     SET status = CASE WHEN attempt_count + 1 >= $1 THEN 'failed' ELSE 'retrying' END,
         attempt_count = attempt_count + 1,
         failed_at = now(),
         last_error = COALESCE(last_error, 'Recovered from stale sending state'),
         updated_at = now()
     WHERE status = 'sending'
       AND updated_at < now() - interval '10 minutes'
     RETURNING id`,
    [MAX_RETRY_ATTEMPTS]
  )
  if (result.rows.length > 0) {
    console.warn(`[EMAIL_WORKER] Recovered ${result.rows.length} stale sending notification(s)`)
  }
  return result.rows.length
}

export async function cancelDuplicatePendingNotifications() {
  const result = await pool.query(
    `UPDATE email_notifications en
     SET status = 'cancelled',
         last_error = COALESCE(en.last_error, 'duplicate of already sent or queued notification'),
         updated_at = now()
     WHERE en.status IN ('queued', 'retrying')
       AND (
         (
           en.event_key IS NOT NULL
           AND EXISTS (
             SELECT 1 FROM email_notifications en2
             WHERE en2.id <> en.id
               AND en2.event_key = en.event_key
               AND en2.status = 'sent'
           )
         )
         OR (
           en.event_key IS NULL
           AND EXISTS (
             SELECT 1 FROM email_notifications en2
             WHERE en2.id <> en.id
               AND en2.template_key = en.template_key
               AND LOWER(en2.recipient_email) = LOWER(en.recipient_email)
               AND en2.manuscript_id IS NOT DISTINCT FROM en.manuscript_id
               AND en2.status = 'sent'
               AND en2.sent_at >= en.created_at
           )
         )
         OR (
           en.event_key IS NULL
           AND EXISTS (
             SELECT 1 FROM email_notifications en2
             WHERE en2.id <> en.id
               AND en2.template_key = en.template_key
               AND LOWER(en2.recipient_email) = LOWER(en.recipient_email)
               AND en2.manuscript_id IS NOT DISTINCT FROM en.manuscript_id
               AND en2.event_key IS NULL
               AND en2.status IN ('queued', 'retrying', 'sending')
               AND (
                 en2.created_at < en.created_at
                 OR (en2.created_at = en.created_at AND en2.id::text < en.id::text)
               )
           )
         )
       )
     RETURNING en.id`
  )
  if (result.rows.length > 0) {
    console.warn(`[EMAIL_WORKER] Cancelled ${result.rows.length} duplicate pending notification(s)`)
  }
  return result.rows.length
}

export async function processFailedEmails(limit = 25) {
  await recoverStuckSendingEmails()
  await cancelDuplicatePendingNotifications()

  const result = await pool.query(
    `SELECT *
     FROM email_notifications
     WHERE status = 'retrying'
       AND attempt_count < $1
       AND (
         event_key IS NULL
         OR NOT EXISTS (
           SELECT 1 FROM email_notifications en2
           WHERE en2.id <> email_notifications.id
             AND en2.event_key = email_notifications.event_key
             AND en2.status IN ('sent', 'sending')
         )
       )
     ORDER BY failed_at ASC NULLS LAST, created_at ASC
     LIMIT $2`,
    [MAX_RETRY_ATTEMPTS, limit]
  )

  const processed = []
  for (const notification of result.rows) {
    try {
      const backoffMs = RETRY_BACKOFF[notification.attempt_count] || RETRY_BACKOFF[RETRY_BACKOFF.length - 1]
      const lastAttemptTime = notification.failed_at || notification.updated_at || notification.queued_at
      if (lastAttemptTime && Date.now() - new Date(lastAttemptTime).getTime() < backoffMs) {
        continue
      }

      const claimRes = await pool.query(
        `UPDATE email_notifications
         SET status = 'sending', updated_at = now()
         WHERE id = $1
           AND status = 'retrying'
           AND attempt_count < $2
           AND (
             event_key IS NULL
             OR NOT EXISTS (
               SELECT 1 FROM email_notifications en2
               WHERE en2.id <> email_notifications.id
                 AND en2.event_key = email_notifications.event_key
                 AND en2.status IN ('sent', 'sending')
             )
           )
         RETURNING *`,
        [notification.id, MAX_RETRY_ATTEMPTS]
      )
      if (claimRes.rows.length === 0) {
        continue
      }
      const claimed = claimRes.rows[0]

      const delivery = await enqueueNotification(claimed.template_key, claimed.recipient_user_id, {
        ...(claimed.data || {}),
        recipient_email: claimed.recipient_email,
        manuscript_id: claimed.manuscript_id,
        _claimedNotificationId: claimed.id,
        _eventKey: claimed.event_key || undefined,
      })

      processed.push({ id: claimed.id, ...delivery })
    } catch (err) {
      console.error(`[EMAIL_WORKER] Retry failed for ${notification.id}:`, err.message)
      processed.push({ id: notification.id, success: false, error: err.message })
    }
  }

  return { total: result.rows.length, processed }
}

export async function cancelOrphanedNotifications() {
  // Cancel notifications whose manuscript was deleted — stops infinite FK-violation retry spam
  const result = await pool.query(
    `UPDATE email_notifications
     SET status = 'cancelled', last_error = 'manuscript deleted'
     WHERE status IN ('queued', 'failed', 'retrying')
       AND manuscript_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM manuscripts WHERE id = email_notifications.manuscript_id)
     RETURNING id`
  )
  if (result.rows.length > 0) {
    console.warn(`[EMAIL_WORKER] Cancelled ${result.rows.length} orphaned notification(s) for deleted manuscripts`)
  }
  return result.rows.length
}

export async function processQueuedEmails(limit = 25) {
  await cancelOrphanedNotifications()
  await recoverStuckSendingEmails()
  await cancelDuplicatePendingNotifications()

  const result = await pool.query(
    `WITH claimed AS (
       SELECT id
       FROM email_notifications
       WHERE status = 'queued'
         AND attempt_count < $1
         AND (
           event_key IS NULL
           OR NOT EXISTS (
             SELECT 1 FROM email_notifications en2
             WHERE en2.id <> email_notifications.id
               AND en2.event_key = email_notifications.event_key
               AND en2.status IN ('sent', 'sending')
           )
         )
       ORDER BY created_at ASC
       LIMIT $2
       FOR UPDATE SKIP LOCKED
     )
     UPDATE email_notifications en
     SET status = 'sending', updated_at = now()
     FROM claimed
     WHERE en.id = claimed.id
     RETURNING en.*`,
    [MAX_RETRY_ATTEMPTS, limit]
  )

  const processed = []
  for (const claimed of result.rows) {
    try {
      const delivery = await enqueueNotification(claimed.template_key, claimed.recipient_user_id, {
        ...(claimed.data || {}),
        recipient_email: claimed.recipient_email,
        manuscript_id: claimed.manuscript_id,
        _claimedNotificationId: claimed.id,
        _eventKey: claimed.event_key || undefined,
      })
      processed.push({ id: claimed.id, ...delivery })
    } catch (err) {
      console.error(`[EMAIL_WORKER] Queue processing failed for ${claimed.id}:`, err.message)
      processed.push({ id: claimed.id, success: false, error: err.message })
    }
  }

  return { total: result.rows.length, processed }
}

export async function runEmailWorkerOnce() {
  const queued = await processQueuedEmails(25)
  const failed = await processFailedEmails(25)
  return { queued, failed }
}

export function startEmailWorker({ pollIntervalMs = DEFAULT_POLL_INTERVAL_MS, enabled = true } = {}) {
  if (!enabled) {
    console.log('[EMAIL_WORKER] Disabled')
    return null
  }

  let running = false
  let stopFlag = false
  let timer = null

  const tick = async () => {
    if (running || stopFlag) return
    running = true
    try {
      const result = await runEmailWorkerOnce()
      if (result.queued.total + result.failed.total > 0) {
        console.log(`[EMAIL_WORKER] Processed ${result.queued.total} queued + ${result.failed.total} failed emails`)
      }
    } catch (err) {
      console.error('[EMAIL_WORKER] Tick error:', err.message)
    } finally {
      running = false
    }
  }

  timer = setInterval(tick, pollIntervalMs)
  tick()

  return {
    stop() {
      stopFlag = true
      if (timer) clearInterval(timer)
      console.log('[EMAIL_WORKER] Stopped')
    },
  }
}

export async function validateEmailTemplates() {
  const templates = await getNotificationTemplates()
  const issues = []

  for (const t of templates) {
    if (!t.subject) issues.push({ template_key: t.template_key, issue: 'Missing subject' })
    if (!t.body_html) issues.push({ template_key: t.template_key, issue: 'Missing HTML body' })
    if (!t.body_text) issues.push({ template_key: t.template_key, issue: 'Missing plain-text body' })
  }

  return { total_templates: templates.length, issues }
}

export function startDraftReminderScheduler({ intervalMs = 6 * 60 * 60 * 1000, reminderAfterDays = 7, cooldownDays = 7, enabled = true } = {}) {
  if (!enabled) {
    console.log('[DRAFT_REMINDER] Disabled')
    return null
  }

  let timer = null
  let running = false

  const run = async () => {
    if (running) return
    running = true
    try {
      const result = await processDraftReminders({ reminderAfterDays, cooldownDays })
      if (result.total > 0) {
        console.log(`[DRAFT_REMINDER] Sent ${result.total} draft reminders`)
      }
    } catch (err) {
      console.error('[DRAFT_REMINDER] Run error:', err.message)
    } finally {
      running = false
    }
  }

  timer = setInterval(run, intervalMs)
  run()

  return {
    stop() {
      if (timer) clearInterval(timer)
      console.log('[DRAFT_REMINDER] Stopped')
    },
  }
}

export function startBackgroundJobs(options = {}) {
  const emailWorker = startEmailWorker(options.emailWorker)
  const draftScheduler = startDraftReminderScheduler(options.draftReminder)
  const webhookWorker = startWebhookEventWorker({ ...options.webhookEvent, enabled: false })
  const aiEmailWorker = startAiEmailWorker(options.aiEmail)
  const crossrefWorker = startCrossrefWorker(options.crossrefWorker)
  const certificateWorker = startCertificateWorker(options.certificateWorker)

  return {
    stop() {
      if (emailWorker) emailWorker.stop()
      if (draftScheduler) draftScheduler.stop()
      if (webhookWorker) webhookWorker.stop()
      if (aiEmailWorker) aiEmailWorker.stop()
      if (crossrefWorker) crossrefWorker.stop()
      if (certificateWorker) certificateWorker.stop()
      console.log('[BACKGROUND_JOBS] All background jobs stopped')
    },
  }
}

export function startWebhookEventWorker({ pollIntervalMs = 15_000, enabled = true } = {}) {
  if (!enabled) {
    console.log('[WEBHOOK_EVENT_WORKER] Disabled')
    return null
  }

  let running = false
  let stopFlag = false
  let timer = null

  const tick = async () => {
    if (running || stopFlag) return
    running = true
    try {
      const result = await processPendingWebhooks(10)
      if (result.total > 0) {
        console.log(`[WEBHOOK_EVENT_WORKER] Processed ${result.total} pending webhook events`)
      }
    } catch (err) {
      console.error('[WEBHOOK_EVENT_WORKER] Tick error:', err.message)
    } finally {
      running = false
    }
  }

  timer = setInterval(tick, pollIntervalMs)
  tick()

  return {
    stop() {
      stopFlag = true
      if (timer) clearInterval(timer)
      console.log('[WEBHOOK_EVENT_WORKER] Stopped')
    },
  }
}