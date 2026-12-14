/**
 * Synchronized Laboratory Scheduling for Semester 7 (and paired multi-batch laboratories).
 *
 * Rules:
 * - Semester 7 has two laboratories:
 *     1. AR/VR Laboratory (23AD1711: Augmented Reality and Virtual Reality with Artificial Intelligence)
 *     2. IP Laboratory (23AD1712: Innovation Practices and Mini Project / Mini Project Lab / AI III)
 * - Class strength (typically 60-65 students) exceeds individual laboratory capacity (typically 30-34 seats).
 * - Each section is divided into two batches (Batch 1 and Batch 2) based on laboratory capacities.
 * - Laboratory sessions are coordinated into two continuous 3-period blocks during the week:
 *     * Session A: Batch 1 attends AR/VR Lab (with AR/VR faculty in AR/VR room),
 *                  Batch 2 simultaneously attends IP Lab (with IP faculty in IP room).
 *     * Session B: Batch 1 attends IP Lab (with IP faculty in IP room),
 *                  Batch 2 simultaneously attends AR/VR Lab (with AR/VR faculty in AR/VR room).
 * - Both faculty members must be available and assigned simultaneously during each 3-period block,
 *   and neither may be assigned to any other teaching activity during that block.
 * - Both sessions must occupy continuous 3-period blocks at different times/days of the week.
 */

import type { Section, SectionSubject, Subject } from '../types.js'

export const ARVR_LAB_CODE = '23AD1711'
export const IP_LAB_CODE = '23AD1712'
export const SYNC_LAB_BLOCK_LENGTH = 3

export function isSemester7(sem?: string | { semester?: string | null } | null): boolean {
  if (!sem) return false
  const raw = typeof sem === 'object' ? sem.semester : sem
  if (!raw || typeof raw !== 'string') return false
  const s = raw.trim().toUpperCase()
  return s === 'VII' || s === '7' || s === 'SEM 7' || s === 'SEMESTER VII' || s === 'SEM VII' || /\bVII\b/i.test(s) || /\bSEM(ESTER)?\s*7\b/i.test(s)
}

export function isArvrLab(s?: { code?: string; name?: string; id?: string } | null): boolean {
  if (!s) return false
  if (s.code === ARVR_LAB_CODE || s.id === `SUB-${ARVR_LAB_CODE}`) return true
  const name = s.name ?? ''
  return /augmented\s+reality/i.test(name) || /\bar\s*\/\s*vr\b/i.test(name)
}

export function isIpLab(s?: { code?: string; name?: string; id?: string } | null): boolean {
  if (!s) return false
  if (s.code === IP_LAB_CODE || s.id === `SUB-${IP_LAB_CODE}`) return true
  const name = s.name ?? ''
  return /innovation\s+practices/i.test(name) || /mini\s+project/i.test(name) || /\bip\s+lab\b/i.test(name)
}

export function isSem7SyncLabSubject(s?: { code?: string; name?: string; id?: string; semester?: string | null } | null): boolean {
  return isArvrLab(s) || isIpLab(s)
}

export interface BatchSizes {
  batch1: number
  batch2: number
  total: number
}

/**
 * Divide section strength into two batches based on laboratory capacities.
 * Default is 60 students (30 + 30) if studentCount is null/unspecified.
 */
export function getBatchSizes(studentCount?: number | null): BatchSizes {
  const total = studentCount && studentCount > 0 ? studentCount : 60
  const batch1 = Math.ceil(total / 2)
  const batch2 = Math.floor(total / 2)
  return { batch1, batch2, total }
}

export interface SyncLabPairInfo {
  sectionId: string
  arvrOffering: SectionSubject
  ipOffering: SectionSubject
  arvrSubject: Subject
  ipSubject: Subject
}

export function findSyncLabPairForSection(
  sectionId: string,
  sectionSubjects: SectionSubject[],
  subjects: Map<string, Subject>
): SyncLabPairInfo | null {
  const offerings = sectionSubjects.filter(ss => ss.sectionId === sectionId && ss.labPeriods > 0)
  let arvrOffering: SectionSubject | null = null
  let ipOffering: SectionSubject | null = null
  let arvrSubject: Subject | null = null
  let ipSubject: Subject | null = null

  for (const off of offerings) {
    const sub = subjects.get(off.subjectId)
    if (!sub) continue
    if (isArvrLab(sub)) {
      arvrOffering = off
      arvrSubject = sub
    } else if (isIpLab(sub)) {
      ipOffering = off
      ipSubject = sub
    }
  }

  if (arvrOffering && ipOffering && arvrSubject && ipSubject) {
    return {
      sectionId,
      arvrOffering,
      ipOffering,
      arvrSubject,
      ipSubject,
    }
  }

  return null
}

export interface SyncLabConfig {
  sectionId: string
  /** "A", "B" for one rotation; "A2", "B2", … when the labs need more than one block a week */
  session: string
  // Batch 1 details for this session
  batch1SubjectId: string
  batch1SectionSubjectId: number
  batch1FacultyIds: string[]
  batch1LabIds: string[]
  batch1Size: number
  // Batch 2 details for this session
  batch2SubjectId: string
  batch2SectionSubjectId: number
  batch2FacultyIds: string[]
  batch2LabIds: string[]
  batch2Size: number
}
