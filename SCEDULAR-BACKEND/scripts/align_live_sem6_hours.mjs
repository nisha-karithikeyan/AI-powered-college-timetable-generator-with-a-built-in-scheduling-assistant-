/**
 * Align the three Semester VI papers that still carry the old 38-period values
 * in the live state with the 40-period curriculum already used by the local
 * database. Only subject hours and their section offerings are touched.
 *
 * Usage:
 *   node scripts/align_live_sem6_hours.mjs            # plan only
 *   node scripts/align_live_sem6_hours.mjs --apply    # back up and write
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const here = path.dirname(fileURLToPath(import.meta.url))
const backend = path.resolve(here, '..')
const apply = process.argv.includes('--apply')
const local = JSON.parse(fs.readFileSync(path.join(backend, 'data', 'scedular_local_db.json'), 'utf8'))
const CODES = ['23CS1908', '23IT1923', '23ME1006']

const envFile = path.join(backend, '.env')
const envText = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : ''
const envUrl = /^DATABASE_URL=(.*)$/m.exec(envText)?.[1]?.trim().replace(/^["']|["']$/g, '')
const connectionString = process.env.DATABASE_URL ?? envUrl
if (!connectionString) throw new Error('DATABASE_URL not found in the environment or SCEDULAR-BACKEND/.env')

const pool = new pg.Pool({ connectionString, ssl: { rejectUnauthorized: false } })
const client = await pool.connect()
try {
  await client.query('BEGIN')
  const { rows } = await client.query('SELECT state, version FROM app_state WHERE id = 1 FOR UPDATE')
  if (rows.length === 0) throw new Error('app_state row id=1 not found')
  const version = rows[0].version
  const live = rows[0].state
  const original = structuredClone(live)
  const changes = []
  for (const code of CODES) {
    const localSubject = local.subjects.find(s => s.code === code)
    const liveSubject = live.subjects.find(s => s.code === code)
    if (!localSubject || !liveSubject) throw new Error(`Subject ${code} not found in both states`)
    const before = { theoryPeriods: liveSubject.theoryPeriods, labPeriods: liveSubject.labPeriods }
    const after = { theoryPeriods: localSubject.theoryPeriods, labPeriods: localSubject.labPeriods }
    if (before.theoryPeriods !== after.theoryPeriods || before.labPeriods !== after.labPeriods) {
      changes.push({ code, subjectId: liveSubject.id, before, after })
    }
    liveSubject.theoryPeriods = after.theoryPeriods
    liveSubject.labPeriods = after.labPeriods
    for (const offering of live.sectionSubjects.filter(o => o.subjectId === liveSubject.id)) {
      const localOffering = local.sectionSubjects.find(o => o.sectionId === offering.sectionId && o.subjectId === localSubject.id)
      offering.theoryPeriods = localOffering?.theoryPeriods ?? after.theoryPeriods
      offering.labPeriods = localOffering?.labPeriods ?? after.labPeriods
      offering.labBlockLength = localOffering?.labBlockLength ?? offering.labBlockLength ?? null
    }
  }

  const semesterTotals = (d) => {
    const secs = d.sections.filter(s => s.semester === 'VI' && s.active !== false)
    const ids = new Set(secs.map(s => s.id))
    return [...new Set(secs.map(s => {
      const offerings = d.sectionSubjects.filter(o => o.sectionId === s.id && ids.has(o.sectionId))
      return offerings.reduce((n, o) => n + (o.theoryPeriods || 0) + (o.labPeriods || 0), 0)
    }))]
  }
  const summary = {
    apply,
    version,
    changes,
    sem6PeriodsBefore: semesterTotals(original),
    sem6PeriodsAfter: semesterTotals(live),
  }
  console.log(JSON.stringify(summary, null, 2))

  if (!apply || changes.length === 0) {
    await client.query('ROLLBACK')
  } else {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const backup = path.join(backend, 'data', `live_state_backup_${stamp}.json`)
    fs.writeFileSync(backup, JSON.stringify(original, null, 2))
    const updated = await client.query(
      'UPDATE app_state SET state = $1::jsonb, version = version + 1, updated_at = now() WHERE id = 1 AND version = $2',
      [JSON.stringify(live), version],
    )
    if (updated.rowCount !== 1) throw new Error(`app_state changed while updating (expected version ${version}); nothing written`)
    await client.query('COMMIT')
    console.log(`Backup: ${backup}`)
    console.log(`Live state version is now ${version + 1}`)
  }
} catch (error) {
  await client.query('ROLLBACK').catch(() => {})
  throw error
} finally {
  client.release()
  await pool.end()
}
