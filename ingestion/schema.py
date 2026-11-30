"""BigQuery table schemas for the ingestion pipeline."""

from __future__ import annotations

from google.cloud import bigquery

# One row per (base_license_plate, report_date), mirroring the cleaned
# utilization dataframe produced by transform.clean_utilization().
UTILIZATION_SCHEMA = [
    bigquery.SchemaField("license_plate_raw", "STRING", mode="NULLABLE",
                          description="Raw device identifier as reported by telematics, e.g. 'AP39WN7281_CAM'."),
    bigquery.SchemaField("base_license_plate", "STRING", mode="REQUIRED",
                          description="Cleaned registration plate with device/hardware suffixes stripped. Join key."),
    bigquery.SchemaField("distance_km", "FLOAT64", mode="NULLABLE"),
    bigquery.SchemaField("vehicle_name", "STRING", mode="NULLABLE"),
    bigquery.SchemaField("running_time_hours", "FLOAT64", mode="NULLABLE"),
    bigquery.SchemaField("group_name", "STRING", mode="NULLABLE"),
    bigquery.SchemaField("gps_disconnection_count", "INT64", mode="NULLABLE"),
    bigquery.SchemaField("vehicle_type", "STRING", mode="NULLABLE"),
    bigquery.SchemaField("vehicle_maker", "STRING", mode="NULLABLE"),
    bigquery.SchemaField("vehicle_model", "STRING", mode="NULLABLE"),
    bigquery.SchemaField("avg_daily_operating_hours", "FLOAT64", mode="NULLABLE"),
    bigquery.SchemaField("stoppages_count", "INT64", mode="NULLABLE"),
    bigquery.SchemaField("max_speed", "FLOAT64", mode="NULLABLE"),
    bigquery.SchemaField("start_location", "STRING", mode="NULLABLE"),
    bigquery.SchemaField("end_location", "STRING", mode="NULLABLE"),
    bigquery.SchemaField("average_speed", "FLOAT64", mode="NULLABLE"),
    bigquery.SchemaField("start_date", "TIMESTAMP", mode="NULLABLE"),
    bigquery.SchemaField("end_date", "TIMESTAMP", mode="NULLABLE"),
    bigquery.SchemaField("closing_odometer", "FLOAT64", mode="NULLABLE"),
    bigquery.SchemaField("opening_odometer", "FLOAT64", mode="NULLABLE"),
    bigquery.SchemaField("report_date", "DATE", mode="REQUIRED",
                          description="Calendar date of telemetry aggregation window. Partitioning key."),
    bigquery.SchemaField("source_file_name", "STRING", mode="REQUIRED",
                          description="Basename of the originating Excel report, for lineage."),
    bigquery.SchemaField("source_file_hash", "STRING", mode="REQUIRED",
                          description="SHA-256 of the raw file bytes. Used for ingestion dedup."),
    bigquery.SchemaField("ingested_at", "TIMESTAMP", mode="REQUIRED"),
]

# Control table recording which source files have already been loaded, so
# re-running the pipeline over the same folder never re-inserts a file's rows.
INGESTION_LOG_SCHEMA = [
    bigquery.SchemaField("file_hash", "STRING", mode="REQUIRED",
                          description="SHA-256 of the raw file bytes. Primary dedup key."),
    bigquery.SchemaField("file_name", "STRING", mode="REQUIRED"),
    bigquery.SchemaField("report_type", "STRING", mode="REQUIRED",
                          description="e.g. 'utilization', 'alarm'."),
    bigquery.SchemaField("row_count", "INT64", mode="REQUIRED"),
    bigquery.SchemaField("ingested_at", "TIMESTAMP", mode="REQUIRED"),
]

# One row per vehicle. Small reference table, replaced wholesale
# (WRITE_TRUNCATE) on every ingest run rather than appended/deduped -- there's
# no meaningful history to keep for a benchmark table like this.
MILEAGE_SOC_SCHEMA = [
    bigquery.SchemaField("vehicle_short_no", "INT64", mode="NULLABLE"),
    bigquery.SchemaField("license_plate", "STRING", mode="REQUIRED",
                          description="Join key to dim_vehicle.base_license_plate."),
    bigquery.SchemaField("mileage_km_per_soc", "FLOAT64", mode="NULLABLE",
                          description="Km delivered per 1% SoC consumption. Readings >= 10.0 are NULLed as sensor error, matching generate_presentation_report.py Step 5."),
    bigquery.SchemaField("status", "STRING", mode="NULLABLE",
                          description="Human audit trail from the source workbook. Lineage only, never used for filtering."),
    bigquery.SchemaField("raw_note", "STRING", mode="NULLABLE",
                          description="Human audit trail from the source workbook. Lineage only, never used for filtering."),
    bigquery.SchemaField("ingested_at", "TIMESTAMP", mode="REQUIRED"),
]

# Static reference data, seeded once from the same customer/OEM/route facts
# hardcoded in generate_presentation_report.py. WRITE_TRUNCATE, safe to re-run.
DIM_CUSTOMER_SCHEMA = [
    bigquery.SchemaField("customer_name", "STRING", mode="REQUIRED"),
    bigquery.SchemaField("oem", "STRING", mode="NULLABLE"),
    bigquery.SchemaField("routes_description", "STRING", mode="NULLABLE"),
]

# One row per plate -> customer, synced by ingestion/seed_dimensions.py from
# the Fleetx vehicle export: customer_name comes from the vehicle's Fleetx
# customer tag (see dimension_sync.CUSTOMER_TAGS). Rows are never deleted --
# a vehicle that drops out of the export is marked is_active = FALSE so its
# history stays attributable on the dashboard.
#
# oem/vehicle_type/vehicle_model/device_installation_date prefer the
# hand-maintained dim_vehicle_master.xlsx, then whatever is already in this
# table, and only then derived values -- a sync never overwrites a filled-in
# value with a blank or a guess.
DIM_VEHICLE_SCHEMA = [
    bigquery.SchemaField("base_license_plate", "STRING", mode="REQUIRED"),
    bigquery.SchemaField("customer_name", "STRING", mode="REQUIRED"),
    bigquery.SchemaField("oem", "STRING", mode="NULLABLE",
                          description="Vehicle manufacturer/OEM for this specific vehicle -- may differ from dim_customer.oem when a customer's fleet mixes OEMs."),
    bigquery.SchemaField("vehicle_type", "STRING", mode="NULLABLE",
                          description="'Bus' or 'Truck', clubbed the same way backend/metrics.py's clubbed_vehicle_type() does (Heavy Puller -> Truck)."),
    bigquery.SchemaField("vehicle_model", "STRING", mode="NULLABLE"),
    bigquery.SchemaField("device_installation_date", "DATE", mode="NULLABLE",
                          description="Date the telematics device was physically installed in this vehicle. Manually maintained -- not derivable from telemetry."),
    bigquery.SchemaField("fleetx_id", "INT64", mode="NULLABLE",
                          description="Fleetx vehicleId for this plate's primary (non-DashCam) device, used to call the Fleetx API. Sourced from Vehicle_Update_uploader.xlsx via fleetx_vehicle_map.py -- NULL where the mapping is missing or ambiguous."),
    bigquery.SchemaField("starting_odometer", "FLOAT64", mode="NULLABLE",
                          description="Vehicle's first-ever valid Opening/Closing Odometer reading from utilization_daily_api -- pre-existing mileage from before this fleet's telemetry began. NULL if no valid reading was ever recorded (garbage/sentinel on every row). Recomputed on every seed_dimensions run, but never replaced by NULL."),
    bigquery.SchemaField("is_active", "BOOL", mode="NULLABLE",
                          description="FALSE once the vehicle is no longer in the Fleetx vehicle export. Inactive vehicles keep their row (and history) but are no longer pulled by the API pipeline. NULL (rows from before this column existed) means active."),
    bigquery.SchemaField("first_seen_at", "TIMESTAMP", mode="NULLABLE",
                          description="When seed_dimensions first added this vehicle (or first ran with this column, for older rows)."),
    bigquery.SchemaField("deactivated_at", "TIMESTAMP", mode="NULLABLE",
                          description="When the vehicle was marked inactive; NULL while active."),
    bigquery.SchemaField("monthly_available_km", "FLOAT64", mode="NULLABLE",
                          description="Contracted km per vehicle per month before excess km is charged -- the customer's 'Monthly Available KM' from 'Excess KM & Battery Replacement.xlsx', uniform across that customer's vehicles. NULL when the customer isn't billed for excess km (see ingestion/excess_km.py)."),
    bigquery.SchemaField("excess_km_rate", "FLOAT64", mode="NULLABLE",
                          description="INR charged per km driven beyond monthly_available_km in a month -- the customer's 'Excess KM Rate (INR/KM)' from the same sheet. NULL alongside monthly_available_km."),
]

# Derived/backfilled odometer-based daily distance -- one row per
# (base_license_plate, report_date), built by ingestion/odometer_resolver.py
# from utilization_daily_api. Never a source of raw telemetry; fully
# recomputable at any time, which is why every backfilled value records the
# method that produced it rather than being indistinguishable from a real
# reading.
ODOMETER_RESOLVED_SCHEMA = [
    bigquery.SchemaField("base_license_plate", "STRING", mode="REQUIRED"),
    bigquery.SchemaField("report_date", "DATE", mode="REQUIRED"),
    bigquery.SchemaField("opening_odometer_raw", "FLOAT64", mode="NULLABLE",
                          description="As ingested, before any sentinel/garbage nulling."),
    bigquery.SchemaField("closing_odometer_raw", "FLOAT64", mode="NULLABLE",
                          description="As ingested, before any sentinel/garbage nulling."),
    bigquery.SchemaField("opening_odometer_clean", "FLOAT64", mode="NULLABLE",
                          description="Post-backfill value. NULL only when fill_method is UNRESOLVED, or DISTANCE_FALLBACK with no odometer anchor on either side."),
    bigquery.SchemaField("closing_odometer_clean", "FLOAT64", mode="NULLABLE",
                          description="Post-backfill value. NULL only when fill_method is UNRESOLVED, or DISTANCE_FALLBACK with no odometer anchor on either side."),
    bigquery.SchemaField("distance_by_odometer", "FLOAT64", mode="NULLABLE",
                          description="closing_odometer_clean - opening_odometer_clean, or the Distance fallback value when there's no clean odometer pair at all. NULL only for UNRESOLVED days."),
    bigquery.SchemaField("distance_reported", "FLOAT64", mode="NULLABLE",
                          description="The Distance field from the source utilization table for this vehicle-day, kept alongside for comparison -- not itself backfilled here."),
    bigquery.SchemaField("boundary_gap_distance", "FLOAT64", mode="NULLABLE",
                          description="Distance implied between this day's Opening Odometer and the immediately preceding row's Closing Odometer for this vehicle (a reporting-window artifact or a multi-day silent gap, not a device fault). Only set when both rows are RAW_VALID and the gap averages under 1,500 km per calendar day between the two rows' dates; NULL otherwise (including this vehicle's very first row)."),
    bigquery.SchemaField("fill_method", "STRING", mode="REQUIRED",
                          description="RAW_VALID | INTERPOLATED | DISTANCE_FALLBACK | MANUAL_OVERRIDE | UNRESOLVED. See ingestion/odometer_resolver.py."),
    bigquery.SchemaField("anomaly_flags", "STRING", mode="REPEATED",
                          description="Any of: overflow_sentinel, missing_reading (blank, sentinel, negative or over 1,500,000 km), non_monotonic, physically_implausible (Closing - Opening of 1,500 km or more in the day), frozen_odometer (one of a run of days repeating the same Opening that ends in a catch-up jump; the run is interpolated). Empty for a clean RAW_VALID day."),
    bigquery.SchemaField("confidence", "STRING", mode="REQUIRED",
                          description="High | Medium | Low | Unresolved -- derived from fill_method, see odometer_resolver.py for the exact mapping."),
    bigquery.SchemaField("notes", "STRING", mode="NULLABLE",
                          description="Free-text explanation of how a non-RAW_VALID value was derived, e.g. which anchors were used."),
    bigquery.SchemaField("source_table", "STRING", mode="REQUIRED",
                          description="Which utilization table this run read from, e.g. 'utilization_daily_api'."),
    bigquery.SchemaField("resolver_version", "STRING", mode="REQUIRED",
                          description="Identifies which version of the resolution logic produced this row, so a future change in the algorithm is distinguishable from a data change."),
    bigquery.SchemaField("resolved_at", "TIMESTAMP", mode="REQUIRED"),
]

# One row per vehicle: its latest battery SoH and live odometer, upserted
# every morning by ingestion/soh_snapshot.py from Fleetx's Realtime API. A
# vehicle missing from a ping, or a field a ping didn't report (or reported
# as a known fault), keeps its last good value -- never blanked, never
# deleted -- so the *_reported_at columns say how fresh each value is.
SOH_LATEST_SCHEMA = [
    bigquery.SchemaField("base_license_plate", "STRING", mode="REQUIRED"),
    bigquery.SchemaField("fleetx_device", "STRING", mode="NULLABLE",
                          description="Fleetx vehicleNumber of the device the values were read from, e.g. 'DL1PD8509OBD' or 'DL01PD9317_API'."),
    bigquery.SchemaField("fleetx_vehicle_id", "INT64", mode="NULLABLE"),
    bigquery.SchemaField("soh_pct", "FLOAT64", mode="NULLABLE",
                          description="Battery state of health, %. NULL until a device first reports one."),
    bigquery.SchemaField("soh_field", "STRING", mode="NULLABLE",
                          description="Which otherAttributes alias the SoH came from: evSOH | batterySoh | evExtra.soh_percentage | soh. The generic 'soh' (TPAPI truck devices) reads a flat 100.0 on every device -- a default, not a measurement."),
    bigquery.SchemaField("soh_reported_at", "TIMESTAMP", mode="NULLABLE",
                          description="Device's lastUpdatedAt when soh_pct was taken."),
    bigquery.SchemaField("odometer_km", "FLOAT64", mode="NULLABLE",
                          description="Last accepted live totalOdometer. A reading that is a known fault (overflow sentinel, garbage magnitude) or more than 1% below the stored value is rejected and this keeps its previous value."),
    bigquery.SchemaField("odometer_reported_at", "TIMESTAMP", mode="NULLABLE",
                          description="Device's lastUpdatedAt when odometer_km was taken."),
    bigquery.SchemaField("odometer_raw_km", "FLOAT64", mode="NULLABLE",
                          description="Latest live totalOdometer exactly as reported, including rejected readings."),
    bigquery.SchemaField("odometer_flag", "STRING", mode="NULLABLE",
                          description="Why the latest raw reading was rejected, if it was; NULL when it was accepted."),
    bigquery.SchemaField("first_seen_at", "TIMESTAMP", mode="REQUIRED",
                          description="When a ping first found this vehicle."),
    bigquery.SchemaField("last_pinged_at", "TIMESTAMP", mode="REQUIRED",
                          description="When a ping last found this vehicle in the live feed."),
]

# One row per vehicle per day: km and battery energy from Fleetx's trips
# API, written by the same daily `ingest-utilization-api` run (no extra
# Fleetx calls). km/kWh = km / kwh over days with energy -- the same way
# Fleetx's own mileageEVKwh is calculated.
ENERGY_DAILY_SCHEMA = [
    bigquery.SchemaField("base_license_plate", "STRING", mode="REQUIRED"),
    bigquery.SchemaField("report_date", "DATE", mode="REQUIRED",
                          description="IST day; a trip counts on its end date, as in utilization_daily_api_v2."),
    bigquery.SchemaField("fleetx_vehicle_id", "INT64", mode="NULLABLE"),
    bigquery.SchemaField("km", "FLOAT64", mode="NULLABLE",
                          description="Sum of trip km (tOdo) that day."),
    bigquery.SchemaField("km_with_energy", "FLOAT64", mode="NULLABLE",
                          description="Km of the trips that carried an energy reading."),
    bigquery.SchemaField("kwh", "FLOAT64", mode="NULLABLE",
                          description="Battery energy used, kWh: sum of trip km / trip mileageEVKwh."),
    bigquery.SchemaField("source", "STRING", mode="NULLABLE",
                          description="daily_trips (the daily job or a trips backfill) | fleetx_daily_graph (one-time seed from Fleetx's History chart, 07 Apr - 16 Nov 2026)."),
    bigquery.SchemaField("ingested_at", "TIMESTAMP", mode="REQUIRED"),
]
