/**
 * Lab room size vs class strength.
 *
 * A lab room's `capacity` is its number of SEATS (students). Older data used small numbers (below MIN_SEATS) to mean
 * "classes the room can host at the same time"; such a value is not a seat count. A section's `studentCount` is its
 * class strength. A room fits a section when it has at least as many seats as the section has students; when either
 * number is not set the room is allowed (and the screens say "capacity not set").
 */
import type { Lab, ScheduleConfig, Section, SectionSubject, TeachingAssignment } from '../types.js'
import { contiguousGroups } from './grid.js'
import { semesterDays } from './semesterDays.js'

export const MIN_SEATS = 10
export const MAX_SEATS = 1000
export const MAX_STRENGTH = 500

/**
 * Lab periods a room can carry in one week (Settings → Lab rooms). A room has LAB_ROOM_WEEKLY_PERIODS periods; a subject
 * reserves only the periods it needs, so the rest stay free for other subjects. Periods from several rooms are pooled
 * (6 + 6 + 6 can carry an 18-period subject) and placed in whole 2/3-period blocks, so a block is never split across
 * rooms. When the selected rooms cannot carry a subject's periods the screen warns, and the solver's pre-validation
 * refuses to generate a timetable until they can.
 */
export const LAB_ROOM_WEEKLY_PERIODS = 40

/** Seats of a room, or null when not set (or when the value is the older "classes at once" count). */
export function labSeats(capacity: number | null | undefined): number | null {
  return capacity != null && capacity >= MIN_SEATS ? capacity : null
}

/** How many classes the solver lets a room host at the same time: 1, unless the older small "classes at once" value is set. */
export function labClassesAtOnce(capacity: number | null | undefined): number {
  return capacity != null && capacity >= 1 && capacity < MIN_SEATS ? capacity : 1
}

/** Students of a section, or null when not set. */
export function sectionStrength(studentCount: number | null | undefined): number | null {
  return studentCount != null && studentCount > 0 ? studentCount : null
}

/** True when the room can hold the class, or when either number is unknown. */
export function roomFits(capacity: number | null | undefined, studentCount: number | null | undefined): boolean {
  const seats = labSeats(capacity), students = sectionStrength(studentCount)
  return seats == null || students == null || seats >= students
}

export interface LabFitProblem { labId: string; labName: string; seats: number; subjectId: string; sectionId: string; students: number }

/** One line such as "CC15 (30 seats) is too small for section Y3-D (62 students)". */
export function fitProblemText(p: LabFitProblem, subjectLabel?: string): string {
  return `${subjectLabel ? `${subjectLabel}: ` : ''}lab room ${p.labName} has ${p.seats} seats but section ${p.sectionId} has ${p.students} students`
}

/**
 * Every (section, subject, room) where the room the section's lab would use is too small. A section uses its own rooms
 * when it has any, otherwise the subject's rooms for all sections (the same rule as the solver).
 */
export function labFitProblems(input: {
  labs: Pick<Lab, 'id' | 'name' | 'capacity'>[]
  sections: Pick<Section, 'id' | 'studentCount'>[]
  offerings: { sectionId: string; subjectId: string; labPeriods: number }[]
  mappings: { labId: string; subjectId: string; sectionId?: string | null }[]
  /** offerings to leave out, as "sectionId::subjectId" (e.g. labs taught in batches) */
  skip?: Set<string>
}): LabFitProblem[] {
  const labById = new Map(input.labs.map(l => [l.id, l]))
  const strength = new Map(input.sections.map(s => [s.id, sectionStrength(s.studentCount)]))
  const out: LabFitProblem[] = []
  for (const o of input.offerings) {
    if (o.labPeriods <= 0 || input.skip?.has(`${o.sectionId}::${o.subjectId}`)) continue
    const students = strength.get(o.sectionId) ?? null
    if (students == null) continue
    const own = input.mappings.filter(m => m.subjectId === o.subjectId && m.sectionId === o.sectionId)
    const rooms = own.length ? own : input.mappings.filter(m => m.subjectId === o.subjectId && !m.sectionId)
    for (const m of rooms) {
      const lab = labById.get(m.labId)
      const seats = labSeats(lab?.capacity)
      if (lab && seats != null && seats < students) out.push({ labId: lab.id, labName: lab.name, seats, subjectId: o.subjectId, sectionId: o.sectionId, students })
    }
  }
  return out
}

/** One semester's weekly lab demand, and the rooms that demand alone needs. */
export interface LabDemandGroup {
  semester: string
  sections: number
  /** weekly lab blocks that must be placed in a room */
  blocks: number
  /** of those, blocks of 3 (or more) periods; the rest are 2-period blocks */
  longBlocks: number
  /** teaching days the semester runs on */
  days: number
  minRooms: number
  /** true when the rooms configured in Settings → Lab rooms cover THIS semester's own minimum */
  enough: boolean
}

/**
 * What the lab rooms have to carry, and the smallest number of rooms that can carry it.
 *
 * Every lab runs once a week as one continuous block of 2 periods (Technical Skill Practices and similar) or 3 periods
 * (a normal lab), and a room hosts one block at a time. With the default grid (P1–3, P4–5, P6–8) a room takes at most
 * three blocks a day, of which at most two can be 3-period blocks (a 3-period block needs a whole P1–3 or P6–8 run).
 * That gives a necessary lower bound per semester and for the whole week; `minRooms` is the largest of those bounds.
 * It is a planning minimum ("at least this many rooms"), not a promise that a timetable exists: teachers, fixed periods
 * and rooms set for one subject can still force more.
 */
export function labRoomRequirement(input: {
  labs: Pick<Lab, 'id' | 'capacity'>[]
  sections: Pick<Section, 'id' | 'semester' | 'active'>[]
  offerings: Pick<SectionSubject, 'id' | 'sectionId' | 'subjectId' | 'labPeriods' | 'labBlockLength'>[]
  teachingAssignments: Pick<TeachingAssignment, 'sectionSubjectId' | 'component' | 'batch'>[]
  mappings: { labId: string; subjectId: string; sectionId: string | null }[]
  config: ScheduleConfig
  /** subjects whose periods float (Library and similar) are not placed by the solver; leave them out */
  floating?: Set<string>
  /** offerings taught to two lab batches (paired labs) even when their teaching rows carry no batch */
  pairedOfferings?: Set<number>
}): {
  configured: number
  withSeats: number
  withoutSeats: number
  inUse: number
  weeklyBlocks: number
  longBlocks: number
  shortBlocks: number
  minRooms: number
  shortfall: number
  spare: number
  sectionsWithoutRoom: number
  groups: LabDemandGroup[]
} {
  const active = new Set(input.sections.filter(s => s.active !== false).map(s => s.id))
  const semesterOf = new Map(input.sections.map(s => [s.id, s.semester ?? '—']))

  // a section-subject taught in batches needs one lab block per batch; teaching assignments have one row per batch,
  // so count distinct batch names

  const batchNames = new Map<number, Set<string>>()
  for (const ta of input.teachingAssignments) {
    if (ta.component !== 'LAB' || !ta.batch) continue
    const set = batchNames.get(ta.sectionSubjectId) ?? new Set<string>()
    set.add(ta.batch)
    batchNames.set(ta.sectionSubjectId, set)
  }

  const runs = contiguousGroups(input.config.periods)
  const longRuns = Math.max(1, runs.filter(r => r.length >= 3).length)
  const shortRuns = Math.max(1, runs.filter(r => r.length >= 2).length)
  const allRuns = Math.max(1, runs.length)
  const departmentDays = Math.max(1, input.config.workingDays.length)

  const groups = new Map<string, { blocks: number; longBlocks: number; sections: Set<string> }>()
  let weeklyBlocks = 0, longBlocks = 0, sectionsWithoutRoom = 0
  for (const o of input.offerings) {
    if (o.labPeriods <= 0 || !active.has(o.sectionId) || input.floating?.has(o.subjectId)) continue
    const block = o.labBlockLength ?? 3
    if (block <= 0) continue
    const count = Math.floor(o.labPeriods / block) * Math.max(1, batchNames.get(o.id)?.size ?? 0, input.pairedOfferings?.has(o.id) ? 2 : 1)
    if (count <= 0) continue
    const semester = semesterOf.get(o.sectionId) ?? '—'
    const g = groups.get(semester) ?? { blocks: 0, longBlocks: 0, sections: new Set<string>() }
    g.blocks += count
    if (block >= 3) g.longBlocks += count
    g.sections.add(o.sectionId)
    groups.set(semester, g)
    weeklyBlocks += count
    if (block >= 3) longBlocks += count
    // the section has a room when the subject has one for that section, or one for all its sections
    const hasRoom = input.mappings.some(m => m.subjectId === o.subjectId && m.sectionId === o.sectionId)
      || input.mappings.some(m => m.subjectId === o.subjectId && !m.sectionId)
    if (!hasRoom) sectionsWithoutRoom++
  }

  // a room's blocks a day: one per run, and a 3-period block only fits the 3-period runs
  const roomsFor = (blocks: number, longs: number, days: number) => {
    if (blocks <= 0) return 0
    const byTotal = Math.ceil(blocks / (days * allRuns))
    const byLong = longs > 0 ? Math.ceil(longs / (days * longRuns)) : 0
    const byShort = blocks - longs > 0 ? Math.ceil((blocks - longs) / (days * shortRuns)) : 0
    return Math.max(byTotal, byLong, byShort)
  }

  const bySemester = [...groups.entries()].map(([semester, g]) => {
    const days = Math.max(1, semesterDays(input.config, semester).length)
    const minRooms = roomsFor(g.blocks, g.longBlocks, days)
    return { semester, sections: g.sections.size, blocks: g.blocks, longBlocks: g.longBlocks, days, minRooms, enough: minRooms <= input.labs.length }
  }).sort((a, b) => ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'].indexOf(a.semester) - ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'].indexOf(b.semester))

  const minRooms = Math.max(
    roomsFor(weeklyBlocks, longBlocks, departmentDays),
    ...bySemester.map(g => g.minRooms),
    0,
  )
  const configured = input.labs.length
  const withSeats = input.labs.filter(l => labSeats(l.capacity) != null).length
  const inUse = new Set(input.mappings.map(m => m.labId)).size

  return {
    configured,
    withSeats,
    withoutSeats: configured - withSeats,
    inUse,
    weeklyBlocks,
    longBlocks,
    shortBlocks: weeklyBlocks - longBlocks,
    minRooms,
    shortfall: Math.max(0, minRooms - configured),
    spare: Math.max(0, configured - minRooms),
    sectionsWithoutRoom,
    groups: bySemester,
  }
}

/* ---------------------------------------------------------------------------------------------------------------
 * Weekly room periods (24 per room)
 *
 * Each subject needs `labPeriods × sections` periods a week. A room carries LAB_ROOM_WEEKLY_PERIODS. Assigning one
 * room gives the whole subject to it; assigning two gives half to each, and a room already loaded by other semesters
 * pushes its share onto the other room. When the assigned rooms still cannot carry the periods, the mapping is
 * refused ("the lab rooms are not enough to fit all sections") and another room must be added or freed.
 * ------------------------------------------------------------------------------------------------------------- */

const SEMESTER_ORDER = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII']

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b)
}

/**
 * The largest block that divides every lab block of the subject. Allocation happens in whole blocks, so a room with 7
 * free periods gives 6 to a 3-period lab (2 blocks), never 7.
 */
export function allocationUnit(blockLengths?: (number | null | undefined)[]): number {
  const blocks = [...new Set((blockLengths ?? []).filter((n): n is number => n != null && Number.isFinite(n) && n > 0).map(n => Math.floor(n)))]
  return blocks.length ? blocks.reduce(gcd) : 1
}

/** One subject's weekly lab demand: periods per section times the running sections that take it. */
export interface LabPeriodDemand {
  subjectId: string
  code: string
  semester: string | null
  sections: number
  periods: number
  /** one entry per continuous block to place (2 or 3 periods, sometimes 6/9 in older data) */
  blocks: number[]
  /** whole-block allocation unit (2 for 2-period labs, 3 for 3-period labs, 1 when mixed) */
  unit: number
}

export interface LabRoomCapacityUsage {
  labId: string
  name: string
  /** periods the room can carry in a week (24) */
  capacity: number
  used: number
  remaining: number
  subjects: { subjectId: string; periods: number }[]
}

export interface LabSubjectCapacityUsage {
  subjectId: string
  code: string
  semester: string | null
  sections: number
  /** weekly periods the subject needs (labPeriods × sections) */
  periods: number
  /** whole-block allocation unit */
  unit: number
  /** smallest number of rooms whose periods can carry it */
  minRooms: number
  /** the rooms it is assigned to, and the periods each carries */
  rooms: { labId: string; periods: number }[]
  assignedRooms: number
  fits: boolean
  shortBy: number
}

export interface LabCapacityPlan {
  capacityPerRoom: number
  rooms: LabRoomCapacityUsage[]
  subjects: LabSubjectCapacityUsage[]
  overloaded: LabSubjectCapacityUsage[]
}

function demandBySubject(input: {
  sections: Pick<Section, 'id' | 'semester' | 'active'>[]
  offerings: Pick<SectionSubject, 'sectionId' | 'subjectId' | 'labPeriods' | 'labBlockLength'>[]
  subjects?: { id: string; code: string; semester?: string | null }[]
}): Map<string, LabPeriodDemand> {
  const active = new Set(input.sections.filter(s => s.active !== false).map(s => s.id))
  const semesterOf = new Map(input.sections.map(s => [s.id, s.semester ?? null]))
  const meta = new Map((input.subjects ?? []).map(s => [s.id, s]))
  const found = new Map<string, LabPeriodDemand & { sectionIds: Set<string>; blockLengths: number[] }>()
  for (const o of input.offerings) {
    if (!active.has(o.sectionId) || o.labPeriods <= 0) continue
    const cur = found.get(o.subjectId) ?? {
      subjectId: o.subjectId,
      code: meta.get(o.subjectId)?.code ?? o.subjectId,
      semester: meta.get(o.subjectId)?.semester ?? semesterOf.get(o.sectionId) ?? null,
      sections: 0,
      periods: 0,
      blocks: [],
      unit: 1,
      sectionIds: new Set<string>(),
      blockLengths: [],
    }
    cur.periods += o.labPeriods
    const block = o.labBlockLength && o.labBlockLength > 0 ? o.labBlockLength : 3
    cur.blockLengths.push(block)
    // labPeriods is the whole weekly lab, normally one block (or several 3-period blocks for older 6/9-period data)
    for (let i = 0; i < Math.floor(o.labPeriods / block); i++) cur.blocks.push(block)
    cur.sectionIds.add(o.sectionId)
    found.set(o.subjectId, cur)
  }
  return new Map([...found].map(([id, d]) => [id, {
    subjectId: d.subjectId,
    code: d.code,
    semester: d.semester,
    sections: d.sectionIds.size,
    periods: d.periods,
    blocks: d.blocks,
    unit: allocationUnit(d.blockLengths),
  }]))
}

/**
 * Places whole lab blocks into rooms. Larger blocks go first, and each block goes to a room with enough free periods,
 * preferring the room carrying the fewest periods so a subject is spread over its pool instead of filling one room.
 * Returns the periods each room carries and the periods that could not be placed.
 */
function packBlocks(blocks: number[], roomFree: Map<string, number>, roomOrder: string[]) {
  const alloc = new Map(roomOrder.map(id => [id, 0]))
  const remaining = new Map(roomFree)
  let shortBy = 0
  for (const block of [...blocks].sort((a, b) => b - a)) {
    let best: string | null = null
    for (const id of roomOrder) {
      if ((remaining.get(id) ?? 0) < block) continue
      if (best == null) { best = id; continue }
      const bestAlloc = alloc.get(best) ?? 0
      const curAlloc = alloc.get(id) ?? 0
      if (curAlloc < bestAlloc) best = id
      else if (curAlloc === bestAlloc && (remaining.get(id) ?? 0) > (remaining.get(best) ?? 0)) best = id
    }
    if (best == null) { shortBy += block; continue }
    alloc.set(best, (alloc.get(best) ?? 0) + block)
    remaining.set(best, (remaining.get(best) ?? 0) - block)
  }
  return { alloc, shortBy }
}

/**
 * The rooms' weekly load and every subject's share. Subjects are handled semester by semester, then by code, so the
 * same data always produces the same numbers; a room that runs out pushes the rest onto the subject's other rooms.
 */
export function labCapacityPlan(input: {
  labs: Pick<Lab, 'id' | 'name'>[]
  sections: Pick<Section, 'id' | 'semester' | 'active'>[]
  offerings: Pick<SectionSubject, 'sectionId' | 'subjectId' | 'labPeriods' | 'labBlockLength'>[]
  mappings: { labId: string; subjectId: string; sectionId?: string | null }[]
  subjects?: { id: string; code: string; semester?: string | null }[]
  capacityPerRoom?: number
}): LabCapacityPlan {
  const capacity = Math.max(1, Math.floor(input.capacityPerRoom ?? LAB_ROOM_WEEKLY_PERIODS))
  const order = new Map(input.labs.map((l, i) => [l.id, i]))
  const remaining = new Map(input.labs.map(l => [l.id, capacity]))
  const used = new Map(input.labs.map(l => [l.id, 0]))
  const roomSubjects = new Map(input.labs.map(l => [l.id, [] as { subjectId: string; periods: number }[]]))
  const rank = (sem: string | null) => { const i = SEMESTER_ORDER.indexOf(sem ?? ''); return i < 0 ? 99 : i }

  const entries = [...demandBySubject(input).values()]
    .sort((a, b) => rank(a.semester) - rank(b.semester) || a.code.localeCompare(b.code) || a.subjectId.localeCompare(b.subjectId))

  const subjects: LabSubjectCapacityUsage[] = []
  for (const d of entries) {
    const roomIds = [...new Set(input.mappings.filter(m => m.subjectId === d.subjectId).map(m => m.labId))]
      .filter(id => remaining.has(id))
      .sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
    const unit = Math.max(1, d.unit)
    const minRooms = Math.max(1, Math.ceil(d.periods / capacity))
    const demandBlocks = d.blocks.reduce((n, b) => n + b, 0)
    const packed = roomIds.length > 0 && d.periods > 0
      ? packBlocks(d.blocks, new Map(roomIds.map(id => [id, remaining.get(id) ?? 0])), roomIds)
      : { alloc: new Map<string, number>(), shortBy: d.periods }
    for (const id of roomIds) {
      const give = packed.alloc.get(id) ?? 0
      remaining.set(id, (remaining.get(id) ?? 0) - give)
      used.set(id, (used.get(id) ?? 0) + give)
    }
    // blocks that did not fit, plus any invalid leftover period that is not a whole block
    const left = packed.shortBy + Math.max(0, d.periods - demandBlocks)

    const rooms = roomIds
      .map(id => ({ labId: id, periods: packed.alloc.get(id) ?? 0 }))
      .filter(r => r.periods > 0)
    for (const r of rooms) roomSubjects.get(r.labId)!.push({ subjectId: d.subjectId, periods: r.periods })

    subjects.push({
      subjectId: d.subjectId,
      code: d.code,
      semester: d.semester,
      sections: d.sections,
      periods: d.periods,
      unit,
      minRooms,
      rooms,
      assignedRooms: roomIds.length,
      fits: roomIds.length > 0 && left === 0,
      shortBy: roomIds.length === 0 ? d.periods : Math.max(0, left),
    })
  }

  const rooms = input.labs.map(l => ({
    labId: l.id,
    name: l.name,
    capacity,
    used: used.get(l.id) ?? 0,
    remaining: remaining.get(l.id) ?? capacity,
    subjects: roomSubjects.get(l.id) ?? [],
  }))

  return { capacityPerRoom: capacity, rooms, subjects, overloaded: subjects.filter(s => !s.fits) }
}

/** What one subject can still place in the rooms proposed for it, after every other subject has taken its share. */
export interface SubjectLabCapacityCheck {
  subjectId: string
  periods: number
  sections: number
  perSection: number
  unit: number
  minRooms: number
  rooms: number
  /** usable periods (whole 2/3-period blocks) the selected rooms can still take */
  free: number
  shortBy: number
  enough: boolean
  roomFree: { labId: string; name: string; free: number; usable: number; capacity: number }[]
}

/**
 * Checks a proposed set of rooms for one subject. The subject's own mappings are left out of the load first, so
 * replacing its rooms frees what it used before. `enough` is true when no room is selected (a removal is always
 * allowed) or the selected rooms have at least the subject's periods free.
 */
export function subjectLabCapacity(input: {
  labs: Pick<Lab, 'id' | 'name'>[]
  sections: Pick<Section, 'id' | 'semester' | 'active'>[]
  offerings: Pick<SectionSubject, 'sectionId' | 'subjectId' | 'labPeriods' | 'labBlockLength'>[]
  mappings: { labId: string; subjectId: string; sectionId?: string | null }[]
  subjectId: string
  subjects?: { id: string; code: string; semester?: string | null }[]
  capacityPerRoom?: number
}): SubjectLabCapacityCheck {
  const capacity = Math.max(1, Math.floor(input.capacityPerRoom ?? LAB_ROOM_WEEKLY_PERIODS))
  const demand = demandBySubject(input).get(input.subjectId)
  const periods = demand?.periods ?? 0
  const unit = Math.max(1, demand?.unit ?? 1)
  const labIds = new Set(input.labs.map(l => l.id))
  const nameById = new Map(input.labs.map(l => [l.id, l.name]))
  const selected = [...new Set(input.mappings.filter(m => m.subjectId === input.subjectId).map(m => m.labId))]
    .filter(id => labIds.has(id))

  // every other subject keeps its rooms first
  const plan = labCapacityPlan({
    ...input,
    mappings: input.mappings.filter(m => m.subjectId !== input.subjectId),
    capacityPerRoom: capacity,
  })
  const remainingById = new Map(plan.rooms.map(r => [r.labId, r.remaining]))
  const blocks = demand?.blocks ?? []
  const blockTotal = blocks.reduce((n, b) => n + b, 0)
  const roomFree = selected.map(id => {
    const free = remainingById.get(id) ?? capacity
    return { labId: id, name: nameById.get(id) ?? id, free, usable: 0, capacity }
  })
  const packed = selected.length > 0
    ? packBlocks(blocks, new Map(roomFree.map(r => [r.labId, r.free])), selected)
    : { alloc: new Map<string, number>(), shortBy: periods }
  for (const r of roomFree) r.usable = packed.alloc.get(r.labId) ?? 0
  const shortBy = selected.length > 0
    ? packed.shortBy + Math.max(0, periods - blockTotal)
    : periods
  const free = Math.max(0, periods - shortBy)

  return {
    subjectId: input.subjectId,
    periods,
    sections: demand?.sections ?? 0,
    perSection: demand?.sections ? Math.round(periods / demand.sections) : 0,
    unit,
    minRooms: Math.max(1, Math.ceil(periods / capacity)),
    rooms: selected.length,
    free,
    shortBy,
    enough: selected.length === 0 || shortBy === 0,
    roomFree,
  }
}
