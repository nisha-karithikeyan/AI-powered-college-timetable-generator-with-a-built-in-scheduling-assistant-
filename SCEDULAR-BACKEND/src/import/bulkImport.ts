/**
 * Bulk import of teachers and of the syllabus from an Excel sheet.
 *
 * Approach: STAGE -> FIX -> COMMIT. The uploaded sheet is never written straight to the database.
 *   1. parse   the file into plain text cells (one "row" object per sheet row, tolerant of header spelling);
 *   2. validate every row against the live data and the rules the rest of SCEDULAR needs, producing for each cell an
 *              exact issue ("Experience (years) is missing"), at level `error` (blocks the import) or `warning`;
 *   3. the HOD edits the staged rows in the browser; each edit is re-validated here (`validate*` is pure on its input);
 *   4. commit  only when no row has an error (or with `skipInvalid`), creating/updating through the same helpers the
 *              Settings screens use, so imported data is indistinguishable from data typed in by hand.
 * The rules are chosen so that an error-free import is ready for preference submission (teachers need experience),
 * HOD approval, and timetable generation (labs need a room, subjects need periods, offerings need sections).
 */
import * as XLSX from 'xlsx'
import ExcelJS from 'exceljs'
import {
  listFaculty, upsertFaculty, deleteFacultyCascade, deleteSection, deleteSubjectCascade, eraseGeneratedTimetables, listSections, listSubjects, upsertSubject, listLabs, listLabSubjectMappings,
  listSectionSubjects, upsertSection, getCurrentAcademicCycle, getAllocationSettings,
  listTeachingAssignments, addTeachingAssignment, removeTeachingAssignment, upsertSectionSubject,
  listPinnedSlots, setPinnedSlots, clearAllPinnedSlots, getScheduleConfig, setLabSubjectMapping,
} from '../db/repo.js'
import { staffingPolicy } from '../utils/staffing.js'
import { generatePassword, setFacultyPassword } from '../auth/passwords.js'
import { saveLocalDb } from '../db/localDb.js'
import { SEMESTER_TO_YEAR, semesterInCycle } from '../utils/academicCycle.js'
import { CATEGORIES, ROMAN as ROMAN_LIST, SEM_NUM, checkPeriods, nextFacultyId, sectionId, syncLabRooms, syncOfferings, writeSubjectCourses } from '../routes/setup.js'
import { isLabInstructor } from '../utils/designation.js'
import { labBlockLength } from '../utils/grid.js'
import { semesterDays } from '../utils/semesterDays.js'
import type { Subject } from '../types.js'

export type ImportKind = 'sections' | 'teachers' | 'syllabus' | 'workload' | 'pinned'
export interface ImportIssue { field: string; level: 'error' | 'warning'; message: string }
export interface StagedRow { row: number; values: Record<string, string> }
export interface CheckedRow extends StagedRow { issues: ImportIssue[]; action: 'create' | 'update'; note?: string }

export interface ColumnDef { key: string; label: string; required?: boolean; hint: string; options?: string[]; width?: number }

const ROMAN: Record<number, string> = { 1: 'I', 2: 'II', 3: 'III', 4: 'IV', 5: 'V', 6: 'VI', 7: 'VII', 8: 'VIII' }
const norm = (v: unknown) => String(v ?? '').trim().toLowerCase().replace(/[\s_\-./()]+/g, '')
const cell = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim())
const num = (s: string): number | null => (s !== '' && /^-?\d+(\.0+)?$/.test(s) ? Math.round(Number(s)) : null)

/* ───────────────────────────── column definitions ───────────────────────────── */

export const TEACHER_COLUMNS: ColumnDef[] = [
  { key: 'facultyId', label: 'Faculty ID', hint: 'Leave blank for a new teacher. Fill an existing ID (FAC-012) to update that teacher.', width: 12 },
  { key: 'name', label: 'Name', required: true, hint: 'Full name as printed on timetables, e.g. Dr.A.Kumar', width: 28 },
  { key: 'designation', label: 'Designation', hint: 'Professor, Associate Professor, Assistant Professor …', width: 24 },
  { key: 'email', label: 'Email', hint: 'Needed for Forgot password and mails from the HOD. Must be unique.', width: 30 },
  { key: 'phone', label: 'Phone', hint: 'Optional', width: 14 },
  { key: 'experience', label: 'Experience (years)', required: true, hint: 'Whole years. Decides how many subjects and which years the teacher may choose.', width: 18 },
]

export const SYLLABUS_COLUMNS: ColumnDef[] = [
  { key: 'semester', label: 'Semester', required: true, hint: 'I to VIII (or 1 to 8)', options: ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'], width: 10 },
  { key: 'code', label: 'Subject Code', required: true, hint: 'Unique, e.g. 23AD1701', width: 14 },
  { key: 'name', label: 'Subject Name', required: true, hint: 'Full title', width: 38 },
  { key: 'shortName', label: 'Short Name', hint: 'Acronym printed on the timetable grid, e.g. ARVR', width: 12 },
  { key: 'type', label: 'Type', required: true, hint: 'THEORY, INTEGRATED (theory + lab) or LAB', options: ['THEORY', 'INTEGRATED', 'LAB'], width: 13 },
  { key: 'theory', label: 'Theory periods/week', required: true, hint: 'Per section. 0 for a lab-only subject.', width: 16 },
  { key: 'lab', label: 'Lab periods/week', required: true, hint: 'Per section. 0 for a theory-only subject.', width: 15 },
  { key: 'credits', label: 'Credits', hint: 'Printed in the C column', width: 9 },
  { key: 'category', label: 'Category', hint: 'CORE, BASIC_SCIENCE, PROFESSIONAL_ELECTIVE … (blank = CORE)', options: [...CATEGORIES], width: 22 },
  { key: 'labs', label: 'Lab rooms', hint: 'Names of lab rooms that can host the lab, comma separated. Required when there are lab periods.', width: 30 },
  { key: 'sections', label: 'Sections', hint: 'Letters, e.g. A, B, C. Blank = every section of the semester.', width: 14 },
]

export const SECTION_COLUMNS: ColumnDef[] = [
  { key: 'semester', label: 'Semester', required: true, hint: 'I to VIII (or 1 to 8)', options: ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'], width: 10 },
  { key: 'section', label: 'Section', required: true, hint: 'One letter per row: A, B, C …', width: 10 },
  { key: 'students', label: 'Students', hint: 'Class strength (optional)', width: 10 },
  { key: 'incharge', label: 'Class In-charge', hint: 'Faculty ID or exact name (optional). Set it later in Settings if the teacher is not imported yet.', width: 28 },
]

export const WORKLOAD_COLUMNS: ColumnDef[] = [
  { key: 'semester', label: 'Semester', required: true, hint: 'I to VIII (or 1 to 8)', options: ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'], width: 10 },
  { key: 'subject', label: 'Subject Code / Name', required: true, hint: 'Subject code (e.g. 23AD1301) or exact subject name', width: 24 },
  { key: 'section', label: 'Section', required: true, hint: 'Section letter (e.g. A, B, C) or full ID (e.g. Y2-A)', width: 12 },
  { key: 'faculty', label: 'Teacher / Faculty', required: true, hint: 'Faculty ID (e.g. FAC-001) or teacher full name', width: 28 },
  { key: 'component', label: 'Component', hint: 'THEORY, LAB, or BOTH (blank = auto from subject delivery type)', options: ['THEORY', 'LAB', 'BOTH'], width: 14 },
  { key: 'batch', label: 'Batch', hint: 'Optional batch name for lab (e.g. B1, B2). Blank for whole section.', width: 10 },
]

export const PINNED_COLUMNS: ColumnDef[] = [
  { key: 'semester', label: 'Semester', required: true, hint: 'I to VIII (or 1 to 8)', options: ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'], width: 10 },
  { key: 'section', label: 'Section', required: true, hint: 'Section letter (e.g. A, B, C) or full ID (e.g. Y2S4-A)', width: 12 },
  { key: 'subject', label: 'Subject Code / Name', required: true, hint: 'Subject code (e.g. 23ES1411), name, or LIBRARY', width: 26 },
  { key: 'day', label: 'Day', required: true, hint: 'MON, TUE, WED, THU, FRI (or Monday, Tuesday, etc.)', options: ['MON', 'TUE', 'WED', 'THU', 'FRI'], width: 12 },
  { key: 'period', label: 'Period / Range', required: true, hint: 'Period (1 to 8) or range like 4-5, 1-3, 6-8, P4-P5', width: 16 },
  { key: 'type', label: 'Type', hint: 'THEORY or LAB (blank = auto-detected)', options: ['THEORY', 'LAB'], width: 12 },
  { key: 'labRoom', label: 'Lab Room', hint: 'Optional lab room (e.g. CC17, AI Lab 1) for lab blocks', width: 16 },
  { key: 'batch', label: 'Batch', hint: 'Optional batch name (e.g. 1, 2, B1, B2). Blank for whole class.', width: 12 },
]

export const columnsOf = (k: ImportKind) => (
  k === 'teachers' ? TEACHER_COLUMNS :
  k === 'syllabus' ? SYLLABUS_COLUMNS :
  k === 'workload' ? WORKLOAD_COLUMNS :
  k === 'pinned' ? PINNED_COLUMNS :
  SECTION_COLUMNS
)

/* ───────────────────────────── template ───────────────────────────── */

const SHEET_NAME: Record<ImportKind, string> = { sections: 'Sections', teachers: 'Teachers', syllabus: 'Syllabus', workload: 'Workload', pinned: 'Pinned' }
const STEP_TEXT: Record<ImportKind, string> = {
  sections: 'Sections: one row per class section (semester + letter). Import these FIRST so subjects can be offered to them.',
  syllabus: 'Syllabus: one row per subject with its weekly periods per section. Lab and integrated subjects need a lab room from the "Lists" sheet.',
  teachers: 'Teachers: one row per teacher. Experience (years) is required: it decides which subjects a teacher may choose.',
  workload: 'Workload: assign teachers directly to section subjects (theory and/or lab). Directly sets up teaching assignments for timetabling.',
  pinned: 'Pinned Periods: fix specific hours/periods for 2/3-block lab periods, library, or theory subjects per class section.',
}
const EXAMPLES: Record<ImportKind, string[][]> = {
  sections: [['I', 'Example: A', '60', ''], ['I', 'Example: B', '58', '']],
  teachers: [['', 'Example: Dr.A.Kumar', 'Professor', 'a.kumar@college.edu', '9876543210', '15'], ['', 'Example: Mrs.B.Devi', 'Assistant Professor', 'b.devi@college.edu', '', '6']],
  syllabus: [['I', 'Example: 23MA1101', 'Matrices and Calculus', 'MAC', 'THEORY', '4', '0', '4', 'BASIC_SCIENCE', '', ''], ['I', 'Example: 23CS1102', 'Programming in C', 'PIC', 'INTEGRATED', '2', '2', '3', 'ENGINEERING_SCIENCE', 'AI Lab 1', 'A, B']],
  workload: [
    ['III', 'Example: 23AD1301', 'Example: A', 'Example: Dr.A.Kumar', 'THEORY', ''],
    ['III', 'Example: 23AD1302', 'Example: A', 'Example: Mrs.B.Devi', 'LAB', ''],
    ['III', 'Example: 23AD1303', 'Example: B', 'Example: Dr.A.Kumar', 'BOTH', ''],
  ],
  pinned: [
    ['IV', 'Example: A', 'Example: 23ES1411', 'MON', '4-5', 'LAB', 'CC17', ''],
    ['IV', 'Example: B', 'Example: LIBRARY', 'WED', '7', 'THEORY', '', ''],
    ['VIII', 'Example: A', 'Example: 23AD1811', 'TUE', '1-3', 'LAB', 'CC17', ''],
  ],
}

const HEADER_COLORS: Record<ImportKind, string> = {
  workload: 'FF312E81', // Rich Indigo
  syllabus: 'FF0F172A', // Slate 900
  teachers: 'FF0F766E', // Teal 700
  sections: 'FF581C87', // Violet 900
  pinned: 'FFB45309',   // Warm Amber / Bronze
}
const EXAMPLE_FILL = 'FFFEF3C7' // Soft Amber (#FEF3C7)
const EXAMPLE_TEXT = 'FF92400E' // Amber 800 (#92400E)
const EXAMPLE_BORDER = 'FFFDE68A' // Light Amber (#FDE68A)

const thinBorder = (color: string): Partial<ExcelJS.Borders> => ({
  top: { style: 'thin', color: { argb: color } },
  bottom: { style: 'thin', color: { argb: color } },
  left: { style: 'thin', color: { argb: color } },
  right: { style: 'thin', color: { argb: color } },
})

/** One kind of sheet, or `all` = a single workbook with Sections + Syllabus + Teachers + Workload + Pinned Periods (with rich styled colors). */
export async function buildTemplate(kind: ImportKind | 'all'): Promise<Buffer> {
  const kinds: ImportKind[] = kind === 'all' ? ['sections', 'syllabus', 'teachers', 'workload', 'pinned'] : [kind]
  const wb = new ExcelJS.Workbook()
  wb.creator = 'SCEDULAR AI & DS'
  wb.created = new Date()

  // 1. README Sheet
  const readmeSheet = wb.addWorksheet('README')
  readmeSheet.columns = [{ width: 28 }, { width: 14 }, { width: 84 }]

  // Title Row
  const titleRow = readmeSheet.addRow([
    kind === 'all'
      ? 'SCEDULAR – All-in-One Import Template (Sections, Syllabus, Teachers, Workload, Pinned Periods)'
      : `SCEDULAR – ${SHEET_NAME[kind]} Import Template`,
  ])
  titleRow.height = 32
  titleRow.getCell(1).font = { name: 'Calibri', size: 13, bold: true, color: { argb: 'FFFFFFFF' } }
  titleRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } }
  titleRow.getCell(1).alignment = { vertical: 'middle', indent: 1 }
  readmeSheet.mergeCells(1, 1, 1, 3)

  readmeSheet.addRow([])

  const h2Row = readmeSheet.addRow(['How it works'])
  h2Row.getCell(1).font = { name: 'Calibri', size: 12, bold: true, color: { argb: 'FF0F172A' } }

  const introSteps = [
    '1. Fill the sheet(s). Columns marked * are required. Delete or replace the example rows (styled in amber with "Example:").',
    '2. In SCEDULAR, open Settings → Import, or Faculty Workload / Pinned Periods Import.',
    '3. Choose either "Add with existing (Merge)" or "Delete all & create by importing (Fresh start)".',
    '4. Every missing or wrong value is listed on-screen and can be corrected directly before saving.',
    '5. Workload can be imported directly to assign teachers to sections without requiring preference submissions.',
    '6. Pinned periods fix specific periods (e.g. 2/3-period lab blocks, library, or theory) to exact day and period slots.',
  ]
  for (const step of introSteps) {
    const r = readmeSheet.addRow([step])
    r.getCell(1).font = { name: 'Calibri', size: 10, color: { argb: 'FF334155' } }
  }

  readmeSheet.addRow([])

  for (const k of kinds) {
    const secRow = readmeSheet.addRow([STEP_TEXT[k]])
    secRow.height = 24
    secRow.getCell(1).font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } }
    secRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER_COLORS[k] } }
    secRow.getCell(1).alignment = { vertical: 'middle', indent: 1 }
    readmeSheet.mergeCells(secRow.number, 1, secRow.number, 3)

    const tableHeader = readmeSheet.addRow(['Column', 'Required', 'What to enter'])
    tableHeader.height = 22
    for (let c = 1; c <= 3; c++) {
      const cell = tableHeader.getCell(c)
      cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FFFFFFFF' } }
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF334155' } }
      cell.alignment = { vertical: 'middle', horizontal: c === 2 ? 'center' : 'left' }
      cell.border = thinBorder('FF64748B')
    }

    for (const c of columnsOf(k)) {
      const row = readmeSheet.addRow([c.label, c.required ? 'Yes' : 'No', c.hint])
      row.height = 20
      row.getCell(1).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF1E293B' } }
      row.getCell(2).font = { name: 'Calibri', size: 10, bold: c.required, color: { argb: c.required ? 'FFB91C1C' : 'FF64748B' } }
      row.getCell(2).alignment = { horizontal: 'center' }
      row.getCell(3).font = { name: 'Calibri', size: 9.5, color: { argb: 'FF475569' } }
      for (let i = 1; i <= 3; i++) {
        row.getCell(i).border = thinBorder('FFE2E8F0')
        row.getCell(i).alignment = { vertical: 'middle', horizontal: i === 2 ? 'center' : 'left' }
      }
    }
    readmeSheet.addRow([])
  }

  // 2. Data Sheets with Colored Attributes & Colored Example Records
  for (const k of kinds) {
    const ws = wb.addWorksheet(SHEET_NAME[k])
    const cols = columnsOf(k)
    ws.columns = cols.map(c => ({
      header: c.required ? `${c.label} *` : c.label,
      key: c.key,
      width: (c.width ?? 16) + 4,
    }))

    // Style the Header Row (Attributes) with distinctive colors
    const headerRow = ws.getRow(1)
    headerRow.height = 28
    for (let colIdx = 1; colIdx <= cols.length; colIdx++) {
      const cell = headerRow.getCell(colIdx)
      cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } }
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER_COLORS[k] } }
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
      cell.border = thinBorder('FFCBD5E1')
    }

    // Add Example Records with Amber fill & dark amber text
    const examples = EXAMPLES[k]
    for (const ex of examples) {
      const row = ws.addRow(ex)
      row.height = 22
      for (let colIdx = 1; colIdx <= cols.length; colIdx++) {
        const cell = row.getCell(colIdx)
        cell.font = { name: 'Calibri', size: 10, italic: true, color: { argb: EXAMPLE_TEXT } }
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: EXAMPLE_FILL } }
        cell.border = thinBorder(EXAMPLE_BORDER)
        cell.alignment = {
          vertical: 'middle',
          horizontal: ['semester', 'section', 'component', 'day', 'period', 'type'].includes(cols[colIdx - 1]?.key ?? '') ? 'center' : 'left',
        }
      }
    }
  }

  // 3. Lists Sheet for lookups
  if (kinds.includes('syllabus') || kinds.includes('workload') || kinds.includes('pinned')) {
    const [labs, sections, subjects, faculty] = await Promise.all([listLabs(), listSections(), listSubjects(), listFaculty()])
    const ls = wb.addWorksheet('Lists')
    const listHeaders = ['Semesters', 'Subject Delivery Types', 'Categories', 'Available Lab Rooms', 'Existing Sections', 'Existing Subjects (Code - Name)', 'Existing Teachers (ID - Name)']
    ls.columns = [
      { header: listHeaders[0], width: 14 },
      { header: listHeaders[1], width: 24 },
      { header: listHeaders[2], width: 26 },
      { header: listHeaders[3], width: 30 },
      { header: listHeaders[4], width: 22 },
      { header: listHeaders[5], width: 44 },
      { header: listHeaders[6], width: 38 },
    ]

    const lsHeader = ls.getRow(1)
    lsHeader.height = 26
    for (let i = 1; i <= listHeaders.length; i++) {
      const cell = lsHeader.getCell(i)
      cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FFFFFFFF' } }
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } }
      cell.alignment = { vertical: 'middle', horizontal: 'center' }
      cell.border = thinBorder('FF94A3B8')
    }

    const n = Math.max(8, CATEGORIES.length, labs.length, sections.length, subjects.length, faculty.length)
    const secs = sections.filter(s => s.active !== false).map(s => `${s.id} (${s.semester})`)
    const subs = subjects.map(s => `${s.code} - ${s.name}`)
    const facs = faculty.filter(f => f.role !== 'HOD').map(f => `${f.id} - ${f.name}`)
    const types = ['THEORY', 'INTEGRATED', 'LAB']

    for (let i = 0; i < n; i++) {
      const r = ls.addRow([
        ROMAN[i + 1] ?? '',
        types[i] ?? '',
        CATEGORIES[i] ?? '',
        labs[i]?.name ?? '',
        secs[i] ?? '',
        subs[i] ?? '',
        facs[i] ?? '',
      ])
      r.height = 19
      for (let j = 1; j <= listHeaders.length; j++) {
        const cell = r.getCell(j)
        cell.font = { name: 'Calibri', size: 9.5, color: { argb: 'FF334155' } }
        if (i % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } }
        cell.border = thinBorder('FFE2E8F0')
        cell.alignment = { vertical: 'middle', horizontal: j <= 2 ? 'center' : 'left' }
      }
    }
  }

  const buf = await wb.xlsx.writeBuffer()
  return Buffer.from(buf)
}

/* ───────────────────────────── parsing ───────────────────────────── */

const ALIASES: Record<ImportKind, Record<string, string[]>> = {
  sections: {
    semester: ['semester', 'sem'],
    section: ['section', 'sec', 'sectionletter', 'class'],
    students: ['students', 'studentcount', 'strength', 'classstrength'],
    incharge: ['classincharge', 'incharge', 'classadvisor', 'advisor'],
  },
  teachers: {
    facultyId: ['facultyid', 'id', 'empid', 'employeeid'],
    name: ['name', 'facultyname', 'teachername', 'fullname'],
    designation: ['designation', 'role', 'post', 'position'],
    email: ['email', 'emailid', 'mail', 'gmail', 'emailaddress'],
    phone: ['phone', 'mobile', 'phonenumber', 'mobilenumber', 'contact'],
    experience: ['experienceyears', 'experience', 'yearsofexperience', 'exp', 'allocationexperience'],
  },
  syllabus: {
    semester: ['semester', 'sem'],
    code: ['subjectcode', 'code', 'coursecode'],
    name: ['subjectname', 'name', 'coursetitle', 'coursename', 'title', 'subject'],
    shortName: ['shortname', 'acronym', 'short', 'abbreviation'],
    type: ['type', 'deliverytype', 'subjecttype'],
    theory: ['theoryperiodsweek', 'theoryperiods', 'theory', 'weeklytheory', 'theoryhours'],
    lab: ['labperiodsweek', 'labperiods', 'lab', 'weeklylab', 'labhours', 'practical'],
    credits: ['credits', 'credit', 'c'],
    category: ['category', 'subjectcategory'],
    labs: ['labrooms', 'labroom', 'labs', 'laboratory', 'laboratories', 'rooms'],
    sections: ['sections', 'section', 'offeredto'],
  },
  workload: {
    semester: ['semester', 'sem', 'semno', 'yearsemester'],
    subject: ['subject', 'subjectcode', 'code', 'course', 'coursecode', 'coursename', 'subjectname', 'paper', 'subjectcodename', 'subjectcodeorname', 'subjectnameorcode'],
    section: ['section', 'sec', 'class', 'sectionid', 'sectionletter'],
    faculty: ['faculty', 'teacher', 'facultyid', 'teachername', 'staff', 'facultyname', 'instructor', 'staffname', 'teacherfaculty', 'facultyteacher', 'teacherorfaculty'],
    component: ['component', 'type', 'componenttype', 'deliverytype', 'theorylab', 'part'],
    batch: ['batch', 'batchname', 'group'],
  },
  pinned: {
    semester: ['semester', 'sem', 'semno', 'yearsemester'],
    section: ['section', 'sec', 'class', 'sectionid', 'sectionletter'],
    subject: ['subject', 'subjectcode', 'code', 'course', 'coursecode', 'coursename', 'subjectname', 'paper', 'subjectcodename', 'subjectcodeorname', 'subjectnameorcode'],
    day: ['day', 'dayofweek', 'weekday'],
    period: ['period', 'periods', 'periodrange', 'slot', 'slots', 'time', 'hour', 'hours'],
    type: ['type', 'blocktype', 'component', 'componenttype', 'deliverytype'],
    labRoom: ['labroom', 'lab', 'room', 'laboratory', 'labid'],
    batch: ['batch', 'batchname', 'group'],
  },
}

export interface ParseResult { rows: StagedRow[]; sheet: string; unknownHeaders: string[]; missingHeaders: string[] }

export function parseSheet(kind: ImportKind, buffer: Uint8Array): ParseResult {
  const wb = XLSX.read(buffer, { type: 'buffer' })
  const wanted =
    kind === 'teachers' ? ['teachers', 'faculty'] :
    kind === 'sections' ? ['sections', 'section', 'classes'] :
    kind === 'workload' ? ['workload', 'teachingassignments', 'assignments', 'allocation', 'allocations'] :
    kind === 'pinned' ? ['pinned', 'pinnedperiods', 'fixedperiods', 'fixedslots', 'pinnedslots'] :
    ['syllabus', 'subjects', 'curriculum']
  const sheetName = wb.SheetNames.find(n => wanted.includes(norm(n))) ?? wb.SheetNames.find(n => norm(n) !== 'readme' && norm(n) !== 'lists') ?? wb.SheetNames[0]
  const sheet = wb.Sheets[sheetName]
  if (!sheet) throw new Error('The workbook has no sheets.')
  const grid = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, defval: '' })
  const headerIdx = grid.findIndex(r => r.some(c => cell(c) !== ''))
  if (headerIdx < 0) throw new Error('The sheet is empty.')
  const aliases = ALIASES[kind]
  const colOf: Record<number, string> = {}
  const unknown: string[] = []
  grid[headerIdx].forEach((h, i) => {
    const key = Object.entries(aliases).find(([, a]) => a.includes(norm(String(h).replace(/\*/g, ''))))?.[0]
    if (key) colOf[i] = key; else if (cell(h)) unknown.push(cell(h))
  })
  const found = new Set(Object.values(colOf))
  const missingHeaders = columnsOf(kind).filter(c => c.required && !found.has(c.key)).map(c => c.label)
  const rows: StagedRow[] = []
  for (let r = headerIdx + 1; r < grid.length; r++) {
    const line = grid[r]
    const values: Record<string, string> = Object.fromEntries(columnsOf(kind).map(c => [c.key, '']))
    Object.entries(colOf).forEach(([i, key]) => { values[key] = cell(line[Number(i)]) })
    if (Object.values(values).every(v => v === '')) continue
    if (Object.values(values).some(v => /^example\s*:/i.test(v))) continue     // the template's sample rows
    rows.push({ row: r + 1, values })
  }
  return { rows, sheet: sheetName, unknownHeaders: unknown, missingHeaders }
}
/* ───────────────────────────── validation ───────────────────────────── */

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export interface ImportOptions {
  /** Reset: throw away everything of this kind that exists today and load exactly the file (teachers: all but the HOD). Without it the file is only added. */
  reset?: boolean
}

/** What a reset of this kind would remove, for the confirmation screen. */
export async function resetScope(kind: ImportKind): Promise<{ count: number; what: string; alsoRemoves: string }> {
  if (kind === 'teachers') return { count: (await listFaculty()).filter(f => f.role !== 'HOD').length, what: 'teachers', alsoRemoves: 'their logins, subject choices, teaching assignments and timetables' }
  if (kind === 'sections') return { count: (await listSections()).length, what: 'sections', alsoRemoves: 'their teaching assignments and generated timetables' }
  if (kind === 'syllabus') return { count: (await listSubjects()).length, what: 'subjects', alsoRemoves: 'their section offerings, teaching assignments, teachers\' choices, lab-room settings and generated timetables' }
  if (kind === 'pinned') return { count: (await listPinnedSlots()).length, what: 'pinned periods', alsoRemoves: 'generated timetables' }
  return { count: (await listTeachingAssignments()).length, what: 'teaching assignments', alsoRemoves: 'generated timetables' }
}

export async function validateTeachers(staged: StagedRow[], opts: ImportOptions = {}): Promise<CheckedRow[]> {
  // when replacing, today's teachers are about to disappear, so only the HOD can clash with the file
  const existing = (await listFaculty()).filter(f => !opts.reset || f.role === 'HOD')
  const byId = new Map(existing.map(f => [f.id.toLowerCase(), f]))
  const byEmail = new Map(existing.filter(f => f.email).map(f => [String(f.email).toLowerCase(), f]))
  const seenEmail = new Map<string, number>()
  const seenId = new Map<string, number>()

  return staged.map(r => {
    const v = { ...r.values }
    const issues: ImportIssue[] = []
    const add = (field: string, level: 'error' | 'warning', message: string) => issues.push({ field, level, message })
    let action: 'create' | 'update' = 'create'
    let note: string | undefined

    const id = cell(v.facultyId)
    let target = undefined as (typeof existing)[number] | undefined
    if (id && opts.reset) add('facultyId', 'warning', 'IDs are generated when teachers are reset; this value is ignored.')
    else if (id) {
      target = byId.get(id.toLowerCase())
      if (!target) add('facultyId', 'error', `No teacher has the ID ${id}. Leave the ID blank to add a new teacher.`)
      else if (target.role === 'HOD') add('facultyId', 'error', 'The HOD account cannot be changed from an import.')
      else { action = 'update'; note = `Updates ${target.name}` }
      if (seenId.has(id.toLowerCase())) add('facultyId', 'error', `The same ID appears on row ${seenId.get(id.toLowerCase())}.`)
      else seenId.set(id.toLowerCase(), r.row)
    }

    if (!cell(v.name)) add('name', 'error', 'Name is missing.')
    else if (cell(v.name).length < 2 || cell(v.name).length > 80) add('name', 'error', 'Name must be 2 to 80 characters.')
    else if (action === 'create') {
      const same = existing.find(f => f.name.trim().toLowerCase() === cell(v.name).toLowerCase())
      if (same) add('name', 'warning', `A teacher named "${same.name}" already exists (${same.id}). Importing adds another teacher; put ${same.id} in Faculty ID to update instead.`)
    }

    const exp = num(cell(v.experience))
    if (cell(v.experience) === '') add('experience', 'error', 'Experience (years) is missing. A teacher cannot submit subject preferences without it.')
    else if (exp === null || exp < 0 || exp > 60) add('experience', 'error', 'Experience must be a whole number of years between 0 and 60.')

    const email = cell(v.email).toLowerCase()
    if (!email) add('email', 'warning', 'No email. This teacher will not be able to use "Forgot password" or receive mails.')
    else if (!EMAIL.test(email)) add('email', 'error', `"${cell(v.email)}" is not a valid email address.`)
    else {
      const other = byEmail.get(email)
      if (other && (!target || other.id !== target.id)) add('email', 'error', `This email already belongs to ${other.name} (${other.id}).`)
      if (seenEmail.has(email)) add('email', 'error', `The same email is on row ${seenEmail.get(email)}.`)
      else seenEmail.set(email, r.row)
    }

    if (!cell(v.designation) && action === 'create') add('designation', 'warning', 'Designation is missing; "Assistant Professor" will be used.')
    return { ...r, values: v, issues, action, note }
  })
}

const normSemester = (s: string): string | null => {
  const t = s.trim().toUpperCase().replace(/^SEM(ESTER)?\.?\s*/, '')
  const n = num(t)
  if (n !== null) return ROMAN[n] ?? (n === 1 ? 'I' : null)
  return ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'].includes(t) ? t : null
}
const normType = (s: string): 'THEORY' | 'INTEGRATED' | 'LAB' | null => {
  const t = norm(s)
  if (['theory', 'theoryonly', 't'].includes(t)) return 'THEORY'
  if (['integrated', 'theorylab', 'theorypluslab', 'tl', 'integratedlab'].includes(t)) return 'INTEGRATED'
  if (['lab', 'laboratory', 'practical', 'labonly', 'p'].includes(t)) return 'LAB'
  return null
}
const normCategory = (s: string): string | null => {
  if (!s) return null
  const t = s.trim().toUpperCase().replace(/[\s-]+/g, '_')
  return (CATEGORIES as readonly string[]).includes(t) ? t : null
}

export interface ResolvedSubjectRow { semester: string; code: string; name: string; shortName: string | null; deliveryType: 'THEORY' | 'INTEGRATED' | 'LAB'; theory: number; lab: number; credits: number; category: string | null; labIds: string[]; sectionIds: string[] | null }

export async function validateSyllabus(staged: StagedRow[], opts: ImportOptions = {}): Promise<CheckedRow[]> {
  const [all, labs, sections] = await Promise.all([listSubjects(), listLabs(), listSections()])
  const subjects = opts.reset ? [] : all        // a reset removes today's subjects, so nothing in the file can clash with them
  const byCode = new Map(subjects.map(s => [s.code.toLowerCase(), s]))
  const labByName = new Map<string, string>()
  for (const l of labs) { labByName.set(norm(l.name), l.id); labByName.set(norm(l.id), l.id) }
  const seen = new Map<string, number>()
  const baseName = (n: string) => n.toLowerCase().replace(/\b(laboratory|lab|practical|practicals)\b/g, '').replace(/\(.*?\)/g, '').replace(/[^a-z0-9]+/g, ' ').trim()
  // theory subjects (already saved, or elsewhere in this file) a lab-only row might really belong to
  const theoryNames = new Map<string, string>()
  for (const x of subjects) if (x.deliveryType === 'THEORY' && x.semester) theoryNames.set(`${x.semester}|${baseName(x.name)}`, x.name)
  for (const r of staged) { const sm = normSemester(cell(r.values.semester)); if (sm && normType(cell(r.values.type)) === 'THEORY') theoryNames.set(`${sm}|${baseName(cell(r.values.name))}`, cell(r.values.name)) }

  return staged.map(r => {
    const v = { ...r.values }
    const issues: ImportIssue[] = []
    const add = (field: string, level: 'error' | 'warning', message: string) => issues.push({ field, level, message })
    let action: 'create' | 'update' = 'create'
    let note: string | undefined

    const sem = normSemester(cell(v.semester))
    if (!cell(v.semester)) add('semester', 'error', 'Semester is missing (I to VIII).')
    else if (!sem) add('semester', 'error', `"${cell(v.semester)}" is not a semester. Use I to VIII.`)
    else v.semester = sem

    const code = cell(v.code)
    if (!code) add('code', 'error', 'Subject code is missing.')
    else if (code.length < 2 || code.length > 24) add('code', 'error', 'Subject code must be 2 to 24 characters.')
    else {
      const prior = seen.get(code.toLowerCase())
      if (prior) add('code', 'error', `The code ${code} is repeated; it is also on row ${prior}.`)
      else seen.set(code.toLowerCase(), r.row)
      const ex = byCode.get(code.toLowerCase())
      if (ex) {
        if (sem && ex.semester && ex.semester !== sem) add('code', 'error', `${code} already exists in Semester ${ex.semester}. A subject cannot move to another semester; use a different code or delete the old one.`)
        else { action = 'update'; note = `Updates ${ex.name}` }
      }
    }

    if (!cell(v.name)) add('name', 'error', 'Subject name is missing.')
    else if (cell(v.name).length < 2) add('name', 'error', 'Subject name is too short.')

    // type, inferred from the periods when it is blank
    const theory = num(cell(v.theory) === '' ? '0' : cell(v.theory))
    const lab = num(cell(v.lab) === '' ? '0' : cell(v.lab))
    if (cell(v.theory) === '' && cell(v.lab) === '') add('theory', 'error', 'Periods are missing: give theory periods per week and/or lab periods per week.')
    if (theory === null || theory < 0 || theory > 12) add('theory', 'error', 'Theory periods must be a whole number from 0 to 12.')
    if (lab === null || lab < 0 || lab > 12) add('lab', 'error', 'Lab periods must be a whole number from 0 to 12.')
    let type = cell(v.type) ? normType(cell(v.type)) : null
    if (!cell(v.type)) {
      if (theory !== null && lab !== null && (theory > 0 || lab > 0)) {
        type = lab === 0 ? 'THEORY' : theory === 0 ? 'LAB' : 'INTEGRATED'
        v.type = type
        add('type', 'warning', `Type was blank; ${type} was worked out from the periods.`)
      } else add('type', 'error', 'Type is missing (THEORY, INTEGRATED or LAB).')
    } else if (!type) add('type', 'error', `"${cell(v.type)}" is not a type. Use THEORY, INTEGRATED or LAB.`)
    else v.type = type
    if (type && sem && theory !== null && lab !== null && theory >= 0 && lab >= 0) {
      const problem = checkPeriods({ semester: sem, deliveryType: type, theoryPeriods: theory, labPeriods: lab })
      if (problem) add(type === 'LAB' || lab > 0 && theory === 0 ? 'lab' : 'theory', 'error', problem)
    }

    if (type === 'LAB' && sem && baseName(cell(v.name)) && theoryNames.has(`${sem}|${baseName(cell(v.name))}`)) {
      add('type', 'warning', `Looks like the lab of "${theoryNames.get(`${sem}|${baseName(cell(v.name))}`)}". One course with theory and lab should be a single INTEGRATED subject (xT + yL) so one teacher takes both; put its lab periods on that row and delete this one.`)
    }

    // lab rooms
    const labIds: string[] = []
    const labText = cell(v.labs)
    if (labText) {
      for (const name of labText.split(/[,;\n]+/).map(x => x.trim()).filter(Boolean)) {
        const id = labByName.get(norm(name))
        if (id) { if (!labIds.includes(id)) labIds.push(id) } else add('labs', 'error', `Unknown lab room "${name}". Pick one from the list of rooms.`)
      }
    }
    if ((lab ?? 0) > 0 && labText === '') {
      const ex = code ? byCode.get(code.toLowerCase()) : undefined
      const have = ex ? (labRoomsOf.get(ex.id) ?? 0) : 0
      if (!have) add('labs', 'error', 'No lab room. A subject with lab periods needs at least one room, or the timetable cannot place its lab.')
    }
    if ((lab ?? 0) === 0 && labText) add('labs', 'warning', 'This subject has no lab periods, so the lab rooms are ignored.')

    // sections
    if (sem && normSemester(sem)) {
      const semSections = sections.filter(s => s.semester === sem && s.active !== false)
      const sectionText = cell(v.sections)
      if (semSections.length === 0) add('sections', 'warning', `Semester ${sem} has no sections yet. The subject is saved and will be offered to sections as you add them.`)
      else if (sectionText) {
        for (const l of sectionText.split(/[,;\s]+/).filter(Boolean)) {
          if (!semSections.some(s => s.id.replace(/^Y\d(S\d)?-/, '').toLowerCase() === l.toLowerCase())) add('sections', 'error', `Section "${l}" does not exist in Semester ${sem} (it has ${semSections.map(s => s.id.replace(/^Y\d(S\d)?-/, '')).join(', ')}).`)
        }
      }
    }

    if (cell(v.category) && !normCategory(cell(v.category))) add('category', 'error', `"${cell(v.category)}" is not a category. Use one of: ${CATEGORIES.join(', ')}.`)
    else if (normCategory(cell(v.category))) v.category = normCategory(cell(v.category))!
    if (cell(v.credits) !== '') { const c = num(cell(v.credits)); if (c === null || c < 0 || c > 10) add('credits', 'error', 'Credits must be a whole number from 0 to 10.') }
    else add('credits', 'warning', 'Credits are missing; 0 will be printed in the C column.')
    if (!cell(v.shortName)) add('shortName', 'warning', 'No short name. Initials of the subject name are used on the timetable grid.')
    return { ...r, values: v, issues, action, note }
  })
}

export async function validateSections(staged: StagedRow[], opts: ImportOptions = {}): Promise<CheckedRow[]> {
  const [current, faculty] = await Promise.all([listSections(), listFaculty()])
  const existing = opts.reset ? [] : current
  const byId = new Map(existing.map(x => [x.id, x]))
  const seen = new Map<string, number>()
  return staged.map(r => {
    const v = { ...r.values }
    const issues: ImportIssue[] = []
    const add = (field: string, level: 'error' | 'warning', message: string) => issues.push({ field, level, message })
    let action: 'create' | 'update' = 'create'
    let note: string | undefined
    const sem = normSemester(cell(v.semester))
    if (!cell(v.semester)) add('semester', 'error', 'Semester is missing (I to VIII).')
    else if (!sem) add('semester', 'error', `"${cell(v.semester)}" is not a semester. Use I to VIII.`)
    else v.semester = sem
    const letter = cell(v.section).toUpperCase()
    if (!letter) add('section', 'error', 'Section letter is missing (A, B, C …).')
    else if (!/^[A-Z]$/.test(letter)) add('section', 'error', `"${cell(v.section)}" is not a single letter A to Z.`)
    else v.section = letter
    if (sem && /^[A-Z]$/.test(letter)) {
      const id = sectionId(sem, letter)
      if (seen.has(id)) add('section', 'error', `Section ${letter} of Semester ${sem} is repeated; it is also on row ${seen.get(id)}.`)
      else seen.set(id, r.row)
      if (byId.has(id)) { action = 'update'; note = `Updates ${id}` }
    }
    if (cell(v.students) !== '') { const n = num(cell(v.students)); if (n === null || n < 1 || n > 300) add('students', 'error', 'Students must be a whole number from 1 to 300.') }
    const inch = cell(v.incharge)
    if (inch && !faculty.some(f => f.id.toLowerCase() === inch.toLowerCase() || f.name.trim().toLowerCase() === inch.toLowerCase())) {
      add('incharge', 'warning', `No teacher "${inch}" yet. The section is saved without an in-charge; set it later in Settings → Class in-charge.`)
    }
    return { ...r, values: v, issues, action, note }
  })
}

export async function validateWorkload(staged: StagedRow[], opts: ImportOptions = {}): Promise<CheckedRow[]> {
  const [faculty, subjects, sections, offerings, currentAssignments] = await Promise.all([
    listFaculty(), listSubjects(), listSections(), listSectionSubjects(), listTeachingAssignments(),
  ])
  const activeSecs = sections.filter(s => s.active !== false)
  const assignments = opts.reset ? [] : currentAssignments

  const facById = new Map(faculty.map(f => [f.id.toLowerCase(), f]))
  const facByName = new Map(faculty.map(f => [f.name.trim().toLowerCase(), f]))

  const subByCode = new Map(subjects.map(s => [s.code.toLowerCase(), s]))
  const subByName = new Map(subjects.map(s => [s.name.trim().toLowerCase(), s]))
  const subById = new Map(subjects.map(s => [s.id.toLowerCase(), s]))

  const seen = new Map<string, number>()

  return staged.map(r => {
    const v = { ...r.values }
    const issues: ImportIssue[] = []
    const add = (field: string, level: 'error' | 'warning', message: string) => issues.push({ field, level, message })
    let action: 'create' | 'update' = 'create'
    let note: string | undefined

    // 1. Semester
    const sem = normSemester(cell(v.semester))
    if (!cell(v.semester)) add('semester', 'error', 'Semester is missing (I to VIII).')
    else if (!sem) add('semester', 'error', `"${cell(v.semester)}" is not a valid semester. Use I to VIII.`)
    else v.semester = sem

    // 2. Subject
    const subQuery = cell(v.subject).toLowerCase()
    let targetSub: Subject | undefined
    if (!subQuery) {
      add('subject', 'error', 'Subject code or name is missing.')
    } else {
      targetSub = subByCode.get(subQuery) ?? subByName.get(subQuery) ?? subById.get(subQuery)
      if (!targetSub) {
        add('subject', 'error', `Subject "${cell(v.subject)}" was not found in the syllabus.`)
      } else if (sem && targetSub.semester && targetSub.semester !== sem) {
        add('subject', 'error', `Subject ${targetSub.code} belongs to Semester ${targetSub.semester}, not Semester ${sem}.`)
      }
    }

    // 3. Section
    const secQuery = cell(v.section).toLowerCase()
    let targetSec: (typeof sections)[number] | undefined
    if (!secQuery) {
      add('section', 'error', 'Section is missing (e.g. A, B or full ID like Y2-A).')
    } else if (sem) {
      const semSections = activeSecs.filter(s => s.semester === sem)
      targetSec = semSections.find(s =>
        s.id.toLowerCase() === secQuery ||
        s.name.toLowerCase() === secQuery ||
        s.id.replace(/^Y\d(S\d)?-/, '').toLowerCase() === secQuery ||
        s.name.replace(/.*AI&DS\s*/i, '').trim().toLowerCase() === secQuery
      )
      if (!targetSec) {
        targetSec = sections.find(s => s.id.toLowerCase() === secQuery)
        if (targetSec && targetSec.semester !== sem) {
          add('section', 'error', `Section "${cell(v.section)}" belongs to Semester ${targetSec.semester}, not Semester ${sem}.`)
        } else {
          add('section', 'error', `Section "${cell(v.section)}" does not exist in Semester ${sem} (available: ${semSections.map(s => s.id.replace(/^Y\d(S\d)?-/, '')).join(', ')}).`)
        }
      }
    }

    // 4. Faculty
    const facQuery = cell(v.faculty).toLowerCase()
    let targetFac: (typeof faculty)[number] | undefined
    if (!facQuery) {
      add('faculty', 'error', 'Teacher name or Faculty ID is missing.')
    } else {
      targetFac = facById.get(facQuery) ?? facByName.get(facQuery)
      if (!targetFac) {
        add('faculty', 'error', `Teacher "${cell(v.faculty)}" not found. Use a valid Faculty ID or name from Teachers.`)
      }
    }

    // 5. Component
    let compRaw = cell(v.component).toUpperCase().replace(/[\s_]+/g, '')
    let comp: 'THEORY' | 'LAB' | 'BOTH' | null = null
    if (!compRaw) {
      if (targetSub) {
        if (targetSub.deliveryType === 'INTEGRATED') comp = 'BOTH'
        else if (targetSub.deliveryType === 'LAB') comp = 'LAB'
        else comp = 'THEORY'
        v.component = comp
        add('component', 'warning', `Component was blank; defaulted to ${comp} based on ${targetSub.code}'s type (${targetSub.deliveryType}).`)
      }
    } else {
      if (['THEORY', 'T', 'TH'].includes(compRaw)) comp = 'THEORY'
      else if (['LAB', 'L', 'PRACTICAL', 'P'].includes(compRaw)) comp = 'LAB'
      else if (['BOTH', 'ALL', 'THEORY+LAB', 'THEORYANDLAB', 'TL'].includes(compRaw)) comp = 'BOTH'
      else add('component', 'error', `"${cell(v.component)}" is not a valid component. Use THEORY, LAB, or BOTH.`)
    }

    if (comp && targetSub) {
      if (comp === 'THEORY' && (targetSub.theoryPeriods ?? 0) === 0 && (targetSub.labPeriods ?? 0) > 0) {
        add('component', 'error', `${targetSub.code} has 0 theory periods. Choose LAB.`)
      } else if (comp === 'LAB' && (targetSub.labPeriods ?? 0) === 0) {
        add('component', 'error', `${targetSub.code} has 0 lab periods. Choose THEORY.`)
      } else if (comp === 'BOTH' && targetSub.deliveryType === 'THEORY') {
        comp = 'THEORY'
        v.component = 'THEORY'
        add('component', 'warning', `${targetSub.code} is theory-only; component set to THEORY.`)
      } else if (comp === 'BOTH' && targetSub.deliveryType === 'LAB') {
        comp = 'LAB'
        v.component = 'LAB'
        add('component', 'warning', `${targetSub.code} is lab-only; component set to LAB.`)
      }
    }

    // Lab Instructor restriction
    if (targetFac && isLabInstructor(targetFac.designation) && (comp === 'THEORY' || comp === 'BOTH')) {
      add('faculty', 'error', `${targetFac.name} is a Lab Instructor (${targetFac.designation}) and cannot be assigned to teach theory.`)
    }

    // 6. Batch (optional)
    const batch = cell(v.batch) || null
    if (batch && comp === 'THEORY') {
      add('batch', 'warning', 'Batch is specified for a theory assignment. Batches are usually only used for labs.')
    }

    // Duplicate detection in sheet
    if (targetSub && targetSec && comp) {
      const rowKey = `${targetSub.id}|${targetSec.id}|${comp}|${batch ?? ''}`
      const prior = seen.get(rowKey)
      if (prior) {
        add('subject', 'error', `Duplicate allocation for ${targetSub.code} + Section ${targetSec.id.replace(/^Y\d(S\d)?-/, '')} (${comp}); also on row ${prior}.`)
      } else {
        seen.set(rowKey, r.row)
      }

      // Check existing assignment in db
      const offering = offerings.find(o => o.subjectId === targetSub!.id && o.sectionId === targetSec!.id)
      if (offering) {
        const compsToCheck = comp === 'BOTH' ? ['THEORY', 'LAB'] : [comp]
        const existingForSec = assignments.filter(a => a.sectionSubjectId === offering.id && compsToCheck.includes(a.component))
        if (existingForSec.length > 0) {
          action = 'update'
          const prevTeacherIds = [...new Set(existingForSec.map(a => a.facultyId))]
          const prevTeachers = prevTeacherIds.map(id => faculty.find(f => f.id === id)?.name ?? id).join(', ')
          if (targetFac && prevTeacherIds.length === 1 && prevTeacherIds[0] === targetFac.id) {
            note = `Already assigned to ${targetFac.name}`
          } else if (targetFac) {
            note = `Reassigns from ${prevTeachers} to ${targetFac.name}`
          }
        } else if (targetFac) {
          note = `Assigns ${targetFac.name}`
        }
      } else if (targetFac) {
        note = `Offers ${targetSub.code} to ${targetSec.id.replace(/^Y\d(S\d)?-/, '')} & assigns ${targetFac.name}`
      }
    }

    return { ...r, values: v, issues, action, note }
  })
}

const normDay = (v: unknown): string | null => {
  const s = String(v ?? '').trim().toUpperCase()
  if (s.startsWith('MON')) return 'MON'
  if (s.startsWith('TUE')) return 'TUE'
  if (s.startsWith('WED')) return 'WED'
  if (s.startsWith('THU')) return 'THU'
  if (s.startsWith('FRI')) return 'FRI'
  return null
}

const parsePeriodRange = (raw: string): { start: number; end: number } | null => {
  const s = String(raw ?? '').trim().replace(/[pP]/g, '')
  const rangeMatch = s.match(/^(\d+)\s*(?:-|to|,|\/)\s*(\d+)$/)
  if (rangeMatch) {
    const start = Number(rangeMatch[1])
    const end = Number(rangeMatch[2])
    return isNaN(start) || isNaN(end) ? null : { start, end }
  }
  const singleMatch = s.match(/^(\d+)$/)
  if (singleMatch) {
    const p = Number(singleMatch[1])
    return isNaN(p) ? null : { start: p, end: p }
  }
  return null
}

export async function validatePinned(staged: StagedRow[], opts: ImportOptions = {}): Promise<CheckedRow[]> {
  const [sections, subjects, labs, labMappings, scheduleConfig, existingPins] = await Promise.all([
    listSections(),
    listSubjects(),
    listLabs(),
    listLabSubjectMappings(),
    getScheduleConfig(),
    listPinnedSlots(),
  ])

  const activeSecs = sections.filter(s => s.active !== false)
  const labByName = new Map(labs.flatMap(l => [[norm(l.name), l.name], [norm(l.id), l.name]] as [string, string][]))
  const subByCode = new Map(subjects.map(s => [s.code.toLowerCase(), s]))
  const subByName = new Map(subjects.map(s => [s.name.trim().toLowerCase(), s]))
  const subById = new Map(subjects.map(s => [s.id.toLowerCase(), s]))

  // Sheet collision tracker: sectionId|day -> array of { start, end, row, subName, batch }
  const sheetOccupied = new Map<string, { start: number; end: number; row: number; subName: string; batch?: string }[]>()

  return staged.map(r => {
    const v = { ...r.values }
    const issues: ImportIssue[] = []
    const add = (field: string, level: 'error' | 'warning', message: string) => issues.push({ field, level, message })
    let action: 'create' | 'update' = 'create'
    let note: string | undefined

    // 1. Semester
    const sem = normSemester(cell(v.semester))
    if (!sem) {
      add('semester', 'error', 'Semester is missing or invalid. Use I to VIII or 1 to 8.')
    } else {
      v.semester = sem
    }

    // 2. Section
    const secQuery = cell(v.section).toLowerCase()
    let targetSec: (typeof sections)[number] | undefined
    if (!secQuery) {
      add('section', 'error', 'Section is missing.')
    } else if (sem) {
      const semSections = activeSecs.filter(s => s.semester === sem)
      targetSec = semSections.find(s =>
        s.id.toLowerCase() === secQuery ||
        s.name.toLowerCase() === secQuery ||
        s.id.replace(/^Y\d(S\d)?-/, '').toLowerCase() === secQuery ||
        s.name.replace(/.*AI&DS\s*/i, '').trim().toLowerCase() === secQuery
      )
      if (!targetSec) {
        targetSec = sections.find(s => s.id.toLowerCase() === secQuery)
        if (targetSec && targetSec.semester !== sem) {
          add('section', 'error', `Section "${cell(v.section)}" belongs to Semester ${targetSec.semester}, not Semester ${sem}.`)
        } else {
          add('section', 'error', `Section "${cell(v.section)}" does not exist in Semester ${sem} (available: ${semSections.map(s => s.id.replace(/^Y\d(S\d)?-/, '')).join(', ') || 'none'}).`)
        }
      }
    }

    // 3. Subject
    const subQuery = cell(v.subject).toLowerCase()
    let targetSub: Subject | undefined
    if (!subQuery) {
      add('subject', 'error', 'Subject code or name is missing.')
    } else {
      const isLib = subQuery.includes('lib')
      if (isLib && sem) {
        targetSub = subjects.find(s => s.semester === sem && (s.code.toUpperCase().includes('LIB') || s.name.toUpperCase().includes('LIBRARY')))
        if (!targetSub) {
          targetSub = subjects.find(s => s.code.toUpperCase().includes('LIB') || s.name.toUpperCase().includes('LIBRARY'))
        }
      }
      if (!targetSub) {
        targetSub = subByCode.get(subQuery) ?? subByName.get(subQuery) ?? subById.get(subQuery)
      }
      if (!targetSub) {
        add('subject', 'error', `Subject "${cell(v.subject)}" not found. Enter a valid subject code (e.g. 23ES1411), name, or LIBRARY.`)
      } else if (sem && targetSub.semester && targetSub.semester !== sem && !isLib) {
        add('subject', 'warning', `Subject ${targetSub.code} belongs to Semester ${targetSub.semester}, but section is in Semester ${sem}.`)
      }
    }

    // 4. Day
    const day = normDay(cell(v.day))
    if (!day) {
      add('day', 'error', `Day "${cell(v.day)}" is invalid. Enter MON, TUE, WED, THU, or FRI.`)
    } else {
      v.day = day
      if (sem) {
        const activeDays = semesterDays(scheduleConfig, sem)
        if (activeDays.length > 0 && !activeDays.includes(day)) {
          add('day', 'warning', `${day} is an OFF/empty day for Semester ${sem} (${activeDays.join(', ')} active).`)
        }
      }
    }

    // 5. Period / Range
    const range = parsePeriodRange(cell(v.period))
    if (!range) {
      add('period', 'error', `Invalid period "${cell(v.period)}". Enter 1-8 or a block like 4-5, 1-3, 6-8.`)
    } else if (range.start < 1 || range.end > 8 || range.start > range.end) {
      add('period', 'error', `Period range must be between 1 and 8 (got P${range.start}-P${range.end}).`)
    } else {
      // Break-crossing pinned ranges (e.g. P3-P4 across Tea Break, P5-P6 across Lunch Break) are allowed when explicitly fixed.
    }

    // 6. Block Type
    let blockType: 'THEORY' | 'LAB' | null = null
    const typeRaw = cell(v.type).toUpperCase().replace(/[\s_]+/g, '')
    if (!typeRaw) {
      if (targetSub?.deliveryType === 'LAB') {
        blockType = 'LAB'
      } else if (targetSub && (targetSub.labPeriods ?? 0) === 0 && (targetSub.theoryPeriods ?? 0) > 0) {
        blockType = 'THEORY'
      } else if (range && range.end > range.start) {
        blockType = 'LAB'
      } else {
        blockType = 'THEORY'
      }
      v.type = blockType
    } else {
      if (['THEORY', 'T', 'LIBRARY', 'LIB'].includes(typeRaw)) blockType = 'THEORY'
      else if (['LAB', 'L', 'PRACTICAL', 'P'].includes(typeRaw)) blockType = 'LAB'
      else add('type', 'error', `Type "${cell(v.type)}" is invalid. Enter THEORY or LAB.`)
    }

    // 7. Lab Room (Optional: lab room is not required for pinned class timetable periods)
    const labRaw = cell(v.labRoom)
    if (labRaw) {
      const match = labByName.get(norm(labRaw))
      if (!match) {
        add('labRoom', 'warning', `Lab room "${labRaw}" was not found in registered lab rooms.`)
      }
    }

    // 8. Overlap check within the uploaded sheet
    if (targetSec && day && range && range.start <= range.end) {
      const key = `${targetSec.id}|${day}`
      const existingInSheet = sheetOccupied.get(key) ?? []
      const curBatch = cell(v.batch).trim().toLowerCase()
      const collision = existingInSheet.find(item => {
        const overlaps = Math.max(item.start, range.start) <= Math.min(item.end, range.end)
        if (!overlaps) return false
        // If neither or only one specifies a batch, they clash (whole class vs batch)
        if (!item.batch || !curBatch) return true
        // If both specify the same batch, they clash
        return item.batch === curBatch
      })
      if (collision) {
        add('period', 'error', `Overlaps with row ${collision.row} (${collision.subName}${collision.batch ? ' Batch ' + collision.batch.toUpperCase() : ''} pinned on ${day} P${collision.start}${collision.end > collision.start ? '-' + collision.end : ''} for section ${targetSec.id.replace(/^Y\d(S\d)?-/, '')}).`)
      } else {
        existingInSheet.push({
          start: range.start,
          end: range.end,
          row: r.row,
          subName: targetSub?.shortName || targetSub?.code || 'Subject',
          batch: curBatch || undefined,
        })
        sheetOccupied.set(key, existingInSheet)
      }
    }

    // 9. Compare against database
    if (targetSec && day && range) {
      const subName = targetSub?.shortName || targetSub?.code || 'Subject'
      const rangeStr = `P${range.start}${range.end > range.start ? '-' + range.end : ''}`
      const curBatch = cell(v.batch).trim().toLowerCase()
      if (!opts.reset) {
        const dbCollisions = existingPins.filter(p => {
          if (p.sectionId !== targetSec!.id || p.day !== day) return false
          const overlaps = Math.max(p.startPeriod, range.start) <= Math.min(p.endPeriod, range.end)
          if (!overlaps) return false
          const pBatch = (p.batch || '').trim().toLowerCase()
          if (!pBatch || !curBatch) return true
          return pBatch === curBatch
        })
        if (dbCollisions.length > 0) {
          action = 'update'
          const prev = dbCollisions[0]
          const prevSub = subjects.find(s => s.id === prev.subjectId)
          note = `Replaces existing pin on ${day} P${prev.startPeriod}${prev.endPeriod > prev.startPeriod ? '-' + prev.endPeriod : ''} (${prevSub?.shortName || prevSub?.code || prev.subjectId})`
        } else {
          action = 'create'
          note = `Pins ${subName} on ${day} ${rangeStr}`
        }
      } else {
        action = 'create'
        note = `Pins ${subName} on ${day} ${rangeStr}`
      }
    }

    return { ...r, values: v, issues, action, note }
  })
}

export async function commitPinned(good: CheckedRow[], opts: ImportOptions = {}): Promise<CommitResult> {
  const result: CommitResult = { created: 0, updated: 0, skipped: 0, logins: [], subjects: [] }
  const [subjects, sections, labs, labMappings] = await Promise.all([
    listSubjects(), listSections(), listLabs(), listLabSubjectMappings()
  ])
  const activeSecs = sections.filter(s => s.active !== false)
  const labByName = new Map(labs.flatMap(l => [[norm(l.name), l.name], [norm(l.id), l.name]] as [string, string][]))
  const subByCode = new Map(subjects.map(s => [s.code.toLowerCase(), s]))
  const subByName = new Map(subjects.map(s => [s.name.trim().toLowerCase(), s]))
  const subById = new Map(subjects.map(s => [s.id.toLowerCase(), s]))

  if (opts.reset) {
    const cleared = await clearAllPinnedSlots()
    await eraseGeneratedTimetables()
    result.removed = cleared
    result.removedWhat = 'pinned periods'
  }

  // Group incoming rows by section
  const rowsBySec = new Map<string, CheckedRow[]>()
  for (const r of good) {
    const v = r.values
    const sem = normSemester(cell(v.semester))!
    const secQuery = cell(v.section).toLowerCase()
    const semSections = activeSecs.filter(s => s.semester === sem)
    const targetSec = semSections.find(s =>
      s.id.toLowerCase() === secQuery ||
      s.name.toLowerCase() === secQuery ||
      s.id.replace(/^Y\d(S\d)?-/, '').toLowerCase() === secQuery ||
      s.name.replace(/.*AI&DS\s*/i, '').trim().toLowerCase() === secQuery
    ) ?? sections.find(s => s.id.toLowerCase() === secQuery)!

    const list = rowsBySec.get(targetSec.id) ?? []
    list.push(r)
    rowsBySec.set(targetSec.id, list)
  }

  // Pre-fetch all offerings
  let allOfferings = await listSectionSubjects()

  for (const [secId, secRows] of rowsBySec.entries()) {
    let currentSecPins = opts.reset ? [] : (await listPinnedSlots()).filter(p => p.sectionId === secId)

    for (const r of secRows) {
      const v = r.values
      const sem = normSemester(cell(v.semester))!
      const subQuery = cell(v.subject).toLowerCase()
      const isLib = subQuery.includes('lib')
      const targetSub = (isLib
        ? subjects.find(s => s.semester === sem && (s.code.toUpperCase().includes('LIB') || s.name.toUpperCase().includes('LIBRARY')))
        : null) ?? subByCode.get(subQuery) ?? subByName.get(subQuery) ?? subById.get(subQuery)!

      const day = normDay(cell(v.day))!
      const range = parsePeriodRange(cell(v.period))!
      let blockType: 'THEORY' | 'LAB' = 'THEORY'
      const typeRaw = cell(v.type).toUpperCase().replace(/[\s_]+/g, '')
      if (typeRaw === 'LAB') blockType = 'LAB'
      else if (typeRaw === 'THEORY' || typeRaw === 'LIBRARY' || typeRaw === 'LIB') blockType = 'THEORY'
      else if (targetSub.deliveryType === 'LAB') blockType = 'LAB'
      else if ((targetSub.labPeriods ?? 0) === 0 && (targetSub.theoryPeriods ?? 0) > 0) blockType = 'THEORY'
      else if (range.end > range.start) blockType = 'LAB'

      let labId: string | null = null
      if (cell(v.labRoom)) {
        const labObj = labs.find(l => l.id.toLowerCase() === cell(v.labRoom).toLowerCase() || norm(l.name) === norm(cell(v.labRoom)))
        labId = labObj?.id ?? cell(v.labRoom)
      }

      const batch = cell(v.batch) || null

      // Ensure offering exists for section & subject
      let ss = allOfferings.find(o => o.subjectId === targetSub.id && o.sectionId === secId)
      if (!ss) {
        await upsertSectionSubject({
          sectionId: secId,
          subjectId: targetSub.id,
          theoryPeriods: targetSub.theoryPeriods ?? 0,
          labPeriods: targetSub.labPeriods ?? 0,
          labBlockLength: labBlockLength(targetSub.labPeriods ?? 0, targetSub.labBlock),
        })
        allOfferings = await listSectionSubjects()
      }

      // Check for overlap with existing pins for this section
      const curBatch = (batch || '').trim().toLowerCase()
      const overlapIdx = currentSecPins.findIndex(p => {
        if (p.day !== day) return false
        const overlaps = Math.max(p.startPeriod, range.start) <= Math.min(p.endPeriod, range.end)
        if (!overlaps) return false
        const pBatch = (p.batch || '').trim().toLowerCase()
        if (!pBatch || !curBatch) return true
        return pBatch === curBatch
      })

      if (overlapIdx >= 0) {
        currentSecPins[overlapIdx] = {
          id: currentSecPins[overlapIdx].id,
          sectionId: secId,
          subjectId: targetSub.id,
          day,
          startPeriod: range.start,
          endPeriod: range.end,
          blockType,
          batch,
          labId,
        }
        result.updated++
      } else {
        currentSecPins.push({
          id: 0,
          sectionId: secId,
          subjectId: targetSub.id,
          day,
          startPeriod: range.start,
          endPeriod: range.end,
          blockType,
          batch,
          labId,
        })
        result.created++
      }
    }

    // Save all pins for this section
    await setPinnedSlots(secId, currentSecPins.map(p => ({
      sectionId: p.sectionId,
      subjectId: p.subjectId,
      day: p.day,
      startPeriod: p.startPeriod,
      endPeriod: p.endPeriod,
      blockType: p.blockType,
      batch: p.batch,
      labId: p.labId,
    })))
  }

  await eraseGeneratedTimetables()
  return result
}

let labRoomsOf = new Map<string, number>()
async function refreshLabRoomCounts() {
  labRoomsOf = new Map()
  for (const m of await listLabSubjectMappings()) labRoomsOf.set(m.subjectId, (labRoomsOf.get(m.subjectId) ?? 0) + 1)
}

export async function validateRows(kind: ImportKind, rows: StagedRow[], opts: ImportOptions = {}): Promise<CheckedRow[]> {
  if (kind === 'teachers') return validateTeachers(rows, opts)
  if (kind === 'sections') return validateSections(rows, opts)
  if (kind === 'workload') return validateWorkload(rows, opts)
  if (kind === 'pinned') return validatePinned(rows, opts)
  await refreshLabRoomCounts()
  return validateSyllabus(rows, opts)
}

export const summarize = (rows: CheckedRow[]) => ({
  total: rows.length,
  errors: rows.filter(r => r.issues.some(i => i.level === 'error')).length,
  ready: rows.filter(r => !r.issues.some(i => i.level === 'error')).length,
  warnings: rows.filter(r => r.issues.some(i => i.level === 'warning')).length,
  toCreate: rows.filter(r => r.action === 'create').length,
  toUpdate: rows.filter(r => r.action === 'update').length,
})

/* ───────────────────────────── commit ───────────────────────────── */

export interface CommitResult { created: number; updated: number; skipped: number; removed?: number; removedWhat?: string; logins: { facultyId: string; name: string; email: string | null; password: string }[]; subjects: string[] }

export async function commitRows(kind: ImportKind, rows: StagedRow[], skipInvalid: boolean, opts: ImportOptions = {}): Promise<{ ok: true; result: CommitResult } | { ok: false; checked: CheckedRow[] }> {
  const checked = await validateRows(kind, rows, opts)
  const bad = checked.filter(r => r.issues.some(i => i.level === 'error'))
  if (bad.length && !skipInvalid) return { ok: false, checked }
  const good = checked.filter(r => !r.issues.some(i => i.level === 'error'))
  const result: CommitResult = { created: 0, updated: 0, skipped: bad.length, logins: [], subjects: [] }

  if (opts.reset && kind !== 'teachers' && kind !== 'workload' && kind !== 'pinned') {
    // every old one goes with what hangs off it; generated timetables are stale afterwards, so they go too
    const gone = kind === 'sections' ? (await listSections()).map(x => x.id) : (await listSubjects()).map(x => x.id)
    for (const id of gone) { if (kind === 'sections') await deleteSection(id); else await deleteSubjectCascade(id) }
    await eraseGeneratedTimetables()
    result.removed = gone.length; result.removedWhat = kind === 'sections' ? 'sections' : 'subjects'
  }

  if (kind === 'pinned') {
    const res = await commitPinned(good, opts)
    return { ok: true, result: res }
  }

  if (kind === 'sections') {
    const [faculty, cycle, existing] = await Promise.all([listFaculty(), getCurrentAcademicCycle(), listSections()])
    for (const r of good) {
      const v = r.values
      const sem = normSemester(cell(v.semester))!, letter = cell(v.section).toUpperCase()
      const n = SEM_NUM[sem], id = sectionId(sem, letter)
      const inch = cell(v.incharge)
      const teacher = inch ? faculty.find(f => f.id.toLowerCase() === inch.toLowerCase() || f.name.trim().toLowerCase() === inch.toLowerCase()) : undefined
      const cur = existing.find(x => x.id === id)
      await upsertSection({
        ...(cur ?? {}), id, name: cur?.name ?? `${ROMAN_LIST[Math.ceil(n / 2)]} Year AI&DS ${letter}${n % 2 === 0 ? ` (Sem ${sem})` : ''}`,
        year: SEMESTER_TO_YEAR[sem], semester: sem, department: 'AI & DS',
        studentCount: cell(v.students) ? num(cell(v.students)) : cur?.studentCount ?? null,
        active: cur?.active ?? semesterInCycle(sem, cycle), classIncharge: teacher?.id ?? cur?.classIncharge ?? null,
      } as any)
      if (r.action === 'update') result.updated++; else result.created++
    }
  } else if (kind === 'teachers') {
    if (opts.reset) {
      // every teacher but the HOD goes, together with their logins, preferences, assignments and messages; class in-charges
      // that pointed at them are cleared and old timetables (now stale) are removed
      const gone = (await listFaculty()).filter(f => f.role !== 'HOD').map(f => f.id)
      for (const id of gone) await deleteFacultyCascade(id)
      for (const sec of await listSections()) if (sec.classIncharge && gone.includes(sec.classIncharge)) await upsertSection({ ...sec, classIncharge: null })
      await eraseGeneratedTimetables()
      result.removed = gone.length; result.removedWhat = 'teachers'
    }
    const existing = await listFaculty()
    const weekly = staffingPolicy(await getAllocationSettings()).maxWeeklyPeriods
    let ids = existing.map(f => f.id)
    for (const r of good) {
      const v = r.values
      const exp = num(cell(v.experience))!
      if (r.action === 'update') {
        const cur = existing.find(f => f.id.toLowerCase() === cell(v.facultyId).toLowerCase())!
        await upsertFaculty({
          ...cur, name: cell(v.name), designation: cell(v.designation) || cur.designation, email: cell(v.email) ? cell(v.email).toLowerCase() : cur.email ?? null,
          phone: cell(v.phone) || cur.phone || null, allocationExperience: exp, previousExperience: exp,
        } as any)
        result.updated++
      } else {
        const id = nextFacultyId(ids); ids = [...ids, id]
        await upsertFaculty({
          id, name: cell(v.name), designation: cell(v.designation) || 'Assistant Professor', department: 'AI & DS', email: cell(v.email) ? cell(v.email).toLowerCase() : null,
          phone: cell(v.phone) || null, role: 'FACULTY', allocationExperience: exp, previousExperience: exp, currentExperience: 0, maxDailyPeriods: 6, maxWeeklyPeriods: weekly,
        } as any)
        const password = generatePassword()
        await setFacultyPassword(id, password)
        result.logins.push({ facultyId: id, name: cell(v.name), email: cell(v.email) ? cell(v.email).toLowerCase() : null, password })
        result.created++
      }
    }
  } else if (kind === 'workload') {
    if (opts.reset) {
      const existing = await listTeachingAssignments()
      for (const a of existing) {
        await removeTeachingAssignment(a.id)
      }
      await eraseGeneratedTimetables()
      result.removed = existing.length
      result.removedWhat = 'teaching assignments'
    }

    const [faculty, subjects, sections] = await Promise.all([listFaculty(), listSubjects(), listSections()])
    const activeSecs = sections.filter(s => s.active !== false)
    const facById = new Map(faculty.map(f => [f.id.toLowerCase(), f]))
    const facByName = new Map(faculty.map(f => [f.name.trim().toLowerCase(), f]))
    const subByCode = new Map(subjects.map(s => [s.code.toLowerCase(), s]))
    const subByName = new Map(subjects.map(s => [s.name.trim().toLowerCase(), s]))
    const subById = new Map(subjects.map(s => [s.id.toLowerCase(), s]))

    for (const r of good) {
      const v = r.values
      const sem = normSemester(cell(v.semester))!
      const subQuery = cell(v.subject).toLowerCase()
      const targetSub = subByCode.get(subQuery) ?? subByName.get(subQuery) ?? subById.get(subQuery)!
      const secQuery = cell(v.section).toLowerCase()
      const semSections = activeSecs.filter(s => s.semester === sem)
      const targetSec = semSections.find(s =>
        s.id.toLowerCase() === secQuery ||
        s.name.toLowerCase() === secQuery ||
        s.id.replace(/^Y\d(S\d)?-/, '').toLowerCase() === secQuery ||
        s.name.replace(/.*AI&DS\s*/i, '').trim().toLowerCase() === secQuery
      ) ?? sections.find(s => s.id.toLowerCase() === secQuery)!
      const facQuery = cell(v.faculty).toLowerCase()
      const targetFac = facById.get(facQuery) ?? facByName.get(facQuery)!
      const batch = cell(v.batch) || null

      let comp = cell(v.component).toUpperCase().replace(/[\s_]+/g, '')
      if (!comp || comp === 'BOTH') {
        comp = targetSub.deliveryType === 'INTEGRATED' ? 'BOTH' : targetSub.deliveryType === 'LAB' ? 'LAB' : 'THEORY'
      }

      // Ensure offering exists
      let allOfferings = await listSectionSubjects()
      let ss = allOfferings.find(o => o.subjectId === targetSub.id && o.sectionId === targetSec.id)
      if (!ss) {
        await upsertSectionSubject({
          sectionId: targetSec.id,
          subjectId: targetSub.id,
          theoryPeriods: targetSub.theoryPeriods ?? 0,
          labPeriods: targetSub.labPeriods ?? 0,
          labBlockLength: labBlockLength(targetSub.labPeriods ?? 0, targetSub.labBlock),
        })
        allOfferings = await listSectionSubjects()
        ss = allOfferings.find(o => o.subjectId === targetSub.id && o.sectionId === targetSec.id)!
      }

      const components: ('THEORY' | 'LAB')[] = []
      if (comp === 'BOTH') {
        if ((targetSub.theoryPeriods ?? 0) > 0 || (targetSub.theoryPeriods === 0 && targetSub.labPeriods === 0)) components.push('THEORY')
        if ((targetSub.labPeriods ?? 0) > 0) components.push('LAB')
      } else if (comp === 'LAB') {
        components.push('LAB')
      } else {
        components.push('THEORY')
      }

      const currentTAs = await listTeachingAssignments()
      for (const c of components) {
        const existing = currentTAs.find(t => t.sectionSubjectId === ss!.id && t.component === c && (t.batch ?? null) === (batch ?? null))
        if (existing) {
          if (existing.facultyId !== targetFac.id) {
            await removeTeachingAssignment(existing.id)
            await addTeachingAssignment({
              facultyId: targetFac.id,
              sectionSubjectId: ss.id,
              component: c,
              batch: c === 'LAB' ? batch : null,
            })
            result.updated++
          }
        } else {
          await addTeachingAssignment({
            facultyId: targetFac.id,
            sectionSubjectId: ss.id,
            component: c,
            batch: c === 'LAB' ? batch : null,
          })
          result.created++
        }
      }
    }
  } else {
    await refreshLabRoomCounts()
    const [subjects, sections, offerings] = await Promise.all([listSubjects(), listSections(), listSectionSubjects()])
    const labByName = new Map((await listLabs()).flatMap(l => [[norm(l.name), l.id], [norm(l.id), l.id]] as [string, string][]))
    for (const r of good) {
      const v = r.values
      const sem = normSemester(cell(v.semester))!
      const type = normType(cell(v.type))!
      const theory = num(cell(v.theory) === '' ? '0' : cell(v.theory))!, lab = num(cell(v.lab) === '' ? '0' : cell(v.lab))!
      const cur = subjects.find(s => s.code.toLowerCase() === cell(v.code).toLowerCase())
      const labIds = cell(v.labs) ? [...new Set(cell(v.labs).split(/[,;\n]+/).map(x => labByName.get(norm(x))).filter(Boolean) as string[])] : undefined
      const semSections = sections.filter(s => s.semester === sem && s.active !== false)
      const sectionIds = cell(v.sections)
        ? semSections.filter(s => cell(v.sections).split(/[,;\s]+/).filter(Boolean).some(l => s.id.replace(/^Y\d(S\d)?-/, '').toLowerCase() === l.toLowerCase())).map(s => s.id)
        : cur ? offerings.filter(o => o.subjectId === cur.id).map(o => o.sectionId) : semSections.map(s => s.id)
      const sub: Subject = {
        ...(cur ?? {}), id: cur?.id ?? `SUB-${cell(v.code)}`, code: cell(v.code), name: cell(v.name), credits: cell(v.credits) === '' ? (cur?.credits ?? 0) : num(cell(v.credits))!,
        deliveryType: type, category: normCategory(cell(v.category)) ?? cur?.category ?? (type === 'LAB' ? 'LAB_ONLY' : 'CORE'),
        year: SEMESTER_TO_YEAR[sem], semester: sem, theoryPeriods: theory, labPeriods: lab, vertical: cur?.vertical ?? null,
        shortName: cell(v.shortName) || cur?.shortName || null, ltp: cur?.ltp ?? null, printAs: cur?.printAs ?? null,
      } as Subject
      await upsertSubject(sub)
      await writeSubjectCourses(sub)
      await syncOfferings(sub, sectionIds)
      await syncLabRooms(sub, labIds)
      result.subjects.push(sub.code)
      if (r.action === 'update') result.updated++; else result.created++
    }
  }
  saveLocalDb()
  return { ok: true, result }
}
