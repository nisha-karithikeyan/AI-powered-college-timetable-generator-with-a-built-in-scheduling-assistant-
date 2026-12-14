import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Server } from 'node:http'

let server: Server
let base = ''
let hod = ''

const login = async (facultyId: string, password: string) => {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ facultyId, password }),
  })
  return ((await res.json()) as any).token as string
}

const call = async (path: string) => {
  const res = await fetch(`${base}/api${path}`, { headers: { Authorization: `Bearer ${hod}` } })
  return { status: res.status, body: (await res.json()) as any }
}

beforeAll(async () => {
  const { app } = await import('../src/app.js')
  await new Promise<void>(r => { server = app.listen(0, () => { base = `http://127.0.0.1:${(server.address() as any).port}`; r() }) })
  hod = await login('FAC-001', 'SCEDULAR_AIDS')
})

afterAll(() => new Promise<void>(r => server.close(() => r())))

describe('Assign Teachers sees the full syllabus, not only electives', () => {
  it('creates missing non-elective offerings for the active sections and leaves elective groups alone', async () => {
    const { getLocalDb } = await import('../src/db/localDb.js')
    const { setCurrentAcademicCycle } = await import('../src/db/repo.js')

    const db = getLocalDb()
    const semester = 'IV'
    const sectionIds = ['TEST4-A', 'TEST4-B']
    db.sections.push(
      { id: sectionIds[0], name: 'Test IV A', year: 'Year 2', semester, studentCount: null },
      { id: sectionIds[1], name: 'Test IV B', year: 'Year 2', semester, studentCount: null },
    )
    const nonElective = [
      { id: 'SUB-TEST-NT1', code: 'TNT1', name: 'Non-elective one', deliveryType: 'THEORY', category: 'CORE', year: 'Year 2', semester, theoryPeriods: 3, labPeriods: 0 },
      { id: 'SUB-TEST-NT2', code: 'TNT2', name: 'Non-elective two', deliveryType: 'LAB', category: 'LAB_ONLY', year: 'Year 2', semester, theoryPeriods: 0, labPeriods: 2 },
    ]
    const elective = [
      { id: 'SUB-TEST-EL1', code: 'TEL1', name: 'Professional elective', deliveryType: 'THEORY', category: 'PROFESSIONAL_ELECTIVE', year: 'Year 2', semester, theoryPeriods: 3, labPeriods: 0 },
      { id: 'SUB-TEST-EL2', code: 'TEL2', name: 'Open elective', deliveryType: 'THEORY', category: 'OPEN_ELECTIVE', year: 'Year 2', semester, theoryPeriods: 3, labPeriods: 0 },
    ]
    db.subjects.push(...(nonElective as any), ...(elective as any))

    // Only the elective basket has offered its papers (one section each), exactly the broken state that hid every
    // mandatory subject from the Assign Teachers board.
    db.sectionSubjects.push(
      { id: db.nextSectionSubjectId++, sectionId: sectionIds[0], subjectId: 'SUB-TEST-EL1', theoryPeriods: 3, labPeriods: 0, labBlockLength: null },
      { id: db.nextSectionSubjectId++, sectionId: sectionIds[1], subjectId: 'SUB-TEST-EL2', theoryPeriods: 3, labPeriods: 0, labBlockLength: null },
    )
    await setCurrentAcademicCycle('EVEN')

    const before = db.sectionSubjects.filter(o => ['SUB-TEST-EL1', 'SUB-TEST-EL2'].includes(o.subjectId))
    expect(before).toHaveLength(2)

    const board = await call(`/hod/assign-board?semester=${semester}`)
    expect(board.status).toBe(200)

    // Every active section of the semester offers the new non-elective subject (the sample DB already has some).
    const activeSectionIds = db.sections.filter(s => s.semester === semester && s.active !== false).map(s => s.id)
    const units = board.body.subjects as any[]
    for (const subject of nonElective) {
      const unit = units.find(u => u.subjectId === subject.id || u.pair?.members?.some((m: any) => m.subjectId === subject.id))
      expect(unit, `${subject.code} should be on the board`).toBeTruthy()
      expect(unit.sectionCount).toBe(activeSectionIds.length)
      for (const sectionId of sectionIds) expect(unit.sections.map((s: any) => s.sectionId)).toContain(sectionId)
    }

    // Elective papers keep exactly the sections their groups chose.
    const after = db.sectionSubjects.filter(o => ['SUB-TEST-EL1', 'SUB-TEST-EL2'].includes(o.subjectId))
    expect(after.map(o => [o.subjectId, o.sectionId]).sort()).toEqual(
      before.map(o => [o.subjectId, o.sectionId]).sort(),
    )
  })
})
