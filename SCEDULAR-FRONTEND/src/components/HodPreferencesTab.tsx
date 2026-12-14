import { useCallback, useEffect, useMemo, useState } from 'react'
import { api, downloadAllocationExcel, type AssignBoard } from '../api'
import { compareNames } from '../utils/names'
import { Download, FlaskConical } from 'lucide-react'
import { perSectionText } from '../utils/pairs'
import HodLabAssignPanel from './HodLabAssignPanel'
import { ErrorState, InlineError } from './Feedback'
import { toUserMessage } from '../errors'

type Pref = {
  id: number; facultyId: string; facultyName: string; allocationExperience: number | null
  subjectId: string; subjectCode: string; subjectName: string; academicYear: string; preferenceRank: number
  semester?: string
  status: 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'CHANGES_REQUESTED'
  /** the Assign-workload row this choice belongs to: the pair id for a paired subject ("A + B"), else the subject */
  unitId?: string
  pair?: { id: string; short: string; members: { id: string; code: string; name: string; short: string; load: string }[] }
}
const unitOf = (p: Pref) => p.unitId ?? p.subjectId
type View = 'subject' | 'teacher'
type Show = 'all' | 'pending' | 'approved'


function StatusChip({ status }: { status: Pref['status'] }) {
  const approved = status === 'APPROVED'
  return (
    <span className={`text-[0.7143rem] font-700 px-2 py-0.5 rounded-full border whitespace-nowrap ${approved ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-blue-50 text-blue-700 border-blue-200'}`}>
      {approved ? 'Approved' : 'Not approved yet'}
    </span>
  )
}

/**
 * Teachers' subject choices, grouped for the HOD. Everything is the HOD's call:
 * Approve it, Change it to another subject, or Remove it. Nothing is sent back to the teacher.
 */
export default function HodPreferencesTab({ semester, semesters = [], onSemesterChange, board, say, onChanged }: {
  semester: string
  semesters?: string[]
  onSemesterChange?: (sem: string) => void
  board: AssignBoard | null
  say: (ok: boolean, text: string) => void
  onChanged: () => void
}) {
  const [prefs, setPrefs] = useState<Pref[]>([])
  const [semFilter, setSemFilter] = useState<string>('all')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [view, setView] = useState<View>('subject')
  const [show, setShow] = useState<Show>('all')
  const [query, setQuery] = useState('')
  const [changing, setChanging] = useState<{ id: number; subjectId: string } | null>(null)
  const [prefOpen, setPrefOpen] = useState<boolean>(true)
  const [togglingOpen, setTogglingOpen] = useState(false)
  const [allowOverSubscription, setAllowOverSubscription] = useState<boolean>(false)
  const [togglingOverSub, setTogglingOverSub] = useState(false)
  const [xlsx, setXlsx] = useState<{ busy: boolean; error: unknown }>({ busy: false, error: null })
  const [loadError, setLoadError] = useState<unknown>(null)

  const downloadXlsx = () => {
    setXlsx({ busy: true, error: null })
    downloadAllocationExcel().then(() => setXlsx({ busy: false, error: null }), e => setXlsx({ busy: false, error: e }))
  }

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const semParam = semFilter === 'all' ? undefined : semFilter
      const [r, s] = await Promise.all([
        api.facultyAllocation.getHodPreferences(semParam),
        api.facultyAllocation.getAllocationSettings().catch(() => null),
      ])
      setPrefs((r.preferences as Pref[]).filter(p => p.status !== 'DRAFT'))
      if (s?.config) {
        setPrefOpen(s.config.preferencesOpen ?? true)
        setAllowOverSubscription(s.config.allowOverSubscription ?? false)
      }
    } catch (e) { setLoadError(e) }
    finally { setLoading(false) }
  }, [semFilter])
  useEffect(() => { load() }, [load])

  // Real-time listener for changes across other tabs / users
  useEffect(() => {
    const onDbChange = () => {
      load()
    }
    window.addEventListener('scedular:db-changed', onDbChange)
    return () => window.removeEventListener('scedular:db-changed', onDbChange)
  }, [load])

  // Live background polling (every 2.5s) so incoming faculty choices appear instantly without page reload
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && !busy) {
        const semParam = semFilter === 'all' ? undefined : semFilter
        api.facultyAllocation.getHodPreferences(semParam).then(r => {
          if (r?.preferences) {
            setPrefs((r.preferences as Pref[]).filter(p => p.status !== 'DRAFT'))
          }
        }).catch(() => {})
      }
    }, 2500)
    return () => clearInterval(timer)
  }, [semFilter, busy])

  const togglePreferencesOpen = async () => {
    setTogglingOpen(true)
    try {
      const res = await api.facultyAllocation.getAllocationSettings()
      const nextOpen = !(res.config.preferencesOpen ?? true)
      await api.facultyAllocation.saveAllocationSettings({ ...res.config, preferencesOpen: nextOpen })
      setPrefOpen(nextOpen)
      window.dispatchEvent(new CustomEvent('scedular:db-changed', { detail: { type: 'preference-window', open: nextOpen } }))
      say(true, nextOpen ? 'Faculty preferences window is now OPEN.' : 'Faculty preferences window is now CLOSED.')
    } catch (e) {
      say(false, toUserMessage(e, 'We could not update the preferences window. Please try again.'))
    } finally {
      setTogglingOpen(false)
    }
  }

  const toggleOverSubscription = async () => {
    setTogglingOverSub(true)
    try {
      const res = await api.facultyAllocation.getAllocationSettings()
      const nextVal = !(res.config.allowOverSubscription ?? false)
      await api.facultyAllocation.saveAllocationSettings({ ...res.config, allowOverSubscription: nextVal })
      setAllowOverSubscription(nextVal)
      window.dispatchEvent(new CustomEvent('scedular:db-changed', { detail: { type: 'oversubscription-toggle', allowed: nextVal } }))
      say(true, nextVal ? 'Over-subscription ALLOWED: Teachers can choose any subject in their experience band even when full.' : 'Strict slot caps ACTIVE: Teachers are limited by subject slots.')
    } catch (e) {
      say(false, toUserMessage(e, 'Could not update slot policy. Please try again.'))
    } finally {
      setTogglingOverSub(false)
    }
  }

  const teaching = useMemo(() => {
    const m = new Map<string, number>()
    for (const s of board?.subjects ?? []) for (const t of s.teachers) m.set(`${t.facultyId}:${s.subjectId}`, t.sectionIds.length)
    return m
  }, [board])
  const subjectInfo = useMemo(() => new Map((board?.subjects ?? []).map(s => [s.subjectId, s])), [board])

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return prefs.filter(p => {
      if (show === 'pending' && p.status === 'APPROVED') return false
      if (show === 'approved' && p.status !== 'APPROVED') return false
      return !q || p.facultyName.toLowerCase().includes(q) || p.subjectName.toLowerCase().includes(q) || p.subjectCode.toLowerCase().includes(q)
    })
  }, [prefs, show, query])

  const pendingCount = prefs.filter(p => p.status !== 'APPROVED').length

  async function run(fn: () => Promise<unknown>, okText?: string) {
    setBusy(true)
    try {
      await fn()
      if (okText) say(true, okText)
      window.dispatchEvent(new CustomEvent('scedular:db-changed', { detail: { type: 'preference-action' } }))
      await load()
      onChanged()
    }
    catch (e) { say(false, toUserMessage(e, 'We could not complete that action. Please try again.')) }
    finally { setBusy(false) }
  }

  // Instant optimistic approval (0ms latency feedback, exactly like WhatsApp message send)
  const approve = async (p: Pref) => {
    setPrefs(prev => prev.map(item => item.id === p.id ? { ...item, status: 'APPROVED' } : item))
    say(true, `Approved ${p.subjectCode} for ${p.facultyName}.`)
    window.dispatchEvent(new CustomEvent('scedular:db-changed', { detail: { type: 'preference-approved', id: p.id } }))
    try {
      await api.facultyAllocation.reviewPreference(p.id, 'APPROVED')
      onChanged()
    } catch (e) {
      setPrefs(prev => prev.map(item => item.id === p.id ? { ...item, status: p.status } : item))
      say(false, toUserMessage(e, 'We could not complete approval. Please try again.'))
    }
  }

  const remove = (p: Pref) => {
    const n = teaching.get(`${p.facultyId}:${unitOf(p)}`) ?? 0
    const extra = n > 0 ? `\n\n${p.facultyName} still teaches ${n} section(s) of it; those stay until you unassign them in the Assign tab.` : ''
    if (window.confirm(`Remove ${p.subjectCode} from ${p.facultyName}'s choices?${extra}`)) run(() => api.facultyAllocation.deletePreference(p.id), 'Removed.')
  }
  const applyChange = () => {
    if (!changing) return
    const c = changing
    setChanging(null)
    run(() => api.facultyAllocation.changePreferenceSubject(c.id, c.subjectId), 'Subject changed.')
  }
  const approveAll = async () => {
    const pending = prefs.filter(p => p.status !== 'APPROVED')
    if (pending.length && window.confirm(`Approve ${pending.length} choice(s) that are not approved yet?`)) {
      setPrefs(prev => prev.map(item => ({ ...item, status: 'APPROVED' })))
      say(true, `Approved ${pending.length} choices.`)
      window.dispatchEvent(new CustomEvent('scedular:db-changed', { detail: { type: 'preference-approved-all' } }))
      try {
        for (const p of pending) {
          await api.facultyAllocation.reviewPreference(p.id, 'APPROVED')
        }
        onChanged()
      } catch (e) {
        say(false, toUserMessage(e, 'We could not complete batch approval.'))
        load()
      }
    }
  }

  const renderRow = (p: Pref, showSubject: boolean) => {
    const n = teaching.get(`${p.facultyId}:${unitOf(p)}`) ?? 0
    const isChanging = changing?.id === p.id
    return (
      <div key={p.id} className="px-4 py-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs hover:bg-slate-50/60">
        <div className="min-w-0 flex-1">
          {showSubject ? (
            <p className="font-600 text-slate-800 truncate" title={p.subjectName}>
              <span className="font-mono text-[0.7143rem] text-[color:var(--c-600)] mr-1.5">{p.pair ? p.pair.short : p.subjectCode}</span>
              {p.subjectName}
              {p.semester && <span className="ml-2 font-mono text-[0.6429rem] font-700 px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200">Sem {p.semester}</span>}
            </p>
          ) : (
            <p className="font-600 text-slate-800 truncate">
              {p.facultyName} <span className="font-mono text-[0.7143rem] text-slate-400">{p.facultyId}</span>
              {p.semester && <span className="ml-2 font-mono text-[0.6429rem] font-700 px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200">Sem {p.semester}</span>}
            </p>
          )}
          <p className="text-[0.7143rem] text-slate-400">
            {showSubject ? `choice #${p.preferenceRank}` : `choice #${p.preferenceRank}`}
            {p.allocationExperience != null && !showSubject ? ` · ${p.allocationExperience} yrs` : ''}
            {n > 0 && <span className="text-emerald-700 font-600"> · teaching {n} section{n === 1 ? '' : 's'}</span>}
          </p>
        </div>
        {isChanging ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <select value={changing!.subjectId} onChange={e => setChanging({ id: p.id, subjectId: e.target.value })} className="text-xs border border-slate-200 rounded-lg px-2 py-1 max-w-[230px]">
              {(board?.subjects ?? []).map(s => <option key={s.subjectId} value={s.subjectId}>{s.pair ? `${s.pair.short} (pair)` : s.code} · {s.name}</option>)}
            </select>
            <button disabled={busy || changing!.subjectId === unitOf(p)} onClick={applyChange} className="px-2.5 py-1 rounded-md bg-[color:var(--c-600)] text-white font-700 disabled:opacity-40">Save</button>
            <button onClick={() => setChanging(null)} className="text-slate-500 hover:underline">Cancel</button>
          </div>
        ) : (
          <>
            <StatusChip status={p.status} />
            <div className="flex flex-wrap gap-1">
              {p.status !== 'APPROVED' && <button disabled={busy} onClick={() => approve(p)} className="px-2 py-1 rounded-md bg-emerald-600 text-white font-700 hover:bg-emerald-700 disabled:opacity-40">Approve</button>}
              <button disabled={busy} onClick={() => setChanging({ id: p.id, subjectId: unitOf(p) })} className="px-2 py-1 rounded-md border border-slate-200 text-slate-700 font-600 hover:bg-slate-100 disabled:opacity-40">Change</button>
              <button disabled={busy} onClick={() => remove(p)} className="px-2 py-1 rounded-md border border-rose-200 text-rose-700 font-600 hover:bg-rose-50 disabled:opacity-40">Remove</button>
            </div>
          </>
        )}
      </div>
    )
  }

  // grouping
  const byYear = useMemo(() => {
    const years = new Map<string, Map<string, Pref[]>>()
    for (const p of visible) {
      const y = years.get(p.academicYear) ?? new Map<string, Pref[]>()
      y.set(unitOf(p), [...(y.get(unitOf(p)) ?? []), p])
      years.set(p.academicYear, y)
    }
    return [...years.entries()].sort(([a], [b]) => a.localeCompare(b))
  }, [visible])
  const byTeacher = useMemo(() => {
    const m = new Map<string, Pref[]>()
    for (const p of visible) m.set(p.facultyId, [...(m.get(p.facultyId) ?? []), p])
    return [...m.values()].map(l => l.sort((a, b) => a.preferenceRank - b.preferenceRank)).sort((a, b) => compareNames(a[0].facultyName, b[0].facultyName))
  }, [visible])

  const seg = (on: boolean) => `px-3 py-1.5 text-xs font-700 transition-colors ${on ? 'bg-slate-800 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`

  return (
    <div className="space-y-3">
      <div className="bg-white border border-slate-200 rounded-xl shadow-xs px-4 py-3 flex items-center gap-3 flex-wrap">
        <div className="flex flex-wrap border border-slate-200 rounded-lg overflow-hidden">
          <button className={seg(view === 'subject')} onClick={() => setView('subject')}>By subject</button>
          <button className={seg(view === 'teacher')} onClick={() => setView('teacher')}>By teacher</button>
        </div>
        <div className="flex flex-wrap border border-slate-200 rounded-lg overflow-hidden">
          <button className={seg(show === 'all')} onClick={() => setShow('all')}>All {prefs.length}</button>
          <button className={seg(show === 'pending')} onClick={() => setShow('pending')}>Not approved {pendingCount}</button>
          <button className={seg(show === 'approved')} onClick={() => setShow('approved')}>Approved {prefs.length - pendingCount}</button>
        </div>
        {semesters.length > 0 && (
          <div className="flex flex-wrap border border-slate-200 rounded-lg overflow-hidden">
            <button className={seg(semFilter === 'all')} onClick={() => setSemFilter('all')}>All Semesters</button>
            {semesters.map(s => (
              <button
                key={s}
                className={seg(semFilter === s)}
                onClick={() => {
                  setSemFilter(s)
                  onSemesterChange?.(s)
                }}
              >
                Sem {s}
              </button>
            ))}
          </div>
        )}
        <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search teacher or subject…" className="text-xs border border-slate-200 rounded-lg px-3 py-1.5 w-52 focus:outline-none focus:border-[color:var(--c-600)]" />
        <button
          type="button"
          onClick={togglePreferencesOpen}
          disabled={togglingOpen}
          title={prefOpen ? 'Faculty can submit preferences (click to lock)' : 'Preferences are locked (click to open)'}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-700 transition border ${
            prefOpen
              ? 'bg-emerald-50 text-emerald-700 border-emerald-300 hover:bg-emerald-100'
              : 'bg-rose-50 text-rose-700 border-rose-300 hover:bg-rose-100'
          }`}
        >
          <span className={`w-2 h-2 rounded-full ${prefOpen ? 'bg-emerald-500 animate-pulse' : 'bg-rose-500'}`} />
          Preferences: {prefOpen ? 'OPEN' : 'CLOSED'}
        </button>
        <button
          type="button"
          onClick={toggleOverSubscription}
          disabled={togglingOverSub}
          title={allowOverSubscription ? 'Over-subscription enabled: teachers can select any subject in exp band even if slots are full (click to enforce strict slots)' : 'Strict slot caps enforced (click to allow over-subscription)'}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-700 transition border ${
            allowOverSubscription
              ? 'bg-purple-50 text-purple-700 border-purple-300 hover:bg-purple-100'
              : 'bg-slate-50 text-slate-700 border-slate-300 hover:bg-slate-100'
          }`}
        >
          <span className={`w-2 h-2 rounded-full ${allowOverSubscription ? 'bg-purple-600 animate-pulse' : 'bg-slate-400'}`} />
          Slots: {allowOverSubscription ? 'OVER-SUBSCRIPTION ALLOWED' : 'STRICT LIMIT'}
        </button>
        {pendingCount > 0 && <button disabled={busy} onClick={approveAll} className="ml-auto px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-700 disabled:opacity-40">Approve remaining ({pendingCount})</button>}
        <button disabled={xlsx.busy} onClick={downloadXlsx} title="Teachers' choices with past results" className={`${pendingCount > 0 ? '' : 'ml-auto '}inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-700 hover:bg-slate-50 disabled:opacity-40`}><Download className="w-3.5 h-3.5" /> {xlsx.busy ? 'Preparing…' : 'Download Excel'}</button>
        {xlsx.error ? <div className="w-full"><InlineError error={xlsx.error} message="We could not prepare the Excel file. Please try again." onRetry={downloadXlsx} /></div> : null}
      </div>

      {loadError != null && (
        <ErrorState
          compact
          error={loadError}
          title="Teacher preferences could not be loaded"
          message="We could not read the submitted choices for this view. Try again."
          onRetry={load}
        />
      )}
      {loading && prefs.length === 0 && <p className="text-sm text-slate-500 text-center py-10">Loading…</p>}
      {!loading && loadError == null && visible.length === 0 && (
        <div className="text-center py-12 bg-white border border-slate-200 rounded-xl p-6">
          <p className="text-sm font-600 text-slate-700">
            {semFilter === 'all'
              ? 'No faculty choices found for this academic cycle.'
              : `No choices to show for Semester ${semFilter}.`}
          </p>
          <p className="text-xs text-slate-400 mt-1">
            {semFilter !== 'all'
              ? 'Teachers may have submitted choices for another semester, or choices are still in draft.'
              : 'Faculty members have not submitted their subject choices yet.'}
          </p>
          {semFilter !== 'all' && (
            <button
              onClick={() => setSemFilter('all')}
              className="mt-3 px-3 py-1.5 rounded-lg bg-[color:var(--c-600)] text-white text-xs font-700 hover:opacity-90 transition-opacity"
            >
              View All Semesters
            </button>
          )}
        </div>
      )}

      {view === 'subject' && byYear.map(([year, subs]) => (
        <section key={year} className="space-y-2">
          <h2 className="text-[0.7857rem] font-800 uppercase tracking-wider text-slate-500 px-1">{year} · {[...subs.values()].reduce((n, l) => n + l.length, 0)} choices</h2>
          {[...subs.entries()].sort(([, a], [, b]) => a[0].subjectCode.localeCompare(b[0].subjectCode)).map(([sid, list]) => {
            const info = subjectInfo.get(sid)
            return (
              <div key={sid} className="bg-white border border-slate-200 rounded-xl shadow-xs overflow-hidden">
                <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-100 flex items-center gap-2 flex-wrap">
                  <span className="font-mono text-[0.7857rem] text-[color:var(--c-600)] font-700">{list[0].pair ? list[0].pair.short : list[0].subjectCode}</span>
                  {list[0].pair && <span className="text-[0.6429rem] font-800 uppercase tracking-wider px-1 rounded bg-[color:var(--c-500)]/12 text-[color:var(--c-700)]">Pair</span>}
                  <span className="text-sm font-600 text-slate-800">{list[0].subjectName}</span>
                  <span className="ml-auto flex flex-wrap gap-1.5 text-[0.7143rem] font-600 text-slate-600">
                    {info && <span className="px-2 py-0.5 rounded-full bg-white border border-slate-200">{perSectionText(info)} / section</span>}
                    <span title="Teachers who chose it / primary teachers this subject needs" className={`px-2 py-0.5 rounded-full border ${info?.teachersWanted && list.length >= info.teachersWanted ? 'bg-amber-50 border-amber-200 text-amber-700' : 'bg-white border-slate-200'}`}>{`${list.length}${info?.teachersWanted ? ` of ${info.teachersWanted}` : ''} teacher${(info?.teachersWanted ?? list.length) === 1 ? '' : 's'}`}</span>
                    {info && <span className={`px-2 py-0.5 rounded-full border ${info.assignedCount === info.sectionCount ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-amber-50 border-amber-200 text-amber-800'}`}>{info.assignedCount}/{info.sectionCount} sections staffed</span>}
                  </span>
                </div>
                {list[0].pair && <div className="px-4 py-1 text-[0.75rem] text-slate-500 border-b border-slate-100">{list[0].pair.members.map(m => `${m.code} ${m.name}`).join(' + ')}</div>}
                <div className="divide-y divide-slate-50">
                  {list.sort((a, b) => compareNames(a.facultyName, b.facultyName)).map(p => renderRow(p, false))}
                </div>
              </div>
            )
          })}
        </section>
      ))}

      {view === 'teacher' && (
        <div className="grid gap-2 md:grid-cols-2 items-start">
          {byTeacher.map(list => (
            <div key={list[0].facultyId} className="bg-white border border-slate-200 rounded-xl shadow-xs overflow-hidden">
              <div className="px-4 py-2 bg-slate-50 border-b border-slate-100 flex items-center gap-2">
                <span className="text-sm font-600 text-slate-800">{list[0].facultyName}</span>
                <span className="font-mono text-[0.7143rem] text-slate-400">{list[0].facultyId}</span>
                <span className="ml-auto text-[0.7143rem] text-slate-500">{list[0].allocationExperience != null ? `${list[0].allocationExperience} yrs` : 'experience not set'}</span>
              </div>
              <div className="divide-y divide-slate-50">{list.map(p => renderRow(p, true))}</div>
            </div>
          ))}
        </div>
      )}

      {/* LABS: the physical rooms a lab instructor asked for, listed below Library */}
      <section className="space-y-2 pt-2">
        <div className="flex items-center gap-2 px-1 flex-wrap">
          <FlaskConical size={14} className="text-[color:var(--c-600)]" />
          <h2 className="text-[0.7857rem] font-800 uppercase tracking-wider text-slate-500">
            LABS · Lab-room preferences{semFilter !== 'all' ? ` · Sem ${semFilter}` : semester ? ` · Sem ${semester}` : ''}
          </h2>
          <span className="text-[0.7143rem] text-slate-400">listed below Library · assign in-charges from the choices</span>
        </div>
        <HodLabAssignPanel
          key={semFilter === 'all' ? semester : semFilter}
          semester={semFilter === 'all' ? semester : semFilter}
          say={say}
          onChanged={onChanged}
          compact
        />
      </section>
    </div>
  )
}
