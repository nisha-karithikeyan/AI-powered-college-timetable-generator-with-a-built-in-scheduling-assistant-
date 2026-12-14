import { Router } from 'express'
import { z } from 'zod'
import {
  addFacultyUnavailability,
  clearFacultyUnavailability,
  deleteFaculty,
  getFaculty,
  listFaculty,
  listFacultyUnavailability,
  upsertFaculty,
  updateFacultyExperienceFields,
  listPhotoTimes,
  getFacultyPhoto,
} from '../db/repo.js'
import { requireAuth, requireRole } from '../auth/middleware.js'
import { forRole } from '../auth/guard.js'
import { effectiveAhodId } from '../utils/names.js'
import { DESIGNATION_OPTIONS } from '../utils/designation.js'

export const facultyRouter = Router()

const experienceSchema = z.object({
  previousExperience: z.number().min(0).nullable().optional(),
  currentExperience: z.number().min(0).nullable().optional(),
  allocationExperience: z.number().min(0).nullable().optional(),
})

const facultySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  designation: z.string().nullable().optional(),
  department: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  previousExperience: z.number().min(0).nullable().optional(),
  currentExperience: z.number().min(0).nullable().optional(),
  allocationExperience: z.number().min(0).nullable().optional(),
  maxDailyPeriods: z.number().int().positive().default(6),
  maxWeeklyPeriods: z.number().int().positive().default(22),
})

const unavailabilitySchema = z.object({
  day: z.string().min(1),
  period: z.number().int().positive(),
})

const designationSchema = z.object({
  designation: z.string().min(1).max(80),
})

facultyRouter.get('/', async (_req, res, next) => {
  try {
    const faculty = await listFaculty()
    const photos = await listPhotoTimes()
    const ahodId = effectiveAhodId(faculty)
    const withUnavailability = await Promise.all(
      faculty.map(async f => ({ ...forRole(f, _req.auth?.role), ahod: f.id === ahodId, photoAt: photos[f.id] ?? null, unavailability: await listFacultyUnavailability(f.id) }))
    )
    res.json(withUnavailability)
  } catch (err) {
    next(err)
  }
})

facultyRouter.get('/:id', async (req, res, next) => {
  try {
    const f = await getFaculty(req.params.id)
    if (!f) return res.status(404).json({ error: 'Faculty not found' })
    const isSelf = req.auth?.facultyId === f.id
    const isHod = req.auth?.role === 'HOD'
    const sanitized = (isSelf || isHod) ? f : forRole(f, req.auth?.role)
    const photo = await getFacultyPhoto(f.id)
    res.json({
      ...sanitized,
      photoAt: photo?.at ?? null,
      unavailability: await listFacultyUnavailability(f.id),
    })
  } catch (err) {
    next(err)
  }
})

facultyRouter.post('/', requireAuth, requireRole('HOD'), async (req, res, next) => {
  try {
    const parsed = facultySchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() })
    const existing = await getFaculty(parsed.data.id)
    const nextF: any = {
      ...(existing ?? {}),
      ...parsed.data,
      designation: parsed.data.designation ?? null,
      department: parsed.data.department ?? existing?.department ?? 'AI & DS',
      email: parsed.data.email !== undefined ? parsed.data.email : (existing?.email ?? null),
      phone: parsed.data.phone !== undefined ? parsed.data.phone : (existing?.phone ?? null),
      maxDailyPeriods: parsed.data.maxDailyPeriods ?? existing?.maxDailyPeriods ?? 6,
      maxWeeklyPeriods: parsed.data.maxWeeklyPeriods ?? existing?.maxWeeklyPeriods ?? 22,
    }
    if (parsed.data.previousExperience !== undefined) {
      if (parsed.data.previousExperience === null) delete nextF.previousExperience
      else nextF.previousExperience = parsed.data.previousExperience
    }
    if (parsed.data.currentExperience !== undefined) {
      if (parsed.data.currentExperience === null) delete nextF.currentExperience
      else nextF.currentExperience = parsed.data.currentExperience
    }
    if (parsed.data.allocationExperience !== undefined) {
      if (parsed.data.allocationExperience === null) delete nextF.allocationExperience
      else nextF.allocationExperience = parsed.data.allocationExperience
    }
    await upsertFaculty(nextF)
    res.status(201).json(await getFaculty(parsed.data.id))
  } catch (err) {
    next(err)
  }
})

facultyRouter.put('/:id', requireAuth, requireRole('HOD'), async (req, res, next) => {
  try {
    const parsed = facultySchema.safeParse({ ...req.body, id: req.params.id })
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() })
    const existing = await getFaculty(req.params.id)
    const nextF: any = {
      ...(existing ?? {}),
      ...parsed.data,
      designation: parsed.data.designation ?? null,
      department: parsed.data.department ?? existing?.department ?? 'AI & DS',
      email: parsed.data.email !== undefined ? parsed.data.email : (existing?.email ?? null),
      phone: parsed.data.phone !== undefined ? parsed.data.phone : (existing?.phone ?? null),
      maxDailyPeriods: parsed.data.maxDailyPeriods ?? existing?.maxDailyPeriods ?? 6,
      maxWeeklyPeriods: parsed.data.maxWeeklyPeriods ?? existing?.maxWeeklyPeriods ?? 22,
    }
    if (parsed.data.previousExperience !== undefined) {
      if (parsed.data.previousExperience === null) delete nextF.previousExperience
      else nextF.previousExperience = parsed.data.previousExperience
    }
    if (parsed.data.currentExperience !== undefined) {
      if (parsed.data.currentExperience === null) delete nextF.currentExperience
      else nextF.currentExperience = parsed.data.currentExperience
    }
    if (parsed.data.allocationExperience !== undefined) {
      if (parsed.data.allocationExperience === null) delete nextF.allocationExperience
      else nextF.allocationExperience = parsed.data.allocationExperience
    }
    await upsertFaculty(nextF)
    res.json(await getFaculty(req.params.id))
  } catch (err) {
    next(err)
  }
})

// A faculty member may only edit their OWN experience fields (self-service
// profile completion); the HOD may edit anyone's. facultyId always comes
// from the authenticated session for the self-service case -- never trusted
// from the client for someone else's record.
facultyRouter.patch('/:id/experience', requireAuth, async (req, res, next) => {
  try {
    const isSelf = req.auth!.facultyId === req.params.id
    const isHod = req.auth!.role === 'HOD'
    if (!isSelf && !isHod) {
      return res.status(403).json({ error: 'FORBIDDEN', message: 'You may only edit your own experience.' })
    }
    const parsed = experienceSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() })
    if (Object.keys(parsed.data).length === 0) {
      return res.status(400).json({ error: 'No experience fields provided' })
    }
    const existing = await getFaculty(req.params.id)
    if (!existing) return res.status(404).json({ error: 'Faculty not found' })
    if (parsed.data.allocationExperience === undefined && (parsed.data.previousExperience !== undefined || parsed.data.currentExperience !== undefined)) {
      const prev = parsed.data.previousExperience !== undefined ? parsed.data.previousExperience : (existing.previousExperience ?? 0)
      const curr = parsed.data.currentExperience !== undefined ? parsed.data.currentExperience : (existing.currentExperience ?? 0)
      parsed.data.allocationExperience = Math.round(Number(prev ?? 0) + Number(curr ?? 0))
    }
    const updated = await updateFacultyExperienceFields(req.params.id, parsed.data)
    if (!updated) return res.status(404).json({ error: 'Faculty not found' })
    res.json(updated)
  } catch (err) {
    next(err)
  }
})

// A faculty member may update their OWN designation from the fixed department
// list; the HOD may update anyone's. This is what makes the designation
// dropdown on the faculty profile (and the lab-instructor features that depend
// on 'AP LI') work without giving faculty access to other people's records.
facultyRouter.patch('/:id/designation', requireAuth, async (req, res, next) => {
  try {
    const isSelf = req.auth!.facultyId === req.params.id
    const isHod = req.auth!.role === 'HOD'
    if (!isSelf && !isHod) {
      return res.status(403).json({ error: 'FORBIDDEN', message: 'You may only edit your own designation.' })
    }
    const parsed = designationSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() })

    const existing = await getFaculty(req.params.id)
    if (!existing) return res.status(404).json({ error: 'Faculty not found' })

    const designation = parsed.data.designation.trim()
    const allowed = (DESIGNATION_OPTIONS as readonly string[]).includes(designation)
    if (!allowed && designation !== existing.designation) {
      return res.status(400).json({
        error: 'INVALID_DESIGNATION',
        message: `Designation must be one of: ${DESIGNATION_OPTIONS.join(', ')}`,
      })
    }

    await upsertFaculty({ ...existing, designation })
    res.json(await getFaculty(req.params.id))
  } catch (err) {
    next(err)
  }
})

facultyRouter.delete('/:id', async (req, res, next) => {
  try {
    await deleteFaculty(req.params.id)
    res.status(204).end()
  } catch (err) {
    next(err)
  }
})

facultyRouter.put('/:id/unavailability', async (req, res, next) => {
  try {
    const parsed = z.array(unavailabilitySchema).safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() })
    await clearFacultyUnavailability(req.params.id)
    for (const u of parsed.data) await addFacultyUnavailability({ facultyId: req.params.id, ...u })
    res.json(await listFacultyUnavailability(req.params.id))
  } catch (err) {
    next(err)
  }
})
