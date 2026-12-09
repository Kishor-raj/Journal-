import { Router } from 'express'
import { authenticate } from '../../middleware/authenticate.js'
import { requireRole } from '../../middleware/authorize.js'
import {
  listVolumesSummary,
  previewVolumeBook,
  getVolumeBookDetails,
  getVolumeBookVersionById,
  saveVolumeDraftOrder,
  generateVolumeBookVersion,
  publishVolumeBookVersion,
  retryVolumeBook,
} from './volume-book.service.js'

const router = Router()

// List all volumes with candidate counts and current/latest book status
router.get('/', authenticate, requireRole('editor', 'admin'), async (_req, res) => {
  const volumes = await listVolumesSummary()
  res.json(volumes)
})

// Get full version diagnostics & article snapshot list for one volume-book version
router.get('/versions/:id', authenticate, requireRole('editor', 'admin'), async (req, res) => {
  const version = await getVolumeBookVersionById(req.params.id)
  res.json(version)
})

// Publish/release a 'ready' volume-book version (or resume incomplete article PDF sync)
router.post('/versions/:id/publish', authenticate, requireRole('editor', 'admin'), async (req, res) => {
  const result = await publishVolumeBookVersion(req.params.id, req.user.uid, {
    ip: req.ip,
  })
  res.json(result)
})

// Retry a failed generation (creates new version) or failed individual PDF pagination sync
router.post('/versions/:id/retry', authenticate, requireRole('editor', 'admin'), async (req, res) => {
  const result = await retryVolumeBook(req.params.id, req.user.uid, {
    ip: req.ip,
    forceAll: Boolean(req.body?.force_all),
  })
  res.json(result)
})

// Get candidate articles, preview pagination, validation errors, and version history for (year, volume)
router.get('/:year/:volume', authenticate, requireRole('editor', 'admin'), async (req, res) => {
  const [preview, details] = await Promise.all([
    previewVolumeBook(req.params.year, req.params.volume),
    getVolumeBookDetails(req.params.year, req.params.volume),
  ])
  res.json({
    ...preview,
    versions: details.versions,
  })
})

// Preview calculated page ranges for a proposed ordering without saving or publishing
router.post('/:year/:volume/preview', authenticate, requireRole('editor', 'admin'), async (req, res) => {
  const orderedIds = Array.isArray(req.body?.ordered_manuscript_ids)
    ? req.body.ordered_manuscript_ids
    : null
  const preview = await previewVolumeBook(req.params.year, req.params.volume, {
    orderedManuscriptIds: orderedIds,
  })
  res.json(preview)
})

// Save editor-approved draft article order for (year, volume)
router.put('/:year/:volume/order', authenticate, requireRole('editor', 'admin'), async (req, res) => {
  const orderedIds = req.body?.ordered_manuscript_ids
  const result = await saveVolumeDraftOrder(
    req.params.year,
    req.params.volume,
    orderedIds,
    req.user.uid,
    { ip: req.ip }
  )
  res.json(result)
})

// Generate (or rebuild as new version) a volume-book PDF in 'ready' status (not public yet)
router.post('/:year/:volume/generate', authenticate, requireRole('editor', 'admin'), async (req, res) => {
  const orderedIds = Array.isArray(req.body?.ordered_manuscript_ids)
    ? req.body.ordered_manuscript_ids
    : null
  const result = await generateVolumeBookVersion(
    req.params.year,
    req.params.volume,
    req.user.uid,
    {
      orderedManuscriptIds: orderedIds,
      ip: req.ip,
    }
  )
  res.status(201).json(result)
})

export default router
