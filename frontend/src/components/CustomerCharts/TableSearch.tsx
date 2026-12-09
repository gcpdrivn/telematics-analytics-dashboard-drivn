/** Search box shown beside a chart's "Hide table" button: filters the table's
 * rows by plate, customer or model (same look as the Vehicles table search). */
export function TableSearch({
  value,
  onChange,
  shown,
  total,
}: {
  value: string
  onChange: (v: string) => void
  shown: number
  total: number
}) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", flex: 1, minWidth: 220, maxWidth: 420 }}>
      <input
        type="search"
        aria-label="Search vehicles"
        placeholder="Search plate, customer, model…"
        value={value}
        onChange={(e) => onChange(e.target.value)}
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
      {value.trim() && (
        <span className="muted" style={{ fontSize: "0.8rem", whiteSpace: "nowrap" }}>
          {shown} of {total}
        </span>
      )}
    </div>
  )
}

/** True when the row's plate, customer or model contains the search text. */
export function matchesSearch(q: string, r: { plate: string; customer: string; vehicle_model?: string | null }): boolean {
  const s = q.trim().toLowerCase()
  if (!s) return true
  return [r.plate, r.customer, r.vehicle_model ?? ""].some((f) => f.toLowerCase().includes(s))
}
