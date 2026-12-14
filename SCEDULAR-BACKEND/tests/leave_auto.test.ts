/**
 * Leave alerts, expiry and the automatic substitution at 10:00 (India time), with a frozen clock (setClock).
 * Runs on the private copy of the sample department (tests/setup/isolate-db.ts) after generating one semester's timetable.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import type { Server } from 'node:http'
import type { Assignment, Substitution } from '../src/types.js'

let server: Server, base = ''
const call = async (token: string, method: string, path: string, body?: unknown) => {
  const r = await fetch(base + '/api' + path, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, json: (await r.json().catch(() => ({}))) as any }
}
const login = async (facultyId: string, password: string) =>
  (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ facultyId, password }) })).json() as any).token as string

const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']
const dayOf = (d: string) => DAYS[new Date(d + 'T00:00:00Z').getUTCDay()]
const plus = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10)
/** an instant, India time */
const ist = (date: string, hhmm: string, sec = '00') => `${date}T${hhmm}:${sec}+05:30`

let svc: typeof import('../src/leave/service.js')
let auto: typeof import('../src/leave/autoSubstitute.js')
let asg: Assignment[] = []
let hod = '', A = '', B = '', tokA = '', tokB = ''
/** a Monday–Thursday on which A has classes both before 10:00 (P1–P3) and after it */
let D = ''
const subsOf = (leaveId: number): Substitution[] => svc.leaveTables().substitutions.filter(s => s.leaveId === leaveId)
const setNow = (date: string, hhmm: string, sec = '00') => svc.setClock(ist(date, hhmm, sec))

beforeAll(async () => {
  const { app } = await import('../src/app.js')
  await new Promise<void>(res => { server = app.listen(0, () => { base = `http://127.0.0.1:${(server.address() as any).port}`; res() }) })
  svc = await import('../src/leave/service.js')
  auto = await import('../src/leave/autoSubstitute.js')
  hod = await login('FAC-001', 'SCEDULAR_AIDS')
  const { getSemesterReadinessStatus, getAssignmentsForRun, getLatestValidRun } = await import('../src/db/repo.js')
  const { generateTimetable } = await import('../src/solver/pipeline.js')
  const ready = (await getSemesterReadinessStatus()).filter(r => r.canGenerate)
  expect(ready.length).toBeGreaterThan(0)
  await generateTimetable([{ year: ready[0].year, semester: ready[0].semester }])
  asg = await getAssignmentsForRun((await getLatestValidRun())!.id)

  // A: the teacher with the most days that have classes on both sides of 10:00
  const both = (f: string, day: string) => asg.some(a => a.facultyId === f && a.day === day && a.startPeriod <= 3) && asg.some(a => a.facultyId === f && a.day === day && a.startPeriod >= 4)
  const teachers = [...new Set(asg.map(a => a.facultyId))].filter(f => f !== 'FAC-001')
  const pick = teachers.map(f => ({ f, days: ['MON', 'TUE', 'WED', 'THU'].filter(d => both(f, d)) })).filter(x => x.days.length).sort((x, y) => y.days.length - x.days.length)[0]
  expect(pick).toBeTruthy()
  A = pick.f
  // the first such weekday on or after 2030-01-07 (a Monday), far from the real date
  for (let i = 0; i < 7; i++) { const d = plus('2030-01-07', i); if (dayOf(d) === pick.days[0]) { D = d; break } }
  B = teachers.find(f => f !== A && asg.some(a => a.facultyId === f && a.day === dayOf(D) && a.startPeriod >= 4))!
  expect(B).toBeTruthy()
  const { setFacultyPassword } = await import('../src/auth/passwords.js')
  await setFacultyPassword(A, 'Teacher-pass-A1'); await setFacultyPassword(B, 'Teacher-pass-B1')
  tokA = await login(A, 'Teacher-pass-A1'); tokB = await login(B, 'Teacher-pass-B1')
}, 240_000)
afterAll(async () => { svc.setClock(null); await new Promise<void>(res => server.close(() => res())) })

let L1 = 0

describe('alerts: 24 hours before, the leave-day morning, and expiry', () => {
  it('no card two days before; the HOD and the teacher see it from 00:00 of the day before', async () => {
    setNow(plus(D, -2), '12:00')
    const r = await call(tokA, 'POST', '/leave', { fromDate: D, toDate: plus(D, 1), reason: 'a family function' })
    expect(r.status).toBe(201)
    L1 = r.json.id
    expect((await call(hod, 'GET', '/leave/alerts')).json.alerts.some((a: any) => a.leaveId === L1)).toBe(false)

    setNow(plus(D, -1), '00:00')
    const h = (await call(hod, 'GET', '/leave/alerts')).json
    const card = h.alerts.find((a: any) => a.leaveId === L1)
    expect(card).toMatchObject({ kind: 'LEAVE', when: 'TOMORROW', date: D, highlight: false, status: 'PENDING' })
    expect(card.auto.state).toBe('NEEDS_APPROVAL')
    expect(card.classes).toBe(asg.filter(a => a.facultyId === A && a.day === dayOf(D)).length)
    expect(card.open).toBe(card.classes)
    const mine = (await call(tokA, 'GET', '/leave/alerts')).json.alerts.find((a: any) => a.leaveId === L1)
    expect(mine).toMatchObject({ kind: 'MY_LEAVE', when: 'TOMORROW' })
    // a colleague with nothing to do with it sees nothing
    expect((await call(tokB, 'GET', '/leave/alerts')).json.alerts.some((a: any) => a.leaveId === L1)).toBe(false)
    // one second earlier: not yet
    svc.setClock(ist(plus(D, -2), '23:59', '59'))
    expect((await call(hod, 'GET', '/leave/alerts')).json.alerts.some((a: any) => a.leaveId === L1)).toBe(false)
  })

  it('a request that arrives later than 24 hours before shows at once', async () => {
    setNow(D, '07:00')
    const r = await call(tokB, 'POST', '/leave', { fromDate: D, toDate: D, reason: 'a medical check-up' })
    expect(r.status).toBe(201)
    const card = (await call(hod, 'GET', '/leave/alerts')).json.alerts.find((a: any) => a.leaveId === r.json.id)
    expect(card).toMatchObject({ when: 'TODAY', highlight: true, status: 'PENDING' })
    expect((await call(hod, 'POST', `/leave/${r.json.id}/decision`, { action: 'REJECT', note: 'not today' })).status).toBe(200)
    expect((await call(hod, 'GET', '/leave/alerts')).json.alerts.some((a: any) => a.leaveId === r.json.id)).toBe(false)
  })
})

describe('the automatic substitution at 10:00', () => {
  let hodPick: { key: string; facultyId: string } | null = null

  it('a pending leave is not covered at 10:00; it says "approve to cover"', async () => {
    setNow(D, '10:05')
    await call(hod, 'GET', '/leave/alerts')
    expect(subsOf(L1).length).toBe(0)
    const card = (await call(hod, 'GET', '/leave/alerts')).json.alerts.find((a: any) => a.leaveId === L1)
    expect(card.auto.state).toBe('NEEDS_APPROVAL')
    expect(card.highlight).toBe(true)
  })

  it('approved before 10:00: nothing happens at 09:59:59, and the HOD can still pick by hand', async () => {
    // put the clock back to the evening before, approve, and pick one later class by hand
    setNow(plus(D, -1), '18:00')
    expect((await call(hod, 'POST', `/leave/${L1}/decision`, { action: 'APPROVE' })).status).toBe(200)
    const d = (await call(hod, 'GET', `/leave/${L1}`)).json
    const later = d.slots.find((s: any) => s.date === D && s.startPeriod >= 5 && s.candidates.length > 0)
    if (later) {
      hodPick = { key: later.key, facultyId: later.candidates[later.candidates.length - 1].facultyId }
      expect((await call(hod, 'POST', `/leave/${L1}/assign`, { slotKey: hodPick.key, facultyId: hodPick.facultyId })).status).toBe(200)
    }
    setNow(D, '09:59', '59')
    await call(hod, 'GET', '/leave/alerts')
    expect(subsOf(L1).length).toBe(hodPick ? 1 : 0)
    const card = (await call(hod, 'GET', '/leave/alerts')).json.alerts.find((a: any) => a.leaveId === L1)
    expect(card.auto.state).toBe('SCHEDULED')
  })

  it('at 10:00 the classes still to come get a free teacher; earlier ones are missed; the HOD\'s choice stays', async () => {
    setNow(D, '10:00')
    await call(tokA, 'GET', '/leave/summary')                              // any leave request starts it
    const subs = subsOf(L1).filter(s => s.date === D)
    const today = svc.leaveTables().leaveRequests.find(l => l.id === L1)!
    const run = today.autoRuns?.find(r => r.date === D)
    expect(run).toBeTruthy()
    const daySlots = today.slots.filter(s => s.date === D)
    // P1–P3 began before 10:00 (P3 at 09:40): listed as missed, never covered automatically
    for (const s of daySlots.filter(x => x.startPeriod <= 3)) {
      expect(run!.missed).toContain(s.key)
      expect(subs.some(x => x.slotKey === s.key)).toBe(false)
    }
    // every later class is either covered or listed as "nobody free"
    for (const s of daySlots.filter(x => x.startPeriod >= 4)) expect(subs.some(x => x.slotKey === s.key) || run!.nobody.includes(s.key)).toBe(true)
    expect(run!.assigned.length).toBeGreaterThan(0)
    if (hodPick) {
      const kept = subs.find(s => s.slotKey === hodPick!.key)!
      expect(kept.substituteFacultyId).toBe(hodPick.facultyId)
      expect(kept.auto).toBeFalsy()
    }
    for (const s of subs.filter(x => x.auto)) {
      // genuinely free: no class of their own then, not the teacher on leave, not the HOD
      expect(s.substituteFacultyId).not.toBe(A)
      expect(s.substituteFacultyId).not.toBe('FAC-001')
      for (let p = s.startPeriod; p <= s.endPeriod; p++) expect(asg.some(a => a.facultyId === s.substituteFacultyId && a.day === dayOf(D) && p >= a.startPeriod && p <= a.endPeriod)).toBe(false)
    }
    // the substitutes were told, as with a manual assignment
    const { listMessagesFor } = await import('../src/db/repo.js')
    const firstAuto = subs.find(x => x.auto)!
    expect((await listMessagesFor(firstAuto.substituteFacultyId)).some(m => m.toId === firstAuto.substituteFacultyId && m.text.includes('assigned automatically'))).toBe(true)
    // the leave page marks them
    const d = (await call(hod, 'GET', `/leave/${L1}`)).json
    expect(d.slots.find((s: any) => s.key === firstAuto.slotKey).substitute.auto).toBe(true)
    expect(d.slots.filter((s: any) => s.date === D && s.startPeriod <= 3).every((s: any) => s.missed)).toBe(true)
  })

  it('runs once per leave per day: again, after a restart or after the HOD removes one, nothing is put back', async () => {
    const before = subsOf(L1).length
    setNow(D, '10:30')
    expect(await auto.runDueAutoSubstitution()).toEqual([])
    const removed = subsOf(L1).find(s => s.auto)!
    expect((await call(hod, 'DELETE', `/leave/${L1}/assign?slot=${encodeURIComponent(removed.slotKey)}`)).status).toBe(200)
    await call(hod, 'GET', '/leave/alerts')
    expect(subsOf(L1).length).toBe(before - 1)
    // the run record is in the saved file, so a restarted server does not run it again
    await new Promise(r => setTimeout(r, 300))
    const saved = JSON.parse(fs.readFileSync(process.env.SCEDULAR_DB_FILE!, 'utf-8'))
    expect(saved.leaveRequests.find((l: any) => l.id === L1).autoRuns.some((r: any) => r.date === D)).toBe(true)
  })

  it('the next leave day gets its own run at 10:00 that day', async () => {
    const D2 = plus(D, 1)
    setNow(D2, '10:01')
    await call(hod, 'GET', '/leave')
    const l = svc.leaveTables().leaveRequests.find(x => x.id === L1)!
    expect(l.autoRuns!.some(r => r.date === D2)).toBe(true)
    expect(subsOf(L1).filter(s => s.date === D2).every(s => s.auto)).toBe(true)
  })

  it('expires at midnight after the last leave day: gone from both dashboards, still on the Leave page', async () => {
    const last = plus(D, 1)
    svc.setClock(ist(last, '23:59', '59'))
    expect((await call(hod, 'GET', '/leave/alerts')).json.alerts.some((a: any) => a.leaveId === L1)).toBe(true)
    expect((await call(tokA, 'GET', '/leave?active=1')).json.some((l: any) => l.id === L1)).toBe(true)
    setNow(plus(last, 1), '00:00')
    expect((await call(hod, 'GET', '/leave/alerts')).json.alerts.some((a: any) => a.leaveId === L1)).toBe(false)
    expect((await call(tokA, 'GET', '/leave/alerts')).json.alerts.length).toBe(0)
    expect((await call(tokA, 'GET', '/leave?active=1')).json.some((l: any) => l.id === L1)).toBe(false)
    expect((await call(hod, 'GET', '/leave')).json.some((l: any) => l.id === L1)).toBe(true)        // history stays
    expect((await call(tokA, 'GET', '/leave/summary')).json.myClassesTaken.length).toBe(0)
  })
})

describe('competing leaves, the button, cancellation and a changed timetable', () => {
  const W = () => plus(D, 7)                                                  // the same weekday a week later

  it('several teachers away the same day: nobody is booked twice, everyone stays within the daily limit', async () => {
    setNow(plus(W(), -3), '12:00')
    const day = dayOf(W())
    const away = [...new Set(asg.filter(a => a.day === day && a.startPeriod >= 4).map(a => a.facultyId))].filter(f => f !== 'FAC-001').slice(0, 6)
    const ids: number[] = []
    for (const f of away) { const r = await call(hod, 'POST', '/leave', { facultyId: f, fromDate: W(), toDate: W(), reason: 'department duty' }); expect(r.status).toBe(201); ids.push(r.json.id) }
    for (const id of ids) expect((await call(hod, 'POST', `/leave/${id}/decision`, { action: 'APPROVE' })).status).toBe(200)
    setNow(W(), '10:00')
    const outcomes = await auto.runDueAutoSubstitution()
    expect(outcomes.length).toBe(ids.length)
    const all = svc.leaveTables().substitutions.filter(s => s.date === W())
    expect(all.length).toBeGreaterThan(0)
    const awaySet = new Set(away)
    const ctx = await svc.loadCtx()
    for (const s of all) {
      expect(awaySet.has(s.substituteFacultyId)).toBe(false)                   // nobody on leave covers
      for (const t of all) if (t.id !== s.id && t.substituteFacultyId === s.substituteFacultyId) expect(t.startPeriod > s.endPeriod || s.startPeriod > t.endPeriod).toBe(true)
      for (let p = s.startPeriod; p <= s.endPeriod; p++) expect(asg.some(a => a.facultyId === s.substituteFacultyId && a.day === day && p >= a.startPeriod && p <= a.endPeriod)).toBe(false)
    }
    for (const f of new Set(all.map(s => s.substituteFacultyId))) {
      const max = ctx.faculty.find(x => x.id === f)!.maxDailyPeriods
      const own = asg.filter(a => a.facultyId === f && a.day === day).reduce((n, a) => n + a.endPeriod - a.startPeriod + 1, 0)
      const cover = all.filter(s => s.substituteFacultyId === f).reduce((n, s) => n + s.endPeriod - s.startPeriod + 1, 0)
      expect(own + cover).toBeLessThanOrEqual(max)
    }
    // the run left the classes with nobody free listed, never half-assigned
    for (const o of outcomes) for (const n of o.nobody) expect(all.some(s => s.leaveId === o.leaveId && s.slotKey === n.key)).toBe(false)
  })

  let L3 = 0
  it('the HOD button: any time, approves a waiting leave, fills only empty classes and says what it did', async () => {
    const day = plus(D, 14)
    setNow(plus(day, -3), '09:00')
    const r = await call(tokA, 'POST', '/leave', { fromDate: day, toDate: day, reason: 'a wedding' })
    expect(r.status).toBe(201)
    L3 = r.json.id
    expect((await call(tokA, 'POST', `/leave/${L3}/auto`)).status).toBe(403)
    const res = await call(hod, 'POST', `/leave/${L3}/auto`)
    expect(res.status).toBe(200)
    expect(res.json.approved).toBe(true)
    expect(res.json.leave.status).toBe('APPROVED')
    const { result } = res.json
    expect(result.assigned.length + result.nobody.length).toBe(res.json.leave.slots.length)   // a future day: nothing has begun
    expect(result.missed.length).toBe(0)
    expect(res.json.leave.slots.filter((s: any) => s.substitute).every((s: any) => s.substitute.auto)).toBe(true)
    // pressing it again changes nothing that is already covered
    const again = await call(hod, 'POST', `/leave/${L3}/auto`)
    expect(again.json.result.assigned.length).toBe(0)
    expect(again.json.result.alreadyCovered).toBe(result.assigned.length)
    // and A was told her leave is approved
    const { listMessagesFor } = await import('../src/db/repo.js')
    expect((await listMessagesFor(A)).some(m => m.toId === A && m.text.includes('is approved'))).toBe(true)
  })

  it('a class that is no longer on the timetable is dropped, and its substitute released', async () => {
    const t = svc.leaveTables()
    const l = t.leaveRequests.find(x => x.id === L3)!
    const ghost = { ...l.slots[0], key: `${l.slots[0].date}|GHOST|1`, sectionId: 'GHOST', startPeriod: 1, endPeriod: 1 }
    l.slots.push(ghost)
    const someone = asg.find(a => a.facultyId !== A && a.facultyId !== 'FAC-001')!.facultyId
    t.substitutions.push({ id: t.nextSubstitutionId++, leaveId: L3, slotKey: ghost.key, date: ghost.date, day: ghost.day, startPeriod: 1, endPeriod: 1, sectionId: 'GHOST', subjectId: ghost.subjectId, blockType: ghost.blockType, originalFacultyId: A, substituteFacultyId: someone, assignedBy: 'FAC-001', assignedAt: new Date().toISOString() })
    const res = await call(hod, 'POST', `/leave/${L3}/auto`)
    expect(res.status).toBe(200)
    expect(res.json.result.dropped.map((s: any) => s.key)).toContain(ghost.key)
    expect(res.json.leave.slots.some((s: any) => s.key === ghost.key)).toBe(false)
    expect(svc.leaveTables().substitutions.some(s => s.slotKey === ghost.key)).toBe(false)
  })

  it('cancelling after the automatic run frees every substitute; the button then refuses', async () => {
    const subs = subsOf(L3)
    expect(subs.length).toBeGreaterThan(0)
    expect((await call(tokA, 'POST', `/leave/${L3}/cancel`)).status).toBe(200)
    expect(subsOf(L3).length).toBe(0)
    const { listMessagesFor } = await import('../src/db/repo.js')
    expect((await listMessagesFor(subs[0].substituteFacultyId)).some(m => m.text.includes('cancelled the leave'))).toBe(true)
    expect((await call(hod, 'POST', `/leave/${L3}/auto`)).status).toBe(409)
  })

  it('a leave over a weekend is about its next working day; the HOD\'s own leave is covered too', async () => {
    // a Friday to Monday leave, looked at on the Saturday
    let fri = plus(D, 21); while (dayOf(fri) !== 'FRI') fri = plus(fri, 1)
    setNow(plus(fri, -2), '12:00')
    const r = await call(tokB, 'POST', '/leave', { fromDate: fri, toDate: plus(fri, 3), reason: 'travel' })
    expect(r.status).toBe(201)
    expect((await call(hod, 'POST', `/leave/${r.json.id}/decision`, { action: 'APPROVE' })).status).toBe(200)
    setNow(plus(fri, 1), '11:00')
    await call(hod, 'GET', '/leave/alerts')
    const card = (await call(hod, 'GET', '/leave/alerts')).json.alerts.find((a: any) => a.leaveId === r.json.id)
    expect(card.date).toBe(plus(fri, 3))
    expect(card.when).toBe('LATER')
    expect(subsOf(r.json.id).filter(s => s.date === plus(fri, 1)).length).toBe(0)   // nothing on a Saturday

    // the HOD's own leave starts approved; at 10:00 her classes are covered like anyone's
    const mon = plus(fri, 3)
    const own = await call(hod, 'POST', '/leave', { fromDate: plus(mon, 7), toDate: plus(mon, 7), reason: 'a conference' })
    expect(own.status).toBe(201)
    setNow(plus(mon, 7), '10:00')
    await call(hod, 'GET', '/leave/alerts')
    expect(svc.leaveTables().leaveRequests.find(l => l.id === own.json.id)!.autoRuns?.length).toBe(1)
  })
})

describe('the choice of substitute (pure rules)', () => {
  // a tiny department: L is on leave; X teaches the same subject to S1, Y teaches S1 another subject, Z and W teach elsewhere
  const periods = Array.from({ length: 8 }, (_, i) => ({ index: i + 1, label: `P${i + 1}`, start: ['08:00', '08:50', '09:40', '10:45', '11:40', '13:15', '13:55', '14:35'][i], end: ['08:50', '09:40', '10:30', '11:40', '12:40', '13:55', '14:35', '15:15'][i], schedulable: true }))
  const fac = (id: string, name: string, role = 'FACULTY') => ({ id, name, designation: null, role, maxDailyPeriods: 6, maxWeeklyPeriods: 24 })
  const date = '2031-03-03', day = 'MON'
  const slot = { key: `${date}|S1|4`, date, day, startPeriod: 4, endPeriod: 4, sectionId: 'S1', subjectId: 'SUB1', blockType: 'THEORY' as const }
  const leave = (id: number, facultyId: string, from: string, to: string, status = 'APPROVED') => ({ id, facultyId, fromDate: from, toDate: to, reason: '', letter: '', slots: [], proposed: {}, status, hodNote: null, createdBy: facultyId, createdAt: '', decidedAt: null })
  const make = (over: Partial<any> = {}): any => ({
    runId: 1, assignments: [], config: { workingDays: ['MON', 'TUE', 'WED', 'THU', 'FRI'], periods },
    faculty: [fac('L', 'Lata'), fac('X', 'Xavier'), fac('Y', 'Yamini'), fac('Z', 'Zara'), fac('W', 'Wasim'), fac('H', 'Head', 'HOD')],
    teaching: [{ facultyId: 'L', sectionSubjectId: 1 }, { facultyId: 'X', sectionSubjectId: 1 }, { facultyId: 'Y', sectionSubjectId: 2 }, { facultyId: 'Z', sectionSubjectId: 3 }],
    offerings: [{ id: 1, sectionId: 'S1', subjectId: 'SUB1' }, { id: 2, sectionId: 'S1', subjectId: 'SUB2' }, { id: 3, sectionId: 'S2', subjectId: 'SUB1' }],
    subjects: [], sections: [], unavailable: new Set<string>(), busy: new Set<string>(), load: new Map<string, number>(), dayLoad: new Map<string, number>(),
    // W has 3 days of leave on record, Z 1: inside the "anyone free" group W goes first
    leaves: [leave(1, 'W', '2031-01-06', '2031-01-08'), leave(2, 'Z', '2031-01-06', '2031-01-06')], subs: [],
    ...over,
  })

  it('same subject to that section, then that section, then anyone; more leave taken first; never the HOD', () => {
    const ctx = make()
    const r = auto.rankForAuto(ctx, slot, 'L', svc.leaveScores(ctx))
    expect(r.map(c => c.facultyId)).toEqual(['X', 'Y', 'W', 'Z'])
    expect(r.map(c => c.group)).toEqual(['SAME_SUBJECT', 'SECTION', 'ANY', 'ANY'])
  })

  it('inside a group: fewer substitutions that week, then the lower weekly load, then the name', () => {
    const ctx = make({ leaves: [], load: new Map([['W', 10], ['Z', 12]]) })
    expect(auto.rankForAuto(ctx, slot, 'L', svc.leaveScores(ctx)).slice(2).map(c => c.facultyId)).toEqual(['W', 'Z'])
    const sub = { id: 9, leaveId: 7, slotKey: 'x', date: '2031-03-04', day: 'TUE', startPeriod: 1, endPeriod: 1, sectionId: 'S9', subjectId: 'Q', blockType: 'THEORY', originalFacultyId: 'Q', substituteFacultyId: 'W', assignedBy: 'H', assignedAt: '' }
    const ctx2 = make({ leaves: [], load: new Map([['W', 10], ['Z', 12]]), subs: [sub] })
    expect(auto.rankForAuto(ctx2, slot, 'L', svc.leaveScores(ctx2)).slice(2).map(c => c.facultyId)).toEqual(['Z', 'W'])
  })

  it('leaves out: a class of their own then, already substituting then, the daily limit, unavailable, on leave or waiting for leave', () => {
    const busySub = { id: 9, leaveId: 7, slotKey: 'x', date, day, startPeriod: 4, endPeriod: 4, sectionId: 'S9', subjectId: 'Q', blockType: 'THEORY', originalFacultyId: 'Q', substituteFacultyId: 'Y', assignedBy: 'H', assignedAt: '' }
    const ctx = make({
      leaves: [leave(3, 'Z', date, date, 'PENDING')],
      busy: new Set(['W|MON|4']),
      dayLoad: new Map([['X|MON', 6]]),           // X already has 6 periods that Monday
      subs: [busySub],
    })
    expect(auto.rankForAuto(ctx, slot, 'L', svc.leaveScores(ctx))).toEqual([])
    // the HOD's free list still shows Z (only a pending leave): the automatic choice is more careful
    expect(svc.freeFor(ctx, slot, { requesterId: 'L' }).map(c => c.facultyId)).toContain('Z')
    const ctx2 = make({ unavailable: new Set(['X|MON|4']), leaves: [leave(4, 'Y', date, date)] })
    expect(auto.rankForAuto(ctx2, slot, 'L', svc.leaveScores(ctx2)).map(c => c.facultyId)).toEqual(['W', 'Z'])
  })

  it('the clock: India time, the start of a class, midnight', () => {
    expect(svc.todayIst(new Date('2031-03-02T18:29:59Z'))).toBe('2031-03-02')
    expect(svc.todayIst(new Date('2031-03-02T18:30:00Z'))).toBe('2031-03-03')     // 00:00 IST
    const cfg = { workingDays: ['MON'], periods } as any
    expect(svc.hasStarted(cfg, slot, new Date(ist(date, '10:44', '59')))).toBe(false)
    expect(svc.hasStarted(cfg, slot, new Date(ist(date, '10:45')))).toBe(true)
    expect(svc.hasStarted(cfg, slot, new Date(ist('2031-03-02', '23:00')))).toBe(false)
    expect(svc.istMinutes(new Date(ist(date, '10:00')))).toBe(600)
  })
})
