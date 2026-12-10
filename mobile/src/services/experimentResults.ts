// Display snapshot from outputs/activity_weather/report.json and outputs/rain_feature_ablation/report.json.
export const experimentResults = {
  "hanoi2026": {
    "wind_speed_ms": {
      "mae": 0.6826,
      "rmse": 0.8869,
      "r2": 0.2991,
      "daily_persistence_mae": 0.8374,
      "persistence_mae": 0.8896,
      "month_hour_mean_mae": 0.7897,
      "mae_h1": 0.4864,
      "mae_h24": 0.7196
    },
    "wind_gusts_ms": {
      "mae": 1.2422,
      "rmse": 1.5975,
      "r2": 0.4353,
      "daily_persistence_mae": 1.5358,
      "persistence_mae": 1.919,
      "month_hour_mean_mae": 1.4561,
      "mae_h1": 0.9132,
      "mae_h24": 1.3183
    },
    "shortwave_radiation_wm2": {
      "mae": 46.7585,
      "rmse": 89.8241,
      "r2": 0.8702,
      "daily_persistence_mae": 54.7566,
      "persistence_mae": 232.0015,
      "month_hour_mean_mae": 61.6,
      "mae_h1": 37.4837,
      "mae_h24": 52.8455
    }
  },
  "rain2025": {
    "rain_only": {
      "prAuc": 0.8534,
      "f1": 0.7725456933347926,
      "dryRecall": 0.1492
    },
    "without_rain": {
      "prAuc": 0.8726,
      "f1": 0.7986514890945323,
      "dryRecall": 0.4287
    },
    "all_features": {
      "prAuc": 0.8894,
      "f1": 0.80511781169431,
      "dryRecall": 0.3403
    }
  },
  "fullGain": [
    [
      "rain_past_12h_mm",
      0.284545
    ],
    [
      "hours_since_last_rain",
      0.09686
    ],
    [
      "region_locations_raining_now",
      0.075665
    ]
  ]
} as const;
