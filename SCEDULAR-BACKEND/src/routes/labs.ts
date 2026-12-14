import { Router } from 'express'
import { z } from 'zod'
import {
  deleteLab,
  deleteLabCourseMapping,
  listLabCourseMappings,
  listLabSubjectMappings,
  listLabs,
  listSubjects,
  listCourses,
  setLabCourseMapping,
  setLabSubjectMapping,
  deleteLabSubjectMapping,
  upsertLab,
  listSections,
  listSectionSubjects,
  listTeachingAssignments,
  getScheduleConfig,
} from '../db/repo.js'
import { saveLocalDb } from '../db/localDb.js'
import { labFitProblems, labRoomRequirement, LAB_ROOM_WEEKLY_PERIODS, subjectLabCapacity, MAX_SEATS, MIN_SEATS, type LabFitProblem, type SubjectLabCapacityCheck } from '../utils/labCapacity.js'
import { isFloatingSubject } from '../utils/subjectPairs.js'

export const labsRouter = Router()

const labSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  capacity: z.number().int().positive().nullable().optional(),
  labIncharges: z.array(z.string()).max(3).optional(),
  attender: z.string().trim().optional(),
  teachersPerLab: z.number().int().min(1).max(10).optional(),
  slotsPerLab: z.number().int().min(1).max(10).optional(),
})
const labEditSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  capacity: z.number().int().min(MIN_SEATS).max(MAX_SEATS).nullable().optional(),
  labIncharges: z.array(z.string()).max(3).optional(),
  attender: z.string().trim().optional(),
  teachersPerLab: z.number().int().min(1).max(10).optional(),
  slotsPerLab: z.number().int().min(1).max(10).optional(),
})
const courseMappingSchema = z.object({ labId: z.string().min(1), courseId: z.string().min(1) })
const subjectMappingSchema = z.object({
  labId: z.string().min(1),
  subjectId: z.string().min(1),
  sectionId: z.string().min(1).nullable().optional(),
})
/** Replace every "for all sections" room of one subject in one go (the Settings → Lab rooms chips). */
const subjectRoomsSchema = z.object({
  subjectId: z.string().min(1),
  labIds: z.array(z.string().min(1)).max(100),
})

/** The warning shown when a subject's weekly periods do not fit in the rooms picked for it. */
function labCapacityMessage(subject: { code: string; name: string } | undefined, check: SubjectLabCapacityCheck): string {
  const label = subject ? `${subject.code} ${subject.name}` : check.subjectId
  const per = check.sections > 0 ? ` (${check.perSection} per section × ${check.sections} section${check.sections === 1 ? '' : 's'})` : ''
  const rooms = check.rooms === 1 ? 'room' : 'rooms'
  const blocks = check.unit > 1 ? ` in whole ${check.unit}-period blocks` : ''
  return `${label} needs ${check.periods} lab periods a week${per}. The ${check.rooms} selected ${rooms} have only ${check.free} usable periods${blocks} (${LAB_ROOM_WEEKLY_PERIODS} periods a week each). Add another lab room or free a room's periods.`
}

labsRouter.get('/', async (_req, res, next) => {
  try {
    const [labs, legacy, subjectMaps, subjects, courses] = await Promise.all([listLabs(), listLabCourseMappings(), listLabSubjectMappings(), listSubjects(), listCourses()])
    // the rooms really in use are the subject/section mappings; show them as courses (a subject's lab course is CODE_LAB when it has theory too)
    const codeOf = new Map(subjects.map(s => [s.id, s.code]))
    const courseIds = new Set(courses.map(c => c.id))
    res.json(labs.map(l => {
      const ids = new Set(legacy.filter(m => m.labId === l.id).map(m => m.courseId))
      for (const m of subjectMaps.filter(x => x.labId === l.id)) {
        const code = codeOf.get(m.subjectId)
        if (!code) continue
        if (courseIds.has(`${code}_LAB`)) ids.add(`${code}_LAB`); else if (courseIds.has(code)) ids.add(code)
      }
      return {
        ...l,
        labIncharges: l.labIncharges ?? [],
        teachersPerLab: l.teachersPerLab ?? 2,
        slotsPerLab: l.slotsPerLab ?? 1,
        courseIds: [...ids],
      }
    }))
  } catch (err) {
    next(err)
  }
})

// GET /labs/requirements -> what the week needs from the rooms, and how the rooms stand against it.
// Shown on top of Settings → Lab rooms: minimum rooms needed, rooms configured, blocks a week, sections without a room.
labsRouter.get('/requirements', async (_req, res, next) => {
  try {
    const [labs, sections, offerings, assignments, mappings, config, subjects] = await Promise.all([
      listLabs(), listSections(), listSectionSubjects(), listTeachingAssignments(), listLabSubjectMappings(),
      getScheduleConfig(), listSubjects(),
    ])
    const floating = new Set(subjects.filter(isFloatingSubject).map(s => s.id))
    res.json(labRoomRequirement({ labs, sections, offerings, teachingAssignments: assignments, mappings, config, floating }))
  } catch (err) {
    next(err)
  }
})

labsRouter.post('/', async (req, res, next) => {
  try {
    const parsed = labSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() })
    const labData = {
      ...parsed.data,
      capacity: parsed.data.capacity ?? null,
      labIncharges: parsed.data.labIncharges ?? [],
      teachersPerLab: parsed.data.teachersPerLab ?? 2,
      slotsPerLab: parsed.data.slotsPerLab ?? 1,
    }
    await upsertLab(labData)
    saveLocalDb()
    res.status(201).json(labData)
  } catch (err) {
    next(err)
  }
})

/**
 * The sections a new room mapping would serve whose class strength is above the room's seats. A room for one section
 * serves that section; a room for all sections serves every running section of the subject that has no room of its own.
 */
export async function roomTooSmallFor(labId: string, subjectId: string, sectionId: string | null): Promise<LabFitProblem[]> {
  const [labs, sections, offerings, maps] = await Promise.all([listLabs(), listSections(), listSectionSubjects(), listLabSubjectMappings()])
  const running = new Set(sections.filter(s => s.active !== false).map(s => s.id))
  const mine = offerings.filter(o => o.subjectId === subjectId && running.has(o.sectionId) && (!sectionId || o.sectionId === sectionId))
  // only the proposed room: a room for one section replaces nothing else here, the check is about this room alone
  return labFitProblems({
    labs, sections, offerings: mine,
    mappings: sectionId ? [{ labId, subjectId, sectionId }] : [...maps.filter(m => m.subjectId === subjectId && m.sectionId), { labId, subjectId, sectionId: null }],
  }).filter(p => p.labId === labId)
}

export function tooSmallMessage(problems: LabFitProblem[]): string {
  const lab = problems[0]
  const list = problems.map(p => `${p.sectionId} (${p.students} students)`).join(', ')
  const forAll = problems.length > 1 || problems.some(p => p.sectionId !== lab.sectionId)
  return `${lab.labName} has ${lab.seats} seats, too small for section${forAll ? 's' : ''} ${list}. Choose a bigger room${forAll ? ', or give those sections their own room under "A different room for a section"' : ''}.`
}

// PATCH /labs/:id { name?, capacity?, labIncharges?, teachersPerLab?, slotsPerLab? } -> update room details.
labsRouter.patch('/:id', async (req, res, next) => {
  try {
    const parsed = labEditSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: 'INVALID_INPUT', message: `Invalid input for lab room.` })
    const labs = await listLabs()
    const lab = labs.find(l => l.id === req.params.id)
    if (!lab) return res.status(404).json({ error: 'NOT_FOUND', message: 'Lab room not found.' })
    const name = parsed.data.name ?? lab.name
    if (labs.some(l => l.id !== lab.id && l.name.toLowerCase() === name.toLowerCase())) return res.status(409).json({ error: 'DUPLICATE_NAME', message: 'Another room already has that name.' })
    const capacity = parsed.data.capacity === undefined ? lab.capacity ?? null : parsed.data.capacity
    const labIncharges = parsed.data.labIncharges !== undefined ? parsed.data.labIncharges : (lab.labIncharges ?? [])
    const attender = parsed.data.attender !== undefined ? parsed.data.attender : (lab.attender ?? '')
    const teachersPerLab = parsed.data.teachersPerLab !== undefined ? parsed.data.teachersPerLab : (lab.teachersPerLab ?? 2)
    const slotsPerLab = parsed.data.slotsPerLab !== undefined ? parsed.data.slotsPerLab : (lab.slotsPerLab ?? 1)

    const updated = {
      ...lab,
      name,
      capacity,
      capacitySource: capacity == null ? 'NOT_SPECIFIED' as const : 'OFFICIAL' as const,
      labIncharges,
      attender,
      teachersPerLab,
      slotsPerLab,
    }
    await upsertLab(updated)
    saveLocalDb()
    const [sections, offerings, maps] = await Promise.all([listSections(), listSectionSubjects(), listLabSubjectMappings()])
    const running = new Set(sections.filter(s => s.active !== false).map(s => s.id))
    const tooSmall = labFitProblems({ labs: [updated], sections, offerings: offerings.filter(o => running.has(o.sectionId)), mappings: maps })
    res.json({ ...updated, tooSmall })
  } catch (err) {
    next(err)
  }
})

// Legacy global course ↔ lab mapping kept for compatibility with older UI.
labsRouter.post('/mapping', async (req, res, next) => {
  try {
    const parsed = courseMappingSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() })
    await setLabCourseMapping(parsed.data.labId, parsed.data.courseId)
    saveLocalDb()
    res.status(201).json(parsed.data)
  } catch (err) {
    next(err)
  }
})

// Canonical section-aware subject ↔ lab mapping.
labsRouter.get('/subject-mapping', async (_req, res, next) => {
  try {
    res.json(await listLabSubjectMappings())
  } catch (err) {
    next(err)
  }
})

labsRouter.post('/subject-mapping', async (req, res, next) => {
  try {
    const parsed = subjectMappingSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() })
    const tooSmall = await roomTooSmallFor(parsed.data.labId, parsed.data.subjectId, parsed.data.sectionId ?? null)
    if (tooSmall.length) return res.status(409).json({ error: 'ROOM_TOO_SMALL', message: tooSmallMessage(tooSmall), tooSmall })
    // single mappings stay permissive (older screens and per-section fixes); the bulk PUT below is what gates the
    // subject's room set on the 24-period rule.
    await setLabSubjectMapping(parsed.data.labId, parsed.data.subjectId, parsed.data.sectionId ?? null)
    saveLocalDb()
    res.status(201).json({ ...parsed.data, sectionId: parsed.data.sectionId ?? null })
  } catch (err) {
    next(err)
  }
})

/**
 * PUT /labs/subject-mapping { subjectId, labIds } -> replace the subject's rooms "for all sections" at once.
 *
 * The rooms are saved as a pool: the capacity plan gives the subject only the periods it needs from each room, so the
 * rest of a room stays available to other subjects. A pool that is still short is saved too (with a warning), because
 * rooms have to be added, removed or swapped one at a time; the solver's pre-validation refuses to generate a timetable
 * while a subject has more lab periods than its rooms can carry. A room that has become too small after a strength or
 * seat change can always be removed, but a newly added room that is too small is refused.
 */
labsRouter.put('/subject-mapping', async (req, res, next) => {
  try {
    const parsed = subjectRoomsSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: 'INVALID_INPUT', message: 'Send { subjectId, labIds }.' })
    const { subjectId } = parsed.data
    const labIds = [...new Set(parsed.data.labIds)]
    const [labs, sections, offerings, mappings, subjects] = await Promise.all([
      listLabs(), listSections(), listSectionSubjects(), listLabSubjectMappings(), listSubjects(),
    ])
    const subject = subjects.find(s => s.id === subjectId)
    if (!subject) return res.status(404).json({ error: 'NOT_FOUND', message: 'Subject not found.' })
    const unknown = labIds.find(id => !labs.some(l => l.id === id))
    if (unknown) return res.status(400).json({ error: 'UNKNOWN_LAB', message: `Lab room ${unknown} does not exist.` })

    // keep the per-section rooms; replace only the "for all sections" set
    const proposed = [
      ...mappings.filter(m => m.subjectId === subjectId && m.sectionId),
      ...labIds.map(labId => ({ labId, subjectId, sectionId: null })),
    ]
    const running = new Set(sections.filter(s => s.active !== false).map(s => s.id))
    const tooSmall = labFitProblems({
      labs, sections,
      offerings: offerings.filter(o => o.subjectId === subjectId && running.has(o.sectionId)),
      mappings: proposed,
    })
    const check = subjectLabCapacity({ labs, sections, offerings, mappings: proposed, subjectId, subjects })
    const currentGlobals = mappings.filter(m => m.subjectId === subjectId && !m.sectionId)
    const added = labIds.filter(id => !currentGlobals.some(m => m.labId === id))
    const tooSmallAdded = tooSmall.filter(p => added.includes(p.labId))
    if (tooSmallAdded.length) {
      const first = tooSmallAdded.filter(p => p.labId === tooSmallAdded[0].labId)
      return res.status(409).json({ error: 'ROOM_TOO_SMALL', message: tooSmallMessage(first), tooSmall: tooSmallAdded })
    }
    for (const m of currentGlobals) if (!labIds.includes(m.labId)) await deleteLabSubjectMapping(m.labId, subjectId, null)
    for (const id of labIds) if (!currentGlobals.some(m => m.labId === id)) await setLabSubjectMapping(id, subjectId, null)
    saveLocalDb()
    const warning = [
      [...new Set(tooSmall.map(p => p.labId))].map(id => tooSmallMessage(tooSmall.filter(p => p.labId === id))).join(' '),
      check.shortBy > 0 ? labCapacityMessage(subject, check) : '',
    ].filter(Boolean).join(' ')
    res.json({
      success: true,
      subjectId,
      labIds,
      capacity: check,
      ...(tooSmall.length ? { tooSmall } : {}),
      ...(warning ? { warning } : {}),
    })
  } catch (err) {
    next(err)
  }
})

labsRouter.delete('/subject-mapping', async (req, res, next) => {
  try {
    const parsed = subjectMappingSchema.safeParse(req.query)
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() })
    await deleteLabSubjectMapping(parsed.data.labId, parsed.data.subjectId, parsed.data.sectionId ?? null)
    saveLocalDb()
    res.status(204).end()
  } catch (err) {
    next(err)
  }
})

labsRouter.delete('/mapping', async (req, res, next) => {
  try {
    const parsed = courseMappingSchema.safeParse(req.query)
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() })
    await deleteLabCourseMapping(parsed.data.labId, parsed.data.courseId)
    saveLocalDb()
    res.status(204).end()
  } catch (err) {
    next(err)
  }
})

labsRouter.delete('/:id', async (req, res, next) => {
  try {
    await deleteLab(req.params.id)
    saveLocalDb()
    res.status(204).end()
  } catch (err) {
    next(err)
  }
})
