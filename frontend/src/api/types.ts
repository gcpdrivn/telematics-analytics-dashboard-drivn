export interface DateRangeResponse {
  min_date: string
  max_date: string
}

export interface FleetOdometerTotal {
  total_odometer: number
  as_of_date: string
}

export type Scope = "all" | "Bus" | "Truck" | "customers"
export type Category = "all" | "Bus" | "Truck"
export type CustomerName =
  | "FreshBus"
  | "ZingBus"
  | "BillionE"
  | "AVG LOGISTICS"
  | "SWITCHLABS"
  | "Purple Mobility"
  | "Enviiirowheels"
  | "Flytta"
  | "Juleh"
  | "New Verma Travels"
  | "Fluxboon"
  | "Unknown Customer"
export type CrosstabCustomer = "All" | CustomerName

export interface KpiSummary {
  total_vehicles: number
  total_distance: number
  total_lifetime_distance: number
  daily_distance: number
  per_veh_daily_dist: number
  total_hours: number
  daily_hours: number
  per_veh_daily_hrs: number
  dist_label: string
  hours_label: string
  dist_unit_sub: string
  hours_unit_sub: string
  fleet_label: string
  fleet_breakdown: string
  fleet_prior: string
  peak_label: string
  peak_num: string
  peak_sub: string
  peak_prior: string
  /** How many of total_vehicles have no km yet. */
  no_km_count?: number
  /** Plates of the vehicles with no km yet. */
  no_km_plates?: string[]
}

export interface CustomerProfile {
  customer: CustomerName
  route: string
  vehicle_count: number
  total_distance: number
  total_hours: number
  avg_km_day_per_veh: number
  avg_hrs_day_per_veh: number
  active_days_avg: number
  total_days_avg: number
  share_pct: number
  oem: string
  avg_mileage_soc: number | null
  avg_mileage_kwh?: number | null
  avg_std_active: number
  avg_cv_pct: number
  vol_tier: string
  vol_class: string
  insight: string
}

export interface DowProfileEntry {
  DayOfWeek: string
  mean_dist: number
  std_dist: number
  samples: number
  volatility_pct: number
}

export interface ActiveTimelineSeries {
  counts: number[]
  pcts: number[]
  fleet_sizes: number[]
  fleet_size: number
}

export interface ActiveTimeline extends Record<CustomerName, ActiveTimelineSeries> {
  dates: string[]
  total: ActiveTimelineSeries
}

export interface CustomerAnalytics {
  customers_all: CustomerProfile[]
  customers_top3: CustomerProfile[]
  customer_box_data: Record<CustomerName, number[]>
  dow_labels: string[]
  dow_profiles: Record<CustomerName, DowProfileEntry[]>
  active_timeline: ActiveTimeline
}

export interface DistanceBand {
  id: string
  name: string
}

export interface VehicleDetail {
  p: string
  km: number
  hrs: number
  spd: number
  c: string
  m: string
}

export interface CrosstabByDate {
  date: string
  total: number
  counts: number[]
  pcts: number[]
  vehs: string[][]
  veh_details: VehicleDetail[][]
  kms: number[]
}

export interface PeakRun {
  plate: string
  km: number
  date: string
  cust: string
}

export interface CrosstabResponse {
  customer: CrosstabCustomer
  dates: string[]
  bands: DistanceBand[]
  total_runs: number
  summary_counts: number[]
  summary_pcts: number[]
  long_share: number
  mid_share: number
  short_share: number
  long_title: string
  mid_title: string
  short_title: string
  peak_run: PeakRun | null
  by_date: CrosstabByDate[]
}

export interface VehicleRecord {
  rank: number
  plate: string
  vehicle_type: "Bus" | "Truck"
  customer: CustomerName
  vehicle_model: string
  /** The vehicle's OEM from dim_vehicle (e.g. "IPLT", "TATA"); null when not on file. */
  oem?: string | null
  active_days: number
  total_days: number
  active_rate_pct: number
  is_below_80: boolean
  avg_km_per_day: number
  avg_hours_per_day: number
  total_distance: number
  total_hours: number
  final_odometer: number | null
  mileage_km_soc: number | null
  est_daily_soc_pct: number | null
  active_days_count: number
  active_mean_dist: number
  active_std_dist: number
  active_cv_pct: number
  volatility_tier: string
  volatility_class: string
  daily_distance_history: (number | null)[]
  /** Lifetime energy consumed to date, kWh (Fleetx). Optional/null until the
   * backend serves it -- the Energy Efficiency vs Odometer card leaves such
   * vehicles unplotted rather than guessing. */
  energy_kwh?: number | null
  /** Lifetime km ÷ lifetime kWh (final_odometer ÷ energy_kwh). */
  energy_km_per_kwh?: number | null
  /** Live odometer as of the last morning ping (same reading as the SoH chart). */
  live_odometer_km?: number | null
  /** Set (YYYY-MM-DD) when final_odometer is the last good reading because
   * Fleetx's current odometer is a device fault. */
  odometer_last_good_date?: string | null
  /** km/kWh over the last 3 / 7 / 15 complete days (keys "3", "7", "15"); absent = no energy trips then. */
  energy_windows?: Partial<Record<EnergyWindow, EnergyWindowStats>> | null
  /** Last day those windows end on (YYYY-MM-DD). */
  energy_window_end?: string | null
}

export type EnergyWindow = "1" | "3" | "7" | "15"

export interface EnergyWindowStats {
  km: number
  kwh: number
  km_per_kwh: number | null
}

export interface VehiclesResponse {
  total_count: number
  category: Category
  below_80_count: number
  benchmark_mean_km_day: number
  benchmark_mean_hrs_day: number
  vehicles: VehicleRecord[]
  /** Vehicles with no km yet (absent unless the backend has
   * LOCAL_SHOW_NO_KM_VEHICLES=1). Kept apart from `vehicles` so no
   * average or chart counts them. */
  no_km_vehicles?: NoKmVehicle[]
}

export interface NoKmVehicle {
  plate: string
  vehicle_type: "Bus" | "Truck"
  customer: CustomerName
  vehicle_model: string | null
  oem: string | null
  final_odometer: number | null
}

export interface TrajectoryVehicle {
  plate: string
  soc: number | null
  soc_str: string
  avg_km: number
  // null = the vehicle's device reported nothing that day (transmission gap),
  // distinct from a real 0 (device reported fine, vehicle just didn't move).
  distances: (number | null)[]
  gps_disconnections: (number | null)[]
}

export interface TrajectoryResponse {
  customer: CustomerName
  dates: string[]
  notice: string
  vehicles: TrajectoryVehicle[]
}

export type GeneralUptimeStatus = "RAN" | "NOT_RUN" | "NOT_SURE" | "NO_DATA"
export type DetailedUptimeStatus =
  | "RAN_CONFIRMED"
  | "RAN_INFERRED"
  | "NOT_RUN_CONFIRMED"
  | "NOT_RUN_INFERRED_SINGLE"
  | "NOT_RUN_INFERRED_MULTI"
  | "NOT_RUN_ONGOING"
  | "INDETERMINATE"
  | "NO_DATA"

export type CombinedUptimeStatus = "RUNNING_STABLE" | "RUNNING_UNSTABLE" | "STOPPED_STABLE" | "NOT_ONBOARDED"

export interface UptimeLegendItem {
  index: number
  status: string
  label: string
  color: string | null
}

export interface UptimeDay {
  date: string
  general_status: GeneralUptimeStatus
  detailed_status: DetailedUptimeStatus
  combined_status: CombinedUptimeStatus
  distance: number | null
  note: string | null
}

export interface VehicleUptime {
  vehicle_number: string
  vehicle_type: "Bus" | "Truck"
  vehicle_model: string
  customer_name: CustomerName
  uptime_pct: number | null
  ran_days: number
  not_run_days: number
  not_sure_days: number
  not_onboarded_days: number
  total_days: number
  daily: UptimeDay[]
}

export interface UptimeResponse {
  dates: string[]
  vehicles: VehicleUptime[]
  legend_general: UptimeLegendItem[]
  legend_detailed: UptimeLegendItem[]
  legend_combined: UptimeLegendItem[]
}

export interface SohOdometerPoint {
  plate: string
  customer: CustomerName
  vehicle_type: "Bus" | "Truck"
  oem: string | null
  vehicle_model: string | null
  soh_pct: number
  odometer_km: number
  soh_reported_at: string | null
  odometer_reported_at: string | null
  device: string
  /** SoH is a device default, or the live odometer disagrees with history -- drawn hollow. */
  flagged: boolean
  /** The morning odometer was a device fault; odometer_km is the last good reading. */
  odometer_last_good?: boolean
  notes: string[]
}

export interface SohOdometerResponse {
  rows: SohOdometerPoint[]
  missing_soh: { plate: string; customer: CustomerName; vehicle_type: "Bus" | "Truck" }[]
  last_pinged_at: string | null
}
