import { useCallback, useEffect, useState } from 'react'
import { Download } from 'lucide-react'
import { api, downloadFile, type DataCheck, type ImportKind, type ImportMode } from '../api'
import { notifyError } from '../notify'
import { ErrorState } from './Feedback'
import ImportWizard, { ReadyPanel } from './ImportWizard'
import { PillTabs } from './ui'

const STEPS: { kind: ImportKind; title: string; hint: string; count: (c: DataCheck) => string }[] = [
  { kind: 'sections', title: 'Sections', hint: 'Classes per semester', count: c => `${c.counts.sections} now` },
  { kind: 'syllabus', title: 'Syllabus', hint: 'Subjects & lab periods', count: c => `${c.counts.subjects} subjects now` },
  { kind: 'teachers', title: 'Teachers', hint: 'Faculty roster & experience', count: c => `${c.counts.teachers} now` },
  { kind: 'workload', title: 'Workload', hint: 'Direct teacher-to-class allocation', count: c => `${c.counts.assignments ?? 0} assignments now` },
  { kind: 'pinned', title: 'Pinned Periods', hint: 'Fixed lab blocks & library slots', count: c => `${c.counts.pinned ?? 0} pinned now` },
]

/** Settings -> Import: one template on top, then two modes: Add with existing (merge) or Delete all & create by importing (fresh start). */
export default function SetupImportTab({ say }: { say: (ok: boolean, text: string) => void }) {
  const [check, setCheck] = useState<DataCheck | null>(null)
  const [mode, setMode] = useState<ImportMode>('add')
  const [open, setOpen] = useState<ImportKind | null>(null)
  const [loadError, setLoadError] = useState<unknown>(null)
  const load = useCallback(() => {
    setLoadError(null)
    api.bulkImport.dataCheck().then(setCheck).catch(e => { setLoadError(e); setCheck(null) })
  }, [])
  useEffect(() => { load() }, [load])
  const reset = mode === 'reset'

  return (
    <div className="space-y-4 max-w-4xl">
      {loadError != null && (
        <ErrorState compact error={loadError} title="Import status unavailable" message="We couldn't check the current dataset." onRetry={load} />
      )}
      <div className="bg-white/80 border border-slate-200 rounded-2xl px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h3 className="text-sm font-700 text-slate-800">Import from Excel</h3>
          <p className="text-xs text-slate-500 mt-0.5">Template workbook includes Sections, Syllabus, Teachers, Workload, and Pinned Periods sheets.</p>
        </div>
        <button onClick={() => downloadFile('/setup/import/template/all', 'SCEDULAR-All-in-one-Template.xlsx').catch(e => notifyError(e, { key: 'import-template-download', message: "We couldn't download the template. Please try again." }))} className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[color:var(--c-600)] text-white text-xs font-700"><Download className="w-3.5 h-3.5" /> Download all-in-one template</button>
      </div>

      <div className="space-y-2">
        <PillTabs
          value={mode}
          onChange={setMode}
          tabs={[
            { id: 'add' as ImportMode, label: 'Add with existing (Merge / Append)' },
            { id: 'reset' as ImportMode, label: 'Delete all & create by importing (Fresh start)' },
          ]}
        />
        {reset ? (
          <div className="rounded-xl bg-rose-50/80 border border-rose-200 p-3 text-xs text-rose-800 flex items-start gap-2">
            <span className="font-bold text-sm leading-none mt-0.5">⚠️</span>
            <div>
              <span className="font-700">Delete all & create by importing:</span> Existing records of the selected type will be completely erased and replaced by the rows in the uploaded Excel file. HOD password confirmation is required.
            </div>
          </div>
        ) : (
          <div className="rounded-xl bg-slate-50/80 border border-slate-200 p-3 text-xs text-slate-600 flex items-start gap-2">
            <span className="font-bold text-sm leading-none mt-0.5">ℹ️</span>
            <div>
              <span className="font-700">Add with existing:</span> Rows from your Excel file are added or updated into the existing dataset without deleting current records.
            </div>
          </div>
        )}
      </div>

      <div className={`rounded-2xl border p-4 ${reset ? 'bg-rose-50/40 border-rose-200' : 'bg-white/80 border-slate-200'}`}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          {STEPS.map((s, i) => (
            <div key={s.kind} className="rounded-xl bg-white border border-slate-200 p-3 flex flex-col justify-between shadow-sm">
              <div>
                <div className="flex items-center gap-2">
                  <span className="w-5 h-5 rounded-full bg-[color:var(--c-600)] text-white text-[0.7857rem] font-800 grid place-items-center">{i + 1}</span>
                  <h4 className="text-sm font-700 text-slate-800">{s.title}</h4>
                </div>
                <p className="text-[0.7143rem] text-slate-400 mt-1">{s.hint}</p>
                <p className="text-[0.7857rem] font-600 text-slate-600 mt-2">{check ? s.count(check) : '—'}</p>
              </div>
              <button
                onClick={() => setOpen(s.kind)}
                className={`mt-3 w-full px-3 py-1.5 rounded-full text-xs font-700 transition ${
                  reset
                    ? 'border border-rose-300 text-rose-700 hover:bg-rose-50'
                    : 'bg-[color:var(--c-600)] text-white hover:bg-[color:var(--c-700)]'
                }`}
              >
                {reset ? `Delete all & import ${s.title.toLowerCase()}` : `Add ${s.title.toLowerCase()}`}
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="bg-white/80 border border-slate-200 rounded-2xl p-4">
        <h3 className="text-sm font-700 text-slate-800 mb-2">Readiness</h3>
        <ReadyPanel check={check} />
      </div>

      {open && <ImportWizard key={`${mode}-${open}`} kind={open} mode={mode} onClose={() => setOpen(null)} onDone={() => { load(); say(true, reset ? 'Reset & import finished.' : 'Import finished.') }} />}
    </div>
  )
}
