/**
 * Add the shared lab-room pool to the live Postgres `app_state` row.
 *
 * This only touches `labMappings`: every active lab is made a candidate room
 * for each lab subject that has active sections in Sem II, IV or VI. It never
 * changes faculty, preferences, assignments, sections or subjects.
 *
 * Usage:
 *   node scripts/pool_live_even_lab_rooms.mjs            # plan only
 *   node scripts/pool_live_even_lab_rooms.mjs --apply    # back up and write
 *
 * The script backs up the whole live state before the UPDATE and uses the
 * state version in the WHERE clause so a concurrent write cannot be clobbered.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const here = path.dirname(fileURLToPath(import.meta.url))
const backend = path.resolve(here, '..')
const apply = process.argv.includes('--apply')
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
  const db = rows[0].state
  const EVEN = new Set(['II', 'IV', 'VI'])
  const subjectsById = new Map((db.subjects ?? []).map(s => [s.id, s]))
  const activeEvenSectionIds = new Set((db.sections ?? [])
    .filter(s => s.active !== false && EVEN.has(s.semester))
    .map(s => s.id))
  const labSubjectIds = new Set((db.sectionSubjects ?? [])
    .filter(o => activeEvenSectionIds.has(o.sectionId))
    .map(o => o.subjectId)
    .filter(id => {
      const subject = subjectsById.get(id)
      return !!subject && EVEN.has(subject.semester) && Number(subject.labPeriods) > 0
    }))
  const activeLabs = (db.labs ?? []).filter(l => l.active !== false)
  if (activeLabs.length === 0) throw new Error('No active labs found')

  const has = new Set((db.labMappings ?? []).map(m => `${m.labId}\u0000${m.subjectId}\u0000${m.sectionId ?? ''}`))
  const mappings = [...(db.labMappings ?? [])]
  let added = 0
  for (const subjectId of [...labSubjectIds].sort()) {
    for (const lab of activeLabs) {
      const key = `${lab.id}\u0000${subjectId}\u0000`
      if (has.has(key)) continue
      has.add(key)
      mappings.push({ labId: lab.id, sectionId: null, subjectId })
      added++
    }
  }

  const summary = {
    apply,
    version,
    evenLabSubjects: labSubjectIds.size,
    activeLabs: activeLabs.length,
    mappingsAdded: added,
    mappingsBefore: mappings.length - added,
    mappingsAfter: mappings.length,
  }
  console.log(JSON.stringify(summary, null, 2))

  if (!apply || added === 0) {
    await client.query('ROLLBACK')
  } else {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const backup = path.join(backend, 'data', `live_state_backup_${stamp}.json`)
    fs.writeFileSync(backup, JSON.stringify(db, null, 2))
    db.labMappings = mappings
    const updated = await client.query(
      'UPDATE app_state SET state = $1::jsonb, version = version + 1, updated_at = now() WHERE id = 1 AND version = $2',
      [JSON.stringify(db), version],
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
