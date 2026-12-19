import type { ReactNode } from "react"

export type TagKind = "measured" | "estimate" | "input" | "pending"

/** Measured = telematics reading; Estimate = calculated from measured data;
 * Input = from the Insights config file or typed on this page; Pending =
 * waits for data that is not on file yet. */
export function Tag(_props: { kind: TagKind; text?: string }) {
  // Badges are hidden on the page for now; callers keep their kind for reference.
  return null
}

export function Kpi({
  label,
  value,
  unit,
  sub,
  tag,
  valueExtra,
  children,
  valueSize,
}: {
  label: string
  value: string
  unit?: string
  sub: string
  tag: TagKind
  /** Shown right after the number (e.g. a dropdown toggle). */
  valueExtra?: ReactNode
  /** Font size of the value only (e.g. a plate number), label and sub-line unchanged. */
  valueSize?: string
  /** Shown under the sub-line (e.g. the opened dropdown list). */
  children?: ReactNode
}) {
  return (
    <div className="kpi-box">
      <div className="ins-kpi-top">
        <div className="kpi-label">{label}</div>
        <Tag kind={tag} />
      </div>
      <div className="kpi-num" style={valueSize ? { fontSize: valueSize } : undefined}>
        {value} {unit && <span className="kpi-unit">{unit}</span>}
        {valueExtra}
      </div>
      <div className="kpi-sub">{sub}</div>
      {children}
    </div>
  )
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="ins-empty">
      <strong>{title}</strong>
      {children && <span>{children}</span>}
    </div>
  )
}

export function PanelHead({ title, note, right }: { title: string; note?: ReactNode; right?: ReactNode }) {
  return (
    <div className="ins-panel-head">
      <div>
        <h3 className="ins-panel-title">{title}</h3>
        {note && <p className="ins-panel-note">{note}</p>}
      </div>
      {right}
    </div>
  )
}

export function Chip({ text, color }: { text: string; color: string }) {
  return (
    <span className="ins-chip" style={{ color, background: `${color}22` }}>
      {text}
    </span>
  )
}

export const CONFIG_HINT = "backend/insights_config.json"

/** Customer dropdown shown beside a table's search box. */
export function CustomerFilter({ value, options, onChange }: { value: string; options: string[]; onChange: (v: string) => void }) {
  return (
    <select className="ins-select ins-table-cust" aria-label="Filter by customer" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="All">All customers</option>
      {options.map((c) => (
        <option key={c} value={c}>
          {c}
        </option>
      ))}
    </select>
  )
}
