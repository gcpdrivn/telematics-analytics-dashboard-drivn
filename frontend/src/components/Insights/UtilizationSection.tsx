import { useEffect, useMemo, useRef, useState } from "react"
import type { InsightsThresholds, InsightsVehicle, RentalIncome } from "../../api/insights"
import Plot from "../../plotly-shim"
import { PLOT_LAYOUT_BASE } from "../CustomerCharts/colors"
import { TableSearch } from "../CustomerCharts/TableSearch"
import { formatIndian } from "../KpiCards"
import {
  BAND_COLOR,
  LOW_RUN_DAYS,
  PART_MONTH_DAYS,
  median,
  monthLabel,
  fleetCountByMonth,
  isOverRow,
  isUnderRow,
  overRevenue,
  periodRows,
  periodSeries,
  rentalShare,
  runningMonth,
  type Period,
  type UtilRow,
} from "./calc"
import { CustomerAggregation, RevenueAggregation } from "./CustomerAggregation"
import { Chip, CustomerFilter, Empty, Kpi, PanelHead } from "./ui"

const GRID = "rgba(148,163,184,0.18)"
/** Achievement, underutilized and overutilized cards. Shown at the top of
 * the Insights page, above "Needs attention", not inside section 1. */
export function UtilizationSummaryKpis({
  rows,
  th,
  months = [],
  asOf = null,
  fleet = [],
  rental = null,
}: {
  rows: UtilRow[]
  th: InsightsThresholds
  months?: string[]
  asOf?: string | null
  fleet?: InsightsVehicle[]
  rental?: RentalIncome | null
}) {
  // Revenue impact card: rental at risk (< 70%) and excess km revenue (> 101%)
  // for one month, same figures as section 2. Months with rental in the file only.
  const rentMonths = useMemo(
    () => months.filter((m) => Object.values(rental?.customers ?? {}).some((c) => c[m] !== undefined)),
    [months, rental]
  )
  const [revMonthSel, setRevMonthSel] = useState<string | null>(null)
  const revMonth = revMonthSel && rentMonths.includes(revMonthSel) ? revMonthSel : rentMonths[rentMonths.length - 1] ?? null
  const counts = useMemo(() => fleetCountByMonth(fleet), [fleet])
  const rev = useMemo(() => {
    let atRisk = 0
    let excess = 0
    if (!revMonth) return { atRisk, excess }
    for (const pr of periodRows(rows, months, "Monthly", monthLabel(revMonth), asOf, th)) {
      if (isUnderRow(pr)) atRisk += rentalShare(pr.r.v, [revMonth], rental, counts)?.total ?? 0
      else if (isOverRow(pr, th)) excess += overRevenue(pr.r, rentalShare(pr.r.v, [revMonth], rental, counts)).amount ?? 0
    }
    return { atRisk, excess }
  }, [rows, months, revMonth, asOf, th, rental, counts])
  const lakh = (n: number) =>
    n >= 1e7 ? `₹${(n / 1e7).toFixed(2)} cr` : n >= 1e5 ? `₹${(n / 1e5).toFixed(2)} L` : `₹${formatIndian(Math.round(n))}`
  const withEst = rows.filter((r) => r.estKm)
  const totalEst = withEst.reduce((a, r) => a + (r.estKm ?? 0), 0)
  const kmWithEst = withEst.reduce((a, r) => a + r.v.distance.tracked_km, 0)
  const fleetAch = totalEst > 0 ? (kmWithEst / totalEst) * 100 : null
  const medAch = median(withEst.map((r) => r.achPct ?? 0))
  const under = rows.filter((r) => r.band === "Underutilized").length
  // Over-utilized = above meeting_to_pct (Exceeding estimate + Unusually high bands).
  const high = rows.filter((r) => r.band === "Unusually high").length
  const over = high + rows.filter((r) => r.band === "Exceeding estimate").length
  return (
    <div className="ins-kpis">
      <Kpi
        label="Average utilization achievement"
        value={fleetAch === null ? "—" : `${Math.round(fleetAch)}`}
        unit={fleetAch === null ? undefined : "%"}
        sub={fleetAch === null ? "Needs customer estimates" : `Fleet total · median vehicle ${Math.round(medAch ?? 0)}%`}
        tag={fleetAch === null ? "pending" : "estimate"}
      />
      <Kpi
        label="Underutilized vehicles"
        value={fleetAch === null ? "—" : String(under)}
        sub={`Below ${th.underutilized_below_pct}% of customer estimate`}
        tag={fleetAch === null ? "pending" : "estimate"}
      />
      <Kpi
        label="Overutilized vehicles"
        value={fleetAch === null ? "—" : String(over)}
        sub={`Above ${th.meeting_to_pct}% of customer estimate${fleetAch === null ? "" : ` · ${high} of them above ${th.unusually_high_above_pct}%`}`}
        tag={fleetAch === null ? "pending" : "estimate"}
      />
      <div className="kpi-box ins-rev-card">
        <div className="ins-rev-card-top">
          <span className="kpi-label">Revenue impact</span>
          <select
            className="ins-select"
            aria-label="Revenue impact month"
            value={revMonth ?? ""}
            onChange={(e) => setRevMonthSel(e.target.value)}
            disabled={!rentMonths.length}
          >
            {rentMonths.length === 0 && <option value="">No rental file</option>}
            {rentMonths.map((m) => (
              <option key={m} value={m}>
                {monthLabel(m)}
              </option>
            ))}
          </select>
        </div>
        <div className="ins-rev-card-boxes">
          <div className="ins-rev-card-box">
            <div className="ins-rev-card-num under">{revMonth ? lakh(rev.atRisk) : "—"}</div>
            <div className="kpi-sub">At risk (&lt; {th.underutilized_below_pct}%)</div>
          </div>
          <div className="ins-rev-card-box">
            <div className="ins-rev-card-num over">{revMonth ? lakh(rev.excess) : "—"}</div>
            <div className="kpi-sub">Excess (&gt; {th.meeting_to_pct}%)</div>
          </div>
        </div>
      </div>
    </div>
  )
}

export function UtilizationSection({
  rows,
  months,
  asOf,
  period,
  onPeriod,
  th,
  showType = true,
  fleet = [],
  rental = null,
  lifetime = {},
}: {
  rows: UtilRow[]
  months: string[]
  asOf: string | null
  period: Period
  onPeriod: (p: Period) => void
  th: InsightsThresholds
  /** Bus / Truck pill beside the plate: only on the Flagged tab (mixed types). */
  showType?: boolean
  /** Whole fleet (not type-filtered): a customer's vehicle count per month. */
  fleet?: InsightsVehicle[]
  /** Monthly rental income per customer (local file). */
  rental?: RentalIncome | null
  /** Lifetime vehicle count per customer (customer aggregation denominator). */
  lifetime?: Record<string, number>
}) {
  const series = useMemo(() => periodSeries(rows, months, period, asOf), [rows, months, period, asOf])
  const hasEst = series.some((p) => p.estKm > 0)
  const isLifetime = period === "Lifetime"
  // The chart picks the period the table below shows. Default: the latest
  // completed period (the running one only if nothing is complete yet).
  const [picked, setPicked] = useState<string | null>(null)
  useEffect(() => setPicked(null), [period])
  const defaultLabel = [...series].reverse().find((p) => !p.partial)?.label ?? series[series.length - 1]?.label ?? null
  const selLabel = isLifetime ? null : picked && series.some((p) => p.label === picked) ? picked : defaultLabel
  const selPoint = series.find((p) => p.label === selLabel) ?? null
  const selText = isLifetime ? "Lifetime" : selPoint ? `${selPoint.label}${selPoint.partial ? "* (in progress)" : ""}` : "—"
  // Clicking any bar (actual or estimate) picks its period. Kept in a ref so
  // the DOM listener below always sees the latest series and period.
  const onBarClick = (_curve: number, index: number) => {
    const p = series[index]
    if (!p) return
    if (isLifetime) {
      // Lifetime charts by month: switch to Monthly and keep the clicked month.
      pendingPick.current = p.label
      onPeriod("Monthly")
    } else setPicked(p.label)
  }
  const pendingPick = useRef<string | null>(null)
  const clickRef = useRef(onBarClick)
  clickRef.current = onBarClick
  // react-plotly's onClick is not wired up on the first render of the page
  // (only after a re-render), so listen for the click on the wrapper and
  // read the bar under the mouse from Plotly's hover data instead.
  const plotWrap = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = plotWrap.current
    if (!el) return
    const handler = () => {
      const gd = el.querySelector(".js-plotly-plot") as (HTMLElement & { _hoverdata?: { curveNumber: number; pointNumber: number }[] }) | null
      const pt = gd?._hoverdata?.[0]
      if (pt) clickRef.current(pt.curveNumber, pt.pointNumber)
    }
    el.addEventListener("click", handler)
    return () => el.removeEventListener("click", handler)
  }, [])
  // After the Lifetime → Monthly switch from a click, pick the clicked month
  // (runs after the reset above, so it wins).
  useEffect(() => {
    if (pendingPick.current) {
      setPicked(pendingPick.current)
      pendingPick.current = null
    }
  }, [period])

  const pRows = useMemo(
    () => (isLifetime || selLabel ? periodRows(rows, months, period, selLabel, asOf, th) : []),
    [rows, months, period, selLabel, asOf, th, isLifetime]
  )
  // Lowest achievement first; "Too little data" and no-estimate vehicles last.
  const tail = (r: { achPct: number | null; band: string }) => (r.band === "Too little data" ? 2 : r.achPct === null ? 1 : 0)
  const table = [...pRows].sort(
    (a, b) =>
      tail(a) - tail(b) ||
      (a.achPct ?? 0) - (b.achPct ?? 0) ||
      a.r.v.plate.localeCompare(b.r.v.plate)
  )
  const [custSel, setCustSel] = useState("All")
  const custOptions = [...new Set(table.map((r) => r.r.v.customer ?? "Unknown Customer"))].sort()
  const cust = custOptions.includes(custSel) ? custSel : "All"
  const byCust = table.filter((r) => cust === "All" || (r.r.v.customer ?? "Unknown Customer") === cust)
  const lowCount = byCust.filter((r) => r.lowData).length
  const [onlyLow, setOnlyLow] = useState(false)
  // Search: plate, customer, OEM, model or band contains the text.
  const [search, setSearch] = useState("")
  const q = search.trim().toLowerCase()
  const shown = byCust
    .filter((r) => !onlyLow || r.lowData)
    .filter(
      (r) => !q || [r.r.v.plate, r.r.v.customer, r.r.v.oem, r.r.v.vehicle_model, r.band].some((f) => (f ?? "").toLowerCase().includes(q))
    )
  // Section 2 (Revenue impact): under-utilization loss / over-utilization tables for
  // the month picked in its own Month / Year drop-downs, with their own filters.
  const [view, setView] = useState<"under" | "over">("under")
  const [revCustSel, setRevCustSel] = useState("All")
  const [revSearch, setRevSearch] = useState("")
  const rq = revSearch.trim().toLowerCase()
  // Month picked with the Month / Year drop-downs (own choice, not the chart's).
  // Default: last month in the rental file, else the latest completed month.
  const running = runningMonth(asOf)
  const doneMonths = months.filter((m) => m !== running)
  const defaultRevMonth =
    (rental?.last_month && months.includes(rental.last_month) ? rental.last_month : null) ??
    doneMonths[doneMonths.length - 1] ??
    months[months.length - 1] ??
    null
  const [revMonthSel, setRevMonthSel] = useState<string | null>(null)
  const revMonth = revMonthSel && months.includes(revMonthSel) ? revMonthSel : defaultRevMonth
  const revYears = [...new Set(months.map((m) => m.slice(0, 4)))]
  const revYear = revMonth ? revMonth.slice(0, 4) : revYears[revYears.length - 1]
  const revTable = useMemo(
    () =>
      revMonth
        ? periodRows(rows, months, "Monthly", monthLabel(revMonth), asOf, th).sort((a, b) => a.r.v.plate.localeCompare(b.r.v.plate))
        : [],
    [rows, months, revMonth, asOf, th]
  )
  const revCustOptions = [...new Set(revTable.map((r) => r.r.v.customer ?? "Unknown Customer"))].sort()
  const revCust = revCustOptions.includes(revCustSel) ? revCustSel : "All"
  const revByCust = revTable.filter((r) => revCust === "All" || (r.r.v.customer ?? "Unknown Customer") === revCust)
  const revShown = revByCust
    .filter(
      (r) => !rq || [r.r.v.plate, r.r.v.customer, r.r.v.oem, r.r.v.vehicle_model, r.band].some((f) => (f ?? "").toLowerCase().includes(rq))
    )
  const underPct = th.underutilized_below_pct
  const overPct = th.meeting_to_pct
  // Rental per vehicle for a month = customer's rental that month ÷ its vehicles
  // present that month (vehicles with data in the month, whole fleet). Months
  // with no rental for the customer in the file are left out.
  const periodMonths = revMonth ? [revMonth] : []
  const fleetCount = useMemo(() => fleetCountByMonth(fleet), [fleet])
  const rentalOf = (v: InsightsVehicle) => rentalShare(v, periodMonths, rental, fleetCount)
  const underRows = revShown
    .filter(isUnderRow)
    .map((pr) => {
      const rent = rentalOf(pr.r.v)
      return { pr, rent, amount: rent ? rent.total : null }
    })
    .sort((a, b) => (a.pr.achPct ?? 0) - (b.pr.achPct ?? 0) || a.pr.r.v.plate.localeCompare(b.pr.r.v.plate))
  const overRows = revShown
    .filter((pr) => isOverRow(pr, th))
    .map((pr) => {
      const rent = rentalOf(pr.r.v)
      return { pr, excessKm: pr.km - (pr.estKm ?? 0), rent, ...overRevenue(pr.r, rent) }
    })
    .sort((a, b) => b.excessKm - a.excessKm || a.pr.r.v.plate.localeCompare(b.pr.r.v.plate))
  // Revenue share panel: every customer for the month (not the table's
  // customer filter or search).
  const aggUnder = revTable.filter(isUnderRow).map((pr) => ({ pr, amount: rentalOf(pr.r.v)?.total ?? null }))
  const aggOver = revTable.filter((pr) => isOverRow(pr, th)).map((pr) => ({ pr, amount: overRevenue(pr.r, rentalOf(pr.r.v)).amount }))
  const underAmt = underRows.reduce((a, x) => a + (x.amount ?? 0), 0)
  const underNoRent = underRows.filter((x) => x.amount === null).length
  const lastRentMonth = rental?.last_month ?? null
  const pastRental = lastRentMonth !== null && periodMonths.some((m) => m > lastRentMonth)
  const overAmt = overRows.reduce((a, x) => a + (x.amount ?? 0), 0)
  const overNoRent = overRows.filter((x) => x.amount === null).length
  const rupees = (n: number) => `₹${formatIndian(Math.round(n))}`
  // "Customer rental ÷ vehicles" cell, shared by both rental tabs.
  const rentCell = (rent: ReturnType<typeof rentalOf>) => (
    <td
      style={{ textAlign: "right" }}
      title={
        rent
          ? rent.parts.map((p) => `${monthLabel(p.m)}: ${rupees(p.rent)} ÷ ${p.n} = ${rupees(p.share)}`).join("\n")
          : "No rental for this customer in the file for this period"
      }
    >
      {!rent ? <span className="muted">No rental</span> : rent.parts.length === 1 ? `${rupees(rent.parts[0].rent)} ÷ ${rent.parts[0].n}` : `${rent.parts.length} months`}
    </td>
  )
  const xs = series.map((p) => p.label + (p.partial ? "*" : ""))
  // Picked period: same colours as before, with a yellow outline on both bars.
  const SEL_LINE = "#facc15"
  const isSel = series.map((p) => !isLifetime && p.label === selLabel)

  return (
    <>
    <section className="ins-section" id="ins-utilization">
      <h2 className="ins-section-title">1 · Vehicle utilization: customer estimate vs actual</h2>

      <div className="panel">
        <PanelHead
          title="Customer estimated vs actual distance"
          right={
            <div className="customer-nav" style={{ marginBottom: 0 }}>
              {(["Monthly", "Quarterly", "Yearly", "Lifetime"] as Period[]).map((p) => (
                <button key={p} className={`seg-pill ${period === p ? "active" : ""}`} onClick={() => onPeriod(p)}>
                  {p}
                </button>
              ))}
              <span className="ins-help" tabIndex={0} aria-label="How to read this chart" style={{ marginLeft: "0.5rem" }}>
                ?
                <span className="ins-help-pop" role="tooltip">
                  <strong>How to read this chart</strong>
                  <span>Green = actual, grey = customer estimate (full month, or ÷ 30 × days for a part month).</span>
                  <span>% = achievement = actual km ÷ customer estimate × 100.</span>
                  <span className="ins-help-sub">Bands (by achievement %):</span>
                  <span>Underutilized: below {th.underutilized_below_pct}%</span>
                  <span>Below estimate: {th.underutilized_below_pct}% to under {th.meeting_from_pct}%</span>
                  <span>Meeting estimate: {th.meeting_from_pct}% to {th.meeting_to_pct}%</span>
                  <span>Exceeding estimate: over {th.meeting_to_pct}% up to {th.unusually_high_above_pct}%</span>
                  <span>Unusually high: over {th.unusually_high_above_pct}% (check the estimate or the vehicle)</span>
                  <span>Too little data: under {th.min_days_for_band} days of data · No customer estimate: none on file</span>
                  <span className="ins-help-sub">Example: estimate 10,000 km, actual 10,000 km = 100% = Meeting estimate; 12,000 km = 120% = Exceeding estimate.</span>
                  <span>Click a bar to show that period in the table below.</span>
                  {series.some((p) => p.partial) && <span>* = period still in progress.</span>}
                </span>
              </span>
            </div>
          }
        />
        <div ref={plotWrap}>
          {series.length === 0 ? (
            <Empty title="No distance in this range" />
          ) : (
            <Plot
              data={[
                {
                  type: "bar",
                  name: "Actual",
                  legendgroup: "actual",
                  showlegend: false,
                  x: xs,
                  y: series.map((p) => Math.round(p.actualKm)),
                  marker: {
                    color: "#5cb030",
                    line: { color: isSel.map((x) => (x ? SEL_LINE : "rgba(0,0,0,0)")), width: isSel.map((x) => (x ? 3 : 0)) },
                  },
                  customdata: series.map((p) =>
                    p.partial && period === "Monthly" ? "" : `<br>${p.lowData.length} vehicles - less than ${LOW_RUN_DAYS} days running`
                  ),
                  hovertemplate: "%{x}<br>Actual <b>%{y:,.0f} km</b>%{customdata}<extra></extra>",
                },
                ...(hasEst
                  ? [
                      {
                        type: "bar" as const,
                        name: "Customer estimate",
                        legendgroup: "estimate",
                        showlegend: false,
                        x: xs,
                        y: series.map((p) => Math.round(p.estKm)),
                        marker: {
                          color: "rgba(148,163,184,0.45)",
                          line: { color: isSel.map((x) => (x ? SEL_LINE : "#64748b")), width: isSel.map((x) => (x ? 3 : 1)) },
                        },
                        hovertemplate: "%{x}<br>Customer estimate <b>%{y:,.0f} km</b><extra></extra>",
                      },
                    ]
                  : []),
                // Legend-only entries: Plotly draws a legend swatch from a trace's first bar,
                // so the selected month's yellow outline leaked into it. These have no points
                // and come after the bars (bar click indexes stay the same).
                ...[
                  { name: "Actual", group: "actual", color: "#5cb030", line: "rgba(0,0,0,0)", width: 0 },
                  ...(hasEst ? [{ name: "Customer estimate", group: "estimate", color: "rgba(148,163,184,0.45)", line: "#64748b", width: 1 }] : []),
                ].map((l) => ({
                  type: "scatter" as const,
                  mode: "markers" as const,
                  name: l.name,
                  legendgroup: l.group,
                  x: [null],
                  y: [null],
                  hoverinfo: "skip" as const,
                  marker: { symbol: "square", size: 13, color: l.color, line: { color: l.line, width: l.width } },
                })),
              ]}
              layout={{
                ...PLOT_LAYOUT_BASE,
                height: 320,
                dragmode: false, // no drag-to-zoom (a slightly moved click zoomed in)
                barmode: "group",
                margin: { l: 70, r: 20, t: 30, b: 40 },
                showlegend: hasEst,
                legend: { orientation: "h", x: 0, y: 1.12 },
                yaxis: { title: { text: "km" }, tickformat: ",.0f", gridcolor: GRID, zeroline: false, fixedrange: true },
                xaxis: { gridcolor: GRID, fixedrange: true },
                annotations: hasEst
                  ? series
                      .filter((p) => p.achPct !== null)
                      .map((p) => ({
                        x: p.label + (p.partial ? "*" : ""),
                        y: Math.max(p.actualKm, p.estKm),
                        text: `<b>${Math.round(p.achPct ?? 0)}%</b>`,
                        showarrow: false,
                        yshift: 12,
                        font: { size: 11 },
                      }))
                  : [],
              }}
              config={{ responsive: true, displayModeBar: false }}
              style={{ width: "100%", cursor: "pointer" }}
              useResizeHandler
            />
          )}
        </div>

        <div className="ins-period-head">
          <div>
            <span className="ins-panel-title">
              Vehicle-wise distance comparison · {selText} · {table.length} vehicles
            </span>
            {isLifetime && (
              <span className="ins-panel-note">
                Every month in the data ({months.length ? `${monthLabel(months[0])} – ${monthLabel(months[months.length - 1])}` : "—"}). Pick Monthly, Quarterly or Yearly, or click a bar, to see one period.
              </span>
            )}
          </div>
          <div className="ins-head-actions">
            <button
              className={`seg-pill ${onlyLow ? "active" : ""}`}
              onClick={() => setOnlyLow((x) => !x)}
              title={`Vehicles with a completed month under ${LOW_RUN_DAYS} running days in this period (the running month is left out)`}
            >
              Only &lt; {LOW_RUN_DAYS} running days ({lowCount})
            </button>
            <CustomerFilter value={cust} options={custOptions} onChange={setCustSel} />
            <div className="ins-table-search">
              <TableSearch value={search} onChange={setSearch} shown={shown.length} total={table.length} />
            </div>
          </div>
        </div>
        <div className="table-container ins-dist-table" style={{ maxHeight: 420 }}>
          <table className="ins-table">
            <thead>
              <tr>
                <th>Vehicle</th>
                <th>Customer · OEM</th>
                <th style={{ textAlign: "right" }}>Current odo</th>
                <th style={{ textAlign: "right" }}>Actual km</th>
                <th style={{ textAlign: "right" }}>Customer estimate</th>
                <th style={{ textAlign: "right" }}>Variance</th>
                <th style={{ textAlign: "right" }}>Achievement</th>
                <th>Band</th>
                <th style={{ textAlign: "right" }}>Running days</th>
                <th>Data notes</th>
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 && (
                <tr>
                  <td colSpan={10} className="muted" style={{ textAlign: "center", padding: "1rem" }}>
                    {table.length === 0 ? "No vehicles in this period." : "No vehicles match the search or filter."}
                  </td>
                </tr>
              )}
              {shown.map((pr) => {
                const r = pr.r
                const v = r.v
                return (
                  <tr key={v.plate}>
                    <td className="plate-cell">
                      {v.plate}{" "}
                      {showType && <span className={`type-pill ${v.vehicle_type === "Truck" ? "truck" : "bus"}`}>{v.vehicle_type}</span>}
                      {pr.lowData && <span className="ins-lowchip" title={`A completed month in this period with under ${LOW_RUN_DAYS} running days. Still counted in achievement.`}>Low data</span>}
                    </td>
                    <td>
                      {v.customer} <span className="muted">· {v.oem ?? "OEM not on file"}</span>
                    </td>
                    <td style={{ textAlign: "right" }}>{v.odometer.current_km === null ? "—" : `${formatIndian(v.odometer.current_km)} km`}</td>
                    <td style={{ textAlign: "right", fontWeight: 600 }}>{formatIndian(Math.round(pr.km))} km</td>
                    <td style={{ textAlign: "right" }} title={r.kmPerMonth !== null ? `${formatIndian(r.kmPerMonth)} km/month (${r.source === "entered" ? "typed here, not saved" : "config file"}) · full months at km/month, part months ÷ ${PART_MONTH_DAYS} × days` : undefined}>
                      {pr.estKm === null ? "—" : `${formatIndian(Math.round(pr.estKm))} km`}
                    </td>
                    <td style={{ textAlign: "right" }}>{pr.varianceKm === null ? "—" : `${formatIndian(Math.round(pr.varianceKm))} km`}</td>
                    <td style={{ textAlign: "right", fontWeight: 700 }}>{pr.achPct === null ? "—" : `${pr.achPct.toFixed(1)}%`}</td>
                    <td>
                      <Chip text={pr.band} color={BAND_COLOR[pr.band]} />
                    </td>
                    <td style={{ textAlign: "right" }}>{pr.coveredDays ? `${pr.runDays} of ${pr.coveredDays}` : pr.runDays}</td>
                    <td className="ins-wrap">
                      <div className="ins-notes-scroll">{v.notes.length ? v.notes.join("; ") : "—"}</div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="panel">
        <CustomerAggregation rows={table} periodText={selText} showType={showType} lifetime={lifetime} />
      </div>
    </section>

    <section className="ins-section" id="ins-revenue">
      <h2 className="ins-section-title">2 · Revenue impact</h2>
      <div className="panel">
        <PanelHead
          title="Revenue of under- and over-utilized vehicles"
          right={
            <div className="customer-nav" style={{ marginBottom: 0 }}>
              {(
                [
                  ["under", `Under-utilization loss (< ${underPct}%)`],
                  ["over", `Over-utilization (> ${overPct}%)`],
                ] as const
              ).map(([k, label]) => (
                <button key={k} className={`seg-pill ${view === k ? "active" : ""}`} onClick={() => setView(k)}>
                  {label}
                </button>
              ))}
            </div>
          }
        />
        <div className="ins-period-head">
          <div>
            <span className="ins-panel-title">
              {view === "under" ? <>Under-utilization loss · {underRows.length} vehicles</> : <>Over-utilization · {overRows.length} vehicles</>}
            </span>
            {view === "under" && (
              <span className="ins-panel-note">
                Rental at risk <b>{rupees(underAmt)}</b>
                {underNoRent > 0 && ` (${underNoRent} vehicle${underNoRent === 1 ? "" : "s"} with no rental in the file for this period)`}
                {!rental && " · rental income file not found"}
                {pastRental && ` · rental file runs to ${monthLabel(lastRentMonth as string)}`}
              </span>
            )}
            {view === "over" && (
              <span className="ins-panel-note">
                Excess KM revenue <b>{rupees(overAmt)}</b>
                {overNoRent > 0 && ` (${overNoRent} vehicle${overNoRent === 1 ? "" : "s"} with no rental in the file for this period)`}
                {!rental && " · rental income file not found"}
                {pastRental && ` · rental file runs to ${monthLabel(lastRentMonth as string)}`}
              </span>
            )}
          </div>
          <div className="ins-head-actions">
            <select
              className="ins-select ins-table-cust"
              aria-label="Month"
              value={revMonth ?? ""}
              onChange={(e) => setRevMonthSel(e.target.value)}
            >
              {months
                .filter((m) => m.startsWith(revYear ?? ""))
                .map((m) => (
                  <option key={m} value={m}>
                    {monthLabel(m).slice(0, 3)}
                  </option>
                ))}
            </select>
            <select
              className="ins-select ins-table-cust"
              aria-label="Year"
              value={revYear ?? ""}
              onChange={(e) => {
                const ms = months.filter((m) => m.startsWith(e.target.value))
                const same = ms.find((m) => m.slice(5) === revMonth?.slice(5))
                setRevMonthSel(same ?? ms[ms.length - 1] ?? null)
              }}
            >
              {revYears.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
            <CustomerFilter value={revCust} options={revCustOptions} onChange={setRevCustSel} />
            <div className="ins-table-search">
              <TableSearch value={revSearch} onChange={setRevSearch} shown={view === "under" ? underRows.length : overRows.length} total={revTable.length} />
            </div>
          </div>
        </div>
        {view === "under" && (
          <div className="table-container ins-dist-table ins-rev-table" style={{ maxHeight: 368 }}>
            <table className="ins-table">
              <thead>
                <tr>
                  <th>Vehicle</th>
                  <th>Customer · OEM</th>
                  <th style={{ textAlign: "right" }}>Actual km</th>
                  <th style={{ textAlign: "right" }}>Customer estimate</th>
                  <th style={{ textAlign: "right" }}>Achievement</th>
                  <th style={{ textAlign: "right" }}>Customer rental ÷ vehicles</th>
                  <th style={{ textAlign: "right" }}>Rental at risk</th>
                </tr>
              </thead>
              <tbody>
                {underRows.length === 0 && (
                  <tr>
                    <td colSpan={7} className="muted" style={{ textAlign: "center", padding: "1rem" }}>
                      No vehicle below {underPct}% in this period{rq || revCust !== "All" ? " for this search or filter" : ""}.
                    </td>
                  </tr>
                )}
                {underRows.map(({ pr, rent, amount }) => {
                  const v = pr.r.v
                  return (
                    <tr key={v.plate}>
                      <td className="plate-cell">
                        {v.plate}{" "}
                        {showType && <span className={`type-pill ${v.vehicle_type === "Truck" ? "truck" : "bus"}`}>{v.vehicle_type}</span>}
                        {pr.lowData && <span className="ins-lowchip" title={`A completed month in this period with under ${LOW_RUN_DAYS} running days.`}>Low data</span>}
                      </td>
                      <td>
                        {v.customer} <span className="muted">· {v.oem ?? "OEM not on file"}</span>
                      </td>
                      <td style={{ textAlign: "right" }}>{formatIndian(Math.round(pr.km))} km</td>
                      <td style={{ textAlign: "right" }}>{formatIndian(Math.round(pr.estKm ?? 0))} km</td>
                      <td style={{ textAlign: "right" }}>{pr.achPct === null ? "—" : `${pr.achPct.toFixed(1)}%`}</td>
                      {rentCell(rent)}
                      <td style={{ textAlign: "right", fontWeight: 700 }}>{amount === null ? "—" : rupees(amount)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        {view === "over" && (
          <div className="table-container ins-dist-table ins-rev-table" style={{ maxHeight: 368 }}>
            <table className="ins-table">
              <thead>
                <tr>
                  <th>Vehicle</th>
                  <th>Customer · OEM</th>
                  <th style={{ textAlign: "right" }}>Actual km</th>
                  <th style={{ textAlign: "right" }}>Customer estimate</th>
                  <th style={{ textAlign: "right" }}>Achievement</th>
                  <th>Band</th>
                  <th style={{ textAlign: "right" }}>Excess km over estimate</th>
                  <th style={{ textAlign: "right" }}>Customer rental ÷ vehicles</th>
                  <th style={{ textAlign: "right" }}>₹ per estimated km</th>
                  <th style={{ textAlign: "right" }}>Excess KM Revenue</th>
                </tr>
              </thead>
              <tbody>
                {overRows.length === 0 && (
                  <tr>
                    <td colSpan={10} className="muted" style={{ textAlign: "center", padding: "1rem" }}>
                      No vehicle above {overPct}% in this period{rq || revCust !== "All" ? " for this search or filter" : ""}.
                    </td>
                  </tr>
                )}
                {overRows.map(({ pr, excessKm, rent, estRate, amount }) => {
                  const v = pr.r.v
                  return (
                    <tr key={v.plate}>
                      <td className="plate-cell">
                        {v.plate}{" "}
                        {showType && <span className={`type-pill ${v.vehicle_type === "Truck" ? "truck" : "bus"}`}>{v.vehicle_type}</span>}
                        {pr.lowData && <span className="ins-lowchip" title={`A completed month in this period with under ${LOW_RUN_DAYS} running days.`}>Low data</span>}
                      </td>
                      <td>
                        {v.customer} <span className="muted">· {v.oem ?? "OEM not on file"}</span>
                      </td>
                      <td style={{ textAlign: "right" }}>{formatIndian(Math.round(pr.km))} km</td>
                      <td style={{ textAlign: "right" }}>{formatIndian(Math.round(pr.estKm ?? 0))} km</td>
                      <td style={{ textAlign: "right" }}>{pr.achPct === null ? "—" : `${pr.achPct.toFixed(1)}%`}</td>
                      <td>
                        <Chip text={pr.band} color={BAND_COLOR[pr.band]} />
                      </td>
                      <td style={{ textAlign: "right", fontWeight: 600 }}>{formatIndian(Math.round(excessKm))} km</td>
                      {rentCell(rent)}
                      <td style={{ textAlign: "right" }}>{estRate === null ? "—" : `₹${estRate.toFixed(2)}`}</td>
                      <td style={{ textAlign: "right", fontWeight: 700 }}>{amount === null ? "—" : rupees(amount)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="panel">
        <RevenueAggregation
          under={aggUnder}
          over={aggOver}
          periodText={revMonth ? monthLabel(revMonth) : "—"}
          showType={showType}
          lifetime={lifetime}
          underLabel={`Under-utilization (< ${underPct}%)`}
          overLabel={`Over-utilization (> ${overPct}%)`}
        />
      </div>
    </section>
    </>
  )
}
