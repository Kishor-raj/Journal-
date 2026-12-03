import { describe, it, expect } from 'vitest'
import JSZip from 'jszip'
import { DOMParser } from '@xmldom/xmldom'
import {
  renderPublicationDocx,
  replaceDocumentFonts,
  sanitizeAndFitTables,
  enforceGlobalFont,
} from '../src/modules/publications/publication-docx.renderer.js'

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

async function buildAuthorDocx(bodyInnerXml) {
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
  )
  zip.file(
    'word/document.xml',
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
      <w:body>${bodyInnerXml}</w:body>
    </w:document>`
  )
  return zip.generateAsync({ type: 'nodebuffer' })
}

describe('Publication DOCX Layout, Typography, Tables & Metadata Hardening', () => {
  it('enables automatic word hyphenation in settings.xml and removes suppressAutoHyphens', async () => {
    const authorBuf = await buildAuthorDocx(`
      <w:p><w:r><w:t>1. Introduction</w:t></w:r></w:p>
      <w:p><w:pPr><w:suppressAutoHyphens/><w:jc w:val="both"/></w:pPr><w:r><w:t>Justification hyphenation paragraph.</w:t></w:r></w:p>
    `)

    const outBuf = await renderPublicationDocx({
      sourceDocxBuffer: authorBuf,
      context: { manuscript: { id: '12345678-90ab-cdef-1234-567890abcdef', submission_number: 'IJIDCR-26-00201', title: 'Hyphenation Test' } },
    })
    const zip = await JSZip.loadAsync(outBuf)
    const settingsXml = await zip.file('word/settings.xml').async('string')
    const docXml = await zip.file('word/document.xml').async('string')

    expect(settingsXml).toContain('autoHyphenation')
    expect(settingsXml).toContain('hyphenationZone')
    expect(settingsXml).toContain('consecutiveHyphenLimit')

    const doc = new DOMParser().parseFromString(docXml, 'text/xml')
    const bodyPara = Array.from(doc.getElementsByTagNameNS(W_NS, 'p')).find((p) =>
      (p.textContent || '').includes('Justification hyphenation paragraph.')
    )
    expect(bodyPara).toBeDefined()
    expect(bodyPara.getElementsByTagNameNS(W_NS, 'suppressAutoHyphens').length).toBe(0)
  })

  it('prevents orphaned headings and keeps figure/caption blocks attached', async () => {
    const authorBuf = await buildAuthorDocx(`
      <w:p><w:r><w:t>1. Introduction</w:t></w:r></w:p>
      <w:p><w:r><w:t>Body text following heading.</w:t></w:r></w:p>
      <w:p><w:r><w:t>Algorithm 1: Policy Routing</w:t></w:r></w:p>
      <w:p><w:r><w:t>Input: graph G</w:t></w:r></w:p>
      <w:p><w:r><w:drawing/></w:r></w:p>
      <w:p><w:r><w:t>Figure 1: System architecture diagram.</w:t></w:r></w:p>
    `)

    const outBuf = await renderPublicationDocx({
      sourceDocxBuffer: authorBuf,
      context: { manuscript: { id: 'm-keep-1', submission_number: 'IJIDCR-26-00202', title: 'Keep Rules Test' } },
    })
    const zip = await JSZip.loadAsync(outBuf)
    const docXml = await zip.file('word/document.xml').async('string')
    const doc = new DOMParser().parseFromString(docXml, 'text/xml')
    const paragraphs = Array.from(doc.getElementsByTagNameNS(W_NS, 'p'))

    const findP = (needle) => paragraphs.find((p) => (p.textContent || '').includes(needle))
    const introP = findP('1. Introduction')
    const algP = findP('Algorithm 1: Policy Routing')
    const capP = findP('Figure 1: System architecture diagram.')
    const figP = paragraphs[paragraphs.indexOf(capP) - 1]

    expect(introP.getElementsByTagNameNS(W_NS, 'keepNext').length).toBeGreaterThan(0)
    expect(introP.getElementsByTagNameNS(W_NS, 'keepLines').length).toBeGreaterThan(0)
    expect(algP.getElementsByTagNameNS(W_NS, 'keepNext').length).toBeGreaterThan(0)
    expect(figP.getElementsByTagNameNS(W_NS, 'drawing').length).toBeGreaterThan(0)
    expect(figP.getElementsByTagNameNS(W_NS, 'keepNext').length).toBeGreaterThan(0)
    expect(figP.getElementsByTagNameNS(W_NS, 'keepLines').length).toBeGreaterThan(0)
  })

  it('preserves Cambria Math inside Office Math (m:oMath) and styles.xml', () => {
    expect(replaceDocumentFonts('Cambria and Cambria Math and Times New Roman')).toBe(
      'EB Garamond and Cambria Math and EB Garamond'
    )

    const xml = `
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
        <w:body>
          <w:p><w:r><w:rPr><w:rFonts w:ascii="Calibri"/></w:rPr><w:t>Body text</w:t></w:r></w:p>
          <w:p>
            <m:oMath>
              <m:r><w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/></w:rPr><m:t>λ</m:t></m:r>
            </m:oMath>
          </w:p>
        </w:body>
      </w:document>
    `
    const doc = new DOMParser().parseFromString(xml, 'text/xml')
    enforceGlobalFont(doc, 'EB Garamond')

    const bodyRun = doc.getElementsByTagNameNS(W_NS, 'r')[0]
    const bodyFonts = bodyRun.getElementsByTagNameNS(W_NS, 'rFonts')[0]
    expect(bodyFonts.getAttribute('w:ascii')).toBe('EB Garamond')

    const mathXml = doc.getElementsByTagNameNS('http://schemas.openxmlformats.org/officeDocument/2006/math', 'oMath')[0].toString()
    expect(mathXml).toContain('Cambria Math')
    expect(mathXml).not.toContain('EB Garamond Math')
  })

  it('applies academic table borders, repeating tblHeader, cantSplit rows, balanced widths, and left cell alignment', () => {
    const xml = `
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:tbl>
            <w:tblPr><w:tblW w:w="10000" w:type="dxa"/></w:tblPr>
            <w:tblGrid>
              <w:gridCol w:w="800"/>
              <w:gridCol w:w="4600"/>
              <w:gridCol w:w="4600"/>
            </w:tblGrid>
            <w:tr>
              <w:tc><w:tcPr><w:tcW w:w="800" w:type="dxa"/></w:tcPr><w:p><w:pPr><w:jc w:val="both"/></w:pPr><w:r><w:t>ID</w:t></w:r></w:p></w:tc>
              <w:tc><w:tcPr><w:tcW w:w="4600" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Metric</w:t></w:r></w:p></w:tc>
              <w:tc><w:tcPr><w:tcW w:w="4600" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Score</w:t></w:r></w:p></w:tc>
            </w:tr>
            <w:tr>
              <w:tc><w:tcPr><w:tcW w:w="800" w:type="dxa"/></w:tcPr><w:p><w:pPr><w:jc w:val="both"/></w:pPr><w:r><w:t>1</w:t></w:r></w:p></w:tc>
              <w:tc><w:tcPr><w:tcW w:w="4600" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Precision</w:t></w:r></w:p></w:tc>
              <w:tc><w:tcPr><w:tcW w:w="4600" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>0.85</w:t></w:r></w:p></w:tc>
            </w:tr>
          </w:tbl>
        </w:body>
      </w:document>
    `
    const doc = new DOMParser().parseFromString(xml, 'text/xml')
    sanitizeAndFitTables(doc, 4950)

    const gridCols = Array.from(doc.getElementsByTagNameNS(W_NS, 'gridCol'))
    const widths = gridCols.map((c) => parseInt(c.getAttribute('w:w'), 10))
    expect(widths[0]).toBeGreaterThanOrEqual(550)
    expect(widths.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(4950)

    const rows = Array.from(doc.getElementsByTagNameNS(W_NS, 'tr'))
    expect(rows[0].getElementsByTagNameNS(W_NS, 'tblHeader').length).toBe(1)
    expect(rows[0].getElementsByTagNameNS(W_NS, 'cantSplit').length).toBe(1)
    expect(rows[1].getElementsByTagNameNS(W_NS, 'tblHeader').length).toBe(0)
    expect(rows[1].getElementsByTagNameNS(W_NS, 'cantSplit').length).toBe(1)

    const tblBorders = doc.getElementsByTagNameNS(W_NS, 'tblBorders')[0]
    expect(tblBorders).toBeDefined()
    expect(tblBorders.getElementsByTagNameNS(W_NS, 'top')[0].getAttribute('w:val')).toBe('single')
    expect(tblBorders.getElementsByTagNameNS(W_NS, 'bottom')[0].getAttribute('w:val')).toBe('single')

    const firstCellP = doc.getElementsByTagNameNS(W_NS, 'tc')[0].getElementsByTagNameNS(W_NS, 'p')[0]
    expect(firstCellP.getElementsByTagNameNS(W_NS, 'jc')[0].getAttribute('w:val')).toBe('left')
  })

  it('formats fallback Article ID without trailing hyphens, uses non-breaking author names, and keeps footers across all sections', async () => {
    const authorBuf = await buildAuthorDocx('<w:p><w:r><w:t>1. Introduction</w:t></w:r></w:p>')

    const outBuf = await renderPublicationDocx({
      sourceDocxBuffer: authorBuf,
      context: {
        manuscript: {
          id: '12345678-abcd-ef01-2345-6789abcdef01',
          title: 'Front Matter Integrity Test',
        },
        authors: [
          { first_name: 'A.', last_name: 'Kumar', department: 'CS', institution: 'ABC Univ', country: 'India', is_corresponding: true, email: 'a@abc.edu' },
        ],
      },
    })
    const zip = await JSZip.loadAsync(outBuf)
    const docXml = await zip.file('word/document.xml').async('string')
    const doc = new DOMParser().parseFromString(docXml, 'text/xml')

    expect(docXml).toContain('Article ID: IJIDCR-12345678')
    expect(docXml).not.toContain('IJIDCR-12345678-')
    expect(docXml).toContain('A.\u00A0Kumar¹*')

    const sectPrs = Array.from(doc.getElementsByTagNameNS(W_NS, 'sectPr'))
    expect(sectPrs.length).toBeGreaterThanOrEqual(3)
    for (const sp of sectPrs) {
      expect(sp.getElementsByTagNameNS(W_NS, 'footerReference').length).toBeGreaterThanOrEqual(1)
    }
  })

  it('fixes body content at 10pt, inner topic headings at 11pt left-justified, splits Journal Title across two lines, and prevents DOI overlap with logo', async () => {
    const authorBuf = await buildAuthorDocx(`
      <w:p><w:pPr><w:jc w:val="both"/></w:pPr><w:r><w:rPr><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr><w:t>1. Introduction</w:t></w:r></w:p>
      <w:p><w:pPr><w:jc w:val="both"/></w:pPr><w:r><w:rPr><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr><w:t>Main manuscript body paragraph with twelve-point author styling.</w:t></w:r></w:p>
      <w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr><w:t>2.1 Experimental Architecture</w:t></w:r></w:p>
    `)

    const outBuf = await renderPublicationDocx({
      sourceDocxBuffer: authorBuf,
      context: {
        manuscript: {
          id: 'm-typo-1',
          submission_number: 'IJIDCR-26-00301',
          title: 'Typography & Header Geometry Test',
          doi: '10.68968/IJIDCR.2026.010101',
        },
      },
    })
    const zip = await JSZip.loadAsync(outBuf)
    const docXml = await zip.file('word/document.xml').async('string')
    const stylesXml = await zip.file('word/styles.xml').async('string')
    const doc = new DOMParser().parseFromString(docXml, 'text/xml')
    const paragraphs = Array.from(doc.getElementsByTagNameNS(W_NS, 'p'))
    const findP = (needle) => paragraphs.find((p) => (p.textContent || '').includes(needle))

    // 1. Body content fixed at 10pt (sz="20") & Normal style updated to 10pt
    const bodyPara = findP('Main manuscript body paragraph')
    expect(bodyPara).toBeDefined()
    const bodySz = bodyPara.getElementsByTagNameNS(W_NS, 'sz')
    expect(bodySz.length).toBeGreaterThan(0)
    for (let i = 0; i < bodySz.length; i++) {
      expect(bodySz[i].getAttribute('w:val')).toBe('20')
    }
    expect(stylesXml).toMatch(/w:styleId="Normal"[\s\S]*?<w:sz w:val="20"/)

    // 2. Inner topic headings fixed at 11pt (sz="22") and forced left-justified
    for (const headingText of ['1. Introduction', '2.1 Experimental Architecture']) {
      const hPara = findP(headingText)
      expect(hPara).toBeDefined()
      const jc = hPara.getElementsByTagNameNS(W_NS, 'jc')[0]
      expect(jc).toBeDefined()
      expect(jc.getAttribute('w:val')).toBe('left')
      const hSz = hPara.getElementsByTagNameNS(W_NS, 'sz')
      expect(hSz.length).toBeGreaterThan(0)
      for (let i = 0; i < hSz.length; i++) {
        expect(hSz[i].getAttribute('w:val')).toBe('22')
      }
      expect(hPara.getElementsByTagNameNS(W_NS, 'suppressAutoHyphens').length).toBeGreaterThan(0)
    }

    // 3. Journal Title splits cleanly into two lines without hyphenating COMPUTING
    const titlePara = findP('INTERNATIONAL JOURNAL OF INTELLIGENT DIGITAL')
    expect(titlePara).toBeDefined()
    expect(titlePara.textContent).toContain('INTERNATIONAL JOURNAL OF INTELLIGENT DIGITAL')
    expect(titlePara.textContent).toContain('COMPUTING RESEARCH (IJIDCR)')
    expect(titlePara.getElementsByTagNameNS(W_NS, 'br').length).toBe(1)
    expect(titlePara.getElementsByTagNameNS(W_NS, 'suppressAutoHyphens').length).toBeGreaterThan(0)

    // 4. DOI line uses right tab stop at pos="8500" before the logo instead of 28 spaces
    const doiPara = findP('DOI: 10.68968/IJIDCR.2026.010101')
    expect(doiPara).toBeDefined()
    const tabs = Array.from(doiPara.getElementsByTagNameNS(W_NS, 'tab'))
    expect(tabs.length).toBeGreaterThanOrEqual(2) // <w:tab w:val="right" w:pos="8500"/> + <w:tab/> run
    expect(tabs[0].getAttributeNS(W_NS, 'pos')).toBe('8500')
    expect(tabs[0].getAttributeNS(W_NS, 'val')).toBe('right')
    expect(doiPara.textContent).not.toContain('                            ')
  })

  it('forces justification on unaligned/left body prose, prevents prose from matching headings, strips empty spacers & keep-chains, and constrains oversized images', async () => {
    const authorBuf = await buildAuthorDocx(`
      <w:p><w:r><w:t>1. Introduction</w:t></w:r></w:p>
      <w:p><w:pPr><w:jc w:val="left"/><w:keepNext/><w:keepLines/><w:spacing w:before="600" w:after="600" w:line="480" w:lineRule="auto"/></w:pPr><w:r><w:t>Left-aligned author body paragraph with double spacing and inherited keep chains.</w:t><w:br/></w:r></w:p>
      <w:p><w:r><w:t> </w:t></w:r></w:p>
      <w:p><w:r><w:t>\u200B</w:t></w:r></w:p>
      <w:p><w:r><w:t>No jc attribute paragraph in body prose.</w:t></w:r></w:p>
      <w:p><w:r><w:t>1. The model was trained using Adam optimizer across fifty training epochs on benchmark data.</w:t></w:r></w:p>
      <w:p><w:r><w:t>I observe consistent accuracy gains when comparing baseline heuristics.</w:t></w:r></w:p>
      <w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="6000000" cy="7000000"/></wp:inline></w:drawing></w:r></w:p>
      <w:p><w:r><w:t>II. Related Work</w:t></w:r></w:p>
      <w:p><w:r><w:t>Survey body paragraph.</w:t></w:r></w:p>
    `)

    const outBuf = await renderPublicationDocx({
      sourceDocxBuffer: authorBuf,
      context: {
        manuscript: {
          id: 'm-just-1',
          submission_number: 'IJIDCR-26-00401',
          title: 'Body Justification and Page Fill Test',
        },
        authors: [{ first_name: 'A.', last_name: 'Bala', department: 'CS', institution: 'XYZ', country: 'India' }],
      },
    })
    const zip = await JSZip.loadAsync(outBuf)
    const docXml = await zip.file('word/document.xml').async('string')
    const doc = new DOMParser().parseFromString(docXml, 'text/xml')
    const paragraphs = Array.from(doc.getElementsByTagNameNS(W_NS, 'p'))
    const findP = (needle) => paragraphs.find((p) => (p.textContent || '').includes(needle))

    // Left-aligned / missing-jc / numbered prose / Roman pronoun prose are ALL justified ("both") and 10pt
    for (const bodyText of [
      'Left-aligned author body paragraph',
      'No jc attribute paragraph in body prose.',
      '1. The model was trained',
      'I observe consistent accuracy gains',
    ]) {
      const p = findP(bodyText)
      expect(p).toBeDefined()
      const jc = p.getElementsByTagNameNS(W_NS, 'jc')[0]
      expect(jc).toBeDefined()
      expect(jc.getAttributeNS(W_NS, 'val')).toBe('both')
      const sz = p.getElementsByTagNameNS(W_NS, 'sz')[0]
      expect(sz.getAttributeNS(W_NS, 'val')).toBe('20')
    }

    // Author keepNext / keepLines, trailing soft break, and excessive spacing on body paragraph are stripped/clamped
    const spacedP = findP('Left-aligned author body paragraph')
    expect(spacedP.getElementsByTagNameNS(W_NS, 'keepNext').length).toBe(0)
    expect(spacedP.getElementsByTagNameNS(W_NS, 'keepLines').length).toBe(0)
    expect(spacedP.getElementsByTagNameNS(W_NS, 'br').length).toBe(0)
    const sp = spacedP.getElementsByTagNameNS(W_NS, 'spacing')[0]
    expect(parseInt(sp.getAttributeNS(W_NS, 'line'), 10)).toBeLessThanOrEqual(276)
    expect(parseInt(sp.getAttributeNS(W_NS, 'after'), 10)).toBeLessThanOrEqual(120)

    // Real headings remain 11pt & left-justified
    const romanHeading = findP('II. Related Work')
    expect(romanHeading.getElementsByTagNameNS(W_NS, 'jc')[0].getAttributeNS(W_NS, 'val')).toBe('left')
    expect(romanHeading.getElementsByTagNameNS(W_NS, 'sz')[0].getAttributeNS(W_NS, 'val')).toBe('22')

    // Unused Author 2/3 template rows and blank spacer paragraphs are removed
    expect(docXml).not.toContain('Dr. B. Priya')
    expect(docXml).not.toContain('\u200B')

    // Oversized image is scaled down to fit two-column boundaries
    const extent = doc.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing', 'extent')
    const scaledExtent = Array.from(extent).find((e) => parseInt(e.getAttribute('cx') || '0', 10) > 2000000 && parseInt(e.getAttribute('cx') || '0', 10) <= 2700000)
    expect(scaledExtent).toBeDefined()
  })
})
