import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Server } from 'node:http'

/**
 * A lab runs once a week as ONE continuous block whose length is the subject's lab periods: 3 for normal labs, 2 for
 * Technical Skill Practices. A 2-period lab is never split into two single periods and never crosses tea or lunch.
 */
process.env.SOLVER_TIME_LIMIT_MS ??= '60000'

let server: Server, base = '', hod = ''
const J = () => ({ 'content-type': 'application/json', authorization: `Bearer ${hod}` })
const send = async (method: string, p: string, b: unknown) => { const r = await fetch(base + p, { method, headers: J(), body: JSON.stringify(b) }); return { status: r.status, body: await r.json() as any } }
const BLOCKS = [[1, 3], [4, 5], [6, 8]]   // tea after P3, lunch after P5
const TSP = 'SUB-23ES1311'                 // Technical Skill Practices II, Sem III, printed as 2 continuous lab periods

beforeAll(async () => {
  const { app } = await import('../src/app.js')
  await new Promise<void>(res => { server = app.listen(0, () => { base = `http://127.0.0.1:${(server.address() as any).port}`; res() }) })
  hod = (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ facultyId: 'FAC-001', password: 'SCEDULAR_AIDS' }) })).json() as any).token
})
afterAll(() => new Promise<void>(res => server.close(() => res())))

describe('lab block length', () => {
  it('is the weekly lab periods per session: 2 or 3 for single blocks, 2 for 4L (2L+2L), and older multiples of 3 keep 3', async () => {
    const { labBlockLength } = await import('../src/utils/grid.js')
    expect([0, 1, 2, 3, 4, 6, 9].map(n => labBlockLength(n))).toEqual([null, 1, 2, 3, 2, 3, 3])
    expect(labBlockLength(6, 2)).toBe(2)
    const { expandRequirements } = await import('../src/solver/expand.js')
    const units = expandRequirements({
      sectionSubjects: [{ id: 1, sectionId: 'S', subjectId: 'X', theoryPeriods: 0, labPeriods: 2, labBlockLength: 2 }],
      subjects: new Map([['X', { id: 'X', code: 'X', name: 'X', deliveryType: 'LAB', category: 'ADDITIONAL', theoryPeriods: 0, labPeriods: 2 } as any]]),
      teachingAssignments: [{ id: 1, facultyId: 'F', sectionSubjectId: 1, component: 'LAB', batch: null }],
      faculty: new Map([['F', { id: 'F' } as any]]),
      labsBySubject: new Map([['X', ['R1']]]),
    })
    expect(units.map(u => [u.blockType, u.length])).toEqual([['LAB', 2]])   // one 2-period block, not two single periods

    const twoByTwo = expandRequirements({
      sectionSubjects: [{ id: 2, sectionId: 'S', subjectId: 'Y', theoryPeriods: 0, labPeriods: 4, labBlockLength: 2 }],
      subjects: new Map([['Y', { id: 'Y', code: 'Y', name: 'Y', deliveryType: 'LAB', category: 'LAB_ONLY', theoryPeriods: 0, labPeriods: 4, labBlock: 2 } as any]]),
      teachingAssignments: [{ id: 2, facultyId: 'F', sectionSubjectId: 2, component: 'LAB', batch: null }],
      faculty: new Map([['F', { id: 'F' } as any]]),
      labsBySubject: new Map([['Y', ['R1']]]),
    })
    expect(twoByTwo.map(u => [u.blockType, u.length])).toEqual([['LAB', 2], ['LAB', 2]])
  })

  it('a room that cannot hold the labs pinned to it is reported before the search (15 lab runs a week on the default grid)', async () => {
    const { preValidate } = await import('../src/solver/preValidate.js')
    const { defaultScheduleConfig } = await import('../src/utils/grid.js')
    const overfull = (n: number, block: number) => {
      const sections = Array.from({ length: n }, (_, i) => ({ id: `S${i}`, name: `S${i}` }) as any)
      const sectionSubjects = sections.map((s, i) => ({ id: i + 1, sectionId: s.id, subjectId: 'X', theoryPeriods: 0, labPeriods: block, labBlockLength: block }))
      return preValidate({
        faculty: [{ id: 'F', maxWeeklyPeriods: 99, maxDailyPeriods: 8 } as any], sections, subjects: [{ id: 'X', code: 'X', shortName: 'TSP' } as any], sectionSubjects,
        teachingAssignments: sectionSubjects.map(o => ({ id: o.id, facultyId: 'F', sectionSubjectId: o.id, component: 'LAB' as const, batch: null })),
        unavailability: [], config: defaultScheduleConfig(), labsBySubject: new Map([['X', ['R']]]),
      }).filter(c => c.message.includes('over-full'))
    }
    expect(overfull(15, 2)).toHaveLength(0)        // P1–3, P4–5, P6–8 each hold one 2-period block: 3 a day
    expect(overfull(16, 2)[0]?.message).toMatch(/Lab room R is over-full: 16 lab blocks .* holds 15/)
    expect(overfull(10, 3)).toHaveLength(0)        // 3-period blocks only fit P1–3 and P6–8: 2 a day
    expect(overfull(11, 3)).toHaveLength(1)
  })

  it('supports 4L (2L+2L pattern) while rejecting uneven lab loads or invalid labBlock divisors', async () => {
    const ok4 = await send('POST', '/api/setup/subjects', { code: 'ZZ4L', name: 'Four Period Lab', semester: 'III', deliveryType: 'LAB', theoryPeriods: 0, labPeriods: 4, labBlock: 2, credits: 2 })
    expect(ok4.status).toBe(201)
    const { getLocalDb } = await import('../src/db/localDb.js')
    const db = getLocalDb()
    expect(db.subjects.find((s: any) => s.code === 'ZZ4L')?.labBlock).toBe(2)
    expect(db.sectionSubjects.filter((o: any) => o.subjectId === 'SUB-ZZ4L').every((o: any) => o.labBlockLength === 2)).toBe(true)
    await send('DELETE', `/api/setup/subjects/${ok4.body.id}`, {})

    const bad5 = await send('POST', '/api/setup/subjects', { code: 'ZZ5L', name: 'Five Period Lab', semester: 'III', deliveryType: 'LAB', theoryPeriods: 0, labPeriods: 5, credits: 2 })
    expect(bad5.status).toBe(400)
    expect(bad5.body.error?.code ?? bad5.body.code ?? JSON.stringify(bad5.body)).toMatch(/INVALID_PERIODS/)

    const badDiv = await send('POST', '/api/setup/subjects', { code: 'ZZ4B', name: 'Bad Block Lab', semester: 'III', deliveryType: 'LAB', theoryPeriods: 0, labPeriods: 4, labBlock: 3, credits: 2 })
    expect(badDiv.status).toBe(400)
    expect(badDiv.body.error?.code ?? badDiv.body.code ?? JSON.stringify(badDiv.body)).toMatch(/INVALID_PERIODS/)
  })
})

describe('Technical Skill Practices as a 2-period lab', () => {
  it('turning the theory subject into a lab keeps every teacher on the same classes (THEORY rows become LAB rows)', async () => {
    const { getLocalDb } = await import('../src/db/localDb.js')
    const db = getLocalDb()
    const sub = db.subjects.find((s: any) => s.id === TSP)!
    const offs = () => db.sectionSubjects.filter((o: any) => o.subjectId === TSP)
    const owners = () => offs().map((o: any) => db.teachingAssignments.filter((t: any) => t.sectionSubjectId === o.id).map((t: any) => `${o.sectionId}:${t.component}:${t.facultyId}`)).flat().sort()
    const before = owners()
    expect(before.length).toBe(offs().length)
    expect(before.every((x: string) => x.includes(':THEORY:'))).toBe(true)

    const r = await send('PUT', `/api/setup/subjects/${TSP}`, { code: sub.code, name: sub.name, semester: 'III', deliveryType: 'LAB', category: sub.category, theoryPeriods: 0, labPeriods: 2, credits: sub.credits })
    expect(r.status).toBe(200)
    expect(db.subjects.find((s: any) => s.id === TSP)).toMatchObject({ deliveryType: 'LAB', category: sub.category, theoryPeriods: 0, labPeriods: 2 })
    expect(offs().every((o: any) => o.theoryPeriods === 0 && o.labPeriods === 2 && o.labBlockLength === 2)).toBe(true)
    expect(owners()).toEqual(before.map((x: string) => x.replace(':THEORY:', ':LAB:')).sort())
    const { listCourses } = await import('../src/db/repo.js')
    expect((await listCourses()).find(c => c.id === sub.code)).toMatchObject({ componentType: 'LAB_ONLY', labBlockLength: 2 })

    // rooms per section as the laboratory timetable prints them: II H in CC15, every other section in CC23 / CC24
    const perSection = offs().flatMap((o: any) => (o.sectionId === 'Y2-H' ? ['CC15'] : ['CC23', 'CC24']).map(labId => ({ labId, sectionId: o.sectionId })))
    expect((await send('PUT', `/api/setup/subjects/${TSP}/lab-rooms`, { rooms: perSection })).status).toBe(200)
  })

  it('the solver places it once a week as ONE continuous 2-period block inside P1–3, P4–5 or P6–8, in its room', async () => {
    const { getLocalDb } = await import('../src/db/localDb.js')
    const { getSemesterReadinessStatus } = await import('../src/db/repo.js')
    const ready = (await getSemesterReadinessStatus()).find(x => x.semester === 'III')
    expect(ready?.canGenerate, JSON.stringify(ready)).toBe(true)
    const { generateTimetable } = await import('../src/solver/pipeline.js')
    const result: any = await generateTimetable([{ year: 'Year 2', semester: 'III' }])
    expect(result.status).toBe('GREEN')
    const db = getLocalDb()
    const offs = db.sectionSubjects.filter((o: any) => o.subjectId === TSP)
    expect(offs.length).toBeGreaterThan(0)
    for (const o of offs) {
      const mine = result.assignments.filter((a: any) => a.sectionSubjectId === o.id)
      expect(mine, o.sectionId).toHaveLength(1)                                     // once a week, never split
      const [a] = mine
      expect(a.blockType).toBe('LAB')
      expect(a.endPeriod - a.startPeriod + 1).toBe(2)
      expect(BLOCKS.some(([s, e]) => a.startPeriod >= s && a.endPeriod <= e)).toBe(true)
      const rooms = db.labMappings.filter((m: any) => m.subjectId === TSP && m.sectionId === o.sectionId).map((m: any) => m.labId)
      expect(rooms).toContain(a.labId)
      const teacher = db.teachingAssignments.find((t: any) => t.sectionSubjectId === o.id && t.component === 'LAB')!.facultyId
      expect(a.facultyId).toBe(teacher)
    }
  }, 240_000)
})
