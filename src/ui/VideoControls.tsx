import { useCallback, useEffect, useSyncExternalStore } from 'react'
import type { Editor, VideoOverlayBox } from '../editor/Editor.ts'
import { formatDuration } from '../editor/videoMedia.ts'
import { MutedIcon, PauseIcon, PlayIcon, VolumeIcon } from './icons.tsx'
import './videoControls.css'

/** Playback ticks are local to the player and inspector, independent of board edits. */
export function useVideoPlayback(editor: Editor, id: string) {
  const subscribe = useCallback((notify: () => void) => editor.subscribeVideoPlayback(notify), [editor])
  return useSyncExternalStore(subscribe, () => editor.videoPlayback(id))
}

export function VideoControls({ editor, overlay }: { editor: Editor; overlay: VideoOverlayBox }) {
  const { id, left, top, width, height } = overlay
  const { playing, muted, currentTime, duration: liveDuration } = useVideoPlayback(editor, id)
  const visible = width >= 90
  useEffect(() => {
    if (visible) return () => editor.setVideoOverlayHover(false)
  }, [editor, visible])
  if (!visible) return null

  const duration = liveDuration || overlay.durationSec || 0
  const start = overlay.trimStartSec ?? 0
  const end = overlay.trimEndSec ?? duration
  const inset = width < 150 ? 3 : 7
  const time = formatDuration(currentTime)
  return (
    <div
      className="video-controls"
      data-testid="video-controls"
      role="group"
      aria-label="Video playback"
      style={{ left: left + width / 2, top: top + height - inset, width: width - 2 * inset }}
      onPointerEnter={() => editor.setVideoOverlayHover(true)}
      onPointerLeave={() => editor.setVideoOverlayHover(false)}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => {
        e.stopPropagation()
        // Keep the native range drag. Buttons and the surrounding bar never take focus on press.
        if (!(e.target instanceof HTMLInputElement)) e.preventDefault()
      }}
    >
      <button
        type="button"
        className="video-controls-btn"
        data-testid="video-play-btn"
        aria-label={playing ? 'Pause video' : 'Play video'}
        onClick={() => editor.toggleVideoPlay(id)}
      >
        {playing ? <PauseIcon /> : <PlayIcon />}
      </button>
      <input
        type="range"
        className="video-scrub"
        data-testid="video-scrub"
        aria-label="Seek video"
        aria-valuetext={time}
        min={start}
        max={end}
        step={0.05}
        disabled={end <= start}
        value={currentTime}
        onChange={(e) => editor.seekVideo(id, Number(e.currentTarget.value))}
        onPointerUp={(e) => e.currentTarget.blur()}
      />
      <span className="video-time" data-testid="video-time">
        {time}{duration > 0 && ` / ${formatDuration(duration)}`}
      </span>
      <button
        type="button"
        className="video-controls-btn"
        data-testid="video-mute-btn"
        aria-label={muted ? 'Unmute video' : 'Mute video'}
        onClick={() => editor.toggleVideoMute(id)}
      >
        {muted ? <MutedIcon /> : <VolumeIcon />}
      </button>
    </div>
  )
}
