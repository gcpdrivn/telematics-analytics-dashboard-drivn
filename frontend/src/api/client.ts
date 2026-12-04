import type {
  Category,
  CrosstabCustomer,
  CrosstabResponse,
  CustomerAnalytics,
  CustomerName,
  DateRangeResponse,
  FleetOdometerTotal,
  KpiSummary,
  Scope,
  SohOdometerResponse,
  TrajectoryResponse,
  UptimeResponse,
  VehiclesResponse,
} from "./types"

/** Every page re-fetches everything on mount, so switching back to a tab you
 * were just on re-hits the network for identical data. Cache resolved
 * responses (keyed by URL) for a short TTL -- short enough that you still see
 * fresh data reasonably quickly, long enough that tab-switching within that
 * window is instant. Caching the in-flight promise (not just the resolved
 * value) also dedupes concurrent identical requests, e.g. React StrictMode's
 * double-invoke in dev. */
const CACHE_TTL_MS = 60_000
const cache = new Map<string, { promise: Promise<unknown>; expiresAt: number }>()

function getJSON<T>(path: string): Promise<T> {
  const cached = cache.get(path)
  if (cached && cached.expiresAt > Date.now()) {
    return cached.promise as Promise<T>
  }

  const promise = fetchWithRetry(path)
    .then((res) => {
      if (!res.ok) {
        throw new Error(`${path} -> ${res.status} ${res.statusText}`)
      }
      return res.json()
    })
    .catch((err) => {
      cache.delete(path)
      throw err
    })

  cache.set(path, { promise, expiresAt: Date.now() + CACHE_TTL_MS })
  return promise as Promise<T>
}

/** A page fires several API calls at once; for a new date range each one
 * makes the backend compute. Letting only a few run at a time keeps any
 * single call from queueing behind all the others past Netlify's proxy
 * timeout (the backend shares the work for identical ranges anyway). */
const MAX_CONCURRENT_REQUESTS = 4
let activeRequests = 0
const waiting: Array<() => void> = []

async function limited<T>(task: () => Promise<T>): Promise<T> {
  if (activeRequests >= MAX_CONCURRENT_REQUESTS) {
    await new Promise<void>((resolve) => waiting.push(resolve))
  }
  activeRequests++
  try {
    return await task()
  } finally {
    activeRequests--
    waiting.shift()?.()
  }
}

/** One retry, after a short pause, when the proxy times out (504), the
 * backend is briefly unavailable (502/503), or the request fails outright
 * ("Failed to fetch"). By the retry the backend has usually finished and
 * cached the result, so the second attempt is fast. Other errors (4xx, 500)
 * are returned as-is. */
const RETRY_STATUSES = new Set([502, 503, 504])
const RETRY_DELAY_MS = 2_500

async function fetchWithRetry(path: string): Promise<Response> {
  try {
    const res = await limited(() => fetch(path))
    if (!RETRY_STATUSES.has(res.status)) return res
  } catch {
    // network failure -- fall through to the single retry
  }
  await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS))
  return limited(() => fetch(path))
}

/** Absent (null) means "full available range" -- matches the backend's own
 * default when start_date/end_date aren't passed at all, so leaving the date
 * picker untouched behaves exactly like it did before this filter existed. */
export interface DateRange {
  start: string | null
  end: string | null
}

function withDateRange(params: URLSearchParams, range?: DateRange): URLSearchParams {
  if (range?.start) params.set("start_date", range.start)
  if (range?.end) params.set("end_date", range.end)
  return params
}

export function getKpiSummary(scope: Scope, range?: DateRange): Promise<KpiSummary> {
  const params = withDateRange(new URLSearchParams({ scope }), range)
  return getJSON(`/api/kpi-summary?${params}`)
}

export function getCustomerAnalytics(range?: DateRange): Promise<CustomerAnalytics> {
  const params = withDateRange(new URLSearchParams(), range)
  return getJSON(`/api/customers/analytics?${params}`)
}

export function getCrosstabMatrix(
  customer: CrosstabCustomer,
  range?: DateRange
): Promise<CrosstabResponse> {
  const params = withDateRange(new URLSearchParams({ customer }), range)
  return getJSON(`/api/crosstab-matrix?${params}`)
}

export function getVehicles(category: Category, range?: DateRange): Promise<VehiclesResponse> {
  const params = withDateRange(new URLSearchParams({ category }), range)
  return getJSON(`/api/vehicles?${params}`)
}

export function getVehicleTrajectories(
  customer: CustomerName,
  range?: DateRange
): Promise<TrajectoryResponse> {
  const params = withDateRange(new URLSearchParams({ customer }), range)
  return getJSON(`/api/vehicle-trajectories?${params}`)
}

export function getDateRange(): Promise<DateRangeResponse> {
  return getJSON(`/api/date-range`)
}

/** Never takes a DateRange -- both values are "as of the last morning ping". */
export function getSohOdometer(): Promise<SohOdometerResponse> {
  return getJSON(`/api/customers/soh-odometer`)
}

/** Never takes a DateRange -- the header shows this as a filter-proof figure. */
export function getFleetOdometerTotal(): Promise<FleetOdometerTotal> {
  return getJSON(`/api/fleet-odometer-total`)
}

export function getVehicleUptime(
  customer: CrosstabCustomer,
  range?: DateRange
): Promise<UptimeResponse> {
  const params = withDateRange(new URLSearchParams({ customer }), range)
  return getJSON(`/api/uptime?${params}`)
}

/** No existing helper does a non-JSON (file) fetch -- getJSON always calls
 * res.json(). This fetches the xlsx as a blob and triggers a normal browser
 * save-as via a throwaway <a download> link, same as any other file
 * download; nothing else in the app needed this before. */
export async function downloadUptimeExport(customer: CrosstabCustomer, range?: DateRange): Promise<void> {
  const params = withDateRange(new URLSearchParams({ customer }), range)
  const url = `/api/uptime/export?${params}`
  const res = await fetch(url)
  if (!res.ok) {
    throw new Error(`${url} -> ${res.status} ${res.statusText}`)
  }
  const blob = await res.blob()
  const disposition = res.headers.get("Content-Disposition") ?? ""
  const match = disposition.match(/filename="?([^"]+)"?/)
  const filename = match ? match[1] : "vehicle-uptime.xlsx"

  const objectUrl = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = objectUrl
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(objectUrl)
}
