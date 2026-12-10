"""api/main.py.

FastAPI backend serving real-time northern Vietnam weather forecasts (powered by Time-Series
LightGBM models), 24-hour multi-horizon curves, regional map snapshots, and 10-year PostgreSQL
Data Warehouse climate comparisons for the React Native mobile app.

Run locally:
  uvicorn api.main:app --host 0.0.0.0 --port 8000 --reload
"""

from __future__ import annotations

from typing import Any

import pandas as pd
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware

from api.config import CANONICAL_POINTS
from api.services.activity_weather import extend_hourly_forecast
from api.services.dw_analytics import get_climate_anomaly, get_model_comparison, list_dw_locations
from api.services.inference import (
    LOCAL_OFFSET,
    ForecastEngine,
    classify_rain_alert,
    explain_drivers,
)
from api.services.open_meteo_realtime import (
    RealtimeWeatherFetcher,
    nearest_canonical_location,
    weather_code_label,
)

app = FastAPI(
    title="Northern Vietnam Weather Time-Series & DW API",
    version="1.0.0",
    description=(
        "Serves near-real-time 24h multi-horizon time-series weather forecasts, RainNext24h "
        "probabilities, and 10-year PostgreSQL Data Warehouse climate analytics."
    ),
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["GET"],
    allow_headers=["*"],
)

fetcher = RealtimeWeatherFetcher()
engine = ForecastEngine()


def _resolve_location(
    location: str | None, lat: float | None, lon: float | None
) -> tuple[str, float | None]:
    if location:
        code = location.strip().upper()
        if code not in CANONICAL_POINTS:
            raise HTTPException(
                status_code=400,
                detail=f"Unknown location_code '{code}'. Valid: {sorted(CANONICAL_POINTS)}",
            )
        return code, None
    if lat is not None and lon is not None:
        return nearest_canonical_location(lat, lon)
    return "HAN", None


def _run_regional_inference(force_refresh: bool = False) -> dict[str, Any]:
    snap = fetcher.get_regional_snapshot(force_refresh=force_refresh)
    at_origin, rain24_df, hourly_df = engine.score_origin(snap["history"], snap["origin_utc"])
    return {
        **snap,
        "at_origin": at_origin,
        "rain24": rain24_df,
        "hourly": hourly_df,
    }


@app.get("/health")
def health() -> dict[str, Any]:
    return {"status": "ok", "service": "vietnam-weather-timeseries-api"}


@app.get("/api/v1/locations")
def get_locations() -> dict[str, Any]:
    try:
        locs = list_dw_locations()
    except Exception:
        locs = list(CANONICAL_POINTS.values())
    return {"locations": locs}


@app.get("/api/v1/weather/now")
def get_weather_now(
    location: str | None = Query(default=None, description="Canonical location code, e.g. HAN"),
    lat: float | None = Query(default=None, description="Optional GPS latitude"),
    lon: float | None = Query(default=None, description="Optional GPS longitude"),
    refresh: bool = Query(default=False, description="Bypass cache and fetch latest Open-Meteo"),
) -> dict[str, Any]:
    code, dist_km = _resolve_location(location, lat, lon)
    bundle = _run_regional_inference(force_refresh=refresh)

    feat_row = bundle["at_origin"][bundle["at_origin"]["location_code"] == code].iloc[0]
    rain_row = bundle["rain24"][bundle["rain24"]["location_code"] == code].iloc[0]
    hist_loc = bundle["history"][
        (bundle["history"]["location_code"] == code)
        & (bundle["history"]["timestamp_utc"] == bundle["origin_utc"])
    ]
    wcode = (
        int(hist_loc["weather_code"].iloc[0])
        if not hist_loc.empty and pd.notna(hist_loc["weather_code"].iloc[0])
        else None
    )

    prob = float(rain_row["rain_next24h_probability"])
    alert = classify_rain_alert(
        prob, float(rain_row["probability_threshold"]), float(rain_row["recall_threshold"])
    )
    origin_ts = pd.Timestamp(bundle["origin_utc"])
    origin_local = origin_ts + LOCAL_OFFSET

    hourly_series = engine.format_hourly_series(bundle["hourly"], bundle["nwp_future"], code)
    return {
        "location": {**CANONICAL_POINTS[code], "nearest_distance_km": dist_km},
        "data_mode": bundle["data_mode"],
        "source_note": bundle["source_note"],
        "origin_utc": origin_ts.isoformat(),
        "origin_local": origin_local.strftime("%Y-%m-%d %H:%M"),
        "current": {
            "temperature_c": round(float(feat_row["temperature_c"]), 1),
            "dew_point_c": round(float(feat_row["dew_point_c"]), 1),
            "humidity_percent": round(float(feat_row["humidity_percent"]), 0),
            "pressure_hpa": round(float(feat_row["pressure_hpa"]), 1),
            "cloud_cover_percent": round(float(feat_row["cloud_cover_percent"]), 0),
            "wind_speed_ms": round(float(feat_row["wind_speed_ms"]), 1),
            "precipitation_last_1h_mm": round(float(feat_row["precipitation_mm"]), 2),
            "rain_past_24h_mm": round(float(feat_row["rain_past_24h_mm"]), 1),
            "weather_code": wcode,
            "condition_vi": weather_code_label(wcode),
        },
        "rain_next24h": {
            "model_name": "LightGBM_TimeSeries",
            "model_version": "v1",
            "probability": prob,
            "probability_percent": round(prob * 100.0, 1),
            "predicted_rain": bool(rain_row["predicted_rain"]),
            "predicted_rain_recall_mode": bool(rain_row["predicted_rain_recall_mode"]),
            "threshold_f1": float(rain_row["probability_threshold"]),
            "threshold_recall": float(rain_row["recall_threshold"]),
            "alert": alert,
            "drivers_vi": explain_drivers(feat_row),
        },
        "next_24h_summary": {
            "temp_min_c": min(p["temperature_c"] for p in hourly_series),
            "temp_max_c": max(p["temperature_c"] for p in hourly_series),
            "peak_rain_prob_percent": round(
                max(p["rain_probability"] for p in hourly_series) * 100.0, 1
            ),
            "total_predicted_rain_mm": round(sum(p["precipitation_mm"] for p in hourly_series), 1),
        },
    }


@app.get("/api/v1/forecast/hourly")
def get_hourly_forecast(
    location: str | None = Query(default=None),
    lat: float | None = Query(default=None),
    lon: float | None = Query(default=None),
    refresh: bool = Query(default=False),
) -> dict[str, Any]:
    code, dist_km = _resolve_location(location, lat, lon)
    bundle = _run_regional_inference(force_refresh=refresh)
    series = engine.format_hourly_series(bundle["hourly"], bundle["nwp_future"], code)
    origin_ts = pd.Timestamp(bundle["origin_utc"])
    activity_model = extend_hourly_forecast(
        series, bundle["history"], origin_ts, code, bundle["data_mode"]
    )
    return {
        "location": {**CANONICAL_POINTS[code], "nearest_distance_km": dist_km},
        "model_name": "LightGBM_Hourly_24h",
        "model_version": "v1",
        "data_mode": bundle["data_mode"],
        "origin_utc": origin_ts.isoformat(),
        "origin_local": (origin_ts + LOCAL_OFFSET).strftime("%Y-%m-%d %H:%M"),
        "horizons": series,
        "activity_weather_model": activity_model,
    }


@app.get("/api/v1/map/northern")
def get_northern_map(refresh: bool = Query(default=False)) -> dict[str, Any]:
    bundle = _run_regional_inference(force_refresh=refresh)
    origin_ts = pd.Timestamp(bundle["origin_utc"])
    points: list[dict[str, Any]] = []
    for code in sorted(CANONICAL_POINTS):
        feat_row = bundle["at_origin"][bundle["at_origin"]["location_code"] == code].iloc[0]
        rain_row = bundle["rain24"][bundle["rain24"]["location_code"] == code].iloc[0]
        prob = float(rain_row["rain_next24h_probability"])
        alert = classify_rain_alert(
            prob, float(rain_row["probability_threshold"]), float(rain_row["recall_threshold"])
        )
        points.append(
            {
                **CANONICAL_POINTS[code],
                "temperature_c": round(float(feat_row["temperature_c"]), 1),
                "humidity_percent": round(float(feat_row["humidity_percent"]), 0),
                "rain_past_24h_mm": round(float(feat_row["rain_past_24h_mm"]), 1),
                "rain_next24h_probability": prob,
                "rain_next24h_percent": round(prob * 100.0, 1),
                "alert_level": alert["level"],
                "alert_label_vi": alert["label_vi"],
            }
        )
    return {
        "data_mode": bundle["data_mode"],
        "origin_utc": origin_ts.isoformat(),
        "origin_local": (origin_ts + LOCAL_OFFSET).strftime("%Y-%m-%d %H:%M"),
        "points": points,
    }


@app.get("/api/v1/climate/anomaly")
def climate_anomaly(
    location: str = Query(default="HAN"),
    refresh: bool = Query(default=False),
) -> dict[str, Any]:
    code, _ = _resolve_location(location, None, None)
    snap = fetcher.get_regional_snapshot(force_refresh=refresh)
    origin_ts = pd.Timestamp(snap["origin_utc"])
    local_month = int((origin_ts + LOCAL_OFFSET).month)
    cur_rows = snap["history"][
        (snap["history"]["location_code"] == code)
        & (snap["history"]["timestamp_utc"] == snap["origin_utc"])
    ]
    current_temp = (
        round(float(cur_rows["temperature_c"].iloc[0]), 1) if not cur_rows.empty else None
    )
    return get_climate_anomaly(code, local_month, current_temp)


@app.get("/api/v1/models/compare")
def models_compare() -> dict[str, Any]:
    return get_model_comparison()
