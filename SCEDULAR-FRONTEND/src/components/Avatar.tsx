import { useEffect, useState } from 'react'
import { fetchPhotoUrl } from '../api'

const cache = new Map<string, Promise<string | null>>()
const listeners = new Set<() => void>()

/** Call after a picture was set or removed so every Avatar on screen reloads it. */
export function photoChanged(facultyId: string) {
  for (const k of [...cache.keys()]) if (k.startsWith(`${facultyId}|`)) cache.delete(k)
  listeners.forEach(l => l())
}

export const initialsOf = (name?: string | null) => {
  const w = (name ?? '').replace(/^(dr|mr|mrs|ms|prof)\.?\s*/i, '').split(/[\s.]+/).filter(Boolean)
  return ((w[0]?.[0] ?? '') + (w.length > 1 ? w[w.length - 1][0] : '')).toUpperCase() || '?'
}

/**
 * A teacher's round picture, or the official WhatsApp default profile avatar placeholder when they have none.
 * `photoAt`: when the picture was last set (null = none, so nothing is fetched; undefined = unknown, try once).
 */
export default function Avatar({
  id,
  name,
  photoAt,
  size = 32,
  className = '',
}: {
  id?: string | null
  name?: string | null
  photoAt?: string | null
  size?: number
  className?: string
}) {
  const [src, setSrc] = useState<string | null>(null)
  const [imgError, setImgError] = useState(false)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    const l = () => setTick(t => t + 1)
    listeners.add(l)
    return () => {
      listeners.delete(l)
    }
  }, [])

  useEffect(() => {
    let live = true
    setImgError(false)
    if (!id || photoAt === null) {
      setSrc(null)
      return
    }
    const key = `${id}|${photoAt ?? ''}`
    if (!cache.has(key)) cache.set(key, fetchPhotoUrl(id).catch(() => null))
    cache
      .get(key)!
      .then(u => {
        if (live) setSrc(u)
      })
      .catch(() => {
        if (live) setSrc(null)
      })
    return () => {
      live = false
    }
  }, [id, photoAt, tick])

  const style = { width: size, height: size }
  const displayName = name || ''

  if (src && !imgError) {
    return (
      <img
        src={src}
        alt={displayName || 'Avatar'}
        style={style}
        onError={() => setImgError(true)}
        className={`rounded-full object-cover shrink-0 ring-1 ring-white/10 ${className}`}
      />
    )
  }

  // Exact WhatsApp default profile placeholder: dark slate circle (#132533) with light sky-blue silhouette (#40a7e3)
  const iconSize = Math.max(14, Math.round(size * 0.58))
  return (
    <div
      style={style}
      className={`rounded-full shrink-0 flex items-center justify-center bg-[#132533] ring-1 ring-white/10 select-none ${className}`}
      title={displayName || undefined}
    >
      <svg
        width={iconSize}
        height={iconSize}
        viewBox="0 0 24 24"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <circle cx="12" cy="7.5" r="4.2" fill="#40a7e3" />
        <path
          d="M4.5 19.5C4.5 15.634 7.634 12.5 11.5 12.5H12.5C16.366 12.5 19.5 15.634 19.5 19.5V20.5H4.5V19.5Z"
          fill="#40a7e3"
        />
      </svg>
    </div>
  )
}
