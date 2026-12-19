import { lazy, Suspense } from "react"
import { Navigate, NavLink, Route, Routes, useLocation } from "react-router-dom"
import { DateRangePicker } from "./components/DateRangePicker"
import { FleetOdometerBanner } from "./components/FleetOdometerBanner"
import { ThemeToggle } from "./components/ThemeToggle"
import { useHashScroll } from "./hooks/useHashScroll"
import { BusesPage } from "./pages/BusesPage"
import { CustomersPage } from "./pages/CustomersPage"
import { GlossaryPage } from "./pages/GlossaryPage"
import { TrucksPage } from "./pages/TrucksPage"

// The Insights tab is live (16 Dec 2026). Set VITE_ENABLE_INSIGHTS=false at
// build time to hide it again.
const SHOW_INSIGHTS = import.meta.env.VITE_ENABLE_INSIGHTS !== "false"
const InsightsPage = SHOW_INSIGHTS
  ? lazy(() => import("./pages/InsightsPage").then((m) => ({ default: m.InsightsPage })))
  : null

function navClass({ isActive }: { isActive: boolean }) {
  return `seg-pill${isActive ? " active" : ""}`
}

export default function App() {
  // Preserve ?start=&end= across page nav -- a plain `to="/buses"` would
  // otherwise drop the date filter every time you switch tabs.
  const location = useLocation()
  useHashScroll()

  return (
    <div className="wrapper">
      <header className="header">
        <div className="header-brand">
          <div className="brand-badge">
            <span className="brand-logo">
              DRIVN<span className="brand-dot" />
            </span>
            <span className="brand-tagline">Fleet Telematics</span>
          </div>
          <FleetOdometerBanner />
        </div>
        <div className="header-controls">
          <nav className="header-segmented-nav">
            <NavLink to={{ pathname: "/customers", search: location.search }} className={navClass}>
              Customers
            </NavLink>
            <NavLink to={{ pathname: "/buses", search: location.search }} className={navClass}>
              Buses
            </NavLink>
            <NavLink to={{ pathname: "/trucks", search: location.search }} className={navClass}>
              Trucks
            </NavLink>
            {SHOW_INSIGHTS && (
              <NavLink to={{ pathname: "/insights", search: location.search }} className={navClass}>
                Insights
              </NavLink>
            )}
          </nav>
          <DateRangePicker />
          <NavLink
            to={{ pathname: "/glossary", search: location.search }}
            className={({ isActive }) => `btn-action btn-link${isActive ? " active" : ""}`}
            title="What each chart and number means"
          >
            📖 Glossary
          </NavLink>
          <ThemeToggle />
        </div>
      </header>

      <Routes>
        {/* Opening the dashboard lands on Insights (Customers if Insights is switched off). */}
        <Route
          path="/"
          element={
            InsightsPage ? (
              <Navigate to={{ pathname: "/insights", search: location.search, hash: location.hash }} replace />
            ) : (
              <CustomersPage />
            )
          }
        />
        <Route path="/buses" element={<BusesPage />} />
        <Route path="/trucks" element={<TrucksPage />} />
        <Route path="/customers" element={<CustomersPage />} />
        <Route path="/glossary" element={<GlossaryPage />} />
        {InsightsPage && (
          <Route
            path="/insights"
            element={
              <Suspense fallback={<div className="loading">Loading insights…</div>}>
                <InsightsPage />
              </Suspense>
            }
          />
        )}
      </Routes>
    </div>
  )
}
