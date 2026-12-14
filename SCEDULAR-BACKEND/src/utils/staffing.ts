/**
 * Staffing arithmetic, kept pure so it can be tested on its own.
 *
 *  - A subject needs enough teachers for both its usual section split and its
 *    weekly demand. A 6T+3L subject in 8 sections is 72 periods; with a 22
 *    period cap it needs ceil(72/22) = 4 teachers even if the average-section
 *    setting alone would have asked for only 3.
 *  - A teacher can carry at most `maxWeeklyPeriods` (default 22) periods a week. Total demand = sections x subjects x periods;
 *    divided by that cap it gives the number of teachers the department needs, and the shortfall is "need N more teachers".
 */
import type { AllocationConfig } from './allocationPolicy.js'
import type { Faculty, LabPair, Section, SectionSubject, Subject, SubjectPair, TeachingAssignment } from '../types.js'
import { teacherWeeklyCap } from './fixedSlots.js'
import { commonSections, indexPairs, pairCode, pairName, prefSubjectsOf, unitKeyOf } from './subjectPairs.js'

export const DEFAULT_AVG_SECTIONS_PER_TEACHER = 3
export const DEFAULT_MAX_WEEKLY_PERIODS = 22

export interface StaffingPolicy { avgSectionsPerTeacher: number; maxWeeklyPeriods: number }

export function staffingPolicy(cfg?: Partial<AllocationConfig> | null): StaffingPolicy {
  const avg = Number(cfg?.avgSectionsPerTeacher)
  const max = Number(cfg?.maxWeeklyPeriods)
  return {
    avgSectionsPerTeacher: Number.isFinite(avg) && avg >= 1 ? Math.floor(avg) : DEFAULT_AVG_SECTIONS_PER_TEACHER,
    maxWeeklyPeriods: Number.isFinite(max) && max >= 1 ? Math.floor(max) : DEFAULT_MAX_WEEKLY_PERIODS,
  }
}

/** A conservative department daily cap for planning: the smallest positive daily limit on the roster. */
export function planningDailyCap(faculty: Pick<Faculty, 'maxDailyPeriods'>[]): number {
  const caps = faculty.map(f => Number(f.maxDailyPeriods)).filter(n => Number.isFinite(n) && n > 0)
  return caps.length ? Math.min(...caps) : 8
}

/**
 * The weekly periods a teacher can actually cover in a semester that runs on `teachingDays` days. A 6-period
 * daily limit over a Mon + Tue week is 12 periods, not the ordinary 24; without this a 2-day semester would
 * hand a teacher two 8-period sections and the solver could never place 8 periods on one day.
 */
export function teacherSemesterCap(f: Pick<Faculty, 'maxDailyPeriods'>, weeklyCap: number, teachingDays?: number): number {
  if (!teachingDays || teachingDays <= 0) return weeklyCap
  const daily = Number(f.maxDailyPeriods)
  if (!Number.isFinite(daily) || daily <= 0) return weeklyCap
  return Math.min(weeklyCap, daily * teachingDays)
}

/**
 * Teachers a subject needs. The section-sharing preference is retained as a
 * minimum, but a high-load subject can never advertise fewer teachers than
 * its weekly periods require at the HOD's current weekly limit.
 *
 * `maxDailyPeriods`/`teachingDays` add the daily-limit constraint: an 8-period
 * paper in a 2-day Mon + Tue semester needs one section per teacher (4 periods
 * a day at a 6-period daily cap), so it needs 4 teachers for 4 sections.
 */
/**
 * Teachers a subject needs (slots).
 *
 * If a custom slot override is configured (opts?.customSlots), that takes precedence.
 * Otherwise, the minimum number of teachers is calculated keeping 18 as the weekly limit
 * and capping at most 2 sections of the same subject per teacher:
 *   - maxSectionsPerTeacher = min(2, floor(18 / periodsPerSection))  (when periodsPerSection > 0)
 *   - quota = ceil(sections / maxSectionsPerTeacher)
 * E.g., ML with 5 theory periods across 8 sections:
 *   floor(18 / 5) = 3 -> min(2, 3) = 2 sections/teacher -> ceil(8 / 2) = 4 teachers (4 slots).
 */
export function subjectQuota(
  sections: number,
  avgSectionsPerTeacher: number,
  periodsPerSection = 0,
  maxWeeklyPeriods = 18,
  opts?: { maxDailyPeriods?: number; teachingDays?: number; customSlots?: number | null },
): number {
  if (opts?.customSlots != null && opts.customSlots > 0) {
    return opts.customSlots
  }
  if (sections <= 0) return 0

  const weeklyCap = Number.isFinite(maxWeeklyPeriods) && maxWeeklyPeriods > 0 ? maxWeeklyPeriods : 18
  let maxSec = periodsPerSection > 0
    ? Math.max(1, Math.min(2, Math.floor(weeklyCap / periodsPerSection)))
    : Math.max(1, avgSectionsPerTeacher || 2)

  const teachingDays = opts?.teachingDays ?? 0
  const dailyCap = opts?.maxDailyPeriods ?? 0
  const periodsPerDay = teachingDays > 0 && periodsPerSection > 0 ? Math.ceil(periodsPerSection / teachingDays) : 0
  if (dailyCap > 0 && periodsPerDay > 0) {
    const dailyMaxSections = Math.max(1, Math.floor(dailyCap / periodsPerDay))
    maxSec = Math.min(maxSec, dailyMaxSections)
  }

  return Math.max(1, Math.ceil(sections / Math.max(1, maxSec)))
}

/**
 * THE weekly-load rule. Every screen and check (Assign Teachers board, assign/apply-plan/reassign/auto-assign caps, Teachers
 * page, Reports -> Teacher workload, staffing card, weekly-limit warning, assistant) counts a teacher's load with this, so they
 * always agree:
 *   load = sum over the teacher's teaching assignments of the offering's own theoryPeriods (THEORY row) or labPeriods (LAB row),
 *   each offering-component counted once per teacher (a repeated row is not extra work), and only for offerings that still
 *   exist in a section that exists, is active and (when `semesters` is given) belongs to the current cycle.
 */
export interface LoadInput {
  sections: Pick<Section, 'id' | 'active' | 'semester'>[]
  sectionSubjects: SectionSubject[]
  teachingAssignments: TeachingAssignment[]
  /** the current cycle's semesters; omit to count every active section */
  semesters?: string[]
  labPairs?: LabPair[]
  subjects?: Pick<Subject, 'id' | 'semester' | 'labPeriods'>[]
}

export interface CountedAssignment { ta: TeachingAssignment; offering: SectionSubject; periods: number }

export function countedAssignments(i: LoadInput): CountedAssignment[] {
  const sems = i.semesters ? new Set(i.semesters) : null
  const liveSec = new Set(i.sections.filter(s => s.active !== false && (!sems || (!!s.semester && sems.has(s.semester)))).map(s => s.id))
  const offById = new Map(i.sectionSubjects.map(o => [o.id, o]))

  // Identify offerings that belong to a paired rotating lab
  const pairedOfferingIds = new Set<number>()
  if (i.labPairs && i.labPairs.length > 0) {
    const bySection = new Map<string, Map<string, SectionSubject>>()
    for (const o of i.sectionSubjects) {
      if (o.labPeriods <= 0) continue
      let map = bySection.get(o.sectionId)
      if (!map) { map = new Map(); bySection.set(o.sectionId, map) }
      map.set(o.subjectId, o)
    }
    for (const p of i.labPairs) {
      if (!p.subjectIds || p.subjectIds.length < 2) continue
      const [s1, s2] = p.subjectIds
      for (const [, map] of bySection) {
        const o1 = map.get(s1)
        const o2 = map.get(s2)
        if (o1 && o2) {
          pairedOfferingIds.add(o1.id)
          pairedOfferingIds.add(o2.id)
        }
      }
    }
  }

  const seen = new Set<string>()
  const out: CountedAssignment[] = []
  for (const ta of i.teachingAssignments) {
    const offering = offById.get(ta.sectionSubjectId)
    if (!offering || !liveSec.has(offering.sectionId)) continue
    const key = `${ta.facultyId}|${offering.id}|${ta.component}`
    if (seen.has(key)) continue
    seen.add(key)
    let periods = offering.theoryPeriods
    if (ta.component === 'LAB') {
      const isPaired = pairedOfferingIds.has(offering.id)
      // Paired labs rotate two batches in two rounds each week; teaching whole section = 2 * labPeriods
      periods = isPaired && !ta.batch ? offering.labPeriods * 2 : offering.labPeriods
    }
    out.push({ ta, offering, periods })
  }
  return out
}

/** facultyId -> periods per week, by the rule above */
export function weeklyLoads(i: LoadInput): Map<string, number> {
  const load = new Map<string, number>()
  for (const c of countedAssignments(i)) load.set(c.ta.facultyId, (load.get(c.ta.facultyId) ?? 0) + c.periods)
  return load
}

export interface StaffingInput {
  semesters: string[]
  faculty: Faculty[]
  sections: Section[]
  subjects: Subject[]
  sectionSubjects: SectionSubject[]
  teachingAssignments: TeachingAssignment[]
  preferences: { subjectId: string; facultyId: string; status: string }[]
  policy: StaffingPolicy
  /** subject pairs ("A + B"): a pair is one row over the sections that take both subjects */
  pairs?: SubjectPair[]
  /** the roster's smallest positive daily limit, and how many days each semester really teaches */
  dailyCap?: number
  semesterTeachingDays?: Record<string, number>
}

export interface StaffingReport {
  maxWeeklyPeriods: number
  avgSectionsPerTeacher: number
  teachers: number
  totalDemandPeriods: number
  assignedPeriods: number
  openPeriods: number
  /** teachers needed if the whole demand were spread evenly at the weekly cap */
  teachersNeeded: number
  /** teachers still missing once existing assignments and free capacity are counted */
  moreTeachersNeeded: number
  enough: boolean
  message: string
  bySemester: { semester: string; sections: number; demandPeriods: number; assignedPeriods: number; openPeriods: number }[]
  subjects: {
    subjectId: string; code: string; name: string; semester: string
    sections: number; periodsPerSection: number; totalPeriods: number
    teachersWanted: number; chosen: number; slotsLeft: number; openSections: number
  }[]
}

export function computeStaffing(i: StaffingInput): StaffingReport {
  const cap = i.policy.maxWeeklyPeriods
  const avg = i.policy.avgSectionsPerTeacher
  const sems = new Set(i.semesters)
  const activeSec = new Set(i.sections.filter(s => s.active !== false && s.semester && sems.has(s.semester)).map(s => s.id))
  const offerings = i.sectionSubjects.filter(o => activeSec.has(o.sectionId))
  const offById = new Map(offerings.map(o => [o.id, o]))
  const subj = new Map(i.subjects.map(s => [s.id, s]))
  const secSem = new Map(i.sections.map(s => [s.id, s.semester ?? '']))

  const periodsOf = (o: SectionSubject) => o.theoryPeriods + o.labPeriods
  const staffed = new Set(i.teachingAssignments.filter(t => offById.has(t.sectionSubjectId)).map(t => t.sectionSubjectId))

  // load per teacher counts every semester of the cycle together, because the weekly cap is shared
  const load = weeklyLoads({ sections: i.sections, sectionSubjects: i.sectionSubjects, teachingAssignments: i.teachingAssignments, semesters: i.semesters })

  const teachers = i.faculty.filter(f => f.role !== 'HOD')
  const demand = offerings.reduce((n, o) => n + periodsOf(o), 0)
  const assigned = offerings.filter(o => staffed.has(o.id)).reduce((n, o) => n + periodsOf(o), 0)
  const open = demand - assigned
  const freeCapacity = teachers.reduce((n, f) => n + Math.max(0, teacherWeeklyCap(f, cap) - (load.get(f.id) ?? 0)), 0)
  const missingPeriods = Math.max(0, open - freeCapacity)
  const more = Math.ceil(missingPeriods / cap)
  const needed = Math.ceil(demand / cap)

  const bySemester = i.semesters.map(semester => {
    const os = offerings.filter(o => secSem.get(o.sectionId) === semester)
    const d = os.reduce((n, o) => n + periodsOf(o), 0)
    const a = os.filter(o => staffed.has(o.id)).reduce((n, o) => n + periodsOf(o), 0)
    return { semester, sections: new Set(os.map(o => o.sectionId)).size, demandPeriods: d, assignedPeriods: a, openPeriods: d - a }
  }).filter(s => s.sections > 0)

  // one row per unit: a subject on its own, or a pair ("A + B") over the sections that take both (counted once)
  const pairs = i.pairs ?? []
  const idx = indexPairs(pairs)
  const common = commonSections(pairs, offerings)
  const bySubject = new Map<string, SectionSubject[]>()
  for (const o of offerings) { const k = unitKeyOf(o.subjectId, o.sectionId, idx, common); bySubject.set(k, [...(bySubject.get(k) ?? []), o]) }
  const chosenBy = new Map<string, Set<string>>()
  for (const p of i.preferences) if (p.status === 'SUBMITTED' || p.status === 'APPROVED') chosenBy.set(p.subjectId, (chosenBy.get(p.subjectId) ?? new Set()).add(p.facultyId))

  const subjects = [...bySubject.entries()].map(([id, os]) => {
    const pair = idx.byId.get(id)
    const s = subj.get(pair ? pair.subjectIds[0] : id)
    const s2 = pair ? subj.get(pair.subjectIds[1]) : undefined
    const secs = new Map<string, SectionSubject[]>()
    for (const o of os) secs.set(o.sectionId, [...(secs.get(o.sectionId) ?? []), o])
    const first = [...secs.values()][0]!
    const periodsPerSection = first.reduce((n, o) => n + periodsOf(o), 0)
    const semester = s?.semester ?? ''
    // Project Work has no timetable periods, but every section still gets a guide; a short semester also needs the
    // daily-cap-aware quota. The section-sharing estimate covers both cases (0 periods per section for a project).
    const wanted = subjectQuota(secs.size, avg, periodsPerSection, cap, { maxDailyPeriods: i.dailyCap, teachingDays: i.semesterTeachingDays?.[semester], customSlots: s?.customSlots })
    const chosen = new Set(prefSubjectsOf(id, idx).flatMap(x => [...(chosenBy.get(x) ?? [])])).size
    return {
      subjectId: id, code: pair && s && s2 ? pairCode(s, s2) : s?.code ?? id, name: pair && s && s2 ? pairName(s, s2) : s?.name ?? id, semester,
      sections: secs.size, periodsPerSection, totalPeriods: os.reduce((n, o) => n + periodsOf(o), 0),
      teachersWanted: wanted, chosen, slotsLeft: Math.max(0, wanted - chosen),
      openSections: [...secs.values()].filter(l => l.some(o => !staffed.has(o.id))).length,
    }
  }).sort((a, b) => a.semester.localeCompare(b.semester) || a.code.localeCompare(b.code))

  const message = demand === 0 ? 'There are no sections with subjects yet.'
    : more > 0 ? `Need ${more} more teacher${more === 1 ? '' : 's'}: ${open} periods are still unassigned but the ${teachers.length} teachers have room for only ${freeCapacity} more (limit ${cap} a week each).`
    : `Enough teachers: ${demand} periods a week need at least ${needed} teachers at ${cap} periods each, and you have ${teachers.length}.`

  return {
    maxWeeklyPeriods: cap, avgSectionsPerTeacher: avg, teachers: teachers.length,
    totalDemandPeriods: demand, assignedPeriods: assigned, openPeriods: open,
    teachersNeeded: needed, moreTeachersNeeded: more, enough: more === 0, message, bySemester, subjects,
  }
}
