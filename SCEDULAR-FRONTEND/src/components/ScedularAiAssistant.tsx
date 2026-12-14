import { useState, useRef, useEffect, useCallback, type ReactNode } from 'react'
import {
  Sparkles,
  X,
  Send,
  Bot,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  HelpCircle,
  PenLine,
  Maximize2,
  Minimize2,
  RotateCcw,
} from 'lucide-react'
import { api } from '../api'
import { ErrorState } from './Feedback'
import { toUserMessage } from '../errors'

interface ScedularAiAssistantProps {
  role?: 'FACULTY' | 'HOD'
}

/* ── Typewriter hook: reveals text character-by-character ── */
function useTypewriter(fullText: string, speed = 8) {
  const [visible, setVisible] = useState('')
  const [done, setDone] = useState(false)
  const idx = useRef(0)

  useEffect(() => {
    idx.current = 0
    setVisible('')
    setDone(false)

    if (!fullText) {
      setDone(true)
      return
    }

    const id = setInterval(() => {
      idx.current += 2
      setVisible(fullText.slice(0, idx.current))
      if (idx.current >= fullText.length) {
        clearInterval(id)
        setDone(true)
      }
    }, speed)

    return () => clearInterval(id)
  }, [fullText, speed])

  return { visible, done }
}

/* ── Typing indicator with elapsed progress state ── */
function TypingIndicator({ startTime }: { startTime?: number }) {
  const [elapsed, setElapsed] = useState(0)

  useEffect(() => {
    const start = startTime || Date.now()
    const interval = setInterval(() => {
      setElapsed(Math.floor((Date.now() - start) / 1000))
    }, 1000)
    return () => clearInterval(interval)
  }, [startTime])

  let statusText = 'Thinking...'
  if (elapsed >= 10) {
    statusText = 'Synthesizing complete project summary for HOD Mam... (almost done)'
  } else if (elapsed >= 5) {
    statusText = 'Gathering project stats, timetable runs & workload records... (still working)'
  } else if (elapsed >= 2) {
    statusText = 'Analyzing department data & timetable records...'
  }

  return (
    <div className="flex gap-2.5 justify-start items-start">
      <div className="w-6 h-6 rounded-full bg-[color:var(--b-100)] text-[color:var(--b-700)] border border-[color:var(--b-200)] flex items-center justify-center shrink-0 mt-0.5 shadow-2xs">
        <Bot className="w-3.5 h-3.5" />
      </div>
      <div className="px-4 py-2.5 rounded-2xl rounded-tl-sm bg-white/95 border border-[color:var(--border)] shadow-xs flex flex-col gap-1 backdrop-blur-sm max-w-[85%]">
        <div className="flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-[color:var(--c-500)] animate-bounce" style={{ animationDelay: '0ms' }} />
          <span className="w-2 h-2 rounded-full bg-[color:var(--c-500)] animate-bounce" style={{ animationDelay: '150ms' }} />
          <span className="w-2 h-2 rounded-full bg-[color:var(--c-500)] animate-bounce" style={{ animationDelay: '300ms' }} />
          <span className="ml-1 text-[11px] font-semibold text-slate-600 tracking-wide">{statusText}</span>
        </div>
        {elapsed >= 4 && (
          <div className="flex items-center gap-1.5 pl-0.5 text-[10px] text-slate-400 font-medium">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
            <span>Active inquiry · {elapsed}s elapsed</span>
          </div>
        )}
      </div>
    </div>
  )
}

/* ── Inline format helper for **bold**, *italic* and `code` ── */
function inline(text: string): ReactNode {
  const parts = text.split(/(\*\*.*?\*\*|`.*?`|\*.*?\*)/g)
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={i} className="font-extrabold text-slate-950">
          {part.slice(2, -2)}
        </strong>
      )
    }
    if (part.startsWith('*') && part.endsWith('*')) {
      return (
        <em key={i} className="italic text-slate-900 font-semibold">
          {part.slice(1, -1)}
        </em>
      )
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code key={i} className="font-mono text-[0.8rem] px-1.5 py-0.5 rounded bg-slate-100 text-slate-800 border border-slate-200">
          {part.slice(1, -1)}
        </code>
      )
    }
    return part
  })
}

/* ── Verdict Card: renders structured lab capacity audit results in native SCEDULAR style ── */
function VerdictCard({
  tone,
  title,
  detail,
}: {
  tone: 'FEASIBLE' | 'IMPOSSIBLE' | 'BOTTLENECK' | 'INCONCLUSIVE'
  title: string
  detail?: string
}) {
  const styles = {
    FEASIBLE: {
      border: 'border-emerald-300/80 bg-emerald-50/70',
      badge: 'bg-emerald-100 text-emerald-800 border-emerald-300',
      text: 'text-emerald-900',
      icon: <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />,
      label: 'FEASIBLE',
    },
    IMPOSSIBLE: {
      border: 'border-rose-300/80 bg-rose-50/70',
      badge: 'bg-rose-100 text-rose-800 border-rose-300',
      text: 'text-rose-900',
      icon: <XCircle className="w-4 h-4 text-rose-600 shrink-0" />,
      label: 'PROVEN IMPOSSIBLE',
    },
    BOTTLENECK: {
      border: 'border-amber-300/80 bg-amber-50/70',
      badge: 'bg-amber-100 text-amber-800 border-amber-300',
      text: 'text-amber-900',
      icon: <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />,
      label: 'BOTTLENECK DETECTED',
    },
    INCONCLUSIVE: {
      border: 'border-amber-300/80 bg-amber-50/70',
      badge: 'bg-amber-100 text-amber-800 border-amber-300',
      text: 'text-amber-900',
      icon: <HelpCircle className="w-4 h-4 text-amber-600 shrink-0" />,
      label: 'INCONCLUSIVE',
    },
  }[tone]

  return (
    <div className={`my-2 p-3 rounded-2xl border ${styles.border} shadow-2xs transition-all`}>
      <div className="flex items-center gap-2 mb-1">
        {styles.icon}
        <span className={`px-2 py-0.5 rounded-full text-[0.6875rem] font-700 tracking-wider uppercase border ${styles.badge}`}>
          {styles.label}
        </span>
        <span className={`font-display font-700 text-xs ${styles.text} truncate`}>{title}</span>
      </div>
      {detail && <p className="text-xs text-slate-700 leading-snug pl-6">{inline(detail)}</p>}
    </div>
  )
}

/* ── Metric Tiles: renders key capacity / workload metrics as native stat-tiles ── */
function MetricTiles({ rows }: { rows: string[][] }) {
  if (rows.length < 2) return null
  const headers = rows[0]
  const values = rows[1]

  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2 my-2.5">
      {headers.map((h, i) => (
        <div key={i} className="p-2.5 rounded-xl border border-[color:var(--border)] bg-white/70 shadow-2xs">
          <p className="text-[0.6875rem] font-600 uppercase tracking-wider text-slate-500 truncate">{h}</p>
          <p className="mt-0.5 font-display text-sm font-700 tabular-nums text-slate-900 truncate">
            {values[i] ?? '—'}
          </p>
        </div>
      ))}
    </div>
  )
}

/* ── Card Table: renders data tables (bottlenecks, teachers, schedules) in native SCEDULAR style ── */
function CardTable({ rows }: { rows: string[][] }) {
  if (rows.length === 0) return null
  const [head, ...body] = rows

  return (
    <div className="overflow-x-auto my-2.5 rounded-xl border border-[color:var(--border)] bg-white/95 shadow-2xs">
      <table className="w-full text-left text-xs border-collapse">
        <thead>
          <tr className="bg-[color:var(--surface-2)]/90 border-b border-[color:var(--border)]">
            {head.map((c, ci) => (
              <th key={ci} className="px-3.5 py-2 text-[0.6875rem] font-700 text-slate-700 uppercase tracking-wider whitespace-nowrap">
                {inline(c)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-[color:var(--border)]/40">
          {body.map((r, ri) => (
            <tr key={ri} className="hover:bg-slate-50/70 transition-colors">
              {r.map((c, ci) => (
                <td key={ci} className="px-3.5 py-2 text-slate-700 align-top whitespace-normal">
                  {inline(c)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/* ── Markdown & Structured Feed Renderer: renders conversational text and structured cards ── */
function FormattedText({ text }: { text: string }) {
  if (!text) return null
  const lines = text.split('\n')
  const out: ReactNode[] = []

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim()
    if (!trimmed) {
      out.push(<div key={i} className="h-1.5" />)
      continue
    }

    // 1. Detect Verdict Badges (🟢 FEASIBLE, 🔴 PROVEN IMPOSSIBLE, 🟠 BOTTLENECK DETECTED, 🟡 INCONCLUSIVE)
    const verdictMatch = /^(?:.*?\b)?(🟢|🔴|🟠|🟡)\s*\*{0,2}(FEASIBLE|PROVEN\s*IMPOSSIBLE|PROVEN_IMPOSSIBLE|BOTTLENECK\s*DETECTED|BOTTLENECK_DETECTED|INCONCLUSIVE)\*{0,2}(?::?\s*(.*))?$/i.exec(trimmed)
    if (verdictMatch) {
      const emoji = verdictMatch[1]
      const rawVerdict = verdictMatch[2].toUpperCase().replace(/\s+|_/g, ' ')
      const detail = verdictMatch[3]?.trim()

      let tone: 'FEASIBLE' | 'IMPOSSIBLE' | 'BOTTLENECK' | 'INCONCLUSIVE' = 'FEASIBLE'
      if (emoji === '🔴' || rawVerdict.includes('IMPOSSIBLE')) tone = 'IMPOSSIBLE'
      else if (emoji === '🟠' || rawVerdict.includes('BOTTLENECK')) tone = 'BOTTLENECK'
      else if (emoji === '🟡' || rawVerdict.includes('INCONCLUSIVE')) tone = 'INCONCLUSIVE'

      out.push(
        <VerdictCard
          key={i}
          tone={tone}
          title={rawVerdict}
          detail={detail}
        />
      )
      continue
    }

    // 2. Detect Tables (Markdown | Cell | Cell |)
    if (trimmed.startsWith('|')) {
      const tableRows: string[][] = []
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        const cells = lines[i]
          .trim()
          .replace(/^\||\|$/g, '')
          .split('|')
          .map(c => c.trim())
        if (!cells.every(c => /^:?-{2,}:?$/.test(c))) {
          tableRows.push(cells)
        }
        i++
      }
      i--

      // If it's a 1-row metric summary with 2 to 4 columns, render as interactive MetricTiles
      const isMetricSummary =
        tableRows.length === 2 &&
        tableRows[0].length >= 2 &&
        tableRows[0].length <= 5 &&
        tableRows[0].some(h => /labs|slots|demand|utilization|batch|headroom|capacity/i.test(h))

      if (isMetricSummary) {
        out.push(<MetricTiles key={i} rows={tableRows} />)
      } else {
        out.push(<CardTable key={i} rows={tableRows} />)
      }
      continue
    }

    // 3. Headings (#, ##, ###)
    const heading = /^#{1,4}\s+(.*)$/.exec(trimmed)
    if (heading) {
      out.push(
        <div key={i} className="font-display font-800 text-sm text-slate-950 tracking-tight pt-3 pb-1 border-b border-[color:var(--border)]/70">
          {inline(heading[1])}
        </div>
      )
      continue
    }

    // 4. Bullet lists and Numbered lists
    const bullet = /^[-*•]\s+(.*)$/.exec(trimmed)
    const numbered = /^(\d+)[.)]\s+(.*)$/.exec(trimmed)
    if (bullet || numbered) {
      out.push(
        <div key={i} className="flex items-start gap-2 pl-1.5 py-0.5">
          <span className="text-[color:var(--c-600)] font-bold text-sm shrink-0 select-none">
            {numbered ? `${numbered[1]}.` : '•'}
          </span>
          <span className="flex-1 text-[13.5px] font-[500] text-slate-900 leading-relaxed">
            {inline(bullet ? bullet[1] : numbered![2])}
          </span>
        </div>
      )
      continue
    }

    // 5. Standard Conversational Paragraph
    out.push(
      <p key={i} className="text-[13.5px] font-[500] text-slate-900 leading-relaxed">
        {inline(trimmed)}
      </p>
    )
  }

  return <div className="space-y-1.5">{out}</div>
}

type Draft = { facultyId: string; name: string; email: string | null; subject: string; body: string }

/* ── An email the assistant prepared: native SCEDULAR styled card with Send button ── */
function DraftCard({ draft }: { draft: Draft }) {
  const [subject, setSubject] = useState(draft.subject)
  const [body, setBody] = useState(draft.body)
  const [credentials, setCredentials] = useState<'none' | 'id' | 'new'>('none')
  const [state, setState] = useState<{ kind: 'idle' | 'sending' | 'sent' | 'error'; text?: string }>({ kind: 'idle' })

  const send = async () => {
    setState({ kind: 'sending' })
    try {
      const r = await api.mail.send({ facultyId: draft.facultyId, subject, body, credentials })
      setState({ kind: 'sent', text: `Sent to ${r.to}` })
    } catch (e) {
      setState({ kind: 'error', text: e instanceof Error ? e.message : 'Could not send.' })
    }
  }

  return (
    <div className="mt-2.5 rounded-2xl border border-[color:var(--border)] bg-white/90 p-3.5 space-y-2.5 shadow-xs">
      <p className="text-[0.6875rem] uppercase tracking-wider text-[color:var(--c-700)] font-700">
        Email draft → {draft.name}
        {draft.email ? ` (${draft.email})` : ''}
      </p>
      {!draft.email && (
        <p className="text-xs text-amber-700 bg-amber-50 p-2 rounded-lg border border-amber-200">
          No email address on file for this teacher — add one on the Teachers page first.
        </p>
      )}
      <input
        value={subject}
        onChange={e => setSubject(e.target.value)}
        placeholder="Subject line"
        className="w-full glass-input bg-white border border-[color:var(--border)] rounded-xl px-3 py-1.5 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-[color:var(--c-500)]/30"
      />
      <textarea
        value={body}
        onChange={e => setBody(e.target.value)}
        rows={6}
        placeholder="Message body"
        className="w-full glass-input bg-white border border-[color:var(--border)] rounded-xl px-3 py-2 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-[color:var(--c-500)]/30"
      />
      <div className="flex items-center gap-2 pt-0.5">
        <select
          value={credentials}
          onChange={e => setCredentials(e.target.value as 'none' | 'id' | 'new')}
          className="glass-input bg-white border border-[color:var(--border)] rounded-xl px-2.5 py-1.5 text-xs text-slate-800"
        >
          <option value="none">No login details</option>
          <option value="id">Include login ID</option>
          <option value="new">Include NEW password</option>
        </select>
        <button
          onClick={send}
          disabled={!draft.email || state.kind === 'sending' || state.kind === 'sent'}
          className="ml-auto px-4 py-1.5 rounded-full bg-[color:var(--ink-800)] hover:bg-[color:var(--ink-900)] text-white font-600 text-xs shadow-xs transition disabled:opacity-40"
        >
          {state.kind === 'sending' ? 'Sending…' : state.kind === 'sent' ? 'Sent' : 'Send'}
        </button>
      </div>
      {state.text && (
        <p className={`text-xs font-500 ${state.kind === 'error' ? 'text-rose-600' : 'text-emerald-600'}`}>
          {state.text}
        </p>
      )}
    </div>
  )
}

/* ── Bot message with typewriter effect ── */
function BotMessage({ text, drafts }: { text: string; drafts?: Draft[] }) {
  const { visible, done } = useTypewriter(text, 6)

  return (
    <div className="flex gap-2.5 justify-start">
      <div className="w-6 h-6 rounded-full bg-[color:var(--b-100)] text-[color:var(--b-700)] border border-[color:var(--b-200)] flex items-center justify-center shrink-0 mt-0.5 shadow-2xs">
        <Bot className="w-3.5 h-3.5" />
      </div>
      <div
        style={{ overflowWrap: 'anywhere', wordBreak: 'break-word' }}
        className="px-4 py-3 rounded-2xl rounded-tl-sm bg-white/95 text-slate-800 border border-[color:var(--border)] shadow-xs max-w-[90%] backdrop-blur-sm"
      >
        <FormattedText text={visible} />
        {!done && (
          <span className="inline-block w-1.5 h-3.5 bg-[color:var(--c-500)] ml-0.5 animate-pulse rounded-sm align-middle" />
        )}
        {done && drafts?.map((d, i) => <DraftCard key={i} draft={d} />)}
      </div>
    </div>
  )
}

export default function ScedularAiAssistant({ role = 'FACULTY' }: ScedularAiAssistantProps) {
  const [open, setOpen] = useState(false)
  const [enabled, setEnabled] = useState(true)
  const [statusErr, setStatusErr] = useState<unknown>(null)
  const [statusReloadKey, setStatusReloadKey] = useState(0)

  // ── Adjustable window & maximize state ──
  const [isMaximized, setIsMaximized] = useState(false)
  const [customSize, setCustomSize] = useState<{ width: number; height: number } | null>(null)
  const resizingRef = useRef(false)
  const startDragRef = useRef({ mouseX: 0, mouseY: 0, startW: 0, startH: 0 })

  const drawerRef = useRef<HTMLDivElement>(null)
  const launcherRef = useRef<HTMLButtonElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    setStatusErr(null)
    api.assistant
      .status()
      .then(r => setEnabled(r.enabled))
      .catch(e => setStatusErr(e))
  }, [statusReloadKey])

  const defaultWelcomeMessage = {
    id: 0,
    sender: 'bot' as const,
    text:
      role === 'HOD'
        ? 'Hi! I can look up anything in SCEDULAR — teachers, subjects, sections, workload, timetables, lab capacity — explain how things work, and draft emails for you to send. Pick a preset below or just ask.'
        : 'Hi! I can show your timetable, subjects and results, explain how SCEDULAR works, or help you write something. Pick a preset below or just ask.',
  }

  const [messages, setMessages] = useState<Array<{ sender: 'bot' | 'user'; text: string; id: number; drafts?: Draft[] }>>(() => {
    try {
      const saved = sessionStorage.getItem('scedular_ai_chat_session_history_v1')
      if (saved) {
        const parsed = JSON.parse(saved)
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed
        }
      }
    } catch {}
    return [defaultWelcomeMessage]
  })

  const [sessionId, setSessionId] = useState<string>(() => {
    try {
      const saved = sessionStorage.getItem('scedular_ai_chat_session_id')
      if (saved) return saved
    } catch {}
    const fresh = `sess_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`
    try {
      sessionStorage.setItem('scedular_ai_chat_session_id', fresh)
    } catch {}
    return fresh
  })

  // Persist conversation across drawer close & tab navigation in current browser session
  useEffect(() => {
    try {
      sessionStorage.setItem('scedular_ai_chat_session_history_v1', JSON.stringify(messages))
    } catch {}
  }, [messages])

  const handleClearChat = useCallback(() => {
    try {
      sessionStorage.removeItem('scedular_ai_chat_session_history_v1')
      const fresh = `sess_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`
      sessionStorage.setItem('scedular_ai_chat_session_id', fresh)
      setSessionId(fresh)
    } catch {}
    setMessages([defaultWelcomeMessage])
    setShowChips(true)
  }, [defaultWelcomeMessage.text])

  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const chatEndRef = useRef<HTMLDivElement>(null)
  const msgId = useRef(1)
  const sendStartTimeRef = useRef(0)
  const [showChips, setShowChips] = useState(true)

  // ── Auto-expanding textarea for up to 30 lines ──
  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto'
      const nextH = Math.min(Math.max(40, textareaRef.current.scrollHeight), 300)
      textareaRef.current.style.height = `${nextH}px`
    }
  }, [input])

  const isPoppedByBackButton = useRef(false)

  // ── Clean drawer close: pops the assistant's modal history state if needed ──
  const closeDrawer = useCallback(() => {
    setOpen(false)
    if (window.history.state?.modal === 'scedular-ai' && !isPoppedByBackButton.current) {
      window.history.back()
    }
  }, [])

  // ── Phone Back Button listener: pressing phone back closes chat drawer instead of leaving app ──
  useEffect(() => {
    if (!open) return

    window.history.pushState({ modal: 'scedular-ai' }, '', window.location.hash)
    isPoppedByBackButton.current = false

    const handlePopState = (e: PopStateEvent) => {
      isPoppedByBackButton.current = true
      setOpen(false)
    }

    window.addEventListener('popstate', handlePopState)
    return () => {
      window.removeEventListener('popstate', handlePopState)
    }
  }, [open])

  // ── Outside-click listener: click outside drawer closes it ──
  useEffect(() => {
    if (!open) return
    const handlePointerDown = (e: PointerEvent) => {
      if (resizingRef.current) return
      const target = e.target as Node
      if (
        drawerRef.current &&
        !drawerRef.current.contains(target) &&
        !launcherRef.current?.contains(target)
      ) {
        closeDrawer()
      }
    }
    const timer = setTimeout(() => {
      document.addEventListener('pointerdown', handlePointerDown)
    }, 60)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('pointerdown', handlePointerDown)
    }
  }, [open, closeDrawer])

  // ── Smooth top-left drag resize handler ──
  const onResizeStart = useCallback((e: React.PointerEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const rect = drawerRef.current?.getBoundingClientRect()
    if (!rect) return
    resizingRef.current = true
    startDragRef.current = {
      mouseX: e.clientX,
      mouseY: e.clientY,
      startW: rect.width,
      startH: rect.height,
    }
    const onPointerMove = (moveEv: PointerEvent) => {
      if (!resizingRef.current) return
      const deltaX = startDragRef.current.mouseX - moveEv.clientX
      const deltaY = startDragRef.current.mouseY - moveEv.clientY
      const newW = Math.max(420, Math.min(window.innerWidth - 32, startDragRef.current.startW + deltaX))
      const newH = Math.max(480, Math.min(window.innerHeight - 90, startDragRef.current.startH + deltaY))
      setCustomSize({ width: newW, height: newH })
      setIsMaximized(false)
    }
    const onPointerUp = () => {
      resizingRef.current = false
      document.removeEventListener('pointermove', onPointerMove)
      document.removeEventListener('pointerup', onPointerUp)
    }
    document.addEventListener('pointermove', onPointerMove)
    document.addEventListener('pointerup', onPointerUp)
  }, [])

  type PresetItem = { label: string; prompt: string; type: 'lookup' | 'action' }
  type Preset = { group: string; items: PresetItem[] }

  const hodPresets: Preset[] = [
    {
      group: 'Lab & Capacity Planning',
      items: [
        {
          label: 'Are labs enough next sem?',
          prompt: 'Are our existing number of labs enough for next semester students? Give me a full capacity, workstation and staffing audit.',
          type: 'lookup',
        },
        {
          label: 'Simulate +15% student growth',
          prompt: 'If student intake increases by 15% next semester, are our existing labs and workstations sufficient?',
          type: 'lookup',
        },
        {
          label: 'Can we add an extra section?',
          prompt: 'Can our department physical labs and teachers accommodate an additional section next semester?',
          type: 'lookup',
        },
        {
          label: 'Which labs are underused this week?',
          prompt: 'Which lab rooms are currently underused or have the most available time slots this week?',
          type: 'lookup',
        },
        {
          label: 'Compare Y2 vs Y3 lab utilization',
          prompt: 'Compare Year 2 vs Year 3 lab utilization in terms of scheduled lab hours, slots used, and workload balance.',
          type: 'lookup',
        },
      ],
    },
    {
      group: 'Status',
      items: [
        {
          label: 'Project summary',
          prompt: 'Give me a short summary of the project: counts, the latest timetable run and anything that needs my attention.',
          type: 'lookup',
        },
        {
          label: 'Any timetable problems?',
          prompt: 'Are there any conflicts or unscheduled periods in the latest timetable? Explain them simply.',
          type: 'lookup',
        },
        {
          label: 'Subjects without a teacher',
          prompt: 'Which subject offerings still have no teacher assigned?',
          type: 'lookup',
        },
      ],
    },
    {
      group: 'Teachers',
      items: [
        {
          label: 'Heaviest workloads',
          prompt: 'Show the 10 teachers with the highest weekly load against their limit, as a table.',
          type: 'lookup',
        },
        {
          label: 'Lightest workloads',
          prompt: 'Which teachers have the lightest weekly load right now?',
          type: 'lookup',
        },
        {
          label: 'Best pass percentages',
          prompt: 'Rank teachers by their average past pass percentage and show the top 5 and bottom 5.',
          type: 'lookup',
        },
        {
          label: "Who's free right now?",
          prompt: 'Which faculty members are free right now during the current period?',
          type: 'lookup',
        },
        {
          label: 'Find a substitute for a teacher today',
          prompt: 'Help me find an available qualified substitute teacher for today. Ask me which teacher or period if needed.',
          type: 'lookup',
        },
        {
          label: "Who's on leave this week?",
          prompt: 'Which teachers are on approved or pending leave this week?',
          type: 'lookup',
        },
        {
          label: 'Faculty nearing overload',
          prompt: 'Which faculty members are nearing or have reached their maximum weekly period limit?',
          type: 'lookup',
        },
      ],
    },
    {
      group: 'Sections & timetable',
      items: [
        {
          label: 'Class in-charges',
          prompt: 'List the class in-charge of every section, grouped by semester.',
          type: 'lookup',
        },
        {
          label: 'Timetable of Y4-A',
          prompt: 'Show the timetable of section Y4-A as a table, one row per day.',
          type: 'lookup',
        },
        {
          label: "Any clashes in this week's timetable?",
          prompt: "Are there any teacher or room clashes in this week's generated timetable?",
          type: 'lookup',
        },
        {
          label: 'Unscheduled classes right now',
          prompt: 'Which classes or section subjects could not be scheduled in the latest run?',
          type: 'lookup',
        },
        {
          label: 'Which section has the most free periods?',
          prompt: 'Which section has the highest number of free or unallocated periods in their weekly schedule?',
          type: 'lookup',
        },
      ],
    },
    {
      group: 'Compliance & audit',
      items: [
        {
          label: 'NBA audit readiness check',
          prompt: 'Perform an NBA audit readiness check on our timetable, faculty-to-student workload, and lab allocations.',
          type: 'lookup',
        },
        {
          label: 'Subjects missing L-T-P compliance',
          prompt: 'Which subjects are missing required Lecture-Tutorial-Practical (L-T-P) periods or have zero allocated periods?',
          type: 'lookup',
        },
        {
          label: 'Syllabus coverage status',
          prompt: 'What is the current status of syllabus coverage and required instructional hours across our sections?',
          type: 'lookup',
        },
      ],
    },
    {
      group: 'Exams',
      items: [
        {
          label: "Who hasn't submitted question papers?",
          prompt: "Which teachers haven't submitted their internal assessment question papers yet?",
          type: 'lookup',
        },
        {
          label: 'Draft exam seating plan',
          prompt: 'Draft an internal exam seating plan and hall allotment notice for our department sections.',
          type: 'action',
        },
        {
          label: 'Internal marks pending entry',
          prompt: 'Which subjects or faculty members have internal assessment marks pending entry?',
          type: 'lookup',
        },
      ],
    },
    {
      group: 'Write & help',
      items: [
        {
          label: 'Summarize this week for the Principal',
          prompt: 'Draft a concise weekly department summary report for the Principal highlighting classes held, lab utilization, and faculty coverage.',
          type: 'action',
        },
        {
          label: 'Draft a circular',
          prompt: 'Help me draft an official department circular. Ask me what the subject and key guidelines are.',
          type: 'action',
        },
        {
          label: 'Draft substitute-teacher notice',
          prompt: 'Draft an official substitute-teacher notice for today specifying the teacher, substitute, period, and section.',
          type: 'action',
        },
        {
          label: 'Email: results reminder',
          prompt:
            'Draft an email to the teachers whose past results are missing, asking them to add their pass percentages on the Profile page. Ask me which teacher first if you need to.',
          type: 'action',
        },
        {
          label: 'Email: thank a teacher',
          prompt: 'Help me write a thank-you email to a teacher. Ask me who it is and what for.',
          type: 'action',
        },
        {
          label: 'How does SCEDULAR work?',
          prompt: 'Explain the full SCEDULAR workflow from setup to the printed timetable in 6 short steps.',
          type: 'lookup',
        },
      ],
    },
  ]

  const facultyPresets: Preset[] = [
    {
      group: 'My work',
      items: [
        { label: 'My timetable', prompt: 'Show my weekly timetable as a table, one row per day.', type: 'lookup' },
        {
          label: 'What do I teach?',
          prompt: 'Which subjects and sections do I teach, and how many periods is that per week?',
          type: 'lookup',
        },
        { label: 'My workload', prompt: 'What is my weekly load compared with my limit?', type: 'lookup' },
      ],
    },
    {
      group: 'My results',
      items: [
        {
          label: 'My pass percentages',
          prompt: 'Show the past pass percentages I recorded and my average.',
          type: 'lookup',
        },
      ],
    },
    {
      group: 'Help',
      items: [
        {
          label: 'How do I pick subjects?',
          prompt: 'How do I choose my preferred subjects, and how many can I pick?',
          type: 'lookup',
        },
        {
          label: 'How does SCEDULAR work?',
          prompt: "Explain the SCEDULAR workflow in 5 short steps from a teacher's point of view.",
          type: 'lookup',
        },
        {
          label: 'Write a message to the HOD',
          prompt: 'Help me write a short, polite message to the HOD. Ask me what it is about.',
          type: 'action',
        },
      ],
    },
  ]

  const presets = role === 'HOD' ? hodPresets : facultyPresets

  useEffect(() => {
    if (open) {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' })
    }
  }, [messages, open, sending])

  const messagesRef = useRef(messages)
  messagesRef.current = messages

  const ask = useCallback(
    async (userText: string) => {
      if (!userText.trim() || sending) return
      const history = messagesRef.current
        .slice(1)
        .filter(m => m.text && !m.text.includes("I couldn't get an answer just now") && !m.text.includes('temporarily unavailable'))
        .concat({ sender: 'user' as const, text: userText, id: -1 })
        .map(m => ({
          role: m.sender === 'user' ? ('user' as const) : ('assistant' as const),
          content: m.text,
        }))
      setMessages(prev => [...prev, { sender: 'user', text: userText, id: msgId.current++ }])
      sendStartTimeRef.current = Date.now()
      setSending(true)
      try {
        const res = await api.assistant.chat(history, sessionId)
        if (res.sessionId && res.sessionId !== sessionId) {
          setSessionId(res.sessionId)
          try {
            sessionStorage.setItem('scedular_ai_chat_session_id', res.sessionId)
          } catch {}
        }
        setMessages(prev => [...prev, { sender: 'bot', text: res.reply, drafts: res.drafts, id: msgId.current++ }])
      } catch (err) {
        setMessages(prev => [
          ...prev,
          {
            sender: 'bot',
            text: toUserMessage(err, "I couldn't get an answer just now. Please send that again in a moment."),
            id: msgId.current++,
          },
        ])
      } finally {
        setSending(false)
      }
    },
    [sending, sessionId]
  )

  const handleSend = useCallback(() => {
    const t = input.trim()
    if (!t) return
    setInput('')
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto'
    }
    void ask(t)
  }, [input, ask])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if ((e.key === 'Enter' || e.keyCode === 13) && !e.shiftKey) {
        e.preventDefault()
        handleSend()
      }
    },
    [handleSend]
  )

  if (!enabled) return null // HOD switched SCEDULAR AI off for faculty

  return (
    <>
      {/* ── Floating Launcher Button: native primary gradient & Apple rounded pill ── */}
      <button
        ref={launcherRef}
        onClick={() => setOpen(o => !o)}
        aria-label="SCEDULAR AI Assistant"
        aria-expanded={open}
        title="SCEDULAR AI Assistant"
        className="group fixed bottom-24 md:bottom-6 right-4 md:right-6 z-50 flex items-center justify-center p-3 rounded-full bg-gradient-to-r from-[color:var(--c-600)] to-[color:var(--c-700)] text-white shadow-xl shadow-[rgba(var(--shadow-rgb),0.35)] border border-white/40 hover:brightness-110 hover:scale-105 transition transform cursor-pointer"
      >
        <Sparkles className="w-5 h-5 text-white shrink-0 animate-pulse" />
        <span className="hidden md:block max-w-0 overflow-hidden whitespace-nowrap text-xs font-700 tracking-wide opacity-0 transition-all duration-300 group-hover:ml-2 group-hover:max-w-[7.5rem] group-hover:opacity-100 group-focus-visible:ml-2 group-focus-visible:max-w-[7.5rem] group-focus-visible:opacity-100">
          SCEDULAR AI
        </span>
      </button>

      {/* ── Drawer Shell: adjustable / expandable native SCEDULAR glass surface ── */}
      {open && (
        <div
          ref={drawerRef}
          style={
            isMaximized
              ? { width: 'min(1200px, 96vw)', height: 'min(90vh, 920px)' }
              : customSize
              ? { width: `${customSize.width}px`, height: `${customSize.height}px` }
              : undefined
          }
          className={`fixed bottom-24 md:bottom-20 right-4 md:right-6 z-50 rounded-3xl bg-[color:var(--surface)]/95 backdrop-blur-2xl border border-[color:var(--border)] shadow-2xl flex flex-col overflow-hidden text-slate-800 transition-[width,height] duration-150 ${
            !isMaximized && !customSize
              ? 'w-[94vw] md:w-[700px] max-w-[96vw] h-[720px] max-h-[calc(100vh-8rem)] md:max-h-[88vh]'
              : ''
          }`}
        >
          {/* ── Top-Left Drag Resize Handle ── */}
          <div
            onPointerDown={onResizeStart}
            title="Drag to resize window"
            className="absolute top-0 left-0 w-6 h-6 cursor-nwse-resize z-50 flex items-center justify-center group touch-none select-none"
          >
            <div className="w-3 h-3 border-t-2 border-l-2 border-slate-400 group-hover:border-[color:var(--c-600)] rounded-tl-sm transition-colors" />
          </div>
          {/* ── Left Edge Resize Handle ── */}
          <div
            onPointerDown={onResizeStart}
            title="Drag to resize width"
            className="absolute top-6 left-0 bottom-6 w-2 cursor-ew-resize z-40 touch-none select-none"
          />
          {/* ── Top Edge Resize Handle ── */}
          <div
            onPointerDown={onResizeStart}
            title="Drag to resize height"
            className="absolute top-0 left-6 right-16 h-2 cursor-ns-resize z-40 touch-none select-none"
          />

          {/* ── Header: native surface chrome with title, expand & close controls ── */}
          <div className="p-4 bg-[color:var(--surface-2)]/90 backdrop-blur-md border-b border-[color:var(--border)] flex items-center justify-between shrink-0 pl-7">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="p-2 rounded-xl bg-[color:var(--b-100)] text-[color:var(--b-700)] border border-[color:var(--b-200)] shadow-2xs shrink-0">
                <Bot className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <h3 className="font-display font-700 text-sm text-slate-900 tracking-tight truncate">
                  SCEDULAR AI Assistant
                </h3>
                <span className="inline-block mt-0.5 px-2 py-0.5 rounded-full text-[0.6875rem] font-700 uppercase tracking-wider bg-[color:var(--b-100)] text-[color:var(--b-700)] border border-[color:var(--b-200)]">
                  {role} Mode
                </span>
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                onClick={handleClearChat}
                className="text-slate-500 hover:text-slate-900 p-1.5 rounded-full hover:bg-slate-200/60 transition cursor-pointer"
                title="New conversation / Clear chat"
              >
                <RotateCcw className="w-4 h-4" />
              </button>
              <button
                onClick={() => setIsMaximized(m => !m)}
                className="text-slate-500 hover:text-slate-900 p-1.5 rounded-full hover:bg-slate-200/60 transition cursor-pointer"
                title={isMaximized ? 'Restore normal window' : 'Expand window'}
              >
                {isMaximized ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
              </button>
              <button
                onClick={closeDrawer}
                className="text-slate-500 hover:text-slate-900 p-1.5 rounded-full hover:bg-slate-200/60 transition cursor-pointer"
                title="Close Assistant"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* ── Status Error Banner if offline ── */}
          {statusErr ? (
            <div className="p-3 shrink-0">
              <ErrorState
                compact
                error={statusErr}
                title="Assistant status could not be checked"
                message="You can still type a question; the assistant may be unavailable."
                onRetry={() => setStatusReloadKey(k => k + 1)}
              />
            </div>
          ) : null}

          {/* ── Messages Container ── */}
          <div className="flex-1 p-4 overflow-y-auto space-y-3.5 text-xs">
            {messages.map(m => {
              if (m.sender === 'user') {
                return (
                  <div key={m.id} className="flex gap-2.5 justify-end">
                    <div
                      style={{
                        overflowWrap: 'anywhere',
                        wordBreak: 'break-word',
                        color: '#ffffff',
                      }}
                      className="px-4 py-2.5 rounded-2xl rounded-tr-sm bg-gradient-to-r from-slate-900 to-slate-800 text-white shadow-md border border-white/20 max-w-[85%]"
                    >
                      <p
                        className="text-[14px] leading-relaxed whitespace-pre-wrap font-bold !text-white select-text"
                        style={{ color: '#ffffff', fontWeight: 700 }}
                      >
                        {m.text}
                      </p>
                    </div>
                  </div>
                )
              }
              // Bot message with typewriter effect and interactive structured cards
              return <BotMessage key={m.id} text={m.text} drafts={m.drafts} />
            })}

            {/* ── Suggestion / Preset Pills: styled like dashboard shortcuts ── */}
            {showChips && (
              <div className="space-y-3 pt-2">
                {presets.map(g => (
                  <div key={g.group} className="space-y-1.5">
                    <p className="font-display font-700 text-xs uppercase tracking-wider text-slate-500">
                      {g.group}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {g.items.map(it => (
                        <button
                          key={it.label}
                          onClick={() => {
                            setShowChips(false)
                            void ask(it.prompt)
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-[color:var(--border)] bg-white/70 hover:bg-white text-slate-700 hover:text-slate-950 hover:border-[color:var(--c-500)] text-xs font-600 transition shadow-2xs cursor-pointer"
                        >
                          {it.type === 'action' && (
                            <PenLine className="w-3 h-3 text-[color:var(--c-600)] shrink-0" />
                          )}
                          <span>{it.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Typing indicator while awaiting reply */}
            {sending && <TypingIndicator startTime={sendStartTimeRef.current} />}

            <div ref={chatEndRef} />
          </div>

          {/* ── Footer Input Bar: auto-expanding textarea supporting up to 30 lines, Enter to send ── */}
          <div className="p-3 bg-[color:var(--surface-2)]/90 backdrop-blur-md border-t border-[color:var(--border)] flex items-end gap-2 shrink-0">
            <button
              onClick={() => setShowChips(v => !v)}
              title="Toggle Preset Prompts"
              className={`p-2.5 rounded-xl border border-[color:var(--border)] transition cursor-pointer mb-0.5 shrink-0 ${
                showChips
                  ? 'bg-[color:var(--b-100)] text-[color:var(--b-700)] border-[color:var(--b-300)]'
                  : 'bg-white/70 text-slate-500 hover:text-slate-800 hover:bg-white'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
            </button>
            <div className="flex-1 min-w-0">
              <textarea
                ref={textareaRef}
                rows={1}
                placeholder="Ask SCEDULAR AI (Enter to send, Shift+Enter for new line)..."
                value={input}
                onChange={e => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                className="w-full glass-input bg-white/95 border border-[color:var(--border)] rounded-xl px-3.5 py-2.5 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[color:var(--c-500)]/40 focus:border-[color:var(--c-500)] resize-none leading-relaxed transition-all"
                style={{ minHeight: '40px', maxHeight: '280px' }}
              />
            </div>
            <button
              onClick={handleSend}
              disabled={sending || !input.trim()}
              className="p-2.5 rounded-xl bg-[color:var(--ink-800)] text-white hover:bg-[color:var(--ink-900)] font-bold transition disabled:opacity-40 flex items-center justify-center shadow-xs cursor-pointer mb-0.5 shrink-0"
              title="Send Message (Enter)"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
    </>
  )
}
