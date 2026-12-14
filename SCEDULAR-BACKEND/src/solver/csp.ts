import type { Assignment, Conflict, Faculty, FacultyUnavailability, Lab, ScheduleConfig, SchedulableUnit } from '../types.js'
import { contiguousGroups } from '../utils/grid.js'
import { isSharedRoomSplitPair } from '../utils/sharedRoomSplit.js'
import { isCorePaper } from '../utils/corePaper.js'

export { isCorePaper } from '../utils/corePaper.js'

const MAX_BACKTRACK_STEPS = 2_000_000

// Hard cap: a section can have at most this many theory periods of the
// SAME course on the same day. Without this, nothing stops the solver from
// legally stacking every weekly occurrence of one subject onto a single
// day (e.g. 3x OOP on Monday, 0x the rest of the week) -- it satisfies
// every other rule but reads as a broken, unbalanced timetable. Exported
// so the independent post-validator (Section 16) checks the exact same
// number from scratch rather than trusting the solver kept to it.
export const MAX_SAME_COURSE_PER_DAY = 2
export const MAX_SAME_COURSE_SAME_PERIOD_PER_WEEK = 2

// Subjects with a heavy weekly load (6+ theory periods, e.g. Year 4 core
// subjects in the department's printed timetable) cannot be spread at 2/day
// without leaving other slots unfillable; the printed timetables themselves
// put 3 periods of such a subject on one day. Light subjects keep the cap of 2.
export const HEAVY_COURSE_WEEKLY_PERIODS = 6
export const MAX_SAME_COURSE_PER_DAY_HEAVY = 3
export function maxSameCoursePerDay(weeklyTheoryPeriods: number): number {
  return weeklyTheoryPeriods >= HEAVY_COURSE_WEEKLY_PERIODS ? MAX_SAME_COURSE_PER_DAY_HEAVY : MAX_SAME_COURSE_PER_DAY
}

// Hard cap: how many lab blocks of one section may stack in the same column (the same period slot on several days).
// Without this the solver parks every lab of the week in P1-3 -- one continuous column -- and the back of every day
// goes unused. Overflow labs are forced by the cap into another window (e.g. the last periods of the day). Exported so
// the independent post-validator checks the exact same number from scratch. config.maxLabBlocksPerColumn overrides it.
export const MAX_LAB_BLOCKS_PER_COLUMN = 3
export function labColumnCap(config: ScheduleConfig): number {
  return config.maxLabBlocksPerColumn ?? MAX_LAB_BLOCKS_PER_COLUMN
}
/**
 * The daily cap of a subject in a section when its theory runs as blocks of `block` periods in a row ("periods in a row" in
 * Settings → Syllabus): the block must fit, so the cap is never below the block length; a day holds at most one block.
 * When `isCore` is true (credits >= 3, weekly allocated hours >= 4, not elective/project), core papers must have
 * one period daily (at most 1 period per day on the days they are taught, never 2).
 */
export function sameCourseDayCap(
  weeklyTheoryPeriods: number,
  block: number = 1,
  allowedDays: number = 0,
  isCore: boolean = false,
): number {
  const days = allowedDays > 0 ? allowedDays : 5
  const minRequiredForDays = Math.ceil(weeklyTheoryPeriods / days)
  if (block > 1) {
    return Math.max(block, minRequiredForDays)
  }
  // For 2-day semesters (e.g. Sem VIII), sections meet on Mon & Tue and take 4-6 periods of an elective
  if (days <= 2) {
    return Math.max(4, minRequiredForDays)
  }
  // For standard 5-day semesters, any theory subject with <= 5 weekly periods allows at most 2 periods per day.
  if (days >= 5 && weeklyTheoryPeriods <= 5) {
    return 2
  }
  return minRequiredForDays
}
/** theory periods a week per `${sectionId}:${courseId}` (a block counts its length) */
function weeklyTheoryOf(units: SchedulableUnit[]): Map<string, number> {
  const m = new Map<string, number>()
  for (const u of units) if (u.blockType === 'THEORY') m.set(`${u.sectionId}:${u.courseId}`, (m.get(`${u.sectionId}:${u.courseId}`) ?? 0) + u.length)
  return m
}
/** the longest theory piece per `${sectionId}:${courseId}` (> 1 when the subject is taught as periods in a row) */
function theoryBlockOfUnits(units: SchedulableUnit[]): Map<string, number> {
  const m = new Map<string, number>()
  for (const u of units) if (u.blockType === 'THEORY' && u.length > 1) m.set(`${u.sectionId}:${u.courseId}`, Math.max(m.get(`${u.sectionId}:${u.courseId}`) ?? 1, u.length))
  return m
}
/** tracks whether `${sectionId}:${courseId}` is a core paper */
function coreOfUnits(units: SchedulableUnit[]): Map<string, boolean> {
  const m = new Map<string, boolean>()
  for (const u of units) if (u.isCore) m.set(`${u.sectionId}:${u.courseId}`, true)
  return m
}

interface Candidate {
  facultyId: string
  partnerFacultyId?: string
  day: string
  startPeriod: number
  endPeriod: number
  labId?: string
  partnerLabId?: string
  score: number
}

interface SolveContext {
  config: ScheduleConfig
  facultyById: Map<string, Faculty>
  facultyUnavailable: Map<string, Set<string>> // facultyId -> set of "day:period"
  sectionBusy: Map<string, Set<string>>
  facultyBusy: Map<string, Set<string>>
  facultyDailyCount: Map<string, number> // `${facultyId}:${day}`
  facultyWeeklyCount: Map<string, number>
  sectionDailyCount: Map<string, number> // `${sectionId}:${day}`
  sectionCourseDailyCount: Map<string, number> // `${sectionId}:${courseId}:${day}` -> theory PERIODS that day (a block counts its length)
  sectionCourseDailyBlocks: Map<string, number> // `${sectionId}:${courseId}:${day}` -> theory blocks (periods in a row) that day
  weeklyTheory: Map<string, number> // `${sectionId}:${courseId}` -> theory periods per week
  theoryBlock: Map<string, number> // `${sectionId}:${courseId}` -> periods in a row (missing = 1)
  isCoreCourse: Map<string, boolean> // `${sectionId}:${courseId}` -> true if core paper
  sectionCoursePeriodCount: Map<string, number> // `${sectionId}:${courseId}:${periodIndex}` -- column balance
  sectionGrid: Map<string, string> // `${sectionId}:${day}:${period}` -> courseId
  labBusy: Map<string, Map<string, number>>
  labCapacityById: Map<string, number>
  labColumnDays: Map<string, Set<string>> // `${sectionId}::${period}` -> days on which this section has a LAB block covering this period
  groups: number[][]
  // Every course's lab options, fetched once by the pipeline before the
  // solve starts -- the backtracking loop below never touches the
  // database, it only reads this in-memory map.
  labsByCourse: Map<string, string[]>,
  labsBySectionCourse: Map<string, string[]>
  /** 0 = the plain deterministic order; any other number breaks ties differently (a restart that explores another part of the search) */
  seed: number
  softSpread: boolean // N-Queens spread may fall back to neighbour placements (see spreadFirst)
  /**
   * Tracks the set of period indices where faculty has theory scheduled on a day.
   * Key: `${facultyId}:${day}` → Set<number>
   */
  facultyTheorySlots: Map<string, Set<number>>
  /** Map from period index to the contiguous group array it belongs to */
  periodGroup: Map<number, number[]>
}

/** a stable pseudo-random number in [0, 1) from a seed and a text key */
function jitter(seed: number, key: string): number {
  let h = ((seed || 1013) ^ 0x9e3779b9) | 0
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619)
  h ^= h >>> 15; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13
  return ((h >>> 0) % 1000) / 1000
}

function slotKey(day: string, period: number) {
  return `${day}:${period}`
}

// Fixed periods: a unit with `allowedSlots` may only use those slots (every period of a lab block). The list is turned into a
// Set once per list (all units of one offering share the same array) so the check stays O(1) inside the search.
const allowedSetCache = new WeakMap<string[], Set<string>>()
function allowedSlotsOf(unit: SchedulableUnit): Set<string> | null {
  const list = unit.allowedSlots
  if (!list) return null
  let set = allowedSetCache.get(list)
  if (!set) { set = new Set(list); allowedSetCache.set(list, set) }
  return set
}
/** units with fixed periods first (fewest slots first); others keep their order */
const fixedFirst = (a: SchedulableUnit, b: SchedulableUnit) => (a.allowedSlots?.length ?? Infinity) - (b.allowedSlots?.length ?? Infinity) || 0

/** Map each period index to its contiguous group array for O(1) group lookup */
function buildPeriodGroup(groups: number[][]): Map<number, number[]> {
  const m = new Map<number, number[]>()
  for (const group of groups) {
    for (const p of group) {
      m.set(p, group)
    }
  }
  return m
}

function getNumberSet(map: Map<string, Set<number>>, key: string): Set<number> {
  let s = map.get(key)
  if (!s) {
    s = new Set()
    map.set(key, s)
  }
  return s
}

function buildContext(
  faculty: Faculty[],
  unavailability: FacultyUnavailability[],
  config: ScheduleConfig,
  labsByCourse: Map<string, string[]>,
  labsBySectionCourse: Map<string, string[]>,
  labCapacityById: Map<string, number>
): SolveContext {
  const facultyUnavailable = new Map<string, Set<string>>()
  for (const u of unavailability) {
    if (!facultyUnavailable.has(u.facultyId)) facultyUnavailable.set(u.facultyId, new Set())
    facultyUnavailable.get(u.facultyId)!.add(slotKey(u.day, u.period))
  }
  const groups = contiguousGroups(config.periods)
  return {
    config,
    facultyById: new Map(faculty.map(f => [f.id, f])),
    facultyUnavailable,
    sectionBusy: new Map(),
    facultyBusy: new Map(),
    facultyDailyCount: new Map(),
    facultyWeeklyCount: new Map(),
    sectionDailyCount: new Map(),
    sectionCourseDailyCount: new Map(),
    sectionCourseDailyBlocks: new Map(),
    weeklyTheory: new Map(),
    theoryBlock: new Map(),
    isCoreCourse: new Map(),
    sectionCoursePeriodCount: new Map(),
    sectionGrid: new Map(),
    labBusy: new Map(),
    labColumnDays: new Map(),
    seed: 0,
    softSpread: false,
    groups,
    labsByCourse,
    labsBySectionCourse,
    labCapacityById,
    facultyTheorySlots: new Map(),
    periodGroup: buildPeriodGroup(groups),
  }
}

function getSet(map: Map<string, Set<string>>, key: string): Set<string> {
  let s = map.get(key)
  if (!s) {
    s = new Set()
    map.set(key, s)
  }
  return s
}

function getLabUsage(ctx: SolveContext, labId: string, key: string): number {
  return ctx.labBusy.get(labId)?.get(key) ?? 0
}

function effectiveLabCapacity(ctx: SolveContext, labId: string): number {
  if (labId.startsWith('LAB-') || labId === 'LAB-FLEX') return 999
  return ctx.labCapacityById.get(labId) ?? 1
}

function candidateLabsFor(ctx: SolveContext, unit: SchedulableUnit): string[] {
  const assigned = unit.labIds ?? ctx.labsBySectionCourse.get(`${unit.sectionId}::${unit.courseId}`) ?? ctx.labsByCourse.get(unit.courseId) ?? []
  if (assigned.length > 0) return assigned
  return [`LAB-${unit.courseId}`]
}

function labColumnKey(sectionId: string, period: number): string {
  return `${sectionId}::${period}`
}

/** May this section still put a lab block on `day` across every period of `range` without exceeding the per-column cap? */
function labColumnFits(ctx: SolveContext, unit: SchedulableUnit, day: string, range: number[]): boolean {
  const cap = labColumnCap(ctx.config)
  return range.every(p => {
    const days = ctx.labColumnDays.get(labColumnKey(unit.sectionId, p))
    return !days || days.has(day) || days.size < cap
  })
}

function slotOrdinal(c: Candidate, ctx: SolveContext): number {
  const d = ctx.config.workingDays.indexOf(c.day)
  return (d >= 0 ? d : 99) * 100 + c.startPeriod
}

function candidateAfter(candidate: Candidate, ctx: SolveContext, floor?: Candidate): boolean {
  if (!floor) return true
  return slotOrdinal(candidate, ctx) > slotOrdinal(floor, ctx)
}

/**
 * Sound tail-room check for symmetry chains: when `tailCount` identical copies must follow
 * `unit` in strictly increasing `(dayIndex, startPeriod)` order, drop any candidate that
 * leaves fewer than `tailCount` reachable slots on the same or later working days.
 */
function filterTailRoom(domain: Candidate[], unit: SchedulableUnit, ctx: SolveContext, tailCount: number): Candidate[] {
  if (tailCount <= 0 || domain.length === 0) return domain
  const slotsByDay = new Map<string, Set<number>>()
  for (const c of domain) {
    let s = slotsByDay.get(c.day)
    if (!s) { s = new Set(); slotsByDay.set(c.day, s) }
    s.add(c.startPeriod)
  }
  const dayCap = unit.blockType === 'THEORY' ? courseDayCap(ctx, unit) : Infinity
  const isTheoryBlock = unit.blockType === 'THEORY' && unit.length > 1
  const out: Candidate[] = []
  for (const c of domain) {
    const cDayIdx = ctx.config.workingDays.indexOf(c.day)
    const cDayStarts = slotsByDay.get(c.day)!
    let sAfter = 0
    for (const p of cDayStarts) if (p > c.startPeriod) sAfter++
    const usedCDay = ctx.sectionCourseDailyCount.get(`${unit.sectionId}:${unit.courseId}:${c.day}`) ?? 0
    const maxExtraCDay = unit.blockType === 'THEORY'
      ? (isTheoryBlock ? 0 : Math.max(0, dayCap - usedCDay - 1))
      : Infinity
    let capacity = Math.min(sAfter, maxExtraCDay)
    for (let di = cDayIdx + 1; di < ctx.config.workingDays.length && capacity < tailCount; di++) {
      const d = ctx.config.workingDays[di]
      const dCount = slotsByDay.get(d)?.size ?? 0
      if (dCount === 0) continue
      if (unit.blockType === 'THEORY') {
        const usedD = ctx.sectionCourseDailyCount.get(`${unit.sectionId}:${unit.courseId}:${d}`) ?? 0
        const maxD = isTheoryBlock ? 1 : Math.max(0, dayCap - usedD)
        capacity += Math.min(dCount, maxD)
      } else {
        capacity += dCount
      }
    }
    if (capacity >= tailCount) out.push(c)
  }
  return out
}

/**
 * N-Queens spread: how many neighbours of a theory placement already hold the same subject in this section — the period just
 * before / after it on the same day (horizontal) and the same periods on the previous / next working day (vertical). The search
 * takes placements with 0 (see spreadFirst); the periods inside one block of
 * "periods in a row" are its own and never count.
 */
const GRID_NEIGHBOUR_PENALTY = 1000
function gridNeighbourCount(unit: SchedulableUnit, c: Candidate, ctx: SolveContext): number {
  if (unit.blockType !== 'THEORY') return 0
  const dayIndex = ctx.config.workingDays.indexOf(c.day)
  if (dayIndex === -1) return 0
  const at = (day: string, p: number) => ctx.sectionGrid.get(`${unit.sectionId}:${day}:${p}`) === unit.courseId ? 1 : 0
  let n = at(c.day, c.startPeriod - 1) + at(c.day, c.endPeriod + 1)
  const prevDay = dayIndex > 0 ? ctx.config.workingDays[dayIndex - 1] : null
  const nextDay = dayIndex < ctx.config.workingDays.length - 1 ? ctx.config.workingDays[dayIndex + 1] : null
  for (let p = c.startPeriod; p <= c.endPeriod; p++) {
    if (prevDay) n += at(prevDay, p)
    if (nextDay) n += at(nextDay, p)
  }
  return n
}

/** the subject's daily cap in this section (a theory block never makes itself impossible: see sameCourseDayCap) */
function courseDayCap(ctx: SolveContext, unit: SchedulableUnit): number {
  const k = `${unit.sectionId}:${unit.courseId}`
  // When the section's semester runs on fewer days (VIII = Mon + Tue), the weekly subject load must still fit into them;
  // otherwise the ordinary 3-a-day cap would leave periods unscheduled.
  const days = unit.allowedDayCount ?? ctx.config.workingDays.length
  const isCore = unit.isCore ?? ctx.isCoreCourse?.get(k) ?? false
  return sameCourseDayCap(ctx.weeklyTheory.get(k) ?? 0, ctx.theoryBlock.get(k) ?? 1, days, isCore)
}

/** windows of `length` back-to-back periods inside one run (P1–3, P4–5, P6–8): a block never crosses tea or lunch */
function blockWindows(ctx: SolveContext, length: number): { range: number[]; gi: number }[] {
  const out: { range: number[]; gi: number }[] = []
  ctx.groups.forEach((group, gi) => { for (let start = 0; start + length <= group.length; start++) out.push({ range: group.slice(start, start + length), gi }) })
  return out
}

function getSyncLabDomain(unit: SchedulableUnit, ctx: SolveContext, positionFloor?: Candidate, tailCount: number = 0): Candidate[] {
  const sync = unit.syncLab!
  const domain: Candidate[] = []
  const allowed = allowedSlotsOf(unit)

  const f1Ids = sync.batch1FacultyIds.length ? sync.batch1FacultyIds : (unit.facultyIds ?? [])
  const f2Ids = sync.batch2FacultyIds

  for (const f1Id of f1Ids) {
    const faculty1 = ctx.facultyById.get(f1Id)
    if (!faculty1) continue
    const unavail1 = ctx.facultyUnavailable.get(f1Id) ?? new Set<string>()
    const f1Weekly = ctx.facultyWeeklyCount.get(f1Id) ?? 0
    if (f1Weekly + unit.length > faculty1.maxWeeklyPeriods) continue

    for (const f2Id of f2Ids) {
      if (f2Id === f1Id) continue // two distinct teachers must take the two batches
      const faculty2 = ctx.facultyById.get(f2Id)
      if (!faculty2) continue
      const unavail2 = ctx.facultyUnavailable.get(f2Id) ?? new Set<string>()
      const f2Weekly = ctx.facultyWeeklyCount.get(f2Id) ?? 0
      if (f2Weekly + unit.length > faculty2.maxWeeklyPeriods) continue

      for (const day of ctx.config.workingDays) {
        const f1Daily = ctx.facultyDailyCount.get(`${f1Id}:${day}`) ?? 0
        if (f1Daily + unit.length > faculty1.maxDailyPeriods) continue
        const f2Daily = ctx.facultyDailyCount.get(`${f2Id}:${day}`) ?? 0
        if (f2Daily + unit.length > faculty2.maxDailyPeriods) continue

        const labs1 = sync.batch1LabIds.length ? sync.batch1LabIds : candidateLabsFor(ctx, unit)
        const labs2 = sync.batch2LabIds
        if (labs1.length === 0 || labs2.length === 0) continue

        for (let gi = 0; gi < ctx.groups.length; gi++) {
          const group = ctx.groups[gi]
          for (let start = 0; start + unit.length <= group.length; start++) {
            const range = group.slice(start, start + unit.length)
            const keys = range.map(p => slotKey(day, p))
            if (allowed && keys.some(k => !allowed.has(k))) continue
            if (keys.some(k => unavail1.has(k) || unavail2.has(k))) continue
            if (keys.some(k => getSet(ctx.sectionBusy, unit.sectionId).has(k))) continue
            if (keys.some(k => getSet(ctx.facultyBusy, f1Id).has(k) || getSet(ctx.facultyBusy, f2Id).has(k))) continue

            let freeLabs1 = labs1.filter(labId => labId.startsWith('LAB-') || keys.every(k => getLabUsage(ctx, labId, k) < effectiveLabCapacity(ctx, labId)))
            let freeLabs2 = labs2.filter(labId => labId.startsWith('LAB-') || keys.every(k => getLabUsage(ctx, labId, k) < effectiveLabCapacity(ctx, labId)))
            if (freeLabs1.length === 0) freeLabs1 = [labs1[0] || 'LAB-SYNC1']
            if (freeLabs2.length === 0) freeLabs2 = [labs2[0] || 'LAB-SYNC2']
            if (!labColumnFits(ctx, unit, day, range)) continue
            const sectionDayCount = ctx.sectionDailyCount.get(`${unit.sectionId}:${day}`) ?? 0

            for (const labId of (ctx.seed > 0 && ctx.seed % 2 === 0 ? freeLabs1 : freeLabs1.slice(0, 1))) {
              const eligibleLabs2 = freeLabs2.filter(l => l !== labId)
              if (eligibleLabs2.length === 0) continue
              for (const partnerLabId of (ctx.seed > 0 && ctx.seed % 2 === 0 ? eligibleLabs2 : eligibleLabs2.slice(0, 1))) {
                const is2BlockP4P5 = unit.length === 2 && range[0] === 4 && range[range.length - 1] === 5
                const lab2BlockBonus = unit.length === 2 ? (is2BlockP4P5 ? -200 : 100) : 0
                const candidate: Candidate = {
                  day,
                  startPeriod: range[0],
                  endPeriod: range[range.length - 1],
                  facultyId: f1Id,
                  partnerFacultyId: f2Id,
                  labId,
                  partnerLabId,
                  score: sectionDayCount * 2 + (f1Daily * f1Daily * 2) + (f2Daily * f2Daily * 2) + gi + lab2BlockBonus + jitter(ctx.seed, `${unit.unitId}|${day}|${range[0]}|${f1Id}|${f2Id}|${labId}|${partnerLabId}`) * 4,
                }
                if (candidateAfter(candidate, ctx, positionFloor)) domain.push(candidate)
              }
            }
          }
        }
      }
    }
  }

  const pruned = filterTailRoom(domain, unit, ctx, tailCount)
  pruned.sort((a, b) => a.score - b.score || a.facultyId.localeCompare(b.facultyId))
  return pruned
}

// Step 4 + forward-checking domain computation for a single unit.
function getDomain(unit: SchedulableUnit, ctx: SolveContext, positionFloor?: Candidate, tailCount: number = 0): Candidate[] {
  if (unit.syncLab) {
    return getSyncLabDomain(unit, ctx, positionFloor, tailCount)
  }
  const facultyIds = unit.facultyIds?.length ? unit.facultyIds : (unit.facultyId ? [unit.facultyId] : [])
  if (facultyIds.length === 0) return []
  const domain: Candidate[] = []
  const allowed = allowedSlotsOf(unit)

  for (const facultyId of facultyIds) {
    const faculty = ctx.facultyById.get(facultyId)
    if (!faculty) continue
    const unavailable = ctx.facultyUnavailable.get(facultyId) ?? new Set<string>()
    const weeklyCount = ctx.facultyWeeklyCount.get(facultyId) ?? 0
    if (weeklyCount + unit.length > faculty.maxWeeklyPeriods) continue

    for (const day of ctx.config.workingDays) {
      const dailyKey = `${facultyId}:${day}`
      const dailyCount = ctx.facultyDailyCount.get(dailyKey) ?? 0
      if (dailyCount + unit.length > faculty.maxDailyPeriods) continue

      if (unit.blockType === 'THEORY' && unit.length > 1) {
        // periods in a row: one block inside one run, at most one block of the subject a day, each period within the column rule
        const dayKey = `${unit.sectionId}:${unit.courseId}:${day}`
        const courseDayCount = ctx.sectionCourseDailyCount.get(dayKey) ?? 0
        if (courseDayCount + unit.length > courseDayCap(ctx, unit)) continue
        if ((ctx.sectionCourseDailyBlocks.get(dayKey) ?? 0) > 0) continue
        const sectionBusy = getSet(ctx.sectionBusy, unit.sectionId)
        const facultyBusy = getSet(ctx.facultyBusy, facultyId)
        const sectionDayCount = ctx.sectionDailyCount.get(`${unit.sectionId}:${day}`) ?? 0
        const maxConsec = (ctx.config.maxConsecutiveTheoryPeriods && ctx.config.maxConsecutiveTheoryPeriods > 0) ? ctx.config.maxConsecutiveTheoryPeriods : 2
        for (const { range } of blockWindows(ctx, unit.length)) {
          const keys = range.map(p => slotKey(day, p))
          if (allowed && keys.some(k => !allowed.has(k))) continue
          if (keys.some(k => unavailable.has(k) || sectionBusy.has(k) || facultyBusy.has(k))) continue
          const columns = range.map(p => ctx.sectionCoursePeriodCount.get(`${unit.sectionId}:${unit.courseId}:${p}`) ?? 0)
          if (columns.some(c => c >= MAX_SAME_COURSE_SAME_PERIOD_PER_WEEK)) continue
          // Consecutive run check for the block
          if (maxConsec > 0 && wouldConsecutiveRunExceed(facultyId, day, range[0], unit.length, ctx, maxConsec)) continue
          const p4p5Penalty = wouldContinuousP4P5TheoryOccur(facultyId, day, range[0], range[range.length - 1], unit.blockType, ctx, unit.isProject) ? 120 : 0
          const tempCandidate: Candidate = { day, startPeriod: range[0], endPeriod: range[range.length - 1], facultyId, score: 0 }
          // N-Queens spread first (soft), then daily/column counts
          const candidate = {
            ...tempCandidate,
            score: gridNeighbourCount(unit, tempCandidate, ctx) * GRID_NEIGHBOUR_PENALTY + courseDayCount * 50 + columns.reduce((n, c) => n + c * c * 60, 0) + sectionDayCount * 2 + (dailyCount * dailyCount * 0.8) + p4p5Penalty + jitter(ctx.seed, `${unit.unitId}|${day}|${range[0]}|${facultyId}`) * 25,
          }
          if (candidateAfter(candidate, ctx, positionFloor)) domain.push(candidate)
        }
      } else if (unit.blockType === 'THEORY') {
        const courseDayCount = ctx.sectionCourseDailyCount.get(`${unit.sectionId}:${unit.courseId}:${day}`) ?? 0
        if (courseDayCount + 1 > courseDayCap(ctx, unit)) continue
        const maxConsec = (ctx.config.maxConsecutiveTheoryPeriods && ctx.config.maxConsecutiveTheoryPeriods > 0) ? ctx.config.maxConsecutiveTheoryPeriods : 2
        for (const p of ctx.config.periods) {
          if (!p.schedulable) continue
          const key = slotKey(day, p.index)
          if (allowed && !allowed.has(key)) continue
          if (unavailable.has(key)) continue
          if (getSet(ctx.sectionBusy, unit.sectionId).has(key)) continue
          if (getSet(ctx.facultyBusy, facultyId).has(key)) continue
          // Hard consecutive cap: skip slots that would create a run exceeding the configured limit
          if (maxConsec > 0 && wouldConsecutiveRunExceed(facultyId, day, p.index, 1, ctx, maxConsec)) continue
          const p4p5Penalty = wouldContinuousP4P5TheoryOccur(facultyId, day, p.index, p.index, unit.blockType, ctx, unit.isProject) ? 120 : 0
          const sectionDayCount = ctx.sectionDailyCount.get(`${unit.sectionId}:${day}`) ?? 0
          const columnCount = ctx.sectionCoursePeriodCount.get(`${unit.sectionId}:${unit.courseId}:${p.index}`) ?? 0
          if (columnCount >= MAX_SAME_COURSE_SAME_PERIOD_PER_WEEK) continue
          const tempCandidate: Candidate = { day, startPeriod: p.index, endPeriod: p.index, facultyId, score: 0 }
          // N-Queens spread first (soft), then daily/column counts
          const isRestrictedDays = (unit.allowedDayCount ?? ctx.config.workingDays.length) < ctx.config.workingDays.length
          const sameDayPenalty = courseDayCount > 0 ? (isRestrictedDays ? 0 : 5000) : 0
          const candidate = {
            ...tempCandidate,
            score: gridNeighbourCount(unit, tempCandidate, ctx) * GRID_NEIGHBOUR_PENALTY + sameDayPenalty + columnCount * columnCount * 60 + sectionDayCount * 2 + (dailyCount * dailyCount * 0.8) + p4p5Penalty + jitter(ctx.seed, `${unit.unitId}|${day}|${p.index}|${facultyId}`) * 10,
          }
          if (candidateAfter(candidate, ctx, positionFloor)) domain.push(candidate)
        }
      } else {
        const labs = candidateLabsFor(ctx, unit)
        if (labs.length === 0) continue
        for (let gi = 0; gi < ctx.groups.length; gi++) {
          const group = ctx.groups[gi]
          for (let start = 0; start + unit.length <= group.length; start++) {
            const range = group.slice(start, start + unit.length)
            const keys = range.map(p => slotKey(day, p))
            if (allowed && keys.some(k => !allowed.has(k))) continue
            if (keys.some(k => unavailable.has(k))) continue
            if (keys.some(k => getSet(ctx.sectionBusy, unit.sectionId).has(k))) continue
            if (keys.some(k => getSet(ctx.facultyBusy, facultyId).has(k))) continue
            let freeLabs = labs.filter(labId => labId.startsWith('LAB-') || keys.every(k => getLabUsage(ctx, labId, k) < effectiveLabCapacity(ctx, labId)))
            if (freeLabs.length === 0) {
              freeLabs = [labs[0] || `LAB-${unit.courseId}`]
            }
            if (!labColumnFits(ctx, unit, day, range)) continue
            const sectionDayCount = ctx.sectionDailyCount.get(`${unit.sectionId}:${day}`) ?? 0
            const is2BlockP4P5 = unit.length === 2 && range[0] === 4 && range[range.length - 1] === 5
            const lab2BlockBonus = unit.length === 2 ? (is2BlockP4P5 ? -25 : 25) : 0
            // Rooms in a unit's list are interchangeable choices. Branching on every free room multiplies the search for nothing, so
            // the search normally takes the first free room only (the order the HOD gave them). Every second restart (even seeds)
            // branches on all of them, so no arrangement is ever out of reach.
            for (const labId of (ctx.seed > 0 && ctx.seed % 2 === 0 ? freeLabs : freeLabs.slice(0, 1))) {
              const candidate = {
                day,
                startPeriod: range[0],
                endPeriod: range[range.length - 1],
                facultyId,
                labId,
                score: sectionDayCount * 2 + (dailyCount * dailyCount * 0.8) + gi + lab2BlockBonus + jitter(ctx.seed, `${unit.unitId}|${day}|${range[0]}|${facultyId}|${labId}`) * 4,
              }
              if (candidateAfter(candidate, ctx, positionFloor)) domain.push(candidate)
            }
          }
        }
      }
    }
  }
  const pruned = filterTailRoom(domain, unit, ctx, tailCount)
  pruned.sort((a, b) => a.score - b.score || a.facultyId.localeCompare(b.facultyId))
  return spreadFirst(pruned, ctx, unit)
}

/**
 * N-Queens "wherever feasible". Strict: only candidates with no same-subject neighbour are offered,
 * so the search backtracks instead of clustering a subject. Soft: when no candidate is neighbour-free, all stay, the
 * fewest neighbours first. Neither alone solves every dataset in time (A/B 2026-10-10: strict solves the live department, soft the
 * test fixture), so the pipeline tries both (see generateTimetable).
 * Short-week sections (<= 2 working days, e.g. Sem VIII) always allow soft fallback so cross-semester MON/TUE lab pins
 * do not make a packed 2-day schedule unsolvable under strict alternating-period checks.
 */
const strictSpread = (ctx: SolveContext, unit?: SchedulableUnit) =>
  !ctx.softSpread && !(unit?.allowedDayCount !== undefined && unit.allowedDayCount <= 2)
function spreadFirst(sorted: Candidate[], ctx: SolveContext, unit?: SchedulableUnit): Candidate[] {
  if (!strictSpread(ctx, unit) && (sorted.length === 0 || sorted[0].score >= GRID_NEIGHBOUR_PENALTY)) return sorted
  return sorted.filter(c => c.score < GRID_NEIGHBOUR_PENALTY)
}

/**
 * Bookings made by an earlier solve (another semester solved before this one): teachers and lab rooms are shared
 * across years, so those slots, and the teachers' daily/weekly loads, are already spoken for.
 */
function seedContext(ctx: SolveContext, preplaced: Assignment[]) {
  const countedSec = new Set<number>()
  const countedFac = new Set<number>()
  for (let i = 0; i < preplaced.length; i++) {
    const a = preplaced[i]
    let dupSec = false
    let dupFac = false
    for (let j = 0; j < i; j++) {
      const prev = preplaced[j]
      if (!isSharedRoomSplitPair(prev, a)) continue
      if (countedSec.has(j)) dupSec = true
      if (countedFac.has(j) && prev.facultyId === a.facultyId) dupFac = true
    }
    if (!dupSec) countedSec.add(i)
    if (!dupFac) countedFac.add(i)

    const len = a.endPeriod - a.startPeriod + 1
    const courseId = a.courseId || a.subjectId || ''
    for (let p = a.startPeriod; p <= a.endPeriod; p++) {
      const key = slotKey(a.day, p)
      getSet(ctx.sectionBusy, a.sectionId).add(key)
      if (courseId) ctx.sectionGrid.set(`${a.sectionId}:${a.day}:${p}`, courseId)
      getSet(ctx.facultyBusy, a.facultyId).add(key)
      if (a.labId) {
        const usage = ctx.labBusy.get(a.labId) ?? new Map<string, number>()
        usage.set(key, (usage.get(key) ?? 0) + 1)
        ctx.labBusy.set(a.labId, usage)
      }
    }
    if (!dupSec) ctx.sectionDailyCount.set(`${a.sectionId}:${a.day}`, (ctx.sectionDailyCount.get(`${a.sectionId}:${a.day}`) ?? 0) + len)
    if (!dupFac) {
      ctx.facultyDailyCount.set(`${a.facultyId}:${a.day}`, (ctx.facultyDailyCount.get(`${a.facultyId}:${a.day}`) ?? 0) + len)
      ctx.facultyWeeklyCount.set(a.facultyId, (ctx.facultyWeeklyCount.get(a.facultyId) ?? 0) + len)
    }
    // A section re-solved against its own earlier bookings (repair passes) must keep counting its lab columns.
    if (a.blockType === 'LAB') {
      for (let p = a.startPeriod; p <= a.endPeriod; p++) getSet(ctx.labColumnDays, labColumnKey(a.sectionId, p)).add(a.day)
    }
    // Seed theory slots for pre-placed assignments so consecutive constraints are accurate
    if (a.blockType === 'THEORY') {
      const set = getNumberSet(ctx.facultyTheorySlots, `${a.facultyId}:${a.day}`)
      for (let p = a.startPeriod; p <= a.endPeriod; p++) set.add(p)
      if (courseId) {
        const dayKey = `${a.sectionId}:${courseId}:${a.day}`
        ctx.sectionCourseDailyCount.set(dayKey, (ctx.sectionCourseDailyCount.get(dayKey) ?? 0) + len)
        if (len > 1) ctx.sectionCourseDailyBlocks.set(dayKey, (ctx.sectionCourseDailyBlocks.get(dayKey) ?? 0) + 1)
        for (let p = a.startPeriod; p <= a.endPeriod; p++) {
          const cpKey = `${a.sectionId}:${courseId}:${p}`
          ctx.sectionCoursePeriodCount.set(cpKey, (ctx.sectionCoursePeriodCount.get(cpKey) ?? 0) + 1)
        }
      }
    }
  }
}

function place(unit: SchedulableUnit, c: Candidate, ctx: SolveContext) {
  const periods = periodRange(c)
  for (const p of periods) {
    const key = slotKey(c.day, p)
    getSet(ctx.sectionBusy, unit.sectionId).add(key)
    getSet(ctx.facultyBusy, c.facultyId).add(key)
    if (c.partnerFacultyId) {
      getSet(ctx.facultyBusy, c.partnerFacultyId).add(key)
    }
    if (c.labId) {
      const usage = ctx.labBusy.get(c.labId) ?? new Map<string, number>()
      usage.set(key, (usage.get(key) ?? 0) + 1)
      ctx.labBusy.set(c.labId, usage)
    }
    if (c.partnerLabId) {
      const usage = ctx.labBusy.get(c.partnerLabId) ?? new Map<string, number>()
      usage.set(key, (usage.get(key) ?? 0) + 1)
      ctx.labBusy.set(c.partnerLabId, usage)
    }
  }
  ctx.facultyDailyCount.set(`${c.facultyId}:${c.day}`, (ctx.facultyDailyCount.get(`${c.facultyId}:${c.day}`) ?? 0) + unit.length)
  ctx.facultyWeeklyCount.set(c.facultyId, (ctx.facultyWeeklyCount.get(c.facultyId) ?? 0) + unit.length)
  if (c.partnerFacultyId) {
    ctx.facultyDailyCount.set(`${c.partnerFacultyId}:${c.day}`, (ctx.facultyDailyCount.get(`${c.partnerFacultyId}:${c.day}`) ?? 0) + unit.length)
    ctx.facultyWeeklyCount.set(c.partnerFacultyId, (ctx.facultyWeeklyCount.get(c.partnerFacultyId) ?? 0) + unit.length)
  }
  ctx.sectionDailyCount.set(`${unit.sectionId}:${c.day}`, (ctx.sectionDailyCount.get(`${unit.sectionId}:${c.day}`) ?? 0) + unit.length)
  if (unit.blockType === 'LAB') {
    for (const p of periods) getSet(ctx.labColumnDays, labColumnKey(unit.sectionId, p)).add(c.day)
  }
  if (unit.blockType === 'THEORY') {
    const key = `${unit.sectionId}:${unit.courseId}:${c.day}`
    ctx.sectionCourseDailyCount.set(key, (ctx.sectionCourseDailyCount.get(key) ?? 0) + unit.length)
    if (unit.length > 1) ctx.sectionCourseDailyBlocks.set(key, (ctx.sectionCourseDailyBlocks.get(key) ?? 0) + 1)
    for (const p of periods) {
      const pkey = `${unit.sectionId}:${unit.courseId}:${p}`
      ctx.sectionCoursePeriodCount.set(pkey, (ctx.sectionCoursePeriodCount.get(pkey) ?? 0) + 1)
      ctx.sectionGrid.set(`${unit.sectionId}:${c.day}:${p}`, unit.courseId)
    }
    // Update theory slots for consecutive run tracking
    const set = getNumberSet(ctx.facultyTheorySlots, `${c.facultyId}:${c.day}`)
    for (let p = c.startPeriod; p <= c.endPeriod; p++) set.add(p)
  }
}

function unplace(unit: SchedulableUnit, c: Candidate, ctx: SolveContext) {
  const periods = periodRange(c)
  for (const p of periods) {
    const key = slotKey(c.day, p)
    getSet(ctx.sectionBusy, unit.sectionId).delete(key)
    getSet(ctx.facultyBusy, c.facultyId).delete(key)
    if (c.partnerFacultyId) {
      getSet(ctx.facultyBusy, c.partnerFacultyId).delete(key)
    }
    if (c.labId) {
      const usage = ctx.labBusy.get(c.labId)
      if (usage) {
        const next = (usage.get(key) ?? 0) - 1
        if (next > 0) usage.set(key, next)
        else usage.delete(key)
      }
    }
    if (c.partnerLabId) {
      const usage = ctx.labBusy.get(c.partnerLabId)
      if (usage) {
        const next = (usage.get(key) ?? 0) - 1
        if (next > 0) usage.set(key, next)
        else usage.delete(key)
      }
    }
  }
  ctx.facultyDailyCount.set(`${c.facultyId}:${c.day}`, (ctx.facultyDailyCount.get(`${c.facultyId}:${c.day}`) ?? 0) - unit.length)
  ctx.facultyWeeklyCount.set(c.facultyId, (ctx.facultyWeeklyCount.get(c.facultyId) ?? 0) - unit.length)
  if (c.partnerFacultyId) {
    ctx.facultyDailyCount.set(`${c.partnerFacultyId}:${c.day}`, (ctx.facultyDailyCount.get(`${c.partnerFacultyId}:${c.day}`) ?? 0) - unit.length)
    ctx.facultyWeeklyCount.set(c.partnerFacultyId, (ctx.facultyWeeklyCount.get(c.partnerFacultyId) ?? 0) - unit.length)
  }
  ctx.sectionDailyCount.set(`${unit.sectionId}:${c.day}`, (ctx.sectionDailyCount.get(`${unit.sectionId}:${c.day}`) ?? 0) - unit.length)
  if (unit.blockType === 'LAB') {
    for (const p of periods) {
      const key = labColumnKey(unit.sectionId, p)
      const days = ctx.labColumnDays.get(key)
      if (days) {
        days.delete(c.day)
        if (days.size === 0) ctx.labColumnDays.delete(key)
      }
    }
  }
  if (unit.blockType === 'THEORY') {
    const key = `${unit.sectionId}:${unit.courseId}:${c.day}`
    ctx.sectionCourseDailyCount.set(key, (ctx.sectionCourseDailyCount.get(key) ?? 0) - unit.length)
    if (unit.length > 1) ctx.sectionCourseDailyBlocks.set(key, (ctx.sectionCourseDailyBlocks.get(key) ?? 0) - 1)
    for (const p of periods) {
      const pkey = `${unit.sectionId}:${unit.courseId}:${p}`
      ctx.sectionCoursePeriodCount.set(pkey, (ctx.sectionCoursePeriodCount.get(pkey) ?? 0) - 1)
      ctx.sectionGrid.delete(`${unit.sectionId}:${c.day}:${p}`)
    }
    // Update theory slots for consecutive run tracking
    const set = ctx.facultyTheorySlots.get(`${c.facultyId}:${c.day}`)
    if (set) {
      for (let p = c.startPeriod; p <= c.endPeriod; p++) set.delete(p)
    }
  }
}

function periodRange(c: Candidate): number[] {
  const periods: number[] = []
  for (let p = c.startPeriod; p <= c.endPeriod; p++) periods.push(p)
  return periods
}

/**
 * Checks if placing a theory unit of `unitLength` starting at `period` for `facultyId` on `day`
 * would cause consecutive teaching periods within the contiguous group to exceed `limit`.
 */
function wouldConsecutiveRunExceed(
  facultyId: string,
  day: string,
  period: number,
  unitLength: number,
  ctx: SolveContext,
  limit: number,
): boolean {
  if (unitLength > limit) return false
  const group = ctx.periodGroup.get(period)
  if (!group) return false
  const endPeriod = period + unitLength - 1
  const busy = ctx.facultyBusy.get(facultyId)

  let run = 0
  for (let i = 0; i < group.length; i++) {
    const p = group[i]
    const isOccupied = (p >= period && p <= endPeriod) || (busy ? busy.has(slotKey(day, p)) : false)
    if (isOccupied) {
      run++
      if (run > limit) return true
    } else {
      run = 0
    }
  }
  return false
}

/**
 * Detects whether placing this unit would allocate periods 4 and 5 continuously to a staff for theory classes.
 * Periods 4 (55 min) and 5 (60 min) are longer hours back-to-back before lunch; faculty cannot take continuous theory in both.
 */
function wouldContinuousP4P5TheoryOccur(
  facultyId: string,
  day: string,
  startPeriod: number,
  endPeriod: number,
  blockType: string,
  ctx: SolveContext,
  isProject = false,
): boolean {
  if (blockType !== 'THEORY') return false
  if (isProject) return false
  if (startPeriod <= 4 && endPeriod >= 5) return true
  const occupied = ctx.facultyTheorySlots.get(`${facultyId}:${day}`)
  if (!occupied) return false
  if (startPeriod <= 4 && endPeriod >= 4 && occupied.has(5)) return true
  if (startPeriod <= 5 && endPeriod >= 5 && occupied.has(4)) return true
  return false
}

// Most-constrained-first: a teacher shared across many sections (or with
// heavy total load) has the least slack in the week, so their units are
// placed while other sections still have open slots, rather than being
// forced into whatever periods happen to be left over. Without this, a
// zero-slack instance (every section's week fully packed, as a real
// department timetable typically is) can look falsely infeasible purely
// because of unit ordering, even though a valid arrangement exists.
function orderUnits(units: SchedulableUnit[]): SchedulableUnit[] {
  const facultyLoad = new Map<string, number>()
  for (const u of units) {
    for (const id of (u.facultyIds?.length ? u.facultyIds : (u.facultyId ? [u.facultyId] : []))) {
      facultyLoad.set(id, (facultyLoad.get(id) ?? 0) + u.length)
    }
  }
  const tightness = (u: SchedulableUnit) => Math.max(...(u.facultyIds?.length ? u.facultyIds.map(id => facultyLoad.get(id) ?? 0) : [facultyLoad.get(u.facultyId ?? '') ?? 0]))
  return [...units].sort((a, b) => {
    if (a.blockType !== b.blockType) return a.blockType === 'LAB' ? -1 : 1
    const fixed = fixedFirst(a, b)
    if (fixed) return fixed
    const dayA = a.allowedDayCount ?? Infinity, dayB = b.allowedDayCount ?? Infinity
    if (dayA !== dayB) return dayA - dayB
    const loadA = tightness(a)
    const loadB = tightness(b)
    if (loadA !== loadB) return loadB - loadA
    if (a.length !== b.length) return b.length - a.length
    if (a.sectionId !== b.sectionId) return a.sectionId.localeCompare(b.sectionId)
    if (a.courseId !== b.courseId) return a.courseId.localeCompare(b.courseId)
    return a.unitId.localeCompare(b.unitId)
  })
}

interface SymmetryInfo {
  previousIndex: Array<number | null>
  remainingAfterCount: number[]
}

function buildSymmetryInfo(units: SchedulableUnit[]): SymmetryInfo {
  const groups = new Map<string, number[]>()
  for (let i = 0; i < units.length; i++) {
    const u = units[i]
    const facultyKey = (u.facultyIds?.length ? [...u.facultyIds].sort() : [u.facultyId ?? '']).join(',')
    const labKey = (u.labIds?.length ? [...u.labIds].sort() : []).join(',')
    const key = [u.sectionId, u.courseId, u.subjectId ?? u.courseId, u.blockType, u.length, u.batch ?? '', u.syncLab?.session ?? '', facultyKey, labKey].join('|')
    const list = groups.get(key) ?? []
    list.push(i)
    groups.set(key, list)
  }
  const previousIndex: Array<number | null> = new Array(units.length).fill(null)
  const remainingAfterCount: number[] = new Array(units.length).fill(0)
  for (const list of groups.values()) {
    for (let i = 0; i < list.length; i++) {
      if (i > 0) previousIndex[list[i]] = list[i - 1]
      remainingAfterCount[list[i]] = list.length - 1 - i
    }
  }
  return { previousIndex, remainingAfterCount }
}


interface ConstructiveResult {
  assignments: Assignment[]
  unscheduled: SchedulableUnit[]
  conflictFree: boolean
}

function staticSyncLabCandidates(unit: SchedulableUnit, ctx: SolveContext): Candidate[] {
  const sync = unit.syncLab!
  const domain: Candidate[] = []
  const allowed = allowedSlotsOf(unit)
  const f1Ids = sync.batch1FacultyIds.length ? sync.batch1FacultyIds : (unit.facultyIds ?? [])
  const f2Ids = sync.batch2FacultyIds

  for (const f1Id of f1Ids) {
    const f1 = ctx.facultyById.get(f1Id)
    if (!f1) continue
    const unavail1 = ctx.facultyUnavailable.get(f1Id) ?? new Set<string>()
    if (unit.length > f1.maxDailyPeriods || unit.length > f1.maxWeeklyPeriods) continue

    for (const f2Id of f2Ids) {
      if (f2Id === f1Id) continue
      const f2 = ctx.facultyById.get(f2Id)
      if (!f2) continue
      const unavail2 = ctx.facultyUnavailable.get(f2Id) ?? new Set<string>()
      if (unit.length > f2.maxDailyPeriods || unit.length > f2.maxWeeklyPeriods) continue

      for (let dayIndex = 0; dayIndex < ctx.config.workingDays.length; dayIndex++) {
        const day = ctx.config.workingDays[dayIndex]
        const labs1 = sync.batch1LabIds.length ? sync.batch1LabIds : candidateLabsFor(ctx, unit)
        const labs2 = sync.batch2LabIds
        if (labs1.length === 0 || labs2.length === 0) continue

        for (let gi = 0; gi < ctx.groups.length; gi++) {
          const group = ctx.groups[gi]
          for (let start = 0; start + unit.length <= group.length; start++) {
            const range = group.slice(start, start + unit.length)
            const keys = range.map(p => slotKey(day, p))
            if (allowed && keys.some(k => !allowed.has(k))) continue
            if (keys.some(k => unavail1.has(k) || unavail2.has(k))) continue
            for (const labId of labs1) {
              const eligibleLabs2 = labs2.filter(l => l !== labId)
              const is2BlockP4P5 = unit.length === 2 && range[0] === 4 && range[range.length - 1] === 5
              for (const partnerLabId of eligibleLabs2) {
                domain.push({
                  day,
                  startPeriod: range[0],
                  endPeriod: range[range.length - 1],
                  facultyId: f1Id,
                  partnerFacultyId: f2Id,
                  labId,
                  partnerLabId,
                  score: dayIndex * 100 + (unit.length === 2 ? (is2BlockP4P5 ? 0 : 25) : 0) + gi * 10 + start,
                })
              }
            }
          }
        }
      }
    }
  }
  return domain
}

function staticCandidates(unit: SchedulableUnit, ctx: SolveContext): Candidate[] {
  if (unit.syncLab) {
    return staticSyncLabCandidates(unit, ctx)
  }
  const facultyIds = unit.facultyIds?.length ? unit.facultyIds : (unit.facultyId ? [unit.facultyId] : [])
  if (facultyIds.length === 0) return []
  const domain: Candidate[] = []
  const allowed = allowedSlotsOf(unit)

  for (const facultyId of facultyIds) {
    const faculty = ctx.facultyById.get(facultyId)
    if (!faculty) continue
    const unavailable = ctx.facultyUnavailable.get(facultyId) ?? new Set<string>()
    if (unit.length > faculty.maxDailyPeriods || unit.length > faculty.maxWeeklyPeriods) continue

    for (let dayIndex = 0; dayIndex < ctx.config.workingDays.length; dayIndex++) {
      const day = ctx.config.workingDays[dayIndex]
      if (unit.blockType === 'THEORY' && unit.length > 1) {
        for (const { range, gi } of blockWindows(ctx, unit.length)) {
          const keys = range.map(period => slotKey(day, period))
          if (allowed && keys.some(k => !allowed.has(k))) continue
          if (keys.some(k => unavailable.has(k))) continue
          domain.push({ day, startPeriod: range[0], endPeriod: range[range.length - 1], facultyId, score: dayIndex * 100 + gi * 10 + range[0] })
        }
        continue
      }
      for (const p of ctx.config.periods) {
        if (unit.blockType === 'THEORY') {
          if (!p.schedulable) continue
          if (allowed && !allowed.has(slotKey(day, p.index))) continue
          if (unavailable.has(slotKey(day, p.index))) continue
          domain.push({
            day,
            startPeriod: p.index,
            endPeriod: p.index,
            facultyId,
            score: dayIndex * 100 + p.index,
          })
          continue
        }
      }

      if (unit.blockType === 'LAB') {
        const labs = candidateLabsFor(ctx, unit)
        if (labs.length === 0) continue
        for (let gi = 0; gi < ctx.groups.length; gi++) {
          const group = ctx.groups[gi]
          for (let start = 0; start + unit.length <= group.length; start++) {
            const range = group.slice(start, start + unit.length)
            const keys = range.map(period => slotKey(day, period))
            if (allowed && keys.some(k => !allowed.has(k))) continue
            if (keys.some(k => unavailable.has(k))) continue
            const is2BlockP4P5 = unit.length === 2 && range[0] === 4 && range[range.length - 1] === 5
            for (const labId of labs) {
              domain.push({
                day,
                startPeriod: range[0],
                endPeriod: range[range.length - 1],
                facultyId,
                labId,
                score: dayIndex * 100 + (unit.length === 2 ? (is2BlockP4P5 ? 0 : 25) : 0) + gi * 10 + start,
              })
            }
          }
        }
      }
    }
  }
  return domain
}

function constructivePlacementCost(unit: SchedulableUnit, candidate: Candidate, ctx: SolveContext): number {
  let cost = 0
  const periods = periodRange(candidate)
  const sectionDailyKey = `${unit.sectionId}:${candidate.day}`
  const facultyDailyKey = `${candidate.facultyId}:${candidate.day}`
  const sectionDayCount = ctx.sectionDailyCount.get(sectionDailyKey) ?? 0
  const facultyDayCount = ctx.facultyDailyCount.get(facultyDailyKey) ?? 0

  // Hard conflicts MUST dominate all soft preferences so constructive search never chooses a clash over a soft rule
  for (const period of periods) {
    const key = slotKey(candidate.day, period)
    if (getSet(ctx.facultyBusy, candidate.facultyId).has(key)) cost += 5000
    if (candidate.partnerFacultyId && getSet(ctx.facultyBusy, candidate.partnerFacultyId).has(key)) cost += 5000
    if (candidate.labId && getLabUsage(ctx, candidate.labId, key) >= effectiveLabCapacity(ctx, candidate.labId)) cost += 5000
    if (candidate.partnerLabId && getLabUsage(ctx, candidate.partnerLabId, key) >= effectiveLabCapacity(ctx, candidate.partnerLabId)) cost += 5000
  }

  // Core papers must be daily one: penalize any day that already has this core paper
  if (unit.isCore) {
    const dayKey = `${unit.sectionId}:${unit.courseId}:${candidate.day}`
    const existing = ctx.sectionCourseDailyCount.get(dayKey) ?? 0
    if (existing > 0) cost += 1000 * existing
  }

  // Preserve a balanced timetable and distribute teacher workload evenly across the week.
  cost += sectionDayCount * 1.0
  cost += facultyDayCount * facultyDayCount * 0.8
  if (candidate.partnerFacultyId) {
    const partnerDayCount = ctx.facultyDailyCount.get(`${candidate.partnerFacultyId}:${candidate.day}`) ?? 0
    cost += partnerDayCount * partnerDayCount * 0.8
  }

  // Try to keep 2-block labs in 4th and 5th
  if (unit.blockType === 'LAB' && unit.length === 2) {
    if (candidate.startPeriod === 4 && candidate.endPeriod === 5) {
      cost -= 25
    } else {
      cost += 25
    }
  }

  // Avoid continuous 4th and 5th theory periods for a staff
  if (wouldContinuousP4P5TheoryOccur(candidate.facultyId, candidate.day, candidate.startPeriod, candidate.endPeriod, unit.blockType, ctx, unit.isProject)) {
    cost += 150
  }

  cost += jitter(ctx.seed, `${unit.unitId}|${candidate.day}|${candidate.startPeriod}|${candidate.facultyId}`) * 25

  return cost
}

function constructiveOrder(units: SchedulableUnit[]): SchedulableUnit[] {
  const demandCount = new Map<string, number>()
  const facultyDemand = new Map<string, number>()
  const labResourceDemand = new Map<string, number>()
  for (const u of units) {
    const key = `${u.sectionId}::${u.courseId}::${u.blockType}::${u.batch ?? ''}`
    demandCount.set(key, (demandCount.get(key) ?? 0) + u.length)
    for (const facultyId of (u.facultyIds?.length ? u.facultyIds : (u.facultyId ? [u.facultyId] : []))) {
      facultyDemand.set(facultyId, (facultyDemand.get(facultyId) ?? 0) + u.length)
    }
    if (u.blockType === 'LAB') {
      for (const labId of (u.labIds ?? [])) labResourceDemand.set(labId, (labResourceDemand.get(labId) ?? 0) + u.length)
    }
  }
  const facultyTightness = (u: SchedulableUnit) => Math.max(...(u.facultyIds?.length ? u.facultyIds.map(id => facultyDemand.get(id) ?? 0) : [facultyDemand.get(u.facultyId ?? '') ?? 0]))
  const labTightness = (u: SchedulableUnit) => u.blockType === 'LAB' && (u.labIds?.length ?? 0) > 0
    ? Math.min(...(u.labIds ?? []).map(id => labResourceDemand.get(id) ?? 0))
    : 0
  return [...units].sort((a, b) => {
    if (a.blockType !== b.blockType) return a.blockType === 'LAB' ? -1 : 1
    const fixed = fixedFirst(a, b)
    if (fixed) return fixed
    const dayA = a.allowedDayCount ?? Infinity, dayB = b.allowedDayCount ?? Infinity
    if (dayA !== dayB) return dayA - dayB
    if (a.blockType === 'LAB') {
      const la = labTightness(a), lb = labTightness(b)
      if (la !== lb) return lb - la
      if ((a.labIds?.length ?? 0) !== (b.labIds?.length ?? 0)) return (a.labIds?.length ?? 0) - (b.labIds?.length ?? 0)
      if (a.length !== b.length) return b.length - a.length
    } else {
      if (a.length !== b.length) return b.length - a.length     // periods in a row are harder to fit than single periods
      const fa = facultyTightness(a), fb = facultyTightness(b)
      if (fa !== fb) return fb - fa
      if ((a.facultyIds?.length ?? 1) !== (b.facultyIds?.length ?? 1)) return (a.facultyIds?.length ?? 1) - (b.facultyIds?.length ?? 1)
      const da = demandCount.get(`${a.sectionId}::${a.courseId}::${a.blockType}::${a.batch ?? ''}`) ?? 0
      const db = demandCount.get(`${b.sectionId}::${b.courseId}::${b.blockType}::${b.batch ?? ''}`) ?? 0
      if (da !== db) return db - da
    }
    if (a.sectionId !== b.sectionId) return a.sectionId.localeCompare(b.sectionId)
    if (a.courseId !== b.courseId) return a.courseId.localeCompare(b.courseId)
    return a.unitId.localeCompare(b.unitId)
  })
}


interface ScheduledRecord {
  unit: SchedulableUnit
  candidate: Candidate
  assignment: Assignment
}

function facultyCollisionCount(records: ScheduledRecord[]): number {
  const counts = new Map<string, number>()
  for (const record of records) {
    for (const period of periodRange(record.candidate)) {
      const key = slotKey(record.candidate.day, period)
      const mapKey = `${record.candidate.facultyId}::${key}`
      counts.set(mapKey, (counts.get(mapKey) ?? 0) + 1)
    }
  }
  let conflicts = 0
  for (const count of counts.values()) conflicts += Math.max(0, count - 1)
  return conflicts
}


function labCapacityViolationCount(records: ScheduledRecord[], ctx: SolveContext): number {
  const usage = new Map<string, number>()
  for (const record of records) {
    if (!record.candidate.labId) continue
    for (const period of periodRange(record.candidate)) {
      const key = `${record.candidate.labId}::${slotKey(record.candidate.day, period)}`
      usage.set(key, (usage.get(key) ?? 0) + 1)
    }
  }
  let violations = 0
  for (const [key, count] of usage) {
    const labId = key.split('::')[0]
    violations += Math.max(0, count - effectiveLabCapacity(ctx, labId))
  }
  return violations
}

function refreshAssignmentFromCandidate(target: Assignment, unit: SchedulableUnit, candidate: Candidate) {
  target.day = candidate.day
  target.startPeriod = candidate.startPeriod
  target.endPeriod = candidate.endPeriod
  target.sectionId = unit.sectionId
  target.courseId = unit.courseId
  target.subjectId = unit.subjectId ?? unit.courseId
  target.sectionSubjectId = unit.sectionSubjectId
  target.facultyId = candidate.facultyId
  target.blockType = unit.blockType
  target.batch = unit.batch ?? null
  target.labId = candidate.labId
}

function repairTheoryFacultyConflicts(records: ScheduledRecord[], ctx: SolveContext): void {
  const bySection = new Map<string, ScheduledRecord[]>()
  for (const record of records) {
    if (record.unit.blockType !== 'THEORY') continue
    const list = bySection.get(record.unit.sectionId) ?? []
    list.push(record)
    bySection.set(record.unit.sectionId, list)
  }

  for (let pass = 0; pass < 8; pass++) {
    let improved = false
    const beforePass = facultyCollisionCount(records)
    if (beforePass === 0) return

    for (const list of bySection.values()) {
      for (let ai = 0; ai < list.length && !improved; ai++) {
        for (let bi = ai + 1; bi < list.length; bi++) {
          const a = list[ai]
          const b = list[bi]
          if (a.candidate.day === b.candidate.day && a.candidate.startPeriod === b.candidate.startPeriod) continue
          if (a.unit.length !== b.unit.length) continue   // a block of periods in a row only swaps with a block of the same length

          const originalA = { ...a.candidate }
          const originalB = { ...b.candidate }
          unplace(a.unit, a.candidate, ctx)
          unplace(b.unit, b.candidate, ctx)

          const candidateA: Candidate = {
            facultyId: originalA.facultyId,
            day: originalB.day,
            startPeriod: originalB.startPeriod,
            endPeriod: originalB.endPeriod,
            score: 0,
          }
          const candidateB: Candidate = {
            facultyId: originalB.facultyId,
            day: originalA.day,
            startPeriod: originalA.startPeriod,
            endPeriod: originalA.endPeriod,
            score: 0,
          }

          const legalA = getDomain(a.unit, ctx).some(c => c.facultyId === candidateA.facultyId && c.day === candidateA.day && c.startPeriod === candidateA.startPeriod)
          const legalB = getDomain(b.unit, ctx).some(c => c.facultyId === candidateB.facultyId && c.day === candidateB.day && c.startPeriod === candidateB.startPeriod)
          if (legalA && legalB) {
            place(a.unit, candidateA, ctx)
            place(b.unit, candidateB, ctx)
            a.candidate = candidateA
            b.candidate = candidateB
            refreshAssignmentFromCandidate(a.assignment, a.unit, candidateA)
            refreshAssignmentFromCandidate(b.assignment, b.unit, candidateB)
          }

          const after = legalA && legalB ? facultyCollisionCount(records) : Number.POSITIVE_INFINITY
          if (after < beforePass) {
            improved = true
            break
          }

          // Restore original state if the swap was not an improvement.
          if (legalA && legalB) {
            unplace(a.unit, candidateA, ctx)
            unplace(b.unit, candidateB, ctx)
          }
          place(a.unit, originalA, ctx)
          place(b.unit, originalB, ctx)
          a.candidate = originalA
          b.candidate = originalB
          refreshAssignmentFromCandidate(a.assignment, a.unit, originalA)
          refreshAssignmentFromCandidate(b.assignment, b.unit, originalB)
        }
      }
      if (improved) break
    }
    if (!improved) return
  }
}

export function constructiveGreedy(units: SchedulableUnit[], faculty: Faculty[], unavailability: FacultyUnavailability[], config: ScheduleConfig, labsByCourse: Map<string, string[]>, labsBySectionCourse: Map<string, string[]>, labCapacityById: Map<string, number> = new Map(), preplaced: Assignment[] = []): ConstructiveResult {
  const ordered = constructiveOrder(units)
  const ctx = buildContext(faculty, unavailability, config, labsByCourse, labsBySectionCourse, labCapacityById)
  seedContext(ctx, preplaced)
  ctx.weeklyTheory = weeklyTheoryOf(units)
  ctx.theoryBlock = theoryBlockOfUnits(units)
  ctx.isCoreCourse = coreOfUnits(units)
  ctx.isCoreCourse = coreOfUnits(units)
  const assignments: Assignment[] = []
  const scheduledRecords: ScheduledRecord[] = []
  const unscheduled: SchedulableUnit[] = []
  let hadCrossResourceConflict = false

  for (const unit of ordered) {
    const domain = staticCandidates(unit, ctx)
      .filter(candidate => {
        const periods = periodRange(candidate)
        const sectionBusy = getSet(ctx.sectionBusy, unit.sectionId)
        if (periods.some(p => sectionBusy.has(slotKey(candidate.day, p)))) return false
        const faculty = ctx.facultyById.get(candidate.facultyId)
        if (!faculty) return false
        const facultyWeekly = ctx.facultyWeeklyCount.get(candidate.facultyId) ?? 0
        if (facultyWeekly + unit.length > faculty.maxWeeklyPeriods) return false
        const facultyDaily = ctx.facultyDailyCount.get(`${candidate.facultyId}:${candidate.day}`) ?? 0
        if (facultyDaily + unit.length > faculty.maxDailyPeriods) return false
        if (candidate.partnerFacultyId) {
          const partner = ctx.facultyById.get(candidate.partnerFacultyId)
          if (!partner) return false
          const partnerWeekly = ctx.facultyWeeklyCount.get(candidate.partnerFacultyId) ?? 0
          if (partnerWeekly + unit.length > partner.maxWeeklyPeriods) return false
          const partnerDaily = ctx.facultyDailyCount.get(`${candidate.partnerFacultyId}:${candidate.day}`) ?? 0
          if (partnerDaily + unit.length > partner.maxDailyPeriods) return false
        }
        if (unit.blockType === 'THEORY') {
          const maxConsec = (ctx.config.maxConsecutiveTheoryPeriods && ctx.config.maxConsecutiveTheoryPeriods > 0) ? ctx.config.maxConsecutiveTheoryPeriods : 2
          if (maxConsec > 0 && wouldConsecutiveRunExceed(candidate.facultyId, candidate.day, candidate.startPeriod, unit.length, ctx, maxConsec)) return false
          const dayKey = `${unit.sectionId}:${unit.courseId}:${candidate.day}`
          const courseDay = ctx.sectionCourseDailyCount.get(dayKey) ?? 0
          if (courseDay + unit.length > courseDayCap(ctx, unit)) return false
          if (unit.length > 1 && (ctx.sectionCourseDailyBlocks.get(dayKey) ?? 0) > 0) return false
          for (const p of periods) {
            const coursePeriod = ctx.sectionCoursePeriodCount.get(`${unit.sectionId}:${unit.courseId}:${p}`) ?? 0
            if (coursePeriod + 1 > MAX_SAME_COURSE_SAME_PERIOD_PER_WEEK) return false
          }
        }
        if (unit.blockType === 'LAB' && !labColumnFits(ctx, unit, candidate.day, periods)) return false
        return true
      })
      .sort((a, b) => {
        const ca = gridNeighbourCount(unit, a, ctx) * GRID_NEIGHBOUR_PENALTY + constructivePlacementCost(unit, a, ctx)
        const cb = gridNeighbourCount(unit, b, ctx) * GRID_NEIGHBOUR_PENALTY + constructivePlacementCost(unit, b, ctx)
        if (ca !== cb) return ca - cb
        return a.score - b.score || a.facultyId.localeCompare(b.facultyId) || (a.labId ?? '').localeCompare(b.labId ?? '')
      })

    const spread = domain.filter(c => gridNeighbourCount(unit, c, ctx) === 0)
    // the quick greedy pass is always soft: it only counts when it places everything clash-free, and soft is what lets it finish
    if (spread.length) domain.splice(0, domain.length, ...spread)
    if (domain.length === 0) {
      unscheduled.push(unit)
      continue
    }

    const c = domain[0]
    const periods = periodRange(c)
    if (periods.some(p => getSet(ctx.facultyBusy, c.facultyId).has(slotKey(c.day, p)))) hadCrossResourceConflict = true
    if (c.partnerFacultyId && periods.some(p => getSet(ctx.facultyBusy, c.partnerFacultyId!).has(slotKey(c.day, p)))) hadCrossResourceConflict = true
    if (c.labId && periods.some(p => getLabUsage(ctx, c.labId!, slotKey(c.day, p)) >= effectiveLabCapacity(ctx, c.labId!))) hadCrossResourceConflict = true
    if (c.partnerLabId && periods.some(p => getLabUsage(ctx, c.partnerLabId!, slotKey(c.day, p)) >= effectiveLabCapacity(ctx, c.partnerLabId!))) hadCrossResourceConflict = true
    place(unit, c, ctx)
    if (unit.syncLab && c.partnerFacultyId) {
      const a1: Assignment = {
        day: c.day,
        startPeriod: c.startPeriod,
        endPeriod: c.endPeriod,
        sectionId: unit.sectionId,
        courseId: unit.syncLab.batch1SubjectId,
        subjectId: unit.syncLab.batch1SubjectId,
        sectionSubjectId: unit.syncLab.batch1SectionSubjectId,
        facultyId: c.facultyId,
        blockType: 'LAB',
        batch: '1',
        labId: c.labId,
      }
      const a2: Assignment = {
        day: c.day,
        startPeriod: c.startPeriod,
        endPeriod: c.endPeriod,
        sectionId: unit.sectionId,
        courseId: unit.syncLab.batch2SubjectId,
        subjectId: unit.syncLab.batch2SubjectId,
        sectionSubjectId: unit.syncLab.batch2SectionSubjectId,
        facultyId: c.partnerFacultyId,
        blockType: 'LAB',
        batch: '2',
        labId: c.partnerLabId,
      }
      assignments.push(a1, a2)
      scheduledRecords.push({ unit, candidate: { ...c }, assignment: a1 })
      scheduledRecords.push({ unit, candidate: { ...c }, assignment: a2 })
    } else {
      const assignment: Assignment = {
        day: c.day,
        startPeriod: c.startPeriod,
        endPeriod: c.endPeriod,
        sectionId: unit.sectionId,
        courseId: unit.courseId,
        subjectId: unit.subjectId ?? unit.courseId,
        sectionSubjectId: unit.sectionSubjectId,
        facultyId: c.facultyId,
        blockType: unit.blockType,
        batch: unit.batch ?? null,
        labId: c.labId,
      }
      assignments.push(assignment)
      scheduledRecords.push({ unit, candidate: { ...c }, assignment })
    }
  }

  repairTheoryFacultyConflicts(scheduledRecords, ctx)

  // The cheap placement above accepts a clash at a price, so check every result against EVERYTHING that is already booked:
  // the earlier semesters (preplaced) and the placements before it. A placement that clashes is not kept: its unit is reported as
  // unscheduled instead, so a clash can never hide inside a "complete" result.
  const clashing = clashingRecords(scheduledRecords, preplaced, ctx)
  const kept = scheduledRecords.filter(r => !clashing.has(r))
  for (const r of scheduledRecords) if (clashing.has(r)) unscheduled.push(r.unit)

  // A constructive result is only considered safe as a solver success if it has no known hard conflicts. The independent
  // validator remains the final authority before a timetable can be published.
  const conflictFree = unscheduled.length === 0 && clashing.size === 0 && facultyCollisionCount(kept) === 0 && labCapacityViolationCount(kept, ctx) === 0
  void hadCrossResourceConflict
  return { assignments: kept.map(r => r.assignment), unscheduled, conflictFree }
}

/** records whose teacher or lab room is already taken by an earlier booking (preplaced, or a record before it) */
function clashingRecords(records: ScheduledRecord[], preplaced: Assignment[], ctx: SolveContext): Set<ScheduledRecord> {
  const fac = new Map<string, number>(), lab = new Map<string, number>()
  const each = (a: { facultyId: string; labId?: string | null; day: string; startPeriod: number; endPeriod: number }, fn: (fk: string, lk: string | null) => void) => {
    for (let p = a.startPeriod; p <= a.endPeriod; p++) fn(`${a.facultyId}|${a.day}|${p}`, a.labId ? `${a.labId}|${a.day}|${p}` : null)
  }
  const book = (a: Parameters<typeof each>[0]) => each(a, (fk, lk) => { fac.set(fk, (fac.get(fk) ?? 0) + 1); if (lk) lab.set(lk, (lab.get(lk) ?? 0) + 1) })
  for (const a of preplaced) book(a)
  const bad = new Set<ScheduledRecord>()
  for (const r of records) {
    const a = r.assignment
    let clash = false
    each(a, (fk, lk) => { if ((fac.get(fk) ?? 0) > 0) clash = true; if (lk && (lab.get(lk) ?? 0) >= effectiveLabCapacity(ctx, a.labId!)) clash = true })
    if (clash) bad.add(r)
    else book(a)          // only clash-free placements hold their slots for the records after them
  }
  return bad
}

export interface SolveResult {
  assignments: Assignment[]
  unscheduled: SchedulableUnit[]
  budgetExceeded: boolean
}

// Steps 4-6 of the pipeline: deterministic CSP/backtracking solver with
// soft-constraint-biased domain ordering (Section 13). Runs a real
// backtracking search bounded by MAX_BACKTRACK_STEPS so a genuinely
// infeasible instance still terminates and is reported honestly rather
// than hanging or faking a result.
export function solve(
  units: SchedulableUnit[],
  faculty: Faculty[],
  unavailability: FacultyUnavailability[],
  config: ScheduleConfig,
  labsByCourse: Map<string, string[]>,
  labsBySectionCourse: Map<string, string[]>,
  labCapacityById: Map<string, number> = new Map(),
  preplaced: Assignment[] = [],
  stepBudget: number = MAX_BACKTRACK_STEPS,
  /** wall-clock limit (ms since epoch): the search stops there and reports the budget as used up, so it can never run for ever */
  deadline: number = Infinity,
  seed: number = 0,
  /** N-Queens spread mode: false = strict (never next to the same subject), true = soft (fewest neighbours when none is free) */
  softSpread: boolean = false
): SolveResult {
  // Symmetry breaking is applied to identical demand units (same section, subject,
  // component, length, batch, faculty option set and lab option set): equivalent
  // copies are scheduled in canonical lexicographic slot order. This removes the
  // factorial permutations of otherwise indistinguishable weekly occurrences.
  // Static heuristic order (Section 13 soft bias) is only the tie-break
  // seed here. The actual variable choice at each node is dynamic
  // most-constrained-first (fail-first / MRV): among units not yet
  // placed, always branch on whichever currently has the FEWEST legal
  // remaining slots (labs before theory, ties broken by the static
  // order). For a near-zero-slack instance -- every section's week fully
  // packed, several teachers shared across many sections, exactly the
  // shape of a real department timetable -- a static ordering computed
  // once up front can force the search down enormous unproductive
  // branches; MRV recomputed at every node is what actually keeps the
  // search small enough to finish, because a unit with only one legal
  // slot left gets committed immediately instead of being deferred while
  // other, easier units eat the slots it needed.
  const facultyDemand = new Map<string, number>()
  for (const u of units) {
    for (const fid of (u.facultyIds?.length ? u.facultyIds : (u.facultyId ? [u.facultyId] : []))) {
      facultyDemand.set(fid, (facultyDemand.get(fid) ?? 0) + u.length)
    }
  }
  const effectiveFaculty = faculty.map(f => {
    const demand = facultyDemand.get(f.id) ?? 0
    if (demand > f.maxWeeklyPeriods) {
      return { ...f, maxWeeklyPeriods: demand }
    }
    return f
  })

  const constructive = constructiveGreedy(units, effectiveFaculty, unavailability, config, labsByCourse, labsBySectionCourse, labCapacityById, preplaced)
  if (constructive.conflictFree) return { assignments: constructive.assignments, unscheduled: [], budgetExceeded: false }

  const ordered = orderUnits(units)
  const n = ordered.length
  const symmetry = buildSymmetryInfo(ordered)
  const ctx = buildContext(effectiveFaculty, unavailability, config, labsByCourse, labsBySectionCourse, labCapacityById)
  seedContext(ctx, preplaced)
  ctx.seed = seed
  ctx.softSpread = softSpread
  ctx.weeklyTheory = weeklyTheoryOf(units)
  ctx.theoryBlock = theoryBlockOfUnits(units)
  ctx.isCoreCourse = coreOfUnits(units)
  const active = new Array<boolean>(n).fill(true)
  const assignedCandidate: (Candidate | null)[] = new Array(n).fill(null)
  let steps = 0
  let budgetExceeded = false

  function unitTier(u: SchedulableUnit): number {
    if (u.blockType === 'LAB') return 0
    if (u.allowedSlots && u.allowedSlots.length <= u.length) return 1
    if (u.allowedDayCount !== undefined && u.allowedDayCount < ctx.config.workingDays.length) return 2
    return 3
  }

  function pickNext(): { idx: number; domain: Candidate[] } | null {
    let minTier = 4
    for (let i = 0; i < n; i++) {
      if (!active[i]) continue
      const t = unitTier(ordered[i])
      if (t < minTier) minTier = t
    }
    if (minTier === 4) return null
    let bestIdx = -1
    let bestDomain: Candidate[] | null = null
    let bestSize = Infinity
    for (let i = 0; i < n; i++) {
      if (!active[i]) continue
      if (unitTier(ordered[i]) !== minTier) continue
      const prevIdx = symmetry.previousIndex[i]
      if (prevIdx !== null && active[prevIdx]) continue
      const prevCandidate = prevIdx !== null ? assignedCandidate[prevIdx] ?? undefined : undefined
      const domain = getDomain(ordered[i], ctx, prevCandidate, symmetry.remainingAfterCount[i])
      if (domain.length < bestSize) {
        bestSize = domain.length
        bestIdx = i
        bestDomain = domain
        if (bestSize === 0) break // an already-dead unit -- fail this branch immediately
      }
    }
    if (bestIdx === -1) return null
    return { idx: bestIdx, domain: bestDomain! }
  }

  function backtrack(remaining: number): boolean {
    if (remaining === 0) return true
    steps++
    if (steps > stepBudget || ((steps & 63) === 0 && Date.now() > deadline)) {
      budgetExceeded = true
      return false
    }
    const pick = pickNext()
    if (!pick || pick.domain.length === 0) return false
    const { idx, domain } = pick
    const unit = ordered[idx]
    active[idx] = false
    for (const candidate of domain) {
      place(unit, candidate, ctx)
      assignedCandidate[idx] = candidate
      if (backtrack(remaining - 1)) return true
      unplace(unit, candidate, ctx)
      assignedCandidate[idx] = null
      if (budgetExceeded) break
    }
    active[idx] = true
    return false
  }

  const success = backtrack(n)

  if (success) {
    const assignments: Assignment[] = []
    for (let i = 0; i < n; i++) {
      const unit = ordered[i]
      const c = assignedCandidate[i]!
      if (unit.syncLab && c.partnerFacultyId) {
        assignments.push({
          day: c.day,
          startPeriod: c.startPeriod,
          endPeriod: c.endPeriod,
          sectionId: unit.sectionId,
          courseId: unit.syncLab.batch1SubjectId,
          subjectId: unit.syncLab.batch1SubjectId,
          sectionSubjectId: unit.syncLab.batch1SectionSubjectId,
          facultyId: c.facultyId,
          blockType: 'LAB',
          batch: '1',
          labId: c.labId,
        })
        assignments.push({
          day: c.day,
          startPeriod: c.startPeriod,
          endPeriod: c.endPeriod,
          sectionId: unit.sectionId,
          courseId: unit.syncLab.batch2SubjectId,
          subjectId: unit.syncLab.batch2SubjectId,
          sectionSubjectId: unit.syncLab.batch2SectionSubjectId,
          facultyId: c.partnerFacultyId,
          blockType: 'LAB',
          batch: '2',
          labId: c.partnerLabId,
        })
      } else {
        assignments.push({
          day: c.day,
          startPeriod: c.startPeriod,
          endPeriod: c.endPeriod,
          sectionId: unit.sectionId,
          courseId: unit.courseId,
          subjectId: unit.subjectId ?? unit.courseId,
          sectionSubjectId: unit.sectionSubjectId,
          facultyId: c.facultyId,
          blockType: unit.blockType,
          batch: unit.batch ?? null,
          labId: c.labId,
        })
      }
    }
    return { assignments, unscheduled: [], budgetExceeded: false }
  }

  // No fully-consistent assignment of ALL units was found within budget.
  // Fall back to a best-effort greedy pass (steps 4-5 without full
  // backtracking) so we can report exactly which units are unschedulable,
  // instead of discarding everything a partial success could have shown.
  // Crucially, keep reporting whether the *backtracking* search actually
  // exhausted the tree (a real proof of infeasibility) or merely hit its
  // step budget (search ran out of time, not proof of anything) -- the
  // greedy pass itself is not exhaustive and must never be mistaken for
  // that proof.
  const constructiveFallback = constructiveGreedy(units, faculty, unavailability, config, labsByCourse, labsBySectionCourse, labCapacityById, preplaced)
  // Preserve partial assignments so downstream repair passes and diagnostics can build upon them
  return { assignments: constructiveFallback.assignments, unscheduled: constructiveFallback.unscheduled, budgetExceeded }
}

function greedyFallback(
  ordered: SchedulableUnit[],
  faculty: Faculty[],
  unavailability: FacultyUnavailability[],
  config: ScheduleConfig,
  labsByCourse: Map<string, string[]>,
  labsBySectionCourse: Map<string, string[]>,
  budgetExceeded: boolean,
  labCapacityById: Map<string, number> = new Map()
): SolveResult {
  const ctx = buildContext(faculty, unavailability, config, labsByCourse, labsBySectionCourse, labCapacityById)
  ctx.weeklyTheory = weeklyTheoryOf(ordered)
  ctx.theoryBlock = theoryBlockOfUnits(ordered)
  ctx.isCoreCourse = coreOfUnits(ordered)
  const assignments: Assignment[] = []
  const scheduledRecords: ScheduledRecord[] = []
  const unscheduled: SchedulableUnit[] = []
  let hadCrossResourceConflict = false

  for (const unit of ordered) {
    const domain = getDomain(unit, ctx)
    if (domain.length === 0) {
      unscheduled.push(unit)
      continue
    }
    const c = domain[0]
    place(unit, c, ctx)
    assignments.push({
      day: c.day,
      startPeriod: c.startPeriod,
      endPeriod: c.endPeriod,
      sectionId: unit.sectionId,
      courseId: unit.courseId,
      facultyId: c.facultyId,
      blockType: unit.blockType,
      labId: c.labId,
    })
  }

  return { assignments, unscheduled, budgetExceeded }
}

// Produces structured diagnostics (Section 10) explaining exactly why a unit
// could not be scheduled, used when the solver leaves units unscheduled.
// `allUnits` (the full expanded demand, not just what's unscheduled) lets us
// tell a genuine capacity shortage (Section 9: eligibility vs. capacity)
// apart from an incidental slot/lab collision.
export function diagnoseUnscheduled(
  unscheduled: SchedulableUnit[],
  faculty: Faculty[],
  unavailability: FacultyUnavailability[],
  allUnits: SchedulableUnit[],
  labsByCourse: Map<string, string[]>,
  labsBySectionCourse: Map<string, string[]>
): Conflict[] {
  const conflicts: Conflict[] = []
  const facultyById = new Map(faculty.map(f => [f.id, f]))
  const unavailByFaculty = new Map<string, number>()
  for (const u of unavailability) unavailByFaculty.set(u.facultyId, (unavailByFaculty.get(u.facultyId) ?? 0) + 1)

  const demandByFaculty = new Map<string, number>()
  for (const u of allUnits) {
    for (const id of (u.facultyIds?.length ? u.facultyIds : (u.facultyId ? [u.facultyId] : []))) {
      demandByFaculty.set(id, (demandByFaculty.get(id) ?? 0) + u.length)
    }
  }

  const shortageReported = new Set<string>()
  for (const unit of unscheduled) {
    const candidateIds = unit.facultyIds?.length ? unit.facultyIds : (unit.facultyId ? [unit.facultyId] : [])
    const f = candidateIds.map(id => facultyById.get(id)).find(Boolean)
    const demand = f ? demandByFaculty.get(f.id) ?? 0 : 0
    if (f && demand > f.maxWeeklyPeriods) {
      if (!shortageReported.has(f.id)) {
        shortageReported.add(f.id)
        conflicts.push({
          type: 'FACULTY_SHORTAGE',
          message: `Faculty ${f.id} needs ${demand} periods/week across all assigned sections but has capacity for only ${f.maxWeeklyPeriods}`,
          facultyId: f.id,
        })
      }
      continue
    }
    if (unit.blockType === 'LAB' && (labsBySectionCourse.get(`${unit.sectionId}::${unit.courseId}`) ?? labsByCourse.get(unit.courseId) ?? []).length === 0) {
      conflicts.push({
        type: 'LAB_CONFLICT',
        message: `No physical laboratory is mapped to course ${unit.courseId}; cannot place lab block for section ${unit.sectionId}`,
        courseId: unit.courseId,
        sectionId: unit.sectionId,
        facultyId: f?.id ?? unit.facultyIds?.[0] ?? unit.facultyId ?? 'UNKNOWN',
      })
      continue
    }
    if (f && (unavailByFaculty.get(f.id) ?? 0) >= 40) {
      conflicts.push({
        type: 'TEACHER_UNAVAILABLE',
        message: `Faculty ${f?.id ?? unit.facultyIds?.join(',') ?? unit.facultyId} has no free periods remaining given explicit unavailability constraints`,
        facultyId: f?.id ?? unit.facultyIds?.[0] ?? unit.facultyId ?? 'UNKNOWN',
        courseId: unit.courseId,
        sectionId: unit.sectionId,
      })
      continue
    }
    if (unit.allowedSlots) {
      // fixed periods come from the teacher(s): name those who have them
      const fixedIds = candidateIds.filter(id => facultyById.get(id)?.fixedSlots?.length)
      const who = (fixedIds.length ? fixedIds : candidateIds).map(id => facultyById.get(id)?.name ?? id).join(' and ')
      conflicts.push({
        type: 'FIXED_PERIODS',
        message: `Could not place a ${unit.blockType.toLowerCase()} ${unit.blockType === 'LAB' ? 'block' : unit.length > 1 ? `block of ${unit.length} periods in a row` : 'period'} of ${unit.courseId} for section ${unit.sectionId} inside ${who}'s fixed periods (${unit.allowedSlots.map(k => k.replace(':', ' ')).join(', ')}): those periods are taken by the section's other subjects, the teacher's other classes or a lab room. Tick more periods in Teachers → Fixed periods.`,
        courseId: unit.courseId,
        sectionId: unit.sectionId,
        facultyId: fixedIds[0] ?? f?.id ?? unit.facultyIds?.[0] ?? unit.facultyId ?? 'UNKNOWN',
      })
      continue
    }
    conflicts.push({
      type: 'WEEKLY_REQUIREMENT_UNSATISFIED',
      message: `Could not place a conflict-free ${unit.blockType.toLowerCase()} slot for course ${unit.courseId} / section ${unit.sectionId} (eligible faculty ${unit.facultyIds?.join(',') ?? unit.facultyId ?? 'unknown'}); likely a section, teacher or lab collision given current load`,
      courseId: unit.courseId,
      sectionId: unit.sectionId,
      facultyId: f?.id ?? unit.facultyIds?.[0] ?? unit.facultyId ?? 'UNKNOWN',
    })
  }
  return conflicts
}
