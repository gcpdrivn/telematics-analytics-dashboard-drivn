"""km/kWh comes from energy_daily: per-day km and kWh built from the same
Fleetx trips the daily job already fetches."""
import datetime as dt

import pandas as pd

from backend import data_loader
from ingestion import api_transform


def _trip(s, e, km, kmpkwh):
    return {"sDate": s, "eDate": e, "tOdo": km, "mileageEVKwh": kmpkwh}


def test_trip_energy_is_km_over_trip_km_per_kwh_on_end_date():
    trips = [
        _trip("2026-11-30 08:00:00", "2026-11-30 09:00:00", 100.0, 0.5),   # 200 kWh
        _trip("2026-11-30 23:00:00", "2026-12-01 01:00:00", 50.0, 0.25),   # 200 kWh, counts on 1 Dec
        _trip("2026-11-30 10:00:00", "2026-11-30 11:00:00", 20.0, 0.0),    # km, no energy reading
    ]
    out = api_transform.aggregate_trips_to_energy_daily(trips, "HR55BE7776", 123).set_index("report_date")
    nov30 = out.loc[dt.date(2026, 11, 30)]
    assert (nov30["km"], nov30["km_with_energy"], nov30["kwh"]) == (120.0, 100.0, 200.0)
    assert out.loc[dt.date(2026, 12, 1), "kwh"] == 200.0
    assert set(out["source"]) == {"daily_trips"}


def test_km_per_kwh_lifetime_windows_and_bad_days(monkeypatch):
    d = lambda day: dt.date(2026, 11, day)  # noqa: E731
    ed = pd.DataFrame([
        {"base_license_plate": "A", "report_date": d(20), "km": 200.0, "km_with_energy": 200.0, "kwh": 400.0},
        {"base_license_plate": "A", "report_date": d(29), "km": 300.0, "km_with_energy": 300.0, "kwh": 500.0},
        {"base_license_plate": "A", "report_date": d(30), "km": 100.0, "km_with_energy": 100.0, "kwh": 5.0},    # 20 km/kWh: impossible
        {"base_license_plate": "A", "report_date": d(28), "km": 2_000.0, "km_with_energy": 2_000.0, "kwh": 900.0},  # device-fault day
        {"base_license_plate": "B", "report_date": d(30), "km": 80.0, "km_with_energy": 0.0, "kwh": 0.0},     # no energy reading
    ])
    has = ed["kwh"] > 0
    ed["usable"] = has & (ed["km"] < 1500) & ((ed["km"] / ed["kwh"].where(has)) <= 10)
    monkeypatch.setattr(data_loader, "get_energy_daily", lambda: ed)
    monkeypatch.setattr(data_loader, "_with_morning_odometer", lambda s: s)
    stats = pd.DataFrame({"Base License Plate": ["A", "B"], "final_odometer": [10_000.0, 5_000.0]})
    out = data_loader._with_energy(stats).set_index("Base License Plate")
    assert out.loc["A", "energy_kwh"] == 900.0
    assert round(out.loc["A", "energy_km_per_kwh"], 4) == round(500 / 900, 4)  # km of energy-bearing trips / kWh
    assert out.loc["A", "energy_windows"]["3"]["km_per_kwh"] == 0.6      # only 29 Nov is usable
    assert out.loc["A", "energy_window_end"] == "2026-11-29"           # latest usable complete day
    assert pd.isna(out.loc["B", "energy_km_per_kwh"])
