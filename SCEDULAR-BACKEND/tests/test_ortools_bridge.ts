import assert from 'node:assert/strict'
import { runOrToolsSolver } from '../src/solver/pySolverBridge.js'
import { defaultScheduleConfig } from '../src/utils/grid.js'

async function testBridge() {
  console.log('Testing Node.js to Python OR-Tools bridge...')
  const config = defaultScheduleConfig()
  const faculty = [
    { id: 'F1', name: 'Dr. John', designation: 'Professor', maxDailyPeriods: 4, maxWeeklyPeriods: 18 },
    { id: 'F2', name: 'Dr. Alice', designation: 'Associate Professor', maxDailyPeriods: 4, maxWeeklyPeriods: 18 },
  ]
  const sections = [
    { id: 'SEC_Y4', name: 'IV-A', year: '4', semester: '7' }
  ]
  const units = [
    {
      unitId: 'U_THEORY_1',
      sectionId: 'SEC_Y4',
      courseId: 'CS701',
      subjectId: 'CS701',
      facultyIds: ['F1'],
      blockType: 'THEORY' as const,
      length: 1,
      isCore: true
    },
    {
      unitId: 'U_THEORY_2',
      sectionId: 'SEC_Y4',
      courseId: 'CS702',
      subjectId: 'CS702',
      facultyIds: ['F2'],
      blockType: 'THEORY' as const,
      length: 1,
      isCore: true
    }
  ]

  const res = await runOrToolsSolver({
    units,
    faculty,
    unavailability: [],
    config,
    labs: [],
    pinnedSlots: [],
    sections
  })

  console.log('Bridge Result Status:', res.status)
  console.log('Assignments:', res.assignments.length)
  console.log('Solve Time:', res.solveTimeMs, 'ms')
  assert.equal(res.status, 'GREEN')
  assert.equal(res.assignments.length, 2)
  console.log('>>> Node.js to Python OR-Tools bridge test PASSED!')
}

testBridge().catch(console.error)
