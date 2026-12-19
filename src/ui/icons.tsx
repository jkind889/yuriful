import type { ReactNode } from 'react'

function Svg({ children, size = 18 }: { children: ReactNode; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  )
}

export const StashIcon = () => (
  <Svg size={16}>
    <rect x="3" y="3" width="7" height="7" rx="1.5" />
    <rect x="14" y="3" width="7" height="7" rx="1.5" />
    <rect x="3" y="14" width="7" height="7" rx="1.5" />
    <rect x="14" y="14" width="7" height="7" rx="1.5" />
  </Svg>
)
export const InboxTrayIcon = () => (
  <Svg size={16}>
    <path d="M2.5 13 6 5h12l3.5 8v5a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 18z" />
    <path d="M2.5 13H8l1.5 3h5l1.5-3h5.5" />
  </Svg>
)
export const SelectIcon = () => (
  <Svg>
    <path d="M5 3.5l13 6.2-5.6 1.7-1.9 5.8L5 3.5z" />
  </Svg>
)
export const HandIcon = () => (
  <Svg>
    <path d="M8 12V6.5a1.5 1.5 0 013 0V11m0-5.5v-1a1.5 1.5 0 013 0V11m0-4.5a1.5 1.5 0 013 0V14a6 6 0 01-6 6h-.5a5.5 5.5 0 01-4.4-2.2L4.2 14.6a1.5 1.5 0 012.3-1.9L8 14" />
  </Svg>
)
export const ImageIcon = () => (
  <Svg>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
    <circle cx="9" cy="10" r="1.6" />
    <path d="M4 17.5l5-4.5 3.5 3 3-2.5 4.5 4" />
  </Svg>
)
export const VideoIcon = () => (
  <Svg>
    <rect x="2.5" y="5.5" width="13" height="13" rx="2.5" />
    <path d="m15.5 10 6-3.5v11l-6-3.5" />
  </Svg>
)
export const PlayIcon = () => (
  <Svg>
    <path d="M6.5 4.5v15L19 12z" fill="currentColor" />
  </Svg>
)
export const PauseIcon = () => (
  <Svg>
    <path d="M7 5h3v14H7zm7 0h3v14h-3z" fill="currentColor" />
  </Svg>
)
const speaker = <path d="M3 9h4l5-4v14l-5-4H3z" />
export const VolumeIcon = () => (
  <Svg>
    {speaker}
    <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9.2 9.2 0 0 1 0 13" />
  </Svg>
)
export const MutedIcon = () => (
  <Svg>
    {speaker}
    <path d="m16 9.5 5 5m0-5-5 5" />
  </Svg>
)
export const LoopIcon = () => (
  <Svg>
    <path d="M3 12v-1a5 5 0 0 1 5-5h12m-3-3 3 3-3 3M21 12v1a5 5 0 0 1-5 5H4m3 3-3-3 3-3" />
  </Svg>
)
export const PosterIcon = () => (
  <Svg>
    <path d="M3 9V4h5m8 0h5v5m0 6v5h-5m-8 0H3v-5" />
    <circle cx="12" cy="12" r="4" />
  </Svg>
)
export const TextIcon = () => (
  <Svg>
    <path d="M5 6.5V5h14v1.5M12 5v14M9.5 19h5" />
  </Svg>
)
export const FrameIcon = () => (
  <Svg>
    <path d="M7 3v18M17 3v18M3 7h18M3 17h18" />
  </Svg>
)
export const WireIcon = () => (
  <Svg>
    <circle cx="5.5" cy="6.5" r="2" />
    <circle cx="18.5" cy="17.5" r="2" />
    <path d="M7.5 6.5c5 0 4 11 9 11" />
  </Svg>
)
export const SelectContentsIcon = () => (
  <Svg>
    <rect x="4" y="4" width="16" height="16" rx="2" strokeDasharray="3 3" />
    <rect x="8.5" y="8.5" width="7" height="7" rx="1" />
  </Svg>
)
export const UndoIcon = () => (
  <Svg>
    <path d="M9 7L4.5 11.5 9 16M5 11.5h9a5.5 5.5 0 010 11" transform="translate(0 -3)" />
  </Svg>
)
export const RedoIcon = () => (
  <Svg>
    <path d="M15 7l4.5 4.5L15 16M19 11.5h-9a5.5 5.5 0 000 11" transform="translate(0 -3)" />
  </Svg>
)
export const PlusIcon = () => (
  <Svg>
    <path d="M12 5v14M5 12h14" />
  </Svg>
)
export const MinusIcon = () => (
  <Svg>
    <path d="M5 12h14" />
  </Svg>
)
export const FitIcon = () => (
  <Svg>
    <path d="M4 9V5.5A1.5 1.5 0 015.5 4H9M15 4h3.5A1.5 1.5 0 0120 5.5V9M20 15v3.5a1.5 1.5 0 01-1.5 1.5H15M9 20H5.5A1.5 1.5 0 014 18.5V15" />
  </Svg>
)
export const TrashIcon = () => (
  <Svg>
    <path d="M4.5 7h15M10 7V4.5h4V7M6.5 7l.8 12a1.5 1.5 0 001.5 1.4h6.4a1.5 1.5 0 001.5-1.4l.8-12M10 11v6M14 11v6" />
  </Svg>
)
export const ToFrontIcon = () => (
  <Svg>
    <rect x="9" y="9" width="10" height="10" rx="2" />
    <path d="M5 15V6.5A1.5 1.5 0 016.5 5H15" />
    <path d="M4 4h7" />
  </Svg>
)
export const ForwardIcon = () => (
  <Svg>
    <rect x="9" y="9" width="10" height="10" rx="2" />
    <path d="M5 15V6.5A1.5 1.5 0 016.5 5H15" />
  </Svg>
)
export const BackwardIcon = () => (
  <Svg>
    <rect x="5" y="5" width="10" height="10" rx="2" />
    <path d="M19 9v8.5a1.5 1.5 0 01-1.5 1.5H9" />
  </Svg>
)
export const ToBackIcon = () => (
  <Svg>
    <rect x="5" y="5" width="10" height="10" rx="2" />
    <path d="M19 9v8.5a1.5 1.5 0 01-1.5 1.5H9" />
    <path d="M13 20h7" />
  </Svg>
)
export const ChevronIcon = () => (
  <Svg>
    <path d="M7 10l5 5 5-5" />
  </Svg>
)

export const BoldIcon = () => (
  <Svg>
    <path d="M7.5 5h5.25a3.25 3.25 0 010 6.5H7.5zM7.5 11.5h6a3.5 3.5 0 010 7h-6z" strokeWidth="2.4" />
  </Svg>
)
export const ItalicIcon = () => (
  <Svg>
    <path d="M10.5 5H17M7 19h6.5M14 5l-4 14" />
  </Svg>
)
export const UnderlineIcon = () => (
  <Svg>
    <path d="M7.5 4.5v6.5a4.5 4.5 0 009 0V4.5M6 20h12" />
  </Svg>
)
export const StrikeIcon = () => (
  <Svg>
    <path d="M16.5 7.2A4.2 3.2 0 0012 5c-2.5 0-4.3 1.3-4.3 3.1 0 1.2.8 2.1 2.4 2.7M8 16.7c.9 1.4 2.4 2.3 4.4 2.3 2.6 0 4.4-1.4 4.4-3.3 0-.9-.4-1.7-1.2-2.3M4.5 12h15" />
  </Svg>
)
export const AlignLeftIcon = () => (
  <Svg>
    <path d="M4.5 6.5h15M4.5 10.5h9.5M4.5 14.5h15M4.5 18.5h9.5" />
  </Svg>
)
export const AlignCenterIcon = () => (
  <Svg>
    <path d="M4.5 6.5h15M7.25 10.5h9.5M4.5 14.5h15M7.25 18.5h9.5" />
  </Svg>
)
export const AlignRightIcon = () => (
  <Svg>
    <path d="M4.5 6.5h15M10 10.5h9.5M4.5 14.5h15M10 18.5h9.5" />
  </Svg>
)
export const CloseIcon = () => (
  <Svg>
    <path d="M6 6l12 12M18 6L6 18" />
  </Svg>
)
export const LockIcon = () => (
  <Svg>
    <rect x="5.5" y="10.5" width="13" height="9.5" rx="2" />
    <path d="M8.5 10.5V7.5a3.5 3.5 0 017 0v3" />
  </Svg>
)
export const UnlockIcon = () => (
  <Svg>
    <rect x="5.5" y="10.5" width="13" height="9.5" rx="2" />
    <path d="M8.5 10.5V7.5a3.5 3.5 0 016.8-1.2" />
  </Svg>
)
export const InlineCodeIcon = () => (
  <Svg>
    <path d="M9 7.5L4.5 12 9 16.5M15 7.5l4.5 4.5-4.5 4.5" />
  </Svg>
)
export const BulletListIcon = () => (
  <Svg>
    <circle cx="5.5" cy="7" r="1.1" fill="currentColor" stroke="none" />
    <circle cx="5.5" cy="12" r="1.1" fill="currentColor" stroke="none" />
    <circle cx="5.5" cy="17" r="1.1" fill="currentColor" stroke="none" />
    <path d="M9.5 7h10M9.5 12h10M9.5 17h10" />
  </Svg>
)
export const NumberedListIcon = () => (
  <Svg>
    <path d="M4.6 5.4l1.1-.6v4.4M4.4 11.6c.2-.6.7-.9 1.3-.9.7 0 1.2.4 1.2 1 0 .9-1.6 1.6-2.5 2.6h2.6M4.5 16.4c.3-.3.7-.5 1.2-.5.6 0 1.1.3 1.1.9s-.5.9-1.1.9c.7 0 1.2.4 1.2 1s-.6 1-1.3 1c-.5 0-.9-.2-1.2-.5" strokeWidth="1.3" />
    <path d="M10 7h9.5M10 12h9.5M10 17h9.5" />
  </Svg>
)
export const ChecklistIcon = () => (
  <Svg>
    <rect x="3.75" y="4.75" width="5" height="5" rx="1.2" />
    <path d="M4.9 7.3l1.1 1.1 1.8-2.1" strokeWidth="1.4" />
    <rect x="3.75" y="14.25" width="5" height="5" rx="1.2" />
    <path d="M11.5 7.25h8M11.5 16.75h8" />
  </Svg>
)
export const QuoteIcon = () => (
  <Svg>
    <path d="M5.5 5v14" strokeWidth="2.2" />
    <path d="M10 8h9M10 12h9M10 16h6" />
  </Svg>
)
export const CodeBlockIcon = () => (
  <Svg>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
    <path d="M10 9.5L7.5 12l2.5 2.5M14 9.5l2.5 2.5-2.5 2.5" />
  </Svg>
)
export const DividerIcon = () => (
  <Svg>
    <path d="M4 12h16" />
    <path d="M7 6.5h10M7 17.5h10" strokeOpacity="0.45" />
  </Svg>
)
export const NoteIcon = () => (
  <Svg>
    <path d="M7 3.5h7l4 4V20.5H7z" />
    <path d="M14 3.5v4h4M10 12h5M10 15.5h5" />
  </Svg>
)
