import { useState } from "react"
import type { DegradationBaseline, InsightsThresholds, InsightsVehicle } from "../../api/insights"
import type { CustomerName } from "../../api/types"
import Plot from "../../plotly-shim"
import { ALL_CUSTOMERS, CUSTOMER_COLORS, PLOT_LAYOUT_BASE } from "../CustomerCharts/colors"
import { formatIndian } from "../KpiCards"
import { mean } from "./calc"
import { Empty, Kpi, PanelHead, Tag } from "./ui"

const GRID = "rgba(148,163,184,0.18)"

function colorOf(c: string | null): string {
  return CUSTOMER_COLORS[(c ?? "") as CustomerName] ?? "#64748b"
}

/** Vehicles without a credible SoH, grouped by customer and reason. Shown at
 * the very bottom of the Insights page, collapsed until clicked. */
export function NotRatedPanel({ vehicles }: { vehicles: InsightsVehicle[] }) {
  const unrated = vehicles.filter((v) => !v.battery.soh_credible)
  const groups = new Map<string, { customer: string; n: number; reason: string }>()
  for (const v of unrated) {
    const key = `${v.customer}|${v.battery.unrated_reason}`
    const g = groups.get(key) ?? { customer: v.customer ?? "—", n: 0, reason: v.battery.unrated_reason ?? "" }
    g.n += 1
    groups.set(key, g)
  }
  return (
    <details className="panel ins-collapse">
      <summary className="ins-collapse-summary">
        <span className="ins-collapse-arrow" aria-hidden="true">▸</span>
        <span className="ins-collapse-text">
          <span className="ins-panel-title">Not rated · {unrated.length} vehicles</span>
          <span className="ins-panel-note">No credible battery SoH. Shown separately, never counted as healthy. Click to expand.</span>
        </span>
        <Tag kind="measured" />
      </summary>
      {unrated.length === 0 ? (
        <Empty title="Every vehicle in this filter reports a credible SoH" />
      ) : (
        <div className="table-container" style={{ maxHeight: 360 }}>
          <table className="ins-table">
            <thead>
              <tr>
                <th>Customer</th>
                <th style={{ textAlign: "right" }}>Vehicles</th>
                <th>Why not rated</th>
              </tr>
            </thead>
            <tbody>
              {[...groups.values()]
                .sort((a, b) => b.n - a.n)
                .map((g) => (
                  <tr key={`${g.customer}|${g.reason}`}>
                    <td style={{ fontWeight: 600 }}>{g.customer}</td>
                    <td style={{ textAlign: "right" }}>{g.n}</td>
                    <td className="ins-wrap">{g.reason}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      )}
    </details>
  )
}

/** Battery inspection card: the count, plus a ▾ button that opens the list of
 * those vehicles (worst first) with their actual vs expected SoH drop. */
function InspectionKpi({ label, vehicles, sub }: { label: string; vehicles: InsightsVehicle[]; sub: string }) {
  const [open, setOpen] = useState(false)
  const list = [...vehicles].sort((a, b) => (b.battery.excess_over_expected_pct ?? 0) - (a.battery.excess_over_expected_pct ?? 0))
  return (
    <Kpi
      label={`Battery inspection · ${label}`}
      value={String(vehicles.length)}
      sub={sub}
      tag="pending"
      valueExtra={
        list.length > 0 ? (
          <button
            type="button"
            className="ins-kpi-drop-btn"
            aria-expanded={open}
            title={open ? "Hide vehicles" : "Show vehicles"}
            onClick={() => setOpen((o) => !o)}
          >
            {open ? "▴" : "▾"}
          </button>
        ) : null
      }
    >
      {open && list.length > 0 && (
        <div className="ins-kpi-drop-list">
          <table>
            <thead>
              <tr>
                <th>Vehicle</th>
                <th>Odometer</th>
                <th>Drop</th>
                <th>Expected</th>
                <th>Above</th>
              </tr>
            </thead>
            <tbody>
              {list.map((v) => (
                <tr key={v.plate} title={`${v.plate} · ${v.customer} · SoH ${v.battery.soh_pct}%`}>
                  <td style={{ fontWeight: 600 }}>
                    {v.plate} <span className="muted">· {v.customer}</span>
                  </td>
                  <td>{v.odometer.current_km === null ? "—" : `${formatIndian(Math.round(v.odometer.current_km))} km`}</td>
                  <td>{v.battery.degradation_pts?.toFixed(1)}%</td>
                  <td>{v.battery.expected_degradation_pts?.toFixed(1)}%</td>
                  <td style={{ color: "var(--color-bottom)", fontWeight: 700 }}>+{Math.round(v.battery.excess_over_expected_pct ?? 0)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Kpi>
  )
}

/** SoH axis ticks from the bottom of the range up to 100% (never above). */
function sohTicks(yMin: number): number[] {
  const span = 100 - yMin
  const step = span <= 3 ? 0.5 : span <= 10 ? 1 : span <= 25 ? 5 : 10
  const out: number[] = []
  for (let t = 100; t >= yMin - 1e-9; t -= step) out.push(Math.round(t * 10) / 10)
  return out.reverse()
}

/** Battery degradation vs distance for one vehicle type: current SoH (100% at
 * the top) against odometer, one colour per customer, and the dotted line at
 * the expected drop + the inspection margin. Generic-SoH vehicles (e.g. Juleh)
 * are drawn as diamonds and shown only. */
function DegradationChart({
  title,
  vehicles,
  baseline,
  th,
  total,
}: {
  title: string
  /** Vehicles of this type in the filter (rated or not): the "of N" count. */
  total: number
  vehicles: InsightsVehicle[]
  baseline: DegradationBaseline | null
  th: InsightsThresholds
}) {
  const onChart = (v: InsightsVehicle) => v.odometer.current_km !== null && v.battery.soh_pct !== null
  const pts = vehicles.filter(onChart)
  const customers = ALL_CUSTOMERS.filter((c) => pts.some((v) => v.customer === c))
  const xMax = Math.max(1, ...pts.map((v) => v.odometer.current_km ?? 0)) * 1.05
  const base = baseline && vehicles.some((v) => v.battery.degradation_pts !== null) ? baseline : null
  const over = 1 + th.inspection_excess_pct / 100
  const yMin = Math.floor(Math.min(99, ...pts.map((v) => v.battery.soh_pct as number), ...(base ? [100 - (xMax / base.km_per_pt) * over] : [])) - 1)
  const lower = title.toLowerCase()
  // Customers hidden with a legend click: the plotted count follows the legend.
  const [hidden, setHidden] = useState<string[]>([])
  const plotted = pts.filter((v) => !hidden.includes(v.customer ?? "")).length
  return (
    <div className="panel" style={{ flex: "1 1 480px" }}>
      <PanelHead
        title={`Battery degradation vs distance · ${title}`}
        note={
          base
            ? `1% per ${formatIndian(Math.round(base.km_per_pt))} km (average of ${base.n} ${lower}). Points below the dotted line (${th.inspection_excess_pct}% more than the expected drop) = inspection. ◆ = generic SoH field: shown only.`
            : pts.length
              ? `No ${lower} with a BMS SoH drop and a trusted odometer to set the expected drop. ◆ = generic SoH field: shown only.`
              : undefined
        }
      />
      {pts.length === 0 ? (
        <Empty title={`No ${lower} in this filter report a credible SoH`} />
      ) : (
        <Plot
          data={[
            ...customers.map((c) => {
              const cp = pts.filter((v) => v.customer === c)
              return {
                type: "scatter" as const,
                mode: "markers" as const,
                name: c,
                // Stable id: keeps a legend click / double-click across re-renders (uirevision).
                uid: `soh-${title}-${c}`,
                x: cp.map((v) => v.odometer.current_km),
                y: cp.map((v) => v.battery.soh_pct),
                marker: {
                  size: 10,
                  color: colorOf(c),
                  symbol: cp.map((v) => (v.battery.soh_generic ? "diamond" : v.odometer.trusted ? "circle" : "circle-open")),
                  line: { width: 1.5, color: cp.map((v) => (v.odometer.trusted ? "#ffffff" : colorOf(c))) },
                },
                customdata: cp.map((v) => [
                  v.plate,
                  v.battery.soh_pct,
                  v.battery.expected_degradation_pts ?? "—",
                  v.battery.excess_over_expected_pct === null
                    ? "—"
                    : `${v.battery.excess_over_expected_pct >= 0 ? "+" : ""}${v.battery.excess_over_expected_pct}%`,
                  (v.battery.soh_generic
                    ? "<br><i>Generic SoH field (not BMS): shown, but no degradation, km per 1% or inspection</i>"
                    : "") + (v.odometer.trusted ? "" : "<br><i>Odometer not trusted: left out of km per 1% and inspection</i>"),
                  v.battery.degradation_pts ?? (v.battery.soh_pct !== null ? Math.max(0, 100 - v.battery.soh_pct).toFixed(1) : "—"),
                ]),
                hovertemplate:
                  "<b>%{customdata[0]}</b><br>SoH <b>%{y:.1f}%</b> · drop %{customdata[5]}%<br>%{x:,.0f} km · expected drop %{customdata[2]}% · %{customdata[3]} vs expected%{customdata[4]}<extra></extra>",
              }
            }),
            ...(base
              ? [
                  {
                    type: "scatter" as const,
                    mode: "lines" as const,
                    name: `+${th.inspection_excess_pct}% (inspection)`,
                    uid: `soh-${title}-inspection`,
                    x: [0, xMax],
                    y: [100, 100 - (xMax / base.km_per_pt) * over],
                    line: { color: "#dc2626", width: 1.5, dash: "dot" as const },
                    hoverinfo: "skip" as const,
                  },
                ]
              : []),
          ]}
          layout={{
            ...PLOT_LAYOUT_BASE,
            height: 340,
            // No drag-to-zoom: a click with a slight mouse movement zoomed in.
            dragmode: false,
            // Keeps legend show / hide choices when the page re-renders (period, filters).
            uirevision: `soh-${title}`,
            margin: { l: 60, r: 20, t: 10, b: 50 },
            legend: { orientation: "h", x: 0, y: 1.04, yanchor: "bottom", itemclick: "toggle", itemdoubleclick: "toggleothers" },
            // "N plotted of M" at the right end of the legend row.
            annotations: [
              {
                text: `${plotted} plotted of ${total}`,
                xref: "paper",
                yref: "paper",
                x: 1,
                y: 1.04,
                xanchor: "right",
                yanchor: "bottom",
                showarrow: false,
                font: { size: 12, color: "#94a3b8" },
              },
            ],
            xaxis: { title: { text: "Current odometer (km)" }, tickformat: ",.0f", rangemode: "tozero", gridcolor: GRID, zeroline: false, fixedrange: true },
            // Range runs to 100.5 only as headroom so 100% markers aren't cut
            // off; ticks stop at 100 because SoH can't exceed 100%.
            yaxis: { title: { text: "Current SoH (%)" }, ticksuffix: "%", range: [yMin, 100.5], tickmode: "array", tickvals: sohTicks(yMin), gridcolor: GRID, zeroline: false, fixedrange: true },
          }}
          config={{ responsive: true, displayModeBar: false }}
          style={{ width: "100%" }}
          useResizeHandler
          onUpdate={(fig: { data: { name?: string; visible?: boolean | string }[] }) => {
            const names = fig.data.filter((d) => d.visible === "legendonly").map((d) => d.name ?? "")
            setHidden((prev) => (prev.length === names.length && prev.every((n) => names.includes(n)) ? prev : names))
          }}
        />
      )}
    </div>
  )
}

export function BatterySection({
  vehicles,
  fleet,
  baselines,
  th,
}: {
  vehicles: InsightsVehicle[]
  fleet: InsightsVehicle[]
  baselines: DegradationBaseline[]
  th: InsightsThresholds & { critical_soh_below_pct?: number }
}) {
  const rated = vehicles.filter((v) => v.battery.soh_credible)
  const anyInitial = rated.some((v) => !v.battery.initial_soh_assumed)
  // Km per 1% battery degradation, per vehicle type: always the whole fleet
  // (the same backend baseline the inspection check uses), whatever the tab
  // or filter. Per vehicle = odometer km ÷ SoH points lost (BMS SoH, trusted
  // odometer above the minimum, drop above 0); card = simple average.
  const kmPerPt = (type: "Bus" | "Truck") => {
    const b = baselines.find((x) => x.vehicle_type === type)
    return { n: b?.n ?? 0, value: b ? b.km_per_pt : null }
  }
  const baseOf = (type: string) => baselines.find((b) => b.vehicle_type === type)
  const busKm = kmPerPt("Bus")
  const truckKm = kmPerPt("Truck")
  const inspectOf = (type: "Bus" | "Truck") => rated.filter((v) => v.vehicle_type === type && v.battery.inspection_advised)
  const inspectBus = inspectOf("Bus")
  const inspectTruck = inspectOf("Truck")
  const bars = [...rated].sort((a, b) => (a.battery.soh_pct ?? 0) - (b.battery.soh_pct ?? 0))

  return (
    <>
      <section className="ins-section" id="ins-battery">
        <h2 className="ins-section-title">3 · Battery health &amp; degradation</h2>
        <p className="ins-section-sub">
          Degradation = initial SoH − current SoH.{" "}
          {anyInitial ? "Initial SoH is used where it is on file; " : "Initial SoH is not on file, so "}
          100% is assumed otherwise and the result is labelled an estimate.
        </p>

        {/* Three cards per vehicle type: buses on the first row, trucks on the second. */}
        {(
          [
            ["Bus", "Buses", busKm, inspectBus],
            ["Truck", "Trucks", truckKm, inspectTruck],
          ] as const
        ).map(([type, label, k, inspect]) => {
          const ratedOfType = rated.filter((v) => v.vehicle_type === type)
          const avg = mean(ratedOfType.map((v) => v.battery.soh_pct ?? 0))
          const genericOfType = ratedOfType.filter((v) => v.battery.soh_generic).length
          const lower = label.toLowerCase()
          // Customers whose vehicles are in each average.
          const custs = (vs: InsightsVehicle[]) => [...new Set(vs.map((v) => v.customer ?? "Unknown Customer"))].sort().join(", ")
          const sohCusts = custs(ratedOfType)
          const kmCusts = custs(fleet.filter((v) => v.vehicle_type === type && v.battery.soh_credible && v.battery.km_per_pt !== null))
          return (
            <div className="ins-kpis" key={type}>
              <Kpi
                label={`Average battery SoH · ${label}`}
                value={avg === null ? "—" : avg.toFixed(1)}
                unit={avg === null ? undefined : "%"}
                sub={sohCusts ? `Customers: ${sohCusts}` : `No ${lower} with a SoH reading`}
                tag="measured"
              />
              <Kpi
                label={`Km per 1% Battery Degradation · ${label}`}
                value={k.value === null ? "—" : formatIndian(Math.round(k.value))}
                unit={k.value === null ? undefined : "km"}
                sub={
                  k.value === null
                    ? genericOfType === ratedOfType.length && genericOfType > 0
                      ? `Needs a BMS SoH reading; the generic SoH field gives no degradation`
                      : `No rated ${lower} with a trusted odometer above ${formatIndian(th.min_odometer_for_km_per_pt ?? 40000)} km and degradation`
                    : `Customers: ${kmCusts}`
                }
                tag="estimate"
              />
              <InspectionKpi
                label={label}
                vehicles={inspect}
                sub={(() => {
                  const b = baseOf(type)
                  return b
                    ? `SoH drop ${th.inspection_excess_pct}%+ above expected · expected = odometer ÷ ${formatIndian(Math.round(b.km_per_pt))} km per 1% (all ${lower})`
                    : `Needs ${lower} with a BMS SoH drop and a trusted odometer`
                })()}
              />
            </div>
          )
        })}

        {rated.length === 0 ? (
          <div className="panel">
            <Empty title="No vehicle in this filter reports a credible SoH">See "Not rated" below for the reason per customer.</Empty>
          </div>
        ) : (
          // Buses and trucks side by side (like the mileage chart), each with
          // its own axes and its own expected-drop line.
          <div className="ins-grid-2">
            {(["Bus", "Truck"] as const).filter((type) => vehicles.some((v) => v.vehicle_type === type)).map((type) => (
              <DegradationChart
                key={type}
                title={type === "Bus" ? "Buses" : "Trucks"}
                vehicles={rated.filter((v) => v.vehicle_type === type)}
                total={vehicles.filter((v) => v.vehicle_type === type).length}
                baseline={baseOf(type) ?? null}
                th={th}
              />
            ))}
          </div>
        )}

      </section>

      <section className="ins-section" id="ins-life">
        <h2 className="ins-section-title">4 · Battery life estimation</h2>
        <p className="ins-section-sub">
          Remaining useful life, predicted SoH and a replacement timeline are model-based estimates. They are withheld until each
          battery has enough stored SoH history, so no number here is a guess.
        </p>
        <div className="panel">
          <PanelHead
            title="Estimates not available yet"
            note={`${rated.length} vehicles have a credible current SoH; 0 have stored SoH history.`}
            right={<Tag kind="pending" />}
          />
          <ol className="ins-steps">
            <li>Store every SoH reading (append-only) instead of overwriting the latest value.</li>
            <li>After 30 days of validated readings per battery: a low-confidence degradation rate per month.</li>
            <li>After 90 days: predicted SoH at 6 months, remaining life and a replacement window with a confidence grade.</li>
            <li>12-month predictions after 180 days. An end-of-life SoH threshold per OEM is also needed (not on file).</li>
          </ol>
          {rated.length > 0 && (
            <div className="table-container" style={{ maxHeight: 340 }}>
              <table className="ins-table">
                <thead>
                  <tr>
                    <th>Vehicle</th>
                    <th style={{ textAlign: "right" }}>Current SoH</th>
                    <th style={{ textAlign: "right" }}>Odometer</th>
                    <th style={{ textAlign: "right" }}>Degradation</th>
                  </tr>
                </thead>
                <tbody>
                  {bars.map((v) => (
                    <tr key={v.plate}>
                      <td className="plate-cell">{v.plate}</td>
                      <td style={{ textAlign: "right", fontWeight: 700 }}>
                        {v.battery.soh_pct?.toFixed(1)}%
                      </td>
                      <td style={{ textAlign: "right" }}>{v.odometer.current_km === null ? "—" : `${formatIndian(v.odometer.current_km)} km`}</td>
                      <td style={{ textAlign: "right" }}>
                        {/* Generic-SoH vehicles have no backend degradation: show 100% − SoH here (display only). */}
                        {v.battery.degradation_pts !== null
                          ? `${v.battery.degradation_pts.toFixed(1)}%`
                          : v.battery.soh_pct !== null
                            ? `${Math.max(0, 100 - v.battery.soh_pct).toFixed(1)}%`
                            : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="ins-panel-note" style={{ padding: "0.6rem 1.25rem" }}>Degradation = 100% − current SoH (initial SoH is not on file, so 100% is assumed).</p>
        </div>
      </section>
    </>
  )
}
