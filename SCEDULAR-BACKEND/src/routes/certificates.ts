import { Router } from 'express'
import { z } from 'zod'
import { requireAuth, requireRole } from '../auth/middleware.js'
import {
  listFacultyCertificates,
  getFacultyCertificate,
  addFacultyCertificate,
  deleteFacultyCertificate,
  getCertificatesSummary,
  getFaculty,
} from '../db/repo.js'

export const certificatesRouter = Router()

const SEMESTERS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'] as const

const uploadSchema = z.object({
  semester: z.enum(SEMESTERS, {
    errorMap: () => ({ message: 'Semester must be between I and VIII.' }),
  }),
  title: z
    .string()
    .trim()
    .min(2, 'Short description is required (e.g. NPTEL - MACHINE LEARNING).')
    .max(200, 'Description too long.'),
  fileName: z.string().trim().min(1, 'File name is required.').max(200),
  mimeType: z.string().trim().min(1, 'MIME type is required.'),
  fileData: z.string().min(1, 'File content is required.'),
  facultyId: z.string().trim().optional(),
})

// GET /api/faculty/certificates -> list certificates for the logged in teacher (or specified teacher for HOD)
certificatesRouter.get('/faculty/certificates', requireAuth, async (req, res, next) => {
  try {
    const isHod = req.auth!.role === 'HOD'
    const targetFacultyId = isHod && req.query.facultyId ? String(req.query.facultyId).trim() : req.auth!.facultyId
    const certs = await listFacultyCertificates(targetFacultyId)
    // sort newest first
    certs.sort((a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime())
    res.json(certs)
  } catch (err) {
    next(err)
  }
})

// GET /api/faculty/certificates/:id -> view full certificate details including data
certificatesRouter.get('/faculty/certificates/:id', requireAuth, async (req, res, next) => {
  try {
    const cert = await getFacultyCertificate(req.params.id)
    if (!cert) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Certificate not found.' })
    }
    const isHod = req.auth!.role === 'HOD'
    if (!isHod && cert.facultyId !== req.auth!.facultyId) {
      return res.status(403).json({ error: 'FORBIDDEN', message: 'You can only view your own certificates.' })
    }
    res.json(cert)
  } catch (err) {
    next(err)
  }
})

// POST /api/faculty/certificates -> upload a certificate
certificatesRouter.post('/faculty/certificates', requireAuth, async (req, res, next) => {
  try {
    const parsed = uploadSchema.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({
        error: 'INVALID_INPUT',
        message: parsed.error.issues[0]?.message ?? 'Invalid certificate data.',
      })
    }

    const { semester, title, fileName, mimeType, fileData, facultyId } = parsed.data
    const isHod = req.auth!.role === 'HOD'
    const targetFacultyId = isHod && facultyId ? facultyId : req.auth!.facultyId

    const teacher = await getFaculty(targetFacultyId)
    if (!teacher) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Teacher not found.' })
    }

    // Rough byte size calculation from data URL base64
    const base64Part = fileData.split(',')[1] || fileData
    const fileSize = Math.round((base64Part.length * 3) / 4)

    // Limit to 30 MB
    if (fileSize > 30 * 1024 * 1024) {
      return res.status(400).json({
        error: 'FILE_TOO_LARGE',
        message: 'File size must be under 30 MB.',
      })
    }

    const cert = await addFacultyCertificate({
      facultyId: targetFacultyId,
      semester,
      title,
      fileName,
      mimeType,
      fileSize,
      fileData,
    })

    res.json({ success: true, certificate: cert })
  } catch (err) {
    next(err)
  }
})

// DELETE /api/faculty/certificates/:id -> remove certificate
certificatesRouter.delete('/faculty/certificates/:id', requireAuth, async (req, res, next) => {
  try {
    const cert = await getFacultyCertificate(req.params.id)
    if (!cert) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Certificate not found.' })
    }
    const isHod = req.auth!.role === 'HOD'
    if (!isHod && cert.facultyId !== req.auth!.facultyId) {
      return res.status(403).json({ error: 'FORBIDDEN', message: 'You can only delete your own certificates.' })
    }
    await deleteFacultyCertificate(req.params.id, req.auth!.facultyId, isHod)
    res.json({ success: true })
  } catch (err) {
    next(err)
  }
})

// GET /api/hod/certificates/overview -> summary count and completed semesters per faculty
certificatesRouter.get('/hod/certificates/overview', requireAuth, requireRole('HOD'), async (_req, res, next) => {
  try {
    const summary = await getCertificatesSummary()
    res.json(summary)
  } catch (err) {
    next(err)
  }
})
