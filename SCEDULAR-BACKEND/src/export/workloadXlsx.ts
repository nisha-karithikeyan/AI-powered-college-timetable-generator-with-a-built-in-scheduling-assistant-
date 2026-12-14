/**
 * Faculty workload sheet as an Excel workbook (.xlsx).
 * Covers all semesters of the current cycle at once.
 */
import ExcelJS from 'exceljs'
import type { WorkloadData } from './workloadPdf.js'
import { buildWorkload, perLabel, periodsLabel } from './workloadPdf.js'

const COLLEGE = 'PANIMALAR ENGINEERING COLLEGE, CHENNAI'
const DEPARTMENT = 'B. TECH – ARTIFICIAL INTELLIGENCE AND DATA SCIENCE'

export async function buildWorkloadWorkbook(data: WorkloadData & { cycle: string; academicYear?: string; semesters: string[] }): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook()
  wb.creator = 'SCEDULAR AI & DS'
  wb.created = new Date()

  const ws = wb.addWorksheet('Faculty Workload')

  // Set column widths
  ws.columns = [
    { key: 'sno', width: 8 },
    { key: 'faculty', width: 30 },
    { key: 'designation', width: 24 },
    { key: 'experience', width: 14 },
    { key: 'semester', width: 12 },
    { key: 'subjectCode', width: 18 },
    { key: 'subjectName', width: 38 },
    { key: 'perSection', width: 16 },
    { key: 'sections', width: 18 },
    { key: 'theory', width: 14 },
    { key: 'lab', width: 14 },
    { key: 'total', width: 16 },
  ]

  // Title rows
  const title1 = ws.addRow([COLLEGE])
  title1.font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FF0F172A' } }
  ws.mergeCells(1, 1, 1, 12)
  title1.alignment = { horizontal: 'center' }

  const title2 = ws.addRow([DEPARTMENT])
  title2.font = { name: 'Calibri', size: 12, bold: true, color: { argb: 'FF1E293B' } }
  ws.mergeCells(2, 1, 2, 12)
  title2.alignment = { horizontal: 'center' }

  const ay = data.academicYear ?? '2026-2027'
  const title3 = ws.addRow([`FACULTY WORKLOAD – ${data.cycle.toUpperCase()} SEMESTER (${ay})`])
  title3.font = { name: 'Calibri', size: 12, bold: true, color: { argb: 'FF0F172A' } }
  ws.mergeCells(3, 1, 3, 12)
  title3.alignment = { horizontal: 'center' }

  const semsLabel = `Semesters included: All Semesters (${data.semesters.join(', ')})`
  const title4 = ws.addRow([semsLabel])
  title4.font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF475569' } }
  ws.mergeCells(4, 1, 4, 12)
  title4.alignment = { horizontal: 'center' }

  ws.addRow([]) // blank line

  // Header row
  const headerRow = ws.addRow([
    'S.No',
    'Faculty Name',
    'Designation',
    'Exp (Yrs)',
    'Semester',
    'Subject Code',
    'Subject Name',
    'Per Section',
    'Sections',
    'Theory (T)',
    'Lab (L)',
    'Total Periods',
  ])
  headerRow.height = 26
  headerRow.eachCell(cell => {
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } }
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
    cell.border = {
      top: { style: 'thin' },
      left: { style: 'thin' },
      bottom: { style: 'thin' },
      right: { style: 'thin' },
    }
  })

  const teachers = buildWorkload(data, data.semesters)
  let sno = 0

  for (const t of teachers) {
    if (t.subjects.length === 0) continue
    sno++
    const startRow = ws.lastRow!.number + 1

    for (const s of t.subjects) {
      for (const p of s.per) {
        const row = ws.addRow([
          sno,
          t.name,
          t.designation ?? '',
          t.experience != null ? `${t.experience} yrs` : '',
          `Sem ${s.semester}`,
          s.code,
          s.name,
          p.label ?? perLabel(p.t, p.l),
          p.sections.join(', '),
          p.t * p.sections.length,
          p.l * p.sections.length,
          p.t * p.sections.length + p.l * p.sections.length,
        ])
        row.height = 20
        row.eachCell((cell, colNumber) => {
          cell.font = { name: 'Calibri', size: 9.5 }
          cell.alignment = {
            vertical: 'middle',
            horizontal: [1, 4, 5, 6, 8, 9, 10, 11, 12].includes(colNumber) ? 'center' : 'left',
          }
          cell.border = {
            top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          }
        })
      }
    }

    const endRow = ws.lastRow!.number

    // Subtotal row for faculty
    const subtotal = ws.addRow([
      '',
      '',
      '',
      '',
      '',
      '',
      `Total for ${t.name}`,
      '',
      '',
      t.theory,
      t.lab,
      t.theory + t.lab,
    ])
    subtotal.height = 22
    subtotal.eachCell((cell, colNumber) => {
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF0F172A' } }
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } }
      cell.alignment = {
        vertical: 'middle',
        horizontal: colNumber >= 10 ? 'center' : colNumber === 7 ? 'right' : 'center',
      }
      cell.border = {
        top: { style: 'thin' },
        bottom: { style: 'medium' },
        left: { style: 'thin' },
        right: { style: 'thin' },
      }
    })
  }

  // Grand summary row
  const activeTeachers = teachers.filter(t => t.subjects.length > 0)
  const totalTheory = activeTeachers.reduce((n, t) => n + t.theory, 0)
  const totalLab = activeTeachers.reduce((n, t) => n + t.lab, 0)
  const grandTotal = totalTheory + totalLab

  ws.addRow([]) // blank
  const grandRow = ws.addRow([
    '',
    '',
    '',
    '',
    '',
    '',
    `GRAND TOTAL (${activeTeachers.length} Teachers)`,
    '',
    '',
    totalTheory,
    totalLab,
    grandTotal,
  ])
  grandRow.height = 26
  grandRow.eachCell((cell, colNumber) => {
    cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } }
    cell.alignment = {
      vertical: 'middle',
      horizontal: colNumber >= 10 ? 'center' : colNumber === 7 ? 'right' : 'center',
    }
    cell.border = {
      top: { style: 'medium' },
      bottom: { style: 'medium' },
      left: { style: 'thin' },
      right: { style: 'thin' },
    }
  })

  return wb
}
