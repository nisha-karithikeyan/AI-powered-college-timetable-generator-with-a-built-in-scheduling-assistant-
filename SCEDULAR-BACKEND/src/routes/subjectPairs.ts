/**
 * Settings → Syllabus → "Pair subjects": two subjects of one semester that the same teacher always takes ("Subject A + B").
 *
 *   GET    /api/setup/subject-pairs             every pair with its sections (common / only A / only B) and teachers
 *   POST   /api/setup/subject-pairs/preview     { subjectIds: [a, b] } -> what pairing would do, before anything changes
 *   POST   /api/setup/subject-pairs             { subjectIds: [a, b], keep?: { [sectionId]: facultyId } } -> create
 *   DELETE /api/setup/subject-pairs/:id         unpair (assignments stay exactly as they are)
 *
 * Creating a pair where a section has DIFFERENT teachers for A and B: the HOD picks who keeps both (default: A's teacher);
 * a section where only one subject has a teacher gives the other subject to the same teacher. All of it, the pair and the
 * preference merge (a choice of B becomes a choice of A) happen in one atomic change. See utils/subjectPairs.ts for the rules.
 */
import { Router } from 'express'
import { z } from 'zod'
import {
  listSubjects, listSections, listSectionSubjects, listTeachingAssignments, listFaculty, getFacultyPreferences,
  listSubjectPairs, addSubjectPair, removeSubjectPair, normalizePairPreferences, addTeachingAssignment, removeTeachingAssignment,
} from '../db/repo.js'
import { runAtomic, saveLocalDb } from '../db/localDb.js'
import { requireAuth, requireRole } from '../auth/middleware.js'
import { isFloatingSubject, pairCode, pairIdFor, pairName, pairShort, shortOf, tl } from '../utils/subjectPairs.js'
import type { SectionSubject, Subject, SubjectPair, TeachingAssignment } from '../types.js'

export const subjectPairsRouter = Router()
subjectPairsRouter.use('/setup/subject-pairs', requireAuth, requireRole('HOD'))

const secOrder = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })
const letter = (id: string) => id.replace(/^Y\d(S\d)?-/, '')

class PairError extends Error { constructor(public status: number, public code: string, message: string) { super(message) } }

/** The teacher who "has" an offering: its theory teacher, or (lab-only / no theory teacher yet) its first lab teacher. */
function mainTeacher(o: SectionSubject | undefined, rows: TeachingAssignment[]): string | null {
  if (!o) return null
  const mine = rows.filter(a => a.sectionSubjectId === o.id)
  return (o.theoryPeriods > 0 ? mine.find(a => a.component === 'THEORY') : undefined)?.facultyId ?? mine.find(a => a.component === 'LAB')?.facultyId ?? mine[0]?.facultyId ?? null
}

async function loadAll() {
  const [subjects, sections, offerings, assignments, faculty, prefs, pairs] = await Promise.all([
    listSubjects(), listSections(), listSectionSubjects(), listTeachingAssignments(), listFaculty(), getFacultyPreferences(), listSubjectPairs(),
  ])
  return { subjects, sections, offerings, assignments, faculty, prefs, pairs }
}
type All = Awaited<ReturnType<typeof loadAll>>

const member = (s: Subject) => ({ id: s.id, code: s.code, name: s.name, short: shortOf(s), deliveryType: s.deliveryType, theoryPeriods: s.theoryPeriods ?? 0, labPeriods: s.labPeriods ?? 0, load: tl(s.theoryPeriods ?? 0, s.labPeriods ?? 0) })

/** Sections of the two subjects, who teaches each half, and what pairing would change. */
function analyse(all: All, a: Subject, b: Subject) {
  const name = new Map(all.faculty.map(f => [f.id, f.name]))
  const oa = new Map(all.offerings.filter(o => o.subjectId === a.id).map(o => [o.sectionId, o]))
  const ob = new Map(all.offerings.filter(o => o.subjectId === b.id).map(o => [o.sectionId, o]))
  const common = [...oa.keys()].filter(s => ob.has(s)).sort(secOrder)
  const onlyA = [...oa.keys()].filter(s => !ob.has(s)).sort(secOrder)
  const onlyB = [...ob.keys()].filter(s => !oa.has(s)).sort(secOrder)
  const conflicts: { sectionId: string; options: { facultyId: string; name: string; holds: string }[]; defaultFacultyId: string }[] = []
  const completes: { sectionId: string; facultyId: string; name: string; adds: string }[] = []
  const same: string[] = []
  for (const sid of common) {
    const ma = mainTeacher(oa.get(sid), all.assignments), mb = mainTeacher(ob.get(sid), all.assignments)
    if (ma && mb && ma !== mb) {
      conflicts.push({
        sectionId: sid, defaultFacultyId: ma,
        options: [{ facultyId: ma, name: name.get(ma) ?? ma, holds: shortOf(a) }, { facultyId: mb, name: name.get(mb) ?? mb, holds: shortOf(b) }],
      })
    } else if (ma || mb) {
      const who = (ma ?? mb)!
      const missing = [a, b].filter((s, i) => {
        const o = (i === 0 ? oa : ob).get(sid)!
        const rows = all.assignments.filter(x => x.sectionSubjectId === o.id)
        return (o.theoryPeriods > 0 && !rows.some(x => x.component === 'THEORY')) || (o.labPeriods > 0 && !rows.some(x => x.component === 'LAB'))
      })
      if (missing.length) completes.push({ sectionId: sid, facultyId: who, name: name.get(who) ?? who, adds: missing.map(shortOf).join(' + ') })
      else same.push(sid)
    }
  }
  const prefsOnB = all.prefs.filter(p => p.subjectId === b.id).length
  return { common, onlyA, onlyB, conflicts, completes, same, prefsOnB, oa, ob }
}

/** Every rule for a new pair; throws a PairError with the message the HOD sees. */
function check(all: All, ids: string[]) {
  const [aId, bId] = ids
  const a = all.subjects.find(s => s.id === aId), b = all.subjects.find(s => s.id === bId)
  if (!a || !b) throw new PairError(404, 'NOT_FOUND', 'Subject not found.')
  if (a.id === b.id) throw new PairError(400, 'SAME_SUBJECT', 'Pick two different subjects.')
  if (!a.semester || a.semester !== b.semester) throw new PairError(400, 'DIFFERENT_SEMESTERS', `${a.code} (Sem ${a.semester ?? '–'}) and ${b.code} (Sem ${b.semester ?? '–'}) are in different semesters. Only subjects of the same semester can be paired.`)
  for (const s of [a, b]) if (isFloatingSubject(s)) throw new PairError(400, 'NOT_PAIRABLE', `${s.name} (${s.code}) is a floating period that nobody chooses, so it cannot be paired.`)
  for (const s of [a, b]) {
    const p = all.pairs.find(x => x.subjectIds.includes(s.id))
    if (p) {
      const other = all.subjects.find(x => x.id === p.subjectIds.find(id => id !== s.id))
      throw new PairError(409, 'ALREADY_PAIRED', `${s.code} is already paired with ${other?.code ?? 'another subject'}. Unpair it first.`)
    }
  }
  const info = analyse(all, a, b)
  if (!info.common.length) throw new PairError(400, 'NO_COMMON_SECTIONS', `No section takes both ${a.code} and ${b.code}, so there is nothing to pair.`)
  return { a, b, info }
}

function preview(all: All, a: Subject, b: Subject, info: ReturnType<typeof analyse>) {
  const warnings: string[] = []
  const only = (ids: string[], s: Subject) => `${ids.length === 1 ? 'Section' : 'Sections'} ${ids.map(letter).join(', ')} ${ids.length === 1 ? 'takes' : 'take'} only ${s.code}; it stays a subject on its own there.`
  if (info.onlyA.length) warnings.push(only(info.onlyA, a))
  if (info.onlyB.length) warnings.push(only(info.onlyB, b))
  return {
    a: member(a), b: member(b), semester: a.semester,
    code: pairCode(a, b), short: pairShort(a, b), name: pairName(a, b),
    common: info.common, onlyA: info.onlyA, onlyB: info.onlyB,
    conflicts: info.conflicts, completes: info.completes, sameTeacher: info.same.length,
    prefsMoved: info.prefsOnB, warnings,
  }
}

/** A pair as the Syllabus screen lists it. */
function view(all: All, p: SubjectPair) {
  const a = all.subjects.find(s => s.id === p.subjectIds[0])!, b = all.subjects.find(s => s.id === p.subjectIds[1])!
  const info = analyse(all, a, b)
  const active = new Set(all.sections.filter(s => s.active !== false).map(s => s.id))
  const staffed = info.common.filter(sid => mainTeacher(info.oa.get(sid), all.assignments) && mainTeacher(info.ob.get(sid), all.assignments)).length
  return {
    id: p.id, subjectIds: p.subjectIds, createdAt: p.createdAt, semester: a.semester,
    a: member(a), b: member(b), code: pairCode(a, b), short: pairShort(a, b), name: pairName(a, b),
    common: info.common, onlyA: info.onlyA, onlyB: info.onlyB, active: info.common.filter(s => active.has(s)).length,
    staffed, mixed: info.conflicts.map(c => c.sectionId),
  }
}

const fail = (res: any, e: unknown) => {
  if (e instanceof PairError) return res.status(e.status).json({ error: e.code, message: e.message })
  throw e
}

subjectPairsRouter.get('/setup/subject-pairs', async (req, res, next) => {
  try {
    const all = await loadAll()
    const sem = typeof req.query.semester === 'string' && req.query.semester ? req.query.semester : null
    const list = all.pairs.map(p => view(all, p)).filter(v => !sem || v.semester === sem)
    res.json(list)
  } catch (err) { next(err) }
})

const idsBody = z.object({ subjectIds: z.array(z.string().min(1)).length(2) })

subjectPairsRouter.post('/setup/subject-pairs/preview', async (req, res, next) => {
  try {
    const p = idsBody.safeParse(req.body)
    if (!p.success) return res.status(400).json({ error: 'INVALID_INPUT', message: 'Pick two subjects.' })
    const all = await loadAll()
    try {
      const { a, b, info } = check(all, p.data.subjectIds)
      res.json(preview(all, a, b, info))
    } catch (e) { fail(res, e) }
  } catch (err) { next(err) }
})

const createBody = idsBody.extend({ keep: z.record(z.string(), z.string()).optional() })

subjectPairsRouter.post('/setup/subject-pairs', async (req, res, next) => {
  try {
    const p = createBody.safeParse(req.body)
    if (!p.success) return res.status(400).json({ error: 'INVALID_INPUT', message: 'Pick two subjects.' })
    await runAtomic(async () => {
      const all = await loadAll()
      let checked
      try { checked = check(all, p.data.subjectIds) } catch (e) { return fail(res, e) }
      const { a, b, info } = checked
      const keep = p.data.keep ?? {}
      for (const sid of Object.keys(keep)) {
        const c = info.conflicts.find(x => x.sectionId === sid)
        if (c && !c.options.some(o => o.facultyId === keep[sid])) return res.status(400).json({ error: 'INVALID_CHOICE', message: `Section ${letter(sid)}: choose one of the two teachers who teach it now.` })
      }
      // 1) sections with different teachers: the chosen one (default A's teacher) takes over the other half
      let changed = 0
      for (const c of info.conflicts) {
        const keeper = keep[c.sectionId] ?? c.defaultFacultyId
        const loser = c.options.find(o => o.facultyId !== keeper)!.facultyId
        for (const o of [info.oa.get(c.sectionId)!, info.ob.get(c.sectionId)!]) {
          for (const row of all.assignments.filter(x => x.sectionSubjectId === o.id && x.facultyId === loser)) {
            await removeTeachingAssignment(row.id)
            await addTeachingAssignment({ facultyId: keeper, sectionSubjectId: o.id, component: row.component, batch: row.batch })
          }
        }
        changed++
      }
      // 2) every common section that has a teacher gets that teacher for any part nobody teaches yet
      const rows = await listTeachingAssignments()
      let completed = 0
      for (const sid of info.common) {
        const o1 = info.oa.get(sid)!, o2 = info.ob.get(sid)!
        const who = mainTeacher(o1, rows) ?? mainTeacher(o2, rows)
        if (!who) continue
        let added = false
        for (const o of [o1, o2]) {
          const mine = rows.filter(x => x.sectionSubjectId === o.id)
          if (o.theoryPeriods > 0 && !mine.some(x => x.component === 'THEORY')) { await addTeachingAssignment({ facultyId: who, sectionSubjectId: o.id, component: 'THEORY', batch: null }); added = true }
          if (o.labPeriods > 0 && !mine.some(x => x.component === 'LAB')) { await addTeachingAssignment({ facultyId: who, sectionSubjectId: o.id, component: 'LAB', batch: null }); added = true }
        }
        if (added) completed++
      }
      const pair: SubjectPair = { id: pairIdFor(a.id), subjectIds: [a.id, b.id], createdAt: new Date().toISOString() }
      await addSubjectPair(pair)
      const prefs = await normalizePairPreferences(pair)
      saveLocalDb()
      const fresh = await loadAll()
      res.status(201).json({
        success: true, pair: view(fresh, pair), changedSections: changed, completedSections: completed, preferences: prefs,
        message: `Paired ${pairShort(a, b)}: one teacher takes both in ${info.common.length} section${info.common.length === 1 ? '' : 's'}.`
          + (changed ? ` ${changed} section${changed === 1 ? '' : 's'} changed teacher.` : '')
          + (completed ? ` ${completed} section${completed === 1 ? '' : 's'} completed with the same teacher.` : ''),
      })
    })
  } catch (err) { next(err) }
})

subjectPairsRouter.delete('/setup/subject-pairs/:id', async (req, res, next) => {
  try {
    const all = await loadAll()
    const p = all.pairs.find(x => x.id === req.params.id)
    if (!p) return res.status(404).json({ error: 'NOT_FOUND', message: 'Pair not found.' })
    const a = all.subjects.find(s => s.id === p.subjectIds[0])!, b = all.subjects.find(s => s.id === p.subjectIds[1])!
    await removeSubjectPair(p.id)
    saveLocalDb()
    res.json({ success: true, message: `${pairShort(a, b)} unpaired. Teachers keep their sections of both subjects; choices of the pair are now choices of ${a.code}.` })
  } catch (err) { next(err) }
})
