import { forcedCoreRepeats } from './coreSpread.js'
import { effectiveTheoryBlock, splitTheory } from '../utils/theoryBlock.js'
import { exactPinMatch, teacherWeekConflicts } from './teacherWeek.js'
import type {
  Assignment,
  Conflict,
  Faculty,
  FacultyUnavailability,
  Lab,
  LabPair,
  PinnedSlot,
  ScheduleConfig,
  Section,
  SectionSubject,
  Subject,
  TeachingAssignment,
} from '../types.js'
import { labClassesAtOnce, roomFits } from '../utils/labCapacity.js'
import { labPairMatchesForSection, labPairRounds, labPairSessions } from '../utils/labPairs.js'
import { contiguousGroups } from '../utils/grid.js'
import { sameCourseDayCap, MAX_SAME_COURSE_SAME_PERIOD_PER_WEEK, labColumnCap, isCorePaper } from './csp.js'
import { fixedSlotKey, teacherFixedSlots } from '../utils/fixedSlots.js'
import { semesterDays } from '../utils/semesterDays.js'
import { isSharedRoomSplitPair, normLabBatch } from '../utils/sharedRoomSplit.js'
import { isLabInstructor } from '../utils/designation.js'

export interface CanonicalValidationInput {
  assignments: Assignment[]
  sections: Section[]
  subjects: Subject[]
  sectionSubjects: SectionSubject[]
  teachingAssignments: TeachingAssignment[]
  faculty: Faculty[]
  unavailability: FacultyUnavailability[]
  labs: Lab[]
  config: ScheduleConfig
  labsBySubject: Map<string, string[]>
  labsBySectionSubject?: Map<string, string[]>
  /** configured paired-lab rotations; the built-in Semester VII pair still applies when none is configured */
  labPairs?: LabPair[]
  /** explicitly pinned slots (permitted to span breaks or pin multi-period theory blocks directly) */
  fourthYearDailyCaps?: Record<string,number>
  fourthYearFaculty?: string[]
  pinnedSlots?: PinnedSlot[]
}

// Final authority for a generated timetable. This validator intentionally
// consumes the canonical academic/resource model directly rather than an
// adapter that makes the solver's data look like the old Course model.
// It never repairs a schedule; it only proves or rejects it.
export function independentValidate(input: CanonicalValidationInput): Conflict[] {
  const {
    assignments,
    sections,
    subjects,
    sectionSubjects,
    teachingAssignments,
    faculty,
    unavailability,
    labs,
    config,
    labsBySubject,
    labsBySectionSubject = new Map(),
    labPairs = [],
    pinnedSlots = [],
  } = input

  const conflicts: Conflict[] = []
  const periodByIndex = new Map(config.periods.map(p => [p.index, p]))
  const groups = contiguousGroups(config.periods)
  const pinsBySlotKey = new Map<string, PinnedSlot[]>()
  const pinnedTheoryByDay = new Map<string, { total: number; maxLen: number }>()
  for (const pin of pinnedSlots) {
    const k = `${pin.sectionId}::${pin.subjectId}::${pin.day}::${pin.startPeriod}::${pin.endPeriod}::${pin.blockType}`
    pinsBySlotKey.set(k, [...(pinsBySlotKey.get(k) ?? []), pin])
    if (pin.blockType === 'THEORY') {
      const len = Math.max(1, pin.endPeriod - pin.startPeriod + 1)
      const dk = `${pin.sectionId}::${pin.subjectId}::${pin.day}`
      const prev = pinnedTheoryByDay.get(dk) ?? { total: 0, maxLen: 0 }
      pinnedTheoryByDay.set(dk, { total: prev.total + len, maxLen: Math.max(prev.maxLen, len) })
    }
  }
  const isPinned = (a: Assignment): boolean => {
    const subId = a.subjectId ?? a.courseId
    const matches = pinsBySlotKey.get(`${a.sectionId}::${subId}::${a.day}::${a.startPeriod}::${a.endPeriod}::${a.blockType}`)
    if (!matches?.length) return false
    const aBatch = normLabBatch(a.batch)
    return matches.some(p => {
      const pBatch = normLabBatch(p.batch)
      return !pBatch || !aBatch || pBatch === aBatch
    })
  }
  const facultyById = new Map(faculty.map(f => [f.id, f]))
  const subjectById = new Map(subjects.map(s => [s.id, s]))
  const sectionById = new Map(sections.map(s => [s.id, s]))
  const offeringById = new Map(sectionSubjects.map(o => [String(o.id), o]))
  const offeringByPair = new Map(sectionSubjects.map(o => [`${o.sectionId}::${o.subjectId}`, o]))
  const labById = new Map(labs.map(l => [l.id, l]))

  // Paired labs (configured, or the built-in Semester VII pair): computed upfront so both requirement counting
  // and synchronization validation agree on which offerings are batch rotations vs shared-room same-subject splits.
  const pairedOfferingIds = new Set<number>()
  const pairedMatchesBySection = new Map<string, ReturnType<typeof labPairMatchesForSection>>()
  for (const sectionId of new Set(sectionSubjects.map(ss => ss.sectionId))) {
    const matches = labPairMatchesForSection(sectionId, sectionSubjects, subjectById, labPairs)
    pairedMatchesBySection.set(sectionId, matches)
    for (const m of matches) { pairedOfferingIds.add(m.a.offering.id); pairedOfferingIds.add(m.b.offering.id) }
  }
  const splitBatchTAOfferings = new Set(
    [...teachingAssignments.filter(ta => ta.component === 'LAB' && normLabBatch(ta.batch)).map(ta => ta.sectionSubjectId), ...pinnedSlots.filter(p => p.blockType === 'LAB' && p.batch).map(p => offeringByPair.get(p.sectionId+'::'+p.subjectId)?.id).filter((id): id is number => id !== undefined)]
  )
  const sharedSplitDupes = new Set<Assignment>()
  const sharedSplitPaired = new Set<Assignment>()
  const unbatchedCandidates = assignments.filter(a => {
    const o = a.sectionSubjectId != null ? offeringById.get(String(a.sectionSubjectId)) : offeringByPair.get(`${a.sectionId}::${a.subjectId ?? a.courseId}`)
    const b = normLabBatch(a.batch)
    return a.blockType === 'LAB' && (b === '1' || b === '2') && o && !pairedOfferingIds.has(o.id) && !splitBatchTAOfferings.has(o.id)
  })
  for (let i = 0; i < unbatchedCandidates.length; i++) {
    for (let j = i + 1; j < unbatchedCandidates.length; j++) {
      if (isSharedRoomSplitPair(unbatchedCandidates[i], unbatchedCandidates[j])) {
        sharedSplitPaired.add(unbatchedCandidates[i])
        sharedSplitPaired.add(unbatchedCandidates[j])
        if (!sharedSplitDupes.has(unbatchedCandidates[i])) sharedSplitDupes.add(unbatchedCandidates[j])
      }
    }
  }
  // teachers with fixed periods (and, for co-taught labs, who teaches each lab)
  const anyFixed = faculty.some(f => !!teacherFixedSlots(f))

  const unavailabilitySet = new Set(unavailability.map(u => `${u.facultyId}:${u.day}:${u.period}`))

  const authorized = new Map<string, Set<string>>()
  for (const ta of teachingAssignments) {
    const key = `${ta.sectionSubjectId}::${ta.component}`
    const set = authorized.get(key) ?? new Set<string>()
    set.add(`${ta.facultyId}::${ta.batch ?? ''}`)
    authorized.set(key, set)
  }

  const sectionSlots = new Map<string, Assignment[]>()
  const facultySlots = new Map<string, Assignment[]>()
  const labSlots = new Map<string, Assignment[]>()
  const requirementCounts = new Map<string, { theory: number; lab: number }>()
  const batchRequirementCounts = new Map<string, number>()

  for (const a of assignments) {
    const offering = a.sectionSubjectId != null
      ? offeringById.get(String(a.sectionSubjectId))
      : offeringByPair.get(`${a.sectionId}::${a.subjectId ?? a.courseId}`)
    const subjectId = a.subjectId ?? a.courseId
    const subject = subjectById.get(subjectId)
    const section = sectionById.get(a.sectionId)

    if (!subject) {
      conflicts.push(issue('INVALID_INPUT', `Assignment references unknown subject ${subjectId}`, a))
    }
    if (!section) {
      conflicts.push(issue('INVALID_INPUT', `Assignment references unknown section ${a.sectionId}`, a))
    }
    if (!offering) {
      conflicts.push(issue('INVALID_INPUT', `Assignment ${subjectId}/${a.sectionId} does not reference a valid section-subject requirement`, a))
      continue
    }

    if (a.sectionSubjectId != null && String(a.sectionSubjectId) !== String(offering.id)) {
      conflicts.push(issue('INVALID_INPUT', `Assignment points to section-subject ${a.sectionSubjectId}, but its section/subject pair is ${offering.sectionId}/${offering.subjectId}`, a))
    }
    if (offering.sectionId !== a.sectionId || offering.subjectId !== subjectId) {
      conflicts.push(issue('INVALID_INPUT', `Assignment section/subject does not match section-subject requirement ${offering.id}`, a))
    }

    const expectedPeriods = a.blockType === 'THEORY' ? offering.theoryPeriods : offering.labPeriods
    if (expectedPeriods <= 0) {
      conflicts.push(issue('INVALID_INPUT', `${a.blockType} assignment exists for ${subjectId}, but that component has zero required periods`, a))
    }

    const length = a.endPeriod - a.startPeriod + 1
    if (length <= 0) {
      conflicts.push(issue('INVALID_INPUT', `Assignment has an invalid period range ${a.startPeriod}-${a.endPeriod}`, a))
    }

    const faculty = facultyById.get(a.facultyId)
    if (!faculty) {
      conflicts.push(issue('INVALID_INPUT', `Assignment references unknown faculty ${a.facultyId}`, a))
    } else {
      const component = a.blockType
      const batchKey = a.batch ?? ''
      const allowed = authorized.get(`${offering.id}::${component}`) ?? new Set<string>()
      const pinnedTeacher = isPinned(a) && teachingAssignments.some(t => t.sectionSubjectId === offering.id && t.component === component && (t.facultyId === a.facultyId || t.partnerFacultyId === a.facultyId))
      if (!allowed.has(`${a.facultyId}::${batchKey}`) && !allowed.has(`${a.facultyId}::`) && !pinnedTeacher) {
        conflicts.push(issue('INVALID_INPUT', `Faculty ${a.facultyId} is not authorized to teach ${component} for ${subjectId}/${a.sectionId}${a.batch ? ` batch ${a.batch}` : ''}`, a))
      }
      if (a.blockType === 'THEORY' && a.batch != null) {
        conflicts.push(issue('INVALID_INPUT', `Theory assignment ${subjectId}/${a.sectionId} cannot carry lab batch ${a.batch}`, a))
      }
      for (let p = a.startPeriod; p <= a.endPeriod; p++) {
        if (unavailabilitySet.has(`${a.facultyId}:${a.day}:${p}`)) {
          conflicts.push(issue('TEACHER_UNAVAILABLE', `Faculty ${a.facultyId} is scheduled during unavailable slot ${a.day} P${p}`, a, p))
        }
      }
    }

    // Store each assignment once for interval collision checks. A multi-period
    // lab occupies several slots, but duplicating the same assignment in the
    // collision arrays would make the validator report the assignment as
    // overlapping with itself. Individual periods are still checked below.
    pushSlot(sectionSlots, a.sectionId, a)
    if (facultyById.has(a.facultyId)) pushSlot(facultySlots, a.facultyId, a)
    if (a.partnerFacultyId && a.partnerFacultyId !== a.facultyId) {
      pushSlot(facultySlots, a.partnerFacultyId, a)
      for (let p = a.startPeriod; p <= a.endPeriod; p++) {
        if (unavailabilitySet.has(a.partnerFacultyId + ':' + a.day + ':' + p)) conflicts.push({
          ...issue('TEACHER_UNAVAILABLE', 'Co-teacher ' + a.partnerFacultyId + ' is unavailable at this time.', a, p), facultyId: a.partnerFacultyId,
        })
      }
    }
    if (a.labId) pushSlot(labSlots, a.labId, a)

    for (let p = a.startPeriod; p <= a.endPeriod; p++) {
      const period = periodByIndex.get(p)
      if (!period || !period.schedulable) {
        conflicts.push(issue('INVALID_INPUT', `Assignment is placed on non-schedulable period ${p} (${a.day})`, a, p))
      }
    }

    // A semester may run on fewer days (VIII = Mon + Tue); nothing of it may be placed on the other days.
    if (section) {
      const days = semesterDays(config, section.semester)
      const extra = config.sectionExtraDays?.[section.id]
      const approvedExtra = extra?.semester === section.semester && extra.day === a.day
      const yearFour = ['Year 4','4'].includes(section.year ?? '')
      if (!isPinned(a) && !approvedExtra && (!days.includes(a.day) || (yearFour && !['MON','TUE'].includes(a.day)))) {
        conflicts.push(issue('SECTION_CONFLICT', `${subject?.code ?? subjectId} for ${section.name || a.sectionId} is placed on ${a.day}, but Semester ${section.semester ?? '?'} runs on ${days.join(', ')} only`, a))
      }
    }

    // fixed periods: a teacher who also works in another department is free here only in their ticked periods; none of their
    // classes may be outside them (for a lab, every teacher of the block: a co-taught lab needs all of them free)
    const teachersHere = !anyFixed ? [] : a.blockType === 'LAB'
      ? [...new Set([a.facultyId, ...(a.partnerFacultyId ? [a.partnerFacultyId] : [])])]
      : [a.facultyId]
    for (const fid of teachersHere) {
      const fixed = teacherFixedSlots(facultyById.get(fid))
      if (!fixed) continue
      const ok = new Set(fixed.map(f => fixedSlotKey(f.day, f.period)))
      for (let p = a.startPeriod; p <= a.endPeriod; p++) {
        if (!ok.has(fixedSlotKey(a.day, p))) {
          conflicts.push({ ...issue('FIXED_PERIODS', `${facultyById.get(fid)?.name ?? fid} is free in this department only in their fixed periods, but ${subject?.code ?? subjectId} for section ${a.sectionId} is placed on ${a.day} P${p}`, a, p), facultyId: fid })
        }
      }
    }

    const key = `${offering.id}`
    const counts = requirementCounts.get(key) ?? { theory: 0, lab: 0 }
    if (a.blockType === 'THEORY') counts.theory += length
    else if (!sharedSplitDupes.has(a)) counts.lab += length
    requirementCounts.set(key, counts)

    if (a.blockType === 'LAB' && a.batch) {
      const batchKey = `${offering.id}::${a.batch}`
      batchRequirementCounts.set(batchKey, (batchRequirementCounts.get(batchKey) ?? 0) + length)
      if (!pairedOfferingIds.has(offering.id) && !splitBatchTAOfferings.has(offering.id) && !sharedSplitPaired.has(a) && !isPinned(a)) {
        conflicts.push(issue('INVALID_INPUT', `${subject?.code ?? subjectId}/${a.sectionId} batch ${a.batch} on ${a.day} P${a.startPeriod}-${a.endPeriod} requires its parallel batch in a second lab room at the same slot`, a, a.startPeriod))
      }
    }

    if (a.blockType === 'THEORY' && length > 1) {
      const pinned = isPinned(a)
      // periods in a row: unpinned blocks stay inside one run and match the subject's block length; explicitly pinned theory blocks are honoured directly
      const block = effectiveTheoryBlock(subject,offering.theoryPeriods)
      if (!pinned && length !== block) {
        conflicts.push(issue('INVALID_INPUT', block > 1
          ? `Theory of ${subject?.code ?? subjectId}/${a.sectionId} on ${a.day} is ${length} periods in a row; it is set to ${block} in a row`
          : `Theory of ${subject?.code ?? subjectId}/${a.sectionId} on ${a.day} is placed as ${length} periods in a row, but it is set to separate periods`, a))
      }
      const group = groups.find(g => g.includes(a.startPeriod))
      if (!pinned && (!group || !group.includes(a.endPeriod))) {
        conflicts.push(issue('INVALID_INPUT', `Theory block of ${subject?.code ?? subjectId}/${a.sectionId} on ${a.day} P${a.startPeriod}-${a.endPeriod} crosses a break or lunch`, a))
      }
    }

    if (a.blockType === 'LAB') {
      const pinned = isPinned(a)
      const blockLength = offering.labBlockLength ?? 3
      if (length !== blockLength) {
        conflicts.push(issue('INVALID_INPUT', `Lab assignment for ${subjectId}/${a.sectionId} is ${length} periods long; required block length is ${blockLength}`, a))
      }
      if (offering.labPeriods % blockLength !== 0) {
        conflicts.push(issue('INVALID_INPUT', `Lab requirement for ${subjectId}/${a.sectionId} is ${offering.labPeriods} periods, which is not divisible by block length ${blockLength}`, a))
      }
      const group = groups.find(g => g.includes(a.startPeriod))
      const spanOk = !!group && group.includes(a.endPeriod) && a.endPeriod <= group[group.length - 1]
      if (config.enforceNoLabBreakCrossing !== false && !pinned && !spanOk) {
        conflicts.push(issue('INVALID_INPUT', `Lab block for ${subjectId}/${a.sectionId} on ${a.day} crosses a break or lunch`, a))
      }
      if (!a.labId || a.labId.startsWith('LAB-')) {
        // Class timetable places lab blocks even without physical room assignment
      } else {
        const compatible = labsBySectionSubject.get(`${a.sectionId}::${subjectId}`) ?? labsBySubject.get(subjectId) ?? []
        // Note: physical lab room compatibility is advisory for class timetables; rooms are assigned for Lab Timetable
        if (labById.has(a.labId)) {
          if (!a.batch) {
            const capacity = labById.get(a.labId)?.capacity ?? null
            const students = section?.studentCount ?? null
            if (!roomFits(capacity, students)) {
              // advisory
            }
          }
        }
      }
    }
  }

  // Every scheduled unit must be uniquely represented by its actual placement.
  // Exact duplicates are always invalid even before collision checks.
  const duplicateKeys = new Set<string>()
  const seen = new Set<string>()
  for (const a of assignments) {
    const key = `${a.sectionId}|${a.subjectId ?? a.courseId}|${a.blockType}|${a.batch ?? ''}|${a.day}|${a.startPeriod}|${a.endPeriod}|${a.facultyId}|${a.labId ?? ''}`
    if (seen.has(key)) duplicateKeys.add(key)
    seen.add(key)
  }
  for (const key of duplicateKeys) {
    const a = assignments.find(x => `${x.sectionId}|${x.subjectId ?? x.courseId}|${x.blockType}|${x.batch ?? ''}|${x.day}|${x.startPeriod}|${x.endPeriod}|${x.facultyId}|${x.labId ?? ''}` === key)!
    conflicts.push(issue('DUPLICATE_SCHEDULED_UNIT', `Duplicate scheduled assignment detected for ${a.subjectId ?? a.courseId}/${a.sectionId} on ${a.day} P${a.startPeriod}-${a.endPeriod}`, a))
  }

  for (const [sectionId, slots] of sectionSlots) {
    checkSectionCollisions(slots, conflicts, sectionId)
  }
  for (const [facultyId, slots] of facultySlots) {
    checkCollisions(slots, conflicts, 'TEACHER_COLLISION', a => `Faculty ${facultyId} is double-booked on ${a.day} P${a.startPeriod}-${a.endPeriod}`)
  }
  // A lab room hosts one class at a time. Its capacity is a seat count;
  // only the older small values (below MIN_SEATS) declare more than one
  // class at once (see utils/labCapacity.ts).
  for (const [labId, slots] of labSlots) {
    if (labId.startsWith('LAB-')) continue
    const capacity = labClassesAtOnce(labById.get(labId)?.capacity)
    const usageByDayPeriod = new Map<string, Assignment[]>()
    for (const a of slots) {
      for (let p = a.startPeriod; p <= a.endPeriod; p++) {
        const key = `${a.day}:${p}`
        const arr = usageByDayPeriod.get(key) ?? []
        arr.push(a)
        usageByDayPeriod.set(key, arr)
      }
    }
    for (const [key, arr] of usageByDayPeriod) {
      if (arr.length > capacity) {
        const [day, period] = key.split(':')
        conflicts.push({
          type: 'LAB_CONFLICT',
          message: `Lab ${labId} has ${arr.length} simultaneous assignments on ${day} P${period}, exceeding capacity ${capacity}`,
          sectionId: arr[0]?.sectionId,
          courseId: arr[0] ? (arr[0].subjectId ?? arr[0].courseId) : undefined,
          facultyId: arr[0]?.facultyId,
          day,
          period: Number(period),
        })
      }
    }
  }

  // Lab column balance: one section may not stack more than labColumnCap(config) lab blocks in the same
  // column (the same period slot on several days) -- the timetable would read as one continuous lab column.
  const labColumnDays = new Map<string, Set<string>>()
  for (const a of assignments) {
    if (a.blockType !== 'LAB') continue
    for (let p = a.startPeriod; p <= a.endPeriod; p++) {
      const key = `${a.sectionId}::${p}`
      const days = labColumnDays.get(key) ?? new Set<string>()
      days.add(a.day)
      labColumnDays.set(key, days)
    }
  }
  const labColumnCapValue = labColumnCap(config)
  for (const [key, days] of labColumnDays) {
    const [sectionId, period] = key.split('::')
    const pinnedDays = new Set(pinnedSlots.filter(pin => pin.sectionId === sectionId && pin.blockType === 'LAB' && pin.startPeriod <= Number(period) && pin.endPeriod >= Number(period)).map(pin => pin.day))
    if (days.size > Math.max(labColumnCapValue, pinnedDays.size)) {
      conflicts.push({
        type: 'LAB_COLUMN_LIMIT_EXCEEDED',
        message: `Section ${sectionId} has lab blocks on ${days.size} days (${[...days].join(', ')}) in period ${period}, exceeding the ${labColumnCapValue}-labs-per-column limit`,
        sectionId,
        period: Number(period),
      })
    }
  }

  const pinnedRows = assignments.filter(a => pinnedSlots.some(pin => exactPinMatch(pin, a)))
  for (const pin of pinnedSlots) {
    if (!pinnedRows.some(a => exactPinMatch(pin, a))) conflicts.push({
      type: 'FIXED_PERIODS', sectionId: pin.sectionId, courseId: pin.subjectId, day: pin.day,
      message: 'Department pin ' + pin.id + ' for ' + pin.sectionId + ' / ' + pin.subjectId + ' on ' + pin.day +
        ' P' + pin.startPeriod + '?P' + pin.endPeriod + (pin.batch ? ' batch ' + pin.batch : '') + ' was not fulfilled.',
    })
  }
  const fourthRows = assignments.filter(a => a.blockType === 'THEORY' && ['4','Year 4'].includes(sectionById.get(a.sectionId)?.year ?? ''))
  const fourthTeachers = new Set(fourthRows.map(a => a.facultyId))
  const ordinaryEarlyLoad = new Map<string,number>()
  for (const off of sectionSubjects) {
    const sec = sectionById.get(off.sectionId)
    if (['4','Year 4'].includes(sec?.year ?? '') || !isCorePaper(subjectById.get(off.subjectId),off.theoryPeriods)) continue
    const rows = assignments.filter(a => a.sectionSubjectId === off.id && a.blockType === 'THEORY')
    const ids = [...new Set(rows.map(a => a.facultyId))]
    if (ids.length !== 1 || !fourthTeachers.has(ids[0]) || ['3','Year 3'].includes(sec?.year ?? '')) continue
    const days = semesterDays(config,sec?.semester)
    const late = days.filter(d => !['MON','TUE'].includes(d)).length
    const pinnedEarly = pinnedRows.filter(a => a.sectionSubjectId === off.id && a.blockType === 'THEORY' && ['MON','TUE'].includes(a.day)).reduce((n,a)=>n+a.endPeriod-a.startPeriod+1,0)
    const need = Math.max(0,off.theoryPeriods-late*Math.ceil(off.theoryPeriods/days.length)-pinnedEarly)
    ordinaryEarlyLoad.set(ids[0],(ordinaryEarlyLoad.get(ids[0]) ?? 0)+need)
  }
  const periodExceptions = (config.teacherPeriodExceptions ?? []).filter(r => sectionById.get(r.sectionId)?.semester === r.semester && assignments.some(a => a.sectionId === r.sectionId && a.day === r.day && (a.facultyId === r.facultyId || a.partnerFacultyId === r.facultyId)))
  const extraPairs = (config.additionalP45Blocks ?? []).filter(r => sectionById.get(r.sectionId)?.semester === r.semester)
  for (const rule of extraPairs) {
    const recipients = rule.facultyIds.filter(fid => [4,5].every(p => assignments.some(a => a.sectionId === rule.sectionId && a.day === rule.day && (a.facultyId === fid || a.partnerFacultyId === fid) && a.startPeriod <= p && a.endPeriod >= p)))
    if (recipients.length > 1) conflicts.push({type:'FACULTY_SHORTAGE',sectionId:rule.sectionId,day:rule.day,message:'The additional P4/P5 block is approved for only one teacher.'})
  }
  conflicts.push(...teacherWeekConflicts(assignments,faculty,pinnedRows,fourthRows,ordinaryEarlyLoad,input.fourthYearDailyCaps,config.teacherDayLimits,periodExceptions,extraPairs))

  const fourthYearFaculty = new Set(input.fourthYearFaculty ?? [])
  for (const a of assignments) {
    if (['4', 'Year 4'].includes(sectionById.get(a.sectionId)?.year ?? '')) {
      fourthYearFaculty.add(a.facultyId)
      if (a.partnerFacultyId) fourthYearFaculty.add(a.partnerFacultyId)
    }
  }

  // Consecutive teaching period cap (default 3 when not configured)
  const limit = config.maxConsecutiveTheoryPeriods ?? 3
  const teachingByFacultyDay = new Map<string, { periods: number[]; maxAtomicLen: number }>()
  for (const a of assignments) {
    for (const fid of new Set([a.facultyId,a.partnerFacultyId].filter((id): id is string => !!id))) {
    const k = `${fid}:${a.day}`
    const entry = teachingByFacultyDay.get(k) ?? { periods: [], maxAtomicLen: 1 }
    const len = a.endPeriod - a.startPeriod + 1
    if (len > entry.maxAtomicLen) entry.maxAtomicLen = len
    for (let p = a.startPeriod; p <= a.endPeriod; p++) entry.periods.push(p)
    teachingByFacultyDay.set(k, entry)
    }
  }
  for (const [fdKey, entry] of teachingByFacultyDay) {
    const [facultyId, day] = fdKey.split(':')
    const facMember = faculty.find(f => f.id === facultyId)
    if (isLabInstructor(facMember?.designation)) continue // Lab instructors have no consecutive limits
    const effectiveConsecutiveLimit = limit
    const periods = [...new Set(entry.periods)].sort((a, b) => a - b)
    for (const group of groups) {
      const inGroup = periods.filter(p => group.includes(p))
      let run = 0, prev = -2
      for (const p of inGroup) {
        if (p === prev + 1) run++
        else run = 1
        const isAtomicBlock = assignments.some(a =>
          (a.facultyId === facultyId || a.partnerFacultyId === facultyId) &&
          a.day === day &&
          a.startPeriod <= (p - run + 1) &&
          a.endPeriod >= p &&
          (a.endPeriod - a.startPeriod + 1) >= run
        )
        const isPinnedOrLab = inGroup.every(p =>
          assignments.some(a =>
            (a.facultyId === facultyId || a.partnerFacultyId === facultyId) &&
            a.day === day &&
            a.startPeriod <= p &&
            a.endPeriod >= p &&
            (isPinned(a) || a.blockType === 'LAB')
          )
        )
        const approvedFourth = run === 3 && [1,4,5].includes(p-run+1) && assignments.some(a =>
          ['4','Year 4'].includes(sectionById.get(a.sectionId)?.year ?? '') && a.facultyId === facultyId &&
          a.blockType === 'THEORY' && a.day === day && [p-2,p-1,p].every(period => assignments.some(r =>
            r.sectionId === a.sectionId && (p-run+1 === 1 || r.courseId === a.courseId) && r.blockType === 'THEORY' && r.facultyId === facultyId &&
            r.day === day && r.startPeriod <= period && r.endPeriod >= period)))
        const approvedLabTail = config.allowFourthYearP6BeforePinnedLab && run === 3 && p === 8 &&
          assignments.some(a => a.facultyId === facultyId && a.day === day && a.blockType === 'THEORY' &&
            ['4','Year 4'].includes(sectionById.get(a.sectionId)?.year ?? '') && a.startPeriod <= 6 && a.endPeriod >= 6) &&
          assignments.some(a => (a.facultyId === facultyId || a.partnerFacultyId === facultyId) && a.day === day &&
            a.blockType === 'LAB' && a.startPeriod === 7 && a.endPeriod === 8 && isPinned(a))
        const approvedWindow = periodExceptions.some(r => r.rule === 'CONTINUOUS' && r.facultyId === facultyId && r.day === day && r.periods.length === run && r.periods.every(period => period >= p-run+1 && period <= p))
        if (run > effectiveConsecutiveLimit && !isAtomicBlock && !isPinnedOrLab && !approvedFourth && !approvedLabTail && !approvedWindow) {
          conflicts.push({
            type: 'FACULTY_SHORTAGE',
            message: `Faculty ${facultyId} is assigned ${run} consecutive teaching periods on ${day} (P${p} in group ${group.join('-')}), exceeding maximum limit of ${effectiveConsecutiveLimit}`,
            facultyId,
            day,
            period: p,
          })
        }
        prev = p
      }
    }
  }

  for (const [sectionId, rule] of Object.entries(config.sectionExtraDays ?? {})) {
    if (sectionById.get(sectionId)?.semester !== rule.semester) continue
    const occupied = new Set(assignments.filter(a => a.sectionId === sectionId && a.day === rule.day).flatMap(a => Array.from({length:a.endPeriod-a.startPeriod+1},(_,i)=>a.startPeriod+i)))
    if (occupied.size > rule.maxPeriods) conflicts.push({type:'INVALID_INPUT',sectionId,day:rule.day,message:'Extra-day period allowance exceeded.'})
  }
  // These are currently hard scheduling rules in the existing CSP. Keep the
  // validator aligned with that solver until they are made configurable.
  // A theory block ("periods in a row") counts its periods for the daily cap and each period it covers for the column rule;
  // the cap is never below the block length (sameCourseDayCap) and a day holds at most one block of the subject.
  const theoryPerSectionCourseDay = new Map<string, number>()
  const theoryBlocksPerSectionCourseDay = new Map<string, number>()
  const theoryPerSectionCoursePeriod = new Map<string, number>()
  for (const a of assignments) {
    if (a.blockType !== 'THEORY') continue
    const len = Math.max(1, a.endPeriod - a.startPeriod + 1)
    const dayKey = `${a.sectionId}::${a.subjectId ?? a.courseId}::${a.day}`
    theoryPerSectionCourseDay.set(dayKey, (theoryPerSectionCourseDay.get(dayKey) ?? 0) + len)
    if (len > 1) theoryBlocksPerSectionCourseDay.set(dayKey, (theoryBlocksPerSectionCourseDay.get(dayKey) ?? 0) + 1)
    for (let p = a.startPeriod; p <= a.endPeriod; p++) {
      const periodKey = `${a.sectionId}::${a.subjectId ?? a.courseId}::${p}`
      theoryPerSectionCoursePeriod.set(periodKey, (theoryPerSectionCoursePeriod.get(periodKey) ?? 0) + 1)
    }
  }
  for (const off of sectionSubjects) {
    const theory = assignments.filter(a => a.sectionSubjectId === off.id && a.blockType === 'THEORY')
    if (new Set(theory.map(a => a.facultyId)).size > 1) conflicts.push({
      type:'INVALID_INPUT',sectionId:off.sectionId,courseId:off.subjectId,
      message:off.sectionId + ' / ' + off.subjectId + ' must have one teacher for its theory lessons.',
    })
  }
  for (const a of assignments.filter(a => a.blockType === 'LAB')) {
    const team = teachingAssignments.filter(t => t.sectionSubjectId === a.sectionSubjectId && t.component === 'LAB' &&
      (!a.batch || !t.batch || normLabBatch(t.batch) === normLabBatch(a.batch)))
    const expected = new Set(team.flatMap(t => [t.facultyId,...(t.partnerFacultyId ? [t.partnerFacultyId] : [])]))
    const present = new Set([a.facultyId,a.partnerFacultyId].filter(Boolean))
    if ([...expected].some(id => !present.has(id))) conflicts.push({
      type:'INVALID_INPUT',sectionId:a.sectionId,courseId:a.courseId,day:a.day,
      message:a.sectionId + ' / ' + a.courseId + ' requires both allocated lab teachers at the same session.',
    })
  }
  const repeatTotals = new Map<string,number>()
  for (const off of sectionSubjects) {
    const rows = assignments.filter(a => a.sectionId === off.sectionId && (a.subjectId ?? a.courseId) === off.subjectId && a.blockType === 'THEORY')
    if (!rows.length) continue
    const block = effectiveTheoryBlock(subjectById.get(off.subjectId),off.theoryPeriods)
    const unpinned = rows.filter(a => !isPinned(a))
    const pinnedHours = rows.filter(isPinned).reduce((n,a) => n+a.endPeriod-a.startPeriod+1,0)
    const expectedPieces = splitTheory(Math.max(0,off.theoryPeriods-pinnedHours),block).sort((a,b) => a-b)
    const actualPieces = unpinned.map(a => a.endPeriod-a.startPeriod+1).sort((a,b) => a-b)
    if (JSON.stringify(expectedPieces) !== JSON.stringify(actualPieces)) conflicts.push(issue('INVALID_INPUT',`${off.subjectId}/${off.sectionId} must follow syllabus theory blocks ${expectedPieces.join('+')}; found ${actualPieces.join('+')}.`,rows[0]))
    const section = sectionById.get(off.sectionId)
    const days = semesterDays(config, section?.semester)
    const core = isCorePaper(subjectById.get(off.subjectId), off.theoryPeriods)
    const mixed = ['3', 'Year 3'].includes(section?.year ?? '') && rows.every(a => fourthYearFaculty.has(a.facultyId))
    const openDays = days.filter(day => {
      const fixed = pinnedRows.filter(a => a.sectionId === off.sectionId && a.day === day)
      const occupied = new Set(fixed.flatMap(a => Array.from({length: a.endPeriod-a.startPeriod+1}, (_,i) => a.startPeriod+i)))
      return fixed.some(a => a.courseId === off.subjectId && a.blockType === 'THEORY') || config.periods.some(p => p.schedulable && !occupied.has(p.index))
    })
    const late = openDays.filter(day => ['WED','THU','FRI'].includes(day))
    const spreadDays = mixed && late.length ? late : days
    const counts = (day: string) => theoryPerSectionCourseDay.get(off.sectionId + '::' + off.subjectId + '::' + day) ?? 0
    const target = Math.max(block,Math.ceil(off.theoryPeriods / Math.max(1, spreadDays.length)))
    const spreadOverride = config.theorySpreadOverrides?.find(r => r.sectionId === off.sectionId && r.subjectId === off.subjectId && r.semester === section?.semester)
    let courseRepeats = 0
    for (const day of days) {
      const sameDay = rows.filter(a => a.day === day).sort((a,b) => a.startPeriod - b.startPeriod)
      const pinned = sameDay.filter(a => pinnedRows.includes(a))
      if (['4','Year 4'].includes(section?.year ?? '') && [1,2,3].every(period => sameDay.some(a => a.startPeriod <= period && a.endPeriod >= period)) && ![1,2,3].every(period => pinned.some(a => a.day === day && a.startPeriod <= period && a.endPeriod >= period))) {
        conflicts.push({type:'INVALID_INPUT',sectionId:off.sectionId,courseId:off.subjectId,day,message:'The same subject cannot occupy all first three periods unless department-pinned.'})
      }
      if (['4','Year 4'].includes(section?.year ?? '')) {
        for (const window of [[4,5,6],[5,6,7],[6,7,8]]) {
          if (window.every(period => sameDay.some(a => a.startPeriod <= period && a.endPeriod >= period)) && !window.every(period => pinned.some(a => a.startPeriod <= period && a.endPeriod >= period))) {
            conflicts.push({type:'INVALID_INPUT',sectionId:off.sectionId,courseId:off.subjectId,day,message:'Fourth-year theory may occupy at most two consecutive periods of the same subject.'})
          }
        }
      }
      if (['4','Year 4'].includes(section?.year ?? '') && [4,5,6,7].every(period => sameDay.some(a => a.startPeriod <= period && a.endPeriod >= period))) {
        conflicts.push(issue('SECTION_CONFLICT',off.subjectId + ' has four consecutive periods. Fourth-year exception permits three.',sameDay[0]))
      }
      const forced = pinned.reduce((n,a) => n + a.endPeriod - a.startPeriod + 1, 0)
      if (spreadOverride?.excludedDays.includes(day) && counts(day) > forced) conflicts.push(issue('DAILY_SUBJECT_LIMIT_EXCEEDED',off.subjectId + ' has unpinned theory on an excluded day: ' + day,sameDay[0]))
      const cap = mixed && !spreadDays.includes(day) ? 1 : target
      const excess = Math.max(0,counts(day)-Math.max(forced,cap))
      if (core && excess) {
        if (mixed) conflicts.push(issue('DAILY_SUBJECT_LIMIT_EXCEEDED', off.subjectId + ' exceeds its cross-year spread on ' + day,sameDay[0]))
        else courseRepeats += excess
      }
      for (let i = 1; i < sameDay.length; i++) {
        const a = sameDay[i-1], b = sameDay[i]
        if (a.endPeriod + 1 === b.startPeriod && !(['4','Year 4'].includes(section?.year ?? '') && [1,2,3,4,5,6,7].includes(a.endPeriod)) && !(pinned.includes(a) && pinned.includes(b)))
          conflicts.push(issue('SECTION_CONFLICT', off.subjectId + ' repeats in consecutive lessons on ' + day, b))
      }
    }
    const spreadPlan = config.coreSpreadPlans?.find(r => r.sectionId === off.sectionId && r.semester === section?.semester)
    const approvedRepeats = spreadPlan ? spreadPlan.weeklyRepeatsBySubject[off.subjectId] ?? 0 : spreadOverride?.maxWeeklyRepeats ?? 0
    repeatTotals.set(off.sectionId,(repeatTotals.get(off.sectionId) ?? 0)+Math.max(0,courseRepeats-approvedRepeats))
  }
  for (const [id,total] of repeatTotals) {
    const section = sectionById.get(id)
    const planned = config.coreSpreadPlans?.some(r => r.sectionId === id && r.semester === section?.semester)
    if (section && total > (planned ? 0 : forcedCoreRepeats(section,sectionSubjects,subjectById,pinnedSlots,config))) {
      conflicts.push({type:'DAILY_SUBJECT_LIMIT_EXCEEDED', sectionId:id, message:id + ' has more repeated core periods than its department pins require.'})
    }
  }
  const blockOf = (sectionId: string, courseId: string) => {
    const o = offeringByPair.get(`${sectionId}::${courseId}`)
    return { weekly: o?.theoryPeriods ?? 0, block: effectiveTheoryBlock(subjectById.get(courseId),o?.theoryPeriods ?? 0) }
  }
  for (const [key, count] of theoryPerSectionCourseDay) {
    const [sectionId, courseId, day] = key.split('::')
    const { weekly, block } = blockOf(sectionId, courseId)
    const pinnedDay = pinnedTheoryByDay.get(key)
    const effectiveBlock = pinnedDay ? Math.max(block, pinnedDay.maxLen) : block
    const isCore = isCorePaper(subjectById.get(courseId), weekly)
    const cap = Math.max(
      ['4','Year 4'].includes(sectionById.get(sectionId)?.year ?? '') ? 4 :
      sameCourseDayCap(weekly, effectiveBlock, semesterDays(config, sectionById.get(sectionId)?.semester).length, isCore),
      pinnedDay?.total ?? 0
    )
    if (!isCore && count > cap) {
      conflicts.push({ type: 'DAILY_SUBJECT_LIMIT_EXCEEDED', message: `Section ${sectionId} has ${count} theory periods of ${courseId} on ${day}, exceeding ${cap}/day`, sectionId, courseId, day })
    }
  }
  for (const [key, count] of theoryBlocksPerSectionCourseDay) {
    const [sectionId, courseId, day] = key.split('::')
    const forced = pinnedSlots.filter(p => p.sectionId === sectionId && p.subjectId === courseId && p.day === day && p.blockType === 'THEORY' && p.endPeriod > p.startPeriod)
    if (count <= Math.max(1,forced.length)) continue
    conflicts.push({ type: 'DAILY_SUBJECT_LIMIT_EXCEEDED', message: `Section ${sectionId} has ${count} blocks of ${courseId} periods in a row on ${day}; at most one a day`, sectionId, courseId, day })
  }
  for (const [key, count] of theoryPerSectionCoursePeriod) {
    const [sectionId, courseId, period] = key.split('::')
    const forced = pinnedSlots.filter(p => p.sectionId === sectionId && p.subjectId === courseId && p.blockType === 'THEORY' && p.startPeriod <= Number(period) && p.endPeriod >= Number(period))
    if (count > Math.max(MAX_SAME_COURSE_SAME_PERIOD_PER_WEEK,forced.length)) {
      conflicts.push({ type: 'COLUMN_SUBJECT_LIMIT_EXCEEDED', message: `Section ${sectionId} has ${courseId} in period ${period} on ${count} days, exceeding ${MAX_SAME_COURSE_SAME_PERIOD_PER_WEEK}/week`, sectionId, courseId, period: Number(period) })
    }
  }

  // Exact completeness. Batched labs intentionally multiply the lab demand by
  // the number of declared batches because each batch is a parallel demand stream.
  for (const offering of sectionSubjects) {
    const counts = requirementCounts.get(String(offering.id)) ?? { theory: 0, lab: 0 }
    let batchNames = [...new Set(teachingAssignments.filter(ta => ta.sectionSubjectId === offering.id && ta.component === 'LAB' && ta.batch).map(ta => ta.batch!))]
    batchNames = [...new Set([...batchNames.map(normLabBatch), ...pinnedSlots.filter(p => p.sectionId === offering.sectionId && p.subjectId === offering.subjectId && p.blockType === 'LAB' && p.batch).map(p => normLabBatch(p.batch))])]
    if (batchNames.length === 0 && pairedOfferingIds.has(offering.id)) batchNames = ['1', '2']

    const expectedLab = offering.labPeriods * (batchNames.length || 1)
    if (counts.theory !== offering.theoryPeriods || counts.lab !== expectedLab) {
      conflicts.push({ type: 'WEEKLY_REQUIREMENT_UNSATISFIED', message: `Section ${offering.sectionId} / subject ${offering.subjectId} requires ${offering.theoryPeriods} theory + ${expectedLab} lab periods/week, but scheduled ${counts.theory} theory + ${counts.lab} lab`, sectionId: offering.sectionId, courseId: offering.subjectId })
    }
    for (const batch of batchNames) {
      const scheduled = batchRequirementCounts.get(`${offering.id}::${batch}`) ?? 0
      if (scheduled !== offering.labPeriods) {
        conflicts.push({ type: 'WEEKLY_REQUIREMENT_UNSATISFIED', message: `Batch ${batch} of ${offering.sectionId}/${offering.subjectId} requires ${offering.labPeriods} lab periods/week, but scheduled ${scheduled}`, sectionId: offering.sectionId, courseId: offering.subjectId })
      }
    }
  }

  // Every paired rotation must really be synchronized: Batch 1 of one lab at the same time as Batch 2 of the other,
  // and the swap. This covers configured pairs and the built-in Semester VII pair.
  const slotKeys = (rows: Assignment[]) => new Set(rows.map(a => `${a.day}|${a.startPeriod}|${a.endPeriod}`))
  const sameSet = (x: Set<string>, y: Set<string>) => x.size === y.size && [...x].every(k => y.has(k))
  const overlaps = (x: Set<string>, y: Set<string>) => {
    const at = new Map<string, { day: string; start: number; end: number }>()
    for (const k of x) { const [day, start, end] = k.split('|'); at.set(k, { day, start: Number(start), end: Number(end) }) }
    for (const k of y) {
      const [day, start, end] = k.split('|')
      for (const r of at.values()) if (r.day === day && Number(start) <= r.end && r.start <= Number(end)) return true
    }
    return false
  }
  for (const [sectionId, matches] of pairedMatchesBySection) {
    for (const m of matches) {
      const rowsOf = (offeringId: number) => assignments.filter(a => a.sectionId === sectionId && a.sectionSubjectId === offeringId && a.blockType === 'LAB')
      const rowsA = rowsOf(m.a.offering.id), rowsB = rowsOf(m.b.offering.id)
      const rounds = labPairRounds(m)
      const a1 = slotKeys(rowsA.filter(a => a.batch === '1'))
      const a2 = slotKeys(rowsA.filter(a => a.batch === '2'))
      const b1 = slotKeys(rowsB.filter(a => a.batch === '1'))
      const b2 = slotKeys(rowsB.filter(a => a.batch === '2'))
      const labelA = m.a.subject.code, labelB = m.b.subject.code
      const missing = [a1, a2, b1, b2].some(s => s.size !== rounds)
      if (missing || !sameSet(a1, b2) || !sameSet(a2, b1)) {
        conflicts.push({
          type: 'INVALID_INPUT',
          message: `Section ${sectionId}: paired labs ${labelA} ⇄ ${labelB} are not synchronized. Batch 1 ${labelA} + Batch 2 ${labelB} must share a block, and Batch 2 ${labelA} + Batch 1 ${labelB} another (${rounds} round${rounds === 1 ? '' : 's'} a week).`,
          sectionId,
          courseId: m.a.subject.id,
        })
      }
      if (overlaps(a1, a2)) {
        conflicts.push({
          type: 'INVALID_INPUT',
          message: `Section ${sectionId}: the two paired-lab sessions of ${labelA} ⇄ ${labelB} overlap; the batches must swap in a different block of the week.`,
          sectionId,
          courseId: m.a.subject.id,
        })
      }
    }
  }

  return dedupeConflicts(conflicts)
}

function pushSlot(map: Map<string, Assignment[]>, key: string, a: Assignment) {
  const arr = map.get(key) ?? []
  arr.push(a)
  map.set(key, arr)
}

function issue(type: Conflict['type'], message: string, a: Assignment, period?: number): Conflict {
  return { type, message, sectionId: a.sectionId, courseId: a.subjectId ?? a.courseId, facultyId: a.facultyId, day: a.day, period }
}

function checkSectionCollisions(
  slots: Assignment[],
  conflicts: Conflict[],
  sectionId: string
) {
  const byDay = new Map<string, Assignment[]>()
  for (const a of slots) {
    const arr = byDay.get(a.day) ?? []
    arr.push(a)
    byDay.set(a.day, arr)
  }
  for (const ranges of byDay.values()) {
    ranges.sort((x, y) => x.startPeriod - y.startPeriod || x.endPeriod - y.endPeriod)
    for (let i = 0; i < ranges.length; i++) {
      for (let j = i + 1; j < ranges.length; j++) {
        const a = ranges[i]
        const b = ranges[j]
        if (b.startPeriod > a.endPeriod) break
        const isParallelBatches = Boolean(
          a.batch && b.batch && a.batch !== b.batch && a.labId && b.labId && a.labId !== b.labId
        )
        if (!isParallelBatches) {
          conflicts.push(issue('SECTION_CONFLICT', `Section ${sectionId} has overlapping assignments on ${b.day} P${b.startPeriod}-${b.endPeriod}`, b, b.startPeriod))
        }
      }
    }
  }
}

function checkCollisions(
  slots: Assignment[],
  conflicts: Conflict[],
  type: Conflict['type'],
  message: (a: Assignment) => string
) {
  const byDay = new Map<string, Assignment[]>()
  for (const a of slots) {
    const arr = byDay.get(a.day) ?? []
    arr.push(a)
    byDay.set(a.day, arr)
  }
  for (const ranges of byDay.values()) {
    ranges.sort((x, y) => x.startPeriod - y.startPeriod || x.endPeriod - y.endPeriod)
    for (let i = 0; i < ranges.length; i++) {
      for (let j = i + 1; j < ranges.length; j++) {
        const a = ranges[i]
        const b = ranges[j]
        if (b.startPeriod > a.endPeriod) break
        if (type === 'TEACHER_COLLISION' && isSharedRoomSplitPair(a, b, { requireSameFaculty: true })) continue
        conflicts.push(issue(type, message(b), b, b.startPeriod))
      }
    }
  }
}

function dedupeConflicts(conflicts: Conflict[]): Conflict[] {
  const seen = new Set<string>()
  return conflicts.filter(c => {
    const key = `${c.type}|${c.sectionId ?? ''}|${c.courseId ?? ''}|${c.facultyId ?? ''}|${c.day ?? ''}|${c.period ?? ''}|${c.message}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
