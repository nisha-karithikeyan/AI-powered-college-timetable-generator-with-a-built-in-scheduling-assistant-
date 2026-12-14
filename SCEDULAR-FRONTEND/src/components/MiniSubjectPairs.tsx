import { useEffect, useMemo, useState } from 'react'
import { Link2, Unlink, AlertTriangle } from 'lucide-react'
import { subjectPairsApi, type PairConflict, type PairPreview, type Section, type SetupSubject, type SubjectPairView } from '../api'
import { isFloating as isFloatingSubject } from '../utils/subjectOrder'
import { prettyName } from '../utils/names'
import { ErrorState, InlineError } from './Feedback'
import { toUserMessage } from '../errors'

const inputCls = 'w-full border border-slate-200 rounded-md px-2.5 py-1.5 text-xs text-slate-800 focus:outline-none focus:border-[color:var(--c-600)] bg-white'
const labelCls = 'block text-[0.7143rem] font-700 uppercase tracking-wider text-slate-500 mb-1'
const letter = (id: string) => id.replace(/^Y\d(S\d)?-/, '')
const letters = (ids: string[]) => ids.map(letter).join(', ')

/**
 * Lightweight subject pairing inside the Syllabus tab: a small button expands a two-column picker below the subject list.
 * Pairs two non-integrated, non-floating, non-paired subjects of the same semester so one teacher handles both.
 */
export default function MiniSubjectPairs({ semester, subjects, sections, say, onChanged }: {
  semester: string
  subjects: SetupSubject[]
  sections: Section[]
  say: (ok: boolean, text: string) => void
  onChanged: () => void
}) {
  const [open, setOpen] = useState(false)
  const [pairs, setPairs] = useState<SubjectPairView[]>([])
  const [loading, setLoading] = useState(false)
  const [a, setA] = useState('')
  const [b, setB] = useState('')
  const [preview, setPreview] = useState<PairPreview | null>(null)
  const [problem, setProblem] = useState<unknown>(null)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [keep, setKeep] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)

  const pairedIds = useMemo(() => new Set(pairs.flatMap(p => p.subjectIds)), [pairs])
  const floating = (s: SetupSubject) => isFloatingSubject(s) || (s.shortName ?? '').toUpperCase() === 'LIB'
  const choices = useMemo(() =>
    subjects
      .filter(s => s.deliveryType !== 'INTEGRATED' && !floating(s) && !pairedIds.has(s.id))
      .sort((x, y) => x.code.localeCompare(y.code)),
    [subjects, pairedIds],
  )

  async function loadPairs() {
    if (!semester) return
    setLoading(true)
    setLoadError(null)
    try { setPairs(await subjectPairsApi.list(semester)) }
    catch (e) { setPairs([]); setLoadError(e) }
    finally { setLoading(false) }
  }

  useEffect(() => { void loadPairs() }, [semester])

  useEffect(() => {
    setPreview(null)
    setProblem(null)
    setKeep({})
    if (!a || !b || a === b) return
    let live = true
    subjectPairsApi.preview([a, b])
      .then(r => { if (!live) return; setPreview(r); setKeep(Object.fromEntries(r.conflicts.map(c => [c.sectionId, c.defaultFacultyId]))) })
      .catch(e => { if (live) setProblem(e) })
    return () => { live = false }
  }, [a, b])

  async function create() {
    if (!preview || a === b) return
    setBusy(true)
    try {
      const r = await subjectPairsApi.create([a, b], keep)
      say(true, r.message)
      setA(''); setB(''); setPreview(null); setOpen(false)
      onChanged()
      void loadPairs()
    }
    catch (e) { setProblem(toUserMessage(e, 'We could not pair those subjects. Please try again.')) }
    finally { setBusy(false) }
  }

  async function remove(p: SubjectPairView) {
    if (!window.confirm(`Unpair ${p.short}? Teachers keep their sections of both subjects.`)) return
    try {
      const r = await subjectPairsApi.remove(p.id)
      say(true, r.message)
      onChanged()
      void loadPairs()
    }
    catch (e) { say(false, toUserMessage(e, 'We could not unpair those subjects. Please try again.')) }
  }

  const option = (s: SetupSubject) => (
    <option key={s.id} value={s.id}>
      {s.code} · {s.name} ({s.theoryPeriods ? `${s.theoryPeriods}T` : ''}{s.theoryPeriods && s.labPeriods ? ' + ' : ''}{s.labPeriods ? `${s.labPeriods}L` : ''})
    </option>
  )

  const sectionCount = sections.length

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      <div className="px-4 py-3 flex items-center gap-3 flex-wrap border-b border-slate-100">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-700 text-slate-800">Paired subjects · Sem {semester}</h3>
          <p className="text-[0.7857rem] text-slate-500">Pair two subjects (e.g. Data Science + Data Science Lab) so one teacher handles both, like an integrated subject but kept as two papers.</p>
        </div>
        <button
          disabled={loading || choices.length < 2}
          onClick={() => setOpen(v => !v)}
          className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[color:var(--c-600)]/40 text-[color:var(--c-600)] text-xs font-700 hover:bg-blue-50 disabled:opacity-40"
        >
          <Link2 className="w-3.5 h-3.5" /> {open ? 'Close' : 'Pair subjects'}
        </button>
      </div>

      {pairs.length === 0 && !open ? (
        <p className="px-4 py-3 text-[0.8214rem] text-slate-400">No pairs in Sem {semester}.</p>
      ) : (
        <div className="px-4 py-2 flex flex-wrap gap-1.5">
          {pairs.map(p => (
            <span key={p.id} className="inline-flex items-center gap-1.5 px-2 py-1 rounded-full border border-[color:var(--c-600)]/25 bg-[color:var(--c-600)]/[0.06] text-[0.7857rem] font-600 text-[color:var(--c-700)]">
              {p.short}
              <span className="text-slate-500 font-500">· {p.common.length === sectionCount ? `All ${p.common.length} sections` : `Sections ${letters(p.common)}`}</span>
              {p.mixed.length > 0 && <span className="text-amber-700" title="Different teachers in Assign Teachers">({p.mixed.length} mixed)</span>}
              <button onClick={() => remove(p)} title={`Unpair ${p.short}`} className="p-0.5 rounded hover:bg-rose-100 text-slate-400 hover:text-rose-600"><Unlink className="w-3 h-3" /></button>
            </span>
          ))}
        </div>
      )}

      {open && (
        <div className="px-4 py-3 border-t border-slate-100 bg-slate-50/50 space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className={labelCls}>Subject A</label>
              <select className={inputCls} value={a} onChange={e => setA(e.target.value)}>
                <option value="">Choose…</option>
                {choices.filter(s => s.id !== b).map(option)}
              </select>
            </div>
            <div>
              <label className={labelCls}>Subject B</label>
              <select className={inputCls} value={b} onChange={e => setB(e.target.value)}>
                <option value="">Choose…</option>
                {choices.filter(s => s.id !== a).map(option)}
              </select>
            </div>
          </div>
          <p className="text-[0.75rem] text-slate-500">Integrated subjects, floating periods (Library etc.) and subjects already in a pair are not listed. The same subject cannot be chosen in both columns.</p>

          {loadError != null && (
            <ErrorState compact error={loadError} title="Existing pairs could not be loaded" message="The pair list may be incomplete. Try again." onRetry={loadPairs} />
          )}
          {problem ? <InlineError error={problem} message={typeof problem === 'string' ? problem : undefined} /> : null}

          {preview && (
            <div className="space-y-2">
              <div className="rounded-lg border border-[color:var(--c-600)]/25 bg-white px-3 py-2 text-xs text-slate-700">
                <p className="font-700 text-slate-800">{preview.short}</p>
                <p className="text-[0.7857rem]">{preview.a.code} {preview.a.name} ({preview.a.load}) + {preview.b.code} {preview.b.name} ({preview.b.load})</p>
                <p className="text-[0.7857rem] mt-0.5">Sections {letters(preview.common)} · {preview.sameTeacher} already same teacher{preview.prefsMoved > 0 ? ` · ${preview.prefsMoved} preference${preview.prefsMoved === 1 ? '' : 's'} moved` : ''}</p>
              </div>

              {preview.warnings.map(w => (
                <p key={w} className="text-[0.7857rem] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5 flex items-center gap-1.5"><AlertTriangle className="w-3.5 h-3.5 shrink-0" />{w}</p>
              ))}

              {preview.conflicts.length > 0 && (
                <div className="rounded-lg border border-slate-200 overflow-hidden bg-white">
                  <p className="px-3 py-2 text-[0.7857rem] font-700 text-slate-800 bg-slate-50 border-b border-slate-100">
                    {preview.conflicts.length} section{preview.conflicts.length === 1 ? ' has' : 's have'} different teachers. Choose who keeps both.
                  </p>
                  <div className="overflow-x-auto">
                  <table className="w-full min-w-[420px] text-xs">
                    <tbody className="divide-y divide-slate-100">
                      {preview.conflicts.map((c: PairConflict) => (
                        <tr key={c.sectionId}>
                          <td className="px-3 py-2 w-16 font-800 text-slate-700">{letter(c.sectionId)}</td>
                          {c.options.map(o => (
                            <td key={o.facultyId} className="px-3 py-2">
                              <label className="inline-flex items-center gap-2 cursor-pointer">
                                <input type="radio" name={`mini-keep-${c.sectionId}`} className="accent-[color:var(--c-600)]" checked={keep[c.sectionId] === o.facultyId} onChange={() => setKeep(k => ({ ...k, [c.sectionId]: o.facultyId }))} />
                                <span><b className="font-600 text-slate-800">{prettyName(o.name)}</b> <span className="text-slate-400">teaches {o.holds}</span></span>
                              </label>
                            </td>
                          ))}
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
              disabled={busy || !preview || a === b}
              onClick={create}
              className="px-4 py-1.5 rounded-lg bg-[color:var(--c-600)] text-white text-xs font-700 disabled:opacity-40"
            >
              {busy ? 'Pairing…' : preview?.conflicts.length ? `Pair and apply ${preview.conflicts.length} choice${preview.conflicts.length === 1 ? '' : 's'}` : 'Pair'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
