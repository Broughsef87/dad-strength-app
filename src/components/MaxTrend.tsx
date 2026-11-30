'use client'

// ── Max trend ─────────────────────────────────────────────────────────────────
// Andrew 2026-11-30: "a trend chart showing my maxes over time ... with a drop
// down to select which lift to view. Big 3, snatch, clean, jerk and push press."
//
// The rules (which sets count, best per day, which max a lift reads) live in
// src/lib/analytics/maxTrend.ts. This file reads, picks and draws.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createClient } from '../utils/supabase/client'
import { useUser } from '../contexts/UserContext'
import {
  TREND_LIFTS, estimatedSeries, recordedSeries,
  type TrendLift, type MaxSetRow, type MaxHistoryRow, type TrendPt,
} from '../lib/analytics/maxTrend'

// PostgREST caps a response at 1,000 rows, so a lifetime of sets is paged.
const PAGE = 1000
const MAX_PAGES = 50

export default function MaxTrend({ compact = false }: { compact?: boolean }) {
  const [supabase] = useState(() => createClient())
  const { user } = useUser()
  const [loaded, setLoaded] = useState(false)
  const [rows, setRows] = useState<MaxSetRow[]>([])
  const [history, setHistory] = useState<MaxHistoryRow[]>([])

  const load = useCallback(async () => {
    if (!user) { setLoaded(true); return }
    // A failed page must not render as a complete history: show nothing
    // rather than a best, latest and change worked out from half the sets.
    const fail = () => { setRows([]); setHistory([]); setLoaded(true) }
    const sets: MaxSetRow[] = []
    for (let p = 0; p < MAX_PAGES; p++) {
      const { data, error } = await supabase.from('ares_session_logs')
        .select('block_name, weight_lbs, reps, completed, log_type, lights, created_at')
        .eq('user_id', user.id).eq('log_type', 'strength_set').eq('completed', true)
        .order('created_at', { ascending: true })
        .range(p * PAGE, p * PAGE + PAGE - 1)
      if (error) return fail()
      if (!data?.length) break
      sets.push(...(data as MaxSetRow[]))
      if (data.length < PAGE) break
    }
    const hist: MaxHistoryRow[] = []
    for (let p = 0; p < MAX_PAGES; p++) {
      const { data, error } = await supabase.from('user_max_history')
        .select('lift_key, value_lbs, recorded_at')
        .eq('user_id', user.id)
        .order('recorded_at', { ascending: true })
        .range(p * PAGE, p * PAGE + PAGE - 1)
      if (error) return fail()
      if (!data?.length) break
      hist.push(...(data as MaxHistoryRow[]))
      if (data.length < PAGE) break
    }
    setRows(sets)
    setHistory(hist)
    setLoaded(true)
  }, [user, supabase])

  useEffect(() => { load() }, [load])

  return <MaxTrendView loaded={loaded} rows={rows} history={history} compact={compact} />
}

const fmtDay = (iso: string) => {
  const d = new Date(iso + 'T12:00:00Z')
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}/${String(d.getUTCFullYear()).slice(2)}`
}

/** Pure render, so the proof harness can drive it outside the auth wall. */
export function MaxTrendView({
  loaded, rows, history, compact = false, initial = 'back_squat',
}: {
  loaded: boolean
  rows: MaxSetRow[]
  history: MaxHistoryRow[]
  compact?: boolean
  initial?: TrendLift
}) {
  const [lift, setLift] = useState<TrendLift>(initial)
  const est = useMemo(() => estimatedSeries(rows, lift), [rows, lift])
  const rec = useMemo(() => recordedSeries(history, lift), [history, lift])

  if (!loaded) return <div className={`tile ${compact ? 'p-4' : 'p-5'}`}><div className="skeleton h-40" /></div>
  if (!rows.length && !history.length) return null

  const meta = TREND_LIFTS.find(l => l.key === lift)!
  const latestRec = rec.length ? rec[rec.length - 1] : null
  const peak = est.reduce<TrendPt | null>((b, p) => (!b || p.value > b.value ? p : b), null)
  const first = est.length ? est[0] : null
  const lastEst = est.length ? est[est.length - 1] : null
  const hero = latestRec ?? peak
  const change = first && lastEst && est.length > 1 ? lastEst.value - first.value : null

  return (
    <div className={`tile ${compact ? 'p-4' : 'p-5'}`}>
      <div className="flex items-center justify-between gap-3 mb-3">
        <p className="eyebrow-mono">maxes · over time</p>
        <label className="relative">
          <span className="sr-only">lift</span>
          <select
            value={lift}
            onChange={e => setLift(e.target.value as TrendLift)}
            className="appearance-none rounded-full border border-border bg-transparent pl-3 pr-7 py-1 text-[12px] lowercase font-semibold text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
          >
            {TREND_LIFTS.map(l => <option key={l.key} value={l.key}>{l.label}</option>)}
          </select>
          <span aria-hidden className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] text-muted-foreground">▾</span>
        </label>
      </div>

      {hero ? (
        <>
          <div className="flex items-baseline gap-2">
            <span className={`stat-num ${compact ? 'text-[44px]' : 'text-[72px]'}`}>{Math.round(hero.value)}</span>
            <span className="eyebrow-mono">lb</span>
          </div>
          <p className="eyebrow-mono mt-2">
            {latestRec ? `${meta.label} max · set ${fmtDay(latestRec.at)}` : `${meta.label} · best estimate ${fmtDay(hero.at)}`}
          </p>

          <div className="grid grid-cols-3 gap-3 mt-5">
            <Cell label="best estimate" value={peak ? String(peak.value) : '—'} sub={peak ? fmtDay(peak.at) : 'no sets yet'} />
            <Cell label="latest" value={lastEst ? String(lastEst.value) : '—'} sub={lastEst?.detail ?? '—'} />
            <Cell
              label="since first"
              value={change == null ? '—' : `${change > 0 ? '+' : ''}${change}`}
              sub={first ? fmtDay(first.at) : '—'}
            />
          </div>

          <div className="mt-5">
            <TrendChart est={est} rec={rec} height={compact ? 120 : 150} label={meta.label} />
            <div className="flex items-center gap-4 mt-2">
              <Key swatch="line" text="est. 1rm, best set" />
              {meta.maxKey && <Key swatch="step" text="max you set" />}
            </div>
          </div>
        </>
      ) : (
        <p className="eyebrow-mono mt-2">no {meta.label} sets logged yet</p>
      )}
    </div>
  )
}

function Cell({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="min-w-0">
      <p className="eyebrow-mono eyebrow-mono-sm truncate">{label}</p>
      <p className="stat-num text-[30px] mt-1">{value}</p>
      <p className="eyebrow-mono eyebrow-mono-sm mt-1 truncate">{sub}</p>
    </div>
  )
}

function Key({ swatch, text }: { swatch: 'line' | 'step'; text: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 eyebrow-mono eyebrow-mono-sm">
      <svg width="14" height="8" aria-hidden>
        {swatch === 'line'
          ? <line x1="1" y1="4" x2="13" y2="4" stroke="hsl(var(--muted-foreground))" strokeWidth={2} strokeLinecap="round" />
          : <path d="M1,6 H7 V2 H13" fill="none" stroke="hsl(var(--foreground))" strokeWidth={1.5} />}
      </svg>
      {text}
    </span>
  )
}

// ── The chart ─────────────────────────────────────────────────────────────────
// Time on x (real spacing, so a gap in training reads as a gap), pounds on y.
// Estimate: 2px muted line, the latest point in volt. Recorded max: a thin ink
// step, held flat until the next time it was set. Hairline solid gridlines.

const DAY_MS = 86_400_000
const t = (iso: string) => Date.parse(iso + 'T00:00:00Z')

function TrendChart({ est, rec, height, label }: { est: TrendPt[]; rec: TrendPt[]; height: number; label: string }) {
  const ref = useRef<HTMLDivElement | null>(null)
  const [w, setW] = useState(0)
  const [hover, setHover] = useState<number | null>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(e => setW(e[0].contentRect.width))
    ro.observe(el)
    setW(el.getBoundingClientRect().width)
    return () => ro.disconnect()
  }, [])

  const all = [...est, ...rec]
  if (!all.length) return <div ref={ref} style={{ height }} />

  const AXIS = 30, PADR = 8, PADT = 8, PADB = 18
  const t0 = Math.min(...all.map(p => t(p.at)))
  const t1 = Math.max(Date.now(), ...all.map(p => t(p.at)))
  const tSpan = Math.max(t1 - t0, DAY_MS)
  const vals = all.map(p => p.value)
  const rawLo = Math.min(...vals), rawHi = Math.max(...vals)
  const step = niceStep((rawHi - rawLo) || rawHi * 0.1)
  const lo = Math.floor((rawLo - step * 0.25) / step) * step
  const hi = Math.ceil((rawHi + step * 0.25) / step) * step
  const innerW = Math.max(w - AXIS - PADR, 1)
  const innerH = height - PADT - PADB
  const X = (iso: string) => AXIS + ((t(iso) - t0) / tSpan) * innerW
  const Y = (v: number) => PADT + (1 - (v - lo) / (hi - lo || 1)) * innerH

  const ticks: number[] = []
  for (let v = lo; v <= hi + 1e-9; v += step) ticks.push(v)

  const estXY = est.map(p => ({ x: X(p.at), y: Y(p.value) }))
  const endX = AXIS + innerW
  const stepPath = rec.length
    ? rec.map((p, i) => {
        const x = X(p.at), y = Y(p.value)
        const nx = i + 1 < rec.length ? X(rec[i + 1].at) : endX
        return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)} H${nx.toFixed(1)}`
      }).join(' ')
    : ''

  const year0 = new Date(t0).getUTCFullYear()
  const xLabels = [t0, t0 + tSpan / 2, t1].map(ms => {
    const d = new Date(ms)
    const m = d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' }).toLowerCase()
    return d.getUTCFullYear() !== year0 || ms === t0 ? `${m} '${String(d.getUTCFullYear()).slice(2)}` : m
  })

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!estXY.length) return
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left
    let best = 0, d = Infinity
    estXY.forEach((p, i) => { const dd = Math.abs(p.x - x); if (dd < d) { d = dd; best = i } })
    setHover(best)
  }

  const last = estXY[estXY.length - 1]
  const act = hover != null ? estXY[hover] : null

  return (
    <div ref={ref} className="relative select-none" style={{ height }}>
      {w > 0 && (
        <svg
          width={w} height={height} role="img"
          aria-label={`${label}: estimated one-rep max by training day${rec.length ? ' and recorded max' : ''}, all time`}
          onPointerMove={onMove} onPointerLeave={() => setHover(null)}
          style={{ touchAction: 'pan-y', display: 'block' }}
        >
          {ticks.map(v => (
            <g key={v}>
              <line x1={AXIS} x2={endX} y1={Y(v)} y2={Y(v)} stroke="hsl(var(--border))" strokeWidth={1} />
              <text x={AXIS - 6} y={Y(v) + 3} textAnchor="end" fontSize={9.5} fill="hsl(var(--muted-foreground))" className="data-mono">{v}</text>
            </g>
          ))}
          {xLabels.map((l, i) => (
            <text
              key={i} x={i === 0 ? AXIS : i === 1 ? AXIS + innerW / 2 : endX} y={height - 4}
              textAnchor={i === 0 ? 'start' : i === 1 ? 'middle' : 'end'}
              fontSize={9.5} fill="hsl(var(--muted-foreground))" className="data-mono"
            >{l}</text>
          ))}
          {stepPath && (
            <path d={stepPath} fill="none" stroke="hsl(var(--foreground))" strokeOpacity={0.7} strokeWidth={1.5} strokeLinejoin="round" />
          )}
          {rec.map((p, i) => (
            <circle key={`r${i}`} cx={X(p.at)} cy={Y(p.value)} r={2.5} fill="hsl(var(--foreground))" fillOpacity={0.85} />
          ))}
          {estXY.length > 1 && (
            <path
              d={estXY.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}
              fill="none" stroke="hsl(var(--muted-foreground))" strokeOpacity={0.6}
              strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"
            />
          )}
          {estXY.length <= 40 && estXY.slice(0, -1).map((p, i) => (
            <circle key={i} cx={p.x} cy={p.y} r={2} fill="hsl(var(--muted-foreground))" fillOpacity={0.7} />
          ))}
          {act && <line x1={act.x} x2={act.x} y1={PADT} y2={PADT + innerH} stroke="hsl(var(--muted-foreground))" strokeOpacity={0.35} strokeWidth={1} />}
          {last && (
            <>
              <circle cx={last.x} cy={last.y} r={5.5} fill="hsl(var(--card))" />
              <circle cx={last.x} cy={last.y} r={3.5} fill="hsl(var(--brand))" />
            </>
          )}
          {act && hover !== estXY.length - 1 && (
            <>
              <circle cx={act.x} cy={act.y} r={5} fill="hsl(var(--card))" />
              <circle cx={act.x} cy={act.y} r={3} fill="hsl(var(--foreground))" />
            </>
          )}
        </svg>
      )}
      {hover != null && est[hover] && (
        <div
          className="pointer-events-none absolute z-10 whitespace-nowrap rounded-md px-2 py-1 text-[11px] shadow-lg"
          style={{
            left: Math.min(Math.max(estXY[hover].x - 50, 0), Math.max(w - 120, 0)),
            top: -6, transform: 'translateY(-100%)',
            background: 'hsl(var(--foreground))', color: 'hsl(var(--background))',
          }}
        >
          <span className="font-semibold">{est[hover].value}</span>
          <span className="opacity-70"> · {est[hover].detail} · {fmtDay(est[hover].at)}</span>
        </div>
      )}
    </div>
  )
}

function niceStep(range: number) {
  const raw = range / 3
  const mag = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1))))
  for (const m of [1, 2, 2.5, 5, 10]) if (m * mag >= raw) return m * mag
  return 10 * mag
}
