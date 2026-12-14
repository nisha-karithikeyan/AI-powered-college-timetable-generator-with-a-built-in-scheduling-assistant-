/**
 * Manual subject pairing ("Subject A + B"): two subjects of the same semester that one teacher always takes together, like the
 * theory and lab of an integrated subject, but kept as two subjects (each keeps its own periods, rooms and timetable slots).
 *
 * Rules (EXECUTION_CHECKLIST.md Step 12):
 *  - a pair is two subjects of the SAME semester; Library-like subjects and subjects already in a pair cannot be paired;
 *  - the pair covers the sections that take BOTH subjects ("common" sections); a section taking only one keeps that subject
 *    on its own (a "leftover" unit, shown as a warning);
 *  - the pair is ONE unit for preferences, assignment, staffing, workload and exports. Its unit id is the pair id
 *    ("PAIR-..."); preferences are stored on the first subject (the primary, "A");
 *  - labels never read like one subject's theory + lab: "SCD + QAP", per section "SCD 2T + QAP 1T".
 *
 * Everything here is pure (no data access) so it can be tested on its own and shared by every route and export.
 */
import type { FacultySubjectPreference, SectionSubject, Subject, SubjectPair } from '../types.js'

export const PAIR_PREFIX = 'PAIR-'
export const isPairId = (id: string) => id.startsWith(PAIR_PREFIX)
/** One pair per subject, so the primary subject gives a unique, readable id. */
export const pairIdFor = (primaryId: string) => `${PAIR_PREFIX}${primaryId.replace(/^SUB-/, '')}`

const FLOATING = /^(library|sports?|games|mentor(ing)?|counsel+ing|club( activities)?|physical education)$/i
/** Library and similar floating periods nobody chooses (same rule as the solver's LIB short name and the Assign screen). */
export function isFloatingSubject(s: { code?: string | null; name?: string | null; shortName?: string | null }): boolean {
  return (s.shortName ?? '').trim().toUpperCase() === 'LIB' || /^LIBRARY/i.test(s.code ?? '') || FLOATING.test((s.name ?? '').trim())
}

/** Pairs whose two subjects still exist, differ and share a semester. A subject found in two pairs keeps only the first. */
export function validPairs(pairs: SubjectPair[] | undefined | null, subjects: Pick<Subject, 'id' | 'semester'>[]): SubjectPair[] {
  const sem = new Map(subjects.map(s => [s.id, s.semester ?? null]))
  const used = new Set<string>()
  const out: SubjectPair[] = []
  for (const p of pairs ?? []) {
    const [a, b] = p.subjectIds ?? []
    if (!a || !b || a === b || !sem.has(a) || !sem.has(b) || sem.get(a) !== sem.get(b) || !sem.get(a)) continue
    if (used.has(a) || used.has(b)) continue
    used.add(a); used.add(b)
    out.push(p)
  }
  return out
}

/**
 * Automatic theory + lab grouping. A syllabus sometimes lists one course twice: the theory as "AIES" and the practical as
 * "AIES Laboratory" (different codes). They are ONE option for teachers: choosing either is a choice of the pair, and the
 * workload is the sum of both. This replaces the old manual "Pair subjects" screen; nothing is written to the database.
 *
 * Only a THEORY subject and a LAB subject of the same semester with the same base name are grouped. Integrated subjects
 * already carry both parts and are never touched, and floating periods (Library etc.) are never grouped.
 */
const autoBaseName = (name: string) =>
  name
    .toLowerCase()
    .replace(/\b(laboratory|labs?|practical|practicals)\b/g, '')
    .replace(/\(.*?\)/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

export function autoTheoryLabPairs(
  subjects: (Pick<Subject, 'id' | 'code' | 'name' | 'deliveryType' | 'semester'> & { shortName?: string | null })[],
  alreadyPaired: ReadonlySet<string> = new Set(),
): SubjectPair[] {
  const used = new Set(alreadyPaired)
  const bySemester = new Map<string, typeof subjects>()
  for (const s of subjects) {
    if (!s.semester || s.deliveryType !== 'THEORY' || isFloatingSubject(s)) continue
    bySemester.set(s.semester, [...(bySemester.get(s.semester) ?? []), s])
  }
  const out: SubjectPair[] = []
  for (const lab of subjects) {
    if (!lab.semester || lab.deliveryType !== 'LAB' || used.has(lab.id) || isFloatingSubject(lab)) continue
    const base = autoBaseName(lab.name)
    if (!base) continue
    const theory = (bySemester.get(lab.semester) ?? []).find(t => !used.has(t.id) && autoBaseName(t.name) === base)
    if (!theory) continue
    used.add(theory.id)
    used.add(lab.id)
    out.push({ id: pairIdFor(theory.id), subjectIds: [theory.id, lab.id], createdAt: 'auto' })
  }
  return out
}

export interface PairIndex { byId: Map<string, SubjectPair>; bySubject: Map<string, SubjectPair> }
export function indexPairs(pairs: SubjectPair[]): PairIndex {
  const byId = new Map<string, SubjectPair>(), bySubject = new Map<string, SubjectPair>()
  for (const p of pairs) { byId.set(p.id, p); bySubject.set(p.subjectIds[0], p); bySubject.set(p.subjectIds[1], p) }
  return { byId, bySubject }
}

/** The subject a preference for `subjectId` is stored on: the pair's first subject when paired, else itself. */
export function primaryOf(subjectId: string, idx: PairIndex): string {
  const p = idx.bySubject.get(subjectId)
  return p ? p.subjectIds[0] : subjectId
}
/** Subjects whose preferences count for this subject or unit id (both members of a pair). */
export function prefSubjectsOf(id: string, idx: PairIndex): string[] {
  const p = idx.byId.get(id) ?? idx.bySubject.get(id)
  return p ? [...p.subjectIds] : [id]
}

type Named = Pick<Subject, 'code' | 'name'> & { shortName?: string | null }
export const shortOf = (s: Named) => (s.shortName ?? '').trim() || s.code
export const pairCode = (a: Named, b: Named) => `${a.code} + ${b.code}`
export const pairShort = (a: Named, b: Named) => `${shortOf(a)} + ${shortOf(b)}`
export const pairName = (a: Named, b: Named) => `${a.name} + ${b.name}`
/** "3T + 2L", "4T", "2L" (one subject's load) */
export const tl = (t: number, l: number) => (l ? (t ? `${t}T + ${l}L` : `${l}L`) : `${t}T`)
/** Per-section load of a pair: "SCD 2T + QAP 1T" - each subject named, never one combined "T + L". */
export const membersLoadLabel = (parts: { label: string; t: number; l: number }[]) => parts.map(p => `${p.label} ${tl(p.t, p.l)}`).join(' + ')

/** pair id -> sections that take BOTH of its subjects (from the given offerings) */
export function commonSections(pairs: SubjectPair[], offerings: Pick<SectionSubject, 'subjectId' | 'sectionId'>[]): Map<string, Set<string>> {
  const secs = new Map<string, Set<string>>()
  for (const o of offerings) secs.set(o.subjectId, (secs.get(o.subjectId) ?? new Set()).add(o.sectionId))
  const out = new Map<string, Set<string>>()
  for (const p of pairs) {
    const a = secs.get(p.subjectIds[0]) ?? new Set<string>(), b = secs.get(p.subjectIds[1]) ?? new Set<string>()
    out.set(p.id, new Set([...a].filter(x => b.has(x))))
  }
  return out
}

/** The unit an offering belongs to: the pair id when its section takes both subjects, else the subject itself. */
export function unitKeyOf(subjectId: string, sectionId: string, idx: PairIndex, common: Map<string, Set<string>>): string {
  const p = idx.bySubject.get(subjectId)
  return p && common.get(p.id)?.has(sectionId) ? p.id : subjectId
}

const secOrder = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })

export interface UnitSection { sectionId: string; offerings: SectionSubject[] }
/** What the HOD assigns: a subject on its own, or a pair over its common sections. */
export interface Unit {
  id: string
  pair: SubjectPair | null
  subjects: Subject[]
  code: string; short: string; name: string
  sections: UnitSection[]
  /** set on a paired subject's own unit (the sections that take only this subject) */
  leftoverOf?: SubjectPair
}

/**
 * The units of a set of subjects (usually one semester) over the given offerings (usually the active sections). A pair gives
 * one unit over its common sections, plus a unit per member for sections that take only that member. A pair with no common
 * section gives no pair unit (its subjects appear on their own).
 */
export function buildUnits(subjects: Subject[], offerings: SectionSubject[], pairs: SubjectPair[]): Unit[] {
  const idx = indexPairs(pairs)
  const byId = new Map(subjects.map(s => [s.id, s]))
  const offsOf = (id: string) => offerings.filter(o => o.subjectId === id).sort((x, y) => secOrder(x.sectionId, y.sectionId))
  const single = (s: Subject, offs: SectionSubject[], leftoverOf?: SubjectPair): Unit => ({
    id: s.id, pair: null, subjects: [s], code: s.code, short: shortOf(s), name: s.name,
    sections: offs.map(o => ({ sectionId: o.sectionId, offerings: [o] })), ...(leftoverOf ? { leftoverOf } : {}),
  })
  const done = new Set<string>()
  const out: Unit[] = []
  for (const s of subjects) {
    if (done.has(s.id)) continue
    const p = idx.bySubject.get(s.id)
    const a = p && byId.get(p.subjectIds[0]), b = p && byId.get(p.subjectIds[1])
    if (!p || !a || !b) { done.add(s.id); out.push(single(s, offsOf(s.id))); continue }
    done.add(a.id); done.add(b.id)
    const oa = offsOf(a.id), ob = offsOf(b.id)
    const inB = new Map(ob.map(o => [o.sectionId, o]))
    const both = oa.filter(o => inB.has(o.sectionId))
    const common = new Set(both.map(o => o.sectionId))
    if (both.length) {
      out.push({
        id: p.id, pair: p, subjects: [a, b], code: pairCode(a, b), short: pairShort(a, b), name: pairName(a, b),
        sections: both.map(o => ({ sectionId: o.sectionId, offerings: [o, inB.get(o.sectionId)!] })),
      })
    }
    const onlyA = oa.filter(o => !common.has(o.sectionId)), onlyB = ob.filter(o => !common.has(o.sectionId))
    if (onlyA.length || !both.length) out.push(single(a, onlyA, both.length ? p : undefined))
    if (onlyB.length || !both.length) out.push(single(b, onlyB, both.length ? p : undefined))
  }
  return out
}

export const unitPeriods = (us: UnitSection) => us.offerings.reduce((n, o) => n + o.theoryPeriods + o.labPeriods, 0)
/** Per-section load text of a unit section: "4T + 2L" for one subject, "SCD 2T + QAP 1T" for a pair. */
export function unitSectionLabel(u: Unit, us: UnitSection | undefined): string {
  if (!us) return ''
  if (!u.pair) return tl(us.offerings[0]!.theoryPeriods, us.offerings[0]!.labPeriods)
  return membersLoadLabel(us.offerings.map((o, i) => ({ label: shortOf(u.subjects[i]!), t: o.theoryPeriods, l: o.labPeriods })))
}

/** The message every route gives when one subject of a pair is assigned on its own in a section that takes both. */
export function pairedMessage(member: Named, partner: Named, first: Named, second: Named): string {
  return `${member.code} is paired with ${partner.code}: one teacher takes both in every section that has both. Assign "${pairShort(first, second)}" instead.`
}

// ───────── workload rows: what a teacher holds, grouped by unit ─────────

export interface HeldPart { subjectId: string; t: number; l: number }
export interface HeldSection { sectionId: string; parts: HeldPart[] }
export interface HeldUnit { unitId: string; pair: SubjectPair | null; subjectIds: string[]; sections: HeldSection[] }

/**
 * Group one teacher's counted assignments (utils/staffing.ts countedAssignments) by unit: a pair's two subjects in a common
 * section form one row; everything else stays per subject. Parts keep the pair's subject order.
 */
export function groupHeld(
  rows: { ta: { component: string }; offering: Pick<SectionSubject, 'subjectId' | 'sectionId'>; periods: number }[],
  idx: PairIndex,
  common: Map<string, Set<string>>,
): HeldUnit[] {
  const units = new Map<string, HeldUnit>()
  for (const { ta, offering: o, periods } of rows) {
    const key = unitKeyOf(o.subjectId, o.sectionId, idx, common)
    const pair = idx.byId.get(key) ?? null
    const u = units.get(key) ?? { unitId: key, pair, subjectIds: pair ? [...pair.subjectIds] : [o.subjectId], sections: [] }
    units.set(key, u)
    let sec = u.sections.find(x => x.sectionId === o.sectionId)
    if (!sec) { sec = { sectionId: o.sectionId, parts: [] }; u.sections.push(sec) }
    let part = sec.parts.find(x => x.subjectId === o.subjectId)
    if (!part) { part = { subjectId: o.subjectId, t: 0, l: 0 }; sec.parts.push(part) }
    if (ta.component === 'LAB') part.l += periods; else part.t += periods
  }
  for (const u of units.values()) {
    u.sections.sort((a, b) => secOrder(a.sectionId, b.sectionId))
    for (const s of u.sections) s.parts.sort((a, b) => u.subjectIds.indexOf(a.subjectId) - u.subjectIds.indexOf(b.subjectId))
  }
  return [...units.values()]
}

/** Per-section text of a held section: "3T + 2L" for one subject, "SCD 2T + QAP 1T" for a pair (only what the teacher holds). */
export function heldSectionLabel(u: HeldUnit, s: HeldSection, subjects: Map<string, Named>): string {
  if (!u.pair) return tl(s.parts.reduce((n, p) => n + p.t, 0), s.parts.reduce((n, p) => n + p.l, 0))
  return membersLoadLabel(s.parts.map(p => ({ label: shortOf(subjects.get(p.subjectId) ?? { code: p.subjectId, name: p.subjectId }), t: p.t, l: p.l })))
}

// ───────── preferences ─────────

const STATUS_RANK: Record<string, number> = { APPROVED: 5, SUBMITTED: 4, CHANGES_REQUESTED: 3, REJECTED: 2, DRAFT: 1 }

/**
 * Turn every preference for the second subject of a pair into a preference for the first one. A teacher who chose both
 * keeps ONE choice: the higher status, the better (smaller) rank. Ranks of an affected teacher are renumbered 1..n in their
 * order. Mutates the given preferences; returns the ids to delete and how many were moved or merged.
 */
export function mergePairPreferences(prefs: FacultySubjectPreference[], pair: SubjectPair): { remove: Set<number>; moved: number; merged: number } {
  const [a, b] = pair.subjectIds
  const remove = new Set<number>()
  let moved = 0, merged = 0
  const touched = new Set<string>()
  const byFaculty = new Map<string, FacultySubjectPreference[]>()
  for (const p of prefs) if (p.subjectId === a || p.subjectId === b) byFaculty.set(p.facultyId, [...(byFaculty.get(p.facultyId) ?? []), p])
  for (const [fid, list] of byFaculty) {
    if (!list.some(p => p.subjectId === b)) continue
    touched.add(fid)
    const best = [...list].sort((x, y) => (STATUS_RANK[y.status] ?? 0) - (STATUS_RANK[x.status] ?? 0) || x.preferenceRank - y.preferenceRank || x.id - y.id)[0]!
    const rank = Math.min(...list.map(p => p.preferenceRank))
    if (best.subjectId !== a) moved++
    best.subjectId = a
    best.preferenceRank = rank
    best.updatedAt = new Date().toISOString()
    for (const p of list) if (p !== best) { remove.add(p.id); merged++ }
  }
  for (const fid of touched) {
    const mine = prefs.filter(p => p.facultyId === fid && !remove.has(p.id)).sort((x, y) => x.preferenceRank - y.preferenceRank || x.id - y.id)
    mine.forEach((p, i) => { p.preferenceRank = i + 1 })
  }
  return { remove, moved, merged }
}
