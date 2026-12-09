# IJIDCR – Fix Progressive Volume Pagination in Complete Volume PDF

## Project
International Journal of Intelligent Digital Computing Research (IJIDCR)

## Task
Fix the pagination layout in the Complete Volume / Issue Book PDF generator.

**Important clarification:** The progressive Volume Pagination in separately published individual research manuscript PDFs is already implemented correctly. Do not modify or break that implementation.

The remaining issue is exclusively in the Complete Volume PDF.

---

# Phase 1 – Inspect the Existing Complete Volume PDF Generator

- [x] Locate the existing Complete Volume PDF generation service.
- [x] Identify the renderer responsible for the complete volume's research article pages.
- [x] Identify how article PDFs are merged into the complete volume.
- [x] Locate the logic generating the default centred manuscript page numbers.
- [x] Locate the logic displaying `Volume Pagination: 1–2` in the article header.
- [x] Locate the current volume footer-generation implementation.
- [x] Inspect the pagination manifest used by the complete volume generator.
- [x] Determine how individual article page ranges are passed into the volume compilation process.
- [x] Identify whether the complete volume generator is reusing the original standalone PDF without modifying its header and footer.

Use the uploaded `ijidcr-vol-1-2026-v4.pdf` as the regression reference.

Document the root cause before making changes.

> **Documented Root Causes (Phase 1):**
> 1. In `prepareBookArticlesWithUpdatedPagination` ([volume-book.service.js](file:///home/kishor/orca/Journal-/server/src/modules/publications/volume-book.service.js)), complete-volume compilation passed `volumePagination: { start_page, end_page }` into `renderPublishedManuscriptPdfBuffer`, which caused Page 1's header metadata row to render `Volume Pagination: X–Y` inside the Complete Volume PDF.
> 2. In `renderVolumeBookPdf` ([volume-book.renderer.js](file:///home/kishor/orca/Journal-/server/src/modules/publications/volume-book.renderer.js)), merged article pages only stamped `Page ${expectedVolumePage}` (`9.5pt` regular font) instead of `Page ${displayPage} of ${displayTotal}` (`10.5pt` bold serif `#0B1B3A`), and pre-rendered standalone PDFs merged without DOCX re-render retained Page 1 `Volume Pagination: X–Y` header text or older footer boxes.

---

# Phase 2 – Remove the Default Centred Page Number

The complete volume PDF must no longer display the original manuscript page number at the bottom centre.

Required changes:

- [x] Remove the centred `Page 1`, `Page 2`, `Page 3` and subsequent original manuscript page numbers from all research article pages in the complete volume.
- [x] Apply the removal to every article page.
- [x] Check first-page and subsequent-page footer configurations.
- [x] Ensure DOCX section footers or PDF merging do not reintroduce the default page number.
- [x] Preserve all other existing footer elements, including the ASGARD branding where applicable.

Do not remove or modify the original page numbers in the separately published individual research manuscript PDFs.

---

# Phase 3 – Remove Volume Pagination from the Article Header

The complete volume PDF currently displays metadata such as:

`Article ID: IJIDCR-26-00001 Vol. 1, Issue 1 (2026) Volume Pagination: 1–2`

The client has approved moving Volume Pagination out of the article header.

Required changes:

- [x] Remove `Volume Pagination: 1–2` from the header of every research article page in the complete volume.
- [x] Remove similar old page-range text for all other articles.
- [x] Preserve Article ID.
- [x] Preserve Volume and Issue information.
- [x] Preserve DOI, journal title, Crossref logo and existing article metadata.
- [x] Do not modify the separately published research paper header.

The page range must remain available in the Table of Contents.

---

# Phase 4 – Implement the Approved Progressive Footer

Add the approved Volume Pagination at the bottom-right corner of every research article page in the complete volume PDF.

### Approved format

`Page X of Y`

Formatting requirements:

- Position: Bottom-right corner.
- Font: Bold serif.
- Font size: Approximately 10.5 pt.
- Font color: Dark IJIDCR navy.
- Alignment: Right-aligned.
- Do not display `in Volume`.
- Do not display the original centred manuscript page number.
- Use consistent placement across all research article pages.

Use the previously approved `IJIDCR_Volume_Final_Footer_Pagination.pdf` as the visual design reference.

---

# Phase 5 – Apply the Client's Progressive Pagination Rule

This is an important requirement.

The denominator must represent the cumulative ending page of the current research paper, not the total page count of the entire volume.

The numerator must represent the continuous page number across the complete volume's research articles.

### Example: Three papers, three pages each

**Paper 1**

| Article page | Required footer |
|---|---|
| Page 1 | Page 1 of 3 |
| Page 2 | Page 2 of 3 |
| Page 3 | Page 3 of 3 |

**Paper 2**

| Article page | Required footer |
|---|---|
| Page 1 | Page 4 of 6 |
| Page 2 | Page 5 of 6 |
| Page 3 | Page 6 of 6 |

**Paper 3**

| Article page | Required footer |
|---|---|
| Page 1 | Page 7 of 9 |
| Page 2 | Page 8 of 9 |
| Page 3 | Page 9 of 9 |

### Example: Current Volume 1 Version 4

The uploaded PDF contains three research papers, each with two pages.

The required result is:

| Research paper | First page | Second page |
|---|---|---|
| Paper 1 | Page 1 of 2 | Page 2 of 2 |
| Paper 2 | Page 3 of 4 | Page 4 of 4 |
| Paper 3 | Page 5 of 6 | Page 6 of 6 |

Never assume that every paper contains two pages.

Use actual PDF page counts from the final article PDFs.

---

# Phase 6 – Use a Single Pagination Source

The complete volume generator must use its existing finalized article pagination manifest.

- [x] Retrieve the correct article order.
- [x] Retrieve each article's actual PDF page count.
- [x] Retrieve its assigned volume start page.
- [x] Retrieve its assigned volume end page.
- [x] Generate the progressive footer for every article page.
- [x] Use the same pagination data for all research article pages.
- [x] Ensure the numerator and denominator are generated consistently.
- [x] Do not introduce a second independent pagination calculation.
- [x] Do not reuse stale page ranges from previous volume versions.

Use this calculation:

`displayPage = articleStartPage + localArticlePageIndex`

`displayTotal = articleStartPage + articlePageCount - 1`

Where:

- `articleStartPage` is the first page assigned to the article in the complete volume.
- `localArticlePageIndex` is the zero-based index of the current page within that article.
- `articlePageCount` is the actual PDF page count of that article.

---

# Phase 7 – Preserve Cover and Table of Contents

The approved changes apply only to the research article pages.

**Cover page:**
- [x] Preserve the existing cover design.
- [x] Preserve volume and issue information.
- [x] Preserve research article count.
- [x] Preserve total article pagination.
- [x] Preserve version information and compilation date.

**Table of Contents:**
- [x] Preserve the existing TOC design.
- [x] Preserve research paper titles and author information.
- [x] Preserve Article IDs.
- [x] Preserve the assigned continuous article page ranges.
- [x] Ensure TOC page ranges match the actual research article pages.

Do not apply the article-page footer to the cover or Table of Contents.

---

# Phase 8 – Protect the Existing Individual Manuscript Implementation

This is a critical regression requirement.

The separately published individual manuscript PDF already implements the client's approved pagination correctly.

Expected individual manuscript behavior:

- [x] Do not remove or modify its current Volume Pagination footer.
- [x] Do not reintroduce the original centred manuscript page number.
- [x] Do not change its `Page X of Y` formatting.
- [x] Do not change its font, color, size or position.
- [x] Do not change its conditional display based on successful volume publication.
- [x] Do not change its synchronization with the latest published volume version.

Only the Complete Volume PDF generation pipeline should receive the new corrections.

Avoid changing shared rendering components in a way that affects the already-approved individual manuscript PDF unless strictly necessary and covered by regression tests.

---

# Phase 9 – Testing and Validation

### Test 1 – Existing Volume 1 Version 4

Use the supplied PDF as the regression test.

Verify all six research article pages.

Expected:

- Paper 1: Page 1 of 2, Page 2 of 2.
- Paper 2: Page 3 of 4, Page 4 of 4.
- Paper 3: Page 5 of 6, Page 6 of 6.

Confirm:

- No centred page number.
- No `Volume Pagination` in the article header.
- Correct bottom-right footer on every article page.

### Test 2 – Different article lengths

Test articles containing 2, 3, 4 and 5 pages.

Verify that every displayed page number follows the cumulative pagination rule.

### Test 3 – Volume regeneration

- [x] Generate a new volume version.
- [x] Verify the latest article order.
- [x] Verify all page ranges are recalculated.
- [x] Verify the complete volume footer uses the new pagination.
- [x] Verify no old header metadata or centred page number returns.

### Test 4 – Complete volume PDF appearance

Inspect:

- Cover page.
- Table of Contents.
- First page of each article.
- Middle page of each article.
- Final page of each article.
- Final page of the complete volume.

### Test 5 – Individual manuscript regression

- [x] Open existing individually published PDFs.
- [x] Confirm their approved Volume Pagination remains unchanged.
- [x] Confirm no centred default page number is present.
- [x] Confirm the existing right-side footer remains intact.

---

# Phase 10 – Final Acceptance Criteria

The task is complete only when:

- [x] Complete Volume PDF displays only `Page X of Y` in the bottom-right of research article pages.
- [x] Original centred manuscript page numbers are removed from complete volume article pages.
- [x] Old `Volume Pagination` header metadata is removed from complete volume article pages.
- [x] Progressive pagination follows the cumulative ending-page rule.
- [x] Actual article PDF page counts determine pagination.
- [x] Cover and TOC remain unchanged apart from any required synchronization of their existing metadata.
- [x] TOC ranges match the compiled research article pages.
- [x] Separately published individual manuscript pagination remains fully functional.
- [x] No existing Crossref DOI or publication functionality is affected.
- [x] The actual generated volume PDF is visually inspected and validated.

---

# Important Instructions to the AI Coding Agent

1. The individual manuscript pagination implementation is already correct. Do not modify it unnecessarily.
2. The bug is exclusively in the Complete Volume / Issue Book PDF output.
3. Do not redesign the journal template.
4. Do not change individual manuscript content or page counts.
5. Do not calculate pagination independently in multiple components.
6. Reuse the finalized article pagination manifest.
7. Apply the footer only to the research article pages, not the cover or TOC.
8. Preserve historical volume versions and PDFs.
9. Do not mark the task complete based only on successful PDF generation.
10. Render and inspect the final PDF to verify the visual layout.

## Final Expected Result

For every research article page in the Complete Volume PDF:

- Remove the original centred page number.
- Remove Volume Pagination from the article header.
- Display the approved bold, dark navy `Page X of Y` at the bottom-right.

The separately published individual manuscript PDF must continue working exactly as it currently does.

**Final objective:** Bring the Complete Volume PDF into alignment with the client's already-approved progressive Volume Pagination design without disturbing the correctly implemented individual manuscript pagination.