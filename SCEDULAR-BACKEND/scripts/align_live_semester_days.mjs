/**
 * Set the Semester VIII teaching days in the live schedule config.
 *
 * Semester VIII is a two-day project semester (Mon + Tue). The solver reads
 * `scheduleConfig.semesterDays`; without this entry it would spread the 16
 * periods over five days, which is not the department's timetable.
 *
 * Usage:
 *   node scripts/align_live_semester_days.mjs            # plan only
 *   node scripts/align_live_semester_days.mjs --apply    # back up and write
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const here = path.dirname(fileURLToPath(import.meta.url))
const backend = path.resolve(here, '..')
const apply = process.argv.includes('--apply')
const DAYS = ['MON', 'TUE']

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
  const before = live.scheduleConfig?.semesterDays?.VIII ?? null
  const after = { ...(live.scheduleConfig?.semesterDays ?? {}), VIII: DAYS }
  const changed = JSON.stringify(before) !== JSON.stringify(DAYS)
  live.scheduleConfig = { ...(live.scheduleConfig ?? {}), semesterDays: after }

  console.log(JSON.stringify({ apply, version, before, after, changed }, null, 2))

  if (!apply || !changed) {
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
