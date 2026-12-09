import crypto from 'crypto'
import { execFileSync } from 'child_process'
import { promises as fs } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { PDFDocument, rgb, StandardFonts, PDFName, PDFArray, PDFDict, PDFRef, PDFRawStream, decodePDFRawStream } from 'pdf-lib'
import * as fontkitModule from 'fontkit'
import { DOMParser } from '@xmldom/xmldom'
import {
  formatVolumePaginationRange,
  toRomanNumeral,
  EN_DASH,
} from './volume-pagination.utils.js'
import {
  formatIssnString,
  formatJournalTitleLines,
} from './published-manuscript.renderer.js'

const fontkit = fontkitModule.default || fontkitModule

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const EB_GARAMOND_REGULAR_PATH = path.join(__dirname, '../../assets/fonts/EBGaramond-Regular.ttf')
const EB_GARAMOND_BOLD_PATH = path.join(__dirname, '../../assets/fonts/EBGaramond12-Bold.otf')
const VOLUME_BOOK_LOGO_PATH = path.join(__dirname, '../../assets/volume-book-logo.png')
const JOURNAL_FAVICON_PATH = path.join(__dirname, '../../assets/favicon-logo.png')
const FALLBACK_LOGO_PATH = path.join(__dirname, '../../assets/journal-logo.png')

const NAVY = rgb(11 / 255, 27 / 255, 58 / 255)
const GOLD = rgb(196 / 255, 162 / 255, 76 / 255)
const DARK_GOLD = rgb(154 / 255, 123 / 255, 35 / 255)
const MUTED = rgb(90 / 255, 101 / 255, 114 / 255)
const BODY_TEXT = rgb(28 / 255, 34 / 255, 51 / 255)
const RULE_GREY = rgb(220 / 255, 215 / 255, 204 / 255)
const SOFT_BG = rgb(248 / 255, 249 / 255, 251 / 255)
const WHITE = rgb(1, 1, 1)

const A4_WIDTH = 595.28
const A4_HEIGHT = 841.89

let cachedRegularFont = null
let cachedBoldFont = null
let cachedBoldFontKit = null
let cachedFaviconBytes = null

async function loadFonts(doc) {
  if (fontkit && typeof doc.registerFontkit === 'function') {
    doc.registerFontkit(fontkit)
  }
  if (!cachedRegularFont) {
    try {
      cachedRegularFont = await fs.readFile(EB_GARAMOND_REGULAR_PATH)
    } catch {
      cachedRegularFont = null
    }
  }
  if (!cachedBoldFont) {
    try {
      cachedBoldFont = await fs.readFile(EB_GARAMOND_BOLD_PATH)
      cachedBoldFontKit = fontkit ? fontkit.create(cachedBoldFont) : null
    } catch {
      cachedBoldFont = null
      cachedBoldFontKit = null
    }
  }

  const fontRegular = cachedRegularFont
    ? await doc.embedFont(cachedRegularFont)
    : await doc.embedFont(StandardFonts.TimesRoman)
  const fontBold = cachedBoldFont
    ? await doc.embedFont(cachedBoldFont)
    : await doc.embedFont(StandardFonts.TimesRomanBold)

  return { fontRegular, fontBold }
}

function selectFontForText(text, preferredFont, fallbackFont) {
  if (!cachedBoldFontKit || preferredFont === fallbackFont) return preferredFont
  for (const ch of String(text || '')) {
    const cp = ch.codePointAt(0)
    if (cp !== undefined && !cachedBoldFontKit.hasGlyphForCodePoint(cp)) {
      return fallbackFont
    }
  }
  return preferredFont
}

async function embedJournalEmblem(doc) {
  if (!cachedFaviconBytes) {
    for (const p of [VOLUME_BOOK_LOGO_PATH, JOURNAL_FAVICON_PATH, FALLBACK_LOGO_PATH]) {
      try {
        cachedFaviconBytes = await fs.readFile(p)
        break
      } catch {
        // try next
      }
    }
  }
  if (!cachedFaviconBytes) return null
  try {
    return await doc.embedPng(cachedFaviconBytes)
  } catch {
    try {
      return await doc.embedJpg(cachedFaviconBytes)
    } catch {
      return null
    }
  }
}

/**
 * Validates raw PDF bytes by checking PDF magic header, loading via pdf-lib
 * (rejecting encrypted/corrupt PDFs), and confirming pageCount >= 1.
 *
 * @param {Buffer} pdfBuffer
 * @param {string} [label='article PDF']
 * @returns {Promise<{ pageCount: number, sha256Checksum: string }>}
 */
export async function inspectAndValidatePdfBuffer(pdfBuffer, label = 'article PDF') {
  if (!Buffer.isBuffer(pdfBuffer) || pdfBuffer.length === 0) {
    throw new Error(`Invalid ${label}: PDF buffer is empty or missing.`)
  }

  const magic = pdfBuffer.slice(0, 5).toString('utf-8')
  if (!magic.startsWith('%PDF-')) {
    throw new Error(`Invalid ${label}: file does not have a valid %PDF- signature.`)
  }

  let pdfDoc
  let pageCount
  try {
    pdfDoc = await PDFDocument.load(pdfBuffer, { ignoreEncryption: false })
    pageCount = pdfDoc.getPageCount()
  } catch (err) {
    const msg = String(err?.message || '')
    if (/encrypt|password/i.test(msg)) {
      throw new Error(`Unsupported ${label}: password-protected or encrypted PDFs cannot be merged.`)
    }
    throw new Error(`Corrupt or unreadable ${label}: ${msg || 'unable to parse PDF'}`)
  }

  if (!Number.isInteger(pageCount) || pageCount < 1) {
    throw new Error(`Invalid ${label}: PDF contains zero pages.`)
  }

  const sha256Checksum = crypto.createHash('sha256').update(pdfBuffer).digest('hex')
  return { pageCount, sha256Checksum }
}

/**
 * Uses pdftotext -bbox to detect bottom-right local page number text boxes
 * ("Page 1", "Page 1 of 2", etc.) so the combined volume book can replace them
 * cleanly without overlapping local and volume page numbers.
 *
 * Returns null if pdftotext is unavailable, or an array of boxes per page.
 */
export function detectLocalFooterPageNumberBoxes(pdfBuffer) {
  if (!Buffer.isBuffer(pdfBuffer) || pdfBuffer.length === 0) return null

  try {
    const xml = execFileSync('pdftotext', ['-bbox', '-', '-'], {
      input: pdfBuffer,
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'ignore'],
      maxBuffer: 20 * 1024 * 1024,
    })

    const domDoc = new DOMParser().parseFromString(xml, 'text/xml')
    const pageEls = Array.from(domDoc.getElementsByTagName('page'))

    return pageEls.map((pageEl) => {
      const pageWidth = parseFloat(pageEl.getAttribute('width')) || A4_WIDTH
      const pageHeight = parseFloat(pageEl.getAttribute('height')) || A4_HEIGHT
      const words = Array.from(pageEl.getElementsByTagName('word'))
        .map((w) => ({
          text: (w.textContent || '').trim(),
          xMin: parseFloat(w.getAttribute('xMin')),
          yMin: parseFloat(w.getAttribute('yMin')),
          xMax: parseFloat(w.getAttribute('xMax')),
          yMax: parseFloat(w.getAttribute('yMax')),
        }))
        .filter((w) =>
          w.text &&
          [w.xMin, w.yMin, w.xMax, w.yMax].every(Number.isFinite) &&
          w.yMin > pageHeight - 60 &&
          w.xMin > pageWidth * 0.30
        )

      const rightPageTokens = words.filter(
        (w) => w.xMin > pageWidth * 0.6 && /^(page|of|\d+)$/i.test(w.text)
      )
      const centeredNumberTokens = words.filter(
        (w) =>
          w.xMin >= pageWidth * 0.30 &&
          w.xMax <= pageWidth * 0.70 &&
          /^(page|of|\d{1,4})$/i.test(w.text)
      )

      const hasRightPageLabel =
        rightPageTokens.some((w) => /^page$/i.test(w.text)) &&
        rightPageTokens.some((w) => /^\d+$/.test(w.text))

      const hasCenteredNumber = centeredNumberTokens.some((w) => /^\d{1,4}$/.test(w.text))

      const boxes = []
      const toBox = (tokens) => {
        const xMin = Math.min(...tokens.map((w) => w.xMin))
        const xMax = Math.max(...tokens.map((w) => w.xMax))
        const yMin = Math.min(...tokens.map((w) => w.yMin))
        const yMax = Math.max(...tokens.map((w) => w.yMax))
        return {
          x: xMin,
          y: pageHeight - yMax,
          width: Math.max(16, xMax - xMin),
          height: Math.max(10, yMax - yMin),
          baselineY: pageHeight - yMax + 2,
        }
      }

      if (hasRightPageLabel) boxes.push(toBox(rightPageTokens))
      if (hasCenteredNumber) boxes.push(toBox(centeredNumberTokens))

      return boxes
    })
  } catch {
    return null
  }
}

/**
 * Detects any inline "Volume Pagination: X–Y" (and optional "|" separator)
 * in the Page 1 top metadata header so Complete Volume compilation removes it cleanly
 * while keeping Article ID, Vol/Issue, DOI, and journal branding untouched.
 */
export function detectHeaderVolumePaginationBox(pdfBuffer) {
  if (!Buffer.isBuffer(pdfBuffer) || pdfBuffer.length === 0) return null

  try {
    const xml = execFileSync('pdftotext', ['-bbox', '-f', '1', '-l', '1', '-', '-'], {
      input: pdfBuffer,
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'ignore'],
      maxBuffer: 10 * 1024 * 1024,
    })

    const domDoc = new DOMParser().parseFromString(xml, 'text/xml')
    const pageEl = domDoc.getElementsByTagName('page')[0]
    if (!pageEl) return null

    const pageHeight = parseFloat(pageEl.getAttribute('height')) || A4_HEIGHT
    const words = Array.from(pageEl.getElementsByTagName('word'))
      .map((w) => ({
        text: (w.textContent || '').trim(),
        xMin: parseFloat(w.getAttribute('xMin')),
        yMin: parseFloat(w.getAttribute('yMin')),
        xMax: parseFloat(w.getAttribute('xMax')),
        yMax: parseFloat(w.getAttribute('yMax')),
      }))
      .filter((w) => w.text && [w.xMin, w.yMin, w.xMax, w.yMax].every(Number.isFinite) && w.yMin < 240)

    for (let i = 0; i < words.length - 1; i++) {
      if (words[i].text === 'Volume' && /^Pagination:?$/i.test(words[i + 1].text)) {
        const lineY = words[i].yMin
        const matched = [words[i], words[i + 1]]

        // Include optional "|" separator immediately before "Volume" on same header row
        if (i > 0 && words[i - 1].text === '|' && Math.abs(words[i - 1].yMin - lineY) < 4) {
          matched.push(words[i - 1])
        }

        // Include trailing page range token(s) on same header row (e.g. "1–2")
        for (let j = i + 2; j < Math.min(words.length, i + 5); j++) {
          if (Math.abs(words[j].yMin - lineY) >= 4) break
          if (/^[\d\u2013\u2014-]+$/.test(words[j].text)) {
            matched.push(words[j])
          } else {
            break
          }
        }

        const xMin = Math.min(...matched.map((w) => w.xMin))
        const xMax = Math.max(...matched.map((w) => w.xMax))
        const yMin = Math.min(...matched.map((w) => w.yMin))
        const yMax = Math.max(...matched.map((w) => w.yMax))

        return {
          x: xMin,
          y: pageHeight - yMax,
          width: Math.max(20, xMax - xMin),
          height: Math.max(8, yMax - yMin),
        }
      }
    }

    return null
  } catch {
    return null
  }
}

/**
 * Wraps text into lines fitting within maxWidth. Breaks overlong words if needed.
 */
export function wrapTextLines(text, font, fontSize, maxWidth) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  if (!clean) return []

  const words = clean.split(' ')
  const lines = []
  let current = ''

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word
    if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
      current = candidate
      continue
    }

    if (current) {
      lines.push(current)
      current = ''
    }

    if (font.widthOfTextAtSize(word, fontSize) <= maxWidth) {
      current = word
    } else {
      // Break long token (e.g. long URL/DOI) across lines
      let chunk = ''
      for (const ch of word) {
        if (font.widthOfTextAtSize(chunk + ch, fontSize) <= maxWidth) {
          chunk += ch
        } else {
          if (chunk) lines.push(chunk)
          chunk = ch
        }
      }
      current = chunk
    }
  }

  if (current) lines.push(current)
  return lines
}

function formatAuthorsForToc(authors = []) {
  if (!Array.isArray(authors) || authors.length === 0) return ''
  return authors
    .map((a) => {
      if (typeof a === 'string') return a.trim()
      return [a.first_name, a.last_name].filter(Boolean).join(' ').trim() || a.name || ''
    })
    .filter(Boolean)
    .join(', ')
}

function drawCenteredText(page, text, y, font, size, color, pageWidth = A4_WIDTH) {
  const w = font.widthOfTextAtSize(text, size)
  page.drawText(text, {
    x: Math.max(36, (pageWidth - w) / 2),
    y,
    size,
    font,
    color,
  })
}

/**
 * Renders the Volume Book Cover page (preliminary page 1, unnumbered).
 */
async function renderCoverPage(doc, {
  publicationYear,
  volume,
  version,
  journal,
  articles,
  totalArticlePages,
  generatedAt,
  fonts,
  emblemImg,
}) {
  const { fontRegular, fontBold } = fonts
  const page = doc.addPage([A4_WIDTH, A4_HEIGHT])
  const width = A4_WIDTH
  const height = A4_HEIGHT

  // Outer Navy frame & inner Gold border
  page.drawRectangle({
    x: 24,
    y: 24,
    width: width - 48,
    height: height - 48,
    borderColor: NAVY,
    borderWidth: 2,
    color: WHITE,
  })
  page.drawRectangle({
    x: 30,
    y: 30,
    width: width - 60,
    height: height - 60,
    borderColor: GOLD,
    borderWidth: 1,
  })

  // Top Navy masthead band
  const bandHeight = 165
  page.drawRectangle({
    x: 30,
    y: height - 30 - bandHeight,
    width: width - 60,
    height: bandHeight,
    color: NAVY,
  })
  page.drawLine({
    start: { x: 30, y: height - 30 - bandHeight },
    end: { x: width - 30, y: height - 30 - bandHeight },
    thickness: 2.5,
    color: GOLD,
  })

  let yCursor = height - 58
  if (emblemImg) {
    const logoSize = 48
    const logoW = (emblemImg.width / emblemImg.height) * logoSize
    page.drawImage(emblemImg, {
      x: (width - logoW) / 2,
      y: yCursor - logoSize + 12,
      width: logoW,
      height: logoSize,
    })
    yCursor -= 54
  } else {
    yCursor -= 12
  }

  const journalName =
    journal.name ||
    'INTERNATIONAL JOURNAL OF INTELLIGENT DIGITAL COMPUTING RESEARCH (IJIDCR)'
  const titleLines = formatJournalTitleLines(journalName)
  for (const line of titleLines) {
    drawCenteredText(page, line, yCursor, fontBold, 13.5, WHITE, width)
    yCursor -= 18
  }

  const publisherText = journal.publisher_name
    ? (journal.publisher_name.trim().toLowerCase().startsWith('published by')
        ? journal.publisher_name.trim()
        : `Published by ${journal.publisher_name.trim()}`)
    : 'Published by ASGARD INTERNATIONAL RESEARCH PUBLICATION'
  drawCenteredText(page, publisherText, yCursor - 2, fontRegular, 9.5, GOLD, width)

  const issnString = formatIssnString(journal)
  if (issnString) {
    drawCenteredText(page, issnString, yCursor - 17, fontRegular, 8.5, rgb(210 / 255, 218 / 255, 232 / 255), width)
  }

  // Central Volume Block
  const uniqueIssues = [...new Set(articles.map((a) => Number(a.issue)).filter((n) => Number.isInteger(n) && n >= 1))].sort((a, b) => a - b)
  const issueLabel = uniqueIssues.length === 1
    ? `Issue ${uniqueIssues[0]}`
    : uniqueIssues.length > 1
      ? `Issues ${uniqueIssues.join(', ')}`
      : 'Issue 1'

  const centerBoxY = 390
  const centerBoxH = 210
  page.drawRectangle({
    x: 68,
    y: centerBoxY,
    width: width - 136,
    height: centerBoxH,
    color: SOFT_BG,
    borderColor: GOLD,
    borderWidth: 1,
  })
  page.drawLine({
    start: { x: 68, y: centerBoxY + centerBoxH },
    end: { x: width - 68, y: centerBoxY + centerBoxH },
    thickness: 3,
    color: NAVY,
  })

  drawCenteredText(page, 'COMPLETE VOLUME COMPILATION', centerBoxY + 170, fontBold, 11, DARK_GOLD, width)
  drawCenteredText(page, `Volume ${volume} (${publicationYear})`, centerBoxY + 132, fontBold, 28, NAVY, width)
  drawCenteredText(page, issueLabel, centerBoxY + 102, fontBold, 14, BODY_TEXT, width)

  page.drawLine({
    start: { x: 160, y: centerBoxY + 86 },
    end: { x: width - 160, y: centerBoxY + 86 },
    thickness: 0.75,
    color: GOLD,
  })

  const totalRangeLabel = formatVolumePaginationRange(1, totalArticlePages) || `1${EN_DASH}${totalArticlePages}`
  drawCenteredText(
    page,
    `Research Articles: ${articles.length}   |   Article Pagination: ${totalRangeLabel}`,
    centerBoxY + 58,
    fontRegular,
    11.5,
    BODY_TEXT,
    width
  )

  const compiledDate = new Date(generatedAt || Date.now()).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })
  drawCenteredText(
    page,
    `Edition: Version ${version}   ·   Compiled ${compiledDate}`,
    centerBoxY + 34,
    fontRegular,
    10,
    MUTED,
    width
  )

  // Bottom open-access & website block
  drawCenteredText(
    page,
    'Open Access · Double-Blind Peer-Reviewed International Journal',
    108,
    fontBold,
    10.5,
    NAVY,
    width
  )
  const website = journal.website_url || 'https://ijidcr-asgard.in/'
  drawCenteredText(page, website, 88, fontRegular, 9.5, MUTED, width)

  return page
}

function drawTocHeaderAndFooter(page, {
  journalShortName,
  publicationYear,
  volume,
  romanLabel,
  isContinuation,
  fonts,
}) {
  const { fontRegular, fontBold } = fonts
  const margin = 48
  const width = A4_WIDTH
  const height = A4_HEIGHT

  // Header
  const leftHead = `${journalShortName} · Volume ${volume} (${publicationYear})`
  page.drawText(leftHead, {
    x: margin,
    y: height - 42,
    size: 9,
    font: fontBold,
    color: NAVY,
  })

  const rightHead = 'TABLE OF CONTENTS'
  const rightHeadW = fontBold.widthOfTextAtSize(rightHead, 9)
  page.drawText(rightHead, {
    x: width - margin - rightHeadW,
    y: height - 42,
    size: 9,
    font: fontBold,
    color: DARK_GOLD,
  })

  page.drawLine({
    start: { x: margin, y: height - 50 },
    end: { x: width - margin, y: height - 50 },
    thickness: 1,
    color: GOLD,
  })

  let startY = height - 80
  if (!isContinuation) {
    page.drawText('Table of Contents', {
      x: margin,
      y: height - 78,
      size: 20,
      font: fontBold,
      color: NAVY,
    })
    page.drawText(
      `Volume ${volume} (${publicationYear}) — Complete Research Paper Index`,
      {
        x: margin,
        y: height - 96,
        size: 10,
        font: fontRegular,
        color: MUTED,
      }
    )
    page.drawLine({
      start: { x: margin, y: height - 106 },
      end: { x: width - margin, y: height - 106 },
      thickness: 0.75,
      color: NAVY,
    })
    startY = height - 126
  }

  // Footer
  page.drawLine({
    start: { x: margin, y: 42 },
    end: { x: width - margin, y: 42 },
    thickness: 0.5,
    color: RULE_GREY,
  })
  page.drawText(`ASGARD · ${journalShortName}`, {
    x: margin,
    y: 28,
    size: 8.5,
    font: fontBold,
    color: NAVY,
  })
  const romanW = fontBold.widthOfTextAtSize(romanLabel, 9)
  page.drawText(romanLabel, {
    x: width - margin - romanW,
    y: 28,
    size: 9,
    font: fontBold,
    color: NAVY,
  })

  return startY
}

/**
 * Generates multi-page Table of Contents and returns recorded TOC link placements
 * so internal GoTo links can be wired once article pages are appended.
 */
function renderTableOfContents(doc, {
  journalShortName,
  publicationYear,
  volume,
  articles,
  fonts,
}) {
  const { fontRegular, fontBold } = fonts
  const margin = 48
  const rightEdge = A4_WIDTH - margin
  const rangeColumnWidth = 68
  const titleMaxWidth = rightEdge - margin - rangeColumnWidth - 14
  const bottomLimit = 62

  const tocLinkPlacements = []
  let prelimPageNumber = 2 // Cover is i (unprinted), first TOC page is ii
  let currentPage = doc.addPage([A4_WIDTH, A4_HEIGHT])
  let y = drawTocHeaderAndFooter(currentPage, {
    journalShortName,
    publicationYear,
    volume,
    romanLabel: toRomanNumeral(prelimPageNumber),
    isContinuation: false,
    fonts,
  })

  const uniqueIssues = new Set(articles.map((a) => Number(a.issue)))
  const showIssueHeaders = uniqueIssues.size > 1
  let lastIssue = null

  for (let idx = 0; idx < articles.length; idx++) {
    const art = articles[idx]
    const issueNum = Number(art.issue) || 1
    const needIssueHeader = showIssueHeaders && issueNum !== lastIssue

    const titleText = `${idx + 1}. ${art.title || 'Untitled Manuscript'}`
    const titleFont = selectFontForText(titleText, fontBold, fontRegular)
    const titleLines = wrapTextLines(titleText, titleFont, 10.5, titleMaxWidth)
    const authorsText = formatAuthorsForToc(art.authors)
    const authorLines = authorsText ? wrapTextLines(authorsText, fontRegular, 9, titleMaxWidth) : []
    const metaParts = []
    if (art.submission_number) metaParts.push(`Article ID: ${art.submission_number}`)
    metaParts.push(`Issue ${issueNum}`)
    if (art.doi_url || art.doi) {
      const doiVal = art.doi_url || (String(art.doi).startsWith('http') ? art.doi : `https://doi.org/${art.doi}`)
      metaParts.push(`DOI: ${doiVal}`)
    }
    const metaLines = wrapTextLines(metaParts.join('  ·  '), fontRegular, 8, titleMaxWidth)

    const issueHeaderHeight = needIssueHeader ? 22 : 0
    const blockHeight =
      issueHeaderHeight +
      titleLines.length * 13.5 +
      (authorLines.length > 0 ? authorLines.length * 11.5 + 2 : 0) +
      metaLines.length * 10.5 +
      14

    if (y - blockHeight < bottomLimit) {
      prelimPageNumber += 1
      currentPage = doc.addPage([A4_WIDTH, A4_HEIGHT])
      y = drawTocHeaderAndFooter(currentPage, {
        journalShortName,
        publicationYear,
        volume,
        romanLabel: toRomanNumeral(prelimPageNumber),
        isContinuation: true,
        fonts,
      })
      // Re-display issue header on new page if starting a new issue
    }

    if (needIssueHeader) {
      currentPage.drawRectangle({
        x: margin,
        y: y - 14,
        width: rightEdge - margin,
        height: 17,
        color: SOFT_BG,
      })
      currentPage.drawText(`ISSUE ${issueNum} (${publicationYear})`, {
        x: margin + 6,
        y: y - 9,
        size: 8.5,
        font: fontBold,
        color: DARK_GOLD,
      })
      y -= 24
      lastIssue = issueNum
    }

    const entryTopY = y + 10
    const rangeStr = formatVolumePaginationRange(art.start_page, art.end_page) || `${art.start_page}${EN_DASH}${art.end_page}`
    const rangeW = fontRegular.widthOfTextAtSize(rangeStr, 10.5)
    currentPage.drawText(rangeStr, {
      x: rightEdge - rangeW,
      y,
      size: 10.5,
      font: fontRegular,
      color: NAVY,
    })

    for (const tLine of titleLines) {
      currentPage.drawText(tLine, {
        x: margin,
        y,
        size: 10.5,
        font: titleFont,
        color: NAVY,
      })
      y -= 13.5
    }

    if (authorLines.length > 0) {
      y -= 1
      for (const aLine of authorLines) {
        currentPage.drawText(aLine, {
          x: margin + 12,
          y,
          size: 9,
          font: fontRegular,
          color: BODY_TEXT,
        })
        y -= 11.5
      }
    }

    for (const mLine of metaLines) {
      currentPage.drawText(mLine, {
        x: margin + 12,
        y,
        size: 8,
        font: fontRegular,
        color: MUTED,
      })
      y -= 10.5
    }

    tocLinkPlacements.push({
      tocPage: currentPage,
      rect: [margin, y + 6, rightEdge, entryTopY],
      targetArticleIndex: idx,
    })

    y -= 4
    currentPage.drawLine({
      start: { x: margin, y },
      end: { x: rightEdge, y },
      thickness: 0.4,
      color: RULE_GREY,
    })
    y -= 12
  }

  return tocLinkPlacements
}

/**
 * Strips any BT ... ET text block inside the page's content streams whose Tm/Td
 * coordinates fall inside the detected local footer page-number bounding box.
 * Preserves ASGARD / website URLs and leaves all body content intact.
 */
function stripPdfTextBlocksInBox(doc, page, detectedBox, { minBoxX = 0, padX = 14, padY = 14 } = {}) {
  if (!doc || !page || !detectedBox) return false

  try {
    const contents = page.node.Contents()
    if (!contents) return false

    const refs = contents instanceof PDFArray
      ? Array.from({ length: contents.size() }, (_, idx) => contents.get(idx))
      : [contents]

    const minX = detectedBox.x - padX
    const maxX = detectedBox.x + detectedBox.width + padX
    const minY = detectedBox.y - padY
    const maxY = detectedBox.y + detectedBox.height + padY

    let strippedAny = false
    for (let i = 0; i < refs.length; i++) {
      const ref = refs[i]
      const streamObj = doc.context.lookup(ref)
      if (!(streamObj instanceof PDFRawStream)) continue

      const decoded = Buffer.from(decodePDFRawStream(streamObj).decode()).toString('latin1')
      if (!decoded.includes('BT')) continue

      let streamChanged = false
      const updated = decoded.replace(/BT[\s\S]*?ET/g, (block) => {
        const tmMatch = block.match(/(?:-?\d+(?:\.\d+)?\s+){4}(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+Tm/)
        const tdMatch = block.match(/(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+Td/)
        const match = tmMatch || tdMatch
        if (!match) return block

        const bx = parseFloat(match[1])
        const by = parseFloat(match[2])
        if (bx >= minBoxX && bx >= minX && bx <= maxX && by >= minY && by <= maxY) {
          streamChanged = true
          strippedAny = true
          return ''
        }
        return block
      })

      if (streamChanged) {
        const newStream = doc.context.flateStream(Buffer.from(updated, 'latin1'))
        doc.context.assign(ref, newStream)
      }
    }

    return strippedAny
  } catch {
    return false
  }
}

/**
 * Deduplicates identical indirect PDFRawStream objects (e.g. repeated journal logos,
 * SMasks, and embedded fonts shared across merged articles) without altering
 * vector graphics, text, or image resolution.
 */
function deduplicatePdfStreams(doc) {
  for (let pass = 0; pass < 3; pass++) {
    const seen = new Map()
    const remap = new Map()

    for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
      if (obj instanceof PDFRawStream && obj.contents.length > 2048) {
        const subtype = obj.dict.get(PDFName.of('Subtype'))?.toString() || ''
        const filter = obj.dict.get(PDFName.of('Filter'))?.toString() || ''
        const width = obj.dict.get(PDFName.of('Width'))?.toString() || ''
        const height = obj.dict.get(PDFName.of('Height'))?.toString() || ''
        const smask = obj.dict.get(PDFName.of('SMask'))?.toString() || ''
        const cs = obj.dict.get(PDFName.of('ColorSpace'))?.toString() || ''
        const len1 = obj.dict.get(PDFName.of('Length1'))?.toString() || ''
        const bpc = obj.dict.get(PDFName.of('BitsPerComponent'))?.toString() || ''

        const hash = crypto
          .createHash('sha256')
          .update([subtype, filter, width, height, cs, len1, bpc, smask].join('|') + '|')
          .update(obj.contents)
          .digest('hex')

        if (seen.has(hash)) {
          remap.set(ref.toString(), seen.get(hash))
        } else {
          seen.set(hash, ref)
        }
      }
    }

    if (remap.size === 0) break

    const visit = (val) => {
      if (val instanceof PDFRef) return remap.get(val.toString()) || val
      if (val instanceof PDFArray) {
        for (let i = 0; i < val.size(); i++) {
          const cur = val.get(i)
          const nxt = visit(cur)
          if (nxt !== cur) val.set(i, nxt)
        }
      } else if (val instanceof PDFDict) {
        for (const [k, v] of val.entries()) {
          const nxt = visit(v)
          if (nxt !== v) val.set(k, nxt)
        }
      } else if (val instanceof PDFRawStream) {
        visit(val.dict)
      }
      return val
    }

    for (const [, obj] of doc.context.enumerateIndirectObjects()) {
      visit(obj)
    }

    for (const [oldRefStr] of remap.entries()) {
      const m = oldRefStr.match(/^(\d+)\s+(\d+)\s+R$/)
      if (m) {
        doc.context.delete(PDFRef.of(Number(m[1]), Number(m[2])))
      }
    }
  }
}

/**
 * Attaches clickable internal GoTo link annotations on TOC entries pointing to each article's first page.
 */
function attachTocGoToAnnotations(doc, tocLinkPlacements, articleStartPhysicalIndices) {
  for (const placement of tocLinkPlacements) {
    const targetPageIndex = articleStartPhysicalIndices[placement.targetArticleIndex]
    if (typeof targetPageIndex !== 'number') continue
    const targetPage = doc.getPage(targetPageIndex)
    if (!targetPage) continue

    const destArray = PDFArray.withContext(doc.context)
    destArray.push(targetPage.ref)
    destArray.push(PDFName.of('Fit'))

    const annot = doc.context.obj({
      Type: PDFName.of('Annot'),
      Subtype: PDFName.of('Link'),
      Rect: placement.rect,
      Border: [0, 0, 0],
      Dest: destArray,
    })
    const ref = doc.context.register(annot)
    placement.tocPage.node.addAnnot(ref)
  }
}

/**
 * Generates the complete combined IJIDCR Volume Book PDF:
 * Cover page + Multi-page Table of Contents (Roman numerals) + Merged Article PDFs (continuous 1..N pagination).
 *
 * @param {Object} params
 * @param {number} params.publicationYear
 * @param {number} params.volume
 * @param {number} [params.version=1]
 * @param {Object} [params.journal={}]
 * @param {Array<Object>} params.articles - Ordered articles with start_page, end_page, page_count, pdfBuffer
 * @param {Date|string} [params.generatedAt]
 * @returns {Promise<{
 *   pdfBuffer: Buffer,
 *   frontMatterPages: number,
 *   totalArticlePages: number,
 *   totalBookPages: number,
 *   sha256Checksum: string,
 *   fileSizeBytes: number
 * }>}
 */
export async function renderVolumeBookPdf({
  publicationYear,
  volume,
  version = 1,
  journal = {},
  articles = [],
  generatedAt = new Date(),
}) {
  if (!Array.isArray(articles) || articles.length === 0) {
    throw new Error('Cannot render volume book without at least one article.')
  }

  const doc = await PDFDocument.create()
  const fonts = await loadFonts(doc)
  const emblemImg = await embedJournalEmblem(doc)

  const journalShortName = journal.short_name || 'IJIDCR'
  const totalArticlePages = articles.reduce((sum, a) => sum + Number(a.page_count), 0)

  // 1. Cover Page
  await renderCoverPage(doc, {
    publicationYear,
    volume,
    version,
    journal,
    articles,
    totalArticlePages,
    generatedAt,
    fonts,
    emblemImg,
  })

  // 2. Table of Contents
  const tocLinkPlacements = renderTableOfContents(doc, {
    journalShortName,
    publicationYear,
    volume,
    articles,
    fonts,
  })

  const frontMatterPages = doc.getPageCount()
  const articleStartPhysicalIndices = []
  let expectedVolumePage = 1

  // 3. Merge article PDFs in approved order with continuous Volume Page Numbers
  for (let idx = 0; idx < articles.length; idx++) {
    const art = articles[idx]
    const validation = await inspectAndValidatePdfBuffer(
      art.pdfBuffer,
      `article '${art.submission_number || art.title || idx + 1}'`
    )

    if (validation.pageCount !== Number(art.page_count)) {
      throw new Error(
        `Page count mismatch for article '${art.submission_number || art.manuscript_id}': expected ${art.page_count}, actual PDF has ${validation.pageCount}.`
      )
    }
    if (Number(art.start_page) !== expectedVolumePage) {
      throw new Error(
        `Continuous page range mismatch for article '${art.submission_number || art.manuscript_id}': expected start page ${expectedVolumePage}, got ${art.start_page}.`
      )
    }

    const srcDoc = await PDFDocument.load(art.pdfBuffer, { ignoreEncryption: false })
    const footerBoxes = detectLocalFooterPageNumberBoxes(art.pdfBuffer)
    const headerVolBox = detectHeaderVolumePaginationBox(art.pdfBuffer)
    const copiedPages = await doc.copyPages(srcDoc, srcDoc.getPageIndices())

    articleStartPhysicalIndices.push(doc.getPageCount())

    const articleStartPage = Number(art.start_page)
    const articlePageCount = Number(art.page_count)
    const displayTotal = articleStartPage + articlePageCount - 1

    for (let pIdx = 0; pIdx < copiedPages.length; pIdx++) {
      const page = copiedPages[pIdx]
      doc.addPage(page)

      const { width } = page.getSize()

      // Remove any legacy inline "Volume Pagination: X–Y" on Page 1 top header when merging pre-rendered PDFs
      if (pIdx === 0 && headerVolBox) {
        stripPdfTextBlocksInBox(doc, page, headerVolBox, { minBoxX: 120, padX: 6, padY: 6 })
        page.drawRectangle({
          x: headerVolBox.x - 2,
          y: headerVolBox.y - 2,
          width: headerVolBox.width + 6,
          height: headerVolBox.height + 4,
          color: WHITE,
        })
      }

      const detectedBoxes = Array.isArray(footerBoxes) ? (footerBoxes[pIdx] || []) : null

      // Remove any local centered or right-aligned footer page number operators and mask region cleanly
      if (Array.isArray(detectedBoxes) && detectedBoxes.length > 0) {
        for (const box of detectedBoxes) {
          stripPdfTextBlocksInBox(doc, page, box, { minBoxX: 180, padX: 14, padY: 14 })
          page.drawRectangle({
            x: box.x - 4,
            y: box.y - 3,
            width: box.width + 8,
            height: box.height + 6,
            color: WHITE,
          })
        }
      } else if (footerBoxes === null) {
        // Fallback only when pdftotext is unavailable: narrow bottom-right and bottom-center below rule
        page.drawRectangle({
          x: width - 108,
          y: 10,
          width: 76,
          height: 15,
          color: WHITE,
        })
      }

      const displayPage = articleStartPage + pIdx
      const volPageLabel = `Page ${displayPage} of ${displayTotal}`
      const fontSize = 10.5
      const labelW = fonts.fontBold.widthOfTextAtSize(volPageLabel, fontSize)
      const labelX = width - 46.8 - labelW
      const labelY = 20

      page.drawText(volPageLabel, {
        x: labelX,
        y: labelY,
        size: fontSize,
        font: fonts.fontBold,
        color: NAVY,
      })

      expectedVolumePage += 1
    }
  }

  // 4. Attach TOC internal GoTo links
  attachTocGoToAnnotations(doc, tocLinkPlacements, articleStartPhysicalIndices)

  // 5. PDF Metadata
  const publisherName = journal.publisher_name || 'ASGARD INTERNATIONAL RESEARCH PUBLICATION'
  doc.setTitle(`${journalShortName} Volume ${volume} (${publicationYear}) — Complete Volume`)
  doc.setSubject(`Complete Volume ${volume} (${publicationYear}) Research Compilation`)
  doc.setAuthor(publisherName)
  doc.setCreator('IJIDCR Volume Book Publishing Engine')
  doc.setProducer('IJIDCR Publication System')

  deduplicatePdfStreams(doc)

  const pdfBytes = await doc.save()
  const pdfBuffer = Buffer.from(pdfBytes)

  // 6. Post-generation verification: reload & check page counts & article offsets
  const reloaded = await PDFDocument.load(pdfBuffer, { ignoreEncryption: false })
  const totalBookPages = reloaded.getPageCount()
  const expectedTotalPages = frontMatterPages + totalArticlePages

  if (totalBookPages !== expectedTotalPages) {
    throw new Error(
      `Combined volume PDF validation failed: expected ${expectedTotalPages} total pages, got ${totalBookPages}.`
    )
  }

  for (let idx = 0; idx < articles.length; idx++) {
    const art = articles[idx]
    const expectedPhysicalStart = frontMatterPages + Number(art.start_page) - 1
    if (articleStartPhysicalIndices[idx] !== expectedPhysicalStart) {
      throw new Error(
        `Article offset validation failed for '${art.submission_number || art.manuscript_id}': expected physical page index ${expectedPhysicalStart}, got ${articleStartPhysicalIndices[idx]}.`
      )
    }
  }

  const sha256Checksum = crypto.createHash('sha256').update(pdfBuffer).digest('hex')

  return {
    pdfBuffer,
    frontMatterPages,
    totalArticlePages,
    totalBookPages,
    sha256Checksum,
    fileSizeBytes: pdfBuffer.length,
  }
}
