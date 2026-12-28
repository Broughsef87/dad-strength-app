'use client'

// Put the month tracker's lines in any order (FOR-544). Drag a line by its
// grip, or move it one place with the arrows. Nothing is saved until he says so.

import { useState } from 'react'
import { MotionConfig, Reorder, useDragControls } from 'framer-motion'
import { ChevronDown, ChevronUp, GripVertical } from 'lucide-react'
import type { MonthRow } from '../lib/month'
import { SWIPE } from './MonthGrid'

const BTN = 'h-full w-11 shrink-0 flex items-center justify-center text-foreground aria-disabled:text-muted-foreground aria-disabled:saturate-[.15]'

function Line({ row, at, of, locked, onMove }: { row: MonthRow; at: number; of: number; /** An order is saving, so no line moves. */ locked: boolean; onMove: (by: 1 | -1) => void }) {
  const drag = useDragControls()
  const move = (by: 1 | -1) => (e: React.MouseEvent<HTMLButtonElement>) => {
    const btn = e.currentTarget
    if (locked || at + by < 0 || at + by >= of) return
    onMove(by)
    // The line moves in the page, which can drop focus from its own button.
    requestAnimationFrame(() => btn.focus())
  }
  return (
    <Reorder.Item as="li" value={row.key} dragListener={false} dragControls={drag} data-order={row.key} className="relative flex h-11 items-stretch py-px bg-surface-3 select-none">
      <span className={`flex flex-1 min-w-0 items-center px-2 text-[13px] leading-4 font-medium ${SWIPE[row.slot]}`}>
        <span className="line-clamp-2 break-words">{row.label}</span>
      </span>
      <button type="button" className={BTN} aria-label={`move ${row.label} up`} aria-disabled={locked || at === 0} onClick={move(-1)}><ChevronUp size={16} aria-hidden /></button>
      <button type="button" className={BTN} aria-label={`move ${row.label} down`} aria-disabled={locked || at === of - 1} onClick={move(1)}><ChevronDown size={16} aria-hidden /></button>
      <span aria-hidden data-grip onPointerDown={e => { e.preventDefault(); if (!locked) drag.start(e) }} className="h-full w-11 shrink-0 flex items-center justify-center text-muted-foreground cursor-grab touch-none active:cursor-grabbing"><GripVertical size={16} /></span>
    </Reorder.Item>
  )
}

export default function MonthOrder({ rows, onSave, onCancel }: {
  rows: MonthRow[]
  /** false when it did not save. */
  onSave: (keys: string[]) => Promise<boolean>
  onCancel: () => void
}) {
  const [keys, setKeys] = useState(() => rows.map(r => r.key))
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const [said, setSaid] = useState('')
  const byKey = new Map(rows.map(r => [r.key, r]))

  const move = (key: string, by: 1 | -1) => {
    const i = keys.indexOf(key), next = [...keys]
    next.splice(i, 1)
    next.splice(i + by, 0, key)
    setKeys(next)
    setSaid(`${byKey.get(key)?.label}, line ${i + by + 1} of ${keys.length}`)
  }
  const save = async () => {
    setSaving(true)
    setFailed(false)
    if (!await onSave(keys)) { setFailed(true); setSaving(false) }
  }

  return (
    <div data-check="month-order">
      <MotionConfig reducedMotion="user">
        <Reorder.Group as="ul" axis="y" values={keys} onReorder={next => { if (!saving) setKeys(next) }} aria-label="order of the lines">
          {keys.map((k, i) => {
            const row = byKey.get(k)
            return row && <Line key={k} row={row} at={i} of={keys.length} locked={saving} onMove={by => move(k, by)} />
          })}
        </Reorder.Group>
      </MotionConfig>
      <p role="status" className="sr-only">{said}</p>
      {failed && <p role="alert" className="text-xs mt-3 text-status-danger-ink">That order did not save. Try again.</p>}
      <div className="flex gap-2 mt-4">
        <button type="button" disabled={saving} onClick={() => void save()} className="pill-volt flex-1 min-h-12 text-sm disabled:saturate-[.15]">{saving ? 'saving…' : 'save this order'}</button>
        <button type="button" disabled={saving} onClick={onCancel} className="pill-quiet px-4 min-h-12 text-sm">cancel</button>
      </div>
    </div>
  )
}
