/**
 * Paired labs ("A ⇄ B", Settings → Syllabus): two LAB subjects of one semester that a section takes in two halves.
 *
 * A section of, say, 60 students with two specialised labs of 30 seats is split into Batch 1 and Batch 2:
 *   Session A: Batch 1 → A, Batch 2 → B
 *   Session B: Batch 1 → B, Batch 2 → A
 * Both sessions happen in the same week. Each lab keeps its own teacher and its own room, and BOTH teachers are busy
 * for the whole block (so neither can be put in another section's period at that time). The two subjects must carry
 * the same weekly lab load (normally 3 + 3), so the rotation is even.
 *
 * This is separate from subject pairing (utils/subjectPairs.ts): there ONE teacher takes both subjects; here TWO
 * different teachers run the two labs side by side.
 *
 * Everything here is pure so the solver, the validator and the screens share the same rules.
 */
import type { Assignment, LabPair, Section, SectionSubject, Subject } from '../types.js'
import { isFloatingSubject } from './subjectPairs.js'
import { isArvrLab, isIpLab } from './synchronizedLabs.js'

export const LAB_PAIR_PREFIX = 'LABPAIR-'
export const isLabPairId = (id: string) => id.startsWith(LAB_PAIR_PREFIX)
/** One pair per unordered subject couple, so the ids are stable and readable. */
export const labPairIdFor = (aId: string, bId: string) =>
  `${LAB_PAIR_PREFIX}${[aId, bId].sort().map(id => id.replace(/^SUB-/, '')).join('-')}`

const labLoad = (s: Pick<Subject, 'labPeriods'>) => s.labPeriods ?? 0

/** Pairs whose two subjects still exist, differ, share a semester and still carry a lab. */
export function validLabPairs(pairs: LabPair[] | undefined | null, subjects: Pick<Subject, 'id' | 'semester' | 'labPeriods'>[]): LabPair[] {
  const sem = new Map(subjects.map(s => [s.id, s.semester ?? null]))
  const lab = new Map(subjects.map(s => [s.id, labLoad(s)]))
  const used = new Set<string>()
  const out: LabPair[] = []
  for (const p of pairs ?? []) {
    const [a, b] = p.subjectIds ?? []
    if (!a || !b || a === b || !sem.has(a) || !sem.has(b) || sem.get(a) !== sem.get(b) || !sem.get(a)) continue
    if ((lab.get(a) ?? 0) <= 0 || (lab.get(b) ?? 0) <= 0) continue
    if (used.has(a) || used.has(b)) continue
    used.add(a); used.add(b)
    out.push(p)
  }
  return out
}

export interface LabPairOffering {
  subject: Subject
  offering: SectionSubject
}

export interface LabPairMatch {
  /** null for the built-in Semester VII AR/VR ⇄ IP pair that predates this setting */
  pair: LabPair | null
  sectionId: string
  a: LabPairOffering
  b: LabPairOffering
}

/**
 * The lab-pair matches of one section: every configured pair whose two subjects the section takes, plus (unless a
 * configured pair already uses one of them) the built-in Semester VII AR/VR ⇄ IP pair. A section that takes only
 * one subject of a pair is not matched: nothing to rotate.
 */
export function labPairMatchesForSection(
  sectionId: string,
  offerings: SectionSubject[],
  subjectById: Map<string, Subject>,
  pairs: LabPair[] = [],
  includeLegacy = true,
): LabPairMatch[] {
  const mine = offerings.filter(o => o.sectionId === sectionId && o.labPeriods > 0)
  const bySubject = new Map(mine.map(o => [o.subjectId, o]))
  const out: LabPairMatch[] = []
  const usedOfferings = new Set<number>()

  for (const p of validLabPairs(pairs, [...subjectById.values()])) {
    const oa = bySubject.get(p.subjectIds[0])
    const ob = bySubject.get(p.subjectIds[1])
    const sa = oa ? subjectById.get(p.subjectIds[0]) : undefined
    const sb = ob ? subjectById.get(p.subjectIds[1]) : undefined
    if (!oa || !ob || !sa || !sb) continue
    out.push({ pair: p, sectionId, a: { subject: sa, offering: oa }, b: { subject: sb, offering: ob } })
    usedOfferings.add(oa.id); usedOfferings.add(ob.id)
  }

  if (includeLegacy) {
    // Semester VII had this rotation before it could be configured: keep it when no configured pair covers it.
    const arvr = mine.find(o => !usedOfferings.has(o.id) && isArvrLab(subjectById.get(o.subjectId)))
    const ip = mine.find(o => !usedOfferings.has(o.id) && isIpLab(subjectById.get(o.subjectId)))
    const sa = arvr ? subjectById.get(arvr.subjectId) : undefined
    const sb = ip ? subjectById.get(ip.subjectId) : undefined
    if (arvr && ip && sa && sb) out.push({ pair: null, sectionId, a: { subject: sa, offering: arvr }, b: { subject: sb, offering: ip } })
  }

  return out
}

/** The same match written for a section that only has the offerings/subjects at hand (screens and reports). */
export function labPairForOffering(
  offering: Pick<SectionSubject, 'id' | 'sectionId'>,
  all: SectionSubject[],
  subjectById: Map<string, Subject>,
  pairs: LabPair[] = [],
): LabPairMatch | null {
  for (const m of labPairMatchesForSection(offering.sectionId, all, subjectById, pairs)) {
    if (m.a.offering.id === offering.id || m.b.offering.id === offering.id) return m
  }
  return null
}

/** Lab block used by the rotation: the longer of the two (they must match; the setting refuses mismatches). */
export function labPairBlock(match: LabPairMatch): number {
  return Math.max(1, match.a.offering.labBlockLength ?? 3, match.b.offering.labBlockLength ?? 3)
}

/** Weekly blocks of ONE subject per batch (3 lab periods in 3-period blocks = 1 block). */
export function labPairRounds(match: LabPairMatch): number {
  const block = labPairBlock(match)
  return Math.max(1, Math.ceil(Math.max(match.a.offering.labPeriods, match.b.offering.labPeriods) / block))
}

export interface LabPairSession {
  /** "A", "B" (then "A2", "B2" for labs longer than one block) */
  session: string
  /** which subject Batch 1 takes in this session */
  batch1: 'a' | 'b'
  length: number
}

/**
 * The sessions of one week: two per round of lab blocks. Round 1 is A then B; longer labs repeat the rotation
 * (A2/B2, …) so every batch still gets the same number of periods of each subject.
 */
export function labPairSessions(match: LabPairMatch): LabPairSession[] {
  const length = labPairBlock(match)
  const rounds = labPairRounds(match)
  const out: LabPairSession[] = []
  for (let r = 0; r < rounds; r++) {
    out.push({ session: r === 0 ? 'A' : `A${r + 1}`, batch1: 'a', length })
    out.push({ session: r === 0 ? 'B' : `B${r + 1}`, batch1: 'b', length })
  }
  return out
}

/** Batch 1 takes ceil(strength/2) students, Batch 2 the rest (60 → 30 + 30). */
export function labPairBatchSizes(section: Pick<Section, 'studentCount'> | undefined): { batch1: number; batch2: number } {
  const total = section?.studentCount && section.studentCount > 0 ? section.studentCount : 60
  return { batch1: Math.ceil(total / 2), batch2: Math.floor(total / 2) }
}

/** Teacher ids of a lab offering (every LAB row, batch-specific or not). */
export function labTeachersOf(offering: SectionSubject, assignments: { sectionSubjectId: number; component: string; facultyId: string }[]): string[] {
  return [...new Set(assignments.filter(a => a.sectionSubjectId === offering.id && a.component === 'LAB').map(a => a.facultyId))]
}

/**
 * Why two subjects cannot be paired as labs, or null when they can. Used by the screen before anything is saved.
 * `existing` is every pair already stored. A subject may also be in an ordinary subject pair (for example with its own
 * theory paper): that only fixes who teaches its lab, and the two labs still need two different teachers, which the
 * pre-validation of the timetable checks.
 */
export function labPairProblem(
  a: Pick<Subject, 'id' | 'code' | 'name' | 'semester' | 'labPeriods' | 'deliveryType'> & { shortName?: string | null },
  b: Pick<Subject, 'id' | 'code' | 'name' | 'semester' | 'labPeriods' | 'deliveryType'> & { shortName?: string | null },
  existing: LabPair[],
): string | null {
  if (a.id === b.id) return 'Pick two different subjects.'
  if (!a.semester || a.semester !== b.semester) return `${a.code} (Sem ${a.semester ?? '–'}) and ${b.code} (Sem ${b.semester ?? '–'}) are in different semesters. Paired labs must be from the same semester.`
  for (const s of [a, b]) {
    if (isFloatingSubject(s)) return `${s.name} (${s.code}) is a floating period that nobody chooses, so it cannot be a paired lab.`
    if (labLoad(s) <= 0) return `${s.code} has no lab periods, so it cannot be a paired lab.`
  }
  for (const s of [a, b]) {
    const p = existing.find(x => x.subjectIds.includes(s.id))
    if (p) return `${s.code} is already in a paired-lab rotation. Unpair it first.`
  }
  const la = labLoad(a), lb = labLoad(b)
  if (la !== lb) return `Both labs must have the same weekly lab load: ${a.code} has ${la} lab periods and ${b.code} has ${lb}.`
  return null
}

/**
 * Automatically synchronize lab assignments for configured lab pairs:
 * In any section that has lab assignments for both subjects of a pair:
 * Slot A (when Batch 1 takes Subject A): Batch 2 takes Subject B with its teacher and lab.
 * Slot B (when Batch 1 takes Subject B): Batch 2 takes Subject A with its teacher and lab.
 * Preserves already paired assignments (with batch 1 and 2).
 */
export function syncPairedLabAssignmentsInList<T extends Assignment = Assignment>(assignments: T[], pairs: LabPair[] = []): T[] {
  if (!pairs || pairs.length === 0) return assignments
  let out = [...assignments]
  for (const p of pairs) {
    const [subAId, subBId] = p.subjectIds ?? []
    if (!subAId || !subBId || subAId === subBId) continue

    const sectionIds = [...new Set(out.map(a => a.sectionId))]
    for (const secId of sectionIds) {
      // If already paired with batch 1 and 2, do not duplicate
      const hasPairedA = out.some(a => a.sectionId === secId && (a.subjectId === subAId || a.courseId === subAId) && a.blockType === 'LAB' && a.batch === '1')
      const hasPairedB = out.some(a => a.sectionId === secId && (a.subjectId === subBId || a.courseId === subBId) && a.blockType === 'LAB' && a.batch === '1')
      if (hasPairedA && hasPairedB) continue

      const aList = out.filter(a => a.sectionId === secId && (a.subjectId === subAId || a.courseId === subAId) && a.blockType === 'LAB' && !a.batch)
      const bList = out.filter(a => a.sectionId === secId && (a.subjectId === subBId || a.courseId === subBId) && a.blockType === 'LAB' && !a.batch)
      if (aList.length === 0 || bList.length === 0) continue

      const rounds = Math.min(aList.length, bList.length)
      for (let i = 0; i < rounds; i++) {
        const a = aList[i]
        const b = bList[i]
        // remove single unbatched assignments
        out = out.filter(x => x !== a && x !== b)
        // Slot 1 (A's slot): B1 takes A, B2 takes B
        out.push({ ...a, batch: '1' } as T)
        out.push({ ...b, day: a.day, startPeriod: a.startPeriod, endPeriod: a.endPeriod, batch: '2' } as T)
        // Slot 2 (B's slot): B1 takes B, B2 takes A
        out.push({ ...b, batch: '1' } as T)
        out.push({ ...a, day: b.day, startPeriod: b.startPeriod, endPeriod: b.endPeriod, batch: '2' } as T)
      }
    }
  }
  return out
}

/**
 * Revert paired assignments for a removed pair back to single normal lab assignments.
 */
export function unpairLabAssignmentsInList<T extends Assignment = Assignment>(assignments: T[], pair: LabPair): T[] {
  const [subAId, subBId] = pair.subjectIds ?? []
  if (!subAId || !subBId) return assignments
  const out: T[] = []
  for (const a of assignments) {
    const isA = (a.subjectId === subAId || a.courseId === subAId) && a.blockType === 'LAB'
    const isB = (a.subjectId === subBId || a.courseId === subBId) && a.blockType === 'LAB'
    if (isA || isB) {
      if (a.batch === '2') continue // remove the partner copy
      if (a.batch === '1') {
        out.push({ ...a, batch: null } as T)
        continue
      }
    }
    out.push(a)
  }
  return out
}

