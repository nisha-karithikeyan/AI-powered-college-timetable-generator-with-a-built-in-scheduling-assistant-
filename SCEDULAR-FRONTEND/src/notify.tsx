import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, AlertTriangle, CheckCircle2, Info, RefreshCw, X } from 'lucide-react'
import { errorTitle, isAbortError, toUserMessage } from './errors'

export type ToastVariant = 'success' | 'info' | 'warning' | 'error'

export interface ToastAction {
  label: string
  onClick: () => void
}

export interface NotifyOptions {
  message: string
  title?: string
  variant?: ToastVariant
  /** Stable identity used to merge simultaneous/repeated failures. */
  key?: string
  /** Milliseconds before auto-dismiss; 0 keeps it until dismissed. */
  duration?: number
  action?: ToastAction
}

export interface Toast extends Required<Pick<NotifyOptions, 'message' | 'variant' | 'duration'>> {
  id: string
  key: string
  title?: string
  action?: ToastAction
  updatedAt: number
}

const MAX_TOASTS = 4
const DUPLICATE_WINDOW_MS = 2500

let toasts: Toast[] = []
const listeners = new Set<() => void>()
const recentlySeen = new Map<string, number>()
let sequence = 0

function emit() {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function getSnapshot() {
  return toasts
}

function setToasts(next: Toast[]) {
  toasts = next
  emit()
}

export function dismissToast(id: string) {
  if (!toasts.some(t => t.id === id)) return
  setToasts(toasts.filter(t => t.id !== id))
}

export function dismissAllToasts() {
  if (toasts.length) setToasts([])
}

/** Show a toast. Safe to call from anywhere (including non-React code). */
export function notify(options: NotifyOptions): string {
  const variant = options.variant ?? 'info'
  const message = options.message.trim()
  if (!message) return ''
  const key = options.key ?? `${variant}:${message}`
  const now = Date.now()
  // Keep the dedupe map small during long sessions.
  for (const [seenKey, seenAt] of recentlySeen) {
    if (seenAt <= now - DUPLICATE_WINDOW_MS) recentlySeen.delete(seenKey)
  }
  const active = toasts.find(t => t.key === key)

  // A burst of identical failures (several requests at once, polling) is one notification.
  if (active) {
    setToasts(toasts.map(t => t.id === active.id
      ? { ...t, message, title: options.title ?? t.title, action: options.action ?? t.action, updatedAt: now }
      : t))
    return active.id
  }
  if ((recentlySeen.get(key) ?? 0) > now - DUPLICATE_WINDOW_MS) return ''
  recentlySeen.set(key, now)

  const toast: Toast = {
    id: `toast-${++sequence}`,
    key,
    variant,
    title: options.title,
    message,
    duration: options.duration ?? (variant === 'error' ? 6000 : 4200),
    action: options.action,
    updatedAt: now,
  }

  // Keep the newest four; drop the oldest notification first.
  const next = [...toasts, toast]
  setToasts(next.length > MAX_TOASTS ? next.slice(next.length - MAX_TOASTS) : next)
  return toast.id
}

export function notifySuccess(message: string, options: Omit<NotifyOptions, 'message' | 'variant'> = {}) {
  return notify({ ...options, variant: 'success', message })
}

export function notifyInfo(message: string, options: Omit<NotifyOptions, 'message' | 'variant'> = {}) {
  return notify({ ...options, variant: 'info', message })
}

export function notifyWarning(message: string, options: Omit<NotifyOptions, 'message' | 'variant'> = {}) {
  return notify({ ...options, variant: 'warning', message })
}

/**
 * Turn an API/application error into one professional notification.
 * `message` overrides the generic sentence for a specific task; `key` prevents
 * the same failure being announced twice by two components.
 */
export function notifyError(
  error: unknown,
  options: Omit<NotifyOptions, 'message' | 'variant'> & { message?: string; silent?: boolean } = {},
) {
  if (isAbortError(error) || options.silent) return ''
  const { message, silent: _silent, ...rest } = options
  const text = message ?? toUserMessage(error)
  return notify({
    ...rest,
    variant: 'error',
    title: options.title ?? errorTitle(error),
    message: text,
    key: options.key ?? `error:${errorTitle(error)}:${text}`,
  })
}

const ICONS = {
  success: CheckCircle2,
  info: Info,
  warning: AlertTriangle,
  error: AlertCircle,
} as const

const TONE = {
  success: {
    icon: 'text-emerald-600 bg-emerald-50 ring-emerald-200/70',
    title: 'text-emerald-900',
    bar: 'bg-emerald-500',
  },
  info: {
    icon: 'text-[color:var(--c-600)] bg-[color:var(--c-500)]/10 ring-[color:var(--c-500)]/25',
    title: 'text-slate-900',
    bar: 'bg-[color:var(--c-500)]',
  },
  warning: {
    icon: 'text-amber-600 bg-amber-50 ring-amber-200/80',
    title: 'text-amber-900',
    bar: 'bg-amber-500',
  },
  error: {
    icon: 'text-rose-600 bg-rose-50 ring-rose-200/80',
    title: 'text-rose-900',
    bar: 'bg-rose-500',
  },
} as const

function ToastItem({ toast }: { toast: Toast }) {
  const Icon = ICONS[toast.variant]
  const tone = TONE[toast.variant]
  const [paused, setPaused] = useState(false)
  const pausedRef = useRef(false)
  const remaining = useRef(toast.duration)
  const startedAt = useRef(0)
  const handle = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clear = useCallback(() => {
    if (handle.current) {
      clearTimeout(handle.current)
      handle.current = null
    }
  }, [])

  const start = useCallback(() => {
    if (toast.duration <= 0 || pausedRef.current) return
    clear()
    startedAt.current = Date.now()
    handle.current = setTimeout(() => dismissToast(toast.id), remaining.current)
  }, [clear, toast.duration, toast.id])

  useEffect(() => {
    remaining.current = toast.duration
    start()
    return clear
  }, [clear, start, toast.duration, toast.id, toast.updatedAt])

  const pause = () => {
    if (toast.duration <= 0) return
    clear()
    remaining.current = Math.max(400, remaining.current - (Date.now() - startedAt.current))
    pausedRef.current = true
    setPaused(true)
  }

  const resume = () => {
    if (toast.duration <= 0) return
    pausedRef.current = false
    setPaused(false)
    start()
  }

  const dismiss = () => dismissToast(toast.id)
  const runAction = () => { dismiss(); toast.action?.onClick() }

  return (
    <div
      role={toast.variant === 'error' ? 'alert' : 'status'}
      aria-live={toast.variant === 'error' ? 'assertive' : 'polite'}
      className="pointer-events-auto relative w-[min(92vw,23.5rem)] overflow-hidden rounded-2xl border border-white/70 bg-white/95 shadow-[0_12px_34px_rgba(var(--ink-rgb),0.18),0_2px_8px_rgba(var(--ink-rgb),0.08)] backdrop-blur-xl"
      style={{ animation: 'toast-in 220ms cubic-bezier(.2,.8,.2,1)' }}
      onMouseEnter={pause}
      onMouseLeave={resume}
      onFocusCapture={pause}
      onBlurCapture={resume}
    >
      <span aria-hidden className={`absolute inset-y-0 left-0 w-1 ${tone.bar}`} />
      <div className="flex items-start gap-3 py-3.5 pl-4 pr-2.5">
        <span className={`mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full ring-1 ${tone.icon}`}>
          <Icon className="h-4 w-4" strokeWidth={2.2} />
        </span>
        <div className="min-w-0 flex-1">
          {toast.title && <p className={`text-[0.8571rem] font-700 leading-snug ${tone.title}`}>{toast.title}</p>}
          <p className="mt-0.5 text-[0.8571rem] leading-relaxed text-slate-600">{toast.message}</p>
          {toast.action && (
            <button
              type="button"
              onClick={runAction}
              className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-[color:var(--c-500)]/30 bg-[color:var(--c-500)]/8 px-2.5 py-1 text-[0.7857rem] font-700 text-[color:var(--c-700)] transition hover:bg-[color:var(--c-500)]/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--c-500)]/40"
            >
              <RefreshCw className="h-3 w-3" />
              {toast.action.label}
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss notification"
          className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--c-500)]/40"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      {toast.duration > 0 && (
        <span
          aria-hidden
          className={`absolute bottom-0 left-0 h-0.5 w-full opacity-20 ${tone.bar}`}
          style={{
            animation: `toast-progress ${toast.duration}ms linear forwards`,
            animationPlayState: paused ? 'paused' : 'running',
          }}
        />
      )}
    </div>
  )
}

/** Renders the global toast stack. Mounted once, at the application root. */
export function ToastViewport() {
  const items = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  if (typeof document === 'undefined') return null
  return createPortal(
    <div
      aria-label="Notifications"
      className="pointer-events-none fixed right-3 top-16 z-[300] flex max-h-[calc(100vh-5rem)] flex-col items-end gap-2 overflow-visible sm:right-4"
    >
      {items.map(toast => <ToastItem key={toast.id} toast={toast} />)}
    </div>,
    document.body,
  )
}

export function NotificationProvider({ children }: { children: ReactNode }) {
  return <>{children}<ToastViewport /></>
}

/** Hook form for components that prefer context-style access. */
export function useNotify() {
  return { notify, notifyError, notifySuccess, notifyInfo, notifyWarning, dismiss: dismissToast, dismissAll: dismissAllToasts }
}
