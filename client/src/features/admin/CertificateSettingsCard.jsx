import { useState, useEffect, useCallback } from 'react'
import { getCertificateSettings, updateCertificateSettings } from '../../services/adminService'
import { formatDateTime } from '../../shared/utils/formatDate'

const styles = {
  card: {
    background: 'var(--color-surface)',
    borderRadius: 'var(--radius-lg)',
    boxShadow: 'var(--shadow-elevated)',
    border: '1px solid var(--color-rule-grey)',
    padding: '24px 28px',
  },
  headerRow: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: '16px',
    flexWrap: 'wrap',
  },
  titleGroup: {
    flex: '1 1 320px',
    minWidth: 0,
  },
  titleRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    flexWrap: 'wrap',
    marginBottom: '8px',
  },
  title: {
    fontFamily: 'var(--font-display)',
    fontSize: 'var(--text-lg)',
    color: 'var(--color-ink-navy)',
    margin: 0,
    fontWeight: 700,
  },
  statusPill: (enabled) => ({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    padding: '3px 11px',
    borderRadius: '9999px',
    fontSize: '12px',
    fontWeight: 700,
    letterSpacing: '0.02em',
    background: enabled ? 'rgba(43, 122, 75, 0.12)' : 'rgba(184, 51, 51, 0.1)',
    color: enabled ? 'var(--color-success, #2B7A4B)' : 'var(--color-danger, #B83333)',
    border: `1px solid ${enabled ? 'rgba(43, 122, 75, 0.25)' : 'rgba(184, 51, 51, 0.25)'}`,
  }),
  description: {
    fontSize: 'var(--text-sm)',
    color: 'var(--color-text-muted)',
    lineHeight: 1.6,
    margin: 0,
  },
  controls: {
    display: 'flex',
    alignItems: 'center',
    gap: '12px',
    flexShrink: 0,
  },
  switchTrack: (enabled, disabled) => ({
    position: 'relative',
    width: '52px',
    height: '28px',
    borderRadius: '9999px',
    border: 'none',
    padding: 0,
    cursor: disabled ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.6 : 1,
    background: enabled ? 'var(--color-success, #2B7A4B)' : '#94A3B8',
    transition: 'background-color 0.2s ease',
    flexShrink: 0,
  }),
  switchThumb: (enabled) => ({
    position: 'absolute',
    top: '3px',
    left: enabled ? '27px' : '3px',
    width: '22px',
    height: '22px',
    borderRadius: '50%',
    background: '#FFFFFF',
    boxShadow: '0 1px 3px rgba(0,0,0,0.25)',
    transition: 'left 0.2s ease',
  }),
  toggleBtn: (enabled, disabled) => ({
    padding: '8px 16px',
    fontSize: '13px',
    fontWeight: 600,
    borderRadius: '8px',
    cursor: disabled ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.65 : 1,
    border: enabled ? '1px solid rgba(184, 51, 51, 0.35)' : '1px solid rgba(43, 122, 75, 0.35)',
    background: enabled ? 'rgba(184, 51, 51, 0.08)' : 'rgba(43, 122, 75, 0.1)',
    color: enabled ? 'var(--color-danger, #B83333)' : 'var(--color-success, #2B7A4B)',
    transition: 'all 0.15s ease',
    whiteSpace: 'nowrap',
  }),
  metaStrip: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))',
    gap: '12px',
    marginTop: '18px',
    paddingTop: '16px',
    borderTop: '1px solid var(--color-rule-grey)',
  },
  metaLabel: {
    fontSize: '11px',
    fontWeight: 700,
    textTransform: 'uppercase',
    letterSpacing: '0.04em',
    color: 'var(--color-text-muted)',
    marginBottom: '2px',
  },
  metaValue: {
    fontSize: '13px',
    fontWeight: 600,
    color: 'var(--color-ink-navy)',
  },
  banner: (type) => ({
    marginTop: '14px',
    padding: '10px 14px',
    borderRadius: '8px',
    fontSize: '13px',
    lineHeight: 1.5,
    background: type === 'error' ? 'rgba(184, 51, 51, 0.08)' : 'rgba(43, 122, 75, 0.09)',
    border: `1px solid ${type === 'error' ? 'rgba(184, 51, 51, 0.28)' : 'rgba(43, 122, 75, 0.28)'}`,
    color: type === 'error' ? '#7A1A1A' : '#1A5632',
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '12px',
    flexWrap: 'wrap',
  }),
}

export default function CertificateSettingsCard({ style }) {
  const [settings, setSettings] = useState(null)
  const [loading, setLoading] = useState(true)
  const [toggling, setToggling] = useState(false)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')

  const fetchSettings = useCallback(() => {
    return getCertificateSettings()
      .then((data) => {
        setSettings(data)
        setError('')
      })
      .catch((err) => {
        setError(err?.message || 'Failed to load Certificate Generation settings.')
      })
      .finally(() => {
        setLoading(false)
      })
  }, [])

  const handleRetryLoad = () => {
    setLoading(true)
    setError('')
    fetchSettings()
  }

  useEffect(() => {
    let active = true
    getCertificateSettings()
      .then((data) => {
        if (!active) return
        setSettings(data)
        setError('')
      })
      .catch((err) => {
        if (!active) return
        setError(err?.message || 'Failed to load Certificate Generation settings.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => { active = false }
  }, [])

  const handleToggle = async () => {
    if (loading || toggling || !settings) return
    const nextEnabled = !settings.certificate_generation_enabled
    setToggling(true)
    setError('')
    setFeedback('')
    try {
      const updated = await updateCertificateSettings({ certificate_generation_enabled: nextEnabled })
      setSettings(updated)
      const queuedNote = updated.queued_on_enable > 0
        ? ` Automatic background processing started for ${updated.queued_on_enable} pending certificate(s).`
        : ''
      setFeedback(
        updated.certificate_generation_enabled
          ? `Certificate Generation is now ON. New publications and pending certificates will be generated and emailed automatically.${queuedNote}`
          : 'Certificate Generation is now OFF. Published manuscripts will still reserve certificate numbers, while PDF generation and certificate-available emails wait until you turn this back ON.'
      )
    } catch (err) {
      // Do not change local settings state on failure so displayed state remains authoritative
      setError(err?.message || 'Failed to update Certificate Generation setting.')
    } finally {
      setToggling(false)
    }
  }

  const enabled = Boolean(settings?.certificate_generation_enabled)
  const jobCounts = settings?.job_counts || {}

  return (
    <div style={{ ...styles.card, ...style }}>
      <div style={styles.headerRow}>
        <div style={styles.titleGroup}>
          <div style={styles.titleRow}>
            <h2 style={styles.title}>Certificate Generation</h2>
            {!loading && settings && (
              <span style={styles.statusPill(enabled)}>
                {enabled ? '● ON (Enabled)' : '○ OFF (Disabled)'}
              </span>
            )}
          </div>
          <p style={styles.description}>
            {loading
              ? 'Loading Certificate Generation configuration…'
              : enabled
                ? 'Publishing a manuscript automatically generates author certificate PDFs using allocated numbers and sends certificate-available notifications. Independent from Crossref DOI registration.'
                : 'Certificate Generation is paused. Certificate numbers are still allocated and reserved on publication, while PDF generation and author emails wait safely in pending state until turned ON.'}
          </p>
        </div>

        <div style={styles.controls}>
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            aria-label="Toggle Certificate Generation"
            disabled={loading || toggling || !settings}
            onClick={handleToggle}
            style={styles.switchTrack(enabled, loading || toggling || !settings)}
          >
            <span style={styles.switchThumb(enabled)} />
          </button>

          <button
            type="button"
            disabled={loading || toggling || !settings}
            onClick={handleToggle}
            style={styles.toggleBtn(enabled, loading || toggling || !settings)}
          >
            {toggling
              ? 'Updating…'
              : enabled
                ? 'Turn Off Certificates'
                : 'Turn On Certificates'}
          </button>
        </div>
      </div>

      {error && (
        <div style={styles.banner('error')}>
          <span>{error}</span>
          <button
            type="button"
            onClick={handleRetryLoad}
            style={{
              background: 'none',
              border: 'none',
              color: 'inherit',
              fontWeight: 700,
              textDecoration: 'underline',
              cursor: 'pointer',
              padding: 0,
            }}
          >
            Retry
          </button>
        </div>
      )}

      {feedback && !error && (
        <div style={styles.banner('success')}>
          <span>{feedback}</span>
        </div>
      )}

      {!loading && settings && (
        <div style={styles.metaStrip}>
          <div>
            <div style={styles.metaLabel}>Worker Process</div>
            <div style={styles.metaValue}>
              {settings.background_jobs_enabled
                ? (enabled ? 'Running' : 'Paused by Admin')
                : 'Disabled in Env'}
            </div>
          </div>
          <div>
            <div style={styles.metaLabel}>Pending / Processing</div>
            <div style={styles.metaValue}>
              {(jobCounts.pending ?? 0)} / {(jobCounts.processing ?? 0)}
            </div>
          </div>
          <div>
            <div style={styles.metaLabel}>PDFs Pending / Failed</div>
            <div style={styles.metaValue}>
              {(jobCounts.pdf_pending ?? 0)} / {(jobCounts.pdf_failed ?? 0)}
            </div>
          </div>
          <div>
            <div style={styles.metaLabel}>Emails Pending / Failed</div>
            <div style={styles.metaValue}>
              {(jobCounts.email_pending ?? 0)} / {(jobCounts.email_failed ?? 0)}
            </div>
          </div>
          <div>
            <div style={styles.metaLabel}>Completed / Failed</div>
            <div style={styles.metaValue}>
              {(jobCounts.completed ?? 0)} / {(jobCounts.failed ?? 0)}
            </div>
          </div>
          <div>
            <div style={styles.metaLabel}>Last Updated</div>
            <div style={styles.metaValue}>
              {settings.updated_at ? formatDateTime(settings.updated_at) : 'Default'}
              {settings.updated_by?.name ? ` · ${settings.updated_by.name}` : ''}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
