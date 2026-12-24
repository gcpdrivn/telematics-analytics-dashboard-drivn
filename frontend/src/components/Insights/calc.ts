// Pure calculations for the Insights fleet view. Everything here works on
// the /api/insights/fleet response plus any OEM estimates typed into the page
// (what-if values, never saved).
import type { InsightsThresholds, InsightsVehicle, RentalIncome } from "../../api/insights"

export const DAYS_PER_MONTH = 30.4

export type Band =
  | "Underutilized"
  | "Below estimate"
  | "Meeting estimate"
  | "Exceeding estimate"
  | "Unusually high"
  | "No customer estimate"
  | "Too little data"

export const BAND_ORDER: Band[] = [
  "Underutilized",
  "Below estimate",
  "Meeting estimate",
  "Exceeding estimate",
  "Unusually high",
  "No customer estimate",
  "Too little data",
]

export const BAND_COLOR: Record<Band, string> = {
  Underutilized: "#e02424",
  "Below estimate": "#ea9234",
  "Meeting estimate": "#5cb030",
  "Exceeding estimate": "#3b82f6",
  "Unusually high": "#9333ea",
  "No customer estimate": "#94a3b8",
  "Too little data": "#94a3b8",
}

/** "OEM|Type": the key an OEM estimate typed on the page applies to. */
export function estimateKey(v: InsightsVehicle): string {
  return `${v.oem ?? "OEM not on file"}|${v.vehicle_type ?? "?"}`
}

export type EstimateSource = "vehicle" | "oem_table" | "entered" | null

export interface UtilRow {
  v: InsightsVehicle
  kmPerMonth: number | null
  source: EstimateSource
  estKm: number | null
  varianceKm: number | null
  achPct: number | null
  band: Band
  avgMonthlyKm: number | null
  /** Customer estimate per month ("YYYY-MM"), from the vehicle's first data day ever (or the range start) to the estimate end. */
  monthEst: Record<string, number>
  /** Days of each month the estimate covers. */
  monthDays: Record<string, number>
}

/** A month counts as low data when a vehicle with an estimate ran on fewer
 * than this many days (or fewer than the days the month covers, if less). */
export const LOW_RUN_DAYS = 10

/** Divisor for a part month: the customer estimate ÷ 30 × days covered. */
export const PART_MONTH_DAYS = 30

const DAY_MS = 86_400_000
const utc = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)))

/** Customer estimate per calendar month between start and asOf (both
 * inclusive). A month covered in full gets the whole km/month; a part month
 * (the first month of tracking, or the running month) gets km/month ÷ 30 ×
 * the days covered. Days without data inside the period still count. */
export function monthlyEstimates(
  kmPerMonth: number,
  start: string,
  asOf: string,
  daysOut?: Record<string, number>
): Record<string, number> {
  const out: Record<string, number> = {}
  const s = utc(start)
  const e = utc(asOf)
  if (e < s) return out
  let y = Number(start.slice(0, 4))
  let m = Number(start.slice(5, 7)) - 1
  for (;;) {
    const mStart = Date.UTC(y, m, 1)
    if (mStart > e) break
    const mEnd = Date.UTC(y, m + 1, 0)
    const covered = Math.round((Math.min(mEnd, e) - Math.max(mStart, s)) / DAY_MS) + 1
    const inMonth = Math.round((mEnd - mStart) / DAY_MS) + 1
    const key = `${y}-${String(m + 1).padStart(2, "0")}`
    out[key] = covered >= inMonth ? kmPerMonth : (kmPerMonth / PART_MONTH_DAYS) * covered
    if (daysOut) daysOut[key] = covered
    m += 1
    if (m === 12) {
      m = 0
      y += 1
    }
  }
  return out
}

/** Band from achievement; fewer than min_days_for_band data days = too little data. */
export function bandFor(achPct: number | null, dataDays: number, th: InsightsThresholds): Band {
  if (dataDays < th.min_days_for_band) return "Too little data"
  if (achPct === null) return "No customer estimate"
  return achPct < th.underutilized_below_pct
    ? "Underutilized"
    : achPct < th.meeting_from_pct
      ? "Below estimate"
      : achPct <= th.meeting_to_pct
        ? "Meeting estimate"
        : achPct <= th.unusually_high_above_pct
          ? "Exceeding estimate"
          : "Unusually high"
}

/** Achievement = actual km ÷ customer estimate × 100. The estimate is the
 * full km/month for every complete month and km/month ÷ 30 × days for a part
 * month (first month of tracking, running month). A vehicle-level estimate
 * from the config file always wins over a typed one. */
export function utilization(
  v: InsightsVehicle,
  typed: Record<string, string>,
  th: InsightsThresholds,
  asOf: string | null
): UtilRow {
  let kmPerMonth = v.oem_estimate.km_per_month
  let source: EstimateSource = v.oem_estimate.source
  const t = typed[estimateKey(v)]
  if (source !== "vehicle" && t !== undefined && t.trim() !== "") {
    const n = Number(t)
    if (Number.isFinite(n) && n > 0) {
      kmPerMonth = n
      source = "entered"
    }
  }
  const d = v.distance
  // Estimate runs from the first data day ever (or the range start, if
  // later) -- not from the first data day inside the range -- so an
  // onboarded vehicle silent for part or all of a month is still counted.
  const estStart = d.estimate_start ?? d.window_start
  const monthDays: Record<string, number> = {}
  const monthEst = kmPerMonth !== null && estStart && asOf ? monthlyEstimates(kmPerMonth, estStart, asOf, monthDays) : {}
  const estKm = kmPerMonth !== null && Object.keys(monthEst).length ? Object.values(monthEst).reduce((a, b) => a + b, 0) : null
  const achPct = estKm ? (d.tracked_km / estKm) * 100 : null
  const band = bandFor(achPct, d.data_days, th)
  return {
    v,
    kmPerMonth,
    source,
    estKm,
    varianceKm: estKm !== null ? d.tracked_km - estKm : null,
    achPct,
    band,
    avgMonthlyKm: d.avg_daily_km !== null ? d.avg_daily_km * DAYS_PER_MONTH : null,
    monthEst,
    monthDays,
  }
}

/** Lifetime = the chart by month and the table over every month in the data. */
export type Period = "Monthly" | "Quarterly" | "Yearly" | "Lifetime"

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

export function monthLabel(ym: string): string {
  return `${MONTHS[Number(ym.slice(5, 7)) - 1]} '${ym.slice(2, 4)}`
}

export interface PeriodPoint {
  label: string
  actualKm: number
  estKm: number
  /** Actual km of only the vehicles that have an estimate -- the numerator of achievement. */
  actualWithEstKm: number
  vehicleDays: number
  achPct: number | null
  partial: boolean
  /** Vehicles with an estimate that ran on fewer than LOW_RUN_DAYS days in a month of this period. */
  lowData: LowDataEntry[]
}

export interface LowDataEntry {
  plate: string
  customer: string | null
  vehicleType: string | null
  month: string
  runDays: number
  coveredDays: number
  /** Actual km that month and the customer estimate for it. */
  km: number
  estKm: number
}

/** Chart bucket of a month ("Nov '26", "Q4 '26", "2026"). Lifetime charts by month. */
export function periodOf(m: string, period: Period): string {
  const y = m.slice(0, 4)
  if (period === "Yearly") return y
  if (period === "Quarterly") return `Q${Math.floor((Number(m.slice(5, 7)) - 1) / 3) + 1} '${y.slice(2)}`
  return monthLabel(m)
}

/** The as-of month when it is still running (as_of is not its last day), else null. */
export function runningMonth(asOf: string | null): string | null {
  if (!asOf) return null
  const last = new Date(Date.UTC(Number(asOf.slice(0, 4)), Number(asOf.slice(5, 7)), 0)).getUTCDate()
  return Number(asOf.slice(8, 10)) === last ? null : asOf.slice(0, 7)
}

/** One vehicle over the period picked on the chart (or every month, for Lifetime). */
export interface PeriodRow {
  r: UtilRow
  km: number
  /** Km only in the months that have an estimate: what the chart's
   * achievement uses (customer aggregation sums this). */
  kmWithEst: number
  estKm: number | null
  varianceKm: number | null
  achPct: number | null
  band: Band
  /** Days with km > 0, and days the estimate covers, over the period. */
  runDays: number
  coveredDays: number
  /** A completed month in the period with fewer than LOW_RUN_DAYS running days. */
  lowData: boolean
}

/** Vehicle table for the picked period: actual km, estimate, achievement and
 * band summed over the period's months. Vehicles with neither an estimate nor
 * km in the period (not onboarded yet) are left out. */
export function periodRows(
  rows: UtilRow[],
  months: string[],
  period: Period,
  label: string | null,
  asOf: string | null,
  th: InsightsThresholds
): PeriodRow[] {
  const inPeriod = months.filter((m) => period === "Lifetime" || periodOf(m, period) === label)
  const running = runningMonth(asOf)
  const out: PeriodRow[] = []
  for (const r of rows) {
    let km = 0
    let kmWithEst = 0
    let est = 0
    let hasEst = false
    let hasKm = false
    let dataDays = 0
    let runDays = 0
    let coveredDays = 0
    let lowData = false
    for (const m of inPeriod) {
      const b = r.v.distance.months[m]
      if (b) {
        km += b.km
        dataDays += b.days
        runDays += b.run_days ?? 0
        if (b.km > 0) hasKm = true
      }
      const e = r.monthEst[m]
      if (e !== undefined) {
        hasEst = true
        est += e
        kmWithEst += b?.km ?? 0
        const covered = r.monthDays[m] ?? 0
        coveredDays += covered
        if (m !== running && (b?.run_days ?? 0) < Math.min(LOW_RUN_DAYS, covered)) lowData = true
      }
    }
    if (!hasEst && !hasKm) continue
    const estKm = hasEst ? est : null
    const achPct = estKm ? (km / estKm) * 100 : null
    out.push({
      r,
      km,
      kmWithEst,
      estKm,
      varianceKm: estKm !== null ? km - estKm : null,
      achPct,
      band: bandFor(achPct, dataDays, th),
      runDays,
      coveredDays,
      lowData,
    })
  }
  return out
}

/** Groups month buckets into the chosen period. The as-of month is marked
 * partial so a half month is not read as a dip. */
export function periodSeries(rows: UtilRow[], months: string[], period: Period, asOf: string | null): PeriodPoint[] {
  const groupOf = (m: string) => periodOf(m, period)
  const asOfMonth = asOf ? asOf.slice(0, 7) : null
  const asOfIsMonthEnd = asOfMonth !== null && runningMonth(asOf) === null
  const order: string[] = []
  const acc = new Map<string, PeriodPoint>()
  for (const m of months) {
    const g = groupOf(m)
    if (!acc.has(g)) {
      order.push(g)
      acc.set(g, { label: g, actualKm: 0, estKm: 0, actualWithEstKm: 0, vehicleDays: 0, achPct: null, partial: false, lowData: [] })
    }
    const p = acc.get(g)!
    if (m === asOfMonth && !asOfIsMonthEnd) p.partial = true
    for (const r of rows) {
      const b = r.v.distance.months[m]
      if (b) {
        p.actualKm += b.km
        p.vehicleDays += b.days
      }
      const est = r.monthEst[m]
      if (est !== undefined) {
        p.estKm += est
        p.actualWithEstKm += b?.km ?? 0
        const covered = r.monthDays[m] ?? 0
        const runDays = b?.run_days ?? 0
        // The running month is still in progress: no low-data list for it.
        const running = m === asOfMonth && !asOfIsMonthEnd
        if (!running && runDays < Math.min(LOW_RUN_DAYS, covered)) p.lowData.push({ plate: r.v.plate, customer: r.v.customer, vehicleType: r.v.vehicle_type, month: m, runDays, coveredDays: covered, km: b?.km ?? 0, estKm: est })
      }
    }
  }
  return order.map((g) => {
    const p = acc.get(g)!
    return { ...p, achPct: p.estKm > 0 ? (p.actualWithEstKm / p.estKm) * 100 : null }
  })
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

export function mean(xs: number[]): number | null {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—"
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso)
  if (Number.isNaN(d.getTime())) return "—"
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`
}

// ---------------------------------------------------------------- rental

/** A vehicle counts as present in a month when it has data that month. */
export function presentIn(v: InsightsVehicle, m: string): boolean {
  return (v.distance.months[m]?.days ?? 0) > 0
}

/** Customer -> month -> vehicles present (whole fleet, buses and trucks together). */
export function fleetCountByMonth(fleet: InsightsVehicle[]): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {}
  for (const v of fleet) {
    const c = v.customer ?? "Unknown Customer"
    for (const m of Object.keys(v.distance.months)) {
      if (!presentIn(v, m)) continue
      out[c] ??= {}
      out[c][m] = (out[c][m] ?? 0) + 1
    }
  }
  return out
}

export interface RentalShare {
  parts: { m: string; rent: number; n: number; share: number }[]
  total: number
}

/** Rental per vehicle over the given months = customer's rental that month ÷ its
 * vehicles present that month, added up. Months with no rental for the customer
 * in the file (or the vehicle absent) are left out; null when none is left. */
export function rentalShare(
  v: InsightsVehicle,
  months: string[],
  rental: RentalIncome | null,
  counts: Record<string, Record<string, number>>
): RentalShare | null {
  const c = v.customer ?? "Unknown Customer"
  const byMonth = rental?.customers[c] ?? {}
  const parts = months
    .filter((m) => byMonth[m] !== undefined && presentIn(v, m) && (counts[c]?.[m] ?? 0) > 0)
    .map((m) => ({ m, rent: byMonth[m], n: counts[c][m], share: byMonth[m] / counts[c][m] }))
  return parts.length ? { parts, total: parts.reduce((a, p) => a + p.share, 0) } : null
}

/** Over the months that have rental: ₹ per estimated km = rental ÷ estimate km;
 * actual ₹/km = rental ÷ actual km; excess km revenue = excess km × ₹ per estimated km. */
export function overRevenue(r: UtilRow, rent: RentalShare | null) {
  const ms = rent ? rent.parts.map((p) => p.m) : []
  const estR = ms.reduce((a, m) => a + (r.monthEst[m] ?? 0), 0)
  const actR = ms.reduce((a, m) => a + (r.v.distance.months[m]?.km ?? 0), 0)
  const estRate = rent && estR > 0 ? rent.total / estR : null
  const actRate = rent && actR > 0 ? rent.total / actR : null
  const amount = estRate !== null ? Math.max(0, actR - estR) * estRate : null
  return { estRate, actRate, amount }
}

export const isUnderRow = (pr: PeriodRow) => pr.band === "Underutilized" && !!pr.estKm
export const isOverRow = (pr: PeriodRow, th: InsightsThresholds) =>
  !!pr.estKm && pr.achPct !== null && pr.achPct > th.meeting_to_pct && pr.band !== "Too little data"
