import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Server } from 'node:http'

/**
 * Lab room seats and class strength: the HOD sets a room's seats (Settings → Lab rooms) and each section's strength
 * (Settings → Sections). A room can only be set for a section's lab when it holds the class; when either number is not set
 * the room is allowed. A mapping made before the sizes were known is reported before the timetable search.
 */
let server: Server, base = '', hod = ''
const J = () => ({ 'content-type': 'application/json', authorization: `Bearer ${hod}` })
const send = async (method: string, p: string, b?: unknown) => { const r = await fetch(base + p, { method, headers: J(), body: b === undefined ? undefined : JSON.stringify(b) }); return { status: r.status, body: r.status === 204 ? null : await r.json() as any } }
const SUB = 'SUB-23AD1311'   // a Sem III lab subject, offered to Y2-A … Y2-L, each section with a room of its own
// CC24, CC25 and CC19 host no Sem III lab in the sample data, so only the mappings made here can be too small

beforeAll(async () => {
  const { app } = await import('../src/app.js')
  await new Promise<void>(res => { server = app.listen(0, () => { base = `http://127.0.0.1:${(server.address() as any).port}`; res() }) })
  server.keepAliveTimeout = 300_000
  hod = (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ facultyId: 'FAC-001', password: 'SCEDULAR_AIDS' }) })).json() as any).token
})
afterAll(() => new Promise<void>(res => server.close(() => res())))

describe('lab room seats and class strength', () => {
  it('the HOD edits the seats of an existing room (set, refuse a bad value, clear)', async () => {
    const r = await send('PATCH', '/api/labs/CC24', { capacity: 30 })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ id: 'CC24', capacity: 30, capacitySource: 'OFFICIAL' })
    expect((await send('GET', '/api/labs')).body.find((l: any) => l.id === 'CC24').capacity).toBe(30)
    expect((await send('PATCH', '/api/labs/CC24', { capacity: 5 })).status).toBe(400)        // below 10 is not a seat count
    expect((await send('PATCH', '/api/labs/CC24', { capacity: 'many' })).status).toBe(400)
    expect((await send('PATCH', '/api/labs/NOPE', { capacity: 40 })).status).toBe(404)
    expect((await send('PATCH', '/api/labs/CC16', { capacity: null })).body.capacity).toBeNull()
    expect((await send('PATCH', '/api/labs/CC24', { name: 'Computer Centre 16' })).status).toBe(409)  // name taken
    expect((await send('GET', '/api/labs')).body.find((l: any) => l.id === 'CC24').capacity).toBe(30)  // unchanged
  })

  it('the HOD edits a section\'s class strength, one section or a whole semester; other fields are kept', async () => {
    expect((await send('PATCH', '/api/setup/sections/Y2-A', { classIncharge: 'FAC-001' })).status).toBe(200)
    const one = await send('PATCH', '/api/setup/sections/Y2-A', { studentCount: 62 })
    expect(one.status).toBe(200)
    expect(one.body).toMatchObject({ studentCount: 62, classIncharge: 'FAC-001' })   // the in-charge is not cleared
    expect((await send('PATCH', '/api/setup/sections/Y2-A', { studentCount: 0 })).status).toBe(400)
    expect((await send('PATCH', '/api/setup/sections/Y2-A', { studentCount: 'sixty' })).status).toBe(400)
    const all = await send('POST', '/api/setup/sections/strength', { semester: 'III', studentCount: 60 })
    expect(all.status).toBe(200)
    expect(all.body.updated).toBe(12)
    expect((await send('PATCH', '/api/setup/sections/Y2-A', { studentCount: 62 })).status).toBe(200)
    expect((await send('PATCH', '/api/setup/sections/Y2-B', { studentCount: null })).body.studentCount).toBeNull()
    const secs = (await send('GET', '/api/sections')).body
    expect(secs.find((s: any) => s.id === 'Y2-A')).toMatchObject({ studentCount: 62, classIncharge: 'FAC-001' })
    expect(secs.find((s: any) => s.id === 'Y2-B').studentCount).toBeNull()
    expect(secs.find((s: any) => s.id === 'Y2-C').studentCount).toBe(60)
  })

  it('a room too small for the section is refused (409) for that section and for "all sections"', async () => {
    const one = await send('POST', '/api/labs/subject-mapping', { labId: 'CC24', subjectId: SUB, sectionId: 'Y2-A' })
    expect(one.status).toBe(409)
    expect(one.body.error).toBe('ROOM_TOO_SMALL')
    expect(one.body.message).toMatch(/Computer Centre 24 has 30 seats, too small for section Y2-A \(62 students\)/)

    // for all sections: a room for every section that has no room of its own; give the subject one shared room first
    expect((await send('PUT', `/api/setup/subjects/${SUB}/lab-rooms`, { rooms: [{ labId: 'CC16' }, { labId: 'CC17', sectionId: 'Y2-C' }] })).status).toBe(200)
    const all = await send('POST', '/api/labs/subject-mapping', { labId: 'CC24', subjectId: SUB, sectionId: null })
    expect(all.status).toBe(409)
    expect(all.body.message).toMatch(/too small for sections Y2-A \(62 students\), Y2-D \(60 students\)/)
    expect(all.body.message).not.toMatch(/Y2-B|Y2-C/)       // B has no strength, C keeps its own room
    expect(all.body.message).toMatch(/A different room for a section/)

    // replacing all rooms at once is checked the same way
    const put = await send('PUT', `/api/setup/subjects/${SUB}/lab-rooms`, { rooms: [{ labId: 'CC24', sectionId: 'Y2-A' }] })
    expect(put.status).toBe(409)
    // and so is a subject saved from the syllabus editor with a room for all sections
    const db = (await import('../src/db/localDb.js')).getLocalDb()
    const sub = db.subjects.find(s => s.id === SUB)!
    const edit = await send('PUT', `/api/setup/subjects/${SUB}`, { code: sub.code, name: sub.name, semester: sub.semester, deliveryType: sub.deliveryType, theoryPeriods: sub.theoryPeriods, labPeriods: sub.labPeriods, labIds: ['CC16', 'CC24'] })
    expect(edit.status).toBe(409)
    expect(db.labMappings.filter(m => m.subjectId === SUB && m.labId === 'CC24')).toEqual([])
  })

  it('allowed when it fits, or when the seats or the strength are not set', async () => {
    expect((await send('PATCH', '/api/labs/CC25', { capacity: 70 })).status).toBe(200)
    expect((await send('POST', '/api/labs/subject-mapping', { labId: 'CC25', subjectId: SUB, sectionId: 'Y2-A' })).status).toBe(201)  // 70 >= 62
    expect((await send('POST', '/api/labs/subject-mapping', { labId: 'CC16', subjectId: SUB, sectionId: 'Y2-A' })).status).toBe(201)  // seats not set
    expect((await send('POST', '/api/labs/subject-mapping', { labId: 'CC24', subjectId: SUB, sectionId: 'Y2-B' })).status).toBe(201)  // strength not set
    const seats60 = await send('PATCH', '/api/labs/CC19', { capacity: 60 })
    expect((await send('POST', '/api/labs/subject-mapping', { labId: 'CC19', subjectId: SUB, sectionId: 'Y2-D' })).status, JSON.stringify(seats60.body)).toBe(201) // 60 = 60
  })

  it('lowering seats or raising a strength reports the rooms that are now too small', async () => {
    const r = await send('PATCH', '/api/labs/CC25', { capacity: 50 })
    expect(r.status).toBe(200)
    expect(r.body.tooSmall).toEqual([expect.objectContaining({ labId: 'CC25', sectionId: 'Y2-A', students: 62, seats: 50, subjectId: SUB })])
    const s = await send('PATCH', '/api/setup/sections/Y2-B', { studentCount: 64 })
    expect(s.body.tooSmall).toEqual([expect.objectContaining({ labId: 'CC24', sectionId: 'Y2-B', students: 64, seats: 30 })])
  })

  it('lets a room that became too small be removed, but refuses a newly added too-small shared room', async () => {
    // make the room big enough, add it for all sections, then shrink it again
    expect((await send('PATCH', '/api/labs/CC25', { capacity: 70 })).status).toBe(200)
    expect((await send('PUT', '/api/labs/subject-mapping', { subjectId: SUB, labIds: ['CC16', 'CC25'] })).status).toBe(200)
    expect((await send('PATCH', '/api/labs/CC25', { capacity: 50 })).status).toBe(200)

    // removing the now-too-small room is allowed even though another per-section room is still too small
    const remove = await send('PUT', '/api/labs/subject-mapping', { subjectId: SUB, labIds: ['CC16'] })
    expect(remove.status).toBe(200)
    expect(remove.body.tooSmall).toContainEqual(expect.objectContaining({ labId: 'CC25', sectionId: 'Y2-A' }))

    // adding a new room that is too small is still refused
    const readd = await send('PUT', '/api/labs/subject-mapping', { subjectId: SUB, labIds: ['CC16', 'CC25'] })
    expect(readd.status).toBe(409)
    expect(readd.body.error).toBe('ROOM_TOO_SMALL')
  })

  it('pre-validation reports a mapping that is too small (made before the sizes were known); generation is never GREEN', async () => {
    const { generateTimetable } = await import('../src/solver/pipeline.js')
    const result: any = await generateTimetable([{ year: 'Year 2', semester: 'III' }])
    expect(result.status).not.toBe('GREEN')
    const small = result.conflicts.filter((c: any) => c.type === 'LAB_CONFLICT' && /seats/.test(c.message))
    expect(small.map((c: any) => c.sectionId).sort()).toEqual(['Y2-A', 'Y2-B'])
    expect(small.find((c: any) => c.sectionId === 'Y2-A').message)
      .toMatch(/23AD1311 .*: lab room Computer Centre 25 has 50 seats but section Y2-A has 62 students\. Choose a bigger room for this section in Settings → Lab rooms/)
  }, 120_000)

  it('moving the academic cycle deletes the old cycle\'s lab room mappings; keeping it does not', async () => {
    const before = (await send('GET', '/api/labs/subject-mapping')).body
    expect(Array.isArray(before)).toBe(true)
    // same cycle again: nothing changes
    const same = await send('POST', '/api/hod/academic-cycle', { cycle: 'ODD', password: 'SCEDULAR_AIDS' })
    expect(same.status).toBe(200)
    expect(same.body.labMappingsCleared).toBe(0)
    expect((await send('GET', '/api/labs/subject-mapping')).body).toEqual(before)
    // ODD -> EVEN: every mapping goes, the rooms stay
    const even = await send('POST', '/api/hod/academic-cycle', { cycle: 'EVEN', password: 'SCEDULAR_AIDS' })
    expect(even.status).toBe(200)
    expect(even.body.labMappingsCleared).toBe(before.length)
    expect((await send('GET', '/api/labs/subject-mapping')).body).toEqual([])
    expect((await send('GET', '/api/labs')).body.length).toBeGreaterThan(0)
    // back to ODD for the tests that follow (EVEN has no sections in the sample data)
    expect((await send('POST', '/api/hod/academic-cycle', { cycle: 'ODD', password: 'SCEDULAR_AIDS' })).status).toBe(200)
  })
})

describe('lab capacity rules (unit)', () => {
  it('seats vs classes at once: a seat count never lets two classes share a room', async () => {
    const { labSeats, labClassesAtOnce, roomFits } = await import('../src/utils/labCapacity.js')
    expect(labClassesAtOnce(60)).toBe(1)
    expect(labClassesAtOnce(null)).toBe(1)
    expect(labClassesAtOnce(2)).toBe(2)          // the older "classes at once" value
    expect(labSeats(2)).toBeNull()
    expect(labSeats(40)).toBe(40)
    expect(roomFits(40, 62)).toBe(false)
    expect(roomFits(null, 62)).toBe(true)
    expect(roomFits(40, null)).toBe(true)
    expect(roomFits(62, 62)).toBe(true)
  })

  it('labRoomRequirement: the minimum rooms follows the week\'s blocks, the runs a day and the semester\'s days', async () => {
    const { labRoomRequirement } = await import('../src/utils/labCapacity.js')
    const { defaultScheduleConfig } = await import('../src/utils/grid.js')
    const config = defaultScheduleConfig()
    const sections = Array.from({ length: 12 }, (_, i) => ({ id: `S${i}`, name: `S${i}`, year: '2', semester: 'III', active: true }))
    const offerings = sections.map((s, i) => ({ id: i + 1, sectionId: s.id, subjectId: 'B', theoryPeriods: 0, labPeriods: 3, labBlockLength: 3 }))
    const mappings = sections.map(s => ({ labId: 'R1', subjectId: 'B', sectionId: s.id }))
    // 12 3-period blocks over 5 days: a room takes 2 a day, so at least 2 rooms; one room is short by one
    const two = labRoomRequirement({ labs: [{ id: 'R1', capacity: null }], sections, offerings, teachingAssignments: [], mappings, config })
    expect(two).toMatchObject({ weeklyBlocks: 12, longBlocks: 12, shortBlocks: 0, minRooms: 2, configured: 1, shortfall: 1, spare: 0, sectionsWithoutRoom: 0 })
    expect(two.groups).toEqual([expect.objectContaining({ semester: 'III', sections: 12, blocks: 12, days: 5, minRooms: 2, enough: false })])
    // enough rooms: no shortfall, the surplus is reported, and the semester status says OK
    expect(labRoomRequirement({ labs: [{ id: 'R1', capacity: null }, { id: 'R2', capacity: 40 }], sections, offerings, teachingAssignments: [], mappings, config }))
      .toMatchObject({ configured: 2, withSeats: 1, withoutSeats: 1, minRooms: 2, shortfall: 0, spare: 0 })
    expect(labRoomRequirement({ labs: [{ id: 'R1', capacity: null }, { id: 'R2', capacity: 40 }], sections, offerings, teachingAssignments: [], mappings, config }).groups[0].enough).toBe(true)
    // a semester that runs on two days needs its own rooms for those two days
    const late = sections.slice(0, 6).map(s => ({ ...s, semester: 'VIII' }))
    const lateOfferings = late.map((s, i) => ({ id: i + 1, sectionId: s.id, subjectId: 'B', theoryPeriods: 0, labPeriods: 3, labBlockLength: 3 }))
    expect(labRoomRequirement({ labs: [{ id: 'R1', capacity: null }], sections: late, offerings: lateOfferings, teachingAssignments: [], mappings: [], config: { ...config, semesterDays: { VIII: ['MON', 'TUE'] } } }))
      .toMatchObject({ weeklyBlocks: 6, minRooms: 2, shortfall: 1 })
    // two batches of one section are two lab blocks a week
    const batched = labRoomRequirement({
      labs: [{ id: 'R1', capacity: null }], sections: sections.slice(0, 1), offerings: offerings.slice(0, 1),
      teachingAssignments: [
        { sectionSubjectId: 1, component: 'LAB', batch: 'A' },
        { sectionSubjectId: 1, component: 'LAB', batch: 'B' },
        { sectionSubjectId: 1, component: 'THEORY', batch: null },
      ], mappings, config,
    })
    expect(batched.weeklyBlocks).toBe(2)
  })

  it('preValidate: a semester whose weekly lab blocks need more rooms than are configured is reported before the search', async () => {
    const { preValidate } = await import('../src/solver/preValidate.js')
    const { defaultScheduleConfig } = await import('../src/utils/grid.js')
    const sections = Array.from({ length: 12 }, (_, i) => ({ id: `Y2-${String.fromCharCode(65 + i)}`, name: `Y2-${String.fromCharCode(65 + i)}`, year: '2', semester: 'III' })) as any[]
    const subject = { id: 'B', code: '23XX', name: 'Some Lab', shortName: 'SL', deliveryType: 'LAB', category: 'LAB_ONLY', theoryPeriods: 0, labPeriods: 3 } as any
    const offerings = sections.map((s, i) => ({ id: i + 1, sectionId: s.id, subjectId: 'B', theoryPeriods: 0, labPeriods: 3, labBlockLength: 3 }))
    const input = {
      faculty: [{ id: 'F1', name: 'F1', maxWeeklyPeriods: 40, maxDailyPeriods: 8 }] as any,
      sections, subjects: [subject], sectionSubjects: offerings,
      teachingAssignments: offerings.map((o, i) => ({ id: i + 1, facultyId: 'F1', sectionSubjectId: o.id, component: 'LAB', batch: null })) as any,
      unavailability: [], config: defaultScheduleConfig(),
      labsBySubject: new Map([['B', ['R1', 'R2']]]),
    }
    // 12 3-period blocks over 5 days need 2 rooms; one room is short by one
    const short = preValidate({ ...input, labs: [{ id: 'R1', name: 'Room 1', capacity: null }] })
    expect(short).toHaveLength(1)
    expect(short[0]).toMatchObject({ type: 'LAB_CONFLICT' })
    expect(short[0].message).toMatch(/^Semester III needs at least 2 lab rooms for its 12 weekly lab blocks \(12 sections on 5 teaching days\), but only 1 room is configured\. Add lab rooms in Settings → Lab rooms\./)
    expect(preValidate({ ...input, labs: [{ id: 'R1', name: 'Room 1', capacity: null }, { id: 'R2', name: 'Room 2', capacity: null }] })).toEqual([])
    expect(preValidate({ ...input, labs: [] })).toEqual([])   // no rooms at all: the missing-room checks report it
  })

  it('preValidate: a room for all sections that is too small for one section is reported; unknown sizes are not', async () => {
    const { preValidate } = await import('../src/solver/preValidate.js')
    const { defaultScheduleConfig } = await import('../src/utils/grid.js')
    const base = {
      faculty: [{ id: 'F1', name: 'F1', maxWeeklyPeriods: 30, maxDailyPeriods: 8 } as any],
      sections: [{ id: 'S1', name: 'S1', year: '2', semester: 'III', studentCount: 62 }, { id: 'S2', name: 'S2', year: '2', semester: 'III', studentCount: null }],
      subjects: [{ id: 'B', code: '23XX', name: 'Some Lab', deliveryType: 'LAB', category: 'LAB_ONLY', theoryPeriods: 0, labPeriods: 3 } as any],
      sectionSubjects: [
        { id: 1, sectionId: 'S1', subjectId: 'B', theoryPeriods: 0, labPeriods: 3, labBlockLength: 3 },
        { id: 2, sectionId: 'S2', subjectId: 'B', theoryPeriods: 0, labPeriods: 3, labBlockLength: 3 },
      ],
      teachingAssignments: [{ id: 1, facultyId: 'F1', sectionSubjectId: 1, component: 'LAB', batch: null }, { id: 2, facultyId: 'F1', sectionSubjectId: 2, component: 'LAB', batch: null }] as any,
      unavailability: [], config: defaultScheduleConfig(),
      labsBySubject: new Map([['B', ['R1']]]), labsBySectionSubject: new Map<string, string[]>(),
    }
    const small = preValidate({ ...base, labs: [{ id: 'R1', name: 'Room 1', capacity: 30 }] })
    expect(small).toEqual([expect.objectContaining({ type: 'LAB_CONFLICT', sectionId: 'S1', courseId: 'B' })])
    expect(small[0].message).toMatch(/^23XX Some Lab: lab room Room 1 has 30 seats but section S1 has 62 students\./)
    expect(preValidate({ ...base, labs: [{ id: 'R1', name: 'Room 1', capacity: null }] })).toEqual([])
    expect(preValidate({ ...base, labs: [{ id: 'R1', name: 'Room 1', capacity: 70 }] })).toEqual([])
    // a section with a bigger room of its own does not use the small shared room
    expect(preValidate({ ...base, labsBySectionSubject: new Map([['S1::B', ['R2']]]), labs: [{ id: 'R1', name: 'Room 1', capacity: 30 }, { id: 'R2', name: 'Room 2', capacity: 65 }] })).toEqual([])
  })
})
