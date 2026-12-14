/**
 * HOD: teachers' subject choices of the current cycle with their past two semesters' results, as an Excel sheet.
 * GET /api/hod/allocation/export.xlsx?semester=III|V|VII|all  (default: the whole cycle)
 */
import { Router } from 'express'
import { getCurrentAcademicCycle, getCurrentAcademicYear, getFacultyPreferences, listFaculty, listFacultyResults, listSubjectPairs, listSubjects } from '../db/repo.js'
import { requireAuth, requireRole } from '../auth/middleware.js'
import { semestersForCycle } from '../utils/academicCycle.js'
import { buildAllocationWorkbook } from '../export/allocationXlsx.js'

export const allocationExportRouter = Router()

allocationExportRouter.get('/hod/allocation/export.xlsx', requireAuth, requireRole('HOD'), async (req, res, next) => {
  try {
    const [faculty, subjects, preferences, results, cycle, academicYear, subjectPairs] = await Promise.all([
      listFaculty(), listSubjects(), getFacultyPreferences(), listFacultyResults(), getCurrentAcademicCycle(), getCurrentAcademicYear(), listSubjectPairs(),
    ])
    const raw = String(req.query.semester ?? 'all').trim().toUpperCase()
    const allowed = semestersForCycle(cycle) as string[]
    if (raw !== 'ALL' && !allowed.includes(raw)) {
      return res.status(400).json({ error: 'INVALID_SEMESTER', message: `Semester must be one of ${allowed.join(', ')} or all.` })
    }
    const semester = raw === 'ALL' ? null : raw
    const wb = await buildAllocationWorkbook({ faculty, subjects, preferences, results, cycle, academicYear, semester, subjectPairs })
    const buf = Buffer.from(await wb.xlsx.writeBuffer())
    const name = `Teacher-Preferences-${cycle === 'BOTH' ? 'All' : cycle === 'ODD' ? 'Odd' : 'Even'}-${academicYear}${semester ? `-Sem-${semester}` : ''}.xlsx`
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`)
    res.setHeader('Content-Length', String(buf.length))
    res.end(buf)
  } catch (err) { next(err) }
})
