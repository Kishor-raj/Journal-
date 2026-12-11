import crypto from 'crypto'
import pool from '../../config/db.js'
import { env } from '../../config/env.js'
import { isCertificateGenerationEnabled } from './certificate-config.service.js'
import { processSingleCertificateRecord } from './publication.service.js'

const WORKER_BATCH_SIZE = 10
const STALE_CLAIM_MINUTES = 10

let activeQueueRun = null

/**
 * Recovers certificates stuck in intermediate processing/sending states (e.g. after
 * an unexpected server crash or restart) by checking email_notifications and resetting
 * eligible records safely without allocating new certificate numbers.
 */
export async function recoverStuckCertificateJobs(clientOrPool = pool) {
  // First reconcile any certificate stuck in 'sending' whose email actually finished sending
  await clientOrPool.query(
    `UPDATE publication_certificates pc
     SET email_status = 'sent',
         email_sent_at = COALESCE(pc.email_sent_at, en.sent_at, now()),
         email_error = NULL,
         last_error = NULL,
         workflow_status = CASE WHEN pc.pdf_status = 'generated' THEN 'completed' ELSE pc.workflow_status END,
         processing_started_at = NULL,
         processing_owner = NULL,
         updated_at = now()
     FROM email_notifications en
     WHERE en.event_key = ('manuscript:' || pc.manuscript_id::text || ':certificate:' || pc.author_id::text)
       AND en.status = 'sent'
       AND pc.email_status <> 'sent'
       AND pc.status <> 'revoked'`
  )

  const staleRes = await clientOrPool.query(
    `UPDATE publication_certificates
     SET pdf_status = CASE
           WHEN pdf_status = 'processing' AND pdf_file_url IS NOT NULL AND generated_at IS NOT NULL THEN 'generated'
           WHEN pdf_status = 'processing' THEN 'failed'
           ELSE pdf_status
         END,
         pdf_error = CASE
           WHEN pdf_status = 'processing' AND (pdf_file_url IS NULL OR generated_at IS NULL)
             THEN COALESCE(pdf_error, 'Recovered from interrupted PDF generation')
           ELSE pdf_error
         END,
         email_status = CASE
           WHEN email_status = 'sending' THEN 'pending'
           ELSE email_status
         END,
         workflow_status = CASE
           WHEN pdf_status = 'processing' AND (pdf_file_url IS NULL OR generated_at IS NULL) THEN 'failed'
           WHEN pdf_status = 'generated' AND email_status = 'sent' THEN 'completed'
           WHEN pdf_status = 'failed' OR email_status = 'failed' THEN 'failed'
           ELSE 'pending'
         END,
         processing_started_at = NULL,
         processing_owner = NULL,
         next_attempt_at = now(),
         updated_at = now()
     WHERE status <> 'revoked'
       AND (workflow_status = 'processing' OR pdf_status = 'processing' OR email_status = 'sending')
       AND (processing_started_at IS NULL OR processing_started_at < now() - ($1 * interval '1 minute'))
     RETURNING id`,
    [STALE_CLAIM_MINUTES]
  )

  if (staleRes.rowCount > 0) {
    console.warn(`[CERT_WORKER] Recovered ${staleRes.rowCount} interrupted certificate job(s)`)
  }
  return staleRes.rowCount || 0
}

/**
 * Releases an unstarted claimed certificate row back to pending/failed if the global
 * toggle was turned OFF before processing started for this row.
 */
async function releaseUnstartedClaim(certificateId) {
  await pool.query(
    `UPDATE publication_certificates
     SET workflow_status = CASE
           WHEN pdf_status = 'generated' AND email_status = 'sent' THEN 'completed'
           WHEN pdf_status = 'failed' OR email_status = 'failed' THEN 'failed'
           ELSE 'pending'
         END,
         processing_started_at = NULL,
         processing_owner = NULL,
         next_attempt_at = now(),
         updated_at = now()
     WHERE id = $1
       AND workflow_status = 'processing'`,
    [certificateId]
  )
}

/**
 * Atomically claims up to `limit` eligible pending/retryable certificates using
 * PostgreSQL row-level locking (`FOR UPDATE SKIP LOCKED`), then processes each one.
 */
export async function processPendingCertificates({
  limit = WORKER_BATCH_SIZE,
  workerId = `cert-worker-${process.pid}-${crypto.randomUUID().slice(0, 8)}`,
  maxAttempts = 10,
} = {}) {
  if (!(await isCertificateGenerationEnabled())) {
    return { skipped: true, reason: 'certificate_generation_disabled', total: 0, results: [] }
  }

  await recoverStuckCertificateJobs(pool)

  const client = await pool.connect()
  let claimedRows = []

  try {
    await client.query('BEGIN')

    const claimRes = await client.query(
      `UPDATE publication_certificates pc
       SET workflow_status = 'processing',
           processing_started_at = now(),
           processing_owner = $2,
           next_attempt_at = now() + INTERVAL '5 minutes',
           updated_at = now()
       WHERE pc.id IN (
         SELECT pc2.id
         FROM publication_certificates pc2
         JOIN manuscripts m ON m.id = pc2.manuscript_id
         WHERE m.current_status = 'published'
           AND pc2.status <> 'revoked'
           AND pc2.workflow_status IN ('pending', 'failed')
           AND (
             (pc2.pdf_status IN ('pending', 'failed') AND pc2.pdf_attempt_count < $3)
             OR (pc2.pdf_status = 'generated' AND pc2.email_status IN ('pending', 'failed') AND pc2.email_attempt_count < $3)
           )
           AND (pc2.next_attempt_at IS NULL OR pc2.next_attempt_at <= now())
         ORDER BY pc2.created_at ASC, pc2.id ASC
         LIMIT $1
         FOR UPDATE OF pc2 SKIP LOCKED
       )
       RETURNING pc.id, pc.manuscript_id, pc.author_id, pc.certificate_number`,
      [limit, workerId, maxAttempts]
    )

    claimedRows = claimRes.rows || []
    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }

  if (claimedRows.length === 0) {
    return { skipped: false, total: 0, results: [] }
  }

  const results = []
  let stoppedEarly = false

  for (let i = 0; i < claimedRows.length; i += 1) {
    const row = claimedRows[i]

    // Stop processing any remaining claimed rows immediately if admin turned OFF mid-batch
    if (!(await isCertificateGenerationEnabled())) {
      stoppedEarly = true
      for (let j = i; j < claimedRows.length; j += 1) {
        await releaseUnstartedClaim(claimedRows[j].id)
      }
      break
    }

    try {
      const res = await processSingleCertificateRecord(row.id, {
        triggerNotifications: true,
        source: 'certificate_worker',
      })
      results.push(res)
    } catch (err) {
      console.error(`[CERT_WORKER] Processing failed for certificate ${row.id}:`, err.message)
      results.push({
        certificate_id: row.id,
        status: 'failed',
        error: err.message,
      })
    }
  }

  return {
    skipped: false,
    stoppedEarly,
    total: claimedRows.length,
    processed: results.length,
    results,
  }
}

/**
 * Drains available batches until either all pending eligible records are processed,
 * the global toggle is turned OFF, or safety maxBatches is reached.
 */
export async function runCertificateWorkerOnce({ maxBatches = 20, batchSize = WORKER_BATCH_SIZE } = {}) {
  const allResults = []
  let totalClaimed = 0

  for (let batch = 0; batch < maxBatches; batch += 1) {
    const res = await processPendingCertificates({ limit: batchSize })
    if (res.skipped) {
      return { skipped: true, reason: res.reason, total: totalClaimed, results: allResults }
    }
    totalClaimed += res.total
    allResults.push(...res.results)
    if (res.stoppedEarly || res.total < batchSize) {
      break
    }
  }

  return { skipped: false, total: totalClaimed, results: allResults }
}

/**
 * Single-flight trigger used when toggling Certificate Generation ON so repeated ON
 * clicks do not launch duplicate concurrent draining loops.
 */
export function triggerCertificateQueueProcessing() {
  if (activeQueueRun) {
    return activeQueueRun
  }

  activeQueueRun = (async () => {
    try {
      return await runCertificateWorkerOnce()
    } finally {
      activeQueueRun = null
    }
  })()

  return activeQueueRun
}

/**
 * Starts the periodic polling worker for deferred/failed certificate PDFs and emails.
 */
export function startCertificateWorker({
  pollIntervalMs = env.CERTIFICATE_WORKER_INTERVAL_MS || 30_000,
  enabled = true,
} = {}) {
  if (!enabled) {
    console.log('[CERT_WORKER] Disabled')
    return null
  }

  let running = false
  let stopFlag = false
  let timer = null

  const tick = async () => {
    if (running || stopFlag) return
    running = true
    try {
      const res = await triggerCertificateQueueProcessing()
      if (res && !res.skipped && res.total > 0) {
        console.log(`[CERT_WORKER] Processed ${res.total} certificate job(s)`)
      }
    } catch (err) {
      console.error('[CERT_WORKER] Tick error:', err.message)
    } finally {
      running = false
    }
  }

  timer = setInterval(tick, pollIntervalMs)
  setTimeout(tick, 4000)

  return {
    stop() {
      stopFlag = true
      if (timer) clearInterval(timer)
      console.log('[CERT_WORKER] Stopped')
    },
  }
}
