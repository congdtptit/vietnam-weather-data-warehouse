#!/usr/bin/env python3
"""scripts/build_timeseries_features.py.

Build the enriched time-series feature dataset (v3) in Gold ML for RainNext24h and
multi-horizon hourly forecasting models.

Compared with CART features v2 (22 features), v3 adds:
- Wind vector components (wind_u_ms, wind_v_ms) derived from wind_speed_ms and wind_direction_deg.
- Deeper multi-scale lags (1h, 3h, 6h, 12h, 24h, 48h, 72h) and trailing aggregations.
- Multi-scale tendencies and pressure acceleration (3h/6h/12h/24h/48h pressure changes).
- Rain persistence diagnostics (rain_hours_past_24h, rain_hours_past_72h, hours_since_last_rain).
- Cyclical Vietnam local time features (hour_sin/cos, doy_sin/cos).
- Cross-location northern Vietnam spatio-temporal features computed strictly at <= t
  (regional mean/max rain, count of locations currently raining, northern mountain rain/cooling,
  and local pressure anomaly relative to the regional mean).

Leakage rule (docs/rain-label.md):
- Every feature at origin t uses ONLY values stamped at or before t, computed on a gap-checked
  hourly UTC grid.
- Any lag or trailing window touching a missing hour stays NaN.
- Cross-location features aggregate only over locations at timestamps <= t.

Disclosure (docs/rain-label.md):
- Including wind direction was motivated by prior CART v1 test-2025 error analysis (ID 30), so
  models trained on v3 must disclose that test 2025 is not a fully blind test unless evaluated on
  an additional holdout period (e.g. 2026).

Outputs (bucket gold):
  ml_features/ts_rain_train_2016_2023_<version>.parquet
  ml_features/ts_rain_val_2024_<version>.parquet
  ml_features/ts_rain_test_2025_<version>.parquet
  ml_features/ts_rain_features_<version>.json
"""

from __future__ import annotations

import argparse
import io
import json
import sys
from datetime import datetime, timezone
from typing import Any

import numpy as np
import pandas as pd
from build_rain_features import (
    CATEGORICAL_FEATURES,
    ID_COLUMNS,
    LOCAL_OFFSET,
    SPLIT_FILE_TAGS,
    TARGET_COLUMNS,
    read_labels,
)
from export_rain_labels import DATASET_VERSION as LABEL_DATASET_VERSION
from export_rain_labels import (
    already_published,
    labels_keys,
    read_open_meteo_silver,
    refuse_overwrite,
)
from load_gold_observations import BUCKET_GOLD, get_minio_client
from minio import Minio
from rain_labels import LABEL_VERSION, SPLITS, round_rain

FEATURE_VERSION = "v3"
FEATURE_SOURCE = "Open-Meteo"
NORTH_MOUNTAIN_LOCATIONS = ("LCA", "TUQ", "TNG")
MAX_LOOKBACK_HOURS = 72

SILVER_COLUMNS_V3 = [
    "location_code",
    "timestamp_utc",
    "temperature_c",
    "dew_point_c",
    "humidity_percent",
    "pressure_hpa",
    "cloud_cover_percent",
    "wind_speed_ms",
    "wind_direction_deg",
    "precipitation_mm",
]

# Ordered feature list with units. Both offline training and real-time inference must use this order.
FEATURES_V3: dict[str, str] = {
    # State at origin t
    "temperature_c": "degC",
    "dew_point_c": "degC",
    "dew_point_depression_c": "degC",
    "humidity_percent": "%",
    "pressure_hpa": "hPa (surface)",
    "cloud_cover_percent": "%",
    "wind_speed_ms": "m/s",
    "wind_u_ms": "m/s (zonal, eastward positive)",
    "wind_v_ms": "m/s (meridional, northward positive)",
    "precipitation_mm": "mm (hour ending at t)",
    # Multi-scale lags
    "temperature_c_lag24h": "degC",
    "dew_point_depression_c_lag6h": "degC",
    "dew_point_depression_c_lag24h": "degC",
    "humidity_percent_lag3h": "%",
    "humidity_percent_lag6h": "%",
    "humidity_percent_lag12h": "%",
    "humidity_percent_lag24h": "%",
    "cloud_cover_percent_lag3h": "%",
    "cloud_cover_percent_lag6h": "%",
    "cloud_cover_percent_lag24h": "%",
    # Trailing rainfall windows and persistence diagnostics
    "rain_past_3h_mm": "mm",
    "rain_past_6h_mm": "mm",
    "rain_past_12h_mm": "mm",
    "rain_past_24h_mm": "mm",
    "rain_past_48h_mm": "mm",
    "rain_past_72h_mm": "mm",
    "rain_hours_past_24h": "hours with precipitation > 0 mm",
    "rain_hours_past_72h": "hours with precipitation > 0 mm",
    "hours_since_last_rain": "hours since precipitation > 0 mm (capped at 72)",
    # Trailing state statistics
    "humidity_mean_6h_percent": "%",
    "humidity_mean_24h_percent": "%",
    "humidity_std_24h_percent": "%",
    "cloud_cover_mean_6h_percent": "%",
    "cloud_cover_mean_24h_percent": "%",
    "temp_mean_24h_c": "degC",
    "temp_range_24h_c": "degC (max - min over 24h)",
    "wind_speed_mean_6h_ms": "m/s",
    "wind_u_mean_6h_ms": "m/s",
    "wind_v_mean_6h_ms": "m/s",
    # Tendencies and acceleration
    "pressure_change_3h_hpa": "hPa",
    "pressure_change_6h_hpa": "hPa",
    "pressure_change_12h_hpa": "hPa",
    "pressure_change_24h_hpa": "hPa",
    "pressure_change_48h_hpa": "hPa",
    "pressure_accel_6h_hpa": "hPa (3h change minus prior 3h change)",
    "humidity_change_3h_percent": "%",
    "humidity_change_6h_percent": "%",
    "humidity_change_24h_percent": "%",
    "dew_point_depression_change_6h_c": "degC",
    "temp_change_24h_c": "degC",
    # Regional northern Vietnam spatio-temporal context (strictly at <= t)
    "region_rain_past_6h_mean_mm": "mm",
    "region_rain_past_6h_max_mm": "mm",
    "region_rain_past_24h_mean_mm": "mm",
    "region_locations_raining_now": "count of locations with rain > 0 mm at t",
    "region_pressure_change_6h_mean_hpa": "hPa",
    "region_humidity_mean_percent": "%",
    "region_cloud_mean_percent": "%",
    "pressure_vs_region_hpa": "hPa (local pressure minus regional mean at t)",
    "north_mountain_rain_past_6h_mm": "mm (mean of LCA/TUQ/TNG)",
    "north_mountain_temp_change_24h_c": "degC (mean of LCA/TUQ/TNG)",
    # Calendar (Vietnam local time UTC+7)
    "hour_local": "hour 0-23",
    "month_local": "month 1-12",
    "hour_sin": "sin(2*pi*hour_local/24)",
    "hour_cos": "cos(2*pi*hour_local/24)",
    "doy_sin": "sin(2*pi*day_of_year/365.25)",
    "doy_cos": "cos(2*pi*day_of_year/365.25)",
}


def ts_features_keys(version: str = FEATURE_VERSION) -> tuple[dict[str, str], str]:
    split_keys = {
        split: f"ml_features/ts_rain_{tag}_{version}.parquet"
        for split, tag in SPLIT_FILE_TAGS.items()
    }
    return split_keys, f"ml_features/ts_rain_features_{version}.json"


def _hours_since_last_rain(precip: pd.Series, max_hours: int = MAX_LOOKBACK_HOURS) -> pd.Series:
    """Hours elapsed since the most recent hour with precipitation > 0 mm (at or before t).

    Returns NaN when the full lookback window is incomplete or contains missing rain values up to
    the last rain event. Capped at `max_hours`.
    """
    vals = precip.to_numpy(dtype=float)
    n = len(vals)
    out = np.full(n, np.nan, dtype=float)
    last_rain_idx = -1
    last_nan_idx = -1
    for i in range(n):
        v = vals[i]
        if np.isnan(v):
            last_nan_idx = i
            continue
        if v > 0.0:
            last_rain_idx = i
            out[i] = 0.0
            continue
        if last_rain_idx >= 0 and last_rain_idx > last_nan_idx:
            out[i] = float(min(i - last_rain_idx, max_hours))
        elif i >= max_hours and (i - last_nan_idx) > max_hours:
            out[i] = float(max_hours)
    return pd.Series(out, index=precip.index)


def compute_timeseries_features(hourly: pd.DataFrame) -> pd.DataFrame:
    """Compute leakage-free v3 time-series features per location x UTC hour.

    `hourly` must contain one row per (location_code, timestamp_utc) with timezone-aware UTC
    timestamps. Missing hours on the hourly grid become NaN and are never filled.
    """
    if hourly.duplicated(["location_code", "timestamp_utc"]).any():
        raise ValueError("hourly data has duplicate (location, timestamp) rows")

    df = hourly.copy()
    df["timestamp_utc"] = pd.to_datetime(df["timestamp_utc"], utc=True)

    # Compute dew point if absent (e.g., from real-time payloads without explicit dew_point_c)
    if "dew_point_c" not in df.columns or df["dew_point_c"].isna().all():
        a, b = 17.625, 243.04
        rh = df["humidity_percent"].clip(lower=1e-3, upper=100.0) / 100.0
        gamma = np.log(rh) + (a * df["temperature_c"]) / (b + df["temperature_c"])
        df["dew_point_c"] = (b * gamma) / (a - gamma)

    parts: list[pd.DataFrame] = []
    for loc, g in df.groupby("location_code", sort=True):
        g = g.set_index("timestamp_utc").sort_index()
        grid = pd.date_range(g.index.min(), g.index.max(), freq="h", tz="UTC")
        g = g.reindex(grid)

        f = pd.DataFrame(index=grid)
        for col in (
            "temperature_c",
            "dew_point_c",
            "humidity_percent",
            "pressure_hpa",
            "cloud_cover_percent",
            "wind_speed_ms",
            "precipitation_mm",
        ):
            f[col] = g[col].astype("float64")

        # Meteorological wind direction (degrees wind blows FROM) -> standard vector (u, v)
        wind_rad = np.deg2rad(g["wind_direction_deg"].astype("float64"))
        f["wind_u_ms"] = -f["wind_speed_ms"] * np.sin(wind_rad)
        f["wind_v_ms"] = -f["wind_speed_ms"] * np.cos(wind_rad)
        f["dew_point_depression_c"] = f["temperature_c"] - f["dew_point_c"]

        # Multi-scale lags
        f["temperature_c_lag24h"] = f["temperature_c"].shift(24)
        f["dew_point_depression_c_lag6h"] = f["dew_point_depression_c"].shift(6)
        f["dew_point_depression_c_lag24h"] = f["dew_point_depression_c"].shift(24)
        for lag in (3, 6, 12, 24):
            f[f"humidity_percent_lag{lag}h"] = f["humidity_percent"].shift(lag)
        for lag in (3, 6, 24):
            f[f"cloud_cover_percent_lag{lag}h"] = f["cloud_cover_percent"].shift(lag)

        # Trailing rainfall sums and wet-hour counts (strictly <= t, no filling)
        for n in (3, 6, 12, 24, 48, 72):
            f[f"rain_past_{n}h_mm"] = round_rain(
                f["precipitation_mm"].rolling(n, min_periods=n).sum()
            )
        is_wet = (f["precipitation_mm"] > 0.0).where(f["precipitation_mm"].notna())
        f["rain_hours_past_24h"] = is_wet.rolling(24, min_periods=24).sum()
        f["rain_hours_past_72h"] = is_wet.rolling(72, min_periods=72).sum()
        f["hours_since_last_rain"] = _hours_since_last_rain(f["precipitation_mm"])

        # Trailing state means/spreads
        f["humidity_mean_6h_percent"] = f["humidity_percent"].rolling(6, min_periods=6).mean()
        f["humidity_mean_24h_percent"] = f["humidity_percent"].rolling(24, min_periods=24).mean()
        f["humidity_std_24h_percent"] = f["humidity_percent"].rolling(24, min_periods=24).std()
        f["cloud_cover_mean_6h_percent"] = f["cloud_cover_percent"].rolling(6, min_periods=6).mean()
        f["cloud_cover_mean_24h_percent"] = (
            f["cloud_cover_percent"].rolling(24, min_periods=24).mean()
        )
        f["temp_mean_24h_c"] = f["temperature_c"].rolling(24, min_periods=24).mean()
        f["temp_range_24h_c"] = (
            f["temperature_c"].rolling(24, min_periods=24).max()
            - f["temperature_c"].rolling(24, min_periods=24).min()
        )
        f["wind_speed_mean_6h_ms"] = f["wind_speed_ms"].rolling(6, min_periods=6).mean()
        f["wind_u_mean_6h_ms"] = f["wind_u_ms"].rolling(6, min_periods=6).mean()
        f["wind_v_mean_6h_ms"] = f["wind_v_ms"].rolling(6, min_periods=6).mean()

        # Tendencies & acceleration
        for lag in (3, 6, 12, 24, 48):
            f[f"pressure_change_{lag}h_hpa"] = f["pressure_hpa"] - f["pressure_hpa"].shift(lag)
        f["pressure_accel_6h_hpa"] = f["pressure_change_3h_hpa"] - f[
            "pressure_change_3h_hpa"
        ].shift(3)
        for lag in (3, 6, 24):
            f[f"humidity_change_{lag}h_percent"] = f["humidity_percent"] - f[
                "humidity_percent"
            ].shift(lag)
        f["dew_point_depression_change_6h_c"] = f["dew_point_depression_c"] - f[
            "dew_point_depression_c"
        ].shift(6)
        f["temp_change_24h_c"] = f["temperature_c"] - f["temperature_c"].shift(24)

        # Vietnam local calendar (UTC+7)
        local = grid + LOCAL_OFFSET
        f["hour_local"] = local.hour.astype("int8")
        f["month_local"] = local.month.astype("int8")
        f["hour_sin"] = np.sin(2.0 * np.pi * local.hour / 24.0)
        f["hour_cos"] = np.cos(2.0 * np.pi * local.hour / 24.0)
        doy = local.dayofyear.to_numpy(dtype=float)
        f["doy_sin"] = np.sin(2.0 * np.pi * doy / 365.25)
        f["doy_cos"] = np.cos(2.0 * np.pi * doy / 365.25)

        f.insert(0, "location_code", loc)
        parts.append(f.rename_axis("origin_utc").reset_index())

    out = pd.concat(parts, ignore_index=True)

    # Cross-location northern Vietnam spatio-temporal aggregates at the exact same origin_utc
    # (every input column already uses only data <= origin_utc, so no future leakage is possible).
    out["_raining_now"] = (out["precipitation_mm"] > 0.0).where(out["precipitation_mm"].notna())
    reg = out.groupby("origin_utc", sort=False).agg(
        region_rain_past_6h_mean_mm=("rain_past_6h_mm", "mean"),
        region_rain_past_6h_max_mm=("rain_past_6h_mm", "max"),
        region_rain_past_24h_mean_mm=("rain_past_24h_mm", "mean"),
        region_locations_raining_now=("_raining_now", "sum"),
        region_pressure_change_6h_mean_hpa=("pressure_change_6h_hpa", "mean"),
        region_humidity_mean_percent=("humidity_percent", "mean"),
        region_cloud_mean_percent=("cloud_cover_percent", "mean"),
        _region_pressure_mean=("pressure_hpa", "mean"),
        _region_rain_now_valid=("_raining_now", "count"),
    )
    reg.loc[reg["_region_rain_now_valid"] == 0, "region_locations_raining_now"] = np.nan
    reg = reg.drop(columns="_region_rain_now_valid")

    mtn = out[out["location_code"].isin(NORTH_MOUNTAIN_LOCATIONS)]
    if not mtn.empty:
        mtn_agg = mtn.groupby("origin_utc", sort=False).agg(
            north_mountain_rain_past_6h_mm=("rain_past_6h_mm", "mean"),
            north_mountain_temp_change_24h_c=("temp_change_24h_c", "mean"),
        )
        reg = reg.join(mtn_agg, how="left")
    else:
        # Single-location real-time fallback when mountain stations are absent from the payload
        reg["north_mountain_rain_past_6h_mm"] = reg["region_rain_past_6h_mean_mm"]
        reg["north_mountain_temp_change_24h_c"] = out.groupby("origin_utc", sort=False)[
            "temp_change_24h_c"
        ].mean()

    out = out.merge(reg.reset_index(), on="origin_utc", how="left")
    out["pressure_vs_region_hpa"] = out["pressure_hpa"] - out["_region_pressure_mean"]
    out = out.drop(columns=["_raining_now", "_region_pressure_mean"])

    return out[["location_code", "origin_utc", *FEATURES_V3]]


def build_ts_feature_dataset(
    labels: pd.DataFrame, hourly: pd.DataFrame, version: str = FEATURE_VERSION
) -> pd.DataFrame:
    """Join usable RainNext24h labels with v3 time-series features at their origin."""
    if (labels["label_version"] != LABEL_VERSION).any():
        raise ValueError(f"labels are not {LABEL_VERSION}; rebuild labels before features")
    usable = labels[labels["exclusion_reason"].isna()].copy()
    if usable["rain_next24h"].isna().any():
        raise ValueError("usable labels contain missing values")
    usable["rain_next24h"] = usable["rain_next24h"].astype(bool)

    feats = compute_timeseries_features(hourly)
    data = usable.merge(feats, on=["location_code", "origin_utc"], how="left", indicator=True)
    no_origin = int((data["_merge"] != "both").sum())
    if no_origin:
        raise ValueError(f"{no_origin} usable labels have no hourly origin row in Silver")
    data = data.drop(columns="_merge")
    data["feature_version"] = version
    cols = [
        *ID_COLUMNS,
        *FEATURES_V3,
        *TARGET_COLUMNS,
        "threshold_mm",
        "label_version",
        "feature_version",
    ]
    return data[cols].sort_values(["split", "location_code", "origin_utc"]).reset_index(drop=True)


def summarize(dataset: pd.DataFrame) -> dict[str, Any]:
    by_split = {}
    feat_names = list(FEATURES_V3)
    for split, g in dataset.groupby("split"):
        by_split[split] = {
            "rows": len(g),
            "positive_rate": round(float(g["rain_next24h"].mean()), 4),
            "first_origin_utc": g["origin_utc"].min().isoformat(),
            "last_origin_utc": g["origin_utc"].max().isoformat(),
            "rows_with_any_missing_feature": int(g[feat_names].isna().any(axis=1).sum()),
        }
    missing = dataset[feat_names].isna().sum()
    return {
        "rows": len(dataset),
        "feature_count": len(feat_names),
        "by_split": by_split,
        "missing_values_per_feature": {k: int(v) for k, v in missing.items() if v},
    }


def export_ts_features(
    start_year: int = 2016,
    end_year: int = 2025,
    version: str = FEATURE_VERSION,
    label_dataset_version: str = LABEL_DATASET_VERSION,
    client: Minio | None = None,
    overwrite: bool = False,
    skip_existing: bool = False,
) -> dict[str, Any]:
    client = client or get_minio_client()
    split_keys, manifest_key = ts_features_keys(version)
    keys = [*split_keys.values(), manifest_key]
    if skip_existing and not overwrite and already_published(client, manifest_key):
        print(f"[=] {BUCKET_GOLD}/{manifest_key} already exists; nothing written (--skip-existing)")
        return {}
    refuse_overwrite(client, keys, overwrite)

    labels = read_labels(client, label_dataset_version)
    first = pd.Timestamp(year=start_year, month=1, day=1, tz="UTC")
    after = pd.Timestamp(year=end_year + 1, month=1, day=1, tz="UTC")
    labels = labels[(labels["origin_utc"] >= first) & (labels["origin_utc"] < after)]
    hourly = read_open_meteo_silver(client, start_year, end_year, columns=SILVER_COLUMNS_V3)
    dataset = build_ts_feature_dataset(labels, hourly, version)

    usable_labels = int(labels["exclusion_reason"].isna().sum())
    if len(dataset) != usable_labels:
        raise ValueError(f"{len(dataset)} feature rows for {usable_labels} usable labels")

    objects = {}
    for split, g in dataset.groupby("split"):
        buf = io.BytesIO()
        g.reset_index(drop=True).to_parquet(
            buf, index=False, engine="pyarrow", compression="snappy"
        )
        data = buf.getvalue()
        client.put_object(BUCKET_GOLD, split_keys[split], io.BytesIO(data), len(data))
        objects[split] = {"object": f"{BUCKET_GOLD}/{split_keys[split]}", "bytes": len(data)}

    manifest = {
        "dataset": "ts_rain_features",
        "version": version,
        "feature_source": FEATURE_SOURCE,
        "availability": "retrospective: reanalysis values, publication latency not modelled",
        "disclosure": (
            "Includes wind direction vectors and 72h spatio-temporal features motivated in part "
            "by CART v1 error analysis on test 2025; treat test 2025 comparisons transparently."
        ),
        "label_dataset": f"{BUCKET_GOLD}/{labels_keys(label_dataset_version)[0]}",
        "label_version": LABEL_VERSION,
        "features": [{"name": k, "unit": v} for k, v in FEATURES_V3.items()],
        "categorical_features": [{"name": k, "note": v} for k, v in CATEGORICAL_FEATURES.items()],
        "id_columns": ID_COLUMNS,
        "target_columns": TARGET_COLUMNS,
        "leakage_rule": (
            "values stamped <= origin t, per location and across canonical northern locations "
            "at <= origin t, gap-checked hourly grid, no filling"
        ),
        "splits_utc": {name: [s.isoformat(), e.isoformat()] for name, s, e in SPLITS},
        "input_scope": {
            "silver_prefix": "weather_hourly/",
            "years": [start_year, end_year],
            "hourly_rows": len(hourly),
            "usable_labels": usable_labels,
        },
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "objects": objects,
        **summarize(dataset),
    }
    mbytes = json.dumps(manifest, indent=2).encode("utf-8")
    client.put_object(
        BUCKET_GOLD, manifest_key, io.BytesIO(mbytes), len(mbytes), content_type="application/json"
    )
    print(
        json.dumps(
            {
                k: manifest[k]
                for k in ("rows", "feature_count", "by_split", "missing_values_per_feature")
            },
            indent=2,
        )
    )
    return manifest


def main() -> int:
    parser = argparse.ArgumentParser(description="Build v3 time-series features in Gold ML.")
    parser.add_argument("--start-year", type=int, required=True, help="First year (inclusive)")
    parser.add_argument("--end-year", type=int, required=True, help="Last year (inclusive)")
    parser.add_argument("--version", default=FEATURE_VERSION, help="Feature dataset version")
    parser.add_argument(
        "--label-version", default=LABEL_DATASET_VERSION, help="Label dataset version to read"
    )
    parser.add_argument("--overwrite", action="store_true", help="Overwrite existing version")
    parser.add_argument("--skip-existing", action="store_true", help="Skip when manifest exists")
    args = parser.parse_args()
    try:
        export_ts_features(
            args.start_year,
            args.end_year,
            args.version,
            args.label_version,
            overwrite=args.overwrite,
            skip_existing=args.skip_existing,
        )
    except (RuntimeError, ValueError) as ex:
        print(f"[!] {ex}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
