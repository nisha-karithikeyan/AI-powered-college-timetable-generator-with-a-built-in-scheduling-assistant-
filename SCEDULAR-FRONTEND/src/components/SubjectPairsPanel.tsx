import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link2, Unlink, X, AlertTriangle } from 'lucide-react'
import { subjectPairsApi, type PairPreview, type SetupSubject, type SubjectPairView } from '../api'
import { isFloating } from '../utils/subjectOrder'
import { prettyName } from '../utils/names'
import { InlineError } from './Feedback'
import { toUserMessage } from '../errors'

const letter = (id: string) => id.replace(/^Y\d(S\d)?-/, '')
const letters = (ids: string[]) => ids.map(letter).join(', ')
const inputCls = 'w-full border border-slate-200 rounded-md px-2.5 py-1.5 text-xs text-slate-800 focus:outline-none focus:border-[color:var(--c-600)] bg-white'
const labelCls = 'block text-[0.7143rem] font-700 uppercase tracking-wider text-slate-500 mb-1'
const floating = (s: SetupSubject) => isFloating(s) || (s.shortName ?? '').toUpperCase() === 'LIB'

/**
 * Settings → Syllabus → "Paired subjects": two subjects of one semester that one teacher always takes together ("A + B"),
 * like the theory and lab of an integrated subject but kept as two subjects. A pair is one subject for teachers' choices,
 * assignment, workload and the downloads; the timetable still places the two subjects on their own.
 */
export default function SubjectPairsPanel({ semester, subjects, pairs, sectionCount, say, onChanged }: {
  semester: string
  /** this semester's subjects */
  subjects: SetupSubject[]
  /** this semester's pairs */
  pairs: SubjectPairView[]
  /** running sections of the semester (for "all N sections") */
  sectionCount: number
  say: (ok: boolean, text: string) => void
  onChanged: () => void
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  async function unpair(p: SubjectPairView) {
    if (!window.confirm(`Unpair ${p.short}?\n\nTeachers keep the sections they have now, of both subjects. Choices of the pair become choices of ${p.a.code} ${p.a.name}. After this, ${p.a.short} and ${p.b.short} are assigned one by one.`)) return
    setBusy(true)
    try { const r = await subjectPairsApi.remove(p.id); say(true, r.message); onChanged() }
    catch (e) { say(false, toUserMessage(e, 'We could not unpair those subjects. Please try again.')) }
    finally { setBusy(false) }
  }

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      <div className="px-4 py-3 flex items-start gap-3 flex-wrap border-b border-slate-100">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-700 text-slate-800">Paired subjects · Sem {semester}</h3>
        </div>
        <button disabled={busy || subjects.filter(s => !floating(s)).length < 2} onClick={() => setOpen(true)} className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[color:var(--c-600)]/40 text-[color:var(--c-600)] text-xs font-700 hover:bg-blue-50 disabled:opacity-40">
          <Link2 className="w-3.5 h-3.5" /> Pair subjects
        </button>
      </div>
      {pairs.length === 0 ? (
        <p className="px-4 py-3 text-[0.8214rem] text-slate-400">No pairs in Sem {semester}.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {pairs.map(p => (
            <li key={p.id} className="px-4 py-2.5 flex items-start gap-3 text-xs">
              <span className="mt-0.5 shrink-0 text-[0.6429rem] font-800 uppercase tracking-wider px-1.5 py-0.5 rounded bg-[color:var(--c-500)]/12 text-[color:var(--c-700)]">Pair</span>
              <div className="min-w-0 flex-1">
                <p className="font-700 text-slate-800">{p.short} <span className="font-500 text-slate-500">· {p.a.short} {p.a.load} + {p.b.short} {p.b.load} per section</span></p>
                <p className="text-[0.7857rem] text-slate-500 truncate" title={`${p.a.code} ${p.a.name} + ${p.b.code} ${p.b.name}`}>{p.a.code} {p.a.name} + {p.b.code} {p.b.name}</p>
                <p className="text-[0.7857rem] text-slate-500">
                  {p.common.length === sectionCount ? `All ${p.common.length} sections` : `Sections ${letters(p.common)}`} · {p.staffed}/{p.common.length} with a teacher
                </p>
                {(p.onlyA.length > 0 || p.onlyB.length > 0) && (
                  <p className="text-[0.7857rem] text-amber-700 flex items-center gap-1"><AlertTriangle className="w-3 h-3 shrink-0" />
                    {[p.onlyA.length ? `${letters(p.onlyA)} ${p.onlyA.length === 1 ? 'takes' : 'take'} only ${p.a.short}` : '', p.onlyB.length ? `${letters(p.onlyB)} ${p.onlyB.length === 1 ? 'takes' : 'take'} only ${p.b.short}` : ''].filter(Boolean).join('; ')}: assigned on its own there.
                  </p>
                )}
                {p.mixed.length > 0 && <p className="text-[0.7857rem] text-rose-700">Sections {letters(p.mixed)} still have different teachers for the two subjects. Fix them in Assign Teachers.</p>}
              </div>
              <button disabled={busy} onClick={() => unpair(p)} title={`Unpair ${p.short}`} className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 text-[0.7857rem] font-600 text-slate-600 hover:bg-slate-50 disabled:opacity-40">
                <Unlink className="w-3 h-3" /> Unpair
              </button>
            </li>
          ))}
        </ul>
      )}
      {open && createPortal(<PairDialog semester={semester} subjects={subjects} pairs={pairs} say={say} onClose={() => setOpen(false)} onDone={() => { setOpen(false); onChanged() }} />, document.body)}
    </div>
  )
}

/** Pick A and B, see what pairing changes (sections with two different teachers: choose who keeps both), then pair. */
function PairDialog({ semester, subjects, pairs, say, onClose, onDone }: {
  semester: string; subjects: SetupSubject[]; pairs: SubjectPairView[]
  say: (ok: boolean, text: string) => void; onClose: () => void; onDone: () => void
}) {
  const paired = useMemo(() => new Set(pairs.flatMap(p => p.subjectIds)), [pairs])
  const choices = useMemo(() => subjects.filter(s => !floating(s) && !paired.has(s.id)).sort((a, b) => a.code.localeCompare(b.code)), [subjects, paired])
  const [a, setA] = useState('')
  const [b, setB] = useState('')
  const [preview, setPreview] = useState<PairPreview | null>(null)
  const [problem, setProblem] = useState<unknown>(null)
  const [keep, setKeep] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setPreview(null); setProblem(null); setKeep({})
    if (!a || !b) return
    let live = true
    subjectPairsApi.preview([a, b])
      .then(r => { if (!live) return; setPreview(r); setKeep(Object.fromEntries(r.conflicts.map(c => [c.sectionId, c.defaultFacultyId]))) })
      .catch(e => { if (live) setProblem(e) })
    return () => { live = false }
  }, [a, b])

  async function save() {
    if (!preview) return
    setBusy(true)
    try { const r = await subjectPairsApi.create([a, b], keep); say(true, r.message); onDone() }
    catch (e: any) { setProblem(e) }
    finally { setBusy(false) }
  }

  const option = (s: SetupSubject) => <option key={s.id} value={s.id}>{s.code} · {s.name} ({s.theoryPeriods ? `${s.theoryPeriods}T` : ''}{s.theoryPeriods && s.labPeriods ? ' + ' : ''}{s.labPeriods ? `${s.labPeriods}L` : ''})</option>

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-2xl max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-3 border-b border-slate-100 flex items-center">
          <div>
            <h3 className="text-sm font-700 text-slate-800">Pair subjects · Sem {semester}</h3>
          </div>
          <button onClick={onClose} className="ml-auto p-1 rounded hover:bg-slate-100 text-slate-500"><X className="w-4 h-4" /></button>
        </div>
        <div className="p-5 space-y-4 overflow-y-auto">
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

          {problem ? <InlineError error={problem} message={typeof problem === 'string' ? problem : undefined} /> : null}

          {preview && (
            <div className="space-y-3">
              <div className="rounded-lg border border-[color:var(--c-600)]/25 bg-[color:var(--c-600)]/[0.04] px-3 py-2 text-xs text-slate-700">
                <p className="font-700 text-slate-800">{preview.short}</p>
                <p className="text-[0.7857rem]">{preview.a.code} {preview.a.name} ({preview.a.load}) + {preview.b.code} {preview.b.name} ({preview.b.load})</p>
                <p className="text-[0.7857rem] mt-0.5">Per section: <b>{preview.a.short} {preview.a.load} + {preview.b.short} {preview.b.load}</b> · sections {letters(preview.common)}</p>
              </div>
              {preview.warnings.map(w => <p key={w} className="text-[0.7857rem] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5 flex items-center gap-1.5"><AlertTriangle className="w-3.5 h-3.5 shrink-0" />{w}</p>)}

              {preview.conflicts.length > 0 && (
                <div className="rounded-lg border border-slate-200 overflow-hidden">
                  <p className="px-3 py-2 text-[0.8214rem] font-700 text-slate-800 bg-slate-50 border-b border-slate-100">
                    {preview.conflicts.length} section{preview.conflicts.length === 1 ? ' has' : 's have'} different teachers for {preview.a.short} and {preview.b.short}. Choose who keeps both.
                  </p>
                  <div className="overflow-x-auto">
                  <table className="w-full min-w-[420px] text-xs">
                    <tbody className="divide-y divide-slate-100">
                      {preview.conflicts.map(c => (
                        <tr key={c.sectionId}>
                          <td className="px-3 py-2 w-16 font-800 text-slate-700">{letter(c.sectionId)}</td>
                          {c.options.map(o => (
                            <td key={o.facultyId} className="px-3 py-2">
                              <label className="inline-flex items-center gap-2 cursor-pointer">
                                <input type="radio" name={`keep-${c.sectionId}`} className="accent-[color:var(--c-600)]" checked={keep[c.sectionId] === o.facultyId} onChange={() => setKeep(k => ({ ...k, [c.sectionId]: o.facultyId }))} />
                                <span><b className="font-600 text-slate-800">{prettyName(o.name)}</b> <span className="text-slate-400">teaches {o.holds} now</span></span>
                              </label>
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  </div>
                  <p className="px-3 py-1.5 text-[0.75rem] text-slate-500 border-t border-slate-100">The other teacher is taken off that section for both subjects. Default: the teacher of {preview.a.short}.</p>
                </div>
              )}
              {preview.completes.length > 0 && (
                <p className="text-[0.7857rem] text-slate-600">{preview.completes.map(c => `${letter(c.sectionId)}: ${prettyName(c.name)} also takes ${c.adds}`).join(' · ')}</p>
              )}
              <p className="text-[0.7857rem] text-slate-500">
                {preview.sameTeacher > 0 && `${preview.sameTeacher} section${preview.sameTeacher === 1 ? ' already has' : 's already have'} the same teacher for both. `}
                {preview.prefsMoved > 0 && `${preview.prefsMoved} teacher choice${preview.prefsMoved === 1 ? '' : 's'} of ${preview.b.short} become choices of the pair.`}
              </p>
            </div>
          )}
        </div>
        <div className="px-5 py-3 border-t border-slate-100 flex justify-end gap-2">
          <button onClick={onClose} className="px-4 py-1.5 rounded-lg border border-slate-200 text-xs font-600 text-slate-600 hover:bg-slate-50">Cancel</button>
          <button disabled={busy || !preview} onClick={save} className="px-4 py-1.5 rounded-lg bg-[color:var(--c-600)] text-white text-xs font-700 disabled:opacity-40">
            {busy ? 'Pairing…' : preview?.conflicts.length ? `Pair and apply ${preview.conflicts.length} choice${preview.conflicts.length === 1 ? '' : 's'}` : 'Pair'}
          </button>
        </div>
      </div>
    </div>
  )
}
