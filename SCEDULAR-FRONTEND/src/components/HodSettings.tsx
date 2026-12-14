import { useEffect, useState, useMemo } from 'react'
import { api } from '../api'
import type { AcademicCycle } from '../academicCycle'
import { ShieldCheck, Bot, Info, Plus, Trash2, CalendarDays, Lock, RefreshCw, Users, BookOpen, Sliders, Database, Palette, School, Layers } from 'lucide-react'
import type { Page } from '../types'
import SetupOverviewTab from './SetupOverviewTab'
import SetupSyllabusTab from './SetupSyllabusTab'
import SetupDatasetTab from './SetupDatasetTab'
import SetupInchargeTab from './SetupInchargeTab'
import SetupMentorAllocationTab from './SetupMentorAllocationTab'
import SetupImportTab from './SetupImportTab'
import SetupLabsTab from './SetupLabsTab'
import SetupAppearanceTab from './SetupAppearanceTab'
import SetupConstraintsTab from './SetupConstraintsTab'
import { PillTabs } from './ui'
import { ErrorState, InlineError } from './Feedback'
import { notifyError, notifySuccess } from '../notify'

interface AllocationBand {
  id: string
  name: string
  minExperience: number
  maxExperience: number | null
  eligibleYears: string[]
  maxTotalPreferences: number
  maxPreferencesPerYear: number
}

interface AllocationConfig {
  seniorThreshold: number
  bands: AllocationBand[]
  dynamicBandsEnabled?: boolean
  subjectMinExperienceRules?: Record<string, number>
  facultyAiEnabled?: boolean
  facultyCanSeeOtherTimetables?: boolean
  avgSectionsPerTeacher?: number
  maxWeeklyPeriods?: number
  preferencesOpen?: boolean
  allowOverSubscription?: boolean
}

interface DynamicPolicyPreview {
  enabled: boolean
  ready: boolean
  experienceCount: number
  bands: AllocationBand[]
  effectiveBands: AllocationBand[]
}

const ALL_YEARS = ['Year 1', 'Year 2', 'Year 3', 'Year 4']
const bandRange = (band: AllocationBand) =>
  band.maxExperience === null ? `${band.minExperience}+ yrs` : `${band.minExperience}–${band.maxExperience} yrs`

function BandPolicyCard({ band, muted = false }: { band: AllocationBand; muted?: boolean }) {
  return (
    <div className={`rounded-lg border bg-white p-3 space-y-2 ${muted ? 'border-slate-200' : 'border-[color:var(--c-600)]/20'}`}>
      <p className="text-xs font-800 text-slate-800">{band.name}</p>
      <p className="text-[0.75rem] text-[color:var(--c-700)] font-700">{bandRange(band)}</p>
      <div className="flex flex-wrap gap-1">
        {ALL_YEARS.map(y => (
          <span
            key={y}
            className={`px-2 py-0.5 rounded-full text-[0.7143rem] font-600 border ${band.eligibleYears.includes(y) ? 'bg-[color:var(--c-600)] text-white border-[color:var(--c-600)]' : 'bg-slate-50 text-slate-400 border-slate-200'}`}
          >
            {y}
          </span>
        ))}
      </div>
      <p className="text-[0.75rem] text-slate-500">
        {band.maxTotalPreferences} total preference{band.maxTotalPreferences === 1 ? '' : 's'} · {band.maxPreferencesPerYear} per year
      </p>
    </div>
  )
}

/** The last few academic years, newest first ("2025-26", "2024-25", …); the configured one is always kept. */
function academicYearOptions(current?: string): string[] {
  const now = new Date(), start = now.getMonth() >= 5 ? now.getFullYear() : now.getFullYear() - 1
  const list = Array.from({ length: 6 }, (_, i) => `${start - 1 - i}-${String(start - i).slice(2)}`)
  if (current && !list.includes(current)) list.unshift(current)
  return list
}

function PolicyAndCycle() {
  const [config, setConfig] = useState<AllocationConfig | null>(null)
  const [dynamicPolicy, setDynamicPolicy] = useState<DynamicPolicyPreview | null>(null)
  const [cycle, setCycle] = useState<AcademicCycle | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [loadError, setLoadError] = useState<unknown>(null)

  const [year, setYear] = useState<string>('')
  const [pending, setPending] = useState<{ cycle: AcademicCycle; year: string } | null>(null)
  const [cyclePassword, setCyclePassword] = useState('')
  const [cycleError, setCycleError] = useState<unknown>(null)

  const load = async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const [settingsRes, cycleRes] = await Promise.all([
        api.facultyAllocation.getAllocationSettings(),
        api.facultyAllocation.getAcademicCycle(),
      ])
      setConfig(settingsRes.config)
      setDynamicPolicy(settingsRes.dynamicPolicy ?? null)
      setCycle(cycleRes.currentCycle)
      setYear(cycleRes.currentYear)
    } catch (err) {
      setLoadError(err)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { load() }, [])

  const saveConfig = async (next: AllocationConfig) => {
    setSaving(true)
    try {
      const res = await api.facultyAllocation.saveAllocationSettings(next)
      setConfig(res.config)
      notifySuccess('Settings saved.', { key: 'settings-saved' })
    } catch (err: any) {
      notifyError(err, { key: 'settings-save', message: 'We could not save the settings. Please try again.' })
    } finally {
      setSaving(false)
    }
  }

  const updateBand = (idx: number, patch: Partial<AllocationBand>) => {
    if (!config) return
    const bands = config.bands.map((b, i) => (i === idx ? { ...b, ...patch } : b))
    setConfig({ ...config, bands })
  }

  const toggleYear = (idx: number, year: string) => {
    if (!config) return
    const band = config.bands[idx]
    const has = band.eligibleYears.includes(year)
    const eligibleYears = has ? band.eligibleYears.filter(y => y !== year) : [...band.eligibleYears, year]
    updateBand(idx, { eligibleYears })
  }

  const addBand = () => {
    if (!config) return
    const id = `band-${config.bands.length + 1}-${Date.now()}`
    setConfig({
      ...config,
      bands: [...config.bands, { id, name: 'New Band', minExperience: 0, maxExperience: null, eligibleYears: [], maxTotalPreferences: 1, maxPreferencesPerYear: 1 }],
    })
  }

  const removeBand = (idx: number) => {
    if (!config) return
    setConfig({ ...config, bands: config.bands.filter((_, i) => i !== idx) })
  }

  const requestChange = (nextCycle: AcademicCycle, nextYear: string) => {
    if (nextCycle === cycle && nextYear === year) return
    setPending({ cycle: nextCycle, year: nextYear })
    setCycleError(null)
    setCyclePassword('')
  }

  const confirmCycleChange = async () => {
    if (!pending) return
    setCycleError(null)
    setSaving(true)
    try {
      const res = await api.facultyAllocation.setAcademicCycle(pending.cycle, cyclePassword, pending.year)
      setCycle(res.currentCycle)
      setYear(res.currentYear)
      const cleared = res.labMappingsCleared ? ` ${res.labMappingsCleared} lab room mapping${res.labMappingsCleared === 1 ? '' : 's'} from the old cycle ${res.labMappingsCleared === 1 ? 'was' : 'were'} deleted — set the new cycle's rooms in Settings → Lab rooms.` : ''
      notifySuccess(`Academic context set to ${res.currentYear} ${res.currentCycle}. Faculty will now only see ${res.currentCycle} semester subjects for preference submission.${cleared}`, { key: 'academic-cycle-changed', duration: 7000 })
      setPending(null)
      setCyclePassword('')
    } catch (err: any) {
      setCycleError(err)
    } finally {
      setSaving(false)
    }
  }

  if (loading) return <div className="p-8 text-center text-sm text-slate-400">Loading settings…</div>
  if (!config) return <ErrorState error={loadError} title="Settings unavailable" message="We couldn't load the allocation settings." onRetry={load} />

  const dynamicOn = config.dynamicBandsEnabled !== false
  const dynamicReady = dynamicPolicy?.ready ?? false
  const dynamicBands = dynamicPolicy?.bands ?? []
  const effectiveBands = dynamicPolicy?.effectiveBands ?? config.bands

  return (
    <div className="space-y-5">
      {/* 1. Experience Policy */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 space-y-4">
        <div className="flex items-start justify-between flex-wrap gap-3">
          <div className="max-w-2xl">
            <h2 className="text-sm font-800 text-slate-800">Experience Bands & Year Eligibility</h2>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className={`text-[0.6875rem] font-800 px-2 py-0.5 rounded-full uppercase tracking-wider border ${dynamicOn ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-50 text-slate-600 border-slate-200'}`}>
              {dynamicOn ? 'Dynamic ON' : 'Custom bands'}
            </span>
            <button
              type="button" role="switch" aria-checked={dynamicOn} aria-label="Use dynamic experience bands"
              onClick={() => saveConfig({ ...config, dynamicBandsEnabled: !dynamicOn })}
              disabled={saving}
              className={`relative w-12 h-7 rounded-full transition-colors flex-shrink-0 disabled:opacity-60 ${dynamicOn ? 'bg-emerald-500' : 'bg-slate-300'}`}
            >
              <span className={`absolute left-0 top-1 w-5 h-5 rounded-full bg-white shadow transition-transform ${dynamicOn ? 'translate-x-6' : 'translate-x-1'}`} />
            </button>
          </div>
        </div>

        {dynamicOn ? (
          <div className="rounded-xl border border-[color:var(--c-600)]/25 bg-[color:var(--c-600)]/5 p-4 space-y-3">
            <div className="flex items-start justify-between flex-wrap gap-2">
              <div>
                <h3 className="text-xs font-800 text-slate-800">Live dynamic policy</h3>
              </div>
              <button onClick={() => load()} disabled={saving} className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-[0.75rem] font-700 text-slate-600 hover:bg-slate-50 disabled:opacity-50">
                <RefreshCw className="w-3.5 h-3.5" /> Refresh
              </button>
            </div>

            {dynamicReady ? (
              <div className="grid gap-2.5 lg:grid-cols-3">
                {dynamicBands.map(band => <BandPolicyCard key={band.id} band={band} />)}
              </div>
            ) : (
              <div className="space-y-2">
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[0.7857rem] text-amber-900">
                  Dynamic mode needs at least 3 configured allocation experiences. Using custom bands below.
                </div>
                <div className="grid gap-2.5 lg:grid-cols-3">
                  {effectiveBands.map(band => <BandPolicyCard key={band.id} band={band} muted />)}
                </div>
              </div>
            )}
          </div>
        ) : (
          <>
            <div className="flex justify-end">
              <button onClick={() => addBand()} className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[color:var(--c-600)] text-white text-xs font-700 hover:bg-[color:var(--c-650)] shadow-xs">
                <Plus className="w-3.5 h-3.5" /> Add New Band
              </button>
            </div>
            <div className="space-y-3">
              {config.bands.map((band, idx) => (
                <div key={band.id} className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2.5">
                  <div className="flex items-center gap-2">
                    <input
                      value={band.name}
                      onChange={e => updateBand(idx, { name: e.target.value })}
                      className="flex-1 bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-600 text-slate-800 focus:outline-none focus:ring-2 focus:ring-[color:var(--c-600)]/20"
                    />
                    <button onClick={() => removeBand(idx)} className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50"><Trash2 className="w-3.5 h-3.5" /></button>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                    <label className="block">
                      <span className="block text-[0.7143rem] font-700 text-slate-400 uppercase mb-1">Min Exp (yrs)</span>
                      <input type="number" min={0} value={band.minExperience} onChange={e => updateBand(idx, { minExperience: Number(e.target.value) })} className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs" />
                    </label>
                    <label className="block">
                      <span className="block text-[0.7143rem] font-700 text-slate-400 uppercase mb-1">Max Exp (blank = +)</span>
                      <input type="number" min={0} value={band.maxExperience ?? ''} onChange={e => updateBand(idx, { maxExperience: e.target.value === '' ? null : Number(e.target.value) })} className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs" />
                    </label>
                    <label className="block">
                      <span className="block text-[0.7143rem] font-700 text-slate-400 uppercase mb-1">Max Total Prefs</span>
                      <input type="number" min={1} value={band.maxTotalPreferences} onChange={e => updateBand(idx, { maxTotalPreferences: Number(e.target.value) })} className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs" />
                    </label>
                    <label className="block">
                      <span className="block text-[0.7143rem] font-700 text-slate-400 uppercase mb-1">Max / Year</span>
                      <input type="number" min={1} value={band.maxPreferencesPerYear} onChange={e => updateBand(idx, { maxPreferencesPerYear: Number(e.target.value) })} className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs" />
                    </label>
                  </div>
                  <div>
                    <span className="block text-[0.7143rem] font-700 text-slate-400 uppercase mb-1.5">Eligible Years</span>
                    <div className="flex flex-wrap gap-1.5">
                      {ALL_YEARS.map(y => (
                        <button
                          key={y}
                          onClick={() => toggleYear(idx, y)}
                          className={`px-2.5 py-1 rounded-full text-[0.7857rem] font-600 border transition ${band.eligibleYears.includes(y) ? 'bg-[color:var(--c-600)] text-white border-[color:var(--c-600)]' : 'bg-white text-slate-500 border-slate-200'}`}
                        >
                          {y}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <div className="flex justify-end">
              <button onClick={() => saveConfig(config)} disabled={saving} className="px-5 py-2 rounded-lg bg-[color:var(--c-600)] text-white font-600 text-xs shadow-sm hover:bg-[color:var(--c-650)] disabled:opacity-50">
                {saving ? 'Saving…' : 'Save Experience Policy'}
              </button>
            </div>
          </>
        )}
      </div>

      {/* 2. Academic Cycle + Reset */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 space-y-4">
        <h2 className="text-sm font-700 text-slate-800">Academic Cycle</h2>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="text-xs text-slate-500">Academic year:</span>
          <select
            value={year}
            onChange={e => requestChange(cycle ?? 'ODD', e.target.value)}
            disabled={saving || !cycle}
            className="px-3 py-1.5 rounded-lg text-xs font-600 border border-slate-200 bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-[color:var(--c-600)]/30 disabled:opacity-60"
          >
            {academicYearOptions(year).map(y => <option key={y} value={y}>{y}</option>)}
          </select>
          <span className="text-xs text-slate-500">Current cycle:</span>
          {(['ODD', 'EVEN', 'BOTH'] as AcademicCycle[]).map(c => (
            <button
              key={c}
              onClick={() => requestChange(c, year)}
              disabled={saving || c === cycle}
              className={`px-3 py-1.5 rounded-lg text-xs font-600 border transition ${cycle === c ? 'bg-[color:var(--c-600)] text-white border-[color:var(--c-600)]' : 'bg-white text-slate-600 border-slate-200 hover:border-[color:var(--c-600)]/40'}`}
            >
              {c}
            </button>
          ))}
          <span className="px-2.5 py-1 rounded-full bg-amber-50 text-amber-700 border border-amber-200 text-[0.7143rem] font-700">
            {year ? `${year} · ` : ''}{cycle} SEMESTER LOCKED
          </span>
        </div>
      </div>

      {/* Staffing weightage */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 space-y-3">
        <div>
          <h2 className="text-sm font-700 text-slate-800">Staffing weightage</h2>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="text-[0.7857rem] font-700 text-slate-500 uppercase tracking-wider">Sections one teacher takes (average)</span>
            <input type="number" min={1} max={12} value={config.avgSectionsPerTeacher ?? 3}
              onChange={e => setConfig({ ...config, avgSectionsPerTeacher: Math.max(1, Math.min(12, Number(e.target.value) || 1)) })}
              className="mt-1 w-full border border-slate-200 rounded-xl px-3 py-2 text-sm" />
          </label>
          <label className="block">
            <span className="text-[0.7857rem] font-700 text-slate-500 uppercase tracking-wider">Weekly limit per teacher (periods)</span>
            <input type="number" min={1} max={40} value={config.maxWeeklyPeriods ?? 22}
              onChange={e => setConfig({ ...config, maxWeeklyPeriods: Math.max(1, Math.min(40, Number(e.target.value) || 1)) })}
              className="mt-1 w-full border border-slate-200 rounded-xl px-3 py-2 text-sm" />
          </label>
        </div>
        <button onClick={() => saveConfig(config)} disabled={saving} className="px-4 py-1.5 rounded-full bg-[color:var(--c-600)] text-white text-xs font-700 disabled:opacity-40">Save weightage</button>
      </div>

      {/* 4a. Faculty Preferences Toggle (FCFS) */}
      {(() => {
        const on = config.preferencesOpen ?? true
        return (
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <span className="w-9 h-9 rounded-xl flex items-center justify-center bg-[color:var(--c-600)]/10 text-[color:var(--c-600)] shrink-0"><Lock className="w-4.5 h-4.5" /></span>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-700 text-slate-800">Faculty Subject Preferences (FCFS)</h2>
                  <span className={`text-[0.6875rem] font-800 px-2 py-0.5 rounded-full uppercase tracking-wider ${on ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-rose-50 text-rose-700 border border-rose-200'}`}>
                    {on ? 'Open' : 'Closed'}
                  </span>
                </div>
              </div>
            </div>
            <button
              type="button" role="switch" aria-checked={on} aria-label="Toggle faculty preferences"
              onClick={() => saveConfig({ ...config, preferencesOpen: !on })}
              disabled={saving}
              className={`relative w-12 h-7 rounded-full transition-colors flex-shrink-0 disabled:opacity-60 ${on ? 'bg-emerald-500' : 'bg-slate-300'}`}
            >
              <span className={`absolute left-0 top-1 w-5 h-5 rounded-full bg-white shadow transition-transform ${on ? 'translate-x-6' : 'translate-x-1'}`} />
            </button>
          </div>
        )
      })()}

      {/* 4b. Over-subscription Toggle */}
      {(() => {
        const overSubOn = config.allowOverSubscription ?? false
        return (
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <span className="w-9 h-9 rounded-xl flex items-center justify-center bg-purple-50 text-purple-700 shrink-0"><Users className="w-4.5 h-4.5" /></span>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-700 text-slate-800">Allow Over-Subscription for Preferences</h2>
                  <span className={`text-[0.6875rem] font-800 px-2 py-0.5 rounded-full uppercase tracking-wider ${overSubOn ? 'bg-purple-50 text-purple-700 border border-purple-200' : 'bg-slate-100 text-slate-600 border border-slate-200'}`}>
                    {overSubOn ? 'Allowed' : 'Strict Caps'}
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  When enabled, teachers can select any subject permitted by their experience band even if its slots are full. When disabled (regular), slot limits are strictly capped based on 18 weekly periods limit &amp; max 2 sections per teacher.
                </p>
              </div>
            </div>
            <button
              type="button" role="switch" aria-checked={overSubOn} aria-label="Toggle over-subscription"
              onClick={() => saveConfig({ ...config, allowOverSubscription: !overSubOn })}
              disabled={saving}
              className={`relative w-12 h-7 rounded-full transition-colors flex-shrink-0 disabled:opacity-60 ${overSubOn ? 'bg-purple-600' : 'bg-slate-300'}`}
            >
              <span className={`absolute left-0 top-1 w-5 h-5 rounded-full bg-white shadow transition-transform ${overSubOn ? 'translate-x-6' : 'translate-x-1'}`} />
            </button>
          </div>
        )
      })()}

      {/* 4. AI toggle */}
      {(() => {
        const on = config.facultyAiEnabled ?? true
        return (
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <span className="w-9 h-9 rounded-xl flex items-center justify-center bg-[color:var(--c-600)]/10 text-[color:var(--c-600)] shrink-0"><Bot className="w-4.5 h-4.5" /></span>
              <div className="min-w-0">
                <h2 className="text-sm font-700 text-slate-800">SCEDULAR AI for Faculty</h2>
              </div>
            </div>
            <button
              type="button" role="switch" aria-checked={on} aria-label="SCEDULAR AI for faculty"
              onClick={() => saveConfig({ ...config, facultyAiEnabled: !on })}
              disabled={saving}
              className={`relative w-12 h-7 rounded-full transition-colors flex-shrink-0 disabled:opacity-60 ${on ? 'bg-emerald-500' : 'bg-slate-300'}`}
            >
              <span className={`absolute left-0 top-1 w-5 h-5 rounded-full bg-white shadow transition-transform ${on ? 'translate-x-6' : 'translate-x-1'}`} />
            </button>
          </div>
        )
      })()}

      {/* 4b. other teachers' timetables */}
      {(() => {
        const on = config.facultyCanSeeOtherTimetables ?? true
        return (
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <span className="w-9 h-9 rounded-xl flex items-center justify-center bg-[color:var(--c-600)]/10 text-[color:var(--c-600)] shrink-0"><CalendarDays className="w-4.5 h-4.5" /></span>
              <div className="min-w-0">
                <h2 className="text-sm font-700 text-slate-800">Show other teachers' timetables to teachers</h2>
              </div>
            </div>
            <button
              type="button" role="switch" aria-checked={on} aria-label="Show other teachers' timetables to teachers"
              onClick={() => saveConfig({ ...config, facultyCanSeeOtherTimetables: !on })}
              disabled={saving}
              className={`relative w-12 h-7 rounded-full transition-colors flex-shrink-0 disabled:opacity-60 ${on ? 'bg-emerald-500' : 'bg-slate-300'}`}
            >
              <span className={`absolute left-0 top-1 w-5 h-5 rounded-full bg-white shadow transition-transform ${on ? 'translate-x-6' : 'translate-x-1'}`} />
            </button>
          </div>
        )
      })()}

      {/* 5. Other info */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5">
        <h2 className="text-sm font-700 text-slate-800 flex items-center gap-2 mb-3"><Info className="w-4 h-4 text-[color:var(--c-600)]" /> Department Snapshot</h2>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <div><span className="block text-slate-400">Current Cycle</span><span className="font-700 text-slate-800">{year ? `${year} · ` : ''}{cycle ?? '—'}</span></div>
          <div><span className="block text-slate-400">Senior Threshold</span><span className="font-700 text-slate-800">{config.seniorThreshold} yrs</span></div>
          <div><span className="block text-slate-400">Allocation Bands</span><span className="font-700 text-slate-800">{config.bands.length}</span></div>
          <div><span className="block text-slate-400">Preferences Window</span><span className={`font-700 ${(config.preferencesOpen ?? true) ? 'text-emerald-600' : 'text-rose-600'}`}>{(config.preferencesOpen ?? true) ? 'Open (FCFS)' : 'Closed'}</span></div>
        </div>
      </div>

      {/* Academic cycle / year change confirmation modal */}
      {pending && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="bg-white border border-slate-200 rounded-2xl p-6 max-w-sm w-full max-h-[90vh] overflow-y-auto space-y-4 shadow-xl">
            <h3 className="text-slate-800 font-700 flex items-center gap-2"><ShieldCheck className="w-4 h-4 text-[color:var(--c-600)]" /> Switch academic context to {pending.year} {pending.cycle}?</h3>
            <p className="text-xs text-slate-500">
              Faculty will immediately only be able to submit preferences for {pending.cycle} semesters of {pending.year}, drawn from that semester's actual subject syllabus. The past-results batches will follow {pending.year} {pending.cycle}.
              <span className="block mt-1.5 font-700 text-amber-700">Switching the cycle also deletes every lab room mapping (which room hosts which subject, for all sections and per section), so Lab rooms is ready for the new cycle's subjects. The rooms themselves stay. Confirm with your HOD password.</span>
            </p>
            <div>
              <label className="block text-[0.7857rem] font-700 text-slate-400 uppercase tracking-wider mb-1">HOD Password</label>
              <input
                type="password"
                value={cyclePassword}
                onChange={e => setCyclePassword(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && cyclePassword) confirmCycleChange() }}
                className="w-full bg-white border border-slate-200 rounded-lg px-3 py-2 text-xs text-slate-700 focus:outline-none focus:ring-2 focus:ring-[color:var(--c-600)]/30"
                autoFocus
              />
            </div>
            {cycleError ? <InlineError error={cycleError} /> : null}
            <div className="flex justify-end gap-2 pt-1">
              <button onClick={() => { setPending(null); setCycleError(null) }} className="px-4 py-2 rounded-lg bg-white text-slate-600 border border-slate-200 text-xs font-600 hover:bg-slate-50">Cancel</button>
              <button
                onClick={confirmCycleChange}
                disabled={saving || !cyclePassword}
                className="px-4 py-2 rounded-lg bg-[color:var(--c-600)] text-white text-xs font-700 hover:bg-[color:var(--c-650)] disabled:opacity-50"
              >
                {saving ? 'Switching…' : `Confirm ${pending.year} ${pending.cycle}`}
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  )
}

type Tab = 'setup' | 'sections' | 'syllabus' | 'labs' | 'constraints' | 'incharge' | 'mentors' | 'import' | 'policy' | 'appearance' | 'dataset'

interface TabCategory {
  id: string
  label: string
  icon: any
  tabs: { id: Tab; label: string }[]
}

const CATEGORIES: TabCategory[] = [
  {
    id: 'curriculum',
    label: 'Academic Setup',
    icon: BookOpen,
    tabs: [
      { id: 'setup', label: 'Overview' },
      { id: 'sections', label: 'Sections' },
      { id: 'syllabus', label: 'Syllabus' },
      { id: 'labs', label: 'Lab Rooms' },
    ],
  },
  {
    id: 'rules',
    label: 'Rules & Solver',
    icon: Sliders,
    tabs: [
      { id: 'constraints', label: 'Constraint Engine' },
      { id: 'policy', label: 'Bands & Cycle' },
    ],
  },
  {
    id: 'staff',
    label: 'Faculty & Roles',
    icon: Users,
    tabs: [
      { id: 'incharge', label: 'Class In-charge' },
      { id: 'mentors', label: 'Mentor Allocation' },
    ],
  },
  {
    id: 'system',
    label: 'Data & System',
    icon: Database,
    tabs: [
      { id: 'import', label: 'Import Workload' },
      { id: 'dataset', label: 'Dataset Reset' },
      { id: 'appearance', label: 'Appearance' },
    ],
  },
]

export default function HodSettings({ navigate }: { navigate: (p: Page) => void }) {
  const [tab, setTab] = useState<Tab>(() => {
    try {
      const t = sessionStorage.getItem('scedular-settings-tab')
      sessionStorage.removeItem('scedular-settings-tab')
      if (t && CATEGORIES.some(c => c.tabs.some(x => x.id === t))) return t as Tab
    } catch { /* private window */ }
    return 'setup'
  })

  // Determine active category based on current tab
  const activeCategoryId = useMemo(() => {
    const found = CATEGORIES.find(c => c.tabs.some(t => t.id === tab))
    return found ? found.id : 'curriculum'
  }, [tab])

  const [activeCategory, setActiveCategory] = useState<string>(activeCategoryId)

  // Keep category in sync if tab is changed externally (e.g. from overview step links)
  useEffect(() => {
    setActiveCategory(activeCategoryId)
  }, [activeCategoryId])

  const currentCat = CATEGORIES.find(c => c.id === activeCategory) || CATEGORIES[0]

  const say = (ok: boolean, text: string) => {
    if (ok) notifySuccess(text)
    else notifyError(new Error(text), { key: `settings-action:${text}`, message: text })
  }

  return (
    <div className="space-y-5">
      {/* Settings Navigation Header */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-4 shadow-xs space-y-3.5">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-[color:var(--c-600)]/10 text-[color:var(--c-600)] flex items-center justify-center">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h1 className="font-display font-700 text-base text-slate-900 leading-tight">Settings & Administration</h1>
              <p className="text-xs text-slate-500">Configure academic curriculum, constraints, faculty roles, and system data.</p>
            </div>
          </div>

          {/* Top-Level Categories */}
          <div className="flex items-center gap-1.5 p-1 bg-slate-100/80 rounded-xl border border-slate-200/60 overflow-x-auto max-w-full">
            {CATEGORIES.map(cat => {
              const Icon = cat.icon
              const isSelected = cat.id === activeCategory
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => {
                    setActiveCategory(cat.id)
                    // If switching category and current tab is not in it, switch to category's first tab
                    if (!cat.tabs.some(t => t.id === tab)) {
                      setTab(cat.tabs[0].id)
                    }
                  }}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-700 transition shadow-2xs whitespace-nowrap ${
                    isSelected
                      ? 'bg-white text-[color:var(--c-700)] shadow-xs font-800'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-white/50'
                  }`}
                >
                  <Icon className={`w-3.5 h-3.5 ${isSelected ? 'text-[color:var(--c-600)]' : 'text-slate-400'}`} />
                  <span>{cat.label}</span>
                </button>
              )
            })}
          </div>
        </div>

        {/* Sub-Tabs under active category */}
        <div className="flex items-center gap-2 pt-2 border-t border-slate-100 flex-wrap">
          <span className="text-[0.68rem] font-700 uppercase tracking-wider text-slate-400 mr-1">
            {currentCat.label}:
          </span>
          <div className="flex items-center gap-1.5 flex-wrap">
            {currentCat.tabs.map(subTab => {
              const isActive = subTab.id === tab
              return (
                <button
                  key={subTab.id}
                  type="button"
                  onClick={() => setTab(subTab.id)}
                  className={`px-3 py-1 rounded-lg text-xs font-700 transition ${
                    isActive
                      ? 'bg-[color:var(--c-600)] text-white shadow-2xs'
                      : 'bg-slate-50 text-slate-600 hover:bg-slate-100 border border-slate-200/80'
                  }`}
                >
                  {subTab.label}
                </button>
              )
            })}
          </div>
        </div>
      </div>

      {/* Tab Panels */}
      {tab === 'setup' && <SetupOverviewTab navigate={navigate} goTo={setTab} />}
      {tab === 'sections' && <SetupSyllabusTab say={say} mode="sections" />}
      {tab === 'syllabus' && <SetupSyllabusTab say={say} mode="syllabus" onOpenLabs={() => setTab('labs')} />}
      {tab === 'labs' && <SetupLabsTab say={say} />}
      {tab === 'constraints' && <SetupConstraintsTab say={say} />}
      {tab === 'import' && <SetupImportTab say={say} />}
      {tab === 'incharge' && <SetupInchargeTab say={say} />}
      {tab === 'mentors' && (
        <SetupMentorAllocationTab
          say={say}
          onOpenChatGroup={(chatId) => {
            try { sessionStorage.setItem('scedular-active-chat', chatId) } catch { }
            navigate('chat')
          }}
        />
      )}
      {tab === 'policy' && <PolicyAndCycle />}
      {tab === 'appearance' && <SetupAppearanceTab />}
      {tab === 'dataset' && <SetupDatasetTab say={say} />}
    </div>
  )
}
