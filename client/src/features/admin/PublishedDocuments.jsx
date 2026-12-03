import React, { useState, useEffect, useCallback } from 'react'
import { Link } from 'react-router-dom'
import Table from '../../shared/components/Table'
import Button from '../../shared/components/Button'
import Modal from '../../shared/components/Modal'
import Pagination from '../../shared/components/Pagination'
import EmptyState from '../../shared/components/EmptyState'
import PageHeader from '../../shared/components/PageHeader'
import FormField from '../../shared/components/FormField'
import { getPublishedDocuments, deletePublishedDocument } from '../../services/adminService'
import { formatDate } from '../../shared/utils/formatDate'

const styles = {
  page: {
    fontFamily: 'var(--font-body)',
    padding: 'clamp(16px, 3vw, 40px)',
    maxWidth: '1240px',
    margin: '0 auto',
    boxSizing: 'border-box',
  },
  filterBar: {
    display: 'flex',
    gap: '12px',
    alignItems: 'center',
    flexWrap: 'wrap',
    marginBottom: '20px',
    background: 'var(--color-surface)',
    padding: '14px 18px',
    borderRadius: 'var(--radius-md)',
    border: '1px solid var(--color-rule-grey)',
  },
  searchBox: {
    flex: '1 1 260px',
    minWidth: '200px',
  },
  input: {
    width: '100%',
    padding: '8px 12px',
    fontFamily: 'var(--font-body)',
    fontSize: 'var(--text-sm)',
    color: 'var(--color-ink-black)',
    border: '1px solid var(--color-rule-grey)',
    borderRadius: 'var(--radius-sm)',
    outline: 'none',
    boxSizing: 'border-box',
    background: 'var(--color-surface)',
  },
  smallInput: {
    width: '110px',
    padding: '8px 10px',
    fontFamily: 'var(--font-body)',
    fontSize: 'var(--text-sm)',
    color: 'var(--color-ink-black)',
    border: '1px solid var(--color-rule-grey)',
    borderRadius: 'var(--radius-sm)',
    outline: 'none',
    boxSizing: 'border-box',
    background: 'var(--color-surface)',
  },
  alertSuccess: {
    padding: '12px 16px',
    borderRadius: 'var(--radius-sm)',
    background: '#EAF7F0',
    border: '1px solid #A7F3D0',
    color: '#166534',
    fontSize: 'var(--text-sm)',
    marginBottom: '16px',
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '12px',
  },
  alertError: {
    padding: '12px 16px',
    borderRadius: 'var(--radius-sm)',
    background: '#FEF2F2',
    border: '1px solid #FECACA',
    color: '#991B1B',
    fontSize: 'var(--text-sm)',
    marginBottom: '16px',
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '12px',
  },
  actionsRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    flexWrap: 'wrap',
  },
  actionLink: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    padding: '5px 10px',
    fontSize: '0.78rem',
    fontWeight: 600,
    borderRadius: '6px',
    textDecoration: 'none',
    border: '1px solid var(--color-rule-grey)',
    background: 'var(--color-surface)',
    color: 'var(--color-ink-navy)',
    whiteSpace: 'nowrap',
  },
  downloadLink: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    padding: '5px 10px',
    fontSize: '0.78rem',
    fontWeight: 600,
    borderRadius: '6px',
    textDecoration: 'none',
    border: '1px solid #0B1B3A',
    background: '#0B1B3A',
    color: '#FFFFFF',
    whiteSpace: 'nowrap',
  },
  badge: (type) => {
    const map = {
      ready: { bg: '#EAF7F0', color: '#166534', border: '#A7F3D0' },
      processing: { bg: '#EFF6FF', color: '#1D4ED8', border: '#BFDBFE' },
      failed: { bg: '#FEF2F2', color: '#B91C1C', border: '#FECACA' },
      pending: { bg: '#F8FAFC', color: '#475569', border: '#CBD5E1' },
    }
    const c = map[type] || map.pending
    return {
      display: 'inline-block',
      padding: '2px 8px',
      borderRadius: '9999px',
      fontSize: '0.7rem',
      fontWeight: 700,
      textTransform: 'uppercase',
      background: c.bg,
      color: c.color,
      border: `1px solid ${c.border}`,
      whiteSpace: 'nowrap',
    }
  },
  detailGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
    gap: '12px',
    background: 'rgba(13, 27, 62, 0.03)',
    padding: '14px',
    borderRadius: 'var(--radius-sm)',
    marginBottom: '16px',
  },
  detailLabel: {
    fontSize: '0.7rem',
    fontWeight: 700,
    textTransform: 'uppercase',
    color: 'var(--color-text-muted)',
    marginBottom: '3px',
  },
  detailValue: {
    fontSize: 'var(--text-sm)',
    color: 'var(--color-ink-black)',
    fontWeight: 500,
    wordBreak: 'break-word',
  },
  warningBox: {
    background: '#FEF2F2',
    border: '1px solid #FECACA',
    borderLeft: '4px solid var(--color-danger)',
    borderRadius: 'var(--radius-sm)',
    padding: '12px 14px',
    color: '#7F1D1D',
    fontSize: 'var(--text-sm)',
    lineHeight: 1.55,
    marginBottom: '16px',
  },
}

function formatAuthorsSummary(doc) {
  if (Array.isArray(doc.authors) && doc.authors.length > 0) {
    const names = doc.authors
      .map((a) => [a.first_name, a.last_name].filter(Boolean).join(' ').trim())
      .filter(Boolean)
    if (names.length > 0) return names.join(', ')
  }
  return doc.primary_author || doc.author_email || '—'
}

export default function PublishedDocuments() {
  const [documents, setDocuments] = useState([])
  const [total, setTotal] = useState(0)
  const [pages, setPages] = useState(1)
  const [page, setPage] = useState(1)
  const limit = 15

  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [year, setYear] = useState('')
  const [volume, setVolume] = useState('')

  const [loading, setLoading] = useState(true)
  const [feedback, setFeedback] = useState({ type: '', message: '' })

  const [detailDoc, setDetailDoc] = useState(null)
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [deleteConfirmText, setDeleteConfirmText] = useState('')
  const [deleting, setDeleting] = useState(false)

  const fetchDocuments = useCallback(async () => {
    setLoading(true)
    try {
      const data = await getPublishedDocuments({
        page,
        limit,
        search,
        year,
        volume,
      })
      setDocuments(data?.documents || [])
      setTotal(data?.total || 0)
      setPages(data?.pages || 1)
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err?.response?.data?.error || err?.message || 'Failed to load published documents.',
      })
    } finally {
      setLoading(false)
    }
  }, [page, limit, search, year, volume])

  useEffect(() => {
    fetchDocuments()
  }, [fetchDocuments])

  const handleSearchSubmit = (e) => {
    e.preventDefault()
    setPage(1)
    setSearch(searchInput)
  }

  const handleResetFilters = () => {
    setSearchInput('')
    setSearch('')
    setYear('')
    setVolume('')
    setPage(1)
  }

  const openDeleteModal = (doc) => {
    setDeleteTarget(doc)
    setDeleteConfirmText('')
  }

  const handleDeleteConfirm = async () => {
    if (!deleteTarget || deleteConfirmText !== 'DELETE') return
    setDeleting(true)
    setFeedback({ type: '', message: '' })
    try {
      await deletePublishedDocument(deleteTarget.id)
      const removedTitle = deleteTarget.title || deleteTarget.submission_number || deleteTarget.id
      setDeleteTarget(null)
      setDetailDoc(null)
      setDeleteConfirmText('')
      setFeedback({
        type: 'success',
        message: `"${removedTitle}" has been permanently deleted from the entire journal site.`,
      })
      await fetchDocuments()
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err?.response?.data?.error || err?.message || 'Failed to delete published document.',
      })
    } finally {
      setDeleting(false)
    }
  }

  const columns = [
    {
      key: 'submission_number',
      label: 'Article ID',
      minWidth: '130px',
      render: (val, row) => (
        <div>
          <div style={{ fontWeight: 700, color: 'var(--color-ink-navy)', fontSize: '0.84rem' }}>
            {val || row.id?.slice(0, 8)}
          </div>
          <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>
            {row.category || 'Research Article'}
          </div>
        </div>
      ),
    },
    {
      key: 'title',
      label: 'Published Article',
      minWidth: '250px',
      render: (val, row) => (
        <div>
          <div style={{ fontWeight: 600, color: 'var(--color-ink-black)', lineHeight: 1.35 }}>
            {val || 'Untitled Manuscript'}
          </div>
          <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: '3px' }}>
            {formatAuthorsSummary(row)}
          </div>
        </div>
      ),
    },
    {
      key: 'issue',
      label: 'Vol / Issue',
      minWidth: '120px',
      render: (_, row) => (
        <div style={{ fontSize: '0.82rem', color: 'var(--color-ink-black)' }}>
          {row.volume ? `Vol. ${row.volume}, Issue ${row.issue || 1}` : '—'}
          <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>
            {row.publication_year || '—'}
          </div>
        </div>
      ),
    },
    {
      key: 'doi',
      label: 'DOI & PDF',
      minWidth: '170px',
      render: (val, row) => (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
          <span style={{ fontFamily: 'monospace', fontSize: '0.76rem', color: '#0B1B3A', wordBreak: 'break-all' }}>
            {val || 'No DOI'}
          </span>
          <div>
            <span style={styles.badge(row.document_status || (row.view_url ? 'ready' : 'pending'))}>
              PDF: {row.document_status || (row.view_url ? 'ready' : 'pending')}
            </span>
          </div>
        </div>
      ),
    },
    {
      key: 'published_at',
      label: 'Published',
      minWidth: '110px',
      render: (val) => (
        <span style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)' }}>
          {val ? formatDate(val) : '—'}
        </span>
      ),
    },
    {
      key: 'actions',
      label: 'Actions',
      minWidth: '255px',
      render: (_, row) => (
        <div style={styles.actionsRow} onClick={(e) => e.stopPropagation()}>
          {row.view_url ? (
            <a
              href={row.view_url}
              target="_blank"
              rel="noopener noreferrer"
              style={styles.actionLink}
              title="View PDF in new tab"
            >
              <i className="fas fa-eye" /> View
            </a>
          ) : (
            <Button size="sm" variant="secondary" onClick={() => setDetailDoc(row)}>
              Details
            </Button>
          )}
          {row.download_url && (
            <a
              href={row.download_url}
              target="_blank"
              rel="noopener noreferrer"
              download={row.document_filename || `${row.submission_number || 'article'}-published.pdf`}
              style={styles.downloadLink}
              title="Download published PDF"
            >
              <i className="fas fa-download" /> Download
            </a>
          )}
          <Button
            size="sm"
            variant="danger"
            onClick={() => openDeleteModal(row)}
          >
            <i className="fas fa-trash-can" style={{ marginRight: '4px' }} />
            Delete
          </Button>
        </div>
      ),
    },
  ]

  return (
    <div style={styles.page}>
      <PageHeader
        title="Published Documents"
        subtitle={`Manage all published journal documents (${total} total) — view PDFs, download files, or permanently delete articles across the entire journal site.`}
      />

      {feedback.message && (
        <div style={feedback.type === 'error' ? styles.alertError : styles.alertSuccess}>
          <span>{feedback.message}</span>
          <button
            type="button"
            onClick={() => setFeedback({ type: '', message: '' })}
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit', fontWeight: 700 }}
          >
            ✕
          </button>
        </div>
      )}

      <form onSubmit={handleSearchSubmit} style={styles.filterBar}>
        <div style={styles.searchBox}>
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search by title, Article ID, DOI, or author..."
            style={styles.input}
          />
        </div>
        <input
          type="number"
          value={year}
          onChange={(e) => {
            setYear(e.target.value)
            setPage(1)
          }}
          placeholder="Year"
          style={styles.smallInput}
          min="2000"
          max="2100"
        />
        <input
          type="number"
          value={volume}
          onChange={(e) => {
            setVolume(e.target.value)
            setPage(1)
          }}
          placeholder="Volume"
          style={styles.smallInput}
          min="1"
        />
        <Button type="submit" variant="primary" size="sm">
          Search
        </Button>
        {(search || year || volume) && (
          <Button type="button" variant="ghost" size="sm" onClick={handleResetFilters}>
            Reset
          </Button>
        )}
      </form>

      {!loading && documents.length === 0 ? (
        <EmptyState
          icon="📄"
          message="No published documents match your current filters."
        />
      ) : (
        <Table
          columns={columns}
          data={documents}
          loading={loading}
          onRowClick={(row) => setDetailDoc(row)}
          emptyMessage="No published documents found."
        />
      )}

      {pages > 1 && (
        <div style={{ marginTop: '20px', display: 'flex', justifyContent: 'center' }}>
          <Pagination currentPage={page} totalPages={pages} onPageChange={setPage} />
        </div>
      )}

      {/* Detail Modal */}
      <Modal
        isOpen={Boolean(detailDoc)}
        onClose={() => setDetailDoc(null)}
        title={detailDoc?.title || 'Published Document Details'}
      >
        {detailDoc && (
          <div>
            <div style={styles.detailGrid}>
              <div>
                <div style={styles.detailLabel}>Article ID</div>
                <div style={styles.detailValue}>{detailDoc.submission_number || detailDoc.id}</div>
              </div>
              <div>
                <div style={styles.detailLabel}>Volume / Issue</div>
                <div style={styles.detailValue}>
                  Vol. {detailDoc.volume || 1}, Issue {detailDoc.issue || 1} ({detailDoc.publication_year || '—'})
                </div>
              </div>
              <div>
                <div style={styles.detailLabel}>Published Date</div>
                <div style={styles.detailValue}>
                  {detailDoc.published_at ? formatDate(detailDoc.published_at) : '—'}
                </div>
              </div>
              <div>
                <div style={styles.detailLabel}>DOI</div>
                <div style={{ ...styles.detailValue, fontFamily: 'monospace' }}>
                  {detailDoc.doi || 'Not assigned'}
                </div>
              </div>
            </div>

            <div style={{ marginBottom: '14px' }}>
              <div style={styles.detailLabel}>Authors</div>
              <div style={styles.detailValue}>{formatAuthorsSummary(detailDoc)}</div>
            </div>

            {detailDoc.abstract && (
              <div style={{ marginBottom: '18px' }}>
                <div style={styles.detailLabel}>Abstract</div>
                <div style={{ ...styles.detailValue, lineHeight: 1.6, maxHeight: '160px', overflowY: 'auto' }}>
                  {detailDoc.abstract}
                </div>
              </div>
            )}

            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', justifyContent: 'space-between', paddingTop: '12px', borderTop: '1px solid var(--color-rule-grey)' }}>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                {detailDoc.view_url && (
                  <a href={detailDoc.view_url} target="_blank" rel="noopener noreferrer" style={styles.actionLink}>
                    <i className="fas fa-eye" /> View PDF
                  </a>
                )}
                {detailDoc.download_url && (
                  <a
                    href={detailDoc.download_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    download={detailDoc.document_filename || `${detailDoc.submission_number || 'article'}-published.pdf`}
                    style={styles.downloadLink}
                  >
                    <i className="fas fa-download" /> Download PDF
                  </a>
                )}
                <Link
                  to={`/articles/${detailDoc.id}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={styles.actionLink}
                >
                  <i className="fas fa-arrow-up-right-from-square" /> Public Page
                </Link>
              </div>
              <Button variant="danger" size="sm" onClick={() => openDeleteModal(detailDoc)}>
                Delete from Entire Site
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        isOpen={Boolean(deleteTarget)}
        onClose={() => {
          if (!deleting) {
            setDeleteTarget(null)
            setDeleteConfirmText('')
          }
        }}
        title="Delete Published Document"
        variant="confirmation"
      >
        {deleteTarget && (
          <div>
            <div style={styles.warningBox}>
              <strong>Permanent Deletion Across Entire Journal Site:</strong>
              <div style={{ marginTop: '6px' }}>
                Deleting <strong>{deleteTarget.submission_number || deleteTarget.id}</strong> (
                <em>{deleteTarget.title || 'Untitled Manuscript'}</em>) will permanently remove it from:
                Home, Current Issue, Archives, Search, Article Details, Author/Editor portals, Certificates, and stored PDF files.
              </div>
            </div>

            <FormField label='Type "DELETE" to confirm permanent removal'>
              <input
                type="text"
                value={deleteConfirmText}
                onChange={(e) => setDeleteConfirmText(e.target.value)}
                placeholder="DELETE"
                style={styles.input}
                disabled={deleting}
              />
            </FormField>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '16px' }}>
              <Button
                variant="ghost"
                onClick={() => {
                  setDeleteTarget(null)
                  setDeleteConfirmText('')
                }}
                disabled={deleting}
              >
                Cancel
              </Button>
              <Button
                variant="danger"
                loading={deleting}
                disabled={deleteConfirmText !== 'DELETE' || deleting}
                onClick={handleDeleteConfirm}
              >
                Delete Permanently
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}
