import { useState, useMemo } from 'react'
import {
  X,
  Search,
  Users,
  Send,
  CornerUpRight,
  Check,
  FileText,
  FileSpreadsheet,
  FileArchive,
  File,
  CheckCheck,
  Loader2,
  GraduationCap,
} from 'lucide-react'
import type { ChatConversationItem, ChatMessage } from '../../types'
import { api } from '../../api'
import Avatar from '../Avatar'
import { isMentorGroup } from './ChatInbox'

interface ChatForwardModalProps {
  isOpen: boolean
  onClose: () => void
  message: ChatMessage | null
  conversations: ChatConversationItem[]
  currentChatId?: string
  onForwardComplete: (targetChatIds: string[], optionalNote?: string) => Promise<void>
}

function getFileBadge(filename: string, mimeType?: string) {
  const ext = filename.split('.').pop()?.toLowerCase() || ''
  if (['pdf'].includes(ext) || mimeType === 'application/pdf') {
    return { label: 'PDF', color: 'bg-red-500/20 text-red-400', icon: FileText }
  }
  if (['doc', 'docx'].includes(ext) || mimeType?.includes('word')) {
    return { label: 'DOC', color: 'bg-blue-500/20 text-blue-400', icon: FileText }
  }
  if (['xls', 'xlsx', 'csv'].includes(ext) || mimeType?.includes('sheet') || mimeType?.includes('csv')) {
    return { label: 'XLS', color: 'bg-emerald-500/20 text-emerald-400', icon: FileSpreadsheet }
  }
  return { label: ext.toUpperCase() || 'FILE', color: 'bg-white/10 text-white/80', icon: File }
}

export default function ChatForwardModal({
  isOpen,
  onClose,
  message,
  conversations,
  currentChatId,
  onForwardComplete,
}: ChatForwardModalProps) {
  const [selectedChatIds, setSelectedChatIds] = useState<string[]>([])
  const [searchQuery, setSearchQuery] = useState('')
  const [filterType, setFilterType] = useState<'ALL' | 'GROUPS' | 'MENTORS' | 'DIRECT'>('ALL')
  const [optionalNote, setOptionalNote] = useState('')
  const [submitting, setSubmitting] = useState(false)

  // Filter conversations
  const filteredConversations = useMemo(() => {
    let list = conversations

    if (filterType === 'GROUPS') {
      list = list.filter(c => c.type === 'GROUP' && !isMentorGroup(c))
    } else if (filterType === 'MENTORS') {
      list = list.filter(c => isMentorGroup(c))
    } else if (filterType === 'DIRECT') {
      list = list.filter(c => c.type === 'DIRECT')
    }

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim()
      list = list.filter(c => {
        const name = c.type === 'GROUP' ? c.name : c.otherMember?.name
        const desc = c.description || c.otherMember?.designation || ''
        return (name && name.toLowerCase().includes(q)) || desc.toLowerCase().includes(q)
      })
    }

    return list
  }, [conversations, filterType, searchQuery])

  if (!isOpen || !message) return null

  const toggleSelect = (chatId: string) => {
    setSelectedChatIds(prev =>
      prev.includes(chatId) ? prev.filter(id => id !== chatId) : [...prev, chatId]
    )
  }

  const handleSelectAll = () => {
    if (selectedChatIds.length === filteredConversations.length) {
      setSelectedChatIds([])
    } else {
      setSelectedChatIds(filteredConversations.map(c => c.id))
    }
  }

  const handleForward = async () => {
    if (selectedChatIds.length === 0 || submitting) return
    setSubmitting(true)
    try {
      await onForwardComplete(selectedChatIds, optionalNote.trim() || undefined)
      onClose()
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-fadeIn"
      onClick={e => {
        if (e.target === e.currentTarget && !submitting) onClose()
      }}
    >
      <div className="bg-slate-900/95 border border-white/15 rounded-3xl w-full max-w-lg shadow-2xl overflow-hidden flex flex-col max-h-[85vh] animate-in zoom-in-95 duration-150 text-white">
        {/* Header */}
        <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-xl bg-[color:var(--accent)]/20 text-[color:var(--accent-light)] flex items-center justify-center shrink-0">
              <CornerUpRight size={18} />
            </span>
            <div>
              <h2 className="text-sm font-800 tracking-tight">Forward message to…</h2>
              <p className="text-[11px] text-white/50">
                Choose one or multiple chats or groups
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            disabled={submitting}
            className="p-1.5 rounded-xl text-white/40 hover:text-white hover:bg-white/10 transition"
          >
            <X size={18} />
          </button>
        </div>

        {/* Message preview snippet */}
        <div className="px-5 py-3 bg-white/5 border-b border-white/10">
          <div className="flex items-center gap-2 text-[11px] text-[color:var(--accent-light)] font-600 mb-1">
            <CornerUpRight size={12} />
            <span>Forwarding {message.senderName}'s message</span>
          </div>
          <div className="p-2.5 rounded-xl bg-black/30 border border-white/10 text-xs text-white/80 max-h-20 overflow-hidden flex items-center gap-3">
            {message.attachment && (
              <div className="shrink-0">
                {message.attachment.type === 'IMAGE' ? (
                  <img
                    src={api.chat.getAttachmentUrl(message.attachment.url)}
                    alt=""
                    className="w-10 h-10 rounded-lg object-cover ring-1 ring-white/15"
                  />
                ) : (
                  (() => {
                    const badge = getFileBadge(message.attachment.name, message.attachment.mimeType)
                    const BadgeIcon = badge.icon
                    return (
                      <div className={`w-10 h-10 rounded-lg ${badge.color} flex items-center justify-center`}>
                        <BadgeIcon size={18} />
                      </div>
                    )
                  })()
                )}
              </div>
            )}
            <div className="min-w-0 flex-1">
              {message.text ? (
                <p className="truncate text-white/90 text-xs">{message.text}</p>
              ) : (
                <p className="italic text-white/50 text-[11px]">
                  {message.attachment?.name || 'Attachment'}
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Search & Filter pills */}
        <div className="p-4 space-y-2.5 border-b border-white/10">
          <div className="relative">
            <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-white/40" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="Search faculty or groups..."
              className="w-full bg-white/8 border border-white/15 rounded-xl pl-9.5 pr-4 py-2 text-xs text-white placeholder-white/40 focus:outline-none focus:border-[color:var(--accent)]"
            />
          </div>

          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              {(['ALL', 'GROUPS', 'MENTORS', 'DIRECT'] as const).map(tab => (
                <button
                  key={tab}
                  onClick={() => setFilterType(tab)}
                  className={`px-3 py-1 rounded-lg text-[11px] font-700 transition ${
                    filterType === tab
                      ? 'bg-[color:var(--accent)] text-white shadow-xs'
                      : 'bg-white/8 text-white/60 hover:bg-white/12'
                  }`}
                >
                  {tab === 'ALL' ? 'All' : tab === 'GROUPS' ? 'Groups' : tab === 'MENTORS' ? 'Mentors' : 'Teachers'}
                </button>
              ))}
            </div>

            <button
              onClick={handleSelectAll}
              className="text-[11px] font-700 text-[color:var(--accent-light)] hover:underline"
            >
              {selectedChatIds.length === filteredConversations.length && filteredConversations.length > 0
                ? 'Deselect all'
                : 'Select all'}
            </button>
          </div>
        </div>

        {/* Conversations list */}
        <div className="flex-1 overflow-y-auto glass-scrollarea divide-y divide-white/5 p-2">
          {filteredConversations.length === 0 ? (
            <div className="text-center py-10 text-white/40 text-xs">
              No conversations found.
            </div>
          ) : (
            filteredConversations.map(conv => {
              const isGroup = conv.type === 'GROUP'
              const isMentor = isMentorGroup(conv)
              const name = isGroup ? conv.name : conv.otherMember?.name || 'Direct Chat'
              const subtitle = isGroup
                ? isMentor
                  ? 'Official Mentors Group'
                  : `${conv.memberCount} members · Group`
                : conv.otherMember?.designation || 'Faculty'
              const isSelected = selectedChatIds.includes(conv.id)
              const isCurrent = conv.id === currentChatId

              return (
                <div
                  key={conv.id}
                  onClick={() => toggleSelect(conv.id)}
                  className={`flex items-center gap-3 p-2.5 rounded-2xl cursor-pointer transition select-none ${
                    isSelected
                      ? 'bg-[color:var(--accent)]/20 border border-[color:var(--accent)]/30'
                      : 'hover:bg-white/6'
                  }`}
                >
                  {/* Avatar */}
                  <div className="relative shrink-0">
                    {isGroup ? (
                      <div
                        className={`w-10 h-10 rounded-2xl flex items-center justify-center font-bold text-xs ring-1 ring-white/10 ${
                          isMentor
                            ? 'bg-teal-500/20 text-teal-300 ring-teal-500/30'
                            : 'bg-[color:var(--accent)]/20 text-[color:var(--accent-light)]'
                        }`}
                      >
                        {isMentor ? <GraduationCap size={18} /> : <Users size={18} />}
                      </div>
                    ) : (
                      <Avatar
                        name={conv.otherMember?.name || 'Faculty'}
                        id={conv.otherMember?.id || 'direct'}
                        photoAt={conv.otherMember?.photoAt ? String(conv.otherMember.photoAt) : null}
                        size={40}
                        className="rounded-2xl ring-1 ring-white/10"
                      />
                    )}
                  </div>

                  {/* Info */}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <p className="text-xs font-700 text-white truncate">{name}</p>
                      {isMentor && (
                        <span className="text-[9px] font-bold px-1.5 py-0.2 rounded bg-teal-500/20 text-teal-300 border border-teal-500/30">
                          Mentor
                        </span>
                      )}
                      {isCurrent && (
                        <span className="text-[9.5px] font-bold px-1.5 py-0.2 rounded bg-white/10 text-white/60">
                          Current
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-white/50 truncate mt-0.5">{subtitle}</p>
                  </div>

                  {/* Checkbox */}
                  <div
                    className={`w-5 h-5 rounded-lg flex items-center justify-center shrink-0 transition ${
                      isSelected
                        ? 'bg-[color:var(--accent)] text-white shadow-xs'
                        : 'border border-white/30 hover:border-white/50'
                    }`}
                  >
                    {isSelected && <Check size={14} strokeWidth={3} />}
                  </div>
                </div>
              )
            })
          )}
        </div>

        {/* Optional Note & Footer */}
        <div className="p-4 border-t border-white/10 bg-white/5 space-y-3">
          <input
            type="text"
            value={optionalNote}
            onChange={e => setOptionalNote(e.target.value)}
            placeholder="Add an optional comment/note..."
            className="w-full bg-black/40 border border-white/15 rounded-xl px-3 py-2 text-xs text-white placeholder-white/40 focus:outline-none focus:border-[color:var(--accent)]"
          />

          <div className="flex items-center justify-between">
            <span className="text-xs text-white/60">
              {selectedChatIds.length}{' '}
              {selectedChatIds.length === 1 ? 'chat selected' : 'chats selected'}
            </span>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                disabled={submitting}
                className="px-3.5 py-1.5 rounded-xl text-xs font-600 text-white/60 hover:text-white hover:bg-white/10 transition"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleForward}
                disabled={selectedChatIds.length === 0 || submitting}
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-700 text-white bg-[color:var(--accent)] hover:brightness-110 disabled:opacity-40 transition shadow-md"
              >
                {submitting ? (
                  <>
                    <Loader2 size={14} className="animate-spin" />
                    <span>Forwarding…</span>
                  </>
                ) : (
                  <>
                    <CornerUpRight size={14} />
                    <span>Forward ({selectedChatIds.length})</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
