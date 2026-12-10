"""api/services/open_meteo_realtime.py.

Near-real-time hourly weather ingestion from Open-Meteo Forecast API with in-memory TTL caching
and automatic PostgreSQL DW fallback when offline.
"""

from __future__ import annotations

import math
import time
from datetime import datetime, timezone
from threading import Lock
from typing import Any

import pandas as pd
import requests
from load_gold_observations import get_db_connection

from api.config import CACHE_TTL_SECONDS, CANONICAL_POINTS, OPEN_METEO_FORECAST_URL

HOURLY_VARS = [
    "temperature_2m",
    "relative_humidity_2m",
    "dew_point_2m",
    "surface_pressure",
    "precipitation",
    "cloud_cover",
    "wind_speed_10m",
    "wind_gusts_10m",
    "shortwave_radiation",
    "wind_direction_10m",
    "weather_code",
]

WMO_WEATHER_LABELS_VI: dict[int, str] = {
    0: "Trời quang",
    1: "Ít mây",
    2: "Có mây",
    3: "Nhiều mây",
    45: "Sương mù",
    48: "Sương mù đóng băng",
    51: "Mưa phùn nhẹ",
    53: "Mưa phùn vừa",
    55: "Mưa phùn dày",
    61: "Mưa nhỏ",
    63: "Mưa vừa",
    65: "Mưa to",
    80: "Mưa rào nhẹ",
    81: "Mưa rào vừa",
    82: "Mưa rào rất to",
    95: "Dông",
    96: "Dông kèm mưa đá nhẹ",
    99: "Dông kèm mưa đá mạnh",
}


def weather_code_label(code: int | None) -> str:
    if code is None or (isinstance(code, float) and math.isnan(code)):
        return "Không xác định"
    return WMO_WEATHER_LABELS_VI.get(int(code), f"Mã thời tiết {int(code)}")


def nearest_canonical_location(lat: float, lon: float) -> tuple[str, float]:
    """Return (location_code, distance_km) of the nearest canonical northern point."""
    best_code = "HAN"
    best_dist = float("inf")
    for code, info in CANONICAL_POINTS.items():
        dlat = math.radians(info["latitude"] - lat)
        dlon = math.radians(info["longitude"] - lon)
        a = (
            math.sin(dlat / 2) ** 2
            + math.cos(math.radians(lat))
            * math.cos(math.radians(info["latitude"]))
            * math.sin(dlon / 2) ** 2
        )
        dist = 6371.0 * 2.0 * math.atan2(math.sqrt(a), math.sqrt(1 - a))
        if dist < best_dist:
            best_dist = dist
            best_code = code
    return best_code, round(best_dist, 1)


class RealtimeWeatherFetcher:
    """Fetches and caches 8-location northern Vietnam hourly history + NWP forecast."""

    def __init__(self, ttl_seconds: int = CACHE_TTL_SECONDS) -> None:
        self.ttl_seconds = ttl_seconds
        self._cache_ts: float = 0.0
        self._cache_payload: dict[str, Any] | None = None
        self._fetch_lock = Lock()

    def get_regional_snapshot(self, force_refresh: bool = False) -> dict[str, Any]:
        requested_at = time.monotonic()
        with self._fetch_lock:
            cached = self._cache_payload
            if cached is not None:
                ttl = (
                    min(self.ttl_seconds, 30)
                    if cached["data_mode"] == "dw_offline_fallback"
                    else self.ttl_seconds
                )
                if time.monotonic() - self._cache_ts < ttl and (
                    not force_refresh or self._cache_ts >= requested_at
                ):
                    return cached

            try:
                payload = self._fetch_from_open_meteo()
            except Exception as exc:
                payload = self._fallback_from_dw(error_note=str(exc))

            self._cache_payload = payload
            self._cache_ts = time.monotonic()
            return payload

    def _fetch_from_open_meteo(self) -> dict[str, Any]:
        codes = sorted(CANONICAL_POINTS)
        lats = ",".join(str(CANONICAL_POINTS[c]["latitude"]) for c in codes)
        lons = ",".join(str(CANONICAL_POINTS[c]["longitude"]) for c in codes)
        params = {
            "latitude": lats,
            "longitude": lons,
            "hourly": ",".join(HOURLY_VARS),
            "past_days": 4,
            "forecast_days": 2,
            "timezone": "UTC",
            "wind_speed_unit": "ms",
        }
        resp = requests.get(OPEN_METEO_FORECAST_URL, params=params, timeout=(3, 9))
        resp.raise_for_status()
        raw = resp.json()
        items = raw if isinstance(raw, list) else [raw]
        if len(items) != len(codes):
            raise RuntimeError(f"Expected {len(codes)} location payloads, got {len(items)}")

        now_utc = pd.Timestamp(datetime.now(timezone.utc)).floor("h")
        frames: list[pd.DataFrame] = []
        for code, item in zip(codes, items):
            h = item["hourly"]
            ts = pd.to_datetime(h["time"], utc=True)
            df = pd.DataFrame(
                {
                    "location_code": code,
                    "timestamp_utc": ts,
                    "temperature_c": pd.to_numeric(h["temperature_2m"], errors="coerce"),
                    "humidity_percent": pd.to_numeric(h["relative_humidity_2m"], errors="coerce"),
                    "dew_point_c": pd.to_numeric(h["dew_point_2m"], errors="coerce"),
                    "pressure_hpa": pd.to_numeric(h["surface_pressure"], errors="coerce"),
                    "precipitation_mm": pd.to_numeric(h["precipitation"], errors="coerce"),
                    "cloud_cover_percent": pd.to_numeric(h["cloud_cover"], errors="coerce"),
                    "wind_speed_ms": pd.to_numeric(h["wind_speed_10m"], errors="coerce"),
                    "wind_gusts_ms": pd.to_numeric(
                        h.get("wind_gusts_10m", float("nan")), errors="coerce"
                    ),
                    "shortwave_radiation_wm2": pd.to_numeric(
                        h.get("shortwave_radiation", float("nan")), errors="coerce"
                    ),
                    "wind_direction_deg": pd.to_numeric(h["wind_direction_10m"], errors="coerce"),
                    "weather_code": pd.to_numeric(h["weather_code"], errors="coerce"),
                }
            )
            frames.append(df)

        all_df = pd.concat(frames, ignore_index=True)
        history_df = all_df[all_df["timestamp_utc"] <= now_utc].copy()
        nwp_future_df = all_df[all_df["timestamp_utc"] > now_utc].copy()
        origin_utc = history_df["timestamp_utc"].max()
        return {
            "data_mode": "realtime_open_meteo",
            "source_note": "Live Open-Meteo Forecast API (past 96h + 48h NWP reference)",
            "origin_utc": origin_utc,
            "fetched_at_utc": datetime.now(timezone.utc).isoformat(),
            "history": history_df,
            "nwp_future": nwp_future_df,
        }

    def _fallback_from_dw(self, error_note: str) -> dict[str, Any]:
        """Fallback to the latest 120 hours stored in PostgreSQL DW for offline demos."""
        conn = get_db_connection()
        try:
            sql = """
                WITH latest AS (
                    SELECT max(f.timestamp_utc) AS max_ts
                    FROM fact_weather_observation f
                    JOIN dim_source s ON s.source_key = f.source_key
                    WHERE s.source_name = 'Open-Meteo'
                )
                SELECT l.location_code, f.timestamp_utc, f.temperature_c, f.humidity_percent,
                       f.pressure_hpa, f.precipitation_mm, f.cloud_cover_percent,
                       f.wind_speed_ms, f.wind_direction_deg
                FROM fact_weather_observation f
                JOIN dim_location l ON l.location_key = f.location_key
                JOIN dim_source s ON s.source_key = f.source_key
                CROSS JOIN latest
                WHERE s.source_name = 'Open-Meteo'
                  AND f.timestamp_utc > latest.max_ts - INTERVAL '120 hours'
                ORDER BY l.location_code, f.timestamp_utc
            """
            with conn.cursor() as cur:
                cur.execute(sql)
                cols = [d[0] for d in cur.description]
                rows = cur.fetchall()
        finally:
            conn.close()

        df = pd.DataFrame(rows, columns=cols)
        for c in (
            "temperature_c",
            "humidity_percent",
            "pressure_hpa",
            "precipitation_mm",
            "cloud_cover_percent",
            "wind_speed_ms",
            "wind_direction_deg",
        ):
            df[c] = pd.to_numeric(df[c], errors="coerce")
        df["timestamp_utc"] = pd.to_datetime(df["timestamp_utc"], utc=True)
        df["weather_code"] = None
        origin_utc = df["timestamp_utc"].max() - pd.Timedelta(hours=24)
        return {
            "data_mode": "dw_offline_fallback",
            "source_note": f"Offline fallback to latest DW archive window ({error_note})",
            "origin_utc": origin_utc,
            "fetched_at_utc": datetime.now(timezone.utc).isoformat(),
            "history": df[df["timestamp_utc"] <= origin_utc].copy(),
            "nwp_future": df[df["timestamp_utc"] > origin_utc].copy(),
        }
