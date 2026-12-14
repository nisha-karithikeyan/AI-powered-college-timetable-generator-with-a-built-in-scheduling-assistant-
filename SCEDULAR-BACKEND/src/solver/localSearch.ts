import type {
  Assignment,
  Conflict,
  Faculty,
  FacultyUnavailability,
  Lab,
  ScheduleConfig,
  SchedulableUnit,
  Section,
  SectionSubject,
  Subject,
} from '../types.js'
import { contiguousGroups } from '../utils/grid.js'
import { labClassesAtOnce } from '../utils/labCapacity.js'
import { semesterDays } from '../utils/semesterDays.js'
import { effectiveTheoryBlock } from '../utils/theoryBlock.js'
import { isCorePaper } from '../utils/corePaper.js'
import { fixedSlotKey, teacherFixedSlots } from '../utils/fixedSlots.js'
import { labColumnCap, MAX_SAME_COURSE_SAME_PERIOD_PER_WEEK, sameCourseDayCap } from './csp.js'
import { isSharedRoomSplitPair } from '../utils/sharedRoomSplit.js'

export interface LocalSearchInput {
  units: SchedulableUnit[]
  pinnedAssignments: Assignment[]
  sections: Section[]
  subjects: Subject[]
  sectionSubjects: SectionSubject[]
  faculty: Faculty[]
  unavailability: FacultyUnavailability[]
  config: ScheduleConfig
  labs: Lab[]
  labCapacityById: Map<string, number>
  deadlineMs: number
  startSeed?: number
  validate: (assignments: Assignment[]) => Conflict[]
}

export interface LocalSearchResult {
  assignments: Assignment[]
  unscheduled: SchedulableUnit[]
  solved: boolean
}

function mulberry32(seed: number): () => number {
  let a = seed | 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface SecSlot {
  day: string
  dIdx: number
  p: number
  idx: number
}

interface SingleUnit {
  unit: SchedulableUnit
  cIdx: number
  facOpts: number[]
  /** Per slot idx in section, array of allowed faculty indices (empty if slot is blocked for this unit). */
  validFacsBySlot: number[][]
  hasRestrictions: boolean
}

interface BlockOpt {
  day: string
  dIdx: number
  pStart: number
  pEnd: number
  slotIdxs: number[]
  fIdx1: number
  fIdx2: number
  lIdx1: number
  lIdx2: number
  labId1?: string
  labId2?: string
}

interface BlockUnit {
  unit: SchedulableUnit
  cIdx: number
  isLab: boolean
  isSync: boolean
  opts: BlockOpt[]
}

/**
 * Compute consecutive theory violation count for a single (faculty, day) within contiguous period groups.
 */
function consecutiveExcess(thRow: Uint8Array, rowOffset: number, groups: number[][], maxCons: number): number {
  if (maxCons <= 0) return 0
  let excess = 0
  for (const g of groups) {
    let run = 0
    for (const p of g) {
      if (thRow[rowOffset + p] > 0) {
        run++
      } else {
        if (run > maxCons) excess += run - maxCons
        run = 0
      }
    }
    if (run > maxCons) excess += run - maxCons
  }
  return excess
}

/**
 * Simulated Annealing / Min-Conflicts local search fallback for packed multi-semester
 * or globally coupled schedules when CSP + section/pair repair hits tight resource contention.
 * Preserves all pinned slots and swaps units inside each section until hard Energy == 0
 * and the authoritative `validate` callback confirms 0 conflicts.
 */
export function localSearchRepair(input: LocalSearchInput): LocalSearchResult {
  const {
    units,
    pinnedAssignments,
    sections,
    subjects,
    sectionSubjects,
    faculty,
    unavailability,
    config,
    labs,
    labCapacityById,
    deadlineMs,
    startSeed = 1,
    validate,
  } = input

  if (units.length === 0) {
    const conflicts = validate(pinnedAssignments)
    return { assignments: pinnedAssignments, unscheduled: [], solved: conflicts.length === 0 }
  }

  const schedPeriods = config.periods.filter(p => p.schedulable).map(p => p.index)
  if (schedPeriods.length === 0) return { assignments: pinnedAssignments, unscheduled: units, solved: false }
  const groups = contiguousGroups(config.periods)
  const maxPeriod = Math.max(...schedPeriods, ...config.periods.map(p => p.index)) + 1

  const allDays = Array.from(
    new Set([
      ...config.workingDays,
      ...Object.values(config.semesterDays ?? {}).flat(),
      ...pinnedAssignments.map(p => p.day),
    ]),
  )
  const dayToIdx = new Map(allDays.map((d, i) => [d, i]))

  const secIdsList = sections.map(s => s.id)
  const secToIdx = new Map(secIdsList.map((id, i) => [id, i]))
  const secMap = new Map(sections.map(s => [s.id, s]))

  const subIdsList = Array.from(
    new Set([
      ...subjects.map(s => s.id),
      ...units.map(u => u.subjectId ?? u.courseId),
      ...pinnedAssignments.map(p => p.subjectId ?? p.courseId),
    ]),
  )
  const subToIdx = new Map(subIdsList.map((id, i) => [id, i]))
  const subMap = new Map(subjects.map(s => [s.id, s]))

  const facIdsList = faculty.map(f => f.id)
  const facToIdx = new Map(facIdsList.map((id, i) => [id, i]))
  const facMaxDaily = new Int32Array(facIdsList.length)
  for (let i = 0; i < faculty.length; i++) {
    facMaxDaily[i] = faculty[i].maxDailyPeriods ?? 6
  }

  const labIdsList = labs.map(l => l.id)
  const labToIdx = new Map(labIdsList.map((id, i) => [id, i]))
  const labCapArr = new Int32Array(labIdsList.length)
  for (let i = 0; i < labs.length; i++) {
    labCapArr[i] = labCapacityById.get(labs[i].id) ?? labClassesAtOnce(labs[i].capacity)
  }

  const unavailSet = new Set(unavailability.map(u => `${u.facultyId}|${u.day}|${u.period}`))
  const facFixedMap = new Map<string, Set<string>>()
  for (const f of faculty) {
    const fixed = teacherFixedSlots(f)
    if (fixed) facFixedMap.set(f.id, new Set(fixed.map(x => fixedSlotKey(x.day, x.period))))
  }

  const maxCons = config.maxConsecutiveTheoryPeriods && config.maxConsecutiveTheoryPeriods > 0
    ? config.maxConsecutiveTheoryPeriods
    : 0
  const lColCap = labColumnCap(config)

  // Daily cap & multi-block flags per (section, subject)
  const S = secIdsList.length
  const D = allDays.length
  const P = maxPeriod
  const F = facIdsList.length
  const L = labIdsList.length
  const C = subIdsList.length

  const courseCapArr = new Int32Array(S * C).fill(2)
  const courseHasBlockArr = new Uint8Array(S * C)
  for (const o of sectionSubjects) {
    const sIdx = secToIdx.get(o.sectionId)
    const cIdx = subToIdx.get(o.subjectId)
    if (sIdx === undefined || cIdx === undefined) continue
    const block = effectiveTheoryBlock(subMap.get(o.subjectId), o.theoryPeriods)
    const dLen = semesterDays(config, secMap.get(o.sectionId)?.semester).length
    const isCore = isCorePaper(subMap.get(o.subjectId), o.theoryPeriods)
    courseCapArr[sIdx * C + cIdx] = sameCourseDayCap(o.theoryPeriods, block, dLen, isCore)
    if (block > 1) courseHasBlockArr[sIdx * C + cIdx] = 1
  }

  // Pinned occupied slots per section
  const secPinnedOcc = new Map<string, Set<string>>()
  for (const p of pinnedAssignments) {
    let set = secPinnedOcc.get(p.sectionId)
    if (!set) {
      set = new Set()
      secPinnedOcc.set(p.sectionId, set)
    }
    for (let pr = p.startPeriod; pr <= p.endPeriod; pr++) {
      set.add(`${p.day}|${pr}`)
    }
  }

  // Free slots per section
  const secFreeSlots = new Map<string, SecSlot[]>()
  const secSlotByDayP = new Map<string, Map<string, number>>()
  for (const sec of sections) {
    const days = semesterDays(config, sec.semester)
    const occ = secPinnedOcc.get(sec.id) ?? new Set()
    const free: SecSlot[] = []
    const byDP = new Map<string, number>()
    for (const d of days) {
      const dIdx = dayToIdx.get(d)
      if (dIdx === undefined) continue
      for (const p of schedPeriods) {
        if (!occ.has(`${d}|${p}`)) {
          const idx = free.length
          free.push({ day: d, dIdx, p, idx })
          byDP.set(`${d}|${p}`, idx)
        }
      }
    }
    secFreeSlots.set(sec.id, free)
    secSlotByDayP.set(sec.id, byDP)
  }

  // Classify units per section
  const singlesBySec = new Map<string, SingleUnit[]>()
  const blocksBySec = new Map<string, BlockUnit[]>()
  for (const s of sections) {
    singlesBySec.set(s.id, [])
    blocksBySec.set(s.id, [])
  }

  const slotAllowed = (allowedSet: Set<string> | null, fId: string, day: string, pr: number): boolean => {
    if (allowedSet && !allowedSet.has(`${day}:${pr}`)) return false
    if (unavailSet.has(`${fId}|${day}|${pr}`)) return false
    const fix = facFixedMap.get(fId)
    if (fix && !fix.has(fixedSlotKey(day, pr))) return false
    return true
  }

  for (const u of units) {
    if (!secToIdx.has(u.sectionId)) continue
    const subId = u.subjectId ?? u.courseId
    const cIdx = subToIdx.get(subId) ?? 0
    const isSync = Boolean(u.blockType === 'LAB' && u.syncLab)
    const rawFacs = isSync
      ? u.syncLab!.batch1FacultyIds
      : (u.facultyIds?.length ? u.facultyIds : (u.facultyId ? [u.facultyId] : []))
    const facOpts = rawFacs.map(id => facToIdx.get(id)).filter((x): x is number => x !== undefined)
    if (facOpts.length === 0) return { assignments: pinnedAssignments, unscheduled: units, solved: false }

    const allowedSet = u.allowedSlots ? new Set(u.allowedSlots) : null
    const free = secFreeSlots.get(u.sectionId)!

    if (u.blockType === 'THEORY' && u.length === 1) {
      let anyValid = false
      let anyBlocked = false
      const validFacsBySlot: number[][] = new Array(free.length)
      for (let si = 0; si < free.length; si++) {
        const sl = free[si]
        const okFacs: number[] = []
        for (const fIdx of facOpts) {
          if (slotAllowed(allowedSet, facIdsList[fIdx], sl.day, sl.p)) okFacs.push(fIdx)
        }
        validFacsBySlot[si] = okFacs
        if (okFacs.length > 0) anyValid = true
        if (okFacs.length < facOpts.length) anyBlocked = true
      }
      if (!anyValid) return { assignments: pinnedAssignments, unscheduled: units, solved: false }
      singlesBySec.get(u.sectionId)!.push({
        unit: u,
        cIdx,
        facOpts,
        validFacsBySlot,
        hasRestrictions: anyBlocked,
      })
    } else {
      const opts: BlockOpt[] = []
      const byDP = secSlotByDayP.get(u.sectionId)!
      const days = semesterDays(config, secMap.get(u.sectionId)?.semester)
      const isLab = u.blockType === 'LAB'
      const facOpts2 = isSync
        ? u.syncLab!.batch2FacultyIds.map(id => facToIdx.get(id)).filter((x): x is number => x !== undefined)
        : [-1]
      if (isSync && facOpts2.length === 0) return { assignments: pinnedAssignments, unscheduled: units, solved: false }

      const labCands1: (string | undefined)[] = isSync
        ? (u.syncLab!.batch1LabIds?.length ? u.syncLab!.batch1LabIds : [undefined])
        : isLab
        ? (u.labIds?.length ? u.labIds : (u.labId ? [u.labId] : [undefined]))
        : [undefined]
      const labCands2: (string | undefined)[] = isSync
        ? (u.syncLab!.batch2LabIds?.length ? u.syncLab!.batch2LabIds : [undefined])
        : [undefined]

      for (const d of days) {
        const dIdx = dayToIdx.get(d)
        if (dIdx === undefined) continue
        for (const g of groups) {
          for (let k = 0; k + u.length - 1 < g.length; k++) {
            const periods = g.slice(k, k + u.length)
            let contiguous = true
            for (let m = 1; m < periods.length; m++) {
              if (periods[m] !== periods[m - 1] + 1) { contiguous = false; break }
            }
            if (!contiguous) continue
            const slotIdxs: number[] = []
            let slotsFree = true
            for (const pr of periods) {
              const sIdx = byDP.get(`${d}|${pr}`)
              if (sIdx === undefined) { slotsFree = false; break }
              slotIdxs.push(sIdx)
            }
            if (!slotsFree) continue

            for (const fIdx1 of facOpts) {
              const fId1 = facIdsList[fIdx1]
              let f1Ok = true
              for (const pr of periods) {
                if (!slotAllowed(allowedSet, fId1, d, pr)) { f1Ok = false; break }
              }
              if (!f1Ok) continue

              for (const fIdx2 of facOpts2) {
                if (isSync && fIdx1 === fIdx2) continue
                if (isSync) {
                  let f2Ok = true
                  for (const pr of periods) {
                    if (!slotAllowed(allowedSet, facIdsList[fIdx2], d, pr)) { f2Ok = false; break }
                  }
                  if (!f2Ok) continue
                }

                for (const lid1 of labCands1) {
                  const realL1 = lid1 && !lid1.startsWith('LAB-') ? (labToIdx.get(lid1) ?? -1) : -1
                  if (!isSync) {
                    opts.push({
                      day: d, dIdx, pStart: periods[0], pEnd: periods[periods.length - 1],
                      slotIdxs, fIdx1, fIdx2: -1, lIdx1: realL1, lIdx2: -1, labId1: lid1,
                    })
                  } else {
                    for (const lid2 of labCands2) {
                      if (lid1 && lid2 && lid1 === lid2) continue
                      const realL2 = lid2 && !lid2.startsWith('LAB-') ? (labToIdx.get(lid2) ?? -1) : -1
                      opts.push({
                        day: d, dIdx, pStart: periods[0], pEnd: periods[periods.length - 1],
                        slotIdxs, fIdx1, fIdx2, lIdx1: realL1, lIdx2: realL2, labId1: lid1, labId2: lid2,
                      })
                    }
                  }
                }
              }
            }
          }
        }
      }
      if (opts.length === 0) return { assignments: pinnedAssignments, unscheduled: units, solved: false }
      blocksBySec.get(u.sectionId)!.push({ unit: u, cIdx, isLab, isSync, opts })
    }
  }

  // Capacity check per section
  for (const sec of sections) {
    const free = secFreeSlots.get(sec.id)!
    const needed = singlesBySec.get(sec.id)!.length + blocksBySec.get(sec.id)!.reduce((n, b) => n + b.unit.length, 0)
    if (needed > free.length) return { assignments: pinnedAssignments, unscheduled: units, solved: false }
    // Order hardest block first (fewest opts)
    blocksBySec.get(sec.id)!.sort((a, b) => a.opts.length - b.opts.length)
  }

  // Base counts from pinned assignments
  const baseFacSlot = new Int32Array(F * D * P)
  const baseFacDay = new Int32Array(F * D)
  const baseLabSlot = new Int32Array(L * D * P)
  const baseSecLabColDay = new Int32Array(S * P * D)
  const baseCourseDay = new Int32Array(S * C * D)
  const baseCoursePer = new Int32Array(S * C * P)
  const baseCourseBlockDay = new Int32Array(S * C * D)
  const baseFacThSlot = maxCons > 0 ? new Uint8Array(F * D * P) : null

  // Dedupe pinned lab slots so shared-room B1+B2 split pairs of the same subject occupy BOTH physical
  // rooms in baseLabSlot, while sharing one teacher slot and one section lab column without inflating penalties.
  const countedSecPin = new Set<number>()
  const countedFacPin = new Set<number>()
  for (let i = 0; i < pinnedAssignments.length; i++) {
    const p = pinnedAssignments[i]
    let dupSec = false
    let dupFac = false
    for (let j = 0; j < i; j++) {
      const prev = pinnedAssignments[j]
      if (!isSharedRoomSplitPair(prev, p)) continue
      if (countedSecPin.has(j)) dupSec = true
      if (countedFacPin.has(j) && prev.facultyId === p.facultyId) dupFac = true
    }
    if (!dupSec) countedSecPin.add(i)
    if (!dupFac) countedFacPin.add(i)

    const dIdx = dayToIdx.get(p.day)
    const sIdx = secToIdx.get(p.sectionId)
    const subId = p.subjectId ?? p.courseId
    const cIdx = subToIdx.get(subId)
    const fIdx = facToIdx.get(p.facultyId)
    const lIdx = p.labId && !p.labId.startsWith('LAB-') ? labToIdx.get(p.labId) : undefined
    if (dIdx === undefined || sIdx === undefined) continue
    if (p.blockType === 'THEORY' && p.endPeriod - p.startPeriod + 1 > 1 && cIdx !== undefined) {
      baseCourseBlockDay[(sIdx * C + cIdx) * D + dIdx]++
    }
    for (let pr = p.startPeriod; pr <= p.endPeriod; pr++) {
      if (fIdx !== undefined && !dupFac) {
        baseFacSlot[(fIdx * D + dIdx) * P + pr]++
        baseFacDay[fIdx * D + dIdx]++
        if (baseFacThSlot && p.blockType === 'THEORY') baseFacThSlot[(fIdx * D + dIdx) * P + pr]++
      }
      if (lIdx !== undefined) {
        baseLabSlot[(lIdx * D + dIdx) * P + pr]++
      }
      if (p.blockType === 'LAB' && !dupSec) {
        baseSecLabColDay[(sIdx * P + pr) * D + dIdx]++
      }
      if (p.blockType === 'THEORY' && cIdx !== undefined) {
        baseCourseDay[(sIdx * C + cIdx) * D + dIdx]++
        baseCoursePer[(sIdx * C + cIdx) * P + pr]++
      }
    }
  }

  const totalUnits = units.length
  const maxIters = totalUnits > 300 ? 450_000 : 250_000
  let staleSeeds = 0
  let globalBestE = Infinity

  for (let seedOffset = 0; seedOffset < 10 && Date.now() < deadlineMs; seedOffset++) {
    const seed = startSeed + seedOffset
    const rng = mulberry32(seed)

    const facSlot = new Int32Array(baseFacSlot)
    const facDay = new Int32Array(baseFacDay)
    const labSlot = new Int32Array(baseLabSlot)
    const secLabColDay = new Int32Array(baseSecLabColDay)
    const courseDay = new Int32Array(baseCourseDay)
    const coursePer = new Int32Array(baseCoursePer)
    const courseBlockDay = new Int32Array(baseCourseBlockDay)
    const facThSlot = baseFacThSlot ? new Uint8Array(baseFacThSlot) : null

    const secSlotUnit = new Map<string, Int32Array>()
    const secSingleFac = new Map<string, Int32Array>()
    const secBlockChoice = new Map<string, Int32Array>()
    const activeTheorySecs: string[] = []
    const activeBlockSecs: string[] = []
    const multiFacSingles: { secId: string; unitIdx: number }[] = []

    let initOk = true
    for (const sec of sections) {
      const free = secFreeSlots.get(sec.id)!
      const arr = new Int32Array(free.length).fill(-1)
      const blocks = blocksBySec.get(sec.id)!
      const chosen = new Int32Array(blocks.length).fill(-1)

      // Recursive randomized placement of this section's block units into disjoint free slots
      const placeBlockRec = (bIdx: number, stepsLeft: { v: number }): boolean => {
        if (bIdx === blocks.length) return true
        if (stepsLeft.v <= 0) return false
        stepsLeft.v--
        const b = blocks[bIdx]
        const order = Array.from({ length: b.opts.length }, (_, i) => i)
        for (let i = order.length - 1; i > 0; i--) {
          const j = Math.floor(rng() * (i + 1))
          ;[order[i], order[j]] = [order[j], order[i]]
        }
        for (const oi of order) {
          const opt = b.opts[oi]
          if (opt.slotIdxs.some(si => arr[si] !== -1)) continue
          for (const si of opt.slotIdxs) arr[si] = -2 - bIdx
          chosen[bIdx] = oi
          if (placeBlockRec(bIdx + 1, stepsLeft)) return true
          for (const si of opt.slotIdxs) arr[si] = -1
          chosen[bIdx] = -1
        }
        return false
      }

      if (blocks.length > 0 && !placeBlockRec(0, { v: 2000 })) {
        initOk = false
        break
      }

      const sIdx = secToIdx.get(sec.id)!
      // Commit chosen blocks to counters
      for (let bi = 0; bi < blocks.length; bi++) {
        const b = blocks[bi]
        const opt = b.opts[chosen[bi]]
        if (!b.isLab && b.unit.length > 1) courseBlockDay[(sIdx * C + b.cIdx) * D + opt.dIdx]++
        for (let pr = opt.pStart; pr <= opt.pEnd; pr++) {
          facSlot[(opt.fIdx1 * D + opt.dIdx) * P + pr]++
          facDay[opt.fIdx1 * D + opt.dIdx]++
          if (opt.fIdx2 >= 0) {
            facSlot[(opt.fIdx2 * D + opt.dIdx) * P + pr]++
            facDay[opt.fIdx2 * D + opt.dIdx]++
          }
          if (opt.lIdx1 >= 0) labSlot[(opt.lIdx1 * D + opt.dIdx) * P + pr]++
          if (opt.lIdx2 >= 0) labSlot[(opt.lIdx2 * D + opt.dIdx) * P + pr]++
          if (b.isLab) secLabColDay[(sIdx * P + pr) * D + opt.dIdx]++
          if (!b.isLab) {
            courseDay[(sIdx * C + b.cIdx) * D + opt.dIdx]++
            coursePer[(sIdx * C + b.cIdx) * P + pr]++
            if (facThSlot) facThSlot[(opt.fIdx1 * D + opt.dIdx) * P + pr]++
          }
        }
      }

      // Place single theory units into remaining empty (-1) slots
      const singles = singlesBySec.get(sec.id)!
      const sFac = new Int32Array(singles.length)
      // Hardest restricted single units first
      const singleOrder = Array.from({ length: singles.length }, (_, i) => i).sort((a, b) => {
        if (singles[a].hasRestrictions !== singles[b].hasRestrictions) return singles[a].hasRestrictions ? -1 : 1
        return 0
      })

      for (const ui of singleOrder) {
        const su = singles[ui]
        const emptyValid: number[] = []
        for (let si = 0; si < arr.length; si++) {
          if (arr[si] === -1 && su.validFacsBySlot[si].length > 0) emptyValid.push(si)
        }
        if (emptyValid.length === 0) { initOk = false; break }
        const pickedSi = emptyValid[Math.floor(rng() * emptyValid.length)]
        const allowedF = su.validFacsBySlot[pickedSi]
        const pickedF = allowedF[Math.floor(rng() * allowedF.length)]
        arr[pickedSi] = ui
        sFac[ui] = pickedF
        const sl = free[pickedSi]
        facSlot[(pickedF * D + sl.dIdx) * P + sl.p]++
        facDay[pickedF * D + sl.dIdx]++
        courseDay[(sIdx * C + su.cIdx) * D + sl.dIdx]++
        coursePer[(sIdx * C + su.cIdx) * P + sl.p]++
        if (facThSlot) facThSlot[(pickedF * D + sl.dIdx) * P + sl.p]++
        if (su.facOpts.length > 1) multiFacSingles.push({ secId: sec.id, unitIdx: ui })
      }
      if (!initOk) break

      secSlotUnit.set(sec.id, arr)
      secSingleFac.set(sec.id, sFac)
      secBlockChoice.set(sec.id, chosen)

      const movableSlots = arr.filter(x => x >= -1).length
      if (singles.length > 0 && movableSlots >= 2) activeTheorySecs.push(sec.id)
      if (blocks.some(b => b.opts.length > 1)) activeBlockSecs.push(sec.id)
    }

    if (!initOk) continue

    // Compute exact initial energy
    let facOver = 0, facDailyOver = 0, labOver = 0, labColOver = 0, cDayOver = 0, cPerOver = 0, cBlockOver = 0, facConsOver = 0
    for (let i = 0; i < facSlot.length; i++) if (facSlot[i] > 1) facOver += facSlot[i] - 1
    for (let f = 0; f < F; f++) {
      const cap = facMaxDaily[f]
      for (let d = 0; d < D; d++) {
        const v = facDay[f * D + d]
        if (v > cap) facDailyOver += v - cap
        if (facThSlot) facConsOver += consecutiveExcess(facThSlot, (f * D + d) * P, groups, maxCons)
      }
    }
    for (let l = 0; l < L; l++) {
      const cap = labCapArr[l]
      for (let d = 0; d < D; d++) for (let p = 0; p < P; p++) {
        const v = labSlot[(l * D + d) * P + p]
        if (v > cap) labOver += v - cap
      }
    }
    for (let s = 0; s < S; s++) for (let p = 0; p < P; p++) {
      let daysUsed = 0
      for (let d = 0; d < D; d++) if (secLabColDay[(s * P + p) * D + d] > 0) daysUsed++
      if (daysUsed > lColCap) labColOver += daysUsed - lColCap
    }
    for (let s = 0; s < S; s++) for (let c = 0; c < C; c++) {
      const cap = courseCapArr[s * C + c]
      const checkBlock = courseHasBlockArr[s * C + c] > 0
      for (let d = 0; d < D; d++) {
        const v = courseDay[(s * C + c) * D + d]
        if (v > cap) cDayOver += v - cap
        if (checkBlock) {
          const vb = courseBlockDay[(s * C + c) * D + d]
          if (vb > 1) cBlockOver += vb - 1
        }
      }
      for (let p = 0; p < P; p++) {
        const v = coursePer[(s * C + c) * P + p]
        if (v > MAX_SAME_COURSE_SAME_PERIOD_PER_WEEK) cPerOver += v - MAX_SAME_COURSE_SAME_PERIOD_PER_WEEK
      }
    }

    const totalE = () => facOver + facDailyOver + labOver + labColOver + cDayOver + cPerOver + cBlockOver + facConsOver

    const applySingle = (fIdx: number, sIdx: number, cIdx: number, dIdx: number, pr: number, sign: number) => {
      const fsI = (fIdx * D + dIdx) * P + pr
      const oFs = facSlot[fsI], nFs = oFs + sign
      facSlot[fsI] = nFs
      facOver += Math.max(0, nFs - 1) - Math.max(0, oFs - 1)

      const fdI = fIdx * D + dIdx
      const oFd = facDay[fdI], nFd = oFd + sign
      facDay[fdI] = nFd
      const fCap = facMaxDaily[fIdx]
      facDailyOver += Math.max(0, nFd - fCap) - Math.max(0, oFd - fCap)

      if (facThSlot) {
        const rowOff = (fIdx * D + dIdx) * P
        const before = consecutiveExcess(facThSlot, rowOff, groups, maxCons)
        facThSlot[rowOff + pr] += sign
        const after = consecutiveExcess(facThSlot, rowOff, groups, maxCons)
        facConsOver += after - before
      }

      const cdI = (sIdx * C + cIdx) * D + dIdx
      const oCd = courseDay[cdI], nCd = oCd + sign
      courseDay[cdI] = nCd
      const cCap = courseCapArr[sIdx * C + cIdx]
      cDayOver += Math.max(0, nCd - cCap) - Math.max(0, oCd - cCap)

      const cpI = (sIdx * C + cIdx) * P + pr
      const oCp = coursePer[cpI], nCp = oCp + sign
      coursePer[cpI] = nCp
      cPerOver += Math.max(0, nCp - MAX_SAME_COURSE_SAME_PERIOD_PER_WEEK) - Math.max(0, oCp - MAX_SAME_COURSE_SAME_PERIOD_PER_WEEK)
    }

    const applyBlock = (b: BlockUnit, opt: BlockOpt, sIdx: number, sign: number) => {
      if (!b.isLab && b.unit.length > 1) {
        const cbI = (sIdx * C + b.cIdx) * D + opt.dIdx
        const oCb = courseBlockDay[cbI], nCb = oCb + sign
        courseBlockDay[cbI] = nCb
        if (courseHasBlockArr[sIdx * C + b.cIdx] > 0) {
          cBlockOver += Math.max(0, nCb - 1) - Math.max(0, oCb - 1)
        }
      }
      for (let pr = opt.pStart; pr <= opt.pEnd; pr++) {
        for (const fIdx of opt.fIdx2 >= 0 ? [opt.fIdx1, opt.fIdx2] : [opt.fIdx1]) {
          const fsI = (fIdx * D + opt.dIdx) * P + pr
          const oFs = facSlot[fsI], nFs = oFs + sign
          facSlot[fsI] = nFs
          facOver += Math.max(0, nFs - 1) - Math.max(0, oFs - 1)

          const fdI = fIdx * D + opt.dIdx
          const oFd = facDay[fdI], nFd = oFd + sign
          facDay[fdI] = nFd
          facDailyOver += Math.max(0, nFd - facMaxDaily[fIdx]) - Math.max(0, oFd - facMaxDaily[fIdx])

          if (facThSlot && !b.isLab) {
            const rowOff = (fIdx * D + opt.dIdx) * P
            const before = consecutiveExcess(facThSlot, rowOff, groups, maxCons)
            facThSlot[rowOff + pr] += sign
            const after = consecutiveExcess(facThSlot, rowOff, groups, maxCons)
            facConsOver += after - before
          }
        }
        for (const lIdx of opt.lIdx2 >= 0 ? [opt.lIdx1, opt.lIdx2] : [opt.lIdx1]) {
          if (lIdx < 0) continue
          const lsI = (lIdx * D + opt.dIdx) * P + pr
          const oLs = labSlot[lsI], nLs = oLs + sign
          labSlot[lsI] = nLs
          const cap = labCapArr[lIdx]
          labOver += Math.max(0, nLs - cap) - Math.max(0, oLs - cap)
        }
        if (b.isLab) {
          const lcI = (sIdx * P + pr) * D + opt.dIdx
          const oLc = secLabColDay[lcI], nLc = oLc + sign
          secLabColDay[lcI] = nLc
          if ((oLc === 0 && nLc > 0) || (oLc > 0 && nLc === 0)) {
            let daysUsed = 0
            for (let d = 0; d < D; d++) if (secLabColDay[(sIdx * P + pr) * D + d] > 0) daysUsed++
            if (oLc === 0 && daysUsed > lColCap) labColOver += 1
            if (nLc === 0 && daysUsed >= lColCap) labColOver -= 1
          }
        } else {
          const cdI = (sIdx * C + b.cIdx) * D + opt.dIdx
          const oCd = courseDay[cdI], nCd = oCd + sign
          courseDay[cdI] = nCd
          cDayOver += Math.max(0, nCd - courseCapArr[sIdx * C + b.cIdx]) - Math.max(0, oCd - courseCapArr[sIdx * C + b.cIdx])

          const cpI = (sIdx * C + b.cIdx) * P + pr
          const oCp = coursePer[cpI], nCp = oCp + sign
          coursePer[cpI] = nCp
          cPerOver += Math.max(0, nCp - MAX_SAME_COURSE_SAME_PERIOD_PER_WEEK) - Math.max(0, oCp - MAX_SAME_COURSE_SAME_PERIOD_PER_WEEK)
        }
      }
    }

    let T = 1.5
    const tEnd = 0.02
    const alpha = Math.pow(tEnd / T, 1 / maxIters)
    let bestSeedE = totalE()

    for (let iter = 0; iter < maxIters && totalE() > 0; iter++) {
      if ((iter & 4095) === 0 && Date.now() >= deadlineMs) break
      const prevE = totalE()

      // Move 1: block move (~5% when blocks have >1 options)
      if (activeBlockSecs.length > 0 && rng() < 0.05) {
        const secId = activeBlockSecs[Math.floor(rng() * activeBlockSecs.length)]
        const blocks = blocksBySec.get(secId)!
        const chosen = secBlockChoice.get(secId)!
        const bi = Math.floor(rng() * blocks.length)
        const b = blocks[bi]
        if (b.opts.length <= 1) { T *= alpha; continue }
        const oldOi = chosen[bi]
        const newOi = Math.floor(rng() * b.opts.length)
        if (newOi === oldOi) { T *= alpha; continue }
        const oldOpt = b.opts[oldOi], newOpt = b.opts[newOi]
        const arr = secSlotUnit.get(secId)!
        // Check newOpt doesn't hit any OTHER block (-2 - otherBi)
        if (newOpt.slotIdxs.some(si => arr[si] <= -2 && arr[si] !== -2 - bi)) { T *= alpha; continue }

        const displacedUnits: number[] = []
        const displacedFrom: number[] = []
        for (const si of newOpt.slotIdxs) {
          if (arr[si] >= 0) {
            displacedUnits.push(arr[si])
            displacedFrom.push(si)
          }
        }
        const freedSlots = oldOpt.slotIdxs.filter(si => !newOpt.slotIdxs.includes(si))
        // Check displaced single units can legally sit in freedSlots!
        const free = secFreeSlots.get(secId)!
        const singles = singlesBySec.get(secId)!
        const sFac = secSingleFac.get(secId)!
        const sIdx = secToIdx.get(secId)!

        let compat = displacedUnits.length <= freedSlots.length
        if (compat) {
          for (let k = 0; k < displacedUnits.length; k++) {
            const ui = displacedUnits[k], toSi = freedSlots[k]
            if (!singles[ui].validFacsBySlot[toSi].includes(sFac[ui])) { compat = false; break }
          }
        }
        if (!compat) { T *= alpha; continue }

        // Apply move: remove displaced singles from old slots, swap block, re-insert displaced singles into freedSlots
        for (let k = 0; k < displacedUnits.length; k++) {
          const ui = displacedUnits[k], sl = free[displacedFrom[k]]
          applySingle(sFac[ui], sIdx, singles[ui].cIdx, sl.dIdx, sl.p, -1)
        }
        applyBlock(b, oldOpt, sIdx, -1)
        applyBlock(b, newOpt, sIdx, +1)
        for (let k = 0; k < displacedUnits.length; k++) {
          const ui = displacedUnits[k], sl = free[freedSlots[k]]
          applySingle(sFac[ui], sIdx, singles[ui].cIdx, sl.dIdx, sl.p, +1)
        }

        const newE = totalE()
        if (newE <= prevE || rng() < Math.exp((prevE - newE) / T)) {
          for (const si of oldOpt.slotIdxs) arr[si] = -1
          for (const si of newOpt.slotIdxs) arr[si] = -2 - bi
          for (let k = 0; k < displacedUnits.length; k++) arr[freedSlots[k]] = displacedUnits[k]
          chosen[bi] = newOi
          if (newE < bestSeedE) bestSeedE = newE
        } else {
          // Revert
          for (let k = 0; k < displacedUnits.length; k++) {
            const ui = displacedUnits[k], sl = free[freedSlots[k]]
            applySingle(sFac[ui], sIdx, singles[ui].cIdx, sl.dIdx, sl.p, -1)
          }
          applyBlock(b, newOpt, sIdx, -1)
          applyBlock(b, oldOpt, sIdx, +1)
          for (let k = 0; k < displacedUnits.length; k++) {
            const ui = displacedUnits[k], sl = free[displacedFrom[k]]
            applySingle(sFac[ui], sIdx, singles[ui].cIdx, sl.dIdx, sl.p, +1)
          }
        }
        T *= alpha
        continue
      }

      // Move 2: optional faculty swap on multi-faculty single units (~5% when present)
      if (multiFacSingles.length > 0 && rng() < 0.05) {
        const pick = multiFacSingles[Math.floor(rng() * multiFacSingles.length)]
        const arr = secSlotUnit.get(pick.secId)!
        const si = arr.indexOf(pick.unitIdx)
        if (si < 0) { T *= alpha; continue }
        const singles = singlesBySec.get(pick.secId)!
        const su = singles[pick.unitIdx]
        const sFac = secSingleFac.get(pick.secId)!
        const allowed = su.validFacsBySlot[si]
        if (allowed.length <= 1) { T *= alpha; continue }
        const oldF = sFac[pick.unitIdx]
        const newF = allowed[Math.floor(rng() * allowed.length)]
        if (newF === oldF) { T *= alpha; continue }
        const sl = secFreeSlots.get(pick.secId)![si]
        const sIdx = secToIdx.get(pick.secId)!

        applySingle(oldF, sIdx, su.cIdx, sl.dIdx, sl.p, -1)
        applySingle(newF, sIdx, su.cIdx, sl.dIdx, sl.p, +1)
        const newE = totalE()
        if (newE <= prevE || rng() < Math.exp((prevE - newE) / T)) {
          sFac[pick.unitIdx] = newF
          if (newE < bestSeedE) bestSeedE = newE
        } else {
          applySingle(newF, sIdx, su.cIdx, sl.dIdx, sl.p, -1)
          applySingle(oldF, sIdx, su.cIdx, sl.dIdx, sl.p, +1)
        }
        T *= alpha
        continue
      }

      // Move 3: intra-section single theory slot swap (or move to empty slot)
      if (activeTheorySecs.length === 0) break
      const secId = activeTheorySecs[Math.floor(rng() * activeTheorySecs.length)]
      const arr = secSlotUnit.get(secId)!
      const free = secFreeSlots.get(secId)!
      const singles = singlesBySec.get(secId)!
      const sFac = secSingleFac.get(secId)!
      const sIdx = secToIdx.get(secId)!

      let i1 = Math.floor(rng() * arr.length)
      let i2 = Math.floor(rng() * arr.length)
      let guard = 0
      while ((arr[i1] <= -2 || arr[i2] <= -2 || i1 === i2 || (arr[i1] === -1 && arr[i2] === -1)) && guard < 8) {
        i1 = Math.floor(rng() * arr.length)
        i2 = Math.floor(rng() * arr.length)
        guard++
      }
      const u1Idx = arr[i1], u2Idx = arr[i2]
      if (u1Idx <= -2 || u2Idx <= -2 || i1 === i2 || (u1Idx === -1 && u2Idx === -1)) {
        T *= alpha; continue
      }

      const sl1 = free[i1], sl2 = free[i2]
      if (u1Idx >= 0 && u2Idx >= 0 && singles[u1Idx].cIdx === singles[u2Idx].cIdx && sFac[u1Idx] === sFac[u2Idx]) {
        T *= alpha; continue
      }
      if (u1Idx >= 0 && !singles[u1Idx].validFacsBySlot[i2].includes(sFac[u1Idx])) {
        T *= alpha; continue
      }
      if (u2Idx >= 0 && !singles[u2Idx].validFacsBySlot[i1].includes(sFac[u2Idx])) {
        T *= alpha; continue
      }

      if (u1Idx >= 0) {
        applySingle(sFac[u1Idx], sIdx, singles[u1Idx].cIdx, sl1.dIdx, sl1.p, -1)
        applySingle(sFac[u1Idx], sIdx, singles[u1Idx].cIdx, sl2.dIdx, sl2.p, +1)
      }
      if (u2Idx >= 0) {
        applySingle(sFac[u2Idx], sIdx, singles[u2Idx].cIdx, sl2.dIdx, sl2.p, -1)
        applySingle(sFac[u2Idx], sIdx, singles[u2Idx].cIdx, sl1.dIdx, sl1.p, +1)
      }
      const newE = totalE()
      if (newE <= prevE || rng() < Math.exp((prevE - newE) / T)) {
        arr[i1] = u2Idx
        arr[i2] = u1Idx
        if (newE < bestSeedE) bestSeedE = newE
      } else {
        if (u1Idx >= 0) {
          applySingle(sFac[u1Idx], sIdx, singles[u1Idx].cIdx, sl2.dIdx, sl2.p, -1)
          applySingle(sFac[u1Idx], sIdx, singles[u1Idx].cIdx, sl1.dIdx, sl1.p, +1)
        }
        if (u2Idx >= 0) {
          applySingle(sFac[u2Idx], sIdx, singles[u2Idx].cIdx, sl1.dIdx, sl1.p, -1)
          applySingle(sFac[u2Idx], sIdx, singles[u2Idx].cIdx, sl2.dIdx, sl2.p, +1)
        }
      }
      T *= alpha
    }

    if (totalE() === 0) {
      const candidate: Assignment[] = [...pinnedAssignments]
      for (const sec of sections) {
        const blocks = blocksBySec.get(sec.id)!
        const chosen = secBlockChoice.get(sec.id)!
        for (let bi = 0; bi < blocks.length; bi++) {
          const b = blocks[bi]
          const opt = b.opts[chosen[bi]]
          if (b.isSync && b.unit.syncLab) {
            const slCfg = b.unit.syncLab
            candidate.push({
              day: opt.day,
              startPeriod: opt.pStart,
              endPeriod: opt.pEnd,
              sectionId: sec.id,
              courseId: slCfg.batch1SubjectId,
              subjectId: slCfg.batch1SubjectId,
              sectionSubjectId: slCfg.batch1SectionSubjectId,
              facultyId: facIdsList[opt.fIdx1],
              blockType: 'LAB',
              batch: '1',
              labId: opt.labId1,
            })
            candidate.push({
              day: opt.day,
              startPeriod: opt.pStart,
              endPeriod: opt.pEnd,
              sectionId: sec.id,
              courseId: slCfg.batch2SubjectId,
              subjectId: slCfg.batch2SubjectId,
              sectionSubjectId: slCfg.batch2SectionSubjectId,
              facultyId: facIdsList[opt.fIdx2],
              blockType: 'LAB',
              batch: '2',
              labId: opt.labId2,
            })
          } else {
            candidate.push({
              day: opt.day,
              startPeriod: opt.pStart,
              endPeriod: opt.pEnd,
              sectionId: sec.id,
              courseId: b.unit.courseId,
              subjectId: b.unit.subjectId ?? b.unit.courseId,
              sectionSubjectId: b.unit.sectionSubjectId,
              facultyId: facIdsList[opt.fIdx1],
              blockType: b.unit.blockType,
              batch: b.unit.batch ?? null,
              labId: opt.labId1,
            })
          }
        }

        const arr = secSlotUnit.get(sec.id)!
        const free = secFreeSlots.get(sec.id)!
        const singles = singlesBySec.get(sec.id)!
        const sFac = secSingleFac.get(sec.id)!
        for (let si = 0; si < arr.length; si++) {
          const ui = arr[si]
          if (ui < 0) continue
          const su = singles[ui]
          const sl = free[si]
          candidate.push({
            day: sl.day,
            startPeriod: sl.p,
            endPeriod: sl.p,
            sectionId: sec.id,
            courseId: su.unit.courseId,
            subjectId: su.unit.subjectId ?? su.unit.courseId,
            sectionSubjectId: su.unit.sectionSubjectId,
            facultyId: facIdsList[sFac[ui]],
            blockType: 'THEORY',
            batch: null,
          })
        }
      }

      if (validate(candidate).length === 0) {
        return { assignments: candidate, unscheduled: [], solved: true }
      }
    }

    if (bestSeedE < globalBestE) {
      globalBestE = bestSeedE
      staleSeeds = 0
    } else {
      staleSeeds++
      if (staleSeeds >= 3) break
    }
  }

  return { assignments: pinnedAssignments, unscheduled: units, solved: false }
}
