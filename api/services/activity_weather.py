"""Attach the optional Hanoi wind, gust and shortwave predictions."""

from __future__ import annotations

import json
from functools import lru_cache
from typing import Any

import joblib
import numpy as np
import pandas as pd

from scripts.train_activity_weather import (
    ARCHIVE_NAME,
    INPUTS,
    OUTPUT,
    TARGETS,
    feature_matrix,
    parse_history,
)


@lru_cache(maxsize=1)
def load_model() -> dict[str, Any]:
    return joblib.load(OUTPUT / "model.joblib")


@lru_cache(maxsize=1)
def load_archive() -> pd.DataFrame:
    return parse_history(json.loads((OUTPUT / ARCHIVE_NAME).read_text(encoding="utf-8")))


def extend_hourly_forecast(
    points: list[dict[str, Any]],
    history: pd.DataFrame,
    origin: pd.Timestamp,
    code: str,
    data_mode: str,
) -> dict[str, str] | None:
    if (
        code != "HAN"
        or not points
        or not (OUTPUT / "model.joblib").is_file()
    ):
        return None
    if data_mode == "realtime_open_meteo" and set(INPUTS).issubset(history.columns):
        hourly = history.loc[history["location_code"].eq(code)].set_index("timestamp_utc")
        input_source = "open_meteo_forecast_history"
    elif data_mode == "dw_offline_fallback" and (OUTPUT / ARCHIVE_NAME).is_file():
        hourly = load_archive()
        input_source = "open_meteo_era5_archive"
    else:
        return None
    if hourly.empty:
        return None
    horizons = np.array([point["horizon_hours"] for point in points])
    features = feature_matrix(hourly, pd.DatetimeIndex([origin] * len(points)), horizons)
    if features.isna().any().any():
        return None
    artifact = load_model()
    for name in TARGETS:
        values = np.maximum(artifact["models"][name].predict(features), 0)
        for point, value in zip(points, values, strict=True):
            point[name] = round(float(value), 2)
    return {"name": artifact["name"], "version": artifact["version"], "input_source": input_source}
