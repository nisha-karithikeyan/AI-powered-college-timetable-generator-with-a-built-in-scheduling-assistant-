import type { PinnedSlot, ScheduleConfig, Section, SectionSubject, Subject } from '../types.js'
import { isCorePaper } from '../utils/corePaper.js'
import { semesterDays } from '../utils/semesterDays.js'

/** Maximum matching of core hours to the days still open after department pins.
 * The unmatched hours are the minimum extra daily occurrences the pins force. */
export function forcedCoreRepeats(section: Section, offerings: SectionSubject[], subjects: Map<string, Subject>, pins: PinnedSlot[], config: ScheduleConfig): number {
  const days = semesterDays(config, section.semester)
  const courses = offerings.filter(o => o.sectionId === section.id && isCorePaper(subjects.get(o.subjectId), o.theoryPeriods))
  const periods = config.periods.filter(p => p.schedulable).map(p => p.index)
  const fixed = pins.filter(p => p.sectionId === section.id)
  const sink = 1 + courses.length + days.length
  const capacity = Array.from({length:sink+1}, () => Array<number>(sink+1).fill(0))
  let remaining = 0
  days.forEach((day,j) => {
    const busy = fixed.filter(p => p.day === day)
    capacity[1+courses.length+j][sink] = periods.filter(i => !busy.some(p => i >= p.startPeriod && i <= p.endPeriod)).length
  })
  courses.forEach((off,i) => {
    const pinned = fixed.filter(p => p.subjectId === off.subjectId && p.blockType === 'THEORY')
    const hours = (day?: string) => pinned.filter(p => !day || p.day === day).reduce((n,p) => n+p.endPeriod-p.startPeriod+1,0)
    const need = Math.max(0,off.theoryPeriods-hours())
    remaining += need
    capacity[0][i+1] = need
    days.forEach((day,j) => {
      capacity[i+1][1+courses.length+j] = Math.max(0,Math.ceil(off.theoryPeriods/days.length)-hours(day))
    })
  })
  while (remaining > 0) {
    const parent = Array<number>(sink+1).fill(-1)
    const queue = [0]
    parent[0] = 0
    for (let i=0; i<queue.length && parent[sink]<0; i++) {
      const from = queue[i]
      capacity[from].forEach((slots,to) => {
        if (slots > 0 && parent[to] < 0) { parent[to]=from; queue.push(to) }
      })
    }
    if (parent[sink]<0) break
    for (let to=sink; to!==0; to=parent[to]) {
      capacity[parent[to]][to]--
      capacity[to][parent[to]]++
    }
    remaining--
  }
  return remaining
}
