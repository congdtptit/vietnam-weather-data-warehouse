"""api/services/dw_analytics.py.

Read-only queries over PostgreSQL DW materialized sub-cubes (mv_obs_daily, mv_obs_monthly)
and dim_model to power historical climate anomaly comparison and model benchmark views in the
React Native mobile app.
"""

from __future__ import annotations

import json
from typing import Any

from load_gold_observations import BUCKET_GOLD, get_db_connection, get_minio_client


def list_dw_locations() -> list[dict[str, Any]]:
    conn = get_db_connection()
    try:
        sql = """
            SELECT location_code, location_name, province, latitude, longitude, elevation_m
            FROM dim_location
            ORDER BY location_key
        """
        with conn.cursor() as cur:
            cur.execute(sql)
            rows = cur.fetchall()
        return [
            {
                "location_code": r[0],
                "location_name": r[1],
                "province": r[2],
                "latitude": float(r[3]),
                "longitude": float(r[4]),
                "elevation_m": float(r[5]) if r[5] is not None else None,
            }
            for r in rows
        ]
    finally:
        conn.close()


def _monthly_relation(cur) -> str:
    """Prefer precomputed sub-cube mv_obs_monthly when present; fall back to vw_obs_monthly."""
    cur.execute("SELECT to_regclass('public.mv_obs_monthly'), to_regclass('public.vw_obs_monthly')")
    mv_exists, vw_exists = cur.fetchone()
    if mv_exists is not None:
        return "mv_obs_monthly"
    if vw_exists is not None:
        return "vw_obs_monthly"
    return "fact_weather_observation"


def get_climate_anomaly(
    location_code: str, local_month: int, current_temp_c: float | None
) -> dict[str, Any]:
    """Compare current temperature and monthly profile against 10-year (2016-2025) DW normals."""
    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            rel = _monthly_relation(cur)
            if rel in ("mv_obs_monthly", "vw_obs_monthly"):
                sql_month = f"""
                    SELECT
                        round(sum(temp_sum) / NULLIF(sum(temp_valid_hours), 0), 2) AS mean_temp_c,
                        min(temp_min_c) AS record_min_c,
                        max(temp_max_c) AS record_max_c,
                        round(avg(rain_mm), 1) AS mean_monthly_rain_mm,
                        round(avg(rainy_days), 1) AS mean_rainy_days,
                        round(avg(hot_days), 1) AS mean_hot_days,
                        count(*) AS years_count
                    FROM {rel}
                    WHERE source_name = 'Open-Meteo'
                      AND location_code = %s
                      AND month = %s
                      AND year BETWEEN 2016 AND 2025
                """
                sql_profile = f"""
                    SELECT
                        month,
                        round(sum(temp_sum) / NULLIF(sum(temp_valid_hours), 0), 2) AS mean_temp_c,
                        round(avg(rain_mm), 1) AS mean_rain_mm,
                        round(avg(rainy_days), 1) AS mean_rainy_days
                    FROM {rel}
                    WHERE source_name = 'Open-Meteo'
                      AND location_code = %s
                      AND year BETWEEN 2016 AND 2025
                    GROUP BY month
                    ORDER BY month
                """
                cur.execute(sql_month, (location_code, local_month))
                row = cur.fetchone()
                cur.execute(sql_profile, (location_code,))
                profile_rows = cur.fetchall()
            else:
                sql_month = """
                    WITH monthly AS (
                        SELECT d.year, d.month,
                               avg(f.temperature_c) AS mean_temp_c,
                               min(f.temperature_c) AS min_temp_c,
                               max(f.temperature_c) AS max_temp_c,
                               sum(f.precipitation_mm) AS rain_mm
                        FROM fact_weather_observation f
                        JOIN dim_date d ON d.date_key = f.date_key
                        JOIN dim_location l ON l.location_key = f.location_key
                        JOIN dim_source s ON s.source_key = f.source_key
                        WHERE s.source_name = 'Open-Meteo'
                          AND l.location_code = %s
                          AND d.year BETWEEN 2016 AND 2025
                        GROUP BY d.year, d.month
                    )
                    SELECT round(avg(mean_temp_c), 2), min(min_temp_c), max(max_temp_c),
                           round(avg(rain_mm), 1), NULL, NULL, count(*)
                    FROM monthly
                    WHERE month = %s
                """
                sql_profile = """
                    WITH monthly AS (
                        SELECT d.year, d.month,
                               avg(f.temperature_c) AS mean_temp_c,
                               sum(f.precipitation_mm) AS rain_mm
                        FROM fact_weather_observation f
                        JOIN dim_date d ON d.date_key = f.date_key
                        JOIN dim_location l ON l.location_key = f.location_key
                        JOIN dim_source s ON s.source_key = f.source_key
                        WHERE s.source_name = 'Open-Meteo'
                          AND l.location_code = %s
                          AND d.year BETWEEN 2016 AND 2025
                        GROUP BY d.year, d.month
                    )
                    SELECT month, round(avg(mean_temp_c), 2), round(avg(rain_mm), 1), NULL
                    FROM monthly
                    GROUP BY month
                    ORDER BY month
                """
                cur.execute(sql_month, (location_code, local_month))
                row = cur.fetchone()
                cur.execute(sql_profile, (location_code,))
                profile_rows = cur.fetchall()
    finally:
        conn.close()

    mean_temp = float(row[0]) if row and row[0] is not None else None
    anomaly = (
        round(current_temp_c - mean_temp, 2)
        if current_temp_c is not None and mean_temp is not None
        else None
    )
    return {
        "location_code": location_code,
        "local_month": local_month,
        "baseline_period": f"2016-2025 (Open-Meteo DW {rel})",
        "current_temp_c": current_temp_c,
        "historical_month_mean_temp_c": mean_temp,
        "temp_anomaly_c": anomaly,
        "historical_month_min_c": float(row[1]) if row and row[1] is not None else None,
        "historical_month_max_c": float(row[2]) if row and row[2] is not None else None,
        "mean_monthly_rain_mm": float(row[3]) if row and row[3] is not None else None,
        "mean_rainy_days": float(row[4]) if row and row[4] is not None else None,
        "mean_hot_days": float(row[5]) if row and row[5] is not None else None,
        "years_covered": int(row[6]) if row and row[6] is not None else 0,
        "monthly_climatology": [
            {
                "month": int(p[0]),
                "mean_temp_c": float(p[1]) if p[1] is not None else None,
                "mean_rain_mm": float(p[2]) if p[2] is not None else None,
                "mean_rainy_days": float(p[3]) if p[3] is not None else None,
            }
            for p in profile_rows
        ],
    }


def _read_gold_json(key: str) -> dict[str, Any] | None:
    try:
        client = get_minio_client()
        resp = client.get_object(BUCKET_GOLD, key)
        try:
            return json.loads(resp.read())
        finally:
            resp.close()
            resp.release_conn()
    except Exception:
        return None


def get_model_comparison() -> dict[str, Any]:
    """Return benchmark table of registered DW models plus detailed time-series evaluations."""
    conn = get_db_connection()
    try:
        sql = """
            SELECT model_key, model_name, model_version, algorithm, feature_version,
                   probability_threshold, horizon_hours, validation_f1,
                   test_precision, test_recall, test_f1, hyperparameters, availability_note
            FROM dim_model
            ORDER BY model_key
        """
        with conn.cursor() as cur:
            cur.execute(sql)
            rows = cur.fetchall()
    finally:
        conn.close()

    models = [
        {
            "model_key": int(r[0]),
            "model_name": r[1],
            "model_version": r[2],
            "algorithm": r[3],
            "feature_version": r[4],
            "probability_threshold": float(r[5]),
            "horizon_hours": int(r[6]),
            "validation_f1": float(r[7]) if r[7] is not None else None,
            "test_precision": float(r[8]) if r[8] is not None else None,
            "test_recall": float(r[9]) if r[9] is not None else None,
            "test_f1": float(r[10]) if r[10] is not None else None,
            "hyperparameters": r[11],
            "availability_note": r[12],
        }
        for r in rows
    ]

    lgbm_eval = _read_gold_json("ml_models/lgbm_rain_next24h_v1/test_evaluation.json")
    hourly_eval = _read_gold_json("ml_models/hourly_ts_24h_v1/test_evaluation.json")

    return {
        "registered_models": models,
        "rain_next24h_lgbm_detail": (
            {
                "probabilistic_metrics": lgbm_eval.get("test_probabilistic_metrics"),
                "by_prior_24h_rain": lgbm_eval.get("by_prior_24h_rain_at_f1_threshold"),
                "recall_operating_point": lgbm_eval.get("test_metrics_at_recall_threshold"),
            }
            if lgbm_eval
            else None
        ),
        "hourly_24h_detail": (
            {
                "test_mean_24h": hourly_eval.get("test_mean_24h"),
                "key_horizons": {
                    h: hourly_eval["test_by_horizon"][h]
                    for h in ("1", "3", "6", "12", "18", "24")
                    if h in hourly_eval.get("test_by_horizon", {})
                },
            }
            if hourly_eval
            else None
        ),
    }
