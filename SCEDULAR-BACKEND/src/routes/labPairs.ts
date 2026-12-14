/**
 * Settings → Syllabus → "Paired labs": two LAB subjects of one semester that a section takes in two halves.
 *
 *   GET    /api/setup/lab-pairs            every rotation of the semester (or all) with its sections and warnings
 *   POST   /api/setup/lab-pairs/preview    { subjectIds: [a, b] } -> what the rotation will look like, before saving
 *   POST   /api/setup/lab-pairs            { subjectIds: [a, b] } -> create
 *   DELETE /api/setup/lab-pairs/:id        unpair (the timetable simply schedules the two labs separately again)
 *
 * The rotation itself happens in the solver (utils/labPairs.ts): batch 1 takes A while batch 2 takes B, and in the next
 * block they swap. Both teachers are busy for both blocks, so neither can be put in another section at that time.
 */
import { Router } from 'express'
import { z } from 'zod'
import {
  addLabPair, getAllLabsBySectionSubject, getAllLabsBySubject, listFaculty, listLabPairs, listLabs,
  listSectionSubjects, listSections, listSubjects, listTeachingAssignments, removeLabPair,
} from '../db/repo.js'
import { saveLocalDb } from '../db/localDb.js'
import { requireAuth, requireRole } from '../auth/middleware.js'
import { labPairBatchSizes, labPairBlock, labPairIdFor, labPairProblem, labPairRounds, labPairSessions, labTeachersOf, validLabPairs } from '../utils/labPairs.js'
import { pairShort, shortOf, tl } from '../utils/subjectPairs.js'
import type { LabPair, SectionSubject, Subject } from '../types.js'

export const labPairsRouter = Router()
labPairsRouter.use('/setup/lab-pairs', requireAuth, requireRole('HOD'))

const secOrder = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })
const letter = (id: string) => id.replace(/^Y\d(S\d)?-/, '')

class LabPairError extends Error { constructor(public status: number, public code: string, message: string) { super(message) } }
const fail = (res: any, e: unknown) => {
  if (e instanceof LabPairError) return res.status(e.status).json({ error: e.code, message: e.message })
  throw e
}

async function loadAll() {
  const [subjects, sections, offerings, assignments, faculty, labPairs, labs, labsBySubject, labsBySectionSubject] = await Promise.all([
    listSubjects(), listSections(), listSectionSubjects(), listTeachingAssignments(), listFaculty(), listLabPairs(),
    listLabs(), getAllLabsBySubject(), getAllLabsBySectionSubject(),
  ])
  return { subjects, sections, offerings, assignments, faculty, labPairs, labs, labsBySubject, labsBySectionSubject }
}
type All = Awaited<ReturnType<typeof loadAll>>

const member = (s: Subject) => ({
  id: s.id, code: s.code, name: s.name, short: shortOf(s), deliveryType: s.deliveryType,
  theoryPeriods: s.theoryPeriods ?? 0, labPeriods: s.labPeriods ?? 0, load: tl(s.theoryPeriods ?? 0, s.labPeriods ?? 0),
})

function analyse(all: All, a: Subject, b: Subject) {
  const oa = new Map(all.offerings.filter(o => o.subjectId === a.id).map(o => [o.sectionId, o]))
  const ob = new Map(all.offerings.filter(o => o.subjectId === b.id).map(o => [o.sectionId, o]))
  const common = [...oa.keys()].filter(s => ob.has(s)).sort(secOrder)
  const onlyA = [...oa.keys()].filter(s => !ob.has(s)).sort(secOrder)
  const onlyB = [...ob.keys()].filter(s => !oa.has(s)).sort(secOrder)
  return { common, onlyA, onlyB, oa, ob }
}

function roomsOf(all: All, o: SectionSubject): string[] {
  const specific = all.labsBySectionSubject.get(`${o.sectionId}::${o.subjectId}`) ?? []
  return specific.length ? specific : (all.labsBySubject.get(o.subjectId) ?? [])
}

/** What the screen shows for one section of the rotation, plus the problems that would stop generation. */
function sections(all: All, a: Subject, b: Subject, info: ReturnType<typeof analyse>) {
  const facultyName = new Map(all.faculty.map(f => [f.id, f.name]))
  const labName = new Map(all.labs.map(l => [l.id, l.name]))
  const warnings: string[] = []
  const rows = info.common.map(sectionId => {
    const sec = all.sections.find(s => s.id === sectionId)
    const oa = info.oa.get(sectionId)!, ob = info.ob.get(sectionId)!
    const aTeachers = labTeachersOf(oa, all.assignments), bTeachers = labTeachersOf(ob, all.assignments)
    const { batch1, batch2 } = labPairBatchSizes(sec)
    const ra = roomsOf(all, oa), rb = roomsOf(all, ob)
    const named = (ids: string[]) => ids.map(id => facultyName.get(id) ?? id)
    const rooms = (ids: string[]) => ids.map(id => labName.get(id) ?? id)

    if (aTeachers.length && bTeachers.length && new Set([...aTeachers, ...bTeachers]).size < 2) {
      warnings.push(`Section ${letter(sectionId)}: both labs are taught by ${named(aTeachers)[0] ?? 'the same teacher'}. A paired lab needs two different teachers.`)
    }
    if (ra.length && rb.length && !ra.some(x => rb.some(y => y !== x))) {
      warnings.push(`Section ${letter(sectionId)}: ${a.code} and ${b.code} can only use the same room (${rooms(ra).join(', ')}). The two batches need two different rooms at the same time.`)
    }
    for (const [s, ids] of [[a, ra], [b, rb]] as const) {
      for (const id of ids) {
        const cap = all.labs.find(l => l.id === id)?.capacity ?? null
        if (cap != null && cap >= 10 && cap < batch1) warnings.push(`Section ${letter(sectionId)}: ${labName.get(id) ?? id} has ${cap} seats, below the batch size (${batch1}).`)
      }
    }
    return {
      sectionId,
      sectionName: sec?.name ?? sectionId,
      studentCount: sec?.studentCount ?? null,
      batch1, batch2,
      teachers: {
        a: { ids: aTeachers, names: named(aTeachers) },
        b: { ids: bTeachers, names: named(bTeachers) },
      },
      rooms: { a: rooms(ra), b: rooms(rb) },
    }
  })
  return { rows, warnings: [...new Set(warnings)] }
}

function view(all: All, p: LabPair) {
  const a = all.subjects.find(s => s.id === p.subjectIds[0])
  const b = all.subjects.find(s => s.id === p.subjectIds[1])
  if (!a || !b) return null
  const info = analyse(all, a, b)
  const s = sections(all, a, b, info)
  const active = new Set(all.sections.filter(x => x.active !== false).map(x => x.id))
  const first = info.common[0]
  const oa = first ? info.oa.get(first) : undefined
  const ob = first ? info.ob.get(first) : undefined
  const match = oa && ob ? { pair: p, sectionId: first!, a: { subject: a, offering: oa }, b: { subject: b, offering: ob } } : null
  const warnings = [...s.warnings]
  if (info.onlyA.length) warnings.push(`Section${info.onlyA.length === 1 ? '' : 's'} ${info.onlyA.map(letter).join(', ')} take${info.onlyA.length === 1 ? 's' : ''} only ${a.code}; there it runs as an ordinary lab.`)
  if (info.onlyB.length) warnings.push(`Section${info.onlyB.length === 1 ? '' : 's'} ${info.onlyB.map(letter).join(', ')} take${info.onlyB.length === 1 ? 's' : ''} only ${b.code}; there it runs as an ordinary lab.`)
  return {
    id: p.id, subjectIds: p.subjectIds, createdAt: p.createdAt, semester: a.semester,
    a: member(a), b: member(b), code: `${a.code} ⇄ ${b.code}`, short: pairShort(a, b), name: `${a.name} ⇄ ${b.name}`,
    common: info.common, onlyA: info.onlyA, onlyB: info.onlyB, active: info.common.filter(x => active.has(x)).length,
    sections: s.rows,
    rounds: match ? labPairRounds(match) : 0,
    block: match ? labPairBlock(match) : 0,
    sessions: match ? labPairSessions(match).map(x => x.session) : [],
    warnings: [...new Set(warnings)],
  }
}

function checked(all: All, ids: string[]) {
  const [aId, bId] = ids
  const a = all.subjects.find(s => s.id === aId), b = all.subjects.find(s => s.id === bId)
  if (!a || !b) throw new LabPairError(404, 'NOT_FOUND', 'Subject not found.')
  const problem = labPairProblem(a, b, validLabPairs(all.labPairs, all.subjects))
  if (problem) throw new LabPairError(400, 'NOT_PAIRABLE', problem)
  const oa = all.offerings.find(o => o.subjectId === a.id && o.labPeriods > 0)
  const ob = all.offerings.find(o => o.subjectId === b.id && o.labPeriods > 0)
  if (!oa || !ob) throw new LabPairError(400, 'NO_LAB', 'Both subjects need a lab in at least one section.')
  if ((oa.labBlockLength ?? 3) !== (ob.labBlockLength ?? 3)) throw new LabPairError(400, 'DIFFERENT_BLOCKS', `Both labs must run in blocks of the same length (${a.code}: ${oa.labBlockLength ?? 3} periods, ${b.code}: ${ob.labBlockLength ?? 3}).`)
  for (const [s, o] of [[a, oa], [b, ob]] as const) {
    if (o.labPeriods % (o.labBlockLength ?? 3) !== 0) throw new LabPairError(400, 'LAB_LOAD', `${s.code} has ${o.labPeriods} lab periods, which is not a whole number of ${o.labBlockLength ?? 3}-period blocks. Correct its lab periods before pairing it.`)
  }
  const info = analyse(all, a, b)
  if (!info.common.length) throw new LabPairError(400, 'NO_COMMON_SECTIONS', `No section takes both ${a.code} and ${b.code}, so there is nothing to rotate.`)
  return { a, b, info }
}

labPairsRouter.get('/setup/lab-pairs', async (req, res, next) => {
  try {
    const all = await loadAll()
    const sem = typeof req.query.semester === 'string' && req.query.semester ? req.query.semester : null
    const list = all.labPairs.map(p => view(all, p)).filter((v): v is NonNullable<typeof v> => !!v).filter(v => !sem || v.semester === sem)
    res.json(list)
  } catch (err) { next(err) }
})

const idsBody = z.object({ subjectIds: z.array(z.string().min(1)).length(2) })

labPairsRouter.post('/setup/lab-pairs/preview', async (req, res, next) => {
  try {
    const p = idsBody.safeParse(req.body)
    if (!p.success) return res.status(400).json({ error: 'INVALID_INPUT', message: 'Pick two lab subjects.' })
    const all = await loadAll()
    try {
      const { a, b } = checked(all, p.data.subjectIds)
      const v = view(all, { id: labPairIdFor(a.id, b.id), subjectIds: [a.id, b.id], createdAt: '' })
      res.json(v)
    } catch (e) { fail(res, e) }
  } catch (err) { next(err) }
})

labPairsRouter.post('/setup/lab-pairs', async (req, res, next) => {
  try {
    const p = idsBody.safeParse(req.body)
    if (!p.success) return res.status(400).json({ error: 'INVALID_INPUT', message: 'Pick two lab subjects.' })
    const all = await loadAll()
    let a: Subject, b: Subject, info: ReturnType<typeof analyse>
    try { ({ a, b, info } = checked(all, p.data.subjectIds)) } catch (e) { return fail(res, e) }
    const pair: LabPair = { id: labPairIdFor(a.id, b.id), subjectIds: [a.id, b.id], createdAt: new Date().toISOString() }
    await addLabPair(pair)
    saveLocalDb()
    const fresh = await loadAll()
    const v = view(fresh, pair)
    const first = info.common[0]
    const match = first ? { pair, sectionId: first, a: { subject: a, offering: info.oa.get(first)! }, b: { subject: b, offering: info.ob.get(first)! } } : null
    const sessions = match ? labPairSessions(match).map(s => s.session).join('/') : 'A/B'
    res.status(201).json({
      success: true, pair: v,
      message: `Paired labs ${pairShort(a, b)}: batch 1 and batch 2 swap the two labs every block (${sessions}) in ${info.common.length} section${info.common.length === 1 ? '' : 's'}.`,
    })
  } catch (err) { next(err) }
})

labPairsRouter.delete('/setup/lab-pairs/:id', async (req, res, next) => {
  try {
    const all = await loadAll()
    const p = all.labPairs.find(x => x.id === req.params.id)
    if (!p) return res.status(404).json({ error: 'NOT_FOUND', message: 'Paired lab not found.' })
    await removeLabPair(p.id)
    saveLocalDb()
    const a = all.subjects.find(s => s.id === p.subjectIds[0]), b = all.subjects.find(s => s.id === p.subjectIds[1])
    res.json({ success: true, message: `${a && b ? pairShort(a, b) : 'The labs'} unpaired. Each lab is scheduled on its own again.` })
  } catch (err) { next(err) }
})
