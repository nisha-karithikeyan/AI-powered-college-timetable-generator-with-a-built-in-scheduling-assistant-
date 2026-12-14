/**
 * Pre-generation preflight: the same validation the solver runs, exposed as a fast check the Generate screen and the
 * generation routes can call BEFORE a run is created. A blocked preflight returns the actionable conflicts and the
 * non-blocking warnings (zero-slack teachers, Library that will not fit) instead of a RED run with 0 placements.
 */
import type { Conflict, ElectiveBasket } from '../types.js'
import {
  getCurrentAcademicCycle,
  getAllLabsBySectionSubject,
  getAllLabsBySubject,
  getScheduleConfig,
  listElectiveBaskets,
  listFaculty,
  listFacultyUnavailability,
  listLabs,
  listLabPairs,
  listSectionSubjects,
  listSections,
  listSubjects,
  listTeachingAssignments,
  listPinnedSlots,
} from '../db/repo.js'
import { electiveBasketConflicts } from '../utils/electiveBasket.js'
import { isFloatingSubject } from '../utils/subjectPairs.js'
import { plannedLoadWarning, plannedTeachingLoads } from '../utils/teacherLoad.js'
import { semestersForCycle } from '../utils/academicCycle.js'
import { teacherFixedSlots } from '../utils/fixedSlots.js'
import { weeklyLoads } from '../utils/staffing.js'
import { semesterDays } from '../utils/semesterDays.js'
import { labClassesAtOnce } from '../utils/labCapacity.js'
import { preValidate, sectionDemandBySection, type CanonicalPreValidationInput } from './preValidate.js'

export type PreflightScope = { year: string; semester: string }

export interface PreflightResult {
  ok: boolean
  conflicts: Conflict[]
  /** non-blocking advice; the timetable may still solve, but it has no slack */
  warnings: string[]
  stats: { sections: number; offerings: number; periods: number; faculty: number; labs: number }
  scope?: PreflightScope[]
  /** set when there is nothing to check (e.g. no semester is ready) */
  message?: string
}

export interface PreflightInput extends CanonicalPreValidationInput {
  electiveBaskets?: ElectiveBasket[]
}

const conflictKey = (c: Conflict) =>
  `${c.type}|${c.sectionId ?? ''}|${c.courseId ?? ''}|${c.facultyId ?? ''}|${c.day ?? ''}|${c.period ?? ''}|${c.message}`

function dedupeConflicts(conflicts: Conflict[]): Conflict[] {
  const seen = new Set<string>()
  return conflicts.filter(c => {
    const key = conflictKey(c)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** Pure preflight over a model the caller has already scoped and filtered exactly as the pipeline will. */
export function preflightModel(input: PreflightInput): PreflightResult {
  const warnings: string[] = []
  const modelInput: PreflightInput = {
    ...input,
    relaxLabRooms: input.relaxLabRooms ?? true,
  }
  const conflicts = dedupeConflicts([
    ...(input.electiveBaskets ?? []).flatMap(basket => electiveBasketConflicts({
      basket,
      subjects: input.subjects,
      sections: input.sections,
      sectionSubjects: input.sectionSubjects,
    })),
    ...preValidate(modelInput, warnings),
  ])

  const sectionDays = new Map(input.sections.map(s => [s.id, semesterDays(input.config, s.semester)]))
  const loads = plannedTeachingLoads({ ...input, sectionDays })
  for (const load of loads) {
    const warning = plannedLoadWarning(load)
    if (warning) warnings.push(warning)
  }

  const demand = sectionDemandBySection(input)
  const perDay = input.config.periods.filter(p => p.schedulable).length

  // A floating period (Library) needs a free slot AFTER the solve. Say now when the section's week has no room for it.
  const subjectById = new Map(input.subjects.map(s => [s.id, s]))
  const floating = input.sectionSubjects.filter(o => {
    const subject = subjectById.get(o.subjectId)
    return !!subject && isFloatingSubject(subject)
  })
  const floatingBySection = new Map<string, number>()
  for (const o of floating) floatingBySection.set(o.sectionId, (floatingBySection.get(o.sectionId) ?? 0) + o.theoryPeriods + o.labPeriods)
  for (const [sectionId, periods] of floatingBySection) {
    const days = sectionDays.get(sectionId)?.length ?? 0
    const slots = days * perDay
    const used = demand.get(sectionId) ?? 0
    if (used + periods > slots) {
      const section = input.sections.find(s => s.id === sectionId)
      warnings.push(`${section?.name ?? sectionId} needs ${used + periods} periods including Library, but its week has ${slots} slots: Library will be left out unless one weekly period is removed or a slot is added.`)
    }
  }

  return {
    ok: conflicts.length === 0,
    conflicts,
    warnings: [...new Set(warnings)],
    stats: {
      sections: input.sections.length,
      offerings: input.sectionSubjects.length,
      periods: [...demand.values()].reduce((n, x) => n + x, 0),
      faculty: input.faculty.length,
      labs: input.labs?.length ?? 0,
    },
  }
}

/**
 * Load the canonical model, scope it exactly like the pipeline (sections -> offerings -> teaching assignments, floating
 * periods out of the solve), and run the pure preflight. The caller should call ensureSemesterOfferings() first when it
 * wants the real syllabus rather than only the saved rows.
 */
export async function preflightScope(scopes?: PreflightScope[]): Promise<PreflightResult> {
  const [faculty, allSections, subjects, allSectionSubjects, allTeachingAssignments, unavailability, config, labs, labsBySubject, labsBySectionSubject, electiveBaskets, labPairs, allPinnedSlots] =
    await Promise.all([
      listFaculty(),
      listSections(),
      listSubjects(),
      listSectionSubjects(),
      listTeachingAssignments(),
      listFacultyUnavailability(),
      getScheduleConfig(),
      listLabs(),
      getAllLabsBySubject(),
      getAllLabsBySectionSubject(),
      listElectiveBaskets(),
      listLabPairs(),
      listPinnedSlots(),
    ])

  const scope = scopes && scopes.length > 0 ? scopes : undefined
  const sections = scope ? allSections.filter(s => scope.some(sc => s.year === sc.year && s.semester === sc.semester)) : allSections
  const sectionIds = new Set(sections.map(s => s.id))
  const scopedSS = scope ? allSectionSubjects.filter(ss => sectionIds.has(ss.sectionId)) : allSectionSubjects
  const scopedSSIds = new Set(scopedSS.map(ss => ss.id))
  const scopedTA = scope ? allTeachingAssignments.filter(ta => scopedSSIds.has(ta.sectionSubjectId)) : allTeachingAssignments

  const subjectOf = new Map(subjects.map(s => [s.id, s]))
  const isFloating = (subjectId: string) => {
    const subject = subjectOf.get(subjectId)
    return !!subject && isFloatingSubject(subject)
  }
  // Floating periods are not solved with the rest (the pipeline fits them into the last free slot). Keep them in the
  // model so the preflight can WARN when they will not fit, but do not let them block the solve.
  const solveSS = scopedSS.filter(ss => !isFloating(ss.subjectId))
  const solveIds = new Set(solveSS.map(ss => ss.id))
  const solveTA = scopedTA.filter(ta => solveIds.has(ta.sectionSubjectId))

  const labCapacityById = new Map(labs.map(l => [l.id, labClassesAtOnce(l.capacity)]))
  const teacherLoads = faculty.some(f => teacherFixedSlots(f))
    ? weeklyLoads({ sections: allSections, sectionSubjects: allSectionSubjects, teachingAssignments: allTeachingAssignments, semesters: semestersForCycle(await getCurrentAcademicCycle()) as string[] })
    : undefined

  const result = preflightModel({
    faculty,
    sections,
    subjects,
    sectionSubjects: solveSS,
    teachingAssignments: solveTA,
    unavailability,
    config,
    labsBySubject,
    labsBySectionSubject,
    labCapacityById,
    labs,
    teacherLoads,
    labPairs,
    electiveBaskets: electiveBaskets.filter(b => !scope || scope.some(sc => sc.semester === b.semester)),
    pinnedSlots: allPinnedSlots.filter(p => sectionIds.has(p.sectionId)),
  })

  // The warning pass needs the floating offerings too; feed them through a second lightweight model? No: preflightModel
  // already receives only solveSS. Add the floating warning here using the full scoped list.
  const demand = sectionDemandBySection({ sectionSubjects: scopedSS, subjects, teachingAssignments: scopedTA, labPairs })
  const perDay = config.periods.filter(p => p.schedulable).length
  const floatingBySection = new Map<string, number>()
  for (const o of scopedSS.filter(ss => isFloating(ss.subjectId))) {
    floatingBySection.set(o.sectionId, (floatingBySection.get(o.sectionId) ?? 0) + o.theoryPeriods + o.labPeriods)
  }
  const warnings = [...result.warnings]
  for (const [sectionId, periods] of floatingBySection) {
    const days = semesterDays(config, sections.find(s => s.id === sectionId)?.semester).length
    const used = demand.get(sectionId) ?? 0
    if (used + periods > days * perDay) {
      const section = sections.find(s => s.id === sectionId)
      warnings.push(`${section?.name ?? sectionId} needs ${used + periods} periods including Library, but its week has ${days * perDay} slots: Library will be left out unless one weekly period is removed or a slot is added.`)
    }
  }

  return {
    ...result,
    warnings: [...new Set(warnings)],
    scope: scope ?? [...new Set(sections.map(s => `${s.year ?? ''}::${s.semester ?? ''}`))].map(k => {
      const [year, semester] = k.split('::')
      return { year, semester }
    }),
  }
}
