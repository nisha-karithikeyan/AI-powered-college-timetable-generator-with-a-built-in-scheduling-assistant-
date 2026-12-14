/**
 * Where the department's data is stored.
 *
 *  - file      (default, and whenever DATABASE_URL is empty): one JSON file, `data/scedular_local_db.json`.
 *  - postgres  (DATABASE_URL set): the SAME data as one JSON document in a table called `app_state`, plus profile pictures in
 *              `faculty_photos`. The application logic is identical in both modes (it works on the in-memory copy of the
 *              document), so everything tested locally behaves the same in the cloud.
 *
 * Several serverless instances may run at once, so the document carries a version number. Before each request an instance
 * checks the version and reloads if another instance changed the data; a save only succeeds if nobody saved in between
 * ("compare and swap"). A losing save is reported to the user as a conflict and never overwrites the newer data.
 */
import pg from 'pg'

/**
 * Which store to use, decided from the environment:
 *
 *   STORAGE=file      always the local JSON file
 *   STORAGE=postgres  always PostgreSQL (DATABASE_URL must be set)
 *   STORAGE=auto      (default) on a website (Vercel) PostgreSQL, on a computer the local file.
 *
 * So the same `.env` can hold the Neon link while a developer works on a laptop: on the laptop the local file is used and the
 * online data is never touched; on Vercel the link is used. `USE_LOCAL_DB=true` (the old switch) still forces the file.
 */
export function resolveStorage(env: NodeJS.ProcessEnv = process.env): { mode: 'file' | 'postgres'; reason: string; problem?: string } {
  const choice = (env.STORAGE ?? '').trim().toLowerCase()
  const url = (env.DATABASE_URL ?? '').trim()
  const hosted = Boolean(env.VERCEL || env.SCEDULAR_SITE === 'true')
  const need = (reason: string) => url
    ? { mode: 'postgres' as const, reason }
    : { mode: 'postgres' as const, reason, problem: 'DATABASE_URL is not set. Add the PostgreSQL (Neon) connection string to the environment variables of this deployment.' }
  // Vercel's filesystem is ephemeral and each serverless instance gets its own
  // copy. Never allow an inherited local-development switch to make a hosted
  // deployment appear to save data that will disappear on the next request.
  if (hosted) return need(env.VERCEL ? 'running on Vercel' : 'SCEDULAR_SITE=true')
  if (choice === 'file') return { mode: 'file', reason: 'STORAGE=file' }
  if (choice === 'postgres') return need('STORAGE=postgres')
  if (env.USE_LOCAL_DB === 'true') return { mode: 'file', reason: 'USE_LOCAL_DB=true' }
  return { mode: 'file', reason: 'running on a computer (the local file is used; DATABASE_URL is ignored unless STORAGE=postgres)' }
}

const resolved = resolveStorage()
export const storageMode: 'file' | 'postgres' = resolved.mode
export const storageInfo = resolved

export class ConflictError extends Error {
  constructor() { super('Someone else saved changes at the same moment. Your change was not saved; please try again.'); this.name = 'ConflictError' }
}

let pool: pg.Pool | null = null
export function sql(): pg.Pool {
  if (!pool) {
    const url = process.env.DATABASE_URL!
    const ssl = /sslmode=require/.test(url) || /neon\.tech/.test(url) ? { rejectUnauthorized: false } : undefined
    pool = new pg.Pool({ connectionString: url, ssl, max: Number(process.env.PG_POOL_MAX) || 3 })
  }
  return pool
}

const TABLES: Record<string, string> = {
  app_state: `CREATE TABLE app_state (
    id INTEGER PRIMARY KEY,
    version INTEGER NOT NULL,
    state JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  faculty_photos: `CREATE TABLE faculty_photos (
    faculty_id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  chat_conversations: `CREATE TABLE chat_conversations (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    name TEXT,
    description TEXT,
    photo_url TEXT,
    creator_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  chat_members: `CREATE TABLE chat_members (
    chat_id TEXT NOT NULL,
    faculty_id TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'MEMBER',
    joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_read_message_id TEXT,
    last_read_at TIMESTAMPTZ,
    PRIMARY KEY (chat_id, faculty_id)
  )`,
  chat_messages: `CREATE TABLE chat_messages (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL,
    sender_id TEXT NOT NULL,
    sender_name TEXT NOT NULL,
    text TEXT NOT NULL,
    sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    status TEXT NOT NULL DEFAULT 'SENT',
    attachment JSONB,
    read_by JSONB DEFAULT '{}'::jsonb
  )`,
  chat_attachments: `CREATE TABLE chat_attachments (
    id TEXT PRIMARY KEY,
    filename TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    uploaded_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  attachments: `CREATE TABLE attachments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    context_id TEXT,
    url TEXT NOT NULL,
    public_id TEXT NOT NULL,
    filename TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    uploaded_by TEXT NOT NULL,
    last_accessed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    is_expired BOOLEAN NOT NULL DEFAULT false,
    expired_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
}

/** Creates the tables when they are missing and runs migrations (safe to call on cold start). */
export async function initStorage(): Promise<void> {
  try {
    await sql().query('CREATE EXTENSION IF NOT EXISTS "pgcrypto";')
  } catch { /* ignore if already exists or permission disallowed */ }

  for (const [name, ddl] of Object.entries(TABLES)) {
    const have = await sql().query("SELECT 1 FROM information_schema.tables WHERE table_name = $1", [name])
    if (have.rows.length) continue
    try { await sql().query(ddl) } catch (err: any) { if (err?.code !== '42P07') throw err }   // 42P07: another instance created it first
  }

  // Drop obsolete base64 data column if legacy table exists
  try {
    await sql().query('ALTER TABLE chat_attachments DROP COLUMN IF EXISTS data;')
  } catch { /* ignore */ }
}

export async function readVersion(): Promise<number | null> {
  const { rows } = await sql().query('SELECT version FROM app_state WHERE id = 1')
  return rows[0] ? Number(rows[0].version) : null
}

export async function loadSnapshot(): Promise<{ version: number; state: any } | null> {
  const { rows } = await sql().query('SELECT version, state FROM app_state WHERE id = 1')
  return rows[0] ? { version: Number(rows[0].version), state: typeof rows[0].state === 'string' ? JSON.parse(rows[0].state) : rows[0].state } : null
}

/** Write the document. `expected === null` means "create it"; otherwise it must still be at that version. */
export async function saveSnapshot(state: unknown, expected: number | null): Promise<number> {
  const json = JSON.stringify(state)
  if (expected === null) {
    const r = await sql().query('INSERT INTO app_state (id, version, state) VALUES (1, 1, $1) ON CONFLICT (id) DO NOTHING RETURNING version', [json])
    if (!r.rows[0]) throw new ConflictError()
    return Number(r.rows[0].version)
  }
  const r = await sql().query('UPDATE app_state SET state = $1, version = version + 1, updated_at = now() WHERE id = 1 AND version = $2 RETURNING version', [json, expected])
  if (!r.rows[0]) throw new ConflictError()
  return Number(r.rows[0].version)
}
