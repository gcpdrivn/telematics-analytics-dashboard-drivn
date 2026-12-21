"""FastAPI app: `uv run uvicorn backend.main:app --reload`"""

from __future__ import annotations

import asyncio
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from backend import data_loader
from backend.routers import crosstab, customers, kpi, meta, trajectories, uptime, vehicles


def _warm_on_start() -> bool:
    """On Cloud Run (K_SERVICE is set) by default; locally only when asked,
    so `uvicorn --reload` restarts stay instant."""
    flag = os.environ.get("BACKEND_WARM_ON_START", "").strip()
    if flag in ("0", "1"):
        return flag == "1"
    return bool(os.environ.get("K_SERVICE"))


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # uvicorn opens the port only after this finishes, and Cloud Run's
    # startup probe waits for the port -- so a new instance gets no traffic
    # until its caches are loaded. warm_caches never raises.
    if _warm_on_start():
        await asyncio.to_thread(_warm_all)
    yield


def _warm_all() -> None:
    data_loader.warm_caches()
    try:
        uptime.uptime(start_date=None, end_date=None, customer=None)
    except Exception:
        data_loader.logger.warning("Uptime warm-up failed; it will load on first request", exc_info=True)


app = FastAPI(title="Drivn Telematics API", lifespan=lifespan)

_dev_origins = os.environ.get(
    "BACKEND_CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173"
).split(",")

app.add_middleware(
    CORSMiddleware,
    allow_origins=_dev_origins,
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)

app.include_router(kpi.router, prefix="/api")
app.include_router(customers.router, prefix="/api")
app.include_router(crosstab.router, prefix="/api")
app.include_router(vehicles.router, prefix="/api")
app.include_router(trajectories.router, prefix="/api")
app.include_router(meta.router, prefix="/api")
app.include_router(uptime.router, prefix="/api")

# LOCAL-ONLY: Insights tab (fleet view). Cloud Run sets K_SERVICE, so the
# deployed backend skips this unless INSIGHTS_ENABLED=1 is set there on
# purpose; a local `uvicorn` run (no K_SERVICE) serves it automatically.
if os.environ.get("INSIGHTS_ENABLED", "").strip() == "1" or not os.environ.get("K_SERVICE"):
    from backend.routers import insights as insights_router

    app.include_router(insights_router.router, prefix="/api")


@app.get("/api/health")
def health():
    settings = data_loader.get_settings()
    return {
        "status": "ok",
        "utilization_source": data_loader.UTILIZATION_SOURCE,
        "distance_source": data_loader.DISTANCE_SOURCE,
        # Which table versions this backend reads (e.g. *_v2), set by
        # BQ_UTILIZATION_API_TABLE / BQ_ODOMETER_RESOLVED_TABLE.
        "utilization_api_table": settings.bq_utilization_api_table,
        "odometer_resolved_table": settings.bq_odometer_resolved_table,
    }


@app.post("/api/admin/refresh-cache")
def refresh_cache():
    """Manually invalidate the in-process BigQuery table cache -- call this
    (or wait for the TTL) after running the ingestion pipeline to pick up
    new data immediately."""
    data_loader.refresh()
    return {"status": "cache invalidated"}
