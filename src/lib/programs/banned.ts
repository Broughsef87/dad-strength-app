// Andrew's banned exercises. Never prescribed by any program, never offered
// by the swap or add sheets. One list: scripts/checks/banned-exercises.mjs
// sweeps every program and the offered library against it.
export const BANNED_EXERCISES: { name: string; re: RegExp; since: string }[] = [
  { name: 'floor press', re: /floor\s*press/i, since: '2026-11-29' },
  { name: 'Y-raise', re: /\by[\s-]*raise/i, since: '2026-11-29' },
  { name: 'band pull-apart', re: /pull[\s-]*apart/i, since: '2026-11-29' },
  // "No one does paused ohp"
  { name: 'paused overhead press', re: /\bpause[sd]?\b.*\b(overhead press|ohp)\b|\b(overhead press|ohp)\b.*\bpause/i, since: '2026-11-29' },
  // "we don't use bands and bullshit like that for actual exercises"
  { name: 'band exercises', re: /\bband(s|ed)?\b/i, since: '2026-11-29' },
]

export const isBannedExercise = (name: string): boolean => BANNED_EXERCISES.some((b) => b.re.test(name))
