import { useEffect, useMemo, useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { api, type StaffingReport } from '../api'
import { isFloating } from '../utils/subjectOrder'
import { ErrorState } from './Feedback'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/**
 * Bottom of "Accept preferences": every subject of the cycle whose need is not met - fewer teachers chose it than it needs
 * while some of its sections still have no teacher. Subjects with enough choices that wait to be assigned, and subjects
 * that are fully staffed although few chose them, are only counted underneath.
 */
export default function UnmetSubjects({ refreshKey, onAssign }: { refreshKey: unknown; onAssign: (semester: string, subjectId: string) => void }) {
  const [r, setR] = useState<StaffingReport | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [reloadKey, setReloadKey] = useState(0)
  useEffect(() => {
    setError(null)
    api.facultyAllocation.staffing().then(setR).catch(e => { setError(e); setR(null) })
  }, [refreshKey, reloadKey])

  const { rows, shortButStaffed } = useMemo(() => {
    const subs = r?.subjects ?? []
    const rows = subs.filter(s => s.openSections > 0)
      .sort((a, b) => Number(isFloating(a)) - Number(isFloating(b)) || a.semester.localeCompare(b.semester) || a.code.localeCompare(b.code))
    return {
      rows,
      shortButStaffed: subs.filter(s => s.openSections === 0 && s.chosen < s.teachersWanted).length,
    }
  }, [r])

  if (error != null) return (
    <ErrorState
      compact
      error={error}
      title="Subjects needing teachers could not be loaded"
      message="This list is unavailable right now. Try loading it again."
      onRetry={() => setReloadKey(k => k + 1)}
    />
  )
  if (!r) return null
  return (
    <div className="bg-white border border-slate-200 rounded-xl shadow-xs overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-100">
        <h2 className="font-display font-700 text-sm text-slate-800">Subjects still needing teachers</h2>
        {rows.length === 0 && <p className="text-[0.7857rem] text-slate-500 mt-0.5">Every section of every subject has a teacher.</p>}
      </div>
      {rows.length > 0 && (
        <div className="divide-y divide-slate-50">
          {rows.map(s => {
            const short = s.chosen < s.teachersWanted
            return (
              <div key={s.subjectId} className="px-4 py-2 flex items-center gap-3 text-xs">
                <span className="w-14 shrink-0 text-[0.75rem] font-700 text-slate-500">Sem {s.semester}</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate"><span className="font-mono text-[0.7143rem] font-700 text-[color:var(--c-600)] mr-1.5">{s.code}</span><span className="font-600 text-slate-800">{s.name}</span>{isFloating(s) && <span className="ml-2 text-[0.7143rem] text-slate-400">assign last</span>}</p>
                </div>
                <span title="Teachers who chose it / teachers it needs" className={`shrink-0 w-40 text-right text-[0.7857rem] whitespace-nowrap ${short ? 'text-amber-700' : 'text-slate-500'}`}>{s.chosen} chose · {s.teachersWanted} needed</span>
                <span className="shrink-0 w-36 text-right text-[0.7857rem] text-slate-600 whitespace-nowrap"><b>{s.openSections}</b> of {s.sections} sections open</span>
                <button onClick={() => onAssign(s.semester, s.subjectId)} className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 text-[0.7857rem] font-700 text-[color:var(--c-700)] hover:bg-slate-50">Assign<ArrowRight className="w-3 h-3" /></button>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
