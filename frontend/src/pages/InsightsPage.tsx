import { useEffect, useMemo, useRef, useState } from "react"
import { getInsightsFleet, type InsightsFleetResponse } from "../api/insights"
import type { CustomerName } from "../api/types"
import { BatterySection, NotRatedPanel } from "../components/Insights/BatterySection"
import { fmtDate, utilization, type Period } from "../components/Insights/calc"
import { PanelHead, Tag, type TagKind } from "../components/Insights/ui"
import { UtilizationSection, UtilizationSummaryKpis } from "../components/Insights/UtilizationSection"
import { WarrantySection } from "../components/Insights/WarrantySection"
import { ALL_CUSTOMERS } from "../components/CustomerCharts/colors"
import { useDateRange } from "../hooks/useDateRange"
import "../components/Insights/insights.css"

// "Flagged" = buses and trucks together, only vehicles that "Needs attention"
// lists under at least one issue.
type VType = "Flagged" | "Bus" | "Truck"

interface Attention {
  sev: "high" | "warning" | "data" | "info"
  title: string
  detail: string
  plates: string[]
  tag: TagKind
}

const SEV_ORDER = { high: 0, warning: 1, data: 2, info: 3 }
const SEV_TEXT = { high: "High", warning: "Warning", data: "Data", info: "Info" }

const PLATES_SHOWN = 6

/** First few plates, then a "+N more" button that opens the full list in a
 * scrollable box; "Show less" closes it again. */
function PlateList({ plates }: { plates: string[] }) {
  const [open, setOpen] = useState(false)
  const extra = plates.length - PLATES_SHOWN
  if (extra <= 0) return <div className="ins-attn-plates">{plates.join(", ")}</div>
  return (
    <div className="ins-attn-plates">
      {open ? (
        <>
          <div className="ins-attn-plates-all">{plates.join(", ")}</div>
          <button type="button" className="ins-more-btn" onClick={() => setOpen(false)}>
            Show less
          </button>
        </>
      ) : (
        <>
          {plates.slice(0, PLATES_SHOWN).join(", ")}{" "}
          <button type="button" className="ins-more-btn" onClick={() => setOpen(true)}>
            +{extra} more
          </button>
        </>
      )}
    </div>
  )
}

/** Insights tab, fleet view: vehicle utilization vs OEM estimates, battery
 * health, battery-life data availability, warranty and AMC. Local-only: the
 * nav link and route are added in App.tsx only for dev builds. */
export function InsightsPage() {
  const [range, setRange] = useDateRange()
  // Opening Insights with no dates in the URL: default the header to the
  // latest completed month (e.g. on any day in Dec → 1–30 Nov). Only on first
  // load, so choosing "Lifetime" afterwards still works.
  const defaulted = useRef(false)
  const needsDefault = !defaulted.current && !range.start && !range.end
  useEffect(() => {
    if (defaulted.current) return
    defaulted.current = true
    if (range.start || range.end) return
    const now = new Date()
    const first = new Date(now.getFullYear(), now.getMonth() - 1, 1)
    const last = new Date(now.getFullYear(), now.getMonth(), 0)
    const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
    setRange(iso(first), iso(last))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const [data, setData] = useState<InsightsFleetResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [vtype, setVtype] = useState<VType>("Flagged")
  const [customer, setCustomer] = useState<string>("All")
  const [oem, setOem] = useState<string>("All")
  const [period, setPeriod] = useState<Period>("Monthly")
  // OEM assumed km/month now comes only from the config file (the typing
  // panel was removed), so nothing is typed in.
  const [typed] = useState<Record<string, string>>({})

  useEffect(() => {
    let cancelled = false
    setData(null)
    setError(null)
    if (needsDefault) return // the default month is being set; fetch once it lands
    getInsightsFleet(range)
      .then((d) => !cancelled && setData(d))
      .catch((e) => !cancelled && setError(String(e)))
    return () => {
      cancelled = true
    }
  }, [range.start, range.end])

  const all = useMemo(() => data?.vehicles ?? [], [data])
  // Same per-vehicle conditions as the "Needs attention" rows below.
  const flagged = useMemo(() => {
    const th0 = data?.thresholds
    if (!th0) return new Set<string>()
    const anyEst = all.some((v) => utilization(v, typed, th0, data?.estimate_end ?? data?.as_of ?? null).achPct !== null)
    return new Set(
      all
        .filter((v) => {
          const band = utilization(v, typed, th0, data?.estimate_end ?? data?.as_of ?? null).band
          return (
            (anyEst && band === "Underutilized") ||
            v.battery.inspection_advised ||
            v.warranty.some((w) => w.status === "Expiring soon" || w.status === "Expired") ||
            !v.odometer.trusted
          )
        })
        .map((v) => v.plate)
    )
  }, [all, data, typed])
  const byType = useMemo(
    () => all.filter((v) => (vtype === "Flagged" ? flagged.has(v.plate) : v.vehicle_type === vtype)),
    [all, vtype, flagged]
  )
  const customers = useMemo(() => {
    const present = new Set(byType.map((v) => v.customer))
    return ALL_CUSTOMERS.filter((c) => present.has(c))
  }, [byType])
  const cust = customers.includes(customer as CustomerName) ? customer : "All"
  const byCust = useMemo(() => byType.filter((v) => cust === "All" || v.customer === cust), [byType, cust])
  const oems = useMemo(() => [...new Set(byCust.map((v) => v.oem ?? "OEM not on file"))].sort(), [byCust])
  const oemSel = oems.includes(oem) ? oem : "All"
  const vehicles = useMemo(() => byCust.filter((v) => oemSel === "All" || (v.oem ?? "OEM not on file") === oemSel), [byCust, oemSel])

  const th = data?.thresholds
  const rows = useMemo(() => (th ? vehicles.map((v) => utilization(v, typed, th, data?.estimate_end ?? data?.as_of ?? null)) : []), [vehicles, typed, th, data])

  const attention = useMemo<Attention[]>(() => {
    if (!data || !th) return []
    const out: Attention[] = []
    const add = (a: Attention) => a.plates.length && out.push(a)
    const anyEst = rows.some((r) => r.achPct !== null)
    if (anyEst) {
      add({ sev: "high", title: "Underutilized vehicles", detail: `Below ${th.underutilized_below_pct}% of their customer estimated distance.`, plates: rows.filter((r) => r.band === "Underutilized").map((r) => r.v.plate), tag: "estimate" })
    }
    add({ sev: "high", title: "Battery inspection advised", detail: `SoH dropped ${th.inspection_excess_pct}%+ more than expected for the km covered (odometer ÷ km per 1% of its vehicle type).`, plates: vehicles.filter((v) => v.battery.inspection_advised).map((v) => v.plate), tag: "estimate" })
    add({ sev: "high", title: "Warranties approaching a limit", detail: `First limit within ${th.warranty_expiring_days} days or nearly used up.`, plates: vehicles.filter((v) => v.warranty.some((w) => w.status === "Expiring soon" || w.status === "Expired")).map((v) => v.plate), tag: "estimate" })
    add({ sev: "data", title: "Odometer missing, invalid or reset", detail: "Distance-based warranty, km per 1% and battery inspection leave these out.", plates: vehicles.filter((v) => !v.odometer.trusted).map((v) => v.plate), tag: "measured" })
    const dueContracts = data.amc_contracts.filter((c) => (c.status === "Renewal due" || c.status === "Expired") && vehicles.some((v) => v.amc.some((a) => a.contract_id === c.contract_id)))
    for (const c of dueContracts)
      out.push({ sev: "warning", title: `AMC ${c.contract_id ?? ""} ${c.status.toLowerCase()}`, detail: `${c.customer ?? ""} · ends ${fmtDate(c.end_date)}.`, plates: [], tag: "input" })
    return out.sort((a, b) => SEV_ORDER[a.sev] - SEV_ORDER[b.sev])
  }, [data, th, rows, vehicles])

  if (error) return <div className="error-box">Failed to load Insights: {error}</div>
  if (!data || !th) return <div className="loading">Loading insights…</div>

  const typeCount = (t: VType) => (t === "Flagged" ? flagged.size : all.filter((v) => v.vehicle_type === t).length)
  const cs = data.config_status

  return (
    <>
      <div className="ins-head">
        <div>
          <h1 className="ins-title">Insights · Vehicle Performance &amp; Lifecycle</h1>
          <p className="ins-sub">
            Data to {fmtDate(data.as_of)}. Inputs on file: {cs.warranty_policies} warranty policies · {cs.amc_contracts} AMC contracts{cs.amc_addenda ? ` + ${cs.amc_addenda} addendum${cs.amc_addenda === 1 ? "" : "s"}` : ""}.
          </p>
        </div>
      </div>

      <div className="panel ins-filters">
        <div className="ins-filter-row">
          <div className="header-segmented-nav ins-type-toggle" role="group" aria-label="Vehicle type">
            {(["Flagged", "Bus", "Truck"] as VType[]).map((t) => (
              <button key={t} className={`seg-pill ${vtype === t ? "active" : ""}`} onClick={() => setVtype(t)}>
                {t === "Flagged" ? "Flagged vehicles" : t === "Bus" ? "Buses" : "Trucks"} ({typeCount(t)})
              </button>
            ))}
          </div>
          <label>
            <span className="ins-filter-label">OEM</span>
            <select className="ins-select" value={oemSel} onChange={(e) => setOem(e.target.value)}>
              <option value="All">All OEMs</option>
              {oems.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          </label>
          <span className="ins-range-note">Date range: header picker{range.start || range.end ? ` (${range.start ?? "start"} – ${range.end ?? "latest"})` : " (all data)"}</span>
        </div>
        <div className="ins-filter-row">
          <span className="ins-filter-label">Customer</span>
          <div className="customer-nav" style={{ marginBottom: 0 }}>
            {["All", ...customers].map((c) => (
              <button key={c} className={`seg-pill ${cust === c ? "active" : ""}`} onClick={() => setCustomer(c)}>
                {c} ({c === "All" ? byType.length : byType.filter((v) => v.customer === c).length})
              </button>
            ))}
          </div>
        </div>
      </div>

      <nav className="ins-sections-nav" aria-label="Insights sections">
        <a href="#ins-utilization">1 · Vehicle utilization</a>
        <a href="#ins-revenue">2 · Revenue impact</a>
        <a href="#ins-battery">3 · Battery health</a>
        <a href="#ins-life">4 · Battery life estimation</a>
        <a href="#ins-warranty">5 · Warranty &amp; AMC</a>
      </nav>

      <UtilizationSummaryKpis rows={rows} th={th} months={data.months} asOf={data.as_of} fleet={all} rental={data.rental_income ?? null} />

      <div className="panel">
        <PanelHead title="Needs attention" note={`${vehicles.length} vehicles in this filter. Grouped by issue, most severe first.`} />
        {attention.length === 0 ? (
          <p className="ins-panel-note" style={{ padding: "0.9rem 1.25rem" }}>Nothing flagged for this filter.</p>
        ) : (
          attention.map((a) => (
            <div className="ins-attn-row" key={a.title}>
              <span className={`ins-sev ${a.sev}`}>{SEV_TEXT[a.sev]}</span>
              <div className="ins-attn-text">
                <div className="ins-attn-title">
                  {a.plates.length ? `${a.plates.length} · ` : ""}
                  {a.title}
                </div>
                <div className="ins-attn-detail">{a.detail}</div>
                {a.plates.length > 0 && <PlateList plates={a.plates} />}
              </div>
              <Tag kind={a.tag} />
            </div>
          ))
        )}
      </div>

      <UtilizationSection
        rows={rows}
        months={data.months}
        asOf={data.as_of}
        period={period}
        onPeriod={setPeriod}
        th={th}
        showType={vtype === "Flagged"}
        fleet={all}
        rental={data.rental_income ?? null}
        lifetime={data.customer_vehicles_lifetime ?? {}}
      />
      <BatterySection vehicles={vehicles} fleet={all} baselines={data.degradation_baselines} th={th} />
      <WarrantySection vehicles={vehicles} fleet={all} policies={data.warranty_policies} contracts={data.amc_contracts} th={th} />
      <NotRatedPanel vehicles={vehicles} />
    </>
  )
}
