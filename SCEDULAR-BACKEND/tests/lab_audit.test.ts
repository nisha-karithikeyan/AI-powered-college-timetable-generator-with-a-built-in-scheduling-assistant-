import { describe, it, expect } from 'vitest'
import { auditLabCapacity } from '../src/ai/labAudit.js'
import { getLocalDb } from '../src/db/localDb.js'

describe('auditLabCapacity engine tests', () => {
  it('executes baseline lab capacity audit without crashing', async () => {
    const result = await auditLabCapacity()
    expect(result).toBeDefined()
    expect(['FEASIBLE', 'PROVEN_IMPOSSIBLE', 'BOTTLENECK_DETECTED', 'INCONCLUSIVE']).toContain(result.verdict)
    expect(result.metrics.totalActiveLabs).toBeGreaterThan(0)
    expect(result.metrics.totalWeeklySlotsAvailable).toBeGreaterThan(0)
    expect(result.metrics.slotUtilizationPercent).toBeGreaterThanOrEqual(0)
    expect(Array.isArray(result.recommendations)).toBe(true)
    expect(result.recommendations.length).toBeGreaterThan(0)
  })

  it('runs Layer 1 arithmetic checks and detects workstation deficits on high growth', async () => {
    // Audit with +50% growth should stress-test the batch sizes against room capacities
    const result = await auditLabCapacity({ headcountGrowthPercent: 50 })
    expect(result).toBeDefined()
    expect(result.metrics.maxBatchSize).toBeGreaterThan(60)
    // If workstation deficit occurs, it should be listed in layer1Sanity
    if (result.layer1Sanity.workstationDeficits.length > 0) {
      const def = result.layer1Sanity.workstationDeficits[0]
      expect(def.batchSize).toBeGreaterThan(def.labCapacity)
      expect(def.shortfall).toBe(def.batchSize - def.labCapacity)
    }
  })

  it('performs staffing axis audit and reports qualified pools without auto-assigning', async () => {
    const result = await auditLabCapacity()
    expect(result.staffingAxis).toBeDefined()
    expect(Array.isArray(result.staffingAxis.subjects)).toBe(true)
    if (result.staffingAxis.subjects.length > 0) {
      const s = result.staffingAxis.subjects[0]
      expect(s.code).toBeDefined()
      expect(Array.isArray(s.qualifiedPool)).toBe(true)
      for (const cand of s.qualifiedPool) {
        expect(cand.name).toBeDefined()
        expect(cand.headroom).toBe(cand.maxLimit - cand.currentLoad)
      }
    }
  })

  it('verifies that dry-run timetable simulation does NOT persist any run to the database', async () => {
    const runsBefore = getLocalDb().generationRuns?.length || 0
    await auditLabCapacity({ targetSemester: 'II' })
    const runsAfter = getLocalDb().generationRuns?.length || 0
    expect(runsAfter).toBe(runsBefore)
  })

  it('returns cached results on rapid subsequent invocations within TTL', async () => {
    const res1 = await auditLabCapacity({ targetSemester: 'IV', headcountGrowthPercent: 10 })
    const res2 = await auditLabCapacity({ targetSemester: 'IV', headcountGrowthPercent: 10 })
    expect(res2.timestamp).toBe(res1.timestamp)
  })
})
