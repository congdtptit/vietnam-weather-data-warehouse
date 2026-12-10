import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { THEME } from '../config';
import { glass } from '../components/glass';
import { WeatherIcon } from '../components/WeatherIcon';
import { HourlyChart } from '../components/HourlyChart';
import { RainGauge } from '../components/RainGauge';
import { buildPlan, DEFAULT_PROFILE, formatLocal, PROFILE_KEY, validProfile } from '../services/activityPlanner';
import { apparentTemperatureC } from '../services/thermalComfort';
import type { HourlyForecastResponse, WeatherNowResponse } from '../types/weather';

interface HomeScreenProps {
  weather: WeatherNowResponse | null;
  hourly: HourlyForecastResponse | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onOpenPlan: () => void;
  onOpenForecast: () => void;
}

export function HomeScreen({ weather, hourly, loading, error, onRefresh, onOpenPlan, onOpenForecast }: HomeScreenProps) {
  const { width } = useWindowDimensions();
  const wide = width >= 960;
  const [hourlyMode, setHourlyMode] = useState<'list' | 'chart'>('list');
  const [profile, setProfile] = useState(DEFAULT_PROFILE);
  useEffect(() => {
    let active = true;
    void AsyncStorage.getItem(PROFILE_KEY).then(value => {
      const saved = value && { ...DEFAULT_PROFILE, ...JSON.parse(value) };
      if (active && saved && validProfile(saved)) setProfile(saved);
    }).catch(() => {});
    return () => { active = false; };
  }, []);
  const hours = hourly?.horizons;
  const plan = useMemo(() => {
    if (!hours?.length || !hourly) return null;
    const origin = Date.parse(hourly.origin_utc);
    return buildPlan(hours, profile, hourly.data_mode === 'realtime_open_meteo' ? Math.max(origin, Date.now()) : origin);
  }, [hourly, hours, profile]);

  const earliest = hours?.[0];
  const current = weather?.current;
  const feels = current ? apparentTemperatureC(current) : null;
  const localHour = Number(weather?.origin_local.slice(11, 13) ?? 12);
  const timeline = [
    ...(plan?.suggestions ?? []).map(item => ({
      ...item,
      label: { run: 'Chạy bộ', laundry: 'Phơi quần áo', picnic: 'Đi chơi ngoài trời' }[item.activity],
      icon: { run: 'walk-outline', laundry: 'shirt-outline', picnic: 'leaf-outline' }[item.activity] as keyof typeof Ionicons.glyphMap,
    })),
    ...(plan?.commutes ?? []).map(item => ({
      ...item, label: item.label === 'departure' ? 'Giờ đi' : 'Giờ về', icon: 'navigate-outline' as const,
    })),
  ].sort((a, b) => a.start - b.start);
  const windKmh = (speed: number) => `${(speed * 3.6).toFixed(0)} km/h`;
  const metrics: { label: string; value: string; icon: keyof typeof Ionicons.glyphMap; sub?: string }[] = current ? [
    { label: 'Độ ẩm', value: `${current.humidity_percent}%`, icon: 'water-outline' },
    { label: 'Áp suất', value: `${current.pressure_hpa} hPa`, icon: 'speedometer-outline' },
    { label: 'Tốc độ gió', value: windKmh(current.wind_speed_ms), icon: 'flag-outline' },
    { label: 'Độ che phủ mây', value: `${current.cloud_cover_percent}%`, icon: 'cloud-outline' },
    { label: 'Điểm sương', value: `${current.dew_point_c}°C`, icon: 'thermometer-outline' },
    { label: 'Mưa 24 giờ qua', value: `${current.rain_past_24h_mm} mm`, icon: 'rainy-outline' },
    ...(earliest?.wind_gusts_ms !== undefined
      ? [{ label: 'Gió giật', value: windKmh(earliest.wind_gusts_ms), icon: 'flag-outline' as const, sub: earliest.hour_label }] : []),
    ...(earliest?.shortwave_radiation_wm2 !== undefined
      ? [{ label: 'Bức xạ mặt trời', value: `${Math.round(earliest.shortwave_radiation_wm2)} W/m²`, icon: 'sunny-outline' as const, sub: earliest.hour_label }] : []),
    ...(wide ? [{ label: 'Mưa giờ qua', value: `${current.precipitation_last_1h_mm} mm`, icon: 'umbrella-outline' as const }] : []),
  ] : [];

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={onRefresh} tintColor={THEME.primary} />}>
      {error && <View style={styles.panel}><Text style={styles.error}>{error}</Text></View>}
      {!weather && loading && <ActivityIndicator color={THEME.primary} />}
      {weather && current && <View style={[styles.layout, wide && styles.wide]}>
        <View style={[styles.column, wide && styles.primary]}>
          <View style={styles.hero}>
            <View style={styles.heroTop}>
              <View style={styles.cityBlock}>
                <View style={styles.inline}><Ionicons name="location-outline" size={16} color={THEME.accent} />
                  <Text style={styles.city}>{weather.location.location_name}</Text></View>
                <Text style={styles.meta}>{weather.origin_local} · {weather.data_mode === 'realtime_open_meteo' ? 'Dữ liệu cập nhật' : 'Dữ liệu lịch sử'}</Text>
              </View>
            </View>
            <View pointerEvents="none" style={[styles.heroArt, wide && styles.heroArtWide]}>
              <WeatherIcon code={current.weather_code} hour={localHour} size={wide ? 145 : 101} />
            </View>
            <View style={styles.heroBottom}>
              <View style={styles.tempRow}><Text style={styles.temp}>{current.temperature_c.toFixed(1)}°</Text>
                <Text style={styles.unit}>C</Text></View>
              <View style={styles.condition}>
                <Text style={styles.heroLabel}>{current.condition_vi}</Text>
                {feels !== null && <Text style={styles.meta}>Cảm nhận {feels.toFixed(1)}°C</Text>}
                <Text style={styles.meta}>Thấp {weather.next_24h_summary.temp_min_c.toFixed(0)}° · Cao {weather.next_24h_summary.temp_max_c.toFixed(0)}°</Text>
              </View>
            </View>
            <View style={styles.heroFooter}><Ionicons name="umbrella-outline" size={17} color={THEME.accent} />
              <Text style={styles.heroFooterText}>{Math.round(weather.rain_next24h.probability_percent)}% khả năng mưa trong 24 giờ · {weather.next_24h_summary.total_predicted_rain_mm.toFixed(1)} mm dự kiến</Text></View>
          </View>
          <Text style={styles.section}>Chỉ số nổi bật</Text>
          <View style={styles.grid}>
            {metrics.map(metric =>
              <View key={metric.label} style={[styles.metric, { flexBasis: wide ? '31%' : '46%' }]}>
                <View style={styles.inline}><Ionicons name={metric.icon} size={19} color={THEME.primary} />
                  <Text style={styles.metricName}>{metric.label}</Text></View>
                <Text style={styles.metricValue}>{metric.value}</Text>
                {metric.sub && <Text style={styles.meta}>Dự báo {metric.sub}</Text>}
              </View>)}
          </View>
          <View style={styles.panel}>
            <View style={styles.panelHead}><Text style={styles.section}>Kế hoạch cá nhân</Text>
              <TouchableOpacity accessibilityRole="button" onPress={onOpenPlan} style={styles.link}><Text style={styles.linkText}>Xem chi tiết ↗</Text></TouchableOpacity></View>
            {timeline.length ? timeline.slice(0, 5).map(item => <View style={styles.planRow} key={item.label + item.start}>
              <View style={styles.iconTile}><Ionicons name={item.icon} size={17} color={THEME.primary} /></View>
              <View style={styles.planBody}><Text style={styles.heroLabel}>{item.label}</Text>
                <Text style={styles.meta}>{formatLocal(item.start)} · {Math.round(item.conditions.rainProbability * 100)}% mưa · {item.conditions.temperature.toFixed(1)}°C</Text>
                {item.warnings.some(warning => ['rain', 'heat', 'gust', 'weather_exclusion'].includes(warning)) &&
                  <Text style={styles.notice}>Cần lưu ý điều kiện thời tiết</Text>}</View>
              <Text style={styles.planScore}>{item.score.toFixed(0)}/100</Text>
            </View>) : <Text style={styles.meta}>Chưa có khung giờ phù hợp trong dự báo hiện tại.</Text>}
            <Text style={styles.meta}>{weather.next_24h_summary.temp_min_c < (profile.preferredMinC ?? 20) ? 'Có thể mang áo khoác nhẹ khi ra ngoài vào giờ mát.' : 'Chọn trang phục theo mức nhiệt bạn thấy dễ chịu.'}</Text>
          </View>
        </View>
        <View style={[styles.column, wide && styles.aside]}>
          <View style={styles.panel}>
            <View style={styles.panelHead}><Text style={styles.section}>Dự báo theo giờ</Text>
              <View style={styles.segment}>{(['list', 'chart'] as const).map(mode =>
                <TouchableOpacity key={mode} accessibilityRole="button" accessibilityState={{ selected: mode === hourlyMode }}
                  style={[styles.segmentBtn, mode === hourlyMode && styles.selected]} onPress={() => setHourlyMode(mode)}>
                  <Text style={styles.segmentText}>{mode === 'list' ? 'Danh sách' : 'Biểu đồ'}</Text>
                </TouchableOpacity>)}</View>
            </View>
            {hours?.length ? hourlyMode === 'chart'
              ? <HourlyChart title="Nhiệt độ theo giờ" unit="°C" data={hours} metric="temperature_c" showNwp={false} embedded />
              : <ScrollView style={styles.hourScroll} nestedScrollEnabled accessibilityLabel="Danh sách dự báo 24 giờ">
                {hours.map(point => <View style={styles.hour} key={point.target_utc}>
                  <WeatherIcon hour={Number(point.hour_label.slice(0, 2))} rain={point.precipitation_mm >= 0.1} size={38} />
                  <View style={styles.hourTime}><Text style={styles.heroLabel}>{point.hour_label}</Text>
                    <Text style={styles.meta}>{point.target_local.slice(8, 10)}/{point.target_local.slice(5, 7)}</Text></View>
                  <View style={styles.hourWeather}><Text style={styles.meta}>{point.precipitation_mm >= 0.1 ? 'Có mưa dự báo' : 'Ẩm ' + Math.round(point.humidity_percent) + '%'}</Text></View>
                  <Text style={styles.prob}>{Math.round(point.rain_probability * 100)}%</Text>
                  <Text style={styles.hourTemp}>{point.temperature_c.toFixed(0)}°</Text>
                </View>)}
              </ScrollView>
              : <Text style={styles.meta}>Đang chờ dự báo theo giờ.</Text>}
            <TouchableOpacity accessibilityRole="button" onPress={onOpenForecast} style={styles.link}><Text style={styles.linkText}>Xem chi tiết 24 giờ ↗</Text></TouchableOpacity>
          </View>
          <RainGauge probabilityPercent={weather.rain_next24h.probability_percent}
            alertLevel={weather.rain_next24h.alert.level} alertLabel={weather.rain_next24h.alert.label_vi}
            advice={weather.rain_next24h.alert.advice_vi} drivers={weather.rain_next24h.drivers_vi}
            modelLabel={weather.rain_next24h.model_name + ' ' + weather.rain_next24h.model_version} />
        </View>
      </View>}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 14, paddingBottom: 26 },
  layout: { gap: 20 },
  wide: { flexDirection: 'row', alignItems: 'flex-start' },
  column: { gap: 15, minWidth: 0 },
  primary: { flex: 58 },
  aside: { flex: 42 },
  hero: { ...glass, backgroundColor: THEME.hero, padding: 18, gap: 9, position: 'relative' },
  heroTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  cityBlock: { flex: 1, paddingTop: 5, paddingRight: 67, gap: 6 },
  heroArt: { position: 'absolute', right: 3, top: 6 },
  heroArtWide: { right: 12, top: 5 },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  city: { fontSize: 21, fontWeight: '800', color: THEME.text, flexShrink: 1 },
  heroBottom: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 11, marginTop: 17 },
  tempRow: { flexDirection: 'row', alignItems: 'flex-start' },
  temp: { color: THEME.text, fontSize: 66, lineHeight: 76, fontWeight: '800', letterSpacing: -4 },
  unit: { color: THEME.textMuted, fontSize: 24, marginTop: 10, fontWeight: '600' },
  condition: { gap: 4, flexShrink: 1 },
  heroLabel: { color: THEME.text, fontSize: 14, fontWeight: '700' },
  meta: { color: THEME.textMuted, fontSize: 12, lineHeight: 18 },
  heroFooter: { borderTopWidth: 1, borderTopColor: THEME.border, paddingTop: 11, marginTop: 6, flexDirection: 'row', alignItems: 'center', gap: 8 },
  heroFooterText: { color: THEME.text, flex: 1, fontSize: 12, lineHeight: 17 },
  section: { color: THEME.text, fontSize: 17, fontWeight: '800' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  metric: { ...glass, flexGrow: 1, minWidth: 0, padding: 12, gap: 5 },
  metricName: { color: THEME.textMuted, fontSize: 12, fontWeight: '600', flexShrink: 1 },
  metricValue: { color: THEME.text, fontSize: 23, fontWeight: '800' },
  panel: { ...glass, padding: 14, gap: 10 },
  panelHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
  segment: { flexDirection: 'row', gap: 4, backgroundColor: THEME.surfaceAlt, padding: 4, borderRadius: 12 },
  segmentBtn: { paddingHorizontal: 8, paddingVertical: 8, borderRadius: 9 },
  selected: { backgroundColor: THEME.hero },
  segmentText: { color: THEME.text, fontSize: 12, fontWeight: '600' },
  hourScroll: { maxHeight: 430, flexGrow: 0 },
  hour: { flexDirection: 'row', alignItems: 'center', minHeight: 48, borderBottomWidth: 1, borderBottomColor: THEME.border, gap: 5 },
  hourTime: { minWidth: 45 },
  hourWeather: { flex: 1, minWidth: 0 },
  prob: { color: THEME.rain, minWidth: 35, fontSize: 12, fontWeight: '700' },
  hourTemp: { color: THEME.text, minWidth: 33, fontSize: 17, fontWeight: '800' },
  link: { alignSelf: 'flex-start', paddingVertical: 7 },
  linkText: { color: THEME.primary, fontSize: 12, fontWeight: '800' },
  iconTile: { width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: THEME.surfaceAlt },
  planRow: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  planBody: { flex: 1 },
  planScore: { color: THEME.accent, fontWeight: '700', fontSize: 12 },
  notice: { color: THEME.warning, fontSize: 12, lineHeight: 17 },
  error: { color: THEME.danger, fontSize: 13 },
});
