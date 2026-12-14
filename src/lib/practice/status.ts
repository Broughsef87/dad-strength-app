// Who may move an item between statuses (spec 2.3, "Status transitions").
// The model and background jobs never set trying, kept or dropped; a merge is
// applied by code from a high-confidence judgment, and the dad can undo it.

import type { Actor, ReadState, Status } from './types'
import { isRead } from './types'

export interface TransitionResult {
  ok: boolean
  reason?: string
}

const no = (reason: string): TransitionResult => ({ ok: false, reason })
const yes: TransitionResult = { ok: true }

export function canTransition(from: Status, to: Status, actor: Actor, readState: ReadState = 'full'): TransitionResult {
  if (from === to) return no('no change')
  if (actor === 'model') return no('the model only proposes; code or the dad applies')

  if (to === 'merged') {
    if (!isRead(readState)) return no('an unread source is never merged')
    if (from !== 'inbox') return no('only an inbox item can be merged')
    return actor === 'system' || actor === 'dad' ? yes : no('only the system or the dad merges')
  }
  if (from === 'merged') {
    // Undo a merge: back to the inbox, the dad's call only.
    return to === 'inbox' && actor === 'dad' ? yes : no('only the dad can undo a merge, back to inbox')
  }
  if (actor === 'system') return no('the system only files and merges')

  switch (`${from}->${to}`) {
    case 'inbox->trying':
      if (!isRead(readState)) return no('an unread source has no practice to try')
      return yes // dad starts it, or accepts a promotion at the review
    case 'trying->kept':
    case 'trying->dropped':
    case 'inbox->dropped':
      return yes
    case 'trying->inbox':
      // A habit demoted out of the stack is parked, not lost (spec 5.1).
      return yes
    case 'dropped->inbox':
      return actor === 'dad' ? yes : no('only the dad restores a dropped item')
    case 'kept->dropped':
    case 'kept->inbox':
      return yes
    default:
      return no(`${from} cannot move to ${to}`)
  }
}

/** Has a trying habit run long enough for the review to judge it? */
export function trialComplete(startedTryingAt: string, now: Date, trialDays: number): boolean {
  return now.getTime() - new Date(startedTryingAt).getTime() >= trialDays * 86_400_000
}
