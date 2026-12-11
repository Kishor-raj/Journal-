import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import PageHeader from '../../shared/components/PageHeader'
import {
  getAcceptedManuscripts,
  publishManuscript,
  getLatestPublicationMeta,
  reprocessPublishedDocument,
  retryDoiRegistration,
} from '../../services/editorialService'
import { formatDate } from '../../shared/utils/formatDate'
import { PUBLICATION_MONTHS, getCurrentMonthName } from '../../shared/utils/publicationMonths'

const styles = {
  page: {
    fontFamily: 'var(--font-body)',
    padding: 'clamp(16px, 3vw, 40px)',
    maxWidth: '1200px',
    margin: '0 auto',
    boxSizing: 'border-box',
    width: '100%',
  },
  tabsContainer: {
    display: 'flex',
    gap: '8px',
    marginTop: '20px',
    borderBottom: '1px solid var(--color-rule-grey)',
    paddingBottom: '12px',
    flexWrap: 'wrap',
  },
  tabBtn: (active) => ({
    background: active ? 'var(--color-ink-navy)' : 'transparent',
    color: active ? '#FFFFFF' : 'var(--color-ink-black)',
    border: active ? '1px solid var(--color-ink-navy)' : '1px solid var(--color-rule-grey)',
    borderRadius: 'var(--radius-sm)',
    padding: '6px 14px',
    fontSize: 'var(--text-sm)',
    fontFamily: 'var(--font-body)',
    fontWeight: 600,
    cursor: 'pointer',
    transition: 'all 150ms ease',
    whiteSpace: 'nowrap',
  }),
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 320px), 1fr))',
    gap: '20px',
    marginTop: '20px',
  },
  card: {
    background: 'var(--color-surface)',
    border: '1px solid var(--color-rule-grey)',
    borderRadius: 'var(--radius-md)',
    padding: '20px',
    display: 'flex',
    flexDirection: 'column',
    gap: '14px',
    cursor: 'pointer',
    minWidth: 0,
    maxWidth: '100%',
    boxSizing: 'border-box',
    overflow: 'hidden',
  },
  cardHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: '12px',
    minWidth: 0,
    width: '100%',
  },
  cardTitle: {
    fontFamily: 'var(--font-display)',
    fontSize: '1.05rem',
    fontWeight: 600,
    color: 'var(--color-ink-navy)',
    lineHeight: 1.4,
    flex: '1 1 0%',
    minWidth: 0,
    maxWidth: '100%',
    wordBreak: 'break-word',
    overflowWrap: 'anywhere',
    hyphens: 'auto',
  },
  acceptedBadge: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    padding: '3px 10px',
    borderRadius: '9999px',
    fontSize: '0.7rem',
    fontWeight: 700,
    textTransform: 'uppercase',
    letterSpacing: '0.05em',
    background: '#EAF7F0',
    color: 'var(--color-success)',
    border: '1px solid var(--color-success)',
    flexShrink: 0,
    whiteSpace: 'nowrap',
    alignSelf: 'flex-start',
  },
  publishedBadge: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    padding: '3px 10px',
    borderRadius: '9999px',
    fontSize: '0.7rem',
    fontWeight: 700,
    textTransform: 'uppercase',
    letterSpacing: '0.05em',
    background: '#0B1B3A',
    color: '#D9A94A',
    border: '1px solid #C4A24C',
    flexShrink: 0,
    whiteSpace: 'nowrap',
    alignSelf: 'flex-start',
  },
  meta: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
    gap: '10px 12px',
    minWidth: 0,
    width: '100%',
  },
  metaItem: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    minWidth: 0,
    overflow: 'hidden',
  },
  metaLabel: {
    fontSize: '0.65rem',
    fontWeight: 600,
    textTransform: 'uppercase',
    letterSpacing: '0.06em',
    color: 'var(--color-text-muted)',
    whiteSpace: 'nowrap',
    textOverflow: 'ellipsis',
    overflow: 'hidden',
  },
  metaValue: {
    fontSize: 'var(--text-sm)',
    color: 'var(--color-ink-black)',
    fontWeight: 500,
    wordBreak: 'break-word',
    overflowWrap: 'anywhere',
    minWidth: 0,
  },
  cardDivider: {
    borderTop: '1px solid var(--color-rule-grey)',
    paddingTop: '12px',
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '10px',
    flexWrap: 'wrap',
    marginTop: 'auto',
    minWidth: 0,
    width: '100%',
  },
  emptyState: {
    textAlign: 'center',
    padding: '60px 0',
    color: 'var(--color-text-muted)',
  },
  emptyIcon: {
    fontSize: '48px',
    marginBottom: '16px',
  },
  emptyTitle: {
    fontFamily: 'var(--font-display)',
    fontSize: 'var(--text-lg)',
    color: 'var(--color-ink-navy)',
    marginBottom: '8px',
  },
  emptyMsg: {
    fontSize: 'var(--text-base)',
    lineHeight: 1.6,
  },
  modalInput: {
    background: 'var(--color-surface)',
    border: '1px solid var(--color-rule-grey)',
    borderRadius: 'var(--radius-sm)',
    padding: '8px 10px',
    fontSize: 'var(--text-sm)',
    fontFamily: 'var(--font-body)',
    color: 'var(--color-ink-black)',
    marginTop: '4px',
    width: '100%',
    boxSizing: 'border-box',
  },
}

function ManuscriptCard({ manuscript, onClick, onPublish, isPublishing, onRetryDoc, isReprocessing, onRetryDoi, isRetryingDoi }) {
  const [hovered, setHovered] = useState(false)
  const isPublished = manuscript.current_status === 'published'

  return (
    <div
      style={{
        ...styles.card,
        boxShadow: hovered ? '0 4px 16px rgba(0,0,0,0.10)' : '0 1px 4px rgba(0,0,0,0.06)',
        borderColor: hovered ? 'rgba(196,146,46,0.5)' : 'var(--color-rule-grey)',
        transition: 'box-shadow 150ms ease, border-color 150ms ease',
      }}
      onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <div style={styles.cardHeader}>
        <div style={styles.cardTitle} title={manuscript.title || 'Untitled Manuscript'}>
          {manuscript.title || 'Untitled Manuscript'}
        </div>
        {isPublished ? (
          <div style={styles.publishedBadge}>
            <i className="fas fa-globe" style={{ fontSize: '10px' }} />
            Published
          </div>
        ) : (
          <div style={styles.acceptedBadge}>
            <i className="fas fa-circle-check" style={{ fontSize: '10px' }} />
            Accepted
          </div>
        )}
      </div>

      <div style={styles.meta}>
        <div style={styles.metaItem}>
          <span style={styles.metaLabel}>Manuscript ID</span>
          <span style={styles.metaValue}>
            {manuscript.submission_number ? `#${manuscript.submission_number}` : manuscript.id?.slice(0, 8)}
          </span>
        </div>
        <div style={styles.metaItem}>
          <span style={styles.metaLabel}>Primary Author</span>
          <span style={styles.metaValue}>{manuscript.primary_author || manuscript.author_email || '—'}</span>
        </div>
        <div style={styles.metaItem}>
          <span style={styles.metaLabel}>Submitted</span>
          <span style={styles.metaValue}>{manuscript.submission_date ? formatDate(manuscript.submission_date) : '—'}</span>
        </div>
        <div style={styles.metaItem}>
          <span style={styles.metaLabel}>{isPublished ? 'Published' : 'Accepted'}</span>
          <span style={styles.metaValue}>{manuscript.acceptance_date ? formatDate(manuscript.acceptance_date) : '—'}</span>
        </div>
        {isPublished && manuscript.doi && (
          <div style={{ ...styles.metaItem, gridColumn: '1 / -1' }}>
            <span style={styles.metaLabel}>DOI &amp; Crossref</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginTop: '2px', minWidth: 0 }}>
              <span style={{ fontSize: '0.8rem', fontFamily: 'monospace', fontWeight: 600, color: '#0B1B3A', wordBreak: 'break-all' }}>
                {manuscript.doi}
              </span>
              <span style={{
                fontSize: '0.65rem',
                fontWeight: 700,
                textTransform: 'uppercase',
                padding: '1px 6px',
                borderRadius: '4px',
                background: manuscript.doi_status === 'registered' || manuscript.doi_status === 'test_success' ? '#EAF7F0' : manuscript.doi_status === 'failed' ? '#FEF2F2' : '#F1F5F9',
                color: manuscript.doi_status === 'registered' || manuscript.doi_status === 'test_success' ? '#1A7F4B' : manuscript.doi_status === 'failed' ? '#B91C1C' : '#475569',
                border: `1px solid ${manuscript.doi_status === 'registered' || manuscript.doi_status === 'test_success' ? '#A7F3D0' : manuscript.doi_status === 'failed' ? '#FECACA' : '#CBD5E1'}`,
                whiteSpace: 'nowrap',
              }}>
                {manuscript.doi_status === 'test_success' ? 'Test Verified' : (manuscript.doi_status || 'Reserved')}
              </span>
            </div>
          </div>
        )}
      </div>

      <div style={styles.cardDivider}>
        <button
          style={{
            background: 'none',
            border: 'none',
            color: 'var(--color-text-muted)',
            fontSize: 'var(--text-sm)',
            cursor: 'pointer',
            padding: 0,
            textDecoration: 'underline',
            whiteSpace: 'nowrap',
          }}
          type="button"
          onClick={(e) => { e.stopPropagation(); onClick() }}
        >
          View Details
        </button>

        {isPublished ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            {manuscript.doi_status === 'failed' && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  onRetryDoi(manuscript.id)
                }}
                disabled={isRetryingDoi}
                style={{
                  fontSize: 'var(--text-xs)',
                  fontWeight: 600,
                  color: '#92400E',
                  background: '#FEF3C7',
                  border: '1px solid #FCD34D',
                  borderRadius: 'var(--radius-sm)',
                  padding: '4px 8px',
                  cursor: isRetryingDoi ? 'not-allowed' : 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  whiteSpace: 'nowrap',
                }}
              >
                <i className="fas fa-rotate" /> {isRetryingDoi ? 'Retrying DOI...' : 'Retry DOI'}
              </button>
            )}

            {manuscript.document_status === 'ready' && manuscript.document_download_url ? (
              <a
                href={manuscript.document_download_url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                style={{
                  fontSize: 'var(--text-xs)',
                  fontWeight: 600,
                  color: '#0B1B3A',
                  background: '#F1F5F9',
                  border: '1px solid #CBD5E1',
                  borderRadius: 'var(--radius-sm)',
                  padding: '4px 10px',
                  textDecoration: 'none',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  whiteSpace: 'nowrap',
                }}
              >
                <i className="fas fa-file-pdf" style={{ color: '#E11D48' }} /> Download PDF
              </a>
            ) : manuscript.document_status === 'failed' ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  onRetryDoc(manuscript.id)
                }}
                disabled={isReprocessing}
                style={{
                  fontSize: 'var(--text-xs)',
                  fontWeight: 600,
                  color: '#B91C1C',
                  background: '#FEF2F2',
                  border: '1px solid #FECACA',
                  borderRadius: 'var(--radius-sm)',
                  padding: '4px 8px',
                  cursor: isReprocessing ? 'not-allowed' : 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  whiteSpace: 'nowrap',
                }}
              >
                <i className="fas fa-rotate-right" /> {isReprocessing ? 'Retrying...' : 'Retry PDF'}
              </button>
            ) : manuscript.document_status === 'processing' ? (
              <span style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)', fontStyle: 'italic', whiteSpace: 'nowrap' }}>
                <i className="fas fa-spinner fa-spin" /> Generating PDF...
              </span>
            ) : null}

            <span style={{
              fontSize: 'var(--text-xs)',
              fontWeight: 600,
              color: '#1A7F4B',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              whiteSpace: 'nowrap',
            }}>
              <i className="fas fa-check-circle" /> Live on Site
            </span>
          </div>
        ) : (
          <button
            style={{
              background: '#0B1B3A',
              border: '1px solid #C4A24C',
              borderRadius: 'var(--radius-sm)',
              padding: '6px 14px',
              fontSize: 'var(--text-sm)',
              fontFamily: 'var(--font-body)',
              fontWeight: 600,
              color: '#FFFFFF',
              cursor: isPublishing ? 'not-allowed' : 'pointer',
              transition: 'background 150ms ease',
              opacity: isPublishing ? 0.7 : 1,
              whiteSpace: 'nowrap',
            }}
            type="button"
            disabled={isPublishing}
            onClick={(e) => {
              e.stopPropagation()
              onPublish(manuscript.id)
            }}
          >
            {isPublishing ? 'Publishing...' : 'Publish to Issue 🚀'}
          </button>
        )}
      </div>
    </div>
  )
}

export default function AcceptedManuscripts() {
  const navigate = useNavigate()
  const [manuscripts, setManuscripts] = useState([])
  const [loading, setLoading] = useState(true)
  const [publishingId, setPublishingId] = useState(null)
  const [reprocessingId, setReprocessingId] = useState(null)
  const [retryingDoiId, setRetryingDoiId] = useState(null)
  const [publishTarget, setPublishTarget] = useState(null)
  const [publishForm, setPublishForm] = useState(() => {
    const currentMonth = getCurrentMonthName()
    return { volume: '', issue: '', published_month_from: currentMonth, published_month_to: currentMonth }
  })
  const [crossrefEnabledForPublish, setCrossrefEnabledForPublish] = useState(true)
  const [certEnabledForPublish, setCertEnabledForPublish] = useState(true)
  const [successMessage, setSuccessMessage] = useState('')
  const [filter, setFilter] = useState('all') // 'all' | 'accepted' | 'published'

  const loadManuscripts = () => {
    getAcceptedManuscripts()
      .then((data) => setManuscripts(Array.isArray(data) ? data : []))
      .catch(() => setManuscripts([]))
      .finally(() => setLoading(false))
  }

  useEffect(() => {
    loadManuscripts()
  }, [])

  // Auto-refresh when any manuscript is actively generating or reprocessing its PDF
  useEffect(() => {
    const hasProcessing = manuscripts.some(
      (m) => m.document_status === 'processing' || m.doi_status === 'submitted'
    )
    if (!hasProcessing && !reprocessingId) return

    const timer = setInterval(() => {
      getAcceptedManuscripts()
        .then((data) => {
          if (Array.isArray(data)) setManuscripts(data)
        })
        .catch(() => {})
    }, 3000)

    return () => clearInterval(timer)
  }, [manuscripts, reprocessingId])

  const handleRetryDoc = async (id) => {
    setReprocessingId(id)
    try {
      await reprocessPublishedDocument(id)
      setSuccessMessage('Publication PDF successfully reprocessed and stamped with journal branding!')
      loadManuscripts()
      setTimeout(() => setSuccessMessage(''), 6000)
    } catch (err) {
      alert(err.message || 'Failed to reprocess published manuscript document')
    } finally {
      setReprocessingId(null)
    }
  }

  const handleRetryDoi = async (id) => {
    setRetryingDoiId(id)
    try {
      await retryDoiRegistration(id)
      setSuccessMessage('DOI registration job re-enqueued with Crossref!')
      loadManuscripts()
      setTimeout(() => setSuccessMessage(''), 6000)
    } catch (err) {
      alert(err.message || 'Failed to retry DOI registration')
    } finally {
      setRetryingDoiId(null)
    }
  }

  const handlePublish = async (id) => {
    const currentMonth = getCurrentMonthName()
    try {
      const meta = await getLatestPublicationMeta()
      setPublishForm({
        volume: String(meta.volume || 1),
        issue: String(meta.issue || 1),
        published_month_from: currentMonth,
        published_month_to: currentMonth,
      })
      setCrossrefEnabledForPublish(meta.automated_crossref_enabled !== false)
      setCertEnabledForPublish(meta.certificate_generation_enabled !== false)
    } catch {
      setPublishForm({
        volume: '1',
        issue: '1',
        published_month_from: currentMonth,
        published_month_to: currentMonth,
      })
      setCrossrefEnabledForPublish(true)
      setCertEnabledForPublish(true)
    }
    setPublishTarget(id)
  }

  const handleConfirmPublish = async () => {
    if (!publishTarget) return
    setPublishingId(publishTarget)
    try {
      const result = await publishManuscript(publishTarget, {
        volume: publishForm.volume,
        issue: publishForm.issue,
        published_month_from: publishForm.published_month_from,
        published_month_to: publishForm.published_month_to,
      })
      const doiNote = result?.doi
        ? ` DOI allocated: ${result.doi} (${result.doi_status || 'reserved'}).`
        : ''
      const certNote =
        result?.certificates_created > 0
          ? result?.certificates_deferred > 0
            ? ` Certificate number(s) allocated for ${result.certificates_created} recipient(s); PDF generation and emails are paused until Certificate Generation is turned ON.`
            : ` Certificate(s) prepared: ${result.certificates_created} (${result.certificates_generated ?? 0} generated).`
          : ''
      const docNote =
        result?.document_status === 'ready'
          ? ' Official branded PDF generated successfully.'
          : result?.document_status === 'failed'
          ? ` Branded PDF generation failed: ${result.document_error || 'Check server logs'}`
          : ' Branded PDF generation in progress.'
      setSuccessMessage(`Manuscript successfully published!${doiNote}${docNote}${certNote}`)
      loadManuscripts()
      setTimeout(() => setSuccessMessage(''), 6000)
    } catch (err) {
      alert(err.message || 'Failed to publish manuscript')
    } finally {
      setPublishingId(null)
      setPublishTarget(null)
    }
  }

  const filteredManuscripts = manuscripts.filter((m) => {
    if (filter === 'accepted') return m.current_status === 'accepted'
    if (filter === 'published') return m.current_status === 'published'
    return true
  })

  const acceptedCount = manuscripts.filter(m => m.current_status === 'accepted').length
  const publishedCount = manuscripts.filter(m => m.current_status === 'published').length

  return (
    <div style={styles.page}>
      <PageHeader
        title="Accepted & Published Manuscripts"
        subtitle="Manage accepted manuscripts and track published articles"
      />

      {/* Filter Tabs */}
      <div style={styles.tabsContainer}>
        <button
          style={styles.tabBtn(filter === 'all')}
          onClick={() => setFilter('all')}
          type="button"
        >
          All ({manuscripts.length})
        </button>
        <button
          style={styles.tabBtn(filter === 'accepted')}
          onClick={() => setFilter('accepted')}
          type="button"
        >
          Pending Publication ({acceptedCount})
        </button>
        <button
          style={styles.tabBtn(filter === 'published')}
          onClick={() => setFilter('published')}
          type="button"
        >
          Published ({publishedCount})
        </button>
      </div>

      {successMessage && (
        <div style={{
          background: '#EAF7F0',
          border: '1px solid var(--color-success)',
          color: 'var(--color-success)',
          padding: '12px 16px',
          borderRadius: 'var(--radius-md)',
          marginTop: '16px',
          fontSize: 'var(--text-sm)',
          fontWeight: 500,
        }}>
          {successMessage}
        </div>
      )}

      {loading ? (
        <div style={{ textAlign: 'center', color: 'var(--color-text-muted)', padding: '60px 0' }}>
          Loading manuscripts...
        </div>
      ) : filteredManuscripts.length === 0 ? (
        <div style={styles.emptyState}>
          <div style={styles.emptyIcon}>📂</div>
          <div style={styles.emptyTitle}>No Manuscripts in this View</div>
          <div style={styles.emptyMsg}>
            {filter === 'accepted'
              ? 'No manuscripts are currently waiting to be published.'
              : filter === 'published'
              ? 'No published manuscripts found.'
              : 'Manuscripts will appear here once accepted or published.'}
          </div>
        </div>
      ) : (
        <>
          <div style={{ color: 'var(--color-text-muted)', fontSize: 'var(--text-sm)', marginTop: '12px' }}>
            Showing {filteredManuscripts.length} of {manuscripts.length} manuscript{manuscripts.length !== 1 ? 's' : ''}
          </div>
          <div style={styles.grid}>
            {filteredManuscripts.map((m) => (
              <ManuscriptCard
                key={m.id}
                manuscript={m}
                onClick={() => navigate(`/editor/manuscripts/${m.id}`)}
                onPublish={handlePublish}
                isPublishing={publishingId === m.id}
                onRetryDoc={handleRetryDoc}
                isReprocessing={reprocessingId === m.id}
                onRetryDoi={handleRetryDoi}
                isRetryingDoi={retryingDoiId === m.id}
              />
            ))}
          </div>
        </>
      )}

      {publishTarget && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(6, 14, 27, 0.55)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
            padding: '20px',
          }}
          onClick={() => { if (!publishingId) setPublishTarget(null) }}
        >
          <div
            style={{
              background: 'var(--color-surface)',
              borderRadius: 'var(--radius-md)',
              padding: '28px',
              width: '100%',
              maxWidth: '460px',
              boxShadow: '0 12px 40px rgba(0,0,0,0.25)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ fontFamily: 'var(--font-display)', color: 'var(--color-ink-navy)', margin: '0 0 6px' }}>
              Publish Manuscript
            </h3>
            <p style={{
              color: 'var(--color-text-muted)',
              fontSize: 'var(--text-sm)',
              margin: '0 0 18px',
              wordBreak: 'break-word',
              overflowWrap: 'anywhere',
              lineHeight: 1.5,
            }}>
              {manuscripts.find((m) => m.id === publishTarget)?.title || 'This manuscript'}
            </p>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '14px' }}>
              <label style={styles.metaItem}>
                <span style={styles.metaLabel}>Volume</span>
                <input
                  type="number"
                  min="1"
                  value={publishForm.volume}
                  onChange={(e) => setPublishForm({ ...publishForm, volume: e.target.value })}
                  placeholder="e.g. 1"
                  style={styles.modalInput}
                />
              </label>
              <label style={styles.metaItem}>
                <span style={styles.metaLabel}>Issue</span>
                <input
                  type="number"
                  min="1"
                  value={publishForm.issue}
                  onChange={(e) => setPublishForm({ ...publishForm, issue: e.target.value })}
                  placeholder="e.g. 1"
                  style={styles.modalInput}
                />
              </label>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '14px' }}>
              <label style={styles.metaItem}>
                <span style={styles.metaLabel}>Published Month (From)</span>
                <select
                  value={publishForm.published_month_from}
                  onChange={(e) => setPublishForm({ ...publishForm, published_month_from: e.target.value })}
                  style={styles.modalInput}
                >
                  {PUBLICATION_MONTHS.map((month) => (
                    <option key={month} value={month}>{month}</option>
                  ))}
                </select>
              </label>
              <label style={styles.metaItem}>
                <span style={styles.metaLabel}>Published Month (To)</span>
                <select
                  value={publishForm.published_month_to}
                  onChange={(e) => setPublishForm({ ...publishForm, published_month_to: e.target.value })}
                  style={styles.modalInput}
                >
                  {PUBLICATION_MONTHS.map((month) => (
                    <option key={month} value={month}>{month}</option>
                  ))}
                </select>
              </label>
            </div>

            <div style={{
              background: '#F8FAFC',
              border: '1px solid #E2E8F0',
              borderRadius: 'var(--radius-sm)',
              padding: '10px 12px',
              fontSize: 'var(--text-xs)',
              color: 'var(--color-ink-navy)',
              marginBottom: '16px',
              lineHeight: 1.5,
            }}>
              <i className="fas fa-fingerprint" style={{ color: '#C4A24C', marginRight: '6px' }} />
              {crossrefEnabledForPublish ? (
                <>
                  <strong>Automated DOI:</strong> Unique suffix (e.g. <code>IJIDCR_00001</code>) and Crossref registration are allocated automatically.
                </>
              ) : (
                <>
                  <strong>Automated Crossref is OFF:</strong> Turned off by the administrator. Publishing will create the official record, PDF, and certificates without Crossref DOI allocation or deposit.
                </>
              )}
            </div>

            {!certEnabledForPublish && (
              <div style={{
                background: '#FEF3C7',
                border: '1px solid #FDE68A',
                borderRadius: 'var(--radius-sm)',
                padding: '10px 12px',
                fontSize: 'var(--text-xs)',
                color: '#78350F',
                marginBottom: '12px',
                lineHeight: 1.5,
              }}>
                <i className="fas fa-certificate" style={{ color: '#B45309', marginRight: '6px' }} />
                <strong>Certificate Generation is OFF:</strong> Certificate numbers will still be allocated and reserved, while PDF generation and author notification emails will wait automatically until turned ON.
              </div>
            )}

            <p style={{ color: 'var(--color-text-muted)', fontSize: 'var(--text-xs)', margin: '0 0 18px', lineHeight: 1.5 }}>
              Publishing creates the official record of publication and a Certificate of Publication
              for each author (Article No. is reused from the manuscript).
            </p>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button
                type="button"
                disabled={publishingId}
                onClick={() => { if (!publishingId) setPublishTarget(null) }}
                style={{
                  background: 'transparent',
                  border: '1px solid var(--color-rule-grey)',
                  color: 'var(--color-ink-black)',
                  borderRadius: 'var(--radius-sm)',
                  padding: '8px 16px',
                  fontSize: 'var(--text-sm)',
                  fontFamily: 'var(--font-body)',
                  fontWeight: 600,
                  cursor: publishingId ? 'not-allowed' : 'pointer',
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={publishingId}
                onClick={handleConfirmPublish}
                style={{
                  background: '#0B1B3A',
                  border: '1px solid #C4A24C',
                  color: '#FFFFFF',
                  borderRadius: 'var(--radius-sm)',
                  padding: '8px 18px',
                  fontSize: 'var(--text-sm)',
                  fontFamily: 'var(--font-body)',
                  fontWeight: 600,
                  cursor: publishingId ? 'not-allowed' : 'pointer',
                  opacity: publishingId ? 0.7 : 1,
                }}
              >
                {publishingId ? 'Publishing...' : 'Publish ✓'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}


