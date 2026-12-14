import { useCallback, useEffect, useState, useRef } from 'react'
import type { Page, UserRole } from './types'
import { ScopeProvider } from './scope'
import { api } from './api'
import { getSession, clearSession, type SessionUser } from './session'
import { fetchSessionQuote } from './quotes'
import { isApiError } from './errors'
import { notifyWarning } from './notify'
import LoginPage from './components/LoginPage'
import Sidebar from './components/Sidebar'
import BottomNav from './components/BottomNav'
import TopBar from './components/TopBar'
import Dashboard from './components/Dashboard'
import ErrorBoundary from './components/ErrorBoundary'
import TeachersPage from './components/TeachersPage'
import MailCompose from './components/MailCompose'
import MobileDrawer from './components/MobileDrawer'
import DataHub from './components/DataHub'
import { UploadCurriculum, UploadWorkload, ConstraintManagement } from './components/UploadPages'
import { GenerateTimetable, TimetableResult, ViewTimetable, EditTimetable } from './components/TimetablePages'
import { ReportsPage } from './components/ReportsPage'
import About from './components/About'
import LeavePage from './components/LeavePage'
import FacultyProfile from './components/FacultyProfile'
import HodSettings from './components/HodSettings'

import FacultySubjectAllocation from './components/FacultySubjectAllocation'
import HodAssignBoard from './components/HodAssignBoard'
import HodFacultyManagement from './components/HodFacultyManagement'
import ScedularAiAssistant from './components/ScedularAiAssistant'
import ChatPage from './components/chat/ChatPage'
import { useChatNotifications } from './useChatNotifications'
import { currentTheme, applyTheme } from './themes'

const PAGES: Page[] = ['dashboard', 'profile', 'faculty-allocation', 'hod-allocation-review', 'hod-faculty-management', 'faculty', 'subjects', 'data-hub', 'upload-curriculum', 'upload-workload', 'constraints', 'generate', 'timetable-result', 'view-timetable', 'edit-timetable', 'reports', 'leave', 'chat', 'settings', 'mail', 'about']
/** Pages whose data/actions are HOD-only. A faculty session must never mount them. */
const HOD_ONLY_PAGES: Page[] = ['hod-allocation-review', 'hod-faculty-management', 'faculty', 'subjects', 'data-hub', 'upload-curriculum', 'upload-workload', 'constraints', 'generate', 'timetable-result', 'edit-timetable', 'reports', 'settings', 'mail']
const isHodOnlyPage = (p: Page) => HOD_ONLY_PAGES.includes(p)
/** The page named in the address bar (#/reports), so links, reload and the browser's Back button work. */
const pageFromHash = (): Page | null => { const p = window.location.hash.replace(/^#\/?/, '') as Page; return PAGES.includes(p) ? p : null }

export default function App() {
  // Identity comes only from the authenticated session — no hardcoded defaults.
  const existing = getSession()
  const initialPage = existing ? (pageFromHash() ?? 'dashboard') : 'login'
  const [page, setPage] = useState<Page>(existing && existing.user.role !== 'HOD' && isHodOnlyPage(initialPage) ? 'dashboard' : initialPage)
  const [visitedPages, setVisitedPages] = useState<Set<Page>>(() => new Set<Page>(existing ? [initialPage, 'chat'] : [initialPage]))
  const mainRef = useRef<HTMLElement | null>(null)
  const pageScrollsRef = useRef<Partial<Record<Page, number>>>({})
  const prevPageRef = useRef<Page>(page)

  useEffect(() => {
    setVisitedPages(prev => {
      if (prev.has(page)) return prev
      const next = new Set(prev)
      next.add(page)
      return next
    })
  }, [page])

  useEffect(() => {
    if (mainRef.current && prevPageRef.current !== page) {
      pageScrollsRef.current[prevPageRef.current] = mainRef.current.scrollTop
      prevPageRef.current = page
      const restoreScroll = pageScrollsRef.current[page] ?? 0
      requestAnimationFrame(() => {
        if (mainRef.current) {
          mainRef.current.scrollTop = restoreScroll
        }
      })
    }
  }, [page])

  const [user, setUser] = useState<SessionUser | null>(existing?.user ?? null)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [lastRunId, setLastRunId] = useState<number | null>(null)

  useEffect(() => {
    if (lastRunId !== null) {
      window.dispatchEvent(new CustomEvent('scedular:timetable-generated', { detail: { runId: lastRunId } }))
    }
  }, [lastRunId])
  const [mailTarget, setMailTarget] = useState<string>('')
  const [chatActive, setChatActive] = useState(false)
  const [initialChatId, setInitialChatId] = useState<string | null>(null)

  const handleNavigateToChat = useCallback((chatId: string) => {
    setInitialChatId(chatId)
    setPage('chat')
  }, [])

  const { unreadCount: unreadChatCount } = useChatNotifications({
    user,
    currentPage: page,
    activeChatId: page === 'chat' && chatActive ? initialChatId : null,
    onNavigateToChat: handleNavigateToChat,
  })

  // On load, re-validate the persisted session against the backend. The role
  // always comes from the database, so a token that is replaced by another tab
  // (or a role changed by the HOD) cannot leave the UI on an HOD page.
  useEffect(() => {
    const syncIdentity = () => {
      if (!getSession()) return
      api.auth
        .me()
        .then(me => setUser({ ...me, designation: me.designation ?? null }))
        .catch(error => {
          // A temporary outage must not sign the user out. Only an actual
          // authentication/permission answer invalidates the stored session.
          if (isApiError(error) && (error.kind === 'auth' || error.kind === 'forbidden')) {
            clearSession()
            setUser(null)
            setPage('login')
          }
        })
    }
    if (getSession()) syncIdentity()
    // Another tab signing in/out replaces localStorage; focusing the window is
    // the cheapest moment to re-check that the role still matches the page.
    window.addEventListener('storage', syncIdentity)
    window.addEventListener('focus', syncIdentity)
    // A page that discovers its bearer token now belongs to another role asks
    // the shell to re-read /auth/me before it redirects.
    window.addEventListener('scedular:refresh-identity', syncIdentity)
    return () => {
      window.removeEventListener('storage', syncIdentity)
      window.removeEventListener('focus', syncIdentity)
      window.removeEventListener('scedular:refresh-identity', syncIdentity)
    }
  }, [])

  // The API client raises this when an authenticated request receives 401.
  // One notification for the whole application, then a clean return to sign-in.
  useEffect(() => {
    const onExpired = () => {
      if (!getSession()) return
      clearSession()
      setUser(null)
      setPage('login')
      notifyWarning('Your session has expired. Please sign in again.', {
        title: 'Session expired',
        key: 'session-expired',
        duration: 6000,
      })
    }
    window.addEventListener('scedular:session-expired', onExpired)
    return () => window.removeEventListener('scedular:session-expired', onExpired)
  }, [])

  // A faculty session (or a stale HOD page opened by URL) is sent home before
  // any HOD-only component starts loading its data.
  useEffect(() => {
    if (user && user.role !== 'HOD' && isHodOnlyPage(page)) setPage('dashboard')
  }, [user, page])

  // lab rooms live inside Settings now: the old Lab Management entry opens that tab
  const navigate = useCallback((p: Page) => {
    if (user?.role !== 'HOD' && isHodOnlyPage(p)) { setPage('dashboard'); return }
    if (p === 'lab-management') { try { sessionStorage.setItem('scedular-settings-tab', 'labs') } catch { /* private window */ } setPage('settings') } else setPage(p)
  }, [user?.role])

  // Keep the address bar and page in step; ensure #/dashboard precedes any subpage
  // in history so clicking the phone's back button always returns to the home page!
  useEffect(() => {
    if (!user || page === 'login') return
    const targetHash = `#/${page}`

    if (page !== 'dashboard') {
      if (!window.history.state?.hasHomeRoot) {
        window.history.replaceState({ page: 'dashboard', isHome: true, hasHomeRoot: true }, '', '#/dashboard')
        window.history.pushState({ page, isHome: false, hasHomeRoot: true }, '', targetHash)
      } else if (window.location.hash !== targetHash) {
        window.history.pushState({ page, isHome: false, hasHomeRoot: true }, '', targetHash)
      }
    } else {
      if (window.location.hash !== '#/dashboard') {
        window.history.replaceState({ page: 'dashboard', isHome: true, hasHomeRoot: true }, '', '#/dashboard')
      } else if (!window.history.state?.hasHomeRoot) {
        window.history.replaceState({ page: 'dashboard', isHome: true, hasHomeRoot: true }, '', '#/dashboard')
      }
    }
  }, [page, user])

  useEffect(() => {
    const onHash = (e: Event) => {
      // If a modal or drawer is active in history state, let the modal handle it
      const popState = (e as PopStateEvent)?.state
      if (popState?.modal || popState?.activeChat || popState?.mobileSidebar) return

      const p = pageFromHash()
      if (!getSession()) return

      // If user went back to empty hash or #/dashboard -> go to home page (dashboard)
      if (!p || p === 'dashboard') {
        setPage('dashboard')
        return
      }
      setPage(user?.role !== 'HOD' && isHodOnlyPage(p) ? 'dashboard' : p)
    }
    window.addEventListener('hashchange', onHash)
    window.addEventListener('popstate', onHash)
    return () => {
      window.removeEventListener('hashchange', onHash)
      window.removeEventListener('popstate', onHash)
    }
  }, [user?.role])

  useEffect(() => {
    if (user?.facultyId) {
      const t = currentTheme(user.facultyId)
      applyTheme(t, user.facultyId)
    } else {
      const t = currentTheme()
      applyTheme(t)
    }
  }, [user?.facultyId])

  const handleLogin = (userCtx: { role: UserRole; facultyId: string; name: string; designation: string }) => {
    // Session already persisted by LoginPage from the backend response.
    fetchSessionQuote() // async — caches in sessionStorage for the session
    setUser({
      facultyId: userCtx.facultyId,
      name: userCtx.name,
      designation: userCtx.designation,
      role: userCtx.role,
    })
    // Apply this specific user's saved theme (or default to ios-liquid)
    const userTheme = currentTheme(userCtx.facultyId)
    applyTheme(userTheme, userCtx.facultyId)
    // Role-based landing: both HOD and FACULTY arrive at the Dashboard.
    setPage('dashboard')
    setVisitedPages(prev => new Set<Page>([...prev, 'dashboard', 'chat']))
  }

  const [drawerOpen, setDrawerOpen] = useState(false)
  const handleLogout = () => {
    api.auth.logout().catch(() => {})
    api.cache.clear()
    clearSession()
    setUser(null)
    setPage('login')
    applyTheme('ios-liquid')
    window.history.replaceState(null, '', window.location.pathname)
  }

  if (!user) {
    return <LoginPage onLogin={handleLogin} />
  }

  const role = user.role
  const facultyId = user.facultyId

  return (
    <ScopeProvider>
      <div className="app-wallpaper">
        <div className="blob" />
      </div>
      <div className={`relative z-10 flex h-[100dvh] max-h-[100dvh] overflow-hidden ${page === 'chat' && chatActive ? 'p-0 gap-0' : page === 'chat' ? 'p-0 md:p-2.5 gap-0 md:gap-2.5' : 'p-1.5 sm:p-2.5 gap-2.5'}`}>
        <Sidebar
          page={page}
          navigate={navigate}
          open={sidebarOpen}
          role={role}
          userName={user.name}
          userDesignation={user.designation || 'Faculty'}
          unreadChatCount={unreadChatCount}
        />
        <div className="flex flex-col flex-1 overflow-hidden gap-0 md:gap-2.5 min-w-0">
          <div className={page === 'chat' ? 'hidden md:block' : ''}>
            <TopBar
              onToggleSidebar={() => (window.matchMedia('(min-width: 768px)').matches ? setSidebarOpen(o => !o) : setDrawerOpen(true))}
              onLogout={handleLogout}
              navigate={navigate}
              role={role}
              unreadChatCount={unreadChatCount}
            />
          </div>
          <main ref={mainRef} className={`${page === 'chat' ? 'p-0 overflow-hidden rounded-none md:rounded-2xl border-0 md:border md:border-[#222e35] bg-[#111b21] scedular-chat' : `glass-main ${page === 'dashboard' ? 'dash-bg' : ''} rounded-2xl overflow-auto glass-scrollarea`} flex-1 min-h-0`}>
            {visitedPages.has('dashboard') && (
              <div
                className={page === 'dashboard' ? 'page-transition p-3 sm:p-5 pb-28 sm:pb-24 md:pb-5 min-h-full' : 'hidden'}
                style={{ display: page === 'dashboard' ? undefined : 'none' }}
              >
                <ErrorBoundary section="Dashboard">
                  <Dashboard navigate={navigate} role={role} userName={user.name} />
                </ErrorBoundary>
              </div>
            )}
            {visitedPages.has('chat') && (
              <div
                className={page === 'chat' ? 'h-full w-full p-0 pb-0 overflow-hidden' : 'hidden'}
                style={{ display: page === 'chat' ? undefined : 'none' }}
              >
                <ChatPage
                  onActiveChatChange={setChatActive}
                  initialChatId={initialChatId}
                  onClearInitialChatId={() => setInitialChatId(null)}
                />
              </div>
            )}
            {visitedPages.has('view-timetable') && (
              <div
                className={page === 'view-timetable' ? 'page-transition p-3 sm:p-5 pb-28 sm:pb-24 md:pb-5 min-h-full' : 'hidden'}
                style={{ display: page === 'view-timetable' ? undefined : 'none' }}
              >
                <ViewTimetable navigate={navigate} role={role} activePage={page} lastRunId={lastRunId} />
              </div>
            )}
            {visitedPages.has('leave') && (
              <div
                className={page === 'leave' ? 'page-transition p-3 sm:p-5 pb-28 sm:pb-24 md:pb-5 min-h-full' : 'hidden'}
                style={{ display: page === 'leave' ? undefined : 'none' }}
              >
                <LeavePage role={role} navigate={navigate} />
              </div>
            )}
            {visitedPages.has('faculty-allocation') && (
              <div
                className={page === 'faculty-allocation' ? 'page-transition p-3 sm:p-5 pb-28 sm:pb-24 md:pb-5 min-h-full' : 'hidden'}
                style={{ display: page === 'faculty-allocation' ? undefined : 'none' }}
              >
                <FacultySubjectAllocation facultyId={facultyId} />
              </div>
            )}
            {visitedPages.has('hod-allocation-review') && role === 'HOD' && (
              <div
                className={page === 'hod-allocation-review' ? 'page-transition p-3 sm:p-5 pb-28 sm:pb-24 md:pb-5 min-h-full' : 'hidden'}
                style={{ display: page === 'hod-allocation-review' ? undefined : 'none' }}
              >
                <HodAssignBoard />
              </div>
            )}
            {visitedPages.has('hod-faculty-management') && role === 'HOD' && (
              <div
                className={page === 'hod-faculty-management' ? 'page-transition p-3 sm:p-5 pb-28 sm:pb-24 md:pb-5 min-h-full' : 'hidden'}
                style={{ display: page === 'hod-faculty-management' ? undefined : 'none' }}
              >
                <HodFacultyManagement />
              </div>
            )}
            {visitedPages.has('profile') && (
              <div
                className={page === 'profile' ? 'page-transition p-3 sm:p-5 pb-28 sm:pb-24 md:pb-5 min-h-full' : 'hidden'}
                style={{ display: page === 'profile' ? undefined : 'none' }}
              >
                <FacultyProfile
                  facultyId={facultyId}
                  onDesignationChange={d => setUser(u => (u ? { ...u, designation: d } : u))}
                />
              </div>
            )}
            {visitedPages.has('faculty') && role === 'HOD' && (
              <div
                className={page === 'faculty' ? 'page-transition p-3 sm:p-5 pb-28 sm:pb-24 md:pb-5 min-h-full' : 'hidden'}
                style={{ display: page === 'faculty' ? undefined : 'none' }}
              >
                <TeachersPage onMail={id => { setMailTarget(id); setPage('mail') }} />
              </div>
            )}
            {visitedPages.has('mail') && role === 'HOD' && (
              <div
                className={page === 'mail' ? 'page-transition p-3 sm:p-5 pb-28 sm:pb-24 md:pb-5 min-h-full' : 'hidden'}
                style={{ display: page === 'mail' ? undefined : 'none' }}
              >
                <MailCompose facultyId={mailTarget} onBack={() => setPage('faculty')} />
              </div>
            )}
            {visitedPages.has('data-hub') && (
              <div
                className={page === 'data-hub' ? 'page-transition p-3 sm:p-5 pb-28 sm:pb-24 md:pb-5 min-h-full' : 'hidden'}
                style={{ display: page === 'data-hub' ? undefined : 'none' }}
              >
                <DataHub navigate={navigate} />
              </div>
            )}
            {visitedPages.has('upload-curriculum') && (
              <div
                className={page === 'upload-curriculum' ? 'page-transition p-3 sm:p-5 pb-28 sm:pb-24 md:pb-5 min-h-full' : 'hidden'}
                style={{ display: page === 'upload-curriculum' ? undefined : 'none' }}
              >
                <UploadCurriculum navigate={navigate} />
              </div>
            )}
            {visitedPages.has('upload-workload') && (
              <div
                className={page === 'upload-workload' ? 'page-transition p-3 sm:p-5 pb-28 sm:pb-24 md:pb-5 min-h-full' : 'hidden'}
                style={{ display: page === 'upload-workload' ? undefined : 'none' }}
              >
                <UploadWorkload navigate={navigate} />
              </div>
            )}
            {visitedPages.has('constraints') && (
              <div
                className={page === 'constraints' ? 'page-transition p-3 sm:p-5 pb-28 sm:pb-24 md:pb-5 min-h-full' : 'hidden'}
                style={{ display: page === 'constraints' ? undefined : 'none' }}
              >
                <ConstraintManagement navigate={navigate} />
              </div>
            )}
            {visitedPages.has('generate') && (
              <div
                className={page === 'generate' ? 'page-transition p-3 sm:p-5 pb-28 sm:pb-24 md:pb-5 min-h-full' : 'hidden'}
                style={{ display: page === 'generate' ? undefined : 'none' }}
              >
                <GenerateTimetable navigate={navigate} onGenerated={setLastRunId} />
              </div>
            )}
            {visitedPages.has('timetable-result') && (
              <div
                className={page === 'timetable-result' ? 'page-transition p-3 sm:p-5 pb-28 sm:pb-24 md:pb-5 min-h-full' : 'hidden'}
                style={{ display: page === 'timetable-result' ? undefined : 'none' }}
              >
                <TimetableResult navigate={navigate} runId={lastRunId} />
              </div>
            )}
            {visitedPages.has('edit-timetable') && (
              <div
                className={page === 'edit-timetable' ? 'page-transition p-3 sm:p-5 pb-28 sm:pb-24 md:pb-5 min-h-full' : 'hidden'}
                style={{ display: page === 'edit-timetable' ? undefined : 'none' }}
              >
                <EditTimetable navigate={navigate} />
              </div>
            )}
            {visitedPages.has('reports') && role === 'HOD' && (
              <div
                className={page === 'reports' ? 'page-transition p-3 sm:p-5 pb-28 sm:pb-24 md:pb-5 min-h-full' : 'hidden'}
                style={{ display: page === 'reports' ? undefined : 'none' }}
              >
                <ReportsPage navigate={navigate} role={role} />
              </div>
            )}
            {visitedPages.has('settings') && role === 'HOD' && (
              <div
                className={page === 'settings' ? 'page-transition p-3 sm:p-5 pb-28 sm:pb-24 md:pb-5 min-h-full' : 'hidden'}
                style={{ display: page === 'settings' ? undefined : 'none' }}
              >
                <HodSettings navigate={navigate} />
              </div>
            )}
            {visitedPages.has('about') && (
              <div
                className={page === 'about' ? 'page-transition p-3 sm:p-5 pb-28 sm:pb-24 md:pb-5 min-h-full' : 'hidden'}
                style={{ display: page === 'about' ? undefined : 'none' }}
              >
                <About navigate={navigate} role={role} />
              </div>
            )}
          </main>
        </div>
      </div>
      {(!chatActive || page !== 'chat') && (
        <BottomNav
          page={page}
          navigate={navigate}
          role={role}
          unreadChatCount={unreadChatCount}
          onMore={() => setDrawerOpen(true)}
        />
      )}
      <MobileDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        page={page}
        navigate={navigate}
        role={role}
        userName={user.name}
        userDesignation={user.designation || 'Faculty'}
        unreadChatCount={unreadChatCount}
        onLogout={handleLogout}
      />
      {page !== 'chat' && <ScedularAiAssistant role={role} />}
    </ScopeProvider>
  )
}
