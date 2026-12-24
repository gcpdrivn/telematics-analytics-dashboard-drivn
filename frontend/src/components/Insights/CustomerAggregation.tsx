import { useState } from "react"
import { formatIndian } from "../KpiCards"
import { BAND_COLOR, LOW_RUN_DAYS, type PeriodRow } from "./calc"
import { Chip } from "./ui"

/** Band group of a vehicle (the tabs). Over-utilized =
 * Exceeding estimate + Unusually high (above meeting_to_pct). */
type Group = "all" | "under" | "below" | "meeting" | "over"
const groupOf = (pr: PeriodRow): Group | null =>
  pr.band === "Underutilized"
    ? "under"
    : pr.band === "Below estimate"
      ? "below"
      : pr.band === "Meeting estimate"
        ? "meeting"
        : pr.band === "Exceeding estimate" || pr.band === "Unusually high"
          ? "over"
          : null
const ACTUAL = "#5cb030"
const REST = "rgba(148,163,184,0.45)" // ring track

/** Ring: arcs (fractions of the circle, in order) over a grey track, with an
 * optional dark tick at a fraction (the fleet average). */
function Ring({ arcs, tick, size = 34 }: { arcs: { frac: number; color: string }[]; tick?: number | null; size?: number }) {
  const r = 20
  const c = 2 * Math.PI * r
  let start = 0
  return (
    <svg width={size} height={size} viewBox="0 0 54 54" aria-hidden="true" className="ins-agg-ring">
      <circle cx="27" cy="27" r={r} fill="none" stroke={REST} strokeWidth="7" />
      {arcs.map((a, i) => {
        const f = Math.max(0, Math.min(1, a.frac))
        const el = (
          <circle
            key={i}
            cx="27"
            cy="27"
            r={r}
            fill="none"
            stroke={a.color}
            strokeWidth="7"
            strokeDasharray={`${f * c} ${c}`}
            strokeDashoffset={-start * c}
            transform="rotate(-90 27 27)"
          />
        )
        start += f
        return el
      })}
      {tick !== null && tick !== undefined && (
        <line
          x1="27"
          y1={27 - r - 5}
          x2="27"
          y2={27 - r + 5}
          stroke="var(--text-primary)"
          strokeWidth="2.5"
          transform={`rotate(${Math.min(1, Math.max(0, tick)) * 360} 27 27)`}
        />
      )}
    </svg>
  )
}

/** Customer aggregation for the period the vehicle-wise table shows. Tabs pick
 * a band (Underutilized / Meeting estimate / Overutilized); each customer's
 * % = its vehicles in that band ÷ all its vehicles ever (lifetime) × 100.
 * Then the picked customer's vehicles in the band. */

export function CustomerAggregation({
  rows,
  periodText,
  showType,
  lifetime,
}: {
  /** Period rows of the vehicle-wise table (same period, tab and filters). */
  rows: PeriodRow[]
  periodText: string
  showType: boolean
  /** Lifetime vehicle count per customer. */
  lifetime: Record<string, number>
}) {
  const TABS: { key: Exclude<Group, "all" | "below">; label: string; word: string }[] = [
    { key: "under", label: "Underutilized", word: "underutilized" },
    { key: "meeting", label: "Meeting estimate", word: "meeting-estimate" },
    { key: "over", label: "Overutilized", word: "overutilized" },
  ]
  const [tab, setTab] = useState<Exclude<Group, "all" | "below">>("under")
  const tabInfo = TABS.find((t) => t.key === tab)!
  const byCust = new Map<string, PeriodRow[]>()
  for (const pr of rows) {
    const c = pr.r.v.customer ?? "Unknown Customer"
    byCust.set(c, [...(byCust.get(c) ?? []), pr])
  }
  // Customers with at least one vehicle in the band, highest % first.
  const custs = [...byCust.entries()]
    .map(([name, prs]) => {
      const k = prs.filter((pr) => groupOf(pr) === tab).length
      const life = Math.max(lifetime[name] ?? 0, prs.length)
      return { name, prs, k, life, share: (k / life) * 100 }
    })
    .filter((e) => e.k > 0)
    .sort((a, b) => b.share - a.share || b.k - a.k || a.name.localeCompare(b.name))
  const [picked, setPicked] = useState<string | null>(null)
  const sel = custs.find((c) => c.name === picked) ?? custs[0] ?? null
  const pickTab = (t: Exclude<Group, "all" | "below">) => setTab(t)
  const tabs = (
    <div className="customer-nav" style={{ marginBottom: 0 }}>
      {TABS.map((t) => (
        <button key={t.key} className={`seg-pill ${tab === t.key ? "active" : ""}`} onClick={() => pickTab(t.key)}>
          {t.label} ({rows.filter((pr) => groupOf(pr) === t.key).length})
        </button>
      ))}
    </div>
  )

  if (!sel) {
    return (
      <div className="ins-agg">
        <div className="ins-agg-head">
          <span className="ins-panel-title">Customer fleet utilization · {periodText}</span>
          {tabs}
        </div>
        <div className="muted" style={{ padding: "1rem 1.25rem" }}>
          No {tabInfo.word} vehicles in this period.
        </div>
      </div>
    )
  }

  const vehicles = sel.prs
    .filter((pr) => groupOf(pr) === tab)
    .sort((a, b) => (a.achPct ?? 0) - (b.achPct ?? 0) || a.r.v.plate.localeCompare(b.r.v.plate))

  return (
    <div className="ins-agg">
      <div className="ins-agg-head">
        <div>
          <span className="ins-panel-title">Customer fleet utilization · {periodText}</span>
          <span className="ins-panel-note">
            % = customer&apos;s {tabInfo.word} vehicles ÷ all the customer&apos;s vehicles (lifetime) × 100
          </span>
        </div>
        {tabs}
      </div>

      <div className="ins-agg-grid">
        {custs.map((c) => (
          <button
            key={c.name}
            className={`ins-agg-pill ${c.name === sel.name ? "active" : ""}`}
            onClick={() => {
              setPicked(c.name)
            }}
            title={`${c.k} ${tabInfo.word} of ${c.life} vehicles (lifetime) = ${c.share.toFixed(1)}%`}
          >
            <Ring arcs={[{ frac: c.share / 100, color: ACTUAL }]} />
            <span className="ins-agg-pill-name">
              <strong>{c.name}</strong>
              <span>
                <b>{c.share.toFixed(1)}%</b> {c.k} of {c.life} vehicles
              </span>
            </span>
          </button>
        ))}
      </div>

      <div className="ins-agg-detail-head">
        <div>
          <span className="ins-agg-detail-title">
            {sel.name} · {sel.k} {tabInfo.word} of {sel.life} vehicles
          </span>
        </div>
      </div>
        {/* Header + 7 rows (~ the height of the estimate vs actual chart); the rest scroll. */}
        <div className="table-container" style={{ maxHeight: 325 }}>
          <table className="ins-table">
            <thead>
              <tr>
                <th>Vehicle</th>
                <th style={{ textAlign: "right" }}>Actual km</th>
                <th style={{ textAlign: "right" }}>Customer estimate</th>
                <th style={{ textAlign: "right" }}>Variance</th>
                <th style={{ textAlign: "right" }}>Achievement</th>
                <th>Band</th>
                <th style={{ textAlign: "right" }}>Running days</th>
              </tr>
            </thead>
            <tbody>
              {vehicles.map((pr) => {
                const v = pr.r.v
                return (
                  <tr key={v.plate}>
                    <td className="plate-cell">
                      {v.plate}{" "}
                      {showType && <span className={`type-pill ${v.vehicle_type === "Truck" ? "truck" : "bus"}`}>{v.vehicle_type}</span>}
                      {pr.lowData && <span className="ins-lowchip" title={`A completed month in this period with under ${LOW_RUN_DAYS} running days. Still counted in achievement.`}>Low data</span>}
                    </td>
                    <td style={{ textAlign: "right", fontWeight: 600 }}>{formatIndian(Math.round(pr.km))} km</td>
                    <td style={{ textAlign: "right" }}>{pr.estKm === null ? "—" : `${formatIndian(Math.round(pr.estKm))} km`}</td>
                    <td style={{ textAlign: "right" }}>{pr.varianceKm === null ? "—" : `${formatIndian(Math.round(pr.varianceKm))} km`}</td>
                    <td style={{ textAlign: "right", fontWeight: 700 }}>{pr.achPct === null ? "—" : `${pr.achPct.toFixed(1)}%`}</td>
                    <td>
                      <Chip text={pr.band} color={BAND_COLOR[pr.band]} />
                    </td>
                    <td style={{ textAlign: "right" }}>{pr.coveredDays ? `${pr.runDays} of ${pr.coveredDays}` : pr.runDays}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
    </div>
  )
}

/** One vehicle's revenue line for the revenue-share panel. */
export interface RevenueItem {
  pr: PeriodRow
  /** Rental at risk (under) or excess km revenue (over); null = no rental on file. */
  amount: number | null
}

const inr = (n: number) =>
  n >= 1e7 ? `₹${(n / 1e7).toFixed(2)} cr` : n >= 1e5 ? `₹${(n / 1e5).toFixed(2)} L` : `₹${formatIndian(Math.round(n))}`

/** Customer revenue share for the month of the Revenue impact section: tabs
 * pick under-utilization (rental at risk) or over-utilization (excess km
 * revenue); each customer's share = its amount ÷ the total amount × 100, so
 * customers add up to 100%. Then the picked customer's vehicles. */
export function RevenueAggregation({
  under,
  over,
  periodText,
  showType,
  underLabel,
  overLabel,
  lifetime,
}: {
  lifetime: Record<string, number>
  under: RevenueItem[]
  over: RevenueItem[]
  periodText: string
  showType: boolean
  underLabel: string
  overLabel: string
}) {
  const [tab, setTab] = useState<"under" | "over">("under")
  const items = (tab === "under" ? under : over).filter((x) => (x.amount ?? 0) > 0)
  const noRent = (tab === "under" ? under : over).filter((x) => x.amount === null).length
  const word = tab === "under" ? "rental at risk" : "excess km revenue"
  const byCust = new Map<string, RevenueItem[]>()
  for (const x of items) {
    const c = x.pr.r.v.customer ?? "Unknown Customer"
    byCust.set(c, [...(byCust.get(c) ?? []), x])
  }
  // % = customer's vehicles with an amount in this tab ÷ all its vehicles
  // ever (lifetime) × 100, highest first.
  const custs = [...byCust.entries()]
    .map(([name, xs]) => {
      const life = Math.max(lifetime[name] ?? 0, xs.length)
      return { name, xs, life, amt: xs.reduce((a, x) => a + (x.amount ?? 0), 0), share: (xs.length / life) * 100 }
    })
    .sort((a, b) => b.share - a.share || b.amt - a.amt || a.name.localeCompare(b.name))
  const [picked, setPicked] = useState<string | null>(null)
  const sel = custs.find((c) => c.name === picked) ?? custs[0] ?? null
  const tabs = (
    <div className="customer-nav" style={{ marginBottom: 0 }}>
      {(["under", "over"] as const).map((t) => {
        const xs = t === "under" ? under : over
        const sum = xs.reduce((a, x) => a + (x.amount ?? 0), 0)
        return (
          <button key={t} className={`seg-pill ${tab === t ? "active" : ""}`} onClick={() => setTab(t)}>
            {t === "under" ? underLabel : overLabel} ({inr(sum)})
          </button>
        )
      })}
    </div>
  )
  return (
    <div className="ins-agg">
      <div className="ins-agg-head">
        <div>
          <span className="ins-panel-title">Revenue impact by customer · {periodText}</span>
          <span className="ins-panel-note">
            % = customer&apos;s vehicles with {word} ÷ all its vehicles (lifetime) × 100
            {noRent > 0 && ` · ${noRent} vehicle${noRent === 1 ? "" : "s"} with no rental on file left out`}
          </span>
        </div>
        {tabs}
      </div>
      {!sel ? (
        <div className="muted" style={{ padding: "1rem 1.25rem" }}>
          No {word} in this month.
        </div>
      ) : (
        <>
          <div className="ins-agg-grid ins-agg-grid-wide">
            {custs.map((c) => (
              <button
                key={c.name}
                className={`ins-agg-pill ${c.name === sel.name ? "active" : ""}`}
                onClick={() => setPicked(c.name)}
                title={`${c.xs.length} of ${c.life} vehicles (lifetime) = ${c.share.toFixed(1)}% · ₹${formatIndian(Math.round(c.amt))} ${word}`}
              >
                <Ring arcs={[{ frac: c.share / 100, color: ACTUAL }]} />
                <span className="ins-agg-pill-name">
                  <strong>{c.name}</strong>
                  <span>
                    <b>{c.share.toFixed(1)}%</b> {c.xs.length} of {c.life} · {inr(c.amt)}
                  </span>
                </span>
              </button>
            ))}
          </div>
          <div className="ins-agg-detail-head">
            <div>
              <span className="ins-agg-detail-title">
                {sel.name} · {sel.xs.length} of {sel.life} vehicles · {inr(sel.amt)} {word}
              </span>
            </div>
          </div>
          {/* Header + 7 rows; the rest scroll. */}
          <div className="table-container" style={{ maxHeight: 325 }}>
            <table className="ins-table">
              <thead>
                <tr>
                  <th>Vehicle</th>
                  <th style={{ textAlign: "right" }}>Actual km</th>
                  <th style={{ textAlign: "right" }}>Customer estimate</th>
                  <th style={{ textAlign: "right" }}>Achievement</th>
                  <th style={{ textAlign: "right" }}>{tab === "under" ? "Rental at risk" : "Excess KM Revenue"}</th>
                </tr>
              </thead>
              <tbody>
                {[...sel.xs]
                  .sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0) || a.pr.r.v.plate.localeCompare(b.pr.r.v.plate))
                  .map(({ pr, amount }) => {
                    const v = pr.r.v
                    return (
                      <tr key={v.plate}>
                        <td className="plate-cell">
                          {v.plate}{" "}
                          {showType && <span className={`type-pill ${v.vehicle_type === "Truck" ? "truck" : "bus"}`}>{v.vehicle_type}</span>}
                          {pr.lowData && <span className="ins-lowchip">Low data</span>}
                        </td>
                        <td style={{ textAlign: "right", fontWeight: 600 }}>{formatIndian(Math.round(pr.km))} km</td>
                        <td style={{ textAlign: "right" }}>{pr.estKm === null ? "—" : `${formatIndian(Math.round(pr.estKm))} km`}</td>
                        <td style={{ textAlign: "right" }}>{pr.achPct === null ? "—" : `${pr.achPct.toFixed(1)}%`}</td>
                        <td style={{ textAlign: "right", fontWeight: 700 }}>₹{formatIndian(Math.round(amount ?? 0))}</td>
                      </tr>
                    )
                  })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )
}
