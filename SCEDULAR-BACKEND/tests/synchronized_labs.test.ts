import { describe, it, expect } from 'vitest'
import {
  isSemester7,
  isArvrLab,
  isIpLab,
  isSem7SyncLabSubject,
  getBatchSizes,
  findSyncLabPairForSection,
} from '../src/utils/synchronizedLabs.js'
import { expandRequirements } from '../src/solver/expand.js'
import { solve } from '../src/solver/csp.js'
import { independentValidate } from '../src/solver/validator.js'
import { preValidate } from '../src/solver/preValidate.js'
import { defaultScheduleConfig } from '../src/utils/grid.js'
import type { Faculty, Lab, Section, SectionSubject, Subject, TeachingAssignment } from '../src/types.js'

describe('Change 1: Synchronized Laboratory Scheduling for Semester 7', () => {
  describe('Utility functions', () => {
    it('correctly identifies Semester 7 identifiers', () => {
      expect(isSemester7('VII')).toBe(true)
      expect(isSemester7('7')).toBe(true)
      expect(isSemester7('Sem 7')).toBe(true)
      expect(isSemester7('Semester VII')).toBe(true)
      expect(isSemester7('IV Year / VII Sem')).toBe(true)
      expect(isSemester7({ semester: 'VII' })).toBe(true)
      expect(isSemester7({ semester: 'Sem 7' })).toBe(true)
      expect(isSemester7('V')).toBe(false)
      expect(isSemester7('III')).toBe(false)
      expect(isSemester7(undefined)).toBe(false)
      expect(isSemester7(null)).toBe(false)
    })

    it('identifies AR/VR and IP laboratory subjects by code and title', () => {
      const arvrSub1: Subject = { id: 'SUB-ARVR', code: '23AD1711', name: 'Augmented Reality and Virtual Reality with AI', deliveryType: 'LAB', theoryPeriods: 0, labPeriods: 3, category: 'PROFESSIONAL_CORE', semester: 'VII' }
      const ipSub1: Subject = { id: 'SUB-IP', code: '23AD1712', name: 'Mini Project Lab / AI III', deliveryType: 'LAB', theoryPeriods: 0, labPeriods: 3, category: 'PROFESSIONAL_CORE', semester: 'VII' }
      const otherLab: Subject = { id: 'SUB-DBMS', code: '23AD1311', name: 'DBMS Laboratory', deliveryType: 'LAB', theoryPeriods: 0, labPeriods: 3, category: 'PROFESSIONAL_CORE', semester: 'III' }

      expect(isArvrLab(arvrSub1)).toBe(true)
      expect(isArvrLab(ipSub1)).toBe(false)
      expect(isIpLab(ipSub1)).toBe(true)
      expect(isIpLab(arvrSub1)).toBe(false)
      expect(isSem7SyncLabSubject(arvrSub1)).toBe(true)
      expect(isSem7SyncLabSubject(ipSub1)).toBe(true)
      expect(isSem7SyncLabSubject(otherLab)).toBe(false)
    })

    it('divides section strength into two even batches based on class capacity', () => {
      expect(getBatchSizes(60)).toEqual({ batch1: 30, batch2: 30, total: 60 })
      expect(getBatchSizes(65)).toEqual({ batch1: 33, batch2: 32, total: 65 })
      expect(getBatchSizes(0)).toEqual({ batch1: 30, batch2: 30, total: 60 })
    })

    it('finds synchronized lab pairs for a section', () => {
      const subjects = new Map<string, Subject>([
        ['SUB-ARVR', { id: 'SUB-ARVR', code: '23AD1711', name: 'AR/VR Lab', deliveryType: 'LAB', theoryPeriods: 0, labPeriods: 3, category: 'PROFESSIONAL_CORE', semester: 'VII' }],
        ['SUB-IP', { id: 'SUB-IP', code: '23AD1712', name: 'IP Lab', deliveryType: 'LAB', theoryPeriods: 0, labPeriods: 3, category: 'PROFESSIONAL_CORE', semester: 'VII' }],
      ])
      const offerings: SectionSubject[] = [
        { id: 101, sectionId: 'Y4-A', subjectId: 'SUB-ARVR', theoryPeriods: 0, labPeriods: 3, labBlockLength: 3 },
        { id: 102, sectionId: 'Y4-A', subjectId: 'SUB-IP', theoryPeriods: 0, labPeriods: 3, labBlockLength: 3 },
      ]

      const pair = findSyncLabPairForSection('Y4-A', offerings, subjects)
      expect(pair).not.toBeNull()
      expect(pair?.arvrOffering.id).toBe(101)
      expect(pair?.ipOffering.id).toBe(102)
    })
  })

  describe('Requirements expansion', () => {
    it('creates coordinated Session A and Session B units with paired faculty and room choices', () => {
      const subjects = new Map<string, Subject>([
        ['SUB-ARVR', { id: 'SUB-ARVR', code: '23AD1711', name: 'AR/VR Lab', deliveryType: 'LAB', theoryPeriods: 0, labPeriods: 3, category: 'PROFESSIONAL_CORE', semester: 'VII' }],
        ['SUB-IP', { id: 'SUB-IP', code: '23AD1712', name: 'IP Lab', deliveryType: 'LAB', theoryPeriods: 0, labPeriods: 3, category: 'PROFESSIONAL_CORE', semester: 'VII' }],
      ])
      const sectionSubjects: SectionSubject[] = [
        { id: 101, sectionId: 'Y4-A', subjectId: 'SUB-ARVR', theoryPeriods: 0, labPeriods: 3, labBlockLength: 3 },
        { id: 102, sectionId: 'Y4-A', subjectId: 'SUB-IP', theoryPeriods: 0, labPeriods: 3, labBlockLength: 3 },
      ]
      const teachingAssignments: TeachingAssignment[] = [
        { id: 1, facultyId: 'FAC-ARVR', sectionSubjectId: 101, component: 'LAB', batch: null },
        { id: 2, facultyId: 'FAC-IP', sectionSubjectId: 102, component: 'LAB', batch: null },
      ]
      const faculty = new Map<string, Faculty>([
        ['FAC-ARVR', { id: 'FAC-ARVR', name: 'Dr. AR/VR', department: 'AIDS', maxWeeklyPeriods: 24, maxDailyPeriods: 6 }],
        ['FAC-IP', { id: 'FAC-IP', name: 'Dr. IP', department: 'AIDS', maxWeeklyPeriods: 24, maxDailyPeriods: 6 }],
      ])
      const labsBySubject = new Map<string, string[]>([
        ['SUB-ARVR', ['LAB-ARVR-ROOM']],
        ['SUB-IP', ['LAB-IP-ROOM']],
      ])
      const sections = new Map<string, Section>([
        ['Y4-A', { id: 'Y4-A', name: 'Year 4 Section A', semester: 'VII', studentCount: 64 }],
      ])

      const units = expandRequirements({
        sectionSubjects,
        subjects,
        teachingAssignments,
        faculty,
        labsBySubject,
        sections,
      })

      expect(units).toHaveLength(2)
      const unitA = units.find(u => u.syncLab?.session === 'A')
      const unitB = units.find(u => u.syncLab?.session === 'B')

      expect(unitA).toBeDefined()
      expect(unitB).toBeDefined()
      expect(unitA?.length).toBe(3)
      expect(unitB?.length).toBe(3)
      expect(unitA?.syncLab?.batch1Size).toBe(32)
      expect(unitA?.syncLab?.batch2Size).toBe(32)
      expect(unitA?.syncLab?.batch1SubjectId).toBe('SUB-ARVR')
      expect(unitA?.syncLab?.batch2SubjectId).toBe('SUB-IP')
      expect(unitB?.syncLab?.batch1SubjectId).toBe('SUB-IP')
      expect(unitB?.syncLab?.batch2SubjectId).toBe('SUB-ARVR')
    })
  })

  describe('Capacity and Batch Validation in Pre-Validate', () => {
    it('accepts lab room capacity when it accommodates batch size even if below total section strength', () => {
      const config = defaultScheduleConfig()
      const sections: Section[] = [{ id: 'Y4-A', name: 'Y4-A', semester: 'VII', studentCount: 60 }]
      const subjects: Subject[] = [
        { id: 'SUB-ARVR', code: '23AD1711', name: 'AR/VR Lab', deliveryType: 'LAB', theoryPeriods: 0, labPeriods: 3, category: 'PROFESSIONAL_CORE', semester: 'VII' },
        { id: 'SUB-IP', code: '23AD1712', name: 'IP Lab', deliveryType: 'LAB', theoryPeriods: 0, labPeriods: 3, category: 'PROFESSIONAL_CORE', semester: 'VII' },
      ]
      const sectionSubjects: SectionSubject[] = [
        { id: 101, sectionId: 'Y4-A', subjectId: 'SUB-ARVR', theoryPeriods: 0, labPeriods: 3, labBlockLength: 3 },
        { id: 102, sectionId: 'Y4-A', subjectId: 'SUB-IP', theoryPeriods: 0, labPeriods: 3, labBlockLength: 3 },
      ]
      const teachingAssignments: TeachingAssignment[] = [
        { id: 1, facultyId: 'FAC-1', sectionSubjectId: 101, component: 'LAB', batch: null },
        { id: 2, facultyId: 'FAC-2', sectionSubjectId: 102, component: 'LAB', batch: null },
      ]
      const faculty: Faculty[] = [
        { id: 'FAC-1', name: 'Faculty 1', department: 'AIDS', maxWeeklyPeriods: 24, maxDailyPeriods: 6 },
        { id: 'FAC-2', name: 'Faculty 2', department: 'AIDS', maxWeeklyPeriods: 24, maxDailyPeriods: 6 },
      ]
      const labs: Lab[] = [
        { id: 'LAB-1', name: 'LAB-1', capacity: 32 },
        { id: 'LAB-2', name: 'LAB-2', capacity: 32 },
      ]
      const labsBySubject = new Map<string, string[]>([
        ['SUB-ARVR', ['LAB-1']],
        ['SUB-IP', ['LAB-2']],
      ])

      const conflicts = preValidate({
        faculty,
        sections,
        subjects,
        sectionSubjects,
        teachingAssignments,
        unavailability: [],
        labs,
        config,
        labsBySubject,
      })

      const capacityConflicts = conflicts.filter(c => c.type === 'LAB_CONFLICT' && c.message.includes('seats'))
      expect(capacityConflicts).toHaveLength(0)
    })

    it('rejects lab room capacity when it is strictly below the required batch size', () => {
      const config = defaultScheduleConfig()
      const sections: Section[] = [{ id: 'Y4-A', name: 'Y4-A', semester: 'VII', studentCount: 60 }]
      const subjects: Subject[] = [
        { id: 'SUB-ARVR', code: '23AD1711', name: 'AR/VR Lab', deliveryType: 'LAB', theoryPeriods: 0, labPeriods: 3, category: 'PROFESSIONAL_CORE', semester: 'VII' },
      ]
      const sectionSubjects: SectionSubject[] = [
        { id: 101, sectionId: 'Y4-A', subjectId: 'SUB-ARVR', theoryPeriods: 0, labPeriods: 3, labBlockLength: 3 },
      ]
      const teachingAssignments: TeachingAssignment[] = [
        { id: 1, facultyId: 'FAC-1', sectionSubjectId: 101, component: 'LAB', batch: null },
      ]
      const faculty: Faculty[] = [
        { id: 'FAC-1', name: 'Faculty 1', department: 'AIDS', maxWeeklyPeriods: 24, maxDailyPeriods: 6 },
      ]
      const labs: Lab[] = [
        { id: 'LAB-1', name: 'LAB-1', capacity: 25 },
      ]
      const labsBySubject = new Map<string, string[]>([
        ['SUB-ARVR', ['LAB-1']],
      ])

      const conflicts = preValidate({
        faculty,
        sections,
        subjects,
        sectionSubjects,
        teachingAssignments,
        unavailability: [],
        labs,
        config,
        labsBySubject,
      })

      const capacityConflicts = conflicts.filter(c => c.type === 'LAB_CONFLICT' && c.message.includes('seats'))
      expect(capacityConflicts.length).toBeGreaterThan(0)
      expect(capacityConflicts[0].message).toContain('below section Y4-A batch size (30 students)')
    })
  })

  describe('Full Solver Pipeline & Independent Validator', () => {
    it('schedules synchronized AR/VR and IP labs across distinct 3-period blocks with zero conflicts', () => {
      const config = defaultScheduleConfig()
      const sections: Section[] = [
        { id: 'Y4-A', name: 'Year 4 Section A', semester: 'VII', studentCount: 60 },
      ]
      const subjects: Subject[] = [
        { id: 'SUB-ARVR', code: '23AD1711', name: 'AR/VR Lab', deliveryType: 'LAB', theoryPeriods: 0, labPeriods: 3, category: 'PROFESSIONAL_CORE', semester: 'VII' },
        { id: 'SUB-IP', code: '23AD1712', name: 'Mini Project Lab / AI III', deliveryType: 'LAB', theoryPeriods: 0, labPeriods: 3, category: 'PROFESSIONAL_CORE', semester: 'VII' },
        { id: 'SUB-T1', code: '23AD1701', name: 'Deep Learning', deliveryType: 'THEORY', theoryPeriods: 3, labPeriods: 0, category: 'PROFESSIONAL_CORE', semester: 'VII' },
      ]
      const sectionSubjects: SectionSubject[] = [
        { id: 101, sectionId: 'Y4-A', subjectId: 'SUB-ARVR', theoryPeriods: 0, labPeriods: 3, labBlockLength: 3 },
        { id: 102, sectionId: 'Y4-A', subjectId: 'SUB-IP', theoryPeriods: 0, labPeriods: 3, labBlockLength: 3 },
        { id: 103, sectionId: 'Y4-A', subjectId: 'SUB-T1', theoryPeriods: 3, labPeriods: 0, labBlockLength: 3 },
      ]
      const teachingAssignments: TeachingAssignment[] = [
        { id: 1, facultyId: 'FAC-ARVR', sectionSubjectId: 101, component: 'LAB', batch: null },
        { id: 2, facultyId: 'FAC-IP', sectionSubjectId: 102, component: 'LAB', batch: null },
        { id: 3, facultyId: 'FAC-TH', sectionSubjectId: 103, component: 'THEORY', batch: null },
      ]
      const faculty: Faculty[] = [
        { id: 'FAC-ARVR', name: 'Dr. AR/VR Specialist', department: 'AIDS', maxWeeklyPeriods: 24, maxDailyPeriods: 6 },
        { id: 'FAC-IP', name: 'Dr. IP Project Guide', department: 'AIDS', maxWeeklyPeriods: 24, maxDailyPeriods: 6 },
        { id: 'FAC-TH', name: 'Prof. Theory Teacher', department: 'AIDS', maxWeeklyPeriods: 24, maxDailyPeriods: 6 },
      ]
      const labs: Lab[] = [
        { id: 'LAB-ARVR', name: 'AR/VR Specialized Lab', capacity: 34 },
        { id: 'LAB-IP', name: 'Project / Innovation Lab', capacity: 34 },
      ]
      const labsBySubject = new Map<string, string[]>([
        ['SUB-ARVR', ['LAB-ARVR']],
        ['SUB-IP', ['LAB-IP']],
      ])

      const units = expandRequirements({
        sectionSubjects,
        subjects: new Map(subjects.map(s => [s.id, s])),
        teachingAssignments,
        faculty: new Map(faculty.map(f => [f.id, f])),
        labsBySubject,
        sections: new Map(sections.map(s => [s.id, s])),
      })

      const labCapacityById = new Map(labs.map(l => [l.id, l.capacity ?? 1]))
      const result = solve(
        units,
        faculty,
        [],
        config,
        labsBySubject,
        new Map(),
        labCapacityById
      )

      expect(result.unscheduled).toHaveLength(0)

      const assignments = result.assignments
      const arvrAssignments = assignments.filter(a => a.subjectId === 'SUB-ARVR')
      const ipAssignments = assignments.filter(a => a.subjectId === 'SUB-IP')

      // Exactly 2 assignments per lab subject (one for Batch 1, one for Batch 2)
      expect(arvrAssignments).toHaveLength(2)
      expect(ipAssignments).toHaveLength(2)

      const b1Arvr = arvrAssignments.find(a => a.batch === '1')!
      const b2Arvr = arvrAssignments.find(a => a.batch === '2')!
      const b1Ip = ipAssignments.find(a => a.batch === '1')!
      const b2Ip = ipAssignments.find(a => a.batch === '2')!

      expect(b1Arvr).toBeDefined()
      expect(b2Arvr).toBeDefined()
      expect(b1Ip).toBeDefined()
      expect(b2Ip).toBeDefined()

      // Continuous 3 periods each
      expect(b1Arvr.endPeriod - b1Arvr.startPeriod + 1).toBe(3)
      expect(b2Arvr.endPeriod - b2Arvr.startPeriod + 1).toBe(3)
      expect(b1Ip.endPeriod - b1Ip.startPeriod + 1).toBe(3)
      expect(b2Ip.endPeriod - b2Ip.startPeriod + 1).toBe(3)

      // Session A: Batch 1 AR/VR is exactly synchronized with Batch 2 IP
      expect(b1Arvr.day).toBe(b2Ip.day)
      expect(b1Arvr.startPeriod).toBe(b2Ip.startPeriod)
      expect(b1Arvr.endPeriod).toBe(b2Ip.endPeriod)

      // Session B: Batch 2 AR/VR is exactly synchronized with Batch 1 IP
      expect(b2Arvr.day).toBe(b1Ip.day)
      expect(b2Arvr.startPeriod).toBe(b1Ip.startPeriod)
      expect(b2Arvr.endPeriod).toBe(b1Ip.endPeriod)

      // Sessions A and B are at different times (different day or non-overlapping time)
      const sameSlot = b1Arvr.day === b2Arvr.day && b1Arvr.startPeriod === b2Arvr.startPeriod
      expect(sameSlot).toBe(false)

      // Faculty assignments match subject specialists
      expect(b1Arvr.facultyId).toBe('FAC-ARVR')
      expect(b2Arvr.facultyId).toBe('FAC-ARVR')
      expect(b1Ip.facultyId).toBe('FAC-IP')
      expect(b2Ip.facultyId).toBe('FAC-IP')

      // Lab room assignments match
      expect(b1Arvr.labId).toBe('LAB-ARVR')
      expect(b2Arvr.labId).toBe('LAB-ARVR')
      expect(b1Ip.labId).toBe('LAB-IP')
      expect(b2Ip.labId).toBe('LAB-IP')

      // Independent Validation passes with 0 conflicts
      const validationConflicts = independentValidate({
        assignments,
        sections,
        subjects,
        sectionSubjects,
        teachingAssignments,
        faculty,
        unavailability: [],
        labs,
        config,
        labsBySubject,
      })

      expect(validationConflicts).toHaveLength(0)
    })

    it('independent validator catches unsynchronized lab sessions for Semester 7', () => {
      const config = defaultScheduleConfig()
      const sections: Section[] = [
        { id: 'Y4-A', name: 'Year 4 Section A', semester: 'VII', studentCount: 60 },
      ]
      const subjects: Subject[] = [
        { id: 'SUB-ARVR', code: '23AD1711', name: 'AR/VR Lab', deliveryType: 'LAB', theoryPeriods: 0, labPeriods: 3, category: 'PROFESSIONAL_CORE', semester: 'VII' },
        { id: 'SUB-IP', code: '23AD1712', name: 'Mini Project Lab / AI III', deliveryType: 'LAB', theoryPeriods: 0, labPeriods: 3, category: 'PROFESSIONAL_CORE', semester: 'VII' },
      ]
      const sectionSubjects: SectionSubject[] = [
        { id: 101, sectionId: 'Y4-A', subjectId: 'SUB-ARVR', theoryPeriods: 0, labPeriods: 3, labBlockLength: 3 },
        { id: 102, sectionId: 'Y4-A', subjectId: 'SUB-IP', theoryPeriods: 0, labPeriods: 3, labBlockLength: 3 },
      ]
      const teachingAssignments: TeachingAssignment[] = [
        { id: 1, facultyId: 'FAC-ARVR', sectionSubjectId: 101, component: 'LAB', batch: null },
        { id: 2, facultyId: 'FAC-IP', sectionSubjectId: 102, component: 'LAB', batch: null },
      ]
      const faculty: Faculty[] = [
        { id: 'FAC-ARVR', name: 'Dr. AR/VR Specialist', department: 'AIDS', maxWeeklyPeriods: 24, maxDailyPeriods: 6 },
        { id: 'FAC-IP', name: 'Dr. IP Project Guide', department: 'AIDS', maxWeeklyPeriods: 24, maxDailyPeriods: 6 },
      ]
      const labs: Lab[] = [
        { id: 'LAB-ARVR', name: 'AR/VR Lab Room', capacity: 34 },
        { id: 'LAB-IP', name: 'IP Lab Room', capacity: 34 },
      ]
      const labsBySubject = new Map<string, string[]>([
        ['SUB-ARVR', ['LAB-ARVR']],
        ['SUB-IP', ['LAB-IP']],
      ])

      // Intentionally unsynchronized placements (Batch 1 AR/VR on Monday, Batch 2 IP on Tuesday)
      const invalidAssignments = [
        { id: 1, sectionId: 'Y4-A', subjectId: 'SUB-ARVR', courseId: 'SUB-ARVR', sectionSubjectId: 101, facultyId: 'FAC-ARVR', day: 'Monday', startPeriod: 1, endPeriod: 3, blockType: 'LAB' as const, batch: '1', labId: 'LAB-ARVR' },
        { id: 2, sectionId: 'Y4-A', subjectId: 'SUB-IP', courseId: 'SUB-IP', sectionSubjectId: 102, facultyId: 'FAC-IP', day: 'Tuesday', startPeriod: 1, endPeriod: 3, blockType: 'LAB' as const, batch: '2', labId: 'LAB-IP' },
        { id: 3, sectionId: 'Y4-A', subjectId: 'SUB-IP', courseId: 'SUB-IP', sectionSubjectId: 102, facultyId: 'FAC-IP', day: 'Wednesday', startPeriod: 1, endPeriod: 3, blockType: 'LAB' as const, batch: '1', labId: 'LAB-IP' },
        { id: 4, sectionId: 'Y4-A', subjectId: 'SUB-ARVR', courseId: 'SUB-ARVR', sectionSubjectId: 101, facultyId: 'FAC-ARVR', day: 'Wednesday', startPeriod: 1, endPeriod: 3, blockType: 'LAB' as const, batch: '2', labId: 'LAB-ARVR' },
      ]

      const conflicts = independentValidate({
        assignments: invalidAssignments,
        sections,
        subjects,
        sectionSubjects,
        teachingAssignments,
        faculty,
        unavailability: [],
        labs,
        config,
        labsBySubject,
      })

      const syncConflict = conflicts.find(c => c.message.includes('not synchronized'))
      expect(syncConflict).toBeDefined()
    })
  })
})
