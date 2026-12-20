'use client'

import { useId, useRef, useState } from 'react'
import { useUser } from '../contexts/UserContext'
import { createClient } from '../utils/supabase/client'
import { finishSession, undoAudible, isToday, type Completion, type Session } from '../lib/programs/completion'

type Props = ({ session: Session; beforeSave?: () => Promise<void> } | { undo: Completion }) & { onSaved: () => void; disabled?: boolean }

export default function AudibleAction(props: Props) {
  const { user } = useUser()
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const undo = 'undo' in props
  if (undo && !isToday(props.undo.created_at)) return null

  async function save(form?: FormData) {
    if (!user || busy) return
    setBusy(true)
    setError(null)
    try {
      const db = createClient()
      if ('undo' in props) {
        await undoAudible(db, props.undo)
      } else if (form) {
        const minutes = form.get('minutes')
        await props.beforeSave?.()
        await finishSession(db, user.id, props.session, {
          audible: { note: String(form.get('note') ?? ''), minutes: minutes ? Number(minutes) : null },
        })
      }
      dialog.current?.close()
      props.onSaved()
    } catch (e) {
      console.error('[train-log] audible failed', e)
      setError(`Save failed. ${e instanceof Error ? e.message : 'Try again.'}`)
    } finally {
      setBusy(false)
    }
  }

  const failure = error && <p className="text-sm text-status-danger-ink" role="alert">{error}</p>
  return (
    <>
      <button type="button" disabled={busy || props.disabled || !user}
        onClick={() => undo ? void save() : dialog.current?.showModal()}
        className="pill-quiet min-h-12 px-4 text-sm font-semibold text-foreground">
        {undo ? (busy ? 'undoing…' : 'undo audible') : 'audible'}
      </button>
      {undo ? failure : (
        <dialog ref={dialog} aria-labelledby={titleId} onCancel={e => { if (busy) e.preventDefault() }}
          className="fixed inset-x-0 top-auto bottom-0 mx-auto w-full max-w-md rounded-t-3xl bg-card text-foreground p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] backdrop:bg-foreground/40">
          <form className="space-y-4" onSubmit={e => { e.preventDefault(); void save(new FormData(e.currentTarget)) }}>
            <div>
              <h2 id={titleId} className="font-display text-2xl">call an audible</h2>
              <p className="text-sm text-muted-foreground">Count today as done. You can undo it today.</p>
            </div>
            <label className="block text-sm">
              What did you do instead? (optional)
              <input name="note" maxLength={160} placeholder="45 min ruck" disabled={busy}
                className="mt-1 block min-h-12 w-full rounded-xl border border-border bg-surface-2 px-3 text-base" />
            </label>
            <label className="block text-sm">
              Minutes (optional)
              <input type="number" name="minutes" min={1} max={1440} step={1} inputMode="numeric" disabled={busy}
                className="mt-1 block min-h-12 w-full rounded-xl border border-border bg-surface-2 px-3 text-base" />
            </label>
            {failure}
            <div className="flex gap-3">
              <button type="button" disabled={busy} onClick={() => dialog.current?.close()}
                className="pill-quiet min-h-12 px-4 text-sm">cancel</button>
              <button type="submit" disabled={busy} className="pill-volt min-h-12 flex-1 text-sm font-semibold">
                {busy ? 'saving…' : 'confirm audible'}
              </button>
            </div>
          </form>
        </dialog>
      )}
    </>
  )
}
