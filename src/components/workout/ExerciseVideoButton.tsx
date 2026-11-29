'use client'
// "How to" on an exercise card. A curated video plays in a bottom sheet with
// YouTube's embed player; an exercise with no curated video opens a YouTube
// search for its name in a new tab.
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { PlayCircle } from 'lucide-react'
import BottomSheet from '../ui/BottomSheet'
import { videoFor } from '../../lib/exerciseVideos'

export default function ExerciseVideoButton({ name }: { name: string }) {
  const [open, setOpen] = useState(false)
  // The sheet is portalled to <body>: the card's mount animation leaves a
  // transform on an ancestor, which makes position:fixed card-relative, and the
  // card's overflow-hidden would clip the player (Codex r1).
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  const video = videoFor(name)
  const cls = 'p-2 text-muted-foreground hover:text-brand transition-colors'

  if (video.kind === 'search') {
    return (
      <a href={video.searchUrl} target="_blank" rel="noopener noreferrer"
        title={`Watch how: ${name}`} aria-label={`Watch how to do ${name} on YouTube`} className={cls}>
        <PlayCircle size={12} />
      </a>
    )
  }
  return (
    <>
      <button onClick={() => setOpen(true)} title={`Watch how: ${name}`}
        aria-label={`Watch how to do ${name}`} className={cls}>
        <PlayCircle size={12} />
      </button>
      {mounted && createPortal(<BottomSheet open={open} onClose={() => setOpen(false)} title={name.toLowerCase()}>
        <div className="relative w-full aspect-video bg-background overflow-hidden rounded-[12px]">
          {open && (
            <iframe src={video.embedUrl} title={`${name} demo`} className="absolute inset-0 w-full h-full"
              allow="accelerometer; encrypted-media; gyroscope; picture-in-picture" allowFullScreen
              referrerPolicy="strict-origin-when-cross-origin" />
          )}
        </div>
        <p className="eyebrow-mono mt-3">
          {video.source ? `${video.source.toUpperCase()} · ` : ''}
          <a href={video.watchUrl} target="_blank" rel="noopener noreferrer" className="underline">OPEN IN YOUTUBE</a>
        </p>
      </BottomSheet>, document.body)}
    </>
  )
}
