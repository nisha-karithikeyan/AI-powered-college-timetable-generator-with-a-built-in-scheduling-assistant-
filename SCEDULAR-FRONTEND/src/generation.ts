/**
 * A tab-local marker for a generation request that has been started but may not have reached the solver yet
 * (readiness checks + preflight run first). The server's /timetable/status is authoritative while the solver runs;
 * this only bridges the short gap before it does, so leaving /generate and coming straight back still shows
 * "generating" instead of an enabled Generate button.
 */
const KEY = 'scedular:generation-started'

export function markGenerationStarted(): void {
  try { sessionStorage.setItem(KEY, String(Date.now())) } catch { /* private window */ }
}

export function pendingGenerationStartedAt(): number | null {
  try {
    const raw = sessionStorage.getItem(KEY)
    if (!raw) return null
    const value = Number(raw)
    if (!Number.isFinite(value)) return null
    // Auto-expire markers older than 60 seconds so UI never gets stuck
    if (Date.now() - value > 60_000) {
      sessionStorage.removeItem(KEY)
      return null
    }
    return value
  } catch { return null }
}

export function clearGenerationMarker(): void {
  try { sessionStorage.removeItem(KEY) } catch { /* private window */ }
}
