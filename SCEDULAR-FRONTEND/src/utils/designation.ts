/**
 * Helper to determine whether a faculty designation represents a Lab Instructor.
 *
 * The department writes this designation as **"AP LI"** (Assistant Professor,
 * Lab Instructor). Common variants are accepted too:
 * - 'AP LI', 'AP (LI)', 'AP-LI', 'AP.LI', 'APLI'
 * - 'Asist.Prof LI', 'Asst.Prof LI', 'Assistant Professor (LI)'
 * - 'Lab Instructor', 'Lab Incharge'
 */
/** The designations the department uses, in the order shown in the dropdown. */
export const DESIGNATION_OPTIONS = ['PROF', 'AP GI', 'AP LI', 'ASSOC.PROF', 'ASSISTANT PROF', 'FACULTY'] as const
export type DesignationOption = (typeof DESIGNATION_OPTIONS)[number]

const LAB_INSTRUCTOR_PATTERNS = [
  /\bap[.\-()/ ]*li\b/i,                              // AP LI / AP (LI) / AP-LI / AP.LI / APLI
  /\b(asst|asist|assistant)\.?\s*prof(essor)?[.\-()/ ]*li\b/i,
  /\blab\s*(instructor|incharge)\b/i,
]

export function isLabInstructor(designation?: string | null): boolean {
  if (!designation) return false
  const clean = designation.trim().toLowerCase()
  if (!clean) return false
  if (LAB_INSTRUCTOR_PATTERNS.some(rx => rx.test(clean))) return true

  // Generic fallback: any designation that carries "LI" as its own token.
  const tokens = clean.replace(/[^a-z0-9]/g, ' ').split(/\s+/).filter(Boolean)
  if (tokens.includes('li')) return true
  if (tokens.includes('lab') && (tokens.includes('instructor') || tokens.includes('incharge') || tokens.includes('assistant'))) return true
  return clean.includes('lab instructor')
}
