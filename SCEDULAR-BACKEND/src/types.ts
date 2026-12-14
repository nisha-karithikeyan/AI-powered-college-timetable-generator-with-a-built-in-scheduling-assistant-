// Core domain types shared across the solver pipeline and API layer.
// These mirror the entities defined in the SCEDULAR project report
// (FACULTY, COURSES, SECTIONS, COURSE_REQUIREMENTS, LABS, SCHEDULE_CONFIG,
// ASSIGNMENTS, CONFLICTS).

// A subject with both theory and lab hours (e.g. OOP + OOP_LAB, AIES +
// AIES_LAB) is always modeled as TWO course rows, never one row carrying
// both counts -- INTEGRATED_THEORY takes the theory periods,
// INTEGRATED_LAB the lab periods, whether or not the same faculty teaches
// both halves. LAB_ONLY is reserved for a subject with no theory
// counterpart at all (e.g. TSP).
//
// Every subject carries two independent axes:
//   - category: canonical SubjectCategory taxonomy
//     (CORE, BASIC_SCIENCE, ENGINEERING_SCIENCE, HUMANITIES, INTEGRATED,
//      THEORY, LAB_ONLY, MANDATORY, ADDITIONAL, PROFESSIONAL_ELECTIVE,
//      OPEN_ELECTIVE, PROJECT, TRAINING, VALUE_ADDED, OTHER)
//   - deliveryType: how it is taught (THEORY, INTEGRATED, LAB, PROJECT)
// Never derive one from the other.

// ---------------------------------------------------------------------------
// Canonical scheduling data model (Stage 1).
// These entities deliberately separate subject definition, section-specific
// requirements, and faculty teaching assignments. The legacy Course/* types
// below remain temporarily for the existing solver/API compatibility layer;
// Stage 2/3 will move their consumers to these canonical types.

export type SubjectDeliveryType = 'THEORY' | 'INTEGRATED' | 'LAB' | 'PROJECT'
export type TeachingComponent = 'THEORY' | 'LAB'

// Canonical curriculum category — underscore-separated SubjectCategory enum.
// Values are underscore-separated (e.g. BASIC_SCIENCE, not "BASIC SCIENCE").
// subject's category from its delivery type (or vice versa).
export type SubjectCategory =
  | 'CORE'
  | 'BASIC_SCIENCE'
  | 'ENGINEERING_SCIENCE'
  | 'HUMANITIES'
  | 'INTEGRATED'
  | 'THEORY'
  | 'LAB_ONLY'
  | 'MANDATORY'
  | 'ADDITIONAL'
  | 'PROFESSIONAL_ELECTIVE'
  | 'OPEN_ELECTIVE'
  | 'PROJECT'
  | 'TRAINING'
  | 'VALUE_ADDED'
  | 'OTHER'

export interface Subject {
  id: string
  code: string
  name: string
  deliveryType: SubjectDeliveryType
  category: SubjectCategory | string
  credits?: number
  year?: string
  semester?: string
  theoryPeriods?: number
  labPeriods?: number
  vertical?: string | null
  /** Printed on class timetables, e.g. "ARVR" (a lab block prints as "ARVR LAB"). */
  shortName?: string | null
  /** Printed L-T-P hours (credits are the C column). */
  ltp?: [number, number, number] | null
  /** Which table of the class timetable lists the subject. Default: LAB subjects under Practicals, the rest under Theory. */
  printAs?: 'THEORY' | 'PRACTICAL' | null
  /**
   * "Periods in a row" for the theory part: 1 = separate periods (default, also when missing), >1 = the theory periods are
   * placed as blocks of that many continuous periods (the remainder as single periods). See utils/theoryBlock.ts.
   */
  theoryBlock?: number | null
  /**
   * Continuous block length per lab session: e.g. 2 for 4L = 2L+2L (two 2-period sessions)
   * or 3 for 3L. When null/undefined, derived automatically via labBlockLength(labPeriods).
   */
  labBlock?: number | null
  /**
   * HOD custom override for the number of teacher preference slots. When null/undefined,
   * calculated automatically based on 18 weekly periods limit and max 2 sections per teacher.
   */
  customSlots?: number | null
}

export interface FixedSlot { day: string; period: number }

/**
 * A slot pinned by the HOD for a section: this subject MUST appear at this exact
 * day+period(s) for this section. The solver places it as a fixed assignment before
 * the CSP search begins.
 */
export interface PinnedSlot {
  id: number
  sectionId: string
  subjectId: string
  day: string
  startPeriod: number
  endPeriod: number
  blockType: BlockType
  batch?: string | null
  labId?: string | null
  facultyId?: string | null
}

export interface SectionSubject {
  id: number
  sectionId: string
  subjectId: string
  theoryPeriods: number
  labPeriods: number
  labBlockLength: number | null
}

export interface TeachingAssignment {
  id: number
  facultyId: string
  partnerFacultyId?: string | null
  sectionSubjectId: number
  component: TeachingComponent
  batch: string | null
}

export type ComponentType =
  | 'INTEGRATED_THEORY'
  | 'INTEGRATED_LAB'
  | 'LAB_ONLY'
  | 'THEORY_ONLY'
  | 'PROJECT'

export type UserRole = 'FACULTY' | 'HOD'

export interface Faculty {
  id: string
  name: string
  designation: string | null
  department?: string
  previousExperience?: number
  currentExperience?: number
  allocationExperience?: number
  email?: string | null
  phone?: string | null
  role?: UserRole
  /** assistant HOD; set by the HOD on the Teachers page (see utils/names.ts effectiveAhodId) */
  ahod?: boolean
  maxDailyPeriods: number
  maxWeeklyPeriods: number
  /**
   * Fixed periods: a teacher who also teaches in another department is free here only in these (day, period) slots, so every
   * class of theirs (a theory period or a whole lab block, every semester) is placed only inside them. Empty or missing = any
   * time. Set on the Teachers page (Fixed periods). Older data may still carry a subject-level list; it is ignored.
   */
  fixedSlots?: FixedSlot[] | null
  /** with fixed periods: the most periods a week they may teach here (empty = their normal weekly limit) */
  fixedMaxWeekly?: number | null
}

export type PreferenceStatus = 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'CHANGES_REQUESTED'

export interface FacultySubjectPreference {
  id: number
  facultyId: string
  subjectId: string
  academicYear: string // 'Year 1' | 'Year 2' | 'Year 3' | 'Year 4'
  semester: string // 'I' | 'II' | 'III' | 'IV' | 'V' | 'VI' | 'VII' | 'VIII'
  preferenceRank: number // 1 or 2
  requestedSections: number
  labConfirmed: boolean
  status: PreferenceStatus
  submittedAt?: string | null
  reviewedAt?: string | null
  reviewedBy?: string | null
  hodComment?: string | null
  createdAt?: string
  updatedAt?: string
}

/**
 * A lab-room choice of a lab instructor: which physical lab room they want to handle in a semester.
 * It follows the same review workflow as a subject preference (draft → submitted → approved), and the HOD
 * assigning a room writes the chosen teachers into `Lab.labIncharges` (Settings → Lab rooms).
 */
export interface LabRoomPreference {
  id: number
  facultyId: string
  labId: string
  /** the semester the room is preferred for ("I".."VIII") */
  semester: string
  /** the academic year of that semester ("Year 1".."Year 4") */
  academicYear: string
  preferenceRank: number
  status: PreferenceStatus
  submittedAt?: string | null
  reviewedAt?: string | null
  reviewedBy?: string | null
  hodComment?: string | null
  createdAt?: string
  updatedAt?: string
}

export interface FacultySubjectHistory {
  id: number
  facultyId: string
  academicYear: string
  semester: string
  subjectName: string
  subjectCode?: string
  type?: string
  sectionsHandled: number
}

export interface SubjectDemandItem {
  subjectId: string
  subjectCode: string
  subjectName: string
  academicCategory: string
  deliveryType: string
  academicYear: string
  semester: string
  requiredSections: number
  requiredTheoryPeriods?: number
  requiredLabPeriods?: number
  requiredPeriodsWeekly: number
  customSlots?: number | null
  facultyInterestedCount: number
  submittedCount: number
  approvedCount: number
  requestedSectionTotal: number
  approvedSectionTotal: number
  interestedFacultyList?: Array<{
    preferenceId: number
    facultyId: string
    facultyName: string
    designation: string
    allocationExperience: number
    preferenceRank: number
    requestedSections: number
    status: PreferenceStatus
    submittedAt?: string
  }>
}

export interface FacultyUnavailability {
  facultyId: string
  day: string
  period: number
}

export interface Section {
  id: string
  name: string // e.g. "Y2-A"
  year: string | null
  semester: string | null
  department?: string
  studentCount?: number | null
  active?: boolean
  /** Faculty id printed as "CLASS INCHARGE" on the section's timetable. */
  classIncharge?: string | null
}

export interface Course {
  id: string
  code: string
  name: string
  componentType: ComponentType
  labBlockLength: number // consecutive periods a lab block occupies (normally 3; TSP etc. may differ)
}

export interface Lab {
  id: string
  name: string
  room?: string
  department?: string
  capacity?: number | null
  capacitySource?: 'OFFICIAL' | 'INFERRED' | 'NOT_SPECIFIED'
  active?: boolean
  notes?: string
  labIncharges?: string[]
  attender?: string
  teachersPerLab?: number
  slotsPerLab?: number
}

export interface LabCourseMapping {
  labId: string
  courseId: string
}

export interface LabMapping {
  labId: string
  subjectId: string
  sectionId?: string | null
}

// Exact weekly demand for one course taught to one section.
export interface CourseRequirement {
  id: number
  courseId: string
  sectionId: string
  weeklyTheoryPeriods: number
  weeklyLabPeriods: number
}

// Which faculty member teaches which course to which section.
export interface TeacherAssignment {
  id: number
  facultyId: string
  courseId: string
  sectionId: string
}

export interface Period {
  index: number // 1-based, P1, P2, ...
  label: string
  start: string
  end: string
  schedulable: boolean
}

export interface ScheduleConfig {
  teacherDayLimits?: Record<string, Record<string, number>>
  allowFourthYearP6BeforePinnedLab?: boolean
  additionalP45Blocks?: Array<{sectionId: string; semester: string; day: string; facultyIds: string[]}>
  coreSpreadPlans?: Array<{sectionId: string; semester: string; weeklyRepeatsBySubject: Record<string, number>}>
  teacherPeriodExceptions?: Array<{facultyId: string; sectionId: string; semester: string; day: string; rule: 'P4_P5_REST' | 'CONTINUOUS'; periods: number[]}>
  theorySpreadOverrides?: Array<{sectionId: string; subjectId: string; semester: string; maxWeeklyRepeats: number; excludedDays: string[]}>
  workingDays: string[]
  periods: Period[]
  /**
   * Optional per-semester teaching days, e.g. `{ VIII: ['MON', 'TUE'] }` for a final-year project semester that only
   * runs at the start of the week. A missing semester (or an empty list) uses `workingDays`. Days outside `workingDays`
   * are ignored. The solver places every class of that semester only on these days.
   */
  sectionExtraDays?: Record<string, {semester: string; day: string; maxPeriods: number}>
  semesterDays?: Record<string, string[]>
  /**
   * Maximum number of theory periods a single faculty member may teach consecutively
   * (back-to-back, without any break or lab block in between) on a given day.
   * Lab blocks are exempt — they are always placed as a single contiguous unit.
   * Default: 2 (no more than two theory periods in a row before the tea/lunch break
   * separates them naturally, or the system penalises placing a third consecutive theory).
   * 0 or missing → no constraint applied.
   */
  maxConsecutiveTheoryPeriods?: number | null
  /**
   * Maximum number of lab blocks of one section that may sit in the same timetable column
   * (the same period slot across several days). Overflow labs are forced into another window
   * (e.g. the last periods of the day). Missing → 3 (MAX_LAB_BLOCKS_PER_COLUMN in solver/csp.ts).
   */
  maxLabBlocksPerColumn?: number | null
  // Configurable Constraint Engine settings
  maxContinuousPeriodsFaculty?: number | null
  enforceMaxContinuousPeriods?: boolean | null
  maxDailyPeriodsFaculty?: number | null
  enforceMaxDailyPeriods?: boolean | null
  dualFacultyForLabs?: boolean | null
  parallelBatchSplitting?: boolean | null
  finalYearPriority?: boolean | null
  corePaperDailySpread?: boolean | null
  enforceNoLabBreakCrossing?: boolean | null
  dedicatedLabMatching?: boolean | null
  strictPinnedSlots?: boolean | null
}

export type BlockType = 'THEORY' | 'LAB'

// A schedulable unit produced by requirement expansion (step 3 of the pipeline).
// THEORY units occupy exactly one period; LAB units occupy `length` contiguous periods.
export interface SchedulableUnit {
  unitId: string
  sectionId: string
  courseId: string // canonical solver path uses subjectId here for backwards API compatibility
  subjectId?: string
  sectionSubjectId?: number
  facultyId?: string // selected faculty for legacy units; canonical units use facultyIds
  facultyIds?: string[] // eligible faculty; solver chooses one per unit
  blockType: BlockType
  length: number // 1 for a theory period (2 or 3 for theory 'periods in a row'), N for lab blocks
  batch?: string | null
  labIds?: string[] // compatible physical labs for this unit
  labId?: string
  /** fixed periods: the only "DAY:period" slots this unit may use (every period of a lab block must be one); missing = any */
  allowedSlots?: string[]
  /** when the section's semester runs on fewer days (VIII = Mon + Tue), how many days the weekly subject load can use */
  allowedDayCount?: number
  /** Synchronized laboratory configuration (e.g. Sem 7 AR/VR and IP Labs paired batch rotation) */
  syncLab?: import('./utils/synchronizedLabs.js').SyncLabConfig
  /** Whether this unit belongs to a core paper (credits >= 3, weekly hours >= 4, not elective/project) */
  isCore?: boolean
  /** Whether this unit belongs to an elective subject (OPEN_ELECTIVE / PROFESSIONAL_ELECTIVE) */
  isElective?: boolean
  /** Whether this unit is Project Work / Mini Project */
  isProject?: boolean
}


export interface Assignment {
  day: string
  startPeriod: number
  endPeriod: number
  sectionId: string
  courseId: string
  subjectId?: string
  sectionSubjectId?: number
  facultyId: string
  partnerFacultyId?: string | null
  blockType: BlockType
  batch?: string | null
  labId?: string
  partnerLabId?: string | null
  isPinned?: boolean
}

export type ConflictType =
  | 'FACULTY_SHORTAGE'
  | 'LAB_CONFLICT'
  | 'SECTION_CONFLICT'
  | 'TEACHER_UNAVAILABLE'
  | 'WEEKLY_REQUIREMENT_UNSATISFIED'
  | 'INVALID_INPUT'
  | 'NO_FEASIBLE_SOLUTION'
  | 'DAILY_SUBJECT_LIMIT_EXCEEDED'
  | 'COLUMN_SUBJECT_LIMIT_EXCEEDED'
  | 'LAB_COLUMN_LIMIT_EXCEEDED'
  | 'TEACHER_COLLISION'
  | 'DUPLICATE_SCHEDULED_UNIT'
  | 'FIXED_PERIODS'

export interface Conflict {
  type: ConflictType
  message: string
  sectionId?: string
  courseId?: string
  facultyId?: string
  day?: string
  period?: number
}

export type TimetableStatus = 'GREEN' | 'YELLOW' | 'RED'

export interface InfeasibilityReportItem {
  sectionId?: string
  subjectId?: string
  component?: string
  requiredPeriods?: number
  assignedPeriods?: number
  facultyId?: string
  labId?: string
  violatedConstraint: string
  severity: 'HIGH' | 'CRITICAL' | 'WARNING'
  explanation: string
  suggestedInputArea: string
}

export interface InfeasibilityReport {
  generationRunId: number
  academicYear: string
  year: string
  semester: string
  items: InfeasibilityReportItem[]
  summary: string
}

export interface GenerationResult {
  status: TimetableStatus
  runId: number
  assignments: Assignment[]
  unscheduled: SchedulableUnit[]
  conflicts: Conflict[]
  warnings: string[]
  infeasibilityReport?: InfeasibilityReport
  generatedAt: string
  budgetExceeded?: boolean
}

// A login session token. Only records WHICH faculty id authenticated -- the
// authoritative role is always re-read from the faculty table, never cached
// here. Persisted like every other entity so sessions survive a restart.
export interface SessionRecord {
  token: string
  facultyId: string
  createdAt: string
}

// ---------------------------------------------------------------------------
// HOD Workload Template & Faculty Allocation Types (Phase 2 V1)

export interface WorkloadTemplate {
  id: string
  name: string
  theoryPeriodsPerSection: number // T per section (e.g. 2)
  labPeriodsPerSection: number    // L per section (e.g. 2)
  description?: string
  createdAt?: string
}

export interface FacultyWorkloadAllocation {
  id: number
  facultyId: string
  subjectId: string
  semester: string
  templateId: string
  assignedSectionIds: string[] // List of section IDs (e.g. ["Y2-A", "Y2-B"])
  totalTheoryPeriods: number   // theoryPeriodsPerSection * assignedSectionIds.length
  totalLabPeriods: number      // labPeriodsPerSection * assignedSectionIds.length
  status: 'DRAFT' | 'APPROVED'
  createdAt: string
  updatedAt: string
}


/** Pass percentage a teacher achieved in a class they took in a past semester. */
export interface FacultyResult {
  id: number
  facultyId: string
  academicYear: string          // e.g. "2025-26"
  semester: string              // I..VIII
  subjectId?: string | null     // when the subject exists in the syllabus
  subjectCode?: string | null
  subjectName: string
  sectionsHandled?: number | null
  /** Section letters taken, e.g. ["B","D","F"] (older entries may only have sectionsHandled). */
  sections?: string[] | null
  studentsAppeared?: number | null
  passPercent: number           // 0..100
  createdAt: string
}

/** A mail the HOD sent to a teacher (the body and any password are never stored). */
export interface MailLogEntry {
  id: number
  facultyId: string
  to: string
  subject: string
  credentials: 'none' | 'id' | 'new'
  sentBy: string
  sentAt: string
}

/** A short in-app message between the HOD and a teacher (plain text, deleted after 30 days). */
export interface ChatMessage {
  id: number
  fromId: string
  toId: string
  text: string
  sentAt: string
  readAt: string | null
}

export type ChatConversationType = 'DIRECT' | 'GROUP'
export type ChatMemberRole = 'ADMIN' | 'MEMBER'

export interface ChatAttachmentMeta {
  id: string
  url: string
  name: string
  type: 'IMAGE' | 'DOCUMENT'
  sizeBytes: number
  mimeType?: string
}

export interface ChatExtendedMessage {
  id: string
  chatId: string
  senderId: string
  senderName: string
  text: string
  sentAt: string
  status: 'SENT' | 'DELIVERED' | 'READ'
  attachment?: ChatAttachmentMeta | null
  replyTo?: {
    id: string
    senderName: string
    text: string
  } | null
  isForwarded?: boolean
  forwardedFrom?: {
    senderName?: string
    originalChatName?: string
  } | null
  reactions?: Record<string, string[]> // emoji -> array of facultyIds
  starredBy?: string[] // facultyIds who starred this message
  deletedForEveryone?: boolean
  deletedFor?: string[] // facultyIds who deleted this for themselves
  deliveredTo?: Record<string, string> // facultyId -> ISO timestamp
  readBy: Record<string, string> // facultyId -> ISO timestamp
}

export interface ChatConversation {
  id: string
  type: ChatConversationType
  name: string | null
  description?: string | null
  photoUrl?: string | null
  creatorId: string
  createdAt: string
  updatedAt: string
  memberIds: string[]
  lastMessage?: {
    id: string
    senderId: string
    senderName: string
    text: string
    sentAt: string
    attachmentType?: 'IMAGE' | 'DOCUMENT' | null
    status?: 'SENT' | 'DELIVERED' | 'READ'
    deliveredTo?: Record<string, string>
    readBy?: Record<string, string>
  } | null
}

export interface ChatMember {
  chatId: string
  facultyId: string
  role: ChatMemberRole
  joinedAt: string
  lastReadMessageId?: string | null
  lastReadAt?: string | null
}

export interface StoredChatAttachment {
  id: string
  filename: string
  mimeType: string
  sizeBytes: number
  data: string
  uploadedBy: string
  createdAt: string
}

/* ───────────── leave and substitution ───────────── */

export type LeaveStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED'

/** One class of the leave-taking teacher that falls inside the leave dates (taken from the timetable when the leave is requested). */
export interface LeaveSlot {
  key: string                // date|section|startPeriod
  date: string               // YYYY-MM-DD
  day: string                // MON..
  startPeriod: number
  endPeriod: number
  sectionId: string
  subjectId: string
  blockType: BlockType
  labId?: string | null
}

export interface LeaveRequest {
  id: number
  facultyId: string
  fromDate: string
  toDate: string
  reason: string
  letter: string
  slots: LeaveSlot[]
  /** slot key -> teachers the requester says are free and ready to take that class */
  proposed: Record<string, string[]>
  status: LeaveStatus
  hodNote: string | null
  createdBy: string
  createdAt: string
  decidedAt: string | null
  /** the automatic substitution runs of this leave (at most one per leave day; see leave/autoSubstitute.ts) */
  autoRuns?: LeaveAutoRun[]
}

/** What the 10:00 automatic substitution did on one leave day (slot keys). */
export interface LeaveAutoRun {
  date: string
  at: string
  assigned: string[]
  nobody: string[]
  missed: string[]
}

/** A class taken by another teacher in place of the one on leave. */
export interface Substitution {
  id: number
  leaveId: number
  slotKey: string
  date: string
  day: string
  startPeriod: number
  endPeriod: number
  sectionId: string
  subjectId: string
  blockType: BlockType
  originalFacultyId: string
  substituteFacultyId: string
  assignedBy: string
  assignedAt: string
  /** chosen by the automatic substitution (not picked by hand) */
  auto?: boolean
}

/** A calendar reminder (like an event in Google Calendar). `audience: 'all'` is the HOD's notice for every teacher. */
export interface Reminder {
  id: number
  ownerId: string
  date: string            // YYYY-MM-DD
  time: string | null     // HH:MM, optional
  title: string
  note: string
  audience: 'me' | 'all'
  done: boolean
  createdAt: string
}

/**
 * Two subjects of the same semester that one teacher always takes together, set by the HOD in Settings → Syllabus
 * ("Subject A + B"). The pair is ONE unit for preferences, assignment, staffing, workload and exports; the timetable still
 * places the two subjects separately. `subjectIds[0]` is the primary ("A"): preferences are stored on it.
 */
export interface SubjectPair {
  id: string
  subjectIds: [string, string]
  createdAt: string
}

/**
 * Two LAB subjects of one semester run at the same time for the two halves of a section ("paired labs",
 * Settings → Syllabus). The section is split into Batch 1 and Batch 2; in the first block Batch 1 takes A and
 * Batch 2 takes B, in the second block they swap. Both labs must carry the same weekly lab load (normally 3 + 3),
 * each keeps its own teacher and room, and the two teachers are busy in both blocks.
 */
export interface LabPair {
  id: string
  subjectIds: [string, string]
  createdAt: string
}

/**
 * Elective basket (Settings → Syllabus): one elective slot such as "Professional Elective III" has 2–3 papers
 * (subjects). The semester's sections are split into groups; each group takes one paper per slot. The basket records
 * those group → paper choices so timetable generation follows them exactly and never schedules an unselected paper.
 */
export interface ElectiveBasketGroup {
  id: string
  name: string
  sectionIds: string[]
  /** canonical elective category -> the papers this group takes from that category (one per slot) */
  choices: Record<string, string[]>
}

export interface ElectiveBasket {
  semester: string
  groups: ElectiveBasketGroup[]
  updatedAt: string
}

/** A certification uploaded by a teacher for a specific semester (e.g. NPTEL, Coursera, Workshop). */
export interface FacultyCertificate {
  id: string
  facultyId: string
  semester: string // 'I' | 'II' | 'III' | 'IV' | 'V' | 'VI' | 'VII' | 'VIII'
  title: string    // short description, e.g. "NPTEL - MACHINE LEARNING"
  fileName: string
  mimeType: string
  fileSize: number
  fileData: string // data URL (PDF or image)
  uploadedAt: string
}

/** Mentee bands assigned to faculty mentors by semester (Settings -> Mentor Allocation) */
export interface MentorBand {
  id: string
  semester: string // 'I' | 'II' | 'III' | 'IV' | 'V' | 'VI' | 'VII' | 'VIII'
  startRoll: number
  endRoll: number
  label?: string
  facultyId: string | null
  facultyName?: string
  totalStudents: number
  academicYear?: string
  createdAt?: string
  updatedAt?: string
}

