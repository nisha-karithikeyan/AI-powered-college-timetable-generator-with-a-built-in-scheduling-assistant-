import { useState, useEffect, type FormEvent } from 'react'
import CollegeLogo from './CollegeLogo'
import type { UserRole } from '../types'
import { api, type AuthUser, getApiBase, setCustomApiBase, testApiConnection, DEFAULT_PRODUCTION_API } from '../api'
import { setSession, clearSession } from '../session'
import { isApiError, toUserMessage } from '../errors'
import { InlineError } from './Feedback'
import {
  isBiometricsAvailable,
  getEnrolledBiometrics,
  enrollBiometrics,
  authenticateWithBiometrics,
  updateBiometricToken,
  clearBiometrics,
  type BiometricProfile,
} from '../biometrics'
import { Fingerprint, ScanFace, KeyRound, Settings, CheckCircle2, AlertCircle, RefreshCw } from 'lucide-react'

interface LoginPageProps {
  onLogin: (userContext: {
    role: UserRole
    facultyId: string
    name: string
    designation: string
  }) => void
}

export default function LoginPage({ onLogin }: LoginPageProps) {
  const [facultyId, setFacultyId] = useState('')
  const [pass, setPass] = useState('')
  const [showPass, setShowPass] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [mode, setMode] = useState<'login' | 'ask' | 'code'>('login')
  const [code, setCode] = useState('')
  const [newPass, setNewPass] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const [showServerModal, setShowServerModal] = useState(false)
  const [serverUrl, setServerUrl] = useState(getApiBase())
  const [testingConnection, setTestingConnection] = useState(false)
  const [connectionStatus, setConnectionStatus] = useState<{ ok: boolean; message: string } | null>(null)

  // Biometrics (Face ID, Fingerprint, Device Screen Lock)
  const [biometricProfile, setBiometricProfile] = useState<BiometricProfile | null>(() => getEnrolledBiometrics())
  const [biometricsSupported, setBiometricsSupported] = useState(false)
  const [showBiometricUnlock, setShowBiometricUnlock] = useState<boolean>(() => Boolean(getEnrolledBiometrics()))
  const [enableBiometricOnLogin, setEnableBiometricOnLogin] = useState(true)
  const [authenticatingBiometric, setAuthenticatingBiometric] = useState(false)

  useEffect(() => {
    isBiometricsAvailable().then(supported => {
      setBiometricsSupported(supported)
    })
  }, [])

  async function handleBiometricUnlock() {
    setError(null)
    setAuthenticatingBiometric(true)
    try {
      const res = await authenticateWithBiometrics()
      if (!res.ok) {
        if (res.cancelled) {
          return
        }
        setError(res.error || 'Biometric verification failed.')
        return
      }

      const prof = res.profile!
      // Set session identity
      setSession({
        token: prof.token,
        user: {
          facultyId: prof.facultyId,
          name: prof.name,
          designation: prof.designation,
          department: prof.department,
          role: prof.role as UserRole,
        },
      })

      // Validate with server
      try {
        const me = await api.auth.me()
        onLogin({
          role: me.role as UserRole,
          facultyId: me.facultyId,
          name: me.name,
          designation: me.designation || 'Faculty',
        })
      } catch (err) {
        if (isApiError(err) && (err.kind === 'auth' || err.status === 401)) {
          clearSession()
          setError('Session expired. Enter your password once to refresh your biometric login.')
          setFacultyId(prof.facultyId)
          setShowBiometricUnlock(false)
          return
        }
        // Offline or temporary issue: still proceed with stored session
        onLogin({
          role: prof.role as UserRole,
          facultyId: prof.facultyId,
          name: prof.name,
          designation: prof.designation || 'Faculty',
        })
      }
    } catch (err: any) {
      setError(err?.message || 'Biometric unlock failed.')
    } finally {
      setAuthenticatingBiometric(false)
    }
  }

  async function handleTestConnection() {
    setTestingConnection(true)
    setConnectionStatus(null)
    try {
      const res = await testApiConnection(serverUrl)
      if (res.ok) {
        setConnectionStatus({ ok: true, message: 'Server is online & reachable!' })
      } else {
        setConnectionStatus({ ok: false, message: res.error || 'Cannot reach server' })
      }
    } catch (e: any) {
      setConnectionStatus({ ok: false, message: e?.message || 'Connection test failed' })
    } finally {
      setTestingConnection(false)
    }
  }

  async function handleSaveServer(e: FormEvent) {
    e.preventDefault()
    setCustomApiBase(serverUrl.trim() || null)
    setShowServerModal(false)
    window.location.reload()
  }

  async function handleForgot(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setSubmitting(true)
    try {
      if (mode === 'ask') {
        if (!facultyId.trim()) { setError('Enter your Faculty ID or email.'); return }
        const r = await api.auth.forgot(facultyId.trim())
        setNotice(r.sentTo ? `A 6-digit code was sent to ${r.sentTo}.` : r.message)
        setMode('code')
      } else {
        const r = await api.auth.reset(facultyId.trim(), code.trim(), newPass)
        setNotice(r.message)
        setMode('login'); setCode(''); setNewPass(''); setPass('')
      }
    } catch (err) {
      setError(toUserMessage(err, mode === 'ask' ? 'We could not send a reset code. Please try again.' : 'We could not reset your password. Please try again.'))
    } finally {
      setSubmitting(false)
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)

    const id = facultyId.trim().replace(/\s*-\s*/g, '-')
    const password = pass.trim()
    if (!id || !password) {
      setError('Faculty ID and password are required.')
      return
    }

    setSubmitting(true)
    try {
      // Authentication is performed by the backend against the faculty table.
      const res = await api.auth.login(id, password)
      const user: AuthUser = res.user
      setSession({ token: res.token, user })

      // Enroll or refresh biometrics
      if (enableBiometricOnLogin && biometricsSupported) {
        try {
          await enrollBiometrics(res.token, user)
        } catch {
          // Non-blocking: standard login still succeeds
        }
      } else if (biometricProfile && biometricProfile.facultyId === user.facultyId) {
        updateBiometricToken(res.token)
      }

      onLogin({
        role: user.role as UserRole,
        facultyId: user.facultyId,
        name: user.name,
        designation: user.designation || 'Faculty',
      })
    } catch (err: any) {
      if (isApiError(err)) {
        if (err.status === 401) {
          setError('Invalid Faculty ID or password.')
        } else if (err.status === 429) {
          setError('Too many attempts. Please wait a few minutes and try again.')
        } else if (err.status === 404) {
          setError(`API not found (404) at ${getApiBase()}. Tap Server Settings below to verify URL.`)
        } else if (err.kind === 'network' || err.status === 0) {
          setError(`Cannot connect to server at ${getApiBase()}. Check your internet or Server Settings.`)
        } else if (err.status >= 500) {
          setError(`Server error (${err.status}): ${err.technical || 'Something went wrong on the server.'}`)
        } else {
          setError(err.technical || toUserMessage(err, 'We could not sign you in. Please try again.'))
        }
      } else {
        const msg = String(err?.message || '')
        if (/failed to fetch|network|load failed/i.test(msg)) {
          setError(`Cannot reach server at ${getApiBase()}. Tap Server Settings below to check URL.`)
        } else {
          setError(toUserMessage(err, 'We could not sign you in. Please try again.'))
        }
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center relative overflow-hidden">
      <div className="app-wallpaper"><div className="blob" /></div>

      <div className="relative z-10 w-full max-w-[30rem] px-4">
        {showBiometricUnlock && biometricProfile ? (
          <div className="login-panel glass-strong rounded-[2rem] overflow-hidden rise-in">
            <div className="px-5 sm:px-8 pt-6 sm:pt-9 pb-3 text-center">
              <div className="panimalar-logo-container w-full max-w-[340px] sm:max-w-[420px] mx-auto mb-3 sm:mb-4 p-0 bg-transparent border-0 rounded-none shadow-none">
                <CollegeLogo className="block w-full h-auto" />
              </div>
              <h1 className="flex justify-center">
                <img src={`${import.meta.env.BASE_URL}SCEDULAR_LOGO_TIGHT.png`} alt="SCEDULAR" className="logo-pointer block h-11 sm:h-14 w-auto object-contain" />
              </h1>
            </div>

            <div className="px-5 sm:px-8 pb-7 sm:pb-8 text-center">
              {/* Profile Card */}
              <div className="mx-auto my-3 p-3.5 rounded-2xl bg-white/70 border border-slate-200/80 shadow-sm flex items-center gap-3 text-left">
                <div className="w-11 h-11 rounded-xl bg-gradient-to-br from-[var(--ink-800)] to-[var(--ink-900)] text-white flex items-center justify-center font-bold text-base shadow-sm">
                  {biometricProfile.name.charAt(0).toUpperCase()}
                </div>
                <div className="min-w-0 flex-1">
                  <h2 className="font-700 text-sm sm:text-base text-slate-800 truncate">{biometricProfile.name}</h2>
                  <p className="text-xs text-slate-500 font-500 truncate">
                    {biometricProfile.facultyId} · {biometricProfile.designation || 'Faculty'}
                  </p>
                </div>
              </div>

              {error && (
                <div className="mb-4 text-left">
                  <InlineError message={error} />
                </div>
              )}

              {/* Biometric trigger button */}
              <div className="my-5 flex flex-col items-center justify-center">
                <button
                  type="button"
                  onClick={handleBiometricUnlock}
                  disabled={authenticatingBiometric}
                  className="relative group w-20 h-20 rounded-full flex items-center justify-center bg-gradient-to-br from-[var(--ink-800)] to-[var(--ink-900)] text-white shadow-[0_8px_25px_rgba(var(--ink-rgb),0.35)] ring-4 ring-[color:var(--accent)]/30 hover:scale-105 active:scale-95 transition-all disabled:opacity-60 cursor-pointer"
                  aria-label="Unlock with Face ID or Fingerprint"
                >
                  <span className="absolute inset-0 rounded-full bg-white/20 animate-ping opacity-25 pointer-events-none" />
                  <Fingerprint className="w-10 h-10 transition-transform group-hover:scale-110" />
                </button>
              </div>

              <button
                type="button"
                onClick={handleBiometricUnlock}
                disabled={authenticatingBiometric}
                className="w-full text-white font-600 py-3 rounded-xl transition-all text-sm tracking-wide bg-gradient-to-br from-[var(--ink-800)] to-[var(--ink-900)] ring-1 ring-[color:var(--accent)]/60 shadow-[0_8px_24px_rgba(var(--ink-rgb),0.45)] hover:brightness-110 disabled:opacity-60 mb-2.5 flex items-center justify-center gap-2"
              >
                <ScanFace className="w-4.5 h-4.5" />
                {authenticatingBiometric ? 'Verifying…' : 'Unlock with Face ID / Fingerprint'}
              </button>

              <button
                type="button"
                onClick={() => {
                  setFacultyId(biometricProfile.facultyId)
                  setShowBiometricUnlock(false)
                  setError(null)
                }}
                className="w-full text-slate-700 font-600 py-2.5 rounded-xl border border-slate-300 hover:bg-white/80 transition-all text-sm flex items-center justify-center gap-2"
              >
                <KeyRound className="w-4 h-4 text-slate-500" />
                Use Password
              </button>

              <div className="mt-4 pt-3 border-t border-slate-200/60">
                <button
                  type="button"
                  onClick={() => {
                    clearBiometrics()
                    setBiometricProfile(null)
                    setShowBiometricUnlock(false)
                    setFacultyId('')
                    setPass('')
                    setError(null)
                  }}
                  className="text-xs text-slate-500 hover:text-slate-800 font-500 transition"
                >
                  Switch Account
                </button>
              </div>
            </div>
          </div>
        ) : (
          <form onSubmit={mode === 'login' ? handleSubmit : handleForgot} className="login-panel glass-strong rounded-[2rem] overflow-hidden rise-in">
            <div className="px-5 sm:px-8 pt-6 sm:pt-9 pb-4 sm:pb-6 text-center">
              <div className="panimalar-logo-container w-full max-w-[340px] sm:max-w-[420px] mx-auto mb-3 sm:mb-4 p-0 bg-transparent border-0 rounded-none shadow-none">
                <CollegeLogo className="block w-full h-auto" />
              </div>
              <h1 className="flex justify-center">
                <img src={`${import.meta.env.BASE_URL}SCEDULAR_LOGO_TIGHT.png`} alt="SCEDULAR" className="logo-pointer block h-11 sm:h-14 w-auto object-contain" />
              </h1>
            </div>

            <div className="px-5 sm:px-8 pb-7 sm:pb-8">
              <div className="mb-3.5 sm:mb-4">
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-600 text-slate-500 uppercase tracking-wider">Faculty ID</label>
                  {mode === 'login' && (
                    <span className="text-[10px] text-slate-400 font-500">e.g. FAC-002</span>
                  )}
                </div>
                <input
                  value={facultyId}
                  onChange={e => { setFacultyId(e.target.value); setError(null) }}
                  className="w-full glass-input rounded-xl px-4 py-3 sm:py-2.5 text-base sm:text-sm text-slate-800 transition placeholder:text-slate-400"
                  placeholder={mode === 'login' ? 'FAC-002' : 'Faculty ID or registered email'}
                  autoComplete="username"
                  autoCapitalize="characters"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="next"
                />
              </div>

              {mode === 'code' && (
                <div className="mb-3 grid gap-3">
                  <input value={code} onChange={e => setCode(e.target.value)} inputMode="numeric" maxLength={6} placeholder="6-digit code"
                    className="w-full glass-input rounded-xl px-4 py-3 sm:py-2.5 text-base sm:text-sm text-slate-800 tracking-widest" />
                  <input type="password" value={newPass} onChange={e => setNewPass(e.target.value)} placeholder="New password (min 8 characters)" autoComplete="new-password"
                    className="w-full glass-input rounded-xl px-4 py-3 sm:py-2.5 text-base sm:text-sm text-slate-800" />
                </div>
              )}

              {notice && <p className="text-sm text-emerald-700 font-500 mb-3" role="status">{notice}</p>}

              {mode === 'login' && (
                <div className="mb-2">
                  <label className="block text-xs font-600 text-slate-500 uppercase tracking-wider mb-1.5">Password</label>
                  <div className="relative">
                    <input
                      type={showPass ? 'text' : 'password'}
                      value={pass}
                      onChange={e => { setPass(e.target.value); setError(null) }}
                      className="w-full glass-input rounded-xl px-4 py-3 sm:py-2.5 pr-11 text-base sm:text-sm text-slate-800 transition placeholder:text-slate-400"
                      placeholder="PASSWORD"
                      autoComplete="current-password"
                      enterKeyHint="go"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPass(s => !s)}
                      aria-label={showPass ? 'Hide password' : 'Show password'}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-slate-500 hover:text-[color:var(--ink-800)] hover:bg-white/60 transition"
                    >
                      {showPass ? (
                        <svg className="w-4.5 h-4.5" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88" />
                        </svg>
                      ) : (
                        <svg className="w-4.5 h-4.5" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z" />
                          <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                        </svg>
                      )}
                    </button>
                  </div>
                </div>
              )}

              {error && (
                <div className="mb-3">
                  <InlineError message={error} />
                </div>
              )}

              {mode === 'login' && (
                <div className="flex items-center justify-between mb-5 mt-3">
                  {biometricsSupported ? (
                    <label className="flex items-center gap-2 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={enableBiometricOnLogin}
                        onChange={e => setEnableBiometricOnLogin(e.target.checked)}
                        className="accent-[color:var(--ink-800)]"
                      />
                      <span className="text-xs sm:text-sm text-slate-700 flex items-center gap-1.5 font-500">
                        <Fingerprint className="w-4 h-4 text-[color:var(--ink-800)]" />
                        Face ID / Screen Lock
                      </span>
                    </label>
                  ) : <span />}

                  <button
                    type="button"
                    onClick={() => { setMode('ask'); setError(null); setNotice(null) }}
                    className="text-xs sm:text-sm text-[color:var(--ink-800)] hover:text-[color:var(--ink-900)] font-500 transition"
                  >
                    Forgot Password?
                  </button>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full text-white font-600 py-3 rounded-xl transition-all text-sm tracking-wide bg-gradient-to-br from-[var(--ink-800)] to-[var(--ink-900)] ring-1 ring-[color:var(--accent)]/60 shadow-[0_8px_24px_rgba(var(--ink-rgb),0.45)] hover:brightness-110 disabled:opacity-60"
              >
                {submitting ? 'Please wait…' : mode === 'login' ? 'Sign In to SCEDULAR' : mode === 'ask' ? 'Email me a code' : 'Set new password'}
              </button>

              {biometricProfile && mode === 'login' && (
                <button
                  type="button"
                  onClick={() => { setShowBiometricUnlock(true); setError(null) }}
                  className="w-full mt-3 text-slate-700 font-600 py-2.5 rounded-xl border border-slate-300/80 hover:bg-white/80 transition text-xs flex items-center justify-center gap-2"
                >
                  <ScanFace className="w-4 h-4 text-[color:var(--ink-800)]" />
                  Unlock with Face ID / Fingerprint
                </button>
              )}

              {mode !== 'login' && (
                <button
                  type="button"
                  onClick={() => { setMode('login'); setError(null); setNotice(null) }}
                  className="w-full mt-3 text-slate-600 font-500 py-2 text-xs hover:text-slate-900 transition text-center"
                >
                  Back to sign in
                </button>
              )}

              {/* In-card Server Status indicator */}
              <div className="mt-4 pt-3.5 border-t border-slate-200/70 flex items-center justify-between text-xs text-slate-500">
                <div className="flex items-center gap-1.5 min-w-0 pr-2">
                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse flex-shrink-0" />
                  <span className="truncate text-[11px] text-slate-600 font-mono" title={getApiBase()}>
                    {getApiBase().replace(/^https?:\/\//, '').replace(/\/api$/, '')}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setServerUrl(getApiBase())
                    setConnectionStatus(null)
                    setShowServerModal(true)
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-600 text-indigo-600 hover:text-indigo-800 bg-indigo-50 hover:bg-indigo-100 px-2.5 py-1 rounded-lg transition flex-shrink-0 cursor-pointer"
                >
                  <Settings className="w-3 h-3" />
                  Server Settings
                </button>
              </div>
            </div>
          </form>
        )}

        <div className="flex items-center justify-center gap-3 text-white/70 text-xs mt-5">
          <span>© 2026 Panimalar Engineering College</span>
          <span>•</span>
          <button
            type="button"
            onClick={() => { setServerUrl(getApiBase()); setConnectionStatus(null); setShowServerModal(true) }}
            className="hover:text-white underline transition cursor-pointer"
          >
            Configure Server
          </button>
        </div>

        {showServerModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
            <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl animate-in fade-in zoom-in-95 border border-slate-100">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-base font-bold text-slate-800 flex items-center gap-2">
                  <Settings className="w-4 h-4 text-indigo-600" />
                  Backend Server Address
                </h2>
                <span className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded bg-slate-100 text-slate-600">
                  Android & Web
                </span>
              </div>
              <p className="text-xs text-slate-500 mb-3">
                Change the API address if testing with local backend or deployed Vercel cloud server.
              </p>

              <form onSubmit={handleSaveServer}>
                <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1">
                  API Endpoint (ends with /api)
                </label>
                <input
                  type="url"
                  value={serverUrl}
                  onChange={e => {
                    setServerUrl(e.target.value)
                    setConnectionStatus(null)
                  }}
                  placeholder="https://scedular-api.vercel.app/api"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono mb-2 focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
                  required
                />

                {/* Preset Fast Select */}
                <div className="flex flex-wrap gap-1.5 mb-3">
                  <button
                    type="button"
                    onClick={() => { setServerUrl(DEFAULT_PRODUCTION_API); setConnectionStatus(null) }}
                    className="text-[11px] px-2 py-0.5 rounded border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 transition"
                  >
                    Cloud (Default)
                  </button>
                  <button
                    type="button"
                    onClick={() => { setServerUrl('http://10.0.2.2:8090/api'); setConnectionStatus(null) }}
                    className="text-[11px] px-2 py-0.5 rounded border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 transition"
                  >
                    Android Emulator (10.0.2.2)
                  </button>
                  <button
                    type="button"
                    onClick={() => { setServerUrl('http://localhost:8090/api'); setConnectionStatus(null) }}
                    className="text-[11px] px-2 py-0.5 rounded border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 transition"
                  >
                    Localhost:8090
                  </button>
                </div>

                {/* Connection Test Result */}
                {connectionStatus && (
                  <div className={`mb-3 p-2.5 rounded-lg text-xs flex items-center gap-2 ${
                    connectionStatus.ok
                      ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                      : 'bg-rose-50 text-rose-800 border border-rose-200'
                  }`}>
                    {connectionStatus.ok ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                    ) : (
                      <AlertCircle className="w-4 h-4 text-rose-600 flex-shrink-0" />
                    )}
                    <span className="font-500">{connectionStatus.message}</span>
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={handleTestConnection}
                    disabled={testingConnection}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-500 text-indigo-700 bg-indigo-50 hover:bg-indigo-100 rounded-lg transition disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${testingConnection ? 'animate-spin' : ''}`} />
                    {testingConnection ? 'Testing…' : 'Test Connection'}
                  </button>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowServerModal(false)}
                      className="px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-100 rounded-lg transition"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="px-4 py-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg shadow transition"
                    >
                      Save & Reload
                    </button>
                  </div>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}


