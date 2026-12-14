/**
 * Order of subjects on Assign Teachers. Library (and similar "floating" periods nobody chooses: sports, mentoring,
 * counselling, club) is filled by the HOD at the very end, so it is always listed last and never opened automatically
 * while another subject still needs a teacher.
 */

export interface OrderableSubject {
  subjectId: string; code: string; name: string
  sectionCount: number; assignedCount: number
  interested?: unknown[]
}

const FLOATING = /^(library|sports?|games|mentor(ing)?|counsel+ing|club( activities)?|physical education)$/i

/** Library-like subject: code starting LIBRARY, or a floating-period name such as "Library". */
export function isFloating(s: { code: string; name: string }): boolean {
  return /^LIBRARY/i.test(s.code) || FLOATING.test(s.name.trim())
}

export const isOpen = (s: OrderableSubject) => s.assignedCount < s.sectionCount

/** 0 open and chosen by someone, 1 open nobody chose, 2 done, 3 floating (Library) - always last. */
export function subjectRank(s: OrderableSubject): number {
  if (isFloating(s)) return 3
  if (!isOpen(s)) return 2
  return (s.interested?.length ?? 0) > 0 ? 0 : 1
}

export function orderSubjects<S extends OrderableSubject>(list: S[]): S[] {
  return list.map((s, i) => ({ s, i })).sort((a, b) => subjectRank(a.s) - subjectRank(b.s) || a.i - b.i).map(x => x.s)
}

/**
 * The subject to open next: the first open non-floating subject in the order above (skipping `exceptId`). A floating
 * subject (Library) is returned only when it is the only open subject left.
 */
export function nextOpenSubject<S extends OrderableSubject>(list: S[], exceptId = ''): S | undefined {
  const ordered = orderSubjects(list).filter(s => s.subjectId !== exceptId && isOpen(s))
  return ordered.find(s => !isFloating(s)) ?? ordered[0]
}
