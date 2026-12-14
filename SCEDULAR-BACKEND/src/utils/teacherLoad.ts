/**
 * The periods a teacher MUST stand in front of, used by the readiness screens and by pre-validation to catch an
 * allocation that can never be timetabled. The ordinary load rule (utils/staffing.ts) counts each offering-component
 * once per teacher, which is right for display; here we only count what a teacher cannot hand to anybody else:
 *
 *   - a THEORY or LAB component with exactly one eligible teacher is entirely theirs;
 *   - a LAB with batches is one block per batch, so a batch with one teacher is entirely theirs;
 *   - a paired-lab rotation ("A ⇄ B") runs each subject twice a week (once per batch), so its teacher carries two
 *     blocks per section even though the offering lists the lab periods once.
 *
 * An offering that several teachers may take is left out: the solver can share it, so it is not proof of an
 * impossibility. The result is a lower bound on each teacher's week: over their cap means no timetable exists.
 */
import type { Faculty, LabPair, SectionSubject, Subject, TeachingAssignment } from '../types.js'
import { teacherWeeklyCap } from './fixedSlots.js'
import { teacherSemesterCap } from './staffing.js'
import { labPairMatchesForSection } from './labPairs.js'

export interface PlannedTeachingLoadInput {
  faculty: Pick<Faculty, 'id' | 'name' | 'role' | 'maxDailyPeriods' | 'maxWeeklyPeriods' | 'fixedSlots' | 'fixedMaxWeekly'>[]
  subjects: Pick<Subject, 'id' | 'shortName' | 'code' | 'semester' | 'labPeriods'>[]
  sectionSubjects: SectionSubject[]
  teachingAssignments: TeachingAssignment[]
  labPairs?: LabPair[]
  /**
   * The days each section's semester really teaches (`semesterDays`). A teacher cannot teach more than their daily
   * limit on any day, so five 6-period days cap the week at 30 even when the weekly limit says 33. Omit to judge on the
   * weekly limit alone.
   */
  sectionDays?: Map<string, string[]>
}

export interface PlannedTeachingLoad {
  facultyId: string
  name: string
  /** periods a week this teacher cannot avoid teaching */
  periods: number
  /** the most they may teach, from their own weekly limit, their daily limit over their teaching days, and fixed periods */
  cap: number
  /** the weekly limit alone (before the daily ceiling), for the message */
  weeklyCap: number
  /** the teacher's daily limit, 0 when unknown */
  dailyCap: number
  /** how many different days their classes run on, 0 when unknown */
  days: number
  /** the mandatory periods grouped by subject short name, biggest first, for the message the HOD reads */
  bySubject: { name: string; periods: number }[]
}

/** Every teacher's mandatory weekly load, biggest first. */
export function plannedTeachingLoads(input: PlannedTeachingLoadInput): PlannedTeachingLoad[] {
  const offeringById = new Map(input.sectionSubjects.map(o => [o.id, o]))
  const subjectName = new Map(input.subjects.map(s => [s.id, s.shortName || s.code]))
  const subjectById = new Map(input.subjects.map(s => [s.id, s as Subject]))
  const byComponent = new Map<string, TeachingAssignment[]>()
  for (const ta of input.teachingAssignments) {
    if (!offeringById.has(ta.sectionSubjectId)) continue
    const key = `${ta.sectionSubjectId}::${ta.component}`
    byComponent.set(key, [...(byComponent.get(key) ?? []), ta])
  }

  const periods = new Map<string, number>()
  const detail = new Map<string, Map<string, number>>()
  const daysByFaculty = new Map<string, Set<string>>()
  const add = (facultyId: string, subjectId: string, n: number, sectionId: string) => {
    periods.set(facultyId, (periods.get(facultyId) ?? 0) + n)
    const bySubject = detail.get(facultyId) ?? new Map<string, number>()
    const name = subjectName.get(subjectId) ?? subjectId
    bySubject.set(name, (bySubject.get(name) ?? 0) + n)
    detail.set(facultyId, bySubject)
    const sectionDays = input.sectionDays?.get(sectionId)
    if (sectionDays?.length) {
      const days = daysByFaculty.get(facultyId) ?? new Set<string>()
      for (const day of sectionDays) days.add(day)
      daysByFaculty.set(facultyId, days)
    }
  }
  const teachersOf = (offeringId: number, component: 'THEORY' | 'LAB', batch?: string) =>
    [...new Set((byComponent.get(`${offeringId}::${component}`) ?? [])
      .filter(t => component === 'THEORY' || (batch ? t.batch === batch : !t.batch))
      .map(t => t.facultyId))]

  // Paired labs are expanded by the solver as a rotation (expand.ts), not as ordinary batch labs: an offering in a pair
  // is counted once below, from the rotation, never from its batch rows.
  const paired = new Set<number>()
  const matches = [...new Set(input.sectionSubjects.map(o => o.sectionId))]
    .flatMap(sectionId => labPairMatchesForSection(sectionId, input.sectionSubjects, subjectById, input.labPairs ?? []))
  for (const m of matches) { paired.add(m.a.offering.id); paired.add(m.b.offering.id) }

  for (const o of input.sectionSubjects) {
    const theory = teachersOf(o.id, 'THEORY')
    if (o.theoryPeriods > 0 && theory.length === 1) add(theory[0], o.subjectId, o.theoryPeriods, o.sectionId)
    if (o.labPeriods <= 0 || paired.has(o.id)) continue
    const lab = byComponent.get(`${o.id}::LAB`) ?? []
    const batches = [...new Set(lab.filter(t => !!t.batch).map(t => t.batch!))]
    if (batches.length === 0) {
      const plain = teachersOf(o.id, 'LAB')
      if (plain.length === 1) add(plain[0], o.subjectId, o.labPeriods, o.sectionId)
    } else {
      for (const batch of batches) {
        const teachers = teachersOf(o.id, 'LAB', batch)
        if (teachers.length === 1) add(teachers[0], o.subjectId, o.labPeriods, o.sectionId)
      }
    }
  }

  // Paired labs: each round swaps the batches, so every side's teacher takes the lab once per batch — twice the offering's
  // weekly lab load (a 3-period lab in a pair is 6 periods a week for its teacher). Only a sole teacher is mandatory.
  for (const m of matches) {
    for (const side of [m.a, m.b]) {
      const teachers = [...new Set((byComponent.get(`${side.offering.id}::LAB`) ?? []).map(t => t.facultyId))]
      if (teachers.length === 1) add(teachers[0], side.offering.subjectId, side.offering.labPeriods * 2, side.offering.sectionId)
    }
  }

  const facultyById = new Map(input.faculty.map(f => [f.id, f]))
  const out: PlannedTeachingLoad[] = []
  for (const [facultyId, n] of periods) {
    const f = facultyById.get(facultyId)
    if (!f) continue
    const weeklyCap = teacherWeeklyCap(f, f.maxWeeklyPeriods)
    const days = daysByFaculty.get(facultyId)?.size ?? 0
    const dailyCap = Number(f.maxDailyPeriods)
    const daily = Number.isFinite(dailyCap) && dailyCap > 0 ? dailyCap : 0
    out.push({
      facultyId,
      name: f.name || facultyId,
      periods: n,
      cap: teacherSemesterCap(f, weeklyCap, days),
      weeklyCap,
      dailyCap: daily,
      days,
      bySubject: [...(detail.get(facultyId) ?? [])].map(([name, p]) => ({ name, periods: p })).sort((a, b) => b.periods - a.periods),
    })
  }
  return out.sort((a, b) => b.periods - b.cap - (a.periods - a.cap) || b.periods - a.periods)
}

/** How an over-cap load reads in a conflict: "DL LAB 18, DL 15". */
export function plannedLoadText(load: PlannedTeachingLoad): string {
  return load.bySubject.map(s => `${s.name} ${s.periods}`).join(', ')
}

/** The same check as a message the HOD can act on, or null when the load fits. */
export function plannedLoadProblem(load: PlannedTeachingLoad): string | null {
  if (load.periods <= load.cap) return null
  // Name the limit that actually binds, so raising the weekly number cannot hide a daily-limit overload.
  const dailyBound = load.dailyCap > 0 && load.days > 0 && load.dailyCap * load.days <= load.weeklyCap
  const limit = dailyBound
    ? `${load.dailyCap} periods a day × ${load.days} teaching days = ${load.dailyCap * load.days}, below their weekly limit of ${load.weeklyCap}`
    : `their weekly limit of ${load.weeklyCap}`
  return `${load.name} is allocated ${load.periods} periods a week (${plannedLoadText(load)}) but can teach at most ${load.cap} (${limit}). Move at least ${load.periods - load.cap} periods to another teacher in Assign Teachers, or raise the ${dailyBound ? 'daily' : 'weekly'} limit, before generating.`
}

/**
 * A teacher exactly at their ceiling is not impossible, but the week has no slack: one collision anywhere leaves a hole.
 * Returned as a warning (not a blocker) so the HOD can split a section before the search spends its budget proving it.
 */
export function plannedLoadWarning(load: PlannedTeachingLoad): string | null {
  if (load.periods < load.cap) return null
  if (load.periods > load.cap) return null
  const dailyBound = load.dailyCap > 0 && load.days > 0 && load.dailyCap * load.days <= load.weeklyCap
  if (!dailyBound) return null
  return `${load.name} is at ${load.periods}/${load.cap} periods a week (${load.dailyCap} a day × ${load.days} days): no slack at all, so one collision will leave a period unplaced. Split one of their sections with another teacher if generation struggles.`
}
