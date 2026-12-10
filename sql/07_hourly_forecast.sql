-- ==============================================================================
-- 07_hourly_forecast.sql: Multi-horizon 24-hour forecast fact, evaluation view,
-- and isolated real-time snapshot staging table.
--
-- Idempotent migration; safe to apply to an existing weather_dwh and to rerun.
-- Preserves all historical observation/prediction tables and OLAP cubes unchanged.
--
-- Grain of fact_weather_forecast_hourly:
--   one model x one research location x one UTC forecast origin x one UTC target hour
--   x forecast_mode ('retrospective' or 'realtime').
-- ==============================================================================

CREATE TABLE IF NOT EXISTS fact_weather_forecast_hourly (
    forecast_id BIGSERIAL PRIMARY KEY,
    model_key INT NOT NULL REFERENCES dim_model(model_key),
    location_key INT NOT NULL REFERENCES dim_location(location_key),
    origin_utc TIMESTAMPTZ NOT NULL,
    target_utc TIMESTAMPTZ NOT NULL,
    horizon_hours SMALLINT NOT NULL,
    forecast_mode VARCHAR(20) NOT NULL DEFAULT 'retrospective',
    temperature_c_pred NUMERIC(5, 2),
    humidity_percent_pred NUMERIC(5, 2),
    precipitation_mm_pred NUMERIC(6, 2),
    rain_probability NUMERIC(5, 4),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_fwfh_grain UNIQUE (
        model_key, location_key, origin_utc, target_utc, forecast_mode
    ),
    CONSTRAINT ck_fwfh_horizon_range CHECK (horizon_hours BETWEEN 1 AND 168),
    CONSTRAINT ck_fwfh_horizon_match CHECK (
        target_utc - origin_utc = horizon_hours * INTERVAL '1 hour'
    ),
    CONSTRAINT ck_fwfh_mode CHECK (forecast_mode IN ('retrospective', 'realtime')),
    CONSTRAINT ck_fwfh_humidity CHECK (
        humidity_percent_pred IS NULL OR humidity_percent_pred BETWEEN 0 AND 100
    ),
    CONSTRAINT ck_fwfh_precip CHECK (
        precipitation_mm_pred IS NULL OR precipitation_mm_pred >= 0
    ),
    CONSTRAINT ck_fwfh_rain_prob CHECK (
        rain_probability IS NULL OR rain_probability BETWEEN 0 AND 1
    )
);

CREATE INDEX IF NOT EXISTS idx_fwfh_model
    ON fact_weather_forecast_hourly(model_key);

CREATE INDEX IF NOT EXISTS idx_fwfh_location_origin
    ON fact_weather_forecast_hourly(location_key, forecast_mode, origin_utc DESC);

CREATE INDEX IF NOT EXISTS idx_fwfh_target
    ON fact_weather_forecast_hourly(location_key, target_utc);

-- Compare multi-horizon hourly predictions against Open-Meteo historical observations
CREATE OR REPLACE VIEW vw_hourly_forecast_vs_actual AS
SELECT
    f.forecast_id,
    m.model_name,
    m.model_version,
    f.forecast_mode,
    l.location_code,
    l.location_name,
    f.origin_utc,
    (f.origin_utc AT TIME ZONE 'Asia/Ho_Chi_Minh') AS origin_local,
    f.target_utc,
    (f.target_utc AT TIME ZONE 'Asia/Ho_Chi_Minh') AS target_local,
    f.horizon_hours,
    f.temperature_c_pred,
    o.temperature_c AS temperature_c_actual,
    (f.temperature_c_pred - o.temperature_c) AS temperature_error_c,
    f.humidity_percent_pred,
    o.humidity_percent AS humidity_percent_actual,
    (f.humidity_percent_pred - o.humidity_percent) AS humidity_error_percent,
    f.precipitation_mm_pred,
    o.precipitation_mm AS precipitation_mm_actual,
    f.rain_probability,
    CASE
        WHEN o.precipitation_mm IS NULL THEN NULL
        ELSE o.precipitation_mm >= 0.1
    END AS actual_rain_hour
FROM fact_weather_forecast_hourly f
JOIN dim_model m ON m.model_key = f.model_key
JOIN dim_location l ON l.location_key = f.location_key
LEFT JOIN dim_source s ON s.source_name = m.label_source
LEFT JOIN fact_weather_observation o
    ON o.location_key = f.location_key
   AND o.source_key = s.source_key
   AND o.timestamp_utc = f.target_utc;

-- Isolated real-time ingestion snapshot table (never mixed with historical fact_weather_observation)
CREATE TABLE IF NOT EXISTS stg_realtime_weather_hourly (
    location_key INT NOT NULL REFERENCES dim_location(location_key),
    timestamp_utc TIMESTAMPTZ NOT NULL,
    source_name VARCHAR(50) NOT NULL DEFAULT 'Open-Meteo-Forecast',
    temperature_c NUMERIC(5, 2),
    dew_point_c NUMERIC(5, 2),
    humidity_percent NUMERIC(5, 2),
    pressure_hpa NUMERIC(6, 2),
    precipitation_mm NUMERIC(6, 2),
    wind_speed_ms NUMERIC(5, 2),
    wind_direction_deg NUMERIC(5, 1),
    cloud_cover_percent NUMERIC(5, 2),
    weather_code SMALLINT,
    is_forecast BOOLEAN NOT NULL DEFAULT FALSE,
    fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT pk_stg_realtime_weather PRIMARY KEY (location_key, timestamp_utc, source_name)
);

CREATE INDEX IF NOT EXISTS idx_stg_realtime_ts
    ON stg_realtime_weather_hourly(location_key, timestamp_utc DESC);
