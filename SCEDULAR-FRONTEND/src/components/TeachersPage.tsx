import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Plus, KeyRound, Trash2, Search, Download, X, Copy, Mail, FileSpreadsheet, GraduationCap, Pencil, Send, RefreshCw, CheckCircle2, AlertTriangle, Check, ArrowUpDown, ArrowUp, ArrowDown, ShieldCheck } from 'lucide-react'
import ImportWizard from './ImportWizard'
import PastResultsEditor from './PastResultsEditor'
import { FixedPeriodsCard } from './FixedPeriodsPanel'
import { createPortal } from 'react-dom'
import Avatar from './Avatar'
import { resizeToDataUrl } from './PhotoUploader'
import { photoChanged } from './Avatar'
import { api, type Faculty, type IssuedLogin, type RegeneratePasswordsResult } from '../api'
import { compareNames } from '../utils/names'
import { DesignationSelect } from './ui'
import { ErrorState, InlineError } from './Feedback'
import { notify } from '../notify'
import { toUserMessage } from '../errors'

const inputCls = 'w-full border border-slate-200 rounded-md px-2.5 py-1.5 text-xs text-slate-800 focus:outline-none focus:border-[color:var(--c-600)] bg-white'
const labelCls = 'block text-[0.7143rem] font-700 uppercase tracking-wider text-slate-500 mb-1'

function downloadCsv(rows: IssuedLogin[]) {
  const csv = ['Teacher ID,Name,Password', ...rows.map(r => `${r.facultyId},"${r.name.replace(/"/g, '""')}",${r.password}`)].join('\n')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
  a.download = 'scedular-teacher-logins.csv'
  a.click()
  URL.revokeObjectURL(a.href)
}

/** The department's teachers: who they are, their experience band, workload limit and login. */
export default function TeachersPage({ onMail }: { onMail: (facultyId: string) => void }) {
  const [faculty, setFaculty] = useState<Faculty[]>([])
  const [logins, setLogins] = useState<Record<string, boolean>>({})
  const [loads, setLoads] = useState<Record<string, number>>({})
  const [results, setResults] = useState<Record<string, { count: number; average: number | null }>>({})
  const [editingMail, setEditingMail] = useState<string | null>(null)
  const [editingTeacher, setEditingTeacher] = useState<Faculty | null>(null)
  const [editForm, setEditForm] = useState({ name: '', designation: '', email: '', phone: '', allocationExperience: '', maxWeeklyPeriods: '22', maxDailyPeriods: '6' })
  const [q, setQ] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [loadWarn, setLoadWarn] = useState<unknown>(null)
  const [issued, setIssued] = useState<IssuedLogin[]>([])
  const [adding, setAdding] = useState(false)
  const [importing, setImporting] = useState(false)
  const [pastFor, setPastFor] = useState<Faculty | null>(null)
  const [form, setForm] = useState({ name: '', designation: 'ASSISTANT PROF', email: '', phone: '', allocationExperience: '', maxWeeklyPeriods: '22' })
  const [limit, setLimit] = useState('')

  const say = useCallback((ok: boolean, text: string) => {
    notify({ variant: ok ? 'success' : 'error', message: text, key: 'teachers-action', title: ok ? undefined : 'Could not complete that action' })
  }, [])

  const load = useCallback(async () => {
    setLoadError(null)
    try {
      const [f, l, cyc, res, tw] = await Promise.all([
        api.faculty.list(),
        api.setup.logins(),
        api.facultyAllocation.getAcademicCycle(),
        api.results.hodOverview().catch((e) => { setLoadWarn(e); return {} }),
        api.facultyAllocation.teacherWorkload().catch(() => null),
      ])
      setFaculty(f); setLogins(l); setResults(res)
      // current load = total periods taught across all running semesters
      if (tw?.teachers) {
        setLoads(Object.fromEntries(tw.teachers.map(t => [t.facultyId, t.load])))
      } else {
        const sem = cyc.allowedSemesters?.[0]
        if (sem) {
          const board = await api.facultyAllocation.getAssignBoard(sem)
          setLoads(Object.fromEntries(board.teachers.map(t => [t.facultyId, t.totalLoad ?? t.load])))
        }
      }
    } catch (e) { setLoadError(e) }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { load() }, [load])
  const reloadAll = load   // `load` is shadowed inside the table rows (a teacher's load number)

  type SortKey = 'default' | 'name-asc' | 'name-desc' | 'id-asc' | 'id-desc'
  const [sortKey, setSortKey] = useState<SortKey>('default')

  const rows = useMemo(() => {
    const t = q.trim().toLowerCase()
    const filtered = faculty.filter(f => !t || f.name.toLowerCase().includes(t) || f.id.toLowerCase().includes(t))
    const pin = (f: Faculty) => t ? 0 : f.role === 'HOD' ? 0 : f.ahod ? 1 : 2

    return [...filtered].sort((a, b) => {
      if (sortKey === 'name-asc') return compareNames(a.name, b.name)
      if (sortKey === 'name-desc') return compareNames(b.name, a.name)
      if (sortKey === 'id-asc') return a.id.localeCompare(b.id, undefined, { numeric: true })
      if (sortKey === 'id-desc') return b.id.localeCompare(a.id, undefined, { numeric: true })
      return pin(a) - pin(b) || compareNames(a.name, b.name)
    })
  }, [faculty, q, sortKey])
  const missing = faculty.filter(f => f.role !== 'HOD' && !logins[f.id]).length

  async function run(fn: () => Promise<void>) {
    setBusy(true)
    try { await fn(); await load() } catch (e) { say(false, toUserMessage(e, 'We could not complete that action. Please try again.')) } finally { setBusy(false) }
  }

  const add = () => run(async () => {
    const r = await api.setup.createTeacher({
      name: form.name.trim(), designation: form.designation.trim() || null, email: form.email.trim() || null,
      allocationExperience: form.allocationExperience === '' ? undefined : Number(form.allocationExperience),
      maxWeeklyPeriods: Number(form.maxWeeklyPeriods) || 22,
    })
    setIssued(x => [r, ...x]); setAdding(false)
    setForm({ name: '', designation: 'ASSISTANT PROF', email: '', phone: '', allocationExperience: '', maxWeeklyPeriods: '22' })
    say(true, `${r.name} added as ${r.facultyId}. Their password is shown below once.`)
  })
  const startEdit = (f: Faculty) => {
    setEditingTeacher(f)
    setEditForm({
      name: f.name || '',
      designation: f.designation || '',
      email: f.email || '',
      phone: f.phone || '',
      allocationExperience: f.allocationExperience != null ? String(f.allocationExperience) : '',
      maxWeeklyPeriods: String(f.maxWeeklyPeriods || 22),
      maxDailyPeriods: String(f.maxDailyPeriods || 6),
    })
  }
  const saveEdit = () => run(async () => {
    if (!editingTeacher) return
    await api.setup.updateTeacher(editingTeacher.id, {
      name: editForm.name.trim(),
      designation: editForm.designation.trim() || null,
      email: editForm.email.trim() || null,
      phone: editForm.phone.trim() || null,
      allocationExperience: editForm.allocationExperience === '' ? null : Number(editForm.allocationExperience),
      maxWeeklyPeriods: Number(editForm.maxWeeklyPeriods) || 22,
      maxDailyPeriods: Number(editForm.maxDailyPeriods) || 6,
    })
    const n = editForm.name.trim()
    setEditingTeacher(null)
    say(true, `Updated details for ${n}.`)
  })
  const reissue = (f: Faculty) => {
    if (window.confirm(`Issue a new password for ${f.name}? The old one stops working.`)) run(async () => { const r = await api.setup.issueLogin(f.id); setIssued(x => [r, ...x.filter(i => i.facultyId !== r.facultyId)]); say(true, `New password for ${f.name} shown below.`) })
  }
  const remove = (f: Faculty) => {
    if (window.confirm(`Remove ${f.name} (${f.id})?\n\nTheir login, subject choices and teaching assignments are deleted; the sections they taught become open again.`)) run(async () => { await api.setup.deleteTeacher(f.id); say(true, `${f.name} removed.`) })
  }
  const bulk = () => run(async () => { const r = await api.setup.issueMissingLogins(); setIssued(x => [...r.issued, ...x]); say(true, `Created ${r.issued.length} login${r.issued.length === 1 ? '' : 's'}.`) })
  // the most common limit today, shown until the HOD types another
  const common = useMemo(() => {
    const n = new Map<number, number>()
    for (const f of faculty) if (f.role !== 'HOD') n.set(f.maxWeeklyPeriods, (n.get(f.maxWeeklyPeriods) ?? 0) + 1)
    return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 22
  }, [faculty])
  const applyLimit = () => {
    const n = Number(limit || common)
    if (!Number.isInteger(n) || n < 1 || n > 40) { say(false, 'Enter a weekly limit from 1 to 40 periods.'); return }
    if (!window.confirm(`Set the weekly limit to ${n} periods for every teacher?\n\nYou can still change one teacher afterwards.`)) return
    run(async () => {
      const r = await api.setup.setWeeklyLimit(n)
      setLimit('')
      say(true, `Weekly limit is now ${r.limit} periods for ${r.teachers} teachers.${r.over.length ? ` ${r.over.length} already carry more (${r.over.slice(0, 4).map(o => `${o.name} ${o.load}`).join(', ')}${r.over.length > 4 ? ', …' : ''}); move a section off them in Assign Teachers before generating.` : ''}`)
    })
  }
  const saveField = (f: Faculty, patch: { allocationExperience?: number | null; maxWeeklyPeriods?: number }) => run(async () => { await api.setup.updateTeacher(f.id, patch) })

  const num = (v: number | null | undefined, onSave: (n: number | null) => void, min = 0, max = 60) => (
    <input key={String(v)} type="number" min={min} max={max} defaultValue={v ?? ''} placeholder="–"
      onBlur={e => {
        const val = e.target.value.trim()
        if (val === '') {
          if (v != null) onSave(null)
          return
        }
        const n = Number(val)
        if (n !== v && n >= min && n <= max) onSave(n)
      }}
      className="w-14 text-center border border-transparent hover:border-slate-200 focus:border-[color:var(--c-600)] rounded px-1 py-0.5 text-xs bg-transparent focus:bg-white focus:outline-none" />
  )

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 flex-wrap">
        <div>
          <h1 className="font-display font-800 text-lg text-[color:var(--c-600)]">Teachers</h1>
          <p className="text-[0.7857rem] text-slate-500">{faculty.length} in the department · {missing === 0 ? 'everyone has a login' : <span className="text-amber-700 font-600">{missing} without a login</span>}</p>
        </div>
        <div className="ml-auto flex items-center gap-2 flex-wrap">
          <div className="relative"><Search className="w-3.5 h-3.5 absolute left-2.5 top-2 text-slate-400" /><input value={q} onChange={e => setQ(e.target.value)} placeholder="Search…" className="pl-8 pr-3 py-1.5 text-xs border border-slate-200 rounded-lg w-44 focus:outline-none focus:border-[color:var(--c-600)] bg-white" /></div>
          <select
            value={sortKey}
            onChange={e => setSortKey(e.target.value as any)}
            className="text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 bg-white text-slate-700 font-500 focus:outline-none focus:border-[color:var(--c-600)] shadow-xs"
            title="Sort Teachers"
          >
            <option value="default">Sort: Default</option>
            <option value="name-asc">Name (A → Z)</option>
            <option value="name-desc">Name (Z → A)</option>
            <option value="id-asc">ID (ASC: FAC-001 → 077)</option>
            <option value="id-desc">ID (DESC: FAC-077 → 001)</option>
          </select>
          {missing > 0 && <button disabled={busy} onClick={bulk} className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[color:var(--c-600)]/40 text-[color:var(--c-600)] text-xs font-700 hover:bg-blue-50 disabled:opacity-40"><KeyRound className="w-3.5 h-3.5" /> Create {missing} missing login{missing === 1 ? '' : 's'}</button>}
          <button onClick={() => setImporting(true)} className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[color:var(--c-600)]/40 text-[color:var(--c-600)] text-xs font-700 hover:bg-blue-50"><FileSpreadsheet className="w-3.5 h-3.5" /> Import from Excel</button>
          <button onClick={() => setAdding(true)} className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[color:var(--c-600)] text-white text-xs font-700"><Plus className="w-3.5 h-3.5" /> Add teacher</button>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl px-4 py-2.5 flex items-center gap-3 flex-wrap">
        <p className="text-xs font-700 text-slate-700">Weekly limit for all teachers</p>
        <input type="number" min={1} max={40} value={limit || String(common)} onChange={e => setLimit(e.target.value)} className="w-16 text-center border border-slate-200 rounded-lg px-2 py-1 text-xs focus:outline-none focus:border-[color:var(--c-600)]" />
        <span className="text-[0.7857rem] text-slate-500">periods a week</span>
        <button disabled={busy} onClick={applyLimit} className="px-3 py-1 rounded-full bg-[color:var(--c-600)] text-white text-xs font-700 disabled:opacity-40">Apply to all</button>
      </div>

      {loadError != null && (
        <ErrorState
          compact
          error={loadError}
          title="Teachers could not be loaded"
          message="We could not read the department's teacher records. Try again."
          onRetry={load}
        />
      )}
      {loadWarn ? <InlineError message="Result summaries could not be loaded; the teacher list is still usable." onRetry={load} retryLabel="Reload" /> : null}

      {issued.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4">
          <div className="flex items-center gap-2 mb-2">
            <p className="text-xs font-700 text-amber-900">New logins — passwords are shown only now. Hand them over, then close this.</p>
            <button onClick={() => downloadCsv(issued)} className="ml-auto flex items-center gap-1 px-2.5 py-1 rounded-md border border-amber-300 text-amber-900 text-[0.7857rem] font-700 hover:bg-amber-100"><Download className="w-3 h-3" /> CSV</button>
            <button onClick={() => setIssued([])} className="p-1 rounded hover:bg-amber-100 text-amber-800"><X className="w-3.5 h-3.5" /></button>
          </div>
          <div className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
            {issued.map(i => (
              <div key={i.facultyId} className="flex items-center gap-2 bg-white border border-amber-100 rounded-md px-2.5 py-1.5 text-xs">
                <span className="font-600 text-slate-800 truncate">{i.name}</span>
                <span className="font-mono text-[0.7143rem] text-slate-400">{i.facultyId}</span>
                <span className="ml-auto font-mono font-700 text-[color:var(--c-600)]">{i.password}</span>
                <button title="Copy" onClick={() => navigator.clipboard?.writeText(`${i.facultyId} / ${i.password}`)} className="p-0.5 text-slate-400 hover:text-slate-700"><Copy className="w-3 h-3" /></button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? <p className="text-sm text-slate-500 text-center py-8">Loading…</p> : (
          <div className="overflow-x-auto">
          <table className="tbl text-xs min-w-[720px]">
            <thead>
              <tr>
                <th
                  onClick={() => setSortKey(k => k === 'id-asc' ? 'id-desc' : 'id-asc')}
                  className="cursor-pointer select-none hover:text-[color:var(--c-600)] transition-colors"
                  title="Click to sort by ID"
                >
                  <span className="inline-flex items-center gap-1">
                    ID
                    {sortKey === 'id-asc' ? <ArrowUp className="w-3.5 h-3.5 text-[color:var(--c-600)]" /> :
                     sortKey === 'id-desc' ? <ArrowDown className="w-3.5 h-3.5 text-[color:var(--c-600)]" /> :
                     <ArrowUpDown className="w-3 h-3 text-slate-400 opacity-60" />}
                  </span>
                </th>
                <th
                  onClick={() => setSortKey(k => k === 'name-asc' ? 'name-desc' : 'name-asc')}
                  className="cursor-pointer select-none hover:text-[color:var(--c-600)] transition-colors"
                  title="Click to sort by Name"
                >
                  <span className="inline-flex items-center gap-1">
                    Name
                    {sortKey === 'name-asc' ? <ArrowUp className="w-3.5 h-3.5 text-[color:var(--c-600)]" /> :
                     sortKey === 'name-desc' ? <ArrowDown className="w-3.5 h-3.5 text-[color:var(--c-600)]" /> :
                     <ArrowUpDown className="w-3 h-3 text-slate-400 opacity-60" />}
                  </span>
                </th>
                <th>Designation</th>
                <th className="!text-center" title="Years of experience used to decide which subjects they may choose">Experience</th>
                <th className="!text-center" title="Weekly teaching periods allowed">Weekly limit</th>
                <th className="!text-center">Load now</th>
                <th className="!text-center" title="Average pass percentage of the classes they took in past semesters">Avg pass</th>
                <th>Mail</th>
                <th>Login</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map(f => {
                const load = loads[f.id] ?? 0
                const hod = f.role === 'HOD'
                return (
                  <tr key={f.id} className="hover:bg-slate-50/70">
                    <td className="font-mono text-[0.7857rem] text-slate-500">{f.id}</td>
                    <td className="font-600 text-slate-800"><span className="inline-flex items-center gap-2"><PhotoPick f={f} onSaved={reloadAll} onError={e => say(false, toUserMessage(e, 'We could not change the photo. Please try again.'))} />{f.name}</span>{hod && <span className="ml-1.5 text-[0.6429rem] font-800 px-1.5 py-0.5 rounded bg-[color:var(--c-600)] text-white">HOD</span>}{f.ahod && !hod && <span className="ml-1.5 text-[0.6429rem] font-800 px-1.5 py-0.5 rounded bg-[color:var(--c-600)]/15 text-[color:var(--c-700)]">AHOD</span>}</td>
                    <td className="text-slate-500">{f.designation || '–'}</td>
                    <td className="text-center">{num(f.allocationExperience, n => saveField(f, { allocationExperience: n }))}</td>
                    <td className="text-center">{num(f.maxWeeklyPeriods, n => saveField(f, { maxWeeklyPeriods: n ?? undefined }), 1, 40)}</td>
                    <td className={`text-center font-700 text-slate-700`}>{load}</td>
                    <td className="text-center">{results[f.id]?.average != null ? <span title={`${results[f.id].count} subject(s)`} className="font-600 text-slate-700">{results[f.id].average}%</span> : <span className="text-slate-300">–</span>}</td>
                    <td className="whitespace-nowrap">
                      {editingMail === f.id ? (
                        <input autoFocus type="email" defaultValue={f.email ?? ''} placeholder="name@gmail.com" className="w-44 border border-slate-300 rounded-md px-2 py-1 text-xs focus:outline-none focus:border-[color:var(--c-600)]"
                          onKeyDown={e => { if (e.key === 'Escape') setEditingMail(null) }}
                          onBlur={e => { const v = e.target.value.trim(); setEditingMail(null); if (v !== (f.email ?? '')) run(async () => { await api.setup.updateTeacher(f.id, { email: v || null }); say(true, v ? `Email saved for ${f.name}.` : `Email removed for ${f.name}.`) }) }} />
                      ) : f.email ? (
                        <span className="inline-flex items-center gap-1.5">
                          <button title="Edit email" onClick={() => setEditingMail(f.id)} className="text-[0.8571rem] text-slate-600 hover:text-[color:var(--c-700)] max-w-[150px] truncate">{f.email}</button>
                          <button title={`Send mail to ${f.name}`} onClick={() => onMail(f.id)} className="p-1 rounded-md text-[color:var(--c-500)] hover:bg-[color:var(--c-500)]/10"><Mail className="w-3.5 h-3.5" /></button>
                        </span>
                      ) : (
                        <button onClick={() => setEditingMail(f.id)} className="text-[0.8571rem] text-slate-400 hover:text-[color:var(--c-700)]">+ add email</button>
                      )}
                    </td>
                    <td>{logins[f.id] ? <span className="text-emerald-700 font-600">Personal</span> : <span className="text-amber-700 font-600">none yet</span>}</td>
                    <td className="text-right whitespace-nowrap">
                      <button title="Edit teacher details" onClick={() => startEdit(f)} className="p-1.5 rounded-md hover:bg-slate-100 text-slate-500 hover:text-[color:var(--c-600)]"><Pencil className="w-3.5 h-3.5" /></button>
                      <button title={logins[f.id] ? 'Reset password' : 'Create login'} disabled={busy} onClick={() => reissue(f)} className="p-1.5 rounded-md hover:bg-slate-100 text-slate-500"><KeyRound className="w-3.5 h-3.5" /></button>
                      <button title="Past results" onClick={() => setPastFor(f)} className="p-1.5 rounded-md hover:bg-slate-100 text-slate-500"><GraduationCap className="w-3.5 h-3.5" /></button>
                      {!hod && <button title="Remove teacher" disabled={busy} onClick={() => remove(f)} className="p-1.5 rounded-md hover:bg-rose-50 text-slate-400 hover:text-rose-600"><Trash2 className="w-3.5 h-3.5" /></button>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          </div>
        )}
      </div>

      {/* bottom space so the floating assistant button never covers the card's buttons */}
      {!loading && (
        <div className="space-y-4 pb-16">
          <FixedPeriodsCard say={say} refreshKey={faculty} />
          <RegeneratePasswordsCard say={say} faculty={faculty} onDone={load} />
        </div>
      )}

      {adding && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={() => setAdding(false)}>
          <div className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-md max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <div className="px-5 py-3 border-b border-slate-100 flex items-center"><h3 className="text-sm font-700 text-slate-800">Add teacher</h3><button onClick={() => setAdding(false)} className="ml-auto p-1 rounded hover:bg-slate-100"><X className="w-4 h-4 text-slate-500" /></button></div>
            <div className="p-5 grid grid-cols-2 gap-3">
              <div className="col-span-2"><label className={labelCls}>Full name</label><input className={inputCls} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="Dr. A. Kumar" autoFocus /></div>
              <div><label className={labelCls}>Designation</label><DesignationSelect className={inputCls} value={form.designation} onChange={v => setForm({ ...form, designation: v })} /></div>
              <div><label className={labelCls}>Email (optional)</label><input className={inputCls} value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} /></div>
              <div className="col-span-2"><label className={labelCls}>Phone (optional)</label><input className={inputCls} value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} placeholder="e.g. 9876543210" /></div>
              <div><label className={labelCls}>Experience (years)</label><input type="number" min={0} className={inputCls} value={form.allocationExperience} onChange={e => setForm({ ...form, allocationExperience: e.target.value })} placeholder="decides which years they can pick" /></div>
              <div><label className={labelCls}>Weekly limit (periods)</label><input type="number" min={1} max={40} className={inputCls} value={form.maxWeeklyPeriods} onChange={e => setForm({ ...form, maxWeeklyPeriods: e.target.value })} /></div>
            </div>
            <div className="px-5 py-3 border-t border-slate-100 flex justify-end gap-2">
              <button onClick={() => setAdding(false)} className="px-4 py-1.5 rounded-lg border border-slate-200 text-xs font-600 text-slate-600">Cancel</button>
              <button disabled={busy || form.name.trim().length < 2} onClick={add} className="px-4 py-1.5 rounded-lg bg-[color:var(--c-600)] text-white text-xs font-700 disabled:opacity-40">Add & create login</button>
            </div>
          </div>
        </div>
      )}

      {editingTeacher && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={() => setEditingTeacher(null)}>
          <div className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-md max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <div className="px-5 py-3 border-b border-slate-100 flex items-center">
              <div>
                <h3 className="text-sm font-700 text-slate-800">Edit teacher · {editingTeacher.id}</h3>
                <p className="text-[0.7857rem] text-slate-500">Update name, designation, email, phone, experience and limits.</p>
              </div>
              <button onClick={() => setEditingTeacher(null)} className="ml-auto p-1 rounded hover:bg-slate-100"><X className="w-4 h-4 text-slate-500" /></button>
            </div>
            <div className="p-5 grid grid-cols-2 gap-3">
              <div className="col-span-2">
                <label className={labelCls}>Full name</label>
                <input className={inputCls} value={editForm.name} onChange={e => setEditForm({ ...editForm, name: e.target.value })} autoFocus />
              </div>
              <div>
                <label className={labelCls}>Designation</label>
                <DesignationSelect className={inputCls} value={editForm.designation} onChange={v => setEditForm({ ...editForm, designation: v })} />
              </div>
              <div>
                <label className={labelCls}>Email</label>
                <input className={inputCls} type="email" value={editForm.email} onChange={e => setEditForm({ ...editForm, email: e.target.value })} placeholder="name@college.edu" />
              </div>
              <div className="col-span-2">
                <label className={labelCls}>Phone number</label>
                <input className={inputCls} value={editForm.phone} onChange={e => setEditForm({ ...editForm, phone: e.target.value })} placeholder="e.g. 9876543210" />
              </div>
              <div>
                <label className={labelCls}>Experience (years)</label>
                <input type="number" min={0} max={60} className={inputCls} value={editForm.allocationExperience} onChange={e => setEditForm({ ...editForm, allocationExperience: e.target.value })} placeholder="–" />
              </div>
              <div>
                <label className={labelCls}>Weekly limit (periods)</label>
                <input type="number" min={1} max={40} className={inputCls} value={editForm.maxWeeklyPeriods} onChange={e => setEditForm({ ...editForm, maxWeeklyPeriods: e.target.value })} />
              </div>
              <div>
                <label className={labelCls}>Daily limit (periods)</label>
                <input type="number" min={1} max={10} className={inputCls} value={editForm.maxDailyPeriods} onChange={e => setEditForm({ ...editForm, maxDailyPeriods: e.target.value })} />
              </div>
            </div>
            <div className="px-5 py-3 border-t border-slate-100 flex justify-end gap-2">
              <button onClick={() => setEditingTeacher(null)} className="px-4 py-1.5 rounded-lg border border-slate-200 text-xs font-600 text-slate-600">Cancel</button>
              <button disabled={busy || editForm.name.trim().length < 2} onClick={saveEdit} className="px-4 py-1.5 rounded-lg bg-[color:var(--c-600)] text-white text-xs font-700 disabled:opacity-40">Save changes</button>
            </div>
          </div>
        </div>
      )}
      {pastFor && createPortal(
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={() => setPastFor(null)}>
          <div className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-5xl max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="px-5 py-3 border-b border-slate-100 flex items-center gap-2">
              <div><h3 className="text-sm font-700 text-slate-800">Past results · {pastFor.name}</h3>
                <p className="text-[0.7857rem] text-slate-500">Subjects taken in the last two semesters, the sections and the pass percentage.</p></div>
              <button onClick={() => setPastFor(null)} className="ml-auto p-1 rounded hover:bg-slate-100"><X className="w-4 h-4 text-slate-500" /></button>
            </div>
            <div className="p-5 overflow-y-auto"><PastResultsEditor facultyId={pastFor.id} onChanged={() => api.results.hodOverview().then(setResults).catch(e => setLoadWarn(e))} /></div>
          </div>
        </div>,
        document.body,
      )}
      {importing && <ImportWizard kind="teachers" onClose={() => setImporting(false)} onDone={() => load()} />}
    </div>
  )
}

/** Round picture of a teacher; clicking it lets the HOD set or replace their photo. */
function PhotoPick({ f, onSaved, onError }: { f: { id: string; name: string; photoAt?: string | null }; onSaved: () => void; onError?: (e: unknown) => void }) {
  const ref = useRef<HTMLInputElement>(null)
  async function pick(file?: File) {
    if (!file || !file.type.startsWith('image/')) return
    try { await api.photo.set(f.id, await resizeToDataUrl(file)); photoChanged(f.id); onSaved() } catch (e) { onError?.(e) }
    if (ref.current) ref.current.value = ''
  }
  return (
    <>
      <button type="button" title="Change photo" onClick={() => ref.current?.click()} className="rounded-full hover:ring-2 hover:ring-[color:var(--c-600)]/40 transition"><Avatar id={f.id} name={f.name} photoAt={f.photoAt ?? null} size={28} /></button>
      <input ref={ref} type="file" accept="image/*" className="hidden" onChange={e => pick(e.target.files?.[0])} />
    </>
  )
}

function downloadRegeneratedCsv(rows: RegeneratePasswordsResult['details']) {
  const csv = [
    'Teacher ID,Name,Email,New 8-Letter Password,Status',
    ...rows.map(r => `${r.facultyId},"${r.name.replace(/"/g, '""')}","${r.email || ''}",${r.password},${r.status}`),
  ].join('\n')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
  a.download = 'scedular-teacher-passwords.csv'
  a.click()
  URL.revokeObjectURL(a.href)
}

/** Card at the bottom of the Teachers tab: regenerates an 8-letter password and sends it to all teachers' emails */
function RegeneratePasswordsCard({
  say,
  faculty,
  onDone,
}: {
  say: (ok: boolean, text: string) => void
  faculty: Faculty[]
  onDone: () => void
}) {
  const teachers = useMemo(() => faculty.filter(f => f.role !== 'HOD'), [faculty])
  const withEmailCount = useMemo(() => teachers.filter(t => t.email && t.email.trim().length > 0).length, [teachers])
  const missingEmailCount = teachers.length - withEmailCount

  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<RegeneratePasswordsResult | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [copiedAll, setCopiedAll] = useState(false)

  async function handleRegenerate() {
    setBusy(true)
    try {
      const res = await api.setup.regenerateAndEmailPasswords()
      setResult(res)
      setConfirming(false)
      onDone()
      say(
        true,
        `Regenerated 8-letter passwords. Sent emails to ${res.emailsSent} teacher${res.emailsSent === 1 ? '' : 's'}.${res.skippedNoEmail > 0 ? ` ${res.skippedNoEmail} teacher${res.skippedNoEmail === 1 ? '' : 's'} had no email.` : ''}`
      )
    } catch (e: any) {
      say(false, toUserMessage(e, 'We could not regenerate passwords. Please try again.'))
    } finally {
      setBusy(false)
    }
  }

  function copyAllToClipboard() {
    if (!result) return
    const text = result.details
      .map(d => `${d.facultyId} - ${d.name}: ${d.password} (${d.status === 'SENT' ? 'Emailed' : d.status === 'NO_EMAIL' ? 'No email' : 'Send failed'})`)
      .join('\n')
    navigator.clipboard?.writeText(text)
    setCopiedAll(true)
    setTimeout(() => setCopiedAll(false), 2000)
  }

  function copySingle(id: string, pass: string) {
    navigator.clipboard?.writeText(pass)
    setCopiedId(id)
    setTimeout(() => setCopiedId(null), 2000)
  }

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4 shadow-xs">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-indigo-50 border border-indigo-100 flex items-center justify-center shrink-0 text-indigo-600 mt-0.5">
            <KeyRound className="w-5 h-5" />
          </div>
          <div className="flex-1 min-w-0 space-y-1.5">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm sm:text-base font-bold text-slate-900 leading-snug">
                Regenerate 8-Letter Passwords &amp; Email All Teachers
              </h3>
              <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 shrink-0">
                8-Letter Random Keys
              </span>
            </div>

            <div className="flex items-center gap-3 text-xs flex-wrap pt-0.5">
              <span className="flex items-center gap-1.5 text-slate-700 font-medium">
                <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                <strong>{withEmailCount}</strong> ready to email
              </span>
              {missingEmailCount > 0 && (
                <span className="flex items-center gap-1.5 text-amber-800 font-medium">
                  <span className="w-2 h-2 rounded-full bg-amber-500 shrink-0" />
                  <strong>{missingEmailCount}</strong> missing email (passwords displayed for CSV/copy)
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="w-full md:w-auto shrink-0 pt-1 md:pt-0">
          <button
            type="button"
            disabled={busy || teachers.length === 0}
            onClick={() => setConfirming(true)}
            className="w-full md:w-auto flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition disabled:opacity-40 shadow-sm active:scale-98"
          >
            <Send className="w-3.5 h-3.5 shrink-0" />
            <span>Regenerate 8-letter passwords &amp; email all</span>
          </button>
        </div>
      </div>

      {/* Confirmation Modal */}
      {confirming &&
        createPortal(
          <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={() => !busy && setConfirming(false)}>
            <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-md p-6 space-y-4" onClick={e => e.stopPropagation()}>
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-amber-50 border border-amber-200 text-amber-600 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-800 text-slate-800">Regenerate 8-Letter Passwords for All Teachers?</h3>
                  <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                    This will replace the login passwords of all <strong>{teachers.length}</strong> teachers with new random 8-letter passkeys.
                  </p>
                </div>
              </div>

              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 text-xs space-y-2">
                <div className="flex justify-between text-slate-700">
                  <span>Emails to send:</span>
                  <strong className="text-emerald-700">{withEmailCount} teachers</strong>
                </div>
                {missingEmailCount > 0 && (
                  <div className="flex justify-between text-slate-700">
                    <span>No email set:</span>
                    <strong className="text-amber-700">{missingEmailCount} teachers (manual handover)</strong>
                  </div>
                )}
                <p className="text-[0.7143rem] text-slate-500 pt-1 border-t border-slate-200">
                  Each email contains the teacher's Login ID and their new 8-letter password. You can also download a CSV of all credentials.
                </p>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirming(false)}
                  className="px-4 py-2 rounded-lg border border-slate-200 text-xs font-600 text-slate-600 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleRegenerate}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-700 transition disabled:opacity-40"
                >
                  {busy ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  {busy ? 'Regenerating & sending…' : 'Yes, regenerate & email all'}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Result Display Modal */}
      {result &&
        createPortal(
          <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={() => setResult(null)}>
            <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-3xl max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()}>
              <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-800 text-slate-800">New 8-Letter Credentials Generated</h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {result.emailsSent} emailed successfully · {result.skippedNoEmail} without email · {result.failedEmails} failed delivery
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={copyAllToClipboard}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-600 text-slate-700 hover:bg-slate-50 transition"
                  >
                    {copiedAll ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedAll ? 'Copied!' : 'Copy All'}
                  </button>
                  <button
                    onClick={() => downloadRegeneratedCsv(result.details)}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-50 border border-indigo-200 text-xs font-700 text-indigo-700 hover:bg-indigo-100 transition"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download CSV
                  </button>
                  <button onClick={() => setResult(null)} className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-400 hover:text-slate-600">
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="p-6 overflow-y-auto space-y-3">
                <div className="bg-slate-50 border border-slate-200 rounded-xl overflow-hidden">
                  <div className="overflow-x-auto">
                  <table className="w-full min-w-[560px] text-xs text-left">
                    <thead className="bg-slate-100 text-slate-600 uppercase text-[0.6875rem] font-700">
                      <tr>
                        <th className="px-3.5 py-2">ID</th>
                        <th className="px-3.5 py-2">Name</th>
                        <th className="px-3.5 py-2">Email</th>
                        <th className="px-3.5 py-2">8-Letter Password</th>
                        <th className="px-3.5 py-2">Email Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {result.details.map(d => (
                        <tr key={d.facultyId} className="hover:bg-white">
                          <td className="px-3.5 py-2 font-mono text-slate-500">{d.facultyId}</td>
                          <td className="px-3.5 py-2 font-600 text-slate-800">{d.name}</td>
                          <td className="px-3.5 py-2 text-slate-500">{d.email || <span className="text-slate-400 italic">No email</span>}</td>
                          <td className="px-3.5 py-2">
                            <span className="inline-flex items-center gap-1.5 font-mono font-700 text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded border border-indigo-100">
                              {d.password}
                              <button
                                type="button"
                                title="Copy password"
                                onClick={() => copySingle(d.facultyId, d.password)}
                                className="text-slate-400 hover:text-slate-700"
                              >
                                {copiedId === d.facultyId ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                              </button>
                            </span>
                          </td>
                          <td className="px-3.5 py-2">
                            {d.status === 'SENT' ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[0.6875rem] font-700 bg-emerald-50 text-emerald-700 border border-emerald-200">
                                <CheckCircle2 className="w-3 h-3" /> Emailed
                              </span>
                            ) : d.status === 'NO_EMAIL' ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[0.6875rem] font-700 bg-amber-50 text-amber-700 border border-amber-200">
                                Handover
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[0.6875rem] font-700 bg-rose-50 text-rose-700 border border-rose-200" title={d.error}>
                                Failed
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  </div>
                </div>
              </div>

              <div className="px-6 py-3 border-t border-slate-100 flex justify-end">
                <button
                  type="button"
                  onClick={() => setResult(null)}
                  className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-900 text-white text-xs font-700 transition"
                >
                  Done
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  )
}
