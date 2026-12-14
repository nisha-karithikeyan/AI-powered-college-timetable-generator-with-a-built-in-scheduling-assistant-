import { type Assignment, type Conflict, type Faculty, type PinnedSlot, type ScheduleConfig } from '../types.js'
import { normLabBatch } from '../utils/sharedRoomSplit.js'

type Commitment = Pick<Assignment, 'day' | 'startPeriod' | 'endPeriod' | 'sectionId' | 'facultyId' | 'partnerFacultyId'>

export function teacherWeekConflicts(rows: Commitment[], faculty: Faculty[], fixed: Commitment[], fourthYearRows: Assignment[] = [], ordinaryEarlyLoad: Map<string,number> = new Map(), approvedCaps: Record<string,number> = {}, teacherDayLimits: Record<string,Record<string,number>> = {}, periodExceptions: NonNullable<ScheduleConfig['teacherPeriodExceptions']> = [], additionalP45Blocks: NonNullable<ScheduleConfig['additionalP45Blocks']> = []): Conflict[] {
  const byTeacher = new Map<string, Map<string, Set<number>>>()
  for (const row of rows) {
    for (const id of [row.facultyId, row.partnerFacultyId]) {
      if (!id) continue
      const days = byTeacher.get(id) ?? new Map<string, Set<number>>()
      const busy = days.get(row.day) ?? new Set<number>()
      for (let p = row.startPeriod; p <= row.endPeriod; p++) busy.add(p)
      days.set(row.day, busy)
      byTeacher.set(id, days)
    }
  }
  const reserved = new Map<string, Set<number>>()
  for (const row of fixed) for (const id of [row.facultyId, row.partnerFacultyId]) {
    if (!id) continue
    const key = id + '|' + row.day
    const slots = reserved.get(key) ?? new Set<number>()
    for (let p = row.startPeriod; p <= row.endPeriod; p++) slots.add(p)
    reserved.set(key, slots)
  }
  const conflicts: Conflict[] = []
  for (const teacher of faculty) {
    const pairs: string[] = []
    let pinnedPairs = 0
    const extraPairDays = new Set<string>()
    const fourthLoad = fourthYearRows.filter(r => r.facultyId === teacher.id).reduce((n,r) => n+r.endPeriod-r.startPeriod+1,0)
    const fourthPins = new Set(fourthYearRows.filter(r => r.facultyId === teacher.id).flatMap(r =>
      Array.from({length:r.endPeriod-r.startPeriod+1},(_,i) => r.day+'|'+(r.startPeriod+i))))
    const otherFixed = new Set(fixed.filter(r => (r.facultyId === teacher.id || r.partnerFacultyId === teacher.id) && ['MON','TUE'].includes(r.day)).flatMap(r =>
      Array.from({length:r.endPeriod-r.startPeriod+1},(_,i) => r.day+'|'+(r.startPeriod+i))).filter(key => !fourthPins.has(key)))
    const fourthCap = fourthLoad ? Math.max(5,Math.ceil((fourthLoad+otherFixed.size+(ordinaryEarlyLoad.get(teacher.id) ?? 0))/2)) : 5
    const report = (day: string, reason: string) => {
      const sections = [...new Set(rows.filter(r => r.day === day && (r.facultyId === teacher.id || r.partnerFacultyId === teacher.id)).map(r => r.sectionId))]
      conflicts.push({type: 'FACULTY_SHORTAGE', facultyId: teacher.id, day, sectionId: sections[0], message: teacher.id + ' on ' + day + ' (' + sections.join(', ') + ') ' + reason})
    }
    for (const [day, busy] of byTeacher.get(teacher.id) ?? []) {
      const pinned = reserved.get(teacher.id + '|' + day) ?? new Set<number>()
      const approved = approvedCaps[teacher.id+'|'+day]
      const cap = teacherDayLimits[teacher.id]?.[day] ?? (['MON','TUE'].includes(day) && fourthLoad ? Math.max(fourthCap, Math.min(8,approved ?? fourthCap)) : 5)
      const ceiling = Math.max(cap, pinned.size)
      if (busy.size > ceiling) report(day, 'has ' + busy.size + ' teaching periods. Daily maximum is ' + ceiling + '.')
      if (busy.has(4) && busy.has(5)) {
        pairs.push(day)
        const forced = pinned.has(4) && pinned.has(5)
        if (forced) pinnedPairs++
        if (!forced && additionalP45Blocks.some(rule => rule.day === day && rule.facultyIds.includes(teacher.id) && [4,5].every(p => rows.some(a => a.sectionId === rule.sectionId && a.day === day && (a.facultyId === teacher.id || a.partnerFacultyId === teacher.id) && a.startPeriod <= p && a.endPeriod >= p)))) extraPairDays.add(day)
        const approvedBlock = fourthYearRows.some(a => {
          const course = a.subjectId ?? a.courseId
          return a.day === day && a.facultyId === teacher.id && [4,5,6].every(period =>
            fourthYearRows.some(r => r.sectionId === a.sectionId && (r.subjectId ?? r.courseId) === course &&
              r.day === day && r.facultyId === teacher.id && r.startPeriod <= period && r.endPeriod >= period))
        })
        const approvedRest = (p: number) => periodExceptions.some(r => r.rule === 'P4_P5_REST' && r.facultyId === teacher.id && r.day === day && r.periods.includes(p) && rows.some(a => a.sectionId === r.sectionId && a.day === day && (a.facultyId === teacher.id || a.partnerFacultyId === teacher.id)))
        if ([3, 6].some(p => busy.has(p) && !(forced && pinned.has(p)) && !(p === 6 && approvedBlock) && !approvedRest(p))) report(day, 'teaches P4 and P5. Both P3 and P6 must be free.')
      }
    }
    if (pairs.length > Math.max(1, pinnedPairs)+extraPairDays.size) report(pairs[1], 'teaches P4 and P5 on ' + pairs.join(', ') + '. Only one such day is allowed unless explicitly approved or pinned.')
  }
  return conflicts
}

export function exactPinMatch(pin: PinnedSlot, a: Assignment): boolean {
  return pin.sectionId === a.sectionId && pin.subjectId === (a.subjectId ?? a.courseId) &&
    pin.blockType === a.blockType && pin.day === a.day && pin.startPeriod === a.startPeriod &&
    pin.endPeriod === a.endPeriod && (!pin.batch || normLabBatch(pin.batch) === normLabBatch(a.batch)) &&
    (!pin.labId || pin.labId === a.labId) && (!pin.facultyId || pin.facultyId === a.facultyId || pin.facultyId === a.partnerFacultyId)
}
