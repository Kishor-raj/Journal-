import React, { useState, useEffect, useCallback, useMemo } from 'react'
import PageHeader from '../../shared/components/PageHeader'
import Button from '../../shared/components/Button'
import Modal from '../../shared/components/Modal'
import EmptyState from '../../shared/components/EmptyState'
import { formatDate } from '../../shared/utils/formatDate'
import {
  listVolumeBooks,
  getVolumeBookDetails,
  previewVolumeBook,
  saveVolumeBookOrder,
  generateVolumeBook,
  publishVolumeBookVersion,
  retryVolumeBookVersion,
  getVolumeBookVersion,
} from '../../services/volumeBookService'

const STATUS_STYLE = {
  draft: { bg: '#F8FAFC', color: '#475569', border: '#CBD5E1', label: 'Draft' },
  generating: { bg: '#EFF6FF', color: '#1D4ED8', border: '#BFDBFE', label: 'Generating' },
  ready: { bg: '#FEF9C3', color: '#854D0E', border: '#FDE047', label: 'Ready (Private)' },
  published: { bg: '#EAF7F0', color: '#166534', border: '#A7F3D0', label: 'Published' },
  failed: { bg: '#FEF2F2', color: '#B91C1C', border: '#FECACA', label: 'Failed' },
  superseded: { bg: '#F3F4F6', color: '#6B7280', border: '#D1D5DB', label: 'Superseded' },
}

const SYNC_STYLE = {
  not_started: { bg: '#F8FAFC', color: '#475569', border: '#CBD5E1', label: 'Not Synced' },
  syncing: { bg: '#EFF6FF', color: '#1D4ED8', border: '#BFDBFE', label: 'Updating Article PDFs' },
  completed: { bg: '#EAF7F0', color: '#166534', border: '#A7F3D0', label: 'All Article PDFs Updated' },
  partial: { bg: '#FFF7ED', color: '#C2410C', border: '#FED7AA', label: 'Partial Sync (Retry Needed)' },
  failed: { bg: '#FEF2F2', color: '#B91C1C', border: '#FECACA', label: 'Article Sync Failed' },
}

function StatusPill({ map, value }) {
  const cfg = map[value] || { bg: '#F8FAFC', color: '#475569', border: '#CBD5E1', label: value || 'Unknown' }
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        padding: '3px 9px',
        borderRadius: '9999px',
        fontSize: '0.72rem',
        fontWeight: 700,
        textTransform: 'uppercase',
        letterSpacing: '0.04em',
        background: cfg.bg,
        color: cfg.color,
        border: `1px solid ${cfg.border}`,
        whiteSpace: 'nowrap',
      }}
    >
      {cfg.label}
    </span>
  )
}

const styles = {
  page: {
    fontFamily: 'var(--font-body)',
    padding: 'clamp(16px, 3vw, 40px)',
    maxWidth: '1280px',
    margin: '0 auto',
    boxSizing: 'border-box',
  },
  alert: (type) => ({
    padding: '12px 16px',
    borderRadius: 'var(--radius-sm)',
    background: type === 'error' ? '#FEF2F2' : type === 'warning' ? '#FFFBEB' : '#EAF7F0',
    border: `1px solid ${type === 'error' ? '#FECACA' : type === 'warning' ? '#FDE68A' : '#A7F3D0'}`,
    color: type === 'error' ? '#991B1B' : type === 'warning' ? '#92400E' : '#166534',
    fontSize: 'var(--text-sm)',
    marginBottom: '16px',
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '12px',
  }),
  sectionCard: {
    background: 'var(--color-surface)',
    border: '1px solid var(--color-rule-grey)',
    borderRadius: 'var(--radius-md)',
    padding: '20px',
    marginBottom: '20px',
  },
  yearHeader: {
    fontFamily: 'var(--font-heading)',
    fontSize: '1.1rem',
    fontWeight: 700,
    color: 'var(--color-ink-navy)',
    margin: '16px 0 10px',
    borderBottom: '1px solid var(--color-rule-grey)',
    paddingBottom: '6px',
  },
  volumesGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))',
    gap: '14px',
  },
  volumeCard: (active) => ({
    background: active ? '#FFFDF5' : 'var(--color-surface)',
    border: active ? '2px solid #C4A24C' : '1px solid var(--color-rule-grey)',
    borderRadius: 'var(--radius-md)',
    padding: '16px',
    cursor: 'pointer',
    textAlign: 'left',
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
    transition: 'border-color 150ms ease, box-shadow 150ms ease',
  }),
  metaGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
    gap: '12px',
    background: '#F8F9FB',
    border: '1px solid #EAECEF',
    borderRadius: 'var(--radius-sm)',
    padding: '14px',
    marginBottom: '16px',
  },
  metaLabel: {
    fontSize: '0.68rem',
    fontWeight: 700,
    textTransform: 'uppercase',
    letterSpacing: '0.06em',
    color: 'var(--color-text-muted)',
    marginBottom: '3px',
  },
  metaVal: {
    fontSize: '0.9rem',
    fontWeight: 600,
    color: 'var(--color-ink-navy)',
  },
  tableWrap: {
    overflowX: 'auto',
    border: '1px solid var(--color-rule-grey)',
    borderRadius: 'var(--radius-sm)',
  },
  table: {
    width: '100%',
    borderCollapse: 'collapse',
    fontSize: '0.84rem',
  },
  th: {
    textAlign: 'left',
    padding: '10px 12px',
    background: '#F8F9FB',
    borderBottom: '1px solid var(--color-rule-grey)',
    fontSize: '0.72rem',
    textTransform: 'uppercase',
    letterSpacing: '0.05em',
    color: 'var(--color-text-muted)',
    fontWeight: 700,
    whiteSpace: 'nowrap',
  },
  td: {
    padding: '10px 12px',
    borderBottom: '1px solid #EFECE6',
    verticalAlign: 'top',
  },
  actionBar: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '10px',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: '16px',
    marginBottom: '16px',
  },
  btnGroup: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '10px',
    alignItems: 'center',
  },
  linkBtn: (primary = false) => ({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    padding: '8px 14px',
    borderRadius: '6px',
    fontSize: '0.82rem',
    fontWeight: 600,
    textDecoration: 'none',
    background: primary ? '#0B1B3A' : '#FFFFFF',
    color: primary ? '#FFFFFF' : '#0B1B3A',
    border: '1px solid #0B1B3A',
  }),
  iconBtn: (disabled) => ({
    padding: '4px 8px',
    border: '1px solid var(--color-rule-grey)',
    borderRadius: '4px',
    background: disabled ? '#F1F5F9' : '#FFFFFF',
    color: disabled ? '#94A3B8' : '#0B1B3A',
    cursor: disabled ? 'not-allowed' : 'pointer',
    fontSize: '0.78rem',
  }),
}

function getSafeErrorMessage(err, fallback = 'Action failed. Please check the diagnostics and try again.') {
  const msg = err?.data?.error || err?.message || fallback
  return String(msg).split('\n')[0].slice(0, 300)
}

export default function VolumeBooks() {
  const [volumes, setVolumes] = useState([])
  const [loadingList, setLoadingList] = useState(true)
  const [selectedKey, setSelectedKey] = useState(null) // `${year}-${volume}`
  const [details, setDetails] = useState(null)
  const [loadingDetails, setLoadingDetails] = useState(false)
  const [orderedIds, setOrderedIds] = useState([])
  const [orderDirty, setOrderDirty] = useState(false)
  const [busyAction, setBusyAction] = useState('')
  const [banner, setBanner] = useState(null) // { type: 'success'|'error'|'warning', message }
  const [confirmModal, setConfirmModal] = useState(null) // { type: 'publish'|'rebuild', version? }
  const [versionDiagnostic, setVersionDiagnostic] = useState(null)

  const loadVolumes = useCallback(async (keepSelection = true) => {
    setLoadingList(true)
    try {
      const list = await listVolumeBooks()
      const items = Array.isArray(list) ? list : []
      setVolumes(items)
      if (items.length > 0 && (!keepSelection || !selectedKey)) {
        setSelectedKey(`${items[0].publication_year}-${items[0].volume}`)
      }
    } catch (err) {
      setBanner({ type: 'error', message: getSafeErrorMessage(err, 'Failed to load volumes.') })
    } finally {
      setLoadingList(false)
    }
  }, [selectedKey])

  useEffect(() => {
    loadVolumes(false)
  }, [])

  const selectedPair = useMemo(() => {
    if (!selectedKey) return null
    const [y, v] = selectedKey.split('-').map((n) => parseInt(n, 10))
    return Number.isInteger(y) && Number.isInteger(v) ? { year: y, volume: v } : null
  }, [selectedKey])

  const loadSelectedDetails = useCallback(async () => {
    if (!selectedPair) {
      setDetails(null)
      return
    }
    setLoadingDetails(true)
    try {
      const data = await getVolumeBookDetails(selectedPair.year, selectedPair.volume)
      setDetails(data)
      setOrderedIds((data.articles || []).map((a) => a.manuscript_id))
      setOrderDirty(false)
    } catch (err) {
      setBanner({ type: 'error', message: getSafeErrorMessage(err, 'Failed to load volume details.') })
    } finally {
      setLoadingDetails(false)
    }
  }, [selectedPair])

  useEffect(() => {
    loadSelectedDetails()
  }, [loadSelectedDetails])

  const volumesByYear = useMemo(() => {
    const groups = new Map()
    for (const v of volumes) {
      if (!groups.has(v.publication_year)) groups.set(v.publication_year, [])
      groups.get(v.publication_year).push(v)
    }
    return [...groups.entries()].sort((a, b) => b[0] - a[0])
  }, [volumes])

  const handleMoveArticle = (index, direction) => {
    const nextIdx = index + direction
    if (!details || nextIdx < 0 || nextIdx >= orderedIds.length) return
    const nextOrder = [...orderedIds]
    const [moved] = nextOrder.splice(index, 1)
    nextOrder.splice(nextIdx, 0, moved)
    setOrderedIds(nextOrder)
    setOrderDirty(true)
  }

  const handlePreviewOrder = async (saveFirst = false) => {
    if (!selectedPair) return
    setBusyAction(saveFirst ? 'saving_order' : 'previewing')
    setBanner(null)
    try {
      if (saveFirst) {
        await saveVolumeBookOrder(selectedPair.year, selectedPair.volume, orderedIds)
      }
      const preview = await previewVolumeBook(selectedPair.year, selectedPair.volume, orderedIds)
      setDetails((prev) => ({ ...(prev || {}), ...preview }))
      if (Array.isArray(preview.articles) && preview.articles.length !== orderedIds.length) {
        setOrderedIds(preview.articles.map((a) => a.manuscript_id))
      }
      if (saveFirst) setOrderDirty(false)
      setBanner({
        type: 'success',
        message: saveFirst
          ? 'Draft article order saved and pagination ranges recalculated.'
          : 'Pagination preview recalculated from actual article PDF page counts.',
      })
    } catch (err) {
      setBanner({ type: 'error', message: getSafeErrorMessage(err, 'Failed to update preview.') })
    } finally {
      setBusyAction('')
    }
  }

  const handleGenerate = async () => {
    if (!selectedPair) return
    setBusyAction('generating')
    setBanner(null)
    setConfirmModal(null)
    try {
      const res = await generateVolumeBook(selectedPair.year, selectedPair.volume, orderedIds)
      setBanner({
        type: 'success',
        message: `Generated Volume ${selectedPair.volume} (${selectedPair.year}) v${res.volume_book.version} in Ready (Private) state. Review the PDF before releasing publicly.`,
      })
      await Promise.all([loadVolumes(true), loadSelectedDetails()])
    } catch (err) {
      setBanner({ type: 'error', message: getSafeErrorMessage(err, 'Volume book generation failed.') })
      await Promise.all([loadVolumes(true), loadSelectedDetails()])
    } finally {
      setBusyAction('')
    }
  }

  const handlePublish = async (versionId) => {
    setBusyAction('publishing')
    setBanner(null)
    setConfirmModal(null)
    try {
      const res = await publishVolumeBookVersion(versionId)
      const sync = res?.sync_summary
      if (sync && sync.failed > 0) {
        setBanner({
          type: 'warning',
          message: `Volume book v${res.volume_book.version} is now published, but ${sync.failed} of ${sync.total} standalone article PDFs failed pagination regeneration. Use Retry Sync to complete them.`,
        })
      } else {
        setBanner({
          type: 'success',
          message: `Volume book v${res.volume_book.version} is now publicly released and all ${sync?.total || 0} standalone article PDFs carry updated Volume Pagination.`,
        })
      }
      await Promise.all([loadVolumes(true), loadSelectedDetails()])
    } catch (err) {
      setBanner({ type: 'error', message: getSafeErrorMessage(err, 'Failed to publish volume book.') })
    } finally {
      setBusyAction('')
    }
  }

  const handleRetry = async (versionId, forceAll = false) => {
    setBusyAction('retrying')
    setBanner(null)
    try {
      const res = await retryVolumeBookVersion(versionId, forceAll)
      if (res?.sync_summary) {
        const s = res.sync_summary
        setBanner({
          type: s.failed > 0 ? 'warning' : 'success',
          message:
            s.failed > 0
              ? `Retry finished: ${s.updated}/${s.total} standalone article PDFs updated; ${s.failed} still failed.`
              : `All ${s.total} standalone article PDFs are now synchronized with Volume Pagination.`,
        })
      } else if (res?.volume_book) {
        setBanner({
          type: 'success',
          message: `Rebuild succeeded: Volume ${res.volume_book.volume} (${res.volume_book.publication_year}) v${res.volume_book.version} is Ready for review.`,
        })
      }
      await Promise.all([loadVolumes(true), loadSelectedDetails()])
    } catch (err) {
      setBanner({ type: 'error', message: getSafeErrorMessage(err, 'Retry failed.') })
    } finally {
      setBusyAction('')
    }
  }

  const handleInspectVersion = async (versionId) => {
    try {
      const v = await getVolumeBookVersion(versionId)
      setVersionDiagnostic(v)
    } catch (err) {
      setBanner({ type: 'error', message: getSafeErrorMessage(err, 'Failed to load version diagnostics.') })
    }
  }

  const orderedPreviewArticles = useMemo(() => {
    if (!details?.articles) return []
    const byId = new Map(details.articles.map((a) => [String(a.manuscript_id), a]))
    const list = orderedIds.map((id) => byId.get(String(id))).filter(Boolean)
    return list.length === details.articles.length ? list : details.articles
  }, [details, orderedIds])

  const readyVersion = useMemo(
    () => (details?.versions || []).find((v) => v.status === 'ready') || null,
    [details]
  )
  const currentPublishedVersion = details?.current_version || null
  const latestVersion = details?.latest_version || null

  return (
    <div style={styles.page}>
      <PageHeader
        title="Volume Books & Volume Pagination"
        subtitle="Compile complete volume PDFs with Table of Contents, preview continuous page ranges from actual PDFs, and release Volume Pagination to standalone articles."
        action={
          <Button variant="secondary" onClick={() => { loadVolumes(true); loadSelectedDetails() }} disabled={Boolean(busyAction)}>
            <i className="fas fa-rotate" style={{ marginRight: '6px' }} />
            Refresh
          </Button>
        }
      />

      {banner && (
        <div style={styles.alert(banner.type)} role="alert">
          <span>{banner.message}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            aria-label="Dismiss message"
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit', fontWeight: 700 }}
          >
            ✕
          </button>
        </div>
      )}

      {/* Volume Selector Grouped by Year */}
      <div style={styles.sectionCard}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
          <h2 style={{ margin: 0, fontSize: '1rem', fontFamily: 'var(--font-heading)', color: 'var(--color-ink-navy)' }}>
            Journal Volumes
          </h2>
          <span style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
            {volumes.length} volume{volumes.length === 1 ? '' : 's'}
          </span>
        </div>

        {loadingList ? (
          <div style={{ padding: '20px', color: 'var(--color-text-muted)' }}>Loading volumes…</div>
        ) : volumes.length === 0 ? (
          <EmptyState
            icon="fa-book"
            title="No Published Volumes Yet"
            description="Volumes appear here once at least one manuscript has been published."
          />
        ) : (
          volumesByYear.map(([year, yearVolumes]) => (
            <div key={year}>
              <div style={styles.yearHeader}>Publication Year {year}</div>
              <div style={styles.volumesGrid}>
                {yearVolumes.map((v) => {
                  const key = `${v.publication_year}-${v.volume}`
                  const isActive = selectedKey === key
                  const displayBook = v.current_book || v.latest_book
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setSelectedKey(key)}
                      style={styles.volumeCard(isActive)}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: '8px' }}>
                        <strong style={{ fontSize: '1.05rem', color: 'var(--color-ink-navy)', fontFamily: 'var(--font-heading)' }}>
                          Volume {v.volume} ({v.publication_year})
                        </strong>
                        <StatusPill map={STATUS_STYLE} value={v.status} />
                      </div>

                      <div style={{ fontSize: '0.8rem', color: 'var(--color-ink-black)', display: 'grid', gap: '4px', width: '100%' }}>
                        <div>
                          <strong>Issues:</strong> {v.issues?.length ? v.issues.map((i) => `Issue ${i}`).join(', ') : '—'}
                        </div>
                        <div>
                          <strong>Eligible Articles:</strong> {v.published_article_count}
                          {v.missing_pdf_count > 0 && (
                            <span style={{ color: '#B91C1C', fontWeight: 700, marginLeft: '6px' }}>
                              ({v.missing_pdf_count} missing PDF{v.missing_pdf_count > 1 ? 's' : ''})
                            </span>
                          )}
                        </div>
                        <div>
                          <strong>Article Pages:</strong> {displayBook?.total_article_pages || '—'} ·{' '}
                          <strong>Version:</strong> {displayBook ? `v${displayBook.version}` : 'None'}
                        </div>
                        {displayBook?.generated_at && (
                          <div style={{ color: 'var(--color-text-muted)' }}>
                            Generated: {formatDate(displayBook.generated_at)}
                          </div>
                        )}
                        {v.current_book?.published_at && (
                          <div style={{ color: '#166534' }}>
                            Released: {formatDate(v.current_book.published_at)}
                          </div>
                        )}
                      </div>

                      {v.is_stale && (
                        <div style={{ fontSize: '0.75rem', color: '#92400E', background: '#FEF3C7', padding: '4px 8px', borderRadius: '4px', fontWeight: 600 }}>
                          Needs Rebuild — published articles changed since last release
                        </div>
                      )}
                    </button>
                  )
                })}
              </div>
            </div>
          ))
        )}
      </div>

      {/* Selected Volume Workspace */}
      {selectedPair && (
        <div style={styles.sectionCard}>
          {loadingDetails && !details ? (
            <div style={{ padding: '24px', color: 'var(--color-text-muted)' }}>Loading volume workspace…</div>
          ) : details ? (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px', marginBottom: '14px' }}>
                <div>
                  <h2 style={{ margin: '0 0 4px', fontFamily: 'var(--font-heading)', color: 'var(--color-ink-navy)' }}>
                    Volume {details.volume} ({details.publication_year}) Workspace
                  </h2>
                  <div style={{ fontSize: '0.84rem', color: 'var(--color-text-muted)' }}>
                    Review eligible articles, adjust order, preview calculated ranges, generate a private build, and release publicly.
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                  <StatusPill map={STATUS_STYLE} value={details.book_status} />
                  {currentPublishedVersion && (
                    <StatusPill map={SYNC_STYLE} value={currentPublishedVersion.article_pdf_sync_status} />
                  )}
                </div>
              </div>

              {/* Staleness Warning */}
              {details.is_stale && (
                <div style={styles.alert('warning')}>
                  <div>
                    <strong>Published Volume Snapshot Is Stale:</strong>{' '}
                    {(details.stale_reasons || []).join(' ')}{' '}
                    {readyVersion && !readyVersion.is_stale
                      ? `Version v${readyVersion.version} has been rebuilt with updated pagination and is ready to publish.`
                      : 'Rebuild a new version to update the volume book and recalculate ranges safely.'}
                  </div>
                </div>
              )}

              {/* Validation / Missing PDF Blockers */}
              {details.validation_errors?.length > 0 && (
                <div style={styles.alert('error')}>
                  <div>
                    <strong>Generation Blocked — {details.validation_errors.length} Article PDF Issue(s):</strong>
                    <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
                      {details.validation_errors.map((err, i) => (
                        <li key={err.manuscript_id || i}>
                          <strong>{err.submission_number || err.title}:</strong> {err.reason}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}

              {/* Failed Build Diagnostic */}
              {latestVersion?.status === 'failed' && latestVersion.error_message && (
                <div style={styles.alert('error')}>
                  <div>
                    <strong>Latest Build (v{latestVersion.version}) Failed:</strong> {latestVersion.error_message}
                    {readyVersion && !readyVersion.is_stale && (
                      <div style={{ marginTop: '4px', fontSize: '0.82rem' }}>
                        Note: Version v{readyVersion.version} is already built and ready to publish above.
                      </div>
                    )}
                  </div>
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => handleRetry(latestVersion.id)}
                    disabled={Boolean(busyAction)}
                  >
                    {busyAction === 'retrying' ? 'Retrying…' : 'Retry Build'}
                  </Button>
                </div>
              )}

              {/* Summary Metrics */}
              <div style={styles.metaGrid}>
                <div>
                  <div style={styles.metaLabel}>Published Articles</div>
                  <div style={styles.metaVal}>
                    {details.total_articles} / {details.total_published_articles} Ready
                  </div>
                </div>
                <div>
                  <div style={styles.metaLabel}>Front Matter Pages</div>
                  <div style={styles.metaVal}>{details.front_matter_pages || 0} (i–{details.front_matter_pages > 1 ? 'roman' : 'i'})</div>
                </div>
                <div>
                  <div style={styles.metaLabel}>Article Pages</div>
                  <div style={styles.metaVal}>{details.total_article_pages || 0} (1–{details.total_article_pages || 0})</div>
                </div>
                <div>
                  <div style={styles.metaLabel}>Estimated Book Pages</div>
                  <div style={styles.metaVal}>{details.estimated_total_book_pages || 0}</div>
                </div>
                <div>
                  <div style={styles.metaLabel}>Current Public Version</div>
                  <div style={styles.metaVal}>
                    {currentPublishedVersion ? `v${currentPublishedVersion.version} (${formatDate(currentPublishedVersion.published_at)})` : 'Not released'}
                  </div>
                </div>
              </div>

              {/* Action Toolbar (Separates Generate from Publish) */}
              <div style={styles.actionBar}>
                <div style={styles.btnGroup}>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => handlePreviewOrder(false)}
                    disabled={Boolean(busyAction) || orderedIds.length === 0}
                  >
                    {busyAction === 'previewing' ? 'Recalculating…' : 'Preview Ranges & TOC'}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => handlePreviewOrder(true)}
                    disabled={Boolean(busyAction) || !orderDirty || orderedIds.length === 0}
                  >
                    {busyAction === 'saving_order' ? 'Saving Order…' : 'Save Draft Order'}
                  </Button>
                  {!currentPublishedVersion ? (
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={handleGenerate}
                      disabled={Boolean(busyAction) || !details.can_finalize || details.book_status === 'generating'}
                    >
                      {busyAction === 'generating' ? 'Generating PDF…' : 'Generate Volume Book (Private)'}
                    </Button>
                  ) : (
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => setConfirmModal({ type: 'rebuild' })}
                      disabled={Boolean(busyAction) || !details.can_finalize || details.book_status === 'generating'}
                    >
                      {busyAction === 'generating' ? 'Rebuilding…' : 'Rebuild New Version'}
                    </Button>
                  )}

                  {readyVersion && (
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => setConfirmModal({ type: 'publish', version: readyVersion })}
                      disabled={Boolean(busyAction) || Boolean(readyVersion.is_stale)}
                      title={
                        readyVersion.is_stale
                          ? `Version v${readyVersion.version} is stale and must be rebuilt: ${(readyVersion.stale_reasons || []).join(' ')}`
                          : undefined
                      }
                      style={{ background: '#166534', borderColor: '#166534' }}
                    >
                      {busyAction === 'publishing' ? 'Publishing…' : `Publish / Release v${readyVersion.version}`}
                    </Button>
                  )}

                  {currentPublishedVersion && ['partial', 'failed', 'not_started', 'syncing'].includes(currentPublishedVersion.article_pdf_sync_status) && (
                    <Button
                      variant="danger"
                      size="sm"
                      onClick={() => handleRetry(currentPublishedVersion.id)}
                      disabled={Boolean(busyAction)}
                    >
                      {busyAction === 'retrying' ? 'Retrying Sync…' : 'Retry Article PDF Pagination Sync'}
                    </Button>
                  )}
                </div>

                <div style={styles.btnGroup}>
                  {readyVersion?.view_url && (
                    <a href={readyVersion.view_url} target="_blank" rel="noopener noreferrer" style={styles.linkBtn(false)}>
                      <i className="fas fa-eye" /> Preview Ready PDF (v{readyVersion.version})
                    </a>
                  )}
                  {currentPublishedVersion?.download_url && (
                    <a href={currentPublishedVersion.download_url} target="_blank" rel="noopener noreferrer" style={styles.linkBtn(true)}>
                      <i className="fas fa-download" /> Download Public Volume (v{currentPublishedVersion.version})
                    </a>
                  )}
                </div>
              </div>

              {/* Candidate Articles & Calculated TOC Preview Table */}
              <h3 style={{ margin: '18px 0 8px', fontSize: '0.95rem', fontFamily: 'var(--font-heading)', color: 'var(--color-ink-navy)' }}>
                Article Ordering &amp; Calculated Table of Contents Preview
              </h3>
              <div style={styles.tableWrap}>
                <table style={styles.table}>
                  <thead>
                    <tr>
                      <th style={styles.th}>Order</th>
                      <th style={styles.th}>Article ID &amp; Title</th>
                      <th style={styles.th}>Issue</th>
                      <th style={styles.th}>Published</th>
                      <th style={styles.th}>PDF Status</th>
                      <th style={styles.th}>Actual Pages</th>
                      <th style={styles.th}>Volume Pagination</th>
                      <th style={styles.th}>Reorder</th>
                    </tr>
                  </thead>
                  <tbody>
                    {orderedPreviewArticles.map((art, idx) => (
                      <tr key={art.manuscript_id} style={{ background: art.pdf_ready ? '#FFFFFF' : '#FEF2F2' }}>
                        <td style={styles.td}><strong>#{idx + 1}</strong></td>
                        <td style={styles.td}>
                          <div style={{ fontWeight: 700, color: 'var(--color-ink-navy)' }}>{art.title}</div>
                          <div style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', marginTop: '2px' }}>
                            {art.submission_number || art.manuscript_id}
                            {art.doi ? ` · DOI: ${art.doi}` : ''}
                          </div>
                          {art.validation_error && (
                            <div style={{ fontSize: '0.76rem', color: '#B91C1C', marginTop: '4px', fontWeight: 600 }}>
                              Excluded: {art.validation_error}
                            </div>
                          )}
                        </td>
                        <td style={styles.td}>Issue {art.issue}</td>
                        <td style={styles.td}>{art.published_at ? formatDate(art.published_at) : '—'}</td>
                        <td style={styles.td}>
                          <StatusPill
                            map={{
                              ready: { bg: '#EAF7F0', color: '#166534', border: '#A7F3D0', label: 'PDF Ready' },
                              failed: { bg: '#FEF2F2', color: '#B91C1C', border: '#FECACA', label: 'PDF Failed' },
                              pending: { bg: '#FFFBEB', color: '#92400E', border: '#FDE68A', label: 'Pending' },
                              processing: { bg: '#EFF6FF', color: '#1D4ED8', border: '#BFDBFE', label: 'Processing' },
                            }}
                            value={art.pdf_ready ? 'ready' : art.document_status}
                          />
                        </td>
                        <td style={styles.td}>{art.actual_page_count ?? '—'}</td>
                        <td style={styles.td}>
                          {art.volume_pagination_label ? (
                            <strong style={{ color: '#0B1B3A' }}>{art.volume_pagination_label}</strong>
                          ) : (
                            <span style={{ color: 'var(--color-text-muted)' }}>—</span>
                          )}
                        </td>
                        <td style={styles.td}>
                          <div style={{ display: 'flex', gap: '4px' }}>
                            <button
                              type="button"
                              aria-label={`Move ${art.title} up`}
                              disabled={idx === 0 || Boolean(busyAction)}
                              onClick={() => handleMoveArticle(idx, -1)}
                              style={styles.iconBtn(idx === 0 || Boolean(busyAction))}
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              aria-label={`Move ${art.title} down`}
                              disabled={idx === orderedPreviewArticles.length - 1 || Boolean(busyAction)}
                              onClick={() => handleMoveArticle(idx, 1)}
                              style={styles.iconBtn(idx === orderedPreviewArticles.length - 1 || Boolean(busyAction))}
                            >
                              ↓
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Version History & Individual Article PDF Sync Diagnostics */}
              {details.versions?.length > 0 && (
                <div style={{ marginTop: '24px' }}>
                  <h3 style={{ margin: '0 0 8px', fontSize: '0.95rem', fontFamily: 'var(--font-heading)', color: 'var(--color-ink-navy)' }}>
                    Volume Book Versions &amp; Diagnostics
                  </h3>
                  <div style={styles.tableWrap}>
                    <table style={styles.table}>
                      <thead>
                        <tr>
                          <th style={styles.th}>Version</th>
                          <th style={styles.th}>Status</th>
                          <th style={styles.th}>Articles / Pages</th>
                          <th style={styles.th}>Article PDF Sync</th>
                          <th style={styles.th}>Generated</th>
                          <th style={styles.th}>Released</th>
                          <th style={styles.th}>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {details.versions.map((ver) => (
                          <tr key={ver.id}>
                            <td style={styles.td}>
                              <strong>v{ver.version}</strong>
                              {ver.is_current && (
                                <span style={{ marginLeft: '6px', fontSize: '0.7rem', color: '#166534', fontWeight: 700 }}>
                                  (CURRENT)
                                </span>
                              )}
                            </td>
                            <td style={styles.td}><StatusPill map={STATUS_STYLE} value={ver.status} /></td>
                            <td style={styles.td}>
                              {ver.total_articles} articles · {ver.total_article_pages} art. pp. ({ver.total_book_pages} total)
                            </td>
                            <td style={styles.td}>
                              {ver.status === 'published' ? (
                                <StatusPill map={SYNC_STYLE} value={ver.article_pdf_sync_status} />
                              ) : (
                                <span style={{ color: 'var(--color-text-muted)' }}>—</span>
                              )}
                            </td>
                            <td style={styles.td}>{ver.generated_at ? formatDate(ver.generated_at) : '—'}</td>
                            <td style={styles.td}>{ver.published_at ? formatDate(ver.published_at) : '—'}</td>
                            <td style={styles.td}>
                              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                                {ver.view_url && (
                                  <a href={ver.view_url} target="_blank" rel="noopener noreferrer" style={styles.linkBtn(false)}>
                                    View PDF
                                  </a>
                                )}
                                <Button size="sm" variant="secondary" onClick={() => handleInspectVersion(ver.id)}>
                                  Inspect
                                </Button>
                                {ver.status === 'ready' && (
                                  <Button
                                    size="sm"
                                    variant="primary"
                                    onClick={() => setConfirmModal({ type: 'publish', version: ver })}
                                    disabled={Boolean(busyAction) || Boolean(ver.is_stale)}
                                    title={
                                      ver.is_stale
                                        ? `Version v${ver.version} is stale and must be rebuilt: ${(ver.stale_reasons || []).join(' ')}`
                                        : undefined
                                    }
                                  >
                                    Publish
                                  </Button>
                                )}
                                {(ver.status === 'failed' || (ver.status === 'published' && ['partial', 'failed', 'syncing'].includes(ver.article_pdf_sync_status))) && (
                                  <Button
                                    size="sm"
                                    variant="danger"
                                    onClick={() => handleRetry(ver.id)}
                                    disabled={Boolean(busyAction)}
                                  >
                                    Retry
                                  </Button>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          ) : null}
        </div>
      )}

      {/* Confirmation Modal for Publish / Rebuild */}
      <Modal
        isOpen={Boolean(confirmModal)}
        onClose={() => setConfirmModal(null)}
        title={confirmModal?.type === 'publish' ? 'Confirm Public Volume Release' : 'Confirm New Volume Version Rebuild'}
      >
        {confirmModal?.type === 'publish' && confirmModal.version && (
          <div style={{ display: 'grid', gap: '12px', fontSize: '0.9rem' }}>
            <p style={{ margin: 0 }}>
              You are about to release <strong>Volume {details?.volume} ({details?.publication_year}) — Version {confirmModal.version.version}</strong> publicly.
            </p>
            <ul style={{ margin: 0, paddingLeft: '18px', color: 'var(--color-ink-black)', lineHeight: 1.6 }}>
              <li>The combined Volume Book ({confirmModal.version.total_book_pages} total pages, {confirmModal.version.total_articles} articles) will become publicly downloadable on Current Issue and Archives.</li>
              <li>Each included standalone article PDF will be regenerated to display its assigned <strong>Page X of Y</strong> Volume Pagination at the bottom-right corner of every page.</li>
              <li>DOI allocation, Crossref deposits, and certificates will <strong>not</strong> be re-run or altered.</li>
            </ul>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '8px' }}>
              <Button variant="secondary" onClick={() => setConfirmModal(null)}>Cancel</Button>
              <Button variant="primary" onClick={() => handlePublish(confirmModal.version.id)} disabled={Boolean(busyAction)}>
                {busyAction === 'publishing' ? 'Publishing…' : 'Confirm & Release Publicly'}
              </Button>
            </div>
          </div>
        )}

        {confirmModal?.type === 'rebuild' && (
          <div style={{ display: 'grid', gap: '12px', fontSize: '0.9rem' }}>
            <p style={{ margin: 0 }}>
              Build a new version of <strong>Volume {details?.volume} ({details?.publication_year})</strong>?
            </p>
            <p style={{ margin: 0, color: '#92400E', background: '#FFFBEB', padding: '10px 12px', borderRadius: '6px', border: '1px solid #FDE68A' }}>
              Changing article membership or order can alter page ranges for articles in this volume. The currently published book remains live and untouched until you explicitly publish the new version.
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '8px' }}>
              <Button variant="secondary" onClick={() => setConfirmModal(null)}>Cancel</Button>
              <Button variant="primary" onClick={handleGenerate} disabled={Boolean(busyAction)}>
                {busyAction === 'generating' ? 'Generating…' : 'Build New Private Version'}
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Version Snapshot & Sync Diagnostics Modal */}
      <Modal
        isOpen={Boolean(versionDiagnostic)}
        onClose={() => setVersionDiagnostic(null)}
        title={versionDiagnostic ? `Version ${versionDiagnostic.version} Diagnostics` : 'Diagnostics'}
      >
        {versionDiagnostic && (
          <div style={{ display: 'grid', gap: '12px', fontSize: '0.85rem' }}>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <StatusPill map={STATUS_STYLE} value={versionDiagnostic.status} />
              {versionDiagnostic.status === 'published' && (
                <StatusPill map={SYNC_STYLE} value={versionDiagnostic.article_pdf_sync_status} />
              )}
            </div>
            {versionDiagnostic.error_message && (
              <div style={styles.alert('error')}>{versionDiagnostic.error_message}</div>
            )}
            {versionDiagnostic.article_pdf_sync_error && (
              <div style={styles.alert('warning')}>{versionDiagnostic.article_pdf_sync_error}</div>
            )}
            <div style={styles.tableWrap}>
              <table style={styles.table}>
                <thead>
                  <tr>
                    <th style={styles.th}>#</th>
                    <th style={styles.th}>Article</th>
                    <th style={styles.th}>Range</th>
                    <th style={styles.th}>Individual PDF</th>
                  </tr>
                </thead>
                <tbody>
                  {(versionDiagnostic.articles || []).map((a) => (
                    <tr key={a.id}>
                      <td style={styles.td}>{a.article_order}</td>
                      <td style={styles.td}>
                        <div><strong>{a.submission_number}</strong></div>
                        <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>{a.article_title}</div>
                      </td>
                      <td style={styles.td}>{a.volume_pagination_label}</td>
                      <td style={styles.td}>
                        <div>{a.individual_pdf_status}</div>
                        {a.individual_pdf_error && (
                          <div style={{ color: '#B91C1C', fontSize: '0.75rem' }}>{a.individual_pdf_error}</div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}
