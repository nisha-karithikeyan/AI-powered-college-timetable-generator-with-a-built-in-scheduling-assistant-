export type ChatAppearancePreset = 'ios-light' | 'whatsapp'

export const CHAT_THEME_STORAGE_KEY = 'scedular-chat-appearance'

export function getSavedChatPreset(): ChatAppearancePreset {
  try {
    const saved = localStorage.getItem(CHAT_THEME_STORAGE_KEY)
    if (saved === 'ios-light' || saved === 'whatsapp') {
      return saved
    }
  } catch {}
  return 'ios-light' // Default to Apple Liquid Glass (Light)
}

export function saveChatPreset(preset: ChatAppearancePreset) {
  try {
    localStorage.setItem(CHAT_THEME_STORAGE_KEY, preset)
    window.dispatchEvent(new Event('scedular-chat-theme-changed'))
  } catch {}
}

export interface ChatThemeTokens {
  preset: ChatAppearancePreset
  isIos: boolean
  isDark: boolean
  fontFamily: string

  // Surfaces
  baseBg: string
  headerBg: string
  headerBorder: string
  composerBg: string
  composerBorder: string

  // Text
  titleColor: string
  subtitleColor: string
  bodyColor: string

  // Chat list rows
  rowHover: string
  rowActive: string
  rowBorder: string
  searchBg: string
  searchPlaceholder: string

  // Bubbles
  sentBubbleBg: string
  sentBubbleText: string
  sentBubbleTail: string
  receivedBubbleBg: string
  receivedBubbleText: string
  receivedBubbleTail: string

  // Badges & Accents
  accentColor: string
  unreadBadgeBg: string
  unreadBadgeText: string
}

export function getChatTokens(preset: ChatAppearancePreset): ChatThemeTokens {
  if (preset === 'ios-light') {
    return {
      preset,
      isIos: true,
      isDark: false,
      fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'SF Pro Display', sans-serif",

      baseBg: '#FFFFFF',
      headerBg: 'rgba(255, 255, 255, 0.72)',
      headerBorder: 'rgba(60, 60, 67, 0.18)',
      composerBg: 'rgba(255, 255, 255, 0.72)',
      composerBorder: 'rgba(60, 60, 67, 0.18)',

      titleColor: '#000000',
      subtitleColor: '#8E8E93',
      bodyColor: '#000000',

      rowHover: 'rgba(0, 0, 0, 0.03)',
      rowActive: 'rgba(0, 0, 0, 0.06)',
      rowBorder: 'rgba(60, 60, 67, 0.10)',
      searchBg: '#E5E5EA',
      searchPlaceholder: '#8E8E93',

      sentBubbleBg: '#007AFF',
      sentBubbleText: '#FFFFFF',
      sentBubbleTail: 'rounded-[18px] rounded-br-[4px]',
      receivedBubbleBg: '#E9E9EB',
      receivedBubbleText: '#000000',
      receivedBubbleTail: 'rounded-[18px] rounded-bl-[4px]',

      accentColor: '#007AFF',
      unreadBadgeBg: '#007AFF',
      unreadBadgeText: '#FFFFFF',
    }
  }

  // whatsapp preset (all previous aesthetics preserved 100%)
  return {
    preset: 'whatsapp',
    isIos: false,
    isDark: true,
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',

    baseBg: '#111b21',
    headerBg: '#1f2c34',
    headerBorder: '#222e35',
    composerBg: '#202c33',
    composerBorder: '#222e35',

    titleColor: '#e9edef',
    subtitleColor: '#8696a0',
    bodyColor: '#e9edef',

    rowHover: '#202c33',
    rowActive: '#2a3942',
    rowBorder: 'rgba(34, 46, 53, 0.5)',
    searchBg: '#202c33',
    searchPlaceholder: '#8696a0',

    sentBubbleBg: '#005c4b',
    sentBubbleText: '#e9edef',
    sentBubbleTail: 'rounded-2xl rounded-tr-xs',
    receivedBubbleBg: '#202c33',
    receivedBubbleText: '#e9edef',
    receivedBubbleTail: 'rounded-2xl rounded-tl-xs',

    accentColor: '#00a884',
    unreadBadgeBg: '#25d366',
    unreadBadgeText: '#111b21',
  }
}
