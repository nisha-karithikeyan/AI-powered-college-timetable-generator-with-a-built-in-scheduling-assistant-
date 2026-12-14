import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { Clock, Pencil, Plus, Search, Trash2, X } from 'lucide-react'
import { api, type FixedPeriods, type FixedSlot, type FixedTeacher, type Period, type ScheduleConfig } from '../api'
import { compareNames } from '../utils/names'
import { ErrorState } from './Feedback'
import { toUserMessage } from '../errors'

const key = (day: string, period: number) => `${day}:${period}`
const dayName = (d: string) => d.charAt(0) + d.slice(1).toLowerCase()
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** Teaching periods in order, with a tea/lunch marker before a period that does not follow straight on from the one before. */
function columns(periods: Period[]): ({ kind: 'period'; p: Period } | { kind: 'break'; label: string })[] {
  const sorted = [...periods].sort((a, b) => a.index - b.index)
  const out: ({ kind: 'period'; p: Period } | { kind: 'break'; label: string })[] = []
  let prev: Period | null = null
  for (const p of sorted) {
    if (!p.schedulable) { out.push({ kind: 'break', label: p.label }); prev = null; continue }
    if (prev && prev.end !== p.start) out.push({ kind: 'break', label: prev.end < '12:00' ? 'Tea' : 'Lunch' })
    out.push({ kind: 'period', p })
    prev = p
  }
  return out
}

/** "12 periods free · max 10 a week · needs 8" */
function summary(t: FixedTeacher) {
  const max = t.maxWeekly ?? null
  const short = t.slots.length < t.periodsNeeded || (max !== null && max < t.periodsNeeded)
  return { short, text: `${plural(t.slots.length, 'period')} free${max !== null ? ` · max ${max} a week` : ''} · needs ${t.periodsNeeded} a week` }
}

/**
 * Fixed periods of ONE teacher who also teaches in another department: a day x period grid where the HOD ticks the periods
 * they are free here, and an optional weekly maximum for this department. Every class of theirs (all semesters) is then
 * placed only in the ticked periods.
 */
export default function FixedPeriodsPanel({ teacher, config, onClose, onSaved, say }: {
  teacher: FixedTeacher
  config: ScheduleConfig
  onClose: () => void
  onSaved?: (data: FixedPeriods) => void
  say?: (ok: boolean, text: string) => void
}) {
  const savedKeys = useMemo(() => new Set(teacher.slots.map(s => key(s.day, s.period))), [teacher])
  const [ticked, setTicked] = useState<Set<string>>(savedKeys)
  const [max, setMax] = useState(teacher.maxWeekly != null ? String(teacher.maxWeekly) : '')
  const [busy, setBusy] = useState(false)

  const cols = useMemo(() => columns(config.periods), [config])
  const teaching = cols.flatMap(c => (c.kind === 'period' ? [c.p.index] : []))
  const days = config.workingDays
  const need = teacher.periodsNeeded
  const maxNum = max.trim() === '' ? null : Number(max)
  const maxBad = maxNum !== null && (!Number.isInteger(maxNum) || maxNum < 1 || maxNum > 40)
  const existing = teacher.slots.length > 0
  const dirty = ticked.size !== savedKeys.size || [...ticked].some(k => !savedKeys.has(k)) || maxNum !== (teacher.maxWeekly ?? null)

  const toggle = (keys: string[]) => setTicked(cur => {
    const next = new Set(cur)
    const allOn = keys.every(k => next.has(k))
    for (const k of keys) { if (allOn) next.delete(k); else next.add(k) }
    return next
  })

  async function store(slots: FixedSlot[]) {
    setBusy(true)
    try {
      const d = await api.setup.setTeacherFixedPeriods(teacher.facultyId, slots, slots.length ? maxNum : null)
      onSaved?.(d)
      say?.(true, slots.length ? `${teacher.name}: ${plural(slots.length, 'fixed period')} saved.` : `${teacher.name} can be placed in any period again.`)
      onClose()
    } catch (e) { say?.(false, toUserMessage(e, 'We could not save the fixed periods. Please try again.')) }
    finally { setBusy(false) }
  }
  const save = () => store(days.flatMap(day => teaching.filter(p => ticked.has(key(day, p))).map(period => ({ day, period }))))
  const remove = () => { if (window.confirm(`Remove the fixed periods of ${teacher.name}? Their classes can then be placed in any period.`)) store([]) }

  return createPortal(
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <div role="dialog" aria-label="Fixed periods" className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-2xl max-h-[90vh] overflow-auto" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-3 border-b border-slate-100 flex items-start gap-3">
          <div className="min-w-0">
            <h3 className="text-sm font-700 text-slate-800">Fixed periods · {teacher.name}</h3>
            <p className="text-[0.8214rem] text-slate-500 truncate">{teacher.designation ? `${teacher.designation} · ` : ''}teaches {plural(need, 'period')} a week in this department</p>
          </div>
          <button onClick={onClose} aria-label="Close" className="ml-auto p-1 rounded hover:bg-slate-100 text-slate-500"><X className="w-4 h-4" /></button>
        </div>

        <div className="p-5 space-y-3">
          <div className="overflow-x-auto">
            <table className="border-separate border-spacing-1 text-[0.7857rem] mx-auto">
              <thead>
                <tr>
                  <th />
                  {cols.map((c, i) => c.kind === 'break'
                    ? <th key={`b${i}`} className="w-5 font-600 text-slate-400"><span className="block [writing-mode:vertical-rl] rotate-180 mx-auto text-[0.6786rem] tracking-wider uppercase">{c.label}</span></th>
                    : (
                      <th key={c.p.index}>
                        <button type="button" onClick={() => toggle(days.map(d => key(d, c.p.index)))} title={`Tick or clear period ${c.p.index} on every day`} className="w-12 rounded-md py-1 hover:bg-slate-100">
                          <span className="block font-700 text-slate-700">{c.p.index}</span>
                          <span className="block text-[0.6786rem] font-500 text-slate-400">{c.p.start}</span>
                        </button>
                      </th>
                    ))}
                </tr>
              </thead>
              <tbody>
                {days.map(day => (
                  <tr key={day}>
                    <th className="pr-1 text-right">
                      <button type="button" onClick={() => toggle(teaching.map(p => key(day, p)))} title={`Tick or clear all of ${dayName(day)}`} className="px-2 py-1 rounded-md font-700 text-slate-700 hover:bg-slate-100">{dayName(day)}</button>
                    </th>
                    {cols.map((c, i) => {
                      if (c.kind === 'break') return <td key={`b${i}`} className="bg-slate-100/80 rounded" />
                      const k = key(day, c.p.index), on = ticked.has(k)
                      return (
                        <td key={k}>
                          <button type="button" aria-pressed={on} aria-label={`${dayName(day)} period ${c.p.index}`} onClick={() => toggle([k])}
                            className={`w-12 h-9 rounded-md border text-[0.7857rem] font-700 transition ${on ? 'bg-[color:var(--c-600)] border-[color:var(--c-600)] text-white' : 'bg-white border-slate-200 text-slate-300 hover:border-[color:var(--c-600)]/50 hover:text-slate-500'}`}>
                            {on ? 'Free' : c.p.index}
                          </button>
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex items-center gap-x-4 gap-y-2 flex-wrap text-[0.8214rem]">
            <span className="font-700 text-slate-700">{ticked.size ? `${plural(ticked.size, 'period')} ticked` : 'Nothing ticked'}</span>
            <label className="inline-flex items-center gap-2 text-slate-600">
              Max periods a week (here)
              <input type="number" min={1} max={40} value={max} onChange={e => setMax(e.target.value)} placeholder={String(teacher.weeklyLimit)}
                className={`w-16 text-center border rounded-md px-2 py-1 text-xs focus:outline-none ${maxBad ? 'border-rose-400' : 'border-slate-200 focus:border-[color:var(--c-600)]'}`} />
              <span className="text-slate-400">empty = their normal limit ({teacher.weeklyLimit})</span>
            </label>
          </div>
          {ticked.size > 0 && ticked.size < need && <p className="text-[0.8214rem] text-amber-700 font-600">Fewer than the {need} periods a week they teach here: the timetable cannot be generated until more are ticked or some sections go to another teacher.</p>}
          {maxNum !== null && !maxBad && maxNum < need && <p className="text-[0.8214rem] text-amber-700 font-600">The maximum is below the {need} periods a week they already teach here.</p>}
          {maxBad && <p className="text-[0.8214rem] text-rose-700 font-600">Give a maximum from 1 to 40, or leave it empty.</p>}
          {ticked.size === 0 && existing && <p className="text-[0.8214rem] text-slate-500">Saving with nothing ticked removes this teacher from the list (any period again).</p>}
        </div>

        <div className="px-5 py-3 border-t border-slate-100 flex items-center gap-2">
          {existing && <button disabled={busy} onClick={remove} className="px-4 py-1.5 rounded-lg border border-rose-200 text-xs font-600 text-rose-600 hover:bg-rose-50 disabled:opacity-40">Remove</button>}
          <button onClick={onClose} className="ml-auto px-4 py-1.5 rounded-lg border border-slate-200 text-xs font-600 text-slate-600 hover:bg-slate-50">Close</button>
          <button disabled={busy || maxBad || !dirty || (!existing && ticked.size === 0)} onClick={save} className="px-4 py-1.5 rounded-lg bg-[color:var(--c-600)] text-white text-xs font-700 disabled:opacity-40">{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

/** Searchable list of teachers (names A→Z) to give fixed periods to. */
function TeacherChooser({ candidates, onPick, onClose }: { candidates: FixedTeacher[]; onPick: (t: FixedTeacher) => void; onClose: () => void }) {
  const [q, setQ] = useState('')
  const list = useMemo(() => {
    const term = q.trim().toLowerCase()
    return candidates.filter(t => !term || t.name.toLowerCase().includes(term) || (t.designation ?? '').toLowerCase().includes(term)).sort((a, b) => compareNames(a.name, b.name))
  }, [candidates, q])
  return createPortal(
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <div role="dialog" aria-label="Add teacher with fixed periods" className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-md max-h-[80vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-3 border-b border-slate-100 flex items-center">
          <div><h3 className="text-sm font-700 text-slate-800">Add teacher</h3><p className="text-[0.7857rem] text-slate-500">Choose the teacher who also teaches in another department.</p></div>
          <button onClick={onClose} aria-label="Close" className="ml-auto p-1 rounded hover:bg-slate-100"><X className="w-4 h-4 text-slate-500" /></button>
        </div>
        <div className="p-3 border-b border-slate-100 relative">
          <Search className="w-3.5 h-3.5 absolute left-5 top-[22px] text-slate-400" />
          <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Search a teacher…" className="w-full pl-8 pr-2 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:border-[color:var(--c-600)]" />
        </div>
        <div className="overflow-y-auto divide-y divide-slate-50">
          {list.map(t => (
            <button key={t.facultyId} onClick={() => onPick(t)} className="w-full text-left px-4 py-2 hover:bg-slate-50 flex items-center gap-3">
              <span className="min-w-0 flex-1">
                <span className="block text-xs font-600 text-slate-800 truncate">{t.name}</span>
                <span className="block text-[0.75rem] text-slate-500 truncate">{t.designation || 'Designation not set'}</span>
              </span>
              <span className="text-[0.75rem] text-slate-500 whitespace-nowrap">{t.periodsNeeded ? `teaches ${t.periodsNeeded} a week` : 'nothing assigned yet'}</span>
            </button>
          ))}
          {list.length === 0 && <p className="px-4 py-6 text-center text-[0.7857rem] text-slate-400">No teachers match.</p>}
        </div>
      </div>
    </div>,
    document.body,
  )
}

/**
 * Bottom of the Teachers page: the few teachers who also teach in another department, with the periods they are free here.
 * Add a teacher, edit their periods and weekly maximum, or remove them (any period again).
 */
export function FixedPeriodsCard({ say, refreshKey }: { say: (ok: boolean, text: string) => void; refreshKey?: unknown }) {
  const [data, setData] = useState<FixedPeriods | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [choosing, setChoosing] = useState(false)
  const [open, setOpen] = useState<FixedTeacher | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => { api.setup.fixedPeriods().then(d => { setData(d); setError(null) }).catch(e => setError(e)) }, [])
  useEffect(() => { load() }, [load, refreshKey])

  const remove = async (t: FixedTeacher) => {
    if (!window.confirm(`Remove the fixed periods of ${t.name}? Their classes can then be placed in any period.`)) return
    setBusy(true)
    try { setData(await api.setup.setTeacherFixedPeriods(t.facultyId, [])); say(true, `${t.name} can be placed in any period again.`) }
    catch (e) { say(false, toUserMessage(e, 'We could not remove the fixed periods. Please try again.')) }
    finally { setBusy(false) }
  }

  return (
    <div className="bg-white border border-slate-200 rounded-xl">
      <div className="px-4 py-3 flex items-center justify-between gap-3 flex-wrap border-b border-slate-100">
        <div className="flex items-center gap-2">
          <Clock className="w-4 h-4 text-[color:var(--c-600)]" />
          <h2 className="text-sm font-700 text-slate-800">Fixed periods</h2>
        </div>
        <button disabled={!data} onClick={() => setChoosing(true)} className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[color:var(--c-600)]/40 text-[color:var(--c-600)] text-xs font-700 hover:bg-[color:var(--c-500)]/5 disabled:opacity-40"><Plus className="w-3.5 h-3.5" /> Add teacher</button>
      </div>
      {!data ? (
        error
          ? <div className="px-4 py-3"><ErrorState compact error={error} title="Fixed periods could not be loaded" message="We could not read the shared-teacher periods. Try again." onRetry={load} /></div>
          : <p className="px-4 py-4 text-[0.8214rem] text-slate-500">Loading…</p>
      ) : data.teachers.length === 0 ? (
        <p className="px-4 py-4 text-[0.8214rem] text-slate-500">No teacher has fixed periods. Every teacher can be placed in any period.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {data.teachers.map(t => {
            const s = summary(t)
            return (
              <li key={t.facultyId} className="px-4 py-2.5 flex items-center gap-3 flex-wrap">
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-600 text-slate-800">{t.name}{t.designation && <span className="ml-1.5 text-[0.75rem] font-500 text-slate-400">{t.designation}</span>}</p>
                  <p className={`text-[0.7857rem] ${s.short ? 'text-amber-700 font-600' : 'text-slate-500'}`}>{s.text}{s.short && ' – not enough to generate the timetable'}</p>
                </div>
                <button disabled={busy} onClick={() => setOpen(t)} className="flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 text-[0.7857rem] font-600 text-slate-600 hover:bg-slate-50"><Pencil className="w-3 h-3" /> Edit</button>
                <button disabled={busy} onClick={() => remove(t)} className="flex items-center gap-1 px-2.5 py-1 rounded-md border border-rose-200 text-[0.7857rem] font-600 text-rose-600 hover:bg-rose-50"><Trash2 className="w-3 h-3" /> Remove</button>
              </li>
            )
          })}
        </ul>
      )}
      {data && error ? <div className="px-4 py-3"><ErrorState compact error={error} title="Fixed periods may be out of date" message="The latest shared-teacher periods could not be refreshed." onRetry={load} /></div> : null}
      {choosing && data && <TeacherChooser candidates={data.candidates} onClose={() => setChoosing(false)} onPick={t => { setChoosing(false); setOpen(t) }} />}
      {open && data && <FixedPeriodsPanel teacher={open} config={data.config} say={say} onClose={() => setOpen(null)} onSaved={setData} />}
    </div>
  )
}
