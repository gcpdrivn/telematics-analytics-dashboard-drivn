"""Insights tab (fleet view): vehicle utilization vs OEM estimates, battery
health, battery-life data availability, OEM warranty and AMC.

Pure calculations over frames the backend already loads (data_loader's
cleaned utilization frame, dim_vehicle, active_stats, vehicle_soh_latest)
plus one hand-maintained config file -- nothing here queries BigQuery or
writes anywhere. Inputs that are not on file yet (OEM distance estimates,
assignment dates, warranty terms, AMC contracts) come only from that config
file; when it is empty the API says so and the page shows "Not on file"
instead of inventing a number.

Raw readings and calculated values are kept apart in the response: every
calculated field is named for what it is (estimate, derived, assumed)."""

from __future__ import annotations

import datetime as dt
import json
import math
import os
from pathlib import Path
from typing import Any

import pandas as pd

from backend import metrics

CONFIG_FILE = os.environ.get("INSIGHTS_CONFIG_FILE", "").strip() or str(
    Path(__file__).resolve().parent / "insights_config.json"
)

DEFAULT_THRESHOLDS: dict[str, float] = {
    # Utilization achievement bands (% of OEM estimate). Exceeding the
    # estimate is reported, never treated as bad by itself.
    "underutilized_below_pct": 70,
    "meeting_from_pct": 90,
    "meeting_to_pct": 110,
    "unusually_high_above_pct": 130,
    # A day with fewer than this many days of data is not banded at all.
    "min_days_for_band": 7,
    # Battery: expected drop = odometer ÷ (km per 1% of its vehicle type).
    # Inspection advised when the actual drop is this many percent above it.
    "inspection_excess_pct": 10,
    # SoH below this is not plausible (same rule as the main dashboard's SoH
    # chart): the vehicle is shown as not rated.
    "min_plausible_soh_pct": 50,
    # Warranty / AMC
    "warranty_expiring_days": 90,
    "warranty_expiring_used_pct": 90,
    "near_distance_limit_pct": 85,
    "amc_renewal_window_days": 60,
    # Odometer quality
    "odometer_invalid_below_km": 1000,
    "trip_vs_odometer_tolerance_pct": 10,
}

_EMPTY_CONFIG: dict[str, Any] = {
    "thresholds": {},
    "oem_distance_estimates": [],
    "vehicles": {},
    "warranty_policies": [],
    "amc_contracts": [],
}


def load_config(path: str | None = None) -> dict[str, Any]:
    """Reads the Insights config file. A missing file is the same as an
    empty one -- everything that depends on it is reported as not on file."""
    file = Path(path or CONFIG_FILE)
    if not file.exists():
        return json.loads(json.dumps(_EMPTY_CONFIG))
    raw = json.loads(file.read_text(encoding="utf-8"))
    cfg = json.loads(json.dumps(_EMPTY_CONFIG))
    for key in cfg:
        if key in raw and raw[key] is not None:
            cfg[key] = raw[key]
    return cfg


# ---------------------------------------------------------------- helpers


def _num(value: Any) -> float | None:
    if value is None:
        return None
    try:
        f = float(value)
    except (TypeError, ValueError):
        return None
    return None if math.isnan(f) else f


def _date(value: Any) -> dt.date | None:
    if value is None or value == "":
        return None
    try:
        ts = pd.Timestamp(value)
    except (TypeError, ValueError):
        return None
    return None if pd.isna(ts) else ts.date()


def _iso(value: Any) -> str | None:
    if value is None:
        return None
    if isinstance(value, dt.date) and not isinstance(value, dt.datetime):
        return value.isoformat()
    try:
        ts = pd.Timestamp(value)
    except (TypeError, ValueError):
        return None
    return None if pd.isna(ts) else ts.isoformat()


def _round(value: float | None, digits: int = 1) -> float | None:
    return None if value is None else round(value, digits)


def _clean_str(value: Any) -> str | None:
    if value is None or (isinstance(value, float) and math.isnan(value)):
        return None
    s = str(value).strip()
    return s or None


def _norm(value: Any) -> str:
    return (_clean_str(value) or "").lower()


def _match_estimate(estimates: list[dict], oem: str | None, vtype: str | None, model: str | None) -> dict | None:
    """Most specific OEM distance estimate for a vehicle: OEM + type + model
    beats OEM + type, which beats OEM alone. An entry with no OEM applies to
    every OEM (e.g. one figure for all buses) and loses to any OEM entry."""
    best, best_score = None, -1
    for e in estimates:
        if _num(e.get("km_per_month")) is None:
            continue
        score = 0
        if _clean_str(e.get("oem")):
            if _norm(e["oem"]) != _norm(oem):
                continue
            score += 4
        if e.get("vehicle_type"):
            if _norm(e["vehicle_type"]) != _norm(vtype):
                continue
            score += 1
        if e.get("vehicle_model"):
            if _norm(e["vehicle_model"]) != _norm(model):
                continue
            score += 2
        if score > best_score:
            best, best_score = e, score
    return best


def _match_policies(policies: list[dict], oem: str | None, vtype: str | None, model: str | None) -> list[dict]:
    """One policy per component (battery, vehicle): the most specific match."""
    by_component: dict[str, tuple[int, dict]] = {}
    for p in policies:
        if _norm(p.get("oem")) != _norm(oem):
            continue
        score = 0
        if p.get("vehicle_type"):
            if _norm(p["vehicle_type"]) != _norm(vtype):
                continue
            score += 1
        if p.get("vehicle_model"):
            if _norm(p["vehicle_model"]) != _norm(model):
                continue
            score += 2
        comp = _norm(p.get("component")) or "battery"
        if comp not in by_component or score > by_component[comp][0]:
            by_component[comp] = (score, p)
    return [p for _, p in by_component.values()]


def _km_per_pt(r: dict) -> float | None:
    """Odometer km this vehicle covered per 1 SoH point lost. Needs a BMS
    degradation above 0 and a trusted odometer."""
    deg = r["battery"]["degradation_pts"]
    km = r["odometer"]["current_km"]
    if deg is None or deg <= 0 or not r["odometer"]["trusted"] or not km:
        return None
    return km / deg


def _degradation_baselines(rows: list[dict]) -> dict[str, dict]:
    """Km per 1% battery degradation per vehicle type: the simple average of
    each vehicle's own km per 1% (odometer ÷ SoH points lost)."""
    groups: dict[str, list[float]] = {}
    for r in rows:
        k = _km_per_pt(r)
        if k is not None:
            groups.setdefault(r["vehicle_type"] or "?", []).append(k)
    return {
        vt: {"vehicle_type": vt, "n": len(ks), "km_per_pt": round(sum(ks) / len(ks), 1)}
        for vt, ks in groups.items()
    }


# ------------------------------------------------------------ main builder


def build_fleet(
    df_clean: pd.DataFrame,
    dim_vehicle: pd.DataFrame,
    active_stats: pd.DataFrame,
    soh_df: pd.DataFrame,
    config: dict[str, Any],
    today: dt.date | None = None,
    period_start: dt.date | None = None,
    period_end: dt.date | None = None,
    history_df: pd.DataFrame | None = None,
    history_stats: pd.DataFrame | None = None,
) -> dict[str, Any]:
    """df_clean / active_stats cover the period shown (the whole history in
    Lifetime view). For a date range, history_df / history_stats carry the
    unfiltered data so each vehicle's customer estimate starts from its first
    data day ever (or the range start, whichever is later), and a vehicle
    already onboarded but silent in the range is kept with 0 km."""
    th = {**DEFAULT_THRESHOLDS, **{k: v for k, v in (config.get("thresholds") or {}).items() if _num(v) is not None}}
    vehicles_cfg: dict[str, dict] = config.get("vehicles") or {}
    estimates: list[dict] = config.get("oem_distance_estimates") or []
    policies: list[dict] = config.get("warranty_policies") or []
    contracts: list[dict] = config.get("amc_contracts") or []

    if df_clean.empty:
        return {"as_of": None, "months": [], "vehicles": [], "degradation_baselines": [], "thresholds": th,
                "config_status": _config_status(config, 0), "warranty_policies": [], "amc_contracts": []}

    cols = ["Base License Plate", "Report Date", "Distance", "Customer", "Vehicle Model"]
    df = df_clean[cols].copy()
    df["Report Date"] = pd.to_datetime(df["Report Date"]).dt.normalize()
    as_of: dt.date = today or df["Report Date"].max().date()
    hdf = df
    if history_df is not None and not history_df.empty:
        hdf = history_df[cols].copy()
        hdf["Report Date"] = pd.to_datetime(hdf["Report Date"]).dt.normalize()
    # Last day the customer estimate runs to: the range end, but never past
    # the latest data date (a running month is pro-rated up to it).
    latest = hdf["Report Date"].max().date()
    estimate_end: dt.date = min(period_end, latest) if period_end else (today or latest)
    vtype_by_plate = {
        **(metrics.clubbed_vehicle_type(history_df).to_dict() if hdf is not df else {}),
        **metrics.clubbed_vehicle_type(df_clean).to_dict(),
    }

    dim = dim_vehicle.drop_duplicates("base_license_plate").set_index("base_license_plate")
    def _stat(stats: pd.DataFrame | None, col: str) -> dict:
        if stats is None or stats.empty or col not in stats.columns:
            return {}
        return stats.set_index("Base License Plate")[col].to_dict()

    # Range figures win; the full history fills in vehicles silent in the range.
    odo_by_plate = {**_stat(history_stats, "final_odometer"), **_stat(active_stats, "final_odometer")}
    kwh_by_plate = {**_stat(history_stats, "energy_km_per_kwh"), **_stat(active_stats, "energy_km_per_kwh")}
    soh_by_plate = (
        soh_df.drop_duplicates("base_license_plate").set_index("base_license_plate")
        if not soh_df.empty and "base_license_plate" in soh_df.columns else pd.DataFrame()
    )

    all_months: set[str] = set()
    rows: list[dict] = []
    range_groups = {p: g for p, g in df.groupby("Base License Plate")}
    hist_groups = {p: g for p, g in hdf.groupby("Base License Plate")} if hdf is not df else range_groups
    for plate in sorted(set(range_groups) | set(hist_groups)):
        hg = hist_groups.get(plate)
        if hg is None:
            hg = range_groups[plate]
        hg = hg.sort_values("Report Date")
        g = range_groups.get(plate)
        if g is None:
            g = hg.iloc[0:0]
        g = g.sort_values("Report Date")
        meta = g if not g.empty else hg
        vcfg = vehicles_cfg.get(plate) or {}
        assign_date_cfg = _date(vcfg.get("assignment_date"))
        # Onboarding = first data day ever (on/after assignment, if on file).
        onboard = hg if assign_date_cfg is None else hg[hg["Report Date"] >= pd.Timestamp(assign_date_cfg)]
        first_onboard = onboard["Report Date"].min().date() if not onboard.empty else None
        if g.empty and (first_onboard is None or first_onboard > estimate_end):
            continue  # not on the road yet in this period
        estimate_start = None
        if first_onboard is not None:
            estimate_start = max(first_onboard, period_start) if period_start else first_onboard
            if estimate_start > estimate_end:
                estimate_start = None
        customer = _clean_str(meta["Customer"].iloc[0])
        vtype = vtype_by_plate.get(plate)
        model = _clean_str(dim["vehicle_model"].get(plate)) if "vehicle_model" in dim.columns else None
        model = model or _clean_str(meta["Vehicle Model"].dropna().iloc[0] if meta["Vehicle Model"].notna().any() else None)
        oem = _clean_str(dim["oem"].get(plate)) if "oem" in dim.columns else None
        starting_odo = _num(dim["starting_odometer"].get(plate)) if "starting_odometer" in dim.columns else None

        # Fleet assignment baseline (config only -- not held in any table).
        assign_date = _date(vcfg.get("assignment_date"))
        assign_odo = _num(vcfg.get("assignment_odometer_km"))

        first_data = hg["Report Date"].min().date()
        window = g if assign_date is None else g[g["Report Date"] >= pd.Timestamp(assign_date)]
        has_km = window["Distance"].notna()
        data_days = int(has_km.sum())
        start = window["Report Date"].min().date() if not window.empty else None
        end = window["Report Date"].max().date() if not window.empty else None
        span_days = (end - start).days + 1 if start and end else 0
        rows_in_window = int(len(window))
        km = float(window.loc[has_km, "Distance"].sum())
        months: dict[str, dict] = {}
        for m, mg in window.groupby(window["Report Date"].dt.strftime("%Y-%m")):
            ok = mg["Distance"].notna()
            months[m] = {
                "km": round(float(mg.loc[ok, "Distance"].sum()), 1),
                "days": int(ok.sum()),
                "run_days": int((mg.loc[ok, "Distance"] > 0).sum()),
            }
            all_months.add(m)

        # Odometer and its quality checks (all measured).
        current_odo = _num(odo_by_plate.get(plate))
        base_odo = assign_odo if assign_odo is not None else starting_odo
        tol = 1 + th["trip_vs_odometer_tolerance_pct"] / 100
        odo_invalid = current_odo is None or (current_odo < th["odometer_invalid_below_km"] and km > th["odometer_invalid_below_km"])
        movement = None if odo_invalid or current_odo is None else current_odo - (base_odo or 0.0)
        odo_mismatch = movement is not None and (movement < 0 or km > movement * tol + 50)
        soh_row = soh_by_plate.loc[plate] if not soh_by_plate.empty and plate in soh_by_plate.index else None
        history_odo = _num(soh_row.get("history_odometer_km")) if soh_row is not None else None
        live_odo = _num(soh_row.get("odometer_km")) if soh_row is not None else None
        device_reset = history_odo is not None and live_odo is not None and live_odo < history_odo * metrics.SOH_ODOMETER_DISAGREE_RATIO
        # Fleetx's latest raw reading went below the stored one. The dashboard
        # keeps showing the last good reading, so the check above (which uses
        # it) cannot see the drop; count it as a reset too (user decision,
        # 12 Dec 2026).
        raw_odo = _num(soh_row.get("odometer_raw_km")) if soh_row is not None else None
        went_backwards = (
            raw_odo is not None and live_odo is not None and raw_odo < live_odo
            and bool(_clean_str(soh_row.get("odometer_flag")) or "")
        )
        # Disagreeing with trip distance is shown as a data note only; it no
        # longer makes the odometer untrusted (user decision, 10 Dec 2026).
        trusted = not odo_invalid and not device_reset and not went_backwards

        notes: list[str] = []
        if odo_invalid:
            notes.append("Odometer missing or invalid" + (f" (reads {current_odo:,.0f} km)" if current_odo is not None else ""))
        if odo_mismatch:
            notes.append("Trip distance and odometer movement disagree: possible duplicate trips or odometer reset")
        if device_reset:
            notes.append(f"Live odometer {live_odo:,.0f} km is far below history {history_odo:,.0f} km: likely device reset")
        if went_backwards:
            notes.append(f"Fleetx reading {raw_odo:,.0f} km is below the stored {live_odo:,.0f} km: odometer went backwards (likely reset)")
        gap_days = max(0, span_days - rows_in_window)
        missing_km_days = rows_in_window - data_days
        if window.empty:
            notes.append("No data in this period: counted as 0 km against the customer estimate")
        elif gap_days or missing_km_days:
            notes.append(f"{gap_days + missing_km_days} day(s) without usable distance: counted as 0 km against the customer estimate")
        incomplete = False
        if assign_date is not None and first_data > assign_date:
            incomplete = True
            notes.append(f"Data starts {first_data:%d %b %Y}, after assignment on {assign_date:%d %b %Y}: tracking period incomplete")
        elif assign_date is None and starting_odo is not None and starting_odo > th["odometer_invalid_below_km"]:
            incomplete = True
            notes.append(f"Had {starting_odo:,.0f} km before telemetry began: tracking period incomplete")

        # OEM estimate: vehicle-level entry wins, else OEM/type/model table.
        est_source = None
        km_per_month = _num(vcfg.get("oem_estimate_km_per_month"))
        if km_per_month is not None:
            est_source = "vehicle"
        else:
            match = _match_estimate(estimates, oem, vtype, model)
            if match:
                km_per_month = _num(match.get("km_per_month"))
                est_source = "oem_table"

        # Battery (measured SoH; degradation needs an initial SoH).
        soh = _num(soh_row.get("soh_pct")) if soh_row is not None else None
        soh_field = _clean_str(soh_row.get("soh_field")) if soh_row is not None else None
        # Generic 'soh' field: often a flat device default (99/100%), not a
        # BMS measurement. Shown and averaged for now, but it gives no
        # degradation, so it stays out of km per 1%, expected drop and
        # inspection.
        soh_generic = soh is not None and soh_field == "soh"
        soh_implausible = soh is not None and soh < th["min_plausible_soh_pct"]
        soh_credible = soh is not None and not soh_implausible
        initial_soh = _num(vcfg.get("initial_soh_pct"))
        degradation = None
        if soh_credible and not soh_generic:
            degradation = (initial_soh if initial_soh is not None else 100.0) - soh
        unrated_reason = None
        if soh is None:
            unrated_reason = "No SoH reported by the device"
        elif soh_implausible:
            unrated_reason = f"SoH under {th['min_plausible_soh_pct']:g}% reported: not plausible, likely a device fault"

        rows.append(
            {
                "plate": plate,
                "customer": customer,
                "vehicle_type": vtype,
                "oem": oem,
                "vehicle_model": model,
                "vin": _clean_str(vcfg.get("vin")),
                "fleetx_id": _clean_str(dim["fleetx_id"].get(plate)) if "fleetx_id" in dim.columns else None,
                "assignment": {
                    "date": _iso(assign_date),
                    "odometer_km": assign_odo,
                    "first_data_date": first_data.isoformat(),
                    "first_recorded_odometer_km": starting_odo,
                    "tracking_incomplete": incomplete,
                },
                "distance": {
                    "window_start": _iso(start),
                    "estimate_start": _iso(estimate_start),
                    "window_end": _iso(end),
                    "calendar_days": span_days,
                    "data_days": data_days,
                    "no_data_days": gap_days + missing_km_days,
                    "zero_km_days": int((window.loc[has_km, "Distance"] == 0).sum()),
                    "tracked_km": round(km, 1),
                    "avg_daily_km": _round(km / data_days if data_days else None),
                    "months": months,
                },
                "odometer": {
                    "current_km": current_odo,
                    "trusted": trusted,
                    "since_assignment_km": _round(current_odo - assign_odo) if trusted and assign_odo is not None and current_odo is not None else None,
                },
                "oem_estimate": {"km_per_month": km_per_month, "source": est_source},
                "battery": {
                    "soh_pct": soh,
                    "soh_field": soh_field,
                    "soh_reported_at": _iso(soh_row.get("soh_reported_at")) if soh_row is not None else None,
                    "soh_credible": soh_credible,
                    "soh_generic": soh_generic,
                    "unrated_reason": unrated_reason,
                    "initial_soh_pct": initial_soh,
                    "initial_soh_assumed": initial_soh is None,
                    "degradation_pts": _round(degradation, 2),
                    "nominal_pack_kwh": _num(vcfg.get("nominal_pack_kwh")),
                    "km_per_kwh": _num(kwh_by_plate.get(plate)),
                },
                "notes": notes,
                "_cfg": vcfg,
            }
        )

    # Battery: expected drop at this odometer from the vehicle type's km per
    # 1%; inspection when the actual drop is 10%+ above it.
    baselines = _degradation_baselines(rows)
    for r in rows:
        b = r["battery"]
        base = baselines.get(r["vehicle_type"] or "?")
        own = _km_per_pt(r)
        b["km_per_pt"] = round(own, 1) if own is not None else None
        b["expected_degradation_pts"] = None
        b["excess_over_expected_pct"] = None
        b["inspection_advised"] = False
        if base and b["degradation_pts"] is not None and r["odometer"]["trusted"] and r["odometer"]["current_km"]:
            expected = r["odometer"]["current_km"] / base["km_per_pt"]
            b["expected_degradation_pts"] = round(expected, 2)
            if expected > 0:
                excess = (b["degradation_pts"] / expected - 1) * 100
                b["excess_over_expected_pct"] = round(excess, 1)
                b["inspection_advised"] = excess >= th["inspection_excess_pct"]
        # Battery life: needs stored SoH history, which no table holds yet.
        b["life_estimate"] = {
            "available": False,
            "reason": "Only the latest SoH reading is stored; remaining life needs daily SoH history (30 days for a low-confidence rate, 90 days for forecasts).",
        }
        r["warranty"] = _warranty(r, policies, as_of, th)
        r["amc"] = _amc(r, contracts, as_of, th)
        r.pop("_cfg", None)

    return {
        "as_of": as_of.isoformat(),
        "estimate_end": estimate_end.isoformat(),
        "months": sorted(all_months),
        "vehicles": rows,
        "degradation_baselines": sorted(baselines.values(), key=lambda f: f["vehicle_type"]),
        "thresholds": th,
        "config_status": _config_status(config, len(rows)),
        "warranty_policies": policies,
        "amc_contracts": [_contract_status(c, as_of, th) for c in contracts],
    }


def _config_status(config: dict, n_vehicles: int) -> dict:
    vcfg = config.get("vehicles") or {}
    return {
        "config_file": CONFIG_FILE,
        "vehicles_total": n_vehicles,
        "oem_estimates": len([e for e in config.get("oem_distance_estimates") or [] if _num(e.get("km_per_month")) is not None]),
        "vehicles_with_assignment_date": len([v for v in vcfg.values() if _date(v.get("assignment_date"))]),
        "vehicles_with_assignment_odometer": len([v for v in vcfg.values() if _num(v.get("assignment_odometer_km")) is not None]),
        "vehicles_with_initial_soh": len([v for v in vcfg.values() if _num(v.get("initial_soh_pct")) is not None]),
        "vehicles_with_warranty_start": len([v for v in vcfg.values() if _date(v.get("warranty_start_date"))]),
        "warranty_policies": len(config.get("warranty_policies") or []),
        # Addenda (category "addendum") extend a main contract; counted on their own.
        "amc_contracts": len([c for c in config.get("amc_contracts") or [] if _norm(c.get("category")) != "addendum"]),
        "amc_addenda": len([c for c in config.get("amc_contracts") or [] if _norm(c.get("category")) == "addendum"]),
    }


# Projections further out than this are not shown (a vehicle that has barely
# moved would otherwise land past the year 9999 and crash the date maths).
MAX_PROJECTION_DAYS = 36_525  # 100 years


def _project(today: dt.date, remaining: float, per_day: float | None) -> dt.date | None:
    """Date a limit runs out at the current rate, or None when there is no rate
    or the date is more than 100 years away."""
    if not per_day or per_day <= 0:
        return None
    days = remaining / per_day
    return today + dt.timedelta(days=round(days)) if days <= MAX_PROJECTION_DAYS else None


def _warranty(r: dict, policies: list[dict], today: dt.date, th: dict) -> list[dict]:
    """Utilization of each limit the matching OEM policy defines (a null
    limit is not part of that OEM's policy and is skipped)."""
    vcfg = r.get("_cfg") or {}
    out = []
    for p in _match_policies(policies, r["oem"], r["vehicle_type"], r["vehicle_model"]):
        comp = _norm(p.get("component")) or "battery"
        start = _date(vcfg.get(f"{comp}_warranty_start_date")) or _date(vcfg.get("warranty_start_date"))
        end_override = _date(vcfg.get(f"{comp}_warranty_end_date")) or _date(vcfg.get("warranty_end_date"))
        limits = []
        avg = r["distance"]["avg_daily_km"]
        years = _num(p.get("max_years"))
        if years is not None or end_override is not None:
            if start is None and end_override is None:
                limits.append({"limit": "time", "available": False, "reason": "Warranty start date not on file"})
            else:
                end = end_override or (start + dt.timedelta(days=round(years * 365.25)))
                total = (end - start).days if start else None
                used = (today - start).days if start else None
                limits.append({
                    "limit": "time", "available": True,
                    "used": used, "limit_value": total, "unit": "days",
                    "used_pct": _round(used / total * 100) if used is not None and total else None,
                    "remaining": (end - today).days, "projected_end": end.isoformat(),
                })
        max_km = _num(p.get("max_km"))
        if max_km is not None:
            odo = r["odometer"]["current_km"]
            if not r["odometer"]["trusted"] or odo is None:
                limits.append({"limit": "distance", "available": False, "reason": "Odometer not trusted"})
            else:
                remaining = max(0.0, max_km - odo)
                proj = _project(today, remaining, avg)
                limits.append({
                    "limit": "distance", "available": True,
                    "used": round(odo), "limit_value": max_km, "unit": "km",
                    "used_pct": round(odo / max_km * 100, 1), "remaining": round(remaining),
                    "projected_end": _iso(proj),
                })
        max_cycles = _num(p.get("max_cycles"))
        if max_cycles is not None:
            pack = r["battery"]["nominal_pack_kwh"]
            kpk = r["battery"]["km_per_kwh"]
            odo = r["odometer"]["current_km"]
            if pack and kpk and odo and r["odometer"]["trusted"]:
                cycles = odo / (kpk * pack)
                per_day = (avg or 0) / (kpk * pack)
                remaining = max(0.0, max_cycles - cycles)
                proj = _project(today, remaining, per_day)
                limits.append({
                    "limit": "cycles", "available": True, "estimated": True,
                    "used": round(cycles), "limit_value": max_cycles, "unit": "cycles",
                    "used_pct": round(cycles / max_cycles * 100, 1), "remaining": round(remaining),
                    "projected_end": _iso(proj),
                })
            else:
                limits.append({"limit": "cycles", "available": False,
                               "reason": "No cycle count: needs a BMS cycle counter, or nominal pack kWh plus km/kWh"})
        min_soh = _num(p.get("min_soh_pct"))
        if min_soh is not None:
            soh = r["battery"]["soh_pct"] if r["battery"]["soh_credible"] else None
            if soh is None:
                limits.append({"limit": "min_soh", "available": False, "reason": "No credible SoH"})
            else:
                limits.append({
                    "limit": "min_soh", "available": True,
                    "used": round(soh, 1), "limit_value": min_soh, "unit": "% SoH",
                    "used_pct": None, "remaining": round(soh - min_soh, 1), "projected_end": None,
                    "note": "Projection needs SoH history",
                })
        dated = [l for l in limits if l.get("available") and l.get("projected_end")]
        first = min(dated, key=lambda l: l["projected_end"]) if dated else None
        status = "Active"
        if any(l.get("available") and ((l.get("used_pct") or 0) >= 100 or (l.get("remaining") is not None and l["remaining"] <= 0 and l["limit"] != "min_soh")) for l in limits):
            status = "Expired"
        elif any(l["limit"] == "min_soh" and l.get("available") and l["remaining"] <= 0 for l in limits):
            status = "Below guaranteed SoH"
        elif (first and (pd.Timestamp(first["projected_end"]).date() - today).days <= th["warranty_expiring_days"]) or any(
            (l.get("used_pct") or 0) >= th["warranty_expiring_used_pct"] for l in limits
        ):
            status = "Expiring soon"
        if not any(l.get("available") for l in limits):
            status = "Not enough data"
        out.append({
            "policy_id": p.get("policy_id"),
            "component": comp,
            "coverage": p.get("coverage"),
            "start_date": _iso(start),
            "limits": limits,
            "first_limit": first["limit"] if first else None,
            "first_limit_date": first["projected_end"] if first else None,
            "status": status,
            "near_distance_limit": any(l["limit"] == "distance" and (l.get("used_pct") or 0) >= th["near_distance_limit_pct"] for l in limits),
        })
    return out


def _contract_status(c: dict, today: dt.date, th: dict) -> dict:
    end = _date(c.get("end_date"))
    renew = _date(c.get("renewal_date"))
    days = (end - today).days if end else None
    status = "Unknown"
    if days is not None:
        status = "Expired" if days < 0 else "Renewal due" if days <= th["amc_renewal_window_days"] else "Active"
    elif _date(c.get("signed_date")):
        status = "Signed – end date not on file"
    # Signed between OEM and customer only; DRIVN's own wraparound / cover
    # note is still outstanding. Expiry and renewal alerts take precedence.
    if c.get("wraparound_pending") and status not in ("Expired", "Renewal due"):
        status = "Signed – wraparound pending"
    return {**c, "days_to_end": days, "status": status, "renewal_date": _iso(renew) or c.get("renewal_date")}


def _amc(r: dict, contracts: list[dict], today: dt.date, th: dict) -> list[dict]:
    out = []
    for c in contracts:
        plates = [p.strip() for p in c.get("plates") or [] if p]
        if plates and r["plate"] not in plates:
            continue
        if not plates and _norm(c.get("customer")) != _norm(r["customer"]):
            continue
        out.append(_contract_status(c, today, th))
    return out
