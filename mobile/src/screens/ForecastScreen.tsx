import React, { useState } from 'react';
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { THEME } from '../config';
import { HourlyChart } from '../components/HourlyChart';
import { glass } from '../components/glass';
import { HourlyForecastResponse } from '../types/weather';

interface ForecastScreenProps {
  hourly: HourlyForecastResponse | null;
  loading: boolean;
  onRefresh: () => void;
}

export const ForecastScreen: React.FC<ForecastScreenProps> = ({
  hourly,
  loading,
  onRefresh,
}) => {
  const [showNwp, setShowNwp] = useState(true);

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={loading} onRefresh={onRefresh} tintColor={THEME.primary} />
      }
    >
      {!hourly ? (
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color={THEME.primary} />
          <Text style={styles.muted}>Đang tải dự báo chi tiết 24 giờ...</Text>
        </View>
      ) : (
        <>
          <View style={styles.headerCard}>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>
                Dự báo chuỗi thời gian 24 giờ · {hourly.location.location_name}
              </Text>
              <Text style={styles.sub}>
                Gốc dự báo: {hourly.origin_local} (VN) · {hourly.model_name} {hourly.model_version}
              </Text>
            </View>
            <View style={styles.switchRow}>
              <Text style={styles.switchLabel}>NWP</Text>
              <Switch
                value={showNwp}
                onValueChange={setShowNwp}
                trackColor={{ false: THEME.border, true: THEME.primary }}
                thumbColor={THEME.text}
              />
            </View>
          </View>

          <HourlyChart
            title="Nhiệt độ dự báo 24h"
            unit="°C"
            data={hourly.horizons}
            metric="temperature_c"
            showNwp={showNwp}
            color={THEME.warm}
          />

          <HourlyChart
            title="Xác suất mưa theo từng giờ"
            unit="%"
            data={hourly.horizons}
            metric="rain_probability"
            showNwp={false}
            color={THEME.rain}
          />

          <HourlyChart
            title="Độ ẩm tương đối 24h"
            unit="%"
            data={hourly.horizons}
            metric="humidity_percent"
            showNwp={showNwp}
            color={THEME.primary}
          />
          <HourlyChart title="Lượng mưa theo từng giờ" unit="mm" data={hourly.horizons}
            metric="precipitation_mm" showNwp={showNwp} />
          <HourlyChart title="Tốc độ gió" unit="m/s" data={hourly.horizons} metric="wind_speed_ms" showNwp={false} />
          <HourlyChart title="Gió giật" unit="m/s" data={hourly.horizons} metric="wind_gusts_ms" showNwp={false} />
          <HourlyChart title="Bức xạ mặt trời" unit="W/m²" data={hourly.horizons}
            metric="shortwave_radiation_wm2" color={THEME.warm} showNwp={false} />

          {/* Detailed 24-hour table */}
          <View style={styles.tableCard}>
            <Text style={styles.tableTitle}>Bảng dự báo chi tiết từng giờ (t+1h → t+24h)</Text>
            <View style={styles.tableHeader}>
              <Text style={[styles.colH, { flex: 1.1 }]}>Giờ (VN)</Text>
              <Text style={styles.colH}>Nhiệt</Text>
              <Text style={styles.colH}>Ẩm</Text>
              <Text style={styles.colH}>XS Mưa</Text>
              <Text style={styles.colH}>Lượng</Text>
            </View>
            {hourly.horizons.map((pt) => (
              <View key={pt.horizon_hours} style={styles.tableRow}>
                <Text style={[styles.colVal, { flex: 1.1, color: THEME.primary }]}>
                  +{pt.horizon_hours}h ({pt.hour_label})
                </Text>
                <Text style={styles.colVal}>{pt.temperature_c.toFixed(1)}°</Text>
                <Text style={styles.colVal}>{pt.humidity_percent.toFixed(0)}%</Text>
                <Text style={[styles.colVal, { color: THEME.rain }]}>
                  {Math.round(pt.rain_probability * 100)}%
                </Text>
                <Text style={styles.colVal}>{pt.precipitation_mm.toFixed(2)}</Text>
              </View>
            ))}
          </View>
        </>
      )}
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 14, paddingBottom: 32 },
  centerBox: { paddingVertical: 48, alignItems: 'center', gap: 10 },
  muted: { color: THEME.textMuted, fontSize: 13 },
  headerCard: {
    ...glass,
    flexDirection: 'row',
    alignItems: 'center',
    padding: 14,
    marginBottom: 14,
    gap: 10,
  },
  title: { color: THEME.text, fontSize: 15.5, fontWeight: '700' },
  sub: { color: THEME.textMuted, fontSize: 11.5, marginTop: 3 },
  switchRow: { alignItems: 'center' },
  switchLabel: { color: THEME.textMuted, fontSize: 10.5, marginBottom: 2 },
  tableCard: {
    ...glass,
    padding: 14,
  },
  tableTitle: { color: THEME.text, fontSize: 15, fontWeight: '700', marginBottom: 10 },
  tableHeader: {
    flexDirection: 'row',
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: THEME.border,
  },
  tableRow: {
    flexDirection: 'row',
    paddingVertical: 7,
    borderBottomWidth: 1,
    borderBottomColor: THEME.border,
  },
  colH: { flex: 0.75, color: THEME.textMuted, fontSize: 11.5, fontWeight: '700' },
  colVal: { flex: 0.75, color: THEME.text, fontSize: 12.5 },
});
