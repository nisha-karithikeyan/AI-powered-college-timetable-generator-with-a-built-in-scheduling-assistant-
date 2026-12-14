import { useState, useEffect } from 'react'
import {
  Sparkles,
  X,
  Send,
  CornerDownLeft,
  RefreshCw,
  Wand2,
  Check,
  AlertCircle,
  Users,
  GraduationCap,
  Building2,
  FileEdit,
  Smile,
  ShieldAlert,
  Flame,
} from 'lucide-react'
import { api } from '../../api'
import Avatar from '../Avatar'
import type { ChatMemberProfile, ChatTeacher } from '../../types'

interface ChatAiDraftModalProps {
  isOpen: boolean
  onClose: () => void
  chatId: string
  isGroup: boolean
  groupName?: string
  otherMember?: ChatMemberProfile | ChatTeacher | null
  currentDraftText?: string
  onInsertText: (text: string) => void
  onSendDirectly: (text: string) => Promise<void>
}

type ToneOption = 'formal' | 'crisp' | 'friendly' | 'urgent'

const TONES: { id: ToneOption; label: string; icon: any; hint: string }[] = [
  { id: 'formal', label: 'Formal', icon: FileEdit, hint: 'Respectful academic tone' },
  { id: 'crisp', label: 'Crisp', icon: Flame, hint: '1-2 lines, fast WhatsApp style' },
  { id: 'friendly', label: 'Friendly', icon: Smile, hint: 'Warm & collegial with emojis' },
  { id: 'urgent', label: 'Urgent', icon: ShieldAlert, hint: 'Direct deadline & action item' },
]

export default function ChatAiDraftModal({
  isOpen,
  onClose,
  chatId,
  isGroup,
  groupName,
  otherMember,
  currentDraftText = '',
  onInsertText,
  onSendDirectly,
}: ChatAiDraftModalProps) {
  const [mode, setMode] = useState<'compose' | 'polish'>('compose')
  const [prompt, setPrompt] = useState('')
  const [polishText, setPolishText] = useState('')
  const [tone, setTone] = useState<ToneOption>('formal')
  const [draftedText, setDraftedText] = useState('')
  const [source, setSource] = useState<'ai' | 'template' | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sendingDirect, setSendingDirect] = useState(false)

  // Reset or initialize when modal opens
  useEffect(() => {
    if (isOpen) {
      setError(null)
      setDraftedText('')
      setSource(null)
      if (currentDraftText.trim()) {
        setMode('polish')
        setPolishText(currentDraftText.trim())
      } else {
        setMode('compose')
        setPolishText('')
      }
    }
  }, [isOpen, currentDraftText])

  if (!isOpen) return null

  const targetTitle = isGroup ? (groupName || 'Group Chat') : (otherMember?.name || 'Colleague')
  const targetSubtitle = isGroup ? 'Group Conversation' : (otherMember?.designation || 'Faculty Member')

  // Contextual quick ideas
  const directIdeas = [
    'Request syllabus Unit notes and study materials',
    'Request class exchange/substitution for tomorrow',
    'Reminder about today’s departmental meeting',
    'Congratulate on recent research publication/award',
    'Check availability for a quick 5-min discussion',
    'Follow up on student internal marks submission',
  ]

  const groupIdeas = [
    'Announce mentoring review session tomorrow at 3 PM',
    'Notice: Complete attendance entry before 4:00 PM today',
    'Department staff meeting reminder in Seminar Hall',
    'Timetable adjustment notice for upcoming labs',
    'Request all mentors to share student progress sheets',
  ]

  const ideas = isGroup ? groupIdeas : directIdeas

  const handleGenerate = async () => {
    const textToDraft = mode === 'polish' ? polishText.trim() : prompt.trim()
    if (!textToDraft) {
      setError('Please type an instruction or choose a preset idea below.')
      return
    }

    setLoading(true)
    setError(null)
    try {
      const res = await api.chat.draftAiMessage({
        chatId,
        prompt: mode === 'compose' ? textToDraft : undefined,
        existingText: mode === 'polish' ? textToDraft : undefined,
        tone,
        intent: mode === 'polish' ? 'polish' : 'compose',
      })
      setDraftedText(res.text)
      setSource(res.source)
    } catch (err: any) {
      setError(err?.message || 'Failed to generate AI draft. Please try again.')
    } finally {
      setLoading(false)
    }
  }

  const handleInsert = () => {
    if (!draftedText.trim()) return
    onInsertText(draftedText.trim())
    onClose()
  }

  const handleSendDirect = async () => {
    if (!draftedText.trim()) return
    setSendingDirect(true)
    try {
      await onSendDirectly(draftedText.trim())
      onClose()
    } catch (err: any) {
      setError(err?.message || 'Failed to send message.')
    } finally {
      setSendingDirect(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75 backdrop-blur-md animate-fadeIn"
      style={{ fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif' }}
      onClick={e => {
        if (e.target === e.currentTarget && !loading && !sendingDirect) onClose()
      }}
    >
      <div className="bg-[#1f2c34] border border-[#2a3942] rounded-3xl max-w-lg w-full max-h-[92vh] flex flex-col shadow-2xl text-[#e9edef] overflow-hidden animate-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#2a3942] flex items-center justify-between bg-[#111b21] shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-tr from-[#00a884]/20 to-teal-400/20 border border-[#00a884]/40 flex items-center justify-center text-[#00a884] shadow-sm shrink-0">
              <Sparkles size={20} className="animate-pulse" />
            </div>
            <div className="min-w-0">
              <h2 className="text-[17px] font-semibold text-[#e9edef] flex items-center gap-2">
                <span>AI Chat Assist</span>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#00a884]/20 text-[#00a884] border border-[#00a884]/30 uppercase tracking-wider">
                  Smart Draft
                </span>
              </h2>
              <div className="flex items-center gap-1.5 text-[12px] text-[#8696a0] truncate mt-0.5">
                <span>To:</span>
                <span className="font-medium text-[#e9edef] truncate">{targetTitle}</span>
                <span>·</span>
                <span className="truncate">{targetSubtitle}</span>
              </div>
            </div>
          </div>

          <button
            onClick={onClose}
            disabled={loading || sendingDirect}
            className="p-2 rounded-full text-[#8696a0] hover:text-[#e9edef] hover:bg-[#202c33] transition disabled:opacity-40"
            aria-label="Close"
          >
            <X size={19} />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 glass-scrollarea">
          {/* Mode Switcher Tabs */}
          <div className="grid grid-cols-2 p-1 bg-[#111b21] rounded-2xl border border-[#2a3942]">
            <button
              type="button"
              onClick={() => {
                setMode('compose')
                setError(null)
              }}
              className={`py-2 px-3 rounded-xl text-[13px] font-medium transition flex items-center justify-center gap-1.5 ${
                mode === 'compose'
                  ? 'bg-[#00a884] text-[#111b21] font-bold shadow'
                  : 'text-[#8696a0] hover:text-[#e9edef]'
              }`}
            >
              <Sparkles size={15} />
              <span>Compose with AI</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('polish')
                setError(null)
                if (!polishText && currentDraftText) {
                  setPolishText(currentDraftText)
                }
              }}
              className={`py-2 px-3 rounded-xl text-[13px] font-medium transition flex items-center justify-center gap-1.5 ${
                mode === 'polish'
                  ? 'bg-[#00a884] text-[#111b21] font-bold shadow'
                  : 'text-[#8696a0] hover:text-[#e9edef]'
              }`}
            >
              <Wand2 size={15} />
              <span>Polish & Rewrite</span>
            </button>
          </div>

          {/* Error notice */}
          {error && (
            <div className="p-3 rounded-2xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-[13px] flex items-start gap-2.5">
              <AlertCircle size={17} className="shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* Mode: Compose */}
          {mode === 'compose' ? (
            <div className="space-y-3">
              <div>
                <label className="block text-[12.5px] font-medium text-[#8696a0] mb-1.5">
                  What would you like the message to say?
                </label>
                <textarea
                  value={prompt}
                  onChange={e => {
                    setPrompt(e.target.value)
                    if (error) setError(null)
                  }}
                  rows={3}
                  placeholder={`e.g. Ask ${isGroup ? 'everyone' : targetTitle.split(' ')[0]} if they can review the 2nd year project presentation list by 4 PM today...`}
                  className="w-full px-3.5 py-2.5 rounded-2xl bg-[#111b21] border border-[#2a3942] text-[#e9edef] placeholder-[#8696a0] text-[14px] focus:outline-none focus:border-[#00a884] transition resize-none leading-relaxed"
                />
              </div>

              {/* Quick suggestion chips */}
              <div>
                <span className="block text-[11.5px] font-semibold text-[#8696a0] uppercase tracking-wider mb-2">
                  Quick Idea Presets
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {ideas.map((idea, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => {
                        setPrompt(idea)
                        if (error) setError(null)
                      }}
                      className="px-2.5 py-1.5 rounded-xl bg-[#111b21] hover:bg-[#202c33] border border-[#2a3942] hover:border-[#00a884]/40 text-[12px] text-[#aebac1] hover:text-[#e9edef] transition text-left"
                    >
                      {idea}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            /* Mode: Polish */
            <div className="space-y-3">
              <div>
                <label className="block text-[12.5px] font-medium text-[#8696a0] mb-1.5">
                  Message draft to polish & refine
                </label>
                <textarea
                  value={polishText}
                  onChange={e => {
                    setPolishText(e.target.value)
                    if (error) setError(null)
                  }}
                  rows={4}
                  placeholder="Paste or type raw draft here (e.g. tomorrow class 3rd period take it for me i have meeting)..."
                  className="w-full px-3.5 py-2.5 rounded-2xl bg-[#111b21] border border-[#2a3942] text-[#e9edef] placeholder-[#8696a0] text-[14px] focus:outline-none focus:border-[#00a884] transition resize-none leading-relaxed"
                />
              </div>
            </div>
          )}

          {/* Tone Selector */}
          <div>
            <label className="block text-[12px] font-medium text-[#8696a0] mb-2">
              Message Tone
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {TONES.map(t => {
                const Icon = t.icon
                const isSelected = tone === t.id
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTone(t.id)}
                    className={`p-2.5 rounded-2xl text-left border transition ${
                      isSelected
                        ? 'bg-[#103629] border-[#00a884] text-[#00a884] shadow-sm'
                        : 'bg-[#111b21] border-[#2a3942] text-[#8696a0] hover:text-[#e9edef] hover:bg-[#202c33]'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 mb-1">
                      <Icon size={14} className={isSelected ? 'text-[#00a884]' : 'text-[#8696a0]'} />
                      <span className="text-[12.5px] font-semibold text-[#e9edef]">{t.label}</span>
                    </div>
                    <p className="text-[10px] text-[#8696a0] leading-tight truncate">{t.hint}</p>
                  </button>
                )
              })}
            </div>
          </div>

          {/* Generate Button */}
          <button
            type="button"
            onClick={handleGenerate}
            disabled={loading || (mode === 'compose' ? !prompt.trim() : !polishText.trim())}
            className="w-full py-3 rounded-2xl bg-[#00a884] hover:bg-[#02906f] active:scale-[0.99] text-[#111b21] font-bold text-[14px] flex items-center justify-center gap-2 transition disabled:opacity-40 disabled:pointer-events-none shadow-md"
          >
            {loading ? (
              <>
                <RefreshCw size={16} className="animate-spin" />
                <span>Writing Draft with AI...</span>
              </>
            ) : (
              <>
                <Sparkles size={16} />
                <span>{mode === 'polish' ? 'Polish Message' : 'Generate AI Draft'}</span>
              </>
            )}
          </button>

          {/* Draft Result Preview */}
          {draftedText && (
            <div className="pt-2 space-y-3 animate-fadeIn">
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-semibold text-[#8696a0] flex items-center gap-1.5">
                  <Check size={14} className="text-[#00a884]" />
                  <span>Draft Preview (editable)</span>
                </span>
                {source === 'ai' ? (
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#103629] text-[#00a884] border border-[#00a884]/30">
                    ✨ AI Generated
                  </span>
                ) : (
                  <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-[#202c33] text-[#8696a0]">
                    ⚡ Smart Template
                  </span>
                )}
              </div>

              {/* WhatsApp green preview bubble */}
              <div className="rounded-2xl p-3.5 bg-[#005c4b] border border-[#005c4b] shadow-md text-[#e9edef] relative group">
                <textarea
                  value={draftedText}
                  onChange={e => setDraftedText(e.target.value)}
                  rows={4}
                  className="w-full bg-transparent text-[#e9edef] text-[15px] focus:outline-none resize-none leading-relaxed tracking-[0.01em]"
                />
                <div className="text-right text-[11px] text-white/50 pt-1">
                  {draftedText.length} characters · {draftedText.split(/\s+/).filter(Boolean).length} words
                </div>
              </div>

              {/* Action Buttons */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleGenerate}
                  disabled={loading}
                  className="py-2.5 px-3 rounded-2xl bg-[#111b21] hover:bg-[#202c33] border border-[#2a3942] text-[#8696a0] hover:text-[#e9edef] text-[13px] font-medium flex items-center justify-center gap-1.5 transition"
                >
                  <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                  <span>Try Another</span>
                </button>

                <button
                  type="button"
                  onClick={handleInsert}
                  className="py-2.5 px-3 rounded-2xl bg-[#202c33] hover:bg-[#2a3942] border border-[#2a3942] text-[#e9edef] text-[13px] font-semibold flex items-center justify-center gap-1.5 transition"
                >
                  <CornerDownLeft size={15} className="text-[#00a884]" />
                  <span>Insert in Chat</span>
                </button>

                <button
                  type="button"
                  onClick={handleSendDirect}
                  disabled={sendingDirect}
                  className="py-2.5 px-3 rounded-2xl bg-[#00a884] hover:bg-[#02906f] active:scale-[0.98] text-[#111b21] text-[13px] font-bold flex items-center justify-center gap-1.5 transition shadow"
                >
                  {sendingDirect ? (
                    <RefreshCw size={14} className="animate-spin" />
                  ) : (
                    <Send size={14} strokeWidth={2.4} />
                  )}
                  <span>Send Directly</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
