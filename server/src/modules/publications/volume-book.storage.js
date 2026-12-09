import crypto from 'crypto'
import cloudinary from '../../config/cloudinary.js'
import { env } from '../../config/env.js'
import { AppError } from '../../shared/errors/AppError.js'
import { safePathSegment } from './published-manuscript.storage.js'

function isConfigured() {
  const config = cloudinary.config()
  return Boolean(
    env.CLOUDINARY_CLOUD_NAME &&
    env.CLOUDINARY_API_KEY &&
    env.CLOUDINARY_API_SECRET &&
    config.cloud_name &&
    config.api_key &&
    config.api_secret
  )
}

export function volumeBookFolderFor(year, volume, version) {
  return `journal/volume-books/${safePathSegment(year)}/volume-${safePathSegment(volume)}/v${safePathSegment(version)}`
}

export function volumeBookPublicIdFor(year, volume, version) {
  const folder = volumeBookFolderFor(year, volume, version)
  return `${folder}/ijidcr-vol-${safePathSegment(volume)}-${safePathSegment(year)}-v${safePathSegment(version)}`
}

const RETRYABLE_NETWORK_CODES = new Set([
  'EAI_AGAIN',
  'ENOTFOUND',
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
])

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function extractErrorDetails(err) {
  if (!err) return { message: 'Unknown storage error', code: '', httpCode: null, isTimeout: false }
  const cause = err.cause || {}
  const innerErr = err.error && typeof err.error === 'object' ? err.error : {}
  const code = String(err.code || cause.code || innerErr.code || '')
  const rawMessage =
    innerErr.message ||
    err.message ||
    cause.message ||
    (typeof err === 'string' ? err : 'Storage request failed')
  const causeMsg = cause.message && cause.message !== rawMessage ? cause.message : ''
  const detailParts = [rawMessage]
  if (causeMsg) detailParts.push(causeMsg)
  if (code && !detailParts.join(' ').includes(code)) detailParts.push(code)
  const httpCode = Number(err.http_code || innerErr.http_code || err.statusCode) || null
  const combined = detailParts.join(' — ')
  const isTimeout =
    err.name === 'TimeoutError' ||
    err.name === 'AbortError' ||
    httpCode === 499 ||
    httpCode === 504 ||
    code.includes('TIMEOUT') ||
    /timeout|timed out/i.test(combined)

  return { message: combined, code, httpCode, isTimeout }
}

function isRetryableStorageError(err) {
  const { code, httpCode, isTimeout, message } = extractErrorDetails(err)
  if (isTimeout || RETRYABLE_NETWORK_CODES.has(code)) return true
  if (httpCode && (httpCode === 429 || httpCode === 499 || httpCode >= 500)) return true
  if (/fetch failed|EAI_AGAIN|socket hang up|network/i.test(message)) return true
  return false
}

export function toStorageAppError(err, contextLabel = 'Cloudinary storage request') {
  if (err instanceof AppError) return err
  const { message, isTimeout } = extractErrorDetails(err)
  return new AppError(
    `${contextLabel}: ${message}`,
    isTimeout ? 504 : 502
  )
}

export async function withCloudinaryRetry(operation, { label = 'Cloudinary storage request', maxAttempts = 2 } = {}) {
  let lastErr = null
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await operation()
    } catch (err) {
      lastErr = err
      if (attempt >= maxAttempts || !isRetryableStorageError(err)) {
        throw toStorageAppError(err, label)
      }
      await sleep(attempt * 500)
    }
  }
  throw toStorageAppError(lastErr, label)
}

export async function fetchUrlBufferWithRetry(url, {
  label = 'storage file',
  timeoutMs = 20000,
  maxAttempts = 3,
} = {}) {
  if (!url) {
    throw new AppError(`Unable to build storage URL for ${label}.`, 400)
  }

  let lastErr = null
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!response.ok) {
        const httpErr = new Error(`HTTP ${response.status} ${response.statusText}`)
        httpErr.http_code = response.status
        if ((response.status === 429 || response.status >= 500) && attempt < maxAttempts) {
          lastErr = httpErr
          await sleep(attempt * 400)
          continue
        }
        throw new AppError(
          `Failed to fetch ${label} from storage (HTTP ${response.status} ${response.statusText}).`,
          response.status >= 500 ? 502 : 400
        )
      }
      const arrayBuffer = await response.arrayBuffer()
      return Buffer.from(arrayBuffer)
    } catch (err) {
      if (err instanceof AppError) throw err
      lastErr = err
      if (attempt >= maxAttempts || !isRetryableStorageError(err)) {
        throw toStorageAppError(err, `Failed to fetch ${label} from storage`)
      }
      await sleep(attempt * 400)
    }
  }

  throw toStorageAppError(lastErr, `Failed to fetch ${label} from storage`)
}

/**
 * Uploads a compiled volume-book PDF to Cloudinary under a dedicated versioned folder.
 */
export function uploadVolumeBookPdf({ pdfBuffer, year, volume, version }) {
  if (!Buffer.isBuffer(pdfBuffer) || pdfBuffer.length === 0) {
    return Promise.reject(new Error('Invalid PDF buffer provided for volume-book upload.'))
  }

  const magic = pdfBuffer.slice(0, 5).toString('utf-8')
  if (!magic.startsWith('%PDF-')) {
    return Promise.reject(new Error('Volume-book buffer does not have a valid PDF signature.'))
  }

  const sha256Checksum = crypto.createHash('sha256').update(pdfBuffer).digest('hex')
  const fileSizeBytes = pdfBuffer.length
  const publicId = volumeBookPublicIdFor(year, volume, version)

  if (!isConfigured()) {
    if (process.env.NODE_ENV === 'test') {
      return Promise.resolve({
        publicId,
        secureUrl: `https://res.cloudinary.com/mock/raw/upload/${publicId}.pdf`,
        resourceType: 'raw',
        format: 'pdf',
        mimeType: 'application/pdf',
        fileSizeBytes,
        sha256Checksum,
      })
    }

    const error = new Error('Cloudinary storage is not configured. Volume book PDF cannot be stored.')
    error.code = 'STORAGE_NOT_CONFIGURED'
    return Promise.reject(error)
  }

  return withCloudinaryRetry(
    () =>
      new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
          {
            public_id: publicId,
            resource_type: 'raw',
            format: 'pdf',
            folder: '',
            overwrite: true,
            invalidate: true,
            timeout: 120000,
          },
          (error, result) => {
            if (error) return reject(error)
            if (!result?.public_id) {
              return reject(new Error('Cloudinary upload succeeded without a public_id.'))
            }
            if (typeof result.bytes === 'number' && result.bytes !== fileSizeBytes) {
              return reject(
                new Error(`Uploaded volume PDF byte size mismatch (expected ${fileSizeBytes}, got ${result.bytes}).`)
              )
            }
            resolve({
              publicId: result.public_id,
              secureUrl: result.secure_url,
              resourceType: result.resource_type || 'raw',
              format: 'pdf',
              mimeType: 'application/pdf',
              fileSizeBytes,
              sha256Checksum,
            })
          }
        )
        stream.end(pdfBuffer)
      }),
    { label: `Cloudinary volume-book upload (${publicId})`, maxAttempts: 2 }
  )
}

/**
 * Verifies that an uploaded volume-book PDF exists in Cloudinary and matches expected byte size.
 */
export async function verifyVolumeBookAsset({ publicId, resourceType = 'raw', expectedBytes }) {
  if (!publicId) {
    throw new Error('Missing publicId for volume-book asset verification.')
  }

  if (!isConfigured()) {
    if (process.env.NODE_ENV === 'test') {
      return { verified: true, bytes: expectedBytes }
    }
    throw new Error('Cloudinary storage is not configured.')
  }

  const resource = await withCloudinaryRetry(
    () => cloudinary.api.resource(publicId, { resource_type: resourceType, timeout: 30000 }),
    { label: `Cloudinary asset verification (${publicId})`, maxAttempts: 2 }
  )
  if (!resource || !resource.public_id) {
    throw new AppError(`Uploaded volume-book asset '${publicId}' could not be verified in Cloudinary.`, 502)
  }
  if (typeof expectedBytes === 'number' && typeof resource.bytes === 'number' && resource.bytes !== expectedBytes) {
    throw new AppError(
      `Volume-book asset size mismatch for '${publicId}' (expected ${expectedBytes}, got ${resource.bytes}).`,
      502
    )
  }
  return { verified: true, bytes: resource.bytes ?? expectedBytes }
}

/**
 * Fetches raw PDF bytes for a stored manuscript_files record from Cloudinary.
 */
export async function fetchCloudinaryPdfBuffer(file) {
  if (!file || !file.public_id) {
    throw new Error('Published manuscript file record is missing storage public_id.')
  }

  const resourceType = file.resource_type || 'raw'
  const options = { resource_type: resourceType, secure: true }
  if (resourceType !== 'raw' && file.format) {
    options.format = file.format
  }

  const url = cloudinary.url(file.public_id, options)
  return fetchUrlBufferWithRetry(url, {
    label: `PDF '${file.public_id}'`,
    timeoutMs: 20000,
    maxAttempts: 3,
  })
}

export function getVolumeBookDownloadUrl(publicId, resourceType = 'raw') {
  if (!publicId) return null
  try {
    return cloudinary.url(publicId, {
      resource_type: resourceType || 'raw',
      secure: true,
      flags: 'attachment',
    })
  } catch {
    return null
  }
}

export function getVolumeBookViewUrl(publicId, resourceType = 'raw') {
  if (!publicId) return null
  try {
    return cloudinary.url(publicId, {
      resource_type: resourceType || 'raw',
      secure: true,
    })
  } catch {
    return null
  }
}
