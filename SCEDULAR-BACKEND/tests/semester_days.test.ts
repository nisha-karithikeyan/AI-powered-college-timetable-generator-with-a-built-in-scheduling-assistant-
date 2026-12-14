import { describe, it, expect, beforeEach } from 'vitest'
import { defaultScheduleConfig } from '../src/utils/grid.js'
import { sameCourseDayCap } from '../src/solver/csp.js'
import { preValidate } from '../src/solver/preValidate.js'
import { generateTimetable } from '../src/solver/pipeline.js'
import { computeStaffing, staffingPolicy, subjectQuota, teacherSemesterCap } from '../src/utils/staffing.js'
import type { Faculty, Section, SectionSubject, Subject, TeachingAssignment } from '../src/types.js'

/**
 * Semester VIII is a project semester: it runs on Mon + Tue only (16 slots). These tests lock in that
 *  - the solver is told the semester's real days,
 *  - the "at most 3 periods of a subject a day" cap grows to 4 so two 8-period papers fit, and
 *  - the whole 16-period week is actually placed on Mon/Tue (not spread over Wed–Fri or left unscheduled).
 */
describe('per-semester teaching days', () => {
  beforeEach(async () => {
    const { getLocalDb, installState } = await import('../src/db/localDb.js')
    const db = structuredClone(getLocalDb())

    const base = defaultScheduleConfig()
    db.scheduleConfig = {
      ...base,
      semesterDays: { VIII: ['MON', 'TUE'] },
      maxConsecutiveTheoryPeriods: null,
    }

    const faculty = db.faculty.slice(0, 2).map((f: Faculty) => ({
      ...f,
      fixedSlots: null,
      fixedMaxWeekly: null,
      maxWeeklyPeriods: 24,
      maxDailyPeriods: 8,
    }))
    const section: Section = {
      id: 'TEST-VIII-A',
      name: 'TEST-VIII-A',
      year: 'Year 4',
      semester: 'VIII',
      studentCount: 60,
      active: true,
    }
    const subjects: Subject[] = [
      { id: 'TEST-VIII-OE', code: 'T8OE', name: 'Open elective', deliveryType: 'THEORY', category: 'OPEN_ELECTIVE', year: 'Year 4', semester: 'VIII', theoryPeriods: 8, labPeriods: 0, theoryBlock: null, shortName: 'OE' },
      { id: 'TEST-VIII-PE', code: 'T8PE', name: 'Professional elective', deliveryType: 'THEORY', category: 'PROFESSIONAL_ELECTIVE', year: 'Year 4', semester: 'VIII', theoryPeriods: 8, labPeriods: 0, theoryBlock: null, shortName: 'PE' },
      // Project work has no fixed weekly periods; it is a valid offering but not a scheduling requirement.
      { id: 'TEST-VIII-PROJECT', code: 'T8PR', name: 'Project work', deliveryType: 'PROJECT', category: 'PROJECT', year: 'Year 4', semester: 'VIII', theoryPeriods: 0, labPeriods: 0, theoryBlock: null, shortName: 'PR' },
    ]
    const offerings: SectionSubject[] = [
      { id: 9001, sectionId: section.id, subjectId: subjects[0].id, theoryPeriods: 8, labPeriods: 0, labBlockLength: null },
      { id: 9002, sectionId: section.id, subjectId: subjects[1].id, theoryPeriods: 8, labPeriods: 0, labBlockLength: null },
      { id: 9003, sectionId: section.id, subjectId: subjects[2].id, theoryPeriods: 0, labPeriods: 0, labBlockLength: null },
    ]
    const assignments: TeachingAssignment[] = [
      { id: 9101, facultyId: faculty[0].id, sectionSubjectId: offerings[0].id, component: 'THEORY', batch: null },
      { id: 9102, facultyId: faculty[1].id, sectionSubjectId: offerings[1].id, component: 'THEORY', batch: null },
    ]

    db.faculty = faculty
    db.sections = [section]
    db.subjects = subjects
    db.sectionSubjects = offerings
    db.teachingAssignments = assignments
    db.facultyUnavailability = []
    db.electiveBaskets = []
    db.subjectPairs = []
    db.facultyPreferences = []
    db.assignments = []
    db.conflicts = []
    db.unscheduled = []
    db.generationRuns = []
    db.currentAcademicCycle = 'EVEN'
    db.nextSectionSubjectId = 9004
    db.nextTeachingAssignmentId = 9103
    installState(db)
  })

  it('raises the daily subject cap when a semester has fewer days', () => {
    expect(sameCourseDayCap(8, 1, 5)).toBe(3)
    expect(sameCourseDayCap(8, 1, 2)).toBe(4)
    expect(sameCourseDayCap(8, 1, 1)).toBe(8)
  })

  it('asks for one teacher per section when a 2-day week cannot carry two sections a day', () => {
    // 8 periods over Mon + Tue = 4 a day; a 6-period daily cap fits only one section per teacher.
    expect(subjectQuota(4, 3, 8, 24, { maxDailyPeriods: 6, teachingDays: 2 })).toBe(4)
    // The same paper over a 5-day week still fits two sections per teacher.
    expect(subjectQuota(4, 3, 8, 24, { maxDailyPeriods: 6, teachingDays: 5 })).toBe(2)
    expect(teacherSemesterCap({ maxDailyPeriods: 6 }, 24, 2)).toBe(12)
    expect(teacherSemesterCap({ maxDailyPeriods: 6 }, 24, 5)).toBe(24)
  })

  it('reports the daily-aware teacher need and still asks for a project guide', () => {
    const sections = Array.from({ length: 4 }, (_, i) => ({ id: `S${i}`, name: `S${i}`, year: 'Year 4', semester: 'VIII', active: true }) as any)
    const paper = { id: 'P', code: 'P', name: 'Paper', year: 'Year 4', semester: 'VIII', category: 'CORE', deliveryType: 'THEORY', theoryPeriods: 8, labPeriods: 0 } as any
    const project = { ...paper, id: 'PROJ', code: 'PROJ', name: 'Project', theoryPeriods: 0, labPeriods: 0 }
    const sectionSubjects = [
      ...sections.map((s: any, i: number) => ({ id: `O${i}`, sectionId: s.id, subjectId: 'P', theoryPeriods: 8, labPeriods: 0, labBlockLength: null })),
      ...sections.map((s: any, i: number) => ({ id: `J${i}`, sectionId: s.id, subjectId: 'PROJ', theoryPeriods: 0, labPeriods: 0, labBlockLength: null })),
    ]
    const faculty = Array.from({ length: 8 }, (_, i) => ({ id: `F${i}`, name: `F${i}`, role: 'FACULTY', maxDailyPeriods: 6, maxWeeklyPeriods: 24 }) as any)
    const r = computeStaffing({
      semesters: ['VIII'], faculty, sections, subjects: [paper, project], sectionSubjects,
      teachingAssignments: [], preferences: [], policy: staffingPolicy({ maxWeeklyPeriods: 24, avgSectionsPerTeacher: 3 }),
      dailyCap: 6, semesterTeachingDays: { VIII: 2 },
    })
    expect(r.subjects.find(s => s.subjectId === 'P')?.teachersWanted).toBe(4)
    const projectRow = r.subjects.find(s => s.subjectId === 'PROJ')
    // 0 periods means one guide can take several sections: the usual section-sharing quota still applies…
    expect(projectRow?.teachersWanted).toBe(2)
    // …but until that guide is assigned every section is still open on the HOD board.
    expect(projectRow?.openSections).toBe(4)
  })

  it('accepts a 0-period project offering without a teaching assignment', async () => {
    const { getLocalDb } = await import('../src/db/localDb.js')
    const db = getLocalDb()
    const conflicts = preValidate({
      faculty: db.faculty,
      sections: db.sections,
      subjects: db.subjects,
      sectionSubjects: db.sectionSubjects,
      teachingAssignments: db.teachingAssignments,
      unavailability: db.facultyUnavailability,
      config: db.scheduleConfig,
      labsBySubject: new Map(),
    })
    expect(conflicts).toEqual([])
  })

  it('pre-validates the real week and reports an overfull semester before solving', async () => {
    const { getLocalDb } = await import('../src/db/localDb.js')
    const db = getLocalDb()
    // Add 4 more periods to the section: 20 > 2 days × 8 periods.
    db.sectionSubjects[0].theoryPeriods = 12

    const conflicts = preValidate({
      faculty: db.faculty,
      sections: db.sections,
      subjects: db.subjects,
      sectionSubjects: db.sectionSubjects,
      teachingAssignments: db.teachingAssignments,
      unavailability: db.facultyUnavailability,
      config: db.scheduleConfig,
      labsBySubject: new Map(),
    })
    expect(conflicts.some(c => c.message.includes('runs on MON, TUE only'))).toBe(true)
  })

  it('places all 16 periods on MON/TUE and leaves Wed–Fri empty', async () => {
    const result = await generateTimetable([{ year: 'Year 4', semester: 'VIII' }])
    expect(result.status, result.conflicts.map(c => c.message).join(' | ')).toBe('GREEN')
    expect(result.unscheduled).toEqual([])
    expect(result.assignments).toHaveLength(16)
    expect(new Set(result.assignments.map(a => a.day))).toEqual(new Set(['MON', 'TUE']))
    expect(result.assignments.some(a => ['WED', 'THU', 'FRI'].includes(a.day))).toBe(false)
  }, 60_000)
})
