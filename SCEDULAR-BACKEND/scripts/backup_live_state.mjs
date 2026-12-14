/**
 * Write a read-only snapshot of the live Postgres `app_state` document.
 *
 * Usage:
 *   node scripts/backup_live_state.mjs
 *
 * The file is the raw state object, the same shape used by the restore scripts
 * and by the live_state_backup_*.json files already in data/.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const here = path.dirname(fileURLToPath(import.meta.url))
const backend = path.resolve(here, '..')
const envFile = path.join(backend, '.env')
const envText = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : ''
const envUrl = /^DATABASE_URL=(.*)$/m.exec(envText)?.[1]?.trim().replace(/^["']|["']$/g, '')
const connectionString = process.env.DATABASE_URL ?? envUrl
if (!connectionString) throw new Error('DATABASE_URL not found in the environment or SCEDULAR-BACKEND/.env')

const pool = new pg.Pool({ connectionString, ssl: { rejectUnauthorized: false } })
try {
  const { rows } = await pool.query('SELECT state, version FROM app_state WHERE id = 1')
  if (rows.length === 0) throw new Error('app_state row id=1 not found')
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const file = path.join(backend, 'data', `live_state_backup_${stamp}.json`)
  fs.writeFileSync(file, JSON.stringify(rows[0].state, null, 2))
  console.log(JSON.stringify({ file, version: rows[0].version }, null, 2))
} finally {
  await pool.end()
}
