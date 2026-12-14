import type { Faculty, LabPair, PinnedSlot, Section, SectionSubject, SchedulableUnit, Subject, TeachingAssignment } from '../types.js'
import { makeUnitSlots } from '../utils/fixedSlots.js'
import { effectiveTheoryBlock, splitTheory } from '../utils/theoryBlock.js'
import { isCorePaper } from '../utils/corePaper.js'
import { electiveCategoryOf } from '../utils/electiveBasket.js'
import { labPairBatchSizes, labPairMatchesForSection, labPairSessions } from '../utils/labPairs.js'
import { normLabBatch } from '../utils/sharedRoomSplit.js'

export interface CanonicalExpansionInput {
  sectionSubjects: SectionSubject[]
  subjects: Map<string, Subject>
  teachingAssignments: TeachingAssignment[]
  faculty: Map<string, Faculty>
  labsBySubject: Map<string, string[]>
  labsBySectionSubject?: Map<string, string[]>
  sections?: Map<string, Section>
  labSeatsById?: Map<string, number | null>
  /** `DAY:period` slots a section may use because its semester runs on fewer days (e.g. VIII = Mon + Tue). */
  allowedSlotsBySection?: Map<string, string[]>
  /** configured paired-lab rotations ("A ⇄ B", Settings → Syllabus); the built-in Semester VII pair still applies */
  labPairs?: LabPair[]
  pinnedSlots?: PinnedSlot[]
}

// Convert canonical academic requirements into atomic solver variables.
// Faculty assignments without a batch are alternatives: the solver chooses
// the teacher for each occurrence. Distinct LAB batches are parallel demand
// streams, so each declared batch receives the offering's lab requirement.
export function expandRequirements(input: CanonicalExpansionInput): SchedulableUnit[] {
  const byComponent = new Map<string, TeachingAssignment[]>()
  for (const ta of input.teachingAssignments) {
    const key = `${ta.sectionSubjectId}::${ta.component}`
    const arr = byComponent.get(key) ?? []
    arr.push(ta)
    byComponent.set(key, arr)
  }

  const units: SchedulableUnit[] = []
  // fixed periods come from the TEACHERS (intersection when several) and, for a semester such as VIII that runs on fewer
  // days, also from the semester. The unit may only use slots that satisfy both.
  const slotsFor = makeUnitSlots(input.faculty)
  const allowedFor = (ids: string[], sectionId: string) => {
    const teacher = slotsFor(ids)
    const semester = input.allowedSlotsBySection?.get(sectionId)
    if (!semester) return teacher ? { allowedSlots: teacher } : {}
    const dayCount = new Set(semester.map(k => k.split(':')[0])).size
    if (!teacher) return { allowedSlots: semester, allowedDayCount: dayCount }
    const set = new Set(semester)
    return { allowedSlots: teacher.filter(k => set.has(k)), allowedDayCount: dayCount }
  }

  // Paired labs: two LAB subjects of one semester share the two halves of a section, swapping batches each block.
  // (This also covers the built-in Semester VII AR/VR ⇄ IP rotation; see utils/labPairs.ts.)
  const syncOfferingsHandled = new Set<number>()
  const distinctSectionIds = [...new Set(input.sectionSubjects.map(ss => ss.sectionId))]

  for (const sectionId of distinctSectionIds) {
    const matches = labPairMatchesForSection(sectionId, input.sectionSubjects, input.subjects, input.labPairs ?? [])
    for (const match of matches) {
      const { a, b } = match
      syncOfferingsHandled.add(a.offering.id)
      syncOfferingsHandled.add(b.offering.id)

      const aLabAssignments = byComponent.get(`${a.offering.id}::LAB`) ?? []
      const bLabAssignments = byComponent.get(`${b.offering.id}::LAB`) ?? []

      const aFaculty = [...new Set(aLabAssignments.map(x => x.facultyId).filter(id => input.faculty.has(id)))]
      const bFaculty = [...new Set(bLabAssignments.map(x => x.facultyId).filter(id => input.faculty.has(id)))]

      const aSpecificLabs = input.labsBySectionSubject?.get(`${sectionId}::${a.subject.id}`) ?? []
      const aLabs = aSpecificLabs.length > 0 ? aSpecificLabs : (input.labsBySubject.get(a.subject.id) ?? [])
      const bSpecificLabs = input.labsBySectionSubject?.get(`${sectionId}::${b.subject.id}`) ?? []
      const bLabs = bSpecificLabs.length > 0 ? bSpecificLabs : (input.labsBySubject.get(b.subject.id) ?? [])

      const sec = input.sections?.get(sectionId)
      const { batch1, batch2 } = labPairBatchSizes(sec)

      // Both teachers must be free for the whole block (so neither can take another section then).
      const allFaculty = [...new Set([...aFaculty, ...bFaculty])]
      const syncAllowed = allowedFor(allFaculty, sectionId)

      for (const s of labPairSessions(match)) {
        const first = s.batch1 === 'a' ? a : b
        const second = s.batch1 === 'a' ? b : a
        const firstFaculty = s.batch1 === 'a' ? aFaculty : bFaculty
        const secondFaculty = s.batch1 === 'a' ? bFaculty : aFaculty
        const firstLabs = s.batch1 === 'a' ? aLabs : bLabs
        const secondLabs = s.batch1 === 'a' ? bLabs : aLabs

        units.push({
          unitId: `${sectionId}:${first.subject.id}:SYNC:${s.session}:0`,
          sectionId,
          courseId: first.subject.id,
          subjectId: first.subject.id,
          sectionSubjectId: first.offering.id,
          facultyIds: firstFaculty,
          blockType: 'LAB',
          length: s.length,
          labIds: firstLabs,
          ...syncAllowed,
          syncLab: {
            sectionId,
            session: s.session,
            batch1SubjectId: first.subject.id,
            batch1SectionSubjectId: first.offering.id,
            batch1FacultyIds: firstFaculty,
            batch1LabIds: firstLabs,
            batch1Size: batch1,
            batch2SubjectId: second.subject.id,
            batch2SectionSubjectId: second.offering.id,
            batch2FacultyIds: secondFaculty,
            batch2LabIds: secondLabs,
            batch2Size: batch2,
          },
        })
      }
    }
  }

  for (const offering of input.sectionSubjects) {
    const subject = input.subjects.get(offering.subjectId)
    if (!subject) continue
    const theoryAssignments = byComponent.get(`${offering.id}::THEORY`) ?? []
    const labAssignments = byComponent.get(`${offering.id}::LAB`) ?? []
    const theoryFaculty = [...new Set(theoryAssignments.map(a => a.facultyId).filter(id => input.faculty.has(id)))]
    const batches = [...new Set(labAssignments.map(a => a.batch).filter((b): b is string => !!b))]
    const labFacultyDefault = [...new Set(labAssignments.filter(a => !a.batch).flatMap(a => [a.facultyId, (a as any).partnerFacultyId].filter(Boolean) as string[]).filter(id => input.faculty.has(id)))]
    const labBatches = batches.length ? batches : [null]
    const labBlock = offering.labBlockLength ?? 3
    const specificLabs = input.labsBySectionSubject?.get(`${offering.sectionId}::${offering.subjectId}`) ?? []
    const labs = specificLabs.length > 0 ? specificLabs : (input.labsBySubject.get(offering.subjectId) ?? [])
    const theoryAllowed = allowedFor(theoryFaculty, offering.sectionId)

    // theory "periods in a row": blocks of that length, the remainder as single periods (5T with 2 in a row = 2 + 2 + 1)
    const theoryPieces = splitTheory(offering.theoryPeriods, effectiveTheoryBlock(subject, offering.theoryPeriods))
    const cat = String(subject.category ?? '').trim().toUpperCase()
    const isElective = cat.includes('ELECTIVE') || electiveCategoryOf(cat) !== null
    const isCore = isCorePaper(subject, offering.theoryPeriods)
    const isProject = subject.category === 'PROJECT' || subject.deliveryType === 'PROJECT' || (subject.name ?? '').toUpperCase().includes('PROJECT')
    theoryPieces.forEach((length, i) => {
      units.push({
        unitId: `${offering.sectionId}:${offering.subjectId}:THEORY:${i}`,
        sectionId: offering.sectionId,
        courseId: offering.subjectId,
        subjectId: offering.subjectId,
        sectionSubjectId: offering.id,
        facultyIds: theoryFaculty,
        blockType: 'THEORY',
        length,
        isCore,
        isElective,
        isProject,
        ...theoryAllowed,
      })
    })

    // Skip regular uncoordinated lab generation if already handled by synchronized pairs
    if (syncOfferingsHandled.has(offering.id)) {
      continue
    }

    for (const batch of labBatches) {
      const batchFaculty = batch
        ? [...new Set(labAssignments.filter(a => a.batch === batch).flatMap(a => [a.facultyId, (a as any).partnerFacultyId]).filter(id => id && input.faculty.has(id)))]
        : labFacultyDefault
      const facultyIds = batchFaculty.length ? batchFaculty : labFacultyDefault
      const labAllowed = allowedFor(facultyIds, offering.sectionId)

      const pinForBatch = input.pinnedSlots?.find(p =>
        p.sectionId === offering.sectionId &&
        p.subjectId === offering.subjectId &&
        p.blockType === 'LAB' &&
        (!batch || normLabBatch(p.batch) === normLabBatch(batch))
      )
      const effectiveLabs = pinForBatch?.labId ? [pinForBatch.labId] : labs

      for (let i = 0; i < offering.labPeriods / labBlock; i++) {
        units.push({
          unitId: `${offering.sectionId}:${offering.subjectId}:LAB:${batch ?? 'ALL'}:${i}`,
          sectionId: offering.sectionId,
          courseId: offering.subjectId,
          subjectId: offering.subjectId,
          sectionSubjectId: offering.id,
          facultyIds,
          blockType: 'LAB',
          length: labBlock,
          batch,
          labIds: effectiveLabs,
          ...labAllowed,
        })
      }
    }
  }
  return units
}
