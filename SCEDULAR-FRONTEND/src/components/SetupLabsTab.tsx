import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, FlaskConical, Info, Plus, Trash2, X } from 'lucide-react'
import { toUserMessage } from '../errors'
import { ErrorState } from './Feedback'
import { api, MIN_LAB_SEATS, type Faculty, type Lab, type LabRoomRequirement, type Section, type SetupSubject, type TooSmallRoom } from '../api'
import { PillTabs } from './ui'
import { LAB_ROOM_WEEKLY_PERIODS, allocationUnit, labCapacityPlan, subjectLabCapacity, type CapacitySubject } from '../utils/labCapacity'

type Mapping = { labId: string; subjectId: string; sectionId: string | null }
type SubjectStatus = 'none' | 'short' | 'missing' | 'tooSmall' | 'ok'

const ORDER = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII']
const ROOM_COLORS = ['bg-[color:var(--c-600)]', 'bg-sky-500', 'bg-emerald-500', 'bg-amber-500', 'bg-violet-500', 'bg-rose-400', 'bg-teal-500', 'bg-indigo-400']

const CHIP = {
  ok: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  warn: 'bg-amber-50 text-amber-900 border-amber-200',
  bad: 'bg-rose-50 text-rose-800 border-rose-200',
  plain: 'bg-white/70 text-slate-600 border-slate-200',
}

// sizes: a room's seats and a section's strength; a room fits a class when it has at least as many seats as students.
// When either is not set the room is allowed (and marked "capacity not set").
const seatsOf = (l?: Lab) => (l?.capacity != null && l.capacity >= MIN_LAB_SEATS ? l.capacity : null)
const strengthOf = (s?: Section) => (s?.studentCount != null && s.studentCount > 0 ? s.studentCount : null)
const fits = (l?: Lab, s?: Section) => { const a = seatsOf(l), b = strengthOf(s); return a == null || b == null || a >= b }
const letter = (id: string) => id.replace(/^Y\d(S\d)?-/, '')
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const unique = <T,>(items: T[]) => [...new Set(items)]
const tooSmallText = (list: TooSmallRoom[]) =>
  list.length ? ` Now too small: ${list.map(p => `${p.labName} for ${p.sectionId}${p.subjectCode ? ` (${p.subjectCode})` : ''}`).slice(0, 4).join(', ')}${list.length > 4 ? ` and ${list.length - 4} more` : ''}. Choose a bigger room for those classes.` : ''

/** The block lengths of a subject, shown as "3-period blocks" or "2 & 3-period blocks". */
function blockText(lengths?: number[]): string {
  const blocks = unique((lengths ?? []).filter(n => Number.isFinite(n) && n > 0)).sort((a, b) => a - b)
  if (!blocks.length) return '2- or 3-period blocks'
  return `${blocks.join(' & ')}-period blocks`
}

/** Seats of one room, edited in place and saved on Enter or when the field loses focus. */
function SeatInput({ lab, disabled, onSave }: { lab: Lab; disabled: boolean; onSave: (capacity: number | null) => void }) {
  const cur = seatsOf(lab)
  const [v, setV] = useState(cur == null ? '' : String(cur))
  useEffect(() => { setV(cur == null ? '' : String(cur)) }, [cur])
  const commit = () => {
    const n = v.trim() === '' ? null : Number(v)
    if (n === cur) return
    if (n != null && n < MIN_LAB_SEATS) setV(cur == null ? '' : String(cur))
    onSave(n)
  }
  return (
    <input value={v} disabled={disabled} inputMode="numeric" aria-label={`Seats in ${lab.name}`} title={cur == null ? 'Capacity not set: type the number of seats' : 'Seats (students the room holds)'}
      onChange={e => setV(e.target.value.replace(/\D/g, '').slice(0, 4))} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setV(cur == null ? '' : String(cur)) }}
      placeholder="seats" className={`w-12 rounded-md border px-1.5 py-0.5 text-center text-[0.7857rem] font-600 bg-white focus:outline-none focus:border-[color:var(--c-600)] ${cur == null ? 'border-dashed border-amber-300 placeholder:text-amber-600' : 'border-slate-200 text-slate-700'}`} />
  )
}

function StatusPill({ status, shortBy }: { status: SubjectStatus; shortBy: number }) {
  if (status === 'ok') return <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[0.7143rem] font-700 ${CHIP.ok}`}><CheckCircle2 className="w-3.5 h-3.5" /> Covered</span>
  if (status === 'short') return <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[0.7143rem] font-700 ${CHIP.warn}`}><Info className="w-3.5 h-3.5 text-amber-700" /> Pool more periods</span>
  if (status === 'missing') return <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[0.7143rem] font-700 ${CHIP.warn}`}><Info className="w-3.5 h-3.5" /> Sections need room</span>
  if (status === 'tooSmall') return <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[0.7143rem] font-700 ${CHIP.warn}`}><AlertTriangle className="w-3.5 h-3.5" /> Room too small</span>
  return <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[0.7143rem] font-700 ${CHIP.plain}`}><Info className="w-3.5 h-3.5" /> Optional for Class TT</span>
}

function Metric({ label, value, hint, tone = 'plain', children }: { label: string; value: string | number; hint?: string; tone?: 'plain' | 'ok' | 'warn' | 'bad'; children?: ReactNode }) {
  const tones = { plain: 'text-slate-900', ok: 'text-emerald-700', warn: 'text-amber-700', bad: 'text-rose-700' }
  return (
    <div className="rounded-xl border border-slate-200 bg-white/70 px-3 py-2.5">
      <p className="text-[0.67rem] font-700 uppercase tracking-wider text-slate-500">{label}</p>
      <p className={`mt-0.5 text-lg font-800 leading-none ${tones[tone]}`}>{value}</p>
      {hint && <p className="mt-0.5 text-[0.7143rem] text-slate-400">{hint}</p>}
      {children}
    </div>
  )
}

/**
 * Settings → Lab rooms.
 *
 * The week is shown as two connected views:
 *  - subjects pool rooms. A subject reserves only the periods it needs from each room; the rest stays free for other
 *    subjects, so an 18-period subject and a 6-period subject can share one 24-period room.
 *  - rooms show what each subject has taken and what is left.
 *
 * Periods are allocated in whole continuous blocks: a subject whose labs run in 3-period blocks only takes 6, 9, 12…
 * periods from a room, never a stray 7 that cannot be placed as a block. The solver still checks the exact slots.
 */
export default function SetupLabsTab({ say }: { say: (ok: boolean, text: string) => void }) {
  const [labs, setLabs] = useState<Lab[]>([])
  const [teachers, setTeachers] = useState<Faculty[]>([])
  const [subjects, setSubjects] = useState<SetupSubject[]>([])
  const [sections, setSections] = useState<Section[]>([])
  const [maps, setMaps] = useState<Mapping[]>([])
  const [req, setReq] = useState<LabRoomRequirement | null>(null)
  const [semester, setSemester] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const [openRoom, setOpenRoom] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const [newName, setNewName] = useState('')
  const [newCap, setNewCap] = useState('')

  const load = useCallback(async () => {
    setLoadError(null)
    try {
      const [l, s, sec, m, f] = await Promise.all([
        api.labs.list(),
        api.setup.listSubjects(),
        api.sections.list(),
        api.labs.subjectMappings(),
        api.faculty.list(),
      ])
      setLabs(l); setSubjects(s); setSections(sec); setMaps(m); setTeachers(f); setLoaded(true)
      // the requirement card is extra: an older server without it must not stop the rooms from loading
      api.labs.requirements().then(setReq).catch(() => setReq(null))
    } catch (e) { setLoadError(e) }
  }, [])
  useEffect(() => { load() }, [load])

  // only what will really be scheduled: a subject counts once it is offered to a running section
  const activeSections = useMemo(() => sections.filter(x => x.active !== false).sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true })), [sections])
  const sectionsOf = useCallback((s: SetupSubject) => activeSections.filter(x => x.semester === s.semester && s.sectionIds.includes(x.id)), [activeSections])
  const labSubjects = useMemo(() => subjects.filter(s => s.labPeriods > 0 && s.semester && sectionsOf(s).length > 0), [subjects, sectionsOf])
  const semesters = useMemo(() => [...new Set(labSubjects.map(s => s.semester!))].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b)), [labSubjects]) // eslint-disable-line react-hooks/exhaustive-deps
  const activeSemester = semesters.includes(semester) ? semester : (semesters[0] ?? '')

  const secById = useMemo(() => new Map(sections.map(x => [x.id, x])), [sections])
  const labById = useMemo(() => new Map(labs.map(x => [x.id, x])), [labs])
  const subjectById = useMemo(() => new Map(subjects.map(x => [x.id, x])), [subjects])
  const labRefs = useMemo(() => labs.map(l => ({ labId: l.id, name: l.name })), [labs])

  /** The rooms set "for all sections"; per-section rooms live in the expandable panel. */
  const selectedRooms = useCallback((s: SetupSubject) => unique(maps.filter(m => m.subjectId === s.id && !m.sectionId).map(m => m.labId)), [maps])

  /** Sections whose room cannot hold the class: the timetable would refuse them even though a room is set. */
  const tooSmallFor = useCallback((s: SetupSubject) => {
    const shared = unique(maps.filter(m => m.subjectId === s.id && !m.sectionId).map(m => m.labId))
    return sectionsOf(s).flatMap(sec => {
      const own = maps.filter(m => m.subjectId === s.id && m.sectionId === sec.id)
      const roomIds = unique(own.length ? own.map(m => m.labId) : shared)
      return roomIds.map(id => labById.get(id)).filter((l): l is Lab => !!l && !fits(l, sec)).map(l => ({
        sectionId: sec.id,
        text: `${l.name} (${seatsOf(l)} seats) for ${letter(sec.id)} (${strengthOf(sec)} students)`,
      }))
    })
  }, [sectionsOf, maps, labById])

  const capSubjects = useMemo<CapacitySubject[]>(() => labSubjects.map(s => ({
    id: s.id, code: s.code, semester: s.semester, labPeriods: s.labPeriods,
    sectionIds: sectionsOf(s).map(x => x.id),
    blockLengths: s.labBlockLengths,
    blocks: s.labBlocks,
  })), [labSubjects, sectionsOf])

  const plan = useMemo(() => labCapacityPlan({ labs: labRefs, subjects: capSubjects, mappings: maps }), [labRefs, capSubjects, maps])
  const roomCap = useMemo(() => new Map(plan.rooms.map(r => [r.labId, r])), [plan])
  const planBySubject = useMemo(() => new Map(plan.subjects.map(s => [s.subjectId, s])), [plan])
  const checks = useMemo(() => {
    const out = new Map<string, ReturnType<typeof subjectLabCapacity>>()
    for (const s of labSubjects) out.set(s.id, subjectLabCapacity({ labs: labRefs, subjects: capSubjects, mappings: maps, subjectId: s.id }))
    return out
  }, [labRefs, capSubjects, maps, labSubjects])

  // what every room has left when this subject's shared pool is left out, so the add-room list shows the real free periods
  const freeBySubject = useMemo(() => {
    const out = new Map<string, Map<string, number>>()
    for (const s of labSubjects) {
      // keep the subject's own per-section rooms: those reservations stay when a shared room is added
      const p = labCapacityPlan({ labs: labRefs, subjects: capSubjects, mappings: maps.filter(m => !(m.subjectId === s.id && !m.sectionId)) })
      out.set(s.id, new Map(p.rooms.map(r => [r.labId, r.remaining])))
    }
    return out
  }, [labRefs, capSubjects, maps, labSubjects])

  // a subject is complete when every section has a room: a shared room covers all sections, or each section has its own
  const missingFor = useCallback((s: SetupSubject) => {
    const mine = maps.filter(m => m.subjectId === s.id)
    if (mine.some(m => !m.sectionId)) return []
    return sectionsOf(s).filter(sec => !mine.some(m => m.sectionId === sec.id)).map(x => x.id)
  }, [maps, sectionsOf])

  const statusOf = useCallback((s: SetupSubject): SubjectStatus => {
    const mine = maps.filter(m => m.subjectId === s.id)
    if (!mine.length) return 'none'
    if (missingFor(s).length) return 'missing'
    if (tooSmallFor(s).length) return 'tooSmall'
    const check = checks.get(s.id)
    return check && check.shortBy > 0 ? 'short' : 'ok'
  }, [checks, maps, missingFor, tooSmallFor])

  const unitOf = useCallback((s: SetupSubject) => allocationUnit(s.labBlockLengths), [])

  async function act(fn: () => Promise<unknown>, ok?: string) {
    setBusy(true)
    try { await fn(); await load(); if (ok) say(true, ok) } catch (e) { say(false, toUserMessage(e, 'We could not save the lab room. Please try again.')) } finally { setBusy(false) }
  }

  const toggleRoom = (s: SetupSubject, labId: string) => {
    const cur = selectedRooms(s)
    const next = cur.includes(labId) ? cur.filter(id => id !== labId) : [...cur, labId]
    act(() => api.labs.setSubjectRooms(s.id, next))
  }
  const clearShared = (s: SetupSubject) => {
    if (!window.confirm(`Remove ${s.code} from its shared rooms? Rooms set for one section stay.`)) return
    act(() => api.labs.setSubjectRooms(s.id, []))
  }
  const setSectionRoom = (subjectId: string, sectionId: string, labId: string, slotIndex: 0 | 1 = 0) => act(async () => {
    const shared = unique(maps.filter(m => m.subjectId === subjectId && !m.sectionId).map(m => m.labId))
    const currentOwn = maps.filter(x => x.subjectId === subjectId && x.sectionId === sectionId).map(m => m.labId)
    const otherRoom = slotIndex === 0 ? currentOwn[1] : currentOwn[0]

    // Clear existing mapped rooms for this section
    for (const m of maps.filter(x => x.subjectId === subjectId && x.sectionId === sectionId)) {
      await api.labs.unmapSubject(m.labId, subjectId, sectionId)
    }

    const first = slotIndex === 0 ? labId : otherRoom
    if (first && !shared.includes(first)) {
      await api.labs.mapSubject(first, subjectId, sectionId)
    }

    const second = slotIndex === 1 ? labId : otherRoom
    if (second && second !== first && !shared.includes(second)) {
      await api.labs.mapSubject(second, subjectId, sectionId)
    }
  })
  const addRoom = () => {
    const name = newName.trim(); if (!name) return
    const id = `LAB-${name.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '')}`.slice(0, 40)
    if (labs.some(l => l.id === id || l.name.toLowerCase() === name.toLowerCase())) { say(false, 'A room with that name already exists.'); return }
    if (newCap && Number(newCap) < MIN_LAB_SEATS) { say(false, `Seats must be ${MIN_LAB_SEATS} or more.`); return }
    act(() => api.labs.create({ id, name, capacity: newCap ? Number(newCap) : null }), `Room "${name}" added.`).then(() => { setNewName(''); setNewCap('') })
  }
  const saveSeats = (l: Lab, capacity: number | null) => {
    if (capacity != null && capacity < MIN_LAB_SEATS) { say(false, `Seats must be ${MIN_LAB_SEATS} or more.`); return }
    act(async () => {
      const r = await api.labs.update(l.id, { capacity })
      const note = tooSmallText(r.tooSmall ?? [])
      say(!note, capacity == null ? `Capacity cleared for ${l.name}.${note}` : `${l.name}: ${capacity} seats.${note}`)
    })
  }
  const saveLabSettings = (l: Lab, patch: { labIncharges?: string[]; teachersPerLab?: number; slotsPerLab?: number; capacity?: number | null }) => {
    act(async () => {
      const updated = await api.labs.update(l.id, patch)
      setLabs(cur => cur.map(x => x.id === l.id ? { ...x, ...updated } : x))
    }, `Updated settings for ${l.name}.`)
  }
  const removeRoom = (l: Lab) => {
    const used = new Set(maps.filter(m => m.labId === l.id).map(m => m.subjectId)).size
    if (window.confirm(`Remove ${l.name}?${used ? `\n\nIt is set as the room of ${used} subject${used === 1 ? '' : 's'}; those subjects lose it.` : ''}`)) act(() => api.labs.remove(l.id), 'Room removed.')
  }

  const totalCapacity = labs.length * LAB_ROOM_WEEKLY_PERIODS
  const totalUsed = plan.rooms.reduce((n, r) => n + r.used, 0)
  const coveredCount = labSubjects.filter(s => statusOf(s) === 'ok').length
  const shortCount = labSubjects.filter(s => statusOf(s) === 'short').length
  const tooSmallCount = labSubjects.filter(s => statusOf(s) === 'tooSmall').length
  const noRoomCount = labSubjects.filter(s => statusOf(s) === 'none').length
  const missingSectionCount = labSubjects.reduce((n, s) => {
    const missing = missingFor(s)
    const missingSet = new Set(missing)
    const small = unique(tooSmallFor(s).map(x => x.sectionId)).filter(id => !missingSet.has(id))
    return n + missing.length + small.length
  }, 0)
  /** Weekly lab periods for the active sections; the server's block list is exact when section periods differ. */
  const periodsOf = (s: SetupSubject) => s.labBlocks?.length
    ? s.labBlocks.reduce((n, b) => n + b, 0)
    : s.labPeriods * sectionsOf(s).length
  const rows = labSubjects.filter(s => s.semester === activeSemester).sort((a, b) => a.code.localeCompare(b.code))
  const semPeriods = rows.reduce((n, s) => n + periodsOf(s), 0)
  const semCovered = rows.filter(s => statusOf(s) === 'ok').length

  /** Rooms this subject has not used yet, with the free periods and whether the shared pool can use them. */
  const addableFor = (s: SetupSubject) => {
    const mineRooms = new Set(selectedRooms(s))
    const sharedSections = sectionsOf(s).filter(sec => !maps.some(m => m.subjectId === s.id && m.sectionId === sec.id))
    const freeMap = freeBySubject.get(s.id)
    const unit = unitOf(s)
    return labs.filter(l => !mineRooms.has(l.id)).map(l => {
      const raw = freeMap?.get(l.id) ?? LAB_ROOM_WEEKLY_PERIODS
      const usable = Math.floor(raw / unit) * unit
      const small = sharedSections.some(sec => !fits(l, sec))
      return { lab: l, usable, small }
    }).sort((a, b) => Number(a.small) - Number(b.small) || b.usable - a.usable || a.lab.name.localeCompare(b.lab.name))
  }

  return (
    <div className="space-y-4">
      {loadError ? <ErrorState compact error={loadError} title="Lab rooms unavailable" message="We couldn't load the lab rooms." onRetry={load} /> : null}

      <div className="flex items-center gap-2.5 rounded-xl border border-sky-200 bg-sky-50/80 p-3 text-xs text-sky-950">
        <Info className="h-4 w-4 shrink-0 text-sky-600" />
        <span>
          <strong>Lab Room Allocation (for Lab Timetable)</strong>: Class Timetables generate conflict-free without needing physical lab rooms assigned upfront. Physical rooms are configured here for the Lab Timetable at your own pace.
        </span>
      </div>

      {/* one glance: rooms, periods, covered subjects, missing sections */}
      <section className="rounded-2xl border border-slate-200 bg-white/80 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[color:var(--c-600)]/10 text-[color:var(--c-700)]"><FlaskConical className="h-4 w-4" /></span>
            <div className="min-w-0">
              <h2 className="text-sm font-800 text-slate-900">Lab capacity & room allocation</h2>
              <p className="mt-0.5 max-w-2xl text-[0.7857rem] leading-snug text-slate-500">
                Each subject reserves only the periods it needs. Rooms can be shared across classes for the Lab Timetable.
                Labs are allocated in continuous 2- or 3-period blocks.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[0.7143rem] font-700 ${coveredCount === labSubjects.length && labSubjects.length > 0 ? CHIP.ok : CHIP.warn}`}>
              {coveredCount === labSubjects.length && labSubjects.length > 0 ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Info className="h-3.5 w-3.5" />}
              {coveredCount}/{labSubjects.length} subjects covered
            </span>
            {req && (
              <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[0.7143rem] font-700 ${req.shortfall > 0 ? CHIP.warn : CHIP.ok}`} title={`${plural(req.weeklyBlocks, 'lab block')} a week; ${plural(req.minRooms, 'room')} needed at minimum`}>
                {req.shortfall > 0 ? `Minimum rooms: short by ${req.shortfall}` : `Minimum ${plural(req.minRooms, 'room')} met`}
              </span>
            )}
          </div>
        </div>

        <div className="mt-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          <Metric label="Rooms configured" value={labs.length} hint={labs.length ? `${labs.filter(l => seatsOf(l) != null).length} with seats set` : 'Add a room to begin'} />
          <Metric label="Weekly room periods" value={`${totalUsed} / ${totalCapacity}`} hint="Allocated / available" tone={totalUsed > totalCapacity ? 'warn' : 'plain'}>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-100">
              <div className={`h-full ${totalUsed > totalCapacity ? 'bg-amber-500' : totalUsed >= totalCapacity * 0.9 ? 'bg-amber-500' : 'bg-emerald-500'}`} style={{ width: `${totalCapacity ? Math.min(100, (totalUsed / totalCapacity) * 100) : 0}%` }} />
            </div>
          </Metric>
          <Metric label="Subjects covered" value={`${coveredCount} / ${labSubjects.length}`} hint={shortCount ? `${plural(shortCount, 'subject')} pending room allocation` : tooSmallCount ? `${plural(tooSmallCount, 'subject')} with a room too small` : noRoomCount ? `${plural(noRoomCount, 'subject')} without a room` : 'Every subject has enough periods'} tone={coveredCount === labSubjects.length && labSubjects.length > 0 ? 'ok' : 'plain'} />
          <Metric label="Sections without a usable room" value={missingSectionCount} hint={missingSectionCount ? 'Optional for Class TT • Assign for Lab TT' : 'Every section lab has a usable room'} tone={missingSectionCount ? 'plain' : 'ok'} />
        </div>
      </section>

      {!loaded ? <p className="py-6 text-center text-sm text-slate-500">Loading lab rooms…</p> : semesters.length === 0 ? (
        <p className="py-8 text-center text-sm text-slate-500">No running section has a subject with lab periods.</p>
      ) : (
        <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
          {/* subjects: the room pool per subject */}
          <div className="min-w-0 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <PillTabs value={activeSemester} onChange={setSemester} tabs={semesters.map(sm => {
                const uncovered = labSubjects.filter(s => s.semester === sm && statusOf(s) !== 'ok').length
                return { id: sm, label: `Sem ${sm}${uncovered ? ` · ${uncovered}` : ''}` }
              })} />
              <p className="text-[0.75rem] text-slate-500">
                {plural(rows.length, 'subject')} · {plural(semPeriods, 'period')}/week · {semCovered}/{rows.length} covered
              </p>
            </div>

            <div className="space-y-3">
              {rows.map(s => {
                const semSections = sectionsOf(s)
                const periods = periodsOf(s)
                const selected = selectedRooms(s)
                const check = checks.get(s.id)
                const status = statusOf(s)
                const missing = missingFor(s)
                const unit = unitOf(s)
                const alloc = planBySubject.get(s.id)
                const pool = alloc?.rooms ?? []
                const sectionIds = new Set(semSections.map(x => x.id))
                const per = maps.filter(m => m.subjectId === s.id && m.sectionId && sectionIds.has(m.sectionId))
                const sharedSections = semSections.filter(sec => !maps.some(m => m.subjectId === s.id && m.sectionId === sec.id))
                const addable = addableFor(s)
                const isOpen = open === s.id
                const poolPeriods = pool.reduce((n, r) => n + r.periods, 0)
                const coverage = periods > 0 ? Math.min(100, (poolPeriods / periods) * 100) : 0
                const misfits = tooSmallFor(s)
                return (
                  <article key={s.id} className={`rounded-2xl border bg-white/80 p-4 ${status === 'short' ? 'border-rose-200' : status === 'missing' || status === 'tooSmall' ? 'border-amber-200' : status === 'none' ? 'border-dashed border-slate-300' : 'border-slate-200'}`}>
                    <div className="flex flex-wrap items-start gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-md bg-[color:var(--c-600)]/10 px-1.5 py-0.5 font-mono text-[0.75rem] font-700 text-[color:var(--c-700)]">{s.code}</span>
                          <h3 className="min-w-0 truncate text-sm font-700 text-slate-900">{s.name}</h3>
                        </div>
                        <p className="mt-1 text-[0.75rem] text-slate-500">
                          {s.theoryPeriods ? `${s.theoryPeriods}T + ` : ''}{s.labPeriods}L × {plural(semSections.length, 'section')}
                          <span className="mx-1.5 text-slate-300">·</span><span className="font-600 text-slate-700">{plural(periods, 'period')}/week</span>
                          <span className="mx-1.5 text-slate-300">·</span>{blockText(s.labBlockLengths)}
                          <span className="mx-1.5 text-slate-300">·</span><span className="font-600 text-slate-600">{plural(alloc?.minRooms ?? (Math.ceil(periods / LAB_ROOM_WEEKLY_PERIODS) || 1), 'room')} at minimum</span>
                        </p>
                      </div>
                      <StatusPill status={status} shortBy={check?.shortBy ?? periods} />
                    </div>

                    <div className="mt-3">
                      <div className="flex items-center justify-between gap-2 text-[0.7143rem] font-600">
                        <span className="text-slate-500">Room periods pooled</span>
                        <span className={status === 'ok' ? 'text-emerald-700' : status === 'short' ? 'text-rose-700' : 'text-slate-500'}>
                          {Math.min(periods, poolPeriods)} / {periods} periods
                        </span>
                      </div>
                      <div className="mt-1 flex h-2 overflow-hidden rounded-full bg-slate-100">
                        {pool.map((r, i) => {
                          const l = labById.get(r.labId)
                          return <div key={r.labId} className={ROOM_COLORS[i % ROOM_COLORS.length]} style={{ width: `${(r.periods / Math.max(1, periods)) * 100}%` }} title={`${l?.name ?? r.labId}: ${plural(r.periods, 'period')}`} />
                        })}
                      </div>
                      {coverage === 0 && <p className="mt-1 text-[0.7143rem] text-slate-400">No periods reserved yet.</p>}
                    </div>

                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      {selected.map((id, i) => {
                        const l = labById.get(id)
                        const periodsHere = pool.find(r => r.labId === id)?.periods ?? 0
                        return (
                          <span key={id} className={`inline-flex items-center gap-1.5 rounded-xl border px-2 py-1.5 ${periodsHere > 0 ? 'border-slate-200 bg-white text-slate-700' : 'border-rose-200 bg-rose-50 text-rose-800'}`} title={`${plural(periodsHere, 'period')} reserved for ${s.code}; the rest of ${l?.name ?? id} stays free for other subjects`}>
                            <span className={`h-2 w-2 rounded-full ${ROOM_COLORS[i % ROOM_COLORS.length]}`} />
                            <span className="text-[0.7857rem] font-700">{l?.name ?? id}</span>
                            <span className={`text-[0.7143rem] font-600 ${periodsHere > 0 ? 'text-slate-400' : 'text-rose-600'}`}>{periodsHere}/{LAB_ROOM_WEEKLY_PERIODS}</span>
                            <button disabled={busy} onClick={() => toggleRoom(s, id)} title={`Remove ${l?.name ?? id} from ${s.code}`} className="rounded-full p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 disabled:opacity-40">
                              <X className="h-3 w-3" />
                            </button>
                          </span>
                        )
                      })}
                      {per.length > 0 && (
                        <button onClick={() => setOpen(isOpen ? null : s.id)} className="inline-flex items-center gap-1 rounded-xl border border-dashed border-slate-300 px-2 py-1.5 text-[0.7143rem] font-600 text-slate-500 hover:border-slate-400" title={unique(per.map(m => labById.get(m.labId)?.name ?? m.labId)).join(', ')}>
                          {plural(unique(per.map(m => m.labId)).length, 'per-section room')}
                        </button>
                      )}
                      {addable.length > 0 ? (
                        <select disabled={busy} value="" onChange={e => { const id = e.target.value; if (id) toggleRoom(s, id) }}
                          aria-label={`Add a room to ${s.code}`}
                          className="rounded-xl border border-dashed border-slate-300 bg-white/70 px-2.5 py-1.5 text-[0.7857rem] font-600 text-slate-600 focus:border-[color:var(--c-600)] focus:outline-none">
                          <option value="">+ Pool another room…</option>
                          {addable.map(({ lab, usable, small }) => (
                            <option key={lab.id} value={lab.id} disabled={small || usable <= 0}>
                              {lab.name} · {small ? 'too small' : usable <= 0 ? 'no free periods' : `${usable} free`}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="text-[0.7143rem] font-600 text-slate-400">
                          {labs.length === 0 ? 'Add a room from the room list first' : 'Every room is already selected'}
                        </span>
                      )}
                    </div>

                    {(status === 'short' || (status === 'tooSmall' && (check?.shortBy ?? 0) > 0)) && (
                      <p className="mt-2 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-2 text-[0.7857rem] text-amber-900">
                        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" />
                        <span>
                          Pool another room to cover remaining periods for the Lab Timetable. (Class Timetable will generate conflict-free regardless).
                          {unit > 1 ? ` Only whole ${unit}-period blocks are counted.` : ''}
                        </span>
                      </p>
                    )}
                    {status === 'missing' && (
                      <p className="mt-2 flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[0.7857rem] text-slate-700">
                        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-500" />
                        <span>No room configured yet for section{missing.length === 1 ? '' : 's'} {missing.map(letter).join(', ')}. Pool a shared room above, or assign later before Lab Timetable generation.</span>
                      </p>
                    )}
                    {misfits.length > 0 && (
                      <p className="mt-2 rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-2 text-[0.7857rem] text-amber-800">
                        Room size note: {misfits.map(x => x.text).join(', ')}.
                      </p>
                    )}

                    <div className="mt-2 flex flex-wrap items-center gap-3">
                      <button onClick={() => setOpen(isOpen ? null : s.id)} className="inline-flex items-center gap-1 text-[0.7857rem] font-700 text-[color:var(--c-700)] hover:underline">
                        <ChevronRight className={`h-3 w-3 transition-transform ${isOpen ? 'rotate-90' : ''}`} /> Different room for a section
                      </button>
                      {selected.length > 0 && <button disabled={busy} onClick={() => clearShared(s)} className="text-[0.7143rem] font-600 text-slate-400 hover:text-rose-600 disabled:opacity-40">Clear shared rooms</button>}
                      {sharedSections.length > 0 && <span className="text-[0.7143rem] text-slate-400">{sharedSections.length} section{sharedSections.length === 1 ? '' : 's'} use the shared pool</span>}
                    </div>

                    {isOpen && (
                      <div className="mt-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                          {semSections.map(sec => {
                            const own = per.filter(m => m.sectionId === sec.id)
                            const cur1 = own[0]?.labId ?? ''
                            const cur2 = own[1]?.labId ?? ''
                            const strength = strengthOf(sec)
                            const curLab1 = labById.get(cur1)
                            const curLab2 = labById.get(cur2)
                            const sharedNames = selected.map(id => labById.get(id)?.name ?? id)
                            return (
                              <div key={sec.id} className="rounded-lg border border-slate-200 bg-white p-2.5 space-y-2">
                                <div className="flex items-center justify-between text-[0.7857rem]">
                                  <span className="font-800 text-slate-800">{sec.name ?? sec.id} (Sec {letter(sec.id)})</span>
                                  <span className={`text-[0.68rem] font-600 ${strength == null ? 'text-amber-600' : 'text-slate-400'}`}>
                                    {strength == null ? 'capacity not set' : `${strength} students`}
                                  </span>
                                </div>
                                <div className="space-y-1.5">
                                  <div className="flex items-center gap-1.5">
                                    <span className="w-14 shrink-0 text-[0.7143rem] font-700 text-slate-500 uppercase tracking-wider">Batch 1:</span>
                                    <select
                                      disabled={busy}
                                      value={cur1}
                                      onChange={e => setSectionRoom(s.id, sec.id, e.target.value, 0)}
                                      className={`min-w-0 flex-1 rounded-md border bg-white px-2 py-1 text-xs focus:border-[color:var(--c-600)] focus:outline-none ${curLab1 && !fits(curLab1, sec) ? 'border-rose-300 text-rose-700' : 'border-slate-200'}`}
                                    >
                                      <option value="">Use shared room{sharedNames.length ? ` (${sharedNames.join(', ')})` : ' — none'}</option>
                                      {labs.map(l => {
                                        const seats = seatsOf(l), ok = fits(l, sec)
                                        return <option key={l.id} value={l.id} disabled={!ok && l.id !== cur1}>{l.name}{seats == null ? '' : ` (${seats} seats)`}</option>
                                      })}
                                    </select>
                                  </div>
                                  <div className="flex items-center gap-1.5">
                                    <span className="w-14 shrink-0 text-[0.7143rem] font-700 text-slate-500 uppercase tracking-wider">Batch 2:</span>
                                    <select
                                      disabled={busy}
                                      value={cur2}
                                      onChange={e => setSectionRoom(s.id, sec.id, e.target.value, 1)}
                                      className={`min-w-0 flex-1 rounded-md border bg-white px-2 py-1 text-xs focus:border-[color:var(--c-600)] focus:outline-none ${curLab2 && !fits(curLab2, sec) ? 'border-rose-300 text-rose-700' : 'border-slate-200'}`}
                                    >
                                      <option value="">(None - Single Room)</option>
                                      {labs.map(l => {
                                        const seats = seatsOf(l), ok = fits(l, sec)
                                        return <option key={l.id} value={l.id} disabled={(!ok && l.id !== cur2) || l.id === cur1}>{l.name}{seats == null ? '' : ` (${seats} seats)`}</option>
                                      })}
                                    </select>
                                  </div>
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      </div>
                    )}
                  </article>
                )
              })}
            </div>
          </div>

          {/* rooms: what each subject has taken and what is left */}
          <aside className="min-w-0 space-y-3 xl:sticky xl:top-4 xl:max-h-[calc(100vh-2rem)] xl:overflow-y-auto xl:pr-1">
            <div className="rounded-2xl border border-slate-200 bg-white/80 p-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-800 text-slate-900">Rooms</h3>
                  <p className="text-[0.75rem] text-slate-500">{plural(labs.length, 'room')} · {plural(totalCapacity, 'period')}/week</p>
                </div>
                <span className={`rounded-full border px-2 py-1 text-[0.7143rem] font-700 ${totalUsed > totalCapacity ? CHIP.bad : totalUsed >= totalCapacity * 0.9 ? CHIP.warn : CHIP.ok}`}>{totalUsed}/{totalCapacity}</span>
              </div>

              <div className="mt-3 grid grid-cols-[minmax(0,1fr)_4.5rem_auto] gap-1.5">
                <input value={newName} onChange={e => setNewName(e.target.value)} placeholder="New room, e.g. AI Lab 2" aria-label="New room name" className="min-w-0 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-[color:var(--c-600)] focus:outline-none" />
                <input value={newCap} onChange={e => setNewCap(e.target.value.replace(/\D/g, '').slice(0, 4))} placeholder="Seats" aria-label="Seats in the new room" title="Seats: how many students the room holds" className="min-w-0 rounded-lg border border-slate-200 px-2 py-1.5 text-xs focus:border-[color:var(--c-600)] focus:outline-none" />
                <button disabled={busy || !newName.trim()} onClick={addRoom} title="Add room" className="flex items-center gap-1 rounded-lg bg-[color:var(--c-600)] px-2.5 py-1.5 text-xs font-700 text-white disabled:opacity-40"><Plus className="h-3.5 w-3.5" /> Add</button>
              </div>

              <div className="mt-3 space-y-2.5">
                {labs.length === 0 ? <p className="text-xs text-slate-400">No rooms yet. Add the first one above.</p> : labs.map(l => {
                  const cap = roomCap.get(l.id)
                  const used = cap?.used ?? 0
                  const left = cap?.remaining ?? LAB_ROOM_WEEKLY_PERIODS
                  const allocations = cap?.subjects ?? []
                  const incharges = l.labIncharges ?? []
                  const isOpenRoom = openRoom === l.id
                  return (
                    <div key={l.id} className="rounded-xl border border-slate-200 bg-white p-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate text-xs font-700 text-slate-900">{l.name}</p>
                          <p className="truncate font-mono text-[0.67rem] text-slate-400">{l.id}</p>
                        </div>
                        <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[0.7143rem] font-700 ${left <= 0 ? CHIP.bad : left <= 6 ? CHIP.warn : CHIP.ok}`} title={`${used} of ${LAB_ROOM_WEEKLY_PERIODS} lab periods used; ${left} free`}>{left} free</span>
                      </div>

                      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100" title={`${used} of ${LAB_ROOM_WEEKLY_PERIODS} periods used`}>
                        <div className={`h-full ${left <= 0 ? 'bg-rose-500' : left <= 6 ? 'bg-amber-500' : 'bg-emerald-500'}`} style={{ width: `${Math.min(100, (used / LAB_ROOM_WEEKLY_PERIODS) * 100)}%` }} />
                      </div>

                      <div className="mt-2 flex flex-wrap gap-1">
                        {allocations.length === 0 ? <span className="text-[0.7143rem] text-slate-400">All {LAB_ROOM_WEEKLY_PERIODS} periods free</span> : allocations.map(a => (
                          <span key={a.subjectId} className="rounded-md bg-slate-50 px-1.5 py-0.5 text-[0.6786rem] font-600 text-slate-600" title={`${plural(a.periods, 'period')} reserved by ${subjectById.get(a.subjectId)?.name ?? a.subjectId}`}>
                            {subjectById.get(a.subjectId)?.code ?? a.subjectId} · {a.periods}
                          </span>
                        ))}
                      </div>

                      <div className="mt-2 flex items-center justify-between gap-2 border-t border-slate-100 pt-2">
                        <label className="flex items-center gap-1.5 text-[0.7143rem] font-600 text-slate-500">
                          Seats
                          <SeatInput lab={l} disabled={busy} onSave={c => saveSeats(l, c)} />
                        </label>
                        <button title={`Remove ${l.name}`} onClick={() => removeRoom(l)} className="rounded p-1 text-slate-400 hover:bg-rose-100 hover:text-rose-600"><Trash2 className="h-3.5 w-3.5" /></button>
                      </div>

                      <button onClick={() => setOpenRoom(isOpenRoom ? null : l.id)} className="mt-2 inline-flex items-center gap-1 text-[0.7143rem] font-700 text-slate-500 hover:text-slate-700">
                        <ChevronDown className={`h-3 w-3 transition-transform ${isOpenRoom ? 'rotate-180' : ''}`} /> Teachers, slots &amp; incharges
                      </button>
                      {isOpenRoom && (
                        <div className="mt-2 space-y-2 rounded-lg bg-slate-50 p-2">
                          <div className="grid grid-cols-2 gap-2">
                            <label className="text-[0.6786rem] font-700 uppercase tracking-wider text-slate-500">
                              Teachers / lab
                              <select value={l.teachersPerLab ?? 2} disabled={busy} onChange={e => saveLabSettings(l, { teachersPerLab: Number(e.target.value) })}
                                className="mt-0.5 w-full rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 focus:border-[color:var(--c-600)] focus:outline-none">
                                {[1, 2, 3, 4].map(n => <option key={n} value={n}>{n} teacher{n > 1 ? 's' : ''}</option>)}
                              </select>
                            </label>
                            <label className="text-[0.6786rem] font-700 uppercase tracking-wider text-slate-500">
                              Slots / room
                              <select value={l.slotsPerLab ?? 1} disabled={busy} onChange={e => saveLabSettings(l, { slotsPerLab: Number(e.target.value) })}
                                className="mt-0.5 w-full rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 focus:border-[color:var(--c-600)] focus:outline-none">
                                {[1, 2, 3, 4].map(n => <option key={n} value={n}>{n} slot{n > 1 ? 's' : ''}</option>)}
                              </select>
                            </label>
                          </div>
                          <div className="space-y-1">
                            <span className="block text-[0.6786rem] font-700 uppercase tracking-wider text-slate-500">Lab incharges (1 to 3)</span>
                            {[0, 1, 2].map(slotIdx => {
                              const curFid = incharges[slotIdx] ?? ''
                              return (
                                <select key={slotIdx} value={curFid} disabled={busy}
                                  aria-label={`Lab incharge ${slotIdx + 1} for ${l.name}`}
                                  onChange={e => {
                                    const fid = e.target.value
                                    const next = [...incharges]
                                    if (fid) next[slotIdx] = fid
                                    else next.splice(slotIdx, 1)
                                    saveLabSettings(l, { labIncharges: next.filter(Boolean) })
                                  }}
                                  className="w-full rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 focus:border-[color:var(--c-600)] focus:outline-none">
                                  <option value="">Incharge {slotIdx + 1}: not assigned</option>
                                  {teachers.map(t => <option key={t.id} value={t.id}>{t.name}{t.designation ? ` (${t.designation})` : ''}</option>)}
                                </select>
                              )
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>

              {labs.length > 0 && labs.some(l => seatsOf(l) == null) && (
                <p className="mt-3 text-[0.75rem] text-amber-700">{labs.filter(l => seatsOf(l) == null).length} room(s) have no seat count; classes are allowed there until seats are set.</p>
              )}
            </div>

            <p className="px-1 text-[0.7143rem] leading-snug text-slate-400">
              A room carries {LAB_ROOM_WEEKLY_PERIODS} periods a week. Only the periods a subject needs are reserved; the rest stay free for other subjects. Labs are counted in whole 2/3-period blocks. The timetable generator checks the exact slots; this screen checks that the week's periods fit.
            </p>
          </aside>
        </div>
      )}
    </div>
  )
}
