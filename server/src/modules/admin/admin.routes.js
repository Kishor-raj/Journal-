import { Router } from 'express'
import { authenticate } from '../../middleware/authenticate.js'
import { requireRole } from '../../middleware/authorize.js'
import pool from '../../config/db.js'
import { generateUsersCsv, getExportFilename } from './admin.csv.js'
import {
  getAutomatedCrossrefSettings,
  setAutomatedCrossrefEnabled,
} from '../publications/crossref-config.service.js'
import {
  getCertificateGenerationSettings,
  setCertificateGenerationEnabled,
} from '../publications/certificate-config.service.js'
import {
  listPublishedDocuments,
  deletePublishedDocument,
} from './admin.publications.service.js'

const router = Router()

// Dynamic roles endpoint for admin dropdowns
router.get('/roles', authenticate, requireRole('admin'), async (req, res) => {
  const result = await pool.query(
    'SELECT id, name, description FROM roles WHERE is_active = true ORDER BY name ASC'
  )
  res.json(result.rows)
})

router.get('/users', authenticate, requireRole('admin'), async (req, res) => {
  const { page = 1, limit = 20, role, status, search } = req.query
  const offset = (page - 1) * limit
  const conditions = []
  const params = []

  if (role) {
    params.push(role)
    conditions.push(`r.name = $${params.length}`)
  }
  if (status) {
    params.push(status)
    conditions.push(`u.account_status = $${params.length}`)
  }
  if (search) {
    params.push(`%${search}%`)
    conditions.push(`(u.email ILIKE $${params.length} OR u.display_name ILIKE $${params.length} OR u.reviewer_id ILIKE $${params.length})`)
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''

  const countResult = await pool.query(
    `SELECT count(*) FROM users u LEFT JOIN roles r ON r.id = u.role_id ${where}`,
    params
  )

  params.push(limit)
  params.push(offset)

  const result = await pool.query(
    `SELECT u.id, u.email, u.first_name, u.last_name, u.display_name, u.reviewer_id,
            u.account_status, u.created_at, COALESCE(r.name, 'author') as role_name
     FROM users u
     LEFT JOIN roles r ON r.id = u.role_id
     ${where}
     ORDER BY u.created_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  )

  res.json({
    users: result.rows,
    total: parseInt(countResult.rows[0].count),
    page: parseInt(page),
    limit: parseInt(limit),
  })
})

// Dynamic bulk CSV export across all matching records (respects role, status, search filters)
router.get('/users/export', authenticate, requireRole('admin'), async (req, res) => {
  const { role, status, search } = req.query
  const conditions = []
  const params = []

  if (role && role !== 'all') {
    params.push(role)
    conditions.push(`LOWER(r.name) = LOWER($${params.length})`)
  }
  if (status && status !== 'all') {
    params.push(status)
    conditions.push(`u.account_status = $${params.length}`)
  }
  if (search && search.trim()) {
    params.push(`%${search.trim()}%`)
    conditions.push(`(u.email ILIKE $${params.length} OR u.display_name ILIKE $${params.length} OR u.reviewer_id ILIKE $${params.length})`)
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''

  const result = await pool.query(
    `SELECT u.id, u.email, u.first_name, u.last_name, u.display_name, u.reviewer_id,
            u.account_status, u.is_email_verified, u.phone, u.institution, u.college,
            u.department, u.state, u.country, u.course, u.orcid_id, u.bio,
            u.created_at, u.updated_at,
            COALESCE(r.name, 'author') AS role_name,
            sess.last_login
     FROM users u
     LEFT JOIN roles r ON r.id = u.role_id
     LEFT JOIN LATERAL (
       SELECT MAX(last_seen_at) AS last_login
       FROM user_sessions
       WHERE user_id = u.id
     ) sess ON true
     ${where}
     ORDER BY u.created_at DESC`,
    params
  )

  if (result.rows.length === 0) {
    return res.status(404).json({ error: 'No users found matching the selected criteria to export.' })
  }

  const filename = getExportFilename(role)
  const csvContent = generateUsersCsv(result.rows)

  res.setHeader('Content-Type', 'text/csv; charset=utf-8')
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition')
  return res.status(200).send(csvContent)
})

router.get('/users/:id', authenticate, requireRole('admin'), async (req, res) => {
  const result = await pool.query(
    `SELECT u.*, COALESCE(r.name, 'author') as role_name
     FROM users u LEFT JOIN roles r ON r.id = u.role_id
     WHERE u.id = $1`,
    [req.params.id]
  )
  if (result.rows.length === 0) return res.status(404).json({ error: 'User not found' })
  res.json(result.rows[0])
})

router.patch('/users/:id/role', authenticate, requireRole('admin'), async (req, res) => {
  const { role_name, reason } = req.body
  const userId = req.params.id

  if (userId === req.user.uid) {
    return res.status(400).json({ error: 'Cannot change your own role' })
  }

  const roleResult = await pool.query('SELECT id FROM roles WHERE name = $1', [role_name])
  if (roleResult.rows.length === 0) return res.status(400).json({ error: 'Invalid role' })

  const newRoleId = roleResult.rows[0].id
  const userResult = await pool.query('SELECT role_id FROM users WHERE id = $1', [userId])
  if (userResult.rows.length === 0) return res.status(404).json({ error: 'User not found' })

  const oldRoleId = userResult.rows[0].role_id

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(
      'INSERT INTO user_role_history (user_id, old_role_id, new_role_id, changed_by, reason) VALUES ($1, $2, $3, $4, $5)',
      [userId, oldRoleId, newRoleId, req.user.uid, reason]
    )

    await client.query('UPDATE users SET role_id = $1, updated_at = now() WHERE id = $2', [newRoleId, userId])

    await client.query('DELETE FROM user_roles WHERE user_id = $1', [userId])
    await client.query(
      'INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)',
      [userId, newRoleId]
    )
    await client.query(
      'UPDATE user_sessions SET role_id = $1 WHERE user_id = $2 AND revoked_at IS NULL',
      [newRoleId, userId]
    )

    await client.query(
      `INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, old_values, new_values, ip_address)
       VALUES ($1, 'role_changed', 'users', $2, $3, $4, $5)`,
      [req.user.uid, userId, JSON.stringify({ role_id: oldRoleId }), JSON.stringify({ role_id: newRoleId, role_name }), req.ip]
    )

    await client.query('COMMIT')
    res.json({ message: 'Role updated' })
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
})

router.patch('/users/:id/status', authenticate, requireRole('admin'), async (req, res) => {
  const { status, reason } = req.body
  const userId = req.params.id

  if (userId === req.user.uid) {
    return res.status(400).json({ error: 'Cannot change your own account status' })
  }

  const userResult = await pool.query('SELECT account_status FROM users WHERE id = $1', [userId])
  if (userResult.rows.length === 0) return res.status(404).json({ error: 'User not found' })

  const oldStatus = userResult.rows[0].account_status

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(
      'INSERT INTO user_status_history (user_id, old_status, new_status, changed_by, reason) VALUES ($1, $2, $3, $4, $5)',
      [userId, oldStatus, status, req.user.uid, reason]
    )
    await client.query('UPDATE users SET account_status = $1, updated_at = now() WHERE id = $2', [status, userId])

    // Revoke active sessions on disable/lock
    if (status !== 'active') {
      await client.query('UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId])
    }

    await client.query(
      `INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, old_values, new_values, ip_address)
       VALUES ($1, 'status_changed', 'users', $2, $3, $4, $5)`,
      [req.user.uid, userId, JSON.stringify({ account_status: oldStatus }), JSON.stringify({ account_status: status }), req.ip]
    )

    await client.query('COMMIT')
    res.json({ message: 'Status updated' })
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
})

router.get('/users/:id/activity', authenticate, requireRole('admin'), async (req, res) => {
  const result = await pool.query(
    'SELECT * FROM user_activity WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50',
    [req.params.id]
  )
  res.json(result.rows)
})

router.delete('/users/:id', authenticate, requireRole('admin'), async (req, res) => {
  const userId = req.params.id

  if (userId === req.user.uid) {
    return res.status(400).json({ error: 'Cannot delete your own account' })
  }

  const userResult = await pool.query(
    'SELECT u.*, COALESCE(r.name, \'author\') as role_name FROM users u LEFT JOIN roles r ON r.id = u.role_id WHERE u.id = $1',
    [userId]
  )
  if (userResult.rows.length === 0) {
    return res.status(404).json({ error: 'User not found' })
  }

  const targetUser = userResult.rows[0]

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // Soft delete: anonymize PII, mark as disabled, revoke sessions
    await client.query(
      `UPDATE users SET
        account_status = 'disabled',
        email = $1,
        first_name = '[Deleted]',
        last_name = '[User]',
        display_name = '[Deleted User]',
        updated_at = now()
       WHERE id = $2`,
      [`deleted_${userId}@removed.invalid`, userId]
    )

    // Revoke all active sessions
    await client.query(
      'UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL',
      [userId]
    )

    // Audit log
    await client.query(
      `INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, old_values, new_values, ip_address)
       VALUES ($1, 'user_deleted', 'users', $2, $3, $4, $5)`,
      [
        req.user.uid,
        userId,
        JSON.stringify({ email: targetUser.email, role: targetUser.role_name, status: targetUser.account_status }),
        JSON.stringify({ account_status: 'disabled', anonymized: true }),
        req.ip,
      ]
    )

    await client.query('COMMIT')
    res.json({ message: 'User deleted successfully' })
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
})

// ─── Categories Management ───────────────────────────────────────────────────

router.get('/categories', authenticate, requireRole('admin'), async (req, res) => {
  const result = await pool.query(
    `SELECT id, name, description, is_active, created_at
     FROM categories
     WHERE name IN ('Original Research', 'Review Article', 'Case Study', 'Short Communication', 'Commentary', 'Letter to Editor', 'Book Review', 'Technical Note')
     ORDER BY name`
  )
  res.json(result.rows)
})

router.post('/categories', authenticate, requireRole('admin'), async (req, res) => {
  const { name, description } = req.body
  if (!name?.trim()) return res.status(400).json({ error: 'name is required' })
  const result = await pool.query(
    `INSERT INTO categories (name, description)
     VALUES ($1, $2)
     RETURNING id, name, description, is_active, created_at`,
    [name.trim(), description ?? null]
  )
  res.status(201).json(result.rows[0])
})

router.patch('/categories/:id', authenticate, requireRole('admin'), async (req, res) => {
  const { name, description, is_active } = req.body
  const result = await pool.query(
    `UPDATE categories SET
       name        = COALESCE($1, name),
       description = COALESCE($2, description),
       is_active   = COALESCE($3, is_active),
       updated_at  = now()
     WHERE id = $4
     RETURNING id, name, description, is_active, created_at`,
    [name ?? null, description ?? null, is_active ?? null, req.params.id]
  )
  if (result.rows.length === 0) return res.status(404).json({ error: 'Category not found' })
  res.json(result.rows[0])
})

router.delete('/categories/:id', authenticate, requireRole('admin'), async (req, res) => {
  // Check if any manuscripts use this category before deleting
  const usageCheck = await pool.query(
    'SELECT COUNT(*) FROM manuscripts WHERE category_id = $1',
    [req.params.id]
  )
  if (parseInt(usageCheck.rows[0].count) > 0) {
    return res.status(409).json({ error: 'Category is in use by manuscripts and cannot be deleted. Deactivate it instead.' })
  }
  const result = await pool.query('DELETE FROM categories WHERE id = $1 RETURNING id', [req.params.id])
  if (result.rows.length === 0) return res.status(404).json({ error: 'Category not found' })
  res.status(204).end()
})

// ─── Article Types Management ────────────────────────────────────────────────

router.get('/article-types', authenticate, requireRole('admin'), async (req, res) => {
  const result = await pool.query(
    'SELECT id, name, description, is_active, sort_order, created_at FROM article_types ORDER BY sort_order, name'
  )
  res.json(result.rows)
})

router.post('/article-types', authenticate, requireRole('admin'), async (req, res) => {
  const { name, description, sort_order } = req.body
  if (!name?.trim()) return res.status(400).json({ error: 'name is required' })
  const result = await pool.query(
    `INSERT INTO article_types (name, description, sort_order)
     VALUES ($1, $2, $3)
     RETURNING id, name, description, is_active, sort_order`,
    [name.trim(), description ?? null, sort_order ?? 0]
  )
  res.status(201).json(result.rows[0])
})

router.patch('/article-types/:id', authenticate, requireRole('admin'), async (req, res) => {
  const { name, description, is_active, sort_order } = req.body
  const result = await pool.query(
    `UPDATE article_types SET
       name        = COALESCE($1, name),
       description = COALESCE($2, description),
       is_active   = COALESCE($3, is_active),
       sort_order  = COALESCE($4, sort_order),
       updated_at  = now()
     WHERE id = $5
     RETURNING id, name, description, is_active, sort_order`,
    [name ?? null, description ?? null, is_active ?? null, sort_order ?? null, req.params.id]
  )
  if (result.rows.length === 0) return res.status(404).json({ error: 'Article type not found' })
  res.json(result.rows[0])
})

router.delete('/article-types/:id', authenticate, requireRole('admin'), async (req, res) => {
  const result = await pool.query('DELETE FROM article_types WHERE id = $1 RETURNING id', [req.params.id])
  if (result.rows.length === 0) return res.status(404).json({ error: 'Article type not found' })
  res.status(204).end()
})

// ─── Automated Crossref Settings ─────────────────────────────────────────────

router.get('/crossref-settings', authenticate, requireRole('admin'), async (_req, res) => {
  const settings = await getAutomatedCrossrefSettings()
  res.json(settings)
})

router.patch('/crossref-settings', authenticate, requireRole('admin'), async (req, res) => {
  const { automated_crossref_enabled } = req.body || {}
  if (typeof automated_crossref_enabled !== 'boolean') {
    return res.status(400).json({ error: 'automated_crossref_enabled must be a boolean (true or false)' })
  }

  const updated = await setAutomatedCrossrefEnabled(automated_crossref_enabled, req.user.uid, {
    ip: req.ip,
    userAgent: req.get('user-agent'),
  })

  res.json(updated)
})

// ─── Certificate Generation Settings ─────────────────────────────────────────

router.get('/certificate-settings', authenticate, requireRole('admin'), async (_req, res) => {
  const settings = await getCertificateGenerationSettings()
  res.json(settings)
})

router.patch('/certificate-settings', authenticate, requireRole('admin'), async (req, res) => {
  const { certificate_generation_enabled } = req.body || {}
  if (typeof certificate_generation_enabled !== 'boolean') {
    return res.status(400).json({ error: 'certificate_generation_enabled must be a boolean (true or false)' })
  }

  const updated = await setCertificateGenerationEnabled(certificate_generation_enabled, req.user.uid, {
    ip: req.ip,
    userAgent: req.get('user-agent'),
  })

  res.json(updated)
})

// ─── Published Documents Management ──────────────────────────────────────────

router.get('/published-documents', authenticate, requireRole('admin'), async (req, res) => {
  const { page = 1, limit = 20, search = '', year = '', volume = '' } = req.query
  const data = await listPublishedDocuments({ page, limit, search, year, volume })
  res.json(data)
})

router.delete('/published-documents/:id', authenticate, requireRole('admin'), async (req, res) => {
  const result = await deletePublishedDocument(req.params.id, req.user.uid, {
    ip: req.ip,
  })
  res.json(result)
})

export default router
