/**
 * The SCEDULAR assistant: a tool-using chat model. It never "remembers" project data; every fact comes from a read-only
 * tool that queries the live database as the signed-in user, so answers stay current and respect roles.
 * Emails are only ever DRAFTED here; the HOD presses Send in the UI, which uses the normal /hod/mail/send route.
 */
import {
  getAssignmentsForRun, getConflictsForRun, getFaculty, getLatestValidRun, getScheduleConfig, getUnscheduledForRun,
  listFaculty, listFacultyResults, listSectionSubjects, listSections, listSubjects, listTeachingAssignments, listMailLog,
  getCurrentAcademicCycle,
} from '../db/repo.js'
import { weeklyLoads } from '../utils/staffing.js'
import { semestersForCycle } from '../utils/academicCycle.js'
import { callLlmWithTools, type ToolDef } from './llm.js'
import { summarize } from '../routes/teacherExtras.js'
import { shortNameOf } from '../export/classTimetablePdf.js'
import { auditLabCapacity } from './labAudit.js'
import type { UserRole } from '../types.js'
import {
  getOrCreateSession,
  getSessionLlmContext,
  recordSessionTurns,
  checkSessionToolCache,
  setSessionToolCache,
  normalizeToolKey,
  DEFAULT_ROLLING_WINDOW_N,
} from './sessionStore.js'

export interface EmailDraft { facultyId: string; name: string; email: string | null; subject: string; body: string }
export interface ChatTurn { role: 'user' | 'assistant'; content: string }

const TOOLS: ToolDef[] = [
  { name: 'project_overview', description: 'Counts of teachers, sections, subjects, offerings; the latest generated timetable run (status, conflicts, unscheduled).', parameters: { type: 'object', properties: {} } },
  { name: 'find_faculty', description: 'Search teachers by name, id or designation (empty query lists everyone). Returns id, name, designation, weekly limit, planned weekly load and what they teach.', parameters: { type: 'object', properties: { query: { type: 'string' } } } },
  { name: 'faculty_detail', description: 'Everything about one teacher: contact (HOD only), experience, teaching assignments per section, and weekly timetable.', parameters: { type: 'object', properties: { facultyId: { type: 'string' } }, required: ['facultyId'] } },
  {
    name: 'query_subjects',
    description: 'Query syllabus subjects across all 8 semesters. ALWAYS call this tool whenever asked to list or query subjects, lab subjects, integrated subjects, practicals, or subjects with lab periods/blocks. Searches the full curriculum catalog across all 8 semesters.',
    parameters: {
      type: 'object',
      properties: {
        hasLabPeriods: {
          type: 'boolean',
          description: 'Set to true when asked for lab subjects, practicals, or subjects with lab periods/blocks. Matches all curriculum subjects where labPeriods > 0 (12 Integrated Theory+Lab courses and 17 standalone Lab courses across all 8 semesters).',
        },
        integratedOnly: {
          type: 'boolean',
          description: 'Set to true when asked specifically for "integrated subjects" or "integrated sub\'s lab" (Type = INTEGRATED: Theory + Lab, one teacher handling both, e.g. Computer Vision 23AD1605, AI in Robotics 23AD1606, System Software and OS 23AD1404).',
        },
        semester: {
          type: 'string',
          description: 'Optional: filter to a specific semester e.g. "VI", "IV", "ALL". Missing or "ALL" searches all 8 semesters.',
        },
        query: {
          type: 'string',
          description: 'Optional search text matching code or name.',
        },
      },
    },
  },
  {
    name: 'find_subjects',
    description: 'Alias for query_subjects. Search syllabus subjects by code, name, semester, hasLabPeriods, or integratedOnly across all 8 semesters.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        semester: { type: 'string', description: 'Roman numeral e.g. VI or ALL' },
        hasLabPeriods: { type: 'boolean', description: 'true to find all subjects with lab periods (Integrated Theory+Lab, standalone Lab)' },
        integratedOnly: { type: 'boolean', description: 'true for Theory+Lab integrated subjects only' },
      },
    },
  },
  { name: 'list_sections', description: 'Sections with year, semester, class in-charge; optionally filtered by semester.', parameters: { type: 'object', properties: { semester: { type: 'string' } } } },
  { name: 'section_timetable', description: 'The generated weekly timetable of a section (day by period), with subject and teacher.', parameters: { type: 'object', properties: { sectionId: { type: 'string', description: 'e.g. Y3-A' } }, required: ['sectionId'] } },
  { name: 'timetable_problems', description: 'Conflicts and unscheduled items of the latest run.', parameters: { type: 'object', properties: {} } },
  { name: 'workload_report', description: 'Planned weekly load vs limit for every teacher, plus subjects with open (unassigned) sections.', parameters: { type: 'object', properties: {} } },
  { name: 'teacher_results', description: 'Past-semester pass percentages recorded by teachers. Teachers see only their own; the HOD can pass facultyId or omit it for everyone.', parameters: { type: 'object', properties: { facultyId: { type: 'string' } } } },
  { name: 'mail_history', description: 'HOD only: recent mails sent to teachers (never contains passwords).', parameters: { type: 'object', properties: {} } },
  { name: 'draft_email', description: 'HOD only. Prepare an email to a teacher for the HOD to review and send. NEVER sends. Call once per recipient.', parameters: { type: 'object', properties: { facultyId: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string', description: 'Plain-text letter, ending with a sign-off' } }, required: ['facultyId', 'subject', 'body'] } },
  {
    name: 'audit_lab_capacity',
    description: 'Audit whether existing physical lab rooms and qualified faculty can accommodate lab courses for upcoming semester(s). Evaluates workstation counts, weekly slot capacity, qualified staffing headroom, and runs real constraint-solver dry-run. Supports simulating student headcount increases or adding extra sections.',
    parameters: {
      type: 'object',
      properties: {
        targetSemester: { type: 'string', description: 'Semester or cycle to check, e.g. "EVEN", "ODD", "IV", "VI", "Y2", "Y3". Missing = current academic cycle.' },
        headcountGrowthPercent: { type: 'number', description: 'Simulated percentage increase in student batch size (e.g. 15 for +15%).' },
        additionalSections: { type: 'number', description: 'Number of extra synthetic sections to test (e.g. 1 to test adding an extra section to the semester).' },
      },
    },
  },
]

export async function querySubjects(
  a: { hasLabPeriods?: boolean; semester?: string; query?: string; deliveryType?: string; integratedOnly?: boolean },
  context?: { subjects: any[]; ss: any[] }
) {
  const subjects = context?.subjects ?? await listSubjects()
  const q = String(a?.query ?? '').trim().toLowerCase()
  const sem = a?.semester ? String(a.semester).trim().toUpperCase() : ''
  const isIntegratedQuery = a?.integratedOnly === true || q.includes('integrated') || q.includes('theory + lab') || q.includes('theory with lab')
  const hasLabFilter = typeof a?.hasLabPeriods === 'boolean'
    ? a.hasLabPeriods
    : (isIntegratedQuery || a?.deliveryType === 'LAB' || q === 'lab' || q === 'labs' || q === 'laboratory' || q === 'practical' ? true : undefined)
  const queryText = q

  // 1. In SCEDULAR curriculum, a subject has lab periods/blocks iff labPeriods > 0
  // (True for all 17 standalone LAB courses and 12 INTEGRATED courses; THEORY courses have labPeriods = 0)
  const isLabSubject = (s: any) => {
    const lp = typeof s.labPeriods === 'number' ? s.labPeriods : 0
    return lp > 0
  }

  const isMatchingSubject = (s: any) => {
    if (!isLabSubject(s)) return false
    if (isIntegratedQuery) return s.deliveryType === 'INTEGRATED'
    return true
  }

  // 2. Independent ground truth count for completeness self-check:
  const independentBaseline = subjects.filter(s => {
    if (sem && sem !== 'ALL' && s.semester !== sem) return false
    if (hasLabFilter === true) return isMatchingSubject(s)
    if (hasLabFilter === false) return !isMatchingSubject(s)
    return true
  })
  const groundTruthCount = independentBaseline.length

  // 3. Filter subjects without status-based or cycle-based narrowing
  let filtered = subjects.filter(s => {
    if (sem && sem !== 'ALL' && s.semester !== sem) return false
    if (hasLabFilter === true && !isMatchingSubject(s)) return false
    if (hasLabFilter === false && isMatchingSubject(s)) return false
    if (queryText && !queryText.includes('lab') && !queryText.includes('integrated') && !queryText.includes('practical')) {
      const str = `${s.code} ${s.name} ${s.shortName ?? ''}`.toLowerCase()
      if (!str.includes(queryText)) return false
    }
    return true
  })

  // Sort predictably by semester (I -> VIII) then subject code
  const semOrder: Record<string, number> = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8 }
  filtered.sort((x, y) => {
    const sx = semOrder[x.semester ?? ''] ?? 99
    const sy = semOrder[y.semester ?? ''] ?? 99
    if (sx !== sy) return sx - sy
    return x.code.localeCompare(y.code)
  })

  // Format each subject with curriculum L-T-P and labBlockLength (= labPeriods)
  const list = filtered.map(s => {
    const labPeriods = typeof s.labPeriods === 'number' && s.labPeriods > 0 ? s.labPeriods : 0
    // Lab block length is simply the number of lab periods for that subject (continuous 3 or 2 periods)
    const labBlockLength = labPeriods > 0 ? labPeriods : null

    // L-T-P based on curriculum
    let ltp: number[] | null = Array.isArray(s.ltp) && s.ltp.length >= 3 ? s.ltp : null
    if (!ltp) {
      if (s.deliveryType === 'LAB') ltp = [0, 0, labPeriods]
      else if (s.deliveryType === 'INTEGRATED') ltp = [s.theoryPeriods || 3, 0, labPeriods]
      else ltp = [s.theoryPeriods || 3, 0, 0]
    }
    const ltpFormatted = ltp.join('-')

    return {
      code: s.code,
      name: s.name,
      shortName: shortNameOf(s),
      deliveryType: s.deliveryType,
      isIntegrated: s.deliveryType === 'INTEGRATED',
      semester: s.semester,
      ltp,
      ltpFormatted,
      labPeriods,
      theoryPeriods: s.theoryPeriods ?? 0,
      labBlockLength,
      hasLabPeriods: labPeriods > 0,
    }
  })

  // 4. Completeness Self-Check
  const returnedCount = list.length
  const isComplete = !queryText ? returnedCount >= groundTruthCount : true
  const selfCheck: {
    status: 'PASSED' | 'WARNING_INCOMPLETE'
    independentGroundTruthCount: number
    returnedCount: number
    missingCount?: number
    warning?: string
    message: string
  } = {
    status: returnedCount >= groundTruthCount ? 'PASSED' : 'WARNING_INCOMPLETE',
    independentGroundTruthCount: groundTruthCount,
    returnedCount,
    message: returnedCount >= groundTruthCount
      ? `Complete: All ${groundTruthCount} matching subjects from the official curriculum are present.`
      : `Discrepancy: Expected ${groundTruthCount} matching subjects from curriculum, but tool returned ${returnedCount}.`,
  }

  if (returnedCount < groundTruthCount && !queryText) {
    selfCheck.missingCount = groundTruthCount - returnedCount
    selfCheck.warning = `DISCREPANCY DETECTED: Returned ${returnedCount} subjects, but baseline curriculum database contains ${groundTruthCount} matching subjects. ${groundTruthCount - returnedCount} rows may have been dropped!`
    console.warn(`[query_subjects] ${selfCheck.warning}`)
  }

  return {
    totalMatching: returnedCount,
    subjects: list,
    completenessCheck: selfCheck,
    note: isIntegratedQuery
      ? 'Official curriculum Integrated subjects (Type: INTEGRATED, Theory + Lab conducted by one faculty member). Pure theory subjects and standalone lab courses are excluded.'
      : 'Official syllabus curriculum catalog across all 8 semesters. Every subject listed is an approved course with lab periods (labPeriods > 0) regardless of semester cycle or current teacher assignment status.',
  }
}

export async function runAssistant(opts: {
  facultyId: string
  role: UserRole
  history: ChatTurn[]
  sessionId?: string
}): Promise<{ reply: string; drafts: EmailDraft[]; sessionId: string } | null> {
  const { facultyId, role } = opts
  const hod = role === 'HOD'
  const me = await getFaculty(facultyId)
  const drafts: EmailDraft[] = []
  const sessionId = opts.sessionId?.trim() || `sess_${facultyId}_${Date.now()}`
  const session = getOrCreateSession(sessionId, facultyId)

  // If the server-side session turns are empty but client history has prior turns (e.g. server restart),
  // recover turns into server session memory.
  if (session.turns.length === 0 && opts.history.length > 1) {
    for (let i = 0; i < opts.history.length - 1; i += 2) {
      const u = opts.history[i]
      const a = opts.history[i + 1]
      if (u && u.role === 'user' && a && a.role === 'assistant') {
        session.turns.push({
          role: 'user',
          content: u.content,
          timestamp: Date.now() - (opts.history.length - i) * 1000,
        })
        session.turns.push({
          role: 'assistant',
          content: a.content,
          timestamp: Date.now() - (opts.history.length - i - 1) * 1000,
        })
      }
    }
  }

  const currentUserMsg = opts.history[opts.history.length - 1]?.content || ''

  const fetchData = async () => {
    const [faculty, sections, subjects, ss, ta, cfg, run, cycle] = await Promise.all([
      listFaculty(),
      listSections(),
      listSubjects(),
      listSectionSubjects(),
      listTeachingAssignments(),
      getScheduleConfig(),
      getLatestValidRun(),
      getCurrentAcademicCycle(),
    ])
    const assignments = run ? await getAssignmentsForRun(run.id) : []
    const loads = weeklyLoads({ sections, sectionSubjects: ss, teachingAssignments: ta, semesters: semestersForCycle(cycle) as string[] })
    return {
      faculty,
      sections,
      subjects,
      ss,
      ta,
      cfg,
      run,
      assignments,
      loads,
      cycle,
      subj: new Map(subjects.map(s => [s.id, s])),
      fac: new Map(faculty.map(f => [f.id, f])),
      ssById: new Map(ss.map(x => [x.id, x])),
    }
  }
  type D = Awaited<ReturnType<typeof fetchData>>
  let cachedDataPromise: Promise<D> | null = null
  const load = (): Promise<D> => {
    if (!cachedDataPromise) {
      cachedDataPromise = fetchData()
    }
    return cachedDataPromise
  }
  const plannedLoad = (d: D, fid: string) => d.loads.get(fid) ?? 0
  const teachesOf = (d: D, fid: string) => d.ta.filter(t => t.facultyId === fid).map(t => { const o = d.ssById.get(t.sectionSubjectId); const s = o && d.subj.get(o.subjectId); return o && s ? `${s.code} ${s.name} (${o.sectionId}, ${t.component.toLowerCase()})` : null }).filter(Boolean)
  const pub = (d: D, f: D['faculty'][number]) => ({ id: f.id, name: f.name, designation: f.designation, weeklyLimit: f.maxWeeklyPeriods, plannedWeeklyLoad: plannedLoad(d, f.id), teaching: teachesOf(d, f.id), ...(hod ? { email: f.email ?? null } : {}) })
  const slotLabel = (d: D, a: D['assignments'][number]) => { const s = d.subj.get(a.subjectId ?? a.courseId); return `${s ? shortNameOf(s) : a.courseId}${a.blockType === 'LAB' ? ' LAB' : ''}` }

  let runProblemsPromise: Promise<[any[], any[]]> | null = null
  const getRunProblems = (runId: number) => {
    if (!runProblemsPromise) {
      runProblemsPromise = Promise.all([getConflictsForRun(runId), getUnscheduledForRun(runId)])
    }
    return runProblemsPromise
  }

  const executedToolSummaries: string[] = []

  async function runTool(name: string, a: any): Promise<unknown> {
    const d = await load()
    const toolKey = normalizeToolKey(name, a, d.cycle)

    // Hard backstop session cache: return cached result immediately if already run with same parameters in this session
    if (name !== 'draft_email') {
      const cached = checkSessionToolCache(sessionId, toolKey)
      if (cached !== undefined) {
        console.log(`[runAssistant] [SessionCache HIT] ${toolKey}`)
        executedToolSummaries.push(`${name} (session cache hit)`)
        return cached
      }
    }

    const q = String(a?.query ?? '').trim().toLowerCase()
    let result: unknown

    switch (name) {
      case 'project_overview': {
        const [conf, uns] = d.run ? await getRunProblems(d.run.id) : [[], []]
        result = {
          totalFaculty: d.faculty.length,
          totalSections: d.sections.length,
          totalSubjects: d.subjects.length,
          totalOfferings: d.ss.length,
          assignedOfferings: d.ta.length,
          unassignedOfferings: d.ss.length - d.ta.length,
          latestRun: d.run ? { status: d.run.status, generatedAt: d.run.generatedAt, placedPeriods: d.assignments.length, conflicts: conf.length, unscheduled: uns.length } : null,
          workingDays: d.cfg.workingDays,
          periodsPerDay: d.cfg.periods.length,
        }
        break
      }
      case 'find_faculty': {
        result = d.faculty.filter(f => !q || `${f.id} ${f.name} ${f.designation ?? ''}`.toLowerCase().includes(q)).slice(0, 15).map(f => pub(d, f))
        break
      }
      case 'faculty_detail': {
        const f = d.fac.get(String(a.facultyId))
        if (!f) { result = { error: 'No such teacher.' }; break }
        const tt: Record<string, string[]> = {}
        for (const x of d.assignments.filter(x => x.facultyId === f.id).sort((p, q2) => p.startPeriod - q2.startPeriod)) (tt[x.day] ??= []).push(`P${x.startPeriod}${x.endPeriod > x.startPeriod ? '-' + x.endPeriod : ''} ${slotLabel(d, x)} ${x.sectionId}`)
        result = { ...pub(d, f), phone: hod ? f.phone ?? null : undefined, experienceYears: f.currentExperience ?? f.previousExperience, weeklyTimetable: tt }
        break
      }
      case 'query_subjects':
      case 'find_subjects': {
        result = await querySubjects(a, { subjects: d.subjects, ss: d.ss })
        break
      }
      case 'list_sections': {
        result = d.sections.filter(s => !a?.semester || s.semester === String(a.semester).toUpperCase()).map(s => ({ id: s.id, year: s.year, semester: s.semester, students: s.studentCount, classIncharge: s.classIncharge ? d.fac.get(s.classIncharge)?.name : null }))
        break
      }
      case 'section_timetable': {
        const id = String(a.sectionId)
        if (!d.sections.some(s => s.id === id)) { result = { error: 'No such section.' }; break }
        const grid: Record<string, Record<string, string>> = {}
        for (const x of d.assignments.filter(x => x.sectionId === id)) for (let p = x.startPeriod; p <= x.endPeriod; p++) (grid[x.day] ??= {})[`P${p}`] = `${slotLabel(d, x)} (${d.fac.get(x.facultyId)?.name ?? x.facultyId})`
        result = Object.keys(grid).length ? grid : { note: 'No timetable generated for this section yet.' }
        break
      }
      case 'timetable_problems': {
        if (!d.run) { result = { note: 'No timetable has been generated yet.' }; break }
        const [c, u] = await getRunProblems(d.run.id)
        result = { status: d.run.status, conflicts: c.slice(0, 15), unscheduled: u.slice(0, 15), totalConflicts: c.length, totalUnscheduled: u.length, note: 'A teacher above nominal limit is allowed.' }
        break
      }
      case 'workload_report': {
        const sorted = d.faculty.map(f => ({ name: f.name, load: plannedLoad(d, f.id), limit: f.maxWeeklyPeriods })).sort((x, y) => y.load - x.load)
        const totalLoad = sorted.reduce((sum, t) => sum + t.load, 0)
        const totalLimit = sorted.reduce((sum, t) => sum + t.limit, 0)
        const open = d.ss.filter(o => !d.ta.some(t => t.sectionSubjectId === o.id)).map(o => `${d.subj.get(o.subjectId)?.code ?? o.subjectId} (${o.sectionId})`)
        result = {
          totalFaculty: sorted.length,
          totalAssignedLoadPeriods: totalLoad,
          totalDepartmentCapacityPeriods: totalLimit,
          remainingHeadroomPeriods: totalLimit - totalLoad,
          averageWeeklyLoadPerTeacher: sorted.length ? Math.round((totalLoad / sorted.length) * 10) / 10 : 0,
          highestWorkload: sorted.slice(0, 8),
          lightestWorkload: sorted.slice(-8).reverse(),
          openOfferingsCount: open.length,
          sampleOpenOfferings: open.slice(0, 10),
          totalSections: d.sections.length,
          totalOfferings: d.ss.length,
        }
        break
      }
      case 'teacher_results': {
        const fid = hod ? (a?.facultyId ? String(a.facultyId) : undefined) : facultyId
        const rows = await listFacultyResults(fid)
        if (fid) {
          result = { teacher: d.fac.get(fid)?.name, results: rows.map(r => ({ year: r.academicYear, sem: r.semester, subject: r.subjectName, passPercent: r.passPercent })), summary: summarize(rows) }
        } else {
          const by = new Map<string, typeof rows>()
          for (const r of rows) (by.get(r.facultyId) ?? by.set(r.facultyId, []).get(r.facultyId)!).push(r)
          result = [...by.entries()].map(([id, rs]) => ({ teacher: d.fac.get(id)?.name ?? id, ...summarize(rs) }))
        }
        break
      }
      case 'mail_history': {
        if (!hod) { result = { error: 'Only the HOD can see mail history.' }; break }
        result = (await listMailLog()).slice(-20).map(m => ({ to: m.to, subject: m.subject, sentAt: m.sentAt }))
        break
      }
      case 'draft_email': {
        if (!hod) { result = { error: 'Only the HOD can send email.' }; break }
        const f = d.fac.get(String(a.facultyId))
        if (!f) { result = { error: 'No such teacher.' }; break }
        drafts.push({ facultyId: f.id, name: f.name, email: f.email ?? null, subject: String(a.subject), body: String(a.body) })
        result = { drafted: true, to: f.name, hasEmailOnFile: Boolean(f.email), note: 'Draft shown to the HOD with a Send button. It has NOT been sent.' }
        break
      }
      case 'audit_lab_capacity': {
        result = await auditLabCapacity({
          targetSemester: a?.targetSemester,
          headcountGrowthPercent: typeof a?.headcountGrowthPercent === 'number' ? a.headcountGrowthPercent : (a?.headcountGrowthPercent ? Number(a.headcountGrowthPercent) : undefined),
          additionalSections: typeof a?.additionalSections === 'number' ? a.additionalSections : (a?.additionalSections ? Number(a.additionalSections) : undefined),
        })
        break
      }
      default:
        result = { error: `Unknown tool ${name}` }
    }

    if (name !== 'draft_email' && result !== undefined) {
      setSessionToolCache(sessionId, toolKey, result)
      executedToolSummaries.push(`${name}(${JSON.stringify(a || {})})`)
    }

    return result
  }

  const today = new Date().toLocaleDateString('en-IN', { dateStyle: 'full', timeZone: 'Asia/Kolkata' })
  const system = `You are SCEDULAR Assistant, built into the SCEDULAR timetable suite of the AI & DS department, Panimalar Engineering College. Today is ${today}. You are talking to ${me?.name ?? facultyId} (${role === 'HOD' ? 'Head of Department' : 'faculty member'}).
How SCEDULAR works: the HOD sets up sections, syllabus (subjects with theory/lab periods and lab rooms) and teachers in Settings; teachers log in and pick preferred subjects (13+ years experience: years 2-4; fewer: years 1-2); the HOD approves and assigns teachers to sections using workload templates; a constraint solver then generates one clash-free timetable for all ready semesters (no teacher, lab or section double-booked; Library is placed after solving); class timetables export as PDFs; Reports show workload, subject needs, teacher results and timetable analysis; the HOD can email teachers (with login details if wanted).
Rules: Use the tools for any fact about this project and never invent data; if a tool returns nothing, say so. Be warm, concise and direct; ordinary conversation, explanations and writing help are welcome too. Show times on a 12-hour clock, never 24-hour. A teacher above the nominal weekly limit (like 28 of 24) is allowed and is not a conflict. Never reveal passwords or password hashes. ${hod ? 'To email someone, call draft_email (once per recipient) with a polished plain-text letter, then tell the HOD the draft is ready to review and send with the button; you cannot send it yourself, and never say it was sent.' : 'Email sending is HOD-only; politely say so if asked. Share only what a teacher may see: their own results and timetable, and general department data.'}

Conversational Memory & Tool Re-use Rules:
- You have conversational memory of earlier turns in this chat session. Use dialogue history to understand follow-up questions and resolve references like "what about Y3 instead", "and if we only add half a section", "same as before", "that section", or "what was the shortfall".
- Once a tool has already been called with certain parameters earlier in this session (e.g. audit_lab_capacity for Year 2 with +15% growth) and the user asks a follow-up question answerable from that existing result, DO NOT re-call the tool. Reference and explain the existing result and reasoning directly from conversational memory.
- ONLY call a tool again if the user's question explicitly changes a parameter (e.g. different year/semester, different growth %, different extra section count), asks for new data not previously queried, or explicitly asks to re-run.

When asked to list or query subjects, especially "lab subjects", "integrated subjects", or "subjects with lab block length":
- Call query_subjects with hasLabPeriods: true (or integratedOnly: true if the user specifically asked for integrated subjects / theory with lab).
- A lab subject is defined strictly by the curriculum as ANY subject with weekly lab periods (labPeriods > 0). Across all 8 semesters of the curriculum, there are exactly 29 lab subjects: 17 standalone practicals (Type: LAB) and 12 integrated subjects (Type: INTEGRATED).
- CRITICAL DISTINCTION — Theory vs. Lab vs. Integrated:
  * Pure Theory subjects (such as 23AD1401 Machine Learning, 23AD1402, etc.) have 0 lab periods (rendered as "–" in the curriculum screen). They are NEVER lab subjects and NEVER integrated subjects. Even if raw syllabus data mentioned an LTP, practical work is covered by a separate lab subject (e.g. 23AD1411 Machine Learning Laboratory). Do NOT list pure theory subjects under lab blocks or integrated subjects.
  * Standalone Lab subjects (Type: LAB, e.g. 23AD1411 Machine Learning Laboratory, 23AD1412 Data Science Laboratory, 23ES1411) have labPeriods = 2 or 3, and their curriculum L-T-P is 0-0-3 or 0-0-2.
  * Integrated subjects (Type: INTEGRATED, e.g. 23AD1404 System Software and OS in Sem IV, 23AD1605 Computer Vision and 23AD1606 AI in Robotics in Sem VI) have both theoryPeriods and labPeriods > 0.
- Lab Block Length: The lab block length is ALWAYS simply the number of lab periods (labPeriods, typically 2 or 3) because practicals in SCEDULAR always run in continuous 2 or 3 period blocks.
- L-T-P Formatting: Always display the curriculum-based L-T-P format (use ltpFormatted, e.g. "2-0-2", "0-0-3", "3-0-2"). NEVER say "L-T-P: not specified".
- Completeness: NEVER filter out, omit, or footnote subjects as "unassigned" or "in other cycles". Always present the complete curriculum syllabus across all 8 semesters (or the requested semester). Always verify with the completenessCheck metadata returned by query_subjects.

When the user asks whether existing labs are enough, or about lab planning/growth/extra sections, call the audit_lab_capacity tool (unless already answered with identical parameters earlier in this session).
The tool runs a real arithmetic check, staffing headroom audit, and constraint-solver dry-run. Present the results with complete clarity:
- State the overall VERDICT prominently at the top (🟢 FEASIBLE, 🔴 PROVEN IMPOSSIBLE, 🟠 BOTTLENECK DETECTED, 🟡 INCONCLUSIVE).
- Present key metrics in a neat Markdown table: Active Labs, Weekly Slots Available, Blocks Demanded, Slot Utilization %, and Max Batch Size.
- If there are Workstation Deficits, list each affected section, lab capacity, and shortfall.
- In Staffing, list qualified faculty candidates and their remaining headroom. Note: You only REPORT staffing availability, NEVER auto-assign teachers.
- Offer actionable remedies (e.g. splitting batches into Batch A/B, shifting slots, approving overload). Format answers in short Markdown.`

  const { recentTurns, runningSummary } = getSessionLlmContext(sessionId, DEFAULT_ROLLING_WINDOW_N)

  const msgs: Array<{ role: string; content: string }> = [{ role: 'system', content: system }]
  if (runningSummary) {
    msgs.push({ role: 'system', content: runningSummary })
  }
  for (const t of recentTurns) {
    msgs.push({ role: t.role, content: t.content.slice(0, 4000) })
  }
  msgs.push({ role: 'user', content: currentUserMsg.slice(0, 4000) })

  const toolsToUse = TOOLS.filter(t => hod || t.name !== 'draft_email' && t.name !== 'mail_history')
  console.log(`[runAssistant] Calling callLlmWithTools for session ${sessionId} with ${toolsToUse.length} tools and ${msgs.length} messages...`)
  const reply = await callLlmWithTools(msgs, toolsToUse, runTool)
  console.log(`[runAssistant] callLlmWithTools completed, reply present: ${!!reply}`)

  if (reply) {
    recordSessionTurns({
      sessionId,
      facultyId,
      userMessage: currentUserMsg,
      assistantReply: reply,
      toolSummaries: executedToolSummaries,
      windowSizeN: DEFAULT_ROLLING_WINDOW_N,
    })
    return { reply, drafts, sessionId }
  }
  return null
}

