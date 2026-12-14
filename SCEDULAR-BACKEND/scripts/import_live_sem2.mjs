/**
 * Copy the missing Semester II sections and offerings from the local database
 * into the live Postgres `app_state` row.
 *
 * The live state already has the Sem II subjects but no first-year sections.
 * The local state has the ten Y1S2 sections and their 120 offerings, so this
 * script adds only those missing rows. It never touches faculty, preferences,
 * teaching assignments or existing odd/other-semester data.
 *
 * Usage:
 *   node scripts/import_live_sem2.mjs            # plan only
 *   node scripts/import_live_sem2.mjs --apply    # back up and write
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const here = path.dirname(fileURLToPath(import.meta.url))
const backend = path.resolve(here, '..')
const apply = process.argv.includes('--apply')
const localFile = path.join(backend, 'data', 'scedular_local_db.json')
const local = JSON.parse(fs.readFileSync(localFile, 'utf8'))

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

  const localSections = (local.sections ?? []).filter(s => s.semester === 'II')
  const localSectionIds = new Set(localSections.map(s => s.id))
  if (localSections.length === 0) throw new Error('No Semester II sections in the local database')
  const existingSectionIds = new Set((live.sections ?? []).map(s => s.id))
  const sectionsToAdd = localSections.filter(s => !existingSectionIds.has(s.id))

  const liveSubjectByCode = new Map((live.subjects ?? []).map(s => [s.code, s]))
  const localSubjectById = new Map((local.subjects ?? []).map(s => [s.id, s]))
  const localOfferings = (local.sectionSubjects ?? []).filter(o => localSectionIds.has(o.sectionId))
  const existingOfferKeys = new Set((live.sectionSubjects ?? []).map(o => `${o.sectionId}\u0000${o.subjectId}`))
  const offeringsToAdd = []
  const missingSubjects = new Set()
  // A live section that already exists (not expected today) is still filled.
  for (const o of localOfferings) {
    const localSubject = localSubjectById.get(o.subjectId)
    if (!localSubject) continue
    const liveSubject = liveSubjectByCode.get(localSubject.code)
    if (!liveSubject) { missingSubjects.add(localSubject.code); continue }
    const key = `${o.sectionId}\u0000${liveSubject.id}`
    if (existingOfferKeys.has(key)) continue
    existingOfferKeys.add(key)
    offeringsToAdd.push({
      sectionId: o.sectionId,
      subjectId: liveSubject.id,
      theoryPeriods: o.theoryPeriods ?? 0,
      labPeriods: o.labPeriods ?? 0,
      labBlockLength: o.labBlockLength ?? null,
    })
  }
  if (missingSubjects.size > 0) throw new Error(`Live is missing subjects: ${[...missingSubjects].join(', ')}`)

  const maxSectionSubjectId = Math.max(0, ...(live.sectionSubjects ?? []).map(o => Number(o.id) || 0))
  const nextId = Math.max(Number(live.nextSectionSubjectId) || 1, maxSectionSubjectId + 1)
  const addedOfferings = offeringsToAdd.map((o, i) => ({ id: nextId + i, ...o }))

  const summary = {
    apply,
    version,
    sectionsToAdd: sectionsToAdd.map(s => s.id),
    offeringsToAdd: addedOfferings.length,
    nextSectionSubjectId: nextId + addedOfferings.length,
    sem2SectionsBefore: (live.sections ?? []).filter(s => s.semester === 'II').length,
    sem2SectionsAfter: (live.sections ?? []).filter(s => s.semester === 'II').length + sectionsToAdd.length,
    sem2OfferingsBefore: (live.sectionSubjects ?? []).filter(o => (live.sections ?? []).some(s => s.id === o.sectionId && s.semester === 'II')).length,
    sem2OfferingsAfter: (live.sectionSubjects ?? []).filter(o => (live.sections ?? []).some(s => s.id === o.sectionId && s.semester === 'II')).length + addedOfferings.length,
  }
  console.log(JSON.stringify(summary, null, 2))

  if (!apply) {
    await client.query('ROLLBACK')
  } else {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const backup = path.join(backend, 'data', `live_state_backup_${stamp}.json`)
    fs.writeFileSync(backup, JSON.stringify(live, null, 2))
    live.sections = [...(live.sections ?? []), ...sectionsToAdd]
    live.sectionSubjects = [...(live.sectionSubjects ?? []), ...addedOfferings]
    live.nextSectionSubjectId = summary.nextSectionSubjectId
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
