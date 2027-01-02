// Daily Practice defaults (FOR-414 spec, section 12 and the step sections).
// Andrew, 2026-12-13: these numbers are configurable defaults, not final.
// Every rule reads them from here; none is written down a second time.

export const PRACTICE_DEFAULTS = {
  /** Habits that fill the stack. A 6th needs a swap, or his choice to add it anyway; the database holds that too (practice_stack_cap). */
  stackCap: 5,
  /** Days a habit stays "trying" before the review may propose kept or dropped. */
  trialDays: 7,
  /** Distinct read sources a candidate needs to be promoted without the dad asking. */
  minSourcesToPromote: 3,
  /** Most new daily minutes one review may propose. */
  maxNewMinutesPerReview: 15,
  /** Slack a free window needs beyond a habit's length, in minutes. */
  windowSlackMinutes: 5,
  /** A trying habit with no completion in this many days is offered for dropping. */
  dropTryingAfterDays: 14,
  /** An inbox item older than this many days is offered for dropping. */
  dropInboxAfterDays: 30,
  /** Shiny-object trap: this many items added in the window... */
  shinyItems: 5,
  /** ...within this many days, with no habit done and no status change. */
  shinyWindowDays: 7,
  /** Creator concentration: one creator backs more than this share of a topic... */
  concentrationShare: 0.5,
  /** ...or more than concentrationOfFirst of the dad's first concentrationFirstN items. */
  concentrationFirstN: 10,
  concentrationOfFirst: 5,
  /** Lines in a morning plan. The database also refuses a 6th (practice_plans). */
  planMaxLines: 5,
  /** Core ideas per item. The database also refuses a 4th. */
  maxIdeas: 3,
  /** Merge candidates the code shortlists for the model to judge. */
  mergeCandidates: 5,
  /** Default delivery times, in the dad's own time zone. */
  planTime: '06:30',
  reviewDow: 0, // Sunday
  reviewTime: '19:00',
  defaultTz: 'America/Denver',
} as const

export type PracticeConfig = {
  [K in keyof typeof PRACTICE_DEFAULTS]: (typeof PRACTICE_DEFAULTS)[K] extends string ? string : number
}

export const config = (overrides: Partial<PracticeConfig> = {}): PracticeConfig =>
  ({ ...PRACTICE_DEFAULTS, ...overrides }) as PracticeConfig
