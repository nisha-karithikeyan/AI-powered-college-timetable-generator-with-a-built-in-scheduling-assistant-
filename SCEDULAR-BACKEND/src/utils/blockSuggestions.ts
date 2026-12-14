import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Subject } from '../types.js'
import { contiguousGroups, DEFAULT_PERIODS } from './grid.js'
import { theoryBlockOf } from './theoryBlock.js'

/**
 * "Which subjects run as periods in a row?" – read from the department's printed class timetables
 * (data/pdf_source/*_timetable.json: per section the subject lists and, under `grid`, the day × period cells as printed,
 * merged cells as one entry with from < to). Nothing is changed here: the HOD confirms each suggestion in Settings → Syllabus.
 *
 * A theory (non-lab) subject counts as "in a row" in a section when, on some day, it covers 2 or 3 back-to-back periods inside
 * one run (P1–3, P4–5, P6–8; never across tea or lunch) – one merged cell or neighbouring cells of the same subject – and at
 * least half of its periods that week are in such runs (one chance pair of a 5-period subject does not count). A subject is
 * suggested when that is true in MOST of the sections that have it (more than half, and at least 2 sections).
 */

export interface PrintedCell { from: number; to: number; text?: string; code?: string | null; lab?: boolean }
interface PrintedSection { theory?: { code: string; hours?: number }[]; practical?: unknown[]; grid?: Record<string, PrintedCell[]> }

export interface BlockSuggestion {
  subjectId: string
  code: string
  name: string
  shortName: string | null
  semester: string | null
  theoryPeriods: number
  /** the length the printed sheets show (2 or 3) */
  suggested: 2 | 3
  current: number
  /** sections where it runs in a row / sections of the printed sheets that have it */
  sectionsInRow: number
  sectionsSeen: number
  /** sections where the sheet prints it as ONE merged cell over the periods */
  sectionsMerged: number
}

export interface BlockSuggestionResult {
  /** printed sheets read (with a grid), e.g. [{ file: 'year2_sem3_timetable.json', semester: 'III', sections: 12 }] */
  sources: { file: string; semester: string | null; sections: number }[]
  suggestions: BlockSuggestion[]
  /** printed subjects that were found in a row but are not in the syllabus by that code */
  unmatched: string[]
}

const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII']

export function printedTimetableDir(): string {
  if (process.env.SCEDULAR_PRINTED_TT_DIR) return path.resolve(process.env.SCEDULAR_PRINTED_TT_DIR)
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data/pdf_source')
}

/** run of back-to-back periods each period belongs to (default grid: P1–3, P4–5, P6–8) */
const RUN_OF = (() => {
  const m = new Map<number, number>()
  contiguousGroups(DEFAULT_PERIODS).forEach((g, i) => g.forEach(p => m.set(p, i)))
  return m
})()

interface Seen { sections: number; inRow: number; merged: number; lengths: Map<number, number> }

/** per subject code (upper case): how it appears in the printed sheets of one semester */
export function analysePrinted(sections: Record<string, PrintedSection>): Map<string, Seen> {
  const out = new Map<string, Seen>()
  for (const sec of Object.values(sections)) {
    const grid = sec.grid
    if (!grid) continue
    const total = new Map<string, number>()   // theory periods of the code this week
    const inRuns = new Map<string, number>()   // of those, periods inside runs of 2+
    const longest = new Map<string, number>()
    const mergedHere = new Set<string>()
    for (const cells of Object.values(grid)) {
      const theory = cells.filter(c => !c.lab && c.code && c.from >= 1 && c.to >= c.from).map(c => ({ ...c, code: String(c.code).toUpperCase() })).sort((a, b) => a.from - b.from)
      // join neighbouring cells of the same subject inside one run
      const runs: { code: string; from: number; to: number; merged: boolean }[] = []
      for (const c of theory) {
        total.set(c.code, (total.get(c.code) ?? 0) + (c.to - c.from + 1))
        const last = runs[runs.length - 1]
        if (last && last.code === c.code && c.from === last.to + 1 && RUN_OF.get(c.from) === RUN_OF.get(last.to)) { last.to = c.to; continue }
        runs.push({ code: c.code, from: c.from, to: c.to, merged: c.to > c.from })
      }
      for (const r of runs) {
        const len = r.to - r.from + 1
        if (len < 2 || RUN_OF.get(r.from) !== RUN_OF.get(r.to)) continue
        inRuns.set(r.code, (inRuns.get(r.code) ?? 0) + len)
        longest.set(r.code, Math.max(longest.get(r.code) ?? 0, len))
        if (r.merged) mergedHere.add(r.code)
      }
    }
    for (const [code, n] of total) {
      const s = out.get(code) ?? { sections: 0, inRow: 0, merged: 0, lengths: new Map<number, number>() }
      s.sections++
      const inRow = inRuns.get(code) ?? 0
      if (inRow > 0 && inRow * 2 >= n) {
        s.inRow++
        const L = Math.min(3, longest.get(code) ?? 2)
        s.lengths.set(L, (s.lengths.get(L) ?? 0) + 1)
        if (mergedHere.has(code)) s.merged++
      }
      out.set(code, s)
    }
  }
  return out
}

/** the suggestions for the syllabus `subjects`: subjects already set to the printed length, or dismissed, are left out */
export function blockSuggestions(subjects: Subject[], dismissed: Set<string> = new Set(), dir = printedTimetableDir()): BlockSuggestionResult {
  const result: BlockSuggestionResult = { sources: [], suggestions: [], unmatched: [] }
  let files: string[] = []
  try { files = fs.readdirSync(dir).filter(f => /_timetable\.json$/i.test(f)).sort() } catch { return result }
  const byCode = new Map(subjects.map(s => [s.code.toUpperCase(), s]))
  for (const file of files) {
    let data: Record<string, PrintedSection>
    try { data = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) } catch { continue }
    if (!data || typeof data !== 'object') continue
    const withGrid = Object.values(data).filter(s => s && typeof s === 'object' && s.grid).length
    const semNo = /sem(\d)/i.exec(file)?.[1]
    const semester = semNo ? ROMAN[Number(semNo)] ?? null : null
    result.sources.push({ file, semester, sections: withGrid })
    if (!withGrid) continue
    for (const [code, seen] of analysePrinted(data)) {
      if (seen.inRow < 2 || seen.inRow * 2 <= seen.sections) continue
      const sub = byCode.get(code)
      if (!sub) { result.unmatched.push(code); continue }
      const theory = sub.theoryPeriods ?? 0
      const top = [...seen.lengths].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0] ?? 2
      const suggested = (Math.min(top, theory) >= 3 ? 3 : 2) as 2 | 3
      if (sub.deliveryType === 'LAB' || theory < 2) continue
      if (theoryBlockOf(sub) === suggested || dismissed.has(sub.id)) continue
      result.suggestions.push({
        subjectId: sub.id, code: sub.code, name: sub.name, shortName: sub.shortName ?? null, semester: sub.semester ?? semester,
        theoryPeriods: theory, suggested, current: theoryBlockOf(sub), sectionsInRow: seen.inRow, sectionsSeen: seen.sections, sectionsMerged: seen.merged,
      })
    }
  }
  result.unmatched = [...new Set(result.unmatched)].sort()
  result.suggestions.sort((a, b) => (a.semester ?? '').localeCompare(b.semester ?? '') || a.code.localeCompare(b.code))
  return result
}
