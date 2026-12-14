import type { Faculty, FixedSlot, ScheduleConfig } from '../types.js'

/**
 * Fixed periods belong to a TEACHER: someone who also teaches in another department (e.g. Skills for Career Building in every
 * Semester III section) is free here only in the periods the HOD ticks on the Teachers page. Every class of that teacher, in
 * every semester, may be placed only inside those slots. No list = any time. A list may also carry a weekly maximum for this
 * department (default: the teacher's normal weekly limit).
 * Older data may still have `fixedSlots` on subjects; nothing reads it any more.
 */
export const fixedSlotKey = (day: string, period: number) => `${day}:${period}`

type WithFixed = Pick<Faculty, 'fixedSlots' | 'fixedMaxWeekly'> & Partial<Pick<Faculty, 'maxWeeklyPeriods'>>

/** the teacher's fixed periods, or null when they can be placed any time */
export function teacherFixedSlots(f: WithFixed | undefined | null): FixedSlot[] | null {
  return f?.fixedSlots?.length ? f.fixedSlots : null
}

/** the weekly maximum set with the fixed periods, or null (none set, or no fixed periods) */
export function fixedWeeklyMax(f: WithFixed | undefined | null): number | null {
  return teacherFixedSlots(f) && f?.fixedMaxWeekly && f.fixedMaxWeekly > 0 ? f.fixedMaxWeekly : null
}

/**
 * A teacher's weekly cap for assignment checks: the department cap, lowered by
 * the teacher's own weekly limit and by the fixed-periods maximum when there is
 * one. The solver already enforces `maxWeeklyPeriods` per teacher, so every
 * screen must use the same number or it can hand out a load the solver cannot
 * place.
 */
export function teacherWeeklyCap(f: WithFixed | undefined | null, cap: number): number {
  const personal = Number(f?.maxWeeklyPeriods)
  const own = fixedWeeklyMax(f)
  return Math.min(cap, Number.isFinite(personal) && personal > 0 ? personal : cap, own ?? Infinity)
}

/**
 * The slots a solver unit may use, from its teachers: the intersection of the lists of those who have fixed periods (a teacher
 * without a list fits anywhere). undefined = any time; [] = no common slot (pre-validation reports it). The same array is
 * returned for the same set of teachers, so the solver's per-list cache stays small.
 */
export function makeUnitSlots(faculty: Map<string, WithFixed>) {
  const cache = new Map<string, string[] | undefined>()
  return (facultyIds: string[]): string[] | undefined => {
    const lists = [...new Set(facultyIds)].sort().flatMap(id => { const s = teacherFixedSlots(faculty.get(id)); return s ? [{ id, s }] : [] })
    if (!lists.length) return undefined
    const key = lists.map(l => l.id).join('|')
    if (cache.has(key)) return cache.get(key)
    let keys = lists[0].s.map(x => fixedSlotKey(x.day, x.period))
    for (const l of lists.slice(1)) { const other = new Set(l.s.map(x => fixedSlotKey(x.day, x.period))); keys = keys.filter(k => other.has(k)) }
    keys = [...new Set(keys)]
    cache.set(key, keys)
    return keys
  }
}

/** Unique, schedulable slots in week order (days as configured, then period). `invalid` lists slots that are not teaching periods. */
export function normaliseFixedSlots(slots: FixedSlot[], config: ScheduleConfig): { slots: FixedSlot[]; invalid: FixedSlot[] } {
  const teaching = new Set(config.periods.filter(p => p.schedulable).map(p => p.index))
  const dayOrder = new Map(config.workingDays.map((d, i) => [d, i]))
  const seen = new Set<string>()
  const ok: FixedSlot[] = [], invalid: FixedSlot[] = []
  for (const s of slots) {
    const key = fixedSlotKey(s.day, s.period)
    if (seen.has(key)) continue
    seen.add(key)
    if (dayOrder.has(s.day) && teaching.has(s.period)) ok.push({ day: s.day, period: s.period })
    else invalid.push(s)
  }
  ok.sort((a, b) => dayOrder.get(a.day)! - dayOrder.get(b.day)! || a.period - b.period)
  return { slots: ok, invalid }
}

/** "MON 7, MON 8, THU 2" */
export const describeFixedSlots = (slots: FixedSlot[]) => slots.map(s => `${s.day} ${s.period}`).join(', ')
