import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { Plus, Pencil, Trash2, X, FileSpreadsheet, Layers, Pin, CalendarDays, Check, Download } from 'lucide-react'
import ImportWizard from './ImportWizard'
import ElectiveBasketPanel from './ElectiveBasketPanel'
import MiniSubjectPairs from './MiniSubjectPairs'
import MiniLabPairs from './MiniLabPairs'
import PinnedSlotsPanel from './PinnedSlotsPanel'
import { PillTabs } from './ui'
import { toUserMessage } from '../errors'
import { ErrorState } from './Feedback'
import { api, downloadFile, type Faculty, type Lab, type PinnedSlot, type ScheduleConfig, type Section, type SetupSubject, type SetupSubjectInput } from '../api'
import { semesterInCycle, type AcademicCycle } from '../academicCycle'

const CATEGORIES: [string, string][] = [
  ['CORE', 'Core'], ['BASIC_SCIENCE', 'Basic science'], ['ENGINEERING_SCIENCE', 'Engineering science'], ['HUMANITIES', 'Humanities'],
  ['INTEGRATED', 'Integrated'], ['THEORY', 'Theory'], ['LAB_ONLY', 'Lab only'], ['MANDATORY', 'Mandatory'], ['ADDITIONAL', 'Additional'],
  ['PROFESSIONAL_ELECTIVE', 'Professional elective'], ['OPEN_ELECTIVE', 'Open elective'], ['PROJECT', 'Project'], ['TRAINING', 'Training'],
  ['VALUE_ADDED', 'Value added'], ['OTHER', 'Other'],
]
const TYPE_LABEL = { THEORY: 'Theory', INTEGRATED: 'Theory + Lab', LAB: 'Lab', PROJECT: 'Project' } as const
const ELECTIVE_CATEGORIES = ['PROFESSIONAL_ELECTIVE', 'OPEN_ELECTIVE'] as const
const ELECTIVE_LABEL: Record<string, string> = {
  PROFESSIONAL_ELECTIVE: 'Professional Electives',
  OPEN_ELECTIVE: 'Open Electives',
}
const DAY_LABEL: Record<string, string> = {
  MON: 'Mon',
  TUE: 'Tue',
  WED: 'Wed',
  THU: 'Thu',
  FRI: 'Fri',
  SAT: 'Sat',
}
const FULL_DAY_LABEL: Record<string, string> = {
  MON: 'Monday',
  TUE: 'Tuesday',
  WED: 'Wednesday',
  THU: 'Thursday',
  FRI: 'Friday',
  SAT: 'Saturday',
}

export function canonicalCategory(val?: string | null): string {
  if (!val) return 'CORE'
  const c = val.trim().toUpperCase().replace(/\s+/g, '_')
  if (c === 'PROFESSIONAL_CORE' || c === 'CORE' || c === 'PC') return 'CORE'
  if (c === 'BASIC_SCIENCE' || c === 'BS') return 'BASIC_SCIENCE'
  if (c === 'ENGINEERING_SCIENCE' || c === 'ES') return 'ENGINEERING_SCIENCE'
  if (c === 'HUMANITIES' || c === 'HS' || c === 'HSS') return 'HUMANITIES'
  if (c === 'PROFESSIONAL_ELECTIVE' || c === 'PE' || c === 'ELECTIVE') return 'PROFESSIONAL_ELECTIVE'
  if (c === 'OPEN_ELECTIVE' || c === 'OE') return 'OPEN_ELECTIVE'
  if (c === 'MANDATORY' || c === 'MC') return 'MANDATORY'
  if (c === 'ADDITIONAL' || c === 'EEC' || c === 'SKILL' || c === 'EMPLOYABILITY') return 'ADDITIONAL'
  if (c === 'LAB_ONLY' || c === 'LABORATORY') return 'LAB_ONLY'
  if (c === 'PROJECT') return 'PROJECT'
  return CATEGORIES.some(([k]) => k === c) ? c : 'CORE'
}

export function calculateDefaultSlots(sections: number, periods: number, weeklyCap = 18): number {
  if (sections <= 0) return 0
  const cap = Number.isFinite(weeklyCap) && weeklyCap > 0 ? weeklyCap : 18
  const maxSec = periods > 0 ? Math.max(1, Math.min(2, Math.floor(cap / periods))) : 2
  return Math.max(1, Math.ceil(sections / maxSec))
}

type Draft = SetupSubjectInput & { id?: string }
const blank = (semester: string): Draft => ({ code: '', name: '', semester, deliveryType: 'THEORY', theoryPeriods: 4, labPeriods: 0, credits: 3, category: 'CORE', sectionIds: undefined, labIds: [], shortName: '', ltp: null, printAs: null, theoryBlock: 1, labBlock: null, customSlots: null })

const defaultLabBlockFor = (labPeriods: number, current?: number | null): number | null => {
  if (labPeriods <= 0) return null
  if (current && current >= 1 && current <= 3 && labPeriods % current === 0) return current
  if (labPeriods <= 3) return labPeriods
  if (labPeriods === 4) return 2
  if (labPeriods % 3 === 0) return 3
  if (labPeriods % 2 === 0) return 2
  return 3
}

const labPatternOptions = (labPeriods: number): Array<{ value: number; label: string }> => {
  if (labPeriods <= 0) return [{ value: 3, label: '—' }]
  if (labPeriods === 1) return [{ value: 1, label: '1 period (1L)' }]
  if (labPeriods === 2) return [{ value: 2, label: '2 continuous periods (2L)' }]
  if (labPeriods === 3) return [{ value: 3, label: '3 continuous periods (3L)' }]
  if (labPeriods === 4) return [{ value: 2, label: '2L + 2L (two 2-period sessions)' }]
  const opts: Array<{ value: number; label: string }> = []
  if (labPeriods % 3 === 0) opts.push({ value: 3, label: `${Array(labPeriods / 3).fill('3L').join(' + ')} (3-period sessions)` })
  if (labPeriods % 2 === 0) opts.push({ value: 2, label: `${Array(labPeriods / 2).fill('2L').join(' + ')} (2-period sessions)` })
  return opts.length ? opts : [{ value: 3, label: `Not evenly divisible (${labPeriods}L)` }]
}

/** Class strength (students) of one section, edited in place and saved on Enter or when the field loses focus. */
function StrengthInput({ section, disabled, onSave }: { section: Section; disabled: boolean; onSave: (n: number | null) => void }) {
  const cur = section.studentCount != null && section.studentCount > 0 ? section.studentCount : null
  const [v, setV] = useState(cur == null ? '' : String(cur))
  useEffect(() => { setV(cur == null ? '' : String(cur)) }, [cur])
  const commit = () => { const n = v.trim() === '' ? null : Number(v); if (n !== cur) onSave(n) }
  return (
    <input value={v} disabled={disabled} inputMode="numeric" aria-label={`Class strength of ${section.id}`} title={cur == null ? 'Class strength not set: type the number of students' : 'Class strength (students)'}
      onChange={e => setV(e.target.value.replace(/\D/g, '').slice(0, 3))} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setV(cur == null ? '' : String(cur)) }}
      placeholder="—" className={`w-11 px-1 py-0.5 rounded border text-[0.7857rem] text-center font-600 bg-white focus:outline-none focus:border-[color:var(--c-600)] ${cur == null ? 'border-dashed border-amber-300 placeholder:text-amber-600' : 'border-slate-200 text-slate-700'}`} />
  )
}

const tooSmallNote = (list: { labName: string; sectionId: string; subjectCode?: string }[]) =>
  list.length ? ` Lab room${list.length === 1 ? '' : 's'} now too small: ${list.slice(0, 4).map(p => `${p.labName} for ${p.sectionId}${p.subjectCode ? ` (${p.subjectCode})` : ''}`).join(', ')}${list.length > 4 ? ` and ${list.length - 4} more` : ''}. Change ${list.length === 1 ? 'it' : 'them'} in Settings → Lab rooms.` : ''

const inputCls = 'w-full border border-slate-200 rounded-md px-2.5 py-1.5 text-xs text-slate-800 focus:outline-none focus:border-[color:var(--c-600)] bg-white'
const labelCls = 'block text-[0.7143rem] font-700 uppercase tracking-wider text-slate-500 mb-1'

/** The syllabus for each running semester, plus the class sections that take it. */
export default function SetupSyllabusTab({ say, mode = 'syllabus', onOpenLabs }: { say: (ok: boolean, text: string) => void; mode?: 'sections' | 'syllabus'; onOpenLabs?: () => void }) {
  const [importing, setImporting] = useState<'sections' | 'syllabus' | 'pinned' | null>(null)
  const [query, setQuery] = useState('')
  const [semesters, setSemesters] = useState<string[]>([])
  const [cycle, setCycle] = useState<AcademicCycle>('BOTH')
  const [semester, setSemester] = useState('')
  const [subjects, setSubjects] = useState<SetupSubject[]>([])
  const [sections, setSections] = useState<Section[]>([])
  const [labs, setLabs] = useState<Lab[]>([])
  const [teachers, setTeachers] = useState<Faculty[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [addCount, setAddCount] = useState(1)
  const [allStrength, setAllStrength] = useState('')
  const [scheduleConfig, setScheduleConfig] = useState<ScheduleConfig | null>(null)
  const [allPinnedSlots, setAllPinnedSlots] = useState<PinnedSlot[]>([])
  const [pinnedSection, setPinnedSection] = useState<Section | null>(null)

  const [loadError, setLoadError] = useState<unknown>(null)

  const load = useCallback(async () => {
    setLoadError(null)
    try {
      const [ov, subs, secs, lbs, fac, cyc, cfg, pns] = await Promise.all([
        api.setup.overview(),
        api.setup.listSubjects(),
        api.sections.list(),
        api.labs.list(),
        api.faculty.list(),
        api.facultyAllocation.getAcademicCycle().catch(() => null),
        api.config.get().catch(() => null),
        api.setup.pinnedSlots().catch(() => []),
      ])
      if (cfg) setScheduleConfig(cfg)
      if (pns) setAllPinnedSlots(pns)
      if (cyc?.currentCycle) setCycle(cyc.currentCycle)
      const ROMAN_ORDER = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII']
      const presentSems = new Set([
        ...ov.semesters.map(s => s.semester),
        ...subs.map(s => s.semester),
        ...secs.map(s => s.semester),
      ].filter(Boolean) as string[])
      const sems = ROMAN_ORDER.filter(s => presentSems.has(s))
      setSemesters(sems)
      // the current cycle's semesters come first; a past cycle's semesters stay reachable but are listed under "Past cycle"
      const inCycle = (sm: string) => semesterInCycle(sm, cyc?.currentCycle ?? 'BOTH')
      setSemester(cur => {
        if (cur && sems.includes(cur)) return cur
        const cur0 = sems.find(s => inCycle(s) && ov.semesters.find(x => x.semester === s && x.sections > 0))
          ?? sems.find(s => inCycle(s) && ov.semesters.find(x => x.semester === s && x.subjects > 0))
          ?? sems.find(inCycle) ?? sems[0] ?? ''
        return cur0
      })
      setSubjects(subs); setSections(secs); setLabs(lbs); setTeachers(fac)
    } catch (e) { setLoadError((prev: unknown) => prev ?? e) }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { load() }, [load])

  // current cycle's semester pills on top; the other cycle's semesters below, labelled "Past cycle"
  const { currentSems, pastSems } = useMemo(() => ({
    currentSems: semesters.filter(sm => semesterInCycle(sm, cycle)),
    pastSems: semesters.filter(sm => !semesterInCycle(sm, cycle)),
  }), [semesters, cycle])


  const semSections = useMemo(() => sections.filter(s => s.semester === semester).sort((a, b) => a.id.localeCompare(b.id)), [sections, semester])
  const shownSubjects = (list: typeof subjects) => { const t = query.trim().toLowerCase(); return t ? list.filter(x => x.code.toLowerCase().includes(t) || x.name.toLowerCase().includes(t) || (x.shortName ?? '').toLowerCase().includes(t)) : list }
  const semSubjects = useMemo(() => subjects.filter(s => s.semester === semester).sort((a, b) => a.code.localeCompare(b.code)), [subjects, semester])

  // Calculation of total weekly periods (target is configurable per semester)
  const theoryPeriodsTotal = useMemo(() => semSubjects.reduce((n, s) => n + (s.theoryPeriods || 0), 0), [semSubjects])
  const labPeriodsTotal = useMemo(() => semSubjects.reduce((n, s) => n + (s.labPeriods || 0), 0), [semSubjects])
  const rawTotalPeriods = theoryPeriodsTotal + labPeriodsTotal

  // When sections take alternative electives (e.g. QC for 4 sections, .NET FS for 4 sections),
  // each individual section has its own period sum.
  const sectionPeriodLoad = useMemo(() => {
    const fallback = { minVal: rawTotalPeriods, maxVal: rawTotalPeriods, allSame: true, val: rawTotalPeriods, theoryMin: theoryPeriodsTotal, theoryMax: theoryPeriodsTotal, labMin: labPeriodsTotal, labMax: labPeriodsTotal }
    if (semSections.length === 0) return fallback
    const map: Record<string, { theory: number; lab: number; total: number }> = {}
    for (const sec of semSections) map[sec.id] = { theory: 0, lab: 0, total: 0 }
    for (const s of semSubjects) {
      const t = s.theoryPeriods || 0
      const l = s.labPeriods || 0
      const secList = s.sectionIds && s.sectionIds.length > 0 ? s.sectionIds : semSections.map(x => x.id)
      for (const sid of secList) {
        const row = map[sid]
        if (row) { row.theory += t; row.lab += l; row.total += t + l }
      }
    }
    const rows = Object.values(map)
    if (rows.length === 0) return fallback
    const minVal = Math.min(...rows.map(r => r.total)), maxVal = Math.max(...rows.map(r => r.total))
    return {
      minVal,
      maxVal,
      allSame: minVal === maxVal,
      val: maxVal,
      theoryMin: Math.min(...rows.map(r => r.theory)),
      theoryMax: Math.max(...rows.map(r => r.theory)),
      labMin: Math.min(...rows.map(r => r.lab)),
      labMax: Math.max(...rows.map(r => r.lab)),
    }
  }, [semSections, semSubjects, rawTotalPeriods, theoryPeriodsTotal, labPeriodsTotal])

  const totalPeriods = semSections.length > 0 ? sectionPeriodLoad.val : rawTotalPeriods
  const spanLabel = (min: number, max: number) => (min === max ? String(min) : `${min}–${max}`)
  const displayTotal = spanLabel(sectionPeriodLoad.minVal, sectionPeriodLoad.maxVal)
  const displayTheory = spanLabel(sectionPeriodLoad.theoryMin, sectionPeriodLoad.theoryMax)
  const displayLab = spanLabel(sectionPeriodLoad.labMin, sectionPeriodLoad.labMax)

  const isSem8 = semester === 'VIII' || semester === '8'

  const departmentDays = useMemo(() => scheduleConfig?.workingDays ?? ['MON', 'TUE', 'WED', 'THU', 'FRI'], [scheduleConfig])
  const activeSemDays = useMemo(() => {
    if (!isSem8 || !scheduleConfig) return departmentDays
    return scheduleConfig.semesterDays?.[semester] ?? departmentDays
  }, [isSem8, semester, scheduleConfig, departmentDays])
  const offSemDays = useMemo(() => {
    return departmentDays.filter(d => !activeSemDays.includes(d))
  }, [departmentDays, activeSemDays])

  const schedulablePeriodsPerDay = useMemo(() => {
    return scheduleConfig?.periods.filter(p => p.schedulable).length || 8
  }, [scheduleConfig])

  // Fixed period target derived from teaching days: days * 8 (e.g. 5x8=40 fixed; 3x8=24 for 4th year; 2x8=16). Never manually edited.
  const periodTarget = useMemo(() => {
    return activeSemDays.length * schedulablePeriodsPerDay
  }, [activeSemDays, schedulablePeriodsPerDay])

  const isMonTueWed = useMemo(() => {
    return activeSemDays.length === 3 && ['MON', 'TUE', 'WED'].every(d => activeSemDays.includes(d))
  }, [activeSemDays])

  const isMonTue = useMemo(() => {
    return activeSemDays.length === 2 && ['MON', 'TUE'].every(d => activeSemDays.includes(d))
  }, [activeSemDays])

  const isFullWeek = useMemo(() => {
    return activeSemDays.length === departmentDays.length && departmentDays.every(d => activeSemDays.includes(d))
  }, [activeSemDays, departmentDays])

  async function updateTeachingDays(days: string[]) {
    if (!scheduleConfig || !semester || !isSem8) return
    const valid = departmentDays.filter(d => days.includes(d))
    if (valid.length === 0) {
      say(false, 'At least one teaching day must remain active.')
      return
    }
    const nextSemesterDays = { ...(scheduleConfig.semesterDays ?? {}) }
    if (valid.length === departmentDays.length) {
      delete nextSemesterDays[semester]
    } else {
      nextSemesterDays[semester] = valid
    }
    const updated: ScheduleConfig = {
      ...scheduleConfig,
      semesterDays: Object.keys(nextSemesterDays).length > 0 ? nextSemesterDays : undefined,
    }
    setBusy(true)
    try {
      const saved = await api.config.update(updated)
      setScheduleConfig(saved)
      const off = departmentDays.filter(d => !valid.includes(d))
      const offNote = off.length > 0 ? ` (${off.map(d => FULL_DAY_LABEL[d] || d).join(', ')} empty)` : ' (full week)'
      say(true, `Teaching days for Sem ${semester} set to ${valid.map(d => DAY_LABEL[d] || d).join(', ')}${offNote}.`)
    } catch (err) {
      say(false, toUserMessage(err, 'Could not update teaching days for this semester.'))
    } finally {
      setBusy(false)
    }
  }

  async function act(fn: () => Promise<unknown>, ok: string) {
    setBusy(true)
    try { await fn(); say(true, ok); await load() }
    catch (e) { say(false, toUserMessage(e, 'We could not complete that change. Please try again.')) }
    finally { setBusy(false) }
  }

  const addSections = () => act(() => api.setup.createSections(semester, addCount), `Added ${addCount} section${addCount === 1 ? '' : 's'}; every subject of Sem ${semester} is offered to them.`)
  // saves, reloads, and says so; a warning (lab rooms now too small) is shown as an error-coloured message
  async function saveAndWarn(fn: () => Promise<string>, ok: string) {
    setBusy(true)
    try { const note = await fn(); say(!note, ok + note); await load() }
    catch (e) { say(false, toUserMessage(e, 'We could not save that change. Please try again.')) }
    finally { setBusy(false) }
  }
  const saveStrength = (sec: Section, n: number | null) => {
    if (n != null && (n < 1 || n > 500)) { say(false, 'Class strength must be from 1 to 500 students.'); return }
    saveAndWarn(async () => tooSmallNote((await api.setup.setSectionStrength(sec.id, n)).tooSmall ?? []), n == null ? `Class strength cleared for ${sec.id}.` : `${sec.id}: ${n} students.`)
  }
  const strengthForAll = () => {
    const n = allStrength.trim() === '' ? null : Number(allStrength)
    if (n != null && (n < 1 || n > 500)) { say(false, 'Class strength must be from 1 to 500 students.'); return }
    saveAndWarn(async () => tooSmallNote((await api.setup.setSemesterStrength(semester, n)).tooSmall ?? []), n == null ? `Class strength cleared for every section of Sem ${semester}.` : `Every section of Sem ${semester}: ${n} students.`).then(() => setAllStrength(''))
  }
  const removeSection = (s: Section) => {
    if (window.confirm(`Delete section ${s.name}? Its subject offerings and the teachers assigned to them are removed too.`)) act(() => api.setup.deleteSection(s.id), 'Section deleted.')
  }
  const removeSubject = (s: SetupSubject) => {
    const msg = `Delete ${s.code} · ${s.name}?\n\nThis removes it from ${s.sectionIds.length} section(s), ${s.staffed} teacher assignment(s) and any teacher choices for it.`
    if (window.confirm(msg)) act(() => api.setup.deleteSubject(s.id), 'Subject deleted.')
  }
  const edit = (s: SetupSubject) => setDraft({
    id: s.id, code: s.code, name: s.name, semester: s.semester!, deliveryType: s.deliveryType,
    theoryPeriods: s.theoryPeriods, labPeriods: s.labPeriods, credits: s.credits, category: canonicalCategory(s.category), sectionIds: s.sectionIds, labIds: s.labIds,
    shortName: s.shortName ?? '', ltp: s.ltp, printAs: s.printAs, theoryBlock: s.theoryBlock ?? 1,
    labBlock: s.labBlock ?? defaultLabBlockFor(s.labPeriods, s.labBlockLengths?.[0]),
    customSlots: s.customSlots ?? null,
  })

  async function save() {
    if (!draft) return
    const { id, ...body } = draft
    const payload: SetupSubjectInput = {
      ...body,
      category: canonicalCategory(body.category),
      shortName: body.shortName?.trim() || null,
      code: body.code.trim(),
      name: body.name.trim(),
      sectionIds: body.sectionIds ?? semSections.filter(s => s.active !== false).map(s => s.id),
      customSlots: body.customSlots && body.customSlots > 0 ? body.customSlots : null,
    }
    setBusy(true)
    try {
      if (id) await api.setup.updateSubject(id, payload); else await api.setup.createSubject(payload)
      say(true, id ? 'Subject updated.' : 'Subject added.')
      setDraft(null)
      await load()
    } catch (e) { say(false, toUserMessage(e, 'We could not save the subject. Please try again.')) }
    finally { setBusy(false) }
  }

  const setType = (t: 'THEORY' | 'INTEGRATED' | 'LAB' | 'PROJECT') => setDraft(d => {
    if (!d) return d
    const nextTheory = t === 'LAB' || t === 'PROJECT' ? 0 : d.theoryPeriods || 4
    const nextLab = t === 'THEORY' || t === 'PROJECT' ? 0 : d.labPeriods || (t === 'LAB' ? 3 : 2)
    return {
      ...d,
      deliveryType: t,
      theoryPeriods: nextTheory,
      labPeriods: nextLab,
      labBlock: defaultLabBlockFor(nextLab, d.labBlock),
    }
  })
  const toggle = (key: 'sectionIds' | 'labIds', id: string, all: string[]) => setDraft(d => {
    if (!d) return d
    const cur = d[key] ?? all
    return { ...d, [key]: cur.includes(id) ? cur.filter(x => x !== id) : [...cur, id] }
  })

  if (loading) return <p className="text-sm text-slate-500 py-8 text-center">Loading…</p>
  if (!semesters.length) return <p className="text-sm text-slate-500 py-8 text-center">No semester is running in the current cycle.</p>

  const defaultSectionIds = semSections.filter(s => s.active !== false).map(s => s.id)

  const periodsOf = (s: SetupSubject) => (s.theoryPeriods || 0) + (s.labPeriods || 0)
  const periodSplit = (s: SetupSubject) => {
    const t = s.theoryPeriods || 0
    const l = s.labPeriods || 0
    return [t ? `${t}T` : '', l ? `${l}L` : ''].filter(Boolean).join(' + ') || '0'
  }
  const sectionLabel = (s: SetupSubject) => {
    if (s.sectionIds.length === 0) return 'No sections'
    if (semSections.length > 0 && s.sectionIds.length === semSections.length) return `All ${semSections.length}`
    return s.sectionIds.map(x => x.replace(/^Y\d(S\d)?-/, '')).join(', ')
  }

  const visibleSubjects = shownSubjects(semSubjects)
  const commonSubjects = visibleSubjects.filter(s => !ELECTIVE_CATEGORIES.includes(canonicalCategory(s.category) as typeof ELECTIVE_CATEGORIES[number]))
  // Electives are shown under one category header. The header counts what a group actually takes, not every
  // alternative paper, so (8 + 8) / 2 stays 8 for Sem VIII instead of becoming 16 in the weekly total.
  const electiveGroups = ELECTIVE_CATEGORIES.flatMap(category => {
    const papers = semSubjects.filter(s => canonicalCategory(s.category) === category)
    const visiblePapers = papers.filter(p => visibleSubjects.includes(p))
    if (visiblePapers.length === 0) return []
    const loads = semSections.map(sec => {
      const chosen = papers.filter(p => p.sectionIds.includes(sec.id))
      return { count: chosen.length, periods: chosen.reduce((n, p) => n + periodsOf(p), 0) }
    })
    return [{
      category,
      label: ELECTIVE_LABEL[category],
      papers,
      visiblePapers,
      loads: [...new Set(loads.map(x => x.periods))],
      oneEach: loads.length > 0 && loads.every(x => x.count === 1),
    }]
  })

  const subjectRow = (s: SetupSubject) => {
    const periods = (s.theoryPeriods || 0) + (s.labPeriods || 0)
    const autoSlots = calculateDefaultSlots(s.sectionIds.length, periods)
    return (
      <tr key={s.id} className="hover:bg-slate-50/70">
        <td className="font-mono text-[0.7857rem] text-[color:var(--c-600)] font-700">{s.code}</td>
        <td className="font-600 text-slate-800">{s.name}{s.shortName && <span className="ml-1.5 text-[0.7143rem] font-700 text-slate-400">{s.shortName}</span>}</td>
        <td className="text-slate-600">{TYPE_LABEL[s.deliveryType]}</td>
        <td className="text-center">{s.theoryPeriods || '–'}{(s.theoryBlock ?? 1) > 1 && s.theoryPeriods > 1 && <span title={`Taught as blocks of ${s.theoryBlock} periods in a row`} className="ml-1 text-[0.6786rem] font-700 px-1 py-0.5 rounded bg-slate-100 text-slate-600">×{Math.min(s.theoryBlock!, s.theoryPeriods)}</span>}</td>
        <td className="text-center">
          {s.labPeriods || '–'}
          {s.labPeriods > 0 && (() => {
            const blk = defaultLabBlockFor(s.labPeriods, s.labBlock ?? s.labBlockLengths?.[0]) ?? s.labPeriods
            const count = blk > 0 ? Math.floor(s.labPeriods / blk) : 1
            return count > 1 ? (
              <span title={`${count} lab sessions per week of ${blk} continuous periods (${Array(count).fill(`${blk}L`).join(' + ')})`} className="ml-1 text-[0.6786rem] font-700 px-1 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200">
                {Array(count).fill(`${blk}L`).join('+')}
              </span>
            ) : null
          })()}
        </td>
        <td className="text-center font-700 text-slate-900 bg-slate-50/50">{(s.theoryPeriods || 0) + (s.labPeriods || 0)}</td>
        <td className="text-center">{s.credits || '–'}</td>
        <td className="text-slate-500 text-[0.7857rem]">{(CATEGORIES.find(([v]) => v === canonicalCategory(s.category))?.[1]) ?? 'Core'}</td>
        <td className="text-slate-500 text-[0.7857rem]">{s.labPeriods > 0 ? ((s.labRooms ?? []).length ? <span title={(s.labRooms ?? []).map(r => `${labs.find(l => l.id === r.labId)?.name ?? r.labId}${r.sectionId ? ` · ${r.sectionId}` : ' · any section'}`).join('\n')}>{[...new Set((s.labRooms ?? []).map(r => labs.find(l => l.id === r.labId)?.name ?? r.labId))].join(', ')}{(s.labRooms ?? []).some(r => r.sectionId) && <span className="text-slate-400"> · per section</span>}</span> : <button onClick={onOpenLabs} className="text-amber-700 font-700 underline decoration-dotted">set rooms →</button>) : '–'}</td>
        <td className="text-slate-500">{s.sectionIds.length === defaultSectionIds.length ? `All ${s.sectionIds.length}` : s.sectionIds.map(x => x.replace(/^Y\d(S\d)?-/, '')).join(', ') || 'None'}</td>
        <td className="text-center whitespace-nowrap">
          {s.customSlots != null && s.customSlots > 0 ? (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[0.7143rem] font-700 bg-purple-50 text-purple-700 border border-purple-200" title={`Custom override: ${s.customSlots} slots (system auto would be ${autoSlots})`}>
              {s.customSlots} <span className="text-[0.625rem] font-800 text-purple-400 uppercase">Custom</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[0.7143rem] font-700 bg-slate-100 text-slate-700 border border-slate-200" title={`Auto: ${autoSlots} slots (18 weekly limit, max 2 sections/teacher for ${s.sectionIds.length} sections)`}>
              {autoSlots} <span className="text-[0.625rem] font-800 text-slate-400 uppercase">Auto</span>
            </span>
          )}
        </td>
        <td className="text-center"><span className={s.staffed >= s.sectionIds.length && s.sectionIds.length > 0 ? 'text-emerald-700 font-700' : 'text-amber-700 font-700'}>{s.staffed}/{s.sectionIds.length}</span></td>
        <td className="text-right whitespace-nowrap">
          <button title="Edit" onClick={() => edit(s)} className="p-1.5 rounded-md hover:bg-slate-100 text-slate-500"><Pencil className="w-3.5 h-3.5" /></button>
          <button title="Delete" disabled={busy} onClick={() => removeSubject(s)} className="p-1.5 rounded-md hover:bg-rose-50 text-slate-400 hover:text-rose-600"><Trash2 className="w-3.5 h-3.5" /></button>
        </td>
      </tr>
    )
  }

  return (
    <div className="space-y-4">
      {loadError != null && (
        <ErrorState compact error={loadError} title="Syllabus unavailable" message="We couldn't load the syllabus and sections." onRetry={load} />
      )}
      <PillTabs value={semester} onChange={setSemester} tabs={currentSems.map(sm => ({ id: sm, label: `Sem ${sm}` }))} />
      {pastSems.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-[0.68rem] font-700 uppercase tracking-wider text-slate-400">Past cycle · not scheduled now, kept for the records</p>
          <PillTabs value={semester} onChange={setSemester} tabs={pastSems.map(sm => ({ id: sm, label: `Sem ${sm}`, title: `Semester ${sm} is from the other cycle (current: ${cycle})` }))} className="opacity-80" />
        </div>
      )}

      {mode === 'sections' && (
      <div className="bg-white border border-slate-200 rounded-xl p-4">
        <div className="flex items-center gap-3 flex-wrap">
          <div>
            <h3 className="text-sm font-700 text-slate-800">Sections · Sem {semester}</h3>
          </div>
          <div className="ml-auto flex items-center gap-2">
            <button onClick={() => setImporting('sections')} className="flex items-center gap-1 px-3 py-1.5 rounded-full border border-[color:var(--c-600)]/40 text-[color:var(--c-600)] text-xs font-700 hover:bg-blue-50"><FileSpreadsheet className="w-3.5 h-3.5" /> Import from Excel</button>
            <input type="number" min={1} max={26} value={addCount} onChange={e => setAddCount(Math.max(1, Math.min(26, Number(e.target.value) || 1)))} className={`${inputCls} !w-16 text-center`} />
            <button disabled={busy} onClick={addSections} className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[color:var(--c-600)] text-white text-xs font-700 disabled:opacity-40"><Plus className="w-3.5 h-3.5" /> Add sections</button>
          </div>
        </div>
        {semSections.length > 0 && (
          <details className="mt-3">
            <summary className="text-[0.8214rem] font-600 text-[color:var(--c-500)] cursor-pointer select-none">Class in-charge (printed on each timetable)</summary>
            <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {semSections.map(sec => (
                <label key={sec.id} className="flex items-center gap-2 text-xs text-slate-600">
                  <span className="w-8 font-600 text-slate-700">{sec.id.replace(/^Y\d(S\d)?-/, '')}</span>
                  <select value={sec.classIncharge ?? ''} disabled={busy} onChange={e => act(() => api.setup.setClassIncharge(sec.id, e.target.value || null), 'Class in-charge saved.')}
                    className="flex-1 border border-slate-200 rounded-md px-2 py-1 text-xs bg-white focus:outline-none focus:border-[color:var(--c-600)]">
                    <option value="">—</option>
                    {teachers.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                </label>
              ))}
            </div>
          </details>
        )}
        <div className="mt-3 flex flex-wrap gap-1.5">
          {semSections.length === 0 && <p className="text-xs text-slate-400">No sections yet.</p>}
          {semSections.map(s => {
            const count = allPinnedSlots.filter(p => p.sectionId === s.id).length
            return (
              <span key={s.id} className="inline-flex items-center gap-1.5 pl-2.5 pr-1 py-1 rounded-md bg-slate-50 border border-slate-200 text-xs font-600 text-slate-700">
                {s.id}
                <button
                  type="button"
                  onClick={() => setPinnedSection(s)}
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[0.6875rem] font-700 border transition ${
                    count > 0
                      ? 'bg-amber-100 text-amber-800 border-amber-300 hover:bg-amber-200'
                      : 'bg-white text-slate-500 border-slate-200 hover:text-slate-800 hover:border-slate-300'
                  }`}
                  title={`Pin hours/periods for ${s.id} (${count} pinned)`}
                >
                  <Pin className="w-2.5 h-2.5" />
                  {count > 0 ? `${count} pinned` : 'Pin'}
                </button>
                <StrengthInput section={s} disabled={busy} onSave={n => saveStrength(s, n)} />
                <button title={`Delete ${s.name}`} onClick={() => removeSection(s)} className="p-0.5 rounded hover:bg-rose-100 text-slate-400 hover:text-rose-600"><X className="w-3 h-3" /></button>
              </span>
            )
          })}
        </div>
        {semSections.length > 0 && (
          <div className="mt-2.5 flex items-center gap-2 flex-wrap text-[0.7857rem] text-slate-500">
            <span>Class strength is the number of students in a section; a lab room can only be set for a class it can hold.{semSections.some(s => !s.studentCount) && <span className="text-amber-700"> {semSections.filter(s => !s.studentCount).length} section{semSections.filter(s => !s.studentCount).length === 1 ? '' : 's'}: strength not set.</span>}</span>
            <span className="ml-auto inline-flex items-center gap-1.5">
              Same for all of Sem {semester}
              <input value={allStrength} onChange={e => setAllStrength(e.target.value.replace(/\D/g, '').slice(0, 3))} onKeyDown={e => { if (e.key === 'Enter' && allStrength) strengthForAll() }} placeholder="students" aria-label={`Class strength for every section of Sem ${semester}`} className={`${inputCls} !w-20 text-center`} />
              <button disabled={busy || !allStrength} onClick={strengthForAll} className="px-2.5 py-1 rounded-lg border border-[color:var(--c-600)]/40 text-[color:var(--c-600)] text-[0.7857rem] font-700 disabled:opacity-40">Apply</button>
            </span>
          </div>
        )}
      </div>
      )}

      {mode === 'syllabus' && isSem8 && (
        <div className="bg-white border border-slate-200 rounded-xl p-3 shadow-xs flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <span className="text-xs font-700 text-slate-700">Teaching Days:</span>
            <div className="flex items-center gap-1">
              {departmentDays.map(day => {
                const active = activeSemDays.includes(day)
                return (
                  <button
                    key={day}
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (active) {
                        if (activeSemDays.length <= 1) {
                          say(false, 'At least one teaching day must remain active.')
                          return
                        }
                        updateTeachingDays(activeSemDays.filter(d => d !== day))
                      } else {
                        const next = departmentDays.filter(d => d === day || activeSemDays.includes(d))
                        updateTeachingDays(next)
                      }
                    }}
                    className={`px-2.5 py-1 rounded-md text-xs font-700 border transition ${
                      active
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'bg-slate-50 text-slate-400 border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    {DAY_LABEL[day] || day}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-[0.6875rem] font-700 uppercase tracking-wider text-slate-400 mr-0.5">Presets:</span>
            <button
              type="button"
              disabled={busy}
              onClick={() => updateTeachingDays(['MON', 'TUE', 'WED'])}
              className={`px-2.5 py-1 rounded-md text-xs font-700 border transition ${
                isMonTueWed
                  ? 'bg-indigo-600 text-white border-indigo-600'
                  : 'bg-slate-50 text-slate-700 hover:bg-slate-100 border-slate-200'
              }`}
            >
              Mon–Wed (3 days)
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => updateTeachingDays(['MON', 'TUE'])}
              className={`px-2.5 py-1 rounded-md text-xs font-700 border transition ${
                isMonTue
                  ? 'bg-indigo-600 text-white border-indigo-600'
                  : 'bg-slate-50 text-slate-700 hover:bg-slate-100 border-slate-200'
              }`}
            >
              Mon–Tue (2 days)
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => updateTeachingDays(departmentDays)}
              className={`px-2.5 py-1 rounded-md text-xs font-700 border transition ${
                isFullWeek
                  ? 'bg-indigo-600 text-white border-indigo-600'
                  : 'bg-slate-50 text-slate-700 hover:bg-slate-100 border-slate-200'
              }`}
            >
              Full Week
            </button>
          </div>
        </div>
      )}

      {mode === 'syllabus' && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs space-y-3">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-base font-800 text-slate-900">Semester {semester} · Weekly Periods</h3>
                <span className={`px-2.5 py-0.5 rounded-full text-xs font-800 uppercase tracking-wider border ${
                  totalPeriods === periodTarget
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : totalPeriods < periodTarget
                      ? 'bg-amber-50 text-amber-700 border-amber-200'
                      : 'bg-rose-50 text-rose-700 border-rose-200'
                }`}>
                  {totalPeriods === periodTarget ? `✓ Balanced (${displayTotal} / ${periodTarget})` : totalPeriods < periodTarget ? `⚠ ${periodTarget - totalPeriods} Short (${displayTotal}/${periodTarget})` : `⚠ ${totalPeriods - periodTarget} Over (${displayTotal}/${periodTarget})`}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-1">
                Target: <b>{periodTarget} periods</b> ({activeSemDays.length} days × {schedulablePeriodsPerDay} periods/day)
                {offSemDays.length > 0 && <span className="ml-1.5 text-slate-400 font-500">· {offSemDays.map(d => DAY_LABEL[d] || d).join(', ')} empty</span>}
              </p>
            </div>
            <div className="flex items-center gap-3 text-xs font-700 flex-wrap">
              <div className="text-center px-3 py-1.5 rounded-lg bg-blue-50/70 border border-blue-100">
                <span className="block text-slate-400 text-[10px] uppercase font-800">Theory (T)</span>
                <span className="text-sm font-800 text-blue-700">{displayTheory}T</span>
              </div>
              <span className="text-slate-300 font-bold">+</span>
              <div className="text-center px-3 py-1.5 rounded-lg bg-[color:var(--c-600)]/10 border border-[color:var(--c-600)]/20">
                <span className="block text-slate-400 text-[10px] uppercase font-800">Lab (L)</span>
                <span className="text-sm font-800 text-[color:var(--c-700)]">{displayLab}L</span>
              </div>
              <span className="text-slate-300 font-bold">=</span>
              <div className={`text-center px-3 py-1.5 rounded-lg border ${
                totalPeriods === periodTarget ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-slate-50 border-slate-200 text-slate-800'
              }`}>
                <span className="block text-slate-400 text-[10px] uppercase font-800">Total / Week</span>
                <span className="text-sm font-800">{displayTotal} / {periodTarget}</span>
              </div>
            </div>
          </div>
          <div className="h-2 w-full bg-slate-100 rounded-full overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-300 ${
                totalPeriods === periodTarget ? 'bg-emerald-500' : totalPeriods < periodTarget ? 'bg-amber-500' : 'bg-rose-500'
              }`}
              style={{ width: `${Math.min(100, (totalPeriods / Math.max(1, periodTarget)) * 100)}%` }}
            />
          </div>
        </div>
      )}



      {mode === 'syllabus' && (
        <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-xs space-y-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <div className="w-6 h-6 rounded-md bg-amber-100 text-amber-800 flex items-center justify-center font-bold">
                <Pin className="w-3.5 h-3.5" />
              </div>
              <div>
                <h4 className="text-xs font-700 text-slate-800">Fixed / Pinned Periods (Section-wise)</h4>
                <p className="text-[0.6875rem] text-slate-500">
                  Fix specific hours for 2/3-block lab periods, library, or theory subjects per class section.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => downloadFile('/setup/import/template/pinned', 'SCEDULAR-Pinned-Periods-Template.xlsx')}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-slate-200 text-[0.6875rem] font-600 text-slate-600 hover:bg-slate-50 transition"
              >
                <Download className="w-3 h-3" /> Template
              </button>
              <button
                type="button"
                onClick={() => setImporting('pinned')}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-amber-500/40 text-amber-800 hover:bg-amber-50 text-[0.6875rem] font-700 transition"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" /> Import from Excel
              </button>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap pt-1">
            {semSections.length === 0 ? (
              <p className="text-xs text-slate-400">No sections in Semester {semester} yet. Add sections to pin periods.</p>
            ) : (
              semSections.map(s => {
                const count = allPinnedSlots.filter(p => p.sectionId === s.id).length
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setPinnedSection(s)}
                    className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-600 border transition ${
                      count > 0
                        ? 'bg-amber-50/80 border-amber-300 text-amber-900 hover:bg-amber-100 shadow-2xs'
                        : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50 hover:border-slate-300'
                    }`}
                  >
                    <span className="font-700">{s.name || s.id}</span>
                    <span
                      className={`text-[0.625rem] px-1.5 py-0.2 rounded-full font-800 ${
                        count > 0 ? 'bg-amber-200 text-amber-950' : 'bg-slate-100 text-slate-400'
                      }`}
                    >
                      {count > 0 ? `${count} pinned` : '0 pinned'}
                    </span>
                  </button>
                )
              })
            )}
          </div>
        </div>
      )}

      {mode === 'syllabus' && (
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-4 py-3 flex flex-wrap items-center gap-3 border-b border-slate-100">
          <div className="min-w-0">
            <h3 className="text-sm font-700 text-slate-800">Syllabus · Sem {semester}</h3>
            <p className="text-[0.7857rem] text-slate-500">{semSubjects.length} subject{semSubjects.length === 1 ? '' : 's'} · {displayTotal} periods/section/week</p>
          </div>
          <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search code or name…" className="w-full sm:w-48 sm:ml-auto border border-slate-200 rounded-full px-3 py-1.5 text-xs focus:outline-none focus:border-[color:var(--c-600)]" />
          <button onClick={() => setImporting('syllabus')} className="flex items-center gap-1 px-3 py-1.5 rounded-full border border-[color:var(--c-600)]/40 text-[color:var(--c-600)] text-xs font-700 hover:bg-blue-50"><FileSpreadsheet className="w-3.5 h-3.5" /> Import from Excel</button>
          <button disabled={busy || semSections.length === 0} title={semSections.length === 0 ? 'Add sections first' : ''} onClick={() => setDraft(blank(semester))} className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[color:var(--c-600)] text-white text-xs font-700 disabled:opacity-40"><Plus className="w-3.5 h-3.5" /> Add subject</button>
        </div>
        {semSubjects.length === 0 ? (
          <p className="text-xs text-slate-400 text-center py-8">No subjects yet for Sem {semester}.</p>
        ) : (
          <div className="overflow-x-auto">
          <table className="tbl text-xs min-w-[900px]">
            <thead><tr><th>Code</th><th>Subject</th><th>Type</th><th className="!text-center">Theory</th><th className="!text-center">Lab</th><th className="!text-center font-800 text-slate-800">Periods/Wk</th><th className="!text-center">Credits</th><th>Category</th><th>Lab rooms</th><th>Sections</th><th className="!text-center">Slots</th><th className="!text-center">Staffed</th><th /></tr></thead>
            <tbody>
              {electiveGroups.length > 0 && commonSubjects.length > 0 && (
                <tr className="bg-slate-50/60">
                  <td colSpan={13} className="!py-1.5 text-[0.7143rem] font-700 uppercase tracking-wider text-slate-400">Common subjects · every group follows these</td>
                </tr>
              )}
              {commonSubjects.map(subjectRow)}
              {electiveGroups.map(group => {
                const same = group.loads.length === 1
                const count = group.papers.length
                const allocation = group.oneEach && same && count > 1
                  ? `(${group.papers.map(periodsOf).join(' + ')}) / ${count} = ${group.loads[0]} periods per section`
                  : same
                    ? `${group.loads[0] ?? 0} periods per section`
                    : `${group.loads.join(' / ')} periods per section — groups differ`
                return (
                  <Fragment key={group.category}>
                    <tr className="bg-slate-100/70 border-y border-slate-200">
                      <td colSpan={13} className="!py-2">
                        <div className="flex items-center gap-2.5 flex-wrap">
                          <span className="inline-flex items-center gap-1.5 text-[0.7143rem] font-800 uppercase tracking-wider text-slate-700">
                            <Layers className="w-3.5 h-3.5" /> {group.label}
                          </span>
                          <span className="text-[0.75rem] text-slate-500">{count} paper{count === 1 ? '' : 's'} · group choices decide the paper(s); alternatives are not added</span>
                          <span className="ml-auto inline-flex items-center gap-1.5 flex-wrap">
                            {group.papers.map(p => (
                              <span key={p.id} className="inline-flex items-center gap-1 rounded-full bg-white border border-slate-200 px-2 py-0.5 text-[0.7143rem]">
                                <span className="font-800 text-slate-700">{sectionLabel(p)}</span>
                                <span className="text-slate-600">{p.shortName || p.code}</span>
                                <span className="font-800 text-slate-900">{periodSplit(p)}</span>
                              </span>
                            ))}
                          </span>
                          <span className={`px-2 py-0.5 rounded-full text-[0.7143rem] font-700 border ${same ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-amber-50 text-amber-800 border-amber-200'}`}>
                            {same ? 'Counted once: ' : '⚠ '}{allocation}
                          </span>
                        </div>
                      </td>
                    </tr>
                    {group.visiblePapers.map(subjectRow)}
                  </Fragment>
                )
              })}
              {visibleSubjects.length === 0 && <tr><td colSpan={13} className="!py-6 text-center text-xs text-slate-400">No subject matches “{query}”.</td></tr>}
            </tbody>
          </table>
          </div>
        )}
      </div>
      )}

      {mode === 'syllabus' && (
        <ElectiveBasketPanel
          semester={semester}
          subjects={semSubjects}
          sections={semSections}
          say={say}
          onChanged={() => { void load() }}
        />
      )}

      {mode === 'syllabus' && (
        <MiniSubjectPairs
          semester={semester}
          subjects={semSubjects}
          sections={semSections}
          say={say}
          onChanged={() => { void load() }}
        />
      )}

      {mode === 'syllabus' && (
        <MiniLabPairs
          semester={semester}
          subjects={semSubjects}
          say={say}
          onChanged={() => { void load() }}
        />
      )}

      {/* Add / edit modal */}
      {draft && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={() => setDraft(null)}>
          <div className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-lg max-h-[90vh] overflow-auto" onClick={e => e.stopPropagation()}>
            <div className="px-5 py-3 border-b border-slate-100 flex items-center">
              <h3 className="text-sm font-700 text-slate-800">{draft.id ? 'Edit subject' : 'Add subject'} · Sem {draft.semester}</h3>
              <button onClick={() => setDraft(null)} className="ml-auto p-1 rounded hover:bg-slate-100 text-slate-500"><X className="w-4 h-4" /></button>
            </div>
            <div className="p-5 grid grid-cols-2 sm:grid-cols-6 gap-3">
              <div className="col-span-2 sm:col-span-2"><label className={labelCls}>Code</label><input className={inputCls} value={draft.code} onChange={e => setDraft({ ...draft, code: e.target.value })} placeholder="23AD1701" /></div>
              <div className="col-span-2 sm:col-span-4"><label className={labelCls}>Name</label><input className={inputCls} value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} placeholder="Subject name" /></div>
              <div className="col-span-1 sm:col-span-3">
                <label className={labelCls}>Type</label>
                <select className={inputCls} value={draft.deliveryType} onChange={e => setType(e.target.value as any)}>
                  <option value="THEORY">Theory only</option><option value="INTEGRATED">Theory + Lab (one teacher)</option><option value="LAB">Lab only</option><option value="PROJECT">Project (no timetable periods)</option>
                </select>
              </div>
              <div className="col-span-1 sm:col-span-3">
                <label className={labelCls}>Category</label>
                <select className={inputCls} value={canonicalCategory(draft.category)} onChange={e => setDraft({ ...draft, category: e.target.value })}>
                  {CATEGORIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </div>
              <div className="col-span-1 sm:col-span-2"><label className={labelCls}>Theory periods / week</label><input type="number" min={0} max={12} disabled={draft.deliveryType === 'LAB' || draft.deliveryType === 'PROJECT'} className={inputCls} value={draft.theoryPeriods} onChange={e => setDraft({ ...draft, theoryPeriods: Number(e.target.value) })} /></div>
              <div className="col-span-1 sm:col-span-2"><label className={labelCls}>Lab periods / week</label><input type="number" min={0} max={6} disabled={draft.deliveryType === 'THEORY' || draft.deliveryType === 'PROJECT'} className={inputCls} value={draft.labPeriods} onChange={e => { const n = Number(e.target.value); setDraft({ ...draft, labPeriods: n, labBlock: defaultLabBlockFor(n, draft.labBlock) }) }} /></div>
              <div className="col-span-1 sm:col-span-2"><label className={labelCls}>Credits</label><input type="number" min={0} max={10} className={inputCls} value={draft.credits ?? 0} onChange={e => setDraft({ ...draft, credits: Number(e.target.value) })} /></div>
              <div className="col-span-2 sm:col-span-3"><label className={labelCls}>Theory periods in a row</label>
                <select className={inputCls} disabled={draft.deliveryType === 'LAB' || draft.deliveryType === 'PROJECT' || draft.theoryPeriods < 2} value={Math.min(draft.theoryBlock ?? 1, Math.max(1, draft.theoryPeriods))} onChange={e => setDraft({ ...draft, theoryBlock: Number(e.target.value) })}>
                  {Array.from({ length: Math.max(1, Math.min(8, draft.theoryPeriods)) }, (_, i) => i + 1).map(n => <option key={n} value={n}>{n === 1 ? 'Separate periods' : `${n} periods in a row`}</option>)}
                </select></div>
              <div className="col-span-2 sm:col-span-3"><label className={labelCls}>Lab pattern</label>
                <select className={inputCls} disabled={draft.deliveryType === 'THEORY' || draft.deliveryType === 'PROJECT' || draft.labPeriods <= 0} value={defaultLabBlockFor(draft.labPeriods, draft.labBlock) ?? 3} onChange={e => setDraft({ ...draft, labBlock: Number(e.target.value) })}>
                  {labPatternOptions(draft.labPeriods).map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                </select></div>

              <div className="col-span-2 sm:col-span-6 grid grid-cols-2 sm:grid-cols-6 gap-3 rounded-lg bg-slate-50/70 border border-slate-100 p-3">
                <p className="col-span-2 sm:col-span-6 text-[0.7143rem] font-700 uppercase tracking-wider text-slate-500">Printed on the class timetable</p>
                <div className="col-span-2 sm:col-span-2"><label className={labelCls}>Short name</label><input className={inputCls} value={draft.shortName ?? ''} onChange={e => setDraft({ ...draft, shortName: e.target.value })} placeholder="e.g. ARVR" maxLength={24} /></div>
                <div className="col-span-1 sm:col-span-2"><label className={labelCls}>L · T · P</label>
                  <div className="flex gap-1">{[0, 1, 2].map(i => (
                    <input key={i} type="number" min={0} max={9} className={`${inputCls} text-center`} value={draft.ltp?.[i] ?? ''} placeholder="–"
                      onChange={e => { const cur: [number, number, number] = draft.ltp ?? [0, 0, 0]; const next = [...cur] as [number, number, number]; next[i] = Math.max(0, Math.min(9, Number(e.target.value) || 0)); setDraft({ ...draft, ltp: next }) }} />
                  ))}</div></div>
                <div className="col-span-1 sm:col-span-2"><label className={labelCls}>Listed under</label>
                  <select className={inputCls} value={draft.printAs ?? ''} onChange={e => setDraft({ ...draft, printAs: (e.target.value || null) as any })}>
                    <option value="">Automatic</option><option value="THEORY">Subject handling theory</option><option value="PRACTICAL">Practicals</option>
                  </select></div>
              </div>

              <div className="col-span-2 sm:col-span-6">
                <label className={labelCls}>Offered to sections</label>
                <div className="flex flex-wrap gap-1.5">
                  {semSections.map(s => {
                    const on = (draft.sectionIds ?? defaultSectionIds).includes(s.id)
                    return <button type="button" key={s.id} onClick={() => toggle('sectionIds', s.id, defaultSectionIds)} className={`px-2.5 py-1 rounded-md text-xs font-600 border ${on ? 'bg-[color:var(--c-600)] text-white border-[color:var(--c-600)]' : 'bg-white text-slate-500 border-slate-200'}`}>{s.id.replace(/^Y\d(S\d)?-/, '')}</button>
                  })}
                </div>
              </div>

              <div className="col-span-2 sm:col-span-6 rounded-lg bg-slate-50/80 border border-slate-200/90 p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div>
                    <label className={labelCls + ' !mb-0 text-slate-800'}>Teacher Preference Slots</label>
                    <p className="text-[0.7143rem] text-slate-500">
                      Calculated minimum teachers needed (18 weekly limit &amp; max 2 sections/teacher).
                    </p>
                  </div>
                  {draft.customSlots != null && (
                    <button
                      type="button"
                      onClick={() => setDraft({ ...draft, customSlots: null })}
                      className="text-[0.6875rem] font-700 text-purple-700 hover:text-purple-900 underline decoration-dotted"
                    >
                      Reset to Auto
                    </button>
                  )}
                </div>
                {(() => {
                  const secCount = (draft.sectionIds ?? defaultSectionIds).length
                  const periods = (draft.theoryPeriods || 0) + (draft.labPeriods || 0)
                  const autoSlots = calculateDefaultSlots(secCount, periods)
                  const isCustom = draft.customSlots != null && draft.customSlots > 0
                  return (
                    <div className="flex items-center gap-3 flex-wrap">
                      <div className="w-36">
                        <input
                          type="number"
                          min={1}
                          max={30}
                          value={draft.customSlots != null ? draft.customSlots : ''}
                          placeholder={`Auto (${autoSlots})`}
                          onChange={e => {
                            const val = e.target.value.trim() === '' ? null : Math.max(1, Math.min(30, Number(e.target.value) || 1))
                            setDraft({ ...draft, customSlots: val })
                          }}
                          className={`${inputCls} ${isCustom ? '!border-purple-400 !bg-purple-50/20 font-700 text-purple-900' : ''}`}
                        />
                      </div>
                      <div className="flex items-center gap-2 flex-wrap text-xs">
                        <span className={`px-2.5 py-1 rounded-md font-700 text-[0.7143rem] border ${isCustom ? 'bg-purple-50 text-purple-800 border-purple-200' : 'bg-slate-100 text-slate-700 border-slate-200'}`}>
                          {isCustom ? `${draft.customSlots} Custom Slots` : `${autoSlots} Slots (Auto)`}
                        </span>
                        <span className="text-slate-500 text-[0.7143rem]">
                          {secCount} sections × {periods} periods/wk = {secCount * periods} total hrs (max 2 sec/teacher)
                        </span>
                      </div>
                    </div>
                  )
                })()}
              </div>
              {(draft.deliveryType === 'LAB' || draft.deliveryType === 'INTEGRATED') && (
                <div className="col-span-2 sm:col-span-6">
                  <label className={labelCls}>Lab rooms that can host it</label>
                  <div className="flex flex-wrap gap-1.5">
                    {labs.map(l => {
                      const on = (draft.labIds ?? []).includes(l.id)
                      return <button type="button" key={l.id} onClick={() => toggle('labIds', l.id, [])} className={`px-2.5 py-1 rounded-md text-xs font-600 border ${on ? 'bg-[color:var(--c-600)] text-white border-[color:var(--c-600)]' : 'bg-white text-slate-500 border-slate-200'}`}>{l.id}</button>
                    })}
                  </div>
                  {(draft.labIds ?? []).length === 0 && !subjects.find(x => x.id === draft.id)?.labRooms?.length && <p className="text-[0.7857rem] text-slate-500 mt-1">Lab rooms can be mapped now or assigned later in Settings → Lab rooms for Lab Timetable.</p>}
                </div>
              )}
            </div>
            <div className="px-5 py-3 border-t border-slate-100 flex justify-end gap-2">
              <button onClick={() => setDraft(null)} className="px-4 py-1.5 rounded-lg border border-slate-200 text-xs font-600 text-slate-600 hover:bg-slate-50">Cancel</button>
              <button disabled={busy || !draft.code.trim() || !draft.name.trim()} onClick={save} className="px-4 py-1.5 rounded-lg bg-[color:var(--c-600)] text-white text-xs font-700 disabled:opacity-40">{busy ? 'Saving…' : 'Save subject'}</button>
            </div>
          </div>
        </div>
      )}
      {pinnedSection && scheduleConfig && (
        <PinnedSlotsPanel
          section={pinnedSection}
          subjects={subjects}
          labs={labs}
          config={scheduleConfig}
          onClose={() => setPinnedSection(null)}
          onSaved={() => load()}
          say={say}
        />
      )}
      {importing && <ImportWizard kind={importing} onClose={() => setImporting(null)} onDone={() => load()} />}
    </div>
  )
}
