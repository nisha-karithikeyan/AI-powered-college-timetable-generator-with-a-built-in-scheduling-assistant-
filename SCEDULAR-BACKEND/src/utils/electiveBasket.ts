import type {
  Conflict,
  ElectiveBasket,
  ElectiveBasketGroup,
  Section,
  SectionSubject,
  Subject,
} from '../types.js'

export const ELECTIVE_SEMESTERS = ['IV', 'V', 'VI', 'VII', 'VIII'] as const
export const ELECTIVE_CATEGORIES = ['PROFESSIONAL_ELECTIVE', 'OPEN_ELECTIVE'] as const
export type ElectiveCategory = (typeof ELECTIVE_CATEGORIES)[number]

export interface ElectiveBasketInputGroup {
  id?: string
  name?: string
  sectionIds: string[]
  /** canonical elective category -> the papers the group takes (one per elective slot) */
  choices: Record<string, string[] | string | null | undefined>
}

export interface ElectiveBasketResult {
  basket: ElectiveBasket
  /** subjectId -> sections that must be offered that paper (every elective paper starts with an empty set) */
  wantedBySubject: Map<string, Set<string>>
  warnings: string[]
}

export class ElectiveBasketError extends Error {
  status = 400
  code = 'INVALID_ELECTIVE_BASKET'
  constructor(message: string) {
    super(message)
    this.name = 'ElectiveBasketError'
  }
}

/** Canonical elective category of a raw subject category; null for every non-elective category. */
export function electiveCategoryOf(category: unknown): ElectiveCategory | null {
  const c = String(category ?? '').trim().toUpperCase().replace(/\s+/g, '_')
  if (c === 'PROFESSIONAL_ELECTIVE' || c === 'PE' || c === 'PROFESSIONAL') return 'PROFESSIONAL_ELECTIVE'
  if (c === 'OPEN_ELECTIVE' || c === 'OE' || c === 'OPEN') return 'OPEN_ELECTIVE'
  return null
}

export function electiveCategoryLabel(category: ElectiveCategory): string {
  return category === 'PROFESSIONAL_ELECTIVE' ? 'Professional Elective' : 'Open Elective'
}

/** Every elective paper of a semester, grouped by canonical category (sorted by code). */
export function electivePapersByCategory(subjects: Subject[], semester: string): Record<ElectiveCategory, Subject[]> {
  const out: Record<ElectiveCategory, Subject[]> = {
    PROFESSIONAL_ELECTIVE: [],
    OPEN_ELECTIVE: [],
  }
  for (const s of subjects) {
    if (s.semester !== semester) continue
    const cat = electiveCategoryOf(s.category)
    if (cat) out[cat].push(s)
  }
  for (const cat of ELECTIVE_CATEGORIES) out[cat].sort((a, b) => a.code.localeCompare(b.code))
  return out
}

function choiceIds(value: string[] | string | null | undefined): string[] {
  if (Array.isArray(value)) return value.filter((x): x is string => typeof x === 'string' && x.trim() !== '')
  if (typeof value === 'string' && value.trim() !== '') return [value]
  return []
}

/**
 * Validate the HOD's elective groups and turn them into the exact offering plan:
 * - every group chooses the same number of papers per category (one per elective slot);
 * - within one group a paper appears at most once;
 * - when there are enough papers, no paper is shared between groups (Group 1 takes A, Group 2 takes B);
 * - unselected papers, and papers of a category with no slots, are offered to nobody.
 */
export function resolveElectiveBasket(input: {
  semester: string
  groups: ElectiveBasketInputGroup[]
  subjects: Subject[]
  sections: Section[]
}): ElectiveBasketResult {
  const { semester, subjects, sections } = input
  const groups = Array.isArray(input.groups) ? input.groups : []
  if (!(ELECTIVE_SEMESTERS as readonly string[]).includes(semester)) {
    throw new ElectiveBasketError(`Elective baskets are only applicable to semesters with electives (${ELECTIVE_SEMESTERS.join(', ')}).`)
  }
  if (groups.length === 0) throw new ElectiveBasketError('Add at least one section group.')

  const semSections = sections.filter(s => s.semester === semester)
  if (semSections.length === 0) throw new ElectiveBasketError(`Sem ${semester} has no sections yet. Add sections before setting elective groups.`)
  const sectionById = new Map(semSections.map(s => [s.id, s]))
  const papers = electivePapersByCategory(subjects, semester)
  if (ELECTIVE_CATEGORIES.every(cat => papers[cat].length === 0)) {
    throw new ElectiveBasketError(`Sem ${semester} has no professional or open elective subjects. Add the elective papers to the syllabus first.`)
  }

  const usedSections = new Set<string>()
  const normalized: ElectiveBasketGroup[] = []
  const choicesByGroup: Record<string, string[]>[] = []

  for (let i = 0; i < groups.length; i++) {
    const raw = groups[i]
    const id = String(raw.id ?? `group-${i + 1}`)
    const name = String(raw.name ?? '').trim() || `Group ${i + 1}`
    const sectionIds = [...new Set((raw.sectionIds ?? []).filter(Boolean))]
    if (sectionIds.length === 0) throw new ElectiveBasketError(`${name} has no sections. Every group needs at least one section.`)
    for (const sid of sectionIds) {
      if (!sectionById.has(sid)) throw new ElectiveBasketError(`${name} contains section ${sid}, which is not a Sem ${semester} section.`)
      if (usedSections.has(sid)) throw new ElectiveBasketError(`Section ${sid} is in more than one group. Each section can belong to only one elective group.`)
      usedSections.add(sid)
    }

    const choices: Record<string, string[]> = {}
    for (const [rawCategory, rawValue] of Object.entries(raw.choices ?? {})) {
      const category = electiveCategoryOf(rawCategory)
      if (!category) throw new ElectiveBasketError(`${name} has a choice for "${rawCategory}", which is not an elective category.`)
      const ids = choiceIds(rawValue)
      if (ids.length === 0) continue
      if (new Set(ids).size !== ids.length) throw new ElectiveBasketError(`${name} takes the same paper twice for ${electiveCategoryLabel(category)}. Each slot must use a different paper.`)
      const allowed = new Map(papers[category].map(p => [p.id, p]))
      for (const subjectId of ids) {
        if (!allowed.has(subjectId)) {
          const subject = subjects.find(s => s.id === subjectId)
          throw new ElectiveBasketError(`${name} chose ${subject?.code ?? subjectId} as a ${electiveCategoryLabel(category)}, but that paper is not a Sem ${semester} ${electiveCategoryLabel(category)}.`)
        }
      }
      choices[category] = ids
    }
    choicesByGroup.push(choices)
  }

  const warnings: string[] = []
  for (const category of ELECTIVE_CATEGORIES) {
    const pool = papers[category]
    if (pool.length === 0) continue
    const slotCounts = choicesByGroup.map(c => c[category]?.length ?? 0)
    const slots = Math.max(...slotCounts)

    if (slots === 0) {
      warnings.push(`No ${electiveCategoryLabel(category)} paper is taken in Sem ${semester}; all ${pool.length} paper${pool.length === 1 ? '' : 's'} will not be offered.`)
      continue
    }
    if (slots > pool.length) {
      throw new ElectiveBasketError(`A group cannot take ${slots} ${electiveCategoryLabel(category)} papers: only ${pool.length} ${pool.length === 1 ? 'paper is' : 'papers are'} in the syllabus. Remove a slot or add more papers.`)
    }

    // Every group takes the same number of papers from this category. A category with one paper is common to all
    // groups (e.g. a single Open Elective paper); the UI sends it explicitly, but older baskets may omit it.
    for (let i = 0; i < choicesByGroup.length; i++) {
      if (!choicesByGroup[i][category]) choicesByGroup[i][category] = []
      if (choicesByGroup[i][category].length === 0 && pool.length === 1) choicesByGroup[i][category] = [pool[0].id]
      const length = choicesByGroup[i][category].length
      if (length !== slots) {
        const name = String(groups[i].name ?? '').trim() || `Group ${i + 1}`
        throw new ElectiveBasketError(`${name} must choose ${slots} ${electiveCategoryLabel(category)} paper${slots === 1 ? '' : 's'} (one per slot).`)
      }
    }

    const totalSelections = choicesByGroup.length * slots
    const selected = choicesByGroup.flatMap(c => c[category] ?? [])
    if (totalSelections <= pool.length) {
      const seen = new Map<string, number>()
      for (const id of selected) seen.set(id, (seen.get(id) ?? 0) + 1)
      const duplicate = [...seen.entries()].find(([, n]) => n > 1)
      if (duplicate) {
        const paper = pool.find(p => p.id === duplicate[0])
        throw new ElectiveBasketError(
          `${paper?.code ?? duplicate[0]} is chosen by more than one group. With ${pool.length} ${electiveCategoryLabel(category)} papers and ${totalSelections} selections, each group must take a different paper.`,
        )
      }
    } else {
      warnings.push(
        `Only ${pool.length} ${electiveCategoryLabel(category)} paper${pool.length === 1 ? '' : 's'} exist for ${totalSelections} selections; some groups will share a paper.`,
      )
    }
    if (totalSelections < pool.length) {
      warnings.push(
        `${pool.length - totalSelections} ${electiveCategoryLabel(category)} paper${pool.length - totalSelections === 1 ? '' : 's'} not taken in Sem ${semester} will not be offered.`,
      )
    }
  }

  const builtGroups: ElectiveBasketGroup[] = groups.map((g, i) => ({
    id: String(g.id ?? `group-${i + 1}`),
    name: String(g.name ?? '').trim() || `Group ${i + 1}`,
    sectionIds: [...new Set((g.sectionIds ?? []).filter(Boolean))],
    choices: Object.fromEntries(
      ELECTIVE_CATEGORIES.flatMap(category => {
        const ids = choicesByGroup[i]?.[category] ?? []
        return ids.length > 0 ? [[category, ids] as const] : []
      }),
    ),
  }))

  const wantedBySubject = new Map<string, Set<string>>()
  for (const category of ELECTIVE_CATEGORIES) for (const paper of papers[category]) wantedBySubject.set(paper.id, new Set())
  builtGroups.forEach((group, i) => {
    for (const category of ELECTIVE_CATEGORIES) {
      for (const subjectId of choicesByGroup[i]?.[category] ?? []) {
        const set = wantedBySubject.get(subjectId) ?? new Set<string>()
        for (const sid of group.sectionIds) set.add(sid)
        wantedBySubject.set(subjectId, set)
      }
    }
  })

  return {
    basket: { semester, groups: builtGroups, updatedAt: new Date().toISOString() },
    wantedBySubject,
    warnings,
  }
}

/** Current offerings as a starting point when no basket has been saved yet. */
export function deriveElectiveBasket(input: {
  semester: string
  subjects: Subject[]
  sections: Section[]
  sectionSubjects: SectionSubject[]
}): ElectiveBasket {
  const { semester, subjects, sections, sectionSubjects } = input
  const semSections = sections.filter(s => s.semester === semester).sort((a, b) => a.id.localeCompare(b.id))
  const papers = electivePapersByCategory(subjects, semester)
  if (semSections.length === 0) return { semester, groups: [], updatedAt: new Date().toISOString() }

  const offeredBySection = new Map<string, Record<ElectiveCategory, string[]>>()
  for (const sec of semSections) {
    const byCat: Record<ElectiveCategory, string[]> = { PROFESSIONAL_ELECTIVE: [], OPEN_ELECTIVE: [] }
    for (const category of ELECTIVE_CATEGORIES) {
      const ids = new Set(sectionSubjects.filter(ss => ss.sectionId === sec.id).map(ss => ss.subjectId))
      byCat[category] = papers[category].filter(p => ids.has(p.id)).map(p => p.id)
    }
    offeredBySection.set(sec.id, byCat)
  }

  const signature = (secId: string) => {
    const byCat = offeredBySection.get(secId)!
    return ELECTIVE_CATEGORIES.map(category => [...byCat[category]].sort().join(',')).join('|')
  }
  const nonEmpty = semSections.filter(sec => ELECTIVE_CATEGORIES.some(cat => offeredBySection.get(sec.id)![cat].length > 0))
  const keyed = new Map<string, string[]>()
  for (const sec of nonEmpty) {
    const key = signature(sec.id)
    keyed.set(key, [...(keyed.get(key) ?? []), sec.id])
  }
  let sectionGroups: { sectionIds: string[]; byCat: Record<ElectiveCategory, string[]> }[] = [...keyed.values()].map(sectionIds => ({
    sectionIds,
    byCat: {
      PROFESSIONAL_ELECTIVE: [...new Set(sectionIds.flatMap(sid => offeredBySection.get(sid)!.PROFESSIONAL_ELECTIVE))],
      OPEN_ELECTIVE: [...new Set(sectionIds.flatMap(sid => offeredBySection.get(sid)!.OPEN_ELECTIVE))],
    },
  }))

  if (sectionGroups.length === 0) {
    // Nothing offered yet: split evenly into as many groups as there are papers in the widest single slot. One
    // paper means one common group; two or three papers mean two or three groups.
    const maxPapers = Math.max(1, ...ELECTIVE_CATEGORIES.map(cat => papers[cat].length))
    const count = Math.min(semSections.length, Math.max(1, Math.min(3, maxPapers)))
    const chunk = Math.ceil(semSections.length / count)
    sectionGroups = Array.from({ length: count }, (_, i) => ({
      sectionIds: semSections.slice(i * chunk, (i + 1) * chunk).map(s => s.id),
      byCat: {
        PROFESSIONAL_ELECTIVE:
          papers.PROFESSIONAL_ELECTIVE.length === 1
            ? [papers.PROFESSIONAL_ELECTIVE[0].id]
            : papers.PROFESSIONAL_ELECTIVE.slice(i, i + 1).map(p => p.id),
        OPEN_ELECTIVE:
          papers.OPEN_ELECTIVE.length === 1
            ? [papers.OPEN_ELECTIVE[0].id]
            : papers.OPEN_ELECTIVE.slice(i, i + 1).map(p => p.id),
      },
    })).filter(g => g.sectionIds.length > 0)
  } else {
    // Sections with no elective offering are kept in a group of their own so they stay visible and can be assigned.
    const covered = new Set(sectionGroups.flatMap(g => g.sectionIds))
    const uncovered = semSections.filter(s => !covered.has(s.id)).map(s => s.id)
    if (uncovered.length) sectionGroups.push({ sectionIds: uncovered, byCat: { PROFESSIONAL_ELECTIVE: [], OPEN_ELECTIVE: [] } })
  }

  sectionGroups.sort((a, b) => a.sectionIds[0].localeCompare(b.sectionIds[0]))
  const groups: ElectiveBasketGroup[] = sectionGroups.map((g, i) => {
    const choices: Record<string, string[]> = {}
    for (const category of ELECTIVE_CATEGORIES) {
      const ids = [...new Set(g.byCat[category])]
      // A category with a single paper is common to every group.
      if (ids.length === 0 && papers[category].length === 1) ids.push(papers[category][0].id)
      if (ids.length > 0) choices[category] = ids
    }
    return {
      id: `group-${i + 1}`,
      name: `Group ${i + 1}`,
      sectionIds: g.sectionIds,
      choices,
    }
  })
  return { semester, groups, updatedAt: new Date().toISOString() }
}

/**
 * Readiness check for generation: the saved basket and the actual offerings must agree exactly. This prevents a
 * semester from being solved with a stale or unselected elective paper (for example after adding a subject/section).
 */
export function electiveBasketConflicts(input: {
  basket: ElectiveBasket
  subjects: Subject[]
  sections: Section[]
  sectionSubjects: SectionSubject[]
}): Conflict[] {
  const { basket, subjects, sections, sectionSubjects } = input
  const semester = basket.semester
  const semSections = sections.filter(s => s.semester === semester)
  if (semSections.length === 0) return []
  const papers = electivePapersByCategory(subjects, semester)
  const paperById = new Map<string, Subject>()
  for (const category of ELECTIVE_CATEGORIES) for (const p of papers[category]) paperById.set(p.id, p)
  const sectionIds = new Set(semSections.map(s => s.id))
  const groupOf = new Map<string, ElectiveBasketGroup>()
  for (const group of basket.groups ?? []) {
    for (const sid of group.sectionIds ?? []) if (!groupOf.has(sid)) groupOf.set(sid, group)
  }
  const conflicts: Conflict[] = []
  const seen = new Set<string>()
  const add = (c: Conflict) => {
    const key = `${c.type}|${c.sectionId ?? ''}|${c.courseId ?? ''}|${c.message}`
    if (seen.has(key)) return
    seen.add(key)
    conflicts.push(c)
  }
  const code = (id: string) => paperById.get(id)?.code ?? id
  const list = (ids: string[]) => (ids.length ? ids.map(code).join(', ') : 'none')

  for (const category of ELECTIVE_CATEGORIES) {
    if (papers[category].length === 0) continue
    for (const sec of semSections) {
      const group = groupOf.get(sec.id)
      const expected = [...new Set((group?.choices?.[category] ?? []).filter(id => paperById.has(id)))]
      const actual = [
        ...new Set(
          sectionSubjects
            .filter(ss => ss.sectionId === sec.id && papers[category].some(p => p.id === ss.subjectId))
            .map(ss => ss.subjectId),
        ),
      ]
      const expectedSorted = [...expected].sort()
      const actualSorted = [...actual].sort()
      if (expectedSorted.join(',') !== actualSorted.join(',')) {
        const label = electiveCategoryLabel(category)
        add({
          type: 'INVALID_INPUT',
          sectionId: sec.id,
          courseId: expected[0] ?? actual[0],
          message: group
            ? `Elective groups for Sem ${semester} are out of date: ${sec.id} should offer ${list(expected)} for ${label}, but it offers ${list(actual)}. Open Settings → Syllabus → Elective groups and apply the groups again.`
            : `Section ${sec.id} has ${label} papers (${list(actual)}) but is not in any elective group for Sem ${semester}. Open Settings → Syllabus → Elective groups and assign it.`,
        })
      }
    }
  }

  // A paper chosen by a group but no longer in the syllabus, or a section that no longer exists, is also stale.
  for (const group of basket.groups ?? []) {
    for (const sid of group.sectionIds ?? []) {
      if (!sectionIds.has(sid)) {
        add({
          type: 'INVALID_INPUT',
          sectionId: sid,
          message: `Elective group "${group.name}" contains section ${sid}, which is no longer a Sem ${semester} section. Apply the elective groups again.`,
        })
      }
    }
    for (const [rawCategory, ids] of Object.entries(group.choices ?? {})) {
      const category = electiveCategoryOf(rawCategory)
      if (!category) continue
      for (const id of ids ?? []) {
        if (!paperById.has(id) || electiveCategoryOf(paperById.get(id)?.category) !== category) {
          add({
            type: 'INVALID_INPUT',
            sectionId: group.sectionIds?.[0],
            courseId: id,
            message: `Elective group "${group.name}" still chooses ${id} for ${electiveCategoryLabel(category)}, but that paper is no longer in the Sem ${semester} syllabus. Apply the elective groups again.`,
          })
        }
      }
    }
  }
  return conflicts
}
