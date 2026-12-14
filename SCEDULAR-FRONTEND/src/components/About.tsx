import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import type { Page } from '../types'
import { api } from '../api'
import { ArrowLeft, ArrowRight, ArrowUpRight } from 'lucide-react'
import { ErrorState } from './Feedback'

/* ──────────────────────────── content ──────────────────────────── */

const ACCENTS = ['var(--t1)', 'var(--t2d)', 'var(--t3)', 'var(--t4)', 'var(--t5)', 'var(--t6)', 'var(--c-500)', 'var(--t3d)']
const STEPS = [
  { label: 'Set up', phrase: 'The HOD builds sections, syllabus and teachers.' },
  { label: 'Log in', phrase: 'Every teacher gets a personal login.' },
  { label: 'Choose', phrase: 'Teachers pick subjects that match their experience.' },
  { label: 'Assign', phrase: 'The HOD approves and fills each section from templates.' },
  { label: 'Solve', phrase: 'The solver places every period without a clash.' },
  { label: 'Verify', phrase: 'A second checker replays every rule on the result.' },
  { label: 'Print', phrase: 'Class timetables export as PDFs, section by section.' },
  { label: 'Review', phrase: 'Reports track workload, needs and teacher results.' },
]

const RULES = [
  { t: 'One place at a time', d: 'A teacher is never in two classes in the same period.' },
  { t: 'One class per lab', d: 'A lab room serves a single section at once.' },
  { t: 'One subject per slot', d: 'A section never has two classes in a period.' },
  { t: 'Labs stay whole', d: 'Lab blocks run in consecutive periods.' },
  { t: 'No daily flooding', d: 'A subject is capped per day for each section.' },
  { t: 'Leave is respected', d: 'Marked unavailability is never scheduled over.' },
]

const ROLES = {
  HOD: ['Builds sections, syllabus and teachers', 'Approves what teachers choose', 'Assigns teachers using workload templates', 'Generates, prints and mails'],
  Teacher: ['Signs in with a personal ID', 'Picks preferred subjects', 'Records past pass percentages', 'Sees a personal timetable'],
} as const

/* ──────────────────────────── helpers ──────────────────────────── */

function scrollParentOf(el: HTMLElement | null): HTMLElement | null {
  for (let p = el?.parentElement ?? null; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY
    if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) return p
  }
  return null
}

function Reveal({ children, delay = 0, className = '' }: { children: ReactNode; delay?: number; className?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setSeen(true); io.disconnect() } }, { threshold: 0.15 })
    io.observe(el)
    return () => io.disconnect()
  }, [])
  return <div ref={ref} className={`ab-reveal ${seen ? 'ab-in' : ''} ${className}`} style={{ transitionDelay: `${delay}ms` }}>{children}</div>
}

function CountUp({ to }: { to: number }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [n, setN] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    let raf = 0
    const io = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return
      io.disconnect()
      const t0 = performance.now()
      const tick = (t: number) => { const p = Math.min(1, (t - t0) / 1100); setN(Math.round(to * (1 - Math.pow(1 - p, 3)))); if (p < 1) raf = requestAnimationFrame(tick) }
      raf = requestAnimationFrame(tick)
    }, { threshold: 0.5 })
    io.observe(el)
    return () => { io.disconnect(); cancelAnimationFrame(raf) }
  }, [to])
  return <span ref={ref}>{n}</span>
}

/* ──────────────────────── pinned horizontal workflow ──────────────────────── */

function Workflow() {
  const wrap = useRef<HTMLDivElement>(null)
  const [p, setP] = useState(0)            // 0..1 progress through the pinned section
  const [viewH, setViewH] = useState(520)
  const parentRef = useRef<HTMLElement | null>(null)
  const N = STEPS.length

  const measure = useCallback(() => {
    const el = wrap.current, parent = parentRef.current
    if (!el || !parent) return
    const total = el.offsetHeight - parent.clientHeight
    const scrolled = parent.getBoundingClientRect().top - el.getBoundingClientRect().top
    setP(Math.max(0, Math.min(1, total > 0 ? scrolled / total : 0)))
  }, [])

  useLayoutEffect(() => {
    const parent = scrollParentOf(wrap.current)
    parentRef.current = parent
    if (!parent) return
    const resize = () => { setViewH(Math.max(380, parent.clientHeight)); measure() }
    resize()
    parent.addEventListener('scroll', measure, { passive: true })
    window.addEventListener('resize', resize)
    return () => { parent.removeEventListener('scroll', measure); window.removeEventListener('resize', resize) }
  }, [measure])

  const pos = p * (N - 1)
  const active = Math.round(pos)

  const jump = (i: number) => {
    const el = wrap.current, parent = parentRef.current
    if (!el || !parent) return
    const total = el.offsetHeight - parent.clientHeight
    const top = el.getBoundingClientRect().top - parent.getBoundingClientRect().top + parent.scrollTop + (i / (N - 1)) * total
    parent.scrollTo({ top: Math.round(top) + (i === 0 ? 1 : 0), behavior: 'smooth' })
  }

  // arrow keys step through while the section is on screen
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (p <= 0 || p >= 1) return
      if (e.key === 'ArrowRight') { e.preventDefault(); jump(Math.min(N - 1, active + 1)) }
      if (e.key === 'ArrowLeft') { e.preventDefault(); jump(Math.max(0, active - 1)) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const filled = Math.round(p * 40)
  const accent = ACCENTS[Math.min(N - 1, active)]

  return (
    <section ref={wrap} style={{ height: `${viewH * (N + 1.4)}px` }} className="relative">
      <div className="sticky top-0 overflow-hidden" style={{ height: viewH, ['--accent' as any]: accent }}>
        <div className="absolute inset-0 transition-[background] duration-700" style={{ background: `radial-gradient(55% 65% at 72% 62%, color-mix(in srgb, ${accent} 20%, transparent), transparent 70%), radial-gradient(40% 50% at 8% 20%, color-mix(in srgb, ${accent} 10%, transparent), transparent 70%)` }} aria-hidden />
        {/* timetable that fills in as you move through the steps */}
        <div className="absolute right-[4%] bottom-[12%] hidden md:grid gap-1.5 opacity-90" style={{ gridTemplateColumns: 'repeat(8, 2.6rem)', gridTemplateRows: 'repeat(5, 1.9rem)' }} aria-hidden>
          {Array.from({ length: 40 }, (_, i) => {
            const col = i % 8, row = Math.floor(i / 8)
            const order = col * 5 + row
            return <span key={i} className="rounded-md border transition-all duration-500" style={{ borderColor: order < filled ? `color-mix(in srgb, ${accent} 40%, transparent)` : 'rgba(var(--ink-rgb),.14)', background: order < filled ? `color-mix(in srgb, ${accent} 28%, transparent)` : 'rgba(255,255,255,.35)', transform: order < filled ? 'none' : 'scale(.94)' }} />
          })}
        </div>

        <div className="absolute left-0 top-6 right-0 px-6 md:px-10 flex items-baseline gap-3">
          <span className="text-[0.7857rem] font-600 uppercase tracking-[0.2em] text-slate-500">How it works</span>
          <span className="ml-auto text-[0.7857rem] text-slate-400 hidden sm:inline">Scroll, or use ← →</span>
        </div>

        {/* horizontally sliding track */}
        <div className="absolute inset-0 flex items-center" style={{ width: `${N * 100}%`, transform: `translate3d(${-(pos * 100) / N}%,0,0)`, transition: 'transform .35s cubic-bezier(.2,.7,.2,1)', willChange: 'transform' }}>
          {STEPS.map((s, i) => {
            const d = Math.abs(i - pos)
            return (
              <div key={s.label} className="px-6 md:px-16" style={{ width: `${100 / N}%`, opacity: Math.max(0.12, 1 - d * 0.75), transform: `translateY(${Math.min(d, 1) * 10}px)`, transition: 'opacity .35s, transform .35s' }}>
                <div className="max-w-2xl">
                  <p className="font-display text-[5.5rem] md:text-[8rem] leading-none font-300 select-none" style={{ color: `color-mix(in srgb, ${ACCENTS[i]} 22%, transparent)` }}>{String(i + 1).padStart(2, '0')}</p>
                  <p className="mt-1 text-[0.7857rem] font-700 uppercase tracking-[0.22em]" style={{ color: ACCENTS[i] }}>{s.label}</p>
                  <p className="mt-2 font-editorial text-[1.9rem] md:text-[2.7rem] leading-[1.15] tracking-tight text-slate-900">{s.phrase}</p>
                </div>
              </div>
            )
          })}
        </div>

        {/* progress rail */}
        <div className="absolute left-0 right-0 bottom-6 pl-6 md:pl-10 pr-6 md:pr-44">
          <div className="flex items-center gap-1.5">
            <button onClick={() => jump(Math.max(0, active - 1))} disabled={active === 0} aria-label="Previous step" className="ab-icon-btn p-1.5 rounded-full text-slate-500 hover:bg-slate-900/5 disabled:opacity-30"><ArrowLeft size={15} /></button>
            <div className="flex-1 flex items-center">
              {STEPS.map((s, i) => (
                <button key={s.label} onClick={() => jump(i)} className="group flex-1 flex flex-col items-start gap-1.5 text-left" aria-label={`Go to ${s.label}`}>
                  <span className="relative block h-[3px] w-full rounded-full bg-slate-900/10 overflow-hidden">
                    <span className="absolute inset-y-0 left-0 rounded-full" style={{ background: ACCENTS[i], width: `${Math.max(0, Math.min(1, pos - i + 1)) * 100}%`, transition: 'width .35s' }} />
                  </span>
                  <span className={`text-[0.75rem] tracking-wide transition-colors ${i === active ? 'text-slate-900 font-700' : 'text-slate-400 group-hover:text-slate-600'} hidden sm:block pr-2`}>{s.label}</span>
                </button>
              ))}
            </div>
            <button onClick={() => jump(Math.min(N - 1, active + 1))} disabled={active === N - 1} aria-label="Next step" className="ab-icon-btn p-1.5 rounded-full text-slate-500 hover:bg-slate-900/5 disabled:opacity-30"><ArrowRight size={15} /></button>
          </div>
        </div>
      </div>
    </section>
  )
}

/* ──────────────────────── horizontal rule cards ──────────────────────── */

/** A rule card with a cursor-following spotlight, expanding accent rail and a soft lift. */
function RuleCard({ rule, index }: { rule: (typeof RULES)[number]; index: number }) {
  const ref = useRef<HTMLElement>(null)
  const accent = ACCENTS[index % ACCENTS.length]

  const onMove = (e: ReactPointerEvent<HTMLElement>) => {
    const el = ref.current
    if (!el) return
    const r = el.getBoundingClientRect()
    el.style.setProperty('--mx', `${(((e.clientX - r.left) / r.width) * 100).toFixed(1)}%`)
    el.style.setProperty('--my', `${(((e.clientY - r.top) / r.height) * 100).toFixed(1)}%`)
  }

  return (
    <article
      ref={ref}
      onPointerMove={onMove}
      className="ab-rule snap-start shrink-0 w-[250px] rounded-2xl border border-slate-300/60 bg-white/55 p-5"
      style={{ '--glow': accent } as CSSProperties}
    >
      <span className="ab-rule-orb" aria-hidden />
      <span className="ab-rule-bar" aria-hidden />
      <p className="ab-rule-index relative mt-4 text-[0.7857rem] font-700 tracking-widest">{String(index + 1).padStart(2, '0')}</p>
      <h3 className="relative mt-3 font-display font-700 text-[1.05rem] text-slate-900">{rule.t}</h3>
      <p className="relative mt-1.5 text-[0.9286rem] leading-snug text-slate-500">{rule.d}</p>
    </article>
  )
}

function Rules() {
  const row = useRef<HTMLDivElement>(null)
  const by = (dir: number) => row.current?.scrollBy({ left: dir * 300, behavior: 'smooth' })
  return (
    <section className="py-16">
      <Reveal>
        <div className="flex items-end gap-3 mb-5 px-1">
          <div>
            <p className="text-[0.7857rem] font-600 uppercase tracking-[0.2em] text-slate-500">Guarantees</p>
            <h2 className="font-editorial text-3xl md:text-4xl tracking-tight text-slate-900 mt-1">Rules it never breaks</h2>
          </div>
          <div className="ml-auto flex gap-1.5">
            <button onClick={() => by(-1)} aria-label="Scroll left" className="ab-icon-btn p-2 rounded-full border border-slate-300/70 text-slate-600 hover:bg-white/70"><ArrowLeft size={14} /></button>
            <button onClick={() => by(1)} aria-label="Scroll right" className="ab-icon-btn p-2 rounded-full border border-slate-300/70 text-slate-600 hover:bg-white/70"><ArrowRight size={14} /></button>
          </div>
        </div>
      </Reveal>
      <div ref={row} className="ab-hscroll flex gap-3.5 overflow-x-auto pb-3 -mx-1 px-1 snap-x snap-mandatory">
        {RULES.map((r, i) => <RuleCard key={r.t} rule={r} index={i} />)}
      </div>
    </section>
  )
}

/* ──────────────────────── who does what ──────────────────────── */

function Roles() {
  const [who, setWho] = useState<keyof typeof ROLES>('HOD')
  return (
    <section className="py-16">
      <Reveal>
        <p className="text-[0.7857rem] font-600 uppercase tracking-[0.2em] text-slate-500">Roles</p>
        <h2 className="font-editorial text-3xl md:text-4xl tracking-tight text-slate-900 mt-1">Who does what</h2>
        <div className="inline-flex mt-5 p-1 rounded-full bg-slate-900/[0.06]">
          {(Object.keys(ROLES) as (keyof typeof ROLES)[]).map(k => (
            <button key={k} onClick={() => setWho(k)} className={`ab-role-tab px-5 py-1.5 rounded-full text-[0.9286rem] font-600 transition-all ${who === k ? 'bg-white text-[color:var(--ink-800)] shadow-sm' : 'text-slate-500 hover:text-slate-700 hover:bg-white/45'}`}>{k}</button>
          ))}
        </div>
      </Reveal>
      <ul key={who} className="mt-6 grid sm:grid-cols-2 gap-3">
        {ROLES[who].map((line, i) => (
          <li key={line} className="ab-pop ab-role-item rounded-2xl border border-slate-300/60 bg-white/55 px-5 py-4 flex items-start gap-3" style={{ animationDelay: `${i * 70}ms`, '--glow': ACCENTS[(i + (who === 'HOD' ? 0 : 3)) % ACCENTS.length] } as CSSProperties}>
            <span className="ab-role-index mt-0.5 text-[0.7857rem] font-700 tracking-widest" style={{ color: ACCENTS[(i + (who === 'HOD' ? 0 : 3)) % ACCENTS.length] }}>{String(i + 1).padStart(2, '0')}</span>
            <span className="text-[1rem] text-slate-800">{line}</span>
            <span className="ab-role-dot ml-auto mt-1 h-1.5 w-1.5 shrink-0 rounded-full" aria-hidden />
          </li>
        ))}
      </ul>
    </section>
  )
}

/* ──────────────────────── scroll-driven text band ──────────────────────── */

function Band({ words, reverse = false }: { words: string[]; reverse?: boolean }) {
  const line = [...words, ...words, ...words].join('   ·   ')
  return (
    <div className="overflow-hidden py-6 select-none" aria-hidden>
      <div className="whitespace-nowrap font-editorial text-[3.6rem] md:text-[5.5rem] leading-none tracking-tight" style={{ transform: reverse ? 'translateX(calc(var(--sy,0) * 0.28px - 1500px))' : 'translateX(calc(var(--sy,0) * -0.28px))', color: 'transparent', WebkitTextStroke: '1px rgba(var(--ink-rgb),.28)' }}>
        {line}   ·   {line}
      </div>
    </div>
  )
}

/* ──────────────────────── legacy & developers ──────────────────────── */

import { SRINIVASH_PHOTO, FACULTY_COLLABORATOR_PHOTO } from './aboutPhotos'

type SocialKind = 'github' | 'linkedin' | 'gmail'
type SocialLink = { label: string; href: string; icon: SocialKind }
type Person = {
  name: string
  role: string
  sub: string
  email: string
  initials: string
  photo?: string
  badge: string
  color: string
  socials?: SocialLink[]
}

const PEOPLE: Person[] = [
  {
    name: 'Srinivash Karthikeyan',
    role: 'Lead System Architect & Developer',
    sub: 'B.Tech AI & DS (2nd Year)',
    email: 'theonlynivash@gmail.com',
    initials: 'SK',
    photo: SRINIVASH_PHOTO,
    badge: 'Lead Developer',
    color: 'var(--c-500)',
    socials: [
      { label: 'GitHub', href: 'https://github.com/theonlynivash', icon: 'github' },
      { label: 'LinkedIn', href: 'https://www.linkedin.com/in/theonlynivash', icon: 'linkedin' },
      { label: 'Gmail', href: 'mailto:theonlynivash@gmail.com', icon: 'gmail' },
    ],
  },
  {
    name: 'Prof. Suganya Devi J',
    role: 'Faculty Advisor & Academic Domain Expert',
    sub: 'M.Tech, Panimalar Engineering College',
    email: 'suganyadevipec@gmail.com',
    initials: 'SD',
    photo: FACULTY_COLLABORATOR_PHOTO,
    badge: 'Faculty Collaborator',
    color: 'var(--accent-dark)',
  },
]

/** Small monochrome brand marks so the icons stay inside the page's pink/burgundy palette. */
function SocialLogo({ kind }: { kind: SocialKind }) {
  if (kind === 'github') {
    return (
      <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden>
        <path d="M12 .5C5.73.5.75 5.48.75 11.75c0 4.97 3.22 9.18 7.69 10.67.56.1.77-.24.77-.54 0-.27-.01-1.16-.02-2.1-3.13.68-3.79-1.51-3.79-1.51-.51-1.3-1.25-1.65-1.25-1.65-1.02-.7.08-.69.08-.69 1.13.08 1.72 1.16 1.72 1.16 1 .1.1.71 1.56 1.71 1.56 1.29 1.38.32 3.08.97 3.08.97.61 1.87.61 1.87 0 0-1.16-.01-1.55-.01-1.55 1.71-1.71 3.08-2.58 3.08-2.58 1.2.65 2.56.94 3.88.94 3.88 0 4.62-.99 4.62-2.58 0-.31-.02-.6-.07-.89-.19.02-.39.03-.59.03-2.03 0-3.31-1.55-3.31-3.31 0-.78.28-1.48.74-2.01-.08-.18-.32-.91.07-1.9 0 0 .61-.2 2 .75a6.9 6.9 0 0 1 1.82-.24c.62 0 1.24.08 1.82.24 1.39-.95 2-.75 2-.75.39.99.15 1.72.07 1.9.46.53.74 1.23.74 2.01 0 1.76-1.28 3.31-3.31 3.31-.2 0-.4-.01-.59-.03.05.29.07.58.07.89 0 1.59 0 2.87 0 3.26 0 .3.21.65.78.54 4.47-1.49 7.69-5.7 7.69-10.67C23.25 5.48 18.27.5 12 .5Z" />
      </svg>
    )
  }
  if (kind === 'linkedin') {
    return (
      <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden>
        <path d="M20.45 20.45h-3.56v-5.57c0-1.33-.03-3.04-1.85-3.04-1.85 0-2.14 1.45-2.14 2.94v5.67H9.34V9h3.42v1.56h.05c.48-.9 1.64-1.85 3.37-1.85 3.6 0 4.27 2.37 4.27 5.45v6.29zM5.34 7.43a2.06 2.06 0 1 1 0-4.12 2.06 2.06 0 0 1 0 4.12zM7.12 20.45H3.55V9h3.57v11.45z" />
      </svg>
    )
  }
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4 6.5A1.5 1.5 0 0 1 5.5 5h13A1.5 1.5 0 0 1 20 6.5v11a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5v-11Z" />
      <path d="m4.5 6.5 7.5 5.5 7.5-5.5" />
    </svg>
  )
}

/** Reveals the legacy heading, copy and cards with a soft blur/rise, one after another. */
function LegacyReveal({ children, delay = 0, className = '' }: { children: ReactNode; delay?: number; className?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const [seen, setSeen] = useState(false)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setSeen(true); return }
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting) { setSeen(true); io.disconnect() }
    }, { threshold: 0.18, rootMargin: '0px 0px -6% 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [])

  return (
    <div ref={ref} className={`ab-legacy-reveal ${seen ? 'ab-legacy-in' : ''} ${className}`} style={{ transitionDelay: `${delay}ms` }}>
      {children}
    </div>
  )
}

/** A cursor-aware creator card: restrained 3D tilt, a travelling spotlight and animated identity details. */
function CreatorCard({ person }: { person: Person }) {
  const ref = useRef<HTMLElement>(null)
  const frame = useRef(0)
  const tiltable = useRef(false)

  useEffect(() => {
    const fine = window.matchMedia('(hover: hover) and (pointer: fine)')
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)')
    const sync = () => { tiltable.current = fine.matches && !reduce.matches }
    sync()
    fine.addEventListener('change', sync)
    reduce.addEventListener('change', sync)
    return () => {
      fine.removeEventListener('change', sync)
      reduce.removeEventListener('change', sync)
      cancelAnimationFrame(frame.current)
    }
  }, [])

  const onMove = (e: ReactPointerEvent<HTMLElement>) => {
    const el = ref.current
    if (!el || !tiltable.current) return
    const rect = el.getBoundingClientRect()
    const px = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
    const py = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height))
    cancelAnimationFrame(frame.current)
    frame.current = requestAnimationFrame(() => {
      el.style.setProperty('--mx', `${(px * 100).toFixed(2)}%`)
      el.style.setProperty('--my', `${(py * 100).toFixed(2)}%`)
      el.style.setProperty('--ry', `${((px - 0.5) * 7).toFixed(2)}deg`)
      el.style.setProperty('--rx', `${((0.5 - py) * 5.5).toFixed(2)}deg`)
    })
  }

  const onEnter = () => {
    if (!tiltable.current) return
    const el = ref.current
    if (!el) return
    el.style.setProperty('--lift', '-8px')
    el.style.setProperty('--zoom', '1.012')
  }

  const onLeave = () => {
    const el = ref.current
    if (!el) return
    cancelAnimationFrame(frame.current)
    el.style.setProperty('--mx', '50%')
    el.style.setProperty('--my', '50%')
    el.style.setProperty('--rx', '0deg')
    el.style.setProperty('--ry', '0deg')
    el.style.setProperty('--lift', '0px')
    el.style.setProperty('--zoom', '1')
  }

  return (
    <article
      ref={ref}
      onPointerMove={onMove}
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
      className="ab-creator-card group relative isolate flex h-full flex-col overflow-hidden rounded-3xl border border-slate-300/60 bg-white/60 p-6"
      style={{
        '--glow': person.color,
        '--badge': person.color,
        '--badge-bg': `color-mix(in srgb, ${person.color} 14%, transparent)`,
        '--avatar-bg': `linear-gradient(145deg, color-mix(in srgb, ${person.color} 86%, white), ${person.color})`,
      } as CSSProperties}
    >
      <span className="ab-creator-orb absolute -right-10 -top-10 h-36 w-36 rounded-full opacity-[.12]" style={{ background: person.color }} aria-hidden />
      <span className="ab-creator-orb ab-creator-orb-2 absolute -bottom-14 -left-10 h-28 w-28 rounded-full opacity-[.07]" style={{ background: person.color, animationDelay: '-7s' }} aria-hidden />
      <span className="ab-creator-sheen" aria-hidden />

      <div className="relative z-10 flex items-start gap-4">
        {person.photo ? (
          <div className="ab-creator-avatar relative h-16 w-16 shrink-0 rounded-2xl overflow-hidden ring-2 ring-white/80 shadow-md bg-slate-100">
            <span className="ab-creator-avatar-sheen" aria-hidden />
            <img
              src={person.photo}
              alt={person.name}
              className="w-full h-full object-cover object-center"
            />
          </div>
        ) : (
          <span className="ab-creator-avatar relative grid h-14 w-14 shrink-0 place-items-center rounded-2xl text-[1.0714rem] font-700 text-white" style={{ background: 'var(--avatar-bg)' }} aria-hidden>
            <span className="ab-creator-avatar-sheen" aria-hidden />
            <span className="relative">{person.initials}</span>
          </span>
        )}
        <div className="min-w-0 flex-1">
          <span className="ab-creator-badge inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[0.7143rem] font-700 uppercase tracking-wider">
            <span className="ab-creator-badge-dot" aria-hidden />
            {person.badge}
          </span>
          <h3 className="ab-creator-name mt-2 font-display text-[1.15rem] font-700 text-slate-900">{person.name}</h3>
          <p className="ab-creator-role mt-0.5 text-[0.9286rem] font-500 text-slate-600">{person.role}</p>
          <p className="text-[0.8571rem] text-slate-400">{person.sub}</p>
        </div>
      </div>

      <div className="flex-1" aria-hidden />
      <div className="relative z-10 mt-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-t border-slate-300/50 pt-4">
        <a href={`mailto:${person.email}`} className="ab-creator-mail group/mail inline-flex max-w-full items-center gap-1 text-[0.8929rem] font-600">
          <span className="truncate">{person.email}</span>
          <ArrowUpRight size={13} className="shrink-0 transition-transform duration-300 group-hover/mail:translate-x-0.5 group-hover/mail:-translate-y-0.5" />
        </a>
        {person.socials && (
          <div className="flex items-center gap-2" role="group" aria-label={`${person.name} links`}>
            {person.socials.map(link => {
              const external = link.href.startsWith('http')
              return (
                <a
                  key={link.label}
                  href={link.href}
                  target={external ? '_blank' : undefined}
                  rel={external ? 'noopener noreferrer' : undefined}
                  aria-label={link.label}
                  title={link.label}
                  className="ab-creator-social"
                >
                  <SocialLogo kind={link.icon} />
                </a>
              )
            })}
          </div>
        )}
      </div>
    </article>
  )
}

function Legacy() {
  return (
    <section className="py-20">
      <LegacyReveal>
        <p className="text-[0.7857rem] font-600 uppercase tracking-[0.2em] text-slate-500">Legacy</p>
      </LegacyReveal>
      <LegacyReveal delay={90}>
        <h2 className="font-editorial text-3xl md:text-5xl tracking-tight text-slate-900 mt-1">Built for Panimalar,<br />by KERNUL TECH</h2>
      </LegacyReveal>
      <LegacyReveal delay={180}>
        <p className="mt-4 max-w-xl text-[1.0714rem] leading-relaxed text-slate-600">Engineered for the Department of Artificial Intelligence &amp; Data Science, Panimalar Engineering College, Chennai, so that every coming semester starts from a working timetable instead of a blank sheet.</p>
      </LegacyReveal>
      <div className="mt-9 grid md:grid-cols-2 gap-4">
        {PEOPLE.map((m, i) => (
          <LegacyReveal key={m.name} delay={260 + i * 120} className="h-full">
            <CreatorCard person={m} />
          </LegacyReveal>
        ))}
      </div>
    </section>
  )
}

/* ──────────────────────────── page ──────────────────────────── */

export default function About({ navigate, role }: { navigate: (p: Page) => void; role?: string }) {
  const root = useRef<HTMLDivElement>(null)
  const [bgH, setBgH] = useState(700)
  // publish the scroll position as CSS variables so the backdrop, bands and progress bar move with it without re-rendering
  useLayoutEffect(() => {
    const el = root.current
    const parent = scrollParentOf(el)
    if (!el || !parent) return
    const upd = () => {
      el.style.setProperty('--sy', String(parent.scrollTop))
      el.style.setProperty('--sp', String(parent.scrollTop / Math.max(1, parent.scrollHeight - parent.clientHeight)))
      setBgH(parent.clientHeight)
    }
    upd()
    parent.addEventListener('scroll', upd, { passive: true })
    window.addEventListener('resize', upd)
    return () => { parent.removeEventListener('scroll', upd); window.removeEventListener('resize', upd) }
  }, [])
  const [stats, setStats] = useState<{ label: string; n: number }[] | null>(null)
  const [statsError, setStatsError] = useState<unknown>(null)
  const [statsReloadKey, setStatsReloadKey] = useState(0)
  useEffect(() => {
    // /setup/overview is HOD-only. Never turn the expected 403 for a faculty
    // visitor into a red error on this public-facing page.
    if (role !== 'HOD') { setStats(null); setStatsError(null); return }
    setStatsError(null)
    api.setup.overview().then(o => setStats([
      { label: 'Teachers', n: o.teachers.total },
      { label: 'Sections', n: o.semesters.reduce((a, s) => a + s.sections, 0) },
      { label: 'Subjects', n: o.semesters.reduce((a, s) => a + s.subjects, 0) },
      { label: 'Labs', n: o.labs },
    ])).catch(e => { setStatsError(e); setStats(null) })
  }, [role, statsReloadKey])

  return (
    <div ref={root} className="relative -m-3 px-3 pt-3 min-h-full sm:-m-5 sm:px-5 sm:pt-5 md:px-10">
      <style>{CSS}</style>
      <div className="sticky top-0 z-30 -mx-3 sm:-mx-5 md:-mx-10 h-[3px] -mt-3 sm:-mt-5 mb-[2px]"><div className="h-full origin-left" style={{ transform: 'scaleX(var(--sp,0))', background: 'linear-gradient(90deg,var(--c-500),#0f766e,var(--accent-dark),#c2410c,#9a4a62)' }} /></div>
      {/* backdrop: stays in view while scrolling; coloured shapes drift and shift at different speeds */}
      <div className="sticky top-0 h-0 z-0 pointer-events-none" aria-hidden>
        <div className="ab-bg" style={{ height: bgH }}>
          <div className="ab-grid" />
          {[
            ['6%', '12%', 190, 0, 'var(--c-500)', 0.10, 0.06],
            ['70%', '8%', 240, -6, '#0f766e', 0.09, 0.11],
            ['52%', '56%', 160, -11, 'var(--accent-dark)', 0.10, 0.04],
            ['12%', '68%', 220, -3, '#7a5c80', 0.08, 0.09],
            ['84%', '74%', 170, -8, '#c2410c', 0.07, 0.05],
          ].map(([l, t, w, delay, c, op, sp], i) => (
            <span key={i} className="ab-blob" style={{ left: l as string, top: t as string, width: w as number, height: w as number, background: c as string, opacity: op as number, animationDelay: `${delay}s`, animationDuration: `${26 + i * 6}s`, translate: `0 calc(var(--sy,0) * -${sp}px)` }} />
          ))}
          {[['10%', '30%', 150], ['66%', '24%', 210], ['40%', '80%', 120], ['88%', '52%', 130]].map(([l, t, w], i) => (
            <span key={i} className="ab-block" style={{ left: l as string, top: t as string, width: w as number, animationDelay: `${-4 - i * 5}s`, animationDuration: `${24 + i * 5}s`, translate: `0 calc(var(--sy,0) * -${0.03 + i * 0.03}px)` }} />
          ))}
        </div>
      </div>

      <div className="relative max-w-5xl mx-auto">
        {/* hero */}
        <header className="min-h-[68vh] flex flex-col justify-center py-16">
          <Reveal>
            <p className="text-[0.7857rem] font-600 uppercase tracking-[0.24em] text-slate-500">Panimalar Engineering College · AI &amp; Data Science</p>
            <h1 className="mt-4 font-editorial text-[3.2rem] md:text-[5.2rem] leading-[1.02] tracking-tight text-[color:var(--ink-800)]">SCEDULAR</h1>
            <p className="mt-5 max-w-xl text-[1.15rem] md:text-[1.3rem] leading-snug text-slate-700">One department. Every teacher, subject and lab, scheduled without a clash.</p>
          </Reveal>
          <Reveal delay={120}>
            <div className="mt-9 flex items-center gap-4">
              <button onClick={() => navigate('dashboard')} className="ab-cta inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-[color:var(--ink-800)] text-white text-[0.9286rem] font-600 hover:bg-[color:var(--ink-900)] transition">Open dashboard <ArrowUpRight size={15} /></button>
              <span className="text-[0.8571rem] text-slate-400">Scroll to see how it works ↓</span>
            </div>
          </Reveal>
          {statsError != null && (
            <Reveal delay={200}>
              <div className="mt-10 max-w-xl">
                <ErrorState
                  compact
                  error={statsError}
                  title="Department figures are unavailable"
                  message="The rest of this page is unaffected. Try loading the figures again."
                  onRetry={() => setStatsReloadKey(k => k + 1)}
                />
              </div>
            </Reveal>
          )}
          {stats && (
            <Reveal delay={200}>
              <dl className="mt-14 flex flex-wrap gap-x-12 gap-y-5">
                {stats.map(s => (
                  <div key={s.label} className="ab-stat">
                    <dt className="text-[0.7857rem] uppercase tracking-[0.18em] text-slate-500">{s.label}</dt>
                    <dd className="font-display text-[2.2rem] font-300 text-slate-900 leading-tight"><CountUp to={s.n} /></dd>
                  </div>
                ))}
              </dl>
            </Reveal>
          )}
        </header>
      </div>

      <div className="relative -mx-3 sm:-mx-5 md:-mx-10"><Band words={['Timetables', 'Workload', 'Labs', 'Results']} /></div>

      {/* pinned horizontal story */}
      <div className="relative -mx-3 sm:-mx-5 md:-mx-10"><Workflow /></div>

      <div className="relative max-w-5xl mx-auto pb-24">
        <Rules />
        <div className="relative -mx-3 sm:-mx-5 md:-mx-24"><Band words={['No clashes', 'Verified', 'Printable', 'Fair']} reverse /></div>
        <Roles />
        <Legacy />
        <Reveal>
          <footer className="mt-10 pt-6 border-t border-slate-300/60 flex flex-wrap items-center gap-3 text-[0.8571rem] text-slate-500">
            <span>SCEDULAR · AI &amp; DS Timetable Suite</span>
            <button onClick={() => navigate('dashboard')} className="ab-footer-link ml-auto text-[color:var(--ink-800)] font-600">Back to dashboard</button>
          </footer>
        </Reveal>
      </div>
    </div>
  )
}

const CSS = `
.ab-reveal{opacity:0;transform:translateY(18px);transition:opacity .7s cubic-bezier(.2,.7,.2,1),transform .7s cubic-bezier(.2,.7,.2,1)}
.ab-reveal.ab-in{opacity:1;transform:none}
.ab-pop{animation:ab-pop .5s cubic-bezier(.2,.7,.2,1) backwards}
@keyframes ab-pop{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
.ab-hscroll{scrollbar-width:none}.ab-hscroll::-webkit-scrollbar{display:none}
/* ── hover language shared across the page ─────────────────────────── */
.ab-cta{position:relative;overflow:hidden;isolation:isolate;transition:transform .4s cubic-bezier(.16,1,.3,1),box-shadow .4s,background-color .3s}
.ab-cta::before{content:"";position:absolute;inset:0;z-index:-1;background:linear-gradient(110deg,transparent 32%,rgba(255,255,255,.32) 48%,transparent 64%);transform:translateX(-130%);transition:transform .8s cubic-bezier(.22,.61,.36,1)}
.ab-cta:hover{transform:translateY(-2px);box-shadow:0 18px 32px -18px rgba(var(--ink-rgb),.75)}
.ab-cta:hover::before{transform:translateX(130%)}
.ab-cta:active{transform:translateY(0) scale(.985)}
.ab-cta svg{transition:transform .4s cubic-bezier(.16,1,.3,1)}
.ab-cta:hover svg{transform:translate(2px,-2px)}
.ab-icon-btn{transition:transform .3s cubic-bezier(.16,1,.3,1),box-shadow .3s,background-color .3s,border-color .3s}
.ab-icon-btn:hover:not(:disabled){transform:translateY(-1px) scale(1.06);box-shadow:0 8px 18px -12px rgba(var(--ink-rgb),.55)}
.ab-icon-btn:active:not(:disabled){transform:scale(.94)}
.ab-stat{position:relative;padding-bottom:6px;transition:transform .4s cubic-bezier(.16,1,.3,1)}
.ab-stat::after{content:"";position:absolute;left:0;right:0;bottom:0;height:2px;border-radius:999px;background:linear-gradient(90deg,var(--c-500),var(--accent-dark));transform:scaleX(0);transform-origin:left;transition:transform .5s cubic-bezier(.16,1,.3,1)}
.ab-stat:hover{transform:translateY(-3px)}
.ab-stat:hover::after{transform:scaleX(1)}
.ab-stat dd{transition:color .4s}
.ab-stat:hover dd{color:var(--c-700)}
.ab-role-tab{transition:transform .3s cubic-bezier(.16,1,.3,1),background-color .3s,color .3s,box-shadow .3s}
.ab-role-tab:hover{transform:translateY(-1px)}
.ab-role-item{position:relative;transition:transform .4s cubic-bezier(.16,1,.3,1),background-color .4s,border-color .4s,box-shadow .4s}
.ab-role-item:hover{transform:translateX(4px);background-color:rgba(255,255,255,.9);border-color:color-mix(in srgb,var(--glow) 38%,rgba(148,163,184,.5));box-shadow:0 16px 28px -22px color-mix(in srgb,var(--glow) 55%,rgba(var(--ink-rgb),.4))}
.ab-role-item .ab-role-dot{background:var(--glow);opacity:0;transform:scale(.4);transition:opacity .35s,transform .35s}
.ab-role-item:hover .ab-role-dot{opacity:.85;transform:scale(1)}
.ab-role-item .ab-role-index{transition:transform .4s cubic-bezier(.16,1,.3,1)}
.ab-role-item:hover .ab-role-index{transform:translateY(-1px) scale(1.1)}
.ab-footer-link{position:relative;transition:color .3s}
.ab-footer-link::after{content:"";position:absolute;left:0;right:0;bottom:-2px;height:1px;background:currentColor;transform:scaleX(0);transform-origin:right;transition:transform .4s cubic-bezier(.16,1,.3,1)}
.ab-footer-link:hover::after{transform:scaleX(1);transform-origin:left}
.ab-rule{position:relative;isolation:isolate;overflow:hidden;transition:transform .45s cubic-bezier(.16,1,.3,1),box-shadow .45s cubic-bezier(.16,1,.3,1),background-color .45s,border-color .45s}
.ab-rule::before{content:"";position:absolute;inset:0;z-index:-1;background:radial-gradient(230px circle at var(--mx,50%) var(--my,0%),color-mix(in srgb,var(--glow) 17%,transparent),transparent 66%);opacity:0;transition:opacity .4s}
.ab-rule:hover{transform:translateY(-5px);background-color:rgba(255,255,255,.92);border-color:color-mix(in srgb,var(--glow) 36%,rgba(148,163,184,.5));box-shadow:0 22px 38px -26px color-mix(in srgb,var(--glow) 60%,rgba(var(--ink-rgb),.45))}
.ab-rule:hover::before{opacity:1}
.ab-rule-bar{display:block;height:4px;width:36px;border-radius:999px;background:var(--glow);transition:width .45s cubic-bezier(.16,1,.3,1),box-shadow .45s}
.ab-rule:hover .ab-rule-bar{width:64px;box-shadow:0 0 14px color-mix(in srgb,var(--glow) 70%,transparent)}
.ab-rule-index{color:var(--glow);transition:letter-spacing .4s}
.ab-rule:hover .ab-rule-index{letter-spacing:.22em}
.ab-rule-orb{position:absolute;right:-34px;top:-34px;width:92px;height:92px;border-radius:999px;border:1px solid color-mix(in srgb,var(--glow) 28%,transparent);opacity:0;transform:scale(.6);transition:opacity .5s,transform .6s cubic-bezier(.16,1,.3,1)}
.ab-rule:hover .ab-rule-orb{opacity:1;transform:scale(1)}
.ab-bg{position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:0}
.ab-grid{position:absolute;inset:-80px;background-image:linear-gradient(rgba(var(--ink-rgb),.07) 1px,transparent 1px),linear-gradient(90deg,rgba(var(--ink-rgb),.07) 1px,transparent 1px);background-size:88px 64px;animation:ab-drift 60s linear infinite;mask-image:radial-gradient(ellipse at 50% 30%,#000 25%,transparent 75%);-webkit-mask-image:radial-gradient(ellipse at 50% 30%,#000 25%,transparent 75%)}
@keyframes ab-drift{to{transform:translate(88px,64px)}}
.ab-blob{position:absolute;border-radius:46% 54% 58% 42% / 48% 44% 56% 52%;filter:blur(38px);animation:ab-morph ease-in-out infinite alternate}
@keyframes ab-morph{0%{transform:translate(0,0) rotate(0) scale(1)}50%{transform:translate(40px,-30px) rotate(40deg) scale(1.12)}100%{transform:translate(-30px,34px) rotate(-30deg) scale(.94)}}
.ab-block{position:absolute;height:44px;border-radius:12px;background:rgba(var(--ink-rgb),.06);border:1px solid rgba(var(--ink-rgb),.09);animation:ab-float ease-in-out infinite alternate}
@keyframes ab-float{from{transform:translate(0,0)}to{transform:translate(36px,-28px)}}
/* legacy creator cards: cinematic reveal, restrained tilt and a cursor spotlight */
.ab-legacy-reveal{opacity:0;transform:translateY(28px);filter:blur(10px);transition:opacity .9s cubic-bezier(.16,1,.3,1),transform .9s cubic-bezier(.16,1,.3,1),filter .9s cubic-bezier(.16,1,.3,1);will-change:opacity,transform,filter}
.ab-legacy-in{opacity:1;transform:none;filter:blur(0)}
.ab-creator-card{
  --rx:0deg;--ry:0deg;--lift:0px;--zoom:1;--mx:50%;--my:50%;
  background-image:radial-gradient(120% 120% at 85% 0%,color-mix(in srgb,var(--glow) 9%,transparent),transparent 58%);
  transform:perspective(1000px) rotateX(var(--rx)) rotateY(var(--ry)) translateY(var(--lift)) scale(var(--zoom));
  transform-style:preserve-3d;
  box-shadow:0 10px 30px -22px rgba(var(--ink-rgb),.35);
  transition:transform .45s cubic-bezier(.16,1,.3,1),box-shadow .6s cubic-bezier(.16,1,.3,1),background-color .55s,border-color .55s;
  will-change:transform;
}
.ab-creator-card::before{
  content:"";position:absolute;inset:0;border-radius:inherit;pointer-events:none;z-index:0;
  background:
    radial-gradient(240px circle at var(--mx) var(--my),color-mix(in srgb,var(--glow) 20%,transparent),transparent 62%),
    radial-gradient(420px circle at var(--mx) var(--my),rgba(255,255,255,.42),transparent 66%);
  opacity:0;transition:opacity .5s ease;
}
/* hairline gradient frame that fades in on hover */
.ab-creator-card::after{
  content:"";position:absolute;inset:0;border-radius:inherit;padding:1px;pointer-events:none;z-index:3;
  background:linear-gradient(140deg,color-mix(in srgb,var(--glow) 72%,transparent),transparent 36%,transparent 64%,color-mix(in srgb,var(--glow) 46%,transparent));
  -webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);
  -webkit-mask-composite:xor;mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);mask-composite:exclude;
  opacity:0;transition:opacity .5s ease;
}
.ab-creator-card:hover{background-color:rgba(255,255,255,.82);border-color:color-mix(in srgb,var(--glow) 38%,rgba(148,163,184,.55));box-shadow:0 30px 64px -30px color-mix(in srgb,var(--glow) 46%,rgba(var(--ink-rgb),.48)),0 0 0 1px color-mix(in srgb,var(--glow) 18%,transparent)}
.ab-creator-card:hover::before{opacity:1}
.ab-creator-card:hover::after{opacity:1}
/* diagonal light sweep on hover */
.ab-creator-sheen{position:absolute;inset:0;z-index:2;border-radius:inherit;overflow:hidden;pointer-events:none;opacity:0;transition:opacity .3s}
.ab-creator-sheen::after{content:"";position:absolute;top:-60%;bottom:-60%;left:0;width:32%;background:linear-gradient(100deg,transparent,rgba(255,255,255,.6),transparent);transform:translateX(-260%) rotate(9deg);filter:blur(1px)}
.ab-creator-card:hover .ab-creator-sheen{opacity:1}
.ab-creator-card:hover .ab-creator-sheen::after{animation:ab-creator-sheen 1.05s cubic-bezier(.22,.61,.36,1) .06s forwards}
@keyframes ab-creator-sheen{from{transform:translateX(-260%) rotate(9deg)}to{transform:translateX(620%) rotate(9deg)}}
.ab-creator-orb{filter:blur(1px);animation:ab-creator-orb 14s ease-in-out infinite alternate;transition:opacity .6s}
.ab-creator-orb-2{filter:blur(8px);animation-duration:18s}
.ab-creator-card:hover .ab-creator-orb{opacity:.2}
@keyframes ab-creator-orb{0%{transform:translate3d(0,0,0) scale(1)}50%{transform:translate3d(-10px,10px,0) scale(1.08)}100%{transform:translate3d(7px,-7px,0) scale(.97)}}
.ab-creator-avatar{box-shadow:inset 0 1px 0 rgba(255,255,255,.55),0 10px 24px -14px rgba(var(--ink-rgb),.5);transition:transform .5s cubic-bezier(.16,1,.3,1),box-shadow .5s,border-radius .5s}
.ab-creator-avatar::after{content:"";position:absolute;inset:-5px;border-radius:1.15rem;border:1px solid color-mix(in srgb,var(--glow) 55%,transparent);opacity:0;transform:scale(.9);transition:opacity .45s,transform .45s}
.ab-creator-card:hover .ab-creator-avatar{transform:scale(1.07) rotate(-3deg);box-shadow:inset 0 1px 0 rgba(255,255,255,.65),0 18px 34px -14px color-mix(in srgb,var(--glow) 55%,transparent)}
.ab-creator-card:hover .ab-creator-avatar::after{opacity:1;transform:scale(1)}
/* monogram shine */
.ab-creator-avatar-sheen{position:absolute;inset:0;border-radius:inherit;overflow:hidden;pointer-events:none}
.ab-creator-avatar-sheen::after{content:"";position:absolute;inset:-30%;background:linear-gradient(115deg,transparent 34%,rgba(255,255,255,.62) 50%,transparent 66%);transform:translateX(-150%);transition:transform .9s cubic-bezier(.22,.61,.36,1)}
.ab-creator-card:hover .ab-creator-avatar-sheen::after{transform:translateX(150%)}
.ab-creator-badge{background:var(--badge-bg);color:var(--badge);opacity:0;translate:0 6px;transition:opacity .55s cubic-bezier(.16,1,.3,1),translate .55s cubic-bezier(.16,1,.3,1),background .45s,color .45s,scale .45s}
.ab-legacy-in .ab-creator-badge{opacity:1;translate:0 0;transition-delay:.18s,.18s,0s,0s,0s}
.ab-creator-card:hover .ab-creator-badge{background:color-mix(in srgb,var(--glow) 20%,rgba(255,255,255,.5));scale:1.02}
.ab-creator-badge-dot{width:5px;height:5px;flex:none;border-radius:999px;background:currentColor;animation:ab-badge-pulse 2.6s cubic-bezier(.22,.61,.36,1) infinite}
@keyframes ab-badge-pulse{0%,100%{box-shadow:0 0 0 0 color-mix(in srgb,currentColor 45%,transparent);opacity:.7}45%{box-shadow:0 0 0 4px transparent;opacity:1}}
/* name underline and role tint on hover */
.ab-creator-name{position:relative;display:inline-block;max-width:100%}
.ab-creator-name::after{content:"";position:absolute;left:0;bottom:-3px;height:2px;width:100%;border-radius:999px;background:var(--glow);transform:scaleX(0);transform-origin:left;transition:transform .55s cubic-bezier(.16,1,.3,1)}
.ab-creator-card:hover .ab-creator-name::after{transform:scaleX(1)}
.ab-creator-role{transition:color .4s}
.ab-creator-card:hover .ab-creator-role{color:color-mix(in srgb,var(--glow) 66%,var(--s-900))}
.ab-creator-mail{position:relative;color:var(--glow);outline:none;text-decoration:none;transition:color .35s}
.ab-creator-mail::after{content:"";position:absolute;left:0;right:0;bottom:-2px;height:1px;background:currentColor;transform:scaleX(.32);transform-origin:left;opacity:.35;transition:transform .4s cubic-bezier(.16,1,.3,1),opacity .4s}
.ab-creator-mail:hover::after,.ab-creator-mail:focus-visible::after{transform:scaleX(1);opacity:1}
.ab-creator-mail:focus-visible{outline:2px solid color-mix(in srgb,var(--glow) 65%,transparent);outline-offset:5px;border-radius:2px}
.ab-creator-social{display:grid;place-items:center;width:34px;height:34px;border-radius:999px;border:1px solid rgba(var(--ink-rgb),.12);background:rgba(255,255,255,.5);color:rgba(var(--ink-rgb),.68);transition:color .3s,background .3s,border-color .3s,transform .3s cubic-bezier(.16,1,.3,1),box-shadow .3s}
.ab-creator-social svg{transition:transform .3s}
.ab-creator-social:hover{color:var(--glow);background:rgba(255,255,255,.92);border-color:color-mix(in srgb,var(--glow) 42%,transparent);transform:translateY(-3px) scale(1.06);box-shadow:0 8px 18px -12px color-mix(in srgb,var(--glow) 55%,transparent)}
.ab-creator-social:hover svg{transform:scale(1.08)}
.ab-creator-social:focus-visible{outline:2px solid color-mix(in srgb,var(--glow) 65%,transparent);outline-offset:3px}
@media (hover:none),(pointer:coarse){
  .ab-creator-card{transform:none;will-change:auto}
  .ab-creator-card::before,.ab-creator-card::after,.ab-creator-sheen,.ab-creator-avatar-sheen,.ab-cta::before{display:none}
  .ab-creator-card:hover .ab-creator-avatar{transform:none}
  .ab-creator-card:hover .ab-creator-badge{scale:1}
  .ab-rule::before{display:none}
  .ab-rule:hover{transform:none;box-shadow:none}
  .ab-cta:hover{transform:none;box-shadow:none}
  .ab-stat:hover{transform:none}
  .ab-role-item:hover{transform:none}
  .ab-rule:hover .ab-rule-bar{width:36px;box-shadow:none}
  .ab-creator-card:hover .ab-creator-name::after{transform:scaleX(0)}
}
@media (prefers-reduced-motion:reduce){.ab-grid,.ab-block,.ab-blob,.ab-pop,.ab-creator-badge-dot{animation:none}.ab-reveal{opacity:1;transform:none;transition:none}
  .ab-legacy-reveal{opacity:1;transform:none;filter:none;transition:none}
  .ab-creator-card{transform:none;transition:none;will-change:auto}
  .ab-creator-card::before,.ab-creator-card::after,.ab-creator-sheen,.ab-creator-avatar-sheen{display:none}
  .ab-creator-orb{animation:none}
  .ab-creator-avatar,.ab-creator-badge,.ab-creator-mail::after,.ab-creator-social,.ab-creator-social svg{transition:none}
  .ab-creator-avatar{transform:none}
  .ab-creator-badge{opacity:1;translate:0 0}
  .ab-creator-social:hover{transform:none}
  .ab-creator-name::after{transition:none}
  .ab-stat,.ab-role-item,.ab-rule,.ab-cta,.ab-icon-btn{transition:none}
  .ab-stat:hover,.ab-role-item:hover,.ab-rule:hover,.ab-cta:hover{transform:none}
  .ab-rule::before{display:none}
  .ab-cta::before{display:none}
}
`
