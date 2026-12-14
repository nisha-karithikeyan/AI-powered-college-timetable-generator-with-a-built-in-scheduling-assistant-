import {
  getCurrentAcademicCycle,
  listSectionSubjects,
  listSections,
  listSubjects,
  setCurrentAcademicCycle,
  upsertSectionSubject,
} from '../db/repo.js'
import { saveLocalDb } from '../db/localDb.js'
import { semestersForCycle } from './academicCycle.js'
import { electiveCategoryOf } from './electiveBasket.js'
import { labBlockLength } from './grid.js'

export interface OfferingsRepair {
  /** Semester repaired, or null when every semester of the current cycle was repaired. */
  semester: string | null
  /** Sections whose active flag changed to match the current academic cycle. */
  sectionsActivated: number
  sectionsDeactivated: number
  /** Non-elective offerings created for active sections. */
  offeringsCreated: number
}

const key = (sectionId: string, subjectId: string) => `${sectionId}\u0000${subjectId}`

/**
 * Keep the section/offering data consistent with the academic cycle before a screen reads it.
 *
 * The syllabus is the source of truth for non-elective subjects: every subject of a semester is offered to every
 * active section of that semester. Older datasets (and sections created before the offerings were derived) can miss
 * those rows, which made the Assign Teachers board show only electives. This helper is idempotent and only fills gaps:
 *
 * - it first makes each section's `active` flag match the current cycle (the same rule setCurrentAcademicCycle uses);
 * - then it creates any missing offering for a NON-elective subject of the requested semester/cycle.
 *
 * Elective papers are deliberately untouched: their offerings come from the saved elective basket
 * (utils/electiveBasket.ts), so they must never be expanded to every section here.
 */
export async function ensureSemesterOfferings(semester?: string): Promise<OfferingsRepair> {
  const cycle = await getCurrentAcademicCycle()
  const allowed = new Set<string>(semestersForCycle(cycle))
  const before = await listSections()

  // 1. Section active flags must match the current cycle. setCurrentAcademicCycle applies that rule everywhere.
  const shouldBeActive = (s: { semester: string | null; active?: boolean }) =>
    !!s.semester && allowed.has(s.semester)
  const mismatched = before.some(s => s.semester ? (s.active !== false) !== shouldBeActive(s) : false)
  let sections = before
  if (mismatched) {
    await setCurrentAcademicCycle(cycle)
    sections = await listSections()
  }
  const activeBefore = new Set(before.filter(s => s.active !== false).map(s => s.id))
  const sectionsActivated = sections.filter(s => s.active !== false && !activeBefore.has(s.id)).length
  const sectionsDeactivated = sections.filter(s => s.active === false && activeBefore.has(s.id)).length

  // 2. Fill missing non-elective offerings for the requested semester(s).
  const targets = semester ? [semester] : [...allowed]
  const activeSections = sections.filter(s => s.active !== false && !!s.semester && targets.includes(s.semester))
  if (activeSections.length === 0) {
    return { semester: semester ?? null, sectionsActivated, sectionsDeactivated, offeringsCreated: 0 }
  }

  const [subjects, offerings] = await Promise.all([listSubjects(), listSectionSubjects()])
  const have = new Set(offerings.map(o => key(o.sectionId, o.subjectId)))
  let offeringsCreated = 0

  for (const subject of subjects) {
    if (!subject.semester || !targets.includes(subject.semester)) continue
    // Elective papers are group-specific: only the elective basket may create their offerings.
    if (electiveCategoryOf(subject.category)) continue

    const theoryPeriods = subject.theoryPeriods ?? 0
    const labPeriods = subject.labPeriods ?? 0
    const block = labBlockLength(labPeriods, subject.labBlock)
    for (const section of activeSections) {
      if (section.semester !== subject.semester) continue
      if (subject.year && section.year && section.year !== subject.year) continue
      if (have.has(key(section.id, subject.id))) continue
      await upsertSectionSubject({
        sectionId: section.id,
        subjectId: subject.id,
        theoryPeriods,
        labPeriods,
        labBlockLength: block,
      })
      have.add(key(section.id, subject.id))
      offeringsCreated++
    }
  }

  if (offeringsCreated > 0) saveLocalDb()
  return { semester: semester ?? null, sectionsActivated, sectionsDeactivated, offeringsCreated }
}
