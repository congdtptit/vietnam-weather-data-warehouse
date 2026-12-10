export interface LocationInfo {
  location_code: string;
  location_name: string;
  province: string;
  latitude: number;
  longitude: number;
  elevation_m: number | null;
  nearest_distance_km?: number | null;
}

export interface WeatherNowResponse {
  location: LocationInfo;
  data_mode: string;
  source_note: string;
  origin_utc: string;
  origin_local: string;
  current: {
    temperature_c: number;
    dew_point_c: number;
    humidity_percent: number;
    pressure_hpa: number;
    cloud_cover_percent: number;
    wind_speed_ms: number;
    precipitation_last_1h_mm: number;
    rain_past_24h_mm: number;
    weather_code: number | null;
    condition_vi: string;
  };
  rain_next24h: {
    model_name: string;
    model_version: string;
    probability: number;
    probability_percent: number;
    predicted_rain: boolean;
    predicted_rain_recall_mode: boolean;
    threshold_f1: number;
    threshold_recall: number;
    alert: {
      level: 'low' | 'watch' | 'moderate' | 'high';
      label_vi: string;
      advice_vi: string;
    };
    drivers_vi: string[];
  };
  next_24h_summary: {
    temp_min_c: number;
    temp_max_c: number;
    peak_rain_prob_percent: number;
    total_predicted_rain_mm: number;
  };
}

export interface HourlyPoint {
  horizon_hours: number;
  target_utc: string;
  target_local: string;
  hour_label: string;
  temperature_c: number;
  humidity_percent: number;
  rain_probability: number;
  precipitation_mm: number;
  wind_speed_ms?: number;
  wind_gusts_ms?: number;
  shortwave_radiation_wm2?: number;
  nwp_temperature_c: number | null;
  nwp_humidity_percent: number | null;
  nwp_precipitation_mm: number | null;
}

export interface HourlyForecastResponse {
  location: LocationInfo;
  model_name: string;
  model_version: string;
  data_mode: string;
  origin_utc: string;
  origin_local: string;
  horizons: HourlyPoint[];
  activity_weather_model?: { name: string; version: string; input_source: string } | null;
}

export interface NorthernMapPoint extends LocationInfo {
  temperature_c: number;
  humidity_percent: number;
  rain_past_24h_mm: number;
  rain_next24h_probability: number;
  rain_next24h_percent: number;
  alert_level: 'low' | 'watch' | 'moderate' | 'high';
  alert_label_vi: string;
}

export interface NorthernMapResponse {
  data_mode: string;
  origin_utc: string;
  origin_local: string;
  points: NorthernMapPoint[];
}

export interface ClimateAnomalyResponse {
  location_code: string;
  local_month: number;
  baseline_period: string;
  current_temp_c: number | null;
  historical_month_mean_temp_c: number | null;
  temp_anomaly_c: number | null;
  historical_month_min_c: number | null;
  historical_month_max_c: number | null;
  mean_monthly_rain_mm: number | null;
  mean_rainy_days: number | null;
  mean_hot_days: number | null;
  years_covered: number;
  monthly_climatology: Array<{
    month: number;
    mean_temp_c: number | null;
    mean_rain_mm: number | null;
    mean_rainy_days: number | null;
  }>;
}

export interface ModelComparisonResponse {
  registered_models: Array<{
    model_key: number;
    model_name: string;
    model_version: string;
    algorithm: string;
    feature_version: string;
    probability_threshold: number;
    horizon_hours: number;
    validation_f1: number | null;
    test_precision: number | null;
    test_recall: number | null;
    test_f1: number | null;
    availability_note: string;
  }>;
  rain_next24h_lgbm_detail: {
    probabilistic_metrics?: {
      roc_auc: number;
      pr_auc: number;
      brier_score: number;
    };
    by_prior_24h_rain?: Record<
      string,
      { windows: number; precision: number; recall: number; f1: number }
    >;
  } | null;
  hourly_24h_detail: {
    test_mean_24h?: {
      temp_mae_c: number;
      persist_temp_mae_c: number;
      humidity_mae_pct: number;
      persist_humidity_mae_pct: number;
      rain_pr_auc: number;
      precip_mae_mm: number;
    };
    key_horizons?: Record<
      string,
      {
        temp_mae_c: number;
        persist_temp_mae_c: number;
        humidity_mae_pct: number;
        rain_pr_auc: number;
      }
    >;
  } | null;
}
