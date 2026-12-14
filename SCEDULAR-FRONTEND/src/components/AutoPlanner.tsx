import { useEffect, useMemo, useState } from 'react'
import { Check, ChevronRight, Minus, Plus, X } from 'lucide-react'
import { api, type AssignBoard, type BoardTeacher } from '../api'
import TeacherPicker from './TeacherPicker'
import { plannedByTeacher, reconcilePlans, rowLoad } from '../utils/planLoad'
import { compareNames } from '../utils/names'
import { isFloating } from '../utils/subjectOrder'
import { toUserMessage } from '../errors'

interface PlanRow { facultyId: string; n: number }
interface PlanSubject { subjectId: string; code: string; name: string; open: number; per: number; wanted: number; rows: PlanRow[]; applied: boolean }

/**
 * Auto-fill with an editable workload. "Build plan" proposes who takes how many sections of each open subject; the HOD
 * changes any teacher's share with − / + (a teacher's workload is sections × periods per section), adds or removes teachers,
 * and the subject's remaining need moves with every change. A subject can only be applied when its plan covers exactly
 * the open sections (nothing missing, nothing extra); then the HOD moves on to the next subject.
 */
export default function AutoPlanner({ semester, board, say, onChanged }: {
  semester: string; board: AssignBoard; say: (ok: boolean, text: string) => void; onChanged: () => void
}) {
  const [plans, setPlans] = useState<PlanSubject[] | null>(null)
  const [active, setActive] = useState('')
  const [adding, setAdding] = useState('')
  const [busy, setBusy] = useState(false)
  const cap = board.maxWeeklyPeriods ?? board.teachers[0]?.max ?? 22
  // a teacher's own cap: lower than the department's when they have fixed periods with a weekly maximum here
  const capOf = (t: BoardTeacher) => t.max ?? cap
  const byId = useMemo(() => new Map(board.teachers.map(t => [t.facultyId, t])), [board])

  // after every board refresh, drop plans whose sections were staffed meanwhile: their periods are now in the board's load
  useEffect(() => { setPlans(cur => (cur ? reconcilePlans(cur, board.subjects) : cur)) }, [board])

  async function build() {
    setBusy(true)
    try {
      const r = await api.facultyAllocation.autoAssign({ semester, dryRun: true })
      const next: PlanSubject[] = (r.subjects ?? []).map(s => ({
        subjectId: s.subjectId, code: s.code, name: s.name, open: s.open, per: s.periodsPerSection, wanted: s.teachersWanted, applied: false,
        rows: r.plan.filter(x => x.subjectId === s.subjectId).map(x => ({ facultyId: x.facultyId, n: x.sectionIds.length })),
      }))
      // Library and other floating subjects nobody chooses go last and are never opened first
      next.sort((x, y) => Number(isFloating(x)) - Number(isFloating(y)))
      setPlans(next); setActive((next.find(x => !isFloating(x)) ?? next[0])?.subjectId ?? '')
      if (next.length === 0) say(true, 'Every subject already has its teachers.')
    } catch (e) { say(false, toUserMessage(e, 'We could not build the plan. Please try again.')) }
    finally { setBusy(false) }
  }

  const patch = (id: string, fn: (p: PlanSubject) => PlanSubject) => setPlans(cur => (cur ?? []).map(p => (p.subjectId === id ? fn(p) : p)))
  const step = (p: PlanSubject, facultyId: string, d: number) => patch(p.subjectId, x => ({ ...x, rows: x.rows.map(r => (r.facultyId === facultyId ? { ...r, n: Math.max(1, r.n + d) } : r)) }))
  const drop = (p: PlanSubject, facultyId: string) => patch(p.subjectId, x => ({ ...x, rows: x.rows.filter(r => r.facultyId !== facultyId) }))
  const add = (p: PlanSubject, t: BoardTeacher) => { patch(p.subjectId, x => ({ ...x, rows: [...x.rows, { facultyId: t.facultyId, n: Math.max(1, Math.min(3, x.open - x.rows.reduce((n, r) => n + r.n, 0))) }] })); setAdding('') }

  /** Give the sections that are still uncovered to the teachers with the most room, those who chose the subject first. */
  function fillRest(p: PlanSubject) {
    let left = p.open - p.rows.reduce((n, r) => n + r.n, 0)
    if (left <= 0) return
    const used = new Set(p.rows.map(r => r.facultyId))
    const elsewhere = plannedByTeacher(plans ?? [], p.subjectId)   // unsaved plans of the other subjects
    // The semester cap (daily × teaching days) and the shared weekly cap both have to hold.
    const room = (t: BoardTeacher) => Math.min(
      capOf(t) - t.load,
      t.weeklyRemaining ?? Number.POSITIVE_INFINITY,
    ) - (elsewhere.get(t.facultyId) ?? 0)
    const cand = board.teachers.filter(t => !used.has(t.facultyId)).sort((a, b) =>
      Number(b.prefs.some(x => x.subjectId === p.subjectId)) - Number(a.prefs.some(x => x.subjectId === p.subjectId)) || Number(b.free) - Number(a.free) || room(b) - room(a) || compareNames(a.name, b.name))
    const rows = [...p.rows]
    for (const t of cand) {
      if (left <= 0) break
      const k = Math.min(left, Math.floor(room(t) / Math.max(1, p.per)))
      if (k >= 1) { rows.push({ facultyId: t.facultyId, n: k }); left -= k }
    }
    patch(p.subjectId, x => ({ ...x, rows }))
    if (left > 0) say(false, `${left} section${left === 1 ? '' : 's'} of ${p.code} cannot be covered: no teacher has room left. Need more teachers (see the staffing card above).`)
  }

  const balance = (p: PlanSubject) => p.open - p.rows.reduce((n, r) => n + r.n, 0)   // + = still needed, − = too many

  async function apply(p: PlanSubject, override = false): Promise<boolean> {
    setBusy(true)
    try {
      await api.facultyAllocation.applyPlan({ semester, subjectId: p.subjectId, allocations: p.rows.map(r => ({ facultyId: r.facultyId, sectionCount: r.n })), override })
      patch(p.subjectId, x => ({ ...x, applied: true }))
      onChanged()
      const rest = (plans ?? []).filter(x => !x.applied && x.subjectId !== p.subjectId)
      const next = rest.find(x => !isFloating(x)) ?? rest[0]
      setActive(next?.subjectId ?? '')
      say(true, `${p.code} is fully staffed.${next ? ` Next: ${next.code}.` : ' That was the last subject.'}`)
      return true
    } catch (e: any) {
      if (e?.code === 'FACULTY_CAPACITY_EXCEEDED' && !override && window.confirm('This would exceed the faculty workload limit.\n\nAssign anyway?')) { setBusy(false); return apply(p, true) }
      say(false, toUserMessage(e, 'We could not apply this subject. Please try again.'))
      return false
    } finally { setBusy(false) }
  }

  async function applyAll() {
    for (const p of (plans ?? []).filter(x => !x.applied && balance(x) === 0 && x.rows.length > 0)) if (!(await apply(p))) break
  }

  const pending = (plans ?? []).filter(p => !p.applied)
  const balanced = pending.filter(p => balance(p) === 0 && p.rows.length > 0)

  return (
    <div className="bg-white border border-slate-200 rounded-xl shadow-xs p-4 space-y-3">
      <div className="flex items-start gap-3 flex-wrap">
        <div className="min-w-0 flex-1">
          <h2 className="font-display font-700 text-sm text-slate-800">Auto-fill with editable workload</h2>
        </div>
        <button disabled={busy} onClick={build} className="px-4 py-1.5 border border-[color:var(--c-600)] text-[color:var(--c-600)] text-xs font-700 rounded-lg disabled:opacity-40">{plans ? 'Rebuild plan' : 'Build plan'}</button>
        {plans && balanced.length > 1 && <button disabled={busy} onClick={applyAll} className="px-4 py-1.5 bg-[color:var(--c-600)] text-white text-xs font-700 rounded-lg disabled:opacity-40">Assign all {balanced.length} balanced subjects</button>}
      </div>

      {plans && plans.length > 0 && pending.length === 0 && <p className="text-xs font-700 text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">Every subject of this plan is assigned. Semester allocation is done; move on to the next semester or generate the timetable.</p>}

      <div className="space-y-2">
        {(plans ?? []).map(p => {
          const bal = balance(p), isOpen = active === p.subjectId && !p.applied
          const covered = p.rows.reduce((n, r) => n + r.n, 0)
          return (
            <div key={p.subjectId} className={`border rounded-xl overflow-hidden ${p.applied ? 'border-emerald-200 bg-emerald-50/40' : bal === 0 ? 'border-slate-200' : 'border-amber-300 bg-amber-50/30'}`}>
              <button onClick={() => !p.applied && setActive(isOpen ? '' : p.subjectId)} className="w-full text-left px-3 py-2 flex items-center gap-2 text-xs">
                <ChevronRight className={`w-3.5 h-3.5 text-slate-400 transition-transform ${isOpen ? 'rotate-90' : ''}`} />
                <span className="font-mono text-[0.7857rem] text-[color:var(--c-600)] font-700">{p.code}</span>
                <span className="font-600 text-slate-800 truncate">{p.name}</span>
                <span className="ml-auto flex items-center gap-2 shrink-0">
                  <span className="text-[0.75rem] text-slate-500">{covered} of {p.open} sections · {p.rows.length}{p.wanted ? ` of ${p.wanted}` : ''} teachers</span>
                  {p.applied ? <span className="text-[0.75rem] font-700 text-emerald-700"><Check className="inline w-3 h-3" /> assigned</span>
                    : bal === 0 ? <span className="text-[0.75rem] font-700 text-emerald-700">balanced</span>
                    : bal > 0 ? <span className="text-[0.75rem] font-700 text-amber-700">+{bal} still needed</span>
                    : <span className="text-[0.75rem] font-700 text-amber-700">{bal} too many</span>}
                </span>
              </button>

              {isOpen && (
                <div className="px-3 pb-3 space-y-2">
                  <div className="divide-y divide-slate-100 border border-slate-100 rounded-lg bg-white">
                    {p.rows.length === 0 && <p className="px-3 py-3 text-[0.7857rem] text-slate-400">Nobody yet. Add a teacher below.</p>}
                    {p.rows.map(r => {
                      const t = byId.get(r.facultyId)
                      if (!t) return null
                      // now = saved load (board); after = now + this row + other subjects' unsaved plans, each part named
                      const L = rowLoad(t.load, plans ?? [], r.facultyId, p.subjectId)
                      const mine = r.n * p.per, tcap = capOf(t), over = L.after > tcap
                      return (
                        <div key={r.facultyId} className="px-3 py-2 flex items-center gap-3 text-xs">
                          <div className="min-w-0 flex-1">
                            <p className="font-600 text-slate-800 truncate">{t.name}{t.prefs.some(x => x.subjectId === p.subjectId) && <span className="ml-1.5 text-[0.7143rem] font-700 text-emerald-700">chose it</span>}</p>
                            <p className="text-[0.75rem] text-slate-400 truncate">
                              {t.assigned.length ? `carries ${L.now}: ${t.assigned.map(a => `${a.code}×${a.sections}`).join(', ')}` : 'nothing assigned yet'}
                              {L.elsewhere > 0 && <span className="text-amber-700"> · +{L.elsewhere} planned in {L.elsewhereBy.length === 1 ? L.elsewhereBy[0].code : L.elsewhereBy.map(e => `${e.code} (${e.periods})`).join(', ')}, not saved yet</span>}
                            </p>
                          </div>
                          <span title={`Now ${L.now} saved · +${L.here} here${L.elsewhere ? ` · +${L.elsewhere} planned in other subjects (not saved)` : ''} = ${L.after} after this plan`} className={`w-28 text-right text-[0.7857rem] ${over ? 'text-amber-700' : 'text-slate-500'}`}>{L.now} → <b className={over ? 'text-amber-700' : 'text-slate-800'}>{L.after}</b>/{tcap}</span>
                          <div className="flex items-center border border-slate-200 rounded-md overflow-hidden" title="Sections this teacher takes of this subject">
                            <button onClick={() => step(p, r.facultyId, -1)} disabled={r.n <= 1} className="px-2 py-1 hover:bg-slate-50 disabled:opacity-30"><Minus className="w-3 h-3" /></button>
                            <span className="w-14 text-center font-800">{r.n} <span className="font-500 text-slate-400">sec</span></span>
                            <button onClick={() => step(p, r.facultyId, 1)} className="px-2 py-1 hover:bg-slate-50"><Plus className="w-3 h-3" /></button>
                          </div>
                          <span title="periods per week for this subject" className="w-12 text-right text-[0.75rem] text-slate-400">{mine} per</span>
                          <button title="Remove this teacher from the plan" onClick={() => drop(p, r.facultyId)} className="p-1 rounded hover:bg-rose-50 text-slate-400 hover:text-rose-600"><X className="w-3.5 h-3.5" /></button>
                        </div>
                      )
                    })}
                  </div>

                  <div className={`rounded-lg px-3 py-2 text-[0.8214rem] font-600 flex items-center gap-2 flex-wrap ${bal === 0 ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-900'}`}>
                    <span>{bal === 0 ? `Balanced: ${p.open} sections covered by ${p.rows.length} teacher${p.rows.length === 1 ? '' : 's'}.` : bal > 0 ? `${bal} section${bal === 1 ? '' : 's'} (${bal * p.per} periods) still need a teacher. Add another teacher or give someone more.` : `${-bal} section${-bal === 1 ? '' : 's'} too many. Take them off a teacher.`}</span>
                    {bal > 0 && <button onClick={() => fillRest(p)} className="ml-auto px-2.5 py-1 rounded-md bg-white border border-amber-300 text-amber-900 font-700 hover:bg-amber-100">Fill the rest automatically</button>}
                  </div>

                  <div className="flex items-center gap-2">
                    <button onClick={() => setAdding(adding === p.subjectId ? '' : p.subjectId)} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-700 text-[color:var(--c-700)] hover:bg-slate-50"><Plus className="w-3.5 h-3.5" /> Add a teacher</button>
                    <button disabled={busy || bal !== 0 || p.rows.length === 0} onClick={() => apply(p)} title={bal !== 0 ? 'Make the sections add up first' : ''} className="ml-auto px-5 py-1.5 rounded-lg bg-[color:var(--c-600)] text-white text-xs font-700 disabled:opacity-40">Assign {p.code}</button>
                  </div>
                  {adding === p.subjectId && (
                    <TeacherPicker teachers={board.teachers} subjectId={p.subjectId} semester={semester} exclude={new Set(p.rows.map(r => r.facultyId))} maxHeight={260}
                      action={t => <button onClick={() => add(p, t)} className="px-3 py-1.5 rounded-md bg-[color:var(--c-600)] text-white text-xs font-700">Add</button>} />
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )

}
