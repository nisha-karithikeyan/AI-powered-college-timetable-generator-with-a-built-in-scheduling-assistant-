import { useState, useMemo } from 'react'
import { X, Search, Users, User, Check, Loader2 } from 'lucide-react'
import type { ChatTeacher } from '../../types'
import Avatar from '../Avatar'

interface NewChatModalProps {
  isOpen: boolean
  onClose: () => void
  teachers: ChatTeacher[]
  currentFacultyId: string
  onStartDirect: (facultyId: string) => Promise<void>
  onCreateGroup: (name: string, memberIds: string[]) => Promise<void>
}

export default function NewChatModal({
  isOpen,
  onClose,
  teachers,
  currentFacultyId,
  onStartDirect,
  onCreateGroup,
}: NewChatModalProps) {
  const [tab, setTab] = useState<'direct' | 'group'>('direct')
  const [search, setSearch] = useState('')
  const [groupName, setGroupName] = useState('')
  const [selectedTeachers, setSelectedTeachers] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Filter out current user from available list
  const availableTeachers = useMemo(() => {
    return teachers.filter(t => t.id !== currentFacultyId)
  }, [teachers, currentFacultyId])

  const filteredTeachers = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return availableTeachers
    return availableTeachers.filter(
      t =>
        t.name.toLowerCase().includes(q) ||
        (t.designation && t.designation.toLowerCase().includes(q)) ||
        (t.department && t.department.toLowerCase().includes(q))
    )
  }, [availableTeachers, search])

  if (!isOpen) return null

  const handleSelectDirect = async (teacherId: string) => {
    setLoading(true)
    setError(null)
    try {
      await onStartDirect(teacherId)
      onClose()
    } catch (err: any) {
      setError(err?.message || 'Failed to start chat')
    } finally {
      setLoading(false)
    }
  }

  const handleToggleMember = (id: string) => {
    setSelectedTeachers(prev =>
      prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
    )
  }

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault()
    const name = groupName.trim()
    if (!name) {
      setError('Please enter a group name')
      return
    }
    if (selectedTeachers.length === 0) {
      setError('Please select at least one teacher')
      return
    }

    setLoading(true)
    setError(null)
    try {
      await onCreateGroup(name, selectedTeachers)
      onClose()
      setGroupName('')
      setSelectedTeachers([])
    } catch (err: any) {
      setError(err?.message || 'Failed to create group')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div
      className="scedular-chat fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 animate-fadeIn"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl overflow-hidden shadow-2xl border border-[#222e35] bg-[#111b21] text-white flex flex-col max-h-[85vh]"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#222e35] bg-[#202c33] flex items-center justify-between">
          <h2 className="text-[17px] font-bold text-white" style={{ color: '#ffffff' }}>New Chat</h2>
          <button
            onClick={onClose}
            className="p-1.5 rounded-full text-white/80 hover:text-white hover:bg-white/10 transition"
            aria-label="Close"
          >
            <X size={18} />
          </button>
        </div>

        {/* Tab switcher */}
        <div className="grid grid-cols-2 p-2 border-b border-white/10 gap-1 bg-black/20">
          <button
            type="button"
            onClick={() => { setTab('direct'); setError(null) }}
            className={`flex items-center justify-center gap-2 py-2 rounded-xl text-xs font-700 transition ${
              tab === 'direct'
                ? 'bg-white/20 text-white shadow-sm ring-1 ring-white/20'
                : 'text-white/60 hover:text-white hover:bg-white/5'
            }`}
          >
            <User size={15} />
            Direct Chat
          </button>
          <button
            type="button"
            onClick={() => { setTab('group'); setError(null) }}
            className={`flex items-center justify-center gap-2 py-2 rounded-xl text-xs font-700 transition ${
              tab === 'group'
                ? 'bg-white/20 text-white shadow-sm ring-1 ring-white/20'
                : 'text-white/60 hover:text-white hover:bg-white/5'
            }`}
          >
            <Users size={15} />
            New Group
          </button>
        </div>

        {/* Error notification */}
        {error && (
          <div className="mx-4 mt-3 px-3 py-2 rounded-xl bg-red-500/20 border border-red-500/40 text-red-200 text-xs">
            {error}
          </div>
        )}

        {/* Direct chat mode */}
        {tab === 'direct' && (
          <div className="flex flex-col flex-1 min-h-0 p-4">
            {/* Search */}
            <div className="relative mb-3">
              <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-white/40" />
              <input
                type="text"
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Search teachers..."
                className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-white/8 border border-white/10 text-white placeholder-white/40 text-sm focus:outline-none focus:ring-2 focus:ring-[color:var(--accent)]/50 focus:border-transparent"
              />
            </div>

            {/* Teachers list */}
            <div className="flex-1 overflow-y-auto glass-scrollarea space-y-1.5 pr-1 min-h-[220px]">
              {loading ? (
                <div className="flex flex-col items-center justify-center py-12 text-white/50 gap-2">
                  <Loader2 size={24} className="animate-spin text-[color:var(--accent)]" />
                  <span className="text-xs">Starting chat...</span>
                </div>
              ) : filteredTeachers.length === 0 ? (
                <div className="text-center py-12 text-white/40 text-xs">
                  No teachers found
                </div>
              ) : (
                filteredTeachers.map(teacher => (
                  <button
                    key={teacher.id}
                    onClick={() => handleSelectDirect(teacher.id)}
                    className="w-full flex items-center gap-3 p-2.5 rounded-2xl hover:bg-white/10 transition text-left group"
                  >
                    <Avatar
                      id={teacher.id}
                      name={teacher.name}
                      photoAt={teacher.photoAt ? String(teacher.photoAt) : null}
                      size={40}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-600 text-white truncate group-hover:text-[color:var(--accent-light)] transition">
                        {teacher.name}
                      </p>
                      <p className="text-xs text-white/50 truncate">
                        {teacher.designation || 'Faculty'}
                      </p>
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>
        )}

        {/* Group chat mode */}
        {tab === 'group' && (
          <form onSubmit={handleCreateGroup} className="flex flex-col flex-1 min-h-0 p-4">
            {/* Group Name input */}
            <div className="mb-3">
              <input
                type="text"
                value={groupName}
                onChange={e => setGroupName(e.target.value)}
                placeholder="Group Subject / Name..."
                maxLength={80}
                required
                className="w-full px-4 py-2.5 rounded-xl bg-white/8 border border-white/10 text-white placeholder-white/40 text-sm focus:outline-none focus:ring-2 focus:ring-[color:var(--accent)]/50 focus:border-transparent font-500"
              />
            </div>

            {/* Member search */}
            <div className="relative mb-2">
              <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-white/40" />
              <input
                type="text"
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Filter teachers..."
                className="w-full pl-9 pr-4 py-2 rounded-xl bg-white/8 border border-white/10 text-white placeholder-white/40 text-xs focus:outline-none focus:ring-1 focus:ring-[color:var(--accent)]/50"
              />
            </div>

            {/* Selected pill summary */}
            <div className="flex items-center justify-between text-xs text-white/60 mb-2 px-1">
              <span>Select members</span>
              <span className="font-600 text-[color:var(--accent)]">
                {selectedTeachers.length} selected
              </span>
            </div>

            {/* Teachers checklist */}
            <div className="flex-1 overflow-y-auto glass-scrollarea space-y-1 pr-1 min-h-[160px] max-h-[220px]">
              {filteredTeachers.map(teacher => {
                const isSelected = selectedTeachers.includes(teacher.id)
                return (
                  <button
                    type="button"
                    key={teacher.id}
                    onClick={() => handleToggleMember(teacher.id)}
                    className={`w-full flex items-center gap-3 p-2 rounded-xl transition text-left ${
                      isSelected ? 'bg-white/15' : 'hover:bg-white/8'
                    }`}
                  >
                    <div
                      className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 border transition ${
                        isSelected
                          ? 'bg-[color:var(--accent)] border-[color:var(--accent)] text-slate-900'
                          : 'border-white/30 bg-white/5'
                      }`}
                    >
                      {isSelected && <Check size={13} strokeWidth={3} />}
                    </div>
                    <Avatar
                      id={teacher.id}
                      name={teacher.name}
                      photoAt={teacher.photoAt ? String(teacher.photoAt) : null}
                      size={32}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-600 text-white truncate">{teacher.name}</p>
                      <p className="text-[11px] text-white/50 truncate">
                        {teacher.designation || 'Faculty'}
                      </p>
                    </div>
                  </button>
                )
              })}
            </div>

            {/* Submit */}
            <div className="mt-4 pt-3 border-t border-white/10 flex justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl text-xs font-600 text-white/70 hover:bg-white/10 transition"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={loading || !groupName.trim() || selectedTeachers.length === 0}
                className="px-5 py-2 rounded-xl bg-[color:var(--accent)] hover:bg-[color:var(--accent-mid)] text-slate-900 text-xs font-700 transition disabled:opacity-50 disabled:pointer-events-none flex items-center gap-1.5 shadow-md"
              >
                {loading ? <Loader2 size={14} className="animate-spin" /> : <Users size={14} />}
                Create Group
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
