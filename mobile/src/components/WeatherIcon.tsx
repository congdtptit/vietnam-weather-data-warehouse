import React from 'react';
import { Image, Platform } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { THEME } from '../config';

type WeatherKind = 'clear-day' | 'clear-night' | 'partly-cloudy-day' | 'partly-cloudy-night' |
  'cloudy' | 'overcast' | 'rain' | 'fog' | 'thunderstorms';

const nativeIcon: Record<WeatherKind, keyof typeof Ionicons.glyphMap> = {
  'clear-day': 'sunny', 'clear-night': 'moon', 'partly-cloudy-day': 'partly-sunny',
  'partly-cloudy-night': 'cloudy-night', cloudy: 'cloud', overcast: 'cloudy',
  rain: 'rainy', fog: 'reorder-three', thunderstorms: 'thunderstorm',
};

export function WeatherIcon({ code, hour, rain, size }: {
  code?: number | null; hour: number; rain?: boolean; size: number;
}) {
  const night = hour < 6 || hour >= 18;
  const kind: WeatherKind = code != null
    ? code >= 95 ? 'thunderstorms'
      : code >= 51 ? 'rain'
        : code >= 45 ? 'fog'
          : code >= 3 ? 'overcast'
            : code === 2 ? 'cloudy'
              : code === 1 ? night ? 'partly-cloudy-night' : 'partly-cloudy-day'
                : night ? 'clear-night' : 'clear-day'
    : rain ? 'rain' : night ? 'partly-cloudy-night' : 'partly-cloudy-day';

  return Platform.OS === 'web'
    ? <Image accessible={false} source={{ uri: `/weather/${kind}.svg` }} style={{ width: size, height: size }} />
    : <Ionicons name={nativeIcon[kind]} size={size * 0.7} color={kind === 'clear-day' ? THEME.warm : THEME.primary} />;
}
