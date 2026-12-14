/**
 * Automatic substitution.
 *
 * From 10:00 India time on each day of an APPROVED leave, every class of that day that has no substitute yet and has not begun is
 * given one, chosen with the same rules as the HOD's free list (free in that exact period, not on leave, not unavailable, not
 * already substituting then, within the daily limit). A substitute the HOD chose is never replaced; a class that has already begun
 * is listed as missed. The run happens once per leave per day (recorded on the leave), so a restart or a second request does
 * nothing new, and a substitute the HOD removes afterwards is not put back.
 *
 * There is no cron on Vercel: the run is started by the first leave/dashboard request after 10:00 (see `autoSubstituteMiddleware`),
 * and by a timer on a long-running server (`startAutoSubstituteTimer`). Runs are queued one after the other in this process.
 *
 * Choice for each class: 1) a teacher who teaches the same subject to that section, 2) a teacher of that section, 3) anyone free.
 * Inside each group the teacher with more leave taken goes first (the leave score), then fewer substitutions that week, then the
 * lower weekly load, then the name. Classes are filled in time order, so nobody is booked for two classes at once.
 */
import type { NextFunction, Request, Response } from 'express'
import { saveLocalDb } from '../db/localDb.js'
import { storageMode } from '../db/storage.js'
import type { LeaveRequest, LeaveSlot, Substitution } from '../types.js'
import { compareNames } from '../utils/names.js'
import {
  AUTO_SUB_TIME, buildSlots, fmtDate, freeFor, hasStarted, hodOf, istMinutes, leaveScores, leaveTables, loadCtx, now, periodsText, tell, todayIst,
  type Candidate, type Ctx,
} from './service.js'

export type AutoGroup = 'SAME_SUBJECT' | 'SECTION' | 'ANY'
export interface AutoSlotInfo {
  key: string; date: string; startPeriod: number; endPeriod: number; sectionId: string; subjectId: string; subjectName: string; blockType: 'THEORY' | 'LAB'
}
export interface AutoPick extends AutoSlotInfo { substituteId: string; substituteName: string; group: AutoGroup }
export interface AutoOutcome {
  leaveId: number
  facultyId: string
  facultyName: string
  assigned: AutoPick[]
  /** classes for which nobody was free */
  nobody: AutoSlotInfo[]
  /** classes that had already begun without a substitute */
  missed: AutoSlotInfo[]
  /** classes that are no longer on the timetable (it was generated again); their substitutes were released */
  dropped: AutoSlotInfo[]
  /** classes that already had a substitute (left as they were) */
  alreadyCovered: number
}

const [AUTO_H, AUTO_M] = AUTO_SUB_TIME.split(':').map(Number)
const AUTO_MINUTES = AUTO_H * 60 + AUTO_M
const len = (s: { startPeriod: number; endPeriod: number }) => s.endPeriod - s.startPeriod + 1

/** the free teachers of a class in the order the automatic substitution tries them */
export function rankForAuto(ctx: Ctx, slot: LeaveSlot, requesterId: string, scores: Map<string, number>): (Candidate & { group: AutoGroup; leaveScore: number })[] {
  // someone whose own leave for that day is still waiting for approval may well be away: not chosen automatically
  const maybeAway = new Set(ctx.leaves.filter(l => l.status === 'PENDING' && l.fromDate <= slot.date && slot.date <= l.toDate).map(l => l.facultyId))
  // the HOD is never sent automatically; she can still pick herself by hand
  const hods = new Set(ctx.faculty.filter(f => f.role === 'HOD').map(f => f.id))
  const group = (c: Candidate): AutoGroup => (c.coTeacher ? 'SAME_SUBJECT' : c.staffOfSection ? 'SECTION' : 'ANY')
  const g = { SAME_SUBJECT: 0, SECTION: 1, ANY: 2 }
  return freeFor(ctx, slot, { requesterId })
    .filter(c => !maybeAway.has(c.facultyId) && !hods.has(c.facultyId))
    .map(c => ({ ...c, group: group(c), leaveScore: scores.get(c.facultyId) ?? 0 }))
    .sort((a, b) => g[a.group] - g[b.group] || b.leaveScore - a.leaveScore || a.substitutionsThatWeek - b.substitutionsThatWeek || a.weeklyLoad - b.weeklyLoad || compareNames(a.name, b.name))
}

const sameClass = (a: LeaveSlot, b: LeaveSlot) => a.key === b.key && a.endPeriod === b.endPeriod && a.subjectId === b.subjectId && a.blockType === b.blockType

/**
 * Brings the classes of a leave from `from` onwards in line with the current timetable (it may have been generated again):
 * classes that are gone are dropped together with their substitutes, new ones are added. Earlier days stay as they were.
 */
function syncSlots(ctx: Ctx, leave: LeaveRequest, from: string): { dropped: LeaveSlot[]; released: Substitution[] } {
  if (ctx.runId === null) return { dropped: [], released: [] }        // no timetable at all: keep what the leave says
  const start = from > leave.fromDate ? from : leave.fromDate
  if (start > leave.toDate) return { dropped: [], released: [] }
  const fresh = buildSlots(ctx, leave.facultyId, start, leave.toDate)
  const old = leave.slots.filter(s => s.date >= start)
  const dropped = old.filter(s => !fresh.some(f => sameClass(f, s)))
  if (dropped.length === 0 && fresh.length === old.length) return { dropped: [], released: [] }
  const gone = new Set(dropped.map(s => s.key))
  const t = leaveTables()
  const released = t.substitutions.filter(s => s.leaveId === leave.id && gone.has(s.slotKey))
  if (released.length) {
    const ids = new Set(released.map(s => s.id))
    for (let i = t.substitutions.length - 1; i >= 0; i--) if (ids.has(t.substitutions[i].id)) t.substitutions.splice(i, 1)
  }
  leave.slots = [...leave.slots.filter(s => s.date < start), ...fresh]
  return { dropped, released }
}

interface FillOptions {
  /** only classes on these dates (the 10:00 run: today); otherwise every class from today on */
  dates: Set<string> | null
  at: Date
  byId: string
  /** write a run record for these dates (the 10:00 run) */
  record: boolean
}

/** The decisions and the writes, with no waiting in between (so nothing else can change the data half-way). */
function fill(ctx: Ctx, leaves: LeaveRequest[], o: FillOptions): { outcomes: AutoOutcome[]; released: { leave: LeaveRequest; sub: Substitution }[] } {
  const t = leaveTables()
  ctx.leaves = t.leaveRequests
  ctx.subs = t.substitutions                 // the live array: every pick below is seen by the next freeFor (no double booking)
  const today = todayIst(o.at)
  const scores = leaveScores(ctx)
  const name = (id: string) => ctx.faculty.find(f => f.id === id)?.name ?? id
  const subjectName = (id: string) => ctx.subjects.find(x => x.id === id)?.name ?? id
  const info = (s: LeaveSlot): AutoSlotInfo => ({ key: s.key, date: s.date, startPeriod: s.startPeriod, endPeriod: s.endPeriod, sectionId: s.sectionId, subjectId: s.subjectId, subjectName: subjectName(s.subjectId), blockType: s.blockType })
  const outcomes = new Map<number, AutoOutcome>()
  const released: { leave: LeaveRequest; sub: Substitution }[] = []
  const work: { leave: LeaveRequest; slot: LeaveSlot }[] = []

  for (const leave of leaves) {
    const out: AutoOutcome = { leaveId: leave.id, facultyId: leave.facultyId, facultyName: name(leave.facultyId), assigned: [], nobody: [], missed: [], dropped: [], alreadyCovered: 0 }
    outcomes.set(leave.id, out)
    const sync = syncSlots(ctx, leave, today)
    out.dropped = sync.dropped.filter(s => !o.dates || o.dates.has(s.date)).map(info)
    for (const sub of sync.released) released.push({ leave, sub })
    for (const slot of leave.slots) {
      if (slot.date < today || (o.dates && !o.dates.has(slot.date))) continue
      if (t.substitutions.some(s => s.leaveId === leave.id && s.slotKey === slot.key)) { out.alreadyCovered += 1; continue }
      if (hasStarted(ctx.config, slot, o.at)) { out.missed.push(info(slot)); continue }
      work.push({ leave, slot })
    }
  }

  // every open class of every leave in time order (two leaves of the same day compete fairly for the same free teacher)
  work.sort((a, b) => a.slot.date.localeCompare(b.slot.date) || a.slot.startPeriod - b.slot.startPeriod || len(b.slot) - len(a.slot) || a.leave.id - b.leave.id)
  const stamp = o.at.toISOString()
  for (const { leave, slot } of work) {
    const out = outcomes.get(leave.id)!
    const best = rankForAuto(ctx, slot, leave.facultyId, scores)[0]
    if (!best) { out.nobody.push(info(slot)); continue }
    const sub: Substitution = {
      id: t.nextSubstitutionId, leaveId: leave.id, slotKey: slot.key, date: slot.date, day: slot.day, startPeriod: slot.startPeriod, endPeriod: slot.endPeriod,
      sectionId: slot.sectionId, subjectId: slot.subjectId, blockType: slot.blockType, originalFacultyId: leave.facultyId, substituteFacultyId: best.facultyId,
      assignedBy: o.byId, assignedAt: stamp, auto: true,
    }
    t.nextSubstitutionId += 1
    t.substitutions.push(sub)
    out.assigned.push({ ...info(slot), substituteId: best.facultyId, substituteName: best.name, group: best.group })
  }

  if (o.record && o.dates) {
    for (const leave of leaves) {
      const out = outcomes.get(leave.id)!
      for (const date of o.dates) {
        const runs = (leave.autoRuns ??= [])
        if (runs.some(r => r.date === date)) continue
        runs.push({ date, at: stamp, assigned: out.assigned.filter(x => x.date === date).map(x => x.key), nobody: out.nobody.filter(x => x.date === date).map(x => x.key), missed: out.missed.filter(x => x.date === date).map(x => x.key) })
      }
    }
  }
  saveLocalDb()
  return { outcomes: [...outcomes.values()], released }
}

/** Substitutes are told exactly as with a manual assignment (message + mail), one notice per person per leave. */
async function notify(outcomes: AutoOutcome[], released: { leave: LeaveRequest; sub: Substitution }[], fromId: string | null) {
  for (const out of outcomes) {
    const bySub = new Map<string, AutoPick[]>()
    for (const p of out.assigned) bySub.set(p.substituteId, [...(bySub.get(p.substituteId) ?? []), p])
    for (const [id, picks] of bySub) {
      const lines = picks.map(p => `${fmtDate(p.date)}, ${periodsText(p)}, section ${p.sectionId} (${p.subjectName}${p.blockType === 'LAB' ? ', lab' : ''})`)
      const text = picks.length === 1
        ? `You have a substitution class in place of ${out.facultyName} (assigned automatically): ${lines[0]}.`
        : `You have ${picks.length} substitution classes in place of ${out.facultyName} (assigned automatically): ${lines.join('; ')}.`
      await tell(fromId ?? out.facultyId, id, `Substitution class in place of ${out.facultyName}`, text)
    }
  }
  for (const { leave, sub } of released) {
    const who = outcomes.find(o => o.leaveId === leave.id)?.facultyName ?? leave.facultyId
    await tell(fromId ?? leave.facultyId, sub.substituteFacultyId, 'Substitution cancelled', `The timetable has changed: the class in place of ${who} on ${fmtDate(sub.date)}, ${periodsText(sub)}, section ${sub.sectionId} is no longer on it, so you do not need to take it.`)
  }
}

/* ───────────── one run at a time ───────────── */
let tail: Promise<unknown> = Promise.resolve()
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = tail.then(fn, fn)
  tail = run.catch(() => undefined)
  return run
}

/** approved leaves that cover `today` and have not had their run for it yet */
function dueLeaves(today: string): LeaveRequest[] {
  return leaveTables().leaveRequests.filter(l => l.status === 'APPROVED' && l.fromDate <= today && today <= l.toDate && !l.autoRuns?.some(r => r.date === today))
}

/** cheap check, no data loading: is a 10:00 run waiting? */
export function autoRunDue(at: Date = now()): boolean {
  return istMinutes(at) >= AUTO_MINUTES && dueLeaves(todayIst(at)).length > 0
}

/** The 10:00 run of today for every approved leave that has not had it yet. Safe to call any number of times. */
export function runDueAutoSubstitution(at: Date = now()): Promise<AutoOutcome[]> {
  return exclusive(async () => {
    if (istMinutes(at) < AUTO_MINUTES) return []
    const today = todayIst(at)
    if (dueLeaves(today).length === 0) return []
    const [ctx, hod] = await Promise.all([loadCtx(), hodOf()])
    const due = dueLeaves(today)                   // read again after the wait
    if (due.length === 0) return []
    const { outcomes, released } = fill(ctx, due, { dates: new Set([today]), at, byId: hod ?? 'AUTO', record: true })
    const n = outcomes.reduce((k, x) => k + x.assigned.length, 0)
    console.log(`[leave] automatic substitution ${today}: ${due.length} leave(s), ${n} class(es) assigned, ${outcomes.reduce((k, x) => k + x.nobody.length, 0)} without a free teacher`)
    await notify(outcomes, released, hod)
    return outcomes
  })
}

export class AutoAssignError extends Error { constructor(public code: string, message: string, public status = 409) { super(message) } }

/**
 * The HOD's "Auto-assign substitutes" on one leave: any time, the same rules, fills only the classes from now on that have nobody.
 * A leave still waiting for approval is approved by it (as assigning a substitute by hand does).
 */
export function autoAssignLeave(leaveId: number, byId: string, at: Date = now()): Promise<{ outcome: AutoOutcome; approved: boolean }> {
  return exclusive(async () => {
    const [ctx, hod] = await Promise.all([loadCtx(), hodOf()])
    const leave = leaveTables().leaveRequests.find(l => l.id === leaveId)
    if (!leave) throw new AutoAssignError('NOT_FOUND', 'Leave request not found.', 404)
    if (leave.status === 'REJECTED' || leave.status === 'CANCELLED') throw new AutoAssignError('CLOSED', `This leave was ${leave.status.toLowerCase()}.`)
    if (leave.toDate < todayIst(at)) throw new AutoAssignError('PAST', 'This leave is already over.')
    const approved = leave.status === 'PENDING'
    if (approved) { leave.status = 'APPROVED'; leave.decidedAt = at.toISOString() }
    const { outcomes, released } = fill(ctx, [leave], { dates: null, at, byId, record: false })
    await notify(outcomes, released, hod ?? byId)
    return { outcome: outcomes[0], approved }
  })
}

/** Starts the 10:00 run on the first leave or dashboard request after it is due. Never fails the request. */
export function autoSubstituteMiddleware(req: Request, _res: Response, next: NextFunction) {
  if (!req.path.startsWith('/leave')) return next()
  let due = false
  try { due = autoRunDue() } catch { /* the data is not loaded: nothing to do */ }
  if (!due) return next()
  runDueAutoSubstitution().catch(e => console.warn('[leave] automatic substitution failed:', (e as Error).message)).finally(() => next())
}

/**
 * A long-running server also runs it by itself, so substitutes are told at 10:00 even when nobody opens the app.
 * Not under tests or on Vercel (no long-running process there), and only with the data file: with PostgreSQL the copy in memory
 * is refreshed per request, so the request trigger above does the work.
 */
export function startAutoSubstituteTimer(everyMs = 60_000): (() => void) | null {
  if (process.env.VITEST || process.env.VERCEL || storageMode !== 'file') return null
  const tick = () => { if (autoRunDue()) runDueAutoSubstitution().catch(e => console.warn('[leave] automatic substitution failed:', (e as Error).message)) }
  const timer = setInterval(tick, everyMs)
  timer.unref?.()
  setTimeout(tick, 2_000).unref?.()
  return () => clearInterval(timer)
}
