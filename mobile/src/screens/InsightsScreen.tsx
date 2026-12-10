import React from 'react';
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { THEME } from '../config';
import { glass } from '../components/glass';
import { experimentResults } from '../services/experimentResults';
import { ClimateAnomalyResponse, ModelComparisonResponse } from '../types/weather';

interface InsightsScreenProps {
  anomaly: ClimateAnomalyResponse | null;
  comparison: ModelComparisonResponse | null;
  loading: boolean;
  onRefresh: () => void;
}

export const InsightsScreen: React.FC<InsightsScreenProps> = ({
  anomaly,
  comparison,
  loading,
  onRefresh,
}) => {
  const maxRain = anomaly
    ? Math.max(1, ...anomaly.monthly_climatology.map((m) => m.mean_rain_mm || 0))
    : 1;

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={loading} onRefresh={onRefresh} tintColor={THEME.primary} />
      }
    >
      <View style={styles.card}>
        <Text style={styles.title}>Mô hình dự báo bổ sung · Hà Nội</Text>
        <Text style={styles.sub}>Hồi cứu ERA5 tháng 1–11/2026 · 191.808 cặp mốc và hạn dự báo</Text>
        {([
          ['Tốc độ gió', 'wind_speed_ms', 'm/s'],
          ['Gió giật', 'wind_gusts_ms', 'm/s'],
          ['Bức xạ mặt trời', 'shortwave_radiation_wm2', 'W/m²'],
        ] as const).map(([label, key, unit]) => {
          const m = experimentResults.hanoi2026[key];
          const max = Math.max(m.mae, m.daily_persistence_mae, m.month_hour_mean_mae, m.persistence_mae);
          return <View style={styles.resultGroup} key={key}>
            <Text style={styles.miniHeading}>{label} · RMSE {m.rmse.toFixed(2)} {unit}</Text>
            <ResultBar label="LightGBM" value={m.mae} max={max} unit={unit} />
            <ResultBar label="Cùng giờ hôm trước" value={m.daily_persistence_mae} max={max} unit={unit} alternate />
            <ResultBar label="Giá trị gần nhất" value={m.persistence_mae} max={max} unit={unit} alternate />
            <ResultBar label="Trung bình tháng và giờ" value={m.month_hour_mean_mae} max={max} unit={unit} alternate />
          </View>;
        })}
      </View>
      <View style={styles.card}>
        <Text style={styles.title}>Ablation · Đóng góp của lịch sử mưa</Text>
        <Text style={styles.sub}>Đánh giá hồi cứu năm 2025 · RainNext24h</Text>
        {([
          ['Chỉ lịch sử mưa', 'rain_only'],
          ['Bỏ đặc trưng mưa', 'without_rain'],
          ['Đầy đủ đặc trưng', 'all_features'],
        ] as const).map(([label, key]) => {
          const m = experimentResults.rain2025[key];
          return <View style={styles.resultGroup} key={key}>
            <Text style={styles.miniHeading}>{label}</Text>
            <ResultBar label="PR-AUC toàn tập" value={m.prAuc} max={1} unit="" />
            <ResultBar label="Recall sau 24 giờ khô" value={100 * m.dryRecall} max={100} unit="%" alternate />
          </View>;
        })}
        <Text style={styles.miniHeading}>Đặc trưng có gain cao nhất trong mô hình đầy đủ</Text>
        {experimentResults.fullGain.map(([key, share], index) => (
          <ResultBar key={key} label={['Mưa 12 giờ trước', 'Số giờ từ lần mưa gần nhất', 'Số điểm trong vùng đang mưa'][index]}
            value={100 * share} max={100} unit="%" />
        ))}
      </View>
      {!anomaly && !comparison ? (
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color={THEME.primary} />
          <Text style={styles.muted}>Đang truy vấn Data Warehouse (2016–2025)...</Text>
        </View>
      ) : (
        <>
          {anomaly && (
            <View style={styles.card}>
              <Text style={styles.title}>
                So sánh khí hậu 10 năm · {anomaly.location_code} (Tháng {anomaly.local_month})
              </Text>
              <Text style={styles.sub}>{anomaly.baseline_period}</Text>

              <View style={styles.anomRow}>
                <View style={styles.anomBox}>
                  <Text style={styles.anomLabel}>Hiện tại</Text>
                  <Text style={styles.anomVal}>
                    {anomaly.current_temp_c !== null ? `${anomaly.current_temp_c}°C` : '—'}
                  </Text>
                </View>
                <View style={styles.anomBox}>
                  <Text style={styles.anomLabel}>TB Tháng {anomaly.local_month}</Text>
                  <Text style={styles.anomVal}>
                    {anomaly.historical_month_mean_temp_c !== null
                      ? `${anomaly.historical_month_mean_temp_c}°C`
                      : '—'}
                  </Text>
                </View>
                <View style={styles.anomBox}>
                  <Text style={styles.anomLabel}>Độ lệch</Text>
                  <Text
                    style={[
                      styles.anomVal,
                      {
                        color:
                          (anomaly.temp_anomaly_c ?? 0) > 0 ? THEME.warm : THEME.primary,
                      },
                    ]}
                  >
                    {anomaly.temp_anomaly_c !== null
                      ? `${anomaly.temp_anomaly_c > 0 ? '+' : ''}${anomaly.temp_anomaly_c}°C`
                      : '—'}
                  </Text>
                </View>
              </View>

              <Text style={styles.metaLine}>
                Biên độ lịch sử tháng {anomaly.local_month}: {anomaly.historical_month_min_c}°C →{' '}
                {anomaly.historical_month_max_c}°C · Mưa TB tháng: {anomaly.mean_monthly_rain_mm}{' '}
                mm ({anomaly.mean_rainy_days} ngày mưa)
              </Text>

              {/* 12-month climatology mini bar chart */}
              <Text style={styles.miniHeading}>Lượng mưa trung bình 12 tháng (2016–2025)</Text>
              <View style={styles.barChartRow}>
                {anomaly.monthly_climatology.map((m) => {
                  const pct = Math.max(6, Math.round(((m.mean_rain_mm || 0) / maxRain) * 100));
                  const isCurrent = m.month === anomaly.local_month;
                  return (
                    <View key={m.month} style={styles.barCol}>
                      <View style={styles.barTrack}>
                        <View
                          style={[
                            styles.barFill,
                            {
                              height: `${pct}%`,
                              backgroundColor: isCurrent ? THEME.warning : THEME.rain,
                            },
                          ]}
                        />
                      </View>
                      <Text style={[styles.barLabel, isCurrent && { color: THEME.warning }]}>
                        T{m.month}
                      </Text>
                    </View>
                  );
                })}
              </View>
            </View>
          )}

          {comparison && (
            <View style={styles.card}>
              <Text style={styles.title}>Đánh giá mô hình: CART vs Time Series (Test 2025)</Text>
              <Text style={styles.sub}>Trích trực tiếp từ bảng dim_model & Gold ML reports</Text>

              {comparison.registered_models.map((m) => (
                <View key={m.model_key} style={styles.modelRow}>
                  <View style={styles.modelHead}>
                    <Text style={styles.modelName}>
                      {m.model_name} ({m.model_version})
                    </Text>
                    <Text style={styles.featTag}>features {m.feature_version}</Text>
                  </View>
                  <Text style={styles.modelAlgo}>{m.algorithm}</Text>
                  {m.test_f1 !== null ? (
                    <View style={styles.metricLine}>
                      <Text style={styles.metricChip}>F1: {(m.test_f1 * 100).toFixed(1)}%</Text>
                      <Text style={styles.metricChip}>
                        Recall: {((m.test_recall || 0) * 100).toFixed(1)}%
                      </Text>
                      <Text style={styles.metricChip}>
                        Precision: {((m.test_precision || 0) * 100).toFixed(1)}%
                      </Text>
                    </View>
                  ) : comparison.hourly_24h_detail?.test_mean_24h ? (
                    <View style={styles.metricLine}>
                      <Text style={styles.metricChip}>
                        Temp MAE:{' '}
                        {comparison.hourly_24h_detail.test_mean_24h.temp_mae_c.toFixed(2)}°C
                      </Text>
                      <Text style={styles.metricChip}>
                        Hum MAE:{' '}
                        {comparison.hourly_24h_detail.test_mean_24h.humidity_mae_pct.toFixed(1)}%
                      </Text>
                      <Text style={styles.metricChip}>
                        Rain PR-AUC:{' '}
                        {comparison.hourly_24h_detail.test_mean_24h.rain_pr_auc.toFixed(3)}
                      </Text>
                    </View>
                  ) : null}
                </View>
              ))}

              {comparison.rain_next24h_lgbm_detail?.by_prior_24h_rain?.dry_0mm && (
                <View style={styles.highlightBox}>
                  <Text style={styles.highlightTitle}>
                    Điểm cải thiện nổi bật (Mưa sau 24h khô 0 mm):
                  </Text>
                  <Text style={styles.highlightText}>
                    CART v1 Recall: 16.8% → LightGBM Time-Series Recall:{' '}
                    {(
                      comparison.rain_next24h_lgbm_detail.by_prior_24h_rain.dry_0mm.recall * 100
                    ).toFixed(1)}
                    % (Precision:{' '}
                    {(
                      comparison.rain_next24h_lgbm_detail.by_prior_24h_rain.dry_0mm.precision * 100
                    ).toFixed(1)}
                    %)
                  </Text>
                </View>
              )}
            </View>
          )}
        </>
      )}
    </ScrollView>
  );
};

function ResultBar({ label, value, max, unit, alternate = false }: {
  label: string; value: number; max: number; unit: string; alternate?: boolean;
}) {
  return <View style={styles.result}>
    <View style={styles.resultHead}><Text style={styles.sub}>{label}</Text>
      <Text style={styles.resultValue}>{value.toFixed(unit ? 2 : 4)}{unit ? ' ' + unit : ''}</Text></View>
    <View style={styles.resultTrack}><View style={[styles.resultFill, {
      width: `${value / max * 100}%`, backgroundColor: alternate ? THEME.accent : THEME.primary,
    }]} /></View>
  </View>;
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 14, paddingBottom: 32 },
  centerBox: { paddingVertical: 48, alignItems: 'center', gap: 10 },
  muted: { color: THEME.textMuted, fontSize: 13 },
  card: {
    ...glass,
    padding: 15,
    marginBottom: 14,
  },
  resultGroup: { marginTop: 13, gap: 5 },
  result: { marginBottom: 5, gap: 3 },
  resultHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 },
  resultValue: { color: THEME.text, fontSize: 12, fontWeight: '700' },
  resultTrack: { height: 6, borderRadius: 5, overflow: 'hidden', backgroundColor: THEME.surfaceAlt },
  resultFill: { height: 6, borderRadius: 5 },
  title: { color: THEME.text, fontSize: 15.5, fontWeight: '700' },
  sub: { color: THEME.textMuted, fontSize: 11.5, marginTop: 2, marginBottom: 12 },
  anomRow: { flexDirection: 'row', gap: 8, marginBottom: 10 },
  anomBox: {
    flex: 1,
    backgroundColor: THEME.surfaceAlt,
    borderRadius: 10,
    padding: 10,
    alignItems: 'center',
  },
  anomLabel: { color: THEME.textMuted, fontSize: 11 },
  anomVal: { color: THEME.text, fontSize: 18, fontWeight: '800', marginTop: 3 },
  metaLine: { color: THEME.textMuted, fontSize: 12, lineHeight: 18, marginBottom: 12 },
  miniHeading: { color: THEME.text, fontSize: 13, fontWeight: '600', marginBottom: 8 },
  barChartRow: { flexDirection: 'row', alignItems: 'flex-end', height: 96, gap: 4 },
  barCol: { flex: 1, alignItems: 'center', height: '100%' },
  barTrack: {
    flex: 1,
    width: '72%',
    justifyContent: 'flex-end',
    backgroundColor: THEME.surfaceAlt,
    borderRadius: 4,
    overflow: 'hidden',
  },
  barFill: { width: '100%', borderRadius: 4 },
  barLabel: { color: THEME.textMuted, fontSize: 9.5, marginTop: 4 },
  modelRow: {
    backgroundColor: THEME.surfaceAlt,
    borderRadius: 12,
    padding: 11,
    marginBottom: 8,
  },
  modelHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  modelName: { color: THEME.text, fontSize: 14, fontWeight: '700' },
  featTag: { color: THEME.primary, fontSize: 11, fontWeight: '600' },
  modelAlgo: { color: THEME.textMuted, fontSize: 11.5, marginTop: 2, marginBottom: 7 },
  metricLine: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  metricChip: {
    color: THEME.text,
    backgroundColor: THEME.surface,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    fontSize: 12,
    fontWeight: '600',
  },
  highlightBox: {
    marginTop: 6,
    backgroundColor: THEME.surfaceAlt,
    borderLeftWidth: 3,
    borderLeftColor: THEME.success,
    borderRadius: 8,
    padding: 10,
  },
  highlightTitle: { color: THEME.success, fontWeight: '700', fontSize: 12.5, marginBottom: 3 },
  highlightText: { color: THEME.text, fontSize: 12.5, lineHeight: 18 },
});
