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
  const animated = overlay.kind === 'animated'
  const video = useVideoPlayback(editor, id)
  const playing = animated ? overlay.playing === true : video.playing
  const visible = width >= (animated ? 56 : 90)
  useEffect(() => {
    if (visible) return () => editor.setVideoOverlayHover(false)
  }, [editor, visible])
  if (!visible) return null

  const inset = width < 150 ? 3 : 7
  if (animated) {
    const label = overlay.label ?? 'GIF'
    return (
      <div
        className="video-controls video-controls-animated"
        data-testid="video-controls"
        role="group"
        aria-label={`${label} playback`}
        style={{ left: left + width / 2, top: top + height - inset }}
        onPointerEnter={() => editor.setVideoOverlayHover(true)}
        onPointerLeave={() => editor.setVideoOverlayHover(false)}
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => {
          e.stopPropagation()
          e.preventDefault()
        }}
      >
        <button
          type="button"
          className="video-controls-btn"
          data-testid="video-play-btn"
          aria-label={playing ? `Pause ${label}` : `Play ${label}`}
          onClick={() => editor.toggleVideoPlay(id)}
        >
          {playing ? <PauseIcon /> : <PlayIcon />}
        </button>
        <span className="video-time video-animated-tag">{label}</span>
      </div>
    )
  }

  const { muted, currentTime, duration: liveDuration } = video
  const duration = liveDuration || overlay.durationSec || 0
  const start = overlay.trimStartSec ?? 0
  const end = overlay.trimEndSec ?? duration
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
