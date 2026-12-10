import React from 'react';
import { Platform, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import Svg, { Circle, G, Line, Rect, Text as SvgText } from 'react-native-svg';
import { THEME } from '../config';
import { glass } from './glass';
import { NorthernMapPoint } from '../types/weather';

interface NorthernMapCardProps {
  points: NorthernMapPoint[];
  selectedCode: string;
  onSelect: (code: string) => void;
}

const ALERT_COLORS: Record<NorthernMapPoint['alert_level'], string> = {
  low: THEME.success,
  watch: THEME.primary,
  moderate: THEME.warning,
  high: THEME.danger,
};

export const NorthernMapCard: React.FC<NorthernMapCardProps> = ({
  points,
  selectedCode,
  onSelect,
}) => {
  const { width: viewportWidth } = useWindowDimensions();
  const width = Math.min(viewportWidth - 48, 520);
  const wideWeb = Platform.OS === 'web' && viewportWidth >= 960;
  const height = 280;
  // Bounding box for Northern Vietnam 8 stations
  const minLon = 103.4;
  const maxLon = 107.2;
  const minLat = 19.9;
  const maxLat = 22.9;

  const projectX = (lon: number) => 28 + ((lon - minLon) / (maxLon - minLon)) * (width - 56);
  const projectY = (lat: number) =>
    height - 28 - ((lat - minLat) / (maxLat - minLat)) * (height - 56);

  return (
    <View style={styles.card}>
      <Text style={styles.title}>Bản đồ thời tiết tại 8 điểm miền Bắc</Text>
      <Text style={styles.sub}>Chạm vào điểm bất kỳ để xem dự báo chi tiết</Text>

      <Svg width={width} height={height} style={wideWeb ? styles.centered : undefined}>
        <Rect
          x={0}
          y={0}
          width={width}
          height={height}
          rx={12}
          fill={THEME.surfaceAlt}
          stroke={THEME.border}
        />
        {/* Subtle coordinate grid */}
        {[20.5, 21.5, 22.5].map((lat) => (
          <Line
            key={lat}
            x1={10}
            y1={projectY(lat)}
            x2={width - 10}
            y2={projectY(lat)}
            stroke={THEME.border}
            strokeDasharray="3,4"
            strokeWidth={1}
          />
        ))}
        {[104, 105, 106, 107].map((lon) => (
          <Line
            key={lon}
            x1={projectX(lon)}
            y1={10}
            x2={projectX(lon)}
            y2={height - 10}
            stroke={THEME.border}
            strokeDasharray="3,4"
            strokeWidth={1}
          />
        ))}

        {points.map((pt) => {
          const cx = projectX(pt.longitude);
          const cy = projectY(pt.latitude);
          const color = ALERT_COLORS[pt.alert_level];
          const isSelected = pt.location_code === selectedCode;
          return (
            <G key={pt.location_code} onPress={() => onSelect(pt.location_code)}>
              {isSelected && (
                <Circle
                  cx={cx}
                  cy={cy}
                  r={19}
                  fill={color}
                  fillOpacity={0.2}
                  stroke={THEME.text}
                  strokeWidth={1.5}
                />
              )}
              <Circle cx={cx} cy={cy} r={12} fill={color} />
              <SvgText
                x={cx}
                y={cy + 3.5}
                fill="#0B1220"
                fontSize={9}
                fontWeight="bold"
                textAnchor="middle"
              >
                {pt.location_code}
              </SvgText>
              <SvgText
                x={cx}
                y={cy + 24}
                fill={THEME.text}
                fontSize={10}
                fontWeight={isSelected ? 'bold' : 'normal'}
                textAnchor="middle"
              >
                {`${pt.temperature_c.toFixed(0)}° · ${pt.rain_next24h_percent.toFixed(0)}%`}
              </SvgText>
            </G>
          );
        })}
      </Svg>
    </View>
  );
};

const styles = StyleSheet.create({
  centered: { alignSelf: 'center' },
  card: {
    ...glass,
    padding: 14,
    marginBottom: 14,
  },
  title: {
    color: THEME.text,
    fontSize: 15,
    fontWeight: '700',
  },
  sub: {
    color: THEME.textMuted,
    fontSize: 12,
    marginTop: 2,
    marginBottom: 10,
  },
});
