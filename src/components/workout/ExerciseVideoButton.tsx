'use client'
// "How to" on an exercise card. A curated video plays in a bottom sheet with
// YouTube's embed player; an exercise with no curated video opens a YouTube
// search for its name in a new tab.
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { PlayCircle, X } from 'lucide-react'
import BottomSheet from '../ui/BottomSheet'
import { videoFor } from '../../lib/exerciseVideos'

export default function ExerciseVideoButton({ name }: { name: string }) {
  const [open, setOpen] = useState(false)
  // The sheet is portalled to <body>: the card's mount animation leaves a
  // transform on an ancestor, which makes position:fixed card-relative, and the
  // card's overflow-hidden would clip the player (Codex r1).
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  // Focus goes back to the play button when the sheet closes.
  const trigger = useRef<HTMLButtonElement>(null)
  const close = () => { setOpen(false); trigger.current?.focus() }
  const video = videoFor(name)
  const cls = 'pill-quiet inline-flex items-center gap-1.5 min-h-[44px] px-4 text-sm lowercase'

  if (video.kind === 'search') {
    return (
      <a href={video.searchUrl} target="_blank" rel="noopener noreferrer"
        title={`Watch how: ${name}`} aria-label={`Watch how to do ${name} on YouTube`} className={cls}>
        <PlayCircle size={14} aria-hidden="true" /> watch
      </a>
    )
  }
  return (
    <>
      <button ref={trigger} onClick={() => setOpen(true)} title={`Watch how: ${name}`}
        aria-label={`Watch how to do ${name}`} className={cls}>
        <PlayCircle size={14} aria-hidden="true" /> watch
      </button>
      {mounted && createPortal(<BottomSheet open={open} onClose={close} title={name.toLowerCase()}>
        <div className="relative w-full aspect-video bg-background overflow-hidden rounded-[12px]">
          {open && (
            <iframe src={video.embedUrl} title={`${name} demo`} className="absolute inset-0 w-full h-full"
              allow="accelerometer; encrypted-media; gyroscope; picture-in-picture" allowFullScreen
              referrerPolicy="strict-origin-when-cross-origin" />
          )}
        </div>
        <div className="flex items-center justify-between gap-3 mt-3">
          <p className="eyebrow-mono">
            {video.source ? `${video.source.toLowerCase()} · ` : ''}
            <a href={video.watchUrl} target="_blank" rel="noopener noreferrer" className="underline">open in youtube</a>
          </p>
          <button onClick={close} autoFocus aria-label="Close video"
            className="p-2 text-muted-foreground hover:text-brand transition-colors">
            <X size={16} />
          </button>
        </div>
      </BottomSheet>, document.body)}
    </>
  )
}
