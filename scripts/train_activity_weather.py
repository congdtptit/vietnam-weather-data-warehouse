"""Train Hanoi's 24-hour wind, gust and shortwave forecast extension."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
import requests
from lightgbm import LGBMRegressor

from api.config import CANONICAL_POINTS, ROOT_DIR

ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive"
OUTPUT = ROOT_DIR / "outputs" / "activity_weather"
ARCHIVE_NAME = "hanoi_era5_archive_2021_2025.json"
MODEL_NAME = "LightGBM_ActivityWeather"
VERSION = "v1"
TARGETS = {
    "wind_speed_ms": "wind_speed_10m",
    "wind_gusts_ms": "wind_gusts_10m",
    "shortwave_radiation_wm2": "shortwave_radiation",
}
INPUTS = {
    **TARGETS,
    "temperature_c": "temperature_2m",
    "humidity_percent": "relative_humidity_2m",
    "cloud_cover_percent": "cloud_cover",
    "pressure_hpa": "surface_pressure",
}
LAGS = (1, 3, 24)
HORIZONS = range(1, 25)


def feature_matrix(
    hourly: pd.DataFrame, origins: pd.DatetimeIndex, horizons: np.ndarray
) -> pd.DataFrame:
    """Only lagged weather and the known target calendar enter the model."""
    target = origins + pd.to_timedelta(horizons, unit="h")
    local_hour = (target.hour + 7) % 24
    season = 2 * np.pi * target.dayofyear / 365.25
    values = {
        "horizon_hours": horizons,
        "local_hour": local_hour,
        "season_sin": np.sin(season),
        "season_cos": np.cos(season),
    }
    for lag in LAGS:
        past = hourly.reindex(origins - pd.Timedelta(hours=lag))
        for name in INPUTS:
            values[f"{name}_lag_{lag}"] = past[name].to_numpy()
    return pd.DataFrame(values, dtype="float32")


def download_history(
    directory: Path, name: str = ARCHIVE_NAME, start: str = "2021-01-01", end: str = "2025-12-31"
) -> tuple[pd.DataFrame, Path]:
    point = CANONICAL_POINTS["HAN"]
    cache = directory / name
    if cache.exists():
        raw = json.loads(cache.read_text(encoding="utf-8"))
    else:
        response = requests.get(
            ARCHIVE_URL,
            params={
                "latitude": point["latitude"],
                "longitude": point["longitude"],
                "start_date": start,
                "end_date": end,
                "hourly": ",".join(INPUTS.values()),
                "models": "era5",
                "timezone": "UTC",
                "wind_speed_unit": "ms",
            },
            timeout=45,
        )
        response.raise_for_status()
        raw = response.json()
    hourly = parse_history(raw, start, end)
    if not cache.exists():
        cache.write_text(json.dumps(raw), encoding="utf-8")
    return hourly, cache


def parse_history(raw: dict, start: str = "2021-01-01", end: str = "2025-12-31") -> pd.DataFrame:
    hourly = pd.DataFrame(
        {name: raw["hourly"][field] for name, field in INPUTS.items()},
        index=pd.to_datetime(raw["hourly"]["time"], utc=True),
        dtype="float32",
    )
    expected = pd.date_range(
        start, pd.Timestamp(end) + pd.Timedelta(days=1), freq="h", tz="UTC", inclusive="left"
    )
    if not hourly.index.equals(expected) or hourly.isnull().any().any():
        raise ValueError("The Hanoi ERA5 archive must contain all required hourly values.")
    if any(raw["hourly_units"][TARGETS[name]] != "m/s" for name in list(TARGETS)[:2]):
        raise ValueError("The hourly wind speed and gusts must be in m/s.")
    if raw["hourly_units"][TARGETS["shortwave_radiation_wm2"]] != "W/m²":
        raise ValueError("The hourly shortwave radiation must be in W/m².")
    return hourly


def examples(hourly: pd.DataFrame, start: str, end: str, stride: int):
    begin = pd.Timestamp(start, tz="UTC")
    stop = pd.Timestamp(end, tz="UTC")
    origins = hourly.index[
        (hourly.index >= max(begin, hourly.index[24]))
        & (hourly.index + pd.Timedelta(hours=24) < stop)
        & (hourly.index.hour % stride == 0)
    ]
    expanded = origins.repeat(24)
    horizons = np.tile(np.array(HORIZONS), len(origins))
    targets = hourly.reindex(expanded + pd.to_timedelta(horizons, unit="h"))[list(TARGETS)]
    return feature_matrix(hourly, expanded, horizons), targets


def train(directory: Path, evaluate_2026: bool = False) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    hourly, source = download_history(directory)
    print(f"Loaded {len(hourly):,} hourly archive rows", flush=True)
    x_train, y_train = examples(hourly, "2021-01-01", "2024-01-01", 3)
    x_val, y_val = examples(hourly, "2024-01-01", "2025-01-01", 3)
    x_test, y_test = examples(hourly, "2025-01-01", "2026-01-01", 1)
    evaluations = [("validation", x_val, y_val, hourly), ("test", x_test, y_test, hourly)]
    extra_source = None
    if evaluate_2026:
        extra, extra_source = download_history(
            directory, "hanoi_era5_archive_2026_jan_nov.json", "2026-01-01", "2026-11-30"
        )
        combined = pd.concat([hourly.tail(24), extra])
        x_extra, y_extra = examples(combined, "2026-01-01", "2026-12-01", 1)
        evaluations.append(("holdout_2026", x_extra, y_extra, combined))
    training_hours = hourly.loc[hourly.index < "2024-01-01"].copy()
    local_training = training_hours.index + pd.Timedelta(hours=7)
    climatology = training_hours.groupby([local_training.month, local_training.hour]).mean()
    models = {}
    metrics = {}
    for name in TARGETS:
        model = LGBMRegressor(
            n_estimators=150,
            num_leaves=31,
            learning_rate=0.07,
            random_state=42,
            n_jobs=4,
            verbosity=-1,
        )
        model.fit(x_train, y_train[name])
        models[name] = model
        metrics[name] = {}
        for split, x, y, history in evaluations:
            error = np.maximum(model.predict(x), 0) - y[name].to_numpy()
            # At horizons 1..24, the target's preceding-day analogue is available at origin.
            baseline = history[name].reindex(y.index - pd.Timedelta(hours=24)).to_numpy()
            baseline_error = baseline - y[name].to_numpy()
            persistence = x[f"{name}_lag_1"].to_numpy() - y[name].to_numpy()
            local_targets = y.index + pd.Timedelta(hours=7)
            calendar = pd.MultiIndex.from_arrays([local_targets.month, local_targets.hour])
            seasonal = climatology[name].reindex(calendar).to_numpy() - y[name].to_numpy()
            centered = y[name].to_numpy() - y[name].mean()
            metrics[name][split] = {
                "mae": round(float(np.mean(np.abs(error))), 4),
                "rmse": round(float(np.sqrt(np.mean(error**2))), 4),
                "r2": round(float(1 - np.sum(error**2) / np.sum(centered**2)), 4),
                "daily_persistence_mae": round(float(np.mean(np.abs(baseline_error))), 4),
                "persistence_mae": round(float(np.mean(np.abs(persistence))), 4),
                "month_hour_mean_mae": round(float(np.mean(np.abs(seasonal))), 4),
                "mae_h1": round(float(np.mean(np.abs(error[x["horizon_hours"] == 1]))), 4),
                "mae_h24": round(float(np.mean(np.abs(error[x["horizon_hours"] == 24]))), 4),
            }
        print(name, metrics[name]["holdout_2026" if evaluate_2026 else "test"], flush=True)
    artifact = {"name": MODEL_NAME, "version": VERSION, "location_code": "HAN", "models": models}
    report = {
        "model": MODEL_NAME,
        "version": VERSION,
        "location_code": "HAN",
        "source": source.name,
        "archive_url": ARCHIVE_URL,
        "archive_model": "era5",
        "archive_rows": len(hourly),
        "rows": {"train": len(x_train), **{split: len(x) for split, x, _, _ in evaluations}},
        "train": "2021–2023 UTC",
        "validation": "2024 UTC",
        "test": "2025 UTC",
        "last_inputs_hours_before_origin": list(LAGS),
        "features": list(x_train.columns),
        "seed": 42,
        "metrics": metrics,
    }
    if extra_source is not None:
        report["holdout_2026"] = "2026-01-01 through 2026-11-30 UTC"
        report["holdout_archive"] = extra_source.name
    model_path = directory / "model.joblib"
    staging = directory / "model.joblib.tmp"
    joblib.dump(artifact, staging, compress=3)
    (directory / "report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    staging.replace(model_path)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=OUTPUT)
    parser.add_argument(
        "--holdout-2026", action="store_true", help="Also evaluate January to November 2026."
    )
    args = parser.parse_args()
    train(args.output, evaluate_2026=args.holdout_2026)
