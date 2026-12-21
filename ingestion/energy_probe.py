"""Read-only probe: which Fleetx fields carry cumulative energy (kWh)?

Logs in, pulls the Realtime feed (the same call the morning SoH ping makes)
and one recent trip per sampled vehicle, then prints every field whose name
looks energy-related, with how many devices report it and sample values.
Writes nothing to BigQuery or disk.

Run from the repo root:  uv run python -m ingestion.energy_probe
"""

from __future__ import annotations

import re
import time
from collections import defaultdict
from typing import Any

from ingestion import fleetx_client
from ingestion.soh_snapshot import _attributes, _is_camera

PATTERN = re.compile(r"energy|kwh|wh$|consum|regen|discharg|charg", re.IGNORECASE)


def _flatten(prefix: str, obj: Any, out: dict[str, Any]) -> None:
    if isinstance(obj, dict):
        for k, v in obj.items():
            _flatten(f"{prefix}.{k}" if prefix else str(k), v, out)
    else:
        out[prefix] = obj


def _report(title: str, seen: dict[str, list[tuple[str, Any]]], total: int) -> None:
    print(f"\n=== {title} ({total} records scanned) ===")
    if not seen:
        print("  no energy-like fields found")
        return
    for key in sorted(seen, key=lambda k: -len(seen[k])):
        samples = seen[key]
        shown = ", ".join(f"{plate}={value!r}" for plate, value in samples[:4])
        print(f"  {key:45} reported by {len(samples):3}  e.g. {shown}")


def main() -> None:
    token = fleetx_client.login()

    live = fleetx_client.get_live(token)
    live_seen: dict[str, list[tuple[str, Any]]] = defaultdict(list)
    vehicle_ids: list[tuple[str, int]] = []
    for device in live:
        attrs = _attributes(device)
        if _is_camera(device, attrs):
            continue
        flat: dict[str, Any] = {}
        _flatten("", {k: v for k, v in device.items() if k != "otherAttributes"}, flat)
        _flatten("otherAttributes", attrs, flat)
        plate = str(device.get("vehicleNumber", "?"))
        for key, value in flat.items():
            if PATTERN.search(key) and value not in (None, ""):
                live_seen[key].append((plate, value))
        if device.get("vehicleId"):
            vehicle_ids.append((plate, device["vehicleId"]))
    _report("Realtime feed (analytics/live)", live_seen, len(live))

    to_ms = int(time.time() * 1000)
    from_ms = to_ms - 3 * 24 * 3600 * 1000
    trip_seen: dict[str, list[tuple[str, Any]]] = defaultdict(list)
    scanned = 0
    for plate, vid in vehicle_ids[:10]:
        try:
            trips = fleetx_client.get_trips(token, vid, from_ms, to_ms)
        except Exception as exc:  # read-only probe: report and move on
            print(f"  trips for {plate}: {exc}")
            continue
        for trip in trips[:1]:
            scanned += 1
            flat = {}
            _flatten("", trip, flat)
            for key, value in flat.items():
                if PATTERN.search(key) and value not in (None, ""):
                    trip_seen[key].append((plate, value))
    _report("History Report (trips), last 3 days, up to 10 vehicles", trip_seen, scanned)


if __name__ == "__main__":
    main()
