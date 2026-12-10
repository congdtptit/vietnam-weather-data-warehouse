import type { HourlyPoint } from '../types/weather';

export function apparentTemperatureC(point: Pick<HourlyPoint, 'temperature_c' | 'humidity_percent' | 'wind_speed_ms'>): number | null {
  const { temperature_c: t, humidity_percent: rh, wind_speed_ms: wind } = point;
  if (wind === undefined || ![t, rh, wind].every(Number.isFinite)) return null;
  const vaporPressure = rh / 100 * 6.105 * Math.exp(17.27 * t / (237.7 + t));
  return t + 0.33 * vaporPressure - 0.70 * wind - 4;
}

export function heatIndexC(temperature: number, humidity: number): number | null {
  const t = temperature * 1.8 + 32;
  const rh = humidity;
  // Restrict display to the warm, humid range used by the NWS chart.
  if (!Number.isFinite(t) || !Number.isFinite(rh) || t < 80 || t > 110 || rh < 40 || rh > 100) return null;
  const simple = 0.5 * (t + 61 + (t - 68) * 1.2 + rh * 0.094);
  if ((simple + t) / 2 < 80) return null;
  let hi = -42.379 + 2.04901523 * t + 10.14333127 * rh - 0.22475541 * t * rh
    - 0.00683783 * t ** 2 - 0.05481717 * rh ** 2 + 0.00122874 * t ** 2 * rh
    + 0.00085282 * t * rh ** 2 - 0.00000199 * t ** 2 * rh ** 2;
  if (rh > 85 && t <= 87) hi += (rh - 85) / 10 * (87 - t) / 5;
  return (hi - 32) / 1.8;
}
