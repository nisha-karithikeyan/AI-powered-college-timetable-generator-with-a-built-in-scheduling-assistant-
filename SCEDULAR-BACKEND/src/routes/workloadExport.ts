/**
 * Faculty workload sheet (HOD): includes all active semesters of the current cycle at once (not sem by sem).
 */
import { Router } from 'express'
import { getCurrentAcademicCycle, listFaculty, listLabPairs, listSectionSubjects, listSections, listSubjectPairs, listSubjects, listTeachingAssignments } from '../db/repo.js'
import { requireAuth, requireRole } from '../auth/middleware.js'
import { semestersForCycle } from '../utils/academicCycle.js'
import { createPdf } from '../export/classTimetablePdf.js'
import { renderWorkloadPdf, workloadStatus } from '../export/workloadPdf.js'
import { buildWorkloadWorkbook } from '../export/workloadXlsx.js'

export const workloadExportRouter = Router()

async function load() {
  const [sections, subjects, sectionSubjects, teachingAssignments, faculty, cycle, subjectPairs, labPairs] = await Promise.all([
    listSections(), listSubjects(), listSectionSubjects(), listTeachingAssignments(), listFaculty(), getCurrentAcademicCycle(), listSubjectPairs(), listLabPairs(),
  ])
  const data = { sections, subjects, sectionSubjects, teachingAssignments, faculty, subjectPairs, labPairs }
  const cycleSemesters = semestersForCycle(cycle) as string[]
  const status = workloadStatus(data, cycleSemesters)
  return { data, cycle, status, cycleSemesters }
}

// GET /api/hod/workload/status -> { cycle, semesters: [{ semester, year, sections, offerings, open, complete }], included, ready }
workloadExportRouter.get('/hod/workload/status', requireAuth, requireRole('HOD'), async (_req, res, next) => {
  try {
    const { data, cycle, status } = await load()
    // Always include all active semesters of the cycle at once
    const allSems = status.map(s => s.semester)
    res.json({ cycle, semesters: status, included: allSems, ready: data.teachingAssignments.length > 0 })
  } catch (err) { next(err) }
})

// GET /api/hod/workload/export -> PDF covering all semesters of the current cycle at once
workloadExportRouter.get('/hod/workload/export', requireAuth, requireRole('HOD'), async (_req, res, next) => {
  try {
    const { data, cycle, status } = await load()
    const allSems = status.map(s => s.semester)
    if (data.teachingAssignments.length === 0) {
      return res.status(409).json({ error: 'WORKLOAD_NOT_READY', message: 'No teaching assignments have been made yet.' })
    }
    const doc = createPdf('portrait', 'Faculty Workload')
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename="Faculty-Workload-${cycle}-All-Semesters.pdf"`)
    doc.pipe(res)
    renderWorkloadPdf({ ...data, cycle, status }, doc)
    doc.end()
  } catch (err) { next(err) }
})

// GET /api/hod/workload/export.xlsx -> Excel workbook covering all semesters of the current cycle at once
workloadExportRouter.get('/hod/workload/export.xlsx', requireAuth, requireRole('HOD'), async (_req, res, next) => {
  try {
    const { data, cycle, status } = await load()
    const allSems = status.map(s => s.semester)
    if (data.teachingAssignments.length === 0) {
      return res.status(409).json({ error: 'WORKLOAD_NOT_READY', message: 'No teaching assignments have been made yet.' })
    }
    const wb = await buildWorkloadWorkbook({ ...data, cycle, semesters: allSems })
    const buf = Buffer.from(await wb.xlsx.writeBuffer())
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.setHeader('Content-Disposition', `attachment; filename="Faculty-Workload-${cycle}-All-Semesters.xlsx"`)
    res.setHeader('Content-Length', String(buf.length))
    res.end(buf)
  } catch (err) { next(err) }
})
