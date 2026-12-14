import { Capacitor } from '@capacitor/core'
import { LocalNotifications } from '@capacitor/local-notifications'

export interface ChatNotificationPayload {
  title: string
  body: string
  chatId?: string
  senderId?: string
  isSentByMe?: boolean
}

let channelInitialized = false
let notificationListenerRegistered = false

/**
 * Initialize native Android notification channel for high-priority chat messages.
 */
export async function initNotificationChannel(): Promise<void> {
  if (channelInitialized) return
  if (!Capacitor.isNativePlatform()) return

  try {
    await LocalNotifications.createChannel({
      id: 'chat_messages',
      name: 'Chat Messages',
      description: 'Instant notifications for received and posted chat messages',
      importance: 5,
      visibility: 1,
      vibration: true,
      lights: true,
      lightColor: '#6366F1',
    })
    channelInitialized = true
  } catch (err) {
    console.warn('[Notifications] Failed to create notification channel:', err)
  }
}

/**
 * Request notification permission on device (Native & Web).
 */
export async function requestNotificationPermission(): Promise<boolean> {
  try {
    if (Capacitor.isNativePlatform()) {
      await initNotificationChannel()
      const status = await LocalNotifications.checkPermissions()
      if (status.display === 'granted') return true

      const req = await LocalNotifications.requestPermissions()
      return req.display === 'granted'
    }

    // Web browser fallback
    if ('Notification' in window) {
      if (Notification.permission === 'granted') return true
      if (Notification.permission !== 'denied') {
        const perm = await Notification.requestPermission()
        return perm === 'granted'
      }
    }
  } catch (err) {
    console.warn('[Notifications] Permission request error:', err)
  }
  return false
}

/**
 * Check if notifications are currently permitted.
 */
export async function hasNotificationPermission(): Promise<boolean> {
  try {
    if (Capacitor.isNativePlatform()) {
      const status = await LocalNotifications.checkPermissions()
      return status.display === 'granted'
    }
    if ('Notification' in window) {
      return Notification.permission === 'granted'
    }
  } catch {}
  return false
}

/**
 * Play an unobtrusive modern chime using the Web Audio API.
 */
function playChatChime(isSentByMe = false) {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return
    const ctx = new AudioCtx()
    const now = ctx.currentTime

    const osc = ctx.createOscillator()
    const gain = ctx.createGain()

    osc.type = 'sine'
    if (isSentByMe) {
      // Ascending gentle pop for sent message
      osc.frequency.setValueAtTime(540, now)
      osc.frequency.exponentialRampToValueAtTime(780, now + 0.1)
    } else {
      // Pleasant dual chime for received message
      osc.frequency.setValueAtTime(840, now)
      osc.frequency.exponentialRampToValueAtTime(1050, now + 0.08)
    }

    gain.gain.setValueAtTime(0.2, now)
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22)

    osc.connect(gain)
    gain.connect(ctx.destination)

    osc.start(now)
    osc.stop(now + 0.25)
  } catch {}
}

/**
 * Send a notification to the device (Native mobile notification or Browser desktop notification).
 */
export async function sendChatNotification(payload: ChatNotificationPayload): Promise<void> {
  const { title, body, chatId, isSentByMe } = payload

  // Play audio chime and trigger vibration
  playChatChime(isSentByMe)
  try {
    if ('vibrate' in navigator) {
      navigator.vibrate(isSentByMe ? 40 : [80, 60, 100])
    }
  } catch {}

  // 1. Native mobile notification via Capacitor
  if (Capacitor.isNativePlatform()) {
    try {
      await initNotificationChannel()
      const perm = await LocalNotifications.checkPermissions()
      if (perm.display !== 'granted') {
        const req = await LocalNotifications.requestPermissions()
        if (req.display !== 'granted') return
      }

      const notifId = Math.floor(Math.random() * 1000000) + 1
      await LocalNotifications.schedule({
        notifications: [
          {
            id: notifId,
            title,
            body,
            channelId: 'chat_messages',
            smallIcon: 'ic_stat_notification',
            iconColor: '#6366F1',
            extra: {
              chatId: chatId || '',
              type: 'chat',
            },
          },
        ],
      })
      return
    } catch (err) {
      console.warn('[Notifications] Native notification failed, falling back:', err)
    }
  }

  // 2. Web Browser Notification fallback
  if ('Notification' in window && Notification.permission === 'granted') {
    try {
      const iconUrl = `${import.meta.env.BASE_URL}PEC_ICON.jpeg`
      const notif = new Notification(title, {
        body,
        icon: iconUrl,
        badge: iconUrl,
        tag: chatId || 'chat_message',
        silent: true, // We already handled the audio chime
      })

      notif.onclick = () => {
        window.focus()
        if (chatId) {
          window.dispatchEvent(new CustomEvent('scedular:open-chat', { detail: { chatId } }))
        }
      }
    } catch (err) {
      console.warn('[Notifications] Web notification error:', err)
    }
  }
}

/**
 * Register notification click handler to navigate to chat when tapped.
 */
export function registerNotificationTapListener(onOpenChat: (chatId: string) => void): () => void {
  // Web custom event listener
  const handleCustomEvent = (e: Event) => {
    const detail = (e as CustomEvent<{ chatId?: string }>).detail
    if (detail?.chatId) onOpenChat(detail.chatId)
  }
  window.addEventListener('scedular:open-chat', handleCustomEvent)

  // Native Capacitor action listener
  let removeNativeListener: (() => void) | undefined
  if (Capacitor.isNativePlatform()) {
    LocalNotifications.addListener('localNotificationActionPerformed', event => {
      const chatId = event.notification.extra?.chatId
      if (chatId) {
        onOpenChat(chatId)
      }
    }).then(sub => {
      removeNativeListener = () => sub.remove()
    }).catch(() => {})
  }

  return () => {
    window.removeEventListener('scedular:open-chat', handleCustomEvent)
    removeNativeListener?.()
  }
}
