/**
 * SCEDULAR Lab Capacity & Staffing Audit Engine
 * 
 * INVARIANT: READ-ONLY STAFFING & CAPACITY ADVISORY
 * This engine calculates capacity headroom, surfaces qualified faculty candidate pools,
 * and reports staffing deficits and timetable collisions. It MUST NEVER mutate
 * `teachingAssignments`, create allocation records, or auto-assign teachers.
 * Final allocation authority rests exclusively with the HOD via the manual UI.
 */

import {
  getCurrentAcademicCycle,
  listFaculty,
  listSections,
  listSubjects,
  listSectionSubjects,
  listTeachingAssignments,
  listLabs,
  getAllLabsBySubject,
  getAllLabsBySectionSubject,
  getScheduleConfig,
  getFacultyPreferences,
  listFacultyResults,
} from '../db/repo.js'
import {
  semestersForCycle,
  normalizeCycle,
  cycleOfSemester,
  isSpecificSemester,
  type AcademicCycle,
  type SpecificSemester,
  SEMESTER_TO_YEAR,
} from '../utils/academicCycle.js'
import { weeklyLoads } from '../utils/staffing.js'
import { generateTimetable, type GenerationScope } from '../solver/pipeline.js'
import type { Faculty, Section, SectionSubject, TeachingAssignment, Lab, Subject } from '../types.js'

export interface LabAuditParams {
  /** 'EVEN' | 'ODD' | 'BOTH' or a specific semester like 'IV', 'VI' */
  targetSemester?: string
  /** Percentage to scale student counts for existing sections (e.g. 15 for +15%) */
  headcountGrowthPercent?: number
  /** Number of new synthetic sections to test (e.g. 1 to add a section to target semester) */
  additionalSections?: number
}

export type LabAuditVerdict =
  | 'FEASIBLE'
  | 'PROVEN_IMPOSSIBLE'
  | 'BOTTLENECK_DETECTED'
  | 'INCONCLUSIVE'

export interface WorkstationDeficit {
  sectionId: string
  subjectCode: string
  subjectName: string
  labName: string
  labRoom?: string
  labCapacity: number
  batchSize: number
  shortfall: number
}

export interface QualifiedFacultyCandidate {
  facultyId: string
  name: string
  designation: string
  experienceYears: number
  currentLoad: number
  maxLimit: number
  headroom: number
  matchedReason: 'PREFERENCE' | 'PAST_EXPERIENCE' | 'LAB_INCHARGE'
}

export interface SubjectStaffingAudit {
  subjectId: string
  code: string
  name: string
  semester: string
  labPeriods: number
  qualifiedPool: QualifiedFacultyCandidate[]
  hasEnoughHeadroom: boolean
  warning?: string
}

export interface LabAuditResult {
  verdict: LabAuditVerdict
  academicCycle: string
  targetSemesters: string[]
  metrics: {
    totalActiveLabs: number
    totalWeeklySlotsAvailable: number
    totalLabBlocksDemanded: number
    slotUtilizationPercent: number
    averageBatchSize: number
    maxBatchSize: number
  }
  layer1Sanity: {
    passed: boolean
    reasons: string[]
    workstationDeficits: WorkstationDeficit[]
  }
  staffingAxis: {
    passed: boolean
    deficits: string[]
    subjects: SubjectStaffingAudit[]
  }
  layer2Solver?: {
    attempted: boolean
    budgetExceeded: boolean
    placedLabsCount: number
    unplacedLabsCount: number
    conflicts: Array<{
      type: string
      message: string
      sectionId?: string
      courseId?: string
      day?: string
      period?: number
    }>
    bottlenecks: string[]
  }
  recommendations: string[]
  timestamp: string
}

// 60-second in-memory TTL cache
const cache = new Map<string, { expiresAt: number; result: LabAuditResult }>()

function normalizeAuditSemester(target: unknown, cycle: AcademicCycle = 'ODD'): string {
  if (!target) return 'AUTO'
  const raw = String(target).trim().toUpperCase()
  const yearMatch = /^(?:Y|YEAR\s*-?\s*)([1-4])$/i.exec(raw)
  if (yearMatch) {
    const yr = Number(yearMatch[1])
    const semMap: Record<number, { ODD: SpecificSemester; EVEN: SpecificSemester }> = {
      1: { ODD: 'I', EVEN: 'II' },
      2: { ODD: 'III', EVEN: 'IV' },
      3: { ODD: 'V', EVEN: 'VI' },
      4: { ODD: 'VII', EVEN: 'VIII' },
    }
    const pair = semMap[yr]
    if (pair) return cycle === 'EVEN' ? pair.EVEN : pair.ODD
  }
  if (isSpecificSemester(raw)) return raw
  if (raw === 'ODD' || raw === 'EVEN' || raw === 'BOTH') return raw
  return raw
}

function cacheKey(params: LabAuditParams, cycle: AcademicCycle): string {
  const normSem = normalizeAuditSemester(params.targetSemester, cycle)
  const growth = typeof params.headcountGrowthPercent === 'number' ? params.headcountGrowthPercent : (params.headcountGrowthPercent ? Number(params.headcountGrowthPercent) : 0)
  const extra = typeof params.additionalSections === 'number' ? params.additionalSections : (params.additionalSections ? Number(params.additionalSections) : 0)
  return `${cycle}|${normSem}|${growth}|${extra}`
}

export async function auditLabCapacity(params: LabAuditParams = {}): Promise<LabAuditResult> {
  const currentCycle = await getCurrentAcademicCycle()
  const key = cacheKey(params, currentCycle)
  const cached = cache.get(key)
  if (cached && cached.expiresAt > Date.now()) {
    return cached.result
  }

  // 1. Resolve Target Semesters & Scope
  let targetSemesters: SpecificSemester[] = []
  const normTarget = normalizeAuditSemester(params.targetSemester, currentCycle)

  if (normTarget === 'ODD' || normTarget === 'EVEN' || normTarget === 'BOTH') {
    targetSemesters = semestersForCycle(normTarget as AcademicCycle)
  } else if (isSpecificSemester(normTarget)) {
    targetSemesters = [normTarget]
  } else {
    // Default to current academic cycle
    targetSemesters = semestersForCycle(currentCycle)
  }

  const [
    allFaculty,
    allSections,
    allSubjects,
    allSectionSubjects,
    allTeachingAssignments,
    allLabs,
    labsBySubject,
    labsBySectionSubject,
    config,
    allPreferences,
    allPastResults,
  ] = await Promise.all([
    listFaculty(),
    listSections(),
    listSubjects(),
    listSectionSubjects(),
    listTeachingAssignments(),
    listLabs(),
    getAllLabsBySubject(),
    getAllLabsBySectionSubject(),
    getScheduleConfig(),
    getFacultyPreferences().catch(() => []),
    listFacultyResults().catch(() => []),
  ])

  const subjectMap = new Map(allSubjects.map(s => [s.id, s]))
  const facultyMap = new Map(allFaculty.map(f => [f.id, f]))
  const activeLabs = allLabs.filter(l => l.active !== false)
  const labMap = new Map(allLabs.map(l => [l.id, l]))

  // Active sections in the target semesters
  const targetSemesterSet = new Set(targetSemesters)
  let sectionsInScope = allSections.filter(s => s.active !== false && s.semester && targetSemesterSet.has(s.semester as SpecificSemester))

  // Apply Headcount Growth to existing sections
  const growthMultiplier = 1 + Math.max(0, Number(params.headcountGrowthPercent) || 0) / 100
  sectionsInScope = sectionsInScope.map(s => ({
    ...s,
    studentCount: Math.ceil((s.studentCount || 60) * growthMultiplier),
  }))

  // Handle Scenario B: Add Synthetic Section if requested
  const newSectionsCount = Math.max(0, Number(params.additionalSections) || 0)
  const syntheticSections: Section[] = []
  const syntheticSectionSubjects: SectionSubject[] = []
  let nextSSId = Math.max(0, ...allSectionSubjects.map(x => x.id)) + 1000

  if (newSectionsCount > 0 && sectionsInScope.length > 0) {
    // Pick the primary semester to clone from (e.g. Year 2 / III or IV)
    const baseSection = sectionsInScope[0]
    for (let i = 0; i < newSectionsCount; i++) {
      const syntheticId = `${baseSection.id}-SYNTH-${i + 1}`
      const newSec: Section = {
        id: syntheticId,
        name: `${baseSection.name || baseSection.id}-C`,
        year: baseSection.year,
        semester: baseSection.semester,
        studentCount: Math.ceil(60 * growthMultiplier),
        active: true,
      }
      syntheticSections.push(newSec)

      // Clone section subjects from the base section
      const baseOfferings = allSectionSubjects.filter(ss => ss.sectionId === baseSection.id)
      for (const off of baseOfferings) {
        syntheticSectionSubjects.push({
          id: nextSSId++,
          sectionId: syntheticId,
          subjectId: off.subjectId,
          theoryPeriods: off.theoryPeriods,
          labPeriods: off.labPeriods,
          labBlockLength: off.labBlockLength,
        })
      }
    }
  }

  const effectiveSections = [...allSections.filter(s => !sectionsInScope.some(sc => sc.id === s.id)), ...sectionsInScope, ...syntheticSections]
  const effectiveSectionSubjects = [...allSectionSubjects, ...syntheticSectionSubjects]

  // Identify all lab offerings in scope
  const scopedSectionIds = new Set([...sectionsInScope.map(s => s.id), ...syntheticSections.map(s => s.id)])
  const scopedLabOfferings = effectiveSectionSubjects.filter(
    ss => scopedSectionIds.has(ss.sectionId) && ss.labPeriods > 0
  )

  // ── LAYER 1: ARITHMETIC SANITY & HARDWARE CHECKS ──
  const workstationDeficits: WorkstationDeficit[] = []
  let totalLabBlocksDemanded = 0
  let totalStudents = 0
  let maxBatch = 0

  for (const off of scopedLabOfferings) {
    const sec = effectiveSections.find(s => s.id === off.sectionId)
    const subj = subjectMap.get(off.subjectId)
    const batchSize = sec?.studentCount || 60
    totalStudents += batchSize
    if (batchSize > maxBatch) maxBatch = batchSize

    const blockLen = off.labBlockLength || 3
    totalLabBlocksDemanded += Math.ceil(off.labPeriods / blockLen)

    // Find mapped lab rooms
    const mappedLabIds = labsBySectionSubject.get(String(off.id)) || labsBySubject.get(off.subjectId) || []
    const mappedLabs = mappedLabIds.map(id => labMap.get(id)).filter(Boolean) as Lab[]

    // If specific labs are mapped, check workstation capacity
    if (mappedLabs.length > 0) {
      for (const lab of mappedLabs) {
        const capacity = lab.capacity || 60
        if (batchSize > capacity) {
          workstationDeficits.push({
            sectionId: off.sectionId,
            subjectCode: subj?.code || off.subjectId,
            subjectName: subj?.name || 'Lab Subject',
            labName: lab.name,
            labRoom: lab.room,
            labCapacity: capacity,
            batchSize,
            shortfall: batchSize - capacity,
          })
        }
      }
    } else if (activeLabs.length > 0) {
      // If no specific lab mapped, check against department's largest lab
      const maxLabCapacity = Math.max(...activeLabs.map(l => l.capacity || 60))
      if (batchSize > maxLabCapacity) {
        workstationDeficits.push({
          sectionId: off.sectionId,
          subjectCode: subj?.code || off.subjectId,
          subjectName: subj?.name || 'Lab Subject',
          labName: 'All Department Labs',
          labCapacity: maxLabCapacity,
          batchSize,
          shortfall: batchSize - maxLabCapacity,
        })
      }
    }
  }

  // Physical Slots Supply Calculation
  const workingDays = config.workingDays?.length || 5
  // Typically 7 or 8 periods; a 3-period lab block fits twice per day (e.g. P1-P3, P6-P8)
  const labBlocksPerDayPerLab = 2
  const totalWeeklySlotsAvailable = activeLabs.length * workingDays * labBlocksPerDayPerLab
  const slotUtilizationPercent = totalWeeklySlotsAvailable > 0
    ? Math.round((totalLabBlocksDemanded / totalWeeklySlotsAvailable) * 100)
    : 0

  const sanityReasons: string[] = []
  let layer1Passed = true

  // Check 1: Pigeonhole Principle (Demand > Physical Supply)
  if (totalLabBlocksDemanded > totalWeeklySlotsAvailable) {
    layer1Passed = false
    sanityReasons.push(
      `Pigeonhole Contradiction: Total lab demand (${totalLabBlocksDemanded} blocks/wk) strictly exceeds maximum physical capacity (${totalWeeklySlotsAvailable} blocks/wk) across ${activeLabs.length} active labs.`
    )
  }

  // Check 2: Workstation Deficits
  if (workstationDeficits.length > 0) {
    sanityReasons.push(
      `Workstation Deficit: ${workstationDeficits.length} lab practical class(es) have batch sizes exceeding physical lab computers.`
    )
  }

  // ── STAFFING CAPACITY AXIS (READ-ONLY) ──
  const plannedLoads = weeklyLoads({
    sections: allSections,
    sectionSubjects: allSectionSubjects,
    teachingAssignments: allTeachingAssignments,
    semesters: semestersForCycle(currentCycle) as string[],
  })

  const subjectStaffingAudits: SubjectStaffingAudit[] = []
  const staffingDeficits: string[] = []

  // Group unique lab subjects in the scoped offerings
  const uniqueLabSubjectIds = [...new Set(scopedLabOfferings.map(o => o.subjectId))]

  for (const subjId of uniqueLabSubjectIds) {
    const subj = subjectMap.get(subjId)
    if (!subj) continue

    const offerings = scopedLabOfferings.filter(o => o.subjectId === subjId)
    const labPeriodsNeeded = offerings[0].labPeriods || 3
    const sem = subj.semester || 'III'
    const year = SEMESTER_TO_YEAR[sem] || 'Year 2'
    const isSeniorYear = year === 'Year 3' || year === 'Year 4'

    // Identify qualified faculty
    const qualifiedCandidates: QualifiedFacultyCandidate[] = []

    for (const fac of allFaculty) {
      const exp = Number(fac.allocationExperience ?? fac.currentExperience ?? fac.previousExperience ?? 0)
      const currentLoad = plannedLoads.get(fac.id) || 0
      const maxLimit = fac.maxWeeklyPeriods || 22
      const headroom = maxLimit - currentLoad

      // 1. Preference check
      const hasPref = (allPreferences as any[]).some(
        p => p.facultyId === fac.id && p.subjectId === subjId && p.status !== 'REJECTED'
      )
      // 2. Past results/history check
      const hasPast = (allPastResults as any[]).some(
        r => r.facultyId === fac.id && (r.subjectCode === subj.code || (r.subjectName && r.subjectName.toLowerCase().includes(subj.name.toLowerCase())))
      )
      // 3. Lab room in-charge check
      const isIncharge = activeLabs.some(l => l.labIncharges?.includes(fac.id))

      let matchedReason: QualifiedFacultyCandidate['matchedReason'] | null = null
      if (hasPref) matchedReason = 'PREFERENCE'
      else if (hasPast) matchedReason = 'PAST_EXPERIENCE'
      else if (isIncharge) matchedReason = 'LAB_INCHARGE'

      if (matchedReason) {
        // Experience Tier check: Senior years (Y3/Y4) recommend 13+ years experience
        const tierCompliant = !isSeniorYear || exp >= 13 || hasPast

        if (tierCompliant) {
          qualifiedCandidates.push({
            facultyId: fac.id,
            name: fac.name,
            designation: fac.designation || 'Faculty',
            experienceYears: exp,
            currentLoad,
            maxLimit,
            headroom,
            matchedReason,
          })
        }
      }
    }

    // Sort by headroom descending
    qualifiedCandidates.sort((a, b) => b.headroom - a.headroom)

    const candidatesWithHeadroom = qualifiedCandidates.filter(c => c.headroom >= labPeriodsNeeded)
    const hasEnough = candidatesWithHeadroom.length >= offerings.length

    if (!hasEnough) {
      staffingDeficits.push(
        `${subj.code} ${subj.name}: Needs ${offerings.length} teacher(s) with >= ${labPeriodsNeeded} free periods, but only ${candidatesWithHeadroom.length} qualified teacher(s) have sufficient headroom.`
      )
    }

    subjectStaffingAudits.push({
      subjectId: subj.id,
      code: subj.code,
      name: subj.name,
      semester: sem,
      labPeriods: labPeriodsNeeded,
      qualifiedPool: qualifiedCandidates,
      hasEnoughHeadroom: hasEnough,
      warning: !hasEnough
        ? `Shortage of qualified teachers with >= ${labPeriodsNeeded} free periods.`
        : undefined,
    })
  }

  const staffingPassed = staffingDeficits.length === 0

  // ── LAYER 2: SOLVER ORACLE DRY-RUN ──
  let layer2Result: LabAuditResult['layer2Solver'] | undefined = undefined
  let verdict: LabAuditVerdict = 'FEASIBLE'

  if (!layer1Passed) {
    verdict = 'PROVEN_IMPOSSIBLE'
  } else {
    // Run real constraint solver dry-run (2,500ms deadline, 35,000 step budget)
    try {
      const solverScopes: GenerationScope[] = targetSemesters.map(s => ({
        year: SEMESTER_TO_YEAR[s] || 'Year 2',
        semester: s,
      }))

      const sim = await generateTimetable({
        scope: solverScopes,
        dryRun: true,
        deadlineMs: 2500,
        stepBudget: 35000,
        overrideSections: effectiveSections,
        overrideSectionSubjects: effectiveSectionSubjects,
      })

      const labConflicts = sim.conflicts.filter(c => c.type.includes('LAB') || c.type.includes('RESOURCE'))
      const unplacedLabs = sim.unscheduled.filter(u => u.blockType === 'LAB')
      const placedLabs = sim.assignments.filter(a => a.blockType === 'LAB')

      const bottlenecks: string[] = []
      if (sim.budgetExceeded) {
        bottlenecks.push('Solver search budget exhausted (2.5s limit reached without proving schedule).')
      }
      for (const c of labConflicts) {
        bottlenecks.push(`Conflict in ${c.sectionId || 'Section'}: ${c.message}`)
      }
      for (const u of unplacedLabs) {
        bottlenecks.push(`Unplaced Lab block: ${u.courseId} in ${u.sectionId} (${u.length} periods).`)
      }

      layer2Result = {
        attempted: true,
        budgetExceeded: Boolean(sim.budgetExceeded),
        placedLabsCount: placedLabs.length,
        unplacedLabsCount: unplacedLabs.length,
        conflicts: labConflicts.map(c => ({
          type: c.type,
          message: c.message,
          sectionId: c.sectionId,
          courseId: c.courseId,
          day: c.day,
          period: c.period,
        })),
        bottlenecks,
      }

      if (sim.budgetExceeded) {
        verdict = 'INCONCLUSIVE'
      } else if (labConflicts.length > 0 || unplacedLabs.length > 0) {
        verdict = 'BOTTLENECK_DETECTED'
      } else if (!staffingPassed) {
        verdict = 'BOTTLENECK_DETECTED'
      } else {
        verdict = 'FEASIBLE'
      }
    } catch (solverErr) {
      layer2Result = {
        attempted: true,
        budgetExceeded: true,
        placedLabsCount: 0,
        unplacedLabsCount: scopedLabOfferings.length,
        conflicts: [],
        bottlenecks: [`Solver execution encountered an error: ${(solverErr as Error)?.message}`],
      }
      verdict = 'INCONCLUSIVE'
    }
  }

  // Recommendations formulation
  const recommendations: string[] = []
  if (verdict === 'FEASIBLE') {
    recommendations.push(
      `Capacity verified: Existing ${activeLabs.length} lab rooms and current faculty headroom can successfully accommodate all lab courses (${totalLabBlocksDemanded} weekly blocks, ${slotUtilizationPercent}% slot utilization).`
    )
  } else {
    if (workstationDeficits.length > 0) {
      recommendations.push(
        `Hardware Shortage: Split ${workstationDeficits.map(d => d.sectionId).join(', ')} into Batch A / Batch B for practical sessions, or add additional PCs to ${[...new Set(workstationDeficits.map(d => d.labName))].join(', ')}.`
      )
    }
    if (!staffingPassed) {
      recommendations.push(
        `Staffing Headroom: Reallocate theory sections from qualified senior teachers to junior faculty, or approve an overload of +2 to 3 periods to cover lab sessions.`
      )
    }
    if (layer2Result?.bottlenecks && layer2Result.bottlenecks.length > 0) {
      recommendations.push(
        `Timetable Clashes: Stagger lab time slots across morning and afternoon sessions to eliminate peak collision hours.`
      )
    }
  }

  const result: LabAuditResult = {
    verdict,
    academicCycle: currentCycle,
    targetSemesters,
    metrics: {
      totalActiveLabs: activeLabs.length,
      totalWeeklySlotsAvailable,
      totalLabBlocksDemanded,
      slotUtilizationPercent,
      averageBatchSize: scopedLabOfferings.length ? Math.round(totalStudents / scopedLabOfferings.length) : 60,
      maxBatchSize: maxBatch,
    },
    layer1Sanity: {
      passed: layer1Passed,
      reasons: sanityReasons,
      workstationDeficits,
    },
    staffingAxis: {
      passed: staffingPassed,
      deficits: staffingDeficits,
      subjects: subjectStaffingAudits,
    },
    layer2Solver: layer2Result,
    recommendations,
    timestamp: new Date().toISOString(),
  }

  // Cache for 60 seconds
  cache.set(key, { expiresAt: Date.now() + 60_000, result })
  return result
}
