/** HOD Excel of teachers' subject choices with past results (Accept preferences tab). Own database file. */
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Server } from 'node:http'
import ExcelJS from 'exceljs'

const DB = path.join(os.tmpdir(), `scedular-allocxlsx-${process.pid}-${Date.now()}.json`)
process.env.SCEDULAR_DB_FILE = DB
process.env.MAIL_TRANSPORT = 'json'
for (const k of ['GROQ_API_KEY', 'GROK_API_KEY', 'XAI_API_KEY', 'LLM_API_KEY']) process.env[k] = ''

let server: Server, base = '', hod = ''
async function call(p: string, token: string, init: RequestInit = {}) {
  const res = await fetch(`${base}/api${p}`, { ...init, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) } })
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any }
}
const post = (p: string, t: string, b: unknown) => call(p, t, { method: 'POST', body: JSON.stringify(b) })
const login = async (id: string, pw: string) => (await post('/auth/login', '', { facultyId: id, password: pw })).body.token as string
async function download(q = '') {
  const res = await fetch(`${base}/api/hod/allocation/export.xlsx${q}`, { headers: { Authorization: `Bearer ${hod}` } })
  return { status: res.status, type: res.headers.get('content-type'), disposition: res.headers.get('content-disposition'), buf: Buffer.from(await res.arrayBuffer()) }
}

const ids: Record<string, string> = {}
let teacherToken = ''
beforeAll(async () => {
  const { app } = await import('../src/app.js')
  await new Promise<void>(r => { server = app.listen(0, () => { base = `http://localhost:${(server.address() as any).port}`; r() }) })
  hod = await login('FAC-001', 'SCEDULAR_AIDS')
  const local = await import('../src/db/localDb.js')
  local.resetToBlankDb()
  // added out of name order on purpose; "Dr." must not decide the order
  for (const [key, name, designation, exp] of [['c', 'Mrs.C.Chitra', 'Assistant Professor', 4], ['a', 'Dr.A.Arun', 'Professor', 20], ['b', 'Mr.B.Bala', 'Associate Professor', 1]] as const) {
    const t = await post('/setup/faculty', hod, { name, designation, allocationExperience: exp })
    ids[key] = t.body.facultyId
    if (key === 'a') teacherToken = await login(t.body.facultyId, t.body.password)
  }
  await post('/setup/sections', hod, { semester: 'V', count: 3 })
  const s1 = await post('/setup/subjects', hod, { code: 'CS3501', name: 'Compiler Design', semester: 'V', deliveryType: 'THEORY', theoryPeriods: 3, labPeriods: 0 })
  const s2 = await post('/setup/subjects', hod, { code: 'CS3591', name: 'Computer Networks', semester: 'V', deliveryType: 'THEORY', theoryPeriods: 3, labPeriods: 0 })
  const s3 = await post('/setup/subjects', hod, { code: 'AD3301', name: 'Data Exploration and Visualization', semester: 'III', deliveryType: 'THEORY', theoryPeriods: 3, labPeriods: 0 })
  const db = local.getLocalDb()
  db.currentAcademicCycle = 'ODD'
  const now = new Date().toISOString()
  let id = 1
  const pref = (facultyId: string, subjectId: string, semester: string, rank: number, status: any) => ({ id: id++, facultyId, subjectId, academicYear: semester === 'V' ? 'Year 3' : 'Year 2', semester, preferenceRank: rank, requestedSections: 1, labConfirmed: false, status, createdAt: now, updatedAt: now })
  db.facultyPreferences = [
    pref(ids.a!, s2.body.id, 'V', 2, 'SUBMITTED'), pref(ids.a!, s1.body.id, 'V', 1, 'APPROVED'), pref(ids.a!, s3.body.id, 'III', 3, 'REJECTED'),
    pref(ids.c!, s3.body.id, 'III', 1, 'SUBMITTED'),
    pref(ids.b!, s2.body.id, 'V', 1, 'DRAFT'), // drafts are not shown
  ]
  // past odd (2025-26) and past even results for Arun, entered by the HOD
  const { academicYearOf } = await import('../src/utils/pastTerms.js')
  const cur = academicYearOf(), y = Number(cur.slice(0, 4)), prev = `${y - 1}-${String(y).slice(2)}`
  expect((await post('/faculty/results', hod, { facultyId: ids.a, academicYear: prev, semester: 'V', subjectId: s1.body.id, sections: ['B', 'D'], passPercent: 92.5 })).status).toBe(201)
  expect((await post('/faculty/results', hod, { facultyId: ids.a, academicYear: prev, semester: 'IV', subjectName: 'Operating Systems', subjectCode: 'CS3451', sections: ['A'], passPercent: 81 })).status).toBe(201)
  expect((await post('/faculty/results', hod, { facultyId: ids.a, academicYear: prev, semester: 'VI', subjectName: 'Deep Learning', sections: ['C'], passPercent: 70 })).status).toBe(201)
})
afterAll(async () => {
  await new Promise<void>(r => server.close(() => r()))
  for (const f of [DB, `${DB}.tmp`]) if (fs.existsSync(f)) fs.unlinkSync(f)
})

const text = (v: ExcelJS.CellValue): string =>
  v == null ? '' : typeof v === 'object' && 'richText' in v ? v.richText.map(r => r.text).join('') : String(v)

describe('GET /api/hod/allocation/export.xlsx', () => {
  it('is HOD only and checks the semester', async () => {
    expect((await fetch(`${base}/api/hod/allocation/export.xlsx`, { headers: { Authorization: `Bearer ${teacherToken}` } })).status).toBe(403)
    expect((await fetch(`${base}/api/hod/allocation/export.xlsx`)).status).toBe(401)
    expect((await download('?semester=IV')).status).toBe(400) // even semester outside the odd cycle
  })

  it('returns a styled workbook: title, frozen header, one merged two-row block per teacher in name order', async () => {
    const d = await download()
    expect(d.status).toBe(200)
    expect(d.type).toContain('spreadsheetml')
    expect(d.disposition).toMatch(/Teacher-Preferences-Odd-.*\.xlsx/)
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(d.buf as any)
    const ws = wb.getWorksheet('Preferences')!
    expect(ws).toBeTruthy()
    expect(text(ws.getCell('A1').value)).toContain('PANIMALAR')
    expect(text(ws.getCell('A3').value)).toMatch(/Teacher subject preferences – Odd semester \d{4}-\d{2}/)
    expect([1, 2, 3, 4, 5].map(c => text(ws.getRow(6).getCell(c).value))).toEqual(['Faculty', 'Past semesters – subject details', 'Pass %', 'Option 1', 'Options 2, 3'])
    expect(ws.getCell('A6').font?.bold).toBe(true)
    expect((ws.getCell('A6').fill as any)?.fgColor?.argb).toBeTruthy()
    expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 6 })
    expect(ws.pageSetup.orientation).toBe('landscape')
    expect(ws.pageSetup.fitToWidth).toBe(1)

    // name order ignores titles: Arun, Bala, Chitra (the HOD is left out)
    const names = [7, 9, 11].map(r => text(ws.getCell(r, 1).value).split('\n')[0])
    expect(names).toEqual(['Dr.A.Arun', 'Mr.B.Bala', 'Mrs.C.Chitra'])
    expect(text(ws.getCell(13, 1).value)).toBe('')

    // faculty and option 1 merged over the two rows of each block; past columns are not
    for (const r of [7, 9, 11]) {
      expect(ws.getCell(r + 1, 1).isMerged).toBe(true)
      expect(ws.getCell(r + 1, 1).master.address).toBe(`A${r}`)
      expect(ws.getCell(r + 1, 4).master.address).toBe(`D${r}`)
      expect(ws.getCell(r + 1, 2).isMerged).toBe(false)
      // no line between the two rows of a teacher, a line round the block
      expect(ws.getCell(r, 2).border?.bottom).toBeUndefined()
      expect(ws.getCell(r + 1, 2).border?.top).toBeUndefined()
      expect(ws.getCell(r, 2).border?.top?.style).toBe('thin')
      expect(ws.getCell(r + 1, 2).border?.bottom?.style).toBe('thin')
    }

    // Arun: designation and experience, past results with pass %, options in rank order with status
    const a = text(ws.getCell('A7').value)
    expect(a).toContain('Professor'); expect(a).toContain('Experience: 20 years')
    expect(text(ws.getCell('B7').value)).toMatch(/Odd \d{4}-\d{2}: CS3501 CD \(Sem V\) – sections B, D/)
    expect(text(ws.getCell('C7').value)).toBe('92.5%')
    const even = text(ws.getCell('B8').value).split('\n')
    expect(even).toHaveLength(2)
    expect(even[0]).toContain('CS3451 OS (Sem IV) – section A')
    expect(even[1]).toContain('DL (Sem VI) – section C')
    expect(text(ws.getCell('C8').value)).toBe('81%\n70%')
    expect(text(ws.getCell('D7').value)).toBe('CS3501 – Compiler Design\nSemester V · Approved')
    expect(text(ws.getCell('E7').value)).toBe('CS3591 – Computer Networks\nSemester V · Waiting for review')
    expect(text(ws.getCell('E8').value)).toBe('AD3301 – Data Exploration and Visualization\nSemester III · Rejected')

    // Bala only has a draft: shown as no preference; no results
    expect(text(ws.getCell('A9').value)).toContain('Experience: 1 year')
    expect(text(ws.getCell('D9').value)).toBe('No preference submitted')
    expect(text(ws.getCell('B9').value)).toMatch(/no results entered/)
    expect(text(ws.getCell('C9').value)).toBe('–')
  })

  it('semester filter keeps teachers who chose a subject of that semester', async () => {
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load((await download('?semester=III')).buf as any)
    const ws = wb.getWorksheet('Preferences')!
    expect(text(ws.getCell('A3').value)).toContain('Semester III')
    expect([7, 9].map(r => text(ws.getCell(r, 1).value).split('\n')[0])).toEqual(['Dr.A.Arun', 'Mrs.C.Chitra'])
    expect(text(ws.getCell('A11').value)).toBe('')
  })
})
