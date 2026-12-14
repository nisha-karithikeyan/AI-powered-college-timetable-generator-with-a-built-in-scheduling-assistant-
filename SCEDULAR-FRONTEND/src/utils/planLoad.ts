/**
 * Workload arithmetic of the Auto-fill planner, kept pure (no React, no imports) so it can be tested on its own.
 *
 * A teacher's number in the planner has three parts that must never be mixed up:
 *   now        the periods she really carries (the board's load: saved assignments, counted by the backend's one rule)
 *   here       what this subject's plan row would add (sections x periods per section of THIS subject)
 *   elsewhere  what other subjects' plans, not saved yet, would add
 * after = now + here + elsewhere. "now" is shown as her load; "elsewhere" is named, so a teacher with nothing assigned is
 * never shown as carrying periods she does not have.
 */

export interface PlanRowLike { facultyId: string; n: number }
export interface PlanSubjectLike { subjectId: string; code: string; open: number; per: number; applied: boolean; rows: PlanRowLike[] }
export interface BoardSubjectLike { subjectId: string; sectionCount: number; assignedCount: number }

export interface RowLoad {
  now: number
  here: number
  elsewhere: number
  /** the other subjects' unsaved plans that make up `elsewhere` */
  elsewhereBy: { code: string; periods: number }[]
  after: number
}

/** A plan only counts while it is still waiting to be saved. */
const pending = (p: PlanSubjectLike) => !p.applied && p.open > 0

export function rowLoad(now: number, plans: PlanSubjectLike[], facultyId: string, subjectId: string): RowLoad {
  let here = 0
  const elsewhereBy: { code: string; periods: number }[] = []
  for (const p of plans) {
    if (!pending(p)) continue
    const n = p.rows.filter(r => r.facultyId === facultyId).reduce((k, r) => k + r.n, 0)
    if (n === 0) continue
    if (p.subjectId === subjectId) here += n * p.per
    else elsewhereBy.push({ code: p.code, periods: n * p.per })
  }
  const elsewhere = elsewhereBy.reduce((k, e) => k + e.periods, 0)
  return { now, here, elsewhere, elsewhereBy, after: now + here + elsewhere }
}

/** Periods planned (unsaved) for each teacher across every pending subject, optionally leaving one subject out. */
export function plannedByTeacher(plans: PlanSubjectLike[], exceptSubjectId?: string): Map<string, number> {
  const m = new Map<string, number>()
  for (const p of plans) {
    if (!pending(p) || p.subjectId === exceptSubjectId) continue
    for (const r of p.rows) m.set(r.facultyId, (m.get(r.facultyId) ?? 0) + r.n * p.per)
  }
  return m
}

/**
 * Bring the plan in line with the board after every refresh. Sections staffed since the plan was built (in this planner,
 * the Assign tab or by anyone else) are already inside the board's load, so a plan for them must stop counting:
 * a subject with no open section left is marked done and `open` always follows the board. Without this the same
 * periods were counted twice (once as saved load, once as plan).
 */
export function reconcilePlans<P extends PlanSubjectLike>(plans: P[], board: BoardSubjectLike[]): P[] {
  const bySub = new Map(board.map(s => [s.subjectId, s]))
  let changed = false
  const next = plans.map(p => {
    if (p.applied) return p
    const s = bySub.get(p.subjectId)
    const open = s ? Math.max(0, s.sectionCount - s.assignedCount) : 0
    if (open === p.open && open > 0) return p
    changed = true
    return open === 0 ? { ...p, open: 0, applied: true } : { ...p, open }
  })
  return changed ? next : plans
}
