/**
 * Class timetable sheets in the department's printed format: college heading, the Day x Period grid with the
 * tea / lunch break columns, then "SUBJECT HANDLING THEORY" and "PRACTICALS" tables (code, title, L T P C, hours
 * allocated, staff) and the class in-charge. One A4 page per section.
 */
import PDFDocument from 'pdfkit'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Assignment, Faculty, Period, ScheduleConfig, Section, SectionSubject, Subject, TeachingAssignment } from '../types.js'
import { collapseSharedRoomSplits } from '../utils/sharedRoomSplit.js'

export const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII']
const SEM_NUM: Record<string, number> = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8 }
export const GREY = '#d9d9d9'
/** Bookman's own line height is airy; the printed sheets set it tighter. */
export const LG = -2.2

// The printed sheets are set in URW Bookman (Light for body, Demi for headings); fall back to Times if the files are missing.
const FONT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'assets', 'fonts')
const HAVE_BOOKMAN = existsSync(join(FONT_DIR, 'URWBookman-Light.otf')) && existsSync(join(FONT_DIR, 'URWBookman-Demi.otf'))
export const LIGHT = HAVE_BOOKMAN ? 'Bookman-Light' : 'Times-Roman'
export const DEMI = HAVE_BOOKMAN ? 'Bookman-Demi' : 'Times-Bold'

/** x-boundaries (pt) of the day column and the period / break columns, centered symmetrically on A4 (width 595.28 pt). */
const GRID_X = [21.7, 70.8, 126.1, 175.7, 225.2, 276.2, 325.7, 375.3, 427.4, 480.0, 529.7, 573.6]

interface Profile {
  /** [text key, top, size, face] for the four heading lines */
  title: [string, number, number, 'D' | 'L'][]
  gridTop: number
  rowH: number
  theoryTop: number
  /** 9 x-boundaries of the CODE | TITLE | L | T | P | C | HOURS | STAFF tables */
  tableX: number[]
}
const T4 = [21.7, 99.6, 229.8, 263.3, 295.9, 323.5, 354.0, 433.4, 573.6]
const PROFILES: Record<number, Profile> = {
  2: { title: [['L1', 18, 11, 'D'], ['L2', 30, 9.5, 'D'], ['L3', 42, 9.5, 'D'], ['L4', 54, 9.5, 'D']], gridTop: 66, rowH: 30, theoryTop: 275, tableX: [21.7, 104.3, 261.1, 288.0, 315.0, 340.0, 366.9, 446.3, 573.6] },
  3: { title: [['L1', 20, 12, 'D'], ['L2', 34, 10, 'D'], ['L3', 47, 10, 'D'], ['L4', 60, 10, 'D']], gridTop: 72, rowH: 32, theoryTop: 290, tableX: T4 },
  4: { title: [['L1', 25, 12, 'D'], ['L2', 40, 10, 'D'], ['L3', 53, 10, 'D'], ['L4', 66, 10, 'D']], gridTop: 78, rowH: 33, theoryTop: 300, tableX: T4 },
}

export interface SheetInput {
  semester: string
  sections: Section[]
  subjects: Subject[]
  sectionSubjects: SectionSubject[]
  teachingAssignments: TeachingAssignment[]
  faculty: Faculty[]
  assignments: Assignment[]
  config: ScheduleConfig
  /** e.g. "2026-2027". Defaults to the academic year containing today. */
  academicYear?: string
}

/** Short label for a subject on the grid: the stored short name, else the initials of its main words. */
export function shortNameOf(s: Subject): string {
  if (s.shortName && s.shortName.trim()) return s.shortName.trim()
  const skip = new Set(['and', 'of', 'the', 'for', 'in', 'with', 'to', 'a', 'an', 'on', 'at', 'laboratory', 'lab'])
  const words = s.name.replace(/\(.*?\)/g, ' ').split(/[\s\-/&,]+/).filter(w => w && !skip.has(w.toLowerCase()))
  const initials = words.map(w => w[0].toUpperCase()).join('')
  return initials.length >= 2 ? initials.slice(0, 6) : s.name.slice(0, 6).toUpperCase()
}

/** Variant codes such as "23CS1908-FSD" (two subjects sharing one printed code) print as the base code. */
export const printCode = (code: string) => (/^\d{2}[A-Z]{2}\d{4}-[A-Z]+$/.test(code) ? code.split('-')[0] : code)

/** Title of the lab row of an integrated subject: "<name> Lab", unless the name already says "Lab Integrated". */
const labRowTitle = (name: string) => (/integrated|lab/i.test(name) ? name : `${name} Lab`)

/** Printed L-T-P-C for a subject. */
function ltpc(s: Subject): [number, number, number, number] {
  const c = s.credits ?? 0
  if (s.ltp) return [s.ltp[0], s.ltp[1], s.ltp[2], c]
  if (s.deliveryType === 'LAB') return [0, 0, 4, c]
  if (s.deliveryType === 'INTEGRATED') return [Math.max(0, c - 1), 0, 2, c]
  // Project Work has no grid periods; the printed sheet still carries its curriculum L-T-P (an 8-credit project = 0 0 16).
  if (s.deliveryType === 'PROJECT') return [0, 0, Math.max(0, c * 2), c]
  return [c, 0, 0, c]
}

/**
 * "HOURS ALLOCATED" on the printed sheet: the periods the timetable places. Project Work is not placed in the grid, so it
 * shows the weekly guidance hours allotted to it (half its credits: an 8-credit project = 4 h).
 */
function allocatedHours(s: Subject, ss: SectionSubject): number {
  if (ss.labPeriods || ss.theoryPeriods) return ss.labPeriods || ss.theoryPeriods
  return s.deliveryType === 'PROJECT' ? Math.ceil((s.credits ?? 0) / 2) : 0
}

export const fmtTime = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number)
  return `${h > 12 ? h - 12 : h}.${String(m).padStart(2, '0')}`
}
export const toMin = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m }

function academicYearLabel(now = new Date()): string {
  const y = now.getFullYear()
  return now.getMonth() >= 5 ? `${y}-${y + 1}` : `${y - 1}-${y}`
}

export type Col = { kind: 'period'; period: Period } | { kind: 'break'; from: string; to: string; label: 'TEA' | 'LUNCH' }

export function buildColumns(config: ScheduleConfig): Col[] {
  const ps = config.periods.filter(p => p.schedulable !== false).sort((a, b) => a.index - b.index)
  const cols: Col[] = []
  ps.forEach((p, i) => {
    if (i > 0) {
      const prev = ps[i - 1]
      if (toMin(p.start) > toMin(prev.end)) cols.push({ kind: 'break', from: prev.end, to: p.start, label: toMin(p.start) - toMin(prev.end) >= 30 ? 'LUNCH' : 'TEA' })
    }
    cols.push({ kind: 'period', period: p })
  })
  return cols
}

export function renderClassTimetablesPdf(input: SheetInput, doc: InstanceType<typeof PDFDocument>, hasPrecedingPages = false): number {
  const { semester, subjects, sectionSubjects, teachingAssignments, faculty, assignments, config } = input
  const n = SEM_NUM[semester]
  const yearRoman = ROMAN[Math.ceil(n / 2)]
  const ay = input.academicYear ?? academicYearLabel()
  const subjectById = new Map(subjects.map(s => [s.id, s]))
  const facultyName = new Map(faculty.map(f => [f.id, f.name]))
  const cols = buildColumns(config)
  const days = config.workingDays

  const sections = [...input.sections].sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }))
  let pages = 0

  for (const section of sections) {
    if (pages > 0 || hasPrecedingPages) {
      doc.addPage()
      hasPrecedingPages = false
    }
    pages++
    const letter = section.id.slice(-1)
    const mine = assignments.filter(a => a.sectionId === section.id)
    const offered = sectionSubjects.filter(ss => ss.sectionId === section.id).sort((a, b) => a.id - b.id)
    const staff = (ssId: number, comp?: 'THEORY' | 'LAB') => {
      let matches = comp ? teachingAssignments.filter(t => t.sectionSubjectId === ssId && t.component === comp) : []
      if (!matches.length) {
        matches = teachingAssignments.filter(t => t.sectionSubjectId === ssId)
      }
      const names: string[] = []
      for (const t of matches) {
        const n = facultyName.get(t.facultyId)
        if (n && !names.includes(n)) names.push(n)
        if (t.partnerFacultyId) {
          const pn = facultyName.get(t.partnerFacultyId)
          if (pn && !names.includes(pn)) names.push(pn)
        }
      }
      if (!names.length) {
        const asgFac = mine
          .filter(a => a.sectionSubjectId === ssId || a.subjectId === sectionSubjects.find(s => s.id === ssId)?.subjectId)
          .flatMap(a => [facultyName.get(a.facultyId), a.partnerFacultyId ? facultyName.get(a.partnerFacultyId) : null])
          .filter(Boolean) as string[]
        for (const n of asgFac) {
          if (!names.includes(n)) names.push(n)
        }
      }
      return names.join(' / ')
    }

    // ── rows of the two tables ──
    type Row = { code: string; title: string; ltpc: (number | string)[]; hours: number | string; staff: string }
    const theory: Row[] = [], practical: Row[] = [], projects: Row[] = [], libraryRows: Row[] = []
    for (const ss of offered) {
      const s = subjectById.get(ss.subjectId)
      if (!s) continue
      const isLibrary = (s.shortName ?? '').trim().toUpperCase() === 'LIB' || /^LIBRARY/i.test(s.code ?? '')
      const lt: (number | string)[] = isLibrary ? ['', '', '', ''] : ltpc(s)   // the printed Library row has no code or L-T-P-C
      // Library is a floating period. The department's sheet does NOT include it as a row in the
      // SUBJECT HANDLING THEORY table; instead, its staff incharge is printed at the bottom as "LIBRARY INCHARGE".
      if (isLibrary) {
        const staffName = staff(ss.id, 'THEORY') || staff(ss.id, 'LAB')
        libraryRows.push({ code: '', title: s.shortName?.trim() || 'LIB', ltpc: lt, hours: allocatedHours(s, ss), staff: staffName })
        continue
      }
      // Project Work never appears in the Day x Period grid. It is printed as the last row of PRACTICALS, with the guide
      // the HOD assigned to that section (a THEORY teaching assignment with 0 periods).
      if (s.deliveryType === 'PROJECT') {
        projects.push({ code: s.code, title: s.name, ltpc: lt, hours: allocatedHours(s, ss), staff: staff(ss.id, 'THEORY') || staff(ss.id, 'LAB') })
        continue
      }
      const asPractical = s.printAs === 'PRACTICAL' || (s.deliveryType === 'LAB' && s.printAs !== 'THEORY')
      if (asPractical) {
        const comp = ss.labPeriods > 0 && ss.theoryPeriods === 0 ? 'LAB' : 'THEORY'
        practical.push({ code: s.code, title: s.name, ltpc: lt, hours: allocatedHours(s, ss), staff: staff(ss.id, comp) || staff(ss.id, 'LAB') || staff(ss.id, 'THEORY') })
        continue
      }
      if (ss.theoryPeriods > 0) theory.push({ code: s.code, title: s.name, ltpc: lt, hours: ss.theoryPeriods, staff: staff(ss.id, 'THEORY') })
      if (ss.labPeriods > 0 && s.deliveryType === 'INTEGRATED') practical.push({ code: s.code, title: labRowTitle(s.name), ltpc: lt, hours: ss.labPeriods, staff: staff(ss.id, 'LAB') })
    }
    practical.push(...projects)   // projects always close the PRACTICALS table

    // ── geometry (measured from the printed II / III / IV year sheets) ──
    const P = PROFILES[Math.ceil(n / 2)] ?? PROFILES[4]
    const gx = GRID_X[0], gw = GRID_X[GRID_X.length - 1] - GRID_X[0]
    const headH = 32, rowH = P.rowH
    // The measured positions are only a starting point: the grid must start BELOW the last heading line ("SECTION A") and the
    // theory heading must start BELOW the grid, whatever the font and the number of working days are.
    const lastTitle = P.title[P.title.length - 1]
    const gy = Math.max(P.gridTop, lastTitle[1] + lastTitle[2] * 1.3 + 4)
    const gridBottom = gy + headH + rowH * days.length
    const theoryTop = Math.max(P.theoryTop, gridBottom + 8)
    const edges = P.tableX
    const heads = ['CODE', 'COURSE TITLE', 'L', 'T', 'P', 'C', 'HOURS\nALLOCATED', 'STAFF NAME']
    const fits = (fs: number, minRow: number) => {
      const lh = fs * 1.2
      const rh = (r: Row) => Math.max(minRow, Math.max(doc.font(LIGHT).fontSize(fs).heightOfString(r.title, { width: edges[2] - edges[1] - 8, lineGap: LG }), doc.heightOfString(r.staff, { width: edges[8] - edges[7] - 8, lineGap: LG })) + 3)
      const total = (rows: Row[]) => 22 + rows.reduce((a, r) => a + rh(r), 0)
      return { rh, bottom: theoryTop + 10 + total(theory) + 10 + 10 + total(practical) + 16 + (libraryRows.length ? 12 : 0) + 10 }
    }
    let fs = 9.5, minRow = 18
    let fit = fits(fs, minRow)
    while (fit.bottom > 842 - 25 && (fs > 6.5 || minRow > 13)) {
      if (minRow > 15) minRow -= 1
      else { fs = Math.max(6.5, fs - 0.4); minRow = Math.max(13, minRow - 0.5) }
      fit = fits(fs, minRow)
    }
    const rowHeight = fit.rh

    // ── heading ──
    doc.fillColor('#000')
    P.title.forEach(([txt, top, size, face], i) => {
      doc.font(face === 'D' ? DEMI : LIGHT).fontSize(size)
      const t = txt === 'L1' ? 'PANIMALAR ENGINEERING COLLEGE, CHENNAI'
        : txt === 'L2' ? 'B. TECH – ARTIFICIAL INTELLIGENCE AND DATA SCIENCE'
        : txt === 'L3' ? `${yearRoman} YEAR / ${semester} SEM – ${n % 2 ? 'ODD' : 'EVEN'} SEM (${ay})` : `SECTION ${letter}`
      doc.text(t, 0, top, { width: 595.28, align: 'center', lineBreak: false })
      void i
    })

    doc.lineWidth(0.75).strokeColor('#000')
    const box = (x: number, y: number, w: number, h: number, fill?: string) => {
      if (fill) doc.rect(x, y, w, h).fillAndStroke(fill, '#000')
      else doc.rect(x, y, w, h).stroke('#000')
    }
    const textIn = (txt: string, x: number, y: number, w: number, h: number, o: { bold?: boolean; size?: number; align?: 'left' | 'center'; pad?: number } = {}) => {
      const size = o.size ?? 11
      doc.font(o.bold ? DEMI : LIGHT).fontSize(size).fillColor('#000')
      const pad = o.pad ?? 3
      const th = doc.heightOfString(txt, { width: w - 2 * pad, align: o.align ?? 'center', lineGap: LG })
      doc.text(txt, x + pad, y + Math.max(1, (h - th) / 2), { width: w - 2 * pad, align: o.align ?? 'center', lineGap: LG })
    }

    // ── grid: columns are the 11 fixed x-boundaries of the printed sheet (day | 4 periods | tea | 2 | lunch | 3) ──
    const dayW = GRID_X[1] - GRID_X[0]
    const colX = (i: number) => GRID_X[i + 1]
    const colWd = (i: number, span = 1) => GRID_X[i + 1 + span] - GRID_X[i + 1]
    void gw
    box(gx, gy, dayW, headH, GREY)
    textIn('Time', gx, gy + 5, dayW, 12, { bold: true, align: 'left', pad: 5 })
    textIn('Day', gx, gy + headH - 19, dayW, 12, { bold: true, align: 'left', pad: 5 })
    cols.forEach((c, i) => {
      box(colX(i), gy, colWd(i), headH, GREY)
      const [a, b] = c.kind === 'period' ? [c.period.start, c.period.end] : [c.from, c.to]
      textIn(`${fmtTime(a)}\n-\n${fmtTime(b)}`, colX(i), gy, colWd(i), headH, { bold: true })
    })

    days.forEach((day, di) => {
      const y = gy + headH + di * rowH
      box(gx, y, dayW, rowH, GREY)
      textIn(day, gx, y, dayW, rowH, { bold: true, align: 'left', pad: 5 })
      let ci = 0
      while (ci < cols.length) {
        const c = cols[ci]
        if (c.kind === 'break') { ci++; continue }
        const matching = mine.filter(m => m.day === day && m.startPeriod <= c.period.index && m.endPeriod >= c.period.index)
        const displayMatching = matching.length > 1 ? collapseSharedRoomSplits(matching) : matching
        const a = displayMatching[0]
        let span = 1
        if (a && a.startPeriod === c.period.index && a.endPeriod > a.startPeriod) {
          span = 0
          for (let k = ci; k < cols.length; k++) {
            const ck = cols[k]
            if (ck.kind === 'period' && ck.period.index >= a.startPeriod && ck.period.index <= a.endPeriod) span++
            else break
          }
        }
        let label = ''
        let isLabOrLib = false
        if (displayMatching.length > 1) {
          const parts = displayMatching.map(m => {
            const subj = subjectById.get(m.subjectId ?? m.courseId)
            const sn = subj ? shortNameOf(subj) : m.courseId
            const isLib = (subj?.shortName ?? '').trim().toUpperCase() === 'LIB' || /^LIBRARY/i.test(subj?.code ?? '') || sn.toUpperCase() === 'LIB' || /LIB/i.test(m.courseId)
            const isLab = m.blockType === 'LAB' || subj?.deliveryType === 'LAB' || subj?.category === 'LAB_ONLY' || /\blab\b/i.test(sn) || /\blab\b/i.test(subj?.name ?? '')
            if (isLab || isLib) isLabOrLib = true
            const labText = sn
            return m.batch ? `B${m.batch}: ${labText}` : labText
          })
          label = parts.join('\n')
        } else if (a) {
          const collapsedSameSub = matching.length > 1 && displayMatching.length === 1
          const subj = subjectById.get(a.subjectId ?? a.courseId)
          const sn = subj ? shortNameOf(subj) : a.courseId
          const isLib = (subj?.shortName ?? '').trim().toUpperCase() === 'LIB' || /^LIBRARY/i.test(subj?.code ?? '') || sn.toUpperCase() === 'LIB' || /LIB/i.test(a.courseId)
          const isLab = a.blockType === 'LAB' || subj?.deliveryType === 'LAB' || subj?.category === 'LAB_ONLY' || /\blab\b/i.test(sn) || /\blab\b/i.test(subj?.name ?? '')
          if (isLab || isLib) isLabOrLib = true
          const labText = sn
          label = !collapsedSameSub && a.batch ? `B${a.batch}: ${labText}` : labText
        }
        box(colX(ci), y, colWd(ci, span), rowH)
        if (label) textIn(label, colX(ci), y, colWd(ci, span), rowH, { size: displayMatching.length > 1 ? 9.5 : 11, bold: isLabOrLib })
        ci += span
      }
    })
    cols.forEach((c, i) => {
      if (c.kind !== 'break') return
      box(colX(i), gy + headH, colWd(i), rowH * days.length)
      const letters = (c.label === 'TEA' ? 'TEA BREAK' : 'LUNCH BREAK').split('').map(ch => (ch === ' ' ? '' : ch))
      const lh = Math.min(12, (rowH * days.length - 10) / letters.length)
      const total = letters.length * lh
      doc.font(DEMI).fontSize(11).fillColor('#000')
      letters.forEach((ch, k) => doc.text(ch, colX(i), gy + headH + (rowH * days.length - total) / 2 + k * lh, { width: colWd(i), align: 'center', lineBreak: false }))
    })

    // ── footer tables ──
    const drawTable = (y0: number, rows: Row[]) => {
      const hh = 22
      heads.forEach((h, i) => { box(edges[i], y0, edges[i + 1] - edges[i], hh, GREY); textIn(h, edges[i], y0, edges[i + 1] - edges[i], hh, { bold: true, size: fs - 0.5 }) })
      let y = y0 + hh
      for (const r of rows) {
        const h = rowHeight(r)
        const vals = [printCode(r.code), r.title, String(r.ltpc[0]), String(r.ltpc[1]), String(r.ltpc[2]), String(r.ltpc[3]), String(r.hours), r.staff]
        vals.forEach((v, i) => { box(edges[i], y, edges[i + 1] - edges[i], h); textIn(v, edges[i], y, edges[i + 1] - edges[i], h, { size: fs, align: i === 1 || i === 7 || i === 0 ? 'left' : 'center', pad: 4 }); })
        y += h
      }
      return y
    }
    let y = theoryTop
    doc.font(DEMI).fontSize(11).fillColor('#000').text('SUBJECT HANDLING THEORY', 0, y, { width: 595.28, align: 'center', lineBreak: false })
    y = drawTable(y + 14, theory) + 14
    doc.font(DEMI).fontSize(11).text('PRACTICALS', 0, y, { width: 595.28, align: 'center', lineBreak: false })
    y = drawTable(y + 14, practical) + 20
    let incharge = section.classIncharge ? (facultyName.get(section.classIncharge) ?? section.classIncharge) : undefined
    if (!incharge) {
      const secLetter = section.id.replace(/^Y\d(S\d)?-/, '').trim()
      const counterpart = sections.find(s => s.id !== section.id && s.year === section.year && s.id.replace(/^Y\d(S\d)?-/, '').trim() === secLetter && s.classIncharge)
      if (counterpart && counterpart.classIncharge) {
        incharge = facultyName.get(counterpart.classIncharge) ?? counterpart.classIncharge
      }
    }
    if (!incharge) {
      const secLetter = section.id.replace(/^Y\d(S\d)?-/, '').trim()
      const sibling = sections.find(s => s.id.replace(/^Y\d(S\d)?-/, '').trim() === secLetter && s.classIncharge)
      if (sibling && sibling.classIncharge) {
        incharge = facultyName.get(sibling.classIncharge) ?? sibling.classIncharge
      }
    }
    doc.font(DEMI).fontSize(11)
    let libraryIncharge = libraryRows.map(r => r.staff).find(Boolean) ?? ''
    if (!libraryIncharge) {
      const libOfferings = offered.filter(o => {
        const sub = subjectById.get(o.subjectId)
        return sub && ((sub.shortName ?? '').trim().toUpperCase() === 'LIB' || /^LIBRARY/i.test(sub.code ?? ''))
      })
      for (const lo of libOfferings) {
        const st = staff(lo.id, 'THEORY') || staff(lo.id, 'LAB')
        if (st) { libraryIncharge = st; break }
      }
    }
    if (!libraryIncharge && (section as any).libraryIncharge) {
      libraryIncharge = facultyName.get((section as any).libraryIncharge) ?? (section as any).libraryIncharge
    }
    if (!libraryIncharge) {
      const libAsg = mine.find(m => {
        const sub = subjectById.get(m.subjectId ?? m.courseId)
        return (sub?.shortName ?? '').trim().toUpperCase() === 'LIB' || /^LIBRARY/i.test(sub?.code ?? '') || (m.courseId ?? '').toUpperCase() === 'LIB'
      })
      if (libAsg && libAsg.facultyId) {
        libraryIncharge = facultyName.get(libAsg.facultyId) ?? libAsg.facultyId
      }
    }
    const hasLibrary = libraryRows.length > 0 || !!libraryIncharge || mine.some(m => {
      const sub = subjectById.get(m.subjectId ?? m.courseId)
      return (sub?.shortName ?? '').trim().toUpperCase() === 'LIB' || /^LIBRARY/i.test(sub?.code ?? '') || (m.courseId ?? '').toUpperCase() === 'LIB'
    })
    if (!libraryIncharge && incharge && hasLibrary) {
      libraryIncharge = incharge
    }
    if (hasLibrary) {
      doc.text('LIBRARY IN CHARGE', edges[0] + 4, y, { lineBreak: false })
      doc.text(`: ${libraryIncharge || ''}`, edges[0] + 130, y, { lineBreak: false })
      y += 16
    }
    doc.text('CLASS INCHARGE', edges[0] + 4, y, { lineBreak: false })
    doc.text(`: ${incharge || ''}`, edges[0] + 130, y, { lineBreak: false })
  }
  return pages
}

export function createPdf(layout: 'portrait' | 'landscape' = 'portrait', title = 'Class Timetable'): InstanceType<typeof PDFDocument> {
  const doc = new PDFDocument({ size: 'A4', layout, margin: 0, autoFirstPage: true, info: { Title: title, Author: 'SCEDULAR' } })
  if (HAVE_BOOKMAN) {
    doc.registerFont(LIGHT, join(FONT_DIR, 'URWBookman-Light.otf'))
    doc.registerFont(DEMI, join(FONT_DIR, 'URWBookman-Demi.otf'))
  }
  return doc
}
