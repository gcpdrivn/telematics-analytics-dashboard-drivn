import { useCallback, useMemo, useState } from "react"
import Plot from "../../plotly-shim"
import type { CrosstabCustomer, SohOdometerPoint, SohOdometerResponse } from "../../api/types"
import { ALL_CUSTOMERS, CUSTOMER_COLORS, PLOT_LAYOUT_BASE } from "./colors"
import { TableSearch, matchesSearch } from "./TableSearch"
import { LastGoodOdometerTag } from "../LastGoodOdometerTag"

type VehicleType = "Bus" | "Truck"

// Readings that can't be real (device fault), left off the chart entirely so
// one bad point doesn't stretch the axis: SoH below 50% or an odometer of
// 10 lakh km or more. Same limits as backend/metrics.py's
// SOH_MIN_PLAUSIBLE_PCT and SOH_ODOMETER_MAX_PLAUSIBLE_KM.
const isDeviceFault = (r: SohOdometerPoint) => r.soh_pct < 50 || r.odometer_km >= 1_000_000

function formatIst(iso: string | null): string {
  if (!iso) return "—"
  return new Date(iso).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit",
  })
}

/** Latest SoH vs latest live odometer, one point per vehicle: EV Buses and
 * Trucks side by side (like Energy Efficiency vs Odometer), each with its own
 * axes. Filtered by the page's customer filter; clicking a legend entry
 * hides/shows a customer (double-click isolates it). Circle = bus, diamond =
 * truck; a hollow marker is a flagged reading -- hover says why. */
export function SohOdometerChart({ data, customer }: { data: SohOdometerResponse; customer: CrosstabCustomer }) {
  const [showTable, setShowTable] = useState(false)

  const matches = (r: { customer: string }) => customer === "All" || r.customer === customer

  const points = useMemo(() => data.rows.filter((r) => matches(r) && !isDeviceFault(r)), [data, customer])
  const hidden = useMemo(() => data.rows.filter((r) => matches(r) && isDeviceFault(r)), [data, customer])
  const missing = useMemo(() => data.missing_soh.filter(matches), [data, customer])

  // Customers hidden by a legend click, per chart. The counts above and in
  // each card follow what is on screen; a filter change shows everyone again.
  const [legendHidden, setLegendHidden] = useState<Record<VehicleType, string[]>>({ Bus: [], Truck: [] })
  const onLegendChange = useCallback((type: VehicleType, names: string[]) => {
    setLegendHidden((prev) =>
      prev[type].length === names.length && prev[type].every((n) => names.includes(n)) ? prev : { ...prev, [type]: names }
    )
  }, [])
  const visible = points.filter((r) => !legendHidden[r.vehicle_type as VehicleType]?.includes(r.customer))

  const [search, setSearch] = useState("")
  const tableRows = points.filter((r) => matchesSearch(search, r))
  const flaggedCount = visible.filter((r) => r.flagged).length
  const missingByCustomer = ALL_CUSTOMERS.map((c) => [c, missing.filter((m) => m.customer === c).length] as const).filter(
    ([, n]) => n > 0
  )

  return (
    <>
      <p className="muted" style={{ fontSize: "0.8rem", margin: "0 0 0.75rem" }}>
        {visible.length} vehicle{visible.length === 1 ? "" : "s"} · as of the morning ping, {formatIst(data.last_pinged_at)} IST
        · ● bus ◆ truck · hollow = flagged, hover for why{flaggedCount ? ` (${flaggedCount})` : ""}
      </p>

      {points.length === 0 ? (
        <div className="muted" style={{ padding: "2rem 0", textAlign: "center" }}>
          {data.rows.length === 0
            ? "No SoH data yet — it fills in after the first morning ping."
            : "No vehicles with a reported SoH match these filters."}
        </div>
      ) : (
        <div className="eff-grid">
          <SohCard title="EV Buses" type="Bus" points={points.filter((r) => r.vehicle_type === "Bus")} uirev={customer} hiddenCustomers={legendHidden.Bus} onLegendChange={onLegendChange} />
          <SohCard title="Trucks" type="Truck" points={points.filter((r) => r.vehicle_type === "Truck")} uirev={customer} hiddenCustomers={legendHidden.Truck} onLegendChange={onLegendChange} />
        </div>
      )}

      {hidden.length > 0 && (
        <div className="muted" style={{ fontSize: "0.8rem", marginTop: "0.5rem" }}>
          Not plotted, faulty device reading: {hidden.map((r) => `${r.plate} (SoH ${r.soh_pct.toFixed(1)}%, ${Math.round(r.odometer_km).toLocaleString("en-IN")} km)`).join(", ")}.
        </div>
      )}

      {missingByCustomer.length > 0 && (
        <div className="muted" style={{ fontSize: "0.8rem", marginTop: "0.5rem" }}>
          Not plotted, no SoH reported by their devices yet:{" "}
          {missingByCustomer.map(([c, n]) => `${c} (${n})`).join(", ")}. They appear here once a morning ping picks one up.
        </div>
      )}

      {points.length > 0 && (
        <div style={{ marginTop: "0.75rem" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", flexWrap: "wrap" }}>
            <button className="seg-pill" onClick={() => setShowTable((v) => !v)}>
              {showTable ? "Hide data table" : "View as table"}
            </button>
            {showTable && (
              <TableSearch value={search} onChange={setSearch} shown={tableRows.length} total={points.length} />
            )}
          </div>
          {showTable && <SohTable rows={tableRows} />}
        </div>
      )}
    </>
  )
}

/** One vehicle type's SoH vs odometer scatter, in its own card. */
function SohCard({
  title,
  type,
  points,
  uirev,
  hiddenCustomers,
  onLegendChange,
}: {
  title: string
  type: VehicleType
  points: SohOdometerPoint[]
  uirev: string
  hiddenCustomers: string[]
  onLegendChange: (type: VehicleType, hidden: string[]) => void
}) {
  // Fixed roster order, so a customer keeps its color and legend slot however the filters change.
  const traces = ALL_CUSTOMERS.map((c) => ({ c, rows: points.filter((r) => r.customer === c) }))
    .filter((t) => t.rows.length > 0)
    .map(({ c, rows }) => {
      const color = CUSTOMER_COLORS[c]
      return {
        type: "scatter" as const,
        mode: "markers" as const,
        name: c,
        x: rows.map((r) => r.odometer_km),
        y: rows.map((r) => r.soh_pct),
        marker: {
          size: 11,
          color,
          symbol: rows.map((r) => (r.vehicle_type === "Truck" ? "diamond" : "circle") + (r.flagged ? "-open" : "")),
          line: { width: rows.map((r) => (r.flagged ? 2 : 1.5)), color: rows.map((r) => (r.flagged ? color : "#ffffff")) },
        },
        customdata: rows.map((r) => [
          r.plate,
          [r.vehicle_type, r.oem, r.vehicle_model].filter(Boolean).join(" · "),
          `Read ${formatIst(r.soh_reported_at)} from ${r.device}`,
          r.notes.length ? `<br><i>${r.notes.join("<br>")}</i>` : "",
        ]),
        hovertemplate:
          "<b>%{customdata[0]}</b> · " + c +
          "<br>%{customdata[1]}<br>SoH <b>%{y:.1f}%</b> at <b>%{x:,.0f} km</b>" +
          "<br>%{customdata[2]}%{customdata[3]}<extra></extra>",
      }
    })

  // Counts cover only the customers currently shown in the legend.
  const shown = points.filter((r) => !hiddenCustomers.includes(r.customer))
  const flagged = shown.filter((r) => r.flagged).length
  return (
    <section className="eff-card">
      <div className="eff-card-head">
        <h3>{title}</h3>
        <span className="muted">
          {shown.length} {type === "Bus" ? "bus" : "truck"}{shown.length === 1 ? "" : type === "Bus" ? "es" : "s"}
          {flagged ? ` · ${flagged} flagged` : ""}
        </span>
      </div>
      {points.length === 0 ? (
        <div className="muted" style={{ padding: "2rem 0", textAlign: "center" }}>
          No {type === "Bus" ? "buses" : "trucks"} with a reported SoH match these filters.
        </div>
      ) : (
        <Plot
          data={traces}
          layout={{
            ...PLOT_LAYOUT_BASE,
            height: 380,
            margin: { l: 60, r: 20, t: 10, b: 50 },
            hovermode: "closest",
            // Keeps legend show/hide choices until a filter changes the set of points.
            uirevision: `${uirev}|${type}`,
            xaxis: { title: { text: "Latest odometer (km)" }, rangemode: "tozero", tickformat: ",.0f", zeroline: false, gridcolor: "rgba(148,163,184,0.18)" },
            yaxis: { title: { text: "Battery state of health (%)" }, ticksuffix: "%", zeroline: false, gridcolor: "rgba(148,163,184,0.18)" },
            showlegend: true,
            legend: { orientation: "h", x: 0, y: 1.02, yanchor: "bottom", itemclick: "toggle", itemdoubleclick: "toggleothers" },
          }}
          config={{ responsive: true, displayModeBar: false }}
          style={{ width: "100%" }}
          useResizeHandler
          // Report which customers the legend has hidden, so the counts follow.
          onUpdate={(fig: { data: { name?: string; visible?: boolean | string }[] }) =>
            onLegendChange(
              type,
              fig.data.filter((d) => d.visible === "legendonly").map((d) => d.name ?? "")
            )
          }
        />
      )}
    </section>
  )
}

function SohTable({ rows }: { rows: SohOdometerPoint[] }) {
  const sorted = [...rows].sort((a, b) => a.soh_pct - b.soh_pct || b.odometer_km - a.odometer_km)
  return (
    <div className="table-container" style={{ maxHeight: 360, marginTop: "0.75rem" }}>
      <table>
        <thead>
          <tr>
            <th>Vehicle</th>
            <th>Customer</th>
            <th>Type</th>
            <th style={{ textAlign: "right" }}>SoH</th>
            <th style={{ textAlign: "right" }}>Odometer</th>
            <th>Read at (IST)</th>
            <th>Notes</th>
          </tr>
        </thead>
        <tbody>
          {sorted.length === 0 && (
            <tr>
              <td colSpan={7} className="muted" style={{ textAlign: "center" }}>
                No vehicles match the search.
              </td>
            </tr>
          )}
          {sorted.map((r) => (
            <tr key={r.plate}>
              <td>{r.plate}</td>
              <td>{r.customer}</td>
              <td>{r.vehicle_type}</td>
              <td style={{ textAlign: "right" }}>{r.soh_pct.toFixed(1)}%</td>
              <td style={{ textAlign: "right" }}>
                {Math.round(r.odometer_km).toLocaleString("en-IN")} km
                {r.odometer_last_good && <LastGoodOdometerTag />}
              </td>
              <td>{formatIst(r.soh_reported_at)}</td>
              <td style={{ whiteSpace: "normal", color: "var(--text-secondary)" }}>{r.notes.join("; ") || "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
