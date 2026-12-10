"""Run a chronological RainNext24h feature ablation on the Open-Meteo warehouse archive."""

from __future__ import annotations

import argparse
import json
from contextlib import closing
from pathlib import Path
from time import perf_counter

import joblib
import lightgbm as lgb
import numpy as np
import pandas as pd
from build_timeseries_features import FEATURES_V3, build_ts_feature_dataset
from evaluate_lgbm_test import dry_day_breakdown
from load_gold_observations import get_db_connection
from rain_labels import LABEL_VERSION, SPLITS, assign_splits, build_rain_labels
from train_cart import RANDOM_STATE, choose_threshold, classification_metrics, drop_missing
from train_lightgbm_rain import CANDIDATE_CONFIGS, prepare_matrix, probabilistic_metrics

ROOT = Path(__file__).resolve().parent.parent
RAIN_FEATURES = (
    "precipitation_mm",
    "rain_past_3h_mm",
    "rain_past_6h_mm",
    "rain_past_12h_mm",
    "rain_past_24h_mm",
    "rain_past_48h_mm",
    "rain_past_72h_mm",
    "rain_hours_past_24h",
    "rain_hours_past_72h",
    "hours_since_last_rain",
    "region_rain_past_6h_mean_mm",
    "region_rain_past_6h_max_mm",
    "region_rain_past_24h_mean_mm",
    "region_locations_raining_now",
    "north_mountain_rain_past_6h_mm",
)


def read_hourly() -> pd.DataFrame:
    with closing(get_db_connection()) as conn:
        conn.set_session(readonly=True)
        with conn.cursor() as cursor:
            cursor.execute(
                """
                SELECT l.location_code, o.timestamp_utc, o.temperature_c, o.humidity_percent,
                       o.pressure_hpa, o.cloud_cover_percent, o.wind_speed_ms, o.wind_direction_deg,
                       o.precipitation_mm
                FROM fact_weather_observation o
                JOIN dim_location l USING (location_key)
                JOIN dim_source s USING (source_key)
                WHERE s.source_name = %s
                  AND o.timestamp_utc >= %s AND o.timestamp_utc < %s
                ORDER BY l.location_code, o.timestamp_utc
                """,
                ("Open-Meteo", SPLITS[0][1].to_pydatetime(), SPLITS[-1][2].to_pydatetime()),
            )
            hourly = pd.DataFrame(
                cursor.fetchall(), columns=[col.name for col in cursor.description]
            )
    hourly["timestamp_utc"] = pd.to_datetime(hourly["timestamp_utc"], utc=True)
    numeric = hourly.columns.difference(["location_code", "timestamp_utc"])
    hourly[numeric] = hourly[numeric].apply(pd.to_numeric).astype(float)

    # The warehouse has no dew point column. Reconstruct it from same-hour humidity and temperature.
    temperature = hourly["temperature_c"]
    humidity = hourly["humidity_percent"].where(hourly["humidity_percent"] > 0)
    gamma = np.log(humidity / 100) + 17.625 * temperature / (243.04 + temperature)
    hourly["dew_point_c"] = 243.04 * gamma / (17.625 - gamma)
    return hourly


def run(output: Path, jobs: int) -> None:
    start = perf_counter()
    output.mkdir(parents=True, exist_ok=True)
    raw = read_hourly()
    print(f"Warehouse coverage: {raw.groupby('location_code').size().to_dict()}", flush=True)
    features = list(FEATURES_V3)
    # Guard against silently placing future rain-derived features in the non-rain arm.
    named_rain = {name for name in features if "rain" in name or "precip" in name}
    if named_rain != set(RAIN_FEATURES):
        raise RuntimeError("Rain feature grouping must be reviewed for this feature version")
    data = build_ts_feature_dataset(assign_splits(build_rain_labels(raw)), raw)
    grouped = {name: data.loc[data["split"].eq(name)] for name, _, _ in SPLITS}
    # Match rows across all variants, irrespective of which features each model can see.
    full_train, excluded_train = drop_missing(grouped["train"], features)
    val, excluded_val = drop_missing(grouped["validation"], features)
    train = full_train.loc[full_train["origin_utc"].dt.hour.mod(3).eq(0)]
    target = "rain_next24h"
    y_train = train[target].to_numpy(bool)
    y_val = val[target].to_numpy(bool)
    x_train = prepare_matrix(train, features)
    x_val = prepare_matrix(val, features)
    variants = {
        "rain_only": list(RAIN_FEATURES),
        "without_rain": [name for name in features if name not in RAIN_FEATURES]
        + ["location_code"],
        "all_features": features + ["location_code"],
    }
    params = {
        **CANDIDATE_CONFIGS[1],
        "n_estimators": 120,
        "random_state": RANDOM_STATE,
        "n_jobs": jobs,
        "subsample_freq": 1,
        "verbosity": -1,
        "deterministic": True,
        "force_col_wise": True,
    }
    fitted = {}
    for name, columns in variants.items():
        model = lgb.LGBMClassifier(**params)
        model.fit(x_train[columns], y_train)
        probability = model.predict_proba(x_val[columns])[:, 1]
        threshold, _ = choose_threshold(y_val, probability)
        fitted[name] = (model, threshold, classification_metrics(y_val, probability >= threshold))
        print(
            f"Fitted {name}: {len(columns)} features, validation threshold={threshold}", flush=True
        )

    # Hold off accessing test predictors and scores until all models and thresholds are frozen.
    test, excluded_test = drop_missing(grouped["test"], features)
    x_test = prepare_matrix(test, features)
    y_test = test[target].to_numpy(bool)
    results = {}
    for name, (model, threshold, val_metrics) in fitted.items():
        columns = variants[name]
        probability = model.predict_proba(x_test[columns])[:, 1]
        predictions = probability >= threshold
        gains = model.booster_.feature_importance(importance_type="gain")
        shares = gains / gains.sum() if gains.sum() else np.zeros(len(columns))
        importance = sorted(zip(columns, shares, strict=True), key=lambda pair: -pair[1])
        result = {
            "features": columns,
            "threshold": threshold,
            "validation_metrics": val_metrics,
            "test_probabilistic_metrics": probabilistic_metrics(y_test, probability),
            "test_classification_metrics": classification_metrics(y_test, predictions),
            "test_prior_rain_groups": dry_day_breakdown(
                test.assign(predicted=predictions), "predicted"
            ),
            "feature_gain_share_within_model": {
                feature: round(float(value), 6) for feature, value in importance
            },
        }
        results[name] = result
        model_path = output / f"{name}.joblib"
        temporary = model_path.with_suffix(".tmp")
        joblib.dump(
            {"model": model, "features": columns, "threshold": threshold}, temporary, compress=3
        )
        temporary.replace(model_path)
        dry = result["test_prior_rain_groups"]["dry_0mm"]
        print(
            f"{name}: PR-AUC {result['test_probabilistic_metrics']['pr_auc']:.4f}, "
            f"F1 {result['test_classification_metrics']['f1']:.4f}, "
            f"dry recall {dry['recall']:.4f}, dry precision {dry['precision']:.4f}",
            flush=True,
        )

    report = {
        "source": "Open-Meteo archived hourly reanalysis from fact_weather_observation (read-only)",
        "dew_point": "estimated using the Magnus formula with same-hour temperature and RH",
        "label": LABEL_VERSION,
        "splits_utc": {name: [str(begin), str(end)] for name, begin, end in SPLITS},
        "train_origin_stride_hours": 3,
        "counts": {
            "raw_hourly": len(raw),
            "raw_hourly_by_location": raw.groupby("location_code").size().to_dict(),
            "train": len(train),
            "train_dropped_missing_features": excluded_train,
            "train_dropped_stride": len(full_train) - len(train),
            "validation": len(val),
            "validation_dropped_missing_features": excluded_val,
            "test": len(test),
            "test_dropped_missing_features": excluded_test,
        },
        "rain_features": list(RAIN_FEATURES),
        "model_parameters": params,
        "threshold_selection": "per-variant maximum validation F1, sharing train/validation/test rows",
        "retrospective_limit": "Reanalysis publication latency unmodelled. Prior repository work used "
        "2025 for error and feature analysis, so this is a retrospective comparison.",
        "attribution_limit": "Rain-only excludes the calendar and location features too. "
        "The full-versus-without-rain pair isolates removal of the rainfall-derived group.",
        "runtime_seconds": round(perf_counter() - start, 2),
        "results": results,
    }
    report_path = output / "report.json"
    temp_report = report_path.with_suffix(".tmp")
    temp_report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    temp_report.replace(report_path)
    print(f"Saved {report_path} in {report['runtime_seconds']} s", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "outputs" / "rain_feature_ablation")
    parser.add_argument("--jobs", type=int, default=3)
    args = parser.parse_args()
    run(args.output, args.jobs)
