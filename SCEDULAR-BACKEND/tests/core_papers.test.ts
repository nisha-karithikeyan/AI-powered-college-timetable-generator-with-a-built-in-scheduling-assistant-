import { describe, it, expect } from 'vitest'
import { isCorePaper } from '../src/utils/corePaper.js'
import { sameCourseDayCap } from '../src/solver/csp.js'
import { independentValidate } from '../src/solver/validator.js'
import type { Assignment, ScheduleConfig, Section, SectionSubject, Subject } from '../src/types.js'

describe('Core Papers Constraint (Max 1 period daily, no 2 papers a day)', () => {
  it('correctly identifies core papers based on credits >= 3, hours >= 4, and not elective/project', () => {
    // Core theory papers
    expect(isCorePaper({ category: 'CORE', credits: 3, deliveryType: 'THEORY' }, 4)).toBe(true)
    expect(isCorePaper({ category: 'BASIC_SCIENCE', credits: 4, deliveryType: 'THEORY' }, 5)).toBe(true)
    expect(isCorePaper({ category: 'PROFESSIONAL CORE', credits: 3, deliveryType: 'THEORY' }, 5)).toBe(true)
    expect(isCorePaper({ category: 'INTEGRATED', credits: 4, deliveryType: 'INTEGRATED' }, 5)).toBe(true)

    // Non-core: Electives
    expect(isCorePaper({ category: 'OPEN_ELECTIVE', credits: 3, deliveryType: 'THEORY' }, 4)).toBe(false)
    expect(isCorePaper({ category: 'PROFESSIONAL_ELECTIVE', credits: 3, deliveryType: 'THEORY' }, 5)).toBe(false)
    expect(isCorePaper({ category: 'Professional Elective', credits: 3, deliveryType: 'THEORY' }, 5)).toBe(false)

    // Non-core: Project
    expect(isCorePaper({ category: 'PROJECT', credits: 8, deliveryType: 'THEORY' }, 4)).toBe(false)
    expect(isCorePaper({ category: 'CORE', credits: 4, deliveryType: 'PROJECT' }, 4)).toBe(false)

    // Non-core: Low credits (< 3)
    expect(isCorePaper({ category: 'ADDITIONAL', credits: 0, deliveryType: 'THEORY' }, 2)).toBe(false)
    expect(isCorePaper({ category: 'CORE', credits: 0, deliveryType: 'THEORY' }, 1)).toBe(false)
    expect(isCorePaper({ category: 'MANDATORY', credits: 1, deliveryType: 'THEORY' }, 3)).toBe(false)

    // Non-core: Low hours (< 4)
    expect(isCorePaper({ category: 'BASIC_SCIENCE', credits: 3, deliveryType: 'THEORY' }, 3)).toBe(false)
    expect(isCorePaper({ category: 'CORE', credits: 3, deliveryType: 'THEORY' }, 1)).toBe(false)
  })

  it('sameCourseDayCap returns 1 for core papers across a standard 5-day week', () => {
    // 5 weekly theory periods across 5 days: strictly 1 per day
    expect(sameCourseDayCap(5, 1, 5, true)).toBe(1)
    // 4 weekly theory periods across 5 days: strictly 1 per day (on 4 days)
    expect(sameCourseDayCap(4, 1, 5, true)).toBe(1)

    // Non-core retains standard cap (2 per day)
    expect(sameCourseDayCap(5, 1, 5, false)).toBe(2)
    expect(sameCourseDayCap(4, 1, 5, false)).toBe(2)
  })

  it('independentValidate flags a DAILY_SUBJECT_LIMIT_EXCEEDED conflict if a core paper has 2 periods in one day', () => {
    const config: ScheduleConfig = {
      workingDays: ['MON', 'TUE', 'WED', 'THU', 'FRI'],
      periods: [
        { index: 1, name: 'P1', startTime: '08:00', endTime: '08:50', schedulable: true },
        { index: 2, name: 'P2', startTime: '08:50', endTime: '09:40', schedulable: true },
        { index: 3, name: 'P3', startTime: '09:40', endTime: '10:30', schedulable: true },
        { index: 4, name: 'P4', startTime: '10:45', endTime: '11:40', schedulable: true },
      ],
    }
    const section: Section = { id: 'SEC-A', name: 'Section A', year: 'Year 2', semester: 'IV', active: true }
    const coreSubject: Subject = {
      id: 'SUB-CORE',
      code: 'CORE101',
      name: 'Core Theory',
      deliveryType: 'THEORY',
      category: 'CORE',
      credits: 3,
      theoryPeriods: 5,
    }
    const offering: SectionSubject = {
      id: 1,
      sectionId: 'SEC-A',
      subjectId: 'SUB-CORE',
      theoryPeriods: 5,
      labPeriods: 0,
      labBlockLength: null,
    }

    // 2 periods of SUB-CORE on MON
    const assignments: Assignment[] = [
      {
        day: 'MON',
        startPeriod: 1,
        endPeriod: 1,
        sectionId: 'SEC-A',
        courseId: 'SUB-CORE',
        facultyId: 'FAC-1',
        blockType: 'THEORY',
      },
      {
        day: 'MON',
        startPeriod: 2,
        endPeriod: 2,
        sectionId: 'SEC-A',
        courseId: 'SUB-CORE',
        facultyId: 'FAC-1',
        blockType: 'THEORY',
      },
    ]

    const conflicts = independentValidate({
      assignments,
      sections: [section],
      subjects: [coreSubject],
      sectionSubjects: [offering],
      teachingAssignments: [],
      faculty: [{ id: 'FAC-1', name: 'Teacher 1', maxDailyPeriods: 5, maxWeeklyPeriods: 20, designation: 'AP' }],
      unavailability: [],
      config,
      labs: [],
    })

    const limitConflict = conflicts.find(c => c.type === 'DAILY_SUBJECT_LIMIT_EXCEEDED')
    expect(limitConflict).toBeDefined()
    expect(limitConflict?.message).toContain('exceeding 1/day')
  })
})

