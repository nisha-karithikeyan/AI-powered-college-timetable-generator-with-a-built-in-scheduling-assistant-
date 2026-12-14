/**
 * The two past semesters a teacher reports class results for, relative to the current cycle.
 *
 * Current cycle ODD in 2026-27  -> past EVEN = 2025-26 even (last semester), past ODD = 2025-26 odd (two back).
 * Current cycle EVEN in 2026-27 -> past ODD = 2026-27 odd (last semester), past EVEN = 2025-26 even (two back).
 * A result belongs to a term when its academic year matches and its semester (I..VIII) has the term's parity.
 */
import type { FacultyResult, Subject } from '../types.js'
import { cycleOfSemester, type AcademicCycle } from './academicCycle.js'

export interface PastTerm { academicYear: string; parity: 'ODD' | 'EVEN'; label: string }
export interface PastTerms { current: { academicYear: string; cycle: AcademicCycle }; pastOdd: PastTerm; pastEven: PastTerm }

const yearLabel = (start: number) => `${start}-${String(start + 1).slice(2)}`

/** Academic year of a date: a new year starts in June ("2026-27" from June 2026 to May 2027). */
export function academicYearOf(d = new Date()): string {
  return yearLabel(d.getMonth() >= 5 ? d.getFullYear() : d.getFullYear() - 1)
}

export function pastTerms(cycle: AcademicCycle, currentYear = academicYearOf()): PastTerms {
  const start = Number(currentYear.slice(0, 4))
  const prev = yearLabel(start - 1)
  const even = cycle === 'EVEN'
  const oddYear = even ? currentYear : prev
  return {
    current: { academicYear: currentYear, cycle },
    pastOdd: { academicYear: oddYear, parity: 'ODD', label: `${oddYear} · Odd semester` },
    pastEven: { academicYear: prev, parity: 'EVEN', label: `${prev} · Even semester` },
  }
}

export function inTerm(r: Pick<FacultyResult, 'academicYear' | 'semester'>, t: PastTerm): boolean {
  return r.academicYear === t.academicYear && cycleOfSemester(r.semester) === t.parity
}

const SMALL = new Set(['and', 'of', 'the', 'for', 'in', 'to', 'a', 'an', 'on', 'with', '&', '-'])
/** Subject acronym: the syllabus short name, else the initials ("Operating Systems" -> "OS"). */
export function subjectAcronym(name: string, shortName?: string | null): string {
  if (shortName && shortName.trim()) return shortName.trim()
  const words = name.replace(/[()]/g, ' ').split(/\s+/).filter(w => w && !SMALL.has(w.toLowerCase()))
  const a = words.map(w => (/^[IVX]+$/.test(w) ? w : w[0]!.toUpperCase())).join('')
  return a || name.slice(0, 4).toUpperCase()
}

export interface PastResultRow {
  id: number; academicYear: string; semester: string
  subjectId: string | null; subjectCode: string | null; subjectName: string; shortName: string
  sections: string[]; passPercent: number
}

export function toPastRow(r: FacultyResult, subjects: Map<string, Subject>): PastResultRow {
  const sub = r.subjectId ? subjects.get(r.subjectId) : undefined
  return {
    id: r.id, academicYear: r.academicYear, semester: r.semester,
    subjectId: r.subjectId ?? null, subjectCode: r.subjectCode ?? null, subjectName: r.subjectName,
    shortName: subjectAcronym(r.subjectName, sub?.shortName), sections: r.sections ?? [], passPercent: r.passPercent,
  }
}

/** One teacher's results split into the two past terms (results from other years are left out). */
export function groupPast(results: FacultyResult[], terms: PastTerms, subjects: Map<string, Subject>) {
  const rows = (t: PastTerm) => results.filter(r => inTerm(r, t)).map(r => toPastRow(r, subjects))
    .sort((a, b) => a.semester.localeCompare(b.semester) || (a.subjectCode ?? a.subjectName).localeCompare(b.subjectCode ?? b.subjectName))
  return { pastOdd: rows(terms.pastOdd), pastEven: rows(terms.pastEven) }
}
