// Shared utility functions for Dad Strength

// ─── Date helpers ────────────────────────────────────────────────────────────

/** Returns the Monday of the current week at midnight local time */
export function getMondayOfWeek(date: Date): Date {
  const d = new Date(date)
  const day = d.getDay() // 0 = Sun
  const diff = day === 0 ? -6 : 1 - day
  d.setDate(d.getDate() + diff)
  d.setHours(0, 0, 0, 0)
  return d
}

/** Returns the ISO date string (YYYY-MM-DD) in local time — avoids UTC offset issues */
export function toLocalDateString(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** Returns today's ISO date string in local time */
export function todayLocalISO(): string {
  return toLocalDateString(new Date())
}

// ─── Volume ──────────────────────────────────────────────────────────────────

/** Safe volume calculation for a single set */
export function setVolume(weightLbs: number | string, reps: number | string): number {
  return (parseFloat(String(weightLbs)) || 0) * (parseInt(String(reps)) || 0)
}
