/**
 * Weekly lab-room periods, mirrored from the backend (`utils/labCapacity.ts`).
 *
 * A subject needs `labPeriods × sections` room periods a week. A room carries 24 periods, but a room can serve several
 * subjects: only the periods a subject actually needs are reserved, and the rest stay free for other subjects. Periods
 * from several rooms are pooled, so 6 + 6 + 6 free periods can carry an 18-period subject.
 *
 * Labs are placed in continuous blocks of 2 or 3 periods. The allocation therefore counts usable periods in whole
 * blocks: a room with 7 free periods gives 6 to a 3-period lab, not 7.
 */

export const LAB_ROOM_WEEKLY_PERIODS = 40

export interface CapacityMapping {
  labId: string
  subjectId: string
  sectionId: string | null
}

/** What the capacity plan needs to know about a subject (the offered sections carry the periods). */
export interface CapacitySubject {
  id: string
  code: string
  semester: string | null
  labPeriods: number
  sectionIds: string[]
  /** block lengths used by the subject's sections (2 and/or 3); empty means unknown */
  blockLengths?: number[]
  /** one entry per continuous block, when the server provides the exact per-section blocks */
  blocks?: number[]
}

export interface RoomCapacity {
  labId: string
  name: string
  capacity: number
  used: number
  remaining: number
  subjects: { subjectId: string; periods: number }[]
}

export interface SubjectCapacity {
  subjectId: string
  code: string
  semester: string | null
  sections: number
  /** weekly periods the subject needs */
  periods: number
  /** size of the continuous block the subject's periods are allocated in */
  unit: number
  /** smallest number of rooms whose 24-period weeks can carry it */
  minRooms: number
  rooms: { labId: string; periods: number }[]
  assignedRooms: number
  fits: boolean
  shortBy: number
}

export interface CapacityPlan {
  capacityPerRoom: number
  rooms: RoomCapacity[]
  subjects: SubjectCapacity[]
  overloaded: SubjectCapacity[]
}

export interface SubjectCapacityCheck {
  subjectId: string
  periods: number
  sections: number
  perSection: number
  /** size of the continuous block the subject's periods are allocated in */
  unit: number
  minRooms: number
  rooms: number
  /** usable periods the selected rooms can still take (whole blocks, every other subject loaded first) */
  free: number
  shortBy: number
  enough: boolean
  roomFree: { labId: string; name: string; free: number; usable: number; capacity: number }[]
}

const SEMESTER_ORDER = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII']

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b)
}

/** The largest block that divides every lab block of the subject. One block is always a whole number of periods. */
export function allocationUnit(blockLengths?: number[]): number {
  const blocks = [...new Set((blockLengths ?? []).filter(n => Number.isFinite(n) && n > 0).map(n => Math.floor(n)))]
  return blocks.length ? blocks.reduce(gcd) : 1
}

function demandBySubject(subjects: CapacitySubject[]) {
  const out = new Map<string, { subjectId: string; code: string; semester: string | null; sections: number; periods: number; blocks: number[]; unit: number }>()
  for (const s of subjects) {
    const sections = s.sectionIds.length
    // the exact block list from the server is best; otherwise assume every section uses the same block length
    const blockLengths = (s.blockLengths ?? []).filter(n => Number.isFinite(n) && n > 0).map(n => Math.floor(n))
    const fallbackBlock = blockLengths.length ? blockLengths[0] : 3
    const perSection = Math.floor(Math.max(0, s.labPeriods) / fallbackBlock)
    const blocks = s.blocks?.length ? s.blocks : Array.from({ length: sections }, () => Array.from({ length: perSection }, () => fallbackBlock)).flat()
    // when the server sends exact blocks, their total is the true demand even if a section overrides its lab periods
    const periods = blocks.length ? blocks.reduce((n, b) => n + b, 0) : Math.max(0, s.labPeriods) * sections
    if (periods <= 0) continue
    out.set(s.id, { subjectId: s.id, code: s.code, semester: s.semester, sections, periods, blocks, unit: allocationUnit(s.blockLengths) })
  }
  return out
}

/**
 * Places whole lab blocks into rooms. Larger blocks go first, and each block goes to a room with enough free periods,
 * preferring the room carrying the fewest periods so a subject is spread over its pool instead of filling one room.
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
 * Every room's weekly load and each subject's share. Subjects are handled semester by semester, then by code, so the
 * numbers stay stable; a room that runs out pushes the rest onto the subject's other rooms.
 */
export function labCapacityPlan(input: {
  labs: Pick<RoomCapacity, 'labId' | 'name'>[]
  subjects: CapacitySubject[]
  mappings: CapacityMapping[]
  capacityPerRoom?: number
}): CapacityPlan {
  const capacity = Math.max(1, Math.floor(input.capacityPerRoom ?? LAB_ROOM_WEEKLY_PERIODS))
  const order = new Map(input.labs.map((l, i) => [l.labId, i]))
  const remaining = new Map(input.labs.map(l => [l.labId, capacity]))
  const used = new Map(input.labs.map(l => [l.labId, 0]))
  const roomSubjects = new Map(input.labs.map(l => [l.labId, [] as { subjectId: string; periods: number }[]]))
  const rank = (sem: string | null) => { const i = SEMESTER_ORDER.indexOf(sem ?? ''); return i < 0 ? 99 : i }

  const entries = [...demandBySubject(input.subjects).values()]
    .sort((a, b) => rank(a.semester) - rank(b.semester) || a.code.localeCompare(b.code) || a.subjectId.localeCompare(b.subjectId))

  const subjects: SubjectCapacity[] = []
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

    const rooms = roomIds.map(id => ({ labId: id, periods: packed.alloc.get(id) ?? 0 })).filter(r => r.periods > 0)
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
    labId: l.labId,
    name: l.name,
    capacity,
    used: used.get(l.labId) ?? 0,
    remaining: remaining.get(l.labId) ?? capacity,
    subjects: roomSubjects.get(l.labId) ?? [],
  }))

  return { capacityPerRoom: capacity, rooms, subjects, overloaded: subjects.filter(s => !s.fits) }
}

/** What one subject can still place in the rooms proposed for it, after every other subject has taken its share. */
export function subjectLabCapacity(input: {
  labs: Pick<RoomCapacity, 'labId' | 'name'>[]
  subjects: CapacitySubject[]
  mappings: CapacityMapping[]
  subjectId: string
  capacityPerRoom?: number
}): SubjectCapacityCheck {
  const capacity = Math.max(1, Math.floor(input.capacityPerRoom ?? LAB_ROOM_WEEKLY_PERIODS))
  const demand = demandBySubject(input.subjects).get(input.subjectId)
  const periods = demand?.periods ?? 0
  const unit = Math.max(1, demand?.unit ?? 1)
  const nameById = new Map(input.labs.map(l => [l.labId, l.name]))
  const selected = [...new Set(input.mappings.filter(m => m.subjectId === input.subjectId).map(m => m.labId))]
    .filter(id => nameById.has(id))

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
