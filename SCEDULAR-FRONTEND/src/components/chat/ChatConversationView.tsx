import { useState, useEffect, useRef, useMemo } from 'react'
import {
  ArrowLeft,
  Users,
  Search,
  Paperclip,
  Send,
  Smile,
  Mic,
  X,
  Check,
  CheckCheck,
  Clock,
  ChevronDown,
  Download,
  Reply,
  Copy,
  Trash2,
  FileText,
  FileSpreadsheet,
  FileArchive,
  File,
  MoreVertical,
  Info,
  Maximize2,
  Minimize2,
  Loader2,
  UploadCloud,
  CornerUpRight,
  Star,
  Ban,
  SmilePlus,
  GraduationCap,
  Building2,
  AlertCircle,
  User,
  Palette,
  ChevronLeft,
  Sparkles,
  Volume2,
  VolumeX,
  Image as ImageIcon,
} from 'lucide-react'
import {
  playTypingSound,
  playSendSound,
  isChatSoundEnabled,
  toggleChatSound,
} from './chatAudio'
import type {
  ChatConversationItem,
  ChatMessage,
  ChatMemberProfile,
  ChatTeacher,
} from '../../types'
import { api } from '../../api'
import Avatar from '../Avatar'
import ChatImageViewer from './ChatImageViewer'
import ChatForwardModal from './ChatForwardModal'
import ContactProfileModal from './ContactProfileModal'
import ChatAiDraftModal from './ChatAiDraftModal'
import ChatMediaDocsModal from './ChatMediaDocsModal'
import { WhatsAppDoodleBg } from './WhatsAppDoodleBg'
import { isMentorGroup, isDeptGroup } from './ChatInbox'
import type { ChatAppearancePreset } from './chatTheme'
import { isMessageReadByAll, getMessageDeliveryState, formatWhatsAppLastSeen } from './chatReadReceipt'

interface ChatConversationViewProps {
  conversation: ChatConversationItem
  conversations?: ChatConversationItem[]
  messages: ChatMessage[]
  members: ChatMemberProfile[]
  currentFacultyId: string
  currentUserName: string
  isHod?: boolean
  typingUsers: { facultyId: string; name: string }[]
  isFullscreen?: boolean
  preset?: ChatAppearancePreset
  onOpenAppearanceModal?: () => void
  onToggleFullscreen?: () => void
  onBack: () => void
  onSendMessage: (data: {
    text?: string
    attachment?: any
    replyTo?: { id: string; senderName: string; text: string } | null
  }) => Promise<void>
  onForwardMessage?: (data: { messageId: string; targetChatIds: string[]; optionalNote?: string }) => Promise<void>
  onReactMessage?: (messageId: string, emoji: string) => Promise<void>
  onStarMessage?: (messageId: string) => Promise<void>
  onDeleteMessage?: (messageId: string, forEveryone?: boolean) => Promise<void>
  onUploadAttachment: (
    file: File,
    onProgress?: (progress: { percent: number; loaded: number; total: number }) => void
  ) => Promise<any>
  onDeleteConversation: (chatId: string) => Promise<void>
  onOpenGroupInfo: () => void
  onTyping: (isTyping: boolean) => void
}

const QUICK_REACTIONS = ['👍', '❤️', '👏', '🙏', '✅', '💡']

const COMMON_EMOJIS = [
  '👍', '🙏', '👏', '✅', '😊', '🎉', '❤️', '🔥', '☕', '📚', '💡', '🎓',
  '👌', '🙌', '💯', '✨', '🤝', '💪', '⏰', '📌', '🚀', '⭐', '📝', '💼'
]

function getFileBadge(filename: string, mimeType?: string) {
  const ext = filename.split('.').pop()?.toLowerCase() || ''
  if (['pdf'].includes(ext) || mimeType === 'application/pdf') {
    return {
      label: 'PDF',
      color: 'bg-red-500/20 text-red-400 border-red-500/30',
      icon: FileText,
    }
  }
  if (['doc', 'docx'].includes(ext) || mimeType?.includes('word')) {
    return {
      label: 'DOC',
      color: 'bg-blue-500/20 text-blue-400 border-blue-500/30',
      icon: FileText,
    }
  }
  if (['xls', 'xlsx', 'csv'].includes(ext) || mimeType?.includes('sheet') || mimeType?.includes('csv')) {
    return {
      label: 'XLS',
      color: 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30',
      icon: FileSpreadsheet,
    }
  }
  if (['ppt', 'pptx'].includes(ext) || mimeType?.includes('presentation')) {
    return {
      label: 'PPT',
      color: 'bg-amber-500/20 text-amber-400 border-amber-500/30',
      icon: FileText,
    }
  }
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) {
    return {
      label: 'ZIP',
      color: 'bg-purple-500/20 text-purple-400 border-purple-500/30',
      icon: FileArchive,
    }
  }
  return {
    label: ext.toUpperCase() || 'FILE',
    color: 'bg-white/10 text-white/80 border-white/15',
    icon: File,
  }
}

export default function ChatConversationView({
  conversation,
  conversations,
  messages,
  members,
  currentFacultyId,
  currentUserName,
  isHod,
  typingUsers,
  isFullscreen,
  preset = 'whatsapp',
  onOpenAppearanceModal,
  onToggleFullscreen,
  onBack,
  onSendMessage,
  onForwardMessage,
  onReactMessage,
  onStarMessage,
  onDeleteMessage,
  onUploadAttachment,
  onDeleteConversation,
  onOpenGroupInfo,
  onTyping,
}: ChatConversationViewProps) {
  const [inputText, setInputText] = useState('')
  const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null)
  const [forwardingMessage, setForwardingMessage] = useState<ChatMessage | null>(null)
  const [deletingMessage, setDeletingMessage] = useState<ChatMessage | null>(null)
  const [activeActionMsgId, setActiveActionMsgId] = useState<string | null>(null)
  const [showEmojiPicker, setShowEmojiPicker] = useState(false)
  const [showSearch, setShowSearch] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [showMenu, setShowMenu] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [uploadingName, setUploadingName] = useState<string | null>(null)
  const [uploadPercent, setUploadPercent] = useState<number>(0)
  const [downloadingId, setDownloadingId] = useState<string | null>(null)
  const [isDragging, setIsDragging] = useState(false)
  const [sending, setSending] = useState(false)
  const [lightboxImage, setLightboxImage] = useState<{ src: string; title: string } | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [isContactProfileOpen, setIsContactProfileOpen] = useState(false)
  const [isAiDraftModalOpen, setIsAiDraftModalOpen] = useState(false)
  const [isMediaDocsModalOpen, setIsMediaDocsModalOpen] = useState(false)
  const [mediaDocsInitialTab, setMediaDocsInitialTab] = useState<'media' | 'docs' | 'links' | 'starred'>('media')
  const [viewportHeight, setViewportHeight] = useState<number | null>(null)
  const [isKeyboardOpen, setIsKeyboardOpen] = useState(false)
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => isChatSoundEnabled())

  // Sync sound toggle with global events
  useEffect(() => {
    const handleSoundToggled = (e: any) => {
      setSoundEnabled(Boolean(e.detail))
    }
    window.addEventListener('scedular:chat-sound-toggled', handleSoundToggled)
    return () => window.removeEventListener('scedular:chat-sound-toggled', handleSoundToggled)
  }, [])

  // Dynamically track mobile on-screen keyboard using Visual Viewport API
  useEffect(() => {
    if (typeof window === 'undefined') return
    const updateViewport = () => {
      const vv = window.visualViewport
      if (vv) {
        setViewportHeight(vv.height)
        const kbActive = vv.height < window.innerHeight - 80
        setIsKeyboardOpen(kbActive)
        if (kbActive) {
          setTimeout(() => {
            scrollToBottom('smooth')
          }, 80)
        }
      } else {
        setViewportHeight(window.innerHeight)
        setIsKeyboardOpen(false)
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

  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const typingTimerRef = useRef<any>(null)

  // Smart WhatsApp-grade scroll lock refs:
  const isAtBottomRef = useRef(true)
  const prevChatIdRef = useRef<string | null>(null)
  const prevMessagesLengthRef = useRef(messages.length)
  const [showScrollBottom, setShowScrollBottom] = useState(false)

  const scrollToBottom = (behavior: ScrollBehavior = 'smooth') => {
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTo({
        top: scrollContainerRef.current.scrollHeight,
        behavior,
      })
    } else {
      messagesEndRef.current?.scrollIntoView({ behavior })
    }
    isAtBottomRef.current = true
    setShowScrollBottom(false)
  }

  const handleContainerScroll = () => {
    const el = scrollContainerRef.current
    if (!el) return
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    const isBottom = distanceFromBottom < 90
    isAtBottomRef.current = isBottom
    setShowScrollBottom(!isBottom)
  }

  // When switching conversation: jump to bottom once
  useEffect(() => {
    if (conversation.id !== prevChatIdRef.current) {
      prevChatIdRef.current = conversation.id
      isAtBottomRef.current = true
      setShowScrollBottom(false)
      setTimeout(() => {
        scrollToBottom('auto')
      }, 50)
    }
  }, [conversation.id])

  // Smart WhatsApp-grade scroll behavior:
  // - Auto-scroll on initial load
  // - Auto-scroll when user sends a new message
  // - Auto-scroll when live chat is already at the bottom
  // - NEVER pull down when user has intentionally scrolled up to read past history!
  useEffect(() => {
    const prevLen = prevMessagesLengthRef.current
    prevMessagesLengthRef.current = messages.length

    if (prevLen === 0 && messages.length > 0) {
      scrollToBottom('auto')
      return
    }

    if (messages.length > 0) {
      const lastMsg = messages[messages.length - 1]
      const isSentByMe = lastMsg?.senderId === currentFacultyId
      if (isAtBottomRef.current || isSentByMe) {
        scrollToBottom('smooth')
      }
    }
  }, [messages, currentFacultyId])

  const isGroup = conversation.type === 'GROUP'
  // Look up other member from conversation, members list, or direct
  const otherMember = useMemo(() => {
    if (conversation.otherMember) return conversation.otherMember
    if (members && members.length > 0) {
      const found = members.find(m => m.id !== currentFacultyId)
      if (found) return found
    }
    return null
  }, [conversation.otherMember, members, currentFacultyId])

  const title = isGroup ? (conversation.name || 'Group Chat') : (otherMember?.name || 'Faculty Member')

  // Auto-expand textarea height up to 160px dynamically for multi-line messages
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    const newHeight = Math.min(Math.max(el.scrollHeight, 42), 160)
    el.style.height = `${newHeight}px`
  }, [inputText])

  // Broadcast typing indicator with debounce & play tactile typing click
  const handleTextChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value
    if (val !== inputText) {
      playTypingSound()
    }
    setInputText(val)

    if (typingTimerRef.current) clearTimeout(typingTimerRef.current)
    if (val.trim()) {
      onTyping(true)
      typingTimerRef.current = setTimeout(() => {
        onTyping(false)
      }, 3500)
    } else {
      onTyping(false)
    }
  }

  const handleSend = async () => {
    const text = inputText.trim()
    if (!text && !uploading) return

    // Play instant WhatsApp send swoosh-pop sound
    playSendSound()

    setSending(true)
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current)
    onTyping(false)

    try {
      await onSendMessage({
        text,
        replyTo: replyingTo
          ? {
              id: replyingTo.id,
              senderName: replyingTo.senderName,
              text: replyingTo.text || (replyingTo.attachment ? 'Attachment' : ''),
            }
          : null,
      })
      setInputText('')
      if (textareaRef.current) {
        textareaRef.current.style.height = '42px'
      }
      setReplyingTo(null)
      setShowEmojiPicker(false)
    } finally {
      setSending(false)
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Detect mobile touch devices (Android / iOS soft keyboard Enter/Return key)
    const isMobileDevice =
      typeof window !== 'undefined' &&
      ('ontouchstart' in window ||
        navigator.maxTouchPoints > 0 ||
        window.innerWidth < 768 ||
        /Android|iPhone|iPad|iPod|webOS|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent))

    if (e.key === 'Enter') {
      if (isMobileDevice) {
        // In mobile: Return/Enter key moves to the next line without sending
        playTypingSound()
        return
      }

      // In desktop: Enter sends, Shift+Enter or Ctrl+Enter moves to next line
      if (!e.shiftKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault()
        handleSend()
        return
      }
    } else if (e.key.length === 1 || e.key === 'Backspace' || e.key === 'Delete') {
      playTypingSound()
    }
  }

  const [isListening, setIsListening] = useState(false)
  const recognitionRef = useRef<any>(null)

  const handleMicClick = () => {
    const SpeechRecognition =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
    if (!SpeechRecognition) {
      alert('Voice dictation is supported on Chrome, Edge, Safari and modern mobile browsers.')
      return
    }

    if (isListening) {
      try {
        recognitionRef.current?.stop()
      } catch {}
      setIsListening(false)
      return
    }

    try {
      const recognition = new SpeechRecognition()
      recognition.continuous = false
      recognition.interimResults = true
      recognition.lang = 'en-US'

      recognition.onstart = () => {
        setIsListening(true)
      }

      recognition.onresult = (event: any) => {
        const transcript = Array.from(event.results)
          .map((result: any) => (result as any)[0].transcript)
          .join('')
        if (transcript) {
          setInputText(prev => (prev ? `${prev} ${transcript}` : transcript))
        }
      }

      recognition.onerror = () => {
        setIsListening(false)
      }

      recognition.onend = () => {
        setIsListening(false)
      }

      recognitionRef.current = recognition
      recognition.start()
    } catch {
      setIsListening(false)
    }
  }

  // Pending attachment for confirmation & preview before sending (WhatsApp style)
  const [pendingMedia, setPendingMedia] = useState<{
    file: File
    previewUrl: string | null
    isImage: boolean
    caption: string
  } | null>(null)

  const openMediaPreview = (file: File) => {
    const isImage = file.type.startsWith('image/')
    const previewUrl = isImage ? URL.createObjectURL(file) : null
    setPendingMedia({
      file,
      previewUrl,
      isImage,
      caption: inputText.trim(),
    })
  }

  const cancelMediaPreview = () => {
    if (pendingMedia?.previewUrl) {
      URL.revokeObjectURL(pendingMedia.previewUrl)
    }
    setPendingMedia(null)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const handleConfirmSendMedia = async () => {
    if (!pendingMedia) return
    const file = pendingMedia.file
    const caption = pendingMedia.caption.trim()
    cancelMediaPreview()

    setUploading(true)
    setUploadingName(file.name)
    setUploadPercent(0)
    try {
      const attachment = await onUploadAttachment(file, p => {
        setUploadPercent(p.percent)
      })
      await onSendMessage({
        text: caption,
        attachment,
        replyTo: replyingTo
          ? {
              id: replyingTo.id,
              senderName: replyingTo.senderName,
              text: replyingTo.text || '',
            }
          : null,
      })
      setInputText('')
      if (textareaRef.current) textareaRef.current.style.height = '42px'
      setReplyingTo(null)
    } catch (err: any) {
      alert(err?.message || 'Failed to send file')
    } finally {
      setUploading(false)
      setUploadingName(null)
      setUploadPercent(0)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) openMediaPreview(file)
  }

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (e.clipboardData.files && e.clipboardData.files.length > 0) {
      e.preventDefault()
      const file = e.clipboardData.files[0]
      openMediaPreview(file)
    }
  }

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(true)
  }

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(false)
  }

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(false)
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const file = e.dataTransfer.files[0]
      openMediaPreview(file)
    }
  }

  const handleDownloadAttachment = async (e: React.MouseEvent, attachment: any) => {
    e.preventDefault()
    e.stopPropagation()
    if (!attachment) return
    setDownloadingId(attachment.id)

    // Track access timestamp in Neon Postgres
    if (attachment.id) {
      api.attachments.trackAccess(attachment.id)
    }

    try {
      await api.chat.downloadAttachment(attachment.url, attachment.name, attachment.id)
    } catch (err) {
      console.error('Download error:', err)
      alert('Unable to download file. Please check server logs.')
    } finally {
      setDownloadingId(null)
    }
  }

  const handleCopyText = (msg: ChatMessage) => {
    if (!msg.text) return
    navigator.clipboard.writeText(msg.text)
    setCopiedId(msg.id)
    setTimeout(() => setCopiedId(null), 2000)
  }

  const scrollToMessage = (replyId: string) => {
    const el = document.getElementById(`msg-${replyId}`)
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      el.classList.add('ring-2', 'ring-[color:var(--accent)]', 'rounded-2xl', 'transition-all', 'duration-500')
      setTimeout(() => {
        el.classList.remove('ring-2', 'ring-[color:var(--accent)]')
      }, 1800)
    }
  }

  const handleForwardSubmit = async (targetChatIds: string[], optionalNote?: string) => {
    if (!forwardingMessage) return
    await onForwardMessage?.({
      messageId: forwardingMessage.id,
      targetChatIds,
      optionalNote,
    })
  }

  const handleDeleteChat = async () => {
    if (!window.confirm('Clear and delete this conversation?')) return
    await onDeleteConversation(conversation.id)
  }

  // Group messages by calendar day for separator pills
  const groupedMessages = useMemo(() => {
    const groups: { dateLabel: string; items: ChatMessage[] }[] = []
    let currentLabel = ''
    let currentList: ChatMessage[] = []

    const q = searchQuery.trim().toLowerCase()
    const list = q
      ? messages.filter(m => m.text && m.text.toLowerCase().includes(q))
      : messages

    list.forEach(m => {
      try {
        const d = new Date(m.sentAt)
        const now = new Date()
        let label = d.toLocaleDateString('en-IN', {
          day: 'numeric',
          month: 'short',
          year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined,
        })
        if (d.toDateString() === now.toDateString()) label = 'Today'
        const yesterday = new Date(now)
        yesterday.setDate(now.getDate() - 1)
        if (d.toDateString() === yesterday.toDateString()) label = 'Yesterday'

        if (label !== currentLabel) {
          if (currentList.length > 0) {
            groups.push({ dateLabel: currentLabel, items: currentList })
          }
          currentLabel = label
          currentList = [m]
        } else {
          currentList.push(m)
        }
      } catch {
        currentList.push(m)
      }
    })

    if (currentList.length > 0) {
      groups.push({ dateLabel: currentLabel, items: currentList })
    }

    return groups
  }, [messages, searchQuery])

  // Subtitle (designation + online status like WhatsApp)
  const conversationSubtitle = useMemo(() => {
    if (typingUsers.length > 0) {
      if (isGroup) {
        const names = typingUsers.map(u => u.name.split(' ')[0]).join(', ')
        return `${names} typing...`
      }
      return 'Typing...'
    }
    if (isGroup) {
      return `${members.length} members`
    }
    const des = otherMember?.designation || 'Faculty'
    if (otherMember?.isOnline) {
      return `${des} · Online`
    }
    return formatWhatsAppLastSeen(false, otherMember?.lastSeenAt, des)
  }, [typingUsers, isGroup, members.length, otherMember])

  return (
    <div
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="flex flex-col w-full h-full min-h-0 flex-1 relative overflow-hidden select-text bg-[#0b141a] text-[#e9edef]"
      style={{
        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
        height: '100%',
        maxHeight: '100%',
      }}
    >
      {/* WhatsApp Doodle Wallpaper Pattern */}
      <WhatsAppDoodleBg />

      {/* Drag & Drop Visual Overlay */}
      {isDragging && (
        <div
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className="absolute inset-0 z-40 bg-black/85 backdrop-blur-md flex flex-col items-center justify-center gap-3 border-2 border-dashed border-[#00a884] m-2 rounded-2xl animate-fadeIn pointer-events-auto"
        >
          <div className="w-16 h-16 rounded-full bg-[#00a884]/20 text-[#00a884] flex items-center justify-center">
            <UploadCloud size={32} />
          </div>
          <p className="text-sm font-700 text-white">Drop file to preview & send</p>
        </div>
      )}

      {/* Top Conversation Header */}
      <div
        className="px-3 sm:px-4 py-2.5 sm:py-3 flex items-center justify-between z-20 shrink-0 border-b border-[#222e35] bg-[#1f2c34] text-[#e9edef]"
        style={{ paddingTop: 'max(0.6rem, env(safe-area-inset-top))' }}
      >
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          {/* Back button (return option) - always visible */}
          <button
            onClick={onBack}
            className="p-2 -ml-1.5 rounded-full transition active:scale-95 flex items-center gap-1 shrink-0 text-white hover:text-[#00a884] hover:bg-white/10"
            title="Return to chats"
            aria-label="Back to conversations"
          >
            <ArrowLeft size={20} className="text-white hover:text-[#00a884]" />
          </button>

          {/* Avatar & Title (clickable to view profile/group info) */}
          <div
            onClick={isGroup ? onOpenGroupInfo : () => setIsContactProfileOpen(true)}
            className="flex items-center gap-2.5 sm:gap-3 min-w-0 cursor-pointer group"
          >
            <div className="relative shrink-0">
              {isGroup ? (
                <div
                  className={`w-9 h-9 sm:w-10 sm:h-10 rounded-2xl flex items-center justify-center shadow ring-1 ring-white/20 ${
                    isMentorGroup(conversation)
                      ? 'bg-gradient-to-br from-teal-900/60 to-emerald-950/80 text-teal-300 ring-teal-500/30'
                      : isDeptGroup(conversation)
                      ? 'bg-gradient-to-br from-blue-900/60 to-indigo-950/80 text-blue-300 ring-blue-500/30'
                      : 'bg-gradient-to-br from-[var(--ink-800)] to-[var(--ink-900)] text-[color:var(--accent)]'
                  }`}
                >
                  {isMentorGroup(conversation) ? (
                    <GraduationCap size={19} className="text-teal-300" />
                  ) : isDeptGroup(conversation) ? (
                    <Building2 size={19} className="text-blue-300" />
                  ) : (
                    <Users size={19} />
                  )}
                </div>
              ) : (
                <div className="relative">
                  <Avatar
                    id={otherMember?.id || 'direct'}
                    name={title}
                    photoAt={otherMember?.photoAt ? String(otherMember.photoAt) : null}
                    size={38}
                  />
                  {otherMember?.isOnline && (
                    <span className="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full ring-2 bg-[#00a884] ring-[#1f2c34]" title="Online" />
                  )}
                </div>
              )}
            </div>

            <div className="min-w-0">
              <div className="flex items-center gap-1.5 min-w-0">
                <h2 className="text-[16px] sm:text-[17px] font-bold truncate tracking-tight text-white group-hover:text-[#25d366] transition">
                  {title}
                </h2>
                {isMentorGroup(conversation) && (
                  <span className="px-1.5 py-0.2 rounded text-[10px] font-700 bg-teal-500/20 text-teal-300 border border-teal-500/30 shrink-0">
                    Mentor
                  </span>
                )}
                {isDeptGroup(conversation) && (
                  <span className="px-1.5 py-0.2 rounded text-[10px] font-700 bg-blue-500/20 text-blue-300 border border-blue-500/30 shrink-0">
                    All Faculty
                  </span>
                )}
              </div>
              <p
                className={`text-[12.5px] truncate font-medium ${
                  typingUsers.length > 0
                    ? 'text-[#25d366] font-semibold animate-pulse'
                    : 'text-white/85'
                }`}
              >
                {conversationSubtitle}
              </p>
            </div>
          </div>
        </div>

        {/* Action icons */}
        <div className="flex items-center gap-1">
          <button
            onClick={() => {
              const next = toggleChatSound()
              setSoundEnabled(next)
            }}
            className={`p-2 rounded-xl transition ${
              soundEnabled ? 'text-[#00a884] hover:bg-white/10' : 'text-white/40 hover:text-white hover:bg-white/10'
            }`}
            title={soundEnabled ? 'Chat sounds ON (Click to mute)' : 'Chat sounds MUTED (Click to unmute)'}
            aria-label="Toggle chat sounds"
          >
            {soundEnabled ? <Volume2 size={18} /> : <VolumeX size={18} />}
          </button>

          {onToggleFullscreen && (
            <button
              onClick={onToggleFullscreen}
              className="p-2 rounded-xl text-white/90 hover:text-white hover:bg-white/10 transition"
              title={isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
              aria-label={isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
            >
              {isFullscreen ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
            </button>
          )}

          <button
            onClick={() => setShowSearch(s => !s)}
            className={`p-2 rounded-xl transition ${
              showSearch ? 'bg-white/20 text-white' : 'text-white/90 hover:text-white hover:bg-white/10'
            }`}
            title="Search in chat"
            aria-label="Search in chat"
          >
            <Search size={18} />
          </button>

          {isGroup && (
            <button
              onClick={onOpenGroupInfo}
              className="p-2 rounded-xl text-white/90 hover:text-white hover:bg-white/10 transition"
              title="Group info"
              aria-label="Group info"
            >
              <Info size={18} />
            </button>
          )}

          <div className="relative">
            <button
              onClick={() => setShowMenu(m => !m)}
              className="p-2 rounded-xl text-white/90 hover:text-white hover:bg-white/10 transition"
              title="Menu"
              aria-label="Menu"
            >
              <MoreVertical size={18} />
            </button>

            {showMenu && (
              <div
                className="absolute right-0 top-full mt-1.5 w-52 rounded-2xl bg-[#233138] shadow-2xl border border-white/10 p-1.5 z-30 animate-fadeIn"
                onClick={() => setShowMenu(false)}
              >
                {!isGroup && (
                  <button
                    onClick={() => setIsContactProfileOpen(true)}
                    className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-medium text-white/95 hover:bg-white/10 transition text-left"
                  >
                    <User size={15} className="text-[#00a884]" /> Contact info
                  </button>
                )}
                {isGroup && (
                  <button
                    onClick={onOpenGroupInfo}
                    className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-medium text-white/95 hover:bg-white/10 transition text-left"
                  >
                    <Users size={15} className="text-[#00a884]" /> Group details
                  </button>
                )}
                <button
                  onClick={() => {
                    setMediaDocsInitialTab('media')
                    setIsMediaDocsModalOpen(true)
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-medium text-white/95 hover:bg-white/10 transition text-left"
                >
                  <ImageIcon size={15} className="text-[#00a884]" /> Media, links, and docs
                </button>
                <button
                  onClick={() => {
                    setMediaDocsInitialTab('starred')
                    setIsMediaDocsModalOpen(true)
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-medium text-white/95 hover:bg-white/10 transition text-left"
                >
                  <Star size={15} className="text-amber-400 fill-amber-400" /> Starred messages
                </button>
                <button
                  onClick={() => setIsAiDraftModalOpen(true)}
                  className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-medium text-white/95 hover:bg-white/10 transition text-left"
                >
                  <Sparkles size={15} className="text-[#00a884]" /> Draft with AI
                </button>
                <button
                  onClick={() => setShowSearch(s => !s)}
                  className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-medium text-white/90 hover:bg-white/10 transition text-left"
                >
                  <Search size={15} className="text-[#8696a0]" /> Search messages
                </button>
                <div className="my-1 border-t border-white/10" />
                <button
                  onClick={handleDeleteChat}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs text-red-400 hover:bg-red-500/10 transition text-left"
                >
                  <Trash2 size={14} /> Delete conversation
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* In-chat Search Bar */}
      {showSearch && (
        <div className="px-4 py-2 border-b border-white/10 bg-white/5 backdrop-blur-md flex items-center gap-2 animate-fadeIn z-10">
          <Search size={15} className="text-white/40" />
          <input
            type="text"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder="Search messages..."
            className="flex-1 bg-transparent text-white text-xs placeholder-white/40 focus:outline-none"
            autoFocus
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className="p-1 rounded text-white/40 hover:text-white"
            >
              <X size={14} />
            </button>
          )}
        </div>
      )}

      {/* Messages Scroll Feed */}
      <div
        ref={scrollContainerRef}
        onScroll={handleContainerScroll}
        className="flex-1 overflow-y-auto min-h-0 glass-scrollarea px-3 sm:px-4 py-3 sm:py-4 space-y-3 sm:space-y-4 relative z-10 overscroll-contain"
      >
        {groupedMessages.length === 0 ? (
          <div className="text-center py-16 text-white/50 text-xs">
            {searchQuery ? 'No matching messages found' : 'No messages here yet. Say hello!'}
          </div>
        ) : (
          groupedMessages.map((group, gIdx) => (
            <div key={gIdx} className="space-y-3">
              {/* Date Separator Pill */}
              <div className="flex justify-center">
                <span className="px-3.5 py-1.5 rounded-full bg-[#182229] backdrop-blur-md text-[12px] font-semibold text-white shadow-sm border border-white/15 select-none">
                  {group.dateLabel}
                </span>
              </div>

              {/* Message items */}
              {group.items.map((msg, mIdx) => {
                const isSentByMe = msg.senderId === currentFacultyId
                const isSystem = msg.senderId === 'SYSTEM'
                const prevMsg = mIdx > 0 ? group.items[mIdx - 1] : null
                const nextMsg = mIdx < group.items.length - 1 ? group.items[mIdx + 1] : null
                const isConsecutiveSameSender = prevMsg && prevMsg.senderId === msg.senderId && !prevMsg.deletedForEveryone
                const isLastInSenderGroup = !nextMsg || nextMsg.senderId !== msg.senderId || nextMsg.deletedForEveryone

                if (isSystem) {
                  return (
                    <div key={msg.id} className="flex justify-center my-2 px-2">
                      <span className="px-3.5 py-1.5 rounded-2xl bg-[#182229] text-[12px] font-medium text-white/95 italic text-center max-w-md max-h-32 overflow-y-auto glass-scrollarea block leading-relaxed shadow-sm border border-white/15">
                        {msg.text}
                      </span>
                    </div>
                  )
                }

                const hasReactedToAny = msg.reactions && Object.values(msg.reactions).some(ids => ids.includes(currentFacultyId))

                return (
                  <div
                    key={msg.id}
                    id={`msg-${msg.id}`}
                    onClick={() => setActiveActionMsgId(prev => (prev === msg.id ? null : msg.id))}
                    className={`flex flex-col group relative transition-all duration-300 ${
                      isSentByMe ? 'items-end' : 'items-start'
                    }`}
                  >
                    {/* Hover & Tap actions pill (WhatsApp style) */}
                    {!msg.deletedForEveryone && (
                      <div
                        className={`absolute -top-7 ${
                          isSentByMe ? 'right-2' : 'left-2'
                        } ${
                          activeActionMsgId === msg.id ? 'flex' : 'hidden group-hover:flex'
                        } items-center gap-0.5 p-1 rounded-xl bg-[#233138] shadow-xl border border-white/10 z-20 animate-fadeIn backdrop-blur-md`}
                      >
                        {/* Quick Reaction Bar */}
                        <div className="flex items-center gap-0.5 pr-1 border-r border-white/15">
                          {QUICK_REACTIONS.map(emoji => {
                            const reacted = msg.reactions?.[emoji]?.includes(currentFacultyId)
                            return (
                              <button
                                key={emoji}
                                type="button"
                                onClick={() => onReactMessage?.(msg.id, emoji)}
                                className={`w-6 h-6 flex items-center justify-center rounded-lg text-xs transition active:scale-90 ${
                                  reacted ? 'bg-[#00a884]/30 ring-1 ring-[#00a884]' : 'hover:bg-white/15'
                                }`}
                                title={`React ${emoji}`}
                              >
                                {emoji}
                              </button>
                            )
                          })}
                        </div>

                        {/* Forward Message */}
                        <button
                          type="button"
                          onClick={() => setForwardingMessage(msg)}
                          className="p-1 rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition"
                          title="Forward message"
                          aria-label="Forward message"
                        >
                          <CornerUpRight size={13} />
                        </button>

                        {/* Reply */}
                        <button
                          type="button"
                          onClick={() => setReplyingTo(msg)}
                          className="p-1 rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition"
                          title="Reply"
                          aria-label="Reply"
                        >
                          <Reply size={13} />
                        </button>

                        {/* Star / Unstar */}
                        <button
                          type="button"
                          onClick={() => onStarMessage?.(msg.id)}
                          className={`p-1 rounded-lg hover:bg-white/10 transition ${
                            msg.starred ? 'text-amber-400' : 'text-white/70 hover:text-white'
                          }`}
                          title={msg.starred ? 'Unstar message' : 'Star message'}
                          aria-label="Star message"
                        >
                          <Star size={13} className={msg.starred ? 'fill-amber-400' : ''} />
                        </button>

                        {/* Copy text */}
                        {msg.text && (
                          <button
                            type="button"
                            onClick={() => handleCopyText(msg)}
                            className="p-1 rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition"
                            title="Copy text"
                            aria-label="Copy text"
                          >
                            {copiedId === msg.id ? (
                              <Check size={13} className="text-[#00a884]" />
                            ) : (
                              <Copy size={13} />
                            )}
                          </button>
                        )}

                        {/* Delete message */}
                        <button
                          type="button"
                          onClick={() => setDeletingMessage(msg)}
                          className="p-1 rounded-lg text-white/70 hover:text-rose-400 hover:bg-rose-500/15 transition"
                          title="Delete message"
                          aria-label="Delete message"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    )}

                    {/* Bubble */}
                    <div
                      className={`max-w-[85%] sm:max-w-[70%] relative transition-all ${
                        isSentByMe
                          ? 'bg-[#005c4b] border border-[#005c4b] text-[#e9edef] rounded-2xl rounded-tr-xs px-4 py-2.5 shadow-md mt-2'
                          : 'bg-[#202c33] border border-[#202c33] text-[#e9edef] rounded-2xl rounded-tl-xs px-4 py-2.5 shadow-md mt-2'
                      }`}
                    >
                      {/* WhatsApp-style Forwarded Indicator */}
                      {msg.isForwarded && (
                        <div className="flex items-center gap-1.5 text-[12.5px] italic mb-1.5 font-bold select-none text-[#25d366]">
                          <CornerUpRight size={14} className="text-[#25d366] shrink-0" />
                          <span>Forwarded</span>
                          {msg.forwardedFrom?.senderName && (
                            <span className="text-white not-italic text-[12px] font-medium">
                              · from {msg.forwardedFrom.senderName}
                            </span>
                          )}
                        </div>
                      )}

                      {/* Sender name for group chats */}
                      {isGroup && !isSentByMe && (
                        <p className="text-[13.5px] font-bold text-[#53bdeb] mb-1">
                          {msg.senderName}
                        </p>
                      )}

                      {/* Replying quote preview block */}
                      {msg.replyTo && !msg.deletedForEveryone && (
                        <div
                          onClick={() => scrollToMessage(msg.replyTo!.id)}
                          className="mb-2 p-2.5 rounded-xl bg-black/40 border-l-4 border-[#25d366] text-xs text-white cursor-pointer hover:bg-black/50 transition"
                          title="Jump to quoted message"
                        >
                          <p className="font-bold text-[#25d366] text-[13px]">
                            {msg.replyTo.senderName}
                          </p>
                          <p className="truncate text-[12.5px] text-white font-medium">{msg.replyTo.text}</p>
                        </div>
                      )}

                      {/* Deleted message state (WhatsApp style) */}
                      {msg.deletedForEveryone ? (
                        <div className="flex items-center gap-1.5 text-xs text-white/80 italic py-1">
                          <Ban size={14} className="text-white/80 shrink-0" />
                          <span>This message was deleted</span>
                        </div>
                      ) : (
                        <>
                          {/* Attachment Rendering */}
                          {msg.attachment && (
                            <div className="mb-2">
                              {msg.attachment.isExpired ? (
                                <div className="flex items-center gap-2.5 p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-amber-200 text-xs">
                                  <AlertCircle size={18} className="text-amber-400 shrink-0" />
                                  <div className="min-w-0 flex-1">
                                    <p className="font-600 truncate text-xs text-white/70 line-through">{msg.attachment.name}</p>
                                    <p className="text-[10px] text-amber-300/80">File expired (older than 6 months)</p>
                                  </div>
                                </div>
                              ) : msg.attachment.type === 'IMAGE' ? (
                                <div className="rounded-xl overflow-hidden max-w-sm ring-1 ring-white/15 relative group/img bg-black/20">
                                  <img
                                    src={api.chat.getAttachmentUrl(msg.attachment.url)}
                                    alt={msg.attachment.name}
                                    onClick={() => {
                                      if (msg.attachment?.id) api.attachments.trackAccess(msg.attachment.id)
                                      setLightboxImage({
                                        src: api.chat.getAttachmentUrl(msg.attachment!.url),
                                        title: msg.attachment!.name,
                                      })
                                    }}
                                    className="max-h-64 w-full object-cover rounded-xl transition group-hover/img:scale-[1.02] cursor-pointer"
                                    loading="lazy"
                                  />
                                  {/* Direct photo download overlay button */}
                                  <button
                                    type="button"
                                    onClick={e => handleDownloadAttachment(e, msg.attachment)}
                                    disabled={downloadingId === msg.attachment.id}
                                    className="absolute bottom-2 right-2 p-2 rounded-xl bg-black/75 hover:bg-black/90 text-white backdrop-blur-md transition shadow-md flex items-center gap-1.5 text-xs font-semibold"
                                    title="Download photo"
                                    aria-label="Download photo"
                                  >
                                    {downloadingId === msg.attachment.id ? (
                                      <Loader2 size={14} className="animate-spin text-white" />
                                    ) : (
                                      <Download size={14} className="text-white" />
                                    )}
                                    <span className="text-[11px] text-white hidden sm:inline">
                                      {downloadingId === msg.attachment.id ? 'Saving…' : 'Save'}
                                    </span>
                                  </button>
                                </div>
                              ) : (
                                (() => {
                                  const badge = getFileBadge(msg.attachment.name, msg.attachment.mimeType)
                                  const BadgeIcon = badge.icon
                                  const isDownloading = downloadingId === msg.attachment.id
                                  return (
                                    <div
                                      onClick={e => handleDownloadAttachment(e, msg.attachment)}
                                      className="flex items-center gap-3.5 p-3.5 rounded-xl border border-white/25 text-white transition text-xs cursor-pointer group/file relative shadow-md bg-black/35 hover:bg-black/45"
                                    >
                                      <div className={`p-2.5 rounded-xl border ${badge.color} flex items-center justify-center shrink-0`}>
                                        <BadgeIcon size={24} />
                                      </div>
                                      <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-2 mb-1">
                                          <span className="text-[11px] font-black px-2 py-0.5 rounded bg-white/20 uppercase tracking-wider text-white">
                                            {badge.label}
                                          </span>
                                          <p className="font-bold truncate text-[15px] sm:text-[15.5px] text-white tracking-normal drop-shadow-xs">
                                            {msg.attachment.name}
                                          </p>
                                        </div>
                                        <p className="text-[12.5px] font-medium text-white/95">
                                          {msg.attachment.sizeBytes >= 1024 * 1024
                                            ? `${(msg.attachment.sizeBytes / (1024 * 1024)).toFixed(1)} MB`
                                            : `${Math.round(msg.attachment.sizeBytes / 1024)} KB`}
                                        </p>
                                      </div>
                                      <button
                                        type="button"
                                        onClick={e => handleDownloadAttachment(e, msg.attachment)}
                                        disabled={isDownloading}
                                        className="p-2.5 rounded-xl bg-white/20 hover:bg-white/30 text-white transition active:scale-95 shrink-0 shadow-sm"
                                        title="Download file"
                                        aria-label="Download file"
                                      >
                                        {isDownloading ? (
                                          <Loader2 size={18} className="animate-spin text-white" />
                                        ) : (
                                          <Download size={18} className="text-white" />
                                        )}
                                      </button>
                                    </div>
                                  )
                                })()
                              )}
                            </div>
                          )}

                          {/* Message text with clickable links */}
                          {msg.text && (
                            <p className="text-[15px] sm:text-[15.5px] leading-relaxed whitespace-pre-wrap break-words text-white font-normal tracking-[0.01em] select-text">
                              {msg.text}
                            </p>
                          )}
                        </>
                      )}

                      {/* Emoji Reactions Pills (WhatsApp style) */}
                      {msg.reactions && Object.keys(msg.reactions).length > 0 && !msg.deletedForEveryone && (
                        <div className="flex flex-wrap gap-1 mt-1.5 -mb-0.5">
                          {Object.entries(msg.reactions).map(([emoji, userIds]) => {
                            if (!userIds || userIds.length === 0) return null
                            const hasReacted = userIds.includes(currentFacultyId)
                            return (
                              <button
                                key={emoji}
                                type="button"
                                onClick={() => onReactMessage?.(msg.id, emoji)}
                                className={`flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold border transition ${
                                  hasReacted
                                    ? 'bg-[#00a884]/30 border-[#00a884]/50 text-white shadow-xs ring-1 ring-[#00a884]/40'
                                    : 'bg-black/35 hover:bg-black/55 border-white/12 text-white/80'
                                }`}
                                title={`${userIds.length} ${userIds.length === 1 ? 'reaction' : 'reactions'}`}
                              >
                                <span>{emoji}</span>
                                <span className="text-[10px] text-white/70">{userIds.length}</span>
                              </button>
                            )
                          })}
                        </div>
                      )}

                      {/* Meta info: Time & Read receipt checkmarks & Star */}
                      <div className="flex items-center justify-end gap-1.5 mt-1 text-[11.5px] text-white/95 font-semibold select-none">
                        {msg.starred && (
                          <span title="Starred message">
                            <Star size={12} className="text-amber-300 fill-amber-300 inline" />
                          </span>
                        )}
                        <span className="text-white/95">
                          {new Date(msg.sentAt).toLocaleTimeString('en-IN', {
                            hour: 'numeric',
                            minute: '2-digit',
                            hour12: true,
                          })}
                        </span>
                        {isSentByMe && (
                          (() => {
                            const deliveryState = getMessageDeliveryState(msg, conversation.memberIds)
                            if (deliveryState === 'SENDING') {
                              return (
                                <span title="Sending..." className="inline-flex items-center ml-0.5">
                                  <Clock size={12} className="text-[#8696a0] animate-pulse" />
                                </span>
                              )
                            }
                            if (deliveryState === 'READ') {
                              return (
                                <span title="Seen inside chat" className="inline-flex items-center ml-0.5">
                                  <CheckCheck size={16} className="text-[#53bdeb]" />
                                </span>
                              )
                            }
                            if (deliveryState === 'DELIVERED') {
                              return (
                                <span title="Message delivered" className="inline-flex items-center ml-0.5">
                                  <CheckCheck size={16} className="text-[#8696a0]" />
                                </span>
                              )
                            }
                            return (
                              <span title="Message sent" className="inline-flex items-center ml-0.5">
                                <Check size={15} className="text-[#8696a0]" />
                              </span>
                            )
                          })()
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          ))
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Floating WhatsApp Scroll-To-Bottom Down Arrow (appears when scrolled up) */}
      {showScrollBottom && (
        <div className={`absolute right-4 sm:right-6 ${replyingTo ? 'bottom-28' : 'bottom-20'} z-40 animate-fadeIn pointer-events-auto`}>
          <button
            type="button"
            onClick={() => scrollToBottom('smooth')}
            className="w-10 h-10 rounded-full bg-[#202c33] hover:bg-[#2a3942] active:scale-95 text-[#aebac1] hover:text-[#e9edef] shadow-2xl border border-white/10 flex items-center justify-center transition-all duration-150 ring-2 ring-black/40 group cursor-pointer"
            title="Scroll to current conversation"
            aria-label="Scroll to current conversation"
          >
            <ChevronDown size={22} className="group-hover:translate-y-0.5 transition-transform text-[#e9edef]" />
          </button>
        </div>
      )}

      {/* Replying banner preview */}
      {replyingTo && (
        <div className="px-4 py-2 border-t border-white/10 bg-black/40 backdrop-blur-md flex items-center justify-between gap-3 text-xs text-white/80 animate-fadeIn z-20">
          <div className="min-w-0 border-l-2 border-[color:var(--accent)] pl-2.5">
            <p className="font-700 text-[color:var(--accent-light)] text-[11px]">
              Replying to {replyingTo.senderName}
            </p>
            <p className="truncate text-white/60 text-[11px]">
              {replyingTo.text || (replyingTo.attachment ? 'Attachment' : '')}
            </p>
          </div>
          <button
            onClick={() => setReplyingTo(null)}
            className="p-1 rounded-lg text-white/50 hover:text-white hover:bg-white/10"
            title="Cancel reply"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* Uploading progress notification */}
      {uploading && (
        <div className="px-4 py-2 bg-[color:var(--accent)]/15 border-t border-[color:var(--accent)]/30 text-white flex flex-col gap-1.5 text-xs animate-fadeIn z-20">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 truncate">
              <Loader2 size={14} className="animate-spin text-[color:var(--accent)] shrink-0" />
              <span className="truncate font-500">
                Uploading {uploadingName || 'file'}…
              </span>
            </div>
            <span className="font-700 text-[11px] text-[color:var(--accent)] shrink-0">
              {uploadPercent > 0 ? `${uploadPercent}%` : 'Connecting…'}
            </span>
          </div>
          {uploadPercent > 0 && (
            <div className="w-full bg-white/10 rounded-full h-1 overflow-hidden">
              <div
                className="bg-[color:var(--accent)] h-full rounded-full transition-all duration-150"
                style={{ width: `${uploadPercent}%` }}
              />
            </div>
          )}
        </div>
      )}

      {/* Quick emoji drawer */}
      {showEmojiPicker && (
        <div className="px-4 py-2.5 border-t border-white/10 bg-black/40 backdrop-blur-md flex flex-wrap gap-2 animate-fadeIn z-20">
          {COMMON_EMOJIS.map(emoji => (
            <button
              key={emoji}
              onClick={() => {
                setInputText(prev => prev + emoji)
                textareaRef.current?.focus()
              }}
              className="w-8 h-8 flex items-center justify-center text-lg hover:bg-white/15 rounded-xl transition active:scale-90"
            >
              {emoji}
            </button>
          ))}
        </div>
      )}

      {/* Bottom Message Input Bar - WhatsApp Style Pill matching reference image */}
      <div
        className="px-2.5 sm:px-4 py-2 sm:py-2.5 z-30 shrink-0 bg-[#0b141a] border-t border-[#222e35]/60"
        style={{ paddingBottom: isKeyboardOpen ? '0.35rem' : 'max(0.6rem, env(safe-area-inset-bottom))' }}
      >
        <div className="flex items-center gap-2 relative max-w-4xl mx-auto">
          {/* File attachment hidden input */}
          <input
            type="file"
            ref={fileInputRef}
            onChange={handleFileChange}
            className="hidden"
            accept="*/*"
          />

          {/* AI Polish floating pill when text is typed */}
          {inputText.trim().length > 3 && (
            <button
              type="button"
              onClick={() => setIsAiDraftModalOpen(true)}
              className="absolute right-4 -top-8 px-2.5 py-0.5 rounded-full text-[11px] font-semibold flex items-center gap-1 shadow-md transition animate-fadeIn z-30 bg-[#103629] border border-[#00a884]/40 text-[#25d366] hover:text-white"
            >
              <Sparkles size={11} />
              <span>Polish with AI</span>
            </button>
          )}

          {/* WhatsApp Unified Pill Capsule Input Bar (matching image) */}
          <div className="flex items-center gap-1 sm:gap-1.5 flex-1 bg-[#202c33] border border-white/5 rounded-full px-2.5 sm:px-3 py-1 sm:py-1.5 shadow-lg relative min-h-[46px] sm:min-h-[48px] focus-within:ring-1 focus-within:ring-[#00a884]/40 transition-all">
            {/* 1. Attachment Paperclip Button */}
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading || sending}
              className="p-1.5 sm:p-2 rounded-full transition active:scale-90 disabled:opacity-50 shrink-0 text-[#8696a0] hover:text-white hover:bg-white/10"
              title="Attach file or photo"
              aria-label="Attach file or photo"
            >
              {uploading ? (
                <Loader2 size={21} className="animate-spin text-[#00a884]" />
              ) : (
                <Paperclip size={21} className="text-[#8696a0] hover:text-white -rotate-45" />
              )}
            </button>

            {/* 2. Emoji Smiley Button */}
            <button
              type="button"
              onClick={() => setShowEmojiPicker(p => !p)}
              className={`p-1.5 sm:p-2 rounded-full transition active:scale-90 shrink-0 ${
                showEmojiPicker
                  ? 'bg-white/10 text-[#00a884]'
                  : 'text-[#8696a0] hover:text-white hover:bg-white/10'
              }`}
              title="Emoji"
              aria-label="Emoji"
            >
              <Smile size={21} className={showEmojiPicker ? 'text-[#00a884]' : 'text-[#8696a0] hover:text-white'} />
            </button>

            {/* 3. Auto-expanding Textarea with placeholder "Type a message" */}
            <div className="flex-1 min-w-0 relative flex items-center px-1">
              <textarea
                ref={textareaRef}
                rows={1}
                value={inputText}
                onChange={handleTextChange}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                onFocus={() => {
                  setTimeout(() => {
                    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
                  }, 120)
                }}
                placeholder="Type a message"
                className="w-full bg-transparent border-0 resize-none max-h-36 overflow-y-auto leading-relaxed text-[#e9edef] placeholder-[#8696a0] text-[15px] sm:text-[15.5px] font-normal focus:outline-none focus:ring-0 p-0 custom-scrollbar"
                style={{ minHeight: '24px', maxHeight: '140px' }}
              />
            </div>

            {/* 4. Right side icon: Mic (when empty) or Primary WhatsApp Green Send Button (when has text) */}
            {inputText.trim() || uploading ? (
              <button
                type="button"
                onClick={handleSend}
                disabled={sending || uploading || !inputText.trim()}
                className="w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-[#00a884] text-[#111b21] hover:bg-[#02906f] transition active:scale-90 disabled:opacity-40 shrink-0 flex items-center justify-center shadow-md ml-0.5 cursor-pointer"
                title="Send message"
                aria-label="Send message"
              >
                {sending ? (
                  <Loader2 size={19} className="animate-spin text-[#111b21]" />
                ) : (
                  <Send size={18} className="text-[#111b21] translate-x-0.5 fill-[#111b21]" />
                )}
              </button>
            ) : (
              <button
                type="button"
                onClick={handleMicClick}
                className={`p-1.5 sm:p-2 rounded-full transition active:scale-90 shrink-0 ${
                  isListening
                    ? 'text-[#25d366] bg-[#25d366]/20 animate-pulse'
                    : 'text-[#8696a0] hover:text-white hover:bg-white/10'
                }`}
                title={isListening ? 'Listening... Speak now' : 'Voice message / Dictate'}
                aria-label="Voice input"
              >
                <Mic size={21} className={isListening ? 'text-[#25d366]' : 'text-[#8696a0] hover:text-white'} />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Media / File Preview Confirmation Dialog (WhatsApp style) */}
      {pendingMedia && (
        <div className="fixed inset-0 z-50 bg-[#0b141a]/95 backdrop-blur-md flex flex-col justify-between animate-fadeIn select-none">
          {/* Header */}
          <div className="px-4 py-3 flex items-center justify-between border-b border-[#222e35] bg-[#1f2c34] text-white">
            <button
              type="button"
              onClick={cancelMediaPreview}
              className="p-2 rounded-full text-white/90 hover:text-white hover:bg-white/10 transition active:scale-95"
              title="Cancel"
            >
              <X size={22} />
            </button>
            <div className="text-center min-w-0 px-2 flex-1">
              <p className="text-sm font-bold truncate text-white">
                {pendingMedia.file.name}
              </p>
              <p className="text-xs text-white/90 font-medium">
                {pendingMedia.file.size > 1024 * 1024
                  ? `${(pendingMedia.file.size / (1024 * 1024)).toFixed(2)} MB`
                  : `${Math.round(pendingMedia.file.size / 1024)} KB`}
              </p>
            </div>
            <div className="w-9" />
          </div>

          {/* Preview Canvas */}
          <div className="flex-1 flex items-center justify-center p-4 overflow-hidden">
            {pendingMedia.isImage && pendingMedia.previewUrl ? (
              <img
                src={pendingMedia.previewUrl}
                alt={pendingMedia.file.name}
                className="max-h-[65vh] max-w-full object-contain rounded-xl shadow-2xl ring-1 ring-white/10"
              />
            ) : (
              <div className="p-8 rounded-2xl bg-[#202c33] border border-white/15 shadow-2xl flex flex-col items-center gap-4 text-center max-w-sm">
                <div className="w-20 h-20 rounded-2xl bg-[#00a884]/20 border border-[#00a884]/40 flex items-center justify-center text-[#25d366]">
                  {pendingMedia.file.name.toLowerCase().endsWith('.pdf') ? (
                    <FileText size={40} />
                  ) : (
                    <File size={40} />
                  )}
                </div>
                <div>
                  <h4 className="text-base font-bold text-white break-all mb-1">
                    {pendingMedia.file.name}
                  </h4>
                  <p className="text-xs text-white/90 font-medium">
                    {pendingMedia.file.size > 1024 * 1024
                      ? `${(pendingMedia.file.size / (1024 * 1024)).toFixed(2)} MB`
                      : `${Math.round(pendingMedia.file.size / 1024)} KB`}
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Caption bar & Send */}
          <div className="p-4 bg-[#1f2c34] border-t border-[#222e35] flex items-center gap-3">
            <input
              type="text"
              autoFocus
              value={pendingMedia.caption}
              onChange={e => setPendingMedia(prev => prev ? { ...prev, caption: e.target.value } : null)}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  handleConfirmSendMedia()
                } else if (e.key === 'Escape') {
                  cancelMediaPreview()
                }
              }}
              placeholder="Add a caption..."
              className="flex-1 px-4 py-2.5 rounded-2xl bg-[#2a3942] border border-transparent text-white placeholder-white/70 text-sm font-medium focus:outline-none focus:ring-1 focus:ring-[#00a884]/50"
            />
            <button
              type="button"
              onClick={handleConfirmSendMedia}
              className="w-11 h-11 rounded-full bg-[#00a884] hover:bg-[#029070] text-white flex items-center justify-center shrink-0 shadow-lg transition active:scale-95"
              title="Send with attachment"
            >
              <Send size={19} />
            </button>
          </div>
        </div>
      )}

      {/* AI-Assisted Chat Drafting Modal */}
      <ChatAiDraftModal
        isOpen={isAiDraftModalOpen}
        onClose={() => setIsAiDraftModalOpen(false)}
        chatId={conversation.id}
        isGroup={isGroup}
        groupName={conversation.name || undefined}
        otherMember={otherMember}
        currentDraftText={inputText}
        onInsertText={text => {
          setInputText(text)
          textareaRef.current?.focus()
        }}
        onSendDirectly={async text => {
          await onSendMessage({ text })
          setInputText('')
        }}
      />

      {/* Contact Profile Modal (mail id, phone, designation, media, docs, starred) */}
      <ContactProfileModal
        isOpen={isContactProfileOpen}
        onClose={() => setIsContactProfileOpen(false)}
        member={otherMember}
        messages={messages}
        chatTitle={title}
        onSelectMessage={scrollToMessage}
      />

      {/* Media, Links & Docs Full Modal directly from menu */}
      <ChatMediaDocsModal
        isOpen={isMediaDocsModalOpen}
        onClose={() => setIsMediaDocsModalOpen(false)}
        chatTitle={title}
        messages={messages}
        initialTab={mediaDocsInitialTab}
        onSelectMessage={scrollToMessage}
      />

      {/* Image Lightbox Viewer Modal */}
      {lightboxImage && (
        <ChatImageViewer
          src={lightboxImage.src}
          title={lightboxImage.title}
          onClose={() => setLightboxImage(null)}
        />
      )}

      {/* WhatsApp-Style Forward Message Modal */}
      {forwardingMessage && (
        <ChatForwardModal
          isOpen={Boolean(forwardingMessage)}
          onClose={() => setForwardingMessage(null)}
          message={forwardingMessage}
          conversations={conversations || []}
          currentChatId={conversation.id}
          onForwardComplete={handleForwardSubmit}
        />
      )}

      {/* WhatsApp-Style Delete Message Confirmation Modal */}
      {deletingMessage && (
        <div
          className="scedular-chat fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fadeIn"
          onClick={e => {
            if (e.target === e.currentTarget) setDeletingMessage(null)
          }}
        >
          <div className="bg-[#111b21] border border-[#222e35] rounded-3xl p-5 max-w-sm w-full space-y-4 shadow-2xl text-white animate-in zoom-in-95 duration-150">
            <h3 className="font-bold text-sm flex items-center gap-2" style={{ color: '#ffffff' }}>
              <Trash2 className="w-4 h-4 text-rose-400" />
              <span>Delete message?</span>
            </h3>
            <p className="text-xs leading-relaxed" style={{ color: '#ffffff' }}>
              Choose how you would like to delete this message.
            </p>
            <div className="flex flex-col gap-2 pt-1">
              <button
                type="button"
                onClick={async () => {
                  const msgId = deletingMessage.id
                  setDeletingMessage(null)
                  await onDeleteMessage?.(msgId, true)
                }}
                className="w-full py-2.5 px-3 rounded-2xl bg-rose-500/25 hover:bg-rose-500/35 text-white border border-rose-500/40 text-xs font-bold transition text-left flex items-center justify-between shadow-sm active:scale-98"
              >
                <span style={{ color: '#ffffff' }}>Delete for everyone</span>
                <Ban size={15} className="text-rose-400" />
              </button>
              <button
                type="button"
                onClick={async () => {
                  const msgId = deletingMessage.id
                  setDeletingMessage(null)
                  await onDeleteMessage?.(msgId, false)
                }}
                className="w-full py-2.5 px-3 rounded-2xl bg-[#202c33] hover:bg-[#2a3942] text-white border border-[#2a3942] text-xs font-semibold transition text-left flex items-center justify-between active:scale-98"
              >
                <span style={{ color: '#ffffff' }}>Delete for me</span>
                <Trash2 size={15} className="text-white/80" />
              </button>
              <button
                type="button"
                onClick={() => setDeletingMessage(null)}
                className="w-full py-2 rounded-xl hover:bg-white/10 text-xs font-semibold transition mt-1"
                style={{ color: '#ffffff' }}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
