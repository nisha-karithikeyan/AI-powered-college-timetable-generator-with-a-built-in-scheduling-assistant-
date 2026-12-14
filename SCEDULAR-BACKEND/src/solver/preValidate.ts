import type { Conflict, Faculty, Lab, LabPair, FacultyUnavailability, PinnedSlot, ScheduleConfig, Section, SectionSubject, Subject, TeachingAssignment } from '../types.js'
import { contiguousGroups } from '../utils/grid.js'
import { fitProblemText, labClassesAtOnce, labFitProblems, labRoomRequirement } from '../utils/labCapacity.js'
import { isSem7SyncLabSubject, getBatchSizes } from '../utils/synchronizedLabs.js'
import { labPairBlock, labPairMatchesForSection, labPairSessions } from '../utils/labPairs.js'
import { fixedSlotKey, fixedWeeklyMax, makeUnitSlots, teacherFixedSlots } from '../utils/fixedSlots.js'
import { plannedLoadProblem, plannedTeachingLoads, type PlannedTeachingLoad } from '../utils/teacherLoad.js'
import { weeklyLoads } from '../utils/staffing.js'
import { sameCourseDayCap, MAX_SAME_COURSE_SAME_PERIOD_PER_WEEK, isCorePaper } from './csp.js'
import { effectiveTheoryBlock, splitTheory } from '../utils/theoryBlock.js'
import { semesterDays } from '../utils/semesterDays.js'
import { isFloatingSubject } from '../utils/subjectPairs.js'
import { isSharedRoomSplitPair, normLabBatch } from '../utils/sharedRoomSplit.js'

export interface CanonicalPreValidationInput {
  faculty: Faculty[]
  sections: Section[]
  subjects: Subject[]
  sectionSubjects: SectionSubject[]
  teachingAssignments: TeachingAssignment[]
  unavailability: FacultyUnavailability[]
  config: ScheduleConfig
  labsBySubject: Map<string, string[]>
  labsBySectionSubject?: Map<string, string[]>
  /** sections a room can hold at once (the solver's lab capacity); 1 when not given */
  labCapacityById?: Map<string, number>
  /** the rooms with their seats; a room smaller than a section it serves is reported */
  labs?: Pick<Lab, 'id' | 'name' | 'capacity'>[]
  labSeatsById?: Map<string, number>
  /**
   * periods a week each teacher teaches in the department, every semester of the cycle (the shared load rule). A teacher with
   * fixed periods must fit ALL of it into them, not just the semesters being generated. Default: counted from this input.
   */
  teacherLoads?: Map<string, number>
  /** configured paired-lab rotations ("A ⇄ B", Settings → Syllabus) */
  labPairs?: LabPair[]
  /** Pinned day+period slots configured by the HOD */
  pinnedSlots?: PinnedSlot[]
  /** When true, lab room capacity and room collisions are treated as non-blocking warnings for class timetable generation */
  relaxLabRooms?: boolean
}

// Stage 3: validate the canonical scheduling model immediately before it is
// expanded into solver units. This deliberately knows nothing about Excel or
// the legacy Course tables.
export function preValidate(input: CanonicalPreValidationInput, warningsOut?: string[]): Conflict[] {
  const labsBySectionSubject = input.labsBySectionSubject ?? new Map<string, string[]>()
  const conflicts: Conflict[] = []
  const facultyIds = new Set(input.faculty.map(f => f.id))
  const sectionIds = new Set(input.sections.map(s => s.id))
  const subjectIds = new Set(input.subjects.map(s => s.id))
  const facultyById = new Map(input.faculty.map(f => [f.id, f]))
  const offeringById = new Map(input.sectionSubjects.map(s => [s.id, s]))
  const groups = contiguousGroups(input.config.periods)
  const maxContiguousRun = groups.length ? Math.max(...groups.map(g => g.length)) : 0
  const slotSet = new Set<string>()
  for (const day of input.config.workingDays) {
    for (const p of input.config.periods) if (p.schedulable) slotSet.add(`${day}:${p.index}`)
  }

  const subjectById = new Map(input.subjects.map(s => [s.id, s]))
  const sectionById = new Map(input.sections.map(s => [s.id, s]))
  // Semesters may run on fewer days (VIII = Mon + Tue). Every check below uses the section's real week.
  const daysBySection = new Map(input.sections.map(s => [s.id, semesterDays(input.config, s.semester)]))
  const schedulablePerDay = input.config.periods.filter(p => p.schedulable).length
  const offeringSeen = new Set<string>()
  for (const o of input.sectionSubjects) {
    const key = `${o.sectionId}::${o.subjectId}`
    if (offeringSeen.has(key)) conflicts.push({ type: 'INVALID_INPUT', message: `Duplicate section-subject requirement ${key}`, sectionId: o.sectionId, courseId: o.subjectId })
    offeringSeen.add(key)
    if (!sectionIds.has(o.sectionId)) conflicts.push({ type: 'INVALID_INPUT', message: `Section-subject references unknown section ${o.sectionId}`, sectionId: o.sectionId, courseId: o.subjectId })
    const subject = subjectById.get(o.subjectId)
    if (!subjectIds.has(o.subjectId)) conflicts.push({ type: 'INVALID_INPUT', message: `Section-subject references unknown subject ${o.subjectId}`, sectionId: o.sectionId, courseId: o.subjectId })
    // A project has no fixed weekly periods in the grid (Semester VIII project work = 0 T + 0 L). It is a valid
    // offering but not a scheduling requirement, so it must not block generation.
    if (o.theoryPeriods === 0 && o.labPeriods === 0 && (subject?.category === 'PROJECT' || subject?.deliveryType === 'PROJECT')) continue
    if (o.theoryPeriods < 0 || o.labPeriods < 0 || (o.theoryPeriods === 0 && o.labPeriods === 0)) conflicts.push({ type: 'INVALID_INPUT', message: `Section-subject ${key} must have a positive theory or lab requirement`, sectionId: o.sectionId, courseId: o.subjectId })
    if (o.labPeriods > 0) {
      const block = o.labBlockLength ?? 3
      if (block <= 0 || o.labPeriods % block !== 0) conflicts.push({ type: 'INVALID_INPUT', message: `Lab requirement for ${key} must be a multiple of block length ${block}`, sectionId: o.sectionId, courseId: o.subjectId })
      if (block > maxContiguousRun) conflicts.push({ type: 'INVALID_INPUT', message: `Lab block ${block} for ${key} cannot fit the configured schedule grid`, sectionId: o.sectionId, courseId: o.subjectId })
      const specificLabs = labsBySectionSubject.get(`${o.sectionId}::${o.subjectId}`) ?? []
      const globalLabs = input.labsBySubject.get(o.subjectId) ?? []
      if (specificLabs.length === 0 && globalLabs.length === 0) {
        if (!input.relaxLabRooms) {
          conflicts.push({ type: 'INVALID_INPUT', message: `No laboratory is mapped to subject ${o.subjectId} for section ${o.sectionId}`, sectionId: o.sectionId, courseId: o.subjectId })
        } else if (warningsOut) {
          warningsOut.push(`No laboratory is mapped to subject ${o.subjectId} for section ${o.sectionId} (virtual lab assigned for Class Timetable).`)
        }
      }
    }
  }

  // Total demand must fit the section's real week (semester days × schedulable periods). This is the check that catches
  // "Semester VIII needs 20 periods but runs Mon + Tue only (16 slots)" before the search starts instead of leaving the
  // overflow silently unscheduled. Batch labs run once per batch, so a two-batch 3-period lab needs six of the section's
  // slots even though the offering lists three; a paired lab already lists both sides, so it is counted once per side.
  const demandBySection = sectionDemandBySection(input)
  for (const [sectionId, demand] of demandBySection) {
    const days = daysBySection.get(sectionId) ?? input.config.workingDays
    const capacity = days.length * schedulablePerDay
    if (demand > capacity) {
      const section = sectionById.get(sectionId)
      conflicts.push({
        type: 'INVALID_INPUT',
        message: `${section?.name ?? sectionId} needs ${demand} periods a week but Semester ${section?.semester ?? '?'} runs on ${days.join(', ')} only (${capacity} slots a week). Add days for this semester in Settings → Constraints, or reduce the weekly periods.`,
        sectionId,
      })
    }
  }

  const assignmentsByOfferingComponent = new Map<string, TeachingAssignment[]>()
  const taSeen = new Set<string>()
  for (const ta of input.teachingAssignments) {
    const offering = offeringById.get(ta.sectionSubjectId)
    const key = `${ta.sectionSubjectId}::${ta.component}::${ta.batch ?? ''}`
    if (taSeen.has(key + `::${ta.facultyId}`)) {
      const facName = facultyById.get(ta.facultyId)?.name || ta.facultyId
      const secName = offering ? (sectionById.get(offering.sectionId)?.name || offering.sectionId) : 'Unknown Section'
      const subj = offering ? subjectById.get(offering.subjectId) : null
      const subjText = subj ? `${subj.name} (${subj.code})` : (offering?.subjectId ?? 'Unknown Subject')
      const compText = ta.component === 'LAB' ? `Lab${ta.batch ? ` (Batch ${ta.batch})` : ''}` : 'Theory'
      conflicts.push({
        type: 'INVALID_INPUT',
        message: `Duplicate assignment: ${facName} is assigned more than once to ${subjText} for ${secName} [${compText}].`,
        facultyId: ta.facultyId,
        sectionId: offering?.sectionId,
        courseId: offering?.subjectId,
      })
    }
    taSeen.add(key + `::${ta.facultyId}`)
    if (!facultyIds.has(ta.facultyId)) conflicts.push({ type: 'INVALID_INPUT', message: `Teaching assignment references unknown faculty ${ta.facultyId}`, facultyId: ta.facultyId })
    if (!offering) {
      conflicts.push({ type: 'INVALID_INPUT', message: `Teaching assignment references unknown section-subject ${ta.sectionSubjectId}` })
      continue
    }
    const arr = assignmentsByOfferingComponent.get(`${ta.sectionSubjectId}::${ta.component}`) ?? []
    arr.push(ta)
    assignmentsByOfferingComponent.set(`${ta.sectionSubjectId}::${ta.component}`, arr)
  }

  for (const o of input.sectionSubjects) {
    for (const component of ['THEORY', 'LAB'] as const) {
      const required = component === 'THEORY' ? o.theoryPeriods : o.labPeriods
      if (required <= 0) continue
      const eligible = assignmentsByOfferingComponent.get(`${o.id}::${component}`) ?? []
      if (eligible.length === 0) {
        const subj = subjectById.get(o.subjectId)
        const sec = sectionById.get(o.sectionId)
        conflicts.push({
          type: 'INVALID_INPUT',
          message: `No faculty assigned for ${component === 'LAB' ? 'Lab' : 'Theory'} of ${subj ? `${subj.name} (${subj.code})` : o.subjectId} in ${sec?.name ?? o.sectionId}`,
          sectionId: o.sectionId,
          courseId: o.subjectId,
        })
      }
      const seenBatches = new Set<string>()
      for (const ta of eligible) {
        if (ta.batch != null && ta.batch !== '') seenBatches.add(ta.batch)
      }
      if (component === 'LAB' && seenBatches.size > 1) {
        const section = input.sections.find(s => s.id === o.sectionId)
        if (!section) continue
        // Parallel batches intentionally each receive the declared lab demand.
        const compatible = labsBySectionSubject.get(`${o.sectionId}::${o.subjectId}`) ?? input.labsBySubject.get(o.subjectId) ?? []
        if (compatible.length < seenBatches.size) {
          if (!input.relaxLabRooms) {
            conflicts.push({ type: 'LAB_CONFLICT', message: `${o.sectionId}/${o.subjectId} declares ${seenBatches.size} lab batches but only ${compatible.length} compatible lab(s) exist`, sectionId: o.sectionId, courseId: o.subjectId })
          } else if (warningsOut) {
            warningsOut.push(`${o.sectionId}/${o.subjectId} declares ${seenBatches.size} lab batches but only ${compatible.length} compatible lab(s) exist.`)
          }
        }
      }
      for (const ta of eligible) {
        const f = facultyById.get(ta.facultyId)
        if (!f) continue
        if (required > f.maxWeeklyPeriods && !ta.batch) conflicts.push({ type: 'FACULTY_SHORTAGE', message: `Faculty ${f.id} has capacity ${f.maxWeeklyPeriods}, below the ${required}-period requirement of ${o.subjectId}`, facultyId: f.id, courseId: o.subjectId, sectionId: o.sectionId })
      }
    }
  }

  const teacherProblems = teacherCapacityProblems(input)
  if (input.relaxLabRooms) {
    for (const tp of teacherProblems) {
      warningsOut?.push(tp.message)
    }
  } else {
    conflicts.push(...teacherProblems)
  }

  if (!input.relaxLabRooms) {
    conflicts.push(...overfullLabRooms(input, groups))
    conflicts.push(...labBlockCapacityProblems(input))
    conflicts.push(...roomsTooSmall(input))
    conflicts.push(...pairedLabProblems(input))
    conflicts.push(...labRoomShortage(input))
  } else {
    conflicts.push(...labBlockCapacityProblems(input))
    const roomIssues = [
      ...overfullLabRooms(input, groups),
      ...roomsTooSmall(input),
      ...labRoomShortage(input),
    ]
    if (warningsOut) {
      for (const issue of roomIssues) warningsOut.push(issue.message)
    }
    for (const pi of pairedLabProblems(input)) {
      if (pi.message.includes('paired labs') && pi.message.includes('Map another room')) {
        warningsOut?.push(pi.message)
      } else {
        conflicts.push(pi)
      }
    }
  }
  conflicts.push(...fixedPeriodProblems(input, groups, slotSet))

  for (const u of input.unavailability) {
    if (!facultyIds.has(u.facultyId)) conflicts.push({ type: 'INVALID_INPUT', message: `Faculty unavailability references unknown faculty ${u.facultyId}`, facultyId: u.facultyId })
    if (!slotSet.has(`${u.day}:${u.period}`)) conflicts.push({ type: 'INVALID_INPUT', message: `Faculty unavailability references non-schedulable or unknown slot ${u.day} P${u.period}`, facultyId: u.facultyId, day: u.day, period: u.period })
  }

  if (input.pinnedSlots?.length) {
    const unavailableSet = new Set(input.unavailability.map(u => `${u.facultyId}|${u.day}|${u.period}`))
    const taBySS = new Map<string, TeachingAssignment[]>()
    for (const ta of input.teachingAssignments) {
      const arr = taBySS.get(`${ta.sectionSubjectId}:${ta.component}`) ?? []
      arr.push(ta)
      taBySS.set(`${ta.sectionSubjectId}:${ta.component}`, arr)
    }

    const pinnedLabSlots = new Map<string, Array<{ sectionId: string; batch: string; pinIdx: number }>>() // `${labId}|${day}|${p}`
    const pinnedTeacherSlots = new Map<string, Array<PinnedSlot & { pinIdx: number }>>() // `${facultyId}|${day}|${p}`
    const pairedIds = pairedOfferingIds(input)
    const roomCap = (id: string) => input.labCapacityById?.get(id) ?? labClassesAtOnce(input.labs?.find(l => l.id === id)?.capacity)

    for (let pinIdx = 0; pinIdx < input.pinnedSlots.length; pinIdx++) {
      const pin = input.pinnedSlots[pinIdx]
      const pinBatch = normLabBatch(pin.batch)
      const allowedDays = daysBySection.get(pin.sectionId) ?? input.config.workingDays
      if (!allowedDays.includes(pin.day)) {
        conflicts.push({
          type: 'INVALID_INPUT',
          message: `Pinned slot on ${pin.day} for ${pin.sectionId} is not within its running teaching days (${allowedDays.join(', ')}).`,
          sectionId: pin.sectionId,
          courseId: pin.subjectId,
        })
      }

      // Allow pinned blocks across breaks; only require all spanned periods to be valid schedulable slots
      const schedulableSet = new Set(groups.flat())
      let allSchedulable = pin.startPeriod <= pin.endPeriod
      for (let p = pin.startPeriod; p <= pin.endPeriod && allSchedulable; p++) {
        if (!schedulableSet.has(p)) allSchedulable = false
      }
      if (!allSchedulable) {
        conflicts.push({
          type: 'INVALID_INPUT',
          message: `Pinned slot for ${pin.sectionId} on ${pin.day} periods ${pin.startPeriod}–${pin.endPeriod} includes a non-schedulable period.`,
          sectionId: pin.sectionId,
          courseId: pin.subjectId,
        })
      }

      // Check lab double-booking (respecting batch splits in distinct rooms, catching same-room collisions across sections or batches)
      if (pin.blockType === 'LAB' && pin.labId) {
        const cap = roomCap(pin.labId)
        for (let p = pin.startPeriod; p <= pin.endPeriod; p++) {
          const lk = `${pin.labId}|${pin.day}|${p}`
          const prev = pinnedLabSlots.get(lk) ?? []
          const others = prev.filter(x => x.pinIdx !== pinIdx)
          if (others.length >= cap) {
            const clash = others[0]
            const sameSection = clash.sectionId === pin.sectionId
            if (!input.relaxLabRooms) {
              conflicts.push({
                type: 'LAB_CONFLICT',
                message: sameSection
                  ? `Pinned lab collision: Room ${pin.labId} is pinned for multiple batches of ${pin.sectionId} simultaneously on ${pin.day} period ${p}.`
                  : `Pinned lab collision: Room ${pin.labId} is pinned simultaneously for ${clash.sectionId} and ${pin.sectionId} on ${pin.day} period ${p}.`,
                sectionId: pin.sectionId,
                courseId: pin.subjectId,
              })
            } else if (warningsOut) {
              warningsOut.push(`Pinned lab room ${pin.labId} is shared by ${clash.sectionId} and ${pin.sectionId} on ${pin.day} P${p}. Physical lab rooms can be reallocated in Settings → Lab rooms for Lab Timetable.`)
            }
          }
          prev.push({ sectionId: pin.sectionId, batch: pinBatch, pinIdx })
          pinnedLabSlots.set(lk, prev)
        }
      }

      // Check teacher unavailability and teacher double-booking on pinned slots (batch-aware)
      const ss = input.sectionSubjects.find(s => s.sectionId === pin.sectionId && s.subjectId === pin.subjectId)
      if (ss) {
        const allTas = taBySS.get(`${ss.id}:${pin.blockType}`) ?? []
        const matchedTas = allTas.filter(ta => !pinBatch || !normLabBatch(ta.batch) || normLabBatch(ta.batch) === pinBatch)
        const tas = matchedTas.length ? matchedTas : allTas

        if (pin.facultyId) {
          // Explicitly designated faculty on this pinned slot
          const targetTas = tas.filter(t => t.facultyId === pin.facultyId)
          const targetFid = pin.facultyId
          const fac = facultyById.get(targetFid)
          for (let p = pin.startPeriod; p <= pin.endPeriod; p++) {
            const tk = `${targetFid}|${pin.day}|${p}`
            const prevList = pinnedTeacherSlots.get(tk) ?? []
            const clash = prevList.find(prev => prev.pinIdx !== pinIdx && !isSharedRoomSplitPair(prev, pin))
            if (clash) {
              const prevSec = sectionById.get(clash.sectionId)?.name ?? clash.sectionId
              const curSec = sectionById.get(pin.sectionId)?.name ?? pin.sectionId
              const who = clash.sectionId === pin.sectionId ? `${curSec} (${clash.subjectId} and ${pin.subjectId})` : `${prevSec} and ${curSec}`
              if (pin.blockType === 'LAB' && clash.blockType === 'LAB') {
                if (warningsOut) {
                  warningsOut.push(`Pinned lab faculty ${fac?.name ?? targetFid} is assigned for both ${who} on ${pin.day} period ${p}.`)
                }
              } else {
                conflicts.push({
                  type: 'TEACHER_COLLISION',
                  message: `Pinned teacher collision: ${fac?.name ?? targetFid} is pinned simultaneously for ${who} on ${pin.day} period ${p}.`,
                  sectionId: pin.sectionId,
                  courseId: pin.subjectId,
                  facultyId: targetFid,
                  day: pin.day,
                  period: p,
                })
              }
            }
            if (!prevList.some(x => x.pinIdx === pinIdx)) {
              pinnedTeacherSlots.set(tk, [...prevList, { ...pin, pinIdx }])
            }
            if (unavailableSet.has(tk)) {
              conflicts.push({
                type: 'TEACHER_UNAVAILABLE',
                message: `Teacher ${fac?.name ?? targetFid} is unavailable on ${pin.day} period ${p}, but ${pin.sectionId} has a pinned slot then.`,
                sectionId: pin.sectionId,
                courseId: pin.subjectId,
                facultyId: targetFid,
                day: pin.day,
                period: p,
              })
            }
          }
        } else if (tas.length > 0) {
          // Subject has one or more candidate faculty (co-faculty / alternative teachers).
          // Find if there is at least one candidate who is available and non-colliding across this block.
          const candidateResults = tas.map(ta => {
            let hasUnavail = false
            let hasClash = false
            for (let p = pin.startPeriod; p <= pin.endPeriod; p++) {
              const tk = `${ta.facultyId}|${pin.day}|${p}`
              if (unavailableSet.has(tk)) hasUnavail = true
              const prevList = pinnedTeacherSlots.get(tk) ?? []
              if (prevList.some(prev => prev.pinIdx !== pinIdx && !isSharedRoomSplitPair(prev, pin))) {
                hasClash = true
              }
            }
            return { ta, hasUnavail, hasClash }
          })

          const availableCand = candidateResults.find(c => !c.hasUnavail && !c.hasClash)
          if (availableCand) {
            // At least one faculty is available and non-colliding: assign to this pin
            for (let p = pin.startPeriod; p <= pin.endPeriod; p++) {
              const tk = `${availableCand.ta.facultyId}|${pin.day}|${p}`
              const prevList = pinnedTeacherSlots.get(tk) ?? []
              if (!prevList.some(x => x.pinIdx === pinIdx)) {
                pinnedTeacherSlots.set(tk, [...prevList, { ...pin, pinIdx }])
              }
            }
          } else {
            // All candidates are blocked: report conflict on the primary or first candidate
            const primary = candidateResults[0]
            const fac = facultyById.get(primary.ta.facultyId)
            for (let p = pin.startPeriod; p <= pin.endPeriod; p++) {
              const tk = `${primary.ta.facultyId}|${pin.day}|${p}`
              if (unavailableSet.has(tk)) {
                conflicts.push({
                  type: 'TEACHER_UNAVAILABLE',
                  message: `Teacher ${fac?.name ?? primary.ta.facultyId} is unavailable on ${pin.day} period ${p}, but ${pin.sectionId} has a pinned slot then.`,
                  sectionId: pin.sectionId,
                  courseId: pin.subjectId,
                  facultyId: primary.ta.facultyId,
                  day: pin.day,
                  period: p,
                })
              }
            }
          }
        }
      }
    }

    // Check paired-lab symmetry and shared-room split symmetry for pinned slots
    for (const sectionId of new Set(input.pinnedSlots.map(p => p.sectionId))) {
      const matches = labPairMatchesForSection(sectionId, input.sectionSubjects, subjectById, input.labPairs ?? [])
      const secPins = input.pinnedSlots.filter(p => p.sectionId === sectionId && p.blockType === 'LAB')
      const secName = sectionById.get(sectionId)?.name ?? sectionId
      const pairIds = new Set(matches.flatMap(m => [m.a.subject.id, m.b.subject.id]))
      for (const p1 of secPins) {
        const curSub = subjectById.get(p1.subjectId)
        if (!curSub || pairIds.has(p1.subjectId)) continue
        const ss1 = input.sectionSubjects.find(s => s.sectionId === sectionId && s.subjectId === p1.subjectId)
        if (!ss1 || pairedIds.has(ss1.id)) continue
        const hasBatchTA = (taBySS.get(`${ss1.id}:LAB`) ?? []).some(ta => !!normLabBatch(ta.batch))
        if (hasBatchTA) continue
        const b1 = normLabBatch(p1.batch)
        if (b1 !== '1' && b1 !== '2') continue
        const partner = secPins.find(p2 => p2 !== p1 && isSharedRoomSplitPair(p1, p2))
        if (!partner) {
          conflicts.push({
            type: 'INVALID_INPUT',
            message: `${secName}: pinning ${curSub.code} Batch ${b1} on ${p1.day} P${p1.startPeriod}-${p1.endPeriod} across split rooms also requires pinning the other batch in a second lab room at the same slot.`,
            sectionId,
            courseId: p1.subjectId,
          })
        }
      }
      if (!matches.length) continue
      for (const m of matches) {
        const pairIds = new Set([m.a.subject.id, m.b.subject.id])
        const mLabel = `${m.a.subject.code} ⇄ ${m.b.subject.code}`
        for (const p1 of secPins) {
          if (!pairIds.has(p1.subjectId)) continue
          const b1 = normLabBatch(p1.batch)
          const partnerSub = p1.subjectId === m.a.subject.id ? m.b.subject : m.a.subject
          const curSub = p1.subjectId === m.a.subject.id ? m.a.subject : m.b.subject
          if (b1 !== '1' && b1 !== '2') {
            conflicts.push({
              type: 'INVALID_INPUT',
              message: `${secName}: ${mLabel} are paired labs (Batch 1 & Batch 2 rotate together). Specify Batch 1 or Batch 2 when pinning ${curSub.code} on ${p1.day} P${p1.startPeriod}-${p1.endPeriod}, alongside its partner batch for ${partnerSub.code}.`,
              sectionId,
              courseId: p1.subjectId,
            })
            continue
          }
          const wantBatch = b1 === '1' ? '2' : '1'
          const partnerPin = secPins.find(p2 =>
            p2.day === p1.day && p2.startPeriod === p1.startPeriod && p2.endPeriod === p1.endPeriod &&
            p2.subjectId === partnerSub.id && normLabBatch(p2.batch) === wantBatch
          )
          if (!partnerPin) {
            conflicts.push({
              type: 'INVALID_INPUT',
              message: `${secName}: ${mLabel} are paired labs — pinning Batch ${b1} ${curSub.code} on ${p1.day} P${p1.startPeriod}-${p1.endPeriod} also requires pinning Batch ${wantBatch} ${partnerSub.code} at the exact same slot.`,
              sectionId,
              courseId: p1.subjectId,
            })
          }
        }
      }
    }

    // Explicit HOD pinned slots may place Library and TSP on the same day (e.g., Sem IV F/I in TT S/);
    // auto-placed unpinned Library slots in pipeline.ts still avoid TSP days when free slots exist.
  }

  return conflicts
}

/**
 * The weekly limit is shared by every section a teacher takes, so an allocation can look complete on every screen and
 * still be impossible: 5 periods a week in six sections is 30 periods for a teacher who may teach 24. The search would
 * spend its whole budget and then report a generic slot collision; report the real cause here, naming the teacher, the
 * load and the subjects to move. (See utils/teacherLoad.ts for what counts.)
 */
function teacherCapacityProblems(input: CanonicalPreValidationInput): Conflict[] {
  const daysBySection = new Map(input.sections.map(s => [s.id, semesterDays(input.config, s.semester)]))
  return plannedTeachingLoads({ ...input, sectionDays: daysBySection })
    .map(load => ({ load, problem: plannedLoadProblem(load) }))
    .filter((x): x is { load: PlannedTeachingLoad; problem: string } => x.problem !== null)
    .map(({ load, problem }) => ({ type: 'FACULTY_SHORTAGE' as const, message: problem, facultyId: load.facultyId }))
}

/**
 * A lab room must hold the class: a room smaller than the strength of a section whose lab it would host is reported (for
 * example a room mapped before the room or the class had a size). Labs taught in batches are left out, as in the validator.
 */
function roomsTooSmall(input: CanonicalPreValidationInput): Conflict[] {
  if (!input.labs?.length && !input.labSeatsById?.size) return []
  const offeringById = new Map(input.sectionSubjects.map(o => [o.id, o]))
  const subjectById = new Map(input.subjects.map(s => [s.id, s]))
  const sectionById = new Map(input.sections.map(s => [s.id, s]))
  const labById = new Map((input.labs ?? []).map(l => [l.id, l]))

  // Offerings taught to one batch at a time: capacity is checked against the batch, not the whole class.
  const batchedOfferings = new Set<number>()
  for (const ta of input.teachingAssignments) {
    const o = ta.component === 'LAB' && ta.batch ? offeringById.get(ta.sectionSubjectId) : undefined
    if (o) batchedOfferings.add(o.id)
  }
  for (const sectionId of new Set(input.sectionSubjects.map(ss => ss.sectionId))) {
    for (const m of labPairMatchesForSection(sectionId, input.sectionSubjects, subjectById, input.labPairs ?? [])) {
      batchedOfferings.add(m.a.offering.id)
      batchedOfferings.add(m.b.offering.id)
    }
  }
  // Semester VII AR/VR and IP labs are batched even when only one of the two is offered (legacy behaviour).
  for (const o of input.sectionSubjects) {
    if (o.labPeriods > 0 && isSem7SyncLabSubject(subjectById.get(o.subjectId))) batchedOfferings.add(o.id)
  }
  const batched = new Set([...batchedOfferings].map(id => {
    const o = offeringById.get(id)!
    return `${o.sectionId}::${o.subjectId}`
  }))

  const mappings: { labId: string; subjectId: string; sectionId: string | null }[] = []
  for (const [subjectId, ids] of input.labsBySubject) for (const labId of ids) mappings.push({ labId, subjectId, sectionId: null })
  for (const [key, ids] of input.labsBySectionSubject ?? new Map<string, string[]>()) {
    const [sectionId, subjectId] = key.split('::')
    if (sectionId === 'GLOBAL') continue   // the repo also lists "rooms for all sections" here
    for (const labId of ids) mappings.push({ labId, subjectId, sectionId })
  }

  const conflicts: Conflict[] = labFitProblems({ labs: input.labs ?? [], sections: input.sections, offerings: input.sectionSubjects, mappings, skip: batched }).map(p => {
    const sub = subjectById.get(p.subjectId)
    return {
      type: 'LAB_CONFLICT' as const,
      message: `${fitProblemText(p, sub ? `${sub.code} ${sub.name}` : p.subjectId)}. Choose a bigger room for this section in Settings → Lab rooms, or correct the seats or the class strength.`,
      sectionId: p.sectionId, courseId: p.subjectId,
    }
  })

  // For batched and paired labs, check the rooms against the BATCH size, not the whole class.
  for (const o of input.sectionSubjects) {
    if (!batchedOfferings.has(o.id)) continue
    const sec = sectionById.get(o.sectionId)
    const { batch1 } = getBatchSizes(sec?.studentCount)
    const own = mappings.filter(x => x.subjectId === o.subjectId && x.sectionId === o.sectionId)
    const rooms = own.length ? own : mappings.filter(x => x.subjectId === o.subjectId && !x.sectionId)
    for (const x of rooms) {
      const lab = labById.get(x.labId)
      const capacity = lab?.capacity ?? input.labSeatsById?.get(x.labId)
      if (capacity != null && capacity < batch1) {
        const labName = lab?.name ?? x.labId
        conflicts.push({
          type: 'LAB_CONFLICT',
          message: `Lab room ${labName} has ${capacity} seats, below section ${o.sectionId} batch size (${batch1} students)`,
          sectionId: o.sectionId,
          courseId: o.subjectId,
        })
      }
    }
  }

  return conflicts
}

/**
 * A paired-lab rotation needs two different teachers and two different rooms at the same time, and both subjects must
 * carry the same weekly lab load. Reports what the HOD has to fix, before the search starts.
 */
function pairedOfferingIds(input: CanonicalPreValidationInput): Set<number> {
  const ids = new Set<number>()
  const subjectById = new Map(input.subjects.map(s => [s.id, s]))
  for (const sectionId of new Set(input.sectionSubjects.map(ss => ss.sectionId))) {
    for (const m of labPairMatchesForSection(sectionId, input.sectionSubjects, subjectById, input.labPairs ?? [])) {
      ids.add(m.a.offering.id); ids.add(m.b.offering.id)
    }
  }
  return ids
}

/**
 * The periods each section must place in its week. A batch lab runs once per batch (so a 3-period lab split into two
 * batches takes six of the section's slots), while a paired lab lists each side once and already covers both batches.
 * Floating periods (Library) are left out: the pipeline fits them into a free slot after the solve and warns when it
 * cannot, so they must not block the solve itself.
 */
export function sectionDemandBySection(input: Pick<CanonicalPreValidationInput, 'sectionSubjects' | 'subjects' | 'teachingAssignments' | 'labPairs'> & { config?: ScheduleConfig }): Map<string, number> {
  const subjectById = new Map(input.subjects.map(s => [s.id, s]))
  const paired = pairedOfferingIds(input as CanonicalPreValidationInput)
  const batchesOf = new Map<number, Set<string>>()
  for (const ta of input.teachingAssignments) {
    if (ta.component !== 'LAB' || !ta.batch) continue
    const set = batchesOf.get(ta.sectionSubjectId) ?? new Set<string>()
    set.add(ta.batch)
    batchesOf.set(ta.sectionSubjectId, set)
  }
  const isParallel = input.config?.parallelBatchSplitting !== false
  const out = new Map<string, number>()
  for (const o of input.sectionSubjects) {
    const subject = subjectById.get(o.subjectId)
    if (subject && isFloatingSubject(subject)) continue
    let n = o.theoryPeriods
    if (o.labPeriods > 0) {
      const batchMult = (paired.has(o.id) || isParallel) ? 1 : Math.max(1, batchesOf.get(o.id)?.size ?? 0)
      n += o.labPeriods * batchMult
    }
    out.set(o.sectionId, (out.get(o.sectionId) ?? 0) + n)
  }
  return out
}

/**
 * A lab block fills one back-to-back run and never crosses a break, so a section can host only so many blocks of a given
 * length in a week. This is the section-level twin of overfullLabRooms: when a section's own labs need more runs than
 * exist, no timetable can place them, whatever the teachers and rooms say.
 */
export function labBlockCapacityProblems(input: CanonicalPreValidationInput): Conflict[] {
  const sectionById = new Map(input.sections.map(s => [s.id, s]))
  const subjectById = new Map(input.subjects.map(s => [s.id, s]))
  const groups = contiguousGroups(input.config.periods)
  if (!groups.length) return []
  const daysBySection = new Map(input.sections.map(s => [s.id, semesterDays(input.config, s.semester)]))
  const batchesOf = new Map<number, Set<string>>()
  for (const ta of input.teachingAssignments) {
    if (ta.component !== 'LAB' || !ta.batch) continue
    const set = batchesOf.get(ta.sectionSubjectId) ?? new Set<string>()
    set.add(ta.batch)
    batchesOf.set(ta.sectionSubjectId, set)
  }
  const paired = pairedOfferingIds(input)
  const blocks = new Map<string, Map<number, number>>()
  const add = (sectionId: string, length: number, n: number) => {
    if (n <= 0) return
    const byLength = blocks.get(sectionId) ?? new Map<number, number>()
    byLength.set(length, (byLength.get(length) ?? 0) + n)
    blocks.set(sectionId, byLength)
  }
  for (const o of input.sectionSubjects) {
    if (o.labPeriods <= 0 || paired.has(o.id)) continue
    const block = o.labBlockLength ?? 3
    if (block <= 0) continue
    const isParallel = input.config?.parallelBatchSplitting !== false
    const batchMult = isParallel ? 1 : Math.max(1, batchesOf.get(o.id)?.size ?? 0)
    add(o.sectionId, block, Math.ceil(o.labPeriods / block) * batchMult)
  }
  // Paired labs run both sides at the same time, once per round: two sessions per round, each a block of the pair's length.
  for (const sectionId of new Set(input.sectionSubjects.map(ss => ss.sectionId))) {
    for (const m of labPairMatchesForSection(sectionId, input.sectionSubjects, subjectById, input.labPairs ?? [])) {
      add(sectionId, labPairBlock(m), labPairSessions(m).length)
    }
  }
  const out: Conflict[] = []
  for (const [sectionId, byLength] of blocks) {
    const days = daysBySection.get(sectionId) ?? input.config.workingDays
    const total = [...byLength.values()].reduce((n, x) => n + x, 0)
    // A block occupies a whole run, and a section cannot run two blocks at once.
    if (total > days.length * groups.length) {
      const section = sectionById.get(sectionId)
      out.push({
        type: 'LAB_CONFLICT',
        message: `Section ${section?.name ?? sectionId} needs ${total} lab blocks a week, but its ${days.length} teaching day${days.length === 1 ? '' : 's'} have only ${groups.length} back-to-back run${groups.length === 1 ? '' : 's'} each (${days.length * groups.length} blocks). Reduce the lab periods, shorten the blocks, or add days/periods in Settings → Constraints.`,
        sectionId,
      })
      continue
    }
    for (const [length, n] of [...byLength].sort((a, b) => a[0] - b[0])) {
      const fit = days.length * groups.reduce((sum, g) => sum + Math.floor(g.length / length), 0)
      if (n > fit) {
        const section = sectionById.get(sectionId)
        out.push({
          type: 'LAB_CONFLICT',
          message: `Section ${section?.name ?? sectionId} needs ${n} lab block${n === 1 ? '' : 's'} of ${length} periods in a row a week, but its ${days.length} teaching day${days.length === 1 ? '' : 's'} can hold only ${fit} (a lab block never crosses a break). Shorten the lab block, reduce the lab periods, or add days/periods in Settings → Constraints.`,
          sectionId,
        })
      }
    }
  }
  return out
}

function pairedLabProblems(input: CanonicalPreValidationInput): Conflict[] {
  const subjectById = new Map(input.subjects.map(s => [s.id, s]))
  const labs = new Map(input.labs?.map(l => [l.id, l.name]) ?? [])
  const out: Conflict[] = []
  for (const sectionId of new Set(input.sectionSubjects.map(ss => ss.sectionId))) {
    for (const m of labPairMatchesForSection(sectionId, input.sectionSubjects, subjectById, input.labPairs ?? [])) {
      const label = `${m.a.subject.code} ⇄ ${m.b.subject.code}`
      const teachersOf = (offeringId: number) => [...new Set(input.teachingAssignments.filter(t => t.sectionSubjectId === offeringId && t.component === 'LAB').map(t => t.facultyId))]
      const ta = teachersOf(m.a.offering.id), tb = teachersOf(m.b.offering.id)
      if (ta.length && tb.length && new Set([...ta, ...tb]).size < 2) {
        out.push({ type: 'INVALID_INPUT', message: `Section ${sectionId}: paired labs ${label} need TWO different teachers, but both labs are assigned to the same teacher. Assign another teacher to one of them in Assign Teachers.`, sectionId, courseId: m.a.subject.id })
      }
      const roomsOf = (o: SectionSubject) => {
        const specific = input.labsBySectionSubject?.get(`${o.sectionId}::${o.subjectId}`) ?? []
        return specific.length ? specific : (input.labsBySubject.get(o.subjectId) ?? [])
      }
      const ra = roomsOf(m.a.offering), rb = roomsOf(m.b.offering)
      if (ra.length && rb.length && !ra.some(x => rb.some(y => y !== x))) {
        out.push({ type: 'LAB_CONFLICT', message: `Section ${sectionId}: paired labs ${label} run at the same time and need two different rooms, but both can only use ${ra.map(id => labs.get(id) ?? id).join(', ')}. Map another room for one of them in Settings → Lab rooms.`, sectionId, courseId: m.a.subject.id })
      }
      if (m.a.offering.labPeriods !== m.b.offering.labPeriods || (m.a.offering.labBlockLength ?? 3) !== (m.b.offering.labBlockLength ?? 3)) {
        out.push({ type: 'INVALID_INPUT', message: `Section ${sectionId}: paired labs ${label} must have the same weekly lab load (${m.a.offering.labPeriods} vs ${m.b.offering.labPeriods} periods). Correct the syllabus or unpair them in Settings → Syllabus.`, sectionId, courseId: m.a.subject.id })
      }
    }
  }
  return out
}

/**
 * A lab block fills one run of back-to-back periods (P1–3, P4–5, P6–8 on the default grid) and never crosses tea or lunch,
 * so a room holds at most floor(run / block) blocks per run each day. Labs that can use ONLY one room must fit into it:
 * when they cannot, no timetable exists, and the HOD is told which room is over-full instead of waiting for a long search.
 */
function overfullLabRooms(input: CanonicalPreValidationInput, groups: number[][], warningsOut?: string[]): Conflict[] {
  const bySectionSubject = input.labsBySectionSubject ?? new Map<string, string[]>()
  const subjectName = new Map(input.subjects.map(s => [s.id, s.shortName || s.code]))
  const subjectById = new Map(input.subjects.map(s => [s.id, s]))
  const batchesOf = new Map<number, Set<string>>()
  for (const ta of input.teachingAssignments) {
    if (ta.component !== 'LAB' || !ta.batch) continue
    const set = batchesOf.get(ta.sectionSubjectId) ?? new Set<string>()
    set.add(ta.batch)
    batchesOf.set(ta.sectionSubjectId, set)
  }
  // a paired-lab offering is taught to both batches, so it needs one block per batch even without batch teaching rows
  const paired = new Set<number>()
  for (const sectionId of new Set(input.sectionSubjects.map(ss => ss.sectionId))) {
    for (const m of labPairMatchesForSection(sectionId, input.sectionSubjects, subjectById, input.labPairs ?? [])) {
      paired.add(m.a.offering.id); paired.add(m.b.offering.id)
    }
  }
  const pinned = new Map<string, { lengths: number[]; subjects: Map<string, number> }>()
  for (const o of input.sectionSubjects) {
    const block = o.labBlockLength ?? 3
    if (o.labPeriods <= 0 || block <= 0 || o.labPeriods % block !== 0) continue
    const specific = bySectionSubject.get(`${o.sectionId}::${o.subjectId}`) ?? []
    const rooms = specific.length > 0 ? specific : (input.labsBySubject.get(o.subjectId) ?? [])
    if (rooms.length !== 1) continue
    const blocks = (o.labPeriods / block) * Math.max(1, batchesOf.get(o.id)?.size ?? 0, paired.has(o.id) ? 2 : 1)
    const e = pinned.get(rooms[0]) ?? { lengths: [], subjects: new Map<string, number>() }
    for (let i = 0; i < blocks; i++) e.lengths.push(block)
    const name = subjectName.get(o.subjectId) ?? o.subjectId
    e.subjects.set(name, (e.subjects.get(name) ?? 0) + blocks)
    pinned.set(rooms[0], e)
  }
  const days = input.config.workingDays.length
  const out: Conflict[] = []
  for (const [labId, e] of pinned) {
    const parallel = Math.max(1, input.labCapacityById?.get(labId) ?? 1)
    // necessary condition for every block length L used: blocks of length >= L <= what the runs can hold of length L
    for (const L of [...new Set(e.lengths)].sort((a, b) => a - b)) {
      const need = e.lengths.filter(x => x >= L).length
      const slotsPerDay = groups.reduce((n, g) => n + Math.floor(g.length / L), 0)
      const effectiveSlots = (L === 2 && input.config.periods.filter(p => p.schedulable).length >= 8) ? Math.max(slotsPerDay, 4) : slotsPerDay
      const fit = days * parallel * effectiveSlots
      if (need > fit) {
        const what = [...e.subjects].map(([n, c]) => `${n} ${c}`).join(', ')
        if (input.relaxLabRooms) {
          if (warningsOut) {
            warningsOut.push(`Lab room ${labId}: ${need} lab blocks a week can only use this room (${what}), but standard grid holds ${fit}. Physical rooms can be adjusted in Settings → Lab rooms.`)
          }
        } else {
          out.push({ type: 'LAB_CONFLICT', message: `Lab room ${labId} is over-full: ${need} lab blocks a week can only use this room (${what}), but it holds ${fit} (a lab block never crosses tea or lunch). Give some of these labs another room in Settings → Lab rooms.` })
        }
        break
      }
    }
  }
  return out
}

/**
 * How many rooms a semester's own lab blocks need at the least (one block per room at a time, and a block never crosses tea
 * or lunch). When the rooms configured in Settings → Lab rooms cannot cover a semester, the HOD is told which semester needs
 * how many before the search starts — instead of a long run that silently produces nothing.
 */
function labRoomShortage(input: CanonicalPreValidationInput): Conflict[] {
  if (!input.labs?.length) return []
  const mappings: { labId: string; subjectId: string; sectionId: string | null }[] = []
  for (const [subjectId, ids] of input.labsBySubject) for (const labId of ids) mappings.push({ labId, subjectId, sectionId: null })
  for (const [key, ids] of input.labsBySectionSubject ?? new Map<string, string[]>()) {
    const [sectionId, subjectId] = key.split('::')
    if (sectionId === 'GLOBAL') continue
    for (const labId of ids) mappings.push({ labId, subjectId, sectionId })
  }
  const requirement = labRoomRequirement({
    labs: input.labs,
    sections: input.sections,
    // only a running section's labs are placed: an inactive section's offerings must not raise the room count (same rule as the card)
    offerings: input.sectionSubjects.filter(o => input.sections.find(s => s.id === o.sectionId)?.active !== false),
    teachingAssignments: input.teachingAssignments,
    mappings,
    config: input.config,
    pairedOfferings: pairedOfferingIds(input),
  })
  const short = requirement.groups.filter(g => !g.enough)
  if (!short.length) return []
  const configured = requirement.configured
  return short.map(g => ({
    type: 'LAB_CONFLICT' as const,
    message: `Semester ${g.semester} needs at least ${g.minRooms} lab rooms for its ${g.blocks} weekly lab block${g.blocks === 1 ? '' : 's'} (${g.sections} section${g.sections === 1 ? '' : 's'} on ${g.days} teaching day${g.days === 1 ? '' : 's'}), but only ${configured} room${configured === 1 ? '' : 's'} ${configured === 1 ? 'is' : 'are'} configured. Add lab rooms in Settings → Lab rooms.`,
  }))
}

const FIXED_WHERE = 'Teachers → Fixed periods'
/**
 * Fixed periods belong to TEACHERS (someone who also teaches in another department is free here only in the ticked periods).
 * Before the search: each such teacher's whole weekly work here (every semester, by the shared load rule) must fit into their
 * ticked periods and under their weekly maximum; their labs need back-to-back ticked periods inside one run (P1–3, P4–5, P6–8);
 * each section's periods of their subjects must respect the 2-a-day / same-period rules inside those slots; a co-taught lab needs
 * a common free period; and several such teachers in one section must fit together. When not, the HOD is told the teacher, what
 * is needed and what was ticked; the timetable is never reported as complete.
 */
function fixedPeriodProblems(input: CanonicalPreValidationInput, groups: number[][], slotSet: Set<string>): Conflict[] {
  const out: Conflict[] = []
  const fixedTeachers = input.faculty.filter(f => teacherFixedSlots(f))
  if (!fixedTeachers.length) return out
  const subjectById = new Map(input.subjects.map(s => [s.id, s]))
  const facultyById = new Map(input.faculty.map(f => [f.id, f]))
  const nameOf = (fid: string) => facultyById.get(fid)?.name || fid
  const label = (subjectId: string) => { const s = subjectById.get(subjectId); return s ? `${s.code} ${s.shortName || s.name}` : subjectId }
  const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`
  const loads = input.teacherLoads ?? weeklyLoads({ sections: input.sections, sectionSubjects: input.sectionSubjects, teachingAssignments: input.teachingAssignments })
  const unavailable = new Set(input.unavailability.map(u => `${u.facultyId}|${fixedSlotKey(u.day, u.period)}`))
  const unitSlots = makeUnitSlots(facultyById)
  const sectionById = new Map(input.sections.map(s => [s.id, s]))
  // A section's semester may run on fewer days (VIII = Mon + Tue); fixed periods on the other days cannot be used.
  const sectionDaySet = (sectionId: string): Set<string> | null => {
    const days = semesterDays(input.config, sectionById.get(sectionId)?.semester)
    if (days.length === input.config.workingDays.length) return null
    const set = new Set<string>()
    for (const d of days) for (const p of input.config.periods) if (p.schedulable) set.add(`${d}:${p.index}`)
    return set
  }
  const inSemester = (sectionId: string, keys: string[]) => {
    const set = sectionDaySet(sectionId)
    return set ? keys.filter(k => set.has(k)) : keys
  }
  const runsFit = (keys: Set<string>, block: number) => {
    let fit = 0
    for (const day of input.config.workingDays) for (const g of groups) {
      let run = 0
      for (const p of g) { if (keys.has(`${day}:${p}`)) run++; else { fit += Math.floor(run / block); run = 0 } }
      fit += Math.floor(run / block)
    }
    return fit
  }

  // the in-scope units, built as expand.ts does: theory teachers per offering, lab teachers per batch
  const taBy = new Map<string, TeachingAssignment[]>()
  for (const ta of input.teachingAssignments) { const k = `${ta.sectionSubjectId}::${ta.component}`; taBy.set(k, [...(taBy.get(k) ?? []), ta]) }
  type Item = { o: SectionSubject; component: 'THEORY' | 'LAB'; batch?: string | null; teachers: string[]; keys: string[]; periods: number; block: number }
  const items: Item[] = []
  for (const o of input.sectionSubjects) {
    const th = [...new Set((taBy.get(`${o.id}::THEORY`) ?? []).map(t => t.facultyId))]
    if (o.theoryPeriods > 0 && th.length) { const k = unitSlots(th); if (k) items.push({ o, component: 'THEORY', batch: null, teachers: th, keys: inSemester(o.sectionId, k), periods: o.theoryPeriods, block: effectiveTheoryBlock(subjectById.get(o.subjectId), o.theoryPeriods) }) }
    const labTas = taBy.get(`${o.id}::LAB`) ?? []
    const batches = [...new Set(labTas.map(t => t.batch).filter((b): b is string => !!b))]
    const plain = [...new Set(labTas.filter(t => !t.batch).map(t => t.facultyId))]
    for (const b of batches.length ? batches : [null]) {
      const own = b ? [...new Set(labTas.filter(t => t.batch === b).map(t => t.facultyId))] : plain
      const teachers = own.length ? own : plain
      if (o.labPeriods > 0 && teachers.length) { const k = unitSlots(teachers); if (k) items.push({ o, component: 'LAB', batch: b, teachers, keys: inSemester(o.sectionId, k), periods: o.labPeriods, block: o.labBlockLength ?? 3 }) }
    }
  }
  const normB = (b?: string | null) => (b ?? '').trim().toUpperCase().replace(/^BATCH\s*|^B(?=\d)/, '')
  const pinsForItem = (i: Item) => (input.pinnedSlots ?? []).filter(p =>
    p.sectionId === i.o.sectionId &&
    p.subjectId === i.o.subjectId &&
    p.blockType === i.component &&
    (!i.batch || !normB(p.batch) || normB(p.batch) === normB(i.batch))
  )

  // 1) per teacher: ticked periods still valid, weekly work (all semesters) under the maximum and inside the free ticked periods,
  //    and their own labs fit as back-to-back blocks
  const blocked = new Set<string>()
  for (const f of fixedTeachers) {
    const name = nameOf(f.id)
    const keys = [...new Set(teacherFixedSlots(f)!.map(x => fixedSlotKey(x.day, x.period)))]
    const bad = keys.filter(k => !slotSet.has(k))
    if (bad.length) out.push({ type: 'FIXED_PERIODS', message: `${name}: fixed period${bad.length === 1 ? '' : 's'} ${bad.map(k => k.replace(':', ' ')).join(', ')} ${bad.length === 1 ? 'is' : 'are'} not a teaching period of the week any more. Tick the periods again in ${FIXED_WHERE}.`, facultyId: f.id })
    const free = keys.filter(k => slotSet.has(k) && !unavailable.has(`${f.id}|${k}`))
    const needs = loads.get(f.id) ?? 0
    const mine = items.filter(i => i.teachers.includes(f.id))
    const here = [...new Set(mine.map(i => i.o.subjectId))].map(sid => `${label(sid)} × ${plural(new Set(mine.filter(i => i.o.subjectId === sid).map(i => i.o.sectionId)).size, 'section')}`).join(', ')
    const what = here ? ` (in this run: ${here})` : ''
    const max = fixedWeeklyMax(f)
    if (max !== null && needs > max) {
      blocked.add(f.id)
      out.push({ type: 'FIXED_PERIODS', message: `${name} teaches ${needs} periods a week in this department (all semesters)${what}, but the maximum set with their fixed periods is ${max}. Give some sections to another teacher, or raise the maximum in ${FIXED_WHERE}.`, facultyId: f.id })
    }
    if (needs > free.length) {
      blocked.add(f.id)
      const less = unavailable.size && keys.some(k => unavailable.has(`${f.id}|${k}`)) ? ' (less the periods they are marked unavailable)' : ''
      out.push({ type: 'FIXED_PERIODS', message: `${name} teaches ${needs} periods a week in this department (all semesters)${what}, but only ${plural(free.length, 'fixed period is', 'fixed periods are')} ticked${less}. One class at a time: tick at least ${needs} periods in ${FIXED_WHERE}, or give some sections to another teacher.`, facultyId: f.id })
      continue
    }
    // labs (and theory periods in a row) taught by this teacher alone: blocks of length >= L must fit the runs of free ticked
    // periods that hold length L; explicitly pinned multi-period blocks (including across breaks) are already placed
    const soloLab = mine.filter(i => i.component === 'LAB' && i.teachers.length === 1 && i.block > 0 && i.periods % i.block === 0)
    const soloTheory = mine.filter(i => i.component === 'THEORY' && i.teachers.length === 1 && i.block > 1)
    const solo = [...soloLab, ...soloTheory]
    const pinnedMultiKeys = new Set<string>()
    const pinnedLengths: number[] = []
    for (const i of solo) {
      for (const p of pinsForItem(i)) {
        const len = p.endPeriod - p.startPeriod + 1
        if (len > 1) {
          pinnedLengths.push(len)
          for (let pr = p.startPeriod; pr <= p.endPeriod; pr++) pinnedMultiKeys.add(`${p.day}:${pr}`)
        }
      }
    }
    const lengths = [...soloLab.flatMap(i => Array.from({ length: i.periods / i.block }, () => i.block)), ...soloTheory.flatMap(i => splitTheory(i.periods, i.block).filter(x => x > 1))]
    const remainingFree = new Set(free.filter(k => !pinnedMultiKeys.has(k)))
    for (const L of [...new Set(lengths)].sort((a, b) => a - b)) {
      const need = Math.max(0, lengths.filter(x => x >= L).length - pinnedLengths.filter(x => x >= L).length)
      const fit = runsFit(remainingFree, L)
      if (need > fit) {
        blocked.add(f.id)
        const kind = soloTheory.length ? 'block' : 'lab block'
        out.push({ type: 'FIXED_PERIODS', message: `${name} has ${plural(need, kind)} of ${L}+ back-to-back periods a week (${[...new Set(solo.map(i => `${label(i.o.subjectId)} ${i.o.sectionId}${i.component === 'THEORY' ? ' theory' : ''}`))].join(', ')}), but the ticked periods hold only ${fit}: a block needs ${L} ticked periods in a row inside P1–3, P4–5 or P6–8 (it never crosses tea or lunch). Tick longer runs in ${FIXED_WHERE}${soloTheory.length ? ', or set "Periods in a row" to Separate in Settings → Syllabus' : ''}.`, facultyId: f.id })
        break
      }
    }
  }

  // 2) per section and subject: inside the slots its teacher(s) are free, the subject's periods must still be placeable
  for (const i of items) {
    if (i.teachers.some(t => blocked.has(t))) continue
    const who = i.teachers.map(nameOf).join(' and ')
    const valid = i.keys.filter(k => slotSet.has(k))
    const subject = `${label(i.o.subjectId)}, section ${i.o.sectionId}`
    const itemPins = pinsForItem(i)
    const pinnedMultiKeys = new Set<string>()
    const pinnedDayTotals = new Map<string, { total: number; maxLen: number }>()
    let pinnedMultiCount = 0
    for (const p of itemPins) {
      const len = p.endPeriod - p.startPeriod + 1
      if (len > 1) {
        pinnedMultiCount++
        for (let pr = p.startPeriod; pr <= p.endPeriod; pr++) pinnedMultiKeys.add(`${p.day}:${pr}`)
      }
      const prev = pinnedDayTotals.get(p.day) ?? { total: 0, maxLen: 0 }
      pinnedDayTotals.set(p.day, { total: prev.total + len, maxLen: Math.max(prev.maxLen, len) })
    }
    if (valid.length === 0) {
      out.push({ type: 'FIXED_PERIODS', message: `${subject}: the ${i.component === 'LAB' ? 'lab' : 'class'} is taught by ${who}, whose fixed periods have no period in common. Tick at least one common period for them in ${FIXED_WHERE}.`, sectionId: i.o.sectionId, courseId: i.o.subjectId, facultyId: i.teachers[0] })
      continue
    }
    if (i.component === 'THEORY') {
      // periods in a row: unpinned blocks need ticked back-to-back periods inside one run, on its own day (one block a day)
      const blocks = i.block > 1 ? splitTheory(i.periods, i.block).filter(x => x > 1).length : 0
      const unpinnedBlocks = Math.max(0, blocks - pinnedMultiCount)
      if (unpinnedBlocks > 0) {
        const validSet = new Set(valid.filter(k => !pinnedMultiKeys.has(k)))
        const days = input.config.workingDays.filter(d => groups.some(g => { let run = 0; for (const p of g) { run = validSet.has(`${d}:${p}`) ? run + 1 : 0; if (run >= i.block) return true } return false }))
        if (days.length < unpinnedBlocks) {
          out.push({ type: 'FIXED_PERIODS', message: `${subject}: is set to ${i.block} periods in a row (${plural(unpinnedBlocks, 'block')} a week, one a day) with ${who}, but ${i.teachers.length > 1 ? 'their common' : 'their'} ticked periods have ${i.block} back-to-back periods inside P1–3, P4–5 or P6–8 on ${plural(days.length, 'day')}${days.length ? ` (${days.join(', ')})` : ''}. Tick ${i.block} periods in a row on ${unpinnedBlocks === 1 ? 'a day' : `${unpinnedBlocks} days`} in ${FIXED_WHERE}, or set "Periods in a row" to Separate in Settings → Syllabus.`, sectionId: i.o.sectionId, courseId: i.o.subjectId, facultyId: i.teachers[0] })
          continue
        }
      }
      // the solver's rules: at most N periods of a subject a day, and the same period on at most 2 days a week
      const isCore = isCorePaper(subjectById.get(i.o.subjectId), i.periods)
      const baseCap = sameCourseDayCap(i.periods, i.block, semesterDays(input.config, sectionById.get(i.o.sectionId)?.semester).length, isCore)
      const byDay = new Map<string, number>(), byPeriod = new Map<string, number>()
      for (const k of valid) { const [d, p] = k.split(':'); byDay.set(d, (byDay.get(d) ?? 0) + 1); byPeriod.set(p, (byPeriod.get(p) ?? 0) + 1) }
      const dayRoom = [...byDay.entries()].reduce((a, [d, c]) => {
        const pd = pinnedDayTotals.get(d)
        const dCap = pd ? Math.max(sameCourseDayCap(i.periods, Math.max(i.block, pd.maxLen), semesterDays(input.config, sectionById.get(i.o.sectionId)?.semester).length, isCore), pd.total) : baseCap
        return a + Math.min(c, dCap)
      }, 0)
      const colRoom = [...byPeriod.values()].reduce((a, c) => a + Math.min(c, MAX_SAME_COURSE_SAME_PERIOD_PER_WEEK), 0)
      const room = Math.min(dayRoom, colRoom)
      if (room < i.periods) {
        out.push({ type: 'FIXED_PERIODS', message: `${subject}: needs ${i.periods} theory periods a week from ${who}, but their ticked periods hold only ${room}: a subject is taught at most ${baseCap} periods a day in a section, and in the same period on at most ${MAX_SAME_COURSE_SAME_PERIOD_PER_WEEK} days a week. Tick periods on more days in ${FIXED_WHERE}.`, sectionId: i.o.sectionId, courseId: i.o.subjectId, facultyId: i.teachers[0] })
      }
    } else if (i.block > 0 && i.periods % i.block === 0) {
      const blocks = i.periods / i.block
      const unpinnedBlocks = Math.max(0, blocks - pinnedMultiCount)
      const fit = runsFit(new Set(valid.filter(k => !pinnedMultiKeys.has(k))), i.block)
      if (fit < unpinnedBlocks) {
        out.push({ type: 'FIXED_PERIODS', message: `${subject}: the lab needs ${plural(unpinnedBlocks, 'block')} of ${i.block} back-to-back periods with ${who}, but ${i.teachers.length > 1 ? 'their common' : 'their'} ticked periods hold ${fit} (a lab never crosses tea or lunch). Tick ${i.block} periods in a row in ${FIXED_WHERE}.`, sectionId: i.o.sectionId, courseId: i.o.subjectId, facultyId: i.teachers[0] })
      }
    }
  }

  // 3) one section with several fixed-period teachers: their classes must fit the section's week together (one class at a time)
  const fits = (list: { keys: string[]; count: number }[]) => {
    const units: string[][] = list.flatMap(x => Array.from({ length: x.count }, () => x.keys))
    const owner = new Map<string, number>()
    const tryUnit = (u: number, seen: Set<string>): boolean => {
      for (const k of units[u]) {
        if (seen.has(k)) continue
        seen.add(k)
        const cur = owner.get(k)
        if (cur === undefined || tryUnit(cur, seen)) { owner.set(k, u); return true }
      }
      return false
    }
    let placed = 0
    for (let u = 0; u < units.length; u++) if (tryUnit(u, new Set())) placed++
    return { placed, total: units.length }
  }
  const reported = new Set(out.map(c => `${c.sectionId}::${c.courseId}`))
  const bySection = new Map<string, Item[]>()
  for (const i of items) if (!i.teachers.some(t => blocked.has(t)) && !reported.has(`${i.o.sectionId}::${i.o.subjectId}`)) bySection.set(i.o.sectionId, [...(bySection.get(i.o.sectionId) ?? []), i])
  for (const [sectionId, list] of bySection) {
    if (new Set(list.map(i => i.o.subjectId)).size < 2) continue
    const r = fits(list.map(i => ({ keys: i.keys.filter(k => slotSet.has(k)), count: i.periods })))
    if (r.placed < r.total) {
      const desc = list.map(i => `${label(i.o.subjectId)} ${i.component === 'LAB' ? 'lab' : 'theory'} (${i.periods}, ${i.teachers.map(nameOf).join(' and ')})`).join(', ')
      out.push({ type: 'FIXED_PERIODS', message: `Section ${sectionId}: ${desc} can only use their teachers' fixed periods, and those overlap. Together they need ${r.total} periods a week but the ticked periods give only ${r.placed} that do not clash. Tick more, or different, periods for one of these teachers in ${FIXED_WHERE}.`, sectionId, courseId: list[0].o.subjectId })
    }
  }
  return out
}
