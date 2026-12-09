import { useState, useEffect, useRef } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { publicService } from '../../services/publicService.js'

/* ─── Static journal info (keep as-is, only articles come from DB) ─── */
const JOURNAL_INFO = {
  name: 'International Journal of Intelligent Digital Computing Research (IJIDCR)',
  shortName: 'IJIDCR',
  volume: 'Volume 1',
  issue: 'Issue 1',
  year: '2026',
  frequency: 'Quarterly',
  issnOnline: 'XXXX-XXXX',
  issnPrint: 'To be Assigned',
  doiPrefix: '10.68968',
  status: 'Published · Open Access',
}

const HIGHLIGHTS = [
  'Rigorous Double-Blind Peer Review',
  'Original Research & Review Contributions',
  'Multidisciplinary Computing Scope',
  'Strict Publication Ethics Compliance',
  'Immediate Open Access Distribution',
]

function collapseRepeatedText(value) {
  const text = String(value || '').replace(/\s+/g, ' ').trim()
  if (!text) return ''

  for (let length = 1; length <= text.length / 2; length += 1) {
    if (text.length % length !== 0) continue
    const part = text.slice(0, length)
    if (part.length > 1 && part.repeat(text.length / length) === text) {
      return part.trim()
    }
  }

  return text
}

/** Shape raw API manuscript into the format ArticleItem expects */
function toArticle(m) {
  const authorsStr = (m.authors || [])
    .map(a => `${a.first_name ?? ''} ${a.last_name ?? ''}`.trim())
    .filter(Boolean)
    .join(', ')

  const volNum = m.volume || 1
  const issNum = m.issue || 1
  const yearStr = m.publication_year || (m.updated_at ? new Date(m.updated_at).getFullYear() : JOURNAL_INFO.year)
  const doiUrl = m.doi_url || (m.doi ? `https://doi.org/${m.doi}` : '')
  const hasVolPagination = Number.isInteger(Number(m.volume_start_page)) && Number.isInteger(Number(m.volume_end_page))
  const paginationLabel = m.volume_pagination_label || (hasVolPagination ? `Volume Pagination: ${m.volume_start_page}\u2013${m.volume_end_page}` : null)
  const compactPages = hasVolPagination ? `pp. ${m.volume_start_page}\u2013${m.volume_end_page}` : null
  const pageCiteSegment = hasVolPagination ? `, ${m.volume_start_page}\u2013${m.volume_end_page}` : ''
  const citation = `${authorsStr} (${yearStr}). ${m.title}. ${JOURNAL_INFO.shortName}, ${volNum}(${issNum})${pageCiteSegment}.${m.submission_number ? ` ${m.submission_number}.` : ''}${doiUrl ? ` ${doiUrl}` : ''}`

  return {
    id: m.id,
    tag: m.category || 'Research Article',
    title: m.title || '(Untitled)',
    authors: authorsStr || 'Unknown author',
    affiliation: '',
    abstract: collapseRepeatedText(m.abstract),
    keywords: (m.keywords || []).join(', '),
    submission_number: m.submission_number || null,
    volume: volNum,
    issue: issNum,
    publication_year: Number(yearStr),
    volume_start_page: hasVolPagination ? Number(m.volume_start_page) : null,
    volume_end_page: hasVolPagination ? Number(m.volume_end_page) : null,
    volume_pagination_label: paginationLabel,
    compact_pages: compactPages,
    doi: m.doi || '',
    doi_url: doiUrl,
    status: 'Published',
    citation,
    download_url: m.download_url || null,
    view_url: m.view_url || null,
  }
}

/* ─── ActionButton ─────────────────────────────────────────────────────── */
function ActionButton({ children, onClick, active }) {
  const [hovered, setHovered] = useState(false)
  return (
    <button
      type="button"
      onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        background: active ? 'rgba(196,162,76,0.15)' : 'none',
        border: 'none',
        borderBottom: `1px solid ${hovered || active ? '#C4A24C' : 'transparent'}`,
        color: hovered || active ? '#9A7B23' : '#0B1B3A',
        fontFamily: 'Jost, sans-serif',
        fontSize: '12.5px',
        letterSpacing: '0.04em',
        textTransform: 'uppercase',
        fontWeight: 600,
        padding: '3px 5px',
        cursor: 'pointer',
        transition: 'color 0.15s, border-color 0.15s',
      }}
    >
      {children}
    </button>
  )
}

/* ─── ArticleItem ──────────────────────────────────────────────────────── */
function ArticleItem({ article, highlight, openAuthors }) {
  const [showAbstract, setShowAbstract] = useState(false)
  const [showCite, setShowCite] = useState(false)
  const [showAuthors, setShowAuthors] = useState(false)
  const [authorProfiles, setAuthorProfiles] = useState([])
  const [authorsLoading, setAuthorsLoading] = useState(false)
  const [authorsError, setAuthorsError] = useState('')
  const [copied, setCopied] = useState(false)
  const ref = useRef(null)

  // Auto-open abstract when navigated to via hash
  useEffect(() => {
    if (highlight && ref.current) {
      ref.current.scrollIntoView({ behavior: 'smooth', block: 'start' })
      setShowAbstract(true)
    }
  }, [highlight])

  const handleCopyCite = () => {
    navigator.clipboard?.writeText(article.citation)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  const handleAuthors = async () => {
    if (showAuthors) {
      setShowAuthors(false)
      return
    }

    setShowAuthors(true)
    if (authorProfiles.length > 0) return

    setAuthorsLoading(true)
    setAuthorsError('')
    try {
      const authors = await publicService.getPublishedArticleAuthors(article.id)
      setAuthorProfiles(authors || [])
    } catch {
      setAuthorsError('Author details are not available right now.')
    } finally {
      setAuthorsLoading(false)
    }
  }

  useEffect(() => {
    if (!openAuthors) return
    if (ref.current) ref.current.scrollIntoView({ behavior: 'smooth', block: 'start' })
    handleAuthors()
  }, [openAuthors])

  return (
    <article
      id={`article-${article.id}`}
      ref={ref}
      style={{
        padding: '30px 0',
        borderBottom: '1px solid #E6E1D6',
        scrollMarginTop: '130px',
        transition: 'background 0.3s',
        background: highlight ? '#FFFDF5' : 'transparent',
        borderLeft: highlight ? '3px solid #C4A24C' : '3px solid transparent',
        paddingLeft: highlight ? '20px' : '0',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', marginBottom: '8px' }}>
        <div style={{ fontFamily: 'Jost, sans-serif', fontSize: '11px', letterSpacing: '0.16em', textTransform: 'uppercase', color: '#9A7B23' }}>
          {article.tag}
        </div>
        <div style={{ fontFamily: 'Jost, sans-serif', fontSize: '11.5px', color: '#9A7B23', letterSpacing: '0.04em', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          {article.volume_pagination_label ? (
            <span title={article.volume_pagination_label} style={{ fontWeight: 600, color: '#0B1B3A' }}>
              {article.volume_pagination_label}
            </span>
          ) : article.submission_number ? (
            <span style={{ color: '#6B7288' }}>{article.submission_number}</span>
          ) : null}
          <span>·</span>
          <span style={{ color: '#2B7A4B', fontWeight: 600 }}>{article.status}</span>
        </div>
      </div>

      <h3 style={{
        fontFamily: "'Cormorant Garamond', serif",
        fontWeight: 600,
        fontSize: 'clamp(21px, 2.4vw, 26px)',
        lineHeight: 1.25, color: '#0B1B3A', margin: '0 0 8px',
      }}>
        {article.title}
      </h3>

      <div style={{ fontSize: '15px', color: '#3A4157', fontStyle: 'italic', marginBottom: '4px' }}>
        {article.authors}
      </div>
      {article.affiliation && (
        <div style={{ fontSize: '13.5px', color: '#6B7288', marginBottom: '14px' }}>
          {article.affiliation}
        </div>
      )}

      {/* Keywords */}
      {article.keywords && (
        <div style={{ fontSize: '13px', color: '#6B7288', marginBottom: '14px' }}>
          <strong style={{ color: '#0B1B3A' }}>Keywords:</strong> {article.keywords}
        </div>
      )}

      {/* Expandable Abstract Panel (structured) */}
      {showAbstract && (
        <div style={{ background: '#F8F9FB', border: '1px solid #EAECEF', borderLeft: '3px solid #C4A24C', padding: '16px 20px', marginBottom: '16px', fontSize: '14.5px', lineHeight: 1.7, color: '#3A4157' }}>
          <strong style={{ display: 'block', color: '#0B1B3A', marginBottom: '6px' }}>Structured Abstract:</strong>
          {article.abstract}
        </div>
      )}

      {/* Citation panel */}
      {showCite && (
        <div style={{ background: '#F8F9FB', border: '1px solid #EAECEF', padding: '16px 20px', marginBottom: '16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
            <span style={{ fontFamily: 'Jost, sans-serif', fontSize: '11px', letterSpacing: '0.12em', textTransform: 'uppercase', color: '#6B7288' }}>
              APA 7th Edition Citation
            </span>
            <button
              type="button"
              onClick={handleCopyCite}
              style={{ fontFamily: 'Jost, sans-serif', fontSize: '11.5px', background: '#0B1B3A', color: '#FFFFFF', border: 'none', padding: '5px 11px', borderRadius: '2px', cursor: 'pointer' }}
            >
              {copied ? '✓ Copied' : 'Copy'}
            </button>
          </div>
          <div style={{ fontSize: '14px', lineHeight: 1.6, color: '#1C2233', fontStyle: 'italic' }}>
            {article.citation}
          </div>
        </div>
      )}

      {showAuthors && (
        <div style={{ background: '#FFFDF5', border: '1px solid #E6E1D6', borderLeft: '3px solid #C4A24C', padding: '16px 20px', marginBottom: '16px' }}>
          <strong style={{ display: 'block', color: '#0B1B3A', marginBottom: '10px' }}>Authors</strong>
          {authorsLoading ? (
            <div style={{ fontSize: '14px', color: '#6B7288' }}>Loading author profiles…</div>
          ) : authorsError ? (
            <div style={{ fontSize: '14px', color: '#B4552D' }}>{authorsError}</div>
          ) : authorProfiles.length === 0 ? (
            <div style={{ fontSize: '14px', color: '#6B7288' }}>No author details are available.</div>
          ) : (
            <div style={{ display: 'grid', gap: '12px' }}>
              {authorProfiles.map((author, index) => {
                const fullName = [author.first_name, author.last_name].filter(Boolean).join(' ') || author.email || 'Unknown author'
                return (
                  <div key={author.id || index} style={{ fontSize: '14px', lineHeight: 1.55, color: '#3A4157' }}>
                    <div style={{ fontWeight: 700, color: '#0B1B3A' }}>
                      {fullName}
                      {author.author_order === 1 && <span style={{ color: '#9A7B23', fontSize: '12px', marginLeft: '8px' }}>Primary author</span>}
                      {author.is_corresponding && <span style={{ color: '#2B7A4B', fontSize: '12px', marginLeft: '8px' }}>Corresponding</span>}
                    </div>
                    {author.email && <div>{author.email}</div>}
                    {author.institution && <div>Institute: {author.institution}</div>}
                    {author.college && <div>College: {author.college}</div>}
                    {author.department && <div>Department: {author.department}</div>}
                    {author.state && <div>State: {author.state}</div>}
                    {author.country && <div>Country: {author.country}</div>}
                    {author.course && <div>Course: {author.course}</div>}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* Action footer */}
      <div style={{ display: 'flex', gap: '18px', alignItems: 'center', fontFamily: 'Jost, sans-serif', fontSize: '12.5px', color: '#6B7288', letterSpacing: '0.03em', flexWrap: 'wrap' }}>
        {article.doi && (
          <a
            href={article.doi_url || `https://doi.org/${article.doi}`}
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: '#0B1B3A', textDecoration: 'none', fontWeight: 600 }}
            onMouseEnter={(e) => { e.currentTarget.style.color = '#C4A24C'; e.currentTarget.style.textDecoration = 'underline' }}
            onMouseLeave={(e) => { e.currentTarget.style.color = '#0B1B3A'; e.currentTarget.style.textDecoration = 'none' }}
          >
            DOI: https://doi.org/{article.doi}
          </a>
        )}
        {article.doi && <span style={{ color: '#E6E1D6' }}>|</span>}
        <ActionButton onClick={() => setShowAbstract(!showAbstract)} active={showAbstract}>
          {showAbstract ? 'Hide Abstract' : 'Abstract'}
        </ActionButton>
        <ActionButton onClick={() => setShowCite(!showCite)} active={showCite}>
          {showCite ? 'Close Cite' : 'Cite'}
        </ActionButton>
        <ActionButton onClick={handleAuthors} active={showAuthors}>
          {showAuthors ? 'Close Authors' : 'Authors'}
        </ActionButton>
        {article.download_url && (
          <>
            <span style={{ color: '#E6E1D6' }}>|</span>
            <a
              href={article.download_url}
              target="_blank"
              rel="noopener noreferrer"
              style={{ color: '#0B1B3A', textDecoration: 'none', fontWeight: 600 }}
            >
              PDF ↓
            </a>
          </>
        )}
      </div>
    </article>
  )
}

/* ─── Page ──────────────────────────────────────────────────────────────── */
export default function CurrentIssue() {
  const [articles, setArticles] = useState([])
  const [volumeBook, setVolumeBook] = useState(null)
  const [loading, setLoading] = useState(true)
  const location = useLocation()

  // Fetch real published articles and current released volume book
  useEffect(() => {
    Promise.all([
      publicService.getCurrentIssueArticles(),
      publicService.getVolumeBooks().catch(() => []),
    ])
      .then(([articlesData, booksData]) => {
        const mapped = (articlesData || []).map(m => toArticle(m))
        mapped.sort((a, b) => {
          if (a.volume_start_page && b.volume_start_page && a.volume === b.volume && a.publication_year === b.publication_year) {
            return a.volume_start_page - b.volume_start_page
          }
          return 0
        })
        setArticles(mapped)

        const releasedBooks = Array.isArray(booksData) ? booksData.filter(b => b?.status === 'published' && b?.download_url) : []
        if (mapped.length > 0) {
          const latest = mapped[0]
          const matchedBook = releasedBooks.find(
            b => Number(b.publication_year) === Number(latest.publication_year) && Number(b.volume) === Number(latest.volume)
          ) || null
          setVolumeBook(matchedBook)
        } else {
          setVolumeBook(releasedBooks[0] || null)
        }
      })
      .catch(() => {
        setArticles([])
        setVolumeBook(null)
      })
      .finally(() => setLoading(false))
  }, [])

  const activeVolumeLabel = articles[0]?.volume ? `Volume ${articles[0].volume}` : (volumeBook ? `Volume ${volumeBook.volume}` : JOURNAL_INFO.volume)
  const activeIssueLabel = articles[0]?.issue ? `Issue ${articles[0].issue}` : JOURNAL_INFO.issue
  const activeYearLabel = articles[0]?.publication_year ? String(articles[0].publication_year) : (volumeBook ? String(volumeBook.publication_year) : JOURNAL_INFO.year)

  // Determine which article to highlight from URL hash
  const highlightId = location.hash.startsWith('#article-')
    ? location.hash.replace('#article-', '')
    : location.hash.startsWith('#authors-')
      ? location.hash.replace('#authors-', '')
      : null
  const authorsId = location.hash.startsWith('#authors-')
    ? location.hash.replace('#authors-', '')
    : null

  const pageRange = articles.length > 0
    ? `${articles.length} article${articles.length !== 1 ? 's' : ''}`
    : ''

  return (
    <>
      {/* Page hero */}
      <div style={{
        background: '#0B1B3A',
        backgroundImage: 'repeating-linear-gradient(135deg, rgba(196,162,76,0.07) 0 2px, transparent 2px 10px)',
        color: '#FFFFFF',
        minHeight: 'auto',
        display: 'flex',
        alignItems: 'center',
        borderBottom: '2px solid #C4A24C',
      }}>
        <div style={{ width: '100%', maxWidth: 'var(--layout-max)', margin: '0 auto', padding: 'clamp(28px, 3.5vw, 42px) var(--layout-pad)' }}>
          <div style={{ fontFamily: 'Jost, sans-serif', fontSize: '11.5px', letterSpacing: '0.2em', textTransform: 'uppercase', color: '#C4A24C', marginBottom: '16px' }}>
            {JOURNAL_INFO.name}
          </div>
          <h1 style={{ fontFamily: "'Cormorant Garamond', serif", fontWeight: 600, fontSize: 'clamp(30px, 5.4vw, 52px)', margin: '0 0 14px' }}>
            Current Issue
          </h1>
          <p style={{ fontSize: 'clamp(15.5px, 1.6vw, 18px)', color: '#C3CBDC', margin: 0 }}>
            {activeVolumeLabel} · {activeIssueLabel} · {activeYearLabel} ({JOURNAL_INFO.frequency}) — Open Access &amp; Peer-Reviewed
          </p>
        </div>
      </div>

      {/* Content grid */}
      <div style={{
        maxWidth: 'var(--layout-max)',
        margin: '0 auto',
        padding: 'clamp(24px, 4vw, 40px) var(--layout-pad) clamp(56px, 8vw, 90px)',
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))',
        gap: '48px 60px',
        alignItems: 'start',
      }}>
        {/* Cover + Info Aside */}
        <aside style={{ position: 'sticky', top: '116px', alignSelf: 'start', display: 'flex', flexDirection: 'column' }}>
          {/* Cover Image Box */}
          <div style={{ border: '1px solid #E6E1D6', borderBottom: 'none', padding: '10px', background: '#FFFFFF', boxShadow: '0 2px 10px rgba(11,27,58,0.04)' }}>
            <img
              src="/cover-back.png"
              alt="Current issue cover"
              style={{ width: '100%', display: 'block', aspectRatio: '3/4', objectFit: 'cover' }}
            />
          </div>

          {/* Journal Metadata (Flush with Book Image, Zero Gap) */}
          <div style={{ background: '#FFFFFF', border: '1px solid #E6E1D6', padding: '24px 22px 28px', boxShadow: '0 2px 10px rgba(11,27,58,0.04)' }}>
            <div style={{ fontFamily: 'Jost, sans-serif', fontSize: '11.5px', letterSpacing: '0.16em', textTransform: 'uppercase', color: '#9A7B23', marginBottom: '14px', borderBottom: '1px solid #E6E1D6', paddingBottom: '10px', fontWeight: 600 }}>
              Journal Information
            </div>
            <div style={{ fontSize: '14px', color: '#3A4157', display: 'grid', gap: '10px', lineHeight: 1.5 }}>
              <div><strong>Journal:</strong> {JOURNAL_INFO.shortName}</div>
              <div><strong>Volume / Issue:</strong> {activeVolumeLabel}, {activeIssueLabel}</div>
              <div><strong>Frequency:</strong> {JOURNAL_INFO.frequency}</div>
              <div><strong>Publication Year:</strong> {activeYearLabel}</div>
              <div><strong>ISSN (Online):</strong> {JOURNAL_INFO.issnOnline}</div>
              <div><strong>ISSN (Print):</strong> {JOURNAL_INFO.issnPrint}</div>
              <div><strong>DOI Prefix:</strong> {JOURNAL_INFO.doiPrefix}</div>
            </div>
            {volumeBook && volumeBook.status === 'published' && volumeBook.download_url && (
              <div style={{ marginTop: '18px', paddingTop: '16px', borderTop: '1px solid #E6E1D6', display: 'grid', gap: '8px' }}>
                <div style={{ fontFamily: 'Jost, sans-serif', fontSize: '11px', letterSpacing: '0.12em', textTransform: 'uppercase', color: '#9A7B23', fontWeight: 600 }}>
                  Complete Volume PDF ({volumeBook.total_article_pages} Article Pages)
                </div>
                <a
                  href={volumeBook.download_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px',
                    background: '#0B1B3A',
                    color: '#FFFFFF',
                    fontFamily: 'Jost, sans-serif',
                    fontSize: '12.5px',
                    letterSpacing: '0.06em',
                    textTransform: 'uppercase',
                    fontWeight: 600,
                    padding: '11px 16px',
                    borderRadius: '2px',
                    textDecoration: 'none',
                  }}
                >
                  <i className="fa-solid fa-file-pdf" style={{ color: '#C4A24C' }} />
                  Download Complete Volume
                </a>
                {volumeBook.view_url && (
                  <a
                    href={volumeBook.view_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '6px',
                      border: '1px solid #0B1B3A',
                      color: '#0B1B3A',
                      fontFamily: 'Jost, sans-serif',
                      fontSize: '12px',
                      letterSpacing: '0.05em',
                      textTransform: 'uppercase',
                      fontWeight: 600,
                      padding: '8px 14px',
                      borderRadius: '2px',
                      textDecoration: 'none',
                    }}
                  >
                    View Complete Volume PDF
                  </a>
                )}
              </div>
            )}
          </div>

          {/* Issue Highlights */}
          <div style={{ marginTop: '20px', background: '#0B1B3A', color: '#FFFFFF', padding: '22px 20px', borderRadius: '4px' }}>
            <div style={{ fontFamily: 'Jost, sans-serif', fontSize: '11px', letterSpacing: '0.16em', textTransform: 'uppercase', color: '#C4A24C', marginBottom: '12px' }}>
              Issue Highlights
            </div>
            <ul style={{ listStyle: 'none', padding: 0, margin: 0, fontSize: '13.5px', display: 'grid', gap: '8px', color: '#C3CBDC' }}>
              {HIGHLIGHTS.map((h, i) => (
                <li key={i} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span style={{ color: '#C4A24C' }}>✓</span>
                  <span>{h}</span>
                </li>
              ))}
            </ul>
          </div>
        </aside>

        {/* Table of Contents / Article listing */}
        <div>
          {/* Welcome message */}
          <div style={{ marginBottom: '32px' }}>
            <p style={{ fontSize: 'clamp(15.5px, 1.5vw, 17px)', lineHeight: 1.8, color: '#3A4157', margin: 0 }}>
              Welcome to the <strong>Current Issue</strong> section of Asgard International Research Publication. This page provides full access to the latest published articles from our peer-reviewed journals. The current issue features original research articles, comprehensive review papers, and scholarly contributions from leading researchers worldwide.
            </p>
          </div>

          {/* Table of Contents Header */}
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', borderBottom: '2px solid #0B1B3A', paddingBottom: '12px', marginBottom: '8px' }}>
            <div style={{ fontFamily: 'Jost, sans-serif', fontSize: '12.5px', letterSpacing: '0.18em', textTransform: 'uppercase', color: '#0B1B3A', fontWeight: 600 }}>
              Table of Contents
            </div>
            <div style={{ fontFamily: 'Jost, sans-serif', fontSize: '12px', letterSpacing: '0.1em', color: '#6B7288' }}>
              <span style={{ color: '#0B1B3A' }}>{pageRange}</span>
            </div>
          </div>

          {/* Articles */}
          {loading ? (
            <div style={{ padding: '48px 0', textAlign: 'center', fontFamily: 'Jost, sans-serif', color: '#8C94A6', fontSize: '14px', letterSpacing: '0.08em' }}>
              Loading articles…
            </div>
          ) : articles.length === 0 ? (
            <div style={{ padding: '48px 0', textAlign: 'center', fontFamily: 'Jost, sans-serif', color: '#8C94A6', fontSize: '14px', letterSpacing: '0.06em' }}>
              No published articles yet. Check back soon.
            </div>
          ) : (
            articles.map(article => (
              <ArticleItem
                key={article.id}
                article={article}
                highlight={article.id === highlightId}
                openAuthors={article.id === authorsId}
              />
            ))
          )}

          {/* Citation Info */}
          <div style={{ marginTop: '44px', background: '#F8F9FB', border: '1px solid #EAECEF', borderLeft: '4px solid #C4A24C', padding: '22px 24px' }}>
            <h4 style={{ fontFamily: "'Cormorant Garamond', serif", fontWeight: 600, fontSize: '20px', color: '#0B1B3A', margin: '0 0 8px' }}>
              Citation Information
            </h4>
            <p style={{ fontSize: '14.5px', lineHeight: 1.7, color: '#3A4157', margin: 0 }}>
              When citing articles published in this issue, authors should include: <em>Author(s), Article Title, Journal Name ({JOURNAL_INFO.shortName}), Volume, Issue, Year, Page Numbers, and DOI (where available).</em>
            </p>
          </div>

          {/* Submit & Archive CTA */}
          <div style={{
            marginTop: '36px', background: '#0B1B3A', color: '#FFFFFF',
            padding: '28px 30px', borderRadius: '4px',
            display: 'flex', flexWrap: 'wrap', gap: '20px 32px',
            alignItems: 'center', justifyContent: 'space-between',
          }}>
            <div>
              <div style={{ fontFamily: 'Jost, sans-serif', fontSize: '11px', letterSpacing: '0.18em', textTransform: 'uppercase', color: '#C4A24C', marginBottom: '6px' }}>
                Call for Submissions
              </div>
              <h3 style={{ fontFamily: "'Cormorant Garamond', serif", fontWeight: 600, fontSize: '22px', margin: '0 0 6px' }}>
                Submit Your Manuscript
              </h3>
              <p style={{ fontSize: '14.5px', color: '#C3CBDC', margin: 0 }}>
                Researchers are invited to submit original manuscripts for upcoming quarterly issues.
              </p>
            </div>
            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
              <Link
                to="/guidelines"
                style={{
                  fontFamily: 'Jost, sans-serif', fontSize: '13px',
                  letterSpacing: '0.06em', textTransform: 'uppercase',
                  background: '#C4A24C', color: '#071228', fontWeight: 600,
                  padding: '13px 23px', borderRadius: '2px', textDecoration: 'none',
                  transition: 'background 0.15s',
                }}
                onMouseEnter={e => e.currentTarget.style.background = '#E3CB86'}
                onMouseLeave={e => e.currentTarget.style.background = '#C4A24C'}
              >
                Author Guidelines →
              </Link>
              <Link
                to="/archives"
                style={{
                  fontFamily: 'Jost, sans-serif', fontSize: '13px',
                  letterSpacing: '0.06em', textTransform: 'uppercase',
                  border: '1px solid rgba(255,255,255,0.35)', color: '#FFFFFF',
                  padding: '13px 23px', borderRadius: '2px', textDecoration: 'none',
                  transition: 'border-color 0.15s, color 0.15s',
                }}
                onMouseEnter={e => { e.currentTarget.style.borderColor = '#C4A24C'; e.currentTarget.style.color = '#E3CB86' }}
                onMouseLeave={e => { e.currentTarget.style.borderColor = 'rgba(255,255,255,0.35)'; e.currentTarget.style.color = '#FFFFFF' }}
              >
                Browse Archives
              </Link>
            </div>
          </div>

          {/* Disclaimer */}
          <div style={{ marginTop: '28px', fontSize: '13.5px', color: '#6B7288', lineHeight: 1.6, borderTop: '1px solid #E6E1D6', paddingTop: '16px' }}>
            <strong>Disclaimer:</strong> The opinions and findings expressed in published articles are those of the respective authors and do not necessarily reflect the official views or policies of the Editorial Board or Asgard International Research Publication.
          </div>
        </div>
      </div>
    </>
  )
}
