import { useMemo, useState } from 'react'
import { type AssignBoard } from '../api'
import AutoPlanner from './AutoPlanner'
import { Dropdown } from './ui'
import { compareNames } from '../utils/names'

const tl = (t: number, l: number) => (l > 0 ? (t > 0 ? `${t}T + ${l}L` : `${l}L`) : `${t}T`)

/**
 * Templates: every subject has one template, derived from its printed timetable — "per section: nT + nL".
 * Giving a teacher n sections is n x that template, theory and lab together. Apply it by hand in the Assign tab,
 * or let Auto-fill apply it to every open subject from the teachers' preferences.
 */
export default function HodTemplatesTab({ semester, board, say, onChanged }: {
  semester: string
  board: AssignBoard | null
  say: (ok: boolean, text: string) => void
  onChanged: () => void
}) {
  if (!board) return <p className="text-sm text-slate-500 text-center py-10">Loading…</p>
  return (
    <div className="space-y-4">
      {/* keyed by semester: a plan built for one semester must not stay on screen (or count in loads) after switching */}
      <AutoPlanner key={semester} semester={semester} board={board} say={say} onChanged={onChanged} />
      <WorkloadOverview board={board} />
    </div>
  )
}

/** Subject templates (workload per section, as a calculator) and every teacher's workload. Shown at the bottom of Assign workload. */
export function WorkloadOverview({ board }: { board: AssignBoard | null }) {
  const [counts, setCounts] = useState<Record<string, number>>({})

  const teachers = useMemo(() => {
    const by = new Map<string, { name: string; items: { code: string; name: string; n: number; t: number; l: number; label?: string }[] }>()
    for (const s of board?.subjects ?? []) for (const t of s.teachers) {
      const e = by.get(t.facultyId) ?? { name: t.facultyName, items: [] }
      e.items.push({ code: s.pair ? s.pair.short : s.code, name: s.name, n: t.sectionIds.length, t: s.perSection.theory, l: s.perSection.lab, label: s.perSectionLabel })
      by.set(t.facultyId, e)
    }
    return (board?.teachers ?? []).filter(t => by.has(t.facultyId)).map(t => ({ ...t, items: by.get(t.facultyId)!.items })).sort((a, b) => b.load / b.max - a.load / a.max || compareNames(a.name, b.name))
  }, [board])

  if (!board) return <p className="text-sm text-slate-500 text-center py-10">Loading…</p>

  return (
    <div className="space-y-4">
      {/* Subject templates: reference material, so it opens as a dropdown and starts closed */}
      <Dropdown title="Subject templates" hint={`Workload per section for each subject · ${board.subjects.length} subjects`}>
        <p className="text-[0.7857rem] text-slate-500 mb-3">Pick a number of sections to see the workload a teacher would carry.</p>
        <div className="grid gap-2 md:grid-cols-2">
          {board.subjects.map(s => {
            const n = counts[s.subjectId] ?? 1
            return (
              <div key={s.subjectId} className="border border-slate-100 rounded-lg px-3 py-2 flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-600 text-slate-800 truncate"><span className="font-mono text-[0.7143rem] text-[color:var(--c-600)] mr-1.5">{s.code}</span>{s.name}</p>
                  <p className="text-[0.7857rem] text-slate-500">per section <b>{s.perSectionLabel ?? tl(s.perSection.theory, s.perSection.lab)}</b> · {s.sectionCount} sections</p>
                </div>
                <div className="flex items-center border border-slate-200 rounded-md overflow-hidden text-xs">
                  <button onClick={() => setCounts({ ...counts, [s.subjectId]: Math.max(1, n - 1) })} className="px-2 py-1 hover:bg-slate-50">−</button>
                  <span className="px-2 font-700">{n}</span>
                  <button onClick={() => setCounts({ ...counts, [s.subjectId]: Math.min(s.sectionCount, n + 1) })} className="px-2 py-1 hover:bg-slate-50">+</button>
                </div>
                <span className="text-[0.7857rem] font-700 text-slate-700 w-24 text-right">{s.pair ? `${n * (s.perSection.theory + s.perSection.lab)} periods` : tl(n * s.perSection.theory, n * s.perSection.lab)}</span>
              </div>
            )
          })}
        </div>
      </Dropdown>

      {/* Workload per teacher */}
      <div className="bg-white border border-slate-200 rounded-xl shadow-xs p-4">
        <h2 className="font-display font-700 text-sm text-slate-800 mb-3">Teacher workload</h2>
        <div className="space-y-2">
          {teachers.map(t => {
            const pct = Math.min(100, Math.round((100 * t.load) / t.max))
            const over = t.load > t.max
            return (
              <div key={t.facultyId} className="text-xs">
                <div className="flex items-center gap-2">
                  <span className="font-600 text-slate-800 w-24 sm:w-56 truncate">{t.name}</span>
                  <div className="flex-1 h-2 bg-slate-100 rounded-full overflow-hidden"><div className="h-full rounded-full bg-gradient-to-r from-[var(--c-500)]/60 to-[var(--c-700)]/70" style={{ width: `${pct}%` }} /></div>
                  <span className={`w-16 text-right font-700 text-slate-600`}>{t.load}/{t.max}</span>
                </div>
                <p className="text-[0.7143rem] text-slate-400 ml-0.5 mt-0.5">{t.items.map(i => `${i.code}: ${i.n} × (${i.label ?? tl(i.t, i.l)})`).join('  ·  ')}</p>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
