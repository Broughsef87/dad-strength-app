// Comparing two habits by their words, in plain code (FOR-420). Used to ask
// "is this the one you already have?" and to match what he said does not work
// for him. It never decides alone that two habits are the same: he is asked.

const STOP = new Set(['the', 'and', 'for', 'with', 'your', 'from', 'that', 'this', 'into', 'not', 'any', 'all', 'one', 'then', 'his', 'her', 'its',
  'a', 'an', 'i', 'in', 'at', 'to', 'of', 'on', 'my', 'me', 'or', 'by', 'it', 'is', 'be', 'do', 'up', 'no'])
// How long and how often say nothing about what the habit is.
const TIME = /^(\d+|min|mins|minute|minutes|hour|hours|hr|hrs|day|days|daily|week|weekly|weeks|every|each|most|about|time|times)$/

const stem = (w: string): string => {
  const cut = w.replace(/(ing|ed|es|s|e)$/, '')
  return (cut.length >= 3 ? cut : w).replace(/(.)\1$/, '$1')
}

/** The words that say what a habit is: lower case, endings off, no filler, no lengths of time. */
export function habitWords(text: string): Set<string> {
  const all = text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []
  return new Set(all.filter(w => !STOP.has(w) && !TIME.test(w)).map(stem))
}

/**
 * Likely the same habit: at least two words shared, and most of the shorter
 * one's; or one word each and the same one ("walk 10 minutes", "walk 20 minutes").
 */
export function sounds(a: string, b: string): boolean {
  const x = habitWords(a), y = habitWords(b)
  let n = 0
  for (const w of x) if (y.has(w)) n++
  return (n === 1 && x.size === 1 && y.size === 1) || (n >= 2 && n / Math.min(x.size, y.size) >= 0.6)
}
