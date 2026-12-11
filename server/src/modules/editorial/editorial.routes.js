import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import pool from '../../config/db.js'
import { authenticate } from '../../middleware/authenticate.js'
import { requireRole } from '../../middleware/authorize.js'
import * as editorialService from './editorial.service.js'
import { isAutomatedCrossrefEnabled } from '../publications/crossref-config.service.js'
import { isCertificateGenerationEnabled } from '../publications/certificate-config.service.js'

const router = Router()

const resendInvitationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many resend attempts, please try again in 15 minutes.', code: 'RATE_LIMITED' },
})

router.get('/dashboard', authenticate, requireRole('editor'), async (req, res) => {
  const stats = await editorialService.getDashboardStats(req.user.uid)
  res.json(stats)
})

router.get('/queue', authenticate, requireRole('editor'), async (req, res) => {
  const queue = await editorialService.getQueue()
  res.json(queue)
})

router.get('/reviewers', authenticate, requireRole('editor'), async (req, res) => {
  const reviewers = await editorialService.getReviewerManagement(req.user.uid)
  res.json(reviewers)
})

router.get('/decisions', authenticate, requireRole('editor'), async (req, res) => {
  const decisions = await editorialService.getPendingDecisions(req.user.uid)
  res.json(decisions)
})

router.get('/notifications', authenticate, requireRole('editor'), async (req, res) => {
  const notifications = await editorialService.getNotifications(req.user.uid)
  res.json(notifications)
})

router.get('/manuscripts/:id', authenticate, requireRole('editor'), async (req, res) => {
  const manuscript = await editorialService.getManuscript(req.params.id)
  res.json(manuscript)
})

router.post('/assignments', authenticate, requireRole('editor'), async (req, res) => {
  const { manuscript_id } = req.body
  const result = await editorialService.claimManuscript(manuscript_id, req.user.uid)
  res.status(201).json(result)
})

router.get('/manuscripts/:id/eligible-reviewers', authenticate, requireRole('editor'), async (req, res) => {
  const reviewers = await editorialService.getEligibleReviewers(req.params.id)
  res.json(reviewers)
})

router.post('/manuscripts/:id/invite-reviewer', authenticate, requireRole('editor'), async (req, res) => {
  const { reviewer_id, deadline } = req.body
  const result = await editorialService.inviteReviewer(req.params.id, req.user.uid, reviewer_id, deadline)
  res.status(201).json(result)
})

router.patch('/manuscripts/:id/assignments/:assignmentId/deadline', authenticate, requireRole('editor'), async (req, res) => {
  const { deadline } = req.body
  const result = await editorialService.setReviewerDeadline(req.params.id, req.user.uid, req.params.assignmentId, deadline)
  res.json(result)
})

router.post('/manuscripts/:id/assignments/:assignmentId/resend-invitation', authenticate, requireRole('editor'), resendInvitationLimiter, async (req, res) => {
  const result = await editorialService.resendInvitation(req.params.id, req.user.uid, req.params.assignmentId)
  res.json(result)
})

router.get('/manuscripts/:id/assignments', authenticate, requireRole('editor'), async (req, res) => {
  const assignments = await editorialService.getAssignments(req.params.id, req.user.uid)
  res.json(assignments)
})

router.get('/manuscripts/:id/extensions', authenticate, requireRole('editor'), async (req, res) => {
  const extensions = await editorialService.getExtensionRequests(req.params.id, req.user.uid)
  res.json(extensions)
})

router.post('/manuscripts/:id/decision', authenticate, requireRole('editor'), async (req, res) => {
  const result = await editorialService.submitDecision(req.params.id, req.user.uid, req.body)
  res.status(201).json(result)
})

router.patch('/extensions/:id', authenticate, requireRole('editor'), async (req, res) => {
  const { approved } = req.body
  const result = await editorialService.handleExtension(req.params.id, req.user.uid, approved)
  res.json(result)
})

router.post('/manuscripts/:id/publish', authenticate, requireRole('editor'), async (req, res) => {
  const result = await editorialService.publishManuscript(req.params.id, req.user.uid, req.body)
  res.json(result)
})

router.post('/manuscripts/:id/reprocess-document', authenticate, requireRole('editor'), async (req, res) => {
  const result = await editorialService.reprocessPublishedManuscriptDocument(req.params.id, req.user.uid)
  res.json(result)
})

router.get('/manuscripts/:id/published-document-status', authenticate, requireRole('editor'), async (req, res) => {
  const status = await editorialService.getPublishedDocumentStatus(req.params.id)
  res.json(status)
})

router.post('/manuscripts/:id/retry-doi', authenticate, requireRole('editor'), async (req, res) => {
  const result = await editorialService.retryDoiRegistration(req.params.id, req.user.uid)
  res.json(result)
})

router.get('/manuscripts/:id/doi-status', authenticate, requireRole('editor'), async (req, res) => {
  const status = await editorialService.getDoiRegistrationStatus(req.params.id)
  if (!status) {
    return res.status(404).json({ error: 'DOI details not found for this manuscript' })
  }
  res.json(status)
})

router.get('/accepted', authenticate, requireRole('editor'), async (req, res) => {
  const manuscripts = await editorialService.getAcceptedManuscripts(req.user.uid)
  res.json(manuscripts)
})

router.get('/latest-publication-meta', authenticate, requireRole('editor'), async (req, res) => {
  const { rows } = await pool.query(`
    SELECT volume, issue, publication_year, published_month_from, published_month_to
    FROM publications
    ORDER BY published_at DESC
    LIMIT 1
  `)
  const [automated_crossref_enabled, certificate_generation_enabled] = await Promise.all([
    isAutomatedCrossrefEnabled(),
    isCertificateGenerationEnabled(),
  ])
  res.json({
    ...(rows[0] || { volume: 1, issue: 1, publication_year: new Date().getFullYear(), published_month_from: null, published_month_to: null }),
    automated_crossref_enabled,
    certificate_generation_enabled,
  })
})

export default router

