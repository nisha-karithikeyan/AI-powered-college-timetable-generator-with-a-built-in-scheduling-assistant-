/**
 * Subject pairs ("Subject A + B", Settings → Syllabus): small display helpers shared by the Assign Teachers screens.
 * A pair's load is written per subject, "SCD 2T + QAP 1T", never as one subject's "T + L".
 */

/** "3T + 2L", "4T", "2L" */
export const tl = (t: number, l: number) => (l > 0 ? (t > 0 ? `${t}T + ${l}L` : `${l}L`) : `${t}T`)

/** Per-section load of a board row: the pair's own label, else "xT + yL"; a project has no timetable periods. */
export const perSectionText = (s: { perSection: { theory: number; lab: number }; perSectionLabel?: string }) =>
  s.perSectionLabel ?? (s.perSection.theory + s.perSection.lab > 0 ? tl(s.perSection.theory, s.perSection.lab) : 'No timetable hours')

/** Subject ids and codes that count as "this subject" for a board row (both subjects of a pair). */
export function subjectKeys(s: { subjectId: string; code: string; pair?: { members: { subjectId: string; code: string }[] } }) {
  const ids = new Set([s.subjectId, ...(s.pair?.members.map(m => m.subjectId) ?? [])])
  const codes = new Set([s.code, ...(s.pair?.members.map(m => m.code) ?? [])])
  return { ids, codes }
}
