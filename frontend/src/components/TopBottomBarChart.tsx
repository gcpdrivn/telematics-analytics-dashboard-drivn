import Plot from "../plotly-shim"
import type { VehicleRecord } from "../api/types"

/** Top-5 / bottom-5 vehicles by avg_km_per_day as a scatter: km/day on the
 * x-axis, one dot per vehicle with its name on the dot, the value on hover.
 * The x-axis also spans the category mean so both panels share a sense of
 * scale. */
export function TopBottomBarChart({
  vehicles,
  isTop,
  benchmarkVal,
}: {
  vehicles: VehicleRecord[]
  isTop: boolean
  benchmarkVal: number
}) {
  const sorted = [...vehicles].sort((a, b) => b.avg_km_per_day - a.avg_km_per_day)
  const picked = (isTop ? sorted.slice(0, 5) : sorted.slice(-5).reverse()).reverse()
  const color = isTop ? "#5cb030" : "#ef4444"
  const xMax = Math.max(benchmarkVal, ...picked.map((v) => v.avg_km_per_day), 1) * 1.18

  return (
    <Plot
      data={[
        {
          type: "scatter",
          mode: "markers+text",
          x: picked.map((v) => v.avg_km_per_day),
          y: picked.map((v) => v.plate),
          text: picked.map((v) => v.plate),
          textposition: "top center",
          textfont: { size: 11 },
          marker: { color, size: 13, line: { color: "#ffffff", width: 1.5 } },
          hovertemplate: "<b>%{text}</b><br>Avg %{x:.0f} km/day<extra></extra>",
        },
      ]}
      layout={{
        margin: { l: 20, r: 30, t: 20, b: 40 },
        height: 260,
        showlegend: false,
        xaxis: {
          title: { text: "Avg km/day" },
          range: [0, xMax],
          gridcolor: "rgba(148,163,184,0.18)",
          zeroline: false,
        },
        // Names sit on the dots, so the axis itself needs no labels.
        yaxis: { showticklabels: false, gridcolor: "rgba(148,163,184,0.18)", range: [-0.6, picked.length - 0.1] },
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
