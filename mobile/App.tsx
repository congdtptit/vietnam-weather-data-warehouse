import React, { useCallback, useEffect, useState } from 'react';
import {
  Modal,
  Platform,
  SafeAreaView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { glass } from './src/components/glass';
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
import { ActivityScreen } from './src/screens/ActivityScreen';

type TabKey = 'home' | 'forecast' | 'activity' | 'map' | 'insights';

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
  const { width } = useWindowDimensions();
  const wide = width >= 800;
  const web = Platform.OS === 'web';
  const [dark, setDark] = useState(false);
  const [locationOpen, setLocationOpen] = useState(false);
  const [locationQuery, setLocationQuery] = useState('');
  const [profileOpenKey, setProfileOpenKey] = useState(0);

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    void AsyncStorage.getItem('weather.life.appearance.v1').then(value => {
      const savedDark = value === 'dark';
      document.documentElement.dataset.weatherTheme = savedDark ? 'dark' : 'light';
      setDark(savedDark);
    }).catch(() => {});
  }, []);

  function changeAppearance() {
    const next = !dark;
    document.documentElement.dataset.weatherTheme = next ? 'dark' : 'light';
    setDark(next);
    void AsyncStorage.setItem('weather.life.appearance.v1', next ? 'dark' : 'light').catch(() => {});
  }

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

  const selected = locations.find(location => location.location_code === selectedCode);
  const normalize = (value: string) => value.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
  const matching = locations.filter(location =>
    normalize(location.location_name + ' ' + location.province + ' ' + location.location_code).includes(normalize(locationQuery.trim()))
  );
  const navigation = (
    <View accessibilityRole="tablist" accessibilityLabel="Điều hướng ứng dụng" style={[styles.tabBar, wide && styles.topTabs]}>
      <TabButton active={tab === 'home'} icon="grid-outline" label="Tổng quan" onPress={() => setTab('home')} />
      <TabButton active={tab === 'forecast'} icon="analytics-outline" label="Chi tiết 24h" onPress={() => setTab('forecast')} />
      <TabButton active={tab === 'activity'} icon="calendar-outline" label="Kế hoạch" onPress={() => setTab('activity')} />
      <TabButton active={tab === 'map'} icon="map-outline" label="Miền Bắc" onPress={() => setTab('map')} />
      <TabButton active={tab === 'insights'} icon="layers-outline" label="DW & AI" onPress={() => setTab('insights')} />
    </View>
  );

  return (
    <SafeAreaView style={[styles.root, web && styles.webRoot]}>
      <StatusBar style={dark ? 'light' : 'dark'} />
      <View style={[styles.frame, web && styles.webFrame]}>
        <View style={styles.topBar}>
          <View style={styles.brandGroup}>
            <View style={styles.brandMark}><Ionicons name="partly-sunny-outline" size={23} color={THEME.accent} /></View>
            <Text style={styles.brand}>Weather Life AI</Text>
          </View>
          {wide && (
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Tìm địa điểm" style={styles.searchButton}
              onPress={() => { setLocationQuery(''); setLocationOpen(true); }}>
              <Ionicons name="search-outline" size={17} color={THEME.primary} />
              <Text style={styles.searchName}>{selected?.location_name ?? selectedCode}</Text>
              <Ionicons name="chevron-down-outline" size={15} color={THEME.textMuted} />
            </TouchableOpacity>
          )}
          <View style={styles.headerActions}>
            {!wide && <IconButton label="Tìm địa điểm" icon="search-outline" onPress={() => { setLocationQuery(''); setLocationOpen(true); }} />}
            <IconButton label="Dùng vị trí hiện tại" icon="locate-outline" onPress={() => void handleLocateGps()} disabled={locatingGps} />
            {web && <IconButton label={dark ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối'} icon={dark ? 'sunny-outline' : 'moon-outline'} onPress={changeAppearance} />}
            <IconButton label="Cài đặt" icon="settings-outline" onPress={() => { setDraftUrl(apiUrl); setSettingsOpen(true); }} />
            <IconButton label="Hồ sơ cá nhân" icon="person-outline" onPress={() => { setProfileOpenKey(key => key + 1); setTab('activity'); }} />
          </View>
        </View>
        {wide && navigation}

      {/* Main Content */}
      <View style={{ flex: 1 }}>
        {tab === 'home' && (
          <HomeScreen
            weather={weather?.location.location_code === selectedCode ? weather : null}
            hourly={hourly?.location.location_code === selectedCode ? hourly : null}
            onOpenPlan={() => setTab('activity')}
            onOpenForecast={() => setTab('forecast')}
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
        {tab === 'activity' && (
          <ActivityScreen forecast={hourly?.location.location_code === selectedCode ? hourly : null}
            profileOpenKey={profileOpenKey} onProfileOpened={() => setProfileOpenKey(0)} />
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

        {!wide && navigation}
      </View>
      <Modal visible={locationOpen} transparent animationType="fade" onRequestClose={() => setLocationOpen(false)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Chọn địa điểm</Text>
            <TextInput accessibilityLabel="Tên địa điểm" style={styles.input} value={locationQuery}
              onChangeText={setLocationQuery} placeholder="Tìm tỉnh, thành phố" placeholderTextColor={THEME.textMuted} />
            {matching.map(location => (
              <TouchableOpacity key={location.location_code} accessibilityRole="button" style={styles.locationOption}
                onPress={() => { setSelectedCode(location.location_code); setLocationOpen(false); }}>
                <Text style={styles.searchName}>{location.location_name}</Text>
                {location.location_code === selectedCode && <Ionicons name="checkmark" size={17} color={THEME.primary} />}
              </TouchableOpacity>
            ))}
            {!matching.length && <Text style={styles.modalHint}>Địa điểm này chưa có trong phạm vi dự báo.</Text>}
            <TouchableOpacity accessibilityRole="button" style={styles.locationOption} onPress={() => setLocationOpen(false)}>
              <Text style={styles.searchName}>Đóng</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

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
                <Text style={[styles.modalBtnText, { color: THEME.bg }]}>Lưu & Tải lại</Text>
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
  <TouchableOpacity
    accessibilityRole="tab"
    accessibilityLabel={label}
    accessibilityState={{ selected: active }}
    style={styles.tabBtn}
    onPress={onPress}
  >
    <Ionicons name={icon} size={21} color={active ? THEME.primary : THEME.textMuted} />
    <Text style={[styles.tabLabel, active && { color: THEME.primary, fontWeight: '700' }]}>
      {label}
    </Text>
  </TouchableOpacity>
);

function IconButton({ label, icon, onPress, disabled }: {
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  onPress: () => void;
  disabled?: boolean;
}) {
  return <TouchableOpacity accessibilityRole="button" accessibilityLabel={label} style={styles.iconButton}
    onPress={onPress} disabled={disabled}>
    <Ionicons name={icon} size={18} color={THEME.primary} />
  </TouchableOpacity>;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: THEME.bg },
  webRoot: { backgroundColor: 'transparent' },
  frame: { flex: 1 },
  webFrame: { alignSelf: 'center', width: '100%', maxWidth: 1360 },
  topBar: {
    ...glass,
    marginHorizontal: 14,
    marginTop: 12,
    padding: 10,
    gap: 8,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  brandGroup: { flexDirection: 'row', alignItems: 'center', gap: 7, minWidth: 0, flexShrink: 1 },
  brandMark: { height: 36, width: 36, alignItems: 'center', justifyContent: 'center', backgroundColor: THEME.hero, borderRadius: 12 },
  brand: { color: THEME.text, fontSize: 15, fontWeight: '800', flexShrink: 1 },
  searchButton: { minWidth: 215, paddingHorizontal: 12, gap: 10, alignItems: 'center', flexDirection: 'row', borderRadius: 15, minHeight: 42, backgroundColor: THEME.surfaceAlt },
  searchName: { color: THEME.text, fontSize: 13, fontWeight: '600', flex: 1 },
  headerActions: { flexDirection: 'row', gap: 2, alignItems: 'center' },
  iconButton: { width: 32, height: 42, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  tabBar: { ...glass, flexDirection: 'row', marginHorizontal: 14, marginBottom: 9, paddingHorizontal: 4, paddingVertical: 4, minHeight: 56 },
  topTabs: { marginTop: 9, marginBottom: 0, alignSelf: 'center', width: '62%', minHeight: 49 },
  tabBtn: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 3 },
  tabLabel: { color: THEME.textMuted, fontSize: 11 },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(28, 37, 69, .35)', justifyContent: 'center', padding: 20 },
  modalCard: { ...glass, alignSelf: 'center', width: '100%', maxWidth: 480, padding: 18 },
  modalTitle: { color: THEME.text, fontSize: 16, fontWeight: '700', marginBottom: 8 },
  modalHint: { color: THEME.textMuted, fontSize: 13, lineHeight: 19, marginBottom: 12 },
  input: { backgroundColor: THEME.surfaceAlt, color: THEME.text, borderWidth: 1, borderColor: THEME.border, borderRadius: 12, padding: 11, fontSize: 14, marginBottom: 10 },
  locationOption: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, minHeight: 39, borderBottomWidth: 1, borderBottomColor: THEME.border },
  modalActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10 },
  modalBtn: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10 },
  modalBtnText: { color: THEME.text, fontWeight: '700', fontSize: 13 },
});
