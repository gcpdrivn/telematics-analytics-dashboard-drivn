import { useEffect, useMemo, useState } from "react"
import { getKpiSummary, getVehicles } from "../api/client"
import type { Category, CustomerName, KpiSummary, Scope, VehiclesResponse } from "../api/types"
import { ALL_CUSTOMERS } from "../components/CustomerCharts/colors"
import { CustomerSelector } from "../components/CustomerSelector"
import { KpiCards } from "../components/KpiCards"
import { AvgKmDayChart } from "../components/AvgKmDayChart"
import { VehicleTable } from "../components/VehicleTable"
import { useCustomerFilter } from "../hooks/useCustomerFilter"
import { useDateRange } from "../hooks/useDateRange"

/** Shared shell for /buses and /trucks -- same layout (KPI cards, top5/bottom5
 * bar charts, master table), different category filter. */
export function CategoryPage({ category, label }: { category: Category; label: string }) {
  const [range] = useDateRange()
  const [urlCustomer, setUrlCustomer] = useCustomerFilter()
  const [kpi, setKpi] = useState<KpiSummary | null>(null)
  const [vehicles, setVehicles] = useState<VehiclesResponse | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setKpi(null)
    setVehicles(null)
    Promise.all([getKpiSummary(category as Scope, range), getVehicles(category, range)])
      .then(([k, v]) => {
        if (cancelled) return
        setKpi(k)
        setVehicles(v)
      })
      .catch((e) => !cancelled && setError(String(e)))
    return () => {
      cancelled = true
    }
  }, [category, range.start, range.end])

  // Vehicles the Avg km/day chart currently shows (legend-hidden customers left out).
  const [shownOnChart, setShownOnChart] = useState<number | null>(null)

  // Vehicles with no km yet (empty unless the backend sends them). Listed and counted, but never in the chart or benchmark.
  const noKm = useMemo(() => vehicles?.no_km_vehicles ?? [], [vehicles])

  // Available customers for this category (preserving ALL_CUSTOMERS order)
  const categoryCustomers = useMemo(() => {
    if (!vehicles) return []
    const present = new Set([...vehicles.vehicles, ...noKm].map((v) => v.customer))
    return ALL_CUSTOMERS.filter((c) => present.has(c))
  }, [vehicles, noKm])

  // Vehicles per customer.
  const customerCounts = useMemo(() => {
    const counts: Partial<Record<CustomerName, number>> = {}
    for (const v of [...(vehicles?.vehicles ?? []), ...noKm]) counts[v.customer] = (counts[v.customer] ?? 0) + 1
    return counts
  }, [vehicles, noKm])
  // Each customer's OEM in place of a plain count, e.g. "FreshBus (Azad)";
  // a count per OEM only when there are several: "ZingBus (Azad 7 · JBM 3)".
  const customerOems = useMemo(() => {
    const byCustomer = new Map<CustomerName, Map<string, number>>()
    for (const v of [...(vehicles?.vehicles ?? []), ...noKm]) {
      const oems = byCustomer.get(v.customer) ?? new Map<string, number>()
      const oem = v.oem || "Unknown OEM"
      oems.set(oem, (oems.get(oem) ?? 0) + 1)
      byCustomer.set(v.customer, oems)
    }
    const details: Partial<Record<CustomerName, string>> = {}
    for (const [cust, oems] of byCustomer) {
      const list = [...oems].sort((a, b) => b[1] - a[1])
      details[cust] = list.length === 1 ? list[0][0] : list.map(([o, n]) => `${o} ${n}`).join(" · ")
    }
    return details
  }, [vehicles, noKm, category])

  // If URL customer is not in this category's roster, fall back to "All"
  const customer = categoryCustomers.includes(urlCustomer as CustomerName) ? urlCustomer : "All"

  const filteredVehicles = useMemo(() => {
    if (!vehicles) return []
    if (customer === "All") return vehicles.vehicles
    return vehicles.vehicles.filter((v) => v.customer === customer)
  }, [vehicles, customer])
  const filteredNoKm = useMemo(
    () => (customer === "All" ? noKm : noKm.filter((v) => v.customer === customer)),
    [noKm, customer]
  )

  const benchmark = useMemo(() => {
    if (!filteredVehicles.length) return 0
    return Number((filteredVehicles.reduce((acc, v) => acc + v.avg_km_per_day, 0) / filteredVehicles.length).toFixed(1))
  }, [filteredVehicles])

  const below80Count = useMemo(() => {
    return filteredVehicles.filter((v) => v.is_below_80).length
  }, [filteredVehicles])

  if (error) return <div className="error-box">Failed to load: {error}</div>
  if (!kpi || !vehicles) return <div className="loading">Loading {label.toLowerCase()}…</div>

  return (
    <>
      <KpiCards kpi={kpi} perVehicleAverages />

      <div className="panel filter-bar">
        <span className="filter-bar-label">Filter by Customer</span>
        <CustomerSelector
          value={customer}
          onChange={setUrlCustomer}
          customers={categoryCustomers}
          counts={customerCounts}
          details={customerOems}
        />
      </div>

      <div className="panel" id="avg-km-day">
        <div className="panel-header">
          Avg km/day by Vehicle ({shownOnChart ?? filteredVehicles.length})
        </div>
        <div className="panel-body">
          <AvgKmDayChart vehicles={filteredVehicles} benchmarkVal={benchmark} colorByCustomer={customer === "All"} onShownCount={setShownOnChart} />
        </div>
      </div>

      <div className="panel" id="vehicle-table">
        <div className="panel-header">
          {label} {customer !== "All" ? `· ${customer}` : ""} ({filteredVehicles.length + filteredNoKm.length}) — {below80Count} below 80% active
          {filteredNoKm.length > 0 && ` · ${filteredNoKm.length} with no km yet`}
        </div>
        <VehicleTable vehicles={filteredVehicles} noKmVehicles={filteredNoKm} />
      </div>
    </>
  )
}
