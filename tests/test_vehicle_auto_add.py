"""Tests for the add-only, API-driven vehicle addition
(`seed-dimensions --from-api --add-only`) -- no BigQuery or Fleetx needed.

Covers fleetx_vehicle_map.read_api_vehicles (the API reader),
dimension_sync.is_excluded / restrict_to_additions, and seed_dimensions.run
with source="api" against the recording fake of bq_client from
test_dimension_sync.
"""

from __future__ import annotations

from types import SimpleNamespace

import pandas as pd
import pytest

from ingestion import dimension_sync, fleetx_vehicle_map, seed_dimensions
from ingestion.fleetx_vehicle_map import ExportFileError, read_api_vehicles
from test_dimension_sync import FakeBQ, _cur, _ev, _plan


def _dev(vid, number, status="PARKED", make="TATA", model="M1", vtype="Truck"):
    return {"vehicleId": vid, "vehicleNumber": number, "currentStatus": status,
            "vehicleMake": make, "vehicleModel": model, "vehicleTypeValue": vtype}


def _fetcher(tags_by_id):
    calls = []

    def fetch(vid):
        calls.append(vid)
        return {"id": vid, "tags": [{"name": t, "type": "CUSTOMER"} for t in tags_by_id.get(vid, [])]}

    fetch.calls = calls
    return fetch


# ------------------------------------------------------------------ API reader

def test_api_reader_picks_obd_device_never_dashcam_and_unions_tags():
    fetch = _fetcher({11: [], 12: ["Zingbus"]})
    res = read_api_vehicles([_dev(11, "DL1PD8677_OBD"), _dev(12, "DL1PD8677_CAM")], fetch)
    v = res.vehicles["DL1PD8677"]
    assert v.fleetx_id == 11 and v.tags == frozenset({"Zingbus"})


def test_api_reader_skips_active_plates_without_looking_them_up():
    fetch = _fetcher({21: ["Flytta"]})
    res = read_api_vehicles([_dev(20, "RJ09GF3003"), _dev(21, "RJ09GF9999")], fetch, skip_plates={"RJ09GF3003"})
    assert set(res.vehicles) == {"RJ09GF9999"}
    assert fetch.calls == [21]
    assert res.seen_plates == frozenset({"RJ09GF3003", "RJ09GF9999"})


def test_api_reader_ignores_removed_test_and_junk_but_keeps_vin_named_vehicles():
    fetch = _fetcher({31: ["TEST"], 32: ["SWITCHLABS"]})
    res = read_api_vehicles(
        [_dev(30, "MH12AB1234", status="REMOVED"), _dev(31, "MH12AB5678"),
         _dev(32, "LVBS6P5B2TT025739_CAM"), _dev(33, "HR55BE1111"), _dev(34, "6903")],
        fetch,
    )
    assert res.removed_devices == 1 and res.test_devices == 1
    assert res.skipped_non_plate == 1  # "6903", too short to be a vehicle
    assert "MH12AB1234" not in res.vehicles and "MH12AB5678" not in res.vehicles
    assert res.vehicles["LVBS6P5B2TT025739"].fleetx_id == 32  # no plate yet: still a vehicle
    assert "HR55BE1111" in res.vehicles


@pytest.mark.parametrize("name,key", [
    ("DL1PE0426C", "DL1PE0426"), ("MH12ZU6495GPS", "MH12ZU6495"), ("MH31GD2139D", "MH31GD2139"),
    ("DL1PD8652_", "DL1PD8652"), ("MH14NP0274OBD", "MH14NP0274"), ("AP39WN7275_OBD", "AP39WN7275"),
    ("LVBS6P5B2TT025739_CAM", "LVBS6P5B2TT025739"), ("T1126MH4438S", "T1126MH4438S"),
    ("CH3105063", "CH3105063"), ("B43500029", "B43500029"),
])
def test_vehicle_key_takes_the_plate_at_the_start_of_the_name(name, key):
    assert fleetx_vehicle_map.vehicle_key(name) == key


def test_extra_devices_join_their_vehicle_instead_of_becoming_new_vehicles():
    res = read_api_vehicles(
        [_dev(40, "MH12ZU6495"), _dev(41, "MH12ZU6495GPS"), _dev(42, "DL1PE0426C")],
        _fetcher({}), skip_plates={"MH12ZU6495", "DL1PE0426"},
    )
    assert res.vehicles == {}
    assert {"MH12ZU6495", "DL1PE0426"} <= res.seen_plates


def test_device_with_most_trip_km_wins():
    km = {50: 219.0, 51: 330.0}
    res = read_api_vehicles([_dev(50, "RJ09GF3000_API"), _dev(51, "RJ09GF3000")], _fetcher({}),
                            device_km=lambda i: km[i])
    assert res.vehicles["RJ09GF3000"].fleetx_id == 51


def test_no_trips_falls_back_to_highest_odometer_and_dashcam_never_wins():
    devices = [dict(_dev(60, "DL1PD8652"), totalOdometer=109428), dict(_dev(61, "DL1PD8652_"), totalOdometer=214438),
               dict(_dev(62, "DL1PD8652_CAM"), totalOdometer=999999)]
    res = read_api_vehicles(devices, _fetcher({}), device_km=lambda i: 0.0)
    assert res.vehicles["DL1PD8652"].fleetx_id == 61


def test_api_reader_rejects_an_empty_device_list():
    with pytest.raises(ExportFileError):
        read_api_vehicles([], _fetcher({}))


# ------------------------------------------------------------------ planning rules

def test_excluded_plates_match_with_or_without_leading_zero():
    assert dimension_sync.is_excluded("DL1PE0313")
    assert dimension_sync.is_excluded("PUNEE33")
    assert not dimension_sync.is_excluded("DL01PD9317")  # re-added 19 Dec 2026
    assert not dimension_sync.is_excluded("DL1PD9369")


def test_restrict_to_additions_drops_deactivations_and_changes():
    plan = _plan(
        [_cur("AP39WN7281", "FreshBus", fleetx_id=1), _cur("MH02GS4222", "BillionE", oem="OLD")],
        {"AP39WN7281": _ev("AP39WN7281", "FRESHBUS", fleetx_id=99), "HR55BE9999": _ev("HR55BE9999", "AVG LOGISTICS")},
    )
    customers = dimension_sync.plan_customers(pd.DataFrame(columns=["customer_name", "oem", "routes_description"]),
                                              set(plan.rows["customer_name"].dropna()))
    assert plan.deactivated == ["MH02GS4222"] and "AP39WN7281" in plan.changed
    v, c = dimension_sync.restrict_to_additions(plan, customers)
    assert list(v.rows["base_license_plate"]) == ["HR55BE9999"]
    assert v.added == ["HR55BE9999"] and not v.deactivated and not v.changed
    assert c.added == ["AVG LOGISTICS"]
    assert any("Add-only: not applied" in i for i in v.issues)


# ------------------------------------------------------------------ seed_dimensions.run(source="api")

@pytest.fixture
def api_env(tmp_path, monkeypatch):
    settings = SimpleNamespace(
        fleetx_vehicle_map_file=tmp_path / "unused.xlsx",
        dim_vehicle_master_file=tmp_path / "missing_master.xlsx",
        excess_km_terms_file=tmp_path / "missing_terms.xlsx",
        dim_vehicle_table_ref="proj.ds.dim_vehicle",
        dim_customer_table_ref="proj.ds.dim_customer",
    )
    fake = FakeBQ(
        pd.DataFrame([_cur("AP39WN7281", "FreshBus", fleetx_id=1), _cur("MH02GS4222", "BillionE", fleetx_id=2)]),
        pd.DataFrame([{"customer_name": "FreshBus", "oem": "Azad (Bus)", "routes_description": "r"},
                      {"customer_name": "BillionE", "oem": "TATA", "routes_description": "r"}]),
    )
    fake.install(monkeypatch)
    fake.backfilled = []
    monkeypatch.setattr(
        seed_dimensions.vehicle_backfill, "backfill",
        lambda settings, plates, client=None: fake.backfilled.append(list(plates))
        or SimpleNamespace(summary=lambda: "backfill summary", rows_by_plate={p: 0 for p in plates}),
    )
    monkeypatch.setattr(seed_dimensions, "MIN_API_PLATES", 1)
    return settings, fake


def _reader(devices, tags):
    return lambda skip: read_api_vehicles(devices, _fetcher(tags), skip)


# Fleetx lists the active AP39WN7281 (but not MH02GS4222), one new tagged
# vehicle, one excluded plate and one untagged vehicle.
DEVICES = [_dev(1, "AP39WN7281_OBD"), _dev(50, "HR55BE9999"), _dev(51, "DL1PE0313"), _dev(52, "MH12XY0001")]
TAGS = {50: ["AVG LOGISTICS"], 51: ["Juleh"]}


def _run(settings, devices=DEVICES, tags=TAGS, **kw):
    kw.setdefault("source", "api")
    kw.setdefault("add_only", True)
    return seed_dimensions.run(settings, client=object(), interactive=False,
                               read_api_fn=_reader(devices, tags), **kw)


def test_api_dry_run_writes_nothing(api_env):
    settings, fake = api_env
    assert _run(settings, dry_run=True) == "dry-run"
    assert fake.writes == [] and fake.backfilled == []


def test_api_add_only_adds_new_vehicles_and_never_deactivates(api_env, capsys):
    settings, fake = api_env
    assert _run(settings, assume_yes=True) == "applied"
    # Only the two new vehicle rows are merged: MH02GS4222 (missing from
    # Fleetx) is untouched, the excluded DL1PE0313 is never added.
    assert ("merge", "proj.ds.dim_vehicle", 2) in fake.writes
    assert fake.backfilled == [["HR55BE9999", "MH12XY0001"]]
    out = capsys.readouterr().out
    assert "DL1PE0313: on the excluded list" in out
    assert "MH12XY0001: no customer tag on any of its devices -- added as 'Unknown Customer'" in out
    assert "DEACTIVATE" not in out


def test_api_add_only_files_unknown_tag_under_unknown_customer(api_env, capsys):
    settings, fake = api_env
    _run(settings, devices=[_dev(1, "AP39WN7281_OBD"), _dev(60, "MH12XY0002")],
         tags={60: ["Some New Fleet"]}, dry_run=True)
    out = capsys.readouterr().out
    assert "+ MH12XY0002   Unknown Customer" in out


def test_api_add_only_never_guesses_between_two_customer_tags(api_env, capsys):
    settings, fake = api_env
    _run(settings, devices=[_dev(1, "AP39WN7281_OBD"), _dev(61, "MH12XY0003")],
         tags={61: ["Flytta", "Zingbus"]}, dry_run=True)
    out = capsys.readouterr().out
    assert "MH12XY0003: conflicting customer tags" in out and "not added" in out
    assert "+ MH12XY0003" not in out


def test_manual_run_still_skips_untagged_vehicles():
    plan = _plan([], {"MH12XY0004": _ev("MH12XY0004")})
    assert plan.added == [] and any("not added" in i for i in plan.issues)


def test_api_add_only_no_new_vehicles_writes_nothing(api_env):
    settings, fake = api_env
    assert _run(settings, devices=[_dev(1, "AP39WN7281_OBD")], tags={}, assume_yes=True) == "no-changes"
    assert fake.writes == []


def test_api_add_only_stops_above_the_limit(api_env):
    settings, fake = api_env
    with pytest.raises(seed_dimensions.SyncAborted, match="above the add-only limit"):
        _run(settings, assume_yes=True, max_new=0)
    assert fake.writes == []


def test_from_api_requires_add_only(api_env):
    settings, fake = api_env
    with pytest.raises(seed_dimensions.SyncAborted, match="--add-only"):
        _run(settings, add_only=False, assume_yes=True)
    assert fake.writes == []


def test_api_partial_list_is_refused(api_env, monkeypatch):
    settings, fake = api_env
    monkeypatch.setattr(seed_dimensions, "MIN_API_PLATES", 100)
    with pytest.raises(seed_dimensions.SyncAborted, match="partial list"):
        _run(settings, assume_yes=True)
    assert fake.writes == []
