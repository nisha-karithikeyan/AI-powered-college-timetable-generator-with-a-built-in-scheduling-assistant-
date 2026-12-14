import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type { Server } from 'node:http'

let server: Server, base = '', token = '', pristine: any
const api = (path: string, init: any = {}) =>
  fetch(base + '/api' + path, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...(init.headers ?? {}) },
  })

beforeAll(async () => {
  const { app } = await import('../src/app.js')
  await new Promise<void>(res => { server = app.listen(0, () => { base = `http://127.0.0.1:${(server.address() as any).port}`; res() }) })
  token = ((await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ facultyId: 'FAC-001', password: 'SCEDULAR_AIDS' }) })).json()) as any).token
  const { getLocalDb } = await import('../src/db/localDb.js')
  pristine = structuredClone(getLocalDb())
})

afterAll(() => new Promise<void>(res => server.close(() => res())))

beforeEach(async () => {
  const { installState } = await import('../src/db/localDb.js')
  installState(structuredClone(pristine))
})

async function db() {
  const { getLocalDb } = await import('../src/db/localDb.js')
  return getLocalDb() as any
}

describe('User Requirement 1: AP LI staff are not allowed to teach normal subjects', () => {
  it('AP LI staff are filtered out from assign-board candidate teachers', async () => {
    const d = await db()
    // Find or label a faculty as AP LI
    const apliFaculty = d.faculty.find((f: any) => f.facultyId === 'FAC-026')
    expect(apliFaculty).toBeDefined()
    expect(apliFaculty.designation).toMatch(/AP\s*\/?\s*LI/i)

    const res = await api('/hod/assign-board?semester=III')
    expect(res.status).toBe(200)
    const board = await res.json()
    // Since FAC-026 does not hold any subjects in III, they must not appear in board.teachers
    const found = board.teachers.some((t: any) => t.facultyId === 'FAC-026')
    expect(found).toBe(false)
  })

  it('POST /hod/assign rejects AP LI staff with 400 LAB_INSTRUCTOR_CANNOT_TEACH', async () => {
    const d = await db()
    const subj = d.subjects.find((s: any) => s.semester === 'III')
    expect(subj).toBeDefined()

    const res = await api('/hod/assign', {
      method: 'POST',
      body: JSON.stringify({
        semester: 'III',
        subjectId: subj.id,
        sectionId: 'Y2-A',
        component: 'THEORY',
        facultyId: 'FAC-026', // AP LI
      }),
    })
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toBe('LAB_INSTRUCTOR_CANNOT_TEACH')
  })

  it('POST /hod/apply-plan rejects allocations containing AP LI staff', async () => {
    const d = await db()
    const subj = d.subjects.find((s: any) => s.semester === 'III')
    expect(subj).toBeDefined()

    const res = await api('/hod/apply-plan', {
      method: 'POST',
      body: JSON.stringify({
        semester: 'III',
        assignments: [
          {
            subjectId: subj.id,
            sectionId: 'Y2-A',
            component: 'THEORY',
            facultyId: 'FAC-026',
          },
        ],
      }),
    })
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toBe('LAB_INSTRUCTOR_CANNOT_TEACH')
  })
})

describe('User Requirement 2: Avoid allocating 4th and 5th periods continuously to a staff', () => {
  it('No staff has continuous theory periods 4 and 5 in the generated timetable', async () => {
    const { generateTimetable } = await import('../src/solver/pipeline.js')
    const { getSemesterReadinessStatus } = await import('../src/db/repo.js')
    const scopes = (await getSemesterReadinessStatus())
      .filter((r: any) => r.canGenerate && r.semester === 'III')
      .map((r: any) => ({ year: r.year, semester: r.semester }))

    const result = await generateTimetable(scopes)
    expect(result.status).toBe('GREEN')

    // Check every faculty and day for theory classes in both period 4 and 5
    const facultyDayTheory = new Map<string, Set<number>>()
    for (const a of result.assignments) {
      if (a.blockType !== 'THEORY') continue
      const key = `${a.facultyId}:${a.day}`
      if (!facultyDayTheory.has(key)) facultyDayTheory.set(key, new Set())
      for (let p = a.startPeriod; p <= a.endPeriod; p++) {
        facultyDayTheory.get(key)!.add(p)
      }
    }

    const violations: string[] = []
    for (const [fd, periods] of facultyDayTheory) {
      if (periods.has(4) && periods.has(5)) {
        violations.push(`${fd} has both period 4 and 5 theory`)
      }
    }
    expect(violations).toEqual([])
  })
})

describe('User Requirement 3: Prefer keeping 2-block labs in 4th and 5th periods', () => {
  it('2-period labs are prioritized in periods 4 and 5', async () => {
    const { generateTimetable } = await import('../src/solver/pipeline.js')
    const { getSemesterReadinessStatus } = await import('../src/db/repo.js')
    const scopes = (await getSemesterReadinessStatus())
      .filter((r: any) => r.canGenerate && r.semester === 'III')
      .map((r: any) => ({ year: r.year, semester: r.semester }))

    const result = await generateTimetable(scopes)
    expect(result.status).toBe('GREEN')

    const twoBlockLabs = result.assignments.filter(
      (a: any) => a.blockType === 'LAB' && (a.endPeriod - a.startPeriod + 1) === 2
    )

    if (twoBlockLabs.length > 0) {
      const inP4P5 = twoBlockLabs.filter((a: any) => a.startPeriod === 4 && a.endPeriod === 5)
      // At least one or majority placed in P4-P5
      expect(inP4P5.length).toBeGreaterThan(0)
    }
  })
})

describe('User Requirement 4: Distribute teachers timetable evenly across the week', () => {
  it('Faculty teaching load is distributed across multiple days with low variance', async () => {
    const { generateTimetable } = await import('../src/solver/pipeline.js')
    const { getSemesterReadinessStatus } = await import('../src/db/repo.js')
    const scopes = (await getSemesterReadinessStatus())
      .filter((r: any) => r.canGenerate && r.semester === 'III')
      .map((r: any) => ({ year: r.year, semester: r.semester }))

    const result = await generateTimetable(scopes)
    expect(result.status).toBe('GREEN')

    const facultyDays = new Map<string, Map<string, number>>()
    for (const a of result.assignments) {
      if (!facultyDays.has(a.facultyId)) facultyDays.set(a.facultyId, new Map())
      const m = facultyDays.get(a.facultyId)!
      const len = a.endPeriod - a.startPeriod + 1
      m.set(a.day, (m.get(a.day) ?? 0) + len)
    }

    // For any faculty with significant load (>= 8 periods), they should not have 6+ periods packed into one day while another day is 0
    for (const [facId, days] of facultyDays) {
      const counts = Array.from(days.values())
      const maxInDay = Math.max(...counts)
      const total = counts.reduce((a, b) => a + b, 0)
      if (total >= 10) {
        // Teacher with >= 10 periods shouldn't have all classes shoved into 1-2 days
        expect(days.size).toBeGreaterThanOrEqual(3)
        // Max in any single day should not exceed 5 periods
        expect(maxInDay).toBeLessThanOrEqual(5)
      }
    }
  })
})
