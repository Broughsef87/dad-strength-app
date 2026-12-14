import { z } from 'zod'
import { NextResponse } from 'next/server'
import { createClient } from '../../../../utils/supabase/server'
import { createAdminClient } from '../../../../utils/supabase/admin'
import { checkRateLimit } from '../../../../lib/rateLimit'
import { chargeAiQuota, requireAiQuota, requirePro } from '../../../../lib/entitlements'
import { DropInError, dropIn } from '../../../../lib/practice/ingest'
import { readUrl } from '../../../../lib/practice/read/fetch'
import { runStep } from '../../../../lib/practice/model'

export const dynamic = 'force-dynamic'
// Fetch (12s) plus two model calls (25s each, one retry) can run long.
export const maxDuration = 120

const Body = z.union([
  z.object({ url: z.string().min(4).max(2000) }),
  z.object({ text: z.string().min(1).max(200_000) }),
])

export async function POST(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  // Daily Practice is Pro (FOR-422): the server refuses, not only the page.
  const gate = await requirePro(supabase, user.id)
  if (gate) return gate

  const parsed = Body.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Send a link or some text.' }, { status: 400 })

  const { allowed } = await checkRateLimit(supabase, user.id, 'practice-drop-in')
  if (!allowed) return NextResponse.json({ error: 'Too many requests. Please wait a minute.' }, { status: 429 })
  const quota = await requireAiQuota(supabase, user.id, 'practice-drop-in')
  if (quota) return quota

  try {
    const result = await dropIn(parsed.data, {
      db: supabase, admin: createAdminClient(), userId: user.id, read: readUrl, model: runStep,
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
