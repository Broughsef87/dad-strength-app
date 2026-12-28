// Uploaded files (FOR-417; spec 2.1). A PDF is read by code. A screenshot is
// read by the model, which only copies out the text it can see; the ideas come
// from the distill step, the same as for every other source. Server only.
import type { ImageTextSchema } from '../prompts'
import type { z } from 'zod'
import { unreadable, type ReadResult } from './parse'

/** Under Vercel's 4.5 MB request limit, with room for the form around it. */
export const FILE_MAX_BYTES = 4 * 1024 * 1024

export interface UploadedFile { kind: 'pdf' | 'image'; mediaType: string; name: string; bytes: Uint8Array }

/** What a file is, from its first bytes: a name or a declared type can say anything. */
export function sniffFile(bytes: Uint8Array): Pick<UploadedFile, 'kind' | 'mediaType'> | null {
  const at = (i: number, s: string) => [...s].every((c, n) => bytes[i + n] === c.charCodeAt(0))
  if (at(0, '%PDF-')) return { kind: 'pdf', mediaType: 'application/pdf' }
  if (bytes[0] === 0x89 && at(1, 'PNG')) return { kind: 'image', mediaType: 'image/png' }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { kind: 'image', mediaType: 'image/jpeg' }
  if (at(0, 'GIF8')) return { kind: 'image', mediaType: 'image/gif' }
  if (at(0, 'RIFF') && at(8, 'WEBP')) return { kind: 'image', mediaType: 'image/webp' }
  return null
}

// Chinese, Japanese and Thai put no spaces between words, so there each letter counts.
const UNSPACED = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}'
const WORD = new RegExp(`[${UNSPACED}]|[^\\s${UNSPACED}]+`, 'gu')
const words = (s: string): number => (s.match(WORD) ?? []).length
/** Fewer words than this on a page is a scanner's stamp or a page number, not something to read. */
const PAGE_MIN = 6
const line = (s: unknown): string | null => (typeof s === 'string' && s.trim() ? s.trim().replace(/\s+/g, ' ').slice(0, 200) : null)

export async function readPdf(bytes: Uint8Array, name: string): Promise<ReadResult> {
  const title = line(name.replace(/\.pdf$/i, ''))
  // Loaded here so the routes that never see a PDF do not carry the parser.
  const { extractText, getDocumentProxy, getMeta } = await import('unpdf')
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>> | null = null
  try {
    // The parser takes over the bytes it is given, so it gets a copy.
    pdf = await getDocumentProxy(bytes.slice())
    const { text: pages, totalPages } = await extractText(pdf, { mergePages: false })
    const text = pages.join('\n\n'), empty = pages.filter(p => !words(p)).length
    const info = (await getMeta(pdf).catch(() => null))?.info
    const named = line(info?.Title) ?? title
    if (words(text) < 30 && !pages.some(p => words(p) >= PAGE_MIN)) return unreadable('This PDF is pictures of pages, so there was no text to read. Add a screenshot of the part you want, or paste the text.', named)
    return {
      readState: empty ? 'partial' : 'full', title: named, creator: line(info?.Author), publishedAt: null, text: text.trim(),
      note: empty ? `I read ${totalPages - empty} of ${totalPages} pages. The rest had no text I could read. Add a screenshot of any you want.` : `I read the PDF, ${totalPages} ${totalPages === 1 ? 'page' : 'pages'}.`,
    }
  } catch {
    return unreadable('I couldn\'t open this PDF. It may be locked. Paste the text instead.', title)
  } finally {
    await pdf?.loadingTask.destroy().catch(() => {})
  }
}

/** A read from what the model copied out of a picture. */
export function imageResult(out: z.infer<typeof ImageTextSchema>): ReadResult {
  const text = out.text.trim()
  if (words(text) < PAGE_MIN) return unreadable('I couldn\'t find enough text in this picture. Paste the text instead.')
  return {
    readState: out.cut_off ? 'partial' : 'full', title: text.split('\n')[0].slice(0, 90), creator: line(out.creator), publishedAt: null, text,
    note: out.cut_off ? 'I read the text in the picture. Some of it is cut off.' : 'I read the text in the picture.',
  }
}
