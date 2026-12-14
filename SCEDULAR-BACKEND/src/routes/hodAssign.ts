/**
 * HOD subject -> teacher -> sections assignment.
 *
 * Model: a subject offered to N sections. The HOD gives a teacher n of those
 * sections. The workload "template" is derived, never typed: for each section
 * the teacher takes, they get that section's theory AND lab periods together
 * (n x T theory + n x L lab; theory-only subjects are just n x T). Assigning
 * writes canonical TeachingAssignment rows directly.
 */
import { Router } from 'express'
import { z } from 'zod'
import {
  listFaculty,
  listSubjects,
  listSections,
  listSectionSubjects,
  listTeachingAssignments,
  addTeachingAssignment,
  removeTeachingAssignment,
  getFacultyPreferences,
  getCurrentAcademicCycle,
  hodChangePreferenceSubject,
  hodDeletePreference,
  getAllocationSettings,
  getLatestValidRun,
  getAssignmentsForRun,
  getScheduleConfig,
  listFacultyResults,
  listSubjectPairs,
  listLabPairs,
} from '../db/repo.js'
import { runAtomic } from '../db/localDb.js'
import {
  buildUnits, commonSections, groupHeld, heldSectionLabel, indexPairs, isPairId, pairCode, pairName, pairShort, pairedMessage,
  prefSubjectsOf, primaryOf, shortOf, tl, unitPeriods, unitSectionLabel, type Unit, type UnitSection,
} from '../utils/subjectPairs.js'
import type { Faculty, SectionSubject, Subject, SubjectPair, TeachingAssignment } from '../types.js'
import { summarize as summarizeResults } from './teacherExtras.js'
import { computeStaffing, countedAssignments, planningDailyCap, staffingPolicy, subjectQuota, teacherSemesterCap, weeklyLoads } from '../utils/staffing.js'
import { requireAuth, requireRole } from '../auth/middleware.js'
import { semestersForCycle } from '../utils/academicCycle.js'
import { compareNames } from '../utils/names.js'
import { ensureSemesterOfferings } from '../utils/semesterOfferings.js'
import { fixedWeeklyMax, teacherWeeklyCap } from '../utils/fixedSlots.js'
import { semesterDays } from '../utils/semesterDays.js'
import { isLabInstructor } from '../utils/designation.js'

export const hodAssignRouter = Router()

function sectionOrder(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true })
}

async function loadState(semester?: string) {
  // Make sure every non-elective subject of the running semesters is offered before the board/workload is read.
  await ensureSemesterOfferings()
  const [faculty, subjects, sections, sectionSubjects, assignments, cycle, pairs, labPairs] = await Promise.all([
    listFaculty(), listSubjects(), listSections(), listSectionSubjects(), listTeachingAssignments(), getCurrentAcademicCycle(), listSubjectPairs(), listLabPairs(),
  ])
  const allowed = new Set<string>(semestersForCycle(cycle))
  // If no sections in current cycle are marked active, treat all cycle sections as active
  const hasActiveInCycle = sections.some(s => s.semester && allowed.has(s.semester) && s.active !== false)
  const effectiveSections = sections.map(s => {
    if (s.semester && allowed.has(s.semester) && !hasActiveInCycle) {
      return { ...s, active: true }
    }
    return s
  })
  const ssById = new Map(sectionSubjects.map(s => [s.id, s]))
  // one load rule for every screen and cap check (utils/staffing.ts)
  const counted = countedAssignments({ sections: effectiveSections, sectionSubjects, teachingAssignments: assignments, semesters: semestersForCycle(cycle) as string[], labPairs, subjects })
  const load = weeklyLoads({ sections: effectiveSections, sectionSubjects, teachingAssignments: assignments, semesters: semestersForCycle(cycle) as string[], labPairs, subjects })
  // The semester's own share of the load. A Mon + Tue semester is capped by the teacher's daily limit, while the total
  // weekly limit still counts classes in the other semesters the same teacher carries.
  const semesterLoad = semester
    ? weeklyLoads({ sections: effectiveSections, sectionSubjects, teachingAssignments: assignments, semesters: [semester], labPairs, subjects })
    : new Map<string, number>()
  return { faculty, subjects, sections: effectiveSections, sectionSubjects, assignments, ssById, counted, load, semesterLoad, pairs, labPairs }
}

/**
 * What the HOD assigns in a semester: every subject on its own, except a pair ("A + B", utils/subjectPairs.ts) which is ONE
 * unit over the active sections that take both subjects. Assigning a unit section gives the teacher every part of every
 * subject in it.
 */
function semesterUnits(semester: string, subjects: Subject[], sections: { id: string; active?: boolean; semester: string | null }[], sectionSubjects: SectionSubject[], pairs: SubjectPair[]): Unit[] {
  const semSecs = sections.filter(s => s.semester === semester)
  const hasActive = semSecs.some(s => s.active !== false)
  const activeSec = new Set((hasActive ? semSecs.filter(s => s.active !== false) : semSecs).map(s => s.id))
  const subs = subjects.filter(s => s.semester === semester)
  const ids = new Set(subs.map(s => s.id))
  return buildUnits(subs, sectionSubjects.filter(ss => ids.has(ss.subjectId) && (activeSec.size === 0 || activeSec.has(ss.sectionId))), pairs)
}

type Fail = { status: number; body: { error: string; message: string } }
/**
 * The unit a request names: a pair id, or a subject id. A paired subject named on its own only reaches the sections that
 * take that subject alone; a section that takes both is refused with a clear message (assign the pair instead).
 */
function resolveUnit(id: string, units: Unit[], subjects: Subject[], pairs: SubjectPair[], sectionIds?: string[]): { unit: Unit } | Fail {
  const idx = indexPairs(pairs)
  const pair = isPairId(id) ? idx.byId.get(id) : idx.bySubject.get(id)
  const unit = units.find(u => u.id === id)
  if (pair && !isPairId(id)) {
    const a = subjects.find(s => s.id === pair.subjectIds[0])!, b = subjects.find(s => s.id === pair.subjectIds[1])!
    const me = id === a.id ? a : b, other = id === a.id ? b : a
    const pairUnit = units.find(u => u.id === pair.id)
    const blocked = (sectionIds ?? []).filter(sid => pairUnit?.sections.some(x => x.sectionId === sid))
    if (blocked.length || (!unit && pairUnit)) return { status: 409, body: { error: 'PAIRED_SUBJECT', message: pairedMessage(me, other, a, b) } }
  }
  if (unit) return { unit }
  if (isPairId(id)) return { status: pair ? 400 : 404, body: { error: pair ? 'NOT_OFFERED' : 'SUBJECT_NOT_FOUND', message: pair ? 'No running section takes both subjects of this pair.' : 'That pair no longer exists.' } }
  return { status: 404, body: { error: 'SUBJECT_NOT_FOUND', message: `Subject ${id} not found.` } }
}

/** The unit's own subject list for messages: "23AD1301" or "23HS1301 + 23HS1302". */
const unitCode = (u: Unit) => u.code

/**
 * A subject with no weekly periods at all (Project Work) still gets one guide per section, stored as a THEORY teaching
 * assignment with 0 periods: it never enters the grid but its staff name is printed on the class timetable.
 */
const needsTheoryTeacher = (o: SectionSubject) => o.theoryPeriods > 0 || (o.theoryPeriods === 0 && o.labPeriods === 0)

/** Who holds a unit section: the first subject's theory teacher, else its lab teacher, else anyone on it. */
function holderOf(us: UnitSection, rows: TeachingAssignment[], facById?: Map<string, Faculty>) {
  const mine = rows.filter(a => us.offerings.some(o => o.id === a.sectionSubjectId))
  const first = us.offerings[0]!
  const theory = mine.find(a => a.sectionSubjectId === first.id && a.component === 'THEORY')
  const labNonLi = mine.find(a => a.sectionSubjectId === first.id && a.component === 'LAB' && (!facById || !isLabInstructor(facById.get(a.facultyId)?.designation)))
  const lab = mine.find(a => a.sectionSubjectId === first.id && a.component === 'LAB')
  const facultyId = theory?.facultyId ?? labNonLi?.facultyId ?? lab?.facultyId ?? mine[0]?.facultyId ?? null
  const complete = us.offerings.every(o =>
    (!needsTheoryTeacher(o) || mine.some(a => a.sectionSubjectId === o.id && a.component === 'THEORY')) &&
    (o.labPeriods === 0 || mine.some(a => a.sectionSubjectId === o.id && a.component === 'LAB')))
  const allHolders = [...new Set(mine.flatMap(a => [a.facultyId, a.partnerFacultyId]).filter(Boolean))] as string[]
  const primaryHolders = facById ? allHolders.filter(id => !isLabInstructor(facById.get(id)?.designation)) : allHolders
  const labHolders = [...new Set(mine.filter(a => a.component === 'LAB').flatMap(a => [a.facultyId, a.partnerFacultyId]).filter(Boolean))] as string[]
  const batches = [...new Set(mine.map(a => a.batch).filter(Boolean))] as string[]
  return {
    mine, facultyId, complete,
    holders: primaryHolders.length > 0 ? primaryHolders : allHolders,
    allHolders,
    theoryFacultyId: theory?.facultyId ?? null,
    labFacultyIds: labHolders,
    batches,
  }
}

/** Write parts of the subject for this teacher (supports distinct THEORY/LAB components, co-faculty, and batch splitting). */
async function giveSection(
  facultyId: string,
  us: UnitSection,
  rows: TeachingAssignment[],
  component: 'ALL' | 'THEORY' | 'LAB' = 'ALL',
  partnerFacultyId?: string,
  batch: string | null = null,
) {
  for (const o of us.offerings) {
    const has = (c: 'THEORY' | 'LAB', b: string | null) =>
      rows.some(a => a.sectionSubjectId === o.id && a.facultyId === facultyId && a.component === c && (b == null || a.batch === b))

    if (component === 'ALL' || component === 'THEORY') {
      if (needsTheoryTeacher(o) && !has('THEORY', null)) {
        await addTeachingAssignment({ facultyId, sectionSubjectId: o.id, component: 'THEORY', batch: null })
      }
    }
    if (component === 'ALL' || component === 'LAB') {
      if (o.labPeriods > 0) {
        const existing = rows.find(a => a.sectionSubjectId === o.id && a.facultyId === facultyId && a.component === 'LAB')
        if (existing) {
          existing.batch = batch || null
          existing.partnerFacultyId = partnerFacultyId || null
        } else if (!has('LAB', batch)) {
          await addTeachingAssignment({ facultyId, sectionSubjectId: o.id, component: 'LAB', batch: batch || null, partnerFacultyId: partnerFacultyId || null })
        }
        if (partnerFacultyId && partnerFacultyId !== facultyId) {
          const hasPartner = rows.some(a => a.sectionSubjectId === o.id && a.facultyId === partnerFacultyId && a.component === 'LAB' && (batch == null || a.batch === batch))
          if (!hasPartner) {
            await addTeachingAssignment({ facultyId: partnerFacultyId, sectionSubjectId: o.id, component: 'LAB', batch: batch || null })
          }
        }
      }
    }
  }
}

/** Subject id -> unit id (pair id when the section takes both) for the "what they carry" lists. */
function unitLabels(subjects: Subject[], sectionSubjects: SectionSubject[], pairs: SubjectPair[]) {
  const idx = indexPairs(pairs)
  const common = commonSections(pairs, sectionSubjects)
  const subById = new Map(subjects.map(s => [s.id, s]))
  const label = (unitId: string) => {
    const p = idx.byId.get(unitId)
    if (p) { const a = subById.get(p.subjectIds[0]), b = subById.get(p.subjectIds[1]); if (a && b) return { code: pairCode(a, b), name: pairName(a, b), semester: a.semester ?? '', year: a.year ?? '', type: 'PAIR', a, b } }
    const s = subById.get(unitId)
    return { code: s?.code ?? unitId, name: s?.name ?? unitId, semester: s?.semester ?? '', year: s?.year ?? '', type: s?.deliveryType ?? '', a: s, b: undefined }
  }
  return { idx, common, subById, label }
}

// GET /api/hod/assign-board?semester=VII
hodAssignRouter.get('/hod/assign-board', requireAuth, requireRole('HOD'), async (req, res, next) => {
  try {
    const cycle = await getCurrentAcademicCycle()
    const semester = String(req.query.semester ?? '')
    const allowed = semestersForCycle(cycle) as string[]
    if (!semester || !allowed.includes(semester)) {
      return res.status(400).json({ error: 'INVALID_SEMESTER', message: `semester must be one of ${allowed.join(', ')} for the ${cycle} cycle.` })
    }

    const { faculty, subjects, sections, sectionSubjects, assignments, counted, load, semesterLoad, pairs } = await loadState(semester)
    const pol = staffingPolicy(await getAllocationSettings())
    const scheduleConfig = await getScheduleConfig()
    const teachingDays = semesterDays(scheduleConfig, semester).length
    const dailyCap = planningDailyCap(faculty)
    const facName = new Map(faculty.map(f => [f.id, f.name]))
    const facById = new Map(faculty.map(f => [f.id, f]))
    const secName = new Map(sections.map(s => [s.id, s.name]))
    const prefs = (await getFacultyPreferences()).filter(
      p => p.semester === semester && (p.status === 'SUBMITTED' || p.status === 'APPROVED')
    )
    const { idx, common, subById, label } = unitLabels(subjects, sectionSubjects, pairs)

    // one row per unit: a subject, or a pair "A + B" over the sections that take both
    const rows = semesterUnits(semester, subjects, sections, sectionSubjects, pairs).map(u => {
      const sub = u.subjects[0]!
      const secs = u.sections.map(us => {
        const h = holderOf(us, assignments, facById)
        return {
          sectionId: us.sectionId,
          sectionName: secName.get(us.sectionId) ?? us.sectionId,
          theoryPeriods: us.offerings.reduce((n, o) => n + o.theoryPeriods, 0),
          labPeriods: us.offerings.reduce((n, o) => n + o.labPeriods, 0),
          facultyId: h.facultyId,
          facultyName: h.facultyId ? facName.get(h.facultyId) ?? h.facultyId : null,
          theoryFacultyId: h.theoryFacultyId,
          theoryFacultyName: h.theoryFacultyId ? facName.get(h.theoryFacultyId) ?? h.theoryFacultyId : null,
          labFacultyIds: h.labFacultyIds,
          labFacultyNames: h.labFacultyIds.map(fid => facName.get(fid) ?? fid),
          batches: h.batches,
          // a section is "complete" only when every component it needs (of every subject of a pair) has a teacher
          complete: h.complete,
          // a pair section taught by more than one teacher (set before the subjects were paired)
          ...(u.pair && h.holders.length > 1 ? { mixed: h.holders.map(id => facName.get(id) ?? id) } : {}),
        }
      })
      const firstSec = u.sections[0]
      const perSection = firstSec ? { theory: secs[0]!.theoryPeriods, lab: secs[0]!.labPeriods } : { theory: 0, lab: 0 }
      // each teacher's share of this subject, from the periods of the sections they actually hold
      const byFaculty = new Map<string, { sectionIds: string[]; theory: number; lab: number }>()
      for (const s of secs) if (s.facultyId) {
        const e = byFaculty.get(s.facultyId) ?? { sectionIds: [], theory: 0, lab: 0 }
        e.sectionIds.push(s.sectionId); e.theory += s.theoryPeriods; e.lab += s.labPeriods
        byFaculty.set(s.facultyId, e)
      }
      // a choice of either subject of a pair is a choice of the pair (one per teacher, the best one)
      const want = new Set(prefSubjectsOf(u.id, idx))
      const best = new Map<string, (typeof prefs)[number]>()
      for (const p of prefs.filter(x => want.has(x.subjectId))) {
        const cur = best.get(p.facultyId)
        if (!cur || (p.status === 'APPROVED' && cur.status !== 'APPROVED') || (p.status === cur.status && p.preferenceRank < cur.preferenceRank)) best.set(p.facultyId, p)
      }
      const interested = [...best.values()]
        .sort((a, b) => a.preferenceRank - b.preferenceRank)
        .map(p => ({ facultyId: p.facultyId, facultyName: facName.get(p.facultyId) ?? p.facultyId, rank: p.preferenceRank, approved: p.status === 'APPROVED' }))
      const offeredIds = new Set(u.sections.map(x => x.sectionId))
      const pairInfo = u.pair ? (() => {
        const [a, b] = u.subjects as [Subject, Subject]
        const all = (id: string) => sectionSubjects.filter(o => o.subjectId === id && sections.some(x => x.id === o.sectionId && x.active !== false)).map(o => o.sectionId)
        return {
          id: u.pair!.id, short: u.short,
          members: u.subjects.map((m, i) => ({
            subjectId: m.id, code: m.code, short: shortOf(m), name: m.name, deliveryType: m.deliveryType,
            theory: firstSec?.offerings[i]?.theoryPeriods ?? 0, lab: firstSec?.offerings[i]?.labPeriods ?? 0,
          })),
          onlyA: all(a.id).filter(x => !offeredIds.has(x)), onlyB: all(b.id).filter(x => !offeredIds.has(x)),
        }
      })() : undefined
      const leftover = u.leftoverOf ? (() => {
        const a = subById.get(u.leftoverOf!.subjectIds[0]), b = subById.get(u.leftoverOf!.subjectIds[1])
        return a && b ? { pairId: u.leftoverOf!.id, short: pairShort(a, b) } : undefined
      })() : undefined
      return {
        subjectId: u.id,
        code: u.code,
        name: u.name,
        year: sub.year,
        deliveryType: u.pair ? 'PAIR' : sub.deliveryType,
        perSection,
        ...(u.pair ? { perSectionLabel: unitSectionLabel(u, firstSec), pair: pairInfo } : {}),
        ...(leftover ? { pairedOnlyHere: leftover } : {}),
        // Project Work has no periods in the grid, but every section still gets a guide, so the usual section-sharing
        // estimate applies (with 0 periods per section): that is what the HOD has to assign.
        teachersWanted: subjectQuota(secs.length, pol.avgSectionsPerTeacher, perSection.theory + perSection.lab, pol.maxWeeklyPeriods, { maxDailyPeriods: dailyCap, teachingDays, customSlots: sub?.customSlots }),
        sectionCount: secs.length,
        assignedCount: secs.filter(s => s.complete).length,
        sections: secs,
        interested,
        teachers: [...byFaculty.entries()].map(([facultyId, e]) => ({
          facultyId,
          facultyName: facName.get(facultyId) ?? facultyId,
          sectionIds: e.sectionIds,
          theory: e.theory,
          lab: e.lab,
        })).sort((a, b) => compareNames(a.facultyName, b.facultyName)),
      }
    }).filter(r => r.sectionCount > 0)

    // everything the HOD needs to pick a teacher: what they asked for, what they already carry, and how much room is left.
    // "load"/"max" are this semester (daily limit × its teaching days); "assigned" also lists the other running semesters.
    const carriedBy = new Map<string, typeof counted>()
    for (const c of counted) carriedBy.set(c.ta.facultyId, [...(carriedBy.get(c.ta.facultyId) ?? []), c])
    const everyPref = (await getFacultyPreferences()).filter(p => p.status === 'SUBMITTED' || p.status === 'APPROVED')
    const prefUnit = (subjectId: string) => idx.bySubject.get(subjectId)?.id ?? subjectId
    const teachers = faculty
      .filter(f => !isLabInstructor(f.designation) || (carriedBy.get(f.id)?.length ?? 0) > 0)
      .map(f => {
        const mine = groupHeld(carriedBy.get(f.id) ?? [], idx, common).map(h => {
          const lb = label(h.unitId)
          return { subjectId: h.unitId, code: lb.code, name: lb.name, semester: lb.semester, sections: h.sections.length, periods: h.sections.reduce((n, x) => n + x.parts.reduce((m, p) => m + p.t + p.l, 0), 0) }
        }).sort((a, b) => a.semester.localeCompare(b.semester) || a.code.localeCompare(b.code))
        const l = semesterLoad.get(f.id) ?? 0
        const totalLoad = load.get(f.id) ?? 0
        const weeklyMax = teacherWeeklyCap(f, pol.maxWeeklyPeriods)
        // lower for a teacher with fixed periods and a weekly maximum, and for a short Mon + Tue semester
        const max = teacherSemesterCap(f, weeklyMax, teachingDays)
        const remaining = Math.max(0, max - l)
        const weeklyRemaining = Math.max(0, weeklyMax - totalLoad)
        return {
          facultyId: f.id,
          name: f.name,
          designation: f.designation ?? null,
          experience: f.allocationExperience ?? null,
          load: l,
          max,
          remaining,
          totalLoad,
          weeklyMax,
          weeklyRemaining,
          // what they can still take HERE: the semester's own room, but never more than the weekly room left after the
          // periods they already carry in the other semesters of the cycle.
          freePeriods: Math.min(remaining, weeklyRemaining),
          ...(fixedWeeklyMax(f) !== null ? { fixedMax: fixedWeeklyMax(f) } : {}),
          free: mine.length === 0,
          assigned: mine,
          // a choice of a paired subject is shown as a choice of the pair
          prefs: everyPref.filter(p => p.facultyId === f.id).map(p => ({ subjectId: prefUnit(p.subjectId), code: label(prefUnit(p.subjectId)).code, semester: p.semester, status: p.status, rank: p.preferenceRank })),
        }
      })

    res.json({ semester, cycle, subjects: rows, teachers, avgSectionsPerTeacher: pol.avgSectionsPerTeacher, maxWeeklyPeriods: pol.maxWeeklyPeriods, teachingDays, dailyCap })
  } catch (err) { next(err) }
})

const assignSchema = z.object({
  subjectId: z.string().min(1),
  facultyId: z.string().min(1),
  partnerFacultyId: z.string().optional(),
  partnerSectionIds: z.array(z.string()).optional(),
  component: z.enum(['ALL', 'THEORY', 'LAB']).optional(),
  batch: z.string().nullable().optional(),
  semester: z.string().min(1),
  sectionCount: z.number().int().positive().optional(),
  sectionIds: z.array(z.string()).optional(),
  override: z.boolean().optional(),
}).refine(v => v.sectionCount || (v.sectionIds && v.sectionIds.length), { message: 'Give sectionCount or sectionIds.' })

// POST /api/hod/assign  { subjectId, facultyId, partnerFacultyId?, component?, batch?, semester, sectionCount | sectionIds, override? }
hodAssignRouter.post('/hod/assign', requireAuth, requireRole('HOD'), async (req, res, next) => {
  try {
    const p = assignSchema.safeParse(req.body)
    if (!p.success) return res.status(400).json({ error: 'INVALID_INPUT', message: p.error.issues[0]?.message ?? 'Invalid input' })
    const { subjectId, facultyId, partnerFacultyId, partnerSectionIds, component, batch, semester, sectionCount, sectionIds, override } = p.data

    const { faculty, subjects, sections, sectionSubjects, assignments, load, semesterLoad, pairs } = await loadState(semester)
    const scheduleConfig = await getScheduleConfig()
    const teachingDays = semesterDays(scheduleConfig, semester).length
    const fac = faculty.find(f => f.id === facultyId)
    if (!fac) return res.status(404).json({ error: 'FACULTY_NOT_FOUND', message: `Faculty ${facultyId} not found.` })
    if (isLabInstructor(fac.designation)) {
      const hasLab = isPairId(subjectId)
        ? pairs.find(x => x.id === subjectId)?.subjectIds.some(sid => (subjects.find(s => s.id === sid)?.labPeriods ?? 0) > 0)
        : (subjects.find(s => s.id === subjectId)?.labPeriods ?? 0) > 0
      if (!hasLab) {
        return res.status(400).json({ error: 'LAB_INSTRUCTOR_CANNOT_TEACH', message: `${fac.name} is a Lab Instructor (${fac.designation}) and cannot be assigned to teach theory-only classes.` })
      }
    }
    const sub = isPairId(subjectId) ? subjects.find(s => s.id === pairs.find(x => x.id === subjectId)?.subjectIds[0]) : subjects.find(s => s.id === subjectId)
    if (!sub) return res.status(404).json({ error: 'SUBJECT_NOT_FOUND', message: `Subject ${subjectId} not found.` })
    if (sub.semester !== semester) return res.status(400).json({ error: 'SEMESTER_MISMATCH', message: `${sub.code} belongs to semester ${sub.semester}.` })

    // the unit: the subject itself, or the pair "A + B" (every part of both subjects of a section goes to the teacher)
    const r = resolveUnit(subjectId, semesterUnits(semester, subjects, sections, sectionSubjects, pairs), subjects, pairs, sectionIds)
    if ('status' in r) return res.status(r.status).json(r.body)
    const unit = r.unit
    const code = unitCode(unit)
    const offered = unit.sections
    const isFree = (us: UnitSection) => !assignments.some(a => us.offerings.some(o => o.id === a.sectionSubjectId))

    let chosen: UnitSection[]
    if (sectionIds && sectionIds.length) {
      // the HOD picked these exact sections ("Choose sections"); each must be open for this subject. A section this teacher
      // already holds only part of (theory without lab, or one subject of a pair) is completed; one held by anyone else is refused.
      chosen = []
      const facName = new Map(faculty.map(f => [f.id, f.name]))
      for (const id of [...new Set(sectionIds)]) {
        const us = offered.find(o => o.sectionId === id)
        if (!us) return res.status(400).json({ error: 'SECTION_NOT_OFFERED', message: `Section ${id} does not offer ${code}.` })
        const held = assignments.filter(a => us.offerings.some(o => o.id === a.sectionSubjectId))
        const other = held.find(a => a.facultyId !== facultyId && (!partnerFacultyId || a.facultyId !== partnerFacultyId))
        if (other && (!held.some(a => a.facultyId === facultyId))) {
          return res.status(400).json({ error: 'SECTION_TAKEN', message: `Section ${id} of ${code} is already with ${facName.get(other.facultyId) ?? other.facultyId}. Remove it from them first.`, sectionId: id, facultyId: other.facultyId })
        }
        const missing = us.offerings.some(o =>
          (needsTheoryTeacher(o) && !held.some(a => a.sectionSubjectId === o.id && a.component === 'THEORY')) ||
          (o.labPeriods > 0 && !held.some(a => a.sectionSubjectId === o.id && a.component === 'LAB')))
        if (!missing && !partnerFacultyId) return res.status(400).json({ error: 'SECTION_TAKEN', message: `${fac.name} already teaches section ${id} of ${code}.`, sectionId: id, facultyId })
        chosen.push(us)
      }
    } else {
      const free = offered.filter(isFree)
      if (sectionCount! > free.length) {
        return res.status(400).json({ error: 'NOT_ENOUGH_SECTIONS', message: `Only ${free.length} section(s) of ${code} are still unassigned; you asked for ${sectionCount}.` })
      }
      chosen = free.slice(0, sectionCount)
    }

    // only the components this teacher does not hold yet are written and counted (theory and lab end up together)
    const has = (ss: SectionSubject, c: 'THEORY' | 'LAB') => assignments.some(a => a.sectionSubjectId === ss.id && a.facultyId === facultyId && a.component === c)
    const added = chosen.reduce((n, us) => n + us.offerings.reduce((m, ss) => m + (ss.theoryPeriods > 0 && !has(ss, 'THEORY') ? ss.theoryPeriods : 0) + (ss.labPeriods > 0 && !has(ss, 'LAB') ? ss.labPeriods : 0), 0), 0)
    const current = load.get(facultyId) ?? 0
    const semesterCurrent = semesterLoad.get(facultyId) ?? 0
    const weeklyCap = teacherWeeklyCap(fac, staffingPolicy(await getAllocationSettings()).maxWeeklyPeriods)
    const max = teacherSemesterCap(fac, weeklyCap, teachingDays)
    const overWeekly = current + added > weeklyCap
    const overSemester = semesterCurrent + added > max
    if (!override && (overWeekly || overSemester)) {
      const parts: string[] = []
      if (overWeekly) parts.push(`${current + added}/${weeklyCap} periods per week${fixedWeeklyMax(fac) === weeklyCap ? ' (the maximum set with their fixed periods)' : ''}`)
      if (overSemester) parts.push(`${semesterCurrent + added}/${max} periods in this ${teachingDays}-day semester`)
      return res.status(409).json({
        error: 'FACULTY_CAPACITY_EXCEEDED',
        message: `${fac.name} would reach ${parts.join(' and ')} (currently ${current} total / ${semesterCurrent} this semester, adding ${added}).`,
        current, semesterCurrent, added, max, weeklyMax: weeklyCap,
      })
    }

    // Assigns components and optional partner faculty / batch (applying partner only to specified partnerSectionIds)
    await runAtomic(async () => {
      for (const us of chosen) {
        const applyPartner = !partnerSectionIds || partnerSectionIds.length === 0 || partnerSectionIds.includes(us.sectionId)
        await giveSection(facultyId, us, assignments, component ?? 'ALL', applyPartner ? partnerFacultyId : undefined, batch ?? null)
      }
    })
    res.status(201).json({ success: true, assignedSectionIds: chosen.map(c => c.sectionId), addedPeriods: added, facultyLoad: semesterCurrent + added, facultyMax: max, facultyWeeklyLoad: current + added, facultyWeeklyMax: weeklyCap })
  } catch (err) { next(err) }
})

const unassignSchema = z.object({
  subjectId: z.string().min(1),
  facultyId: z.string().min(1),
  sectionIds: z.array(z.string()).optional(),
})

// POST /api/hod/unassign  { subjectId, facultyId, sectionIds? } - omit sectionIds to drop all of that teacher's sections
hodAssignRouter.post('/hod/unassign', requireAuth, requireRole('HOD'), async (req, res, next) => {
  try {
    const p = unassignSchema.safeParse(req.body)
    if (!p.success) return res.status(400).json({ error: 'INVALID_INPUT', message: p.error.issues[0]?.message ?? 'Invalid input' })
    const { subjectId, facultyId, sectionIds } = p.data
    const [sectionSubjects, assignments, pairs, subjects] = await Promise.all([listSectionSubjects(), listTeachingAssignments(), listSubjectPairs(), listSubjects()])
    const scope = pairScope(subjectId, sectionIds, sectionSubjects, pairs, subjects)
    if ('status' in scope) return res.status(scope.status).json(scope.body)
    const doomed = assignments.filter(a => a.facultyId === facultyId && scope.ssIds.has(a.sectionSubjectId))
    await runAtomic(async () => { for (const a of doomed) await removeTeachingAssignment(a.id) })
    res.json({ success: true, removed: doomed.length })
  } catch (err) { next(err) }
})

const assignSectionFacultySchema = z.object({
  semester: z.string().min(1),
  subjectId: z.string().min(1),
  sectionId: z.string().min(1),
  primaryFacultyId: z.string().optional(),
  partnerFacultyId: z.string().nullable().optional(),
  component: z.enum(['ALL', 'THEORY', 'LAB']).optional(),
  batch: z.string().nullable().optional(),
})

// POST /api/hod/assign-section-faculty - 1-click update/assign primary and/or co-faculty for a single section
hodAssignRouter.post('/hod/assign-section-faculty', requireAuth, requireRole('HOD'), async (req, res, next) => {
  try {
    const p = assignSectionFacultySchema.safeParse(req.body)
    if (!p.success) return res.status(400).json({ error: 'INVALID_INPUT', message: p.error.issues[0]?.message ?? 'Invalid input' })
    const { semester, subjectId, sectionId, primaryFacultyId, partnerFacultyId, component = 'ALL', batch = null } = p.data

    const { faculty, subjects, sections, sectionSubjects, assignments, pairs } = await loadState(semester)
    const r = resolveUnit(subjectId, semesterUnits(semester, subjects, sections, sectionSubjects, pairs), subjects, pairs, [sectionId])
    if ('status' in r) return res.status(r.status).json(r.body)
    const unit = r.unit
    const us = unit.sections.find(o => o.sectionId === sectionId)
    if (!us) return res.status(404).json({ error: 'SECTION_NOT_FOUND', message: `Section ${sectionId} not found in this unit.` })

    await runAtomic(async () => {
      // If primary faculty is specified
      if (primaryFacultyId) {
        // If there's an existing primary teacher different from new primary, remove old assignments
        const existing = assignments.filter(a => us.offerings.some(o => o.id === a.sectionSubjectId))
        for (const a of existing) {
          if (a.facultyId !== primaryFacultyId && (!partnerFacultyId || a.facultyId !== partnerFacultyId)) {
            await removeTeachingAssignment(a.id)
          }
        }
        await giveSection(primaryFacultyId, us, assignments, component, partnerFacultyId || undefined, batch)
      } else if (partnerFacultyId !== undefined) {
        // Just setting/updating partner faculty on existing section
        const existing = assignments.filter(a => us.offerings.some(o => o.id === a.sectionSubjectId))
        const primary = existing.find(a => a.component === 'THEORY')?.facultyId ?? existing[0]?.facultyId
        if (partnerFacultyId === null || partnerFacultyId === '') {
          // Remove partner faculty (any assignment that is not the primary)
          for (const a of existing) {
            if (a.facultyId !== primary) {
              await removeTeachingAssignment(a.id)
            }
          }
        } else {
          // Add or update partner faculty
          if (primary) {
            await giveSection(primary, us, assignments, component, partnerFacultyId, batch)
          }
        }
      }
    })

    res.json({ success: true })
  } catch (err) { next(err) }
})

// POST /api/hod/remove-co-faculty - remove only the secondary/co-teacher from a specific section
hodAssignRouter.post('/hod/remove-co-faculty', requireAuth, requireRole('HOD'), async (req, res, next) => {
  try {
    const { subjectId, sectionId, facultyId } = req.body
    if (!subjectId || !sectionId || !facultyId) return res.status(400).json({ error: 'MISSING_PARAMS' })
    const [sectionSubjects, assignments] = await Promise.all([listSectionSubjects(), listTeachingAssignments()])
    const targetSS = sectionSubjects.filter(ss => ss.subjectId === subjectId && ss.sectionId === sectionId)
    const targetIds = new Set(targetSS.map(ss => ss.id))
    const doomed = assignments.filter(a => a.facultyId === facultyId && targetIds.has(a.sectionSubjectId))
    await runAtomic(async () => { for (const a of doomed) await removeTeachingAssignment(a.id) })
    res.json({ success: true, removed: doomed.length })
  } catch (err) { next(err) }
})

/**
 * The offerings an unassign / reassign of `subjectId` touches (all sections, running or not, like before pairing):
 *  - a plain subject: its offerings (in `sectionIds` when given);
 *  - a pair id: both subjects' offerings in the sections that take both;
 *  - one subject of a pair: only its sections that do NOT take the other one; naming a shared section is refused.
 */
function pairScope(subjectId: string, sectionIds: string[] | undefined, sectionSubjects: SectionSubject[], pairs: SubjectPair[], subjects: Subject[]): { ssIds: Set<number> } | Fail {
  const idx = indexPairs(pairs)
  const pair = isPairId(subjectId) ? idx.byId.get(subjectId) : idx.bySubject.get(subjectId)
  const pick = (ids: string[], secs: Set<string> | null) => new Set(sectionSubjects.filter(ss => ids.includes(ss.subjectId) && (!secs || secs.has(ss.sectionId)) && (!sectionIds || sectionIds.includes(ss.sectionId))).map(ss => ss.id))
  if (!pair) return isPairId(subjectId) ? { status: 404, body: { error: 'SUBJECT_NOT_FOUND', message: 'That pair no longer exists.' } } : { ssIds: pick([subjectId], null) }
  const shared = commonSections([pair], sectionSubjects).get(pair.id) ?? new Set<string>()
  if (isPairId(subjectId)) return { ssIds: pick([...pair.subjectIds], shared) }
  const a = subjects.find(s => s.id === pair.subjectIds[0])!, b = subjects.find(s => s.id === pair.subjectIds[1])!
  const me = subjectId === a.id ? a : b, other = subjectId === a.id ? b : a
  if ((sectionIds ?? []).some(sid => shared.has(sid))) return { status: 409, body: { error: 'PAIRED_SUBJECT', message: pairedMessage(me, other, a, b) } }
  const own = new Set(sectionSubjects.filter(ss => ss.subjectId === subjectId && !shared.has(ss.sectionId)).map(ss => ss.sectionId))
  if (!sectionIds && own.size === 0) return { status: 409, body: { error: 'PAIRED_SUBJECT', message: pairedMessage(me, other, a, b) } }
  return { ssIds: pick([subjectId], own) }
}

/** Live staffing picture for the current cycle: demand vs what the teachers can still carry. */
async function staffingReport() {
  const cycle = await getCurrentAcademicCycle()
  const [faculty, subjects, sections, sectionSubjects, teachingAssignments, prefs, cfg, pairs, scheduleConfig] = await Promise.all([
    listFaculty(), listSubjects(), listSections(), listSectionSubjects(), listTeachingAssignments(), getFacultyPreferences(), getAllocationSettings(), listSubjectPairs(), getScheduleConfig(),
  ])
  const semesters = semestersForCycle(cycle) as string[]
  const semesterTeachingDays = Object.fromEntries(semesters.map(s => [s, semesterDays(scheduleConfig, s).length]))
  return {
    cycle,
    ...computeStaffing({
      semesters, faculty, sections, subjects, sectionSubjects, teachingAssignments, preferences: prefs,
      policy: staffingPolicy(cfg), pairs, dailyCap: planningDailyCap(faculty), semesterTeachingDays,
    }),
  }
}

// GET /api/hod/teacher-workload - everything about each teacher's work in one place (Reports -> Teacher workload).
hodAssignRouter.get('/hod/teacher-workload', requireAuth, requireRole('HOD'), async (_req, res, next) => {
  try {
    const { faculty, subjects, sections, sectionSubjects, counted, load, pairs } = await loadState()
    const cap = staffingPolicy(await getAllocationSettings()).maxWeeklyPeriods
    const subById = new Map(subjects.map(x => [x.id, x]))
    const { idx, common, label } = unitLabels(subjects, sectionSubjects, pairs)
    const prefs = (await getFacultyPreferences()).filter(p => p.status !== 'DRAFT')
    const results = await listFacultyResults()
    const run = await getLatestValidRun()
    const placed = run ? await getAssignmentsForRun(run.id) : []
    const cfg = await getScheduleConfig()
    const days = cfg.workingDays

    const out = faculty.map(f => {
      // what they teach: per subject (a pair "A + B" is one item), which sections, and how many periods that is
      // per-section periods come from the offering itself (what the timetable places), not the subject's template
      const taught = groupHeld(counted.filter(c => c.ta.facultyId === f.id), idx, common).flatMap(h => {
        const lb = label(h.unitId)
        // Group sections of this unit by their component profile: ALL (theory+lab), LAB (lab only), THEORY (theory only)
        const groups = new Map<string, typeof h.sections>()
        for (const sec of h.sections) {
          const t = sec.parts.reduce((m, q) => m + q.t, 0)
          const l = sec.parts.reduce((m, q) => m + q.l, 0)
          const key = t > 0 && l > 0 ? 'ALL' : l > 0 ? 'LAB' : 'THEORY'
          const list = groups.get(key) ?? []
          list.push(sec)
          groups.set(key, list)
        }

        if (groups.size <= 1) {
          const theory = h.sections.reduce((n, x) => n + x.parts.reduce((m, q) => m + q.t, 0), 0)
          const lab = h.sections.reduce((n, x) => n + x.parts.reduce((m, q) => m + q.l, 0), 0)
          const first = h.sections[0]!
          const firstT = first.parts.reduce((m, q) => m + q.t, 0)
          const firstL = first.parts.reduce((m, q) => m + q.l, 0)
          let name = lb.name
          if (lb.type === 'THEORY_LAB') {
            if (firstT === 0 && firstL > 0) name = `${lb.name} (Lab)`
            else if (firstT > 0 && firstL === 0) name = `${lb.name} (Theory)`
          }
          return [{
            subjectId: h.unitId, code: lb.code, name, semester: lb.semester, year: lb.year, type: lb.type,
            sections: h.sections.map(x => x.sectionId), theoryPeriods: theory, labPeriods: lab, periods: theory + lab,
            perSection: { t: firstT, l: firstL },
            ...(h.pair ? { perSectionLabel: heldSectionLabel(h, first, subById) } : {}),
          }]
        }

        return [...groups.entries()].map(([gKey, gSecs]) => {
          const theory = gSecs.reduce((n, x) => n + x.parts.reduce((m, q) => m + q.t, 0), 0)
          const lab = gSecs.reduce((n, x) => n + x.parts.reduce((m, q) => m + q.l, 0), 0)
          const first = gSecs[0]!
          const firstT = first.parts.reduce((m, q) => m + q.t, 0)
          const firstL = first.parts.reduce((m, q) => m + q.l, 0)
          let name = lb.name
          if (gKey === 'LAB') name = `${lb.name} (Lab)`
          else if (gKey === 'THEORY') name = `${lb.name} (Theory)`
          return {
            subjectId: `${h.unitId}-${gKey}`, code: lb.code, name, semester: lb.semester, year: lb.year, type: gKey === 'LAB' ? 'LAB' : gKey === 'THEORY' ? 'THEORY' : lb.type,
            sections: gSecs.map(x => x.sectionId), theoryPeriods: theory, labPeriods: lab, periods: theory + lab,
            perSection: { t: firstT, l: firstL },
            ...(h.pair ? { perSectionLabel: heldSectionLabel(h, first, subById) } : {}),
          }
        })
      }).sort((a, b) => a.semester.localeCompare(b.semester) || a.code.localeCompare(b.code))

      const mine = placed.filter(a => a.facultyId === f.id)
      const byDay: Record<string, number> = Object.fromEntries(days.map(d => [d, 0]))
      let labPeriods = 0
      for (const a of mine) { const n = a.endPeriod - a.startPeriod + 1; byDay[a.day] = (byDay[a.day] ?? 0) + n; if (a.blockType === 'LAB') labPeriods += n }
      const l = load.get(f.id) ?? 0
      const fcap = teacherWeeklyCap(f, cap)
      const rs = results.filter(r => r.facultyId === f.id)
      return {
        facultyId: f.id, name: f.name, designation: f.designation, experience: f.allocationExperience ?? null, email: f.email ?? null, phone: f.phone ?? null,
        load: l, max: fcap, remaining: Math.max(0, fcap - l), overBy: Math.max(0, l - fcap),
        theoryPeriods: taught.reduce((n, x) => n + x.theoryPeriods, 0), labPeriods: taught.reduce((n, x) => n + x.labPeriods, 0),
        sectionCount: new Set(taught.flatMap(x => x.sections)).size,
        subjects: taught,
        classIncharge: sections.filter(s => s.classIncharge === f.id).map(s => s.id),
        preferences: prefs.filter(p => p.facultyId === f.id).map(p => { const lb = label(idx.bySubject.get(p.subjectId)?.id ?? p.subjectId); return { code: lb.code, name: lb.name, semester: p.semester, status: p.status } }),
        results: rs.length ? summarizeResults(rs) : null,
        timetable: run ? { runId: run.id, placedPeriods: mine.reduce((n, a) => n + (a.endPeriod - a.startPeriod + 1), 0), labPeriods, byDay, busiestDay: Object.entries(byDay).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null } : null,
      }
    })
    res.json({ cap, timetableRun: run?.id ?? null, days, teachers: out })
  } catch (err) { next(err) }
})

// GET /api/hod/staffing - total demand (sections x subjects x periods), the weekly cap, and "need N more teachers"
hodAssignRouter.get('/hod/staffing', requireAuth, requireRole('HOD'), async (_req, res, next) => {
  try { res.json(await staffingReport()) } catch (err) { next(err) }
})

// POST /api/hod/auto-assign { semester, subjectId?, dryRun? }
// "Apply template": for every subject with open sections, hand sections one at a time to the
// teachers who chose it (approved first, then by rank), always to the least-loaded one that still
// has room under their weekly limit. dryRun returns the plan without writing anything.
const autoSchema = z.object({ semester: z.string().min(1), subjectId: z.string().optional(), dryRun: z.boolean().optional() })

hodAssignRouter.post('/hod/auto-assign', requireAuth, requireRole('HOD'), async (req, res, next) => {
  try {
    const p = autoSchema.safeParse(req.body)
    if (!p.success) return res.status(400).json({ error: 'INVALID_INPUT', message: p.error.issues[0]?.message ?? 'Invalid input' })
    const { semester, subjectId, dryRun } = p.data

    const { faculty, subjects, sections, sectionSubjects, assignments, load, semesterLoad, pairs } = await loadState(semester)
    const facById = new Map(faculty.map(f => [f.id, f]))
    const subById = new Map(subjects.map(s => [s.id, s]))
    const cap = staffingPolicy(await getAllocationSettings()).maxWeeklyPeriods
    const scheduleConfig = await getScheduleConfig()
    const teachingDays = semesterDays(scheduleConfig, semester).length
    const dailyCap = planningDailyCap(faculty)
    // A teacher's real weekly room in a short semester is daily limit x teaching days (Mon + Tue = 12, not 24).
    const semesterCap = (f: (typeof faculty)[number]) => teacherSemesterCap(f, teacherWeeklyCap(f, cap), teachingDays)
    const weeklyCap = (f: (typeof faculty)[number]) => teacherWeeklyCap(f, cap)
    const prefs = (await getFacultyPreferences()).filter(
      x => x.semester === semester && (x.status === 'SUBMITTED' || x.status === 'APPROVED')
    )
    const idx = indexPairs(pairs)
    const virtualLoad = new Map(semesterLoad)   // this semester's load, checked against the daily x days cap
    const virtualWeeklyLoad = new Map(load)     // total load across the cycle, checked against the weekly cap

    // one target per unit (a pair "A + B" is one subject here: its sections go to one teacher for both subjects)
    const targets = semesterUnits(semester, subjects, sections, sectionSubjects, pairs)
      .filter(u => !subjectId || u.id === subjectId)
      .map(u => {
        // Project Work (0 periods) is assigned by hand: there are no periods to balance and the HOD picks its guide.
        const open = u.sections.filter(us => unitPeriods(us) > 0 && !assignments.some(a => us.offerings.some(o => o.id === a.sectionSubjectId)))
        const want = new Set(prefSubjectsOf(u.id, idx))
        const interested = prefs
          .filter(x => want.has(x.subjectId))
          .sort((a, b) => (a.status === 'APPROVED' ? 0 : 1) - (b.status === 'APPROVED' ? 0 : 1) || a.preferenceRank - b.preferenceRank)
        return { u, open, interested, offered: u.sections.length }
      })
      .filter(t => t.open.length > 0)
      .sort((a, b) => a.interested.length - b.interested.length)   // scarcest subjects first

    const plan: { subjectId: string; code: string; name: string; facultyId: string; facultyName: string; sectionIds: string[]; periods: number; loadAfter: number; max: number; weeklyLoadAfter: number; weeklyMax: number }[] = []
    const leftover: { subjectId: string; code: string; name: string; remaining: number; reason: string }[] = []
    const todo: { facultyId: string; list: UnitSection[] }[] = []

    for (const t of targets) {
      const grabbed = new Map<string, UnitSection[]>()
      const queue = [...t.open]
      let blocked = false
      while (queue.length && !blocked) {
        const candidates = t.interested
          .map(i => i.facultyId)
          .filter((f, i, a) => a.indexOf(f) === i && facById.has(f))
          .filter(f => !isLabInstructor(facById.get(f)!.designation))
          .filter(f => {
            const fac = facById.get(f)!
            const add = unitPeriods(queue[0]!)
            return (virtualLoad.get(f) ?? 0) + add <= semesterCap(fac)
              && (virtualWeeklyLoad.get(f) ?? 0) + add <= weeklyCap(fac)
          })
          .sort((a, b) => (virtualLoad.get(a) ?? 0) - (virtualLoad.get(b) ?? 0))
        if (!candidates.length) { blocked = true; break }
        const pick = candidates[0]!
        const us = queue.shift()!
        virtualLoad.set(pick, (virtualLoad.get(pick) ?? 0) + unitPeriods(us))
        virtualWeeklyLoad.set(pick, (virtualWeeklyLoad.get(pick) ?? 0) + unitPeriods(us))
        grabbed.set(pick, [...(grabbed.get(pick) ?? []), us])
      }
      for (const [fid, list] of grabbed) {
        const fac = facById.get(fid)!
        plan.push({
          subjectId: t.u.id, code: t.u.code, name: t.u.name, facultyId: fid, facultyName: fac.name,
          sectionIds: list.map(x => x.sectionId), periods: list.reduce((n, x) => n + unitPeriods(x), 0),
          loadAfter: virtualLoad.get(fid) ?? 0, max: semesterCap(fac),
          weeklyLoadAfter: virtualWeeklyLoad.get(fid) ?? 0, weeklyMax: weeklyCap(fac),
        })
        todo.push({ facultyId: fid, list })
      }
      if (queue.length) {
        leftover.push({
          subjectId: t.u.id, code: t.u.code, name: t.u.name, remaining: queue.length,
          reason: t.interested.length === 0 ? 'Nobody chose this subject' : 'The teachers who chose it have no capacity left',
        })
      }
    }

    if (!dryRun) {
      await runAtomic(async () => { for (const job of todo) for (const us of job.list) await giveSection(job.facultyId, us, assignments) })
    }
    const staffing = staffingPolicy(await getAllocationSettings())
    // one entry per subject that has open sections, so the HOD can edit each teacher's share and see what is left over
    const subjectsOut = targets.map(t => ({
      subjectId: t.u.id, code: t.u.code, name: t.u.name, open: t.open.length, offered: t.offered,
      periodsPerSection: t.open[0] ? unitPeriods(t.open[0]) : 0, teachersWanted: subjectQuota(t.offered, staffing.avgSectionsPerTeacher, t.open[0] ? unitPeriods(t.open[0]) : 0, staffing.maxWeeklyPeriods, { maxDailyPeriods: dailyCap, teachingDays, customSlots: subById.get(t.u.id)?.customSlots }),
      ...(t.u.pair ? { perSectionLabel: unitSectionLabel(t.u, t.open[0]) } : {}),
    }))
    res.json({ dryRun: !!dryRun, plan, leftover, subjects: subjectsOut, cap, teachingDays, dailyCap, assignedSections: plan.reduce((n, x) => n + x.sectionIds.length, 0), staffing: await staffingReport() })
  } catch (err) { next(err) }
})

// POST /api/hod/apply-plan { semester, subjectId, allocations:[{ facultyId, sectionCount }], override? }
// The HOD's edited plan for ONE subject (or pair). It must cover exactly the open sections (nothing missing, nothing extra), so
// a subject is only ever saved as fully staffed. Teacher caps are checked together and reported together.
const planSchema = z.object({
  semester: z.string().min(1), subjectId: z.string().min(1),
  allocations: z.array(z.object({ facultyId: z.string().min(1), sectionCount: z.number().int().min(1) })).min(1),
  override: z.boolean().optional(),
})
hodAssignRouter.post('/hod/apply-plan', requireAuth, requireRole('HOD'), async (req, res, next) => {
  try {
    const p = planSchema.safeParse(req.body)
    if (!p.success) return res.status(400).json({ error: 'INVALID_INPUT', message: p.error.issues[0]?.message ?? 'Invalid plan.' })
    const { semester, subjectId, allocations, override } = p.data
    const { faculty, subjects, sections, sectionSubjects, assignments, load, semesterLoad, pairs } = await loadState(semester)
    const units = semesterUnits(semester, subjects, sections, sectionSubjects, pairs)
    const known = isPairId(subjectId) ? units.some(u => u.id === subjectId) : subjects.some(s => s.id === subjectId && s.semester === semester)
    if (!known) return res.status(400).json({ error: 'SUBJECT_NOT_FOUND', message: 'That subject is not part of this semester.' })
    const r = resolveUnit(subjectId, units, subjects, pairs)
    if ('status' in r) return res.status(r.status).json(r.body)
    const unit = r.unit
    const open = unit.sections.filter(us => !us.offerings.every(o =>
      (!needsTheoryTeacher(o) || assignments.some(a => a.sectionSubjectId === o.id && a.component === 'THEORY')) &&
      (o.labPeriods === 0 || assignments.some(a => a.sectionSubjectId === o.id && a.component === 'LAB'))))
    const ids = allocations.map(a => a.facultyId)
    if (new Set(ids).size !== ids.length) return res.status(400).json({ error: 'DUPLICATE_TEACHER', message: 'A teacher appears twice in the plan.' })
    for (const id of ids) {
      const f = faculty.find(x => x.id === id)
      if (!f) return res.status(404).json({ error: 'FACULTY_NOT_FOUND', message: `Faculty ${id} not found.` })
      if (isLabInstructor(f.designation)) {
        const hasLab = unit.subjects.some(s => (s.labPeriods ?? 0) > 0)
        if (!hasLab) {
          return res.status(400).json({ error: 'LAB_INSTRUCTOR_CANNOT_TEACH', message: `${f.name} is a Lab Instructor (${f.designation}) and cannot be assigned to teach theory-only classes.` })
        }
      }
    }
    const planned = allocations.reduce((n, a) => n + a.sectionCount, 0)
    if (planned !== open.length) {
      const diff = open.length - planned
      return res.status(409).json({ error: 'PLAN_NOT_BALANCED', message: diff > 0 ? `${diff} section${diff === 1 ? '' : 's'} of ${unit.code} still have no teacher in this plan.` : `The plan gives out ${-diff} section${-diff === 1 ? '' : 's'} more than are open for ${unit.code}.`, open: open.length, planned })
    }
    const cap = staffingPolicy(await getAllocationSettings()).maxWeeklyPeriods
    const scheduleConfig = await getScheduleConfig()
    const teachingDays = semesterDays(scheduleConfig, semester).length
    const per = open[0] ? unitPeriods(open[0]) : 0
    const over = allocations.flatMap(a => {
      const f = faculty.find(x => x.id === a.facultyId)!
      const weeklyMax = teacherWeeklyCap(f, cap)
      const semesterMax = teacherSemesterCap(f, weeklyMax, teachingDays)
      const weeklyAfter = (load.get(a.facultyId) ?? 0) + a.sectionCount * per
      const after = (semesterLoad.get(a.facultyId) ?? 0) + a.sectionCount * per
      const issues: string[] = []
      if (weeklyAfter > weeklyMax) issues.push(`${weeklyAfter}/${weeklyMax} periods per week`)
      if (after > semesterMax) issues.push(`${after}/${semesterMax} periods in this ${teachingDays}-day semester`)
      return issues.length ? [{ facultyId: a.facultyId, name: f.name, after, max: semesterMax, weeklyAfter, weeklyMax, issues }] : []
    })
    if (!override && over.length) {
      return res.status(409).json({ error: 'FACULTY_CAPACITY_EXCEEDED', message: over.map(o => `${o.name} would reach ${o.issues.join(' and ')}`).join('; ') + '.', over, cap })
    }
    await runAtomic(async () => {
      let at = 0
      for (const a of allocations) {
        for (const us of open.slice(at, at + a.sectionCount)) await giveSection(a.facultyId, us, assignments)
        at += a.sectionCount
      }
    })
    res.status(201).json({ success: true, subjectId, assignedSections: planned, staffing: await staffingReport() })
  } catch (err) { next(err) }
})

// POST /api/hod/reassign { subjectId, fromFacultyId, toFacultyId, sectionIds?, override? }
// "Change teacher": moves a teacher's sections of one subject or pair (all of them, or the listed ones) to another teacher in one step.
const reassignSchema = z.object({
  subjectId: z.string().min(1), fromFacultyId: z.string().min(1), toFacultyId: z.string().min(1),
  sectionIds: z.array(z.string()).optional(), override: z.boolean().optional(),
})
hodAssignRouter.post('/hod/reassign', requireAuth, requireRole('HOD'), async (req, res, next) => {
  try {
    const p = reassignSchema.safeParse(req.body)
    if (!p.success) return res.status(400).json({ error: 'INVALID_INPUT', message: p.error.issues[0]?.message ?? 'Invalid input' })
    const { subjectId, fromFacultyId, toFacultyId, sectionIds, override } = p.data
    if (fromFacultyId === toFacultyId) return res.status(400).json({ error: 'SAME_TEACHER', message: 'Choose a different teacher.' })
    const { faculty, subjects, sections, sectionSubjects, assignments, counted, load, pairs } = await loadState()
    const to = faculty.find(f => f.id === toFacultyId)
    if (!to) return res.status(404).json({ error: 'FACULTY_NOT_FOUND', message: `Faculty ${toFacultyId} not found.` })
    if (isLabInstructor(to.designation)) {
      const targetSub = subjects.find(s => s.id === subjectId) ?? (isPairId(subjectId) ? subjects.find(s => pairs.find(p => p.id === subjectId)?.subjectIds.includes(s.id) && (s.labPeriods ?? 0) > 0) : null)
      const hasLab = (targetSub?.labPeriods ?? 0) > 0
      if (!hasLab) {
        return res.status(400).json({ error: 'LAB_INSTRUCTOR_CANNOT_TEACH', message: `${to.name} is a Lab Instructor (${to.designation}) and cannot be assigned to teach theory-only classes.` })
      }
    }
    const scope = pairScope(subjectId, sectionIds, sectionSubjects, pairs, subjects)
    if ('status' in scope) return res.status(scope.status).json(scope.body)
    const moving = assignments.filter(a => a.facultyId === fromFacultyId && scope.ssIds.has(a.sectionSubjectId))
    if (moving.length === 0) return res.status(404).json({ error: 'NOTHING_TO_MOVE', message: 'That teacher has none of those sections.' })
    // periods that move = what these rows add to a load under the shared rule
    const movingIds = new Set(moving.map(a => a.id))
    const periods = counted.filter(c => movingIds.has(c.ta.id)).reduce((n, c) => n + c.periods, 0)
    const subject = subjects.find(s => s.id === subjectId) ?? subjects.find(s => s.id === (pairs.find(p => p.id === subjectId)?.subjectIds[0] ?? ''))
    const scheduleConfig = await getScheduleConfig()
    const teachingDays = subject?.semester ? semesterDays(scheduleConfig, subject.semester).length : scheduleConfig.workingDays.length
    const semesterLoad = subject?.semester
      ? weeklyLoads({ sections, sectionSubjects, teachingAssignments: assignments, semesters: [subject.semester] })
      : new Map<string, number>()
    const weeklyCap = teacherWeeklyCap(to, staffingPolicy(await getAllocationSettings()).maxWeeklyPeriods)
    const cap = teacherSemesterCap(to, weeklyCap, teachingDays)
    const current = load.get(toFacultyId) ?? 0
    const semesterCurrent = semesterLoad.get(toFacultyId) ?? 0
    const after = current + periods
    const semesterAfter = semesterCurrent + periods
    if (!override && (after > weeklyCap || semesterAfter > cap)) {
      const parts: string[] = []
      if (after > weeklyCap) parts.push(`${after}/${weeklyCap} periods per week${fixedWeeklyMax(to) === weeklyCap ? ' (the maximum set with their fixed periods)' : ''}`)
      if (semesterAfter > cap) parts.push(`${semesterAfter}/${cap} periods in this ${teachingDays}-day semester`)
      return res.status(409).json({ error: 'FACULTY_CAPACITY_EXCEEDED', message: `${to.name} would reach ${parts.join(' and ')} (currently ${current} total / ${semesterCurrent} this semester, adding ${periods}).`, current, semesterCurrent, added: periods, max: cap, weeklyMax: weeklyCap })
    }
    await runAtomic(async () => {
      for (const a of moving) {
        await removeTeachingAssignment(a.id)
        await addTeachingAssignment({ facultyId: toFacultyId, sectionSubjectId: a.sectionSubjectId, component: a.component, batch: a.batch })
      }
    })
    res.json({ success: true, movedPeriods: periods, newLoad: semesterAfter, max: cap, newWeeklyLoad: after, weeklyMax: weeklyCap })
  } catch (err) { next(err) }
})

// POST /api/hod/preferences/:id/change { subjectId } - the HOD swaps the subject of a preference (any status).
hodAssignRouter.post('/hod/preferences/:id/change', requireAuth, requireRole('HOD'), async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    const subjectId = String(req.body?.subjectId ?? '')
    if (!Number.isInteger(id) || !subjectId) return res.status(400).json({ error: 'INVALID_INPUT', message: 'preference id and subjectId are required.' })
    const [subjects, prefs, cycle] = await Promise.all([listSubjects(), getFacultyPreferences(), getCurrentAcademicCycle()])
    const pref = prefs.find(p => p.id === id)
    if (!pref) return res.status(404).json({ error: 'NOT_FOUND', message: 'Preference not found.' })
    // a pair (or either of its subjects) is stored as a choice of the pair's first subject
    const pairs = await listSubjectPairs()
    const idx = indexPairs(pairs)
    const target = isPairId(subjectId) ? idx.byId.get(subjectId)?.subjectIds[0] ?? subjectId : primaryOf(subjectId, idx)
    const sub = subjects.find(s => s.id === target)
    if (!sub || !sub.semester || !sub.year) return res.status(400).json({ error: 'INVALID_SUBJECT', message: 'Unknown subject.' })
    if (!(semestersForCycle(cycle) as string[]).includes(sub.semester)) {
      return res.status(400).json({ error: 'CYCLE_MISMATCH', message: `${sub.code} (Semester ${sub.semester}) is outside the current ${cycle} cycle.` })
    }
    if (prefs.some(p => p.facultyId === pref.facultyId && p.subjectId === sub.id && p.id !== id)) {
      return res.status(409).json({ error: 'DUPLICATE_SUBJECT', message: 'This teacher already has that subject.' })
    }
    const updated = await hodChangePreferenceSubject(id, sub.id, sub.year, sub.semester)
    res.json({ success: true, preference: updated })
  } catch (err) { next(err) }
})

// DELETE /api/hod/preferences/:id - the HOD removes a preference (any status). Existing section assignments are untouched.
hodAssignRouter.delete('/hod/preferences/:id', requireAuth, requireRole('HOD'), async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'INVALID_INPUT', message: 'Invalid preference id.' })
    const ok = await hodDeletePreference(id)
    if (!ok) return res.status(404).json({ error: 'NOT_FOUND', message: 'Preference not found.' })
    res.json({ success: true })
  } catch (err) { next(err) }
})
