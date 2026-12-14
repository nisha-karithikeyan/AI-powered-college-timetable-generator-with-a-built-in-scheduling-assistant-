import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CalendarOff, Check, ChevronDown, Download, FileText, Handshake, Send, Trash2, UserCheck, X } from 'lucide-react'
import { api, downloadFile, leaveAutoApi, LEAVE_FOCUS_KEY, type Faculty, type LeaveAutoResult, type LeaveCandidate, type LeaveDetail, type LeaveListItem, type LeaveSlotView, type LeaveSummary, type LeaveStatus } from '../api'
import type { Page } from '../types'
import { Btn, PillTabs } from './ui'
import { AutoTag } from './LeaveCalendar'
import { ErrorState, InlineError } from './Feedback'
import { toUserMessage } from '../errors'
import { notifySuccess } from '../notify'

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
const fmt = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })
const fmtLong = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' })
const range = (a: string, b: string) => (a === b ? fmtLong(a) : `${fmtLong(a)} → ${fmtLong(b)}`)
const periods = (s: { startPeriod: number; endPeriod: number }) => (s.startPeriod === s.endPeriod ? `P${s.startPeriod}` : `P${s.startPeriod}–${s.endPeriod}`)
const bare = (n: string) => n.replace(/^(mrs|mr|ms|dr|prof)\.?\s*/i, '').trim()
const byNumeric = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })

const STATUS: Record<LeaveStatus, { label: string; cls: string }> = {
  PENDING: { label: 'Waiting for HOD', cls: 'bg-amber-100 text-amber-800' },
  APPROVED: { label: 'Approved', cls: 'bg-emerald-100 text-emerald-800' },
  REJECTED: { label: 'Not approved', cls: 'bg-rose-100 text-rose-800' },
  CANCELLED: { label: 'Cancelled', cls: 'bg-slate-200 text-slate-600' },
}
const Badge = ({ s }: { s: LeaveStatus }) => <span className={`px-2.5 py-0.5 rounded-full text-[0.7857rem] font-700 ${STATUS[s].cls}`}>{STATUS[s].label}</span>

const card = 'glass-white p-4'
const input = 'rounded-xl bg-white/70 ring-1 ring-slate-300 px-3 py-2 text-[0.9286rem] text-slate-800 focus:outline-none focus:ring-2 focus:ring-[color:var(--c-500)]'

/** classes of one day, grouped by section, so each section's classes sit together */
function groupBySection<T extends { date: string; sectionId: string }>(slots: T[]) {
  const days = [...new Set(slots.map(s => s.date))].sort()
  return days.map(date => {
    const rows = slots.filter(s => s.date === date)
    return { date, sections: [...new Set(rows.map(r => r.sectionId))].sort(byNumeric).map(sectionId => ({ sectionId, rows: rows.filter(r => r.sectionId === sectionId) })) }
  })
}

/** classes grouped by date, keeping the order given by the backend (period, then section) */
function groupByDate<T extends { date: string }>(slots: T[]) {
  const days = [...new Set(slots.map(s => s.date))].sort()
  return days.map(date => ({ date, rows: slots.filter(s => s.date === date) }))
}

/** Free teachers, best first: same section (another subject), same subject, then anyone free. */
function candidateGroups(candidates: LeaveCandidate[]) {
  const groups = [
    { label: 'Same section · other subject', items: candidates.filter(c => c.staffOfSection && !c.coTeacher) },
    { label: 'Same section · this subject', items: candidates.filter(c => c.coTeacher) },
    { label: 'Teaches this subject', items: candidates.filter(c => !c.staffOfSection && c.sameSubject) },
    { label: 'Other free teachers', items: candidates.filter(c => !c.staffOfSection && !c.sameSubject) },
  ]
  return groups.filter(g => g.items.length > 0)
}

/* ───────────────────────── request form (teacher; the HOD can record one for a teacher) ───────────────────────── */
function RequestForm({ asHod, onSent }: { asHod: boolean; onSent: () => void }) {
  const [teachers, setTeachers] = useState<Faculty[]>([])
  const [who, setWho] = useState('')
  const [from, setFrom] = useState(today())
  const [to, setTo] = useState(today())
  const [reason, setReason] = useState('')
  const [letter, setLetter] = useState('')
  const [edited, setEdited] = useState(false)
  const [slots, setSlots] = useState<LeaveSlotView[] | null>(null)
  const [ready, setReady] = useState(true)
  const [loadingClasses, setLoadingClasses] = useState(false)
  const [asked, setAsked] = useState<Record<string, string[]>>({})
  const [tab, setTab] = useState<'letter' | 'substitutes'>('letter')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<unknown>(null)
  const [done, setDone] = useState('')
  const requestSeq = useRef(0)

  // Load teachers list for HOD
  useEffect(() => {
    if (asHod) api.faculty.list().then(f => setTeachers(f.filter(x => x.role !== 'HOD'))).catch(e => setErr(e))
  }, [asHod])

  // Ensure 'to' date is not before 'from'
  useEffect(() => { if (to < from) setTo(from) }, [from, to])

  // Check the classes automatically whenever the teacher or dates change.
  const loadClasses = useCallback(async () => {
    if (asHod && !who) { setSlots(null); setReady(true); setLoadingClasses(false); return }
    const seq = ++requestSeq.current
    setErr(null)
    setLoadingClasses(true)
    try {
      const r = await api.leave.preview(from, to, asHod ? who : undefined)
      if (seq !== requestSeq.current) return
      if (r.overlapsLeaveId) {
        setSlots([])
        setErr('There is already a leave request for some of these dates. Open "My leaves" to see it.')
        return
      }
      setSlots(r.slots)
      setReady(r.timetableReady)
    } catch (e) {
      if (seq === requestSeq.current) setErr(e)
    } finally {
      if (seq === requestSeq.current) setLoadingClasses(false)
    }
  }, [asHod, who, from, to])

  useEffect(() => { loadClasses() }, [loadClasses])
  useEffect(() => { setAsked({}) }, [from, to, who])

  // Keep the formal letter in sync with the reason unless the teacher has edited it.
  useEffect(() => {
    if (edited || (asHod && !who)) return
    const t = setTimeout(() => {
      api.leave.letter(from, to, reason, asHod ? who : undefined).then(r => {
        if (!edited) setLetter(r.letter)
      }).catch(e => setErr(e))
    }, 250)
    return () => clearTimeout(t)
  }, [reason, from, to, edited, asHod, who])

  const restoreLetter = async () => {
    if (asHod && !who) return
    setErr(null)
    try {
      const r = await api.leave.letter(from, to, reason, asHod ? who : undefined)
      setLetter(r.letter)
      setEdited(false)
    } catch (e) { setErr(e) }
  }

  const send = async () => {
    setErr(null)
    if (asHod && !who) { setErr('Choose the teacher first.'); return }
    if (reason.trim().length < 3) { setErr('Write a short reason for the leave.'); return }
    if (!letter.trim()) { setErr('The leave letter cannot be empty.'); return }
    setBusy(true)
    try {
      await api.leave.create({ fromDate: from, toDate: to, reason: reason.trim(), letter: letter.trim(), proposed: asked, facultyId: asHod ? who : undefined })
      setDone('Leave request sent to the HOD.')
      setSlots(null); setLetter(''); setReason(''); setAsked({}); setEdited(false); onSent()
    } catch (e) { setErr(e) } finally { setBusy(false) }
  }

  const groups = useMemo(() => groupBySection(slots ?? []), [slots])
  const selected = Object.values(asked).filter(v => v.length > 0).length

  return (
    <div className="space-y-4">
      <div className={`${card} space-y-3`}>
        <h2 className="font-display font-700 text-[1.0714rem] text-[color:var(--c-600)] flex items-center gap-2">
          <FileText size={16} /> {asHod ? 'Record a leave for a teacher' : 'Request leave'}
        </h2>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 items-end">
          {asHod && (
            <label className="text-[0.7857rem] font-700 text-slate-500 uppercase tracking-wide">Teacher
              <select value={who} onChange={e => setWho(e.target.value)} className={`${input} block mt-1 w-full`}>
                <option value="">Choose…</option>
                {teachers.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </label>
          )}
          <label className="text-[0.7857rem] font-700 text-slate-500 uppercase tracking-wide">From
            <input type="date" min={today()} value={from} onChange={e => setFrom(e.target.value)} className={`${input} block mt-1 w-full`} />
          </label>
          <label className="text-[0.7857rem] font-700 text-slate-500 uppercase tracking-wide">To
            <input type="date" min={from} value={to} onChange={e => setTo(e.target.value)} className={`${input} block mt-1 w-full`} />
          </label>
          <label className="text-[0.7857rem] font-700 text-slate-500 uppercase tracking-wide sm:col-span-2">Reason
            <input value={reason} onChange={e => setReason(e.target.value)} maxLength={300} placeholder="e.g. a family function, medical check-up" className={`${input} block mt-1 w-full`} />
          </label>
        </div>

        {err ? <InlineError error={err} message={typeof err === 'string' ? err : toUserMessage(err, 'We could not prepare this leave request. Please try again.')} /> : null}
        {done && <p className="text-[0.8929rem] font-600 text-emerald-800 bg-emerald-50 ring-1 ring-emerald-200 rounded-lg px-3 py-2">{done}</p>}
      </div>

      <div className="flex items-center gap-3 flex-wrap">
        <PillTabs
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'letter', label: 'Edit letter' },
            { id: 'substitutes', label: 'Substitution teacher' },
          ]}
        />
        {tab === 'letter' && (
          <button
            type="button"
            className="text-[0.8214rem] font-700 text-[color:var(--c-600)] hover:underline disabled:opacity-50"
            disabled={busy || (asHod && !who)}
            onClick={restoreLetter}
          >
            Restore standard letter
          </button>
        )}
      </div>

      {tab === 'letter' ? (
        <div className={`${card} space-y-2`}>
          <textarea
            value={letter}
            onChange={e => { setLetter(e.target.value); setEdited(true) }}
            maxLength={3000}
            rows={16}
            aria-label="Leave letter to HOD"
            placeholder="The formal leave letter will appear here…"
            className={`${input} block w-full resize-y leading-6 font-sans text-slate-800`}
          />
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Edit anything you want the HOD to read.</span>
            <span>{letter.length}/3000</span>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {asHod && !who ? (
            <div className={`${card} text-[0.9286rem] text-slate-600`}>Choose a teacher to see their classes.</div>
          ) : loadingClasses ? (
            <div className={`${card} text-[0.9286rem] text-slate-600`}>Checking classes…</div>
          ) : slots === null ? (
            <div className={`${card} text-[0.9286rem] text-slate-600`}>Choose the dates to check classes.</div>
          ) : slots.length === 0 ? (
            <div className={`${card} text-[0.9286rem] text-slate-600`}>
              {ready ? 'No classes on these dates. You can still send the request.' : 'The timetable has not been generated yet. You can still send the request.'}
            </div>
          ) : (
            <>
              <p className="text-[0.8571rem] text-slate-500">
                {selected > 0 ? `${selected} substitute${selected === 1 ? '' : 's'} chosen.` : 'Choose a substitute for any class you want covered. The HOD can also assign later.'}
              </p>
              {groups.map(g => (
                <div key={g.date} className={`${card} space-y-2`}>
                  <p className="font-display font-700 text-[0.9286rem] text-[color:var(--c-600)] uppercase tracking-wide">{fmt(g.date)}</p>
                  {g.sections.map(sec => (
                    <div key={sec.sectionId} className="rounded-xl bg-white/50 ring-1 ring-white/70 p-3 space-y-2">
                      <p className="text-[0.8214rem] font-800 tracking-widest text-slate-500 uppercase">Section {sec.sectionId}</p>
                      {sec.rows.map(s => (
                        <div key={s.key} className="flex items-center gap-2 flex-wrap py-1.5 border-t border-slate-200/60 first:border-t-0 first:pt-0">
                          <p className="text-[0.9286rem] font-600 text-slate-800 min-w-[10rem]">{periods(s)} · {s.subjectName}{s.blockType === 'LAB' ? ' (lab)' : ''}</p>
                          {s.candidates.length === 0 ? (
                            <span className="text-[0.8214rem] text-rose-600">Nobody free — the HOD will arrange</span>
                          ) : (
                            <select
                              value={asked[s.key]?.[0] ?? ''}
                              onChange={e => { const v = e.target.value; setAsked(a => ({ ...a, [s.key]: v ? [v] : [] })) }}
                              className={`${input} !py-1 flex-1 min-w-[12rem]`}
                            >
                              <option value="">Choose substitute</option>
                              {candidateGroups(s.candidates).map(group => (
                                <optgroup key={group.label} label={group.label}>
                                  {group.items.map(c => <option key={c.facultyId} value={c.facultyId}>{bare(c.name)}{c.proposed ? ' · requested' : ''}</option>)}
                                </optgroup>
                              ))}
                            </select>
                          )}
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              ))}
            </>
          )}
        </div>
      )}

      <div className="flex justify-end">
        <Btn onClick={send} disabled={busy} className="!px-6 !py-2.5 text-sm font-700 shadow-md">
          <Send size={15} /> {asHod ? 'Record leave request' : 'Send leave request to HOD'}
        </Btn>
      </div>
    </div>
  )
}

/* ───────────────────────── a teacher's own requests ───────────────────────── */
function MyLeaves({ reload, tick, focusId }: { reload: () => void; tick: number; focusId?: number | null }) {
  const [rows, setRows] = useState<LeaveListItem[] | null>(null)
  const [open, setOpen] = useState<number | null>(focusId ?? null)
  const [detail, setDetail] = useState<LeaveDetail | null>(null)
  const [err, setErr] = useState<unknown>(null)
  const load = useCallback(() => api.leave.list().then(setRows).catch(e => setErr(e)), [])
  useEffect(() => { load() }, [load, tick])
  useEffect(() => { setDetail(null); if (open != null) api.leave.get(open).then(setDetail).catch(e => setErr(e)) }, [open, tick])
  const cancel = async (id: number) => {
    if (!window.confirm('Cancel this leave? Anyone assigned to take your classes will be told.')) return
    try { await api.leave.cancel(id); setOpen(null); load(); reload() } catch (e) { setErr(e) }
  }
  if (!rows) return err ? <ErrorState compact error={err} title="Your leaves could not be loaded" message="We could not read your leave requests. Try again." onRetry={load} /> : <p className="text-slate-500 text-sm">Loading…</p>
  if (rows.length === 0) return <div className={`${card} text-center text-[0.9286rem] text-slate-500`}>You have not sent any leave letters yet.</div>
  return (
    <div className="space-y-3">
      {err ? <InlineError message="Some leave details could not be refreshed." onRetry={load} retryLabel="Reload" /> : null}
      {rows.map(l => (
        <div key={l.id} className={card}>
          <button className="w-full text-left flex items-center gap-3 flex-wrap" onClick={() => setOpen(open === l.id ? null : l.id)}>
            <div className="flex-1 min-w-0">
              <p className="font-700 text-[1rem] text-slate-800">{range(l.fromDate, l.toDate)}</p>
              <p className="text-[0.8929rem] text-slate-500 truncate">{l.reason}</p>
            </div>
            <span className="text-[0.8571rem] text-slate-600">{l.coverage.total ? `${l.coverage.covered} of ${l.coverage.total} classes covered` : 'no classes'}</span>
            <Badge s={l.status} />
            <ChevronDown size={16} className={`text-slate-400 transition ${open === l.id ? 'rotate-180' : ''}`} />
          </button>
          {open === l.id && detail && (
            <div className="mt-3 space-y-3 slide-down">
              {detail.hodNote && <p className="text-[0.8929rem] rounded-lg bg-white/60 px-3 py-2"><b>HOD's note:</b> {detail.hodNote}</p>}
              {groupBySection(detail.slots).map(g => (
                <div key={g.date}>
                  <p className="text-[0.8571rem] font-800 text-[color:var(--c-600)]">{fmt(g.date)}</p>
                  {g.sections.map(sec => sec.rows.map(s => (
                    <p key={s.key} className="text-[0.8929rem] text-slate-700 py-0.5">
                      <b>{sec.sectionId}</b> · {periods(s)} · {s.subjectName}{s.blockType === 'LAB' ? ' (lab)' : ''} →{' '}
                      {s.substitute ? <><span className="font-700 text-emerald-700">{s.substitute.name}</span>{s.autoAssigned && <AutoTag className="ml-1.5" />}</>
                        : <span className={s.missed ? 'text-rose-700' : 'text-slate-500'}>{detail.status === 'REJECTED' || detail.status === 'CANCELLED' ? 'not needed' : s.missed ? 'began without a substitute' : 'waiting for a substitute'}</span>}
                    </p>
                  )))}
                </div>
              ))}
              {(l.status === 'PENDING' || l.status === 'APPROVED') && l.toDate >= (detail.today ?? today()) && (
                <div className="flex justify-end"><Btn variant="outline" onClick={() => cancel(l.id)}><X size={14} /> Cancel this leave</Btn></div>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}

/* ───────────────────────── score, duties and who worked for whom ───────────────────────── */
function Score({ tick }: { tick: number }) {
  const [s, setS] = useState<LeaveSummary | null>(null)
  const [err, setErr] = useState<unknown>(null)
  const load = useCallback(() => { setErr(null); api.leave.summary().then(setS).catch(e => { setS(null); setErr(e) }) }, [])
  useEffect(() => { load() }, [load, tick])
  if (err) return <ErrorState compact error={err} title="Your leave score could not be loaded" message="We could not read your leave summary. Try again." onRetry={load} />
  if (!s) return <p className="text-slate-500 text-sm">Loading…</p>
  const stat = (label: string, value: number | string, sub: string) => (
    <div className="glass-main rounded-2xl p-4"><p className="text-[0.75rem] font-700 tracking-[0.12em] uppercase text-slate-500">{label}</p><p className="font-display font-800 text-[1.8571rem] text-[color:var(--c-600)] leading-tight">{value}</p><p className="text-[0.8571rem] text-slate-500">{sub}</p></div>
  )
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        {stat('Leave taken', s.leaves.days, `working day${s.leaves.days === 1 ? '' : 's'} · ${s.leaves.requests} approved request${s.leaves.requests === 1 ? '' : 's'}`)}
        {stat('Classes you covered', s.covering.periods, `period${s.covering.periods === 1 ? '' : 's'} taken for ${s.covering.forPeople.length} colleague${s.covering.forPeople.length === 1 ? '' : 's'}`)}
        {stat('Covered for you', s.coveredForMe.reduce((n, p) => n + p.periods, 0), `period${s.coveredForMe.reduce((n, p) => n + p.periods, 0) === 1 ? '' : 's'} taken by ${s.coveredForMe.length} colleague${s.coveredForMe.length === 1 ? '' : 's'}`)}
      </div>

      <div className={card}>
        <h3 className="font-700 text-[0.9643rem] text-slate-800 flex items-center gap-2"><UserCheck size={15} /> Your substitution classes coming up</h3>
        {s.upcomingDuties.length === 0 ? <p className="text-[0.8929rem] text-slate-500 mt-1">None right now.</p> : (
          <ul className="mt-2 space-y-1.5">
            {s.upcomingDuties.map(d => (
              <li key={d.id} className="text-[0.9286rem] text-slate-700 rounded-lg bg-white/60 px-3 py-2">
                <b>{fmt(d.date)}</b> · {periods(d)} · section <b>{d.sectionId}</b> · {d.subject}{d.blockType === 'LAB' ? ' (lab)' : ''} — <span className="text-[color:var(--c-700)] font-700">in place of {d.inPlaceOfName}</span>{d.auto && <AutoTag className="ml-1.5" />}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className={card}>
          <h3 className="font-700 text-[0.9643rem] text-slate-800 flex items-center gap-2"><Handshake size={15} /> You worked for</h3>
          <p className="text-[0.8571rem] text-slate-500 mt-0.5">When you ask for leave, these colleagues are marked in the list so you can request them in return.</p>
          {s.covering.forPeople.length === 0 ? <p className="text-[0.8929rem] text-slate-500 mt-2">Nobody yet.</p> : (
            <ul className="mt-2 divide-y divide-slate-200/70">
              {s.covering.forPeople.map(p => <li key={p.facultyId} className="py-1.5 flex justify-between gap-2 text-[0.9286rem]"><span className="font-600 text-slate-800">{p.name}</span><span className="text-slate-500">{p.periods} period{p.periods === 1 ? '' : 's'} · {p.dates.map(fmt).join(', ')}</span></li>)}
            </ul>
          )}
        </div>
        <div className={card}>
          <h3 className="font-700 text-[0.9643rem] text-slate-800">Who covered for you</h3>
          {s.coveredForMe.length === 0 ? <p className="text-[0.8929rem] text-slate-500 mt-2">Nobody yet.</p> : (
            <ul className="mt-2 divide-y divide-slate-200/70">
              {s.coveredForMe.map(p => <li key={p.facultyId} className="py-1.5 flex justify-between gap-2 text-[0.9286rem]"><span className="font-600 text-slate-800">{p.name}</span><span className="text-slate-500">{p.periods} period{p.periods === 1 ? '' : 's'} · {p.dates.map(fmt).join(', ')}</span></li>)}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}

/* ───────────────────────── HOD: per-slot picker row (needs its own state) ───────────────────────── */
function SlotRow({ s, d, open, busy, act }: {
  s: import('../api').LeaveDetail['slots'][number]
  d: import('../api').LeaveDetail
  open: boolean
  busy: boolean
  act: (fn: () => Promise<import('../api').LeaveDetail>) => void
}) {
  const groups = candidateGroups(s.candidates)
  const suggested = s.candidates.find(c => c.proposed) ?? s.proposed?.[0]
  const currentVal = s.substitute?.facultyId ?? suggested?.facultyId ?? ''
  const [pendingPick, setPendingPick] = useState(currentVal)
  return (
    <div className="py-2.5 first:pt-0">
      <div className="flex items-center gap-2 flex-wrap mb-1.5">
        <span className="text-[0.75rem] font-800 tracking-widest text-slate-500 uppercase bg-slate-100 rounded px-1.5 py-0.5">Section {s.sectionId}</span>
        <span className="text-[0.9286rem] font-600 text-slate-800">{periods(s)} · {s.subjectName}{s.blockType === 'LAB' ? ' (lab)' : ''}</span>
        {s.substitute && (
          <span className="flex items-center gap-1.5 rounded-full bg-emerald-100 text-emerald-800 text-[0.8214rem] font-700 pl-2 pr-2.5 py-0.5">
            <Check size={11} /> {bare(s.substitute.name)}{s.autoAssigned && <AutoTag />}
          </span>
        )}
        {!s.substitute && s.missed && open && <span className="rounded-full bg-rose-100 text-rose-800 text-[0.8214rem] font-700 px-2.5 py-0.5">Began without substitute</span>}
      </div>
      {open && s.date >= today() && !(s.missed && !s.substitute) && (
        <div className="flex items-center gap-2 flex-wrap">
          {suggested && !s.substitute && (
            <span className="text-[0.8214rem] text-[color:var(--c-700)] font-600">Suggested: <b>{bare(suggested.name)}</b></span>
          )}
          <select
            value={pendingPick || currentVal}
            disabled={busy || s.candidates.length === 0}
            onChange={e => setPendingPick(e.target.value)}
            className={`${input} !py-1 flex-1 min-w-[13rem]`}
          >
            <option value="">— pick a substitute teacher —</option>
            {groups.map(group => (
              <optgroup key={group.label} label={group.label}>
                {group.items.map(c => <option key={c.facultyId} value={c.facultyId}>{bare(c.name)}{c.proposed ? ' · requested' : ''}</option>)}
              </optgroup>
            ))}
          </select>
          <Btn
            disabled={busy || !pendingPick || pendingPick === currentVal}
            onClick={() => { if (pendingPick) act(() => api.leave.assign(d.id, s.key, pendingPick)) }}
          >
            <Check size={13} /> Assign
          </Btn>
          {s.substitute && (
            <button title="Remove substitute" onClick={() => act(() => api.leave.unassign(d.id, s.key))} className="text-rose-600 hover:text-rose-800 text-[0.8214rem] font-600">Remove</button>
          )}
        </div>
      )}
    </div>
  )
}

/* ───────────────────────── HOD: inbox with the assignment board ───────────────────────── */
function Inbox({ tick, bump, focusId, onDateChange }: { tick: number; bump: () => void; focusId?: number | null; onDateChange?: (d: string) => void }) {
  const [rows, setRows] = useState<LeaveListItem[] | null>(null)
  const [sel, setSel] = useState<number | null>(null)
  const [d, setD] = useState<LeaveDetail | null>(null)
  const [err, setErr] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [showLetter, setShowLetter] = useState(false)
  const [autoRes, setAutoRes] = useState<LeaveAutoResult | null>(null)

  const loadList = useCallback(() => api.leave.list().then(r => { setRows(r); setSel(cur => cur ?? r[0]?.id ?? null) }).catch(e => setErr(e)), [])
  useEffect(() => { loadList() }, [loadList, tick])
  useEffect(() => { if (focusId) setSel(focusId) }, [focusId])
  useEffect(() => {
    setD(null); setNote('')
    if (sel != null) api.leave.get(sel).then(d => { setD(d); onDateChange?.(d.fromDate) }).catch(e => setErr(e))
  }, [sel, tick])
  useEffect(() => { setAutoRes(null) }, [sel])
  // the HOD's "Auto-assign substitutes": the same rules as the 10:00 run, only for classes that have nobody
  const runAuto = async (id: number) => {
    setErr(null); setBusy(true)
    try { const r = await leaveAutoApi.autoAssign(id); setD(r.leave); setAutoRes(r.result); await loadList(); bump() }
    catch (e) { setErr(e) } finally { setBusy(false) }
  }

  const act = async (fn: () => Promise<LeaveDetail>) => {
    setErr(null); setBusy(true)
    try { setD(await fn()); await loadList(); bump() } catch (e) { setErr(e); if (sel != null) api.leave.get(sel).then(setD).catch(e2 => setErr(e2)) } finally { setBusy(false) }
  }
  if (!rows) return err ? <ErrorState compact error={err} title="Leave requests could not be loaded" message="We could not read the leave inbox. Try again." onRetry={loadList} /> : <p className="text-slate-500 text-sm">Loading…</p>
  if (rows.length === 0) return <div className={`${card} text-center text-[0.9286rem] text-slate-500`}>No leave letters yet. When a teacher sends one, it appears here (and in your messages and email).</div>

  const groups = d ? groupByDate(d.slots) : []
  const open = d && d.status !== 'REJECTED' && d.status !== 'CANCELLED'
  return (
    <div className="grid gap-4 lg:grid-cols-[17rem_1fr] items-start">
      <div className="space-y-2">
        {rows.map(l => (
          <button key={l.id} onClick={() => setSel(l.id)} className={`w-full text-left rounded-2xl p-3 transition ${sel === l.id ? 'glass-main ring-2 ring-[color:var(--accent)]' : 'glass-main hover:-translate-y-0.5'}`}>
            <div className="flex items-center justify-between gap-2"><p className="font-700 text-[0.9286rem] text-slate-800 truncate">{l.facultyName}</p><Badge s={l.status} /></div>
            <p className="text-[0.8571rem] text-slate-600 mt-0.5">{range(l.fromDate, l.toDate)}</p>
            <p className="text-[0.8214rem] text-slate-500">{l.coverage.total ? `${l.coverage.covered} of ${l.coverage.total} classes covered` : 'no classes'}</p>
          </button>
        ))}
      </div>

      <div className="space-y-3 min-w-0">
        {!d ? <p className="text-slate-500 text-sm">Loading…</p> : (
          <>
            <div className={`${card} space-y-2`}>
              <div className="flex items-center gap-2 flex-wrap">
                <p className="font-display font-700 text-[1.1429rem] text-[color:var(--c-600)]">{d.facultyName}</p><Badge s={d.status} />
                <span className="text-[0.8929rem] text-slate-600">{range(d.fromDate, d.toDate)}</span>
                <span className="ml-auto text-[0.8571rem] font-700 text-slate-700">{d.coverage.covered} of {d.coverage.total} classes covered</span>
              </div>
              <div className="h-1.5 rounded-full bg-slate-200/80 overflow-hidden"><div className="h-full rounded-full bg-[color:var(--c-500)] transition-all" style={{ width: `${d.coverage.total ? (100 * d.coverage.covered) / d.coverage.total : 100}%` }} /></div>
              <p className="text-[0.8929rem] text-slate-600"><b>Reason:</b> {d.reason}</p>
              
              {d.hodNote && <p className="text-[0.8929rem]"><b>Your note:</b> {d.hodNote}</p>}
            </div>
            {err ? <InlineError message="This leave detail could not be refreshed." onRetry={() => { if (sel != null) api.leave.get(sel).then(setD).catch(e2 => setErr(e2)) }} retryLabel="Reload" /> : null}

            {d.slots.length === 0 && <div className={`${card} text-[0.9286rem] text-slate-600`}>{d.facultyName} has no classes on these dates, so there is nothing to assign.</div>}
            {open && d.slots.length > 0 && d.toDate >= (d.today ?? today()) && (
              <AutoPanel d={d} busy={busy} onRun={() => runAuto(d.id)} result={autoRes} />
            )}
            {groups.map(g => (
              <div key={g.date} className={`${card} space-y-2`}>
                <p className="font-display font-700 text-[0.9286rem] text-[color:var(--c-600)] uppercase tracking-wide">{fmt(g.date)}</p>
                <div className="divide-y divide-slate-200/70">
                  {g.rows.map(s => <SlotRow key={s.key} s={s} d={d} open={!!open} busy={busy} act={act} />)}
                </div>
              </div>
            ))}

            {(d.status === 'PENDING' || d.status === 'APPROVED') && (
              <div className={`${card} space-y-2`}>
                <input value={note} onChange={e => setNote(e.target.value)} maxLength={300} placeholder="Note to the teacher (optional)" className={`${input} w-full`} />
                <div className="flex gap-2 justify-end flex-wrap items-center">
                  <Btn
                    variant="outline"
                    disabled={busy}
                    onClick={async () => {
                      if (!window.confirm(`Permanently delete leave #${d.id} for ${d.facultyName}? This will remove all assigned substitutions.`)) return
                      try {
                        setBusy(true)
                        await api.leave.delete(d.id)
                        setD(null)
                        setSel(null)
                        await loadList()
                        bump()
                      } catch (e: any) {
                        setErr(e)
                      } finally {
                        setBusy(false)
                      }
                    }}
                    className="!text-rose-600 hover:!bg-rose-50 !border-rose-200"
                  >
                    <Trash2 size={14} /> Delete leave
                  </Btn>
                  <Btn variant="outline" disabled={busy} onClick={() => { if (window.confirm('Reject this leave? Any substitutes already assigned will be cancelled and told.')) act(() => api.leave.decide(d.id, 'REJECT', note || undefined)) }}><X size={14} /> Reject</Btn>
                  {d.status === 'PENDING' && <Btn disabled={busy} onClick={() => { if (d.coverage.covered < d.coverage.total && !window.confirm(`${d.coverage.total - d.coverage.covered} class${d.coverage.total - d.coverage.covered === 1 ? ' has' : 'es have'} no substitute yet. Approve the leave anyway? The remaining classes will be covered automatically at ${d.autoTime ?? '10:00'} on each leave day.`)) return; act(() => api.leave.decide(d.id, 'APPROVE', note || undefined)) }}><Check size={14} /> Approve leave</Btn>}
                  {d.status === 'APPROVED' && d.slots.some(sl => sl.substitute) && (
                    <button
                      onClick={() => downloadFile(`/leave/export/substitutions?date=${d.fromDate}`, `Substitutions-${d.fromDate}.pdf`).catch(e => setErr(e))}
                      className="lg-btn lg-btn-glass !h-9"
                    >
                      <Download size={14} /> Download substitution sheet
                    </button>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

/* ───────────────────────── HOD: the automatic substitution of one leave ───────────────────────── */
function AutoPanel({ d, busy, onRun, result }: { d: LeaveDetail; busy: boolean; onRun: () => void; result: LeaveAutoResult | null }) {
  const time = d.autoTime ?? '10:00'
  const empty = d.slots.filter(s => !s.substitute && !s.missed && s.date >= (d.today ?? today())).length
  const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true })
  const cls = (s: { date: string; startPeriod: number; endPeriod: number; sectionId: string; subjectName: string }) => `${fmt(s.date)} ${periods(s)} ${s.sectionId} (${s.subjectName})`
  return (
    <div className={`${card} space-y-2`}>
      <div className="flex items-center gap-3 flex-wrap">
        <div className="flex-1 min-w-[14rem]">
          <h3 className="font-700 text-[0.9643rem] text-slate-800">Automatic substitution</h3>
        </div>
        <Btn disabled={busy || empty === 0} onClick={onRun}>{d.status === 'PENDING' ? 'Approve and auto-assign' : 'Auto-assign substitutes'}</Btn>
      </div>
      {empty === 0 && !result && <p className="text-[0.8571rem] text-slate-500">Every class still to come has a substitute.</p>}
      {(d.autoRuns ?? []).map(r => (
        <p key={r.date} className="text-[0.8571rem] text-slate-600">Automatic run, {fmt(r.date)} at {clock(r.at)}: {r.assigned.length} assigned{r.nobody.length ? ` · nobody free for ${r.nobody.length}` : ''}{r.missed.length ? ` · ${r.missed.length} had begun` : ''}.</p>
      ))}
      {result && (
        <div className="rounded-xl bg-white/60 ring-1 ring-white/70 p-3 space-y-1.5 text-[0.8929rem] text-slate-700">
          <p className="font-700 text-slate-800">{result.assigned.length === 0 && result.nobody.length === 0 ? 'Nothing was left to assign.' : `${result.assigned.length} class${result.assigned.length === 1 ? '' : 'es'} assigned.`}{result.alreadyCovered ? ` ${result.alreadyCovered} already had a substitute and were left as they were.` : ''}</p>
          {result.assigned.length > 0 && <ul className="space-y-0.5">{result.assigned.map(a => <li key={a.key}>{cls(a)} → <b>{bare(a.substituteName)}</b> <span className="text-slate-500">({a.group === 'SAME_SUBJECT' ? 'teaches this subject here' : a.group === 'SECTION' ? 'teaches this section' : 'free'})</span></li>)}</ul>}
          {result.nobody.length > 0 && <p className="text-rose-700"><b>Nobody free:</b> {result.nobody.map(cls).join('; ')}</p>}
          {result.missed.length > 0 && <p className="text-slate-600"><b>Already begun:</b> {result.missed.map(cls).join('; ')}</p>}
          {result.dropped.length > 0 && <p className="text-slate-600"><b>No longer on the timetable:</b> {result.dropped.map(cls).join('; ')}</p>}
        </div>
      )}
    </div>
  )
}

function Board({ tick }: { tick: number }) {
  const [score, setScore] = useState<Awaited<ReturnType<typeof api.leave.scoreboard>> | null>(null)
  const [leaves, setLeaves] = useState<LeaveListItem[] | null>(null)
  const [err, setErr] = useState<unknown>(null)
  const load = useCallback(() => {
    setErr(null)
    api.leave.scoreboard().then(setScore).catch(e => { setScore([]); setErr(e) })
    api.leave.list().then(setLeaves).catch(e => { setLeaves([]); setErr(e) })
  }, [])
  useEffect(() => { load() }, [load, tick])
  if (!score || !leaves) return err ? <ErrorState compact error={err} title="The leave report could not be loaded" message="We could not read the leave report. Try again." onRetry={load} /> : <p className="text-slate-500 text-sm">Loading…</p>
  return (
    <div className="space-y-4">
      {err ? <InlineError message="Part of the leave report could not be refreshed." onRetry={load} retryLabel="Reload" /> : null}      {/* Leave history table */}
      <div className={`${card} space-y-3`}>
        <h3 className="font-700 text-[0.9643rem] text-slate-800">All Leave Requests</h3>
        {leaves.length === 0 ? <p className="text-[0.8929rem] text-slate-500">No leave requests yet.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-[0.8929rem]">
              <thead>
                <tr className="text-left text-[0.75rem] uppercase tracking-wide text-slate-400 border-b border-slate-200">
                  <th className="py-2 pr-3">Teacher</th>
                  <th className="py-2 pr-3">Dates</th>
                  <th className="py-2 pr-3">Reason</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3 text-right">Classes</th>
                  <th className="py-2 pr-2">Sheet</th>
                  <th className="py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {leaves.map(l => (
                  <tr key={l.id} className="hover:bg-white/40 transition">
                    <td className="py-2 pr-3 font-600 text-slate-800 whitespace-nowrap">{l.facultyName}</td>
                    <td className="py-2 pr-3 text-slate-600 whitespace-nowrap">{range(l.fromDate, l.toDate)}</td>
                    <td className="py-2 pr-3 text-slate-500 max-w-[12rem] truncate">{l.reason}</td>
                    <td className="py-2 pr-3"><Badge s={l.status} /></td>
                    <td className="py-2 pr-3 text-right text-slate-600">
                      {l.coverage.total ? `${l.coverage.covered}/${l.coverage.total}` : '—'}
                    </td>
                    <td className="py-2 pr-2">
                      {l.status === 'APPROVED' && l.coverage.covered > 0 && (
                        <button
                          title={`Download substitution sheet for ${l.fromDate}`}
                          onClick={() => downloadFile(`/leave/export/substitutions?date=${l.fromDate}`, `Substitutions-${l.fromDate}.pdf`).catch(e => setErr(e))}
                          className="flex items-center gap-1 text-[0.8rem] font-600 text-[color:var(--c-600)] hover:underline"
                        >
                          <Download size={13} /> PDF
                        </button>
                      )}
                    </td>
                    <td className="py-2 text-right">
                      <button
                        title="Delete this leave"
                        onClick={async () => {
                          if (!window.confirm(`Delete leave #${l.id} for ${l.facultyName}?`)) return
                          try {
                            await api.leave.delete(l.id)
                            setLeaves(ls => (ls ? ls.filter(x => x.id !== l.id) : []))
                          } catch (e: any) {
                            setErr(e)
                          }
                        }}
                        className="p-1 rounded text-rose-500 hover:text-rose-700 hover:bg-rose-50 transition"
                      >
                        <Trash2 size={13} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {/* Scoreboard */}
      {score.length > 0 && (
        <div className={`${card} overflow-x-auto`}>
          <h3 className="font-700 text-[0.9643rem] text-slate-800 mb-3">Substitution scoreboard</h3>
          <table className="w-full text-[0.9286rem]">
            <thead><tr className="text-left text-[0.75rem] uppercase tracking-wide text-slate-400 border-b border-slate-200"><th className="py-1.5">Teacher</th><th className="text-right">Leave days</th><th className="text-right">Periods missed</th><th className="text-right">Covered for others</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {score.map(r => <tr key={r.facultyId}><td className="py-1.5 font-600 text-slate-800">{r.name}</td><td className="text-right text-slate-600">{r.leaveDays}</td><td className="text-right text-slate-600">{r.periodsMissed}</td><td className="text-right font-700 text-[color:var(--c-700)]">{r.periodsCovered}</td></tr>)}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

/* ───────────────────────── HOD: take her own leave and assign the substitutes herself ───────────────────────── */
function TakeLeave({ onCreated }: { onCreated: (id: number) => void }) {
  const [from, setFrom] = useState(today())
  const [to, setTo] = useState(today())
  const [reason, setReason] = useState('')
  const [err, setErr] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (to < from) setTo(from) }, [from, to])
  const go = async () => {
    setErr(null)
    if (reason.trim().length < 3) { setErr('Write a short reason.'); return }
    setBusy(true)
    try { const r = await api.leave.create({ fromDate: from, toDate: to, reason: reason.trim() }); onCreated(r.id) }
    catch (e) { setErr(e) } finally { setBusy(false) }
  }
  return (
    <div className={`${card} space-y-3 max-w-3xl`}>
      <h2 className="font-display font-700 text-[1.0714rem] text-[color:var(--c-600)] flex items-center gap-2"><CalendarOff size={16} /> Take leave</h2>
      <div className="flex flex-wrap gap-3 items-end">
        <label className="text-[0.7857rem] font-700 text-slate-500 uppercase tracking-wide">From<input type="date" min={today()} value={from} onChange={e => setFrom(e.target.value)} className={`${input} block mt-1`} /></label>
        <label className="text-[0.7857rem] font-700 text-slate-500 uppercase tracking-wide">To<input type="date" min={from} value={to} onChange={e => setTo(e.target.value)} className={`${input} block mt-1`} /></label>
        <label className="text-[0.7857rem] font-700 text-slate-500 uppercase tracking-wide flex-1 min-w-[14rem]">Reason<input value={reason} onChange={e => setReason(e.target.value)} maxLength={300} placeholder="e.g. a conference, a family function" className={`${input} block mt-1 w-full`} /></label>
        <Btn onClick={go} disabled={busy}>Take leave and assign substitutes</Btn>
      </div>
      {err ? <InlineError error={err} message={typeof err === 'string' ? err : toUserMessage(err, 'We could not record this leave. Please try again.')} /> : null}
    </div>
  )
}

/* ───────────────────────── HOD: the printable substitution sheet of any day ───────────────────────── */
function SheetButton({ activeDate }: { activeDate?: string }) {
  const [date, setDate] = useState(activeDate ?? today())
  // sync when the selected leave changes
  useEffect(() => { if (activeDate) setDate(activeDate) }, [activeDate])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<unknown>(null)
  const go = async () => { setBusy(true); setErr(null); try { await downloadFile(`/leave/export/substitutions?date=${date}`, `Substitutions-${date}.pdf`) } catch (e) { setErr(e) } finally { setBusy(false) } }
  return (
    <div className="w-full space-y-2 sm:ml-auto sm:w-auto">
      <div className="flex flex-wrap items-center gap-2">
        <input type="date" value={date} onChange={e => setDate(e.target.value)} aria-label="Date of the substitution sheet" className={`${input} !py-1.5 min-w-0 flex-1 sm:flex-none`} />
        <button onClick={go} disabled={busy} className="lg-btn lg-btn-glass !h-9 disabled:opacity-60"><Download size={15} /> Substitution sheet</button>
      </div>
      {err ? <InlineError error={err} message="We could not prepare the substitution sheet. Please try again." onRetry={go} /> : null}
    </div>
  )
}

/* ───────────────────────── the page ───────────────────────── */
export default function LeavePage({ role }: { role: 'FACULTY' | 'HOD'; navigate?: (p: Page) => void }) {
  const hod = role === 'HOD'
  type Tab = 'inbox' | 'take' | 'record' | 'board' | 'request' | 'mine' | 'score'
  const [focus, setFocus] = useState<number | null>(() => {
    try { const v = sessionStorage.getItem(LEAVE_FOCUS_KEY); sessionStorage.removeItem(LEAVE_FOCUS_KEY); return v ? Number(v) || null : null } catch { return null }
  })
  const [tab, setTab] = useState<Tab>(hod ? 'inbox' : focus ? 'mine' : 'request')
  const [tick, setTick] = useState(0)
  const [clearErr, setClearErr] = useState<unknown>(null)
  // track the active leave's date so the SheetButton stays in sync
  const [activeLeaveDate, setActiveLeaveDate] = useState<string | undefined>(undefined)
  const bump = () => setTick(t => t + 1)
  const tabs: { id: Tab; label: string }[] = hod
    ? [{ id: 'inbox', label: 'Leave requests' }, { id: 'take', label: 'Take leave' }, { id: 'record', label: 'Record a leave for a teacher' }, { id: 'board', label: 'Leave report' }]
    : [{ id: 'request', label: 'Request leave' }, { id: 'mine', label: 'My leaves' }, { id: 'score', label: 'Score & duties' }]
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 flex-wrap">
        <h1 className="font-display font-700 text-lg text-[color:var(--c-600)] flex items-center gap-2"><CalendarOff className="w-5 h-5" /> Leave &amp; substitution</h1>
        {hod && (
          <button
            type="button"
            onClick={async () => {
              if (!window.confirm('Delete ALL leave requests (both approved and pending) and all substitution arrangements? This action cannot be undone.')) return
              setClearErr(null)
              try {
                await api.leave.clearAll()
                bump()
                notifySuccess('All leaves and substitutions have been cleared.', { key: 'leave-clear-all' })
              } catch (e: any) {
                setClearErr(e)
              }
            }}
            title="Delete all leave requests (both approved and pending) and all substitutions"
            className="px-2.5 py-1.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 border border-rose-300 dark:border-rose-800 text-xs font-700 flex items-center gap-1.5 transition shadow-sm"
          >
            <Trash2 size={13} /> Clear all leaves
          </button>
        )}
        <PillTabs value={tab} onChange={setTab} tabs={tabs} />
        {hod && <SheetButton activeDate={activeLeaveDate} />}
      </div>
      {clearErr ? <InlineError error={clearErr} message="We could not clear the leave records. Nothing was deleted; please try again." /> : null}
      {tab === 'inbox' && <Inbox tick={tick} bump={bump} focusId={focus} onDateChange={setActiveLeaveDate} />}
      {tab === 'take' && <TakeLeave onCreated={id => { setFocus(id); bump(); setTab('inbox') }} />}
      {tab === 'record' && <RequestForm asHod onSent={() => { bump(); setTab('inbox') }} />}
      {tab === 'board' && <Board tick={tick} />}
      {tab === 'request' && <RequestForm asHod={false} onSent={bump} />}
      {tab === 'mine' && <MyLeaves reload={bump} tick={tick} focusId={focus} />}
      {tab === 'score' && <Score tick={tick} />}
    </div>
  )
}
