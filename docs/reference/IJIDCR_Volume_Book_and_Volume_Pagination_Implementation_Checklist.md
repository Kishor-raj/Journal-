# IJIDCR Volume Book Generation & Volume Pagination

## AI Agent Implementation Checklist

**Project:** International Journal of Intelligent Digital Computing Research (IJIDCR)  
**Feature:** Generate a complete volume book and display each article's `Volume Pagination` on its separately published PDF  
**Implementation style:** Extend the existing publication pipeline. Do not replace or break individual article PDF generation.

---

## 0. Agent instructions and non-negotiable requirements

- [x] Read this entire checklist before making code changes.
- [x] Work in the existing IJIDCR repository and follow its current JavaScript, Express, React, PostgreSQL, migration, test, and Cloudinary conventions.
- [x] Inspect the current implementation before changing it. The file paths below were verified in the supplied `Journal--main(6).zip`; confirm they still exist in the working branch before editing.
- [x] Preserve the existing individual manuscript publication workflow, DOI/Crossref behavior, certificates, article URLs, author information, journal branding, ORCID links, and PDF-only public download behavior.
- [x] Do not replace the existing PDF generator. Add a separate volume-book generation capability that reuses the existing generated article PDFs.
- [x] Do not generate volume pagination from assumed page counts. Read the actual page count of every final published article PDF.
- [x] Do not expose a draft, failed, or generating volume book publicly.
- [x] Do not assign `Volume Pagination` to an article until the volume pagination has been calculated and the complete volume book has successfully passed validation and is released.
- [x] Do not create or register a DOI for the volume book unless a separate, explicit DOI requirement is approved. This feature must not trigger a new Crossref deposit for existing articles.
- [x] Use database transactions and concurrency protection for finalization/publication. A failed build must not leave partially updated page ranges or replace a previously published valid book.
- [x] Keep implementation incremental. Add tests before changing the production workflow.

### Agreed terminology and display

Use this exact label in an individual article's first-page publication metadata:

**`Volume Pagination: 3–4`**

Use an en dash (`–`) between the first and last page numbers. The display label must be generated from stored integer values; do not store a preformatted string as the source of truth.

---

## 1. Feature definition and expected behavior

IJIDCR must support two related publication outputs:

### A. Individual research paper PDF

- [x] Continue publishing every accepted article as an independent PDF, exactly as the current journal workflow does.
- [x] Keep the article's existing journal branding, title, authors, affiliations, abstract, DOI, Crossref link, ORCID information, copyright notice, and individual PDF page numbering.
- [x] After the complete volume has been finalized and released, add the article's volume-wide page range to the first-page metadata.
- [x] Place `Volume Pagination: start–end` on the same metadata row as `Vol. X, Issue Y (YEAR)`, aligned to the right side of that row where the layout permits.
- [x] Keep `Volume Pagination` distinct from the article's own page numbering. The individual PDF can still contain its own `Page 1 of 2`, while its first-page metadata says `Volume Pagination: 3–4`.
- [x] Before volume release, do not show an incorrect or guessed range. Hide the value or leave the existing metadata row unchanged until a valid range exists.

### B. Complete volume book PDF

- [x] Provide an editor/admin-controlled workflow to collect the published article PDFs belonging to a volume.
- [x] Generate one combined PDF containing the volume's front matter, a table of contents, and all included research papers.
- [x] Include every eligible published research paper exactly once.
- [x] Show each paper's title and assigned volume page range in the table of contents. Include authors and DOI when available and appropriate for the existing journal style.
- [x] Merge the existing final article PDFs; do not use author-uploaded source files as a substitute for the final branded PDFs.
- [x] Apply continuous volume-wide page numbering to the article portion of the complete volume book.
- [x] Keep the standalone article PDFs available for individual download.
- [x] Make the combined volume PDF available through the public Current Issue/Archives experience after an authorized release.

### C. Page numbering rule for this implementation

The requested label is **Volume Pagination**, and the page range must represent the article's position in the complete volume, not the page numbers local to the individual article.

Use the following default rule unless the current journal configuration or an explicit editorial policy in the repository establishes a different rule:

1. A volume is identified by `(publication_year, volume)`.
2. The complete volume book contains all published articles assigned to that year and volume, including the volume's issue(s).
3. If the volume contains multiple issues, order issues by issue number, then order articles by the editor-approved article order within each issue.
4. Article page numbering is continuous across the complete volume and does not restart at the beginning of each individual article or issue.
5. The first research article begins at Volume Pagination page 1. Cover, editorial/front matter, and table-of-contents pages are preliminary pages and are not counted in the article page ranges. They may use Roman numerals or no visible page number, consistent with the final design.
6. Use the actual PDF page count of each article. A two-page article consumes two volume pages; a four-page article consumes four volume pages.

**Example:** If the volume has three articles with two pages each:

| Article | Individual PDF pages | Volume Pagination |
|---|---:|---:|
| Research Paper 1 | 1–2 | 1–2 |
| Research Paper 2 | 1–2 | 3–4 |
| Research Paper 3 | 1–2 | 5–6 |

If their actual page counts are 4, 3, and 6, the ranges must be 1–4, 5–7, and 8–13.

> Important: The ZIP has separate `volume` and `issue` fields in `publications`. The implementation must preserve both values. Do not silently reset the sequence by issue if the goal is to show volume-wide pagination. If the journal later chooses issue-level books with page numbering restarted per issue, that is a deliberate pagination-policy change, not an incidental implementation detail.

---

## 2. Existing implementation verified in the supplied codebase

Use these existing modules as the integration points. Re-check each path before editing.

| Existing path | Existing responsibility | Required use in this feature |
|---|---|---|
| `server/src/modules/publications/published-manuscript.service.js` | Generates, validates, uploads, and tracks an individual published manuscript PDF. Uses `pdf-lib` and stores the file reference on `publications.document_file_id`. | Reuse the published article PDF as the source for volume-book composition. Extend the individual regeneration flow to add the assigned volume pagination. |
| `server/src/modules/publications/publication-docx.renderer.js` | Applies the IJIDCR DOCX template and fills publication metadata. The current Article ID/volume/issue row is assembled in the block around `Article ID:` and `Vol. ${volume}, Issue ${issue}`. | Update the DOCX publication metadata layout so the post-release `Volume Pagination` can be placed on the same row, or use a shared PDF post-processing helper after DOCX conversion. |
| `server/src/modules/publications/document-converter.js` | Converts formatted DOCX files to PDFs through LibreOffice. | Keep this existing conversion path unchanged except where required to support the final metadata pass. |
| `server/src/modules/publications/published-manuscript.renderer.js` | Adds journal branding to PDF-source manuscripts. It has a separate right-side volume/issue metadata layout and an individual footer (`Page X of Y`). | Add equivalent `Volume Pagination` treatment for the PDF-source path so DOCX and PDF submissions produce consistent metadata. |
| `server/src/modules/publications/published-manuscript.storage.js` | Uploads individual published article PDFs to Cloudinary and builds their view/download URLs. | Reuse its Cloudinary patterns, but add separate volume-book storage functions and a distinct storage folder/public ID scheme. |
| `server/src/modules/editorial/editorial.service.js` | Calls `generatePublishedManuscriptPdf()` after the editor publishes an article. | Keep individual publication as-is. Do not generate the whole volume automatically after every article publication. |
| `server/src/modules/admin/admin.publications.service.js` | Lists published documents and resolves individual PDF URLs. | Reuse its published-document data patterns; add volume-book management separately rather than turning individual document management into the volume engine. |
| `server/src/modules/admin/admin.routes.js` | Provides admin-only published-document list/delete endpoints. | Add protected volume-book management endpoints in the appropriate admin/editorial route module. |
| `server/src/modules/public/public.service.js` | Returns public articles, metadata, authors, and individual PDF URLs. | Extend article responses with released volume pagination and public volume-book information. |
| `server/src/modules/public/public.routes.js` | Exposes `/published`, `/current-issue`, article details, and author routes. | Add public endpoints for released volume books only. |
| `client/src/features/public/CurrentIssue.jsx` | Shows current issue articles. Its current article `pages` display is based on `submission_number`/an article fallback, not volume page ranges. | Replace that misleading display with actual pagination fields when available, and add a volume-book download link. |
| `client/src/features/public/Archives.jsx` | Loads published articles and groups them by volume and issue. | Add the released volume-book download link to the relevant archive volume. |
| `client/src/features/public/ArticleDetails.jsx` | Displays a selected published article. | Show the volume pagination in bibliographic/publication details when assigned. |
| `client/src/features/admin/PublishedDocuments.jsx` | Admin UI for individual published documents. | Keep this page focused on individual PDFs. Add a dedicated Volume Books/Volume Management page or a clearly separated management section. |
| `client/src/services/publicService.js` | Public API client methods. | Add volume-book retrieval methods. |
| `client/src/services/adminService.js` | Admin API client methods. | Add protected volume-book management methods. |
| `client/src/router/AppRouter.jsx` and `client/src/layouts/DashboardLayout.jsx` | Frontend routes and admin navigation. | Register the new protected volume management page and navigation item. |
| `server/src/db/migrations/` | Sequential PostgreSQL migrations; the supplied ZIP's latest migration number is `0077`. | Add the next migration number after checking the working branch (the ZIP suggests `0078`). Include a matching `.down.sql` rollback file. |

### Existing technical dependencies

- [x] Reuse the existing `pdf-lib` dependency (`server/package.json`) for loading PDFs, counting pages, copying pages, and drawing metadata/page labels.
- [x] Reuse the existing `pdfkit` dependency if it is more suitable for generating a multi-page cover/table of contents. Do not add another PDF library unless the current dependencies cannot safely meet a documented requirement.
- [x] Reuse Cloudinary, already used by the individual published-PDF storage module.
- [x] Reuse PostgreSQL migrations and the current `server/src/db/migrate.js` migration runner.
- [x] Keep the DOCX-to-PDF LibreOffice conversion for individual articles. The volume-book engine should combine the resulting PDFs and should not try to convert every source DOCX again.

---

# Implementation Phases

## Phase 1 — Repository audit, requirements lock, and baseline capture

- [x] Confirm the current working branch contains the modules listed in Section 2.
- [x] Trace both individual PDF paths end-to-end:
  - DOCX source → `renderPublicationDocx()` → `convertDocxToPdf()` → header/ORCID processing → final individual PDF.
  - PDF source → `renderBrandedManuscriptPdf()` → final individual PDF.
- [x] Confirm where the actual article PDF page count can be read and when the final `document_file_id` becomes ready.
- [x] Inspect `publications` and `manuscript_files` schema, especially the `document_status`, `document_file_id`, `document_generated_at`, `file_type`, `is_accessible`, and Cloudinary fields.
- [x] Inspect the current first-page DOCX template and generated PDF visually at 100% zoom. Record the exact metadata-row coordinates, font sizes, margins, and footer positions before changing them.
- [x] Confirm whether both individual PDF paths have a local `Page X of Y` footer, and identify its position. Do not allow local and volume page labels to conflict inside the combined book.
- [x] Capture a baseline individual article PDF and record its current appearance, page count, DOI link, ORCID links, and page footer.
- [x] Confirm the current public API response shape and the data consumed by Current Issue, Archives, and Article Details.
- [x] Write a short implementation note in the repository describing the chosen pagination order and the volume book's front-matter numbering convention.

**Phase 1 exit criteria:** The agent understands both individual PDF code paths, the storage model, the page-numbering rule, and the current metadata layout. No production behavior has changed.

## Phase 2 — Database model and migration

Create persistent records for the volume book and an immutable list of articles included in each generated version. Do not attach a combined volume PDF to an arbitrary manuscript's `manuscript_files` record.

### 2.1 Create a volume-book table

- [x] Add a migration after the highest migration in the working branch. The supplied ZIP currently ends at `0077`, so `0078_...sql` is the expected next sequence only if no newer migration exists in the branch.
- [x] Create `journal_volume_books` (or a name consistent with the repository) with at least:
  - `id` UUID primary key.
  - `publication_year` integer, not null.
  - `volume` integer, not null.
  - `version` integer, not null, default 1.
  - `status` with a constrained state set such as `draft`, `generating`, `ready`, `published`, `failed`, and `superseded`.
  - `is_current` boolean, default false.
  - Cloudinary volume PDF fields: public ID, resource type, format, file size, and SHA-256 checksum.
  - Total article count and total article-page count.
  - Front-matter page count.
  - Error/diagnostic field for a failed build.
  - Created/generated/published timestamps and created/published user references where appropriate.
  - `created_at` and `updated_at`.
- [x] Add a unique version constraint for `(publication_year, volume, version)`.
- [x] Add a partial unique index so there can be only one current published version for a `(publication_year, volume)` pair.
- [x] Add indexes for public listing and admin status filtering.

### 2.2 Create a volume-book article snapshot table

- [x] Create `journal_volume_book_articles` (or equivalent) to record the exact membership and pagination for each book version.
- [x] Include:
  - `id` UUID primary key.
  - `volume_book_id` foreign key.
  - `publication_id` foreign key to `publications`.
  - `manuscript_id` foreign key where useful for article lookup.
  - `article_order` integer, not null.
  - `issue` integer snapshot or an equivalent reference to the publication's issue.
  - `start_page` integer, not null.
  - `end_page` integer, not null.
  - `page_count` integer, not null.
  - Source individual PDF file ID/public ID and SHA-256 checksum captured at generation time.
  - Article title/submission number/DOI snapshot if needed for a stable table of contents.
  - `created_at`.
- [x] Add constraints: `start_page >= 1`, `end_page >= start_page`, `page_count = end_page - start_page + 1` where supported, unique article membership per book version, and unique article order per book version.
- [x] Ensure each selected publication belongs to the same `(publication_year, volume)` as its book. Validate this in the service layer and, where practical, with constraints.
- [x] Prefer this versioned membership table as the authoritative source of volume page ranges. Do not store conflicting independent copies of `start_page`/`end_page` in several tables.
- [ ] If a cached range is added to `publications` for query performance, document that the versioned membership row is the source of truth and update the cache in the same transaction.

### 2.3 Migration safety

- [x] Include a corresponding `.down.sql` migration.
- [x] Make the migration additive; do not modify or remove existing article publication records or PDF files.
- [x] Do not auto-assign ranges to existing articles during migration. Existing volumes must be previewed and deliberately released through the new workflow.
- [x] Test migration and rollback on a disposable database.
- [x] Verify migration naming/order against `server/src/db/migrate.js` conventions.

**Phase 2 exit criteria:** The database can represent multiple generated versions of a volume, preserve the exact included article list and ranges, and identify one current publicly released version.

## Phase 3 — PDF inspection, page counting, and volume-book engine

Build the volume engine in a separate module, for example `server/src/modules/publications/volume-book.service.js` plus renderer/storage helpers. Follow repository naming conventions.

### 3.1 Load and validate each source PDF

- [x] Query only manuscripts whose `current_status = 'published'` and whose publication matches the selected `publication_year` and `volume`.
- [x] Resolve the final PDF through `publications.document_file_id` first. Confirm that the related `manuscript_files` row is accessible and is a PDF.
- [x] Do not select an author-uploaded DOCX, source PDF, certificate, or unrelated file as the book source.
- [x] Fetch the actual Cloudinary PDF bytes using the existing storage configuration/patterns. Do not rely on a browser-only URL or a user-provided URL.
- [x] Validate the PDF signature, non-empty buffer, successful `PDFDocument.load()`, and non-zero page count.
- [x] Handle missing, inaccessible, corrupt, password-protected, or unsupported PDFs as explicit validation errors.
- [x] Calculate page count from the final stored PDF bytes. Never infer it from manuscript metadata or assume that articles have two pages.
- [x] Capture the source PDF file ID/public ID and checksum in the volume-book article snapshot so the service can detect stale input files.

### 3.2 Article ordering

- [x] Allow the editor/admin to review and change article order before finalization.
- [x] Use a stable default order when no manual order is supplied: issue ascending, then `published_at` ascending, then a stable unique publication/manuscript ID tie-breaker.
- [x] Persist the approved order as `article_order` in the volume-book membership snapshot.
- [x] Never rely on PostgreSQL's unspecified row order.
- [x] Prevent duplicate article IDs and prevent articles from another year/volume being inserted into the selected volume.

### 3.3 Calculate volume pagination

- [x] Implement a pure, separately tested page-range calculator.
- [x] Start article pagination at page 1.
- [x] For each article in approved order:
  - `start_page = nextPage`.
  - `end_page = start_page + actualPdfPageCount - 1`.
  - `page_count = actualPdfPageCount`.
  - Set the next article's first page to `end_page + 1`.
- [x] Keep the calculation independent of front-cover and table-of-contents page counts. Those are preliminary pages and do not consume article Volume Pagination numbers.
- [x] Return a preview summary containing the article order, page count, first/last page, total article pages, and any validation issue.

### 3.4 Generate front matter and table of contents

- [x] Generate a professional IJIDCR volume cover/front matter using the existing journal identity, logo, navy/gold palette, journal title, volume, year, included issues, and release information where configured.
- [x] Generate a table of contents before the article PDFs.
- [x] Include each article's title, authors, issue (where relevant), DOI (when available), and volume page range.
- [x] Support long titles and many articles: wrap text, calculate dynamic row heights, and allow the table of contents to continue across multiple pages.
- [x] Keep the design readable and consistent with the existing IJIDCR PDF, not a generic unbranded PDF.
- [x] Use Roman numerals for preliminary pages or omit their printed page labels. Start the article portion at Volume Pagination page 1.
- [x] Ensure the page ranges printed in the contents exactly match the persisted article snapshot.

### 3.5 Merge article PDFs into the complete volume

- [x] Use the final published PDFs as the exact page source and append them in approved article order.
- [x] Preserve page size, images, fonts, vector graphics, and text quality. Do not rasterize article pages.
- [x] Preserve clickable DOI and ORCID links/annotations when `pdf-lib` copying permits. Add a regression test for links; if a page-copy operation drops annotations, implement a safe re-attachment strategy rather than silently losing them.
- [x] Add a continuous volume page label to article pages in the combined book.
- [x] Avoid displaying conflicting article-local and volume-wide footer numbers in the combined book. Inspect the source footer and implement a reliable volume-book rendering method (for example, a dedicated combined-book pass that replaces the local page-number region or a shared renderer mode). Do not simply draw a second number over an existing number.
- [x] The individual standalone article PDF must retain its own local `Page X of Y` treatment unless the existing journal design specifies otherwise.
- [x] Set PDF metadata: title, subject, author/publisher, creator, and producer using IJIDCR publication details.
- [x] Validate the final combined PDF by reopening it with `PDFDocument.load()` and checking that its article-section page count equals the sum of all selected article PDF page counts.
- [x] Confirm that each article begins at the physical PDF page corresponding to its calculated range plus preliminary-page offset.

### 3.6 Volume PDF storage

- [x] Add dedicated upload and URL helpers; do not store the volume book under an arbitrary article's submission-number folder.
- [x] Use a unique Cloudinary path such as `journal/volume-books/{year}/volume-{volume}/v{version}/...` (adapt to existing naming conventions).
- [x] Store the volume PDF as a PDF/raw asset in a way consistent with the current public PDF delivery code.
- [x] Store its public ID, resource type, byte size, checksum, page count, and generation timestamp in `journal_volume_books`.
- [x] Provide separate view and download URL helpers for volume books.
- [x] Keep the prior published version available until a newly generated version has passed validation and the database has switched the current pointer.

**Phase 3 exit criteria:** Given a list of valid individual article PDFs, the backend can calculate accurate continuous page ranges and create a valid, readable, downloadable combined volume PDF with a correct contents page.

## Phase 4 — Add `Volume Pagination` to individual article PDFs

This phase must update both article PDF generation paths. The supplied project has two different first-page metadata implementations.

### 4.1 DOCX-to-PDF publication path

- [x] Update the publication metadata row created in `server/src/modules/publications/publication-docx.renderer.js`.
- [x] Keep the existing Article ID and `Vol. X, Issue Y (YEAR)` text intact.
- [x] When an assigned range exists, add `Volume Pagination: start–end` on the same metadata row, aligned to the right side.
- [x] Use a proper right-aligned tab stop, table cell, or equivalent layout mechanism; do not rely on a long run of literal spaces.
- [x] Keep the line within the page margins and prevent overlap with the DOI, logo, or journal heading.
- [x] If the range is not assigned, preserve the existing row without a blank label or placeholder text.

### 4.2 PDF-source publication path

- [x] Update `server/src/modules/publications/published-manuscript.renderer.js` as well.
- [x] Its first-page branding layout currently draws the volume/issue information in a right-side metadata column. Place `Volume Pagination: start–end` beside/on the same visual row as the volume/issue details, aligned right, without colliding with Manuscript ID, Certificate No, DOI, or the separator rule.
- [x] Keep the typography and gold/navy/muted colors consistent with the current IJIDCR style.

### 4.3 Shared output and regeneration behavior

- [x] Prefer one shared metadata formatter/helper for the label and range formatting so both source paths show the exact same wording.
- [x] If a common PDF post-processing step is used after DOCX conversion, ensure it can position the metadata consistently and does not cover existing text. Do not blindly overlay a white rectangle across an unmeasured region.
- [x] The article PDF generation context must include the active published volume-book range for that publication.
- [x] When the complete volume is released, regenerate each included standalone article PDF so the first page shows its newly assigned range.
- [x] When reprocessing a published article after volume release, retain its existing `Volume Pagination` unless the currently published volume snapshot assigns a different range.
- [x] Ensure a failed article PDF regeneration does not remove the previous working PDF or make the article unavailable.
- [x] Do not re-run DOI allocation, Crossref deposit, acceptance notifications, or certificate generation merely because the PDF is being updated with pagination.
- [x] Update publication generation status/diagnostics and audit log entries as appropriate.

### 4.4 Expected individual PDF metadata appearance

Use a three-part metadata row, visually balanced with the current sample:

| Left | Middle | Right |
|---|---|---|
| `Article ID: IJIDCR-26-00009` | `Vol. 1, Issue 1 (2026)` | `Volume Pagination: 3–4` |

- [x] Check at the actual PDF page size and at 100% zoom.
- [x] Ensure the right-side field does not push the Article ID off the page or collide with the Volume/Issue text.
- [x] If the row cannot fit with the current font size, make a small typography/spacing adjustment while retaining the agreed one-row design. Only wrap as a documented fallback if the actual journal template cannot support one row cleanly.

**Phase 4 exit criteria:** After release, both DOCX-origin and PDF-origin standalone article PDFs show the same correct `Volume Pagination` value on the first page; unassigned articles do not show fabricated page values.

## Phase 5 — Volume finalization, release workflow, and backend API

### 5.1 Lifecycle

Implement a controlled lifecycle such as:

`Draft → Generating → Ready → Published`

with `Failed` for build errors and `Superseded` for an older version replaced by a newer published version.

- [x] `Draft`: the volume's candidate articles and ordering can be reviewed; the book is not public.
- [x] `Generating`: a build is running; duplicate builds must be rejected or safely deduplicated.
- [x] `Ready`: generated PDF and page ranges passed validation, but the editor/admin has not released the book publicly.
- [x] `Published`: the volume book is public and the matching individual article PDFs must carry the active `Volume Pagination` values.
- [x] `Failed`: the build failed; the diagnostic is available to authorized users; nothing new is public.
- [x] `Superseded`: an older version has been replaced and is not the current public version, but its record/audit history remains.

### 5.2 Validation before finalization

- [x] Require at least one eligible published article.
- [x] Require every selected article to have a valid, accessible, final individual PDF (`document_status = 'ready'` and a valid `document_file_id`, subject to current schema behavior).
- [x] Block finalization if any selected PDF is missing, corrupt, inaccessible, or not actually a PDF.
- [x] Display excluded articles and the reason they are excluded. Do not silently omit published papers from the complete volume.
- [x] Confirm the selected articles belong to the same publication year and volume.
- [x] Confirm each article appears exactly once and that the order has no duplicates or gaps.
- [x] Confirm the page calculation is complete and every article has a valid start/end range.
- [x] Preview the table of contents and the total page count before the final release action.

### 5.3 Finalization and publication safety

- [x] Use a database transaction and row/advisory locking keyed to `(publication_year, volume)` to prevent two users/workers from releasing the same volume concurrently.
- [x] Persist an immutable volume-book article snapshot for the generated version.
- [x] Generate the combined PDF and upload it before switching the public current-version pointer.
- [x] Verify the uploaded asset exists and its checksum/size match the generated buffer before marking it ready.
- [x] Publish the new book and update its article range snapshot in one transaction.
- [x] Regenerate individual article PDFs with the newly assigned metadata. Track each regeneration result and do not report the overall release as fully complete while included articles still have stale PDFs.
- [x] If an individual PDF update fails after the volume PDF is safely published, expose a clear partial-completion status and retry action. Keep the already valid prior individual PDF available until its replacement is ready.
- [x] Make retries idempotent. A retry must not create duplicate article memberships, duplicate current books, or extra public assets.
- [x] When a released volume is changed (article added/removed/reordered or its final PDF changes), require an explicit new-version rebuild/release. Do not silently change page ranges on a published volume.
- [x] Keep the older published version and its metadata until the new version has passed validation and is atomically made current.

### 5.4 API endpoints

Follow the existing routing and response conventions. Suggested endpoint capabilities (names can be adapted to the repository):

**Protected editor/admin endpoints**

- [x] List volumes and their current book status.
- [x] Get a volume's candidate published articles, current PDFs, page counts, and validation errors.
- [x] Create/update a draft volume order.
- [x] Preview calculated page ranges and table of contents.
- [x] Generate a volume-book version.
- [x] Publish/release a ready volume-book version.
- [x] Retry a failed generation or failed individual PDF pagination update.
- [x] Rebuild a published volume as a new version.
- [x] View generation status and diagnostics.

**Public endpoints**

- [x] List only current published volume books.
- [x] Get one released volume book by year and volume.
- [x] Return its view/download URLs, article count, total article pages, and relevant publication metadata.
- [x] Never return draft, generating, ready-but-unpublished, failed, or superseded books as the current public book.

### 5.5 Authorization

- [x] Restrict generation, ordering, finalization, release, rebuild, and retry actions to authorized editorial roles.
- [x] Recommended policy: Editors manage the scholarly contents/order and initiate release; Admins can manage/override/retry as authorized by the current role model. Implement the exact role checks consistently with existing `/api/editorial` and `/api/admin` routes.
- [x] Do not expose a volume-book upload, delete, or publication action to Author, Peer Reviewer, or anonymous users.
- [x] Record the acting user and important lifecycle transitions in the existing workflow/audit logging approach.

**Phase 5 exit criteria:** An authorized editor/admin can preview, finalize, publish, inspect, and safely retry a volume book. Public endpoints reveal only a fully released current volume.

## Phase 6 — Admin/editor interface

- [x] Add a dedicated **Volume Management** or **Volume Books** page. Do not overload the individual Published Documents table with every volume-book action.
- [x] Register the page in `client/src/router/AppRouter.jsx` with the correct protected roles.
- [x] Add a navigation entry in `client/src/layouts/DashboardLayout.jsx` for the appropriate editorial/admin users.
- [x] Add API client methods in `client/src/services/adminService.js` or the appropriate editorial service module.
- [x] Show volumes grouped by publication year and volume number.
- [x] For each volume, show status, issue(s), number of eligible published articles, articles with missing PDFs, total article pages, current version, generation date, and public release date.
- [x] Provide a list of eligible papers containing article title, submission/article ID, issue, publication date, PDF status, actual PDF page count, order, and computed page range.
- [x] Allow the authorized user to reorder papers before finalization. Provide accessible move-up/move-down controls even if drag-and-drop is also implemented.
- [x] Show a clear preview of the table of contents and calculated ranges before the user confirms finalization.
- [x] Disable the Generate/Publish action while required PDFs are missing or validation has failed.
- [x] Separate **Generate/Preview** from **Publish/Release**. Generating a PDF must not make it public automatically.
- [x] Show progress/status for generation and standalone article PDF pagination updates.
- [x] Provide a retry action for failed generation or failed individual article PDF regeneration.
- [x] Provide a clear rebuild/new-version action for an already published volume. Explain that changing article order/membership can alter later page ranges.
- [x] Confirm destructive or public release actions with an explicit confirmation dialog.
- [x] Keep error messages actionable and avoid exposing internal stack traces to the browser.

**Phase 6 exit criteria:** An editor/admin can manage a full volume without manually calculating page ranges or editing PDFs.

## Phase 7 — Public Current Issue, Archives, and article details

### 7.1 Public article API data

- [x] Extend `getPublishedArticles()` and `getPublishedArticleById()` in `server/src/modules/public/public.service.js` to include the active published volume-book membership range.
- [x] Return separate numeric fields such as `volume_start_page` and `volume_end_page` plus a formatted display field such as `volume_pagination_label`.
- [x] Return volume-book URL/metadata only when the associated book version is current and published.
- [x] Keep article queries working when no volume book exists yet; range and book URL should be `null`, not fabricated.
- [x] Ensure `getFeaturedArticles()` remains compatible. Add volume pagination only if the frontend needs it; avoid unnecessary query complexity.
- [x] Keep the public DOI visibility rules that currently depend on production registration.

### 7.2 Current Issue page

- [x] Update `client/src/features/public/CurrentIssue.jsx`.
- [x] Remove the current misleading use of `submission_number` as the article `pages` value.
- [x] Show the article's volume range when it exists, for example `Volume Pagination: 3–4` or a compact `pp. 3–4` label with an accessible full label.
- [x] Add a clearly labeled **Download Complete Volume** or **Download Complete Issue** link/button for the matching released volume book.
- [x] Do not show the volume-book download control while the volume is draft, generating, ready-but-unpublished, or failed.
- [x] Replace static current-volume assumptions only as needed to display the latest released volume accurately; do not regress the existing journal layout.

### 7.3 Archives page

- [x] Update `client/src/features/public/Archives.jsx`.
- [x] Keep the existing article grouping by volume and issue.
- [x] Add a download/view link for the complete volume book on the correct volume archive entry.
- [x] Show each article's Volume Pagination in the article listing when assigned.
- [x] Ensure older volumes without a generated book continue to display normally and do not show broken download links.

### 7.4 Article Details page

- [x] Update `client/src/features/public/ArticleDetails.jsx` to show the page range with the publication's volume/issue/year citation details when assigned.
- [x] Do not confuse the standalone PDF's local page numbering with Volume Pagination.
- [x] Preserve existing DOI, author, abstract, and PDF view/download functionality.

**Phase 7 exit criteria:** Readers can download the complete released volume from Current Issue/Archives and can see the correct volume page range on each individual article's public details.

## Phase 8 — Tests and quality assurance

### 8.1 Unit tests

- [x] Test a three-paper, two-pages-each example: ranges `1–2`, `3–4`, `5–6`.
- [x] Test variable page counts: 4, 3, 6 → ranges `1–4`, `5–7`, `8–13`.
- [x] Test a single article.
- [x] Test several issues within one volume and confirm page numbering remains continuous across the volume according to the agreed rule.
- [x] Test manual ordering and deterministic fallback ordering.
- [x] Test invalid page counts, zero-page PDFs, empty buffers, corrupt PDFs, missing files, inaccessible Cloudinary assets, and non-PDF files.
- [x] Test duplicate article membership and duplicate order rejection.
- [x] Test `Volume Pagination` formatting, including the en dash and absent/unassigned values.

### 8.2 PDF rendering tests

- [x] Generate an individual PDF from a DOCX source with no assigned range and confirm the existing metadata still renders correctly.
- [x] Generate an individual PDF from a DOCX source with an assigned range and confirm `Volume Pagination: 3–4` appears on the first page in the agreed right-side position.
- [x] Repeat the test for a PDF-source manuscript.
- [x] Confirm the metadata is not accidentally added to every page.
- [x] Confirm no overlap with the Article ID, Volume/Issue, DOI, journal logo, Crossref logo, or separator lines.
- [x] Confirm existing fonts, logos, links, author details, and copyright information remain intact.
- [x] Confirm standalone article local page numbering remains unchanged.
- [x] Confirm combined volume page labels are continuous and do not conflict with article-local footers.
- [x] Confirm the table of contents matches the exact page ranges in the merged PDF.
- [x] Confirm the combined PDF opens in common PDF viewers and retains selectable text/vector quality.

### 8.3 Integration and failure tests

- [x] Test end-to-end creation of a volume from real test article PDFs.
- [x] Test public API visibility before and after release.
- [x] Test unauthorized user attempts to generate, reorder, publish, rebuild, or retry a volume.
- [x] Test two concurrent finalization requests for the same volume; only one should win.
- [x] Test generation failure before upload, upload failure, database failure after upload, and individual article PDF regeneration failure.
- [x] Confirm old valid volume assets and article PDFs remain usable when a new version fails.
- [x] Test retry behavior and ensure retries do not create duplicates.
- [x] Test a newly published article added after a volume release; it must not silently change the released book. It must be included through an explicit new-version rebuild.
- [x] Test deleting an article or changing its volume metadata after release. The system must detect that the published volume snapshot is stale and require a controlled rebuild; it must not silently leave incorrect ranges.
- [x] Test Cloudinary view/download URLs and public PDF delivery.
- [ ] Test the Current Issue, Archives, and Article Details pages on desktop and mobile widths.

### 8.4 Regression tests

- [x] Run the existing publication tests, particularly `server/src/modules/publications/published-manuscript.test.js` and `publication-docx.renderer.test.js`.
- [x] Run the complete backend test suite using `npm test` in `server/`.
- [x] Run backend lint/build checks using the repository scripts.
- [x] Run the client build and relevant lint checks.
- [x] Confirm ordinary article publishing still works without a volume book.
- [x] Confirm DOI/Crossref statuses, DOI links, certificate generation, and editorial notifications have not been triggered or altered by volume PDF generation.

**Phase 8 exit criteria:** All new tests pass, existing publication behavior remains intact, failure paths are safe, and real PDFs have been visually reviewed.

## Phase 9 — Backfill, deployment, and first volume release

- [ ] Do not assign page ranges through a blind migration or a script that guesses ordering/page counts.
- [ ] Deploy the additive database migration using the project's normal deployment procedure.
- [ ] Back up the production database and ensure existing Cloudinary individual PDFs remain available before enabling volume release.
- [ ] Run a read-only/dry-run preview for the first eligible volume. List every article, PDF readiness, actual PDF page count, order, and proposed range.
- [ ] Resolve missing/failed individual PDFs before finalization.
- [ ] Have the editor/admin review the order and table of contents.
- [ ] Generate and inspect the volume book in a non-public/ready state first.
- [ ] Verify the first and last article pages, contents page, page numbering, links, and total PDF page count.
- [ ] Release the first volume only after successful validation.
- [ ] Verify each standalone article PDF now displays the correct `Volume Pagination` label and that its download link still works.
- [ ] Verify public Current Issue and Archives links resolve to the new volume book.
- [ ] Monitor generation diagnostics and storage usage after the first release.
- [ ] Document the normal editorial procedure for future volume closing and re-release.

**Phase 9 exit criteria:** At least one test/staging volume and the first approved production volume have been generated, validated, released, and checked from the public website.

---

## 3. API/data contract expectations

Adapt names to current project conventions, but preserve these semantics.

### Public article response additions

```json
{
  "volume": 1,
  "issue": 1,
  "publication_year": 2026,
  "volume_start_page": 3,
  "volume_end_page": 4,
  "volume_pagination_label": "Volume Pagination: 3–4",
  "volume_book": {
    "status": "published",
    "download_url": "<generated public URL>",
    "view_url": "<generated public URL>"
  }
}
```

- The above is a contract example, not a hard-coded response.
- When no currently published volume book exists, the range fields and `volume_book` must be `null`.
- URLs must be generated from stored Cloudinary references using the repository's storage helpers. Do not store or hard-code a temporary signed URL as the persistent identifier.

### Volume preview response expectations

- [x] Identify `(publication_year, volume)`.
- [x] Include book lifecycle state and version.
- [x] Include each article's publication/manuscript ID, title, issue, article order, source PDF readiness, actual page count, proposed start page, and proposed end page.
- [x] Include missing/invalid PDF errors and a `can_finalize`/equivalent boolean.
- [x] Include total article count, total article pages, front-matter page count, and estimated final book page count.

### Status semantics

- [x] Distinguish PDF generation from public release.
- [x] Distinguish a volume PDF ready for review from a currently published book.
- [x] Distinguish a fully complete release from a partial release where one or more standalone article PDFs still need the new pagination metadata.

---

## 4. Acceptance criteria — feature is complete only when all are true

- [x] Each eligible research paper remains independently downloadable as a PDF.
- [x] An authorized editor/admin can collect all published articles for a volume and control their order.
- [x] The complete volume PDF contains the cover/front matter, table of contents, and every selected final article PDF exactly once.
- [x] The table of contents displays correct titles and page ranges.
- [x] The combined volume's article pages are numbered continuously from 1 across the whole volume.
- [x] Page ranges are calculated from actual PDF page counts, never assumptions.
- [x] Each individual paper's first page displays `Volume Pagination: start–end` near the `Vol. X, Issue Y (YEAR)` metadata, aligned on the right side of the same row.
- [x] Both DOCX-origin and PDF-origin individual publications display the same metadata treatment.
- [x] Individual PDF local page numbering remains distinct from volume pagination.
- [x] Public Current Issue and Archives pages provide the complete volume PDF download after release.
- [x] Public article details/listings can show the volume range when available.
- [x] Draft/failed/unreleased volume books are private.
- [x] Rebuilds are versioned and do not silently corrupt an already released volume or its article page ranges.
- [x] DOI/Crossref registration, certificates, and normal article publication remain unchanged.
- [x] New and existing relevant tests pass, and the PDFs have been visually inspected.

---

## 5. Required final report from the AI agent

When implementation is complete, provide a concise engineering report containing:

1. **Files added:** New services, renderers, routes, UI components, tests, and migrations.
2. **Files modified:** Existing publication renderer/service, public API, Current Issue, Archives, Article Details, admin/editor screens, and API clients.
3. **Database changes:** Migration number, new tables/columns/indexes, and rollback behavior.
4. **PDF generation flow:** How page counts are read, how ranges are assigned, how the contents page is built, and how article PDFs are merged.
5. **Individual PDF update:** Exactly how `Volume Pagination` is positioned in DOCX-origin and PDF-origin PDFs.
6. **Storage:** Cloudinary folder/public ID format and how prior versions are retained.
7. **Authorization:** Which roles can preview, finalize, publish, rebuild, and retry.
8. **Test results:** Commands run and pass/fail counts. Identify any pre-existing failing tests separately.
9. **Manual PDF QA:** Provide the test volume composition, actual article page counts, calculated ranges, and screenshots or visual confirmation of both the combined book and individual article first pages.
10. **Deployment steps:** Required migration and environment/deployment actions, plus the recommended safe procedure for releasing the first real volume.
11. **Known limitations:** Clearly list any feature or edge case not completed. Do not claim the feature is complete if any acceptance criterion remains unmet.

---

## Final instruction to the implementation agent

Implement this feature as an extension to IJIDCR's current publication engine. The central requirement is that **one released volume book and all of its separate article PDFs must share the same authoritative volume-wide pagination**. The combined book's contents page, continuous page numbers, stored article ranges, and each standalone article's `Volume Pagination` label must all be generated from the same finalized article order and actual PDF page counts. Never let the combined book and individual article PDFs disagree.
