import { api } from '../api'
import type { ChatAttachment } from '../types'

export const MAX_ATTACHMENT_SIZE_BYTES = 30 * 1024 * 1024 // 30MB

export interface UploadProgress {
  percent: number
  loaded: number
  total: number
}

export interface UploadOptions {
  contextId?: string | null
  onProgress?: (progress: UploadProgress) => void
}

/**
 * Uploads a file directly from browser to Cloudinary using signed upload parameters,
 * then persists the resulting attachment metadata in Neon Postgres via /api/attachments.
 * Enforces a 30MB client-side size limit before initiating any network request.
 */
export async function uploadToCloudinary(
  file: File,
  options: UploadOptions = {}
): Promise<ChatAttachment> {
  // 1. Client-side size validation (30MB maximum)
  if (file.size > MAX_ATTACHMENT_SIZE_BYTES) {
    const sizeMb = (file.size / (1024 * 1024)).toFixed(1)
    throw new Error(`File is too large (${sizeMb}MB). Maximum allowed size is 30MB.`)
  }

  // 2. Fetch signed parameters from backend
  const { signature, timestamp, apiKey, cloudName, folder } = await api.uploads.signature()

  if (!cloudName || !apiKey || !signature) {
    throw new Error('PROBLEM WITH FILE UPLOAD , CONTACT DEPARTMENT.')
  }

  // 3. Prepare FormData for direct Cloudinary upload
  const formData = new FormData()
  formData.append('file', file)
  formData.append('api_key', apiKey)
  formData.append('timestamp', String(timestamp))
  formData.append('signature', signature)
  if (folder) {
    formData.append('folder', folder)
  }

  const uploadUrl = `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/auto/upload`

  // 4. Perform direct upload with progress tracking via XMLHttpRequest
  const cloudResponse = await new Promise<{
    secure_url: string
    public_id: string
    bytes: number
    format?: string
    resource_type?: string
  }>((resolve, reject) => {
    const xhr = new XMLHttpRequest()

    xhr.upload.onprogress = event => {
      if (event.lengthComputable && options.onProgress) {
        const percent = Math.min(100, Math.round((event.loaded / event.total) * 100))
        options.onProgress({
          percent,
          loaded: event.loaded,
          total: event.total,
        })
      }
    }

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const json = JSON.parse(xhr.responseText)
          resolve(json)
        } catch (e) {
          reject(new Error('Invalid JSON response from Cloudinary upload.'))
        }
      } else {
        let msg = `Upload failed with status ${xhr.status}`
        try {
          const errJson = JSON.parse(xhr.responseText)
          if (errJson?.error?.message) {
            msg = errJson.error.message
          }
        } catch { }
        reject(new Error(msg))
      }
    }

    xhr.onerror = () => {
      reject(new Error('Network error during file upload. Please check your connection.'))
    }

    xhr.ontimeout = () => {
      reject(new Error('File upload timed out. Please try again.'))
    }

    xhr.open('POST', uploadUrl, true)
    xhr.send(formData)
  })

  // 5. Persist metadata into Neon Postgres attachments table
  const saveRes = await api.attachments.save({
    url: cloudResponse.secure_url,
    publicId: cloudResponse.public_id,
    filename: file.name,
    mimeType: file.type || 'application/octet-stream',
    sizeBytes: cloudResponse.bytes || file.size,
    contextId: options.contextId ?? null,
  })

  return saveRes.attachment
}
