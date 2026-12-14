import { useState } from 'react'
import { AlertCircle, ChevronDown, Clock, RefreshCw, WifiOff } from 'lucide-react'
import { normalizeError, technicalDetails, toUserMessage } from '../errors'

function iconFor(error: unknown) {
  const kind = normalizeError(error).kind
  if (kind === 'network') return WifiOff
  if (kind === 'timeout') return Clock
  return AlertCircle
}

function defaultTitle(error: unknown): string {
  const kind = normalizeError(error).kind
  switch (kind) {
    case 'network': return 'Connection problem'
    case 'timeout': return 'This is taking longer than expected'
    case 'unavailable': return 'SCEDULAR is temporarily unavailable'
    case 'auth': return 'Your session has expired'
    case 'forbidden': return 'You do not have permission'
    case 'not_found': return 'Not found'
    case 'validation': return 'Please check the details'
    case 'rate_limit': return 'Please wait a moment'
    case 'server': return 'Something went wrong on our end'
    default: return "We couldn't load this information"
  }
}

export interface ErrorStateProps {
  error?: unknown
  title?: string
  message?: string
  onRetry?: () => void | Promise<void>
  retryLabel?: string
  compact?: boolean
  /** For dark surfaces such as the department chat panel. */
  dark?: boolean
  className?: string
}

/**
 * Persistent failure state for essential content that could not load.
 * One icon, one short explanation, a clear Retry action, and diagnostics hidden
 * behind a disclosure. Use this instead of a paragraph of raw red text.
 */
export function ErrorState({
  error,
  title,
  message,
  onRetry,
  retryLabel = 'Try again',
  compact = false,
  dark = false,
  className = '',
}: ErrorStateProps) {
  const [retrying, setRetrying] = useState(false)
  const Icon = iconFor(error)
  const details = technicalDetails(error)
  const heading = title ?? defaultTitle(error)
  const body = message ?? (error == null ? "We couldn't load this information." : toUserMessage(error))

  const retry = async () => {
    if (!onRetry || retrying) return
    setRetrying(true)
    try {
      await onRetry()
    } catch {
      // The owner of the data is responsible for putting the new failure into
      // the `error` prop; never leave an unhandled rejection behind.
    } finally {
      setRetrying(false)
    }
  }

  if (dark) {
    return (
      <div
        role="alert"
        className={`rounded-xl border border-white/10 bg-white/5 px-4 ${compact ? 'py-3' : 'py-5'} ${className}`}
      >
        <div className={`flex ${compact ? 'items-start' : 'flex-col items-center text-center'} gap-3`}>
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-amber-400/15 text-amber-300 ring-1 ring-amber-400/25">
            <Icon className="h-4 w-4" />
          </span>
          <div className={compact ? 'min-w-0 flex-1' : 'min-w-0'}>
            <p className="text-[0.8571rem] font-700 text-white">{heading}</p>
            <p className="mt-0.5 text-[0.7857rem] leading-relaxed text-white/60">{body}</p>
          </div>
          {onRetry && (
            <button
              type="button"
              onClick={retry}
              disabled={retrying}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border border-white/15 bg-white/10 px-3 py-1.5 text-[0.7857rem] font-700 text-white transition hover:bg-white/20 disabled:opacity-50 ${compact ? '' : 'mt-1'}`}
            >
              <RefreshCw className={`h-3 w-3 ${retrying ? 'animate-spin' : ''}`} />
              {retrying ? 'Retrying…' : retryLabel}
            </button>
          )}
        </div>
        {details && (
          <details className="mt-2.5 text-[0.7143rem] text-white/45">
            <summary className="inline-flex cursor-pointer items-center gap-1 select-none hover:text-white/70">
              <ChevronDown className="h-3 w-3" /> Technical details
            </summary>
            <pre className="mt-1.5 overflow-x-auto whitespace-pre-wrap rounded-lg bg-black/25 p-2 font-mono leading-relaxed">{details}</pre>
          </details>
        )}
      </div>
    )
  }

  return (
    <div
      role="alert"
      className={`rounded-2xl border border-[color:var(--border)] bg-white/90 shadow-[0_1px_3px_rgba(var(--ink-rgb),0.05)] ${compact ? 'px-4 py-3' : 'px-6 py-7'} ${className}`}
    >
      <div className={compact ? 'flex items-start gap-3' : 'flex flex-col items-center text-center'}>
        <span className={`grid shrink-0 place-items-center rounded-full bg-[color:var(--c-500)]/10 text-[color:var(--c-600)] ring-1 ring-[color:var(--c-500)]/15 ${compact ? 'h-9 w-9' : 'h-12 w-12'}`}>
          <Icon className={compact ? 'h-4 w-4' : 'h-5 w-5'} />
        </span>
        <div className={compact ? 'min-w-0 flex-1' : 'mt-3 min-w-0'}>
          <p className="text-[0.9286rem] font-700 text-slate-800">{heading}</p>
          <p className="mt-1 text-[0.8214rem] leading-relaxed text-slate-500">{body}</p>
        </div>
        {onRetry && (
          <button
            type="button"
            onClick={retry}
            disabled={retrying}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full bg-gradient-to-br from-[var(--ink-800)] to-[var(--ink-900)] px-3.5 py-1.5 text-[0.7857rem] font-700 text-white ring-1 ring-[color:var(--accent)]/50 transition hover:brightness-110 disabled:opacity-60 ${compact ? '' : 'mt-4'}`}
          >
            <RefreshCw className={`h-3 w-3 ${retrying ? 'animate-spin' : ''}`} />
            {retrying ? 'Retrying…' : retryLabel}
          </button>
        )}
      </div>
      {details && (
        <details className={`${compact ? 'mt-2.5' : 'mt-4'} text-[0.7143rem] text-slate-400`}>
          <summary className="inline-flex cursor-pointer items-center gap-1 select-none hover:text-slate-600">
            <ChevronDown className="h-3 w-3" /> Technical details
          </summary>
          <pre className="mt-1.5 overflow-x-auto whitespace-pre-wrap rounded-lg border border-slate-200/70 bg-slate-50 p-2 font-mono leading-relaxed text-slate-500">{details}</pre>
        </details>
      )}
    </div>
  )
}

export interface InlineErrorProps {
  error?: unknown
  message?: string
  onRetry?: () => void
  retryLabel?: string
  dark?: boolean
  className?: string
}

/**
 * Compact inline error for a specific form/action (failed send, rejected
 * submission). Keep it short; do not use it as a page-level error panel.
 */
export function InlineError({ error, message, onRetry, retryLabel = 'Retry', dark = false, className = '' }: InlineErrorProps) {
  const text = message ?? (error == null ? '' : toUserMessage(error))
  if (!text) return null
  if (dark) {
    return (
      <div role="alert" className={`flex items-center gap-2 rounded-lg border border-rose-400/25 bg-rose-500/10 px-2.5 py-1.5 text-[0.7857rem] text-rose-200 ${className}`}>
        <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-300" />
        <span className="min-w-0 flex-1 leading-snug">{text}</span>
        {onRetry && (
          <button type="button" onClick={onRetry} className="shrink-0 rounded-full border border-rose-300/30 px-2 py-0.5 text-[0.7143rem] font-700 text-rose-100 hover:bg-rose-500/20">
            {retryLabel}
          </button>
        )}
      </div>
    )
  }
  return (
    <div role="alert" className={`flex items-center gap-2 rounded-lg border border-rose-200/80 bg-rose-50/80 px-2.5 py-1.5 text-[0.7857rem] text-rose-800 ${className}`}>
      <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-500" />
      <span className="min-w-0 flex-1 leading-snug">{text}</span>
      {onRetry && (
        <button type="button" onClick={onRetry} className="shrink-0 rounded-full border border-rose-300 bg-white/70 px-2 py-0.5 text-[0.7143rem] font-700 text-rose-700 hover:bg-white">
          {retryLabel}
        </button>
      )}
    </div>
  )
}
