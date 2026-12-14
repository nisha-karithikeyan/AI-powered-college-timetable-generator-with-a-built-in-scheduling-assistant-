import type { ScheduleConfig } from '../types.js'

/**
 * The days a semester actually runs on.
 *
 * `config.workingDays` is the department week (MON–FRI by default). A semester may be narrower — for example the final
 * project semester (VIII) has classes only on Mon + Tue. `config.semesterDays` stores that choice; a missing entry or an
 * empty list means "use the department week". Days that are no longer department working days are ignored.
 */
export function semesterDays(config: ScheduleConfig, semester: string | null | undefined): string[] {
  const custom = semester ? config.semesterDays?.[semester] : undefined
  if (!custom || custom.length === 0) return config.workingDays
  const working = new Set(config.workingDays)
  const days = custom.filter(d => working.has(d))
  return days.length ? days : config.workingDays
}

/** True when the semester runs on fewer days than the department week. */
export function hasRestrictedDays(config: ScheduleConfig, semester: string | null | undefined): boolean {
  const days = semesterDays(config, semester)
  return days.length < config.workingDays.length
}

/**
 * Every `DAY:period` a class of this semester may use, or `undefined` when the semester has no restriction.
 * The returned list is the intersection the solver needs; it is intentionally independent of teachers (their fixed
 * periods are intersected on top of it in `solver/expand.ts`).
 */
export function semesterDaySlots(config: ScheduleConfig, semester: string | null | undefined): string[] | undefined {
  if (!hasRestrictedDays(config, semester)) return undefined
  const periods = config.periods.filter(p => p.schedulable).map(p => p.index)
  return semesterDays(config, semester).flatMap(d => periods.map(p => `${d}:${p}`))
}
