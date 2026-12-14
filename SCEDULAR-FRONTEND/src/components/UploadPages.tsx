import { time12 } from '../utils/time12'
import { useEffect, useRef, useState } from 'react'
import { PageHeader, Btn, Section, GlassPanel, Chip, PillTabs } from './ui'
import type { Page } from '../types'
import { api, downloadFile, type ScheduleConfig, type ImportDiagnostic, type MasterImportPreview, type MasterImportCommitResult, type ImportMode } from '../api'
import { ErrorState, InlineError } from './Feedback'
import { notifyError } from '../notify'
import { Download, Upload } from 'lucide-react'
import ImportWizard from './ImportWizard'

function BackBtn({ navigate }: { navigate: (p: Page) => void }) {
  return (
    <button
      onClick={() => navigate('dashboard')}
      className="flex items-center gap-1.5 px-3 py-2 rounded-full text-sm font-500 text-slate-600 glass-pill transition"
    >
      <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
      </svg>
      Back
    </button>
  )
}

function DiagnosticList({ title, items, tone }: { title: string; items: ImportDiagnostic[]; tone: 'error' | 'warning' }) {
  if (!items.length) return null
  const box = tone === 'error' ? 'bg-rose-400/10 border-rose-300/40' : 'bg-amber-400/10 border-amber-300/40'
  const text = tone === 'error' ? 'text-rose-700' : 'text-amber-700'
  return (
    <div className={`rounded-2xl border ${box} overflow-hidden`}>
      <div className={`px-4 py-3 font-700 text-sm ${text}`}>{title} · {items.length}</div>
      <div className="divide-y divide-white/50 max-h-80 overflow-auto">
        {items.map((item, index) => (
          <div key={`${item.code}-${item.sheet}-${item.row}-${index}`} className="px-4 py-3 text-xs">
            <div className={`font-mono font-700 ${text}`}>{item.code}</div>
            <div className="text-slate-700 mt-1">{item.message}</div>
            <div className="text-slate-400 mt-1">
              {[item.sheet && `Sheet: ${item.sheet}`, item.row && `Row: ${item.row}`, item.field && `Field: ${item.field}`].filter(Boolean).join(' · ')}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function ImportSummary({ summary }: { summary: Record<string, number> }) {
  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
      {Object.entries(summary).map(([key, value]) => (
        <div key={key} className="rounded-xl bg-white/45 border border-white/60 px-3 py-2">
          <div className="text-[0.7143rem] uppercase tracking-wider text-slate-400 font-700">{key}</div>
          <div className="text-lg font-800 text-slate-800">{value}</div>
        </div>
      ))}
    </div>
  )
}

export function UploadCurriculum({ navigate }: { navigate: (p: Page) => void }) {
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<MasterImportPreview | null>(null)
  const [committed, setCommitted] = useState<MasterImportCommitResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  async function previewFile(nextFile: File) {
    setFile(nextFile)
    setPreview(null)
    setCommitted(null)
    setError(null)
    setBusy(true)
    try {
      setPreview(await api.importMaster.preview(nextFile))
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
    }
  }

  async function commit() {
    if (!file || !preview?.valid) return
    setBusy(true)
    setError(null)
    try {
      setCommitted(await api.importMaster.commit(file))
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <PageHeader title="Master Excel Import">
        <BackBtn navigate={navigate} />
      </PageHeader>

      <div className="max-w-4xl mx-auto space-y-5">
        <GlassPanel className="p-5">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div>
              <p className="text-sm font-700 text-slate-800">Master Template</p>
            </div>
            <div className="flex items-center gap-2">
              <a href={`${import.meta.env.BASE_URL}scedular_master_template.xlsx`} download className="inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-700 text-[color:var(--ink-800)] bg-white/70 border border-white/80 hover:bg-white transition">
                Download Master Template
              </a>
            </div>
          </div>
        </GlassPanel>

        <input ref={inputRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={e => e.target.files?.[0] && previewFile(e.target.files[0])} />
        <div
          onClick={() => inputRef.current?.click()}
          className="glass rounded-3xl p-14 text-center cursor-pointer hover:bg-white/55 transition-all group border-2 border-dashed border-white/60"
        >
          <div className="w-16 h-16 rounded-2xl flex items-center justify-center mx-auto mb-4 bg-gradient-to-br from-[var(--ink-800)]/20 to-[var(--accent)]/20 group-hover:from-[var(--ink-800)]/30 group-hover:to-[var(--accent)]/30 transition">
            <svg className="w-8 h-8 text-[color:var(--ink-800)]" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M7 16a4 4 0 01-.88-7.903A5 5 0 0115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" /></svg>
          </div>
          <p className="font-display font-700 text-lg text-slate-800">{file?.name ?? 'Upload Master Excel workbook'}</p>
          <div className="flex items-center justify-center gap-2 mt-4"><Chip>.xlsx</Chip><Chip>.xls</Chip></div>
        </div>

        {busy && <p className="text-sm text-slate-500 text-center">{preview ? 'Importing validated dataset…' : 'Parsing, normalizing and validating workbook…'}</p>}
        {error ? <InlineError error={error} message="We could not process that workbook. Check the file and try again." /> : null}

        {preview && (
          <GlassPanel className="p-5 space-y-5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-xs uppercase tracking-wider font-700 text-slate-500">Import Preview</p>
                <h2 className={`font-display font-800 text-xl mt-1 ${preview.valid ? 'text-emerald-700' : 'text-rose-700'}`}>
                  {preview.valid ? 'Workbook is ready to import' : 'Import blocked — fix the workbook'}
                </h2>
              </div>
              <span className={`px-3 py-1 rounded-full text-xs font-800 ${preview.valid ? 'bg-emerald-400/15 text-emerald-700' : 'bg-rose-400/15 text-rose-700'}`}>
                {preview.valid ? 'VALID' : 'ERRORS'}
              </span>
            </div>
            <ImportSummary summary={preview.summary} />
            <DiagnosticList title="Errors" items={preview.errors} tone="error" />
            <DiagnosticList title="Warnings" items={preview.warnings} tone="warning" />
            {preview.valid && !committed && (
              <div className="flex justify-end gap-2 pt-2 border-t border-white/50">
                <Btn variant="secondary" onClick={() => { setFile(null); setPreview(null); if (inputRef.current) inputRef.current.value = '' }}>Choose Another</Btn>
                <Btn onClick={commit} disabled={busy}>Confirm & Import</Btn>
              </div>
            )}
            {committed && (
              <div className="rounded-2xl bg-emerald-400/10 border border-emerald-300/40 p-4">
                <p className="font-700 text-emerald-700">Dataset imported successfully.</p>
                <p className="text-xs text-slate-500 mt-1">The canonical dataset is now ready for timetable generation.</p>
                <div className="flex justify-end gap-2 mt-3"><Btn variant="secondary" onClick={() => navigate('data-hub')}>Data Hub</Btn><Btn onClick={() => navigate('generate')}>Generate Timetable →</Btn></div>
              </div>
            )}
          </GlassPanel>
        )}
      </div>
    </div>
  )
}

export function UploadWorkload({ navigate }: { navigate: (p: Page) => void }) {
  const [mode, setMode] = useState<ImportMode>('add')
  const [wizardOpen, setWizardOpen] = useState(false)
  const [successMsg, setSuccessMsg] = useState<string | null>(null)
  const reset = mode === 'reset'

  return (
    <div>
      <PageHeader title="Direct Workload Import">
        <BackBtn navigate={navigate} />
      </PageHeader>
      <div className="max-w-4xl mx-auto space-y-5">
        <GlassPanel className="p-5">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div>
              <p className="text-sm font-700 text-slate-800">Faculty Workload Template</p>
              <p className="text-xs text-slate-500 mt-0.5">Direct subject, section, teacher and component allocation without needing teacher preference submissions.</p>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => downloadFile('/setup/import/template/workload', 'SCEDULAR-Workload-Template.xlsx').catch(e => notifyError(e, { key: 'workload-template', message: 'Could not download template.' }))}
                className="inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-700 text-[color:var(--ink-800)] bg-white/70 border border-white/80 hover:bg-white transition"
              >
                <Download className="w-4 h-4" /> Download Workload Template
              </button>
            </div>
          </div>
        </GlassPanel>

        <GlassPanel className="p-5 space-y-4">
          <div className="space-y-2">
            <label className="text-xs font-700 text-slate-500 uppercase tracking-wider">Import Mode</label>
            <PillTabs
              value={mode}
              onChange={setMode}
              tabs={[
                { id: 'add' as ImportMode, label: 'Add with existing (Merge / Append)' },
                { id: 'reset' as ImportMode, label: 'Delete all & create by importing (Fresh start)' },
              ]}
            />
            {reset ? (
              <div className="rounded-xl bg-rose-50 border border-rose-200 p-3 text-xs text-rose-800 flex items-start gap-2">
                <span className="font-bold text-sm leading-none mt-0.5">⚠️</span>
                <div>
                  <span className="font-700">Delete all & create fresh:</span> All existing teaching assignments and generated timetables will be cleared and replaced with the rows in the uploaded workbook. HOD password is required.
                </div>
              </div>
            ) : (
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-xs text-slate-600 flex items-start gap-2">
                <span className="font-bold text-sm leading-none mt-0.5">ℹ️</span>
                <div>
                  <span className="font-700">Add with existing:</span> New allocations will be added and existing ones updated in-place without removing other assignments.
                </div>
              </div>
            )}
          </div>

          <div
            onClick={() => setWizardOpen(true)}
            className="glass rounded-3xl p-10 text-center cursor-pointer hover:bg-white/55 transition-all group border-2 border-dashed border-white/60"
          >
            <div className="w-14 h-14 rounded-2xl flex items-center justify-center mx-auto mb-3 bg-gradient-to-br from-[var(--ink-800)]/20 to-[var(--accent)]/20 group-hover:from-[var(--ink-800)]/30 group-hover:to-[var(--accent)]/30 transition">
              <Upload className="w-7 h-7 text-[color:var(--ink-800)]" />
            </div>
            <p className="font-display font-700 text-base text-slate-800">
              {reset ? 'Upload Excel to Delete All & Create Fresh Workload' : 'Upload Excel to Add / Merge Workload'}
            </p>
            <p className="text-xs text-slate-500 mt-1">Click to open interactive review wizard with on-screen error checking and fix tools</p>
            <div className="flex items-center justify-center gap-2 mt-3"><Chip>.xlsx</Chip><Chip>.xls</Chip></div>
          </div>

          {successMsg && (
            <div className="rounded-2xl bg-emerald-400/10 border border-emerald-300/40 p-4 flex items-center justify-between">
              <div>
                <p className="font-700 text-emerald-700">{successMsg}</p>
                <p className="text-xs text-slate-500 mt-0.5">The workload allocation is updated and ready for timetable generation.</p>
              </div>
              <div className="flex gap-2">
                <Btn variant="secondary" onClick={() => navigate('hod-allocation-review')}>Review Allocations</Btn>
                <Btn onClick={() => navigate('generate')}>Generate Timetable →</Btn>
              </div>
            </div>
          )}
        </GlassPanel>

        <div className="flex justify-between items-center text-xs text-slate-500 px-2">
          <span>Need to import sections, syllabus, or faculty first?</span>
          <button onClick={() => navigate('settings')} className="font-700 text-[color:var(--c-700)] hover:underline">
            Go to Settings → Import
          </button>
        </div>
      </div>

      {wizardOpen && (
        <ImportWizard
          key={`${mode}-workload`}
          kind="workload"
          mode={mode}
          onClose={() => setWizardOpen(false)}
          onDone={() => {
            setWizardOpen(false)
            setSuccessMsg(reset ? 'Workload replaced successfully.' : 'Workload imported successfully.')
          }}
        />
      )}
    </div>
  )
}

const ALL_DAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']
const SEM_OPTIONS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII']

export function ConstraintManagement({ navigate }: { navigate: (p: Page) => void }) {
  const [config, setConfig] = useState<ScheduleConfig | null>(null)
  const [workingDays, setWorkingDays] = useState<string[]>([])
  const [semesterDays, setSemesterDays] = useState<Record<string, string[]>>({})
  const [maxConsec, setMaxConsec] = useState<number>(0)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    setError(null)
    api.config
      .get()
      .then(c => {
        setConfig(c)
        setWorkingDays(c.workingDays)
        setSemesterDays(c.semesterDays ?? {})
        setMaxConsec(c.maxConsecutiveTheoryPeriods ?? 0)
      })
      .catch(e => setError(e))
      .finally(() => setLoading(false))
  }, [reloadKey])

  function toggleDay(day: string) {
    setSaved(false)
    setWorkingDays(prev => (prev.includes(day) ? prev.filter(d => d !== day) : [...prev, day]))
  }

  function toggleSemesterDay(semester: string, day: string) {
    setSaved(false)
    setSemesterDays(prev => {
      const current = prev[semester] ?? workingDays
      const next = current.includes(day) ? current.filter(d => d !== day) : [...current, day]
      if (!next.length) return prev // a semester needs at least one teaching day
      const normalized = workingDays.filter(d => next.includes(d))
      if (normalized.length === workingDays.length) {
        const copy = { ...prev }
        delete copy[semester]
        return copy
      }
      return { ...prev, [semester]: normalized }
    })
  }

  function clearSemesterDays(semester: string) {
    setSaved(false)
    setSemesterDays(prev => {
      const copy = { ...prev }
      delete copy[semester]
      return copy
    })
  }

  async function handleSave() {
    if (!config) return
    setSaving(true)
    setError(null)
    try {
      // Drop days that are no longer working days, and do not store a "restriction" that is the full working week.
      const normalized: Record<string, string[]> = {}
      for (const semester of SEM_OPTIONS) {
        const chosen = semesterDays[semester]
        if (!chosen) continue
        const days = workingDays.filter(d => chosen.includes(d))
        if (days.length && days.length !== workingDays.length) normalized[semester] = days
      }
      const updated = await api.config.update({
        ...config,
        workingDays,
        maxConsecutiveTheoryPeriods: maxConsec > 0 ? maxConsec : null,
        semesterDays: Object.keys(normalized).length ? normalized : undefined,
      })
      setConfig(updated)
      setSemesterDays(updated.semesterDays ?? {})
      setSaved(true)
    } catch (e) {
      notifyError(e, { key: 'constraints-save', message: 'We could not save the schedule constraints. Please try again.' })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div>
      <PageHeader title="Constraint Management">
        <BackBtn navigate={navigate} />
      </PageHeader>

      {error ? (
        <ErrorState
          compact
          error={error}
          title="Schedule constraints could not be loaded"
          message="We could not read the department schedule settings. Try again."
          onRetry={() => setReloadKey(k => k + 1)}
        />
      ) : null}
      {loading && <p className="text-sm text-slate-400">Loading schedule configuration…</p>}

      {config && (
        <>
          <Section title="College Constraints">
            <div className="grid gap-5" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}>
              <div>
                <label className="block text-xs font-600 text-slate-500 uppercase tracking-wider mb-1.5">Working Days</label>
                <div className="flex flex-wrap gap-2 mt-1">
                  {ALL_DAYS.map(d => (
                    <label key={d} className="flex items-center gap-1.5 cursor-pointer glass-pill rounded-full px-2.5 py-1">
                      <input type="checkbox" checked={workingDays.includes(d)} onChange={() => toggleDay(d)} className="accent-[color:var(--ink-800)]" />
                      <span className="text-sm text-slate-600">{d}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-xs font-600 text-slate-500 uppercase tracking-wider mb-1.5">Period Grid</label>
                <div className="flex flex-wrap gap-2 mt-1">
                  {config.periods.map(p => (
                    <span key={p.index} className="px-2.5 py-1 rounded-lg text-xs font-mono glass-pill text-slate-600">
                      {p.label} {time12(p.start)}–{time12(p.end)}
                    </span>
                  ))}
                </div>
              </div>
              <div>
                <label htmlFor="max-consec-input" className="block text-xs font-600 text-slate-500 uppercase tracking-wider mb-1.5">
                  Max Consecutive Theory Periods
                </label>
                <div className="flex items-center gap-3">
                  <input
                    id="max-consec-input"
                    type="number"
                    min={0}
                    max={8}
                    value={maxConsec}
                    onChange={e => { setSaved(false); setMaxConsec(Math.max(0, Math.min(8, Number(e.target.value) | 0))) }}
                    className="w-20 px-2.5 py-1.5 rounded-lg border border-slate-200 text-sm font-mono bg-white/70 focus:outline-none focus:ring-2 focus:ring-[color:var(--ink-800)]/30"
                  />
                  <span className="text-xs text-slate-400">
                    {maxConsec === 0 ? 'No limit' : `At most ${maxConsec} in a row`}
                  </span>
                </div>
              </div>
            </div>
          </Section>

          <Section title="Semester Teaching Days">
            <div className="space-y-2">
              {SEM_OPTIONS.map(semester => {
                const days = semesterDays[semester] ?? workingDays
                const restricted = semesterDays[semester] !== undefined
                return (
                  <div key={semester} className="flex items-center gap-3 flex-wrap">
                    <span className="w-28 text-sm font-600 text-slate-700">Semester {semester}</span>
                    <div className="flex flex-wrap gap-2">
                      {workingDays.map(d => (
                        <label key={d} className={`flex items-center gap-1.5 cursor-pointer glass-pill rounded-full px-2.5 py-1 ${restricted ? 'ring-1 ring-[color:var(--ink-800)]/20' : ''}`}>
                          <input type="checkbox" checked={days.includes(d)} onChange={() => toggleSemesterDay(semester, d)} className="accent-[color:var(--ink-800)]" />
                          <span className="text-sm text-slate-600">{d}</span>
                        </label>
                      ))}
                    </div>
                    {restricted && (
                      <button type="button" onClick={() => clearSemesterDays(semester)} className="text-xs font-600 text-slate-500 hover:text-slate-800 underline underline-offset-2">
                        Use working days
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          </Section>

          <div className="flex justify-end mt-5 gap-3 items-center">
            {saved && <span className="text-sm text-emerald-600">Saved.</span>}
            <Btn onClick={handleSave}>{saving ? 'Saving…' : 'Save Constraints'}</Btn>
          </div>
        </>
      )}
    </div>
  )
}
