/**
 * Names come from the department's records in capitals and without spaces ("Dr.S.MALATHI"). On screen they read better as
 * "Dr. S. Malathi". Only the way a name is DISPLAYED changes, never the stored name.
 */
export function prettyName(raw: string): string {
  return (raw ?? '')
    .replace(/\./g, '. ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .map(w => (/^[A-Z.]+$/.test(w) && w.replace(/\./g, '').length > 1 ? w[0] + w.slice(1).toLowerCase() : w))
    .join(' ')
}

/** the same without the title: "Dr.V.MAHA VAISHNAVI" -> "V. Maha Vaishnavi" */
export function shortName(raw: string): string {
  return prettyName(raw).replace(/^(dr|mr|mrs|ms|prof)\.?\s+/i, '')
}

/**
 * Teacher names sort by the REAL name: without the title (Dr, Mr, Mrs, Ms, Miss, Prof – only with a dot or a space after it, so
 * "DRISHYA" stays) and without the initials (single letters, with or without a dot, anywhere), ignoring case, numbers compared as
 * numbers; ties broken by the initials, then the full text. "Dr.R.JEGAN" -> "jegan r", "MRS.BABISHA A" -> "babisha a".
 * Same rule as the backend (SCEDULAR-BACKEND/src/utils/names.ts).
 */
const TITLE = /^(?:dr|mr|mrs|ms|miss|prof)(?:\s*\.\s*|\s+)/i

function nameParts(raw: string): { real: string; initials: string } {
  let s = (raw ?? '').trim()
  while (TITLE.test(s)) s = s.replace(TITLE, '')
  const words = s.toLowerCase().split(/[\s.,]+/).filter(Boolean)
  const isInitial = (w: string) => /^\p{L}$/u.test(w)
  const real = words.filter(w => !isInitial(w)).join(' ')
  const initials = words.filter(isInitial).join(' ')
  // a name made only of initials ("A. B.") sorts by those letters; a bare title ("Dr.") by its own text
  if (!real) return { real: initials || (raw ?? '').trim().toLowerCase(), initials: '' }
  return { real, initials }
}

/** "Dr.R.JEGAN" -> "jegan r" (real name, then initials) */
export function nameSortKey(raw: string): string {
  const { real, initials } = nameParts(raw)
  return initials ? `${real} ${initials}` : real
}

const cmp = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' })

/** A→Z by the real name (titles and initials ignored), then the initials, then the full text. */
export function compareNames(a: string, b: string): number {
  const x = nameParts(a), y = nameParts(b)
  return cmp(x.real, y.real) || cmp(x.initials, y.initials) || (a ?? '').localeCompare(b ?? '')
}

/** comparator for anything with a `name` (Faculty, board teachers, candidates…) */
export const byName = <T extends { name: string }>(a: T, b: T) => compareNames(a.name, b.name)
