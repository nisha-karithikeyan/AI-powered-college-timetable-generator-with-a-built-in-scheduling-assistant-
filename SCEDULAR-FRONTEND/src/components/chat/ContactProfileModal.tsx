import { useState, useMemo } from 'react'
import {
  X,
  Mail,
  Phone,
  Copy,
  Check,
  Building2,
  GraduationCap,
  MessageSquare,
  ExternalLink,
  ShieldCheck,
  User,
  Image as ImageIcon,
  Star,
  Bell,
  ChevronRight,
} from 'lucide-react'
import type { ChatTeacher, ChatMemberProfile, ChatMessage } from '../../types'
import Avatar from '../Avatar'
import ChatMediaDocsModal from './ChatMediaDocsModal'

interface ContactProfileModalProps {
  isOpen: boolean
  onClose: () => void
  member: ChatTeacher | ChatMemberProfile | null
  messages?: ChatMessage[]
  chatTitle?: string
  onStartMessage?: () => void
  onSelectMessage?: (messageId: string) => void
}

export default function ContactProfileModal({
  isOpen,
  onClose,
  member,
  messages = [],
  chatTitle,
  onStartMessage,
  onSelectMessage,
}: ContactProfileModalProps) {
  const [copiedField, setCopiedField] = useState<string | null>(null)
  const [isMediaModalOpen, setIsMediaModalOpen] = useState(false)
  const [initialMediaTab, setInitialMediaTab] = useState<'media' | 'docs' | 'links' | 'starred'>('media')
  const [isMuted, setIsMuted] = useState(false)

  // Extract media, docs, links, and starred items from chat history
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

  if (!isOpen || !member) return null

  const name = member.name || 'Faculty Member'
  const designation = member.designation || 'Faculty'
  const department = member.department || 'Department of Artificial Intelligence & Data Science'
  const school = member.school || 'Panimalar Engineering College'
  const email = (member as any).email || null
  const rawPhone = (member as any).phone || null
  const cleanPhone = rawPhone ? String(rawPhone).replace(/\D/g, '') : null
  const facultyId = member.id

  const copyToClipboard = (text: string, field: string) => {
    navigator.clipboard.writeText(text)
    setCopiedField(field)
    setTimeout(() => setCopiedField(null), 2000)
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75 backdrop-blur-md animate-fadeIn"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-3xl bg-[#111b21] border border-white/10 shadow-[0_20px_60px_rgba(0,0,0,0.8)] overflow-hidden flex flex-col max-h-[90vh] text-white animate-scaleUp"
        onClick={e => e.stopPropagation()}
        style={{ fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif' }}
      >
        {/* Header bar */}
        <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between bg-[#1f2c34] shrink-0">
          <div className="flex items-center gap-2">
            <User size={19} className="text-[#00a884]" />
            <h3 className="font-semibold text-[17px] text-white">Contact Info</h3>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-full text-white/70 hover:text-white hover:bg-white/10 transition active:scale-95"
            aria-label="Close"
          >
            <X size={20} />
          </button>
        </div>

        {/* Scrollable body */}
        <div className="flex-1 overflow-y-auto glass-scrollarea p-5 space-y-5">
          {/* Top Avatar & Name Banner */}
          <div className="flex flex-col items-center text-center py-2">
            <div className="relative mb-3.5">
              <Avatar
                id={facultyId}
                name={name}
                photoAt={member.photoAt ? String(member.photoAt) : null}
                size={96}
              />
              <span className="absolute bottom-1 right-1 w-4 h-4 rounded-full bg-[#00a884] ring-3 ring-[#111b21]" title="Active" />
            </div>

            <h2 className="text-[20px] font-bold text-white tracking-tight mb-1">{name}</h2>
            <p className="text-[14px] text-[#00a884] font-medium mb-1">{designation}</p>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-white/10 text-[11px] font-medium text-white/70">
              <ShieldCheck size={12} className="text-[#00a884]" /> ID: {facultyId}
            </span>

            {/* Quick Action Buttons */}
            <div className="grid grid-cols-3 gap-2.5 w-full mt-5">
              <button
                type="button"
                onClick={() => {
                  onStartMessage?.()
                  onClose()
                }}
                className="flex flex-col items-center justify-center gap-1.5 py-3 px-2 rounded-2xl bg-[#202c33] hover:bg-[#2a3942] transition border border-white/5 active:scale-95"
              >
                <div className="w-9 h-9 rounded-full bg-[#00a884]/20 text-[#00a884] flex items-center justify-center">
                  <MessageSquare size={18} />
                </div>
                <span className="text-[12px] font-medium text-white/90">Message</span>
              </button>

              {email ? (
                <a
                  href={`mailto:${email}`}
                  className="flex flex-col items-center justify-center gap-1.5 py-3 px-2 rounded-2xl bg-[#202c33] hover:bg-[#2a3942] transition border border-white/5 active:scale-95"
                >
                  <div className="w-9 h-9 rounded-full bg-[#53bdeb]/20 text-[#53bdeb] flex items-center justify-center">
                    <Mail size={18} />
                  </div>
                  <span className="text-[12px] font-medium text-white/90">Email</span>
                </a>
              ) : (
                <div className="flex flex-col items-center justify-center gap-1.5 py-3 px-2 rounded-2xl bg-[#202c33]/40 border border-white/5 opacity-50 cursor-not-allowed">
                  <div className="w-9 h-9 rounded-full bg-white/10 text-white/40 flex items-center justify-center">
                    <Mail size={18} />
                  </div>
                  <span className="text-[12px] font-medium text-white/50">Email</span>
                </div>
              )}

              {rawPhone ? (
                <a
                  href={`tel:${rawPhone}`}
                  className="flex flex-col items-center justify-center gap-1.5 py-3 px-2 rounded-2xl bg-[#202c33] hover:bg-[#2a3942] transition border border-white/5 active:scale-95"
                >
                  <div className="w-9 h-9 rounded-full bg-[#25d366]/20 text-[#25d366] flex items-center justify-center">
                    <Phone size={18} />
                  </div>
                  <span className="text-[12px] font-medium text-white/90">Call</span>
                </a>
              ) : (
                <div className="flex flex-col items-center justify-center gap-1.5 py-3 px-2 rounded-2xl bg-[#202c33]/40 border border-white/5 opacity-50 cursor-not-allowed">
                  <div className="w-9 h-9 rounded-full bg-white/10 text-white/40 flex items-center justify-center">
                    <Phone size={18} />
                  </div>
                  <span className="text-[12px] font-medium text-white/50">Call</span>
                </div>
              )}
            </div>
          </div>

          {/* Details Cards (WhatsApp info list style) */}
          <div className="space-y-3">
            {/* Email Card */}
            <div className="p-3.5 rounded-2xl bg-[#202c33] border border-white/5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-white/5 flex items-center justify-center text-[#8696a0] shrink-0">
                  <Mail size={17} />
                </div>
                <div className="min-w-0">
                  <p className="text-[11px] font-medium text-[#8696a0] uppercase tracking-wider">Mail ID</p>
                  <p className="text-[14px] font-semibold text-white truncate select-all">
                    {email || 'No email address recorded'}
                  </p>
                </div>
              </div>
              {email && (
                <button
                  type="button"
                  onClick={() => copyToClipboard(email, 'email')}
                  className="p-2 rounded-xl text-white/60 hover:text-white hover:bg-white/10 transition active:scale-95 shrink-0"
                  title="Copy email"
                >
                  {copiedField === 'email' ? <Check size={16} className="text-[#00a884]" /> : <Copy size={16} />}
                </button>
              )}
            </div>

            {/* Phone Card */}
            <div className="p-3.5 rounded-2xl bg-[#202c33] border border-white/5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-white/5 flex items-center justify-center text-[#8696a0] shrink-0">
                  <Phone size={17} />
                </div>
                <div className="min-w-0">
                  <p className="text-[11px] font-medium text-[#8696a0] uppercase tracking-wider">Phone Number</p>
                  <p className="text-[14px] font-semibold text-white truncate select-all">
                    {rawPhone || 'No phone number provided'}
                  </p>
                </div>
              </div>
              {rawPhone && (
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => copyToClipboard(rawPhone, 'phone')}
                    className="p-2 rounded-xl text-white/60 hover:text-white hover:bg-white/10 transition active:scale-95"
                    title="Copy phone"
                  >
                    {copiedField === 'phone' ? <Check size={16} className="text-[#00a884]" /> : <Copy size={16} />}
                  </button>
                  {cleanPhone && (
                    <a
                      href={`https://wa.me/${cleanPhone.length === 10 ? `91${cleanPhone}` : cleanPhone}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="p-2 rounded-xl text-[#25d366] hover:bg-white/10 transition active:scale-95"
                      title="Open in WhatsApp"
                    >
                      <ExternalLink size={16} />
                    </a>
                  )}
                </div>
              )}
            </div>

            {/* Department & School Card */}
            <div className="p-3.5 rounded-2xl bg-[#202c33] border border-white/5 flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-white/5 flex items-center justify-center text-[#8696a0] shrink-0">
                <Building2 size={17} />
              </div>
              <div className="min-w-0">
                <p className="text-[11px] font-medium text-[#8696a0] uppercase tracking-wider">Department</p>
                <p className="text-[13px] font-semibold text-white">{department}</p>
                <p className="text-[11.5px] text-[#8696a0]">{school}</p>
              </div>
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
          </div>
        </div>
      </div>

      {/* Media, Links & Docs Full Gallery Modal */}
      <ChatMediaDocsModal
        isOpen={isMediaModalOpen}
        onClose={() => setIsMediaModalOpen(false)}
        chatTitle={chatTitle || name}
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
