import type { Assignment } from '../types.js'
import { exactPinMatch } from '../solver/teacherWeek.js'
import { Router } from 'express'
import { generateInBackground as generateTimetable, getGenerationStatus, resetGenerationStatus, GenerationBusyError } from '../solver/runner.js'
import {
  getAssignmentsForRun,
  getConflictsForRun,
  getLatestValidRun,
  getRun,
  getUnscheduledForRun,
  getSemesterReadinessStatus,
  listFaculty,
  listSectionSubjects,
  listSections,
  listPinnedSlots,
  listSubjects,
  listTeachingAssignments,
  getScheduleConfig,
  listLabs,
  getAllocationSettings,
  getAllLabsBySectionSubject,
  getAllLabsBySubject,
  updateRunAssignments,
  eraseSemesterTimetable,
  eraseGeneratedTimetables,
} from '../db/repo.js'
import { createPdf, renderClassTimetablesPdf } from '../export/classTimetablePdf.js'
import { createLandscapePdf, renderAllFacultyTimetablesPdf, renderFacultyTimetablePdf, renderLabTimetablesPdf, renderMasterTimetablePdf } from '../export/facultyMasterPdf.js'
import { requireAuth, requireRole } from '../auth/middleware.js'
import { compareNames } from '../utils/names.js'
import { isLabInstructor } from '../utils/designation.js'
import { ensureSemesterOfferings } from '../utils/semesterOfferings.js'
import { preflightScope, type PreflightScope } from '../solver/preflight.js'

export const timetableRouter = Router()

/**
 * HOD setting (Settings → Policy): may teachers look at other teachers' timetables and download class / lab sheets?
 * When it is off a teacher still SEES every class and lab timetable, but only their own under "Faculty", and can download
 * only their own PDF. The HOD is never limited.
 */
async function restricted(req: any): Promise<boolean> {
  if (req.auth?.role === 'HOD') return false
  return (await getAllocationSettings()).facultyCanSeeOtherTimetables === false
}
const OFF = { error: 'NOT_ALLOWED', message: 'The HOD has limited this to your own timetable.' }

// GET /api/timetable/visibility -> what the signed-in user may do (the screens hide the rest)
timetableRouter.get('/visibility', requireAuth, async (req, res, next) => {
  try { const r = await restricted(req); res.json({ canSeeOthers: !r, canDownloadSheets: !r }) } catch (err) { next(err) }
})

// GET /api/timetable/status -> is a generation running right now, and how did the last one end?
// The Generate and Timetable screens poll this, so leaving a page mid-run and coming back still shows "being generated"
// instead of an enabled Generate button (which would only earn a 409) or a stale grid.
timetableRouter.get('/status', (_req, res) => {
  res.json(getGenerationStatus())
})

// POST /api/timetable/reset-status -> cancel any stuck generation and unblock UI immediately
timetableRouter.post('/reset-status', requireAuth, (_req, res) => {
  if (!resetGenerationStatus()) return res.status(409).json({error:'BUSY', message:'Generation is still running.'})
  res.json({ ok: true, status: getGenerationStatus() })
})

// DELETE /api/timetable/semester/:semester -> delete generated timetable/assignments & PDF for that semester
timetableRouter.delete('/semester/:semester', requireAuth, async (req, res, next) => {
  try {
    const sem = String(req.params.semester ?? '').toUpperCase()
    const result = await eraseSemesterTimetable(sem)
    resetGenerationStatus()
    res.json({ ok: true, semester: sem, ...result })
  } catch (err) {
    next(err)
  }
})

// POST fallback for semester reset
timetableRouter.post('/semester/:semester/reset', requireAuth, async (req, res, next) => {
  try {
    const sem = String(req.params.semester ?? '').toUpperCase()
    const result = await eraseSemesterTimetable(sem)
    resetGenerationStatus()
    res.json({ ok: true, semester: sem, ...result })
  } catch (err) {
    next(err)
  }
})

// DELETE /api/timetable/reset-all -> delete all generated timetables and PDFs
timetableRouter.delete('/reset-all', requireAuth, async (_req, res, next) => {
  try {
    const deletedCount = await eraseGeneratedTimetables()
    resetGenerationStatus()
    res.json({ ok: true, deletedRuns: deletedCount })
  } catch (err) {
    next(err)
  }
})

// POST fallback for reset-all
timetableRouter.post('/reset-all', requireAuth, async (_req, res, next) => {
  try {
    const deletedCount = await eraseGeneratedTimetables()
    resetGenerationStatus()
    res.json({ ok: true, deletedRuns: deletedCount })
  } catch (err) {
    next(err)
  }
})

// GET /api/timetable/preflight?year=Year%203&semester=VI
// The fast, non-persisting check behind the Generate screen: the same validation the solver runs, but returned as data
// (conflicts + warnings) before a run is created. Without a scope it checks exactly the semesters /generate would solve
// (the ready ones), so the screen and the button can never disagree.
timetableRouter.get('/preflight', async (req, res, next) => {
  try {
    await ensureSemesterOfferings()
    const readiness = await getSemesterReadinessStatus()
    const year = typeof req.query.year === 'string' ? req.query.year : undefined
    const semester = typeof req.query.semester === 'string' ? req.query.semester : undefined
    let scopes: PreflightScope[]
    if (year !== undefined || semester !== undefined) {
      const target = readiness.find(r => r.year === year && r.semester === semester)
      if (!target) return res.status(400).json({ error: 'INVALID_SCOPE', message: `${year ?? '?'} Semester ${semester ?? '?'} is not a recognized (year, semester) context.` })
      scopes = [{ year: target.year, semester: target.semester }]
    } else {
      const eligible = readiness.filter(r => r.canGenerate)
      if (eligible.length === 0) {
        return res.json({
          ok: false,
          conflicts: [],
          warnings: [],
          stats: { sections: 0, offerings: 0, periods: 0, faculty: 0, labs: 0 },
          scope: [],
          message: 'No semester is ready for generation. Check the readiness dashboard.',
        })
      }
      scopes = eligible.map(r => ({ year: r.year, semester: r.semester }))
    }
    res.json(await preflightScope(scopes))
  } catch (err) {
    next(err)
  }
})

// Kicks off the full pipeline and persists the run.
// The backend is authoritative: readiness is re-checked here even if the
// frontend button was disabled. Forged POST /generate requests are rejected.
//
// An optional { year, semester } body scopes generation to exactly that
// semester (e.g. so Year 2 / Semester III can be generated on its own once
// it's genuinely ready, without every other semester in the department also
// needing to be configured). The client-supplied scope is only ever used to
// pick WHICH semester's readiness to check -- the readiness check itself,
// and the pipeline's own re-derivation of that semester's real data, remain
// fully server-side authoritative.
timetableRouter.post('/generate', async (req, res, next) => {
  try {
    // Fail fast while a run is in flight: no point re-running readiness/preflight just to answer 409.
    if (getGenerationStatus().running) return res.status(409).json({ error: 'BUSY', message: new GenerationBusyError().message })
    // Readiness must judge the real syllabus: fill non-elective offerings first, then check.
    await ensureSemesterOfferings()
    const readiness = await getSemesterReadinessStatus()
    const { year, semester } = req.body ?? {}

    if (year !== undefined || semester !== undefined) {
      const target = readiness.find(r => r.year === year && r.semester === semester)
      if (!target) {
        return res.status(400).json({ error: 'INVALID_SCOPE', message: `${year ?? '?'} Semester ${semester ?? '?'} is not a recognized (year, semester) context.` })
      }
      if (!target.canGenerate) {
        return res.status(422).json({
          error: 'READINESS_BLOCKED',
          message: `${target.year} Semester ${target.semester} is not ready for generation.`,
          blockedSemesters: [{ year: target.year, semester: target.semester, missingItems: target.missingItems }],
        })
      }
      const scope = { year: target.year, semester: target.semester }
      const preflight = await preflightScope([scope])
      if (!preflight.ok) {
        return res.status(422).json({
          error: 'PREFLIGHT_BLOCKED',
          message: `Generation blocked before it started: ${preflight.conflicts.length} structural problem${preflight.conflicts.length === 1 ? '' : 's'} found.`,
          conflicts: preflight.conflicts,
          warnings: preflight.warnings,
          scope: preflight.scope,
        })
      }
      return res.json(await generateTimetable(scope))
    }

    const eligible = readiness.filter(r => r.canGenerate)
    if (eligible.length === 0) {
      const blocked = readiness.map(r => ({
        year: r.year,
        semester: r.semester,
        missingItems: r.missingItems,
      }))
      return res.status(422).json({
        error: 'READINESS_BLOCKED',
        message: 'No semester is ready for generation. Check the readiness dashboard.',
        blockedSemesters: blocked,
      })
    }
    // Every ready semester in ONE run: teachers are shared across years, so they must be solved together.
    const scopes = eligible.map(r => ({ year: r.year, semester: r.semester }))
    const preflight = await preflightScope(scopes)
    if (!preflight.ok) {
      return res.status(422).json({
        error: 'PREFLIGHT_BLOCKED',
        message: `Generation blocked before it started: ${preflight.conflicts.length} structural problem${preflight.conflicts.length === 1 ? '' : 's'} found.`,
        conflicts: preflight.conflicts,
        warnings: preflight.warnings,
        scope: preflight.scope,
      })
    }
    res.json(await generateTimetable(scopes))
  } catch (err) {
    if (err instanceof GenerationBusyError) return res.status(409).json({ error: 'BUSY', message: err.message })
    next(err)
  }
})

// Regeneration is intentionally the same deterministic pipeline with a fresh run;
// it never changes the imported requirements.
timetableRouter.post('/regenerate', async (_req, res, next) => {
  try {
    if (getGenerationStatus().running) return res.status(409).json({ error: 'BUSY', message: new GenerationBusyError().message })
    await ensureSemesterOfferings()
    const eligible = (await getSemesterReadinessStatus()).filter(r => r.canGenerate)
    if (eligible.length === 0) return res.status(422).json({ error: 'READINESS_BLOCKED', message: 'No semester is ready for generation.' })
    const scopes = eligible.map(r => ({ year: r.year, semester: r.semester }))
    const preflight = await preflightScope(scopes)
    if (!preflight.ok) {
      return res.status(422).json({
        error: 'PREFLIGHT_BLOCKED',
        message: `Generation blocked before it started: ${preflight.conflicts.length} structural problem${preflight.conflicts.length === 1 ? '' : 's'} found.`,
        conflicts: preflight.conflicts,
        warnings: preflight.warnings,
        scope: preflight.scope,
      })
    }
    res.json(await generateTimetable(scopes))
  } catch (err) {
    if (err instanceof GenerationBusyError) return res.status(409).json({ error: 'BUSY', message: err.message })
    next(err)
  }
})

timetableRouter.get('/runs/:runId', async (req, res, next) => {
  try {
    const runId = Number(req.params.runId)
    const run = await getRun(runId)
    if (!run) return res.status(404).json({ error: 'Run not found' })
    const [assignments, conflicts, unscheduled] = await Promise.all([
      getAssignmentsForRun(runId),
      getConflictsForRun(runId),
      getUnscheduledForRun(runId),
    ])
    res.json({
      id: run.id,
      status: run.status,
      generatedAt: run.generated_at,
      warnings: JSON.parse(run.warnings),
      assignments,
      conflicts,
      unscheduled,
    })
  } catch (err) {
    next(err)
  }
})

// The one authoritative master schedule (Section 14): the latest run that
// passed validation. Class/Faculty/Lab views below are projections of it.
timetableRouter.get('/master', async (_req, res, next) => {
  try {
    const latest = await getLatestValidRun()
    if (!latest) {
      return res.json({
        runId: null,
        status: 'NONE',
        generatedAt: null,
        assignments: [],
        message: 'No validated timetable has been generated yet',
      })
    }
    res.json({
      runId: latest.id,
      status: latest.status,
      generatedAt: latest.generatedAt,
      assignments: await getAssignmentsForRun(latest.id),
    })
  } catch (err) {
    next(err)
  }
})

timetableRouter.get('/section/:sectionId', async (req, res, next) => {
  try {
    const latest = await getLatestValidRun()
    if (!latest) return res.json({ runId: null, sectionId: req.params.sectionId, assignments: [] })
    const assignments = (await getAssignmentsForRun(latest.id)).filter(a => a.sectionId === req.params.sectionId)
    res.json({ runId: latest.id, sectionId: req.params.sectionId, assignments })
  } catch (err) {
    next(err)
  }
})

timetableRouter.get('/faculty/:facultyId', requireAuth, async (req, res, next) => {
  try {
    if (req.auth!.facultyId !== req.params.facultyId && await restricted(req)) return res.status(403).json(OFF)
    const latest = await getLatestValidRun()
    if (!latest) return res.json({ runId: null, facultyId: req.params.facultyId, assignments: [] })
    const [allAssignments, labs, allFaculty] = await Promise.all([getAssignmentsForRun(latest.id), listLabs(), listFaculty()])
    const targetFac = allFaculty.find(f => f.id === req.params.facultyId)
    const isLI = targetFac ? isLabInstructor(targetFac.designation) : false
    const myLabIds = isLI ? new Set(labs.filter(l => (l.labIncharges ?? []).includes(req.params.facultyId)).map(l => l.id)) : new Set<string>()
    const assignments = allAssignments.filter(a =>
      a.facultyId === req.params.facultyId ||
      a.partnerFacultyId === req.params.facultyId ||
      (isLI && a.blockType === 'LAB' && a.labId && myLabIds.has(a.labId))
    )
    res.json({ runId: latest.id, facultyId: req.params.facultyId, assignments })
  } catch (err) {
    next(err)
  }
})

timetableRouter.get('/lab/:labId', async (req, res, next) => {
  try {
    const latest = await getLatestValidRun()
    if (!latest) return res.json({ runId: null, labId: req.params.labId, assignments: [] })
    const assignments = (await getAssignmentsForRun(latest.id)).filter(a => a.labId === req.params.labId)
    res.json({ runId: latest.id, labId: req.params.labId, assignments })
  } catch (err) {
    next(err)
  }
})

timetableRouter.get('/conflicts/:runId', async (req, res, next) => {
  try {
    const runId = Number(req.params.runId)
    const [conflicts, unscheduled] = await Promise.all([getConflictsForRun(runId), getUnscheduledForRun(runId)])
    res.json({ runId, conflicts, unscheduled })
  } catch (err) {
    next(err)
  }
})

const SEMESTERS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII']

// GET /api/timetable/export?semester=VII   (or semester=all)
// The generated class timetables as PDF sheets in the department's printed format, one page per section.
// GET /api/timetable/export/faculty/:facultyId - one teacher's weekly timetable (a teacher may only download their own)
timetableRouter.get('/export/faculty/:facultyId', requireAuth, async (req, res, next) => {
  try {
    const id = String(req.params.facultyId)
    if (req.auth!.role !== 'HOD' && req.auth!.facultyId !== id) return res.status(403).json({ error: 'FORBIDDEN', message: 'You can only download your own timetable.' })
    const run = await getLatestValidRun()
    if (!run) return res.status(404).json({ error: 'NO_TIMETABLE', message: 'No timetable has been generated yet.' })
    const [sections, subjects, sectionSubjects, teachingAssignments, faculty, config, assignments, labs] = await Promise.all([
      listSections(), listSubjects(), listSectionSubjects(), listTeachingAssignments(), listFaculty(), getScheduleConfig(), getAssignmentsForRun(run.id), listLabs(),
    ])
    const f = faculty.find(x => x.id === id)
    if (!f) return res.status(404).json({ error: 'NOT_FOUND', message: 'Teacher not found.' })
    const doc = createLandscapePdf(`Timetable ${f.name}`)
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename="Timetable-${f.id}.pdf"`)
    doc.pipe(res)
    renderFacultyTimetablePdf({ facultyId: id, sections, subjects, sectionSubjects, teachingAssignments, faculty, assignments, config, labs }, doc)
    doc.end()
  } catch (err) { next(err) }
})

// POST /api/timetable/generate-labs - allocates conflict-free physical lab rooms for a semester or all semesters
timetableRouter.post('/generate-labs', async (req, res, next) => {
  try {
    const { semester } = req.body ?? {}
    const run = await getLatestValidRun()
    if (!run) {
      return res.status(404).json({ error: 'NO_TIMETABLE', message: 'Please generate the Class Timetable first before assigning physical lab rooms.' })
    }

    const [sections, subjects, sectionSubjects, teachingAssignments, faculty, config, storedAssignments, labs, labsBySecSub, labsBySub] = await Promise.all([
      listSections(), listSubjects(), listSectionSubjects(), listTeachingAssignments(), listFaculty(), getScheduleConfig(), getAssignmentsForRun(run.id), listLabs(),
      getAllLabsBySectionSubject(), getAllLabsBySubject(),
    ])

    const assignments = storedAssignments.map(a => ({...a}))
    const roomPins = (await listPinnedSlots()).filter(pin => pin.labId && pin.blockType === 'LAB')
    const pinnedRows = new Set<Assignment>()
    for (const pin of roomPins) {
      const inRun = assignments.some(a => a.sectionId === pin.sectionId)
      if (!inRun) continue
      const row = assignments.find(a => exactPinMatch(pin,a))
      if (!row) return res.status(422).json({ error: 'PIN_MISMATCH', message: 'Generate the class timetable with department pin ' + pin.id + ' before assigning rooms.' })
      pinnedRows.add(row)
    }
    const targetSections = semester ? sections.filter(s => s.semester === semester) : sections
    const targetSectionIds = new Set(targetSections.map(s => s.id))

    // Track occupied physical lab rooms per "day:period" across assignments of OTHER sections
    const occupied = new Map<string, Set<string>>()
    for (const a of assignments) {
      if (a.labId && !a.labId.startsWith('LAB-') && (!targetSectionIds.has(a.sectionId) || pinnedRows.has(a))) {
        for (let p = a.startPeriod; p <= a.endPeriod; p++) {
          const k = `${a.day}:${p}`
          const s = occupied.get(k) ?? new Set()
          s.add(a.labId)
          occupied.set(k, s)
        }
      }
    }

    let assignedCount = 0
    const usedRooms = new Set<string>()

    for (const a of assignments) {
      if (a.blockType !== 'LAB' || !targetSectionIds.has(a.sectionId)) continue
      if (pinnedRows.has(a)) { assignedCount++; usedRooms.add(a.labId!); continue }

      const periods: number[] = []
      for (let p = a.startPeriod; p <= a.endPeriod; p++) periods.push(p)

      const secSubKey = `${a.sectionId}::${a.subjectId ?? a.courseId}`
      const preferred = labsBySecSub.get(secSubKey) ?? labsBySub.get(a.subjectId ?? a.courseId ?? '') ?? []

      let chosen: string | null = null

      // Check current labId if already a valid physical room and free
      if (a.labId && !a.labId.startsWith('LAB-') && labs.some(l => l.id === a.labId || l.name === a.labId)) {
        const id = labs.find(l => l.id === a.labId || l.name === a.labId)!.id
        const free = periods.every(p => !(occupied.get(`${a.day}:${p}`)?.has(id)))
        if (free) chosen = id
      }

      // Check preferred mapped rooms
      if (!chosen) {
        for (const r of preferred) {
          const labObj = labs.find(l => l.id === r || l.name === r)
          const labId = labObj?.id ?? r
          const free = periods.every(p => !(occupied.get(`${a.day}:${p}`)?.has(labId)))
          if (free) { chosen = labId; break }
        }
      }

      // Check any available room from department labs
      if (!chosen) {
        for (const l of labs) {
          const free = periods.every(p => !(occupied.get(`${a.day}:${p}`)?.has(l.id)))
          if (free) { chosen = l.id; break }
        }
      }

      if (!chosen) return res.status(422).json({ error: 'LAB_CONFLICT', message: 'No room is free for ' + a.sectionId + ' on ' + a.day + ' P' + a.startPeriod + '?P' + a.endPeriod + '.' })

      if (chosen) {
        a.labId = chosen
        assignedCount++
        usedRooms.add(chosen)
        for (const p of periods) {
          const k = `${a.day}:${p}`
          const s = occupied.get(k) ?? new Set()
          s.add(chosen)
          occupied.set(k, s)
        }
      }
    }

    await updateRunAssignments(run.id, assignments)

    res.json({
      ok: true,
      status: 'GREEN',
      semester: semester ?? 'ALL',
      labRoomsAssigned: assignedCount,
      roomsUsed: [...usedRooms],
      message: `Allocated physical lab rooms (${[...usedRooms].join(', ')}) for ${semester ? `Semester ${semester}` : 'all semesters'}.`,
    })
  } catch (err) {
    next(err)
  }
})

// GET /api/timetable/export/labs?lab=CC15|all&semester=IV|all - the lab-room timetables (one page per room)
timetableRouter.get('/export/labs', requireAuth, async (req, res, next) => {
  try {
    if (await restricted(req)) return res.status(403).json(OFF)
    const wanted = String(req.query.lab ?? 'all')
    const sem = req.query.semester ? String(req.query.semester).toUpperCase() : null
    const run = await getLatestValidRun()
    if (!run) return res.status(404).json({ error: 'NO_TIMETABLE', message: 'No timetable has been generated yet.' })
    const [sections, subjects, sectionSubjects, teachingAssignments, faculty, config, assignments, labs] = await Promise.all([
      listSections(), listSubjects(), listSectionSubjects(), listTeachingAssignments(), listFaculty(), getScheduleConfig(), getAssignmentsForRun(run.id), listLabs(),
    ])
    const inSem = sem && sem !== 'ALL' ? new Set(sections.filter(s => s.semester === sem).map(s => s.id)) : null
    const effectiveAssignments = inSem ? assignments.filter(a => inSem.has(a.sectionId)) : assignments
    const used = new Set(effectiveAssignments.map(a => a.labId).filter(Boolean))
    const picked = wanted === 'all' ? labs.filter(l => used.has(l.id)) : labs.filter(l => l.id === wanted)
    if (picked.length === 0) return res.status(wanted === 'all' ? 404 : 400).json({ error: 'NO_LABS', message: wanted === 'all' ? `No lab room is used in ${sem ? `Semester ${sem}` : 'the current timetable'}.` : 'Unknown lab room.' })
    const doc = createLandscapePdf('Lab Timetables')
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename="Lab-Timetable-${sem ? `Sem-${sem}-` : ''}${wanted === 'all' ? 'All-Labs' : wanted}.pdf"`)
    doc.pipe(res)
    renderLabTimetablesPdf({ labs: picked, sections, subjects, sectionSubjects, teachingAssignments, faculty, assignments: effectiveAssignments, config }, doc)
    doc.end()
  } catch (err) { next(err) }
})

// GET /api/timetable/export/faculty-all?semester=III|all - HOD only: every teacher's timetable in one file
timetableRouter.get('/export/faculty-all', requireAuth, requireRole('HOD'), async (req, res, next) => {
  try {
    const wanted = String(req.query.semester ?? 'all').toUpperCase()
    const run = await getLatestValidRun()
    if (!run) return res.status(404).json({ error: 'NO_TIMETABLE', message: 'No timetable has been generated yet.' })
    const [sections, subjects, sectionSubjects, teachingAssignments, faculty, config, assignments, labs] = await Promise.all([
      listSections(), listSubjects(), listSectionSubjects(), listTeachingAssignments(), listFaculty(), getScheduleConfig(), getAssignmentsForRun(run.id), listLabs(),
    ])
    const inSem = new Set(sections.filter(s => wanted === 'ALL' || s.semester === wanted).map(s => s.id))
    const semAssignments = assignments.filter(a => inSem.has(a.sectionId))
    const semLabs = new Set(semAssignments.filter(a => a.blockType === 'LAB' && a.labId).map(a => a.labId))
    const labStaffIds = labs.filter(l => semLabs.has(l.id)).flatMap(l => l.labIncharges ?? []).filter(id => {
      const f = faculty.find(x => x.id === id)
      return f && isLabInstructor(f.designation)
    })
    const ids = ([...new Set([
      ...semAssignments.map(a => a.facultyId),
      ...semAssignments.map(a => a.partnerFacultyId).filter(Boolean),
      ...labStaffIds,
    ])] as string[])
      .filter((id): id is string => Boolean(id) && faculty.some(f => f.id === id))
      .sort((a, b) => compareNames(faculty.find(f => f.id === a)!.name, faculty.find(f => f.id === b)!.name))
    if (ids.length === 0) return res.status(400).json({ error: 'NO_TEACHERS', message: `No teacher has classes in ${wanted === 'ALL' ? 'the current timetable' : 'Semester ' + wanted}.` })
    const doc = createLandscapePdf('Teacher Timetables')
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename="Teacher-Timetables-${wanted === 'ALL' ? 'All' : 'Sem-' + wanted}.pdf"`)
    doc.pipe(res)
    renderAllFacultyTimetablesPdf({ facultyIds: ids, sections, subjects, sectionSubjects, teachingAssignments, faculty, assignments, config, labs }, doc)
    doc.end()
  } catch (err) { next(err) }
})

// GET /api/timetable/export/master?semester=VII|all - HOD only: the department's master timetable
timetableRouter.get('/export/master', requireAuth, requireRole('HOD'), async (req, res, next) => {
  try {
    const wanted = String(req.query.semester ?? 'all').toUpperCase()
    const run = await getLatestValidRun()
    if (!run) return res.status(404).json({ error: 'NO_TIMETABLE', message: 'No timetable has been generated yet.' })
    const [sections, subjects, sectionSubjects, teachingAssignments, faculty, config, assignments] = await Promise.all([
      listSections(), listSubjects(), listSectionSubjects(), listTeachingAssignments(), listFaculty(), getScheduleConfig(), getAssignmentsForRun(run.id),
    ])
    const inRun = new Set(assignments.map(a => a.sectionId))
    const available = SEMESTERS.filter(sem => sections.some(sec => sec.semester === sem && sec.active !== false && inRun.has(sec.id)))
    const picked = wanted === 'ALL' ? available : available.filter(x => x === wanted)
    if (picked.length === 0) return res.status(400).json({ error: 'INVALID_SEMESTER', message: `Choose a semester (${available.join(', ') || 'none generated yet'}) or "all".` })
    const doc = createLandscapePdf('Master Timetable')
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename="Master-Timetable-${wanted === 'ALL' ? 'All-Semesters' : 'Sem-' + wanted}.pdf"`)
    doc.pipe(res)
    renderMasterTimetablePdf({ semesters: picked, runId: run.id, generatedAt: run.generatedAt, sections, subjects, sectionSubjects, teachingAssignments, faculty, assignments, config }, doc)
    doc.end()
  } catch (err) { next(err) }
})

timetableRouter.get('/export', requireAuth, async (req, res, next) => {
  try {
    if (await restricted(req)) return res.status(403).json(OFF)
    const wanted = String(req.query.semester ?? '').toUpperCase()
    const run = await getLatestValidRun()
    if (!run) return res.status(404).json({ error: 'NO_TIMETABLE', message: 'No timetable has been generated yet.' })
    const [sections, subjects, sectionSubjects, teachingAssignments, faculty, config, assignments] = await Promise.all([
      listSections(), listSubjects(), listSectionSubjects(), listTeachingAssignments(), listFaculty(), getScheduleConfig(), getAssignmentsForRun(run.id),
    ])
    const inRun = new Set(assignments.map(a => a.sectionId))
    const available = SEMESTERS.filter(sem => sections.some(sec => sec.semester === sem && sec.active !== false && inRun.has(sec.id)))
    const picked = wanted === 'ALL' ? available : SEMESTERS.includes(wanted) ? [wanted] : []
    if (picked.length === 0) return res.status(400).json({ error: 'INVALID_SEMESTER', message: `Choose a semester (${available.join(', ') || 'none generated yet'}) or "all".` })
    if (picked.some(sem => !available.includes(sem))) return res.status(404).json({ error: 'NOT_IN_RUN', message: `Semester ${wanted} is not part of the latest timetable (${available.join(', ')} are). Generate again first.` })

    const doc = createPdf()
    const name = wanted === 'ALL' ? 'All-Semesters' : `Sem-${wanted}`
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename="Class-Timetables-${name}.pdf"`)
    doc.pipe(res)
    picked.forEach((sem, i) => {
      if (i > 0) doc.addPage()
      renderClassTimetablesPdf({
        semester: sem,
        sections: sections.filter(sec => sec.semester === sem && sec.active !== false && inRun.has(sec.id)),
        subjects, sectionSubjects, teachingAssignments, faculty, assignments, config,
      }, doc)
    })
    doc.end()
  } catch (err) {
    next(err)
  }
})
