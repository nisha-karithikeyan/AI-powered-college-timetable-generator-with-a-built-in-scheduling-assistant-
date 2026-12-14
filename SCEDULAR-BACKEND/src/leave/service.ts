/**
 * Leave and substitution rules, kept apart from the HTTP layer so they can be tested directly.
 *
 * A leave request names a teacher and a range of dates. Her classes inside that range are read from the latest valid
 * timetable (so the sections and periods always match what is really on the timetable). For every such class the app can
 * say exactly who is free in that period; the HOD then picks a substitute for each class.
 */
import {
  addMessage, getAssignmentsForRun, getFaculty, getLatestValidRun, getScheduleConfig, listFaculty, listFacultyUnavailability, listSectionSubjects,
  listSections, listSubjects, listTeachingAssignments,
} from '../db/repo.js'
import { getLocalDb } from '../db/localDb.js'
import { sendMail } from '../mail/mailer.js'
import type { Assignment, Faculty, LeaveRequest, LeaveSlot, LeaveStatus, ScheduleConfig, Section, SectionSubject, Subject, Substitution, TeachingAssignment } from '../types.js'
import { compareNames } from '../utils/names.js'

export const MAX_LEAVE_DAYS = 31
const DAY_NAMES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']

/* ───────────── the clock (India time). Tests freeze it with setClock(); a demo server may start at SCEDULAR_NOW. ───────────── */
let frozenAt: number | null = null
const startOffset = (() => {
  const v = process.env.SCEDULAR_NOW
  if (!v || process.env.NODE_ENV === 'production') return 0
  const t = Date.parse(v)
  if (Number.isNaN(t)) return 0
  console.log(`[leave] clock starts at ${new Date(t).toISOString()} (SCEDULAR_NOW)`)
  return t - Date.now()
})()
/** the current time as the leave rules see it */
export const now = (): Date => new Date(frozenAt ?? Date.now() + startOffset)
/** freeze the clock at an instant (tests); null goes back to the real time */
export function setClock(t: Date | string | number | null) { frozenAt = t === null ? null : new Date(t).getTime() }

const IST_OFFSET_MS = 330 * 60_000
export const todayIst = (at: Date = now()): string => new Date(at.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10)
/** minutes since midnight, India time */
export const istMinutes = (at: Date = now()): number => Math.floor(((at.getTime() + IST_OFFSET_MS) % 86_400_000) / 60_000)
/** the instant of a clock time ("10:45") on a calendar date, India time */
export const istInstant = (date: string, hhmm: string): number => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim())
  return Date.parse(date + 'T00:00:00Z') - IST_OFFSET_MS + (m ? (Number(m[1]) * 60 + Number(m[2])) * 60_000 : 0)
}
export const addDays = (date: string, n: number): string => new Date(Date.parse(date + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10)
/** the automatic substitution of a leave day runs from this time (India time) */
export const AUTO_SUB_TIME = '10:00'
export const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s
export const dayOf = (date: string) => DAY_NAMES[new Date(date + 'T00:00:00Z').getUTCDay()]
export function datesBetween(from: string, to: string): string[] {
  const out: string[] = []
  for (let t = Date.parse(from + 'T00:00:00Z'); t <= Date.parse(to + 'T00:00:00Z'); t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10))
  return out
}

/** the live leave / substitution tables (created on first use: older data files do not have them) */
export function leaveTables() {
  const db = getLocalDb()
  db.leaveRequests ??= []
  db.substitutions ??= []
  db.nextLeaveId ??= Math.max(1, ...db.leaveRequests.map(l => l.id + 1))
  db.nextSubstitutionId ??= Math.max(1, ...db.substitutions.map(s => s.id + 1))
  return db as typeof db & { leaveRequests: LeaveRequest[]; substitutions: Substitution[]; nextLeaveId: number; nextSubstitutionId: number }
}

export interface Ctx {
  runId: number | null
  assignments: Assignment[]
  config: ScheduleConfig
  faculty: Faculty[]
  teaching: TeachingAssignment[]
  offerings: SectionSubject[]
  subjects: Subject[]
  sections: Section[]
  unavailable: Set<string>
  /** facultyId|day|period for every period a teacher has a class in the timetable */
  busy: Set<string>
  /** periods per week each teacher has in the timetable */
  load: Map<string, number>
  /** facultyId|day -> periods that teacher teaches on that weekday */
  dayLoad: Map<string, number>
  leaves: LeaveRequest[]
  subs: Substitution[]
}

export async function loadCtx(): Promise<Ctx> {
  const run = await getLatestValidRun()
  const [assignments, config, faculty, teaching, offerings, subjects, sections, un] = await Promise.all([
    run ? getAssignmentsForRun(run.id) : Promise.resolve([] as Assignment[]),
    getScheduleConfig(), listFaculty(), listTeachingAssignments(), listSectionSubjects(), listSubjects(), listSections(), listFacultyUnavailability(),
  ])
  const t = leaveTables()
  return {
    runId: run?.id ?? null, assignments, config, faculty, teaching, offerings, subjects, sections,
    unavailable: new Set(un.map(u => `${u.facultyId}|${u.day}|${u.period}`)),
    load: assignments.reduce((m, a) => m.set(a.facultyId, (m.get(a.facultyId) ?? 0) + a.endPeriod - a.startPeriod + 1), new Map<string, number>()),
    dayLoad: assignments.reduce((m, a) => m.set(`${a.facultyId}|${a.day}`, (m.get(`${a.facultyId}|${a.day}`) ?? 0) + a.endPeriod - a.startPeriod + 1), new Map<string, number>()),
    busy: new Set(assignments.flatMap(a => Array.from({ length: a.endPeriod - a.startPeriod + 1 }, (_, i) => `${a.facultyId}|${a.day}|${a.startPeriod + i}`))),
    leaves: t.leaveRequests, subs: t.substitutions,
  }
}

export const slotKey = (date: string, sectionId: string, startPeriod: number) => `${date}|${sectionId}|${startPeriod}`

/** every class the teacher has on the dates of the leave, from the timetable */
export function buildSlots(ctx: Ctx, facultyId: string, from: string, to: string): LeaveSlot[] {
  const slots: LeaveSlot[] = []
  const days = new Set(ctx.config.workingDays)
  for (const date of datesBetween(from, to)) {
    const day = dayOf(date)
    if (!days.has(day)) continue
    for (const a of ctx.assignments.filter(x => x.facultyId === facultyId && x.day === day)) {
      slots.push({ key: slotKey(date, a.sectionId, a.startPeriod), date, day, startPeriod: a.startPeriod, endPeriod: a.endPeriod, sectionId: a.sectionId, subjectId: a.subjectId ?? a.courseId, blockType: a.blockType, labId: a.labId ?? null })
    }
  }
  return slots.sort((a, b) => a.date.localeCompare(b.date) || a.sectionId.localeCompare(b.sectionId, undefined, { numeric: true }) || a.startPeriod - b.startPeriod)
}

const isClock = (x?: string) => !!x && /^\d{1,2}:\d{2}$/.test(x.trim())
/** when a class begins and ends (instants), from the period grid; null where the grid has no clock time */
export function slotTimes(config: ScheduleConfig, s: { date: string; startPeriod: number; endPeriod: number }) {
  const p1 = config.periods.find(p => p.index === s.startPeriod), p2 = config.periods.find(p => p.index === s.endPeriod)
  return { start: isClock(p1?.start) ? istInstant(s.date, p1!.start) : null, end: isClock(p2?.end) ? istInstant(s.date, p2!.end) : null }
}
/** the class has begun (or is over), so it is too late to send a substitute. Without clock times only earlier days count. */
export function hasStarted(config: ScheduleConfig, s: { date: string; startPeriod: number; endPeriod: number }, at: Date = now()): boolean {
  const today = todayIst(at)
  if (s.date !== today) return s.date < today
  const t = slotTimes(config, s).start
  return t !== null && t <= at.getTime()
}
/** the class is over */
export function hasEnded(config: ScheduleConfig, s: { date: string; startPeriod: number; endPeriod: number }, at: Date = now()): boolean {
  const today = todayIst(at)
  if (s.date !== today) return s.date < today
  const t = slotTimes(config, s).end
  return t !== null && t <= at.getTime()
}

const overlaps = (a1: number, a2: number, b1: number, b2: number) => a1 <= b2 && b1 <= a2
/** a leave that actually takes the teacher out of class on that date */
const onLeave = (ctx: Ctx, facultyId: string, date: string) => ctx.leaves.some(l => l.facultyId === facultyId && l.status === 'APPROVED' && l.fromDate <= date && date <= l.toDate)

export interface Candidate {
  facultyId: string
  name: string
  designation: string | null
  /** teaches this section (any subject) */
  staffOfSection: boolean
  /** teaches this very subject somewhere */
  sameSubject: boolean
  /** teaches this very subject to this very section (a co-teacher of the class) */
  coTeacher: boolean
  /** periods this teacher already has on that date (own classes + substitutions) */
  dayLoad: number
  /** the leave-taker named this teacher in her letter */
  proposed: boolean
  /** periods this teacher once took for the requester (so the requester may ask them back), and the other way round */
  covered: { forMe: number; byMe: number }
  weeklyLoad: number
  substitutionsThatWeek: number
}

/** teachers who are completely free for the whole class (timetable, unavailability, leave and other substitutions) */
export function freeFor(ctx: Ctx, slot: LeaveSlot, o: { requesterId: string; proposed?: string[]; ignoreSubId?: number }): Candidate[] {
  const proposed = new Set(o.proposed ?? [])
  const subjectsTeacher = new Set(ctx.teaching.filter(t => { const off = ctx.offerings.find(x => x.id === t.sectionSubjectId); return off?.subjectId === slot.subjectId }).map(t => t.facultyId))
  const sectionTeachers = new Set(ctx.teaching.filter(t => ctx.offerings.find(x => x.id === t.sectionSubjectId)?.sectionId === slot.sectionId).map(t => t.facultyId))
  const coTeachers = new Set(ctx.teaching.filter(t => { const off = ctx.offerings.find(x => x.id === t.sectionSubjectId); return off?.sectionId === slot.sectionId && off.subjectId === slot.subjectId }).map(t => t.facultyId))
  const len = slot.endPeriod - slot.startPeriod + 1
  const weekStart = Date.parse(slot.date + 'T00:00:00Z') - ((new Date(slot.date + 'T00:00:00Z').getUTCDay() + 6) % 7) * 86_400_000
  const inWeek = (d: string) => { const t = Date.parse(d + 'T00:00:00Z'); return t >= weekStart && t < weekStart + 7 * 86_400_000 }
  const load = ctx.load
  const out: Candidate[] = []
  for (const f of ctx.faculty) {
    if (f.id === o.requesterId) continue
    if (onLeave(ctx, f.id, slot.date)) continue
    let busy = false
    for (let p = slot.startPeriod; p <= slot.endPeriod && !busy; p++) {
      if (ctx.unavailable.has(`${f.id}|${slot.day}|${p}`)) busy = true
      if (ctx.busy.has(`${f.id}|${slot.day}|${p}`)) busy = true
    }
    if (busy) continue
    const thatDay = ctx.subs.filter(s => s.id !== o.ignoreSubId && s.substituteFacultyId === f.id && s.date === slot.date)
    if (thatDay.some(s => overlaps(s.startPeriod, s.endPeriod, slot.startPeriod, slot.endPeriod))) continue
    // the daily limit counts the teacher's own classes of that weekday and the substitutions she already has that date
    const dayLoad = (ctx.dayLoad.get(`${f.id}|${slot.day}`) ?? 0) + thatDay.reduce((n, s) => n + s.endPeriod - s.startPeriod + 1, 0)
    if (f.maxDailyPeriods > 0 && dayLoad + len > f.maxDailyPeriods) continue
    out.push({
      facultyId: f.id, name: f.name, designation: f.designation ?? null,
      staffOfSection: sectionTeachers.has(f.id), sameSubject: subjectsTeacher.has(f.id), coTeacher: coTeachers.has(f.id), dayLoad, proposed: proposed.has(f.id),
      covered: coverageBetween(ctx, o.requesterId, f.id),
      weeklyLoad: load.get(f.id) ?? 0,
      substitutionsThatWeek: ctx.subs.filter(s => s.substituteFacultyId === f.id && inWeek(s.date)).reduce((n, s) => n + s.endPeriod - s.startPeriod + 1, 0),
    })
  }
  const rank = (c: Candidate) => (c.proposed ? 0 : 4) + (c.staffOfSection ? 0 : 2) + (c.sameSubject ? 0 : 1)
  return out.sort((a, b) => rank(a) - rank(b) || a.substitutionsThatWeek - b.substitutionsThatWeek || a.weeklyLoad - b.weeklyLoad || compareNames(a.name, b.name))
}

/** periods `other` took in place of `me` (forMe) and periods `me` took in place of `other` (byMe) */
export function coverageBetween(ctx: Ctx, me: string, other: string) {
  const len = (s: Substitution) => s.endPeriod - s.startPeriod + 1
  return {
    forMe: ctx.subs.filter(s => s.originalFacultyId === me && s.substituteFacultyId === other).reduce((n, s) => n + len(s), 0),
    byMe: ctx.subs.filter(s => s.originalFacultyId === other && s.substituteFacultyId === me).reduce((n, s) => n + len(s), 0),
  }
}

/** the figures shown on a teacher's Leave tab and dashboard */
export function summaryFor(ctx: Ctx, facultyId: string, today = todayIst()) {
  const name = (id: string) => ctx.faculty.find(f => f.id === id)?.name ?? id
  const len = (s: { startPeriod: number; endPeriod: number }) => s.endPeriod - s.startPeriod + 1
  const days = new Set(ctx.config.workingDays)
  const mine = ctx.leaves.filter(l => l.facultyId === facultyId && l.status === 'APPROVED')
  const leaveDays = mine.reduce((n, l) => n + datesBetween(l.fromDate, l.toDate).filter(d => days.has(dayOf(d))).length, 0)
  const covered = ctx.subs.filter(s => s.substituteFacultyId === facultyId)
  const byPerson = (rows: Substitution[], key: 'originalFacultyId' | 'substituteFacultyId') => {
    const m = new Map<string, { facultyId: string; name: string; periods: number; dates: Set<string> }>()
    for (const s of rows) {
      const id = s[key]; const r = m.get(id) ?? { facultyId: id, name: name(id), periods: 0, dates: new Set<string>() }
      r.periods += len(s); r.dates.add(s.date); m.set(id, r)
    }
    return [...m.values()].map(r => ({ facultyId: r.facultyId, name: r.name, periods: r.periods, dates: [...r.dates].sort() })).sort((a, b) => b.periods - a.periods)
  }
  const label = (s: Substitution) => ({
    id: s.id, date: s.date, day: s.day, startPeriod: s.startPeriod, endPeriod: s.endPeriod, sectionId: s.sectionId, blockType: s.blockType,
    subject: ctx.subjects.find(x => x.id === s.subjectId)?.name ?? s.subjectId, inPlaceOf: s.originalFacultyId, inPlaceOfName: name(s.originalFacultyId),
    substituteId: s.substituteFacultyId, substituteName: name(s.substituteFacultyId), auto: !!s.auto,
  })
  return {
    leaves: { requests: mine.length, days: leaveDays, periodsMissed: mine.flatMap(l => l.slots).filter(s => s.date <= today).reduce((n, s) => n + len(s), 0) },
    covering: { periods: covered.reduce((n, s) => n + len(s), 0), forPeople: byPerson(covered, 'originalFacultyId') },
    coveredForMe: byPerson(ctx.subs.filter(s => s.originalFacultyId === facultyId), 'substituteFacultyId'),
    upcomingDuties: covered.filter(s => s.date >= today).sort((a, b) => a.date.localeCompare(b.date) || a.startPeriod - b.startPeriod).map(label),
    myClassesTaken: ctx.subs.filter(s => s.originalFacultyId === facultyId && s.date >= today).sort((a, b) => a.date.localeCompare(b.date) || a.startPeriod - b.startPeriod).map(label),
    pendingForHod: ctx.leaves.filter(l => l.status === 'PENDING').length,
  }
}

export function coverageOf(ctx: Ctx, leave: LeaveRequest) {
  const subs = ctx.subs.filter(s => s.leaveId === leave.id)
  const covered = new Set(subs.map(s => s.slotKey))
  return { total: leave.slots.length, covered: leave.slots.filter(s => covered.has(s.key)).length }
}

/** the formal letter that is sent when the teacher does not write her own */
export function defaultLetter(f: Faculty, from: string, to: string, reason: string): string {
  const fmt = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' })
  const range = from === to ? `on ${fmt(from)}` : `from ${fmt(from)} to ${fmt(to)}`
  return `To\nThe Head of the Department,\nDepartment of Artificial Intelligence and Data Science,\nPanimalar Engineering College, Chennai.\n\nRespected Madam / Sir,\n\nSubject: Request for leave ${range}\n\nI kindly request you to grant me leave ${range}${reason ? ` because ${reason.replace(/^because\s+/i, '').replace(/[.\s]+$/, '')}` : ''}. The classes I would take in this period are listed below, together with the faculty members who are free at those times and are willing to take them in my place. I request you to arrange the substitution.\n\nThanking you,\n\nYours faithfully,\n${f.name}\n${f.designation ?? 'Faculty'}, AI & DS`
}

/** For the HOD's Reports tab: how many periods each teacher did not attend because of approved leave */
export function absenceReport(ctx: Ctx, today = todayIst()) {
  const len = (s: { startPeriod: number; endPeriod: number }) => s.endPeriod - s.startPeriod + 1
  const days = new Set(ctx.config.workingDays)
  const covered = (l: LeaveRequest) => new Set(ctx.subs.filter(s => s.leaveId === l.id).map(s => s.slotKey))
  const byTeacher = new Map<string, LeaveRequest[]>()
  for (const l of ctx.leaves.filter(x => x.status === 'APPROVED')) byTeacher.set(l.facultyId, [...(byTeacher.get(l.facultyId) ?? []), l])
  const rows = [...byTeacher.entries()].map(([facultyId, ls]) => {
    const f = ctx.faculty.find(x => x.id === facultyId)
    const leaves = ls.sort((a, b) => b.fromDate.localeCompare(a.fromDate)).map(l => {
      const cov = covered(l)
      const past = l.slots.filter(s => s.date <= today)
      return {
        id: l.id, fromDate: l.fromDate, toDate: l.toDate, reason: l.reason,
        days: datesBetween(l.fromDate, l.toDate).filter(d => days.has(dayOf(d))).length,
        periodsMissed: past.reduce((n, s) => n + len(s), 0),
        periodsUpcoming: l.slots.filter(s => s.date > today).reduce((n, s) => n + len(s), 0),
        notCovered: past.filter(s => !cov.has(s.key)).reduce((n, s) => n + len(s), 0),
      }
    })
    return {
      facultyId, name: f?.name ?? facultyId, designation: f?.designation ?? null,
      leaveRequests: leaves.length, leaveDays: leaves.reduce((n, l) => n + l.days, 0),
      periodsMissed: leaves.reduce((n, l) => n + l.periodsMissed, 0), periodsUpcoming: leaves.reduce((n, l) => n + l.periodsUpcoming, 0),
      notCovered: leaves.reduce((n, l) => n + l.notCovered, 0),
      weeklyPeriods: ctx.load.get(facultyId) ?? 0, leaves,
    }
  }).sort((a, b) => b.periodsMissed - a.periodsMissed || b.leaveDays - a.leaveDays || compareNames(a.name, b.name))
  return { asOf: today, totals: { teachers: rows.length, periodsMissed: rows.reduce((n, r) => n + r.periodsMissed, 0), periodsUpcoming: rows.reduce((n, r) => n + r.periodsUpcoming, 0), notCovered: rows.reduce((n, r) => n + r.notCovered, 0) }, rows }
}

/* ───────────── the printable substitution sheet of one day ───────────── */

export interface SheetRow {
  startPeriod: number
  endPeriod: number
  sectionId: string
  year: string | null
  semester: string | null
  subjectCode: string
  subjectName: string
  blockType: 'THEORY' | 'LAB'
  labId: string | null
  absentId: string
  absentName: string
  substituteId: string | null
  substituteName: string | null
}

/** Every substitution of a day (neighbouring periods of the same class joined) and every class of a teacher on leave that still has nobody. */
export function substitutionSheet(ctx: Ctx, date: string): { date: string; covered: SheetRow[]; uncovered: SheetRow[]; teachersOnLeave: number } {
  const nameOf = (id: string) => ctx.faculty.find(f => f.id === id)?.name ?? id
  const base = (o: { startPeriod: number; endPeriod: number; sectionId: string; subjectId: string; blockType: 'THEORY' | 'LAB'; labId?: string | null; absentId: string; substituteId: string | null }): SheetRow => {
    const sec = ctx.sections.find(s => s.id === o.sectionId), sub = ctx.subjects.find(s => s.id === o.subjectId)
    return {
      startPeriod: o.startPeriod, endPeriod: o.endPeriod, sectionId: o.sectionId, year: sec?.year ?? null, semester: sec?.semester ?? null,
      subjectCode: sub?.code ?? o.subjectId, subjectName: sub?.name ?? o.subjectId, blockType: o.blockType, labId: o.labId ?? null,
      absentId: o.absentId, absentName: nameOf(o.absentId), substituteId: o.substituteId, substituteName: o.substituteId ? nameOf(o.substituteId) : null,
    }
  }
  const merge = (rows: SheetRow[]): SheetRow[] => {
    const sorted = [...rows].sort((a, b) => a.sectionId.localeCompare(b.sectionId, undefined, { numeric: true }) || a.subjectCode.localeCompare(b.subjectCode) || a.startPeriod - b.startPeriod)
    const out: SheetRow[] = []
    for (const r of sorted) {
      const p = out[out.length - 1]
      if (p && p.sectionId === r.sectionId && p.subjectCode === r.subjectCode && p.blockType === r.blockType && p.absentId === r.absentId && p.substituteId === r.substituteId && r.startPeriod <= p.endPeriod + 1) { p.endPeriod = Math.max(p.endPeriod, r.endPeriod); continue }
      out.push({ ...r })
    }
    return out.sort((a, b) => a.startPeriod - b.startPeriod || a.sectionId.localeCompare(b.sectionId, undefined, { numeric: true }))
  }
  const covered = merge(ctx.subs.filter(s => s.date === date).map(s => {
    const slot = ctx.leaves.find(l => l.id === s.leaveId)?.slots.find(k => k.key === s.slotKey)
    return base({ startPeriod: s.startPeriod, endPeriod: s.endPeriod, sectionId: s.sectionId, subjectId: s.subjectId, blockType: s.blockType, labId: slot?.labId ?? null, absentId: s.originalFacultyId, substituteId: s.substituteFacultyId })
  }))
  const open: SheetRow[] = []
  const onLeave = new Set<string>()
  for (const l of ctx.leaves.filter(x => (x.status === 'APPROVED' || x.status === 'PENDING') && x.fromDate <= date && date <= x.toDate)) {
    onLeave.add(l.facultyId)
    for (const k of l.slots.filter(x => x.date === date)) {
      if (ctx.subs.some(s => s.leaveId === l.id && s.slotKey === k.key)) continue
      open.push(base({ startPeriod: k.startPeriod, endPeriod: k.endPeriod, sectionId: k.sectionId, subjectId: k.subjectId, blockType: k.blockType, labId: k.labId ?? null, absentId: l.facultyId, substituteId: null }))
    }
  }
  return { date, covered, uncovered: merge(open), teachersOnLeave: onLeave.size }
}

/* ───────────── notices (shared by the routes and the automatic substitution) ───────────── */

export async function hodOf(): Promise<string | null> { return (await listFaculty()).find(f => f.role === 'HOD')?.id ?? null }

/** best-effort notices: the in-app message always, the email when the person has one. A failure never undoes the change. */
export async function tell(fromId: string | null, toId: string, subject: string, text: string, mail = true) {
  try { if (fromId && fromId !== toId) await addMessage(fromId, toId, text.length > 5000 ? text.slice(0, 4997) + '…' : text) } catch (e) { console.warn('[leave] message failed:', (e as Error).message) }
  if (!mail) return
  try { const f = await getFaculty(toId); if (f?.email) await sendMail({ to: f.email, subject, text: `${text}\n\n— SCEDULAR` }) } catch (e) { console.warn('[leave] mail failed:', (e as Error).message) }
}

export const fmtDate = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric', weekday: 'short' })
export const periodsText = (s: { startPeriod: number; endPeriod: number }) => (s.startPeriod === s.endPeriod ? `P${s.startPeriod}` : `P${s.startPeriod}-${s.endPeriod}`)

/** the leave score: working days of approved leave each teacher has (the same figure as on the Leave tab) */
export function leaveScores(ctx: Ctx): Map<string, number> {
  const days = new Set(ctx.config.workingDays)
  const m = new Map<string, number>()
  for (const l of ctx.leaves) if (l.status === 'APPROVED') m.set(l.facultyId, (m.get(l.facultyId) ?? 0) + datesBetween(l.fromDate, l.toDate).filter(d => days.has(dayOf(d))).length)
  return m
}

/* ───────────── dashboard alerts ───────────── */

export interface AlertItem {
  key: string; startPeriod: number; endPeriod: number; sectionId: string; subject: string; blockType: 'THEORY' | 'LAB'
  /** COVERED: someone takes it; OPEN: still nobody; MISSED: it began without a substitute */
  state: 'COVERED' | 'OPEN' | 'MISSED'
  substituteName: string | null; auto: boolean
  /** for a substitute's own card: whose class it is */
  inPlaceOfName: string | null
}
export interface LeaveAlert {
  /** LEAVE: the HOD's card of a teacher's leave; MY_LEAVE: the teacher's own leave; COVER: classes the viewer takes for others */
  kind: 'LEAVE' | 'MY_LEAVE' | 'COVER'
  leaveId: number
  facultyId: string
  facultyName: string
  /** the leave day the card is about */
  date: string
  when: 'TODAY' | 'TOMORROW' | 'LATER'
  /** the morning of that day, until its last class is over */
  highlight: boolean
  status: LeaveStatus
  fromDate: string
  toDate: string
  classes: number
  covered: number
  open: number
  missed: number
  /** the 10:00 run of that day: NEEDS_APPROVAL (pending leave), SCHEDULED (still to come), DONE (ranAt), NONE (no classes) */
  auto: { time: string; state: 'NEEDS_APPROVAL' | 'SCHEDULED' | 'DONE' | 'NONE'; ranAt: string | null; assigned: number; nobody: number }
  items: AlertItem[]
}

/**
 * The cards on a dashboard. A leave shows from 00:00 of the day before its first day (or at once when it is asked for later)
 * until its last day is over, about its next working day; on that day the card is highlighted until the last class has ended.
 * The HOD sees every open leave; a teacher sees her own leave and the classes she takes for someone else, in the same windows.
 */
export function leaveAlerts(ctx: Ctx, viewer: { id: string; hod: boolean }, at: Date = now()): LeaveAlert[] {
  const today = todayIst(at), tomorrow = addDays(today, 1)
  const working = new Set(ctx.config.workingDays)
  const name = (id: string) => ctx.faculty.find(f => f.id === id)?.name ?? id
  const subject = (id: string) => { const x = ctx.subjects.find(y => y.id === id); return x ? (x.shortName || x.name) : id }
  const when = (d: string): LeaveAlert['when'] => (d === today ? 'TODAY' : d === tomorrow ? 'TOMORROW' : 'LATER')
  const lastEnd = (slots: { date: string; startPeriod: number; endPeriod: number }[]) => slots.reduce<number | null>((m, s) => { const e = slotTimes(ctx.config, s).end; return e === null ? m : Math.max(m ?? 0, e) }, null)
  const out: LeaveAlert[] = []

  for (const l of ctx.leaves) {
    if (l.status !== 'PENDING' && l.status !== 'APPROVED') continue
    const mine = l.facultyId === viewer.id
    if (!viewer.hod && !mine) continue
    if (today > l.toDate || today < addDays(l.fromDate, -1)) continue
    // the next working day of the leave (a leave over a weekend is about the Monday)
    const date = datesBetween(today > l.fromDate ? today : l.fromDate, l.toDate).find(d => working.has(dayOf(d)))
    if (!date) continue
    const subs = ctx.subs.filter(s => s.leaveId === l.id)
    const daySlots = l.slots.filter(s => s.date === date).sort((a, b) => a.startPeriod - b.startPeriod || a.sectionId.localeCompare(b.sectionId, undefined, { numeric: true }))
    const items: AlertItem[] = daySlots.map(s => {
      const sub = subs.find(x => x.slotKey === s.key)
      return {
        key: s.key, startPeriod: s.startPeriod, endPeriod: s.endPeriod, sectionId: s.sectionId, subject: subject(s.subjectId), blockType: s.blockType,
        state: sub ? 'COVERED' : hasStarted(ctx.config, s, at) ? 'MISSED' : 'OPEN',
        substituteName: sub ? name(sub.substituteFacultyId) : null, auto: !!sub?.auto, inPlaceOfName: null,
      }
    })
    const end = lastEnd(daySlots)
    const run = l.autoRuns?.find(r => r.date === date)
    out.push({
      kind: mine ? 'MY_LEAVE' : 'LEAVE', leaveId: l.id, facultyId: l.facultyId, facultyName: name(l.facultyId),
      date, when: when(date), highlight: date === today && daySlots.length > 0 && (end === null || at.getTime() < end),
      status: l.status, fromDate: l.fromDate, toDate: l.toDate,
      classes: items.length, covered: items.filter(i => i.state === 'COVERED').length, open: items.filter(i => i.state === 'OPEN').length, missed: items.filter(i => i.state === 'MISSED').length,
      auto: {
        time: AUTO_SUB_TIME,
        state: items.length === 0 ? 'NONE' : l.status === 'PENDING' ? 'NEEDS_APPROVAL' : run ? 'DONE' : 'SCHEDULED',
        ranAt: run?.at ?? null, assigned: run?.assigned.length ?? 0, nobody: run?.nobody.length ?? 0,
      },
      items,
    })
  }

  // the classes the viewer takes for others: from 00:00 of the day before until that day is over
  const mineToCover = ctx.subs.filter(s => s.substituteFacultyId === viewer.id && (s.date === today || s.date === tomorrow))
  for (const date of [...new Set(mineToCover.map(s => s.date))].sort()) {
    const rows = mineToCover.filter(s => s.date === date).sort((a, b) => a.startPeriod - b.startPeriod)
    const end = lastEnd(rows)
    const first = ctx.leaves.find(l => l.id === rows[0].leaveId)
    out.push({
      kind: 'COVER', leaveId: rows[0].leaveId, facultyId: rows[0].originalFacultyId, facultyName: name(rows[0].originalFacultyId),
      date, when: when(date), highlight: date === today && (end === null || at.getTime() < end),
      status: first?.status ?? 'APPROVED', fromDate: date, toDate: date,
      classes: rows.length, covered: rows.length, open: 0, missed: 0,
      auto: { time: AUTO_SUB_TIME, state: 'NONE', ranAt: null, assigned: 0, nobody: 0 },
      items: rows.map(s => ({ key: s.slotKey, startPeriod: s.startPeriod, endPeriod: s.endPeriod, sectionId: s.sectionId, subject: subject(s.subjectId), blockType: s.blockType, state: 'COVERED' as const, substituteName: name(s.substituteFacultyId), auto: !!s.auto, inPlaceOfName: name(s.originalFacultyId) })),
    })
  }
  const order = { TODAY: 0, TOMORROW: 1, LATER: 2 }
  return out.sort((a, b) => Number(b.highlight) - Number(a.highlight) || order[a.when] - order[b.when] || a.date.localeCompare(b.date) || (a.kind === 'LEAVE' ? 1 : 0) - (b.kind === 'LEAVE' ? 1 : 0) || compareNames(a.facultyName, b.facultyName))
}
