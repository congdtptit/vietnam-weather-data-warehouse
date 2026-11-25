import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { THEME } from '../config';

interface RainGaugeProps {
  probabilityPercent: number;
  alertLevel: 'low' | 'watch' | 'moderate' | 'high';
  alertLabel: string;
  advice: string;
  drivers: string[];
  modelLabel: string;
}

const ALERT_COLORS: Record<RainGaugeProps['alertLevel'], string> = {
  low: THEME.success,
  watch: THEME.primary,
  moderate: THEME.warning,
  high: THEME.danger,
};

export const RainGauge: React.FC<RainGaugeProps> = ({
  probabilityPercent,
  alertLevel,
  alertLabel,
  advice,
  drivers,
  modelLabel,
}) => {
  const size = 112;
  const strokeWidth = 10;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, probabilityPercent));
  const offset = circumference * (1 - clamped / 100);
  const color = ALERT_COLORS[alertLevel];

  return (
    <View style={styles.card}>
      <View style={styles.headerRow}>
        <Text style={styles.title}>Dự báo mưa 24 giờ tới</Text>
        <View style={[styles.badge, { backgroundColor: `${color}22`, borderColor: color }]}>
          <Text style={[styles.badgeText, { color }]}>{alertLabel}</Text>
        </View>
      </View>

      <View style={styles.bodyRow}>
        <View style={styles.ringWrap}>
          <Svg width={size} height={size}>
            <Circle
              cx={size / 2}
              cy={size / 2}
              r={radius}
              stroke={THEME.surfaceAlt}
              strokeWidth={strokeWidth}
              fill="none"
            />
            <Circle
              cx={size / 2}
              cy={size / 2}
              r={radius}
              stroke={color}
              strokeWidth={strokeWidth}
              strokeDasharray={`${circumference} ${circumference}`}
              strokeDashoffset={offset}
              strokeLinecap="round"
              fill="none"
              transform={`rotate(-90 ${size / 2} ${size / 2})`}
            />
          </Svg>
          <View style={styles.ringCenter}>
            <Text style={[styles.pctText, { color }]}>{clamped.toFixed(0)}%</Text>
            <Text style={styles.pctSub}>Xác suất</Text>
          </View>
        </View>

        <View style={styles.infoCol}>
          <Text style={styles.advice}>{advice}</Text>
          <Text style={styles.modelMeta}>Mô hình: {modelLabel}</Text>
        </View>
      </View>

      <View style={styles.driversBox}>
        <Text style={styles.driversTitle}>Tín hiệu chuỗi thời gian chính:</Text>
        {drivers.map((d, idx) => (
          <Text key={idx} style={styles.driverItem}>
            • {d}
          </Text>
        ))}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    backgroundColor: THEME.surface,
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: THEME.border,
    marginBottom: 14,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
    gap: 8,
  },
  title: {
    color: THEME.text,
    fontSize: 16,
    fontWeight: '700',
  },
  badge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
  },
  badgeText: {
    fontSize: 12,
    fontWeight: '700',
  },
  bodyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
  },
  ringWrap: {
    width: 112,
    height: 112,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ringCenter: {
    position: 'absolute',
    alignItems: 'center',
  },
  pctText: {
    fontSize: 24,
    fontWeight: '800',
  },
  pctSub: {
    color: THEME.textMuted,
    fontSize: 11,
  },
  infoCol: {
    flex: 1,
  },
  advice: {
    color: THEME.text,
    fontSize: 13.5,
    lineHeight: 20,
    marginBottom: 8,
  },
  modelMeta: {
    color: THEME.textMuted,
    fontSize: 11.5,
  },
  driversBox: {
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: THEME.border,
  },
  driversTitle: {
    color: THEME.textMuted,
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 6,
  },
  driverItem: {
    color: THEME.text,
    fontSize: 12.5,
    lineHeight: 18,
    marginBottom: 2,
  },
});
