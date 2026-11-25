#!/usr/bin/env python3
"""scripts/load_hourly_forecasts.py.

Apply sql/07_hourly_forecast.sql (idempotently), register the 24-hour multi-horizon time-series
model in dim_model, and load its retrospective test 2025 hourly forecasts into
fact_weather_forecast_hourly.
"""

from __future__ import annotations

import argparse
import io
import json
import os
import sys
from typing import Any

import pandas as pd
from load_gold_observations import get_db_connection, get_minio_client
from load_predictions import MODEL_UPSERT_SQL
from minio import Minio
from psycopg2.extras import Json, execute_values
from train_cart import _get
from train_hourly_timeseries import MODEL_VERSION, hourly_model_keys

HOURLY_UPSERT_SQL = """
    INSERT INTO fact_weather_forecast_hourly (
        model_key, location_key, origin_utc, target_utc, horizon_hours, forecast_mode,
        temperature_c_pred, humidity_percent_pred, precipitation_mm_pred, rain_probability
    ) VALUES %s
    ON CONFLICT (model_key, location_key, origin_utc, target_utc, forecast_mode) DO UPDATE SET
        horizon_hours = EXCLUDED.horizon_hours,
        temperature_c_pred = EXCLUDED.temperature_c_pred,
        humidity_percent_pred = EXCLUDED.humidity_percent_pred,
        precipitation_mm_pred = EXCLUDED.precipitation_mm_pred,
        rain_probability = EXCLUDED.rain_probability,
        created_at = CURRENT_TIMESTAMP;
"""


def apply_migration(conn) -> None:
    sql_path = os.path.join(
        os.path.dirname(os.path.dirname(__file__)), "sql", "07_hourly_forecast.sql"
    )
    with open(sql_path, encoding="utf-8") as f:
        ddl = f.read()
    with conn.cursor() as cur:
        cur.execute(ddl)
    conn.commit()


def load_hourly_forecasts(
    version: str = MODEL_VERSION,
    conn=None,
    client: Minio | None = None,
) -> dict[str, Any]:
    client = client or get_minio_client()
    _, report_key, eval_key, pred_key = hourly_model_keys(version)
    report = json.loads(_get(client, report_key))
    evaluation = json.loads(_get(client, eval_key))
    preds = pd.read_parquet(io.BytesIO(_get(client, pred_key)))

    own_conn = conn is None
    conn = conn or get_db_connection()
    try:
        apply_migration(conn)
        train_start, train_end = report["train_window_utc"]
        model_params = (
            report["model_name"],
            report["model_version"],
            report["algorithm"],
            "hourly_multi_horizon_v1",
            report["label_source"],
            report["feature_version"],
            report["feature_source"],
            float(report["hourly_rain_threshold_mm"]),
            0.5,
            24,
            train_start,
            train_end,
            Json(
                {
                    **report["hyperparameters"],
                    "test_mean_24h": evaluation["test_mean_24h"],
                }
            ),
            report["objects"]["model"],
            evaluation["model_sha256"],
            None,
            None,
            None,
            None,
            report["availability"],
            "hourly_multi_horizon_v1",
            None,
        )
        with conn.cursor() as cur:
            cur.execute(MODEL_UPSERT_SQL, model_params)
            model_key = cur.fetchone()[0]
            cur.execute("SELECT location_code, location_key FROM dim_location")
            loc_map = dict(cur.fetchall())

            records = [
                (
                    model_key,
                    loc_map[r.location_code],
                    pd.Timestamp(r.origin_utc).to_pydatetime(),
                    pd.Timestamp(r.target_utc).to_pydatetime(),
                    int(r.horizon_hours),
                    "retrospective",
                    float(r.temperature_c_pred),
                    float(r.humidity_percent_pred),
                    float(r.precipitation_mm_pred),
                    float(r.rain_probability),
                )
                for r in preds.itertuples(index=False)
            ]
            execute_values(cur, HOURLY_UPSERT_SQL, records, page_size=2500)
        conn.commit()
        stats = {"model_key": model_key, "rows_upserted": len(records)}
        print(json.dumps(stats, indent=2))
        return stats
    except Exception:
        conn.rollback()
        raise
    finally:
        if own_conn:
            conn.close()


def main() -> int:
    parser = argparse.ArgumentParser(description="Load 24h multi-horizon forecasts into DW.")
    parser.add_argument("--version", default=MODEL_VERSION)
    args = parser.parse_args()
    try:
        load_hourly_forecasts(args.version)
    except Exception as ex:
        print(f"[!] {ex}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
