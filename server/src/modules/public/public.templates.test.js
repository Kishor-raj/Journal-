import { describe, it, expect } from 'vitest'
import express from 'express'
import request from 'supertest'
import fs from 'node:fs/promises'
import path from 'node:path'
import publicRoutes from './public.routes.js'

const binaryParser = (res, cb) => {
  const chunks = []
  res.on('data', (chunk) => chunks.push(chunk))
  res.on('end', () => cb(null, Buffer.concat(chunks)))
}

describe('Public Template Downloads (/api/public/templates/download)', () => {
  const app = express()
  app.use('/api/public', publicRoutes)

  it('serves the latest local client/public/templates/1.Manuscript Template.docx directly with no-store headers', async () => {
    const templatePath = path.resolve(
      import.meta.dirname,
      '../../../../client/public/templates/1.Manuscript Template.docx'
    )
    const expectedBytes = await fs.readFile(templatePath)

    const res = await request(app)
      .get('/api/public/templates/download?name=manuscript-template')
      .buffer(true)
      .parse(binaryParser)

    expect(res.status).toBe(200)
    expect(res.headers['cache-control']).toContain('no-store')
    expect(res.headers['content-disposition']).toContain('1.Manuscript Template.docx')
    expect(Buffer.compare(res.body, expectedBytes)).toBe(0)
  })

  it('returns 400 for an unknown template name', async () => {
    const res = await request(app).get('/api/public/templates/download?name=nonexistent')
    expect(res.status).toBe(400)
  })
})
