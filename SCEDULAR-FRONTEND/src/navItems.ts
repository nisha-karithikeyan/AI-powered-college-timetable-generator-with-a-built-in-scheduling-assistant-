import type { Page, UserRole } from './types'
import type { LucideIcon } from 'lucide-react'
import {
  BarChart3,
  BookOpen,
  CalendarDays,
  CalendarOff,
  CheckSquare,
  Database,
  FlaskConical,
  House,
  Info,
  MessageSquare,
  Sparkles,
  Settings,
  Users,
  UserCheck,
} from 'lucide-react'

export interface NavItem {
  label: string
  shortLabel: string
  page: Page
  icon: LucideIcon
  role?: UserRole
}

export const facultyNavItems: NavItem[] = [
  { label: 'Dashboard', shortLabel: 'Home', page: 'dashboard', icon: House },
  { label: 'Chat', shortLabel: 'Chat', page: 'chat', icon: MessageSquare },
  { label: 'Timetable', shortLabel: 'TT', page: 'view-timetable', icon: CalendarDays },
  { label: 'Leave', shortLabel: 'Leave', page: 'leave', icon: CalendarOff },
  { label: 'My Subjects', shortLabel: 'Subjects', page: 'faculty-allocation', icon: BookOpen },
  { label: 'My Profile', shortLabel: 'Profile', page: 'profile', icon: UserCheck },
  { label: 'About', shortLabel: 'About', page: 'about', icon: Info },
]

export const hodNavItems: NavItem[] = [
  { label: 'Dashboard', shortLabel: 'Home', page: 'dashboard', icon: House },
  { label: 'Generate Timetable', shortLabel: 'Generate', page: 'generate', icon: Sparkles },
  { label: 'View Timetable', shortLabel: 'TT', page: 'view-timetable', icon: CalendarDays },
  { label: 'Assign Teachers', shortLabel: 'Assign', page: 'hod-allocation-review', icon: CheckSquare },
  { label: 'Settings', shortLabel: 'Settings', page: 'settings', icon: Settings },
  { label: 'Teachers', shortLabel: 'Teachers', page: 'faculty', icon: Users },
  { label: 'Reports', shortLabel: 'Reports', page: 'reports', icon: BarChart3 },
  { label: 'Chat', shortLabel: 'Chats', page: 'chat', icon: MessageSquare },
  { label: 'Leave', shortLabel: 'Leave', page: 'leave', icon: CalendarOff },
  { label: 'My Profile', shortLabel: 'Profile', page: 'profile', icon: UserCheck },
  { label: 'About', shortLabel: 'About', page: 'about', icon: Info },
]

export const navItems: NavItem[] = hodNavItems
