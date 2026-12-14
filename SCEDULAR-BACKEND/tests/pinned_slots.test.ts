import { describe, it, expect, beforeEach } from 'vitest'
import type { Section, SectionSubject, Subject, TeachingAssignment } from '../src/types.js'
import { getLocalDb, resetWorkflowState } from '../src/db/localDb.js'
import { listPinnedSlots, setPinnedSlots, clearPinnedSlots } from '../src/db/repo.js'
import { validatePinned, commitPinned } from '../src/import/bulkImport.js'
import { generateTimetable } from '../src/solver/pipeline.js'

describe('Pinned Slots for Sections', () => {
  beforeEach(() => {
    resetWorkflowState()
  })

  it('can save, list, and clear pinned slots for a section', async () => {
    const sectionId = 'S1'
    const initial = await listPinnedSlots()
    expect(initial.filter(p => p.sectionId === sectionId)).toHaveLength(0)

    const saved = await setPinnedSlots(sectionId, [
      {
        sectionId,
        subjectId: 'SUB-A',
        day: 'MON',
        startPeriod: 1,
        endPeriod: 1,
        blockType: 'THEORY',
      },
    ])

    expect(saved).toHaveLength(1)
    expect(saved[0].id).toBeGreaterThan(0)
    expect(saved[0].day).toBe('MON')
    expect(saved[0].startPeriod).toBe(1)

    const list = await listPinnedSlots()
    expect(list.filter(p => p.sectionId === sectionId)).toHaveLength(1)

    await clearPinnedSlots(sectionId)
    const afterClear = await listPinnedSlots()
    expect(afterClear.filter(p => p.sectionId === sectionId)).toHaveLength(0)
  })

  it('honours a pinned theory period and places it exactly as pinned', async () => {
    const db = getLocalDb()
    const teacher = db.faculty[0]

    const testSections: Section[] = [
      { id: 'SEC-1', name: 'SEC-1', year: 'Year 2', semester: 'III', active: true },
    ]
    const testSubjects: Subject[] = [
      { id: 'SUB-MATH', code: 'MATH101', name: 'Mathematics', deliveryType: 'THEORY', category: 'CORE', theoryPeriods: 3, labPeriods: 0 },
    ]
    db.subjects = [...db.subjects.filter(s => s.id !== 'SUB-MATH'), ...testSubjects]

    const testSS: SectionSubject[] = [
      { id: 9901, sectionId: 'SEC-1', subjectId: 'SUB-MATH', theoryPeriods: 3, labPeriods: 0, labBlockLength: null },
    ]
    const testTA: TeachingAssignment[] = [
      { id: 9901, sectionSubjectId: 9901, facultyId: teacher.id, component: 'THEORY', batch: null },
    ]

    // Pin SUB-MATH to MON period 2
    await setPinnedSlots('SEC-1', [
      {
        sectionId: 'SEC-1',
        subjectId: 'SUB-MATH',
        day: 'MON',
        startPeriod: 2,
        endPeriod: 2,
        blockType: 'THEORY',
      },
    ])

    const result = await generateTimetable({
      scope: { year: 'Year 2', semester: 'III' },
      overrideSections: testSections,
      overrideSectionSubjects: testSS,
      overrideTeachingAssignments: testTA,
    })

    expect(result.status, JSON.stringify(result.conflicts)).toBe('GREEN')
    const pinnedMatch = result.assignments.find(
      a => a.sectionId === 'SEC-1' &&
           a.day === 'MON' &&
           a.startPeriod === 2 &&
           (a.courseId === 'SUB-MATH' || a.subjectId === 'SUB-MATH')
    )
    expect(pinnedMatch).toBeDefined()
    expect(pinnedMatch?.blockType).toBe('THEORY')
    expect(pinnedMatch?.facultyId).toBe(teacher.id)

    // Total assignments for this 3-period theory subject must be exactly 3
    const allMathAssignments = result.assignments.filter(a => a.sectionId === 'SEC-1' && (a.courseId === 'SUB-MATH' || a.subjectId === 'SUB-MATH'))
    const totalPeriods = allMathAssignments.reduce((sum, a) => sum + (a.endPeriod - a.startPeriod + 1), 0)
    expect(totalPeriods).toBe(3)
  })

  it('honours a pinned lab block spanning 3 periods with specified room', async () => {
    const db = getLocalDb()
    const teacher = db.faculty[0]
    const lab = db.labs[0]

    const testSections: Section[] = [
      { id: 'SEC-LAB-1', name: 'SEC-LAB-1', year: 'Year 2', semester: 'III', active: true },
    ]
    const testSubjects: Subject[] = [
      { id: 'SUB-CSLAB', code: 'CS102', name: 'Computer Lab', deliveryType: 'LAB', category: 'LAB_ONLY', theoryPeriods: 0, labPeriods: 3 },
    ]
    db.subjects = [...db.subjects.filter(s => s.id !== 'SUB-CSLAB'), ...testSubjects]
    db.labMappings = [...db.labMappings, { labId: lab.id, subjectId: 'SUB-CSLAB', sectionId: 'SEC-LAB-1' }]

    const testSS: SectionSubject[] = [
      { id: 9902, sectionId: 'SEC-LAB-1', subjectId: 'SUB-CSLAB', theoryPeriods: 0, labPeriods: 3, labBlockLength: 3 },
    ]
    const testTA: TeachingAssignment[] = [
      { id: 9902, sectionSubjectId: 9902, facultyId: teacher.id, component: 'LAB', batch: null },
    ]

    // Pin lab block to TUE periods 1-3
    await setPinnedSlots('SEC-LAB-1', [
      {
        sectionId: 'SEC-LAB-1',
        subjectId: 'SUB-CSLAB',
        day: 'TUE',
        startPeriod: 1,
        endPeriod: 3,
        blockType: 'LAB',
        labId: lab.id,
      },
    ])

    const result = await generateTimetable({
      scope: { year: 'Year 2', semester: 'III' },
      overrideSections: testSections,
      overrideSectionSubjects: testSS,
      overrideTeachingAssignments: testTA,
    })

    expect(result.status, JSON.stringify(result.conflicts)).toBe('GREEN')
    const labMatch = result.assignments.find(
      a => a.sectionId === 'SEC-LAB-1' &&
           a.day === 'TUE' &&
           a.startPeriod === 1 &&
           a.endPeriod === 3 &&
           (a.courseId === 'SUB-CSLAB' || a.subjectId === 'SUB-CSLAB')
    )
    expect(labMatch).toBeDefined()
    expect(labMatch?.blockType).toBe('LAB')
    expect(labMatch?.labId).toBe(lab.id)
  })

  it('splits 4L into 2L + 2L, honors one pinned 2L block, and schedules the remaining 2L block cleanly', async () => {
    const db = getLocalDb()
    const teacher = db.faculty[0]
    const lab = db.labs[0]

    const testSections: Section[] = [
      { id: 'SEC-4L', name: 'SEC-4L', year: 'Year 3', semester: 'V', active: true },
    ]
    const testSubjects: Subject[] = [
      { id: 'SUB-4L', code: 'AD4L', name: 'Split Four Period Lab', deliveryType: 'LAB', category: 'LAB_ONLY', theoryPeriods: 0, labPeriods: 4, labBlock: 2 },
    ]
    db.subjects = [...db.subjects.filter(s => s.id !== 'SUB-4L'), ...testSubjects]
    db.labMappings = [...db.labMappings, { labId: lab.id, subjectId: 'SUB-4L', sectionId: 'SEC-4L' }]

    const testSS: SectionSubject[] = [
      { id: 9903, sectionId: 'SEC-4L', subjectId: 'SUB-4L', theoryPeriods: 0, labPeriods: 4, labBlockLength: 2 },
    ]
    const testTA: TeachingAssignment[] = [
      { id: 9903, sectionSubjectId: 9903, facultyId: teacher.id, component: 'LAB', batch: null },
    ]

    await setPinnedSlots('SEC-4L', [
      {
        sectionId: 'SEC-4L',
        subjectId: 'SUB-4L',
        day: 'MON',
        startPeriod: 1,
        endPeriod: 2,
        blockType: 'LAB',
        labId: lab.id,
      },
    ])

    const result = await generateTimetable({
      scope: { year: 'Year 3', semester: 'V' },
      overrideSections: testSections,
      overrideSectionSubjects: testSS,
      overrideTeachingAssignments: testTA,
    })

    expect(result.status, JSON.stringify(result.conflicts)).toBe('GREEN')
    const blocks = result.assignments.filter(a => a.sectionId === 'SEC-4L' && (a.subjectId === 'SUB-4L' || a.courseId === 'SUB-4L'))
    expect(blocks).toHaveLength(2)
    expect(blocks.every(b => b.endPeriod - b.startPeriod + 1 === 2)).toBe(true)
    expect(blocks.some(b => b.day === 'MON' && b.startPeriod === 1 && b.endPeriod === 2 && b.labId === lab.id)).toBe(true)
  })

  it('honors pinned Batch 1 + Batch 2 paired labs (2L ⇄ 2L) and schedules the swapped session cleanly', async () => {
    const db = getLocalDb()
    const [t1, t2] = db.faculty
    const [lab1, lab2] = db.labs

    const testSections: Section[] = [
      { id: 'SEC-PAIR', name: 'SEC-PAIR', year: 'Year 3', semester: 'V', active: true },
    ]
    const testSubjects: Subject[] = [
      { id: 'SUB-CV-T', code: 'CVT1', name: 'CV Test', year: 'Year 3', semester: 'V', deliveryType: 'LAB', category: 'LAB_ONLY', theoryPeriods: 0, labPeriods: 2, labBlock: 2 },
      { id: 'SUB-AIR-T', code: 'AIRT1', name: 'AIR Test', year: 'Year 3', semester: 'V', deliveryType: 'LAB', category: 'LAB_ONLY', theoryPeriods: 0, labPeriods: 2, labBlock: 2 },
    ]
    db.subjects = [...db.subjects.filter(s => s.id !== 'SUB-CV-T' && s.id !== 'SUB-AIR-T'), ...testSubjects]
    db.labMappings = [
      ...db.labMappings,
      { labId: lab1.id, subjectId: 'SUB-CV-T', sectionId: 'SEC-PAIR' },
      { labId: lab2.id, subjectId: 'SUB-AIR-T', sectionId: 'SEC-PAIR' },
    ]
    db.labPairs = [
      ...db.labPairs.filter(p => !p.subjectIds.includes('SUB-CV-T')),
      { id: 'PAIR-CV-AIR-T', subjectIds: ['SUB-CV-T', 'SUB-AIR-T'], createdAt: new Date().toISOString() },
    ]

    const testSS: SectionSubject[] = [
      { id: 9904, sectionId: 'SEC-PAIR', subjectId: 'SUB-CV-T', theoryPeriods: 0, labPeriods: 2, labBlockLength: 2 },
      { id: 9905, sectionId: 'SEC-PAIR', subjectId: 'SUB-AIR-T', theoryPeriods: 0, labPeriods: 2, labBlockLength: 2 },
    ]
    const testTA: TeachingAssignment[] = [
      { id: 9904, sectionSubjectId: 9904, facultyId: t1.id, component: 'LAB', batch: null },
      { id: 9905, sectionSubjectId: 9905, facultyId: t2.id, component: 'LAB', batch: null },
    ]

    // Pin Session A: TUE P4-5 has Batch 1 CV + Batch 2 AIR simultaneously
    await setPinnedSlots('SEC-PAIR', [
      { sectionId: 'SEC-PAIR', subjectId: 'SUB-CV-T', day: 'TUE', startPeriod: 4, endPeriod: 5, blockType: 'LAB', batch: '1', labId: lab1.id },
      { sectionId: 'SEC-PAIR', subjectId: 'SUB-AIR-T', day: 'TUE', startPeriod: 4, endPeriod: 5, blockType: 'LAB', batch: '2', labId: lab2.id },
    ])

    const result = await generateTimetable({
      scope: { year: 'Year 3', semester: 'V' },
      overrideSections: testSections,
      overrideSectionSubjects: testSS,
      overrideTeachingAssignments: testTA,
    })

    expect(result.status, JSON.stringify(result.conflicts)).toBe('GREEN')
    const cvRows = result.assignments.filter(a => a.sectionId === 'SEC-PAIR' && (a.subjectId === 'SUB-CV-T' || a.courseId === 'SUB-CV-T'))
    const airRows = result.assignments.filter(a => a.sectionId === 'SEC-PAIR' && (a.subjectId === 'SUB-AIR-T' || a.courseId === 'SUB-AIR-T'))
    expect(cvRows).toHaveLength(2)   // B1 + B2
    expect(airRows).toHaveLength(2)  // B1 + B2
    expect(cvRows.some(a => a.day === 'TUE' && a.startPeriod === 4 && a.endPeriod === 5 && a.batch === '1' && a.labId === lab1.id)).toBe(true)
    expect(airRows.some(a => a.day === 'TUE' && a.startPeriod === 4 && a.endPeriod === 5 && a.batch === '2' && a.labId === lab2.id)).toBe(true)
    // Swapped session (B1 AIR + B2 CV) placed synchronously at another 2-period slot
    const swapAir = airRows.find(a => a.batch === '1')!
    const swapCv = cvRows.find(a => a.batch === '2')!
    expect(swapAir.day).toBe(swapCv.day)
    expect(swapAir.startPeriod).toBe(swapCv.startPeriod)
    expect(swapAir.endPeriod - swapAir.startPeriod + 1).toBe(2)
    expect(swapAir.day !== 'TUE' || swapAir.startPeriod !== 4).toBe(true)
  })

  it('allows pinned 2L lab blocks across Tea Break (P3-P4) and Lunch Break (P5-P6)', async () => {
    const db = getLocalDb()
    const [t1] = db.faculty
    const [lab1] = db.labs

    const testSections: Section[] = [
      { id: 'SEC-BRK-L', name: 'SEC-BRK-L', year: 'Year 3', semester: 'V', active: true },
    ]
    const testSubjects: Subject[] = [
      { id: 'SUB-BRK-L', code: 'ADBL1', name: 'Break Crossing Lab', deliveryType: 'LAB', category: 'LAB_ONLY', theoryPeriods: 0, labPeriods: 4, labBlock: 2 },
    ]
    db.subjects = [...db.subjects.filter(s => s.id !== 'SUB-BRK-L'), ...testSubjects]
    db.labMappings = [...db.labMappings, { labId: lab1.id, subjectId: 'SUB-BRK-L', sectionId: 'SEC-BRK-L' }]

    const testSS: SectionSubject[] = [
      { id: 9906, sectionId: 'SEC-BRK-L', subjectId: 'SUB-BRK-L', theoryPeriods: 0, labPeriods: 4, labBlockLength: 2 },
    ]
    const testTA: TeachingAssignment[] = [
      { id: 9906, sectionSubjectId: 9906, facultyId: t1.id, component: 'LAB', batch: null },
    ]

    await setPinnedSlots('SEC-BRK-L', [
      { sectionId: 'SEC-BRK-L', subjectId: 'SUB-BRK-L', day: 'MON', startPeriod: 3, endPeriod: 4, blockType: 'LAB', labId: lab1.id },
      { sectionId: 'SEC-BRK-L', subjectId: 'SUB-BRK-L', day: 'TUE', startPeriod: 5, endPeriod: 6, blockType: 'LAB', labId: lab1.id },
    ])

    const result = await generateTimetable({
      scope: { year: 'Year 3', semester: 'V' },
      overrideSections: testSections,
      overrideSectionSubjects: testSS,
      overrideTeachingAssignments: testTA,
    })

    expect(result.status, JSON.stringify(result.conflicts)).toBe('GREEN')
    const blocks = result.assignments.filter(a => a.sectionId === 'SEC-BRK-L' && (a.subjectId === 'SUB-BRK-L' || a.courseId === 'SUB-BRK-L'))
    expect(blocks).toHaveLength(2)
    expect(blocks.some(b => b.day === 'MON' && b.startPeriod === 3 && b.endPeriod === 4 && b.labId === lab1.id)).toBe(true)
    expect(blocks.some(b => b.day === 'TUE' && b.startPeriod === 5 && b.endPeriod === 6 && b.labId === lab1.id)).toBe(true)
  })

  it('allows pinned paired 2L labs across Tea Break (P3-P4) and schedules swapped session cleanly', async () => {
    const db = getLocalDb()
    const [t1, t2] = db.faculty
    const [lab1, lab2] = db.labs

    const testSections: Section[] = [
      { id: 'SEC-PAIR-BRK', name: 'SEC-PAIR-BRK', year: 'Year 3', semester: 'V', active: true },
    ]
    const testSubjects: Subject[] = [
      { id: 'SUB-CV-B', code: 'CVB1', name: 'CV Break Test', year: 'Year 3', semester: 'V', deliveryType: 'LAB', category: 'LAB_ONLY', theoryPeriods: 0, labPeriods: 2, labBlock: 2 },
      { id: 'SUB-AIR-B', code: 'AIRB1', name: 'AIR Break Test', year: 'Year 3', semester: 'V', deliveryType: 'LAB', category: 'LAB_ONLY', theoryPeriods: 0, labPeriods: 2, labBlock: 2 },
    ]
    db.subjects = [...db.subjects.filter(s => s.id !== 'SUB-CV-B' && s.id !== 'SUB-AIR-B'), ...testSubjects]
    db.labMappings = [
      ...db.labMappings,
      { labId: lab1.id, subjectId: 'SUB-CV-B', sectionId: 'SEC-PAIR-BRK' },
      { labId: lab2.id, subjectId: 'SUB-AIR-B', sectionId: 'SEC-PAIR-BRK' },
    ]
    db.labPairs = [
      ...db.labPairs.filter(p => !p.subjectIds.includes('SUB-CV-B')),
      { id: 'PAIR-CV-AIR-B', subjectIds: ['SUB-CV-B', 'SUB-AIR-B'], createdAt: new Date().toISOString() },
    ]

    const testSS: SectionSubject[] = [
      { id: 9907, sectionId: 'SEC-PAIR-BRK', subjectId: 'SUB-CV-B', theoryPeriods: 0, labPeriods: 2, labBlockLength: 2 },
      { id: 9908, sectionId: 'SEC-PAIR-BRK', subjectId: 'SUB-AIR-B', theoryPeriods: 0, labPeriods: 2, labBlockLength: 2 },
    ]
    const testTA: TeachingAssignment[] = [
      { id: 9907, sectionSubjectId: 9907, facultyId: t1.id, component: 'LAB', batch: null },
      { id: 9908, sectionSubjectId: 9908, facultyId: t2.id, component: 'LAB', batch: null },
    ]

    await setPinnedSlots('SEC-PAIR-BRK', [
      { sectionId: 'SEC-PAIR-BRK', subjectId: 'SUB-CV-B', day: 'MON', startPeriod: 3, endPeriod: 4, blockType: 'LAB', batch: '1', labId: lab1.id },
      { sectionId: 'SEC-PAIR-BRK', subjectId: 'SUB-AIR-B', day: 'MON', startPeriod: 3, endPeriod: 4, blockType: 'LAB', batch: '2', labId: lab2.id },
    ])

    const result = await generateTimetable({
      scope: { year: 'Year 3', semester: 'V' },
      overrideSections: testSections,
      overrideSectionSubjects: testSS,
      overrideTeachingAssignments: testTA,
    })

    expect(result.status, JSON.stringify(result.conflicts)).toBe('GREEN')
    const cvRows = result.assignments.filter(a => a.sectionId === 'SEC-PAIR-BRK' && (a.subjectId === 'SUB-CV-B' || a.courseId === 'SUB-CV-B'))
    expect(cvRows.some(a => a.day === 'MON' && a.startPeriod === 3 && a.endPeriod === 4 && a.batch === '1')).toBe(true)
  })

  it('pins 2T Soft Skills as a continuous THEORY block (without a lab room) even across Tea Break and even with theoryBlock=1', async () => {
    const db = getLocalDb()
    const [t1] = db.faculty
    db.electiveBaskets = []

    const testSections: Section[] = [
      { id: 'SEC-SS-BRK', name: 'SEC-SS-BRK', year: 'Year 2', semester: 'IV', active: true },
    ]
    const testSubjects: Subject[] = [
      // Deliberately keep theoryBlock unset (defaults to 1) to ensure pinned 2-period THEORY block still consumes 2 units cleanly
      { id: 'SUB-SS-T', code: 'HS2T', name: 'Soft Skills Test', deliveryType: 'THEORY', category: 'ADDITIONAL', theoryPeriods: 2, labPeriods: 0 },
    ]
    db.subjects = [...db.subjects.filter(s => s.id !== 'SUB-SS-T'), ...testSubjects]

    const testSS: SectionSubject[] = [
      { id: 9909, sectionId: 'SEC-SS-BRK', subjectId: 'SUB-SS-T', theoryPeriods: 2, labPeriods: 0 },
    ]
    const testTA: TeachingAssignment[] = [
      { id: 9909, sectionSubjectId: 9909, facultyId: t1.id, component: 'THEORY', batch: null },
    ]

    await setPinnedSlots('SEC-SS-BRK', [
      { sectionId: 'SEC-SS-BRK', subjectId: 'SUB-SS-T', day: 'MON', startPeriod: 3, endPeriod: 4, blockType: 'THEORY', labId: null },
    ])

    const result = await generateTimetable({
      scope: { year: 'Year 2', semester: 'IV' },
      overrideSections: testSections,
      overrideSectionSubjects: testSS,
      overrideTeachingAssignments: testTA,
    })

    expect(result.status, JSON.stringify(result.conflicts)).toBe('GREEN')
    const ssRows = result.assignments.filter(a => a.sectionId === 'SEC-SS-BRK' && (a.subjectId === 'SUB-SS-T' || a.courseId === 'SUB-SS-T'))
    expect(ssRows).toHaveLength(1)
    expect(ssRows[0].blockType).toBe('THEORY')
    expect(ssRows[0].labId ?? null).toBeNull()
    expect(ssRows[0].day).toBe('MON')
    expect(ssRows[0].startPeriod).toBe(3)
    expect(ssRows[0].endPeriod).toBe(4)
  })

  it('Excel pinned import allows break-crossing ranges and defaults 2T+0L multi-period subjects to THEORY without a lab room', async () => {
    const db = getLocalDb()
    const lab = db.labs[0]
    db.sections = [
      ...db.sections.filter(s => s.id !== 'SEC-XLS-1'),
      { id: 'SEC-XLS-1', name: 'X1', year: 'Year 2', semester: 'IV', active: true },
    ]
    db.subjects = [
      ...db.subjects.filter(s => s.id !== 'SUB-XLS-2T' && s.id !== 'SUB-XLS-2L'),
      { id: 'SUB-XLS-2T', code: 'XLS2T', name: 'Career Skills X', year: 'Year 2', semester: 'IV', deliveryType: 'THEORY', category: 'ADDITIONAL', theoryPeriods: 2, labPeriods: 0 },
      { id: 'SUB-XLS-2L', code: 'XLS2L', name: 'Robotics Lab X', year: 'Year 2', semester: 'IV', deliveryType: 'LAB', category: 'LAB_ONLY', theoryPeriods: 0, labPeriods: 4, labBlock: 2 },
    ]

    const checked = await validatePinned([
      {
        row: 2,
        values: { semester: 'IV', section: 'X1', subject: 'XLS2T', day: 'MON', period: 'P3-P4', type: '', labRoom: '', batch: '' },
      },
      {
        row: 3,
        values: { semester: 'IV', section: 'X1', subject: 'XLS2L', day: 'TUE', period: 'P5-P6', type: '', labRoom: lab.id, batch: '' },
      },
    ])

    expect(checked).toHaveLength(2)
    expect(checked.flatMap(c => c.issues.filter(i => i.level === 'error'))).toHaveLength(0)
    expect(checked[0].values.type).toBe('THEORY')
    expect(checked[1].values.type).toBe('LAB')

    const commitRes = await commitPinned(checked)
    expect(commitRes.created).toBe(2)

    const saved = (await listPinnedSlots()).filter(p => p.sectionId === 'SEC-XLS-1')
    expect(saved).toHaveLength(2)
    const ssPin = saved.find(p => p.subjectId === 'SUB-XLS-2T')!
    expect(ssPin.blockType).toBe('THEORY')
    expect(ssPin.labId ?? null).toBeNull()
    expect(ssPin.startPeriod).toBe(3)
    expect(ssPin.endPeriod).toBe(4)

    const labPin = saved.find(p => p.subjectId === 'SUB-XLS-2L')!
    expect(labPin.blockType).toBe('LAB')
    expect(labPin.startPeriod).toBe(5)
    expect(labPin.endPeriod).toBe(6)
    expect(labPin.labId).toBe(lab.id)
  })

  it('supports shared-room split pins (Batch 1 + Batch 2 of the same subject in two rooms under one teacher)', async () => {
    const db = getLocalDb()
    const [t1] = db.faculty
    const [lab1, lab2] = db.labs

    const testSections: Section[] = [
      { id: 'SEC-SPLIT-1', name: 'SEC-SPLIT-1', year: 'Year 2', semester: 'IV', active: true },
    ]
    const testSubjects: Subject[] = [
      { id: 'SUB-TSP-SPLIT', code: 'TSPS1', name: 'TSP III Split Test', year: 'Year 2', semester: 'IV', deliveryType: 'LAB', category: 'LAB_ONLY', theoryPeriods: 0, labPeriods: 2, labBlock: 2 },
    ]
    db.subjects = [...db.subjects.filter(s => s.id !== 'SUB-TSP-SPLIT'), ...testSubjects]
    db.labMappings = [
      ...db.labMappings,
      { labId: lab1.id, subjectId: 'SUB-TSP-SPLIT', sectionId: 'SEC-SPLIT-1' },
      { labId: lab2.id, subjectId: 'SUB-TSP-SPLIT', sectionId: 'SEC-SPLIT-1' },
    ]

    const testSS: SectionSubject[] = [
      { id: 9910, sectionId: 'SEC-SPLIT-1', subjectId: 'SUB-TSP-SPLIT', theoryPeriods: 0, labPeriods: 2, labBlockLength: 2 },
    ]
    const testTA: TeachingAssignment[] = [
      { id: 9910, sectionSubjectId: 9910, facultyId: t1.id, component: 'LAB', batch: null },
    ]

    // First verify pinning ONLY Batch 1 without Batch 2 fails cleanly
    await setPinnedSlots('SEC-SPLIT-1', [
      { sectionId: 'SEC-SPLIT-1', subjectId: 'SUB-TSP-SPLIT', day: 'MON', startPeriod: 4, endPeriod: 5, blockType: 'LAB', batch: '1', labId: lab1.id },
    ])
    const incomplete = await generateTimetable({
      scope: { year: 'Year 2', semester: 'IV' },
      overrideSections: testSections,
      overrideSectionSubjects: testSS,
      overrideTeachingAssignments: testTA,
    })
    expect(incomplete.conflicts.some(c => c.type === 'INVALID_INPUT')).toBe(true)

    // Pin BOTH Batch 1 in lab1 and Batch 2 in lab2 simultaneously with the same faculty
    await setPinnedSlots('SEC-SPLIT-1', [
      { sectionId: 'SEC-SPLIT-1', subjectId: 'SUB-TSP-SPLIT', day: 'MON', startPeriod: 4, endPeriod: 5, blockType: 'LAB', batch: '1', labId: lab1.id },
      { sectionId: 'SEC-SPLIT-1', subjectId: 'SUB-TSP-SPLIT', day: 'MON', startPeriod: 4, endPeriod: 5, blockType: 'LAB', batch: '2', labId: lab2.id },
    ])

    const result = await generateTimetable({
      scope: { year: 'Year 2', semester: 'IV' },
      overrideSections: testSections,
      overrideSectionSubjects: testSS,
      overrideTeachingAssignments: testTA,
    })

    expect(result.status, JSON.stringify(result.conflicts)).toBe('GREEN')
    const rows = result.assignments.filter(a => a.sectionId === 'SEC-SPLIT-1' && (a.subjectId === 'SUB-TSP-SPLIT' || a.courseId === 'SUB-TSP-SPLIT'))
    expect(rows).toHaveLength(2)
    expect(rows.some(r => r.batch === '1' && r.labId === lab1.id && r.facultyId === t1.id)).toBe(true)
    expect(rows.some(r => r.batch === '2' && r.labId === lab2.id && r.facultyId === t1.id)).toBe(true)
  })
})
