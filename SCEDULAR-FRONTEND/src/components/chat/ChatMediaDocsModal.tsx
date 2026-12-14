import { useState, useMemo } from 'react'
import {
  X,
  Image as ImageIcon,
  FileText,
  Link2,
  Star,
  ExternalLink,
  Download,
  FileSpreadsheet,
  FileArchive,
  File,
  Search,
  Calendar,
  User,
  ArrowLeft,
} from 'lucide-react'
import type { ChatMessage } from '../../types'
import ChatImageViewer from './ChatImageViewer'

interface ChatMediaDocsModalProps {
  isOpen: boolean
  onClose: () => void
  chatTitle: string
  messages: ChatMessage[]
  initialTab?: 'media' | 'docs' | 'links' | 'starred'
  onSelectMessage?: (messageId: string) => void
}

export default function ChatMediaDocsModal({
  isOpen,
  onClose,
  chatTitle,
  messages,
  initialTab = 'media',
  onSelectMessage,
}: ChatMediaDocsModalProps) {
  const [activeTab, setActiveTab] = useState<'media' | 'docs' | 'links' | 'starred'>(initialTab)
  const [search, setSearch] = useState('')
  const [lightboxImage, setLightboxImage] = useState<{ src: string; title: string } | null>(null)

  // 1. Extract Media (Photos, Images, Videos)
  const mediaItems = useMemo(() => {
    return messages
      .filter(m => {
        if (!m.attachment || m.deletedForEveryone) return false
        const att = m.attachment
        return (
          att.type === 'IMAGE' ||
          att.mimeType?.startsWith('image/') ||
          /\.(jpe?g|png|gif|webp|bmp|svg)$/i.test(att.name || att.url)
        )
      })
      .map(m => ({
        id: m.id,
        url: m.attachment!.url,
        name: m.attachment!.name || 'Photo',
        sentAt: m.sentAt,
        senderName: m.senderName,
      }))
  }, [messages])

  // 2. Extract Docs (PDF, Word, Excel, CSV, Zip, etc.)
  const docItems = useMemo(() => {
    return messages
      .filter(m => {
        if (!m.attachment || m.deletedForEveryone) return false
        const att = m.attachment
        const isImg =
          att.type === 'IMAGE' ||
          att.mimeType?.startsWith('image/') ||
          /\.(jpe?g|png|gif|webp|bmp|svg)$/i.test(att.name || att.url)
        return !isImg
      })
      .map(m => ({
        id: m.id,
        url: m.attachment!.url,
        name: m.attachment!.name || 'Document',
        sizeBytes: m.attachment!.sizeBytes || 0,
        mimeType: m.attachment!.mimeType || '',
        sentAt: m.sentAt,
        senderName: m.senderName,
      }))
  }, [messages])

  // 3. Extract Links from message text
  const linkItems = useMemo(() => {
    const urlRegex = /(https?:\/\/[^\s]+|www\.[^\s]+)/gi
    const items: {
      id: string
      url: string
      fullUrl: string
      domain: string
      contextText: string
      sentAt: string
      senderName: string
    }[] = []

    messages.forEach(m => {
      if (!m.text || m.deletedForEveryone) return
      const matches = m.text.match(urlRegex)
      if (matches && matches.length > 0) {
        matches.forEach(rawUrl => {
          const fullUrl = rawUrl.startsWith('http') ? rawUrl : `https://${rawUrl}`
          let domain = 'link'
          try {
            domain = new URL(fullUrl).hostname.replace(/^www\./, '')
          } catch {
            domain = rawUrl
          }
          items.push({
            id: m.id,
            url: rawUrl,
            fullUrl,
            domain,
            contextText: m.text,
            sentAt: m.sentAt,
            senderName: m.senderName,
          })
        })
      }
    })

    return items
  }, [messages])

  // 4. Extract Starred messages
  const starredItems = useMemo(() => {
    return messages.filter(m => m.starred && !m.deletedForEveryone)
  }, [messages])

  if (!isOpen) return null

  const getDocBadge = (filename: string, mime?: string) => {
    const ext = filename.split('.').pop()?.toLowerCase() || ''
    if (['pdf'].includes(ext) || mime?.includes('pdf')) {
      return { label: 'PDF', color: 'bg-red-500/20 text-red-400 border-red-500/30', icon: FileText }
    }
    if (['xls', 'xlsx', 'csv'].includes(ext) || mime?.includes('sheet') || mime?.includes('csv')) {
      return { label: 'XLS', color: 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30', icon: FileSpreadsheet }
    }
    if (['doc', 'docx'].includes(ext) || mime?.includes('word')) {
      return { label: 'DOC', color: 'bg-blue-500/20 text-blue-400 border-blue-500/30', icon: FileText }
    }
    if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) {
      return { label: 'ZIP', color: 'bg-purple-500/20 text-purple-400 border-purple-500/30', icon: FileArchive }
    }
    return { label: ext.toUpperCase() || 'FILE', color: 'bg-white/10 text-white/80 border-white/15', icon: File }
  }

  const formatFileSize = (bytes: number) => {
    if (!bytes) return ''
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    return `${Math.round(bytes / 1024)} KB`
  }

  const q = search.trim().toLowerCase()
  const filteredMedia = q ? mediaItems.filter(m => m.name.toLowerCase().includes(q) || m.senderName.toLowerCase().includes(q)) : mediaItems
  const filteredDocs = q ? docItems.filter(d => d.name.toLowerCase().includes(q) || d.senderName.toLowerCase().includes(q)) : docItems
  const filteredLinks = q ? linkItems.filter(l => l.url.toLowerCase().includes(q) || l.contextText.toLowerCase().includes(q) || l.senderName.toLowerCase().includes(q)) : linkItems
  const filteredStarred = q ? starredItems.filter(s => (s.text && s.text.toLowerCase().includes(q)) || s.senderName.toLowerCase().includes(q)) : starredItems

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/80 backdrop-blur-md animate-fadeIn"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl rounded-3xl bg-[#111b21] border border-white/10 shadow-[0_20px_70px_rgba(0,0,0,0.85)] overflow-hidden flex flex-col h-[85vh] max-h-[750px] text-white animate-scaleUp"
        onClick={e => e.stopPropagation()}
        style={{ fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif' }}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-white/10 bg-[#1f2c34] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={onClose}
              className="p-1.5 rounded-full text-white/70 hover:text-white hover:bg-white/10 transition active:scale-95"
              aria-label="Back"
            >
              <ArrowLeft size={20} />
            </button>
            <div className="min-w-0">
              <h3 className="font-bold text-[17px] text-white truncate">Media, links and docs</h3>
              <p className="text-[12px] text-[#00a884] font-medium truncate">{chatTitle}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-full text-white/70 hover:text-white hover:bg-white/10 transition active:scale-95"
            aria-label="Close"
          >
            <X size={20} />
          </button>
        </div>

        {/* 4 WhatsApp Tabs: Media | Docs | Links | Starred */}
        <div className="flex items-center border-b border-white/10 bg-[#111b21] px-3 shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('media')}
            className={`flex-1 py-3 text-[13px] font-bold text-center transition border-b-2 relative ${
              activeTab === 'media'
                ? 'border-[#00a884] text-[#00a884]'
                : 'border-transparent text-white/60 hover:text-white'
            }`}
          >
            Media ({mediaItems.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('docs')}
            className={`flex-1 py-3 text-[13px] font-bold text-center transition border-b-2 relative ${
              activeTab === 'docs'
                ? 'border-[#00a884] text-[#00a884]'
                : 'border-transparent text-white/60 hover:text-white'
            }`}
          >
            Docs ({docItems.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('links')}
            className={`flex-1 py-3 text-[13px] font-bold text-center transition border-b-2 relative ${
              activeTab === 'links'
                ? 'border-[#00a884] text-[#00a884]'
                : 'border-transparent text-white/60 hover:text-white'
            }`}
          >
            Links ({linkItems.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('starred')}
            className={`flex-1 py-3 text-[13px] font-bold text-center transition border-b-2 relative ${
              activeTab === 'starred'
                ? 'border-[#00a884] text-[#00a884]'
                : 'border-transparent text-white/60 hover:text-white'
            }`}
          >
            Starred ({starredItems.length})
          </button>
        </div>

        {/* Search Bar inside gallery */}
        <div className="px-4 py-2.5 border-b border-white/10 bg-[#182229] shrink-0">
          <div className="relative flex items-center bg-[#202c33] rounded-xl px-3 py-1.5 focus-within:ring-1 focus-within:ring-[#00a884]">
            <Search size={15} className="text-[#8696a0] mr-2 shrink-0" />
            <input
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder={`Search ${activeTab}...`}
              className="w-full bg-transparent text-xs text-white placeholder-[#8696a0] focus:outline-none"
            />
            {search && (
              <button onClick={() => setSearch('')} className="p-1 rounded text-white/50 hover:text-white">
                <X size={14} />
              </button>
            )}
          </div>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto glass-scrollarea p-4 min-h-0">
          {/* TAB 1: MEDIA */}
          {activeTab === 'media' && (
            filteredMedia.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full py-16 text-center text-white/50">
                <ImageIcon size={44} className="mb-2 text-[#8696a0]" />
                <p className="text-sm font-semibold text-white/80">No media shared yet</p>
                <p className="text-xs text-white/50 max-w-xs mt-1">Photos and pictures shared in this chat will show up here.</p>
              </div>
            ) : (
              <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                {filteredMedia.map(item => (
                  <div
                    key={item.id}
                    onClick={() => setLightboxImage({ src: item.url, title: item.name })}
                    className="group relative aspect-square rounded-xl overflow-hidden bg-[#202c33] border border-white/5 cursor-pointer shadow-md hover:ring-2 hover:ring-[#00a884] transition"
                  >
                    <img
                      src={item.url}
                      alt={item.name}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                      loading="lazy"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity flex flex-col justify-end p-2 text-[10px]">
                      <span className="font-semibold text-white truncate">{item.name}</span>
                      <span className="text-white/70">{new Date(item.sentAt).toLocaleDateString('en-IN', { month: 'short', day: 'numeric' })}</span>
                    </div>
                  </div>
                ))}
              </div>
            )
          )}

          {/* TAB 2: DOCS */}
          {activeTab === 'docs' && (
            filteredDocs.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full py-16 text-center text-white/50">
                <FileText size={44} className="mb-2 text-[#8696a0]" />
                <p className="text-sm font-semibold text-white/80">No documents yet</p>
                <p className="text-xs text-white/50 max-w-xs mt-1">PDFs, Word documents, Excel sheets, and archives will show up here.</p>
              </div>
            ) : (
              <div className="space-y-2">
                {filteredDocs.map(doc => {
                  const badge = getDocBadge(doc.name, doc.mimeType)
                  const BadgeIcon = badge.icon
                  return (
                    <div
                      key={doc.id}
                      className="flex items-center justify-between gap-3 p-3 rounded-2xl bg-[#202c33] border border-white/5 hover:bg-[#2a3942] transition"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border ${badge.color}`}>
                          <BadgeIcon size={20} />
                        </div>
                        <div className="min-w-0">
                          <p className="text-[13.5px] font-semibold text-white truncate">{doc.name}</p>
                          <div className="flex items-center gap-2 text-[11px] text-[#8696a0] mt-0.5">
                            {doc.sizeBytes > 0 && <span>{formatFileSize(doc.sizeBytes)}</span>}
                            <span>•</span>
                            <span>{new Date(doc.sentAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</span>
                            <span>•</span>
                            <span className="text-white/60 truncate">{doc.senderName}</span>
                          </div>
                        </div>
                      </div>
                      <a
                        href={doc.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        download={doc.name}
                        className="p-2.5 rounded-xl bg-white/5 hover:bg-[#00a884] hover:text-[#111b21] text-white/80 transition active:scale-95 shrink-0"
                        title="Download file"
                      >
                        <Download size={16} />
                      </a>
                    </div>
                  )
                })}
              </div>
            )
          )}

          {/* TAB 3: LINKS */}
          {activeTab === 'links' && (
            filteredLinks.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full py-16 text-center text-white/50">
                <Link2 size={44} className="mb-2 text-[#8696a0]" />
                <p className="text-sm font-semibold text-white/80">No links found</p>
                <p className="text-xs text-white/50 max-w-xs mt-1">Web addresses and links shared in messages will be detected and listed here.</p>
              </div>
            ) : (
              <div className="space-y-2">
                {filteredLinks.map((link, idx) => (
                  <div
                    key={`${link.id}_${idx}`}
                    className="p-3.5 rounded-2xl bg-[#202c33] border border-white/5 hover:bg-[#2a3942] transition flex flex-col gap-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="px-2 py-0.5 rounded-md bg-[#00a884]/20 text-[#00a884] text-[11px] font-bold border border-[#00a884]/30 truncate">
                          {link.domain}
                        </span>
                        <span className="text-[11px] text-[#8696a0]">
                          by {link.senderName} • {new Date(link.sentAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                        </span>
                      </div>
                      <a
                        href={link.fullUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="p-1.5 rounded-lg text-[#53bdeb] hover:bg-white/10 transition active:scale-95 shrink-0"
                        title="Open link"
                      >
                        <ExternalLink size={15} />
                      </a>
                    </div>
                    <a
                      href={link.fullUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[13px] font-medium text-[#53bdeb] hover:underline break-all"
                    >
                      {link.url}
                    </a>
                    {link.contextText && link.contextText !== link.url && (
                      <p className="text-[12px] text-white/70 line-clamp-2 mt-0.5">
                        {link.contextText}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )
          )}

          {/* TAB 4: STARRED */}
          {activeTab === 'starred' && (
            filteredStarred.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full py-16 text-center text-white/50">
                <Star size={44} className="mb-2 text-amber-400" />
                <p className="text-sm font-semibold text-white/80">No starred messages</p>
                <p className="text-xs text-white/50 max-w-xs mt-1">Tap the star icon on any message to pin it here for quick reference.</p>
              </div>
            ) : (
              <div className="space-y-2">
                {filteredStarred.map(msg => (
                  <div
                    key={msg.id}
                    onClick={() => {
                      onSelectMessage?.(msg.id)
                      onClose()
                    }}
                    className="p-3.5 rounded-2xl bg-[#202c33] border border-white/5 hover:bg-[#2a3942] transition cursor-pointer group"
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-[12.5px] font-bold text-[#53bdeb]">{msg.senderName}</span>
                      <div className="flex items-center gap-1 text-[11px] text-[#8696a0]">
                        <Star size={13} className="text-amber-300 fill-amber-300" />
                        <span>{new Date(msg.sentAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
                      </div>
                    </div>
                    {msg.text && (
                      <p className="text-[13px] text-white font-normal whitespace-pre-wrap leading-relaxed">
                        {msg.text}
                      </p>
                    )}
                    {msg.attachment && (
                      <div className="mt-2 flex items-center gap-2 p-2 rounded-xl bg-black/30 border border-white/5 text-xs text-white/80">
                        <FileText size={15} className="text-[#00a884]" />
                        <span className="truncate">{msg.attachment.name}</span>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )
          )}
        </div>
      </div>

      {/* Lightbox for media preview */}
      {lightboxImage && (
        <ChatImageViewer
          src={lightboxImage.src}
          title={lightboxImage.title}
          onClose={() => setLightboxImage(null)}
        />
      )}
    </div>
  )
}
