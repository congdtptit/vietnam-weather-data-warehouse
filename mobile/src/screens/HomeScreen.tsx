import React from 'react';
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { THEME } from '../config';
import { RainGauge } from '../components/RainGauge';
import { HourlyForecastResponse, LocationInfo, WeatherNowResponse } from '../types/weather';

interface HomeScreenProps {
  locations: LocationInfo[];
  selectedCode: string;
  onSelectLocation: (code: string) => void;
  onLocateGps: () => void;
  locatingGps: boolean;
  weather: WeatherNowResponse | null;
  hourly: HourlyForecastResponse | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
}

export const HomeScreen: React.FC<HomeScreenProps> = ({
  locations,
  selectedCode,
  onSelectLocation,
  onLocateGps,
  locatingGps,
  weather,
  hourly,
  loading,
  error,
  onRefresh,
}) => {
  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={loading} onRefresh={onRefresh} tintColor={THEME.primary} />
      }
    >
      {/* Location selector pills + GPS button */}
      <View style={styles.locHeader}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.pillRow}>
          {locations.map((loc) => {
            const active = loc.location_code === selectedCode;
            return (
              <TouchableOpacity
                key={loc.location_code}
                onPress={() => onSelectLocation(loc.location_code)}
                style={[styles.pill, active && styles.pillActive]}
              >
                <Text style={[styles.pillText, active && styles.pillTextActive]}>
                  {loc.province}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
        <TouchableOpacity style={styles.gpsBtn} onPress={onLocateGps} disabled={locatingGps}>
          {locatingGps ? (
            <ActivityIndicator size="small" color={THEME.primary} />
          ) : (
            <Ionicons name="locate" size={18} color={THEME.primary} />
          )}
        </TouchableOpacity>
      </View>

      {error && (
        <View style={styles.errorBox}>
          <Text style={styles.errorTitle}>Không kết nối được API</Text>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      )}

      {!weather && loading && (
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color={THEME.primary} />
          <Text style={styles.loadingText}>Đang chạy mô hình Time Series...</Text>
        </View>
      )}

      {weather && (
        <>
          {/* Hero current conditions card */}
          <View style={styles.heroCard}>
            <View style={styles.heroTop}>
              <View>
                <Text style={styles.cityName}>{weather.location.location_name}</Text>
                <Text style={styles.metaText}>
                  Cập nhật: {weather.origin_local} (VN) ·{' '}
                  {weather.data_mode === 'realtime_open_meteo' ? 'Real-time' : 'DW Offline'}
                </Text>
              </View>
              <View style={styles.modeTag}>
                <Text style={styles.modeTagText}>{weather.location.location_code}</Text>
              </View>
            </View>

            <View style={styles.heroTempRow}>
              <Text style={styles.tempBig}>{weather.current.temperature_c.toFixed(1)}°</Text>
              <View style={styles.heroRight}>
                <Text style={styles.conditionText}>{weather.current.condition_vi}</Text>
                <Text style={styles.rangeText}>
                  24h tới: {weather.next_24h_summary.temp_min_c.toFixed(0)}° /{' '}
                  {weather.next_24h_summary.temp_max_c.toFixed(0)}°C
                </Text>
                <Text style={styles.rangeText}>
                  Mưa dự kiến 24h: ~{weather.next_24h_summary.total_predicted_rain_mm.toFixed(1)} mm
                </Text>
              </View>
            </View>

            <View style={styles.metricGrid}>
              <MetricTile label="Độ ẩm" value={`${weather.current.humidity_percent}%`} />
              <MetricTile label="Áp suất" value={`${weather.current.pressure_hpa} hPa`} />
              <MetricTile label="Gió" value={`${weather.current.wind_speed_ms} m/s`} />
              <MetricTile label="Mây" value={`${weather.current.cloud_cover_percent}%`} />
              <MetricTile label="Điểm sương" value={`${weather.current.dew_point_c}°C`} />
              <MetricTile label="Mưa 24h qua" value={`${weather.current.rain_past_24h_mm} mm`} />
            </View>
          </View>

          {/* RainNext24h Time Series AI Gauge */}
          <RainGauge
            probabilityPercent={weather.rain_next24h.probability_percent}
            alertLevel={weather.rain_next24h.alert.level}
            alertLabel={weather.rain_next24h.alert.label_vi}
            advice={weather.rain_next24h.alert.advice_vi}
            drivers={weather.rain_next24h.drivers_vi}
            modelLabel={`${weather.rain_next24h.model_name} ${weather.rain_next24h.model_version}`}
          />

          {/* Quick next-12h horizontal strip */}
          {hourly && hourly.horizons.length > 0 && (
            <View style={styles.stripCard}>
              <Text style={styles.sectionTitle}>Diễn biến nhanh 12 giờ tới</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                {hourly.horizons.slice(0, 12).map((pt) => (
                  <View key={pt.horizon_hours} style={styles.hourCell}>
                    <Text style={styles.hourLabel}>{pt.hour_label}</Text>
                    <Text style={styles.hourTemp}>{pt.temperature_c.toFixed(0)}°</Text>
                    <Text style={styles.hourRain}>
                      {Math.round(pt.rain_probability * 100)}%
                    </Text>
                    <Text style={styles.hourMm}>{pt.precipitation_mm.toFixed(1)}mm</Text>
                  </View>
                ))}
              </ScrollView>
            </View>
          )}
        </>
      )}
    </ScrollView>
  );
};

const MetricTile: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <View style={styles.tile}>
    <Text style={styles.tileLabel}>{label}</Text>
    <Text style={styles.tileVal}>{value}</Text>
  </View>
);

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: THEME.bg },
  content: { padding: 14, paddingBottom: 32 },
  locHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: 12, gap: 8 },
  pillRow: { flex: 1 },
  pill: {
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: THEME.surface,
    borderWidth: 1,
    borderColor: THEME.border,
    marginRight: 8,
  },
  pillActive: { backgroundColor: THEME.primary, borderColor: THEME.primary },
  pillText: { color: THEME.textMuted, fontSize: 13, fontWeight: '600' },
  pillTextActive: { color: '#0B1220', fontWeight: '700' },
  gpsBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: THEME.surface,
    borderWidth: 1,
    borderColor: THEME.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorBox: {
    backgroundColor: '#3B1822',
    borderColor: THEME.danger,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    marginBottom: 12,
  },
  errorTitle: { color: THEME.danger, fontWeight: '700', marginBottom: 4 },
  errorText: { color: THEME.text, fontSize: 12.5 },
  centerBox: { paddingVertical: 48, alignItems: 'center', gap: 10 },
  loadingText: { color: THEME.textMuted, fontSize: 13 },
  heroCard: {
    backgroundColor: THEME.surface,
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: THEME.border,
    marginBottom: 14,
  },
  heroTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  cityName: { color: THEME.text, fontSize: 21, fontWeight: '800' },
  metaText: { color: THEME.textMuted, fontSize: 11.5, marginTop: 2 },
  modeTag: {
    backgroundColor: THEME.surfaceAlt,
    borderRadius: 8,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderWidth: 1,
    borderColor: THEME.border,
  },
  modeTagText: { color: THEME.primary, fontWeight: '700', fontSize: 12 },
  heroTempRow: { flexDirection: 'row', alignItems: 'center', marginVertical: 14, gap: 18 },
  tempBig: { color: THEME.text, fontSize: 54, fontWeight: '800', letterSpacing: -1 },
  heroRight: { flex: 1 },
  conditionText: { color: THEME.primary, fontSize: 16, fontWeight: '700', marginBottom: 4 },
  rangeText: { color: THEME.textMuted, fontSize: 13, marginTop: 2 },
  metricGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 4,
  },
  tile: {
    width: '31%',
    backgroundColor: THEME.surfaceAlt,
    borderRadius: 10,
    padding: 9,
  },
  tileLabel: { color: THEME.textMuted, fontSize: 11 },
  tileVal: { color: THEME.text, fontSize: 14, fontWeight: '700', marginTop: 2 },
  stripCard: {
    backgroundColor: THEME.surface,
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: THEME.border,
  },
  sectionTitle: { color: THEME.text, fontSize: 15, fontWeight: '700', marginBottom: 10 },
  hourCell: {
    backgroundColor: THEME.surfaceAlt,
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 11,
    alignItems: 'center',
    marginRight: 8,
    minWidth: 62,
  },
  hourLabel: { color: THEME.textMuted, fontSize: 11.5 },
  hourTemp: { color: THEME.text, fontSize: 16, fontWeight: '700', marginVertical: 4 },
  hourRain: { color: THEME.rain, fontSize: 12, fontWeight: '700' },
  hourMm: { color: THEME.textMuted, fontSize: 10.5, marginTop: 2 },
});
