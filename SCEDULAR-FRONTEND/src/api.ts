// Thin client for the SCEDULAR backend (SCEDULAR-BACKEND, a separate
// Node/Express/PostgreSQL service). All scheduling logic lives server-side;
// this file only shapes fetch calls and mirrors the backend's types.
//
// URL resolution:
//   1. VITE_API_URL env var (explicit, highest priority)
//   2. Local dev → `/api` through the Vite proxy (backend on :8090)
//   3. Deployed hosts → same-origin `/api` (needs a reverse proxy); on Vercel
//      set VITE_API_URL because the frontend project does not proxy /api
import { getSessionToken } from './session'
import { ApiError, type ErrorKind } from './errors'
import type { MentorBand } from './types'

const DEFAULT_TIMEOUT_MS = 45_000
const RETRY_DELAYS_MS = [350, 900]

/**
 * Resolve the API address without ever silently pointing a production site at
 * the developer's computer.
 *
 *   1. VITE_API_URL (explicit, highest priority)
 *   2. Vite development → `/api` (vite.config.ts proxies it to the backend on
 *      port 8090, so the browser sees one origin and CORS cannot turn a
 *      running API into a "network error")
 *   3. Vercel / any other deployed host → same-origin `/api`, which assumes a
 *      reverse proxy or rewrite to the API. Vercel's frontend project does NOT
 *      proxy `/api` by default, so a Vercel deployment must set VITE_API_URL to
 *      the API project address; we warn loudly if it is missing. Never
 *      `localhost`.
 */
export const DEFAULT_PRODUCTION_API =
  (import.meta as any).env?.VITE_API_URL
    ? String((import.meta as any).env.VITE_API_URL).trim().replace(/\/+$/, '')
    : 'https://scedular-api.vercel.app/api'

function normalizeApiUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '')
}

function resolveApiBase(): string {
  const env = (import.meta as any).env ?? {}
  const host = typeof location !== 'undefined' ? location.hostname : ''
  const isCapacitor = typeof (window as any) !== 'undefined' && Boolean((window as any).Capacitor)
  const onLocalHost = !host || /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$/i.test(host)

  // In local development on localhost, always talk to the local backend via Vite proxy (/api)
  if (onLocalHost && env.DEV) {
    return '/api'
  }

  if (typeof localStorage !== 'undefined') {
    const custom = localStorage.getItem('scedular_api_url')
    if (custom && custom.trim()) {
      const normalized = normalizeApiUrl(custom)
      if ((onLocalHost && /vercel\.app/i.test(normalized)) || /scedular-two\.vercel\.app/i.test(normalized)) {
        localStorage.removeItem('scedular_api_url')
      } else {
        if (normalized !== custom.trim()) {
          localStorage.setItem('scedular_api_url', normalized)
        }
        return normalized
      }
    }
  }

  const rawConfigured = env.VITE_API_URL && String(env.VITE_API_URL).trim() !== ''
    ? normalizeApiUrl(String(env.VITE_API_URL))
    : ''

  // Purge/ignore stale or hardcoded scedular-two URL even if inlined from Vercel dashboard environment variables
  const configured = /scedular-two\.vercel\.app/i.test(rawConfigured) ? '' : rawConfigured

  const onVercel =
    !!env.VERCEL ||
    !!env.VITE_VERCEL_URL ||
    (typeof location !== 'undefined' && /\.vercel\.app$/.test(location.hostname))

  if (onVercel) {
    // On Vercel deployments (scedular-eta.vercel.app), ALWAYS use same-origin /api
    // so all browser network requests route locally and zero requests target scedular-two directly.
    return '/api'
  }

  if (configured && (!onLocalHost || !/vercel\.app/i.test(configured))) {
    const pointsAtLocalMachine = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::|\/|$)/i.test(configured)
    if (pointsAtLocalMachine && !onLocalHost && !isCapacitor) {
      console.warn('[SCEDULAR] VITE_API_URL points to localhost in a deployed build; using same-origin /api instead. Set VITE_API_URL to the public API address and redeploy.')
      return '/api'
    }
    return configured
  }

  if (env.DEV) return '/api'

  // Inside Capacitor, relative /api does not exist on the local device WebView.
  // Fall back to deployed production backend.
  if (isCapacitor) {
    return DEFAULT_PRODUCTION_API
  }

  // `vite preview` and local static servers still need the local backend.
  if (onLocalHost) return 'http://localhost:8090/api'
  return DEFAULT_PRODUCTION_API
}

export function getApiBase(): string {
  const env = (import.meta as any).env ?? {}
  const host = typeof location !== 'undefined' ? location.hostname : ''
  const onLocalHost = !host || /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$/i.test(host)

  // In local development on localhost, always talk to the local backend
  if (onLocalHost && env.DEV) {
    return '/api'
  }

  if (typeof localStorage !== 'undefined') {
    const custom = localStorage.getItem('scedular_api_url')
    if (custom && custom.trim()) {
      const normalized = normalizeApiUrl(custom)
      if ((onLocalHost && /vercel\.app/i.test(normalized)) || /scedular-two\.vercel\.app/i.test(normalized)) {
        localStorage.removeItem('scedular_api_url')
      } else {
        if (normalized !== custom.trim()) {
          localStorage.setItem('scedular_api_url', normalized)
        }
        return normalized
      }
    }
  }
  return resolveApiBase()
}

export function setCustomApiBase(url: string | null): void {
  if (typeof localStorage === 'undefined') return
  if (!url || !url.trim()) {
    localStorage.removeItem('scedular_api_url')
  } else {
    localStorage.setItem('scedular_api_url', normalizeApiUrl(url))
  }
}

/** Test connectivity to an API endpoint (defaults to current base) */
export async function testApiConnection(url?: string): Promise<{ ok: boolean; status?: number; error?: string }> {
  const target = normalizeApiUrl(url || getApiBase())
  try {
    const res = await fetch(`${target}/health`, {
      method: 'GET',
      headers: { 'Accept': 'application/json' },
      signal: AbortSignal.timeout(8000),
    })
    if (res.ok) {
      return { ok: true, status: res.status }
    }
    return { ok: false, status: res.status, error: `Server responded with HTTP ${res.status}` }
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Cannot reach server. Check network connection.' }
  }
}

export const API_BASE = resolveApiBase()

export interface ApiRequestInit extends RequestInit {
  /** How long a single attempt may take before it is treated as a timeout. */
  timeoutMs?: number
  /** Extra attempts for safe (GET/HEAD) requests. Unsafe methods never retry. */
  retries?: number
  /** Bypass cached response and fetch directly from server, then update cache. */
  bypassCache?: boolean
  /** Skip saving response to cache. */
  skipCache?: boolean
}

interface ErrorBody {
  message?: string
  code?: string
  requestId?: string
  fields?: Record<string, string>
}

function kindForStatus(status: number): ErrorKind {
  if (status === 401) return 'auth'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'not_found'
  if (status === 408 || status === 504) return 'timeout'
  if (status === 429) return 'rate_limit'
  if (status === 400 || status === 409 || status === 422) return 'validation'
  if (status >= 500) return 'server'
  return 'client'
}

async function readErrorBody(res: Response): Promise<ErrorBody> {
  try {
    const text = await res.text()
    if (!text) return {}
    const body = JSON.parse(text) as any
    const fields: Record<string, string> = {}
    if (body?.fields && typeof body.fields === 'object') {
      for (const [key, value] of Object.entries(body.fields)) {
        if (typeof value === 'string') fields[key] = value
      }
    }
    if (Array.isArray(body?.errors)) {
      for (const item of body.errors) {
        const field = typeof item?.field === 'string' ? item.field : typeof item?.path === 'string' ? item.path : ''
        const msg = typeof item?.message === 'string' ? item.message : ''
        if (field && msg) fields[field] = msg
      }
    }
    const nested = body?.error
    let message =
      typeof body?.message === 'string' ? body.message
        : typeof nested === 'string' ? nested
          : typeof nested?.message === 'string' ? nested.message
            : undefined

    if (Array.isArray(body?.conflicts) && body.conflicts.length > 0) {
      const conflictMsgs = body.conflicts.map((c: any) => c?.message || c?.type || String(c)).filter(Boolean)
      if (conflictMsgs.length > 0) {
        message = (message ? message + ': ' : '') + conflictMsgs.slice(0, 8).join(' | ')
      }
    }

    return {
      message,
      code:
        typeof body?.code === 'string' ? body.code
          : typeof nested === 'string' && /^[A-Z0-9_]+$/.test(nested) ? nested
            : typeof nested?.code === 'string' ? nested.code
              : undefined,
      requestId:
        typeof body?.requestId === 'string' ? body.requestId
          : typeof body?.request_id === 'string' ? body.request_id
            : undefined,
      fields: Object.keys(fields).length ? fields : undefined,
    }
  } catch {
    return {}
  }
}

/** Fetch one attempt, translating browser failures into our error model. */
async function fetchAttempt(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController()
  const external = init.signal
  let timedOut = false
  let cancelledByCaller = false

  const abortFromCaller = () => { cancelledByCaller = true; controller.abort() }
  if (external) {
    if (external.aborted) abortFromCaller()
    else external.addEventListener('abort', abortFromCaller)
  }
  const timer = setTimeout(() => { timedOut = true; controller.abort() }, Math.max(1000, timeoutMs))

  try {
    const isChatUrl = url.includes('/chat')
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      cache: isChatUrl ? 'no-store' : (init.cache ?? 'default'),
    })
  } catch (error) {
    if (cancelledByCaller) {
      throw new ApiError({ kind: 'aborted', code: 'ABORTED', technical: 'Request cancelled by the caller.' })
    }
    if (timedOut) {
      throw new ApiError({ kind: 'timeout', code: 'TIMEOUT', technical: 'The server did not answer before the timeout.', cause: error })
    }
    throw new ApiError({
      kind: 'network',
      code: 'NETWORK',
      technical: error instanceof Error ? error.message : 'The browser could not reach the API.',
      cause: error,
    })
  } finally {
    clearTimeout(timer)
    external?.removeEventListener('abort', abortFromCaller)
  }
}

function isRetryableStatus(status: number) {
  return status === 408 || status === 429 || status >= 500
}

function wait(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function announceExpiredSession(path: string, status: number) {
  if (status !== 401 || path.startsWith('/auth/')) return
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent('scedular:session-expired'))
}

/** Download a protected file (needs the session token, so a plain <a href> would not work). */
export async function downloadFile(path: string, fallbackName: string, options: { timeoutMs?: number } = {}): Promise<void> {
  const token = getSessionToken()
  const res = await fetchAttempt(
    `${getApiBase()}${path}`,
    { headers: token ? { Authorization: `Bearer ${token}` } : {} },
    options.timeoutMs ?? 60_000,
  )
  if (!res.ok) {
    announceExpiredSession(path, res.status)
    const body = await readErrorBody(res)
    throw new ApiError({
      kind: kindForStatus(res.status),
      status: res.status,
      code: body.code,
      technical: body.message,
      requestId: body.requestId ?? res.headers.get('x-request-id') ?? undefined,
      fields: body.fields,
    })
  }
  const name = /filename="?([^"]+)"?/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? fallbackName
  const url = URL.createObjectURL(await res.blob())
  const a = document.createElement('a')
  a.href = url; a.download = name
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}

/** The picture of a teacher as a blob URL (null if they have none). Needs the session token, so it cannot be a plain <img src>. */
export async function fetchPhotoUrl(facultyId: string): Promise<string | null> {
  const token = getSessionToken()
  try {
    const res = await fetchAttempt(
      `${getApiBase()}/faculty/${encodeURIComponent(facultyId)}/photo`,
      { headers: token ? { Authorization: `Bearer ${token}` } : {} },
      20_000,
    )
    if (res.status === 204 || !res.ok) return null
    const ctype = res.headers.get('content-type') || ''
    if (ctype.includes('application/json')) return null
    return URL.createObjectURL(await res.blob())
  } catch {
    return null
  }
}

interface CacheEntry {
  data: any
  timestamp: number
}

const apiCache = new Map<string, CacheEntry>()

/**
 * Invalidate API cache by path substring, RegExp, or all if no pattern provided.
 * Emits 'scedular:db-changed' event so active components can update gracefully.
 */
export function invalidateApiCache(pattern?: string | RegExp): void {
  if (!pattern) {
    apiCache.clear()
  } else if (typeof pattern === 'string') {
    for (const key of apiCache.keys()) {
      if (key.includes(pattern)) apiCache.delete(key)
    }
  } else if (pattern instanceof RegExp) {
    for (const key of apiCache.keys()) {
      if (pattern.test(key)) apiCache.delete(key)
    }
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('scedular:db-changed', { detail: { pattern } }))
  }
}

/** Clear all cached API responses (used on logout or session reset). */
export function clearApiCache(): void {
  apiCache.clear()
}

if (typeof window !== 'undefined') {
  window.addEventListener('scedular:session-cleared', () => {
    clearApiCache()
  })
}

function invalidateRelatedCache(path: string) {
  if (path.startsWith('/chat')) {
    invalidateApiCache('/chat')
  } else if (path.startsWith('/leave')) {
    invalidateApiCache('/leave')
    invalidateApiCache('/dashboard')
  } else if (
    path.startsWith('/timetable') ||
    path.startsWith('/generate') ||
    path.startsWith('/constraints') ||
    path.startsWith('/import') ||
    path.startsWith('/sections') ||
    path.startsWith('/courses') ||
    path.startsWith('/labs') ||
    path.startsWith('/setup')
  ) {
    invalidateApiCache('/timetable')
    invalidateApiCache('/dashboard')
    invalidateApiCache('/faculty')
    invalidateApiCache('/sections')
    invalidateApiCache('/courses')
    invalidateApiCache('/labs')
    invalidateApiCache('/setup')
  } else if (
    path.startsWith('/faculty') ||
    path.startsWith('/profile') ||
    path.startsWith('/faculty-allocation')
  ) {
    invalidateApiCache('/faculty')
    invalidateApiCache('/dashboard')
    invalidateApiCache('/chat/teachers')
    invalidateApiCache('/faculty-allocation')
  } else {
    invalidateApiCache()
  }
}

async function request<T>(path: string, options: ApiRequestInit = {}, acceptedStatuses: number[] = []): Promise<T> {
  const token = getSessionToken()
  const authHeaders: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {}
  const headers =
    options.body instanceof FormData
      ? { ...authHeaders, ...(options.headers as Record<string, string> | undefined) }
      : { 'Content-Type': 'application/json', ...authHeaders, ...(options.headers as Record<string, string> | undefined) }

  const { timeoutMs = DEFAULT_TIMEOUT_MS, retries, bypassCache, skipCache, ...fetchOptions } = options
  const method = (fetchOptions.method ?? 'GET').toUpperCase()
  const safeMethod = method === 'GET' || method === 'HEAD' || method === 'OPTIONS'

  const isChat = path.startsWith('/chat')
  const shouldSkipCache = skipCache || isChat
  const shouldBypassCache = bypassCache || isChat

  const cacheKey = `${token || 'anon'}:${path}`

  // Return cached data immediately if available and not explicitly bypassed.
  // Real-time chat requests NEVER use stale cache.
  if (method === 'GET' && !shouldBypassCache && !shouldSkipCache && apiCache.has(cacheKey)) {
    const entry = apiCache.get(cacheKey)!
    return (typeof structuredClone === 'function'
      ? structuredClone(entry.data)
      : JSON.parse(JSON.stringify(entry.data))) as T
  }

  // Unsafe actions (create assignment, send message, generate timetable) are
  // never retried automatically: the first attempt may already have succeeded.
  const maxRetries = retries ?? (safeMethod ? RETRY_DELAYS_MS.length : 0)
  const url = `${getApiBase()}${path}`

  let lastError: unknown
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    let res: Response
    try {
      res = await fetchAttempt(url, { ...fetchOptions, headers }, timeoutMs)
    } catch (error) {
      lastError = error
      const retryable = error instanceof ApiError && (error.kind === 'network' || error.kind === 'timeout')
      if (!retryable || attempt >= maxRetries) throw error
      await wait(RETRY_DELAYS_MS[attempt] ?? RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1])
      continue
    }

    // An HTML page instead of JSON means the website answered where the API
    // should have: a deployment/proxy problem, not the user's internet.
    if (res.ok && (res.headers.get('content-type') ?? '').includes('text/html')) {
      throw new ApiError({
        kind: 'unavailable',
        code: 'WRONG_API',
        status: res.status,
        technical: 'The web server returned an HTML page instead of the SCEDULAR API response.',
      })
    }

    if (!res.ok && !acceptedStatuses.includes(res.status)) {
      announceExpiredSession(path, res.status)
      const body = await readErrorBody(res)
      const requestId = body.requestId ?? res.headers.get('x-request-id') ?? undefined
      lastError = new ApiError({
        kind: kindForStatus(res.status),
        status: res.status,
        code: body.code,
        technical: body.message,
        requestId,
        fields: body.fields,
      })
      if (isRetryableStatus(res.status) && safeMethod && attempt < maxRetries) {
        await wait(RETRY_DELAYS_MS[attempt] ?? RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1])
        continue
      }
      throw lastError
    }

    if (res.status === 204) {
      if (!safeMethod) {
        invalidateRelatedCache(path)
      }
      return undefined as T
    }

    try {
      const data = (await res.json()) as T
      if (method === 'GET' && !shouldSkipCache) {
        apiCache.set(cacheKey, {
          data,
          timestamp: Date.now(),
        })
      } else if (!safeMethod) {
        invalidateRelatedCache(path)
      }
      return data
    } catch (error) {
      throw new ApiError({
        kind: 'unavailable',
        code: 'BAD_RESPONSE',
        status: res.status,
        technical: 'The API returned a response that was not valid JSON.',
        cause: error,
      })
    }
  }
  throw lastError
}

// ---------- Types (mirrors SCEDULAR-BACKEND/src/types.ts) ----------

export type ComponentType =
  | 'INTEGRATED_THEORY'
  | 'INTEGRATED_LAB'
  | 'LAB_ONLY'
  | 'THEORY_ONLY'
  | 'PROJECT'

export interface FacultyUnavailability {
  day: string
  period: number
}

export interface Faculty {
  id: string
  name: string
  designation: string | null
  previousExperience?: number
  currentExperience?: number
  allocationExperience?: number
  email?: string | null
  phone?: string | null
  photoAt?: string | null
  role?: "HOD" | "FACULTY"
  /** assistant HOD (GET /faculty marks exactly the effective one) */
  ahod?: boolean
  maxDailyPeriods: number
  maxWeeklyPeriods: number
  unavailability: FacultyUnavailability[]
  /** fixed periods (Teachers → Fixed periods): free here only in these; empty/missing = any time */
  fixedSlots?: { day: string; period: number }[] | null
  fixedMaxWeekly?: number | null
}

export interface Section {
  id: string
  name: string
  year: string | null
  semester: string | null
  studentCount?: number | null
  active?: boolean
  classIncharge?: string | null
}

export interface Course {
  id: string
  code: string
  name: string
  componentType: ComponentType
  labBlockLength: number
}

/** A lab room smaller than a section whose lab it hosts. */
export interface TooSmallRoom { labId: string; labName: string; seats: number; subjectId: string; subjectCode?: string; sectionId: string; students: number }

/** Seats below this are the older "classes at once" value, not a seat count (same rule as the backend). */
export const MIN_LAB_SEATS = 10

export interface Lab {
  id: string
  name: string
  capacity?: number | null
  courseIds: string[]
  labIncharges?: string[]
  teachersPerLab?: number
  slotsPerLab?: number
}

/** One semester's weekly lab demand and the rooms it alone needs. */
export interface LabDemandGroup {
  semester: string
  sections: number
  /** weekly lab blocks to place in a room */
  blocks: number
  /** blocks of 3 or more periods (the rest are 2-period blocks) */
  longBlocks: number
  /** teaching days the semester runs on */
  days: number
  minRooms: number
  /** true when the configured rooms cover THIS semester's own minimum */
  enough: boolean
}

/** What the lab rooms must carry this week, and how the configured rooms stand against it. */
export interface LabRoomRequirement {
  configured: number
  withSeats: number
  withoutSeats: number
  inUse: number
  weeklyBlocks: number
  longBlocks: number
  shortBlocks: number
  minRooms: number
  shortfall: number
  spare: number
  sectionsWithoutRoom: number
  groups: LabDemandGroup[]
}

export type SubjectDeliveryType = 'THEORY' | 'INTEGRATED' | 'LAB' | 'PROJECT'
export type SubjectCategory =
  | 'CORE'
  | 'BASIC_SCIENCE'
  | 'ENGINEERING_SCIENCE'
  | 'HUMANITIES'
  | 'INTEGRATED'
  | 'THEORY'
  | 'LAB_ONLY'
  | 'MANDATORY'
  | 'ADDITIONAL'
  | 'PROFESSIONAL_ELECTIVE'
  | 'OPEN_ELECTIVE'
  | 'PROJECT'
  | 'TRAINING'
  | 'VALUE_ADDED'
  | 'OTHER'
export type TeachingComponent = 'THEORY' | 'LAB'
export interface Subject { id: string; code: string; name: string; shortName?: string | null; deliveryType: SubjectDeliveryType; category: SubjectCategory; year?: string; semester?: string; theoryPeriods?: number; labPeriods?: number; credits?: number; vertical?: string | null }
export interface SectionSubject { id: number; sectionId: string; subjectId: string; theoryPeriods: number; labPeriods: number; labBlockLength: number | null }
export interface TeachingAssignment { id: number; facultyId: string; sectionSubjectId: number; component: TeachingComponent; batch: string | null }


export interface CourseRequirement {
  courseId: string
  sectionId: string
  weeklyTheoryPeriods: number
  weeklyLabPeriods: number
}

export interface TeacherAssignment {
  facultyId: string
  courseId: string
  sectionId: string
}

export interface Period {
  index: number
  label: string
  start: string
  end: string
  schedulable: boolean
}

export interface ScheduleConfig {
  teacherDayLimits?: Record<string, Record<string, number>>
  allowFourthYearP6BeforePinnedLab?: boolean
  additionalP45Blocks?: Array<{sectionId: string; semester: string; day: string; facultyIds: string[]}>
  coreSpreadPlans?: Array<{sectionId: string; semester: string; weeklyRepeatsBySubject: Record<string, number>}>
  teacherPeriodExceptions?: Array<{facultyId: string; sectionId: string; semester: string; day: string; rule: 'P4_P5_REST' | 'CONTINUOUS'; periods: number[]}>
  theorySpreadOverrides?: Array<{sectionId: string; subjectId: string; semester: string; maxWeeklyRepeats: number; excludedDays: string[]}>
  workingDays: string[]
  periods: Period[]
  /** Maximum consecutive theory periods for a faculty in one sitting (0 / null = no limit) */
  maxConsecutiveTheoryPeriods?: number | null
  /** Max lab blocks of one section in the same timetable column (missing = 3) */
  maxLabBlocksPerColumn?: number | null
  /** Optional narrower week for one semester, e.g. { VIII: ['MON', 'TUE'] }; missing = use workingDays. */
  sectionExtraDays?: Record<string, {semester: string; day: string; maxPeriods: number}>
  semesterDays?: Record<string, string[]>
  // Configurable Constraint Engine settings
  maxContinuousPeriodsFaculty?: number | null
  enforceMaxContinuousPeriods?: boolean | null
  maxDailyPeriodsFaculty?: number | null
  enforceMaxDailyPeriods?: boolean | null
  dualFacultyForLabs?: boolean | null
  parallelBatchSplitting?: boolean | null
  finalYearPriority?: boolean | null
  corePaperDailySpread?: boolean | null
  enforceNoLabBreakCrossing?: boolean | null
  dedicatedLabMatching?: boolean | null
  strictPinnedSlots?: boolean | null
}

export type BlockType = 'THEORY' | 'LAB'

export interface Assignment {
  day: string
  startPeriod: number
  endPeriod: number
  sectionId: string
  courseId: string
  subjectId?: string
  sectionSubjectId?: number
  facultyId: string
  partnerFacultyId?: string | null
  blockType: BlockType
  batch?: string | null
  labId?: string
  partnerLabId?: string | null
  isPinned?: boolean
}

export type ConflictType =
  | 'FACULTY_SHORTAGE'
  | 'LAB_CONFLICT'
  | 'SECTION_CONFLICT'
  | 'TEACHER_UNAVAILABLE'
  | 'WEEKLY_REQUIREMENT_UNSATISFIED'
  | 'INVALID_INPUT'
  | 'NO_FEASIBLE_SOLUTION'
  | 'DAILY_SUBJECT_LIMIT_EXCEEDED'
  | 'COLUMN_SUBJECT_LIMIT_EXCEEDED'
  | 'LAB_COLUMN_LIMIT_EXCEEDED'
  | 'TEACHER_COLLISION'
  | 'DUPLICATE_SCHEDULED_UNIT'
  | 'FIXED_PERIODS'

export interface Conflict {
  type: ConflictType
  message: string
  sectionId?: string
  courseId?: string
  facultyId?: string
  day?: string
  period?: number
}

export type TimetableStatus = 'GREEN' | 'YELLOW' | 'RED'

export interface GenerationResult {
  status: TimetableStatus
  runId: number
  assignments: Assignment[]
  unscheduled: unknown[]
  conflicts: Conflict[]
  warnings: string[]
  generatedAt: string
}

/** The fast, non-persisting check the Generate screen runs before starting the solver. */
export interface PreflightResult {
  ok: boolean
  conflicts: Conflict[]
  warnings: string[]
  stats: { sections: number; offerings: number; periods: number; faculty: number; labs: number }
  scope?: { year: string; semester: string }[]
  message?: string
}

/** Outcome of the last generation, kept server-side so a reopened screen can show it. */
export interface GenerationSummary {
  runId: number
  status: TimetableStatus
  generatedAt: string
  conflicts: number
  placements: number
  seconds: number
}

/** Live state of the single server-side generation slot (polled while a run may be in flight). */
export interface GenerationStatus {
  running: boolean
  startedAt: number | null
  finishedAt: number | null
  lastRun: GenerationSummary | null
  lastError: string | null
}

export interface RunDetail {
  id: number
  status: TimetableStatus
  generatedAt: string
  warnings: string[]
  assignments: Assignment[]
  conflicts: Conflict[]
  unscheduled: unknown[]
}

export interface ImportDiagnostic {
  code: string
  severity: 'ERROR' | 'WARNING'
  sheet?: string
  row?: number
  field?: string
  entity?: string
  entityId?: string
  message: string
  details?: Record<string, unknown>
}

export interface MasterImportPreview {
  valid: boolean
  summary: Record<string, number>
  errors: ImportDiagnostic[]
  warnings: ImportDiagnostic[]
}

export interface MasterImportCommitResult {
  ok: true
  imported: Record<string, number>
  warnings: ImportDiagnostic[]
}

export interface MasterDatasetStatus {
  counts: Record<string, number>
}

// ---------- API surface ----------

export interface AuthUser {
  facultyId: string
  name: string
  designation: string | null
  department?: string | null
  role: 'HOD' | 'FACULTY'
}

export interface FacultyProfile {
  id: string
  name: string
  designation: string | null
  department?: string | null
  previousExperience?: number | null
  currentExperience?: number | null
  allocationExperience?: number | null
  email?: string | null
  phone?: string | null
  role?: 'HOD' | 'FACULTY'
  maxDailyPeriods: number
  maxWeeklyPeriods: number
}

export interface FacultySubjectDTO {
  id: string
  code: string
  name: string
  category: string | null
  deliveryType: 'THEORY' | 'INTEGRATED' | 'LAB' | 'PROJECT'
  credits: number | null
  theoryPeriods: number | null
  labPeriods: number | null
  year: string | null
  semester: string | null
}

export interface SemesterSubjectsResponse {
  semester: string
  year: string
  availableSections: number
  maxRequestedSections: number
  subjects: FacultySubjectDTO[]
  currentCycle?: import('./academicCycle').AcademicCycle
  cycle?: 'ODD' | 'EVEN' | null
  inCurrentCycle?: boolean
}

export interface CycleContextResponse {
  currentCycle: import('./academicCycle').AcademicCycle
  allowedSemesters: string[]
  oddSemesters: string[]
  evenSemesters: string[]
  allSemesters: string[]
  semesterToYear: Record<string, string>
}

export interface AllocationBandDTO {
  id: string
  name: string
  minExperience: number
  maxExperience: number | null
  eligibleYears: string[]
  maxTotalPreferences: number
  maxPreferencesPerYear: number
}

export interface AllocationPolicyResponse {
  allocationExperience: number | null
  policy: {
    allocationExperience: number | null
    band: AllocationBandDTO
    eligibleYears: string[]
    lockedYears: string[]
    maxTotalPreferences: number
    maxPreferencesPerYear: number
    reasons: Record<string, string>
  }
  config: unknown
  currentCycle?: import('./academicCycle').AcademicCycle
  allowedSemesters?: string[]
}

export type PreferenceStatusDTO = 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'CHANGES_REQUESTED'

export interface FacultyPreference {
  id: number
  facultyId: string
  subjectId: string
  academicYear: string
  semester: string
  preferenceRank: number
  requestedSections: number
  labConfirmed: boolean
  status: PreferenceStatusDTO
  submittedAt?: string | null
  reviewedAt?: string | null
  reviewedBy?: string | null
  hodComment?: string | null
  createdAt?: string
  updatedAt?: string
}

/** A lab instructor's choice of the physical lab room they want to handle in a semester. */
export interface LabRoomPreference {
  id: number
  facultyId: string
  labId: string
  semester: string
  academicYear: string
  preferenceRank: number
  status: PreferenceStatusDTO
  submittedAt?: string | null
  reviewedAt?: string | null
  reviewedBy?: string | null
  hodComment?: string | null
  createdAt?: string
  updatedAt?: string
}

export interface LabRoomPreferenceItem {
  labId: string
  semester: string
  preferenceRank: number
}

export interface LabRoomChoice {
  id: string
  name: string
  capacity: number | null
  teachersPerLab: number
  slotsPerLab: number
  subjects: Array<{ id: string; code: string; name: string; year: string | null; semester: string | null }>
  incharges: Array<{ facultyId: string; name: string }>
  /** faculty view: how many instructors asked for this room */
  interestedCount?: number
  /** HOD view: who asked for this room, best choice first */
  interested?: Array<{
    id: number
    facultyId: string
    facultyName: string
    rank: number
    status: PreferenceStatusDTO
    hodComment: string | null
    choseLabSubject: boolean
  }>
}

export interface HodLabPreferencesResponse {
  semester: string
  cycle: string
  rooms: LabRoomChoice[]
  preferences: Array<LabRoomPreference & { facultyName: string }>
  teachers: Array<{ facultyId: string; name: string; designation: string | null; experience: number | null; labInstructor: boolean }>
  summary: { totalRooms: number; roomsWithIncharge: number; submitted: number; approved: number }
}

export interface FacultyLabRoomsResponse {
  semester: string
  cycle: string
  /** Department whose rooms are listed (the signed-in faculty's department). */
  department?: string | null
  isLabInstructor: boolean
  rooms: LabRoomChoice[]
  preferences: LabRoomPreference[]
}

export interface FacultyHistoryItem {
  id: number
  facultyId: string
  academicYear: string
  semester: string
  subjectName: string
  subjectCode?: string
  type?: string
  sectionsHandled: number
}

export interface TeacherWorkload {
  facultyId: string; name: string; designation: string | null; experience: number | null; email: string | null; phone: string | null
  load: number; max: number; remaining: number; overBy: number; theoryPeriods: number; labPeriods: number; sectionCount: number
  subjects: { subjectId: string; code: string; name: string; semester: string; year: string; type: string; sections: string[]; theoryPeriods: number; labPeriods: number; periods: number; perSection: { t: number; l: number } }[]
  classIncharge: string[]
  preferences: { code: string; name: string; semester: string; status: string }[]
  results: { count: number; average: number | null; weightedAverage: number | null; best: number | null; lowest: number | null } | null
  timetable: { runId: number; placedPeriods: number; labPeriods: number; byDay: Record<string, number>; busiestDay: string | null } | null
}


/* ───────────── leave and substitution ───────────── */
export interface LeaveCandidate {
  facultyId: string; name: string; designation: string | null
  staffOfSection: boolean; sameSubject: boolean; coTeacher: boolean; proposed: boolean
  covered: { forMe: number; byMe: number }   // forMe: periods they took for me; byMe: periods I took for them
  weeklyLoad: number; substitutionsThatWeek: number
}
export interface LeaveSlotView {
  key: string; date: string; day: string; startPeriod: number; endPeriod: number; sectionId: string; subjectId: string
  blockType: 'THEORY' | 'LAB'; labId?: string | null; subjectName: string; subjectCode?: string
  candidates: LeaveCandidate[]
  proposed?: { facultyId: string; name: string }[]
  substitute?: { facultyId: string; name: string; assignedAt: string } | null
}
export type LeaveStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED'
export interface LeaveListItem {
  id: number; facultyId: string; facultyName: string; fromDate: string; toDate: string; reason: string; status: LeaveStatus; hodNote: string | null
  createdAt: string; decidedAt: string | null; coverage: { total: number; covered: number }; classes: number
}
export interface LeaveDetail extends Omit<LeaveListItem, 'classes'> { letter: string; createdBy: string; slots: LeaveSlotView[] }
export interface LeaveDuty {
  id: number; date: string; day: string; startPeriod: number; endPeriod: number; sectionId: string; blockType: 'THEORY' | 'LAB'; subject: string
  inPlaceOf: string; inPlaceOfName: string; substituteId: string; substituteName: string
}
export interface LeavePerson { facultyId: string; name: string; periods: number; dates: string[] }
export interface LeaveSummary {
  leaves: { requests: number; days: number; periodsMissed: number }
  covering: { periods: number; forPeople: LeavePerson[] }
  coveredForMe: LeavePerson[]
  upcomingDuties: LeaveDuty[]
  myClassesTaken: LeaveDuty[]
  pendingForHod: number
}

export interface AbsenceReport {
  asOf: string
  totals: { teachers: number; periodsMissed: number; periodsUpcoming: number; notCovered: number }
  rows: {
    facultyId: string; name: string; designation: string | null; leaveRequests: number; leaveDays: number; periodsMissed: number; periodsUpcoming: number; notCovered: number; weeklyPeriods: number
    leaves: { id: number; fromDate: string; toDate: string; reason: string; days: number; periodsMissed: number; periodsUpcoming: number; notCovered: number }[]
  }[]
}
export interface CalendarSubstitution { id: number; leaveId: number; startPeriod: number; endPeriod: number; sectionId: string; blockType: 'THEORY' | 'LAB'; subject: string; originalId: string; originalName: string; substituteId: string; substituteName: string }
export interface LeaveCalendar { month: string; today: string; days: Record<string, { leaves: { id: number; facultyId: string; facultyName: string; status: string }[]; substitutions: CalendarSubstitution[] }> }

export interface ReminderItem { id: number; ownerId: string; date: string; time: string | null; title: string; note: string; audience: 'me' | 'all'; done: boolean; createdAt: string; mine: boolean }

/** Which semesters of the cycle have every section's teachers, i.e. go into the workload PDF. */
export interface WorkloadStatus {
  cycle: string
  semesters: { semester: string; year: string; sections: number; offerings: number; open: number; complete: boolean }[]
  included: string[]
  ready: boolean
}

export interface StaffingReport {
  cycle: string; maxWeeklyPeriods: number; avgSectionsPerTeacher: number; teachers: number
  totalDemandPeriods: number; assignedPeriods: number; openPeriods: number
  teachersNeeded: number; moreTeachersNeeded: number; enough: boolean; message: string
  bySemester: { semester: string; sections: number; demandPeriods: number; assignedPeriods: number; openPeriods: number }[]
  subjects: { subjectId: string; code: string; name: string; semester: string; sections: number; periodsPerSection: number; totalPeriods: number; teachersWanted: number; chosen: number; slotsLeft: number; openSections: number }[]
}

export interface SubjectDemandDTO {
  teachersWanted?: number
  slotsTaken?: number
  slotsLeft?: number
  customSlots?: number | null
  /** One optional backup-interest place remains after primary teacher places fill. */
  standbySlotsLeft?: number
  avgSectionsPerTeacher?: number
  subjectId: string
  subjectCode: string
  subjectName: string
  academicCategory: string
  deliveryType: string
  academicYear: string
  semester: string
  requiredSections: number
  requiredTheoryPeriods?: number
  requiredLabPeriods?: number
  requiredPeriodsWeekly: number
  facultyInterestedCount: number
  interestCount: number
  submittedCount: number
  approvedCount: number
  requestedSectionTotal: number
  approvedSectionTotal: number
  assignedSections?: number
}

export interface PreferenceItemPayload {
  subjectId: string
  subjectCode?: string
  academicYear?: string
  semester?: string
  preferenceRank: number
  requestedSections?: number
  labConfirmed?: boolean
}

export interface AssignBoardSubject {
  subjectId: string
  code: string
  name: string
  year: string
  deliveryType: string
  perSection: { theory: number; lab: number }
  teachersWanted?: number
  sectionCount: number
  assignedCount: number
  sections: {
    sectionId: string
    sectionName: string
    theoryPeriods: number
    labPeriods: number
    facultyId: string | null
    facultyName: string | null
    theoryFacultyId?: string | null
    theoryFacultyName?: string | null
    labFacultyIds?: string[]
    labFacultyNames?: string[]
    batches?: string[]
    complete: boolean
  }[]
  interested: { facultyId: string; facultyName: string; rank: number; approved: boolean }[]
  teachers: { facultyId: string; facultyName: string; sectionIds: string[]; theory: number; lab: number }[]
}
export interface SetupSubject {
  id: string; code: string; name: string; year: string | null; semester: string | null
  deliveryType: 'THEORY' | 'INTEGRATED' | 'LAB' | 'PROJECT'; category: string; credits: number
  theoryPeriods: number; labPeriods: number
  sectionIds: string[]; sectionNames: string[]; labIds: string[]; labRooms?: { labId: string; sectionId: string | null }[]; staffed: number
  shortName: string | null; ltp: [number, number, number] | null; printAs: 'THEORY' | 'PRACTICAL' | null
  customSlots?: number | null
  /** theory "periods in a row": 1 = separate periods */
  theoryBlock?: number
  /** continuous block length per lab session (e.g. 2 for 4L = 2L+2L, 3 for 3L) */
  labBlock?: number | null
  /** continuous block lengths of the subject's labs (2 and/or 3 periods) */
  labBlockLengths?: number[]
  /** one entry per continuous lab block (2 or 3 periods) */
  labBlocks?: number[]
}
/** One group of sections and the elective papers it takes (one per slot, per category). */
export interface ElectiveBasketGroup {
  id: string
  name: string
  sectionIds: string[]
  choices: Record<string, string[]>
}
export interface ElectiveBasketResponse {
  semester: string
  groups: ElectiveBasketGroup[]
  saved: boolean
  updatedAt: string
}
export interface FixedSlot { day: string; period: number }
export interface PinnedSlot {
  id: number
  sectionId: string
  subjectId: string
  day: string
  startPeriod: number
  endPeriod: number
  blockType: 'THEORY' | 'LAB'
  batch?: string | null
  labId?: string | null
}
/** a teacher with fixed periods (or one who could get them): ticked slots, optional weekly maximum here, normal limit, periods taught here */
export interface FixedTeacher {
  facultyId: string; name: string; designation: string | null
  slots: FixedSlot[]; maxWeekly: number | null; weeklyLimit: number; periodsNeeded: number
}
export interface FixedPeriods { teachers: FixedTeacher[]; candidates: FixedTeacher[]; config: ScheduleConfig }
export interface SetupSubjectInput {
  code: string; name: string; semester: string; deliveryType: SubjectDeliveryType
  theoryPeriods: number; labPeriods: number; credits?: number; category?: string; sectionIds?: string[]; labIds?: string[]
  shortName?: string | null; ltp?: [number, number, number] | null; printAs?: 'THEORY' | 'PRACTICAL' | null
  theoryBlock?: number | null
  labBlock?: number | null
  customSlots?: number | null
}
export interface SetupOverview {
  cycle: string
  semesters: { semester: string; year: string; sections: number; subjects: number; subjectsOffered: number; offerings: number; staffed: number; choices: number; choicesPending: number }[]
  teachers: { total: number; withLogin: number }
  labs: number
}
export interface FacultyResultRow {
  id: number; academicYear: string; semester: string; subjectId?: string | null; subjectCode?: string | null; subjectName: string
  sectionsHandled?: number | null; studentsAppeared?: number | null; passPercent: number; createdAt: string
  sections?: string[] | null
}
export interface ResultSummary {
  count: number; average: number | null; weightedAverage: number | null; best: number | null; lowest: number | null
  bySemester: { label: string; average: number; entries: number }[]
}
export interface MailStatus { configured: boolean; mode: 'smtp' | 'json' | 'fail' | 'off'; from: string | null }
export interface MailLogRow { id: number; facultyId: string; to: string; subject: string; credentials: 'none' | 'id' | 'new'; sentBy: string; sentAt: string }

export interface IssuedLogin { facultyId: string; name: string; password: string }

export interface RegeneratePasswordsResult {
  success: boolean
  totalTeachers: number
  emailsSent: number
  skippedNoEmail: number
  failedEmails: number
  details: Array<{
    facultyId: string
    name: string
    email: string | null
    password: string
    status: 'SENT' | 'NO_EMAIL' | 'SEND_FAILED'
    error?: string
  }>
}

export interface AutoAssignResult {
  dryRun: boolean
  assignedSections: number
  plan: { subjectId: string; code: string; name: string; facultyId: string; facultyName: string; sectionIds: string[]; periods: number; loadAfter: number; max: number; weeklyLoadAfter?: number; weeklyMax?: number }[]
  leftover: { subjectId: string; code: string; name: string; remaining: number; reason: string }[]
  staffing?: StaffingReport
  cap?: number
  subjects?: { subjectId: string; code: string; name: string; open: number; offered: number; periodsPerSection: number; teachersWanted: number }[]
}
export interface AssignBoard {
  semester: string
  cycle: string
  subjects: AssignBoardSubject[]
  teachers: BoardTeacher[]
  avgSectionsPerTeacher?: number
  maxWeeklyPeriods?: number
}
export interface BoardTeacher {
  facultyId: string; name: string; designation?: string | null; experience: number | null
  /** periods this semester, and the most they may carry this semester (daily limit × teaching days) */
  load: number; max: number; remaining: number
  /** all semesters in the running cycle, for the weekly cap that is shared by the whole department */
  totalLoad?: number; weeklyMax?: number; weeklyRemaining?: number
  /** periods they can still take in THIS semester after their work in the other semesters: min(remaining, weeklyRemaining) */
  freePeriods?: number
  free: boolean
  /** set when the teacher has fixed periods with a weekly maximum here (then `max` is at most this) */
  fixedMax?: number
  assigned: { subjectId: string; code: string; name: string; semester: string; sections: number; periods: number }[]
  prefs: { subjectId: string; code: string; semester: string; status: string; rank?: number }[]
}

export type ImportKind = 'sections' | 'teachers' | 'syllabus' | 'workload' | 'pinned'
/** add keeps what exists; reset removes it first (the HOD's password is asked again) */
export type ImportMode = 'add' | 'reset'
export interface ImportIssue { field: string; level: 'error' | 'warning'; message: string }
export interface StagedRow { row: number; values: Record<string, string> }
export interface CheckedRow extends StagedRow { issues: ImportIssue[]; action: 'create' | 'update'; note?: string }
export interface ImportColumn { key: string; label: string; required?: boolean; hint: string; options?: string[]; width?: number }
export interface ImportSummary { total: number; errors: number; ready: number; warnings: number; toCreate: number; toUpdate: number }
export interface ImportPreview {
  kind: ImportKind
  sheet: string
  columns: ImportColumn[]
  unknownColumns: string[]
  rows: CheckedRow[]
  summary: ImportSummary
  lookups: {
    labs?: string[]
    sections?: { id: string; semester: string | null }[]
    faculty?: { id: string; name: string }[]
    subjects?: { id: string; code: string; name: string; semester: string | null; deliveryType: string }[]
  }
  willRemove?: { count: number; what: string; alsoRemoves: string }
}
export interface ImportCommit { success: boolean; created: number; updated: number; skipped: number; removed?: number; removedWhat?: string; logins: { facultyId: string; name: string; email: string | null; password: string }[]; subjects: string[] }
export interface DataCheck { items: { level: 'error' | 'warning'; area: 'teachers' | 'syllabus' | 'sections' | 'assignment'; message: string; ref?: string }[]; ready: { preferences: boolean; timetable: boolean }; counts: { teachers: number; subjects: number; sections: number; assignments?: number; pinned?: number } }

export interface MsgThread { id: string; photoAt?: string | null; name: string; designation: string | null; lastText: string | null; lastAt: string | null; lastFromMe: boolean | null; unread: number }
export interface ChatMsg { id: number; fromId: string; toId: string; text: string; sentAt: string; readAt: string | null }

export const api = {
  cache: {
    clear: (pattern?: string | RegExp) => invalidateApiCache(pattern),
    invalidate: (pattern?: string | RegExp) => invalidateApiCache(pattern),
  },
  auth: {
    login: (facultyId: string, password: string) =>
      request<{ success: boolean; token: string; user: AuthUser }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ facultyId, password }),
      }),
    forgot: (identifier: string) =>
      request<{ success: boolean; message: string; sentTo?: string }>('/auth/forgot', { method: 'POST', body: JSON.stringify({ identifier }) }),
    reset: (identifier: string, code: string, newPassword: string) =>
      request<{ success: boolean; message: string }>('/auth/reset', { method: 'POST', body: JSON.stringify({ identifier, code, newPassword }) }),
    logout: () => request<{ success: boolean }>('/auth/logout', { method: 'POST' }),
    me: () => request<AuthUser>('/auth/me'),
  },
  faculty: {
    list: () => request<Faculty[]>('/faculty'),
    get: (id: string) => request<Faculty>(`/faculty/${id}`),
    profile: (id: string) => request<FacultyProfile>(`/faculty/${id}`),
    updateExperience: (id: string, fields: { previousExperience?: number | null; currentExperience?: number | null; allocationExperience?: number | null }) =>
      request<FacultyProfile>(`/faculty/${id}/experience`, { method: 'PATCH', body: JSON.stringify(fields) }),
    updateDesignation: (id: string, designation: string) =>
      request<FacultyProfile>(`/faculty/${id}/designation`, { method: 'PATCH', body: JSON.stringify({ designation }) }),
    create: (f: Omit<Faculty, 'unavailability'>) =>
      request<Faculty>('/faculty', { method: 'POST', body: JSON.stringify(f) }),
    update: (id: string, f: Omit<Faculty, 'id' | 'unavailability'>) =>
      request<Faculty>(`/faculty/${id}`, { method: 'PUT', body: JSON.stringify(f) }),
    remove: (id: string) => request<void>(`/faculty/${id}`, { method: 'DELETE' }),
  },
  sections: {
    list: () => request<Section[]>('/sections'),
    create: (s: Section) => request<Section>('/sections', { method: 'POST', body: JSON.stringify(s) }),
    remove: (id: string) => request<void>(`/sections/${id}`, { method: 'DELETE' }),
  },
  courses: {
    list: () => request<Course[]>('/courses'),
    create: (c: Course) => request<Course>('/courses', { method: 'POST', body: JSON.stringify(c) }),
    remove: (id: string) => request<void>(`/courses/${id}`, { method: 'DELETE' }),
  },
  labs: {
    list: () => request<Lab[]>('/labs'),
    /** minimum rooms the week needs, rooms configured, and the gap (Settings → Lab rooms status) */
    requirements: () => request<LabRoomRequirement>('/labs/requirements'),
    create: (l: { id: string; name: string; capacity?: number | null; labIncharges?: string[]; teachersPerLab?: number; slotsPerLab?: number }) => request<Lab>('/labs', { method: 'POST', body: JSON.stringify(l) }),
    remove: (id: string) => request<void>(`/labs/${id}`, { method: 'DELETE' }),
    /** rename a room or set its seats (null clears); `tooSmall` lists sections whose lab it holds that are now bigger than it */
    update: (id: string, body: { name?: string; capacity?: number | null; labIncharges?: string[]; teachersPerLab?: number; slotsPerLab?: number }) => request<Lab & { tooSmall: TooSmallRoom[] }>(`/labs/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) }),
    mapCourse: (labId: string, courseId: string) =>
      request('/labs/mapping', { method: 'POST', body: JSON.stringify({ labId, courseId }) }),
    unmapCourse: (labId: string, courseId: string) =>
      request<void>(`/labs/mapping?labId=${encodeURIComponent(labId)}&courseId=${encodeURIComponent(courseId)}`, { method: 'DELETE' }),
    subjectMappings: () => request<{ labId: string; subjectId: string; sectionId: string | null }[]>('/labs/subject-mapping'),
    mapSubject: (labId: string, subjectId: string, sectionId?: string | null) =>
      request('/labs/subject-mapping', { method: 'POST', body: JSON.stringify({ labId, subjectId, sectionId: sectionId ?? null }) }),
    unmapSubject: (labId: string, subjectId: string, sectionId?: string | null) =>
      request<void>(`/labs/subject-mapping?labId=${encodeURIComponent(labId)}&subjectId=${encodeURIComponent(subjectId)}${sectionId ? `&sectionId=${encodeURIComponent(sectionId)}` : ''}`, { method: 'DELETE' }),
    /** replace the subject's rooms for all sections at once; the pool may be short while it is being built */
    setSubjectRooms: (subjectId: string, labIds: string[]) =>
      request<{ success: boolean; subjectId: string; labIds: string[]; warning?: string; tooSmall?: TooSmallRoom[] }>('/labs/subject-mapping', { method: 'PUT', body: JSON.stringify({ subjectId, labIds }) }),
  },
  config: {
    get: () => request<ScheduleConfig>('/config'),
    update: (cfg: ScheduleConfig) => request<ScheduleConfig>('/config', { method: 'PUT', body: JSON.stringify(cfg) }),
  },
  subjects: {
    list: () => request<Subject[]>('/subjects'),
    create: (s: Subject) => request<Subject>('/subjects', { method: 'POST', body: JSON.stringify(s) }),
    update: (id: string, s: Omit<Subject, 'id'>) => request<Subject>(`/subjects/${id}`, { method: 'PUT', body: JSON.stringify({ id, ...s }) }),
    remove: (id: string) => request<void>(`/subjects/${id}`, { method: 'DELETE' }),
  },
  sectionSubjects: {
    list: () => request<SectionSubject[]>('/section-subjects'),
    create: (s: Omit<SectionSubject, 'id'>) => request<SectionSubject>('/section-subjects', { method: 'POST', body: JSON.stringify(s) }),
  },
  teachingAssignments: {
    list: () => request<TeachingAssignment[]>('/teaching-assignments'),
    create: (a: Omit<TeachingAssignment, 'id'>) => request<TeachingAssignment>('/teaching-assignments', { method: 'POST', body: JSON.stringify(a) }),
    remove: (id: number) => request<void>(`/teaching-assignments/${id}`, { method: 'DELETE' }),
    getSectionAllocation: (year: string, semester: string) =>
      request<any>(`/teaching-assignments/section-allocation?year=${encodeURIComponent(year)}&semester=${encodeURIComponent(semester)}`),
    commitSectionAllocation: (payload: { year: string; semester: string; allocations: Array<{ facultyId: string; sectionSubjectId: number; component: 'THEORY' | 'LAB'; batch?: string }> }) =>
      request<any>('/teaching-assignments/commit-section-allocation', { method: 'POST', body: JSON.stringify(payload) }),
  },
  workload: {
    listRequirements: () => request<CourseRequirement[]>('/workload/requirements'),
    createRequirement: (r: CourseRequirement) =>
      request('/workload/requirements', { method: 'POST', body: JSON.stringify(r) }),
    listTeacherAssignments: () => request<TeacherAssignment[]>('/workload/teacher-assignments'),
    createTeacherAssignment: (a: TeacherAssignment) =>
      request('/workload/teacher-assignments', { method: 'POST', body: JSON.stringify(a) }),
  },
  importMaster: {
    preview: (file: File) => {
      const form = new FormData()
      form.append('file', file)
      return request<MasterImportPreview>('/import/master/preview', { method: 'POST', body: form, timeoutMs: 120_000 }, [422])
    },
    status: () => request<MasterDatasetStatus>('/import/master/status'),
    commit: (file: File) => {
      const form = new FormData()
      form.append('file', file)
      return request<MasterImportCommitResult>('/import/master/commit', { method: 'POST', body: form, timeoutMs: 120_000 })
    },
  },
  importFacultyWorkload: (file: File) => {
    const form = new FormData()
    form.append('file', file)
    return request<{ totalRows: number; imported: number; rejected: number; rejectedRows: { row: number; issues: unknown }[] }>(
      '/import/faculty-workload',
      { method: 'POST', body: form, timeoutMs: 120_000 }
    )
  },
  importSubjects: (file: File) => {
    const form = new FormData()
    form.append('file', file)
    return request<{ totalRows: number; imported: number; rejected: number; rejectedRows: { row: number; issues: unknown }[] }>(
      '/import/subjects',
      { method: 'POST', body: form, timeoutMs: 120_000 }
    )
  },
  timetable: {
    visibility: () => request<{ canSeeOthers: boolean; canDownloadSheets: boolean }>('/timetable/visibility'),
    status: () => request<GenerationStatus>('/timetable/status'),
    resetStatus: () => request<{ ok: boolean; status: GenerationStatus }>('/timetable/reset-status', { method: 'POST' }),
    deleteSemester: (semester: string) =>
      request<{ ok: boolean; semester: string; deleted: number; remaining: number }>(
        `/timetable/semester/${encodeURIComponent(semester)}`,
        { method: 'DELETE' }
      ),
    resetAll: () =>
      request<{ ok: boolean; deletedRuns: number }>(
        '/timetable/reset-all',
        { method: 'DELETE' }
      ),
    generate: (scope?: { year: string; semester: string }) =>
      request<GenerationResult>('/timetable/generate', { method: 'POST', body: JSON.stringify(scope ?? {}), timeoutMs: 180_000 }),
    generateLabs: (scope?: { year?: string; semester?: string }) =>
      request<{ ok: boolean; status: string; semester?: string; labRoomsAssigned: number; roomsUsed: string[]; message: string }>('/timetable/generate-labs', { method: 'POST', body: JSON.stringify(scope ?? {}), timeoutMs: 60_000 }),
    preflight: (scope?: { year: string; semester: string }) => {
      const query = scope ? `?year=${encodeURIComponent(scope.year)}&semester=${encodeURIComponent(scope.semester)}` : ''
      return request<PreflightResult>(`/timetable/preflight${query}`, { timeoutMs: 60_000 })
    },
    regenerate: () => request<GenerationResult>('/timetable/regenerate', { method: 'POST', timeoutMs: 180_000 }),
    run: (runId: number) => request<RunDetail>(`/timetable/runs/${runId}`),
    master: () => request<{ runId: number; status: TimetableStatus; generatedAt: string; assignments: Assignment[] }>(
      '/timetable/master'
    ),
    section: (sectionId: string) =>
      request<{ runId: number; sectionId: string; assignments: Assignment[] }>(`/timetable/section/${sectionId}`),
    faculty: (facultyId: string) =>
      request<{ runId: number; facultyId: string; assignments: Assignment[] }>(`/timetable/faculty/${facultyId}`),
    lab: (labId: string) =>
      request<{ runId: number; labId: string; assignments: Assignment[] }>(`/timetable/lab/${labId}`),
    conflicts: (runId: number) =>
      request<{ runId: number; conflicts: Conflict[]; unscheduled: unknown[] }>(`/timetable/conflicts/${runId}`),
  },
  results: {
    mine: () => request<{ results: FacultyResultRow[]; summary: ResultSummary }>('/faculty/results'),
    add: (b: { academicYear: string; semester: string; subjectId?: string | null; subjectName?: string; subjectCode?: string | null; sectionsHandled?: number | null; studentsAppeared?: number | null; passPercent: number }) =>
      request<FacultyResultRow>('/faculty/results', { method: 'POST', body: JSON.stringify(b) }),
    remove: (id: number) => request<{ success: boolean }>(`/faculty/results/${id}`, { method: 'DELETE' }),
    hodOverview: () => request<Record<string, { count: number; average: number | null; weightedAverage: number | null }>>('/hod/faculty-results'),
    hodAll: () => request<{ teachers: { facultyId: string; name: string; designation: string | null; results: FacultyResultRow[]; summary: ResultSummary }[]; totalTeachers: number }>('/hod/faculty-results-all'),
    hodDetail: (facultyId: string) => request<{ results: FacultyResultRow[]; summary: ResultSummary }>(`/hod/faculty-results/${encodeURIComponent(facultyId)}`),
  },
  contact: {
    update: (b: { email?: string | null; phone?: string | null }) => request<{ email: string | null; phone: string | null }>('/faculty/me/contact', { method: 'PATCH', body: JSON.stringify(b) }),
  },
  photo: {
    set: (facultyId: string, image: string) => request<{ success: boolean; photoAt: string }>(`/faculty/${encodeURIComponent(facultyId)}/photo`, { method: 'PUT', body: JSON.stringify({ image }) }),
    remove: (facultyId: string) => request<{ success: boolean }>(`/faculty/${encodeURIComponent(facultyId)}/photo`, { method: 'DELETE' }),
  },
  leave: {
    preview: (from: string, to: string, facultyId?: string) => request<{ facultyId: string; facultyName?: string; facultyEmail?: string | null; facultyDesignation?: string | null; hodId?: string | null; hodName?: string; hodEmail?: string | null; timetableReady: boolean; overlapsLeaveId: number | null; letter: string; slots: LeaveSlotView[] }>(`/leave/preview?from=${from}&to=${to}${facultyId ? `&facultyId=${encodeURIComponent(facultyId)}` : ''}`),
    letter: (from: string, to: string, reason: string, facultyId?: string) => request<{ letter: string; facultyName?: string; facultyEmail?: string | null; hodId?: string | null; hodName?: string; hodEmail?: string | null }>(`/leave/letter?from=${from}&to=${to}&reason=${encodeURIComponent(reason)}${facultyId ? `&facultyId=${encodeURIComponent(facultyId)}` : ''}`),
    create: (b: { fromDate: string; toDate: string; reason: string; letter?: string; proposed?: Record<string, string[]>; facultyId?: string }) => request<{ ok: boolean; id: number; classes: number }>('/leave', { method: 'POST', body: JSON.stringify(b) }),
    list: () => request<LeaveListItem[]>('/leave'),
    get: (id: number) => request<LeaveDetail>(`/leave/${id}`),
    summary: () => request<LeaveSummary>('/leave/summary'),
    absence: () => request<AbsenceReport>('/leave/absence'),
    calendar: (month: string) => request<LeaveCalendar>(`/leave/calendar?month=${month}`),
    scoreboard: () => request<{ facultyId: string; name: string; leaveRequests: number; leaveDays: number; periodsMissed: number; periodsCovered: number }[]>('/leave/scoreboard'),
    assign: (id: number, slotKey: string, facultyId: string) => request<LeaveDetail>(`/leave/${id}/assign`, { method: 'POST', body: JSON.stringify({ slotKey, facultyId }) }),
    unassign: (id: number, slotKey: string) => request<LeaveDetail>(`/leave/${id}/assign?slot=${encodeURIComponent(slotKey)}`, { method: 'DELETE' }),
    decide: (id: number, action: 'APPROVE' | 'REJECT', note?: string) => request<LeaveDetail>(`/leave/${id}/decision`, { method: 'POST', body: JSON.stringify({ action, note }) }),
    cancel: (id: number) => request<{ ok: boolean }>(`/leave/${id}/cancel`, { method: 'POST' }),
    delete: (id: number) => request<{ ok: boolean }>(`/leave/${id}`, { method: 'DELETE' }),
    clearAll: () => request<{ ok: boolean; count: number }>('/leave/all', { method: 'DELETE' }),
  },
  reminders: {
    list: (from?: string, to?: string) => request<ReminderItem[]>(`/reminders?${from ? `from=${from}` : ''}${to ? `&to=${to}` : ''}`),
    create: (b: { date: string; time?: string | null; title: string; note?: string; audience?: 'me' | 'all' }) => request<ReminderItem>('/reminders', { method: 'POST', body: JSON.stringify(b) }),
    update: (id: number, b: Partial<{ date: string; time: string | null; title: string; note: string; done: boolean }>) => request<ReminderItem>(`/reminders/${id}`, { method: 'PUT', body: JSON.stringify(b) }),
    remove: (id: number) => request<{ ok: boolean }>(`/reminders/${id}`, { method: 'DELETE' }),
  },
  messages: {
    threads: () => request<MsgThread[]>('/messages/threads'),
    unread: () => request<{ count: number }>('/messages/unread'),
    thread: (otherId: string) => request<ChatMsg[]>(`/messages/thread/${encodeURIComponent(otherId)}`),
    send: (toId: string, text: string) => request<ChatMsg>('/messages', { method: 'POST', body: JSON.stringify({ toId, text }) }),
    broadcast: (text: string) => request<{ success: boolean; count: number }>('/messages/broadcast', { method: 'POST', body: JSON.stringify({ text }) }),
    clearAll: () => request<{ ok: boolean; count?: number }>('/messages/all', { method: 'DELETE' }),
    clearThread: (otherId: string) => request<{ ok: boolean }>(`/messages/thread/${encodeURIComponent(otherId)}`, { method: 'DELETE' }),
  },
  uploads: {
    signature: () =>
      request<{
        signature: string
        timestamp: number
        apiKey: string
        cloudName: string
        folder: string
      }>('/uploads/signature', { method: 'POST' }),
  },
  attachments: {
    save: (data: {
      url: string
      publicId: string
      filename: string
      mimeType: string
      sizeBytes: number
      contextId?: string | null
    }) =>
      request<{ attachment: import('./types').ChatAttachment }>('/attachments', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    trackAccess: (id: string) =>
      request<{ ok?: boolean }>(`/attachments/${encodeURIComponent(id)}`).catch(() => {}),
    delete: (id: string) =>
      request<{ success: boolean; message: string }>(`/attachments/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
  },
  chat: {
    teachers: () => request<{ teachers: import('./types').ChatTeacher[] }>('/chat/teachers'),
    conversations: () => request<{ conversations: import('./types').ChatConversationItem[] }>('/chat/conversations'),
    direct: (targetFacultyId: string) =>
      request<{ conversation: import('./types').ChatConversationItem }>('/chat/conversations/direct', {
        method: 'POST',
        body: JSON.stringify({ targetFacultyId }),
      }),
    createGroup: (data: { name: string; description?: string; photoUrl?: string; memberIds: string[] }) =>
      request<{ conversation: import('./types').ChatConversationItem }>('/chat/conversations/group', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    getConversation: (chatId: string) =>
      request<{ conversation: import('./types').ChatConversationItem; members: import('./types').ChatMemberProfile[] }>(`/chat/conversations/${encodeURIComponent(chatId)}`),
    updateGroup: (chatId: string, data: { name?: string; description?: string; photoUrl?: string }) =>
      request<{ conversation: import('./types').ChatConversationItem }>(`/chat/conversations/${encodeURIComponent(chatId)}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      }),
    addMembers: (chatId: string, memberIds: string[]) =>
      request<{ conversation: import('./types').ChatConversationItem }>(`/chat/conversations/${encodeURIComponent(chatId)}/members`, {
        method: 'POST',
        body: JSON.stringify({ memberIds }),
      }),
    removeMember: (chatId: string, facultyId: string) =>
      request<{ success: boolean; conversation: import('./types').ChatConversationItem }>(`/chat/conversations/${encodeURIComponent(chatId)}/members/${encodeURIComponent(facultyId)}`, {
        method: 'DELETE',
      }),
    deleteConversation: (chatId: string) =>
      request<{ success: boolean }>(`/chat/conversations/${encodeURIComponent(chatId)}`, {
        method: 'DELETE',
      }),
    messages: (chatId: string, since?: string, limit?: number) => {
      const q = new URLSearchParams()
      if (since) q.set('since', since)
      if (limit) q.set('limit', String(limit))
      const qs = q.toString() ? `?${q.toString()}` : ''
      return request<{ messages: import('./types').ChatMessage[] }>(`/chat/conversations/${encodeURIComponent(chatId)}/messages${qs}`)
    },
    sendMessage: (
      chatId: string,
      data: {
        text?: string
        attachment?: import('./types').ChatAttachment | null
        replyTo?: { id: string; senderName: string; text: string } | null
      }
    ) =>
      request<{ message: import('./types').ChatMessage }>(`/chat/conversations/${encodeURIComponent(chatId)}/messages`, {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    forwardMessage: (data: { messageId: string; targetChatIds: string[]; optionalNote?: string }) =>
      request<{ success: boolean; count: number; messages: import('./types').ChatMessage[] }>('/chat/messages/forward', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    reactMessage: (chatId: string, messageId: string, emoji: string) =>
      request<{ success: boolean; reactions: Record<string, string[]> }>(
        `/chat/conversations/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/react`,
        {
          method: 'POST',
          body: JSON.stringify({ emoji }),
        }
      ),
    starMessage: (chatId: string, messageId: string) =>
      request<{ success: boolean; starred: boolean }>(
        `/chat/conversations/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/star`,
        { method: 'POST' }
      ),
    deleteMessage: (chatId: string, messageId: string, forEveryone?: boolean) =>
      request<{ success: boolean; deletedForEveryone: boolean }>(
        `/chat/conversations/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}${forEveryone ? '?forEveryone=true' : ''}`,
        { method: 'DELETE' }
      ),
    uploadAttachment: (data: { filename: string; mimeType: string; data: string }) =>
      request<{ attachment: import('./types').ChatAttachment }>('/chat/attachments', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    getAttachmentUrl: (path: string, options?: { download?: boolean }): string => {
      if (!path) return ''
      if (path.startsWith('http://') || path.startsWith('https://')) {
        return path
      }
      const token = getSessionToken()
      const base = getApiBase()
      const cleanPath = path.startsWith('/') ? path : `/${path}`
      const url = `${base}${cleanPath}`
      const q = new URLSearchParams()
      if (token) q.set('token', token)
      if (options?.download) q.set('download', '1')
      const qs = q.toString() ? `?${q.toString()}` : ''
      return `${url}${qs}`
    },
    downloadAttachment: async (url: string, filename: string, attachmentId?: string): Promise<void> => {
      const token = getSessionToken()
      const base = getApiBase()
      const q = new URLSearchParams()
      if (url) q.set('url', url)
      if (filename) q.set('filename', filename)
      if (attachmentId) q.set('id', attachmentId)

      const downloadEndpoint = `${base}/attachments/download?${q.toString()}`

      const res = await fetch(downloadEndpoint, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      })
      if (!res.ok) {
        throw new Error(`Download failed (${res.status})`)
      }
      const blob = await res.blob()
      const blobUrl = window.URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.style.display = 'none'
      a.href = blobUrl
      a.download = filename || 'download'
      document.body.appendChild(a)
      a.click()
      setTimeout(() => {
        document.body.removeChild(a)
        window.URL.revokeObjectURL(blobUrl)
      }, 1000)
    },
    setTyping: (chatId: string, isTyping: boolean) =>
      request<{ ok: boolean }>(`/chat/conversations/${encodeURIComponent(chatId)}/typing`, {
        method: 'POST',
        body: JSON.stringify({ isTyping }),
      }),
    getTyping: (chatId: string) =>
      request<{ typing: { facultyId: string; name: string }[] }>(`/chat/conversations/${encodeURIComponent(chatId)}/typing`),
    draftAiMessage: (data: {
      chatId: string
      prompt?: string
      existingText?: string
      tone?: 'formal' | 'friendly' | 'crisp' | 'urgent'
      intent?: 'compose' | 'polish' | 'reply'
    }) =>
      request<{ text: string; source: 'ai' | 'template' }>('/chat/ai/draft', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    heartbeat: () =>
      request<{ ok: boolean; isOnline: boolean }>('/chat/heartbeat', {
        method: 'POST',
      }),
    markDelivered: (chatId: string) =>
      request<{ ok: boolean }>(`/chat/conversations/${encodeURIComponent(chatId)}/delivered`, {
        method: 'POST',
      }),
    getPresence: (facultyId: string) =>
      request<{ isOnline: boolean; lastSeenAt: string | null }>(`/chat/presence/${encodeURIComponent(facultyId)}`),
  },
  erase: {
    summary: () => request<{ preferences: number; teachingAssignments: number; workloadAllocations: number; generatedRuns: number }>('/hod/erase/summary'),
    preferences: (password: string) => request<{ success: boolean; erasedPreferences: number }>('/hod/erase/preferences', { method: 'POST', body: JSON.stringify({ password }) }),
    allocation: (password: string) => request<{ success: boolean; erased: { teachingAssignments: number; workloadAllocations: number; generatedRuns: number } }>('/hod/erase/allocation', { method: 'POST', body: JSON.stringify({ password }) }),
  },
  bulkImport: {
    preview: (kind: ImportKind, file: File, mode: ImportMode = 'add') => {
      const fd = new FormData(); fd.append('mode', mode); fd.append('file', file)
      return request<ImportPreview>(`/setup/import/${kind}/preview`, { method: 'POST', body: fd })
    },
    validate: (kind: ImportKind, rows: StagedRow[], mode: ImportMode = 'add') => request<{ rows: CheckedRow[]; summary: ImportSummary }>(`/setup/import/${kind}/validate`, { method: 'POST', body: JSON.stringify({ rows, mode }) }),
    commit: (kind: ImportKind, rows: StagedRow[], skipInvalid = false, opts: { mode?: ImportMode; password?: string } = {}) =>
      request<ImportCommit>(`/setup/import/${kind}/commit`, { method: 'POST', body: JSON.stringify({ rows, skipInvalid, ...opts }) }),
    dataCheck: () => request<DataCheck>('/setup/import/data-check'),
  },
  assistant: {
    status: () => request<{ enabled: boolean }>('/assistant/status'),
    chat: (messages: { role: 'user' | 'assistant'; content: string }[], sessionId?: string) =>
      request<{ reply: string; drafts: { facultyId: string; name: string; email: string | null; subject: string; body: string }[]; sessionId?: string }>('/assistant/chat', { method: 'POST', body: JSON.stringify({ messages, sessionId }), timeoutMs: 90_000 }),
  },
  mail: {
    status: () => request<MailStatus>('/hod/mail/status'),
    check: () => request<{ ok: boolean; message: string }>('/hod/mail/check', { method: 'POST', timeoutMs: 60_000 }),
    draft: (facultyId: string, prompt: string) => request<{ subject: string; body: string; source: 'ai' | 'template' }>('/hod/mail/draft', { method: 'POST', body: JSON.stringify({ facultyId, prompt }) }),
    send: (b: { facultyId: string; subject: string; body: string; credentials: 'none' | 'id' | 'new' }) => request<{ sent: boolean; to: string }>('/hod/mail/send', { method: 'POST', body: JSON.stringify(b), timeoutMs: 60_000 }),
    log: (facultyId: string) => request<MailLogRow[]>(`/hod/mail/log?facultyId=${encodeURIComponent(facultyId)}`),
  },
  setup: {
    overview: () => request<SetupOverview>('/setup/overview'),
    listSubjects: () => request<SetupSubject[]>('/setup/subjects'),
    createSubject: (b: SetupSubjectInput) => request<{ id: string }>('/setup/subjects', { method: 'POST', body: JSON.stringify(b) }),
    updateSubject: (id: string, b: SetupSubjectInput) => request<{ id: string }>(`/setup/subjects/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(b) }),
    mergeCandidates: () => request<{ semester: string; theoryId: string; theoryCode: string; theoryName: string; theoryPeriods: number; labId: string; labCode: string; labName: string; labPeriods: number }[]>('/setup/subjects/merge-candidates'),
    mergeLab: (theoryId: string, labId: string) => request<{ success: boolean; id: string; clearedTimetableRuns: number }>('/setup/subjects/merge-lab', { method: 'POST', body: JSON.stringify({ theoryId, labId }) }),
    deleteSubject: (id: string) => request<{ success: boolean }>(`/setup/subjects/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    applyElectivesBasket: (b: { semester: string; groups: ElectiveBasketGroup[] }) =>
      request<{ success: boolean; updatedCount: number; groups: ElectiveBasketGroup[]; warnings: string[] }>('/setup/electives-basket', { method: 'POST', body: JSON.stringify(b) }),
    getElectivesBasket: (semester: string) =>
      request<ElectiveBasketResponse>(`/setup/electives-basket?semester=${encodeURIComponent(semester)}`),
    /** teachers shared with other departments: their fixed periods, weekly maximum and periods taught here, plus the week grid */
    fixedPeriods: () => request<FixedPeriods>('/setup/fixed-periods'),
    /** an empty list removes the teacher from the list (any time again) */
    setTeacherFixedPeriods: (facultyId: string, slots: FixedSlot[], maxWeekly?: number | null) =>
      request<FixedPeriods & { saved: FixedTeacher | null }>(`/setup/faculty/${encodeURIComponent(facultyId)}/fixed-periods`, { method: 'PUT', body: JSON.stringify({ slots, maxWeekly: maxWeekly ?? null }) }),
    pinnedSlots: (semester?: string) =>
      request<PinnedSlot[]>(`/setup/pinned-slots${semester ? `?semester=${encodeURIComponent(semester)}` : ''}`),
    setPinnedSlots: (sectionId: string, slots: Array<Omit<PinnedSlot, 'id' | 'sectionId'>>) =>
      request<{ slots: PinnedSlot[] }>(`/setup/pinned-slots/${encodeURIComponent(sectionId)}`, {
        method: 'PUT',
        body: JSON.stringify({ slots }),
      }),
    clearPinnedSlots: (sectionId: string) =>
      request<{ success: boolean }>(`/setup/pinned-slots/${encodeURIComponent(sectionId)}`, {
        method: 'DELETE',
      }),
    createSections: (semester: string, count: number) => request<{ created: string[] }>('/setup/sections', { method: 'POST', body: JSON.stringify({ semester, count }) }),
    /** class strength (students) of one section; null clears. `tooSmall` lists lab rooms now smaller than the class */
    setSectionStrength: (id: string, studentCount: number | null) => request<{ id: string; studentCount: number | null; tooSmall: TooSmallRoom[] }>(`/setup/sections/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ studentCount }) }),
    setSemesterStrength: (semester: string, studentCount: number | null) => request<{ updated: number; studentCount: number | null; tooSmall: TooSmallRoom[] }>('/setup/sections/strength', { method: 'POST', body: JSON.stringify({ semester, studentCount }) }),
    setClassIncharge: (id: string, facultyId: string | null) => request<{ id: string; classIncharge: string | null }>(`/setup/sections/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ classIncharge: facultyId }) }),
    deleteSection: (id: string) => request<{ success: boolean }>(`/setup/sections/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    createTeacher: (b: { name: string; designation?: string | null; email?: string | null; allocationExperience?: number; maxWeeklyPeriods?: number }) =>
      request<IssuedLogin>('/setup/faculty', { method: 'POST', body: JSON.stringify(b) }),
    setWeeklyLimit: (limit: number) => request<{ success: boolean; limit: number; teachers: number; changed: number; over: { facultyId: string; name: string; load: number }[] }>('/setup/weekly-limit', { method: 'POST', body: JSON.stringify({ limit }) }),
    updateTeacher: (id: string, b: { name?: string; designation?: string | null; email?: string | null; phone?: string | null; allocationExperience?: number | null; maxWeeklyPeriods?: number; maxDailyPeriods?: number; ahod?: boolean }) =>
      request<any>(`/setup/faculty/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(b) }),
    issueLogin: (id: string, password?: string) => request<IssuedLogin>(`/setup/faculty/${encodeURIComponent(id)}/credentials`, { method: 'POST', body: JSON.stringify({ password }) }),
    issueMissingLogins: () => request<{ issued: IssuedLogin[] }>('/setup/faculty-credentials/missing', { method: 'POST' }),
    regenerateAndEmailPasswords: () =>
      request<RegeneratePasswordsResult>('/setup/faculty-credentials/regenerate-and-email', { method: 'POST' }),
    logins: () => request<Record<string, boolean>>('/setup/faculty-logins'),
    deleteTeacher: (id: string) => request<{ success: boolean }>(`/setup/faculty/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    listMentors: (semester?: string) =>
      request<{ mentorAllocations: MentorBand[] }>(`/setup/mentors${semester ? `?semester=${encodeURIComponent(semester)}` : ''}`),
    saveMentors: (semester: string, bands: Array<{ id?: string; startRoll: number | string; endRoll: number | string; facultyId: string | null; label?: string }>) =>
      request<{ success: boolean; semester: string; bandsCount: number; chatGroupId: string; chatGroupName: string; mentorAllocations: MentorBand[] }>('/setup/mentors', {
        method: 'POST',
        body: JSON.stringify({ semester, bands }),
      }),
    deleteMentorBand: (id: string) =>
      request<{ success: boolean; deleted: boolean }>(`/setup/mentors/band/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    deleteSemesterMentors: (semester: string) =>
      request<{ success: boolean }>(`/setup/mentors/semester/${encodeURIComponent(semester)}`, { method: 'DELETE' }),
  },
  facultyAllocation: {
    // Identity always comes from the authenticated session — these calls send no
    // client-trusted facultyId. The backend resolves (and re-verifies) it.
    getMe: () => request<FacultyProfile>('/faculty/me'),
    getPreferences: () => request<{ preferences: FacultyPreference[] }>('/faculty/preferences'),
    getHistory: () => request<{ history: FacultyHistoryItem[] }>('/faculty/history'),
    getAllocationPolicy: () => request<AllocationPolicyResponse>('/faculty/allocation-policy'),
    getCycleContext: () => request<CycleContextResponse>('/faculty/cycle-context'),
    getSubjectsForSemester: (semester: string) =>
      request<SemesterSubjectsResponse>(`/faculty/subjects?semester=${encodeURIComponent(semester)}`),
    saveDraft: (items: PreferenceItemPayload[]) =>
      request<{ success: boolean; status: string; preferences: FacultyPreference[] }>('/faculty/preferences/draft', {
        method: 'POST',
        body: JSON.stringify({ items }),
      }),
    submitPreferences: (items: PreferenceItemPayload[]) =>
      request<{ success: boolean; status: string; preferences: FacultyPreference[] }>('/faculty/preferences/submit', {
        method: 'POST',
        body: JSON.stringify({ items }),
      }),
    getSubjectDemand: (semester?: string, academicYear?: string) => {
      const q = new URLSearchParams()
      if (semester) q.set('semester', semester)
      if (academicYear) q.set('academicYear', academicYear)
      const qs = q.toString()
      return request<{ demand: SubjectDemandDTO[]; allowOverSubscription?: boolean }>(`/faculty/subject-demand${qs ? `?${qs}` : ''}`)
    },
    // ── lab-room preferences (which physical lab an instructor wants to handle) ──
    getLabRooms: (semester: string) =>
      request<FacultyLabRoomsResponse>(`/faculty/lab-rooms?semester=${encodeURIComponent(semester)}`),
    getLabPreferences: () =>
      request<{ preferences: LabRoomPreference[] }>('/faculty/lab-preferences'),
    saveLabDraft: (items: LabRoomPreferenceItem[]) =>
      request<{ success: boolean; status: string; preferences: LabRoomPreference[] }>('/faculty/lab-preferences/draft', {
        method: 'POST',
        body: JSON.stringify({ items }),
      }),
    submitLabPreferences: (items: LabRoomPreferenceItem[]) =>
      request<{ success: boolean; status: string; preferences: LabRoomPreference[] }>('/faculty/lab-preferences/submit', {
        method: 'POST',
        body: JSON.stringify({ items }),
      }),
    getHodLabPreferences: (semester?: string) => {
      const qs = semester ? `?semester=${encodeURIComponent(semester)}` : ''
      return request<HodLabPreferencesResponse>(`/hod/lab-preferences${qs}`)
    },
    reviewLabPreference: (id: number, status: string, comment?: string) =>
      request<{ success: boolean; preference: LabRoomPreference }>(`/hod/lab-preferences/${id}/review`, {
        method: 'POST', body: JSON.stringify({ status, comment }),
      }),
    changeLabPreference: (id: number, labId: string) =>
      request<{ success: boolean; preference: LabRoomPreference }>(`/hod/lab-preferences/${id}/change`, {
        method: 'POST', body: JSON.stringify({ labId }),
      }),
    deleteLabPreference: (id: number) =>
      request<{ success: boolean }>(`/hod/lab-preferences/${id}`, { method: 'DELETE' }),
    assignLabIncharge: (data: { labId: string; facultyId: string; assign?: boolean }) =>
      request<{ success: boolean; lab: LabRoomChoice }>('/hod/lab-assign', { method: 'POST', body: JSON.stringify(data) }),
    getHodPreferences: (semester?: string) => {
      const qs = semester ? `?semester=${encodeURIComponent(semester)}` : ''
      return request<{
        currentCycle: import('./academicCycle').AcademicCycle
        allowedSemesters: string[]
        semester: string | null
        year: string | null
        summary: { totalFaculty: number; submitted: number; approved: number; changesRequested: number; rejected: number; notSubmitted: number }
        preferences: any[]
        facultyRows: any[]
        demand: any[]
      }>(`/hod/preferences${qs}`)
    },
    getConfirmedAllocation: (semester?: string) => {
      const qs = semester ? `?semester=${encodeURIComponent(semester)}` : ''
      return request<{
        currentCycle: import('./academicCycle').AcademicCycle
        allowedSemesters: string[]
        semester: string | null
        year: string | null
        summary: { totalFaculty: number; confirmed: number; unallocated: number; totalAssignments: number }
        facultyRows: Array<{
          facultyId: string
          facultyName: string
          designation: string
          allocationExperience: number | null
          subjects: Array<{ subjectId: string; subjectCode: string; subjectName: string; component: string; sectionId: string; sectionName: string }>
        }>
      }>(`/hod/confirmed-allocation${qs}`)
    },
    editHodPreference: (id: number, patch: { subjectId?: string; preferenceRank?: number; requestedSections?: number; labConfirmed?: boolean }) =>
      request<{ success: boolean; preference: any }>(`/hod/preferences/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    reviewPreference: (id: number, status: string, comment?: string) =>
      request<{ success: boolean; preference: any }>(`/hod/preferences/${id}/review`, { method: 'POST', body: JSON.stringify({ status, comment }) }),
    getAllocationSettings: () => request<{
      config: any
      dynamicPolicy?: {
        enabled: boolean
        ready: boolean
        experienceCount: number
        bands: any[]
        effectiveBands: any[]
      }
    }>('/hod/allocation-settings'),
    saveAllocationSettings: (config: any) =>
      request<{ success: boolean; config: any }>('/hod/allocation-settings', { method: 'POST', body: JSON.stringify({ config }) }),
    getAcademicCycle: () =>
      request<{ currentCycle: import('./academicCycle').AcademicCycle; currentYear: string; allowedSemesters: string[] }>('/hod/academic-cycle'),
    setAcademicCycle: (cycle: import('./academicCycle').AcademicCycle, password: string, year?: string) =>
      request<{ success: boolean; currentCycle: import('./academicCycle').AcademicCycle; currentYear: string; labMappingsCleared?: number; allowedSemesters: string[] }>(
        '/hod/academic-cycle', { method: 'POST', body: JSON.stringify({ cycle, password, ...(year ? { year } : {}) }) }),
    updateFacultyExperience: (facultyId: string, allocationExperience: number) =>
      request<{ success: boolean }>(`/hod/faculty/${facultyId}`, { method: 'PATCH', body: JSON.stringify({ allocationExperience }) }),
    explainGenerationFailure: (report: any) =>
      request<{ success: boolean; explanation: any }>('/ai/explain-generation-failure', { method: 'POST', body: JSON.stringify({ report }) }),
    aiChat: (message: string, role: string) =>
      request<{ reply: string }>('/ai/chat', { method: 'POST', body: JSON.stringify({ message, role }) }),
    getReadiness: () =>
      request<{ readiness: Array<import('./types').SemesterReadiness> }>('/readiness'),
    // Workload Templates & Allocation (Phase 2 V1)
    getWorkloadTemplates: () => request<Array<{ id: string; name: string; theoryPeriodsPerSection: number; labPeriodsPerSection: number; description?: string }>>('/workload-templates'),
    createWorkloadTemplate: (data: { name: string; theoryPeriodsPerSection: number; labPeriodsPerSection: number; description?: string }) =>
      request<{ id: string; name: string; theoryPeriodsPerSection: number; labPeriodsPerSection: number; description?: string }>('/workload-templates', { method: 'POST', body: JSON.stringify(data) }),
    updateWorkloadTemplate: (id: string, data: { name: string; theoryPeriodsPerSection: number; labPeriodsPerSection: number; description?: string }) =>
      request<{ id: string; name: string; theoryPeriodsPerSection: number; labPeriodsPerSection: number; description?: string }>(`/workload-templates/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    deleteWorkloadTemplate: (id: string) =>
      request<{ success: boolean }>(`/workload-templates/${id}`, { method: 'DELETE' }),
    getWorkloadSummary: (semester: string) =>
      request<{ semester: string; activeSectionCount: number; subjectSummaries: any[]; facultySummaries: any[]; stagedAllocations?: any[] }>(`/hod/workload-summary?semester=${encodeURIComponent(semester)}`),
    allocateWorkload: (data: { semester: string; subjectId: string; templateId: string; facultyId: string; assignedSectionIds?: string[] }) =>
      request<any>('/hod/allocate-workload', { method: 'POST', body: JSON.stringify(data) }),
    approveWorkloadAllocation: (semester: string, subjectId?: string) =>
      request<{ success: boolean; approvedAllocationsCount: number; syncedTeachingAssignmentsCount: number }>('/hod/approve-workload-allocation', { method: 'POST', body: JSON.stringify({ semester, subjectId }) }),
    getAssignBoard: (semester: string) =>
      request<AssignBoard>(`/hod/assign-board?semester=${encodeURIComponent(semester)}`),
    assignSections: (data: {
      semester: string
      subjectId: string
      facultyId: string
      partnerFacultyId?: string
      partnerSectionIds?: string[]
      component?: 'ALL' | 'THEORY' | 'LAB'
      batch?: string | null
      sectionCount?: number
      sectionIds?: string[]
      override?: boolean
    }) =>
      request<{ success: boolean; assignedSectionIds: string[]; addedPeriods: number; facultyLoad: number; facultyMax: number }>('/hod/assign', { method: 'POST', body: JSON.stringify(data) }),
    assignSectionFaculty: (data: {
      semester: string
      subjectId: string
      sectionId: string
      primaryFacultyId?: string
      partnerFacultyId?: string | null
      component?: 'ALL' | 'THEORY' | 'LAB'
      batch?: string | null
    }) =>
      request<{ success: boolean }>('/hod/assign-section-faculty', { method: 'POST', body: JSON.stringify(data) }),
    removeCoFaculty: (data: { subjectId: string; sectionId: string; facultyId: string }) =>
      request<{ success: boolean; removed: number }>('/hod/remove-co-faculty', { method: 'POST', body: JSON.stringify(data) }),
    changePreferenceSubject: (id: number, subjectId: string) =>
      request<{ success: boolean }>(`/hod/preferences/${id}/change`, { method: 'POST', body: JSON.stringify({ subjectId }) }),
    deletePreference: (id: number) =>
      request<{ success: boolean }>(`/hod/preferences/${id}`, { method: 'DELETE' }),
    staffing: () => request<StaffingReport>('/hod/staffing'),
    teacherWorkload: () => request<{ cap: number; timetableRun: number | null; days: string[]; teachers: TeacherWorkload[] }>('/hod/teacher-workload'),
    workloadStatus: () => request<WorkloadStatus>('/hod/workload/status'),
    applyPlan: (data: { semester: string; subjectId: string; allocations: { facultyId: string; sectionCount: number }[]; override?: boolean }) =>
      request<{ success: boolean; assignedSections: number; staffing: StaffingReport }>('/hod/apply-plan', { method: 'POST', body: JSON.stringify(data) }),
    reassign: (data: { subjectId: string; fromFacultyId: string; toFacultyId: string; sectionIds?: string[]; override?: boolean }) =>
      request<{ success: boolean; movedPeriods: number; newLoad: number; max: number }>('/hod/reassign', { method: 'POST', body: JSON.stringify(data) }),
    autoAssign: (data: { semester: string; subjectId?: string; dryRun?: boolean }) =>
      request<AutoAssignResult>('/hod/auto-assign', { method: 'POST', body: JSON.stringify(data) }),
    unassignSections: (data: { subjectId: string; facultyId: string; sectionIds?: string[] }) =>
      request<{ success: boolean; removed: number }>('/hod/unassign', { method: 'POST', body: JSON.stringify(data) }),
  },
}


// ── Past results: the last two semesters (Step 5) ──
export interface PastTerm { academicYear: string; parity: 'ODD' | 'EVEN'; label: string }
export interface PastTerms { current: { academicYear: string; cycle: 'ODD' | 'EVEN' | 'BOTH' }; pastOdd: PastTerm; pastEven: PastTerm }
export interface PastResultRow {
  id: number; academicYear: string; semester: string
  subjectId: string | null; subjectCode: string | null; subjectName: string; shortName: string
  sections: string[]; passPercent: number
}
export interface PastResultInput {
  academicYear: string; semester: string; subjectId?: string; subjectName?: string; sections: string[]; passPercent: number
}
export const pastResultsApi = {
  /** Own past two semesters; HOD may pass any facultyId. */
  get: (facultyId?: string) =>
    request<{ facultyId: string; terms: PastTerms; pastOdd: PastResultRow[]; pastEven: PastResultRow[] }>(`/faculty/past-results${facultyId ? `?facultyId=${encodeURIComponent(facultyId)}` : ''}`),
  /** HOD: every teacher who has entries in the two past terms. */
  all: () => request<{ terms: PastTerms; byTeacher: Record<string, { pastOdd: PastResultRow[]; pastEven: PastResultRow[] }> }>('/hod/past-results'),
  add: (b: PastResultInput & { facultyId?: string }) =>
    request<FacultyResultRow>('/faculty/results', { method: 'POST', body: JSON.stringify(b) }),
  update: (id: number, b: Partial<PastResultInput>) =>
    request<FacultyResultRow>(`/faculty/results/${id}`, { method: 'PATCH', body: JSON.stringify(b) }),
  remove: (id: number) => request<{ success: boolean }>(`/faculty/results/${id}`, { method: 'DELETE' }),
}

/** HOD: teachers' subject choices of the current cycle with their past results, as an Excel sheet. */
export const downloadAllocationExcel = (semester = 'all') =>
  downloadFile(`/hod/allocation/export.xlsx?semester=${encodeURIComponent(semester)}`, 'Teacher-Preferences.xlsx')

// ── Leave: dashboard alerts, expiry and the automatic substitution at 10:00 (Step 13) ──
/* these add fields to the leave types above (declaration merging) */
export interface LeaveSlotView { /** began without a substitute */ missed?: boolean; /** the substitute was chosen automatically */ autoAssigned?: boolean }
export interface LeaveAutoRun { date: string; at: string; assigned: string[]; nobody: string[]; missed: string[] }
export interface LeaveDetail { autoTime?: string; autoRuns?: LeaveAutoRun[]; today?: string }
export interface CalendarSubstitution { auto?: boolean }
export interface LeaveDuty { auto?: boolean }
export interface LeaveAlertItem {
  key: string; startPeriod: number; endPeriod: number; sectionId: string; subject: string; blockType: 'THEORY' | 'LAB'
  state: 'COVERED' | 'OPEN' | 'MISSED'; substituteName: string | null; auto: boolean; inPlaceOfName: string | null
}
export interface LeaveAlert {
  kind: 'LEAVE' | 'MY_LEAVE' | 'COVER'; leaveId: number; facultyId: string; facultyName: string
  date: string; when: 'TODAY' | 'TOMORROW' | 'LATER'; highlight: boolean; status: LeaveStatus; fromDate: string; toDate: string
  classes: number; covered: number; open: number; missed: number
  /** assigned / nobody: what the run of that day did */
  auto: { time: string; state: 'NEEDS_APPROVAL' | 'SCHEDULED' | 'DONE' | 'NONE'; ranAt: string | null; assigned: number; nobody: number }
  items: LeaveAlertItem[]
}
export interface LeaveAutoSlot { key: string; date: string; startPeriod: number; endPeriod: number; sectionId: string; subjectId: string; subjectName: string; blockType: 'THEORY' | 'LAB' }
export interface LeaveAutoResult {
  leaveId: number; facultyId: string; facultyName: string
  assigned: (LeaveAutoSlot & { substituteId: string; substituteName: string; group: 'SAME_SUBJECT' | 'SECTION' | 'ANY' })[]
  nobody: LeaveAutoSlot[]; missed: LeaveAutoSlot[]; dropped: LeaveAutoSlot[]; alreadyCovered: number
}
export const leaveAutoApi = {
  /** the cards at the top of the dashboard (from 24 hours before a leave until its last day is over) */
  alerts: () => request<{ now: string; today: string; autoTime: string; alerts: LeaveAlert[] }>('/leave/alerts'),
  /** leave whose last day is not over yet */
  active: () => request<LeaveListItem[]>('/leave?active=1'),
  /** HOD: give every class of the leave from now on that has nobody a free teacher */
  autoAssign: (id: number) => request<{ result: LeaveAutoResult; approved: boolean; leave: LeaveDetail }>(`/leave/${id}/auto`, { method: 'POST' }),
}
/** a leave to open on the Leave page (set by a dashboard card) */
export const LEAVE_FOCUS_KEY = 'scedular-leave-focus'

// ── Subject pairs: "Subject A + B", one teacher takes both (Settings → Syllabus, Step 12) ──
export interface PairMember { id: string; code: string; name: string; short: string; deliveryType: string; theoryPeriods: number; labPeriods: number; load: string; credits?: number | null }
export interface SubjectPairView {
  id: string; subjectIds: [string, string]; createdAt: string; semester: string | null
  a: PairMember; b: PairMember; code: string; short: string; name: string
  /** sections taking both (the pair), only A, only B (each stays a subject on its own there) */
  common: string[]; onlyA: string[]; onlyB: string[]; active: number; staffed: number
  /** sections where the two subjects still have different teachers */
  mixed: string[]
}
export interface PairConflict { sectionId: string; options: { facultyId: string; name: string; holds: string }[]; defaultFacultyId: string }
export interface PairPreview {
  a: PairMember; b: PairMember; semester: string; code: string; short: string; name: string
  common: string[]; onlyA: string[]; onlyB: string[]
  conflicts: PairConflict[]; completes: { sectionId: string; facultyId: string; name: string; adds: string }[]
  sameTeacher: number; prefsMoved: number; warnings: string[]
}
export const subjectPairsApi = {
  list: (semester?: string) => request<SubjectPairView[]>(`/setup/subject-pairs${semester ? `?semester=${encodeURIComponent(semester)}` : ''}`),
  preview: (subjectIds: [string, string]) => request<PairPreview>('/setup/subject-pairs/preview', { method: 'POST', body: JSON.stringify({ subjectIds }) }),
  create: (subjectIds: [string, string], keep: Record<string, string>) =>
    request<{ success: boolean; message: string; pair: SubjectPairView; changedSections: number; completedSections: number }>('/setup/subject-pairs', { method: 'POST', body: JSON.stringify({ subjectIds, keep }) }),
  remove: (id: string) => request<{ success: boolean; message: string }>(`/setup/subject-pairs/${encodeURIComponent(id)}`, { method: 'DELETE' }),
}
// ── Paired labs: two LAB subjects, batch 1 and batch 2 swap every block (Settings → Syllabus) ──
export interface LabPairSection {
  sectionId: string; sectionName: string; studentCount: number | null; batch1: number; batch2: number
  teachers: { a: { ids: string[]; names: string[] }; b: { ids: string[]; names: string[] } }
  rooms: { a: string[]; b: string[] }
}
export interface LabPairView {
  id: string; subjectIds: [string, string]; createdAt: string; semester: string | null
  a: PairMember; b: PairMember; code: string; short: string; name: string
  /** sections taking both (the rotation), only A, only B (ordinary labs there) */
  common: string[]; onlyA: string[]; onlyB: string[]; active: number
  rounds: number; block: number; sessions: string[]
  sections: LabPairSection[]
  warnings: string[]
}
export const labPairsApi = {
  list: (semester?: string) => request<LabPairView[]>(`/setup/lab-pairs${semester ? `?semester=${encodeURIComponent(semester)}` : ''}`),
  preview: (subjectIds: [string, string]) => request<LabPairView>('/setup/lab-pairs/preview', { method: 'POST', body: JSON.stringify({ subjectIds }) }),
  create: (subjectIds: [string, string]) =>
    request<{ success: boolean; message: string; pair: LabPairView }>('/setup/lab-pairs', { method: 'POST', body: JSON.stringify({ subjectIds }) }),
  remove: (id: string) => request<{ success: boolean; message: string }>(`/setup/lab-pairs/${encodeURIComponent(id)}`, { method: 'DELETE' }),
}
/** a pair as one Assign-workload row: its two subjects (each with its own periods) */
export interface BoardPair {
  id: string; short: string
  members: { subjectId: string; code: string; short: string; name: string; deliveryType: string; theory: number; lab: number }[]
  onlyA: string[]; onlyB: string[]
}
export interface AssignBoardSubject {
  /** a pair's per-section load, "SCD 2T + QAP 1T" (never one subject's "T + L") */
  perSectionLabel?: string
  pair?: BoardPair
  /** a paired subject's own row: the sections that take only this subject */
  pairedOnlyHere?: { pairId: string; short: string }
}
export interface FacultyPairInfo { id: string; code: string; short: string; name: string; sections: number; members: PairMember[] }
export interface FacultySubjectDTO {
  /** on the pair's first subject: the pair is ONE option for preferences */
  pair?: FacultyPairInfo
  /** on the pair's second subject: the first subject's id (the option to show instead) */
  pairedWith?: string
}
