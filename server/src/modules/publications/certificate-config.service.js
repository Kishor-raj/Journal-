import pool from '../../config/db.js'
import { env } from '../../config/env.js'
import { AppError } from '../../shared/errors/AppError.js'
import { parseBooleanSetting, ensureSystemSettingsTable } from './crossref-config.service.js'

export const CERTIFICATE_GENERATION_SETTING_KEY = 'certificate_generation_enabled'
export const DEFAULT_CERTIFICATE_GENERATION_ENABLED = true

const EMPTY_JOB_COUNTS = {
  pending: 0,
  processing: 0,
  completed: 0,
  failed: 0,
  pdf_pending: 0,
  pdf_processing: 0,
  pdf_generated: 0,
  pdf_failed: 0,
  email_pending: 0,
  email_sending: 0,
  email_sent: 0,
  email_failed: 0,
  active_total: 0,
}

/**
 * Ensures system_settings exists and seeds certificate_generation_enabled if missing.
 */
export async function ensureCertificateSettingSeeded(clientOrPool = pool) {
  await ensureSystemSettingsTable(clientOrPool)
  await clientOrPool.query(
    `INSERT INTO system_settings (setting_key, setting_value, description)
     VALUES ($1, $2::jsonb, $3)
     ON CONFLICT (setting_key) DO NOTHING`,
    [
      CERTIFICATE_GENERATION_SETTING_KEY,
      JSON.stringify(DEFAULT_CERTIFICATE_GENERATION_ENABLED),
      'Controls whether publication certificate PDF generation and certificate-available author emails are enabled.',
    ]
  )
}

/**
 * Returns whether certificate PDF generation & availability notifications are enabled globally.
 * Reads directly from PostgreSQL so toggle changes are consistent across processes and restarts.
 */
export async function isCertificateGenerationEnabled(clientOrPool = pool) {
  try {
    const result = await clientOrPool.query(
      `SELECT setting_value
       FROM system_settings
       WHERE setting_key = $1
       LIMIT 1`,
      [CERTIFICATE_GENERATION_SETTING_KEY]
    )

    if (!result || !Array.isArray(result.rows) || result.rows.length === 0) {
      return DEFAULT_CERTIFICATE_GENERATION_ENABLED
    }

    return parseBooleanSetting(result.rows[0].setting_value, DEFAULT_CERTIFICATE_GENERATION_ENABLED)
  } catch (err) {
    if (err?.code === '42P01') {
      return DEFAULT_CERTIFICATE_GENERATION_ENABLED
    }
    throw err
  }
}

/**
 * Fetches global Certificate Generation settings, audit metadata, and live queue counts.
 */
export async function getCertificateGenerationSettings() {
  let enabled = DEFAULT_CERTIFICATE_GENERATION_ENABLED
  let updatedAt = null
  let updatedBy = null

  try {
    const settingRes = await pool.query(
      `SELECT s.setting_value, s.updated_at, s.updated_by,
              u.display_name AS updated_by_name, u.email AS updated_by_email
       FROM system_settings s
       LEFT JOIN users u ON u.id = s.updated_by
       WHERE s.setting_key = $1
       LIMIT 1`,
      [CERTIFICATE_GENERATION_SETTING_KEY]
    )

    if (settingRes.rows.length > 0) {
      const row = settingRes.rows[0]
      enabled = parseBooleanSetting(row.setting_value, DEFAULT_CERTIFICATE_GENERATION_ENABLED)
      updatedAt = row.updated_at || null
      if (row.updated_by) {
        updatedBy = {
          id: row.updated_by,
          name: row.updated_by_name || row.updated_by_email || 'Administrator',
          email: row.updated_by_email || null,
        }
      }
    }
  } catch (err) {
    if (err?.code !== '42P01') throw err
  }

  const jobCounts = { ...EMPTY_JOB_COUNTS }
  try {
    const countsRes = await pool.query(
      `SELECT pc.workflow_status, pc.pdf_status, pc.email_status, COUNT(*)::int AS count
       FROM publication_certificates pc
       JOIN manuscripts m ON m.id = pc.manuscript_id
       WHERE m.current_status = 'published'
         AND pc.status <> 'revoked'
       GROUP BY pc.workflow_status, pc.pdf_status, pc.email_status`
    )

    for (const row of countsRes.rows) {
      const n = Number(row.count) || 0
      if (row.workflow_status && Object.prototype.hasOwnProperty.call(jobCounts, row.workflow_status)) {
        jobCounts[row.workflow_status] += n
      }
      const pdfKey = `pdf_${row.pdf_status}`
      if (Object.prototype.hasOwnProperty.call(jobCounts, pdfKey)) {
        jobCounts[pdfKey] += n
      }
      const emailKey = `email_${row.email_status}`
      if (Object.prototype.hasOwnProperty.call(jobCounts, emailKey)) {
        jobCounts[emailKey] += n
      }
    }

    jobCounts.active_total = jobCounts.pending + jobCounts.processing
  } catch (err) {
    // Handle pre-0081 schemas gracefully (42P01 missing table / 42703 missing columns)
    if (err?.code !== '42P01' && err?.code !== '42703') throw err
  }

  return {
    certificate_generation_enabled: enabled,
    updated_at: updatedAt,
    updated_by: updatedBy,
    background_jobs_enabled: process.env.BACKGROUND_JOBS_ENABLED !== 'false',
    worker_interval_ms: env.CERTIFICATE_WORKER_INTERVAL_MS || 30_000,
    job_counts: jobCounts,
  }
}

/**
 * Prepares eligible pending/failed certificate rows for immediate processing when
 * Certificate Generation is turned ON. Never allocates new certificate numbers.
 */
export async function queuePendingCertificatesForProcessing(client) {
  // Recover any stale processing/sending rows left by a prior crash
  await client.query(
    `UPDATE publication_certificates
     SET workflow_status = CASE
           WHEN pdf_status = 'failed' OR email_status = 'failed' THEN 'failed'
           ELSE 'pending'
         END,
         pdf_status = CASE
           WHEN pdf_status = 'processing' AND pdf_file_url IS NOT NULL AND generated_at IS NOT NULL THEN 'generated'
           WHEN pdf_status = 'processing' THEN 'pending'
           ELSE pdf_status
         END,
         email_status = CASE
           WHEN email_status = 'sending' THEN 'pending'
           ELSE email_status
         END,
         processing_started_at = NULL,
         processing_owner = NULL
     WHERE status <> 'revoked'
       AND (workflow_status = 'processing' OR pdf_status = 'processing' OR email_status = 'sending')
       AND processing_started_at < now() - interval '10 minutes'`
  )

  const eligibleRes = await client.query(
    `UPDATE publication_certificates pc
     SET next_attempt_at = now(),
         updated_at = now()
     FROM manuscripts m
     WHERE m.id = pc.manuscript_id
       AND m.current_status = 'published'
       AND pc.status <> 'revoked'
       AND pc.workflow_status IN ('pending', 'failed')
       AND (
         pc.pdf_status IN ('pending', 'failed')
         OR (pc.pdf_status = 'generated' AND pc.email_status IN ('pending', 'failed'))
       )
     RETURNING pc.id`
  )

  return eligibleRes.rowCount || 0
}

/**
 * Atomically updates certificate_generation_enabled in PostgreSQL, records audit/workflow logs,
 * and triggers background processing when toggled ON if pending/failed certificates exist.
 */
export async function setCertificateGenerationEnabled(enabled, adminUserId, meta = {}) {
  if (typeof enabled !== 'boolean') {
    throw new AppError('certificate_generation_enabled must be a boolean', 400)
  }

  let queuedOnEnable = 0
  let previousEnabled = DEFAULT_CERTIFICATE_GENERATION_ENABLED

  const runUpdate = async () => {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')

      const existingRes = await client.query(
        `SELECT setting_value
         FROM system_settings
         WHERE setting_key = $1
         FOR UPDATE`,
        [CERTIFICATE_GENERATION_SETTING_KEY]
      )

      previousEnabled = existingRes.rows.length > 0
        ? parseBooleanSetting(existingRes.rows[0].setting_value, DEFAULT_CERTIFICATE_GENERATION_ENABLED)
        : DEFAULT_CERTIFICATE_GENERATION_ENABLED

      await client.query(
        `INSERT INTO system_settings (setting_key, setting_value, description, updated_by)
         VALUES ($1, $2::jsonb, $3, $4)
         ON CONFLICT (setting_key) DO UPDATE
           SET setting_value = EXCLUDED.setting_value,
               updated_by = EXCLUDED.updated_by,
               updated_at = now()`,
        [
          CERTIFICATE_GENERATION_SETTING_KEY,
          JSON.stringify(enabled),
          'Controls whether publication certificate PDF generation and certificate-available author emails are enabled.',
          adminUserId || null,
        ]
      )

      if (enabled) {
        queuedOnEnable = await queuePendingCertificatesForProcessing(client)
      }

      const eventAction = enabled ? 'certificate_generation_enabled' : 'certificate_generation_disabled'

      await client.query(
        `INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, old_values, new_values, ip_address, user_agent)
         VALUES ($1, $2, 'system_settings', NULL, $3, $4, $5, $6)`,
        [
          adminUserId || null,
          eventAction,
          JSON.stringify({ certificate_generation_enabled: previousEnabled }),
          JSON.stringify({ certificate_generation_enabled: enabled, queued_on_enable: queuedOnEnable }),
          meta.ip || null,
          meta.userAgent || null,
        ]
      )

      await client.query(
        `INSERT INTO workflow_logs (workflow_name, event_name, source, status, payload)
         VALUES ('certificate_generation', $1, 'admin', 'success', $2)`,
        [
          eventAction,
          JSON.stringify({
            previous_enabled: previousEnabled,
            certificate_generation_enabled: enabled,
            queued_on_enable: queuedOnEnable,
            admin_user_id: adminUserId || null,
          }),
        ]
      )

      await client.query('COMMIT')
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      throw err
    } finally {
      client.release()
    }
  }

  try {
    await runUpdate()
  } catch (err) {
    if (err?.code === '42P01') {
      await ensureCertificateSettingSeeded(pool)
      await runUpdate()
    } else {
      throw err
    }
  }

  // Trigger immediate background processing without blocking the HTTP response
  if (enabled && queuedOnEnable > 0 && meta.triggerWorker !== false && process.env.NODE_ENV !== 'test') {
    setImmediate(() => {
      import('./certificate.worker.js')
        .then(({ triggerCertificateQueueProcessing }) => triggerCertificateQueueProcessing())
        .catch((err) => {
          console.error('[CERT_CONFIG] Background trigger failed:', err.message)
        })
    })
  }

  const settings = await getCertificateGenerationSettings()
  return {
    ...settings,
    queued_on_enable: queuedOnEnable,
  }
}
