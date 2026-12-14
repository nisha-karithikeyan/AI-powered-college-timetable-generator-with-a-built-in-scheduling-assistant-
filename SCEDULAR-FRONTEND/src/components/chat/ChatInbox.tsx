import { useState, useMemo } from 'react'
import {
  Search,
  MessageSquarePlus,
  Users,
  Check,
  CheckCheck,
  Clock,
  Image as ImageIcon,
  FileText,
  Sparkles,
  Plus,
  Maximize2,
  Minimize2,
  Bell,
  SquarePen,
  Palette,
  GraduationCap,
  Building2,
} from 'lucide-react'
import type { ChatConversationItem, ChatNotice, ChatTeacher } from '../../types'
import type { ChatAppearancePreset } from './chatTheme'
import { isMessageReadByAll, getMessageDeliveryState } from './chatReadReceipt'
import Avatar from '../Avatar'
import { requestNotificationPermission, sendChatNotification } from '../../notifications'

export function isMentorGroup(c: {
  id?: string | null
  name?: string | null
  description?: string | null
  type?: string
}): boolean {
  if (c.type !== 'GROUP') return false
  const id = (c.id || '').toLowerCase()
  const name = (c.name || '').toLowerCase()
  const desc = (c.description || '').toLowerCase()
  return (
    id.startsWith('grp_mentors_') ||
    id.includes('mentor') ||
    name.includes('mentor') ||
    desc.includes('mentoring') ||
    desc.includes('mentor')
  )
}

export function isDeptGroup(c: {
  id?: string | null
  name?: string | null
  description?: string | null
  type?: string
}): boolean {
  if (c.type !== 'GROUP') return false
  const id = (c.id || '').toLowerCase()
  const name = (c.name || '').toLowerCase()
  return (
    id === 'grp_aids_department' ||
    name.includes('aids department') ||
    name === 'department'
  )
}

export function getShortDisplayName(fullName: string): string {
  if (!fullName) return ''
  const cleaned = fullName.replace(/^(dr|prof|mr|mrs|ms)\.?\s*/i, '').trim()
  const parts = cleaned.split(/[\s.]+/).filter(Boolean)
  for (const part of parts) {
    if (!/^[A-Za-z]$/.test(part) && part.length > 1) {
      return part
    }
  }
  return parts[0] || cleaned.split(' ')[0] || fullName
}

interface ChatInboxProps {
  conversations: ChatConversationItem[]
  activeChatId: string | null
  currentFacultyId: string
  currentUserName: string
  notices: ChatNotice[]
  teachers: ChatTeacher[]
  isFullscreen?: boolean
  preset?: ChatAppearancePreset
  onToggleFullscreen?: () => void
  onSelectChat: (chatId: string) => void
  onOpenNewChat: () => void
  onOpenStatusModal: () => void
  onOpenAppearanceModal?: () => void
}

export default function ChatInbox({
  conversations,
  activeChatId,
  currentFacultyId,
  currentUserName,
  notices,
  teachers,
  isFullscreen,
  preset = 'whatsapp',
  onToggleFullscreen,
  onSelectChat,
  onOpenNewChat,
  onOpenStatusModal,
  onOpenAppearanceModal,
}: ChatInboxProps) {
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<'ALL' | 'UNREAD' | 'GROUPS' | 'MENTORS'>('ALL')

  // Auto-switch to MENTORS tab when an active chat is a mentor group
  useMemo(() => {
    if (activeChatId) {
      const activeConv = conversations.find(c => c.id === activeChatId)
      if (activeConv && isMentorGroup(activeConv) && filter !== 'MENTORS') {
        setFilter('MENTORS')
      }
    }
  }, [activeChatId, conversations])

  // Total unread count across all conversations
  const totalUnread = useMemo(() => {
    return conversations.reduce((acc, c) => acc + (c.unreadCount || 0), 0)
  }, [conversations])

  // Mentors unread count
  const mentorsUnread = useMemo(() => {
    return conversations.filter(isMentorGroup).reduce((acc, c) => acc + (c.unreadCount || 0), 0)
  }, [conversations])

  // General unread count (excluding mentors group, matching the Unread tab)
  const generalUnread = useMemo(() => {
    return conversations.filter(c => !isMentorGroup(c)).reduce((acc, c) => acc + (c.unreadCount || 0), 0)
  }, [conversations])

  // Total mentor groups count
  const mentorsCount = useMemo(() => {
    return conversations.filter(isMentorGroup).length
  }, [conversations])

  // Filter conversations by search and tab
  const filteredConversations = useMemo(() => {
    return conversations.filter(c => {
      const isMentor = isMentorGroup(c)

      // Tab filter: Mentors groups are cleanly moved into MENTORS tab
      if (filter === 'MENTORS') {
        if (!isMentor) return false
      } else if (filter === 'GROUPS') {
        if (c.type !== 'GROUP' || isMentor) return false
      } else if (filter === 'UNREAD') {
        if ((c.unreadCount || 0) === 0 || isMentor) return false
      } else if (filter === 'ALL') {
        if (isMentor) return false
      }

      // Search query
      const q = search.trim().toLowerCase()
      if (!q) return true

      const name = c.type === 'DIRECT' ? c.otherMember?.name : c.name
      if (name && name.toLowerCase().includes(q)) return true
      if (c.lastMessage?.text && c.lastMessage.text.toLowerCase().includes(q)) return true
      return false
    })
  }, [conversations, filter, search])

  const formatChatTime = (iso?: string | null) => {
    if (!iso) return ''
    try {
      const d = new Date(iso)
      const now = new Date()
      const isToday = d.toDateString() === now.toDateString()
      if (isToday) {
        return d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true })
      }
      const yesterday = new Date(now)
      yesterday.setDate(now.getDate() - 1)
      if (d.toDateString() === yesterday.toDateString()) {
        return 'Yesterday'
      }
      return d.toLocaleDateString('en-IN', { month: 'short', day: 'numeric' })
    } catch {
      return ''
    }
  }

  return (
    <div
      className="flex flex-col h-full select-none bg-[#111b21] border-r border-[#222e35] text-[#e9edef]"
      style={{
        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
      }}
    >
      {/* WhatsApp Dark Mode Header */}
      <div
        className="px-4 py-3 border-b border-[#222e35] flex items-center justify-between bg-[#111b21] shrink-0"
        style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}
      >
        <div className="flex items-center gap-2.5">
          <h1 className="text-[20px] font-bold text-[#e9edef] tracking-normal">
            Chats
          </h1>
          {totalUnread > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-[#25d366] text-[#111b21] text-[11px] font-bold shadow-sm">
              {totalUnread}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1">
          {onToggleFullscreen && (
            <button
              onClick={onToggleFullscreen}
              className="p-2 rounded-full text-[#aebac1] hover:text-[#e9edef] hover:bg-[#202c33] transition active:scale-95"
              title={isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
            >
              {isFullscreen ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
            </button>
          )}
          <button
            onClick={onOpenStatusModal}
            className="p-2 rounded-full text-[#aebac1] hover:text-[#e9edef] hover:bg-[#202c33] transition active:scale-95 relative"
            title="Teacher Status & Updates"
          >
            <Sparkles size={18} className="text-[#00a884]" />
            {notices.length > 0 && (
              <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[#00a884] ring-2 ring-[#111b21] animate-pulse" />
            )}
          </button>
          <button
            onClick={async () => {
              const granted = await requestNotificationPermission()
              await sendChatNotification({
                title: 'SCEDULAR Chat Notifications',
                body: granted ? 'Notifications enabled!' : 'Please allow notifications in device settings.',
                isSentByMe: false,
              })
            }}
            className="p-2 rounded-full text-[#aebac1] hover:text-[#e9edef] hover:bg-[#202c33] transition active:scale-95 relative"
            title="Notification Alerts"
          >
            <Bell size={18} />
          </button>
          <button
            onClick={onOpenNewChat}
            className="p-2 rounded-full bg-[#00a884] text-[#111b21] hover:bg-[#02906f] transition shadow-sm active:scale-95 ml-1"
            title="New Conversation"
          >
            <MessageSquarePlus size={18} strokeWidth={2.4} />
          </button>
        </div>
      </div>

      {/* WhatsApp Search */}
      <div className="p-2.5 border-b border-[#222e35] bg-[#111b21]">
        <div className="relative flex items-center bg-[#202c33] rounded-lg px-3 py-1.5 focus-within:ring-1 focus-within:ring-[#00a884] transition">
          <Search size={16} className="text-white shrink-0 mr-2.5" style={{ color: '#ffffff' }} />
          <input
            type="text"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search or start new chat"
            style={{ color: '#ffffff' }}
            className="w-full bg-transparent text-white placeholder:text-white/75 text-[14.5px] font-medium focus:outline-none"
          />
        </div>
      </div>

      {/* WhatsApp Filter Tabs */}
      <div className="flex items-center gap-1.5 px-3 py-2 border-b border-[#222e35] bg-[#111b21] overflow-x-auto no-scrollbar">
        <button
          onClick={() => setFilter('ALL')}
          style={{ color: filter === 'ALL' ? '#25d366' : '#ffffff' }}
          className={`px-3 py-1 rounded-full text-[13px] transition ${
            filter === 'ALL'
              ? 'bg-[#103629] border border-[#00a884]/50 font-semibold shadow-sm'
              : 'bg-[#202c33] hover:bg-[#2a3942] font-medium'
          }`}
        >
          All
        </button>
        <button
          onClick={() => setFilter('UNREAD')}
          style={{ color: filter === 'UNREAD' ? '#25d366' : '#ffffff' }}
          className={`px-3 py-1 rounded-full text-[13px] transition flex items-center gap-1.5 ${
            filter === 'UNREAD'
              ? 'bg-[#103629] border border-[#00a884]/50 font-semibold shadow-sm'
              : 'bg-[#202c33] hover:bg-[#2a3942] font-medium'
          }`}
        >
          Unread
          {generalUnread > 0 && (
            <span className="min-w-[16px] h-4 px-1 rounded-full bg-[#25d366] text-[#111b21] text-[10.5px] font-bold flex items-center justify-center">
              {generalUnread}
            </span>
          )}
        </button>
        <button
          onClick={() => setFilter('GROUPS')}
          style={{ color: filter === 'GROUPS' ? '#25d366' : '#ffffff' }}
          className={`px-3 py-1 rounded-full text-[13px] transition ${
            filter === 'GROUPS'
              ? 'bg-[#103629] border border-[#00a884]/50 font-semibold shadow-sm'
              : 'bg-[#202c33] hover:bg-[#2a3942] font-medium'
          }`}
        >
          Groups
        </button>
        <button
          onClick={() => setFilter('MENTORS')}
          style={{ color: filter === 'MENTORS' ? '#25d366' : '#ffffff' }}
          className={`px-3 py-1 rounded-full text-[13px] transition flex items-center gap-1.5 ${
            filter === 'MENTORS'
              ? 'bg-[#103629] border border-[#00a884]/50 font-semibold shadow-sm'
              : 'bg-[#202c33] hover:bg-[#2a3942] font-medium'
          }`}
        >
          Mentors
          {mentorsUnread > 0 ? (
            <span className="min-w-[16px] h-4 px-1 rounded-full bg-[#25d366] text-[#111b21] text-[10.5px] font-bold flex items-center justify-center">
              {mentorsUnread}
            </span>
          ) : mentorsCount > 0 ? (
            <span className="px-1.5 py-0.2 rounded-full bg-[#202c33] text-white text-[10.5px] font-medium">
              {mentorsCount}
            </span>
          ) : null}
        </button>
      </div>

      {/* Teacher Status Carousel */}
      <div className="px-4 pt-3.5 pb-3.5 mb-1 border-b bg-[#111b21] border-[#222e35]">
        <div className="flex items-center gap-3.5 overflow-x-auto no-scrollbar py-1">
          {/* Post my status avatar */}
          <button
            onClick={onOpenStatusModal}
            className="flex flex-col items-center gap-1.5 shrink-0 group focus:outline-none active:opacity-75 transition-opacity"
            title="Post a status update"
          >
            <div className="w-[48px] h-[48px] rounded-full flex items-center justify-center relative shrink-0">
              <Avatar id={currentFacultyId} name={currentUserName} size={42} />
              <div className="absolute bottom-0 right-0 w-[18px] h-[18px] rounded-full flex items-center justify-center bg-[#00a884] text-[#111b21] border-2 border-[#111b21] shadow-sm">
                <Plus size={11} strokeWidth={3.5} />
              </div>
            </div>
            <span className="text-[12px] font-semibold truncate max-w-[64px] text-center" style={{ color: '#ffffff' }}>
              My Status
            </span>
          </button>

          {/* Active updates from colleagues */}
          {notices.map(notice => (
            <button
              key={notice.id}
              onClick={onOpenStatusModal}
              className="flex flex-col items-center gap-1.5 shrink-0 group focus:outline-none active:opacity-75 transition-opacity"
              title={`${notice.authorName}: ${notice.content}`}
            >
              <div className="w-[48px] h-[48px] rounded-full p-[2px] border-2 border-[#00a884] flex items-center justify-center shrink-0 shadow-sm">
                <Avatar
                  id={notice.authorId}
                  name={notice.authorName}
                  photoAt={notice.photoAt ? String(notice.photoAt) : null}
                  size={38}
                />
              </div>
              <span className="text-[12px] font-semibold truncate max-w-[68px] text-center" style={{ color: '#ffffff' }}>
                {getShortDisplayName(notice.authorName)}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Conversation List */}
      <div className="flex-1 overflow-y-auto glass-scrollarea pt-2 pb-24 md:pb-4 bg-[#111b21] divide-y divide-[#222e35]/50">
        {filteredConversations.length === 0 ? (
          filter === 'MENTORS' ? (
            <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
              <div className="w-14 h-14 rounded-full flex items-center justify-center mb-3 bg-[#005c4b]/20 border border-[#00a884]/30 text-[#00a884]">
                <GraduationCap size={26} />
              </div>
              <p className="text-[15px] font-semibold mb-1" style={{ color: '#ffffff' }}>
                No mentor groups yet
              </p>
              <p className="text-[13px] max-w-xs leading-relaxed" style={{ color: '#ffffff' }}>
                Semester mentor groups are automatically created when the HOD assigns mentor bands.
              </p>
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
              <div className="w-14 h-14 rounded-full flex items-center justify-center mb-3 bg-[#202c33] text-[#00a884]">
                <SquarePen size={26} />
              </div>
              <p className="text-[15px] font-semibold mb-1" style={{ color: '#ffffff' }}>
                No chats yet
              </p>
              <button
                onClick={onOpenNewChat}
                className="mt-3 px-4 py-2 rounded-full text-[13px] font-semibold transition bg-[#00a884] text-[#111b21] hover:bg-[#02906f]"
              >
                Start Conversation
              </button>
            </div>
          )
        ) : (
          filteredConversations.map(conv => {
            const isActive = conv.id === activeChatId
            const isGroup = conv.type === 'GROUP'
            const isMentor = isMentorGroup(conv)
            const isDept = isDeptGroup(conv)
            const title = isGroup ? conv.name : conv.otherMember?.name || 'Direct Chat'
            const lastMsg = conv.lastMessage
            const isSentByMe = lastMsg?.senderId === currentFacultyId
            const hasUnread = (conv.unreadCount || 0) > 0

            return (
              <div key={conv.id} className="relative">
                <button
                  type="button"
                  onClick={() => onSelectChat(conv.id)}
                  className={`w-full min-h-[60px] flex items-center gap-3.5 px-4 py-2.5 text-left transition ${
                    isActive ? 'bg-[#2a3942]' : 'hover:bg-[#202c33]'
                  }`}
                >
                  {/* WhatsApp Active indicator bar */}
                  {isActive && (
                    <div className="absolute left-0 top-1.5 bottom-1.5 w-1 bg-[#00a884] rounded-r-full" />
                  )}

                  {/* Avatar (40px circle) */}
                  <div className="relative shrink-0">
                    {isGroup ? (
                      <div
                        className={`w-10 h-10 rounded-full flex items-center justify-center shadow-xs ${
                          isMentor
                            ? 'bg-gradient-to-br from-teal-900/60 to-emerald-950/80 text-teal-300 ring-1 ring-teal-500/30'
                            : isDept
                            ? 'bg-gradient-to-br from-blue-900/60 to-indigo-950/80 text-blue-300 ring-1 ring-blue-500/30'
                            : 'bg-[#202c33] text-[#00a884]'
                        }`}
                      >
                        {isMentor ? (
                          <GraduationCap size={20} className="text-teal-300" />
                        ) : isDept ? (
                          <Building2 size={20} className="text-blue-300" />
                        ) : (
                          <Users size={20} />
                        )}
                      </div>
                    ) : (
                      <div className="relative">
                        <Avatar
                          id={conv.otherMember?.id || ''}
                          name={title || ''}
                          photoAt={conv.otherMember?.photoAt ? String(conv.otherMember.photoAt) : null}
                          size={40}
                        />
                        {conv.otherMember?.isOnline && (
                          <span className="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full ring-2 bg-[#00a884] ring-[#111b21]" title="Online" />
                        )}
                      </div>
                    )}
                  </div>

                  {/* Content */}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between mb-0.5">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <p className="text-[16px] font-bold truncate" style={{ color: '#ffffff' }}>
                          {title}
                        </p>
                        {isMentor && (
                          <span className="px-1.5 py-0.2 rounded text-[10px] font-bold shrink-0 bg-teal-500/20 text-teal-300 border border-teal-500/30">
                            Mentor
                          </span>
                        )}
                        {isDept && (
                          <span className="px-1.5 py-0.2 rounded text-[10px] font-bold shrink-0 bg-blue-500/20 text-blue-300 border border-blue-500/30">
                            Faculty
                          </span>
                        )}
                      </div>
                      <span
                        className="text-[12px] shrink-0 ml-2 font-medium"
                        style={{ color: hasUnread ? '#25d366' : '#ffffff' }}
                      >
                        {formatChatTime(lastMsg?.sentAt || conv.updatedAt)}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-[14px] truncate min-w-0" style={{ color: '#ffffff' }}>
                        {isSentByMe && (
                          (() => {
                            const deliveryState = getMessageDeliveryState(lastMsg, conv.memberIds)
                            if (deliveryState === 'SENDING') {
                              return (
                                <span title="Sending..." className="inline-flex shrink-0">
                                  <Clock size={12} className="text-[#8696a0] animate-pulse" />
                                </span>
                              )
                            }
                            if (deliveryState === 'READ') {
                              return (
                                <span title="Seen inside chat" className="inline-flex shrink-0">
                                  <CheckCheck size={16} className="text-[#53bdeb]" />
                                </span>
                              )
                            }
                            if (deliveryState === 'DELIVERED') {
                              return (
                                <span title="Message delivered" className="inline-flex shrink-0">
                                  <CheckCheck size={16} className="text-[#8696a0]" />
                                </span>
                              )
                            }
                            return (
                              <span title="Message sent" className="inline-flex shrink-0">
                                <Check size={15} className="text-[#8696a0]" />
                              </span>
                            )
                          })()
                        )}
                        {lastMsg?.attachmentType === 'IMAGE' ? (
                          <span className="flex items-center gap-1" style={{ color: '#ffffff' }}>
                            <ImageIcon size={14} className="text-[#25d366]" /> Photo
                          </span>
                        ) : lastMsg?.attachmentType === 'DOCUMENT' ? (
                          <span className="flex items-center gap-1" style={{ color: '#ffffff' }}>
                            <FileText size={14} className="text-[#25d366]" /> Document
                          </span>
                        ) : (
                          <span className="truncate" style={{ color: '#ffffff' }}>
                            {lastMsg ? (
                              isGroup && !isSentByMe ? (
                                <span className="font-semibold" style={{ color: '#25d366' }}>
                                  {lastMsg.senderName.split(' ')[0]}:{' '}
                                </span>
                              ) : null
                            ) : null}
                            {lastMsg?.text || (isGroup ? 'Group created' : 'Start conversation')}
                          </span>
                        )}
                      </div>

                      {/* Unread badge */}
                      {hasUnread && (
                        <span className="min-w-[18px] h-[18px] px-1 rounded-full text-[11px] font-semibold flex items-center justify-center shrink-0 bg-[#25d366] text-[#111b21]">
                          {conv.unreadCount}
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
