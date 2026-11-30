import pool from '../../config/db.js'
import { env } from '../../config/env.js'
import { AppError } from '../../shared/errors/AppError.js'
import { allocateDoiForPublication } from './doi.service.js'

export const AUTOMATED_CROSSREF_SETTING_KEY = 'automated_crossref_enabled'
export const DEFAULT_AUTOMATED_CROSSREF_ENABLED = true

const EMPTY_JOB_COUNTS = {
  queued: 0,
  submitting: 0,
  submitted: 0,
  verifying: 0,
  completed: 0,
  failed: 0,
  active_total: 0,
  pending_without_doi: 0,
}

/**
 * Normalizes stored JSONB setting values into a strict boolean.
 */
export function parseBooleanSetting(rawValue, fallback = DEFAULT_AUTOMATED_CROSSREF_ENABLED) {
  if (typeof rawValue === 'boolean') return rawValue
  if (typeof rawValue === 'string') {
    const normalized = rawValue.trim().toLowerCase()
    if (normalized === 'true') return true
    if (normalized === 'false') return false
  }
  if (rawValue && typeof rawValue === 'object' && typeof rawValue.enabled === 'boolean') {
    return rawValue.enabled
  }
  return fallback
}

/**
 * Ensures the system_settings table exists if the code is deployed before running migrations.
 */
export async function ensureSystemSettingsTable(clientOrPool = pool) {
  await clientOrPool.query(`
    CREATE TABLE IF NOT EXISTS system_settings (
      setting_key VARCHAR(100) PRIMARY KEY,
      setting_value JSONB NOT NULL,
      description TEXT,
      updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `)
  await clientOrPool.query(
    `INSERT INTO system_settings (setting_key, setting_value, description)
     VALUES ($1, $2::jsonb, $3)
     ON CONFLICT (setting_key) DO NOTHING`,
    [
      AUTOMATED_CROSSREF_SETTING_KEY,
      JSON.stringify(DEFAULT_AUTOMATED_CROSSREF_ENABLED),
      'Controls whether automated Crossref DOI allocation, deposit queuing, and background submission/verification are enabled.',
    ]
  )
}

/**
 * Returns whether automated Crossref DOI allocation & background deposit processing are enabled.
 * Reads directly from PostgreSQL (never stale across processes or restarts).
 */
export async function isAutomatedCrossrefEnabled(clientOrPool = pool) {
  try {
    const result = await clientOrPool.query(
      `SELECT setting_value
       FROM system_settings
       WHERE setting_key = $1
       LIMIT 1`,
      [AUTOMATED_CROSSREF_SETTING_KEY]
    )

    if (result.rows.length === 0) {
      return DEFAULT_AUTOMATED_CROSSREF_ENABLED
    }

    return parseBooleanSetting(result.rows[0].setting_value, DEFAULT_AUTOMATED_CROSSREF_ENABLED)
  } catch (err) {
    if (err?.code === '42P01') {
      return DEFAULT_AUTOMATED_CROSSREF_ENABLED
    }
    throw err
  }
}

/**
 * Fetches automated Crossref settings, last-updated metadata, environment status, and job counts.
 */
export async function getAutomatedCrossrefSettings() {
  let enabled = DEFAULT_AUTOMATED_CROSSREF_ENABLED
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
      [AUTOMATED_CROSSREF_SETTING_KEY]
    )

    if (settingRes.rows.length > 0) {
      const row = settingRes.rows[0]
      enabled = parseBooleanSetting(row.setting_value, DEFAULT_AUTOMATED_CROSSREF_ENABLED)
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
    const jobsRes = await pool.query(
      `SELECT status, COUNT(*)::int AS count
       FROM crossref_deposit_jobs
       GROUP BY status`
    )
    for (const row of jobsRes.rows) {
      if (Object.prototype.hasOwnProperty.call(jobCounts, row.status)) {
        jobCounts[row.status] = row.count
      }
    }
    jobCounts.active_total =
      jobCounts.queued + jobCounts.submitting + jobCounts.submitted + jobCounts.verifying
  } catch (err) {
    if (err?.code !== '42P01') throw err
  }

  try {
    const pendingPubsRes = await pool.query(
      `SELECT COUNT(*)::int AS count
       FROM publications p
       JOIN manuscripts m ON m.id = p.manuscript_id
       WHERE m.current_status = 'published'
         AND p.doi IS NULL
         AND p.doi_status = 'not_assigned'`
    )
    jobCounts.pending_without_doi = pendingPubsRes.rows[0]?.count ?? 0
  } catch (err) {
    if (err?.code !== '42P01') throw err
  }

  return {
    automated_crossref_enabled: enabled,
    updated_at: updatedAt,
    updated_by: updatedBy,
    environment: env.CROSSREF_ENV,
    production_deposits_enabled: Boolean(env.CROSSREF_PRODUCTION_DEPOSITS_ENABLED),
    background_jobs_enabled: process.env.BACKGROUND_JOBS_ENABLED !== 'false',
    doi_prefix: env.CROSSREF_DOI_PREFIX,
    credentials_configured: Boolean(env.CROSSREF_LOGIN_ID && env.CROSSREF_LOGIN_PASSWORD),
    deposit_email_configured: Boolean(env.CROSSREF_DEPOSIT_EMAIL),
    worker_interval_ms: env.CROSSREF_WORKER_INTERVAL_MS || 60_000,
    job_counts: jobCounts,
  }
}

/**
 * Allocates DOIs and queues Crossref deposit jobs for any published manuscripts
 * that were published while automated Crossref was turned OFF (doi IS NULL).
 */
export async function enqueuePendingPublicationsForCrossref(client) {
  const pendingRes = await client.query(
    `SELECT p.id AS publication_id, p.manuscript_id
     FROM publications p
     JOIN manuscripts m ON m.id = p.manuscript_id
     WHERE m.current_status = 'published'
       AND p.doi IS NULL
       AND p.doi_status = 'not_assigned'
     ORDER BY p.published_at ASC, p.created_at ASC
     FOR UPDATE OF p SKIP LOCKED`
  )

  let queuedCount = 0
  for (const row of pendingRes.rows) {
    const doiAlloc = await allocateDoiForPublication(client, row.manuscript_id)
    const timestamp = Date.now()
    const cleanStem = (doiAlloc.doiSuffix || '').replace(/[^a-zA-Z0-9_]/g, '')
    const batchId = `crossref_${cleanStem}_${timestamp}_${queuedCount + 1}`
    const depositFilename = `${batchId}.xml`

    const updateRes = await client.query(
      `UPDATE publications
       SET doi = $1,
           doi_suffix = $2,
           doi_status = $3,
           doi_environment = $4,
           doi_batch_id = $5,
           doi_deposit_filename = $6,
           article_url = COALESCE(article_url, $7),
           updated_at = now()
       WHERE id = $8
         AND doi IS NULL`,
      [
        doiAlloc.doi,
        doiAlloc.doiSuffix,
        doiAlloc.doiStatus,
        doiAlloc.doiEnvironment,
        batchId,
        depositFilename,
        doiAlloc.articleUrl,
        row.publication_id,
      ]
    )

    if (updateRes.rowCount > 0) {
      await client.query(
        `INSERT INTO crossref_deposit_jobs
           (manuscript_id, publication_id, doi, doi_suffix, environment, batch_id, deposit_filename, status, next_attempt_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'queued', now())
         ON CONFLICT DO NOTHING`,
        [
          row.manuscript_id,
          row.publication_id,
          doiAlloc.doi,
          doiAlloc.doiSuffix,
          doiAlloc.doiEnvironment,
          batchId,
          depositFilename,
        ]
      )
      queuedCount += 1
    }
  }

  return queuedCount
}

/**
 * Atomically updates the automated Crossref toggle in PostgreSQL and records audit/workflow logs.
 * When turning ON, also queues any published manuscripts that were published while OFF without a DOI.
 */
export async function setAutomatedCrossrefEnabled(enabled, adminUserId, meta = {}) {
  if (typeof enabled !== 'boolean') {
    throw new AppError('automated_crossref_enabled must be a boolean', 400)
  }

  let queuedOnEnable = 0

  const runUpdate = async () => {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')

      const existingRes = await client.query(
        `SELECT setting_value
         FROM system_settings
         WHERE setting_key = $1
         FOR UPDATE`,
        [AUTOMATED_CROSSREF_SETTING_KEY]
      )

      const previousEnabled = existingRes.rows.length > 0
        ? parseBooleanSetting(existingRes.rows[0].setting_value, DEFAULT_AUTOMATED_CROSSREF_ENABLED)
        : DEFAULT_AUTOMATED_CROSSREF_ENABLED

      await client.query(
        `INSERT INTO system_settings (setting_key, setting_value, description, updated_by)
         VALUES ($1, $2::jsonb, $3, $4)
         ON CONFLICT (setting_key) DO UPDATE
           SET setting_value = EXCLUDED.setting_value,
               updated_by = EXCLUDED.updated_by,
               updated_at = now()`,
        [
          AUTOMATED_CROSSREF_SETTING_KEY,
          JSON.stringify(enabled),
          'Controls whether automated Crossref DOI allocation, deposit queuing, and background submission/verification are enabled.',
          adminUserId || null,
        ]
      )

      if (enabled) {
        queuedOnEnable = await enqueuePendingPublicationsForCrossref(client)
      }

      const eventAction = enabled ? 'automated_crossref_enabled' : 'automated_crossref_disabled'

      await client.query(
        `INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, old_values, new_values, ip_address, user_agent)
         VALUES ($1, $2, 'system_settings', NULL, $3, $4, $5, $6)`,
        [
          adminUserId || null,
          eventAction,
          JSON.stringify({ automated_crossref_enabled: previousEnabled }),
          JSON.stringify({ automated_crossref_enabled: enabled, queued_on_enable: queuedOnEnable }),
          meta.ip || null,
          meta.userAgent || null,
        ]
      )

      await client.query(
        `INSERT INTO workflow_logs (workflow_name, event_name, source, status, payload)
         VALUES ('crossref_doi', $1, 'admin', 'success', $2)`,
        [
          eventAction,
          JSON.stringify({
            previous_enabled: previousEnabled,
            automated_crossref_enabled: enabled,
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
      await ensureSystemSettingsTable(pool)
      await runUpdate()
    } else {
      throw err
    }
  }

  const settings = await getAutomatedCrossrefSettings()
  return {
    ...settings,
    queued_on_enable: queuedOnEnable,
  }
}
