import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest'
import { app } from '../src/app.js'
import {
  getFaculty,
  resetWorkflowStateRepo,
  setCurrentAcademicCycle,
  upsertFaculty,
} from '../src/db/repo.js'
import type { Server } from 'node:http'

let server: Server
let baseUrl: string

const PASSWORD = 'SCEDULAR_AIDS'
const HOD = 'FAC-001'
const LAB_TEACHER = 'FAC-002'

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const addr = server.address()
      if (addr && typeof addr === 'object') baseUrl = `http://localhost:${addr.port}`
      resolve()
    })
  })
})

beforeEach(async () => {
  await resetWorkflowStateRepo()
  await setCurrentAcademicCycle('ODD')
  const teacher = await getFaculty(LAB_TEACHER)
  if (teacher) await upsertFaculty({ ...teacher, designation: 'AP LI' })
})

afterAll(async () => {
  await resetWorkflowStateRepo()
  await setCurrentAcademicCycle('ODD')
  await new Promise<void>((resolve) => {
    if (server) server.close(() => resolve())
    else resolve()
  })
})

async function login(facultyId: string) {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ facultyId, password: PASSWORD }),
  })
  const body: any = await res.json().catch(() => ({}))
  return { status: res.status, body, token: body?.token as string }
}

async function authed(path: string, token: string | null | undefined, init: RequestInit = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers || {}),
    },
  })
  const body: any = await res.json().catch(() => ({}))
  return { status: res.status, body }
}

describe('Lab-room preferences and assignment', () => {
  it('a lab instructor submits rooms, the HOD sees the choices, and assigning updates the lab in-charges', async () => {
    const { token: facultyToken } = await login(LAB_TEACHER)
    expect(facultyToken).toBeTruthy()

    const roomsRes = await authed('/api/faculty/lab-rooms?semester=III', facultyToken)
    expect(roomsRes.status).toBe(200)
    expect(roomsRes.body.isLabInstructor).toBe(true)
    expect(roomsRes.body.rooms.length).toBeGreaterThan(0)
    const [first, second] = roomsRes.body.rooms

    const submit = await authed('/api/faculty/lab-preferences/submit', facultyToken, {
      method: 'POST',
      body: JSON.stringify({
        items: [
          { labId: first.id, semester: 'III', preferenceRank: 1 },
          { labId: second.id, semester: 'III', preferenceRank: 2 },
        ],
      }),
    })
    expect(submit.status).toBe(200)
    expect(submit.body.preferences).toHaveLength(2)
    expect(submit.body.preferences.every((p: any) => p.status === 'SUBMITTED')).toBe(true)

    // A submitted batch is locked: editing again is refused.
    const again = await authed('/api/faculty/lab-preferences/draft', facultyToken, {
      method: 'POST',
      body: JSON.stringify({ items: [{ labId: first.id, semester: 'III', preferenceRank: 1 }] }),
    })
    expect(again.status).toBe(409)

    const { token: hodToken } = await login(HOD)
    const hodRes = await authed('/api/hod/lab-preferences?semester=III', hodToken)
    expect(hodRes.status).toBe(200)
    const room = hodRes.body.rooms.find((r: any) => r.id === first.id)
    expect(room).toBeTruthy()
    const choice = room.interested.find((p: any) => p.facultyId === LAB_TEACHER)
    expect(choice).toBeTruthy()
    expect(choice.rank).toBe(1)

    const approve = await authed(`/api/hod/lab-preferences/${choice.id}/review`, hodToken, {
      method: 'POST',
      body: JSON.stringify({ status: 'APPROVED' }),
    })
    expect(approve.status).toBe(200)
    expect(approve.body.preference.status).toBe('APPROVED')

    const assign = await authed('/api/hod/lab-assign', hodToken, {
      method: 'POST',
      body: JSON.stringify({ labId: first.id, facultyId: LAB_TEACHER }),
    })
    expect(assign.status).toBe(200)
    expect(assign.body.lab.incharges.some((i: any) => i.facultyId === LAB_TEACHER)).toBe(true)

    // The same assignment is what Settings → Lab rooms shows.
    const labs = await authed('/api/labs', hodToken)
    expect(labs.status).toBe(200)
    const saved = (labs.body.labs ?? labs.body).find((l: any) => l.id === first.id)
    expect(saved.labIncharges).toContain(LAB_TEACHER)
  })

  it('rejects choices from faculty without a lab-instructor designation', async () => {
    const teacher = await getFaculty('FAC-003')
    if (teacher) await upsertFaculty({ ...teacher, designation: 'Professor' })
    const { token } = await login('FAC-003')
    expect(token).toBeTruthy()
    const res = await authed('/api/faculty/lab-preferences/draft', token, {
      method: 'POST',
      body: JSON.stringify({ items: [] }),
    })
    expect(res.status).toBe(403)
    expect(res.body.error).toBe('LAB_INSTRUCTOR_ONLY')
  })
})
