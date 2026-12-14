import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { Clock, Plus, Trash2, X, Pin, Check, FileSpreadsheet, Pencil } from 'lucide-react'
import { api, type Lab, type Period, type PinnedSlot, type ScheduleConfig, type Section, type SetupSubject } from '../api'
import { toUserMessage } from '../errors'
import ImportWizard from './ImportWizard'

type GridCol = { kind: 'period'; p: Period } | { kind: 'break'; label: string }
type LabRoomMode = 'whole' | 'split' | 'batch'

function buildColumns(periods: Period[]): GridCol[] {
  const sorted = [...periods].sort((a, b) => a.index - b.index)
  const out: GridCol[] = []
  let prev: Period | null = null
  for (const p of sorted) {
    if (!p.schedulable) { out.push({ kind: 'break', label: p.label }); prev = null; continue }
    if (prev && prev.end !== p.start) out.push({ kind: 'break', label: prev.end < '12:00' ? 'Tea' : 'Lunch' })
    out.push({ kind: 'period', p })
    prev = p
  }
  return out
}

function schedulableFrom(startIndex: number, periods: Period[]): number[] {
  const sorted = periods.filter(p => p.schedulable).sort((a, b) => a.index - b.index)
  const startPos = sorted.findIndex(p => p.index === startIndex)
  return startPos === -1 ? [startIndex] : sorted.slice(startPos).map(p => p.index)
}

function breakCrossingLabel(startIndex: number, endIndex: number, periods: Period[]): string | null {
  const sorted = periods
    .filter(p => p.schedulable && p.index >= startIndex && p.index <= endIndex)
    .sort((a, b) => a.index - b.index)
  const breaks: string[] = []
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].start !== sorted[i - 1].end) breaks.push(sorted[i - 1].end < '12:00' ? 'Tea Break' : 'Lunch Break')
  }
  return breaks.length > 0 ? breaks.join(' & ') : null
}

const dayName = (d: string) => d.charAt(0) + d.slice(1).toLowerCase()
const normBatch = (b: string | null | undefined) => (b ?? '').trim().toUpperCase().replace(/^BATCH\s*|^B(?=\d)/, '')
const isLibSub = (sub?: SetupSubject | null) =>
  Boolean(sub && ((sub.shortName ?? '').trim().toUpperCase() === 'LIB' || /^LIBRARY/i.test(sub.code) || /\bLIBRARY\b/i.test(sub.name)))

function isSharedSplitPair(a: PinnedSlot, b: PinnedSlot): boolean {
  if (a.blockType !== 'LAB' || b.blockType !== 'LAB') return false
  if (a.subjectId !== b.subjectId || a.day !== b.day || a.startPeriod !== b.startPeriod || a.endPeriod !== b.endPeriod) return false
  const ba = normBatch(a.batch), bb = normBatch(b.batch)
  if ((ba !== '1' && ba !== '2') || (bb !== '1' && bb !== '2') || ba === bb) return false
  return Boolean(a.labId && b.labId && a.labId !== b.labId)
}

function pinSignature(list: PinnedSlot[]): string {
  return JSON.stringify(
    [...list]
      .map(p => `${p.subjectId}|${p.day}|${p.startPeriod}-${p.endPeriod}|${p.blockType}|${normBatch(p.batch)}|${p.labId ?? ''}`)
      .sort()
  )
}

interface PinnedSlotsPanelProps {
  section: Section
  subjects: SetupSubject[]
  labs: Lab[]
  config: ScheduleConfig
  onClose: () => void
  onSaved?: () => void
  say: (ok: boolean, text: string) => void
}

export default function PinnedSlotsPanel({
  section,
  subjects,
  labs,
  config,
  onClose,
  onSaved,
  say,
}: PinnedSlotsPanelProps) {
  const [pinned, setPinned] = useState<PinnedSlot[]>([])
  const [savedSig, setSavedSig] = useState<string>('[]')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [selectedCell, setSelectedCell] = useState<{ day: string; period: number } | null>(null)
  const [showImport, setShowImport] = useState(false)
  const [editingIds, setEditingIds] = useState<number[]>([])

  // Form state
  const [subjectId, setSubjectId] = useState<string>('')
  const [blockType, setBlockType] = useState<'THEORY' | 'LAB'>('THEORY')
  const [blockLength, setBlockLength] = useState<number>(3)
  const [roomMode, setRoomMode] = useState<LabRoomMode>('whole')
  const [batch, setBatch] = useState<string>('1')
  const [labId, setLabId] = useState<string>('')
  const [labId2, setLabId2] = useState<string>('')

  const subjectLabBlock = useCallback((sub?: SetupSubject) => {
    if (!sub || sub.labPeriods <= 0) return 3
    return sub.labBlock ?? sub.labBlockLengths?.[0] ?? (sub.labPeriods === 4 ? 2 : Math.min(3, sub.labPeriods))
  }, [])

  const subjectTheoryBlock = useCallback((sub?: SetupSubject) => {
    if (!sub || sub.theoryPeriods <= 0) return 1
    if (sub.theoryBlock && sub.theoryBlock > 1) return Math.min(sub.theoryBlock, sub.theoryPeriods)
    if (sub.labPeriods === 0 && sub.theoryPeriods === 2) return 2
    return 1
  }, [])

  const allowedDurationsFor = useCallback((type: 'THEORY' | 'LAB', sub: SetupSubject | undefined, availCount: number): number[] => {
    if (type === 'LAB') return [3, 2].filter(n => n <= availCount)
    const maxCap = Math.min(availCount, sub ? Math.max(1, Math.min(4, sub.theoryPeriods || 1)) : 1)
    return Array.from({ length: maxCap }, (_, idx) => idx + 1)
  }, [])

  const defaultLabsForSubject = useCallback((sub?: SetupSubject): [string, string] => {
    const secRooms = (sub?.labRooms ?? []).filter(r => r.sectionId === section.id).map(r => r.labId)
    const globalRooms = (sub?.labRooms ?? []).filter(r => !r.sectionId).map(r => r.labId)
    const ordered = [...new Set([...secRooms, ...globalRooms, ...(sub?.labIds ?? []), ...labs.map(l => l.id)])]
    return [ordered[0] ?? '', ordered[1] ?? ordered[0] ?? '']
  }, [labs, section.id])

  const cols = useMemo(() => buildColumns(config.periods), [config])
  const days = config.workingDays
  const sectionSubjects = useMemo(
    () => subjects.filter(s => !s.sectionIds || s.sectionIds.includes(section.id)),
    [subjects, section]
  )
  const isDirty = useMemo(() => pinSignature(pinned) !== savedSig, [pinned, savedSig])

  const loadPinned = useCallback(() => {
    setLoading(true)
    api.setup.pinnedSlots(section.semester ?? undefined)
      .then(all => {
        const mine = all.filter(p => p.sectionId === section.id)
        setPinned(mine)
        setSavedSig(pinSignature(mine))
        setLoading(false)
      })
      .catch(err => {
        say(false, toUserMessage(err, 'Could not load pinned slots.'))
        setLoading(false)
      })
  }, [section, say])

  useEffect(() => { loadPinned() }, [loadPinned])

  const slotMap = useMemo(() => {
    const map = new Map<string, PinnedSlot[]>()
    for (const p of pinned) {
      for (let i = p.startPeriod; i <= p.endPeriod; i++) {
        const key = `${p.day}:${i}`
        map.set(key, [...(map.get(key) ?? []), p])
      }
    }
    return map
  }, [pinned])

  // Summary strip of key pinnable subjects (labs, Library, and multi-period theory blocks)
  const trackedSubjects = useMemo(() => {
    const splitDupes = new Set<PinnedSlot>()
    for (let i = 0; i < pinned.length; i++) {
      for (let j = i + 1; j < pinned.length; j++) {
        if (isSharedSplitPair(pinned[i], pinned[j])) splitDupes.add(pinned[j])
      }
    }
    return sectionSubjects
      .filter(s => s.labPeriods > 0 || isLibSub(s) || subjectTheoryBlock(s) > 1)
      .map(s => {
        const myPins = pinned.filter(p => p.subjectId === s.id && !splitDupes.has(p))
        const pinnedCount = myPins.reduce((n, p) => n + (p.endPeriod - p.startPeriod + 1), 0)
        const hasPairedBatches = s.labPeriods > 0 && myPins.some(p => normBatch(p.batch) === '1') && myPins.some(p => normBatch(p.batch) === '2')
        const target = s.labPeriods > 0 ? (hasPairedBatches ? s.labPeriods * 2 : s.labPeriods) : (isLibSub(s) ? 1 : s.theoryPeriods)
        return { sub: s, pinnedCount, target }
      })
  }, [sectionSubjects, pinned, subjectTheoryBlock])

  const applySubjectDefaults = useCallback((sid: string, availLen: number, keepMode?: LabRoomMode) => {
    setSubjectId(sid)
    const sub = sectionSubjects.find(s => s.id === sid)
    if (!sub) return
    const isLab = sub.deliveryType === 'LAB' || (sub.labPeriods > 0 && sub.theoryPeriods === 0)
    const nextType = isLab ? 'LAB' : 'THEORY'
    setBlockType(nextType)
    if (nextType === 'LAB') {
      const preferred = subjectLabBlock(sub)
      setBlockLength(availLen >= 2 ? Math.min(preferred, availLen) : preferred)
      const [r1, r2] = defaultLabsForSubject(sub)
      setLabId(r1)
      setLabId2(r2)
      if (!keepMode) setRoomMode('whole')
    } else {
      setBlockLength(Math.min(subjectTheoryBlock(sub), availLen))
    }
  }, [sectionSubjects, subjectLabBlock, subjectTheoryBlock, defaultLabsForSubject])

  const startEditingPins = (group: PinnedSlot[]) => {
    if (group.length === 0) return
    const first = group[0]
    setEditingIds(group.map(p => p.id))
    setSubjectId(first.subjectId)
    setBlockType(first.blockType)
    setBlockLength(first.endPeriod - first.startPeriod + 1)
    setSelectedCell({ day: first.day, period: first.startPeriod })
    if (group.length === 2 && isSharedSplitPair(group[0], group[1])) {
      const b1 = normBatch(group[0].batch) === '1' ? group[0] : group[1]
      const b2 = b1 === group[0] ? group[1] : group[0]
      setRoomMode('split')
      setLabId(b1.labId ?? '')
      setLabId2(b2.labId ?? '')
    } else if (normBatch(first.batch)) {
      setRoomMode('batch')
      setBatch(normBatch(first.batch))
      setLabId(first.labId ?? '')
    } else {
      setRoomMode('whole')
      const [r1, r2] = defaultLabsForSubject(sectionSubjects.find(s => s.id === first.subjectId))
      setLabId(first.labId ?? r1)
      setLabId2(r2)
    }
  }

  const handleCellClick = (day: string, period: number) => {
    const existing = slotMap.get(`${day}:${period}`) ?? []
    setSelectedCell({ day, period })
    setEditingIds([])
    const avail = schedulableFrom(period, config.periods)

    if (existing.length > 0) {
      // Single whole-class or shared-room split: jump right into editing it (keeps Remove too)
      if (existing.length === 2 && isSharedSplitPair(existing[0], existing[1])) {
        startEditingPins(existing)
        return
      }
      const first = existing[0]
      const exBatch = existing.length === 1 ? normBatch(first.batch) : ''
      if (exBatch === '1' || exBatch === '2') {
        // Pre-fill partner batch when 1 batch is already placed (paired rotation OR second room)
        const firstLen = first.endPeriod - first.startPeriod + 1
        setRoomMode('batch')
        setBatch(exBatch === '1' ? '2' : '1')
        setBlockType('LAB')
        setBlockLength(firstLen)
        const partnerSub = sectionSubjects.find(s => s.id !== first.subjectId && s.labPeriods === firstLen)
          ?? sectionSubjects.find(s => s.id === first.subjectId)
        if (partnerSub) {
          setSubjectId(partnerSub.id)
          const [r1, r2] = defaultLabsForSubject(partnerSub)
          setLabId(first.labId === r1 && r2 !== r1 ? r2 : r1)
        }
        return
      }
      startEditingPins([first])
      return
    }

    setRoomMode('whole')
    const curSub = sectionSubjects.find(s => s.id === subjectId)
    if (curSub) {
      applySubjectDefaults(curSub.id, avail.length)
    } else if (sectionSubjects.length > 0) {
      applySubjectDefaults(sectionSubjects[0].id, avail.length)
    }
  }

  const addOrUpdatePin = () => {
    if (!selectedCell || !subjectId) return
    const sub = sectionSubjects.find(s => s.id === subjectId)
    if (!sub) return

    const startP = selectedCell.period
    const avail = schedulableFrom(startP, config.periods)
    const allowed = allowedDurationsFor(blockType, sub, avail.length)
    if (allowed.length === 0) {
      say(false, `Cannot start a ${blockType === 'LAB' ? 'lab' : 'multi-period'} block at P${startP} (no trailing periods remaining).`)
      return
    }
    const len = allowed.includes(blockLength) ? blockLength : allowed[0]
    const endP = startP + len - 1

    const validPeriods = config.periods.filter(p => p.schedulable).map(p => p.index)
    for (let p = startP; p <= endP; p++) {
      if (!validPeriods.includes(p)) {
        say(false, `Period ${p} is not a schedulable period.`)
        return
      }
    }

    const activeMode: LabRoomMode = blockType === 'LAB' ? roomMode : 'whole'
    if (blockType === 'LAB') {
      if (!labId) { say(false, 'Please choose a lab room.'); return }
      if (activeMode === 'split' && (!labId2 || labId2 === labId)) {
        say(false, 'Choose two different lab rooms for Batch 1 and Batch 2.')
        return
      }
    }

    // Check collisions ignoring any pins currently being edited
    const editSet = new Set(editingIds)
    const desiredBatches = activeMode === 'split' ? ['1', '2'] : activeMode === 'batch' ? [normBatch(batch) || '1'] : ['']
    const desiredRooms = activeMode === 'split' ? [labId, labId2] : blockType === 'LAB' ? [labId] : []

    for (let p = startP; p <= endP; p++) {
      const existing = (slotMap.get(`${selectedCell.day}:${p}`) ?? []).filter(ex => !editSet.has(ex.id))
      for (const bCode of desiredBatches) {
        const clash = existing.find(ex => {
          const eb = normBatch(ex.batch)
          return !eb || !bCode || eb === bCode
        })
        if (clash) {
          say(false, `Period ${p} on ${dayName(selectedCell.day)} is already occupied${bCode ? ` for Batch ${bCode}` : ''}.`)
          return
        }
      }
      for (const room of desiredRooms) {
        if (existing.some(ex => ex.blockType === 'LAB' && ex.labId === room)) {
          say(false, `Room ${room} is already pinned on ${dayName(selectedCell.day)} P${p}.`)
          return
        }
      }
    }

    const baseId = Date.now() + Math.floor(Math.random() * 1000)
    const nextPins: PinnedSlot[] = activeMode === 'split'
      ? [
          { id: baseId, sectionId: section.id, subjectId, day: selectedCell.day, startPeriod: startP, endPeriod: endP, blockType: 'LAB', batch: '1', labId },
          { id: baseId + 1, sectionId: section.id, subjectId, day: selectedCell.day, startPeriod: startP, endPeriod: endP, blockType: 'LAB', batch: '2', labId: labId2 },
        ]
      : [{
          id: baseId,
          sectionId: section.id,
          subjectId,
          day: selectedCell.day,
          startPeriod: startP,
          endPeriod: endP,
          blockType,
          batch: blockType === 'LAB' && activeMode === 'batch' ? (normBatch(batch) || '1') : null,
          labId: blockType === 'LAB' ? labId : null,
        }]

    setPinned(prev => [...prev.filter(p => !editSet.has(p.id)), ...nextPins])
    setEditingIds([])
    setSelectedCell(null)
  }

  const removePins = (toRemove: PinnedSlot[]) => {
    const rmSet = new Set(toRemove.map(p => p.id))
    setPinned(prev => prev.filter(p => !rmSet.has(p.id)))
    setEditingIds([])
    setSelectedCell(null)
  }

  const saveAll = async () => {
    setBusy(true)
    try {
      const payload = pinned.map(p => ({
        subjectId: p.subjectId,
        day: p.day,
        startPeriod: p.startPeriod,
        endPeriod: p.endPeriod,
        blockType: p.blockType,
        batch: p.batch ?? null,
        labId: p.labId ?? null,
      }))
      await api.setup.setPinnedSlots(section.id, payload)
      say(true, `Pinned periods for ${section.name || section.id} saved.`)
      onSaved?.()
      onClose()
    } catch (err) {
      say(false, toUserMessage(err, 'Failed to save pinned slots.'))
    } finally {
      setBusy(false)
    }
  }

  const clearDraft = () => {
    setPinned([])
    setEditingIds([])
    setSelectedCell(null)
  }

  // Group simultaneous pins in selected cell so shared-room splits display cleanly together
  const selectedGroups = useMemo(() => {
    if (!selectedCell) return [] as PinnedSlot[][]
    const raw = slotMap.get(`${selectedCell.day}:${selectedCell.period}`) ?? []
    const groups: PinnedSlot[][] = []
    const used = new Set<number>()
    for (let i = 0; i < raw.length; i++) {
      if (used.has(i)) continue
      const p1 = raw[i]
      const j = raw.findIndex((p2, idx) => idx > i && !used.has(idx) && isSharedSplitPair(p1, p2))
      if (j >= 0) {
        used.add(i); used.add(j)
        const pair = [p1, raw[j]].sort((a, b) => normBatch(a.batch).localeCompare(normBatch(b.batch)))
        groups.push(pair)
      } else {
        used.add(i)
        groups.push([p1])
      }
    }
    return groups
  }, [selectedCell, slotMap])

  const activeTotalPeriods = useMemo(() => {
    const dupes = new Set<PinnedSlot>()
    for (let i = 0; i < pinned.length; i++) {
      for (let j = i + 1; j < pinned.length; j++) if (isSharedSplitPair(pinned[i], pinned[j])) dupes.add(pinned[j])
    }
    const unique = pinned.filter(p => !dupes.has(p))
    return { blocks: unique.length, periods: unique.reduce((s, p) => s + (p.endPeriod - p.startPeriod + 1), 0) }
  }, [pinned])

  return createPortal(
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-label="Pinned periods"
        className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3 border-b border-slate-100 flex items-center justify-between gap-3 bg-slate-50/60">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[color:var(--c-600)]/10 text-[color:var(--c-600)] flex items-center justify-center shrink-0">
              <Pin className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-700 text-slate-800 truncate">
                  Pinned periods · {section.name || section.id}
                </h2>
                {isDirty && (
                  <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[0.65rem] font-700 shrink-0">
                    Unsaved changes
                  </span>
                )}
              </div>
              <p className="text-[0.72rem] text-slate-500 truncate">
                Lock fixed lab rooms (whole class, shared 2-room B1+B2, or paired batches), Library, or continuous blocks.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowImport(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-amber-500/40 text-amber-800 hover:bg-amber-50 text-xs font-700 transition"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" /> Import Excel
            </button>
            <button onClick={onClose} aria-label="Close" className="p-1.5 rounded-md text-slate-400 hover:text-slate-600 hover:bg-slate-100">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Content */}
        <div className="p-5 flex-1 overflow-y-auto space-y-3.5">
          {loading ? (
            <div className="py-12 text-center text-xs text-slate-400 font-500">Loading pinned periods…</div>
          ) : (
            <>
              {/* Quick subject requirement checklist */}
              {trackedSubjects.length > 0 && (
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[0.68rem] font-700 uppercase tracking-wider text-slate-400 mr-1">Subjects:</span>
                  {trackedSubjects.map(({ sub, pinnedCount, target }) => {
                    const done = pinnedCount >= target
                    const active = subjectId === sub.id
                    return (
                      <button
                        key={sub.id}
                        type="button"
                        onClick={() => applySubjectDefaults(sub.id, selectedCell ? schedulableFrom(selectedCell.period, config.periods).length : 3)}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[0.7rem] font-600 border transition ${
                          done
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                            : active
                            ? 'bg-[color:var(--c-600)]/10 border-[color:var(--c-600)]/40 text-[color:var(--c-700)]'
                            : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                        }`}
                        title={`${sub.code} · ${sub.name} (${pinnedCount}/${target}p pinned)`}
                      >
                        {done && <Check className="w-3 h-3 text-emerald-600" />}
                        <span>{sub.shortName || sub.code}</span>
                        <span className="opacity-70">{pinnedCount}/{target}p</span>
                      </button>
                    )
                  })}
                </div>
              )}

              {/* Weekly timetable grid with contiguous colSpan merging (stopping cleanly at breaks) */}
              <div className="overflow-x-auto border border-slate-200 rounded-xl bg-white shadow-sm p-2.5">
                <table className="border-separate border-spacing-1 text-[0.75rem] w-full table-fixed" style={{ minWidth: 680 }}>
                  <thead>
                    <tr>
                      <th className="w-12 text-left pl-2 font-700 text-slate-400 uppercase text-[0.65rem]">Day</th>
                      {cols.map((c, i) =>
                        c.kind === 'break' ? (
                          <th key={`b${i}`} className="w-5 font-600 text-slate-400">
                            <span className="block [writing-mode:vertical-rl] rotate-180 mx-auto text-[0.58rem] tracking-wider uppercase">
                              {c.label}
                            </span>
                          </th>
                        ) : (
                          <th key={c.p.index} className="text-center pb-1">
                            <span className="block font-700 text-slate-700 text-xs">P{c.p.index}</span>
                            <span className="block text-[0.6rem] text-slate-400 font-500">{c.p.start}</span>
                          </th>
                        )
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {days.map(day => {
                      const skipUntil = new Set<number>()
                      return (
                        <tr key={day}>
                          <th className="text-left pl-2 font-700 text-slate-700 text-xs">{dayName(day)}</th>
                          {cols.map((c, ci) => {
                            if (c.kind === 'break') return <td key={`b${ci}`} className="bg-slate-100/70 rounded" />
                            if (skipUntil.has(c.p.index)) return null

                            const k = `${day}:${c.p.index}`
                            const cellPins = slotMap.get(k) ?? []
                            const cellSig = cellPins.map(p => p.id).sort().join(',')

                            // Merge contiguous periods with the exact same pin set, stopping at Tea/Lunch break
                            let span = 1
                            if (cellPins.length > 0) {
                              while (ci + span < cols.length) {
                                const nextCol = cols[ci + span]
                                if (nextCol.kind !== 'period') break
                                const nextPins = slotMap.get(`${day}:${nextCol.p.index}`) ?? []
                                if (nextPins.map(p => p.id).sort().join(',') !== cellSig) break
                                skipUntil.add(nextCol.p.index)
                                span++
                              }
                            }

                            const maxSpanEnd = cellPins.reduce((m, p) => Math.max(m, p.endPeriod), c.p.index)
                            const isSelected = Boolean(
                              selectedCell && selectedCell.day === day &&
                              selectedCell.period >= c.p.index && selectedCell.period < c.p.index + span
                            )

                            if (cellPins.length === 0) {
                              return (
                                <td key={k} className="p-0.5">
                                  <button
                                    type="button"
                                    onClick={() => handleCellClick(day, c.p.index)}
                                    className={`w-full h-11 rounded-lg border border-dashed text-slate-300 hover:text-slate-500 hover:border-slate-300 hover:bg-slate-50 transition flex items-center justify-center ${
                                      isSelected ? 'border-[color:var(--c-600)] bg-[color:var(--c-600)]/5 text-[color:var(--c-600)]' : 'border-slate-200'
                                    }`}
                                  >
                                    {isSelected ? <Check className="w-3.5 h-3.5" /> : <Plus className="w-3 h-3 opacity-50" />}
                                  </button>
                                </td>
                              )
                            }

                            const isSharedPair = cellPins.length === 2 && isSharedSplitPair(cellPins[0], cellPins[1])
                            const isPairedDiff = cellPins.length > 1 && !isSharedPair
                            const first = cellPins[0]
                            const sub = subjects.find(s => s.id === first.subjectId)
                            const isLib = !isPairedDiff && isLibSub(sub)
                            const isContinuation = cellPins.some(p => p.startPeriod < c.p.index)
                            const rangeText = first.endPeriod > first.startPeriod ? `P${first.startPeriod}–${maxSpanEnd}` : `P${first.startPeriod}`

                            if (isPairedDiff) {
                              return (
                                <td key={k} colSpan={span} className="p-0.5">
                                  <button
                                    type="button"
                                    onClick={() => handleCellClick(day, c.p.index)}
                                    className={`w-full h-11 rounded-lg border text-left px-1.5 py-0.5 flex flex-col justify-center gap-0.5 bg-amber-50 border-amber-300 text-amber-950 hover:border-amber-500 transition overflow-hidden ${isSelected ? 'ring-2 ring-[color:var(--c-600)]' : ''}`}
                                    title={cellPins.map(cp => {
                                      const cs = subjects.find(s => s.id === cp.subjectId)
                                      return `${cp.batch ? `B${normBatch(cp.batch)} ` : ''}${cs?.shortName || cs?.code || cp.subjectId}${cp.labId ? ` (${cp.labId})` : ''}`
                                    }).join(' | ')}
                                  >
                                    {cellPins.slice(0, 2).map(cp => {
                                      const cs = subjects.find(s => s.id === cp.subjectId)
                                      return (
                                        <div key={cp.id} className="flex items-center justify-between w-full text-[0.62rem] font-700 leading-tight truncate">
                                          <span className="truncate">{cp.batch ? `B${normBatch(cp.batch)} ` : ''}{cs?.shortName || cs?.code || cp.subjectId}</span>
                                          {cp.labId && <span className="opacity-70 ml-1 shrink-0 font-600">{cp.labId}</span>}
                                        </div>
                                      )
                                    })}
                                  </button>
                                </td>
                              )
                            }

                            const orderedPair = isSharedPair
                              ? [...cellPins].sort((a, b) => normBatch(a.batch).localeCompare(normBatch(b.batch)))
                              : [first]
                            const badgeLabel = isLib ? 'LIB' : first.blockType === 'LAB' ? 'LAB' : 'THEORY'
                            const metaText = isSharedPair
                              ? orderedPair.map(p => `B${normBatch(p.batch)} ${p.labId ?? ''}`).join(' · ')
                              : first.blockType === 'LAB'
                              ? [normBatch(first.batch) ? `B${normBatch(first.batch)}` : null, first.labId].filter(Boolean).join(' · ') || 'Lab'
                              : isLib ? 'Library' : 'Fixed block'

                            return (
                              <td key={k} colSpan={span} className="p-0.5">
                                <button
                                  type="button"
                                  onClick={() => handleCellClick(day, c.p.index)}
                                  className={`w-full h-11 rounded-lg border text-left px-2 py-1 flex flex-col justify-between transition overflow-hidden ${
                                    first.blockType === 'LAB'
                                      ? 'bg-amber-50/90 border-amber-200 text-amber-950 hover:border-amber-400'
                                      : isLib
                                      ? 'bg-emerald-50/90 border-emerald-200 text-emerald-950 hover:border-emerald-400'
                                      : 'bg-indigo-50/90 border-indigo-200 text-indigo-950 hover:border-indigo-400'
                                  } ${isSelected ? 'ring-2 ring-[color:var(--c-600)]' : ''}`}
                                  title={`${sub?.code ?? ''} ${sub?.name || first.subjectId} (${rangeText})${isSharedPair ? ` · ${metaText}` : first.labId ? ` @ ${first.labId}` : ''}`}
                                >
                                  <div className="flex items-center justify-between gap-1 w-full">
                                    <span className="font-700 text-[0.7rem] truncate">
                                      {sub?.shortName || sub?.code || first.subjectId}
                                    </span>
                                    <span className="text-[0.55rem] px-1 py-0.2 rounded font-700 uppercase bg-white/80 text-current shrink-0">
                                      {isContinuation ? 'cont.' : badgeLabel}
                                    </span>
                                  </div>
                                  <div className="flex items-center justify-between gap-1 w-full text-[0.625rem] opacity-80">
                                    <span className="truncate">{metaText}</span>
                                    {!isContinuation && first.endPeriod > first.startPeriod && (
                                      <span className="font-600 shrink-0">{rangeText}</span>
                                    )}
                                  </div>
                                </button>
                              </td>
                            )
                          })}
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>

              {/* Action / Edit Panel */}
              {selectedCell && (() => {
                const chosenSub = sectionSubjects.find(s => s.id === subjectId)
                const subPreferredRooms = new Set(chosenSub?.labRooms?.map(r => r.labId) ?? chosenSub?.labIds ?? [])
                const orderedLabs = [
                  ...labs.filter(l => subPreferredRooms.has(l.id)),
                  ...labs.filter(l => !subPreferredRooms.has(l.id)),
                ]
                const avail = schedulableFrom(selectedCell.period, config.periods)
                const allowedLengths = allowedDurationsFor(blockType, chosenSub, avail.length)
                const showBatchOption = selectedGroups.length === 0 || editingIds.length > 0 || selectedGroups.some(g => g.length === 1 && !!normBatch(g[0].batch))
                const showWholeAndSplit = selectedGroups.length === 0 || editingIds.length > 0

                return (
                  <div className="border border-slate-200 rounded-xl p-4 bg-slate-50/70 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Clock className="w-4 h-4 text-[color:var(--c-600)]" />
                        <h4 className="text-xs font-700 text-slate-800">
                          {dayName(selectedCell.day)} · Period {selectedCell.period}
                          {editingIds.length > 0 && <span className="ml-2 text-[color:var(--c-600)]">(Editing pin)</span>}
                        </h4>
                      </div>
                      <button
                        type="button"
                        onClick={() => { setSelectedCell(null); setEditingIds([]) }}
                        className="text-xs text-slate-500 hover:text-slate-700 font-600"
                      >
                        Close
                      </button>
                    </div>

                    {selectedGroups.length > 0 && (
                      <div className="space-y-1.5">
                        {selectedGroups.map((grp, gi) => {
                          const rep = grp[0]
                          const s = subjects.find(x => x.id === rep.subjectId)
                          const isPair = grp.length === 2 && isSharedSplitPair(grp[0], grp[1])
                          const roomInfo = isPair
                            ? grp.map(p => `B${normBatch(p.batch)}:${p.labId ?? ''}`).join(' + ')
                            : [normBatch(rep.batch) ? `Batch ${normBatch(rep.batch)}` : null, rep.labId].filter(Boolean).join(' · ')
                          return (
                            <div key={gi} className="flex items-center justify-between gap-2 bg-white border border-slate-200 rounded-lg px-3 py-2 text-xs">
                              <div className="flex items-center gap-2 flex-wrap min-w-0">
                                <span className="font-700 text-slate-800 truncate">{s?.code ?? rep.subjectId} · {s?.shortName || s?.name || rep.subjectId}</span>
                                <span className="text-slate-500 shrink-0">P{rep.startPeriod}{rep.endPeriod > rep.startPeriod ? `–P${rep.endPeriod}` : ''}</span>
                                {roomInfo && <span className="px-1.5 py-0.5 rounded bg-amber-100/80 text-amber-900 font-600 text-[0.68rem] shrink-0">{roomInfo}</span>}
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => startEditingPins(grp)}
                                  className="inline-flex items-center gap-1 text-xs text-slate-600 hover:text-slate-900 font-600 px-2 py-1 rounded hover:bg-slate-100"
                                >
                                  <Pencil className="w-3 h-3" /> Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={() => removePins(grp)}
                                  className="inline-flex items-center gap-1 text-xs text-rose-600 hover:text-rose-700 font-600 px-2 py-1 rounded hover:bg-rose-50"
                                >
                                  <Trash2 className="w-3.5 h-3.5" /> Remove
                                </button>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}

                    {showBatchOption && (
                      <div className="grid grid-cols-1 sm:grid-cols-6 gap-3">
                        <div className="sm:col-span-3">
                          <label className="block text-[0.68rem] font-700 text-slate-500 uppercase mb-1">Subject</label>
                          <select
                            value={subjectId}
                            onChange={e => applySubjectDefaults(e.target.value, avail.length, showWholeAndSplit ? undefined : roomMode)}
                            className="w-full border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs bg-white text-slate-800 focus:outline-none focus:border-[color:var(--c-600)]"
                          >
                            {sectionSubjects.map(s => (
                              <option key={s.id} value={s.id}>
                                {s.code} · {s.name} ({s.theoryPeriods}T + {s.labPeriods}L{s.labPeriods === 4 ? ' [2L+2L]' : ''})
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="sm:col-span-1">
                          <label className="block text-[0.68rem] font-700 text-slate-500 uppercase mb-1">Type</label>
                          <select
                            value={blockType}
                            onChange={e => {
                              const nextType = e.target.value as 'THEORY' | 'LAB'
                              setBlockType(nextType)
                              const availLen = avail.length || 3
                              if (nextType === 'LAB') {
                                const pref = subjectLabBlock(chosenSub)
                                setBlockLength(availLen >= 2 ? Math.min(pref, availLen) : pref)
                                if (!labId && chosenSub) {
                                  const [r1, r2] = defaultLabsForSubject(chosenSub)
                                  setLabId(r1); setLabId2(r2)
                                }
                              } else {
                                setBlockLength(Math.min(subjectTheoryBlock(chosenSub), availLen))
                              }
                            }}
                            className="w-full border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs bg-white text-slate-800 focus:outline-none focus:border-[color:var(--c-600)]"
                          >
                            <option value="THEORY">Theory / Lib</option>
                            <option value="LAB">Lab Block</option>
                          </select>
                        </div>

                        <div className="sm:col-span-2">
                          <label className="block text-[0.68rem] font-700 text-slate-500 uppercase mb-1">Duration</label>
                          {allowedLengths.length === 0 ? (
                            <div className="text-xs text-rose-600 bg-rose-50 border border-rose-200 rounded-lg p-2 leading-tight">
                              Not enough periods left from P{selectedCell.period}. Choose an earlier slot or switch to Theory.
                            </div>
                          ) : (
                            <select
                              value={allowedLengths.includes(blockLength) ? blockLength : allowedLengths[0]}
                              onChange={e => setBlockLength(Number(e.target.value))}
                              className="w-full border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs bg-white text-slate-800 focus:outline-none focus:border-[color:var(--c-600)]"
                            >
                              {allowedLengths.map(n => {
                                const endP = selectedCell.period + n - 1
                                const cross = n > 1 ? breakCrossingLabel(selectedCell.period, endP, config.periods) : null
                                return (
                                  <option key={n} value={n}>
                                    {n} {n === 1 ? 'Period' : 'Periods'} ({n === 1 ? `P${selectedCell.period}` : `P${selectedCell.period}–P${endP}`}{cross ? ` · across ${cross}` : ''})
                                  </option>
                                )
                              })}
                            </select>
                          )}
                        </div>

                        {blockType === 'LAB' && (
                          <>
                            <div className="sm:col-span-2">
                              <label className="block text-[0.68rem] font-700 text-slate-500 uppercase mb-1">Room allocation</label>
                              <select
                                value={roomMode}
                                onChange={e => setRoomMode(e.target.value as LabRoomMode)}
                                className="w-full border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs bg-white text-slate-800 focus:outline-none focus:border-[color:var(--c-600)]"
                              >
                                {showWholeAndSplit && <option value="whole">Whole class (1 room)</option>}
                                {showWholeAndSplit && <option value="split">Split 2 rooms (B1 + B2)</option>}
                                <option value="batch">Single batch (Paired / B1 / B2)</option>
                              </select>
                            </div>

                            {roomMode === 'split' ? (
                              <>
                                <div className="sm:col-span-2">
                                  <label className="block text-[0.68rem] font-700 text-slate-500 uppercase mb-1">Batch 1 Room</label>
                                  <select
                                    value={labId}
                                    onChange={e => setLabId(e.target.value)}
                                    className="w-full border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs bg-white text-slate-800 focus:outline-none focus:border-[color:var(--c-600)]"
                                  >
                                    {orderedLabs.map(l => (
                                      <option key={l.id} value={l.id}>{l.name || l.id}{subPreferredRooms.has(l.id) ? ' ★' : ''}</option>
                                    ))}
                                  </select>
                                </div>
                                <div className="sm:col-span-2">
                                  <label className="block text-[0.68rem] font-700 text-slate-500 uppercase mb-1">Batch 2 Room</label>
                                  <select
                                    value={labId2}
                                    onChange={e => setLabId2(e.target.value)}
                                    className="w-full border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs bg-white text-slate-800 focus:outline-none focus:border-[color:var(--c-600)]"
                                  >
                                    {orderedLabs.map(l => (
                                      <option key={l.id} value={l.id}>{l.name || l.id}{subPreferredRooms.has(l.id) ? ' ★' : ''}</option>
                                    ))}
                                  </select>
                                </div>
                              </>
                            ) : (
                              <>
                                <div className={roomMode === 'batch' ? 'sm:col-span-2' : 'sm:col-span-4'}>
                                  <label className="block text-[0.68rem] font-700 text-slate-500 uppercase mb-1">Lab Room</label>
                                  <select
                                    value={labId}
                                    onChange={e => setLabId(e.target.value)}
                                    className="w-full border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs bg-white text-slate-800 focus:outline-none focus:border-[color:var(--c-600)]"
                                  >
                                    {orderedLabs.map(l => (
                                      <option key={l.id} value={l.id}>{l.name || l.id}{subPreferredRooms.has(l.id) ? ' ★ mapped' : ''}</option>
                                    ))}
                                  </select>
                                </div>
                                {roomMode === 'batch' && (
                                  <div className="sm:col-span-2">
                                    <label className="block text-[0.68rem] font-700 text-slate-500 uppercase mb-1">Batch</label>
                                    <select
                                      value={batch}
                                      onChange={e => setBatch(e.target.value)}
                                      className="w-full border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs bg-white text-slate-800 focus:outline-none focus:border-[color:var(--c-600)]"
                                    >
                                      <option value="1">Batch 1</option>
                                      <option value="2">Batch 2</option>
                                    </select>
                                  </div>
                                )}
                              </>
                            )}
                          </>
                        )}

                        <div className="sm:col-span-6 flex justify-end gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => { setSelectedCell(null); setEditingIds([]) }}
                            className="px-3 py-1.5 text-xs text-slate-600 rounded-lg border border-slate-200 hover:bg-slate-100 font-600"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={allowedLengths.length === 0}
                            onClick={addOrUpdatePin}
                            className="px-4 py-1.5 text-xs bg-[color:var(--c-600)] text-white font-700 rounded-lg hover:bg-[color:var(--c-700)] shadow-2xs disabled:opacity-40"
                          >
                            {editingIds.length > 0 ? 'Update Pin' : 'Confirm Pin'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })()}

              {/* Legend & Summary */}
              <div className="flex items-center justify-between text-xs text-slate-500 border-t border-slate-100 pt-3 flex-wrap gap-2">
                <div className="flex items-center gap-3">
                  <span className="flex items-center gap-1.5">
                    <span className="w-3 h-3 rounded bg-indigo-100 border border-indigo-300 inline-block" /> Theory
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="w-3 h-3 rounded bg-amber-100 border border-amber-300 inline-block" /> Lab
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="w-3 h-3 rounded bg-emerald-100 border border-emerald-300 inline-block" /> Library
                  </span>
                </div>
                <div>
                  <span className="font-700 text-slate-700">{activeTotalPeriods.blocks}</span> pinned block{activeTotalPeriods.blocks === 1 ? '' : 's'} ({activeTotalPeriods.periods} total periods)
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-100 bg-slate-50/50 flex items-center justify-between">
          {pinned.length > 0 ? (
            <button
              disabled={busy}
              type="button"
              onClick={clearDraft}
              className="text-xs text-rose-600 hover:text-rose-700 font-600 px-3 py-1.5 rounded-lg border border-rose-200 hover:bg-rose-50 disabled:opacity-40"
            >
              Clear all pins
            </button>
          ) : <div />}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-1.5 rounded-lg border border-slate-200 text-xs font-600 text-slate-600 hover:bg-slate-100"
            >
              Cancel
            </button>
            <button
              disabled={busy || loading || !isDirty}
              type="button"
              onClick={saveAll}
              className="px-4 py-1.5 rounded-lg bg-[color:var(--c-600)] text-white text-xs font-700 hover:bg-[color:var(--c-700)] shadow-2xs disabled:opacity-40"
            >
              {busy ? 'Saving…' : 'Save pinned periods'}
            </button>
          </div>
        </div>

        {showImport && (
          <ImportWizard
            kind="pinned"
            onClose={() => setShowImport(false)}
            onDone={() => {
              setShowImport(false)
              loadPinned()
              onSaved?.()
            }}
          />
        )}
      </div>
    </div>,
    document.body
  )
}
