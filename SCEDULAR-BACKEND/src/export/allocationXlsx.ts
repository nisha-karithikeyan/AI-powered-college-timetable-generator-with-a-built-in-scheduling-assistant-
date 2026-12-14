/**
 * Teacher subject preferences as an Excel sheet (HOD, Accept preferences tab).
 *
 * One block of two rows per teacher, sorted by name without titles:
 *   Faculty (name, designation, experience; merged over both rows) | past subjects (row 1 past odd term, row 2 past even term) |
 *   pass % (one per subject line) | Option 1 (merged) | Options 2, 3 (one per row).
 * Thin borders round every block and between columns, none between the two rows of the same teacher.
 */
import ExcelJS from 'exceljs'
import type { Faculty, FacultyResult, FacultySubjectPreference, Subject, SubjectPair } from '../types.js'
import { indexPairs, pairCode, pairName, type PairIndex } from '../utils/subjectPairs.js'
import { groupPast, pastTerms, type PastResultRow, type PastTerm } from '../utils/pastTerms.js'
import { compareNames } from '../utils/names.js'
import type { AcademicCycle } from '../utils/academicCycle.js'
import { cycleOfSemester } from '../utils/academicCycle.js'

export interface AllocationSheetInput {
  faculty: Faculty[]
  subjects: Subject[]
  preferences: FacultySubjectPreference[]
  results: FacultyResult[]
  cycle: AcademicCycle
  academicYear: string
  /** limit to teachers who chose a subject of this semester; null = whole cycle */
  semester: string | null
  generatedAt?: Date
  /** subject pairs: a choice of a paired subject is shown as the pair "A + B" */
  subjectPairs?: SubjectPair[]
}

const COLLEGE = 'PANIMALAR ENGINEERING COLLEGE, CHENNAI'
const DEPARTMENT = 'B. TECH – ARTIFICIAL INTELLIGENCE AND DATA SCIENCE'
const HEADERS = ['Faculty', 'Past semesters – subject details', 'Pass %', 'Option 1', 'Options 2, 3']
const WIDTHS = [28, 62, 10, 34, 34]
const FONT = 'Calibri'
const SIZE = 10
const LINE_PT = 14 // height of one text line at 10 pt
const PAD_PT = 10
// Printed page room, in sheet points, so a teacher's two rows never split across pages.
// Excel prints a column of width w at w*7+5 px (0.75 pt per px); fit-to-width scales the sheet down to the
// printable A4-landscape width (whole percent, rounded down), and the same scale applies to row heights.
const MARGIN = { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.25, footer: 0.25 }
const SHEET_W_PT = WIDTHS.reduce((n, w) => n + (w * 7 + 5) * 0.75, 0)
const PRINT_SCALE = Math.min(1, Math.floor(((842 - (MARGIN.left + MARGIN.right) * 72) / SHEET_W_PT) * 100) / 100)
const PAGE_PT = Math.floor((595 - (MARGIN.top + MARGIN.bottom) * 72) / PRINT_SCALE) - 12 // small safety margin
const HEADER_PT = 22 // the header row, repeated on every printed page
const TITLE_PT = 22 + 18 + 20 + 16 + 6 // title rows 1-5

const INK = 'FF1F2937'
const MUTED = 'FF6B7280'
const BORDER = 'FF9CA3AF'
const HEAD_FILL = 'FF1F3A5F'
const BAND_FILL = 'FFF3F6FA'
const STATUS: Record<string, { label: string; color: string }> = {
  APPROVED: { label: 'Approved', color: 'FF15803D' },
  SUBMITTED: { label: 'Waiting for review', color: 'FFB45309' },
  CHANGES_REQUESTED: { label: 'Changes requested', color: 'FFB45309' },
  REJECTED: { label: 'Rejected', color: 'FFB91C1C' },
}

type Rich = ExcelJS.RichText
const run = (text: string, font: Partial<ExcelJS.Font> = {}): Rich => ({ text, font: { name: FONT, size: SIZE, color: { argb: INK }, ...font } })

/** "2025-26" -> "2025-26"; term label used in the sheet, e.g. "Odd 2025-26". */
const termName = (t: PastTerm) => `${t.parity === 'ODD' ? 'Odd' : 'Even'} ${t.academicYear}`

function experienceText(f: Faculty): string {
  const n = f.allocationExperience ?? ((f.previousExperience ?? 0) + (f.currentExperience ?? 0) || undefined)
  if (n == null) return 'Experience: not entered'
  return `Experience: ${n} ${n === 1 ? 'year' : 'years'}`
}

function pctText(p: number): string {
  return `${Number.isInteger(p) ? p : p.toFixed(1)}%`
}

/** "CS3452 FLAT (Sem V) – sections B, D, F": kept short so one subject stays on one line next to its pass %. */
function subjectLine(r: PastResultRow): string {
  const code = r.subjectCode ? `${r.subjectCode} ` : ''
  const secs = r.sections.length ? ` – section${r.sections.length > 1 ? 's' : ''} ${r.sections.join(', ')}` : ''
  return `${code}${r.shortName} (Sem ${r.semester})${secs}`
}

/** Approximate number of printed lines a text takes in a column of the given character width. */
function linesFor(text: string, width: number, factor = 1.05): number {
  const usable = Math.max(8, Math.floor(width * factor))
  return text.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / usable)), 0)
}

/** The option title: "CODE – Name", or for a pair "CODE A + CODE B – Name A + Name B". */
export function optionTitle(subjectId: string, subjects: Map<string, Subject>, pairs: PairIndex = indexPairs([])): string {
  const pair = pairs.bySubject.get(subjectId)
  const a = pair && subjects.get(pair.subjectIds[0]), b = pair && subjects.get(pair.subjectIds[1])
  if (a && b) return `${pairCode(a, b)} – ${pairName(a, b)}`
  const s = subjects.get(subjectId)
  return s ? `${s.code} – ${s.name}` : subjectId
}

function optionRich(p: FacultySubjectPreference | undefined, subjects: Map<string, Subject>, pairs?: PairIndex): { value: ExcelJS.CellValue; text: string } {
  if (!p) return { value: '', text: '' }
  const title = optionTitle(p.subjectId, subjects, pairs)
  const st = STATUS[p.status] ?? { label: p.status, color: MUTED }
  const meta = `Semester ${p.semester} · `
  return {
    value: { richText: [run(title, { bold: true }), run(`\n${meta}`, { color: { argb: MUTED } }), run(st.label, { color: { argb: st.color }, bold: true })] },
    text: `${title}\n${meta}${st.label}`,
  }
}

export function preferenceSheetTitle(cycle: AcademicCycle, academicYear: string, semester: string | null): string {
  const c = cycle === 'ODD' ? 'Odd semester' : cycle === 'EVEN' ? 'Even semester' : 'Both semesters'
  return `Teacher subject preferences – ${c} ${academicYear}${semester ? ` – Semester ${semester}` : ''}`
}

export async function buildAllocationWorkbook(input: AllocationSheetInput): Promise<ExcelJS.Workbook> {
  const { faculty, subjects, cycle, academicYear, semester } = input
  const subs = new Map(subjects.map(s => [s.id, s]))
  const pairIdx = indexPairs(input.subjectPairs ?? [])
  const terms = pastTerms(cycle, academicYear)
  // preferences of this cycle that the teacher has sent (drafts are not shown)
  const prefs = input.preferences.filter(p => p.status !== 'DRAFT' && (cycle === 'BOTH' || cycleOfSemester(p.semester) === cycle))
  const prefsBy = new Map<string, FacultySubjectPreference[]>()
  for (const p of prefs) prefsBy.set(p.facultyId, [...(prefsBy.get(p.facultyId) ?? []), p])
  for (const list of prefsBy.values()) list.sort((a, b) => a.preferenceRank - b.preferenceRank || a.id - b.id)
  const resultsBy = new Map<string, FacultyResult[]>()
  for (const r of input.results) resultsBy.set(r.facultyId, [...(resultsBy.get(r.facultyId) ?? []), r])

  const teachers = faculty
    .filter(f => f.role !== 'HOD' || prefsBy.has(f.id))
    .filter(f => !semester || (prefsBy.get(f.id) ?? []).some(p => p.semester === semester))
    .sort((a, b) => compareNames(a.name, b.name))

  const wb = new ExcelJS.Workbook()
  wb.creator = 'SCEDULAR'
  wb.created = input.generatedAt ?? new Date()
  const ws = wb.addWorksheet('Preferences', {
    views: [{ state: 'frozen', ySplit: 6, showGridLines: false }],
    pageSetup: {
      paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0,
      horizontalCentered: true, printTitlesRow: '6:6',
      margins: MARGIN,
    },
    headerFooter: { oddFooter: '&L&8SCEDULAR – teacher subject preferences&R&8Page &P of &N' },
  })
  ws.columns = WIDTHS.map(width => ({ width }))

  // ── title rows ──
  const generated = (input.generatedAt ?? new Date()).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
  const titles: Array<[string, Partial<ExcelJS.Font>, number]> = [
    [COLLEGE, { bold: true, size: 14 }, 22],
    [DEPARTMENT, { bold: true, size: 11 }, 18],
    [preferenceSheetTitle(cycle, academicYear, semester), { bold: true, size: 12, color: { argb: HEAD_FILL } }, 20],
    [`Past results: ${termName(terms.pastOdd)} (row 1) and ${termName(terms.pastEven)} (row 2) · ${teachers.length} teachers · Generated ${generated}`, { size: 9, italic: true, color: { argb: MUTED } }, 16],
  ]
  titles.forEach(([text, font, h], i) => {
    const r = i + 1
    ws.mergeCells(r, 1, r, HEADERS.length)
    const c = ws.getCell(r, 1)
    c.value = text
    c.font = { name: FONT, size: SIZE, color: { argb: INK }, ...font }
    c.alignment = { horizontal: 'center', vertical: 'middle' }
    ws.getRow(r).height = h
  })
  ws.getRow(5).height = 6

  // ── header ──
  const head = ws.getRow(6)
  head.values = HEADERS
  head.height = HEADER_PT
  head.eachCell(c => {
    c.font = { name: FONT, size: 10.5, bold: true, color: { argb: 'FFFFFFFF' } }
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEAD_FILL } }
    c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
    c.border = { top: { style: 'thin', color: { argb: HEAD_FILL } }, bottom: { style: 'thin', color: { argb: HEAD_FILL } }, left: { style: 'thin', color: { argb: 'FFFFFFFF' } }, right: { style: 'thin', color: { argb: 'FFFFFFFF' } } }
  })

  // ── one block per teacher ──
  const line = { style: 'thin' as const, color: { argb: BORDER } }
  let r = 7
  let used = TITLE_PT + HEADER_PT // points used on the current printed page
  teachers.forEach((f, idx) => {
    const top = r, bottom = r + 1
    const band = idx % 2 === 1
    const past = groupPast(resultsBy.get(f.id) ?? [], terms, subs)
    const options = prefsBy.get(f.id) ?? []
    const heights = [0, 0]

    const style = (c: ExcelJS.Cell, pos: 'top' | 'bottom' | 'both', align: Partial<ExcelJS.Alignment> = {}) => {
      c.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true, ...(align.horizontal && align.horizontal !== 'left' ? {} : { indent: 1 }), ...align }
      if (!c.font) c.font = { name: FONT, size: SIZE, color: { argb: INK } }
      c.border = { left: line, right: line, ...(pos !== 'bottom' ? { top: line } : {}), ...(pos !== 'top' ? { bottom: line } : {}) }
      if (band) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BAND_FILL } }
    }
    const setFont = (c: ExcelJS.Cell, font: Partial<ExcelJS.Font> = {}) => { c.font = { name: FONT, size: SIZE, color: { argb: INK }, ...font } }

    // A: faculty, merged
    ws.mergeCells(top, 1, bottom, 1)
    const a = ws.getCell(top, 1)
    const facText = `${f.name}\n${f.designation ?? 'Designation not entered'}\n${experienceText(f)}`
    a.value = { richText: [run(f.name, { bold: true }), run(`\n${f.designation ?? 'Designation not entered'}`), run(`\n${experienceText(f)}`, { color: { argb: MUTED } })] }
    style(a, 'both')
    const facLines = linesFor(facText, WIDTHS[0]!)

    // B + C: past odd (top row) and past even (bottom row); one pass % per subject line
    ;([[top, past.pastOdd, terms.pastOdd, 'top'], [bottom, past.pastEven, terms.pastEven, 'bottom']] as const).forEach(([row, list, term, pos], i) => {
      const b = ws.getCell(row, 2), c = ws.getCell(row, 3)
      if (list.length === 0) {
        b.value = { richText: [run(`${termName(term)}: `, { bold: true, color: { argb: MUTED } }), run('no results entered', { italic: true, color: { argb: MUTED } })] }
        c.value = '–'; setFont(c, { color: { argb: MUTED } })
        heights[i] = 1
      } else {
        const lines = list.map(subjectLine)
        b.value = { richText: lines.flatMap((l, k) => [run(`${k ? '\n' : ''}${termName(term)}: `, { bold: true, color: { argb: MUTED } }), run(l)]) }
        // a subject line that wraps gets blank lines after its % so the next % stays level with the next subject
        const wraps = lines.map(l => linesFor(`${termName(term)}: ${l}`, WIDTHS[1]!))
        c.value = { richText: list.map((x, k) => run(`${k ? '\n' : ''}${pctText(x.passPercent)}${'\n'.repeat(wraps[k]! - 1)}`, { bold: true, color: { argb: x.passPercent >= 90 ? 'FF15803D' : x.passPercent < 75 ? 'FFB91C1C' : INK } })) }
        heights[i] = wraps.reduce((n, w) => n + w, 0)
      }
      style(b, pos)
      style(c, pos, { horizontal: 'center' })
    })

    // D: option 1, merged
    ws.mergeCells(top, 4, bottom, 4)
    const d = ws.getCell(top, 4)
    let dLines = 1
    if (options[0]) { const o = optionRich(options[0], subs, pairIdx); d.value = o.value; dLines = linesFor(o.text, WIDTHS[3]!, 0.95) }
    else { d.value = options.length ? '' : 'No preference submitted'; setFont(d, { italic: true, color: { argb: MUTED } }) }
    style(d, 'both')

    // E: option 2 (top row), option 3 and any further ones (bottom row)
    ;([[top, options.slice(1, 2), 'top'], [bottom, options.slice(2), 'bottom']] as const).forEach(([row, list, pos], i) => {
      const e = ws.getCell(row, 5)
      if (list.length) {
        const parts = list.map(p => optionRich(p, subs, pairIdx))
        e.value = { richText: parts.flatMap((p, k) => [...(k ? [run('\n')] : []), ...((p.value as ExcelJS.CellRichTextValue).richText)]) }
        heights[i] = Math.max(heights[i]!, parts.reduce((n, p) => n + linesFor(p.text, WIDTHS[4]!, 0.95), 0))
      } else {
        e.value = options.length ? '–' : ''
        setFont(e, { color: { argb: MUTED } })
        e.alignment = { horizontal: 'center' }
      }
      style(e, pos, list.length ? {} : { horizontal: 'center' })
    })

    // row heights: each row fits its own lines; together they fit the merged faculty and option 1 cells
    let [h1, h2] = heights.map(n => Math.max(1, n)) as [number, number]
    const merged = Math.max(facLines, dLines)
    if (h1 + h2 < merged) { const extra = merged - h1 - h2; h1 += Math.ceil(extra / 2); h2 += Math.floor(extra / 2) }
    ws.getRow(top).height = h1 * LINE_PT + PAD_PT
    ws.getRow(bottom).height = h2 * LINE_PT + PAD_PT
    const blockPt = (h1 + h2) * LINE_PT + 2 * PAD_PT
    if (used + blockPt > PAGE_PT && top > 7) { ws.getRow(top - 1).addPageBreak(); used = HEADER_PT }
    used += blockPt
    r += 2
  })

  if (teachers.length === 0) {
    ws.mergeCells(7, 1, 7, HEADERS.length)
    const c = ws.getCell(7, 1)
    c.value = semester ? `No teacher has chosen a Semester ${semester} subject yet.` : 'No teachers yet.'
    c.font = { name: FONT, size: SIZE, italic: true, color: { argb: MUTED } }
    c.alignment = { horizontal: 'center', vertical: 'middle' }
    ws.getRow(7).height = 22
  }

  // exceljs puts a '$' before each part itself, so this is written as $A$1:$E$<last>
  ws.pageSetup.printArea = `A$1:E$${Math.max(7, r - 1)}`
  return wb
}
