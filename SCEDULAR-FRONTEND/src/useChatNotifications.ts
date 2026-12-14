import { useState, useEffect, useRef, useCallback } from 'react'
import { api } from './api'
import type { Page } from './types'
import type { SessionUser } from './session'
import {
  initNotificationChannel,
  requestNotificationPermission,
  hasNotificationPermission,
  sendChatNotification,
  registerNotificationTapListener,
} from './notifications'

export function useChatNotifications({
  user,
  currentPage,
  activeChatId,
  onNavigateToChat,
}: {
  user: SessionUser | null
  currentPage: Page
  activeChatId: string | null
  onNavigateToChat: (chatId: string) => void
}) {
  const [unreadCount, setUnreadCount] = useState<number>(0)
  const [permissionGranted, setPermissionGranted] = useState<boolean>(false)

  // Map of chatId -> last seen message ID
  const lastSeenMsgRef = useRef<Map<string, string>>(new Map())
  const isFirstPollRef = useRef<boolean>(true)

  // 1. Initial setup of native channel & permissions
  useEffect(() => {
    if (!user) return

    initNotificationChannel().catch(() => {})
    hasNotificationPermission().then(granted => {
      setPermissionGranted(granted)
      if (!granted) {
        // Request on login
        requestNotificationPermission().then(setPermissionGranted).catch(() => {})
      }
    })

    const unsubscribe = registerNotificationTapListener(chatId => {
      onNavigateToChat(chatId)
    })

    return () => {
      unsubscribe()
    }
  }, [user, onNavigateToChat])

  // 2. Poll conversations to track unread count and trigger notifications for incoming messages
  const pollConversations = useCallback(async () => {
    if (!user) return
    try {
      const res = await api.chat.conversations()
      const convs = res.conversations || []

      // Calculate total unread count
      const total = convs.reduce((sum, c) => sum + (c.unreadCount || 0), 0)
      setUnreadCount(total)

      // Check for incoming messages
      const lastSeen = lastSeenMsgRef.current
      const isFirst = isFirstPollRef.current

      for (const conv of convs) {
        const lastMsg = conv.lastMessage
        if (!lastMsg) continue

        const prevId = lastSeen.get(conv.id)

        if (!isFirst && prevId && prevId !== lastMsg.id) {
          // New message received or posted
          if (lastMsg.senderId !== user.facultyId) {
            // Received from another teacher
            const isViewingThisChat =
              currentPage === 'chat' &&
              activeChatId === conv.id &&
              document.visibilityState === 'visible'

            if (!isViewingThisChat) {
              const senderTitle =
                conv.type === 'GROUP'
                  ? `${conv.name} (${lastMsg.senderName.split(' ')[0]})`
                  : lastMsg.senderName

              const preview =
                lastMsg.text ||
                (lastMsg.attachmentType === 'IMAGE'
                  ? '📷 Photo'
                  : lastMsg.attachmentType === 'DOCUMENT'
                  ? '📄 Document'
                  : 'New message')

              sendChatNotification({
                title: senderTitle,
                body: preview,
                chatId: conv.id,
                senderId: lastMsg.senderId,
                isSentByMe: false,
              })

              // Mark incoming message as delivered to this device
              api.chat.markDelivered(conv.id).catch(() => {})
            }
          }
        }

        lastSeen.set(conv.id, lastMsg.id)
      }

      if (isFirst) {
        isFirstPollRef.current = false
      }
    } catch {
      // Silently ignore transient network errors during background polling
    }
  }, [user, currentPage, activeChatId])

  useEffect(() => {
    if (!user) {
      setUnreadCount(0)
      isFirstPollRef.current = true
      lastSeenMsgRef.current.clear()
      return
    }

    // Initial poll immediately
    pollConversations()

    // Send heartbeat immediately on login / mount
    api.chat.heartbeat().catch(() => {})

    // Poll conversations every 1.2 seconds for WhatsApp-speed notification updates
    const interval = setInterval(pollConversations, 1200)

    const onChatMsgReceived = () => {
      pollConversations()
    }
    window.addEventListener('scedular:chat-message-received', onChatMsgReceived)

    // Heartbeat ping every 25 seconds to maintain WhatsApp-style online presence
    const heartbeatInterval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        api.chat.heartbeat().catch(() => {})
      }
    }, 25000)

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        api.chat.heartbeat().catch(() => {})
        pollConversations()
      }
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)

    return () => {
      clearInterval(interval)
      clearInterval(heartbeatInterval)
      window.removeEventListener('scedular:chat-message-received', onChatMsgReceived)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [user, pollConversations])

  const requestPermission = useCallback(async () => {
    const granted = await requestNotificationPermission()
    setPermissionGranted(granted)
    return granted
  }, [])

  const triggerTestNotification = useCallback(async () => {
    await requestPermission()
    await sendChatNotification({
      title: 'SCEDULAR Chat Notification',
      body: 'Notifications are active on your device! You will receive alerts when messages are received or posted.',
      isSentByMe: false,
    })
  }, [requestPermission])

  return {
    unreadCount,
    permissionGranted,
    requestPermission,
    triggerTestNotification,
    refreshUnread: pollConversations,
  }
}
