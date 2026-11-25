#!/usr/bin/env python3
"""scripts/train_hourly_timeseries.py.

Train and evaluate a Multi-Horizon 24-Hour Weather Time-Series Forecaster
(`LightGBM_Hourly_24h`) that predicts detailed hourly weather variables for every lead time
h = 1..24 hours ahead from origin t using leakage-free v3 time-series features (<= t):
  - temperature_c (degC)
  - humidity_percent (%)
  - rain_probability (P[precipitation_mm(t+h) >= 0.1 mm])
  - precipitation_mm (mm, Tweedie regression for zero-inflated rainfall)

Chronological splits match docs/rain-label.md:
  - Train:      [2016-01-01, 2024-01-01) UTC (targets strictly before 2024-01-01)
  - Validation: [2024-01-01, 2025-01-01) UTC (targets strictly before 2025-01-01)
  - Test:       [2025-01-01, 2026-01-01) UTC (targets strictly before 2026-01-01)

Outputs (bucket gold):
  ml_models/hourly_ts_24h_<version>/model.joblib
  ml_models/hourly_ts_24h_<version>/report.json
  ml_models/hourly_ts_24h_<version>/test_evaluation.json
  ml_models/hourly_ts_24h_<version>/test_hourly_predictions.parquet  (sampled origins for DW/BI)
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import sys
import time
from datetime import datetime, timezone
from typing import Any

import joblib
import lightgbm as lgb
import numpy as np
import pandas as pd
from build_timeseries_features import (
    FEATURE_VERSION,
    FEATURES_V3,
    SILVER_COLUMNS_V3,
    compute_timeseries_features,
)
from export_rain_labels import read_open_meteo_silver, refuse_overwrite
from load_gold_observations import BUCKET_GOLD, get_minio_client
from minio import Minio
from rain_labels import SPLITS
from sklearn.metrics import (
    average_precision_score,
    brier_score_loss,
    mean_absolute_error,
    root_mean_squared_error,
)
from station_config import CANONICAL_LOCATIONS
from train_cart import RANDOM_STATE

MODEL_NAME = "LightGBM_Hourly_24h"
MODEL_VERSION = "v1"
HORIZONS = tuple(range(1, 25))
HOURLY_RAIN_THRESHOLD_MM = 0.1
LOCATIONS_SORTED = sorted(CANONICAL_LOCATIONS)


def hourly_model_keys(version: str = MODEL_VERSION) -> tuple[str, str, str, str]:
    base = f"ml_models/hourly_ts_24h_{version}"
    return (
        f"{base}/model.joblib",
        f"{base}/report.json",
        f"{base}/test_evaluation.json",
        f"{base}/test_hourly_predictions.parquet",
    )


def build_multi_horizon_targets(
    hourly: pd.DataFrame, horizons: tuple[int, ...] = HORIZONS
) -> pd.DataFrame:
    """Attach future targets y(t+h) on a gap-checked hourly UTC grid per location.

    Only rows with complete 24-hour future targets are kept for training/evaluation.
    """
    parts: list[pd.DataFrame] = []
    for loc, g in hourly.groupby("location_code", sort=True):
        g = g.set_index("timestamp_utc").sort_index()
        grid = pd.date_range(g.index.min(), g.index.max(), freq="h", tz="UTC")
        g = g.reindex(grid)

        tdf = pd.DataFrame(index=grid)
        for h in horizons:
            tdf[f"target_temp_h{h}"] = g["temperature_c"].shift(-h)
            tdf[f"target_hum_h{h}"] = g["humidity_percent"].shift(-h)
            tdf[f"target_precip_h{h}"] = g["precipitation_mm"].shift(-h)
            # 24h diurnal persistence baseline: y_hat(t+h) = y(t+h-24)
            tdf[f"persist_temp_h{h}"] = g["temperature_c"].shift(24 - h)
            tdf[f"persist_hum_h{h}"] = g["humidity_percent"].shift(24 - h)
        tdf.insert(0, "location_code", loc)
        parts.append(tdf.rename_axis("origin_utc").reset_index())
    return pd.concat(parts, ignore_index=True)


def split_mask_with_purge(
    origin_utc: pd.Series, start: pd.Timestamp, end: pd.Timestamp, max_h: int = 24
) -> pd.Series:
    """Select origins in [start, end) whose furthest target (origin + max_h) stays < end."""
    last_target = origin_utc + pd.Timedelta(hours=max_h)
    return (origin_utc >= start) & (last_target < end)


def _prepare_x(df: pd.DataFrame, features: list[str]) -> pd.DataFrame:
    x = df[features].astype("float32").copy()
    x["location_code"] = pd.Categorical(df["location_code"], categories=LOCATIONS_SORTED)
    return x


def predict_24h_for_frame(artifact: dict[str, Any], features_df: pd.DataFrame) -> pd.DataFrame:
    """Run all 24-horizon models on a feature DataFrame (one row per location x origin_utc).

    Returns a tidy long DataFrame with one row per (location_code, origin_utc, horizon_hours).
    """
    features = artifact["features"]
    horizons = tuple(artifact["horizons"])
    x = _prepare_x(features_df, features)
    rows: list[pd.DataFrame] = []
    for h in horizons:
        mh = artifact["models"][h]
        temp_pred = np.asarray(mh["temperature_c"].predict(x), dtype=float)
        hum_pred = np.clip(np.asarray(mh["humidity_percent"].predict(x), dtype=float), 0.0, 100.0)
        rain_prob = np.clip(
            np.asarray(mh["rain_probability"].predict_proba(x)[:, 1], dtype=float), 0.0, 1.0
        )
        precip_pred = np.clip(np.asarray(mh["precipitation_mm"].predict(x), dtype=float), 0.0, None)
        part = pd.DataFrame(
            {
                "location_code": features_df["location_code"].to_numpy(),
                "origin_utc": features_df["origin_utc"].to_numpy(),
                "target_utc": (features_df["origin_utc"] + pd.Timedelta(hours=h)).to_numpy(),
                "horizon_hours": h,
                "temperature_c_pred": np.round(temp_pred, 2),
                "humidity_percent_pred": np.round(hum_pred, 2),
                "rain_probability": np.round(rain_prob, 4),
                "precipitation_mm_pred": np.round(precip_pred, 2),
            }
        )
        rows.append(part)
    out = pd.concat(rows, ignore_index=True)
    return out.sort_values(["location_code", "origin_utc", "horizon_hours"]).reset_index(drop=True)


def train_and_evaluate_hourly(
    start_year: int = 2016,
    end_year: int = 2025,
    version: str = MODEL_VERSION,
    train_stride_hours: int = 2,
    n_estimators: int = 220,
    n_jobs: int = -1,
    client: Minio | None = None,
    overwrite: bool = False,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    client = client or get_minio_client()
    model_key, report_key, eval_key, pred_key = hourly_model_keys(version)
    refuse_overwrite(client, [model_key, report_key, eval_key, pred_key], overwrite)

    print(f"Reading Open-Meteo Silver hourly data ({start_year}-{end_year})...")
    hourly = read_open_meteo_silver(client, start_year, end_year, columns=SILVER_COLUMNS_V3)
    print(f"Computing v3 time-series features for {len(hourly):,} hourly rows...")
    feats = compute_timeseries_features(hourly)
    targets = build_multi_horizon_targets(hourly, HORIZONS)
    full = feats.merge(targets, on=["location_code", "origin_utc"], how="inner")

    feature_names = list(FEATURES_V3)
    target_cols = [f"target_{kind}_h{h}" for h in HORIZONS for kind in ("temp", "hum", "precip")]
    valid = full[feature_names].notna().all(axis=1) & full[target_cols].notna().all(axis=1)
    full = full[valid].reset_index(drop=True)

    split_bounds = {name: (s, e) for name, s, e in SPLITS}
    train_df = full[split_mask_with_purge(full["origin_utc"], *split_bounds["train"])]
    val_df = full[split_mask_with_purge(full["origin_utc"], *split_bounds["validation"])]
    test_df = full[split_mask_with_purge(full["origin_utc"], *split_bounds["test"])]

    if train_stride_hours > 1:
        train_df = train_df[train_df["origin_utc"].dt.hour % train_stride_hours == 0].reset_index(
            drop=True
        )
    else:
        train_df = train_df.reset_index(drop=True)
    val_df = val_df.reset_index(drop=True)
    test_df = test_df.reset_index(drop=True)

    x_train = _prepare_x(train_df, feature_names)
    x_val = _prepare_x(val_df, feature_names)
    x_test = _prepare_x(test_df, feature_names)

    print(
        f"Training 24-horizon models: train={len(train_df):,} (stride={train_stride_hours}h), "
        f"val={len(val_df):,}, test={len(test_df):,}"
    )

    models: dict[int, dict[str, Any]] = {}
    val_metrics_by_h: dict[str, Any] = {}
    test_metrics_by_h: dict[str, Any] = {}

    common_reg = {
        "n_estimators": n_estimators,
        "learning_rate": 0.06,
        "num_leaves": 63,
        "max_depth": 8,
        "min_child_samples": 100,
        "subsample": 0.8,
        "subsample_freq": 1,
        "colsample_bytree": 0.8,
        "max_bin": 127,
        "random_state": RANDOM_STATE,
        "n_jobs": n_jobs,
        "verbose": -1,
    }

    for h in HORIZONS:
        ht0 = time.perf_counter()
        y_temp_tr = train_df[f"target_temp_h{h}"].to_numpy(dtype=np.float32)
        y_temp_va = val_df[f"target_temp_h{h}"].to_numpy(dtype=np.float32)
        y_temp_te = test_df[f"target_temp_h{h}"].to_numpy(dtype=np.float32)

        y_hum_tr = train_df[f"target_hum_h{h}"].to_numpy(dtype=np.float32)
        y_hum_va = val_df[f"target_hum_h{h}"].to_numpy(dtype=np.float32)
        y_hum_te = test_df[f"target_hum_h{h}"].to_numpy(dtype=np.float32)

        y_prec_tr = train_df[f"target_precip_h{h}"].to_numpy(dtype=np.float32)
        y_prec_va = val_df[f"target_precip_h{h}"].to_numpy(dtype=np.float32)
        y_prec_te = test_df[f"target_precip_h{h}"].to_numpy(dtype=np.float32)

        y_rain_tr = (y_prec_tr >= HOURLY_RAIN_THRESHOLD_MM).astype(int)
        y_rain_va = (y_prec_va >= HOURLY_RAIN_THRESHOLD_MM).astype(int)
        y_rain_te = (y_prec_te >= HOURLY_RAIN_THRESHOLD_MM).astype(int)

        m_temp = lgb.LGBMRegressor(objective="regression", **common_reg)
        m_temp.fit(
            x_train,
            y_temp_tr,
            eval_set=[(x_val, y_temp_va)],
            callbacks=[lgb.early_stopping(30, verbose=False)],
        )

        m_hum = lgb.LGBMRegressor(objective="regression", **common_reg)
        m_hum.fit(
            x_train,
            y_hum_tr,
            eval_set=[(x_val, y_hum_va)],
            callbacks=[lgb.early_stopping(30, verbose=False)],
        )

        m_rain = lgb.LGBMClassifier(objective="binary", **common_reg)
        m_rain.fit(
            x_train,
            y_rain_tr,
            eval_set=[(x_val, y_rain_va)],
            callbacks=[lgb.early_stopping(30, verbose=False)],
        )

        m_prec = lgb.LGBMRegressor(objective="tweedie", tweedie_variance_power=1.5, **common_reg)
        m_prec.fit(
            x_train,
            y_prec_tr,
            eval_set=[(x_val, y_prec_va)],
            callbacks=[lgb.early_stopping(30, verbose=False)],
        )

        models[h] = {
            "temperature_c": m_temp,
            "humidity_percent": m_hum,
            "rain_probability": m_rain,
            "precipitation_mm": m_prec,
        }

        # Validation & test metrics for this horizon
        for split_name, x_s, yt, yh, yp, yr, p_temp, p_hum, store in (
            (
                "val",
                x_val,
                y_temp_va,
                y_hum_va,
                y_prec_va,
                y_rain_va,
                val_df[f"persist_temp_h{h}"].to_numpy(dtype=float),
                val_df[f"persist_hum_h{h}"].to_numpy(dtype=float),
                val_metrics_by_h,
            ),
            (
                "test",
                x_test,
                y_temp_te,
                y_hum_te,
                y_prec_te,
                y_rain_te,
                test_df[f"persist_temp_h{h}"].to_numpy(dtype=float),
                test_df[f"persist_hum_h{h}"].to_numpy(dtype=float),
                test_metrics_by_h,
            ),
        ):
            pred_t = m_temp.predict(x_s)
            pred_h = np.clip(m_hum.predict(x_s), 0.0, 100.0)
            pred_r = np.clip(m_rain.predict_proba(x_s)[:, 1], 0.0, 1.0)
            pred_p = np.clip(m_prec.predict(x_s), 0.0, None)
            store[str(h)] = {
                "temp_mae_c": round(float(mean_absolute_error(yt, pred_t)), 4),
                "temp_rmse_c": round(float(root_mean_squared_error(yt, pred_t)), 4),
                "persist_temp_mae_c": round(float(mean_absolute_error(yt, p_temp)), 4),
                "humidity_mae_pct": round(float(mean_absolute_error(yh, pred_h)), 4),
                "humidity_rmse_pct": round(float(root_mean_squared_error(yh, pred_h)), 4),
                "persist_humidity_mae_pct": round(float(mean_absolute_error(yh, p_hum)), 4),
                "rain_pr_auc": round(float(average_precision_score(yr, pred_r)), 4),
                "rain_brier": round(float(brier_score_loss(yr, pred_r)), 4),
                "precip_mae_mm": round(float(mean_absolute_error(yp, pred_p)), 4),
                "precip_rmse_mm": round(float(root_mean_squared_error(yp, pred_p)), 4),
            }

        if h in (1, 3, 6, 12, 18, 24):
            tm = test_metrics_by_h[str(h)]
            print(
                f"  h=+{h:02d}h ({time.perf_counter() - ht0:.1f}s): "
                f"Temp MAE={tm['temp_mae_c']:.2f}C (persist {tm['persist_temp_mae_c']:.2f}C) | "
                f"Hum MAE={tm['humidity_mae_pct']:.2f}% (persist {tm['persist_humidity_mae_pct']:.2f}%) | "
                f"Rain PR-AUC={tm['rain_pr_auc']:.3f} | Precip MAE={tm['precip_mae_mm']:.3f}mm"
            )

    # Aggregate 24-horizon test averages
    def _avg_metrics(by_h: dict[str, dict[str, float]]) -> dict[str, float]:
        keys = list(next(iter(by_h.values())).keys())
        return {k: round(float(np.mean([v[k] for v in by_h.values()])), 4) for k in keys}

    artifact = {
        "model_name": MODEL_NAME,
        "model_version": version,
        "feature_version": FEATURE_VERSION,
        "features": feature_names,
        "locations": LOCATIONS_SORTED,
        "horizons": list(HORIZONS),
        "hourly_rain_threshold_mm": HOURLY_RAIN_THRESHOLD_MM,
        "models": models,
    }
    mbuf = io.BytesIO()
    joblib.dump(artifact, mbuf, compress=3)
    mbytes = mbuf.getvalue()
    sha256 = hashlib.sha256(mbytes).hexdigest()
    client.put_object(BUCKET_GOLD, model_key, io.BytesIO(mbytes), len(mbytes))

    # Sample daily 00:00 UTC (07:00 VN) & 12:00 UTC (19:00 VN) test origins for DW & dashboard/app
    sample_test = test_df[test_df["origin_utc"].dt.hour.isin([0, 12])].reset_index(drop=True)
    sample_preds = predict_24h_for_frame(artifact, sample_test)
    pbuf = io.BytesIO()
    sample_preds.to_parquet(pbuf, index=False, engine="pyarrow", compression="snappy")
    pbytes = pbuf.getvalue()
    client.put_object(BUCKET_GOLD, pred_key, io.BytesIO(pbytes), len(pbytes))

    report = {
        "model_name": MODEL_NAME,
        "model_version": version,
        "algorithm": "Direct Multi-Horizon LightGBM Time Series (24 horizons x 4 targets)",
        "feature_version": FEATURE_VERSION,
        "feature_source": "Open-Meteo",
        "label_source": "Open-Meteo",
        "hourly_rain_threshold_mm": HOURLY_RAIN_THRESHOLD_MM,
        "horizons": list(HORIZONS),
        "features": [{"name": k, "unit": v} for k, v in FEATURES_V3.items()],
        "train_window_utc": [
            split_bounds["train"][0].isoformat(),
            split_bounds["train"][1].isoformat(),
        ],
        "validation_window_utc": [
            split_bounds["validation"][0].isoformat(),
            split_bounds["validation"][1].isoformat(),
        ],
        "test_window_utc": [
            split_bounds["test"][0].isoformat(),
            split_bounds["test"][1].isoformat(),
        ],
        "rows": {
            "train_used": len(train_df),
            "train_stride_hours": train_stride_hours,
            "validation_used": len(val_df),
            "test_used": len(test_df),
            "test_sample_hourly_rows_exported": len(sample_preds),
        },
        "hyperparameters": {k: v for k, v in common_reg.items() if k != "verbose"},
        "validation_mean_24h": _avg_metrics(val_metrics_by_h),
        "validation_by_horizon": val_metrics_by_h,
        "availability": "retrospective: reanalysis values, publication latency not modelled",
        "elapsed_seconds": round(time.perf_counter() - t0, 1),
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "objects": {
            "model": f"{BUCKET_GOLD}/{model_key}",
            "model_bytes": len(mbytes),
            "model_sha256": sha256,
            "report": f"{BUCKET_GOLD}/{report_key}",
            "test_evaluation": f"{BUCKET_GOLD}/{eval_key}",
            "test_hourly_predictions": f"{BUCKET_GOLD}/{pred_key}",
        },
    }
    rbytes = json.dumps(report, indent=2).encode("utf-8")
    client.put_object(
        BUCKET_GOLD, report_key, io.BytesIO(rbytes), len(rbytes), content_type="application/json"
    )

    test_eval = {
        "model_name": MODEL_NAME,
        "model_version": version,
        "model_sha256": sha256,
        "test_window_utc": report["test_window_utc"],
        "test_rows_per_horizon": len(test_df),
        "test_mean_24h": _avg_metrics(test_metrics_by_h),
        "test_by_horizon": test_metrics_by_h,
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
    }
    ebytes = json.dumps(test_eval, indent=2).encode("utf-8")
    client.put_object(
        BUCKET_GOLD, eval_key, io.BytesIO(ebytes), len(ebytes), content_type="application/json"
    )

    print(
        json.dumps(
            {
                "elapsed_seconds": report["elapsed_seconds"],
                "model_bytes_mb": round(len(mbytes) / (1024 * 1024), 2),
                "test_mean_24h": test_eval["test_mean_24h"],
            },
            indent=2,
        )
    )
    return test_eval


def main() -> int:
    parser = argparse.ArgumentParser(description="Train 24-hour multi-horizon time-series model.")
    parser.add_argument("--start-year", type=int, default=2016)
    parser.add_argument("--end-year", type=int, default=2025)
    parser.add_argument("--version", default=MODEL_VERSION)
    parser.add_argument("--train-stride-hours", type=int, default=2)
    parser.add_argument("--n-estimators", type=int, default=220)
    parser.add_argument("--n-jobs", type=int, default=-1)
    parser.add_argument("--overwrite", action="store_true")
    args = parser.parse_args()
    try:
        train_and_evaluate_hourly(
            start_year=args.start_year,
            end_year=args.end_year,
            version=args.version,
            train_stride_hours=args.train_stride_hours,
            n_estimators=args.n_estimators,
            n_jobs=args.n_jobs,
            overwrite=args.overwrite,
        )
    except (RuntimeError, ValueError) as ex:
        print(f"[!] {ex}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
