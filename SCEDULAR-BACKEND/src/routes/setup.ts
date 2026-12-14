/**
 * Semester setup, all inside the app (no PDF/seed dependency):
 *   sections   - generate/remove the classes running this semester
 *   subjects   - the syllabus: add / edit / delete, with the sections that offer each one
 *   teachers   - add / remove, and issue logins
 *   dataset    - start from a blank dataset
 */
import { notifyPasswordChanged } from '../mail/notify.js'
import { sendMail } from '../mail/mailer.js'
import { Router } from 'express'
import { z } from 'zod'
import {
  listFaculty, getFaculty, upsertFaculty, deleteFacultyCascade,
  listSections, upsertSection, deleteSection,
  listSubjects, upsertSubject, deleteSubjectCascade, removeSectionSubjectOfferings,
  listSectionSubjects, upsertSectionSubject, listTeachingAssignments,
  upsertCourse, deleteCourse, getCurrentAcademicCycle, getFacultyPreferences, listLabs,
  listLabSubjectMappings, setLabSubjectMapping, deleteLabSubjectMapping,
  addTeachingAssignment, removeTeachingAssignment, setTeachingAssignmentComponent, hodChangePreferenceSubject, eraseGeneratedTimetables, getAllocationSettings,
  getScheduleConfig, listSubjectPairs, normalizePairPreferences, listDismissedBlockSuggestions, dismissBlockSuggestion,
  getElectiveBasket, saveElectiveBasket,
  addMailLog,
  listPinnedSlots, setPinnedSlots, clearPinnedSlots,
} from '../db/repo.js'
import { blockSuggestions } from '../utils/blockSuggestions.js'
import { MAX_THEORY_BLOCK, theoryBlockOf } from '../utils/theoryBlock.js'
import { fixedWeeklyMax, normaliseFixedSlots, teacherFixedSlots } from '../utils/fixedSlots.js'
import { staffingPolicy, weeklyLoads } from '../utils/staffing.js'
import { labBlockLength } from '../utils/grid.js'
import { applyWeeklyLimit, MAX_WEEKLY_LIMIT } from '../utils/weeklyLimit.js'
import { deriveInitialCourses, saveLocalDb, runAtomic, getLocalDb } from '../db/localDb.js'
import { requireAuth, requireRole } from '../auth/middleware.js'
import { generatePassword, generate8LetterPassword, hasPersonalPassword, setFacultyPassword, verifyFacultyPassword } from '../auth/passwords.js'
import { SEMESTER_TO_YEAR, isSpecificSemester, semesterInCycle, semestersForCycle } from '../utils/academicCycle.js'
import type { Subject, MentorBand, ChatConversation, ChatMember, ChatExtendedMessage } from '../types.js'
import { labFitProblems, MAX_STRENGTH } from '../utils/labCapacity.js'
import { tooSmallMessage } from './labs.js'
import {
  ELECTIVE_SEMESTERS,
  ElectiveBasketError,
  deriveElectiveBasket,
  electiveCategoryOf,
  resolveElectiveBasket,
  type ElectiveBasketInputGroup,
} from '../utils/electiveBasket.js'
import { ensureSemesterOfferings } from '../utils/semesterOfferings.js'

export const setupRouter = Router()
setupRouter.use('/setup', requireAuth, requireRole('HOD'))

export const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII']
export const SEM_NUM: Record<string, number> = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8 }
// Category and delivery type are independent. Keep every curriculum category
// available in Settings so existing imported values can be edited unchanged.
export const CATEGORIES = [
  'CORE', 'BASIC_SCIENCE', 'ENGINEERING_SCIENCE', 'HUMANITIES',
  'INTEGRATED', 'THEORY', 'LAB_ONLY', 'MANDATORY', 'ADDITIONAL',
  'PROFESSIONAL_ELECTIVE', 'OPEN_ELECTIVE', 'PROJECT', 'TRAINING',
  'VALUE_ADDED', 'OTHER',
] as const

const fail = (res: any, status: number, error: string, message: string) => res.status(status).json({ error, message })

// ───────────────────────── overview ─────────────────────────
setupRouter.get('/setup/overview', async (_req, res, next) => {
  try {
    const cycle = await getCurrentAcademicCycle()
    const [faculty, sections, subjects, offerings, assignments, labs, prefs] = await Promise.all([
      listFaculty(), listSections(), listSubjects(), listSectionSubjects(), listTeachingAssignments(), listLabs(), getFacultyPreferences(),
    ])
    const logins = await Promise.all(faculty.map(async f => [f.id, await hasPersonalPassword(f.id)] as const))
    const withLogin = new Set(logins.filter(([, ok]) => ok).map(([id]) => id))
    const semesters = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'].filter(s => semesterInCycle(s, cycle)).map(sem => {
      const secs = sections.filter(s => s.semester === sem && s.active !== false)
      const secIds = new Set(secs.map(s => s.id))
      const subs = subjects.filter(s => s.semester === sem)
      const offered = offerings.filter(o => secIds.has(o.sectionId))
      const offeredIds = new Set(offered.map(o => o.id))
      const staffed = offered.filter(o => assignments.some(a => a.sectionSubjectId === o.id)).length
      return {
        semester: sem, year: SEMESTER_TO_YEAR[sem], sections: secs.length, subjects: subs.length,
        subjectsOffered: new Set(offered.map(o => o.subjectId)).size, offerings: offeredIds.size, staffed,
        choices: prefs.filter(p => p.semester === sem && p.status !== 'DRAFT').length,
        choicesPending: prefs.filter(p => p.semester === sem && p.status !== 'DRAFT' && p.status !== 'APPROVED').length,
      }
    })
    const teachers = faculty.filter(f => f.role !== 'HOD')
    res.json({
      cycle, semesters,
      teachers: { total: teachers.length, withLogin: teachers.filter(t => withLogin.has(t.id)).length },
      labs: labs.length,
    })
  } catch (err) { next(err) }
})

// ───────────────────────── sections ─────────────────────────
const sectionsBody = z.object({
  semester: z.string(),
  count: z.number().int().min(1).max(26),
})

export function sectionId(semester: string, letter: string): string {
  const n = SEM_NUM[semester]
  const yearNo = Math.ceil(n / 2)
  return n % 2 === 1 ? `Y${yearNo}-${letter}` : `Y${yearNo}S${n}-${letter}`
}

// POST /setup/sections { semester, count } -> makes the class sections A.. (continuing after existing ones) and
// offers every subject of that semester to them.
setupRouter.post('/setup/sections', async (req, res, next) => {
  try {
    const p = sectionsBody.safeParse(req.body)
    if (!p.success || !isSpecificSemester(p.data.semester)) return fail(res, 400, 'INVALID_INPUT', 'Give a semester (I–VIII) and a section count (1–26).')
    const { semester, count } = p.data
    const year = SEMESTER_TO_YEAR[semester]
    const cycle = await getCurrentAcademicCycle()
    const existing = (await listSections()).filter(s => s.semester === semester)
    const letters = existing.map(s => s.id.slice(-1)).sort()
    const created: string[] = []
    let code = letters.length ? letters[letters.length - 1].charCodeAt(0) + 1 : 65
    for (let i = 0; i < count; i++, code++) {
      if (code > 90) return fail(res, 400, 'TOO_MANY_SECTIONS', 'No more section letters (A–Z) are free for this semester.')
      const letter = String.fromCharCode(code)
      const n = SEM_NUM[semester]
      const yearRoman = ROMAN[Math.ceil(n / 2)]
      await upsertSection({
        id: sectionId(semester, letter),
        name: `${yearRoman} Year AI&DS ${letter}${n % 2 === 0 ? ` (Sem ${semester})` : ''}`,
        year, semester, department: 'AI & DS', studentCount: null, active: semesterInCycle(semester, cycle),
      })
      created.push(sectionId(semester, letter))
    }
    // The new sections must take every non-elective subject of the semester (electives stay with the saved groups).
    await ensureSemesterOfferings(semester)
    saveLocalDb()
    res.status(201).json({ created })
  } catch (err) { next(err) }
})

// PATCH /setup/sections/:id { classIncharge?, studentCount? } -> the teacher printed as "CLASS INCHARGE" on the section's
// timetable, and the class strength (students; null clears). Only the fields sent are changed.
setupRouter.patch('/setup/sections/:id', async (req, res, next) => {
  try {
    const sec = (await listSections()).find(s => s.id === req.params.id)
    if (!sec) return fail(res, 404, 'NOT_FOUND', 'Section not found.')
    const body = req.body ?? {}
    const next_ = { ...sec }
    if ('classIncharge' in body) {
      const fid = body.classIncharge ?? null
      if (fid !== null && !(await getFaculty(String(fid)))) return fail(res, 400, 'UNKNOWN_TEACHER', 'That teacher does not exist.')
      next_.classIncharge = fid
    }
    if ('studentCount' in body) {
      const n = strengthValue(body.studentCount)
      if (n === undefined) return fail(res, 400, 'INVALID_STRENGTH', `Class strength must be a whole number from 1 to ${MAX_STRENGTH}, or empty.`)
      next_.studentCount = n
    }
    await upsertSection(next_)
    saveLocalDb()
    res.json({ id: sec.id, classIncharge: next_.classIncharge ?? null, studentCount: next_.studentCount ?? null, tooSmall: await tooSmallRooms([sec.id]) })
  } catch (err) { next(err) }
})

// POST /setup/sections/strength { semester, studentCount } -> the same class strength for every section of a semester.
setupRouter.post('/setup/sections/strength', async (req, res, next) => {
  try {
    const semester = String(req.body?.semester ?? '')
    const n = strengthValue(req.body?.studentCount)
    if (!isSpecificSemester(semester)) return fail(res, 400, 'INVALID_INPUT', 'Give a semester (I–VIII).')
    if (n === undefined) return fail(res, 400, 'INVALID_STRENGTH', `Class strength must be a whole number from 1 to ${MAX_STRENGTH}, or empty.`)
    const secs = (await listSections()).filter(s => s.semester === semester)
    for (const s of secs) await upsertSection({ ...s, studentCount: n })
    saveLocalDb()
    res.json({ updated: secs.length, studentCount: n, tooSmall: await tooSmallRooms(secs.map(s => s.id)) })
  } catch (err) { next(err) }
})

/** null clears; undefined means the value is not a valid strength */
function strengthValue(v: unknown): number | null | undefined {
  if (v === null || v === '') return null
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : NaN
  return Number.isInteger(n) && n >= 1 && n <= MAX_STRENGTH ? n : undefined
}

/** lab rooms set for these sections that are now smaller than the class */
async function tooSmallRooms(sectionIds: string[]) {
  const ids = new Set(sectionIds)
  const [labs, sections, offerings, mappings, subjects] = await Promise.all([listLabs(), listSections(), listSectionSubjects(), listLabSubjectMappings(), listSubjects()])
  const code = new Map(subjects.map(s => [s.id, s.code]))
  return labFitProblems({ labs, sections, offerings: offerings.filter(o => ids.has(o.sectionId)), mappings })
    .map(p => ({ ...p, subjectCode: code.get(p.subjectId) ?? p.subjectId }))
}

setupRouter.delete('/setup/sections/:id', async (req, res, next) => {
  try {
    const sec = (await listSections()).find(s => s.id === req.params.id)
    if (!sec) return fail(res, 404, 'NOT_FOUND', 'Section not found.')
    await deleteSection(sec.id)
    saveLocalDb()
    res.json({ success: true })
  } catch (err) { next(err) }
})

export function normalizeSubjectCategory(val: unknown): unknown {
  if (typeof val !== 'string') return val
  const c = val.trim().toUpperCase().replace(/\s+/g, '_')
  if (c === 'PROFESSIONAL_CORE' || c === 'CORE') return 'CORE'
  if (c === 'BASIC_SCIENCE') return 'BASIC_SCIENCE'
  if (c === 'ENGINEERING_SCIENCE') return 'ENGINEERING_SCIENCE'
  if (c === 'HUMANITIES') return 'HUMANITIES'
  if (c === 'PROFESSIONAL_ELECTIVE' || c === 'ELECTIVE' || c === 'PE') return 'PROFESSIONAL_ELECTIVE'
  if (c === 'OPEN_ELECTIVE' || c === 'OE') return 'OPEN_ELECTIVE'
  if (c === 'MANDATORY' || c === 'MC') return 'MANDATORY'
  if (c === 'ADDITIONAL') return 'ADDITIONAL'
  if (c === 'LAB_ONLY' || c === 'LABORATORY') return 'LAB_ONLY'
  if (c === 'PROJECT' || c === 'EEC') return 'PROJECT'
  return c
}

// ───────────────────────── subjects (syllabus) ─────────────────────────
const subjectBody = z.object({
  code: z.string().trim().min(2).max(24),
  name: z.string().trim().min(2).max(120),
  semester: z.string(),
  deliveryType: z.enum(['THEORY', 'INTEGRATED', 'LAB', 'PROJECT']),
  theoryPeriods: z.number().int().min(0).max(12),
  labPeriods: z.number().int().min(0).max(12),
  credits: z.number().int().min(0).max(10).optional(),
  category: z.preprocess(normalizeSubjectCategory, z.enum(CATEGORIES)).optional(),
  /** Sections that run it. Omit to offer it to every active section of the semester. */
  sectionIds: z.array(z.string()).optional(),
  /** Lab rooms that can host the lab part (for lab / integrated subjects). */
  labIds: z.array(z.string()).optional(),
  /** Printing details for the class timetable sheets. */
  shortName: z.string().trim().max(24).nullable().optional(),
  ltp: z.tuple([z.number().int().min(0).max(9), z.number().int().min(0).max(9), z.number().int().min(0).max(9)]).nullable().optional(),
  printAs: z.enum(['THEORY', 'PRACTICAL']).nullable().optional(),
  /** "Periods in a row" for the theory part: 1 separate (default) or any longer block (utils/theoryBlock.ts). Omit to keep it. */
  theoryBlock: z.number().int().min(1).max(MAX_THEORY_BLOCK).nullable().optional(),
  /** Continuous block length per lab session (e.g. 2 for 4L = 2L+2L). Null/omitted derives default from labPeriods. */
  labBlock: z.number().int().min(1).max(3).nullable().optional(),
  /** Custom override for teacher preference slots (1-30). Omit/null for automatic derivation based on 18 weekly cap. */
  customSlots: z.number().int().min(1).max(30).nullable().optional(),
})

/** Validate lab pattern block length against weekly lab periods. */
export function checkLabBlock(labPeriods: number, block: number | null | undefined): string | null {
  if (labPeriods <= 0 || block == null) return null
  if (block < 1 || block > 3 || labPeriods % block !== 0) {
    return `Lab pattern (${block} periods/session) must divide ${labPeriods} lab periods/week cleanly (for 4L use 2+2).`
  }
  return null
}

/** Canonical labBlock value stored on Subject: derived via labBlockLength when weekly labPeriods > 0. */
export function storedLabBlock(labPeriods: number, block: number | null | undefined): number | null {
  if (labPeriods <= 0) return null
  return labBlockLength(labPeriods, block)
}

/** "Periods in a row" must fit the theory periods: null when fine, else the refusal */
export function checkTheoryBlock(theoryPeriods: number, block: number | null | undefined): string | null {
  if (!block || block <= 1) return null
  if (theoryPeriods < 2) return 'Periods in a row needs at least 2 theory periods a week.'
  if (block > MAX_THEORY_BLOCK) return `Periods in a row can be at most ${MAX_THEORY_BLOCK}.`
  if (block > theoryPeriods) return `Periods in a row (${block}) cannot be more than the theory periods a week (${theoryPeriods}).`
  return null
}

/** the value stored on the subject: null for separate periods (also when the theory periods no longer allow a block) */
export function storedTheoryBlock(theoryPeriods: number, block: number | null | undefined): number | null {
  if (!block || block <= 1 || theoryPeriods < 2) return null
  return Math.min(block, theoryPeriods)
}

export function checkPeriods(b: { semester: string; deliveryType: string; theoryPeriods: number; labPeriods: number }): string | null {
  if (!isSpecificSemester(b.semester)) return 'Semester must be I–VIII.'
  if (b.deliveryType === 'THEORY' && (b.theoryPeriods < 1 || b.labPeriods !== 0)) return 'A theory subject needs theory periods and no lab periods.'
  if (b.deliveryType === 'LAB' && (b.labPeriods < 1 || b.theoryPeriods !== 0)) return 'A lab subject needs lab periods and no theory periods.'
  if (b.deliveryType === 'INTEGRATED' && (b.theoryPeriods < 1 || b.labPeriods < 1)) return 'An integrated subject needs both theory and lab periods.'
  // Project Work is not placed in the timetable grid; it is printed under PRACTICALS and assigned a guide.
  if (b.deliveryType === 'PROJECT' && (b.theoryPeriods !== 0 || b.labPeriods !== 0)) return 'A project subject has no timetable periods (set both theory and lab periods to 0).'
  if (b.labPeriods > 6 || b.labPeriods === 5) return 'Lab periods per week must be 1–4 or 6 (for 4L use 2L+2L pattern; a single continuous block cannot cross tea or lunch).'
  return null
}

export async function writeSubjectCourses(sub: Subject) {
  for (const c of deriveInitialCourses([sub])) await upsertCourse(c)
}

/**
 * Rooms newly given to a subject for all its sections must hold every class they would serve (sections with a room of their
 * own keep it). Returns the refusal message, or null when they fit or a size is not set.
 */
async function newRoomsTooSmall(subjectId: string, sectionIds: string[], labIds: string[] | undefined, labPeriods: number): Promise<string | null> {
  if (!labIds?.length || labPeriods <= 0) return null
  const [labs, sections, maps] = await Promise.all([listLabs(), listSections(), listLabSubjectMappings()])
  const running = new Set(sections.filter(x => x.active !== false).map(x => x.id))
  const mine = maps.filter(m => m.subjectId === subjectId)
  const added = labIds.filter(id => !mine.some(m => !m.sectionId && m.labId === id))
  const problems = labFitProblems({
    labs, sections,
    offerings: sectionIds.filter(id => running.has(id)).map(sectionId => ({ sectionId, subjectId, labPeriods })),
    mappings: [...mine.filter(m => m.sectionId), ...added.map(labId => ({ labId, subjectId, sectionId: null }))],
  }).filter(x => added.includes(x.labId))
  return problems.length ? tooSmallMessage(problems.filter(x => x.labId === problems[0].labId)) : null
}

export async function syncLabRooms(sub: Subject, labIds: string[] | undefined) {
  if (labIds === undefined) return
  const wanted = (sub.labPeriods ?? 0) > 0 ? labIds : []
  const current = (await listLabSubjectMappings()).filter(m => m.subjectId === sub.id && !m.sectionId)
  for (const id of wanted) if (!current.some(m => m.labId === id)) await setLabSubjectMapping(id, sub.id, null)
  for (const m of current) if (!wanted.includes(m.labId)) await deleteLabSubjectMapping(m.labId, sub.id, null)
}

export async function syncOfferings(sub: Subject, wanted: string[]) {
  const offerings = await listSectionSubjects()
  const have = new Set(offerings.filter(o => o.subjectId === sub.id).map(o => o.sectionId))
  for (const sid of wanted) {
    await upsertSectionSubject({ sectionId: sid, subjectId: sub.id, theoryPeriods: sub.theoryPeriods ?? 0, labPeriods: sub.labPeriods ?? 0, labBlockLength: labBlockLength(sub.labPeriods ?? 0, sub.labBlock) })
  }
  // A subject that turned from theory into a lab (or back) keeps its teachers: their THEORY rows become LAB rows (or back),
  // so every teacher keeps the same classes. Integrated subjects have both parts and are left alone.
  const from = (sub.theoryPeriods ?? 0) === 0 && (sub.labPeriods ?? 0) > 0 ? 'THEORY' : (sub.labPeriods ?? 0) === 0 && (sub.theoryPeriods ?? 0) > 0 ? 'LAB' : null
  if (from) {
    const to = from === 'THEORY' ? 'LAB' : 'THEORY'
    const ssIds = new Set((await listSectionSubjects()).filter(o => o.subjectId === sub.id && wanted.includes(o.sectionId)).map(o => o.id))
    for (const ta of (await listTeachingAssignments()).filter(t => ssIds.has(t.sectionSubjectId) && t.component === from)) await setTeachingAssignmentComponent(ta.id, to)
  }
  const drop = [...have].filter(sid => !wanted.includes(sid))
  if (drop.length) await removeSectionSubjectOfferings(sub.id, drop)
}

setupRouter.get('/setup/subjects', async (_req, res, next) => {
  try {
    const [subjects, offerings, assignments, sections, labMaps] = await Promise.all([listSubjects(), listSectionSubjects(), listTeachingAssignments(), listSections(), listLabSubjectMappings()])
    const secById = new Map(sections.map(s => [s.id, s]))
    res.json(subjects.map(s => {
      const offs = offerings.filter(o => o.subjectId === s.id)
      const running = offs.filter(o => secById.get(o.sectionId)?.active !== false)
      return {
        id: s.id, code: s.code, name: s.name, year: s.year, semester: s.semester, deliveryType: s.deliveryType,
        category: (normalizeSubjectCategory(s.category) as string) || 'CORE',
        credits: s.credits ?? 0, theoryPeriods: s.theoryPeriods, labPeriods: s.labPeriods,
        sectionIds: offs.map(o => o.sectionId),
        sectionNames: offs.map(o => secById.get(o.sectionId)?.name ?? o.sectionId),
        shortName: s.shortName ?? null, ltp: s.ltp ?? null, printAs: s.printAs ?? null,
        theoryBlock: theoryBlockOf(s),
        labBlock: labBlockLength(s.labPeriods ?? 0, s.labBlock ?? running[0]?.labBlockLength),
        customSlots: s.customSlots ?? null,
        // the continuous block lengths of the subject's sections (2 or 3 periods), used by the lab-room capacity plan
        labBlockLengths: [...new Set(running.map(o => o.labBlockLength ?? 3))].filter(n => n > 0),
        // one entry per block, so the screen can pool rooms without splitting a 2/3-period block
        labBlocks: running.flatMap(o => {
          const block = o.labBlockLength && o.labBlockLength > 0 ? o.labBlockLength : 3
          return Array.from({ length: Math.max(0, Math.floor(o.labPeriods / block)) }, () => block)
        }),
        labIds: labMaps.filter(m => m.subjectId === s.id && !m.sectionId).map(m => m.labId),
        // every room the subject can use, including rooms fixed for single sections (labIds above is only the 'any section' ones)
        labRooms: labMaps.filter(m => m.subjectId === s.id).map(m => ({ labId: m.labId, sectionId: m.sectionId })),
        staffed: offs.filter(o => assignments.some(a => a.sectionSubjectId === o.id)).length,
      }
    }))
  } catch (err) { next(err) }
})

setupRouter.post('/setup/subjects', async (req, res, next) => {
  try {
    const p = subjectBody.safeParse(req.body)
    if (!p.success) return fail(res, 400, 'INVALID_INPUT', p.error.issues[0]?.message ?? 'Invalid subject.')
    const b = p.data
    const problem = checkPeriods(b) ?? checkTheoryBlock(b.theoryPeriods, b.theoryBlock) ?? checkLabBlock(b.labPeriods, b.labBlock)
    if (problem) return fail(res, 400, 'INVALID_PERIODS', problem)
    const all = await listSubjects()
    if (all.some(s => s.code.toLowerCase() === b.code.toLowerCase())) return fail(res, 409, 'DUPLICATE_CODE', `A subject with code ${b.code} already exists.`)
    const sub: Subject = {
      id: `SUB-${b.code}`, code: b.code, name: b.name, credits: b.credits ?? 0, deliveryType: b.deliveryType,
      category: (normalizeSubjectCategory(b.category) as string) ?? (b.deliveryType === 'LAB' ? 'LAB_ONLY' : 'CORE'),
      year: SEMESTER_TO_YEAR[b.semester], semester: b.semester, theoryPeriods: b.theoryPeriods, labPeriods: b.labPeriods, vertical: null,
      shortName: b.shortName || null, ltp: b.ltp ?? null, printAs: b.printAs ?? null,
      theoryBlock: storedTheoryBlock(b.theoryPeriods, b.theoryBlock),
      labBlock: storedLabBlock(b.labPeriods, b.labBlock),
      customSlots: b.customSlots ?? null,
    }
    const semSecIds = (await listSections()).filter(s => s.semester === b.semester && s.active !== false).map(s => s.id)
    const small = await newRoomsTooSmall(sub.id, b.sectionIds ?? semSecIds, b.labIds, b.labPeriods)
    if (small) return fail(res, 409, 'ROOM_TOO_SMALL', small)
    await upsertSubject(sub)
    await writeSubjectCourses(sub)
    const sections = (await listSections()).filter(s => s.semester === b.semester && s.active !== false)
    await syncOfferings(sub, b.sectionIds ?? sections.map(s => s.id))
    await syncLabRooms(sub, b.labIds)
    saveLocalDb()
    res.status(201).json({ id: sub.id })
  } catch (err) { next(err) }
})

setupRouter.put('/setup/subjects/:id', async (req, res, next) => {
  try {
    const p = subjectBody.safeParse(req.body)
    if (!p.success) return fail(res, 400, 'INVALID_INPUT', p.error.issues[0]?.message ?? 'Invalid subject.')
    const b = p.data
    const problem = checkPeriods(b) ?? checkTheoryBlock(b.theoryPeriods, b.theoryBlock) ?? checkLabBlock(b.labPeriods, b.labBlock)
    if (problem) return fail(res, 400, 'INVALID_PERIODS', problem)
    const all = await listSubjects()
    const cur = all.find(s => s.id === req.params.id)
    if (!cur) return fail(res, 404, 'NOT_FOUND', 'Subject not found.')
    if (all.some(s => s.id !== cur.id && s.code.toLowerCase() === b.code.toLowerCase())) return fail(res, 409, 'DUPLICATE_CODE', `Another subject already uses code ${b.code}.`)
    if (cur.semester !== b.semester) return fail(res, 400, 'SEMESTER_LOCKED', 'A subject cannot move to another semester; delete it and add it again.')
    const sub: Subject = {
      ...cur, code: b.code, name: b.name, credits: b.credits ?? cur.credits ?? 0, deliveryType: b.deliveryType,
      category: (normalizeSubjectCategory(b.category ?? cur.category) as string) || 'CORE', theoryPeriods: b.theoryPeriods, labPeriods: b.labPeriods,
      shortName: b.shortName === undefined ? cur.shortName : (b.shortName || null),
      ltp: b.ltp === undefined ? cur.ltp : b.ltp,
      printAs: b.printAs === undefined ? cur.printAs : b.printAs,
      // kept when not sent; fewer theory periods than the block shorten it (or make the periods separate)
      theoryBlock: storedTheoryBlock(b.theoryPeriods, b.theoryBlock === undefined ? cur.theoryBlock : b.theoryBlock),
      labBlock: storedLabBlock(b.labPeriods, b.labBlock === undefined ? cur.labBlock : b.labBlock),
      customSlots: b.customSlots === undefined ? (cur.customSlots ?? null) : b.customSlots,
    }
    const semSecIds = (await listSections()).filter(s => s.semester === b.semester && s.active !== false).map(s => s.id)
    const small = await newRoomsTooSmall(sub.id, b.sectionIds ?? semSecIds, b.labIds, b.labPeriods)
    if (small) return fail(res, 409, 'ROOM_TOO_SMALL', small)
    await upsertSubject(sub)
    for (const c of await deriveInitialCourses([cur])) await deleteCourse(c.id)
    await writeSubjectCourses(sub)
    const sections = (await listSections()).filter(s => s.semester === b.semester && s.active !== false)
    await syncOfferings(sub, b.sectionIds ?? sections.map(s => s.id))
    await syncLabRooms(sub, b.labIds)
    saveLocalDb()
    res.json({ id: sub.id })
  } catch (err) { next(err) }
})

// PUT /setup/subjects/:id/lab-rooms { rooms: [{ labId, sectionId? }] } -> replaces ALL lab-room mappings of a subject:
// an entry without sectionId is a room for every section, an entry with one fixes that room for that section only.
setupRouter.put('/setup/subjects/:id/lab-rooms', async (req, res, next) => {
  try {
    const p = z.object({ rooms: z.array(z.object({ labId: z.string().min(1), sectionId: z.string().nullable().optional() })).max(200) }).safeParse(req.body)
    if (!p.success) return fail(res, 400, 'INVALID_INPUT', 'Send the rooms as [{ labId, sectionId? }].')
    const sub = (await listSubjects()).find(x => x.id === req.params.id)
    if (!sub) return fail(res, 404, 'NOT_FOUND', 'Subject not found.')
    const [labs, sections] = await Promise.all([listLabs(), listSections()])
    for (const r of p.data.rooms) {
      if (!labs.some(l => l.id === r.labId)) return fail(res, 400, 'UNKNOWN_LAB', `Lab room ${r.labId} does not exist.`)
      if (r.sectionId && !sections.some(x => x.id === r.sectionId)) return fail(res, 400, 'UNKNOWN_SECTION', `Section ${r.sectionId} does not exist.`)
    }
    // every room must hold the classes it would serve (rooms or classes without a size are allowed)
    const running = new Set(sections.filter(x => x.active !== false).map(x => x.id))
    const offerings = (await listSectionSubjects()).filter(o => o.subjectId === sub.id && running.has(o.sectionId))
    const tooSmall = labFitProblems({ labs, sections, offerings, mappings: p.data.rooms.map(r => ({ labId: r.labId, subjectId: sub.id, sectionId: r.sectionId ?? null })) })
    if (tooSmall.length) {
      const first = tooSmall.filter(x => x.labId === tooSmall[0].labId)
      return res.status(409).json({ error: 'ROOM_TOO_SMALL', message: tooSmallMessage(first), tooSmall })
    }
    for (const m of (await listLabSubjectMappings()).filter(x => x.subjectId === sub.id)) await deleteLabSubjectMapping(m.labId, sub.id, m.sectionId)
    for (const r of p.data.rooms) await setLabSubjectMapping(r.labId, sub.id, r.sectionId ?? null)
    saveLocalDb()
    res.json({ success: true, rooms: p.data.rooms.length })
  } catch (err) { next(err) }
})

// ── theory + lab pairs ──
// A course such as "AIES" is ONE subject with theory AND lab periods (xT + yL) taught to a class by the same teacher.
// Some syllabi list it twice: "AIES" (theory) and "AIES Laboratory" (lab). These routes find such pairs and merge them.
const baseName = (n: string) => n.toLowerCase().replace(/\b(laboratory|lab|practical|practicals)\b/g, '').replace(/\(.*?\)/g, '').replace(/[^a-z0-9]+/g, ' ').trim()

async function mergeCandidates() {
  const subjects = await listSubjects()
  const out: { semester: string; theoryId: string; theoryCode: string; theoryName: string; theoryPeriods: number; labId: string; labCode: string; labName: string; labPeriods: number }[] = []
  for (const l of subjects.filter(x => x.deliveryType === 'LAB' && x.semester)) {
    const t = subjects.find(x => x.deliveryType === 'THEORY' && x.semester === l.semester && baseName(x.name) !== '' && baseName(x.name) === baseName(l.name))
    if (t) out.push({ semester: l.semester!, theoryId: t.id, theoryCode: t.code, theoryName: t.name, theoryPeriods: t.theoryPeriods ?? 0, labId: l.id, labCode: l.code, labName: l.name, labPeriods: l.labPeriods ?? 0 })
  }
  return out.sort((a, b) => a.semester.localeCompare(b.semester) || a.theoryCode.localeCompare(b.theoryCode))
}

// GET /setup/subjects/merge-candidates -> theory subjects that have a separate lab subject of the same name
// GET /setup/subjects/block-suggestions -> subjects the department's printed class timetables show as periods in a row
// (data/pdf_source/*_timetable.json, utils/blockSuggestions.ts). Nothing is changed: the HOD applies or dismisses each one.
setupRouter.get('/setup/subjects/block-suggestions', async (_req, res, next) => {
  try {
    const [subjects, dismissed] = await Promise.all([listSubjects(), listDismissedBlockSuggestions()])
    res.json(blockSuggestions(subjects, new Set(dismissed)))
  } catch (err) { next(err) }
})

// POST /setup/subjects/block-suggestions/dismiss { subjectId } -> the suggestion for that subject is not shown again
setupRouter.post('/setup/subjects/block-suggestions/dismiss', async (req, res, next) => {
  try {
    const p = z.object({ subjectId: z.string().min(1) }).safeParse(req.body)
    if (!p.success) return fail(res, 400, 'INVALID_INPUT', 'Say which subject.')
    if (!(await listSubjects()).some(s => s.id === p.data.subjectId)) return fail(res, 404, 'NOT_FOUND', 'Subject not found.')
    await dismissBlockSuggestion(p.data.subjectId)
    res.json({ success: true })
  } catch (err) { next(err) }
})

// PUT /setup/subjects/:id/theory-block { theoryBlock: 1..MAX_THEORY_BLOCK } -> only "Periods in a row" (e.g. applying a suggestion)
setupRouter.put('/setup/subjects/:id/theory-block', async (req, res, next) => {
  try {
    const p = z.object({ theoryBlock: z.number().int().min(1).max(MAX_THEORY_BLOCK) }).safeParse(req.body)
    if (!p.success) return fail(res, 400, 'INVALID_INPUT', 'Periods in a row must be 1, 2 or 3.')
    const cur = (await listSubjects()).find(s => s.id === req.params.id)
    if (!cur) return fail(res, 404, 'NOT_FOUND', 'Subject not found.')
    const problem = checkTheoryBlock(cur.theoryPeriods ?? 0, p.data.theoryBlock)
    if (problem) return fail(res, 400, 'INVALID_PERIODS', problem)
    await upsertSubject({ ...cur, theoryBlock: storedTheoryBlock(cur.theoryPeriods ?? 0, p.data.theoryBlock) })
    saveLocalDb()
    res.json({ id: cur.id, theoryBlock: theoryBlockOf({ theoryBlock: storedTheoryBlock(cur.theoryPeriods ?? 0, p.data.theoryBlock) }) })
  } catch (err) { next(err) }
})

setupRouter.get('/setup/subjects/merge-candidates', async (_req, res, next) => {
  try { res.json(await mergeCandidates()) } catch (err) { next(err) }
})

// POST /setup/subjects/merge-lab { theoryId, labId } -> one integrated subject (xT + yL). The theory teacher of each section
// takes the lab of the same section too (or, if only the lab had a teacher, that teacher takes both). Old timetables are cleared.
setupRouter.post('/setup/subjects/merge-lab', async (req, res, next) => {
  try {
    await runAtomic(async () => {
    const p = z.object({ theoryId: z.string().min(1), labId: z.string().min(1) }).safeParse(req.body)
    if (!p.success) return fail(res, 400, 'INVALID_INPUT', 'Give the theory subject and its lab subject.')
    const subjects = await listSubjects()
    const t = subjects.find(x => x.id === p.data.theoryId), l = subjects.find(x => x.id === p.data.labId)
    if (!t || !l) return fail(res, 404, 'NOT_FOUND', 'Subject not found.')
    if (t.deliveryType !== 'THEORY' || l.deliveryType !== 'LAB' || t.semester !== l.semester) return fail(res, 400, 'NOT_A_PAIR', 'Pick a theory subject and a lab subject of the same semester.')

    const labPeriods = l.labPeriods ?? 0
    const sub: Subject = { ...t, deliveryType: 'INTEGRATED', labPeriods, credits: (t.credits ?? 0) + (l.credits ?? 0), ltp: [t.theoryPeriods ?? 0, 0, labPeriods], printAs: null }
    const [offerings, assignments, prefs, labMaps] = await Promise.all([listSectionSubjects(), listTeachingAssignments(), getFacultyPreferences(), listLabSubjectMappings()])
    const tOff = offerings.filter(o => o.subjectId === t.id), lOff = offerings.filter(o => o.subjectId === l.id)
    const sectionIds = [...new Set([...tOff, ...lOff].map(o => o.sectionId))]

    // who teaches each section's theory / lab today (taken before anything changes)
    const teacherOf = new Map<string, string>()
    for (const sid of sectionIds) {
      const th = tOff.find(o => o.sectionId === sid), lb = lOff.find(o => o.sectionId === sid)
      const theoryT = th && assignments.find(a => a.sectionSubjectId === th.id && a.component === 'THEORY')?.facultyId
      const labT = lb && assignments.find(a => a.sectionSubjectId === lb.id)?.facultyId
      const who = theoryT ?? labT
      if (who) teacherOf.set(sid, who)
    }

    await upsertSubject(sub)
    for (const c of deriveInitialCourses([t])) await deleteCourse(c.id)
    await writeSubjectCourses(sub)
    for (const o of tOff) for (const a of assignments.filter(x => x.sectionSubjectId === o.id)) await removeTeachingAssignment(a.id)
    await syncOfferings(sub, sectionIds)
    const fresh = (await listSectionSubjects()).filter(o => o.subjectId === t.id)
    for (const o of fresh) {
      const who = teacherOf.get(o.sectionId)
      if (!who) continue
      if (o.theoryPeriods > 0) await addTeachingAssignment({ facultyId: who, sectionSubjectId: o.id, component: 'THEORY', batch: null })
      if (o.labPeriods > 0) await addTeachingAssignment({ facultyId: who, sectionSubjectId: o.id, component: 'LAB', batch: null })
    }
    // the lab room(s) set for the lab subject (for all sections and any room fixed for one section) become the room(s) of the
    // combined subject; only if the lab subject had none do the theory subject's own rooms stay
    const labRooms = labMaps.filter(m => m.subjectId === l.id)
    if (labRooms.length > 0) {
      for (const m of labMaps.filter(x => x.subjectId === t.id)) await deleteLabSubjectMapping(m.labId, t.id, m.sectionId)
      for (const m of labRooms) await setLabSubjectMapping(m.labId, t.id, m.sectionId)
    }

    // a teacher who chose the lab subject keeps that choice as a choice of the combined subject
    const holders = new Set(prefs.filter(x => x.subjectId === t.id).map(x => x.facultyId))
    for (const pr of prefs.filter(x => x.subjectId === l.id)) if (!holders.has(pr.facultyId) && t.year && t.semester) { await hodChangePreferenceSubject(pr.id, t.id, t.year, t.semester); holders.add(pr.facultyId) }
    await deleteSubjectCascade(l.id)
    // the lab subject's pair (if any) is gone with it; a choice moved onto a paired theory subject follows its pair
    for (const pair of await listSubjectPairs()) await normalizePairPreferences(pair)
    const cleared = await eraseGeneratedTimetables()
    saveLocalDb()
    res.json({ success: true, id: t.id, merged: l.code, theoryPeriods: t.theoryPeriods, labPeriods, clearedTimetableRuns: cleared })
    })
  } catch (err) { next(err) }
})

setupRouter.delete('/setup/subjects/:id', async (req, res, next) => {
  try {
    const sub = (await listSubjects()).find(s => s.id === req.params.id)
    if (!sub) return fail(res, 404, 'NOT_FOUND', 'Subject not found.')
    await deleteSubjectCascade(sub.id)
    res.json({ success: true })
  } catch (err) { next(err) }
})

// ───────────────────────── teachers & logins ─────────────────────────
const facultyBody = z.object({
  name: z.string().trim().min(2).max(80),
  designation: z.preprocess(v => v === '' ? null : v, z.string().trim().max(60).nullable()).optional(),
  email: z.preprocess(v => v === '' ? null : v, z.string().trim().email().nullable()).optional(),
  phone: z.preprocess(v => v === '' ? null : v, z.string().trim().max(30).nullable()).optional(),
  allocationExperience: z.number().min(0).max(60).nullable().optional(),
  previousExperience: z.number().min(0).max(60).nullable().optional(),
  currentExperience: z.number().min(0).max(60).nullable().optional(),
  maxWeeklyPeriods: z.number().int().min(1).max(40).optional(),
  maxDailyPeriods: z.number().int().min(1).max(10).optional(),
  ahod: z.boolean().optional(),
})

export function nextFacultyId(ids: string[]): string {
  const max = ids.map(i => /^FAC-(\d+)$/.exec(i)).filter(Boolean).reduce((m, r) => Math.max(m, Number(r![1])), 0)
  return `FAC-${String(max + 1).padStart(3, '0')}`
}

// POST /setup/faculty -> new teacher with a generated ID and a one-time password (shown once).
setupRouter.post('/setup/faculty', async (req, res, next) => {
  try {
    const p = facultyBody.safeParse(req.body)
    if (!p.success) return fail(res, 400, 'INVALID_INPUT', p.error.issues[0]?.message ?? 'Invalid teacher.')
    const all = await listFaculty()
    if (p.data.email && all.some(f => f.email && f.email.toLowerCase() === p.data.email!.toLowerCase())) return fail(res, 409, 'DUPLICATE_EMAIL', 'That email is already used by another teacher.')
    const id = nextFacultyId(all.map(f => f.id))
    await upsertFaculty({
      id, name: p.data.name, designation: p.data.designation ?? 'Assistant Professor', department: 'AI & DS', email: p.data.email ?? null, phone: p.data.phone ?? null,
      role: 'FACULTY', allocationExperience: p.data.allocationExperience, previousExperience: p.data.allocationExperience, currentExperience: 0,
      maxDailyPeriods: p.data.maxDailyPeriods ?? 6, maxWeeklyPeriods: p.data.maxWeeklyPeriods ?? staffingPolicy(await getAllocationSettings()).maxWeeklyPeriods,
    } as any)
    const password = generatePassword()
    await setFacultyPassword(id, password)
    await notifyPasswordChanged(id, 'created')
    saveLocalDb()
    res.status(201).json({ facultyId: id, name: p.data.name, password })
  } catch (err) { next(err) }
})

// POST /setup/weekly-limit { limit } -> the same weekly limit for every teacher (and the policy setting the staffing maths use).
setupRouter.post('/setup/weekly-limit', async (req, res, next) => {
  try {
    const p = z.object({ limit: z.number().int().min(1).max(MAX_WEEKLY_LIMIT) }).safeParse(req.body)
    if (!p.success) return fail(res, 400, 'INVALID_INPUT', `Give a weekly limit from 1 to ${MAX_WEEKLY_LIMIT} periods.`)
    res.json({ success: true, ...(await applyWeeklyLimit(p.data.limit)) })
  } catch (err) { next(err) }
})

// PATCH /setup/faculty/:id -> partial update (only the fields sent change).
const facultyPatch = facultyBody.partial()
setupRouter.patch('/setup/faculty/:id', async (req, res, next) => {
  try {
    const p = facultyPatch.safeParse(req.body)
    if (!p.success) return fail(res, 400, 'INVALID_INPUT', p.error.issues[0]?.message ?? 'Invalid values.')
    const f = await getFaculty(req.params.id)
    if (!f) return fail(res, 404, 'NOT_FOUND', 'Teacher not found.')
    const d = p.data
    if (d.email && (await listFaculty()).some(x => x.id !== f.id && x.email && x.email.toLowerCase() === d.email!.toLowerCase())) return fail(res, 409, 'DUPLICATE_EMAIL', 'That email is already used by another teacher.')
    if (d.ahod !== undefined) {
      if (d.ahod && f.role === 'HOD') return fail(res, 400, 'HOD_NOT_AHOD', 'The HOD cannot also be the AHOD.')
      // one AHOD at a time: record the flag on everyone so the built-in default (Dr.A.JOSHI) no longer applies
      for (const x of await listFaculty()) if (x.id !== f.id && x.ahod !== false) await upsertFaculty({ ...x, ahod: false })
    }
    const nextF: any = {
      ...f,
      ...(d.ahod !== undefined && { ahod: d.ahod }),
      ...(d.name !== undefined && { name: d.name }),
      ...(d.designation !== undefined && { designation: d.designation }),
      ...(d.email !== undefined && { email: d.email }),
      ...(d.phone !== undefined && { phone: d.phone }),
      ...(d.maxWeeklyPeriods !== undefined && { maxWeeklyPeriods: d.maxWeeklyPeriods }),
      ...(d.maxDailyPeriods !== undefined && { maxDailyPeriods: d.maxDailyPeriods }),
    }
    if (d.previousExperience !== undefined) nextF.previousExperience = d.previousExperience
    if (d.currentExperience !== undefined) nextF.currentExperience = d.currentExperience
    if (d.allocationExperience !== undefined) {
      if (d.allocationExperience === null) {
        delete nextF.allocationExperience
      } else {
        nextF.allocationExperience = d.allocationExperience
      }
    } else if (d.previousExperience !== undefined || d.currentExperience !== undefined) {
      const prev = d.previousExperience !== undefined ? d.previousExperience : (f.previousExperience ?? 0)
      const curr = d.currentExperience !== undefined ? d.currentExperience : (f.currentExperience ?? 0)
      nextF.allocationExperience = Math.round(Number(prev ?? 0) + Number(curr ?? 0))
    }
    await upsertFaculty(nextF)
    saveLocalDb()
    res.json(await getFaculty(f.id))
  } catch (err) { next(err) }
})

// ───────────── fixed periods (teachers shared with other departments) ─────────────
// A teacher who also teaches elsewhere is free here only in the periods ticked for them; all their classes (every semester) are
// placed only there. `periodsNeeded` is their weekly work here by the shared load rule (every semester of the cycle), and
// `weeklyLimit` their normal cap (the department cap, or their own limit when lower); `maxWeekly` an optional lower cap for here.
async function fixedPeriodsState() {
  const [faculty, sections, offerings, assignments, cycle, config, settings] = await Promise.all([
    listFaculty(), listSections(), listSectionSubjects(), listTeachingAssignments(), getCurrentAcademicCycle(), getScheduleConfig(), getAllocationSettings(),
  ])
  const load = weeklyLoads({ sections, sectionSubjects: offerings, teachingAssignments: assignments, semesters: semestersForCycle(cycle) as string[] })
  const cap = staffingPolicy(settings).maxWeeklyPeriods
  const row = (f: (typeof faculty)[number]) => ({
    facultyId: f.id, name: f.name, designation: f.designation ?? null,
    slots: teacherFixedSlots(f) ?? [], maxWeekly: fixedWeeklyMax(f),
    weeklyLimit: Math.min(cap, f.maxWeeklyPeriods || cap), periodsNeeded: load.get(f.id) ?? 0,
  })
  const teachers = faculty
  return {
    teachers: teachers.filter(f => teacherFixedSlots(f)).map(row),
    // everyone who can be added (names A→Z, as listFaculty returns them)
    candidates: teachers.filter(f => !teacherFixedSlots(f)).map(row),
    config: { workingDays: config.workingDays, periods: config.periods },
  }
}

// GET /setup/fixed-periods -> the teachers with fixed periods (slots, weekly maximum, periods they teach here) and the week grid
setupRouter.get('/setup/fixed-periods', async (_req, res, next) => {
  try {
    res.json(await fixedPeriodsState())
  } catch (err) { next(err) }
})

// PUT /setup/faculty/:id/fixed-periods { slots: [{ day, period }], maxWeekly? } -> the only periods this teacher's classes may use.
// An empty list removes the teacher from the list (any time again, no extra weekly maximum).
setupRouter.put('/setup/faculty/:id/fixed-periods', async (req, res, next) => {
  try {
    const p = z.object({
      slots: z.array(z.object({ day: z.string().min(1), period: z.number().int().min(1) })).max(200),
      maxWeekly: z.number().int().min(1).max(MAX_WEEKLY_LIMIT).nullable().optional(),
    }).safeParse(req.body)
    if (!p.success) return fail(res, 400, 'INVALID_INPUT', `Send the periods as { slots: [{ day, period }], maxWeekly? } (maximum 1 to ${MAX_WEEKLY_LIMIT}).`)
    const f = await getFaculty(req.params.id)
    if (!f) return fail(res, 404, 'NOT_FOUND', 'Teacher not found.')
    const config = await getScheduleConfig()
    const { slots, invalid } = normaliseFixedSlots(p.data.slots, config)
    if (invalid.length) return fail(res, 400, 'INVALID_PERIOD', `Not a teaching period of the week: ${invalid.map(x => `${x.day} ${x.period}`).join(', ')}.`)
    const next: Record<string, unknown> = { ...f, fixedSlots: slots.length ? slots : null, fixedMaxWeekly: slots.length ? (p.data.maxWeekly ?? null) : null }
    await upsertFaculty(next as any)
    saveLocalDb()
    const st = await fixedPeriodsState()
    res.json({ ...st, saved: st.teachers.find(t => t.facultyId === f.id) ?? null })
  } catch (err) { next(err) }
})

// GET /setup/pinned-slots?semester=V -> all pinned slots, optionally filtered by semester
setupRouter.get('/setup/pinned-slots', async (req, res, next) => {
  try {
    const sem = typeof req.query.semester === 'string' && req.query.semester.trim() ? req.query.semester.trim() : undefined
    const slots = await listPinnedSlots(sem)
    res.json(slots)
  } catch (err) { next(err) }
})

// PUT /setup/pinned-slots/:sectionId { slots: [...] } -> replace all pinned slots for one section
setupRouter.put('/setup/pinned-slots/:sectionId', async (req, res, next) => {
  try {
    const sectionId = req.params.sectionId
    const sections = await listSections()
    const sec = sections.find(s => s.id === sectionId)
    if (!sec) return fail(res, 404, 'NOT_FOUND', 'Section not found.')

    const schema = z.object({
      slots: z.array(z.object({
        subjectId: z.string().min(1),
        day: z.string().min(1),
        startPeriod: z.number().int().min(1),
        endPeriod: z.number().int().min(1),
        blockType: z.enum(['THEORY', 'LAB']),
        batch: z.string().nullable().optional(),
        labId: z.string().nullable().optional(),
      })).max(100),
    })

    const parsed = schema.safeParse(req.body)
    if (!parsed.success) return fail(res, 400, 'INVALID_INPUT', 'Invalid pinned slots format.')

    const config = await getScheduleConfig()
    const validDays = new Set(config.workingDays)
    const validPeriods = new Set(config.periods.filter(p => p.schedulable !== false).map(p => p.index))

    for (const slot of parsed.data.slots) {
      if (!validDays.has(slot.day)) {
        return fail(res, 400, 'INVALID_DAY', `Day ${slot.day} is not a valid working day.`)
      }
      if (slot.startPeriod > slot.endPeriod) {
        return fail(res, 400, 'INVALID_PERIOD_RANGE', 'Start period cannot be greater than end period.')
      }
      for (let p = slot.startPeriod; p <= slot.endPeriod; p++) {
        if (!validPeriods.has(p)) {
          return fail(res, 400, 'INVALID_PERIOD', `Period ${p} is not a schedulable teaching period.`)
        }
      }
      if (slot.blockType === 'LAB' && !slot.labId) {
        return fail(res, 400, 'MISSING_LAB', 'A lab slot must specify a physical lab room.')
      }
    }

    // Normalize batch labels ('B1' / 'Batch 1' -> '1', 'B2' / 'Batch 2' -> '2') before overlap checks and storage
    const normPinBatch = (b: string | null | undefined) => {
      const t = (b ?? '').trim().toUpperCase().replace(/^BATCH\s*|^B(?=\d)/, '')
      return t || null
    }
    const normalizedSlots = parsed.data.slots.map(s => ({ ...s, batch: normPinBatch(s.batch) }))

    // Check for internal overlaps among submitted slots
    for (let i = 0; i < normalizedSlots.length; i++) {
      for (let j = i + 1; j < normalizedSlots.length; j++) {
        const a = normalizedSlots[i]
        const b = normalizedSlots[j]
        if (a.day === b.day) {
          if (Math.max(a.startPeriod, b.startPeriod) <= Math.min(a.endPeriod, b.endPeriod)) {
            if (!a.batch || !b.batch || a.batch === b.batch) {
              return fail(res, 400, 'OVERLAPPING_SLOTS', `Overlapping periods on ${a.day} (periods ${a.startPeriod}-${a.endPeriod} and ${b.startPeriod}-${b.endPeriod}).`)
            }
          }
        }
      }
    }

    const slotsWithSection = normalizedSlots.map(s => ({
      ...s,
      sectionId,
    }))
    const saved = await setPinnedSlots(sectionId, slotsWithSection)
    res.json({ slots: saved })
  } catch (err) { next(err) }
})

// DELETE /setup/pinned-slots/:sectionId -> clear all pinned slots for one section
setupRouter.delete('/setup/pinned-slots/:sectionId', async (req, res, next) => {
  try {
    const sectionId = req.params.sectionId
    await clearPinnedSlots(sectionId)
    res.json({ success: true })
  } catch (err) { next(err) }
})

// POST /setup/faculty/:id/credentials { password? } -> (re)issue a login. Without a password one is generated.
setupRouter.post('/setup/faculty/:id/credentials', async (req, res, next) => {
  try {
    const f = await getFaculty(req.params.id)
    if (!f) return fail(res, 404, 'NOT_FOUND', 'Teacher not found.')
    const given = typeof req.body?.password === 'string' ? req.body.password.trim() : ''
    if (given && given.length < 6) return fail(res, 400, 'WEAK_PASSWORD', 'Password must be at least 6 characters.')
    const password = given || generatePassword()
    await setFacultyPassword(f.id, password)
    await notifyPasswordChanged(f.id, 'issued')
    res.json({ facultyId: f.id, name: f.name, password })
  } catch (err) { next(err) }
})

// POST /setup/faculty-credentials/missing -> generate a login for every teacher who has none (for printing / CSV).
setupRouter.post('/setup/faculty-credentials/missing', async (_req, res, next) => {
  try {
    const out: { facultyId: string; name: string; password: string }[] = []
    for (const f of await listFaculty()) {
      if (f.role === 'HOD' || await hasPersonalPassword(f.id)) continue
      const password = generatePassword()
      await setFacultyPassword(f.id, password)
      out.push({ facultyId: f.id, name: f.name, password })
    }
    res.json({ issued: out })
  } catch (err) { next(err) }
})

// POST /setup/faculty-credentials/regenerate-and-email -> regenerates an 8-letter password for all teachers and sends it to their email
setupRouter.post('/setup/faculty-credentials/regenerate-and-email', async (req, res, next) => {
  try {
    const faculty = await listFaculty()
    const teachers = faculty.filter(f => f.role !== 'HOD')
    const details: Array<{
      facultyId: string
      name: string
      email: string | null
      password: string
      status: 'SENT' | 'NO_EMAIL' | 'SEND_FAILED'
      error?: string
    }> = []

    let emailsSent = 0
    let skippedNoEmail = 0
    let failedEmails = 0

    for (const t of teachers) {
      const password = generate8LetterPassword()
      await setFacultyPassword(t.id, password)

      const email = t.email?.trim() || null
      if (!email) {
        skippedNoEmail++
        details.push({ facultyId: t.id, name: t.name, email: null, password, status: 'NO_EMAIL' })
        continue
      }

      const subject = 'Your SCEDULAR Login Password'
      const text = `Hello ${t.name},

Your SCEDULAR account password has been regenerated:

• Login ID: ${t.id}
• Password: ${password}

Please use this 8-letter password to log in to SCEDULAR and submit your subject preferences.

— Department of Artificial Intelligence & Data Science
SCEDULAR System`

      try {
        await sendMail({ to: email, subject, text })
        await addMailLog({
          facultyId: t.id,
          to: email,
          subject,
          credentials: 'new',
          sentBy: req.auth!.facultyId,
        })
        emailsSent++
        details.push({ facultyId: t.id, name: t.name, email, password, status: 'SENT' })
      } catch (err: any) {
        failedEmails++
        details.push({ facultyId: t.id, name: t.name, email, password, status: 'SEND_FAILED', error: err?.message || 'Failed to deliver email' })
      }
    }

    res.json({
      success: true,
      totalTeachers: teachers.length,
      emailsSent,
      skippedNoEmail,
      failedEmails,
      details,
    })
  } catch (err) { next(err) }
})

setupRouter.get('/setup/faculty-logins', async (_req, res, next) => {
  try {
    const faculty = await listFaculty()
    res.json(Object.fromEntries(await Promise.all(faculty.map(async f => [f.id, await hasPersonalPassword(f.id)] as const))))
  } catch (err) { next(err) }
})

setupRouter.delete('/setup/faculty/:id', async (req, res, next) => {
  try {
    const f = await getFaculty(req.params.id)
    if (!f) return fail(res, 404, 'NOT_FOUND', 'Teacher not found.')
    if (f.role === 'HOD') return fail(res, 400, 'HOD_PROTECTED', 'The HOD account cannot be deleted.')
    if (f.id === req.auth!.facultyId) return fail(res, 400, 'SELF_DELETE', 'You cannot delete your own account.')
    await deleteFacultyCascade(f.id)
    res.json({ success: true })
  } catch (err) { next(err) }
})

// ───────────────────────── elective groups / baskets ─────────────────────────
// One elective slot (e.g. "Professional Elective III") has 2–3 papers. Sections are split into groups and each group
// takes one paper per slot. The saved basket is the source of truth for the offerings, and generation refuses to run if
// the offerings no longer match it.
setupRouter.get('/setup/electives-basket', async (req, res, next) => {
  try {
    const semester = String(req.query.semester ?? '')
    if (!(ELECTIVE_SEMESTERS as readonly string[]).includes(semester)) {
      return fail(res, 400, 'INVALID_INPUT', `Elective groups are only applicable to semesters with electives (${ELECTIVE_SEMESTERS.join(', ')}).`)
    }
    const [saved, subjects, sections, offerings] = await Promise.all([getElectiveBasket(semester), listSubjects(), listSections(), listSectionSubjects()])
    const basket = saved ?? deriveElectiveBasket({ semester, subjects, sections, sectionSubjects: offerings })
    res.json({ semester, groups: basket.groups, saved: !!saved, updatedAt: basket.updatedAt })
  } catch (err) { next(err) }
})

// POST /setup/electives-basket { semester, groups: [{ name, sectionIds, choices: { PROFESSIONAL_ELECTIVE: [ids], OPEN_ELECTIVE: [ids] } }] }
// `clusters: [{ name, sectionIds, subjectIds }]` is still accepted for older clients (the subject ids are grouped by category).
setupRouter.post('/setup/electives-basket', async (req, res, next) => {
  try {
    const body = req.body as {
      semester?: string
      groups?: ElectiveBasketInputGroup[]
      clusters?: { name?: string; sectionIds?: string[]; subjectIds?: string[] }[]
    }
    const semester = String(body?.semester ?? '')
    if (!(ELECTIVE_SEMESTERS as readonly string[]).includes(semester)) {
      return fail(res, 400, 'INVALID_INPUT', `Elective groups are only applicable to semesters with electives (${ELECTIVE_SEMESTERS.join(', ')}).`)
    }

    const [subjects, sections] = await Promise.all([listSubjects(), listSections()])
    const subjectById = new Map(subjects.map(s => [s.id, s]))

    let groups: ElectiveBasketInputGroup[]
    if (Array.isArray(body.groups)) {
      groups = body.groups
    } else if (Array.isArray(body.clusters)) {
      groups = body.clusters.map(cluster => {
        const choices: Record<string, string[]> = {}
        for (const subjectId of cluster.subjectIds ?? []) {
          const category = electiveCategoryOf(subjectById.get(subjectId)?.category)
          if (!category) continue
          choices[category] = [...(choices[category] ?? []), subjectId]
        }
        return { name: cluster.name, sectionIds: cluster.sectionIds ?? [], choices }
      })
    } else {
      return fail(res, 400, 'INVALID_INPUT', 'Send `groups` (or `clusters`) with the sections and chosen papers of every group.')
    }

    const result = resolveElectiveBasket({ semester, groups, subjects, sections })
    const electiveSubjects = subjects.filter(s => s.semester === semester && electiveCategoryOf(s.category))
    for (const sub of electiveSubjects) {
      await syncOfferings(sub, [...(result.wantedBySubject.get(sub.id) ?? [])])
    }
    await saveElectiveBasket(result.basket)
    saveLocalDb()
    res.json({ success: true, updatedCount: electiveSubjects.length, groups: result.basket.groups, warnings: result.warnings })
  } catch (err) {
    if (err instanceof ElectiveBasketError) return fail(res, err.status, err.code, err.message)
    next(err)
  }
})

// ───────────────────────── Mentor Allocation & Auto Chat Sync ─────────────────────────

// GET /setup/mentors?semester=...
setupRouter.get('/setup/mentors', async (req, res, next) => {
  try {
    const semester = req.query.semester ? String(req.query.semester) : null
    const db = getLocalDb()
    if (!db.mentorAllocations) db.mentorAllocations = []
    const faculty = await listFaculty()
    const facultyMap = new Map(faculty.map(f => [f.id, f.name]))

    let allocations = db.mentorAllocations
    if (semester) {
      allocations = allocations.filter(a => a.semester === semester)
    }

    const result = allocations.map(a => ({
      ...a,
      facultyName: a.facultyId ? facultyMap.get(a.facultyId) || a.facultyId : undefined,
    }))

    res.json({ mentorAllocations: result })
  } catch (err) { next(err) }
})

// POST /setup/mentors { semester, bands: [{ id?, startRoll, endRoll, facultyId, label? }] }
setupRouter.post('/setup/mentors', async (req, res, next) => {
  try {
    const { semester, bands } = req.body as {
      semester?: string
      bands?: Array<{
        id?: string
        startRoll: number | string
        endRoll: number | string
        facultyId: string | null
        label?: string
      }>
    }

    if (!semester || typeof semester !== 'string') {
      return fail(res, 400, 'INVALID_SEMESTER', 'Semester is required.')
    }

    if (!Array.isArray(bands)) {
      return fail(res, 400, 'INVALID_BANDS', 'Bands array is required.')
    }

    // Validate mentor uniqueness:
    // A mentor assigned to one band cannot be assigned to another band in this semester!
    const assignedFaculty = new Set<string>()
    for (const b of bands) {
      if (b.facultyId) {
        if (assignedFaculty.has(b.facultyId)) {
          const faculty = await getFaculty(b.facultyId)
          const name = faculty?.name || b.facultyId
          return fail(
            res,
            400,
            'DUPLICATE_MENTOR',
            `${name} is already assigned as a mentor to another band in Semester ${semester}. A mentor can only be assigned to one band per semester.`
          )
        }
        assignedFaculty.add(b.facultyId)
      }
    }

    const db = getLocalDb()
    if (!db.mentorAllocations) db.mentorAllocations = []
    if (!db.chatConversations) db.chatConversations = []
    if (!db.chatMembers) db.chatMembers = []
    if (!db.chatMessages) db.chatMessages = []

    const faculty = await listFaculty()
    const facultyMap = new Map(faculty.map(f => [f.id, f.name]))
    const now = new Date().toISOString()

    // Map new bands
    const cleanBands: MentorBand[] = bands.map((b, idx) => {
      const start = Math.max(1, Number(b.startRoll) || 1)
      const end = Math.max(start, Number(b.endRoll) || start)
      const fid = b.facultyId ? String(b.facultyId) : null
      return {
        id: b.id || `mnt_${semester}_${start}_${end}_${idx}_${Date.now()}`,
        semester,
        startRoll: start,
        endRoll: end,
        label: b.label || `Roll ${start}–${end}`,
        facultyId: fid,
        facultyName: fid ? facultyMap.get(fid) || fid : undefined,
        totalStudents: end - start + 1,
        updatedAt: now,
      }
    })

    // Replace allocations for this semester
    db.mentorAllocations = [
      ...db.mentorAllocations.filter(a => a.semester !== semester),
      ...cleanBands,
    ]

    // ──────────────────────── Auto-Sync Mentors Chat Group ────────────────────────
    const hod = faculty.find(f => f.role === 'HOD')
    const hodId = hod?.id || (req.auth?.facultyId ?? 'hod')
    const hodName = hod?.name || 'HOD'

    const mentorFacultyIds = Array.from(
      new Set(cleanBands.map(b => b.facultyId).filter((id): id is string => Boolean(id)))
    )

    const groupName = `Sem ${semester} Mentors`
    const groupChatId = `grp_mentors_sem_${semester.toLowerCase().replace(/[^a-z0-9]/g, '')}`

    let chatGroup = db.chatConversations.find(
      c => c.type === 'GROUP' && (c.id === groupChatId || c.name === groupName)
    )

    const allMemberIds = Array.from(new Set([hodId, ...mentorFacultyIds]))

    if (chatGroup) {
      // Update existing group members
      chatGroup.memberIds = allMemberIds
      chatGroup.updatedAt = now

      // Synchronize chat members table
      const existingMembers = new Set(
        db.chatMembers.filter(m => m.chatId === chatGroup!.id).map(m => m.facultyId)
      )
      for (const mid of allMemberIds) {
        if (!existingMembers.has(mid)) {
          db.chatMembers.push({
            chatId: chatGroup.id,
            facultyId: mid,
            role: mid === hodId ? 'ADMIN' : 'MEMBER',
            joinedAt: now,
          })
        }
      }
    } else {
      // Create new Mentors group
      chatGroup = {
        id: groupChatId,
        type: 'GROUP',
        name: groupName,
        description: `Official mentoring group for Semester ${semester} faculty mentors and HOD.`,
        photoUrl: null,
        creatorId: hodId,
        createdAt: now,
        updatedAt: now,
        memberIds: allMemberIds,
        lastMessage: null,
      }
      db.chatConversations.push(chatGroup)

      // Add members
      for (const mid of allMemberIds) {
        db.chatMembers.push({
          chatId: groupChatId,
          facultyId: mid,
          role: mid === hodId ? 'ADMIN' : 'MEMBER',
          joinedAt: now,
        })
      }

      // Initial announcement message
      const welcomeMsg: ChatExtendedMessage = {
        id: `msg_${Date.now()}_mentors_${semester.toLowerCase()}`,
        chatId: groupChatId,
        senderId: hodId,
        senderName: hodName,
        text: `Welcome to the ${groupName} group! This group is automatically maintained for Semester ${semester} mentee allocation and faculty mentor coordination.`,
        sentAt: now,
        status: 'SENT',
        readBy: { [hodId]: now },
      }
      db.chatMessages.push(welcomeMsg)
      chatGroup.lastMessage = {
        id: welcomeMsg.id,
        text: welcomeMsg.text,
        senderId: hodId,
        senderName: hodName,
        sentAt: welcomeMsg.sentAt,
      }
    }

    saveLocalDb()

    res.json({
      success: true,
      semester,
      bandsCount: cleanBands.length,
      chatGroupId: chatGroup.id,
      chatGroupName: chatGroup.name,
      mentorAllocations: cleanBands,
    })
  } catch (err) { next(err) }
})

// DELETE /setup/mentors/band/:id
setupRouter.delete('/setup/mentors/band/:id', async (req, res, next) => {
  try {
    const db = getLocalDb()
    if (!db.mentorAllocations) db.mentorAllocations = []
    const before = db.mentorAllocations.length
    db.mentorAllocations = db.mentorAllocations.filter(b => b.id !== req.params.id)
    saveLocalDb()
    res.json({ success: true, deleted: before > db.mentorAllocations.length })
  } catch (err) { next(err) }
})

// DELETE /setup/mentors/semester/:semester
setupRouter.delete('/setup/mentors/semester/:semester', async (req, res, next) => {
  try {
    const db = getLocalDb()
    if (!db.mentorAllocations) db.mentorAllocations = []
    db.mentorAllocations = db.mentorAllocations.filter(b => b.semester !== req.params.semester)
    saveLocalDb()
    res.json({ success: true })
  } catch (err) { next(err) }
})


