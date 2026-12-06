import { describe, it, expect } from 'vitest'
import JSZip from 'jszip'
import { DOMParser } from '@xmldom/xmldom'
import {
  renderPublicationDocx,
  replaceDocumentFonts,
  sanitizeAndFitTables,
  enforceGlobalFont,
} from '../src/modules/publications/publication-docx.renderer.js'
import { convertDocxToPdf } from '../src/modules/publications/document-converter.js'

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

  it('copies embedded OpenXML charts, sub-parts, Content_Types, and remaps c:chart r:id so charts render in PDF', async () => {
    const zip = new JSZip()
    zip.file(
      '[Content_Types].xml',
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
        <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
        <Default Extension="xml" ContentType="application/xml"/>
        <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
        <Override PartName="/word/charts/chart1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>
        <Override PartName="/word/charts/colors1.xml" ContentType="application/vnd.ms-office.chartcolorstyle+xml"/>
      </Types>`
    )
    zip.file(
      'word/_rels/document.xml.rels',
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="charts/chart1.xml"/>
      </Relationships>`
    )
    zip.file(
      'word/charts/_rels/chart1.xml.rels',
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.microsoft.com/office/2011/relationships/chartColorStyle" Target="colors1.xml"/>
      </Relationships>`
    )
    zip.file('word/charts/colors1.xml', `<cs:colorStyle xmlns:cs="http://schemas.microsoft.com/office/drawing/2012/chartStyle" meth="cycle" id="10"/>`)
    zip.file(
      'word/charts/chart1.xml',
      `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <c:chart>
          <c:plotArea>
            <c:barChart>
              <c:barDir val="col"/>
              <c:grouping val="clustered"/>
              <c:ser>
                <c:idx val="0"/><c:order val="0"/>
                <c:cat><c:strRef><c:strCache><c:ptCount val="2"/><c:pt idx="0"><c:v>RF</c:v></c:pt><c:pt idx="1"><c:v>SVM</c:v></c:pt></c:strCache></c:strRef></c:cat>
                <c:val><c:numRef><c:numCache><c:ptCount val="2"/><c:pt idx="0"><c:v>91.2</c:v></c:pt><c:pt idx="1"><c:v>89.4</c:v></c:pt></c:numCache></c:numRef></c:val>
              </c:ser>
            </c:barChart>
          </c:plotArea>
        </c:chart>
      </c:chartSpace>`
    )
    zip.file(
      'word/document.xml',
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">
        <w:body>
          <w:p><w:r><w:t>1. Introduction</w:t></w:r></w:p>
          <w:p><w:r><w:drawing><wp:inline><wp:extent cx="2600000" cy="1800000"/><wp:docPr id="1" name="Chart 1"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rId99"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>
          <w:p><w:r><w:t>Figure 1. Comparative Accuracy Chart</w:t></w:r></w:p>
        </w:body>
      </w:document>`
    )

    const authorBuf = await zip.generateAsync({ type: 'nodebuffer' })
    const outBuf = await renderPublicationDocx({
      sourceDocxBuffer: authorBuf,
      context: {
        manuscript: { id: 'm-chart-1', submission_number: 'IJIDCR-26-00501', title: 'Chart Preservation Test' },
      },
    })

    const outZip = await JSZip.loadAsync(outBuf)
    const chartEntries = Object.keys(outZip.files).filter((f) => /word\/charts\/auth_chart_\d+\.xml$/.test(f))
    expect(chartEntries).toHaveLength(1)

    const outRelsXml = await outZip.file('word/_rels/document.xml.rels').async('string')
    const outTypesXml = await outZip.file('[Content_Types].xml').async('string')
    const outDocXml = await outZip.file('word/document.xml').async('string')

    const chartFileBase = chartEntries[0].replace(/^word\//, '')
    expect(outRelsXml).toContain(chartFileBase)
    expect(outTypesXml).toContain(`PartName="/${chartEntries[0]}"`)
    expect(outTypesXml).toContain('application/vnd.openxmlformats-officedocument.drawingml.chart+xml')
    expect(outTypesXml).toContain('application/vnd.ms-office.chartcolorstyle+xml')

    const relMatch = outRelsXml.match(new RegExp(`Id="(rId\\d+)"[^>]*Target="${chartFileBase}"`))
    expect(relMatch).not.toBeNull()
    const newChartRId = relMatch[1]
    expect(outDocXml).toContain(`r:id="${newChartRId}"`)

    const pdfBuf = await convertDocxToPdf(outBuf, { originalExtension: 'docx', timeoutMs: 30000 })
    expect(pdfBuf.subarray(0, 5).toString('utf8')).toBe('%PDF-')
  }, 20000)

  it('extracts fallback abstract and keywords without Heading1 lock-in or duplicating abstract before Preamble', async () => {
    const fallbackAbstractText =
      'Deep learning mammography screening improves sensitivity across dense tissue while reducing false-positive biopsy rates significantly.'
    const authorBuf = await buildAuthorDocx(`
      <w:p><w:r><w:t>Breast Cancer Classification Study</w:t></w:r></w:p>
      <w:p><w:r><w:t>Abstract</w:t></w:r></w:p>
      <w:p><w:r><w:t>${fallbackAbstractText}</w:t></w:r></w:p>
      <w:p><w:r><w:t>Keywords: Mammography, Deep Learning, CAD</w:t></w:r></w:p>
      <w:p><w:r><w:t>Preamble</w:t></w:r></w:p>
      <w:p><w:r><w:t>Early detection remains essential in clinical radiology workflows.</w:t></w:r></w:p>
    `)

    const outBuf = await renderPublicationDocx({
      sourceDocxBuffer: authorBuf,
      context: { manuscript: { id: 'm-abs-1', submission_number: 'IJIDCR-26-00601', title: 'Fallback Abstract Test', abstract: '', keywords: '' } },
    })

    const zip = await JSZip.loadAsync(outBuf)
    const docXml = await zip.file('word/document.xml').async('string')
    const doc = new DOMParser().parseFromString(docXml, 'text/xml')
    const paragraphs = Array.from(doc.getElementsByTagNameNS(W_NS, 'p'))

    // Abstract text should appear exactly once (in Section 2, not duplicated before Preamble)
    const abstractMatches = paragraphs.filter((p) => (p.textContent || '').includes('Deep learning mammography screening'))
    expect(abstractMatches).toHaveLength(1)
    const absP = abstractMatches[0]
    expect(absP.getElementsByTagNameNS(W_NS, 'pStyle').length).toBe(0)
    expect(absP.getElementsByTagNameNS(W_NS, 'keepLines').length).toBe(0)
    expect(absP.getElementsByTagNameNS(W_NS, 'keepNext').length).toBe(0)

    const kwP = paragraphs.find((p) => (p.textContent || '').includes('Keywords: Mammography'))
    expect(kwP).toBeDefined()
    expect(paragraphs.some((p) => (p.textContent || '').trim() === 'Preamble')).toBe(true)
  })

  it('propagates tblHeader across multi-row vMerge headers, splits paired table captions, and separates adjacent tables', async () => {
    const authorBuf = await buildAuthorDocx(`
      <w:p><w:r><w:t>1. Results</w:t></w:r></w:p>
      <w:p><w:r><w:t>      Table 3 precision      Table 4 recall</w:t></w:r></w:p>
      <w:tbl>
        <w:tr><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>Samples</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Recall</w:t></w:r></w:p></w:tc></w:tr>
        <w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc><w:tc><w:p><w:r><w:t>Model A</w:t></w:r></w:p></w:tc></w:tr>
        <w:tr><w:tc><w:p><w:r><w:t>500</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>0.976</w:t></w:r></w:p></w:tc></w:tr>
      </w:tbl>
      <w:tbl>
        <w:tr><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>Samples</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Precision</w:t></w:r></w:p></w:tc></w:tr>
        <w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc><w:tc><w:p><w:r><w:t>Model A</w:t></w:r></w:p></w:tc></w:tr>
        <w:tr><w:tc><w:p><w:r><w:t>500</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>0.957</w:t></w:r></w:p></w:tc></w:tr>
      </w:tbl>
    `)

    const outBuf = await renderPublicationDocx({
      sourceDocxBuffer: authorBuf,
      context: { manuscript: { id: 'm-tbl-1', submission_number: 'IJIDCR-26-00602', title: 'Paired Tables Test' } },
    })

    const zip = await JSZip.loadAsync(outBuf)
    const docXml = await zip.file('word/document.xml').async('string')
    const doc = new DOMParser().parseFromString(docXml, 'text/xml')
    const body = doc.getElementsByTagNameNS(W_NS, 'body')[0]
    const children = Array.from(body.childNodes).filter((n) => n.nodeType === 1)

    const cap3Idx = children.findIndex((n) => n.localName === 'p' && /Table 3 precision/i.test(n.textContent || ''))
    const cap4Idx = children.findIndex((n) => n.localName === 'p' && /Table 4 recall/i.test(n.textContent || ''))
    expect(cap3Idx).toBeGreaterThan(-1)
    expect(cap4Idx).toBeGreaterThan(cap3Idx)

    // No two <w:tbl> siblings may be directly adjacent without an intervening <w:p>
    for (let i = 1; i < children.length; i++) {
      expect(children[i].localName === 'tbl' && children[i - 1].localName === 'tbl').toBe(false)
    }

    // Table 3 caption directly precedes Precision table; Table 4 caption directly precedes Recall table
    expect(children[cap3Idx + 1]?.localName).toBe('tbl')
    expect(children[cap3Idx + 1]?.textContent || '').toContain('Precision')
    expect(children[cap4Idx + 1]?.localName).toBe('tbl')
    expect(children[cap4Idx + 1]?.textContent || '').toContain('Recall')

    // Multi-row vMerge header propagates tblHeader onto both Row 0 and Row 1
    const firstRows = Array.from(children[cap3Idx + 1].getElementsByTagNameNS(W_NS, 'tr'))
    expect(firstRows[0].getElementsByTagNameNS(W_NS, 'tblHeader').length).toBeGreaterThan(0)
    expect(firstRows[1].getElementsByTagNameNS(W_NS, 'tblHeader').length).toBeGreaterThan(0)
  })

  it('wraps wide multi-shape wp:anchor diagram clusters in a full-width continuous section with behindDoc container ordering', async () => {
    const zip = new JSZip()
    zip.file(
      '[Content_Types].xml',
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    )
    const makeAnchorRun = (id, x, y, cx, cy, label) => `
      <w:r>
        <mc:AlternateContent>
          <mc:Choice Requires="wps">
            <w:drawing>
              <wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="${251658240 + id * 100}" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">
                <wp:simplePos x="0" y="0"/>
                <wp:positionH relativeFrom="column"><wp:posOffset>${x}</wp:posOffset></wp:positionH>
                <wp:positionV relativeFrom="paragraph"><wp:posOffset>${y}</wp:posOffset></wp:positionV>
                <wp:extent cx="${cx}" cy="${cy}"/>
                <wp:wrapNone/>
                <wp:docPr id="${id}" name="Shape ${id}"/>
                <a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm></wps:spPr><wps:txbx><w:txbxContent><w:p><w:r><w:rPr><w:sz w:val="20"/></w:rPr><w:t>${label}</w:t></w:r></w:p></w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic>
              </wp:anchor>
            </w:drawing>
          </mc:Choice>
        </mc:AlternateContent>
      </w:r>
    `
    zip.file(
      'word/document.xml',
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">
        <w:body>
          <w:p><w:r><w:t>1. Methodology</w:t></w:r></w:p>
          <w:p>${makeAnchorRun(1, 500000, 50000, 1400000, 500000, 'Input')}${makeAnchorRun(2, 0, 0, 6800000, 1600000, '')}</w:p>
          <w:p>${makeAnchorRun(3, 2500000, 50000, 1400000, 500000, 'Hidden Layer')}</w:p>
          <w:p><w:r><w:t>Figure 2 schematic diagram</w:t></w:r></w:p>
        </w:body>
      </w:document>`
    )

    const authorBuf = await zip.generateAsync({ type: 'nodebuffer' })
    const outBuf = await renderPublicationDocx({
      sourceDocxBuffer: authorBuf,
      context: { manuscript: { id: 'm-diag-1', submission_number: 'IJIDCR-26-00603', title: 'Diagram Cluster Test' } },
    })

    const outZip = await JSZip.loadAsync(outBuf)
    const outDocXml = await outZip.file('word/document.xml').async('string')
    const outDoc = new DOMParser().parseFromString(outDocXml, 'text/xml')
    const WP_NS = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'

    // Wide cluster (> 6,100,000 EMU) is scaled down uniformly and wraps inside continuous 1-col section breaks
    const anchors = Array.from(outDoc.getElementsByTagNameNS(WP_NS, 'anchor'))
    const containerAnchor = anchors.find((a) => {
      const wText = Array.from(a.getElementsByTagNameNS(W_NS, 't')).map((t) => t.textContent).join('').trim()
      const cx = parseInt(a.getElementsByTagNameNS(WP_NS, 'extent')[0]?.getAttribute('cx') || '0', 10)
      return wText === '' && cx > 5000000
    })
    expect(containerAnchor).toBeDefined()
    expect(parseInt(containerAnchor.getElementsByTagNameNS(WP_NS, 'extent')[0].getAttribute('cx'), 10)).toBeLessThanOrEqual(6100000)
    expect(containerAnchor.getAttribute('behindDoc')).toBe('1')

    const colsNodes = Array.from(outDoc.getElementsByTagNameNS(W_NS, 'cols'))
    expect(colsNodes.some((c) => c.getAttributeNS(W_NS, 'num') === '1')).toBe(true)
  })

  it('resolves mixed column/margin/align anchor positions, strips leading tabs on table captions, and restores squished wide inline PNG diagrams', async () => {
    // 1x1 valid headerless mock would not parse -> create minimal valid 875x261 PNG header (signature + IHDR chunk)
    const pngBuf = Buffer.alloc(33)
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(pngBuf, 0)
    pngBuf.writeUInt32BE(13, 8)
    pngBuf.write('IHDR', 12)
    pngBuf.writeUInt32BE(875, 16)
    pngBuf.writeUInt32BE(261, 20)

    const zip = new JSZip()
    zip.file(
      '[Content_Types].xml',
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    )
    zip.file(
      'word/_rels/document.xml.rels',
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId10" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/></Relationships>'
    )
    zip.file('word/media/image1.png', pngBuf)
    zip.file(
      'word/document.xml',
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">
        <w:body>
          <w:p><w:r><w:t>1. Methodology</w:t></w:r></w:p>
          <w:p>
            <w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="251658240" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:align>left</wp:align></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="2800000" cy="1800000"/><wp:wrapNone/><wp:docPr id="1" name="Frame"/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2800000" cy="1800000"/></a:xfrm></wps:spPr><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice></mc:AlternateContent></w:r>
          </w:p>
          <w:p/>
          <w:p/>
          <w:p>
            <w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="251659264" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="margin"><wp:align>right</wp:align></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>50000</wp:posOffset></wp:positionV><wp:extent cx="1577340" cy="300000"/><wp:wrapNone/><wp:docPr id="2" name="RightBox"/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1577340" cy="300000"/></a:xfrm></wps:spPr><wps:txbx><w:txbxContent><w:p><w:r><w:t>Geometric Feature extraction</w:t></w:r></w:p></w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice></mc:AlternateContent></w:r>
          </w:p>
          <w:p><w:r><w:drawing><wp:inline><wp:extent cx="2780987" cy="1860550"/><wp:docPr id="3" name="Squished"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="rId10"/></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2780987" cy="1860550"/></a:xfrm></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>
          <w:p><w:r><w:t>Figure 2 schematic diagram</w:t></w:r></w:p>
          <w:p><w:r><w:tab/></w:r><w:r><w:tab/></w:r><w:r><w:t>Table 2 Breast cancer accuracy</w:t></w:r></w:p>
          <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Metric</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Value</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
          <w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/><w:cols w:num="2" w:space="720"/></w:sectPr>
        </w:body>
      </w:document>`
    )

    const authorBuf = await zip.generateAsync({ type: 'nodebuffer' })
    const outBuf = await renderPublicationDocx({
      sourceDocxBuffer: authorBuf,
      context: { manuscript: { id: 'm-theni-fix', submission_number: 'IJIDCR-26-00604', title: 'Author Column Alignment & Inline Aspect Test' } },
    })

    const outZip = await JSZip.loadAsync(outBuf)
    const outDocXml = await outZip.file('word/document.xml').async('string')
    const outDoc = new DOMParser().parseFromString(outDocXml, 'text/xml')
    const WP_NS = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'

    // Both anchors must now use relativeFrom="column" with explicit posOffset (no <wp:align>)
    const anchors = Array.from(outDoc.getElementsByTagNameNS(WP_NS, 'anchor'))
    const rightAnchor = anchors.find((a) => (a.textContent || '').includes('Geometric Feature extraction'))
    expect(rightAnchor).toBeDefined()
    const posH = rightAnchor.getElementsByTagNameNS(WP_NS, 'positionH')[0]
    expect(posH.getAttribute('relativeFrom')).toBe('column')
    expect(posH.getElementsByTagNameNS(WP_NS, 'align').length).toBe(0)
    expect(parseInt(posH.getElementsByTagNameNS(WP_NS, 'posOffset')[0]?.textContent || '-1', 10)).toBeGreaterThanOrEqual(0)

    // Squished inline 875x261 raster diagram is expanded cleanly to 6,100,000 EMU width preserving ~3.35:1 aspect
    const inlines = Array.from(outDoc.getElementsByTagNameNS(WP_NS, 'inline'))
    const squished = inlines.find((inl) => inl.getElementsByTagNameNS(WP_NS, 'docPr')[0]?.getAttribute('name') === 'Squished')
    expect(squished).toBeDefined()
    const ext = squished.getElementsByTagNameNS(WP_NS, 'extent')[0]
    expect(parseInt(ext.getAttribute('cx'), 10)).toBe(6100000)
    expect(parseInt(ext.getAttribute('cy'), 10)).toBe(Math.round(6100000 / (875 / 261)))

    // Leading tabs removed cleanly from single-table caption
    const capP = Array.from(outDoc.getElementsByTagNameNS(W_NS, 'p')).find((p) => (p.textContent || '').includes('Table 2 Breast cancer accuracy'))
    expect(capP).toBeDefined()
    expect(capP.getElementsByTagNameNS(W_NS, 'tab').length).toBe(0)
  })
})
