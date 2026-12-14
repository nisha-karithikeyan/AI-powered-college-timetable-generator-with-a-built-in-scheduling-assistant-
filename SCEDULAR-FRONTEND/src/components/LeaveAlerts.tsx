import { useState } from 'react'
import { leaveAutoApi, type LeaveAlert } from '../api'
import { shortName } from '../utils/names'
import { AutoTag, periodText } from './LeaveCalendar'

const fmtDay = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })
const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true })
const plural = (n: number, w: string, ws = `${w}es`) => `${n} ${n === 1 ? w : ws}`

/**
 * The leave cards at the top of the dashboard: from 24 hours before a leave day until it is over, highlighted on the day itself
 * until the last class has ended. The HOD sees every leave; a teacher sees her own leave and the classes she takes for others.
 */
export default function LeaveAlerts({ alerts, isHod, onOpen, onChanged }: {
  alerts: LeaveAlert[]; isHod: boolean
  /** open the Leave page (on this leave, when given) */
  onOpen: (leaveId?: number) => void
  onChanged: () => void
}) {
  const [busy, setBusy] = useState<number | null>(null)
  const [done, setDone] = useState<Record<number, string>>({})

  const autoAssign = async (a: LeaveAlert) => {
    setBusy(a.leaveId)
    try {
      const r = await leaveAutoApi.autoAssign(a.leaveId)
      const n = r.result.assigned.length, none = r.result.nobody.length
      setDone(d => ({ ...d, [a.leaveId]: n === 0 && none === 0 ? 'Nothing left to assign.' : `${plural(n, 'class')} assigned${none ? ` · nobody free for ${none}` : ''}.` }))
      onChanged()
    } catch (e) { setDone(d => ({ ...d, [a.leaveId]: (e as Error).message })) } finally { setBusy(null) }
  }

  return (
    <section>
      <div className="lg-title"><h2>Leave and substitutions</h2></div>
      <div className="grid gap-3 sm:gap-4 lg:grid-cols-2">
        {alerts.map(a => {
          const when = a.when === 'TODAY' ? 'Today' : a.when === 'TOMORROW' ? 'Tomorrow' : fmtDay(a.date)
          const cover = a.kind === 'COVER'
          const title = cover ? `${a.classes === 1 ? 'Substitution class' : 'Substitution classes'} in place of ${shortName(a.facultyName)}`
            : a.kind === 'MY_LEAVE' ? 'You are on leave' : `${shortName(a.facultyName)} is on leave`
          const counts = cover ? plural(a.classes, 'class')
            : a.classes === 0 ? 'No classes that day'
            : [plural(a.classes, 'class'), a.open ? `${a.open} without a substitute` : a.missed ? null : 'all covered', a.missed ? `${a.missed} missed` : null].filter(Boolean).join(' · ')
          const range = a.fromDate !== a.toDate ? `Leave ${fmtDay(a.fromDate)} – ${fmtDay(a.toDate)}` : null
          const autoLine = cover ? null
            : a.auto.state === 'NEEDS_APPROVAL' ? (isHod ? 'Approve to cover: automatic substitution runs only for approved leave.' : 'The HOD has not approved it yet.')
            : a.auto.state === 'DONE' ? (a.auto.assigned || a.auto.nobody
              ? `Automatic substitution at ${fmtTime(a.auto.ranAt!)}: ${plural(a.auto.assigned, 'class')} assigned${a.auto.nobody ? ` · nobody free for ${a.auto.nobody}` : ''}.`
              : `Automatic substitution at ${fmtTime(a.auto.ranAt!)}: nothing was left to assign.`)
            : a.auto.state === 'SCHEDULED' && a.open ? `Free teachers are assigned automatically at ${a.auto.time}${a.when === 'TODAY' ? '' : ' on that day'}.`
            : null
          const canAuto = isHod && !cover && a.open > 0
          return (
            <div key={`${a.kind}${a.leaveId}${a.date}`} className="lg-panel p-4 sm:p-5 min-w-0"
              style={a.highlight ? { outline: '2px solid var(--c-500)', outlineOffset: '-2px' } : undefined}>
              <div className="flex items-center gap-2 flex-wrap">
                <span className={`px-2.5 py-0.5 rounded-full text-[0.8214rem] font-700 ${a.highlight ? 'bg-[color:var(--c-600)] text-white' : 'bg-slate-900/[0.07] text-slate-700'}`}>{when}</span>
                {a.highlight && isHod && a.open > 0 && <span className="text-[0.8214rem] font-700 text-[color:var(--c-700)]">Act now</span>}
                {a.status === 'PENDING' && <span className="px-2 py-0.5 rounded-full text-[0.7857rem] font-700 bg-amber-100 text-amber-800">Waiting for approval</span>}
                {range && <span className="ml-auto text-[0.8571rem] text-slate-500">{range}</span>}
              </div>
              <p className="mt-2 text-[1.0714rem] font-700 text-slate-900 truncate">{title}</p>
              <p className={`text-[0.9286rem] ${a.open && !cover ? 'text-amber-800 font-600' : 'text-slate-600'}`}>{counts}</p>
              {autoLine && <p className="mt-0.5 text-[0.8929rem] text-slate-600">{autoLine}</p>}
              {a.items.length > 0 && (
                <ul className="mt-2.5 space-y-1">
                  {a.items.slice(0, 5).map(i => (
                    <li key={i.key} className="flex items-center justify-between gap-3 text-[0.8929rem] min-w-0 pr-1">
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        <span className="w-11 shrink-0 font-600 text-slate-500 tabular-nums">{periodText(i)}</span>
                        <span className="min-w-0 truncate text-slate-800">{i.sectionId} · {i.subject}{i.blockType === 'LAB' ? ' (lab)' : ''}</span>
                      </div>
                      <span className="shrink-0 text-right">
                        {cover ? null
                          : i.state === 'COVERED' ? <span className="text-slate-800 font-700">{shortName(i.substituteName ?? '')}</span>
                          : i.state === 'MISSED' ? <span className="text-rose-700 font-600">Missed</span>
                          : <span className="text-amber-800 font-600">No substitute yet</span>}
                      </span>
                    </li>
                  ))}
                  {a.items.length > 5 && <li className="text-[0.8571rem] text-slate-500">and {a.items.length - 5} more</li>}
                </ul>
              )}
              <div className="mt-3 flex items-center gap-2 flex-wrap">
                <button className="lg-btn lg-btn-glass !h-9 !px-4" onClick={() => onOpen(cover ? undefined : a.leaveId)}>{isHod && a.status === 'PENDING' ? 'Review' : 'Open'}</button>
                {canAuto && (
                  <button className="lg-btn lg-btn-primary !h-9 !px-4 disabled:opacity-60" disabled={busy === a.leaveId} onClick={() => autoAssign(a)}>
                    {busy === a.leaveId ? 'Assigning…' : a.status === 'PENDING' ? 'Approve and assign' : 'Assign substitutes'}
                  </button>
                )}
                {done[a.leaveId] && <span className="text-[0.8929rem] font-600 text-slate-700">{done[a.leaveId]}</span>}
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}
