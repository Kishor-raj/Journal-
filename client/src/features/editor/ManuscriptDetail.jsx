import { useState, useEffect } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import Button from '../../shared/components/Button'
import StatusBadge from '../../shared/components/StatusBadge'
import Table from '../../shared/components/Table'
import PageHeader from '../../shared/components/PageHeader'
import {
  getManuscript,
  getAssignments,
  setReviewerDeadline,
  getExtensionRequests,
  handleExtension,
  publishManuscript,
  getLatestPublicationMeta,
  reprocessPublishedDocument,
  retryDoiRegistration,
} from '../../services/editorialService'
import { getFileAccess } from '../../services/fileService'
import { formatDate } from '../../shared/utils/formatDate'
import {
  PUBLICATION_MONTHS,
  getCurrentMonthName,
  formatPublishedMonthRange,
} from '../../shared/utils/publicationMonths'

const styles = {
  page: {
    fontFamily: 'var(--font-body)',
    padding: 'clamp(14px, 3vw, 40px)',
    maxWidth: '1100px',
    width: '100%',
    boxSizing: 'border-box',
    margin: '0 auto',
  },
  subtitle: {
    fontSize: 'var(--text-sm)',
    color: 'var(--color-text-muted)',
    margin: 0,
  },
  section: {
    background: 'var(--color-surface)',
    borderRadius: 'var(--radius-lg)',
    boxShadow: 'var(--shadow-elevated)',
    padding: 'clamp(14px, 2.5vw, 24px)',
    marginBottom: '24px',
    boxSizing: 'border-box',
  },
  sectionTitle: {
    fontFamily: 'var(--font-display)',
    fontSize: 'var(--text-base)',
    color: 'var(--color-ink-navy)',
    margin: '0 0 16px 0',
    fontWeight: 600,
  },
  metaGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 200px), 1fr))',
    gap: '16px',
  },
  metaItem: {
    fontSize: 'var(--text-sm)',
  },
  metaLabel: {
    color: 'var(--color-text-muted)',
    marginBottom: '4px',
  },
  metaValue: {
    color: 'var(--color-ink-black)',
    fontWeight: 500,
  },
  abstract: {
    fontSize: 'var(--text-sm)',
    color: 'var(--color-ink-black)',
    lineHeight: 1.6,
    whiteSpace: 'pre-wrap',
  },
  authorList: {
    listStyle: 'none',
    padding: 0,
    margin: 0,
  },
  authorItem: {
    padding: '8px 0',
    borderBottom: '1px solid var(--color-rule-grey)',
    fontSize: 'var(--text-sm)',
    color: 'var(--color-ink-black)',
  },
  authorEmail: {
    color: 'var(--color-text-muted)',
    marginLeft: '8px',
  },
  correspondingBadge: {
    display: 'inline-block',
    padding: '2px 8px',
    borderRadius: '9999px',
    fontSize: '0.75rem',
    fontWeight: 600,
    background: '#E3EEF9',
    color: '#1565C0',
    marginLeft: '8px',
  },
  fileList: {
    listStyle: 'none',
    padding: 0,
    margin: 0,
  },
  fileItem: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: '10px 0',
    borderBottom: '1px solid var(--color-rule-grey)',
    fontSize: 'var(--text-sm)',
  },
  fileName: {
    color: 'var(--color-ink-black)',
    fontWeight: 500,
  },
  fileSize: {
    color: 'var(--color-text-muted)',
  },
  actions: {
    display: 'flex',
    gap: '12px',
    justifyContent: 'flex-end',
    marginTop: '8px',
  },
  dateInput: {
    padding: '6px 8px',
    fontSize: '0.875rem',
    fontFamily: 'var(--font-body)',
    border: '1px solid var(--color-rule-grey)',
    borderRadius: 'var(--radius-sm)',
    background: 'var(--color-surface)',
    color: 'var(--color-ink-black)',
    cursor: 'pointer',
  },
}

const publishInputStyle = {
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
}

function getFileVersionInfo(file, manuscript) {
  const versionNum = file.version_number
  const isLatest = file.is_current_version || (manuscript.current_version_id && file.version_id === manuscript.current_version_id)
  
  if (versionNum === 1 || file.version_type === 'initial' || (!versionNum && !file.version_id)) {
    return {
      label: 'Original Manuscript (v1)',
      shortLabel: 'Original (v1)',
      badgeBg: '#EBF4FB',
      badgeColor: '#1A4A6E',
      icon: 'fa-file-lines',
      isLatest,
    }
  }

  if (versionNum === 2) {
    return {
      label: 'Revision 1 (v2) — Round 1',
      shortLabel: 'Revision 1',
      badgeBg: '#F3E8FF',
      badgeColor: '#6B21A8',
      icon: 'fa-file-pen',
      isLatest,
    }
  }

  if (versionNum === 3) {
    return {
      label: 'Revision 2 (v3) — Round 2',
      shortLabel: 'Revision 2',
      badgeBg: '#EDE9FE',
      badgeColor: '#5B21B6',
      icon: 'fa-file-pen',
      isLatest,
    }
  }

  if (versionNum > 1) {
    return {
      label: `Revision ${versionNum - 1} (v${versionNum}) — Round ${versionNum - 1}`,
      shortLabel: `Revision ${versionNum - 1}`,
      badgeBg: '#F3E8FF',
      badgeColor: '#6B21A8',
      icon: 'fa-file-pen',
      isLatest,
    }
  }

  return {
    label: 'Manuscript File',
    shortLabel: 'File',
    badgeBg: '#F4F5F7',
    badgeColor: '#5A5E6B',
    icon: 'fa-file',
    isLatest,
  }
}

export default function ManuscriptDetail() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [manuscript, setManuscript] = useState(null)
  const [assignments, setAssignments] = useState([])
  const [extensions, setExtensions] = useState([])
  const [deadlineEdits, setDeadlineEdits] = useState({})
  const [loading, setLoading] = useState(true)
  const [fileError, setFileError] = useState('')
  const [publishSuccess, setPublishSuccess] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [publishModal, setPublishModal] = useState(false)
  const [publishForm, setPublishForm] = useState(() => {
    const currentMonth = getCurrentMonthName()
    return { volume: '', issue: '', published_month_from: currentMonth, published_month_to: currentMonth }
  })
  const [retryingDoi, setRetryingDoi] = useState(false)
  const [retryDoiError, setRetryDoiError] = useState(null)

  const openFile = async (fileId, accessType) => {
    try {
      setFileError('')
      const access = await getFileAccess(fileId)
      window.open(access[accessType], '_blank', 'noopener,noreferrer')
    } catch (err) {
      setFileError(err?.message || 'This file is currently unavailable.')
    }
  }

  useEffect(() => {
    getManuscript(id)
      .then(setManuscript)
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [id])

  useEffect(() => {
    getAssignments(id)
      .then(setAssignments)
      .catch(() => {})
  }, [id])

  useEffect(() => {
    getExtensionRequests(id)
      .then(setExtensions)
      .catch(() => {})
  }, [id])

  const toDateInputValue = (value) => {
    if (!value) return ''
    const d = new Date(value)
    if (isNaN(d.getTime())) return ''
    return d.toISOString().slice(0, 10)
  }

  const handleSaveDeadline = async (assignmentId) => {
    const deadline = deadlineEdits[assignmentId]
    if (!deadline) return
    try {
      await setReviewerDeadline(id, assignmentId, deadline)
      setAssignments((prev) =>
        prev.map((a) =>
          a.assignment_id === assignmentId ? { ...a, due_at: new Date(deadline).toISOString() } : a
        )
      )
      setDeadlineEdits((prev) => {
        const next = { ...prev }
        delete next[assignmentId]
        return next
      })
    } catch {
      // silent
    }
  }

  const handleExtensionDecision = async (extensionId, approved) => {
    try {
      await handleExtension(extensionId, approved)
      setExtensions((prev) =>
        prev.map((e) =>
          e.id === extensionId
            ? { ...e, status: approved ? 'approved' : 'rejected' }
            : e
        )
      )
    } catch {
      // silent
    }
  }

  const handlePublish = async () => {
    const currentMonth = getCurrentMonthName()
    try {
      const meta = await getLatestPublicationMeta()
      setPublishForm({
        volume: String(meta.volume || 1),
        issue: String(meta.issue || 1),
        published_month_from: currentMonth,
        published_month_to: currentMonth,
        doi: '',
      })
    } catch {
      setPublishForm({
        volume: '1',
        issue: '1',
        published_month_from: currentMonth,
        published_month_to: currentMonth,
        doi: '',
      })
    }
    setPublishModal(true)
  }

  const [reprocessingDoc, setReprocessingDoc] = useState(false)
  const [reprocessDocError, setReprocessDocError] = useState(null)

  const handleReprocessDoc = async () => {
    setReprocessingDoc(true)
    setReprocessDocError(null)
    try {
      await reprocessPublishedDocument(id)
      const updated = await getManuscript(id)
      setManuscript(updated)
    } catch (err) {
      setReprocessDocError(err.message || 'Failed to generate published PDF')
    } finally {
      setReprocessingDoc(false)
    }
  }

  const handleRetryDoi = async () => {
    setRetryingDoi(true)
    setRetryDoiError(null)
    try {
      await retryDoiRegistration(id)
      const updated = await getManuscript(id)
      setManuscript(updated)
    } catch (err) {
      setRetryDoiError(err.message || 'Failed to retry DOI registration')
    } finally {
      setRetryingDoi(false)
    }
  }

  const handleConfirmPublish = async () => {
    setPublishing(true)
    try {
      await publishManuscript(id, {
        volume: publishForm.volume,
        issue: publishForm.issue,
        published_month_from: publishForm.published_month_from,
        published_month_to: publishForm.published_month_to,
      })
      const updated = await getManuscript(id).catch(() => null)
      if (updated) {
        setManuscript(updated)
      } else {
        setManuscript((prev) => prev ? { ...prev, current_status: 'published' } : prev)
      }
      setPublishSuccess(true)
      setPublishModal(false)
      setTimeout(() => setPublishSuccess(false), 6000)
    } catch (err) {
      alert(err.message || 'Failed to publish manuscript')
    } finally {
      setPublishing(false)
    }
  }

  if (loading) {
    return (
      <div style={styles.page}>
        <p style={{ color: 'var(--color-text-muted)' }}>Loading manuscript...</p>
      </div>
    )
  }

  if (!manuscript) {
    return (
      <div style={styles.page}>
        <p style={{ color: 'var(--color-text-muted)' }}>Manuscript not found.</p>
      </div>
    )
  }

  const reviewerColumns = [
    {
      key: 'reviewer_name',
      label: 'Reviewer',
      render: (_, row) => (
        <>
          <div style={{ fontWeight: 500 }}>{row.reviewer_name}</div>
          <div style={{ color: 'var(--color-text-muted)', fontSize: '0.8125rem' }}>{row.reviewer_email}</div>
        </>
      ),
    },
    { key: 'assignment_status', label: 'Status' },
    {
      key: 'review_details',
      label: 'Scores / Review',
      render: (_, row) => {
        const review = (manuscript?.reviews || []).find((r) => r.assignment_id === row.assignment_id || r.reviewer_id === row.reviewer_id) || row
        const scores = review?.scores ?? review?.score
        const parsedScores = typeof scores === 'string' ? (() => { try { return JSON.parse(scores) } catch { return null } })() : scores
        const scoreEntries = parsedScores
          ? Object.entries(parsedScores).filter(([_, val]) => val !== null && val !== undefined && val !== '')
          : []

        if (row.assignment_status === 'completed' || review?.recommendation || scoreEntries.length > 0) {
          return (
            <div>
              {review?.recommendation && (
                <div style={{ marginBottom: scoreEntries.length ? '4px' : 0 }}>
                  <StatusBadge status={review.recommendation} />
                </div>
              )}
              {scoreEntries.length > 0 ? (
                <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap', fontSize: '0.75rem', marginTop: '2px' }}>
                  {scoreEntries.map(([k, v]) => (
                    <span
                      key={k}
                      style={{
                        background: 'rgba(196, 162, 76, 0.12)',
                        border: '1px solid rgba(196, 162, 76, 0.3)',
                        padding: '1px 5px',
                        borderRadius: '3px',
                        color: '#70530A',
                        fontWeight: 600,
                      }}
                    >
                      {k.charAt(0).toUpperCase() + k.slice(1)}: {v}
                    </span>
                  ))}
                </div>
              ) : (
                <span style={{ color: 'var(--color-text-muted)', fontSize: '0.75rem' }}>No scores</span>
              )}
            </div>
          )
        }
        return <span style={{ color: 'var(--color-text-muted)', fontSize: '0.8125rem' }}>—</span>
      },
    },
    {
      key: 'due_at',
      label: 'Current Deadline',
      render: (val) => formatDate(val) || '—',
    },
    {
      key: 'update_deadline',
      label: 'Update Deadline',
      render: (_, row) => (
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <input
            type="date"
            value={deadlineEdits[row.assignment_id] ?? toDateInputValue(row.due_at)}
            onChange={(e) =>
              setDeadlineEdits((prev) => ({
                ...prev,
                [row.assignment_id]: e.target.value,
              }))
            }
            style={styles.dateInput}
          />
          <Button
            variant="primary"
            size="sm"
            disabled={!deadlineEdits[row.assignment_id]}
            onClick={() => handleSaveDeadline(row.assignment_id)}
          >
            Save
          </Button>
        </div>
      ),
    },
  ]

  return (
    <div style={styles.page}>
      <PageHeader
        title={manuscript.title || 'Untitled'}
        subtitle={
          <>
            #{manuscript.submission_number} — <StatusBadge status={manuscript.current_status} />
          </>
        }
        action={
          <div style={styles.actions}>
            <Button variant="ghost" onClick={() => navigate('/editor/queue')}>
              Back to Queue
            </Button>
            {manuscript.current_status === 'accepted' ? (
              <Button variant="primary" onClick={handlePublish} disabled={publishing}>
                {publishing ? 'Publishing...' : 'Publish Article 🚀'}
              </Button>
            ) : manuscript.current_status !== 'published' ? (
              <Button variant="primary" onClick={() => navigate(`/editor/manuscripts/${id}/decision`)}>
                Make Decision
              </Button>
            ) : null}
          </div>
        }
      />

      {publishSuccess && (
        <div style={{
          background: '#EAF7F0',
          border: '1px solid var(--color-success)',
          color: 'var(--color-success)',
          padding: '12px 16px',
          borderRadius: 'var(--radius-md)',
          marginBottom: '20px',
          fontSize: 'var(--text-sm)',
          fontWeight: 500,
        }}>
          ✅ Manuscript published successfully! The status has been updated to <strong>Published</strong> and is now live on the website.
        </div>
      )}

      <div style={styles.section}>
        <h2 style={styles.sectionTitle}>Manuscript Details</h2>
        <div style={styles.metaGrid}>
          <div style={styles.metaItem}>
            <div style={styles.metaLabel}>Category</div>
            <div style={styles.metaValue}>{manuscript.category_name || '—'}</div>
          </div>
          <div style={styles.metaItem}>
            <div style={styles.metaLabel}>Journal</div>
            <div style={styles.metaValue}>{manuscript.journal_name || '—'}</div>
          </div>
          <div style={styles.metaItem}>
            <div style={styles.metaLabel}>Submitted</div>
            <div style={styles.metaValue}>{formatDate(manuscript.submitted_at) || '—'}</div>
          </div>
          <div style={styles.metaItem}>
            <div style={styles.metaLabel}>Status</div>
            <div style={styles.metaValue}>{manuscript.current_status}</div>
          </div>
        </div>
      </div>

      {manuscript.abstract && (
        <div style={styles.section}>
          <h2 style={styles.sectionTitle}>Abstract</h2>
          <p style={styles.abstract}>{manuscript.abstract}</p>
        </div>
      )}

      {manuscript.authors && manuscript.authors.length > 0 && (
        <div style={styles.section}>
          <h2 style={styles.sectionTitle}>Authors</h2>
          <ul style={styles.authorList}>
            {manuscript.authors.map((author) => (
              <li key={author.id} style={styles.authorItem}>
                <span>{author.first_name} {author.last_name}</span>
                {author.email && <span style={styles.authorEmail}>({author.email})</span>}
                {author.is_corresponding && (
                  <span style={styles.correspondingBadge}>Corresponding</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {manuscript.current_status === 'published' && (
        <div style={styles.section}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px', flexWrap: 'wrap', gap: '8px' }}>
            <h2 style={{ ...styles.sectionTitle, margin: 0, color: '#0B1B3A', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <i className="fas fa-certificate" style={{ color: '#C4A24C' }} /> Publication &amp; Official Document
            </h2>
            <span style={{ fontSize: 'var(--text-xs)', fontWeight: 600, color: '#1A7F4B', background: '#EAF7F0', padding: '3px 8px', borderRadius: '4px' }}>
              Live in Issue
            </span>
          </div>

          <div style={{ background: '#F8F9FA', border: '1px solid var(--color-rule-grey)', borderRadius: 'var(--radius-sm)', padding: '16px', marginBottom: '12px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: '12px', marginBottom: '14px' }}>
              <div>
                <span style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>Issue / Volume</span>
                <div style={{ fontSize: 'var(--text-sm)', fontWeight: 600, color: 'var(--color-ink-navy)', marginTop: '2px' }}>
                  Vol. {manuscript.publication?.volume || 1}, Issue {manuscript.publication?.issue || 1} ({formatPublishedMonthRange(manuscript.publication?.published_month_from, manuscript.publication?.published_month_to) || manuscript.publication?.publication_year || new Date().getFullYear()})
                </div>
              </div>
              <div>
                <span style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>Branded PDF Status</span>
                <div style={{ fontSize: 'var(--text-sm)', fontWeight: 600, marginTop: '2px', color: manuscript.publication?.document_status === 'ready' ? '#1A7F4B' : manuscript.publication?.document_status === 'failed' ? '#B91C1C' : '#D97706' }}>
                  {manuscript.publication?.document_status === 'ready' ? '✅ Ready for Download' : manuscript.publication?.document_status === 'failed' ? '❌ Generation Failed' : '⏳ Processing'}
                </div>
              </div>
              {manuscript.publication?.doi && (
                <div>
                  <span style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>DOI Identifier</span>
                  <div style={{ fontSize: 'var(--text-sm)', marginTop: '2px' }}>
                    <a
                      href={`https://doi.org/${manuscript.publication.doi}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ color: '#0B1B3A', fontFamily: 'monospace', fontWeight: 600, textDecoration: 'underline' }}
                    >
                      {manuscript.publication.doi}
                    </a>
                  </div>
                </div>
              )}
              {manuscript.publication?.doi && (
                <div>
                  <span style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>Crossref Status</span>
                  <div style={{ marginTop: '2px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span style={{
                      fontSize: '0.7rem',
                      fontWeight: 700,
                      textTransform: 'uppercase',
                      padding: '2px 8px',
                      borderRadius: '4px',
                      background: manuscript.publication.doi_status === 'registered' || manuscript.publication.doi_status === 'test_success' ? '#EAF7F0' : manuscript.publication.doi_status === 'failed' ? '#FEF2F2' : '#F1F5F9',
                      color: manuscript.publication.doi_status === 'registered' || manuscript.publication.doi_status === 'test_success' ? '#1A7F4B' : manuscript.publication.doi_status === 'failed' ? '#B91C1C' : '#475569',
                      border: `1px solid ${manuscript.publication.doi_status === 'registered' || manuscript.publication.doi_status === 'test_success' ? '#A7F3D0' : manuscript.publication.doi_status === 'failed' ? '#FECACA' : '#CBD5E1'}`,
                    }}>
                      {manuscript.publication.doi_status === 'test_success' ? 'Test Verified' : (manuscript.publication.doi_status || 'Reserved')}
                    </span>
                    <span style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)', fontStyle: 'italic' }}>
                      ({manuscript.publication.doi_environment || 'test'} mode)
                    </span>
                  </div>
                </div>
              )}
            </div>

            {manuscript.publication?.doi_error && (
              <div style={{ background: '#FEF2F2', border: '1px solid #FECACA', color: '#991B1B', padding: '10px 12px', borderRadius: '4px', fontSize: 'var(--text-xs)', marginBottom: '12px' }}>
                <strong>DOI Registration Error:</strong> {manuscript.publication.doi_error}
              </div>
            )}

            {retryDoiError && (
              <div style={{ background: '#FEF2F2', border: '1px solid #FECACA', color: '#991B1B', padding: '10px 12px', borderRadius: '4px', fontSize: 'var(--text-xs)', marginBottom: '12px' }}>
                <strong>DOI Retry Error:</strong> {retryDoiError}
              </div>
            )}

            {manuscript.publication?.document_error && (
              <div style={{ background: '#FEF2F2', border: '1px solid #FECACA', color: '#991B1B', padding: '10px 12px', borderRadius: '4px', fontSize: 'var(--text-xs)', marginBottom: '12px' }}>
                <strong>Error:</strong> {manuscript.publication.document_error}
              </div>
            )}

            {reprocessDocError && (
              <div style={{ background: '#FEF2F2', border: '1px solid #FECACA', color: '#991B1B', padding: '10px 12px', borderRadius: '4px', fontSize: 'var(--text-xs)', marginBottom: '12px' }}>
                <strong>Retry Error:</strong> {reprocessDocError}
              </div>
            )}

            <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
              {manuscript.publication?.document_download_url && (
                <a
                  href={manuscript.publication.document_download_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    background: '#0B1B3A',
                    color: '#FFFFFF',
                    border: '1px solid #C4A24C',
                    borderRadius: 'var(--radius-sm)',
                    padding: '6px 14px',
                    fontSize: 'var(--text-sm)',
                    fontWeight: 600,
                    textDecoration: 'none',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                  }}
                >
                  <i className="fas fa-file-pdf" style={{ color: '#D9A94A' }} /> Download Official Branded PDF
                </a>
              )}
              {manuscript.publication?.document_view_url && (
                <a
                  href={manuscript.publication.document_view_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    background: '#FFFFFF',
                    color: 'var(--color-ink-navy)',
                    border: '1px solid var(--color-rule-grey)',
                    borderRadius: 'var(--radius-sm)',
                    padding: '6px 14px',
                    fontSize: 'var(--text-sm)',
                    fontWeight: 600,
                    textDecoration: 'none',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                  }}
                >
                  <i className="fas fa-eye" /> View in Browser
                </a>
              )}
              <Button
                variant="secondary"
                size="sm"
                loading={reprocessingDoc}
                onClick={handleReprocessDoc}
              >
                <i className="fas fa-rotate" style={{ marginRight: '6px' }} />
                {manuscript.publication?.document_status === 'failed' ? 'Retry PDF Generation' : 'Regenerate Branded PDF'}
              </Button>

              {manuscript.publication?.doi_status === 'failed' && (
                <Button
                  variant="secondary"
                  size="sm"
                  loading={retryingDoi}
                  onClick={handleRetryDoi}
                >
                  <i className="fas fa-cloud-arrow-up" style={{ marginRight: '6px' }} />
                  Retry DOI Registration
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

      {manuscript.files && manuscript.files.length > 0 && (
        <div style={styles.section}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px', flexWrap: 'wrap', gap: '8px' }}>
            <h2 style={{ ...styles.sectionTitle, margin: 0 }}>
              Manuscript Files ({manuscript.files.length})
            </h2>
            <span style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)' }}>
              All uploaded versions &amp; revision files
            </span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            {manuscript.files.map((file) => {
              const info = getFileVersionInfo(file, manuscript)
              const isLatest = info.isLatest
              return (
                <div
                  key={file.id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    padding: 'clamp(12px, 2vw, 16px)',
                    border: '1px solid var(--color-rule-grey)',
                    borderRadius: 'var(--radius-md)',
                    background: isLatest && info.label.includes('Revision') ? '#FAF7FF' : 'var(--color-surface)',
                    gap: '12px 16px',
                    flexWrap: 'wrap',
                    boxSizing: 'border-box',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: '12px', minWidth: 0, flex: '1 1 240px' }}>
                    <div
                      style={{
                        width: '36px',
                        height: '36px',
                        borderRadius: '8px',
                        background: info.badgeBg,
                        color: info.badgeColor,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: '15px',
                        flexShrink: 0,
                        marginTop: '2px',
                      }}
                    >
                      <i className={`fas ${info.icon}`} />
                    </div>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginBottom: '6px' }}>
                        <span
                          style={{
                            fontSize: '11px',
                            fontWeight: 700,
                            padding: '2px 8px',
                            borderRadius: '4px',
                            background: info.badgeBg,
                            color: info.badgeColor,
                            letterSpacing: '0.02em',
                            display: 'inline-flex',
                            alignItems: 'center',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {info.label}
                        </span>
                        {isLatest && (
                          <span
                            style={{
                              fontSize: '11px',
                              fontWeight: 700,
                              padding: '2px 8px',
                              borderRadius: '4px',
                              background: '#E8F5EC',
                              color: '#2B7A4B',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            <i className="fas fa-check" style={{ fontSize: '9px' }} /> Latest Version
                          </span>
                        )}
                        {file.file_type === 'published_manuscript' ? (
                          <span
                            style={{
                              fontSize: '11px',
                              fontWeight: 700,
                              padding: '2px 8px',
                              borderRadius: '4px',
                              background: '#0B1B3A',
                              color: '#D9A94A',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            <i className="fas fa-file-pdf" /> Official Published PDF
                          </span>
                        ) : file.file_type === 'main_manuscript' || file.file_type === 'manuscript' ? (
                          <span
                            style={{
                              fontSize: '11px',
                              fontWeight: 600,
                              padding: '2px 6px',
                              borderRadius: '4px',
                              background: '#F1F5F9',
                              color: '#475569',
                              display: 'inline-flex',
                              alignItems: 'center',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            Main Manuscript
                          </span>
                        ) : (
                          <span
                            style={{
                              fontSize: '11px',
                              fontWeight: 600,
                              padding: '2px 6px',
                              borderRadius: '4px',
                              background: '#FEF3C7',
                              color: '#92400E',
                              textTransform: 'capitalize',
                              display: 'inline-flex',
                              alignItems: 'center',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {file.file_type ? file.file_type.replace(/_/g, ' ') : 'Supplementary File'}
                          </span>
                        )}
                      </div>
                      <div
                        style={{
                          fontWeight: 600,
                          fontSize: 'var(--text-sm)',
                          color: 'var(--color-ink-black)',
                          wordBreak: 'break-word',
                          overflowWrap: 'anywhere',
                          lineHeight: 1.4,
                        }}
                      >
                        {file.original_filename || file.file_type}
                      </div>
                      <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)', marginTop: '4px', lineHeight: 1.4 }}>
                        {file.file_size_bytes ? `${(file.file_size_bytes / 1024 / 1024).toFixed(2)} MB` : '—'}
                        {file.uploaded_at && ` · Uploaded ${formatDate(file.uploaded_at)}`}
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', flex: '0 1 auto' }}>
                    <Button variant="secondary" size="sm" onClick={() => openFile(file.id, 'view_url')}>
                      <i className="fas fa-eye" style={{ marginRight: '6px' }} /> View
                    </Button>
                    <Button variant="primary" size="sm" onClick={() => openFile(file.id, 'download_url')}>
                      <i className="fas fa-download" style={{ marginRight: '6px' }} /> Download
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
          {fileError && <p style={{ marginTop: '12px', color: 'var(--color-danger)', fontSize: 'var(--text-sm)' }}>{fileError}</p>}
        </div>
      )}

      {manuscript.revisions && manuscript.revisions.length > 0 && (
        <div style={styles.section}>
          <h2 style={styles.sectionTitle}>Revision History &amp; Responses</h2>
          {manuscript.revisions.map((rev) => (
            <div
              key={rev.id}
              style={{
                border: '1px solid var(--color-rule-grey)',
                borderRadius: 'var(--radius-md)',
                padding: '18px',
                marginBottom: '16px',
                background: rev.response_status === 'submitted' ? '#F8FAFC' : '#FFFDF5',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 700, fontSize: 'var(--text-base)', color: 'var(--color-ink-navy)' }}>
                    Round {rev.round_number}
                  </span>
                  <StatusBadge status={rev.request_type === 'major' ? 'major_revision' : 'minor_revision'} />
                  {rev.response_status === 'submitted' ? (
                    <span style={{ fontSize: '11px', fontWeight: 600, padding: '2px 8px', borderRadius: '4px', background: '#E8F5EC', color: '#2B7A4B' }}>
                      <i className="fas fa-check-circle" style={{ marginRight: '4px' }} />
                      Resubmitted {formatDate(rev.response_submitted_at)}
                    </span>
                  ) : (
                    <span style={{ fontSize: '11px', fontWeight: 600, padding: '2px 8px', borderRadius: '4px', background: '#FEF7E8', color: '#C48B1E' }}>
                      <i className="fas fa-clock" style={{ marginRight: '4px' }} />
                      Awaiting Author Response
                    </span>
                  )}
                </div>
                {rev.due_at && (
                  <span style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)' }}>
                    Due: {formatDate(rev.due_at)}
                  </span>
                )}
              </div>

              {rev.instructions && (
                <div style={{ marginBottom: '12px' }}>
                  <div style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: '4px', textTransform: 'uppercase' }}>
                    Editor Instructions
                  </div>
                  <div style={{ fontSize: 'var(--text-sm)', color: 'var(--color-ink-black)', lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>
                    {rev.instructions}
                  </div>
                </div>
              )}

              {rev.cover_letter && (
                <div style={{ marginBottom: '12px', padding: '12px', background: 'var(--color-surface)', borderRadius: '6px', border: '1px solid var(--color-rule-grey)' }}>
                  <div style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: '4px', textTransform: 'uppercase' }}>
                    Author Cover Letter
                  </div>
                  <div style={{ fontSize: 'var(--text-sm)', color: 'var(--color-ink-black)', lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>
                    {rev.cover_letter}
                  </div>
                </div>
              )}

              {rev.response_summary && (
                <div style={{ marginBottom: '12px', padding: '12px', background: 'var(--color-surface)', borderRadius: '6px', border: '1px solid var(--color-rule-grey)' }}>
                  <div style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: '4px', textTransform: 'uppercase' }}>
                    Author Response Summary
                  </div>
                  <div style={{ fontSize: 'var(--text-sm)', color: 'var(--color-ink-black)', lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>
                    {rev.response_summary}
                  </div>
                </div>
              )}

              {rev.reviewer_responses && rev.reviewer_responses.length > 0 && (
                <div style={{ marginTop: '12px' }}>
                  <div style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: '6px', textTransform: 'uppercase' }}>
                    Point-by-Point Author Responses ({rev.reviewer_responses.length})
                  </div>
                  {rev.reviewer_responses.map((resp, idx) => (
                    <div key={resp.id || idx} style={{ padding: '10px 12px', background: 'var(--color-surface)', borderRadius: '6px', border: '1px solid var(--color-rule-grey)', marginBottom: '6px', fontSize: 'var(--text-sm)' }}>
                      <div style={{ fontWeight: 600, color: 'var(--color-ink-navy)', marginBottom: '4px' }}>
                        Response to Reviewer {idx + 1}
                      </div>
                      <div style={{ color: 'var(--color-ink-black)', lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>
                        {resp.author_response}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <div style={styles.section}>
        <h2 style={styles.sectionTitle}>Reviewers &amp; Deadlines</h2>
        <div style={{ display: 'flex', gap: '12px', marginBottom: '16px' }}>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => navigate(`/editor/manuscripts/${id}/invite`)}
          >
            Invite Reviewers
          </Button>
        </div>
        <Table
          columns={reviewerColumns}
          data={assignments}
          emptyMessage="No reviewers assigned yet."
        />
      </div>

      {manuscript.reviews && manuscript.reviews.length > 0 && (
        <div style={styles.section}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '8px' }}>
            <h2 style={{ ...styles.sectionTitle, margin: 0 }}>Submitted Reviews &amp; Scores</h2>
            {manuscript.current_status !== 'accepted' && manuscript.current_status !== 'rejected' && manuscript.current_status !== 'published' && (
              <Button
                variant="primary"
                size="sm"
                onClick={() => navigate(`/editor/manuscripts/${id}/decision`)}
              >
                Make Decision →
              </Button>
            )}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))', gap: '16px' }}>
            {manuscript.reviews.map((review, idx) => {
              const scores = (typeof review.scores === 'object' && review.scores)
                || (typeof review.score === 'object' && review.score)
                || (() => {
                  try { return JSON.parse(review.scores || review.score) } catch { return null }
                })()
              const scoreEntries = scores
                ? Object.entries(scores).filter(([_, val]) => val !== null && val !== undefined && val !== '')
                : []

              return (
                <div
                  key={review.id || idx}
                  style={{
                    border: '1px solid var(--color-rule-grey)',
                    borderRadius: 'var(--radius-md)',
                    padding: '16px',
                    background: 'var(--color-surface)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '8px' }}>
                    <div>
                      <div style={{ fontWeight: 600, color: 'var(--color-ink-navy)', fontSize: '0.9375rem' }}>
                        {review.reviewer_name ? review.reviewer_name : `Reviewer ${idx + 1}`}
                      </div>
                      {review.round_number && (
                        <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: '2px' }}>
                          Round {review.round_number}
                        </div>
                      )}
                    </div>
                    {review.submitted_at && (
                      <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                        {formatDate(review.submitted_at)}
                      </span>
                    )}
                  </div>

                  {review.recommendation && (
                    <div style={{ marginBottom: '12px' }}>
                      <StatusBadge status={review.recommendation} />
                    </div>
                  )}

                  {scoreEntries.length > 0 && (
                    <div
                      style={{
                        background: 'rgba(196, 162, 76, 0.08)',
                        border: '1px solid rgba(196, 162, 76, 0.25)',
                        padding: '10px 12px',
                        borderRadius: '4px',
                        marginBottom: '12px',
                      }}
                    >
                      <div style={{ fontSize: '0.75rem', fontWeight: 600, color: '#8A6D1C', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '6px' }}>
                        Reviewer Scores
                      </div>
                      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                        {scoreEntries.map(([key, val]) => (
                          <div
                            key={key}
                            style={{
                              background: '#FFFFFF',
                              padding: '4px 8px',
                              borderRadius: '4px',
                              border: '1px solid #E6D9B8',
                              fontSize: '0.8125rem',
                              display: 'flex',
                              alignItems: 'center',
                              gap: '6px',
                            }}
                          >
                            <span style={{ color: 'var(--color-text-muted)', textTransform: 'capitalize' }}>{key}:</span>
                            <strong style={{ color: '#8A6D1C' }}>{val}</strong>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {review.public_comments && (
                    <div style={{ marginTop: '10px', fontSize: '0.8125rem' }}>
                      <span style={{ fontWeight: 600, color: 'var(--color-ink-navy)', display: 'block', marginBottom: '2px' }}>
                        Public Comments:
                      </span>
                      <div style={{ color: 'var(--color-ink-black)', whiteSpace: 'pre-wrap', lineHeight: 1.5 }}>
                        {review.public_comments}
                      </div>
                    </div>
                  )}

                  {review.confidential_comments && (
                    <div
                      style={{
                        marginTop: '10px',
                        padding: '8px 10px',
                        background: '#FFFBEB',
                        border: '1px solid #FDE68A',
                        borderRadius: '4px',
                        fontSize: '0.8125rem',
                      }}
                    >
                      <span style={{ fontWeight: 600, color: '#92400E', display: 'block', marginBottom: '2px' }}>
                        Confidential Comments (Editor Only):
                      </span>
                      <div style={{ color: '#78350F', whiteSpace: 'pre-wrap', lineHeight: 1.5 }}>
                        {review.confidential_comments}
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}

      <div style={styles.section}>
        <h2 style={styles.sectionTitle}>Extension Requests</h2>
        {extensions.length === 0 ? (
          <p style={{ color: 'var(--color-text-muted)', fontSize: 'var(--text-sm)' }}>
            No extension requests for this manuscript.
          </p>
        ) : (
          extensions.map((ext) => {
            const pending = ext.status === 'pending'
            return (
              <div
                key={ext.id}
                style={{
                  border: '1px solid var(--color-rule-grey)',
                  borderRadius: 'var(--radius-md)',
                  padding: '16px',
                  marginBottom: '12px',
                  background: pending ? '#FFF7ED' : 'transparent',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'flex-start',
                    gap: '16px',
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600, color: 'var(--color-ink-navy)' }}>
                      {ext.reviewer_name}
                      {pending && (
                        <StatusBadge
                          status="pending"
                          style={{ marginLeft: '8px' }}
                        />
                      )}
                    </div>
                    <div style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)', marginTop: '4px' }}>
                      Requests extension to{' '}
                      <strong style={{ color: 'var(--color-ink-black)' }}>
                        {formatDate(ext.requested_until)}
                      </strong>
                      {ext.current_due_at && (
                        <>
                          {' '} (current deadline:{' '}
                          {formatDate(ext.current_due_at)}
                          {')'}
                        </>
                      )}
                    </div>
                    {ext.reason && (
                      <div style={{ fontSize: '0.875rem', color: 'var(--color-ink-black)', marginTop: '8px' }}>
                        {ext.reason}
                      </div>
                    )}
                  </div>
                  {pending && (
                    <div style={{ display: 'flex', gap: '8px', whiteSpace: 'nowrap' }}>
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => handleExtensionDecision(ext.id, true)}
                      >
                        Approve
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        onClick={() => handleExtensionDecision(ext.id, false)}
                      >
                        Reject
                      </Button>
                    </div>
                  )}
                  {!pending && (
                    <div style={{ whiteSpace: 'nowrap' }}>
                      <StatusBadge status={ext.status === 'approved' ? 'accepted' : 'declined'} />
                    </div>
                  )}
                </div>
              </div>
            )
          })
        )}
      </div>

      {publishModal && (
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
          onClick={() => { if (!publishing) setPublishModal(false) }}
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
            <p style={{ color: 'var(--color-text-muted)', fontSize: 'var(--text-sm)', margin: '0 0 18px' }}>
              {manuscript.title || 'This manuscript'}
            </p>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '12px' }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <span style={styles.metaLabel}>Volume</span>
                <input
                  type="number"
                  min="1"
                  value={publishForm.volume}
                  onChange={(e) => setPublishForm({ ...publishForm, volume: e.target.value })}
                  placeholder="e.g. 1"
                  style={publishInputStyle}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <span style={styles.metaLabel}>Issue</span>
                <input
                  type="number"
                  min="1"
                  value={publishForm.issue}
                  onChange={(e) => setPublishForm({ ...publishForm, issue: e.target.value })}
                  placeholder="e.g. 1"
                  style={publishInputStyle}
                />
              </label>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '12px' }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <span style={styles.metaLabel}>Published Month (From)</span>
                <select
                  value={publishForm.published_month_from}
                  onChange={(e) => setPublishForm({ ...publishForm, published_month_from: e.target.value })}
                  style={publishInputStyle}
                >
                  {PUBLICATION_MONTHS.map((month) => (
                    <option key={month} value={month}>{month}</option>
                  ))}
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <span style={styles.metaLabel}>Published Month (To)</span>
                <select
                  value={publishForm.published_month_to}
                  onChange={(e) => setPublishForm({ ...publishForm, published_month_to: e.target.value })}
                  style={publishInputStyle}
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
              <strong>Automated DOI:</strong> Suffix (e.g. <code>IJIDCR_00001</code>) and Crossref deposit are assigned automatically upon publication.
            </div>

            <p style={{ color: 'var(--color-text-muted)', fontSize: 'var(--text-xs)', margin: '0 0 18px', lineHeight: 1.5 }}>
              Publishing creates the official record of publication and a Certificate of Publication
              for each author (Article No. is reused from the manuscript).
            </p>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <Button variant="secondary" size="sm" disabled={publishing} onClick={() => setPublishModal(false)}>
                Cancel
              </Button>
              <Button variant="primary" size="sm" loading={publishing} onClick={handleConfirmPublish}>
                Publish
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
