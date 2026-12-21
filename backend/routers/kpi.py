from __future__ import annotations

from datetime import date

import pandas as pd
from fastapi import APIRouter, HTTPException, Query

from backend import data_loader, metrics

router = APIRouter()

VALID_SCOPES = {"all", "Bus", "Truck", "customers"}


@router.get("/kpi-summary")
def kpi_summary(
    scope: str = Query(..., description="all | Bus | Truck | customers"),
    start_date: date | None = None,
    end_date: date | None = None,
):
    if scope not in VALID_SCOPES:
        raise HTTPException(400, f"scope must be one of {sorted(VALID_SCOPES)}")

    ctx = data_loader.get_clean_context(start_date, end_date)
    active_stats = ctx["active_stats"]
    customers_all = metrics.build_customer_profiles(active_stats, ctx["dim_customer"])
    kpi_scopes = metrics.build_kpi_scopes(
        active_stats, ctx["dim_customer"], ctx["observation_days"], customers_all
    )
    out = kpi_scopes[scope]

    # The fleet tile also counts vehicles with no km yet; only
    # the count and its breakdown change, never an average or total.
    # A no-op unless LOCAL_SHOW_NO_KM_VEHICLES=1.
    no_km = data_loader.no_km_vehicles()
    if scope in ("Bus", "Truck"):
        no_km = no_km[no_km["vehicle_type"] == scope]
        active_stats = active_stats[active_stats["vehicle_type"] == scope]
    if not no_km.empty:
        fleet = pd.concat(
            [active_stats[["Base License Plate", "Customer", "vehicle_type"]],
             no_km[["Base License Plate", "Customer", "vehicle_type"]]],
            ignore_index=True,
        )
        out = dict(out)
        out["total_vehicles"] = len(fleet)
        out["fleet_breakdown"], out["fleet_prior"] = metrics._fleet_breakdown_and_prior(
            fleet, scope, ctx["dim_customer"]
        )
        out["no_km_count"] = len(no_km)
        out["no_km_plates"] = sorted(no_km["Base License Plate"].astype(str))
    return out
