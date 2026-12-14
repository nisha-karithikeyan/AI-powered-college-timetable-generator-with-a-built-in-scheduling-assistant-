import { memo } from 'react'

/**
 * WhatsApp Dark Doodle Wallpaper
 * Renders the authentic dark background (#0b141a) with crisp vector outline doodles
 * (speech bubbles, coffee mugs, notes, graduation caps, stars, clocks, etc.)
 */
export const WhatsAppDoodleBg = memo(function WhatsAppDoodleBg() {
  return (
    <div
      className="absolute inset-0 pointer-events-none z-0 overflow-hidden bg-[#0b141a]"
      aria-hidden="true"
    >
      <svg
        className="w-full h-full opacity-65"
        xmlns="http://www.w3.org/2000/svg"
        width="100%"
        height="100%"
      >
        <defs>
          <pattern
            id="wa-doodle-pattern"
            x="0"
            y="0"
            width="320"
            height="320"
            patternUnits="userSpaceOnUse"
          >
            {/* Coffee mug */}
            <path
              d="M30 40 h16 a4 4 0 0 1 4 4 v10 a10 10 0 0 1 -10 10 h-4 a10 10 0 0 1 -10 -10 v-10 a4 4 0 0 1 4 -4 z M50 44 h5 a4 4 0 0 1 4 4 v4 a4 4 0 0 1 -4 4 h-5"
              fill="none"
              stroke="rgba(255,255,255,0.09)"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {/* Coffee steam */}
            <path
              d="M35 32 q 2 -4 0 -7 M42 32 q 2 -4 0 -7"
              fill="none"
              stroke="rgba(255,255,255,0.07)"
              strokeWidth="1.2"
              strokeLinecap="round"
            />

            {/* Speech bubble */}
            <path
              d="M110 35 h24 a6 6 0 0 1 6 6 v12 a6 6 0 0 1 -6 6 h-14 l-6 5 v-5 h-4 a6 6 0 0 1 -6 -6 v-12 a6 6 0 0 1 6 -6 z"
              fill="none"
              stroke="rgba(255,255,255,0.09)"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <circle cx="118" cy="47" r="1.5" fill="rgba(255,255,255,0.08)" />
            <circle cx="123" cy="47" r="1.5" fill="rgba(255,255,255,0.08)" />
            <circle cx="128" cy="47" r="1.5" fill="rgba(255,255,255,0.08)" />

            {/* Star */}
            <polygon
              points="200,28 203,37 212,37 205,42 208,51 200,46 192,51 195,42 188,37 197,37"
              fill="none"
              stroke="rgba(255,255,255,0.08)"
              strokeWidth="1.3"
              strokeLinejoin="round"
            />

            {/* Clock */}
            <circle
              cx="275"
              cy="45"
              r="14"
              fill="none"
              stroke="rgba(255,255,255,0.09)"
              strokeWidth="1.4"
            />
            <path
              d="M275 37 v8 h6"
              fill="none"
              stroke="rgba(255,255,255,0.09)"
              strokeWidth="1.4"
              strokeLinecap="round"
            />

            {/* Graduation Cap */}
            <path
              d="M35 125 l22 -10 l22 10 l-22 10 z M42 130 v10 c0 6 15 6 15 0 v-10 M79 126 v14"
              fill="none"
              stroke="rgba(255,255,255,0.09)"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {/* Note / Document */}
            <path
              d="M125 105 h18 l8 8 v24 a4 4 0 0 1 -4 4 h-22 a4 4 0 0 1 -4 -4 v-28 a4 4 0 0 1 4 -4 z M143 105 v8 h8"
              fill="none"
              stroke="rgba(255,255,255,0.09)"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <line x1="129" y1="122" x2="143" y2="122" stroke="rgba(255,255,255,0.07)" strokeWidth="1.2" />
            <line x1="129" y1="128" x2="141" y2="128" stroke="rgba(255,255,255,0.07)" strokeWidth="1.2" />

            {/* Heart */}
            <path
              d="M205 118 c-3 -8 -13 -6 -13 2 c0 8 13 14 13 14 s13 -6 13 -14 c0 -8 -10 -10 -13 -2 z"
              fill="none"
              stroke="rgba(255,255,255,0.09)"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {/* Sparkle */}
            <path
              d="M275 110 v14 M268 117 h14 M270 112 l10 10 M270 122 l10 -10"
              fill="none"
              stroke="rgba(255,255,255,0.08)"
              strokeWidth="1.2"
              strokeLinecap="round"
            />

            {/* Calendar */}
            <rect
              x="25"
              y="185"
              width="26"
              height="24"
              rx="4"
              fill="none"
              stroke="rgba(255,255,255,0.09)"
              strokeWidth="1.4"
            />
            <line x1="25" y1="193" x2="51" y2="193" stroke="rgba(255,255,255,0.09)" strokeWidth="1.2" />
            <line x1="31" y1="181" x2="31" y2="186" stroke="rgba(255,255,255,0.09)" strokeWidth="1.4" strokeLinecap="round" />
            <line x1="45" y1="181" x2="45" y2="186" stroke="rgba(255,255,255,0.09)" strokeWidth="1.4" strokeLinecap="round" />
            <circle cx="34" cy="201" r="1.5" fill="rgba(255,255,255,0.08)" />
            <circle cx="42" cy="201" r="1.5" fill="rgba(255,255,255,0.08)" />

            {/* Music Note */}
            <path
              d="M120 205 v-18 l14 -4 v18 M120 197 l14 -4 M113 205 a4 4 0 1 0 7 0 v-1 M127 201 a4 4 0 1 0 7 0 v-1"
              fill="none"
              stroke="rgba(255,255,255,0.09)"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {/* Lightbulb */}
            <path
              d="M195 185 a9 9 0 0 1 14 8 c0 4 -3 6 -3 9 h-8 c0 -3 -3 -5 -3 -9 z M199 205 h6 M200 208 h4"
              fill="none"
              stroke="rgba(255,255,255,0.09)"
              strokeWidth="1.3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {/* Paperclip */}
            <path
              d="M270 200 l-10 10 a7 7 0 0 0 10 10 l12 -12 a5 5 0 0 0 -7 -7 l-11 11 a3 3 0 0 0 4 4 l9 -9"
              fill="none"
              stroke="rgba(255,255,255,0.09)"
              strokeWidth="1.4"
              strokeLinecap="round"
            />

            {/* Headphones */}
            <path
              d="M30 270 a18 18 0 0 1 36 0 v8 a4 4 0 0 1 -4 4 h-2 a4 4 0 0 1 -4 -4 v-6 a4 4 0 0 1 4 -4 M56 268 a4 4 0 0 1 4 4 v6 a4 4 0 0 1 -4 4 h-2 a4 4 0 0 1 -4 -4 v-8"
              fill="none"
              stroke="rgba(255,255,255,0.09)"
              strokeWidth="1.4"
              strokeLinecap="round"
            />

            {/* Checkmark in circle */}
            <circle
              cx="125"
              cy="275"
              r="13"
              fill="none"
              stroke="rgba(255,255,255,0.09)"
              strokeWidth="1.4"
            />
            <path
              d="M119 275 l4 4 l8 -8"
              fill="none"
              stroke="rgba(255,255,255,0.09)"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {/* Book */}
            <path
              d="M190 270 q 8 -3 16 0 v16 q -8 -3 -16 0 z M206 270 q 8 -3 16 0 v16 q -8 -3 -16 0 z"
              fill="none"
              stroke="rgba(255,255,255,0.09)"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {/* Camera */}
            <path
              d="M260 272 h5 l3 -4 h10 l3 4 h5 a4 4 0 0 1 4 4 v14 a4 4 0 0 1 -4 4 h-26 a4 4 0 0 1 -4 -4 v-14 a4 4 0 0 1 4 -4 z"
              fill="none"
              stroke="rgba(255,255,255,0.09)"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <circle cx="273" cy="281" r="5" fill="none" stroke="rgba(255,255,255,0.09)" strokeWidth="1.2" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#wa-doodle-pattern)" />
      </svg>
    </div>
  )
})
