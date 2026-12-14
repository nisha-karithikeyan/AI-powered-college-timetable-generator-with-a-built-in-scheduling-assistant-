import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Assignment, SectionSubject, Subject, TeachingAssignment } from '../src/types.js'

/**
 * Fixed periods belong to a TEACHER: someone who also teaches in another department (e.g. Mrs. Debbi Sharon, Skills for Career
 * Building in several Semester III sections) is free here only in the periods the HOD ticks on the Teachers page. Every class of
 * hers, in every subject and semester, is placed only inside them; the validator rejects a placement outside; a list that cannot
 * work (too few periods, no room for a lab block, over the weekly maximum) is explained before the search and never GREEN.
 */
process.env.SOLVER_TIME_LIMIT_MS ??= '60000'

let server: import('node:http').Server, base = '', hod = ''
const J = () => ({ 'content-type': 'application/json', authorization: `Bearer ${hod}` })
const send = async (method: string, p: string, b?: unknown) => { const r = await fetch(base + p, { method, headers: J(), body: b === undefined ? undefined : JSON.stringify(b) }); return { status: r.status, body: await r.json() as any } }
const SCD = 'SUB-23HS1301'   // Skills for Career Building and Development I, Sem III, 2T
const DEBBI = 'FAC-067'      // Mrs. Debbi Sharon: SCD in Y2-I..L in the sample data (8 periods a week)
const slots = (keys: string[]) => keys.map(k => ({ day: k.split(' ')[0], period: Number(k.split(' ')[1]) }))

beforeAll(async () => {
  const { app } = await import('../src/app.js')
  await new Promise<void>(res => { server = app.listen(0, () => { base = `http://127.0.0.1:${(server.address() as any).port}`; res() }) })
  // generation runs in-process here and can hold the event loop longer than the default keep-alive under a loaded test run
  server.keepAliveTimeout = 300_000
  hod = (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ facultyId: 'FAC-001', password: 'SCEDULAR_AIDS' }) })).json() as any).token
})
afterAll(() => new Promise<void>(res => server.close(() => res())))

/**
 * A small department: section S1 (one semester) takes A (2T) and a lab B (one 3-period block); section S2 (another semester)
 * takes C (4T). Teacher FA teaches A in S1 AND C in S2; FB teaches the lab. `fa` / `fb` are their fixed periods.
 */
async function tiny(opts: { fa?: string[]; fb?: string[]; faMax?: number; coTeach?: string[] } = {}) {
  const { defaultScheduleConfig } = await import('../src/utils/grid.js')
  const sections = [{ id: 'S1', name: 'S1', semester: 'III', active: true }, { id: 'S2', name: 'S2', semester: 'V', active: true }] as any[]
  const subjects: Subject[] = [
    { id: 'A', code: 'A', name: 'Career Skills', deliveryType: 'THEORY', category: 'ADDITIONAL', theoryPeriods: 2, labPeriods: 0 },
    { id: 'B', code: 'B', name: 'Some Lab', deliveryType: 'LAB', category: 'LAB_ONLY', theoryPeriods: 0, labPeriods: 3 },
    { id: 'C', code: 'C', name: 'Other Theory', deliveryType: 'THEORY', category: 'CORE', theoryPeriods: 4, labPeriods: 0 },
  ]
  const offer = (id: number, sectionId: string, sub: Subject): SectionSubject => ({ id, sectionId, subjectId: sub.id, theoryPeriods: sub.theoryPeriods!, labPeriods: sub.labPeriods!, labBlockLength: sub.labPeriods ? 3 : null })
  const sectionSubjects = [offer(1, 'S1', subjects[0]), offer(2, 'S1', subjects[1]), offer(3, 'S2', subjects[2])]
  const teachingAssignments: TeachingAssignment[] = [
    { id: 1, facultyId: 'FA', sectionSubjectId: 1, component: 'THEORY', batch: null },
    { id: 2, facultyId: 'FB', sectionSubjectId: 2, component: 'LAB', batch: null },
    { id: 3, facultyId: 'FA', sectionSubjectId: 3, component: 'THEORY', batch: null },
  ]
  const faculty = ['FA', 'FB', 'FX'].map(id => ({ id, name: `Teacher ${id}`, designation: null, maxWeeklyPeriods: 30, maxDailyPeriods: 8 }) as any)
  if (opts.fa) { faculty[0].fixedSlots = slots(opts.fa); faculty[0].fixedMaxWeekly = opts.faMax ?? null }
  if (opts.fb) faculty[1].fixedSlots = slots(opts.fb)
  if (opts.coTeach) { faculty[2].fixedSlots = slots(opts.coTeach); teachingAssignments.push({ id: 4, facultyId: 'FX', sectionSubjectId: 2, component: 'LAB', batch: null }) }
  const config = defaultScheduleConfig()
  const labsBySubject = new Map([['B', ['R1']]])
  const labs = [{ id: 'R1', name: 'R1', capacity: 1 }] as any[]
  return { sections, subjects, sectionSubjects, teachingAssignments, faculty, config, labsBySubject, labs, unavailability: [] as any[] }
}
const unitsOf = async (d: Awaited<ReturnType<typeof tiny>>) => (await import('../src/solver/expand.js')).expandRequirements({
  sectionSubjects: d.sectionSubjects, subjects: new Map(d.subjects.map(s => [s.id, s])), teachingAssignments: d.teachingAssignments,
  faculty: new Map(d.faculty.map(f => [f.id, f])), labsBySubject: d.labsBySubject,
})
const fixedMsgs = async (d: Awaited<ReturnType<typeof tiny>>, extra: Record<string, unknown> = {}) =>
  (await import('../src/solver/preValidate.js')).preValidate({ ...d, labsBySectionSubject: new Map(), ...extra }).filter(c => c.type === 'FIXED_PERIODS').map(c => c.message)

describe('teacher fixed periods in the solver', () => {
  it("places ALL of a teacher's classes (two subjects, two semesters) and a lab block ONLY inside their ticked periods", async () => {
    const { solve } = await import('../src/solver/csp.js')
    const { independentValidate } = await import('../src/solver/validator.js')
    const fa = ['MON 7', 'TUE 7', 'WED 7', 'THU 7', 'FRI 7', 'MON 8', 'TUE 8', 'THU 8']
    // WED 1 is ticked too, but a 3-period block needs 3 ticked periods in a row, so only WED 6–8 can hold FB's lab
    const d = await tiny({ fa, fb: ['WED 1', 'WED 6', 'WED 7', 'WED 8'] })
    expect(await fixedMsgs(d)).toEqual([])
    const units = await unitsOf(d)
    expect(units.filter(u => u.facultyIds?.includes('FA')).every(u => u.allowedSlots?.length === 8)).toBe(true)
    const r = solve(units, d.faculty, [], d.config, d.labsBySubject, new Map(), new Map([['R1', 1]]))
    expect(r.unscheduled).toEqual([])
    const faRows = r.assignments.filter(x => x.facultyId === 'FA')
    expect(faRows).toHaveLength(6)                                  // A 2T in S1 + C 4T in S2
    expect(new Set(faRows.map(x => x.sectionId))).toEqual(new Set(['S1', 'S2']))
    for (const x of faRows) expect(fa).toContain(`${x.day} ${x.startPeriod}`)
    expect(r.assignments.filter(x => x.subjectId === 'B').map(x => `${x.day} ${x.startPeriod}-${x.endPeriod}`)).toEqual(['WED 6-8'])
    expect(independentValidate({ ...d, assignments: r.assignments })).toEqual([])
  })

  it('a co-taught lab uses only the periods BOTH teachers are free', async () => {
    const d = await tiny({ fb: ['MON 1', 'MON 2', 'MON 3', 'TUE 6', 'TUE 7', 'TUE 8'], coTeach: ['TUE 6', 'TUE 7', 'TUE 8', 'FRI 1'] })
    const lab = (await unitsOf(d)).filter(u => u.courseId === 'B')
    expect(lab).toHaveLength(1)
    expect(lab[0].allowedSlots).toEqual(['TUE:6', 'TUE:7', 'TUE:8'])
    // no common period at all: explained before the search
    const none = await tiny({ fb: ['MON 1', 'MON 2', 'MON 3'], coTeach: ['TUE 6', 'TUE 7', 'TUE 8'] })
    expect(await fixedMsgs(none)).toEqual([expect.stringMatching(/^B Some Lab, section S1: the lab is taught by Teacher FB and Teacher FX, whose fixed periods have no period in common\. .*Teachers → Fixed periods/)])
  })

  it('the validator flags a class placed outside its teacher’s fixed periods (theory and lab)', async () => {
    const { independentValidate } = await import('../src/solver/validator.js')
    const d = await tiny({ fa: ['TUE 7', 'THU 8', 'MON 1', 'MON 2', 'WED 1', 'FRI 2'], fb: ['WED 6', 'WED 7', 'WED 8'] })
    const row = (ss: number, sectionId: string, sub: string, fac: string, day: string, s: number, e = s, blockType: 'THEORY' | 'LAB' = 'THEORY', labId?: string): Assignment =>
      ({ day, startPeriod: s, endPeriod: e, sectionId, courseId: sub, subjectId: sub, sectionSubjectId: ss, facultyId: fac, blockType, batch: null, labId })
    const good = [row(1, 'S1', 'A', 'FA', 'TUE', 7), row(1, 'S1', 'A', 'FA', 'THU', 8), row(2, 'S1', 'B', 'FB', 'WED', 6, 8, 'LAB', 'R1'),
      row(3, 'S2', 'C', 'FA', 'MON', 1), row(3, 'S2', 'C', 'FA', 'MON', 2), row(3, 'S2', 'C', 'FA', 'WED', 1), row(3, 'S2', 'C', 'FA', 'FRI', 2)]
    expect(independentValidate({ ...d, assignments: good })).toEqual([])
    const moved = good.map(x => ({ ...x }))
    moved[1].day = 'MON'; moved[1].startPeriod = moved[1].endPeriod = 5          // A, theory
    moved[2].day = 'FRI'; moved[2].startPeriod = 1; moved[2].endPeriod = 3       // B, lab
    moved[6].day = 'THU'; moved[6].startPeriod = moved[6].endPeriod = 2          // C, the other semester
    const bad = independentValidate({ ...d, assignments: moved }).filter(c => c.type === 'FIXED_PERIODS')
    expect(bad.some(c => c.courseId === 'A' && c.facultyId === 'FA' && /^Teacher FA is free in this department only in their fixed periods, but A for section S1 is placed on MON P5/.test(c.message))).toBe(true)
    expect(bad.some(c => c.courseId === 'B' && /Teacher FB .* B for section S1 is placed on FRI P1/.test(c.message))).toBe(true)
    expect(bad.some(c => c.courseId === 'C' && /C for section S2 is placed on THU P2/.test(c.message))).toBe(true)
  })

  it('explains before the search: too few periods (all semesters), over the weekly maximum, no room for a lab block, clashing teachers in one section', async () => {
    // FA needs 6 a week (A 2 + C 4 in another semester) but only 4 are ticked
    expect(await fixedMsgs(await tiny({ fa: ['MON 1', 'TUE 1', 'WED 1', 'THU 1'] }))).toEqual([
      expect.stringMatching(/^Teacher FA teaches 6 periods a week in this department \(all semesters\) \(in this run: A Career Skills × 1 section, C Other Theory × 1 section\), but only 4 fixed periods are ticked\. .*tick at least 6 periods in Teachers → Fixed periods/),
    ])
    // the load of semesters NOT in this run counts too (the shared load rule is passed in by the pipeline)
    expect((await fixedMsgs(await tiny({ fa: ['MON 1', 'TUE 1', 'WED 1', 'THU 1', 'FRI 1', 'MON 2', 'TUE 2', 'WED 2'] }), { teacherLoads: new Map([['FA', 12]]) }))[0])
      .toMatch(/^Teacher FA teaches 12 periods a week .* only 8 fixed periods are ticked/)
    // over the weekly maximum set with the fixed periods
    expect((await fixedMsgs(await tiny({ fa: ['MON 1', 'TUE 1', 'WED 1', 'THU 1', 'FRI 1', 'MON 2', 'TUE 2', 'WED 2'], faMax: 5 })))[0])
      .toMatch(/^Teacher FA teaches 6 periods a week in this department .* but the maximum set with their fixed periods is 5\. .*raise the maximum in Teachers → Fixed periods/)
    // exactly enough is fine
    expect(await fixedMsgs(await tiny({ fa: ['MON 1', 'TUE 1', 'WED 2', 'THU 2', 'FRI 3', 'MON 7'], faMax: 6 }))).toEqual([])
    // a lab's ticked periods must be back to back inside one run
    expect((await fixedMsgs(await tiny({ fb: ['WED 1', 'WED 3', 'WED 4', 'WED 6'] })))[0])
      .toMatch(/^Teacher FB has 1 lab block of 3\+ back-to-back periods a week \(B Some Lab S1\), but the ticked periods hold only 0/)
    // 2-a-day rule: C (4T) cannot use more than two periods of one day, so six periods all on Monday hold only 2 of its 4
    expect(await fixedMsgs(await tiny({ fa: ['MON 1', 'MON 2', 'MON 3', 'MON 4', 'MON 6', 'MON 7'] }))).toEqual([
      'C Other Theory, section S2: needs 4 theory periods a week from Teacher FA, but their ticked periods hold only 2: a subject is taught at most 2 periods a day in a section, and in the same period on at most 2 days a week. Tick periods on more days in Teachers → Fixed periods.',
    ])
  })

  it('ignores fixed periods left on SUBJECTS by older data', async () => {
    const d = await tiny()
    ;(d.subjects[0] as any).fixedSlots = slots(['TUE 7'])
    ;(d.subjects[0] as any).sectionFixedSlots = { S1: slots(['TUE 8']) }
    expect(await fixedMsgs(d)).toEqual([])
    expect((await unitsOf(d)).some(u => u.allowedSlots)).toBe(false)
  })
})

describe('teacher fixed periods: HOD settings, caps and generation', () => {
  it('sets, lists and clears a teacher’s fixed periods; refuses periods that are not teaching periods', async () => {
    const empty = await send('GET', '/api/setup/fixed-periods')
    expect(empty.status).toBe(200)
    expect(empty.body.teachers).toEqual([])
    expect(empty.body.config.workingDays.length).toBeGreaterThan(0)
    expect(empty.body.candidates.find((c: any) => c.facultyId === DEBBI)).toMatchObject({ periodsNeeded: 8, slots: [] })

    const r = await send('PUT', `/api/setup/faculty/${DEBBI}/fixed-periods`, { slots: [{ day: 'THU', period: 8 }, { day: 'MON', period: 7 }, { day: 'MON', period: 7 }], maxWeekly: 10 })
    expect(r.status).toBe(200)
    expect(r.body.saved).toMatchObject({ facultyId: DEBBI, slots: [{ day: 'MON', period: 7 }, { day: 'THU', period: 8 }], maxWeekly: 10, periodsNeeded: 8 })   // de-duplicated, week order
    expect(r.body.candidates.some((c: any) => c.facultyId === DEBBI)).toBe(false)
    expect((await send('GET', '/api/setup/fixed-periods')).body.teachers.map((t: any) => t.facultyId)).toEqual([DEBBI])

    expect((await send('PUT', `/api/setup/faculty/${DEBBI}/fixed-periods`, { slots: [{ day: 'SUN', period: 1 }] })).body.error).toBe('INVALID_PERIOD')
    expect((await send('PUT', `/api/setup/faculty/${DEBBI}/fixed-periods`, { slots: [{ day: 'MON', period: 99 }] })).body.error).toBe('INVALID_PERIOD')
    expect((await send('PUT', `/api/setup/faculty/${DEBBI}/fixed-periods`, { slots: [{ day: 'MON', period: 1 }], maxWeekly: 0 })).status).toBe(400)
    expect((await send('PUT', '/api/setup/faculty/FAC-999/fixed-periods', { slots: [] })).status).toBe(404)

    // an empty list removes the teacher from the list (any time again, no extra maximum)
    const cleared = await send('PUT', `/api/setup/faculty/${DEBBI}/fixed-periods`, { slots: [] })
    expect(cleared.body.teachers).toEqual([])
    const { getLocalDb } = await import('../src/db/localDb.js')
    const f = getLocalDb().faculty.find(x => x.id === DEBBI)!
    expect(f.fixedSlots ?? null).toBeNull()
    expect(f.fixedMaxWeekly ?? null).toBeNull()
  })

  it('the weekly maximum lowers the teacher’s cap on Assign workload and blocks giving them more', async () => {
    const all = (days: string[], periods: number[]) => days.flatMap(day => periods.map(period => ({ day, period })))
    expect((await send('PUT', `/api/setup/faculty/${DEBBI}/fixed-periods`, { slots: all(['MON', 'TUE', 'WED', 'THU', 'FRI'], [7, 8]), maxWeekly: 8 })).status).toBe(200)
    const board = await send('GET', '/api/hod/assign-board?semester=III')
    const t = board.body.teachers.find((x: any) => x.facultyId === DEBBI)
    expect(t).toMatchObject({ load: 8, max: 8, remaining: 0, fixedMax: 8 })
    // move one more SCD section to her: 10 > 8
    const { getLocalDb } = await import('../src/db/localDb.js')
    const db = getLocalDb()
    const other = db.teachingAssignments.find(a => a.facultyId !== DEBBI && db.sectionSubjects.some(o => o.id === a.sectionSubjectId && o.subjectId === SCD))!
    const sectionId = db.sectionSubjects.find(o => o.id === other.sectionSubjectId)!.sectionId
    const r = await send('POST', '/api/hod/reassign', { subjectId: SCD, fromFacultyId: other.facultyId, toFacultyId: DEBBI, sectionIds: [sectionId] })
    expect(r.status).toBe(409)
    expect(r.body.error).toBe('FACULTY_CAPACITY_EXCEEDED')
    expect(r.body.message).toMatch(/would reach 10\/8 periods per week \(the maximum set with their fixed periods\)/)
    // without the maximum her normal limit applies again
    await send('PUT', `/api/setup/faculty/${DEBBI}/fixed-periods`, { slots: all(['MON', 'TUE', 'WED', 'THU', 'FRI'], [7, 8]) })
    const again = (await send('GET', '/api/hod/assign-board?semester=III')).body.teachers.find((x: any) => x.facultyId === DEBBI)
    expect(again.max).toBeGreaterThan(8)
    expect(again.fixedMax).toBeUndefined()
    await send('PUT', `/api/setup/faculty/${DEBBI}/fixed-periods`, { slots: [] })
  })

  it('too few fixed periods: generation stops with a clear reason naming the teacher and is never GREEN', async () => {
    expect((await send('PUT', `/api/setup/faculty/${DEBBI}/fixed-periods`, { slots: [{ day: 'MON', period: 7 }, { day: 'TUE', period: 7 }] })).status).toBe(200)
    const { generateTimetable } = await import('../src/solver/pipeline.js')
    const result: any = await generateTimetable([{ year: 'Year 2', semester: 'III' }])
    expect(result.status).not.toBe('GREEN')
    const fixed = result.conflicts.filter((c: any) => c.type === 'FIXED_PERIODS')
    expect(fixed).toHaveLength(1)
    expect(fixed[0].facultyId).toBe(DEBBI)
    expect(fixed[0].message).toMatch(/^Mrs\.Debbi Sharon teaches 8 periods a week in this department \(all semesters\) \(in this run: 23HS1301 \S+ × 4 sections\), but only 2 fixed periods are ticked/)
    expect(result.infeasibilityReport.items[0].suggestedInputArea).toBe('Teachers → Fixed periods')
    await send('PUT', `/api/setup/faculty/${DEBBI}/fixed-periods`, { slots: [] })
  }, 60_000)

  it('Semester III with Debbi Sharon’s fixed periods is GREEN and every class of hers is inside them', async () => {
    const all = (days: string[], periods: number[]) => days.flatMap(day => periods.map(period => ({ day, period })))
    const mineSlots = all(['MON', 'TUE', 'WED', 'THU', 'FRI'], [1, 7, 8])
    expect((await send('PUT', `/api/setup/faculty/${DEBBI}/fixed-periods`, { slots: mineSlots })).status).toBe(200)
    const { generateTimetable } = await import('../src/solver/pipeline.js')
    const result: any = await generateTimetable([{ year: 'Year 2', semester: 'III' }])
    expect(result.status, JSON.stringify(result.conflicts.slice(0, 3))).toBe('GREEN')
    const mine = result.assignments.filter((a: any) => a.facultyId === DEBBI)
    expect(mine).toHaveLength(8)
    const ok = new Set(mineSlots.map(s => `${s.day} ${s.period}`))
    for (const a of mine) expect(ok.has(`${a.day} ${a.startPeriod}`), `${a.sectionId} ${a.day} ${a.startPeriod}`).toBe(true)
    await send('PUT', `/api/setup/faculty/${DEBBI}/fixed-periods`, { slots: [] })
  }, 240_000)
})
