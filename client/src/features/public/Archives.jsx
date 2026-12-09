import { useState, useEffect, useMemo } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import { publicService } from '../../services/publicService.js'
import { resolveVolumeMonthRange } from '../../shared/utils/publicationMonths'

export default function Archives() {
  const navigate = useNavigate()
  const [archiveData, setArchiveData] = useState([])
  const [searchQuery, setSearchQuery] = useState('')
  const [openIssues, setOpenIssues] = useState({})
  const [expandedAbstracts, setExpandedAbstracts] = useState({})
  const [toast, setToast] = useState({ show: false, message: '', type: 'info' })
  const [loading, setLoading] = useState(true)

  // Show Toast helper
  const showToast = (message, type = 'info') => {
    setToast({ show: true, message, type })
    setTimeout(() => {
      setToast(prev => ({ ...prev, show: false }))
    }, 3800)
  }

  // Fetch real published manuscripts from database on mount
  useEffect(() => {
    let isMounted = true

    async function fetchPublishedData() {
      try {
        const [liveArticles, releasedBooks] = await Promise.all([
          publicService.getPublishedArticles(),
          publicService.getVolumeBooks().catch(() => []),
        ])
        const booksByYearVol = new Map(
          (Array.isArray(releasedBooks) ? releasedBooks : [])
            .filter(b => b?.status === 'published' && b?.download_url)
            .map(b => [`${b.publication_year}-${b.volume}`, b])
        )
        if (isMounted && Array.isArray(liveArticles) && liveArticles.length > 0) {
          // Map real original articles from DB
          const formatted = liveArticles.map(m => {
            const rawDate = m.published_at || m.updated_at
            const formattedDate = rawDate
              ? new Date(rawDate).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
              : 'September 2026'

            const authorsList = (Array.isArray(m.authors) && m.authors.length > 0)
              ? m.authors.map(a => ({
                  name: `${a.first_name || ''} ${a.last_name || ''}`.trim() || 'Author',
                  corresponding: Boolean(a.is_corresponding),
                  affiliation: a.institution || a.department || 'Academic Researcher',
                }))
              : [{ name: 'Editorial Author', corresponding: true, affiliation: 'IJIDCR Editorial Board' }]

            const volStart = Number(m.volume_start_page)
            const volEnd = Number(m.volume_end_page)
            const hasVolRange = Number.isInteger(volStart) && Number.isInteger(volEnd) && volStart >= 1 && volEnd >= volStart
            const paginationLabel =
              m.volume_pagination_label || (hasVolRange ? `Volume Pagination: ${volStart}\u2013${volEnd}` : null)

            return {
              id: String(m.id),
              title: m.title || 'Untitled Manuscript',
              category: m.category || 'Research Article',
              code: m.submission_number || 'IJIDCR-26-0001',
              date: formattedDate,
              status: 'Published · Open Access',
              abstract: m.abstract || 'No structured abstract available for this manuscript.',
              keywords: Array.isArray(m.keywords) ? m.keywords.join(', ') : (m.keywords || 'Computing, Artificial Intelligence, Digital Systems'),
              authors: authorsList,
              pdfUrl: m.download_url || m.file_url || m.pdf_url || '',
              viewUrl: m.view_url || '',
              originalFilename: m.original_filename || '',
              volume: m.volume || 1,
              issue: m.issue || 1,
              publicationYear: m.publication_year || 2026,
              publishedMonthFrom: m.published_month_from || '',
              publishedMonthTo: m.published_month_to || '',
              volumeStartPage: hasVolRange ? volStart : null,
              volumeEndPage: hasVolRange ? volEnd : null,
              volumePaginationLabel: paginationLabel,
              doi: m.doi || null,
              doiUrl: m.doi_url || (m.doi ? `https://doi.org/${m.doi}` : null),
            }
          })

          // Deduplicate by ID
          const uniqueArticles = Array.from(
            new Map(formatted.map(item => [item.id, item])).values()
          )

          // Group articles by volume → issue dynamically
          const volumeMap = new Map()
          for (const art of uniqueArticles) {
            const volKey = art.volume
            const issKey = art.issue
            const year = art.publicationYear

            if (!volumeMap.has(volKey)) {
              volumeMap.set(volKey, { year, issues: new Map() })
            }
            const vol = volumeMap.get(volKey)
            if (!vol.issues.has(issKey)) {
              vol.issues.set(issKey, [])
            }
            vol.issues.get(issKey).push(art)
          }

          // Build archive structure sorted by volume desc, issue desc
          const sortedVolumes = [...volumeMap.entries()].sort((a, b) => b[0] - a[0])
          const dynamicArchive = sortedVolumes.map(([volNum, volData]) => {
            const sortedIssues = [...volData.issues.entries()].sort((a, b) => b[0] - a[0])
            const allVolArticles = sortedIssues.flatMap(([, arts]) => arts)
            const volMonthRange = resolveVolumeMonthRange(allVolArticles)
            const matchedBook = booksByYearVol.get(`${volData.year}-${volNum}`) || null
            return {
              id: `vol-${volNum}`,
              volumeNumber: volNum,
              volumeBook: matchedBook,
              title: volMonthRange
                ? `Volume ${volNum} (${volMonthRange})`
                : `Volume ${volNum} (${volData.year})`,
              year: volData.year,
              meta: volMonthRange
                ? `${volData.year} · ${sortedIssues.length} Issue${sortedIssues.length > 1 ? 's' : ''} Available`
                : `${sortedIssues.length} Issue${sortedIssues.length > 1 ? 's' : ''} Available`,
              issues: sortedIssues.map(([issNum, articles]) => {
                const sortedIssueArticles = [...articles].sort((a, b) => {
                  if (a.volumeStartPage && b.volumeStartPage) return a.volumeStartPage - b.volumeStartPage
                  return 0
                })
                const issueMonthRange = resolveVolumeMonthRange(sortedIssueArticles)
                return {
                  id: `vol-${volNum}-iss-${issNum}`,
                  name: issueMonthRange
                    ? `Issue ${issNum} (${issueMonthRange} ${volData.year})`
                    : `Issue ${issNum} (${volData.year})`,
                  tag: `Volume ${volNum} Issue ${issNum} · Published · Open Access`,
                  articles: sortedIssueArticles,
                }
              }),
            }
          })

          setArchiveData(dynamicArchive)
          if (dynamicArchive.length > 0 && dynamicArchive[0].issues.length > 0) {
            const firstIssueId = dynamicArchive[0].issues[0].id
            setOpenIssues(prev => (Object.keys(prev).length === 0 ? { [firstIssueId]: true } : prev))
          }
        } else if (isMounted && Array.isArray(liveArticles)) {
          setArchiveData([])
        }
      } catch (err) {
        console.warn('Failed to fetch archive dataset:', err)
      } finally {
        if (isMounted) setLoading(false)
      }
    }

    fetchPublishedData()
    return () => { isMounted = false }
  }, [])

  // Toggle issue panel accordion
  const toggleIssue = (issueId) => {
    setOpenIssues(prev => ({
      ...prev,
      [issueId]: !prev[issueId],
    }))
  }

  // Toggle abstract expansion
  const toggleAbstract = (articleId) => {
    setExpandedAbstracts(prev => ({
      ...prev,
      [articleId]: !prev[articleId],
    }))
  }

  // Handle View Article action: navigate to dedicated article-details route
  const handleViewArticle = (articleId) => {
    navigate(`/articles/${articleId}`)
  }

  // Filtered Archive by Search query
  const filteredData = useMemo(() => {
    const q = searchQuery.toLowerCase().trim()
    if (!q) return archiveData

    return archiveData.map(vol => {
      const matchingIssues = vol.issues.map(iss => {
        const matchingArticles = iss.articles.filter(art => {
          const matchTitle = (art.title || '').toLowerCase().includes(q)
          const matchCode = (art.code || '').toLowerCase().includes(q)
          const matchDoi = (art.doi || '').toLowerCase().includes(q)
          const matchKeywords = (art.keywords || '').toLowerCase().includes(q)
          const matchCategory = (art.category || '').toLowerCase().includes(q)
          const matchAuthors = (art.authors || []).some(a => (a.name || '').toLowerCase().includes(q))
          return matchTitle || matchCode || matchDoi || matchKeywords || matchCategory || matchAuthors
        })
        return { ...iss, articles: matchingArticles }
      }).filter(iss => iss.articles.length > 0 || iss.name.toLowerCase().includes(q))

      if (matchingIssues.length > 0 || vol.title.toLowerCase().includes(q)) {
        return { ...vol, issues: matchingIssues.length > 0 ? matchingIssues : vol.issues }
      }
      return null
    }).filter(Boolean)
  }, [archiveData, searchQuery])

  return (
    <div style={{ background: '#FDFCF9', minHeight: '100%', color: '#1C2233', width: '100%' }}>
      {/* ── Page Hero ── */}
      <section
        style={{
          background: '#0B1B3A',
          backgroundImage: 'repeating-linear-gradient(135deg, rgba(196,162,76,0.07) 0 2px, transparent 2px 10px)',
          color: '#FFFFFF',
          padding: 'clamp(44px, 6vw, 68px) clamp(16px, 3vw, 24px) clamp(40px, 5vw, 60px)',
          borderBottom: '2px solid #C4A24C',
          width: '100%',
          boxSizing: 'border-box',
        }}
      >
        <div style={{ maxWidth: '1240px', margin: '0 auto', width: '100%' }}>
          <div
            style={{
              fontFamily: 'Jost, sans-serif',
              fontSize: '11.5px',
              letterSpacing: '0.2em',
              textTransform: 'uppercase',
              color: '#C4A24C',
              marginBottom: '10px',
              fontWeight: 600,
            }}
          >
            {archiveData.length > 0
              ? `${archiveData[0].year} Archive Collection · ${archiveData.map(v => v.title.replace(/ \([^)]+\)/, '')).join(', ')}`
              : '2026 Archive Collection'
            }
          </div>
          <h1
            style={{
              fontFamily: "'Cormorant Garamond', Georgia, serif",
              fontSize: 'clamp(28px, 4.4vw, 44px)',
              fontWeight: 600,
              lineHeight: 1.15,
              margin: '0 0 10px',
            }}
          >
            Journal Archives
          </h1>
          <p
            style={{
              fontFamily: "'Spectral', Georgia, serif",
              fontSize: 'clamp(15px, 1.4vw, 17px)',
              color: '#C3CBDC',
              maxWidth: '680px',
              lineHeight: 1.6,
              margin: 0,
            }}
          >
            Explore our catalog of open-access published volumes, peer-reviewed issues, and scholarly articles.
          </p>
        </div>
      </section>

      {/* ── Main Container ── */}
      <main
        style={{
          maxWidth: '1240px',
          margin: '0 auto',
          padding: 'clamp(28px, 4vw, 44px) clamp(16px, 3vw, 24px) clamp(40px, 5vw, 64px)',
          width: '100%',
          boxSizing: 'border-box',
        }}
      >
        
        {/* Search Bar (Full Width, No Filter Button) */}
        <div
          style={{
            marginBottom: '28px',
            width: '100%',
          }}
        >
          <div style={{ width: '100%', position: 'relative' }}>
            <i
              className="fa-solid fa-magnifying-glass"
              style={{
                position: 'absolute',
                left: '18px',
                top: '50%',
                transform: 'translateY(-50%)',
                color: '#6B7288',
                fontSize: '15px',
              }}
            />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="Search by title, author name, keyword, code..."
              style={{
                width: '100%',
                padding: '14px 18px 14px 48px',
                border: '1px solid #E6E1D6',
                background: '#FFFFFF',
                fontSize: '15px',
                color: '#1C2233',
                outline: 'none',
                fontFamily: 'Jost, sans-serif',
                boxSizing: 'border-box',
                transition: 'border-color 0.2s',
              }}
              onFocus={e => { e.currentTarget.style.borderColor = '#C4A24C' }}
              onBlur={e => { e.currentTarget.style.borderColor = '#E6E1D6' }}
            />
          </div>
        </div>

        {/* Volume Cards Listing */}
        {loading ? (
          <div
            style={{
              textAlign: 'center',
              padding: '48px 20px',
              background: '#FFFFFF',
              border: '1px solid #E6E1D6',
              color: '#6B7288',
              fontSize: '15px',
            }}
          >
            Loading archive records...
          </div>
        ) : filteredData.length === 0 ? (
          <div
            style={{
              textAlign: 'center',
              padding: '48px 20px',
              background: '#FFFFFF',
              border: '1px solid #E6E1D6',
              color: '#6B7288',
              fontStyle: 'italic',
              fontSize: '15px',
            }}
          >
            {searchQuery
              ? `No archive records found matching "${searchQuery}". Try searching by another keyword.`
              : 'No published volume archives are available yet.'}
          </div>
        ) : (
          filteredData.map(vol => {
            const hasAnyOpen = vol.issues.some(issue => openIssues[issue.id])

            return (
              <div
                key={vol.id}
                style={{
                  background: '#FFFFFF',
                  border: '1px solid #E6E1D6',
                  marginBottom: '20px',
                  width: '100%',
                  boxSizing: 'border-box',
                  overflow: 'hidden',
                  transition: 'box-shadow 0.2s, border-color 0.2s',
                }}
              >
                {/* Volume Header (Clean & Clickable) */}
                <div
                  style={{
                    padding: 'clamp(18px, 2.5vw, 24px) clamp(16px, 3vw, 28px)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: '14px',
                    background: hasAnyOpen ? '#F8F9FB' : '#FFFFFF',
                    borderBottom: hasAnyOpen ? '1px solid #EFECE6' : 'none',
                    transition: 'background 0.2s, border-bottom 0.2s',
                  }}
                >
                  <div>
                    <h2
                      style={{
                        fontFamily: "'Cormorant Garamond', Georgia, serif",
                        fontSize: 'clamp(22px, 2.6vw, 26px)',
                        fontWeight: 600,
                        color: '#0B1B3A',
                        margin: '0 0 3px',
                        lineHeight: 1.2,
                      }}
                    >
                      {vol.title}
                    </h2>
                    <div
                      style={{
                        fontFamily: 'Jost, sans-serif',
                        fontSize: '11.5px',
                        letterSpacing: '0.1em',
                        textTransform: 'uppercase',
                        color: '#6B7288',
                        fontWeight: 500,
                      }}
                    >
                      {vol.meta}
                    </div>
                  </div>

                  {/* Issue Trigger Buttons + Released Complete Volume Book Link */}
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                    {vol.volumeBook && vol.volumeBook.status === 'published' && vol.volumeBook.download_url && (
                      <a
                        href={vol.volumeBook.download_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{
                          background: '#C4A24C',
                          border: '1px solid #C4A24C',
                          color: '#0B1B3A',
                          fontFamily: 'Jost, sans-serif',
                          fontSize: '12px',
                          letterSpacing: '0.04em',
                          fontWeight: 700,
                          padding: '8px 14px',
                          textDecoration: 'none',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '6px',
                          borderRadius: '2px',
                        }}
                      >
                        <i className="fa-solid fa-file-pdf" />
                        Download Complete Volume ({vol.volumeBook.total_article_pages} pp.)
                      </a>
                    )}
                    {vol.issues.map(issue => {
                      const isOpen = Boolean(openIssues[issue.id])
                      return (
                        <button
                          key={issue.id}
                          type="button"
                          onClick={() => toggleIssue(issue.id)}
                          style={{
                            background: isOpen ? '#0B1B3A' : '#FDFCF9',
                            border: `1px solid ${isOpen ? '#0B1B3A' : '#E6E1D6'}`,
                            color: isOpen ? '#FFFFFF' : '#0B1B3A',
                            fontFamily: 'Jost, sans-serif',
                            fontSize: '12.5px',
                            letterSpacing: '0.04em',
                            fontWeight: 500,
                            padding: '8px 16px',
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '8px',
                            borderRadius: '2px',
                            transition: 'all 0.15s ease',
                          }}
                        >
                          <span>{issue.name}</span>
                          <i
                            className="fa-solid fa-chevron-down"
                            style={{
                              fontSize: '10px',
                              transform: isOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                              transition: 'transform 0.2s',
                            }}
                          />
                        </button>
                      )
                    })}
                  </div>
                </div>

                {/* Issue Dropdown Panels */}
                {vol.issues.map(issue => {
                  const isOpen = Boolean(openIssues[issue.id])
                  if (!isOpen) return null

                  return (
                    <div
                      key={issue.id}
                      style={{
                        padding: '8px clamp(16px, 3vw, 28px) 20px',
                        background: '#FFFFFF',
                        boxSizing: 'border-box',
                        width: '100%',
                      }}
                    >
                      {/* Issue Tag Header Bar */}
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          padding: '12px 0 10px',
                          borderBottom: '1px solid #E6E1D6',
                          marginBottom: '8px',
                          flexWrap: 'wrap',
                          gap: '6px',
                        }}
                      >
                        <span
                          style={{
                            fontFamily: 'Jost, sans-serif',
                            fontSize: '11.5px',
                            letterSpacing: '0.14em',
                            textTransform: 'uppercase',
                            fontWeight: 600,
                            color: '#9A7B23',
                          }}
                        >
                          {issue.tag}
                        </span>
                        <span
                          style={{
                            fontFamily: 'Jost, sans-serif',
                            fontSize: '11.5px',
                            color: '#6B7288',
                          }}
                        >
                          {issue.articles.length} peer-reviewed articles
                        </span>
                      </div>

                      {/* Articles List */}
                      <div style={{ display: 'grid' }}>
                        {issue.articles.map((art, idx) => {
                          const isAbstractOpen = Boolean(expandedAbstracts[art.id])
                          const isLast = idx === issue.articles.length - 1

                          return (
                            <article
                              key={art.id}
                              style={{
                                padding: '18px 0',
                                borderBottom: isLast ? 'none' : '1px solid #EFECE6',
                                width: '100%',
                                boxSizing: 'border-box',
                              }}
                            >
                              {/* Top metadata line */}
                              <div
                                style={{
                                  display: 'flex',
                                  justifyContent: 'space-between',
                                  alignItems: 'center',
                                  gap: '8px 12px',
                                  flexWrap: 'wrap',
                                  marginBottom: '6px',
                                }}
                              >
                                <Link
                                  to={`/articles/${art.id}`}
                                  style={{
                                    textDecoration: 'none',
                                    fontFamily: 'Jost, sans-serif',
                                    fontSize: '11px',
                                    letterSpacing: '0.14em',
                                    textTransform: 'uppercase',
                                    fontWeight: 600,
                                    color: '#9A7B23',
                                    cursor: 'pointer',
                                  }}
                                >
                                  {art.category}
                                </Link>
                                <div
                                  style={{
                                    display: 'flex',
                                    gap: '8px',
                                    alignItems: 'center',
                                    fontFamily: 'Jost, sans-serif',
                                    fontSize: '11.5px',
                                    color: '#6B7288',
                                    flexWrap: 'wrap',
                                  }}
                                >
                                  <span>{art.code}</span>
                                  <span>·</span>
                                  <span>{art.date}</span>
                                  {art.volumePaginationLabel && (
                                    <>
                                      <span>·</span>
                                      <span style={{ color: '#0B1B3A', fontWeight: 600 }}>
                                        {art.volumePaginationLabel}
                                      </span>
                                    </>
                                  )}
                                  {art.doi && (
                                    <>
                                      <span>·</span>
                                      <a
                                        href={art.doiUrl || `https://doi.org/${art.doi}`}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        onClick={(e) => e.stopPropagation()}
                                        style={{
                                          color: '#0B1B3A',
                                          fontWeight: 600,
                                          textDecoration: 'none',
                                        }}
                                        onMouseEnter={(e) => { e.currentTarget.style.color = '#C4A24C'; e.currentTarget.style.textDecoration = 'underline' }}
                                        onMouseLeave={(e) => { e.currentTarget.style.color = '#0B1B3A'; e.currentTarget.style.textDecoration = 'none' }}
                                      >
                                        https://doi.org/{art.doi}
                                      </a>
                                    </>
                                  )}
                                  <span
                                    style={{
                                      background: '#EAF6EE',
                                      color: '#2B7A4B',
                                      fontWeight: 600,
                                      padding: '1px 7px',
                                      borderRadius: '2px',
                                      fontSize: '10.5px',
                                      textTransform: 'uppercase',
                                      letterSpacing: '0.06em',
                                    }}
                                  >
                                    {art.status}
                                  </span>
                                </div>
                              </div>

                              {/* Title */}
                              <Link
                                to={`/articles/${art.id}`}
                                style={{
                                  textDecoration: 'none',
                                  display: 'block',
                                }}
                              >
                                <h3
                                  style={{
                                    fontFamily: "'Cormorant Garamond', Georgia, serif",
                                    fontSize: 'clamp(19px, 2.2vw, 22px)',
                                    fontWeight: 600,
                                    color: '#0B1B3A',
                                    lineHeight: 1.3,
                                    margin: '0 0 8px',
                                    cursor: 'pointer',
                                    transition: 'color 0.15s',
                                  }}
                                  onMouseEnter={e => { e.currentTarget.style.color = '#9A7B23' }}
                                  onMouseLeave={e => { e.currentTarget.style.color = '#0B1B3A' }}
                                >
                                  {art.title}
                                </h3>
                              </Link>

                              {/* Authors */}
                              <div
                                style={{
                                  display: 'flex',
                                  flexWrap: 'wrap',
                                  gap: '6px 8px',
                                  alignItems: 'center',
                                  marginBottom: '10px',
                                  fontSize: '14.5px',
                                  color: '#3A4157',
                                }}
                              >
                                {(art.authors || []).map((a, aIdx) => (
                                  <span key={aIdx} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                                    <span style={{ fontStyle: 'italic', color: '#1C2233' }}>{a.name || a}</span>
                                    {a.corresponding && (
                                      <span
                                        style={{
                                          background: '#FFFDF5',
                                          border: '1px solid #C4A24C',
                                          color: '#9A7B23',
                                          fontFamily: 'Jost, sans-serif',
                                          fontSize: '10px',
                                          fontWeight: 600,
                                          letterSpacing: '0.05em',
                                          textTransform: 'uppercase',
                                          padding: '1px 5px',
                                          borderRadius: '2px',
                                          fontStyle: 'normal',
                                        }}
                                      >
                                        <i className="fa-solid fa-envelope" style={{ fontSize: '8.5px', marginRight: '3px' }} />
                                        Corresponding
                                      </span>
                                    )}
                                    {aIdx < (art.authors || []).length - 1 && <span style={{ color: '#C9CEDC' }}>·</span>}
                                  </span>
                                ))}
                              </div>

                              {/* Abstract Accordion Toggle */}
                              <button
                                type="button"
                                onClick={() => toggleAbstract(art.id)}
                                style={{
                                  background: 'transparent',
                                  border: 'none',
                                  color: '#9A7B23',
                                  fontSize: '12px',
                                  fontFamily: 'Jost, sans-serif',
                                  fontWeight: 500,
                                  cursor: 'pointer',
                                  textDecoration: 'underline',
                                  textUnderlineOffset: '3px',
                                  padding: 0,
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '5px',
                                  marginBottom: '10px',
                                }}
                              >
                                <i className="fa-solid fa-file-lines" />
                                <span>{isAbstractOpen ? 'Hide Abstract' : 'Show Abstract & Keywords'}</span>
                              </button>

                              {/* Structured Abstract Panel */}
                              {isAbstractOpen && (
                                <div
                                  style={{
                                    fontSize: '14px',
                                    color: '#3A4157',
                                    lineHeight: 1.6,
                                    background: '#F8F9FB',
                                    borderLeft: '3px solid #C4A24C',
                                    padding: '12px 16px',
                                    margin: '6px 0 14px',
                                    boxSizing: 'border-box',
                                  }}
                                >
                                  <p style={{ margin: '0 0 6px' }}>
                                    <strong style={{ color: '#0B1B3A' }}>Abstract:</strong> {art.abstract}
                                  </p>
                                  <p style={{ fontSize: '13px', color: '#6B7288', margin: 0 }}>
                                    <strong style={{ color: '#0B1B3A' }}>Keywords:</strong> {art.keywords}
                                  </p>
                                </div>
                              )}

                              {/* Action Button: View Article */}
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '10px',
                                  flexWrap: 'wrap',
                                  marginTop: '6px',
                                }}
                              >
                                <Link
                                  to={`/articles/${art.id}`}
                                  style={{
                                    fontFamily: 'Jost, sans-serif',
                                    fontSize: '12px',
                                    letterSpacing: '0.06em',
                                    textTransform: 'uppercase',
                                    fontWeight: 600,
                                    padding: '7px 16px',
                                    border: '1px solid #0B1B3A',
                                    background: '#0B1B3A',
                                    color: '#FFFFFF',
                                    textDecoration: 'none',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '6px',
                                    borderRadius: '2px',
                                    transition: 'background 0.15s',
                                  }}
                                  onMouseEnter={e => { e.currentTarget.style.background = '#182C54'; e.currentTarget.style.borderColor = '#182C54' }}
                                  onMouseLeave={e => { e.currentTarget.style.background = '#0B1B3A'; e.currentTarget.style.borderColor = '#0B1B3A' }}
                                >
                                  <i className="fa-regular fa-eye" /> View Article
                                </Link>
                              </div>
                            </article>
                          )
                        })}
                      </div>
                    </div>
                  )
                })}
              </div>
            )
          })
        )}
      </main>

      {/* ── Toast Notification ── */}
      {toast.show && (
        <div
          style={{
            position: 'fixed',
            bottom: '24px',
            right: '24px',
            background: toast.type === 'warning' ? '#4A1D0B' : '#071228',
            color: '#FFFFFF',
            padding: '12px 18px',
            borderLeft: `3px solid ${toast.type === 'warning' ? '#E67E22' : '#C4A24C'}`,
            boxShadow: '0 4px 20px rgba(0,0,0,0.3)',
            fontFamily: 'Jost, sans-serif',
            fontSize: '13px',
            zIndex: 2000,
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            maxWidth: '400px',
            lineHeight: 1.5,
          }}
        >
          <i
            className={
              toast.type === 'warning'
                ? 'fa-solid fa-triangle-exclamation'
                : 'fa-solid fa-circle-check'
            }
            style={{ color: toast.type === 'warning' ? '#E67E22' : '#C4A24C', fontSize: '15px' }}
          />
          <span>{toast.message}</span>
        </div>
      )}
    </div>
  )
}
