import { z } from 'zod'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Assignment, Conflict, Faculty, FacultyUnavailability, Lab, PinnedSlot, ScheduleConfig, SchedulableUnit, Section } from '../types.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
function findPyScript(name: string): string {
  const inSrc = path.resolve(__dirname, '..', '..', 'src', 'solver_py', name)
  if (fs.existsSync(inSrc)) return inSrc
  const inDist = path.resolve(__dirname, '..', 'solver_py', name)
  if (fs.existsSync(inDist)) return inDist
  return inSrc
}
const SCRIPT_PATH = findPyScript('cp_solver.py')
const DIAGNOSTICS_PATH = findPyScript('diagnostics.py')

export interface PySolverInput {
  pinnedStaffOptions?: Array<Array<{facultyId: string; partnerFacultyId?: string | null}>>
  forcedCoreRepeats?: Record<string, number>
  fixedAssignments?: Assignment[]
  preservedAssignments?: Assignment[]
  preservedPins?: PinnedSlot[]
  priorFourthYearFaculty?: string[]
  units: SchedulableUnit[]
  faculty: Faculty[]
  unavailability: FacultyUnavailability[]
  preservedTeachingSlots?: FacultyUnavailability[]
  config: ScheduleConfig
  labs: Lab[]
  pinnedSlots: PinnedSlot[]
  sections: Section[]
  sem8FacultyIds?: string[]
  fullLoadShortSemSections?: Array<{ sectionId: string; facultyIds: string[]; allowedSlots: string[] }>
  options?: {
    deadlineMs?: number
    seed?: number
  }
}

export interface PySolverOutput {
  solverStatus?: string
  budgetExceeded?: boolean
  fourthYearDailyCaps?: Record<string,number>
  provenInfeasible?: boolean
  status: 'GREEN' | 'RED'
  assignments: Assignment[]
  unscheduled: SchedulableUnit[]
  conflicts: Conflict[]
  solveTimeMs?: number
}

import fs from 'node:fs'
import os from 'node:os'

export function runOrToolsSolver(input: PySolverInput): Promise<PySolverOutput> {
  return new Promise((resolve) => {
    const pythonExe = process.env.SOLVER_PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3')
    const tempDir = os.tmpdir()
    const inputPath = path.join(tempDir, `ortools_in_${Date.now()}_${Math.random().toString(36).slice(2)}.json`)
    const outputPath = path.join(tempDir, `ortools_out_${Date.now()}_${Math.random().toString(36).slice(2)}.json`)

    try {
      fs.writeFileSync(inputPath, JSON.stringify(input), 'utf-8')
      if (process.env.SOLVER_INPUT_SNAPSHOT) fs.copyFileSync(inputPath, process.env.SOLVER_INPUT_SNAPSHOT)

    } catch (writeErr: any) {
      return resolve({
        status: 'RED',
        assignments: [],
        unscheduled: input.units,
        conflicts: [{
          type: 'NO_FEASIBLE_SOLUTION',
          message: `Failed to write OR-Tools temp input file: ${writeErr.message}`,
        }],
      })
    }

    const script = input.fixedAssignments ? findPyScript('department_solver.py') : SCRIPT_PATH
    const proc = spawn(pythonExe, [script, '--input', inputPath, '--output', outputPath], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    })

    const watchdog = setTimeout(() => proc.kill(), (input.options?.deadlineMs ?? 45000) + 30000)
    let stdout = ''
    let stderr = ''

    proc.stdout.on('data', (chunk) => {
      stdout += chunk.toString()
    })

    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString()
    })

    proc.on('close', (code) => {
      clearTimeout(watchdog)
      // Clean up input file
      try { if (fs.existsSync(inputPath)) fs.unlinkSync(inputPath) } catch {}

      if (code !== 0 || !fs.existsSync(outputPath)) {
        console.error('[pySolverBridge] Python solver process error (code', code, '):', stderr, stdout)
        try { if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath) } catch {}
        return resolve({
          status: 'RED',
          assignments: [],
          unscheduled: input.units,
          conflicts: [{
            type: 'NO_FEASIBLE_SOLUTION',
            message: `Python OR-Tools solver process exited with code ${code}. Error: ${stderr || 'Unknown error'}`,
          }],
        })
      }

      try {
        const rawOutput = fs.readFileSync(outputPath, 'utf-8')
        try { fs.unlinkSync(outputPath) } catch {}
        const parsed = z.object({
          status:z.enum(['GREEN','RED']),
          assignments:z.array(z.object({
            day:z.string(),startPeriod:z.number().int().positive(),endPeriod:z.number().int().positive(),
            sectionId:z.string(),courseId:z.string(),facultyId:z.string(),blockType:z.enum(['LAB','THEORY']),
          }).passthrough()),
          unscheduled:z.array(z.object({
            unitId:z.string(),sectionId:z.string(),courseId:z.string(),
            blockType:z.enum(['LAB','THEORY']),length:z.number().int().positive(),
          }).passthrough()),
          conflicts:z.array(z.object({type:z.string(),message:z.string()}).passthrough()),
        }).passthrough().parse(JSON.parse(rawOutput)) as PySolverOutput
        resolve(parsed)
      } catch (err: any) {
        console.error('[pySolverBridge] Failed to read/parse solver output file:', err)
        resolve({
          status: 'RED',
          assignments: [],
          unscheduled: input.units,
          conflicts: [{
            type: 'NO_FEASIBLE_SOLUTION',
            message: `Failed to parse OR-Tools output: ${err.message}`,
          }],
        })
      }
    })

    proc.on('error', (err) => {
      clearTimeout(watchdog)
      try { if (fs.existsSync(inputPath)) fs.unlinkSync(inputPath) } catch {}
      try { if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath) } catch {}
      console.error('[pySolverBridge] Failed to spawn python:', err)
      resolve({
        status: 'RED',
        assignments: [],
        unscheduled: input.units,
        conflicts: [{
          type: 'NO_FEASIBLE_SOLUTION',
          message: `Could not launch Python OR-Tools: ${err.message}`,
        }],
      })
    })
  })
}

export function runInfeasibilityDiagnostics(input: PySolverInput): Promise<any> {
  return new Promise((resolve) => {
    const pythonExe = process.env.SOLVER_PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3')
    const proc = spawn(pythonExe, [DIAGNOSTICS_PATH], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env,
    })

    let stdout = ''
    proc.stdout.on('data', (chunk) => { stdout += chunk.toString() })
    proc.on('close', () => {
      try {
        resolve(JSON.parse(stdout))
      } catch {
        resolve({ status: 'ERROR', message: 'Failed to parse diagnostics' })
      }
    })
    proc.stdin.write(JSON.stringify(input))
    proc.stdin.end()
  })
}
