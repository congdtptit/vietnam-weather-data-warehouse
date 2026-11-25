"""api/services/inference.py.

Loads frozen LightGBM Time-Series models from MinIO Gold (with local disk cache) and produces:
1. RainNext24h probability, classification, alert tier, and human-readable weather drivers.
2. Detailed 24-hour multi-horizon forecast (temperature, humidity, rain probability, rain mm)
   aligned with Open-Meteo NWP reference values for side-by-side comparison.
"""

from __future__ import annotations

import io
from pathlib import Path
from typing import Any

import joblib
import numpy as np
import pandas as pd
from build_timeseries_features import FEATURES_V3, compute_timeseries_features
from load_gold_observations import BUCKET_GOLD, get_minio_client
from train_hourly_timeseries import hourly_model_keys, predict_24h_for_frame
from train_lightgbm_rain import lgbm_model_keys, prepare_matrix

from api.config import MODEL_CACHE_DIR

LOCAL_OFFSET = pd.Timedelta(hours=7)


def classify_rain_alert(prob: float, threshold: float, recall_threshold: float) -> dict[str, Any]:
    if prob >= 0.75:
        return {
            "level": "high",
            "label_vi": "Nguy cơ mưa cao",
            "advice_vi": "Nên mang áo mưa hoặc ô, đề phòng mưa vừa đến mưa to trong 24h tới.",
        }
    if prob >= max(threshold, recall_threshold):
        return {
            "level": "moderate",
            "label_vi": "Có khả năng mưa",
            "advice_vi": "Khả năng xuất hiện mưa trong 24h tới, chú ý theo dõi diễn biến theo giờ.",
        }
    if prob >= min(threshold, recall_threshold) * 0.75:
        return {
            "level": "watch",
            "label_vi": "Theo dõi mây/mưa nhẹ",
            "advice_vi": "Xác suất mưa ở mức trung bình thấp, có thể có mưa rào cục bộ.",
        }
    return {
        "level": "low",
        "label_vi": "Ít khả năng mưa",
        "advice_vi": "Thời tiết nhìn chung khô ráo trong 24 giờ tới.",
    }


def explain_drivers(feat_row: pd.Series) -> list[str]:
    """Produce concise Vietnamese meteorological explanations from the v3 feature vector."""
    drivers: list[str] = []
    rain24 = float(feat_row.get("rain_past_24h_mm", 0.0) or 0.0)
    if rain24 >= 1.0:
        drivers.append(f"Đã có mưa {rain24:.1f} mm trong 24h qua (duy trì ẩm)")
    dp6 = float(feat_row.get("pressure_change_6h_hpa", 0.0) or 0.0)
    if dp6 <= -1.5:
        drivers.append(f"Áp suất khí quyển giảm {dp6:.1f} hPa trong 6h qua")
    elif dp6 >= 2.0:
        drivers.append(f"Áp suất tăng +{dp6:.1f} hPa trong 6h qua (khối khí ổn định hơn)")
    rh = float(feat_row.get("humidity_percent", 0.0) or 0.0)
    if rh >= 85.0:
        drivers.append(f"Độ ẩm không khí cao ({rh:.0f}%)")
    elif rh <= 60.0:
        drivers.append(f"Không khí tương đối khô (độ ẩm {rh:.0f}%)")
    mtn_rain = float(feat_row.get("north_mountain_rain_past_6h_mm", 0.0) or 0.0)
    if mtn_rain >= 0.5:
        drivers.append(f"Vùng núi phía Bắc đã có mưa trung bình {mtn_rain:.1f} mm (6h qua)")
    cloud = float(feat_row.get("cloud_cover_percent", 0.0) or 0.0)
    if cloud >= 80.0:
        drivers.append(f"Độ che phủ mây dày ({cloud:.0f}%)")
    return drivers[:4] or ["Trạng thái khí tượng ổn định trong 24h gần nhất"]


class ForecastEngine:
    """Lazy-loading inference engine for RainNext24h and 24-hour multi-horizon models."""

    def __init__(self, cache_dir: Path = MODEL_CACHE_DIR) -> None:
        self.cache_dir = cache_dir
        self._rain24_artifact: dict[str, Any] | None = None
        self._hourly24_artifact: dict[str, Any] | None = None

    def _load_gold_joblib(self, object_key: str, local_name: str) -> dict[str, Any]:
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        local_path = self.cache_dir / local_name
        if local_path.exists():
            return joblib.load(local_path)
        client = get_minio_client()
        resp = client.get_object(BUCKET_GOLD, object_key)
        try:
            raw = resp.read()
        finally:
            resp.close()
            resp.release_conn()
        local_path.write_bytes(raw)
        return joblib.load(io.BytesIO(raw))

    def rain24_artifact(self) -> dict[str, Any]:
        if self._rain24_artifact is None:
            model_key, _ = lgbm_model_keys("v1")
            self._rain24_artifact = self._load_gold_joblib(model_key, "lgbm_rain_next24h_v1.joblib")
        return self._rain24_artifact

    def hourly24_artifact(self) -> dict[str, Any]:
        if self._hourly24_artifact is None:
            model_key, _, _, _ = hourly_model_keys("v1")
            self._hourly24_artifact = self._load_gold_joblib(model_key, "hourly_ts_24h_v1.joblib")
        return self._hourly24_artifact

    def score_origin(
        self, history_df: pd.DataFrame, origin_utc: pd.Timestamp
    ) -> tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame]:
        """Compute v3 features at `origin_utc` for all locations and run both TS models."""
        feats_all = compute_timeseries_features(history_df)
        at_origin = feats_all[feats_all["origin_utc"] == origin_utc].reset_index(drop=True)
        if at_origin.empty:
            raise RuntimeError(f"No feature rows computed at origin_utc={origin_utc}")

        # 1. RainNext24h model
        r_art = self.rain24_artifact()
        r_feats = r_art["features"]
        x_r = prepare_matrix(at_origin, r_feats)
        r_proba = np.clip(r_art["model"].predict_proba(x_r)[:, 1], 0.0, 1.0)
        f1_thr = float(r_art["probability_threshold"])
        rec_thr = float(r_art["recall_operating_threshold"])

        rain24_df = pd.DataFrame(
            {
                "location_code": at_origin["location_code"],
                "origin_utc": at_origin["origin_utc"],
                "rain_next24h_probability": np.round(r_proba, 4),
                "predicted_rain": r_proba >= f1_thr,
                "predicted_rain_recall_mode": r_proba >= rec_thr,
                "probability_threshold": f1_thr,
                "recall_threshold": rec_thr,
            }
        )

        # 2. Multi-horizon 24h detailed hourly model
        h_art = self.hourly24_artifact()
        hourly_df = predict_24h_for_frame(h_art, at_origin)
        return at_origin, rain24_df, hourly_df

    def format_hourly_series(
        self,
        hourly_preds: pd.DataFrame,
        nwp_future: pd.DataFrame,
        location_code: str,
    ) -> list[dict[str, Any]]:
        loc_preds = hourly_preds[hourly_preds["location_code"] == location_code].sort_values(
            "horizon_hours"
        )
        loc_nwp = nwp_future[nwp_future["location_code"] == location_code].set_index(
            "timestamp_utc"
        )
        points: list[dict[str, Any]] = []
        for r in loc_preds.itertuples(index=False):
            target_ts = pd.Timestamp(r.target_utc)
            if target_ts.tzinfo is None:
                target_ts = target_ts.tz_localize("UTC")
            local_ts = target_ts + LOCAL_OFFSET
            nwp_row = loc_nwp.loc[target_ts] if target_ts in loc_nwp.index else None
            if isinstance(nwp_row, pd.DataFrame):
                nwp_row = nwp_row.iloc[0]
            points.append(
                {
                    "horizon_hours": int(r.horizon_hours),
                    "target_utc": target_ts.isoformat(),
                    "target_local": local_ts.strftime("%Y-%m-%d %H:%M"),
                    "hour_label": local_ts.strftime("%H:00"),
                    "temperature_c": float(r.temperature_c_pred),
                    "humidity_percent": float(r.humidity_percent_pred),
                    "rain_probability": float(r.rain_probability),
                    "precipitation_mm": float(r.precipitation_mm_pred),
                    "nwp_temperature_c": (
                        round(float(nwp_row["temperature_c"]), 2)
                        if nwp_row is not None and pd.notna(nwp_row["temperature_c"])
                        else None
                    ),
                    "nwp_humidity_percent": (
                        round(float(nwp_row["humidity_percent"]), 1)
                        if nwp_row is not None and pd.notna(nwp_row["humidity_percent"])
                        else None
                    ),
                    "nwp_precipitation_mm": (
                        round(float(nwp_row["precipitation_mm"]), 2)
                        if nwp_row is not None and pd.notna(nwp_row["precipitation_mm"])
                        else None
                    ),
                }
            )
        return points


def expected_feature_names() -> list[str]:
    return list(FEATURES_V3)
