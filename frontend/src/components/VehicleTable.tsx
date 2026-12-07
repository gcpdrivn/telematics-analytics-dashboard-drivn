import { useMemo, useState } from "react"
import type { NoKmVehicle, VehicleRecord } from "../api/types"
import { Sparkline } from "./Sparkline"

type SortKey = keyof Pick<
  VehicleRecord,
  | "plate"
  | "customer"
  | "active_rate_pct"
  | "avg_km_per_day"
  | "avg_hours_per_day"
  | "total_distance"
  | "total_hours"
  | "final_odometer"
  | "active_cv_pct"
> | "km_per_kwh"

/** km/kWh over the last 7 complete days -- the same figure as the Energy
 * Efficiency chart's default window. null = no energy reading in that window. */
function kmPerKwh(v: VehicleRecord): number | null {
  return v.energy_windows?.["7"]?.km_per_kwh ?? null
}

/** No sort/filter exists on the original static page (verified against its
 * client JS) -- this is net-new. The roster is small (<=40 rows), so a
 * client-side sort is simplest, no backend round-trip needed. */
const NO_KM = "No km yet"

export function VehicleTable({
  vehicles,
  noKmVehicles = [],
  showType = false,
}: {
  vehicles: VehicleRecord[]
  /** Vehicles with no km yet, always listed after the rest. */
  noKmVehicles?: NoKmVehicle[]
  showType?: boolean
}) {
  const [sortKey, setSortKey] = useState<SortKey | null>(null)
  const [sortDir, setSortDir] = useState<1 | -1>(1)
  const [search, setSearch] = useState("")

  const filtered = useMemo(() => {
    if (!search.trim()) return vehicles
    const q = search.trim().toLowerCase()
    return vehicles.filter(
      (v) =>
        v.plate.toLowerCase().includes(q) ||
        v.customer.toLowerCase().includes(q) ||
        v.vehicle_model.toLowerCase().includes(q)
    )
  }, [vehicles, search])

  const noKmRows = useMemo(() => {
    if (!search.trim()) return noKmVehicles
    const q = search.trim().toLowerCase()
    return noKmVehicles.filter(
      (v) =>
        v.plate.toLowerCase().includes(q) ||
        v.customer.toLowerCase().includes(q) ||
        (v.vehicle_model ?? "").toLowerCase().includes(q)
    )
  }, [noKmVehicles, search])
  const totalCount = vehicles.length + noKmVehicles.length
  const shownCount = filtered.length + noKmRows.length

  const rows = useMemo(() => {
    if (!sortKey) return filtered
    const copy = [...filtered]
    copy.sort((a, b) => {
      const av = sortKey === "km_per_kwh" ? kmPerKwh(a) : a[sortKey]
      const bv = sortKey === "km_per_kwh" ? kmPerKwh(b) : b[sortKey]
      const an = av === null ? -Infinity : (av as number)
      const bn = bv === null ? -Infinity : (bv as number)
      if (typeof an === "string" || typeof bn === "string") {
        return sortDir * String(av).localeCompare(String(bv))
      }
      return sortDir * (an - bn)
    })
    return copy
  }, [filtered, sortKey, sortDir])

  function headerClick(key: SortKey) {
    if (sortKey === key) {
      setSortDir((d) => (d === 1 ? -1 : 1))
    } else {
      setSortKey(key)
      setSortDir(1)
    }
  }

  return (
    <div className="table-container">
      <div
        className="table-toolbar"
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: "0.85rem",
          gap: "1rem",
          flexWrap: "wrap",
        }}
      >
        <div style={{ position: "relative", minWidth: "260px", maxWidth: "380px", flex: 1 }}>
          <input
            type="search"
            placeholder="Search license plate, model, customer..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{
              width: "100%",
              padding: "0.45rem 0.75rem",
              borderRadius: "6px",
              border: "1px solid var(--border-strong)",
              background: "var(--bg-surface)",
              color: "var(--text-primary)",
              fontSize: "0.85rem",
            }}
          />
        </div>
        <div className="muted" style={{ fontSize: "0.8rem" }}>
          {search.trim() ? `Showing ${shownCount} of ${totalCount} vehicles` : `${totalCount} vehicles`}
          {noKmVehicles.length > 0 && ` · ${noKmVehicles.length} with no km yet`}
        </div>
      </div>
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th onClick={() => headerClick("plate")}>License Plate</th>
            {showType && <th>Type</th>}
            <th onClick={() => headerClick("customer")}>Customer</th>
            <th>Model</th>
            <th onClick={() => headerClick("active_rate_pct")}>Active Days (% Avail)</th>
            <th onClick={() => headerClick("avg_km_per_day")}>Avg km/day</th>
            <th onClick={() => headerClick("avg_hours_per_day")}>Daily Hours</th>
            <th onClick={() => headerClick("total_distance")}>Total Distance</th>
            <th onClick={() => headerClick("total_hours")}>Total Hours</th>
            <th onClick={() => headerClick("final_odometer")}>Odometer</th>
            <th onClick={() => headerClick("km_per_kwh")} title="Last 7 complete days">
              Mileage (km/kWh)
            </th>
            <th onClick={() => headerClick("active_cv_pct")}>Daily KM Volatility</th>
            <th>30-Day Trend</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((v) => (
            <tr key={v.plate} className={v.is_below_80 ? "row-below-80" : ""}>
              <td className="rank-cell">{v.rank}</td>
              <td className="plate-cell">{v.plate}</td>
              {showType && (
                <td>
                  <span className={`type-pill ${v.vehicle_type === "Bus" ? "bus" : "truck"}`}>
                    {v.vehicle_type}
                  </span>
                </td>
              )}
              <td style={{ fontWeight: 600, color: "var(--accent-brand)" }}>{v.customer}</td>
              <td>{v.vehicle_model}</td>
              <td style={{ textAlign: "center" }}>
                {v.active_days}/{Math.round(v.total_days)} d{" "}
                <span className={`rate-pill ${v.is_below_80 ? "rate-alert" : "rate-ok"}`}>
                  {v.is_below_80 ? "⚠️ " : ""}
                  {v.active_rate_pct.toFixed(1)}%
                </span>
              </td>
              <td style={{ textAlign: "right", fontWeight: 600 }}>{v.avg_km_per_day.toFixed(0)} km/d</td>
              <td style={{ textAlign: "right" }}>{v.avg_hours_per_day.toFixed(1)} h/d</td>
              <td style={{ textAlign: "right" }}>{v.total_distance.toLocaleString()} km</td>
              <td style={{ textAlign: "right" }}>{v.total_hours.toFixed(1)} h</td>
              <td style={{ textAlign: "right", fontWeight: 600 }}>
                {v.final_odometer !== null ? `${v.final_odometer.toLocaleString()} km` : "—"}
              </td>
              <td className="mileage-center">
                {kmPerKwh(v) !== null ? `${kmPerKwh(v)!.toFixed(2)} km/kWh` : "—"}
              </td>
              <td className="volatility-center">
                {v.active_days_count > 1 ? (
                  <span
                    className={`volatility-tag ${v.volatility_class}`}
                    title={`${v.volatility_tier} • σ = ±${v.active_std_dist.toFixed(0)} km`}
                  >
                    {v.active_cv_pct.toFixed(0)}%
                  </span>
                ) : (
                  <span className="muted" style={{ fontSize: "0.75rem" }}>
                    —
                  </span>
                )}
              </td>
              <td style={{ textAlign: "center", padding: "4px 6px" }}>
                <Sparkline
                  values={
                    v.daily_distance_history
                      ? v.daily_distance_history.slice().reverse().map((n) => n ?? 0)
                      : []
                  }
                />
              </td>
            </tr>
          ))}
          {noKmRows.map((v) => (
            <tr key={v.plate} className="row-no-km">
              <td className="rank-cell">—</td>
              <td className="plate-cell">{v.plate}</td>
              {showType && (
                <td>
                  <span className={`type-pill ${v.vehicle_type === "Bus" ? "bus" : "truck"}`}>
                    {v.vehicle_type}
                  </span>
                </td>
              )}
              <td style={{ fontWeight: 600, color: "var(--accent-brand)" }}>{v.customer}</td>
              <td>{v.vehicle_model ?? NO_KM}</td>
              <td className="no-km-cell" style={{ textAlign: "center" }}>{NO_KM}</td>
              <td className="no-km-cell" style={{ textAlign: "right" }}>{NO_KM}</td>
              <td className="no-km-cell" style={{ textAlign: "right" }}>{NO_KM}</td>
              <td className="no-km-cell" style={{ textAlign: "right" }}>{NO_KM}</td>
              <td className="no-km-cell" style={{ textAlign: "right" }}>{NO_KM}</td>
              {v.final_odometer !== null ? (
                <td style={{ textAlign: "right", fontWeight: 600 }}>{v.final_odometer.toLocaleString()} km</td>
              ) : (
                <td className="no-km-cell" style={{ textAlign: "right" }}>{NO_KM}</td>
              )}
              <td className="no-km-cell mileage-center">{NO_KM}</td>
              <td className="no-km-cell volatility-center">{NO_KM}</td>
              <td className="no-km-cell" style={{ textAlign: "center" }}>{NO_KM}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
