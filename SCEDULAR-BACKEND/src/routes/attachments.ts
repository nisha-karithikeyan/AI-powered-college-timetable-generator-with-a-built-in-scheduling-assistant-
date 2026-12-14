import { Router } from 'express'
import { v2 as cloudinary } from 'cloudinary'
import { requireAuth } from '../auth/middleware.js'
import { sql, storageMode } from '../db/storage.js'
import { getChatDb } from './chat.js'
import { saveLocalDb } from '../db/localDb.js'
import crypto from 'node:crypto'

export const attachmentsRouter = Router()

// Configure Cloudinary from environment variables
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  secure: true,
})

const ATTACHMENT_FOLDER = 'scedular_attachments'

/**
 * POST /api/uploads/signature
 * Generates a signed Cloudinary upload signature for client-side direct uploads.
 * Requires an authenticated user session.
 */
attachmentsRouter.post('/uploads/signature', requireAuth, async (req, res, next) => {
  try {
    const cloudName = process.env.CLOUDINARY_CLOUD_NAME
    const apiKey = process.env.CLOUDINARY_API_KEY
    const apiSecret = process.env.CLOUDINARY_API_SECRET

    if (!cloudName || !apiKey || !apiSecret) {
      return res.status(500).json({
        error: 'CLOUDINARY_NOT_CONFIGURED',
        message: 'Cloudinary credentials are not properly configured on the server.',
      })
    }

    const timestamp = Math.floor(Date.now() / 1000)
    const folder = ATTACHMENT_FOLDER

    const paramsToSign = {
      folder,
      timestamp,
    }

    const signature = cloudinary.utils.api_sign_request(paramsToSign, apiSecret)

    res.json({
      signature,
      timestamp,
      apiKey,
      cloudName,
      folder,
    })
  } catch (err) {
    next(err)
  }
})

/**
 * POST /api/attachments
 * Saves attachment metadata into Neon Postgres after a confirmed direct Cloudinary upload.
 */
attachmentsRouter.post('/attachments', requireAuth, async (req, res, next) => {
  try {
    const user = req.auth!
    const { url, publicId, filename, mimeType, sizeBytes, contextId, messageId } = req.body

    if (!url || !publicId || !filename) {
      return res.status(400).json({
        error: 'INVALID_INPUT',
        message: 'url, publicId, and filename are required.',
      })
    }

    const safeFilename = String(filename).trim()
    const safeMimeType = String(mimeType || 'application/octet-stream').trim()
    const safeSizeBytes = Number(sizeBytes) || 0
    const safeContextId = String(contextId || messageId || '').trim() || null
    const id = crypto.randomUUID()
    const now = new Date()

    // 1. Persist into Postgres attachments table if DB is configured for postgres
    let persistedInDb = false
    if (storageMode === 'postgres') {
      try {
        await sql().query(
          `INSERT INTO attachments (id, context_id, url, public_id, filename, mime_type, size_bytes, uploaded_by, last_accessed_at, is_expired, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, false, $9)`,
          [id, safeContextId, url, publicId, safeFilename, safeMimeType, safeSizeBytes, user.facultyId, now]
        )
        persistedInDb = true
      } catch (dbErr) {
        console.warn('[Attachments] DB insert error, saving to memory/local fallback:', dbErr)
      }
    }

    // 2. Also keep in chat attachments memory store so existing chat views find it seamlessly
    const type: 'IMAGE' | 'DOCUMENT' = safeMimeType.startsWith('image/') ? 'IMAGE' : 'DOCUMENT'
    try {
      const localDb = getChatDb()
      if (localDb) {
        if (!localDb.chatAttachments) localDb.chatAttachments = []
        localDb.chatAttachments.push({
          id,
          filename: safeFilename,
          mimeType: safeMimeType,
          sizeBytes: safeSizeBytes,
          data: url, // Store the Cloudinary URL rather than raw base64!
          uploadedBy: user.facultyId,
          createdAt: now.toISOString(),
        })
        saveLocalDb()
      }
    } catch {}

    const attachment = {
      id,
      url,
      name: safeFilename,
      type,
      sizeBytes: safeSizeBytes,
      mimeType: safeMimeType,
      publicId,
      persistedInDb,
    }

    res.status(201).json({ attachment })
  } catch (err) {
    next(err)
  }
})

function extractCloudinaryDetails(rawUrl: string) {
  const match = rawUrl.match(/\/(image|raw|video)\/upload\/(?:v\d+\/)?(.+?)(?:\.([a-zA-Z0-9]+))?$/)
  if (!match) return null
  const resourceType = (match[1] as 'image' | 'raw' | 'video') || 'image'
  const publicId = match[2]
  const ext = match[3] || 'pdf'
  return { resourceType, publicId, ext }
}

async function streamCloudinaryFile(
  res: any,
  fileUrl: string,
  filename: string,
  mimeType?: string
): Promise<boolean> {
  const details = extractCloudinaryDetails(fileUrl)
  if (!details) {
    if (fileUrl.startsWith('http://') || fileUrl.startsWith('https://')) {
      try {
        const upstream = await fetch(fileUrl)
        if (upstream.ok) {
          res.setHeader('Content-Type', mimeType || upstream.headers.get('content-type') || 'application/octet-stream')
          res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(filename)}"`)
          const buf = Buffer.from(await upstream.arrayBuffer())
          res.send(buf)
          return true
        }
      } catch (e) {
        console.warn('[Attachments] Direct stream failed:', e)
      }
    }
    return false
  }

  // Cloudinary strict delivery requires authenticated private_download_url
  const typesToTry: ('image' | 'raw')[] = details.resourceType === 'image' ? ['image', 'raw'] : ['raw', 'image']

  for (const rType of typesToTry) {
    try {
      const authUrl = cloudinary.utils.private_download_url(details.publicId, details.ext, {
        resource_type: rType,
        type: 'upload',
      })
      const upstream = await fetch(authUrl)
      if (upstream.ok) {
        const finalMime =
          mimeType || (details.ext.toLowerCase() === 'pdf' ? 'application/pdf' : 'application/octet-stream')
        res.setHeader('Content-Type', finalMime)
        res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(filename)}"`)
        const buf = Buffer.from(await upstream.arrayBuffer())
        res.send(buf)
        return true
      }
    } catch (err) {
      console.warn(`[Attachments] Private download attempt failed for ${rType}:`, err)
    }
  }

  return false
}

/**
 * GET /api/attachments/download
 * Downloads any attachment securely via Cloudinary private download streaming.
 * Accepts ?url=... or ?id=... and optional ?filename=...
 */
attachmentsRouter.get('/attachments/download', requireAuth, async (req, res, next) => {
  try {
    const rawUrl = String(req.query.url || '').trim()
    const id = String(req.query.id || '').trim()
    const rawFilename = String(req.query.filename || '').trim()

    let fileUrl = rawUrl
    let filename = rawFilename
    let mimeType: string | undefined = undefined

    // 1. If ID provided, try looking up in Neon or localDb
    if (id) {
      if (process.env.DATABASE_URL) {
        try {
          const { rows } = await sql().query('SELECT * FROM attachments WHERE id::text = $1 LIMIT 1', [id])
          if (rows.length > 0) {
            fileUrl = rows[0].url || fileUrl
            filename = filename || rows[0].filename
            mimeType = rows[0].mime_type
          }
        } catch {}
      }

      if (!fileUrl) {
        const localDb = getChatDb()
        const local = localDb?.chatAttachments?.find((a: any) => a.id === id)
        if (local) {
          fileUrl = local.data
          filename = filename || local.filename
          mimeType = local.mimeType
        } else {
          const msg = localDb?.chatMessages?.find((m: any) => m.attachment?.id === id)
          if (msg?.attachment) {
            fileUrl = msg.attachment.url
            filename = filename || msg.attachment.name
            mimeType = msg.attachment.mimeType
          }
        }
      }
    }

    if (!fileUrl && rawUrl) {
      fileUrl = rawUrl
    }

    if (!fileUrl) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Attachment not found.' })
    }

    filename = filename || fileUrl.split('/').pop()?.split('?')[0] || 'download'
    if (filename.endsWith('.pdf') && !mimeType) {
      mimeType = 'application/pdf'
    }

    const streamed = await streamCloudinaryFile(res, fileUrl, filename, mimeType)
    if (streamed) return

    // If streaming failed and it's base64 in localDb
    if (fileUrl.startsWith('data:')) {
      const base64Data = fileUrl.includes(',') ? fileUrl.split(',')[1] : fileUrl
      const buf = Buffer.from(base64Data, 'base64')
      res.setHeader('Content-Type', mimeType || 'application/octet-stream')
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(filename)}"`)
      return res.send(buf)
    }

    res.status(502).json({ error: 'STREAM_FAILED', message: 'Could not stream attachment from storage.' })
  } catch (err) {
    next(err)
  }
})

/**
 * GET /api/attachments/:id
 * Tracks access timestamp (last_accessed_at) when a user actually opens or downloads a file.
 * Returns file info, streams file for download, or redirects to the Cloudinary URL.
 */
attachmentsRouter.get('/attachments/:id', requireAuth, async (req, res, next) => {
  try {
    const id = String(req.params.id)
    const isDownload = req.query.download === '1' || req.query.download === 'true'

    // Look up in Neon database if available
    let attRow: any = null
    if (process.env.DATABASE_URL) {
      try {
        const { rows } = await sql().query('SELECT * FROM attachments WHERE id::text = $1 LIMIT 1', [id])
        if (rows.length > 0) {
          attRow = rows[0]
        }
      } catch (dbErr) {
        console.warn('[Attachments] DB lookup error:', dbErr)
      }
    }

    // Check expiration
    if (attRow?.is_expired) {
      return res.status(410).json({
        error: 'EXPIRED',
        message: 'This attachment has expired (older than 6 months) and has been removed from storage.',
      })
    }

    // Update last_accessed_at timestamp in Neon
    if (attRow && process.env.DATABASE_URL) {
      sql().query('UPDATE attachments SET last_accessed_at = now() WHERE id = $1', [attRow.id]).catch(() => {})
    }

    let fileUrl = attRow?.url
    let filename = attRow?.filename || 'download'
    let mimeType = attRow?.mime_type

    if (!fileUrl) {
      const localDb = getChatDb()
      const local = localDb?.chatAttachments?.find((a: any) => a.id === id)
      if (local) {
        fileUrl = local.data
        filename = local.filename
        mimeType = local.mimeType
      } else {
        const msg = localDb?.chatMessages?.find((m: any) => m.attachment?.id === id)
        if (msg?.attachment) {
          fileUrl = msg.attachment.url
          filename = msg.attachment.name
          mimeType = msg.attachment.mimeType
        }
      }
    }

    if (!fileUrl) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Attachment not found.' })
    }

    // If download requested or if it's a PDF, stream directly to prevent 401 ACL error
    if (isDownload || filename.endsWith('.pdf')) {
      const streamed = await streamCloudinaryFile(res, fileUrl, filename, mimeType)
      if (streamed) return

      if (fileUrl.startsWith('data:')) {
        const base64Data = fileUrl.includes(',') ? fileUrl.split(',')[1] : fileUrl
        const buf = Buffer.from(base64Data, 'base64')
        res.setHeader('Content-Type', mimeType || 'application/octet-stream')
        res.setHeader(
          'Content-Disposition',
          `${isDownload ? 'attachment' : 'inline'}; filename="${encodeURIComponent(filename)}"`
        )
        return res.send(buf)
      }
    }

    res.redirect(fileUrl)
  } catch (err) {
    next(err)
  }
})

/**
 * DELETE /api/attachments/:id
 * Deletes Cloudinary asset via cloudinary.uploader.destroy(publicId) AND deletes the Neon row.
 */
attachmentsRouter.delete('/attachments/:id', requireAuth, async (req, res, next) => {
  try {
    const id = String(req.params.id)
    const user = req.auth!

    // Look up in Neon database
    let attRow: any = null
    if (storageMode === 'postgres') {
      try {
        const { rows } = await sql().query(
          'SELECT * FROM attachments WHERE id::text = $1 LIMIT 1',
          [id]
        )
        if (rows.length > 0) attRow = rows[0]
      } catch {}
    }

    if (!attRow) {
      // Check local store
      const local = getChatDb()?.chatAttachments?.find((a: any) => a.id === id)
      if (!local) {
        return res.status(404).json({ error: 'NOT_FOUND', message: 'Attachment not found.' })
      }
      // Delete from local
      const db = getChatDb()
      db.chatAttachments = db.chatAttachments.filter((a: any) => a.id !== id)
      saveLocalDb()
      return res.json({ success: true, message: 'Attachment removed.' })
    }

    // Authorization: only the uploader or HOD can delete
    if (attRow.uploaded_by !== user.facultyId && user.role !== 'HOD') {
      return res.status(403).json({ error: 'FORBIDDEN', message: 'You are not authorized to delete this attachment.' })
    }

    // Delete from Cloudinary
    if (attRow.public_id) {
      try {
        const isImage = (attRow.mime_type || '').startsWith('image/')
        await cloudinary.uploader.destroy(attRow.public_id, {
          resource_type: isImage ? 'image' : 'raw',
        })
      } catch (cloudErr) {
        console.warn('[Attachments] Cloudinary destroy error:', cloudErr)
      }
    }

    // Delete row from Neon
    if (storageMode === 'postgres') {
      try {
        await sql().query('DELETE FROM attachments WHERE id = $1', [attRow.id])
      } catch (dbErr) {
        console.warn('[Attachments] DB delete warning:', dbErr)
      }
    }

    // Also remove from local chatAttachments if present
    try {
      const db = getChatDb()
      if (db) {
        db.chatAttachments = db.chatAttachments.filter((a: any) => a.id !== id)
        saveLocalDb()
      }
    } catch {}

    res.json({ success: true, message: 'Attachment deleted from storage and database.' })
  } catch (err) {
    next(err)
  }
})

/**
 * GET / POST /api/cron/cleanup-attachments
 * Monthly cron job: finds attachments where last_accessed_at is older than 6 months,
 * deletes them from Cloudinary via uploader.destroy(public_id), and marks Neon rows as expired.
 */
async function handleCleanup(req: any, res: any, next: any) {
  try {
    let rows: any[] = []

    // Find unexpired attachments older than 6 months
    if (storageMode === 'postgres') {
      try {
        const result = await sql().query(`
          SELECT id, public_id, mime_type, filename, last_accessed_at
          FROM attachments
          WHERE is_expired = false
            AND last_accessed_at < now() - INTERVAL '6 months'
          LIMIT 200
        `)
        rows = result.rows
      } catch (err) {
        console.warn('[Attachments Cron] DB query warning:', err)
      }
    }

    if (rows.length === 0) {
      return res.json({
        success: true,
        message: 'No expired attachments found.',
        expiredCount: 0,
      })
    }

    const cleanedIds: string[] = []

    for (const row of rows) {
      try {
        if (row.public_id) {
          const isImage = (row.mime_type || '').startsWith('image/')
          await cloudinary.uploader.destroy(row.public_id, {
            resource_type: isImage ? 'image' : 'raw',
          })
        }
        if (storageMode === 'postgres') {
          await sql().query(
            'UPDATE attachments SET is_expired = true, expired_at = now() WHERE id = $1',
            [row.id]
          )
        }
        cleanedIds.push(row.id)
      } catch (err) {
        console.error(`[Attachments Cron] Error expiring attachment ${row.id}:`, err)
      }
    }

    res.json({
      success: true,
      message: `Cleaned up ${cleanedIds.length} attachments older than 6 months.`,
      expiredCount: cleanedIds.length,
      cleanedIds,
    })
  } catch (err) {
    next(err)
  }
}

attachmentsRouter.get('/cron/cleanup-attachments', handleCleanup)
attachmentsRouter.post('/cron/cleanup-attachments', handleCleanup)
