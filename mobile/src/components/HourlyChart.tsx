import React from 'react';
import { Dimensions, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Line, Path, Rect, Text as SvgText } from 'react-native-svg';
import { THEME } from '../config';
import { HourlyPoint } from '../types/weather';

interface HourlyChartProps {
  title: string;
  unit: string;
  data: HourlyPoint[];
  metric: 'temperature_c' | 'humidity_percent' | 'rain_probability';
  showNwp?: boolean;
  color?: string;
}

export const HourlyChart: React.FC<HourlyChartProps> = ({
  title,
  unit,
  data,
  metric,
  showNwp = true,
  color = THEME.primary,
}) => {
  if (!data.length) return null;

  const width = Math.min(Dimensions.get('window').width - 48, 520);
  const height = 190;
  const padL = 36;
  const padR = 14;
  const padT = 16;
  const padB = 28;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const values = data.map((d) =>
    metric === 'rain_probability' ? d.rain_probability * 100 : d[metric]
  );
  const nwpValues =
    showNwp && metric !== 'rain_probability'
      ? data.map((d) =>
          metric === 'temperature_c' ? d.nwp_temperature_c : d.nwp_humidity_percent
        )
      : [];

  const allNums = [
    ...values,
    ...nwpValues.filter((v): v is number => v !== null && v !== undefined),
  ];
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
    series.forEach((v, idx) => {
      if (v === null || v === undefined) return;
      const cmd = dStr === '' ? 'M' : 'L';
      dStr += `${cmd}${xAt(idx).toFixed(1)},${yAt(v).toFixed(1)} `;
    });
    return dStr.trim();
  };

  const mainPath = buildPath(values);
  const nwpPath = nwpValues.length ? buildPath(nwpValues) : '';
  const yTicks = [minVal, Math.round((minVal + maxVal) / 2), maxVal];

  return (
    <View style={styles.card}>
      <View style={styles.headerRow}>
        <Text style={styles.title}>
          {title} ({unit})
        </Text>
        <View style={styles.legendRow}>
          <View style={[styles.dot, { backgroundColor: color }]} />
          <Text style={styles.legendText}>Time-Series AI</Text>
          {nwpPath !== '' && (
            <>
              <View style={[styles.dot, { backgroundColor: THEME.textMuted, marginLeft: 10 }]} />
              <Text style={styles.legendText}>Open-Meteo NWP</Text>
            </>
          )}
        </View>
      </View>

      <Svg width={width} height={height}>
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
              idx % 3 === 0 || idx === values.length - 1 ? (
                <Circle key={idx} cx={xAt(idx)} cy={yAt(v)} r={3.2} fill={color} />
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
      </Svg>
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    backgroundColor: THEME.surface,
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: THEME.border,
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
