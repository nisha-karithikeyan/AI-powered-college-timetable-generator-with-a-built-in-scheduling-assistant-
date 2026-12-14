/**
 * Lab-room preferences.
 *
 * A lab instructor says which physical lab room(s) they want to handle in a
 * semester. The HOD reviews the choices exactly like subject preferences and,
 * when assigning, writes the chosen teachers into `Lab.labIncharges` — so the
 * same assignment is visible (and editable) in Settings → Lab rooms.
 */
import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import {
  deleteLabRoomPreference,
  getAllocationSettings,
  getCurrentAcademicCycle,
  getFaculty,
  getFacultyPreferences,
  getLabRoomPreferences,
  hodChangeLabRoomPreference,
  listFaculty,
  listLabSubjectMappings,
  listLabs,
  listSubjects,
  reviewLabRoomPreference,
  saveLabRoomPreferences,
  upsertLab,
} from '../db/repo.js'
import { saveLocalDb } from '../db/localDb.js'
import { requireAuth, requireRole } from '../auth/middleware.js'
import { isLabInstructor } from '../utils/designation.js'
import { SEMESTER_TO_YEAR, isSpecificSemester, semestersForCycle, type AcademicCycle } from '../utils/academicCycle.js'
import type { Lab, PreferenceStatus, Subject } from '../types.js'

export const labPreferencesRouter = Router()

const roomItemSchema = z.object({
  labId: z.string().min(1),
  semester: z.string().optional(),
  academicYear: z.string().optional(),
  preferenceRank: z.number().int().min(1).optional(),
})
const batchSchema = z.object({ items: z.array(roomItemSchema).max(50) })
const reviewSchema = z.object({
  status: z.enum(['APPROVED', 'REJECTED', 'CHANGES_REQUESTED', 'SUBMITTED']),
  comment: z.string().max(1000).optional(),
})
const assignSchema = z.object({
  labId: z.string().min(1),
  facultyId: z.string().min(1),
  assign: z.boolean().optional(),
})

/** The physical lab rooms used by a semester's subjects (all rooms when nothing is mapped yet). */
async function roomsForSemester(semester: string, extraLabIds: Set<string> = new Set()): Promise<{
  rooms: Array<Lab & { subjects: Array<Pick<Subject, 'id' | 'code' | 'name' | 'year' | 'semester'>> }>
  subjects: Subject[]
}> {
  const [labs, subjects, mappings] = await Promise.all([listLabs(), listSubjects(), listLabSubjectMappings()])
  const semesterSubjects = subjects.filter(s => s.semester === semester)
  const byId = new Map(semesterSubjects.map(s => [s.id, s]))
  const byLab = new Map<string, Subject[]>()
  for (const m of mappings) {
    const sub = byId.get(m.subjectId)
    if (!sub) continue
    byLab.set(m.labId, [...(byLab.get(m.labId) ?? []), sub])
  }
  // Rooms used by the semester's subjects; when nothing is mapped, every room.
  // `extraLabIds` keeps rooms that have choices for this semester on the HOD screen.
  const hasMapped = labs.some(l => byLab.has(l.id))
  const mapped = labs.filter(l => byLab.has(l.id) || extraLabIds.has(l.id))
  const rooms = (hasMapped ? mapped : labs).map(l => ({
    ...l,
    subjects: (byLab.get(l.id) ?? []).map(s => ({ id: s.id, code: s.code, name: s.name, year: s.year, semester: s.semester })),
  }))
  return { rooms, subjects }
}

/**
 * Every active lab room of a department, each carrying ALL the subjects it is
 * mapped to across every semester (one entry per subject, even when several
 * sections of that subject use the room). Faculty pick rooms per semester, but
 * they should be able to see the whole department's rooms at a glance.
 */
async function roomsForDepartment(department?: string | null): Promise<{
  rooms: Array<Lab & { subjects: Array<Pick<Subject, 'id' | 'code' | 'name' | 'year' | 'semester'>> }>
}> {
  const [labs, subjects, mappings] = await Promise.all([listLabs(), listSubjects(), listLabSubjectMappings()])
  const subjectById = new Map(subjects.map(s => [s.id, s]))
  const byLab = new Map<string, Map<string, Subject>>()
  for (const m of mappings) {
    const sub = subjectById.get(m.subjectId)
    if (!sub) continue
    const bucket = byLab.get(m.labId) ?? new Map<string, Subject>()
    bucket.set(sub.id, sub)
    byLab.set(m.labId, bucket)
  }
  const active = labs.filter(l => l.active !== false)
  const dept = String(department ?? '').trim().toLowerCase()
  const sameDept = dept ? active.filter(l => String(l.department ?? '').trim().toLowerCase() === dept) : active
  // Fall back to every room when no department label matches, so a room is never
  // hidden just because its department was left blank.
  const chosen = sameDept.length > 0 ? sameDept : active
  return {
    rooms: chosen
      .map(l => ({
        ...l,
        subjects: [...(byLab.get(l.id)?.values() ?? [])]
          .sort((a, b) => String(a.semester ?? '').localeCompare(String(b.semester ?? '')) || a.code.localeCompare(b.code))
          .map(s => ({ id: s.id, code: s.code, name: s.name, year: s.year, semester: s.semester })),
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  }
}

async function cycleSemesters(): Promise<{ cycle: AcademicCycle; allowed: string[] }> {
  const cycle = await getCurrentAcademicCycle()
  return { cycle, allowed: semestersForCycle(cycle) as string[] }
}

/** Name lookup for the room in-charge ids kept on a Lab row. */
function inchargeList(lab: Lab, names: Map<string, string>) {
  return (lab.labIncharges ?? []).filter(Boolean).map(facultyId => ({ facultyId, name: names.get(facultyId) ?? facultyId }))
}

// ── Faculty: the department's lab rooms, and my own choices ─────────────────

// GET /api/faculty/lab-rooms?semester=III
labPreferencesRouter.get('/faculty/lab-rooms', requireAuth, async (req: Request, res: Response) => {
  try {
    const semester = String(req.query.semester ?? '')
    const { cycle, allowed } = await cycleSemesters()
    if (!semester || !isSpecificSemester(semester) || !allowed.includes(semester)) {
      return res.status(400).json({ error: 'INVALID_SEMESTER', message: `semester must be one of ${allowed.join(', ')} for the ${cycle} cycle.` })
    }
    const me = await getFaculty(req.auth!.facultyId)
    if (!me) return res.status(401).json({ error: 'UNAUTHENTICATED', message: 'Session references an unknown faculty member.' })
    // The room list is department-wide, not semester-wide: every active room of
    // my department with all the subjects it serves. The semester only scopes
    // my own saved choices below.
    const [{ rooms }, prefs, allPrefs, faculty] = await Promise.all([
      roomsForDepartment(me.department),
      getLabRoomPreferences(req.auth!.facultyId),
      getLabRoomPreferences(),
      listFaculty(),
    ])
    const names = new Map(faculty.map(f => [f.id, f.name]))
    // how many teachers asked for each room, without exposing who they are to other faculty
    const counts = new Map<string, number>()
    for (const p of allPrefs) {
      if (p.status === 'SUBMITTED' || p.status === 'APPROVED') {
        counts.set(p.labId, (counts.get(p.labId) ?? 0) + 1)
      }
    }
    return res.json({
      semester,
      cycle,
      department: me.department ?? null,
      isLabInstructor: isLabInstructor(me.designation),
      rooms: rooms.map(r => ({
        id: r.id,
        name: r.name,
        capacity: r.capacity ?? null,
        teachersPerLab: r.teachersPerLab ?? 2,
        slotsPerLab: r.slotsPerLab ?? 1,
        subjects: r.subjects,
        incharges: inchargeList(r, names),
        interestedCount: counts.get(r.id) ?? 0,
      })),
      preferences: prefs.filter(p => p.semester === semester),
    })
  } catch (err) { return res.status(500).json({ error: 'LAB_ROOMS_FAILED', message: (err as Error)?.message || 'Could not load lab rooms.' }) }
})

// GET /api/faculty/lab-preferences — the authenticated instructor's own choices
labPreferencesRouter.get('/faculty/lab-preferences', requireAuth, async (req: Request, res: Response) => {
  try {
    return res.json({ preferences: await getLabRoomPreferences(req.auth!.facultyId) })
  } catch (err) { return res.status(500).json({ error: 'LAB_PREFERENCES_FAILED', message: (err as Error)?.message || 'Could not load lab preferences.' }) }
})

/** Validate one batch without trusting the client. Returns the normalized rows or a ready response. */
async function validateBatch(facultyId: string, raw: unknown, forSubmit: boolean): Promise<
  { ok: true; items: Array<{ labId: string; semester: string; academicYear: string; preferenceRank: number }> } |
  { ok: false; status: number; body: { error: string; message: string } }
> {
  const parsed = batchSchema.safeParse(raw ?? { items: [] })
  if (!parsed.success) return { ok: false, status: 400, body: { error: 'INVALID_INPUT', message: 'items must be a list of lab-room choices.' } }
  const me = await getFaculty(facultyId)
  if (!me) return { ok: false, status: 401, body: { error: 'UNAUTHENTICATED', message: 'Session references an unknown faculty member.' } }
  if (!isLabInstructor(me.designation)) {
    return { ok: false, status: 403, body: { error: 'LAB_INSTRUCTOR_ONLY', message: 'Lab-room preferences are for lab instructors. Ask the HOD to update your designation.' } }
  }
  if (!parsed.data.items.length) {
    if (forSubmit) return { ok: false, status: 400, body: { error: 'NO_PREFERENCES', message: 'Choose at least one lab room before submitting.' } }
    return { ok: true, items: [] }
  }

  const { allowed } = await cycleSemesters()
  const labs = new Map((await listLabs()).map(l => [l.id, l]))
  const existing = await getLabRoomPreferences(facultyId)
  if (existing.some(p => p.status === 'SUBMITTED' || p.status === 'APPROVED')) {
    return { ok: false, status: 409, body: { error: 'PREFERENCES_LOCKED', message: 'Your lab-room preferences have been submitted or approved and can no longer be edited.' } }
  }

  const seenLabs = new Set<string>()
  const seenRanks = new Set<number>()
  const items: Array<{ labId: string; semester: string; academicYear: string; preferenceRank: number }> = []
  for (const [index, item] of parsed.data.items.entries()) {
    const lab = labs.get(item.labId)
    if (!lab) return { ok: false, status: 404, body: { error: 'LAB_NOT_FOUND', message: `Lab room ${item.labId} does not exist.` } }
    if (lab.active === false) return { ok: false, status: 400, body: { error: 'INACTIVE_LAB', message: `${lab.name} is not an active lab room.` } }
    if (seenLabs.has(lab.id)) return { ok: false, status: 400, body: { error: 'DUPLICATE_LAB', message: `${lab.name} is selected more than once.` } }
    seenLabs.add(lab.id)
    const semester = String(item.semester ?? '').trim()
    if (!isSpecificSemester(semester) || !allowed.includes(semester)) {
      return { ok: false, status: 400, body: { error: 'INVALID_SEMESTER', message: `Choose a semester of the current cycle (${allowed.join(', ')}).` } }
    }
    const rank = item.preferenceRank ?? index + 1
    if (!Number.isInteger(rank) || rank < 1) return { ok: false, status: 400, body: { error: 'INVALID_RANK', message: 'Preference rank must be a positive whole number.' } }
    if (seenRanks.has(rank)) return { ok: false, status: 400, body: { error: 'INVALID_RANK', message: `Duplicate preference rank ${rank}.` } }
    seenRanks.add(rank)
    items.push({ labId: lab.id, semester, academicYear: SEMESTER_TO_YEAR[semester] ?? '', preferenceRank: rank })
  }
  return { ok: true, items }
}

async function saveBatch(req: Request, res: Response, status: PreferenceStatus) {
  const facultyId = req.auth!.facultyId
  const config = await getAllocationSettings()
  if (config.preferencesOpen === false) {
    return res.status(403).json({ error: 'PREFERENCES_CLOSED', message: 'The HOD has closed the preference window.' })
  }
  const validation = await validateBatch(facultyId, req.body, status === 'SUBMITTED')
  if (!validation.ok) return res.status(validation.status).json(validation.body)
  try {
    const preferences = await saveLabRoomPreferences(facultyId, validation.items, status)
    return res.json({ success: true, status, preferences })
  } catch (err: any) {
    return res.status(409).json({ error: 'PREFERENCES_LOCKED', message: err?.message || 'Cannot modify locked preferences.' })
  }
}

// POST /api/faculty/lab-preferences/draft { items: [{ labId, semester, preferenceRank }] }
labPreferencesRouter.post('/faculty/lab-preferences/draft', requireAuth, (req, res) => saveBatch(req, res, 'DRAFT'))
// POST /api/faculty/lab-preferences/submit
labPreferencesRouter.post('/faculty/lab-preferences/submit', requireAuth, (req, res) => saveBatch(req, res, 'SUBMITTED'))

// ── HOD: review and assignment ──────────────────────────────────────────────

// GET /api/hod/lab-preferences?semester=III — every room of the semester with
// who chose it (rank + status) and who is currently its in-charge.
labPreferencesRouter.get('/hod/lab-preferences', requireAuth, requireRole('HOD'), async (req: Request, res: Response) => {
  try {
    const semester = String(req.query.semester ?? '')
    const { cycle, allowed } = await cycleSemesters()
    if (!semester || !isSpecificSemester(semester) || !allowed.includes(semester)) {
      return res.status(400).json({ error: 'INVALID_SEMESTER', message: `semester must be one of ${allowed.join(', ')} for the ${cycle} cycle.` })
    }
    const prefs = await getLabRoomPreferences()
    const semesterPrefs = prefs.filter(p => p.semester === semester && p.status !== 'DRAFT')
    const [faculty, { rooms }, subjectPrefs] = await Promise.all([
      listFaculty(),
      roomsForSemester(semester, new Set(semesterPrefs.map(p => p.labId))),
      getFacultyPreferences(),
    ])
    const names = new Map(faculty.map(f => [f.id, f.name]))
    const labInstructorIds = new Set(faculty.filter(f => isLabInstructor(f.designation)).map(f => f.id))
    // Who already chose a practical subject in this semester — useful context for the HOD.
    const choseLabs = new Set(subjectPrefs.filter(p => p.semester === semester && p.status !== 'DRAFT').map(p => p.facultyId))

    return res.json({
      semester,
      cycle,
      rooms: rooms
        .map(room => {
          const interested = semesterPrefs
            .filter(p => p.labId === room.id)
            .sort((a, b) => (a.status === 'APPROVED' ? 0 : 1) - (b.status === 'APPROVED' ? 0 : 1) || a.preferenceRank - b.preferenceRank)
            .map(p => ({
              id: p.id,
              facultyId: p.facultyId,
              facultyName: names.get(p.facultyId) ?? p.facultyId,
              rank: p.preferenceRank,
              status: p.status,
              hodComment: p.hodComment ?? null,
              choseLabSubject: choseLabs.has(p.facultyId),
            }))
          return {
            id: room.id,
            name: room.name,
            capacity: room.capacity ?? null,
            teachersPerLab: room.teachersPerLab ?? 2,
            slotsPerLab: room.slotsPerLab ?? 1,
            subjects: room.subjects,
            incharges: inchargeList(room, names),
            interested,
          }
        })
        // a room with choices but no mapping for this semester still belongs on the screen
        .sort((a, b) => a.name.localeCompare(b.name)),
      preferences: semesterPrefs.map(p => ({
        id: p.id, facultyId: p.facultyId, facultyName: names.get(p.facultyId) ?? p.facultyId,
        labId: p.labId, semester: p.semester, academicYear: p.academicYear,
        preferenceRank: p.preferenceRank, status: p.status, hodComment: p.hodComment ?? null,
      })),
      teachers: faculty.map(f => ({
        facultyId: f.id,
        name: f.name,
        designation: f.designation ?? null,
        experience: f.allocationExperience ?? null,
        labInstructor: labInstructorIds.has(f.id),
      })),
      summary: {
        totalRooms: rooms.length,
        roomsWithIncharge: rooms.filter(r => (r.labIncharges ?? []).length > 0).length,
        submitted: semesterPrefs.filter(p => p.status === 'SUBMITTED').length,
        approved: semesterPrefs.filter(p => p.status === 'APPROVED').length,
      },
    })
  } catch (err) { return res.status(500).json({ error: 'LAB_PREFERENCES_FAILED', message: (err as Error)?.message || 'Could not load lab preferences.' }) }
})

// POST /api/hod/lab-preferences/:id/review { status, comment? }
labPreferencesRouter.post('/hod/lab-preferences/:id/review', requireAuth, requireRole('HOD'), async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id)
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'INVALID_INPUT', message: 'Invalid preference id.' })
    const parsed = reviewSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: 'INVALID_INPUT', message: 'Invalid review status.' })
    const status = parsed.data.status as PreferenceStatus
    const updated = await reviewLabRoomPreference(id, status, parsed.data.comment, req.auth!.facultyId)
    if (!updated) return res.status(404).json({ error: 'NOT_FOUND', message: 'Lab-room preference not found.' })
    return res.json({ success: true, preference: updated })
  } catch (err: any) { return res.status(409).json({ error: 'REVIEW_FAILED', message: err?.message || 'Could not review this preference.' }) }
})

// POST /api/hod/lab-preferences/:id/change { labId } — HOD switches the room
labPreferencesRouter.post('/hod/lab-preferences/:id/change', requireAuth, requireRole('HOD'), async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id)
    const labId = String(req.body?.labId ?? '')
    if (!Number.isInteger(id) || !labId) return res.status(400).json({ error: 'INVALID_INPUT', message: 'preference id and labId are required.' })
    const labs = await listLabs()
    const lab = labs.find(l => l.id === labId)
    if (!lab) return res.status(404).json({ error: 'LAB_NOT_FOUND', message: 'Lab room not found.' })
    const pref = (await getLabRoomPreferences()).find(p => p.id === id)
    if (!pref) return res.status(404).json({ error: 'NOT_FOUND', message: 'Lab-room preference not found.' })
    const updated = await hodChangeLabRoomPreference(id, lab.id, pref.semester, pref.academicYear)
    return res.json({ success: true, preference: updated })
  } catch (err) { return res.status(500).json({ error: 'CHANGE_FAILED', message: (err as Error)?.message || 'Could not change the room.' }) }
})

// DELETE /api/hod/lab-preferences/:id
labPreferencesRouter.delete('/hod/lab-preferences/:id', requireAuth, requireRole('HOD'), async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id)
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'INVALID_INPUT', message: 'Invalid preference id.' })
    const ok = await deleteLabRoomPreference(id)
    if (!ok) return res.status(404).json({ error: 'NOT_FOUND', message: 'Lab-room preference not found.' })
    return res.json({ success: true })
  } catch (err) { return res.status(500).json({ error: 'DELETE_FAILED', message: (err as Error)?.message || 'Could not remove this preference.' }) }
})

// POST /api/hod/lab-assign { labId, facultyId, assign } — the HOD makes a teacher
// the room's in-charge (or removes them). Writes Lab.labIncharges, the same field
// Settings → Lab rooms edits.
labPreferencesRouter.post('/hod/lab-assign', requireAuth, requireRole('HOD'), async (req: Request, res: Response) => {
  try {
    const parsed = assignSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: 'INVALID_INPUT', message: 'labId and facultyId are required.' })
    const { labId, facultyId } = parsed.data
    const assign = parsed.data.assign !== false
    const [labs, faculty] = await Promise.all([listLabs(), listFaculty()])
    const lab = labs.find(l => l.id === labId)
    if (!lab) return res.status(404).json({ error: 'LAB_NOT_FOUND', message: 'Lab room not found.' })
    const teacher = faculty.find(f => f.id === facultyId)
    if (!teacher) return res.status(404).json({ error: 'FACULTY_NOT_FOUND', message: 'Teacher not found.' })

    const current = (lab.labIncharges ?? []).filter(Boolean)
    if (assign) {
      if (!current.includes(facultyId)) {
        if (current.length >= 3) {
          return res.status(409).json({ error: 'TOO_MANY_INCHARGES', message: `${lab.name} already has 3 in-charges. Remove one before adding ${teacher.name}.` })
        }
        current.push(facultyId)
      }
    }
    const next = assign ? current : current.filter(id => id !== facultyId)
    const updated: Lab = { ...lab, labIncharges: next }
    await upsertLab(updated)
    saveLocalDb()
    const names = new Map(faculty.map(f => [f.id, f.name]))
    return res.json({ success: true, lab: { ...updated, incharges: inchargeList(updated, names) } })
  } catch (err) { return res.status(500).json({ error: 'ASSIGN_FAILED', message: (err as Error)?.message || 'Could not update the lab in-charges.' }) }
})
