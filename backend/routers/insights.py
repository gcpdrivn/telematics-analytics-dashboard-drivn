"""Insights tab (fleet view) API -- read-only.

Registered in backend/main.py only for local runs (see the comment there),
so the deployed Cloud Run backend does not serve it."""

from __future__ import annotations

from datetime import date

from fastapi import APIRouter

from backend import data_loader, insights

router = APIRouter()


@router.get("/insights/fleet")
def insights_fleet(start_date: date | None = None, end_date: date | None = None):
    """Per-vehicle utilization, battery, warranty and AMC data for the
    Insights fleet view. Filtering by vehicle type, customer and OEM happens
    in the browser (the fleet is ~140 vehicles). OEM estimates, assignment
    baselines, warranty terms and AMC contracts come from the Insights config
    file; anything not on file is returned as null, never as 0."""
    ctx = data_loader.get_clean_context(start_date, end_date)
    ranged = start_date is not None or end_date is not None
    # A date range still needs the full history: each vehicle's estimate
    # starts from its first data day ever, and onboarded vehicles silent in
    # the range stay in with 0 km (cached, so this is cheap).
    full = data_loader.get_clean_context() if ranged else None
    return insights.build_fleet(
        ctx["df_clean"],
        ctx["dim_vehicle"],
        ctx["active_stats"],
        data_loader.get_soh_odometer(),
        insights.load_config(),
        period_start=start_date,
        period_end=end_date,
        history_df=full["df_clean"] if full else None,
        history_stats=full["active_stats"] if full else None,
    )


@router.get("/insights/config-status")
def insights_config_status():
    """What the Insights config file currently holds (counts only)."""
    cfg = insights.load_config()
    return insights._config_status(cfg, 0)
