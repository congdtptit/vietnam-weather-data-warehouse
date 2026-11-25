#!/usr/bin/env python3
"""scripts/evaluate_lgbm_test.py.

Evaluate the frozen LightGBM Time-Series RainNext24h model on test 2025, compare it with
baselines and the dry-24h subgroup (where CART v1 struggled), and optionally publish the
model and test predictions into dim_model and fact_weather_prediction.

Outputs (bucket gold):
  ml_models/lgbm_rain_next24h_<version>/test_evaluation.json
  ml_models/lgbm_rain_next24h_<version>/test_predictions.parquet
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
import pandas as pd
from build_timeseries_features import ts_features_keys
from evaluate_cart_test import _round, breakdowns
from export_rain_labels import object_exists
from load_gold_observations import BUCKET_GOLD, get_db_connection, get_minio_client
from load_predictions import load_predictions
from minio import Minio
from train_cart import _get, baselines, classification_metrics, drop_missing
from train_lightgbm_rain import (
    MODEL_VERSION,
    lgbm_model_keys,
    prepare_matrix,
    probabilistic_metrics,
    read_ts_feature_manifest,
    read_ts_split,
)


def lgbm_evaluation_keys(version: str = MODEL_VERSION) -> tuple[str, str]:
    base = f"ml_models/lgbm_rain_next24h_{version}"
    return f"{base}/test_evaluation.json", f"{base}/test_predictions.parquet"


def dry_day_breakdown(df: pd.DataFrame, pred_col: str) -> dict[str, Any]:
    """Subgroup breakdown by prior 24h rain regime (directly comparable with CART v1 ID 36)."""
    rain24 = df["rain_past_24h_mm"]
    buckets = {
        "dry_0mm": df[rain24 == 0.0],
        "light_gt0_lt1mm": df[(rain24 > 0.0) & (rain24 < 1.0)],
        "wet_ge1mm": df[rain24 >= 1.0],
    }
    return {
        name: {
            "windows": int(len(g)),
            **_round(classification_metrics(g["rain_next24h"], g[pred_col])),
        }
        for name, g in buckets.items()
    }


def evaluate_lgbm(
    version: str = MODEL_VERSION,
    client: Minio | None = None,
    overwrite: bool = False,
    load_dw: bool = False,
) -> dict[str, Any]:
    client = client or get_minio_client()
    model_key, report_key = lgbm_model_keys(version)
    eval_key, pred_key = lgbm_evaluation_keys(version)
    if object_exists(client, eval_key) and not overwrite:
        raise RuntimeError(f"{eval_key} already exists; pass --overwrite to re-evaluate")

    report = json.loads(_get(client, report_key))
    model_bytes = _get(client, model_key)
    sha256 = hashlib.sha256(model_bytes).hexdigest()
    if sha256 != report["objects"]["model_sha256"]:
        raise ValueError("model artifact SHA-256 does not match report.json")

    artifact = joblib.load(io.BytesIO(model_bytes))
    model = artifact["model"]
    features = [f["name"] for f in report["features"]]
    feature_version = report["feature_version"]
    f1_threshold = float(report["probability_threshold"])
    recall_threshold = float(report["recall_operating_threshold"])

    manifest = read_ts_feature_manifest(client, feature_version)
    if [f["name"] for f in manifest["features"]] != features:
        raise ValueError("feature manifest does not match trained model features")

    # Verify artifact reproduces stored validation confusion matrix before reading test
    val, _ = drop_missing(read_ts_split(client, "validation", feature_version), features)
    val_proba = model.predict_proba(prepare_matrix(val, features))[:, 1]
    val_repro = classification_metrics(
        val["rain_next24h"].to_numpy(bool), val_proba >= f1_threshold
    )
    expected = report["validation_metrics_at_threshold"]
    if any(val_repro[k] != expected[k] for k in ("tp", "fp", "tn", "fn")):
        raise ValueError("model does not reproduce stored validation confusion matrix")

    split_keys, _ = ts_features_keys(feature_version)
    test_all = pd.read_parquet(io.BytesIO(_get(client, split_keys["test"])))
    if set(test_all["split"]) != {"test"}:
        raise ValueError("test feature file contains non-test rows")
    test, not_covered = drop_missing(test_all, features)
    proba = model.predict_proba(prepare_matrix(test, features))[:, 1]
    test = test.assign(
        probability=proba,
        pred=proba >= f1_threshold,
        pred_recall=proba >= recall_threshold,
    )
    y = test["rain_next24h"].to_numpy(bool)

    train, _ = drop_missing(read_ts_split(client, "train", feature_version), features)
    evaluation = {
        "model_name": report["model_name"],
        "model_version": version,
        "model_sha256": sha256,
        "feature_version": feature_version,
        "label_version": report["label_version"],
        "probability_threshold": f1_threshold,
        "recall_operating_threshold": recall_threshold,
        "threshold_source": "validation 2024, frozen before test evaluation",
        "test_window_utc": manifest["splits_utc"]["test"],
        "availability": report["availability"],
        "disclosure": report.get("disclosure", ""),
        "validation_reproduced": True,
        "coverage": {
            "test_usable_labels": len(test_all),
            "evaluated": len(test),
            "not_covered_missing_features": not_covered,
            "share_evaluated": round(len(test) / len(test_all), 6) if len(test_all) else None,
        },
        "rain_share": round(float(y.mean()), 4),
        "test_probabilistic_metrics": probabilistic_metrics(y, proba),
        "test_metrics_at_threshold": classification_metrics(y, test["pred"].to_numpy()),
        "test_metrics_at_recall_threshold": classification_metrics(
            y, test["pred_recall"].to_numpy()
        ),
        "test_metrics_at_0_5_for_reference": classification_metrics(y, proba >= 0.5),
        "test_baselines": baselines(train, test, float(report["label_threshold_mm"])),
        "breakdowns": breakdowns(test),
        "by_prior_24h_rain_at_f1_threshold": dry_day_breakdown(test, "pred"),
        "by_prior_24h_rain_at_recall_threshold": dry_day_breakdown(test, "pred_recall"),
        "validation_metrics_at_threshold": expected,
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "objects": {
            "evaluation": f"{BUCKET_GOLD}/{eval_key}",
            "predictions": f"{BUCKET_GOLD}/{pred_key}",
        },
    }

    preds = test[
        [
            "location_code",
            "origin_utc",
            "target_start_utc",
            "target_end_utc",
            "probability",
            "pred",
            "rain_next24h",
            "rain_next24h_mm",
        ]
    ].rename(columns={"pred": "predicted_rain"})
    preds = preds.assign(model_version=version, probability_threshold=f1_threshold)

    buf = io.BytesIO()
    preds.to_parquet(buf, index=False, engine="pyarrow", compression="snappy")
    pbytes = buf.getvalue()
    client.put_object(BUCKET_GOLD, pred_key, io.BytesIO(pbytes), len(pbytes))
    ebytes = json.dumps(evaluation, indent=2).encode("utf-8")
    client.put_object(
        BUCKET_GOLD, eval_key, io.BytesIO(ebytes), len(ebytes), content_type="application/json"
    )

    if load_dw:
        conn = get_db_connection()
        try:
            # load_predictions reads report['algorithm'] via hardcoded string in model_row, so
            # we update algorithm after upsert to reflect LightGBM accurately.
            stats = load_predictions(conn, report, evaluation, preds)
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE dim_model SET algorithm = %s WHERE model_key = %s",
                    (report["algorithm"], stats["model_key"]),
                )
            conn.commit()
            evaluation["dw_load"] = stats
        finally:
            conn.close()

    summary = {
        "test_probabilistic_metrics": evaluation["test_probabilistic_metrics"],
        "test_metrics_at_threshold": _round(evaluation["test_metrics_at_threshold"]),
        "test_metrics_at_recall_threshold": _round(evaluation["test_metrics_at_recall_threshold"]),
        "by_prior_24h_rain_at_f1_threshold": evaluation["by_prior_24h_rain_at_f1_threshold"],
        "dw_load": evaluation.get("dw_load"),
    }
    print(json.dumps(summary, indent=2))
    return evaluation


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Evaluate LightGBM Time-Series model on test 2025."
    )
    parser.add_argument("--version", default=MODEL_VERSION)
    parser.add_argument("--overwrite", action="store_true")
    parser.add_argument(
        "--load-dw",
        action="store_true",
        help="Also register model in dim_model and load test predictions into fact_weather_prediction",
    )
    args = parser.parse_args()
    try:
        evaluate_lgbm(args.version, overwrite=args.overwrite, load_dw=args.load_dw)
    except (RuntimeError, ValueError) as ex:
        print(f"[!] {ex}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
