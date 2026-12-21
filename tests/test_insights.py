"""Insights tab calculations (backend/insights.py) on small synthetic frames."""

import datetime as dt

import pandas as pd

from backend import insights


def _frames(distances, start="2026-10-01", plate="TEST1", customer="FreshBus", odo=10_000.0, starting_odo=0.0, soh=95.0, soh_field="evSOH"):
    dates = pd.date_range(start, periods=len(distances), freq="D")
    df_clean = pd.DataFrame({
        "Base License Plate": plate,
        "Report Date": dates,
        "Distance": distances,
        "Customer": customer,
        "Vehicle Model": "M1",
        "Vehicle Type": "Bus",
    })
    dim = pd.DataFrame([{
        "base_license_plate": plate, "customer_name": customer, "oem": "Azad",
        "vehicle_type": "Bus", "vehicle_model": "M1", "starting_odometer": starting_odo, "fleetx_id": None,
    }])
    active = pd.DataFrame({"Base License Plate": [plate], "final_odometer": [odo]})
    soh_df = pd.DataFrame([{
        "base_license_plate": plate, "soh_pct": soh, "soh_field": soh_field,
        "soh_reported_at": pd.Timestamp("2026-10-10", tz="UTC"), "odometer_km": odo, "history_odometer_km": None,
    }])
    return df_clean, dim, active, soh_df


def _empty_cfg(**over):
    cfg = {"thresholds": {}, "oem_distance_estimates": [], "vehicles": {}, "warranty_policies": [], "amc_contracts": []}
    cfg.update(over)
    return cfg


def test_missing_days_are_excluded_not_zero():
    out = insights.build_fleet(*_frames([100.0, None, 0.0, 200.0]), _empty_cfg())
    v = out["vehicles"][0]
    assert v["distance"]["data_days"] == 3
    assert v["distance"]["no_data_days"] == 1
    assert v["distance"]["zero_km_days"] == 1
    assert v["distance"]["tracked_km"] == 300.0
    assert v["distance"]["avg_daily_km"] == 100.0


def test_no_estimate_on_file_is_null():
    out = insights.build_fleet(*_frames([100.0] * 5, odo=500.0), _empty_cfg())
    v = out["vehicles"][0]
    assert v["oem_estimate"]["km_per_month"] is None
    assert out["config_status"]["oem_estimates"] == 0


def test_vehicle_estimate_beats_oem_table():
    cfg = _empty_cfg(
        oem_distance_estimates=[{"oem": "Azad", "km_per_month": 3000}],
        vehicles={"TEST1": {"oem_estimate_km_per_month": 4000}},
    )
    v = insights.build_fleet(*_frames([100.0] * 5, odo=500.0), cfg)["vehicles"][0]
    assert v["oem_estimate"] == {"km_per_month": 4000.0, "source": "vehicle"}


def test_assignment_date_limits_window_and_flags_incomplete_tracking():
    cfg = _empty_cfg(vehicles={"TEST1": {"assignment_date": "2026-09-20", "assignment_odometer_km": 100}})
    v = insights.build_fleet(*_frames([50.0] * 10, odo=600.0), cfg)["vehicles"][0]
    assert v["assignment"]["tracking_incomplete"] is True
    assert v["odometer"]["since_assignment_km"] == 500.0


def test_odometer_far_below_trip_distance_is_noted_but_still_trusted():
    v = insights.build_fleet(*_frames([500.0] * 10, odo=2_000.0), _empty_cfg())["vehicles"][0]
    assert v["odometer"]["trusted"] is True
    assert any("disagree" in n for n in v["notes"])


def test_generic_soh_is_shown_but_gives_no_degradation():
    v = insights.build_fleet(*_frames([100.0] * 5, odo=500.0, soh=99.0, soh_field="soh"), _empty_cfg())["vehicles"][0]
    assert v["battery"]["soh_credible"] is True
    assert v["battery"]["soh_generic"] is True
    assert v["battery"]["degradation_pts"] is None
    assert v["battery"]["inspection_advised"] is False


def test_soh_under_50_is_not_rated():
    v = insights.build_fleet(*_frames([100.0] * 5, odo=500.0, soh=10.0), _empty_cfg())["vehicles"][0]
    assert v["battery"]["soh_credible"] is False
    assert v["battery"]["degradation_pts"] is None
    assert "under 50%" in v["battery"]["unrated_reason"]


def test_km_per_pt_is_simple_average_and_inspection_needs_10pct_excess():
    # A: 100,000 km / 5 pts = 20,000 km per 1%. B: 100,000 km / 10 pts = 10,000.
    # Bus average = 15,000 km per 1% -> expected drop at 100,000 km = 6.67 pts.
    # A: 5 pts (25% below expected). B: 10 pts (50% above) -> inspection.
    frames = [
        _frames([300.0] * 300, plate=p, odo=100_000.0, soh=s)
        for p, s in (("A", 95.0), ("B", 90.0))
    ]
    out = insights.build_fleet(*(pd.concat([f[i] for f in frames], ignore_index=True) for i in range(4)), _empty_cfg())
    assert out["degradation_baselines"] == [{"vehicle_type": "Bus", "n": 2, "km_per_pt": 15_000.0}]
    by = {v["plate"]: v["battery"] for v in out["vehicles"]}
    assert by["A"]["km_per_pt"] == 20_000.0
    assert by["B"]["expected_degradation_pts"] == 6.67
    assert by["B"]["excess_over_expected_pct"] == 50.0
    assert by["B"]["inspection_advised"] is True
    assert by["A"]["inspection_advised"] is False


def test_degradation_uses_initial_soh_when_on_file():
    cfg = _empty_cfg(vehicles={"TEST1": {"initial_soh_pct": 99}})
    v = insights.build_fleet(*_frames([100.0] * 5, odo=500.0, soh=95.0), cfg)["vehicles"][0]
    assert v["battery"]["degradation_pts"] == 4.0
    assert v["battery"]["initial_soh_assumed"] is False
    assert v["battery"]["life_estimate"]["available"] is False


def test_warranty_only_evaluates_limits_the_policy_defines():
    cfg = _empty_cfg(
        vehicles={"TEST1": {"warranty_start_date": "2026-01-01"}},
        warranty_policies=[{"oem": "Azad", "component": "battery", "max_years": 8, "max_km": 20_000}],
    )
    v = insights.build_fleet(*_frames([100.0] * 5, odo=19_000.0), cfg, today=dt.date(2026, 10, 5))["vehicles"][0]
    w = v["warranty"][0]
    assert [l["limit"] for l in w["limits"]] == ["time", "distance"]
    assert w["status"] == "Expiring soon"
    assert w["near_distance_limit"] is True


def test_amc_renewal_window():
    cfg = _empty_cfg(amc_contracts=[{"contract_id": "C1", "customer": "FreshBus", "end_date": "2026-11-01"}])
    out = insights.build_fleet(*_frames([100.0] * 5, odo=500.0), cfg, today=dt.date(2026, 10, 5))
    assert out["amc_contracts"][0]["status"] == "Renewal due"
    assert out["vehicles"][0]["amc"][0]["contract_id"] == "C1"


def test_amc_wraparound_pending_and_signed_without_dates():
    cfg = _empty_cfg(amc_contracts=[
        {"contract_id": "W", "plates": ["TEST1"], "end_date": "2036-09-30", "wraparound_pending": True},
        {"contract_id": "S", "customer": "FreshBus", "signed_date": "2026-05-06"},
        {"contract_id": "X", "customer": "FreshBus", "end_date": "2026-10-01", "wraparound_pending": True},
    ])
    out = insights.build_fleet(*_frames([100.0] * 5, odo=500.0), cfg, today=dt.date(2026, 10, 5))
    status = {c["contract_id"]: c["status"] for c in out["amc_contracts"]}
    assert status == {"W": "Signed – wraparound pending", "S": "Signed – end date not on file", "X": "Expired"}


def test_type_only_estimate_applies_to_any_oem_and_loses_to_oem_entry():
    est = [{"oem": None, "vehicle_type": "Bus", "km_per_month": 18000}, {"vehicle_type": "Truck", "km_per_month": 12000}]
    v = insights.build_fleet(*_frames([100.0] * 5, odo=500.0), _empty_cfg(oem_distance_estimates=est))["vehicles"][0]
    assert v["oem_estimate"] == {"km_per_month": 18000.0, "source": "oem_table"}
    est.append({"oem": "Azad", "km_per_month": 3000})
    v = insights.build_fleet(*_frames([100.0] * 5, odo=500.0), _empty_cfg(oem_distance_estimates=est))["vehicles"][0]
    assert v["oem_estimate"]["km_per_month"] == 3000.0


def test_date_range_estimate_starts_from_first_data_ever_and_keeps_silent_vehicles():
    # Vehicle A: data 1 Oct - 30 Nov but only from 19 Nov inside November.
    # Vehicle B: data in October only -- silent in November.
    a_dates = list(pd.date_range("2026-10-01", "2026-10-31")) + list(pd.date_range("2026-11-19", "2026-11-30"))
    hist = pd.DataFrame({
        "Base License Plate": ["A"] * len(a_dates) + ["B"] * 31,
        "Report Date": a_dates + list(pd.date_range("2026-10-01", "2026-10-31")),
        "Distance": 100.0, "Customer": "FreshBus", "Vehicle Model": "M1", "Vehicle Type": "Bus",
    })
    nov = hist[hist["Report Date"] >= "2026-11-01"]
    dim = pd.DataFrame([
        {"base_license_plate": p, "customer_name": "FreshBus", "oem": "Azad", "vehicle_type": "Bus",
         "vehicle_model": "M1", "starting_odometer": 0.0, "fleetx_id": None} for p in ("A", "B")
    ])
    stats = pd.DataFrame({"Base License Plate": ["A", "B"], "final_odometer": [5_000.0, 3_100.0]})
    out = insights.build_fleet(
        nov, dim, stats[stats["Base License Plate"] == "A"], pd.DataFrame(), _empty_cfg(),
        period_start=dt.date(2026, 11, 1), period_end=dt.date(2026, 11, 30),
        history_df=hist, history_stats=stats,
    )
    by = {v["plate"]: v for v in out["vehicles"]}
    assert out["estimate_end"] == "2026-11-30"
    assert by["A"]["distance"]["estimate_start"] == "2026-11-01"
    assert by["A"]["distance"]["window_start"] == "2026-11-19"
    assert by["B"]["distance"]["estimate_start"] == "2026-11-01"
    assert by["B"]["distance"]["tracked_km"] == 0.0
    assert by["B"]["odometer"]["current_km"] == 3_100.0
    assert by["A"]["distance"]["months"]["2026-11"]["run_days"] == 12


def test_vehicle_first_seen_after_range_is_left_out():
    hist = pd.DataFrame({
        "Base License Plate": ["A"] * 5 + ["C"] * 5,
        "Report Date": list(pd.date_range("2026-11-10", periods=5)) + list(pd.date_range("2026-12-02", periods=5)),
        "Distance": 50.0, "Customer": "FreshBus", "Vehicle Model": "M1", "Vehicle Type": "Bus",
    })
    nov = hist[hist["Report Date"] <= "2026-11-30"]
    dim = pd.DataFrame([
        {"base_license_plate": p, "customer_name": "FreshBus", "oem": "Azad", "vehicle_type": "Bus",
         "vehicle_model": "M1", "starting_odometer": 0.0, "fleetx_id": None} for p in ("A", "C")
    ])
    stats = pd.DataFrame({"Base License Plate": ["A", "C"], "final_odometer": [250.0, 250.0]})
    out = insights.build_fleet(
        nov, dim, stats, pd.DataFrame(), _empty_cfg(),
        period_start=dt.date(2026, 11, 1), period_end=dt.date(2026, 11, 30),
        history_df=hist, history_stats=stats,
    )
    assert [v["plate"] for v in out["vehicles"]] == ["A"]
    # Started mid-month: estimate starts on its first data day.
    assert out["vehicles"][0]["distance"]["estimate_start"] == "2026-11-10"


def test_fleetx_reading_that_went_backwards_makes_odometer_untrusted():
    df, dim, active, soh = _frames([100.0] * 5, odo=23_183.0)
    soh["odometer_km"] = 23_183.0
    soh["odometer_raw_km"] = 1_253.0
    soh["odometer_flag"] = "went backwards: 1,253 km is below the stored 23,183 km"
    v = insights.build_fleet(df, dim, active, soh, _empty_cfg())["vehicles"][0]
    assert v["odometer"]["trusted"] is False
    assert any("went backwards" in n for n in v["notes"])


def test_unflagged_raw_reading_stays_trusted():
    df, dim, active, soh = _frames([100.0] * 5, odo=4_502.5)
    soh["odometer_km"] = 4_502.5
    soh["odometer_raw_km"] = 4_502.5
    soh["odometer_flag"] = None
    v = insights.build_fleet(df, dim, active, soh, _empty_cfg())["vehicles"][0]
    assert v["odometer"]["trusted"] is True


def test_projection_far_in_the_future_gives_no_date_instead_of_crashing():
    import datetime as dt
    from backend.insights import _project
    today = dt.date(2026, 12, 17)
    # 4,00,000 km left at 0.001 km/day would be past the year 9999.
    assert _project(today, 400_000, 0.001) is None
    assert _project(today, 1_000, 0) is None
    assert _project(today, 1_000, None) is None
    assert _project(today, 300, 10) == dt.date(2027, 1, 16)
