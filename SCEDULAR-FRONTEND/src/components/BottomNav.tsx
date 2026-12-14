import { Menu } from 'lucide-react'
import type { Page, UserRole } from '../types'
import { facultyNavItems, hodNavItems } from '../navItems'

export default function BottomNav({
  page,
  navigate,
  role = 'FACULTY',
  unreadChatCount = 0,
  onMore,
}: {
  page: Page
  navigate: (p: Page) => void
  role?: UserRole
  unreadChatCount?: number
  onMore: () => void
}) {
  const isHod = role === 'HOD'
  const items = isHod ? hodNavItems.slice(0, 5) : facultyNavItems.slice(0, 4)
  const moreActive = !isHod && !items.some(i => i.page === page)

  return (
    <nav
      aria-label="Bottom Navigation"
      className="glass-chrome md:hidden fixed bottom-3 sm:bottom-4 inset-x-3 sm:inset-x-6 max-w-[480px] mx-auto z-40 rounded-[24px] sm:rounded-[26px] px-2 py-1 shadow-[0_16px_36px_-4px_rgba(0,45,120,0.16),0_4px_14px_rgba(0,0,0,0.04),inset_0_1.5px_0.5px_#ffffff]"
      style={{
        paddingBottom: 'max(0.35rem, env(safe-area-inset-bottom))',
      }}
    >
      <div className="grid grid-cols-5 items-center justify-items-center gap-1">
        {items.map(item => {
          const active =
            page === item.page ||
            (item.page === 'faculty' && page === 'mail') ||
            (item.page === 'view-timetable' && (page === 'timetable-result' || page === 'edit-timetable'))
          const isChat = item.page === 'chat'
          const showBadge = isChat && unreadChatCount > 0
          return (
            <button
              key={item.page}
              onClick={() => navigate(item.page)}
              title={item.shortLabel || item.label}
              aria-label={item.shortLabel || item.label}
              className={`relative w-full py-1.5 px-1 flex flex-col items-center justify-center rounded-xl transition-all duration-200 active:scale-95 ${
                active
                  ? 'bg-black/[0.05] dark:bg-white/15 text-[color:var(--accent,#007aff)] font-semibold shadow-[0_1px_2px_rgba(0,0,0,0.04)]'
                  : 'text-[#8E8E93] hover:text-[#1C1C1E] dark:hover:text-white'
              }`}
            >
              <item.icon
                size={21}
                strokeWidth={active ? 2.2 : 1.8}
                className={`transition-transform duration-200 ${active ? 'scale-105' : ''}`}
              />
              <span className={`text-[10px] tracking-tight mt-0.5 leading-none ${active ? 'font-600' : 'font-normal'}`}>
                {item.shortLabel || item.label}
              </span>
              {showBadge && (
                <span className="absolute -top-0.5 right-2 min-w-[16px] h-[16px] px-1 rounded-full bg-[#FF3B30] text-white text-[9px] font-800 flex items-center justify-center ring-2 ring-white shadow-sm animate-pulse">
                  {unreadChatCount > 99 ? '99+' : unreadChatCount}
                </span>
              )}
            </button>
          )
        })}

        {!isHod && (
          <button
            onClick={onMore}
            title="More options"
            aria-label="More options"
            className={`w-full py-1.5 px-1 flex flex-col items-center justify-center rounded-xl transition-all duration-200 active:scale-95 ${
              moreActive
                ? 'bg-black/[0.05] dark:bg-white/15 text-[color:var(--accent,#007aff)] font-semibold shadow-[0_1px_2px_rgba(0,0,0,0.04)]'
                : 'text-[#8E8E93] hover:text-[#1C1C1E] dark:hover:text-white'
            }`}
          >
            <Menu
              size={21}
              strokeWidth={moreActive ? 2.2 : 1.8}
              className={`transition-transform duration-200 ${moreActive ? 'scale-105' : ''}`}
            />
            <span className={`text-[10px] tracking-tight mt-0.5 leading-none ${moreActive ? 'font-600' : 'font-normal'}`}>
              More
            </span>
          </button>
        )}
      </div>
    </nav>
  )
}