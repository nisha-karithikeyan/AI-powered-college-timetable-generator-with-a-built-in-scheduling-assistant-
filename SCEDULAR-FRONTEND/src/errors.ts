// Central error model for SCEDULAR.
//
// The API client throws ApiError instances; everything else (a thrown TypeError,
// a local validation Error, a cancelled request) is normalised here before it
// reaches the UI. Components must never print a raw backend/fetch message:
// `toUserMessage` turns the technical condition into one short, human sentence.

export type ErrorKind =
  | 'network'
  | 'timeout'
  | 'unavailable'
  | 'auth'
  | 'forbidden'
  | 'not_found'
  | 'validation'
  | 'rate_limit'
  | 'server'
  | 'client'
  | 'aborted'
  | 'unknown'

export interface ApiErrorOptions {
  kind: ErrorKind
  status?: number
  code?: string
  /** Raw message from fetch/backend, kept for developer diagnostics only. */
  technical?: string
  requestId?: string
  fields?: Record<string, string>
  cause?: unknown
}

export class ApiError extends Error {
  readonly kind: ErrorKind
  readonly status: number
  readonly code?: string
  readonly technical?: string
  readonly requestId?: string
  readonly fields?: Record<string, string>
  readonly retryable: boolean
  readonly cause?: unknown

  constructor(options: ApiErrorOptions) {
    super(options.technical || options.kind)
    this.name = 'ApiError'
    this.kind = options.kind
    this.status = options.status ?? 0
    this.code = options.code
    this.technical = options.technical
    this.requestId = options.requestId
    this.fields = options.fields
    this.cause = options.cause
    this.retryable =
      options.kind === 'network' ||
      options.kind === 'timeout' ||
      options.kind === 'unavailable' ||
      options.kind === 'server' ||
      options.kind === 'rate_limit'
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError
}

export function isAbortError(error: unknown): boolean {
  if (isApiError(error)) return error.kind === 'aborted'
  return error instanceof Error && (error.name === 'AbortError' || error.message === 'The operation was aborted.')
}

/** Remove URLs, hosts, file paths and stack frames from anything shown to a person. */
export function sanitizeMessage(value: unknown): string {
  const raw = typeof value === 'string' ? value : value instanceof Error ? value.message : ''
  return raw
    .replace(/\r/g, '')
    .split('\n')
    .filter(line => !/^\s*at\s+/i.test(line))
    .join(' ')
    .replace(/https?:\/\/[^\s)]+/gi, '')
    .replace(/\b(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d+)?\b/gi, '')
    .replace(/\bVITE_API_URL\b/gi, 'the API address')
    .replace(/\b(?:node_modules|[A-Za-z]:\\|\/(?:src|api|dist)\/)[^\s]*/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,;:!?])/g, '$1')
    .trim()
}

const SAFE_APPLICATION_MESSAGE = /^[^<>{}]{3,240}$/
const NETWORK_WORDING = /failed to fetch|networkerror|load failed|econnrefused|enotfound|etimedout|socket hang up/i

function safeServerMessage(value: unknown): string | null {
  const clean = sanitizeMessage(value)
  if (!clean || !SAFE_APPLICATION_MESSAGE.test(clean)) return null
  // A bare HTTP reason phrase ("Forbidden", "Not Found") is not a message.
  if (/^(?:forbidden|unauthorized|not found|bad request|conflict|unprocessable entity|too many requests|method not allowed|internal server error|service unavailable)$/i.test(clean)) {
    return null
  }
  // Never surface technical fetch/runtime wording as if it were a user message.
  if (/failed to fetch|networkerror|load failed|econnrefused|enotfound|etimedout|socket hang up|unexpected token|json at position|is not a function|undefined is not|cannot read propert|internal server error|stack trace/i.test(clean)) {
    return null
  }
  return clean
}

/** One classification shared by `normalizeError` and `toUserMessage`. */
function classifyError(error: unknown): ErrorKind {
  if (isApiError(error)) return error.kind
  if (isAbortError(error)) return 'aborted'
  if (error instanceof TypeError) return 'network'
  if (NETWORK_WORDING.test(sanitizeMessage(error))) return 'network'
  return 'unknown'
}

export interface NormalizedError {
  kind: ErrorKind
  status: number
  code?: string
  message: string
  technical?: string
  requestId?: string
  fields?: Record<string, string>
  retryable: boolean
}

export function normalizeError(error: unknown): NormalizedError {
  const kind = classifyError(error)

  if (isApiError(error)) {
    return {
      kind: error.kind,
      status: error.status,
      code: error.code,
      message: toUserMessage(error),
      technical: error.technical,
      requestId: error.requestId,
      fields: error.fields,
      retryable: error.retryable,
    }
  }

  if (kind === 'aborted') {
    return { kind: 'aborted', status: 0, message: 'Request cancelled.', retryable: false }
  }

  if (kind === 'network') {
    return {
      kind: 'network',
      status: 0,
      message: toUserMessage(error),
      technical: sanitizeMessage(error) || (error instanceof Error ? error.message : undefined),
      retryable: true,
    }
  }

  const clean = sanitizeMessage(error)
  return {
    kind: 'unknown',
    status: 0,
    message: toUserMessage(error),
    technical: clean || undefined,
    retryable: false,
  }
}

/**
 * The single place technical failures become user-facing language.
 * `fallback` lets a caller give a task-specific sentence (for example a failed
 * timetable generation) while keeping the category mapping intact.
 */
export function toUserMessage(error: unknown, fallback?: string): string {
  const kind = classifyError(error)

  const serverMessage = isApiError(error)
    ? (error.kind === 'validation' || error.kind === 'client' || error.kind === 'not_found' || error.kind === 'forbidden')
      ? safeServerMessage(error.technical)
      : null
    : null

  switch (kind) {
    case 'network':
      return fallback ?? 'Unable to connect. Check your connection and try again.'
    case 'timeout':
      return fallback ?? 'This is taking longer than expected. Please try again.'
    case 'unavailable':
      return fallback ?? 'SCEDULAR is temporarily unavailable. Please try again.'
    case 'auth':
      return 'Your session has expired. Please sign in again.'
    case 'forbidden':
      return serverMessage ?? "You don't have permission to perform this action."
    case 'not_found':
      return serverMessage ?? "We couldn't find what you were looking for."
    case 'validation':
      return serverMessage ?? fallback ?? 'Please check the information you entered and try again.'
    case 'rate_limit':
      return 'Too many attempts. Please wait a moment and try again.'
    case 'server':
      return fallback ?? 'Something went wrong on our end. Please try again.'
    case 'aborted':
      return 'Request cancelled.'
    case 'client':
      return serverMessage ?? fallback ?? 'We could not complete that request. Please try again.'
    default: {
      const clean = sanitizeMessage(error)
      if (clean && SAFE_APPLICATION_MESSAGE.test(clean) && !/failed to fetch|networkerror|load failed|econnrefused|enotfound|etimedout/i.test(clean)) {
        return fallback ?? clean
      }
      return fallback ?? 'Something went wrong. Please try again.'
    }
  }
}

/** A short, task-specific heading for a toast. */
export function errorTitle(error: unknown): string {
  const kind = normalizeError(error).kind
  switch (kind) {
    case 'network': return 'Connection problem'
    case 'timeout': return 'Request timed out'
    case 'unavailable': return 'SCEDULAR is unavailable'
    case 'auth': return 'Session expired'
    case 'forbidden': return 'Not allowed'
    case 'not_found': return 'Not found'
    case 'validation': return 'Check the details'
    case 'rate_limit': return 'Please wait'
    case 'server': return 'Server problem'
    case 'aborted': return 'Cancelled'
    default: return 'Something went wrong'
  }
}

/** Sanitised diagnostics for the collapsible "Technical details" section. */
export function technicalDetails(error: unknown): string {
  const n = normalizeError(error)
  const lines: string[] = []
  if (n.code) lines.push(`Code: ${n.code}`)
  if (n.status) lines.push(`HTTP status: ${n.status}`)
  if (n.requestId) lines.push(`Request ID: ${n.requestId}`)
  const detail = sanitizeMessage(n.technical)
  if (detail && detail !== n.message) lines.push(`Detail: ${detail}`)
  return lines.join('\n')
}

export function isRetryable(error: unknown): boolean {
  return normalizeError(error).retryable
}
