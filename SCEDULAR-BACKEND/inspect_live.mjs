import pg from 'pg'
import fs from 'node:fs'
const { Pool } = pg

const env = fs.readFileSync(new URL('../SCEDULAR-BACKEND/.env', import.meta.url), 'utf8')
const url = /^DATABASE_URL=(.*)$/m.exec(env)?.[1]?.trim().replace(/^["']|["']$/g, '')
if (!url) throw new Error('DATABASE_URL not found')
const pool = new Pool({ connectionString: url, ssl: { rejectUnauthorized: false } })

async function main() {
  const cols = await pool.query("SELECT column_name, data_type FROM information_schema.columns WHERE table_name='app_state' ORDER BY ordinal_position")
  console.log('app_state columns:', cols.rows)
  const rows = await pool.query('SELECT * FROM app_state')
  console.log('rows:', rows.rows.map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'string' && v.length > 80 ? v.slice(0, 80) + '…' : v]))))
  const row = rows.rows[0]
  const raw = row.state ?? row.data
  const data = typeof raw === 'string' ? JSON.parse(raw) : raw
  console.log('keys:', Object.keys(data))
  for (const key of ['subjects', 'sections', 'sectionSubjects', 'faculty', 'labs', 'teachingAssignments', 'facultyPreferences']) {
    console.log(`${key}: ${Array.isArray(data[key]) ? data[key].length : typeof data[key]}`)
  }
  for (const sem of ['II', 'IV', 'VI', 'VIII']) {
    const subs = (data.subjects ?? []).filter(s => s.semester === sem)
    const total = subs.reduce((n, s) => n + (s.theoryPeriods ?? 0) + (s.labPeriods ?? 0), 0)
    console.log(`\n=== SEM ${sem}: ${subs.length} subjects, raw total ${total}`)
    for (const s of subs) console.log(` ${s.code} | ${s.name} | ${s.deliveryType} | ${s.category} | T${s.theoryPeriods} L${s.labPeriods} | ltp=${JSON.stringify(s.ltp)}`)
    const secs = (data.sections ?? []).filter(x => x.semester === sem)
    console.log(` sections(${sem}):`, secs.map(x => x.id).join(', '))
  }
  const evenSecs = (data.sections ?? []).filter(s => ['II','IV','VI','VIII'].includes(s.semester))
  console.log('\nEven-sem sections:', evenSecs.map(s => `${s.id}(${s.semester},${s.studentCount ?? '-'})`).join(', '))
  const sem2Offs = (data.sectionSubjects ?? []).filter(o => (data.subjects ?? []).find(s => s.id === o.subjectId)?.semester === 'II')
  console.log('Sem II offerings:', sem2Offs.length)
  await pool.end()
}
main().catch(e => { console.error(e); process.exit(1) })
