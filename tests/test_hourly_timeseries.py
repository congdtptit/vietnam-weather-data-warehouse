"""Unit tests for scripts/train_hourly_timeseries.py (target alignment and split purging)."""

import numpy as np
import pandas as pd
from train_hourly_timeseries import build_multi_horizon_targets, split_mask_with_purge


def test_multi_horizon_targets_and_persistence_alignment():
    ts = pd.date_range("2024-01-01", periods=60, freq="h", tz="UTC")
    df = pd.DataFrame(
        {
            "location_code": "HAN",
            "timestamp_utc": ts,
            "temperature_c": np.arange(60, dtype=float),
            "humidity_percent": 50.0 + np.arange(60, dtype=float) * 0.5,
            "precipitation_mm": np.where(np.arange(60) == 30, 2.5, 0.0),
        }
    )
    targets = build_multi_horizon_targets(df, horizons=(1, 6, 24))
    row = targets[targets["origin_utc"] == ts[24]].iloc[0]
    assert row["target_temp_h1"] == 25.0
    assert row["target_temp_h6"] == 30.0
    assert row["target_temp_h24"] == 48.0
    assert row["target_precip_h6"] == 2.5
    # Diurnal persistence for t=24, h=1 -> value at t + 1 - 24 = hour 1
    assert row["persist_temp_h1"] == 1.0
    # Diurnal persistence for t=24, h=24 -> value at t + 24 - 24 = hour 24
    assert row["persist_temp_h24"] == 24.0


def test_split_mask_purges_boundary_crossing_horizons():
    origins = pd.Series(pd.date_range("2023-12-30 22:00", periods=6, freq="h", tz="UTC"))
    start = pd.Timestamp("2023-01-01", tz="UTC")
    end = pd.Timestamp("2024-01-01", tz="UTC")
    mask = split_mask_with_purge(origins, start, end, max_h=24)
    # 2023-12-30 22:00 + 24h = 2023-12-31 22:00 (< 2024-01-01) -> True
    # 2023-12-30 23:00 + 24h = 2023-12-31 23:00 (< 2024-01-01) -> True
    # 2023-12-31 00:00 + 24h = 2024-01-01 00:00 (== end, excluded) -> False
    assert mask.tolist() == [True, True, False, False, False, False]
