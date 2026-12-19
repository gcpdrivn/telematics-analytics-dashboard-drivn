import { useState } from "react"
import type { AmcContract, InsightsThresholds, InsightsVehicle, VehicleWarranty, WarrantyLimit, WarrantyPolicy } from "../../api/insights"
import { TableSearch } from "../CustomerCharts/TableSearch"
import { formatIndian } from "../KpiCards"
import { fmtDate } from "./calc"
import { Chip, CONFIG_HINT, CustomerFilter, Empty, Kpi, PanelHead, Tag } from "./ui"

const LIMIT_NAME: Record<WarrantyLimit["limit"], string> = {
  time: "Time",
  distance: "Distance",
  cycles: "Charge cycles",
  min_soh: "Min SoH",
}

const STATUS_COLOR: Record<string, string> = {
  Active: "#5cb030",
  "Expiring soon": "#ea9234",
  Expired: "#e02424",
  "Below guaranteed SoH": "#e02424",
  "Not enough data": "#94a3b8",
  "Renewal due": "#ea9234",
  "Signed – wraparound pending": "#2f80ed",
  "Signed – end date not on file": "#2f80ed",
  Unknown: "#94a3b8",
}

function limitText(l: WarrantyLimit): string {
  if (!l.available) return l.reason ?? "Not available"
  if (l.limit === "min_soh") return `${(l.used ?? 0).toFixed(1)}% now vs ${l.limit_value}% guaranteed`
  const used = l.unit === "days" ? `${((l.used ?? 0) / 365.25).toFixed(1)} of ${((l.limit_value ?? 0) / 365.25).toFixed(1)} yrs` : `${formatIndian(l.used ?? 0)} of ${formatIndian(l.limit_value ?? 0)} ${l.unit}`
  return `${used}${l.estimated ? " (est.)" : ""}`
}

/** Inferred limit for a policy that sets only one of distance / cycles:
 *  km per full charge = average pack (kWh) × average km/kWh of that OEM's vehicles,
 *  cycles = distance ÷ km per full charge, distance = cycles × km per full charge. */
type Inferred = {
  km: number | null
  cycles: number | null
  pack: number
  kmPerKwh: number
  kmPerCharge: number
  n: number
  /** Cycles from an energy-throughput limit (kWh ÷ pack kWh), e.g. Ashok Leyland. */
  energy?: boolean
}

function mean(xs: number[]): number | null {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null
}

function inferLimits(p: WarrantyPolicy, fleet: InsightsVehicle[]): Inferred | null {
  const energyOnly = !p.max_km && !p.max_cycles && !!p.max_energy_kwh
  if (!energyOnly && !!p.max_km === !!p.max_cycles) return null
  const same = (a?: string | null, b?: string | null) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase()
  const vs = fleet.filter(
    (v) =>
      same(v.oem, p.oem) &&
      (!p.vehicle_type || same(v.vehicle_type, p.vehicle_type)) &&
      (!p.vehicle_model || same(v.vehicle_model, p.vehicle_model))
  )
  const pack = p.pack_kwh ?? mean(vs.map((v) => v.battery.nominal_pack_kwh).filter((x): x is number => x != null && x > 0))
  const effs = vs.map((v) => v.battery.km_per_kwh).filter((x): x is number => x != null && x > 0)
  const kmPerKwh = mean(effs)
  if (energyOnly && pack) {
    // Energy limit: cycles = kWh limit ÷ pack kWh; distance = kWh limit × km/kWh (needs vehicles).
    const e = p.max_energy_kwh ?? 0
    return { km: kmPerKwh ? e * kmPerKwh : null, cycles: e / pack, pack, kmPerKwh: kmPerKwh ?? 0, kmPerCharge: kmPerKwh ? pack * kmPerKwh : 0, n: effs.length, energy: true }
  }
  if (pack == null || kmPerKwh == null) return null
  const kmPerCharge = pack * kmPerKwh
  return {
    km: p.max_km ? null : (p.max_cycles ?? 0) * kmPerCharge,
    cycles: p.max_cycles ? null : (p.max_km ?? 0) / kmPerCharge,
    pack,
    kmPerKwh,
    kmPerCharge,
    n: effs.length,
  }
}

function roundTo(x: number, step: number): number {
  return Math.round(x / step) * step
}

type ShownLimit = WarrantyLimit & { inferred?: boolean }

/** Limits shown per vehicle: Time is left out (replaced by charge cycles). When the OEM sets
 *  no cycle limit, an inferred one (red) is added: this vehicle's cycles so far = odometer ÷
 *  (its pack kWh × its km/kWh), against the OEM's inferred cycle limit. */
function shownLimits(v: InsightsVehicle, w: VehicleWarranty, f: Inferred | null, today: Date): ShownLimit[] {
  const out: ShownLimit[] = w.limits.filter((l) => l.limit !== "time")
  if (out.some((l) => l.limit === "cycles") || !f || f.cycles == null) return out
  const limitValue = roundTo(f.cycles, 10)
  const pack = v.battery.nominal_pack_kwh
  const kpk = v.battery.km_per_kwh
  const odo = v.odometer.current_km
  let row: ShownLimit
  if (!pack || !kpk || !odo || !v.odometer.trusted) {
    row = { limit: "cycles", available: false, inferred: true,
      reason: !v.odometer.trusted || !odo ? "Odometer not trusted" : "No km/kWh for this vehicle" }
  } else {
    const used = odo / (pack * kpk)
    const perDay = (v.distance.avg_daily_km ?? 0) / (pack * kpk)
    const remaining = Math.max(0, limitValue - used)
    // No date when there is no rate or it is over 100 years away (barely-moved vehicles).
    const days = perDay > 0 ? remaining / perDay : Infinity
    const end = days <= 36525 ? new Date(today.getTime() + Math.round(days) * 86400000) : null
    row = { limit: "cycles", available: true, estimated: true, inferred: true,
      used: Math.round(used), limit_value: limitValue, unit: "cycles",
      used_pct: Math.round((used / limitValue) * 1000) / 10, remaining: Math.round(remaining),
      projected_end: end ? end.toISOString().slice(0, 10) : null }
  }
  const i = out.findIndex((l) => l.limit === "distance")
  out.splice(i >= 0 ? i : out.length, 0, row)
  return out
}

function firstLimit(limits: ShownLimit[]): ShownLimit | null {
  const dated = limits.filter((l) => l.available && l.projected_end)
  return dated.length ? dated.reduce((a, b) => ((b.projected_end ?? "") < (a.projected_end ?? "") ? b : a)) : null
}

export function WarrantySection({
  vehicles,
  fleet,
  policies,
  contracts,
  th,
}: {
  vehicles: InsightsVehicle[]
  /** Whole fleet (not the tab filter): used to infer missing distance / cycle limits. */
  fleet: InsightsVehicle[]
  policies: WarrantyPolicy[]
  contracts: AmcContract[]
  th: InsightsThresholds
}) {
  const inferred = policies.map((p) => inferLimits(p, fleet))
  const today = new Date()
  const entries = vehicles.flatMap((v) =>
    v.warranty.map((w) => {
      const pi = policies.findIndex((p) => p.policy_id != null && p.policy_id === w.policy_id)
      const limits = shownLimits(v, w, pi >= 0 ? inferred[pi] : null, today)
      return { v, w, limits, first: firstLimit(limits) }
    })
  )
  const customers = new Set(vehicles.map((v) => v.customer))
  const inScopeContracts = contracts.filter(
    (c) => (c.plates && c.plates.length ? c.plates.some((p) => vehicles.some((v) => v.plate === p)) : customers.has(c.customer ?? ""))
  )
  const noAmcCustomers = [...customers].filter((c) => !vehicles.some((v) => v.customer === c && v.amc.length))
  const hasPolicies = policies.length > 0
  const active = entries.filter((e) => e.w.status === "Active").length
  // The vehicle that has covered the most of a limit (km or charge cycles), with its limit row.
  const topBy = (kind: "distance" | "cycles") =>
    entries
      .flatMap((e) => e.limits.filter((l) => l.limit === kind && l.available && l.used != null).map((l) => ({ v: e.v, l })))
      .reduce<{ v: InsightsVehicle; l: ShownLimit } | null>((a, b) => (!a || (b.l.used ?? 0) > (a.l.used ?? 0) ? b : a), null)
  const topDistance = topBy("distance")
  const topCycles = topBy("cycles")
  const topSub = (t: { v: InsightsVehicle; l: ShownLimit } | null, unit: string, none: string) =>
    t
      ? `${t.l.inferred ? "≈ " : ""}${formatIndian(t.l.used ?? 0)} of ${formatIndian(t.l.limit_value ?? 0)} ${unit} (${t.l.used_pct ?? 0}%) · ${t.v.customer ?? "Unknown Customer"}`
      : none
  const amcDue = inScopeContracts.filter((c) => c.status === "Renewal due" || c.status === "Expired").length
  const helpLines = policies
    .map((p, i) => ({ p, f: inferred[i] }))
    .filter((x): x is { p: WarrantyPolicy; f: Inferred } => x.f !== null)
    .map(({ p, f }) => {
      const name = p.oem_label ?? p.oem
      if (f.energy)
        return `${name} ${p.models ?? ""}: ${formatIndian(p.max_energy_kwh ?? 0)} kWh ÷ ${f.pack} kWh pack ≈ ${formatIndian(roundTo(f.cycles ?? 0, 10))} cycles${f.km != null ? ` · ≈ ${formatIndian(roundTo(f.km, 1000))} km` : " · distance needs km/kWh (no vehicles yet)"}`
      const base = `${f.pack.toFixed(0)} kWh × ${f.kmPerKwh.toFixed(2)} km/kWh = ${f.kmPerCharge.toFixed(0)} km per charge`
      return f.cycles !== null
        ? `${name}: ${formatIndian(p.max_km ?? 0)} ÷ (${base}) ≈ ${formatIndian(roundTo(f.cycles, 10))} cycles · ${f.n} vehicle${f.n === 1 ? "" : "s"}`
        : `${name}: ${formatIndian(p.max_cycles ?? 0)} × (${base}) ≈ ${formatIndian(roundTo(f.km ?? 0, 1000))} km · ${f.n} vehicle${f.n === 1 ? "" : "s"}`
    })
  const sorted = [...entries].sort((a, b) => (a.first?.projected_end ?? "9999").localeCompare(b.first?.projected_end ?? "9999"))
  // Search: plate, customer, OEM, model, component or status contains the text.
  const [search, setSearch] = useState("")
  const q = search.trim().toLowerCase()
  const [custSel, setCustSel] = useState("All")
  const custOptions = [...new Set(sorted.map((e) => e.v.customer ?? "Unknown Customer"))].sort()
  const cust = custOptions.includes(custSel) ? custSel : "All"
  const shown = sorted
    .filter(({ v }) => cust === "All" || (v.customer ?? "Unknown Customer") === cust)
    .filter(
      ({ v, w }) => !q || [v.plate, v.customer, v.oem, v.vehicle_model, w.component, w.status].some((f) => (f ?? "").toLowerCase().includes(q))
    )

  return (
    <section className="ins-section" id="ins-warranty">
      <h2 className="ins-section-title">4 · Warranty &amp; AMC</h2>

      <div className="ins-kpis">
        <Kpi label="Active warranties" value={hasPolicies ? String(active) : "—"} sub={hasPolicies ? `Of ${entries.length} vehicle warranties` : "No warranty terms on file"} tag={hasPolicies ? "estimate" : "pending"} />
        <Kpi
          label="Vehicle near charge cycles"
          valueSize="1.45rem"
          value={hasPolicies && topCycles ? topCycles.v.plate : "—"}
          sub={hasPolicies ? topSub(topCycles, "cycles", "No vehicle with cycles worked out") : "No warranty terms on file"}
          tag={hasPolicies ? "estimate" : "pending"}
        />
        <Kpi
          label="Vehicle near distance limit"
          valueSize="1.45rem"
          value={hasPolicies && topDistance ? topDistance.v.plate : "—"}
          sub={hasPolicies ? topSub(topDistance, "km", "No vehicle with a distance limit") : "No warranty terms on file"}
          tag={hasPolicies ? "estimate" : "pending"}
        />
        <Kpi
          label="AMC expiring soon"
          value={contracts.length ? String(amcDue) : "—"}
          sub={contracts.length ? `Within ${th.amc_renewal_window_days} days · ${noAmcCustomers.length} customers without AMC` : "No AMC contracts on file"}
          tag={contracts.length ? "input" : "pending"}
        />
      </div>

      {hasPolicies && (
        <div className="panel">
          <PanelHead title={`Warranty utilization · ${entries.length} vehicle warranties`} note="Earliest projected limit first. Projections use each vehicle's average km per day. Red = inferred cycle limit (OEM gives distance only)."
            right={
              entries.length > 0 ? (
                <div className="ins-table-tools">
                  <CustomerFilter value={cust} options={custOptions} onChange={setCustSel} />
                  <div className="ins-table-search">
                    <TableSearch value={search} onChange={setSearch} shown={shown.length} total={sorted.length} />
                  </div>
                </div>
              ) : undefined
            }
          />
          {entries.length === 0 ? (
            <Empty title="No policy matches the vehicles in this filter" />
          ) : (
            <div className="table-container">
              <table className="ins-table">
                <thead>
                  <tr>
                    <th>Vehicle</th>
                    <th>Component</th>
                    <th>Utilization by limit</th>
                    <th>Exhaust time</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.length === 0 && (
                    <tr>
                      <td colSpan={5} className="muted" style={{ textAlign: "center", padding: "1rem" }}>
                        No vehicles match the search.
                      </td>
                    </tr>
                  )}
                  {shown.map(({ v, w, limits, first }) => (
                    <tr key={`${v.plate}|${w.component}`}>
                      <td className="plate-cell">
                        {v.plate} <span className="muted" style={{ fontWeight: 400 }}>{v.customer}</span>
                      </td>
                      <td>{w.component}</td>
                      <td style={{ minWidth: 420 }}>
                        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                          {limits.map((l) => {
                            const pct = l.available && l.used_pct !== null && l.used_pct !== undefined ? l.used_pct : null
                            const color = pct === null ? "#cbd5e1" : pct >= 90 ? "#e02424" : pct >= 75 ? "#ea9234" : "#5cb030"
                            return (
                              <div className="ins-limit" key={l.limit}>
                                <span className={l.inferred ? "ins-inferred" : "muted"} title={l.inferred ? "Inferred cycle limit (red): see the ? on OEM warranty policies below" : undefined}>
                                  {LIMIT_NAME[l.limit]}
                                </span>
                                <span className="ins-limit-track">
                                  <span className="ins-limit-fill" style={{ display: "block", width: `${Math.min(100, pct ?? 0)}%`, background: color }} />
                                </span>
                                {/* Used-of-limit numbers show on hover over the %; only a reason (no data) stays on the row. */}
                                <span
                                  className={pct === null ? undefined : "ins-pct-tip"}
                                  data-tip={pct === null ? undefined : limitText(l)}
                                  style={{ fontWeight: 700, textAlign: "right" }}
                                >
                                  {pct === null ? "—" : `${Math.round(pct)}%`}
                                </span>
                                <span className="muted" style={{ whiteSpace: "normal" }}>{pct === null ? limitText(l) : ""}</span>
                              </div>
                            )
                          })}
                        </div>
                      </td>
                      <td>
                        {first ? (
                          <>
                            <strong className={first.inferred ? "ins-inferred" : undefined}>{LIMIT_NAME[first.limit]}</strong> · {fmtDate(first.projected_end)}
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td>
                        <Chip text={w.status} color={STATUS_COLOR[w.status] ?? "#94a3b8"} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <details className="panel ins-collapse">
        <summary className="ins-collapse-summary">
          <span className="ins-collapse-arrow" aria-hidden="true">▸</span>
          <span className="ins-collapse-text">
            <span className="ins-panel-title">OEM warranty policies · {policies.length}</span>
            <span className="ins-panel-note">Warranty terms per OEM used for the utilization above. Click to expand.</span>
          </span>
          <Tag kind={hasPolicies ? "input" : "pending"} />
          {helpLines.length > 0 && (
            <span className="ins-help" tabIndex={0} onClick={(e) => e.preventDefault()} aria-label="How the red values are calculated">
              ?
              <span className="ins-help-pop" role="tooltip">
                <strong>Red values are inferred, not from the OEM</strong>
                <span>km per full charge = Battery pack (kWh) × Mileage (km/kWh)</span>
                <span>Cycles = Total km ÷ km per full charge</span>
                <span>Distance = Cycles × km per full charge</span>
                {inferred.some((f) => f?.energy) && <span>Energy limit (Ashok Leyland): Cycles = kWh limit ÷ Battery pack (kWh)</span>}
                <span className="ins-help-sub">Pack and mileage are averages over that OEM's vehicles:</span>
                {helpLines.map((l) => (
                  <span key={l}>{l}</span>
                ))}
                <span className="ins-help-sub">Assumes one cycle = one full pack. Check against the OEM warranty document.</span>
              </span>
            </span>
          )}
        </summary>
        {!hasPolicies ? (
          <Empty title="No warranty terms on file">
            Add one entry per OEM (and model, if terms differ) and component under <code>warranty_policies</code> in {CONFIG_HINT}: max
            years, max km, max cycles, minimum SoH. Leave a limit empty if the OEM does not use it.
          </Empty>
        ) : (
          <div className="table-container">
            <table className="ins-table">
              <thead>
                <tr>
                  <th>OEM</th>
                  <th>Models</th>
                  <th>Component</th>
                  <th style={{ textAlign: "right" }}>Duration</th>
                  <th style={{ textAlign: "right" }}>Distance</th>
                  <th style={{ textAlign: "right" }}>Cycles</th>
                </tr>
              </thead>
              <tbody>
                {policies.map((p, i) => {
                  const f = inferred[i]
                  return (
                    <tr key={p.policy_id ?? i}>
                      <td style={{ fontWeight: 600 }}>{p.oem_label ?? p.oem}</td>
                      <td>{p.models ?? ([p.vehicle_type, p.vehicle_model].filter(Boolean).join(" · ") || "All models")}</td>
                      <td>{p.component ?? "battery"}</td>
                      <td style={{ textAlign: "right" }}>{p.max_years ? `${p.max_years} yrs` : "—"}</td>
                      <td style={{ textAlign: "right" }}>
                        {p.max_km ? (
                          `${formatIndian(p.max_km)} km`
                        ) : f?.km != null ? (
                          <span className="ins-inferred">≈ {formatIndian(roundTo(f.km, 1000))} km</span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td style={{ textAlign: "right" }}>
                        {p.max_cycles ? (
                          formatIndian(p.max_cycles)
                        ) : f?.cycles != null ? (
                          <span
                            className="ins-inferred"
                            title={f.energy ? `${formatIndian(p.max_energy_kwh ?? 0)} kWh energy limit ÷ ${f.pack} kWh pack` : undefined}
                          >
                            ≈ {formatIndian(roundTo(f.cycles, 10))}
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </details>

    </section>
  )
}
