import type { Subject } from '../types.js'

/**
 * "Periods in a row" for the THEORY part of a subject (Settings → Syllabus). Some subjects that are not labs are still taught as
 * 2, 3 or more continuous periods (e.g. Skills for Career Building and Development). 1 = separate periods (the default).
 *
 * Rules (the solver, the validator and pre-validation all use these):
 * - the weekly theory periods are split into blocks of that length; what is left over is placed as single periods
 *   (5T with 2 in a row = 2 + 2 + 1; 5T with 3 in a row = 3 + 1 + 1);
 * - a block sits inside one run of back-to-back periods (P1–3, P4–5, P6–8: never across tea or lunch), with one teacher;
 * - at most ONE block of the subject a day in a section;
 * - the daily cap of a subject in a section becomes max(normal cap, block length), so a block of 3 is allowed on a subject whose
 *   normal cap is 2 – the block then is that day's share (a single period cannot join it);
 * - the "same period on at most 2 days" rule counts every period a block covers.
 * For an INTEGRATED subject only the theory part is affected; labs keep their own block rule.
 */
export type TheoryBlock = number

/** longest block accepted; the solver further needs a run of back-to-back periods (between breaks) at least this long */
export const MAX_THEORY_BLOCK = 8
export const THEORY_BLOCK_CHOICES: TheoryBlock[] = Array.from({ length: MAX_THEORY_BLOCK }, (_, i) => i + 1)

/** the subject's setting, 1 when missing or invalid */
export function theoryBlockOf(subject: Pick<Subject, 'theoryBlock'> | undefined | null): TheoryBlock {
  const b = subject?.theoryBlock
  return (typeof b === 'number' && b > 1) ? b : 1
}

/** the block length used for an offering with `theoryPeriods` a week: never longer than the periods themselves */
export function effectiveTheoryBlock(subject: Pick<Subject, 'theoryBlock'> | undefined | null, theoryPeriods: number): number {
  const b = theoryBlockOf(subject)
  return Math.max(1, Math.min(b, theoryPeriods))
}

/** the lengths of a week's theory pieces: blocks first, then the single periods left over (5, 2 → [2, 2, 1]) */
export function splitTheory(theoryPeriods: number, block: number): number[] {
  const n = Math.max(0, theoryPeriods)
  const b = Math.max(1, Math.min(block, n || 1))
  const out: number[] = []
  for (let i = 0; i < Math.floor(n / b); i++) out.push(b)
  for (let i = 0; i < n % b; i++) out.push(1)
  return out
}

/** "2T · 2 in a row" style text, e.g. for messages: "2 in a row" / "2 + 2 + 1" */
export function theoryBlockText(theoryPeriods: number, block: number): string {
  if (block <= 1 || theoryPeriods < 2) return 'separate periods'
  const parts = splitTheory(theoryPeriods, block)
  return parts.length === 1 ? `${parts[0]} in a row` : parts.join(' + ')
}
