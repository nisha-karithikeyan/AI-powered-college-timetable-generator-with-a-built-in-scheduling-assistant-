import { useState } from 'react'
import { Download, X, Loader2 } from 'lucide-react'
import { api } from '../../api'

interface ChatImageViewerProps {
  src: string
  title: string
  onClose: () => void
}

export default function ChatImageViewer({ src, title, onClose }: ChatImageViewerProps) {
  const [downloading, setDownloading] = useState(false)

  const handleDownload = async () => {
    if (downloading) return
    setDownloading(true)
    try {
      await api.chat.downloadAttachment(src, title || 'photo.png')
    } catch {
      // Fallback to standard anchor download
      const a = document.createElement('a')
      a.href = src
      a.download = title || 'photo.png'
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
    } finally {
      setDownloading(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-md p-4 animate-fadeIn"
      onClick={onClose}
    >
      <div className="absolute top-4 right-4 flex items-center gap-2 z-10" onClick={e => e.stopPropagation()}>
        <button
          onClick={handleDownload}
          disabled={downloading}
          className="p-2.5 rounded-full bg-white/10 hover:bg-white/20 text-white transition active:scale-95 disabled:opacity-50"
          title="Download"
          aria-label="Download"
        >
          {downloading ? <Loader2 size={18} className="animate-spin" /> : <Download size={18} />}
        </button>
        <button
          onClick={onClose}
          className="p-2.5 rounded-full bg-white/10 hover:bg-white/20 text-white transition active:scale-95"
          title="Close"
          aria-label="Close"
        >
          <X size={18} />
        </button>
      </div>

      <div
        className="max-w-[92vw] max-h-[88vh] flex items-center justify-center overflow-hidden rounded-2xl shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <img
          src={src}
          alt={title}
          className="max-w-full max-h-[85vh] object-contain rounded-xl select-none"
        />
      </div>
    </div>
  )
}
