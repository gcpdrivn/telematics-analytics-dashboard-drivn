// Insights tab (fleet view) API -- its own small fetch helper so the shared
// api/client.ts stays untouched. Same 60-second promise cache idea.
import type { DateRange } from "./client"

export interface InsightsMonth {
  km: number
  days: number
  /** Days with more than 0 km. */
  run_days: number
}

export interface WarrantyLimit {
  limit: "time" | "distance" | "cycles" | "min_soh"
  available: boolean
  reason?: string
  estimated?: boolean
  used?: number
  limit_value?: number
  unit?: string
  used_pct?: number | null
  remaining?: number
  projected_end?: string | null
  note?: string
}

export interface VehicleWarranty {
  policy_id: string | null
  component: string
  coverage: string | null
  start_date: string | null
  limits: WarrantyLimit[]
  first_limit: string | null
  first_limit_date: string | null
  status: string
  near_distance_limit: boolean
}

export interface AmcContract {
  contract_id?: string
  /** "addendum" = extends parent_contract_id (e.g. buses added later). */
  category?: string
  parent_contract_id?: string
  customer?: string
  plates?: string[]
  provider?: string
  start_date?: string
  end_date?: string
  renewal_date?: string | null
  signed_date?: string | null
  wraparound_pending?: boolean
  coverage?: string
  /** AMC price per km from the AMC tracker (midpoint where it gives a range). */
  amc_rate_inr_per_km?: number | null
  amc_rate_source?: string
  days_to_end: number | null
  status: string
}

export interface InsightsVehicle {
  plate: string
  customer: string | null
  vehicle_type: string | null
  oem: string | null
  vehicle_model: string | null
  vin: string | null
  fleetx_id: string | null
  assignment: {
    date: string | null
    odometer_km: number | null
    first_data_date: string
    first_recorded_odometer_km: number | null
    tracking_incomplete: boolean
  }
  distance: {
    window_start: string | null
    /** First day of the customer estimate: first data day ever (or the range start, if later). */
    estimate_start: string | null
    window_end: string | null
    calendar_days: number
    data_days: number
    no_data_days: number
    zero_km_days: number
    tracked_km: number
    avg_daily_km: number | null
    months: Record<string, InsightsMonth>
  }
  odometer: { current_km: number | null; trusted: boolean; since_assignment_km: number | null }
  oem_estimate: { km_per_month: number | null; source: "vehicle" | "oem_table" | null }
  battery: {
    soh_pct: number | null
    soh_field: string | null
    soh_reported_at: string | null
    soh_credible: boolean
    /** SoH from the generic "soh" field (often a flat device default): shown, but no degradation. */
    soh_generic: boolean
    unrated_reason: string | null
    initial_soh_pct: number | null
    initial_soh_assumed: boolean
    degradation_pts: number | null
    nominal_pack_kwh: number | null
    km_per_kwh: number | null
    /** This vehicle's own odometer km per 1 SoH point lost (BMS SoH, trusted odometer, drop > 0). */
    km_per_pt: number | null
    /** Odometer ÷ its vehicle type's km per 1% (fleet-wide). */
    expected_degradation_pts: number | null
    /** (actual drop ÷ expected drop − 1) × 100. */
    excess_over_expected_pct: number | null
    inspection_advised: boolean
    life_estimate: { available: boolean; reason: string }
  }
  warranty: VehicleWarranty[]
  amc: AmcContract[]
  notes: string[]
}

/** Km per 1% battery degradation per vehicle type, over the whole fleet:
 * the baseline the inspection rule compares each vehicle with. */
export interface DegradationBaseline {
  vehicle_type: string
  n: number
  km_per_pt: number
}

export interface InsightsThresholds {
  underutilized_below_pct: number
  meeting_from_pct: number
  meeting_to_pct: number
  unusually_high_above_pct: number
  min_days_for_band: number
  inspection_excess_pct: number
  /** Km per 1% degradation counts only vehicles with an odometer above this. */
  min_odometer_for_km_per_pt?: number
  warranty_expiring_days: number
  near_distance_limit_pct: number
  amc_renewal_window_days: number
}

export interface WarrantyPolicy {
  policy_id?: string
  oem?: string
  /** Name shown in the policies table when it differs from the fleet's OEM spelling (e.g. "Switch Mobility" for "Switch"). */
  oem_label?: string
  /** Models text shown in the policies table (display only; matching uses vehicle_type / vehicle_model). */
  models?: string
  /** Energy-throughput limit in kWh (e.g. Ashok Leyland "5 years or 5,00,000 kWh"). */
  max_energy_kwh?: number | null
  /** Pack size from the OEM sheet, used when no vehicle of this OEM is on the dashboard. */
  pack_kwh?: number | null
  vehicle_type?: string
  vehicle_model?: string
  component?: string
  max_years?: number | null
  max_km?: number | null
  max_cycles?: number | null
  cycle_definition?: string
  min_soh_pct?: number | null
  start_basis?: string
  coverage?: string
}

export interface InsightsFleetResponse {
  as_of: string | null
  /** Last day of the customer estimate: range end, capped at the latest data date. */
  estimate_end: string | null
  months: string[]
  vehicles: InsightsVehicle[]
  degradation_baselines: DegradationBaseline[]
  thresholds: InsightsThresholds
  config_status: {
    config_file: string
    vehicles_total: number
    oem_estimates: number
    vehicles_with_assignment_date: number
    vehicles_with_assignment_odometer: number
    vehicles_with_initial_soh: number
    vehicles_with_warranty_start: number
    warranty_policies: number
    amc_contracts: number
    /** AMC addenda (category "addendum"), counted apart from the main contracts. */
    amc_addenda?: number
  }
  warranty_policies: WarrantyPolicy[]
  amc_contracts: AmcContract[]
  /** Monthly rental income per customer from the local lease-rental file; null when not present. */
  rental_income?: RentalIncome | null
  /** Vehicles each customer has ever had data for (lifetime, any date range). */
  customer_vehicles_lifetime?: Record<string, number>
}

export interface RentalIncome {
  file: string
  last_month: string | null
  /** Dashboard customer -> "YYYY-MM" -> NET rental (₹). Months with no or zero rental are absent. */
  customers: Record<string, Record<string, number>>
  unmapped: string[]
}

const CACHE_TTL_MS = 60_000
const cache = new Map<string, { promise: Promise<unknown>; expiresAt: number }>()

export function getInsightsFleet(range?: DateRange): Promise<InsightsFleetResponse> {
  const params = new URLSearchParams()
  if (range?.start) params.set("start_date", range.start)
  if (range?.end) params.set("end_date", range.end)
  const path = `/api/insights/fleet?${params}`
  const cached = cache.get(path)
  if (cached && cached.expiresAt > Date.now()) return cached.promise as Promise<InsightsFleetResponse>
  const promise = fetch(path).then((res) => {
    if (!res.ok) {
      cache.delete(path)
      throw new Error(`${path} -> ${res.status} ${res.statusText}`)
    }
    return res.json()
  })
  cache.set(path, { promise, expiresAt: Date.now() + CACHE_TTL_MS })
  return promise as Promise<InsightsFleetResponse>
}
