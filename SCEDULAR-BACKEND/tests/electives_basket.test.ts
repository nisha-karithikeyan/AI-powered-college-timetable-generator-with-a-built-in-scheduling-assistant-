import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Server } from 'node:http'
import { app } from '../src/app.js'
import { listSubjects, listSections, listSectionSubjects } from '../src/db/repo.js'
import { ELECTIVE_SEMESTERS, electiveBasketConflicts } from '../src/utils/electiveBasket.js'
import type { ElectiveBasket, Section, Subject } from '../src/types.js'

let server: Server
let base = ''
let token = ''

beforeAll(async () => {
  await new Promise<void>(resolve => {
    server = app.listen(0, () => {
      base = `http://localhost:${(server.address() as any).port}`
      resolve()
    })
  })

  const loginRes = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ facultyId: 'FAC-001', password: 'SCEDULAR_AIDS' })
  })
  const json = await loginRes.json()
  token = json.token
})

afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()))
})

const post = (body: unknown) =>
  fetch(`${base}/api/setup/electives-basket`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  })

describe('Electives Basket API (/api/setup/electives-basket)', () => {
  it('rejects semesters without electives (e.g. Sem III)', async () => {
    const res = await post({
      semester: 'III',
      groups: [{ name: 'Group 1', sectionIds: ['SEC-1'], choices: { OPEN_ELECTIVE: ['SUB-1'] } }],
    })
    expect(res.status).toBe(400)
    expect((await res.json()).message).toMatch(/semesters with electives/)
  })

  it('includes Sem IV (Open Elective I)', () => {
    expect(ELECTIVE_SEMESTERS).toContain('IV')
  })

  it('saves two groups that take different Professional Elective papers', async () => {
    const allSubjects = await listSubjects()
    const allSections = await listSections()
    const byCode = new Map(allSubjects.map(s => [s.code, s]))
    const paper = (code: string) => {
      const subject = byCode.get(code)
      expect(subject, `sample DB should contain ${code}`).toBeTruthy()
      return subject!
    }
    const sem7Sections = allSections.filter(s => s.semester === 'VII').sort((a, b) => a.id.localeCompare(b.id))
    expect(sem7Sections.length).toBeGreaterThanOrEqual(4)
    const mid = Math.ceil(sem7Sections.length / 2)
    const group1 = sem7Sections.slice(0, mid).map(s => s.id)
    const group2 = sem7Sections.slice(mid).map(s => s.id)

    const res = await post({
      semester: 'VII',
      groups: [
        { id: 'g1', name: 'Group 1', sectionIds: group1, choices: { PROFESSIONAL_ELECTIVE: [paper('23AD1908').id, paper('23IT1906').id] } },
        { id: 'g2', name: 'Group 2', sectionIds: group2, choices: { PROFESSIONAL_ELECTIVE: [paper('23AD1907').id, paper('23IT1905').id] } },
      ],
    })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.success).toBe(true)
    expect(body.groups).toHaveLength(2)
    expect(body.groups[0].choices.PROFESSIONAL_ELECTIVE).toHaveLength(2)

    const offerings = await listSectionSubjects()
    const offered = (subjectId: string) => new Set(offerings.filter(o => o.subjectId === subjectId).map(o => o.sectionId))
    expect([...offered(paper('23AD1908').id)].sort()).toEqual([...group1].sort())
    expect([...offered(paper('23IT1906').id)].sort()).toEqual([...group1].sort())
    expect([...offered(paper('23AD1907').id)].sort()).toEqual([...group2].sort())
    expect([...offered(paper('23IT1905').id)].sort()).toEqual([...group2].sort())

    const getRes = await fetch(`${base}/api/setup/electives-basket?semester=VII`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(getRes.status).toBe(200)
    const saved = await getRes.json()
    expect(saved.saved).toBe(true)
    expect(saved.groups).toHaveLength(2)
  })

  it('refuses a paper shared by two groups when different papers are available', async () => {
    const allSubjects = await listSubjects()
    const allSections = await listSections()
    const byCode = new Map(allSubjects.map(s => [s.code, s]))
    const sem7Sections = allSections.filter(s => s.semester === 'VII').sort((a, b) => a.id.localeCompare(b.id))
    const mid = Math.ceil(sem7Sections.length / 2)
    const res = await post({
      semester: 'VII',
      groups: [
        { name: 'Group 1', sectionIds: sem7Sections.slice(0, mid).map(s => s.id), choices: { PROFESSIONAL_ELECTIVE: [byCode.get('23AD1908')!.id, byCode.get('23IT1906')!.id] } },
        { name: 'Group 2', sectionIds: sem7Sections.slice(mid).map(s => s.id), choices: { PROFESSIONAL_ELECTIVE: [byCode.get('23AD1908')!.id, byCode.get('23IT1905')!.id] } },
      ],
    })
    expect(res.status).toBe(400)
    expect((await res.json()).message).toMatch(/more than one group|different paper/)
  })

  it('refuses a section placed in two groups', async () => {
    const allSubjects = await listSubjects()
    const allSections = await listSections()
    const paper = allSubjects.find(s => s.code === '23AD1908')!
    const sem7Sections = allSections.filter(s => s.semester === 'VII')
    const res = await post({
      semester: 'VII',
      groups: [
        { name: 'Group 1', sectionIds: [sem7Sections[0].id], choices: { PROFESSIONAL_ELECTIVE: [paper.id] } },
        { name: 'Group 2', sectionIds: [sem7Sections[0].id, sem7Sections[1].id], choices: { PROFESSIONAL_ELECTIVE: [paper.id] } },
      ],
    })
    expect(res.status).toBe(400)
    expect((await res.json()).message).toMatch(/more than one group/)
  })
})

describe('electiveBasketConflicts', () => {
  const subject = (id: string, code: string, category: string, semester: string): Subject => ({
    id, code, name: code, category, semester, deliveryType: 'THEORY', theoryPeriods: 3, labPeriods: 0,
  })
  const subjects = [
    subject('A', 'PE-A', 'PROFESSIONAL_ELECTIVE', 'VI'),
    subject('B', 'PE-B', 'PROFESSIONAL_ELECTIVE', 'VI'),
    subject('C', 'PE-C', 'PROFESSIONAL_ELECTIVE', 'VI'),
    subject('X', 'OE-X', 'OPEN_ELECTIVE', 'VI'),
  ]
  const sections: Section[] = [
    { id: 'S1', name: 'S1', year: 'Year 3', semester: 'VI', active: true } as Section,
    { id: 'S2', name: 'S2', year: 'Year 3', semester: 'VI', active: true } as Section,
  ]
  const basket: ElectiveBasket = {
    semester: 'VI',
    updatedAt: '2026-01-01T00:00:00.000Z',
    groups: [
      { id: 'g1', name: 'Group 1', sectionIds: ['S1'], choices: { PROFESSIONAL_ELECTIVE: ['A'], OPEN_ELECTIVE: ['X'] } },
      { id: 'g2', name: 'Group 2', sectionIds: ['S2'], choices: { PROFESSIONAL_ELECTIVE: ['B'], OPEN_ELECTIVE: ['X'] } },
    ],
  }

  it('accepts offerings that exactly match the saved groups', () => {
    const conflicts = electiveBasketConflicts({
      basket, subjects, sections,
      sectionSubjects: [
        { id: 1, sectionId: 'S1', subjectId: 'A', theoryPeriods: 3, labPeriods: 0, labBlockLength: null },
        { id: 2, sectionId: 'S1', subjectId: 'X', theoryPeriods: 3, labPeriods: 0, labBlockLength: null },
        { id: 3, sectionId: 'S2', subjectId: 'B', theoryPeriods: 3, labPeriods: 0, labBlockLength: null },
        { id: 4, sectionId: 'S2', subjectId: 'X', theoryPeriods: 3, labPeriods: 0, labBlockLength: null },
      ],
    })
    expect(conflicts).toEqual([])
  })

  it('reports an unselected paper still offered to a group', () => {
    const conflicts = electiveBasketConflicts({
      basket, subjects, sections,
      sectionSubjects: [
        { id: 1, sectionId: 'S1', subjectId: 'A', theoryPeriods: 3, labPeriods: 0, labBlockLength: null },
        { id: 2, sectionId: 'S1', subjectId: 'C', theoryPeriods: 3, labPeriods: 0, labBlockLength: null },
        { id: 3, sectionId: 'S1', subjectId: 'X', theoryPeriods: 3, labPeriods: 0, labBlockLength: null },
        { id: 4, sectionId: 'S2', subjectId: 'B', theoryPeriods: 3, labPeriods: 0, labBlockLength: null },
        { id: 5, sectionId: 'S2', subjectId: 'X', theoryPeriods: 3, labPeriods: 0, labBlockLength: null },
      ],
    })
    expect(conflicts.length).toBeGreaterThan(0)
    expect(conflicts[0].message).toMatch(/out of date|apply the groups again/i)
  })

  it('reports a chosen paper whose offering is missing', () => {
    const conflicts = electiveBasketConflicts({
      basket, subjects, sections,
      sectionSubjects: [
        { id: 1, sectionId: 'S1', subjectId: 'X', theoryPeriods: 3, labPeriods: 0, labBlockLength: null },
        { id: 3, sectionId: 'S2', subjectId: 'B', theoryPeriods: 3, labPeriods: 0, labBlockLength: null },
        { id: 4, sectionId: 'S2', subjectId: 'X', theoryPeriods: 3, labPeriods: 0, labBlockLength: null },
      ],
    })
    expect(conflicts.some(c => c.sectionId === 'S1' && /PE-A/.test(c.message))).toBe(true)
  })
})
