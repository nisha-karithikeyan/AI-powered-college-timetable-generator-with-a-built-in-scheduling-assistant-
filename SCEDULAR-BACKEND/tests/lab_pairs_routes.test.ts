import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Server } from 'node:http'

let server: Server, base = '', hod = ''
const J = () => ({ 'content-type': 'application/json', authorization: `Bearer ${hod}` })
const post = async (p: string, b: unknown) => { const r = await fetch(base + p, { method: 'POST', headers: J(), body: JSON.stringify(b) }); return { status: r.status, body: await r.json() as any } }
const get = async (p: string) => (await fetch(base + p, { headers: J() })).json() as Promise<any>
const del = async (p: string) => { const r = await fetch(base + p, { method: 'DELETE', headers: J() }); return { status: r.status, body: await r.json() as any } }

// Semester III: 23AD1311 and 23AD1312 are both 3-period labs, offered in the same 12 sections, with different teachers.
const A = 'SUB-23AD1311', B = 'SUB-23AD1312'

beforeAll(async () => {
  const { app } = await import('../src/app.js')
  await new Promise<void>(res => { server = app.listen(0, () => { base = `http://127.0.0.1:${(server.address() as any).port}`; res() }) })
  hod = (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ facultyId: 'FAC-001', password: 'SCEDULAR_AIDS' }) })).json() as any).token
})
afterAll(() => new Promise<void>(res => server.close(() => res())))

describe('Settings → Syllabus → paired labs', () => {
  it('previews the rotation: batch 1 takes A while batch 2 takes B, then they swap', async () => {
    const r = await post('/api/setup/lab-pairs/preview', { subjectIds: [A, B] })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ semester: 'III', sessions: ['A', 'B'], block: 3, rounds: 1 })
    expect(r.body.common.length).toBeGreaterThan(0)
    expect(r.body.sections[0].batch1).toBeGreaterThan(0)
    expect(r.body.sections[0].batch2).toBeGreaterThan(0)
    expect(r.body.sections[0].teachers.a.names.length).toBeGreaterThan(0)
    expect(r.body.sections[0].teachers.b.names.length).toBeGreaterThan(0)
  })

  it('creates, lists and removes the pair', async () => {
    expect((await post('/api/setup/lab-pairs', { subjectIds: [A, B] })).status).toBe(201)
    const list = await get('/api/setup/lab-pairs?semester=III')
    const pair = list.find((p: any) => p.subjectIds.includes(A) && p.subjectIds.includes(B))
    expect(pair).toBeTruthy()
    expect(pair.sessions).toEqual(['A', 'B'])
    expect((await get('/api/setup/lab-pairs')).some((p: any) => p.id === pair.id)).toBe(true)

    // a theory subject cannot be a lab, and a subject already in a rotation cannot join another one
    const theory = await post('/api/setup/lab-pairs', { subjectIds: [A, 'SUB-23AD1301'] })
    expect(theory.status).toBe(400)
    expect(theory.body.message).toMatch(/no lab periods/)
    const already = await post('/api/setup/lab-pairs', { subjectIds: [A, B] })
    expect(already.status).toBe(400)
    expect(already.body.message).toMatch(/already in a paired-lab rotation/)

    expect((await del(`/api/setup/lab-pairs/${encodeURIComponent(pair.id)}`)).status).toBe(200)
    expect((await get('/api/setup/lab-pairs?semester=III')).some((p: any) => p.id === pair.id)).toBe(false)
  })

  it('refuses two labs with different weekly loads', async () => {
    // 23AD1505 is a 2-period lab: valid in Sem V, so pairing it with a 3-period Sem III lab fails
    const r = await post('/api/setup/lab-pairs/preview', { subjectIds: ['SUB-23AD1505', A] })
    expect(r.status).toBe(400)
    expect(r.body.message).toMatch(/same semester|same weekly lab load/)
  })
})
