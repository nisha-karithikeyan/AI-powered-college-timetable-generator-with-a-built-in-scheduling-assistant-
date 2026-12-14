import { useState, useEffect, useCallback, useRef } from 'react'
import { MessageSquare, Loader2, Lock } from 'lucide-react'
import { api, getApiBase } from '../../api'
import { getSession } from '../../session'
import type {
  ChatConversationItem,
  ChatMessage,
  ChatMemberProfile,
  ChatNotice,
  ChatTeacher,
  UserRole,
} from '../../types'
import ChatInbox from './ChatInbox'
import ChatConversationView from './ChatConversationView'
import WhatsAppNewChatPanel from './WhatsAppNewChatPanel'
import GroupInfoModal from './GroupInfoModal'
import ChatStatusModal from './ChatStatusModal'
import { getSavedChatPreset, saveChatPreset, type ChatAppearancePreset } from './chatTheme'
import { sendChatNotification } from '../../notifications'
import { notifySuccess, notifyError } from '../../notify'
import { uploadToCloudinary } from '../../utils/cloudinaryUpload'
import { playSendSound, playReceiveSound } from './chatAudio'

const LOCAL_NOTICES_KEY = 'scedular_chat_notices_v2'

function getSavedActiveNotices(): ChatNotice[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = localStorage.getItem(LOCAL_NOTICES_KEY)
    if (!raw) return []
    const parsed: ChatNotice[] = JSON.parse(raw)
    const now = Date.now()
    // Auto-remove any status that is older than 24 hours
    return parsed.filter(n => {
      const exp = n.expiresAt ? new Date(n.expiresAt).getTime() : new Date(n.createdAt).getTime() + 86400000
      return exp > now
    })
  } catch {
    return []
  }
}

function saveActiveNotices(notices: ChatNotice[]) {
  if (typeof window === 'undefined') return
  try {
    const now = Date.now()
    const valid = notices.filter(n => {
      const exp = n.expiresAt ? new Date(n.expiresAt).getTime() : new Date(n.createdAt).getTime() + 86400000
      return exp > now
    })
    localStorage.setItem(LOCAL_NOTICES_KEY, JSON.stringify(valid))
  } catch {}
}

export default function ChatPage({
  onActiveChatChange,
  initialChatId,
  onClearInitialChatId,
}: {
  onActiveChatChange?: (active: boolean) => void
  initialChatId?: string | null
  onClearInitialChatId?: () => void
}) {
  const session = getSession()
  const currentFacultyId = session?.user.facultyId || ''
  const currentUserName = session?.user.name || 'Teacher'

  const [conversations, setConversations] = useState<ChatConversationItem[]>([])
  const [activeChatId, setActiveChatId] = useState<string | null>(null)
  const [activeConversation, setActiveConversation] = useState<ChatConversationItem | null>(null)
  const [activeMessages, setActiveMessages] = useState<ChatMessage[]>([])
  const [activeMembers, setActiveMembers] = useState<ChatMemberProfile[]>([])
  const [teachers, setTeachers] = useState<ChatTeacher[]>([])
  const [typingUsers, setTypingUsers] = useState<{ facultyId: string; name: string }[]>([])
  const [notices, setNotices] = useState<ChatNotice[]>(() => getSavedActiveNotices())

  const [loading, setLoading] = useState(true)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [isNewChatOpen, setIsNewChatOpen] = useState(false)
  const [isGroupInfoOpen, setIsGroupInfoOpen] = useState(false)
  const [isStatusModalOpen, setIsStatusModalOpen] = useState(false)
  const [chatPreset, setChatPreset] = useState<ChatAppearancePreset>(() => getSavedChatPreset())
  const [viewportHeight, setViewportHeight] = useState<number | null>(null)

  // Track visualViewport for mobile keyboard detection so chat is never cut off
  useEffect(() => {
    if (typeof window === 'undefined') return
    const updateViewport = () => {
      if (window.visualViewport) {
        setViewportHeight(window.visualViewport.height)
      } else {
        setViewportHeight(window.innerHeight)
      }
    }
    updateViewport()
    const vv = window.visualViewport
    if (vv) {
      vv.addEventListener('resize', updateViewport)
      vv.addEventListener('scroll', updateViewport)
    }
    window.addEventListener('resize', updateViewport)
    return () => {
      if (vv) {
        vv.removeEventListener('resize', updateViewport)
        vv.removeEventListener('scroll', updateViewport)
      }
      window.removeEventListener('resize', updateViewport)
    }
  }, [])

  // Listen for external theme changes
  useEffect(() => {
    const handleThemeChange = () => setChatPreset(getSavedChatPreset())
    window.addEventListener('scedular-chat-theme-changed', handleThemeChange)
    return () => window.removeEventListener('scedular-chat-theme-changed', handleThemeChange)
  }, [])

  useEffect(() => {
    if (initialChatId) {
      setActiveChatId(initialChatId)
      onClearInitialChatId?.()
    } else {
      try {
        const stored = sessionStorage.getItem('scedular-active-chat')
        if (stored) {
          sessionStorage.removeItem('scedular-active-chat')
          setActiveChatId(stored)
        }
      } catch {}
    }
  }, [initialChatId, onClearInitialChatId])

  const isChatPoppedByBack = useRef(false)

  const handleCloseActiveChat = useCallback(() => {
    setActiveChatId(null)
    if (window.history.state?.chatActive && !isChatPoppedByBack.current) {
      window.history.back()
    }
  }, [])

  // ── Phone Back Button for active chat: closes conversation view instead of leaving app ──
  useEffect(() => {
    if (!activeChatId) return

    window.history.pushState({ chatActive: activeChatId }, '', window.location.hash)
    isChatPoppedByBack.current = false

    const handlePopState = (e: PopStateEvent) => {
      isChatPoppedByBack.current = true
      setActiveChatId(null)
    }

    window.addEventListener('popstate', handlePopState)
    return () => {
      window.removeEventListener('popstate', handlePopState)
    }
  }, [activeChatId])

  const toggleFullscreen = useCallback(() => {
    if (!isFullscreen) {
      setIsFullscreen(true)
      try {
        if (!document.fullscreenElement) {
          document.documentElement.requestFullscreen().catch(() => {})
        }
      } catch {}
    } else {
      setIsFullscreen(false)
      try {
        if (document.fullscreenElement) {
          document.exitFullscreen().catch(() => {})
        }
      } catch {}
    }
  }, [isFullscreen])

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement))
    }
    document.addEventListener('fullscreenchange', onFsChange)
    return () => document.removeEventListener('fullscreenchange', onFsChange)
  }, [])

  const messagesCacheRef = useRef<Record<string, ChatMessage[]>>({})

  // 1. Load conversations & teachers on mount
  const refreshConversations = useCallback(async () => {
    try {
      const res = await api.chat.conversations()
      const convList = res.conversations || []
      setConversations(convList)

      // Automatically preload recent messages for top chats in background so they open instantly
      convList.slice(0, 6).forEach(c => {
        api.chat
          .messages(c.id)
          .then(mRes => {
            if (mRes.messages) {
              messagesCacheRef.current[c.id] = mRes.messages
            }
          })
          .catch(() => {})
      })
    } catch (err) {
      console.warn('Failed to refresh conversations', err)
    }
  }, [])

  const refreshTeachers = useCallback(async () => {
    try {
      const res = await api.chat.teachers()
      setTeachers(res.teachers || [])
    } catch (err) {
      console.warn('Failed to load teachers', err)
    }
  }, [])

  // 2. Load active conversation details & messages
  const refreshActiveChat = useCallback(async () => {
    if (!activeChatId) return
    try {
      const [convRes, msgRes] = await Promise.all([
        api.chat.getConversation(activeChatId),
        api.chat.messages(activeChatId),
      ])
      setActiveConversation(convRes.conversation)
      setActiveMembers(convRes.members || [])
      const msgs = msgRes.messages || []
      const prevMsgs = messagesCacheRef.current[activeChatId] || []
      // If new incoming messages arrived while active, play receive sound
      if (prevMsgs.length > 0 && msgs.length > prevMsgs.length) {
        const lastMsg = msgs[msgs.length - 1]
        if (lastMsg && lastMsg.senderId !== currentFacultyId && !prevMsgs.some(m => m.id === lastMsg.id)) {
          playReceiveSound()
        }
      }

      // Only update activeMessages state if message list or delivery status actually changed
      const hasChanged =
        msgs.length !== prevMsgs.length ||
        msgs.some((m, idx) => {
          const pm = prevMsgs[idx]
          if (!pm) return true
          return (
            m.id !== pm.id ||
            m.status !== pm.status ||
            (m.deliveredTo && JSON.stringify(m.deliveredTo) !== JSON.stringify(pm.deliveredTo)) ||
            (m.readBy && JSON.stringify(m.readBy) !== JSON.stringify(pm.readBy))
          )
        })

      if (hasChanged || prevMsgs.length === 0) {
        setActiveMessages(msgs)
        messagesCacheRef.current[activeChatId] = msgs
      }
    } catch (err) {
      console.warn('Failed to load conversation details', err)
    }
  }, [activeChatId, currentFacultyId])

  useEffect(() => {
    Promise.all([refreshConversations(), refreshTeachers()]).finally(() => {
      setLoading(false)
    })
  }, [refreshConversations, refreshTeachers])

  // Real-time SSE instant push listener for instant chat reception (< 50ms without refresh)
  useEffect(() => {
    const token = getSession()?.token
    if (!token) return

    let eventSource: EventSource | null = null
    try {
      const base = getApiBase()
      const streamUrl = `${base}/chat/stream?token=${encodeURIComponent(token)}`
      eventSource = new EventSource(streamUrl)

      eventSource.addEventListener('message', (e: MessageEvent) => {
        try {
          const data = JSON.parse(e.data)
          if (!data?.chatId || !data?.message) return

          // If the message is for the currently open conversation, append or update it instantly!
          if (data.chatId === activeChatId) {
            setActiveMessages(prev => {
              if (prev.some(m => m.id === data.message.id)) {
                return prev.map(m => (m.id === data.message.id ? data.message : m))
              }
              return [...prev, data.message]
            })
            // Mark incoming message as delivered and read & play receive chime
            if (data.message.senderId !== currentFacultyId) {
              playReceiveSound()
              api.chat.markDelivered(data.chatId).catch(() => {})
            }
          }

          // Update conversation last message in the left list
          setConversations(prev =>
            prev.map(c => {
              if (c.id === data.chatId) {
                return {
                  ...c,
                  lastMessage: {
                    id: data.message.id,
                    senderId: data.message.senderId,
                    senderName: data.message.senderName,
                    text: data.message.text,
                    sentAt: data.message.sentAt,
                    attachmentType: data.message.attachment?.type ?? null,
                    status: data.message.status,
                    deliveredTo: data.message.deliveredTo,
                    readBy: data.message.readBy,
                  },
                  unreadCount: c.id === activeChatId ? 0 : (c.unreadCount || 0) + 1,
                  updatedAt: data.message.sentAt,
                }
              }
              return c
            })
          )
        } catch (err) {
          console.warn('[SSE] Error handling chat message event', err)
        }
      })

      eventSource.addEventListener('chat_update', (e: MessageEvent) => {
        try {
          const data = JSON.parse(e.data)
          if (data?.chatId === activeChatId) {
            refreshActiveChat()
          }
          refreshConversations()
        } catch {}
      })

      eventSource.addEventListener('typing', (e: MessageEvent) => {
        try {
          const data = JSON.parse(e.data)
          if (data?.chatId === activeChatId && data.facultyId !== currentFacultyId) {
            setTypingUsers(prev => {
              const without = prev.filter(u => u.facultyId !== data.facultyId)
              return data.isTyping ? [...without, { facultyId: data.facultyId, name: data.name }] : without
            })
          }
        } catch {}
      })
    } catch (err) {
      console.warn('[SSE] EventSource init failed, relying on fast polling', err)
    }

    return () => {
      if (eventSource) {
        eventSource.close()
      }
    }
  }, [activeChatId, currentFacultyId, refreshActiveChat, refreshConversations])

  // Periodic polling for conversations list (every 1.2s as fallback)
  useEffect(() => {
    const timer = setInterval(() => {
      refreshConversations()
    }, 1200)
    return () => clearInterval(timer)
  }, [refreshConversations])

  useEffect(() => {
    onActiveChatChange?.(Boolean(activeChatId))
    if (activeChatId) {
      refreshActiveChat()
      // Mark as read in local conversation list right away
      setConversations(prev =>
        prev.map(c => (c.id === activeChatId ? { ...c, unreadCount: 0 } : c))
      )
    } else {
      setActiveConversation(null)
      setActiveMessages([])
      setActiveMembers([])
      setTypingUsers([])
    }
  }, [activeChatId, refreshActiveChat, onActiveChatChange])

  // Fallback polling for active conversation messages and typing state (every 2.5s)
  useEffect(() => {
    if (!activeChatId) return
    const timer = setInterval(() => {
      refreshActiveChat()
      api.chat
        .getTyping(activeChatId)
        .then(res => setTypingUsers(res.typing || []))
        .catch(() => {})
    }, 2500)

    const onChatMsgReceived = () => {
      refreshActiveChat()
      refreshConversations()
    }
    window.addEventListener('scedular:chat-message-received', onChatMsgReceived)

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        refreshActiveChat()
        refreshConversations()
      }
    }
    document.addEventListener('visibilitychange', handleVisibility)

    return () => {
      clearInterval(timer)
      window.removeEventListener('scedular:chat-message-received', onChatMsgReceived)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [activeChatId, refreshActiveChat, refreshConversations])

  // 3. Actions
  const handleStartDirect = async (targetFacultyId: string) => {
    const res = await api.chat.direct(targetFacultyId)
    await refreshConversations()
    setActiveChatId(res.conversation.id)
  }

  const handleCreateGroup = async (name: string, memberIds: string[]) => {
    const res = await api.chat.createGroup({ name, memberIds })
    await refreshConversations()
    setActiveChatId(res.conversation.id)
  }

  const handleUpdateGroup = async (chatId: string, data: { name?: string; description?: string }) => {
    await api.chat.updateGroup(chatId, data)
    await Promise.all([refreshConversations(), refreshActiveChat()])
  }

  const handleAddMembers = async (chatId: string, memberIds: string[]) => {
    await api.chat.addMembers(chatId, memberIds)
    await Promise.all([refreshConversations(), refreshActiveChat()])
  }

  const handleRemoveMember = async (chatId: string, facultyId: string) => {
    await api.chat.removeMember(chatId, facultyId)
    await Promise.all([refreshConversations(), refreshActiveChat()])
  }

  const handleLeaveOrDelete = async (chatId: string) => {
    await api.chat.deleteConversation(chatId)
    setActiveChatId(null)
    await refreshConversations()
  }

  const handleSendMessage = async (data: {
    text?: string
    attachment?: any
    replyTo?: { id: string; senderName: string; text: string } | null
  }) => {
    if (!activeChatId) return

    const tempId = `temp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
    const nowIso = new Date().toISOString()
    const optimisticMessage: ChatMessage = {
      id: tempId,
      chatId: activeChatId,
      senderId: currentFacultyId,
      senderName: currentUserName,
      text: data.text || '',
      attachment: data.attachment || null,
      replyTo: data.replyTo
        ? {
            id: data.replyTo.id,
            senderName: data.replyTo.senderName,
            text: data.replyTo.text,
          }
        : null,
      reactions: {},
      starred: false,
      status: 'SENDING' as any,
      deliveredTo: {},
      readBy: {},
      sentAt: nowIso,
    }

    // Instant optimistic display (0ms WhatsApp-grade feedback)
    setActiveMessages(prev => [...prev, optimisticMessage])

    // Immediately update preview in conversation list
    setConversations(prev =>
      prev.map(c => {
        if (c.id === activeChatId) {
          return {
            ...c,
            lastMessage: {
              id: tempId,
              senderId: currentFacultyId,
              senderName: currentUserName,
              text: data.text || (data.attachment ? 'Sent an attachment' : ''),
              sentAt: nowIso,
              attachmentType: data.attachment?.type ?? null,
              status: 'SENDING' as any,
              deliveredTo: {},
              readBy: {},
            },
            updatedAt: nowIso,
          }
        }
        return c
      })
    )

    try {
      const res = await api.chat.sendMessage(activeChatId, data)
      setActiveMessages(prev => prev.map(m => (m.id === tempId ? res.message : m)))
      window.dispatchEvent(new CustomEvent('scedular:chat-message-received', { detail: res.message }))
      refreshConversations().catch(() => {})

      const recipientTitle =
        activeConversation?.type === 'GROUP'
          ? activeConversation.name
          : activeConversation?.otherMember?.name || 'Chat'
      sendChatNotification({
        title: `Message Posted · ${recipientTitle}`,
        body: data.text || (data.attachment ? 'Sent an attachment' : 'Message posted'),
        chatId: activeChatId,
        senderId: currentFacultyId,
        isSentByMe: true,
      }).catch(() => {})
    } catch (err: any) {
      setActiveMessages(prev => prev.filter(m => m.id !== tempId))
      notifyError(err, { message: 'Failed to send message' })
    }
  }

  const handleUploadAttachment = async (
    file: File,
    onProgress?: (progress: { percent: number; loaded: number; total: number }) => void
  ) => {
    return uploadToCloudinary(file, {
      contextId: activeChatId,
      onProgress,
    })
  }

  const handleForwardMessage = async (data: {
    messageId: string
    targetChatIds: string[]
    optionalNote?: string
  }) => {
    try {
      await api.chat.forwardMessage(data)
      await Promise.all([refreshConversations(), refreshActiveChat()])
      notifySuccess(
        `Forwarded message to ${data.targetChatIds.length} ${
          data.targetChatIds.length === 1 ? 'chat' : 'chats'
        }`
      )
    } catch (err: any) {
      notifyError(err, { message: 'Failed to forward message' })
    }
  }

  const handleReactMessage = async (messageId: string, emoji: string) => {
    if (!activeChatId) return
    try {
      const res = await api.chat.reactMessage(activeChatId, messageId, emoji)
      setActiveMessages(prev =>
        prev.map(m => (m.id === messageId ? { ...m, reactions: res.reactions } : m))
      )
    } catch (err) {
      console.warn('Failed to react to message', err)
    }
  }

  const handleStarMessage = async (messageId: string) => {
    if (!activeChatId) return
    try {
      const res = await api.chat.starMessage(activeChatId, messageId)
      setActiveMessages(prev =>
        prev.map(m => (m.id === messageId ? { ...m, starred: res.starred } : m))
      )
    } catch (err) {
      console.warn('Failed to star message', err)
    }
  }

  const handleDeleteMessage = async (messageId: string, forEveryone?: boolean) => {
    if (!activeChatId) return
    try {
      await api.chat.deleteMessage(activeChatId, messageId, forEveryone)
      if (forEveryone) {
        setActiveMessages(prev =>
          prev.map(m =>
            m.id === messageId
              ? {
                  ...m,
                  deletedForEveryone: true,
                  text: 'This message was deleted',
                  attachment: null,
                  reactions: {},
                }
              : m
          )
        )
      } else {
        setActiveMessages(prev => prev.filter(m => m.id !== messageId))
      }
      await refreshConversations()
    } catch (err: any) {
      notifyError(err, { message: 'Failed to delete message' })
    }
  }

  const handleTyping = (isTyping: boolean) => {
    if (!activeChatId) return
    api.chat.setTyping(activeChatId, isTyping).catch(() => {})
  }

  // Auto-remove statuses that expire after 24 hours
  useEffect(() => {
    const purgeExpired = () => {
      const now = Date.now()
      setNotices(prev => {
        const valid = prev.filter(n => {
          const exp = n.expiresAt ? new Date(n.expiresAt).getTime() : new Date(n.createdAt).getTime() + 86400000
          return exp > now
        })
        if (valid.length !== prev.length) {
          saveActiveNotices(valid)
          return valid
        }
        return prev
      })
    }
    const timer = setInterval(purgeExpired, 30000)
    return () => clearInterval(timer)
  }, [])

  const handlePostNotice = async (content: string) => {
    const now = Date.now()
    const newNotice: ChatNotice = {
      id: `n_${now}_${Math.random().toString(36).slice(2, 6)}`,
      authorId: currentFacultyId,
      authorName: currentUserName,
      authorDesignation: session?.user.designation || 'Faculty',
      content,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 86400000).toISOString(), // Strictly 24 hours from creation
      photoAt: null,
    }
    setNotices(prev => {
      const updated = [newNotice, ...prev.filter(n => new Date(n.expiresAt || n.createdAt).getTime() + 86400000 > now)]
      saveActiveNotices(updated)
      return updated
    })
  }

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[70vh] gap-3 text-white/50">
        <Loader2 size={32} className="animate-spin text-[color:var(--accent)]" />
        <span className="text-sm">Loading Chat...</span>
      </div>
    )
  }

  return (
    <div
      className={`scedular-chat flex flex-col overflow-hidden transition-all duration-200 border-0 bg-[#111b21] ${
        isFullscreen
          ? 'fixed inset-0 z-[100] h-[100dvh] w-full rounded-none border-0 shadow-none bg-[#111b21]'
          : 'h-full w-full rounded-none md:rounded-2xl border-0 shadow-2xl bg-[#111b21]'
      }`}
    >
      <div className="flex flex-1 h-full min-h-0 overflow-hidden relative">
        {/* Left Side: Inbox List (Visible on desktop always; visible on mobile when no active chat) */}
        {/* Left Side: Inbox List or New Chat Drawer */}
        <div
          className={`h-full w-full md:w-80 lg:w-96 shrink-0 md:flex flex-col relative overflow-hidden ${
            activeChatId ? 'hidden md:flex' : 'flex'
          }`}
        >
          {isNewChatOpen ? (
            <WhatsAppNewChatPanel
              teachers={teachers}
              currentFacultyId={currentFacultyId}
              currentUserName={currentUserName}
              onBack={() => setIsNewChatOpen(false)}
              onStartDirect={async id => {
                await handleStartDirect(id)
                setIsNewChatOpen(false)
              }}
              onCreateGroup={async (name, memberIds) => {
                await handleCreateGroup(name, memberIds)
                setIsNewChatOpen(false)
              }}
            />
          ) : (
            <ChatInbox
              conversations={conversations}
              activeChatId={activeChatId}
              currentFacultyId={currentFacultyId}
              currentUserName={currentUserName}
              notices={notices}
              teachers={teachers}
              isFullscreen={isFullscreen}
              preset={chatPreset}
              onToggleFullscreen={toggleFullscreen}
              onSelectChat={id => {
                setActiveChatId(id)
                const found = conversations.find(c => c.id === id)
                if (found) setActiveConversation(found)
                if (messagesCacheRef.current[id]) {
                  setActiveMessages(messagesCacheRef.current[id])
                }
              }}
              onOpenNewChat={() => setIsNewChatOpen(true)}
              onOpenStatusModal={() => setIsStatusModalOpen(true)}
            />
          )}
        </div>

        {/* Right Side: Conversation View (On mobile takes fixed full screen when active chat is chosen) */}
        <div
          className={`min-w-0 flex-col ${
            activeChatId
              ? 'fixed inset-0 z-50 flex flex-col w-full bg-[#0b141a] md:relative md:inset-auto md:z-auto md:h-full md:max-h-none md:flex-1 md:w-auto md:bg-transparent overflow-hidden'
              : 'hidden md:flex md:h-full md:flex-1'
          }`}
          style={
            activeChatId && typeof window !== 'undefined' && window.innerWidth < 768 && viewportHeight
              ? { height: `${viewportHeight}px`, maxHeight: `${viewportHeight}px` }
              : undefined
          }
        >
          {activeChatId && activeConversation ? (
            <ChatConversationView
              conversation={activeConversation}
              conversations={conversations}
              messages={activeMessages}
              members={activeMembers}
              currentFacultyId={currentFacultyId}
              currentUserName={currentUserName}
              isHod={session?.user.role === 'HOD'}
              preset={chatPreset}
              typingUsers={typingUsers}
              isFullscreen={isFullscreen}
              onToggleFullscreen={toggleFullscreen}
              onBack={handleCloseActiveChat}
              onSendMessage={handleSendMessage}
              onForwardMessage={handleForwardMessage}
              onReactMessage={handleReactMessage}
              onStarMessage={handleStarMessage}
              onDeleteMessage={handleDeleteMessage}
              onUploadAttachment={handleUploadAttachment}
              onDeleteConversation={handleLeaveOrDelete}
              onOpenGroupInfo={() => setIsGroupInfoOpen(true)}
              onTyping={handleTyping}
            />
          ) : (
            /* Desktop Empty State Placeholder (WhatsApp Web style) */
            <div className="hidden md:flex flex-col items-center justify-center h-full text-center p-8 select-none bg-[#222e35] text-white relative border-b-[6px] border-[#00a884]">
              <div className="w-24 h-24 rounded-full bg-[#111b21] flex items-center justify-center text-[#25d366] mb-6 shadow-xl ring-1 ring-white/10">
                <MessageSquare size={44} strokeWidth={1.8} />
              </div>
              <h3 className="text-2xl font-semibold mb-2 tracking-normal font-sans" style={{ color: '#ffffff' }}>
                SCEDULAR for Web
              </h3>
              <p className="text-sm max-w-md leading-relaxed mb-6 font-sans" style={{ color: '#ffffff' }}>
                Send and receive real-time messages with faculty colleagues, mentors, and subject coordinators securely.
              </p>
              <button
                onClick={() => setIsNewChatOpen(true)}
                className="px-6 py-2.5 rounded-full bg-[#00a884] hover:bg-[#02906f] text-[#111b21] font-semibold text-sm shadow-md transition active:scale-95"
              >
                Start a New Chat
              </button>

              <div className="absolute bottom-8 flex items-center gap-1.5 text-xs" style={{ color: '#ffffff' }}>
                <Lock size={12} className="text-[#25d366]" />
                <span style={{ color: '#ffffff' }}>End-to-end encrypted</span>
              </div>
            </div>
          )}
        </div>
      </div>

      {isGroupInfoOpen && activeConversation && (
        <GroupInfoModal
          isOpen={isGroupInfoOpen}
          onClose={() => setIsGroupInfoOpen(false)}
          conversation={activeConversation}
          members={activeMembers}
          messages={activeMessages}
          currentFacultyId={currentFacultyId}
          allTeachers={teachers}
          onUpdateGroup={handleUpdateGroup}
          onAddMembers={handleAddMembers}
          onRemoveMember={handleRemoveMember}
          onLeaveGroup={handleLeaveOrDelete}
        />
      )}

      <ChatStatusModal
        isOpen={isStatusModalOpen}
        onClose={() => setIsStatusModalOpen(false)}
        currentFacultyId={currentFacultyId}
        currentUserName={currentUserName}
        notices={notices}
        onPostNotice={handlePostNotice}
      />
    </div>
  )
}
