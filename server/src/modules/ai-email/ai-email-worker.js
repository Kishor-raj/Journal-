import pool from '../../config/db.js'
import { env } from '../../config/env.js'
import { classifyEmail, generateReply, isConfigured as isGroqConfigured } from '../../services/groq/index.js'
import { retrieveRelevantKnowledge, formatKnowledgeForPrompt } from '../../services/ai/knowledge.js'
import { evaluateSafety, logSafetyDecision } from '../../services/ai/safety.js'
import { evaluateAutoReply } from '../../services/ai/autoReplyRules.js'
import { executeToolCall, logToolCall, BACKEND_TOOLS } from '../../services/ai/tools.js'
import { logAiEmailEvent } from '../../services/ai/audit.js'
import { sendReplyViaHostinger } from './ai-email-sender.service.js'
import { markReplySent, markReplyFailed } from './ai-email-approval.service.js'
import { extractCleanEmail } from '../email/email.utils.js'

const MAX_RETRY_ATTEMPTS = 3
const RETRY_BACKOFF = [0, 30_000, 120_000]
const AUTO_SEND_CATEGORIES = ['SUBMISSION_GUIDELINES', 'JOURNAL_INFORMATION', 'GENERAL_QUESTION', 'MANUSCRIPT_STATUS', 'REVISION_STATUS', 'REVIEW_STATUS']

function extractReplyTo(data) {
  if (!data || typeof data !== 'object') return null

  const candidates = [
    data?.reply_to,
    data?.replyTo,
    data?.reply_to_email,
    data?.replyToEmail,
    data?.headers?.['reply-to'],
    data?.headers?.['Reply-To'],
    data?.headers?.['reply_to'],
  ].filter((v) => v !== null && v !== undefined)

  for (const candidate of candidates) {
    const email = extractCleanEmail(candidate)
    if (email) return email
  }

  return null
}

const CONTACT_EMAIL_PATTERN = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i

function extractContactInquiryEmail({ subject, bodyText }) {
  const text = String(bodyText || '')
  const subj = String(subject || '')

  const isContactInquiry =
    subj.toLowerCase().includes('new contact inquiry') ||
    text.toLowerCase().includes('new contact inquiry')

  if (!isContactInquiry) return null

  const match = text.match(
    /^Email:\s*([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})\s*$/im
  )

  return match ? extractCleanEmail(match[1]) : null
}

function extractReplyToFromMetadata(rawMetadata) {
  if (!rawMetadata || typeof rawMetadata !== 'object') return null

  const candidates = [
    rawMetadata.reply_to,
    rawMetadata.replyTo,
    rawMetadata.reply_to_email,
    rawMetadata.replyToEmail,
    rawMetadata.headers?.['reply-to'],
    rawMetadata.headers?.['Reply-To'],
    rawMetadata.headers?.['reply_to'],
  ]

  for (const candidate of candidates) {
    const email = extractCleanEmail(candidate)
    if (email && CONTACT_EMAIL_PATTERN.test(email)) return email
  }

  return null
}

function getAiReplyRecipient(emailData) {
  if (!emailData || typeof emailData !== 'object') return null

  const contactInquiryEmail = extractContactInquiryEmail({
    subject: emailData.subject,
    bodyText: emailData.body_text,
  })
  if (contactInquiryEmail && CONTACT_EMAIL_PATTERN.test(contactInquiryEmail)) return contactInquiryEmail

  const storedReplyTo = extractCleanEmail(emailData.reply_to_email)
  if (storedReplyTo && CONTACT_EMAIL_PATTERN.test(storedReplyTo)) return storedReplyTo

  const metadataReplyTo = extractReplyToFromMetadata(emailData.raw_metadata)
  if (metadataReplyTo) return metadataReplyTo

  const originalSender = extractCleanEmail(emailData.from_email)
  if (originalSender && CONTACT_EMAIL_PATTERN.test(originalSender)) return originalSender

  return null
}

function isJournalOwnMailbox(email) {
  if (!email) return false
  const cleaned = String(email).trim().toLowerCase()
  const ownAddresses = [
    env.CONTACT_RECIPIENT_EMAIL,
    env.CONTACT_FROM_EMAIL,
    env.EMAIL_FROM_ADDRESS,
    env.EMAIL_REPLY_TO,
    env.HOSTINGER_MAILBOX,
  ]
    .filter(Boolean)
    .map((a) => extractCleanEmail(a).toLowerCase())

  return ownAddresses.includes(cleaned)
}

export async function fetchAndStoreEmail(event) {
  const payload = event.payload
  const data = payload?.data || payload
  if (!data || typeof data !== 'object') {
    throw new Error('No message data in webhook payload')
  }
  const messageId = data?.message_id || data?.messageId || data?.id
  const threadId = data?.thread_id
  const mailbox = data?.mailbox || data?.mailboxAddress || process.env.HOSTINGER_MAILBOX

  const eventType = String(event.event_type || '').toLowerCase()
  const isOutboundEvent = eventType === 'message.sent' || eventType === 'message.created'

  if (!messageId) throw new Error('No message_id in webhook payload')

  const existingEmail = await pool.query(`SELECT id FROM emails WHERE provider_message_id = $1`, [messageId])
  if (existingEmail.rows.length > 0) return { emailId: existingEmail.rows[0].id, duplicate: true }

  let threadRecord = null
  if (threadId) {
    const existingThread = await pool.query(
      `SELECT id FROM email_threads WHERE provider_thread_id = $1 AND provider = 'hostinger'`,
      [threadId]
    )
    if (existingThread.rows.length > 0) {
      threadRecord = existingThread.rows[0]
    } else {
      const newThread = await pool.query(
        `INSERT INTO email_threads (provider, provider_thread_id, mailbox, subject, from_email, last_message_at)
         VALUES ('hostinger', $1, $2, $3, $4, now()) RETURNING id`,
        [threadId, mailbox, data?.subject || null, data?.from || null]
      )
      threadRecord = newThread.rows[0]
    }
  } else {
    const newThread = await pool.query(
      `INSERT INTO email_threads (provider, mailbox, subject, from_email, last_message_at)
       VALUES ('hostinger', $1, $2, $3, now()) RETURNING id`,
      [mailbox, data?.subject || null, data?.from || null]
    )
    threadRecord = newThread.rows[0]
  }

  const toArray = Array.isArray(data?.to) ? data.to.join(', ') : (data?.to || mailbox)
  const ccArray = Array.isArray(data?.cc) ? (data.cc.length > 0 ? data.cc.join(', ') : null) : (data?.cc || null)
  const bodyText = data?.text || data?.body_text || data?.plainBody || null
  const bodyHtml = data?.html || data?.body_html || data?.htmlBody || null

  const rawFrom = data?.from || 'unknown@unknown.com'
  const cleanFrom = extractCleanEmail(rawFrom) || rawFrom

  const replyToEmail = extractReplyTo(data)

  let emailResult
  try {
    emailResult = await pool.query(
      `INSERT INTO emails (thread_id, provider_message_id, message_id, in_reply_to, from_email, reply_to_email, to_email, cc_email, subject, body_text, body_html, received_at, direction, raw_metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       ON CONFLICT (provider_message_id) WHERE provider_message_id IS NOT NULL DO NOTHING
       RETURNING id`,
      [
        threadRecord.id, messageId, data?.message_id || data?.messageId || messageId, data?.in_reply_to || null,
        cleanFrom, replyToEmail,
        toArray, ccArray,
        data?.subject || null, bodyText,
        bodyHtml, data?.date || data?.received_at || new Date().toISOString(),
        isOutboundEvent ? 'outbound' : 'inbound',
        JSON.stringify(data),
      ]
    )
  } catch (insertErr) {
    if (insertErr.code === '23505') {
      const existing = await pool.query(`SELECT id FROM emails WHERE provider_message_id = $1`, [messageId])
      if (existing.rows.length > 0) {
        return { emailId: existing.rows[0].id, duplicate: true }
      }
    }
    throw insertErr
  }

  if (emailResult.rows.length === 0) {
    const existing = await pool.query(`SELECT id FROM emails WHERE provider_message_id = $1`, [messageId])
    return { emailId: existing.rows[0].id, duplicate: true }
  }

  await pool.query(
    `UPDATE email_threads SET last_message_at = GREATEST(last_message_at, $1), subject = COALESCE(subject, $2) WHERE id = $3`,
    [data?.date || new Date(), data?.subject || null, threadRecord.id]
  )

  return { emailId: emailResult.rows[0].id, threadId: threadRecord.id, duplicate: false }
}

export async function runClassification(emailId) {
  if (!isGroqConfigured()) return { skipped: true, reason: 'groq_not_configured' }

  const emailResult = await pool.query(`SELECT * FROM emails WHERE id = $1`, [emailId])
  if (emailResult.rows.length === 0) throw new Error(`Email ${emailId} not found`)
  const email = emailResult.rows[0]

  const existing = await pool.query(
    `SELECT id FROM ai_email_processing WHERE email_id = $1 AND status = 'completed'`,
    [emailId]
  )
  if (existing.rows.length > 0) return { skipped: true, reason: 'already_classified' }

  await pool.query(
    `INSERT INTO ai_email_processing (email_id, status, started_at) VALUES ($1, 'processing', now()) ON CONFLICT DO NOTHING`,
    [emailId]
  )

  try {
    let knowledgeContext = null
    try {
      const chunks = await retrieveRelevantKnowledge({ classification: null, extractedData: null })
      knowledgeContext = formatKnowledgeForPrompt(chunks)
    } catch { /* knowledge retrieval is optional */ }

    const result = await classifyEmail({
      fromEmail: email.from_email,
      subject: email.subject,
      bodyText: email.body_text,
      mailbox: email.to_email,
      knowledgeContext,
    })

    await pool.query(
      `UPDATE ai_email_processing
       SET classification = $1, intent = $2, confidence = $3, extracted_data = $4,
           status = 'completed', model_name = $5, prompt_version = $6, completed_at = now()
       WHERE email_id = $7 AND status = 'processing'`,
      [result.classification, result.intent, result.confidence,
       JSON.stringify(result.extracted_data || {}), result.model, result.promptVersion, emailId]
    )

    return {
      classification: result.classification,
      intent: result.intent,
      confidence: result.confidence,
      extractedData: result.extracted_data,
      sensitiveTopic: result.sensitive_topic,
      requiresHumanApproval: result.requires_human_approval,
    }
  } catch (err) {
    await pool.query(
      `UPDATE ai_email_processing SET status = 'failed', error_message = $1, completed_at = now() WHERE email_id = $2 AND status = 'processing'`,
      [err.message, emailId]
    )
    throw err
  }
}

export async function runToolCalls(emailId, classification, extractedData) {
  let submissionNumber = extractedData?.submission_number
  if (!submissionNumber && emailId) {
    try {
      const emailRow = await pool.query('SELECT subject, body_text FROM emails WHERE id = $1', [emailId])
      if (emailRow.rows.length > 0) {
        const fullContent = `${emailRow.rows[0]?.subject || ''} ${emailRow.rows[0]?.body_text || ''}`
        const match = fullContent.match(/IJIDCR-[0-9]{2}-[0-9]{4,}/i) || fullContent.match(/[A-Z]{3,}-[0-9]{2}-[0-9]{3,}/i)
        if (match) submissionNumber = match[0]
      }
    } catch { /* optional fallback */ }
  }

  if (!submissionNumber) return []

  const toolsToCall = []
  if (['MANUSCRIPT_STATUS', 'REVISION_STATUS', 'REVIEW_STATUS', 'EDITORIAL_DECISION_QUERY'].includes(classification)) {
    toolsToCall.push({ name: 'get_manuscript_status', args: { submission_number: submissionNumber } })
  }
  if (classification === 'REVISION_STATUS') {
    toolsToCall.push({ name: 'get_revision_status', args: { submission_number: submissionNumber } })
  }
  if (classification === 'REVIEW_STATUS') {
    toolsToCall.push({ name: 'get_review_status', args: { submission_number: submissionNumber } })
  }

  const results = []
  for (const tool of toolsToCall) {
    try {
      const result = await executeToolCall(tool.name, tool.args)
      await logToolCall({ emailId, toolName: tool.name, args: tool.args, result })
      results.push({ tool: tool.name, result })
    } catch (err) {
      await logToolCall({ emailId, toolName: tool.name, args: tool.args, error: err })
    }
  }
  return results
}

export async function runReplyGeneration(emailId, threadId, classification, intent, opts = {}) {
  if (!isGroqConfigured()) {
    console.warn(`[AI_EMAIL_WORKER] Reply generation skipped for email ${emailId}: groq not configured`)
    return { skipped: true, reason: 'groq_not_configured' }
  }

  const skipClassifications = ['SPAM', 'OTHER']
  if (skipClassifications.includes(classification)) {
    console.warn(`[AI_EMAIL_WORKER] Reply generation skipped for email ${emailId}: ${classification}`)
    return { skipped: true, reason: `skipped_${classification}` }
  }

  const existing = await pool.query(
    `SELECT id FROM ai_email_replies WHERE email_id = $1 AND status NOT IN ('failed', 'rejected')`,
    [emailId]
  )
  if (existing.rows.length > 0) return { skipped: true, reason: 'reply_already_exists' }

  const emailResult = await pool.query(`SELECT * FROM emails WHERE id = $1`, [emailId])
  if (emailResult.rows.length === 0) throw new Error(`Email ${emailId} not found`)
  const email = emailResult.rows[0]

  const historyResult = await pool.query(
    `SELECT from_email, body_text, direction FROM emails WHERE thread_id = $1 AND id != $2 ORDER BY received_at ASC`,
    [threadId, emailId]
  )

  let knowledgeContext = null
  try {
    const chunks = await retrieveRelevantKnowledge({ classification, extractedData: opts.extractedData })
    knowledgeContext = formatKnowledgeForPrompt(chunks)
  } catch { /* optional */ }

  try {
    const result = await generateReply({
      fromEmail: email.from_email,
      subject: email.subject,
      bodyText: email.body_text,
      classification,
      intent,
      mailbox: email.to_email,
      threadHistory: historyResult.rows.map((r) => ({ from: r.from_email, body: r.body_text, direction: r.direction })),
      knowledgeContext,
      toolResults: opts.toolResults || [],
      sensitiveTopic: opts.sensitiveTopic,
      requiresHumanApproval: opts.requiresHumanApproval,
    })

    const autoReplyDecision = evaluateAutoReply({
      classification,
      confidence: result.confidence,
      sensitiveTopic: opts.sensitiveTopic,
      requiresHumanApproval: opts.requiresHumanApproval,
      extractedData: opts.extractedData,
    })

    const approvalRequired = !autoReplyDecision.autoReplyAllowed || result.approvalRequired

    const insertResult = await pool.query(
      `INSERT INTO ai_email_replies (email_id, thread_id, draft_body, decision, confidence, approval_required, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'draft') RETURNING id`,
      [emailId, threadId, result.body, classification, result.confidence, approvalRequired]
    )

    return {
      replyId: insertResult.rows[0].id,
      draftBody: result.body,
      subject: result.subject,
      approvalRequired,
      confidence: result.confidence,
      reasoning: result.reasoning,
      autoReplyDecision,
    }
  } catch (err) {
    console.error(`[AI_EMAIL_WORKER] Reply generation failed for email ${emailId}:`, err.message)
    return { skipped: true, reason: 'generation_failed', error: err.message }
  }
}

export async function processOneEvent() {
  const client = await pool.connect()
  let event = null
  try {
    await client.query('BEGIN')
    const result = await client.query(
      `SELECT id, event_id, event_type, payload FROM email_webhook_events
       WHERE status = 'pending' ORDER BY received_at ASC LIMIT 1 FOR UPDATE SKIP LOCKED`
    )
    if (result.rows.length === 0) {
      await client.query('COMMIT')
      return null
    }
    event = result.rows[0]
    await client.query(`UPDATE email_webhook_events SET status = 'processing' WHERE id = $1`, [event.id])

    await logAiEmailEvent({ workflowName: 'ai_email', eventName: 'webhook_received', status: 'success', payload: { event_id: event.event_id } })

    const { emailId, threadId, duplicate } = await fetchAndStoreEmail(event)
    if (duplicate) {
      await client.query(`UPDATE email_webhook_events SET status = 'processed', processed_at = now() WHERE id = $1`, [event.id])
      await client.query('COMMIT')
      return { eventId: event.id, status: 'duplicate', emailId }
    }

    const eventType = String(event.event_type || '').toLowerCase()
    const isOutboundEvent = eventType === 'message.sent' || eventType === 'message.created'
    if (isOutboundEvent) {
      await client.query(`UPDATE email_webhook_events SET status = 'processed', processed_at = now() WHERE id = $1`, [event.id])
      await client.query('COMMIT')
      return { eventId: event.id, status: 'outbound_skipped', emailId }
    }

    await logAiEmailEvent({ workflowName: 'ai_email', eventName: 'email_stored', status: 'success', payload: { email_id: emailId } })

    const classification = await runClassification(emailId)
    if (classification.skipped) {
      console.warn(`[AI_EMAIL_WORKER] Classification skipped for email ${emailId}: ${classification.reason}`)
      await client.query(`UPDATE email_webhook_events SET status = 'processed', processed_at = now() WHERE id = $1`, [event.id])
      await client.query('COMMIT')
      return { eventId: event.id, status: 'processed', emailId, classification }
    }

    await logAiEmailEvent({ workflowName: 'ai_email', eventName: 'classification_complete', status: 'success',
      payload: { email_id: emailId, classification: classification.classification, confidence: classification.confidence } })
    console.log(`[AI_EMAIL_WORKER] Email ${emailId} classified as ${classification.classification} (confidence ${classification.confidence})`)

    const toolResults = await runToolCalls(emailId, classification.classification, classification.extractedData)

    const safetyResult = evaluateSafety({
      classification: classification.classification,
      confidence: classification.confidence,
      bodyText: (await pool.query(`SELECT body_text FROM emails WHERE id = $1`, [emailId])).rows[0]?.body_text,
      extractedData: classification.extractedData,
    })
    await logSafetyDecision({ emailId, classification: classification.classification, result: safetyResult })

    if (!safetyResult.isSafe) {
      await client.query(`UPDATE email_webhook_events SET status = 'processed', processed_at = now() WHERE id = $1`, [event.id])
      await client.query('COMMIT')
      return { eventId: event.id, status: 'escalated', emailId, classification, safety: safetyResult }
    }

    const replyResult = await runReplyGeneration(emailId, threadId, classification.classification, classification.intent, {
      extractedData: classification.extractedData,
      toolResults,
      sensitiveTopic: classification.sensitiveTopic,
      requiresHumanApproval: classification.requiresHumanApproval,
    })

    if (!replyResult.skipped && !replyResult.approvalRequired && AUTO_SEND_CATEGORIES.includes(classification.classification)) {
      if (!env.AI_AUTO_REPLY_ENABLED) {
        console.warn(`[AI_EMAIL_WORKER] Auto-reply skipped for email ${emailId}: AI_AUTO_REPLY_ENABLED is false`)
      } else {
        const emailRow = await pool.query(`SELECT from_email, reply_to_email, to_email, subject, body_text, raw_metadata, provider_message_id FROM emails WHERE id = $1`, [emailId])
        const threadRow = await pool.query(`SELECT provider_thread_id FROM email_threads WHERE id = $1`, [threadId])
        const emailData = emailRow.rows[0]
        const threadData = threadRow.rows[0]

        if (emailData) {
          const cleanRecipient = getAiReplyRecipient(emailData)
          console.log('[AI_EMAIL_WORKER] Reply recipient resolution:', {
            emailId,
            fromEmail: emailData.from_email,
            replyToEmail: emailData.reply_to_email,
            resolvedRecipient: cleanRecipient,
            subject: emailData.subject,
          })
          if (cleanRecipient && isJournalOwnMailbox(cleanRecipient)) {
            await logAiEmailEvent({
              workflowName: 'ai_email',
              eventName: 'auto_reply_skipped',
              source: 'hostinger',
              status: 'skipped',
              payload: {
                email_id: emailId,
                reason: 'reply_recipient_is_journal_mailbox',
                recipient: cleanRecipient,
              },
            })
            await client.query(`UPDATE email_webhook_events SET status = 'processed', processed_at = now() WHERE id = $1`, [event.id])
            await client.query('COMMIT')
            return { eventId: event.id, status: 'skipped', emailId, reason: 'reply_recipient_is_journal_mailbox' }
          }

          const sendResult = await sendReplyViaHostinger({
            replyId: replyResult.replyId,
            threadId,
            toEmail: cleanRecipient,
            subject: replyResult.subject || `Re: ${emailData.subject}`,
            body: replyResult.draftBody,
            providerMessageId: emailData.provider_message_id,
            providerThreadId: threadData?.provider_thread_id,
            mailbox: emailData.to_email || undefined,
          })

          if (sendResult.success) {
            await markReplySent(replyResult.replyId, sendResult.providerMessageId)
            await logAiEmailEvent({ workflowName: 'ai_email', eventName: 'auto_reply_sent', status: 'success',
              payload: { reply_id: replyResult.replyId, email_id: emailId } })
            console.log(`[AI_EMAIL_WORKER] Auto-reply sent for email ${emailId} -> ${cleanRecipient}`)
          } else {
            await markReplyFailed(replyResult.replyId, sendResult.error)
            console.error(`[AI_EMAIL_WORKER] Auto-reply send failed for email ${emailId}: ${sendResult.error}`)
          }
        }
      }
    } else if (replyResult.skipped) {
      console.warn(`[AI_EMAIL_WORKER] No reply for email ${emailId}: ${replyResult.reason}`)
    } else {
      console.warn(`[AI_EMAIL_WORKER] Reply for email ${emailId} requires human approval (${replyResult.reason || 'approval_required'})`)
    }

    await client.query(`UPDATE email_webhook_events SET status = 'processed', processed_at = now() WHERE id = $1`, [event.id])
    await client.query('COMMIT')

    return {
      eventId: event.id, status: 'processed', emailId, threadId,
      classification: { classification: classification.classification, confidence: classification.confidence },
      reply: replyResult.skipped ? null : { replyId: replyResult.replyId, approvalRequired: replyResult.approvalRequired },
    }
  } catch (err) {
    console.error(`[AI_EMAIL_WORKER] Processing error for event ${event?.event_id} (attempt):`, err.message)
    try {
      const p = event?.payload
      const d = (typeof p?.data === 'object' && p.data !== null) ? p.data : p
      const shape = { payloadKeys: Object.keys(p || {}), dataKeys: typeof d === 'object' && d !== null ? Object.keys(d) : [] }
      console.log(`[AI_EMAIL_WORKER] Payload shape: ${JSON.stringify(shape)}`)
    } catch { /* ignore */ }
    await client.query('ROLLBACK')
    await logAiEmailEvent({ workflowName: 'ai_email', eventName: 'processing_error', status: 'failed', payload: { error: err.message } })

    if (!event) {
      return { eventId: null, status: 'error', error: err.message }
    }

    const retryResult = await pool.query(
      `SELECT payload->>'retry_count' AS retry_count FROM email_webhook_events WHERE id = $1`, [event.id]
    )
    const retryCount = parseInt(retryResult.rows[0]?.retry_count || '0', 10) + 1

    if (retryCount >= MAX_RETRY_ATTEMPTS) {
      await pool.query(`UPDATE email_webhook_events SET status = 'failed', error_message = $1, updated_at = now() WHERE id = $2`, [err.message, event.id])
    } else {
      await pool.query(
        `UPDATE email_webhook_events SET status = 'pending', error_message = $1, updated_at = now(),
         payload = jsonb_set(COALESCE(payload, '{}'), '{retry_count}', $2::jsonb) WHERE id = $3`,
        [`${err.message} (attempt ${retryCount})`, JSON.stringify(retryCount), event.id]
      )
    }
    return { eventId: event.id, status: 'error', error: err.message, retryCount }
  } finally {
    client.release()
  }
}

export async function runAiEmailWorkerOnce() {
  let processed = 0, errors = 0
  for (let i = 0; i < 5; i++) {
    const result = await processOneEvent()
    if (!result) break
    if (result.status === 'error') errors++
    else processed++
  }
  return { processed, errors }
}

export function startAiEmailWorker({ pollIntervalMs = 20_000, enabled = true } = {}) {
  if (!enabled) { console.log('[AI_EMAIL_WORKER] Disabled'); return null }
  let running = false, stopFlag = false, timer = null

  const recoverFailedEvents = async () => {
    try {
      const recovered = await pool.query(
        `UPDATE email_webhook_events
         SET status = 'pending', error_message = NULL,
             payload = jsonb_set(COALESCE(payload, '{}'), '{retry_count}', '0'::jsonb)
         WHERE status = 'failed' AND (
            error_message LIKE '%ON CONFLICT%' OR
            error_message LIKE '%unique%' OR
            error_message LIKE '%404%' OR
            error_message LIKE '%no longer available%' OR
            error_message LIKE '%parse%' OR
            error_message LIKE '%sensitive_topic%' OR
            error_message LIKE '%503%' OR
            error_message LIKE '%UNAVAILABLE%' OR
            error_message LIKE '%high demand%' OR
            error_message LIKE '%INVALID_ARGUMENT%' OR
            error_message LIKE '%value too long%' OR
            error_message LIKE '%varying(100)%' OR
            error_message LIKE '%rate limit%' OR
            error_message LIKE '%quota%' OR
            error_message LIKE '%RESOURCE_EXHAUSTED%' OR
            error_message LIKE '%Groq API%' OR
            error_message LIKE '%does not exist%' OR
            error_message LIKE '%429%'
          )
         RETURNING id, event_id`
      )
      if (recovered.rows.length > 0) {
        console.log(`[AI_EMAIL_WORKER] Recovered ${recovered.rows.length} failed event(s) for reprocessing:`, recovered.rows.map(r => r.event_id).join(', '))
      }

      // Also recover events that were falsely marked as 'processed' by legacy worker without storing an email
      const falselyProcessed = await pool.query(
        `UPDATE email_webhook_events
         SET status = 'pending', processed_at = NULL, error_message = NULL,
             payload = jsonb_set(COALESCE(payload, '{}'), '{retry_count}', '0'::jsonb)
         WHERE status = 'processed'
           AND NOT EXISTS (
             SELECT 1 FROM emails
             WHERE provider_message_id = COALESCE(
               payload->'data'->>'messageId',
               payload->'data'->>'message_id',
               payload->>'messageId',
               payload->>'message_id'
             )
           )
         RETURNING id, event_id`
      )
      if (falselyProcessed.rows.length > 0) {
        console.log(`[AI_EMAIL_WORKER] Recovered ${falselyProcessed.rows.length} event(s) falsely marked processed by legacy worker:`, falselyProcessed.rows.map(r => r.event_id).join(', '))
      }
    } catch (err) {
      console.error('[AI_EMAIL_WORKER] Failed to recover events:', err.message)
    }
  }

  const retryFailedReplies = async () => {
    try {
      const failedReplies = await pool.query(
        `SELECT r.id AS reply_id, r.email_id, r.thread_id, r.draft_body, r.decision,
                e.from_email, e.reply_to_email, e.to_email, e.subject, e.body_text, e.raw_metadata, e.provider_message_id,
                t.provider_thread_id
         FROM ai_email_replies r
         JOIN emails e ON e.id = r.email_id
         JOIN email_threads t ON t.id = r.thread_id
         WHERE r.status = 'failed' AND (
            r.failure_reason LIKE '%could not be found%' OR
            r.failure_reason LIKE '%Hostinger API 404%' OR
            r.failure_reason LIKE '%Hostinger API 422%' OR
            r.failure_reason LIKE '%ERR_VALIDATION_FAILED%' OR
            r.failure_reason LIKE '%valid email%' OR
            r.failure_reason LIKE '%messages%'
         )
         LIMIT 10`
      )

      for (const row of failedReplies.rows) {
        if (!env.AI_AUTO_REPLY_ENABLED) break
        const cleanRecipient = getAiReplyRecipient(row)
        if (cleanRecipient && isJournalOwnMailbox(cleanRecipient)) {
          console.warn(`[AI_EMAIL_WORKER] Skipping retry for email ${row.email_id}: recipient ${cleanRecipient} is journal mailbox`)
          await markReplyFailed(row.reply_id, 'Recipient is journal mailbox — skip')
          continue
        }
        console.log(`[AI_EMAIL_WORKER] Retrying failed auto-reply ${row.reply_id} for email ${row.email_id} -> ${cleanRecipient}`)
        const sendResult = await sendReplyViaHostinger({
          replyId: row.reply_id,
          threadId: row.thread_id,
          toEmail: cleanRecipient,
          subject: `Re: ${row.subject || 'Inquiry'}`,
          body: row.draft_body,
          providerMessageId: row.provider_message_id,
          providerThreadId: row.provider_thread_id,
          mailbox: row.to_email || env.HOSTINGER_MAILBOX,
        })

        if (sendResult.success) {
          await markReplySent(row.reply_id, sendResult.providerMessageId)
          console.log(`[AI_EMAIL_WORKER] Successfully re-sent failed auto-reply for email ${row.email_id}`)
        } else {
          await markReplyFailed(row.reply_id, sendResult.error)
          console.error(`[AI_EMAIL_WORKER] Retry auto-reply failed for email ${row.email_id}: ${sendResult.error}`)
        }
      }
    } catch (err) {
      console.warn('[AI_EMAIL_WORKER] Failed to retry failed replies:', err.message)
    }
  }

  const tick = async () => {
    if (running || stopFlag) return
    running = true
    try {
      const result = await runAiEmailWorkerOnce()
      if (result.processed + result.errors > 0) console.log(`[AI_EMAIL_WORKER] Processed: ${result.processed}, Errors: ${result.errors}`)
    } catch (err) { console.error('[AI_EMAIL_WORKER] Tick error:', err.message) }
    finally { running = false }
  }

  const ensureSchema = async () => {
    try {
      await pool.query(`
        ALTER TABLE ai_email_processing ALTER COLUMN intent TYPE TEXT;
        ALTER TABLE ai_email_processing ALTER COLUMN model_name TYPE TEXT;
        ALTER TABLE ai_email_processing ALTER COLUMN prompt_version TYPE TEXT;
        ALTER TABLE ai_email_processing ALTER COLUMN classification TYPE TEXT;
        ALTER TABLE ai_email_replies ALTER COLUMN decision TYPE TEXT;
      `)
    } catch (err) {
      console.warn('[AI_EMAIL_WORKER] Schema widening non-fatal warning:', err.message)
    }
  }

  ensureSchema()
    .then(() => recoverFailedEvents())
    .then(() => retryFailedReplies())
    .finally(() => {
      timer = setInterval(tick, pollIntervalMs)
      tick()
    })

  return { stop() { stopFlag = true; if (timer) clearInterval(timer); console.log('[AI_EMAIL_WORKER] Stopped') } }
}
