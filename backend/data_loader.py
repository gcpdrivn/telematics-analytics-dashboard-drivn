"""Loads BigQuery tables into pandas, with an in-process TTL cache.

Columns are renamed back to the originals used throughout
Analysis/generate_presentation_report.py (e.g. 'Base License Plate', not
'base_license_plate') so backend/metrics.py can be a near-verbatim port of
that script rather than a column-name-translated rewrite.
"""

from __future__ import annotations

import datetime as dt
from zoneinfo import ZoneInfo
import json
import logging
import os
import threading
import time
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pandas as pd
from google.api_core.exceptions import NotFound
from google.cloud import bigquery
from google.oauth2 import service_account

from backend import metrics
from ingestion.api_transform import MAX_PLAUSIBLE_DAILY_DISTANCE_KM
from ingestion.config import Settings, load_settings

_UTILIZATION_RENAMES = {
    "license_plate_raw": "License Plate / Vehicle Number",
    "base_license_plate": "Base License Plate",
    "distance_km": "Distance",
    "vehicle_name": "Vehicle Name",
    "running_time_hours": "Running Time (in hours)",
    "group_name": "Group Name",
    "gps_disconnection_count": "GPS Disconnection count",
    "vehicle_type": "Vehicle Type",
    "vehicle_maker": "Vehicle Maker",
    "vehicle_model": "Vehicle Model",
    "avg_daily_operating_hours": "Avg. Daily Operating Time (in hours)",
    "stoppages_count": "Stoppages Count",
    "max_speed": "Max Speed",
    "start_location": "Start Location",
    "end_location": "End Location",
    "average_speed": "Average Speed",
    "start_date": "Start Date",
    "end_date": "End Date",
    "closing_odometer": "Closing Odometer",
    "opening_odometer": "Opening Odometer",
    "report_date": "Report Date",
}

_ODOMETER_RESOLVED_RENAMES = {
    "base_license_plate": "Base License Plate",
    "report_date": "Report Date",
    "distance_by_odometer": "Distance By Odometer",
    "boundary_gap_distance": "Boundary Gap Distance",
}

CACHE_TTL_SECONDS = float(os.environ.get("BACKEND_CACHE_TTL_SECONDS", "300"))

# Which utilization table the dashboard reads: "excel" (utilization_daily,
# the default -- what's been live all along) or "api" (utilization_daily_api,
# the Fleetx-API-sourced shadow table from the Excel->API migration). Both
# share UTILIZATION_SCHEMA exactly, so switching is just picking a table --
# no other backend code needs to change. Not a per-request toggle: pick one,
# restart the service (Cloud Run picks up the new env var on redeploy), and
# the source in use is visible at GET /api/health.
_VALID_UTILIZATION_SOURCES = {"excel", "api"}
UTILIZATION_SOURCE = os.environ.get("UTILIZATION_SOURCE", "excel").strip().lower()
if UTILIZATION_SOURCE not in _VALID_UTILIZATION_SOURCES:
    raise RuntimeError(
        f"UTILIZATION_SOURCE={UTILIZATION_SOURCE!r} is invalid -- must be one of "
        f"{sorted(_VALID_UTILIZATION_SOURCES)}."
    )

# Which daily-distance number every KPI/chart/uptime-classification in this
# backend uses: "reported" (default -- the Distance field as telemetry
# reported it) or "odometer" (distance_by_odometer from
# odometer_daily_resolved, a backfilled/fault-filtered number derived from
# Closing/Opening Odometer -- see ingestion/odometer_resolver.py). Same rule
# as UTILIZATION_SOURCE above: not a per-request toggle, read once at
# startup, restart the service to change it. Active source is visible at
# GET /api/health.
_VALID_DISTANCE_SOURCES = {"reported", "odometer"}
DISTANCE_SOURCE = os.environ.get("DISTANCE_SOURCE", "reported").strip().lower()
if DISTANCE_SOURCE not in _VALID_DISTANCE_SOURCES:
    raise RuntimeError(
        f"DISTANCE_SOURCE={DISTANCE_SOURCE!r} is invalid -- must be one of "
        f"{sorted(_VALID_DISTANCE_SOURCES)}."
    )

logger = logging.getLogger(__name__)

# LOCAL-ONLY overlay: extra vehicles that exist in Fleetx without a number
# plate, built by local/build_extra_vehicles.py into pickles and merged in
# here. Off unless LOCAL_EXTRA_VEHICLES_DIR is set (only in a local .env --
# never on Cloud Run), so the deployed backend is unaffected.
_EXTRA_DIR = os.environ.get("LOCAL_EXTRA_VEHICLES_DIR", "").strip()
_BASE_FIXED_FLEET_SIZE = dict(metrics.FIXED_FLEET_SIZE)


def _extra(name: str) -> pd.DataFrame | None:
    if not _EXTRA_DIR:
        return None
    path = Path(_EXTRA_DIR)
    if not path.is_absolute():
        path = Path(__file__).resolve().parent.parent / path
    file = path / f"{name}.pkl"
    return pd.read_pickle(file) if file.exists() else None


# LOCAL-ONLY "Fleetx mirror": local/build_fleetx_mirror.py writes
# local/fleetx/{daily,energy,live}.pkl so the localhost dashboard shows the
# numbers the Fleetx app shows -- daily km = sum of Fleetx's own trip
# distances, odometer/SoH = Fleetx's merged vehicle view, km/kWh = Fleetx's
# own figures (copied as-is). Used only when LOCAL_FLEETX_DIR is set (a local
# .env line, never on Cloud Run), so the deployed backend is unaffected.
_FLEETX_DIR = os.environ.get("LOCAL_FLEETX_DIR", "").strip()
ENERGY_WINDOWS = (3, 7, 15)


def _fleetx(name: str) -> pd.DataFrame | None:
    if not _FLEETX_DIR:
        return None
    path = Path(_FLEETX_DIR)
    if not path.is_absolute():
        path = Path(__file__).resolve().parent.parent / path
    file = path / f"{name}.pkl"
    return pd.read_pickle(file) if file.exists() else None


def apply_fleetx_distance(df_clean: pd.DataFrame) -> pd.DataFrame:
    """Daily Distance = Fleetx's own trip-distance total for that vehicle-day
    (what Fleetx's History 'Daily KM's' shows), in place of the odometer
    difference. No-op unless the local Fleetx mirror is on."""
    daily = _fleetx("daily")
    if daily is None or daily.empty:
        return df_clean
    km = {(p, pd.Timestamp(d)): v for p, d, v in zip(daily["base_license_plate"], daily["date"], daily["km"])}
    df_clean = df_clean.copy()
    keys = zip(df_clean["Base License Plate"], df_clean["Report Date"].dt.normalize())
    fleetx_km = pd.Series([km.get(k) for k in keys], index=df_clean.index, dtype="float64")
    has = fleetx_km.notna()
    df_clean["Distance"] = fleetx_km.where(has, df_clean["Distance"])
    # Same plausibility cap as the ingestion pipeline: a day total at or above
    # it is a device fault (e.g. a 2,097,151.9 km overflow), blanked -- also
    # for the few days Fleetx's trip list lacks, which keep the stored value.
    df_clean.loc[df_clean["Distance"] >= MAX_PLAUSIBLE_DAILY_DISTANCE_KM, "Distance"] = float("nan")
    # Fleetx's totals carry no odometer boundary-gap distance.
    df_clean["Boundary Gap Distance"] = float("nan")
    return df_clean


# LOCAL-ONLY daily km from Fleetx's daily-data API
# (local/build_daily_api.py -> local/fleetx/daily_api.pkl), set by
# LOCAL_DAILY_KM_SOURCE in the local .env -- never on Cloud Run:
#   api       (5 Dec 2026, "Option 2") API km where the API has the day,
#             the previous localhost km (Option A + odometer) elsewhere
#   api_only  (7 Dec 2026) API km only: no Option A snapshot, no odometer
#             difference, no reported-km fallback; a day the API lacks keeps
#             its row (hours, odometer) with blank km
# Remove the line and restart to go back to the previous localhost numbers.
_DAILY_KM_SOURCE = os.environ.get("LOCAL_DAILY_KM_SOURCE", "").strip().lower()
DAILY_API_ADDED_COL = "Added From Daily API"
NO_API_DAY_COL = "No Daily API Day"


def daily_km_api_only() -> bool:
    return _DAILY_KM_SOURCE == "api_only"
# Per-day columns left blank on a day added from the API (it carries km only).
_STATIC_COLS = (
    "License Plate / Vehicle Number", "Base License Plate", "Vehicle Name", "Group Name",
    "Vehicle Type", "Vehicle Maker", "Vehicle Model", "Customer", "Customer_OEM",
    "Device Installation Date", "Starting Odometer", "Vehicle OEM",
)


def apply_daily_api_distance(df_clean: pd.DataFrame) -> pd.DataFrame:
    """Daily Distance = Fleetx daily-data API km wherever the API has that
    vehicle-day; every other day keeps the km it already had. A vehicle-day
    the API has but the dashboard has no row for is added (km only -- no
    hours, odometer or location), and flagged so daily hours/day leaves it
    out. Days at or above the plausibility cap are device faults, blanked.
    Only vehicles already on the dashboard are touched. No-op unless
    LOCAL_DAILY_KM_SOURCE is api / api_only and the file exists. In api_only
    mode a day the API lacks gets blank km (flagged NO_API_DAY_COL)."""
    if _DAILY_KM_SOURCE not in ("api", "api_only"):
        return df_clean
    path = Path(__file__).resolve().parent.parent / "local" / "fleetx" / "daily_api.pkl"
    if not path.exists():
        logger.warning("LOCAL_DAILY_KM_SOURCE=api but %s is missing -- run local/build_daily_api.py", path)
        return df_clean
    api = pd.read_pickle(path)
    api["date"] = pd.to_datetime(api["date"])
    api = api[api["base_license_plate"].isin(set(df_clean["Base License Plate"]))]
    km = api.set_index(["base_license_plate", "date"])["km"]
    km = km.where(km < MAX_PLAUSIBLE_DAILY_DISTANCE_KM)  # fault -> blank

    df_clean = df_clean.copy()
    keys = pd.MultiIndex.from_arrays(
        [df_clean["Base License Plate"], df_clean["Report Date"].dt.normalize()]
    )
    has = keys.isin(km.index)
    if daily_km_api_only():
        df_clean["Distance"] = float("nan")
    df_clean.loc[has, "Distance"] = km.reindex(keys[has]).to_numpy()
    df_clean[DAILY_API_ADDED_COL] = False
    df_clean[NO_API_DAY_COL] = ~has if daily_km_api_only() else False

    # Days only the API has: one new row each, static fields from that vehicle's latest row.
    missing = km.index.difference(keys)
    if len(missing):
        latest = df_clean.sort_values("Report Date").drop_duplicates("Base License Plate", keep="last")
        latest = latest.set_index("Base License Plate")
        static = [c for c in _STATIC_COLS if c in df_clean.columns and c != "Base License Plate"]
        add = pd.DataFrame({"Base License Plate": missing.get_level_values(0), "Report Date": missing.get_level_values(1)})
        for col in static:
            add[col] = add["Base License Plate"].map(latest[col])
        add["Distance"] = km.reindex(missing).to_numpy()
        add["source_file_name"] = "fleetx_daily_api"
        add[DAILY_API_ADDED_COL] = True
        add[NO_API_DAY_COL] = False
        add["Report Date"] = add["Report Date"].astype(df_clean["Report Date"].dtype)
        df_clean = pd.concat([df_clean, add], ignore_index=True, sort=False)

    logger.info(
        "Daily km from daily-data API: %d vehicle-days replaced, %d added, %d blanked as faults.",
        int(has.sum()), len(missing), int(km.isna().sum()),
    )
    # API km covers each day in full, so odometer boundary-gap km would double count.
    df_clean["Boundary Gap Distance"] = float("nan")
    return df_clean.sort_values(["Base License Plate", "Report Date"]).reset_index(drop=True)


def _with_energy(
    active_stats: pd.DataFrame, start_date: dt.date | None = None, end_date: dt.date | None = None
) -> pd.DataFrame:
    """Adds per-vehicle km/kWh (lifetime and last 3/7/15 days) and the km
    and kWh behind km/kWh over the page's date range -- all from BigQuery
    energy_daily, refreshed by the daily trips job -- plus the morning
    odometer. km/kWh = km / kWh over usable days (see _load_energy_daily),
    the same way Fleetx calculates its own mileageEVKwh."""
    active_stats = _with_morning_odometer(active_stats)
    ed = get_energy_daily()
    if ed.empty:
        return active_stats
    active_stats = active_stats.copy()
    plates = active_stats["Base License Plate"]
    # Only complete days: a trip ending after midnight today makes a partial row.
    today = dt.datetime.now(ZoneInfo("Asia/Kolkata")).date()
    use = ed[ed["usable"] & (ed["report_date"] < today)]
    if use.empty:
        return active_stats

    life = use.groupby("base_license_plate")[["km_with_energy", "kwh"]].sum()
    life = life[life["kwh"] > 0]
    active_stats["energy_kwh"] = plates.map(life["kwh"])
    active_stats["energy_km_per_kwh"] = plates.map(life["km_with_energy"] / life["kwh"])

    # Last 3 / 7 / 15 complete days, ending on the latest complete day.
    end = use["report_date"].max()
    windows: dict[str, dict] = {}
    for n in ENERGY_WINDOWS:
        part = use[use["report_date"] > end - dt.timedelta(days=n)]
        sums = part.groupby("base_license_plate")[["km_with_energy", "kwh"]].sum()
        for plate, row in sums.iterrows():
            windows.setdefault(plate, {})[str(n)] = {
                "km": round(float(row["km_with_energy"]), 1),
                "kwh": round(float(row["kwh"]), 1),
                "km_per_kwh": round(float(row["km_with_energy"] / row["kwh"]), 3) if row["kwh"] > 0 else None,
            }
    active_stats["energy_windows"] = plates.map(lambda p: windows.get(p))
    active_stats["energy_window_end"] = end.isoformat()

    # LOCAL-ONLY (9 Dec 2026, user's instruction): per-vehicle mileage is
    # Fleetx's own km/kWh for the last 1 / 3 / 7 days, copied as-is from
    # local/fleetx/mileage.pkl (local/build_fleetx_mileage.py) -- replaces
    # the windows above entirely. No-op unless LOCAL_FLEETX_DIR is set.
    fx = _fleetx_mileage_windows()
    if fx is not None:
        fx_windows, fx_end = fx
        active_stats["energy_windows"] = plates.map(lambda p: fx_windows.get(p))
        active_stats["energy_window_end"] = fx_end

    # The page's date range.
    part = use
    if start_date is not None:
        part = part[part["report_date"] >= start_date]
    if end_date is not None:
        part = part[part["report_date"] <= end_date]
    rng = part.groupby("base_license_plate")[["km_with_energy", "kwh"]].sum()
    active_stats["range_energy_km"] = plates.map(rng["km_with_energy"])
    active_stats["range_energy_kwh"] = plates.map(rng["kwh"])
    return active_stats


def _fleetx_mileage_windows() -> tuple[dict[str, dict], str] | None:
    """LOCAL-ONLY: {plate: {"1"|"3"|"7": {km, kwh, km_per_kwh}}} straight from
    Fleetx's trip summary (mileage.pkl), plus the last day included. A window
    where Fleetx gave no mileage is left out (shown as no data). None unless
    the local Fleetx mirror is on and the file exists."""
    mil = _fleetx("mileage")
    if mil is None or mil.empty:
        return None
    out: dict[str, dict] = {}
    for r in mil.itertuples(index=False):
        if r.km_per_kwh is None or pd.isna(r.km_per_kwh):
            continue
        out.setdefault(r.base_license_plate, {})[str(r.window)] = {
            "km": float(r.km), "kwh": float(r.kwh), "km_per_kwh": float(r.km_per_kwh),
        }
    return out, pd.Timestamp(mil["end"].max()).date().isoformat()


def _local_mileage_file_version() -> dt.datetime | None:
    """mtime of the local Fleetx mileage file, so a morning rebuild reloads
    the caches like a BigQuery change does. None when not in use."""
    if not _FLEETX_DIR:
        return None
    path = Path(_FLEETX_DIR)
    if not path.is_absolute():
        path = Path(__file__).resolve().parent.parent / path
    file = path / "mileage.pkl"
    return dt.datetime.fromtimestamp(file.stat().st_mtime, dt.timezone.utc) if file.exists() else None


# Above this, a day's km/kWh is not physically possible for these buses and
# trucks (Fleetx has shown 47 to 256): the day is left out of km/kWh.
MAX_PLAUSIBLE_KM_PER_KWH = 10.0


def _load_energy_daily() -> pd.DataFrame:
    """energy_daily, one row per vehicle-day (latest load wins). A day is
    usable for km/kWh when it has an energy reading, its km is under the
    1,500 km/day device-fault cap, and its km/kWh is plausible."""
    settings = get_settings()
    sql = f"""
        SELECT base_license_plate, report_date, km, km_with_energy, kwh
        FROM `{settings.energy_daily_table_ref}`
        QUALIFY ROW_NUMBER() OVER (
            PARTITION BY base_license_plate, report_date ORDER BY ingested_at DESC) = 1
    """
    try:
        df = _query_df(get_client(), sql)
    except NotFound:
        return pd.DataFrame(columns=["base_license_plate", "report_date", "km", "km_with_energy", "kwh", "usable"])
    df["report_date"] = pd.to_datetime(df["report_date"]).dt.date
    for col in ("km", "km_with_energy", "kwh"):
        df[col] = pd.to_numeric(df[col], errors="coerce").fillna(0.0)
    has = df["kwh"] > 0
    df["usable"] = (
        has
        & (df["km"] < MAX_PLAUSIBLE_DAILY_DISTANCE_KM)
        & ((df["km_with_energy"] / df["kwh"].where(has)) <= MAX_PLAUSIBLE_KM_PER_KWH)
    )
    return df


def get_energy_daily() -> pd.DataFrame:
    _check_for_changes()
    return _energy_cache.get(_load_energy_daily)


# No vehicle in this fleet is anywhere near this; a reading at or above it is
# a device fault (e.g. Fleetx's 13,99,469 km for a 1.5 lakh km bus).
# Comparing against the vehicle's own odometer history is NOT used: on some
# vehicles that history is the wrong side (e.g. HR55BE9836, Flytta trucks).
MAX_PLAUSIBLE_ODOMETER_KM = 1_000_000.0


def _with_morning_odometer(active_stats: pd.DataFrame) -> pd.DataFrame:
    """Odometer = the daily 08:30 Fleetx live reading (vehicle_soh_latest in
    BigQuery, refreshed every morning) -- what Fleetx itself shows. Only a
    missing, zero or physically impossible reading falls back to the
    vehicle's odometer history."""
    soh = get_soh_odometer()
    if soh.empty or "odometer_km" not in soh:
        return active_stats
    active_stats = active_stats.copy()
    plates = active_stats["Base License Plate"]
    morning = plates.map(soh.drop_duplicates("base_license_plate").set_index("base_license_plate")["odometer_km"])
    morning = pd.to_numeric(morning, errors="coerce")
    latest = active_stats["final_odometer"]
    hist = latest.where(latest < MAX_PLAUSIBLE_ODOMETER_KM)
    # 10 Dec 2026: when the morning reading and/or the latest history reading
    # is a fault, show the last good reading (marked in the UI) instead of a
    # blank -- e.g. AP39WN7302 (Fleetx's _OBD device stuck at 13,99,469 km).
    if "last_good_odometer" in active_stats:
        hist = hist.fillna(active_stats["last_good_odometer"])
    use = morning.notna() & (morning > 0) & (morning < MAX_PLAUSIBLE_ODOMETER_KM)
    active_stats["final_odometer"] = morning.where(use, hist)
    active_stats["live_odometer_km"] = active_stats["final_odometer"]
    fault = (morning >= MAX_PLAUSIBLE_ODOMETER_KM).fillna(False) | (latest >= MAX_PLAUSIBLE_ODOMETER_KM).fillna(False)
    flagged = ~use & fault & active_stats["final_odometer"].notna()
    dates = active_stats["last_good_odometer_date"] if "last_good_odometer_date" in active_stats else pd.Series(None, index=active_stats.index)
    active_stats["odometer_last_good_date"] = dates.where(flagged, None)
    return active_stats


def morning_odometer_total() -> dict | None:
    """Whole-fleet odometer = sum of the per-vehicle odometers above, dated by
    the latest morning reading (None = no morning readings yet)."""
    soh = get_soh_odometer()
    if soh.empty or "odometer_reported_at" not in soh:
        return None
    stats = get_clean_context()["active_stats"]
    as_of = pd.to_datetime(soh["odometer_reported_at"], utc=True).max()
    return {
        "total_odometer": round(float(stats["final_odometer"].sum(skipna=True))),
        "as_of_date": as_of.tz_convert("Asia/Kolkata").strftime("%Y-%m-%d") if pd.notna(as_of) else "",
    }


# 7 Dec 2026: list vehicles that have never had any km (e.g. a dashcam-only
# truck) in the fleet tile and the Buses/Trucks table, marked "No km yet".
# They are returned separately from active_stats, so every average, chart
# and total keeps using only vehicles with km. On only when
# LOCAL_SHOW_NO_KM_VEHICLES=1 is set (local .env, and on Cloud Run since
# 7 Dec 2026 -- the name predates that).
SHOW_NO_KM_VEHICLES = os.environ.get("LOCAL_SHOW_NO_KM_VEHICLES", "").strip() == "1"


def no_km_vehicles() -> pd.DataFrame:
    """Vehicles in dim_vehicle (one of the dashboard's customers) with no km
    on any day so far. Same column names as active_stats where they exist.
    Empty unless LOCAL_SHOW_NO_KM_VEHICLES=1."""
    cols = ["Base License Plate", "Customer", "vehicle_type", "vehicle_model", "vehicle_oem", "final_odometer"]
    if not SHOW_NO_KM_VEHICLES:
        return pd.DataFrame(columns=cols)
    ctx = get_clean_context()  # lifetime: "no km yet" means none on any day
    dim = ctx["dim_vehicle"]
    if "is_active" in dim.columns:
        dim = dim[dim["is_active"].fillna(True).astype(bool)]
    dim = dim[dim["customer_name"].isin(metrics.CUSTOMERS)]
    dim = dim[~dim["base_license_plate"].isin(set(ctx["active_stats"]["Base License Plate"]))]
    dim = dim.drop_duplicates("base_license_plate")
    out = pd.DataFrame({
        "Base License Plate": dim["base_license_plate"].to_numpy(),
        "Customer": dim["customer_name"].to_numpy(),
        "vehicle_type": dim["vehicle_type"].to_numpy(),
        "vehicle_model": dim["vehicle_model"].to_numpy(),
        "vehicle_oem": dim["oem"].to_numpy() if "oem" in dim.columns else None,
    })
    # Odometer = the morning Fleetx reading, when there is one.
    soh = get_soh_odometer()
    if not soh.empty and "odometer_km" in soh:
        odo = pd.to_numeric(
            out["Base License Plate"].map(soh.drop_duplicates("base_license_plate").set_index("base_license_plate")["odometer_km"]),
            errors="coerce",
        )
        out["final_odometer"] = odo.where((odo > 0) & (odo < MAX_PLAUSIBLE_ODOMETER_KM))
    else:
        out["final_odometer"] = float("nan")
    return out[cols].sort_values(["Customer", "Base License Plate"]).reset_index(drop=True)


class _TTLCache:
    def __init__(self, ttl_seconds: float):
        self._ttl = ttl_seconds
        self._lock = threading.Lock()
        self._data: dict[str, pd.DataFrame] | None = None
        self._loaded_at: float = 0.0

    def get(self, loader) -> dict[str, pd.DataFrame]:
        with self._lock:
            now = time.monotonic()
            if self._data is None or (now - self._loaded_at) > self._ttl:
                self._data = loader()
                self._loaded_at = now
            return self._data

    def invalidate(self) -> None:
        with self._lock:
            self._data = None


class _RangeCache:
    """Small LRU of results keyed by date range (and similar request keys).

    Single-flight: concurrent requests for the same key wait for one
    computation instead of each running it (the page fires ~8 requests for
    the same range at once). invalidate() bumps a generation counter so a
    computation that started before a data reload is returned to its caller
    but never stored."""

    def __init__(self, max_entries: int):
        self._max = max_entries
        self._lock = threading.Lock()
        self._data: OrderedDict = OrderedDict()
        self._inflight: dict = {}
        self._generation = 0

    def get(self, key, compute):
        with self._lock:
            if key in self._data:
                self._data.move_to_end(key)
                return self._data[key]
            key_lock = self._inflight.setdefault(key, threading.Lock())
        with key_lock:
            with self._lock:
                if key in self._data:
                    self._data.move_to_end(key)
                    return self._data[key]
                generation = self._generation
            try:
                value = compute()
            finally:
                with self._lock:
                    if self._inflight.get(key) is key_lock:
                        del self._inflight[key]
            with self._lock:
                if generation == self._generation:
                    self._data[key] = value
                    self._data.move_to_end(key)
                    while len(self._data) > self._max:
                        self._data.popitem(last=False)
            return value

    def invalidate(self) -> None:
        with self._lock:
            self._data.clear()
            self._generation += 1


# Date-range results: at most RANGE_CACHE_MAX_ENTRIES ranges of at most
# RANGE_CACHE_MAX_DAYS days each are kept (about 16 MiB per 90-day range for
# context + crosstab), so memory stays bounded on the 512 MiB instance (about
# 300 MiB measured with every cache full). Longer ranges still benefit
# from reusing the cached cleaned data, they just aren't kept afterwards.
RANGE_CACHE_MAX_ENTRIES = int(os.environ.get("BACKEND_RANGE_CACHE_MAX_ENTRIES", "6"))
RANGE_CACHE_MAX_DAYS = int(os.environ.get("BACKEND_RANGE_CACHE_MAX_DAYS", "92"))
UPTIME_CACHE_MAX_ENTRIES = int(os.environ.get("BACKEND_UPTIME_CACHE_MAX_ENTRIES", "4"))

_cache = _TTLCache(CACHE_TTL_SECONDS)
_derived_cache = _TTLCache(CACHE_TTL_SECONDS)
_crosstab_cache = _TTLCache(CACHE_TTL_SECONDS)
_soh_cache = _TTLCache(CACHE_TTL_SECONDS)
_energy_cache = _TTLCache(CACHE_TTL_SECONDS)
_uptime_base_cache = _TTLCache(CACHE_TTL_SECONDS)
_context_range_cache = _RangeCache(RANGE_CACHE_MAX_ENTRIES)
_crosstab_range_cache = _RangeCache(RANGE_CACHE_MAX_ENTRIES)
_uptime_response_cache = _RangeCache(UPTIME_CACHE_MAX_ENTRIES)
_client: bigquery.Client | None = None
_settings: Settings | None = None


def get_settings() -> Settings:
    global _settings
    if _settings is None:
        _settings = load_settings()
    return _settings


def get_client() -> bigquery.Client:
    """Local dev and Cloud Run both resolve BigQuery credentials via ADC
    (a personal `gcloud auth application-default login` locally, an attached
    service account on Cloud Run) -- no code path needed for either. Netlify
    Functions has no attached-identity mechanism, so it needs an explicit
    service-account key. Set GCP_SERVICE_ACCOUNT_JSON (the key file's full
    JSON contents, as a single env var) only in that environment; leave it
    unset everywhere else and ADC keeps working exactly as before."""
    global _client
    if _client is None:
        sa_json = os.environ.get("GCP_SERVICE_ACCOUNT_JSON")
        if sa_json:
            credentials = service_account.Credentials.from_service_account_info(
                json.loads(sa_json)
            )
            _client = bigquery.Client(
                project=get_settings().gcp_project_id, credentials=credentials
            )
        else:
            _client = bigquery.Client(project=get_settings().gcp_project_id)
    return _client


def _query_df(client: bigquery.Client, sql: str) -> pd.DataFrame:
    """Builds a DataFrame from the row iterator directly instead of
    `QueryJob.to_dataframe()`. That convenience method hard-requires
    `db-dtypes`, which hard-requires `pyarrow` (152MB) -- fine for local/
    Cloud Run use, but blows well past Netlify Functions' 250MB unzipped
    limit. Row values already come back as native Python types (str, float,
    datetime.date/datetime, etc.) from the REST API, so this needs no extra
    dependency at all; metrics.clean_and_join() already calls
    pd.to_datetime() explicitly on the date columns regardless of whatever
    dtype pandas infers here."""
    rows = client.query(sql).result()
    return pd.DataFrame([dict(row) for row in rows])


def _load_all() -> dict[str, pd.DataFrame]:
    settings = get_settings()
    client = get_client()

    utilization_table_ref = (
        settings.utilization_api_table_ref
        if UTILIZATION_SOURCE == "api"
        else settings.utilization_table_ref
    )
    # Today is always a partial day (the vehicle's day isn't over yet), so a
    # KPI built from it looks like a data dip rather than what it is --
    # excluded here, at the source query, rather than trusted to whatever
    # date range a caller happens to pass. "Today" is IST: report_date is an
    # IST calendar date (from Fleetx trip timestamps / Excel exports), and
    # BigQuery's CURRENT_DATE() defaults to UTC, which would cut off up to
    # 5.5 hours into the wrong day.
    utilization_sql = (
        f"SELECT * FROM `{utilization_table_ref}` "
        "WHERE report_date < CURRENT_DATE('Asia/Kolkata')"
    )

    # These queries are independent, but run one at a time added up to ~5s of
    # pure network/query-planning round-trips on a cold cache -- BigQuery's
    # Python client releases the GIL during the network wait, so a thread per
    # query turns that sum into just the slowest one. The odometer query only
    # joins the batch when DISTANCE_SOURCE actually needs it -- no point
    # paying for a 5th round-trip in "reported" mode.
    with ThreadPoolExecutor(max_workers=5) as pool:
        raw_future = pool.submit(_query_df, client, utilization_sql)
        dim_vehicle_future = pool.submit(
            _query_df, client, f"SELECT * FROM `{settings.dim_vehicle_table_ref}`"
        )
        dim_customer_future = pool.submit(
            _query_df, client, f"SELECT * FROM `{settings.dim_customer_table_ref}`"
        )
        mileage_future = pool.submit(
            _query_df, client, f"SELECT * FROM `{settings.mileage_soc_table_ref}`"
        )
        odometer_future = (
            pool.submit(
                _query_df,
                client,
                "SELECT base_license_plate, report_date, distance_by_odometer, "
                "boundary_gap_distance "
                f"FROM `{settings.odometer_resolved_table_ref}`",
            )
            if DISTANCE_SOURCE == "odometer"
            else None
        )
        raw_df = raw_future.result().rename(columns=_UTILIZATION_RENAMES)
        dim_vehicle = dim_vehicle_future.result()
        dim_customer = dim_customer_future.result()
        mileage_df = mileage_future.result()
        odometer_df = (
            odometer_future.result().rename(columns=_ODOMETER_RESOLVED_RENAMES)
            if odometer_future is not None
            else None
        )

    # LOCAL-ONLY overlay (see _extra) -- a no-op unless LOCAL_EXTRA_VEHICLES_DIR is set.
    extra_util, extra_dim, extra_odo = _extra("utilization"), _extra("dim_vehicle"), _extra("odometer_resolved")
    if extra_util is not None and extra_dim is not None:
        raw_df = pd.concat([raw_df, extra_util.rename(columns=_UTILIZATION_RENAMES)], ignore_index=True)
        dim_vehicle = pd.concat([dim_vehicle, extra_dim], ignore_index=True)
        extra_cust = _extra("dim_customer")  # customers not in BigQuery yet
        if extra_cust is not None:
            extra_cust = extra_cust[~extra_cust["customer_name"].isin(dim_customer["customer_name"])]
            dim_customer = pd.concat([dim_customer, extra_cust], ignore_index=True)
        if odometer_df is not None and extra_odo is not None:
            odometer_df = pd.concat(
                [odometer_df, extra_odo[list(_ODOMETER_RESOLVED_RENAMES)].rename(columns=_ODOMETER_RESOLVED_RENAMES)],
                ignore_index=True,
            )
        # FreshBus/ZingBus use a fixed fleet size as the active-% denominator;
        # grow it by the extra buses so their active % can't exceed 100%.
        added = extra_dim["customer_name"].value_counts()
        for cust, base in _BASE_FIXED_FLEET_SIZE.items():
            metrics.FIXED_FLEET_SIZE[cust] = base + int(added.get(cust, 0))
        logger.info("Local overlay: added %d extra vehicle(s) from %s", len(extra_dim), _EXTRA_DIR)

    # LOCAL-ONLY customer routes (shown on the customer cards), from a JSON
    # file {customer: route}. A no-op unless LOCAL_CUSTOMER_ROUTES is set.
    routes_file = os.environ.get("LOCAL_CUSTOMER_ROUTES", "").strip()
    if routes_file:
        path = Path(routes_file)
        if not path.is_absolute():
            path = Path(__file__).resolve().parent.parent / path
        if path.exists():
            overrides = json.loads(path.read_text(encoding="utf-8"))
            dim_customer = dim_customer.copy()
            known = dim_customer["customer_name"].isin(overrides)
            dim_customer.loc[known, "routes_description"] = dim_customer.loc[known, "customer_name"].map(overrides)

    return {
        "raw_utilization": raw_df,
        "dim_vehicle": dim_vehicle,
        "dim_customer": dim_customer,
        "mileage": mileage_df,
        "odometer_resolved": odometer_df,
    }


def get_tables() -> dict[str, pd.DataFrame]:
    """Cached BigQuery reads. Reloaded when a source table changes (see
    _check_for_changes); BACKEND_CACHE_TTL_SECONDS is only a safety net."""
    _check_for_changes()
    return _cache.get(_load_all)


def refresh() -> None:
    """Force the next request to re-query BigQuery and recompute derived data."""
    _cache.invalidate()
    _derived_cache.invalidate()
    _crosstab_cache.invalidate()
    _soh_cache.invalidate()
    _energy_cache.invalidate()
    _uptime_base_cache.invalidate()
    _context_range_cache.invalidate()
    _crosstab_range_cache.invalidate()
    _uptime_response_cache.invalidate()


# Change detection: instead of reloading every TTL whether or not anything
# changed, ask BigQuery (free table metadata, no data scanned) at most every
# BACKEND_CHANGE_CHECK_SECONDS whether any source table was modified, and
# reload only then. A change is acted on once it is BACKEND_CHANGE_SETTLE_SECONDS
# old, so a delete-then-insert load is never caught half-way.
CHANGE_CHECK_SECONDS = float(os.environ.get("BACKEND_CHANGE_CHECK_SECONDS", "30"))
CHANGE_SETTLE_SECONDS = float(os.environ.get("BACKEND_CHANGE_SETTLE_SECONDS", "45"))
_change_lock = threading.Lock()
_last_change_check = 0.0
_data_version: tuple | None = None


def _watched_table_refs() -> list[str]:
    s = get_settings()
    util = s.utilization_api_table_ref if UTILIZATION_SOURCE == "api" else s.utilization_table_ref
    return [
        util,
        s.odometer_resolved_table_ref,
        s.energy_daily_table_ref,
        s.dim_vehicle_table_ref,
        s.dim_customer_table_ref,
        s.mileage_soc_table_ref,
        s.soh_latest_table_ref,
    ]


def _fetch_data_version() -> tuple:
    client = get_client()

    def modified(ref: str):
        try:
            return client.get_table(ref).modified
        except NotFound:
            return None

    refs = _watched_table_refs()
    with ThreadPoolExecutor(max_workers=len(refs)) as pool:
        return tuple(pool.map(modified, refs)) + (_local_mileage_file_version(),)


def _check_for_changes() -> None:
    """At most once per CHANGE_CHECK_SECONDS: if any source table changed
    since the last check (and the change has settled), drop all caches so the
    next read reloads. Never raises -- on any error the cached data is kept."""
    global _last_change_check, _data_version
    now = time.monotonic()
    if now - _last_change_check < CHANGE_CHECK_SECONDS:
        return
    if not _change_lock.acquire(blocking=False):
        return  # another request is already checking
    try:
        _last_change_check = now
        try:
            version = _fetch_data_version()
        except Exception:
            logger.warning("Change check failed; keeping cached data", exc_info=True)
            return
        if _data_version is None:
            _data_version = version
            return
        if version == _data_version:
            return
        newest = max((m for m in version if m is not None), default=None)
        if newest is not None:
            age = (dt.datetime.now(dt.timezone.utc) - newest).total_seconds()
            if age < CHANGE_SETTLE_SECONDS:
                return  # a load may still be running; look again next check
        logger.info("BigQuery source data changed; reloading caches")
        refresh()
        _data_version = version
    finally:
        _change_lock.release()


def _apply_distance_source(df_clean: pd.DataFrame, odometer_df: pd.DataFrame) -> pd.DataFrame:
    """Overwrites df_clean's Distance column with the resolved odometer-based
    distance, in place of the raw reported Distance field -- the single
    substitution point every KPI/chart/uptime-classification consumer
    downstream inherits automatically (see the plan this implements).
    Prefers the resolved value but falls back to the original reported
    Distance for any row the resolver hasn't covered (a day landed after the
    last `resolve-odometer` run, or a genuinely UNRESOLVED row) rather than
    ever leaving a hole."""
    odometer_df = odometer_df.copy()
    odometer_df["Report Date"] = pd.to_datetime(odometer_df["Report Date"])
    merged = df_clean.merge(
        odometer_df, on=["Base License Plate", "Report Date"], how="left"
    )
    resolved = merged["Distance By Odometer"]
    fallback_count = int(resolved.isna().sum())
    if fallback_count:
        logger.warning(
            "%d/%d row(s) (%.1f%%) had no resolved odometer distance -- using "
            "reported Distance for those. Run `uv run resolve-odometer` if "
            "this looks stale.",
            fallback_count, len(merged), 100.0 * fallback_count / len(merged),
        )
    df_clean = df_clean.copy()
    reported = pd.to_numeric(merged["Distance"], errors="coerce")
    # A frozen odometer (Fleetx's daily report odometer stuck, e.g. DL1PD8664
    # at 2,12,540.75 from 27 Nov) gives 0 km while Fleetx's trips show the
    # vehicle driving. Such a day keeps Fleetx's trip km, so it still counts
    # as active and its km isn't lost.
    frozen = (resolved.fillna(0) <= 0) & (reported > 0) & (reported < MAX_PLAUSIBLE_DAILY_DISTANCE_KM)
    if frozen.any():
        logger.info("%d vehicle-day(s) with 0 odometer km but trip km -- using trip km.", int(frozen.sum()))
    resolved = resolved.where(~frozen, reported)
    df_clean["Distance"] = resolved.where(resolved.notna(), df_clean["Distance"]).to_numpy()
    # Kept as its own column (never folded into "Distance") -- it isn't
    # attributable to a specific day, so it shouldn't distort daily rates,
    # active-day counts, or crosstab bands. Only summed at the KPI level
    # (generate_kpis_for_scope) into the cumulative totals.
    df_clean["Boundary Gap Distance"] = merged["Boundary Gap Distance"].to_numpy()
    return df_clean


def _clean_df(tables: dict[str, pd.DataFrame]) -> tuple[pd.DataFrame, dict]:
    df_clean = metrics.clean_and_join(
        tables["raw_utilization"], tables["dim_vehicle"], tables["dim_customer"]
    )
    if DISTANCE_SOURCE == "odometer" and not daily_km_api_only():
        df_clean = _apply_distance_source(df_clean, tables["odometer_resolved"])
    else:
        # Boundary-gap distance is derived from odometer readings, so it's
        # only meaningful/fetched in odometer mode -- build_active_stats
        # still expects the column to exist either way, just summing to 0
        # here rather than enriching a "reported"-mode total with a number
        # the dashboard isn't otherwise trusting.
        df_clean["Boundary Gap Distance"] = float("nan")
    if not daily_km_api_only():
        df_clean = apply_fleetx_distance(df_clean)  # LOCAL-ONLY, no-op unless LOCAL_FLEETX_DIR is set
    df_clean = apply_daily_api_distance(df_clean)  # LOCAL-ONLY, no-op unless LOCAL_DAILY_KM_SOURCE is set
    mileage_valid = metrics.valid_mileage_map(tables["mileage"])
    return df_clean, mileage_valid


def _filter_by_date(
    df_clean: pd.DataFrame, start_date: dt.date | None, end_date: dt.date | None
) -> pd.DataFrame:
    if start_date is not None:
        df_clean = df_clean[df_clean["Report Date"] >= pd.Timestamp(start_date)]
    if end_date is not None:
        df_clean = df_clean[df_clean["Report Date"] <= pd.Timestamp(end_date)]
    return df_clean


def get_clean_context(
    start_date: dt.date | None = None, end_date: dt.date | None = None
) -> dict:
    """Everything routers need except the crosstab matrix (see
    get_crosstab_matrix): the cleaned/deduped/customer-filtered utilization
    frame, the dimension tables, the mileage lookup, the per-vehicle
    aggregation (active_stats), and the number of distinct report dates in
    scope (used as the KPI daily-average denominator instead of a literal
    30).

    The unfiltered case (no start/end date -- the only case the frontend
    actually uses today) is itself cached: clean_and_join + build_active_stats
    involve several groupby().apply() calls, and every endpoint call was
    redoing them from scratch even when nothing had changed. A date-filtered
    request always recomputes, since tenure/active days depend on exactly
    which rows are in scope."""
    tables = get_tables()
    derived = _derived_cache.get(lambda: _build_derived(tables))

    if start_date is None and end_date is None:
        df_clean = derived["df_clean"]
        mileage_valid = derived["mileage_valid"]
        active_stats = derived["active_stats"]
        observation_days = derived["observation_days"]
    else:
        def compute() -> tuple:
            # Filters the cached full cleaned frame (identical to a fresh
            # _clean_df) instead of rebuilding it per request. The window's
            # own stats are still recomputed -- Bus tenure (build_active_stats)
            # depends on the size of the window actually in scope here.
            df = _filter_by_date(derived["df_clean"], start_date, end_date)
            days = float(df["Report Date"].dt.normalize().nunique()) or 1.0
            stats = _with_energy(
                metrics.build_active_stats(df, derived["mileage_valid"], days), start_date, end_date
            )
            return df, stats, days

        if _range_is_cacheable(start_date, end_date):
            df_clean, active_stats, observation_days = _context_range_cache.get(
                (start_date, end_date), compute
            )
        else:
            df_clean, active_stats, observation_days = compute()
        mileage_valid = derived["mileage_valid"]

    return {
        "df_clean": df_clean,
        "dim_customer": tables["dim_customer"],
        "dim_vehicle": tables["dim_vehicle"],
        "mileage_valid": mileage_valid,
        "active_stats": active_stats,
        "observation_days": observation_days,
    }


def get_crosstab_matrix(
    start_date: dt.date | None = None, end_date: dt.date | None = None
) -> dict:
    """Separate from get_clean_context: build_crosstab_matrix is the one
    expensive, crosstab-router-only computation in this module (an O(dates x
    vehicles) per-row loop) -- every other endpoint (kpi-summary, customers,
    vehicles, trajectories, uptime) never touches its result, so it doesn't
    belong in the shared context every one of them pays for."""
    tables = get_tables()
    derived = _derived_cache.get(lambda: _build_derived(tables))
    if start_date is None and end_date is None:
        return _crosstab_cache.get(lambda: metrics.build_crosstab_matrix(derived["df_clean"]))

    def compute() -> dict:
        return metrics.build_crosstab_matrix(_filter_by_date(derived["df_clean"], start_date, end_date))

    if _range_is_cacheable(start_date, end_date):
        return _crosstab_range_cache.get((start_date, end_date), compute)
    return compute()


def _range_is_cacheable(start_date: dt.date | None, end_date: dt.date | None) -> bool:
    return (
        start_date is not None
        and end_date is not None
        and 0 <= (end_date - start_date).days < RANGE_CACHE_MAX_DAYS
    )


def get_uptime_base() -> pd.DataFrame:
    """The uptime page's full cleaned history (reported Distance plus the
    LOCAL-ONLY Fleetx mirror, as routers/uptime.py has always used), cached
    instead of rebuilt on every request."""
    tables = get_tables()

    def build() -> pd.DataFrame:
        df = metrics.clean_and_join(tables["raw_utilization"], tables["dim_vehicle"], tables["dim_customer"])
        if not daily_km_api_only():
            return apply_daily_api_distance(apply_fleetx_distance(df))
        # API km only: a day the API lacks is a gap on the uptime page (judged
        # from the odometer either side), not a reported "did not run".
        df = apply_daily_api_distance(df)
        return df[~df[NO_API_DAY_COL].fillna(False).astype(bool)].reset_index(drop=True)

    return _uptime_base_cache.get(build)


def cached_uptime_response(key: tuple, compute):
    """Caches the uptime endpoint's encoded JSON body per (customer, start,
    end). Cleared together with every other cache when data changes."""
    _check_for_changes()
    return _uptime_response_cache.get(key, compute)


def warm_caches() -> None:
    """Loads BigQuery and builds the default (Lifetime) views, so the first
    visitor to a new instance doesn't wait for it. Never raises: on failure
    the instance starts anyway and loads lazily, exactly as before."""
    started = time.monotonic()
    try:
        get_clean_context()
        get_crosstab_matrix()
        get_soh_odometer()
        get_energy_daily()
        get_uptime_base()
    except Exception:
        logger.warning("Cache warm-up failed; data will load on first request", exc_info=True)
        return
    logger.info("Caches warmed in %.1fs", time.monotonic() - started)


def _build_derived(tables: dict[str, pd.DataFrame]) -> dict:
    df_clean, mileage_valid = _clean_df(tables)
    observation_days = float(df_clean["Report Date"].dt.normalize().nunique()) or 1.0
    active_stats = _with_energy(metrics.build_active_stats(df_clean, mileage_valid, observation_days))
    return {
        "df_clean": df_clean,
        "mileage_valid": mileage_valid,
        "active_stats": active_stats,
        "observation_days": observation_days,
    }


def _load_soh_odometer() -> pd.DataFrame:
    """vehicle_soh_latest (the morning Realtime API ping) joined to each
    vehicle's customer/type and its latest resolved odometer from history --
    the latter only to flag a live odometer that disagrees with it. Empty
    until the first `ingest-soh` run creates the table."""
    settings = get_settings()
    sql = f"""
        WITH history AS (
          SELECT base_license_plate, report_date, closing_odometer_clean,
                 ROW_NUMBER() OVER (PARTITION BY base_license_plate ORDER BY report_date DESC) AS rn
          FROM `{settings.odometer_resolved_table_ref}`
          WHERE closing_odometer_clean > 0
        )
        SELECT s.*, d.customer_name, d.vehicle_type, d.oem, d.vehicle_model,
               h.closing_odometer_clean AS history_odometer_km, h.report_date AS history_odometer_date
        FROM `{settings.soh_latest_table_ref}` s
        JOIN `{settings.dim_vehicle_table_ref}` d USING (base_license_plate)
        LEFT JOIN history h ON h.base_license_plate = s.base_license_plate AND h.rn = 1
    """
    try:
        df = _query_df(get_client(), sql)
    except NotFound:
        df = pd.DataFrame()

    # LOCAL-ONLY overlay (see _extra): same columns as the query above.
    extra_soh, extra_dim, extra_odo = _extra("soh_latest"), _extra("dim_vehicle"), _extra("odometer_resolved")
    if extra_soh is not None and extra_dim is not None and not extra_soh.empty:
        extra = extra_soh.merge(
            extra_dim[["base_license_plate", "customer_name", "vehicle_type", "oem", "vehicle_model"]],
            on="base_license_plate",
        )
        if extra_odo is not None:
            hist = (
                extra_odo[extra_odo["closing_odometer_clean"] > 0]
                .sort_values("report_date")
                .groupby("base_license_plate")
                .last()[["closing_odometer_clean", "report_date"]]
                .rename(columns={"closing_odometer_clean": "history_odometer_km", "report_date": "history_odometer_date"})
                .reset_index()
            )
            extra = extra.merge(hist, on="base_license_plate", how="left")
        df = pd.concat([df, extra], ignore_index=True)

    # Odometer and SoH come straight from BigQuery (the 08:30 daily ping); the
    # saved Fleetx snapshot (live.pkl) is no longer used for them.
    return df


def get_soh_odometer() -> pd.DataFrame:
    _check_for_changes()
    return _soh_cache.get(_load_soh_odometer)
