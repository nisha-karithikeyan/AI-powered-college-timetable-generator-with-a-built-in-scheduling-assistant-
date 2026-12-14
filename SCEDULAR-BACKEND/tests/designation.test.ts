import { describe, it, expect } from 'vitest'
import { isLabInstructor } from '../src/utils/designation.js'

describe('isLabInstructor', () => {
  it('recognises the department designation "AP LI"', () => {
    expect(isLabInstructor('AP LI')).toBe(true)
    expect(isLabInstructor('ap li')).toBe(true)
    expect(isLabInstructor('  AP LI  ')).toBe(true)
  })

  it('recognises common variants', () => {
    for (const designation of ['AP (LI)', 'AP-LI', 'AP.LI', 'APLI', 'Asst.Prof LI', 'Asist.Prof LI', 'Assistant Professor (LI)', 'Lab Instructor', 'Lab Incharge']) {
      expect(isLabInstructor(designation), designation).toBe(true)
    }
  })

  it('does not treat ordinary designations as lab instructors', () => {
    for (const designation of ['Assistant Professor', 'Assoc.Prof', 'Professor', 'Prof & Head', 'Asst.Prof G1', 'AP', '', null, undefined]) {
      expect(isLabInstructor(designation), String(designation)).toBe(false)
    }
  })
})
