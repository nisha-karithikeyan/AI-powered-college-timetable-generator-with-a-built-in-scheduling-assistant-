import { useEffect, useState } from 'react'
import { api, type ScheduleConfig } from '../api'
import { Sliders, CheckCircle2, ShieldAlert, Sparkles, RefreshCw, Layers, Clock, Users, School } from 'lucide-react'

interface Props {
  say: (ok: boolean, text: string) => void
}

export default function SetupConstraintsTab({ say }: Props) {
  const [config, setConfig] = useState<ScheduleConfig | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let mounted = true
    api.config.get()
      .then((cfg) => {
        if (mounted) {
          setConfig({
            ...cfg,
            maxContinuousPeriodsFaculty: cfg.maxContinuousPeriodsFaculty ?? 3,
            enforceMaxContinuousPeriods: cfg.enforceMaxContinuousPeriods ?? true,
            maxDailyPeriodsFaculty: cfg.maxDailyPeriodsFaculty ?? 4,
            enforceMaxDailyPeriods: cfg.enforceMaxDailyPeriods ?? true,
            dualFacultyForLabs: cfg.dualFacultyForLabs ?? true,
            parallelBatchSplitting: cfg.parallelBatchSplitting ?? true,
            finalYearPriority: cfg.finalYearPriority ?? true,
            corePaperDailySpread: cfg.corePaperDailySpread ?? true,
            enforceNoLabBreakCrossing: cfg.enforceNoLabBreakCrossing ?? true,
            dedicatedLabMatching: cfg.dedicatedLabMatching ?? true,
            strictPinnedSlots: cfg.strictPinnedSlots ?? true,
          })
          setLoading(false)
        }
      })
      .catch((err) => {
        if (mounted) {
          say(false, `Failed to load schedule config: ${err.message}`)
          setLoading(false)
        }
      })
    return () => { mounted = false }
  }, [say])

  const handleSave = async () => {
    if (!config) return
    setSaving(true)
    try {
      await api.config.update(config)
      say(true, 'Institutional constraint engine policies saved successfully!')
    } catch (err: any) {
      say(false, `Failed to save constraints: ${err.message}`)
    } finally {
      setSaving(false)
    }
  }

  const handleResetDefaults = () => {
    if (!config) return
    setConfig({
      ...config,
      maxContinuousPeriodsFaculty: 3,
      enforceMaxContinuousPeriods: true,
      maxDailyPeriodsFaculty: 4,
      enforceMaxDailyPeriods: true,
      dualFacultyForLabs: true,
      parallelBatchSplitting: true,
      finalYearPriority: true,
      corePaperDailySpread: true,
      enforceNoLabBreakCrossing: true,
      dedicatedLabMatching: true,
      strictPinnedSlots: true,
    })
    say(true, 'Reset to official college default rules.')
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center p-12 text-slate-400 gap-2">
        <RefreshCw className="w-5 h-5 animate-spin text-[color:var(--c-600)]" />
        <span>Loading constraint engine configurations…</span>
      </div>
    )
  }

  if (!config) return null

  return (
    <div className="space-y-6 max-w-5xl">
      {/* Top Banner */}
      <div className="bg-gradient-to-r from-[color:var(--c-600)]/10 via-[color:var(--c-600)]/5 to-transparent border border-[color:var(--c-600)]/20 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-sm">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Sliders className="w-5 h-5 text-[color:var(--c-600)]" />
            <h2 className="text-base font-800 text-slate-800">Dynamic Timetable Constraint Engine</h2>
          </div>
          <p className="text-xs text-slate-600">
            Configure rules, workload caps, batch splitting, and scheduling priorities. All active checkboxes are strictly enforced mathematically by Google OR-Tools.
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            onClick={handleResetDefaults}
            disabled={saving}
            className="px-3.5 py-2 text-xs font-600 text-slate-600 hover:text-slate-800 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 transition-all shadow-sm"
          >
            Reset Defaults
          </button>
          <button
            onClick={handleSave}
            disabled={saving}
            className="px-4 py-2 text-xs font-700 text-white bg-[color:var(--c-600)] hover:bg-[color:var(--c-650)] rounded-xl transition-all shadow-md flex items-center gap-1.5 disabled:opacity-50"
          >
            {saving ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
            <span>Save Rules</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {/* Section 1: Faculty Workload & Welfare */}
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-5 space-y-4">
          <div className="flex items-center gap-2 pb-2 border-b border-slate-100">
            <Clock className="w-4 h-4 text-emerald-600" />
            <h3 className="text-sm font-800 text-slate-800">Faculty Workload & Health Caps</h3>
          </div>

          {/* Constraint 1: Continuous Periods */}
          <div className="p-3.5 rounded-xl border border-slate-100 bg-slate-50/50 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <label className="text-xs font-700 text-slate-800 flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.enforceMaxContinuousPeriods ?? true}
                    onChange={(e) => setConfig({ ...config, enforceMaxContinuousPeriods: e.target.checked })}
                    className="w-4 h-4 text-[color:var(--c-600)] rounded border-slate-300 focus:ring-0"
                  />
                  <span>Cap Continuous Teaching Periods</span>
                </label>
                <p className="text-[0.75rem] text-slate-500 mt-0.5 ml-6">
                  No faculty member can have more than this many periods back-to-back in a day.
                </p>
              </div>
            </div>
            {config.enforceMaxContinuousPeriods && (
              <div className="ml-6 flex items-center gap-3 pt-1">
                <span className="text-xs font-600 text-slate-600">Continuous Cap:</span>
                <input
                  type="number"
                  min="2"
                  max="5"
                  value={config.maxContinuousPeriodsFaculty ?? 3}
                  onChange={(e) => setConfig({ ...config, maxContinuousPeriodsFaculty: parseInt(e.target.value) || 3 })}
                  className="w-16 px-2.5 py-1 text-xs font-700 text-center border border-slate-200 rounded-lg bg-white shadow-sm"
                />
                <span className="text-[0.75rem] text-slate-400 font-500">periods (Official college norm: 3)</span>
              </div>
            )}
          </div>

          {/* Constraint 2: Daily Max Periods */}
          <div className="p-3.5 rounded-xl border border-slate-100 bg-slate-50/50 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <label className="text-xs font-700 text-slate-800 flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.enforceMaxDailyPeriods ?? true}
                    onChange={(e) => setConfig({ ...config, enforceMaxDailyPeriods: e.target.checked })}
                    className="w-4 h-4 text-[color:var(--c-600)] rounded border-slate-300 focus:ring-0"
                  />
                  <span>Cap Daily Faculty Teaching Load</span>
                </label>
                <p className="text-[0.75rem] text-slate-500 mt-0.5 ml-6">
                  Maximum total periods a teacher can be scheduled across all sections on any single day.
                </p>
              </div>
            </div>
            {config.enforceMaxDailyPeriods && (
              <div className="ml-6 flex items-center gap-3 pt-1">
                <span className="text-xs font-600 text-slate-600">Daily Cap:</span>
                <input
                  type="number"
                  min="2"
                  max="6"
                  value={config.maxDailyPeriodsFaculty ?? 4}
                  onChange={(e) => setConfig({ ...config, maxDailyPeriodsFaculty: parseInt(e.target.value) || 4 })}
                  className="w-16 px-2.5 py-1 text-xs font-700 text-center border border-slate-200 rounded-lg bg-white shadow-sm"
                />
                <span className="text-[0.75rem] text-slate-400 font-500">periods/day (Official college norm: 4)</span>
              </div>
            )}
          </div>
        </div>

        {/* Section 2: Laboratory & Practical Coordination */}
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-5 space-y-4">
          <div className="flex items-center gap-2 pb-2 border-b border-slate-100">
            <Layers className="w-4 h-4 text-blue-600" />
            <h3 className="text-sm font-800 text-slate-800">Laboratory & Batch Allocation</h3>
          </div>

          {/* Constraint 3: Dual Faculty for Labs */}
          <div className="p-3.5 rounded-xl border border-slate-100 bg-slate-50/50 space-y-2">
            <label className="text-xs font-700 text-slate-800 flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={config.dualFacultyForLabs ?? true}
                onChange={(e) => setConfig({ ...config, dualFacultyForLabs: e.target.checked })}
                className="w-4 h-4 text-[color:var(--c-600)] rounded border-slate-300 focus:ring-0"
              />
              <span>Dual-Faculty Co-Teaching for Labs</span>
            </label>
            <p className="text-[0.75rem] text-slate-500 ml-6">
              Assign up to 2 teachers for practical lab sessions. Both teachers are strictly locked and cannot be assigned to another class during this lab.
            </p>
          </div>

          {/* Constraint 4: Parallel Batch Splitting */}
          <div className="p-3.5 rounded-xl border border-slate-100 bg-slate-50/50 space-y-2">
            <label className="text-xs font-700 text-slate-800 flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={config.parallelBatchSplitting ?? true}
                onChange={(e) => setConfig({ ...config, parallelBatchSplitting: e.target.checked })}
                className="w-4 h-4 text-[color:var(--c-600)] rounded border-slate-300 focus:ring-0"
              />
              <span>Parallel Batch Splitting (Batch 1 & Batch 2)</span>
            </label>
            <p className="text-[0.75rem] text-slate-500 ml-6">
              Enables splitting one section into 2 batches, assigning 2 separate physical lab rooms and 2 faculty simultaneously at the exact same time slot.
            </p>
          </div>

          {/* Constraint 5: Dedicated Lab Room Matching */}
          <div className="p-3.5 rounded-xl border border-slate-100 bg-slate-50/50 space-y-2">
            <label className="text-xs font-700 text-slate-800 flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={config.dedicatedLabMatching ?? true}
                onChange={(e) => setConfig({ ...config, dedicatedLabMatching: e.target.checked })}
                className="w-4 h-4 text-[color:var(--c-600)] rounded border-slate-300 focus:ring-0"
              />
              <span>Strict Physical Lab Room Assignment</span>
            </label>
            <p className="text-[0.75rem] text-slate-500 ml-6">
              Practicals only run in their designated certified physical labs (e.g. Networks Lab, Systems Lab), never in unmapped rooms.
            </p>
          </div>
        </div>

        {/* Section 3: Academic Priority & Pedagogy */}
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-5 space-y-4">
          <div className="flex items-center gap-2 pb-2 border-b border-slate-100">
            <School className="w-4 h-4 text-purple-600" />
            <h3 className="text-sm font-800 text-slate-800">Curriculum Priority & Pinning</h3>
          </div>

          {/* Constraint 6: Final Year Priority */}
          <div className="p-3.5 rounded-xl border border-slate-100 bg-slate-50/50 space-y-2">
            <label className="text-xs font-700 text-slate-800 flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={config.finalYearPriority ?? true}
                onChange={(e) => setConfig({ ...config, finalYearPriority: e.target.checked })}
                className="w-4 h-4 text-[color:var(--c-600)] rounded border-slate-300 focus:ring-0"
              />
              <span>Strict Final Year (Year 4) Priority</span>
            </label>
            <p className="text-[0.75rem] text-slate-500 ml-6">
              Final Year (Semester VII & VIII) classes claim prime faculty and specialized laboratories first before junior semesters are solved.
            </p>
          </div>

          {/* Constraint 7: Core Subject Daily Spread */}
          <div className="p-3.5 rounded-xl border border-slate-100 bg-slate-50/50 space-y-2">
            <label className="text-xs font-700 text-slate-800 flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={config.corePaperDailySpread ?? true}
                onChange={(e) => setConfig({ ...config, corePaperDailySpread: e.target.checked })}
                className="w-4 h-4 text-[color:var(--c-600)] rounded border-slate-300 focus:ring-0"
              />
              <span>Core Subject Daily Spread (Max 1 / Day)</span>
            </label>
            <p className="text-[0.75rem] text-slate-500 ml-6">
              Core professional subjects are taught on separate days (at most 1 period per day) for optimal student learning and memory retention.
            </p>
          </div>

          {/* Constraint 8: Strict Pinned Slots */}
          <div className="p-3.5 rounded-xl border border-slate-100 bg-slate-50/50 space-y-2">
            <label className="text-xs font-700 text-slate-800 flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={config.strictPinnedSlots ?? true}
                onChange={(e) => setConfig({ ...config, strictPinnedSlots: e.target.checked })}
                className="w-4 h-4 text-[color:var(--c-600)] rounded border-slate-300 focus:ring-0"
              />
              <span>Hard Subject Pinning Enforcement</span>
            </label>
            <p className="text-[0.75rem] text-slate-500 ml-6">
              Treat all HOD pinned slots as unmovable anchors. The solver builds the rest of the timetable around them without displacing any pin.
            </p>
          </div>
        </div>

        {/* Section 4: Schedule Safeguards & Break Protection */}
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-5 space-y-4">
          <div className="flex items-center gap-2 pb-2 border-b border-slate-100">
            <ShieldAlert className="w-4 h-4 text-amber-600" />
            <h3 className="text-sm font-800 text-slate-800">Campus Schedule Safeguards</h3>
          </div>

          {/* Constraint 9: Break Protection */}
          <div className="p-3.5 rounded-xl border border-slate-100 bg-slate-50/50 space-y-2">
            <label className="text-xs font-700 text-slate-800 flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={config.enforceNoLabBreakCrossing ?? true}
                onChange={(e) => setConfig({ ...config, enforceNoLabBreakCrossing: e.target.checked })}
                className="w-4 h-4 text-[color:var(--c-600)] rounded border-slate-300 focus:ring-0"
              />
              <span>Protect Morning Tea & Lunch Breaks</span>
            </label>
            <p className="text-[0.75rem] text-slate-500 ml-6">
              Practical lab blocks (2 or 3 hours) are strictly forbidden from spanning across interval and lunch boundaries.
            </p>
          </div>

          {/* Summary Box */}
          <div className="p-4 rounded-xl border border-[color:var(--c-600)]/20 bg-[color:var(--c-600)]/5 space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-800 text-[color:var(--c-700)]">
              <Sparkles className="w-4 h-4 text-[color:var(--c-600)]" />
              <span>OR-Tools Mathematical Guarantee</span>
            </div>
            <p className="text-[0.7143rem] text-slate-600 leading-relaxed">
              When all checks above are satisfied, the Google OR-Tools engine mathematically guarantees 0 double-bookings for students, teachers, and laboratory spaces.
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}
