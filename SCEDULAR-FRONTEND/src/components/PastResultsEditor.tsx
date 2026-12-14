import { useCallback, useEffect, useMemo, useState } from 'react'
import { Plus, Trash2, Check } from 'lucide-react'
import { api, pastResultsApi, type PastResultRow, type PastTerm, type PastTerms, type Subject } from '../api'
import { ErrorState, InlineError } from './Feedback'
import { toUserMessage } from '../errors'

const LETTERS = 'ABCDEFGHIJKL'.split('')
const ODD = ['I', 'III', 'V', 'VII'], EVEN = ['II', 'IV', 'VI', 'VIII']
const field = 'rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[0.8929rem] text-slate-800 focus:outline-none focus:border-[color:var(--c-600)] focus:ring-2 focus:ring-[color:var(--c-600)]/15'

interface Draft {
  key: string; id?: number; semester: string
  subjectId: string            // '' = not chosen, '__other' = typed name
  otherName: string; sections: string[]; pass: string
  dirty: boolean; saving?: boolean; error?: unknown
}

const fromRow = (r: PastResultRow): Draft => ({
  key: `r${r.id}`, id: r.id, semester: r.semester, subjectId: r.subjectId ?? '__other', otherName: r.subjectId ? '' : r.subjectName,
  sections: r.sections, pass: String(r.passPercent), dirty: false,
})

/** Parse "B, D, F" / "bdf" into ["B","D","F"]. */
const parseLetters = (s: string) => [...new Set(s.toUpperCase().replace(/[^A-Z]/g, '').split(''))].sort()

function problem(d: Draft): string | null {
  if (!d.subjectId || (d.subjectId === '__other' && d.otherName.trim().length < 2)) return 'Choose a subject.'
  if (d.sections.length === 0) return 'Pick at least one section.'
  const p = Number(d.pass)
  if (d.pass.trim() === '' || !Number.isFinite(p) || p < 0 || p > 100) return 'Pass % must be 0 to 100.'
  return null
}

/**
 * Class results for the last two semesters: per subject, the sections taken and the pass percentage.
 * Teachers edit their own (facultyId omitted); the HOD passes any teacher's id.
 */
export default function PastResultsEditor({ facultyId, onChanged }: { facultyId?: string; onChanged?: () => void }) {
  const [terms, setTerms] = useState<PastTerms | null>(null)
  const [odd, setOdd] = useState<Draft[]>([])
  const [even, setEven] = useState<Draft[]>([])
  const [subjects, setSubjects] = useState<Subject[]>([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState<unknown>(null)

  const load = useCallback(async () => {
    try {
      const [r, s] = await Promise.all([pastResultsApi.get(facultyId), api.subjects.list()])
      setTerms(r.terms); setOdd(r.pastOdd.map(fromRow)); setEven(r.pastEven.map(fromRow)); setSubjects(s); setErr(null)
    } catch (e) { setErr(e) }
    finally { setLoading(false) }
  }, [facultyId])
  useEffect(() => { setLoading(true); load() }, [load])

  if (loading) return <p className="text-sm text-slate-400 py-4">Loading…</p>
  if (err || !terms) return (
    <ErrorState
      compact
      error={err}
      title="Past results could not be loaded"
      message="We could not read the results for the last two semesters. Try again."
      onRetry={load}
    />
  )
  return (
    <div className="grid gap-5 xl:grid-cols-2">
      <Block term={terms.pastOdd} sems={ODD} rows={odd} setRows={setOdd} subjects={subjects} facultyId={facultyId} onSaved={() => { onChanged?.() }} />
      <Block term={terms.pastEven} sems={EVEN} rows={even} setRows={setEven} subjects={subjects} facultyId={facultyId} onSaved={() => { onChanged?.() }} />
    </div>
  )
}

function Block({ term, sems, rows, setRows, subjects, facultyId, onSaved }: {
  term: PastTerm; sems: string[]; rows: Draft[]; setRows: React.Dispatch<React.SetStateAction<Draft[]>>
  subjects: Subject[]; facultyId?: string; onSaved: () => void
}) {
  const bySem = useMemo(() => Object.fromEntries(sems.map(s => [s, subjects.filter(x => x.semester === s).sort((a, b) => a.code.localeCompare(b.code))])), [subjects, sems])
  // a field edit marks the row unsaved and clears its message; a status update (saving / error) does not
  const patch = (key: string, p: Partial<Draft>) => setRows(rs => rs.map(r => (r.key !== key ? r
    : p.saving !== undefined || p.error !== undefined ? { ...r, ...p } : { ...r, ...p, dirty: true, error: null })))

  function addRow() {
    const firstWithSubjects = sems.find(s => bySem[s]?.length) ?? sems[0]
    setRows(rs => [...rs, { key: `n${Date.now()}`, semester: firstWithSubjects, subjectId: '', otherName: '', sections: [], pass: '', dirty: true }])
  }

  async function save(d: Draft) {
    const bad = problem(d)
    if (bad) return patch(d.key, { error: bad })
    patch(d.key, { saving: true, error: null })
    const body = {
      academicYear: term.academicYear, semester: d.semester, sections: d.sections, passPercent: Number(d.pass),
      ...(d.subjectId === '__other' ? { subjectName: d.otherName.trim() } : { subjectId: d.subjectId }),
    }
    try {
      const row = d.id ? await pastResultsApi.update(d.id, body) : await pastResultsApi.add({ ...body, ...(facultyId && { facultyId }) })
      setRows(rs => rs.map(r => (r.key === d.key ? { ...r, id: row.id, saving: false, dirty: false, error: null, pass: String(row.passPercent), sections: row.sections ?? d.sections } : r)))
      onSaved()
    } catch (e: any) { setRows(rs => rs.map(r => (r.key === d.key ? { ...r, saving: false, error: e } : r))) }
  }

  async function remove(d: Draft) {
    if (d.id) {
      if (!window.confirm('Delete this result?')) return
      try { await pastResultsApi.remove(d.id); onSaved() } catch (e: any) { return patch(d.key, { error: e }) }
    }
    setRows(rs => rs.filter(r => r.key !== d.key))
  }

  return (
    <section className="rounded-2xl ring-1 ring-slate-200 bg-white/70 p-4">
      <div className="flex items-baseline justify-between gap-2 mb-3">
        <h3 className="font-700 text-[1rem] text-slate-900">{term.label}</h3>
        <span className="text-[0.7857rem] text-slate-400">Sem {sems.join(', ')}</span>
      </div>
      {rows.length === 0 && <p className="text-[0.8929rem] text-slate-500 mb-3">No subjects entered yet.</p>}
      <div className="space-y-2.5">
        {rows.map(d => {
          const opts = bySem[d.semester] ?? []
          return (
            <div key={d.key} className={`rounded-xl border px-3 py-2.5 ${d.dirty ? 'border-[color:var(--c-600)]/40 bg-[color:var(--c-600)]/[0.03]' : 'border-slate-200 bg-white'}`}>
              <div className="flex flex-wrap items-center gap-2">
                <select aria-label="Semester" className={`${field} w-[86px]`} value={d.semester} onChange={e => patch(d.key, { semester: e.target.value, subjectId: d.subjectId === '__other' ? '__other' : '' })}>
                  {sems.map(s => <option key={s} value={s}>Sem {s}</option>)}
                </select>
                <select aria-label="Subject" className={`${field} flex-1 min-w-[180px]`} value={d.subjectId} onChange={e => patch(d.key, { subjectId: e.target.value })}>
                  <option value="">Choose subject…</option>
                  {opts.map(o => <option key={o.id} value={o.id}>{o.code} · {o.name}</option>)}
                  <option value="__other">Other (type the name)</option>
                </select>
                <div className="relative w-[84px]">
                  <input aria-label="Pass percentage" type="number" min={0} max={100} step={0.1} placeholder="Pass" className={`${field} w-full pr-6 text-right`} value={d.pass} onChange={e => patch(d.key, { pass: e.target.value })} />
                  <span className="absolute right-2 top-1.5 text-[0.8571rem] text-slate-400">%</span>
                </div>
              </div>
              {d.subjectId === '__other' && (
                <input className={`${field} w-full mt-2`} placeholder="Subject name" value={d.otherName} onChange={e => patch(d.key, { otherName: e.target.value })} />
              )}
              <div className="flex flex-wrap items-center gap-1 mt-2">
                <span className="text-[0.7857rem] font-600 uppercase tracking-wider text-slate-500 mr-1">Sections</span>
                {LETTERS.map(l => {
                  const on = d.sections.includes(l)
                  return (
                    <button key={l} type="button" aria-pressed={on} onClick={() => patch(d.key, { sections: on ? d.sections.filter(x => x !== l) : [...d.sections, l].sort() })}
                      className={`w-6 h-6 rounded-md text-[0.8214rem] font-700 transition ${on ? 'bg-[color:var(--c-600)] text-white' : 'bg-slate-100 text-slate-500 hover:bg-slate-200'}`}>{l}</button>
                  )
                })}
                <input aria-label="Sections as text" className={`${field} w-[76px] ml-1 !py-0.5`} placeholder="B, D, F" key={d.sections.join('')} defaultValue={d.sections.join(', ')}
                  onBlur={e => { const xs = parseLetters(e.target.value); if (xs.join() !== d.sections.join()) patch(d.key, { sections: xs }) }} />
                <span className="ml-auto flex items-center gap-1">
                  {d.dirty && (
                    <button type="button" disabled={d.saving} onClick={() => save(d)} className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-[color:var(--c-600)] text-white text-[0.8571rem] font-600 disabled:opacity-50">
                      <Check size={13} /> {d.saving ? 'Saving…' : 'Save'}
                    </button>
                  )}
                  {!d.dirty && d.id && <span className="text-[0.7857rem] text-slate-400 px-1">Saved</span>}
                  <button type="button" title="Remove" onClick={() => remove(d)} className="p-1.5 rounded-lg text-slate-300 hover:text-rose-500 hover:bg-rose-50"><Trash2 size={14} /></button>
                </span>
              </div>
              {d.error ? (
                <div className="mt-1.5">
                  <InlineError
                    error={d.error}
                    message={typeof d.error === 'string' ? d.error : toUserMessage(d.error, 'We could not save this result. Please try again.')}
                  />
                </div>
              ) : null}
            </div>
          )
        })}
      </div>
      <button type="button" onClick={addRow} className="mt-3 inline-flex items-center gap-1.5 text-[0.8929rem] font-600 text-[color:var(--c-700)] hover:underline"><Plus size={14} /> Add subject</button>
    </section>
  )
}
