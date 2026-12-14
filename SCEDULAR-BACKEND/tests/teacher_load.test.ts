/**
 * The mandatory-load check behind readiness and pre-validation: a teacher's weekly limit is shared by every section, so
 * an allocation can cover every section on the Assign Teachers board and still be impossible. These tests pin what
 * counts as unavoidable work, including the paired-lab rotation (utils/labPairs.ts), which the ordinary load rule
 * (utils/staffing.ts) shows once but the solver expands twice.
 */
import { describe, it, expect } from 'vitest'
import { plannedTeachingLoads, plannedLoadProblem, plannedLoadWarning } from '../src/utils/teacherLoad.js'
import type { Faculty, LabPair, SectionSubject, Subject, TeachingAssignment } from '../src/types.js'

const CAP = 24
const fac = (id: string, maxWeeklyPeriods = CAP, maxDailyPeriods = 6) => ({ id, name: id, role: 'FACULTY', maxDailyPeriods, maxWeeklyPeriods, fixedSlots: [], fixedMaxWeekly: null }) as unknown as Faculty
const sub = (id: string, semester = 'VI', labPeriods = 3): Subject =>
  ({ id, code: id, name: id, shortName: id, semester, labPeriods, theoryPeriods: 0 }) as unknown as Subject
const off = (id: number, sectionId: string, subjectId: string, theoryPeriods: number, labPeriods: number, labBlockLength: number | null = null): SectionSubject =>
  ({ id, sectionId, subjectId, theoryPeriods, labPeriods, labBlockLength }) as SectionSubject
const ta = (facultyId: string, sectionSubjectId: number, component: 'THEORY' | 'LAB', batch: string | null = null): TeachingAssignment =>
  ({ id: sectionSubjectId * 10 + (batch ? 1 : 0), facultyId, sectionSubjectId, component, batch })
const loadOf = (loads: ReturnType<typeof plannedTeachingLoads>, facultyId: string) => loads.find(l => l.facultyId === facultyId)

describe('mandatory teaching load', () => {
  it('counts a sole teacher once per offering-component', () => {
    const loads = plannedTeachingLoads({
      faculty: [fac('A')],
      subjects: [sub('MA', 'IV', 0)],
      sectionSubjects: [off(1, 'S1', 'MA', 5, 0), off(2, 'S2', 'MA', 5, 0)],
      teachingAssignments: [ta('A', 1, 'THEORY'), ta('A', 2, 'THEORY')],
    })
    expect(loadOf(loads, 'A')?.periods).toBe(10)
    expect(plannedLoadProblem(loadOf(loads, 'A')!)).toBeNull()
  })

  it('leaves out an offering several teachers may share: the solver can split it', () => {
    const loads = plannedTeachingLoads({
      faculty: [fac('A'), fac('B')],
      subjects: [sub('MA', 'IV', 0)],
      sectionSubjects: [off(1, 'S1', 'MA', 5, 0)],
      teachingAssignments: [ta('A', 1, 'THEORY'), ta('B', 1, 'THEORY')],
    })
    expect(loadOf(loads, 'A')).toBeUndefined()
    expect(loadOf(loads, 'B')).toBeUndefined()
  })

  it('counts a lab once per batch taught by a sole teacher', () => {
    const loads = plannedTeachingLoads({
      faculty: [fac('A')],
      subjects: [sub('DL', 'VI', 3)],
      sectionSubjects: [off(1, 'S1', 'DL', 0, 3)],
      teachingAssignments: [ta('A', 1, 'LAB', 'B1'), ta('A', 1, 'LAB', 'B2')],
    })
    expect(loadOf(loads, 'A')?.periods).toBe(6)
  })

  it('counts a paired lab twice a week for its teacher, and not from its batch rows too', () => {
    const pair = { id: 'LABPAIR-CV-DL', subjectIds: ['CV', 'DL'] } as LabPair
    const loads = plannedTeachingLoads({
      faculty: [fac('A'), fac('B')],
      subjects: [sub('CV'), sub('DL')],
      sectionSubjects: [off(1, 'S1', 'CV', 0, 3), off(2, 'S1', 'DL', 0, 3)],
      // batch rows are ignored by the solver for a paired offering; they must not double count here either
      teachingAssignments: [ta('A', 1, 'LAB', 'B1'), ta('A', 1, 'LAB', 'B2'), ta('B', 2, 'LAB')],
      labPairs: [pair],
    })
    expect(loadOf(loads, 'A')?.periods).toBe(6)
    expect(loadOf(loads, 'B')?.periods).toBe(6)
  })

  it('reports the over-cap teacher with the subjects to move', () => {
    const pair = { id: 'LABPAIR-CV-DL', subjectIds: ['CV', 'DL'] } as LabPair
    // 6 sections x (3-period CV + 3-period DL, each twice) = 72 periods for one teacher
    const sectionSubjects = Array.from({ length: 6 }, (_, i) => [off(i * 2 + 1, `S${i}`, 'CV', 0, 3), off(i * 2 + 2, `S${i}`, 'DL', 0, 3)]).flat()
    const loads = plannedTeachingLoads({
      faculty: [fac('A')],
      subjects: [sub('CV'), sub('DL')],
      sectionSubjects,
      teachingAssignments: sectionSubjects.map(o => ta('A', o.id, 'LAB')),
      labPairs: [pair],
    })
    const a = loadOf(loads, 'A')!
    expect(a.periods).toBe(72)
    const message = plannedLoadProblem(a)
    expect(message).toContain('A is allocated 72 periods a week')
    expect(message).toContain('can teach at most 24')
    expect(message).toContain('Move at least 48 periods')
  })

  it('uses the daily ceiling when it is lower than the weekly limit', () => {
    const sectionDays = new Map([['S1', ['MON', 'TUE', 'WED', 'THU', 'FRI']]])
    const sectionSubjects = Array.from({ length: 11 }, (_, i) => off(i + 1, 'S1', 'MA', 3, 0))
    const loads = plannedTeachingLoads({
      faculty: [fac('A', 33, 6)],
      subjects: [sub('MA', 'VI', 0)],
      sectionSubjects,
      teachingAssignments: sectionSubjects.map(o => ta('A', o.id, 'THEORY')),
      sectionDays,
    })
    const a = loadOf(loads, 'A')!
    expect(a.periods).toBe(33)
    expect(a.weeklyCap).toBe(33)
    expect(a.dailyCap).toBe(6)
    expect(a.days).toBe(5)
    // 6 periods a day x 5 teaching days is 30, even though the weekly limit says 33
    expect(a.cap).toBe(30)
    const message = plannedLoadProblem(a)
    expect(message).toContain('can teach at most 30')
    expect(message).toContain('6 periods a day × 5 teaching days = 30')
    expect(message).toContain('Move at least 3 periods')
  })

  it('warns (without blocking) when a teacher is exactly at a daily ceiling', () => {
    const sectionDays = new Map([['S1', ['MON', 'TUE', 'WED', 'THU', 'FRI']]])
    const sectionSubjects = Array.from({ length: 10 }, (_, i) => off(i + 1, 'S1', 'MA', 3, 0))
    const loads = plannedTeachingLoads({
      faculty: [fac('A', 30, 6)],
      subjects: [sub('MA', 'VI', 0)],
      sectionSubjects,
      teachingAssignments: sectionSubjects.map(o => ta('A', o.id, 'THEORY')),
      sectionDays,
    })
    const a = loadOf(loads, 'A')!
    expect(a.periods).toBe(30)
    expect(a.cap).toBe(30)
    expect(plannedLoadProblem(a)).toBeNull()
    expect(plannedLoadWarning(a)).toContain('no slack')
  })

  it('does not warn a weekly-bound teacher who is at their weekly cap', () => {
    const sectionDays = new Map([['S1', ['MON', 'TUE', 'WED', 'THU', 'FRI']]])
    const sectionSubjects = Array.from({ length: 8 }, (_, i) => off(i + 1, 'S1', 'MA', 3, 0))
    const loads = plannedTeachingLoads({
      faculty: [fac('A', 24, 6)],
      subjects: [sub('MA', 'VI', 0)],
      sectionSubjects,
      teachingAssignments: sectionSubjects.map(o => ta('A', o.id, 'THEORY')),
      sectionDays,
    })
    const a = loadOf(loads, 'A')!
    expect(a.periods).toBe(24)
    expect(a.cap).toBe(24)
    // the daily ceiling (30) is not binding, so this is an ordinary full week, not a fragility warning
    expect(plannedLoadWarning(a)).toBeNull()
  })
})
