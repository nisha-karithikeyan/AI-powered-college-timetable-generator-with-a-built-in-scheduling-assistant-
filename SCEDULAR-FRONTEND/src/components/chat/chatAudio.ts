/**
 * SCEDULAR Chat Audio Engine
 * High-fidelity, zero-dependency sound effects for:
 * 1. Typing sounds (crisp, subtle iOS/mechanical keyboard tap with realistic micro-variations)
 * 2. Message send sound (satisfying ascending swoosh-pop, exactly like WhatsApp)
 * 3. Message receive sound (clean two-tone chime, instantly recognizable)
 */

let audioCtx: AudioContext | null = null

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null
  if (!audioCtx) {
    const AudioContextClass =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    if (AudioContextClass) {
      audioCtx = new AudioContextClass()
    }
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {})
  }
  return audioCtx
}

// User preference persistence for sound toggle
const SOUND_KEY = 'scedular_chat_sounds_enabled'

export function isChatSoundEnabled(): boolean {
  if (typeof window === 'undefined') return true
  try {
    const val = localStorage.getItem(SOUND_KEY)
    return val === null ? true : val === 'true'
  } catch {
    return true
  }
}

export function setChatSoundEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return
  try {
    localStorage.setItem(SOUND_KEY, enabled ? 'true' : 'false')
    window.dispatchEvent(new CustomEvent('scedular:chat-sound-toggled', { detail: enabled }))
  } catch {}
}

export function toggleChatSound(): boolean {
  const next = !isChatSoundEnabled()
  setChatSoundEnabled(next)
  return next
}

// Typing sound throttle to ensure smooth acoustic rhythm during fast typing
let lastTypingSoundTime = 0

/**
 * 1. Play Typing Sound:
 * A subtle, tactile micro-tap with subtle frequency jitter so each keypress feels organic.
 */
export function playTypingSound(): void {
  if (!isChatSoundEnabled()) return
  const nowMs = performance.now()
  if (nowMs - lastTypingSoundTime < 38) return // throttle to max ~26 keystrokes/sec
  lastTypingSoundTime = nowMs

  try {
    const ctx = getAudioContext()
    if (!ctx) return
    const now = ctx.currentTime

    // Randomize frequency slightly (±120Hz) for natural mechanical keyboard feel
    const baseFreq = 2100 + (Math.random() - 0.5) * 240

    // Primary transient click
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    const filter = ctx.createBiquadFilter()

    osc.type = 'triangle'
    osc.frequency.setValueAtTime(baseFreq, now)
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.45, now + 0.016)

    filter.type = 'bandpass'
    filter.frequency.setValueAtTime(baseFreq, now)
    filter.Q.setValueAtTime(2.2, now)

    // Soft, unobtrusive volume
    gain.gain.setValueAtTime(0.045, now)
    gain.gain.exponentialRampToValueAtTime(0.0005, now + 0.018)

    osc.connect(filter)
    filter.connect(gain)
    gain.connect(ctx.destination)

    osc.start(now)
    osc.stop(now + 0.02)
  } catch {}
}

/**
 * 2. Play Message Send Sound:
 * An iconic, crisp WhatsApp-style ascending "swoosh-pop" providing instant auditory confirmation.
 */
export function playSendSound(): void {
  if (!isChatSoundEnabled()) return

  // Haptic feedback for mobile
  try {
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      navigator.vibrate(35)
    }
  } catch {}

  try {
    const ctx = getAudioContext()
    if (!ctx) return
    const now = ctx.currentTime

    // Main ascending pitch glide
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'

    osc.frequency.setValueAtTime(580, now)
    osc.frequency.exponentialRampToValueAtTime(1180, now + 0.075)

    // Secondary harmonic overtone for richness
    const osc2 = ctx.createOscillator()
    const gain2 = ctx.createGain()
    osc2.type = 'triangle'
    osc2.frequency.setValueAtTime(870, now)
    osc2.frequency.exponentialRampToValueAtTime(1770, now + 0.075)

    // Amplitude envelopes
    gain.gain.setValueAtTime(0.18, now)
    gain.gain.setValueAtTime(0.18, now + 0.02)
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11)

    gain2.gain.setValueAtTime(0.06, now)
    gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.09)

    osc.connect(gain)
    osc2.connect(gain2)
    gain.connect(ctx.destination)
    gain2.connect(ctx.destination)

    osc.start(now)
    osc2.start(now)
    osc.stop(now + 0.12)
    osc2.stop(now + 0.12)
  } catch {}
}

/**
 * 3. Play Message Receive Sound:
 * A bright, clean two-tone chime (G5 -> D6) with warm reverberant decay.
 */
export function playReceiveSound(): void {
  if (!isChatSoundEnabled()) return

  // Mobile vibration pattern: subtle double tap
  try {
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      navigator.vibrate([60, 45, 80])
    }
  } catch {}

  try {
    const ctx = getAudioContext()
    if (!ctx) return
    const now = ctx.currentTime

    // Note 1: G5 (784 Hz)
    const osc1 = ctx.createOscillator()
    const gain1 = ctx.createGain()
    osc1.type = 'sine'
    osc1.frequency.setValueAtTime(784, now)

    gain1.gain.setValueAtTime(0.19, now)
    gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.12)

    osc1.connect(gain1)
    gain1.connect(ctx.destination)
    osc1.start(now)
    osc1.stop(now + 0.13)

    // Note 2: D6 (1174.6 Hz) - starts slightly after note 1
    const note2Time = now + 0.055
    const osc2 = ctx.createOscillator()
    const gain2 = ctx.createGain()
    osc2.type = 'sine'
    osc2.frequency.setValueAtTime(1174.6, note2Time)

    // Subtle overtone for sparkle
    const oscOvertone = ctx.createOscillator()
    const gainOvertone = ctx.createGain()
    oscOvertone.type = 'triangle'
    oscOvertone.frequency.setValueAtTime(2349.3, note2Time)

    gain2.gain.setValueAtTime(0.22, note2Time)
    gain2.gain.exponentialRampToValueAtTime(0.001, note2Time + 0.28)

    gainOvertone.gain.setValueAtTime(0.04, note2Time)
    gainOvertone.gain.exponentialRampToValueAtTime(0.001, note2Time + 0.18)

    osc2.connect(gain2)
    oscOvertone.connect(gainOvertone)
    gain2.connect(ctx.destination)
    gainOvertone.connect(ctx.destination)

    osc2.start(note2Time)
    oscOvertone.start(note2Time)
    osc2.stop(note2Time + 0.3)
    oscOvertone.stop(note2Time + 0.2)
  } catch {}
}
