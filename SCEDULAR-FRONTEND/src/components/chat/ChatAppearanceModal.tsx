import { Check, X, Sun, MessageSquare } from 'lucide-react'
import type { ChatAppearancePreset } from './chatTheme'

interface ChatAppearanceModalProps {
  isOpen: boolean
  onClose: () => void
  currentPreset: ChatAppearancePreset
  onSelectPreset: (preset: ChatAppearancePreset) => void
}

const PRESETS: {
  id: ChatAppearancePreset
  title: string
  subtitle: string
  tag: string
  icon: any
  preview: {
    bg: string
    sent: string
    recv: string
    text: string
  }
}[] = [
  {
    id: 'ios-light',
    title: 'Apple Liquid Glass',
    subtitle: 'iOS 18/26 · Pure White #FFFFFF · Frosted Chrome · iOS Blue',
    tag: 'iOS 18/26',
    icon: Sun,
    preview: {
      bg: '#FFFFFF',
      sent: '#007AFF',
      recv: '#E9E9EB',
      text: '#000000',
    },
  },
  {
    id: 'whatsapp',
    title: 'WhatsApp Dark',
    subtitle: 'Classic Dark #111B21 · WhatsApp Green #005C4B · Doodle Pattern',
    tag: 'WhatsApp',
    icon: MessageSquare,
    preview: {
      bg: '#0B141A',
      sent: '#005C4B',
      recv: '#202C33',
      text: '#E9EDEF',
    },
  },
]

export default function ChatAppearanceModal({
  isOpen,
  onClose,
  currentPreset,
  onSelectPreset,
}: ChatAppearanceModalProps) {
  if (!isOpen) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm animate-fadeIn"
      style={{
        fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'SF Pro Display', sans-serif",
      }}
      onClick={e => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="bg-[#1C1C1E] border border-[rgba(255,255,255,0.12)] rounded-[20px] max-w-md w-full p-5 shadow-2xl text-white animate-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="flex items-center justify-between pb-4 border-b border-[rgba(255,255,255,0.1)]">
          <div>
            <h3 className="text-[17px] font-semibold text-white tracking-tight">
              Chat Appearance
            </h3>
            <p className="text-[13px] text-[#8E8E93] mt-0.5">
              Choose your visual design system
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-full hover:bg-[rgba(255,255,255,0.1)] text-[#8E8E93] hover:text-white transition"
            aria-label="Close"
          >
            <X size={18} />
          </button>
        </div>

        {/* Presets List */}
        <div className="space-y-3 pt-4">
          {PRESETS.map(p => {
            const isSelected = currentPreset === p.id
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  onSelectPreset(p.id)
                  onClose()
                }}
                className={`w-full text-left p-3.5 rounded-[14px] border transition flex items-center gap-3.5 ${
                  isSelected
                    ? 'bg-[rgba(0,122,255,0.15)] border-[#007AFF] ring-1 ring-[#007AFF]'
                    : 'bg-[rgba(255,255,255,0.04)] border-[rgba(255,255,255,0.08)] hover:bg-[rgba(255,255,255,0.08)]'
                }`}
              >
                {/* Visual miniature bubble preview */}
                <div
                  className="w-14 h-14 rounded-[10px] p-1.5 flex flex-col justify-between shrink-0 border border-[rgba(255,255,255,0.1)]"
                  style={{ background: p.preview.bg }}
                >
                  <div
                    className="w-7 h-2.5 rounded-[5px] self-start"
                    style={{ background: p.preview.recv }}
                  />
                  <div
                    className="w-8 h-2.5 rounded-[5px] self-end"
                    style={{ background: p.preview.sent }}
                  />
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-[15px] font-semibold text-white truncate">
                      {p.title}
                    </span>
                    <span className="text-[10px] font-bold px-1.5 py-0.2 rounded-md bg-[rgba(255,255,255,0.1)] text-[#8E8E93] shrink-0">
                      {p.tag}
                    </span>
                  </div>
                  <p className="text-[12px] text-[#8E8E93] truncate mt-0.5">
                    {p.subtitle}
                  </p>
                </div>

                {isSelected ? (
                  <div className="w-6 h-6 rounded-full bg-[#007AFF] text-white flex items-center justify-center shrink-0">
                    <Check size={14} strokeWidth={2.5} />
                  </div>
                ) : (
                  <div className="w-6 h-6 rounded-full border border-[rgba(255,255,255,0.2)] shrink-0" />
                )}
              </button>
            )
          })}
        </div>

        <div className="pt-4 text-center">
          <p className="text-[11px] text-[#8E8E93]">
            Appearance preset persists in your browser session.
          </p>
        </div>
      </div>
    </div>
  )
}
