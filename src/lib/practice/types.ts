// Daily Practice types (FOR-415). The enums mirror the database checks in
// supabase/migrations/20261213_daily_practice.sql.

export const TOPICS = ['learning', 'reading', 'training', 'faith', 'discipline', 'mindset', 'business', 'family'] as const
export type Topic = (typeof TOPICS)[number]

export const STATUSES = ['inbox', 'trying', 'kept', 'dropped', 'merged'] as const
export type Status = (typeof STATUSES)[number]

export const READ_STATES = ['queued', 'full', 'partial', 'title_only', 'unreadable'] as const
export type ReadState = (typeof READ_STATES)[number]

export const SOURCE_TYPES = ['youtube', 'reddit', 'x', 'article', 'pdf', 'image', 'text', 'podcast', 'book'] as const
export type SourceType = (typeof SOURCE_TYPES)[number]

export const SLOTS = ['morning', 'training', 'work', 'evening', 'night'] as const
export type Slot = (typeof SLOTS)[number]

/** Who is asking for a change. The model is never an actor that can apply one. */
export type Actor = 'dad' | 'review' | 'system' | 'model'

export interface PracticeItem {
  id: string
  sourceId: string
  creator: string | null
  topic: Topic | null
  secondaryTopics: Topic[]
  coreIdeas: string[]
  practiceWhat: string | null
  status: Status
  mergedInto: string | null
  readState: ReadState
  dateAdded: string // YYYY-MM-DD
  /** Last status change, ISO. */
  statusChangedAt?: string
}

/** A source counts as read when it was read in full or in part. */
export const isRead = (rs: ReadState): boolean => rs === 'full' || rs === 'partial'
