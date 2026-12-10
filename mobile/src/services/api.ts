import {
  ClimateAnomalyResponse,
  HourlyForecastResponse,
  LocationInfo,
  ModelComparisonResponse,
  NorthernMapResponse,
  WeatherNowResponse,
} from '../types/weather';

async function fetchJson<T>(baseUrl: string, path: string): Promise<T> {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const resp = await fetch(`${cleanBase}${path}`, { signal: controller.signal });
    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`HTTP ${resp.status}: ${text.slice(0, 140)}`);
    }
    return (await resp.json()) as T;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`Hết thời gian kết nối tới API (${cleanBase}).`);
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

export const weatherApi = {
  getLocations: (baseUrl: string) =>
    fetchJson<{ locations: LocationInfo[] }>(baseUrl, '/api/v1/locations'),
  getWeatherNow: (
    baseUrl: string,
    params: { location?: string; lat?: number; lon?: number; refresh?: boolean }
  ) => {
    const q = new URLSearchParams();
    if (params.location) q.set('location', params.location);
    if (params.lat !== undefined && params.lon !== undefined) {
      q.set('lat', String(params.lat));
      q.set('lon', String(params.lon));
    }
    if (params.refresh) q.set('refresh', 'true');
    return fetchJson<WeatherNowResponse>(baseUrl, `/api/v1/weather/now?${q.toString()}`);
  },
  getHourlyForecast: (baseUrl: string, location: string, refresh = false) =>
    fetchJson<HourlyForecastResponse>(
      baseUrl,
      `/api/v1/forecast/hourly?location=${encodeURIComponent(location)}&refresh=${refresh}`
    ),
  getNorthernMap: (baseUrl: string, refresh = false) =>
    fetchJson<NorthernMapResponse>(baseUrl, `/api/v1/map/northern?refresh=${refresh}`),
  getClimateAnomaly: (baseUrl: string, location: string) =>
    fetchJson<ClimateAnomalyResponse>(
      baseUrl,
      `/api/v1/climate/anomaly?location=${encodeURIComponent(location)}`
    ),
  getModelComparison: (baseUrl: string) =>
    fetchJson<ModelComparisonResponse>(baseUrl, '/api/v1/models/compare'),
};
