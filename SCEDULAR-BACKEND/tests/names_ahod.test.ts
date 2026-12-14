import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { app } from '../src/app.js'
import { getLocalDb } from '../src/db/localDb.js'
import fs from 'node:fs'
import path from 'node:path'
import * as backend from '../src/utils/names.js'
import * as frontend from '../../SCEDULAR-FRONTEND/src/utils/names.js'
const { compareNames, effectiveAhodId } = backend
import type { Server } from 'node:http'

// One table for both sides: the frontend copy of the rule (SCEDULAR-FRONTEND/src/utils/names.ts) must give the same keys/order.
const SIDES = [['backend', backend], ['frontend', frontend]] as const
const KEYS: [string, string][] = [
  ['Dr.R.JEGAN', 'jegan r'],
  ['DR.T.KALAICHELVI', 'kalaichelvi t'],
  ['Dr.S.MALATHI', 'malathi s'],
  ['dr.s.malathi', 'malathi s'],                      // lower-case title
  ['MRS.BABISHA A', 'babisha a'],                     // trailing initial
  ['Mrs.D.K.Geriyaasakthi', 'geriyaasakthi d k'],
  ['Dr. C. BHARANI DHARAN', 'bharani dharan c'],
  ['DR. T. SELVA BANU PRIYA', 'selva banu priya t'],
  ['Mrs.Anitha Florence', 'anitha florence'],
  ['Mr.M.VETRISELVAN', 'vetriselvan m'],
  ['Dr.M.S MAHARAJAN', 'maharajan m s'],
  ['Mrs.MEGALA . M', 'megala m'],
  ['  Mrs.  D.K.  Geriyaasakthi ', 'geriyaasakthi d k'], // double spaces
  ['Prof S KUMAR', 'kumar s'],
  ['Miss.R.DEVI', 'devi r'],
  ['DRISHYA K', 'drishya k'],                         // "Dr" is a title only with a dot or a space after it
  ['Teacher 10', 'teacher 10'],                       // digits are not initials
  ['A. B.', 'a b'],                                   // only initials: sorts by them
  ['Dr.', 'dr.'],                                     // only a title: its own text
]

describe('teacher name order', () => {
  for (const [side, n] of SIDES) {
    it(`${side}: sort key = real name, then initials; titles ignored`, () => {
      for (const [raw, key] of KEYS) expect(n.nameSortKey(raw), raw).toBe(key)
    })

    it(`${side}: A to Z by the real name, not the initial; ties by initials; numbers as numbers`, () => {
      const names = ['Dr.S.MALATHI', 'Mr.B.ARUN', 'DR.A.JOSHI', 'Ms.c.devi', 'Teacher 10', 'Teacher 2', 'Dr.A.ANBU', 'Mrs.Z.KAVITHA', 'Dr.M.KAVITHA', 'Mrs.J.ANITHA', 'Mrs.Anitha Florence']
      expect([...names].sort(n.compareNames)).toEqual([
        'Dr.A.ANBU', 'Mrs.J.ANITHA', 'Mrs.Anitha Florence', 'Mr.B.ARUN', 'Ms.c.devi', 'DR.A.JOSHI', 'Dr.M.KAVITHA', 'Mrs.Z.KAVITHA', 'Dr.S.MALATHI', 'Teacher 2', 'Teacher 10',
      ])
      // a late initial no longer pulls a name down: "Z. ABEL" comes before "A. ZARA"
      expect(['Dr.A.ZARA', 'Dr.Z.ABEL'].sort(n.compareNames)).toEqual(['Dr.Z.ABEL', 'Dr.A.ZARA'])
    })
  }

  it('the live teacher list sorts by the real name (read-only), the same on both sides', () => {
    const file = path.resolve(__dirname, '../data/scedular_local_db.json')
    if (!fs.existsSync(file)) return
    const names: string[] = (JSON.parse(fs.readFileSync(file, 'utf8')).faculty ?? []).map((f: any) => f.name)
    const sorted = [...names].sort(backend.compareNames)
    expect([...names].sort(frontend.compareNames)).toEqual(sorted)
    // the real-name part never goes backwards down the list
    const real = (x: string) => backend.nameSortKey(x).split(' ').filter(w => w.length > 1).join(' ')
    for (let i = 1; i < sorted.length; i++) expect(real(sorted[i - 1]).localeCompare(real(sorted[i]), 'en', { numeric: true, sensitivity: 'base' }), `${sorted[i - 1]} / ${sorted[i]}`).toBeLessThanOrEqual(0)
    // anchors from the department list, when present
    const before = (a: string, b: string) => { if (names.includes(a) && names.includes(b)) expect(sorted.indexOf(a), `${a} before ${b}`).toBeLessThan(sorted.indexOf(b)) }
    before('MS.T.ANGELINE', 'Mrs.Anitha Florence')
    before('Mrs.Anitha Florence', 'MRS.BABISHA A')
    before('Dr. C. BHARANI DHARAN', 'Mrs.D.K.Geriyaasakthi')
    before('Mrs.D.K.Geriyaasakthi', 'Dr.R.JEGAN')
    before('Dr.R.JEGAN', 'Dr.S.MALATHI')
    before('DR. T. SELVA BANU PRIYA', 'Mr.M.VETRISELVAN')
    before('Mr.M.VETRISELVAN', 'Dr.C.VIVEK')
  })

  it('AHOD defaults to the JOSHI record until the flag is set on anyone', () => {
    const list = [{ id: 'H', name: 'Dr.S.MALATHI', role: 'HOD' }, { id: 'J', name: 'Dr.A.JOSHI' }, { id: 'K', name: 'Dr.K.X' }]
    expect(effectiveAhodId(list)).toBe('J')
    expect(effectiveAhodId(list.map(f => (f.id === 'K' ? { ...f, ahod: true } : f)))).toBe('K')
    expect(effectiveAhodId(list.map(f => (f.id === 'J' ? { ...f, ahod: false } : f)))).toBeNull()   // cleared on purpose: no default
  })
})

describe('AHOD flag over the API', () => {
  let server: Server
  let baseUrl = ''
  let token = ''
  const call = async (path: string, init: RequestInit = {}) => {
    const res = await fetch(`${baseUrl}${path}`, { ...init, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } })
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any }
  }
  const patch = (id: string, b: any) => call(`/api/setup/faculty/${id}`, { method: 'PATCH', body: JSON.stringify(b) })

  beforeAll(async () => {
    await new Promise<void>(r => { server = app.listen(0, () => { baseUrl = `http://localhost:${(server.address() as any).port}`; r() }) })
    const res = await fetch(`${baseUrl}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ facultyId: 'FAC-001', password: 'SCEDULAR_AIDS' }) })
    token = ((await res.json()) as any).token
  })
  afterAll(async () => {
    for (const f of getLocalDb().faculty) delete (f as any).ahod
    await new Promise<void>(r => server.close(() => r()))
  })

  it('GET /faculty is in name order and marks Dr.A.JOSHI as AHOD by default', async () => {
    const r = await call('/api/faculty')
    expect(r.status).toBe(200)
    const names: string[] = r.body.map((f: any) => f.name)
    expect(names).toEqual([...names].sort(compareNames))
    expect(r.body.filter((f: any) => f.ahod).map((f: any) => f.id)).toEqual(['FAC-002'])
  })

  it('the HOD moves and clears the AHOD; only one at a time; the HOD cannot be AHOD', async () => {
    expect((await patch('FAC-003', { ahod: true })).status).toBe(200)
    let r = await call('/api/faculty')
    expect(r.body.filter((f: any) => f.ahod).map((f: any) => f.id)).toEqual(['FAC-003'])
    expect((await patch('FAC-003', { ahod: false })).status).toBe(200)
    r = await call('/api/faculty')
    expect(r.body.filter((f: any) => f.ahod)).toEqual([])   // no fallback to the default once cleared
    expect((await patch('FAC-001', { ahod: true })).status).toBe(400)
  })
})
