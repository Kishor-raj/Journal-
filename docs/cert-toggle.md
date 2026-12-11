# IJIDCR – Implement Global Certificate Generation and Email Notification Toggle

## Project
International Journal of Intelligent Digital Computing Research (IJIDCR)

## Feature
Add an independent Certificate Generation ON/OFF toggle to the Admin Settings, following the existing Crossref toggle implementation pattern.

## 1. Objective

Currently, when an editor publishes an accepted research manuscript, the system generates the author's publication certificate and sends a certificate-available email.

The client requires an administrative control to enable or disable this process globally.

Add a new setting:

**Certificate Generation: ON / OFF**

This toggle must control both:

1. Certificate PDF generation.
2. Certificate-available email notifications to eligible authors.

### Expected behavior

**When the toggle is OFF:**
- Certificates must not be generated.
- Certificate-available emails must not be sent.
- Certificate numbers must still be allocated and reserved for eligible published manuscripts.
- Certificate records must be maintained with a pending generation status.
- No certificate request or notification must be lost.

**When the toggle is turned ON again:**
- Automatically identify all eligible certificates that were not generated while the toggle was OFF.
- Generate their certificate PDFs.
- Send certificate-available emails to the appropriate authors.
- Update the certificate and email statuses after successful processing.
- Process pending certificates automatically without requiring the administrator to publish the manuscript again or manually trigger each certificate.

The existing publication workflow and Crossref functionality must remain independent of this setting.

---

# 2. Phase 1 – Inspect Existing Implementation

- [x] Inspect the existing Admin Settings page.
- [x] Locate the existing Crossref ON/OFF toggle implementation.
- [x] Identify how the Crossref setting is stored and retrieved.
- [x] Inspect the existing manuscript publication workflow.
- [x] Locate the certificate number allocation logic.
- [x] Locate the certificate PDF generation service.
- [x] Identify the certificate template and existing PDF generation library.
- [x] Locate the certificate-available email notification service.
- [x] Identify the existing email provider and delivery implementation.
- [x] Inspect the certificate database model and its relationships with manuscripts and authors.
- [x] Determine how certificate generation and email delivery statuses are tracked.

Reuse the existing architecture and patterns wherever possible.

Do not modify the existing Crossref functionality.

---

# 3. Phase 2 – Add Certificate Generation Toggle in Admin Settings

Add a new independent toggle next to the existing Crossref settings.

### Admin Settings UI

Display:

**Crossref Registration**

Existing ON/OFF toggle.

**Certificate Generation**

New ON/OFF toggle.

Requirements:

- [x] Follow the existing Crossref toggle's UI design.
- [x] Use a separate setting for Certificate Generation.
- [x] Allow only authorized administrators to change the setting.
- [x] Persist the toggle value in the database or existing system configuration.
- [x] Load the saved setting when the Admin Settings page opens.
- [x] Ensure the setting remains unchanged after refreshing the page or logging out and back in.
- [x] Display the current ON/OFF status clearly.
- [x] Show a confirmation or notification when the setting is successfully updated.
- [x] Handle API failures without displaying an incorrect toggle state.

**Important:** Certificate Generation and Crossref Registration must be completely independent settings.

Turning OFF Crossref must not disable certificate generation, and turning OFF certificate generation must not disable DOI registration.

---

# 4. Phase 3 – Implement Certificate Number Allocation

This is a critical requirement.

Certificate numbers must continue to be allocated even when Certificate Generation is OFF.

Use the existing IJIDCR/ASGARD certificate numbering format.

Example:

`ARFI-26-CS-000001`

Requirements:

- [x] Allocate a unique certificate number when an eligible manuscript is successfully published.
- [x] Allocate the certificate number regardless of whether Certificate Generation is ON or OFF.
- [x] Reserve the allocated number in the database.
- [x] Associate the certificate number with the correct manuscript and certificate recipient.
- [x] Prevent duplicate certificate number allocation.
- [x] Use an atomic database transaction or sequence-based allocation mechanism.
- [x] Ensure concurrent manuscript publications cannot receive the same certificate number.
- [x] Never reuse an already allocated certificate number, including numbers belonging to pending or failed certificates.
- [x] Preserve previously assigned certificate numbers during retries and regeneration.

**Important:** Turning OFF certificate generation must not stop certificate number allocation.

The number is reserved at publication time, while PDF generation and email delivery can happen later.

---

# 5. Phase 4 – Implement OFF Toggle Behavior

When the administrator turns Certificate Generation OFF:

### On new manuscript publication

- [x] Allow the editor to publish accepted manuscripts normally.
- [x] Allocate the certificate number.
- [x] Create and save the corresponding certificate record.
- [x] Mark PDF generation as PENDING.
- [x] Mark email notification as PENDING.
- [x] Do not generate the certificate PDF.
- [x] Do not send the certificate-available email.
- [x] Do not mark the certificate as generated or emailed.
- [x] Preserve the certificate number and recipient information.

### Expected database state

| Field | Expected value |
|---|---|
| Certificate number | Allocated |
| Certificate status | PENDING |
| PDF generation status | PENDING |
| Email notification status | PENDING |
| Generated PDF reference | NULL |
| Email sent timestamp | NULL |

The existing manuscript publication must still complete successfully.

The OFF toggle must affect only certificate generation and its notification email, not the publication itself.

---

# 6. Phase 5 – Implement Automatic Pending Certificate Processing

When the administrator changes Certificate Generation from OFF to ON, the system must automatically process all eligible pending certificates.

### Required workflow

1. Detect that Certificate Generation has been enabled.
2. Retrieve all eligible certificate records whose PDFs have not been generated.
3. Validate their manuscript publication status and certificate recipient information.
4. Generate each certificate PDF using its previously allocated certificate number.
5. Store the generated PDF using the existing storage infrastructure.
6. Update the certificate PDF reference and generation status.
7. Send the certificate-available email to the appropriate author or authors.
8. Update email delivery status after successful sending.
9. Mark the entire certificate workflow as completed only after both required operations succeed.

### Example

While the toggle is OFF, three manuscripts are published.

| Manuscript | Certificate number | PDF status | Email status |
|---|---|---|---|
| Paper 1 | ARFI-26-CS-000001 | Pending | Pending |
| Paper 2 | ARFI-26-CS-000002 | Pending | Pending |
| Paper 3 | ARFI-26-CS-000003 | Pending | Pending |

The administrator turns Certificate Generation ON.

The system automatically:

- Generates all three certificate PDFs.
- Uses the existing allocated certificate numbers.
- Stores the certificate documents.
- Sends the certificate-available emails.
- Updates the relevant database statuses.

The administrator must not need to reopen or republish these manuscripts.

### Processing requirements

- [x] Trigger pending processing automatically when the setting changes from OFF to ON.
- [x] Process all eligible pending records, not only the latest manuscript.
- [x] Support multiple pending certificates.
- [x] Use background jobs or the existing job-processing architecture where appropriate.
- [x] Provide safe retry handling.
- [x] Track processing progress.
- [x] Do not lose pending records if the server restarts.
- [x] Continue processing outstanding records after a temporary failure.
- [x] Do not allocate new certificate numbers during retry processing.

---

# 7. Phase 6 – Certificate PDF Generation

Reuse the existing certificate generation implementation.

- [x] Preserve the existing certificate template.
- [x] Preserve the existing journal and publisher branding.
- [x] Include the correct author's name.
- [x] Include the correct manuscript title.
- [x] Include the corresponding certificate serial number.
- [x] Preserve other existing certificate metadata.
- [x] Generate the PDF using the previously allocated certificate number.
- [x] Store the generated PDF using the existing storage service.
- [x] Save the generated PDF reference in the certificate record.
- [x] Prevent duplicate certificate documents during retries.
- [x] Validate the generated PDF before marking the generation successful.

Do not redesign the certificate template unless required for compatibility.

---

# 8. Phase 7 – Certificate-Available Email Integration

The same toggle must control certificate-available email notifications.

### When OFF

- [x] Do not send certificate-available emails.
- [x] Keep the email notification status PENDING.
- [x] Preserve recipient email addresses.
- [x] Do not mark an email as sent when it has not been sent.

### When ON

After successful certificate PDF generation:

- [x] Send the existing certificate-available email template.
- [x] Send the email to the correct eligible author or authors using the existing recipient-selection rules.
- [x] Include the certificate PDF or its secure download link, following the existing email design.
- [x] Include the correct manuscript details.
- [x] Include the allocated certificate number where appropriate.
- [x] Record the email delivery attempt and result.
- [x] Mark the email as SENT only after the email provider accepts the send request.
- [x] Preserve the existing email template and branding.

**Important:** Certificate PDF generation must succeed before sending its certificate-available notification.

---

# 9. Phase 8 – Track Certificate and Email Status Independently

Certificate generation and email delivery are two separate operations.

Use the existing database structure where possible. Extend it only when necessary.

Recommended status tracking:

| Operation | Possible status |
|---|---|
| Certificate PDF | PENDING / PROCESSING / GENERATED / FAILED |
| Email notification | PENDING / SENDING / SENT / FAILED |
| Overall certificate workflow | PENDING / PROCESSING / COMPLETED / FAILED |

Requirements:

- [x] Track certificate PDF generation status independently.
- [x] Track email delivery status independently.
- [x] Track generation timestamps.
- [x] Track email sent timestamps.
- [x] Track relevant error messages.
- [x] Preserve successfully generated PDFs when email delivery fails.
- [x] Allow the email operation to retry without regenerating an already valid PDF.
- [x] Allow PDF generation to retry without allocating a new certificate number.

For example, if the PDF is generated successfully but the email provider temporarily fails, the next retry should send the existing certificate rather than create a duplicate certificate.

---

# 10. Phase 9 – Prevent Duplicate Certificates and Emails

Idempotency is essential.

- [x] Ensure each eligible manuscript/recipient combination receives only its intended certificate.
- [x] Ensure repeated toggle ON operations do not generate duplicate certificates.
- [x] Ensure repeated background jobs do not allocate additional certificate numbers.
- [x] Ensure an email already successfully sent is not sent again during normal retry processing.
- [x] Use unique database constraints or idempotency keys where appropriate.
- [x] Handle concurrent pending-certificate processing safely.
- [x] Make background job claiming atomic.
- [x] Handle server crashes and job recovery.
- [x] Provide an audit trail of generation and notification attempts.

If the email provider returns an ambiguous result, avoid blindly resending without checking the available delivery record or provider capability.

---

# 11. Phase 10 – Handle Failures and Toggle Changes Safely

### Scenario A – PDF generation failure

- Keep the certificate number reserved.
- Mark PDF generation as FAILED.
- Keep email notification PENDING.
- Allow safe regeneration.

### Scenario B – Email sending failure

- Preserve the successfully generated certificate PDF.
- Mark email notification as FAILED.
- Allow email-only retry.
- Do not regenerate the certificate unnecessarily.

### Scenario C – Server restart while processing pending certificates

- Preserve all certificate and notification statuses.
- Recover unfinished jobs safely.
- Continue processing eligible pending records.

### Scenario D – Administrator turns OFF during processing

- Prevent new certificate processing from starting after the OFF state is recognized.
- Handle already-running generation and email operations safely.
- Do not mark unfinished operations as completed.
- Leave remaining eligible records pending for the next ON transition.

### Scenario E – Administrator turns ON repeatedly

- Do not start duplicate processing jobs.
- Check for existing active processing jobs.
- Ensure pending records are processed only once successfully.

---

# 12. Phase 11 – Testing and Validation

### Test 1 – Toggle OFF

1. Turn Certificate Generation OFF.
2. Publish an accepted research manuscript.
3. Verify that publication succeeds.
4. Verify that the certificate number is allocated.
5. Verify that no PDF is generated.
6. Verify that no certificate-available email is sent.
7. Verify that both generation and email statuses remain PENDING.

### Test 2 – Toggle ON after pending certificates exist

1. Publish three eligible manuscripts while the toggle is OFF.
2. Verify that all three certificate numbers are allocated.
3. Turn Certificate Generation ON.
4. Verify that all three pending PDFs are generated automatically.
5. Verify that all three certificate-available emails are sent.
6. Verify that every certificate uses its previously allocated number.
7. Verify that all statuses are updated correctly.

### Test 3 – Normal publication while ON

1. Turn Certificate Generation ON.
2. Publish a new accepted manuscript.
3. Verify that the certificate is generated automatically.
4. Verify that the certificate-available email is sent.
5. Verify that the certificate number is unique.

### Test 4 – PDF failure

1. Turn the toggle OFF.
2. Publish a manuscript.
3. Turn the toggle ON.
4. Simulate a PDF generation failure.
5. Verify that the number remains reserved.
6. Verify that the email is not sent.
7. Retry and verify successful generation and notification.

### Test 5 – Email failure

1. Generate a certificate successfully.
2. Simulate email sending failure.
3. Verify that the generated PDF remains available.
4. Retry email delivery.
5. Verify that the existing PDF is reused.
6. Verify that no duplicate certificate is created.

### Test 6 – Repeated ON/OFF operations

1. Turn the toggle OFF.
2. Publish eligible manuscripts.
3. Turn it ON.
4. Turn it OFF and ON again.
5. Verify that successful certificates and emails are not duplicated.

### Test 7 – Multiple authors

- Verify the existing certificate recipient rules.
- Ensure each eligible author receives the correct certificate and notification, according to the existing implementation.
- Ensure certificate numbers remain unique and correctly associated.

### Test 8 – Existing functionality

- [x] Verify the existing Crossref toggle still works.
- [x] Verify DOI registration is unaffected.
- [x] Verify the manuscript publication workflow is unaffected.
- [x] Verify existing certificate templates.
- [x] Verify certificate downloads.
- [x] Verify existing email notifications unrelated to certificate availability.

---

# 13. Phase 12 – Final Acceptance Criteria

The implementation is complete only when:

- [x] A separate Certificate Generation toggle is available in Admin Settings.
- [x] The toggle state persists correctly.
- [x] Turning OFF prevents certificate PDF generation.
- [x] Turning OFF prevents certificate-available email notifications.
- [x] Certificate numbers are allocated even when the toggle is OFF.
- [x] Pending certificate records are maintained.
- [x] Turning ON automatically processes all eligible pending certificates.
- [x] Certificate PDFs are generated using their original allocated numbers.
- [x] Certificate-available emails are sent after successful PDF generation.
- [x] Previously generated certificates are not duplicated.
- [x] Successfully sent emails are not duplicated.
- [x] Failed operations can be retried independently.
- [x] Server restarts do not lose pending operations.
- [x] Crossref registration remains completely independent.
- [x] Existing manuscript publication and certificate functionality remain operational.

---

# 14. Important Instructions to the AI Coding Agent

1. Inspect the existing Crossref toggle and use its implementation pattern for the new setting.
2. Keep Certificate Generation separate from Crossref Registration.
3. Do not stop certificate number allocation when the toggle is OFF.
4. Allocate and reserve certificate numbers at manuscript publication time.
5. Do not generate PDFs or send certificate-available emails while the toggle is OFF.
6. Automatically process all pending eligible certificates when the toggle is enabled.
7. Preserve the allocated certificate number during every retry.
8. Generate the PDF before sending its availability email.
9. Track PDF generation and email delivery statuses separately.
10. Implement idempotent processing to prevent duplicate documents and emails.
11. Use the existing certificate template, email template and storage infrastructure.
12. Do not require the editor to republish manuscripts when the toggle is enabled.
13. Do not claim successful email delivery merely because a background job was created.
14. Test toggle changes, failures, server restarts and repeated processing before deployment.

## Final Expected Result

**Certificate Generation OFF:**

A manuscript is published → Certificate number is allocated → Certificate PDF is not generated → Certificate email is not sent → Record remains pending.

**Certificate Generation ON:**

The system automatically finds pending records → Generates the certificates → Sends the certificate-available emails → Updates the status of each operation.

**Final objective:** Give IJIDCR administrators independent control over certificate PDF generation and certificate-available email notifications without losing allocated certificate numbers, pending certificate records or publication data.