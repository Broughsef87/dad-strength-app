import { z } from 'zod'
import { NextResponse } from 'next/server'
import { requirePro } from '../../../../lib/entitlements'
import { createClient } from '../../../../utils/supabase/server'
import { checkRateLimit } from '../../../../lib/rateLimit'
import { HABIT_MAX, addHabit, answerReview, keepBoth, removeHabit, setItemStatus, tryItem } from '../../../../lib/practice/actions'
import { SLOTS, STATUSES } from '../../../../lib/practice/types'
import { checkInHabit } from '../../../../lib/practice/checkin'
import { createAdminClient } from '../../../../utils/supabase/admin'

export const dynamic = 'force-dynamic'

// The dad's library and stack actions. The rules live in lib/practice/actions;
// this route only authenticates and validates the shape.
const Body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('status'), id: z.string().uuid(), to: z.enum(STATUSES), into: z.string().uuid().optional() }),
  z.object({ action: z.literal('try'), id: z.string().uuid(), slot: z.enum(SLOTS), swapOut: z.string().uuid().optional() }),
  // FOR-532: a habit he typed. Filed, then put in the stack by the same rules as try.
  z.object({ action: z.literal('add_habit'), title: z.string().min(1).max(HABIT_MAX * 2), slot: z.enum(SLOTS), howLong: z.string().max(40).optional(), swapOut: z.string().uuid().optional() }),
  z.object({ action: z.literal('remove'), practiceId: z.string().uuid(), drop: z.boolean() }),
  z.object({ action: z.literal('keep_both'), id: z.string().uuid(), other: z.string().uuid() }),
  z.object({ action: z.literal('answer'), reviewId: z.string().uuid(), answer: z.string().max(1000) }),
  // FOR-455: tick or untick a habit on the home Today list.
  z.object({ action: z.literal('checkin'), practiceId: z.string().uuid(), done: z.boolean(), since: z.string().datetime({ offset: true }), until: z.string().datetime({ offset: true }).optional() }),
])

export async function POST(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  // Daily Practice is Pro (FOR-422): the server refuses, not only the page.
  const gate = await requirePro(supabase, user.id)
  if (gate) return gate

  const parsed = Body.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })

  const { allowed } = await checkRateLimit(supabase, user.id, 'practice-action', 60)
  if (!allowed) return NextResponse.json({ error: 'Too many requests. Please wait a minute.' }, { status: 429 })

  const b = parsed.data
  const result = b.action === 'status' ? await setItemStatus(supabase, user.id, b.id, b.to, b.into)
    : b.action === 'try' ? await tryItem(supabase, user.id, b.id, b.slot, b.swapOut)
    : b.action === 'add_habit' ? await addHabit(supabase, user.id, b.title, b.slot, b.howLong, b.swapOut)
    : b.action === 'remove' ? await removeHabit(supabase, user.id, b.practiceId, b.drop)
    : b.action === 'keep_both' ? await keepBoth(supabase, b.id, b.other)
    : b.action === 'checkin' ? await checkInHabit(supabase, createAdminClient(), user.id, b.practiceId, b.done, b.since, new Date(), b.until)
    : await answerReview(supabase, b.reviewId, b.answer)

  const status = result.ok ? 200 : result.code === 'not_found' ? 404 : result.code === 'db' ? 500 : 409
  return NextResponse.json(result, { status })
}
