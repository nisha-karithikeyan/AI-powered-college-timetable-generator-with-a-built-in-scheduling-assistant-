import type { Subject } from '../types.js'
import { electiveCategoryOf } from './electiveBasket.js'

/**
 * Checks whether a subject is a "core paper":
 * 1. NOT an elective:
 *    - category does not contain 'ELECTIVE'
 *    - electiveCategoryOf(category) is null
 * 2. NOT a project:
 *    - category does not contain 'PROJECT'
 *    - deliveryType is not 'PROJECT'
 * 3. Credits >= 3
 * 4. Weekly allocated hours >= 4 (theoryPeriods >= 4)
 */
export function isCorePaper(
  subject: Pick<Subject, 'category' | 'credits' | 'deliveryType'> | undefined | null,
  weeklyAllocatedHours?: number,
): boolean {
  if (!subject) return false
  const cat = String(subject.category ?? '').trim().toUpperCase()
  if (cat.includes('ELECTIVE') || cat.includes('PROJECT') || electiveCategoryOf(cat) !== null) {
    return false
  }
  if (subject.deliveryType === 'PROJECT') return false
  const credits = subject.credits ?? 0
  if (credits < 3) return false
  const hours = weeklyAllocatedHours ?? (subject as any).theoryPeriods ?? 0
  return hours >= 4
}

