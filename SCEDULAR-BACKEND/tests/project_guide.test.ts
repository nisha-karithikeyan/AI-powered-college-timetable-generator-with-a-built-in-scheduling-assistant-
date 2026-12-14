import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Server } from 'node:http'

/**
 * Project Work has no periods in the Day x Period grid, but the printed class sheet still names its guide. The HOD assigns
 * that guide by hand on the Assign Teachers board; it is stored as a THEORY teaching assignment with 0 periods, and until
 * it exists the project's sections stay open (and the semester is not ready).
 */

let server: Server
let base = ''
let token = ''
const HOD = 'FAC-001'
const GUIDE = 'FAC-010'
const GUIDE_2 = 'FAC-011'
const SEMESTER = 'VIII'
const SUBJECT = 'SUB-23AD1811'
const SECTION_A = 'Y4S8-A'
const SECTION_B = 'Y4S8-B'

const call = async (path: string, init: RequestInit = {}) => {
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(init.headers ?? {}) },
  })
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any }
}
const post = (p: string, b: any) => call(p, { method: 'POST', body: JSON.stringify(b) })

beforeAll(async () => {
  const { app } = await import('../src/app.js')
  const { setCurrentAcademicCycle } = await import('../src/db/repo.js')

  await new Promise<void>(r => { server = app.listen(0, () => { base = `http://127.0.0.1:${(server.address() as any).port}`; r() }) })
  // EVEN makes the Sem VIII roster the active one, exactly like the HOD's live setup.
  await setCurrentAcademicCycle('EVEN')

  const res = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ facultyId: HOD, password: 'SCEDULAR_AIDS' }) })
  token = ((await res.json()) as any).token
})

afterAll(() => new Promise<void>(r => server.close(() => r())))

const boardRow = async () => {
  const board = await call(`/api/hod/assign-board?semester=${SEMESTER}`)
  expect(board.status).toBe(200)
  return board.body.subjects.find((s: any) => s.subjectId === SUBJECT)
}
const projectShortage = async () => {
  const { getSemesterReadinessStatus } = await import('../src/db/repo.js')
  const row = (await getSemesterReadinessStatus()).find(r => r.year === 'Year 4' && r.semester === SEMESTER)
  return [...(row?.missingItems ?? []), ...(row?.warnings ?? [])].join(' | ')
}

describe('Project Work guide', () => {
  it('shows every project section open until the HOD assigns a guide', async () => {
    const row = await boardRow()
    expect(row).toBeDefined()
    expect(row.perSection).toMatchObject({ theory: 0, lab: 0 })
    expect(row.sectionCount).toBeGreaterThanOrEqual(2)
    expect(row.assignedCount).toBe(0)
    expect(row.teachersWanted).toBeGreaterThan(0)
    expect(row.sections.every((s: any) => s.complete === false)).toBe(true)
  })

  it('assigns a guide as a 0-period THEORY row and completes only that section', async () => {
    const res = await post('/api/hod/assign', { semester: SEMESTER, subjectId: SUBJECT, facultyId: GUIDE, sectionIds: [SECTION_A] })
    expect(res.status).toBe(201)
    expect(res.body.assignedSectionIds).toEqual([SECTION_A])
    expect(res.body.addedPeriods).toBe(0)

    const { getLocalDb } = await import('../src/db/localDb.js')
    const db = getLocalDb()
    const offering = db.sectionSubjects.find((o: any) => o.sectionId === SECTION_A && o.subjectId === SUBJECT)!
    const rows = db.teachingAssignments.filter((a: any) => a.sectionSubjectId === offering.id)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ facultyId: GUIDE, component: 'THEORY' })

    const row = await boardRow()
    const a = row.sections.find((s: any) => s.sectionId === SECTION_A)
    const b = row.sections.find((s: any) => s.sectionId === SECTION_B)
    expect(a.complete).toBe(true)
    expect(a.facultyId).toBe(GUIDE)
    expect(b.complete).toBe(false)
    expect(row.assignedCount).toBe(1)
  })

  it('keeps the project semester unready until every section has its guide', async () => {
    expect(await projectShortage()).toContain('23AD1811')

    const row = await boardRow()
    const rest = row.sections.filter((s: any) => !s.complete).map((s: any) => s.sectionId)
    expect(rest.length).toBeGreaterThan(0)
    const res = await post('/api/hod/assign', { semester: SEMESTER, subjectId: SUBJECT, facultyId: GUIDE_2, sectionIds: rest })
    expect(res.status).toBe(201)

    expect((await boardRow()).assignedCount).toBe(row.sectionCount)
    expect(await projectShortage()).not.toContain('23AD1811')
  })

  it('unassign drops the guide and reopens the section', async () => {
    const res = await post('/api/hod/unassign', { subjectId: SUBJECT, facultyId: GUIDE })
    expect(res.status).toBe(200)
    expect(res.body.removed).toBe(1)

    const row = await boardRow()
    expect(row.sections.find((s: any) => s.sectionId === SECTION_A).complete).toBe(false)
  })

  it('saves a Project subject on the syllabus only with zero timetable periods', async () => {
    const base = { name: 'Project test paper', semester: SEMESTER, deliveryType: 'PROJECT', credits: 4, category: 'PROJECT', sectionIds: [SECTION_A] }
    const ok = await post('/api/setup/subjects', { ...base, code: 'PJTEST', theoryPeriods: 0, labPeriods: 0 })
    expect(ok.status).toBe(201)

    const bad = await post('/api/setup/subjects', { ...base, code: 'PJTEST2', theoryPeriods: 2, labPeriods: 0 })
    expect(bad.status).toBe(400)
    expect(bad.body.error).toBe('INVALID_PERIODS')
  })
})
