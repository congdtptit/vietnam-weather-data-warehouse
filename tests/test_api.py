"""Unit tests for api/main.py FastAPI endpoints (offline, mocked fetcher/engine/DW)."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest
from fastapi import HTTPException

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from api import main as api_main  # noqa: E402


def _mock_bundle():
    origin = pd.Timestamp("2026-11-23 10:00", tz="UTC")
    codes = ["HAN", "HBI", "HPH", "LCA", "NBI", "PTO", "TNG", "TUQ"]
    at_origin = pd.DataFrame(
        {
            "location_code": codes,
            "origin_utc": [origin] * len(codes),
            "temperature_c": [23.5] * len(codes),
            "dew_point_c": [19.0] * len(codes),
            "humidity_percent": [86.0] * len(codes),
            "pressure_hpa": [1011.2] * len(codes),
            "cloud_cover_percent": [85.0] * len(codes),
            "wind_speed_ms": [3.2] * len(codes),
            "precipitation_mm": [0.2] * len(codes),
            "rain_past_24h_mm": [4.5] * len(codes),
            "pressure_change_6h_hpa": [-2.1] * len(codes),
            "north_mountain_rain_past_6h_mm": [1.8] * len(codes),
        }
    )
    rain24 = pd.DataFrame(
        {
            "location_code": codes,
            "origin_utc": [origin] * len(codes),
            "rain_next24h_probability": [0.78] * len(codes),
            "predicted_rain": [True] * len(codes),
            "predicted_rain_recall_mode": [True] * len(codes),
            "probability_threshold": [0.40] * len(codes),
            "recall_threshold": [0.46] * len(codes),
        }
    )
    hourly_rows = []
    for c in codes:
        for h in range(1, 25):
            hourly_rows.append(
                {
                    "location_code": c,
                    "origin_utc": origin,
                    "target_utc": origin + pd.Timedelta(hours=h),
                    "horizon_hours": h,
                    "temperature_c_pred": round(23.5 - 0.1 * h, 2),
                    "humidity_percent_pred": 82.0,
                    "rain_probability": round(float(np.clip(0.2 + 0.02 * h, 0, 1)), 4),
                    "precipitation_mm_pred": 0.4,
                }
            )
    history = pd.DataFrame(
        {
            "location_code": codes,
            "timestamp_utc": [origin] * len(codes),
            "temperature_c": [23.5] * len(codes),
            "weather_code": [61] * len(codes),
        }
    )
    nwp_future = pd.DataFrame(
        {
            "location_code": ["HAN"],
            "timestamp_utc": [origin + pd.Timedelta(hours=1)],
            "temperature_c": [23.2],
            "humidity_percent": [81.0],
            "precipitation_mm": [0.3],
        }
    )
    return {
        "data_mode": "realtime_open_meteo",
        "source_note": "mock",
        "origin_utc": origin,
        "history": history,
        "nwp_future": nwp_future,
        "at_origin": at_origin,
        "rain24": rain24,
        "hourly": pd.DataFrame(hourly_rows),
    }


def test_api_endpoints_return_expected_contracts(monkeypatch):
    bundle = _mock_bundle()
    monkeypatch.setattr(api_main, "_run_regional_inference", lambda force_refresh=False: bundle)
    monkeypatch.setattr(
        api_main.fetcher, "get_regional_snapshot", lambda force_refresh=False: bundle
    )
    monkeypatch.setattr(
        api_main,
        "get_climate_anomaly",
        lambda code, month, cur_t: {
            "location_code": code,
            "local_month": month,
            "current_temp_c": cur_t,
            "historical_month_mean_temp_c": 22.0,
            "temp_anomaly_c": 1.5,
            "monthly_climatology": [],
        },
    )
    monkeypatch.setattr(
        api_main,
        "get_model_comparison",
        lambda: {"registered_models": [{"model_name": "LightGBM_TimeSeries"}]},
    )

    assert api_main.health()["status"] == "ok"

    now_body = api_main.get_weather_now(location="HAN", lat=None, lon=None, refresh=False)
    assert now_body["location"]["location_code"] == "HAN"
    assert now_body["rain_next24h"]["probability"] == 0.78
    assert now_body["rain_next24h"]["alert"]["level"] == "high"
    assert len(now_body["rain_next24h"]["drivers_vi"]) >= 1

    hourly_body = api_main.get_hourly_forecast(location="HAN", lat=None, lon=None, refresh=False)
    assert len(hourly_body["horizons"]) == 24
    assert hourly_body["horizons"][0]["nwp_temperature_c"] == 23.2

    map_body = api_main.get_northern_map(refresh=False)
    assert len(map_body["points"]) == 8

    clim_body = api_main.climate_anomaly(location="HAN", refresh=False)
    assert clim_body["temp_anomaly_c"] == 1.5

    cmp_body = api_main.models_compare()
    assert cmp_body["registered_models"][0]["model_name"] == "LightGBM_TimeSeries"

    with pytest.raises(HTTPException) as exc:
        api_main.get_weather_now(location="XYZ", lat=None, lon=None, refresh=False)
    assert exc.value.status_code == 400
