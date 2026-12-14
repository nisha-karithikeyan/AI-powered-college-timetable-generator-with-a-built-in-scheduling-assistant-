import { useState, useEffect, useCallback, useMemo } from 'react'
import {
  Users,
  Plus,
  Trash2,
  Sparkles,
  Save,
  MessageSquare,
  AlertCircle,
  GraduationCap,
  CheckCircle2,
  ChevronRight,
} from 'lucide-react'
import { api, type Faculty } from '../api'
import type { MentorBand } from '../types'
import { SEMESTER_TO_YEAR, semestersForCycle, type AcademicCycle } from '../academicCycle'
import { ErrorState } from './Feedback'
import { toUserMessage } from '../errors'

interface SetupMentorAllocationTabProps {
  say: (ok: boolean, text: string) => void
  onOpenChatGroup?: (chatId: string) => void
}

interface LocalBand {
  id: string
  startRoll: number | string
  endRoll: number | string
  label?: string
  facultyId: string | null
}

const ORDERED_SEMESTERS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII']

export default function SetupMentorAllocationTab({
  say,
  onOpenChatGroup,
}: SetupMentorAllocationTabProps) {
  const [teachers, setTeachers] = useState<Faculty[]>([])
  const [cycle, setCycle] = useState<AcademicCycle>('BOTH')
  const [activeSem, setActiveSem] = useState<string>('II')
  const [allAllocations, setAllAllocations] = useState<MentorBand[]>([])
  const [bands, setBands] = useState<LocalBand[]>([])

  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [loadError, setLoadError] = useState<unknown>(null)

  // Auto-generate tool state
  const [showAutoModal, setShowAutoModal] = useState(false)
  const [autoStartRoll, setAutoStartRoll] = useState<number>(101)
  const [autoEndRoll, setAutoEndRoll] = useState<number>(800)
  const [autoBatchSize, setAutoBatchSize] = useState<number>(30)

  // 1. Load faculty, cycle, and mentor allocations
  const loadData = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const [facRes, cycleRes, mentorsRes] = await Promise.all([
        api.faculty.list(),
        api.facultyAllocation.getAcademicCycle().catch(() => ({ currentCycle: 'EVEN' as AcademicCycle })),
        api.setup.listMentors(),
      ])

      setTeachers(facRes)
      const currentCycle = cycleRes.currentCycle || 'BOTH'
      setCycle(currentCycle)

      const allowedSems = semestersForCycle(currentCycle)
      const initialSem = allowedSems.includes('II') ? 'II' : (allowedSems[0] || 'I')
      setActiveSem(prev => (allowedSems.includes(prev) ? prev : initialSem))

      setAllAllocations(mentorsRes.mentorAllocations || [])
    } catch (e) {
      setLoadError(e)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    loadData()
  }, [loadData])

  // Semesters for current cycle
  const availableSemesters = useMemo(() => {
    const list = semestersForCycle(cycle)
    return ORDERED_SEMESTERS.filter(s => list.includes(s))
  }, [cycle])

  // Sync bands when activeSem or allAllocations change
  useEffect(() => {
    const semBands = allAllocations.filter(a => a.semester === activeSem)
    if (semBands.length > 0) {
      setBands(
        semBands.map(b => ({
          id: b.id,
          startRoll: b.startRoll,
          endRoll: b.endRoll,
          label: b.label || `Roll ${b.startRoll}–${b.endRoll}`,
          facultyId: b.facultyId,
        }))
      )
    } else {
      // Default initial band
      setBands([
        {
          id: `mnt_${activeSem}_101_130_0`,
          startRoll: 101,
          endRoll: 130,
          label: 'Roll 101–130',
          facultyId: null,
        },
      ])
    }
  }, [activeSem, allAllocations])

  // Set of assigned faculty in active semester (excluding self) to prevent duplicate assignments
  const assignedFacultyMap = useMemo(() => {
    const map = new Map<string, string>() // facultyId -> bandLabel
    for (const b of bands) {
      if (b.facultyId) {
        map.set(b.facultyId, b.label || `Roll ${b.startRoll}–${b.endRoll}`)
      }
    }
    return map
  }, [bands])

  // 2. Handlers
  const handleAddBand = () => {
    setBands(prev => {
      let nextStart = 101
      if (prev.length > 0) {
        const lastEnd = Number(prev[prev.length - 1].endRoll)
        if (!isNaN(lastEnd) && lastEnd > 0) {
          nextStart = lastEnd + 1
        }
      }
      const nextEnd = nextStart + 29
      return [
        ...prev,
        {
          id: `band_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          startRoll: nextStart,
          endRoll: nextEnd,
          label: `Roll ${nextStart}–${nextEnd}`,
          facultyId: null,
        },
      ]
    })
  }

  const handleRemoveBand = (index: number) => {
    setBands(prev => prev.filter((_, i) => i !== index))
  }

  const handleUpdateBand = (index: number, updates: Partial<LocalBand>) => {
    setBands(prev =>
      prev.map((b, i) => {
        if (i !== index) return b
        const updated = { ...b, ...updates }
        if ('startRoll' in updates || 'endRoll' in updates) {
          const s = Number(updated.startRoll) || 0
          const e = Number(updated.endRoll) || 0
          if (s > 0 && e >= s) {
            updated.label = `Roll ${s}–${e}`
          }
        }
        return updated
      })
    )
  }

  const handleAutoGenerate = () => {
    const start = Math.max(1, Number(autoStartRoll) || 1)
    const end = Math.max(start, Number(autoEndRoll) || start)
    const batch = Math.max(1, Number(autoBatchSize) || 30)

    const generated: LocalBand[] = []
    let curr = start
    while (curr <= end) {
      const bandEnd = Math.min(curr + batch - 1, end)
      generated.push({
        id: `auto_${Date.now()}_${curr}_${bandEnd}`,
        startRoll: curr,
        endRoll: bandEnd,
        label: `Roll ${curr}–${bandEnd}`,
        facultyId: null,
      })
      curr = bandEnd + 1
    }

    setBands(generated)
    setShowAutoModal(false)
    say(true, `Created ${generated.length} mentee bands from Roll ${start} to ${end}.`)
  }

  const handleSave = async () => {
    // Validate roll numbers
    for (let i = 0; i < bands.length; i++) {
      const b = bands[i]
      const s = Number(b.startRoll)
      const e = Number(b.endRoll)
      if (isNaN(s) || isNaN(e) || s <= 0 || e < s) {
        say(false, `Band ${i + 1} has an invalid roll number range (${b.startRoll} to ${b.endRoll}).`)
        return
      }
    }

    // Validate mentor uniqueness
    const seen = new Set<string>()
    for (const b of bands) {
      if (b.facultyId) {
        if (seen.has(b.facultyId)) {
          const name = teachers.find(t => t.id === b.facultyId)?.name || b.facultyId
          say(false, `${name} is assigned to multiple bands. A mentor cannot be assigned to more than one band in Semester ${activeSem}.`)
          return
        }
        seen.add(b.facultyId)
      }
    }

    setSaving(true)
    try {
      const res = await api.setup.saveMentors(activeSem, bands)
      say(true, `Semester ${activeSem} mentor allocations saved! Auto-synced chat group "${res.chatGroupName}".`)
      await loadData()
    } catch (e) {
      say(false, toUserMessage(e, 'Failed to save mentor allocations.'))
    } finally {
      setSaving(false)
    }
  }

  const totalMenteesInSem = useMemo(() => {
    return bands.reduce((acc, b) => {
      const s = Number(b.startRoll) || 0
      const e = Number(b.endRoll) || 0
      return acc + (e >= s ? e - s + 1 : 0)
    }, 0)
  }, [bands])

  const assignedMentorsCount = useMemo(() => {
    return bands.filter(b => Boolean(b.facultyId)).length
  }, [bands])

  if (loading) {
    return <p className="text-sm text-slate-500 py-8 text-center">Loading mentor allocations…</p>
  }

  if (loadError) {
    return (
      <ErrorState
        compact
        error={loadError}
        title="Mentor allocations unavailable"
        message="Could not load faculty or mentor allocations."
        onRetry={loadData}
      />
    )
  }

  return (
    <div className="space-y-5">
      {/* Semester Selector Header */}
      <div className="bg-white/80 border border-slate-200/80 rounded-2xl p-4 shadow-sm">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 mb-3.5">
          <div>
            <h2 className="text-base font-800 text-slate-800 flex items-center gap-2">
              <GraduationCap className="w-5 h-5 text-[color:var(--c-600)]" />
              Mentor Allocation
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Current Cycle ({cycle}): Semester {activeSem} · {bands.length} Bands · {totalMenteesInSem} Students
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              onClick={() => setShowAutoModal(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-700 text-[color:var(--c-700)] bg-white border border-[color:var(--c-600)]/30 hover:bg-[color:var(--c-50)] transition shadow-xs"
            >
              <Sparkles size={14} />
              Auto-generate bands
            </button>
            <button
              onClick={handleAddBand}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-700 text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 transition shadow-xs"
            >
              <Plus size={14} />
              Add band
            </button>
            <button
              onClick={handleSave}
              disabled={saving}
              className="flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-700 text-white bg-[color:var(--c-600)] hover:bg-[color:var(--c-700)] disabled:opacity-50 transition shadow-sm"
            >
              <Save size={14} />
              {saving ? 'Saving & Syncing…' : 'Save & Sync Chat Group'}
            </button>
          </div>
        </div>

        {/* Semester Selection Tabs */}
        <div className="flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar border-t border-slate-100 pt-3">
          {availableSemesters.map(sem => {
            const isActive = sem === activeSem
            const count = allAllocations.filter(a => a.semester === sem).length
            return (
              <button
                key={sem}
                onClick={() => setActiveSem(sem)}
                className={`px-3.5 py-2 rounded-xl text-xs font-700 transition flex items-center gap-2 shrink-0 ${
                  isActive
                    ? 'bg-[color:var(--c-600)] text-white shadow-sm ring-1 ring-[color:var(--c-600)]'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                <span>Sem {sem}</span>
                <span className={`text-[10.5px] px-1.5 py-0.2 rounded-md ${isActive ? 'bg-white/25 text-white' : 'bg-slate-200 text-slate-500'}`}>
                  {SEMESTER_TO_YEAR[sem] || 'Year'}
                </span>
                {count > 0 && (
                  <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-800 ${isActive ? 'bg-amber-300 text-slate-900' : 'bg-slate-300 text-slate-700'}`}>
                    {count}
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </div>

      {/* Auto-Generate Modal */}
      {showAutoModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl border border-slate-200 space-y-4 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-800 text-slate-800 text-sm flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[color:var(--c-600)]" />
                Auto-generate Mentee Bands (Sem {activeSem})
              </h3>
              <button
                onClick={() => setShowAutoModal(false)}
                className="text-slate-400 hover:text-slate-600 text-sm font-bold"
              >
                ✕
              </button>
            </div>

            <p className="text-xs text-slate-500 leading-relaxed">
              Create roll number ranges in consecutive bands for Semester {activeSem} (e.g. Roll 101 to 800 in batches of 30).
            </p>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="text-[11px] font-700 text-slate-500 block mb-1">Start Roll</label>
                <input
                  type="number"
                  min="1"
                  value={autoStartRoll}
                  onChange={e => setAutoStartRoll(Number(e.target.value))}
                  className="w-full border border-slate-200 rounded-xl px-2.5 py-2 text-xs font-600 focus:outline-none focus:border-[color:var(--c-600)]"
                />
              </div>
              <div>
                <label className="text-[11px] font-700 text-slate-500 block mb-1">End Roll</label>
                <input
                  type="number"
                  min={autoStartRoll}
                  value={autoEndRoll}
                  onChange={e => setAutoEndRoll(Number(e.target.value))}
                  className="w-full border border-slate-200 rounded-xl px-2.5 py-2 text-xs font-600 focus:outline-none focus:border-[color:var(--c-600)]"
                />
              </div>
              <div>
                <label className="text-[11px] font-700 text-slate-500 block mb-1">Students / Band</label>
                <input
                  type="number"
                  min="5"
                  max="100"
                  value={autoBatchSize}
                  onChange={e => setAutoBatchSize(Number(e.target.value))}
                  className="w-full border border-slate-200 rounded-xl px-2.5 py-2 text-xs font-600 focus:outline-none focus:border-[color:var(--c-600)]"
                />
              </div>
            </div>

            <div className="bg-slate-50 rounded-xl p-2.5 text-xs text-slate-600 flex items-center justify-between">
              <span>Estimated bands:</span>
              <span className="font-700 text-slate-800">
                {Math.ceil(Math.max(0, autoEndRoll - autoStartRoll + 1) / Math.max(1, autoBatchSize))} bands
              </span>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                onClick={() => setShowAutoModal(false)}
                className="px-3.5 py-1.5 rounded-xl text-xs font-600 text-slate-600 hover:bg-slate-100 transition"
              >
                Cancel
              </button>
              <button
                onClick={handleAutoGenerate}
                className="px-4 py-1.5 rounded-xl text-xs font-700 text-white bg-[color:var(--c-600)] hover:bg-[color:var(--c-700)] transition shadow-sm"
              >
                Generate Bands
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mentee Bands Grid */}
      <div className="bg-white/70 border border-slate-200 rounded-2xl p-4 shadow-sm">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-3">
            <span className="text-xs font-800 text-slate-700 uppercase tracking-wider">
              Bands for Semester {activeSem} ({SEMESTER_TO_YEAR[activeSem] || ''})
            </span>
            <span className="text-[11px] font-600 text-slate-400">
              {assignedMentorsCount} of {bands.length} mentors assigned
            </span>
          </div>

          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 text-[11.5px] font-700 text-[color:var(--c-700)] bg-[color:var(--c-50)] px-2.5 py-1 rounded-full border border-[color:var(--c-600)]/20">
              <MessageSquare size={13} />
              Auto Chat: Sem {activeSem} Mentors
            </span>
          </div>
        </div>

        {bands.length === 0 ? (
          <div className="text-center py-12 text-slate-400 text-xs">
            No mentee bands configured yet for Semester {activeSem}. Click &ldquo;Add band&rdquo; or &ldquo;Auto-generate bands&rdquo; above.
          </div>
        ) : (
          <div className="space-y-2.5">
            {bands.map((band, idx) => {
              const start = Number(band.startRoll) || 0
              const end = Number(band.endRoll) || 0
              const count = end >= start ? end - start + 1 : 0
              const hasMentor = Boolean(band.facultyId)

              return (
                <div
                  key={band.id || idx}
                  className={`flex flex-col md:flex-row items-stretch md:items-center gap-3 p-3 rounded-xl border transition ${
                    hasMentor
                      ? 'bg-white border-slate-200/90 shadow-2xs'
                      : 'bg-amber-50/40 border-amber-200/60'
                  }`}
                >
                  {/* Band Number & Label */}
                  <div className="flex items-center gap-2 min-w-[130px]">
                    <span className="w-6 h-6 rounded-lg bg-slate-100 text-slate-700 text-xs font-800 flex items-center justify-center shrink-0">
                      {idx + 1}
                    </span>
                    <span className="text-xs font-700 text-slate-800 truncate">
                      {band.label || `Band ${idx + 1}`}
                    </span>
                  </div>

                  {/* Roll Range Inputs */}
                  <div className="flex items-center gap-2 shrink-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] font-700 text-slate-400 uppercase">Roll</span>
                      <input
                        type="number"
                        min="1"
                        value={band.startRoll}
                        onChange={e => handleUpdateBand(idx, { startRoll: e.target.value })}
                        className="w-20 border border-slate-200 rounded-lg px-2 py-1 text-xs font-600 bg-white focus:outline-none focus:border-[color:var(--c-600)] text-center"
                        placeholder="Start"
                      />
                      <span className="text-slate-400 text-xs">to</span>
                      <input
                        type="number"
                        min="1"
                        value={band.endRoll}
                        onChange={e => handleUpdateBand(idx, { endRoll: e.target.value })}
                        className="w-20 border border-slate-200 rounded-lg px-2 py-1 text-xs font-600 bg-white focus:outline-none focus:border-[color:var(--c-600)] text-center"
                        placeholder="End"
                      />
                    </div>

                    <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 text-[11px] font-700 whitespace-nowrap">
                      {count} {count === 1 ? 'student' : 'students'}
                    </span>
                  </div>

                  {/* Mentor Selection (Dropdown) */}
                  <div className="flex-1 min-w-[200px]">
                    <select
                      value={band.facultyId || ''}
                      onChange={e => handleUpdateBand(idx, { facultyId: e.target.value || null })}
                      className={`w-full border rounded-xl px-3 py-1.5 text-xs font-600 focus:outline-none focus:border-[color:var(--c-600)] transition cursor-pointer ${
                        hasMentor
                          ? 'bg-white border-slate-200 text-slate-800'
                          : 'bg-white border-amber-300 text-amber-700'
                      }`}
                    >
                      <option value="">Select Faculty Mentor…</option>
                      {teachers.map(t => {
                        const assignedToOtherBand = assignedFacultyMap.has(t.id) && band.facultyId !== t.id
                        const otherBandLabel = assignedFacultyMap.get(t.id)
                        return (
                          <option
                            key={t.id}
                            value={t.id}
                            disabled={assignedToOtherBand}
                          >
                            {t.name} {assignedToOtherBand ? `(Already assigned to ${otherBandLabel})` : ''}
                          </option>
                        )
                      })}
                    </select>
                  </div>

                  {/* Actions */}
                  <div className="flex items-center gap-2 shrink-0 justify-end">
                    {hasMentor && (
                      <span className="text-emerald-600 text-xs flex items-center gap-1 font-600 shrink-0">
                        <CheckCircle2 size={15} />
                        Assigned
                      </span>
                    )}
                    <button
                      onClick={() => handleRemoveBand(idx)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition"
                      title="Delete band"
                      aria-label="Delete band"
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}

        {/* Footer info & Save bar */}
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 mt-5 pt-4 border-t border-slate-100">
          <p className="text-xs text-slate-500">
            Mentors are assigned uniquely per band. Saving automatically updates the{' '}
            <strong className="text-slate-700 font-700">Sem {activeSem} Mentors</strong> chat group for HOD &amp; staff.
          </p>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={handleAddBand}
              className="px-3.5 py-2 rounded-xl text-xs font-700 text-slate-700 bg-slate-100 hover:bg-slate-200 transition"
            >
              + Add Another Band
            </button>
            <button
              onClick={handleSave}
              disabled={saving}
              className="px-5 py-2 rounded-xl text-xs font-700 text-white bg-[color:var(--c-600)] hover:bg-[color:var(--c-700)] disabled:opacity-50 transition shadow-sm"
            >
              {saving ? 'Saving…' : `Save Sem ${activeSem} Mentors`}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
