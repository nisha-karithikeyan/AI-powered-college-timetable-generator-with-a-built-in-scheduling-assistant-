import React, { useEffect, useMemo, useState } from 'react'
import { Layers, Plus, Trash2, Check, AlertCircle, RotateCcw, Users, Info } from 'lucide-react'
import { api, type SetupSubject, type Section, type ElectiveBasketGroup } from '../api'
import { toUserMessage } from '../errors'

const CATEGORIES = ['PROFESSIONAL_ELECTIVE', 'OPEN_ELECTIVE'] as const
type Category = (typeof CATEGORIES)[number]

interface GroupState {
  id: string
  name: string
  sectionIds: string[]
  /** category -> one paper id per elective slot ('' until chosen) */
  choices: Record<string, string[]>
}

interface ElectiveBasketPanelProps {
  semester: string
  subjects: SetupSubject[]
  sections: Section[]
  say: (ok: boolean, text: string) => void
  onChanged: () => void
}

const letter = (id: string) => id.replace(/^Y\d(S\d)?-/, '')
const categoryLabel = (category: Category) =>
  category === 'PROFESSIONAL_ELECTIVE' ? 'Professional Elective' : 'Open Elective'

function categoryOf(raw: string | null | undefined): Category | null {
  const c = (raw ?? '').trim().toUpperCase().replace(/\s+/g, '_')
  if (c === 'PROFESSIONAL_ELECTIVE' || c === 'PE' || c === 'PROFESSIONAL') return 'PROFESSIONAL_ELECTIVE'
  if (c === 'OPEN_ELECTIVE' || c === 'OE' || c === 'OPEN') return 'OPEN_ELECTIVE'
  return null
}

/** Split sections into `count` contiguous groups (A–D / E–H), as evenly as possible. */
function splitSections(sections: Section[], count: number): string[][] {
  const ids = [...sections].sort((a, b) => a.id.localeCompare(b.id)).map(s => s.id)
  if (count <= 0 || ids.length === 0) return []
  const base = Math.floor(ids.length / count)
  const extra = ids.length % count
  const out: string[][] = []
  let at = 0
  for (let i = 0; i < count; i++) {
    const size = base + (i < extra ? 1 : 0)
    out.push(ids.slice(at, at + size))
    at += size
  }
  return out.filter(g => g.length > 0)
}

export default function ElectiveBasketPanel({
  semester,
  subjects,
  sections,
  say,
  onChanged,
}: ElectiveBasketPanelProps) {
  const isElectiveSemester = (['IV', 'V', 'VI', 'VII', 'VIII'] as string[]).includes(semester)

  const papers = useMemo(() => {
    const out: Record<Category, SetupSubject[]> = { PROFESSIONAL_ELECTIVE: [], OPEN_ELECTIVE: [] }
    for (const subject of subjects) {
      const category = categoryOf(subject.category)
      if (category) out[category].push(subject)
    }
    for (const category of CATEGORIES) out[category].sort((a, b) => a.code.localeCompare(b.code))
    return out
  }, [subjects])

  const hasElectives = CATEGORIES.some(category => papers[category].length > 0)

  // A semester normally has one Professional Elective slot (2 for Sem VII: PE III + PE IV) and/or one Open Elective
  // slot. The HOD can change this per category; every group then takes that many papers.
  const defaultSlots = useMemo<Record<Category, number>>(() => {
    const prof = papers.PROFESSIONAL_ELECTIVE.length === 0 ? 0 : semester === 'VII' ? 2 : 1
    const open = papers.OPEN_ELECTIVE.length === 0 ? 0 : 1
    return {
      PROFESSIONAL_ELECTIVE: Math.min(prof, papers.PROFESSIONAL_ELECTIVE.length),
      OPEN_ELECTIVE: Math.min(open, papers.OPEN_ELECTIVE.length),
    }
  }, [papers, semester])

  const [slots, setSlots] = useState<Record<Category, number>>(defaultSlots)
  const [groups, setGroups] = useState<GroupState[]>([])
  const [loading, setLoading] = useState(false)
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)

  const signature = useMemo(
    () =>
      [
        semester,
        sections.map(s => s.id).join(','),
        subjects
          .filter(s => categoryOf(s.category))
          .map(s => `${s.id}:${s.code}:${s.category}:${[...s.sectionIds].sort().join('+')}`)
          .join('|'),
      ].join('||'),
    [semester, sections, subjects],
  )

  const paperById = useMemo(() => new Map(subjects.map(s => [s.id, s])), [subjects])
  const paperPeriods = (p: SetupSubject) => (p.theoryPeriods || 0) + (p.labPeriods || 0)
  const paperSplit = (p: SetupSubject) => {
    const t = p.theoryPeriods || 0
    const l = p.labPeriods || 0
    return [t ? `${t}T` : '', l ? `${l}L` : ''].filter(Boolean).join(' + ') || '0'
  }

  /** Build a group's fixed-length choice arrays from whatever the server/current offerings gave us. */
  const makeChoices = (category: Category, length: number, existing: string[] | undefined): string[] => {
    const pool = papers[category]
    const ids = (existing ?? []).filter(id => pool.some(p => p.id === id))
    return Array.from({ length }, (_, i) => ids[i] ?? (pool.length === 1 && length === 1 ? pool[0].id : ''))
  }

  const normalizeGroup = (group: ElectiveBasketGroup, slotState: Record<Category, number>): GroupState => {
    const choices: Record<string, string[]> = {}
    for (const category of CATEGORIES) {
      if (slotState[category] > 0) choices[category] = makeChoices(category, slotState[category], group.choices?.[category])
    }
    return {
      id: group.id || `group-${Math.random().toString(36).slice(2, 8)}`,
      name: group.name || 'Group',
      sectionIds: [...new Set(group.sectionIds ?? [])],
      choices,
    }
  }

  /** The current subject→section offerings, used when no basket has been saved yet. */
  const groupsFromOfferings = (slotState: Record<Category, number>): GroupState[] => {
    if (sections.length === 0) return []
    const offeredBySection = new Map<string, Record<Category, string[]>>()
    for (const sec of sections) {
      const byCategory: Record<Category, string[]> = { PROFESSIONAL_ELECTIVE: [], OPEN_ELECTIVE: [] }
      for (const category of CATEGORIES) {
        byCategory[category] = papers[category].filter(p => p.sectionIds.includes(sec.id)).map(p => p.id)
      }
      offeredBySection.set(sec.id, byCategory)
    }
    const signatureOf = (sectionId: string) => {
      const byCategory = offeredBySection.get(sectionId)!
      return CATEGORIES.map(category => [...byCategory[category]].sort().join(',')).join('|')
    }
    const keyed = new Map<string, string[]>()
    for (const sec of sections) {
      const offered = offeredBySection.get(sec.id)!
      if (!CATEGORIES.some(category => offered[category].length > 0)) continue
      const key = signatureOf(sec.id)
      keyed.set(key, [...(keyed.get(key) ?? []), sec.id])
    }

    if (keyed.size === 0) {
      const maxPapers = Math.max(1, ...CATEGORIES.map(category => papers[category].length))
      const maxSlots = Math.max(1, ...CATEGORIES.map(category => slotState[category]))
      const count = Math.min(sections.length, Math.max(1, maxSlots > 1 ? 2 : Math.min(3, maxPapers)))
      return splitSections(sections, count).map((sectionIds, i) => ({
        id: `group-${i + 1}`,
        name: `Group ${i + 1}`,
        sectionIds,
        choices: Object.fromEntries(
          CATEGORIES.filter(category => slotState[category] > 0).map(category => [category, makeChoices(category, slotState[category], undefined)]),
        ),
      }))
    }

    const out: GroupState[] = [...keyed.values()].map((sectionIds, i) => ({
      id: `group-${i + 1}`,
      name: `Group ${i + 1}`,
      sectionIds,
      choices: Object.fromEntries(
        CATEGORIES.filter(category => slotState[category] > 0).map(category => {
          const offered = [...new Set(sectionIds.flatMap(sid => offeredBySection.get(sid)![category]))]
          return [category, makeChoices(category, slotState[category], offered)]
        }),
      ),
    }))
    const covered = new Set(out.flatMap(g => g.sectionIds))
    const uncovered = sections.filter(s => !covered.has(s.id)).map(s => s.id)
    if (uncovered.length) {
      out.push({
        id: `group-${out.length + 1}`,
        name: `Group ${out.length + 1}`,
        sectionIds: uncovered,
        choices: Object.fromEntries(
          CATEGORIES.filter(category => slotState[category] > 0).map(category => [category, makeChoices(category, slotState[category], undefined)]),
        ),
      })
    }
    return out.sort((a, b) => (a.sectionIds[0] ?? '').localeCompare(b.sectionIds[0] ?? ''))
  }

  const installGroups = (rawGroups: ElectiveBasketGroup[], isSaved: boolean) => {
    let slotState: Record<Category, number> = { ...defaultSlots }
    if (isSaved) {
      // Keep exactly what the HOD saved; a category with no choices means "not offered this semester".
      slotState = {
        PROFESSIONAL_ELECTIVE: Math.min(papers.PROFESSIONAL_ELECTIVE.length, Math.max(0, ...rawGroups.map(g => g.choices?.PROFESSIONAL_ELECTIVE?.length ?? 0))),
        OPEN_ELECTIVE: Math.min(papers.OPEN_ELECTIVE.length, Math.max(0, ...rawGroups.map(g => g.choices?.OPEN_ELECTIVE?.length ?? 0))),
      }
    } else {
      slotState = {
        PROFESSIONAL_ELECTIVE: Math.min(
          papers.PROFESSIONAL_ELECTIVE.length,
          Math.max(defaultSlots.PROFESSIONAL_ELECTIVE, ...rawGroups.map(g => g.choices?.PROFESSIONAL_ELECTIVE?.length ?? 0)),
        ),
        OPEN_ELECTIVE: Math.min(
          papers.OPEN_ELECTIVE.length,
          Math.max(defaultSlots.OPEN_ELECTIVE, ...rawGroups.map(g => g.choices?.OPEN_ELECTIVE?.length ?? 0)),
        ),
      }
    }
    setSlots(slotState)
    const normalized = rawGroups.map(g => normalizeGroup(g, slotState)).filter(g => g.sectionIds.length > 0)
    setGroups(normalized.length ? normalized : groupsFromOfferings(slotState))
    setSaved(isSaved)
  }

  // Load the saved basket (or derive it from the current offerings) whenever the semester/syllabus/offerings change.
  useEffect(() => {
    if (!isElectiveSemester || !hasElectives || sections.length === 0) {
      setGroups([])
      return
    }
    let cancelled = false
    setLoading(true)
    ;(async () => {
      try {
        const res = await api.setup.getElectivesBasket(semester)
        if (cancelled) return
        const raw = res.groups ?? []
        if (raw.length > 0) installGroups(raw, res.saved)
        else installGroups(groupsFromOfferings(defaultSlots), false)
      } catch {
        if (!cancelled) installGroups(groupsFromOfferings(defaultSlots), false)
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, isElectiveSemester, hasElectives])

  if (!isElectiveSemester || !hasElectives) return null

  const changeSlots = (category: Category, nextValue: number) => {
    const next = Math.max(0, Math.min(papers[category].length, nextValue))
    const nextSlots = { ...slots, [category]: next }
    setSlots(nextSlots)
    setGroups(prev =>
      prev.map(group => {
        const choices = { ...group.choices }
        if (next === 0) {
          delete choices[category]
        } else {
          const current = (choices[category] ?? []).slice(0, next)
          choices[category] = Array.from({ length: next }, (_, i) => current[i] ?? (papers[category].length === 1 && next === 1 ? papers[category][0].id : ''))
        }
        return { ...group, choices }
      }),
    )
  }

  const addGroup = () => {
    const next = groups.length + 1
    setGroups(prev => [
      ...prev,
      {
        id: `group-${Date.now()}`,
        name: `Group ${next}`,
        sectionIds: [],
        choices: Object.fromEntries(
          CATEGORIES.filter(category => slots[category] > 0).map(category => [
            category,
            Array.from({ length: slots[category] }, (_, i) => (papers[category].length === 1 && slots[category] === 1 && i === 0 ? papers[category][0].id : '')),
          ]),
        ),
      },
    ])
  }

  const removeGroup = (groupId: string) => setGroups(prev => prev.filter(g => g.id !== groupId))

  const toggleSection = (groupId: string, sectionId: string) => {
    setGroups(prev =>
      prev.map(group => {
        if (group.id === groupId) {
          const has = group.sectionIds.includes(sectionId)
          return { ...group, sectionIds: has ? group.sectionIds.filter(id => id !== sectionId) : [...group.sectionIds, sectionId] }
        }
        return { ...group, sectionIds: group.sectionIds.filter(id => id !== sectionId) }
      }),
    )
  }

  const setChoice = (groupId: string, category: Category, slotIndex: number, subjectId: string) => {
    setGroups(prev =>
      prev.map(group => {
        if (group.id !== groupId) return group
        const current = [...(group.choices[category] ?? [])]
        // one paper may appear only once in a group's slots; selecting it again clears the other slot
        if (subjectId) {
          for (let i = 0; i < current.length; i++) if (i !== slotIndex && current[i] === subjectId) current[i] = ''
        }
        current[slotIndex] = subjectId
        return { ...group, choices: { ...group.choices, [category]: current } }
      }),
    )
  }

  const redistribute = () => {
    const count = Math.max(1, groups.length)
    const chunks = splitSections(sections, count)
    setGroups(prev =>
      chunks.map((sectionIds, i) => ({
        id: prev[i]?.id ?? `group-${i + 1}`,
        name: prev[i]?.name ?? `Group ${i + 1}`,
        sectionIds,
        choices: prev[i]?.choices ?? Object.fromEntries(
          CATEGORIES.filter(category => slots[category] > 0).map(category => [category, makeChoices(category, slots[category], undefined)]),
        ),
      })),
    )
  }

  const problems: string[] = []
  if (sections.length === 0) problems.push('Add sections to this semester first.')
  if (groups.length === 0) problems.push('Add at least one section group.')
  const assigned = new Map<string, string>()
  for (const group of groups) {
    if (group.sectionIds.length === 0) problems.push(`${group.name} has no sections.`)
    for (const sectionId of group.sectionIds) {
      if (assigned.has(sectionId)) problems.push(`Section ${letter(sectionId)} is in both ${assigned.get(sectionId)} and ${group.name}.`)
      assigned.set(sectionId, group.name)
    }
  }
  const unassigned = sections.filter(s => !assigned.has(s.id))
  if (unassigned.length) problems.push(`Not assigned to any group: ${unassigned.map(s => letter(s.id)).join(', ')}.`)

  for (const category of CATEGORIES) {
    const count = slots[category]
    const pool = papers[category]
    if (count === 0) continue
    if (count > pool.length) {
      problems.push(`${categoryLabel(category)}: ${count} papers per group but only ${pool.length} papers exist.`)
      continue
    }
    for (const group of groups) {
      const ids = (group.choices[category] ?? []).slice(0, count)
      if (ids.some(id => !id)) problems.push(`${group.name}: choose all ${count} ${categoryLabel(category)} paper${count === 1 ? '' : 's'}.`)
      if (new Set(ids.filter(Boolean)).size !== ids.filter(Boolean).length) {
        problems.push(`${group.name}: the same ${categoryLabel(category)} paper is selected twice.`)
      }
    }
    const totalSelections = groups.length * count
    const selections = groups.flatMap(g => (g.choices[category] ?? []).slice(0, count)).filter(Boolean)
    if (totalSelections <= pool.length) {
      const counts = new Map<string, number>()
      for (const id of selections) counts.set(id, (counts.get(id) ?? 0) + 1)
      const duplicate = [...counts.entries()].find(([, n]) => n > 1)
      if (duplicate) {
        const paper = paperById.get(duplicate[0])
        problems.push(`${paper?.code ?? duplicate[0]} is chosen by more than one group. With ${pool.length} papers and ${totalSelections} selections, each group must take a different paper.`)
      }
    }
  }

  const notes: string[] = []
  for (const category of CATEGORIES) {
    const count = slots[category]
    const pool = papers[category]
    if (count === 0) {
      if (pool.length > 0) notes.push(`No ${categoryLabel(category)} paper will be offered in Sem ${semester}.`)
      continue
    }
    const totalSelections = groups.length * count
    const taken = [...new Set(groups.flatMap(g => (g.choices[category] ?? []).slice(0, count)).filter(Boolean))].length
    if (totalSelections < pool.length) notes.push(`${pool.length - taken} of ${pool.length} ${categoryLabel(category)} papers are not taken and will not be offered.`)
    if (totalSelections > pool.length) notes.push(`Only ${pool.length} ${categoryLabel(category)} ${pool.length === 1 ? 'paper exists' : 'papers exist'}; ${totalSelections - pool.length} selection${totalSelections - pool.length === 1 ? '' : 's'} will share a paper.`)
    if (count === 1) {
      const hours = [...new Set(pool.map(paperPeriods))]
      if (hours.length > 1) {
        notes.push(`${categoryLabel(category)} papers have unequal weekly hours (${pool.map(p => `${p.code}: ${paperPeriods(p)}`).join(', ')}); groups will not have the same total.`)
      }
    }
  }

  const handleApply = async () => {
    if (problems.length > 0) return
    setBusy(true)
    try {
      const payload: ElectiveBasketGroup[] = groups.map(group => ({
        id: group.id,
        name: group.name,
        sectionIds: group.sectionIds,
        choices: Object.fromEntries(
          CATEGORIES.filter(category => slots[category] > 0)
            .map(category => [category, (group.choices[category] ?? []).slice(0, slots[category]).filter(Boolean)])
            .filter(([, ids]) => (ids as string[]).length > 0),
        ),
      }))
      const res = await api.setup.applyElectivesBasket({ semester, groups: payload })
      const warningText = res.warnings?.length ? ` ${res.warnings.join(' ')}` : ''
      say(true, `Elective groups applied: ${res.updatedCount} elective paper${res.updatedCount === 1 ? '' : 's'} updated.${warningText}`)
      onChanged()
    } catch (e) {
      say(false, toUserMessage(e, 'We could not apply those elective groups. Please try again.'))
    } finally {
      setBusy(false)
    }
  }

  const groupSummary = (group: GroupState) => {
    const parts: string[] = []
    for (const category of CATEGORIES) {
      const ids = (group.choices[category] ?? []).filter(Boolean)
      if (ids.length) parts.push(ids.map(id => paperById.get(id)?.code ?? id).join(' + '))
    }
    return parts.length ? parts.join(' · ') : 'No paper chosen'
  }

  return (
    <div className="bg-white/80 backdrop-blur-xl border border-slate-200/80 rounded-2xl p-5 shadow-xs space-y-4">
      <div className="flex items-start justify-between flex-wrap gap-3 pb-3 border-b border-slate-100">
        <div className="flex items-start gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-[color:var(--c-600)] text-white flex items-center justify-center shadow-xs mt-0.5">
            <Layers className="w-4 h-4" />
          </div>
          <div>
            <h3 className="font-display font-700 text-sm text-slate-800 flex items-center gap-1.5 flex-wrap">
              Elective Groups · Sem {semester}
              <span className="text-[0.6786rem] font-800 uppercase px-2 py-0.5 rounded-full bg-blue-50 text-[color:var(--c-600)] border border-blue-200/60">
                {saved ? 'Saved' : 'From current offerings'}
              </span>
            </h3>
          </div>
        </div>
        {loading && <span className="text-[0.7143rem] font-600 text-slate-400">Loading…</span>}
      </div>

      {/* Papers per group, per elective category */}
      <div className="grid gap-3 sm:grid-cols-2">
        {CATEGORIES.filter(category => papers[category].length > 0).map(category => (
          <div key={category} className="rounded-xl border border-slate-200/80 bg-slate-50/70 px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className={`text-[0.7143rem] font-800 uppercase tracking-wider ${category === 'PROFESSIONAL_ELECTIVE' ? 'text-blue-700' : 'text-emerald-700'}`}>
                  {categoryLabel(category)}
                </p>
                <p className="text-[0.7143rem] text-slate-500">
                  {papers[category].length} paper{papers[category].length === 1 ? '' : 's'} in this semester · {groups.length} group{groups.length === 1 ? '' : 's'}
                </p>
              </div>
              <label className="flex items-center gap-2 text-[0.7143rem] font-700 text-slate-600">
                Papers / group
                <select
                  value={slots[category]}
                  onChange={e => changeSlots(category, Number(e.target.value))}
                  className="bg-white border border-slate-200 rounded-lg px-2 py-1 font-700 text-slate-800 focus:outline-none"
                >
                  {Array.from({ length: papers[category].length + 1 }, (_, n) => n).map(n => (
                    <option key={n} value={n}>{n === 0 ? 'None' : n}</option>
                  ))}
                </select>
              </label>
            </div>
            <p className="text-[0.7143rem] text-slate-400 mt-1">
              {papers[category].map(p => `${p.code} ${paperSplit(p)}`).join(' · ')}
            </p>
          </div>
        ))}
      </div>

      {/* Section groups */}
      <div className="grid gap-4 md:grid-cols-2">
        {groups.map(group => {
          const sectionLabel = group.sectionIds.length ? group.sectionIds.map(letter).join(', ') : 'no sections'
          return (
            <div key={group.id} className="rounded-xl bg-gradient-to-br from-white/95 to-slate-50/80 border border-slate-200/80 p-4 space-y-3.5 shadow-xs">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Users className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <input
                    type="text"
                    value={group.name}
                    onChange={e => setGroups(prev => prev.map(x => (x.id === group.id ? { ...x, name: e.target.value } : x)))}
                    className="font-700 text-xs text-slate-800 bg-transparent border-b border-dashed border-slate-300 focus:border-[color:var(--c-600)] focus:outline-none px-1 py-0.5 w-40 min-w-0"
                  />
                </div>
                {groups.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeGroup(group.id)}
                    className="p-1 rounded-md text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition"
                    title="Remove group"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div>
                <p className="text-[0.6786rem] font-700 uppercase tracking-wider text-slate-400 mb-1.5">
                  Sections <span className="font-500 normal-case tracking-normal text-slate-400">({sectionLabel})</span>
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {sections.map(section => {
                    const selected = group.sectionIds.includes(section.id)
                    const owner = groups.find(g => g.id !== group.id && g.sectionIds.includes(section.id))
                    return (
                      <button
                        type="button"
                        key={section.id}
                        onClick={() => toggleSection(group.id, section.id)}
                        title={owner ? `Currently in ${owner.name}` : undefined}
                        className={`px-2.5 py-1 rounded-lg text-xs font-700 transition ${
                          selected
                            ? 'bg-[color:var(--c-600)] text-white shadow-xs'
                            : owner
                            ? 'bg-amber-50 border border-amber-200 text-amber-700 hover:border-amber-300'
                            : 'bg-white border border-slate-200 text-slate-600 hover:border-slate-300'
                        }`}
                      >
                        {letter(section.id)}
                      </button>
                    )
                  })}
                </div>
                {group.sectionIds.length === 0 && (
                  <p className="text-[0.7143rem] text-amber-600 mt-1 flex items-center gap-1 font-500">
                    <AlertCircle className="w-3 h-3" /> Select at least one section.
                  </p>
                )}
              </div>

              {CATEGORIES.filter(category => slots[category] > 0).map(category => {
                const pool = papers[category]
                const totalSelections = groups.length * slots[category]
                const distinctRequired = totalSelections <= pool.length
                const otherGroupPapers = new Set(
                  groups.filter(other => other.id !== group.id).flatMap(other => (other.choices[category] ?? []).slice(0, slots[category]).filter(Boolean)),
                )
                return (
                  <div key={category} className="space-y-2 pt-1 border-t border-slate-100">
                    <p className={`text-[0.6786rem] font-700 uppercase tracking-wider ${category === 'PROFESSIONAL_ELECTIVE' ? 'text-blue-700' : 'text-emerald-700'}`}>
                      {categoryLabel(category)} · {slots[category]} paper{slots[category] === 1 ? '' : 's'}
                    </p>
                    {Array.from({ length: slots[category] }, (_, slotIndex) => {
                      const selectedInGroup = new Set(
                        (group.choices[category] ?? []).filter((id, i) => i !== slotIndex && id),
                      )
                      return (
                        <div key={slotIndex} className="space-y-1">
                          <label className="text-[0.7143rem] text-slate-500 font-600">
                            Elective slot {slotIndex + 1}
                          </label>
                          <select
                            value={group.choices[category]?.[slotIndex] ?? ''}
                            onChange={e => setChoice(group.id, category, slotIndex, e.target.value)}
                            className="w-full border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs text-slate-800 bg-white focus:outline-none focus:border-[color:var(--c-600)]"
                          >
                            <option value="">— Select paper —</option>
                            {pool.map(paper => {
                              const takenHere = selectedInGroup.has(paper.id)
                              const takenElsewhere = distinctRequired && otherGroupPapers.has(paper.id)
                              return (
                                <option key={paper.id} value={paper.id} disabled={takenHere || takenElsewhere}>
                                  {paper.code} · {paper.name} · {paperSplit(paper)}{takenHere ? ' (this group)' : takenElsewhere ? ' (other group)' : ''}
                                </option>
                              )
                            })}
                          </select>
                        </div>
                      )
                    })}
                    <p className="text-[0.7143rem] text-slate-400">
                      This group takes: <span className="font-600 text-slate-600">{groupSummary(group)}</span>
                    </p>
                  </div>
                )
              })}
            </div>
          )
        })}
      </div>

      {(problems.length > 0 || notes.length > 0) && (
        <div className="space-y-2">
          {problems.length > 0 && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[0.75rem] text-rose-800 space-y-1">
              {problems.map((problem, i) => (
                <p key={i} className="flex items-start gap-1.5"><AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" /> {problem}</p>
              ))}
            </div>
          )}
          {notes.length > 0 && (
            <div className="rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-[0.75rem] text-sky-800 space-y-1">
              {notes.map((note, i) => (
                <p key={i} className="flex items-start gap-1.5"><Info className="w-3.5 h-3.5 mt-0.5 shrink-0" /> {note}</p>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="flex items-center justify-between pt-2 flex-wrap gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={addGroup}
            disabled={busy}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs font-700 hover:bg-slate-50 transition shadow-xs"
          >
            <Plus className="w-3.5 h-3.5" /> Add section group
          </button>
          <button
            type="button"
            onClick={redistribute}
            disabled={busy || groups.length === 0}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs font-700 hover:bg-slate-50 transition shadow-xs"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Re-split sections evenly
          </button>
        </div>

        <button
          type="button"
          onClick={handleApply}
          disabled={busy || loading || problems.length > 0}
          className="flex items-center gap-1.5 px-5 py-2 rounded-xl bg-[color:var(--c-600)] hover:bg-[color:var(--c-650)] text-white text-xs font-700 shadow-xs transition disabled:opacity-40"
        >
          <Check className="w-4 h-4" />
          {busy ? 'Applying elective groups…' : 'Apply elective groups'}
        </button>
      </div>
    </div>
  )
}
