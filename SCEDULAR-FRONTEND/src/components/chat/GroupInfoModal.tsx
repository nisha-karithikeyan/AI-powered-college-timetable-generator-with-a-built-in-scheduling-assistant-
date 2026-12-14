import { useState, useMemo } from 'react'
import {
  X,
  Users,
  UserPlus,
  LogOut,
  Check,
  Edit2,
  ShieldAlert,
  Trash2,
  Loader2,
  Search,
  Building2,
  Image as ImageIcon,
  Star,
  Bell,
  ChevronRight,
} from 'lucide-react'
import type { ChatConversationItem, ChatMemberProfile, ChatTeacher, ChatMessage } from '../../types'
import Avatar from '../Avatar'
import { isDeptGroup } from './ChatInbox'
import ChatMediaDocsModal from './ChatMediaDocsModal'

interface GroupInfoModalProps {
  isOpen: boolean
  onClose: () => void
  conversation: ChatConversationItem
  members: ChatMemberProfile[]
  messages?: ChatMessage[]
  currentFacultyId: string
  allTeachers: ChatTeacher[]
  onUpdateGroup: (chatId: string, data: { name?: string; description?: string }) => Promise<void>
  onAddMembers: (chatId: string, memberIds: string[]) => Promise<void>
  onRemoveMember: (chatId: string, facultyId: string) => Promise<void>
  onLeaveGroup: (chatId: string) => Promise<void>
  onSelectMessage?: (messageId: string) => void
}

export default function GroupInfoModal({
  isOpen,
  onClose,
  conversation,
  members,
  messages = [],
  currentFacultyId,
  allTeachers,
  onUpdateGroup,
  onAddMembers,
  onRemoveMember,
  onLeaveGroup,
  onSelectMessage,
}: GroupInfoModalProps) {
  const [isEditingName, setIsEditingName] = useState(false)
  const [editedName, setEditedName] = useState(conversation.name || '')
  const [isAddingMembers, setIsAddingMembers] = useState(false)
  const [selectedToAdd, setSelectedToAdd] = useState<string[]>([])
  const [addSearch, setAddSearch] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [isMediaModalOpen, setIsMediaModalOpen] = useState(false)
  const [initialMediaTab, setInitialMediaTab] = useState<'media' | 'docs' | 'links' | 'starred'>('media')
  const [isMuted, setIsMuted] = useState(false)

  // Extract media, docs, links, and starred items
  const mediaList = useMemo(() => {
    return messages.filter(m => {
      if (!m.attachment || m.deletedForEveryone) return false
      const att = m.attachment
      return (
        att.type === 'IMAGE' ||
        att.mimeType?.startsWith('image/') ||
        /\.(jpe?g|png|gif|webp|bmp|svg)$/i.test(att.name || att.url)
      )
    })
  }, [messages])

  const docsList = useMemo(() => {
    return messages.filter(m => {
      if (!m.attachment || m.deletedForEveryone) return false
      const att = m.attachment
      const isImg =
        att.type === 'IMAGE' ||
        att.mimeType?.startsWith('image/') ||
        /\.(jpe?g|png|gif|webp|bmp|svg)$/i.test(att.name || att.url)
      return !isImg
    })
  }, [messages])

  const linksCount = useMemo(() => {
    const urlRegex = /(https?:\/\/[^\s]+|www\.[^\s]+)/gi
    let count = 0
    messages.forEach(m => {
      if (m.text && !m.deletedForEveryone) {
        const matches = m.text.match(urlRegex)
        if (matches) count += matches.length
      }
    })
    return count
  }, [messages])

  const starredList = useMemo(() => {
    return messages.filter(m => m.starred && !m.deletedForEveryone)
  }, [messages])

  const totalMediaDocsCount = mediaList.length + docsList.length + linksCount

  // Current user's role in this group
  const currentUserRole = useMemo(() => {
    const me = members.find(m => m.id === currentFacultyId)
    return me?.role === 'ADMIN' || conversation.creatorId === currentFacultyId ? 'ADMIN' : 'MEMBER'
  }, [members, currentFacultyId, conversation.creatorId])

  const isAdmin = currentUserRole === 'ADMIN'

  // Teachers not in the group
  const nonMembers = useMemo(() => {
    const memberIdSet = new Set(members.map(m => m.id))
    const q = addSearch.trim().toLowerCase()
    return allTeachers.filter(t => !memberIdSet.has(t.id) && (!q || t.name.toLowerCase().includes(q)))
  }, [allTeachers, members, addSearch])

  if (!isOpen) return null

  const handleSaveName = async () => {
    const trimmed = editedName.trim()
    if (!trimmed) return
    setLoading(true)
    setError(null)
    try {
      await onUpdateGroup(conversation.id, { name: trimmed })
      setIsEditingName(false)
    } catch (err: any) {
      setError(err?.message || 'Failed to update group name')
    } finally {
      setLoading(false)
    }
  }

  const handleAddSubmit = async () => {
    if (selectedToAdd.length === 0) return
    setLoading(true)
    setError(null)
    try {
      await onAddMembers(conversation.id, selectedToAdd)
      setSelectedToAdd([])
      setIsAddingMembers(false)
    } catch (err: any) {
      setError(err?.message || 'Failed to add members')
    } finally {
      setLoading(false)
    }
  }

  const handleRemove = async (facultyId: string) => {
    if (!window.confirm('Remove this teacher from the group?')) return
    setLoading(true)
    setError(null)
    try {
      await onRemoveMember(conversation.id, facultyId)
    } catch (err: any) {
      setError(err?.message || 'Failed to remove member')
    } finally {
      setLoading(false)
    }
  }

  const handleLeave = async () => {
    if (!window.confirm('Are you sure you want to leave this group?')) return
    setLoading(true)
    setError(null)
    try {
      await onLeaveGroup(conversation.id)
      onClose()
    } catch (err: any) {
      setError(err?.message || 'Failed to leave group')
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
          <div className="flex items-center gap-2">
            <Users size={18} className="text-[#25d366]" />
            <h2 className="text-[17px] font-bold text-white" style={{ color: '#ffffff' }}>Group Details</h2>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-full text-white/80 hover:text-white hover:bg-white/10 transition"
            aria-label="Close"
          >
            <X size={18} />
          </button>
        </div>

        {/* Error notification */}
        {error && (
          <div className="mx-4 mt-3 px-3 py-2 rounded-xl bg-red-500/20 border border-red-500/40 text-red-200 text-xs">
            {error}
          </div>
        )}

        <div className="flex-1 overflow-y-auto glass-scrollarea p-5 space-y-5">
          {/* Group hero */}
          <div className="flex flex-col items-center text-center">
            {(() => {
              const isDept = isDeptGroup(conversation)
              return (
                <>
                  <div className={`w-16 h-16 rounded-2xl flex items-center justify-center text-white mb-3 shadow-lg ring-2 ${
                    isDept
                      ? 'bg-gradient-to-br from-blue-900/80 to-indigo-950 ring-blue-500/50 text-blue-300'
                      : 'bg-gradient-to-br from-[var(--ink-800)] to-[var(--ink-900)] ring-[color:var(--accent)]/50 text-[color:var(--accent)]'
                  }`}>
                    {isDept ? <Building2 size={32} className="text-blue-300" /> : <Users size={32} className="text-[color:var(--accent)]" />}
                  </div>

                  {/* Group Name editing */}
                  {isEditingName ? (
                    <div className="flex items-center gap-2 w-full max-w-xs">
                      <input
                        type="text"
                        value={editedName}
                        onChange={e => setEditedName(e.target.value)}
                        maxLength={80}
                        className="flex-1 px-3 py-1.5 rounded-xl bg-white/10 border border-white/20 text-white text-sm focus:outline-none focus:ring-2 focus:ring-[color:var(--accent)]"
                        autoFocus
                      />
                      <button
                        onClick={handleSaveName}
                        disabled={loading || !editedName.trim()}
                        className="p-2 rounded-xl bg-[color:var(--accent)] text-slate-900 hover:bg-[color:var(--accent-mid)] transition disabled:opacity-50"
                        aria-label="Save"
                      >
                        <Check size={16} />
                      </button>
                      <button
                        onClick={() => { setIsEditingName(false); setEditedName(conversation.name || '') }}
                        className="p-2 rounded-xl bg-white/10 text-white hover:bg-white/15 transition"
                        aria-label="Cancel"
                      >
                        <X size={16} />
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <h3 className="font-display font-700 text-lg text-white">
                        {conversation.name}
                      </h3>
                      {isAdmin && !isDept && (
                        <button
                          onClick={() => setIsEditingName(true)}
                          className="p-1 rounded-lg text-white/50 hover:text-white hover:bg-white/10 transition"
                          title="Edit group name"
                        >
                          <Edit2 size={14} />
                        </button>
                      )}
                    </div>
                  )}

                  {isDept && (
                    <span className="mt-1 px-2.5 py-0.5 rounded-full text-[11px] font-700 bg-blue-500/20 text-blue-300 border border-blue-500/30">
                      Official Department Group · All Faculty Auto-Enrolled
                    </span>
                  )}

                  <p className="text-xs text-white/50 mt-1">
                    {members.length} {members.length === 1 ? 'member' : 'members'}
                  </p>
                </>
              )
            })()}
          </div>

          {/* Media, links and docs Card (WhatsApp style with thumbnails) */}
          <div className="rounded-2xl bg-[#202c33] border border-white/5 overflow-hidden">
            <button
              type="button"
              onClick={() => {
                setInitialMediaTab('media')
                setIsMediaModalOpen(true)
              }}
              className="w-full p-3.5 flex items-center justify-between text-left hover:bg-[#2a3942] transition group"
            >
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-white/5 flex items-center justify-center text-[#8696a0] group-hover:text-[#00a884] transition shrink-0">
                  <ImageIcon size={18} />
                </div>
                <div>
                  <p className="text-[14px] font-bold text-white group-hover:text-[#00a884] transition">
                    Media, links and docs
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5 text-white/50 text-[13px] font-semibold">
                <span>{totalMediaDocsCount}</span>
                <ChevronRight size={16} className="text-[#8696a0]" />
              </div>
            </button>

            {/* Horizontal preview strip of recent media */}
            {mediaList.length > 0 && (
              <div className="px-3.5 pb-3.5 flex items-center gap-2 overflow-x-auto no-scrollbar">
                {mediaList.slice(0, 5).map(m => (
                  <div
                    key={m.id}
                    onClick={() => {
                      setInitialMediaTab('media')
                      setIsMediaModalOpen(true)
                    }}
                    className="w-16 h-16 sm:w-20 sm:h-20 rounded-xl overflow-hidden bg-black/40 shrink-0 cursor-pointer border border-white/10 hover:opacity-85 transition"
                  >
                    <img src={m.attachment!.url} alt={m.attachment!.name} className="w-full h-full object-cover" />
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Starred Messages Card */}
          <button
            type="button"
            onClick={() => {
              setInitialMediaTab('starred')
              setIsMediaModalOpen(true)
            }}
            className="w-full p-3.5 rounded-2xl bg-[#202c33] border border-white/5 flex items-center justify-between text-left hover:bg-[#2a3942] transition group"
          >
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-white/5 flex items-center justify-center text-amber-400 shrink-0">
                <Star size={18} className="fill-amber-400" />
              </div>
              <div>
                <p className="text-[14px] font-bold text-white group-hover:text-amber-400 transition">
                  Starred messages
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1.5 text-white/50 text-[13px] font-semibold">
              <span>{starredList.length}</span>
              <ChevronRight size={16} className="text-[#8696a0]" />
            </div>
          </button>

          {/* Notification settings Card */}
          <div className="p-3.5 rounded-2xl bg-[#202c33] border border-white/5 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-white/5 flex items-center justify-center text-[#53bdeb] shrink-0">
                <Bell size={18} />
              </div>
              <div>
                <p className="text-[14px] font-bold text-white">Notification settings</p>
                <p className="text-[11.5px] text-[#8696a0]">{isMuted ? 'Muted' : 'Sound & alerts enabled'}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsMuted(m => !m)}
              className={`px-3 py-1 rounded-full text-xs font-semibold transition active:scale-95 ${
                isMuted
                  ? 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                  : 'bg-[#00a884]/20 text-[#00a884] border border-[#00a884]/30'
              }`}
            >
              {isMuted ? 'Muted' : 'Active'}
            </button>
          </div>

          {/* Admin actions: Add members */}
          {isAdmin && (
            <div>
              {!isAddingMembers ? (
                <button
                  onClick={() => setIsAddingMembers(true)}
                  className="w-full flex items-center justify-center gap-2 py-2.5 rounded-2xl bg-white/10 hover:bg-white/15 text-white text-xs font-600 transition"
                >
                  <UserPlus size={16} className="text-[color:var(--accent)]" />
                  Add Members
                </button>
              ) : (
                <div className="p-3 rounded-2xl bg-white/5 border border-white/10 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-600 text-white">Add Teachers</span>
                    <button
                      onClick={() => { setIsAddingMembers(false); setSelectedToAdd([]) }}
                      className="text-xs text-white/50 hover:text-white"
                    >
                      Cancel
                    </button>
                  </div>

                  <div className="relative">
                    <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-white/40" />
                    <input
                      type="text"
                      value={addSearch}
                      onChange={e => setAddSearch(e.target.value)}
                      placeholder="Search..."
                      className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-white/8 border border-white/10 text-white placeholder-white/40 text-xs focus:outline-none"
                    />
                  </div>

                  <div className="max-h-36 overflow-y-auto glass-scrollarea space-y-1">
                    {nonMembers.length === 0 ? (
                      <p className="text-[11px] text-white/40 py-3 text-center">No more teachers to add</p>
                    ) : (
                      nonMembers.map(t => {
                        const sel = selectedToAdd.includes(t.id)
                        return (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() =>
                              setSelectedToAdd(prev =>
                                sel ? prev.filter(x => x !== t.id) : [...prev, t.id]
                              )
                            }
                            className={`w-full flex items-center gap-2.5 p-1.5 rounded-xl transition text-left text-xs ${
                              sel ? 'bg-white/15' : 'hover:bg-white/8'
                            }`}
                          >
                            <div
                              className={`w-4 h-4 rounded-md flex items-center justify-center shrink-0 border ${
                                sel
                                  ? 'bg-[color:var(--accent)] border-[color:var(--accent)] text-slate-900'
                                  : 'border-white/30 bg-white/5'
                              }`}
                            >
                              {sel && <Check size={11} strokeWidth={3} />}
                            </div>
                            <span className="text-white truncate flex-1">{t.name}</span>
                          </button>
                        )
                      })
                    )}
                  </div>

                  <button
                    onClick={handleAddSubmit}
                    disabled={loading || selectedToAdd.length === 0}
                    className="w-full py-2 rounded-xl bg-[color:var(--accent)] text-slate-900 text-xs font-700 transition disabled:opacity-50"
                  >
                    Add ({selectedToAdd.length})
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Members list */}
          <div>
            <h4 className="text-xs font-700 text-white/60 uppercase tracking-wider mb-2 px-1">
              Members
            </h4>
            <div className="space-y-1.5">
              {members.map(member => {
                const isMe = member.id === currentFacultyId
                const isMemberAdmin = member.role === 'ADMIN' || conversation.creatorId === member.id

                return (
                  <div
                    key={member.id}
                    className="flex items-center justify-between p-2.5 rounded-2xl bg-white/5 hover:bg-white/8 transition"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <Avatar
                        id={member.id}
                        name={member.name}
                        photoAt={member.photoAt ? String(member.photoAt) : null}
                        size={36}
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <p className="text-xs font-600 text-white truncate">
                            {member.name}
                          </p>
                          {isMe && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-white/15 text-white/80 font-600">
                              You
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-white/50 truncate">
                          {member.designation || 'Faculty'}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {isMemberAdmin && (
                        <span className="text-[10px] font-700 px-2 py-0.5 rounded-md bg-[color:var(--accent)]/20 text-[color:var(--accent-light)] border border-[color:var(--accent)]/30">
                          Admin
                        </span>
                      )}
                      {isAdmin && !isMe && !isDeptGroup(conversation) && (
                        <button
                          onClick={() => handleRemove(member.id)}
                          className="p-1.5 rounded-lg text-white/40 hover:text-red-400 hover:bg-red-500/10 transition"
                          title="Remove member"
                          aria-label="Remove member"
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>

          {/* Leave group button */}
          {!isDeptGroup(conversation) ? (
            <div className="pt-2">
              <button
                onClick={handleLeave}
                disabled={loading}
                className="w-full flex items-center justify-center gap-2 py-2.5 rounded-2xl bg-red-500/15 hover:bg-red-500/25 text-red-300 text-xs font-600 border border-red-500/30 transition active:scale-98"
              >
                <LogOut size={15} />
                Leave Group
              </button>
            </div>
          ) : (
            <p className="text-center text-[11px] text-white/40 pt-2">
              All department faculty are automatically enrolled in this group.
            </p>
          )}
        </div>
      </div>

      {/* Media, Links & Docs Full Gallery Modal */}
      <ChatMediaDocsModal
        isOpen={isMediaModalOpen}
        onClose={() => setIsMediaModalOpen(false)}
        chatTitle={conversation.name || 'Group Chat'}
        messages={messages}
        initialTab={initialMediaTab}
        onSelectMessage={msgId => {
          setIsMediaModalOpen(false)
          onClose()
          onSelectMessage?.(msgId)
        }}
      />
    </div>
  )
}
