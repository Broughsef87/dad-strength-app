# Exercise videos: source lists (2026-11-28)

The seed data for in-app exercise videos. These are public YouTube videos, played through YouTube's embed player (youtube-nocookie.com). Nothing is downloaded or re-hosted.

## catalyst-videos-2026-11-28.tsv

278 rows: every Catalyst Athletics exercise-library entry in their Snatch, Clean, Jerk and General sections that has a demo video. Columns: `section`, `exercise` (Catalyst's name), `youtube_id`, `catalyst_url`. The IDs come from the YouTube thumbnail on each section page.

## program-video-picks-2026-11-28.tsv

102 rows: one pick for every exercise name that Power Dad and Platform Dad prescribe (all weeks, all days, built from the engine on master 2026-11-28). Placeholders (Engine, Easy Spin, Return to Sprint, test-day labels) are left out.

| column | meaning |
| -- | -- |
| `exercise` | the name exactly as the program prints it |
| `youtube_id` | the picked video |
| `channel`, `title`, `length` | what the pick is |
| `source` | `trusted` = from the trusted-channel list (Catalyst Athletics, Squat University, Renaissance Periodization, Jeff Nippard, E3 Rehab, Starting Strength, Juggernaut, Mind Pump, Eric Cressey, CrossFit, ...); `other` = top search result from another channel |
| `flag` | `REVIEW` = the pick is probably wrong or weak (wrong movement, a training clip rather than a tutorial) and needs a human choice |
| `alt1`, `alt2` | the next two search results, as `id channel :: title` |

How the picks were made: Olympic-family names were searched as "<name> catalyst athletics", taking the Catalyst video. Every other name was searched as "<name> exercise how to", taking the first result from a trusted channel, or the top result. Shorts under 20 s were dropped. Andrew (USAW coach) approves the picks. Treat every `other` and `REVIEW` row as a draft.
