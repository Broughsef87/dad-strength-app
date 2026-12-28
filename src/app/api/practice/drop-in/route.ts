import { z } from 'zod'
import { NextResponse } from 'next/server'
import { createClient } from '../../../../utils/supabase/server'
import { createAdminClient } from '../../../../utils/supabase/admin'
import { checkRateLimit } from '../../../../lib/rateLimit'
import { chargeAiQuota, requireAiQuota, requirePro } from '../../../../lib/entitlements'
import { DropInError, dropIn, type DropIn } from '../../../../lib/practice/ingest'
import { ImageTextSchema, READ_IMAGE_PROMPT, READ_IMAGE_SYSTEM } from '../../../../lib/practice/prompts'
import { FILE_MAX_BYTES, imageResult, readPdf, sniffFile } from '../../../../lib/practice/read/file'
import { readUrl } from '../../../../lib/practice/read/fetch'
import { runStep } from '../../../../lib/practice/model'

export const dynamic = 'force-dynamic'
// Fetch (12s) plus up to three model calls (25s each, one retry) can run long.
export const maxDuration = 180

const Body = z.union([
  z.object({ url: z.string().min(4).max(2000) }),
  z.object({ text: z.string().min(1).max(200_000) }),
])

const TOO_BIG = `That file is too big. Keep it under ${FILE_MAX_BYTES / 1024 / 1024} MB, or paste the text.`
const refuse = (error: string, status: number) => NextResponse.json({ error }, { status })

/** A link or text as JSON, or one PDF or picture as a form (FOR-417). */
async function readInput(request: Request): Promise<DropIn | NextResponse> {
  if (!request.headers.get('content-type')?.startsWith('multipart/form-data')) {
    const parsed = Body.safeParse(await request.json().catch(() => null))
    return parsed.success ? parsed.data : refuse('Send a link or some text.', 400)
  }
  // The form adds a little around the file; the file itself is measured below.
  if (Number(request.headers.get('content-length')) > FILE_MAX_BYTES + 64 * 1024) return refuse(TOO_BIG, 413)
  const file = (await request.formData().catch(() => null))?.get('file')
  if (!(file instanceof File) || !file.size) return refuse('That file didn\'t come through. Try again.', 400)
  if (file.size > FILE_MAX_BYTES) return refuse(TOO_BIG, 413)
  const bytes = new Uint8Array(await file.arrayBuffer())
  const kind = sniffFile(bytes)
  return kind ? { file: { ...kind, name: file.name, bytes } } : refuse('Add a PDF, or a picture saved as JPG, PNG, WebP or GIF.', 415)
}

export async function POST(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  // Daily Practice is Pro (FOR-422): the server refuses, not only the page.
  const gate = await requirePro(supabase, user.id)
  if (gate) return gate

  const input = await readInput(request)
  if (input instanceof NextResponse) return input

  const { allowed } = await checkRateLimit(supabase, user.id, 'practice-drop-in')
  if (!allowed) return NextResponse.json({ error: 'Too many requests. Please wait a minute.' }, { status: 429 })
  const quota = await requireAiQuota(supabase, user.id, 'practice-drop-in')
  if (quota) return quota

  try {
    const result = await dropIn(input, {
      db: supabase, admin: createAdminClient(), userId: user.id, read: readUrl, model: runStep,
      readFile: async f => {
        if (f.kind === 'pdf') return readPdf(f.bytes, f.name)
        const out = await runStep({ userId: user.id, step: 'read_image', schema: ImageTextSchema, system: READ_IMAGE_SYSTEM, prompt: READ_IMAGE_PROMPT, image: f, maxOutputTokens: 6000 })
        return out && imageResult(out)
      },
    })
    // Only a successful distill counts against the day: a duplicate, an unread
    // link or a model failure costs the dad nothing.
    if (result.distilled) await chargeAiQuota(supabase, user.id, 'practice-drop-in')
    return NextResponse.json(result)
  } catch (e) {
    if (e instanceof DropInError) {
      return NextResponse.json({ error: e.message, code: e.code }, { status: e.code === 'db' ? 500 : 400 })
    }
    console.error('practice drop-in failed', e)
    return NextResponse.json({ error: 'Couldn\'t add that. Try again.' }, { status: 500 })
  }
}
