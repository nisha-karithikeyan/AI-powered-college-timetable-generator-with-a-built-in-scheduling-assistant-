/**
 * Step 12: manual subject pairing ("Subject A + B"). Sem III of the sample department has the real cases:
 *  - 23MA1304 MFAI (5T) + 23HS1302 QAP (1T): the same teacher in every section already -> nothing to resolve;
 *  - 23AD1301 ICS (4T) + 23ES1311 TSP II (2T): different teachers in sections D, E, G, H -> the HOD picks who keeps both.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { app } from '../src/app.js'
import { getLocalDb } from '../src/db/localDb.js'
import { setCurrentAcademicCycle } from '../src/db/repo.js'
import { buildUnits, mergePairPreferences, validPairs, isFloatingSubject } from '../src/utils/subjectPairs.js'
import { mergePairItems } from '../src/routes/facultyAllocation.js'
import { indexPairs } from '../src/utils/subjectPairs.js'
import { buildWorkload } from '../src/export/workloadPdf.js'
import { buildAllocationWorkbook, optionTitle } from '../src/export/allocationXlsx.js'
import type { FacultySubjectPreference, SectionSubject, Subject, SubjectPair } from '../src/types.js'
import type { Server } from 'node:http'

let server: Server
let baseUrl = ''
const PASSWORD = 'SCEDULAR_AIDS'
let token = ''

const MFAI = 'SUB-23MA1304', QAP = 'SUB-23HS1302', ICS = 'SUB-23AD1301', TSP = 'SUB-23ES1311', SCD = 'SUB-23HS1301'
const db = () => getLocalDb()

beforeAll(async () => {
  await new Promise<void>(r => { server = app.listen(0, () => { baseUrl = `http://localhost:${(server.address() as any).port}`; r() }) })
  await setCurrentAcademicCycle('ODD')
  token = await login('FAC-001')
})
afterAll(async () => { await new Promise<void>(r => server.close(() => r())) })

async function login(id: string) {
  const res = await fetch(`${baseUrl}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ facultyId: id, password: PASSWORD }) })
  return ((await res.json()) as any).token as string
}
async function call(path: string, init: RequestInit = {}, as = token) {
  const res = await fetch(`${baseUrl}${path}`, { ...init, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${as}` } })
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any }
}
const post = (p: string, b: any, as?: string) => call(p, { method: 'POST', body: JSON.stringify(b) }, as)
const del = (p: string) => call(p, { method: 'DELETE' })

/** who teaches a subject in a section (THEORY row, else LAB row) */
function teacherOf(subjectId: string, sectionId: string) {
  const o = db().sectionSubjects.find(x => x.subjectId === subjectId && x.sectionId === sectionId)!
  const rows = db().teachingAssignments.filter(t => t.sectionSubjectId === o.id)
  return [...new Set(rows.map(r => r.facultyId))]
}

// ───────── pure rules ─────────
describe('pair helpers', () => {
  const sub = (id: string, semester = 'III', extra: Partial<Subject> = {}): Subject => ({ id, code: id, name: id, deliveryType: 'THEORY', category: 'CORE', semester, theoryPeriods: 2, labPeriods: 0, ...extra })
  const off = (id: number, subjectId: string, sectionId: string, t = 2, l = 0): SectionSubject => ({ id, subjectId, sectionId, theoryPeriods: t, labPeriods: l, labBlockLength: null })

  it('keeps only pairs of two existing subjects of one semester, each subject in one pair', () => {
    const subjects = [sub('A'), sub('B'), sub('C'), sub('D', 'V')]
    const pairs: SubjectPair[] = [
      { id: 'P1', subjectIds: ['A', 'B'], createdAt: '' },
      { id: 'P2', subjectIds: ['B', 'C'], createdAt: '' },   // B already paired
      { id: 'P3', subjectIds: ['C', 'D'], createdAt: '' },   // different semesters
      { id: 'P4', subjectIds: ['C', 'X'], createdAt: '' },   // X deleted
    ]
    expect(validPairs(pairs, subjects).map(p => p.id)).toEqual(['P1'])
  })

  it('Library-like subjects are floating and cannot be paired', () => {
    expect(isFloatingSubject({ code: 'LIBRARY-III', name: 'Library' })).toBe(true)
    expect(isFloatingSubject({ code: 'X1', name: 'Anything', shortName: 'LIB' })).toBe(true)
    expect(isFloatingSubject({ code: '23HS1301', name: 'Skills for Career Building and Development I' })).toBe(false)
  })

  it('a pair is one unit over the sections that take both; a section taking only one keeps that subject on its own', () => {
    const subjects = [sub('A', 'III', { shortName: 'SA' }), sub('B', 'III', { shortName: 'SB', deliveryType: 'LAB', theoryPeriods: 0, labPeriods: 2 })]
    const offerings = [off(1, 'A', 'S-A', 3), off(2, 'A', 'S-B', 3), off(3, 'A', 'S-C', 3), off(4, 'B', 'S-A', 0, 2), off(5, 'B', 'S-B', 0, 2), off(6, 'B', 'S-D', 0, 2)]
    const units = buildUnits(subjects, offerings, [{ id: 'PAIR-A', subjectIds: ['A', 'B'], createdAt: '' }])
    expect(units.map(u => [u.id, u.sections.map(s => s.sectionId)])).toEqual([
      ['PAIR-A', ['S-A', 'S-B']],
      ['A', ['S-C']],
      ['B', ['S-D']],
    ])
    expect(units[0]!.short).toBe('SA + SB')
    expect(units[1]!.leftoverOf?.id).toBe('PAIR-A')
  })

  it('preferences: a choice of B becomes a choice of A; both choices merge into one (higher status, better rank)', () => {
    const p = (id: number, facultyId: string, subjectId: string, rank: number, status: FacultySubjectPreference['status']): FacultySubjectPreference =>
      ({ id, facultyId, subjectId, academicYear: 'Year 2', semester: 'III', preferenceRank: rank, requestedSections: 1, labConfirmed: true, status })
    const prefs = [p(1, 'F1', 'A', 2, 'SUBMITTED'), p(2, 'F1', 'B', 1, 'APPROVED'), p(3, 'F1', 'X', 3, 'APPROVED'), p(4, 'F2', 'B', 1, 'SUBMITTED')]
    const r = mergePairPreferences(prefs, { id: 'PAIR-A', subjectIds: ['A', 'B'], createdAt: '' })
    const left = prefs.filter(x => !r.remove.has(x.id))
    expect(left.map(x => [x.facultyId, x.subjectId, x.status, x.preferenceRank])).toEqual([
      ['F1', 'A', 'APPROVED', 1], ['F1', 'X', 'APPROVED', 2], ['F2', 'A', 'SUBMITTED', 1],
    ])
  })

  it('a submitted batch naming both subjects of a pair counts once', () => {
    const subjects = [sub('A'), sub('B'), sub('X')]
    const idx = indexPairs([{ id: 'PAIR-A', subjectIds: ['A', 'B'], createdAt: '' }])
    expect(mergePairItems([{ subjectId: 'B', preferenceRank: 1 }, { subjectId: 'A', preferenceRank: 2 }, { subjectId: 'X', preferenceRank: 3 }], idx, subjects))
      .toEqual([{ subjectId: 'A', preferenceRank: 1 }, { subjectId: 'X', preferenceRank: 2 }])
    // the same subject twice is still a duplicate for the normal check
    expect(mergePairItems([{ subjectId: 'X', preferenceRank: 1 }, { subjectId: 'X', preferenceRank: 2 }], idx, subjects)).toHaveLength(2)
  })
})

// ───────── API ─────────
describe('Settings → Syllabus: pair subjects', () => {
  it('refuses two subjects of different semesters, the same subject twice, and Library', async () => {
    const semV = db().subjects.find(s => s.semester === 'V')!
    const r1 = await post('/api/setup/subject-pairs/preview', { subjectIds: [MFAI, semV.id] })
    expect(r1.status).toBe(400); expect(r1.body.error).toBe('DIFFERENT_SEMESTERS')
    const r2 = await post('/api/setup/subject-pairs/preview', { subjectIds: [MFAI, MFAI] })
    expect(r2.status).toBe(400); expect(r2.body.error).toBe('SAME_SUBJECT')
    const lib = await post('/api/setup/subjects', { code: 'LIBRARY-III', name: 'Library', semester: 'III', deliveryType: 'THEORY', theoryPeriods: 1, labPeriods: 0 })
    expect(lib.status).toBe(201)
    const r3 = await post('/api/setup/subject-pairs/preview', { subjectIds: [MFAI, lib.body.id] })
    expect(r3.status).toBe(400); expect(r3.body.error).toBe('NOT_PAIRABLE')
    await del(`/api/setup/subjects/${lib.body.id}`)
  })

  it('pairs MFAI + QAP (same teacher everywhere): nothing changes, the pair is one subject everywhere', async () => {
    // The assign board repairs missing non-elective offerings (ensureSemesterOfferings) before it reads the board.
    // The fixture has a split core subject (FSD) offered to fewer sections than it has, so warm that repair up before
    // taking the demand baseline; otherwise the baseline would be measured before the repair and look like pairing
    // added periods.
    await call('/api/hod/assign-board?semester=III')
    const staffingBefore = (await call('/api/hod/staffing')).body
    const rowsBefore = JSON.stringify(db().teachingAssignments)
    const pv = await post('/api/setup/subject-pairs/preview', { subjectIds: [MFAI, QAP] })
    expect(pv.status).toBe(200)
    expect(pv.body.conflicts).toEqual([])
    expect(pv.body.common).toHaveLength(12)
    expect(pv.body.short).toBe('MFAI + QAP')

    const r = await post('/api/setup/subject-pairs', { subjectIds: [MFAI, QAP] })
    expect(r.status).toBe(201)
    expect(r.body.pair.id).toBe('PAIR-23MA1304')
    expect(JSON.stringify(db().teachingAssignments)).toBe(rowsBefore)

    // already paired
    const again = await post('/api/setup/subject-pairs/preview', { subjectIds: [SCD, QAP] })
    expect(again.status).toBe(409); expect(again.body.error).toBe('ALREADY_PAIRED')

    // preferences: FAC-059 chose QAP (1) and MFAI (2) -> one choice of the pair, rank 1
    const mine = db().facultyPreferences.filter(p => p.facultyId === 'FAC-059' && (p.subjectId === MFAI || p.subjectId === QAP))
    expect(mine.map(p => [p.subjectId, p.preferenceRank])).toEqual([[MFAI, 1]])
    expect(db().facultyPreferences.some(p => p.subjectId === QAP)).toBe(false)

    // board: one row "23MA1304 + 23HS1302", per section "MFAI 5T + QAP 1T", no separate rows
    const board = (await call('/api/hod/assign-board?semester=III')).body
    const row = board.subjects.find((s: any) => s.subjectId === 'PAIR-23MA1304')
    expect(row.code).toBe('23MA1304 + 23HS1302')
    expect(row.perSectionLabel).toBe('MFAI 5T + QAP 1T')
    expect(row.perSection).toEqual({ theory: 6, lab: 0 })
    expect(row.sectionCount).toBe(12)
    expect(row.assignedCount).toBe(12)
    expect(row.interested.map((i: any) => i.facultyId).sort()).toEqual(['FAC-059', 'FAC-060', 'FAC-061', 'FAC-062'])
    expect(board.subjects.some((s: any) => s.subjectId === MFAI || s.subjectId === QAP)).toBe(false)
    const t59 = board.teachers.find((t: any) => t.facultyId === 'FAC-059')
    expect(t59.assigned.find((a: any) => a.subjectId === 'PAIR-23MA1304')).toMatchObject({ code: '23MA1304 + 23HS1302', sections: 4, periods: 24 })
    expect(t59.prefs.find((p: any) => p.subjectId === 'PAIR-23MA1304')).toBeTruthy()

    // staffing counts the pair once, the total demand is unchanged
    const st = (await call('/api/hod/staffing')).body
    expect(st.totalDemandPeriods).toBe(staffingBefore.totalDemandPeriods)
    expect(st.subjects.filter((s: any) => s.subjectId === 'PAIR-23MA1304')).toHaveLength(1)
    expect(st.subjects.some((s: any) => s.subjectId === MFAI || s.subjectId === QAP)).toBe(false)
    expect(st.subjects.find((s: any) => s.subjectId === 'PAIR-23MA1304')).toMatchObject({ sections: 12, periodsPerSection: 6, chosen: 4, teachersWanted: 4 })
  })

  it('assigning a pair section gives the teacher both subjects; one subject alone is refused', async () => {
    const T = 'FAC-010'
    const before = teacherOf(MFAI, 'Y2-A')[0]!
    const un = await post('/api/hod/unassign', { subjectId: 'PAIR-23MA1304', facultyId: before, sectionIds: ['Y2-A'] })
    expect(un.status).toBe(200)
    expect(un.body.removed).toBe(2)   // MFAI theory + QAP theory
    expect(teacherOf(MFAI, 'Y2-A')).toEqual([]); expect(teacherOf(QAP, 'Y2-A')).toEqual([])

    // one subject of the pair on its own: refused everywhere
    const a1 = await post('/api/hod/assign', { semester: 'III', subjectId: MFAI, facultyId: T, sectionIds: ['Y2-A'], override: true })
    expect(a1.status).toBe(409); expect(a1.body.error).toBe('PAIRED_SUBJECT')
    expect(a1.body.message).toContain('MFAI + QAP')
    const a2 = await post('/api/hod/assign', { semester: 'III', subjectId: QAP, facultyId: T, sectionCount: 1, override: true })
    expect(a2.status).toBe(409)
    const qOff = db().sectionSubjects.find(o => o.subjectId === QAP && o.sectionId === 'Y2-B')!
    const a3 = await post('/api/teaching-assignments', { facultyId: T, sectionSubjectId: qOff.id, component: 'THEORY' })
    expect(a3.status).toBe(409); expect(a3.body.error).toBe('PAIRED_SUBJECT')
    const a4 = await post('/api/hod/unassign', { subjectId: QAP, facultyId: teacherOf(QAP, 'Y2-B')[0], sectionIds: ['Y2-B'] })
    expect(a4.status).toBe(409)

    const ok = await post('/api/hod/assign', { semester: 'III', subjectId: 'PAIR-23MA1304', facultyId: T, sectionIds: ['Y2-A'], override: true })
    expect(ok.status).toBe(201)
    expect(ok.body.addedPeriods).toBe(6)
    expect(teacherOf(MFAI, 'Y2-A')).toEqual([T]); expect(teacherOf(QAP, 'Y2-A')).toEqual([T])

    // move it back with "change teacher" (both subjects move)
    const mv = await post('/api/hod/reassign', { subjectId: 'PAIR-23MA1304', fromFacultyId: T, toFacultyId: before, sectionIds: ['Y2-A'], override: true })
    expect(mv.status).toBe(200); expect(mv.body.movedPeriods).toBe(6)
    expect(teacherOf(MFAI, 'Y2-A')).toEqual([before]); expect(teacherOf(QAP, 'Y2-A')).toEqual([before])
  })

  it('auto-fill and apply-plan treat the pair as one subject', async () => {
    const holders = new Map<string, string>()
    for (const sid of ['Y2-K', 'Y2-L']) holders.set(sid, teacherOf(MFAI, sid)[0]!)
    for (const [sid, f] of holders) await post('/api/hod/unassign', { subjectId: 'PAIR-23MA1304', facultyId: f, sectionIds: [sid] })
    const dry = await post('/api/hod/auto-assign', { semester: 'III', subjectId: 'PAIR-23MA1304', dryRun: true })
    expect(dry.status).toBe(200)
    expect(dry.body.subjects).toEqual([expect.objectContaining({ subjectId: 'PAIR-23MA1304', open: 2, periodsPerSection: 6, perSectionLabel: 'MFAI 5T + QAP 1T' })])
    const plan = await post('/api/hod/apply-plan', { semester: 'III', subjectId: 'PAIR-23MA1304', allocations: [{ facultyId: 'FAC-062', sectionCount: 2 }], override: true })
    expect(plan.status).toBe(201)
    for (const sid of ['Y2-K', 'Y2-L']) { expect(teacherOf(MFAI, sid)).toEqual(['FAC-062']); expect(teacherOf(QAP, sid)).toEqual(['FAC-062']) }
  })

  it('pairing ICS + TSP II with different teachers: the HOD picks who keeps both (default: the ICS teacher), in one change', async () => {
    const pv = await post('/api/setup/subject-pairs/preview', { subjectIds: [ICS, TSP] })
    expect(pv.status).toBe(200)
    expect(pv.body.conflicts.map((c: any) => c.sectionId)).toEqual(['Y2-D', 'Y2-E', 'Y2-G', 'Y2-H'])
    const e = pv.body.conflicts.find((c: any) => c.sectionId === 'Y2-E')
    expect(e.defaultFacultyId).toBe(teacherOf(ICS, 'Y2-E')[0])
    const tspE = teacherOf(TSP, 'Y2-E')[0]!
    const icsD = teacherOf(ICS, 'Y2-D')[0]!

    // a wrong choice is refused and nothing changes
    const bad = await post('/api/setup/subject-pairs', { subjectIds: [ICS, TSP], keep: { 'Y2-E': 'FAC-010' } })
    expect(bad.status).toBe(400)
    expect(db().subjectPairs?.some(p => p.subjectIds.includes(ICS))).toBe(false)

    const r = await post('/api/setup/subject-pairs', { subjectIds: [ICS, TSP], keep: { 'Y2-E': tspE } })
    expect(r.status).toBe(201)
    expect(r.body.changedSections).toBe(4)
    expect(teacherOf(ICS, 'Y2-E')).toEqual([tspE]); expect(teacherOf(TSP, 'Y2-E')).toEqual([tspE])   // HOD's pick
    expect(teacherOf(ICS, 'Y2-D')).toEqual([icsD]); expect(teacherOf(TSP, 'Y2-D')).toEqual([icsD])   // default: A's teacher

    // FAC-025 chose ICS (1) and TSP (2): one choice of the pair now
    expect(db().facultyPreferences.filter(p => p.facultyId === 'FAC-025' && (p.subjectId === ICS || p.subjectId === TSP)).map(p => p.subjectId)).toEqual([ICS])
    // HOD Accept preferences shows it as one subject "A + B"
    const hp = (await call('/api/hod/preferences?semester=III')).body
    const pref = hp.preferences.find((p: any) => p.facultyId === 'FAC-025' && p.subjectId === ICS)
    expect(pref).toMatchObject({ unitId: 'PAIR-23AD1301', subjectCode: '23AD1301 + 23ES1311', deliveryType: 'PAIR' })
    expect(hp.demand.some((d: any) => d.subjectId === TSP)).toBe(false)
  })

  it('teachers see the pair as one option and a batch naming both counts once against the limit', async () => {
    const T = 'FAC-012'
    const f = db().faculty.find(x => x.id === T)!
    f.allocationExperience = 11   // mid band: 2 choices, 1 per year
    db().facultyPreferences = db().facultyPreferences.filter(p => p.facultyId !== T && p.subjectId !== MFAI)   // room in the pair's quota
    const tt = await login(T)
    const cat = (await call('/api/faculty/subjects?semester=III', {}, tt)).body.subjects
    const a = cat.find((s: any) => s.id === MFAI), b = cat.find((s: any) => s.id === QAP)
    expect(a.pair).toMatchObject({ id: 'PAIR-23MA1304', short: 'MFAI + QAP' })
    expect(a.pair.members.map((m: any) => m.load)).toEqual(['5T', '1T'])
    expect(b.pairedWith).toBe(MFAI)

    const r = await post('/api/faculty/preferences/submit', { items: [{ subjectId: QAP, preferenceRank: 1 }, { subjectId: MFAI, preferenceRank: 2 }] }, tt)
    expect(r.status).toBe(200)
    expect(r.body.preferences.map((p: any) => [p.subjectId, p.preferenceRank])).toEqual([[MFAI, 1]])
  })

  it('workload PDF rows and the allocation Excel show the pair as "A + B"', async () => {
    const d = db()
    const teachers = buildWorkload({ sections: d.sections, subjects: d.subjects, sectionSubjects: d.sectionSubjects, teachingAssignments: d.teachingAssignments, faculty: d.faculty, subjectPairs: d.subjectPairs }, ['III'])
    const t = teachers.find(x => x.facultyId === 'FAC-062')!
    const row = t.subjects.find(s => s.code === '23MA1304 + 23HS1302')!
    expect(row.members?.map(m => m.code)).toEqual(['23MA1304', '23HS1302'])
    expect(row.per[0]!.label).toBe('MFAI 5T + QAP 1T')
    expect(row.theory).toBe(6 * row.sections.length)
    expect(t.subjects.some(s => s.code === '23MA1304' || s.code === '23HS1302')).toBe(false)
    const ics = teachers.flatMap(x => x.subjects).find(s => s.code === '23AD1301 + 23ES1311')!
    expect(ics.per[0]!.label).toBe('ICS 4T + TSP LAB 2T')

    const subs = new Map(d.subjects.map(s => [s.id, s]))
    expect(optionTitle(MFAI, subs, indexPairs(d.subjectPairs ?? []))).toBe('23MA1304 + 23HS1302 – Mathematical Foundations for Artificial Intelligence + Quantitative Aptitude Practices III')
    const wb = await buildAllocationWorkbook({ faculty: d.faculty, subjects: d.subjects, preferences: d.facultyPreferences, results: [], cycle: 'ODD', academicYear: '2026-27', semester: 'III', subjectPairs: d.subjectPairs })
    const texts: string[] = []
    wb.getWorksheet('Preferences')!.eachRow(r => r.eachCell(c => { texts.push(c.text) }))
    expect(texts.some(x => x.includes('23MA1304 + 23HS1302 – Mathematical Foundations'))).toBe(true)
  })

  it('a paired subject keeps its semester; unpairing keeps every assignment; deleting a member removes the pair', async () => {
    const legacy = await call(`/api/subjects/${QAP}`, { method: 'PUT', body: JSON.stringify({ code: '23HS1302', name: 'Quantitative Aptitude Practices III', deliveryType: 'THEORY', category: 'HUMANITIES' }) })
    expect(legacy.status).toBe(409); expect(legacy.body.error).toBe('SUBJECT_PAIRED')

    const rows = JSON.stringify(db().teachingAssignments)
    const un = await del('/api/setup/subject-pairs/PAIR-23MA1304')
    expect(un.status).toBe(200)
    expect(JSON.stringify(db().teachingAssignments)).toBe(rows)
    expect(db().facultyPreferences.some(p => p.facultyId === 'FAC-012' && p.subjectId === MFAI)).toBe(true)   // pair choice -> choice of A
    const board = (await call('/api/hod/assign-board?semester=III')).body
    expect(board.subjects.some((s: any) => s.subjectId === MFAI)).toBe(true)
    expect(board.subjects.some((s: any) => s.subjectId === QAP)).toBe(true)

    // ICS + TSP is still paired; deleting TSP removes the pair, ICS stays. The list also contains automatic
    // theory+lab groups, so only assert about this manual pair (and that the removed one is gone).
    const afterUnpair = (await call('/api/setup/subject-pairs')).body
    expect(afterUnpair.some((p: any) => p.id === 'PAIR-23AD1301')).toBe(true)
    expect(afterUnpair.some((p: any) => p.id === 'PAIR-23MA1304')).toBe(false)
    expect((await del(`/api/setup/subjects/${TSP}`)).status).toBe(200)
    const afterDelete = (await call('/api/setup/subject-pairs')).body
    expect(afterDelete.some((p: any) => p.id === 'PAIR-23AD1301' || p.subjectIds.includes(ICS) || p.subjectIds.includes(TSP))).toBe(false)
    expect(db().subjects.some(s => s.id === ICS)).toBe(true)
  })

  it('unpairing an automatic theory+lab pair permanently keeps it unpaired', async () => {
    // Check initial pairs
    const before = (await call('/api/setup/subject-pairs')).body as any[]
    const autoPair = before.find((p: any) => p.id === 'PAIR-23AD1701')
    if (autoPair) {
      const res = await del(`/api/setup/subject-pairs/${autoPair.id}`)
      expect(res.status).toBe(200)

      // Fetch again -> must not reappear
      const after = (await call('/api/setup/subject-pairs')).body as any[]
      expect(after.some((p: any) => p.id === 'PAIR-23AD1701')).toBe(false)
    }
  })
})
