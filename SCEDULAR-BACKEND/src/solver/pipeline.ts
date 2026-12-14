import { forcedCoreRepeats } from './coreSpread.js'
import { effectiveTheoryBlock, splitTheory } from '../utils/theoryBlock.js'
import fs from 'node:fs'
import { labClassesAtOnce } from '../utils/labCapacity.js'
import type { Assignment, GenerationResult } from '../types.js'
import {
  createRun,
  getAllLabsBySubject,
  getAllLabsBySectionSubject,
  getAssignmentsForRun,
  getCurrentAcademicCycle,
  getLatestValidRun,
  getScheduleConfig,
  listFaculty,
  listFacultyUnavailability,
  listLabs,
  listLabPairs,
  listElectiveBaskets,
  listSectionSubjects,
  listSections,
  listSubjects,
  listTeachingAssignments,
  listPinnedSlots,
  saveAssignments,
  saveConflicts,
  saveUnscheduled,
} from '../db/repo.js'
import { preflightModel } from './preflight.js'
import { expandRequirements } from './expand.js'
import { diagnoseUnscheduled } from './csp.js'
import { independentValidate } from './validator.js'
import { weeklyLoads } from '../utils/staffing.js'
import { semestersForCycle } from '../utils/academicCycle.js'
import { fixedSlotKey, teacherFixedSlots } from '../utils/fixedSlots.js'
import { isFloatingSubject } from '../utils/subjectPairs.js'
import { semesterDaySlots } from '../utils/semesterDays.js'
import { isSharedRoomSplitPair, normLabBatch } from '../utils/sharedRoomSplit.js'
import { runOrToolsSolver, runInfeasibilityDiagnostics } from './pySolverBridge.js'

// Canonical generation pipeline. The legacy Course/Requirement tables are no
// longer the source of scheduling truth. Solver and validator consume the
// canonical section-subject, teaching-assignment and lab-resource model.
//
// An optional `scope` restricts generation to exactly one (year, semester) --
// e.g. so a HOD can generate Year 2 / Semester III on its own once it's
// genuinely ready, without waiting for every other semester in the
// department to also be fully configured. Faculty, labs and schedule config
// remain department-wide reference data and are never filtered; only the
// REQUIRED data (which sections/section-subjects/teaching-assignments must
// be fully staffed) is scoped down.
type groupAssignments = import('../types.js').Assignment[]
type groupUnscheduled = import('../types.js').SchedulableUnit[]
export type GenerationScope = { year: string; semester: string }

export interface GenerateTimetableOptions {
  scope?: GenerationScope | GenerationScope[]
  dryRun?: boolean
  overrideSections?: import('../types.js').Section[]
  overrideSectionSubjects?: import('../types.js').SectionSubject[]
  overrideTeachingAssignments?: import('../types.js').TeachingAssignment[]
  deadlineMs?: number
  stepBudget?: number
}

/** Label for reports: one scope reads "Year 3 / V"; several read "Year 2, Year 3 / III, V". */
function scopeLabel(scopes: GenerationScope[] | undefined, sections: { year: string | null; semester: string | null }[]): { year: string; semester: string } {
  const src = scopes?.length ? scopes : sections.map(s => ({ year: s.year ?? '', semester: s.semester ?? '' }))
  const uniq = (xs: string[]) => [...new Set(xs.filter(Boolean))]
  return { year: uniq(src.map(x => x.year)).join(', ') || 'Year 2', semester: uniq(src.map(x => x.semester)).join(', ') || 'III' }
}

// `scope` may be one (year, semester) or several. Several are solved TOGETHER in one run, so a teacher who
// teaches in more than one year can never be double-booked across them.
export async function generateTimetable(
  scopeArg?: GenerationScope | GenerationScope[] | GenerateTimetableOptions,
  extraOptions?: GenerateTimetableOptions,
): Promise<GenerationResult> {
  const isOptions = scopeArg && typeof scopeArg === 'object' && !Array.isArray(scopeArg) && ('dryRun' in scopeArg || 'overrideSections' in scopeArg || 'overrideSectionSubjects' in scopeArg || 'deadlineMs' in scopeArg || 'stepBudget' in scopeArg)
  const opts: GenerateTimetableOptions = isOptions
    ? (scopeArg as GenerateTimetableOptions)
    : (extraOptions ?? {})
  const effectiveScope = isOptions ? opts.scope : (scopeArg as GenerationScope | GenerationScope[] | undefined)
  const scopes = effectiveScope ? (Array.isArray(effectiveScope) ? effectiveScope : [effectiveScope]) : undefined
  const scope = scopes && scopes.length > 0 ? scopes : undefined
  const dryRun = Boolean(opts.dryRun)

  const [faculty, rawSections, subjects, rawSectionSubjects, rawTeachingAssignments, rawUnavailability, config, labs, labsBySubject, labsBySectionSubject, electiveBaskets, labPairs, allPinnedSlots] =
    await Promise.all([
      listFaculty(),
      opts.overrideSections ? Promise.resolve(opts.overrideSections) : listSections(),
      listSubjects(),
      opts.overrideSectionSubjects ? Promise.resolve(opts.overrideSectionSubjects) : listSectionSubjects(),
      opts.overrideTeachingAssignments ? Promise.resolve(opts.overrideTeachingAssignments) : listTeachingAssignments(),
      listFacultyUnavailability(),
      getScheduleConfig(),
      listLabs(),
      getAllLabsBySubject(),
      getAllLabsBySectionSubject(),
      listElectiveBaskets(),
      listLabPairs(),
      listPinnedSlots(),
    ])

  const allSections = rawSections
  const allSectionSubjects = rawSectionSubjects
  const allTeachingAssignments = rawTeachingAssignments

  const normYear = (y?: string | null) => (y ?? '').replace(/^Year\s*/i, '').trim()
  const sections = scope ? allSections.filter(s => scope.some(sc => normYear(s.year) === normYear(sc.year) && s.semester === sc.semester)) : allSections
  const scopedSectionIds = new Set(sections.map(s => s.id))
  const scopedPins = allPinnedSlots.filter(p => scopedSectionIds.has(p.sectionId))
  const scopedSS = scope ? allSectionSubjects.filter(ss => scopedSectionIds.has(ss.sectionId)) : allSectionSubjects
  const scopedSSIds = new Set(scopedSS.map(ss => ss.id))
  const scopedTA = scope ? allTeachingAssignments.filter(ta => scopedSSIds.has(ta.sectionSubjectId)) : allTeachingAssignments

  const sem8SecIds = new Set(allSections.filter(s => s.semester === '8' || s.semester === 'VIII' || (s.year && (s.year === '4' || s.year === 'Year 4'))).map(s => s.id))
  const sem8SSIds = new Set(allSectionSubjects.filter(ss => sem8SecIds.has(ss.sectionId)).map(ss => ss.id))
  const sem8FacultyIds = [...new Set(allTeachingAssignments.filter(ta => sem8SSIds.has(ta.sectionSubjectId)).map(ta => ta.facultyId))]

  let preservedAssignments: Assignment[] = []
  const unavailability = [...rawUnavailability]
  const preservedTeachingSlots: import('../types.js').FacultyUnavailability[] = []
  const preservedSlotKeys = new Set<string>()
  const addPreservedTeachingSlot = (facultyId: string, day: string, period: number) => {
    const k = `${facultyId}|${day}|${period}`
    if (preservedSlotKeys.has(k)) return
    preservedSlotKeys.add(k)
    preservedTeachingSlots.push({ facultyId, day, period })
    unavailability.push({ facultyId, day, period })
  }
  if (scope) {
    try {
      const prevRun = await getLatestValidRun()
      if (prevRun) {
        const prevAssignments = await getAssignmentsForRun(prevRun.id)
        preservedAssignments = prevAssignments.filter(a => !scopedSectionIds.has(a.sectionId))
        for (const a of preservedAssignments) {
          for (const fid of [a.facultyId, a.partnerFacultyId]) {
            if (!fid) continue
            for (let p = a.startPeriod; p <= a.endPeriod; p++) {
              // Always block preserved classes of already-scheduled semesters so teachers can never be double-booked
              // across sequential generations, unless a pinned slot of the current scope explicitly overrides it.
              const overlapsScopedPin = scopedPins.some(pin =>
                pin.day === a.day &&
                p >= pin.startPeriod &&
                p <= pin.endPeriod &&
                (pin.facultyId === fid || scopedTA.some(ta => ta.facultyId === fid && scopedSS.some(ss => ss.id === ta.sectionSubjectId && ss.sectionId === pin.sectionId && ss.subjectId === pin.subjectId)))
              )
              if (!overlapsScopedPin) {
                addPreservedTeachingSlot(fid, a.day, p)
              }
            }
          }
        }
      }
    } catch (err) {
      console.warn('[pipeline] Could not load preserved assignments from previous run:', err)
    }

    // Pinned slots of other semesters are fixed commitments: mark their assigned faculty as unavailable
    const otherPins = allPinnedSlots.filter(p => !scopedSectionIds.has(p.sectionId))
    for (const op of otherPins) {
      const opSS = allSectionSubjects.find(ss => ss.sectionId === op.sectionId && ss.subjectId === op.subjectId)
      const opBatch = normLabBatch(op.batch)
      const opTAs = allTeachingAssignments.filter(ta => ta.sectionSubjectId === opSS?.id && ta.component === op.blockType && (!opBatch || !normLabBatch(ta.batch) || normLabBatch(ta.batch) === opBatch))
      const facIdsToBlock = new Set<string>()
      if (op.facultyId) facIdsToBlock.add(op.facultyId)
      for (const ta of opTAs) if (ta.facultyId) facIdsToBlock.add(ta.facultyId)
      for (const fid of facIdsToBlock) {
        for (let p = op.startPeriod; p <= op.endPeriod; p++) {
          addPreservedTeachingSlot(fid, op.day, p)
        }
      }
    }
  }

  // Identify unscheduled full-load short-semester sections (e.g. Sem VIII on MON/TUE) so other semesters
  // never book all of a section's teachers simultaneously in the same Mon/Tue slot.
  const fullLoadShortSemSections: Array<{ sectionId: string; facultyIds: string[]; allowedSlots: string[] }> = []
  if (scope) {
    const subjectMap = new Map(subjects.map(s => [s.id, s]))
    const teachingPeriodsCount = config.periods.length || 8
    const prevRunPreservedSecs = new Set(preservedAssignments.map(a => a.sectionId))
    for (const sec of allSections) {
      if (scopedSectionIds.has(sec.id) || prevRunPreservedSecs.has(sec.id)) continue
      const secSlots = semesterDaySlots(config, sec.semester)
      if (!secSlots || secSlots.length >= config.workingDays.length * teachingPeriodsCount) continue
      const secSS = allSectionSubjects.filter(ss => ss.sectionId === sec.id)
      let reqPeriods = 0
      const secFacs = new Set<string>()
      for (const ss of secSS) {
        const sub = subjectMap.get(ss.subjectId)
        if (!sub || sub.shortName === 'LIB' || sub.name.toUpperCase().includes('LIBRARY')) continue
        reqPeriods += (sub.theoryPeriods ?? 0) + (sub.labPeriods ?? 0)
        for (const ta of allTeachingAssignments) {
          if (ta.sectionSubjectId === ss.id && ta.facultyId) secFacs.add(ta.facultyId)
        }
      }
      if (reqPeriods >= secSlots.length && secFacs.size >= 2) {
        fullLoadShortSemSections.push({
          sectionId: sec.id,
          facultyIds: [...secFacs],
          allowedSlots: secSlots,
        })
      }
    }
  }

  // A semester can run on fewer days (e.g. VIII = Mon + Tue). Turn that into the exact slots its sections may use.
  const allowedSlotsBySection = new Map<string, string[]>()
  for (const sec of sections) {
    const slots = semesterDaySlots(config, sec.semester)
    const extra = config.sectionExtraDays?.[sec.id]
    if (extra && extra.semester === sec.semester && slots) slots.push(...config.periods.filter(p => p.schedulable).map(p => `${extra.day}:${p.index}`))
    if (slots) allowedSlotsBySection.set(sec.id, slots)
  }

  // The Library period is not solved with the rest: it goes into the one free slot a section has left (as on the
  // department's printed timetables), once everything else is placed. Keeping it out keeps the solve small.
  const subjectOf = new Map(subjects.map(s => [s.id, s]))
  // Identify floating periods (Library and similar) with the same shared rule the Subjects/Assign screens use. The old
  // check here only looked for the short name "LIB", so a row like "LIBRARY-IV" (no short name) stayed inside the solve.
  // That filled every section's week to 40/40 periods and removed the single free slot this step depends on -- the
  // search then timed out on an otherwise solvable week and reported a wall of false "scheduled 0" conflicts.
  const isFloating = (ssSubjectId: string) => {
    const subject = subjectOf.get(ssSubjectId)
    return !!subject && isFloatingSubject(subject)
  }
  const floatingOfferings = scopedSS.filter(ss => isFloating(ss.subjectId))
  const sectionSubjects = scopedSS.filter(ss => !isFloating(ss.subjectId))
  const solveSSIds = new Set(sectionSubjects.map(ss => ss.id))
  const teachingAssignments = scopedTA.filter(ta => solveSSIds.has(ta.sectionSubjectId))
  const floatingTA = scopedTA.filter(ta => !solveSSIds.has(ta.sectionSubjectId))

  // a room hosts one class at a time (its capacity is a seat count); only the older small "classes at once" values allow more
  const labCapacityById = new Map(labs.map(l => [l.id, labClassesAtOnce(l.capacity)]))
  // a teacher with fixed periods must fit ALL their work here (every semester of the cycle) into them, not only this run's
  const teacherLoads = faculty.some(f => teacherFixedSlots(f))
    ? weeklyLoads({ sections: allSections, sectionSubjects: allSectionSubjects, teachingAssignments: allTeachingAssignments, semesters: semestersForCycle(await getCurrentAcademicCycle()) as string[] })
    : undefined
  const preflight = preflightModel({
    faculty,
    sections,
    subjects,
    sectionSubjects,
    teachingAssignments,
    unavailability,
    config,
    labsBySubject,
    labsBySectionSubject,
    labCapacityById,
    labs,
    teacherLoads,
    labPairs,
    electiveBaskets: electiveBaskets.filter(basket => !scope || scope.some(sc => sc.semester === basket.semester)),
    pinnedSlots: scopedPins,
  })
  if (preflight.conflicts.length > 0) return persistFailure(preflight.conflicts, scope, preflight.warnings, dryRun)

  const subjectMap = new Map(subjects.map(s => [s.id, s]))
  const facultyMap = new Map(faculty.map(f => [f.id, f]))

  // Pre-placed assignments from HOD pinned slots
  const normPinBatch = (b: string | null | undefined) => normLabBatch(b) || null
  const pinDailyLoad = new Map<string, number>()
  const pinnedTeacherOcc = new Set<string>()

  const pinnedAssignments: Assignment[] = scopedPins.map(pin => {
    const pinBatch = normPinBatch(pin.batch)
    const ss = scopedSS.find(s => s.sectionId === pin.sectionId && s.subjectId === pin.subjectId)
    const allMatches = scopedTA.filter(t => t.sectionSubjectId === ss?.id && t.component === pin.blockType && (!pinBatch || normPinBatch(t.batch) === pinBatch))
    const cands = allMatches.length ? allMatches : scopedTA.filter(t => t.sectionSubjectId === ss?.id && t.component === pin.blockType)

    let chosenFid = pin.facultyId || ''
    if (!chosenFid && cands.length === 1) {
      chosenFid = cands[0].facultyId
    } else if (!chosenFid && cands.length > 1) {
      // Pick the best candidate balancing availability, existing collisions, and daily workload
      let bestFid = cands[0].facultyId
      let bestPenalty = Infinity
      const pLen = Math.max(1, pin.endPeriod - pin.startPeriod + 1)
      for (const cand of cands) {
        let penalty = 0
        const facMember = facultyMap.get(cand.facultyId)
        const cap = facMember?.maxDailyPeriods ?? 6
        const curLoad = pinDailyLoad.get(`${cand.facultyId}:${pin.day}`) ?? 0
        if (curLoad + pLen > cap) penalty += 2000
        for (let p = pin.startPeriod; p <= pin.endPeriod; p++) {
          if (unavailability.some(u => u.facultyId === cand.facultyId && u.day === pin.day && u.period === p)) penalty += 1000
          if (pinnedTeacherOcc.has(`${cand.facultyId}:${pin.day}:${p}`)) penalty += 5000
        }
        penalty += curLoad * 10
        if (penalty < bestPenalty) {
          bestPenalty = penalty
          bestFid = cand.facultyId
        }
      }
      chosenFid = bestFid
    }

    if (chosenFid) {
      const pLen = Math.max(1, pin.endPeriod - pin.startPeriod + 1)
      pinDailyLoad.set(`${chosenFid}:${pin.day}`, (pinDailyLoad.get(`${chosenFid}:${pin.day}`) ?? 0) + pLen)
      for (let p = pin.startPeriod; p <= pin.endPeriod; p++) {
        pinnedTeacherOcc.add(`${chosenFid}:${pin.day}:${p}`)
      }
    }

    return {
      day: pin.day,
      startPeriod: pin.startPeriod,
      endPeriod: pin.endPeriod,
      sectionId: pin.sectionId,
      courseId: pin.subjectId,
      subjectId: pin.subjectId,
      sectionSubjectId: ss?.id,
      facultyId: chosenFid,
      partnerFacultyId: cands.find(t => t.facultyId === chosenFid)?.partnerFacultyId,
      blockType: pin.blockType,
      batch: pinBatch,
      labId: pin.labId ?? undefined,
    }
  })
  const nonFloatingPins = scopedPins.filter(p => !isFloating(p.subjectId))

  // Solve one (year, semester) at a time, hardest first, and carry each result forward as "already booked" for the
  // next. Teachers and lab rooms are shared across years, so later semesters can never double-book them, and each
  // solve stays small and fast (a single joint solve of every year takes minutes).
  const groups = (scope ?? [{ year: '', semester: '' }]).map(sc => {
    const secIds = new Set(sections.filter(s => !scope || (normYear(s.year) === normYear(sc.year) && s.semester === sc.semester)).map(s => s.id))
    const ss = sectionSubjects.filter(x => secIds.has(x.sectionId))
    const ssIds = new Set(ss.map(x => x.id))
    const sectionMap = new Map(sections.map(s => [s.id, s]))
    const fullSS = scopedSS.filter(x => secIds.has(x.sectionId))
    const fullSSIds = new Set(fullSS.map(x => x.id))
    const allUnits = expandRequirements({ sectionSubjects: fullSS, subjects: subjectMap, teachingAssignments: scopedTA.filter(x => fullSSIds.has(x.sectionSubjectId)), faculty: facultyMap, labsBySubject, labsBySectionSubject, sections: sectionMap, allowedSlotsBySection, labPairs, pinnedSlots: scopedPins })
    const units = expandRequirements({ sectionSubjects: ss, subjects: subjectMap, teachingAssignments: teachingAssignments.filter(x => ssIds.has(x.sectionSubjectId)), faculty: facultyMap, labsBySubject, labsBySectionSubject, sections: sectionMap, allowedSlotsBySection, labPairs, pinnedSlots: scopedPins })
    // Remove units that correspond to non-floating pinned slots
    const groupPins = nonFloatingPins.filter(p => secIds.has(p.sectionId))
    const consumedIndices = new Set<number>()

    // 1. Paired SYNC lab pins: Batch 1 and Batch 2 pinned together on the same (sectionId, day, startPeriod, endPeriod)
    for (let i = 0; i < groupPins.length; i++) {
      if (consumedIndices.has(i)) continue
      const p1 = groupPins[i]
      const b1 = normPinBatch(p1.batch)
      if (p1.blockType !== 'LAB' || (b1 !== '1' && b1 !== '2')) continue
      const wantBatch = b1 === '1' ? '2' : '1'
      const partnerIdx = groupPins.findIndex((p2, j) =>
        j !== i && !consumedIndices.has(j) &&
        p2.sectionId === p1.sectionId && p2.day === p1.day &&
        p2.startPeriod === p1.startPeriod && p2.endPeriod === p1.endPeriod &&
        p2.blockType === 'LAB' && normPinBatch(p2.batch) === wantBatch
      )
      if (partnerIdx < 0) continue
      const p2 = groupPins[partnerIdx]
      const b1Sub = b1 === '1' ? p1.subjectId : p2.subjectId
      const b2Sub = b1 === '1' ? p2.subjectId : p1.subjectId
      const len = p1.endPeriod - p1.startPeriod + 1
      const syncIdx = units.findIndex(u =>
        u.syncLab &&
        u.sectionId === p1.sectionId &&
        u.length === len &&
        u.syncLab.batch1SubjectId === b1Sub &&
        u.syncLab.batch2SubjectId === b2Sub
      )
      if (syncIdx >= 0) {
        units.splice(syncIdx, 1)
        consumedIndices.add(i)
        consumedIndices.add(partnerIdx)
      }
    }

    // 1b. Shared-room same-subject split lab pins: Batch 1 + Batch 2 in two distinct rooms at the same slot
    // consume ONE whole-class LAB unit when no separate split-batch TA exists.
    for (let i = 0; i < groupPins.length; i++) {
      if (consumedIndices.has(i)) continue
      const p1 = groupPins[i]
      if (p1.blockType !== 'LAB') continue
      const partnerIdx = groupPins.findIndex((p2, j) => j !== i && !consumedIndices.has(j) && isSharedRoomSplitPair(p1, p2))
      if (partnerIdx < 0) continue
      const hasSplitBatchUnits = units.some(u => !u.syncLab && u.sectionId === p1.sectionId && u.courseId === p1.subjectId && u.batch === '2')
      if (hasSplitBatchUnits) continue
      const len = p1.endPeriod - p1.startPeriod + 1
      const idx = units.findIndex(u => !u.syncLab && u.sectionId === p1.sectionId && u.courseId === p1.subjectId && u.blockType === 'LAB' && u.length === len && !u.batch)
      if (idx >= 0) {
        units.splice(idx, 1)
        consumedIndices.add(i)
        consumedIndices.add(partnerIdx)
      }
    }

    // 2. Regular (unpaired / whole-class / multi-block 2L+2L / single-batch) pins
    for (let i = 0; i < groupPins.length; i++) {
      if (consumedIndices.has(i)) continue
      const pin = groupPins[i]
      const pinBatch = normPinBatch(pin.batch)
      const len = pin.endPeriod - pin.startPeriod + 1
      if (pin.blockType === 'THEORY') {
        const matching = units.filter(u => u.sectionId === pin.sectionId && u.courseId === pin.subjectId && u.blockType === 'THEORY')
        if (matching.length) {
          const remaining = Math.max(0,matching.reduce((n,u) => n+u.length,0)-len)
          const block = effectiveTheoryBlock(subjectMap.get(pin.subjectId),remaining)
          for (let j=units.length-1;j>=0;j--) if (matching.includes(units[j])) units.splice(j,1)
          splitTheory(remaining,block).forEach((length,j) => units.push({...matching[0],unitId:`${pin.sectionId}:${pin.subjectId}:THEORY:after-pin-${i}:${j}`,length}))
        }
        continue
      }
      const idx = units.findIndex(u =>
        !u.syncLab &&
        u.sectionId === pin.sectionId &&
        u.courseId === pin.subjectId &&
        u.blockType === pin.blockType &&
        u.length === len &&
        (!pinBatch || u.batch === pinBatch || !u.batch)
      )
      if (idx >= 0) {
        units.splice(idx, 1)
      }
    }
    const fullness = secIds.size ? units.reduce((n, u) => n + u.length, 0) / secIds.size : 0
    // calculate the days allowed for sections in this group
    const groupDayCount = secIds.size
      ? Math.min(...Array.from(secIds).map(id => {
        const slots = allowedSlotsBySection.get(id)
        return slots ? new Set(slots.map(s => s.split(':')[0])).size : config.workingDays.length
      }))
      : config.workingDays.length
    // daily load density: units per section per available day
    const density = (secIds.size && groupDayCount > 0) ? (units.reduce((n, u) => n + u.length, 0) / (secIds.size * groupDayCount)) : 0
    return { allUnits, units, fullness, groupDayCount, density }
  }).sort((a, b) => {
    // Semesters that run on fewer days (e.g. VIII = Mon + Tue) have strict day windows and must be solved first
    // so their cross-semester teachers are booked before broader 5-day semesters consume those slots.
    if (a.groupDayCount !== b.groupDayCount) return a.groupDayCount - b.groupDayCount
    return b.density - a.density
  })

  const fullUnits = groups.flatMap(g => g.allUnits)
  const units = groups.flatMap(g => g.units)
  const preservedFourthYear = new Set(allSections.filter(s => normYear(s.year) === '4').map(s => s.id))
  const fourthYearFaculty = [...new Set(preservedAssignments.filter(a => preservedFourthYear.has(a.sectionId)).flatMap(a => [a.facultyId, ...(a.partnerFacultyId ? [a.partnerFacultyId] : [])]))]
  let fourthYearDailyCaps: Record<string,number> = {}
  const validateAll = (assignments: groupAssignments) => independentValidate({
    fourthYearDailyCaps, fourthYearFaculty, assignments, sections, subjects, sectionSubjects: scopedSS, teachingAssignments: scopedTA, faculty, unavailability, labs, config, labsBySubject, labsBySectionSubject, labPairs, pinnedSlots: scopedPins,
  })
  const trace = (m: string) => { if (process.env.SOLVER_TRACE) fs.appendFileSync(process.env.SOLVER_TRACE!, new Date().toISOString().slice(14, 23) + ' ' + m + '\n') }
  // A generation never runs for ever: the whole search has a time limit (default 3 minutes, 45 seconds on Vercel; SOLVER_TIME_LIMIT_MS to change it) and
  // each attempt inside it a smaller slice. When time is up the answer is reported honestly as "not proven", never faked.
  const started = Date.now()
  const timeoutLimit = opts.deadlineMs ?? (Number(process.env.SOLVER_TIME_LIMIT_MS) || (process.env.VERCEL ? 45_000 : 300_000))
  const hardStop = started + timeoutLimit
  let result: { assignments: Assignment[]; unscheduled: groupUnscheduled; budgetExceeded: boolean }
  // Fast Step -1: Google OR-Tools CP-SAT Solver (Mathematical Global Constraint Programming)
  try {
    trace(`Step -1: Google OR-Tools CP-SAT solver dispatching ${fullUnits.length} units`)
    const orResult = await runOrToolsSolver({
      units: [...units, ...fullUnits.filter(u => isFloating(u.courseId) && !scopedPins.some(p => p.sectionId === u.sectionId && p.subjectId === u.courseId))],
      fixedAssignments: pinnedAssignments,
      forcedCoreRepeats: Object.fromEntries(sections.map(sec => [sec.id, forcedCoreRepeats(sec, scopedSS, subjectMap, scopedPins, config)])),
      pinnedStaffOptions: scopedPins.map((pin, i) => {
        const row = pinnedAssignments[i]
        const options = scopedTA.filter(t => t.sectionSubjectId === row.sectionSubjectId && t.component === pin.blockType &&
          (!pin.facultyId || pin.facultyId === t.facultyId) && (!pin.batch || !t.batch || normPinBatch(t.batch) === normPinBatch(pin.batch)))
        if (pin.blockType === 'LAB') {
          const ids = [...new Set(options.flatMap(t => [t.facultyId, ...(t.partnerFacultyId ? [t.partnerFacultyId] : [])]))]
          const main = pin.facultyId || ids[0]
          return main ? [{facultyId: main, partnerFacultyId: ids.find(id => id !== main)}] : []
        }
        return options.map(t => ({facultyId: t.facultyId}))
      }),
      preservedAssignments,
      preservedPins: allPinnedSlots.filter(p => !scopedSectionIds.has(p.sectionId)),
      priorFourthYearFaculty: fourthYearFaculty,
      faculty,
      unavailability,
      preservedTeachingSlots,
      config,
      labs,
      pinnedSlots: scopedPins,
      sections,
      sem8FacultyIds,
      fullLoadShortSemSections,
      options: {
        deadlineMs: Math.max(1000, hardStop - Date.now()),
      },
    })
    console.log(`[OR-Tools CP-SAT in pipeline] status=${orResult.status}, assignments=${orResult.assignments?.length}, fullUnits=${fullUnits.length}, conflicts=${JSON.stringify(orResult.conflicts)}`)

    if (orResult.status !== 'GREEN') {
      return persistFailure(orResult.conflicts.length ? orResult.conflicts : [{
        type: 'NO_FEASIBLE_SOLUTION',
        message: 'Generation finished without a complete feasible timetable. Review staffing and fixed commitments.',
      }], scope, [...preflight.warnings, ...(orResult.budgetExceeded ? ['Search time expired before feasibility could be determined.'] : [])], dryRun)
    }
    fourthYearDailyCaps = orResult.fourthYearDailyCaps ?? {}
    const candidateConflicts = validateAll(orResult.assignments)
    if (candidateConflicts.length) return persistFailure(candidateConflicts, scope, preflight.warnings, dryRun)
    if (orResult.unscheduled.length) return persistFailure([{
      type:'NO_FEASIBLE_SOLUTION',message:'The timetable engine returned incomplete demand coverage.',
    }],scope,preflight.warnings,dryRun)
    result = { assignments: orResult.assignments, unscheduled: [], budgetExceeded: false }

  } catch (err) {
    console.error('[pipeline] OR-Tools dispatch error:', err)
    trace(`OR-Tools dispatch failed: ${err}`)
    return persistFailure([{type:'NO_FEASIBLE_SOLUTION',message:'Timetable engine failed: ' + String(err)}],scope,preflight.warnings,dryRun)
  }

  const { assignments, unscheduled, budgetExceeded } = result
  const conflicts = [] as GenerationResult['conflicts']
  const warnings: string[] = [...preflight.warnings]
  for (const [key,cap] of Object.entries(fourthYearDailyCaps)) {
    if (cap <= 5) continue
    const [id,day] = key.split('|')
    warnings.push((facultyMap.get(id)?.name ?? id) + ' (' + id + ') requires a fourth-year daily limit of ' + cap + ' on ' + day + '.')
  }
  if (budgetExceeded) warnings.push('Solver search budget was exhausted; no complete timetable was proven within the search budget.')
  if (unscheduled.length > 0) conflicts.push(...diagnoseUnscheduled(unscheduled, faculty, unavailability, units, labsBySubject, labsBySectionSubject))

  // When nothing could be placed, validating the empty schedule would just repeat "scheduled 0" for every offering and
  // bury the real reason reported above (the unscheduled units). Only validate when there is a schedule to check.
  if (assignments.length > 0 || unscheduled.length === 0) {
    const postConflicts = independentValidate({
      assignments,
      fourthYearDailyCaps,
      fourthYearFaculty,
      sections,
      subjects,
      sectionSubjects: scopedSS,
      teachingAssignments: scopedTA,
      faculty,
      unavailability,
      labs,
      config,
      labsBySubject,
      labsBySectionSubject,
      labPairs,
      pinnedSlots: scopedPins,
    })
    conflicts.push(...postConflicts)
  }

  if (conflicts.length === 0 && floatingOfferings.length > 0) {
    const facultyById = new Map(faculty.map(f => [f.id, f]))
    const periodsList = config.periods.filter(p => p.schedulable !== false).map(p => p.index)
    const unavailable = new Set(unavailability.map(u => `${u.facultyId}|${u.day}|${u.period}`))
    const libraryRows: groupAssignments = []        // Library placements, kept apart from the solved timetable
    const all = () => [...assignments, ...libraryRows]
    const busy = (skip?: Assignment) => {
      const sec = new Set<string>(), fac = new Set<string>(), weekly = new Map<string, number>(), daily = new Map<string, number>()
      for (const a of all()) {
        if (a === skip) continue
        for (let p = a.startPeriod; p <= a.endPeriod; p++) {
          sec.add(`${a.sectionId}|${a.day}|${p}`); fac.add(`${a.facultyId}|${a.day}|${p}`)
          weekly.set(a.facultyId, (weekly.get(a.facultyId) ?? 0) + 1); daily.set(`${a.facultyId}|${a.day}`, (daily.get(`${a.facultyId}|${a.day}`) ?? 0) + 1)
        }
      }
      return { sec, fac, weekly, daily }
    }
    const fixedOf = new Map(faculty.flatMap(f => { const s = teacherFixedSlots(f); return s ? [[f.id, new Set(s.map(x => fixedSlotKey(x.day, x.period)))] as const] : [] }))
    const teacherOk = (b: ReturnType<typeof busy>, fid: string, day: string, p: number) => {
      const f = facultyById.get(fid)
      const wouldExceedConsecutive =
        (b.fac.has(`${fid}|${day}|${p - 1}`) && b.fac.has(`${fid}|${day}|${p - 2}`)) ||
        (b.fac.has(`${fid}|${day}|${p - 1}`) && b.fac.has(`${fid}|${day}|${p + 1}`)) ||
        (b.fac.has(`${fid}|${day}|${p + 1}`) && b.fac.has(`${fid}|${day}|${p + 2}`))

      return !!f && !b.fac.has(`${fid}|${day}|${p}`) && !unavailable.has(`${fid}|${day}|${p}`) && (!fixedOf.has(fid) || fixedOf.get(fid)!.has(fixedSlotKey(day, p))) &&
        (b.weekly.get(fid) ?? 0) + 1 <= f.maxWeeklyPeriods && (b.daily.get(`${fid}|${day}`) ?? 0) + 1 <= f.maxDailyPeriods &&
        !wouldExceedConsecutive
    }
    const libRow = (off: (typeof floatingOfferings)[number], fid: string, day: string, p: number): Assignment =>
      ({ day, startPeriod: p, endPeriod: p, sectionId: off.sectionId, courseId: off.subjectId, subjectId: off.subjectId, sectionSubjectId: off.id, facultyId: fid, blockType: 'THEORY', batch: null })

    const pinnedLibSections = new Set(
      scopedPins.filter(p => isFloating(p.subjectId)).map(p => p.sectionId)
    )

    for (const off of floatingOfferings) {
      if (pinnedLibSections.has(off.sectionId) || assignments.some(a => a.sectionSubjectId === off.id)) continue
      const ta = floatingTA.find(t => t.sectionSubjectId === off.id)
      if (!ta || !facultyById.get(ta.facultyId)) { warnings.push(`Library for ${off.sectionId} has no teacher, so it was left out.`); continue }
      const fid = ta.facultyId
      const everySlot = config.workingDays.flatMap(d => periodsList.map(p => [d, p] as const))
      const allowed = allowedSlotsBySection.get(off.sectionId)
      const allSlots = allowed ? everySlot.filter(([d, p]) => allowed.includes(`${d}:${p}`)) : everySlot

      // Filter out slots: Library must NEVER come on the same day as TSP III, and must not be adjacent to any lab block
      const secAssignments = assignments.filter(a => a.sectionId === off.sectionId)
      const daysWithTsp = new Set(
        secAssignments
          .filter(a => (a.subjectId && a.subjectId.toUpperCase().includes('TSP')) || (a.courseId && a.courseId.toUpperCase().includes('TSP')) || (a.subjectId && a.subjectId.includes('23ES1411')) || (a.courseId && a.courseId.includes('23ES1411')))
          .map(a => a.day)
      )
      const isAdjacentToLab = (d: string, p: number) => {
        return secAssignments.some(a => a.day === d && a.blockType === 'LAB' && (a.startPeriod === p + 1 || a.endPeriod === p - 1))
      }
      const separatedSlots = allSlots.filter(([d, p]) => !daysWithTsp.has(d) && !isAdjacentToLab(d, p))
      const slots = separatedSlots.length > 0 ? separatedSlots : allSlots

      let b = busy()
      // 1) a slot that is free for both the section and the Library teacher
      const direct = slots.find(([d, p]) => !b.sec.has(`${off.sectionId}|${d}|${p}`) && teacherOk(b, fid, d, p))
      if (direct) { libraryRows.push(libRow(off, fid, direct[0], direct[1])); continue }

      // 2) swap: move one ordinary period of this section into its free slot, and put Library where it was
      const free = slots.filter(([d, p]) => !b.sec.has(`${off.sectionId}|${d}|${p}`))
      let done = false
      for (const A of assignments.filter(x => x.sectionId === off.sectionId && x.blockType === 'THEORY' && x.startPeriod === x.endPeriod)) {
        if (done) break
        const bNo = busy(A)
        if (!teacherOk(bNo, fid, A.day, A.startPeriod)) continue
        for (const [fd, fp] of free) {
          if (!teacherOk(bNo, A.facultyId, fd, fp)) continue
          const from = { day: A.day, p: A.startPeriod }
          A.day = fd; A.startPeriod = fp; A.endPeriod = fp
          if (validateAll(assignments).length === 0) { libraryRows.push(libRow(off, fid, from.day, from.p)); done = true; break }
          A.day = from.day; A.startPeriod = from.p; A.endPeriod = from.p     // not allowed there: put it back
        }
      }
      if (!done) warnings.push(`Library could not be fitted into ${off.sectionId} without breaking another rule, so it was left out.`)
    }
    assignments.push(...libraryRows)
  }

  if (scope && preservedAssignments.length > 0) {
    assignments.push(...preservedAssignments)
  }

  if (scope && preservedAssignments.length > 0 && conflicts.length === 0) {
    const presentSectionIds = new Set(assignments.map(a => a.sectionId))
    const presentSectionSubjects = allSectionSubjects.filter(ss => presentSectionIds.has(ss.sectionId))
    const presentSections = allSections.filter(s => presentSectionIds.has(s.id))
    const presentSSIds = new Set(presentSectionSubjects.map(ss => ss.id))
    const presentTA = allTeachingAssignments.filter(ta => presentSSIds.has(ta.sectionSubjectId))
    const presentPins = allPinnedSlots.filter(p => presentSectionIds.has(p.sectionId))

    const combinedConflicts = independentValidate({
      assignments,
      sections: presentSections,
      subjects,
      sectionSubjects: presentSectionSubjects,
      teachingAssignments: presentTA,
      faculty,
      unavailability: rawUnavailability,
      labs,
      config,
      labsBySubject,
      labsBySectionSubject,
      labPairs,
      fourthYearDailyCaps,
      pinnedSlots: presentPins,
    })
    if (combinedConflicts.length > 0) {
      console.warn(`[pipeline] Merging preserved assignments revealed ${combinedConflicts.length} conflicts:`, combinedConflicts)
      conflicts.push(...combinedConflicts)
    }
  }

  if (!preservedAssignments.length && !conflicts.length) conflicts.push(...validateAll(assignments))
  const status: GenerationResult['status'] = conflicts.length > 0 ? 'RED' : 'GREEN'
  let runId = -1
  if (!dryRun) {
    runId = await createRun(status, warnings)
    if (status === 'GREEN') await saveAssignments(runId, assignments)
    if (conflicts.length > 0) await saveConflicts(runId, conflicts)
    if (unscheduled.length > 0) await saveUnscheduled(runId, unscheduled)
  }

  let infeasibilityReport: GenerationResult['infeasibilityReport'] = undefined
  if (conflicts.length > 0 || unscheduled.length > 0) {
    try {
      const diag = await runInfeasibilityDiagnostics({
        units,
        faculty,
        unavailability,
        config,
        labs,
        pinnedSlots: scopedPins,
        sections,
      })
      if (diag && Array.isArray(diag.diagnostics) && diag.diagnostics.length > 0) {
        for (const d of diag.diagnostics) {
          conflicts.unshift({
            type: 'NO_FEASIBLE_SOLUTION',
            sectionId: d.sectionId,
            courseId: d.category,
            facultyId: d.facultyId,
            message: `[${d.category}] ${d.title}: ${d.explanation} -> Remediation: ${d.remediation}`,
          })
        }
      }
    } catch (err) {
      trace(`Diagnostic run error: ${err}`)
    }

    const reportItems = conflicts.map(c => ({
      sectionId: c.sectionId,
      subjectId: c.courseId,
      component: c.type.includes('LAB') ? 'LAB' : 'THEORY',
      facultyId: c.facultyId,
      violatedConstraint: c.type,
      severity: (c.type === 'INVALID_INPUT' ? 'CRITICAL' : 'HIGH') as 'CRITICAL' | 'HIGH' | 'WARNING',
      explanation: c.message,
      suggestedInputArea: c.type === 'FIXED_PERIODS'
        ? 'Teachers → Fixed periods'
        : c.type.includes('FACULTY')
          ? 'Faculty Workload / Requested Capacity'
          : c.type.includes('LAB')
            ? 'Physical Lab Resource Mapping'
            : 'Section Offering & Schedule Configuration',
    }))

    infeasibilityReport = {
      generationRunId: runId,
      academicYear: '2026-27',
      ...scopeLabel(scope, sections),
      items: reportItems,
      summary: `Generation incomplete: ${conflicts.length} conflict(s) and ${unscheduled.length} unscheduled unit(s) detected.`,
    }
  }

  return { status, runId, assignments, unscheduled, conflicts, warnings, infeasibilityReport, generatedAt: new Date().toISOString(), budgetExceeded }
}

async function persistFailure(conflicts: GenerationResult['conflicts'], scope?: GenerationScope[], warnings: string[] = [], dryRun?: boolean): Promise<GenerationResult> {
  const runId = dryRun ? -1 : await createRun('RED', warnings)
  if (!dryRun) await saveConflicts(runId, conflicts)
  const reportItems = conflicts.map(c => ({
    sectionId: c.sectionId,
    subjectId: c.courseId,
    component: c.type.includes('LAB') ? 'LAB' : 'THEORY',
    facultyId: c.facultyId,
    violatedConstraint: c.type,
    severity: 'CRITICAL' as const,
    explanation: c.message,
    suggestedInputArea: c.type === 'FIXED_PERIODS'
      ? 'Teachers → Fixed periods'
      : c.type.includes('FACULTY')
        ? 'Faculty Workload / Requested Capacity'
        : c.type.includes('LAB')
          ? 'Physical Lab Resource Mapping'
          : 'Section Offering & Schedule Configuration',
  }))

  return {
    status: 'RED',
    runId,
    assignments: [],
    unscheduled: [],
    conflicts,
    warnings,
    infeasibilityReport: {
      generationRunId: runId,
      academicYear: '2026-27',
      ...scopeLabel(scope, []),
      items: reportItems,
      summary: `Generation blocked during pre-validation: ${conflicts.length} error(s) found.`,
    },
    generatedAt: new Date().toISOString(),
  }
}
