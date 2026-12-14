/**
 * WhatsApp-style message delivery & read receipt checker:
 * - SENT (Single tick '✓'): Message delivered to server, recipient device has not yet received it.
 * - DELIVERED (Double grey tick '✓✓'): Message received by recipient's mobile / device notification.
 * - READ (Double blue tick '✓✓'): Message opened and seen inside chat by recipient.
 */

export type DeliveryState = 'SENDING' | 'SENT' | 'DELIVERED' | 'READ'

export function getMessageDeliveryState(
  msg: {
    id?: string
    senderId: string
    status?: 'SENDING' | 'SENT' | 'DELIVERED' | 'READ' | string
    deliveredTo?: Record<string, string> | string[]
    readBy?: Record<string, string> | string[]
  } | null | undefined,
  memberIds?: string[]
): DeliveryState {
  if (!msg) return 'SENT'

  // 1. Clock symbol: Not sent from sender / sending in progress / optimistic local msg
  if (msg.id?.startsWith('temp_') || msg.status === 'SENDING') {
    return 'SENDING'
  }

  const hasMemberRead = (id: string) => {
    if (!msg.readBy) return false
    if (Array.isArray(msg.readBy)) return (msg.readBy as string[]).includes(id)
    return Boolean((msg.readBy as Record<string, string>)[id])
  }

  const hasMemberDelivered = (id: string) => {
    if (!msg.deliveredTo) return false
    if (Array.isArray(msg.deliveredTo)) return (msg.deliveredTo as string[]).includes(id)
    return Boolean((msg.deliveredTo as Record<string, string>)[id])
  }

  // 2. Direct status from database/backend
  if (msg.status === 'READ') return 'READ'
  if (msg.status === 'DELIVERED') return 'DELIVERED'

  // 3. Check recipients (excluding sender)
  if (memberIds && memberIds.length > 1) {
    const otherMembers = memberIds.filter(id => id !== msg.senderId)
    if (otherMembers.length === 0) return 'READ'

    // If all recipients have read -> READ (Double Blue Tick)
    const allRead = otherMembers.every(hasMemberRead)
    const hasReadEntries = Array.isArray(msg.readBy)
      ? msg.readBy.length > 0
      : msg.readBy && Object.keys(msg.readBy).length > 0
    if (allRead && hasReadEntries) return 'READ'

    // If all recipients have received -> DELIVERED (Double Grey Tick)
    const allDelivered = otherMembers.every(hasMemberDelivered)
    const hasDelivEntries = Array.isArray(msg.deliveredTo)
      ? msg.deliveredTo.length > 0
      : msg.deliveredTo && Object.keys(msg.deliveredTo).length > 0
    if (allDelivered && hasDelivEntries) return 'DELIVERED'
  }

  // 4. Check readBy map directly if sender is excluded
  if (msg.readBy) {
    const readCount = Array.isArray(msg.readBy)
      ? msg.readBy.filter(id => id !== msg.senderId).length
      : Object.keys(msg.readBy).filter(id => id !== msg.senderId).length
    if (readCount > 0) return 'READ'
  }

  // 5. Check deliveredTo map directly if sender is excluded
  if (msg.deliveredTo) {
    const delivCount = Array.isArray(msg.deliveredTo)
      ? msg.deliveredTo.filter(id => id !== msg.senderId).length
      : Object.keys(msg.deliveredTo).filter(id => id !== msg.senderId).length
    if (delivCount > 0) return 'DELIVERED'
  }

  // 6. Default: Single tick (sent to server, recipient has not received)
  return 'SENT'
}

/**
 * Backward compatibility helper for existing code checking read state
 */
export function isMessageReadByAll(
  msg: { senderId: string; readBy?: Record<string, string>; status?: string } | null | undefined,
  memberIds?: string[]
): boolean {
  return getMessageDeliveryState(msg as any, memberIds) === 'READ'
}

/**
 * Formats WhatsApp-style presence subtitle:
 * - If currently online: "Online"
 * - If offline with last seen: "last seen today at 4:32 PM", "last seen yesterday at ...", or date
 * - If no last seen recorded: fallback to designation (e.g., "Asst.Prof" or "Faculty")
 */
export function formatWhatsAppLastSeen(
  isOnline?: boolean,
  lastSeenAt?: string | null,
  fallbackDesignation?: string
): string {
  if (isOnline) {
    return 'Online'
  }

  if (!lastSeenAt) {
    return fallbackDesignation || 'Faculty'
  }

  try {
    const date = new Date(lastSeenAt)
    if (isNaN(date.getTime())) {
      return fallbackDesignation || 'Faculty'
    }

    const now = new Date()
    const timeStr = date.toLocaleTimeString('en-IN', {
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    })

    // Check if same calendar day
    const isToday =
      date.getDate() === now.getDate() &&
      date.getMonth() === now.getMonth() &&
      date.getFullYear() === now.getFullYear()

    if (isToday) {
      return `last seen today at ${timeStr}`
    }

    // Check if yesterday
    const yesterday = new Date(now)
    yesterday.setDate(now.getDate() - 1)
    const isYesterday =
      date.getDate() === yesterday.getDate() &&
      date.getMonth() === yesterday.getMonth() &&
      date.getFullYear() === yesterday.getFullYear()

    if (isYesterday) {
      return `last seen yesterday at ${timeStr}`
    }

    // Check if within 6 days (show day of week)
    const diffDays = Math.floor((now.getTime() - date.getTime()) / (1000 * 60 * 60 * 24))
    if (diffDays >= 1 && diffDays < 7) {
      const weekday = date.toLocaleDateString('en-IN', { weekday: 'long' })
      return `last seen ${weekday} at ${timeStr}`
    }

    // Older: show date and time
    const dateStr = date.toLocaleDateString('en-IN', {
      day: 'numeric',
      month: 'short',
      year: date.getFullYear() !== now.getFullYear() ? 'numeric' : undefined,
    })
    return `last seen ${dateStr} at ${timeStr}`
  } catch {
    return fallbackDesignation || 'Faculty'
  }
}
