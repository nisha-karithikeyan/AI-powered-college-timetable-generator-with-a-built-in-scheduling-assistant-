// Name order used for every teacher list: by the REAL name – without the title (Dr, Mr, Mrs, Ms, Miss, Prof) and without the
// initials (single letters, with or without a dot, anywhere) – ignoring case, numbers compared as numbers; ties broken by the
// initials, then the full text. "Dr.R.JEGAN" -> "jegan r", "MRS.BABISHA A" -> "babisha a". "DRISHYA" is not a title (a title
// needs a dot or a space after it). The frontend has the same rule in src/utils/names.ts.
const TITLE = /^(?:dr|mr|mrs|ms|miss|prof)(?:\s*\.\s*|\s+)/i

/** the parts of a name used for sorting: the real name words and the initials, both lower case */
function nameParts(name: string): { real: string; initials: string } {
  let s = (name ?? '').trim()
  while (TITLE.test(s)) s = s.replace(TITLE, '')
  const words = s.toLowerCase().split(/[\s.,]+/).filter(Boolean)
  const isInitial = (w: string) => /^\p{L}$/u.test(w)
  const real = words.filter(w => !isInitial(w)).join(' ')
  const initials = words.filter(isInitial).join(' ')
  // a name made only of initials ("A. B.") sorts by those letters; a bare title ("Dr.") by its own text
  if (!real) return { real: initials || (name ?? '').trim().toLowerCase(), initials: '' }
  return { real, initials }
}

export function nameSortKey(name: string): string {
  const { real, initials } = nameParts(name)
  return initials ? `${real} ${initials}` : real
}

const cmp = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' })

export function compareNames(a: string, b: string): number {
  const x = nameParts(a), y = nameParts(b)
  return cmp(x.real, y.real) || cmp(x.initials, y.initials) || (a ?? '').localeCompare(b ?? '')
}

export const byName = <T extends { name: string }>(a: T, b: T) => compareNames(a.name, b.name)

/**
 * The AHOD (assistant HOD). A teacher record carries `ahod: true` once the HOD sets it. Until the HOD has ever set or cleared
 * the flag on anyone, the department's AHOD is taken to be Dr.A.JOSHI (a code default, so no data edit is needed).
 */
export function effectiveAhodId(faculty: { id: string; name: string; role?: string; ahod?: boolean }[]): string | null {
  const set = faculty.find(f => f.ahod === true)
  if (set) return set.id
  if (faculty.some(f => typeof f.ahod === 'boolean')) return null
  return faculty.find(f => f.role !== 'HOD' && /joshi/i.test(f.name))?.id ?? null
}
