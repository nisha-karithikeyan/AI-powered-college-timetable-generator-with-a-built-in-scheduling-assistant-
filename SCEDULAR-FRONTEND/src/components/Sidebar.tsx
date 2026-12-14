import type { Page, UserRole } from '../types'
import { facultyNavItems, hodNavItems } from '../navItems'
import Avatar from './Avatar'
import { getSession } from '../session'

export default function Sidebar({
  page,
  navigate,
  open,
  role = 'FACULTY',
  userName = '',
  userDesignation = 'Faculty',
  unreadChatCount = 0,
}: {
  page: Page
  navigate: (p: Page) => void
  open: boolean
  role?: UserRole
  userName?: string
  userDesignation?: string
  unreadChatCount?: number
}) {
  const items = role === 'HOD' ? hodNavItems : facultyNavItems

  return (
    <aside
      className="glass-chrome hidden md:flex flex-col rounded-2xl transition-all duration-300 overflow-hidden flex-shrink-0"
      style={{
        width: open ? 252 : 0,
        minWidth: open ? 252 : 0,
        opacity: open ? 1 : 0,
        WebkitFontSmoothing: 'antialiased',
        MozOsxFontSmoothing: 'grayscale',
      }}
    >
      {/* Brand */}
      <div className="px-5 py-5 border-b border-white/10 sidebar-brand-border">
        <div className="flex items-center gap-3">
          <img
            src={`${import.meta.env.BASE_URL}PEC_ICON.jpeg`}
            alt="Panimalar Engineering College"
            className="w-10 h-10 flex-shrink-0 object-contain rounded-lg"
          />
          <div>
            <p className="font-display font-900 text-[18px] leading-tight text-white sidebar-brand-title tracking-[0.15em]"
               style={{ textShadow: '0 0 20px rgba(255,255,255,0.3)' }}>
              SCEDULAR
            </p>
            <p className="text-white/60 sidebar-brand-sub text-[13px] font-500 tracking-wide mt-0.5">Panimalar · AI&amp;DS</p>
          </div>
        </div>
      </div>

      {/* Portal badge */}
      <div className="px-5 py-2 bg-white/5 border-b border-white/5 text-[11.5px] font-800 tracking-[0.22em] text-cyan-300 text-center uppercase sidebar-portal-badge">
        {role === 'HOD' ? 'HOD PORTAL' : 'FACULTY PORTAL'}
      </div>

      {/* Nav */}
      <nav className="flex-1 py-3 overflow-y-auto glass-scrollarea px-3 space-y-1">
        {items.map(item => {
          const isChat = item.page === 'chat'
          const showBadge = isChat && unreadChatCount > 0
          return (
            <button
              key={item.page + item.label}
              onClick={() => navigate(item.page)}
              className={`w-full flex items-center justify-between px-3.5 py-3 text-[15.5px] rounded-xl transition-all text-left sidebar-nav-item ${
                page === item.page
                  ? 'glass-pill-active text-[color:var(--ink-800)] font-800'
                  : 'text-white/80 hover:bg-white/10 hover:text-white font-600'
              }`}
              style={{ letterSpacing: '0.01em' }}
            >
              <div className="flex items-center gap-3 min-w-0">
                <item.icon size={20} strokeWidth={2} className="flex-shrink-0" />
                <span className="whitespace-nowrap overflow-hidden text-ellipsis">{item.label}</span>
              </div>
              {showBadge && (
                <span className="ml-2 px-2 py-0.5 rounded-full bg-rose-500 text-white text-xs font-800 shadow-sm animate-pulse">
                  {unreadChatCount > 99 ? '99+' : unreadChatCount}
                </span>
              )}
            </button>
          )
        })}
      </nav>

      {/* User footer */}
      <div className="p-4 border-t border-white/10 sidebar-footer-border">
        <div className="flex items-center gap-3 px-1 py-1">
          <Avatar id={getSession()?.user.facultyId ?? ''} name={userName} photoAt={getSession()?.user.photoAt ?? null} size={36} />
          <div className="flex-1 min-w-0">
            <p className="text-[15px] font-700 truncate text-white sidebar-user-name tracking-wide">{userName}</p>
            <p className="text-white/55 sidebar-user-desig text-[13px] font-500 truncate">{userDesignation} · AI&amp;DS</p>
          </div>
        </div>
      </div>
    </aside>
  )
}
