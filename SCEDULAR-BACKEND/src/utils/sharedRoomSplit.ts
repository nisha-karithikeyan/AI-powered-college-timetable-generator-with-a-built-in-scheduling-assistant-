export interface SharedSplitLike {
  sectionId: string
  subjectId?: string | null
  courseId?: string | null
  blockType: 'THEORY' | 'LAB'
  day: string
  startPeriod: number
  endPeriod: number
  batch?: string | null
  labId?: string | null
  facultyId?: string | null
}

/** Normalize batch labels ("1", "B1", "Batch 1") to canonical numeric string ("1", "2", or ""). */
export function normLabBatch(b: string | null | undefined): string {
  return (b ?? '').trim().toUpperCase().replace(/^BATCH\s*|^B(?=\d)/, '')
}

/**
 * True when two LAB entries represent Batch 1 and Batch 2 of the SAME section and SAME subject
 * running simultaneously in two distinct physical lab rooms (e.g., TSP III B1@CC23 + B2@CC24).
 */
export function isSharedRoomSplitPair(
  a: SharedSplitLike,
  b: SharedSplitLike,
  opts: { requireSameFaculty?: boolean } = {}
): boolean {
  if (a.blockType !== 'LAB' || b.blockType !== 'LAB') return false
  if (a.sectionId !== b.sectionId) return false
  const subA = a.subjectId ?? a.courseId ?? ''
  const subB = b.subjectId ?? b.courseId ?? ''
  if (!subA || subA !== subB) return false
  if (a.day !== b.day || a.startPeriod !== b.startPeriod || a.endPeriod !== b.endPeriod) return false
  const ba = normLabBatch(a.batch)
  const bb = normLabBatch(b.batch)
  if ((ba !== '1' && ba !== '2') || (bb !== '1' && bb !== '2') || ba === bb) return false
  if (!a.labId || !b.labId || a.labId === b.labId) return false
  if (opts.requireSameFaculty && a.facultyId !== b.facultyId) return false
  return true
}

/** Canonical slot key for grouping potential shared-room split pairs. */
export function sharedRoomSplitSlotKey(a: SharedSplitLike): string {
  const sub = a.subjectId ?? a.courseId ?? ''
  return `${a.sectionId}::${sub}::${a.day}::${a.startPeriod}-${a.endPeriod}`
}

/**
 * Collapse matching B1 + B2 shared-room split pairs down to one representative entry
 * so teacher workload and whole-class views don't double-count parallel rooms of the same session.
 */
export function collapseSharedRoomSplits<T extends SharedSplitLike>(
  items: T[],
  opts: { requireSameFaculty?: boolean } = {}
): T[] {
  const seen = new Map<string, T[]>()
  const out: T[] = []
  for (const item of items) {
    const b = normLabBatch(item.batch)
    if (item.blockType === 'LAB' && (b === '1' || b === '2') && item.labId) {
      const k = sharedRoomSplitSlotKey(item)
      const prev = seen.get(k) ?? []
      if (prev.some(p => isSharedRoomSplitPair(p, item, opts))) continue
      prev.push(item)
      seen.set(k, prev)
    }
    out.push(item)
  }
  return out
}

