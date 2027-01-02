import { z } from 'zod'
import { NextResponse } from 'next/server'
import { requirePro } from '../../../../lib/entitlements'
import { createClient } from '../../../../utils/supabase/server'
import { checkRateLimit } from '../../../../lib/rateLimit'
import { HABIT_MAX, NOTE_MAX, addHabit, answerContradiction, answerReview, keepBoth, noteChange, removeHabit, setItemStatus, tryItem } from '../../../../lib/practice/actions'
import { SLOTS, STATUSES } from '../../../../lib/practice/types'
import { CONSTRAINT_MAX, setConstraint } from '../../../../lib/practice/constraints'
import { checkInHabit } from '../../../../lib/practice/checkin'
import { createAdminClient } from '../../../../utils/supabase/admin'

export const dynamic = 'force-dynamic'

// The dad's library and stack actions. The rules live in lib/practice/actions;
// this route only authenticates and validates the shape.
const Body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('status'), id: z.string().uuid(), to: z.enum(STATUSES), into: z.string().uuid().optional() }),
  // FOR-569: `over` is his choice to add to a full stack without taking one out.
  z.object({ action: z.literal('try'), id: z.string().uuid(), slot: z.enum(SLOTS), swapOut: z.string().uuid().optional(), separate: z.boolean().optional(), over: z.boolean().optional() }),
  // FOR-532: a habit he typed. Filed, then put in the stack by the same rules as try.
  z.object({ action: z.literal('add_habit'), title: z.string().min(1).max(HABIT_MAX * 2), slot: z.enum(SLOTS), howLong: z.string().max(40).optional(), swapOut: z.string().uuid().optional(), separate: z.boolean().optional(), over: z.boolean().optional() }),
  z.object({ action: z.literal('remove'), practiceId: z.string().uuid(), drop: z.boolean() }),
  z.object({ action: z.literal('keep_both'), id: z.string().uuid(), other: z.string().uuid() }),
  // FOR-419: which of two ideas that disagree he keeps, or both with a note.
  z.object({ action: z.literal('contradiction'), id: z.string().uuid(), other: z.string().uuid(), keep: z.union([z.literal('both'), z.string().uuid()]), note: z.string().max(NOTE_MAX * 2).optional() }),
  // FOR-420: his "doesn't work for me" list.
  z.object({ action: z.literal('constraint'), slot: z.enum(['any', ...SLOTS]), what: z.string().max(CONSTRAINT_MAX * 2), on: z.boolean(), tz: z.string().max(64).optional() }),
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
    : b.action === 'try' ? await tryItem(supabase, user.id, b.id, b.slot, b.swapOut, {}, b.separate, undefined, b.over)
    : b.action === 'add_habit' ? await addHabit(supabase, user.id, b.title, b.slot, b.howLong, b.swapOut, {}, b.separate, b.over)
    : b.action === 'remove' ? await removeHabit(supabase, user.id, b.practiceId, b.drop)
    : b.action === 'keep_both' ? await keepBoth(supabase, b.id, b.other)
    : b.action === 'contradiction' ? await answerContradiction(supabase, b.id, b.other, b.keep, b.note)
    : b.action === 'constraint' ? await setConstraint(supabase, user.id, b.slot, b.what, b.on, b.tz)
    : b.action === 'checkin' ? await checkInHabit(supabase, createAdminClient(), user.id, b.practiceId, b.done, b.since, new Date(), b.until)
    : await answerReview(supabase, b.reviewId, b.answer)

  if (result.ok && (b.action === 'status' || b.action === 'try' || b.action === 'add_habit' || b.action === 'remove')) {
    await noteChange(supabase, user.id, b.action === 'add_habit' ? null : b.action === 'remove' ? b.practiceId : b.id)
  }
  const status = result.ok ? 200 : result.code === 'not_found' ? 404 : result.code === 'db' ? 500 : 409
  return NextResponse.json(result, { status })
}
