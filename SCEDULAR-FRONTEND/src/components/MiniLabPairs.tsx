import { useEffect, useMemo, useState } from 'react'
import { ArrowLeftRight, AlertTriangle, Unlink } from 'lucide-react'
import { labPairsApi, type LabPairView, type SetupSubject } from '../api'
import { isFloating as isFloatingSubject } from '../utils/subjectOrder'
import { ErrorState, InlineError } from './Feedback'
import { toUserMessage } from '../errors'

const inputCls = 'w-full border border-slate-200 rounded-md px-2.5 py-1.5 text-xs text-slate-800 focus:outline-none focus:border-[color:var(--c-600)] bg-white'
const labelCls = 'block text-[0.7143rem] font-700 uppercase tracking-wider text-slate-500 mb-1'
const letter = (id: string) => id.replace(/^Y\d(S\d)?-/, '')

/**
 * "Paired labs" in the Syllabus tab: two LAB subjects of one semester that a section takes in two halves.
 * Batch 1 takes A while Batch 2 takes B; in the next block they swap. Each lab keeps its own teacher and room, and both
 * teachers are busy for both blocks. Enforces the same weekly lab load for the two subjects (normally 3 + 3).
 */
export default function MiniLabPairs({ semester, subjects, say, onChanged }: {
  semester: string
  subjects: SetupSubject[]
  say: (ok: boolean, text: string) => void
  onChanged: () => void
}) {
  const [open, setOpen] = useState(false)
  const [pairs, setPairs] = useState<LabPairView[]>([])
  const [loading, setLoading] = useState(false)
  const [a, setA] = useState('')
  const [b, setB] = useState('')
  const [preview, setPreview] = useState<LabPairView | null>(null)
  const [problem, setProblem] = useState<unknown>(null)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)

  const pairedIds = useMemo(() => new Set(pairs.flatMap(p => p.subjectIds)), [pairs])
  const floating = (s: SetupSubject) => isFloatingSubject(s) || (s.shortName ?? '').toUpperCase() === 'LIB'
  const choices = useMemo(() =>
    subjects
      .filter(s => s.labPeriods > 0 && s.deliveryType !== 'PROJECT' && !floating(s) && !pairedIds.has(s.id))
      .sort((x, y) => x.code.localeCompare(y.code)),
    [subjects, pairedIds],
  )

  async function loadPairs() {
    if (!semester) return
    setLoading(true)
    setLoadError(null)
    try { setPairs(await labPairsApi.list(semester)) }
    catch (e) { setPairs([]); setLoadError(e) }
    finally { setLoading(false) }
  }

  useEffect(() => { void loadPairs() }, [semester])

  useEffect(() => {
    setPreview(null)
    setProblem(null)
    if (!a || !b || a === b) return
    let live = true
    labPairsApi.preview([a, b])
      .then(r => { if (live) setPreview(r) })
      .catch(e => { if (live) setProblem(e) })
    return () => { live = false }
  }, [a, b])

  async function create() {
    if (!preview || a === b) return
    setBusy(true)
    try {
      const r = await labPairsApi.create([a, b])
      say(true, r.message)
      setA(''); setB(''); setPreview(null); setOpen(false)
      onChanged()
      void loadPairs()
    }
    catch (e) { setProblem(toUserMessage(e, 'We could not pair those labs. Please try again.')) }
    finally { setBusy(false) }
  }

  async function remove(p: LabPairView) {
    if (!window.confirm(`Unpair ${p.short}? Both labs are scheduled on their own again.`)) return
    try {
      const r = await labPairsApi.remove(p.id)
      say(true, r.message)
      onChanged()
      void loadPairs()
    }
    catch (e) { say(false, toUserMessage(e, 'We could not unpair those labs. Please try again.')) }
  }

  const option = (s: SetupSubject) => (
    <option key={s.id} value={s.id}>
      {s.code} · {s.name} ({s.labPeriods}L)
    </option>
  )

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      <div className="px-4 py-3 flex items-center gap-3 flex-wrap border-b border-slate-100">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-700 text-slate-800">Paired labs · Sem {semester}</h3>
          <p className="text-[0.7857rem] text-slate-500">
            Two lab subjects run at the same time for the two halves of a section: Batch 1 takes A and Batch 2 takes B, then
            they swap in the next block. Each lab keeps its own teacher and room.
          </p>
        </div>
        <button
          disabled={loading || choices.length < 2}
          onClick={() => setOpen(v => !v)}
          className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[color:var(--c-600)]/40 text-[color:var(--c-600)] text-xs font-700 hover:bg-blue-50 disabled:opacity-40"
        >
          <ArrowLeftRight className="w-3.5 h-3.5" /> {open ? 'Close' : 'Pair labs'}
        </button>
      </div>

      {pairs.length === 0 && !open ? (
        <p className="px-4 py-3 text-[0.8214rem] text-slate-400">No paired labs in Sem {semester}.</p>
      ) : (
        <div className="px-4 py-2 flex flex-wrap gap-1.5">
          {pairs.map(p => (
            <span key={p.id} className="inline-flex items-center gap-1.5 px-2 py-1 rounded-full border border-emerald-600/25 bg-emerald-600/[0.06] text-[0.7857rem] font-600 text-emerald-800">
              {p.short}
              <span className="text-slate-500 font-500">· {p.sessions.join('/')} · {p.common.length} section{p.common.length === 1 ? '' : 's'}</span>
              {p.warnings.length > 0 && <span className="text-amber-700" title={p.warnings.join('\n')}>({p.warnings.length} warning{p.warnings.length === 1 ? '' : 's'})</span>}
              <button onClick={() => remove(p)} title={`Unpair ${p.short}`} className="p-0.5 rounded hover:bg-rose-100 text-slate-400 hover:text-rose-600"><Unlink className="w-3 h-3" /></button>
            </span>
          ))}
        </div>
      )}

      {open && (
        <div className="px-4 py-3 border-t border-slate-100 bg-slate-50/50 space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className={labelCls}>Lab A</label>
              <select className={inputCls} value={a} onChange={e => setA(e.target.value)}>
                <option value="">Choose…</option>
                {choices.filter(s => s.id !== b).map(option)}
              </select>
            </div>
            <div>
              <label className={labelCls}>Lab B</label>
              <select className={inputCls} value={b} onChange={e => setB(e.target.value)}>
                <option value="">Choose…</option>
                {choices.filter(s => s.id !== a).map(option)}
              </select>
            </div>
          </div>
          <p className="text-[0.75rem] text-slate-500">
            Only subjects with lab periods are listed. Both labs must belong to the same semester and carry the same weekly lab
            load (normally 3 + 3). They also need two different teachers and two different rooms. A subject already in a
            paired-lab rotation is not listed.
          </p>

          {loadError != null && (
            <ErrorState compact error={loadError} title="Existing lab pairs could not be loaded" message="The lab-pair list may be incomplete. Try again." onRetry={loadPairs} />
          )}
          {problem ? <InlineError error={problem} message={typeof problem === 'string' ? problem : undefined} /> : null}

          {preview && (
            <div className="space-y-2">
              <div className="rounded-lg border border-emerald-600/25 bg-white px-3 py-2 text-xs text-slate-700">
                <p className="font-700 text-slate-800">{preview.a.code} ⇄ {preview.b.code}</p>
                <p className="text-[0.7857rem]">{preview.a.code} {preview.a.name} ({preview.a.load}) + {preview.b.code} {preview.b.name} ({preview.b.load})</p>
                <p className="text-[0.7857rem] mt-0.5">
                  {preview.block}-period block{preview.block === 1 ? '' : 's'} · {preview.rounds} round{preview.rounds === 1 ? '' : 's'} a week · sessions {preview.sessions.join('/')} ·
                  {' '}{preview.common.length} section{preview.common.length === 1 ? '' : 's'} rotate
                </p>
              </div>

              {preview.warnings.map(w => (
                <p key={w} className="text-[0.7857rem] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5 flex items-center gap-1.5"><AlertTriangle className="w-3.5 h-3.5 shrink-0" />{w}</p>
              ))}

              {preview.sections.length > 0 && (
                <div className="rounded-lg border border-slate-200 overflow-hidden bg-white">
                  <div className="overflow-x-auto">
                  <table className="w-full min-w-[480px] text-xs">
                    <thead className="bg-slate-50 text-[0.7143rem] uppercase tracking-wider text-slate-500">
                      <tr>
                        <th className="px-3 py-2 text-left">Section</th>
                        <th className="px-3 py-2 text-left">Batch 1</th>
                        <th className="px-3 py-2 text-left">Batch 2</th>
                        <th className="px-3 py-2 text-left">Teachers / rooms</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {preview.sections.map(s => (
                        <tr key={s.sectionId}>
                          <td className="px-3 py-2 font-700 text-slate-700">{letter(s.sectionId)}</td>
                          <td className="px-3 py-2 text-slate-700">
                            <div>{preview.a.code}</div>
                            <div className="text-slate-400">{preview.b.code} (after swap)</div>
                          </td>
                          <td className="px-3 py-2 text-slate-700">
                            <div>{preview.b.code}</div>
                            <div className="text-slate-400">{preview.a.code} (after swap)</div>
                          </td>
                          <td className="px-3 py-2 text-slate-600">
                            <div>{preview.a.code}: {s.teachers.a.names.join(', ') || 'no teacher'} · {s.rooms.a.join(', ') || 'no room'}</div>
                            <div>{preview.b.code}: {s.teachers.b.names.join(', ') || 'no teacher'} · {s.rooms.b.join(', ') || 'no room'}</div>
                            <div className="text-slate-400">{s.batch1} + {s.batch2} students</div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button onClick={() => { setOpen(false); setA(''); setB(''); setPreview(null); setProblem(null) }} className="px-4 py-1.5 rounded-lg border border-slate-200 text-xs font-600 text-slate-600 hover:bg-slate-50">Cancel</button>
            <button
              disabled={busy || !preview || a === b || preview.common.length === 0}
              onClick={create}
              className="px-4 py-1.5 rounded-lg bg-[color:var(--c-600)] text-white text-xs font-700 disabled:opacity-40"
            >
              {busy ? 'Pairing…' : 'Pair labs'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
