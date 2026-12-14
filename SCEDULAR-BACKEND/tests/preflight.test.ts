/**
 * The shared preflight engine: the same checks the solver runs, but returned as conflicts/warnings before a run exists.
 * These tests pin the signals that used to surface only after a full search: a daily-ceiling overload and a Library
 * period that cannot fit. A full week with no Library in the syllabus must stay quiet.
 */
import { describe, it, expect } from 'vitest'
import { preflightModel } from '../src/solver/preflight.js'
import type { Faculty, ScheduleConfig, Section, SectionSubject, Subject, TeachingAssignment } from '../src/types.js'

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
const faculty = (id: string, maxWeeklyPeriods: number, maxDailyPeriods: number): Faculty =>
  ({ id, name: id, role: 'FACULTY', maxWeeklyPeriods, maxDailyPeriods, fixedSlots: [], fixedMaxWeekly: null }) as unknown as Faculty
const subject = (id: string): Subject =>
  ({ id, code: id, name: id, shortName: id, semester: 'VI', theoryPeriods: 1, labPeriods: 0, deliveryType: 'THEORY' }) as unknown as Subject
const offering = (id: number, subjectId: string, theoryPeriods: number): SectionSubject =>
  ({ id, sectionId: 'S1', subjectId, theoryPeriods, labPeriods: 0, labBlockLength: null }) as SectionSubject
const assignment = (facultyId: string, sectionSubjectId: number): TeachingAssignment =>
  ({ id: sectionSubjectId, facultyId, sectionSubjectId, component: 'THEORY', batch: null })

describe('preflight', () => {
  it('blocks a teacher who is over their daily ceiling even when the weekly limit would allow it', () => {
    // 11 x 3-period theory papers = 33 periods; weekly limit 33, but 6 a day x 5 days = 30
    const subjects = Array.from({ length: 11 }, (_, i) => subject(`T${i}`))
    const offerings = subjects.map((s, i) => offering(i + 1, s.id, 3))
    const result = preflightModel({
      faculty: [faculty('A', 33, 6)],
      sections: [section],
      subjects,
      sectionSubjects: offerings,
      teachingAssignments: offerings.map(o => assignment('A', o.id)),
      unavailability: [],
      config,
      labsBySubject: new Map(),
    })
    expect(result.ok).toBe(false)
    const problem = result.conflicts.find(c => c.type === 'FACULTY_SHORTAGE')
    expect(problem?.message).toContain('6 periods a day × 5 teaching days = 30')
    expect(problem?.message).toContain('Move at least 3 periods')
  })

  it('does not mention Library for a full section that has no Library in its syllabus', () => {
    // 40 one-period papers fill 5 days x 8 periods exactly; the teacher has an 8-a-day, 40-a-week ceiling.
    // Higher-year syllabi often have no Library, so a full week must not produce a false "no slot for Library" note.
    const subjects = Array.from({ length: 40 }, (_, i) => subject(`T${i}`))
    const offerings = subjects.map((s, i) => offering(i + 1, s.id, 1))
    const result = preflightModel({
      faculty: [faculty('A', 40, 8)],
      sections: [section],
      subjects,
      sectionSubjects: offerings,
      teachingAssignments: offerings.map(o => assignment('A', o.id)),
      unavailability: [],
      config,
      labsBySubject: new Map(),
    })
    expect(result.ok).toBe(true)
    expect(result.warnings.some(w => w.includes('Library'))).toBe(false)
    expect(result.stats).toMatchObject({ sections: 1, offerings: 40, periods: 40 })
  })

  it('warns when a real Library period cannot fit', () => {
    const subjects = Array.from({ length: 40 }, (_, i) => subject(`T${i}`))
    const library = { ...subject('LIB'), code: 'LIBRARY', name: 'Library', shortName: 'LIB' } as Subject
    const offerings = subjects.map((s, i) => offering(i + 1, s.id, 1))
    const libraryOffering = offering(100, library.id, 1)
    const result = preflightModel({
      faculty: [faculty('A', 40, 8), faculty('B', 24, 6)],
      sections: [section],
      subjects: [...subjects, library],
      sectionSubjects: [...offerings, libraryOffering],
      teachingAssignments: [...offerings.map(o => assignment('A', o.id)), assignment('B', libraryOffering.id)],
      unavailability: [],
      config,
      labsBySubject: new Map(),
    })
    expect(result.ok).toBe(true)
    expect(result.warnings.some(w => w.includes('Library will be left out'))).toBe(true)
  })
})
