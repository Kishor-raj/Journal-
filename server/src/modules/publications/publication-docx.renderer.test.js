import { describe, it, expect } from 'vitest'
import { promises as fs } from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import JSZip from 'jszip'
import { DOMParser } from '@xmldom/xmldom'
import { PDFDocument, PDFName } from 'pdf-lib'
import {
  formatPublicationDate,
  formatAuthorsAndAffiliations,
  buildDatesLine,
  deriveCanonicalDoiUrl,
  isMatchingTitle,
  normalizeSectionMargins,
  sanitizeAndFitTables,
  renderPublicationDocx,
} from './publication-docx.renderer.js'
import { convertDocxToPdf, isConverterAvailable } from './document-converter.js'
import { stampCrossrefLinkAnnotation } from './published-manuscript.service.js'
import { stampPublishedManuscriptHeadersAndOrcid } from './published-manuscript.renderer.js'

describe('Publication DOCX Renderer (Master Template Engine)', () => {
  describe('Helper Formatting Functions', () => {
    it('formats date strings into D MMMM YYYY standard', () => {
      expect(formatPublicationDate('2026-11-13T00:00:00Z')).toBe('13 November 2026')
      expect(formatPublicationDate(null)).toBeNull()
      expect(formatPublicationDate('invalid-date')).toBeNull()
    })

    it('formats author list, superscript affiliations, and corresponding author email', () => {
      const authors = [
        { first_name: 'Jane', last_name: 'Doe', email: 'jdoe@univ.edu', department: 'CS Dept', institution: 'MIT', country: 'USA', is_corresponding: true },
        { first_name: 'John', last_name: 'Smith', email: 'jsmith@univ.edu', department: 'AI Lab', institution: 'Stanford Univ', country: 'USA', is_corresponding: false },
        { first_name: 'Alice', last_name: 'Brown', email: 'abrown@univ.edu', department: 'CS Dept', institution: 'MIT', country: 'USA', is_corresponding: false },
      ]

      const formatted = formatAuthorsAndAffiliations(authors)
      expect(formatted.authorsLine).toContain('Jane Doe¹*')
      expect(formatted.authorsLine).toContain('John Smith²')
      expect(formatted.authorsLine).toContain('Alice Brown¹') // reuses index 1 for identical affiliation
      expect(formatted.affiliationsLine).toContain('¹CS Dept, MIT, USA')
      expect(formatted.affiliationsLine).toContain('²AI Lab, Stanford Univ, USA')
      expect(formatted.correspondingLine).toBe('Corresponding Author: jdoe@univ.edu')
    })

    it('builds dates line omitting missing optional dates without fabricating data', () => {
      const allDates = buildDatesLine({
        received: '2026-01-10T00:00:00Z',
        revised: '2026-02-15T00:00:00Z',
        accepted: '2026-03-01T00:00:00Z',
      })
      expect(allDates).toBe('Received: 10 January 2026 | Revised: 15 February 2026 | Accepted: 1 March 2026')

      const noRevision = buildDatesLine({
        received: '2026-01-10T00:00:00Z',
        revised: null,
        accepted: '2026-03-01T00:00:00Z',
      })
      expect(noRevision).toBe('Received: 10 January 2026 | Accepted: 1 March 2026')
      expect(noRevision).not.toContain('Revised')

      const withPublished = buildDatesLine({
        received: '2026-01-10T00:00:00Z',
        revised: '2026-02-15T00:00:00Z',
        accepted: '2026-03-01T00:00:00Z',
        published: '2026-03-15T00:00:00Z',
      })
      expect(withPublished).toBe('Received: 10 January 2026 | Revised: 15 February 2026 | Accepted: 1 March 2026\nPublished: 15 March 2026')
    })

    it('derives canonical DOI URL and display text correctly', () => {
      const explicit = deriveCanonicalDoiUrl('10.68968/IJIDCR_00004', 'IJIDCR-26-00004', 'uuid-1')
      expect(explicit.cleanDoi).toBe('10.68968/IJIDCR_00004')
      expect(explicit.doiUrl).toBe('https://doi.org/10.68968/IJIDCR_00004')
      expect(explicit.doiText).toBe('DOI: 10.68968/IJIDCR_00004')

      const withPrefix = deriveCanonicalDoiUrl('https://doi.org/10.68968/IJIDCR_00004')
      expect(withPrefix.cleanDoi).toBe('10.68968/IJIDCR_00004')
      expect(withPrefix.doiUrl).toBe('https://doi.org/10.68968/IJIDCR_00004')

      const fallback = deriveCanonicalDoiUrl(null, 'IJIDCR-26-00005', 'uuid-2')
      expect(fallback.cleanDoi).toBe('10.68968/IJIDCR_26_00005')
      expect(fallback.doiUrl).toBe('https://doi.org/10.68968/IJIDCR_26_00005')
    })

    it('accurately matches manuscript titles while ignoring case, punctuation, and prefix', () => {
      expect(isMatchingTitle('Deep Residual Learning for Image Recognition', 'Deep Residual Learning for Image Recognition')).toBe(true)
      expect(isMatchingTitle('Title: Deep Residual Learning for Image Recognition.', 'DEEP RESIDUAL LEARNING FOR IMAGE RECOGNITION')).toBe(true)
      expect(isMatchingTitle('Different Paper Title', 'Deep Residual Learning')).toBe(false)
      expect(isMatchingTitle('', 'Title')).toBe(false)
      expect(isMatchingTitle(null, null)).toBe(false)
    })
  })

  describe('Document Generation & Open XML Integrity', () => {
    it('generates a valid DOCX package matching IJIDCR master template structure', async () => {
      const refPath = path.resolve(process.cwd(), '../docs/reference/IJIDCR -Paper Published design.docx')
      let sourceBuf
      try {
        sourceBuf = await fs.readFile(refPath)
      } catch {
        // Fallback minimal docx buffer for isolated unit test
        const zip = new JSZip()
        zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
        zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>1. Introduction\nSample body content.</w:t></w:r></w:p></w:body></w:document>')
        sourceBuf = await zip.generateAsync({ type: 'nodebuffer' })
      }

      const context = {
        manuscript: {
          id: 'test-m-1',
          submission_number: 'IJIDCR-26-00099',
          title: 'Deep Residual Learning for Image Recognition',
          abstract: 'We present a residual learning framework to ease the training of networks that are substantially deeper than those used previously.',
          keywords: ['Deep Learning', 'Residual Networks', 'Computer Vision'],
          article_type: 'Research Article',
        },
        publication: {
          volume: 2,
          issue: 2,
          publication_year: 2026,
          doi: '10.68968/IJIDCR_26099',
          doi_status: 'registered',
          doi_environment: 'production',
        },
        authors: [
          { first_name: 'Kaiming', last_name: 'He', email: 'khe@research.org', department: 'Vision Lab', institution: 'Research AI', country: 'USA', is_corresponding: true },
        ],
        dates: {
          received: '2026-01-01T00:00:00Z',
          revised: null,
          accepted: '2026-02-01T00:00:00Z',
        },
        journal: {
          name: 'International Journal of Intelligent Digital Computing Research',
          short_name: 'IJIDCR',
        },
      }

      const formattedDocx = await renderPublicationDocx({ sourceDocxBuffer: sourceBuf, context })
      expect(Buffer.isBuffer(formattedDocx)).toBe(true)
      expect(formattedDocx.length).toBeGreaterThan(10000)

      // Verify Open XML package contents
      const zip = await JSZip.loadAsync(formattedDocx)
      expect(zip.file('[Content_Types].xml')).toBeDefined()
      expect(zip.file('word/document.xml')).toBeDefined()
      expect(zip.file('word/footer1.xml')).toBeDefined()

      const docXml = await zip.file('word/document.xml').async('string')
      expect(docXml).toContain('DEEP RESIDUAL LEARNING FOR IMAGE RECOGNITION')
      expect(docXml).toContain('IJIDCR-26-00099')
      expect(docXml).toContain('10.68968/IJIDCR_26099')
      expect(docXml).toContain('Kaiming He')
      expect(docXml).toContain('Vision Lab, Research AI, USA')
      expect(docXml).toContain('We present a residual learning framework')
      expect(docXml).toContain('Deep Learning; Residual Networks; Computer Vision')

      // Verify converting to PDF succeeds
      const pdfBuf = await convertDocxToPdf(formattedDocx)
      expect(Buffer.isBuffer(pdfBuf)).toBe(true)
      expect(pdfBuf.slice(0, 5).toString('utf-8')).toMatch(/^%PDF-/)
    }, 15000)

    it('applies EB Garamond font to journal header, article type, article ID/vol/issue, paper title, and footer ASGARD', async () => {
      const refPath = path.resolve(process.cwd(), '../docs/reference/IJIDCR -Paper Published design.docx')
      let sourceBuf
      try {
        sourceBuf = await fs.readFile(refPath)
      } catch {
        const zip = new JSZip()
        zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
        zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>1. Introduction\nSample body content.</w:t></w:r></w:p></w:body></w:document>')
        sourceBuf = await zip.generateAsync({ type: 'nodebuffer' })
      }

      const context = {
        manuscript: {
          id: 'test-font-uuid',
          submission_number: 'IJIDCR-26-00100',
          title: 'Quantum Machine Learning in Cybersecurity',
          abstract: 'An investigation into quantum algorithms.',
          keywords: ['Quantum Computing', 'Cybersecurity'],
          article_type: 'Research Article',
        },
        publication: {
          volume: 2,
          issue: 3,
          publication_year: 2026,
          doi: '10.68968/IJIDCR_26100',
          doi_status: 'registered',
        },
        authors: [
          { first_name: 'David', last_name: 'Clark', email: 'dclark@oxford.edu', department: 'Cyber', institution: 'Oxford', country: 'UK', is_corresponding: true },
        ],
        dates: {
          received: '2026-02-01T00:00:00Z',
          revised: null,
          accepted: '2026-03-01T00:00:00Z',
        },
      }

      const formattedDocx = await renderPublicationDocx({ sourceDocxBuffer: sourceBuf, context })
      const zip = await JSZip.loadAsync(formattedDocx)

      // 1. fontTable.xml contains EB Garamond
      const fontTableXml = await zip.file('word/fontTable.xml').async('string')
      expect(fontTableXml).toContain('EB Garamond')

      // 2. footer1.xml contains EB Garamond, Navy blue ASGARD, and NO default/centred PAGE field
      const footerXml = await zip.file('word/footer1.xml').async('string')
      expect(footerXml).toContain('ASGARD')
      expect(footerXml).toContain('EB Garamond')
      expect(footerXml).toContain('0B1B3A')
      expect(footerXml).not.toContain('w:instr="PAGE"')
      expect(footerXml).not.toContain('<w:pgNum')
      expect(footerXml).not.toContain('<w:tab/>')

      // 3. document.xml contains EB Garamond and Navy blue (0B1B3A) with no red (C00000)
      const docXml = await zip.file('word/document.xml').async('string')
      expect(docXml).toContain('EB Garamond')
      expect(docXml).toContain('0B1B3A')
      expect(docXml).not.toContain('C00000')
      expect(docXml).toContain('QUANTUM MACHINE LEARNING IN CYBERSECURITY')
      expect(docXml).toContain('IJIDCR-26-00100')
      expect(docXml).toContain('RESEARCH ARTICLE')
      expect(docXml).toContain('INTERNATIONAL JOURNAL OF INTELLIGENT DIGITAL')
      expect(docXml).toContain('COMPUTING RESEARCH (IJIDCR)')

      // Journal Title has increased font size sz="26" (13pt, increased from sz="22") and clean 2-line split
      expect(docXml).toMatch(/<[^>]*:sz[^>]*:val="26"[\s\S]*?INTERNATIONAL JOURNAL OF INTELLIGENT DIGITAL[\s\S]*?COMPUTING RESEARCH \(IJIDCR\)/)

      // Manuscript Title has decreased font size sz="28" (14pt, decreased from 16pt / sz="32") and black color (000000)
      expect(docXml).toMatch(/<[^>]*:color[^>]*:val="000000"[\s\S]*?<[^>]*:sz[^>]*:val="28"[\s\S]*?QUANTUM MACHINE LEARNING IN CYBERSECURITY/)

      // Manuscript Title has spacing before to create clear line space between dates block and title
      expect(docXml).toMatch(/<[^>]*:spacing[^>]*:before="360"[\s\S]*?QUANTUM MACHINE LEARNING IN CYBERSECURITY/)

      // Dates shape has posOffset="0" (no negative left margin shift)
      expect(docXml).not.toContain('<wp:posOffset>-102870</wp:posOffset>')
      expect(docXml).not.toContain('margin-left:-8.1pt')

      // 4. Global font: all runs in document.xml have EB Garamond
      const fontsInDoc = [...new Set([...docXml.matchAll(/w:ascii="([^"]+)"/g)].map((m) => m[1]))]
      expect(fontsInDoc).toEqual(['EB Garamond'])
      const fontsInFooter = [...new Set([...footerXml.matchAll(/w:ascii="([^"]+)"/g)].map((m) => m[1]))]
      expect(fontsInFooter).toEqual(['EB Garamond'])
    })

    it('displays DOI on published document even when doi_status is reserved or doi is omitted', async () => {
      const refPath = path.resolve(process.cwd(), '../docs/reference/IJIDCR -Paper Published design.docx')
      let sourceBuf
      try {
        sourceBuf = await fs.readFile(refPath)
      } catch {
        const zip = new JSZip()
        zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
        zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>1. Introduction\nSample body content.</w:t></w:r></w:p></w:body></w:document>')
        sourceBuf = await zip.generateAsync({ type: 'nodebuffer' })
      }

      // 1. Reserved DOI status should always be displayed
      const contextReserved = {
        manuscript: {
          id: 'test-reserved-uuid',
          submission_number: 'IJIDCR-26-00101',
          title: 'Graph Neural Networks in Drug Discovery',
          article_type: 'Research Article',
        },
        publication: {
          volume: 1,
          issue: 1,
          publication_year: 2026,
          doi: '10.68968/IJIDCR_26101',
          doi_status: 'reserved',
        },
        authors: [
          { first_name: 'Sarah', last_name: 'Connor', email: 'sconnor@tech.org', is_corresponding: true },
        ],
        dates: { received: '2026-01-01', accepted: '2026-02-01' },
      }

      const docxReserved = await renderPublicationDocx({ sourceDocxBuffer: sourceBuf, context: contextReserved })
      const zipReserved = await JSZip.loadAsync(docxReserved)
      const docXmlReserved = await zipReserved.file('word/document.xml').async('string')
      expect(docXmlReserved).toContain('DOI: 10.68968/IJIDCR_26101')

      // 2. Omitted publication.doi falls back to canonical submission_number DOI
      const contextOmitted = {
        manuscript: {
          id: 'test-omitted-uuid',
          submission_number: 'IJIDCR-26-00102',
          title: 'Autonomous Systems in Urban Transit',
          article_type: 'Research Article',
        },
        publication: {
          volume: 1,
          issue: 1,
          publication_year: 2026,
        },
        authors: [
          { first_name: 'Alex', last_name: 'Murphy', email: 'amurphy@metro.org', is_corresponding: true },
        ],
        dates: { received: '2026-01-01', accepted: '2026-02-01' },
      }

      const docxOmitted = await renderPublicationDocx({ sourceDocxBuffer: sourceBuf, context: contextOmitted })
      const zipOmitted = await JSZip.loadAsync(docxOmitted)
      const docXmlOmitted = await zipOmitted.file('word/document.xml').async('string')
      expect(docXmlOmitted).toContain('DOI: 10.68968/IJIDCR_26_00102')
    })

    it('removes legacy Crossref badge from DOCX so it does not render behind the new Crossref logo', async () => {
      const refPath = path.resolve(process.cwd(), '../docs/reference/IJIDCR -Paper Published design.docx')
      let sourceBuf
      try {
        sourceBuf = await fs.readFile(refPath)
      } catch {
        const zip = new JSZip()
        zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
        zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>1. Introduction\nSample body content.</w:t></w:r></w:p></w:body></w:document>')
        sourceBuf = await zip.generateAsync({ type: 'nodebuffer' })
      }

      const context = {
        manuscript: {
          id: 'test-crossref-pos-uuid',
          submission_number: 'IJIDCR-26-00103',
          title: 'AN EXPERIMENTAL INVESTIGATION OF HIGHLY SCALABLE DEEP LEARNING ARCHITECTURES FOR REAL TIME MULTIMODAL SENTIMENT ANALYSIS IN LARGE SCALE STREAMING PLATFORMS',
          article_type: 'Research Article',
        },
        publication: {
          volume: 2,
          issue: 1,
          publication_year: 2026,
          doi: '10.68968/IJIDCR_26103',
          doi_status: 'reserved',
        },
        authors: [
          { first_name: 'Elena', last_name: 'Rostova', email: 'erostova@uni.edu', is_corresponding: true },
        ],
        dates: { received: '2026-01-01', accepted: '2026-02-01' },
      }

      const formattedDocx = await renderPublicationDocx({ sourceDocxBuffer: sourceBuf, context })
      const zip = await JSZip.loadAsync(formattedDocx)
      const docXml = await zip.file('word/document.xml').async('string')

      // Verify legacy Crossref badge text and shapes are completely removed from DOCX
      expect(docXml).not.toContain('for updates')

      // Verify converting to PDF and stamping Crossref generates interactive DOI link annotations with zero errors
      const rawPdfBuf = await convertDocxToPdf(formattedDocx)
      expect(Buffer.isBuffer(rawPdfBuf)).toBe(true)
      expect(rawPdfBuf.slice(0, 5).toString('utf-8')).toMatch(/^%PDF-/)

      const stampedPdfBuf = await stampCrossrefLinkAnnotation(rawPdfBuf, 'https://doi.org/10.68968/IJIDCR_26103')
      const pdfDoc = await PDFDocument.load(stampedPdfBuf)
      const p1 = pdfDoc.getPages()[0]
      const annots = p1.node.Annots()
      expect(annots ? annots.size() : 0).toBeGreaterThanOrEqual(1)
      let foundDoiLink = false
      for (let i = 0; i < (annots ? annots.size() : 0); i++) {
        const annot = pdfDoc.context.lookup(annots.get(i))
        const uri = annot.get(PDFName.of('A'))?.get(PDFName.of('URI'))?.value
        if (uri && uri.includes('10.68968/IJIDCR_26103')) {
          foundDoiLink = true
          break
        }
      }
      expect(foundDoiLink).toBe(true)
    }, 15000)

    it('renders Received and Accepted dates inside the date box in the published document', async () => {
      const refPath = path.resolve(process.cwd(), '../docs/reference/IJIDCR -Paper Published design.docx')
      let sourceBuf
      try {
        sourceBuf = await fs.readFile(refPath)
      } catch {
        const zip = new JSZip()
        zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
        zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>1. Introduction\nSample body content.</w:t></w:r></w:p></w:body></w:document>')
        sourceBuf = await zip.generateAsync({ type: 'nodebuffer' })
      }

      const context = {
        manuscript: {
          id: 'test-dates-uuid',
          submission_number: 'IJIDCR-26-00104',
          title: 'Federated Learning for Privacy-Preserving Healthcare Informatics',
          article_type: 'Research Article',
        },
        publication: {
          volume: 2,
          issue: 2,
          publication_year: 2026,
          doi: '10.68968/IJIDCR_26104',
          doi_status: 'reserved',
        },
        authors: [
          { first_name: 'Alan', last_name: 'Turing', email: 'aturing@cam.ac.uk', is_corresponding: true },
        ],
        dates: {
          received: '2026-01-15T00:00:00Z',
          revised: '2026-02-10T00:00:00Z',
          accepted: '2026-02-28T00:00:00Z',
          published: '2026-03-05T00:00:00Z',
        },
      }

      const formattedDocx = await renderPublicationDocx({ sourceDocxBuffer: sourceBuf, context })
      const zip = await JSZip.loadAsync(formattedDocx)
      const docXml = await zip.file('word/document.xml').async('string')

      expect(docXml).toContain('Received: 15 January 2026')
      expect(docXml).toContain('Revised: 10 February 2026')
      expect(docXml).toContain('Accepted: 28 February 2026')
      expect(docXml).toContain('Published: 5 March 2026')

      // Published date is formatted on the second line using a line break
      expect(docXml).toMatch(/<[^>]*:br[^>]*><[^>]*:t[^>]*>Published: 5 March 2026/)

      // Dates shape has posOffset="0" (no negative left margin shift)
      expect(docXml).not.toContain('<wp:posOffset>-102870</wp:posOffset>')
      expect(docXml).not.toContain('margin-left:-8.1pt')

      // 4. Global font: all runs in document.xml have EB Garamond
      const fontsInDoc = [...new Set([...docXml.matchAll(/w:ascii="([^"]+)"/g)].map((m) => m[1]))]
      expect(fontsInDoc).toEqual(['EB Garamond'])

      // White rectangle box and outline must be removed
      expect(docXml).toContain('noFill')
      expect(docXml).not.toContain('<a:solidFill><a:schemeClr val="bg1"/></a:solidFill>')
      expect(docXml).not.toContain('fillcolor="white [3212]"')

      const pdfBuf = await convertDocxToPdf(formattedDocx)
      expect(Buffer.isBuffer(pdfBuf)).toBe(true)
      expect(pdfBuf.slice(0, 5).toString('utf-8')).toMatch(/^%PDF-/)
    }, 15000)

    it('ensures author document title and front-matter are not duplicated into the article body', async () => {
      // Author document that contains title, authors, abstract, and introduction
      const zip = new JSZip()
      zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
      zip.file('word/document.xml', `
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p><w:r><w:t>Deep Residual Learning for Image Recognition</w:t></w:r></w:p>
            <w:p><w:r><w:t>Kaiming He, Xiangyu Zhang</w:t></w:r></w:p>
            <w:p><w:r><w:t>Microsoft Research</w:t></w:r></w:p>
            <w:p><w:r><w:t>Abstract</w:t></w:r></w:p>
            <w:p><w:r><w:t>We present a residual learning framework to ease the training of networks.</w:t></w:r></w:p>
            <w:p><w:r><w:t>Keywords: Deep Learning; ResNet</w:t></w:r></w:p>
            <w:p><w:r><w:t>1. Introduction</w:t></w:r></w:p>
            <w:p><w:r><w:t>Deeper neural networks are more difficult to train.</w:t></w:r></w:p>
          </w:body>
        </w:document>
      `)
      const authorDocxBuf = await zip.generateAsync({ type: 'nodebuffer' })

      const context = {
        manuscript: {
          id: 'test-single-title-id',
          submission_number: 'IJIDCR-26-00105',
          title: 'Deep Residual Learning for Image Recognition',
          abstract: 'We present a residual learning framework to ease the training of networks.',
          keywords: ['Deep Learning', 'ResNet'],
          article_type: 'Research Article',
        },
        publication: {
          volume: 2,
          issue: 2,
          publication_year: 2026,
        },
      }

      const formattedDocx = await renderPublicationDocx({ sourceDocxBuffer: authorDocxBuf, context })
      const outZip = await JSZip.loadAsync(formattedDocx)
      const docXml = await outZip.file('word/document.xml').async('string')

      // Title must appear only once (in the template title header, NOT duplicated in body)
      const allTitleOccurrences = docXml.match(/Deep Residual Learning for Image Recognition/gi) || []
      expect(allTitleOccurrences.length).toBe(1)
      expect(docXml).toContain('1. Introduction')
      expect(docXml).toContain('Deeper neural networks are more difficult to train.')

      // Verify converting to PDF succeeds
      const pdfBuf = await convertDocxToPdf(formattedDocx)
      expect(Buffer.isBuffer(pdfBuf)).toBe(true)
      expect(pdfBuf.slice(0, 5).toString('utf-8')).toMatch(/^%PDF-/)
    }, 15000)

    it('normalizes section top margins to >= 720 to prevent inner content from appearing in header part', async () => {
      const zip = new JSZip()
      zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
      zip.file('word/document.xml', `
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p><w:r><w:t>1. Introduction</w:t></w:r></w:p>
            <w:p><w:r><w:t>This is body text on subsequent pages.</w:t></w:r></w:p>
          </w:body>
        </w:document>
      `)
      const authorDocxBuf = await zip.generateAsync({ type: 'nodebuffer' })

      const context = {
        manuscript: {
          id: 'test-margin-id',
          submission_number: 'IJIDCR-26-00106',
          title: 'Section Margin Normalization Test',
          abstract: 'Testing section margin normalization in rendered publication documents.',
        },
      }

      const formattedDocx = await renderPublicationDocx({ sourceDocxBuffer: authorDocxBuf, context })
      const outZip = await JSZip.loadAsync(formattedDocx)
      const docXml = await outZip.file('word/document.xml').async('string')

      // All pgMar top attributes must be >= 720 (no top="0")
      const topMatches = Array.from(docXml.matchAll(/(?:w:|ns0:)?top="([^"]*)"/g))
      expect(topMatches.length).toBeGreaterThan(0)
      for (const match of topMatches) {
        const topVal = parseInt(match[1], 10)
        expect(topVal).toBeGreaterThanOrEqual(720)
      }
    }, 15000)

    it('renders Subject/Category field (e.g. Original Research or Review Article) at the top of the published document', async () => {
      const zip = new JSZip()
      zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
      zip.file('word/document.xml', `
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p><w:r><w:t>1. Introduction</w:t></w:r></w:p>
          </w:body>
        </w:document>
      `)
      const authorDocxBuf = await zip.generateAsync({ type: 'nodebuffer' })

      // 1. Tests mapping category_name (e.g. 'Original Research')
      const context1 = {
        manuscript: {
          id: 'test-subject-cat-1',
          submission_number: 'IJIDCR-26-00107',
          title: 'Federated Anomaly Detection Systems',
          category_name: 'Original Research',
          article_type: 'Cybersecurity',
        },
      }

      const docx1 = await renderPublicationDocx({ sourceDocxBuffer: authorDocxBuf, context: context1 })
      const outZip1 = await JSZip.loadAsync(docx1)
      const xml1 = await outZip1.file('word/document.xml').async('string')
      expect(xml1).toContain('ORIGINAL RESEARCH')

      // 2. Tests mapping category_name (e.g. 'Review Article')
      const context2 = {
        manuscript: {
          id: 'test-subject-cat-2',
          submission_number: 'IJIDCR-26-00108',
          title: 'A Survey on Deep Learning for Healthcare',
          category_name: 'Review Article',
          article_type: 'Healthcare Informatics',
        },
      }

      const docx2 = await renderPublicationDocx({ sourceDocxBuffer: authorDocxBuf, context: context2 })
      const outZip2 = await JSZip.loadAsync(docx2)
      const xml2 = await outZip2.file('word/document.xml').async('string')
      expect(xml2).toContain('REVIEW ARTICLE')
    }, 15000)

    it('sanitizes tables to prevent bleeding outside left side margin (removes tblpPr, fixes negative tblInd, constrains width)', async () => {
      // Author document containing a wide table with floating positioning and negative indent
      const zip = new JSZip()
      zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
      zip.file('word/document.xml', `
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p><w:r><w:t>1. Introduction</w:t></w:r></w:p>
            <w:tbl>
              <w:tblPr>
                <w:tblpPr w:leftFromText="180" w:rightFromText="180" w:vertAnchor="text" w:horzAnchor="page" w:tblpX="-1200" w:tblpY="1500"/>
                <w:tblW w:w="10500" w:type="dxa"/>
                <w:jc w:val="center"/>
                <w:tblInd w:w="-720" w:type="dxa"/>
              </w:tblPr>
              <w:tblGrid>
                <w:gridCol w:w="2100"/>
                <w:gridCol w:w="2100"/>
                <w:gridCol w:w="2100"/>
                <w:gridCol w:w="2100"/>
                <w:gridCol w:w="2100"/>
              </w:tblGrid>
              <w:tr>
                <w:tc><w:tcPr><w:tcW w:w="2100" w:type="dxa"/><w:noWrap/></w:tcPr><w:p><w:r><w:t>Method</w:t></w:r></w:p></w:tc>
                <w:tc><w:tcPr><w:tcW w:w="2100" w:type="dxa"/><w:noWrap/></w:tcPr><w:p><w:r><w:t>Metric 1</w:t></w:r></w:p></w:tc>
                <w:tc><w:tcPr><w:tcW w:w="2100" w:type="dxa"/><w:noWrap/></w:tcPr><w:p><w:r><w:t>Metric 2</w:t></w:r></w:p></w:tc>
                <w:tc><w:tcPr><w:tcW w:w="2100" w:type="dxa"/><w:noWrap/></w:tcPr><w:p><w:r><w:t>Metric 3</w:t></w:r></w:p></w:tc>
                <w:tc><w:tcPr><w:tcW w:w="2100" w:type="dxa"/><w:noWrap/></w:tcPr><w:p><w:r><w:t>Metric 4</w:t></w:r></w:p></w:tc>
              </w:tr>
            </w:tbl>
          </w:body>
        </w:document>
      `)
      const authorDocxBuf = await zip.generateAsync({ type: 'nodebuffer' })

      const context = {
        manuscript: {
          id: 'test-table-sanitization',
          submission_number: 'IJIDCR-26-00109',
          title: 'Table Boundary Protection Test',
          category_name: 'Original Research',
        },
      }

      const formattedDocx = await renderPublicationDocx({ sourceDocxBuffer: authorDocxBuf, context })
      const outZip = await JSZip.loadAsync(formattedDocx)
      const docXml = await outZip.file('word/document.xml').async('string')

      // 1. Floating positioning (tblpPr) must be completely removed
      expect(docXml).not.toContain('<w:tblpPr')
      expect(docXml).not.toContain('tblpX')

      // 2. Negative table indent must be neutralized to 0 (no negative w)
      const tblIndMatches = Array.from(docXml.matchAll(/<w:tblInd[^>]*w="([^"]*)"/g))
      for (const m of tblIndMatches) {
        expect(parseInt(m[1], 10)).toBeGreaterThanOrEqual(0)
      }

      // 3. Table alignment must be set to left to prevent center-expansion outside left margin
      expect(docXml).toContain('<w:jc w:val="left"/>')

      // 4. Table width must not exceed single column max (4950 dxa)
      const tblWMatches = Array.from(docXml.matchAll(/<w:tblW[^>]*w="([^"]*)"[^>]*w:type="dxa"/g))
      for (const m of tblWMatches) {
        expect(parseInt(m[1], 10)).toBeLessThanOrEqual(4950)
      }

      // 5. Converting to PDF succeeds cleanly
      const pdfBuf = await convertDocxToPdf(formattedDocx)
      expect(Buffer.isBuffer(pdfBuf)).toBe(true)
      expect(pdfBuf.slice(0, 5).toString('utf-8')).toMatch(/^%PDF-/)
    }, 15000)

    it('sanitizes author document breaks to eliminate empty column spaces in two-column published layout', async () => {
      // Author document with manual column breaks, page breaks, embedded sectPr, and trailing empty paragraphs
      const zip = new JSZip()
      zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
      zip.file('word/document.xml', `
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p><w:r><w:t>1. Introduction</w:t></w:r></w:p>
            <w:p><w:r><w:t>First section content paragraph.</w:t><w:br w:type="column"/></w:r></w:p>
            <w:p><w:pPr><w:pageBreakBefore/><w:sectPr><w:type w:val="nextPage"/></w:sectPr></w:pPr><w:r><w:t>Second section paragraph.</w:t><w:br w:type="page"/></w:r></w:p>
            <w:p><w:r><w:t>Third section paragraph.</w:t></w:r></w:p>
            <w:p><w:r><w:t></w:t></w:r></w:p>
            <w:p><w:pPr><w:spacing w:line="400"/></w:pPr></w:p>
          </w:body>
        </w:document>
      `)
      const authorDocxBuf = await zip.generateAsync({ type: 'nodebuffer' })

      const context = {
        manuscript: {
          id: 'test-empty-column-sanitization',
          submission_number: 'IJIDCR-26-00110',
          title: 'Empty Column Space Prevention Test',
          category_name: 'Research Article',
        },
      }

      const formattedDocx = await renderPublicationDocx({ sourceDocxBuffer: authorDocxBuf, context })
      const outZip = await JSZip.loadAsync(formattedDocx)
      const docXml = await outZip.file('word/document.xml').async('string')

      // Body content should not have stray manual column breaks or page breaks from author
      expect(docXml).toContain('First section content paragraph.')
      expect(docXml).toContain('Second section paragraph.')
      expect(docXml).toContain('Third section paragraph.')

      // Author's embedded sectPr must be stripped
      expect(docXml).not.toContain('<w:type w:val="nextPage"/>')

      // Author's pageBreakBefore must be stripped
      expect(docXml).not.toContain('<w:pageBreakBefore/>')

      // Column break exists before ABSTRACT to prevent Section 2 sidebar collapse
      expect(docXml).toMatch(/<[^>]*:br[^>]*:type="column"[^>]*>.*?:t>ABSTRACT/)

      // Footer retains ASGARD without default PAGE field or tab stops
      const footerXml = await outZip.file('word/footer1.xml').async('string')
      expect(footerXml).toContain('ASGARD')
      expect(footerXml).not.toContain('w:instr="PAGE"')
      expect(footerXml).not.toContain('<w:tab/>')
    }, 15000)

    it('keeps Article ID and Vol/Issue left-aligned in header without Volume Pagination across unassigned, short/long IDs, and assigned ranges 1–5, 125–132, 1000–1015', async () => {
      const refPath = path.resolve(process.cwd(), '../docs/reference/IJIDCR -Paper Published design.docx')
      const refDocx = await fs.readFile(refPath)

      const baseContext = (overrides = {}) => ({
        manuscript: {
          id: '11111111-1111-1111-1111-111111111111',
          submission_number: overrides.submission_number || 'IJIDCR-26-00001',
          title: 'Metadata Row Positioning Verification',
          abstract: 'Testing compact left-aligned metadata row.',
          keywords: ['Academic'],
          article_type: 'Research Article',
        },
        publication: {
          volume: overrides.volume ?? 1,
          issue: overrides.issue ?? 1,
          publication_year: 2026,
          doi: '10.68968/IJIDCR_26001',
          ...(overrides.start ? { volume_start_page: overrides.start, volume_end_page: overrides.end } : {}),
        },
        authors: [{ first_name: 'A.', last_name: 'Kumar', email: 'a@uni.edu', is_corresponding: true }],
        dates: { received: '2026-01-10', accepted: '2026-02-15', published: '2026-03-01' },
        journal: { short_name: 'IJIDCR' },
      })

      // 1. Unassigned case leaves row without Volume Pagination
      const unassignedDocx = await renderPublicationDocx({ sourceDocxBuffer: refDocx, context: baseContext() })
      const unassignedZip = await JSZip.loadAsync(unassignedDocx)
      const unassignedXml = await unassignedZip.file('word/document.xml').async('string')
      expect(unassignedXml).toContain('Article ID: IJIDCR-26-00001')
      expect(unassignedXml).not.toContain('Volume Pagination')

      if (!isConverterAvailable()) {
        return
      }

      const unassignedPdf = await convertDocxToPdf(unassignedDocx, { originalExtension: 'docx' })
      const unassignedP1Text = execFileSync('pdftotext', ['-f', '1', '-l', '1', '-', '-'], {
        input: unassignedPdf,
        encoding: 'utf-8',
        stdio: ['pipe', 'pipe', 'ignore'],
      })
      expect(unassignedP1Text).toContain('Article ID: IJIDCR-26-00001')
      expect(unassignedP1Text).toContain('Vol. 1, Issue 1 (2026)')
      expect(unassignedP1Text).not.toContain('Volume Pagination')

      // 2. Assigned variants: short/long IDs, different volumes/issues, and ranges 1–5, 125–132, 1000–1015
      const variants = [
        { submission_number: 'IJIDCR-26-01', volume: 1, issue: 1, start: 1, end: 5 },
        { submission_number: 'IJIDCR-26-00001', volume: 3, issue: 2, start: 125, end: 132 },
        { submission_number: 'IJIDCR-2026-0001234', volume: 12, issue: 10, start: 1000, end: 1015 },
      ]

      for (const v of variants) {
        const ctx = baseContext(v)
        const docx = await renderPublicationDocx({ sourceDocxBuffer: refDocx, context: ctx })
        let pdfBuf = await convertDocxToPdf(docx, { originalExtension: 'docx' })
        pdfBuf = await stampPublishedManuscriptHeadersAndOrcid({
          pdfBuffer: pdfBuf,
          authors: ctx.authors,
          journal: ctx.journal,
          manuscript: ctx.manuscript,
          publication: ctx.publication,
        })
        pdfBuf = await stampCrossrefLinkAnnotation(pdfBuf, 'https://doi.org/10.68968/IJIDCR_26001')

        const bboxXml = execFileSync('pdftotext', ['-bbox', '-l', '1', '-', '-'], {
          input: pdfBuf,
          encoding: 'utf-8',
          stdio: ['pipe', 'pipe', 'ignore'],
        })
        const dom = new DOMParser().parseFromString(bboxXml, 'text/xml')
        const words = Array.from(dom.getElementsByTagName('word')).map((w) => ({
          text: w.textContent || '',
          xMin: parseFloat(w.getAttribute('xMin')),
          xMax: parseFloat(w.getAttribute('xMax')),
          yMin: parseFloat(w.getAttribute('yMin')),
        }))

        const articleWord = words.find((w) => w.text === 'Article')
        const idWord = words.find((w) => w.text === v.submission_number)
        const volWord = words.find((w) => w.text === 'Vol.')
        const yearWord = words.find((w) => w.text === '(2026)')

        expect(articleWord).toBeDefined()
        expect(idWord).toBeDefined()
        expect(volWord).toBeDefined()
        expect(yearWord).toBeDefined()

        expect(Math.abs(volWord.yMin - articleWord.yMin)).toBeLessThan(2)
        expect(Math.abs(yearWord.yMin - articleWord.yMin)).toBeLessThan(2)
        expect(volWord.xMin).toBeGreaterThan(idWord.xMax)
        expect(yearWord.xMax).toBeLessThan(470)

        const p1Text = execFileSync('pdftotext', ['-f', '1', '-l', '1', '-', '-'], {
          input: pdfBuf,
          encoding: 'utf-8',
          stdio: ['pipe', 'pipe', 'ignore'],
        })
        expect(p1Text).toContain(`Article ID: ${v.submission_number}`)
        expect(p1Text).toContain(`Vol. ${v.volume}, Issue ${v.issue} (2026)`)
        expect(p1Text).not.toContain('Volume Pagination')
        expect(p1Text).toContain(`Page ${v.start} of ${v.end}`)

        const p2Text = execFileSync('pdftotext', ['-f', '2', '-l', '2', '-', '-'], {
          input: pdfBuf,
          encoding: 'utf-8',
          stdio: ['pipe', 'pipe', 'ignore'],
        })
        expect(p2Text).not.toContain('Volume Pagination')
        expect(p2Text).toContain(`Page ${v.start + 1} of ${v.end}`)
      }
    }, 60000)

    it('removes bottom-centre page number completely and renders bottom-right Page X of Y only when volume pagination is assigned', async () => {
      const refPath = path.resolve(process.cwd(), '../docs/reference/IJIDCR -Paper Published design.docx')
      const refDocx = await fs.readFile(refPath)

      const makeCtx = (publicationOverrides = {}) => ({
        manuscript: {
          id: '22222222-2222-2222-2222-222222222222',
          submission_number: 'IJIDCR-26-00999',
          title: 'Conditional Volume Pagination Footer Verification',
          abstract: 'Verifies conditional bottom-right footer without centered pagination.',
          article_type: 'Research Article',
        },
        publication: {
          volume: 4,
          issue: 1,
          publication_year: 2026,
          doi: '10.68968/IJIDCR_26999',
          ...publicationOverrides,
        },
        authors: [{ first_name: 'Alice', last_name: 'Tester', email: 'a@uni.edu', is_corresponding: true }],
      })

      const getFooterWords = (pdfBuf) => {
        const bboxXml = execFileSync('pdftotext', ['-bbox', '-', '-'], {
          input: pdfBuf,
          encoding: 'utf-8',
          stdio: ['pipe', 'pipe', 'ignore'],
        })
        const dom = new DOMParser().parseFromString(bboxXml, 'text/xml')
        return Array.from(dom.getElementsByTagName('page')).map((pageEl) => {
          const pw = parseFloat(pageEl.getAttribute('width')) || 595.28
          const ph = parseFloat(pageEl.getAttribute('height')) || 841.89
          return {
            pw,
            words: Array.from(pageEl.getElementsByTagName('word'))
              .map((w) => ({
                text: (w.textContent || '').trim(),
                xMin: parseFloat(w.getAttribute('xMin')),
                xMax: parseFloat(w.getAttribute('xMax')),
                yMin: parseFloat(w.getAttribute('yMin')),
              }))
              .filter((w) => w.text && w.yMin > ph - 45),
          }
        })
      }

      // 1. Before volume publication: bottom-centre empty AND bottom-right empty
      const unassignedDocx = await renderPublicationDocx({ sourceDocxBuffer: refDocx, context: makeCtx() })
      let unassignedPdf = await convertDocxToPdf(unassignedDocx, { originalExtension: 'docx' })
      unassignedPdf = await stampPublishedManuscriptHeadersAndOrcid({
        pdfBuffer: unassignedPdf,
        ...makeCtx(),
        journal: { short_name: 'IJIDCR' },
      })
      const unassignedPages = getFooterWords(unassignedPdf)
      expect(unassignedPages.length).toBeGreaterThanOrEqual(2)
      for (const p of unassignedPages) {
        expect(p.words.some((w) => w.text === 'ASGARD')).toBe(true)
        const centeredOrRightNumbers = p.words.filter((w) => w.xMin > p.pw * 0.35 && /^(page|\d+|of)$/i.test(w.text))
        expect(centeredOrRightNumbers).toEqual([])
      }

      // 2. After volume publication (e.g. 4–6): bottom-centre empty AND bottom-right displays Page X of Y
      const totalPages = unassignedPages.length
      const startPage = 4
      const endPage = startPage + totalPages - 1
      const assignedDocx = await renderPublicationDocx({
        sourceDocxBuffer: refDocx,
        context: makeCtx({ volume_start_page: startPage, volume_end_page: endPage }),
      })
      let assignedPdf = await convertDocxToPdf(assignedDocx, { originalExtension: 'docx' })
      assignedPdf = await stampPublishedManuscriptHeadersAndOrcid({
        pdfBuffer: assignedPdf,
        ...makeCtx({ volume_start_page: startPage, volume_end_page: endPage }),
        journal: { short_name: 'IJIDCR' },
      })
      const assignedPages = getFooterWords(assignedPdf)
      expect(assignedPages.length).toBe(totalPages)
      assignedPages.forEach((p, idx) => {
        const centeredNumbers = p.words.filter((w) => w.xMin >= p.pw * 0.35 && w.xMin <= p.pw * 0.65 && /^\d+$/.test(w.text))
        expect(centeredNumbers).toEqual([])

        const rightText = p.words
          .filter((w) => w.xMin > p.pw * 0.6)
          .map((w) => w.text)
          .join(' ')
        expect(rightText).toBe(`Page ${startPage + idx} of ${endPage}`)
        expect(rightText).not.toContain('in Volume')
      })
    }, 30000)
  })
})
