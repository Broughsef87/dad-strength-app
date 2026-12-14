// Reading list (spec 7). A book-list source only ever adds to "maybe later";
// the path (now, next) changes only by the dad's own hand.

export type Shelf = 'mornings' | 'now' | 'next' | 'later'

export interface Book { title: string; author: string | null; shelf: Shelf; position: number | null }

const key = (b: { title: string; author: string | null }) =>
  `${b.title.toLowerCase().replace(/^(the|a|an)\s+/, '').replace(/[^a-z0-9]+/g, ' ').trim()}|${(b.author ?? '').toLowerCase().replace(/[^a-z]+/g, '')}`

/** New "maybe later" rows from a book list, skipping books already on any shelf. */
export function booksFromList(existing: Book[], list: { title: string; author: string | null }[]): Book[] {
  const have = new Set(existing.map(key))
  const out: Book[] = []
  for (const b of list) {
    const k = key(b)
    if (have.has(k)) continue
    have.add(k)
    out.push({ title: b.title, author: b.author, shelf: 'later', position: null })
  }
  return out
}
