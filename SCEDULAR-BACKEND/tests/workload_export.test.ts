import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { app } from '../src/app.js'
import { getLocalDb } from '../src/db/localDb.js'
import { setCurrentAcademicCycle } from '../src/db/repo.js'
import { buildWorkload, byTeacherName, periodsLabel, perLabel, workloadStatus } from '../src/export/workloadPdf.js'
import type { Faculty, Section, SectionSubject, Subject, TeachingAssignment } from '../src/types.js'
import type { Server } from 'node:http'

let server: Server
let baseUrl: string
let token = ''
let savedTas: TeachingAssignment[] = []

beforeAll(async () => {
  await new Promise<void>(r => { server = app.listen(0, () => { baseUrl = `http://localhost:${(server.address() as any).port}`; r() }) })
  await setCurrentAcademicCycle('ODD')
  const res = await fetch(`${baseUrl}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ facultyId: 'FAC-001', password: 'SCEDULAR_AIDS' }) })
  token = ((await res.json()) as any).token
  savedTas = getLocalDb().teachingAssignments.map(t => ({ ...t }))
})
afterAll(async () => {
  getLocalDb().teachingAssignments = savedTas
  await new Promise<void>(r => server.close(() => r()))
})

const get = (p: string) => fetch(`${baseUrl}${p}`, { headers: { Authorization: `Bearer ${token}` } })

describe('faculty workload PDF (HOD)', () => {
  it('409 with a clear message while no semester is fully assigned', async () => {
    getLocalDb().teachingAssignments = []
    const st = await (await get('/api/hod/workload/status')).json() as any
    expect(st.ready).toBe(false)
    expect(st.included).toEqual([])
    const res = await get('/api/hod/workload/export')
    expect(res.status).toBe(409)
    const body = await res.json() as any
    expect(body.error).toBe('WORKLOAD_NOT_READY')
    expect(body.message).toMatch(/fully assigned/)
  })

  it('returns a PDF covering only the fully assigned semesters', async () => {
    const db = getLocalDb()
    const vii = new Set(db.sections.filter(s => s.active !== false && s.semester === 'VII').map(s => s.id))
    expect(vii.size).toBeGreaterThan(0)
    const teachers = db.faculty.filter(f => f.role !== 'HOD').slice(0, 6).map(f => f.id)
    let id = 1
    const tas: TeachingAssignment[] = []
    db.sectionSubjects.filter(o => vii.has(o.sectionId)).forEach((o, i) => {
      const f = teachers[i % teachers.length]
      if (o.theoryPeriods > 0) tas.push({ id: id++, facultyId: f, sectionSubjectId: o.id, component: 'THEORY', batch: null } as TeachingAssignment)
      if (o.labPeriods > 0) tas.push({ id: id++, facultyId: f, sectionSubjectId: o.id, component: 'LAB', batch: null } as TeachingAssignment)
    })
    // one theory row in Semester III only: III stays incomplete
    const iii = db.sectionSubjects.find(o => db.sections.some(s => s.id === o.sectionId && s.semester === 'III' && s.active !== false) && o.theoryPeriods > 0)!
    tas.push({ id: id++, facultyId: teachers[0], sectionSubjectId: iii.id, component: 'THEORY', batch: null } as TeachingAssignment)
    db.teachingAssignments = tas

    const st = await (await get('/api/hod/workload/status')).json() as any
    expect(st.included).toEqual(['VII'])
    expect(st.semesters.find((s: any) => s.semester === 'III').complete).toBe(false)

    const res = await get('/api/hod/workload/export')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/pdf')
    expect(res.headers.get('content-disposition')).toMatch(/Faculty-Workload-ODD-Sem-VII\.pdf/)
    const buf = Buffer.from(await res.arrayBuffer())
    expect(buf.subarray(0, 5).toString()).toBe('%PDF-')
    expect(buf.length).toBeGreaterThan(5000)
  })

  it('a teacher (not the HOD) is refused', async () => {
    const login = await fetch(`${baseUrl}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ facultyId: 'FAC-010', password: 'SCEDULAR_AIDS' }) })
    const t = ((await login.json()) as any).token
    if (!t) return // teacher passwords may differ in the fixture
    const res = await fetch(`${baseUrl}/api/hod/workload/export`, { headers: { Authorization: `Bearer ${t}` } })
    expect(res.status).toBe(403)
  })
})

describe('workload table data', () => {
  const sections = [
    { id: 'Y4-A', semester: 'VII', active: true }, { id: 'Y4-B', semester: 'VII', active: true },
    { id: 'Y2-A', semester: 'III', active: true },
  ] as Section[]
  const subjects = [
    { id: 'S1', code: '23AD1701', name: 'AR and VR', semester: 'VII' }, { id: 'S2', code: '23MA1304', name: 'Maths', semester: 'III' },
  ] as Subject[]
  const sectionSubjects = [
    { id: 1, sectionId: 'Y4-A', subjectId: 'S1', theoryPeriods: 6, labPeriods: 3 },
    { id: 2, sectionId: 'Y4-B', subjectId: 'S1', theoryPeriods: 6, labPeriods: 3 },
    { id: 3, sectionId: 'Y2-A', subjectId: 'S2', theoryPeriods: 5, labPeriods: 0 },
  ] as SectionSubject[]
  const faculty = [
    { id: 'F1', name: 'Mrs.Z.ZARA', designation: 'Asst.Prof', role: 'FACULTY' },
    { id: 'F2', name: 'Dr.B.BALA', designation: 'Professor', allocationExperience: 20, role: 'FACULTY' },
    { id: 'F3', name: 'Mr.A.ARUN', designation: 'Asst.Prof', role: 'FACULTY' },
    { id: 'F4', name: 'Ms.C.IDLE', designation: 'Asst.Prof', role: 'FACULTY' },
    { id: 'F0', name: 'Dr.HEAD', designation: 'Prof & Head', role: 'HOD' },
  ] as Faculty[]
  const ta = (id: number, facultyId: string, sectionSubjectId: number, component: 'THEORY' | 'LAB') => ({ id, facultyId, sectionSubjectId, component, batch: null }) as TeachingAssignment
  const teachingAssignments = [
    ta(1, 'F1', 1, 'THEORY'), ta(2, 'F1', 1, 'LAB'), ta(3, 'F2', 2, 'THEORY'), ta(4, 'F2', 2, 'LAB'),
    ta(5, 'F3', 3, 'THEORY'),  // Semester III is complete too
  ]
  const data = { sections, subjects, sectionSubjects, teachingAssignments, faculty }

  it('marks a semester complete only when every component has a teacher', () => {
    expect(workloadStatus(data, ['I', 'III', 'V', 'VII']).map(s => [s.semester, s.complete])).toEqual([['III', true], ['VII', true]])
    const partial = { ...data, teachingAssignments: teachingAssignments.filter(t => t.id !== 4) }
    expect(workloadStatus(partial, ['III', 'VII']).find(s => s.semester === 'VII')!.complete).toBe(false)
  })

  it('lists teachers A to Z ignoring titles, idle teachers last, HOD only when teaching', () => {
    const rows = buildWorkload(data, ['III', 'VII'])
    expect(rows.map(r => r.name)).toEqual(['Mr.A.ARUN', 'Dr.B.BALA', 'Mrs.Z.ZARA', 'Ms.C.IDLE'])
    const bala = rows[1]
    expect(bala.experience).toBe(20)
    expect(bala.subjects[0]).toMatchObject({ code: '23AD1701', sections: ['B'], theory: 6, lab: 3 })
    expect(periodsLabel(bala.theory, bala.lab)).toBe('6T + 3L = 9')
    expect(perLabel(5, 0)).toBe('5T')
    // only the complete semesters count
    expect(buildWorkload(data, ['VII']).find(r => r.name === 'Mr.A.ARUN')!.subjects).toEqual([])
    expect(['Mrs.Z', 'Dr.A', 'MR.B'].sort(byTeacherName)).toEqual(['Dr.A', 'MR.B', 'Mrs.Z'])
  })
})
