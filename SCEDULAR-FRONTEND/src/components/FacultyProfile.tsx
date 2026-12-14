import { useEffect, useState } from 'react'
import PhotoUploader from './PhotoUploader'
import { api, type FacultyProfile as FacultyProfileType } from '../api'
import PastResultsEditor from './PastResultsEditor'
import { DesignationSelect } from './ui'
import { ErrorState, InlineError } from './Feedback'
import { notifyError } from '../notify'
import { toUserMessage } from '../errors'
import {
  isBiometricsAvailable,
  getEnrolledBiometrics,
  enrollBiometrics,
  authenticateWithBiometrics,
  clearBiometrics,
} from '../biometrics'
import { getSessionToken } from '../session'
import { Fingerprint, ScanFace, Palette, Check } from 'lucide-react'
import { THEMES, applyTheme, currentTheme } from '../themes'

interface FacultyProfileProps {
  facultyId: string
  onDesignationChange?: (designation: string) => void
}

function display(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return 'Not Set'
  return String(value)
}

function experience(value: number | null | undefined): string {
  if (value === null || value === undefined) return 'Not Set'
  return `${value} yrs`
}

export default function FacultyProfile({ facultyId, onDesignationChange }: FacultyProfileProps) {
  const [profile, setProfile] = useState<FacultyProfileType | null>(null)
  const [loading, setLoading] = useState(true)
  const [photoAt, setPhotoAt] = useState<string | null | undefined>(undefined)
  const [error, setError] = useState<unknown>(null)

  const [prevExp, setPrevExp] = useState('')
  const [currExp, setCurrExp] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveMsg, setSaveMsg] = useState<string | null>(null)
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [contactMsg, setContactMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [savingContact, setSavingContact] = useState(false)
  const [designation, setDesignation] = useState('')
  const [designationMsg, setDesignationMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [savingDesignation, setSavingDesignation] = useState(false)

  // Biometrics (Face ID, Fingerprint, Screen Lock)
  const [isBiometricEnrolled, setIsBiometricEnrolled] = useState(() => {
    const p = getEnrolledBiometrics()
    return Boolean(p && p.facultyId === facultyId)
  })
  const [biometricMsg, setBiometricMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [enrollingBiometric, setEnrollingBiometric] = useState(false)
  const [testingBiometric, setTestingBiometric] = useState(false)

  // Appearance / Personal theme for this faculty login
  const [curTheme, setCurTheme] = useState(() => currentTheme(facultyId))
  useEffect(() => {
    const on = () => setCurTheme(currentTheme(facultyId))
    window.addEventListener('scedular-theme', on)
    return () => window.removeEventListener('scedular-theme', on)
  }, [facultyId])

  async function handleEnableBiometric() {
    if (!profile) return
    setEnrollingBiometric(true)
    setBiometricMsg(null)
    try {
      const token = getSessionToken()
      if (!token) {
        setBiometricMsg({ ok: false, text: 'Active session not found. Please log in again.' })
        return
      }
      const res = await enrollBiometrics(token, {
        facultyId: profile.id,
        name: profile.name || profile.id,
        role: profile.role || 'FACULTY',
        designation: profile.designation,
        department: profile.department,
      })
      if (res.ok) {
        setIsBiometricEnrolled(true)
        setBiometricMsg({ ok: true, text: 'Face ID / Screen Lock enabled on this device.' })
      } else {
        setBiometricMsg({ ok: false, text: res.error || 'Biometric enrollment failed.' })
      }
    } catch (e: any) {
      setBiometricMsg({ ok: false, text: e?.message || 'Failed to enable biometrics.' })
    } finally {
      setEnrollingBiometric(false)
    }
  }

  async function handleTestBiometric() {
    setTestingBiometric(true)
    setBiometricMsg(null)
    try {
      const res = await authenticateWithBiometrics()
      if (res.ok) {
        setBiometricMsg({ ok: true, text: 'Biometric verification successful!' })
      } else if (res.cancelled) {
        setBiometricMsg({ ok: false, text: 'Verification cancelled.' })
      } else {
        setBiometricMsg({ ok: false, text: res.error || 'Verification failed.' })
      }
    } catch (e: any) {
      setBiometricMsg({ ok: false, text: e?.message || 'Biometric test failed.' })
    } finally {
      setTestingBiometric(false)
    }
  }

  function handleRemoveBiometric() {
    clearBiometrics()
    setIsBiometricEnrolled(false)
    setBiometricMsg({ ok: true, text: 'Face ID / Screen Lock removed from this device.' })
  }

  async function load() {
    if (!facultyId) {
      setLoading(false)
      setError('No authenticated faculty identity.')
      return
    }
    setLoading(true)
    try {
      const p = await api.faculty.profile(facultyId)
      setProfile(p)
      setPhotoAt((p as any).photoAt ?? null)
      setPrevExp(p.previousExperience != null ? String(p.previousExperience) : '')
      setCurrExp(p.currentExperience != null ? String(p.currentExperience) : '')
      setEmail(p.email ?? '')
      setPhone(p.phone ?? '')
      setDesignation(p.designation ?? '')
      setError(null)
    } catch (e) {
      setError(e)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
    isBiometricsAvailable()
    const p = getEnrolledBiometrics()
    setIsBiometricEnrolled(Boolean(p && p.facultyId === facultyId))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facultyId])

  // Live calculation of decimal sum and rounded total for policy
  const pVal = prevExp.trim() === '' ? null : Number(prevExp)
  const cVal = currExp.trim() === '' ? null : Number(currExp)
  const hasInput = pVal !== null || cVal !== null
  const liveSum = Math.round(((pVal ?? 0) + (cVal ?? 0)) * 100) / 100
  const liveRounded = Math.round(liveSum)

  async function handleSave() {
    if (!profile) return
    setSaving(true)
    setSaveMsg(null)
    setError(null)

    const p = prevExp.trim() === '' ? null : Number(prevExp)
    const c = currExp.trim() === '' ? null : Number(currExp)

    if (p !== null && (isNaN(p) || p < 0)) {
      setSaveMsg('Invalid Previous Experience. Please enter a positive number.')
      setSaving(false)
      return
    }
    if (c !== null && (isNaN(c) || c < 0)) {
      setSaveMsg('Invalid Current Experience. Please enter a positive number.')
      setSaving(false)
      return
    }

    const total = (p ?? 0) + (c ?? 0)
    const roundedTotal = (p !== null || c !== null) ? Math.round(total) : null

    const fields = {
      previousExperience: p,
      currentExperience: c,
      allocationExperience: roundedTotal,
    }

    try {
      const updated = await api.faculty.updateExperience(facultyId, fields)
      setProfile(updated)
      setSaveMsg(`Experience saved! Total: ${total} yrs (Rounded to ${roundedTotal ?? 0} yrs for policy)`)
    } catch (e) {
      setSaveMsg(null)
      notifyError(e, { key: 'profile-experience-save', message: 'We could not save your experience details. Please try again.' })
    } finally {
      setSaving(false)
    }
  }

  async function saveDesignation() {
    const value = designation.trim()
    if (!value) {
      setDesignationMsg({ ok: false, text: 'Choose a designation.' })
      return
    }
    setSavingDesignation(true)
    setDesignationMsg(null)
    try {
      const updated = await api.faculty.updateDesignation(facultyId, value)
      setProfile(updated)
      setDesignation(updated.designation ?? value)
      setDesignationMsg({ ok: true, text: 'Designation saved.' })
      onDesignationChange?.(updated.designation ?? value)
    } catch (e) {
      setDesignationMsg({ ok: false, text: toUserMessage(e, 'We could not save your designation. Please try again.') })
    } finally {
      setSavingDesignation(false)
    }
  }

  async function saveContact() {
    setSavingContact(true); setContactMsg(null)
    try {
      const r = await api.contact.update({ email: email.trim() || null, phone: phone.trim() || null })
      setEmail(r.email ?? ''); setPhone(r.phone ?? '')
      setProfile(p => (p ? { ...p, email: r.email, phone: r.phone } : p))
      setContactMsg({ ok: true, text: 'Contact details saved.' })
    } catch (e) { setContactMsg({ ok: false, text: toUserMessage(e, 'We could not save your contact details. Please try again.') }) }
    finally { setSavingContact(false) }
  }

  const savedTotal =
    profile && (profile.previousExperience != null || profile.currentExperience != null)
      ? Math.round(((profile.previousExperience ?? 0) + (profile.currentExperience ?? 0)) * 100) / 100
      : null

  const savedRounded = savedTotal !== null ? Math.round(savedTotal) : null

  if (loading) {
    return <div className="text-slate-500 text-sm p-6">Loading profile…</div>
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display font-700 text-2xl text-slate-900 tracking-tight">Faculty Profile</h1>
      </div>

      {error != null && (
        <ErrorState
          compact
          error={error}
          title="Your profile could not be loaded"
          message="We could not read your faculty record. Try loading it again."
          onRetry={load}
        />
      )}

      {profile && (
        <>
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 sm:p-6 md:p-8">
            <div className="flex flex-wrap items-center gap-4 mb-6">
              <PhotoUploader facultyId={profile.id} name={profile.name || ''} photoAt={photoAt} size={72} onChanged={setPhotoAt} />
              <div>
                <p className="font-700 text-lg text-slate-900 leading-tight">{display(profile.name)}</p>
                <p className="text-sm text-slate-500">{display(profile.designation)} · {display(profile.department || 'AI & DS')}</p>
              </div>
              <span className="ml-auto text-xs font-700 px-3 py-1 rounded-full bg-[color:var(--c-600)]/10 text-[color:var(--c-600)] uppercase tracking-wide">
                {display(profile.role)}
              </span>
            </div>

            <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-4">
              <Field label="Faculty ID" value={display(profile.id)} />
              <Field label="Name" value={display(profile.name)} />
              <Field label="Designation" value={display(profile.designation)} />
              <Field label="Department" value={display(profile.department || 'AI & DS')} />
              <Field label="Email" value={display(profile.email)} />
              <Field label="Phone" value={display(profile.phone)} />
              <Field label="Previous Experience" value={experience(profile.previousExperience)} />
              <Field label="Current Experience" value={experience(profile.currentExperience)} />
              <Field
                label="Total Experience"
                value={savedTotal !== null ? `${savedTotal} yrs (Rounded: ${savedRounded} yrs)` : 'Not Set'}
              />
              <Field label="Weekly Teaching Limit" value={`${profile.maxWeeklyPeriods ?? 22} periods/wk (Set by HOD)`} />
            </dl>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 sm:p-6 md:p-8">
            <h2 className="font-700 text-lg text-slate-900 mb-3">Designation</h2>
            <div className="flex flex-col sm:flex-row sm:items-end gap-3">
              <label className="block flex-1">
                <span className="block text-xs font-600 text-slate-500 mb-1.5">Designation</span>
                <DesignationSelect
                  value={designation}
                  onChange={setDesignation}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-800 bg-white focus:outline-none focus:ring-2 focus:ring-[color:var(--c-600)]/40"
                />
              </label>
              <button
                onClick={saveDesignation}
                disabled={savingDesignation || !designation}
                className="text-white font-600 py-2.5 px-5 rounded-xl text-sm bg-gradient-to-br from-[var(--ink-800)] to-[var(--ink-900)] ring-1 ring-[color:var(--accent)]/60 shadow hover:brightness-110 disabled:opacity-60"
              >
                {savingDesignation ? 'Saving…' : 'Save designation'}
              </button>
            </div>
            {designationMsg && (designationMsg.ok
              ? <p className="text-sm mt-3 text-slate-600">{designationMsg.text}</p>
              : <div className="mt-3"><InlineError message={designationMsg.text} /></div>)}
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 sm:p-6 md:p-8">
            <h2 className="font-700 text-lg text-slate-900 mb-3">Update Experience</h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <DecimalField label="Previous Experience (yrs)" value={prevExp} onChange={setPrevExp} placeholder="e.g. 3.7" />
              <DecimalField label="Current Experience (yrs)" value={currExp} onChange={setCurrExp} placeholder="e.g. 1.3" />
            </div>

            {hasInput && (
              <div className="mt-4 p-3.5 bg-blue-50/80 border border-blue-200 rounded-xl flex flex-wrap items-center justify-between gap-2 text-xs text-blue-900">
                <span>Calculated Total: <b>{liveSum} yrs</b></span>
                <span className="font-700 bg-blue-200/80 px-2.5 py-1 rounded-lg">Policy Allocation Experience: <b>{liveRounded} yrs</b></span>
              </div>
            )}

            <div className="flex items-center gap-3 mt-5">
              <button
                onClick={handleSave}
                disabled={saving}
                className="text-white font-600 py-2.5 px-5 rounded-xl text-sm bg-gradient-to-br from-[var(--ink-800)] to-[var(--ink-900)] ring-1 ring-[color:var(--accent)]/60 shadow hover:brightness-110 disabled:opacity-60"
              >
                {saving ? 'Saving…' : 'Save Experience'}
              </button>
              {saveMsg && <span className="text-sm text-slate-600">{saveMsg}</span>}
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 sm:p-6 md:p-8">
            <h2 className="font-700 text-lg text-slate-900 mb-3">Contact details</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block"><span className="block text-xs font-600 text-slate-500 mb-1.5">Email (Gmail)</span>
                <input type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="name@gmail.com" className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-[color:var(--c-600)]/40" /></label>
              <label className="block"><span className="block text-xs font-600 text-slate-500 mb-1.5">Phone</span>
                <input value={phone} onChange={e => setPhone(e.target.value)} placeholder="Optional" className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-[color:var(--c-600)]/40" /></label>
            </div>
            <div className="flex items-center gap-3 mt-5">
              <button onClick={saveContact} disabled={savingContact} className="text-white font-600 py-2.5 px-5 rounded-xl text-sm bg-gradient-to-br from-[var(--ink-800)] to-[var(--ink-900)] ring-1 ring-[color:var(--accent)]/60 shadow hover:brightness-110 disabled:opacity-60">{savingContact ? 'Saving…' : 'Save contact details'}</button>
              {contactMsg && (contactMsg.ok
                ? <span className="text-sm text-slate-600">{contactMsg.text}</span>
                : <div className="flex-1"><InlineError message={contactMsg.text} /></div>)}
            </div>
          </div>

          {/* Biometrics / Screen Lock */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 sm:p-6 md:p-8">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2.5">
                <Fingerprint className="w-5 h-5 text-[color:var(--ink-800)]" />
                <h2 className="font-700 text-lg text-slate-900">Face ID / Screen Lock</h2>
              </div>
              <span className={`text-xs font-700 px-3 py-1 rounded-full uppercase tracking-wide ${isBiometricEnrolled ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600'}`}>
                {isBiometricEnrolled ? 'Enabled' : 'Disabled'}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {isBiometricEnrolled ? (
                <>
                  <button
                    type="button"
                    onClick={handleTestBiometric}
                    disabled={testingBiometric}
                    className="text-white font-600 py-2.5 px-5 rounded-xl text-sm bg-gradient-to-br from-[var(--ink-800)] to-[var(--ink-900)] ring-1 ring-[color:var(--accent)]/60 shadow hover:brightness-110 disabled:opacity-60 flex items-center gap-2"
                  >
                    <ScanFace className="w-4 h-4" />
                    {testingBiometric ? 'Testing…' : 'Test Biometric Lock'}
                  </button>
                  <button
                    type="button"
                    onClick={handleRemoveBiometric}
                    className="text-red-700 font-600 py-2.5 px-5 rounded-xl text-sm border border-red-200 hover:bg-red-50 transition"
                  >
                    Disable Biometric Lock
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={handleEnableBiometric}
                  disabled={enrollingBiometric}
                  className="text-white font-600 py-2.5 px-5 rounded-xl text-sm bg-gradient-to-br from-[var(--ink-800)] to-[var(--ink-900)] ring-1 ring-[color:var(--accent)]/60 shadow hover:brightness-110 disabled:opacity-60 flex items-center gap-2"
                >
                  <Fingerprint className="w-4 h-4" />
                  {enrollingBiometric ? 'Setting up…' : 'Enable Face ID / Screen Lock'}
                </button>
              )}
            </div>

            {biometricMsg && (
              <div className="mt-3">
                {biometricMsg.ok ? (
                  <p className="text-sm text-emerald-700 font-500">{biometricMsg.text}</p>
                ) : (
                  <InlineError message={biometricMsg.text} />
                )}
              </div>
            )}
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 sm:p-6 md:p-8">
            <h2 className="font-700 text-lg text-slate-900 mb-3">Past two semesters</h2>
            <PastResultsEditor />
          </div>

          {/* Personal Appearance & Theme Selection for Faculty Login */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 sm:p-6 md:p-8">
            <div className="flex items-center gap-2.5 mb-1.5">
              <Palette className="w-5 h-5 text-[color:var(--c-600)]" />
              <h2 className="font-700 text-lg text-slate-900">Appearance & Theme</h2>
            </div>
            <p className="text-xs text-slate-500 mb-4 leading-relaxed">
              Choose your personal theme. This choice is private to your login and won't affect other faculty members or the HOD.
            </p>

            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {THEMES.map(t => {
                const on = curTheme === t.id
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => applyTheme(t.id, facultyId)}
                    className={`text-left rounded-2xl p-3 transition glass-main hover:-translate-y-0.5 border ${
                      on ? 'ring-2 ring-[color:var(--c-600)] border-[color:var(--c-600)]/40 shadow-md' : 'border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    <div className="h-24 rounded-xl overflow-hidden flex gap-1.5 p-1.5 shadow-inner" style={{ background: t.ink }}>
                      <div className="w-1/4 rounded-lg" style={{ background: 'rgba(255,255,255,0.10)' }}>
                        <div className="m-1.5 h-2.5 rounded" style={{ background: t.dots[1] }} />
                        <div className="mx-1.5 mt-1.5 h-1.5 rounded bg-white/25" />
                        <div className="mx-1.5 mt-1 h-1.5 rounded bg-white/25" />
                      </div>
                      <div className="flex-1 rounded-lg p-1.5 space-y-1.5" style={{ background: t.paper }}>
                        <div className="h-2.5 w-1/2 rounded" style={{ background: t.dots[0] }} />
                        <div className="flex gap-1.5">
                          {t.dots.map(c => (
                            <div key={c} className="h-8 flex-1 rounded-md" style={{ background: c, opacity: 0.85 }} />
                          ))}
                        </div>
                        <div className="h-1.5 rounded" style={{ background: t.dots[0], opacity: 0.35 }} />
                      </div>
                    </div>
                    <div className="flex items-center justify-between mt-2.5">
                      <div>
                        <div className="text-[0.93rem] font-700 text-slate-800">{t.name}</div>
                        <div className="text-[0.72rem] text-slate-400 uppercase font-semibold">
                          {t.tagline.split('·')[0].trim()}
                        </div>
                      </div>
                      {on && (
                        <span className="grid place-items-center w-5 h-5 rounded-full text-white bg-[color:var(--c-600)] shadow">
                          <Check className="w-3 h-3" />
                        </span>
                      )}
                    </div>
                  </button>
                )
              })}
            </div>
          </div>
        </>
      )}
    </div>
  )
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-[0.7857rem] font-600 uppercase tracking-wider text-slate-400 mb-0.5">{label}</dt>
      <dd className="text-sm text-slate-800 font-500">{value}</dd>
    </div>
  )
}

function DecimalField({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <label className="block">
      <span className="block text-xs font-600 text-slate-500 mb-1.5">{label}</span>
      <input
        type="number"
        step="0.1"
        min={0}
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder || 'Not Set'}
        className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-[color:var(--c-600)]/40"
      />
    </label>
  )
}
