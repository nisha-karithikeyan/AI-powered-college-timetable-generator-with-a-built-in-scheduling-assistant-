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

async function setMaxConsec(n: number | null) {
  const { setScheduleConfig, getScheduleConfig } = await import('../src/db/repo.js')
  const cfg = await getScheduleConfig()
  await setScheduleConfig({ ...cfg, maxConsecutiveTheoryPeriods: n })
}

async function generate(sem: string) {
  const { getSemesterReadinessStatus } = await import('../src/db/repo.js')
  const scopes = (await getSemesterReadinessStatus()).filter((r: any) => r.canGenerate && r.semester === sem).map((r: any) => ({ year: r.year, semester: r.semester }))
  if (scopes.length === 0) return null
  const { generateTimetable } = await import('../src/solver/pipeline.js')
  return generateTimetable(scopes)
}

function auditConsecutive(assignments: any[], limit: number): string[] {
  const bad: string[] = []
  const GROUPS = [[1, 2, 3], [4, 5], [6, 7, 8]]
  const byFacultyDay = new Map<string, number[]>()
  for (const a of assignments) {
    if (a.blockType !== 'THEORY') continue
    const key = `${a.facultyId}:${a.day}`
    const periods = byFacultyDay.get(key) ?? []
    for (let p = a.startPeriod; p <= a.endPeriod; p++) periods.push(p)
    byFacultyDay.set(key, periods)
  }
  for (const [fdKey, rawPeriods] of byFacultyDay) {
    const periods = [...new Set(rawPeriods)].sort((a, b) => a - b)
    for (const group of GROUPS) {
      const inGroup = periods.filter(p => group.includes(p))
      let run = 0, prev = -2
      for (const p of inGroup) {
        if (p === prev + 1) run++; else run = 1
        if (run > limit) bad.push(`${fdKey}: ${run} consecutive theory at P${p} in group [${group.join(',')}]`)
        prev = p
      }
    }
  }
  return bad
}

describe('consecutive theory period constraint', () => {
  it('config roundtrip: maxConsecutiveTheoryPeriods is persisted', async () => {
    await setMaxConsec(2)
    const { getScheduleConfig } = await import('../src/db/repo.js')
    const cfg = await getScheduleConfig()
    expect(cfg.maxConsecutiveTheoryPeriods).toBe(2)
  })

  it('with limit=2: Semester III has no 3+ consecutive theory periods for any faculty', async () => {
    await setMaxConsec(2)
    const r = await generate('III')
    if (!r) return
    if (r.status === 'GREEN') {
      const violations = auditConsecutive(r.assignments, 2)
      expect(violations).toEqual([])
    } else {
      expect(r.conflicts.length + (r.unscheduled?.length ?? 0)).toBeGreaterThan(0)
    }
  }, 60_000)

  it('with limit=null: solver still produces a result for Semester III', async () => {
    await setMaxConsec(null)
    const r = await generate('III')
    if (!r) return
    expect(['GREEN', 'YELLOW', 'RED']).toContain(r.status)
  }, 60_000)

  it('config API PUT accepts maxConsecutiveTheoryPeriods=3', async () => {
    const current = await (await api('/config')).json() as any
    const res = await api('/config', { method: 'PUT', body: JSON.stringify({ ...current, maxConsecutiveTheoryPeriods: 3 }) })
    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body.maxConsecutiveTheoryPeriods).toBe(3)
  })

  it('config API PUT accepts null (disables limit)', async () => {
    const current = await (await api('/config')).json() as any
    const res = await api('/config', { method: 'PUT', body: JSON.stringify({ ...current, maxConsecutiveTheoryPeriods: null }) })
    expect(res.status).toBe(200)
    const body = await res.json() as any
    expect(body.maxConsecutiveTheoryPeriods ?? null).toBeNull()
  })

  it('config API PUT rejects maxConsecutiveTheoryPeriods=9 (out of range)', async () => {
    const current = await (await api('/config')).json() as any
    const res = await api('/config', { method: 'PUT', body: JSON.stringify({ ...current, maxConsecutiveTheoryPeriods: 9 }) })
    expect(res.status).toBe(400)
  })
})
