import { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Check, CheckCircle2, ChevronDown, ChevronUp, FlaskConical, Lock, MapPin, Users, X } from 'lucide-react'
import { api, type FacultyLabRoomsResponse, type LabRoomChoice, type LabRoomPreference, type LabRoomPreferenceItem } from '../api'
import { ErrorState, InlineError } from './Feedback'
import { toUserMessage } from '../errors'

const statusOf = (prefs: LabRoomPreference[]) => {
  if (prefs.some(p => p.status === 'APPROVED')) return { key: 'APPROVED', label: 'Approved by the HOD', tone: 'bg-emerald-50 text-emerald-700 border-emerald-200' }
  if (prefs.some(p => p.status === 'SUBMITTED')) return { key: 'SUBMITTED', label: 'Submitted · waiting for the HOD', tone: 'bg-blue-50 text-blue-700 border-blue-200' }
  if (prefs.some(p => p.status === 'CHANGES_REQUESTED')) return { key: 'CHANGES_REQUESTED', label: 'Changes requested', tone: 'bg-amber-50 text-amber-800 border-amber-200' }
  if (prefs.some(p => p.status === 'REJECTED')) return { key: 'REJECTED', label: 'Rejected by the HOD', tone: 'bg-rose-50 text-rose-700 border-rose-200' }
  if (prefs.length) return { key: 'DRAFT', label: 'Draft saved', tone: 'bg-slate-100 text-slate-700 border-slate-200' }
  return { key: 'NONE', label: 'Nothing chosen yet', tone: 'bg-slate-100 text-slate-600 border-slate-200' }
}

/**
 * "Lab Rooms" tab of the faculty preference page: a lab instructor ranks the
 * physical lab rooms they want to handle. The list covers every active lab room
 * of the department (not just one semester), and each room shows every subject
 * it is assigned to across semesters. The HOD reviews the choices exactly like
 * subject preferences, and the assignment appears in Settings → Lab rooms.
 */
export default function FacultyLabPreferences({ semester, cycle, facultyName }: {
  semester: string
  cycle: string | null
  facultyName?: string
}) {
  const [data, setData] = useState<FacultyLabRoomsResponse | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const sayTimer = useMemo(() => ({ id: 0 }), [])
  const say = useCallback((ok: boolean, text: string) => {
    setNotice({ ok, text })
    window.clearTimeout(sayTimer.id)
    sayTimer.id = window.setTimeout(() => setNotice(null), 4500)
  }, [sayTimer])

  const load = useCallback(async () => {
    if (!semester) return
    setLoading(true)
    setError(null)
    try {
      const res = await api.facultyAllocation.getLabRooms(semester)
      setData(res)
      setPicked([...res.preferences].sort((a, b) => a.preferenceRank - b.preferenceRank).map(p => p.labId))
    } catch (e) { setError(e) } finally { setLoading(false) }
  }, [semester])
  useEffect(() => { load() }, [load])

  const prefs = data?.preferences ?? []
  const locked = prefs.some(p => p.status === 'SUBMITTED' || p.status === 'APPROVED')
  const status = statusOf(prefs)
  const rooms = data?.rooms ?? []
  const roomById = useMemo(() => new Map(rooms.map(r => [r.id, r])), [rooms])

  const toggle = (lab: LabRoomChoice) => {
    if (locked || !data?.isLabInstructor) return
    setPicked(prev => prev.includes(lab.id) ? prev.filter(id => id !== lab.id) : [...prev, lab.id])
  }
  const move = (labId: string, delta: number) => {
    if (locked) return
    setPicked(prev => {
      const at = prev.indexOf(labId)
      const to = at + delta
      if (at < 0 || to < 0 || to >= prev.length) return prev
      const next = [...prev]
      const [item] = next.splice(at, 1)
      next.splice(to, 0, item)
      return next
    })
  }
  const buildItems = (): LabRoomPreferenceItem[] =>
    picked.map((labId, i) => ({ labId, semester, preferenceRank: i + 1 }))

  const save = async (submit: boolean) => {
    if (locked) { say(false, 'Your lab-room choices are already with the HOD.'); return }
    if (submit && picked.length === 0) { say(false, 'Choose at least one lab room before submitting.'); return }
    setBusy(true)
    try {
      const res = submit
        ? await api.facultyAllocation.submitLabPreferences(buildItems())
        : await api.facultyAllocation.saveLabDraft(buildItems())
      setData(d => d ? { ...d, preferences: res.preferences } : d)
      say(true, submit ? 'Lab-room preferences submitted for HOD review.' : 'Lab-room draft saved.')
    } catch (e) { say(false, toUserMessage(e, 'We could not save your lab-room choices. Please try again.')) } finally { setBusy(false) }
  }

  if (!semester) {
    return <p className="text-sm text-slate-500 text-center py-10">Waiting for the academic cycle to load your lab rooms.</p>
  }

  return (
    <div className="space-y-4">
      {/* header */}
      <div className="lg-panel px-5 py-4">
        <div className="flex items-start gap-3 flex-wrap">
          <span className="grid place-items-center w-10 h-10 rounded-xl bg-[color:var(--accent)]/20 text-[color:var(--accent-dark)] border border-[color:var(--accent)]/40 shrink-0 backdrop-blur">
            <FlaskConical size={18} strokeWidth={1.8} />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="font-display font-800 text-lg text-slate-900">Lab rooms{data?.department ? ` · ${data.department}` : ''}</h2>
          </div>
          {cycle && <span className="text-[0.7143rem] font-700 text-[color:var(--accent-dark)] bg-[color:var(--accent)]/20 border border-[color:var(--accent)]/40 rounded-full px-3 py-1 whitespace-nowrap backdrop-blur">{`Cycle: ${cycle}`}</span>}
          <span className={`text-[0.7143rem] font-700 px-3 py-1 rounded-full border whitespace-nowrap ${status.tone}`}>{status.label}</span>
        </div>
      </div>

      {notice && (notice.ok
        ? <div className="text-xs font-600 rounded-xl px-4 py-3 border flex items-center gap-2 bg-emerald-50 border-emerald-200 text-emerald-800">
            <Check size={14} strokeWidth={2.2} />
            <span className="flex-1">{notice.text}</span>
            <button onClick={() => setNotice(null)} aria-label="Dismiss" className="opacity-60 hover:opacity-100"><X size={14} /></button>
          </div>
        : <InlineError message={notice.text} onRetry={() => setNotice(null)} retryLabel="Dismiss" />)}
      {error != null && (
        <ErrorState
          compact
          error={error}
          title="Lab rooms could not be loaded"
          message="We could not read the lab rooms for this cycle. Try loading them again."
          onRetry={load}
        />
      )}

      {data && !data.isLabInstructor && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800 flex items-start gap-2">
          <AlertTriangle size={15} strokeWidth={2} className="mt-0.5 shrink-0" />
          <p>Only faculty with a lab-instructor designation can choose lab rooms. Set your designation to <b>AP LI</b> on your Profile page, or ask the HOD to update it.</p>
        </div>
      )}
      {locked && (
        <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-xs text-blue-800 flex items-start gap-2">
          <Lock size={15} strokeWidth={2} className="mt-0.5 shrink-0" />
          <p>Your lab-room choices are {status.key === 'APPROVED' ? 'approved' : 'submitted'} and can no longer be edited. The HOD can still change them.</p>
        </div>
      )}
      {prefs.some(p => p.status === 'CHANGES_REQUESTED' || p.status === 'REJECTED') && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 space-y-1">
          {prefs.filter(p => p.status === 'CHANGES_REQUESTED' || p.status === 'REJECTED').map(p => (
            <p key={p.id} className="flex items-start gap-2">
              <AlertTriangle size={13} strokeWidth={2} className="mt-0.5 shrink-0" />
              <span><b>{roomById.get(p.labId)?.name ?? p.labId}</b>{p.hodComment ? ` — ${p.hodComment}` : ` was ${p.status === 'REJECTED' ? 'rejected' : 'sent back for changes'}.`} You may edit and resubmit.</span>
            </p>
          ))}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_330px] items-start">
        {/* rooms */}
        <div className="space-y-3">
          {loading && <p className="text-sm text-slate-500 text-center py-10">Loading lab rooms…</p>}
          {!loading && rooms.length === 0 && (
            <div className="lg-panel px-6 py-10 text-center">
              <FlaskConical size={28} className="mx-auto mb-2 text-slate-300" strokeWidth={1.6} />
              <p className="text-sm font-600 text-slate-700">No lab rooms yet</p>
              <p className="text-xs text-slate-400 mt-1">The HOD adds rooms in Settings → Lab rooms and maps them to practical subjects.</p>
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            {rooms.map(room => {
              const index = picked.indexOf(room.id)
              const on = index >= 0
              const mine = prefs.find(p => p.labId === room.id)
              return (
                <div key={room.id} className={`liquid liquid-hover relative p-4 transition ${on ? 'ring-2 ring-[color:var(--accent)]/70 border-[color:var(--accent)]/60 shadow-[0_18px_40px_-22px_rgba(var(--accent-rgb),0.65)]' : ''}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <MapPin size={13} className="text-[color:var(--accent-dark)] shrink-0" strokeWidth={2} />
                        <h3 className="font-700 text-sm text-slate-900 truncate">{room.name}</h3>
                      </div>
                      <p className="mt-0.5 text-[0.7143rem] text-slate-400 font-mono truncate">{room.id}</p>
                    </div>
                    {on && (
                      <span className="inline-flex items-center justify-center w-6 h-6 rounded-lg bg-[color:var(--accent)] text-[color:var(--ink-900)] border border-white/60 text-[0.7143rem] font-800 shrink-0 shadow-[inset_0_1px_0_rgba(255,255,255,0.55)]">{index + 1}</span>
                    )}
                  </div>

                  <div className="mt-2 flex flex-wrap gap-1.5 text-[0.7143rem]">
                    <span className={`px-2 py-0.5 rounded-full border font-600 ${room.capacity == null ? 'bg-amber-50 border-amber-200 text-amber-700' : 'bg-slate-50 border-slate-200 text-slate-600'}`}>
                      {room.capacity == null ? 'Seats not set' : `${room.capacity} seats`}
                    </span>
                    <span className="px-2 py-0.5 rounded-full border bg-slate-50 border-slate-200 text-slate-600 font-600 inline-flex items-center gap-1">
                      <Users size={11} /> {room.teachersPerLab} / lab
                    </span>
                    <span className="px-2 py-0.5 rounded-full border bg-slate-50 border-slate-200 text-slate-600 font-600" title="Instructors who also asked for this room">
                      {room.interestedCount ?? 0} chose
                    </span>
                  </div>

                  {room.subjects.length > 0 ? (
                    <details className="mt-2 group">
                      <summary className="flex items-center gap-1.5 cursor-pointer select-none list-none [&::-webkit-details-marker]:hidden text-[0.7857rem] text-slate-500 hover:text-slate-700">
                        <ChevronDown size={12} className="shrink-0 transition-transform group-open:rotate-180" />
                        <span className="font-600 text-slate-600">Assigned to {room.subjects.length} subject{room.subjects.length === 1 ? '' : 's'}</span>
                        <span className="text-[0.7143rem] text-slate-400">(view all)</span>
                      </summary>
                      <ul className="mt-1.5 max-h-48 overflow-y-auto rounded-lg border border-slate-100 bg-slate-50/70 px-2 py-1.5 space-y-1">
                        {room.subjects.map(s => (
                          <li key={s.id} className="text-[0.75rem] leading-snug">
                            <span className="font-mono text-[0.7143rem] font-600 text-slate-400 mr-1.5">{s.code}</span>
                            <span className="text-slate-700">{s.name}</span>
                            {s.semester && <span className="ml-1 text-[0.6786rem] text-slate-400">· Sem {s.semester}</span>}
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : (
                    <p className="mt-2 text-[0.7143rem] text-slate-400">No subjects assigned yet.</p>
                  )}
                  {room.incharges.length > 0 && (
                    <p className="mt-1 text-[0.7857rem] text-slate-500 truncate">
                      <span className="font-600 text-slate-600">In-charge:</span> {room.incharges.map(i => i.name).join(', ')}
                    </p>
                  )}
                  {mine?.status === 'APPROVED' && <p className="mt-1 text-[0.7143rem] font-700 text-emerald-700 flex items-center gap-1"><CheckCircle2 size={11} /> Approved choice</p>}

                  <div className="mt-3 flex items-center justify-between gap-2">
                    <span className="text-[0.7143rem] text-slate-400">{on ? `Choice #${index + 1}` : 'Not chosen'}</span>
                    <button
                      type="button"
                      disabled={locked || !data?.isLabInstructor}
                      onClick={() => toggle(room)}
                      className={`px-3 py-1.5 rounded-full border text-xs font-700 transition backdrop-blur disabled:opacity-40 disabled:cursor-not-allowed ${on ? 'bg-white/50 border-white/70 text-slate-600 hover:bg-white/75' : 'bg-[color:var(--accent)]/20 border-[color:var(--accent)]/45 text-[color:var(--accent-dark)] hover:bg-[color:var(--accent)]/30 shadow-[inset_0_1px_0_rgba(255,255,255,0.55)]'}`}
                    >
                      {on ? 'Remove' : 'Choose'}
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        </div>

        {/* my choices */}
        <div className="lg-panel p-4 lg:sticky lg:top-4">
          <h3 className="font-display font-700 text-sm text-slate-800">My lab rooms</h3>
          <p className="text-[0.7857rem] text-slate-400 mb-3">{picked.length} chosen · order = preference (1 is first)</p>
          {picked.length === 0 ? (
            <p className="text-xs text-slate-400 text-center py-8">No lab room chosen yet.</p>
          ) : (
            <ol className="space-y-1.5 max-h-80 overflow-y-auto">
              {picked.map((labId, i) => {
                const room = roomById.get(labId)
                return (
                  <li key={labId} className="flex items-center gap-2 rounded-xl border border-white/60 bg-white/40 px-2.5 py-2 backdrop-blur-sm">
                    <span className="inline-flex items-center justify-center w-5 h-5 rounded-md bg-[color:var(--accent)] text-[color:var(--ink-900)] border border-white/60 text-[0.7143rem] font-800 shrink-0 shadow-[inset_0_1px_0_rgba(255,255,255,0.55)]">{i + 1}</span>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-600 text-slate-800 truncate">{room?.name ?? labId}</p>
                      <p className="text-[0.6786rem] text-slate-400 truncate">
                        {room ? `${room.subjects.length} subject${room.subjects.length === 1 ? '' : 's'}` : labId}
                      </p>
                    </div>
                    {!locked && (
                      <span className="flex items-center gap-0.5">
                        <button disabled={i === 0} onClick={() => move(labId, -1)} aria-label="Move up" className="p-1 rounded hover:bg-white disabled:opacity-30 text-slate-500"><ChevronUp size={13} /></button>
                        <button disabled={i === picked.length - 1} onClick={() => move(labId, 1)} aria-label="Move down" className="p-1 rounded hover:bg-white disabled:opacity-30 text-slate-500"><ChevronDown size={13} /></button>
                        <button onClick={() => toggle(room ?? ({ id: labId } as LabRoomChoice))} aria-label="Remove" className="p-1 rounded hover:bg-rose-50 text-rose-500"><X size={13} /></button>
                      </span>
                    )}
                  </li>
                )
              })}
            </ol>
          )}

          {!locked && data?.isLabInstructor && (
            <div className="mt-4 space-y-2">
              <button type="button" disabled={busy || picked.length === 0} onClick={() => save(true)}
                className="lg-btn w-full !h-10 border border-white/70 bg-[color:var(--accent)]/85 text-[color:var(--ink-900)] shadow-[inset_0_1px_0_rgba(255,255,255,0.6),0_12px_28px_-18px_rgba(var(--shadow-rgb),0.65)] backdrop-blur hover:brightness-105 disabled:opacity-40">
                {busy ? 'Submitting…' : 'Submit lab-room choices'}
              </button>
              <button type="button" disabled={busy} onClick={() => save(false)}
                className="lg-btn lg-btn-glass w-full !h-10 disabled:opacity-40">
                Save as draft
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
