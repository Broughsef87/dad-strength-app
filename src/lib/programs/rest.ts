// How long to rest after a set (FOR-559). A paired accessory that carries
// `restSeconds` rests once a ROUND: the clock waits until every partner has
// logged the same set, in whichever order they are done. Everything else rests
// the default after every set.
import type { DayPlan, LiftPrescription } from './types'

export const REST_SECONDS = 120

/** Seconds to rest, or 0 when the round's other exercise is still to do. */
export function restAfterSet(
  items: DayPlan['items'], item: LiftPrescription, setNumber: number,
  isDone: (partner: LiftPrescription, setNumber: number) => boolean,
): number {
  if (item.restSeconds == null || item.superset == null) return REST_SECONDS
  const partners = items.filter((i): i is LiftPrescription =>
    i.kind === 'lift' && i.superset === item.superset && i.slot !== item.slot)
  // Its partner was hidden for the day: a lone card rests like any other.
  if (!partners.length) return REST_SECONDS
  return partners.every((p) => p.sets < setNumber || isDone(p, setNumber)) ? item.restSeconds : 0
}
