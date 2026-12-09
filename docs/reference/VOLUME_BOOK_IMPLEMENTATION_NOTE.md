# IJIDCR Volume Book & Volume Pagination — Phase 1 Implementation Note

**Date:** 2026-12-07  
**Status:** Phase 1 Complete (Audit & Requirements Lock)

## 1. Audited Individual PDF Code Paths

1. **DOCX-to-PDF path** (`server/src/modules/publications/published-manuscript.service.js`):
   - `renderPublicationDocx()` (`publication-docx.renderer.js`) injects metadata into `server/src/assets/templates/IJIDCR_Publication_Template.docx`.
   - Metadata row (`Article ID: <id>         Vol. <vol>, Issue <issue> (<year>)`) is at `yMin=126.45..137.61` (top-down on A4 `595.3 x 841.89` pt), left margin `57.7 pt`, printable width `491.05 pt` (`9821 dxa`).
   - `convertDocxToPdf()` (`document-converter.js`) converts via LibreOffice headless.
   - `stampPublishedManuscriptHeadersAndOrcid()` (`published-manuscript.renderer.js`) adds Page 2+ running headers and Page 1 ORCID icon/link annotations.
   - `stampCrossrefLinkAnnotation()` (`published-manuscript.service.js`) stamps the Journal favicon (`x = 505.28`, top `36 pt`) and Crossref logo (`x = 477.28..559.28`, top `130.16..158 pt`).
   - Because the Crossref logo occupies `x >= 473.28 pt` around `yTop = 130..158 pt`, `Volume Pagination: start–end` in the DOCX metadata row is placed in one compact, left-aligned row immediately after `Vol. X, Issue Y (YEAR)` (`Article ID: <id>    Vol. <vol>, Issue <issue> (<year>)    Volume Pagination: <start>–<end>`), keeping clear of the Crossref badge on the right.
   - Footer (`updateFooter()`): Left `ASGARD` logo + text; Right `Page <PAGE>` at right tab stop `10037 dxa` (`~29 pt` from bottom).

2. **PDF-source path** (`renderBrandedManuscriptPdf()` in `published-manuscript.renderer.js`):
   - Page 1 header places `Manuscript ID`, `Certificate No`, `Vol. X, Issue Y (YEAR)`, and `DOI` in the right metadata column (`x = width - 36 - textWidth`), with `Vol. X, Issue Y (YEAR)` at `y = height - 38` (6.5 pt).
   - For `Volume Pagination: start–end`, we will render it on the same visual row/line or cleanly alongside `Vol. X, Issue Y (YEAR)` on the right side (e.g., `Vol. X, Issue Y (YEAR)  |  Volume Pagination: start–end`), aligned right within `width - 36`, keeping clear of the left journal title/ISSN and the separator line below.
   - Footer on all pages: horizontal rule at `y = 26`, website URL on the left (`y = 16`), `Page X of Y` on the right (`y = 16`).

3. **Page count & storage readiness**:
   - Individual published PDFs are uploaded to Cloudinary (`resource_type: 'raw'`, `format: 'pdf'`) under `published-manuscripts/{year}/{submissionNumber}/manuscript-{submissionNumber}`.
   - `publications.document_status = 'ready'` and `publications.document_file_id` pointing to an accessible `manuscript_files` row (`is_accessible = true`) indicate readiness.
   - Actual page counts must always be read by loading the downloaded PDF bytes with `PDFDocument.load(buffer)` and calling `pdfDoc.getPageCount()`.

## 2. Chosen Pagination Order & Front-Matter Convention

- **Volume Identity:** `(publication_year, volume)`.
- **Default Deterministic Article Order:**
  1. `issue ASC` (issues within the volume ordered ascending)
  2. `COALESCE(published_at, created_at) ASC`
  3. `publication_id ASC` (stable UUID tie-breaker)
  Editors/admins may supply and persist a custom `article_order` before finalization/release.
- **Article Page Numbering:** Continuous across all issues in the volume, starting at **1** for the first page of the first research paper (`start_page = 1`, `end_page = actualPdfPageCount`). Each subsequent paper begins at `prev.end_page + 1`.
- **Front Matter & Table of Contents Numbering Convention:**
  - Preliminary pages (Volume Cover / Editorial Front Matter + Table of Contents) use **lowercase Roman numerals** (`i`, `ii`, `iii`, ...) in the preliminary footer (omitted on the cover page itself, shown on TOC pages).
  - Preliminary pages do **not** consume article `Volume Pagination` numbers; the first research article starts at Volume Pagination page `1` (physical PDF page `front_matter_page_count + 1`).
- **Combined Book Footer Handling:**
  - When appending individual article PDFs into the combined volume book, each page's local footer page number (`Page X` or `Page X of Y` in the bottom-right footer region) is cleanly masked using measured bounding boxes (via `pdftotext -bbox` when available, with a safe bottom-right fallback box) and replaced with the continuous volume page number (`Page N`, matching the TOC and `Volume Pagination` range).
  - Standalone individual article PDFs retain their own local `Page X` / `Page X of Y` footer untouched, while displaying `Volume Pagination: start–end` on Page 1 after volume release.
