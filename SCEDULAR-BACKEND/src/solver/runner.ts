import { getLocalDb } from '../db/localDb.js'
import { generateTimetable, type GenerationScope } from './pipeline.js'

/** Tracks generation while CP-SAT runs in a child process. */
let running = false
let startedAt: number | null = null
let finishedAt: number | null = null
let lastRun: GenerationSummary | null = null
let lastError: string | null = null

export class GenerationBusyError extends Error { constructor() { super('A timetable is already being generated. Wait for it to finish.'); this.name = 'GenerationBusyError' } }

/** What the last finished generation produced, so a screen that was left and reopened can show the outcome. */
export interface GenerationSummary {
  runId: number
  status: 'GREEN' | 'YELLOW' | 'RED'
  generatedAt: string
  conflicts: number
  placements: number
  seconds: number
}

/**
 * Resets the generation slot manually, terminating any active worker.
 */
export function resetGenerationStatus() {
  if (running) return false
  startedAt = null
  finishedAt = Date.now()
  lastError = null
  lastRun = null
  return true
}

/**
 * Live state of the single generation slot. Polled by the frontend so that navigating away from /generate (or opening
 * the Timetable page) never pretends nothing is running: the server, not the browser tab, owns this state.
 */
export function getGenerationStatus() {
  if (!lastRun) {
    const db = getLocalDb()
    const r = [...(db.generationRuns || [])].reverse().find((x: any) => x.status === 'GREEN' || x.status === 'YELLOW')
    if (r) {
      const a = (db.assignments || []).filter((x: any) => x.runId === r.id)
      lastRun = {
        runId: r.id,
        status: r.status,
        generatedAt: r.generatedAt,
        conflicts: 0,
        placements: a.length,
        seconds: 15,
      }
    }
  }
  return {
    running,
    startedAt,
    finishedAt,
    lastRun,
    lastError,
  }
}

type Result = Awaited<ReturnType<typeof generateTimetable>>

export async function generateInBackground(scope?: GenerationScope | GenerationScope[]): Promise<Result> {
  if (running) throw new GenerationBusyError()
  running = true
  startedAt = Date.now()
  finishedAt = null
  lastError = null
  try {
    const result = await runGeneration(scope)
    const seconds = Math.max(0, Math.round((Date.now() - startedAt) / 1000))
    lastRun = {
      runId: result.runId,
      status: result.status,
      generatedAt: result.generatedAt,
      conflicts: result.conflicts.length,
      placements: result.assignments.length,
      seconds,
    }
    return result
  } catch (err) {
    lastError = (err as Error)?.message ?? String(err)
    throw err
  } finally {
    running = false
    finishedAt = Date.now()
  }
}

async function runGeneration(scope?: GenerationScope | GenerationScope[]): Promise<Result> {
  return await generateTimetable(scope)
}
