import { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, FlaskConical, MapPin, UserPlus, Users, X } from 'lucide-react'
import { api, type HodLabPreferencesResponse, type LabRoomChoice } from '../api'
import { compareNames } from '../utils/names'
import { ErrorState } from './Feedback'
import { toUserMessage } from '../errors'

type Room = LabRoomChoice
type Candidate = NonNullable<Room['interested']>[number]

function StatusChip({ status }: { status: Candidate['status'] }) {
  const tone = status === 'APPROVED'
    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
    : status === 'REJECTED'
      ? 'bg-rose-50 text-rose-700 border-rose-200'
      : status === 'CHANGES_REQUESTED'
        ? 'bg-amber-50 text-amber-800 border-amber-200'
        : 'bg-blue-50 text-blue-700 border-blue-200'
  const label = status === 'APPROVED' ? 'Approved'
    : status === 'REJECTED' ? 'Rejected'
      : status === 'CHANGES_REQUESTED' ? 'Changes requested'
        : 'Waiting for approval'
  return <span className={`text-[0.7143rem] font-700 px-2 py-0.5 rounded-full border whitespace-nowrap ${tone}`}>{label}</span>
}

/**
 * HOD view of the lab rooms of one semester: every room, the teachers who asked
 * for it (best ranked first), and who is currently its in-charge. Assigning a
 * teacher here writes the same `labIncharges` list that Settings → Lab rooms edits.
 */
export default function HodLabAssignPanel({ semester, say, onChanged, compact = false }: {
  semester: string
  say: (ok: boolean, text: string) => void
  onChanged?: () => void
  /** compact hides the summary strip (used inside the preferences tab) */
  compact?: boolean
}) {
  const [data, setData] = useState<HodLabPreferencesResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [picks, setPicks] = useState<Record<string, string>>({})

  const load = useCallback(async () => {
    if (!semester) return
    setLoading(true)
    setError(null)
    try { setData(await api.facultyAllocation.getHodLabPreferences(semester)) }
    catch (e) { setError(e) }
    finally { setLoading(false) }
  }, [semester])
  useEffect(() => { load() }, [load])

  async function run(fn: () => Promise<unknown>, okText?: string) {
    setBusy(true)
    try {
      await fn()
      if (okText) say(true, okText)
      await load()
      onChanged?.()
    } catch (e) {
      say(false, toUserMessage(e, 'We could not complete that lab-room action. Please try again.'))
    } finally { setBusy(false) }
  }

  const assign = (room: Room, facultyId: string, assignIt = true, name?: string) =>
    run(
      () => api.facultyAllocation.assignLabIncharge({ labId: room.id, facultyId, assign: assignIt }),
      assignIt
        ? `${name ?? facultyId} is now in-charge of ${room.name}. Settings → Lab rooms was updated.`
        : `${name ?? facultyId} was removed from ${room.name}.`,
    )

  const approve = (p: Candidate) =>
    run(() => api.facultyAllocation.reviewLabPreference(p.id, 'APPROVED'), `${p.facultyName}'s lab-room choice approved.`)

  const removeChoice = (p: Candidate) => {
    if (!window.confirm(`Remove ${p.facultyName}'s choice from this room? Their in-charge assignment (if any) is not changed.`)) return
    run(() => api.facultyAllocation.deleteLabPreference(p.id), 'Lab-room choice removed.')
  }

  const rooms = data?.rooms ?? []
  const summary = data?.summary
  const teacherById = useMemo(() => new Map((data?.teachers ?? []).map(t => [t.facultyId, t])), [data])
  const totalChoices = useMemo(() => rooms.reduce((n, r) => n + (r.interested?.length ?? 0), 0), [rooms])

  if (!semester) return <p className="text-sm text-slate-500 text-center py-10">Choose a semester to review lab rooms.</p>
  if (loading && !data) return <p className="text-sm text-slate-500 text-center py-10">Loading lab rooms…</p>
  if (error) return (
    <ErrorState
      compact
      error={error}
      title="Lab rooms could not be loaded"
      message={`We could not read the lab rooms for Semester ${semester}. Try again.`}
      onRetry={load}
    />
  )

  return (
    <div className="space-y-3 min-w-0">
      <div className="bg-white border border-slate-200 rounded-xl px-4 py-3">
        <div className="flex items-start gap-3 flex-wrap">
          <span className="grid place-items-center w-9 h-9 rounded-xl bg-[color:var(--c-600)]/10 text-[color:var(--c-700)] border border-[color:var(--c-600)]/25 shrink-0">
            <FlaskConical size={17} strokeWidth={1.8} />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="font-display font-800 text-base text-slate-900">LABS · Semester {semester} lab rooms</h2>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap text-[0.7143rem] font-600 text-slate-600">
            <span className="px-2 py-1 rounded-full bg-white border border-slate-200 inline-flex items-center gap-1"><FlaskConical size={11} /> {rooms.length} room{rooms.length === 1 ? '' : 's'}</span>
            <span className="px-2 py-1 rounded-full bg-blue-50 border border-blue-200 text-blue-700">{totalChoices} choice{totalChoices === 1 ? '' : 's'}</span>
            <span className="px-2 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700">{summary?.roomsWithIncharge ?? 0} with in-charge</span>
          </div>
        </div>
        {!compact && summary && (
          <div className="mt-2.5 flex flex-wrap gap-1.5 text-[0.7143rem] font-600 text-slate-500">
            <span className="px-2 py-0.5 rounded-full bg-slate-100">{summary.submitted} waiting for approval</span>
            <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700">{summary.approved} approved</span>
            <span className="px-2 py-0.5 rounded-full bg-slate-100">{summary.totalRooms} room{summary.totalRooms === 1 ? '' : 's'} in this semester</span>
          </div>
        )}
      </div>

      {rooms.length === 0 && (
        <div className="bg-white border border-slate-200 rounded-xl px-6 py-10 text-center">
          <FlaskConical size={28} className="mx-auto mb-2 text-slate-300" strokeWidth={1.6} />
          <p className="text-sm font-600 text-slate-700">No lab rooms found for Semester {semester}</p>
          <p className="text-xs text-slate-400 mt-1">Add rooms in Settings → Lab rooms and map them to the semester's practical subjects.</p>
        </div>
      )}

      <div className="grid gap-3">
        {rooms.map(room => {
          const interested = room.interested ?? []
          const inchargeIds = new Set(room.incharges.map(i => i.facultyId))
          const full = room.incharges.length >= 3
          const pick = picks[room.id] ?? ''
          const choices = (data?.teachers ?? [])
            .filter(t => !inchargeIds.has(t.facultyId) && t.labInstructor)
            .sort((a, b) => Number(interested.some(i => i.facultyId === b.facultyId)) - Number(interested.some(i => i.facultyId === a.facultyId))
              || compareNames(a.name, b.name))
          return (
            <div key={room.id} className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-100 flex items-start gap-3 flex-wrap">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <MapPin size={13} className="text-[color:var(--c-600)] shrink-0" strokeWidth={2} />
                    <h3 className="font-700 text-sm text-slate-900 truncate">{room.name}</h3>
                    <span className="font-mono text-[0.7143rem] text-slate-400 truncate">{room.id}</span>
                  </div>
                  <p className="mt-0.5 text-[0.7857rem] text-slate-500">
                    {room.capacity == null ? 'Seats not set' : `${room.capacity} seats`}
                    {' · '}{room.teachersPerLab} teacher{room.teachersPerLab === 1 ? '' : 's'} per lab
                    {' · '}{room.slotsPerLab} slot{room.slotsPerLab === 1 ? '' : 's'}
                    {room.subjects.length > 0 && <> {' · '} {room.subjects.map(s => s.code).join(', ')}</>}
                  </p>
                </div>
                <div className="flex items-center gap-1 flex-wrap">
                  {room.incharges.length === 0 ? (
                    <span className="text-[0.7143rem] font-700 px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200">No in-charge</span>
                  ) : room.incharges.map(i => (
                    <span key={i.facultyId} className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-[0.7143rem] font-700 text-emerald-800">
                      <CheckCircle2 size={11} /> {i.name}
                      <button disabled={busy} onClick={() => assign(room, i.facultyId, false, i.name)} title={`Remove ${i.name} from ${room.name}`}
                        className="p-0.5 rounded hover:bg-emerald-100 disabled:opacity-40"><X size={11} /></button>
                    </span>
                  ))}
                </div>
              </div>

              <div className="px-4 py-2 space-y-1.5">
                {interested.length === 0 ? (
                  <p className="text-xs text-slate-400 py-1">Nobody asked for this room yet.</p>
                ) : interested.map(p => {
                  const teacher = teacherById.get(p.facultyId)
                  const assigned = inchargeIds.has(p.facultyId)
                  return (
                    <div key={p.id} className="flex items-center gap-2 flex-wrap rounded-lg border border-slate-100 bg-slate-50/50 px-2.5 py-1.5">
                      <span className="inline-flex items-center justify-center w-5 h-5 rounded bg-[color:var(--c-600)] text-white text-[0.7143rem] font-800 shrink-0">{p.rank}</span>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-600 text-slate-800 truncate">
                          {p.facultyName}
                          {!teacher?.labInstructor && <span className="ml-1.5 text-[0.6429rem] font-700 text-amber-700 bg-amber-50 border border-amber-200 rounded px-1">not LI</span>}
                          {teacher?.experience != null && <span className="ml-1.5 text-[0.7143rem] text-slate-400">{teacher.experience} yrs</span>}
                        </p>
                        <p className="text-[0.7143rem] text-slate-400">
                          choice #{p.rank}{p.choseLabSubject ? ' · also chose a practical subject' : ''}
                          {assigned ? ' · already in-charge' : ''}
                        </p>
                      </div>
                      <StatusChip status={p.status} />
                      <div className="flex gap-1">
                        {p.status !== 'APPROVED' && (
                          <button disabled={busy} onClick={() => approve(p)} className="px-2 py-1 rounded-md bg-emerald-600 text-white text-[0.7143rem] font-700 hover:bg-emerald-700 disabled:opacity-40">Approve</button>
                        )}
                        {!assigned && teacher?.labInstructor && (
                          <button disabled={busy || full} title={full ? 'This room already has 3 in-charges.' : undefined} onClick={() => assign(room, p.facultyId, true, p.facultyName)} className="px-2 py-1 rounded-md bg-[color:var(--c-600)] text-white text-[0.7143rem] font-700 hover:bg-[color:var(--c-650)] disabled:opacity-40">Assign</button>
                        )}
                        <button disabled={busy} onClick={() => removeChoice(p)} className="px-2 py-1 rounded-md border border-rose-200 text-rose-700 text-[0.7143rem] font-600 hover:bg-rose-50 disabled:opacity-40">Remove</button>
                      </div>
                    </div>
                  )
                })}
              </div>

              <div className="px-4 pb-3 flex items-center gap-2 flex-wrap border-t border-slate-100 pt-2">
                <UserPlus size={13} className="text-slate-400" />
                <select value={pick} disabled={full || busy} onChange={e => setPicks(p => ({ ...p, [room.id]: e.target.value }))}
                  title={full ? 'This room already has 3 in-charges. Remove one first.' : undefined}
                  className="text-xs border border-slate-200 rounded-lg px-2 py-1.5 max-w-[280px] bg-white disabled:opacity-40">
                  <option value="">Add another in-charge…</option>
                  {choices.map(t => (
                    <option key={t.facultyId} value={t.facultyId}>
                      {t.name}{t.labInstructor ? ' (LI)' : ''}{t.experience != null ? ` · ${t.experience} yrs` : ''}
                    </option>
                  ))}
                </select>
                <button disabled={busy || !pick || full} onClick={() => { const t = teacherById.get(pick); if (!pick) return; assign(room, pick, true, t?.name); setPicks(p => ({ ...p, [room.id]: '' })) }}
                  className="px-2.5 py-1.5 rounded-lg bg-[color:var(--c-600)] text-white text-[0.7143rem] font-700 hover:bg-[color:var(--c-650)] disabled:opacity-40">Add in-charge</button>
                <span className={`ml-auto inline-flex items-center gap-1 text-[0.7143rem] ${full ? 'text-amber-700 font-600' : 'text-slate-400'}`}><Users size={11} /> {full ? '3 of 3 in-charges (room full)' : `max 3 in-charges · ${room.incharges.length} now`}</span>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
