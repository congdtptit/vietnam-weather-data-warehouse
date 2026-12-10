"""Unit tests for scripts/build_timeseries_features.py (v3 time-series features)."""

import numpy as np
import pandas as pd
import pytest
from build_timeseries_features import FEATURES_V3, compute_timeseries_features


def _hourly(loc="HAN", start="2023-12-28", hours=24 * 6, offset=0.0):
    ts = pd.date_range(start, periods=hours, freq="h", tz="UTC")
    i = np.arange(hours, dtype=float)
    return pd.DataFrame(
        {
            "location_code": loc,
            "timestamp_utc": ts,
            "temperature_c": 20.0 + offset + np.sin(i / 4.0) * 3.0,
            "dew_point_c": 16.0 + offset,
            "humidity_percent": 60.0 + (i % 25),
            "pressure_hpa": 1005.0 + offset + i * 0.02,
            "cloud_cover_percent": (i * 5) % 100,
            "wind_speed_ms": 3.0,
            "wind_direction_deg": (i * 30) % 360,
            "precipitation_mm": np.where(i % 10 == 0, 0.5, 0.0),
        }
    )


def _row(feats: pd.DataFrame, loc: str, ts: str) -> pd.Series:
    m = feats[(feats["location_code"] == loc) & (feats["origin_utc"] == pd.Timestamp(ts))]
    assert len(m) == 1
    return m.iloc[0]


def test_v3_features_have_zero_future_leakage_including_cross_location():
    hourly = pd.concat(
        [_hourly("HAN"), _hourly("LCA", offset=-2.0), _hourly("HPH", offset=1.0)],
        ignore_index=True,
    )
    t = pd.Timestamp("2024-01-01 12:00", tz="UTC")
    base = _row(compute_timeseries_features(hourly), "HAN", str(t))

    # Corrupt EVERY location strictly after t: nothing at t may change
    mutated = hourly.copy()
    after = mutated["timestamp_utc"] > t
    for col in (
        "temperature_c",
        "dew_point_c",
        "humidity_percent",
        "pressure_hpa",
        "cloud_cover_percent",
        "wind_speed_ms",
        "wind_direction_deg",
        "precipitation_mm",
    ):
        mutated.loc[after, col] = 999.0

    after_row = _row(compute_timeseries_features(mutated), "HAN", str(t))
    pd.testing.assert_series_equal(base[list(FEATURES_V3)], after_row[list(FEATURES_V3)])


def test_wind_vector_convention():
    # Wind blowing from North (0 deg) moves southward -> u = 0, v = -speed
    # Wind blowing from East (90 deg) moves westward -> u = -speed, v = 0
    ts = pd.date_range("2024-01-01", periods=4, freq="h", tz="UTC")
    df = pd.DataFrame(
        {
            "location_code": "HAN",
            "timestamp_utc": ts,
            "temperature_c": 20.0,
            "dew_point_c": 15.0,
            "humidity_percent": 70.0,
            "pressure_hpa": 1010.0,
            "cloud_cover_percent": 50.0,
            "wind_speed_ms": 4.0,
            "wind_direction_deg": [0.0, 90.0, 180.0, 270.0],
            "precipitation_mm": 0.0,
        }
    )
    feats = compute_timeseries_features(df)
    r0 = _row(feats, "HAN", "2024-01-01 00:00+00:00")
    r90 = _row(feats, "HAN", "2024-01-01 01:00+00:00")
    assert r0["wind_u_ms"] == pytest.approx(0.0, abs=1e-9)
    assert r0["wind_v_ms"] == pytest.approx(-4.0, abs=1e-9)
    assert r90["wind_u_ms"] == pytest.approx(-4.0, abs=1e-9)
    assert r90["wind_v_ms"] == pytest.approx(0.0, abs=1e-9)


def test_hours_since_last_rain_and_gap_handling():
    hourly = _hourly("HAN", start="2024-01-01", hours=100)
    hourly["precipitation_mm"] = 0.0
    hourly.loc[20, "precipitation_mm"] = 1.2
    feats = compute_timeseries_features(hourly)
    assert _row(feats, "HAN", str(hourly.loc[20, "timestamp_utc"]))["hours_since_last_rain"] == 0.0
    assert _row(feats, "HAN", str(hourly.loc[25, "timestamp_utc"]))["hours_since_last_rain"] == 5.0
    # Capped at 72h
    assert _row(feats, "HAN", str(hourly.loc[95, "timestamp_utc"]))["hours_since_last_rain"] == 72.0

    # Dropping an hour creates NaN in trailing window touching that gap
    gapped = hourly.drop(index=50)
    gfeats = compute_timeseries_features(gapped)
    assert np.isnan(_row(gfeats, "HAN", str(hourly.loc[52, "timestamp_utc"]))["rain_past_6h_mm"])
