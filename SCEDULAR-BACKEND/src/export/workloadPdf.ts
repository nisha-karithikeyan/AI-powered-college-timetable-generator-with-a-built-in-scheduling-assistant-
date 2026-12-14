/**
 * Faculty workload sheet (A4 portrait, the same Bookman style and college heading as the timetable sheets).
 *
 * It covers every semester of the current cycle whose workload is FULLY assigned (every offering of its active sections has a
 * teacher for each component it needs). One bordered table, one block per teacher (names A to Z, titles ignored):
 *   S.No | Faculty (name; experience and designation) | Subject | Per section (xT + yL) | Sections | Periods (T + L)
 * one row per subject, the S.No and Faculty cells merged over the teacher's rows, and a total row. A teacher's block never
 * splits across pages; the heading and the table header repeat on every page. Loads follow the shared rule in utils/staffing.ts.
 */
import PDFDocument from 'pdfkit'
import type { Faculty, LabPair, Section, SectionSubject, Subject, SubjectPair, TeachingAssignment } from '../types.js'
import { countedAssignments } from '../utils/staffing.js'
import { commonSections, groupHeld, heldSectionLabel, indexPairs } from '../utils/subjectPairs.js'
import { compareNames, nameSortKey } from '../utils/names.js'
import { DEMI, GREY, LIGHT } from './classTimetablePdf.js'

type Doc = InstanceType<typeof PDFDocument>
const W = 595.28, H = 841.89, MX = 28
const FOOT = 36            // room kept for the footer line
const LGAP = -1.5
const ROMAN_YEAR: Record<string, string> = { I: 'I', II: 'I', III: 'II', IV: 'II', V: 'III', VI: 'III', VII: 'IV', VIII: 'IV' }
const SEM_ORDER = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII']

export interface WorkloadData {
  sections: Section[]
  subjects: Subject[]
  sectionSubjects: SectionSubject[]
  teachingAssignments: TeachingAssignment[]
  faculty: Faculty[]
  /** subject pairs: a teacher's two paired subjects in a section that takes both are ONE row "A + B" */
  subjectPairs?: SubjectPair[]
  labPairs?: LabPair[]
}

export interface SemesterWorkloadStatus {
  semester: string
  year: string
  sections: number
  offerings: number
  /** offerings still missing a theory or a lab teacher */
  open: number
  complete: boolean
}

/** Which semesters of the cycle are fully assigned. Semesters without any active section are left out. */
export function workloadStatus(d: WorkloadData, semesters: string[]): SemesterWorkloadStatus[] {
  const has = new Set(d.teachingAssignments.map(t => `${t.sectionSubjectId}|${t.component}`))
  return [...semesters].sort((a, b) => SEM_ORDER.indexOf(a) - SEM_ORDER.indexOf(b)).map(semester => {
    const secs = new Set(d.sections.filter(s => s.active !== false && s.semester === semester).map(s => s.id))
    const offs = d.sectionSubjects.filter(o => secs.has(o.sectionId))
    const open = offs.filter(o => (o.theoryPeriods > 0 && !has.has(`${o.id}|THEORY`)) || (o.labPeriods > 0 && !has.has(`${o.id}|LAB`))).length
    return { semester, year: ROMAN_YEAR[semester] ?? '', sections: secs.size, offerings: offs.length, open, complete: offs.length > 0 && open === 0 }
  }).filter(s => s.sections > 0)
}

/** Teachers in the shared name order (utils/names.ts): by the real name, titles and initials ignored. */
export const sortKeyName = nameSortKey
export const byTeacherName = compareNames

export interface WorkloadSubjectRow {
  code: string; name: string; semester: string
  /** distinct per-section loads, e.g. [{t:3,l:2,sections:['A','B']}] (usually one); a pair's carry their own label "SCD 2T + QAP 1T" */
  per: { t: number; l: number; sections: string[]; label?: string }[]
  sections: string[]
  theory: number; lab: number
  /** a pair "A + B": both subjects, in the pair's order */
  members?: { code: string; name: string }[]
}
export interface WorkloadTeacher {
  facultyId: string; name: string; designation: string | null; experience: number | null
  subjects: WorkloadSubjectRow[]
  theory: number; lab: number
}

const letterOf = (sectionId: string) => sectionId.replace(/^.*[-\s]/, '')
const secOrder = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })

/** Every teacher's workload in the given semesters, A to Z. Teachers without load come last (HOD only if they teach). */
export function buildWorkload(d: WorkloadData, semesters: string[]): WorkloadTeacher[] {
  const subById = new Map(d.subjects.map(s => [s.id, s]))
  const counted = countedAssignments({ sections: d.sections, sectionSubjects: d.sectionSubjects, teachingAssignments: d.teachingAssignments, semesters, labPairs: d.labPairs, subjects: d.subjects })
  const pairs = d.subjectPairs ?? []
  const idx = indexPairs(pairs)
  const common = commonSections(pairs, d.sectionSubjects)
  const byFaculty = new Map<string, typeof counted>()
  for (const c of counted) byFaculty.set(c.ta.facultyId, [...(byFaculty.get(c.ta.facultyId) ?? []), c])
  const out: WorkloadTeacher[] = []
  for (const f of d.faculty) {
    const mine = byFaculty.get(f.id)
    if (!mine && f.role === 'HOD') continue
    // one row per subject; a pair's two subjects in the sections that take both are one row "A + B"
    const subjects: WorkloadSubjectRow[] = groupHeld(mine ?? [], idx, common).map(h => {
      const members = h.subjectIds.map(id => subById.get(id))
      const s = members[0]
      const per = new Map<string, { t: number; l: number; sections: string[]; label?: string }>()
      for (const sec of h.sections) {
        const t = sec.parts.reduce((n, p) => n + p.t, 0), l = sec.parts.reduce((n, p) => n + p.l, 0)
        const k = sec.parts.map(p => `${p.subjectId}:${p.t}|${p.l}`).join(',')
        const e = per.get(k) ?? { t, l, sections: [], ...(h.pair ? { label: heldSectionLabel(h, sec, subById) } : {}) }
        e.sections.push(letterOf(sec.sectionId)); per.set(k, e)
      }
      const isPair = !!h.pair && members.every(Boolean)
      return {
        code: isPair ? members.map(m => m!.code).join(' + ') : s?.code ?? h.unitId,
        name: isPair ? members.map(m => m!.name).join(' + ') : s?.name ?? h.unitId,
        semester: s?.semester ?? '',
        per: [...per.values()], sections: h.sections.map(x => letterOf(x.sectionId)),
        theory: h.sections.reduce((n, x) => n + x.parts.reduce((m, p) => m + p.t, 0), 0),
        lab: h.sections.reduce((n, x) => n + x.parts.reduce((m, p) => m + p.l, 0), 0),
        ...(isPair ? { members: members.map(m => ({ code: m!.code, name: m!.name })) } : {}),
      }
    }).sort((a, b) => SEM_ORDER.indexOf(a.semester) - SEM_ORDER.indexOf(b.semester) || a.code.localeCompare(b.code))
    const exp = f.allocationExperience ?? (f.previousExperience != null || f.currentExperience != null ? (f.previousExperience ?? 0) + (f.currentExperience ?? 0) : null)
    out.push({
      facultyId: f.id, name: f.name, designation: f.designation ?? null, experience: exp ?? null, subjects,
      theory: subjects.reduce((n, x) => n + x.theory, 0), lab: subjects.reduce((n, x) => n + x.lab, 0),
    })
  }
  const loaded = out.filter(t => t.subjects.length > 0).sort((a, b) => byTeacherName(a.name, b.name))
  const idle = out.filter(t => t.subjects.length === 0).sort((a, b) => byTeacherName(a.name, b.name))
  return [...loaded, ...idle]
}

/** "3T + 2L", "4T", "2L" */
export const perLabel = (t: number, l: number) => (t && l ? `${t}T + ${l}L` : l ? `${l}L` : `${t}T`)
/** "15T + 9L = 24" (a single component prints as "12T = 12") */
export const periodsLabel = (t: number, l: number) => `${t && l ? `${t}T + ${l}L` : l ? `${l}L` : `${t}T`} = ${t + l}`

export interface WorkloadPdfInput extends WorkloadData {
  cycle: string
  academicYear?: string
  status: SemesterWorkloadStatus[]
  generatedAt?: Date
}

function academicYearLabel(now = new Date()): string {
  const y = now.getFullYear()
  return now.getMonth() >= 5 ? `${y}-${y + 1}` : `${y - 1}-${y}`
}

type Column = { title: string; w: number; align: 'left' | 'center' }
const COLS: Column[] = [
  { title: 'S.No', w: 28, align: 'center' },
  { title: 'FACULTY', w: 132, align: 'left' },
  { title: 'SUBJECT', w: 168, align: 'left' },
  { title: 'PER SECTION', w: 58, align: 'center' },
  { title: 'SECTIONS', w: 70, align: 'center' },
  { title: 'PERIODS\n(T + L)', w: 0, align: 'center' },
]
COLS[5].w = W - 2 * MX - COLS.slice(0, 5).reduce((n, c) => n + c.w, 0)
const X: number[] = COLS.reduce<number[]>((xs, c) => [...xs, xs[xs.length - 1] + c.w], [MX])
const TABLE_W = W - 2 * MX
const BODY = 8.6
const PAD = 4

export function renderWorkloadPdf(input: WorkloadPdfInput, doc: Doc): { pages: number; teachers: number } {
  const allSems = input.status.map(s => s.semester)
  const included = allSems.length > 0 ? allSems : (input.status.filter(s => s.complete).map(s => s.semester))
  const teachers = buildWorkload(input, included)
  const ay = input.academicYear ?? academicYearLabel()
  const multiSem = (t: WorkloadTeacher) => new Set(t.subjects.map(s => s.semester)).size > 1
  const at = input.generatedAt ?? new Date()
  const stamp = at.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short', hour12: true })

  const hOf = (txt: string, w: number, font: string, size: number) => doc.font(font).fontSize(size).heightOfString(txt, { width: w - 2 * PAD, lineGap: LGAP })

  // ── cell texts and sizes of every block ──
  // a subject is one row; when its sections carry different loads (another teacher holds the lab of some of them) the row is
  // split into one part per load, under one merged subject cell
  type Part = { per: string; sections: string; periods: string; h: number }
  type Row = { subject: string; semLine: string; parts: Part[]; h: number }
  type Block = { t: WorkloadTeacher; rows: Row[]; totalH: number; h: number; sub: string }
  const blocks: Block[] = teachers.map(t => {
    const rows: Row[] = t.subjects.map(s => {
      // a pair prints both subjects, one per line: "23HS1301 – Skills ...\n+ 23HS1302 – Quantitative ..."
      const subject = s.members ? s.members.map((m, i) => `${i ? '+ ' : ''}${m.code} – ${m.name}`).join('\n') : `${s.code} – ${s.name}`
      const semLine = `Semester ${s.semester} · ${ROMAN_YEAR[s.semester] ?? ''} Year`
      const yearTag = multiSem(t) ? `\n(${ROMAN_YEAR[s.semester] ?? ''} Year)` : ''
      const parts: Part[] = s.per.map(p => {
        const per = p.label ?? perLabel(p.t, p.l), sections = p.sections.join(', ') + yearTag, periods = periodsLabel(p.t * p.sections.length, p.l * p.sections.length)
        return { per, sections, periods, h: Math.max(22, hOf(per, COLS[3].w, LIGHT, BODY) + 9, hOf(sections, COLS[4].w, LIGHT, BODY) + 9, hOf(periods, COLS[5].w, LIGHT, BODY) + 9) }
      })
      const subjH = Math.max(24, hOf(subject, COLS[2].w, LIGHT, BODY) + hOf(semLine, COLS[2].w, LIGHT, 7.6) + 10)
      const partsH = parts.reduce((n, x) => n + x.h, 0)
      if (subjH > partsH) parts[parts.length - 1].h += subjH - partsH
      return { subject, semLine, parts, h: Math.max(subjH, partsH) }
    })
    const sub = [t.experience != null ? `${t.experience} yrs exp.` : '', t.designation ?? ''].filter(Boolean).join(' · ')
    const totalH = t.subjects.length ? 19 : 0
    const nameH = hOf(t.name, COLS[1].w, DEMI, 9) + (sub ? hOf(sub, COLS[1].w, LIGHT, 7.8) + 1 : 0) + 10
    if (!rows.length) rows.push({ subject: 'No workload in the included semesters', semLine: '', parts: [], h: 22 })
    const body = rows.reduce((n, r) => n + r.h, 0) + totalH
    if (nameH > body) { const last = rows[rows.length - 1]; last.h += nameH - body; if (last.parts.length) last.parts[last.parts.length - 1].h += nameH - body }
    return { t, rows, totalH, h: Math.max(body, nameH), sub }
  })

  // ── heading (every page) ──
  const centered = (t: string, y: number, size: number, bold = true) => doc.font(bold ? DEMI : LIGHT).fontSize(size).fillColor('#000').text(t, 0, y, { width: W, align: 'center', lineBreak: false })
  const semName = (s: string) => `${s} (${ROMAN_YEAR[s] ?? ''} Year)`
  const includedLine = `Semesters included: All Semesters (${included.map(semName).join(', ')})`
  const heading = (): number => {
    centered('PANIMALAR ENGINEERING COLLEGE, CHENNAI', 24, 14)
    centered('B. TECH – ARTIFICIAL INTELLIGENCE AND DATA SCIENCE', 42, 11.5)
    centered(`FACULTY WORKLOAD – ${input.cycle.toUpperCase()} SEMESTER (${ay})`, 59, 12)
    centered(includedLine, 77, 9, false)
    return 89 + 7
  }
  const HEAD_H = 26
  const tableHead = (y: number) => {
    COLS.forEach((c, i) => cell(c.title, X[i], y, c.w, HEAD_H, { bold: true, fill: GREY, align: 'center', size: 8.2 }))
    return y + HEAD_H
  }
  function cell(txt: string, x: number, y: number, w: number, h: number, o: { bold?: boolean; fill?: string; size?: number; align?: 'left' | 'center' | 'right'; stroke?: boolean } = {}) {
    if (o.stroke !== false) {
      doc.lineWidth(0.6).rect(x, y, w, h)
      if (o.fill) doc.fillAndStroke(o.fill, '#000'); else doc.stroke('#000')
    }
    if (!txt) return
    doc.font(o.bold ? DEMI : LIGHT).fontSize(o.size ?? BODY).fillColor('#000')
    const opt = { width: w - 2 * PAD, align: o.align ?? 'left', lineGap: LGAP } as const
    const th = doc.heightOfString(txt, opt)
    doc.text(txt, x + PAD, y + Math.max(3, (h - th) / 2), opt)
  }

  // ── pagination: a block never splits; the first page also carries the closing summary if it fits ──
  const topOf = 89 + 7 + HEAD_H   // = heading() + the table header
  const limit = H - FOOT - 8
  const pages: Block[][] = [[]]
  let y = topOf
  for (const b of blocks) {
    if (y + b.h > limit && pages[pages.length - 1].length) { pages.push([]); y = topOf }
    pages[pages.length - 1].push(b); y += b.h
  }
  const SUMMARY_H = 30
  const summaryOnNewPage = y + SUMMARY_H > limit
  const total = pages.length + (summaryOnNewPage ? 1 : 0)

  const footer = (n: number) => {
    doc.font(LIGHT).fontSize(7.8).fillColor('#444')
    doc.text(`Generated ${stamp} IST · SCEDULAR`, MX, H - 26, { width: TABLE_W / 2, align: 'left', lineBreak: false })
    doc.text(`Page ${n} of ${total}`, MX + TABLE_W / 2, H - 26, { width: TABLE_W / 2, align: 'right', lineBreak: false })
    doc.fillColor('#000')
  }

  let sno = 0
  let endY = 0
  pages.forEach((list, pi) => {
    if (pi > 0) doc.addPage()
    heading()
    let yy = tableHead(topOf - HEAD_H)
    for (const b of list) {
      sno++
      // merged S.No and Faculty cells over the whole block
      cell(String(sno), X[0], yy, COLS[0].w, b.h, { align: 'center' })
      doc.lineWidth(0.6).rect(X[1], yy, COLS[1].w, b.h).stroke('#000')
      const nameH = hOf(b.t.name, COLS[1].w, DEMI, 9)
      const subH = b.sub ? hOf(b.sub, COLS[1].w, LIGHT, 7.8) + 1 : 0
      const ny = yy + Math.max(4, (b.h - nameH - subH) / 2)
      doc.font(DEMI).fontSize(9).fillColor('#000').text(b.t.name, X[1] + PAD, ny, { width: COLS[1].w - 2 * PAD, lineGap: LGAP })
      if (b.sub) doc.font(LIGHT).fontSize(7.8).fillColor('#333').text(b.sub, X[1] + PAD, ny + nameH + 1, { width: COLS[1].w - 2 * PAD, lineGap: LGAP })
      doc.fillColor('#000')
      let ry = yy
      if (!b.t.subjects.length) {
        cell(b.rows[0].subject, X[2], ry, TABLE_W - (X[2] - MX), b.rows[0].h, { align: 'center', size: 8.2 })
        ry += b.rows[0].h
      } else {
        for (const r of b.rows) {
          // subject: code and name, then the semester in a smaller grey line
          doc.lineWidth(0.6).rect(X[2], ry, COLS[2].w, r.h).stroke('#000')
          const th = hOf(r.subject, COLS[2].w, LIGHT, BODY), sh = hOf(r.semLine, COLS[2].w, LIGHT, 7.6)
          const sy = ry + Math.max(4, (r.h - th - sh - 1) / 2)
          doc.font(LIGHT).fontSize(BODY).fillColor('#000').text(r.subject, X[2] + PAD, sy, { width: COLS[2].w - 2 * PAD, lineGap: LGAP })
          doc.font(LIGHT).fontSize(7.6).fillColor('#444').text(r.semLine, X[2] + PAD, sy + th + 1, { width: COLS[2].w - 2 * PAD, lineGap: LGAP })
          doc.fillColor('#000')
          let py = ry
          for (const p of r.parts) {
            cell(p.per, X[3], py, COLS[3].w, p.h, { align: 'center' })
            cell(p.sections, X[4], py, COLS[4].w, p.h, { align: 'center' })
            cell(p.periods, X[5], py, COLS[5].w, p.h, { align: 'center' })
            py += p.h
          }
          ry += r.h
        }
        const tw = X[5] - X[2]
        cell('Total', X[2], ry, tw, b.totalH, { bold: true, fill: '#f2f2f2', align: 'right', size: 8.6 })
        cell(periodsLabel(b.t.theory, b.t.lab), X[5], ry, COLS[5].w, b.totalH, { bold: true, fill: '#f2f2f2', align: 'center', size: 8.6 })
        ry += b.totalH
      }
      yy = ry
    }
    endY = yy
    if (pi < pages.length - 1 || summaryOnNewPage) footer(pi + 1)
  })

  // ── closing summary ──
  if (summaryOnNewPage) { doc.addPage(); heading(); endY = topOf - HEAD_H - 6 }
  const withLoad = teachers.filter(t => t.subjects.length)
  const T = withLoad.reduce((n, t) => n + t.theory, 0), L = withLoad.reduce((n, t) => n + t.lab, 0)
  const idle = teachers.length - withLoad.length
  doc.font(DEMI).fontSize(8.8).fillColor('#000')
  doc.text(`Teachers with workload: ${withLoad.length}${idle ? `   ·   Without workload: ${idle}` : ''}   ·   Periods a week: ${periodsLabel(T, L)}`, MX, endY + 10, { width: TABLE_W, align: 'left', lineBreak: false })
  footer(total)
  return { pages: total, teachers: withLoad.length }
}
