#!/usr/bin/env python3
"""scripts/train_lightgbm_rain.py.

Train and tune the LightGBM Time-Series RainNext24h classifier on v3 time-series features.

Inputs (bucket gold):
  ml_features/ts_rain_train_2016_2023_<feature_version>.parquet
  ml_features/ts_rain_val_2024_<feature_version>.parquet
  ml_features/ts_rain_features_<feature_version>.json

The test split is NEVER read here. Model selection and threshold selection (both the F1-optimal
threshold and the Recall>=0.85 operating point defined in docs/rain-label.md) use validation 2024.

Outputs (bucket gold):
  ml_models/lgbm_rain_next24h_<version>/model.joblib
  ml_models/lgbm_rain_next24h_<version>/report.json
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import sys
from datetime import datetime, timezone
from typing import Any

import joblib
import lightgbm as lgb
import numpy as np
import pandas as pd
import sklearn
from build_timeseries_features import FEATURE_VERSION, ts_features_keys
from export_rain_labels import object_exists, refuse_overwrite
from load_gold_observations import BUCKET_GOLD, get_minio_client
from minio import Minio
from sklearn.metrics import average_precision_score, brier_score_loss, roc_auc_score
from station_config import CANONICAL_LOCATIONS
from train_cart import (
    ALLOWED_SPLITS,
    RANDOM_STATE,
    THRESHOLDS,
    _get,
    baselines,
    choose_threshold,
    classification_metrics,
    drop_missing,
)

MODEL_NAME = "LightGBM_TimeSeries"
MODEL_VERSION = "v1"
RECALL_TARGET = 0.85

CANDIDATE_CONFIGS: list[dict[str, Any]] = [
    {
        "num_leaves": 31,
        "max_depth": 6,
        "learning_rate": 0.05,
        "min_child_samples": 100,
        "subsample": 0.8,
        "colsample_bytree": 0.8,
        "reg_alpha": 0.1,
        "reg_lambda": 1.0,
    },
    {
        "num_leaves": 63,
        "max_depth": 8,
        "learning_rate": 0.05,
        "min_child_samples": 100,
        "subsample": 0.8,
        "colsample_bytree": 0.8,
        "reg_alpha": 0.5,
        "reg_lambda": 2.0,
    },
    {
        "num_leaves": 127,
        "max_depth": 10,
        "learning_rate": 0.03,
        "min_child_samples": 200,
        "subsample": 0.8,
        "colsample_bytree": 0.7,
        "reg_alpha": 1.0,
        "reg_lambda": 5.0,
    },
    {
        "num_leaves": 63,
        "max_depth": 8,
        "learning_rate": 0.03,
        "min_child_samples": 150,
        "subsample": 0.85,
        "colsample_bytree": 0.75,
        "reg_alpha": 0.1,
        "reg_lambda": 1.0,
        "class_weight": "balanced",
    },
]

LOCATIONS_SORTED = sorted(CANONICAL_LOCATIONS)


def lgbm_model_keys(version: str = MODEL_VERSION) -> tuple[str, str]:
    base = f"ml_models/lgbm_rain_next24h_{version}"
    return f"{base}/model.joblib", f"{base}/report.json"


def read_ts_feature_manifest(client: Minio, version: str = FEATURE_VERSION) -> dict[str, Any]:
    _, manifest_key = ts_features_keys(version)
    return json.loads(_get(client, manifest_key))


def read_ts_split(client: Minio, split: str, version: str = FEATURE_VERSION) -> pd.DataFrame:
    if split not in ALLOWED_SPLITS:
        raise ValueError(f"split {split!r} must not be read during training")
    split_keys, _ = ts_features_keys(version)
    df = pd.read_parquet(io.BytesIO(_get(client, split_keys[split])))
    if set(df["split"]) != {split}:
        raise ValueError(f"{split_keys[split]} holds rows of another split")
    return df


def prepare_matrix(df: pd.DataFrame, features: list[str]) -> pd.DataFrame:
    """Return ordered feature matrix with deterministic categorical encoding for location_code."""
    x = df[features].copy()
    x["location_code"] = pd.Categorical(df["location_code"], categories=LOCATIONS_SORTED)
    return x


def choose_recall_threshold(
    y_val: np.ndarray, proba: np.ndarray, target_recall: float = RECALL_TARGET
) -> float:
    """Highest validation precision among thresholds achieving validation recall >= target_recall."""
    scan = [{"threshold": t, **classification_metrics(y_val, proba >= t)} for t in THRESHOLDS]
    eligible = [s for s in scan if s["recall"] is not None and s["recall"] >= target_recall]
    if not eligible:
        return min(THRESHOLDS)
    best = max(eligible, key=lambda s: (round(s["precision"] or 0.0, 6), s["threshold"]))
    return float(best["threshold"])


def probabilistic_metrics(y_true: np.ndarray, proba: np.ndarray) -> dict[str, float]:
    y_int = np.asarray(y_true, dtype=int)
    return {
        "roc_auc": round(float(roc_auc_score(y_int, proba)), 4),
        "pr_auc": round(float(average_precision_score(y_int, proba)), 4),
        "brier_score": round(float(brier_score_loss(y_int, proba)), 4),
    }


def train_lightgbm(
    feature_version: str = FEATURE_VERSION,
    version: str = MODEL_VERSION,
    n_jobs: int = -1,
    max_estimators: int = 800,
    client: Minio | None = None,
    overwrite: bool = False,
) -> dict[str, Any]:
    client = client or get_minio_client()
    model_key, report_key = lgbm_model_keys(version)
    evaluation_key = f"ml_models/lgbm_rain_next24h_{version}/test_evaluation.json"
    if object_exists(client, evaluation_key) and not overwrite:
        raise RuntimeError(
            f"model {version} is frozen ({evaluation_key} exists); use a new --version"
        )
    refuse_overwrite(client, [model_key, report_key], overwrite)

    manifest = read_ts_feature_manifest(client, feature_version)
    features = [f["name"] for f in manifest["features"]]
    train, train_dropped = drop_missing(read_ts_split(client, "train", feature_version), features)
    val, val_dropped = drop_missing(read_ts_split(client, "validation", feature_version), features)
    threshold_mm = float(train["threshold_mm"].iloc[0])

    x_train = prepare_matrix(train, features)
    y_train = train["rain_next24h"].to_numpy(dtype=int)
    x_val = prepare_matrix(val, features)
    y_val = val["rain_next24h"].to_numpy(dtype=int)

    candidates_results: list[dict[str, Any]] = []
    best_model: lgb.LGBMClassifier | None = None
    best_score = -1.0
    best_params: dict[str, Any] = {}

    print(
        f"Training {len(CANDIDATE_CONFIGS)} LightGBM configs on {len(train):,} train rows "
        f"({len(features)} features + location_code)..."
    )
    for idx, cfg in enumerate(CANDIDATE_CONFIGS, start=1):
        clf = lgb.LGBMClassifier(
            objective="binary",
            n_estimators=max_estimators,
            random_state=RANDOM_STATE,
            n_jobs=n_jobs,
            subsample_freq=1,
            verbose=-1,
            **cfg,
        )
        clf.fit(
            x_train,
            y_train,
            eval_set=[(x_val, y_val)],
            callbacks=[lgb.early_stopping(stopping_rounds=50, verbose=False)],
        )
        proba = clf.predict_proba(x_val)[:, 1]
        m05 = classification_metrics(y_val.astype(bool), proba >= 0.5)
        pm = probabilistic_metrics(y_val, proba)
        entry = {
            "config_index": idx,
            "params": cfg,
            "best_iteration": int(clf.best_iteration_ or max_estimators),
            "val_f1_at_0_5": round(float(m05["f1"]), 4),
            "val_recall_at_0_5": round(float(m05["recall"]), 4),
            "val_precision_at_0_5": round(float(m05["precision"]), 4),
            **pm,
        }
        candidates_results.append(entry)
        print(
            f"  [{idx}/{len(CANDIDATE_CONFIGS)}] iter={entry['best_iteration']} "
            f"PR-AUC={entry['pr_auc']:.4f} F1@0.5={entry['val_f1_at_0_5']:.4f} "
            f"Brier={entry['brier_score']:.4f}"
        )
        # Select by validation PR-AUC (threshold-independent ranking quality for Rain class)
        if entry["pr_auc"] > best_score:
            best_score = entry["pr_auc"]
            best_model = clf
            best_params = {**cfg, "best_iteration": entry["best_iteration"]}

    assert best_model is not None
    val_proba = best_model.predict_proba(x_val)[:, 1]
    f1_threshold, scan = choose_threshold(y_val.astype(bool), val_proba)
    recall_threshold = choose_recall_threshold(y_val.astype(bool), val_proba, RECALL_TARGET)

    importances = sorted(
        (
            {"feature": name, "importance_gain": round(float(val), 2)}
            for name, val in zip(
                [*features, "location_code"],
                best_model.booster_.feature_importance(importance_type="gain"),
            )
            if val > 0
        ),
        key=lambda d: -d["importance_gain"],
    )

    artifact = {
        "model": best_model,
        "features": features,
        "locations": LOCATIONS_SORTED,
        "probability_threshold": f1_threshold,
        "recall_operating_threshold": recall_threshold,
        "feature_version": feature_version,
        "model_version": version,
    }
    buf = io.BytesIO()
    joblib.dump(artifact, buf, compress=3)
    data = buf.getvalue()
    client.put_object(BUCKET_GOLD, model_key, io.BytesIO(data), len(data))

    report = {
        "model_name": MODEL_NAME,
        "model_version": version,
        "algorithm": "LightGBM Gradient Boosted Decision Trees (Time-Series Features v3)",
        "feature_version": feature_version,
        "label_version": manifest["label_version"],
        "feature_source": manifest["feature_source"],
        "availability": manifest["availability"],
        "disclosure": manifest.get("disclosure", ""),
        "features": manifest["features"],
        "categorical_features": manifest["categorical_features"],
        "label_threshold_mm": threshold_mm,
        "train_window_utc": manifest["splits_utc"]["train"],
        "validation_window_utc": manifest["splits_utc"]["validation"],
        "test_split_read": False,
        "rows": {
            "train_used": len(train),
            "train_dropped_missing_features": train_dropped,
            "validation_used": len(val),
            "validation_dropped_missing_features": val_dropped,
        },
        "selection_rule": "max validation PR-AUC with early stopping on validation logloss",
        "random_state": RANDOM_STATE,
        "selected_params": best_params,
        "probability_threshold": f1_threshold,
        "recall_operating_threshold": recall_threshold,
        "threshold_rule": "max validation F1 over 0.30-0.70 (step 0.02); also stores Recall>=0.85 point",
        "validation_probabilistic_metrics": probabilistic_metrics(y_val, val_proba),
        "validation_metrics_at_0_5": classification_metrics(y_val.astype(bool), val_proba >= 0.5),
        "validation_metrics_at_threshold": classification_metrics(
            y_val.astype(bool), val_proba >= f1_threshold
        ),
        "validation_metrics_at_recall_threshold": classification_metrics(
            y_val.astype(bool), val_proba >= recall_threshold
        ),
        "validation_baselines": baselines(train, val, threshold_mm),
        "threshold_scan": scan,
        "feature_importances_top25": importances[:25],
        "candidate_results": candidates_results,
        "dependencies": {
            "lightgbm": lgb.__version__,
            "scikit-learn": sklearn.__version__,
            "pandas": pd.__version__,
            "numpy": np.__version__,
            "joblib": joblib.__version__,
            "python": sys.version.split()[0],
        },
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "objects": {
            "model": f"{BUCKET_GOLD}/{model_key}",
            "model_bytes": len(data),
            "model_sha256": hashlib.sha256(data).hexdigest(),
            "report": f"{BUCKET_GOLD}/{report_key}",
        },
    }
    rbytes = json.dumps(report, indent=2).encode("utf-8")
    client.put_object(
        BUCKET_GOLD, report_key, io.BytesIO(rbytes), len(rbytes), content_type="application/json"
    )

    summary = {
        "selected_params": best_params,
        "probability_threshold": f1_threshold,
        "recall_operating_threshold": recall_threshold,
        "validation_probabilistic_metrics": report["validation_probabilistic_metrics"],
        "validation_metrics_at_threshold": report["validation_metrics_at_threshold"],
        "validation_metrics_at_recall_threshold": report["validation_metrics_at_recall_threshold"],
    }
    print(json.dumps(summary, indent=2))
    return report


def main() -> int:
    parser = argparse.ArgumentParser(description="Train LightGBM Time-Series RainNext24h model.")
    parser.add_argument("--feature-version", default=FEATURE_VERSION)
    parser.add_argument("--version", default=MODEL_VERSION)
    parser.add_argument("--n-jobs", type=int, default=-1)
    parser.add_argument("--max-estimators", type=int, default=800)
    parser.add_argument("--overwrite", action="store_true")
    args = parser.parse_args()
    try:
        train_lightgbm(
            feature_version=args.feature_version,
            version=args.version,
            n_jobs=args.n_jobs,
            max_estimators=args.max_estimators,
            overwrite=args.overwrite,
        )
    except (RuntimeError, ValueError) as ex:
        print(f"[!] {ex}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
