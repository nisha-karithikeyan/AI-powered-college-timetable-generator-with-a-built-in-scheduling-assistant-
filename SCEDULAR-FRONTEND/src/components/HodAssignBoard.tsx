import { useCallback, useEffect, useMemo, useState } from 'react'
import { api, pastResultsApi, type AssignBoard } from '../api'
import HodPreferencesTab from './HodPreferencesTab'
import HodAssignWorkspace, { type PastData } from './HodAssignWorkspace'
import UnmetSubjects from './UnmetSubjects'
import StaffingCard from './StaffingCard'
import WorkloadDownloadButton from './WorkloadDownload'
import { PillTabs } from './ui'
import { ErrorState } from './Feedback'
import { notify, notifyWarning } from '../notify'
import { toUserMessage } from '../errors'

type Tab = 'preferences' | 'assign'

function tl(theory: number, lab: number): string {
  return lab > 0 ? (theory > 0 ? `${theory}T + ${lab}L` : `${lab}L`) : `${theory}T`
}

// two steps: accept what the teachers chose, then give every section a teacher (auto-fill and the workload overview live there)
const TABS: { id: Tab; label: string; hint: string }[] = [
  { id: 'preferences', label: 'Accept preferences', hint: 'Review and approve what teachers chose' },
  { id: 'assign', label: 'Assign workload', hint: 'Give sections to teachers; auto-fill and workload overview at the bottom' },
]

/**
 * HOD workspace for staffing a semester: review teacher preferences, assign sections
 * (subject -> teacher -> n sections; the workload template is derived: n x (theory + lab)),
 * and apply templates in bulk with auto-fill.
 */
export default function HodAssignBoard() {
  const [semesters, setSemesters] = useState<string[]>([])
  const [semester, setSemester] = useState('')
  const [boards, setBoards] = useState<Record<string, AssignBoard>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(null)
  const [tab, setTab] = useState<Tab>('assign')
  const [focus, setFocus] = useState<{ subjectId: string; n: number } | null>(null)
  const [past, setPast] = useState<PastData | null>(null)
  const loadPast = useCallback(() => {
    pastResultsApi.all().then(setPast).catch(e => notifyWarning(toUserMessage(e, 'Past results could not be loaded.'), { key: 'hod-past-results' }))
  }, [])
  useEffect(() => { loadPast() }, [loadPast])

  const say = useCallback((ok: boolean, text: string) => {
    notify({ variant: ok ? 'success' : 'error', message: text, key: 'hod-assign-action', title: ok ? undefined : 'Could not complete that action' })
  }, [])

  const loadAll = useCallback(async (sems: string[], pick?: string) => {
    setLoading(true)
    setError(null)
    try {
      const results = await Promise.allSettled(sems.map(async s => [s, await api.facultyAllocation.getAssignBoard(s)] as const))
      const map: Record<string, AssignBoard> = {}
      const failures: string[] = []
      for (const res of results) {
        if (res.status === 'fulfilled') {
          const [s, b] = res.value
          map[s] = b
        } else {
          failures.push(toUserMessage(res.reason, 'The assignment board could not be loaded.'))
        }
      }
      setBoards(map)
      // Do not present a failed API request as an empty syllabus. This was
      // especially misleading on Vercel, where an out-of-date deployment or
      // database configuration could look like "no active subjects".
      if (failures.length) setError(new Error(failures[0]))
      setSemester(prev => {
        if (pick && map[pick]) return pick
        if (prev && map[prev]?.subjects?.length) return prev
        const withSubs = sems.find(s => (map[s]?.subjects?.length ?? 0) > 0)
        return withSubs ?? prev ?? sems[0] ?? ''
      })
    } catch (e) {
      setError(e)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    api.facultyAllocation.getAcademicCycle()
      .then(ctx => { const list = (ctx as any).allowedSemesters ?? []; setSemesters(list); loadAll(list) })
      .catch(e => { setError(e); setLoading(false) })
  }, [loadAll])

  const refresh = useCallback(() => loadAll(semesters, semester), [loadAll, semesters, semester])
  const board = boards[semester] ?? null

  // Preferences are submitted by other users, so the HOD board must refresh
  // without requiring a page reload. Refresh immediately when this tab becomes
  // visible again and periodically while it stays open.
  useEffect(() => {
    if (!semesters.length) return
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    const onDbChange = () => {
      void refresh()
    }
    window.addEventListener('focus', refreshWhenVisible)
    document.addEventListener('visibilitychange', refreshWhenVisible)
    window.addEventListener('scedular:db-changed', onDbChange)
    const timer = window.setInterval(refreshWhenVisible, 3500)
    return () => {
      window.removeEventListener('focus', refreshWhenVisible)
      document.removeEventListener('visibilitychange', refreshWhenVisible)
      window.removeEventListener('scedular:db-changed', onDbChange)
      window.clearInterval(timer)
    }
  }, [refresh, semesters.length])

  const totals = useMemo(() => {
    const subs = board?.subjects ?? []
    return {
      sections: subs.reduce((n, s) => n + s.sectionCount, 0),
      done: subs.reduce((n, s) => n + s.assignedCount, 0),
      openSubjects: subs.filter(s => s.assignedCount < s.sectionCount).length,
    }
  }, [board])

  return (
    <div className="flex flex-col space-y-4">
      <div className="liquid px-5 py-4">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div>
            <h1 className="font-display font-800 text-xl text-[color:var(--c-600)]">Assign Teachers to Subjects</h1>
            <p className="text-sm text-slate-500">First accept the teachers' preferences, then assign the workload. Theory and lab always go together.</p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <WorkloadDownloadButton refreshKey={boards} />
            {semesters.length > 0 && (
              <PillTabs
                value={semester}
                onChange={setSemester}
                tabs={semesters.map(sm => {
                  const count = boards[sm]?.subjects?.length ?? 0
                  return { id: sm, label: count > 0 ? `Sem ${sm} (${count})` : `Sem ${sm}` }
                })}
              />
            )}
          </div>
        </div>
        {board && totals.sections > 0 && (
          <div className="mt-3">
            <div className="flex justify-between text-sm text-slate-600 mb-1">
              <span><b>{totals.done}</b> of <b>{totals.sections}</b> sections have a teacher</span>
              <span>{totals.openSubjects === 0 ? 'Ready for timetable' : `${totals.openSubjects} subject${totals.openSubjects === 1 ? '' : 's'} still open`}</span>
            </div>
            <div className="h-1.5 bg-[color:var(--ink-800)]/8 rounded-full overflow-hidden">
              <div className="h-full rounded-full bg-gradient-to-r from-[var(--c-500)]/60 to-[var(--c-700)]/70 transition-all" style={{ width: `${(100 * totals.done) / totals.sections}%` }} />
            </div>
          </div>
        )}
        <div className="mt-3"><PillTabs value={tab} onChange={t => { setTab(t); setFocus(null) }} tabs={TABS.map(t => ({ id: t.id, label: t.label, title: t.hint }))} /></div>
      </div>

      <StaffingCard refreshKey={boards} />

      {loading && !board && <p className="text-sm text-slate-500 py-10 text-center">Loading…</p>}
      {error != null && (
        <ErrorState
          compact
          error={error}
          title="The assignment board could not be loaded"
          message="One or more semesters are unavailable. Try loading the board again."
          onRetry={refresh}
        />
      )}

      {!loading && semesters.length > 0 && semesters.every(s => boards[s] !== undefined) && semesters.every(s => (boards[s]?.subjects?.length ?? 0) === 0) && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-xs text-amber-800 flex items-center justify-between gap-3 flex-wrap">
          <div>
            <p className="font-700">No active subjects configured for the current cycle semesters ({semesters.map(s => `Sem ${s}`).join(', ')}).</p>
            <p className="mt-0.5 text-amber-700">If your department's subjects are in Odd Semesters (Sem III, V, VII), switch the Academic Cycle to <b>ODD</b> in Settings &rarr; Policy & cycle.</p>
          </div>
          <a href="#/settings" className="px-3.5 py-1.5 rounded-lg bg-amber-600 text-white font-700 whitespace-nowrap hover:bg-amber-700 shadow-xs">
            Open Settings &rarr;
          </a>
        </div>
      )}

      {semester && tab === 'preferences' && (
        <HodPreferencesTab
          semester={semester}
          semesters={semesters}
          onSemesterChange={setSemester}
          board={board}
          say={say}
          onChanged={refresh}
        />
      )}
      {semester && tab === 'preferences' && (
        <UnmetSubjects refreshKey={boards} onAssign={(sem, subjectId) => { setSemester(sem); setTab('assign'); setFocus(f => ({ subjectId, n: (f?.n ?? 0) + 1 })) }} />
      )}

      {tab === 'assign' && board && (
        <HodAssignWorkspace
          board={board}
          semester={semester}
          semesters={semesters}
          boards={boards}
          onSemesterChange={setSemester}
          onChanged={refresh}
          say={say}
          focus={focus}
          past={past}
          onPastChanged={loadPast}
        />
      )}
    </div>
  )
}
