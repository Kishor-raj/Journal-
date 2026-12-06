import { promises as fs } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import JSZip from 'jszip'
import { DOMParser, XMLSerializer } from '@xmldom/xmldom'
import { AppError } from '../../shared/errors/AppError.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// EB Garamond font family
const EB_GARAMOND = 'EB Garamond'

const TEMPLATE_PATH = path.resolve(__dirname, '../../assets/templates/IJIDCR_Publication_Template.docx')

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const WP_NS = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'
const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const VML_NS = 'urn:schemas-microsoft-com:vml'
const M_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/math'

const PRESERVED_MATH_FONTS = new Set([
  'Cambria Math',
  'STIXGeneral',
  'STIX Two Math',
  'Latin Modern Math',
  'Asana Math',
  'Symbol',
])

/**
 * Formats a Date object or ISO string to standard publication date 'D MMMM YYYY'.
 */
export function formatPublicationDate(dateInput) {
  if (!dateInput) return null
  const d = new Date(dateInput)
  if (isNaN(d.getTime())) return null
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
}

/**
 * Superscript digits mapping for author affiliation indices.
 */
const SUPERSCRIPTS = ['⁰', '¹', '²', '³', '⁴', '⁵', '⁶', '⁷', '⁸', '⁹']
function toSuperscript(num) {
  return String(num)
    .split('')
    .map((ch) => SUPERSCRIPTS[parseInt(ch, 10)] || ch)
    .join('')
}

// Space reserved after an author name so the ORCID icon stamped onto page 1
// during PDF post-processing (published-manuscript.renderer.js) sits in its own
// gap instead of overlapping the next author when several share a line.
const ORCID_ICON_SPACER = '    '

/**
 * Formats the author list and affiliations block according to the IJIDCR reference design.
 */
export function formatAuthorsAndAffiliations(authors = []) {
  if (!Array.isArray(authors) || authors.length === 0) {
    return {
      authorsLine: 'Author(s)',
      authorEntries: ['Author(s)'],
      affiliationsLine: '',
      correspondingLine: '',
      authorItems: [],
    }
  }

  // Deduplicate affiliations
  const affiliationMap = new Map()
  let affIndex = 1

  const authorItems = []
  const authorEntries = authors.map((a) => {
    const name = [a.first_name, a.last_name].filter(Boolean).join(' ') || a.name || 'Author'
    const affParts = [a.department, a.institution, a.country].filter(Boolean).map((s) => s.trim())
    const affKey = affParts.join(', ')

    let superTag = ''
    if (affKey) {
      if (!affiliationMap.has(affKey)) {
        affiliationMap.set(affKey, affIndex++)
      }
      superTag = toSuperscript(affiliationMap.get(affKey))
    }

    const star = a.is_corresponding ? '*' : ''
    const displayName = `${name}${superTag}${star}`
    const rawOrcid = a.orcid_id || a.orcid || ''
    const validOrcid = typeof rawOrcid === 'string'
      ? rawOrcid.replace(/^https?:\/\/orcid\.org\//i, '').replace(/^orcid\.org\//i, '').trim().toUpperCase()
      : null
    const orcidUrl = validOrcid && /^\d{4}-\d{4}-\d{4}-[\dX]{4}$/.test(validOrcid)
      ? `https://orcid.org/${validOrcid}`
      : (String(rawOrcid).startsWith('http') ? rawOrcid : null)

    authorItems.push({
      ...a,
      name,
      displayName,
      superTag,
      star,
      orcid: validOrcid,
      orcidUrl,
    })

    return displayName
  })

  // Format affiliations
  const affItems = Array.from(affiliationMap.entries()).map(([key, idx]) => {
    return `${toSuperscript(idx)}${key}`
  })

  const correspondingAuthor = authors.find((a) => a.is_corresponding) || authors[0]
  const corrEmail = correspondingAuthor?.email || ''

  return {
    authorsLine: authorEntries.join(', '),
    authorEntries,
    affiliationsLine: affItems.join(' | '),
    correspondingLine: corrEmail ? `Corresponding Author: ${corrEmail}` : '',
    authorItems,
  }
}

/**
 * Builds the received/revised/accepted/published string.
 * Formats across two lines when published is present:
 * Line 1: Received: ... | Accepted: ...
 * Line 2: Published: ...
 */
export function buildDatesLine(dates = {}) {
  const { received, revised, accepted, published } = dates || {}
  const line1Parts = []
  const recStr = formatPublicationDate(received)
  if (recStr) line1Parts.push(`Received: ${recStr}`)

  const revStr = formatPublicationDate(revised)
  if (revStr) line1Parts.push(`Revised: ${revStr}`)

  const accStr = formatPublicationDate(accepted)
  if (accStr) line1Parts.push(`Accepted: ${accStr}`)

  const pubStr = formatPublicationDate(published)

  if (line1Parts.length === 0 && !pubStr) {
    const today = formatPublicationDate(new Date())
    return `Received: ${today} | Accepted: ${today}\nPublished: ${today}`
  }

  const line1 = line1Parts.join(' | ')
  if (pubStr) {
    return line1 ? `${line1}\nPublished: ${pubStr}` : `Published: ${pubStr}`
  }

  return line1
}

/**
 * Helper to get text content from a DOM element.
 */
function getText(node) {
  if (!node) return ''
  return node.textContent || ''
}

/**
 * Helper to set text inside the first w:t child of an element, or creates one.
 */
function setText(doc, element, text) {
  if (!element) return
  let tNode = element.getElementsByTagNameNS(W_NS, 't')[0]
  if (!tNode) {
    tNode = doc.createElementNS(W_NS, 'w:t')
    element.appendChild(tNode)
  }
  tNode.textContent = text
  // Keep intentional spacing (e.g. the ORCID icon gap) when Word/LibreOffice
  // would otherwise collapse it.
  if (typeof text === 'string' && /^\s|\s$|\s{2,}/.test(text)) {
    tNode.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve')
  }
}

/**
 * Helper to set font on a run element.
 */
export function setRunFont(doc, runNode, fontName) {
  if (!runNode) return
  const prefix = runNode.prefix || doc.documentElement?.prefix || 'w'
  let rPr = runNode.getElementsByTagNameNS(W_NS, 'rPr')[0]
  if (!rPr) {
    rPr = doc.createElementNS(W_NS, `${prefix}:rPr`)
    runNode.insertBefore(rPr, runNode.firstChild)
  }
  let rFonts = rPr.getElementsByTagNameNS(W_NS, 'rFonts')[0]
  if (!rFonts) {
    rFonts = doc.createElementNS(W_NS, `${prefix}:rFonts`)
    rPr.insertBefore(rFonts, rPr.firstChild)
  }
  rFonts.setAttributeNS(W_NS, `${prefix}:ascii`, fontName)
  rFonts.setAttributeNS(W_NS, `${prefix}:hAnsi`, fontName)
  rFonts.setAttributeNS(W_NS, `${prefix}:cs`, fontName)
  for (const attr of ['asciiTheme', 'hAnsiTheme', 'cstheme', 'eastAsiaTheme']) {
    if (rFonts.hasAttributeNS(W_NS, attr)) rFonts.removeAttributeNS(W_NS, attr)
    if (rFonts.hasAttribute(`${prefix}:${attr}`)) rFonts.removeAttribute(`${prefix}:${attr}`)
    if (rFonts.hasAttribute(`w:${attr}`)) rFonts.removeAttribute(`w:${attr}`)
  }
}

/**
 * Helper to set default run font on a paragraph element.
 */
export function setParagraphFont(doc, pNode, fontName) {
  if (!pNode) return
  const prefix = pNode.prefix || doc.documentElement?.prefix || 'w'
  let pPr = pNode.getElementsByTagNameNS(W_NS, 'pPr')[0]
  if (!pPr) {
    pPr = doc.createElementNS(W_NS, `${prefix}:pPr`)
    pNode.insertBefore(pPr, pNode.firstChild)
  }
  let rPr = pPr.getElementsByTagNameNS(W_NS, 'rPr')[0]
  if (!rPr) {
    rPr = doc.createElementNS(W_NS, `${prefix}:rPr`)
    pPr.appendChild(rPr)
  }
  let rFonts = rPr.getElementsByTagNameNS(W_NS, 'rFonts')[0]
  if (!rFonts) {
    rFonts = doc.createElementNS(W_NS, `${prefix}:rFonts`)
    rPr.insertBefore(rFonts, rPr.firstChild)
  }
  rFonts.setAttributeNS(W_NS, `${prefix}:ascii`, fontName)
  rFonts.setAttributeNS(W_NS, `${prefix}:hAnsi`, fontName)
  rFonts.setAttributeNS(W_NS, `${prefix}:cs`, fontName)
  for (const attr of ['asciiTheme', 'hAnsiTheme', 'cstheme', 'eastAsiaTheme']) {
    if (rFonts.hasAttributeNS(W_NS, attr)) rFonts.removeAttributeNS(W_NS, attr)
    if (rFonts.hasAttribute(`${prefix}:${attr}`)) rFonts.removeAttribute(`${prefix}:${attr}`)
    if (rFonts.hasAttribute(`w:${attr}`)) rFonts.removeAttribute(`w:${attr}`)
  }
}

function isInsideMathElement(node) {
  let cur = node
  while (cur) {
    if (cur.nodeType === 1) {
      const local = (cur.localName || '').toLowerCase()
      if (local === 'omath' || local === 'omathpara' || cur.namespaceURI === M_NS) {
        return true
      }
    }
    cur = cur.parentNode
  }
  return false
}

function hasPreservedMathFont(node) {
  if (!node) return false
  const rFonts = node.getElementsByTagNameNS(W_NS, 'rFonts')[0]
  if (!rFonts) return false
  for (const attr of ['ascii', 'hAnsi', 'cs']) {
    const val = rFonts.getAttributeNS(W_NS, attr) || rFonts.getAttribute(`w:${attr}`) || rFonts.getAttribute(attr)
    if (val && PRESERVED_MATH_FONTS.has(val.trim())) {
      return true
    }
  }
  return false
}

/**
 * Replaces template body font families with EB Garamond while preserving math fonts (e.g. Cambria Math).
 */
export function replaceDocumentFonts(xmlStr, targetFont = EB_GARAMOND) {
  if (!xmlStr) return xmlStr
  return xmlStr
    .replaceAll('Times New Roman', targetFont)
    .replaceAll('Tw Cen MT', targetFont)
    .replaceAll('Calibri', targetFont)
    .replace(/Cambria(?!\s+Math)/g, targetFont)
}

/**
 * Enforces a global font across all paragraphs and runs throughout
 * the OpenXML document (including titles, headings, body, tables, and footers),
 * while preserving Office Math (m:oMath / Cambria Math) fonts.
 */
export function enforceGlobalFont(doc, fontName = EB_GARAMOND) {
  if (!doc) return
  const paragraphs = Array.from(doc.getElementsByTagNameNS(W_NS, 'p'))
  for (const p of paragraphs) {
    if (isInsideMathElement(p)) continue
    setParagraphFont(doc, p, fontName)
  }
  const runs = Array.from(doc.getElementsByTagNameNS(W_NS, 'r'))
  for (const r of runs) {
    if (isInsideMathElement(r) || hasPreservedMathFont(r)) continue
    setRunFont(doc, r, fontName)
  }
}

/**
 * Helper to set text color on a run element.
 */
export function setRunColor(doc, runNode, hexColor) {
  if (!runNode) return
  const prefix = runNode.prefix || doc.documentElement?.prefix || 'w'
  let rPr = runNode.getElementsByTagNameNS(W_NS, 'rPr')[0]
  if (!rPr) {
    rPr = doc.createElementNS(W_NS, `${prefix}:rPr`)
    runNode.insertBefore(rPr, runNode.firstChild)
  }
  let color = rPr.getElementsByTagNameNS(W_NS, 'color')[0]
  if (!color) {
    color = doc.createElementNS(W_NS, `${prefix}:color`)
    rPr.appendChild(color)
  }
  color.setAttributeNS(W_NS, `${prefix}:val`, hexColor)
}

/**
 * Helper to set default run text color on a paragraph element.
 */
export function setParagraphColor(doc, pNode, hexColor) {
  if (!pNode) return
  const prefix = pNode.prefix || doc.documentElement?.prefix || 'w'
  let pPr = pNode.getElementsByTagNameNS(W_NS, 'pPr')[0]
  if (!pPr) {
    pPr = doc.createElementNS(W_NS, `${prefix}:pPr`)
    pNode.insertBefore(pPr, pNode.firstChild)
  }
  let rPr = pPr.getElementsByTagNameNS(W_NS, 'rPr')[0]
  if (!rPr) {
    rPr = doc.createElementNS(W_NS, `${prefix}:rPr`)
    pPr.appendChild(rPr)
  }
  let color = rPr.getElementsByTagNameNS(W_NS, 'color')[0]
  if (!color) {
    color = doc.createElementNS(W_NS, `${prefix}:color`)
    rPr.appendChild(color)
  }
  color.setAttributeNS(W_NS, `${prefix}:val`, hexColor)
}

/**
 * Helper to set font size on a run element (in half-points, e.g. 20 = 10pt).
 */
export function setRunFontSize(doc, runNode, halfPoints) {
  if (!runNode) return
  const prefix = runNode.prefix || doc.documentElement?.prefix || 'w'
  let rPr = runNode.getElementsByTagNameNS(W_NS, 'rPr')[0]
  if (!rPr) {
    rPr = doc.createElementNS(W_NS, `${prefix}:rPr`)
    runNode.insertBefore(rPr, runNode.firstChild)
  }
  let sz = rPr.getElementsByTagNameNS(W_NS, 'sz')[0]
  if (!sz) {
    sz = doc.createElementNS(W_NS, `${prefix}:sz`)
    rPr.appendChild(sz)
  }
  sz.setAttributeNS(W_NS, `${prefix}:val`, String(halfPoints))

  let szCs = rPr.getElementsByTagNameNS(W_NS, 'szCs')[0]
  if (!szCs) {
    szCs = doc.createElementNS(W_NS, `${prefix}:szCs`)
    rPr.appendChild(szCs)
  }
  szCs.setAttributeNS(W_NS, `${prefix}:val`, String(halfPoints))
}

/**
 * Helper to set default run font size on a paragraph element (in half-points, e.g. 20 = 10pt).
 */
export function setParagraphFontSize(doc, pNode, halfPoints) {
  if (!pNode) return
  const prefix = pNode.prefix || doc.documentElement?.prefix || 'w'
  let pPr = pNode.getElementsByTagNameNS(W_NS, 'pPr')[0]
  if (!pPr) {
    pPr = doc.createElementNS(W_NS, `${prefix}:pPr`)
    pNode.insertBefore(pPr, pNode.firstChild)
  }
  let rPr = pPr.getElementsByTagNameNS(W_NS, 'rPr')[0]
  if (!rPr) {
    rPr = doc.createElementNS(W_NS, `${prefix}:rPr`)
    pPr.appendChild(rPr)
  }
  let sz = rPr.getElementsByTagNameNS(W_NS, 'sz')[0]
  if (!sz) {
    sz = doc.createElementNS(W_NS, `${prefix}:sz`)
    rPr.appendChild(sz)
  }
  sz.setAttributeNS(W_NS, `${prefix}:val`, String(halfPoints))

  let szCs = rPr.getElementsByTagNameNS(W_NS, 'szCs')[0]
  if (!szCs) {
    szCs = doc.createElementNS(W_NS, `${prefix}:szCs`)
    rPr.appendChild(szCs)
  }
  szCs.setAttributeNS(W_NS, `${prefix}:val`, String(halfPoints))
}

/**
 * Helper to set paragraph spacing (e.g. before, after in dxa, where 20 dxa = 1 pt).
 */
export function setParagraphSpacing(doc, pNode, { before, after, line, lineRule } = {}) {
  if (!pNode) return
  const prefix = pNode.prefix || doc.documentElement?.prefix || 'w'
  let pPr = pNode.getElementsByTagNameNS(W_NS, 'pPr')[0]
  if (!pPr) {
    pPr = doc.createElementNS(W_NS, `${prefix}:pPr`)
    pNode.insertBefore(pPr, pNode.firstChild)
  }
  let spacing = pPr.getElementsByTagNameNS(W_NS, 'spacing')[0]
  if (!spacing) {
    spacing = doc.createElementNS(W_NS, `${prefix}:spacing`)
    pPr.insertBefore(spacing, pPr.firstChild)
  }
  if (before !== undefined) {
    spacing.setAttributeNS(W_NS, `${prefix}:before`, String(before))
  }
  if (after !== undefined) {
    spacing.setAttributeNS(W_NS, `${prefix}:after`, String(after))
  }
  if (line !== undefined) {
    spacing.setAttributeNS(W_NS, `${prefix}:line`, String(line))
  }
  if (lineRule !== undefined) {
    spacing.setAttributeNS(W_NS, `${prefix}:lineRule`, String(lineRule))
  }
}

/**
 * Sets text on a run element, converting newline '\n' characters into '<w:br/>' line breaks.
 */
export function setRunWithBreaks(doc, runNode, text) {
  if (!runNode) return
  const prefix = runNode.prefix || doc.documentElement?.prefix || 'w'
  const children = Array.from(runNode.childNodes)
  for (const child of children) {
    const name = child.localName || ''
    if (name === 't' || name === 'br') {
      runNode.removeChild(child)
    }
  }
  const lines = String(text || '').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const t = doc.createElementNS(W_NS, `${prefix}:t`)
    t.setAttribute('xml:space', 'preserve')
    t.textContent = lines[i]
    runNode.appendChild(t)
    if (i < lines.length - 1) {
      const br = doc.createElementNS(W_NS, `${prefix}:br`)
      runNode.appendChild(br)
    }
  }
}

/**
 * Sets multi-line dates inside a textbox paragraph (Tw Cen MT bold 8.5pt, separated by <w:br/>).
 */
export function setDatesInParagraph(doc, pNode, datesLine) {
  if (!pNode) return
  const prefix = pNode.prefix || doc.documentElement?.prefix || 'w'
  const children = Array.from(pNode.childNodes)
  for (const child of children) {
    if (child.nodeType === 1 && (child.localName || '').toLowerCase() === 'ppr') {
      continue
    }
    pNode.removeChild(child)
  }

  const r = doc.createElementNS(W_NS, `${prefix}:r`)
  const rPr = doc.createElementNS(W_NS, `${prefix}:rPr`)
  const rFonts = doc.createElementNS(W_NS, `${prefix}:rFonts`)
  rFonts.setAttributeNS(W_NS, `${prefix}:ascii`, EB_GARAMOND)
  rFonts.setAttributeNS(W_NS, `${prefix}:hAnsi`, EB_GARAMOND)
  rFonts.setAttributeNS(W_NS, `${prefix}:cs`, EB_GARAMOND)
  rPr.appendChild(rFonts)

  const bold = doc.createElementNS(W_NS, `${prefix}:b`)
  rPr.appendChild(bold)

  const sz = doc.createElementNS(W_NS, `${prefix}:sz`)
  sz.setAttributeNS(W_NS, `${prefix}:val`, '17') // 8.5 pt
  rPr.appendChild(sz)

  const szCs = doc.createElementNS(W_NS, `${prefix}:szCs`)
  szCs.setAttributeNS(W_NS, `${prefix}:val`, '17')
  rPr.appendChild(szCs)

  r.appendChild(rPr)

  const lines = String(datesLine || '').split('\n').filter(Boolean)
  for (let idx = 0; idx < lines.length; idx++) {
    const t = doc.createElementNS(W_NS, `${prefix}:t`)
    t.setAttribute('xml:space', 'preserve')
    t.textContent = lines[idx]
    r.appendChild(t)

    if (idx < lines.length - 1) {
      const br = doc.createElementNS(W_NS, `${prefix}:br`)
      r.appendChild(br)
    }
  }

  pNode.appendChild(r)
}

/**
 * Derives the canonical DOI string, URL, and formatted display line.
 */
export function deriveCanonicalDoiUrl(rawDoi, submissionNumber, manuscriptId) {
  let cleanDoi = ''
  if (rawDoi && typeof rawDoi === 'string') {
    cleanDoi = rawDoi.replace(/^https?:\/\/doi\.org\//i, '').replace(/^doi:\s*/i, '').trim()
  }
  if (!cleanDoi) {
    if (submissionNumber) {
      cleanDoi = `10.68968/${submissionNumber.replace(/-/g, '_')}`
    } else {
      cleanDoi = `10.68968/IJIDCR_${String(manuscriptId || '26_00001').replace(/-/g, '_').slice(0, 10)}`
    }
  }
  return {
    cleanDoi,
    doiUrl: `https://doi.org/${cleanDoi}`,
    doiText: `DOI: ${cleanDoi}`,
  }
}

/**
 * Completely removes any legacy Crossref badge shapes and text ("Crossref", "for updates")
 * from the DOCX body. This ensures the old logo is never rendered into the intermediate PDF
 * behind the official "Metadata from Crossref" logo asset.
 *
 * @param {Document} doc - DOM document
 * @param {Element} body - w:body element
 */
export function removeLegacyCrossrefLogo(doc, body) {
  if (!body) return

  // 1. Remove all runs containing Crossref or "for updates" text or associated drawing/pict shapes
  const runs = Array.from(body.getElementsByTagNameNS(W_NS, 'r'))
  for (const r of runs) {
    const text = (r.textContent || '').trim()
    const hasDrawing =
      r.getElementsByTagNameNS(W_NS, 'drawing').length > 0 ||
      r.getElementsByTagNameNS(W_NS, 'pict').length > 0
    if (
      text.includes('Crossref') ||
      text.includes('for updates') ||
      (hasDrawing && (text.includes('Cross') || text.includes('update')))
    ) {
      if (r.parentNode) {
        r.parentNode.removeChild(r)
      }
    }
  }

  // 2. Remove any residual paragraphs that only contained the Crossref badge text
  const paragraphs = Array.from(body.getElementsByTagNameNS(W_NS, 'p'))
  for (const p of paragraphs) {
    const text = (p.textContent || '').trim()
    if (text === 'Crossref' || text === 'for updates' || text === 'Crossref for updates') {
      if (p.parentNode) {
        p.parentNode.removeChild(p)
      }
    }
  }
}

/**
 * Legacy wrapper: ensures the legacy Crossref shape is removed from the DOCX.
 */
export function repositionCrossrefLogo(doc, body, _relsDoc = null, _doiUrl = null) {
  removeLegacyCrossrefLogo(doc, body)
}

// Attempt to replace Crossref logo with new image from Crossref CDN
// Note: DOCX files cannot directly reference external URLs for images.
function ensureContentTypeDefault(typesDoc, ext, contentType) {
  const cleanExt = String(ext || '').replace(/^\./, '').toLowerCase()
  if (!cleanExt || !typesDoc?.documentElement) return
  const typesRoot = typesDoc.documentElement
  const defaults = typesRoot.getElementsByTagName('Default')
  for (let j = 0; j < defaults.length; j++) {
    if (defaults[j].getAttribute('Extension')?.toLowerCase() === cleanExt) return
  }
  const newDef = typesDoc.createElement('Default')
  newDef.setAttribute('Extension', cleanExt)
  newDef.setAttribute('ContentType', contentType)
  typesRoot.appendChild(newDef)
}

function ensureContentTypeOverride(typesDoc, partName, contentType) {
  if (!partName || !contentType || !typesDoc?.documentElement) return
  const normalizedPart = partName.startsWith('/') ? partName : `/${partName}`
  const typesRoot = typesDoc.documentElement
  const overrides = typesRoot.getElementsByTagName('Override')
  for (let i = 0; i < overrides.length; i++) {
    if (overrides[i].getAttribute('PartName') === normalizedPart) return
  }
  const el = typesDoc.createElement('Override')
  el.setAttribute('PartName', normalizedPart)
  el.setAttribute('ContentType', contentType)
  typesRoot.appendChild(el)
}

function getAuthorOverrideContentType(authorTypesDoc, zipPath) {
  if (!authorTypesDoc || !zipPath) return null
  const partName = zipPath.startsWith('/') ? zipPath : `/${zipPath}`
  const overrides = authorTypesDoc.getElementsByTagName('Override')
  for (let i = 0; i < overrides.length; i++) {
    if (overrides[i].getAttribute('PartName') === partName) {
      return overrides[i].getAttribute('ContentType') || null
    }
  }
  return null
}

function resolveAuthorZipPath(target, baseDir = 'word') {
  if (!target) return null
  if (target.startsWith('/')) return target.slice(1)
  return path.posix.normalize(path.posix.join(baseDir, target))
}

async function copyChartSubParts({
  authorZip,
  targetZip,
  authorChartPath,
  targetChartPath,
  chartIndex,
  authorTypesDoc,
  targetTypesDoc,
  parser,
  serializer,
}) {
  const authorChartDir = path.posix.dirname(authorChartPath)
  const authorChartBase = path.posix.basename(authorChartPath)
  const authorChartRelsPath = path.posix.join(authorChartDir, '_rels', `${authorChartBase}.rels`)
  const chartRelsXml = await authorZip.file(authorChartRelsPath)?.async('string')
  if (!chartRelsXml) return

  const relsDoc = parser.parseFromString(chartRelsXml, 'text/xml')
  const rels = Array.from(relsDoc.getElementsByTagName('Relationship'))
  const targetChartDir = path.posix.dirname(targetChartPath)

  for (let j = 0; j < rels.length; j++) {
    const rel = rels[j]
    const targetMode = rel.getAttribute('TargetMode') || ''
    const relTarget = rel.getAttribute('Target') || ''
    const relType = rel.getAttribute('Type') || ''
    if (!relTarget || targetMode === 'External') continue

    const resolvedSrcPath = resolveAuthorZipPath(relTarget, authorChartDir)
    const srcFile = resolvedSrcPath ? authorZip.file(resolvedSrcPath) : null
    if (!srcFile) continue

    const ext = path.extname(resolvedSrcPath) || '.xml'
    const isXmlSubPart = ext.toLowerCase() === '.xml'
    const subDir = relType.includes('package') || relType.includes('oleObject') ? 'word/embeddings' : targetChartDir
    const destPath = path.posix.join(subDir, `auth_chart_${chartIndex}_part_${j}${ext}`)
    const buf = await srcFile.async('nodebuffer')
    targetZip.file(destPath, buf)

    const relativeTarget = path.posix.relative(targetChartDir, destPath)
    rel.setAttribute('Target', relativeTarget)

    const overrideCt = getAuthorOverrideContentType(authorTypesDoc, resolvedSrcPath)
    if (overrideCt) {
      ensureContentTypeOverride(targetTypesDoc, destPath, overrideCt)
    } else if (!isXmlSubPart) {
      const cleanExt = ext.replace(/^\./, '').toLowerCase()
      const ct =
        cleanExt === 'xlsx'
          ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          : cleanExt === 'jpg' || cleanExt === 'jpeg'
            ? 'image/jpeg'
            : `application/${cleanExt}`
      ensureContentTypeDefault(targetTypesDoc, cleanExt, ct)
    }
  }

  const targetChartBase = path.posix.basename(targetChartPath)
  const targetChartRelsPath = path.posix.join(targetChartDir, '_rels', `${targetChartBase}.rels`)
  targetZip.file(targetChartRelsPath, serializer.serializeToString(relsDoc))
}

/**
 * Remaps copied relationship IDs (images, charts, VML images) inside an author body element.
 */
function remapAuthorRelationships(element, relIdMap) {
  if (!element || !relIdMap || relIdMap.size === 0) return

  const blips = element.getElementsByTagNameNS('*', 'blip')
  for (let i = 0; i < blips.length; i++) {
    const blip = blips[i]
    for (const attr of ['embed', 'link']) {
      const oldVal = blip.getAttributeNS(R_NS, attr) || blip.getAttribute(`r:${attr}`)
      if (oldVal && relIdMap.has(oldVal)) {
        blip.setAttribute(`r:${attr}`, relIdMap.get(oldVal))
      }
    }
  }

  const charts = element.getElementsByTagNameNS('*', 'chart')
  for (let i = 0; i < charts.length; i++) {
    const chart = charts[i]
    const oldId = chart.getAttributeNS(R_NS, 'id') || chart.getAttribute('r:id')
    if (oldId && relIdMap.has(oldId)) {
      if (chart.hasAttributeNS(R_NS, 'id')) {
        chart.setAttributeNS(R_NS, `${chart.lookupPrefix(R_NS) || 'r'}:id`, relIdMap.get(oldId))
      } else {
        chart.setAttribute('r:id', relIdMap.get(oldId))
      }
    }
  }

  const vmlImages = element.getElementsByTagNameNS('*', 'imagedata')
  for (let i = 0; i < vmlImages.length; i++) {
    const img = vmlImages[i]
    const oldId = img.getAttributeNS(R_NS, 'id') || img.getAttribute('r:id')
    if (oldId && relIdMap.has(oldId)) {
      img.setAttribute('r:id', relIdMap.get(oldId))
    }
  }
}

/**
 * Copies embedded images and OpenXML charts (with sub-parts and Content_Types)
 * from the author package into the publication package.
 */
async function copyAuthorMedia(authorZip, targetZip, targetRelsDoc, targetTypesDoc) {
  const relIdMap = new Map()

  const authorRelsXml = await authorZip.file('word/_rels/document.xml.rels')?.async('string')
  if (!authorRelsXml) return relIdMap

  const parser = new DOMParser()
  const serializer = new XMLSerializer()
  const authorRelsDoc = parser.parseFromString(authorRelsXml, 'text/xml')
  const authorRels = authorRelsDoc.getElementsByTagName('Relationship')
  const authorTypesXml = await authorZip.file('[Content_Types].xml')?.async('string')
  const authorTypesDoc = authorTypesXml ? parser.parseFromString(authorTypesXml, 'text/xml') : null

  // Find highest existing rId in target
  const targetRels = targetRelsDoc.getElementsByTagName('Relationship')
  let maxRId = 20
  for (let i = 0; i < targetRels.length; i++) {
    const id = targetRels[i].getAttribute('Id') || ''
    const num = parseInt(id.replace(/\D/g, ''), 10)
    if (!isNaN(num) && num > maxRId) maxRId = num
  }

  for (let i = 0; i < authorRels.length; i++) {
    const rel = authorRels[i]
    const type = rel.getAttribute('Type') || ''
    const target = rel.getAttribute('Target') || ''
    const targetMode = rel.getAttribute('TargetMode') || ''
    const oldId = rel.getAttribute('Id') || ''
    if (!target || targetMode === 'External') continue

    const isImage = type.includes('image')
    const isChart = type.endsWith('/chart') || type.includes('/chart')
    if (!isImage && !isChart) continue

    const authorSrcPath = resolveAuthorZipPath(target, 'word')
    const srcFile = authorSrcPath ? authorZip.file(authorSrcPath) : null
    if (!srcFile) continue

    maxRId += 1
    const newId = `rId${maxRId}`

    if (isImage) {
      const ext = path.extname(target) || '.png'
      const newTargetPath = `media/auth_img_${maxRId}${ext}`
      const imgBuffer = await srcFile.async('nodebuffer')
      targetZip.file(`word/${newTargetPath}`, imgBuffer)

      const cleanExt = ext.replace(/^\./, '').toLowerCase()
      ensureContentTypeDefault(targetTypesDoc, cleanExt, cleanExt === 'jpg' ? 'image/jpeg' : `image/${cleanExt}`)

      const newRel = targetRelsDoc.createElement('Relationship')
      newRel.setAttribute('Id', newId)
      newRel.setAttribute('Type', type)
      newRel.setAttribute('Target', newTargetPath)
      targetRelsDoc.documentElement.appendChild(newRel)
      relIdMap.set(oldId, newId)
    } else if (isChart) {
      const newTargetPath = `charts/auth_chart_${maxRId}.xml`
      const targetChartZipPath = `word/${newTargetPath}`
      const chartBuffer = await srcFile.async('nodebuffer')
      targetZip.file(targetChartZipPath, chartBuffer)

      const contentType =
        getAuthorOverrideContentType(authorTypesDoc, authorSrcPath) ||
        (type.includes('chartEx')
          ? 'application/vnd.ms-office.chartex+xml'
          : 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml')
      ensureContentTypeOverride(targetTypesDoc, targetChartZipPath, contentType)

      await copyChartSubParts({
        authorZip,
        targetZip,
        authorChartPath: authorSrcPath,
        targetChartPath: targetChartZipPath,
        chartIndex: maxRId,
        authorTypesDoc,
        targetTypesDoc,
        parser,
        serializer,
      })

      const newRel = targetRelsDoc.createElement('Relationship')
      newRel.setAttribute('Id', newId)
      newRel.setAttribute('Type', type)
      newRel.setAttribute('Target', newTargetPath)
      targetRelsDoc.documentElement.appendChild(newRel)
      relIdMap.set(oldId, newId)
    }
  }

  return relIdMap
}

/**
 * Compares two title strings ignoring case, punctuation, and 'title:' prefix.
 */
export function isMatchingTitle(text, title) {
  if (!text || !title) return false
  const cleanText = text
    .toLowerCase()
    .replace(/^title:\s*/i, '')
    .replace(/[^a-z0-9]/g, '')
  const cleanTitle = title
    .toLowerCase()
    .replace(/^title:\s*/i, '')
    .replace(/[^a-z0-9]/g, '')
  if (cleanText.length < 5 || cleanTitle.length < 5) return false
  return cleanText === cleanTitle
}

/**
 * Checks whether a paragraph or element is empty (no visible text, math, images, drawings, or tables).
 */
export function isElementEmpty(element) {
  if (!element) return true
  const text = (element.textContent || '').replace(/[\s\u00A0\u200B-\u200D\uFEFF]+/g, '')
  if (text) return false
  if (
    element.getElementsByTagNameNS(M_NS, 'oMath').length > 0 ||
    element.getElementsByTagNameNS(M_NS, 'oMathPara').length > 0
  ) {
    return false
  }
  const drawings =
    element.getElementsByTagNameNS(WP_NS, 'anchor').length ||
    element.getElementsByTagNameNS(W_NS, 'drawing').length
  if (drawings > 0) return false
  const picts = element.getElementsByTagNameNS(W_NS, 'pict').length
  if (picts > 0) return false
  const tables = element.getElementsByTagNameNS(W_NS, 'tbl').length
  if (tables > 0) return false
  return true
}

/**
 * Returns true if a paragraph contains drawing/anchor shapes and no body prose outside those shapes.
 */
function isDiagramAnchorParagraph(pNode) {
  if (!pNode || pNode.localName !== 'p') return false
  if (pNode.getElementsByTagNameNS(WP_NS, 'anchor').length === 0) return false
  const clone = pNode.cloneNode(true)
  for (const tag of ['drawing', 'pict']) {
    for (const n of Array.from(clone.getElementsByTagNameNS(W_NS, tag))) {
      if (n.parentNode) n.parentNode.removeChild(n)
    }
  }
  for (const n of Array.from(clone.getElementsByTagNameNS('*', 'AlternateContent'))) {
    if (n.parentNode) n.parentNode.removeChild(n)
  }
  const remaining = (clone.textContent || '').replace(/[\s\u00A0\u200B-\u200D\uFEFF]+/g, '')
  return remaining.length === 0
}

/**
 * Scales down oversized inline embedded images so they fit inside a two-column width
/**
 * Extracts natural pixel dimensions { width, height } from a PNG or JPEG buffer.
 */
function getRasterImageDimensions(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return null
  // PNG header signature: 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    const width = buf.readUInt32BE(16)
    const height = buf.readUInt32BE(20)
    return width > 0 && height > 0 ? { width, height } : null
  }
  // JPEG SOI marker: FF D8
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xff) {
        offset++
        continue
      }
      const marker = buf[offset + 1]
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        const height = buf.readUInt16BE(offset + 5)
        const width = buf.readUInt16BE(offset + 7)
        return width > 0 && height > 0 ? { width, height } : null
      }
      if (marker === 0xd9 || marker === 0xda) break
      const segLen = buf.readUInt16BE(offset + 2)
      if (segLen < 2) break
      offset += 2 + segLen
    }
  }
  return null
}

/**
 * Extracts pixel dimensions mapped by remapped document relationship IDs (newRid -> { width, height }).
 */
async function collectAuthorImageDimensionsByNewRelId(authorZip, relIdMap) {
  const dimMap = new Map()
  const authorRelsXml = await authorZip.file('word/_rels/document.xml.rels')?.async('string')
  if (!authorRelsXml || !relIdMap || relIdMap.size === 0) return dimMap

  const relMatches = Array.from(authorRelsXml.matchAll(/<Relationship\b[^>]*>/gi))
  for (const m of relMatches) {
    const tag = m[0]
    const idM = tag.match(/\bId="([^"]+)"/i)
    const targetM = tag.match(/\bTarget="([^"]+)"/i)
    if (!idM || !targetM) continue
    const newId = relIdMap.get(idM[1])
    if (!newId) continue
    const zipPath = targetM[1].startsWith('word/') ? targetM[1] : `word/${targetM[1].replace(/^\/+/, '')}`
    const file = authorZip.file(zipPath)
    if (!file) continue
    const buf = await file.async('nodebuffer')
    const dims = getRasterImageDimensions(buf)
    if (dims) dimMap.set(newId, dims)
  }
  return dimMap
}

/**
 * Computes author section layout geometry (margins, column width, column step in EMU)
 * per child index in author body BEFORE sectPr tags are stripped during sanitization.
 */
function computeAuthorSectionMetrics(authorDoc, children) {
  const EMU_PER_DXA = 635
  const parseSect = (sectPr) => {
    const pgSz = sectPr?.getElementsByTagNameNS(W_NS, 'pgSz')[0]
    const pgMar = sectPr?.getElementsByTagNameNS(W_NS, 'pgMar')[0]
    const cols = sectPr?.getElementsByTagNameNS(W_NS, 'cols')[0]
    const pgW = parseInt(pgSz?.getAttributeNS(W_NS, 'w') || pgSz?.getAttribute('w:w') || '11909', 10) * EMU_PER_DXA
    const marL = parseInt(pgMar?.getAttributeNS(W_NS, 'left') || pgMar?.getAttribute('w:left') || '1440', 10) * EMU_PER_DXA
    const marR = parseInt(pgMar?.getAttributeNS(W_NS, 'right') || pgMar?.getAttribute('w:right') || '1440', 10) * EMU_PER_DXA
    const marginW = Math.max(1, pgW - marL - marR)
    const colsNum = Math.max(1, parseInt(cols?.getAttributeNS(W_NS, 'num') || cols?.getAttribute('w:num') || '1', 10))
    const colSpace = parseInt(cols?.getAttributeNS(W_NS, 'space') || cols?.getAttribute('w:space') || '720', 10) * EMU_PER_DXA
    const colW = colsNum > 1 ? Math.round((marginW - colSpace * (colsNum - 1)) / colsNum) : marginW
    return { pgW, marL, marR, marginW, colsNum, colSpace, colW, colStep: colW + colSpace }
  }

  const authorBody = authorDoc.getElementsByTagNameNS(W_NS, 'body')[0]
  const bodyDirectSectPr = Array.from(authorBody?.childNodes || []).find((n) => n.nodeType === 1 && n.localName === 'sectPr')
  const metrics = new Array(children.length)
  let pendingStart = 0
  for (let i = 0; i < children.length; i++) {
    const pSect = children[i].localName === 'p' ? children[i].getElementsByTagNameNS(W_NS, 'sectPr')[0] : null
    if (pSect) {
      const m = parseSect(pSect)
      for (let j = pendingStart; j <= i; j++) metrics[j] = m
      pendingStart = i + 1
    }
  }
  const tailMetrics = parseSect(bodyDirectSectPr)
  for (let j = pendingStart; j < children.length; j++) metrics[j] = tailMetrics
  return metrics
}

/**
 * Resolves Word <wp:align> and page/margin-relative horizontal anchor positions into
 * explicit column-relative <wp:posOffset> EMU coordinates so mixed left/right/margin shapes
 * stay locked together after migrating from author columns into journal layout.
 */
function normalizeAuthorAnchorHorizontalPositions(doc, element, sec) {
  if (!element || !sec) return
  const anchors = Array.from(element.getElementsByTagNameNS(WP_NS, 'anchor'))
  if (anchors.length === 0) return

  for (const anchor of anchors) {
    const posH = anchor.getElementsByTagNameNS(WP_NS, 'positionH')[0]
    if (!posH) continue
    const relH = posH.getAttribute('relativeFrom') || 'column'
    const ext = anchor.getElementsByTagNameNS(WP_NS, 'extent')[0]
    const cx = parseInt(ext?.getAttribute('cx') || '0', 10)
    const alignEl = posH.getElementsByTagNameNS(WP_NS, 'align')[0]
    const offHEl = posH.getElementsByTagNameNS(WP_NS, 'posOffset')[0]
    const alignVal = (alignEl?.textContent || '').trim().toLowerCase()
    const rawOff = offHEl ? parseInt(offHEl.textContent || '0', 10) : 0

    let colOffset = rawOff
    if (relH === 'column') {
      if (alignEl) {
        if (alignVal === 'center') colOffset = Math.round((sec.colW - cx) / 2)
        else if (alignVal === 'right') colOffset = Math.max(0, sec.colW - cx)
        else colOffset = 0
      }
    } else if (relH === 'margin' || relH === 'page') {
      let xMargin = rawOff
      if (alignEl) {
        const refW = relH === 'page' ? sec.pgW : sec.marginW
        const alignMargin = alignVal === 'center' ? Math.round((refW - cx) / 2) : alignVal === 'right' ? Math.max(0, refW - cx) : 0
        xMargin = relH === 'page' ? alignMargin - sec.marL : alignMargin
      } else if (relH === 'page') {
        xMargin = rawOff - sec.marL
      }
      if (sec.colsNum >= 2 && xMargin >= sec.colStep * 0.85) {
        const colIdx = Math.min(sec.colsNum - 1, Math.floor((xMargin + sec.colSpace * 0.5) / sec.colStep))
        colOffset = Math.round(xMargin - colIdx * sec.colStep)
      } else {
        colOffset = Math.round(xMargin)
      }
    } else {
      continue
    }

    posH.setAttribute('relativeFrom', 'column')
    if (alignEl && alignEl.parentNode === posH) posH.removeChild(alignEl)
    if (offHEl) {
      offHEl.textContent = String(colOffset)
    } else {
      const prefix = posH.prefix || 'wp'
      const newOff = doc.createElementNS(WP_NS, `${prefix}:posOffset`)
      newOff.textContent = String(colOffset)
      posH.appendChild(newOff)
    }
  }
}

/**
 * Prevents oversized inline images/diagrams from overflowing single-column bounds (~212pt = 2,700,000 EMU),
 * while restoring natural aspect ratio for severely squished wide landscape diagrams so they span cleanly across 1 column.
 */
function constrainOversizedDrawings(element, imageDimByRelId = null) {
  const MAX_COL_CX = 2700000 // ~212.6pt in EMUs (fits 2-col width cleanly)
  const MAX_COL_CY = 4800000 // ~378pt in EMUs (max figure height)
  const MAX_FULL_CX = 6100000 // ~480pt full printable width

  const drawings = Array.from(element.getElementsByTagNameNS(W_NS, 'drawing'))
  for (const drawing of drawings) {
    const boxes = Array.from(drawing.getElementsByTagNameNS(WP_NS, 'inline'))
    for (const box of boxes) {
      const extent = box.getElementsByTagNameNS(WP_NS, 'extent')[0]
      if (!extent) continue
      const cx = parseInt(extent.getAttribute('cx') || '0', 10)
      const cy = parseInt(extent.getAttribute('cy') || '0', 10)
      if (cx <= 0 || cy <= 0) continue

      let newCx = cx
      let newCy = cy

      // Check if an author squeezed a wide landscape diagram horizontally into a narrow 1-column box
      const blip = drawing.getElementsByTagNameNS(A_NS, 'blip')[0]
      const rId = blip?.getAttributeNS(R_NS, 'embed') || blip?.getAttribute('r:embed') || ''
      const dims = rId && imageDimByRelId ? imageDimByRelId.get(rId) : null
      if (dims && dims.width >= 400 && dims.height >= 120 && cx >= 1800000 && cy >= 600000) {
        const natAspect = dims.width / dims.height
        const renAspect = cx / cy
        if (natAspect >= 2.2 && natAspect / renAspect >= 1.65) {
          newCx = MAX_FULL_CX
          newCy = Math.min(MAX_COL_CY, Math.round(newCx / natAspect))
        }
      }

      if (newCx === cx && newCy === cy) {
        const scale = Math.min(1, MAX_COL_CX / cx, MAX_COL_CY / cy)
        if (scale < 1) {
          newCx = Math.round(cx * scale)
          newCy = Math.round(cy * scale)
        }
      }

      if (newCx !== cx || newCy !== cy) {
        extent.setAttribute('cx', String(newCx))
        extent.setAttribute('cy', String(newCy))
        const innerExts = Array.from(drawing.getElementsByTagNameNS(A_NS, 'ext'))
        for (const innerExt of innerExts) {
          if (innerExt.getAttribute('cx') === String(cx) && innerExt.getAttribute('cy') === String(cy)) {
            innerExt.setAttribute('cx', String(newCx))
            innerExt.setAttribute('cy', String(newCy))
          }
        }
      }
    }
  }
}

/**
 * Sanitizes author body elements to prevent premature column / page breaks,
 * embedded section breaks, author keep-chains, oversized images, and pageBreakBefore flags
 * that leave empty columns or blank page bottoms.
 */
export function sanitizeAuthorBodyElement(doc, element, context = {}) {
  if (!element) return

  // 1. Strip embedded sectPr inside pPr
  const sectPrs = Array.from(element.getElementsByTagNameNS(W_NS, 'sectPr'))
  for (const sp of sectPrs) {
    if (sp.parentNode) sp.parentNode.removeChild(sp)
  }

  // 2. Strip manual column breaks and page breaks
  const brs = Array.from(element.getElementsByTagNameNS(W_NS, 'br'))
  for (const br of brs) {
    const type = br.getAttributeNS(W_NS, 'type') || br.getAttribute('w:type')
    if (type === 'column' || type === 'page') {
      if (br.parentNode) br.parentNode.removeChild(br)
    }
  }

  const pBreaks = Array.from(element.getElementsByTagNameNS(W_NS, 'lastRenderedPageBreak'))
  for (const pb of pBreaks) {
    if (pb.parentNode) pb.parentNode.removeChild(pb)
  }

  // 3. Strip pageBreakBefore, suppressAutoHyphens, and inherited keepNext/keepLines chains
  for (const tag of ['pageBreakBefore', 'suppressAutoHyphens', 'keepNext', 'keepLines']) {
    const els = Array.from(element.getElementsByTagNameNS(W_NS, tag))
    for (const el of els) {
      if (el.parentNode) el.parentNode.removeChild(el)
    }
  }

  // 4. Constrain oversized drawings so figures don't force blank column/page breaks
  constrainOversizedDrawings(element, context?.imageDimByRelId || null)

  // 5. Sanitize negative paragraph indents across all paragraphs inside element
  const pPrList = Array.from(element.getElementsByTagNameNS(W_NS, 'pPr'))
  if (element.localName === 'p') {
    const directPPr = Array.from(element.childNodes).find((n) => n.nodeType === 1 && n.localName === 'pPr')
    if (directPPr && !pPrList.includes(directPPr)) pPrList.unshift(directPPr)
  }
  for (const pPr of pPrList) {
    const inds = Array.from(pPr.getElementsByTagNameNS(W_NS, 'ind'))
    for (const ind of inds) {
      const left = parseInt(ind.getAttributeNS(W_NS, 'left') || ind.getAttribute('w:left') || '0', 10)
      if (left < 0) {
        ind.setAttributeNS(W_NS, `${ind.prefix || 'w'}:left`, '0')
      }
      const firstLine = parseInt(ind.getAttributeNS(W_NS, 'firstLine') || ind.getAttribute('w:firstLine') || '0', 10)
      if (firstLine < 0) {
        ind.setAttributeNS(W_NS, `${ind.prefix || 'w'}:firstLine`, '0')
      }
    }
  }
}

/**
 * Extracts abstract and keywords from author DOCX front-matter as fallback when DB fields are empty.
 */
function extractAuthorFrontMatter(authorDoc) {
  const result = { abstract: '', keywordsLine: '' }
  if (!authorDoc) return result
  const authorBody = authorDoc.getElementsByTagNameNS(W_NS, 'body')[0]
  if (!authorBody) return result

  const children = Array.from(authorBody.childNodes).filter((n) => n.nodeType === 1)
  let inAbstract = false
  const abstractParts = []

  for (const child of children) {
    const tagName = child.localName || child.nodeName.split(':').pop()
    if (tagName === 'sectPr') continue
    const text = (child.textContent || '').trim()
    if (!text) continue
    const lower = text.toLowerCase()

    if (/^keywords?\s*[:.\-]/i.test(text)) {
      result.keywordsLine = text
      break
    }

    if (
      lower.startsWith('1. ') ||
      lower.startsWith('1 ') ||
      lower === 'introduction' ||
      lower.startsWith('1. introduction') ||
      lower === 'preamble' ||
      lower.startsWith('1. preamble') ||
      lower.startsWith('section 1')
    ) {
      break
    }

    if (/^abstract\s*$/i.test(text)) {
      inAbstract = true
      continue
    }

    const inlineAbs = text.match(/^abstract\s*[:.\-]\s*(.+)/i)
    if (inlineAbs) {
      inAbstract = true
      abstractParts.push(inlineAbs[1].trim())
      continue
    }

    if (inAbstract) {
      abstractParts.push(text)
    }
  }

  result.abstract = abstractParts.join(' ').trim()
  return result
}

/**
 * Extracts body paragraphs, headings, tables, and figures from author document,
 * stripping front-matter (title, authors, abstract, keywords) to prevent duplicate titles,
 * and sanitizing breaks to ensure two-column layout does not produce empty column spaces.
 */
async function extractAuthorBodyElements(authorZip, relIdMap, parser, context = {}) {
  const authorDocXml = await authorZip.file('word/document.xml')?.async('string')
  if (!authorDocXml) return []

  const authorDoc = parser.parseFromString(authorDocXml, 'text/xml')
  const authorBody = authorDoc.getElementsByTagNameNS(W_NS, 'body')[0]
  if (!authorBody) return []

  const titleText = context.manuscript?.title || ''
  const abstractText = context.manuscript?.abstract || ''

  const children = Array.from(authorBody.childNodes).filter((n) => n.nodeType === 1) // Element nodes
  const sectionMetricsByIdx = computeAuthorSectionMetrics(authorDoc, children)
  const imageDimByRelId = await collectAuthorImageDimensionsByNewRelId(authorZip, relIdMap)
  const bodyElements = []
  let reachedMainContent = false
  let inActiveAnchorCluster = false

  for (let idx = 0; idx < children.length; idx++) {
    const child = children[idx]
    const tagName = child.localName || child.nodeName.split(':').pop()

    // Skip top-level section properties (we use template's section structure)
    if (tagName === 'sectPr') continue

    const text = (child.textContent || '').trim()

    // If this paragraph matches the manuscript title or abstract, skip it unconditionally to prevent duplicates
    if (titleText && isMatchingTitle(text, titleText)) {
      continue
    }
    if (abstractText && isMatchingTitle(text, abstractText)) {
      continue
    }

    // Detect if this is front-matter (title, authors, abstract, keywords) to avoid duplicating
    if (!reachedMainContent) {
      const lower = text.toLowerCase()
      if (
        lower.startsWith('1. ') ||
        lower.startsWith('1 ') ||
        lower === 'introduction' ||
        lower.startsWith('1. introduction') ||
        lower.startsWith('section 1') ||
        lower.startsWith('i. introduction') ||
        lower.startsWith('1.0') ||
        lower.startsWith('1. background') ||
        lower === 'background' ||
        lower.startsWith('1. overview') ||
        lower === 'overview' ||
        lower === 'preamble' ||
        lower.startsWith('preamble:') ||
        lower.startsWith('1. preamble')
      ) {
        reachedMainContent = true
      } else {
        // Skip all front-matter before main content (title, authors, affiliations, abstract, keywords, blanks)
        continue
      }
    }

    // Update image, chart, and VML embed/id references with new rel IDs BEFORE aspect restoration checks remapped IDs
    remapAuthorRelationships(child, relIdMap)

    // Normalize horizontal anchor positions relative to author's section/columns before sectPr is stripped
    normalizeAuthorAnchorHorizontalPositions(authorDoc, child, sectionMetricsByIdx[idx])

    // Sanitize element to eliminate stray column/page breaks and embedded sectPr
    sanitizeAuthorBodyElement(authorDoc, child, { imageDimByRelId })

    const hasAnchors = isDiagramAnchorParagraph(child)
    if (hasAnchors) {
      inActiveAnchorCluster = true
    } else if (isElementEmpty(child)) {
      // Preserve ALL consecutive empty spacer paragraphs bridging two anchor-diagram paragraphs
      let hasUpcomingAnchor = false
      if (inActiveAnchorCluster) {
        for (let look = idx + 1; look < children.length && look <= idx + 8; look++) {
          const cand = children[look]
          const cTag = cand.localName || cand.nodeName.split(':').pop()
          if (cTag === 'sectPr') break
          if (cand.getElementsByTagNameNS(WP_NS, 'anchor').length > 0) {
            hasUpcomingAnchor = true
            break
          }
          if (!isElementEmpty(cand)) break
        }
      }
      if (!hasUpcomingAnchor) {
        inActiveAnchorCluster = false
        continue
      }
    } else {
      inActiveAnchorCluster = false
    }

    bodyElements.push(child)
  }

  // If we never hit a main-content marker, treat non-empty elements as body but filter out title and front-matter
  if (bodyElements.length === 0 && children.length > 0) {
    const fallbackList = children.filter((n) => {
      const tagName = n.localName || n.nodeName.split(':').pop()
      if (tagName === 'sectPr') return false
      const text = (n.textContent || '').trim()
      if (!text && n.getElementsByTagNameNS(WP_NS, 'anchor').length === 0 && n.getElementsByTagNameNS(W_NS, 'drawing').length === 0) return false
      if (titleText && isMatchingTitle(text, titleText)) return false
      if (abstractText && isMatchingTitle(text, abstractText)) return false
      const lower = text.toLowerCase()
      if (/^abstract\b/i.test(lower) || lower.startsWith('keywords:') || lower.startsWith('keyword:') || lower.startsWith('correspondence')) return false
      return true
    })
    for (const elem of fallbackList) {
      sanitizeAuthorBodyElement(authorDoc, elem)
      if (!isElementEmpty(elem)) {
        remapAuthorRelationships(elem, relIdMap)
        bodyElements.push(elem)
      }
    }
  }

  // Pop any trailing empty paragraphs to prevent empty column space at the end
  while (bodyElements.length > 0 && isElementEmpty(bodyElements[bodyElements.length - 1])) {
    bodyElements.pop()
  }

  return bodyElements
}

/**
 * Ensures all section margins have adequate top margin (>= 720 dxa / 36 pt / 0.5 in).
 * This prevents LibreOffice Writer / Word from placing body text on continuous sections
 * into the top header zone (e.g. yMin = 0.45 pt).
 */
export function normalizeSectionMargins(doc) {
  const pgMars = Array.from(doc.getElementsByTagNameNS(W_NS, 'pgMar'))
  for (const pgMar of pgMars) {
    const prefix = pgMar.prefix || 'w'
    const topStr = pgMar.getAttributeNS(W_NS, 'top') || pgMar.getAttribute(`${prefix}:top`) || pgMar.getAttribute('top') || '0'
    const topNum = parseInt(topStr, 10)
    if (isNaN(topNum) || topNum < 720) {
      pgMar.setAttributeNS(W_NS, `${prefix}:top`, '720')
      if (!pgMar.getAttributeNS(W_NS, 'header') && !pgMar.getAttribute(`${prefix}:header`)) {
        pgMar.setAttributeNS(W_NS, `${prefix}:header`, '360')
      }
    }
  }
}

function computeBalancedColumnWidths(colWidths, maxColumnWidthDxa) {
  const count = colWidths.length
  if (count === 0) return []
  const total = colWidths.reduce((sum, w) => sum + (w > 0 ? w : 0), 0)
  if (total <= 0) {
    const even = Math.floor(maxColumnWidthDxa / count)
    return Array.from({ length: count }, () => even)
  }

  const scaleFactor = total > maxColumnWidthDxa ? maxColumnWidthDxa / total : 1
  if (scaleFactor === 1) return [...colWidths]

  const minColW = Math.min(550, Math.floor(maxColumnWidthDxa / count))
  const scaled = colWidths.map((w) => Math.max(minColW, Math.round((w > 0 ? w : total / count) * scaleFactor)))

  // Rebalance excess over maxColumnWidthDxa proportionally from columns wider than minColW
  let sum = scaled.reduce((a, b) => a + b, 0)
  if (sum > maxColumnWidthDxa) {
    let excess = sum - maxColumnWidthDxa
    const reducibleIndices = scaled
      .map((w, idx) => ({ idx, slack: Math.max(0, w - minColW) }))
      .filter((item) => item.slack > 0)
    const totalSlack = reducibleIndices.reduce((a, b) => a + b.slack, 0)
    if (totalSlack > 0) {
      for (const item of reducibleIndices) {
        const cut = Math.min(item.slack, Math.round((item.slack / totalSlack) * excess))
        scaled[item.idx] -= cut
      }
      sum = scaled.reduce((a, b) => a + b, 0)
      for (let i = 0; i < scaled.length && sum > maxColumnWidthDxa; i++) {
        const take = Math.min(scaled[i] - minColW, sum - maxColumnWidthDxa)
        if (take > 0) {
          scaled[i] -= take
          sum -= take
        }
      }
    }
  }
  return scaled
}

function ensureAcademicTableBorders(doc, tblPr, prefix) {
  let tblBorders = tblPr.getElementsByTagNameNS(W_NS, 'tblBorders')[0]
  if (!tblBorders) {
    tblBorders = doc.createElementNS(W_NS, `${prefix}:tblBorders`)
    tblPr.appendChild(tblBorders)
  }

  const borderSpecs = {
    top: { val: 'single', sz: '8', space: '0', color: '1F2937' },
    bottom: { val: 'single', sz: '8', space: '0', color: '1F2937' },
    insideH: { val: 'single', sz: '4', space: '0', color: 'D1D5DB' },
    left: { val: 'none', sz: '0', space: '0', color: 'auto' },
    right: { val: 'none', sz: '0', space: '0', color: 'auto' },
    insideV: { val: 'none', sz: '0', space: '0', color: 'auto' },
  }

  const hasVisibleBorder = Array.from(tblBorders.childNodes).some((n) => {
    if (n.nodeType !== 1) return false
    const val = n.getAttributeNS(W_NS, 'val') || n.getAttribute(`${prefix}:val`) || n.getAttribute('val')
    return val && val !== 'none' && val !== 'nil'
  })

  if (!hasVisibleBorder) {
    while (tblBorders.firstChild) tblBorders.removeChild(tblBorders.firstChild)
    for (const [edge, spec] of Object.entries(borderSpecs)) {
      const el = doc.createElementNS(W_NS, `${prefix}:${edge}`)
      el.setAttributeNS(W_NS, `${prefix}:val`, spec.val)
      el.setAttributeNS(W_NS, `${prefix}:sz`, spec.sz)
      el.setAttributeNS(W_NS, `${prefix}:space`, spec.space)
      el.setAttributeNS(W_NS, `${prefix}:color`, spec.color)
      tblBorders.appendChild(el)
    }
  }

  if (!tblPr.getElementsByTagNameNS(W_NS, 'tblCellMar')[0]) {
    const cellMar = doc.createElementNS(W_NS, `${prefix}:tblCellMar`)
    for (const [side, val] of [['top', '60'], ['left', '80'], ['bottom', '60'], ['right', '80']]) {
      const sideEl = doc.createElementNS(W_NS, `${prefix}:${side}`)
      sideEl.setAttributeNS(W_NS, `${prefix}:w`, val)
      sideEl.setAttributeNS(W_NS, `${prefix}:type`, 'dxa')
      cellMar.appendChild(sideEl)
    }
    tblPr.appendChild(cellMar)
  }
}

function ensureTableRowBreakRules(doc, tbl) {
  const rows = Array.from(tbl.getElementsByTagNameNS(W_NS, 'tr')).filter((tr) => tr.parentNode === tbl)
  if (rows.length === 0) return

  const firstRowEmpty = (rows[0].textContent || '').trim().length === 0
  const isSmallVisualGrid = firstRowEmpty && rows.length <= 6

  let inHeaderBlock = !firstRowEmpty && rows.length >= 2

  for (let rIdx = 0; rIdx < rows.length; rIdx++) {
    const tr = rows[rIdx]
    const prefix = tr.prefix || 'w'
    let trPr = tr.getElementsByTagNameNS(W_NS, 'trPr')[0]
    if (!trPr) {
      trPr = doc.createElementNS(W_NS, `${prefix}:trPr`)
      tr.insertBefore(trPr, tr.firstChild)
    }

    if (!trPr.getElementsByTagNameNS(W_NS, 'cantSplit')[0]) {
      trPr.appendChild(doc.createElementNS(W_NS, `${prefix}:cantSplit`))
    }

    if (rIdx > 0 && inHeaderBlock) {
      // Continue header block ONLY if this row has a vMerge continuation (without val="restart") from row 0
      const vMerges = Array.from(tr.getElementsByTagNameNS(W_NS, 'vMerge'))
      const continuesHeader = vMerges.some((vm) => {
        const val = vm.getAttributeNS(W_NS, 'val') || vm.getAttribute(`${prefix}:val`) || vm.getAttribute('val')
        return !val || val === 'continue'
      })
      if (!continuesHeader || rIdx > 2) {
        inHeaderBlock = false
      }
    }

    if (inHeaderBlock && !trPr.getElementsByTagNameNS(W_NS, 'tblHeader')[0]) {
      trPr.appendChild(doc.createElementNS(W_NS, `${prefix}:tblHeader`))
    }

    if (isSmallVisualGrid && rIdx < rows.length - 1) {
      for (const cellP of Array.from(tr.getElementsByTagNameNS(W_NS, 'p'))) {
        ensureParagraphKeep(doc, cellP, { keepNext: true, keepLines: true })
      }
    }
  }
}

/**
 * Sanitizes and fits all tables to ensure they never bleed outside the margins,
 * use clean academic borders, repeat header rows across page breaks, keep rows intact,
 * and left-align narrow table cells to avoid justification rivers.
 */
export function sanitizeAndFitTables(doc, maxColumnWidthDxa = 4950) {
  const tables = Array.from(doc.getElementsByTagNameNS(W_NS, 'tbl'))

  for (const tbl of tables) {
    const prefix = tbl.prefix || 'w'

    // 1. Get or create tblPr
    let tblPr = tbl.getElementsByTagNameNS(W_NS, 'tblPr')[0]
    if (!tblPr) {
      tblPr = doc.createElementNS(W_NS, `${prefix}:tblPr`)
      tbl.insertBefore(tblPr, tbl.firstChild)
    }

    // 2. Remove floating positioning tblpPr (floating tables escape margins in multi-column)
    const tblpPrs = Array.from(tblPr.getElementsByTagNameNS(W_NS, 'tblpPr'))
    for (const p of tblpPrs) {
      tblPr.removeChild(p)
    }

    // 3. Ensure left alignment so table starts at column left margin, never negative
    let jc = tblPr.getElementsByTagNameNS(W_NS, 'jc')[0]
    if (!jc) {
      jc = doc.createElementNS(W_NS, `${prefix}:jc`)
      tblPr.appendChild(jc)
    }
    jc.setAttributeNS(W_NS, `${prefix}:val`, 'left')

    // 4. Ensure table indent tblInd is >= 0 (never negative)
    let tblInd = tblPr.getElementsByTagNameNS(W_NS, 'tblInd')[0]
    if (tblInd) {
      const indVal = parseInt(tblInd.getAttributeNS(W_NS, 'w') || tblInd.getAttribute(`${prefix}:w`) || '0', 10)
      if (indVal < 0) {
        tblInd.setAttributeNS(W_NS, `${prefix}:w`, '0')
      }
    } else {
      tblInd = doc.createElementNS(W_NS, `${prefix}:tblInd`)
      tblInd.setAttributeNS(W_NS, `${prefix}:w`, '0')
      tblInd.setAttributeNS(W_NS, `${prefix}:type`, 'dxa')
      tblPr.appendChild(tblInd)
    }

    // 5. Measure and rebalance gridCol widths
    const tblGrid = tbl.getElementsByTagNameNS(W_NS, 'tblGrid')[0]
    const gridCols = tblGrid ? Array.from(tblGrid.getElementsByTagNameNS(W_NS, 'gridCol')) : []
    let totalGridWidth = 0
    const colWidths = []

    for (const col of gridCols) {
      const wVal = parseInt(col.getAttributeNS(W_NS, 'w') || col.getAttribute(`${prefix}:w`) || '0', 10)
      colWidths.push(wVal)
      totalGridWidth += wVal
    }

    // Check tblW
    let tblW = tblPr.getElementsByTagNameNS(W_NS, 'tblW')[0]
    const tblWVal = tblW ? parseInt(tblW.getAttributeNS(W_NS, 'w') || tblW.getAttribute(`${prefix}:w`) || '0', 10) : 0
    const effectiveTotalWidth = Math.max(totalGridWidth, tblWVal)

    const shouldScale = effectiveTotalWidth > maxColumnWidthDxa
    const scaleFactor = shouldScale ? maxColumnWidthDxa / effectiveTotalWidth : 1
    const balancedColWidths = shouldScale ? computeBalancedColumnWidths(colWidths, maxColumnWidthDxa) : colWidths

    if (shouldScale) {
      for (let c = 0; c < gridCols.length; c++) {
        gridCols[c].setAttributeNS(W_NS, `${prefix}:w`, String(balancedColWidths[c]))
      }

      if (!tblW) {
        tblW = doc.createElementNS(W_NS, `${prefix}:tblW`)
        tblPr.appendChild(tblW)
      }
      tblW.setAttributeNS(W_NS, `${prefix}:w`, String(maxColumnWidthDxa))
      tblW.setAttributeNS(W_NS, `${prefix}:type`, 'dxa')
    }

    // 6. Academic table borders, header repeat, and cantSplit rows
    ensureAcademicTableBorders(doc, tblPr, prefix)
    ensureTableRowBreakRules(doc, tbl)

    // 7. Sanitize cells in all rows
    const rows = Array.from(tbl.getElementsByTagNameNS(W_NS, 'tr')).filter((tr) => tr.parentNode === tbl)
    for (const tr of rows) {
      const rowCells = Array.from(tr.getElementsByTagNameNS(W_NS, 'tc')).filter((tc) => tc.parentNode === tr)
      let colCursor = 0
      for (const tc of rowCells) {
        const tcPr = tc.getElementsByTagNameNS(W_NS, 'tcPr')[0]
        let span = 1
        if (tcPr) {
          const gridSpan = tcPr.getElementsByTagNameNS(W_NS, 'gridSpan')[0]
          if (gridSpan) {
            span = Math.max(1, parseInt(gridSpan.getAttributeNS(W_NS, 'val') || gridSpan.getAttribute(`${prefix}:val`) || '1', 10) || 1)
          }

          if (shouldScale) {
            const tcW = tcPr.getElementsByTagNameNS(W_NS, 'tcW')[0]
            if (tcW) {
              const spanWidth = balancedColWidths.slice(colCursor, colCursor + span).reduce((a, b) => a + b, 0)
              const curW = parseInt(tcW.getAttributeNS(W_NS, 'w') || tcW.getAttribute(`${prefix}:w`) || '0', 10)
              const targetW = spanWidth > 0 ? spanWidth : Math.max(300, Math.round(curW * scaleFactor))
              if (curW > 0 || spanWidth > 0) {
                tcW.setAttributeNS(W_NS, `${prefix}:w`, String(targetW))
                tcW.setAttributeNS(W_NS, `${prefix}:type`, 'dxa')
              }
            }
          }

          // Remove noWrap so text wraps cleanly inside narrow columns
          const noWraps = Array.from(tcPr.getElementsByTagNameNS(W_NS, 'noWrap'))
          for (const nw of noWraps) {
            tcPr.removeChild(nw)
          }
        }
        colCursor += span

        // Switch justified table cell paragraphs to left-aligned to prevent spacing rivers
        const cellParagraphs = Array.from(tc.getElementsByTagNameNS(W_NS, 'p'))
        for (const cp of cellParagraphs) {
          const cpPrefix = cp.prefix || prefix
          let cpPr = cp.getElementsByTagNameNS(W_NS, 'pPr')[0]
          if (!cpPr) {
            cpPr = doc.createElementNS(W_NS, `${cpPrefix}:pPr`)
            cp.insertBefore(cpPr, cp.firstChild)
          }
          let cpJc = cpPr.getElementsByTagNameNS(W_NS, 'jc')[0]
          const curJc = cpJc ? (cpJc.getAttributeNS(W_NS, 'val') || cpJc.getAttribute(`${cpPrefix}:val`)) : null
          if (!cpJc || curJc === 'both' || curJc === 'distribute') {
            if (!cpJc) {
              cpJc = doc.createElementNS(W_NS, `${cpPrefix}:jc`)
              cpPr.appendChild(cpJc)
            }
            cpJc.setAttributeNS(W_NS, `${cpPrefix}:val`, 'left')
          }
        }

        if (shouldScale && gridCols.length >= 4) {
          let cellMar = tblPr.getElementsByTagNameNS(W_NS, 'tblCellMar')[0]
          if (!cellMar) {
            cellMar = doc.createElementNS(W_NS, `${prefix}:tblCellMar`)
            tblPr.appendChild(cellMar)
          }
          while (cellMar.firstChild) cellMar.removeChild(cellMar.firstChild)
          for (const [side, val] of [['top', '45'], ['left', '45'], ['bottom', '45'], ['right', '45']]) {
            const sideEl = doc.createElementNS(W_NS, `${prefix}:${side}`)
            sideEl.setAttributeNS(W_NS, `${prefix}:w`, val)
            sideEl.setAttributeNS(W_NS, `${prefix}:type`, 'dxa')
            cellMar.appendChild(sideEl)
          }

          const runs = Array.from(tc.getElementsByTagNameNS(W_NS, 'r'))
          for (const r of runs) {
            const rPr = r.getElementsByTagNameNS(W_NS, 'rPr')[0]
            if (rPr) {
              const sz = rPr.getElementsByTagNameNS(W_NS, 'sz')[0]
              if (sz) {
                const szVal = parseInt(sz.getAttributeNS(W_NS, 'val') || sz.getAttribute(`${prefix}:val`) || '20', 10)
                if (szVal > 15) {
                  sz.setAttributeNS(W_NS, `${prefix}:val`, '15')
                }
              }
              const szCs = rPr.getElementsByTagNameNS(W_NS, 'szCs')[0]
              if (szCs) {
                const szCsVal = parseInt(szCs.getAttributeNS(W_NS, 'val') || szCs.getAttribute(`${prefix}:val`) || '20', 10)
                if (szCsVal > 15) {
                  szCs.setAttributeNS(W_NS, `${prefix}:val`, '15')
                }
              }
            }
          }
        }
      }
    }

    // Set fixed layout to prevent expansion beyond column boundaries
    let tblLayout = tblPr.getElementsByTagNameNS(W_NS, 'tblLayout')[0]
    if (!tblLayout) {
      tblLayout = doc.createElementNS(W_NS, `${prefix}:tblLayout`)
      tblPr.appendChild(tblLayout)
    }
    tblLayout.setAttributeNS(W_NS, `${prefix}:type`, 'fixed')
  }
}

/**
 * Injects Received / Revised / Accepted dates into the date box (Rectangle 2)
 * in the publication header and replaces any existing date placeholders.
 */
export function updateDatesInDocument(doc, body, datesLine) {
  if (!datesLine) return false

  let datesUpdated = false
  const paragraphs = Array.from(body.getElementsByTagNameNS(W_NS, 'p'))

  for (const p of paragraphs) {
    const text = (p.textContent || '').trim()

    // 1. Update the date box shape (Rectangle 2) anchored in Article ID paragraph
    if (text.includes('Article ID:')) {
      // 1.1 DrawingML dates shape (wps:wsp)
      const wsps = Array.from(p.getElementsByTagNameNS('*', 'wsp'))
      for (const wsp of wsps) {
        // Skip Crossref drawing shape
        const wspText = wsp.textContent || ''
        if (wspText.includes('Crossref')) continue

        // Remove fill & line border (Item 2: remove white rectangle box behind dates)
        let spPr = wsp.getElementsByTagNameNS('*', 'spPr')[0]
        if (spPr) {
          // Remove existing fills
          const fills = Array.from(spPr.childNodes).filter((n) => n.nodeType === 1 && (n.localName || '').endsWith('Fill'))
          for (const f of fills) spPr.removeChild(f)
          const noFill = doc.createElementNS(A_NS, 'a:noFill')
          spPr.appendChild(noFill)

          // Border outline: noFill
          let ln = spPr.getElementsByTagNameNS('*', 'ln')[0]
          if (!ln) {
            ln = doc.createElementNS(A_NS, 'a:ln')
            spPr.appendChild(ln)
          } else {
            while (ln.firstChild) ln.removeChild(ln.firstChild)
          }
          const lnNoFill = doc.createElementNS(A_NS, 'a:noFill')
          ln.appendChild(lnNoFill)

          // Widen shape extent to 410pt (5207000 EMU) and height to 28pt (355600 EMU) to fit Received | Accepted | Published cleanly
          const ext = spPr.getElementsByTagNameNS('*', 'ext')[0]
          if (ext) {
            ext.setAttribute('cx', '5207000')
            ext.setAttribute('cy', '355600')
          }
        }

        // Remove shape theme styles / shadow effects
        const style = wsp.getElementsByTagNameNS('*', 'style')[0]
        if (style && style.parentNode) {
          style.parentNode.removeChild(style)
        }

        // Set body padding to 0 so full width is available
        const bodyPr = wsp.getElementsByTagNameNS('*', 'bodyPr')[0]
        if (bodyPr) {
          bodyPr.setAttribute('lIns', '0')
          bodyPr.setAttribute('tIns', '0')
          bodyPr.setAttribute('rIns', '0')
          bodyPr.setAttribute('bIns', '0')
        }

        // Update anchor extent, remove shadow effects extent, and align to 0 margin (no negative offset)
        let parent = wsp.parentNode
        while (parent && parent !== p) {
          if ((parent.localName || '').toLowerCase() === 'anchor') {
            const ext = parent.getElementsByTagNameNS('*', 'extent')[0]
            if (ext) {
              ext.setAttribute('cx', '5207000')
              ext.setAttribute('cy', '355600')
            }
            const effectExt = parent.getElementsByTagNameNS('*', 'effectExtent')[0]
            if (effectExt) {
              effectExt.setAttribute('l', '0')
              effectExt.setAttribute('t', '0')
              effectExt.setAttribute('r', '0')
              effectExt.setAttribute('b', '0')
            }
            parent.setAttribute('distL', '0')
            parent.setAttribute('distR', '0')
            const posH = parent.getElementsByTagNameNS('*', 'positionH')[0]
            if (posH) {
              const posOffset = posH.getElementsByTagNameNS('*', 'posOffset')[0]
              if (posOffset) {
                posOffset.textContent = '0'
              }
            }
            break
          }
          parent = parent.parentNode
        }

        // Update text run inside txbx
        const txbx = wsp.getElementsByTagNameNS(W_NS, 'txbxContent')[0] || wsp.getElementsByTagNameNS('*', 'txbxContent')[0]
        if (txbx) {
          let innerP = txbx.getElementsByTagNameNS(W_NS, 'p')[0]
          if (!innerP) {
            innerP = doc.createElementNS(W_NS, 'w:p')
            txbx.appendChild(innerP)
          }
          setDatesInParagraph(doc, innerP, datesLine)
          datesUpdated = true
        }
      }

      // 1.2 VML fallback rect (Rectangle 2)
      const vmlRects = Array.from(p.getElementsByTagNameNS(VML_NS, 'rect'))
      for (const rect of vmlRects) {
        const id = rect.getAttribute('id') || ''
        if (id.includes('Rectangle 2') || (!id.includes('Rectangle 1') && !rect.textContent.includes('Crossref'))) {
          rect.setAttribute('fillcolor', 'none')
          rect.setAttribute('filled', 'f')
          rect.setAttribute('stroked', 'f')
          rect.setAttribute('strokecolor', 'none')
          let style = rect.getAttribute('style') || ''
          style = style.replace(/width:[^;]+;/i, 'width:410pt;')
          style = style.replace(/margin-left:[^;]+;/i, 'margin-left:0pt;')
          style = style.replace(/height:[^;]+;/i, 'height:28pt;')
          rect.setAttribute('style', style)
          const shadows = Array.from(rect.getElementsByTagNameNS(VML_NS, 'shadow'))
          for (const s of shadows) {
            s.setAttribute('on', 'f')
          }
          const txbx = rect.getElementsByTagNameNS(W_NS, 'txbxContent')[0] || rect.getElementsByTagNameNS('*', 'txbxContent')[0]
          if (txbx) {
            let innerP = txbx.getElementsByTagNameNS(W_NS, 'p')[0]
            if (innerP) {
              setDatesInParagraph(doc, innerP, datesLine)
            }
          }
        }
      }
    }

    // 2. Also check if any standalone paragraph outside txbxContent contains Received:
    if ((p.parentNode?.localName || '') !== 'txbxContent') {
      if (text.includes('Received: 8 August 2019') || text.includes('Received:')) {
        const runs = Array.from(p.getElementsByTagNameNS(W_NS, 'r'))
        for (let i = 0; i < runs.length; i++) {
          if (runs[i].getElementsByTagNameNS('*', 'drawing').length > 0 || runs[i].getElementsByTagNameNS('*', 'pict').length > 0) continue
          const rText = getText(runs[i])
          if (rText.includes('Received:')) {
            setRunWithBreaks(doc, runs[i], datesLine)
            datesUpdated = true
          }
        }
      }
    }
  }

  return datesUpdated
}

/**
 * Updates footer1.xml to ensure ASGARD branding styling and right-aligned page numbering.
 */
export function updateFooter(footerDoc) {
  if (!footerDoc) return
  const paragraphs = Array.from(footerDoc.getElementsByTagNameNS(W_NS, 'p'))
  for (const p of paragraphs) {
    const text = (p.textContent || '').trim()
    if (text.includes('ASGARD')) {
      const prefix = p.prefix || 'w'

      // 1. Set right tab stop at 10037 dxa
      let pPr = p.getElementsByTagNameNS(W_NS, 'pPr')[0]
      if (!pPr) {
        pPr = footerDoc.createElementNS(W_NS, `${prefix}:pPr`)
        p.insertBefore(pPr, p.firstChild)
      }
      let tabs = pPr.getElementsByTagNameNS(W_NS, 'tabs')[0]
      if (!tabs) {
        tabs = footerDoc.createElementNS(W_NS, `${prefix}:tabs`)
        pPr.appendChild(tabs)
      }
      let rightTab = null
      const tabList = Array.from(tabs.getElementsByTagNameNS(W_NS, 'tab'))
      for (const t of tabList) {
        if ((t.getAttributeNS(W_NS, 'val') || t.getAttribute(`${prefix}:val`)) === 'right') {
          rightTab = t
          break
        }
      }
      if (!rightTab) {
        rightTab = footerDoc.createElementNS(W_NS, `${prefix}:tab`)
        tabs.appendChild(rightTab)
      }
      rightTab.setAttributeNS(W_NS, `${prefix}:val`, 'right')
      rightTab.setAttributeNS(W_NS, `${prefix}:pos`, '10037')

      // 2. Format ASGARD run with EB Garamond and Navy blue color
      const runs = Array.from(p.getElementsByTagNameNS(W_NS, 'r'))
      let asgardRun = null
      for (const r of runs) {
        const rText = (r.textContent || '').trim()
        if (rText.includes('ASGARD')) {
          asgardRun = r
          setRunFont(footerDoc, r, EB_GARAMOND)
          setRunColor(footerDoc, r, '0B1B3A')
        } else if (asgardRun && !r.getElementsByTagNameNS(W_NS, 'fldSimple').length && !r.getElementsByTagNameNS(W_NS, 'tab').length) {
          // Remove stray spacer runs after ASGARD
          if (r.parentNode) r.parentNode.removeChild(r)
        }
      }

      // 3. Check if page number field already exists
      let hasPageField = false
      const flds = Array.from(p.getElementsByTagNameNS(W_NS, 'fldSimple'))
      for (const fld of flds) {
        const instr = fld.getAttributeNS(W_NS, 'instr') || fld.getAttribute('w:instr') || ''
        if (instr.includes('PAGE')) {
          hasPageField = true
          break
        }
      }

      if (!hasPageField) {
        // Tab run to jump to right tab stop
        const tabRun = footerDoc.createElementNS(W_NS, `${prefix}:r`)
        const tabEl = footerDoc.createElementNS(W_NS, `${prefix}:tab`)
        tabRun.appendChild(tabEl)
        p.appendChild(tabRun)

        // "Page " label run
        const labelRun = footerDoc.createElementNS(W_NS, `${prefix}:r`)
        const labelRPr = footerDoc.createElementNS(W_NS, `${prefix}:rPr`)
        const labelFonts = footerDoc.createElementNS(W_NS, `${prefix}:rFonts`)
        labelFonts.setAttributeNS(W_NS, `${prefix}:ascii`, EB_GARAMOND)
        labelFonts.setAttributeNS(W_NS, `${prefix}:hAnsi`, EB_GARAMOND)
        labelFonts.setAttributeNS(W_NS, `${prefix}:cs`, EB_GARAMOND)
        labelRPr.appendChild(labelFonts)
        const labelColor = footerDoc.createElementNS(W_NS, `${prefix}:color`)
        labelColor.setAttributeNS(W_NS, `${prefix}:val`, '0B1B3A')
        labelRPr.appendChild(labelColor)
        const labelBold = footerDoc.createElementNS(W_NS, `${prefix}:b`)
        labelRPr.appendChild(labelBold)
        const labelSz = footerDoc.createElementNS(W_NS, `${prefix}:sz`)
        labelSz.setAttributeNS(W_NS, `${prefix}:val`, '20')
        labelRPr.appendChild(labelSz)
        labelRun.appendChild(labelRPr)
        const labelT = footerDoc.createElementNS(W_NS, `${prefix}:t`)
        labelT.setAttribute('xml:space', 'preserve')
        labelT.textContent = 'Page '
        labelRun.appendChild(labelT)
        p.appendChild(labelRun)

        // Dynamic PAGE field
        const fldSimple = footerDoc.createElementNS(W_NS, `${prefix}:fldSimple`)
        fldSimple.setAttributeNS(W_NS, `${prefix}:instr`, 'PAGE')
        const fieldRun = footerDoc.createElementNS(W_NS, `${prefix}:r`)
        const fieldRPr = footerDoc.createElementNS(W_NS, `${prefix}:rPr`)
        const fieldFonts = footerDoc.createElementNS(W_NS, `${prefix}:rFonts`)
        fieldFonts.setAttributeNS(W_NS, `${prefix}:ascii`, EB_GARAMOND)
        fieldFonts.setAttributeNS(W_NS, `${prefix}:hAnsi`, EB_GARAMOND)
        fieldFonts.setAttributeNS(W_NS, `${prefix}:cs`, EB_GARAMOND)
        fieldRPr.appendChild(fieldFonts)
        const fieldColor = footerDoc.createElementNS(W_NS, `${prefix}:color`)
        fieldColor.setAttributeNS(W_NS, `${prefix}:val`, '0B1B3A')
        fieldRPr.appendChild(fieldColor)
        const fieldBold = footerDoc.createElementNS(W_NS, `${prefix}:b`)
        fieldRPr.appendChild(fieldBold)
        const fieldSz = footerDoc.createElementNS(W_NS, `${prefix}:sz`)
        fieldSz.setAttributeNS(W_NS, `${prefix}:val`, '20')
        fieldRPr.appendChild(fieldSz)
        fieldRun.appendChild(fieldRPr)
        const fieldT = footerDoc.createElementNS(W_NS, `${prefix}:t`)
        fieldT.textContent = '1'
        fieldRun.appendChild(fieldT)
        fldSimple.appendChild(fieldRun)
        p.appendChild(fldSimple)
      }
    }
  }
}

function ensureParagraphKeep(doc, pNode, { keepNext = false, keepLines = false } = {}) {
  if (!pNode || (!keepNext && !keepLines)) return
  const prefix = pNode.prefix || doc.documentElement?.prefix || 'w'
  let pPr = pNode.getElementsByTagNameNS(W_NS, 'pPr')[0]
  if (!pPr) {
    pPr = doc.createElementNS(W_NS, `${prefix}:pPr`)
    pNode.insertBefore(pPr, pNode.firstChild)
  }
  if (keepNext && !pPr.getElementsByTagNameNS(W_NS, 'keepNext')[0]) {
    pPr.appendChild(doc.createElementNS(W_NS, `${prefix}:keepNext`))
  }
  if (keepLines && !pPr.getElementsByTagNameNS(W_NS, 'keepLines')[0]) {
    pPr.appendChild(doc.createElementNS(W_NS, `${prefix}:keepLines`))
  }
}

function isParagraphMostlyBold(pNode) {
  const runs = Array.from(pNode.getElementsByTagNameNS(W_NS, 'r')).filter((r) => (r.textContent || '').trim().length > 0)
  if (runs.length === 0) return false
  return runs.every((r) => {
    const rPr = r.getElementsByTagNameNS(W_NS, 'rPr')[0]
    if (!rPr) return false
    const b = rPr.getElementsByTagNameNS(W_NS, 'b')[0]
    if (!b) return false
    const val = b.getAttributeNS(W_NS, 'val') || b.getAttribute(`${b.prefix || 'w'}:val`)
    return val !== '0' && val !== 'false'
  })
}

function isHeadingParagraph(pNode) {
  if (!pNode) return false
  const pStyle = pNode.getElementsByTagNameNS(W_NS, 'pStyle')[0]
  const styleVal = pStyle
    ? (pStyle.getAttributeNS(W_NS, 'val') || pStyle.getAttribute(`${pStyle.prefix || 'w'}:val`) || pStyle.getAttribute('val') || '')
    : ''
  if (/^Heading[1-9]|^Title$|^Subtitle$|^Section/i.test(styleVal)) {
    return true
  }
  const text = (pNode.textContent || '').trim()
  if (!text || text.length > 140) return false
  if (/\b(?:doi:|https?:\/\/|pp\.|vol\.|\(\d{4}\))/i.test(text)) return false

  const wordCount = text.split(/\s+/).length
  const endsWithSentencePunct = /[.;?!]$/.test(text)
  const mostlyBold = isParagraphMostlyBold(pNode)

  if (/^Algorithm\s+\d+\b/i.test(text)) return true
  if (/^(?:abstract|introduction|background|related work|methodology|methods|materials and methods|experimental setup|results|results and discussion|discussion|conclusion|conclusions|references|bibliography|acknowledg(?:e)?ments|conflict of interest|ethics statement|data and code availability|funding|author contributions|future work|appendix(?:\s+[A-Z0-9]+)?)$/i.test(text)) {
    return true
  }

  // Numbered headings: require trailing dot on Roman numerals (e.g. "II. Related Work")
  // and exclude multi-word non-bold sentence prose ending in punctuation (e.g. "1. The model was trained...")
  const matchesNumbered =
    /^(?:(?:I|II|III|IV|V|VI|VII|VIII|IX|X|XI|XII)\.\s+[A-Z]|\d+(?:\.\d+)+\.?\s+[A-Za-z]|\d+\.?\s+[A-Z])/.test(text)
  if (!matchesNumbered) return false
  if (endsWithSentencePunct && wordCount >= 6 && !mostlyBold) return false
  return wordCount <= 12 || mostlyBold
}

/**
 * Ensures <w:pPr> exists on a paragraph node and returns it.
 */
function ensureParagraphPr(doc, pNode) {
  const prefix = pNode.prefix || 'w'
  let pPr = null
  for (let i = 0; i < pNode.childNodes.length; i++) {
    const child = pNode.childNodes[i]
    if (child.nodeType === 1 && child.localName === 'pPr' && child.namespaceURI === W_NS) {
      pPr = child
      break
    }
  }
  if (!pPr) {
    pPr = doc.createElementNS(W_NS, `${prefix}:pPr`)
    pNode.insertBefore(pPr, pNode.firstChild)
  }
  return pPr
}

/**
 * Inserts a child property element into <w:pPr> before <w:rPr>/<w:sectPr> to preserve OOXML schema order.
 */
function insertIntoParagraphPr(pPr, el) {
  let anchor = null
  for (let i = 0; i < pPr.childNodes.length; i++) {
    const child = pPr.childNodes[i]
    if (
      child.nodeType === 1 &&
      child.namespaceURI === W_NS &&
      (child.localName === 'rPr' || child.localName === 'sectPr')
    ) {
      anchor = child
      break
    }
  }
  if (anchor) {
    pPr.insertBefore(el, anchor)
  } else {
    pPr.appendChild(el)
  }
}

/**
 * Forces paragraph justification (<w:jc w:val="..."/>).
 */
function setParagraphJustification(doc, pNode, val) {
  const pPr = ensureParagraphPr(doc, pNode)
  const prefix = pPr.prefix || pNode.prefix || 'w'
  let jc = pPr.getElementsByTagNameNS(W_NS, 'jc')[0]
  if (!jc) {
    jc = doc.createElementNS(W_NS, `${prefix}:jc`)
    insertIntoParagraphPr(pPr, jc)
  }
  jc.setAttributeNS(W_NS, `${prefix}:val`, val)
}

/**
 * Suppresses automatic hyphenation on a paragraph (<w:suppressAutoHyphens/>).
 */
function setParagraphSuppressAutoHyphens(doc, pNode) {
  const pPr = ensureParagraphPr(doc, pNode)
  const prefix = pPr.prefix || pNode.prefix || 'w'
  let el = pPr.getElementsByTagNameNS(W_NS, 'suppressAutoHyphens')[0]
  if (!el) {
    el = doc.createElementNS(W_NS, `${prefix}:suppressAutoHyphens`)
    insertIntoParagraphPr(pPr, el)
  }
  el.setAttributeNS(W_NS, `${prefix}:val`, '1')
}

function isInsideMathNode(node) {
  let curr = node?.parentNode
  while (curr) {
    if (curr.nodeType === 1 && (curr.localName === 'oMath' || curr.localName === 'oMathPara')) {
      return true
    }
    curr = curr.parentNode
  }
  return false
}

function isInsideTableCell(node) {
  let curr = node?.parentNode
  while (curr) {
    if (curr.nodeType === 1 && curr.localName === 'tc' && curr.namespaceURI === W_NS) {
      return true
    }
    curr = curr.parentNode
  }
  return false
}

function isInsideTextBox(node) {
  let curr = node?.parentNode
  while (curr) {
    if (curr.nodeType === 1 && (curr.localName === 'txbxContent' || curr.localName === 'pict')) {
      return true
    }
    curr = curr.parentNode
  }
  return false
}

function isDisplayMathOnlyParagraph(pNode) {
  if (pNode.getElementsByTagNameNS(M_NS, 'oMathPara').length > 0) return true
  if (pNode.getElementsByTagNameNS(M_NS, 'oMath').length === 0) return false
  const plainRuns = Array.from(pNode.getElementsByTagNameNS(W_NS, 'r')).filter(
    (r) => !isInsideMathNode(r) && (r.textContent || '').trim().length > 0
  )
  return plainRuns.length === 0
}

/**
 * Clamps excessive spacing from imported author documents so pages fill densely without vertical gaps.
 */
function normalizeImportedParagraphSpacing(doc, pNode, isHeading) {
  const pPr = ensureParagraphPr(doc, pNode)
  const prefix = pPr.prefix || pNode.prefix || 'w'
  let spacing = pPr.getElementsByTagNameNS(W_NS, 'spacing')[0]
  if (!spacing) {
    spacing = doc.createElementNS(W_NS, `${prefix}:spacing`)
    insertIntoParagraphPr(pPr, spacing)
  }

  for (const autoAttr of ['beforeAutospacing', 'afterAutospacing']) {
    spacing.removeAttributeNS(W_NS, autoAttr)
    spacing.removeAttribute(`${prefix}:${autoAttr}`)
    spacing.removeAttribute(autoAttr)
  }

  const maxBefore = isHeading ? 180 : 60
  const maxAfter = isHeading ? 80 : 120
  const before = parseInt(spacing.getAttributeNS(W_NS, 'before') || spacing.getAttribute(`${prefix}:before`) || '', 10)
  const after = parseInt(spacing.getAttributeNS(W_NS, 'after') || spacing.getAttribute(`${prefix}:after`) || '', 10)
  if (isNaN(before) || before > maxBefore) {
    spacing.setAttributeNS(W_NS, `${prefix}:before`, String(isHeading ? 140 : 0))
  }
  if (isNaN(after) || after > maxAfter) {
    spacing.setAttributeNS(W_NS, `${prefix}:after`, String(isHeading ? 60 : 100))
  }

  const lineRule = spacing.getAttributeNS(W_NS, 'lineRule') || spacing.getAttribute(`${prefix}:lineRule`) || 'auto'
  const line = parseInt(spacing.getAttributeNS(W_NS, 'line') || spacing.getAttribute(`${prefix}:line`) || '240', 10)
  if ((lineRule === 'auto' || !lineRule) && (!isNaN(line) && line > 276)) {
    spacing.setAttributeNS(W_NS, `${prefix}:line`, '252')
    spacing.setAttributeNS(W_NS, `${prefix}:lineRule`, 'auto')
  }
}

/**
 * Strips trailing soft breaks (<w:br/>) at the end of a paragraph that otherwise cause
 * LibreOffice to leave the last non-empty line left-aligned instead of flowing cleanly.
 */
function stripTrailingSoftBreaks(pNode) {
  const runs = Array.from(pNode.getElementsByTagNameNS(W_NS, 'r'))
  for (let i = runs.length - 1; i >= 0; i--) {
    const r = runs[i]
    const children = Array.from(r.childNodes).filter((n) => n.nodeType === 1 && n.localName !== 'rPr')
    for (let j = children.length - 1; j >= 0; j--) {
      const ch = children[j]
      if (ch.localName === 'br') {
        const type = ch.getAttributeNS(W_NS, 'type') || ch.getAttribute('w:type')
        if (!type || type === 'textWrapping') {
          r.removeChild(ch)
          continue
        }
      }
      if (ch.localName === 't' && !(ch.textContent || '').trim()) continue
      return
    }
  }
}

/**
 * Normalizes typography across imported manuscript body nodes:
 * - Inner topic headings -> 11pt (sz="22"), left-justified, no auto-hyphenation
 * - Body prose paragraphs (outside table cells / figures / display math) -> 10pt (sz="20"), justified ("both")
 * - Compact vertical spacing to eliminate large blank gaps across pages
 */
function normalizeImportedBodyTypography(doc, importedNodes) {
  if (!Array.isArray(importedNodes) || importedNodes.length === 0) return

  const paragraphs = []
  for (const node of importedNodes) {
    if (node.nodeType !== 1) continue
    if (node.localName === 'p' && node.namespaceURI === W_NS) {
      paragraphs.push(node)
    } else if (typeof node.getElementsByTagNameNS === 'function') {
      const nested = node.getElementsByTagNameNS(W_NS, 'p')
      for (let i = 0; i < nested.length; i++) {
        paragraphs.push(nested[i])
      }
    }
  }

  for (const p of paragraphs) {
    if (isInsideTextBox(p)) continue
    const inTableCell = isInsideTableCell(p)
    const isDiagramAnchor = !inTableCell && isDiagramAnchorParagraph(p)
    const isHeading = !inTableCell && !isDiagramAnchor && isHeadingParagraph(p)
    const targetHalfPoints = isHeading ? 22 : 20 // 11pt for headings, 10pt for body

    if (isDiagramAnchor) {
      setParagraphSpacing(doc, p, { before: 0, after: 0, line: 240, lineRule: 'auto' })
      continue
    }

    if (isHeading) {
      setParagraphJustification(doc, p, 'left')
      setParagraphSuppressAutoHyphens(doc, p)
      normalizeImportedParagraphSpacing(doc, p, true)
    } else if (!inTableCell) {
      normalizeImportedParagraphSpacing(doc, p, false)
      const keepExistingCenterRight =
        (isCaptionParagraph(p) || hasVisualFigure(p) || isDisplayMathOnlyParagraph(p)) &&
        (() => {
          const jc = p.getElementsByTagNameNS(W_NS, 'jc')[0]
          const val = jc ? (jc.getAttributeNS(W_NS, 'val') || jc.getAttribute(`${jc.prefix || 'w'}:val`)) : ''
          return val === 'center' || val === 'right'
        })()

      if (!keepExistingCenterRight && !hasVisualFigure(p) && !isDisplayMathOnlyParagraph(p)) {
        stripTrailingSoftBreaks(p)
        setParagraphJustification(doc, p, 'both')
      }
    }

    setParagraphFontSize(doc, p, targetHalfPoints)
    const runs = p.getElementsByTagNameNS(W_NS, 'r')
    for (let i = 0; i < runs.length; i++) {
      if (isInsideMathNode(runs[i])) continue
      setRunFontSize(doc, runs[i], targetHalfPoints)
    }
  }
}

/**
 * Updates the Normal style default font size in styles.xml to the target half-points.
 */
function updateNormalStyleFontSize(stylesXmlStr, halfPoints = 20) {
  if (!stylesXmlStr) return stylesXmlStr
  return stylesXmlStr.replace(
    /(<w:style\b[^>]*\bw:styleId="Normal"[^>]*>[\s\S]*?)(<\/w:style>)/i,
    (match, bodyPart, closingTag) => {
      let updated = bodyPart
        .replace(/<w:sz\b[^>]*\/?>/gi, `<w:sz w:val="${halfPoints}"/>`)
        .replace(/<w:szCs\b[^>]*\/?>/gi, `<w:szCs w:val="${halfPoints}"/>`)
      if (!/<w:sz\b/i.test(updated) && /<w:rPr\b/i.test(updated)) {
        updated = updated.replace(/<\/w:rPr>/i, `<w:sz w:val="${halfPoints}"/><w:szCs w:val="${halfPoints}"/></w:rPr>`)
      }
      return `${updated}${closingTag}`
    }
  )
}

function hasVisualFigure(node) {
  if (!node) return false
  return (
    node.getElementsByTagNameNS(W_NS, 'drawing').length > 0 ||
    node.getElementsByTagNameNS(W_NS, 'pict').length > 0 ||
    node.getElementsByTagNameNS(WP_NS, 'anchor').length > 0
  )
}

function isCaptionParagraph(pNode) {
  if (!pNode) return false
  const pStyle = pNode.getElementsByTagNameNS(W_NS, 'pStyle')[0]
  const styleVal = pStyle
    ? (pStyle.getAttributeNS(W_NS, 'val') || pStyle.getAttribute(`${pStyle.prefix || 'w'}:val`) || pStyle.getAttribute('val') || '')
    : ''
  if (/caption/i.test(styleVal)) return true
  const text = (pNode.textContent || '').trim()
  return /^(?:Fig(?:ure)?\.?|Table|Algorithm)\s+\d+[:.\s-]/i.test(text)
}

function createContinuousSectionBreakParagraph(doc, templateSectPr, colsNum) {
  const prefix = doc.documentElement?.prefix || 'w'
  const p = doc.createElementNS(W_NS, `${prefix}:p`)
  const pPr = doc.createElementNS(W_NS, `${prefix}:pPr`)
  const spacing = doc.createElementNS(W_NS, `${prefix}:spacing`)
  spacing.setAttributeNS(W_NS, `${prefix}:before`, '0')
  spacing.setAttributeNS(W_NS, `${prefix}:after`, '0')
  spacing.setAttributeNS(W_NS, `${prefix}:line`, '20')
  spacing.setAttributeNS(W_NS, `${prefix}:lineRule`, 'exact')
  pPr.appendChild(spacing)

  const sp = templateSectPr.cloneNode(true)
  const spPrefix = sp.prefix || prefix
  let typeEl = sp.getElementsByTagNameNS(W_NS, 'type')[0]
  if (!typeEl) {
    typeEl = doc.createElementNS(W_NS, `${spPrefix}:type`)
    sp.insertBefore(typeEl, sp.firstChild)
  }
  typeEl.setAttributeNS(W_NS, `${spPrefix}:val`, 'continuous')

  let colsEl = sp.getElementsByTagNameNS(W_NS, 'cols')[0]
  if (!colsEl) {
    colsEl = doc.createElementNS(W_NS, `${spPrefix}:cols`)
    sp.appendChild(colsEl)
  }
  colsEl.setAttributeNS(W_NS, `${spPrefix}:num`, String(colsNum))
  if (colsNum > 1) {
    colsEl.setAttributeNS(W_NS, `${spPrefix}:space`, '360')
  }
  while (colsEl.firstChild) colsEl.removeChild(colsEl.firstChild)

  pPr.appendChild(sp)

  const rPr = doc.createElementNS(W_NS, `${prefix}:rPr`)
  const sz = doc.createElementNS(W_NS, `${prefix}:sz`)
  sz.setAttributeNS(W_NS, `${prefix}:val`, '2')
  rPr.appendChild(sz)
  pPr.appendChild(rPr)

  p.appendChild(pPr)
  return p
}

function scaleAnchorClusterUniformly(doc, clusterParas, shiftX, scale, stepEmu) {
  // 1. Apply uniform X/Y offset & extent scaling across all anchors in the cluster
  const meta = []
  for (let k = 0; k < clusterParas.length; k++) {
    const p = clusterParas[k]
    const anchors = Array.from(p.getElementsByTagNameNS(WP_NS, 'anchor'))
    for (const anchor of anchors) {
      const posH = anchor.getElementsByTagNameNS(WP_NS, 'positionH')[0]
      let x0 = 0
      if (posH) {
        posH.setAttribute('relativeFrom', 'column')
        const offH = posH.getElementsByTagNameNS(WP_NS, 'posOffset')[0]
        if (offH) {
          const val = parseInt(offH.textContent || '0', 10)
          x0 = Math.round((val + shiftX) * scale)
          if (shiftX > 0 || scale < 0.999) offH.textContent = String(x0)
        }
      }
      const posV = anchor.getElementsByTagNameNS(WP_NS, 'positionV')[0]
      let offVVal = 0
      if (posV) {
        const offV = posV.getElementsByTagNameNS(WP_NS, 'posOffset')[0]
        if (offV) {
          const val = parseInt(offV.textContent || '0', 10)
          offVVal = Math.round(val * scale)
          if (scale < 0.999) offV.textContent = String(offVVal)
        }
      }
      const extent = anchor.getElementsByTagNameNS(WP_NS, 'extent')[0]
      let cx = 0
      let cy = 0
      if (extent) {
        const origCx = parseInt(extent.getAttribute('cx') || '0', 10)
        const origCy = parseInt(extent.getAttribute('cy') || '0', 10)
        cx = Math.round(origCx * scale)
        cy = Math.round(origCy * scale)
        if (scale < 0.999) {
          extent.setAttribute('cx', String(cx))
          extent.setAttribute('cy', String(cy))
          for (const innerExt of Array.from(anchor.getElementsByTagNameNS(A_NS, 'ext'))) {
            if (innerExt.getAttribute('cx') === String(origCx) && innerExt.getAttribute('cy') === String(origCy)) {
              innerExt.setAttribute('cx', String(cx))
              innerExt.setAttribute('cy', String(cy))
            }
          }
        }
      }

      // Scale and compact diagram textbox labels so wider EB Garamond metrics never clip inside AutoShapes
      const textScale = Math.min(scale, 0.75)
      for (const rPr of Array.from(anchor.getElementsByTagNameNS(A_NS, 'rPr'))) {
        const sz = parseInt(rPr.getAttribute('sz') || '0', 10)
        if (sz > 0) rPr.setAttribute('sz', String(Math.max(600, Math.round(sz * textScale))))
      }
      for (const wRun of Array.from(anchor.getElementsByTagNameNS(W_NS, 'r'))) {
        const rPr = wRun.getElementsByTagNameNS(W_NS, 'rPr')[0]
        const szEl = rPr?.getElementsByTagNameNS(W_NS, 'sz')[0]
        const curSz = parseInt(szEl?.getAttributeNS(W_NS, 'val') || szEl?.getAttribute('w:val') || '0', 10)
        const scaledSz = Math.max(12, Math.floor((curSz > 0 ? curSz : 20) * textScale))
        setRunFontSize(doc, wRun, scaledSz)
      }
      for (const txbxP of Array.from(anchor.getElementsByTagNameNS(W_NS, 'p'))) {
        setParagraphSpacing(doc, txbxP, { before: 0, after: 0, line: 210, lineRule: 'auto' })
      }

      const y0 = k * stepEmu + offVVal
      const runNode = anchor.parentNode?.parentNode?.parentNode?.localName === 'r'
        ? anchor.parentNode.parentNode.parentNode
        : anchor.parentNode?.parentNode?.localName === 'r'
          ? anchor.parentNode.parentNode
          : null
      meta.push({ p, anchor, runNode, x0, y0, x1: x0 + cx, y1: y0 + cy, area: cx * cy, rh: parseInt(anchor.getAttribute('relativeHeight') || '0', 10) })
    }
  }

  // 2. Ensure enclosing container boxes sit behind child shapes (behindDoc="1" + painted first per paragraph)
  for (const m of meta) {
    if (m.area <= 0) continue
    let enclosed = 0
    for (const other of meta) {
      if (other === m || other.area >= m.area) continue
      const cxMid = (other.x0 + other.x1) / 2
      const cyMid = (other.y0 + other.y1) / 2
      if (cxMid >= m.x0 && cxMid <= m.x1 && cyMid >= m.y0 && cyMid <= m.y1) {
        enclosed++
      }
    }
    if (enclosed >= 2) {
      m.anchor.setAttribute('behindDoc', '1')
      m.isContainer = true
    }
  }

  for (const p of clusterParas) {
    const pMeta = meta.filter((m) => m.p === p && m.runNode && m.runNode.parentNode === p)
    if (pMeta.length <= 1) continue
    pMeta.sort((a, b) => {
      if (Boolean(a.isContainer) !== Boolean(b.isContainer)) return a.isContainer ? -1 : 1
      return a.rh - b.rh
    })
    for (const m of pMeta) {
      p.appendChild(m.runNode)
    }
  }
}

/**
 * Normalizes multi-shape floating Word diagram clusters:
 * - Spans diagrams wider than 1 column across a continuous 1-column full-width section
 * - Uniformly scales cluster coordinates & boxes if wider than printable page width
 * - Keeps all cluster paragraphs attached without page splits and adds vertical clearance before the caption
 */
function normalizeDiagramClusters(doc, body) {
  if (!doc || !body) return
  const sectPrNodes = body.getElementsByTagNameNS(W_NS, 'sectPr')
  const finalSectPr = sectPrNodes[sectPrNodes.length - 1]
  if (!finalSectPr) return

  const children = Array.from(body.childNodes).filter((n) => n.nodeType === 1)
  // Find body start after the Section 2 -> Section 3 transition
  let bodyStartIdx = 0
  for (let i = 0; i < children.length; i++) {
    if (children[i].localName === 'p' && children[i].getElementsByTagNameNS(W_NS, 'sectPr').length > 0) {
      bodyStartIdx = i + 1
    }
  }

  const MAX_COL_WIDTH_EMU = 2850000 // ~224pt single-column fitted width
  const WIDE_DIAGRAM_THRESHOLD_EMU = 3450000 // ~271pt threshold before breaking out to full 1-column section
  const MAX_FULL_WIDTH_EMU = 6100000 // ~480pt full two-column printable width

  const wrapNodesInOneColumnSection = (firstNode, endBlockNode) => {
    const openBreak = createContinuousSectionBreakParagraph(doc, finalSectPr, 2)
    const closeBreak = createContinuousSectionBreakParagraph(doc, finalSectPr, 1)
    body.insertBefore(openBreak, firstNode)
    if (endBlockNode.nextSibling) {
      body.insertBefore(closeBreak, endBlockNode.nextSibling)
    } else {
      body.appendChild(closeBreak)
    }
  }

  let i = bodyStartIdx
  while (i < children.length) {
    // Also lift wide full-width inline drawings (> 3,450,000 EMU, e.g. un-squished wide screenshots) into 1-col band
    const el = children[i]
    if (!isDiagramAnchorParagraph(el)) {
      if (el.localName === 'p') {
        const inlineBox = el.getElementsByTagNameNS(WP_NS, 'inline')[0]
        const inlineExt = inlineBox?.getElementsByTagNameNS(WP_NS, 'extent')[0]
        const inlineCx = parseInt(inlineExt?.getAttribute('cx') || '0', 10)
        if (inlineCx > WIDE_DIAGRAM_THRESHOLD_EMU) {
          setParagraphJustification(doc, el, 'center')
          const nextAfter = children[i + 1]
          const hasCap = nextAfter && nextAfter.localName === 'p' && isCaptionParagraph(nextAfter)
          if (hasCap) {
            ensureParagraphKeep(doc, el, { keepNext: true, keepLines: true })
            setParagraphJustification(doc, nextAfter, 'center')
          }
          wrapNodesInOneColumnSection(el, hasCap ? nextAfter : el)
          i = (hasCap ? i + 1 : i) + 1
          continue
        }
      }
      i++
      continue
    }

    let endIdx = i
    let j = i + 1
    while (j < children.length) {
      if (isDiagramAnchorParagraph(children[j])) {
        endIdx = j
        j++
        continue
      }
      const isBlankSpacer =
        children[j].localName === 'p' &&
        isElementEmpty(children[j]) &&
        children[j].getElementsByTagNameNS(W_NS, 'sectPr').length === 0
      if (isBlankSpacer) {
        let look = j + 1
        while (look < children.length && children[look].localName === 'p' && isElementEmpty(children[look])) {
          look++
        }
        if (look < children.length && isDiagramAnchorParagraph(children[look])) {
          endIdx = look
          j = look + 1
          continue
        }
      }
      break
    }

    const clusterParas = children.slice(i, endIdx + 1)
    let minX = Infinity
    let maxX = -Infinity
    let anchorCount = 0

    for (const p of clusterParas) {
      for (const anchor of Array.from(p.getElementsByTagNameNS(WP_NS, 'anchor'))) {
        anchorCount++
        const ext = anchor.getElementsByTagNameNS(WP_NS, 'extent')[0]
        const cx = parseInt(ext?.getAttribute('cx') || '0', 10)
        const posH = anchor.getElementsByTagNameNS(WP_NS, 'positionH')[0]
        const relH = posH?.getAttribute('relativeFrom') || 'column'
        const offHEl = posH?.getElementsByTagNameNS(WP_NS, 'posOffset')[0]
        let offH = parseInt(offHEl?.textContent || '0', 10)
        if (relH === 'page' && offH > 594360 && offHEl) {
          offH -= 594360
          offHEl.textContent = String(offH)
          posH.setAttribute('relativeFrom', 'column')
        }
        if (offH < minX) minX = offH
        if (offH + cx > maxX) maxX = offH + cx
      }
    }

    if (anchorCount === 0) {
      i = endIdx + 1
      continue
    }

    const effectiveMinX = isFinite(minX) ? Math.min(minX, 0) : 0
    const spanWidth = Math.max(0, maxX - effectiveMinX)
    const isWide = spanWidth > WIDE_DIAGRAM_THRESHOLD_EMU
    const targetWidth = isWide ? MAX_FULL_WIDTH_EMU : MAX_COL_WIDTH_EMU
    const shiftX = effectiveMinX < 0 ? -effectiveMinX : 0
    const scale = spanWidth > targetWidth ? targetWidth / spanWidth : 1

    // Scale vertical step per anchor paragraph in lockstep with shape scale so multi-paragraph diagrams keep alignment
    const stepTwips = Math.max(20, Math.round(276 * scale))
    const LINE_HEIGHT_EMU = stepTwips * 635
    scaleAnchorClusterUniformly(doc, clusterParas, shiftX, scale, LINE_HEIGHT_EMU)
    let maxBottomFromStart = 0
    for (let k = 0; k < clusterParas.length; k++) {
      const pTopApprox = k * LINE_HEIGHT_EMU
      for (const anchor of Array.from(clusterParas[k].getElementsByTagNameNS(WP_NS, 'anchor'))) {
        const ext = anchor.getElementsByTagNameNS(WP_NS, 'extent')[0]
        const cy = parseInt(ext?.getAttribute('cy') || '0', 10)
        const posV = anchor.getElementsByTagNameNS(WP_NS, 'positionV')[0]
        const offV = parseInt(posV?.getElementsByTagNameNS(WP_NS, 'posOffset')[0]?.textContent || '0', 10)
        const bottom = pTopApprox + offV + cy
        if (bottom > maxBottomFromStart) maxBottomFromStart = bottom
      }
    }

    const naturalEndBottom = clusterParas.length * LINE_HEIGHT_EMU
    const extraHeightEmu = Math.max(0, maxBottomFromStart - naturalEndBottom)
    const afterTwips = Math.ceil(extraHeightEmu / 635) + 140

    for (let k = 0; k < clusterParas.length; k++) {
      const p = clusterParas[k]
      setParagraphSpacing(doc, p, {
        before: 0,
        after: k === clusterParas.length - 1 ? afterTwips : 0,
        line: stepTwips,
        lineRule: 'exact',
      })
      ensureParagraphKeep(doc, p, { keepNext: k < clusterParas.length - 1, keepLines: true })
    }

    const nextAfterCluster = children[endIdx + 1]
    const hasCaption = nextAfterCluster && nextAfterCluster.localName === 'p' && isCaptionParagraph(nextAfterCluster)
    if (hasCaption) {
      ensureParagraphKeep(doc, clusterParas[clusterParas.length - 1], { keepNext: true, keepLines: true })
      setParagraphJustification(doc, nextAfterCluster, isWide ? 'center' : 'left')
    }

    if (isWide) {
      wrapNodesInOneColumnSection(clusterParas[0], hasCaption ? nextAfterCluster : clusterParas[clusterParas.length - 1])
    }

    i = (hasCaption ? endIdx + 1 : endIdx) + 1
  }
}

/**
 * Splits combined multi-table captions (e.g. side-by-side "Table 3 ...   Table 4 ...")
 * into separate caption paragraphs, pairs stacked captions directly above their matching
 * tables, and guarantees an intervening paragraph between adjacent tables so LibreOffice
 * never merges consecutive tables or leaks header rows across tables.
 */
function normalizePairedTablesAndCaptions(doc, body) {
  if (!doc || !body) return

  const isTableCaptionText = (txt) => /^Table\s+\d+\b/i.test((txt || '').trim())
  const extractTableNum = (txt) => {
    const m = (txt || '').trim().match(/^Table\s+(\d+)\b/i)
    return m ? parseInt(m[1], 10) : Number.MAX_SAFE_INTEGER
  }
  const tokenizeForTableMatch = (txt) =>
    new Set(
      (txt || '')
        .toLowerCase()
        .replace(/^table\s+\d+[:.\s-]*/i, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim()
        .split(/\s+/)
        .filter((w) => w.length >= 2)
    )
  const getTableHeaderText = (tbl) => {
    const trs = Array.from(tbl.getElementsByTagNameNS(W_NS, 'tr')).slice(0, 2)
    return trs
      .map((tr) =>
        Array.from(tr.getElementsByTagNameNS(W_NS, 'tc'))
          .map((tc) => (tc.textContent || '').replace(/\s+/g, ' ').trim())
          .join(' ')
      )
      .join(' ')
  }

  // Helper to serialize paragraph text while mapping <w:tab/> elements explicitly
  const readParagraphTextWithTabs = (p) => {
    const parts = []
    const walk = (node) => {
      for (const ch of Array.from(node.childNodes || [])) {
        if (ch.nodeType !== 1) continue
        if (ch.namespaceURI === W_NS && ch.localName === 'tab') {
          parts.push('\t')
        } else if (ch.namespaceURI === W_NS && ch.localName === 't') {
          parts.push(ch.textContent || '')
        } else {
          walk(ch)
        }
      }
    }
    walk(p)
    return parts.join('')
  }
  const stripTabsFromCaption = (p) => {
    for (const tabEl of Array.from(p.getElementsByTagNameNS(W_NS, 'tab'))) {
      if (tabEl.parentNode) tabEl.parentNode.removeChild(tabEl)
    }
    const pPr = p.getElementsByTagNameNS(W_NS, 'pPr')[0]
    if (pPr) {
      for (const tabsEl of Array.from(pPr.getElementsByTagNameNS(W_NS, 'tabs'))) {
        pPr.removeChild(tabsEl)
      }
      for (const indEl of Array.from(pPr.getElementsByTagNameNS(W_NS, 'ind'))) {
        pPr.removeChild(indEl)
      }
    }
  }

  // Pass 1: Split single paragraphs holding multiple whitespace/tab-separated "Table N ..." captions
  const initialParas = Array.from(body.childNodes).filter((n) => n.nodeType === 1 && n.localName === 'p')
  for (const p of initialParas) {
    if (hasVisualFigure(p) || p.getElementsByTagNameNS(W_NS, 'sectPr').length > 0) continue
    const rawText = readParagraphTextWithTabs(p)
    const trimmed = rawText.replace(/\s+/g, ' ').trim()
    if (!isTableCaptionText(trimmed)) continue

    const segments = rawText
      .trim()
      .split(/(?:\s{2,}|\t)+(?=Table\s+\d+\b)/i)
      .map((s) => s.replace(/\s+/g, ' ').trim())
      .filter((s) => isTableCaptionText(s))

    const runs = Array.from(p.getElementsByTagNameNS(W_NS, 'r'))
    if (segments.length <= 1) {
      // Strip wide left padding spaces/tabs used for side-by-side table alignment
      if ((/^[\s\t]+Table\s+\d+/i.test(rawText) || p.getElementsByTagNameNS(W_NS, 'tab').length > 0) && runs.length > 0) {
        stripTabsFromCaption(p)
        setParagraphJustification(doc, p, 'left')
        setParagraphSuppressAutoHyphens(doc, p)
        setText(doc, runs[0], trimmed)
        for (let r = 1; r < runs.length; r++) setText(doc, runs[r], '')
      }
      continue
    }

    stripTabsFromCaption(p)
    for (let sIdx = 0; sIdx < segments.length; sIdx++) {
      const targetP = sIdx === segments.length - 1 ? p : p.cloneNode(true)
      stripTabsFromCaption(targetP)
      setParagraphJustification(doc, targetP, 'left')
      setParagraphSuppressAutoHyphens(doc, targetP)
      const tRuns = Array.from(targetP.getElementsByTagNameNS(W_NS, 'r'))
      if (tRuns.length > 0) {
        setText(doc, tRuns[0], segments[sIdx])
        for (let r = 1; r < tRuns.length; r++) setText(doc, tRuns[r], '')
      }
      if (targetP !== p) {
        body.insertBefore(targetP, p)
      }
    }
  }

  // Pass 2: Reorder stacked caption batches [cap1, cap2, ...] + [tbl1, tbl2, ...] into [cap(i), tbl(i), ...]
  const children = Array.from(body.childNodes).filter((n) => n.nodeType === 1)
  let i = 0
  while (i < children.length) {
    const el = children[i]
    if (el.localName !== 'p' || !isTableCaptionText(el.textContent)) {
      i++
      continue
    }

    const captions = []
    const spacers = []
    let k = i
    while (k < children.length) {
      const cur = children[k]
      if (cur.localName === 'p' && isTableCaptionText(cur.textContent)) {
        captions.push(cur)
        k++
      } else if (cur.localName === 'p' && isElementEmpty(cur) && cur.getElementsByTagNameNS(W_NS, 'sectPr').length === 0) {
        spacers.push(cur)
        k++
      } else {
        break
      }
    }

    const tables = []
    while (k < children.length) {
      const cur = children[k]
      if (cur.localName === 'tbl') {
        tables.push(cur)
        k++
      } else if (cur.localName === 'p' && isElementEmpty(cur) && cur.getElementsByTagNameNS(W_NS, 'sectPr').length === 0) {
        spacers.push(cur)
        k++
      } else {
        break
      }
    }

    if (captions.length >= 2 && tables.length >= 2) {
      const sortedCaptions = [...captions].sort((a, b) => extractTableNum(a.textContent) - extractTableNum(b.textContent))
      const availableTables = [...tables]
      const anchorNext = k < children.length ? children[k] : null

      for (const sp of spacers) {
        if (sp.parentNode === body) body.removeChild(sp)
      }
      for (const cap of sortedCaptions) {
        if (cap.parentNode === body) body.removeChild(cap)
      }
      for (const tbl of availableTables) {
        if (tbl.parentNode === body) body.removeChild(tbl)
      }

      const pairs = []
      const remaining = [...availableTables]
      for (const cap of sortedCaptions) {
        const capTokens = tokenizeForTableMatch(cap.textContent)
        let bestIdx = 0
        let bestScore = -1
        for (let tIdx = 0; tIdx < remaining.length; tIdx++) {
          const tblTokens = tokenizeForTableMatch(getTableHeaderText(remaining[tIdx]))
          let overlap = 0
          for (const tok of capTokens) {
            if (tblTokens.has(tok)) overlap++
          }
          if (overlap > bestScore) {
            bestScore = overlap
            bestIdx = tIdx
          }
        }
        const matchedTbl = remaining.length > 0 ? remaining.splice(bestIdx, 1)[0] : null
        pairs.push({ cap, tbl: matchedTbl })
      }
      for (const leftoverTbl of remaining) {
        pairs.push({ cap: null, tbl: leftoverTbl })
      }

      const insertNode = (node) => {
        if (!node) return
        if (anchorNext && anchorNext.parentNode === body) {
          body.insertBefore(node, anchorNext)
        } else {
          body.appendChild(node)
        }
      }
      for (const { cap, tbl } of pairs) {
        insertNode(cap)
        insertNode(tbl)
      }
      i = k
      continue
    }

    i++
  }

  // Pass 3: Never leave two <w:tbl> siblings back-to-back without an intervening <w:p>
  const afterPairChildren = Array.from(body.childNodes).filter((n) => n.nodeType === 1)
  const prefix = doc.documentElement?.prefix || 'w'
  for (let idx = 1; idx < afterPairChildren.length; idx++) {
    if (afterPairChildren[idx].localName === 'tbl' && afterPairChildren[idx - 1].localName === 'tbl') {
      const sepP = doc.createElementNS(W_NS, `${prefix}:p`)
      setParagraphSpacing(doc, sepP, { before: 40, after: 40, line: 20, lineRule: 'exact' })
      setParagraphFontSize(doc, sepP, 2)
      body.insertBefore(sepP, afterPairChildren[idx])
    }
  }
}

/**
 * Prevents orphaned headings and split figure/table caption blocks across pages or columns.
 */
export function applyKeepRulesToBody(doc, body) {
  if (!doc || !body) return
  const children = Array.from(body.childNodes).filter((n) => n.nodeType === 1)
  for (let i = 0; i < children.length; i++) {
    const el = children[i]
    const tag = (el.localName || '').toLowerCase()
    if (tag !== 'p') continue

    const nextEl = children[i + 1]
    const nextTag = nextEl ? (nextEl.localName || '').toLowerCase() : ''

    if (isHeadingParagraph(el)) {
      ensureParagraphKeep(doc, el, { keepNext: true, keepLines: true })
    }

    if (hasVisualFigure(el)) {
      const nextIsCaption = nextTag === 'p' && isCaptionParagraph(nextEl)
      ensureParagraphKeep(doc, el, { keepNext: nextIsCaption, keepLines: true })
    }

    if (isCaptionParagraph(el)) {
      const text = (el.textContent || '').trim()
      const isTableOrAlgCaption = /^(?:Table|Algorithm)\s+\d+/i.test(text)
      ensureParagraphKeep(doc, el, {
        keepNext: isTableOrAlgCaption && Boolean(nextEl),
        keepLines: true,
      })
    }
  }
}

/**
 * Enables automatic word hyphenation in word/settings.xml to prevent wide
 * spacing rivers in narrow two-column justified text.
 */
export function enableAutoHyphenation(settingsXmlStr, parser, serializer) {
  if (!settingsXmlStr) return settingsXmlStr
  const settingsDoc = parser.parseFromString(settingsXmlStr, 'text/xml')
  const root = settingsDoc.documentElement
  if (!root) return settingsXmlStr
  const prefix = root.prefix || 'w'

  let autoHyphen = settingsDoc.getElementsByTagNameNS(W_NS, 'autoHyphenation')[0]
  if (!autoHyphen) {
    autoHyphen = settingsDoc.createElementNS(W_NS, `${prefix}:autoHyphenation`)
    root.appendChild(autoHyphen)
  }
  autoHyphen.setAttributeNS(W_NS, `${prefix}:val`, '1')

  let hyphenZone = settingsDoc.getElementsByTagNameNS(W_NS, 'hyphenationZone')[0]
  if (!hyphenZone) {
    hyphenZone = settingsDoc.createElementNS(W_NS, `${prefix}:hyphenationZone`)
    root.appendChild(hyphenZone)
  }
  hyphenZone.setAttributeNS(W_NS, `${prefix}:val`, '360')

  let consecLimit = settingsDoc.getElementsByTagNameNS(W_NS, 'consecutiveHyphenLimit')[0]
  if (!consecLimit) {
    consecLimit = settingsDoc.createElementNS(W_NS, `${prefix}:consecutiveHyphenLimit`)
    root.appendChild(consecLimit)
  }
  consecLimit.setAttributeNS(W_NS, `${prefix}:val`, '2')

  return serializer.serializeToString(settingsDoc)
}

function toNonBreakingAuthorName(entry) {
  if (!entry || typeof entry !== 'string') return entry
  return entry
    .replace(/(\b[A-Za-z]{1,3}\.)\s+/g, '$1\u00A0')
    .replace(/\s+([A-Za-z]\.?)(?=[⁰¹²³⁴⁵⁶⁷⁸⁹*,]|$)/g, '\u00A0$1')
}

function ensureSectionFooterReferences(doc) {
  const sectPrs = Array.from(doc.getElementsByTagNameNS(W_NS, 'sectPr'))
  if (sectPrs.length === 0) return

  let defaultFooterRelId = null
  for (const sp of sectPrs) {
    const refs = Array.from(sp.getElementsByTagNameNS(W_NS, 'footerReference'))
    for (const ref of refs) {
      const fType = ref.getAttributeNS(W_NS, 'type') || ref.getAttribute('w:type') || 'default'
      if (fType === 'default') {
        defaultFooterRelId = ref.getAttributeNS(R_NS, 'id') || ref.getAttribute('r:id') || null
        break
      }
    }
    if (defaultFooterRelId) break
  }
  if (!defaultFooterRelId) return

  for (const sp of sectPrs) {
    const prefix = sp.prefix || 'w'
    const refs = Array.from(sp.getElementsByTagNameNS(W_NS, 'footerReference'))
    const hasDefault = refs.some((ref) => (ref.getAttributeNS(W_NS, 'type') || ref.getAttribute('w:type') || 'default') === 'default')
    if (!hasDefault) {
      const footerRef = doc.createElementNS(W_NS, `${prefix}:footerReference`)
      footerRef.setAttributeNS(W_NS, `${prefix}:type`, 'default')
      footerRef.setAttributeNS(R_NS, 'r:id', defaultFooterRelId)
      sp.insertBefore(footerRef, sp.firstChild)
    }
  }
}

/**
 * Generates the journal-formatted DOCX buffer using the IJIDCR Master Template.
 *
 * @param {Object} params
 * @param {Buffer} [params.templateBuffer] - Optional custom template buffer
 * @param {Buffer} params.sourceDocxBuffer - Author submitted manuscript DOCX buffer
 * @param {Object} params.context - Publication metadata context
 * @returns {Promise<Buffer>} Formatted DOCX buffer
 */
export async function renderPublicationDocx({ templateBuffer = null, sourceDocxBuffer, context = {} }) {
  if (!Buffer.isBuffer(sourceDocxBuffer) || sourceDocxBuffer.length === 0) {
    throw new AppError('Author source manuscript DOCX buffer is required.', 400)
  }

  const tmplBuf = templateBuffer || (await fs.readFile(TEMPLATE_PATH))
  const targetZip = await JSZip.loadAsync(tmplBuf)
  const authorZip = await JSZip.loadAsync(sourceDocxBuffer)

  const parser = new DOMParser()
  const serializer = new XMLSerializer()

  // Inspect author front-matter as fallback for abstract/keywords if DB fields are empty
  const authorDocXmlForMeta = await authorZip.file('word/document.xml')?.async('string')
  const authorDocForMeta = authorDocXmlForMeta ? parser.parseFromString(authorDocXmlForMeta, 'text/xml') : null
  const authorFrontMatter = extractAuthorFrontMatter(authorDocForMeta)

  // 1. Load template XML parts
  const docXmlStr = await targetZip.file('word/document.xml').async('string')
  const relsXmlStr = await targetZip.file('word/_rels/document.xml.rels').async('string')
  const typesXmlStr = await targetZip.file('[Content_Types].xml').async('string')
  const footer1XmlStr = await targetZip.file('word/footer1.xml')?.async('string')
  let fontTableXmlStr = await targetZip.file('word/fontTable.xml')?.async('string')

  const doc = parser.parseFromString(docXmlStr, 'text/xml')
  const docRoot = doc.documentElement
  if (docRoot) {
    const XMLNS_URI = 'http://www.w3.org/2000/xmlns/'
    const requiredNamespaces = {
      wpc: 'http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas',
      wpg: 'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup',
      wps: 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape',
      wp14: 'http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing',
      wp: WP_NS,
      a: A_NS,
      mc: 'http://schemas.openxmlformats.org/markup-compatibility/2006',
    }
    for (const [prefix, uri] of Object.entries(requiredNamespaces)) {
      if (!docRoot.hasAttribute(`xmlns:${prefix}`)) {
        docRoot.setAttributeNS(XMLNS_URI, `xmlns:${prefix}`, uri)
      }
    }
  }
  const relsDoc = parser.parseFromString(relsXmlStr, 'text/xml')
  const typesDoc = parser.parseFromString(typesXmlStr, 'text/xml')

  // 2. Copy author images & relationships
  const relIdMap = await copyAuthorMedia(authorZip, targetZip, relsDoc, typesDoc)

  // 4. Map publication metadata
  const {
    manuscript = {},
    publication = {},
    authors = [],
    dates = {},
  } = context

  const effectiveAbstract = (manuscript.abstract || '').trim() || authorFrontMatter.abstract || ''

  // 3. Extract author body elements (pass resolved abstract so it is never duplicated into article body)
  const extractedElements = await extractAuthorBodyElements(authorZip, relIdMap, parser, {
    ...context,
    manuscript: { ...manuscript, abstract: effectiveAbstract },
  })

  // Map Subject/Category field (e.g. 'Original Research', 'Review Article', 'Case Study')
  // Priority: category_name / category / subject_category -> fallback to article_type -> 'RESEARCH ARTICLE'
  const subjectCategory = (
    manuscript.category_name ||
    manuscript.category ||
    manuscript.subject_category ||
    manuscript.article_type ||
    'RESEARCH ARTICLE'
  ).toUpperCase().trim()
  const rawFallbackId = String(manuscript.id || '2600001').replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toUpperCase()
  const cleanSubNum = manuscript.submission_number ? String(manuscript.submission_number).trim().replace(/-+$/, '') : ''
  const articleId = cleanSubNum || `IJIDCR-${rawFallbackId || '2600001'}`
  const volume = publication.volume || 1
  const issue = publication.issue || 1
  const year = publication.publication_year || (publication.published_at ? new Date(publication.published_at).getFullYear() : new Date().getFullYear())

  // DOI display rule: ensure canonical DOI URL and display text are always present
  const rawDoi = publication.doi || manuscript.doi || context.doi || ''
  const { doiUrl, doiText } = deriveCanonicalDoiUrl(rawDoi, manuscript.submission_number, manuscript.id)

  const datesLine = buildDatesLine(dates)
  const { authorsLine, authorEntries = [], authorItems = [], affiliationsLine, correspondingLine } = formatAuthorsAndAffiliations(authors)

  // Only reserve an icon gap for authors whose ORCID will actually be stamped.
  const orcidGap = (idx) => {
    const url = authorItems[idx]?.orcidUrl || ''
    return url.startsWith('https://orcid.org/') ? ORCID_ICON_SPACER : ''
  }

  const titleText = (manuscript.title || 'Untitled Manuscript').toUpperCase()
  const abstractText = effectiveAbstract
  const keywordsArray = Array.isArray(manuscript.keywords)
    ? manuscript.keywords
    : (manuscript.keywords ? String(manuscript.keywords).split(/[,;]/).map((k) => k.trim()) : [])
  const keywordsLine =
    keywordsArray.length > 0 ? `Keywords: ${keywordsArray.join('; ')}` : authorFrontMatter.keywordsLine || ''

  const copyrightText = `© The Author(s), ${year}. Published by ASGARD International Foundation for Research And Innovation. This article is distributed under the terms of the Creative Commons Attribution 4.0 International License (CC BY 4.0).`

  // 5. Update Template Document XML
  normalizeSectionMargins(doc)
  const body = doc.getElementsByTagNameNS(W_NS, 'body')[0]
  repositionCrossrefLogo(doc, body, relsDoc, doiUrl)
  updateDatesInDocument(doc, body, datesLine)
  const paragraphs = Array.from(body.getElementsByTagNameNS(W_NS, 'p'))

  for (const p of paragraphs) {
    if ((p.parentNode?.localName || '') === 'txbxContent') {
      continue
    }
    const text = (p.textContent || '').trim()

    // Replace Subject/Category and DOI on Line 1
    if (text.includes('RESEARCH ARTICLE') || text.includes('DOI:') || text.includes('10.68968')) {
      const pPr = ensureParagraphPr(doc, p)
      const pPrefix = pPr.prefix || p.prefix || 'w'
      // 1. Remove underline from paragraph properties (pPr) if present
      const uEls = Array.from(pPr.getElementsByTagNameNS(W_NS, 'u'))
      for (const u of uEls) {
        pPr.removeChild(u)
      }
      // Remove Header style inheritance so its built-in center/right tabs cannot hijack the DOI tab stop
      const pStyleEl = pPr.getElementsByTagNameNS(W_NS, 'pStyle')[0]
      if (pStyleEl) {
        pPr.removeChild(pStyleEl)
      }
      // Prevent hyphenation and right-align DOI cleanly at 425pt from left margin (~482.7pt, 22pt left of 505.3pt logo)
      setParagraphSuppressAutoHyphens(doc, p)
      let tabsEl = pPr.getElementsByTagNameNS(W_NS, 'tabs')[0]
      if (!tabsEl) {
        tabsEl = doc.createElementNS(W_NS, `${pPrefix}:tabs`)
        insertIntoParagraphPr(pPr, tabsEl)
      }
      while (tabsEl.firstChild) tabsEl.removeChild(tabsEl.firstChild)
      const tabDef = doc.createElementNS(W_NS, `${pPrefix}:tab`)
      tabDef.setAttributeNS(W_NS, `${pPrefix}:val`, 'right')
      tabDef.setAttributeNS(W_NS, `${pPrefix}:pos`, '8500')
      tabsEl.appendChild(tabDef)

      const runs = p.getElementsByTagNameNS(W_NS, 'r')
      let placedTab = false
      for (let i = 0; i < runs.length; i++) {
        const rText = getText(runs[i])
        const rPrefix = runs[i].prefix || 'w'
        if (rText.includes('RESEARCH ARTICLE')) {
          setText(doc, runs[i], subjectCategory)
          setRunFont(doc, runs[i], EB_GARAMOND)
          setRunColor(doc, runs[i], 'C4A24C') // rgb(196, 162, 76) - Subject/Category color
          let rPr = runs[i].getElementsByTagNameNS(W_NS, 'rPr')[0]
          if (!rPr) {
            rPr = doc.createElementNS(W_NS, `${rPrefix}:rPr`)
            runs[i].insertBefore(rPr, runs[i].firstChild)
          }
          let bEl = rPr.getElementsByTagNameNS(W_NS, 'b')[0]
          if (!bEl) {
            bEl = doc.createElementNS(W_NS, `${rPrefix}:b`)
            rPr.appendChild(bEl)
          }
          let uEl = rPr.getElementsByTagNameNS(W_NS, 'u')[0]
          if (!uEl) {
            uEl = doc.createElementNS(W_NS, `${rPrefix}:u`)
            rPr.appendChild(uEl)
          }
          uEl.setAttributeNS(W_NS, `${rPrefix}:val`, 'single')
        } else if (rText.includes('DOI:') || rText.includes('10.68968')) {
          setText(doc, runs[i], doiText)
          const rPr = runs[i].getElementsByTagNameNS(W_NS, 'rPr')[0]
          if (rPr) {
            const runUEls = Array.from(rPr.getElementsByTagNameNS(W_NS, 'u'))
            for (const u of runUEls) rPr.removeChild(u)
          }
        } else {
          // Spacer runs between Category and DOI: clear underline/spaces and insert one pure tab run
          const rPr = runs[i].getElementsByTagNameNS(W_NS, 'rPr')[0]
          if (rPr) {
            const runUEls = Array.from(rPr.getElementsByTagNameNS(W_NS, 'u'))
            for (const u of runUEls) rPr.removeChild(u)
          }
          for (const tEl of Array.from(runs[i].getElementsByTagNameNS(W_NS, 't'))) {
            runs[i].removeChild(tEl)
          }
          if (!placedTab && i > 0) {
            const tabEl = doc.createElementNS(W_NS, `${rPrefix}:tab`)
            runs[i].appendChild(tabEl)
            placedTab = true
          }
        }
      }
    }

    // Journal Title: force clean two-line break before COMPUTING and prevent hyphenation
    if (text.includes('INTERNATIONAL JOURNAL OF INTELLIGENT DIGITAL COMPUTING RESEARCH')) {
      setParagraphFont(doc, p, EB_GARAMOND)
      setParagraphColor(doc, p, '0B1B3A')
      setParagraphFontSize(doc, p, 26) // 13pt
      setParagraphSuppressAutoHyphens(doc, p)
      const pPr = ensureParagraphPr(doc, p)
      let spacing = pPr.getElementsByTagNameNS(W_NS, 'spacing')[0]
      if (!spacing) {
        spacing = doc.createElementNS(W_NS, `${pPr.prefix || 'w'}:spacing`)
        pPr.appendChild(spacing)
      }
      spacing.setAttributeNS(W_NS, 'w:line', '280')
      spacing.setAttributeNS(W_NS, 'w:lineRule', 'auto')
      const runs = p.getElementsByTagNameNS(W_NS, 'r')
      if (runs.length > 0) {
        setRunFont(doc, runs[0], EB_GARAMOND)
        setRunColor(doc, runs[0], '0B1B3A')
        setRunFontSize(doc, runs[0], 26)
        setRunWithBreaks(doc, runs[0], 'INTERNATIONAL JOURNAL OF INTELLIGENT DIGITAL\nCOMPUTING RESEARCH (IJIDCR)')
        for (let i = 1; i < runs.length; i++) {
          setText(doc, runs[i], '')
        }
      }
    }

    // Replace Article ID & Vol / Issue
    if (text.includes('Article ID: IJIDCR-26-00002') || text.includes('Article ID:')) {
      const runs = p.getElementsByTagNameNS(W_NS, 'r')
      for (let i = 0; i < runs.length; i++) {
        const rText = getText(runs[i])
        if (rText.includes('Article ID:')) {
          setText(doc, runs[i], `Article ID: ${articleId}         Vol. ${volume}, Issue ${issue} (${year})`)
          setRunFont(doc, runs[i], EB_GARAMOND)
        }
      }
    }

    // Replace Title
    if (text.includes('AI-ENABLED SMART CAMPUS')) {
      setParagraphFont(doc, p, EB_GARAMOND)
      setParagraphColor(doc, p, '000000')
      setParagraphFontSize(doc, p, 28) // 14pt (decreased from 16pt / sz=32 to improve visual hierarchy and line space)
      setParagraphSpacing(doc, p, { before: 360, after: 120, line: 360, lineRule: 'auto' }) // 18pt space between dates block and title
      const runs = p.getElementsByTagNameNS(W_NS, 'r')
      if (runs.length > 0) {
        setText(doc, runs[0], titleText)
        setRunFont(doc, runs[0], EB_GARAMOND)
        setRunFontSize(doc, runs[0], 28)
        setRunColor(doc, runs[0], '000000') // Black manuscript title color
        for (let j = 1; j < runs.length; j++) {
          setText(doc, runs[j], '')
        }
      }
    }

    // Replace Authors
    if (text.includes('Dr. A. Kumar¹')) {
      ensureParagraphKeep(doc, p, { keepLines: true })
      const runs = p.getElementsByTagNameNS(W_NS, 'r')
      if (runs.length > 0) {
        const firstAuthor = toNonBreakingAuthorName(authorEntries[0] || authorsLine)
        if (authorEntries.length <= 1) {
          setText(doc, runs[0], firstAuthor + orcidGap(0))
        } else {
          setText(doc, runs[0], firstAuthor + ',' + orcidGap(0))
        }
        // Set EB Garamond font and increased size for author names
        setRunFont(doc, runs[0], EB_GARAMOND)
        setRunFontSize(doc, runs[0], 24) // 12pt (increased from 11pt template default)
        for (let j = 1; j < runs.length; j++) {
          setText(doc, runs[j], '')
        }
      }
    } else if (text.includes('Dr. B. Priya²')) {
      const runs = p.getElementsByTagNameNS(W_NS, 'r')
      if (authorEntries.length >= 2) {
        ensureParagraphKeep(doc, p, { keepLines: true })
        const comma = authorEntries.length > 2 ? ',' : ''
        if (runs.length > 0) {
          setText(doc, runs[0], toNonBreakingAuthorName(authorEntries[1]) + comma + orcidGap(1))
          setRunFont(doc, runs[0], EB_GARAMOND)
          setRunFontSize(doc, runs[0], 24)
          for (let j = 1; j < runs.length; j++) setText(doc, runs[j], '')
        }
      } else if (p.getElementsByTagNameNS(W_NS, 'sectPr').length === 0 && p.parentNode) {
        p.parentNode.removeChild(p)
      }
    } else if (text.includes('Mr. C. Arun³')) {
      const runs = p.getElementsByTagNameNS(W_NS, 'r')
      if (authorEntries.length >= 3) {
        ensureParagraphKeep(doc, p, { keepLines: true })
        const remaining = authorEntries.slice(2).map((entry, relIdx) => {
          const idx = relIdx + 2
          const comma = idx < authorEntries.length - 1 ? ',' : ''
          return `${toNonBreakingAuthorName(entry)}${comma}${orcidGap(idx)}`
        }).join(' ')
        if (runs.length > 0) {
          setText(doc, runs[0], remaining)
          setRunFont(doc, runs[0], EB_GARAMOND)
          setRunFontSize(doc, runs[0], 24)
          for (let j = 1; j < runs.length; j++) setText(doc, runs[j], '')
        }
      } else if (p.getElementsByTagNameNS(W_NS, 'sectPr').length === 0 && p.parentNode) {
        p.parentNode.removeChild(p)
      }
    }

    // Replace Affiliations & Corresponding Author
    if (text.includes('Department of Computer Science') || text.includes('ABC University')) {
      ensureParagraphKeep(doc, p, { keepLines: true })
      setParagraphFont(doc, p, EB_GARAMOND)
      const runs = p.getElementsByTagNameNS(W_NS, 'r')
      if (runs.length >= 2) {
        setText(doc, runs[0], affiliationsLine)
        setRunFont(doc, runs[0], EB_GARAMOND)
        setText(doc, runs[1], `\n${correspondingLine}`)
        setRunFont(doc, runs[1], EB_GARAMOND)
        for (let j = 2; j < runs.length; j++) {
          setText(doc, runs[j], '')
        }
      } else if (runs.length === 1) {
        setText(doc, runs[0], `${affiliationsLine}\n${correspondingLine}`)
        setRunFont(doc, runs[0], EB_GARAMOND)
      }
    }

    // Replace Copyright statement
    if (text.includes('© The Author(s)') && text.includes('ASGARD')) {
      const runs = p.getElementsByTagNameNS(W_NS, 'r')
      if (runs.length > 0) {
        setText(doc, runs[0], copyrightText)
        for (let j = 1; j < runs.length; j++) {
          setText(doc, runs[j], '')
        }
      }
    }

    // Ensure column break separates sidebar from ABSTRACT so two-column section never leaves Column 2 empty
    if (text.includes('ABSTRACT')) {
      let hasColBr = false
      const brs = Array.from(p.getElementsByTagNameNS(W_NS, 'br'))
      for (const br of brs) {
        const bType = br.getAttributeNS(W_NS, 'type') || br.getAttribute('w:type')
        if (bType === 'column') {
          hasColBr = true
          break
        }
      }
      if (!hasColBr) {
        const prefix = p.prefix || 'w'
        const colBrRun = doc.createElementNS(W_NS, `${prefix}:r`)
        const colBr = doc.createElementNS(W_NS, `${prefix}:br`)
        colBr.setAttributeNS(W_NS, `${prefix}:type`, 'column')
        colBrRun.appendChild(colBr)
        p.insertBefore(colBrRun, p.firstChild)
      }
    }

    // Replace Abstract (strip pStyle Heading1 & keepLines/keepNext so long abstracts stay on Page 1 beneath ABSTRACT)
    if (text.includes('Smart campuses generate large volumes')) {
      setParagraphJustification(doc, p, 'both')
      for (const keepTag of ['pStyle', 'keepLines', 'keepNext']) {
        for (const kEl of Array.from(p.getElementsByTagNameNS(W_NS, keepTag))) {
          if (kEl.parentNode) kEl.parentNode.removeChild(kEl)
        }
      }
      const runs = p.getElementsByTagNameNS(W_NS, 'r')
      if (runs.length > 0) {
        setText(doc, runs[0], abstractText)
        for (let j = 1; j < runs.length; j++) {
          setText(doc, runs[j], '')
        }
      }
    }

    // Replace Keywords (remove empty keywords line if omitted to eliminate blank gap)
    if (text.includes('Keywords: Artificial Intelligence')) {
      for (const keepTag of ['keepLines', 'keepNext']) {
        for (const kEl of Array.from(p.getElementsByTagNameNS(W_NS, keepTag))) {
          if (kEl.parentNode) kEl.parentNode.removeChild(kEl)
        }
      }
      const runs = p.getElementsByTagNameNS(W_NS, 'r')
      if (!keywordsLine && p.getElementsByTagNameNS(W_NS, 'sectPr').length === 0 && p.parentNode) {
        p.parentNode.removeChild(p)
      } else if (runs.length > 0) {
        setParagraphJustification(doc, p, 'both')
        setText(doc, runs[0], keywordsLine)
        for (let j = 1; j < runs.length; j++) {
          setText(doc, runs[j], '')
        }
      }
    }

    // Compact empty section-break carrier paragraphs so they do not inject an extra blank line row
    if (text === '' && p.getElementsByTagNameNS(W_NS, 'sectPr').length > 0 && !hasVisualFigure(p)) {
      setParagraphSpacing(doc, p, { before: 0, after: 0, line: 20, lineRule: 'exact' })
      setParagraphFontSize(doc, p, 2)
    }
  }

  // 6. Section 3: Replace {{ARTICLE_BODY}} placeholder with extracted elements
  const allChildren = Array.from(body.childNodes)
  let placeholderIndex = -1
  for (let i = 0; i < allChildren.length; i++) {
    if (getText(allChildren[i]).includes('{{ARTICLE_BODY}}')) {
      placeholderIndex = i
      break
    }
  }

  const importedBodyNodes = []
  if (placeholderIndex !== -1) {
    const placeholderNode = allChildren[placeholderIndex]
    // Insert all extracted elements before placeholderNode
    for (const elem of extractedElements) {
      const imported = doc.importNode(elem, true)
      body.insertBefore(imported, placeholderNode)
      importedBodyNodes.push(imported)
    }
    // Remove placeholderNode
    body.removeChild(placeholderNode)
  } else {
    // If no placeholder, insert before final sectPr
    const sectPrNodes = body.getElementsByTagNameNS(W_NS, 'sectPr')
    const finalSectPr = sectPrNodes[sectPrNodes.length - 1]
    for (const elem of extractedElements) {
      const imported = doc.importNode(elem, true)
      body.insertBefore(imported, finalSectPr)
      importedBodyNodes.push(imported)
    }
  }

  // 6.0 Normalize imported body typography (10pt body, 11pt left-justified inner headings) before table compaction
  normalizeImportedBodyTypography(doc, importedBodyNodes)

  // 6.05 Split combined multi-table captions, pair stacked tables with captions, and separate adjacent tables
  normalizePairedTablesAndCaptions(doc, body)

  // 6.1 Sanitize and fit all tables to prevent overflow outside left/right margins
  sanitizeAndFitTables(doc)

  // 6.15 Span wide multi-shape Word diagrams across full printable width and preserve vertical clearance
  normalizeDiagramClusters(doc, body)

  // 6.2 Prevent orphaned headings and split figure/caption blocks
  applyKeepRulesToBody(doc, body)

  // 6.3 Ensure all sections preserve footer references across page breaks
  ensureSectionFooterReferences(doc)

  // 6.4 Enforce EB Garamond as global font across entire document (preserving math fonts)
  enforceGlobalFont(doc, EB_GARAMOND)

  // 7. Update Footer XML for near-footer logo ASGARD font and page numbering
  if (footer1XmlStr) {
    const footerDoc = parser.parseFromString(footer1XmlStr, 'text/xml')
    updateFooter(footerDoc)
    enforceGlobalFont(footerDoc, EB_GARAMOND)
    targetZip.file('word/footer1.xml', serializer.serializeToString(footerDoc))
  }

  // 7.5 Enable automatic hyphenation in settings.xml for narrow two-column text
  const settingsXmlStr = await targetZip.file('word/settings.xml')?.async('string')
  if (settingsXmlStr) {
    targetZip.file('word/settings.xml', enableAutoHyphenation(settingsXmlStr, parser, serializer))
  }

  // 8. Ensure styles.xml and theme use EB Garamond as global defaults (preserving Cambria Math) and 10pt Normal body
  let stylesXmlStr = await targetZip.file('word/styles.xml')?.async('string')
  if (stylesXmlStr) {
    stylesXmlStr = replaceDocumentFonts(stylesXmlStr, EB_GARAMOND)
    stylesXmlStr = updateNormalStyleFontSize(stylesXmlStr, 20)
    targetZip.file('word/styles.xml', stylesXmlStr)
  }
  let stylesEffXmlStr = await targetZip.file('word/stylesWithEffects.xml')?.async('string')
  if (stylesEffXmlStr) {
    targetZip.file('word/stylesWithEffects.xml', replaceDocumentFonts(stylesEffXmlStr, EB_GARAMOND))
  }
  let themeXmlStr = await targetZip.file('word/theme/theme1.xml')?.async('string')
  if (themeXmlStr) {
    targetZip.file('word/theme/theme1.xml', replaceDocumentFonts(themeXmlStr, EB_GARAMOND))
  }

  // 9. Ensure EB Garamond is in fontTable.xml
  if (fontTableXmlStr) {
    if (!fontTableXmlStr.includes(EB_GARAMOND)) {
      fontTableXmlStr = fontTableXmlStr.replace(
        '</w:fonts>',
        `<w:font w:name="${EB_GARAMOND}"><w:panose1 w:val="02040603050406030204"/><w:charset w:val="00"/><w:family w:val="roman"/><w:pitch w:val="variable"/><w:sig w:usb0="E00002FF" w:usb1="400004FF" w:usb2="00000000" w:usb3="00000000" w:csb0="0000019F" w:csb1="00000000"/></w:font></w:fonts>`
      )
    }
    targetZip.file('word/fontTable.xml', fontTableXmlStr)
  }

  // 9. Write back XML parts
  targetZip.file('word/document.xml', serializer.serializeToString(doc))
  targetZip.file('word/_rels/document.xml.rels', serializer.serializeToString(relsDoc))
  targetZip.file('[Content_Types].xml', serializer.serializeToString(typesDoc))

  return await targetZip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  })
}
