export type Page =
  | 'login'
  | 'dashboard'
  | 'profile'
  | 'faculty-allocation'
  | 'hod-allocation-review'
  | 'hod-faculty-management'
  | 'faculty'
  | 'subjects'
  | 'data-hub'
  | 'lab-management'
  | 'upload-curriculum'
  | 'upload-workload'
  | 'constraints'
  | 'generate'
  | 'timetable-result'
  | 'view-timetable'
  | 'edit-timetable'
  | 'reports'
  | 'leave'
  | 'chat'
  | 'settings'
  | 'mail'
  | 'about'

export interface ChatTeacher {
  id: string
  name: string
  designation: string
  department: string
  school: string
  role: 'HOD' | 'FACULTY'
  photoAt: number | null
  email?: string | null
  phone?: string | null
  isOnline?: boolean
  lastSeenAt?: string | null
}

export interface ChatAttachment {
  id: string
  url: string
  name: string
  type: 'IMAGE' | 'DOCUMENT' | 'AUDIO'
  sizeBytes: number
  mimeType: string
  publicId?: string
  isExpired?: boolean
}

export interface ChatMessage {
  id: string
  chatId: string
  senderId: string
  senderName: string
  text: string
  sentAt: string
  status?: 'SENT' | 'DELIVERED' | 'READ'
  attachment?: ChatAttachment | null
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
  pinned?: boolean
  starred?: boolean
  deliveredTo?: Record<string, string>
  readBy?: Record<string, string>
}

export interface ChatMemberProfile {
  id: string
  name: string
  designation: string
  department: string
  school: string
  role: 'ADMIN' | 'MEMBER'
  joinedAt: string
  photoAt: number | null
  email?: string | null
  phone?: string | null
  isOnline?: boolean
  lastSeenAt?: string | null
}

export interface ChatConversationItem {
  id: string
  type: 'DIRECT' | 'GROUP'
  name: string | null
  description: string | null
  photoUrl: string | null
  creatorId: string
  createdAt: string
  updatedAt: string
  memberIds: string[]
  memberCount: number
  lastMessage?: {
    id: string
    senderId: string
    senderName: string
    text: string
    sentAt: string
    attachmentType?: 'IMAGE' | 'DOCUMENT' | 'AUDIO' | null
    status?: 'SENT' | 'DELIVERED' | 'READ'
    deliveredTo?: Record<string, string>
    readBy?: Record<string, string>
  } | null
  unreadCount: number
  otherMember?: ChatTeacher | null
  pinned?: boolean
}

export interface ChatNotice {
  id: string
  authorId: string
  authorName: string
  authorDesignation: string
  content: string
  createdAt: string
  expiresAt: string
  photoAt: number | null
  important?: boolean
}

export type UserRole = 'FACULTY' | 'HOD'

export interface UserContext {
  role: UserRole
  facultyId: string
  name: string
  designation: string
  department: string
  previousExperience: number
  currentExperience: number
  actualTotalExperience: number
  allocationExperience: number
}

export type PreferenceStatus = 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'CHANGES_REQUESTED'

export interface FacultySubjectPreference {
  id: number
  facultyId: string
  subjectId: string
  academicYear: string
  semester: string
  preferenceRank: number
  requestedSections: number
  labConfirmed: boolean
  status: PreferenceStatus
  submittedAt?: string
  reviewedAt?: string
  reviewedBy?: string
  hodComment?: string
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
  requiredPeriodsWeekly: number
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

export interface Section {
  id: string
  name: string
  year: string | null
  semester: string | null
  department?: string
  studentCount?: number | null
  active?: boolean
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
}

export interface Subject {
  id: string
  code: string
  name: string
  deliveryType: 'THEORY' | 'INTEGRATED' | 'LAB' | 'PROJECT'
  category: string
  credits?: number
  year?: string
  semester?: string
  theoryPeriods?: number
  labPeriods?: number
  vertical?: string | null
}

export interface SemesterReadiness {
  year: string
  semester: string
  academicYear?: string
  isOdd?: boolean
  curriculumReady: boolean
  sectionsReady: boolean
  facultyReady: boolean
  weightageReady: boolean
  labsReady: boolean
  configReady: boolean
  allocationReady: boolean
  canGenerate: boolean
  missingItems: string[]
  /** non-blocking advice: zero-slack teachers/sections, or Library that will not fit */
  warnings?: string[]
  sectionCount?: number
  subjectCount?: number
  timetableReady: boolean
}

export type YearReadiness = SemesterReadiness

export interface MentorBand {
  id: string
  semester: string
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


