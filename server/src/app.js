import express from 'express'
import 'express-async-errors'
import cors from 'cors'
import helmet from 'helmet'
import crypto from 'crypto'
import cookieParser from 'cookie-parser'
import { requestLogger } from './middleware/requestLogger.js'
import { errorHandler } from './middleware/errorHandler.js'
import healthRoutes from './modules/auth/health.routes.js'
import authRoutes from './modules/auth/auth.routes.js'
import adminRoutes from './modules/admin/admin.routes.js'
import usersRoutes from './modules/users/users.routes.js'
import manuscriptsRoutes from './modules/manuscripts/manuscripts.routes.js'
import filesRoutes from './modules/manuscripts/files.routes.js'
import moderationRoutes from './modules/moderation/moderation.routes.js'
import editorialRoutes from './modules/editorial/editorial.routes.js'
import reviewerRoutes from './modules/reviewer/reviewer.routes.js'
import revisionRoutes from './modules/revision/revision.routes.js'
import withdrawalRoutes from './modules/withdrawal/withdrawal.routes.js'
import notificationRoutes from './modules/notification/notification.routes.js'
import auditRoutes from './modules/audit/audit.routes.js'
import publicRoutes from './modules/public/public.routes.js'
import publicationRoutes from './modules/publications/publication.routes.js'
import volumeBookRoutes from './modules/publications/volume-book.routes.js'
import aiEmailRoutes from './modules/ai-email/ai-email.routes.js'
import contactRoutes from './modules/contact/contact.routes.js'
import analyticsRoutes from './modules/analytics/analytics.routes.js'
import editorialBoardRoutes from './modules/editorial-board/editorial-board.routes.js'
import editorialBoardAdminRoutes from './modules/editorial-board/editorial-board.admin.routes.js'
import { env } from './config/env.js'

const app = express()
const NODE_ENV = env.NODE_ENV
const isProduction = NODE_ENV === 'production'

const serverOrigin = env.SERVER_ORIGIN || `http://localhost:${env.PORT || 3001}`
const isProductionLike = isProduction || serverOrigin.startsWith('https://') || env.RENDER === 'true'

if (isProductionLike) {
  app.set('trust proxy', 1)
}

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'https://'],
      connectSrc: ["'self'", env.SERVER_ORIGIN || 'http://localhost:3001', env.CLIENT_ORIGIN],
      fontSrc: ["'self'", 'https://fonts.gstatic.com', 'https://fonts.googleapis.com'],
      frameSrc: ["'self'", 'https://accounts.google.com'],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      ...(isProductionLike ? { upgradeInsecureRequests: [] } : {}),
    },
  },
  hsts: isProductionLike ? {
    maxAge: 31536000,
    includeSubDomains: true,
    preload: true,
  } : false,
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
}))

const allowedOrigins = new Set([
  env.CLIENT_ORIGIN,
  env.SERVER_ORIGIN,
  env.PUBLIC_APP_ORIGIN,
].filter(Boolean))

app.use(cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true)
    if (allowedOrigins.has(origin)) return callback(null, origin)
    return callback(null, false)
  },
  credentials: true,
}))
app.use(express.json({
  verify: (req, _res, buf) => {
    if (req.url?.includes('/email/hostinger/webhook')) {
      req.rawBody = buf.toString()
    }
  },
}))
app.use(cookieParser())

app.use((req, res, next) => {
  req.id = crypto.randomUUID()
  res.setHeader('X-Request-Id', req.id)
  next()
})

app.use(requestLogger)

app.use('/api', healthRoutes)
app.use('/api/auth', authRoutes)
app.use('/api/admin', adminRoutes)
app.use('/api/users', usersRoutes)
app.use('/api/manuscripts', manuscriptsRoutes)
app.use('/api/files', filesRoutes)
app.use('/api/moderation', moderationRoutes)
app.use('/api/editorial', editorialRoutes)
app.use('/api/reviewer', reviewerRoutes)
app.use('/api/revisions', revisionRoutes)
app.use('/api/withdrawals', withdrawalRoutes)
app.use('/api/notifications', notificationRoutes)
app.use('/api/audit', auditRoutes)
app.use('/api/public', publicRoutes)
app.use('/api/publications', publicationRoutes)
app.use('/api/volume-books', volumeBookRoutes)
app.use('/api/email', aiEmailRoutes)
app.use('/api/contact', contactRoutes)
app.use('/api/analytics', analyticsRoutes)
app.use('/api/editorial-board', editorialBoardRoutes)
app.use('/api/admin/editorial-applications', editorialBoardAdminRoutes)

app.use(errorHandler)

export default app
