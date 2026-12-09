/**
 * Pure pagination calculation, ordering, and label formatting utilities
 * for IJIDCR Volume Books and individual article Volume Pagination metadata.
 */

export const EN_DASH = '\u2013'

/**
 * Formats an integer start/end page range using an en dash (e.g. "3–4", "1–1").
 * Returns null if startPage or endPage is missing or invalid.
 */
export function formatVolumePaginationRange(startPage, endPage) {
  const start = Number(startPage)
  const end = Number(endPage)
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
    return null
  }
  return `${start}${EN_DASH}${end}`
}

/**
 * Formats the exact individual article metadata label: "Volume Pagination: start–end".
 * Returns null if startPage or endPage is missing or invalid.
 */
export function formatVolumePaginationLabel(startPage, endPage) {
  const range = formatVolumePaginationRange(startPage, endPage)
  return range ? `Volume Pagination: ${range}` : null
}

/**
 * Converts a positive integer into lowercase Roman numerals (i, ii, iii, iv, ...).
 */
export function toRomanNumeral(num) {
  const n = Number(num)
  if (!Number.isInteger(n) || n < 1) return ''
  const table = [
    [1000, 'm'],
    [900, 'cm'],
    [500, 'd'],
    [400, 'cd'],
    [100, 'c'],
    [90, 'xc'],
    [50, 'l'],
    [40, 'xl'],
    [10, 'x'],
    [9, 'ix'],
    [5, 'v'],
    [4, 'iv'],
    [1, 'i'],
  ]
  let rem = n
  let out = ''
  for (const [val, sym] of table) {
    while (rem >= val) {
      out += sym
      rem -= val
    }
  }
  return out
}

/**
 * Deterministic default sort order for articles within a volume:
 * issue ASC, then published_at ASC, then publication_id / manuscript_id ASC.
 */
export function sortArticlesForVolume(articles = []) {
  return [...articles].sort((a, b) => {
    const issueA = Number(a.issue) || 1
    const issueB = Number(b.issue) || 1
    if (issueA !== issueB) return issueA - issueB

    const timeA = a.published_at ? new Date(a.published_at).getTime() : 0
    const timeB = b.published_at ? new Date(b.published_at).getTime() : 0
    const safeA = Number.isFinite(timeA) ? timeA : 0
    const safeB = Number.isFinite(timeB) ? timeB : 0
    if (safeA !== safeB) return safeA - safeB

    const idA = String(a.publication_id || a.manuscript_id || a.id || '')
    const idB = String(b.publication_id || b.manuscript_id || b.id || '')
    return idA.localeCompare(idB)
  })
}

/**
 * Applies a manual article order (array of manuscript IDs) against eligible articles.
 * Rejects duplicates, unknown IDs, or incomplete order lists when strict=true.
 */
export function applyManualArticleOrder(articles = [], orderedManuscriptIds = [], { strict = true } = {}) {
  if (!Array.isArray(orderedManuscriptIds) || orderedManuscriptIds.length === 0) {
    return sortArticlesForVolume(articles)
  }

  const byId = new Map()
  for (const art of articles) {
    const key = String(art.manuscript_id || art.id)
    if (byId.has(key)) {
      throw new Error(`Duplicate eligible article detected: ${key}`)
    }
    byId.set(key, art)
  }

  const seen = new Set()
  const ordered = []
  for (const rawId of orderedManuscriptIds) {
    const id = String(rawId)
    if (seen.has(id)) {
      throw new Error(`Duplicate manuscript ID in article order: ${id}`)
    }
    const found = byId.get(id)
    if (!found) {
      throw new Error(`Manuscript ${id} does not belong to this volume or is not eligible`)
    }
    seen.add(id)
    ordered.push(found)
  }

  if (strict && ordered.length !== articles.length) {
    const missing = articles
      .filter((a) => !seen.has(String(a.manuscript_id || a.id)))
      .map((a) => a.submission_number || a.manuscript_id || a.id)
    throw new Error(`Article order is missing eligible volume article(s): ${missing.join(', ')}`)
  }

  // If non-strict (e.g. partial saved draft order after a new article was published),
  // append newly published articles in deterministic default order.
  if (!strict && ordered.length < articles.length) {
    const remaining = sortArticlesForVolume(
      articles.filter((a) => !seen.has(String(a.manuscript_id || a.id)))
    )
    ordered.push(...remaining)
  }

  return ordered
}

/**
 * Pure continuous volume pagination calculator.
 * Reads actualPdfPageCount from each ordered article and assigns continuous
 * 1-based page ranges independent of front-matter/TOC pages.
 *
 * @param {Array<Object>} orderedArticles - Ordered list of validated articles with actualPdfPageCount
 * @param {Object} [expectedVolume] - Optional { publication_year, volume } to validate membership
 * @returns {{ items: Array<Object>, totalArticles: number, totalArticlePages: number }}
 */
export function calculateVolumePagination(orderedArticles = [], expectedVolume = null) {
  if (!Array.isArray(orderedArticles) || orderedArticles.length === 0) {
    throw new Error('At least one eligible published article is required to calculate volume pagination.')
  }

  const seenManuscripts = new Set()
  const seenPublications = new Set()
  let nextPage = 1
  const items = []

  for (let i = 0; i < orderedArticles.length; i++) {
    const article = orderedArticles[i]
    const msKey = article.manuscript_id ? String(article.manuscript_id) : null
    const pubKey = article.publication_id ? String(article.publication_id) : null

    if (msKey) {
      if (seenManuscripts.has(msKey)) {
        throw new Error(`Duplicate manuscript in volume pagination: ${msKey}`)
      }
      seenManuscripts.add(msKey)
    }
    if (pubKey) {
      if (seenPublications.has(pubKey)) {
        throw new Error(`Duplicate publication in volume pagination: ${pubKey}`)
      }
      seenPublications.add(pubKey)
    }

    if (expectedVolume) {
      if (
        expectedVolume.publication_year !== undefined &&
        Number(article.publication_year) !== Number(expectedVolume.publication_year)
      ) {
        throw new Error(
          `Article ${article.submission_number || msKey || i + 1} belongs to year ${article.publication_year}, expected ${expectedVolume.publication_year}.`
        )
      }
      if (
        expectedVolume.volume !== undefined &&
        Number(article.volume) !== Number(expectedVolume.volume)
      ) {
        throw new Error(
          `Article ${article.submission_number || msKey || i + 1} belongs to volume ${article.volume}, expected ${expectedVolume.volume}.`
        )
      }
    }

    const pageCount = Number(article.actualPdfPageCount ?? article.page_count)
    if (!Number.isInteger(pageCount) || pageCount < 1) {
      throw new Error(
        `Invalid PDF page count (${article.actualPdfPageCount ?? article.page_count}) for article ${article.submission_number || msKey || i + 1}.`
      )
    }

    const startPage = nextPage
    const endPage = startPage + pageCount - 1
    nextPage = endPage + 1

    items.push({
      ...article,
      article_order: i + 1,
      start_page: startPage,
      end_page: endPage,
      page_count: pageCount,
      volume_pagination_range: formatVolumePaginationRange(startPage, endPage),
      volume_pagination_label: formatVolumePaginationLabel(startPage, endPage),
    })
  }

  return {
    items,
    totalArticles: items.length,
    totalArticlePages: nextPage - 1,
  }
}
