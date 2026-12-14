import { useEffect, useState } from 'react'
import { Bell } from 'lucide-react'
import ScedularLogo from './ScedularLogo'
import { requestNotificationPermission } from '../notifications'
import { api } from '../api'

// Global header: system-level controls only (branding, menu toggle,
// notifications, logout, HOD settings). Semester/Year context lives inside
// each feature page (Subject Management, Faculty Allocation, Faculty
// Subject Review, Section Allocation) — never as a global academic selector.
export default function TopBar({
  onToggleSidebar,
  onLogout,
  navigate,
  role,
  unreadChatCount = 0,
}: {
  onToggleSidebar: () => void
  onLogout: () => void
  navigate: (p: any) => void
  role?: 'HOD' | 'FACULTY'
  unreadChatCount?: number
}) {
  const [genStatus, setGenStatus] = useState<{ running: boolean; finishedAt?: number | null; ok?: boolean } | null>(null)

  useEffect(() => {
    let stopped = false
    const checkStatus = async () => {
      try {
        const s = await api.timetable.status()
        if (!stopped) {
          const isRecentlyFinished = !s.running && s.finishedAt && (Date.now() - s.finishedAt < 30_000) && !s.lastError
          setGenStatus({
            running: Boolean(s.running),
            finishedAt: s.finishedAt,
            ok: Boolean(isRecentlyFinished)
          })
        }
      } catch {
        // quiet fallback
      }
    }

    checkStatus()
    const timer = setInterval(checkStatus, 3000)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [])
  return (
    <header className="glass-chrome rounded-xl px-2 sm:px-3 py-1.5 flex items-center gap-2 sm:gap-3 flex-shrink-0 flex-nowrap">
      <button onClick={onToggleSidebar} className="grid place-items-center w-9 h-9 md:w-8 md:h-8 rounded-lg hover:bg-white/15 transition text-white/80">
        <svg className="w-4.5 h-4.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
        </svg>
      </button>

      <div className="flex items-center gap-1.5 min-w-0">
        <ScedularLogo className="w-7 h-7 flex-shrink-0" />
        <span className="text-[0.9286rem] font-800 tracking-[0.2em] text-white whitespace-nowrap">SCEDULAR</span>
        <span className="hidden lg:inline text-[0.75rem] font-500 text-white/45 whitespace-nowrap">AI &amp; DS Timetable Suite</span>
      </div>

      <div className="flex items-center gap-2 ml-auto">
        {/* Background generation status indicator */}
        {genStatus?.running ? (
          <button
            type="button"
            onClick={() => navigate('generate')}
            className="flex items-center gap-2 px-2.5 py-1 rounded-full bg-amber-500/25 text-amber-300 border border-amber-400/40 hover:bg-amber-500/35 transition text-xs font-700 animate-pulse shadow-sm"
            title="Timetable generation is running in the background. Click to open Generate page."
          >
            <span className="w-2 h-2 rounded-full bg-amber-400 inline-block animate-ping" />
            <span className="whitespace-nowrap">⚡ Generating Timetable…</span>
          </button>
        ) : genStatus?.ok ? (
          <button
            type="button"
            onClick={() => navigate('view-timetable')}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/25 text-emerald-300 border border-emerald-400/40 hover:bg-emerald-500/35 transition text-xs font-700 shadow-sm"
            title="Timetable generation completed successfully! Click to view."
          >
            <span>✓ Timetable Ready</span>
          </button>
        ) : null}

        {/* App Notification Icon */}
        <button
          onClick={() => {
            requestNotificationPermission().catch(() => {})
            navigate('chat')
          }}
          title={unreadChatCount > 0 ? `${unreadChatCount} new chat message${unreadChatCount > 1 ? 's' : ''}` : 'Notifications & Chats'}
          aria-label="Notifications"
          className="relative grid place-items-center w-8 h-8 rounded-lg hover:bg-white/15 transition text-white/80 active:scale-95"
        >
          <Bell size={18} strokeWidth={2} />
          {unreadChatCount > 0 && (
            <span className="absolute -top-1 -right-1 min-w-[17px] h-[17px] px-1 rounded-full bg-rose-500 text-white text-[10px] font-800 flex items-center justify-center ring-2 ring-[color:var(--bg-card)] shadow-md animate-pulse">
              {unreadChatCount > 99 ? '99+' : unreadChatCount}
            </span>
          )}
        </button>

        {role === 'HOD' && (
          <button
            onClick={() => navigate('settings')}
            title="Settings"
            className="grid place-items-center w-8 h-8 rounded-lg hover:bg-white/15 transition text-white/70"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          </button>
        )}
        <button
          onClick={onLogout}
          className="flex items-center gap-1.5 h-8 text-[0.9286rem] text-white/80 hover:text-white px-2.5 rounded-lg hover:bg-white/15 transition font-600"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
          </svg>
          <span className="hidden sm:inline">Logout</span>
        </button>
      </div>
    </header>
  )
}
