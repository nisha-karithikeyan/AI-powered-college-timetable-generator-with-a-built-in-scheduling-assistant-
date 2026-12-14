import { createPortal } from 'react-dom'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, Bell, Search, Send, X, Megaphone, Sparkles, Loader2, Wand2, Trash2, FileText, RefreshCw, WifiOff } from 'lucide-react'
import { api, type ChatMsg, type MsgThread } from '../api'
import { getSession } from '../session'
import { isRetryable } from '../errors'
import { notifyError } from '../notify'
import { ErrorState, InlineError } from './Feedback'
import Avatar from './Avatar'
import { compareNames } from '../utils/names'

/**
 * A retryable send failure is ambiguous: the server may have stored the message
 * even though the response never arrived. Never claim it definitely failed.
 */
function deliveryFailureText(error: unknown, kind: 'message' | 'announcement'): string | undefined {
  if (!isRetryable(error)) return undefined
  return kind === 'announcement'
    ? "We couldn't confirm delivery. Check with a teacher before resending."
    : "We couldn't confirm delivery. Check the conversation before retrying."
}

const clock = (iso: string) => {
  const d = new Date(iso), now = new Date()
  const t = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true })
  return d.toDateString() === now.toDateString() ? t : `${d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}, ${t}`
}

/** Bell in the top bar: short plain-text messages between the HOD and teachers (kept for 30 days). */
export default function MessagesPanel({ role }: { role?: 'HOD' | 'FACULTY' }) {
  const me = getSession()?.user.facultyId ?? ''
  const isHod = role === 'HOD'
  const [open, setOpen] = useState(false)
  const [unread, setUnread] = useState(0)
  const [threads, setThreads] = useState<MsgThread[]>([])
  const [active, setActive] = useState<MsgThread | null>(null)
  const [broadcastMode, setBroadcastMode] = useState(false)
  const [msgs, setMsgs] = useState<ChatMsg[]>([])
  const [text, setText] = useState('')
  const [q, setQ] = useState('')
  const [loadError, setLoadError] = useState<unknown>(null)
  const [threadError, setThreadError] = useState<unknown>(null)
  const [sendError, setSendError] = useState<unknown>(null)
  const [connectionIssue, setConnectionIssue] = useState(false)
  const [pendingSend, setPendingSend] = useState<{ toId: string; text: string; broadcast: boolean } | null>(null)
  const [showAiAssist, setShowAiAssist] = useState(false)
  const [aiPrompt, setAiPrompt] = useState('')
  const [aiLoading, setAiLoading] = useState(false)
  const [sending, setSending] = useState(false)
  const [broadcastNotice, setBroadcastNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const endRef = useRef<HTMLDivElement>(null)

  // Polling failures stay quiet: a slim "Reconnecting" strip replaces a wall of
  // red text, and only the first failure of a burst can raise a toast.
  const markLoadFailure = useCallback((error: unknown) => {
    setConnectionIssue(isRetryable(error))
  }, [])

  const refreshCount = useCallback(() => {
    api.messages.unread().then(r => setUnread(r.count)).catch(() => { /* badge only */ })
  }, [])

  const refreshThreads = useCallback(async () => {
    try {
      const t = await api.messages.threads()
      setThreads(t)
      setLoadError(null)
      setConnectionIssue(false)
      // a teacher only ever talks to the HOD, so open that conversation straight away
      if (!isHod) setActive(cur => cur ?? t[0] ?? null)
    } catch (e) {
      setLoadError(e)
      markLoadFailure(e)
    }
  }, [isHod, markLoadFailure])

  const refreshThread = useCallback(async (id: string) => {
    try {
      setMsgs(await api.messages.thread(id))
      setThreadError(null)
      setConnectionIssue(false)
      refreshCount()
    } catch (e) {
      setThreadError(e)
      markLoadFailure(e)
    }
  }, [refreshCount, markLoadFailure])

  const retryConnection = useCallback(() => {
    refreshThreads()
    if (active) refreshThread(active.id)
  }, [active, refreshThread, refreshThreads])

  useEffect(() => { refreshCount(); const i = setInterval(refreshCount, 20_000); return () => clearInterval(i) }, [refreshCount])
  useEffect(() => { if (open) { refreshThreads(); const i = setInterval(refreshThreads, 15_000); return () => clearInterval(i) } }, [open, refreshThreads])
  useEffect(() => { if (open && active) { refreshThread(active.id); const i = setInterval(() => refreshThread(active.id), 8_000); return () => clearInterval(i) } }, [open, active, refreshThread])
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [msgs, active])

  async function send(retry?: { toId: string; text: string }) {
    const targetId = retry?.toId ?? active?.id
    const t = (retry?.text ?? text).trim()
    if (!t || !targetId || sending) return
    setSending(true)
    setSendError(null)
    try {
      await api.messages.send(targetId, t)
      setText(current => (current.trim() === t ? '' : current))
      setPendingSend(null)
      await refreshThread(targetId)
      refreshThreads()
    } catch (e) {
      setSendError(e)
      setPendingSend({ toId: targetId, text: t, broadcast: false })
    } finally {
      setSending(false)
    }
  }

  async function runAiAssist(promptText: string) {
    if (!promptText.trim()) return
    setAiLoading(true); setSendError(null)
    try {
      const res = await api.assistant.chat([
        {
          role: 'user',
          content: `You are an AI assistant helping a college Head of Department (HOD) draft a concise, polite, and professional notification/message for college faculty members.\n\nTask: ${promptText}\n\nWrite ONLY the final message content to be sent. Keep it clear, polite, and under 400 characters without subject line, salutations headers, or markdown quotes.`
        }
      ])
      if (res?.reply) {
        const clean = res.reply.replace(/^["']|["']$/g, '').replace(/^(Subject|Notice|Note):\s*/i, '').trim()
        setText(clean)
      }
    } catch {
      // Graceful fallback templates when offline or GROQ_API_KEY is not configured
      const p = promptText.toLowerCase()
      if (p.includes('meeting')) {
        setText('Dear Faculty, There will be a departmental meeting today at 3:30 PM in the HOD cabin. Please ensure your presence on time.')
      } else if (p.includes('preference') || p.includes('subject')) {
        setText('Dear Faculty, This is a reminder to review and submit your subject choices on SCEDULAR by 5:00 PM today.')
      } else if (p.includes('timetable') || p.includes('schedule')) {
        setText('Dear Faculty, The semester timetable has been updated. Please check your schedule under My Timetable and verify.')
      } else if (p.includes('mark') || p.includes('result') || p.includes('attendance')) {
        setText('Dear Faculty, Kindly complete the attendance and continuous internal assessment (CIA) mark entries on the portal today.')
      } else {
        setText(`Dear Faculty, Please be informed: ${promptText.trim()}.`)
      }
    } finally {
      setAiLoading(false)
    }
  }

  
  async function handleClearAll() {
    if (!window.confirm('Are you sure you want to clear all chat messages? This cannot be undone.')) return
    try {
      await api.messages.clearAll()
      setMsgs([])
      setText('')
      setSendError(null)
      refreshThreads()
      refreshCount()
      if (active && isHod) {
        setActive(null)
      }
    } catch (e) {
      notifyError(e, { key: 'messages-clear-all', message: 'We could not clear the chat. Please try again.' })
    }
  }

  async function handleClearThread() {
    if (!active) return
    if (!window.confirm(`Clear all messages with ${active.name}?`)) return
    try {
      await api.messages.clearThread(active.id)
      setMsgs([])
      setText('')
      setSendError(null)
      refreshThreads()
      refreshCount()
    } catch (e) {
      notifyError(e, { key: 'messages-clear-thread', message: 'We could not clear this conversation. Please try again.' })
    }
  }

  async function broadcastSend(retryText?: string) {
    const t = (retryText ?? text).trim()
    if (!t || sending) return
    if (!retryText && !window.confirm('Send this message to ALL teachers in the department?')) return
    setSending(true); setSendError(null)
    try {
      const res = await api.messages.broadcast(t)
      setBroadcastNotice({ ok: true, text: `Delivered to ${res.count} teachers!` })
      setText('')
      setPendingSend(null)
      setTimeout(() => {
        setBroadcastMode(false)
        setBroadcastNotice(null)
        refreshThreads()
      }, 1500)
    } catch (e) {
      setSendError(e)
      setPendingSend({ toId: '', text: t, broadcast: true })
    } finally {
      setSending(false)
    }
  }

  // inbox order (latest message first); search results A→Z
  const shown = q ? threads.filter(t => t.name.toLowerCase().includes(q.toLowerCase())).sort((a, b) => compareNames(a.name, b.name)) : threads

  return (
    <>
      <button onClick={() => setOpen(o => !o)} title="Messages" className="relative grid place-items-center w-8 h-8 rounded-lg hover:bg-white/15 transition text-white/70">
        <Bell className="w-5 h-5" strokeWidth={2} />
        {unread > 0 && <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-rose-400 text-white text-[0.7143rem] font-700 grid place-items-center">{unread > 99 ? '99+' : unread}</span>}
      </button>

      {open && createPortal(
        <div className="fixed top-14 right-3 z-[100] w-[min(94vw,400px)] h-[min(82vh,580px)] rounded-2xl overflow-hidden flex flex-col bg-slate-900/95 backdrop-blur-xl border border-white/10 shadow-2xl text-slate-100">
          <div className="px-3.5 py-2.5 flex items-center gap-2 border-b border-white/10 shrink-0">
            {broadcastMode ? (
              <button onClick={() => { setBroadcastMode(false); setText(''); setSendError(null); setPendingSend(null) }} className="p-1 rounded-lg hover:bg-white/10" title="Back to inbox"><ArrowLeft className="w-4 h-4" /></button>
            ) : active && isHod ? (
              <button onClick={() => { setActive(null); setMsgs([]); refreshThreads() }} className="p-1 rounded-lg hover:bg-white/10" title="Back to inbox"><ArrowLeft className="w-4 h-4" /></button>
            ) : null}

            {broadcastMode ? (
              <div className="min-w-0">
                <p className="text-sm font-700 text-cyan-300 flex items-center gap-1.5"><Megaphone className="w-4 h-4 text-cyan-400" /> Send to All Teachers</p>
              </div>
            ) : active ? (
              <>
                <Avatar id={active.id} name={active.name} photoAt={active.photoAt} size={32} />
                <div className="min-w-0">
                  <p className="text-sm font-700 truncate">{active.name}</p>
                  <p className="text-[0.7143rem] text-white/45">{active.designation ?? 'Teacher'}</p>
                </div>
              </>
            ) : (
              <div className="min-w-0">
                <p className="text-sm font-700 truncate">Messages</p>
              </div>
            )}

            <div className="ml-auto flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={active ? handleClearThread : handleClearAll}
                title={active ? `Clear chat with ${active.name}` : "Clear all chat messages"}
                className="px-2 py-1 rounded-lg text-rose-400 hover:text-rose-300 hover:bg-rose-500/20 text-xs flex items-center gap-1 transition"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span className="text-[0.7143rem] font-600">{active ? 'Clear' : 'Clear all'}</span>
              </button>
              <button onClick={() => setOpen(false)} className="p-1 rounded-lg hover:bg-white/10" title="Close"><X className="w-4 h-4" /></button>
            </div>
          </div>

          {connectionIssue && (
            <div className="mx-3 mt-2 flex items-center gap-2 rounded-lg border border-amber-400/25 bg-amber-400/10 px-2.5 py-1.5 text-[0.75rem] text-amber-200 shrink-0" role="status">
              <WifiOff className="w-3.5 h-3.5 shrink-0 text-amber-300" />
              <span className="min-w-0 flex-1">Reconnecting to SCEDULAR…</span>
              <button
                type="button"
                onClick={retryConnection}
                className="inline-flex items-center gap-1 rounded-full border border-amber-300/30 px-2 py-0.5 text-[0.7143rem] font-700 text-amber-100 hover:bg-amber-400/15"
              >
                <RefreshCw className="w-2.5 h-2.5" /> Retry
              </button>
            </div>
          )}

          {broadcastMode ? (
            <div className="p-3.5 space-y-3 flex-1 overflow-y-auto flex flex-col">
              <div className="rounded-xl bg-blue-500/15 border border-blue-400/25 p-2.5 text-xs text-blue-200 flex items-start gap-2.5 shrink-0">
                <Megaphone className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-700 text-white">Broadcast Announcement</p>
                </div>
              </div>

              {/* AI Assistant Section */}
              <div className="rounded-xl bg-white/5 border border-white/10 p-3 space-y-2 shrink-0">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-700 text-cyan-300 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-cyan-400" />
                    AI Assist in Typing
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowAiAssist(s => !s)}
                    className="text-[0.7143rem] text-cyan-400 hover:text-cyan-300 underline font-600"
                  >
                    {showAiAssist ? 'Hide templates' : '✨ Ideas & templates'}
                  </button>
                </div>

                {showAiAssist && (
                  <div className="space-y-2 pt-1 border-t border-white/10">
                    <p className="text-[0.6786rem] text-white/50 uppercase tracking-wider font-600">Quick suggestions</p>
                    <div className="flex flex-wrap gap-1.5">
                      {[
                        { label: 'Meeting Notice', prompt: 'Urgent departmental meeting today in HOD cabin' },
                        { label: 'Subject Choices', prompt: 'Reminder to submit subject preferences on SCEDULAR' },
                        { label: 'Timetable Review', prompt: 'Review newly generated semester timetable and allocations' },
                        { label: 'Marks Entry', prompt: 'Complete continuous internal assessment mark entries today' },
                      ].map(tp => (
                        <button
                          key={tp.label}
                          type="button"
                          disabled={aiLoading}
                          onClick={() => runAiAssist(tp.prompt)}
                          className="px-2 py-1 rounded-lg bg-white/10 hover:bg-cyan-500/20 text-[0.7143rem] text-white/80 hover:text-cyan-200 transition text-left"
                        >
                          {tp.label}
                        </button>
                      ))}
                    </div>

                    <div className="pt-1.5 flex gap-1.5">
                      <input
                        value={aiPrompt}
                        onChange={e => setAiPrompt(e.target.value)}
                        onKeyDown={e => e.key === 'Enter' && runAiAssist(aiPrompt)}
                        placeholder="Tell AI what to announce..."
                        className="flex-1 bg-white/10 rounded-lg px-2.5 py-1 text-xs outline-none placeholder:text-white/40 text-white"
                      />
                      <button
                        type="button"
                        disabled={aiLoading || !aiPrompt.trim()}
                        onClick={() => runAiAssist(aiPrompt)}
                        className="px-2.5 py-1 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-900 text-xs font-700 flex items-center gap-1 disabled:opacity-40 transition"
                      >
                        {aiLoading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Wand2 className="w-3 h-3" />}
                        Draft
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Message Composer Area */}
              <div className="space-y-1.5 flex-1 flex flex-col min-h-[140px]">
                <div className="flex items-center justify-between text-[0.7143rem] text-white/50 px-0.5">
                  <span className="font-600">Message to all:</span>
                  {text.trim() && (
                    <button
                      type="button"
                      disabled={aiLoading}
                      onClick={() => runAiAssist(`Polish and professionally refine this message for faculty:\n"${text}"`)}
                      className="text-cyan-400 hover:text-cyan-300 flex items-center gap-1 font-600"
                      title="Refine tone with AI"
                    >
                      {aiLoading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                      Polish draft with AI
                    </button>
                  )}
                </div>
                <textarea
                  value={text}
                  maxLength={1000}
                  rows={5}
                  onChange={e => setText(e.target.value)}
                  placeholder="Type your message for all teachers, or use AI assist above..."
                  className="w-full flex-1 rounded-xl bg-white/10 p-3 text-xs outline-none focus:ring-1 focus:ring-cyan-400 placeholder:text-white/40 text-white resize-y"
                />
                <div className="flex justify-between text-[0.6786rem] text-white/40 px-1 shrink-0">
                  <span>
                    {broadcastNotice && <span className="text-emerald-400 font-600">{broadcastNotice.text}</span>}
                  </span>
                  <span>{text.length}/1000</span>
                </div>
                {sendError != null && (
                  <InlineError
                    dark
                    error={sendError}
                    message={deliveryFailureText(sendError, 'announcement')}
                    onRetry={pendingSend?.broadcast && isRetryable(sendError) ? () => broadcastSend(pendingSend.text) : undefined}
                  />
                )}
              </div>

              {/* Actions Footer */}
              <div className="pt-2 flex items-center justify-between border-t border-white/10 shrink-0">
                <button
                  type="button"
                  onClick={() => { setBroadcastMode(false); setText(''); setSendError(null); setPendingSend(null) }}
                  className="px-3 py-1.5 rounded-lg text-xs font-600 text-white/60 hover:text-white hover:bg-white/10"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!text.trim() || sending}
                  onClick={() => broadcastSend()}
                  className="px-4 py-2 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-500 hover:from-cyan-400 hover:to-blue-400 text-slate-900 text-xs font-700 flex items-center gap-1.5 shadow-lg disabled:opacity-40 transition"
                >
                  {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  Send to All
                </button>
              </div>
            </div>
          ) : !active ? (
            <>
              {isHod && (
                <div className="px-3 pt-2 pb-1 shrink-0">
                  <button
                    onClick={() => { setBroadcastMode(true); setActive(null); setText(''); setSendError(null); setPendingSend(null) }}
                    className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-xl bg-gradient-to-r from-blue-600 via-indigo-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500 text-white text-xs font-700 shadow-lg shadow-indigo-950/40 transition group"
                  >
                    <Megaphone className="w-3.5 h-3.5 text-cyan-300 group-hover:scale-110 transition-transform" />
                    <span>Send Message to All Teachers</span>
                  </button>
                </div>
              )}
              <div className="px-3 py-2 shrink-0">
                <div className="flex items-center gap-2 rounded-xl bg-white/10 px-3 py-1.5">
                  <Search className="w-3.5 h-3.5 text-white/50" />
                  <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search teachers" className="bg-transparent text-xs flex-1 outline-none placeholder:text-white/40 text-white" />
                </div>
              </div>
              {loadError && threads.length === 0 && (
                <div className="px-3 py-2">
                  <ErrorState
                    dark
                    compact
                    error={loadError}
                    title="Messages unavailable"
                    message="We couldn't load your conversations."
                    onRetry={refreshThreads}
                  />
                </div>
              )}
              {loadError && threads.length > 0 && !connectionIssue && (
                <div className="px-3 py-2"><InlineError dark error={loadError} onRetry={refreshThreads} /></div>
              )}
              <div className="flex-1 overflow-y-auto">
                {shown.map(t => (
                  <button key={t.id} onClick={() => setActive(t)} className="w-full text-left px-3.5 py-2.5 flex items-center gap-3 hover:bg-white/10 transition">
                    <Avatar id={t.id} name={t.name} photoAt={t.photoAt} size={36} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-2"><span className="text-[0.9286rem] font-600 truncate">{t.name}</span>{t.lastAt && <span className="ml-auto text-[0.7143rem] text-white/40 shrink-0">{clock(t.lastAt)}</span>}</span>
                      <span className="block text-[0.7857rem] text-white/50 truncate">{t.lastText ? `${t.lastFromMe ? 'You: ' : ''}${t.lastText}` : 'No messages yet'}</span>
                    </span>
                    {t.unread > 0 && <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-cyan-400 text-slate-900 text-[0.7143rem] font-700 grid place-items-center">{t.unread}</span>}
                  </button>
                ))}
                {shown.length === 0 && !loadError && <p className="text-xs text-white/40 text-center py-8">No one found.</p>}
              </div>
            </>
          ) : (
            <>
              <div className="flex-1 overflow-y-auto px-3 py-3 space-y-2">
                {threadError != null && msgs.length === 0 && (
                  <ErrorState
                    dark
                    compact
                    error={threadError}
                    title="Conversation unavailable"
                    message="We couldn't load this conversation."
                    onRetry={() => active && refreshThread(active.id)}
                  />
                )}
                {msgs.length === 0 && !threadError && <p className="text-xs text-white/40 text-center py-8">No messages yet.</p>}
                {msgs.map(m => {
                  const isLeaveLetter = m.text.includes('[Leave Request #') || m.text.includes('To\nThe Head of the Department') || m.text.includes('Subject: Request for leave')
                  return (
                    <div key={m.id} className={`pop-in flex items-end gap-1.5 ${m.fromId === me ? 'justify-end' : 'justify-start'}`}>
                      {m.fromId !== me && active && <Avatar id={active.id} name={active.name} photoAt={active.photoAt} size={24} />}
                      {isLeaveLetter ? (
                        <div style={{ overflowWrap: 'anywhere' }} className={`max-w-[92%] rounded-2xl text-[0.8929rem] overflow-hidden shadow-xl border ${m.fromId === me ? 'bg-cyan-950/80 border-cyan-500/40 text-white rounded-br-md' : 'bg-slate-900/95 border-amber-500/40 text-slate-100 rounded-bl-md'}`}>
                          <div className="bg-amber-500/20 border-b border-amber-500/30 px-3 py-1.5 flex items-center justify-between text-xs text-amber-300 font-700">
                            <span className="flex items-center gap-1.5"><FileText className="w-3.5 h-3.5 text-amber-400" /> Formal Leave Application</span>
                            <span className="text-[0.68rem] bg-amber-400/20 px-2 py-0.5 rounded-full text-amber-200">Full Letter</span>
                          </div>
                          <div className="p-3 space-y-2">
                            <div className="whitespace-pre-wrap leading-relaxed text-[0.8214rem] font-sans bg-black/30 p-2.5 rounded-xl border border-white/10 text-slate-200 font-mono">
                              {m.text}
                            </div>
                          </div>
                          <div className="px-3 pb-1.5 text-[0.6786rem] opacity-60 text-right">
                            {clock(m.sentAt)}{m.fromId === me && (m.readAt ? ' · seen' : '')}
                          </div>
                        </div>
                      ) : (
                        <div style={{ overflowWrap: 'anywhere' }} className={`max-w-[80%] px-3 py-1.5 rounded-2xl text-[0.8929rem] ${m.fromId === me ? 'bg-cyan-500/80 text-white rounded-br-md' : 'bg-white/10 rounded-bl-md'}`}>
                          <span className="whitespace-pre-wrap">{m.text}</span>
                          <span className="block text-[0.6786rem] opacity-60 text-right mt-0.5">{clock(m.sentAt)}{m.fromId === me && (m.readAt ? ' · seen' : '')}</span>
                        </div>
                      )}
                      {m.fromId === me && <Avatar id={me} name={getSession()?.user.name ?? ''} size={24} />}
                    </div>
                  )
                })}
                <div ref={endRef} />
              </div>
              {sendError != null && (
                <div className="px-2.5 pb-1">
                  <InlineError
                    dark
                    error={sendError}
                    message={deliveryFailureText(sendError, 'message')}
                    onRetry={pendingSend && !pendingSend.broadcast && isRetryable(sendError) ? () => send(pendingSend) : undefined}
                  />
                </div>
              )}
              <div className="p-2.5 flex items-center gap-2 border-t border-white/10 shrink-0">
                <input value={text} maxLength={1000} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); send() } }} placeholder="Type a message" className="flex-1 rounded-full bg-white/10 px-3.5 py-2 text-xs outline-none placeholder:text-white/40 text-white" />
                {text.trim() && (
                  <button
                    type="button"
                    disabled={aiLoading}
                    onClick={() => runAiAssist(`Polish and professionally refine this chat message to a teacher:\n"${text}"`)}
                    className="p-2 rounded-full hover:bg-white/10 text-cyan-400"
                    title="Polish with AI"
                  >
                    {aiLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                  </button>
                )}
                <button onClick={() => send()} disabled={!text.trim() || sending} className="p-2 rounded-full bg-cyan-500 text-slate-900 disabled:opacity-40" title="Send message">{sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}</button>
              </div>
            </>
          )}
        </div>
        , document.body)}
    </>
  )
}
