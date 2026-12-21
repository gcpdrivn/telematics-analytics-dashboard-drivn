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


def test_energy_comes_from_override_device_utilization_from_dim_device(monkeypatch):
    from types import SimpleNamespace

    from ingestion import api_pipeline, bq_client, energy_devices

    monkeypatch.setattr(energy_devices, "ENERGY_DEVICE_OVERRIDES", {"J": 99})
    monkeypatch.setattr(bq_client, "get_client", lambda s: object())
    monkeypatch.setattr(bq_client, "ensure_utilization_api_table", lambda c, s: None)
    monkeypatch.setattr(bq_client, "ensure_energy_daily_table", lambda c, s: None)
    monkeypatch.setattr(bq_client, "get_vehicle_fleetx_ids", lambda c, s: [("J", 1), ("K", 2)])
    monkeypatch.setattr(api_pipeline.fleetx_client, "login", lambda: "tok")
    trips = {
        1: [_trip("2026-11-30 08:00:00", "2026-11-30 09:00:00", 40.0, 0.0)],   # OBD: km, no kWh
        99: [_trip("2026-11-30 08:00:00", "2026-11-30 09:00:00", 45.0, 1.5)],  # _API: 30 kWh
        2: [_trip("2026-11-30 08:00:00", "2026-11-30 09:00:00", 60.0, 0.6)],
    }
    fetched, daily_ids = [], []
    monkeypatch.setattr(
        api_pipeline, "_fetch_trips_relogin_once", lambda tok, fid, f, t: (fetched.append(fid), (trips[fid], tok))[1]
    )
    real_daily = api_pipeline.api_transform.aggregate_trips_to_daily
    monkeypatch.setattr(
        api_pipeline.api_transform, "aggregate_trips_to_daily",
        lambda tr, plate, fid: (daily_ids.append((plate, fid)), real_daily(tr, plate, fid))[1],
    )
    util, energy = [], []
    monkeypatch.setattr(bq_client, "load_utilization_api_rows", lambda c, s, df, a, b, plates=None: util.append(df))
    monkeypatch.setattr(bq_client, "load_energy_daily_rows", lambda c, s, df, a, b, plates=None: energy.append(df))
    settings = SimpleNamespace(
        utilization_api_table_ref="u", energy_daily_table_ref="e",
        fleetx_vehicle_map_file=SimpleNamespace(exists=lambda: False),
    )
    api_pipeline.run(settings, start_date=dt.date(2026, 11, 30), end_date=dt.date(2026, 11, 30))
    e = energy[0].set_index("base_license_plate")
    assert (e.loc["J", "kwh"], e.loc["J", "km_with_energy"], e.loc["J", "fleetx_vehicle_id"]) == (30.0, 45.0, 99)
    assert e.loc["K", "kwh"] == 100.0
    assert fetched == [1, 99, 2]
    assert daily_ids == [("J", 1), ("K", 2)]  # utilization still from the dim_vehicle device
