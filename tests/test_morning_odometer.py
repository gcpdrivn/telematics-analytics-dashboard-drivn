"""Odometer and SoH come from the daily 08:30 BigQuery reading
(vehicle_soh_latest), not the saved Fleetx snapshot."""
import pandas as pd

from backend import data_loader, metrics


def _soh_frame(rows):
    base = {
        "fleetx_device": "D", "soh_field": "evSOH", "odometer_flag": None,
        "customer_name": "FreshBus", "vehicle_type": "Bus", "oem": "Azad", "vehicle_model": "A12",
        "soh_reported_at": pd.Timestamp("2026-11-30T03:00Z"), "odometer_reported_at": pd.Timestamp("2026-11-30T03:00Z"),
        "last_pinged_at": pd.Timestamp("2026-11-30T03:00Z"),
        "history_odometer_km": None, "history_odometer_date": None,
    }
    return pd.DataFrame([{**base, **r} for r in rows])


def test_morning_odometer_replaces_history_unless_impossible(monkeypatch):
    soh = _soh_frame([
        {"base_license_plate": "A", "odometer_km": 12_000.0, "soh_pct": 95.0},   # newer than history
        {"base_license_plate": "B", "odometer_km": 1_399_468.0, "soh_pct": 10.0},  # device fault
        {"base_license_plate": "C", "odometer_km": 15_668.0, "soh_pct": 99.0},   # history is the bad side
    ])
    monkeypatch.setattr(data_loader, "get_soh_odometer", lambda: soh)
    stats = pd.DataFrame({
        "Base License Plate": ["A", "B", "C", "D"],
        "final_odometer": [9_000.0, 153_080.0, 1_356_708.0, 500.0],
    })
    out = data_loader._with_morning_odometer(stats).set_index("Base License Plate")["final_odometer"]
    assert out["A"] == 12_000.0          # morning reading wins
    assert out["B"] == 153_080.0         # impossible morning reading -> history
    assert out["C"] == 15_668.0          # impossible history is never kept
    assert out["D"] == 500.0             # no morning reading -> history


def test_soh_chart_flags_impossible_soh_and_odometer():
    soh = _soh_frame([
        {"base_license_plate": "AP39WN7302", "odometer_km": 1_399_468.0, "soh_pct": 10.0},
        {"base_license_plate": "AP39WN7273", "odometer_km": 175_595.0, "soh_pct": 94.8},
    ])
    rows = {r["plate"]: r for r in metrics.build_soh_odometer(soh)["rows"]}
    assert rows["AP39WN7302"]["flagged"]
    assert any("SoH 10.0%" in n for n in rows["AP39WN7302"]["notes"])
    assert any("not plausible" in n and "odometer" in n.lower() for n in rows["AP39WN7302"]["notes"])
    assert not rows["AP39WN7273"]["flagged"]


def test_soh_chart_plots_the_checked_odometer():
    soh = _soh_frame([
        {"base_license_plate": "AP39WN7302", "odometer_km": 1_399_468.0, "soh_pct": 10.0},
        {"base_license_plate": "AP39WN7273", "odometer_km": 175_595.0, "soh_pct": 94.8},
    ])
    checked = {"AP39WN7302": 152_717.0, "AP39WN7273": 175_595.0}
    rows = {r["plate"]: r for r in metrics.build_soh_odometer(soh, checked)["rows"]}
    assert rows["AP39WN7302"]["odometer_km"] == 152_717.0
    assert any("1,399,468 km rejected" in n for n in rows["AP39WN7302"]["notes"])
    assert rows["AP39WN7302"]["flagged"]  # SoH 10% is still a fault
    assert rows["AP39WN7273"]["odometer_km"] == 175_595.0
    assert not rows["AP39WN7273"]["notes"]
