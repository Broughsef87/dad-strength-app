// Checks every piece of model text must pass before a dad sees it (spec 8.12).
// Code, not the model: a failed check means regenerate once, then fall back.

export const BANNED_JARGON = ['leverage', 'unlock', 'game-changer', 'game changer', '10x', 'hack', 'synergy'] as const

const EMOJI = /\p{Extended_Pictographic}/u

export function textProblems(text: string): string[] {
  const out: string[] = []
  const lower = text.toLowerCase()
  for (const w of BANNED_JARGON) if (new RegExp(`\\b${w.replace(/[-]/g, '[- ]')}\\w*`, 'i').test(lower)) out.push(`jargon: ${w}`)
  if (EMOJI.test(text)) out.push('emoji')
  return out
}

export function ideasProblems(ideas: string[], maxIdeas: number, read: boolean): string[] {
  const out: string[] = []
  if (!read && ideas.length) out.push('ideas from a source that was not read')
  if (read && ideas.length === 0) out.push('no ideas')
  if (ideas.length > maxIdeas) out.push(`${ideas.length} ideas, the most is ${maxIdeas}`)
  for (const i of ideas) out.push(...textProblems(i))
  return out
}
