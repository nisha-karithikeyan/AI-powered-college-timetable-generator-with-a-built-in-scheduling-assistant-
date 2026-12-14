import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Server } from 'node:http'

let server: Server, base = ''
beforeAll(async () => {
  const { app } = await import('../src/app.js')
  await new Promise<void>(res => { server = app.listen(0, () => { base = `http://127.0.0.1:${(server.address() as any).port}`; res() }) })
})
afterAll(() => new Promise<void>(res => server.close(() => res())))

describe('assistant route', () => {
  it('needs a session', async () => {
    const r = await fetch(base + '/api/assistant/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }) })
    expect(r.status).toBe(401)
  })
  it('rejects a conversation that does not end with a question', async () => {
    const login = await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ facultyId: 'FAC-001', password: 'SCEDULAR_AIDS' }) })).json() as any
    const r = await fetch(base + '/api/assistant/chat', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${login.token}` }, body: JSON.stringify({ messages: [{ role: 'assistant', content: 'hello' }] }) })
    expect(r.status).toBe(400)
  })
  it('the HOD toggle switches the assistant off for teachers only', async () => {
    const { listFaculty } = await import('../src/db/repo.js')
    const { setFacultyPassword } = await import('../src/auth/passwords.js')
    const t = (await listFaculty()).find(f => f.role !== 'HOD')!
    await setFacultyPassword(t.id, 'Teacher-pass-1')
    const tok = async (id: string, pw: string) => (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ facultyId: id, password: pw }) })).json() as any).token
    const [hod, teacher] = [await tok('FAC-001', 'SCEDULAR_AIDS'), await tok(t.id, 'Teacher-pass-1')]
    const h = (token: string) => ({ 'content-type': 'application/json', authorization: `Bearer ${token}` })
    const cur = await (await fetch(base + '/api/hod/allocation-settings', { headers: h(hod) })).json() as any
    const set = (on: boolean) => fetch(base + '/api/hod/allocation-settings', { method: 'POST', headers: h(hod), body: JSON.stringify({ config: { ...cur.config, facultyAiEnabled: on } }) })
    try {
      await set(false)
      expect((await (await fetch(base + '/api/assistant/status', { headers: h(teacher) })).json() as any).enabled).toBe(false)
      expect((await (await fetch(base + '/api/assistant/status', { headers: h(hod) })).json() as any).enabled).toBe(true)
      const r = await fetch(base + '/api/assistant/chat', { method: 'POST', headers: h(teacher), body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }) })
      expect(r.status).toBe(403)
      await set(true)
      expect((await (await fetch(base + '/api/assistant/status', { headers: h(teacher) })).json() as any).enabled).toBe(true)
    } finally { await set(cur.config.facultyAiEnabled ?? true) }
  })

  it('querySubjects returns all lab subjects and passes completeness self-check', async () => {
    const { querySubjects } = await import('../src/ai/assistant.js')
    const res = await querySubjects({ hasLabPeriods: true })

    expect(res.completenessCheck.status).toBe('PASSED')
    expect(res.totalMatching).toBe(res.completenessCheck.independentGroundTruthCount)
    expect(res.completenessCheck.returnedCount).toBe(res.completenessCheck.independentGroundTruthCount)
    expect(res.totalMatching).toBeGreaterThan(0)

    // Verify all returned subjects have lab periods
    for (const s of res.subjects) {
      expect(s.hasLabPeriods).toBe(true)
      expect(s.labPeriods).toBeGreaterThan(0)
      expect(s.labBlockLength).toBeGreaterThan(0)
    }

    // Now test against the full 8-semester syllabus (scedular_local_db.json)
    const fs = await import('node:fs')
    const path = await import('node:path')
    const prodDbPath = path.resolve(process.cwd(), 'data/scedular_local_db.json')
    if (fs.existsSync(prodDbPath)) {
      const prodDb = JSON.parse(fs.readFileSync(prodDbPath, 'utf8'))
      const prodRes = await querySubjects({ hasLabPeriods: true }, { subjects: prodDb.subjects, ss: prodDb.sectionSubjects })

      // In the full curriculum (scedular_local_db.json), there are exactly 29 subjects with lab periods (labPeriods > 0)
      // (17 standalone LAB subjects + 12 INTEGRATED subjects). Pure theory subjects (labPeriods = 0) are excluded.
      expect(prodRes.totalMatching).toBe(29)
      expect(prodRes.completenessCheck.status).toBe('PASSED')
      expect(prodRes.completenessCheck.independentGroundTruthCount).toBe(29)

      // Machine Learning Theory (23AD1401) is pure theory (labPeriods = 0) -> must NOT be in lab subjects
      const mlTheory = prodRes.subjects.find(s => s.code === '23AD1401')
      expect(mlTheory).toBeUndefined()

      // Machine Learning Laboratory (23AD1411) is the actual lab -> MUST be present
      const mlLab = prodRes.subjects.find(s => s.code === '23AD1411')
      expect(mlLab).toBeDefined()
      expect(mlLab?.deliveryType).toBe('LAB')
      expect(mlLab?.labPeriods).toBe(3)
      expect(mlLab?.labBlockLength).toBe(3)
      expect(mlLab?.ltpFormatted).toBe('0-0-3')

      // Computer Vision (23AD1605)
      const cv = prodRes.subjects.find(s => s.code === '23AD1605')
      expect(cv).toBeDefined()
      expect(cv?.name).toBe('Computer Vision')
      expect(cv?.deliveryType).toBe('INTEGRATED')
      expect(cv?.semester).toBe('VI')
      expect(cv?.labPeriods).toBe(3)
      expect(cv?.labBlockLength).toBe(3)
      expect(cv?.ltpFormatted).toBe('3-0-2')

      // AI in Robotics (23AD1606)
      const rob = prodRes.subjects.find(s => s.code === '23AD1606')
      expect(rob).toBeDefined()
      expect(rob?.name).toBe('AI in Robotics')
      expect(rob?.deliveryType).toBe('INTEGRATED')
      expect(rob?.semester).toBe('VI')
      expect(rob?.labPeriods).toBe(3)
      expect(rob?.labBlockLength).toBe(3)
      expect(rob?.ltpFormatted).toBe('3-0-2')

      // Sem VI specifically has 5 lab courses (2 standalone LAB + 3 INTEGRATED)
      const sem6 = await querySubjects({ semester: 'VI', hasLabPeriods: true }, { subjects: prodDb.subjects, ss: prodDb.sectionSubjects })
      expect(sem6.totalMatching).toBe(5)
      const sem6Codes = sem6.subjects.map(s => s.code)
      expect(sem6Codes).toContain('23AD1605') // Computer Vision (Theory+Lab)
      expect(sem6Codes).toContain('23AD1606') // AI in Robotics (Theory+Lab)
      expect(sem6Codes).toContain('23AD1611') // Deep Learning Lab
      expect(sem6Codes).toContain('23ES1611') // Technical Skill Practices V
      expect(sem6Codes).toContain('23IT1923') // .NET Full Stack (Theory+Lab)

      // Sem IV integratedOnly query: Only 23AD1404 (System Software and OS) is integrated; ML Theory & ML Lab are not
      const sem4Integrated = await querySubjects({ semester: 'IV', integratedOnly: true }, { subjects: prodDb.subjects, ss: prodDb.sectionSubjects })
      expect(sem4Integrated.totalMatching).toBe(1)
      expect(sem4Integrated.subjects[0].code).toBe('23AD1404')
      expect(sem4Integrated.subjects[0].name).toBe('System Software and Operating Systems')
      expect(sem4Integrated.subjects[0].labPeriods).toBe(2)
      expect(sem4Integrated.subjects[0].labBlockLength).toBe(2)
      expect(sem4Integrated.subjects[0].ltpFormatted).toBe('2-0-2')
    }
  })
})
