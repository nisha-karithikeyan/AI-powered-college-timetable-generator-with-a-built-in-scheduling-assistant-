import { useState, useMemo } from 'react'
import {
  ArrowLeft,
  Search,
  Users,
  UserPlus,
  Building2,
  Check,
  ArrowRight,
  Loader2,
  X,
} from 'lucide-react'
import type { ChatTeacher } from '../../types'
import Avatar from '../Avatar'

interface WhatsAppNewChatPanelProps {
  teachers: ChatTeacher[]
  currentFacultyId: string
  currentUserName: string
  onBack: () => void
  onStartDirect: (facultyId: string) => Promise<void>
  onCreateGroup: (name: string, memberIds: string[]) => Promise<void>
}

export default function WhatsAppNewChatPanel({
  teachers,
  currentFacultyId,
  currentUserName,
  onBack,
  onStartDirect,
  onCreateGroup,
}: WhatsAppNewChatPanelProps) {
  const [view, setView] = useState<'list' | 'create-group-select' | 'create-group-name'>('list')
  const [search, setSearch] = useState('')
  const [selectedTeacherIds, setSelectedTeacherIds] = useState<string[]>([])
  const [groupName, setGroupName] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Teachers except current user
  const otherTeachers = useMemo(() => {
    return teachers.filter(t => t.id !== currentFacultyId)
  }, [teachers, currentFacultyId])

  const filteredTeachers = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return otherTeachers
    return otherTeachers.filter(
      t =>
        t.name.toLowerCase().includes(q) ||
        (t.designation && t.designation.toLowerCase().includes(q)) ||
        (t.department && t.department.toLowerCase().includes(q))
    )
  }, [otherTeachers, search])

  // Selected teachers objects
  const selectedTeachers = useMemo(() => {
    return otherTeachers.filter(t => selectedTeacherIds.includes(t.id))
  }, [otherTeachers, selectedTeacherIds])

  const handleStartDirectChat = async (teacherId: string) => {
    setLoading(true)
    setError(null)
    try {
      await onStartDirect(teacherId)
      onBack()
    } catch (err: any) {
      setError(err?.message || 'Failed to start chat')
    } finally {
      setLoading(false)
    }
  }

  const handleToggleMember = (teacherId: string) => {
    setSelectedTeacherIds(prev =>
      prev.includes(teacherId) ? prev.filter(id => id !== teacherId) : [...prev, teacherId]
    )
  }

  const handleCreateGroupFinal = async (e: React.FormEvent) => {
    e.preventDefault()
    const name = groupName.trim()
    if (!name) {
      setError('Please provide a group name')
      return
    }
    if (selectedTeacherIds.length === 0) {
      setError('Select at least one member')
      return
    }

    setLoading(true)
    setError(null)
    try {
      await onCreateGroup(name, selectedTeacherIds)
      onBack()
    } catch (err: any) {
      setError(err?.message || 'Failed to create group')
    } finally {
      setLoading(false)
    }
  }

  // ==========================================
  // VIEW 1: Standard WhatsApp "New chat" list
  // ==========================================
  if (view === 'list') {
    return (
      <div className="flex flex-col h-full w-full bg-[#111b21] text-[#e9edef] animate-fadeIn">
        {/* WhatsApp Green/Dark Header */}
        <div className="h-[60px] px-4 flex items-center gap-6 bg-[#1f2c34] shrink-0 border-b border-[#222e35]">
          <button
            onClick={onBack}
            className="p-1 -ml-1 text-[#aebac1] hover:text-[#e9edef] transition rounded-full hover:bg-white/10 active:scale-95"
            title="Back"
            aria-label="Back to chat list"
          >
            <ArrowLeft size={21} />
          </button>
          <h2 className="text-[17px] font-semibold text-[#e9edef] tracking-tight">New chat</h2>
        </div>

        {/* Search input with WhatsApp green focus */}
        <div className="p-2 border-b border-[#222e35] bg-[#111b21]">
          <div className="relative">
            <Search
              size={18}
              className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#8696a0]"
            />
            <input
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search name, number or @username"
              className="w-full pl-10 pr-4 py-1.5 rounded-lg bg-[#202c33] border border-transparent text-[#e9edef] placeholder-[#8696a0] text-[14px] focus:outline-none focus:border-[#00a884] transition"
            />
          </div>
        </div>

        {error && (
          <div className="mx-3 my-2 p-2.5 rounded-lg bg-red-950/40 border border-red-500/40 text-red-200 text-xs">
            {error}
          </div>
        )}

        {/* Content Scroll area */}
        <div className="flex-1 overflow-y-auto glass-scrollarea divide-y divide-[#222e35]/30">
          {!search && (
            <div className="py-1">
              {/* Quick Action 1: New group */}
              <button
                type="button"
                onClick={() => setView('create-group-select')}
                className="w-full flex items-center gap-4 px-4 py-3 hover:bg-[#202c33] transition text-left group"
              >
                <div className="w-11 h-11 rounded-full bg-[#00a884] text-[#111b21] flex items-center justify-center shrink-0 shadow-sm">
                  <Users size={22} strokeWidth={2.2} />
                </div>
                <span className="text-[15.5px] font-medium text-[#e9edef] group-hover:text-white">
                  New group
                </span>
              </button>

              {/* Quick Action 2: New contact */}
              <button
                type="button"
                onClick={() => {
                  const input = document.querySelector<HTMLInputElement>(
                    'input[placeholder="Search name, number or @username"]'
                  )
                  input?.focus()
                }}
                className="w-full flex items-center gap-4 px-4 py-3 hover:bg-[#202c33] transition text-left group"
              >
                <div className="w-11 h-11 rounded-full bg-[#00a884] text-[#111b21] flex items-center justify-center shrink-0 shadow-sm">
                  <UserPlus size={21} strokeWidth={2.2} />
                </div>
                <span className="text-[15.5px] font-medium text-[#e9edef] group-hover:text-white">
                  New contact
                </span>
              </button>

              {/* Quick Action 3: New community */}
              <button
                type="button"
                onClick={() => setView('create-group-select')}
                className="w-full flex items-center gap-4 px-4 py-3 hover:bg-[#202c33] transition text-left group"
              >
                <div className="w-11 h-11 rounded-full bg-[#00a884] text-[#111b21] flex items-center justify-center shrink-0 shadow-sm">
                  <Building2 size={21} strokeWidth={2.2} />
                </div>
                <span className="text-[15.5px] font-medium text-[#e9edef] group-hover:text-white">
                  New community
                </span>
              </button>

              {/* Message Yourself Row */}
              <button
                type="button"
                onClick={() => handleStartDirectChat(currentFacultyId)}
                className="w-full flex items-center gap-4 px-4 py-3 hover:bg-[#202c33] transition text-left border-t border-[#222e35]/60 mt-1"
              >
                <Avatar id={currentFacultyId} name={currentUserName} size={44} />
                <div className="min-w-0 flex-1">
                  <p className="text-[15px] font-bold text-white truncate">
                    {currentUserName} (You)
                  </p>
                  <p className="text-[13px] text-white/80 truncate mt-0.5">Message yourself</p>
                </div>
              </button>
            </div>
          )}

          {/* Alphabetical / Section Header */}
          <div className="px-5 py-2.5 bg-[#111b21] text-[13px] font-bold text-[#25d366] uppercase tracking-wider">
            {search ? 'Search Results' : '# Contacts on SCEDULAR'}
          </div>

          {/* Teachers list */}
          <div className="pb-8">
            {loading ? (
              <div className="flex flex-col items-center justify-center py-16 gap-3 text-white/80">
                <Loader2 size={28} className="animate-spin text-[#00a884]" />
                <span className="text-xs">Starting chat...</span>
              </div>
            ) : filteredTeachers.length === 0 ? (
              <div className="py-12 text-center text-white/80 text-sm">
                No faculty members found
              </div>
            ) : (
              filteredTeachers.map(teacher => (
                <button
                  key={teacher.id}
                  onClick={() => handleStartDirectChat(teacher.id)}
                  className="w-full flex items-center gap-3.5 px-4 py-2.5 hover:bg-[#202c33] transition text-left group"
                >
                  <div className="relative shrink-0">
                    <Avatar
                      id={teacher.id}
                      name={teacher.name}
                      photoAt={teacher.photoAt ? String(teacher.photoAt) : null}
                      size={44}
                    />
                    {teacher.isOnline && (
                      <span className="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full ring-2 bg-[#00a884] ring-[#111b21]" title="Online" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1 border-b border-[#222e35]/40 pb-2">
                    <p className="text-[15px] font-semibold text-white truncate">
                      {teacher.name}
                    </p>
                    <p className="text-[13px] text-white/80 truncate mt-0.5 flex items-center gap-1.5">
                      {teacher.isOnline ? (
                        <span className="text-[#00a884] font-medium">Online</span>
                      ) : (
                        teacher.designation || 'Faculty'
                      )}
                    </p>
                  </div>
                </button>
              ))
            )}
          </div>
        </div>
      </div>
    )
  }

  // ==========================================
  // VIEW 2: Select Members for New Group
  // ==========================================
  if (view === 'create-group-select') {
    return (
      <div className="flex flex-col h-full w-full bg-[#111b21] text-[#e9edef] animate-fadeIn relative">
        {/* Header */}
        <div className="h-[60px] px-4 flex items-center gap-6 bg-[#1f2c34] shrink-0 border-b border-[#222e35]">
          <button
            onClick={() => setView('list')}
            className="p-1 -ml-1 text-[#aebac1] hover:text-[#e9edef] transition rounded-full hover:bg-white/10 active:scale-95"
            title="Back"
          >
            <ArrowLeft size={21} />
          </button>
          <div>
            <h2 className="text-[17px] font-semibold text-[#e9edef] tracking-tight">
              Add group members
            </h2>
            <p className="text-[12px] text-[#8696a0]">
              {selectedTeacherIds.length} of {otherTeachers.length} selected
            </p>
          </div>
        </div>

        {/* Selected chips row */}
        {selectedTeachers.length > 0 && (
          <div className="px-4 py-2.5 bg-[#111b21] border-b border-[#222e35] flex items-center gap-2 overflow-x-auto no-scrollbar">
            {selectedTeachers.map(t => (
              <div
                key={t.id}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#202c33] border border-white/10 text-xs text-[#e9edef] shrink-0"
              >
                <Avatar id={t.id} name={t.name} photoAt={t.photoAt ? String(t.photoAt) : null} size={20} />
                <span className="truncate max-w-[90px]">{t.name.split(' ')[0]}</span>
                <button
                  type="button"
                  onClick={() => handleToggleMember(t.id)}
                  className="p-0.5 rounded-full hover:bg-white/20 text-[#8696a0] hover:text-white"
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Search */}
        <div className="p-2 border-b border-[#222e35] bg-[#111b21]">
          <div className="relative">
            <Search size={18} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#8696a0]" />
            <input
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search faculty..."
              className="w-full pl-10 pr-4 py-1.5 rounded-lg bg-[#202c33] border border-transparent text-[#e9edef] placeholder-[#8696a0] text-[14px] focus:outline-none focus:border-[#00a884] transition"
            />
          </div>
        </div>

        {/* Member checklist */}
        <div className="flex-1 overflow-y-auto glass-scrollarea divide-y divide-[#222e35]/30 pb-20">
          {filteredTeachers.map(teacher => {
            const isSelected = selectedTeacherIds.includes(teacher.id)
            return (
              <button
                type="button"
                key={teacher.id}
                onClick={() => handleToggleMember(teacher.id)}
                className="w-full flex items-center gap-3.5 px-4 py-2.5 hover:bg-[#202c33] transition text-left"
              >
                <Avatar
                  id={teacher.id}
                  name={teacher.name}
                  photoAt={teacher.photoAt ? String(teacher.photoAt) : null}
                  size={44}
                />
                <div className="min-w-0 flex-1">
                  <p className="text-[15px] font-medium text-[#e9edef] truncate">{teacher.name}</p>
                  <p className="text-[13px] text-[#8696a0] truncate mt-0.5">
                    {teacher.designation || 'Faculty'}
                  </p>
                </div>
                <div
                  className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 border transition ${
                    isSelected
                      ? 'bg-[#00a884] border-[#00a884] text-[#111b21]'
                      : 'border-[#8696a0]/50 bg-transparent'
                  }`}
                >
                  {isSelected && <Check size={14} strokeWidth={3} />}
                </div>
              </button>
            )
          })}
        </div>

        {/* Floating Green Arrow to proceed to group name */}
        {selectedTeacherIds.length > 0 && (
          <div className="absolute bottom-6 right-6 z-20">
            <button
              type="button"
              onClick={() => setView('create-group-name')}
              className="w-14 h-14 rounded-full bg-[#00a884] text-[#111b21] flex items-center justify-center shadow-2xl hover:bg-[#029070] transition active:scale-95 animate-zoomIn"
              title="Next: Set Group Subject"
              aria-label="Next step"
            >
              <ArrowRight size={24} strokeWidth={2.5} />
            </button>
          </div>
        )}
      </div>
    )
  }

  // ==========================================
  // VIEW 3: Group Name & Confirmation
  // ==========================================
  return (
    <form
      onSubmit={handleCreateGroupFinal}
      className="flex flex-col h-full w-full bg-[#111b21] text-[#e9edef] animate-fadeIn"
    >
      <div className="h-[60px] px-4 flex items-center gap-6 bg-[#1f2c34] shrink-0 border-b border-[#222e35]">
        <button
          type="button"
          onClick={() => setView('create-group-select')}
          className="p-1 -ml-1 text-[#aebac1] hover:text-[#e9edef] transition rounded-full hover:bg-white/10 active:scale-95"
          title="Back"
        >
          <ArrowLeft size={21} />
        </button>
        <h2 className="text-[17px] font-semibold text-[#e9edef] tracking-tight">New group</h2>
      </div>

      <div className="p-6 flex-1 flex flex-col">
        {error && (
          <div className="mb-4 p-3 rounded-lg bg-red-950/40 border border-red-500/40 text-red-200 text-xs">
            {error}
          </div>
        )}

        <div className="flex items-center gap-4 mb-6">
          <div className="w-14 h-14 rounded-full bg-[#202c33] text-[#8696a0] flex items-center justify-center shrink-0 border border-white/10">
            <Users size={28} />
          </div>
          <div className="flex-1">
            <input
              type="text"
              autoFocus
              value={groupName}
              onChange={e => setGroupName(e.target.value)}
              placeholder="Group subject..."
              maxLength={60}
              className="w-full pb-1 bg-transparent border-b-2 border-[#00a884] text-[16px] text-[#e9edef] placeholder-[#8696a0] focus:outline-none"
            />
            <p className="text-[11px] text-[#8696a0] text-right mt-1">
              {60 - groupName.length}
            </p>
          </div>
        </div>

        <div className="text-xs text-[#8696a0] uppercase font-semibold tracking-wider mb-2">
          Group Members ({selectedTeachers.length})
        </div>

        <div className="flex-1 overflow-y-auto glass-scrollarea divide-y divide-[#222e35]/30">
          {selectedTeachers.map(t => (
            <div key={t.id} className="flex items-center gap-3 py-2.5">
              <Avatar id={t.id} name={t.name} photoAt={t.photoAt ? String(t.photoAt) : null} size={36} />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-[#e9edef] truncate">{t.name}</p>
                <p className="text-xs text-[#8696a0] truncate">{t.designation || 'Faculty'}</p>
              </div>
            </div>
          ))}
        </div>

        <div className="pt-4 flex justify-end">
          <button
            type="submit"
            disabled={loading || !groupName.trim() || selectedTeacherIds.length === 0}
            className="w-14 h-14 rounded-full bg-[#00a884] text-[#111b21] flex items-center justify-center shadow-2xl hover:bg-[#029070] transition active:scale-95 disabled:opacity-40"
            title="Create Group"
          >
            {loading ? <Loader2 size={24} className="animate-spin" /> : <Check size={26} strokeWidth={3} />}
          </button>
        </div>
      </div>
    </form>
  )
}
