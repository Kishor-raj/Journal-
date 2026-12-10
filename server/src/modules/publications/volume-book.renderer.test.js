import { describe, it, expect } from 'vitest'
import { execFileSync } from 'child_process'
import { PDFDocument, PDFName, PDFString } from 'pdf-lib'
import { renderBrandedManuscriptPdf } from './published-manuscript.renderer.js'
import { stampCrossrefLinkAnnotation } from './published-manuscript.service.js'
import { renderVolumeBookPdf } from './volume-book.renderer.js'
import { calculateVolumePagination, EN_DASH } from './volume-pagination.utils.js'

function extractTextWithPdftotext(pdfBuffer, page = null) {
  const args = page ? ['-f', String(page), '-l', String(page), '-', '-'] : ['-', '-']
  return execFileSync('pdftotext', args, {
    input: pdfBuffer,
    encoding: 'utf-8',
    stdio: ['pipe', 'pipe', 'ignore'],
  })
}

async function createMinimalBrandedArticle({
  submissionNumber,
  title,
  pageCount,
  doi,
  orcid = null,
  volumeStartPage = null,
  volumeEndPage = null,
}) {
  const srcDoc = await PDFDocument.create()
  for (let i = 0; i < pageCount; i++) {
    const p = srcDoc.addPage([595.28, 841.89])
    p.drawText(`${title} — Body Page ${i + 1}`, { x: 60, y: 550, size: 12 })
    if (i === 0) {
      p.drawText('Correspondence', { x: 57.7, y: 600, size: 10 })
      p.drawText('A. Author', { x: 57.7, y: 580, size: 10 })
    }
  }
  const srcBytes = Buffer.from(await srcDoc.save())

  let branded = await renderBrandedManuscriptPdf({
    pdfBuffer: srcBytes,
    journal: {
      name: 'INTERNATIONAL JOURNAL OF INTELLIGENT DIGITAL COMPUTING RESEARCH (IJIDCR)',
      short_name: 'IJIDCR',
      publisher_name: 'ASGARD INTERNATIONAL RESEARCH PUBLICATION',
      issn_online: '2980-4821',
      website_url: 'https://ijidcr-asgard.in/',
    },
    manuscript: {
      submission_number: submissionNumber,
      title,
    },
    publication: {
      volume: 1,
      issue: 1,
      publication_year: 2026,
      doi,
      volume_start_page: volumeStartPage,
      volume_end_page: volumeEndPage,
    },
    certificateNumber: `CERT-${submissionNumber}`,
    authors: [
      {
        first_name: 'A.',
        last_name: 'Author',
        orcid_id: orcid,
      },
    ],
  })

  branded = await stampCrossrefLinkAnnotation(branded, `https://doi.org/${doi}`)
  return branded
}

describe('Individual PDF Volume Pagination & Combined Volume Book Rendering', () => {
  it('omits all page numbers when unassigned, and renders bottom-right Page X of Y when assigned in a published volume', async () => {
    const unassignedPdf = await createMinimalBrandedArticle({
      submissionNumber: 'IJIDCR-26-00010',
      title: 'Unassigned Article',
      pageCount: 2,
      doi: '10.68968/IJIDCR_26010',
    })
    const unassignedP1 = extractTextWithPdftotext(unassignedPdf, 1)
    const unassignedP2 = extractTextWithPdftotext(unassignedPdf, 2)
    expect(unassignedP1).toContain('Vol. 1, Issue 1 (2026)')
    expect(unassignedP1).not.toContain('Volume Pagination')
    expect(unassignedP1).not.toMatch(/Page\s+\d+\s+of\s+\d+/)
    expect(unassignedP2).not.toMatch(/Page\s+\d+\s+of\s+\d+/)

    const assignedPdf = await createMinimalBrandedArticle({
      submissionNumber: 'IJIDCR-26-00010',
      title: 'Assigned Article',
      pageCount: 3,
      doi: '10.68968/IJIDCR_26010',
      volumeStartPage: 4,
      volumeEndPage: 6,
    })
    const assignedP1 = extractTextWithPdftotext(assignedPdf, 1)
    const assignedP2 = extractTextWithPdftotext(assignedPdf, 2)
    const assignedP3 = extractTextWithPdftotext(assignedPdf, 3)
    expect(assignedP1).not.toContain('Volume Pagination')
    expect(assignedP1).toContain('Vol. 1, Issue 1 (2026)')
    expect(assignedP1).toContain('Page 4 of 6')
    expect(assignedP1).not.toContain('in Volume')
    expect(assignedP2).not.toContain('Volume Pagination')
    expect(assignedP2).toContain('Page 5 of 6')
    expect(assignedP3).toContain('Page 6 of 6')
  }, 20000)

  it('calculates progressive volume footers across articles of 2, 3, 4, and 5 pages', async () => {
    const lengths = [2, 3, 4, 5]
    const pagination = calculateVolumePagination(
      lengths.map((len, i) => ({
        manuscript_id: `ms-${len}`,
        publication_id: `pub-${len}`,
        issue: 1,
        publication_year: 2026,
        volume: 2,
        actualPdfPageCount: len,
        submission_number: `IJIDCR-26-0002${i + 1}`,
      })),
      { publication_year: 2026, volume: 2 }
    )
    expect(pagination.items.map((it) => [it.start_page, it.end_page])).toEqual([
      [1, 2],
      [3, 5],
      [6, 9],
      [10, 14],
    ])

    for (const item of pagination.items) {
      const pdfBuf = await createMinimalBrandedArticle({
        submissionNumber: item.submission_number,
        title: `Variable Length ${item.page_count}`,
        pageCount: item.page_count,
        doi: `10.68968/${item.submission_number}`,
        volumeStartPage: item.start_page,
        volumeEndPage: item.end_page,
      })
      for (let pIdx = 0; pIdx < item.page_count; pIdx++) {
        const pageTxt = extractTextWithPdftotext(pdfBuf, pIdx + 1)
        expect(pageTxt).toContain(`Page ${item.start_page + pIdx} of ${item.end_page}`)
        expect(pageTxt).not.toContain('in Volume')
      }
    }
  }, 20000)

  it('merges variable-page articles, builds multi-page TOC, preserves DOI/ORCID links, and replaces local footers', async () => {
    const pdf1 = await createMinimalBrandedArticle({
      submissionNumber: 'IJIDCR-26-00001',
      title: 'Paper One: Multi-Agent Neural Synthesis with Very Long Title Wrapping Check Across Lines',
      pageCount: 2,
      doi: '10.68968/IJIDCR_26001',
      orcid: '0000-0002-1825-0097',
      volumeStartPage: 1,
      volumeEndPage: 2,
    })
    const pdf2 = await createMinimalBrandedArticle({
      submissionNumber: 'IJIDCR-26-00002',
      title: 'Paper Two: Edge Vision Diagnostics',
      pageCount: 3,
      doi: '10.68968/IJIDCR_26002',
      volumeStartPage: 3,
      volumeEndPage: 5,
    })

    // Add 10 extra lightweight 1-page articles to ensure multi-page TOC pagination works cleanly
    const extraArticles = []
    for (let k = 3; k <= 12; k++) {
      const extraDoc = await PDFDocument.create()
      extraDoc.addPage([595.28, 841.89]).drawText(`Extra Article ${k}`, { x: 60, y: 500, size: 12 })
      const extraBuf = Buffer.from(await extraDoc.save())
      extraArticles.push({
        manuscript_id: `m-${k}`,
        publication_id: `p-${k}`,
        submission_number: `IJIDCR-26-000${String(k).padStart(2, '0')}`,
        title: `Research Article ${k}: Scalable Distributed Architecture and Resilient Consensus Protocols`,
        issue: k <= 6 ? 1 : 2,
        doi: `10.68968/IJIDCR_260${String(k).padStart(2, '0')}`,
        authors: [{ first_name: 'Author', last_name: `#${k}` }],
        actualPdfPageCount: 1,
        pdfBuffer: extraBuf,
      })
    }

    const pagination = calculateVolumePagination([
      {
        manuscript_id: 'm-1',
        publication_id: 'p-1',
        submission_number: 'IJIDCR-26-00001',
        title: 'Paper One: Multi-Agent Neural Synthesis with Very Long Title Wrapping Check Across Lines',
        issue: 1,
        doi: '10.68968/IJIDCR_26001',
        authors: [{ first_name: 'A.', last_name: 'Author' }],
        actualPdfPageCount: 2,
        pdfBuffer: pdf1,
      },
      {
        manuscript_id: 'm-2',
        publication_id: 'p-2',
        submission_number: 'IJIDCR-26-00002',
        title: 'Paper Two: Edge Vision Diagnostics',
        issue: 1,
        doi: '10.68968/IJIDCR_26002',
        authors: [{ first_name: 'B.', last_name: 'Researcher' }],
        actualPdfPageCount: 3,
        pdfBuffer: pdf2,
      },
      ...extraArticles,
    ])

    const rendered = await renderVolumeBookPdf({
      publicationYear: 2026,
      volume: 1,
      version: 1,
      journal: {
        name: 'INTERNATIONAL JOURNAL OF INTELLIGENT DIGITAL COMPUTING RESEARCH (IJIDCR)',
        short_name: 'IJIDCR',
        publisher_name: 'ASGARD INTERNATIONAL RESEARCH PUBLICATION',
        issn_online: '2980-4821',
        website_url: 'https://ijidcr-asgard.in/',
      },
      articles: pagination.items,
    })

    expect(rendered.frontMatterPages).toBeGreaterThanOrEqual(3) // Cover + at least 2 TOC pages for 12 articles
    expect(rendered.totalArticlePages).toBe(15) // 2 + 3 + 10*1
    expect(rendered.totalBookPages).toBe(rendered.frontMatterPages + 15)

    const loaded = await PDFDocument.load(rendered.pdfBuffer)
    expect(loaded.getPageCount()).toBe(rendered.totalBookPages)
    expect(loaded.getTitle()).toContain('Volume 1 (2026)')

    // Verify cover and TOC contents
    const coverText = extractTextWithPdftotext(rendered.pdfBuffer, 1)
    expect(coverText).toContain('Volume 1 (2026)')
    expect(coverText).toContain('Research Articles: 12')

    const tocP1Text = extractTextWithPdftotext(rendered.pdfBuffer, 2)
    expect(tocP1Text).toContain('Table of Contents')
    expect(tocP1Text).toContain(`1${EN_DASH}2`)
    expect(tocP1Text).toContain(`3${EN_DASH}5`)
    expect(tocP1Text).toContain('ii')

    // Verify continuous page numbering on merged articles & clickable DOI/ORCID annotations preserved on Article 1 page 1
    const firstArticlePhysicalPage = rendered.frontMatterPages + 1
    const art1Page1 = loaded.getPage(firstArticlePhysicalPage - 1)
    const annots = art1Page1.node.Annots()
    expect(annots?.size?.()).toBeGreaterThanOrEqual(2) // ORCID + Crossref DOI links preserved

    const uris = []
    for (let i = 0; i < annots.size(); i++) {
      const dict = loaded.context.lookup(annots.get(i))
      const action = dict?.get(PDFName.of('A'))
      const actionDict = action ? loaded.context.lookup(action) : null
      const uriObj = actionDict?.get(PDFName.of('URI'))
      if (uriObj instanceof PDFString) {
        uris.push(uriObj.decodeText())
      }
    }
    expect(uris).toContain('https://doi.org/10.68968/IJIDCR_26001')
    expect(uris).toContain('https://orcid.org/0000-0002-1825-0097')

    // Verify Article 1 & Article 2 inside Complete Volume omit header "Volume Pagination"
    // and carry progressive cumulative footers ("Page 1 of 2".."Page 2 of 2", "Page 3 of 5".."Page 5 of 5")
    const art1Text = extractTextWithPdftotext(rendered.pdfBuffer, firstArticlePhysicalPage)
    expect(art1Text).not.toContain('Volume Pagination')
    expect(art1Text).toContain('Page 1 of 2')

    const art2PhysicalPage = rendered.frontMatterPages + 3
    const art2Text = extractTextWithPdftotext(rendered.pdfBuffer, art2PhysicalPage)
    expect(art2Text).toContain('Paper Two: Edge Vision Diagnostics')
    expect(art2Text).not.toContain('Volume Pagination')
    expect(art2Text).toContain('Page 3 of 5')
    expect(art2Text).not.toContain('Page 1 of 3')
    expect(art2Text).not.toContain('in Volume')
  }, 20000)

  it('renders Complete Volume progressive Page X of Y footers without centered numbers or header Volume Pagination for 3x2-page papers and 2/3/4/5-page papers', async () => {
    const buildVolumeFromCounts = async (counts) => {
      const candidates = []
      for (let i = 0; i < counts.length; i++) {
        const sub = `IJIDCR-26-1000${i + 1}`
        const pdf = await createMinimalBrandedArticle({
          submissionNumber: sub,
          title: `Paper ${i + 1} (${counts[i]} pages)`,
          pageCount: counts[i],
          doi: `10.68968/IJIDCR_1000${i + 1}`,
          volumeStartPage: 99,
          volumeEndPage: 100,
        })
        candidates.push({
          manuscript_id: `ms-${i + 1}`,
          publication_id: `pub-${i + 1}`,
          submission_number: sub,
          title: `Paper ${i + 1} (${counts[i]} pages)`,
          issue: 1,
          publication_year: 2026,
          volume: 1,
          doi: `10.68968/IJIDCR_1000${i + 1}`,
          authors: [{ first_name: 'Author', last_name: `${i + 1}` }],
          actualPdfPageCount: counts[i],
          pdfBuffer: pdf,
        })
      }
      const pag = calculateVolumePagination(candidates, { publication_year: 2026, volume: 1 })
      const book = await renderVolumeBookPdf({
        publicationYear: 2026,
        volume: 1,
        version: 4,
        journal: {
          name: 'INTERNATIONAL JOURNAL OF INTELLIGENT DIGITAL COMPUTING RESEARCH (IJIDCR)',
          short_name: 'IJIDCR',
          publisher_name: 'ASGARD INTERNATIONAL RESEARCH PUBLICATION',
          issn_online: '2980-4821',
          website_url: 'https://ijidcr-asgard.in/',
        },
        articles: pag.items,
      })
      return { pag, book }
    }

    // Test 1: Three 2-page papers -> Page 1 of 2 / Page 2 of 2, Page 3 of 4 / Page 4 of 4, Page 5 of 6 / Page 6 of 6
    const threeByTwo = await buildVolumeFromCounts([2, 2, 2])
    expect(threeByTwo.pag.items.map((x) => [x.start_page, x.end_page])).toEqual([
      [1, 2],
      [3, 4],
      [5, 6],
    ])
    const coverText = extractTextWithPdftotext(threeByTwo.book.pdfBuffer, 1)
    expect(coverText).not.toMatch(/Page\s+\d+\s+of\s+\d+/)
    const tocText = extractTextWithPdftotext(threeByTwo.book.pdfBuffer, 2)
    expect(tocText).toContain(`1${EN_DASH}2`)
    expect(tocText).toContain(`3${EN_DASH}4`)
    expect(tocText).toContain(`5${EN_DASH}6`)
    expect(tocText).not.toMatch(/Page\s+\d+\s+of\s+\d+/)

    for (const item of threeByTwo.pag.items) {
      for (let pIdx = 0; pIdx < item.page_count; pIdx++) {
        const phys = threeByTwo.book.frontMatterPages + item.start_page + pIdx
        const txt = extractTextWithPdftotext(threeByTwo.book.pdfBuffer, phys)
        expect(txt).not.toContain('Volume Pagination')
        expect(txt).toContain(`Page ${item.start_page + pIdx} of ${item.end_page}`)
        expect(txt).not.toContain('in Volume')
      }
    }

    // Test 2: Variable article lengths 2, 3, 4, 5 pages -> 1–2, 3–5, 6–9, 10–14
    const varBook = await buildVolumeFromCounts([2, 3, 4, 5])
    expect(varBook.pag.items.map((x) => [x.start_page, x.end_page])).toEqual([
      [1, 2],
      [3, 5],
      [6, 9],
      [10, 14],
    ])
    for (const item of varBook.pag.items) {
      for (let pIdx = 0; pIdx < item.page_count; pIdx++) {
        const phys = varBook.book.frontMatterPages + item.start_page + pIdx
        const txt = extractTextWithPdftotext(varBook.book.pdfBuffer, phys)
        expect(txt).not.toContain('Volume Pagination')
        expect(txt).toContain(`Page ${item.start_page + pIdx} of ${item.end_page}`)
        expect(txt).not.toContain('in Volume')
      }
    }
  }, 25000)
})
