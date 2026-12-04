import Plot from "../plotly-shim"
import type { VehicleRecord } from "../api/types"
import { ALL_CUSTOMERS, CUSTOMER_COLORS } from "./CustomerCharts/colors"

/** Same height whatever the number of rows, so a large customer doesn't stretch the panel. */
const CHART_HEIGHT = 340
const FALLBACK_COLOR = "#5cb030"

/** Every vehicle's avg km/day as one scatter: km/day on the x-axis, one row
 * per vehicle on the y-axis (highest at the top, plate and value on hover).
 * The dashed line is the page average. Each dot takes its customer's colour,
 * the same colours as the Battery SoH vs Odometer chart; `colorByCustomer`
 * (the "All" customer filter) adds the legend. */
export function AvgKmDayChart({
  vehicles,
  benchmarkVal,
  colorByCustomer = false,
}: {
  vehicles: VehicleRecord[]
  benchmarkVal: number
  colorByCustomer?: boolean
}) {
  // Plotly draws the first category at the bottom, so ascending puts the highest on top.
  const sorted = [...vehicles].sort((a, b) => a.avg_km_per_day - b.avg_km_per_day)
  const n = sorted.length
  const rank = new Map(sorted.map((v, i) => [v.plate, n - i]))
  const xMax = Math.max(benchmarkVal, ...sorted.map((v) => v.avg_km_per_day), 1) * 1.08
  const size = n > 40 ? 10 : 12

  // Every dot takes its customer's colour (one customer picked = one colour).
  const known = new Set<string>(ALL_CUSTOMERS)
  const groups: { name: string; color: string; rows: VehicleRecord[] }[] = [
    ...ALL_CUSTOMERS.map((c) => ({
      name: c as string,
      color: CUSTOMER_COLORS[c],
      rows: sorted.filter((v) => v.customer === c),
    })),
    { name: "Other", color: FALLBACK_COLOR, rows: sorted.filter((v) => !known.has(v.customer)) },
  ].filter((g) => g.rows.length > 0)

  return (
    <Plot
      data={groups.map((g) => ({
        type: "scatter" as const,
        mode: "markers" as const,
        name: g.name,
        x: g.rows.map((v) => v.avg_km_per_day),
        y: g.rows.map((v) => v.plate),
        marker: { color: g.color, size, line: { color: "#ffffff", width: 1 } },
        customdata: g.rows.map((v) => [v.customer, rank.get(v.plate) ?? 0]),
        hovertemplate:
          "<b>%{y}</b><br>%{customdata[0]}<br>Avg %{x:.0f} km/day<br>Rank %{customdata[1]} of " +
          n +
          "<extra></extra>",
      }))}
      layout={{
        margin: { l: 30, r: 20, t: colorByCustomer ? 60 : 30, b: 45 },
        height: CHART_HEIGHT + (colorByCustomer ? 30 : 0),
        showlegend: colorByCustomer,
        legend: { orientation: "h", x: 0, y: 1.08, yanchor: "bottom", font: { size: 12 } },
        xaxis: {
          title: { text: "Avg km/day" },
          // A little room left of 0 so a 0 km/day dot isn't cut in half.
          range: [-xMax * 0.015, xMax],
          gridcolor: "rgba(148,163,184,0.18)",
          zeroline: false,
          side: "bottom",
          fixedrange: true,
        },
        yaxis: {
          type: "category",
          // One shared, value-sorted order across every customer's trace.
          categoryorder: "array",
          categoryarray: sorted.map((v) => v.plate),
          // Vehicle plates show on hover only.
          showticklabels: false,
          showgrid: false,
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
