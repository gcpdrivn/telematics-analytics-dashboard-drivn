import Plot from "../plotly-shim"
import type { VehicleRecord } from "../api/types"

/** Same height whatever the number of rows, so a large customer doesn't stretch the panel. */
const CHART_HEIGHT = 340

/** Every vehicle's avg km/day as one scatter: km/day on the x-axis, one row
 * per vehicle on the y-axis (highest at the top, plate and value on hover). The
 * dashed line is the page average. Replaces the separate Top 5 / Bottom 5
 * charts. */
export function AvgKmDayChart({
  vehicles,
  benchmarkVal,
  byCustomer = false,
}: {
  vehicles: VehicleRecord[]
  benchmarkVal: number
  /** One dot per customer: the mean of its vehicles' avg km/day (the same
   * method as the page average), for the "All" customer filter. */
  byCustomer?: boolean
}) {
  type Row = { label: string; value: number; detail: string }
  let rows: Row[]
  if (byCustomer) {
    const groups = new Map<string, number[]>()
    for (const v of vehicles) groups.set(v.customer, [...(groups.get(v.customer) ?? []), v.avg_km_per_day])
    rows = [...groups].map(([cust, vals]) => ({
      label: `${cust} (${vals.length})`,
      value: vals.reduce((a, b) => a + b, 0) / vals.length,
      detail: `${vals.length} vehicle${vals.length === 1 ? "" : "s"}`,
    }))
  } else {
    rows = vehicles.map((v) => ({ label: v.plate, value: v.avg_km_per_day, detail: v.customer }))
  }
  // Plotly draws the first category at the bottom, so ascending puts the highest on top.
  rows.sort((a, b) => a.value - b.value)
  const n = rows.length
  const xMax = Math.max(benchmarkVal, ...rows.map((r) => r.value), 1) * 1.08

  return (
    <Plot
      data={[
        {
          type: "scatter",
          mode: "markers",
          x: rows.map((r) => r.value),
          y: rows.map((r) => r.label),
          marker: { color: "#5cb030", size: byCustomer ? 13 : n > 40 ? 7 : 9, line: { color: "#ffffff", width: 1 } },
          customdata: rows.map((r, i) => [r.detail, n - i]),
          hovertemplate:
            "<b>%{y}</b><br>%{customdata[0]}<br>Avg %{x:.0f} km/day" +
            (byCustomer ? " per vehicle" : "") +
            "<br>Rank %{customdata[1]} of " +
            n +
            "<extra></extra>",
        },
      ]}
      layout={{
        margin: { l: byCustomer ? 20 : 30, r: 20, t: 30, b: 45 },
        height: CHART_HEIGHT,
        showlegend: false,
        xaxis: {
          title: { text: "Avg km/day" },
          range: [0, xMax],
          gridcolor: "rgba(148,163,184,0.18)",
          zeroline: false,
          side: "bottom",
          fixedrange: true,
        },
        yaxis: {
          type: "category",
          // Vehicle plates show on hover only; customer names stay on the "All" view.
          showticklabels: byCustomer,
          tickfont: { size: 12 },
          automargin: true,
          showgrid: byCustomer,
          gridcolor: "rgba(148,163,184,0.12)",
          range: [-0.7, n - 0.3],
          fixedrange: true,
        },
        shapes: [
          {
            type: "line",
            yref: "paper",
            y0: 0,
            y1: 1,
            x0: benchmarkVal,
            x1: benchmarkVal,
            line: { color: "rgba(100,116,139,0.9)", width: 1.5, dash: "dash" },
          },
        ],
        annotations: [
          {
            yref: "paper",
            y: 1,
            x: benchmarkVal,
            xanchor: "left",
            yanchor: "bottom",
            text: ` Average ${Math.round(benchmarkVal)} km/day`,
            showarrow: false,
            font: { size: 11, color: "var(--text-secondary)" },
          },
        ],
        paper_bgcolor: "transparent",
        plot_bgcolor: "transparent",
        font: { color: "var(--text-secondary)" },
      }}
      config={{ responsive: true, displayModeBar: false }}
      style={{ width: "100%" }}
      useResizeHandler
    />
  )
}
