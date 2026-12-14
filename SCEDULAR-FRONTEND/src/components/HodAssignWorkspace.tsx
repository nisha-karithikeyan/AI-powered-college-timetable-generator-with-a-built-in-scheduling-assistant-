import { useEffect, useMemo, useRef, useState, Fragment } from 'react'
import { createPortal } from 'react-dom'
import { Search, ChevronDown, X, CheckCircle2, BookOpen, FlaskConical, Cpu } from 'lucide-react'
import { compareNames, prettyName } from '../utils/names'
import { api, type AssignBoard, type AssignBoardSubject, type BoardTeacher, type PastResultRow, type PastTerms } from '../api'
import TeacherPicker from './TeacherPicker'
import PastResultsEditor from './PastResultsEditor'
import AutoPlanner from './AutoPlanner'
import { WorkloadOverview } from './HodTemplatesTab'
import HodLabAssignPanel from './HodLabAssignPanel'
import { Dropdown } from './ui'
import { isFloating, isOpen, nextOpenSubject, orderSubjects } from '../utils/subjectOrder'
import { perSectionText, subjectKeys } from '../utils/pairs'
import { isLabInstructor } from '../utils/designation'
import { toUserMessage } from '../errors'

type Filter = 'open' | 'all' | 'done'
/** Synthetic list entry for the lab rooms of the semester (shown below Library). */
const LABS_ID = '__LABS__'
const letter = (id: string) => id.replace(/^Y\d(S\d)?-/, '')
/** "Dr.R.JEGAN" -> "Jegan": the longest word of the name, title-cased. */
const surname = (name: string) => {
  const w = name.replace(/^(Dr|Mr|Mrs|Ms)\.?\s*/i, '').split(/[ .]+/).filter(Boolean).sort((a, b) => b.length - a.length)[0] ?? name
  const t = w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()
  return t.length > 13 ? t.slice(0, 12) + '…' : t
}

/** Past results of every teacher for the two past terms (GET /hod/past-results), fetched once per board load. */
export interface PastData { terms: PastTerms; byTeacher: Record<string, { pastOdd: PastResultRow[]; pastEven: PastResultRow[] }> }

/** Circular percentage, like a battery indicator: filled arc = share of sections that have a teacher. */
function Ring({ pct, size = 44, title }: { pct: number; size?: number; title?: string }) {
  const stroke = 3.5, r = (size - stroke) / 2, c = 2 * Math.PI * r
  return (
    <span className="relative flex-shrink-0" style={{ width: size, height: size }} title={title}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(var(--ink-rgb),0.10)" strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={pct >= 100 ? 'var(--c-500)' : pct > 0 ? 'var(--accent)' : 'transparent'} strokeWidth={stroke} strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - pct / 100)} />
      </svg>
      <span className="absolute inset-0 grid place-items-center text-[0.6429rem] font-600 text-slate-700 tracking-tight">{pct}%</span>
    </span>
  )
}

/**
 * Side by side: subjects (with what is still missing) on the left; on the right the selected subject's
 * requirement, which sections are covered, and the candidate teachers to fill the gap.
 * Library and similar floating subjects are listed last and only opened when nothing else is left.
 */
export default function HodAssignWorkspace({ board, semester, semesters = [], boards = {}, onSemesterChange, onChanged, say, focus, past, onPastChanged }: {
  board: AssignBoard
  semester: string
  /** all allowed semesters for the current cycle */
  semesters?: string[]
  /** boards keyed by semester, so the empty-state banner can suggest alternatives */
  boards?: Record<string, AssignBoard>
  onSemesterChange?: (sem: string) => void
  onChanged: () => void
  say: (ok: boolean, text: string) => void
  /** open this subject (from "Subjects still needing teachers"); `n` changes on every request */
  focus?: { subjectId: string; n: number } | null
  past: PastData | null
  onPastChanged: () => void
}) {
  const [filter, setFilter] = useState<Filter>('open')
  const [q, setQ] = useState('')
  const [selected, setSelected] = useState<string>('')
  // The server owns generation, so this banner stays honest even when the run was started from another screen.
  const [generating, setGenerating] = useState(false)

  useEffect(() => {
    let stopped = false
    let timer: number | undefined
    const check = async () => {
      try {
        const s = await api.timetable.status()
        if (stopped) return
        setGenerating(s.running)
        timer = window.setTimeout(check, s.running ? 2000 : 10000)
      } catch {
        if (!stopped) timer = window.setTimeout(check, 15000)
      }
    }
    check()
    return () => { stopped = true; if (timer) window.clearTimeout(timer) }
  }, [])

  const ordered = useMemo(() => orderSubjects(board.subjects), [board])
  const list = useMemo(() => {
    const t = q.trim().toLowerCase()
    return ordered.filter(s => {
      const done = !isOpen(s)
      if (filter === 'open' && done) return false
      if (filter === 'done' && !done) return false
      return !t || s.code.toLowerCase().includes(t) || s.name.toLowerCase().includes(t)
    })
  }, [ordered, filter, q])

  const nOpen = board.subjects.filter(isOpen).length
  const openMain = board.subjects.filter(s => isOpen(s) && !isFloating(s))
  const openFloating = board.subjects.filter(s => isOpen(s) && isFloating(s))

  // keep a valid selection; when the open subject just became fully staffed, move on to the next open one (never Library
  // while anything else is open). The previous board tells "just became staffed" apart from "the HOD opened a done subject".
  const prevBoard = useRef(board)
  useEffect(() => {
    const prev = prevBoard.current
    prevBoard.current = board
    // The LABS pseudo-entry is not a subject; leave it selected.
    if (selected === LABS_ID) return
    const cur = board.subjects.find(s => s.subjectId === selected)
    if (!cur) { setSelected((nextOpenSubject(board.subjects) ?? ordered[0])?.subjectId ?? ''); return }
    const was = prev.subjects.find(s => s.subjectId === selected)
    if (prev !== board && was && isOpen(was) && !isOpen(cur)) {
      const next = nextOpenSubject(board.subjects, selected)
      if (next) setSelected(next.subjectId)
    }
  }, [board, selected, ordered])
  useEffect(() => {
    if (focus && board.subjects.some(s => s.subjectId === focus.subjectId)) { setSelected(focus.subjectId); setFilter('all') }
  }, [focus]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setFilter(board.subjects.some(isOpen) ? 'open' : 'all') }, [semester]) // eslint-disable-line react-hooks/exhaustive-deps

  const sub = board.subjects.find(s => s.subjectId === selected)
  const firstFloating = list.findIndex(isFloating)

  const semsWithSubjects = useMemo(() => semesters.filter(s => s !== semester && (boards[s]?.subjects?.length ?? 0) > 0), [semesters, boards, semester])
  const hasSubjects = board.subjects.length > 0

  return (
    <div className="space-y-3">
      {/* If this semester has no subjects at all, show a switcher instead of an empty board */}
      {board.subjects.length === 0 ? (
        <>
          <div className="bg-white border border-slate-200 rounded-xl px-6 py-10 text-center">
            <BookOpen className="w-8 h-8 text-slate-300 mx-auto mb-3" />
            <p className="text-sm font-700 text-slate-700">No sections in Semester {semester} yet</p>
            <p className="text-xs text-slate-400 mt-1 mb-4">
              {semsWithSubjects.length > 0
                ? `Semester ${semester} has no class sections yet, so its subjects cannot be assigned. Add sections in Settings → Sections, or switch to a semester with subjects below.`
                : 'No subjects are set up for any semester in this cycle. Ask your admin to import subjects.'}
            </p>
            {semsWithSubjects.length > 0 && (
              <div className="flex gap-2 justify-center flex-wrap">
                {semsWithSubjects.map(s => (
                  <button
                    key={s}
                    onClick={() => onSemesterChange?.(s)}
                    className="px-3 py-1.5 rounded-lg border border-[color:var(--c-600)] text-[color:var(--c-700)] text-xs font-700 hover:bg-[color:var(--c-600)]/6 transition-colors"
                  >
                    Switch to Semester {s} ({boards[s].subjects.length} subject{boards[s].subjects.length === 1 ? '' : 's'})
                  </button>
                ))}
              </div>
            )}
          </div>
          <HodLabAssignPanel semester={semester} say={say} onChanged={onChanged} />
        </>
      ) : nOpen === 0 ? (
        <div className="flex items-center gap-3 flex-wrap rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3">
          <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
          <p className="text-sm font-700 text-emerald-800 flex-1 min-w-0">{generating ? 'Everything is assigned. The timetable is being generated now.' : 'Everything is assigned. You can download the workload or generate the timetable.'}</p>
          {generating
            ? (
              <div className="flex items-center gap-2">
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[color:var(--c-600)]/70 text-white text-xs font-700 cursor-default"><Cpu className="w-3.5 h-3.5 animate-pulse" /> Generating timetable…</span>
                <button
                  type="button"
                  onClick={async () => {
                    await api.timetable.resetStatus().catch(() => { })
                    setGenerating(false)
                  }}
                  className="px-2 py-1 text-xs text-rose-600 hover:text-rose-800 border border-rose-200 rounded-md hover:bg-rose-50 font-600 transition"
                  title="Reset stuck generation status"
                >
                  Reset
                </button>
              </div>
            )
            : <a href="#/generate" className="px-3 py-1.5 rounded-lg bg-[color:var(--c-600)] text-white text-xs font-700 hover:bg-[color:var(--c-650)]">Generate timetable</a>}
        </div>
      ) : openMain.length === 0 && openFloating.length > 0 ? (
        <div className="flex items-center gap-3 flex-wrap rounded-xl border border-[color:var(--c-500)]/25 bg-[color:var(--c-500)]/6 px-4 py-3">
          <BookOpen className="w-4 h-4 text-[color:var(--c-700)] shrink-0" />
          <p className="text-xs font-700 text-slate-800 flex-1 min-w-0">All subjects assigned – assign {openFloating.map(s => s.name).filter((v, i, a) => a.indexOf(v) === i).join(', ')} last.</p>
          {selected !== openFloating[0].subjectId && <button onClick={() => setSelected(openFloating[0].subjectId)} className="px-3 py-1.5 rounded-lg border border-[color:var(--c-600)] text-[color:var(--c-700)] text-xs font-700 hover:bg-white">Open {openFloating[0].name}</button>}
        </div>
      ) : null}

      {/* Only show the full board if there are subjects */}
      {hasSubjects && (
        <div className="grid gap-3 items-start grid-cols-1 lg:grid-cols-[minmax(220px,250px)_minmax(0,1fr)]">
          {/* LEFT: subjects */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden lg:sticky lg:top-0">
            <div className="p-2.5 border-b border-slate-100 space-y-2">
              <div className="relative"><Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-400" /><input value={q} onChange={e => setQ(e.target.value)} placeholder="Find subject…" className="w-full pl-8 pr-2 py-2 text-sm border border-slate-200 rounded-md focus:outline-none focus:border-[color:var(--c-600)]" /></div>
              <div className="flex border border-slate-200 rounded-md overflow-hidden text-sm font-700">
                {([['open', `Open ${nOpen}`], ['all', `All ${board.subjects.length}`], ['done', `Done ${board.subjects.length - nOpen}`]] as [Filter, string][]).map(([f, label]) => (
                  <button key={f} onClick={() => setFilter(f)} className={`flex-1 py-2 ${filter === f ? 'bg-slate-800 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`}>{label}</button>
                ))}
              </div>
            </div>
            <div className="max-h-[260px] lg:max-h-[calc(100vh-290px)] overflow-y-auto divide-y divide-slate-50">
              {list.length === 0 && <p className="text-sm text-slate-400 text-center py-8">{filter === 'open' ? 'Everything is staffed' : 'Nothing here.'}</p>}
              {list.map((s, i) => {
                const on = s.subjectId === selected
                const pct = Math.round((100 * s.assignedCount) / Math.max(1, s.sectionCount))
                return (
                  <div key={s.subjectId}>
                    {i === firstFloating && i > 0 && <p className="px-3 pt-2.5 pb-1 text-xs font-800 uppercase tracking-wider text-slate-400 bg-slate-50/70">Assign last</p>}
                    <button onClick={() => setSelected(s.subjectId)} className={`w-full text-left px-3 py-2 flex items-center gap-3 border-l-[3px] transition ${on ? 'bg-blue-50/70 border-[color:var(--c-600)]' : 'border-transparent hover:bg-slate-50'}`}>
                      <Ring pct={pct} title={`${s.assignedCount} of ${s.sectionCount} sections have a teacher`} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[0.8rem] text-[color:var(--c-600)] font-700">{s.pair ? s.pair.short : s.code}</span>
                          {s.pair ? <span className="text-xs font-800 uppercase tracking-wider px-1 rounded bg-[color:var(--c-500)]/12 text-[color:var(--c-700)]">Pair</span>
                            : <span className="text-xs text-slate-400">{perSectionText(s)}</span>}
                          {isOpen(s) && !isFloating(s) && <span className="ml-auto text-xs text-slate-400">{s.interested.length ? `${s.interested.length} chose` : 'nobody chose'}</span>}
                        </div>
                        <p className="text-[0.875rem] font-600 text-slate-800 truncate leading-snug" title={s.name}>{s.name}</p>
                        {s.pairedOnlyHere && <p className="text-[0.7143rem] text-amber-700 truncate">sections without the pair {s.pairedOnlyHere.short}</p>}
                      </div>
                    </button>
                  </div>
                )
              })}
            </div>
            {/* Below Library: the physical lab rooms of this semester */}
            <button
              onClick={() => setSelected(LABS_ID)}
              className={`w-full text-left px-3 py-2.5 flex items-center gap-2 border-t border-slate-100 border-l-[3px] transition ${selected === LABS_ID ? 'bg-[color:var(--c-600)]/10 border-l-[color:var(--c-600)]' : 'border-l-transparent hover:bg-slate-50'}`}
            >
              <span className="grid place-items-center w-8 h-8 rounded-lg bg-[color:var(--c-600)]/10 text-[color:var(--c-700)] border border-[color:var(--c-600)]/25 shrink-0">
                <FlaskConical size={15} strokeWidth={1.8} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-mono text-[0.8rem] text-[color:var(--c-700)] font-700">LABS</p>
                <p className="text-[0.875rem] font-600 text-slate-800 truncate">Lab rooms · assign in-charges</p>
              </div>
            </button>
          </div>

          {/* RIGHT: workspace */}
          {selected === LABS_ID ? (
            <HodLabAssignPanel semester={semester} say={say} onChanged={onChanged} />
          ) : sub ? <Detail key={sub.subjectId} sub={sub} board={board} semester={semester} onChanged={onChanged} say={say} past={past} onPastChanged={onPastChanged} /> : <p className="text-sm text-slate-500 text-center py-16">Select a subject.</p>}
        </div>
      )}

      {/* the former "Templates & Auto-fill" tab: secondary tools, closed until needed */}
      {hasSubjects && (
        <Dropdown title="Auto-fill" hint="Build a plan for every open subject from the preferences, adjust it, then assign subject by subject">
          <AutoPlanner key={semester} semester={semester} board={board} say={say} onChanged={onChanged} />
        </Dropdown>
      )}
      {hasSubjects && (
        <Dropdown title="Workload overview" hint="Subject templates (workload per section) and every teacher's workload">
          <WorkloadOverview board={board} />
        </Dropdown>
      )}
    </div>
  )
}


type Sec = AssignBoardSubject['sections'][number]
type Holding = AssignBoardSubject['teachers'][number]
type Row = { t: BoardTeacher; holding?: Holding; pref?: BoardTeacher['prefs'][number]; group: number }
const pctClass = (n: number) => (n >= 90 ? 'text-emerald-700' : n >= 75 ? 'text-[color:var(--c-700)]' : 'text-amber-700')
/**
 * Room a teacher really has here. The semester has its own ceiling (daily limit × its teaching days), but the weekly
 * limit is shared with the other semesters of the cycle, so periods already given there are not free here.
 */
const freeOf = (t: BoardTeacher) => t.freePeriods ?? Math.min(t.remaining, t.weeklyRemaining ?? Number.POSITIVE_INFINITY)

/** The past-results rows of one teacher for THIS subject first (newest term first); other subjects muted below. */
function pastFor(sub: AssignBoardSubject, rows: { pastOdd: PastResultRow[]; pastEven: PastResultRow[] } | undefined) {
  // a pair counts results of either of its subjects
  const { ids, codes } = subjectKeys(sub)
  const same = (r: PastResultRow) => (!!r.subjectId && ids.has(r.subjectId)) || (!!r.subjectCode && codes.has(r.subjectCode))
  const even = rows?.pastEven ?? [], odd = rows?.pastOdd ?? []
  return {
    mine: [...even.filter(same).map(r => ({ r, term: 'even' as const })), ...odd.filter(same).map(r => ({ r, term: 'odd' as const }))],
    other: [...even.filter(r => !same(r)).map(r => ({ r, term: 'even' as const })), ...odd.filter(r => !same(r)).map(r => ({ r, term: 'odd' as const }))],
  }
}

/** Opened under a teacher row: "2025-26 Even · Sem IV · FLAT · A, D, G · 92%"; other subjects in a muted list. */
function PastResults({ sub, rows, terms, onEdit }: {
  sub: AssignBoardSubject
  rows: { pastOdd: PastResultRow[]; pastEven: PastResultRow[] } | undefined
  terms: PastTerms | undefined
  onEdit: () => void
}) {
  const { mine, other } = pastFor(sub, rows)
  const label = ({ r, term }: { r: PastResultRow; term: 'even' | 'odd' }) => {
    const year = term === 'even' ? terms?.pastEven.academicYear : terms?.pastOdd.academicYear
    return `${year ?? r.academicYear} ${term === 'even' ? 'Even' : 'Odd'} · Sem ${r.semester}`
  }
  const short = (r: PastResultRow) => r.shortName || r.subjectCode || r.subjectName
  const line = ({ r, term }: { r: PastResultRow; term: 'even' | 'odd' }, muted: boolean) => (
    <div key={`${term}-${r.id}`} className={`contents ${muted ? 'text-slate-400' : 'text-slate-700'}`}>
      <span className={muted ? '' : 'text-slate-500'}>{label({ r, term })}</span>
      <span className="truncate" title={r.subjectName}><b className={muted ? 'font-600' : 'font-700'}>{short(r)}</b>{muted && r.subjectCode ? <span className="ml-1">{r.subjectName}</span> : null}</span>
      <span className="truncate">{r.sections.length ? `Sec ${r.sections.join(', ')}` : 'sections not given'}</span>
      <b className={`text-right tabular-nums ${muted ? 'font-600' : pctClass(r.passPercent)}`}>{r.passPercent}%</b>
    </div>
  )
  return (
    <div className="max-w-full overflow-x-auto">
      <div className="grid grid-cols-[auto_auto_auto_auto] gap-x-4 sm:gap-x-6 gap-y-1 items-baseline rounded-lg border border-slate-200/80 bg-slate-50/80 px-4 py-2.5 text-[0.7857rem] w-full min-w-[400px] sm:w-fit sm:min-w-[420px] sm:max-w-full">
        {mine.length === 0 && other.length === 0 && <p className="col-span-4 text-slate-400">No past results entered for the last two semesters.</p>}
        {mine.length === 0 && other.length > 0 && <p className="col-span-4 text-slate-500">Did not take {sub.code} in the last two semesters.</p>}
        {mine.map(x => line(x, false))}
        {other.length > 0 && <p className="col-span-4 pt-1 text-[0.7143rem] font-700 uppercase tracking-wider text-slate-400">Other subjects</p>}
        {other.map(x => line(x, true))}
        <button onClick={onEdit} className="col-span-4 justify-self-start pt-1 text-[0.7857rem] font-600 text-[color:var(--c-700)] hover:underline">Edit past results</button>
      </div>
    </div>
  )
}

interface SearchableFacultyOption {
  facultyId: string
  name: string
  subText?: string
}

function SearchableFacultySelect({
  value,
  onChange,
  options,
  placeholder = 'None (Single Teacher)',
  allowNone = true,
  className = '',
}: {
  value: string
  onChange: (val: string) => void
  options: SearchableFacultyOption[]
  placeholder?: string
  allowNone?: boolean
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [pos, setPos] = useState<{ top: number; left: number; width: number; openUp: boolean }>({ top: 0, left: 0, width: 260, openUp: false })
  const buttonRef = useRef<HTMLButtonElement>(null)
  const dropdownRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const updatePosition = () => {
    if (!buttonRef.current) return
    const rect = buttonRef.current.getBoundingClientRect()
    const spaceBelow = window.innerHeight - rect.bottom
    const openUp = spaceBelow < 260 && rect.top > spaceBelow
    setPos({
      top: openUp ? rect.top - 6 : rect.bottom + 6,
      left: Math.max(10, Math.min(rect.left, window.innerWidth - Math.max(rect.width, 280) - 10)),
      width: Math.max(rect.width, 280),
      openUp,
    })
  }

  useEffect(() => {
    if (!open) return
    updatePosition()

    function handleScrollOrResize() {
      updatePosition()
    }

    function handleClickOutside(e: MouseEvent) {
      const target = e.target as Node
      if (
        buttonRef.current && !buttonRef.current.contains(target) &&
        dropdownRef.current && !dropdownRef.current.contains(target)
      ) {
        setOpen(false)
      }
    }

    window.addEventListener('scroll', handleScrollOrResize, true)
    window.addEventListener('resize', handleScrollOrResize)
    document.addEventListener('mousedown', handleClickOutside)
    return () => {
      window.removeEventListener('scroll', handleScrollOrResize, true)
      window.removeEventListener('resize', handleScrollOrResize)
      document.removeEventListener('mousedown', handleClickOutside)
    }
  }, [open])

  useEffect(() => {
    if (open) {
      setSearch('')
      setTimeout(() => inputRef.current?.focus(), 50)
    }
  }, [open])

  const selectedOption = options.find(o => o.facultyId === value)

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return options
    return options.filter(o => o.name.toLowerCase().includes(q) || (o.subText && o.subText.toLowerCase().includes(q)))
  }, [options, search])

  return (
    <div className={`relative ${className}`}>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen(prev => !prev)}
        className="w-full h-8 px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-600 text-slate-800 flex items-center justify-between gap-1.5 focus:outline-none focus:ring-1 focus:ring-[color:var(--c-600)] shadow-2xs hover:border-slate-300 transition text-left"
      >
        <span className="truncate">
          {selectedOption ? (
            <>
              <span className="text-slate-900 font-700">{prettyName(selectedOption.name)}</span>
              {selectedOption.subText && (
                <span className="ml-1 text-[0.7rem] text-slate-500 font-500">{selectedOption.subText}</span>
              )}
            </>
          ) : (
            <span className="text-slate-400 font-500">{placeholder}</span>
          )}
        </span>
        <ChevronDown className={`w-3.5 h-3.5 text-slate-400 flex-shrink-0 transition-transform duration-150 ${open ? 'rotate-180 text-[color:var(--c-600)]' : ''}`} />
      </button>

      {open && createPortal(
        <div
          ref={dropdownRef}
          style={{
            position: 'fixed',
            top: pos.top,
            left: pos.left,
            width: pos.width,
            transform: pos.openUp ? 'translateY(-100%)' : 'none',
            zIndex: 99999,
          }}
          className="rounded-xl border border-slate-200 bg-white shadow-2xl p-2 animate-in fade-in zoom-in-95 duration-100 ring-1 ring-slate-900/10"
        >
          {/* Search box inside dropdown */}
          <div className="relative mb-1.5">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400 pointer-events-none" />
            <input
              ref={inputRef}
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search faculty..."
              className="w-full h-7.5 pl-8 pr-6 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-[color:var(--c-600)] focus:bg-white"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-600 rounded"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          {/* List of choices */}
          <div className="max-h-60 overflow-y-auto space-y-0.5 scrollbar-thin">
            {allowNone && (
              <button
                type="button"
                onClick={() => {
                  onChange('')
                  setOpen(false)
                }}
                className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-600 transition flex items-center justify-between ${!value ? 'bg-[color:var(--c-50)] text-[color:var(--c-700)] font-700' : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'
                  }`}
              >
                <span>{placeholder}</span>
                {!value && <span className="text-[0.65rem] text-[color:var(--c-600)] font-700">Selected</span>}
              </button>
            )}

            {filtered.map(opt => {
              const isSelected = opt.facultyId === value
              return (
                <button
                  key={opt.facultyId}
                  type="button"
                  onClick={() => {
                    onChange(opt.facultyId)
                    setOpen(false)
                  }}
                  className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs transition flex items-center justify-between ${isSelected
                    ? 'bg-[color:var(--c-50)] text-[color:var(--c-700)] font-700'
                    : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                >
                  <span className="truncate">
                    <span className="font-600 text-slate-800">{prettyName(opt.name)}</span>
                    {opt.subText && (
                      <span className="ml-1.5 text-[0.7rem] text-slate-500 font-500">{opt.subText}</span>
                    )}
                  </span>
                  {isSelected && <span className="text-[0.65rem] text-[color:var(--c-600)] font-700 flex-shrink-0 ml-1">Selected</span>}
                </button>
              )
            })}

            {filtered.length === 0 && (
              <div className="px-2 py-4 text-center text-xs text-slate-400">
                No faculty matching "{search}"
              </div>
            )}
          </div>
        </div>,
        document.body
      )}
    </div>
  )
}

function SectionConfigBox({
  sec,
  sub,
  semester,
  board,
  say,
  onClose,
  onChanged,
}: {
  sec: AssignBoardSubject['sections'][number]
  sub: AssignBoardSubject
  semester: string
  board: AssignBoard
  say: (ok: boolean, text: string) => void
  onClose: () => void
  onChanged: () => void
}) {
  const [primaryId, setPrimaryId] = useState(sec.theoryFacultyId || sec.facultyId || '')
  const initialPartner = (sec.labFacultyIds || []).find(id => id !== primaryId) || ''
  const [partnerId, setPartnerId] = useState(initialPartner)
  const initialComponent = useMemo(() => {
    if (sub.perSection.theory === 0 && sub.perSection.lab > 0) return 'LAB'
    if (sub.perSection.theory > 0 && sub.perSection.lab === 0) return 'THEORY'
    if (sec.theoryFacultyId && !sec.labFacultyIds?.includes(sec.theoryFacultyId)) return 'THEORY'
    if (!sec.theoryFacultyId && (sec.labFacultyIds?.length ?? 0) > 0) return 'LAB'
    return 'ALL'
  }, [sub, sec])
  const [component, setComponent] = useState<'ALL' | 'THEORY' | 'LAB'>(initialComponent)
  const [batch, setBatch] = useState<string | null>(sec.batches?.[0] || null)
  const [busy, setBusy] = useState(false)

  const subjectTeachers = useMemo(() => board.teachers.filter(t => !isLabInstructor(t.designation)), [board.teachers])

  async function handleSave() {
    if (!primaryId) {
      say(false, 'Please select a primary faculty for this section.')
      return
    }
    setBusy(true)
    try {
      await api.facultyAllocation.assignSectionFaculty({
        semester,
        subjectId: sub.subjectId,
        sectionId: sec.sectionId,
        primaryFacultyId: primaryId,
        partnerFacultyId: partnerId || null,
        component,
        batch,
      })
      say(true, `Section ${letter(sec.sectionId)} updated (${prettyName(board.teachers.find(t => t.facultyId === primaryId)?.name ?? primaryId)}${partnerId ? ` + Co-Teacher ${prettyName(board.teachers.find(t => t.facultyId === partnerId)?.name ?? partnerId)}` : ''}).`)
      window.dispatchEvent(new CustomEvent('scedular:db-changed', { detail: { type: 'assignment-assigned' } }))
      onChanged()
      onClose()
    } catch (e) {
      say(false, toUserMessage(e, 'Could not update section.'))
    } finally {
      setBusy(false)
    }
  }

  async function handleRemove() {
    if (!sec.facultyId && (!sec.labFacultyIds || sec.labFacultyIds.length === 0)) {
      onClose()
      return
    }
    setBusy(true)
    try {
      const allFids = [...new Set([sec.facultyId, ...(sec.labFacultyIds || [])].filter(Boolean))] as string[]
      for (const fid of allFids) {
        await api.facultyAllocation.unassignSections({ subjectId: sub.subjectId, facultyId: fid, sectionIds: [sec.sectionId] })
      }
      say(true, `Removed teachers from Section ${letter(sec.sectionId)}.`)
      window.dispatchEvent(new CustomEvent('scedular:db-changed', { detail: { type: 'assignment-removed' } }))
      onChanged()
      onClose()
    } catch (e) {
      say(false, toUserMessage(e, 'Could not remove teachers from section.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-2.5 p-4 bg-slate-50/90 border border-slate-200/90 rounded-xl space-y-3.5 shadow-xs animate-in fade-in">
      <div className="flex items-center justify-between pb-2 border-b border-slate-200">
        <div className="flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-[color:var(--c-600)]" />
          <h4 className="text-xs font-700 tracking-wide text-slate-800">
            Configure Section {letter(sec.sectionId)} · {sec.sectionName}
          </h4>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-200/50 transition"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {/* Primary Faculty */}
        <div className="space-y-1">
          <label className="text-[0.68rem] font-700 uppercase tracking-wider text-slate-500">
            Primary Faculty
          </label>
          <SearchableFacultySelect
            value={primaryId}
            onChange={setPrimaryId}
            placeholder="Select Faculty"
            allowNone={false}
            options={subjectTeachers.map(t => ({
              facultyId: t.facultyId,
              name: t.name,
              subText: `(${t.load}/${t.max})`,
            }))}
          />
        </div>

        {/* 2nd Teacher / Co-Faculty */}
        <div className="space-y-1">
          <label className="text-[0.68rem] font-700 uppercase tracking-wider text-slate-500">
            Co-Faculty (Lab)
          </label>
          <SearchableFacultySelect
            value={partnerId}
            onChange={setPartnerId}
            placeholder="None (Single Teacher)"
            allowNone={true}
            options={board.teachers
              .filter(t => t.facultyId !== primaryId)
              .map(t => ({
                facultyId: t.facultyId,
                name: t.name,
                subText: isLabInstructor(t.designation) ? '(AP LI)' : `(${t.load}/${t.max})`,
              }))}
          />
        </div>

        {/* Component */}
        <div className="space-y-1">
          <label className="text-[0.68rem] font-700 uppercase tracking-wider text-slate-500">
            Component
          </label>
          <select
            value={component}
            onChange={e => setComponent(e.target.value as any)}
            className="w-full h-8 px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-600 text-slate-800 focus:outline-none focus:ring-1 focus:ring-[color:var(--c-600)] shadow-xs"
          >
            {sub.perSection.theory > 0 && sub.perSection.lab > 0 && <option value="ALL">Theory + Lab</option>}
            {sub.perSection.theory > 0 && <option value="THEORY">Theory Only</option>}
            {sub.perSection.lab > 0 && <option value="LAB">Lab Only</option>}
          </select>
        </div>

        {/* Batch */}
        <div className="space-y-1">
          <label className="text-[0.68rem] font-700 uppercase tracking-wider text-slate-500">
            Batch Split
          </label>
          <select
            value={batch || ''}
            onChange={e => setBatch(e.target.value || null)}
            className="w-full h-8 px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-600 text-slate-800 focus:outline-none focus:ring-1 focus:ring-[color:var(--c-600)] shadow-xs"
          >
            <option value="">Whole Section</option>
            <option value="B1">Batch 1 (B1)</option>
            <option value="B2">Batch 2 (B2)</option>
          </select>
        </div>
      </div>

      <div className="flex items-center justify-between pt-2 border-t border-slate-200">
        <button
          type="button"
          disabled={busy}
          onClick={handleRemove}
          className="text-xs font-600 text-rose-600 hover:text-rose-700 hover:underline transition disabled:opacity-40"
        >
          Remove from Section {letter(sec.sectionId)}
        </button>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 text-xs font-600 text-slate-600 hover:bg-slate-200/50 rounded-lg transition"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || !primaryId}
            onClick={handleSave}
            className="px-4 py-1.5 bg-[color:var(--c-600)] text-white text-xs font-700 rounded-lg hover:bg-[color:var(--c-650)] transition disabled:opacity-40 shadow-xs"
          >
            {busy ? 'Saving…' : `Save Section ${letter(sec.sectionId)}`}
          </button>
        </div>
      </div>
    </div>
  )
}

function Detail({ sub, board, semester, onChanged, say, past, onPastChanged }: {
  sub: AssignBoardSubject; board: AssignBoard; semester: string
  onChanged: () => void; say: (ok: boolean, text: string) => void
  past: PastData | null; onPastChanged: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [q, setQ] = useState('')
  const [showAll, setShowAll] = useState(false)
  const [pastOpen, setPastOpen] = useState<string | null>(null)
  const [editPast, setEditPast] = useState<{ id: string; name: string } | null>(null)
  const [editing, setEditing] = useState<string | null>(null)   // teacher whose sections are being chosen
  const [picked, setPicked] = useState<string[]>([])
  const [moving, setMoving] = useState<string | null>(null)
  const [assignComponent, setAssignComponent] = useState<'ALL' | 'THEORY' | 'LAB'>('ALL')
  const [partnerFacultyId, setPartnerFacultyId] = useState<string>('')
  const [partnerSectionIds, setPartnerSectionIds] = useState<string[]>([])
  const [inspectingSec, setInspectingSec] = useState<AssignBoardSubject['sections'][number] | null>(null)
  const [batchSplit, setBatchSplit] = useState<string | null>(null)

  const per = sub.perSection.theory + sub.perSection.lab
  const guide = sub.deliveryType === 'PROJECT'   // Project Work: a guide per section, no periods in the grid
  const remaining = sub.sectionCount - sub.assignedCount
  const openSecs = sub.sections.filter(s => !s.facultyId)
  const covered = sub.assignedCount

  // Subject allocation: lab instructors (AP LI etc.) are not candidates, but if one is already assigned they stay visible so the HOD can remove them.
  const subjectTeachers = useMemo(() => board.teachers.filter(t => !isLabInstructor(t.designation)), [board.teachers])
  // the table: those who hold sections here or chose the subject first (by their rank), then free teachers, then the rest
  // by room left; A→Z inside. By default only the relevant ones (chose it / hold it / free / room left).
  const rows = useMemo(() => {
    const term = q.trim().toLowerCase()
    const holding = new Map(sub.teachers.map(h => [h.facultyId, h]))
    const all: Row[] = board.teachers
      .filter(t => !isLabInstructor(t.designation) || holding.has(t.facultyId))
      .map(t => {
        const pref = t.prefs.find(p => p.subjectId === sub.subjectId)
        const h = holding.get(t.facultyId)
        return { t, holding: h, pref, group: h || pref ? 0 : t.free ? 1 : 2 }
      })
    return all
      .filter(r => {
        if (!r.holding && isLabInstructor(r.t.designation)) return false
        if (term) return r.t.name.toLowerCase().includes(term) || (r.t.designation ?? '').toLowerCase().includes(term)
        if (r.holding) return true
        return showAll || r.group < 2 || (freeOf(r.t) >= per)
      })
      .sort((a, b) => a.group - b.group
        || (a.group === 0 ? (Number(!a.holding) - Number(!b.holding)) || ((a.pref?.rank ?? 99) - (b.pref?.rank ?? 99)) : 0)
        || (a.group === 2 ? freeOf(b.t) - freeOf(a.t) : 0)
        || compareNames(a.t.name, b.t.name))
  }, [board, sub, q, showAll, per])
  const hidden = board.teachers.length - rows.length

  async function assign(t: BoardTeacher, sectionIds: string[], override = false): Promise<void> {
    setBusy(true)
    try {
      const effectivePartnerSections = partnerSectionIds.length > 0 ? partnerSectionIds : sectionIds
      const r = await api.facultyAllocation.assignSections({
        semester,
        subjectId: sub.subjectId,
        facultyId: t.facultyId,
        partnerFacultyId: partnerFacultyId || undefined,
        partnerSectionIds: partnerFacultyId ? effectivePartnerSections : undefined,
        component: assignComponent,
        batch: batchSplit,
        sectionIds,
        override,
      })
      say(true, `${prettyName(t.name)} · ${sub.code} section${r.assignedSectionIds.length === 1 ? '' : 's'} ${r.assignedSectionIds.map(letter).join(', ')} assigned (${assignComponent === 'ALL' ? 'Theory + Lab' : assignComponent}${batchSplit ? ` Batch ${batchSplit}` : ''}${partnerFacultyId ? ` + Co-Teacher on [${effectivePartnerSections.map(letter).join(', ')}]` : ''}).`)
      setEditing(null); setPicked([]); setPartnerFacultyId(''); setPartnerSectionIds([]); setBatchSplit(null); setAssignComponent('ALL')
      window.dispatchEvent(new CustomEvent('scedular:db-changed', { detail: { type: 'assignment-assigned' } }))
      onChanged()
    } catch (e) {
      if ((e as { code?: string })?.code === 'FACULTY_CAPACITY_EXCEEDED' && window.confirm(`${toUserMessage(e)}\n\nAssign anyway (over a limit)?`)) { setBusy(false); return assign(t, sectionIds, true) }
      say(false, toUserMessage(e, 'We could not assign those sections. Please try again.'))
    } finally { setBusy(false) }
  }
  async function remove(facultyId: string, sectionIds?: string[]) {
    setBusy(true)
    try {
      await api.facultyAllocation.unassignSections({ subjectId: sub.subjectId, facultyId, ...(sectionIds ? { sectionIds } : {}) })
      window.dispatchEvent(new CustomEvent('scedular:db-changed', { detail: { type: 'assignment-removed' } }))
      onChanged()
    }
    catch (e) { say(false, toUserMessage(e, 'We could not remove that assignment. Please try again.')) }
    finally { setBusy(false) }
  }
  async function move(fromId: string, toId: string, toName: string, override = false): Promise<void> {
    setBusy(true)
    try {
      const r = await api.facultyAllocation.reassign({ subjectId: sub.subjectId, fromFacultyId: fromId, toFacultyId: toId, override })
      say(true, `Moved ${sub.code} to ${prettyName(toName)} (+${r.movedPeriods} periods, load ${r.newLoad}/${r.max}).`)
      setMoving(null); setEditing(null)
      window.dispatchEvent(new CustomEvent('scedular:db-changed', { detail: { type: 'assignment-moved' } }))
      onChanged()
    } catch (e) {
      if ((e as { code?: string })?.code === 'FACULTY_CAPACITY_EXCEEDED' && window.confirm(`${toUserMessage(e)}\n\nMove anyway?`)) { setBusy(false); return move(fromId, toId, toName, true) }
      say(false, toUserMessage(e, 'We could not change the teacher. Please try again.'))
    } finally { setBusy(false) }
  }

  const startEdit = (id: string) => {
    if (editing === id) { setEditing(null); setPicked([]); return }
    setEditing(id); setMoving(null)
    const mySecs = sub.sections.filter(s => s.facultyId === id)
    const hasTheory = sub.perSection.theory > 0
    const hasLab = sub.perSection.lab > 0

    if (openSecs.length) {
      if (!hasTheory && hasLab) setAssignComponent('LAB')
      else if (hasTheory && !hasLab) setAssignComponent('THEORY')
      else setAssignComponent('ALL')
      setBatchSplit(null)
      setPartnerFacultyId('')
      setPartnerSectionIds([])
      setPicked([openSecs[0].sectionId])
    } else if (mySecs.length) {
      const sec = mySecs[0]
      if (!hasTheory && hasLab) {
        setAssignComponent('LAB')
      } else if (hasTheory && !hasLab) {
        setAssignComponent('THEORY')
      } else {
        if (sec.theoryFacultyId && !sec.labFacultyIds?.includes(id)) {
          setAssignComponent('THEORY')
        } else if (!sec.theoryFacultyId && sec.labFacultyIds?.includes(id)) {
          setAssignComponent('LAB')
        } else {
          setAssignComponent('ALL')
        }
      }
      setBatchSplit((sec.batches?.[0] as 'B1' | 'B2' | null) || null)
      const partner = (sec.labFacultyIds || []).find(fid => fid !== id) || ''
      setPartnerFacultyId(partner)
      setPartnerSectionIds(partner ? [sec.sectionId] : [])
      setPicked([sec.sectionId])
    } else {
      if (!hasTheory && hasLab) setAssignComponent('LAB')
      else if (hasTheory && !hasLab) setAssignComponent('THEORY')
      else setAssignComponent('ALL')
      setBatchSplit(null)
      setPartnerFacultyId('')
      setPartnerSectionIds([])
      setPicked([])
    }
  }
  const periodsOf = (ids: string[]) => sub.sections.filter(s => ids.includes(s.sectionId)).reduce((n, s) => {
    const th = (assignComponent === 'ALL' || assignComponent === 'THEORY') ? s.theoryPeriods : 0
    let lb = (assignComponent === 'ALL' || assignComponent === 'LAB') ? s.labPeriods : 0
    const isPairedLab = (board as any).labPairs?.some((p: any) => p.subjectIds?.includes(sub.subjectId))
    if (isPairedLab && lb > 0 && !batchSplit) {
      lb = lb * 2
    }
    return n + th + lb
  }, 0)
  const byOrder = (ids: string[]) => sub.sections.map(s => s.sectionId).filter(id => ids.includes(id))

  /** the section editor under a teacher row: letter toggles, "first N open", load preview, confirm */
  const editor = (r: Row) => {
    const t = r.t
    const selectable = sub.sections.filter(s => !s.facultyId || (s.facultyId === t.facultyId && !s.complete))
    const n = picked.length, add = periodsOf(picked), after = t.load + add
    const weeklyAfter = (t.totalLoad ?? t.load) + add
    const overSemester = after > t.max
    const overWeekly = weeklyAfter > (t.weeklyMax ?? Number.POSITIVE_INFINITY)
    const over = overSemester || overWeekly
    return (
      <div className="rounded-xl border border-slate-200/90 bg-white/90 shadow-sm p-4 space-y-4 max-w-4xl">
        {/* Header & Section Selector */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-[color:var(--c-600)]" />
              <p className="text-xs font-700 tracking-wide text-slate-800">
                Assign Sections of <span className="font-800 text-[color:var(--c-700)]">{sub.code}</span> to {prettyName(t.name)}
              </p>
            </div>
            {/* Quick Pick Control */}
            <div className="flex items-center gap-2 text-xs text-slate-500 bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200/80">
              <span className="font-600">Select first</span>
              <div className="flex items-center h-6 border border-slate-200 rounded-md overflow-hidden bg-white shadow-2xs">
                <button
                  disabled={n <= 0}
                  onClick={() => setPicked(selectable.slice(0, Math.max(0, n - 1)).map(s => s.sectionId))}
                  className="w-6 h-full hover:bg-slate-100 disabled:opacity-30 font-700 text-slate-600 text-xs flex items-center justify-center transition"
                >
                  −
                </button>
                <span className="w-6 text-center font-700 text-xs tabular-nums text-slate-800">{n}</span>
                <button
                  disabled={n >= selectable.length}
                  onClick={() => setPicked(selectable.slice(0, n + 1).map(s => s.sectionId))}
                  className="w-6 h-full hover:bg-slate-100 disabled:opacity-30 font-700 text-slate-600 text-xs flex items-center justify-center transition"
                >
                  +
                </button>
              </div>
              <span className="font-600">open sections</span>
            </div>
          </div>

          {/* Section Badges */}
          <div className="flex flex-wrap gap-1.5 pt-1">
            {sub.sections.map(sec => {
              const mine = sec.facultyId === t.facultyId && sec.complete
              const other = !!sec.facultyId && sec.facultyId !== t.facultyId
              const on = picked.includes(sec.sectionId)
              const isConfiguring = inspectingSec?.sectionId === sec.sectionId

              if (mine) {
                return (
                  <span
                    key={sec.sectionId}
                    title={`${sec.sectionName} · assigned to ${prettyName(t.name)}. Click to configure options or remove.`}
                    className={`inline-flex items-center h-8 pl-2.5 pr-1.5 rounded-lg text-xs font-700 transition shadow-2xs ${on
                      ? 'bg-[color:var(--c-600)] text-white ring-2 ring-amber-400 ring-offset-1'
                      : isConfiguring
                        ? 'bg-amber-500 text-white ring-2 ring-amber-400'
                        : 'bg-[color:var(--c-600)] text-white hover:bg-[color:var(--c-650)]'
                      }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (on) {
                          setPicked(p => {
                            const next = p.filter(x => x !== sec.sectionId)
                            if (next.length === 1) {
                              const remainingSec = sub.sections.find(s => s.sectionId === next[0])
                              if (remainingSec) {
                                const partner = (remainingSec.labFacultyIds || []).find(id => id !== t.facultyId) || ''
                                setPartnerFacultyId(partner)
                                setPartnerSectionIds(partner ? [remainingSec.sectionId] : [])
                              }
                            } else if (next.length === 0) {
                              setPartnerFacultyId('')
                              setPartnerSectionIds([])
                            }
                            return next
                          })
                        } else {
                          const hasTheory = sub.perSection.theory > 0
                          const hasLab = sub.perSection.lab > 0
                          if (!hasTheory && hasLab) {
                            setAssignComponent('LAB')
                          } else if (hasTheory && !hasLab) {
                            setAssignComponent('THEORY')
                          } else {
                            if (sec.theoryFacultyId && !sec.labFacultyIds?.includes(t.facultyId)) {
                              setAssignComponent('THEORY')
                            } else if (!sec.theoryFacultyId && sec.labFacultyIds?.includes(t.facultyId)) {
                              setAssignComponent('LAB')
                            } else {
                              setAssignComponent('ALL')
                            }
                          }
                          setBatchSplit((sec.batches?.[0] as 'B1' | 'B2' | null) || null)
                          const partner = (sec.labFacultyIds || []).find(id => id !== t.facultyId) || ''
                          setPartnerFacultyId(partner)
                          if (partner) setPartnerSectionIds([sec.sectionId])
                          setPicked(p => byOrder([...p, sec.sectionId]))
                        }
                      }}
                      className="font-700 flex items-center gap-1 hover:underline"
                    >
                      <span>{letter(sec.sectionId)}</span>
                      {sec.labFacultyNames && sec.labFacultyNames.length > 1 && (
                        <span className="text-[0.6rem] bg-white/20 px-1 py-0.5 rounded font-600 tracking-wider">
                          +CO
                        </span>
                      )}
                    </button>
                    <button
                      disabled={busy}
                      onClick={() => remove(t.facultyId, [sec.sectionId])}
                      title={`Remove section ${letter(sec.sectionId)} from ${prettyName(t.name)}`}
                      className="ml-1.5 p-0.5 rounded hover:bg-white/25 disabled:opacity-40 transition"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </span>
                )
              }

              return (
                <button
                  key={sec.sectionId}
                  disabled={other || busy}
                  title={other ? `Held by ${prettyName(sec.facultyName ?? '')}` : `${sec.sectionName} · ${on ? 'Selected' : 'Click to select'}`}
                  onClick={() => setPicked(p => (on ? p.filter(x => x !== sec.sectionId) : byOrder([...p, sec.sectionId])))}
                  className={`h-8 min-w-8 px-2.5 rounded-lg text-xs font-700 border transition shadow-2xs ${other
                    ? 'bg-slate-100/80 border-slate-200 text-slate-400 line-through cursor-not-allowed'
                    : on
                      ? 'bg-amber-50 border-amber-500 text-amber-900 ring-2 ring-amber-400/40'
                      : 'bg-white border-slate-200 text-slate-700 hover:border-[color:var(--c-600)] hover:text-[color:var(--c-600)]'
                    }`}
                >
                  {letter(sec.sectionId)}
                </button>
              )
            })}
          </div>

          {/* Minimal Legend */}
          <div className="flex items-center gap-4 text-[0.7rem] text-slate-400 pt-0.5">
            <span className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded bg-[color:var(--c-600)]" />
              Assigned (click to edit co-faculty)
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded bg-amber-400" />
              Selected
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded bg-slate-300" />
              Held by another
            </span>
          </div>
        </div>

        {/* Section Config Box (if editing single section) */}
        {inspectingSec && inspectingSec.facultyId === t.facultyId && (
          <SectionConfigBox
            sec={inspectingSec}
            sub={sub}
            semester={semester}
            board={board}
            say={say}
            onClose={() => setInspectingSec(null)}
            onChanged={onChanged}
          />
        )}

        {/* Allocation Options Bar */}
        <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 space-y-3">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {/* Component */}
            {sub.perSection.theory > 0 && sub.perSection.lab > 0 ? (
              <div className="space-y-1">
                <label className="text-[0.68rem] font-700 uppercase tracking-wider text-slate-500 block">
                  Component to Assign
                </label>
                <div className="inline-flex rounded-lg border border-slate-200 p-0.5 bg-white text-xs w-full shadow-2xs">
                  <button
                    type="button"
                    onClick={() => setAssignComponent('ALL')}
                    className={`flex-1 py-1 rounded-md text-center font-600 transition ${assignComponent === 'ALL'
                      ? 'bg-[color:var(--c-600)] text-white shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                      }`}
                  >
                    Theory + Lab
                  </button>
                  <button
                    type="button"
                    onClick={() => setAssignComponent('THEORY')}
                    className={`flex-1 py-1 rounded-md text-center font-600 transition ${assignComponent === 'THEORY'
                      ? 'bg-[color:var(--c-600)] text-white shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                      }`}
                  >
                    Theory Only
                  </button>
                  <button
                    type="button"
                    onClick={() => setAssignComponent('LAB')}
                    className={`flex-1 py-1 rounded-md text-center font-600 transition ${assignComponent === 'LAB'
                      ? 'bg-[color:var(--c-600)] text-white shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                      }`}
                  >
                    Lab Only
                  </button>
                </div>
              </div>
            ) : sub.perSection.theory === 0 && sub.perSection.lab > 0 ? (
              <div className="space-y-1">
                <label className="text-[0.68rem] font-700 uppercase tracking-wider text-slate-500 block">
                  Component to Assign
                </label>
                <div className="inline-flex items-center h-[30px] px-3 rounded-lg border border-purple-200 bg-purple-50 text-xs font-700 text-purple-700 shadow-2xs">
                  Lab Only ({sub.perSection.lab}L)
                </div>
              </div>
            ) : (
              <div className="space-y-1">
                <label className="text-[0.68rem] font-700 uppercase tracking-wider text-slate-500 block">
                  Component to Assign
                </label>
                <div className="inline-flex items-center h-[30px] px-3 rounded-lg border border-slate-200 bg-white text-xs font-700 text-slate-700 shadow-2xs">
                  Theory Only ({sub.perSection.theory}T)
                </div>
              </div>
            )}

            {/* Batch Allocation */}
            {sub.perSection.lab > 0 && (
              <div className="space-y-1">
                <label className="text-[0.68rem] font-700 uppercase tracking-wider text-slate-500 block">
                  Batch Allocation
                </label>
                <div className="inline-flex rounded-lg border border-slate-200 p-0.5 bg-white text-xs w-full shadow-2xs">
                  <button
                    type="button"
                    onClick={() => setBatchSplit(null)}
                    className={`flex-1 py-1 rounded-md text-center font-600 transition ${batchSplit === null
                      ? 'bg-[color:var(--c-600)] text-white shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                      }`}
                  >
                    Whole Section
                  </button>
                  <button
                    type="button"
                    onClick={() => setBatchSplit('B1')}
                    className={`flex-1 py-1 rounded-md text-center font-600 transition ${batchSplit === 'B1'
                      ? 'bg-[color:var(--c-600)] text-white shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                      }`}
                  >
                    Batch 1 (B1)
                  </button>
                  <button
                    type="button"
                    onClick={() => setBatchSplit('B2')}
                    className={`flex-1 py-1 rounded-md text-center font-600 transition ${batchSplit === 'B2'
                      ? 'bg-[color:var(--c-600)] text-white shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                      }`}
                  >
                    Batch 2 (B2)
                  </button>
                </div>
              </div>
            )}

            {/* Co-Faculty / 2nd Teacher */}
            {sub.perSection.lab > 0 && (
              <div className="space-y-1">
                <label className="text-[0.68rem] font-700 uppercase tracking-wider text-slate-500 block">
                  Co-Faculty for Lab (Optional)
                </label>
                <SearchableFacultySelect
                  value={partnerFacultyId}
                  onChange={val => {
                    setPartnerFacultyId(val)
                    if (val && partnerSectionIds.length === 0) setPartnerSectionIds([...picked])
                  }}
                  placeholder="None (Single Teacher)"
                  allowNone={true}
                  options={(() => {
                    const list = [...subjectTeachers.filter(st => st.facultyId !== t.facultyId)]
                    if (partnerFacultyId && !list.some(st => st.facultyId === partnerFacultyId)) {
                      const extra = board.teachers.find(bt => bt.facultyId === partnerFacultyId)
                      if (extra) list.push(extra)
                    }
                    return list.map(st => ({
                      facultyId: st.facultyId,
                      name: st.name,
                      subText: `(${st.load}/${st.max} periods)`,
                    }))
                  })()}
                />

                {/* Multi-section selective co-faculty pills */}
                {partnerFacultyId && picked.length > 1 && (
                  <div className="mt-2 p-2 bg-white rounded-lg border border-slate-200 shadow-2xs space-y-1">
                    <p className="text-[0.62rem] font-700 uppercase tracking-wider text-slate-500">
                      Apply co-faculty to sections:
                    </p>
                    <div className="flex flex-wrap gap-1">
                      {picked.map(sid => {
                        const activeList = partnerSectionIds.length === 0 ? picked : partnerSectionIds
                        const on = activeList.includes(sid)
                        return (
                          <button
                            key={sid}
                            type="button"
                            onClick={() => {
                              const cur = partnerSectionIds.length === 0 ? [...picked] : partnerSectionIds
                              setPartnerSectionIds(on ? cur.filter(x => x !== sid) : [...cur, sid])
                            }}
                            className={`px-2 py-0.5 rounded-md text-[0.68rem] font-700 border transition ${on
                              ? 'bg-[color:var(--c-600)] text-white border-[color:var(--c-600)] shadow-2xs'
                              : 'bg-slate-50 text-slate-500 border-slate-200 hover:bg-slate-100'
                              }`}
                          >
                            Sec {letter(sid)} {on ? '✓' : ''}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Action Footer */}
        <div className="flex items-center justify-between gap-3 flex-wrap pt-2 border-t border-slate-200/80">
          <div className="text-xs text-slate-600">
            {n === 0 ? (
              <span className="text-slate-400">Click section letters above to select.</span>
            ) : guide ? (
              <span>
                <b>{n}</b> section{n === 1 ? '' : 's'} · Project Guide (no timetable periods) · Load: {t.load} → <b>{after}</b>/{t.max}
              </span>
            ) : (
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-600 text-slate-700">
                  <b>{n}</b> section{n === 1 ? '' : 's'} selected (<b>+{add}</b> periods)
                </span>
                <span className="text-slate-300">·</span>
                <span>
                  Load: {t.load} → <b className={overSemester ? 'text-rose-600' : 'text-slate-900'}>{after}</b>/{t.max}
                  {t.weeklyMax != null && <> (Weekly: {t.totalLoad ?? t.load} → <b className={overWeekly ? 'text-rose-600' : 'text-slate-900'}>{weeklyAfter}</b>/{t.weeklyMax})</>}
                </span>
                {over && (
                  <span className="text-rose-600 font-700 text-[0.7rem] bg-rose-50 px-1.5 py-0.5 rounded border border-rose-200">
                    Over limit
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            {r.holding && (
              <>
                <button
                  disabled={busy}
                  onClick={() => setMoving(moving === t.facultyId ? null : t.facultyId)}
                  className="px-2.5 py-1 text-xs font-600 text-[color:var(--c-700)] hover:bg-slate-100 rounded-lg transition"
                >
                  {moving === t.facultyId ? 'Cancel move' : 'Move all to…'}
                </button>
                <button
                  disabled={busy}
                  onClick={() => remove(t.facultyId)}
                  className="px-2.5 py-1 text-xs font-600 text-rose-600 hover:bg-rose-50 rounded-lg transition"
                >
                  Remove all
                </button>
              </>
            )}
            <button
              onClick={() => { setEditing(null); setPicked([]) }}
              className="px-3.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-600 text-slate-600 hover:bg-slate-50 transition shadow-2xs"
            >
              Cancel
            </button>
            <button
              disabled={busy || n === 0}
              onClick={() => assign(t, picked)}
              className="px-4 py-1.5 rounded-lg bg-[color:var(--c-600)] text-white text-xs font-700 hover:bg-[color:var(--c-650)] transition disabled:opacity-40 shadow-xs flex items-center gap-1.5"
            >
              {busy
                ? 'Saving…'
                : n === 0
                  ? 'Assign'
                  : picked.every(id => sub.sections.find(s => s.sectionId === id)?.facultyId === t.facultyId)
                    ? `Update ${n} Section${n > 1 ? 's' : ''}`
                    : `Assign ${n} Section${n > 1 ? 's' : ''}`}
            </button>
          </div>
        </div>

        {/* Teacher move drawer */}
        {moving === t.facultyId && r.holding && (
          <div className="pt-2 border-t border-slate-200/80">
            <p className="text-xs font-600 text-slate-600 pb-2">
              Move {prettyName(t.name)}'s {r.holding.sectionIds.length} section{r.holding.sectionIds.length === 1 ? '' : 's'} of {sub.code} ({r.holding.theory + r.holding.lab} periods) to:
            </p>
            <TeacherPicker
              teachers={subjectTeachers}
              subjectId={sub.subjectId}
              semester={semester}
              exclude={new Set([t.facultyId])}
              maxHeight={260}
              action={c => {
                const add = r.holding!.theory + r.holding!.lab
                const after = c.load + add
                const totalAfter = (c.totalLoad ?? c.load) + add
                const over = after > c.max || totalAfter > (c.weeklyMax ?? Number.POSITIVE_INFINITY)
                return (
                  <>
                    <span className={`text-[0.75rem] w-24 text-right tabular-nums ${over ? 'text-rose-700 font-700' : 'text-slate-500'}`}>
                      {c.load} → <b>{after}</b>/{c.max}
                    </span>
                    <button
                      disabled={busy}
                      onClick={() => move(t.facultyId, c.facultyId, c.name)}
                      className="px-3 py-1.5 rounded-md bg-[color:var(--c-600)] text-white text-xs font-700 hover:bg-[color:var(--c-650)] disabled:opacity-40"
                    >
                      Move here
                    </button>
                  </>
                )
              }}
            />
          </div>
        )}
      </div>
    )
  }

  const prefCell = (r: Row) => {
    if (r.pref) {
      const ok = r.pref.status === 'APPROVED'
      return (
        <div>
          <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[0.75rem] font-700 ${ok ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-sky-50 text-sky-700 border border-sky-200'}`}>
            Chose{r.pref.rank ? ` · option ${r.pref.rank}` : ''}
          </span>
          <p className="text-[0.75rem] text-slate-400 mt-0.5">{ok ? 'approved' : 'waiting for approval'}</p>
        </div>
      )
    }
    if (r.t.prefs.length === 0) return <span className="text-sm text-slate-400">No preference</span>
    const sem = r.t.prefs.filter(p => p.semester === semester), shown = sem.length ? sem : r.t.prefs
    return (
      <div className="text-sm leading-snug min-w-0" title={r.t.prefs.map(p => `${p.code} (Sem ${p.semester})`).join(', ')}>
        <p className="text-slate-400">Chose another</p>
        <p className="text-slate-600 truncate max-w-[110px]">{shown[0].code}{shown.length > 1 ? <span className="text-slate-400"> +{shown.length - 1}</span> : null}</p>
      </div>
    )
  }

  const loadCell = (t: BoardTeacher) => {
    const free = freeOf(t)
    const full = free < per
    const total = t.totalLoad ?? t.load
    const elsewhere = Math.max(0, total - t.load)
    const weeklyMax = t.weeklyMax ?? t.max
    const subjects = t.assigned.reduce((n, a) => n + a.sections, 0)
    const cyclePct = Math.min(100, (100 * total) / Math.max(1, weeklyMax))
    const hereShare = cyclePct > 0 ? Math.min(100, (100 * t.load) / Math.max(1, total)) : 0
    const detail = [
      `${t.load} of ${t.max} periods this semester`,
      `${total} of ${weeklyMax} periods in the whole cycle${elsewhere ? ` (${elsewhere} in other semesters)` : ''}`,
      `${free} still free for another section here`,
      ...t.assigned.map(a => `${a.code} ×${a.sections} (Sem ${a.semester}, ${a.periods} periods)`),
    ].join('\n')
    return (
      <div className="w-[150px]">
        <div className="flex items-baseline justify-between text-sm tabular-nums" title={detail}>
          <span className="text-slate-800"><b className="font-700">{t.load}</b><span className="text-slate-400">/{t.max}</span></span>
          <span className={full ? 'text-rose-600 font-600' : 'text-slate-500'} title={detail}>{free} left</span>
        </div>
        <div className="mt-1 h-1 rounded-full bg-slate-200/80 overflow-hidden" title={detail}>
          <div className={`h-full rounded-full ${t.load > t.max || total > weeklyMax ? 'bg-rose-500' : full ? 'bg-amber-500' : 'bg-[color:var(--c-500)]'}`} style={{ width: `${cyclePct}%` }}>
            <div className="h-full bg-[color:var(--c-700)]" style={{ width: `${hereShare}%` }} />
          </div>
        </div>
        <p className="mt-0.5 text-xs text-slate-400 truncate" title={detail}>
          {total}/{weeklyMax} cycle{elsewhere ? ` · ${elsewhere} elsewhere` : ''}
          {t.assigned.length ? (k => ` · ${t.assigned.length} subject${t.assigned.length === 1 ? '' : 's'} · ${k} section${k === 1 ? '' : 's'}`)(subjects) : ''}
        </p>
      </div>
    )
  }

  const pastCell = (r: Row) => {
    const { mine, other } = pastFor(sub, past?.byTeacher[r.t.facultyId])
    const open = pastOpen === r.t.facultyId
    const best = mine[0]?.r
    return (
      <button onClick={() => setPastOpen(open ? null : r.t.facultyId)} aria-expanded={open}
        title="Pass percentage in the last two semesters"
        className={`inline-flex items-center gap-1.5 h-7 px-2 rounded-md border text-[0.7857rem] transition ${open ? 'border-[color:var(--c-600)] bg-[color:var(--c-500)]/6' : 'border-slate-200 hover:border-slate-300 bg-white'}`}>
        {best ? <><b className={`tabular-nums ${pctClass(best.passPercent)}`}>{best.passPercent}%</b><span className="text-slate-400">{best.sections.join(',')}</span></>
          : <span className="text-slate-400">{other.length ? `${other.length} other` : 'None'}</span>}
        <ChevronDown className={`w-3 h-3 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
    )
  }

  const COLS = 6
  return (
    <div className="space-y-3 min-w-0">
      {/* the subject */}
      <div className="bg-white border border-slate-200 rounded-xl px-4 py-3.5">
        <div className="flex items-start gap-4 flex-wrap">
          <div className="min-w-[240px] flex-1">
            <p className="text-sm text-slate-500"><span className="font-mono font-700 text-[color:var(--c-600)]">{sub.code}</span> · Semester {semester} · {sub.year}{isFloating(sub) && <span className="ml-2 font-600 text-slate-400">· assign last</span>}</p>
            <h2 className="font-display font-800 text-lg text-slate-900 leading-snug">{sub.name}</h2>
            {sub.pair ? (
              <div className="mt-1 space-y-0.5">
                {sub.pair.members.map(m => (
                  <p key={m.subjectId} className="text-[0.7857rem] text-slate-500 flex items-center gap-2 flex-wrap">
                    <span><b className="font-700 text-slate-700">{m.short}</b> · {m.code} · {perSectionText({ perSection: { theory: m.theory, lab: m.lab } })} per section</span>
                  </p>
                ))}
                {(sub.pair.onlyA.length > 0 || sub.pair.onlyB.length > 0) && (
                  <p className="text-[0.7857rem] text-amber-700">
                    {[[sub.pair.members[0], sub.pair.onlyA], [sub.pair.members[1], sub.pair.onlyB]].filter(([, l]) => (l as string[]).length).map(([m, l]) => `${(l as string[]).length === 1 ? 'Section' : 'Sections'} ${(l as string[]).map(letter).join(', ')} ${(l as string[]).length === 1 ? 'takes' : 'take'} only ${(m as { short: string }).short}`).join('; ')}: assign {(sub.pair.onlyA.length && sub.pair.onlyB.length) ? 'those subjects' : 'that subject'} on its own.
                  </p>
                )}
              </div>
            ) : null}
            {sub.pairedOnlyHere && <p className="mt-0.5 text-[0.7857rem] text-amber-700">These sections do not take the other subject of {sub.pairedOnlyHere.short}, so this subject is assigned on its own here.</p>}
          </div>
          <dl className="flex flex-wrap gap-5 text-right">
            <div><dt className="text-xs uppercase tracking-wider text-slate-400 font-700">Per section</dt><dd className="text-base font-800 text-slate-800">{perSectionText(sub)}</dd></div>
            <div><dt className="text-xs uppercase tracking-wider text-slate-400 font-700">Covered</dt><dd className={`text-base font-800 ${remaining ? 'text-amber-700' : 'text-emerald-700'}`}>{covered}/{sub.sectionCount}</dd></div>
            <div><dt className="text-xs uppercase tracking-wider text-slate-400 font-700">Teachers</dt><dd className="text-base font-800 text-slate-800">{sub.teachers.length}{sub.teachersWanted ? <span className="text-slate-400 font-600"> / ~{sub.teachersWanted}</span> : null}</dd></div>
          </dl>
        </div>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {sub.sections.map(sec => {
            // a pair section still taught by two teachers (from before the subjects were paired)
            const mixed = (sec as { mixed?: string[] }).mixed
            const hasSplit = !!(sec.theoryFacultyName && sec.labFacultyNames?.length && (sec.theoryFacultyName !== sec.labFacultyNames[0] || sec.labFacultyNames.length > 1))
            const hasCoFaculty = !hasSplit && !!(sec.labFacultyNames && sec.labFacultyNames.length > 1)
            const tooltip = mixed
              ? `${sec.sectionName} · two teachers: ${mixed.map(prettyName).join(' and ')}`
              : hasSplit
                ? `${sec.sectionName} · Theory: ${prettyName(sec.theoryFacultyName ?? '—')} | Lab: ${sec.labFacultyNames?.map(prettyName).join(' + ')}${sec.batches?.length ? ` [Batch: ${sec.batches.join(', ')}]` : ''}`
                : hasCoFaculty
                  ? `${sec.sectionName} · Lab: ${sec.labFacultyNames?.map(prettyName).join(' / ')}${sec.batches?.length ? ` [Batch: ${sec.batches.join(', ')}]` : ''}`
                  : sec.facultyName
                    ? `${sec.sectionName} · ${prettyName(sec.facultyName)}${sec.batches?.length ? ` [Batch: ${sec.batches.join(', ')}]` : ''}${sec.complete ? '' : ' (incomplete)'}`
                    : `${sec.sectionName} · no teacher yet`

            const label = mixed
              ? mixed.map(surname).join(' / ')
              : hasSplit
                ? `T:${surname(sec.theoryFacultyName ?? '')} L:${sec.labFacultyNames?.map(surname).join('/')}`
                : hasCoFaculty
                  ? sec.labFacultyNames!.map(surname).join('/')
                  : sec.facultyName
                    ? `${surname(sec.facultyName)}${sec.batches?.length && sec.batches.length < 2 ? ` (${sec.batches.join('/')})` : ''}`
                    : 'open'

            return (
              <button
                key={sec.sectionId}
                type="button"
                onClick={() => setInspectingSec(inspectingSec?.sectionId === sec.sectionId ? null : sec)}
                title={`${tooltip} — click to configure Section ${letter(sec.sectionId)}`}
                className={`inline-flex items-center h-7 px-2.5 rounded-md text-[0.7857rem] border transition hover:shadow-xs active:scale-95 ${inspectingSec?.sectionId === sec.sectionId
                  ? 'ring-2 ring-[color:var(--c-600)] bg-white border-[color:var(--c-600)] text-[color:var(--c-700)]'
                  : mixed ? 'bg-rose-50 border-rose-300 text-rose-800' : sec.facultyId ? 'bg-slate-50 border-slate-200 text-slate-700 hover:border-slate-400' : 'bg-amber-50 border-amber-400 border-dashed text-amber-800 hover:border-amber-500'
                  }`}
              >
                <b className="font-800">{letter(sec.sectionId)}</b>
                <span className="ml-1.5">{label}</span>
              </button>
            )
          })}
        </div>
        {inspectingSec && (
          <SectionConfigBox
            key={inspectingSec.sectionId}
            sec={inspectingSec}
            sub={sub}
            semester={semester}
            board={board}
            say={say}
            onClose={() => setInspectingSec(null)}
            onChanged={onChanged}
          />
        )}
      </div>


      {/* the teachers */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-4 py-2.5 flex items-center gap-3 flex-wrap border-b border-slate-100">
          <div className="min-w-0">
            <h3 className="text-base font-700 text-slate-800">Teachers</h3>
            <p className="text-sm text-slate-500">
              {remaining > 0 ? (guide ? `${remaining} section${remaining === 1 ? '' : 's'} open · assign a project guide` : `${remaining} section${remaining === 1 ? '' : 's'} open · ${remaining * per} periods`) : 'Every section has a teacher'}
              {sub.interested.length === 0 && remaining > 0 && !isFloating(sub) ? ' · nobody chose this subject' : ''}
            </p>
          </div>
          <div className="ml-auto flex items-center gap-3 flex-wrap">
            <label className="inline-flex items-center gap-1.5 text-sm text-slate-600 cursor-pointer select-none whitespace-nowrap">
              <input type="checkbox" checked={showAll} onChange={e => setShowAll(e.target.checked)} className="accent-[color:var(--c-600)]" />
              Show all teachers{!showAll && hidden > 0 && !q ? <span className="hidden sm:inline text-slate-400">({hidden} hidden{subjectTeachers.length < board.teachers.length ? ` incl. ${board.teachers.length - subjectTeachers.length} lab instructor${board.teachers.length - subjectTeachers.length === 1 ? '' : 's'}` : ''})</span> : null}
            </label>
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-2 text-slate-400" />
              <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search teacher…" className="w-48 pl-8 pr-2 py-2 text-sm border border-slate-200 rounded-md focus:outline-none focus:border-[color:var(--c-600)]" />
            </div>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[780px] text-sm border-collapse">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wider text-slate-400 bg-slate-50/80 border-b border-slate-100">
                <th className="font-700 px-4 py-2">Teacher</th>
                <th className="font-700 px-3 py-2 w-[122px]">Preference</th>
                <th className="font-700 px-3 py-2 w-[160px]">Load</th>
                <th className="font-700 px-3 py-2 w-[112px]">Holds here</th>
                <th className="font-700 px-3 py-2 w-[104px]">Past results</th>
                <th className="font-700 px-4 py-2 w-[96px] text-right">Sections</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && <tr><td colSpan={COLS} className="px-4 py-8 text-center text-slate-400">No teacher matches.</td></tr>}
              {rows.map((r, i) => {
                const t = r.t
                const isEditing = editing === t.facultyId
                const groupStart = i === 0 || rows[i - 1].group !== r.group
                const groupLabel = ['Chose or teaching this subject', 'Free teachers', 'Other teachers'][r.group]
                return (
                  <Fragment key={t.facultyId}>
                    {groupStart && !q && (
                      <tr><td colSpan={COLS} className="px-4 pt-3 pb-1 text-xs font-800 uppercase tracking-wider text-slate-400 bg-white">{groupLabel}</td></tr>
                    )}
                    <tr className={`border-t border-slate-100 align-middle ${isEditing ? 'bg-[color:var(--c-500)]/[0.04]' : 'hover:bg-slate-50/60'}`}>
                      <td className="px-4 py-2.5">
                        <p className="font-600 text-slate-800 text-[1rem]">{prettyName(t.name)}</p>
                        <p className="text-sm text-slate-500">{[t.designation, t.experience != null ? `${t.experience} yrs exp.` : null].filter(Boolean).join(' · ') || '\u00a0'}</p>
                      </td>
                      <td className="px-3 py-2.5">{prefCell(r)}</td>
                      <td className="px-3 py-2.5">{loadCell(t)}</td>
                      <td className="px-3 py-2.5">
                        {r.holding ? (
                          <div className="flex flex-wrap gap-1">
                            {r.holding.sectionIds.map(id => (
                              <span key={id} className="inline-flex items-center h-6 px-1.5 rounded text-[0.7857rem] font-700 bg-[color:var(--c-500)]/10 text-[color:var(--c-700)]">{letter(id)}</span>
                            ))}
                          </div>
                        ) : <span className="text-slate-300">—</span>}
                      </td>
                      <td className="px-3 py-2.5">{pastCell(r)}</td>
                      <td className="px-4 py-2.5 text-right">
                        {!r.holding && openSecs.length === 0 ? <span className="text-slate-300">—</span> : <button disabled={busy} onClick={() => startEdit(t.facultyId)}
                          className={`h-8 px-3 rounded-md text-xs font-700 disabled:opacity-35 ${isEditing ? 'border border-[color:var(--c-600)] text-[color:var(--c-700)] bg-white'
                            : r.holding ? 'border border-slate-300 text-slate-700 bg-white hover:border-[color:var(--c-600)]'
                              : 'bg-[color:var(--c-600)] text-white hover:bg-[color:var(--c-650)]'}`}>
                          {isEditing ? 'Close' : r.holding ? 'Change' : 'Assign'}
                        </button>}
                      </td>
                    </tr>
                    {pastOpen === t.facultyId && (
                      <tr><td colSpan={COLS} className="px-4 pb-3 pt-0"><PastResults sub={sub} rows={past?.byTeacher[t.facultyId]} terms={past?.terms} onEdit={() => setEditPast({ id: t.facultyId, name: t.name })} /></td></tr>
                    )}
                    {isEditing && (
                      <tr className="bg-[color:var(--c-500)]/[0.04]"><td colSpan={COLS} className="px-4 pb-3 pt-0">{editor(r)}</td></tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>

      {editPast && createPortal(
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={() => setEditPast(null)}>
          <div className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-5xl max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="px-5 py-3 border-b border-slate-100 flex items-center gap-2">
              <div><h3 className="text-base font-700 text-slate-800">Past results · {prettyName(editPast.name)}</h3></div>
              <button onClick={() => setEditPast(null)} className="ml-auto p-1 rounded hover:bg-slate-100"><X className="w-4 h-4 text-slate-500" /></button>
            </div>
            <div className="p-5 overflow-y-auto"><PastResultsEditor facultyId={editPast.id} onChanged={onPastChanged} /></div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}



