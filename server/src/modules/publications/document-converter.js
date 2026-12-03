import { execFile, execSync } from 'child_process'
import { promises as fs } from 'fs'
import path from 'path'
import os from 'os'
import crypto from 'crypto'

let cachedRunner = null

export function detectLibreOfficeRunner() {
  if (cachedRunner) return cachedRunner

  if (process.env.SOFFICE_PATH) {
    cachedRunner = { command: process.env.SOFFICE_PATH, args: [] }
    return cachedRunner
  }

  // 1. Check if soffice or libreoffice is in PATH
  for (const bin of ['soffice', 'libreoffice']) {
    try {
      execSync(`which ${bin}`, { stdio: 'pipe' })
      cachedRunner = { command: bin, args: [] }
      return cachedRunner
    } catch {
      // not in PATH
    }
  }

  // 2. Check direct standard paths
  const candidatePaths = [
    '/usr/bin/soffice',
    '/usr/bin/libreoffice',
    '/usr/local/bin/soffice',
    '/usr/lib/libreoffice/program/soffice',
  ]
  for (const p of candidatePaths) {
    try {
      execSync(`test -x "${p}"`, { stdio: 'pipe' })
      cachedRunner = { command: p, args: [] }
      return cachedRunner
    } catch {
      // not found
    }
  }

  // 3. Check Flatpak LibreOffice
  try {
    execSync('flatpak info org.libreoffice.LibreOffice', { stdio: 'pipe' })
    cachedRunner = {
      command: 'flatpak',
      args: ['run', 'org.libreoffice.LibreOffice'],
      isFlatpak: true,
    }
    return cachedRunner
  } catch {
    // flatpak not available
  }

  return null
}

export function isConverterAvailable() {
  return Boolean(detectLibreOfficeRunner())
}

async function withProcessLock(fn) {
  const lockFile = path.join(os.tmpdir(), 'libreoffice-converter.lock')
  const maxWait = 90000
  const start = Date.now()

  while (true) {
    try {
      const handle = await fs.open(lockFile, 'wx')
      try {
        return await fn()
      } finally {
        await handle.close().catch(() => {})
        await fs.unlink(lockFile).catch(() => {})
      }
    } catch (err) {
      if (err.code === 'EEXIST') {
        try {
          const stats = await fs.stat(lockFile)
          if (Date.now() - stats.mtimeMs > 90000) {
            await fs.unlink(lockFile).catch(() => {})
            continue
          }
        } catch {
          continue
        }
        if (Date.now() - start > maxWait) {
          throw new Error('Timeout waiting for LibreOffice conversion lock.')
        }
        await new Promise((r) => setTimeout(r, 100))
      } else {
        throw err
      }
    }
  }
}

/**
 * Converts a DOCX or DOC buffer to PDF buffer using headless LibreOffice.
 *
 * @param {Buffer} docxBuffer - input document buffer
 * @param {Object} [options]
 * @param {number} [options.timeoutMs=60000] - maximum conversion timeout
 * @param {string} [options.originalExtension='docx']
 * @returns {Promise<Buffer>} converted PDF buffer
 */
export async function convertDocxToPdf(docxBuffer, options = {}) {
  return withProcessLock(() => executeConvertDocxToPdf(docxBuffer, options))
}

/**
 * Resolves a writable scratch workspace outside `/tmp` when running via Flatpak,
 * because Flatpak isolates `/tmp` per sandbox instance and ignores `--filesystem=/tmp`.
 */
async function createConversionWorkDir(runId, isFlatpak) {
  if (!isFlatpak) {
    const workDir = path.join(os.tmpdir(), `doc2pdf-${runId}`)
    await fs.mkdir(path.join(workDir, 'lo-profile'), { recursive: true })
    return workDir
  }

  const candidates = [
    os.homedir() ? path.join(os.homedir(), '.cache', 'journal-doc2pdf', `doc2pdf-${runId}`) : null,
    path.join('/var/tmp', 'journal-doc2pdf', `doc2pdf-${runId}`),
  ].filter(Boolean)

  let lastErr = null
  for (const workDir of candidates) {
    try {
      await fs.mkdir(path.join(workDir, 'lo-profile'), { recursive: true })
      return workDir
    } catch (err) {
      lastErr = err
    }
  }
  throw lastErr || new Error('Failed to create Flatpak LibreOffice conversion workspace.')
}

async function executeConvertDocxToPdf(docxBuffer, options = {}) {
  if (!Buffer.isBuffer(docxBuffer) || docxBuffer.length === 0) {
    throw new Error('Invalid input: DOCX buffer is empty or missing.')
  }

  const runner = detectLibreOfficeRunner()
  if (!runner) {
    throw new Error('LibreOffice headless converter is not installed or available on the host/container.')
  }

  const timeoutMs = options.timeoutMs || 60000
  const ext = (options.originalExtension || 'docx').replace(/^\./, '').toLowerCase()
  const runId = crypto.randomBytes(8).toString('hex')
  const workDir = await createConversionWorkDir(runId, Boolean(runner.isFlatpak))
  const profileDir = path.join(workDir, 'lo-profile')
  const inputFilePath = path.join(workDir, `input.${ext}`)

  try {
    await fs.writeFile(inputFilePath, docxBuffer)

    // For Flatpak, insert `--filesystem=<workDir>` between `run` and app ID so LibreOffice can read/write host files
    const runnerArgs = runner.isFlatpak
      ? [runner.args[0], `--filesystem=${workDir}`, ...runner.args.slice(1)]
      : runner.args

    // -env:UserInstallation guarantees an isolated profile so concurrent conversions never collide
    const loArgs = [
      ...runnerArgs,
      `-env:UserInstallation=file://${profileDir.replace(/\\/g, '/')}`,
      '--headless',
      '--convert-to',
      'pdf',
      inputFilePath,
      '--outdir',
      workDir,
    ]

    const { stderr } = await new Promise((resolve, reject) => {
      execFile(
        runner.command,
        loArgs,
        {
          timeout: timeoutMs,
          maxBuffer: 10 * 1024 * 1024,
        },
        (error, stdout, stderr) => {
          if (error) {
            const safeMsg = stderr ? stderr.toString().trim() : error.message
            return reject(new Error(`DOCX to PDF conversion failed: ${safeMsg}`))
          }
          resolve({ stdout: stdout?.toString().trim() || '', stderr: stderr?.toString().trim() || '' })
        }
      )
    })

    const expectedPdfPath = path.join(workDir, 'input.pdf')
    const pdfExists = await fs
      .stat(expectedPdfPath)
      .then(() => true)
      .catch(() => false)

    if (!pdfExists) {
      const detail = stderr ? ` (${stderr})` : ''
      throw new Error(`DOCX to PDF conversion failed: expected output PDF was not produced.${detail}`)
    }

    const pdfBuffer = await fs.readFile(expectedPdfPath)
    if (pdfBuffer.length === 0) {
      throw new Error('DOCX to PDF conversion failed: produced PDF is empty.')
    }

    return pdfBuffer
  } finally {
    // Clean up temporary workspace directory
    try {
      await fs.rm(workDir, { recursive: true, force: true })
    } catch {
      // Ignore cleanup error
    }
  }
}
