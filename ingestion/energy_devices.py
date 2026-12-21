"""Vehicles whose kWh comes from a different Fleetx device than the one in
dim_vehicle.fleetx_id.

Some vehicles have several Fleetx devices. The one in dim_vehicle (often the
OBD unit) gives distance and odometer but sends no energy reading, while the
vehicle's `_API` device does (checked against Fleetx trips, 24 Nov - 1 Dec
2026: the dim_vehicle device had 0 kWh, the `_API` device 1.2-1.8 km/kWh
for the Juleh buses and 0.45 for RJ09GF3015). For these vehicles only
energy_daily is built from the `_API` device's trips; utilization rows keep
using dim_vehicle.fleetx_id.
"""

from __future__ import annotations

ENERGY_DEVICE_OVERRIDES: dict[str, int] = {
    "DL1PE0425": 3095414,   # DL1PE0425_API
    "DL1PE0508": 3095419,   # DL1PE0508_API
    "DL1PE0516": 3095417,   # DL1PE0516_API
    "DL1PE0573": 3095423,   # DL1PE0573_API
    "DL1PE0575": 3095424,   # DL1PE0575_API
    "DL1PE0598": 3095418,   # DL1PE0598_API
    "RJ09GF3015": 3018627,  # RJ09GF3015_API
}


def energy_device(plate: str) -> int | None:
    return ENERGY_DEVICE_OVERRIDES.get(plate)
