import { describe, it, expect, vi, beforeEach } from 'vitest'
import { promises as fs } from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { DOMParser } from '@xmldom/xmldom'
import { PDFDocument, PDFArray, PDFRawStream, decodePDFRawStream } from 'pdf-lib'

const mockState = {
  manuscript: null,
  publication: null,
  volManifestRow: null,
  authors: [],
  queries: [],
}

const mockClient = {
  query: vi.fn(async (sql, params = []) => {
    const s = String(sql)
    if (s.includes('INSERT INTO manuscript_files')) {
      return {
        rows: [
          {
            id: 'mf-new-1',
            public_id: params[3],
            file_size_bytes: params[5],
          },
        ],
      }
    }
    if (s.includes('SELECT mf.public_id')) {
      return { rows: [] }
    }
    return { rows: [] }
  }),
  release: vi.fn(),
}

vi.mock('../../config/db.js', () => ({
  default: {
    query: vi.fn(async (sql, params) => {
      const s = String(sql)
      mockState.queries.push({ sql: s, params })
      if (s.includes('FROM manuscripts m')) {
        return { rows: mockState.manuscript ? [mockState.manuscript] : [] }
      }
      if (s.includes('SELECT * FROM publications WHERE manuscript_id')) {
        return { rows: mockState.publication ? [mockState.publication] : [] }
      }
      if (s.includes('FROM journal_volume_book_articles jvba')) {
        return { rows: mockState.volManifestRow ? [mockState.volManifestRow] : [] }
      }
      if (s.includes('FROM manuscript_authors ma')) {
        return { rows: mockState.authors }
      }
      if (s.includes('FROM publication_certificates')) {
        return { rows: [{ certificate_number: 'AIRP-26-IJIDCR-26-00001' }] }
      }
      return { rows: [] }
    }),
    connect: vi.fn(async () => mockClient),
  },
}))

import {
  loadManuscriptPublicationContext,
  generatePublishedManuscriptPdf,
} from './published-manuscript.service.js'
import { renderVolumeBookPdf } from './volume-book.renderer.js'
import { EN_DASH } from './volume-pagination.utils.js'

function getFooterWordsByPage(pdfBuf) {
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
      ph,
      words: Array.from(pageEl.getElementsByTagName('word'))
        .map((w) => ({
          text: (w.textContent || '').trim(),
          xMin: parseFloat(w.getAttribute('xMin')),
          xMax: parseFloat(w.getAttribute('xMax')),
          yMin: parseFloat(w.getAttribute('yMin')),
          yMax: parseFloat(w.getAttribute('yMax')),
        }))
        .filter((w) => w.text && w.yMin > ph - 45),
    }
  })
}

describe('Individual Manuscript Volume Pagination Synchronization & Footer Verification', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockState.queries = []
    mockState.manuscript = {
      id: 'ms-uuid-1',
      title: 'Adaptive Volume Pagination Verification',
      abstract: 'Testing synchronization from latest published volume manifest.',
      keywords: ['IJIDCR', 'Pagination'],
      article_type: 'Research Article',
      submission_number: 'IJIDCR-26-00001',
      current_status: 'published',
      current_version_id: 'ver-1',
      submitted_at: '2026-11-01T00:00:00Z',
      journal_name: 'INTERNATIONAL JOURNAL OF INTELLIGENT DIGITAL COMPUTING RESEARCH (IJIDCR)',
      journal_short_name: 'IJIDCR',
      publisher_name: 'ASGARD INTERNATIONAL RESEARCH PUBLICATION',
      issn_online: '2980-4821',
      website_url: 'https://ijidcr-asgard.in/',
    }
    mockState.publication = {
      id: 'pub-uuid-1',
      manuscript_id: 'ms-uuid-1',
      volume: 1,
      issue: 2,
      publication_year: 2026,
      doi: '10.68968/IJIDCR_00001',
      document_status: 'ready',
      document_file_id: 'mf-old-1',
      volume_start_page: 99,
      volume_end_page: 105,
      volume_book_id: 'stale-book',
    }
    mockState.volManifestRow = {
      start_page: 5,
      end_page: 7,
      page_count: 3,
      volume_book_id: 'vb-current-published',
      volume_book_version: 2,
    }
    mockState.authors = [
      { first_name: 'Kishor', last_name: 'SA', email: 'k@ijidcr.test', is_corresponding: true, author_order: 1 },
      { first_name: 'Bharath', last_name: 'E', email: 'b@ijidcr.test', is_corresponding: false, author_order: 2 },
    ]
  })

  it('queries manifest by stable publication_id/manuscript_id, volume, year, and issue and computes S..S+N-1', async () => {
    const ctx = await loadManuscriptPublicationContext('ms-uuid-1')

    expect(ctx.publication.volume_start_page).toBe(5)
    expect(ctx.publication.volume_end_page).toBe(7)
    expect(ctx.publication.volume_page_count).toBe(3)
    expect(ctx.publication.volume_pagination_label).toBe(`Volume Pagination: 5${EN_DASH}7`)
    expect(ctx.publication.volume_book_id).toBe('vb-current-published')

    const manifestQuery = mockState.queries.find((q) => q.sql.includes('FROM journal_volume_book_articles jvba'))
    expect(manifestQuery).toBeDefined()
    expect(manifestQuery.sql).toContain('jvba.publication_id = $2::uuid')
    expect(manifestQuery.sql).toContain('jvb.publication_year = $3')
    expect(manifestQuery.sql).toContain('jvb.volume = $4')
    expect(manifestQuery.sql).toContain('jvba.issue = $5::integer')
    expect(manifestQuery.sql).toContain("jvb.status = 'published'")
    expect(manifestQuery.sql).toContain('jvb.is_current = true')
    expect(manifestQuery.params).toEqual(['ms-uuid-1', 'pub-uuid-1', 2026, 1, 2])
  })

  it('never invents or falls back to stale page numbers when no matching published volume exists', async () => {
    mockState.volManifestRow = null

    const ctx = await loadManuscriptPublicationContext('ms-uuid-1')
    expect(ctx.publication.volume_start_page).toBeNull()
    expect(ctx.publication.volume_end_page).toBeNull()
    expect(ctx.publication.volume_page_count).toBeNull()
    expect(ctx.publication.volume_pagination_label).toBeNull()
    expect(ctx.publication.volume_book_id).toBeNull()

    // Non-published manuscript status must not query or assign volume pagination
    mockState.volManifestRow = { start_page: 1, end_page: 3, page_count: 3, volume_book_id: 'vb-1' }
    mockState.manuscript.current_status = 'accepted'
    const ctxAccepted = await loadManuscriptPublicationContext('ms-uuid-1')
    expect(ctxAccepted.publication.volume_start_page).toBeNull()
    expect(ctxAccepted.publication.volume_end_page).toBeNull()
  })

  it('regenerates DOCX-derived PDF with bottom-right Page X of Y (10.5pt bold serif navy) on all pages and updates storage reference', async () => {
    const refPath = path.resolve(process.cwd(), '../docs/reference/IJIDCR -Paper Published design.docx')
    const refDocx = await fs.readFile(refPath)

    // Probe converted page count with manifest set to S=5, N=matching page count
    let uploadedBuf = null
    let uploadedTag = null
    const uploader = vi.fn(async ({ pdfBuffer, versionTag }) => {
      uploadedBuf = Buffer.from(pdfBuffer)
      uploadedTag = versionTag
      return {
        publicId: `published-manuscripts/2026/IJIDCR-26-00001/manuscript-IJIDCR-26-00001-${versionTag}`,
        resourceType: 'raw',
        fileSizeBytes: pdfBuffer.length,
        sha256Checksum: '0'.repeat(64),
      }
    })

    // First run with unassigned volume to verify zero page numbers & clean header
    mockState.volManifestRow = null
    const unassignedRes = await generatePublishedManuscriptPdf('ms-uuid-1', 'editor-1', {
      sourceBuffer: refDocx,
      sourceExtension: 'docx',
      uploader,
    })
    expect(unassignedRes.success).toBe(true)
    expect(uploadedTag).toMatch(/^v-\d+$/)

    const unassignedDoc = await PDFDocument.load(uploadedBuf)
    const pageCount = unassignedDoc.getPageCount()
    expect(pageCount).toBeGreaterThanOrEqual(2)

    const unassignedFooters = getFooterWordsByPage(uploadedBuf)
    for (const p of unassignedFooters) {
      const pageNums = p.words.filter((w) => w.xMin > p.pw * 0.35 && /^(page|\d+|of)$/i.test(w.text))
      expect(pageNums).toEqual([])
    }

    // Now set manifest to published volume starting at S=5 with N=pageCount pages (S..S+N-1)
    const startPage = 5
    const endPage = startPage + pageCount - 1
    mockState.volManifestRow = {
      start_page: startPage,
      end_page: endPage,
      page_count: pageCount,
      volume_book_id: 'vb-current-published',
      volume_book_version: 2,
    }

    const assignedRes = await generatePublishedManuscriptPdf('ms-uuid-1', 'editor-1', {
      sourceBuffer: refDocx,
      sourceExtension: 'docx',
      uploader,
    })
    expect(assignedRes.success).toBe(true)
    expect(assignedRes.public_id).toContain(`p${startPage}-${endPage}-`)
    expect(uploadedTag).toMatch(new RegExp(`^p${startPage}-${endPage}-\\d+$`))

    // Verify publications UPDATE stored synced volume range & new document_file_id
    const updatePubCalls = mockClient.query.mock.calls.filter(([sql]) =>
      String(sql).includes('UPDATE publications')
    )
    const updatePubCall = updatePubCalls[updatePubCalls.length - 1]
    expect(updatePubCall).toBeDefined()
    expect(updatePubCall[1]).toEqual(['ms-uuid-1', 'mf-new-1', startPage, endPage, 'vb-current-published'])

    // Verify every page (first, middle, final) of generated PDF
    const assignedDoc = await PDFDocument.load(uploadedBuf)
    expect(assignedDoc.getPageCount()).toBe(pageCount)

    const footers = getFooterWordsByPage(uploadedBuf)
    for (let i = 0; i < pageCount; i++) {
      const p1Header = execFileSync('pdftotext', ['-f', String(i + 1), '-l', String(i + 1), '-', '-'], {
        input: uploadedBuf,
        encoding: 'utf-8',
        stdio: ['pipe', 'pipe', 'ignore'],
      })
      expect(p1Header).not.toContain('Volume Pagination')
      expect(p1Header).not.toContain('in Volume')

      // No centered page number
      const centeredNums = footers[i].words.filter(
        (w) => w.xMin >= footers[i].pw * 0.35 && w.xMin <= footers[i].pw * 0.65 && /^\d+$/.test(w.text)
      )
      expect(centeredNums).toEqual([])

      // Approved bottom-right "Page X of Y"
      const rightText = footers[i].words
        .filter((w) => w.xMin > footers[i].pw * 0.6)
        .map((w) => w.text)
        .join(' ')
      expect(rightText).toBe(`Page ${startPage + i} of ${endPage}`)

      // Inspect raw PDF stream for 10.5pt bold serif EBGaramond12-Bold & dark navy color (11/255, 27/255, 58/255)
      const contents = assignedDoc.getPage(i).node.Contents()
      const refs = contents instanceof PDFArray
        ? Array.from({ length: contents.size() }, (_, idx) => contents.get(idx))
        : [contents]
      const decodedStreams = refs.map((r) => {
        const s = assignedDoc.context.lookup(r)
        return s instanceof PDFRawStream ? Buffer.from(decodePDFRawStream(s).decode()).toString('latin1') : ''
      })
      const combined = decodedStreams.join('\n')
      expect(combined).toContain('10.5 Tf')
      expect(combined).toContain('EBGaramond12-Bold')
      expect(combined).toContain('0.043137254901960784 0.10588235294117647 0.22745098039215686 rg')
    }
    // Compare individual PDF bottom-right footer directly against Complete Volume PDF corresponding pages
    const book = await renderVolumeBookPdf({
      publicationYear: 2026,
      volume: 1,
      version: 2,
      journal: mockState.manuscript ? { name: mockState.manuscript.journal_name, short_name: 'IJIDCR' } : {},
      articles: [
        {
          manuscript_id: 'ms-prev',
          publication_id: 'pub-prev',
          submission_number: 'IJIDCR-26-00000',
          title: 'Preceding Article',
          issue: 1,
          doi: '10.68968/IJIDCR_00000',
          authors: [{ first_name: 'Pre', last_name: 'Author' }],
          start_page: 1,
          end_page: startPage - 1,
          page_count: startPage - 1,
          pdfBuffer: await (async () => {
            const d = await PDFDocument.create()
            for (let k = 0; k < startPage - 1; k++) {
              d.addPage([595.28, 841.89]).drawText(`Preceding ${k + 1}`, { x: 60, y: 500, size: 12 })
            }
            return Buffer.from(await d.save())
          })(),
        },
        {
          manuscript_id: 'ms-uuid-1',
          publication_id: 'pub-uuid-1',
          submission_number: 'IJIDCR-26-00001',
          title: mockState.manuscript.title,
          issue: 2,
          doi: mockState.publication.doi,
          authors: mockState.authors,
          start_page: startPage,
          end_page: endPage,
          page_count: pageCount,
          pdfBuffer: uploadedBuf,
        },
      ],
    })
    const bookFooters = getFooterWordsByPage(book.pdfBuffer)
    for (let i = 0; i < pageCount; i++) {
      const bookPageFooters = bookFooters[book.frontMatterPages + startPage - 1 + i]
      const bookRightText = bookPageFooters.words
        .filter((w) => w.xMin > bookPageFooters.pw * 0.6)
        .map((w) => w.text)
        .join(' ')
      const indivRightText = footers[i].words
        .filter((w) => w.xMin > footers[i].pw * 0.6)
        .map((w) => w.text)
        .join(' ')
      expect(indivRightText).toBe(bookRightText)
    }
  }, 40000)
})
