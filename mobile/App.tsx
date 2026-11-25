import React, { useCallback, useEffect, useState } from 'react';
import {
  Modal,
  SafeAreaView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import * as Location from 'expo-location';
import { Ionicons } from '@expo/vector-icons';
import { DEFAULT_API_BASE_URL, THEME } from './src/config';
import { weatherApi } from './src/services/api';
import {
  ClimateAnomalyResponse,
  HourlyForecastResponse,
  LocationInfo,
  ModelComparisonResponse,
  NorthernMapResponse,
  WeatherNowResponse,
} from './src/types/weather';
import { HomeScreen } from './src/screens/HomeScreen';
import { ForecastScreen } from './src/screens/ForecastScreen';
import { MapScreen } from './src/screens/MapScreen';
import { InsightsScreen } from './src/screens/InsightsScreen';

type TabKey = 'home' | 'forecast' | 'map' | 'insights';

const FALLBACK_LOCATIONS: LocationInfo[] = [
  { location_code: 'HAN', location_name: 'Hà Nội', province: 'Hà Nội', latitude: 21.0285, longitude: 105.8542, elevation_m: 12 },
  { location_code: 'HPH', location_name: 'Hải Phòng', province: 'Hải Phòng', latitude: 20.8449, longitude: 106.6881, elevation_m: 10 },
  { location_code: 'LCA', location_name: 'Lào Cai', province: 'Lào Cai', latitude: 22.4856, longitude: 103.9707, elevation_m: 97 },
  { location_code: 'TNG', location_name: 'Thái Nguyên', province: 'Thái Nguyên', latitude: 21.5942, longitude: 105.8482, elevation_m: 32 },
  { location_code: 'TUQ', location_name: 'Tuyên Quang', province: 'Tuyên Quang', latitude: 21.8233, longitude: 105.214, elevation_m: 55 },
  { location_code: 'PTO', location_name: 'Việt Trì', province: 'Phú Thọ', latitude: 21.3227, longitude: 105.4019, elevation_m: 25 },
  { location_code: 'HBI', location_name: 'Hòa Bình', province: 'Hòa Bình', latitude: 20.8133, longitude: 105.3383, elevation_m: 45 },
  { location_code: 'NBI', location_name: 'Ninh Bình', province: 'Ninh Bình', latitude: 20.2506, longitude: 105.9745, elevation_m: 5 },
];

export default function App() {
  const [tab, setTab] = useState<TabKey>('home');
  const [apiUrl, setApiUrl] = useState<string>(DEFAULT_API_BASE_URL);
  const [draftUrl, setDraftUrl] = useState<string>(DEFAULT_API_BASE_URL);
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);

  const [locations, setLocations] = useState<LocationInfo[]>(FALLBACK_LOCATIONS);
  const [selectedCode, setSelectedCode] = useState<string>('HAN');
  const [locatingGps, setLocatingGps] = useState<boolean>(false);

  const [weather, setWeather] = useState<WeatherNowResponse | null>(null);
  const [hourly, setHourly] = useState<HourlyForecastResponse | null>(null);
  const [mapData, setMapData] = useState<NorthernMapResponse | null>(null);
  const [anomaly, setAnomaly] = useState<ClimateAnomalyResponse | null>(null);
  const [comparison, setComparison] = useState<ModelComparisonResponse | null>(null);

  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const loadAll = useCallback(
    async (code: string, forceRefresh = false) => {
      setLoading(true);
      setError(null);
      try {
        const [locRes, nowRes, hourlyRes, mapRes, anomRes, cmpRes] = await Promise.all([
          weatherApi.getLocations(apiUrl).catch(() => ({ locations: FALLBACK_LOCATIONS })),
          weatherApi.getWeatherNow(apiUrl, { location: code, refresh: forceRefresh }),
          weatherApi.getHourlyForecast(apiUrl, code, forceRefresh),
          weatherApi.getNorthernMap(apiUrl, forceRefresh),
          weatherApi.getClimateAnomaly(apiUrl, code).catch(() => null),
          weatherApi.getModelComparison(apiUrl).catch(() => null),
        ]);
        if (locRes.locations.length) setLocations(locRes.locations);
        setWeather(nowRes);
        setHourly(hourlyRes);
        setMapData(mapRes);
        setAnomaly(anomRes);
        setComparison(cmpRes);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [apiUrl]
  );

  useEffect(() => {
    void loadAll(selectedCode, false);
  }, [selectedCode, loadAll]);

  const handleLocateGps = async () => {
    setLocatingGps(true);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') {
        setError('Cần cấp quyền GPS để chọn trạm gần bạn nhất.');
        return;
      }
      const pos = await Location.getCurrentPositionAsync({});
      const res = await weatherApi.getWeatherNow(apiUrl, {
        lat: pos.coords.latitude,
        lon: pos.coords.longitude,
      });
      setSelectedCode(res.location.location_code);
      setWeather(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không lấy được vị trí GPS.');
    } finally {
      setLocatingGps(false);
    }
  };

  return (
    <SafeAreaView style={styles.root}>
      <StatusBar style="light" />

      {/* App Header */}
      <View style={styles.topBar}>
        <View>
          <Text style={styles.brand}>Thời Tiết Miền Bắc AI</Text>
          <Text style={styles.brandSub}>Time-Series 24h · PostgreSQL DW</Text>
        </View>
        <TouchableOpacity
          style={styles.gearBtn}
          onPress={() => {
            setDraftUrl(apiUrl);
            setSettingsOpen(true);
          }}
        >
          <Ionicons name="settings-outline" size={20} color={THEME.text} />
        </TouchableOpacity>
      </View>

      {/* Main Content */}
      <View style={{ flex: 1 }}>
        {tab === 'home' && (
          <HomeScreen
            locations={locations}
            selectedCode={selectedCode}
            onSelectLocation={setSelectedCode}
            onLocateGps={handleLocateGps}
            locatingGps={locatingGps}
            weather={weather}
            hourly={hourly}
            loading={loading}
            error={error}
            onRefresh={() => void loadAll(selectedCode, true)}
          />
        )}
        {tab === 'forecast' && (
          <ForecastScreen
            hourly={hourly}
            loading={loading}
            onRefresh={() => void loadAll(selectedCode, true)}
          />
        )}
        {tab === 'map' && (
          <MapScreen
            mapData={mapData}
            selectedCode={selectedCode}
            onSelectLocation={(code) => {
              setSelectedCode(code);
              setTab('home');
            }}
            loading={loading}
            onRefresh={() => void loadAll(selectedCode, true)}
          />
        )}
        {tab === 'insights' && (
          <InsightsScreen
            anomaly={anomaly}
            comparison={comparison}
            loading={loading}
            onRefresh={() => void loadAll(selectedCode, true)}
          />
        )}
      </View>

      {/* Bottom Tab Bar */}
      <View style={styles.tabBar}>
        <TabButton
          active={tab === 'home'}
          icon="partly-sunny"
          label="Tổng quan"
          onPress={() => setTab('home')}
        />
        <TabButton
          active={tab === 'forecast'}
          icon="analytics"
          label="Chi tiết 24h"
          onPress={() => setTab('forecast')}
        />
        <TabButton
          active={tab === 'map'}
          icon="map"
          label="Miền Bắc"
          onPress={() => setTab('map')}
        />
        <TabButton
          active={tab === 'insights'}
          icon="stats-chart"
          label="DW & AI"
          onPress={() => setTab('insights')}
        />
      </View>

      {/* API Endpoint Modal (convenient for Expo Go LAN demo) */}
      <Modal visible={settingsOpen} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Cấu hình địa chỉ FastAPI Backend</Text>
            <Text style={styles.modalHint}>
              Khi chạy Expo Go trên điện thoại thật, nhập IP LAN máy tính (ví dụ:
              http://192.168.1.15:8000).
            </Text>
            <TextInput
              style={styles.input}
              value={draftUrl}
              onChangeText={setDraftUrl}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="http://192.168.1.15:8000"
              placeholderTextColor={THEME.textMuted}
            />
            <View style={styles.modalActions}>
              <TouchableOpacity
                style={[styles.modalBtn, { backgroundColor: THEME.surfaceAlt }]}
                onPress={() => setSettingsOpen(false)}
              >
                <Text style={styles.modalBtnText}>Hủy</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalBtn, { backgroundColor: THEME.primary }]}
                onPress={() => {
                  setApiUrl(draftUrl.trim() || DEFAULT_API_BASE_URL);
                  setSettingsOpen(false);
                }}
              >
                <Text style={[styles.modalBtnText, { color: '#0B1220' }]}>Lưu & Tải lại</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const TabButton: React.FC<{
  active: boolean;
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
}> = ({ active, icon, label, onPress }) => (
  <TouchableOpacity style={styles.tabBtn} onPress={onPress}>
    <Ionicons name={icon} size={21} color={active ? THEME.primary : THEME.textMuted} />
    <Text style={[styles.tabLabel, active && { color: THEME.primary, fontWeight: '700' }]}>
      {label}
    </Text>
  </TouchableOpacity>
);

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: THEME.bg },
  topBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: THEME.border,
    backgroundColor: THEME.surface,
  },
  brand: { color: THEME.text, fontSize: 17, fontWeight: '800' },
  brandSub: { color: THEME.textMuted, fontSize: 11.5 },
  gearBtn: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: THEME.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabBar: {
    flexDirection: 'row',
    backgroundColor: THEME.surface,
    borderTopWidth: 1,
    borderTopColor: THEME.border,
    paddingVertical: 8,
  },
  tabBtn: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 3 },
  tabLabel: { color: THEME.textMuted, fontSize: 11 },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.65)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    backgroundColor: THEME.surface,
    borderRadius: 16,
    padding: 18,
    borderWidth: 1,
    borderColor: THEME.border,
  },
  modalTitle: { color: THEME.text, fontSize: 16, fontWeight: '700', marginBottom: 6 },
  modalHint: { color: THEME.textMuted, fontSize: 12.5, lineHeight: 18, marginBottom: 12 },
  input: {
    backgroundColor: THEME.surfaceAlt,
    color: THEME.text,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    marginBottom: 14,
  },
  modalActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10 },
  modalBtn: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10 },
  modalBtnText: { color: THEME.text, fontWeight: '700', fontSize: 13 },
});
