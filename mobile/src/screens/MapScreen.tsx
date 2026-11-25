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
import { THEME } from '../config';
import { NorthernMapCard } from '../components/NorthernMapCard';
import { NorthernMapPoint, NorthernMapResponse } from '../types/weather';

interface MapScreenProps {
  mapData: NorthernMapResponse | null;
  selectedCode: string;
  onSelectLocation: (code: string) => void;
  loading: boolean;
  onRefresh: () => void;
}

const ALERT_COLORS: Record<NorthernMapPoint['alert_level'], string> = {
  low: THEME.success,
  watch: THEME.primary,
  moderate: THEME.warning,
  high: THEME.danger,
};

export const MapScreen: React.FC<MapScreenProps> = ({
  mapData,
  selectedCode,
  onSelectLocation,
  loading,
  onRefresh,
}) => {
  const sortedPoints = mapData
    ? [...mapData.points].sort((a, b) => b.rain_next24h_percent - a.rain_next24h_percent)
    : [];

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={loading} onRefresh={onRefresh} tintColor={THEME.primary} />
      }
    >
      {!mapData ? (
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color={THEME.primary} />
          <Text style={styles.muted}>Đang tải bản đồ 8 điểm miền Bắc...</Text>
        </View>
      ) : (
        <>
          <NorthernMapCard
            points={mapData.points}
            selectedCode={selectedCode}
            onSelect={onSelectLocation}
          />

          <View style={styles.listCard}>
            <Text style={styles.title}>Xếp hạng nguy cơ mưa 24h (8 tỉnh/thành)</Text>
            <Text style={styles.sub}>Gốc: {mapData.origin_local} (VN)</Text>

            {sortedPoints.map((pt) => {
              const color = ALERT_COLORS[pt.alert_level];
              const isSelected = pt.location_code === selectedCode;
              return (
                <TouchableOpacity
                  key={pt.location_code}
                  style={[styles.row, isSelected && styles.rowSelected]}
                  onPress={() => onSelectLocation(pt.location_code)}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={styles.locName}>
                      {pt.location_name}{' '}
                      <Text style={styles.codeTag}>({pt.location_code})</Text>
                    </Text>
                    <Text style={styles.locSub}>
                      {pt.temperature_c.toFixed(1)}°C · Ẩm {pt.humidity_percent}% · Mưa 24h qua:{' '}
                      {pt.rain_past_24h_mm} mm
                    </Text>
                  </View>
                  <View style={styles.rightCol}>
                    <Text style={[styles.probText, { color }]}>
                      {pt.rain_next24h_percent.toFixed(0)}%
                    </Text>
                    <Text style={[styles.alertMini, { color }]}>{pt.alert_label_vi}</Text>
                  </View>
                </TouchableOpacity>
              );
            })}
          </View>
        </>
      )}
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: THEME.bg },
  content: { padding: 14, paddingBottom: 32 },
  centerBox: { paddingVertical: 48, alignItems: 'center', gap: 10 },
  muted: { color: THEME.textMuted, fontSize: 13 },
  listCard: {
    backgroundColor: THEME.surface,
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: THEME.border,
  },
  title: { color: THEME.text, fontSize: 15, fontWeight: '700' },
  sub: { color: THEME.textMuted, fontSize: 11.5, marginTop: 2, marginBottom: 10 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 10,
    borderRadius: 10,
    marginBottom: 6,
    backgroundColor: THEME.surfaceAlt,
  },
  rowSelected: { borderWidth: 1, borderColor: THEME.primary },
  locName: { color: THEME.text, fontSize: 14, fontWeight: '700' },
  codeTag: { color: THEME.textMuted, fontWeight: '500', fontSize: 12 },
  locSub: { color: THEME.textMuted, fontSize: 12, marginTop: 2 },
  rightCol: { alignItems: 'flex-end', marginLeft: 8 },
  probText: { fontSize: 17, fontWeight: '800' },
  alertMini: { fontSize: 10.5, fontWeight: '600' },
});
