import React, { useState } from 'react';
import { Platform, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import Svg, { Circle, Line, Path, Rect, Text as SvgText } from 'react-native-svg';
import { THEME } from '../config';
import { HourlyPoint } from '../types/weather';
import { glass } from './glass';

interface HourlyChartProps {
  title: string;
  unit: string;
  data: HourlyPoint[];
  metric: 'temperature_c' | 'humidity_percent' | 'rain_probability' | 'precipitation_mm' |
    'wind_speed_ms' | 'wind_gusts_ms' | 'shortwave_radiation_wm2';
  showNwp?: boolean;
  color?: string;
  embedded?: boolean;
}

export const HourlyChart: React.FC<HourlyChartProps> = ({
  title,
  unit,
  data,
  metric,
  showNwp = true,
  color = THEME.primary,
  embedded = false,
}) => {
  const { width: viewportWidth } = useWindowDimensions();
  const [contentWidth, setContentWidth] = useState<number | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  if (!data.length) return null;

  const width = Math.max(110, Math.min(contentWidth ?? viewportWidth - 58, embedded ? 640 : 1060));
  const wideWeb = Platform.OS === 'web' && viewportWidth >= 960;
  const height = 190;
  const padL = 36;
  const padR = 14;
  const padT = 16;
  const padB = 28;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const values = data.map((d) =>
    metric === 'rain_probability' ? d.rain_probability * 100 : d[metric] ?? null
  );
  const nwpValues =
    showNwp && (metric === 'temperature_c' || metric === 'humidity_percent' || metric === 'precipitation_mm')
      ? data.map((d) =>
          metric === 'temperature_c' ? d.nwp_temperature_c :
            metric === 'humidity_percent' ? d.nwp_humidity_percent : d.nwp_precipitation_mm
        )
      : [];

  const allNums = [
    ...values,
    ...nwpValues.filter((v): v is number => v !== null && v !== undefined),
  ].filter((v): v is number => v !== null && Number.isFinite(v));
  if (!allNums.length) return <View style={styles.card}><Text style={styles.title}>{title}</Text>
    <Text style={styles.legendText}>Chưa có dữ liệu cho địa điểm này.</Text></View>;
  const minVal =
    metric === 'rain_probability'
      ? 0
      : Math.floor(Math.min(...allNums) - 1);
  const maxVal =
    metric === 'rain_probability'
      ? 100
      : Math.ceil(Math.max(...allNums) + 1);
  const span = Math.max(1, maxVal - minVal);

  const xAt = (idx: number) =>
    padL + (data.length > 1 ? (idx / (data.length - 1)) * plotW : plotW / 2);
  const yAt = (val: number) => padT + plotH - ((val - minVal) / span) * plotH;

  const buildPath = (series: Array<number | null>) => {
    let dStr = '';
    let contiguous = false;
    series.forEach((v, idx) => {
      if (v === null || v === undefined) {
        contiguous = false;
        return;
      }
      const cmd = contiguous ? 'L' : 'M';
      dStr += `${cmd}${xAt(idx).toFixed(1)},${yAt(v).toFixed(1)} `;
      contiguous = true;
    });
    return dStr.trim();
  };

  const mainPath = buildPath(values);
  const nwpPath = nwpValues.length ? buildPath(nwpValues) : '';
  const yTicks = [minVal, Math.round((minVal + maxVal) / 2), maxVal];

  return (
    <View style={embedded ? undefined : styles.card}>
      <View style={styles.headerRow}>
        <Text style={styles.title}>
          {title} ({unit})
        </Text>
        <View style={styles.legendRow}>
          <View style={[styles.dot, { backgroundColor: color }]} />
          <Text style={styles.legendText}>Dự báo AI</Text>
          {nwpPath !== '' && (
            <>
              <View style={[styles.dot, { backgroundColor: THEME.textMuted, marginLeft: 10 }]} />
              <Text style={styles.legendText}>Open-Meteo NWP</Text>
            </>
          )}
        </View>
      </View>

      <View onLayout={event => setContentWidth(event.nativeEvent.layout.width)}>
      <Svg width={width} height={height} style={wideWeb ? styles.centered : undefined}>
        {yTicks.map((tick, idx) => {
          const y = yAt(tick);
          return (
            <React.Fragment key={idx}>
              <Line
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                stroke={THEME.border}
                strokeDasharray="3,3"
                strokeWidth={1}
              />
              <SvgText
                x={padL - 6}
                y={y + 4}
                fill={THEME.textMuted}
                fontSize={10}
                textAnchor="end"
              >
                {tick}
              </SvgText>
            </React.Fragment>
          );
        })}

        {metric === 'rain_probability' ? (
          values.map((v, idx) => {
            if (v === null) return null;
            const barW = Math.max(5, plotW / data.length - 3);
            const x = xAt(idx) - barW / 2;
            const y = yAt(v);
            const h = Math.max(2, padT + plotH - y);
            const barColor = v >= 60 ? THEME.danger : v >= 40 ? THEME.warning : THEME.rain;
            return (
              <Rect
                key={idx}
                x={x}
                y={y}
                width={barW}
                height={h}
                rx={3}
                fill={barColor}
                opacity={0.9}
              />
            );
          })
        ) : (
          <>
            {nwpPath !== '' && (
              <Path
                d={nwpPath}
                stroke={THEME.textMuted}
                strokeWidth={1.8}
                strokeDasharray="4,4"
                fill="none"
              />
            )}
            <Path d={mainPath} stroke={color} strokeWidth={2.6} fill="none" />
            {values.map((v, idx) =>
              v !== null && (idx % 3 === 0 || idx === values.length - 1 || idx === selected) ? (
                <Circle key={idx} cx={xAt(idx)} cy={yAt(v)} r={idx === selected ? 5 : 3.2} fill={color} />
              ) : null
            )}
          </>
        )}

        {data.map((pt, idx) =>
          idx % 4 === 0 || idx === data.length - 1 ? (
            <SvgText
              key={pt.horizon_hours}
              x={xAt(idx)}
              y={height - 6}
              fill={THEME.textMuted}
              fontSize={10}
              textAnchor="middle"
            >
              {pt.hour_label}
            </SvgText>
          ) : null
        )}
        {values.map((value, idx) => value === null ? null : (
          <Rect key={'inspect-' + idx} x={xAt(idx) - 7} y={0} width={14} height={height - 20}
            fill="transparent" onPress={() => setSelected(idx)} />
        ))}
      </Svg>
      </View>
      {selected !== null && values[selected] != null && <Text style={styles.title}>
        {data[selected].hour_label} · {values[selected]?.toFixed(1)} {unit}
      </Text>}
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
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
    flexWrap: 'wrap',
    gap: 6,
  },
  title: {
    color: THEME.text,
    fontSize: 15,
    fontWeight: '700',
  },
  legendRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginRight: 4,
  },
  legendText: {
    color: THEME.textMuted,
    fontSize: 11,
  },
});
