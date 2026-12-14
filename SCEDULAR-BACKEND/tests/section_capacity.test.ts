/**
 * The structural checks that run before the solver: a section's real weekly demand (batch labs run once per batch, paired
 * labs are listed on both sides) and the number of back-to-back lab runs its week can hold. These are the checks that turn
 * "the search spent three minutes and placed nothing" into a named, fixable problem on the readiness/Generate screen.
 */
import { describe, it, expect } from 'vitest'
import { labBlockCapacityProblems, sectionDemandBySection } from '../src/solver/preValidate.js'
import type { LabPair, ScheduleConfig, Section, SectionSubject, Subject, TeachingAssignment } from '../src/types.js'

const periods = [
  { index: 1, label: 'P1', start: '08:00', end: '08:50', schedulable: true },
  { index: 2, label: 'P2', start: '08:50', end: '09:40', schedulable: true },
  { index: 3, label: 'P3', start: '09:40', end: '10:30', schedulable: true },
  { index: 4, label: 'P4', start: '10:45', end: '11:40', schedulable: true },
  { index: 5, label: 'P5', start: '11:40', end: '12:40', schedulable: true },
  { index: 6, label: 'P6', start: '13:15', end: '13:55', schedulable: true },
  { index: 7, label: 'P7', start: '13:55', end: '14:35', schedulable: true },
  { index: 8, label: 'P8', start: '14:35', end: '15:15', schedulable: true },
]
const config = { workingDays: ['MON', 'TUE', 'WED', 'THU', 'FRI'], periods, semesterDays: {} } as unknown as ScheduleConfig
const section = { id: 'S1', name: 'S1', year: 'Year 3', semester: 'VI', active: true, studentCount: 60 } as Section
const sub = (id: string, labPeriods = 0, theoryPeriods = 0): Subject =>
  ({ id, code: id, name: id, shortName: id, semester: 'VI', labPeriods, theoryPeriods, deliveryType: labPeriods ? 'LAB' : 'THEORY' }) as unknown as Subject
const off = (id: number, subjectId: string, theoryPeriods: number, labPeriods: number, labBlockLength: number | null = null): SectionSubject =>
  ({ id, sectionId: 'S1', subjectId, theoryPeriods, labPeriods, labBlockLength }) as SectionSubject
const ta = (facultyId: string, sectionSubjectId: number, component: 'THEORY' | 'LAB', batch: string | null = null): TeachingAssignment =>
  ({ id: sectionSubjectId * 10 + (batch ? 1 : 0), facultyId, sectionSubjectId, component, batch })
const input = (sectionSubjects: SectionSubject[], teachingAssignments: TeachingAssignment[], subjects: Subject[], labPairs: LabPair[] = []) => ({
  faculty: [], sections: [section], subjects, sectionSubjects, teachingAssignments,
  unavailability: [], config, labsBySubject: new Map<string, string[]>(), labPairs,
})

describe('section structural capacity', () => {
  it('counts a batch lab once per batch and theory once', () => {
    const demand = sectionDemandBySection(input(
      [off(1, 'DL', 4, 3)],
      [ta('A', 1, 'THEORY'), ta('A', 1, 'LAB', 'B1'), ta('B', 1, 'LAB', 'B2')],
      [sub('DL', 3, 4)],
    ))
    expect(demand.get('S1')).toBe(10) // 4 theory + 3 lab for each of two batches
  })

  it('counts both sides of a paired lab once (the rotation already covers both batches)', () => {
    const pair = { id: 'LABPAIR-CV-DL', subjectIds: ['CV', 'DL'] } as LabPair
    const demand = sectionDemandBySection(input(
      [off(1, 'CV', 0, 3), off(2, 'DL', 0, 3)],
      [ta('A', 1, 'LAB', 'B1'), ta('A', 1, 'LAB', 'B2'), ta('B', 2, 'LAB')],
      [sub('CV', 3), sub('DL', 3)],
      [pair],
    ))
    expect(demand.get('S1')).toBe(6) // 3 for CV + 3 for DL; batch rows must not double count
  })

  it('reports a section whose lab blocks exceed its back-to-back runs', () => {
    const subjects = [sub('L', 3)]
    const offerings = Array.from({ length: 11 }, (_, i) => off(i + 1, 'L', 0, 3))
    const problems = labBlockCapacityProblems(input(offerings, offerings.map(o => ta('A', o.id, 'LAB')), subjects))
    expect(problems).toHaveLength(1)
    expect(problems[0].type).toBe('LAB_CONFLICT')
    expect(problems[0].message).toContain('needs 11 lab blocks')
    expect(problems[0].message).toContain('can hold only 10')
  })

  it('accepts a section that exactly fills the available runs', () => {
    const subjects = [sub('L', 3)]
    const offerings = Array.from({ length: 10 }, (_, i) => off(i + 1, 'L', 0, 3))
    expect(labBlockCapacityProblems(input(offerings, offerings.map(o => ta('A', o.id, 'LAB')), subjects))).toEqual([])
  })

  it('counts two blocks per paired-lab round', () => {
    const pair = { id: 'LABPAIR-CV-DL', subjectIds: ['CV', 'DL'] } as LabPair
    // one CV ⇄ DL pair (two 3-period sessions) plus nine ordinary 3-period labs = 11 blocks > the 10 runs of the week
    const subjects = [sub('CV', 3), sub('DL', 3), sub('L', 3)]
    const offerings: SectionSubject[] = [off(1, 'CV', 0, 3), off(2, 'DL', 0, 3)]
    const assignments: TeachingAssignment[] = [ta('A', 1, 'LAB'), ta('B', 2, 'LAB')]
    for (let i = 0; i < 9; i++) {
      const o = off(10 + i, 'L', 0, 3)
      offerings.push(o)
      assignments.push(ta('A', o.id, 'LAB'))
    }
    const problems = labBlockCapacityProblems(input(offerings, assignments, subjects, [pair]))
    expect(problems.length).toBeGreaterThan(0)
    expect(problems[0].message).toContain('needs 11 lab blocks')
  })
})
