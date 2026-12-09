import { describe, it, expect } from 'vitest'
import { PDFDocument } from 'pdf-lib'
import {
  EN_DASH,
  formatVolumePaginationRange,
  formatVolumePaginationLabel,
  toRomanNumeral,
  sortArticlesForVolume,
  applyManualArticleOrder,
  calculateVolumePagination,
} from './volume-pagination.utils.js'
import { inspectAndValidatePdfBuffer } from './volume-book.renderer.js'

describe('Volume Pagination Formatting & Roman Numerals', () => {
  it('formats page ranges with an en dash and exact Volume Pagination label', () => {
    expect(formatVolumePaginationRange(3, 4)).toBe(`3${EN_DASH}4`)
    expect(formatVolumePaginationLabel(3, 4)).toBe(`Volume Pagination: 3${EN_DASH}4`)
    expect(formatVolumePaginationLabel(1, 1)).toBe(`Volume Pagination: 1${EN_DASH}1`)
  })

  it('returns null for absent, null, or invalid page ranges', () => {
    expect(formatVolumePaginationRange(null, null)).toBeNull()
    expect(formatVolumePaginationLabel(undefined, 4)).toBeNull()
    expect(formatVolumePaginationLabel(0, 2)).toBeNull()
    expect(formatVolumePaginationLabel(5, 3)).toBeNull()
    expect(formatVolumePaginationLabel('abc', 4)).toBeNull()
  })

  it('converts positive integers to lowercase Roman numerals', () => {
    expect(toRomanNumeral(1)).toBe('i')
    expect(toRomanNumeral(2)).toBe('ii')
    expect(toRomanNumeral(4)).toBe('iv')
    expect(toRomanNumeral(9)).toBe('ix')
    expect(toRomanNumeral(0)).toBe('')
  })
})

describe('Continuous Volume Pagination Calculation', () => {
  it('computes 1–2, 3–4, 5–6 for three two-page papers', () => {
    const result = calculateVolumePagination([
      { manuscript_id: 'm1', publication_id: 'p1', issue: 1, publication_year: 2026, volume: 1, actualPdfPageCount: 2 },
      { manuscript_id: 'm2', publication_id: 'p2', issue: 1, publication_year: 2026, volume: 1, actualPdfPageCount: 2 },
      { manuscript_id: 'm3', publication_id: 'p3', issue: 1, publication_year: 2026, volume: 1, actualPdfPageCount: 2 },
    ], { publication_year: 2026, volume: 1 })

    expect(result.totalArticles).toBe(3)
    expect(result.totalArticlePages).toBe(6)
    expect(result.items.map((i) => [i.start_page, i.end_page, i.volume_pagination_label])).toEqual([
      [1, 2, `Volume Pagination: 1${EN_DASH}2`],
      [3, 4, `Volume Pagination: 3${EN_DASH}4`],
      [5, 6, `Volume Pagination: 5${EN_DASH}6`],
    ])
  })

  it('computes 1–4, 5–7, 8–13 for variable page counts 4, 3, 6', () => {
    const result = calculateVolumePagination([
      { manuscript_id: 'm1', actualPdfPageCount: 4 },
      { manuscript_id: 'm2', actualPdfPageCount: 3 },
      { manuscript_id: 'm3', actualPdfPageCount: 6 },
    ])

    expect(result.totalArticlePages).toBe(13)
    expect(result.items.map((i) => [i.start_page, i.end_page])).toEqual([
      [1, 4],
      [5, 7],
      [8, 13],
    ])
  })

  it('handles a single article cleanly', () => {
    const result = calculateVolumePagination([{ manuscript_id: 'm1', actualPdfPageCount: 5 }])
    expect(result.totalArticles).toBe(1)
    expect(result.totalArticlePages).toBe(5)
    expect(result.items[0].start_page).toBe(1)
    expect(result.items[0].end_page).toBe(5)
  })

  it('keeps pagination continuous across multiple issues in the same volume', () => {
    const ordered = sortArticlesForVolume([
      { manuscript_id: 'b', publication_id: 'pb', issue: 2, published_at: '2026-04-01T00:00:00Z', publication_year: 2026, volume: 1, actualPdfPageCount: 3 },
      { manuscript_id: 'a2', publication_id: 'pa2', issue: 1, published_at: '2026-02-01T00:00:00Z', publication_year: 2026, volume: 1, actualPdfPageCount: 4 },
      { manuscript_id: 'a1', publication_id: 'pa1', issue: 1, published_at: '2026-01-01T00:00:00Z', publication_year: 2026, volume: 1, actualPdfPageCount: 2 },
    ])

    const result = calculateVolumePagination(ordered, { publication_year: 2026, volume: 1 })
    expect(result.items.map((i) => i.manuscript_id)).toEqual(['a1', 'a2', 'b'])
    expect(result.items.map((i) => [i.issue, i.start_page, i.end_page])).toEqual([
      [1, 1, 2],
      [1, 3, 6],
      [2, 7, 9],
    ])
  })

  it('supports manual ordering and deterministic tie-breaking, and rejects duplicates/cross-volume articles', () => {
    const articles = [
      { manuscript_id: 'm1', publication_id: 'p1', issue: 1, published_at: '2026-01-01T00:00:00Z', publication_year: 2026, volume: 1, actualPdfPageCount: 2 },
      { manuscript_id: 'm2', publication_id: 'p2', issue: 1, published_at: '2026-01-01T00:00:00Z', publication_year: 2026, volume: 1, actualPdfPageCount: 3 },
    ]

    const manual = applyManualArticleOrder(articles, ['m2', 'm1'])
    expect(manual.map((a) => a.manuscript_id)).toEqual(['m2', 'm1'])

    expect(() => applyManualArticleOrder(articles, ['m1', 'm1'])).toThrow(/Duplicate/)
    expect(() => applyManualArticleOrder(articles, ['m1'])).toThrow(/missing eligible/)
    expect(() => applyManualArticleOrder(articles, ['m1', 'm999'])).toThrow(/does not belong/)

    expect(() =>
      calculateVolumePagination([
        { manuscript_id: 'm1', publication_id: 'p1', actualPdfPageCount: 2 },
        { manuscript_id: 'm1', publication_id: 'p2', actualPdfPageCount: 2 },
      ])
    ).toThrow(/Duplicate manuscript/)

    expect(() =>
      calculateVolumePagination(
        [{ manuscript_id: 'm1', publication_year: 2025, volume: 1, actualPdfPageCount: 2 }],
        { publication_year: 2026, volume: 1 }
      )
    ).toThrow(/belongs to year 2025/)

    expect(() =>
      calculateVolumePagination([{ manuscript_id: 'm1', actualPdfPageCount: 0 }])
    ).toThrow(/Invalid PDF page count/)
  })
})

describe('PDF Buffer Validation', () => {
  it('rejects empty buffers, non-PDF files, corrupt PDFs, and zero-page PDFs', async () => {
    await expect(inspectAndValidatePdfBuffer(Buffer.alloc(0))).rejects.toThrow(/empty or missing/)
    await expect(inspectAndValidatePdfBuffer(Buffer.from('not a pdf file'))).rejects.toThrow(/valid %PDF- signature/)
    await expect(inspectAndValidatePdfBuffer(Buffer.from('%PDF-1.7\ncorrupted garbage'))).rejects.toThrow(/Corrupt or unreadable/)

    const zeroPagePdf = Buffer.from(
      '%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF'
    )
    await expect(inspectAndValidatePdfBuffer(zeroPagePdf)).rejects.toThrow(/zero pages/)

    const encryptedDoc = Buffer.from(
      '%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\n3 0 obj << /Filter /Standard /V 2 /R 3 /O (abc) /U (def) /P -4 >> endobj\ntrailer << /Root 1 0 R /Encrypt 3 0 R >>\n%%EOF'
    )
    await expect(inspectAndValidatePdfBuffer(encryptedDoc)).rejects.toThrow(/encrypted|password|Corrupt/i)
  })

  it('reads exact page count and sha256 from valid PDFs', async () => {
    const doc = await PDFDocument.create()
    doc.addPage([595.28, 841.89])
    doc.addPage([595.28, 841.89])
    doc.addPage([595.28, 841.89])
    const buf = Buffer.from(await doc.save())

    const res = await inspectAndValidatePdfBuffer(buf, 'test-paper')
    expect(res.pageCount).toBe(3)
    expect(res.sha256Checksum).toMatch(/^[a-f0-9]{64}$/)
  })
})
