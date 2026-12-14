/**
 * SCEDULAR Server-Side AI Conversation Session Store
 * 
 * Features:
 * 1. Server-side conversation thread persistence per session ID (survives tab reloads).
 * 2. Rolling window (N = 6 turns = 3 exchanges) with incremental compression of older turns.
 * 3. Session-level tool execution cache to prevent re-calling tools with identical parameters.
 * 4. Automatic inactive session cleanup (2-hour TTL) to prevent memory leaks.
 */

import {
  semestersForCycle,
  isSpecificSemester,
  type AcademicCycle,
  type SpecificSemester,
} from '../utils/academicCycle.js'

export interface ChatMessageTurn {
  role: 'user' | 'assistant'
  content: string
  timestamp: number
  toolCallsSummary?: string[]
}

export interface ConversationSession {
  sessionId: string
  facultyId: string
  createdAt: number
  lastActiveAt: number
  turns: ChatMessageTurn[]
  runningSummary: string
  toolCache: Map<string, { result: unknown; timestamp: number }>
}

// In-memory sessions map keyed by sessionId
const sessions = new Map<string, ConversationSession>()

// Default rolling window: N = 6 active turns (3 user-assistant exchanges)
export const DEFAULT_ROLLING_WINDOW_N = 6

// Session expiration: 2 hours of inactivity
const SESSION_INACTIVITY_TTL_MS = 2 * 60 * 60 * 1000

/**
 * Clean up expired sessions periodically.
 */
function cleanupExpiredSessions() {
  const now = Date.now()
  for (const [id, sess] of sessions.entries()) {
    if (now - sess.lastActiveAt > SESSION_INACTIVITY_TTL_MS) {
      sessions.delete(id)
    }
  }
}

/**
 * Normalize semester/year parameter for tool caching.
 * Resolves 'Y1', 'YEAR 2', 'Y3', 'IV' into canonical semester identifiers based on academic cycle.
 */
export function normalizeTargetSemester(target: unknown, cycle: AcademicCycle = 'ODD'): string {
  if (!target) return 'AUTO'
  const raw = String(target).trim().toUpperCase()

  // Match Year aliases
  const yearMatch = /^(?:Y|YEAR\s*-?\s*)([1-4])$/i.exec(raw)
  if (yearMatch) {
    const yr = Number(yearMatch[1])
    const semMap: Record<number, { ODD: SpecificSemester; EVEN: SpecificSemester }> = {
      1: { ODD: 'I', EVEN: 'II' },
      2: { ODD: 'III', EVEN: 'IV' },
      3: { ODD: 'V', EVEN: 'VI' },
      4: { ODD: 'VII', EVEN: 'VIII' },
    }
    const pair = semMap[yr]
    if (pair) {
      return cycle === 'EVEN' ? pair.EVEN : pair.ODD
    }
  }

  // Exact semester Roman numerals
  if (isSpecificSemester(raw)) return raw

  // Academic cycles
  if (raw === 'ODD' || raw === 'EVEN' || raw === 'BOTH') return raw

  return raw
}

/**
 * Generate a canonical cache key for tool invocations across a session.
 */
export function normalizeToolKey(name: string, args: any, cycle: AcademicCycle = 'ODD'): string {
  if (name === 'audit_lab_capacity') {
    const normSem = normalizeTargetSemester(args?.targetSemester, cycle)
    const growth = typeof args?.headcountGrowthPercent === 'number' ? args.headcountGrowthPercent : (args?.headcountGrowthPercent ? Number(args.headcountGrowthPercent) : 0)
    const extra = typeof args?.additionalSections === 'number' ? args.additionalSections : (args?.additionalSections ? Number(args.additionalSections) : 0)
    return `audit_lab_capacity:${cycle}:${normSem}:${growth}:${extra}`
  }

  if (name === 'project_overview') {
    return 'project_overview:global'
  }

  if (name === 'timetable_problems') {
    return 'timetable_problems:latest'
  }

  if (name === 'workload_report') {
    return 'workload_report:department'
  }

  if (name === 'query_subjects' || name === 'find_subjects') {
    const sem = args?.semester ? String(args.semester).trim().toUpperCase() : 'ALL'
    const hasLab = (args?.hasLabPeriods === true || args?.deliveryType === 'LAB') ? 'LABS_ONLY' : (args?.hasLabPeriods === false ? 'THEORY_ONLY' : 'ALL')
    const q = String(args?.query ?? '').trim().toLowerCase()
    return `query_subjects:${sem}:${hasLab}:${q}`
  }

  // Generic canonical sort
  try {
    const sorted = Object.keys(args || {})
      .sort()
      .reduce((acc, k) => {
        acc[k] = args[k]
        return acc
      }, {} as Record<string, any>)
    return `${name}:${JSON.stringify(sorted)}`
  } catch {
    return `${name}:${String(args)}`
  }
}

/**
 * Retrieve or initialize an active session.
 */
export function getOrCreateSession(sessionId: string, facultyId: string): ConversationSession {
  cleanupExpiredSessions()

  let sess = sessions.get(sessionId)
  if (!sess) {
    sess = {
      sessionId,
      facultyId,
      createdAt: Date.now(),
      lastActiveAt: Date.now(),
      turns: [],
      runningSummary: '',
      toolCache: new Map(),
    }
    sessions.set(sessionId, sess)
  } else {
    sess.lastActiveAt = Date.now()
    if (facultyId && !sess.facultyId) sess.facultyId = facultyId
  }

  return sess
}

/**
 * Check if a tool has already executed with the same parameters in this session.
 */
export function checkSessionToolCache(sessionId: string, toolKey: string): unknown | undefined {
  const sess = sessions.get(sessionId)
  if (!sess) return undefined
  const entry = sess.toolCache.get(toolKey)
  if (entry) {
    return entry.result
  }
  return undefined
}

/**
 * Store a tool execution result in the session cache.
 */
export function setSessionToolCache(sessionId: string, toolKey: string, result: unknown): void {
  const sess = sessions.get(sessionId)
  if (!sess) return
  sess.toolCache.set(toolKey, {
    result,
    timestamp: Date.now(),
  })
}

/**
 * Compact summary distillation for turn pairs that roll out of the verbatim N window.
 * Avoids re-summarizing the entire thread from scratch.
 */
function distillTurnPair(userTurn: ChatMessageTurn, botTurn: ChatMessageTurn): string {
  const u = userTurn.content.replace(/\s+/g, ' ').trim()
  const q = u.length > 100 ? u.slice(0, 97) + '…' : u

  // Extract verdict or tool highlights if present
  let outcome = ''
  if (userTurn.toolCallsSummary && userTurn.toolCallsSummary.length > 0) {
    outcome = ` [Tools run: ${userTurn.toolCallsSummary.join('; ')}]`
  }

  // Look for verdict in bot message
  const verdictMatch = /(?:VERDICT|Verdict):\s*(🟢\s*FEASIBLE|🔴\s*PROVEN IMPOSSIBLE|🟠\s*BOTTLENECK DETECTED|🟡\s*INCONCLUSIVE|FEASIBLE|BOTTLENECK)/i.exec(botTurn.content)
  if (verdictMatch) {
    outcome += ` (Verdict: ${verdictMatch[1]})`
  }

  const bPreview = botTurn.content
    .split('\n')
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('#'))
    .slice(0, 2)
    .join(' ')
    .replace(/\s+/g, ' ')
  const a = bPreview.length > 120 ? bPreview.slice(0, 117) + '…' : bPreview

  return `User asked "${q}". Response: ${a}${outcome}`
}

/**
 * Append user and assistant turns to the session and maintain the rolling window.
 */
export function recordSessionTurns(opts: {
  sessionId: string
  facultyId: string
  userMessage: string
  assistantReply: string
  toolSummaries?: string[]
  windowSizeN?: number
}): void {
  const sess = getOrCreateSession(opts.sessionId, opts.facultyId)
  const now = Date.now()
  sess.lastActiveAt = now

  const userTurn: ChatMessageTurn = {
    role: 'user',
    content: opts.userMessage,
    timestamp: now,
    toolCallsSummary: opts.toolSummaries,
  }

  const botTurn: ChatMessageTurn = {
    role: 'assistant',
    content: opts.assistantReply,
    timestamp: now,
  }

  sess.turns.push(userTurn, botTurn)

  const N = opts.windowSizeN || DEFAULT_ROLLING_WINDOW_N

  // If turns exceed N, compress the oldest turns beyond N incrementally
  while (sess.turns.length > N) {
    const droppedUser = sess.turns.shift()
    const droppedBot = sess.turns.shift()
    if (droppedUser && droppedBot) {
      const summaryBullet = distillTurnPair(droppedUser, droppedBot)
      if (!sess.runningSummary) {
        sess.runningSummary = `Earlier in this chat session:\n• ${summaryBullet}`
      } else {
        // Keep running summary under ~8 bullets
        const lines = sess.runningSummary.split('\n• ')
        if (lines.length > 7) {
          sess.runningSummary = lines.slice(0, 1).join('\n') + '\n• ' + lines.slice(-6).join('\n• ') + `\n• ${summaryBullet}`
        } else {
          sess.runningSummary += `\n• ${summaryBullet}`
        }
      }
    } else {
      break
    }
  }
}

/**
 * Get the contextual turns to pass to the LLM (last N turns + rolling summary).
 */
export function getSessionLlmContext(sessionId: string, windowSizeN = DEFAULT_ROLLING_WINDOW_N): {
  recentTurns: Array<{ role: 'user' | 'assistant'; content: string }>
  runningSummary: string
  toolCache: Map<string, { result: unknown; timestamp: number }>
} {
  const sess = sessions.get(sessionId)
  if (!sess) {
    return { recentTurns: [], runningSummary: '', toolCache: new Map() }
  }

  const recentTurns = sess.turns.slice(-windowSizeN).map(t => ({
    role: t.role,
    content: t.content,
  }))

  return {
    recentTurns,
    runningSummary: sess.runningSummary,
    toolCache: sess.toolCache,
  }
}
