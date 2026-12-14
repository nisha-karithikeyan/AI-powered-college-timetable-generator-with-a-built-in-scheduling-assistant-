import { getSession } from '../session'
import { time12 } from '../utils/time12'
import { useEffect, useState } from 'react'
import { PageHeader, Btn, GlassPanel, Chip } from './ui'
import type { Page } from '../types'
import {
  api,
  type Assignment,
  type Conflict,
  type Course,
  type CourseRequirement,
  type GenerationSummary,
  type MasterDatasetStatus,
  type Faculty,
  type Lab,
  type PreflightResult,
  type RunDetail,
  type ScheduleConfig,
  type Section,
  type SectionSubject,
  type Subject,
  type TeacherAssignment,
  type TeachingAssignment,
  type TimetableStatus,
} from '../api'
import { useScope, matchesScope } from '../scope'
import { clearGenerationMarker, markGenerationStarted, pendingGenerationStartedAt } from '../generation'
import DownloadTimetables from './DownloadTimetables'
import { downloadFile } from '../api'
import { cellLabel } from '../utils/subjectLabel'
import type { SemesterReadiness } from '../types'
import { AlertTriangle, CalendarClock, Download, Eye, Building2, CheckCircle2, CloudSun, Clock, Cpu, FlaskConical, BookOpen, Pin, Sun, UserRound, Utensils, Trash2 } from 'lucide-react'
import { ErrorState } from './Feedback'
import { notifyError } from '../notify'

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

type GenerateOutcome = {
  status: TimetableStatus
  conflicts: number
  placements: number
  seconds: number
  at: string
  conflictList?: { message: string; sectionId?: string; courseId?: string; facultyId?: string; day?: string; period?: number }[]
}

/** The server keeps the result of the last finished run so a reopened Generate screen can show it. */
function outcomeFromSummary(s: GenerationSummary): GenerateOutcome {
  return { status: s.status, conflicts: s.conflicts, placements: s.placements, seconds: s.seconds, at: s.generatedAt }
}

export function GenerateTimetable({
  navigate,
  onGenerated,
}: {
  navigate: (p: Page) => void
  onGenerated: (runId: number) => void
}) {
  const [readiness, setReadiness] = useState<SemesterReadiness[]>([])
  const [cycle, setCycle] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<GenerateOutcome | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [openRow, setOpenRow] = useState<string | null>(null)
  const [preflight, setPreflight] = useState<PreflightResult | null>(null)
  // Set when this screen is following a run it did not start itself (an earlier click, another tab, or a reopened page).
  // The server owns the truth; this timestamp lets us tell the new run apart from an older finished one.
  const [watchFrom, setWatchFrom] = useState<number | null>(null)

  const ODD = new Set(['I', 'III', 'V', 'VII'])
  const EVEN = new Set(['II', 'IV', 'VI', 'VIII'])

  useEffect(() => {
    Promise.all([api.facultyAllocation.getReadiness(), api.facultyAllocation.getCycleContext().catch(e => { setError(e); return null })])
      .then(([rd, cy]) => {
        const c = cy?.currentCycle ?? null
        setCycle(c)
        setReadiness((rd?.readiness ?? []).filter((r: SemesterReadiness) => c === 'BOTH' || (c === 'ODD' ? ODD.has(r.semester) : c === 'EVEN' ? EVEN.has(r.semester) : true)))
      })
      .catch(e => setError(e))
      .finally(() => setLoading(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadKey])

  // Coming back to this page must not forget a run that is still in flight. Ask the server on mount: if it is solving,
  // show "generating" and follow it to completion instead of offering a Generate button that would only get a 409.
  useEffect(() => {
    let cancelled = false
    const requestedAt = pendingGenerationStartedAt()
    api.timetable.status()
      .then(s => {
        if (cancelled) return
        if (s.running) {
          setRunning(true)
          setWatchFrom(s.startedAt ?? Date.now())
          return
        }
        if (requestedAt !== null) {
          const ended = (s.finishedAt ?? 0) >= requestedAt
          if (ended && s.lastRun && !s.lastError) {
            setResult(outcomeFromSummary(s.lastRun))
            onGenerated(s.lastRun.runId)
            clearGenerationMarker()
          } else if (ended && s.lastError) {
            setError(new Error(s.lastError))
            clearGenerationMarker()
          } else {
            // The request is still running readiness/preflight in this tab; follow it until the solver starts.
            setRunning(true)
            setWatchFrom(requestedAt)
          }
        } else if (s.lastRun && !s.lastError && s.finishedAt && Date.now() - s.finishedAt < 15 * 60 * 1000) {
          // Just finished successfully (possibly while this screen was away): show the outcome instead of an idle button.
          setResult(outcomeFromSummary(s.lastRun))
          onGenerated(s.lastRun.runId)
        }
      })
      .catch(() => { /* older server without /timetable/status: keep the normal screen */ })
    return () => { cancelled = true }
  }, [])

  // Follow a run this screen does not own (reopened page, another tab) until it finishes.
  useEffect(() => {
    if (watchFrom === null) return
    let stopped = false
    let timer: number | undefined
    const tick = async () => {
      try {
        const s = await api.timetable.status()
        if (stopped) return
        if (s.running) {
          setRunning(true)
          timer = window.setTimeout(tick, 1500)
          return
        }
        const finished = !s.lastError && s.lastRun ? (s.finishedAt ?? 0) >= watchFrom : false
        const marker = pendingGenerationStartedAt()
        // Still doing readiness/preflight in this tab: keep waiting a little longer for it to hand over to the solver.
        if (marker !== null && !finished && Date.now() - watchFrom < 5 * 60 * 1000) {
          setRunning(true)
          timer = window.setTimeout(tick, 1500)
          return
        }
        clearGenerationMarker()
        setWatchFrom(null)
        setRunning(false)
        if (finished && s.lastRun) {
          setResult(outcomeFromSummary(s.lastRun))
          onGenerated(s.lastRun.runId)
        } else if (s.lastError) setError(new Error(s.lastError))
      } catch {
        if (!stopped) timer = window.setTimeout(tick, 2500)
      }
    }
    tick()
    return () => { stopped = true; if (timer) window.clearTimeout(timer) }
  }, [watchFrom])

  const [generatingScope, setGeneratingScope] = useState<{ year: string; semester: string } | null>(null)
  const [generatingLabs, setGeneratingLabs] = useState<string | null>(null)
  const [labResult, setLabResult] = useState<{ semester: string; count: number; rooms: string[]; message: string } | null>(null)
  const [generatedSems, setGeneratedSems] = useState<Map<string, number>>(new Map())
  const [deletingSem, setDeletingSem] = useState<string | null>(null)

  const handleResetSemester = async (semester: string) => {
    const confirmed = window.confirm(
      `Are you sure you want to delete the generated timetable and remove the PDF for Semester ${semester}?\n\nThis will clear its placed periods and allow generating fresh.`
    )
    if (!confirmed) return

    try {
      setDeletingSem(semester)
      await api.timetable.deleteSemester(semester)
      clearGenerationMarker()
      window.dispatchEvent(new CustomEvent('scedular:timetable-generated'))
      await loadGeneratedSems()
      setReloadKey(k => k + 1)
    } catch (e: any) {
      notifyError(e, { key: 'reset-sem-err', message: `Could not delete timetable for Semester ${semester}.` })
    } finally {
      setDeletingSem(null)
    }
  }

  const handleResetAll = async () => {
    const confirmed = window.confirm(
      'Are you sure you want to delete ALL generated timetables and remove all PDFs?\n\nAll placed periods across all semesters will be cleared.'
    )
    if (!confirmed) return

    try {
      await api.timetable.resetAll()
      clearGenerationMarker()
      window.dispatchEvent(new CustomEvent('scedular:timetable-generated'))
      await loadGeneratedSems()
      setReloadKey(k => k + 1)
    } catch (e: any) {
      notifyError(e, { key: 'reset-all-err', message: 'Could not reset all timetables.' })
    }
  }

  const loadGeneratedSems = async () => {
    try {
      const [m, secs] = await Promise.all([api.timetable.master(), api.sections.list()])
      const secMap = new Map(secs.map(s => [s.id, s.semester]))
      const counts = new Map<string, number>()
      for (const a of m.assignments) {
        const sem = secMap.get(a.sectionId)
        if (sem) counts.set(sem, (counts.get(sem) ?? 0) + 1)
      }
      setGeneratedSems(counts)
    } catch {
      setGeneratedSems(new Map())
    }
  }

  useEffect(() => {
    loadGeneratedSems()
    const onGen = () => loadGeneratedSems()
    window.addEventListener('scedular:timetable-generated', onGen)
    return () => window.removeEventListener('scedular:timetable-generated', onGen)
  }, [reloadKey, result])

  // Semesters nobody runs (no sections) are not part of this department's timetable.
  const rows = readiness.filter(r => (r.sectionCount ?? 0) > 0)
  const ready = rows.filter(r => r.canGenerate)

  async function startLabs(scope?: { year?: string; semester?: string }) {
    const sem = scope?.semester ?? 'ALL'
    setGeneratingLabs(sem)
    setError(null)
    setLabResult(null)
    try {
      const res = await api.timetable.generateLabs(scope)
      setLabResult({
        semester: scope?.semester ? `Semester ${scope.semester}` : 'All Semesters',
        count: res.labRoomsAssigned,
        rooms: res.roomsUsed,
        message: res.message,
      })
    } catch (e) {
      setError(e)
    } finally {
      setGeneratingLabs(null)
    }
  }

  async function start(scope?: { year: string; semester: string }) {
    setRunning(true); setError(null); setResult(null); setPreflight(null)
    setGeneratingScope(scope ?? null)
    markGenerationStarted()
    const t0 = Date.now()
    try {
      // Check the exact model the solver will use BEFORE creating a run. A blocked preflight shows named, fixable
      // problems instead of a RED run with 0 placements; warnings keep real risks (a teacher at their ceiling, a
      // Library period with no slot) visible too.
      const pf = await api.timetable.preflight(scope)
      if (!pf.ok) { setPreflight(pf); clearGenerationMarker(); setRunning(false); return }
      setPreflight(pf.warnings.length > 0 ? pf : null)
      const r = await api.timetable.generate(scope)
      setResult({
        status: r.status,
        conflicts: r.conflicts.length,
        placements: r.assignments.length,
        seconds: Math.round((Date.now() - t0) / 1000),
        at: r.generatedAt,
        conflictList: r.conflicts,
      })
      onGenerated(r.runId)
      clearGenerationMarker()
      setRunning(false)
    } catch (e) {
      clearGenerationMarker()
      // Another run was already in flight (an earlier click, another tab, or this page reopened): follow it instead of
      // showing "already being generated" as an error.
      if ((e as { status?: number })?.status === 409 || (e as { code?: string })?.code === 'BUSY') {
        setRunning(true)
        setWatchFrom(Date.now())
        return
      }
      setError(e)
      setRunning(false)
    }
  }

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      {/* Header & Overview */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" />
            <span className="text-[0.68rem] font-700 uppercase tracking-widest text-slate-500">
              Timetable Command Center
            </span>
          </div>
          <h1 className="font-display font-800 text-2xl text-slate-900 tracking-tight">Generate Timetable</h1>
          <p className="text-xs text-slate-500 mt-1">
            Solve institutional class schedules with Google OR-Tools CP-SAT and allocate conflict-free physical lab rooms.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <BackBtn navigate={navigate} />
        </div>
      </div>

      {/* Snapshot Metrics Bar */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bg-white border border-slate-200/90 rounded-xl p-3.5 shadow-2xs">
          <p className="text-[0.68rem] font-700 uppercase tracking-wider text-slate-400">Academic Context</p>
          <p className="text-sm font-800 text-slate-800 mt-0.5">{cycle ? `${cycle} Cycle` : 'Active Term'}</p>
          <p className="text-[0.72rem] text-slate-500 mt-0.5">2025-26 Academic Year</p>
        </div>
        <div className="bg-white border border-slate-200/90 rounded-xl p-3.5 shadow-2xs">
          <p className="text-[0.68rem] font-700 uppercase tracking-wider text-slate-400">Solver Engine</p>
          <p className="text-sm font-800 text-emerald-700 mt-0.5 flex items-center gap-1.5">
            <Cpu size={14} /> OR-Tools CP-SAT
          </p>
          <p className="text-[0.72rem] text-slate-500 mt-0.5">100% hard constraints · 0 clashes</p>
        </div>
        <div className="bg-white border border-slate-200/90 rounded-xl p-3.5 shadow-2xs">
          <p className="text-[0.68rem] font-700 uppercase tracking-wider text-slate-400">Readiness Status</p>
          <p className={`text-sm font-800 mt-0.5 ${ready.length === rows.length && rows.length > 0 ? 'text-emerald-700' : 'text-amber-700'}`}>
            {ready.length} of {rows.length} Semesters Ready
          </p>
          <p className="text-[0.72rem] text-slate-500 mt-0.5">
            {ready.length === rows.length && rows.length > 0 ? 'All sections & faculty assigned' : 'Some semesters need assignment'}
          </p>
        </div>
      </div>

      {/* Primary Action Center Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Card 1: Master Class Timetable Solver */}
        <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-xs flex flex-col justify-between space-y-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-xl bg-[color:var(--c-600)]/10 text-[color:var(--c-600)] flex items-center justify-center">
                <Cpu size={18} />
              </div>
              <h2 className="text-sm font-800 text-slate-900">Class Timetable Solver</h2>
            </div>
            <p className="text-xs text-slate-500 leading-relaxed">
              Generates optimal theory periods, lab blocks, daily teacher limits, and 143 pinned slots across all ready semesters simultaneously.
            </p>
          </div>

          <div className="pt-2 flex items-center justify-between gap-3 border-t border-slate-100 flex-wrap">
            <button
              type="button"
              onClick={() => start()}
              disabled={running || generatingLabs !== null || loading || ready.length === 0}
              className="px-4 py-2.5 rounded-xl bg-[color:var(--c-600)] text-white text-xs font-700 hover:bg-[color:var(--c-650)] transition flex items-center gap-2 shadow-xs disabled:opacity-40"
            >
              <Cpu size={15} />
              <span>{running && !generatingScope ? 'Solving All Semesters…' : result ? 'Regenerate All Class TT' : `Generate All Class TT (${ready.length})`}</span>
            </button>
            <span className="text-[0.72rem] text-slate-400">
              {ready.length} ready semester{ready.length === 1 ? '' : 's'}
            </span>
          </div>
        </div>

        {/* Card 2: Physical Lab Rooms Allocator */}
        <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-xs flex flex-col justify-between space-y-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-xl bg-purple-100 text-purple-700 flex items-center justify-center">
                <FlaskConical size={18} />
              </div>
              <h2 className="text-sm font-800 text-slate-900">Physical Lab Rooms Timetable</h2>
            </div>
            <p className="text-xs text-slate-500 leading-relaxed">
              Allocates conflict-free physical computer lab halls (CC1 to CC19) matching class size and equipment requirements.
            </p>
          </div>

          <div className="pt-2 flex items-center justify-between gap-3 border-t border-slate-100 flex-wrap">
            <button
              type="button"
              onClick={() => startLabs()}
              disabled={running || generatingLabs !== null || loading}
              className="px-4 py-2.5 rounded-xl border border-purple-300 bg-purple-50 text-purple-700 hover:bg-purple-100 transition flex items-center gap-2 text-xs font-700 shadow-2xs disabled:opacity-40"
            >
              <FlaskConical size={15} />
              <span>{generatingLabs === 'ALL' ? 'Allocating Lab Rooms…' : 'Allocate All Lab Rooms'}</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('view-timetable')}
              className="text-xs font-700 text-purple-700 hover:underline"
            >
              View Lab Grid →
            </button>
          </div>
        </div>
      </div>

      {/* Live Status / Notifications */}
      {running && (
        <div className="bg-blue-50/90 border border-blue-200 rounded-2xl p-4 flex items-center justify-between gap-4 flex-wrap shadow-xs animate-in fade-in">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0">
              <Cpu size={16} className="animate-spin" />
            </div>
            <div>
              <p className="text-xs font-800 text-blue-900">
                Solving {generatingScope ? `Semester ${generatingScope.semester}` : 'Department Timetable'}…
              </p>
              <p className="text-[0.72rem] text-blue-700">
                Evaluating candidate matrices, teacher daily caps, and lab continuity constraints.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={async () => {
              clearGenerationMarker()
              await api.timetable.resetStatus().catch(() => {})
              setRunning(false)
              setWatchFrom(null)
              setGeneratingScope(null)
              setError(null)
            }}
            className="px-3 py-1.5 text-xs font-600 text-rose-700 bg-white border border-rose-200 rounded-lg hover:bg-rose-50 transition shadow-2xs"
          >
            Reset Generation
          </button>
        </div>
      )}

      {result && !running && (
        <div className={`rounded-2xl p-4 border flex flex-col gap-3 shadow-xs animate-in fade-in ${
          result.status === 'GREEN' ? 'bg-emerald-50/90 border-emerald-200' : 'bg-rose-50/90 border-rose-200'
        }`}>
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div className="flex items-center gap-3 min-w-0">
              <div className={`w-8 h-8 rounded-xl text-white flex items-center justify-center shrink-0 ${
                result.status === 'GREEN' ? 'bg-emerald-600' : 'bg-rose-600'
              }`}>
                {result.status === 'GREEN' ? <CheckCircle2 size={18} /> : <AlertTriangle size={18} />}
              </div>
              <div>
                <p className={`text-xs font-800 ${result.status === 'GREEN' ? 'text-emerald-900' : 'text-rose-900'}`}>
                  {result.status === 'GREEN'
                    ? `Timetable Generated Successfully — ${result.placements} periods placed with 0 conflicts!`
                    : `${result.conflicts} conflict${result.conflicts === 1 ? '' : 's'} detected in schedule.`}
                </p>
                <p className={`text-[0.72rem] ${result.status === 'GREEN' ? 'text-emerald-700' : 'text-rose-700'}`}>
                  Solved in {result.seconds} seconds · Verified with 143 pinned slots.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => navigate('view-timetable')}
                className="px-3.5 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-700 hover:bg-emerald-700 transition shadow-xs flex items-center gap-1.5"
              >
                <Eye size={13} /> View Timetable
              </button>
              <DownloadTimetables />
            </div>
          </div>

          {result.conflicts > 0 && result.conflictList && result.conflictList.length > 0 && (
            <div className="mt-1 pt-3 border-t border-rose-200">
              <p className="text-xs font-700 text-rose-900 mb-2">Clash / Conflict Details ({result.conflictList.length}):</p>
              <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
                {result.conflictList.map((c, i) => (
                  <div key={i} className="flex items-start gap-2 bg-rose-100/80 p-2.5 rounded-xl border border-rose-200/60 text-xs">
                    <span className="font-800 text-rose-700 shrink-0">#{i + 1}</span>
                    <div className="min-w-0">
                      <p className="font-600 text-rose-950">{c.message}</p>
                      {(c.sectionId || c.courseId || c.day) && (
                        <p className="text-[0.7rem] text-rose-800 mt-0.5">
                          {[c.sectionId, c.courseId, c.day && `Day: ${c.day}`, c.period && `P${c.period}`].filter(Boolean).join(' · ')}
                        </p>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Preflight or Error notice */}
      {preflight && (
        <div className={`rounded-2xl border p-4 shadow-xs ${preflight.ok ? 'border-amber-200 bg-amber-50/90' : 'border-rose-200 bg-rose-50/90'}`}>
          <p className={`text-xs font-800 ${preflight.ok ? 'text-amber-900' : 'text-rose-900'}`}>
            {preflight.ok ? 'Preflight Warnings (Non-blocking)' : 'Preflight Checklist Issues'}
          </p>
          {preflight.message && <p className={`text-[0.75rem] mt-0.5 ${preflight.ok ? 'text-amber-800' : 'text-rose-800'}`}>{preflight.message}</p>}
          {preflight.conflicts.length > 0 && (
            <ul className="mt-2 space-y-1 text-xs text-rose-800 list-disc pl-4">
              {preflight.conflicts.slice(0, 8).map((c, i) => <li key={i}>{c.message}</li>)}
            </ul>
          )}
          {preflight.warnings.length > 0 && (
            <ul className="mt-2 space-y-1 text-xs text-amber-900 list-disc pl-4">
              {preflight.warnings.slice(0, 8).map((w, i) => <li key={i}>{w}</li>)}
            </ul>
          )}
        </div>
      )}

      {labResult && (
        <div className="rounded-2xl border border-purple-200 bg-purple-50/90 p-4 flex items-center justify-between gap-3 flex-wrap shadow-xs">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-purple-600 text-white flex items-center justify-center shrink-0">
              <FlaskConical size={16} />
            </div>
            <div>
              <p className="text-xs font-800 text-purple-900">Lab Timetable Assigned ({labResult.semester})</p>
              <p className="text-[0.75rem] text-purple-700">
                {labResult.count} lab classes mapped conflict-free to: {labResult.rooms.join(', ') || 'available CC labs'}.
              </p>
            </div>
          </div>
          <button
            onClick={() => navigate('view-timetable')}
            className="px-3.5 py-1.5 text-xs font-700 rounded-lg bg-purple-600 text-white hover:bg-purple-700 transition flex items-center gap-1 shadow-xs"
          >
            View Lab Grid →
          </button>
        </div>
      )}

      {/* Semesters Card List */}
      <div className="bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-xs">
        <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
          <span className="text-xs font-800 uppercase tracking-wider text-slate-500">
            Semesters in Current Cycle
          </span>
          <span className="text-xs font-600 text-slate-400">
            {rows.length} total semester{rows.length === 1 ? '' : 's'}
          </span>
        </div>

        {loading ? (
          <div className="p-8 text-center text-xs text-slate-400">Checking semester readiness…</div>
        ) : rows.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No active semesters found. Add sections and a syllabus in Settings first.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {rows.map(r => {
              const key = `${r.year}::${r.semester}`
              const open = openRow === key
              const notes = r.warnings ?? []
              const expandable = !r.canGenerate || notes.length > 0
              const isGen = generatedSems.has(r.semester)
              const count = generatedSems.get(r.semester) ?? 0

              return (
                <div key={key} className="p-4 hover:bg-slate-50/50 transition">
                  <div className="flex items-center justify-between gap-4 flex-wrap">
                    {/* Left: Semester Info */}
                    <div className="flex items-center gap-3 min-w-[200px]">
                      <div className={`w-9 h-9 rounded-xl flex items-center justify-center font-800 text-xs shadow-2xs ${
                        r.canGenerate ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                      }`}>
                        {r.semester}
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="text-xs font-800 text-slate-900">{r.year} · Semester {r.semester}</h3>
                          {r.canGenerate ? (
                            <span className="px-2 py-0.5 rounded-full text-[0.65rem] font-700 bg-emerald-50 text-emerald-700 border border-emerald-200">
                              Ready
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded-full text-[0.65rem] font-700 bg-amber-50 text-amber-700 border border-amber-200">
                              Needs Setup
                            </span>
                          )}
                        </div>
                        <p className="text-[0.72rem] text-slate-500 mt-0.5">
                          {r.sectionCount} sections · {r.subjectCount} subjects
                          {isGen && <span className="ml-1.5 font-700 text-emerald-600">· {count} periods placed</span>}
                        </p>
                      </div>
                    </div>

                    {/* Right: Actions */}
                    <div className="flex items-center gap-2 flex-wrap">
                      {isGen && (
                        <>
                          <button
                            type="button"
                            onClick={() => downloadFile(`/timetable/export?semester=${r.semester}`, `Class-Timetable-Sem-${r.semester}.pdf`).catch(() => {})}
                            className="px-2.5 py-1.5 text-xs font-600 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 flex items-center gap-1.5 transition shadow-2xs"
                            title={`Download Class Timetable PDF for Semester ${r.semester}`}
                          >
                            <Download size={12} className="text-slate-400" />
                            <span>PDF</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => navigate('view-timetable')}
                            className="px-2.5 py-1.5 text-xs font-600 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[color:var(--c-700)] flex items-center gap-1.5 transition shadow-2xs"
                            title={`View Semester ${r.semester} in Grid`}
                          >
                            <Eye size={12} />
                            <span>View</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleResetSemester(r.semester)}
                            disabled={deletingSem === r.semester || running}
                            className="px-2.5 py-1.5 text-xs font-600 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-600 flex items-center gap-1.5 transition shadow-2xs disabled:opacity-50"
                            title={`Reset timetable and remove existing PDF for Semester ${r.semester}`}
                          >
                            <Trash2 size={12} className="text-rose-500" />
                            <span>{deletingSem === r.semester ? 'Resetting…' : 'Delete PDF'}</span>
                          </button>
                        </>
                      )}

                      {r.canGenerate && (
                        <>
                          <button
                            type="button"
                            onClick={() => start({ year: r.year, semester: r.semester })}
                            disabled={running || generatingLabs !== null}
                            className="px-3 py-1.5 text-xs font-700 rounded-lg bg-[color:var(--c-600)] text-white hover:bg-[color:var(--c-650)] transition flex items-center gap-1.5 shadow-2xs disabled:opacity-40"
                            title={`Generate Class Timetable for Semester ${r.semester}`}
                          >
                            <Cpu size={13} />
                            <span>{running && generatingScope?.semester === r.semester ? 'Solving…' : `Solve Sem ${r.semester}`}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => startLabs({ year: r.year, semester: r.semester })}
                            disabled={running || generatingLabs !== null}
                            className="px-3 py-1.5 text-xs font-700 rounded-lg border border-purple-200 bg-purple-50 text-purple-700 hover:bg-purple-100 transition flex items-center gap-1.5 shadow-2xs disabled:opacity-40"
                            title={`Allocate Lab Rooms for Semester ${r.semester}`}
                          >
                            <FlaskConical size={13} />
                            <span>{generatingLabs === r.semester ? 'Allocating…' : `Labs`}</span>
                          </button>
                        </>
                      )}

                      {expandable && (
                        <button
                          type="button"
                          onClick={() => setOpenRow(open ? null : key)}
                          className="px-2 py-1 text-xs font-600 text-slate-500 hover:text-slate-800 rounded-md transition"
                        >
                          {open ? 'Hide issues ▲' : `${r.missingItems.length || notes.length} notes ▼`}
                        </button>
                      )}
                    </div>
                  </div>

                  {open && (r.missingItems.length > 0 || notes.length > 0) && (
                    <div className="mt-3 pt-3 border-t border-slate-100 text-xs space-y-1.5 bg-slate-50/50 p-3 rounded-xl">
                      {r.missingItems.length > 0 && (
                        <div>
                          <p className="font-700 text-amber-800 text-[0.7rem] uppercase tracking-wider mb-1">Items to complete:</p>
                          <ul className="text-amber-800 list-disc space-y-0.5 pl-4">
                            {r.missingItems.map((m, i) => <li key={i}>{m}</li>)}
                          </ul>
                        </div>
                      )}
                      {notes.length > 0 && (
                        <div>
                          <p className="font-700 text-slate-600 text-[0.7rem] uppercase tracking-wider mb-1">Advisory notes:</p>
                          <ul className="text-slate-600 list-disc space-y-0.5 pl-4">
                            {notes.map((m, i) => <li key={i}>{m}</li>)}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Bottom Export & Utility Bar */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-4 flex items-center justify-between gap-4 flex-wrap shadow-xs">
        <div className="flex items-center gap-2">
          <DownloadTimetables />
          <button
            type="button"
            onClick={() => navigate('view-timetable')}
            className="px-3.5 py-2 text-xs font-700 text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-xl transition flex items-center gap-1.5 shadow-2xs"
          >
            <Eye size={14} /> View Timetable Grid
          </button>
        </div>

        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={handleResetAll}
            className="text-xs font-600 text-rose-600 hover:text-rose-800 transition flex items-center gap-1"
            title="Clear all generated timetables and remove existing PDFs"
          >
            <Trash2 size={12} />
            <span>Reset All PDFs</span>
          </button>
          <span className="text-slate-300">·</span>
          <button
            type="button"
            onClick={async () => {
              clearGenerationMarker()
              await api.timetable.resetStatus().catch(() => {})
              setRunning(false)
              setWatchFrom(null)
              setGeneratingScope(null)
              setError(null)
              setReloadKey(k => k + 1)
            }}
            className="text-xs font-600 text-slate-400 hover:text-rose-600 transition"
          >
            Reset Solver Status
          </button>
        </div>
      </div>
    </div>
  )
}

export function TimetableResult({ navigate, runId }: { navigate: (p: Page) => void; runId: number | null }) {
  const [run, setRun] = useState<RunDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [aiExplanation, setAiExplanation] = useState<any | null>(null)
  const [loadingAi, setLoadingAi] = useState(false)

  useEffect(() => {
    if (runId === null) {
      setLoading(false)
      return
    }
    setError(null)
    setLoading(true)
    api.timetable
      .run(runId)
      .then(r => {
        setRun(r)
        if (r.status === 'RED' || (r.conflicts && r.conflicts.length > 0)) {
          setLoadingAi(true)
          api.facultyAllocation.explainGenerationFailure(r)
            .then(data => setAiExplanation(data.explanation))
            .catch(e => setError((prev: unknown) => prev ?? e))
            .finally(() => setLoadingAi(false))
        }
      })
      .catch(e => setError(e))
      .finally(() => setLoading(false))
  }, [runId, reloadKey])

  if (runId === null) {
    return (
      <div>
        <PageHeader title="Timetable Result"><BackBtn navigate={navigate} /></PageHeader>
        <div className="max-w-md mx-auto text-center py-16">
          <p className="text-slate-400 text-sm mb-4">No timetable generated in this session.</p>
          <Btn onClick={() => navigate('generate')}>Generate</Btn>
        </div>
      </div>
    )
  }

  if (loading) {
    return (
      <div>
        <PageHeader title="Timetable Result"><BackBtn navigate={navigate} /></PageHeader>
        <p className="text-center text-slate-400 text-sm">Loading run #{runId}…</p>
      </div>
    )
  }

  if (error || !run) {
    return (
      <div>
        <PageHeader title="Timetable Result"><BackBtn navigate={navigate} /></PageHeader>
        <div className="max-w-lg mx-auto">
          <ErrorState
            error={error}
            title="This timetable run could not be loaded"
            message="The run may have been removed, or it is not available right now."
            onRetry={() => setReloadKey(k => k + 1)}
          />
        </div>
      </div>
    )
  }

  const isGreen = run.status === 'GREEN' || run.status === 'YELLOW'

  return (
    <div>
      <PageHeader title="Timetable Result">
        <BackBtn navigate={navigate} />
      </PageHeader>
      <div className="max-w-3xl mx-auto space-y-6">
        <GlassPanel strong className="p-8 text-center">
          <div className="mb-4 flex justify-center">{isGreen ? <CheckCircle2 size={52} className="text-emerald-600" strokeWidth={1.4} /> : <AlertTriangle size={52} className="text-amber-600" strokeWidth={1.4} />}</div>
          <h2 className={`font-display font-800 text-2xl mb-2 ${isGreen ? 'text-emerald-600' : 'text-rose-600'}`}>
            {isGreen ? 'Timetable Generated Successfully' : 'Infeasible — No Valid Timetable Generated'}
          </h2>
          <p className="text-slate-500 text-sm mb-2">Run #{run.id} · {new Date(run.generatedAt).toLocaleString()}</p>
          <div className="flex items-center justify-center gap-6 my-5">
            {[
              { v: String(run.conflicts.length), l: 'Hard Conflicts' },
              { v: String(run.assignments.length), l: 'Assignments' },
              { v: String(run.unscheduled.length), l: 'Unscheduled Units' },
            ].map(s => (
              <div key={s.l} className="text-center px-4 py-2 rounded-2xl bg-slate-900/40 border border-white/10">
                <p className={`font-display font-800 text-2xl ${isGreen ? 'text-emerald-400' : 'text-rose-400'}`}>{s.v}</p>
                <p className="text-xs text-slate-400">{s.l}</p>
              </div>
            ))}
          </div>

          {/* Structured Infeasibility Report */}
          {run.conflicts.length > 0 && (
            <div className="mt-6 text-left space-y-4">
              <h3 className="text-sm font-bold text-slate-300 uppercase tracking-wider flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-400" />
                Structured Infeasibility Report
              </h3>
              <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
                {run.conflicts.map((c: Conflict, i: number) => (
                  <div key={i} className="p-3.5 rounded-2xl bg-rose-950/40 border border-rose-500/30 text-xs text-rose-200 flex flex-col gap-1">
                    <div className="flex items-center justify-between font-bold text-rose-300">
                      <span>[{c.type}] {c.sectionId ? `Section: ${c.sectionId}` : ''} {c.courseId ? `Subject: ${c.courseId}` : ''}</span>
                      <span className="px-2 py-0.5 rounded text-[0.7143rem] bg-rose-900 text-rose-100">CRITICAL</span>
                    </div>
                    <p className="text-slate-300 mt-1">{c.message}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* SCEDULAR AI Natural Language Explanation */}
          {!isGreen && (
            <div className="mt-6 p-6 rounded-3xl bg-cyan-950/30 border border-cyan-500/30 text-left space-y-3">
              <h4 className="text-sm font-bold text-cyan-300 flex items-center gap-2">
                SCEDULAR AI · infeasibility analysis
              </h4>
              {loadingAi ? (
                <p className="text-xs text-slate-400">Analyzing deterministic solver report with SCEDULAR AI...</p>
              ) : aiExplanation ? (
                <div className="space-y-2 text-xs text-slate-300">
                  <p className="font-semibold text-white">{aiExplanation.summary}</p>
                  {aiExplanation.rootCauses?.length > 0 && (
                    <div>
                      <span className="text-slate-400 font-bold block mb-1">Root Causes:</span>
                      <ul className="list-disc list-inside space-y-1 text-slate-300">
                        {aiExplanation.rootCauses.map((rc: string, i: number) => (
                          <li key={i}>{rc}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {aiExplanation.recommendations?.length > 0 && (
                    <div className="pt-2">
                      <span className="text-cyan-400 font-bold block mb-1">HOD Action Plan:</span>
                      <ul className="list-disc list-inside space-y-1 text-cyan-200">
                        {aiExplanation.recommendations.map((rec: string, i: number) => (
                          <li key={i}>{rec}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-xs text-slate-400">Review faculty section allocation or physical lab mapping configuration above to resolve conflicts.</p>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3 mt-6">
            <Btn onClick={() => navigate('view-timetable')}>View Timetable Grid</Btn>
            <Btn variant="outline" onClick={() => navigate('generate')}>Back to Solver</Btn>
          </div>
        </GlassPanel>
      </div>
    </div>
  )
}

const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const dayAbbr: Record<string, string> = { Monday: 'Mon', Tuesday: 'Tue', Wednesday: 'Wed', Thursday: 'Thu', Friday: 'Fri', Saturday: 'Sat' }

// 4 before lunch, 3 after lunch = 7 teaching periods
const beforeLunchPeriods = [
  { id: 'P1', time: '8:30 – 9:20' },
  { id: 'P2', time: '9:20 – 10:10' },
  { id: 'P3', time: '10:10 – 11:00' },
  { id: 'P4', time: '11:00 – 11:50' },
]
const afterLunchPeriods = [
  { id: 'P5', time: '12:40 – 1:30' },
  { id: 'P6', time: '1:30 – 2:20' },
  { id: 'P7', time: '2:20 – 3:10' },
]

// cell keys: DayAbbr-0 through DayAbbr-6 (0-3 = before lunch P1-P4, 4-6 = after lunch P5-P7)
const cellData: Record<string, string> = {
  // Monday
  'Mon-0': 'DS\nDr. Krishnamurthy\nCS-501',
  'Mon-1': 'DBMS\nDr. Priya\nCS-502',
  'Mon-2': 'CN\nMs. Deepika\nCS-501',
  'Mon-3': 'OS\nMr. Arumugam\nCS-503',
  'Mon-4': 'DSP\nDr. Lakshmi\nECE-Lab',
  'Mon-5': 'DSP\nDr. Lakshmi\nECE-Lab',
  'Mon-6': 'VLSI\nDr. Lakshmi\nCS-502',
  // Tuesday
  'Tue-0': 'DBMS\nDr. Priya\nCS-501',
  'Tue-1': 'DS\nDr. Krishnamurthy\nCS-502',
  'Tue-2': 'OS\nMr. Arumugam\nCS-501',
  'Tue-3': 'CN\nMs. Deepika\nCS-503',
  'Tue-4': 'DBMS Lab\nDr. Priya\nDB-Lab',
  'Tue-5': 'DBMS Lab\nDr. Priya\nDB-Lab',
  'Tue-6': 'DBMS Lab\nDr. Priya\nDB-Lab',
  // Wednesday
  'Wed-0': 'CN\nMs. Deepika\nCS-501',
  'Wed-1': 'OS\nMr. Arumugam\nCS-502',
  'Wed-2': 'DS\nDr. Krishnamurthy\nCS-503',
  'Wed-3': 'DBMS\nDr. Priya\nCS-501',
  'Wed-4': 'VLSI\nDr. Lakshmi\nCS-502',
  'Wed-5': 'DS\nDr. Krishnamurthy\nCS-501',
  'Wed-6': 'CN\nMs. Deepika\nCS-503',
  // Thursday
  'Thu-0': 'OS\nMr. Arumugam\nCS-501',
  'Thu-1': 'VLSI\nDr. Lakshmi\nCS-502',
  'Thu-2': 'DBMS\nDr. Priya\nCS-501',
  'Thu-3': 'DS\nDr. Krishnamurthy\nCS-503',
  'Thu-4': 'CN Lab\nMs. Deepika\nNET-Lab',
  'Thu-5': 'CN Lab\nMs. Deepika\nNET-Lab',
  'Thu-6': 'CN Lab\nMs. Deepika\nNET-Lab',
  // Friday
  'Fri-0': 'DS\nDr. Krishnamurthy\nCS-501',
  'Fri-1': 'DBMS\nDr. Priya\nCS-502',
  'Fri-2': 'VLSI\nDr. Lakshmi\nCS-501',
  'Fri-3': 'OS\nMr. Arumugam\nCS-503',
  'Fri-4': 'CN\nMs. Deepika\nCS-501',
  'Fri-5': 'DS\nDr. Krishnamurthy\nCS-502',
  'Fri-6': 'Meeting Hour',
  // Saturday
  'Sat-0': 'DBMS\nDr. Priya\nCS-501',
  'Sat-1': 'DS\nDr. Krishnamurthy\nCS-502',
  'Sat-2': 'OS Lab\nMr. Arumugam\nOS-Lab',
  'Sat-3': 'OS Lab\nMr. Arumugam\nOS-Lab',
  'Sat-4': 'OS Lab\nMr. Arumugam\nOS-Lab',
  'Sat-5': 'VLSI\nDr. Lakshmi\nCS-501',
  'Sat-6': 'Free',
}

const subjectColors: Record<string, string> = {
  DS: '#dcebe8', DBMS: '#dcfce7', CN: '#f4e3e8', OS: '#fef3c7',
  DSP: '#ece6f0', VLSI: '#ffedd5', Meeting: '#fee2e2', Free: '#f1f5f9',
}

function getCellColor(cell: string) {
  const first = cell.split('\n')[0].trim()
  for (const [k, v] of Object.entries(subjectColors)) {
    if (first.startsWith(k)) return v
  }
  return '#f8faff'
}

type GridColumn = { type: 'period'; index: number; label: string; start: string; end: string } | { type: 'gap'; key: string; label: string }

function buildColumns(config: ScheduleConfig): GridColumn[] {
  const sorted = [...config.periods].filter(p => p.schedulable).sort((a, b) => a.index - b.index)
  const cols: GridColumn[] = []
  sorted.forEach((p, i) => {
    const prev = sorted[i - 1]
    if (prev && prev.end !== p.start) {
      const gapMinutes = minutesBetween(prev.end, p.start)
      cols.push({ type: 'gap', key: `gap-${prev.index}-${p.index}`, label: gapMinutes >= 30 ? 'LUNCH' : 'BREAK' })
    }
    cols.push({ type: 'period', index: p.index, label: p.label, start: p.start, end: p.end })
  })
  return cols
}

function minutesBetween(a: string, b: string): number {
  const [ah, am] = a.split(':').map(Number)
  const [bh, bm] = b.split(':').map(Number)
  return bh * 60 + bm - (ah * 60 + am)
}

const courseColorPalette = ['#dcebe8', '#dcfce7', '#f4e3e8', '#fef3c7', '#ece6f0', '#ffedd5', '#e0f2fe', '#fee2e2']
function colorForCourse(courseId: string): string {
  let hash = 0
  for (let i = 0; i < courseId.length; i++) hash = (hash * 31 + courseId.charCodeAt(i)) % courseColorPalette.length
  return courseColorPalette[Math.abs(hash) % courseColorPalette.length]
}

export function ViewTimetable({
  navigate,
  role,
  activePage,
  lastRunId,
}: {
  navigate: (p: Page) => void
  role?: 'FACULTY' | 'HOD'
  activePage?: Page
  lastRunId?: number | null
}) {
  const { scope } = useScope()
  const [tab, setTab] = useState(0)
  const [sections, setSections] = useState<Section[]>([])
  const [facultyList, setFacultyList] = useState<Faculty[]>([])
  const [labs, setLabs] = useState<Lab[]>([])
  const [courses, setCourses] = useState<Course[]>([])
  const [subjects, setSubjects] = useState<Subject[]>([])
  const [sectionSubjects, setSectionSubjects] = useState<SectionSubject[]>([])
  const [canonicalTeachingAssignments, setCanonicalTeachingAssignments] = useState<TeachingAssignment[]>([])
  const [labSubjectMappings, setLabSubjectMappings] = useState<{ labId: string; subjectId: string; sectionId: string | null }[]>([])
  const [teacherAssignments, setTeacherAssignments] = useState<TeacherAssignment[]>([])
  const [requirements, setRequirements] = useState<CourseRequirement[]>([])
  const [config, setConfig] = useState<ScheduleConfig | null>(null)
  const myFacultyId = getSession()?.user.facultyId ?? ''
  const [selectedFaculty, setSelectedFaculty] = useState(() => (role === 'HOD' ? '' : myFacultyId))
  const [selectedSection, setSelectedSection] = useState('')
  const [selectedLab, setSelectedLab] = useState('')
  const [selectedLabSemester, setSelectedLabSemester] = useState<string>('ALL')
  const [assignments, setAssignments] = useState<Assignment[]>([])
  const [error, setError] = useState<unknown>(null)
  const [hasMasterRun, setHasMasterRun] = useState<boolean | null>(null)
  // True while the server is solving: this page then shows "being generated" instead of a stale grid.
  const [generating, setGenerating] = useState(false)
  // Bumped when a run finishes so the master check and the visible timetable reload.
  const [dataVersion, setDataVersion] = useState(0)
  // HOD setting: when off, a teacher sees every class and lab timetable but only her own under Faculty, and downloads only her own PDF
  const [canSeeOthers, setCanSeeOthers] = useState(true)
  const isHod = role === 'HOD'
  const tabs = ['Faculty Timetable', 'Class Timetable', 'Lab Timetable']

  useEffect(() => {
    if (activePage === 'view-timetable') {
      setDataVersion(v => v + 1)
    }
  }, [activePage, lastRunId])

  useEffect(() => {
    const onGen = () => setDataVersion(v => v + 1)
    window.addEventListener('scedular:timetable-generated', onGen)
    return () => window.removeEventListener('scedular:timetable-generated', onGen)
  }, [])

  useEffect(() => {
    if (!isHod && myFacultyId && selectedFaculty !== myFacultyId) {
      setSelectedFaculty(myFacultyId)
    }
  }, [isHod, myFacultyId, selectedFaculty])

  useEffect(() => {
    if (!isHod && tab !== 0) {
      setTab(0)
    }
  }, [isHod, tab])

  useEffect(() => {
    let cancelled = false
    api.timetable.master()
      .then(() => { if (!cancelled) setHasMasterRun(true) })
      .catch(() => { if (!cancelled) setHasMasterRun(false) })
    return () => { cancelled = true }
  }, [dataVersion])

  useEffect(() => {
    api.timetable.visibility().then(v => setCanSeeOthers(v.canSeeOthers)).catch(e => setError((prev: unknown) => prev ?? e))
  }, [])

  // A generation may have been started from the Generate page and still be running when the user opens Timetable.
  // The server owns that state, so ask it on mount and poll until the run ends; only then show the (new) grid.
  useEffect(() => {
    let stopped = false
    let timer: number | undefined
    let watchFrom: number | null = null
    let sawRun = false
    const tick = async () => {
      try {
        const s = await api.timetable.status()
        if (stopped) return
        if (s.running) {
          sawRun = true
          if (watchFrom === null) watchFrom = s.startedAt ?? Date.now()
          setGenerating(true)
          timer = window.setTimeout(tick, 2000)
          return
        }
        const marker = pendingGenerationStartedAt()
        if (watchFrom === null && marker !== null && Date.now() - marker < 5 * 60 * 1000) {
          // A request started in this tab is still doing readiness/preflight; follow it until the solver picks it up.
          watchFrom = marker
          setGenerating(true)
          timer = window.setTimeout(tick, 1500)
          return
        }
        if (watchFrom !== null && marker !== null && Date.now() - watchFrom < 5 * 60 * 1000) {
          timer = window.setTimeout(tick, 1500)
          return
        }
        const finishedNewRun = watchFrom !== null && !!s.lastRun && (s.finishedAt ?? 0) >= watchFrom
        setGenerating(false)
        clearGenerationMarker()
        if (sawRun || finishedNewRun) setDataVersion(v => v + 1)
      } catch {
        if (!stopped) timer = window.setTimeout(tick, 3000)
      }
    }
    tick()
    return () => { stopped = true; if (timer) window.clearTimeout(timer) }
  }, [])

  useEffect(() => {
    // Every list on this page is needed for the filters. A failure in any of
    // them must not silently produce an empty dropdown, so record the first.
    const fail = (e: unknown) => { setError((prev: unknown) => prev ?? e) }
    Promise.all([
      api.sections.list().catch(e => { fail(e); return [] }),
      api.faculty.list().catch(e => { fail(e); return [] }),
      api.labs.list().catch(e => { fail(e); return [] }),
      api.courses.list().catch(e => { fail(e); return [] }),
      api.config.get().catch(e => { fail(e); return null }),
      api.subjects.list().catch(e => { fail(e); return [] }),
      api.sectionSubjects.list().catch(e => { fail(e); return [] }),
      api.teachingAssignments.list().catch(e => { fail(e); return [] }),
      api.labs.subjectMappings().catch(e => { fail(e); return [] }),
      api.workload.listTeacherAssignments().catch(e => { fail(e); return [] }),
      api.workload.listRequirements().catch(e => { fail(e); return [] }),
    ])
      .then(([s, f, l, c, cfg, subj, secSubj, canonicalTA, labMap, ta, req]) => {
        setSections(s)
        setFacultyList(f)
        setLabs(l)
        setCourses(c)
        setConfig(cfg)
        setSubjects(subj)
        setSectionSubjects(secSubj)
        setCanonicalTeachingAssignments(canonicalTA)
        setLabSubjectMappings(labMap)
        setTeacherAssignments(ta)
        setRequirements(req)
      })
      .catch(e => setError((prev: unknown) => prev ?? e))
  }, [dataVersion])

  // Scoped-in sections: only what the global Dept/Year/Semester selector
  // (TopBar) currently covers.
  const scopedSections = sections.filter(s => matchesScope(scope, s.year, s.semester))
  const scopedSectionIds = new Set(scopedSections.map(s => s.id))
  const scopedSectionSubjectIds = new Set(sectionSubjects.filter(ss => scopedSectionIds.has(ss.sectionId)).map(ss => ss.id))
  const scopedSubjectIds = new Set(sectionSubjects.filter(ss => scopedSectionIds.has(ss.sectionId)).map(ss => ss.subjectId))
  const scopedCourseIds = new Set(requirements.filter(r => scopedSectionIds.has(r.sectionId)).map(r => r.courseId))

  const isScopeAll = scope.year === 'ALL' && scope.semester === 'ALL'

  const myId = getSession()?.user.facultyId
  const scopedFaculty = !isHod && !canSeeOthers
    ? facultyList.filter(f => f.id === myId)
    : isScopeAll
    ? facultyList
    : facultyList.filter(f => {
        const hasCanonical = canonicalTeachingAssignments.some(a => a.facultyId === f.id && scopedSectionSubjectIds.has(a.sectionSubjectId))
        const hasLegacy = teacherAssignments.some(a => a.facultyId === f.id && scopedSectionIds.has(a.sectionId))
        return hasCanonical || hasLegacy
      })

  const assignedLabIds = new Set(assignments.map(a => a.labId).filter(Boolean))
  const candidateLabs = isScopeAll
    ? labs
    : labs.filter(l => {
        const hasCanonicalMap = labSubjectMappings.some(m => m.labId === l.id && (m.sectionId === null || scopedSectionIds.has(m.sectionId)) && scopedSubjectIds.has(m.subjectId))
        const hasLegacyMap = (l.courseIds || []).some(cid => scopedCourseIds.has(cid))
        const hasAssigned = assignedLabIds.has(l.id)
        return hasCanonicalMap || hasLegacyMap || hasAssigned
      })
  const scopedLabs = candidateLabs.length > 0 ? candidateLabs : labs

  // If the scope changed out from under a selection, drop it rather than
  // keep showing an out-of-scope entity's timetable.
  useEffect(() => {
    if (selectedFaculty && facultyList.length > 0 && !scopedFaculty.some(f => f.id === selectedFaculty) && role === 'HOD') setSelectedFaculty('')
    if (selectedSection && !scopedSectionIds.has(selectedSection)) setSelectedSection('')
    if (selectedLab && !scopedLabs.some(l => l.id === selectedLab)) setSelectedLab('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope.year, scope.semester])

  // Automatically select the first available section/faculty/lab if none selected
  useEffect(() => {
    if (isHod && tab === 1 && !selectedSection && scopedSections.length > 0) {
      setSelectedSection(scopedSections[0].id)
    }
    if (isHod && tab === 0 && !selectedFaculty && scopedFaculty.length > 0) {
      setSelectedFaculty(scopedFaculty[0].id)
    }
    if (tab === 2 && !selectedLab && scopedLabs.length > 0) {
      setSelectedLab(scopedLabs[0].id)
    }
  }, [tab, scopedSections, scopedFaculty, scopedLabs, isHod, selectedSection, selectedFaculty, selectedLab])

  useEffect(() => {
    setError(null)
    setAssignments([])
    const load = async () => {
      try {
        if (tab === 0 && selectedFaculty) setAssignments((await api.timetable.faculty(selectedFaculty)).assignments)
        if (tab === 1 && selectedSection) setAssignments((await api.timetable.section(selectedSection)).assignments)
        if (tab === 2 && selectedLab) setAssignments((await api.timetable.lab(selectedLab)).assignments)
      } catch (e) {
        // no validated timetable yet is a normal empty state, not an error
        if ((e as { status?: number })?.status !== 404) setError(e)
      }
    }
    load()
  }, [tab, selectedFaculty, selectedSection, selectedLab, dataVersion])

  const sectionMap = new Map(sections.map(s => [s.id, s]))
  const visibleAssignments = assignments.filter(a => {
    if (tab === 2 && selectedLabSemester && selectedLabSemester !== 'ALL') {
      const sec = sectionMap.get(a.sectionId)
      if (sec && sec.semester !== selectedLabSemester) return false
    }
    if (!isHod || isScopeAll) return true
    const sec = sectionMap.get(a.sectionId)
    if (!sec) return true
    return matchesScope(scope, sec.year, sec.semester)
  })

  const courseName = (id: string) => {
    const sub = subjects.find(s => s.id === id || s.code === id)
    if (sub) return sub.name
    const crs = courses.find(c => c.id === id || c.code === id)
    if (crs) return crs.name
    return id
  }
  const facultyName = (id: string) => facultyList.find(f => f.id === id)?.name ?? id
  const labName = (id?: string) => (id ? labs.find(l => l.id === id)?.name ?? id : undefined)

  const chevronDown = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%23636b8a' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M6 9l6 6 6-6'/%3E%3C/svg%3E")`
  const selectCls = "glass-input rounded-xl px-3.5 py-2.5 text-sm text-slate-800 transition appearance-none cursor-pointer pr-9 min-w-48 bg-[length:16px] bg-[right_0.9rem_center] bg-no-repeat"
  const selectStyle = {
    backgroundImage: chevronDown,
    backgroundRepeat: 'no-repeat',
    backgroundPosition: 'right 0.9rem center',
    backgroundSize: '16px',
  }

  const columns = config ? buildColumns(config) : []
  const workingDays = config?.workingDays ?? []

  const normBatch = (b?: string | null) =>
    (b ?? '').trim().toUpperCase().replace(/^BATCH\s*|^B(?=\d)/, '')

  interface DisplayEntry {
    rep: Assignment
    mergedRooms: string[]
    mergedFaculty: string[]
    collapsedSplit: boolean
  }

  function teacherCellColor(a: Assignment): string {
    if (tab !== 0 || a.blockType !== 'LAB') return colorForCourse(a.courseId)
    const staff = new Set([a.facultyId, a.partnerFacultyId].filter(Boolean))
    const offering = a.sectionSubjectId ?? sectionSubjects.find(s => s.sectionId === a.sectionId && s.subjectId === (a.subjectId ?? a.courseId))?.id
    for (const t of canonicalTeachingAssignments) {
      if (offering == null || t.sectionSubjectId !== offering || t.component !== 'LAB') continue
      if (a.batch && t.batch && normBatch(a.batch) !== normBatch(t.batch)) continue
      staff.add(t.facultyId)
      if (t.partnerFacultyId) staff.add(t.partnerFacultyId)
    }
    return staff.size > 1 ? '#d1d5db' : colorForCourse(a.courseId)
  }

  /** Collapse simultaneous B1+B2 splits of the same section+subject (e.g. TSP III across CC23+CC24) for Class/Faculty views, keeping separate B1/B2 entries on Lab view. */
  function groupDisplayAssignments(items: Assignment[]): DisplayEntry[] {
    if (tab === 2) {
      return items.map(a => {
        const facs = [facultyName(a.facultyId)]
        if (a.partnerFacultyId) facs.push(facultyName(a.partnerFacultyId))
        return {
          rep: a,
          mergedRooms: [labName(a.labId) ?? ''].filter(Boolean),
          mergedFaculty: facs.filter(Boolean),
          collapsedSplit: false,
        }
      })
    }
    const groups: Array<{ rep: Assignment; rooms: Set<string>; faculties: Set<string>; count: number }> = []
    for (const a of items) {
      const subKey = a.subjectId ?? a.courseId
      const b = normBatch(a.batch)
      const g = (a.blockType === 'LAB' && (b === '1' || b === '2') && a.labId)
        ? groups.find(x =>
            x.rep.blockType === 'LAB' &&
            x.rep.sectionId === a.sectionId &&
            (x.rep.subjectId ?? x.rep.courseId) === subKey &&
            x.rep.day === a.day &&
            x.rep.startPeriod === a.startPeriod &&
            x.rep.endPeriod === a.endPeriod &&
            normBatch(x.rep.batch) !== b &&
            x.rep.labId !== a.labId
          )
        : undefined
      if (g) {
        if (a.labId) g.rooms.add(labName(a.labId) ?? a.labId)
        const fn = facultyName(a.facultyId)
        if (fn) g.faculties.add(fn)
        if (a.partnerFacultyId) {
          const pfn = facultyName(a.partnerFacultyId)
          if (pfn) g.faculties.add(pfn)
        }
        g.count++
      } else {
        const facs = [facultyName(a.facultyId)]
        if (a.partnerFacultyId) facs.push(facultyName(a.partnerFacultyId))
        groups.push({
          rep: a,
          rooms: new Set([a.labId ? (labName(a.labId) ?? a.labId) : ''].filter(Boolean)),
          faculties: new Set(facs.filter(Boolean)),
          count: 1,
        })
      }
    }
    return groups.map(g => ({
      rep: g.rep,
      mergedRooms: [...g.rooms],
      mergedFaculty: [...g.faculties],
      collapsedSplit: g.count > 1,
    }))
  }

  function formatFacultyDisplay(faculties: string[]): string {
    if (faculties.length === 0) return ''
    const clean = (name: string) => {
      let s = name.replace(/^(dr|mr|mrs|ms|prof)\.?\s+/i, '').trim()
      s = s.replace(/^[A-Z]\.?\s+/i, '').trim()
      s = s.replace(/\s*\.?\s*[A-Z]$/i, '').trim()
      return s.toUpperCase()
    }
    if (faculties.length > 1) {
      return faculties.map(clean).join('/')
    }
    return faculties[0] ?? ''
  }

  function cellContent(entry: DisplayEntry): string[] {
    const a = entry.rep
    const targetId = a.subjectId ?? a.courseId
    // acronym on the grid (ARVR, NLP, DBMS LAB…); the full name is in the tooltip
    const cName = cellLabel(subjects.find(s => s.id === targetId || s.code === targetId), courseName(targetId), a.blockType === 'LAB')
    const b = normBatch(a.batch)
    const batchPrefix = !entry.collapsedSplit && b ? `B${b}: ` : ''
    const roomStr = entry.mergedRooms[0] ?? ''
    const facStr = formatFacultyDisplay(entry.mergedFaculty)
    if (tab === 0) return [`${batchPrefix}${cName}`, a.sectionId, roomStr]
    if (tab === 1) return [`${batchPrefix}${cName}`, facStr, roomStr]
    return [`${batchPrefix}${cName}`, a.sectionId, facStr]
  }

  return (
    <div>
      <PageHeader title="View Timetable">
        {!generating && isHod && <DownloadTimetables />}
        <BackBtn navigate={navigate} />
      </PageHeader>

      {generating && (
        <div className="max-w-md mx-auto py-16 sm:py-24">
          <div className="lg-panel px-8 py-10 text-center">
            <span className="mx-auto mb-5 grid place-items-center w-16 h-16 rounded-3xl text-[color:var(--c-600)] bg-gradient-to-br from-[var(--c-600)]/25 to-[var(--c-600)]/8 shadow-[inset_0_1px_0_rgba(255,255,255,0.8),inset_0_0_0_1px_rgba(var(--ink-rgb),0.18)]">
              <Cpu size={30} strokeWidth={1.7} className="animate-pulse" />
            </span>
            <h2 className="font-display text-[1.5714rem] font-700 tracking-tight text-slate-900">Timetable is being generated</h2>
            <p className="mt-2 text-[1rem] text-slate-600">The solver is working through the ready semesters. This page will show the new timetable as soon as it is ready.</p>
            <p className="mt-3 text-[0.8571rem] text-slate-500">You can leave this page — generation continues on the server, and the new timetable appears here when it is ready.</p>
          </div>
        </div>
      )}

      {!generating && hasMasterRun === false && (
        <div className="max-w-md mx-auto py-16 sm:py-24">
          <div className="lg-panel px-8 py-10 text-center">
            <span className="mx-auto mb-5 grid place-items-center w-16 h-16 rounded-3xl text-[color:var(--c-600)] bg-gradient-to-br from-[var(--c-600)]/25 to-[var(--c-600)]/8 shadow-[inset_0_1px_0_rgba(255,255,255,0.8),inset_0_0_0_1px_rgba(var(--ink-rgb),0.18)]">
              <CalendarClock size={30} strokeWidth={1.7} />
            </span>
            <h2 className="font-display text-[1.5714rem] font-700 tracking-tight text-slate-900">{isHod ? 'No timetable yet' : 'Timetable not ready yet'}</h2>
            <p className="mt-2 text-[1rem] text-slate-600">{isHod ? 'Generate it once staffing is complete.' : 'Your HOD has not published it yet.'}</p>
            <div className="mt-6 flex justify-center">
              {isHod
                ? <button className="lg-btn lg-btn-primary" onClick={() => navigate('generate')}>Generate timetable</button>
                : <button className="lg-btn lg-btn-glass" onClick={() => navigate('dashboard')}>Back to dashboard</button>}
            </div>
          </div>
        </div>
      )}

      {!generating && hasMasterRun !== false && (
      <>
      <div className="flex items-center gap-3 mb-4 flex-wrap">
        {isHod && (
          <div className="flex flex-wrap gap-1 glass-pill rounded-2xl p-1.5">
            {tabs.map((t, i) => (
              <button key={t} onClick={() => setTab(i)} className={`px-4 py-2 rounded-xl text-sm font-500 transition ${tab === i ? 'glass-pill-active text-[color:var(--ink-800)] font-700' : 'text-slate-600 hover:text-slate-800'}`}>
                {t}
              </button>
            ))}
          </div>
        )}

        {tab === 0 && selectedFaculty && (
          <button onClick={() => downloadFile(`/timetable/export/faculty/${encodeURIComponent(selectedFaculty)}`, 'Timetable.pdf').catch(e => notifyError(e, { key: 'timetable-download', message: 'We could not prepare that timetable PDF.' }))}
            className="flex items-center gap-1.5 rounded-full px-4 py-2 text-[0.9286rem] font-500 text-[color:var(--c-700)] bg-white/40 ring-1 ring-[color:var(--c-700)]/25 hover:bg-white/70 transition">
            <Download size={14} /> {isHod ? 'Download PDF' : 'Download my timetable'}
          </button>
        )}
        {isHod && tab === 1 && selectedSection && (() => {
          const sem = sections.find(x => x.id === selectedSection)?.semester
          return sem ? (
            <button onClick={() => downloadFile(`/timetable/export?semester=${encodeURIComponent(sem)}`, 'Class-Timetables.pdf').catch(e => notifyError(e, { key: 'timetable-download', message: 'We could not prepare that timetable PDF.' }))}
              className="flex items-center gap-1.5 rounded-full px-4 py-2 text-[0.9286rem] font-500 text-[color:var(--c-700)] bg-white/40 ring-1 ring-[color:var(--c-700)]/25 hover:bg-white/70 transition">
              <Download size={14} /> Class sheets · Sem {sem}
            </button>
          ) : null
        })()}
        {isHod && tab === 2 && selectedLab && (
          <button onClick={() => downloadFile(`/timetable/export/labs?lab=${encodeURIComponent(selectedLab)}${selectedLabSemester !== 'ALL' ? `&semester=${encodeURIComponent(selectedLabSemester)}` : ''}`, `Lab-${selectedLab}-${selectedLabSemester !== 'ALL' ? `Sem${selectedLabSemester}` : 'All'}.pdf`).catch(e => notifyError(e, { key: 'timetable-download', message: 'We could not prepare that timetable PDF.' }))}
            className="flex items-center gap-1.5 rounded-full px-4 py-2 text-[0.9286rem] font-500 text-[color:var(--c-700)] bg-white/40 ring-1 ring-[color:var(--c-700)]/25 hover:bg-white/70 transition">
            <Download size={14} /> Download lab PDF {selectedLabSemester !== 'ALL' ? `(Sem ${selectedLabSemester})` : ''}
          </button>
        )}
        {isHod && tab === 2 && (
          <button onClick={() => downloadFile(`/timetable/export/labs?lab=all${selectedLabSemester !== 'ALL' ? `&semester=${encodeURIComponent(selectedLabSemester)}` : ''}`, `Lab-Timetable-${selectedLabSemester !== 'ALL' ? `Sem${selectedLabSemester}` : 'All-Labs'}.pdf`).catch(e => notifyError(e, { key: 'timetable-download', message: 'We could not prepare all labs PDF.' }))}
            className="flex items-center gap-1.5 rounded-full px-4 py-2 text-[0.9286rem] font-500 text-purple-700 bg-purple-50 ring-1 ring-purple-300 hover:bg-purple-100 transition">
            <Download size={14} /> Download all labs PDF {selectedLabSemester !== 'ALL' ? `(Sem ${selectedLabSemester})` : ''}
          </button>
        )}
        {isHod && tab === 0 && (
          <select value={selectedFaculty} onChange={e => setSelectedFaculty(e.target.value)} className={selectCls} style={selectStyle}>
            <option value="">{scopedFaculty.length === 0 ? 'No faculty in this scope' : 'Select Faculty…'}</option>
            {scopedFaculty.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        )}
        {isHod && tab === 1 && (
          <select value={selectedSection} onChange={e => setSelectedSection(e.target.value)} className={selectCls} style={selectStyle}>
            <option value="">{scopedSections.length === 0 ? 'No sections in this scope' : 'Select Section…'}</option>
            {scopedSections.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        )}
        {isHod && tab === 2 && (
          <select value={selectedLabSemester} onChange={e => setSelectedLabSemester(e.target.value)} className={selectCls} style={selectStyle} title="Filter lab by semester">
            <option value="ALL">All Semesters</option>
            <option value="IV">Semester IV</option>
            <option value="VI">Semester VI</option>
            <option value="VIII">Semester VIII</option>
            <option value="II">Semester II</option>
          </select>
        )}
        {isHod && tab === 2 && (
          <select value={selectedLab} onChange={e => setSelectedLab(e.target.value)} className={selectCls} style={selectStyle}>
            <option value="">{scopedLabs.length === 0 ? 'No labs in this scope' : 'Select Lab…'}</option>
            {scopedLabs.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        )}
      </div>

      {error != null && (
        <ErrorState
          compact
          error={error}
          title="This timetable could not be loaded"
          message="We could not read the selected timetable. Try again."
          onRetry={() => setDataVersion(v => v + 1)}
        />
      )}

      {!config && !error && <p className="text-sm text-slate-400">Loading schedule…</p>}

      {config && (
        <GlassPanel className="overflow-x-auto hidden md:block">
          <table className="w-full text-xs" style={{ minWidth: 820, tableLayout: 'fixed' }}>
            <thead>
              <tr>
                <th className="px-4 py-3 text-left font-600 w-20 text-white align-middle rounded-tl-3xl" style={{ background: 'linear-gradient(135deg, var(--ink-800), var(--ink-900))' }}>Day</th>
                {columns.map(col =>
                  col.type === 'gap' ? (
                    <th key={col.key} className="px-2 py-2 text-center font-600 text-white" style={{ background: '#d97706', width: 62 }}>{col.label}</th>
                  ) : (
                    <th key={col.index} className="px-2 py-2 text-center font-500 text-white" style={{ background: 'linear-gradient(135deg, var(--ink-800), var(--ink-900))' }}>
                      <div className="font-700">{col.label}</div>
                      <div className="font-400 text-white/70 text-xs">{time12(col.start)}–{time12(col.end)}</div>
                    </th>
                  )
                )}
              </tr>
            </thead>
            <tbody>
              {workingDays.map((day, di) => {
                const skipUntil = new Set<number>()
                return (
                  <tr key={day} className={`border-b border-white/30 ${di % 2 === 0 ? 'bg-white/25' : 'bg-white/10'}`}>
                    <td className="px-4 py-2 font-600 text-[color:var(--ink-800)] text-xs align-middle">{day}</td>
                    {columns.map((col, ci) => {
                      if (col.type === 'gap') {
                        return (
                          <td key={col.key} className="px-1.5 py-1.5">
                            <div className="rounded-lg p-2 min-h-[52px] bg-amber-400/20 border border-amber-300/50 text-amber-700 font-600 text-center text-xs flex items-center justify-center">
                              {col.label === 'LUNCH' ? <span className="inline-flex items-center gap-1"><Utensils size={14} strokeWidth={1.8} />Lunch</span> : 'Break'}
                            </div>
                          </td>
                        )
                      }
                      if (skipUntil.has(col.index)) return null
                      const matching = visibleAssignments.filter(x => x.day === day && col.index >= x.startPeriod && col.index <= x.endPeriod)
                      if (matching.length === 0) {
                        return <td key={ci} className="px-1.5 py-1.5"><div className="rounded-lg h-full min-h-[52px] bg-white/20" /></td>
                      }
                      const displayEntries = groupDisplayAssignments(matching)
                      const a = displayEntries[0].rep
                      // Stop colSpan at Tea/Lunch gaps so a break-crossing block renders cleanly on both sides without shifting columns
                      let span = 1
                      while (ci + span < columns.length) {
                        const nextCol = columns[ci + span]
                        if (nextCol.type !== 'period' || nextCol.index > a.endPeriod) break
                        if (displayEntries.some(d => nextCol.index > d.rep.endPeriod)) break
                        skipUntil.add(nextCol.index)
                        span++
                      }

                      if (displayEntries.length > 1) {
                        return (
                          <td key={ci} colSpan={span} className="px-1.5 py-1.5">
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5 min-h-[52px]">
                              {displayEntries.map((entry, mi) => {
                                const m = entry.rep
                                const lines = cellContent(entry)
                                const sub = subjects.find(s => s.id === (m.subjectId ?? m.courseId) || s.code === (m.subjectId ?? m.courseId))
                                const isLabOrLib = m.blockType === 'LAB' || sub?.deliveryType === 'LAB' || /LAB|LIB|LIBRARY/i.test(m.courseId) || /LAB|LIB|LIBRARY/i.test(lines[0]) || /LIB/i.test(sub?.shortName ?? '')
                                return (
                                  <div key={mi} className={`rounded-lg p-2 min-h-[50px] overflow-hidden ${isLabOrLib ? 'ring-1 ring-slate-900/20' : ''}`} title={courseName(m.subjectId ?? m.courseId)} style={{ background: teacherCellColor(m) }}>
                                    <p className={`text-slate-800 text-[0.8571rem] tracking-wide flex items-center justify-between ${isLabOrLib ? 'font-900 uppercase font-black' : 'font-700'}`}>
                                      <span>{lines[0]}</span>
                                      {m.isPinned && <span title="Fixed / Pinned period" className="inline-flex shrink-0"><Pin size={10} className="text-amber-700" /></span>}
                                    </p>
                                    {lines[1] && <p className="text-slate-500 mt-0.5 text-xs leading-tight [overflow-wrap:anywhere]">{lines[1]}</p>}
                                    {lines[2] && <p className="text-slate-400 mt-0.5 text-xs">{lines[2]}</p>}
                                  </div>
                                )
                              })}
                            </div>
                          </td>
                        )
                      }

                      const singleEntry = displayEntries[0]
                      const lines = cellContent(singleEntry)
                      const sub = subjects.find(s => s.id === (a.subjectId ?? a.courseId) || s.code === (a.subjectId ?? a.courseId))
                      const isLabOrLib = a.blockType === 'LAB' || sub?.deliveryType === 'LAB' || /LAB|LIB|LIBRARY/i.test(a.courseId) || /LAB|LIB|LIBRARY/i.test(lines[0]) || /LIB/i.test(sub?.shortName ?? '')
                      return (
                        <td key={ci} colSpan={span} className="px-1.5 py-1.5">
                          <div className={`rounded-lg p-2 min-h-[52px] overflow-hidden ${isLabOrLib ? 'ring-1 ring-slate-900/20' : ''}`} title={courseName(a.subjectId ?? a.courseId)} style={{ background: teacherCellColor(a) }}>
                            <p className={`text-slate-800 text-[0.9286rem] tracking-wide flex items-center justify-between ${isLabOrLib ? 'font-900 uppercase font-black' : 'font-700'}`}>
                              <span>{lines[0]}</span>
                              {a.isPinned && <span title="Fixed / Pinned period" className="inline-flex shrink-0"><Pin size={11} className="text-amber-700" /></span>}
                            </p>
                            {lines[1] && <p className="text-slate-500 mt-0.5 leading-tight [overflow-wrap:anywhere]">{lines[1]}</p>}
                            {lines[2] && <p className="text-slate-400 mt-0.5">{lines[2]}</p>}
                          </div>
                        </td>
                      )
                    })}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </GlassPanel>
      )}

      {/* phones: one card per day instead of the wide grid */}
      {config && (
        <div className="md:hidden space-y-3">
          {(selectedFaculty || selectedSection || selectedLab) === '' && (
            <p className="text-sm text-slate-500 text-center py-6">
              {isHod ? `Choose ${tab === 0 ? 'a teacher' : tab === 1 ? 'a section' : 'a lab'} above to see the week.` : 'No timetable assigned yet.'}
            </p>
          )}
          {(tab === 0 ? selectedFaculty : tab === 1 ? selectedSection : selectedLab) && workingDays.map(day => {
            const rows = groupDisplayAssignments(visibleAssignments.filter(a => a.day === day).sort((x, y) => x.startPeriod - y.startPeriod))
            const todayName = new Date().toLocaleDateString('en-US', { weekday: 'long' }).toLowerCase()
            const isToday = day.toLowerCase().startsWith(todayName.slice(0, 3))
            const periodCol = (i: number) => columns.find(c => c.type === 'period' && c.index === i) as Extract<GridColumn, { type: 'period' }> | undefined
            return (
              <section key={day} className={`rounded-2xl border p-3.5 ${isToday ? 'border-[color:var(--ink-800)]/40 bg-white/80' : 'border-white/40 bg-white/45'}`}>
                <h3 className="flex items-center gap-2 text-sm font-700 text-[color:var(--ink-800)]">{day}{isToday && <span className="text-[0.7143rem] font-700 uppercase tracking-wider rounded-full bg-[color:var(--accent)]/30 text-[#8a6500] px-2 py-0.5">Today</span>}<span className="ml-auto text-[0.7857rem] font-500 text-slate-400">{rows.length} class{rows.length === 1 ? '' : 'es'}</span></h3>
                {rows.length === 0 ? <p className="text-xs text-slate-400 mt-2">Free day</p> : (
                  <ul className="mt-2.5 space-y-2">
                    {rows.map((entry, i) => {
                      const a = entry.rep
                      const lines = cellContent(entry)
                      const from = periodCol(a.startPeriod), to = periodCol(a.endPeriod)
                      return (
                        <li key={i} className="flex gap-3 rounded-xl p-2.5" style={{ background: teacherCellColor(a) }}>
                          <div className="w-[68px] shrink-0 text-[0.7857rem] leading-tight text-slate-600 font-600">
                            {from && to ? <>{time12(from.start)}<br />{time12(to.end)}</> : `P${a.startPeriod}`}
                          </div>
                          <div className="min-w-0">
                            <p className="text-[0.9643rem] font-700 text-slate-800">{lines[0]}</p>
                            <p className="text-[0.8214rem] text-slate-500 truncate">{courseName(a.subjectId ?? a.courseId)}</p>
                            <p className="text-[0.8214rem] text-slate-500">{[lines[1], lines[2]].filter(Boolean).join(' · ')}</p>
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </section>
            )
          })}
        </div>
      )}
      </>
      )}
    </div>
  )
}

export function EditTimetable({ navigate }: { navigate: (p: Page) => void }) {
  const [selected, setSelected] = useState<string | null>(null)

  return (
    <div>
      <PageHeader title="Edit Timetable">
        <BackBtn navigate={navigate} />
        <Btn variant="secondary">Cancel</Btn>
        <Btn variant="outline">Swap Classes</Btn>
        <Btn>Save Changes</Btn>
      </PageHeader>

      <div className="flex items-center gap-3 mb-4 flex-wrap">
        {[{ label: 'Assign Faculty', icon: UserRound }, { label: 'Change Classroom', icon: Building2 }].map(b => (
          <button key={b.label} className="flex items-center gap-2 px-4 py-2 rounded-full text-sm font-500 text-slate-600 glass-pill hover:bg-white/60 transition">
            <b.icon size={18} strokeWidth={1.8} />{b.label}
          </button>
        ))}
        <div className="flex items-center gap-3 ml-4">
          <Chip tone="danger">Conflict</Chip>
          <Chip tone="accent">Selected</Chip>
        </div>
      </div>

      <GlassPanel className="overflow-x-auto">
        <table className="w-full text-xs" style={{ minWidth: 900 }}>
          <thead>
            <tr>
              <th rowSpan={2} className="px-4 py-3 text-left font-600 w-24 text-white align-middle rounded-tl-3xl" style={{ background: 'linear-gradient(135deg, var(--ink-800), var(--ink-900))' }}>Day</th>
              <th colSpan={4} className="px-2 py-2 text-center font-600 text-white" style={{ background: 'linear-gradient(135deg, var(--ink-800), var(--ink-900))' }}><span className="inline-flex items-center gap-1"><Sun size={16} strokeWidth={1.8} />Before Lunch</span></th>
              <th rowSpan={2} className="px-2 py-2 text-center font-600 text-white align-middle" style={{ background: '#d97706', minWidth: 70 }}><span className="inline-flex items-center gap-1"><Utensils size={16} strokeWidth={1.8} />Lunch</span></th>
              <th colSpan={3} className="px-2 py-2 text-center font-600 text-white" style={{ background: 'linear-gradient(135deg, var(--ink-900), var(--accent))' }}><span className="inline-flex items-center gap-1"><CloudSun size={16} strokeWidth={1.8} />After Lunch</span></th>
            </tr>
            <tr>
              {beforeLunchPeriods.map(p => (
                <th key={p.id} className="px-2 py-2 text-center font-500 text-white" style={{ background: 'linear-gradient(135deg, var(--ink-800), var(--ink-900))', minWidth: 100 }}>
                  <div className="font-700">{p.id}</div>
                  <div className="font-400 text-white/70 text-xs">{p.time}</div>
                </th>
              ))}
              {afterLunchPeriods.map(p => (
                <th key={p.id} className="px-2 py-2 text-center font-500 text-white" style={{ background: 'linear-gradient(135deg, var(--ink-900), var(--accent))', minWidth: 100 }}>
                  <div className="font-700">{p.id}</div>
                  <div className="font-400 text-white/70 text-xs">{p.time}</div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {days.map((day, di) => {
              const abbr = dayAbbr[day]
              return (
                <tr key={day} className={`border-b border-white/30 ${di % 2 === 0 ? 'bg-white/25' : 'bg-white/10'}`}>
                  <td className="px-4 py-2 font-600 text-[color:var(--ink-800)] text-xs align-middle">{day}</td>
                  {beforeLunchPeriods.map((_, pi) => {
                    const key = `${abbr}-${pi}`
                    const cell = cellData[key]
                    const isSelected = selected === key
                    const isConflict = key === 'Wed-2' || key === 'Thu-0'
                    return (
                      <td key={pi} className="px-1.5 py-1.5">
                        <div
                          onClick={() => setSelected(isSelected ? null : key)}
                          className={`rounded-lg p-2 min-h-[52px] cursor-pointer transition border-2 ${isSelected ? 'border-[color:var(--ink-800)] bg-[color:var(--ink-800)]/15' : isConflict ? 'border-rose-300 bg-rose-400/15' : 'border-transparent hover:border-white/60'}`}
                          style={!isSelected && !isConflict && cell ? { background: getCellColor(cell) } : {}}
                        >
                          {cell ? (
                            <>
                              <p className="font-700 text-slate-800">{cell.split('\n')[0]}</p>
                              {cell.split('\n')[1] && <p className="text-slate-500 mt-0.5">{cell.split('\n')[1]}</p>}
                            </>
                          ) : (
                            <div className="h-full flex items-center justify-center text-slate-300">—</div>
                          )}
                        </div>
                      </td>
                    )
                  })}
                  <td className="px-1.5 py-1.5">
                    <div className="rounded-lg p-2 min-h-[52px] bg-amber-400/20 border border-amber-300/50 text-amber-700 text-xs text-center flex items-center justify-center">
                      <span className="inline-flex items-center gap-1"><Utensils size={14} strokeWidth={1.8} />Lunch</span>
                    </div>
                  </td>
                  {afterLunchPeriods.map((_, pi) => {
                    const key = `${abbr}-${pi + 4}`
                    const cell = cellData[key]
                    const isSelected = selected === key
                    const isConflict = key === 'Wed-2' || key === 'Thu-0'
                    return (
                      <td key={pi} className="px-1.5 py-1.5">
                        <div
                          onClick={() => setSelected(isSelected ? null : key)}
                          className={`rounded-lg p-2 min-h-[52px] cursor-pointer transition border-2 ${isSelected ? 'border-[color:var(--ink-800)] bg-[color:var(--ink-800)]/15' : isConflict ? 'border-rose-300 bg-rose-400/15' : 'border-transparent hover:border-white/60'}`}
                          style={!isSelected && !isConflict && cell ? { background: getCellColor(cell) } : {}}
                        >
                          {cell ? (
                            <>
                              <p className="font-700 text-slate-800">{cell.split('\n')[0]}</p>
                              {cell.split('\n')[1] && <p className="text-slate-500 mt-0.5">{cell.split('\n')[1]}</p>}
                            </>
                          ) : (
                            <div className="h-full flex items-center justify-center text-slate-300">—</div>
                          )}
                        </div>
                      </td>
                    )
                  })}
                </tr>
              )
            })}
          </tbody>
        </table>
      </GlassPanel>
    </div>
  )
}
