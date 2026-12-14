import { describe, it, expect } from 'vitest'
import { syncPairedLabAssignmentsInList, unpairLabAssignmentsInList } from '../src/utils/labPairs.js'
import type { Assignment, LabPair } from '../src/types.js'

describe('Paired lab assignment automatic synchronization', () => {
  const pair: LabPair = {
    id: 'LABPAIR-ML-DS',
    subjectIds: ['SUB-ML', 'SUB-DS'],
    createdAt: '2026-01-01',
  }

  const normalAssignments: Assignment[] = [
    {
      day: 'MON',
      startPeriod: 1,
      endPeriod: 3,
      sectionId: 'Y2S4-A',
      courseId: 'SUB-ML',
      subjectId: 'SUB-ML',
      facultyId: 'FAC-ML',
      blockType: 'LAB',
      batch: null,
      labId: 'LAB-ML',
    },
    {
      day: 'TUE',
      startPeriod: 1,
      endPeriod: 3,
      sectionId: 'Y2S4-A',
      courseId: 'SUB-DS',
      subjectId: 'SUB-DS',
      facultyId: 'FAC-DS',
      blockType: 'LAB',
      batch: null,
      labId: 'LAB-DS',
    },
  ]

  it('automatically converts normal ML and DS labs into B1:ML, B2:DS and B1:DS, B2:ML', () => {
    const synced = syncPairedLabAssignmentsInList(normalAssignments, [pair])
    expect(synced).toHaveLength(4)

    // Slot 1 (Monday): B1 is ML, B2 is DS
    const monB1 = synced.find(a => a.day === 'MON' && a.batch === '1')!
    const monB2 = synced.find(a => a.day === 'MON' && a.batch === '2')!
    expect(monB1.subjectId).toBe('SUB-ML')
    expect(monB1.facultyId).toBe('FAC-ML')
    expect(monB1.labId).toBe('LAB-ML')

    expect(monB2.subjectId).toBe('SUB-DS')
    expect(monB2.facultyId).toBe('FAC-DS')
    expect(monB2.labId).toBe('LAB-DS')

    // Slot 2 (Tuesday): B1 is DS, B2 is ML
    const tueB1 = synced.find(a => a.day === 'TUE' && a.batch === '1')!
    const tueB2 = synced.find(a => a.day === 'TUE' && a.batch === '2')!
    expect(tueB1.subjectId).toBe('SUB-DS')
    expect(tueB1.facultyId).toBe('FAC-DS')
    expect(tueB1.labId).toBe('LAB-DS')

    expect(tueB2.subjectId).toBe('SUB-ML')
    expect(tueB2.facultyId).toBe('FAC-ML')
    expect(tueB2.labId).toBe('LAB-ML')
  })

  it('does not duplicate already paired assignments', () => {
    const syncedOnce = syncPairedLabAssignmentsInList(normalAssignments, [pair])
    const syncedTwice = syncPairedLabAssignmentsInList(syncedOnce, [pair])
    expect(syncedTwice).toHaveLength(4)
  })

  it('reverts paired assignments back to single unbatched assignments when unpaired', () => {
    const synced = syncPairedLabAssignmentsInList(normalAssignments, [pair])
    const reverted = unpairLabAssignmentsInList(synced, pair)
    expect(reverted).toHaveLength(2)

    const ml = reverted.find(a => a.subjectId === 'SUB-ML')!
    const ds = reverted.find(a => a.subjectId === 'SUB-DS')!
    expect(ml.batch).toBeNull()
    expect(ml.day).toBe('MON')
    expect(ds.batch).toBeNull()
    expect(ds.day).toBe('TUE')
  })
})
