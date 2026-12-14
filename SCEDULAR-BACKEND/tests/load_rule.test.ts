/**
 * Regression: "Geriyaasakthi is assigned 25/24 when I allocated her no subject and selected her for Library".
 *
 * Cause: the Auto-fill planner showed `board load + EVERY unsaved plan row` as the teacher's number. Its dry run had already
 * planned her (she chose OOP, 5T+3L) up to the 24-period cap, so adding her to Library (1T) printed 25/24 next to a teacher
 * with nothing assigned. Plans for subjects staffed meanwhile also kept counting on top of the refreshed board load.
 * Fix: one load rule in the backend (utils/staffing.ts weeklyLoads) used by every screen, and a planner projection
 * (SCEDULAR-FRONTEND/src/utils/planLoad.ts) that keeps "now", "this subject" and "other unsaved plans" apart.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Server } from 'node:http'
import { countedAssignments, weeklyLoads } from '../src/utils/staffing.js'
import type { Section, SectionSubject, TeachingAssignment } from '../src/types.js'
import { reconcilePlans, rowLoad, plannedByTeacher, type PlanSubjectLike } from '../../SCEDULAR-FRONTEND/src/utils/planLoad'

// her live data: Library 1T in Y2-D and Y2-L, OOP 5T+3L (theory and lab rows) in Y2-K and Y2-L
const sec = (id: string, semester = 'III', active = true) => ({ id, semester, active }) as Pick<Section, 'id' | 'active' | 'semester'>
const off = (id: number, sectionId: string, subjectId: string, t: number, l: number): SectionSubject => ({ id, sectionId, subjectId, theoryPeriods: t, labPeriods: l, labBlockLength: l || null })
const ta = (id: number, facultyId: string, sectionSubjectId: number, component: 'THEORY' | 'LAB'): TeachingAssignment => ({ id, facultyId, sectionSubjectId, component, batch: null })
const G = 'FAC-057'
const sections = [sec('Y2-D'), sec('Y2-K'), sec('Y2-L'), sec('Y2-IV', 'IV', false), sec('Y3-A', 'V')]
const offerings = [
  off(268, 'Y2-D', 'LIB', 1, 0), off(276, 'Y2-L', 'LIB', 1, 0),
  off(124, 'Y2-K', 'OOP', 5, 3), off(136, 'Y2-L', 'OOP', 5, 3),
  off(900, 'Y2-IV', 'OOP', 5, 3),      // an inactive (other-cycle) section
  off(901, 'GONE', 'OOP', 5, 3),       // a section that was deleted
]
const hers = [ta(316, G, 268, 'THEORY'), ta(324, G, 276, 'THEORY'), ta(377, G, 124, 'THEORY'), ta(378, G, 124, 'LAB'), ta(379, G, 136, 'THEORY'), ta(380, G, 136, 'LAB')]

describe('the one weekly-load rule (backend)', () => {
  it('counts the offering\'s own theory/lab periods per component: 2 x Library 1T + 2 x OOP 5T+3L = 18', () => {
    expect(weeklyLoads({ sections, sectionSubjects: offerings, teachingAssignments: hers, semesters: ['I', 'III', 'V', 'VII'] }).get(G)).toBe(18)
  })

  it('never counts a repeated row, an inactive or other-cycle section, or an offering whose section is gone', () => {
    const noisy = [...hers,
      ta(500, G, 124, 'LAB'),        // the same offering-component again
      ta(501, G, 900, 'THEORY'), ta(502, G, 900, 'LAB'),
      ta(503, G, 901, 'THEORY'),
      ta(504, G, 777, 'THEORY'),     // offering no longer exists
    ]
    expect(weeklyLoads({ sections, sectionSubjects: offerings, teachingAssignments: noisy, semesters: ['I', 'III', 'V', 'VII'] }).get(G)).toBe(18)
    expect(countedAssignments({ sections, sectionSubjects: offerings, teachingAssignments: noisy }).length).toBe(6)
    // a semester outside the current cycle does not count either
    expect(weeklyLoads({ sections, sectionSubjects: offerings, teachingAssignments: hers, semesters: ['II', 'IV', 'VI', 'VIII'] }).get(G) ?? 0).toBe(0)
  })

  it('co-teaching still counts for each teacher', () => {
    const both = [ta(1, 'A', 124, 'LAB'), ta(2, 'B', 124, 'LAB')]
    const l = weeklyLoads({ sections, sectionSubjects: offerings, teachingAssignments: both })
    expect([l.get('A'), l.get('B')]).toEqual([3, 3])
  })
})

describe('Auto-fill planner projection (the 25/24 screen)', () => {
  const plan = (subjectId: string, code: string, open: number, per: number, rows: [string, number][]): PlanSubjectLike =>
    ({ subjectId, code, open, per, applied: false, rows: rows.map(([facultyId, n]) => ({ facultyId, n })) })

  it('a teacher with nothing assigned shows 0 now; the OOP plan is named, not added to her load', () => {
    // dry run planned her 3 OOP sections (24 = the cap); the HOD adds her to Library with 1 section
    const plans = [plan('OOP', '23AD1303', 12, 8, [[G, 3]]), plan('LIB', 'LIBRARY-III', 12, 1, [[G, 1]])]
    const r = rowLoad(0, plans, G, 'LIB')
    expect(r.now).toBe(0)                 // the old screen printed 25 here, as if she carried it
    expect(r.here).toBe(1)
    expect(r.elsewhere).toBe(24)
    expect(r.elsewhereBy).toEqual([{ code: '23AD1303', periods: 24 }])
    expect(r.after).toBe(25)              // the projection itself is right, and now explained
    expect(plannedByTeacher(plans, 'LIB').get(G)).toBe(24)
  })

  it('a plan for a subject staffed since it was built stops counting (no double count with the board load)', () => {
    const plans = [plan('OOP', '23AD1303', 12, 8, [[G, 2]]), plan('LIB', 'LIBRARY-III', 12, 1, [[G, 1]])]
    // OOP got saved in the Assign tab: the board now shows it fully staffed and her load as 16
    const board = [{ subjectId: 'OOP', sectionCount: 12, assignedCount: 12 }, { subjectId: 'LIB', sectionCount: 12, assignedCount: 0 }]
    const fresh = reconcilePlans(plans, board)
    expect(fresh.find(p => p.subjectId === 'OOP')!.applied).toBe(true)
    expect(rowLoad(16, fresh, G, 'LIB').after).toBe(17)   // before the fix: 16 + 16 + 1 = 33
    // a partly staffed subject keeps its plan but its open count follows the board
    const part = reconcilePlans(plans, [{ subjectId: 'OOP', sectionCount: 12, assignedCount: 4 }, { subjectId: 'LIB', sectionCount: 12, assignedCount: 0 }])
    expect(part.find(p => p.subjectId === 'OOP')!.open).toBe(8)
    // nothing changed -> same array (no re-render loop)
    const same = reconcilePlans(plans, [{ subjectId: 'OOP', sectionCount: 12, assignedCount: 0 }, { subjectId: 'LIB', sectionCount: 12, assignedCount: 0 }])
    expect(same).toBe(plans)
  })
})

describe('every screen reads the same load (API)', () => {
  let server: Server, base = '', hod = ''
  const get = async (p: string) => (await fetch(base + p, { headers: { authorization: `Bearer ${hod}` } })).json() as Promise<any>
  beforeAll(async () => {
    const { app } = await import('../src/app.js')
    const { setCurrentAcademicCycle } = await import('../src/db/repo.js')
    await new Promise<void>(res => { server = app.listen(0, () => { base = `http://127.0.0.1:${(server.address() as any).port}`; res() }) })
    await setCurrentAcademicCycle('ODD')
    hod = (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ facultyId: 'FAC-001', password: 'SCEDULAR_AIDS' }) })).json() as any).token
  })
  afterAll(() => new Promise<void>(res => server.close(() => res())))

  it('board, teacher-workload and the assign cap agree, and stray rows do not inflate the load', async () => {
    const { getLocalDb } = await import('../src/db/localDb.js')
    const db = getLocalDb()
    const board = await get('/api/hod/assign-board?semester=III')
    const t = board.teachers.find((x: any) => x.load > 0 && x.assigned.length > 0)
    expect(t).toBeDefined()
    // the load is the sum of the subjects listed under it
    expect(t.assigned.reduce((n: number, a: any) => n + a.periods, 0)).toBe(t.load)

    // stray rows: a duplicate of one of her rows, a row on an inactive section's offering, a row on a deleted section's offering
    const mine = db.teachingAssignments.find(a => a.facultyId === t.facultyId)!
    const inactive = db.sections.find(s => s.active === false)!
    const extraOffers: SectionSubject[] = [off(990001, inactive.id, 'SUB-23AD1303', 5, 3), off(990002, 'Y9-GONE', 'SUB-23AD1303', 5, 3)]
    const extraRows = [ta(990001, t.facultyId, mine.sectionSubjectId, mine.component), ta(990002, t.facultyId, 990001, 'THEORY'), ta(990003, t.facultyId, 990002, 'LAB')]
    db.sectionSubjects.push(...extraOffers)
    db.teachingAssignments.push(...extraRows)
    try {
      const b2 = await get('/api/hod/assign-board?semester=III')
      const t2 = b2.teachers.find((x: any) => x.facultyId === t.facultyId)
      expect(t2.load).toBe(t.load)
      const w = await get('/api/hod/teacher-workload')
      const tw = w.teachers.find((x: any) => x.facultyId === t.facultyId)
      expect(tw.load).toBe(t.load)
      expect(tw.theoryPeriods + tw.labPeriods).toBe(t.load)
      expect(tw.subjects.reduce((n: number, s: any) => n + s.periods, 0)).toBe(t.load)
      // per-section numbers in the workload report come from the offering, and match the board's.
      // A pair can be held by different teachers for theory/lab, so its per-section held load is not the
      // board's full pair load; the single-subject rows are the ones this checks.
      for (const s of tw.subjects) {
        if (s.type === 'PAIR') continue
        const bs = b2.subjects.find((x: any) => x.subjectId === s.subjectId)
        if (bs) expect(s.perSection).toEqual({ t: bs.perSection.theory, l: bs.perSection.lab })
      }
    } finally {
      db.teachingAssignments.splice(0, db.teachingAssignments.length, ...db.teachingAssignments.filter(a => !extraRows.some(x => x.id === a.id)))
      db.sectionSubjects.splice(0, db.sectionSubjects.length, ...db.sectionSubjects.filter(o => !extraOffers.some(x => x.id === o.id)))
    }
  })

  it('free periods in one semester subtract the work already given in the other semesters of the cycle', async () => {
    const { getLocalDb } = await import('../src/db/localDb.js')
    const db = getLocalDb()
    const board = await get('/api/hod/assign-board?semester=III')
    // a teacher with nothing in semester III, so their only limit here is the shared weekly cap
    const t = board.teachers.find((x: any) => x.load === 0)
    expect(t).toBeDefined()
    // give them one theory section in semester V (same ODD cycle)
    const secById = new Map(db.sections.map(s => [s.id, s]))
    const offering = db.sectionSubjects.find(o => {
      const s = secById.get(o.sectionId)
      return o.theoryPeriods > 0 && s?.semester === 'V' && s.active !== false
    })
    expect(offering).toBeDefined()
    const id = Math.max(0, ...db.teachingAssignments.map(a => a.id)) + 1
    db.teachingAssignments.push({ id, facultyId: t.facultyId, sectionSubjectId: offering!.id, component: 'THEORY', batch: null })
    try {
      const after = await get('/api/hod/assign-board?semester=III')
      const row = after.teachers.find((x: any) => x.facultyId === t.facultyId)
      expect(row.load).toBe(0)                                  // nothing in semester III itself
      expect(row.totalLoad).toBeGreaterThanOrEqual(offering!.theoryPeriods)
      expect(row.weeklyRemaining).toBe(Math.max(0, row.weeklyMax - row.totalLoad))
      // the free count is the smaller of this semester's room and the shared weekly room
      expect(row.freePeriods).toBe(Math.min(row.remaining, row.weeklyRemaining))
      expect(row.freePeriods).toBeLessThan(row.remaining)
    } finally {
      db.teachingAssignments.splice(0, db.teachingAssignments.length, ...db.teachingAssignments.filter(a => a.id !== id))
    }
  })
})
