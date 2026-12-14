import { describe, it, expect } from 'vitest'
import { allocationUnit, labCapacityPlan, subjectLabCapacity } from '../src/utils/labCapacity.js'

/**
 * Weekly lab-room periods are shared: a subject reserves only the periods it needs from each room, and free periods
 * from several rooms can be pooled. Labs still run in whole 2- or 3-period blocks, so a room with 8 free periods can
 * give 6 to a 3-period lab, not 8.
 */

const makeSections = (prefix: string, count: number, semester = 'IV') =>
  Array.from({ length: count }, (_, i) => ({ id: `${prefix}${i + 1}`, semester, active: true }))

const makeOfferings = (sectionIds: string[], subjectId: string, labPeriods: number, labBlockLength: number) =>
  sectionIds.map(sectionId => ({ sectionId, subjectId, labPeriods, labBlockLength }))

const subject = (id: string, code: string, semester = 'IV') => ({ id, code, semester })

const labs = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `R${i + 1}`, name: `Room ${i + 1}` }))
const maps = (subjectId: string, labIds: string[]) => labIds.map(labId => ({ labId, subjectId, sectionId: null }))

describe('lab period capacity', () => {
  it('uses whole blocks: 2- and 3-period labs share one room without consuming it whole', () => {
    const a = makeSections('A', 6)   // 6 sections × 3 periods = 18
    const b = makeSections('B', 3)   // 3 sections × 2 periods = 6
    const plan = labCapacityPlan({
      labs: labs(1),
      sections: [...a, ...b],
      offerings: [
        ...makeOfferings(a.map(s => s.id), 'A', 3, 3),
        ...makeOfferings(b.map(s => s.id), 'B', 2, 2),
      ],
      mappings: [...maps('A', ['R1']), ...maps('B', ['R1'])],
      subjects: [subject('A', '23AD0001'), subject('B', '23AD0002')],
    })

    expect(plan.subjects.find(s => s.subjectId === 'A')).toMatchObject({
      periods: 18, unit: 3, fits: true, rooms: [{ labId: 'R1', periods: 18 }],
    })
    expect(plan.subjects.find(s => s.subjectId === 'B')).toMatchObject({
      periods: 6, unit: 2, fits: true, rooms: [{ labId: 'R1', periods: 6 }],
    })
    expect(plan.rooms[0]).toMatchObject({ used: 24, remaining: 0 })
    expect(plan.rooms[0].subjects).toEqual([
      { subjectId: 'A', periods: 18 },
      { subjectId: 'B', periods: 6 },
    ])
  })

  it('pools three rooms that each have only 6 free periods to carry an 18-period subject', () => {
    const filler = makeSections('F', 18)   // 54 periods, 18 in each of three rooms
    const a = makeSections('A', 6)         // 18 periods
    const plan = labCapacityPlan({
      labs: labs(3),
      sections: [...filler, ...a],
      offerings: [
        ...makeOfferings(filler.map(s => s.id), 'F', 3, 3),
        ...makeOfferings(a.map(s => s.id), 'A', 3, 3),
      ],
      // "AA" is loaded before the subject sorted as "ZZ"
      mappings: [...maps('F', ['R1', 'R2', 'R3']), ...maps('A', ['R1', 'R2', 'R3'])],
      subjects: [subject('F', 'AA'), subject('A', 'ZZ')],
    })

    expect(plan.subjects.find(s => s.subjectId === 'A')).toMatchObject({
      periods: 18, unit: 3, fits: true,
      rooms: [
        { labId: 'R1', periods: 6 },
        { labId: 'R2', periods: 6 },
        { labId: 'R3', periods: 6 },
      ],
    })
    expect(plan.rooms.map(r => r.remaining)).toEqual([0, 0, 0])
  })

  it('does not count a partial block that cannot be placed', () => {
    const a = makeSections('A', 3) // 9 periods, all in 3-period blocks
    const plan = labCapacityPlan({
      labs: labs(1),
      sections: a,
      offerings: makeOfferings(a.map(s => s.id), 'A', 3, 3),
      mappings: maps('A', ['R1']),
      subjects: [subject('A', '23AD0001')],
      capacityPerRoom: 8, // 8 free periods = two whole 3-period blocks, 2 periods unusable
    })

    expect(plan.subjects[0]).toMatchObject({
      periods: 9, unit: 3, fits: false, shortBy: 3, rooms: [{ labId: 'R1', periods: 6 }],
    })
    expect(plan.rooms[0]).toMatchObject({ used: 6, remaining: 2 })
  })

  it('reports the pooled free periods and the shortfall for a proposed set of rooms', () => {
    const filler = makeSections('F', 18)
    const a = makeSections('A', 6)
    const allLabs = labs(3)
    const sections = [...filler, ...a]
    const offerings = [
      ...makeOfferings(filler.map(s => s.id), 'F', 3, 3),
      ...makeOfferings(a.map(s => s.id), 'A', 3, 3),
    ]
    const mappings = [...maps('F', ['R1', 'R2', 'R3']), ...maps('A', ['R1', 'R2', 'R3'])]

    const check = subjectLabCapacity({
      labs: allLabs, sections, offerings, mappings, subjectId: 'A',
      subjects: [subject('F', 'AA'), subject('A', 'ZZ')],
    })
    expect(check).toMatchObject({ periods: 18, unit: 3, rooms: 3, free: 18, shortBy: 0, enough: true })
    expect(check.roomFree.map(r => r.usable)).toEqual([6, 6, 6])

    // without the third room the pool has 12 periods and is short by 6
    const short = subjectLabCapacity({
      labs: allLabs, sections, offerings,
      mappings: [...maps('F', ['R1', 'R2', 'R3']), ...maps('A', ['R1', 'R2'])],
      subjectId: 'A',
      subjects: [subject('F', 'AA'), subject('A', 'ZZ')],
    })
    expect(short).toMatchObject({ periods: 18, rooms: 2, free: 12, shortBy: 6, enough: false })
  })

  it('does not split a 3-period block when a subject also has 2-period sections', () => {
    const a = makeSections('A', 2)
    const plan = labCapacityPlan({
      labs: labs(2),
      sections: a,
      offerings: [
        { sectionId: 'A1', subjectId: 'A', labPeriods: 3, labBlockLength: 3 },
        { sectionId: 'A2', subjectId: 'A', labPeriods: 2, labBlockLength: 2 },
      ],
      mappings: maps('A', ['R1', 'R2']),
      subjects: [subject('A', '23AD0001')],
      capacityPerRoom: 2, // neither room can take the 3-period block
    })

    expect(plan.subjects[0]).toMatchObject({
      periods: 5, unit: 1, fits: false, shortBy: 3, rooms: [{ labId: 'R1', periods: 2 }],
    })
    expect(plan.rooms[0]).toMatchObject({ used: 2, remaining: 0 })
    expect(plan.rooms[1]).toMatchObject({ used: 0, remaining: 2 })
  })

  it('derives the allocation unit from every block length used by the subject', () => {
    expect(allocationUnit([3, 3, 3])).toBe(3)
    expect(allocationUnit([2, 2])).toBe(2)
    expect(allocationUnit([2, 3])).toBe(1) // mixed blocks: any number of periods can be a sum of 2s and 3s
    expect(allocationUnit([])).toBe(1)
  })
})
