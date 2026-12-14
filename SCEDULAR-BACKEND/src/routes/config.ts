import { Router } from 'express'
import { z } from 'zod'
import { getScheduleConfig, setScheduleConfig } from '../db/repo.js'
import { isSpecificSemester } from '../utils/academicCycle.js'

export const configRouter = Router()

const periodSchema = z.object({
  index: z.number().int().positive(),
  label: z.string().min(1),
  start: z.string().min(1),
  end: z.string().min(1),
  schedulable: z.boolean(),
})

const configSchema = z.object({
  teacherDayLimits: z.record(z.string(), z.record(z.string(), z.number().int().min(1).max(8))).optional(),
  allowFourthYearP6BeforePinnedLab: z.boolean().optional(),
  additionalP45Blocks: z.array(z.object({sectionId:z.string().min(1),semester:z.string().min(1),day:z.string().min(1),facultyIds:z.array(z.string().min(1)).min(1)})).optional(),
  coreSpreadPlans: z.array(z.object({sectionId:z.string().min(1),semester:z.string().min(1),weeklyRepeatsBySubject:z.record(z.string(),z.number().int().min(0).max(40))})).optional(),
  teacherPeriodExceptions: z.array(z.object({facultyId:z.string().min(1),sectionId:z.string().min(1),semester:z.string().min(1),day:z.string().min(1),rule:z.enum(['P4_P5_REST','CONTINUOUS']),periods:z.array(z.number().int().min(1).max(8)).min(1)})).optional(),
  theorySpreadOverrides: z.array(z.object({sectionId:z.string().min(1),subjectId:z.string().min(1),semester:z.string().min(1),maxWeeklyRepeats:z.number().int().min(0).max(8),excludedDays:z.array(z.string())})).optional(),
  workingDays: z.array(z.string().min(1)).min(1),
  periods: z.array(periodSchema).min(1),
  maxConsecutiveTheoryPeriods: z.number().int().min(1).max(8).nullable().optional(),
  maxLabBlocksPerColumn: z.number().int().min(1).max(5).nullable().optional(),
  maxContinuousPeriodsFaculty: z.number().int().min(1).max(8).nullable().optional(),
  enforceMaxContinuousPeriods: z.boolean().nullable().optional(),
  maxDailyPeriodsFaculty: z.number().int().min(1).max(5).nullable().optional(),
  enforceMaxDailyPeriods: z.boolean().nullable().optional(),
  dualFacultyForLabs: z.boolean().nullable().optional(),
  parallelBatchSplitting: z.boolean().nullable().optional(),
  finalYearPriority: z.boolean().nullable().optional(),
  corePaperDailySpread: z.boolean().nullable().optional(),
  enforceNoLabBreakCrossing: z.boolean().nullable().optional(),
  dedicatedLabMatching: z.boolean().nullable().optional(),
  strictPinnedSlots: z.boolean().nullable().optional(),
  /** Optional narrower week for one semester, e.g. { VIII: ['MON', 'TUE'] }. */
  sectionExtraDays: z.record(z.string(), z.object({semester:z.string(),day:z.string(),maxPeriods:z.number().int().min(1).max(8)})).optional(),
  semesterDays: z.record(z.string(), z.array(z.string().min(1))).optional(),
})

configRouter.get('/', async (_req, res, next) => {
  try {
    res.json(await getScheduleConfig())
  } catch (err) {
    next(err)
  }
})

configRouter.put('/', async (req, res, next) => {
  try {
    const parsed = configSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() })
    const extraPairKeys = new Set<string>()
    for (const rule of parsed.data.additionalP45Blocks ?? []) {
      const key = JSON.stringify([rule.sectionId,rule.semester,rule.day])
      if (extraPairKeys.has(key) || !isSpecificSemester(rule.semester) || !parsed.data.workingDays.includes(rule.day)) return res.status(400).json({error:'Additional P4/P5 blocks need a unique section, semester and working day.'})
      extraPairKeys.add(key)
    }
    const planKeys = new Set<string>()
    for (const plan of parsed.data.coreSpreadPlans ?? []) {
      const key = JSON.stringify([plan.sectionId,plan.semester])
      if (!isSpecificSemester(plan.semester) || planKeys.has(key)) return res.status(400).json({error:'Core spread plans require unique section/semester entries and a valid semester.'})
      planKeys.add(key)
    }
    for (const rule of parsed.data.teacherPeriodExceptions ?? []) {
      const periods = [...new Set(rule.periods)].sort((a,b) => a-b)
      if (!isSpecificSemester(rule.semester) || !parsed.data.workingDays.includes(rule.day) || periods.length !== rule.periods.length || (rule.rule === 'P4_P5_REST' ? periods.some(p => ![3,6].includes(p)) : periods.length < 2 || periods.some((p,i) => i > 0 && p !== periods[i-1]+1))) return res.status(400).json({error:'Teacher period exceptions require a valid semester, working day, and exact rest periods or consecutive window.'})
    }
    const spreadKeys = new Set<string>()
    for (const rule of parsed.data.theorySpreadOverrides ?? []) {
      const key = JSON.stringify([rule.sectionId,rule.subjectId,rule.semester])
      if (spreadKeys.has(key) || !isSpecificSemester(rule.semester) || rule.excludedDays.some(day => !parsed.data.workingDays.includes(day))) return res.status(400).json({error:'Theory spread overrides require unique section/subject/semester entries and valid semester and working days.'})
      spreadKeys.add(key)
    }
    for (const limits of Object.values(parsed.data.teacherDayLimits ?? {})) {
      if (Object.keys(limits).some(day => !parsed.data.workingDays.includes(day))) return res.status(400).json({error:'Teacher daily limits must use configured working days.'})
    }
    const semesterDays: Record<string, string[]> = {}
    for (const [semester, rawDays] of Object.entries(parsed.data.semesterDays ?? {})) {
      if (!isSpecificSemester(semester)) return res.status(400).json({ error: `Unknown semester ${semester}; use I–VIII.` })
      const days = [...new Set(rawDays)]
      if (!days.length) continue
      const bad = days.filter(d => !parsed.data.workingDays.includes(d))
      if (bad.length) return res.status(400).json({ error: `Semester ${semester} uses ${bad.join(', ')}, which is not a working day.` })
      // Same days as the department week is "no restriction"; do not store it.
      if (days.length !== parsed.data.workingDays.length) semesterDays[semester] = days
    }
    const cfg = { ...parsed.data, semesterDays: Object.keys(semesterDays).length ? semesterDays : undefined }
    await setScheduleConfig(cfg)
    res.json(cfg)
  } catch (err) {
    next(err)
  }
})
