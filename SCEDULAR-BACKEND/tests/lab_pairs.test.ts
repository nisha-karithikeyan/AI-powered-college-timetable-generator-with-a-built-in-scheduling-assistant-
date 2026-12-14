import { describe, it, expect } from 'vitest'
import { expandRequirements } from '../src/solver/expand.js'
import { solve } from '../src/solver/csp.js'
import { independentValidate } from '../src/solver/validator.js'
import { preValidate } from '../src/solver/preValidate.js'
import { defaultScheduleConfig } from '../src/utils/grid.js'
import { labPairIdFor, labPairMatchesForSection, labPairProblem, labPairSessions, validLabPairs } from '../src/utils/labPairs.js'
import type { Assignment, Faculty, Lab, LabPair, Section, SectionSubject, Subject, TeachingAssignment } from '../src/types.js'

const config = defaultScheduleConfig()

const cv: Subject = { id: 'SUB-CV', code: '23AD1998', name: 'Computer Vision Lab', deliveryType: 'LAB', theoryPeriods: 0, labPeriods: 3, category: 'PROFESSIONAL_CORE', semester: 'VII' }
const dl: Subject = { id: 'SUB-DL', code: '23AD1999', name: 'Deep Learning Lab', deliveryType: 'LAB', theoryPeriods: 0, labPeriods: 3, category: 'PROFESSIONAL_CORE', semester: 'VII' }
const section: Section = { id: 'Y4-A', name: 'Y4-A', semester: 'VII', studentCount: 60 }
const offerings: SectionSubject[] = [
  { id: 201, sectionId: 'Y4-A', subjectId: 'SUB-CV', theoryPeriods: 0, labPeriods: 3, labBlockLength: 3 },
  { id: 202, sectionId: 'Y4-A', subjectId: 'SUB-DL', theoryPeriods: 0, labPeriods: 3, labBlockLength: 3 },
]
const faculty: Faculty[] = [
  { id: 'FAC-CV', name: 'Computer Vision Teacher', department: 'AIDS', maxWeeklyPeriods: 24, maxDailyPeriods: 6 },
  { id: 'FAC-DL', name: 'Deep Learning Teacher', department: 'AIDS', maxWeeklyPeriods: 24, maxDailyPeriods: 6 },
]
const labs: Lab[] = [
  { id: 'LAB-CV', name: 'CV Lab', capacity: 30 },
  { id: 'LAB-DL', name: 'DL Lab', capacity: 30 },
]
const pair: LabPair = { id: labPairIdFor(cv.id, dl.id), subjectIds: [cv.id, dl.id], createdAt: '2026-01-01T00:00:00.000Z' }
const assignments: TeachingAssignment[] = [
  { id: 1, facultyId: 'FAC-CV', sectionSubjectId: 201, component: 'LAB', batch: null },
  { id: 2, facultyId: 'FAC-DL', sectionSubjectId: 202, component: 'LAB', batch: null },
]
const subjectById = new Map([cv, dl].map(s => [s.id, s]))
const labsBySubject = new Map([[cv.id, ['LAB-CV']], [dl.id, ['LAB-DL']]])
const sections = new Map([[section.id, section]])
const facultyById = new Map(faculty.map(f => [f.id, f]))

describe('Paired labs: two subjects, two batches, swap every block', () => {
  it('accepts two lab subjects of one semester with the same weekly lab load', () => {
    expect(labPairProblem(cv, dl, [], [])).toBeNull()
    expect(validLabPairs([pair], [cv, dl])).toHaveLength(1)
    const [match] = labPairMatchesForSection(section.id, offerings, subjectById, [pair])
    expect(match.a.subject.id).toBe('SUB-CV')
    expect(labPairSessions(match).map(s => s.session)).toEqual(['A', 'B'])
  })

  it('refuses different weekly lab loads, different semesters and a subject already in a rotation', () => {
    const shortDL = { ...dl, labPeriods: 2 }
    expect(labPairProblem(cv, shortDL, [])).toMatch(/same weekly lab load/)
    expect(labPairProblem(cv, { ...dl, semester: 'VI' }, [])).toMatch(/different semesters/)
    expect(labPairProblem(cv, dl, [pair])).toMatch(/already in a paired-lab rotation/)
    // an ordinary subject pair (e.g. a lab with its theory paper) does not block the rotation: only its teacher is fixed
    expect(labPairProblem(cv, dl, [])).toBeNull()
  })

  it('creates two synchronized units whose batches take different subjects', () => {
    const units = expandRequirements({
      sectionSubjects: offerings, subjects: subjectById, teachingAssignments: assignments, faculty: facultyById,
      labsBySubject, sections, labPairs: [pair],
    })
    const sync = units.filter(u => u.syncLab)
    expect(sync).toHaveLength(2)
    expect(sync.map(u => u.syncLab!.session)).toEqual(['A', 'B'])
    expect(sync[0].syncLab).toMatchObject({
      batch1SubjectId: 'SUB-CV', batch2SubjectId: 'SUB-DL', batch1FacultyIds: ['FAC-CV'], batch2FacultyIds: ['FAC-DL'], batch1Size: 30, batch2Size: 30,
      batch1LabIds: ['LAB-CV'], batch2LabIds: ['LAB-DL'],
    })
    expect(sync[1].syncLab).toMatchObject({ batch1SubjectId: 'SUB-DL', batch2SubjectId: 'SUB-CV' })
    expect(sync.every(u => u.length === 3)).toBe(true)
    // no ordinary lab units for the same offerings
    expect(units.filter(u => u.blockType === 'LAB' && !u.syncLab)).toHaveLength(0)
  })

  it('accepts a synchronized timetable and reports a batch that is not synchronized', () => {
    const good: Assignment[] = [
      { day: 'MON', startPeriod: 1, endPeriod: 3, sectionId: 'Y4-A', courseId: 'SUB-CV', subjectId: 'SUB-CV', sectionSubjectId: 201, facultyId: 'FAC-CV', blockType: 'LAB', batch: '1', labId: 'LAB-CV' },
      { day: 'MON', startPeriod: 1, endPeriod: 3, sectionId: 'Y4-A', courseId: 'SUB-DL', subjectId: 'SUB-DL', sectionSubjectId: 202, facultyId: 'FAC-DL', blockType: 'LAB', batch: '2', labId: 'LAB-DL' },
      { day: 'TUE', startPeriod: 1, endPeriod: 3, sectionId: 'Y4-A', courseId: 'SUB-DL', subjectId: 'SUB-DL', sectionSubjectId: 202, facultyId: 'FAC-DL', blockType: 'LAB', batch: '1', labId: 'LAB-DL' },
      { day: 'TUE', startPeriod: 1, endPeriod: 3, sectionId: 'Y4-A', courseId: 'SUB-CV', subjectId: 'SUB-CV', sectionSubjectId: 201, facultyId: 'FAC-CV', blockType: 'LAB', batch: '2', labId: 'LAB-CV' },
    ]
    const input = {
      sections: [section], subjects: [cv, dl], sectionSubjects: offerings, teachingAssignments: assignments,
      faculty, unavailability: [], labs, config, labsBySubject, labPairs: [pair],
    }
    const synced = independentValidate({ ...input, assignments: good })
    expect(synced.filter(c => c.message.includes('not synchronized'))).toHaveLength(0)

    const moved: Assignment[] = good.map(a => a.courseId === 'SUB-DL' && a.batch === '2' ? { ...a, day: 'MON', startPeriod: 4, endPeriod: 6 } : a)
    const broken = independentValidate({ ...input, assignments: moved })
    expect(broken.some(c => c.message.includes('not synchronized'))).toBe(true)
  })

  it('schedules the rotation and validates it with no conflicts', () => {
    const units = expandRequirements({
      sectionSubjects: offerings, subjects: subjectById, teachingAssignments: assignments, faculty: facultyById,
      labsBySubject, sections, labPairs: [pair],
    })
    const result = solve(
      units, faculty, [], config, labsBySubject, new Map(), new Map(labs.map(l => [l.id, l.capacity ?? 1])),
    )
    expect(result.unscheduled).toHaveLength(0)
    expect(result.assignments).toHaveLength(4)
    const conflicts = independentValidate({
      assignments: result.assignments, sections: [section], subjects: [cv, dl], sectionSubjects: offerings,
      teachingAssignments: assignments, faculty, unavailability: [], labs, config, labsBySubject, labPairs: [pair],
    })
    expect(conflicts).toHaveLength(0)
    // the two blocks are different: each batch gets both labs, and both teachers work in both blocks
    const block = (subjectId: string, batch: string) => {
      const a = result.assignments.find(x => x.subjectId === subjectId && x.batch === batch)!
      return `${a.day}:${a.startPeriod}-${a.endPeriod}`
    }
    expect(block('SUB-CV', '1')).toBe(block('SUB-DL', '2'))
    expect(block('SUB-DL', '1')).toBe(block('SUB-CV', '2'))
    expect(block('SUB-CV', '1')).not.toBe(block('SUB-DL', '1'))
  })

  it('pre-validates the two teachers, two rooms and the batch capacity', () => {
    const sameTeacher: TeachingAssignment[] = [
      { id: 1, facultyId: 'FAC-CV', sectionSubjectId: 201, component: 'LAB', batch: null },
      { id: 2, facultyId: 'FAC-CV', sectionSubjectId: 202, component: 'LAB', batch: null },
    ]
    const one = preValidate({
      faculty, sections: [section], subjects: [cv, dl], sectionSubjects: offerings, teachingAssignments: sameTeacher,
      unavailability: [], labs, config, labsBySubject, labsBySectionSubject: new Map([[`Y4-A::${dl.id}`, ['LAB-CV']]]), labPairs: [pair],
    })
    expect(one.some(c => c.message.includes('need TWO different teachers'))).toBe(true)
    expect(one.some(c => c.message.includes('need two different rooms'))).toBe(true)

    const smallLabs: Lab[] = [{ id: 'LAB-CV', name: 'CV Lab', capacity: 25 }, { id: 'LAB-DL', name: 'DL Lab', capacity: 30 }]
    const small = preValidate({
      faculty, sections: [section], subjects: [cv, dl], sectionSubjects: offerings, teachingAssignments: assignments,
      unavailability: [], labs: smallLabs, config, labsBySubject, labPairs: [pair],
    })
    expect(small.some(c => c.message.includes('below section Y4-A batch size (30 students)'))).toBe(true)
  })

  it('does not treat a configured pair as the built-in Semester VII AR/VR pair', () => {
    const [match] = labPairMatchesForSection(section.id, offerings, subjectById, [pair], false)
    expect(match.pair?.id).toBe(pair.id)
    expect(labPairMatchesForSection(section.id, offerings, subjectById, [], true)).toHaveLength(0)
  })
})
