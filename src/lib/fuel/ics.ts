// ── Fuel: the week as a calendar file (FOR-441) ─────────────────────────────
// One way, out: a .ics file Google Calendar, Apple Calendar and Outlook open.
// Each dinner is an all-day event that does not mark the day as busy, because
// the plan knows the day and not the hour. RFC 5545: CRLF, escaped text, and
// lines folded at 75 octets.
import { dateOf } from './week'

export interface CalendarDinner { day: number; name: string; note?: string; url?: string }

const pad = (n: number) => String(n).padStart(2, '0')
const ymd = (d: Date) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`
const text = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n')

/** Folded by octets and never inside a character: an accented name is more than one. */
function fold(line: string): string {
  const out: string[] = []
  let cur = '', size = 0
  for (const ch of line) {
    const n = new TextEncoder().encode(ch).length
    if (size + n > 75) { out.push(cur); cur = ' '; size = 1 }
    cur += ch; size += n
  }
  return [...out, cur].join('\r\n')
}

/**
 * The dinners of one plan, in the plan's own order. The id is the plan's week
 * and the dinner's place in it, never its day: a dinner moved to another night
 * moves in the calendar when the file is opened again, and a swapped one is
 * renamed. SEQUENCE goes up with time, so the later file wins.
 */
export function dinnersIcs(weekStart: string, dinners: CalendarDinner[], now: Date): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '')
  const sequence = Math.floor(now.getTime() / 60_000)
  const events = dinners.map((d, place) => ({ ...d, place })).sort((a, b) => a.day - b.day).flatMap((d) => [
    'BEGIN:VEVENT',
    `UID:dinner-${weekStart}-${d.place}@dadstrength.tech`,
    `SEQUENCE:${sequence}`,
    `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${ymd(dateOf(weekStart, d.day))}`,
    `DTEND;VALUE=DATE:${ymd(dateOf(weekStart, d.day + 1))}`,
    `SUMMARY:${text(`Dinner: ${d.name}`)}`,
    ...(d.note || d.url ? [`DESCRIPTION:${text([d.note, d.url].filter(Boolean).join('\n'))}`] : []),
    ...(d.url ? [`URL:${d.url}`] : []),
    'TRANSP:TRANSPARENT',
    'END:VEVENT',
  ])
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Dad Strength//Fuel//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', ...events, 'END:VCALENDAR'].map(fold).join('\r\n') + '\r\n'
}
