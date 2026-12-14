import { useState } from 'react'
import { X, Send, Sparkles, Clock, MessageSquare, Loader2 } from 'lucide-react'
import Avatar from '../Avatar'
import type { ChatNotice } from '../../types'

interface ChatStatusModalProps {
  isOpen: boolean
  onClose: () => void
  currentFacultyId: string
  currentUserName: string
  notices: ChatNotice[]
  onPostNotice: (content: string) => Promise<void>
}

export default function ChatStatusModal({
  isOpen,
  onClose,
  currentFacultyId,
  currentUserName,
  notices,
  onPostNotice,
}: ChatStatusModalProps) {
  const [content, setContent] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!isOpen) return null

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const text = content.trim()
    if (!text) return

    setLoading(true)
    setError(null)
    try {
      await onPostNotice(text)
      setContent('')
    } catch (err: any) {
      setError(err?.message || 'Failed to post update')
    } finally {
      setLoading(false)
    }
  }

  const formatNoticeTime = (iso: string) => {
    try {
      const d = new Date(iso)
      const now = new Date()
      const diffMs = now.getTime() - d.getTime()
      const diffMins = Math.floor(diffMs / 60000)
      if (diffMins < 1) return 'Just now'
      if (diffMins < 60) return `${diffMins}m ago`
      const diffHours = Math.floor(diffMins / 60)
      if (diffHours < 24) return `${diffHours}h ago`
      return d.toLocaleDateString('en-IN', { month: 'short', day: 'numeric' })
    } catch {
      return ''
    }
  }

  return (
    <div
      className="scedular-chat fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 animate-fadeIn"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl overflow-hidden shadow-2xl border border-[#222e35] bg-[#111b21] flex flex-col max-h-[85vh]"
        onClick={e => e.stopPropagation()}
      >
        {/* Header (WhatsApp Dark) */}
        <div className="px-5 py-4 border-b border-[#222e35] bg-[#202c33] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Sparkles size={19} className="text-[#25d366]" />
            <h2 className="text-[17px] font-bold tracking-tight" style={{ color: '#ffffff' }}>
              Teacher Status &amp; Updates
            </h2>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-full hover:bg-white/10 transition"
            style={{ color: '#ffffff' }}
            aria-label="Close"
          >
            <X size={19} />
          </button>
        </div>

        {/* Post update bar */}
        <form onSubmit={handleSubmit} className="p-4 border-b border-[#222e35] bg-[#111b21] space-y-2.5">
          {error && (
            <div className="px-3 py-1.5 rounded-xl bg-red-500/20 text-red-200 text-xs font-semibold">
              {error}
            </div>
          )}
          <div className="flex gap-2.5">
            <Avatar id={currentFacultyId} name={currentUserName} size={38} />
            <div className="flex-1 relative">
              <input
                type="text"
                value={content}
                onChange={e => setContent(e.target.value)}
                placeholder="Share a quick 24h note or lab update..."
                maxLength={200}
                style={{ color: '#ffffff' }}
                className="w-full pl-3.5 pr-10 py-2.5 rounded-xl bg-[#202c33] border border-[#2a3942] text-[13.5px] font-medium focus:outline-none focus:border-[#00a884] placeholder:text-white/70"
              />
              <button
                type="submit"
                disabled={loading || !content.trim()}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 p-2 rounded-lg bg-[#00a884] text-[#111b21] hover:bg-[#02906f] transition disabled:opacity-30 disabled:pointer-events-none"
                aria-label="Post note"
              >
                {loading ? <Loader2 size={14} className="animate-spin text-[#111b21]" /> : <Send size={14} className="text-[#111b21]" />}
              </button>
            </div>
          </div>
        </form>

        {/* Updates feed */}
        <div className="flex-1 overflow-y-auto glass-scrollarea p-4 space-y-3 bg-[#111b21]">
          {notices.length === 0 ? (
            <div className="text-center py-12 space-y-2">
              <MessageSquare size={36} className="mx-auto text-[#00a884] opacity-50" />
              <p className="text-sm font-semibold" style={{ color: '#ffffff' }}>
                No active updates right now
              </p>
            </div>
          ) : (
            notices.map(notice => (
              <div
                key={notice.id}
                className="p-4 rounded-xl bg-[#202c33] border border-[#2a3942] space-y-2.5 shadow-sm"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Avatar
                      id={notice.authorId}
                      name={notice.authorName}
                      photoAt={notice.photoAt ? String(notice.photoAt) : null}
                      size={36}
                    />
                    <div className="min-w-0">
                      <p className="text-[14px] font-bold truncate" style={{ color: '#ffffff' }}>
                        {notice.authorName}
                      </p>
                      <p className="text-[11.5px] font-semibold truncate" style={{ color: '#25d366' }}>
                        {notice.authorDesignation || 'Faculty'}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] font-medium shrink-0" style={{ color: '#ffffff' }}>
                    <Clock size={12} className="text-[#25d366]" />
                    <span>{formatNoticeTime(notice.createdAt)}</span>
                  </div>
                </div>
                <p className="text-[13.5px] font-normal leading-relaxed pl-10 whitespace-pre-wrap" style={{ color: '#ffffff' }}>
                  {notice.content}
                </p>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
