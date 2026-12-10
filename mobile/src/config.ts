import { Platform } from 'react-native';

// On Android emulator 10.0.2.2 maps to host localhost; on physical phone with Expo Go,
// set EXPO_PUBLIC_API_URL=http://<YOUR_PC_LAN_IP>:8000 or update inside the app header.
export const DEFAULT_API_BASE_URL: string =
  process.env.EXPO_PUBLIC_API_URL ||
  (Platform.OS === 'android' ? 'http://10.0.2.2:8000' : 'http://localhost:8000');

function color(name: string, native: string): string {
  return Platform.OS === 'web' ? `var(--wl-${name})` : native;
}

export const THEME = {
  bg: color('bg', '#edf0fa'),
  surface: color('surface', '#f9faff'),
  surfaceAlt: color('alt', '#edf1fc'),
  border: color('border', '#c9d3ee'),
  text: color('text', '#1e293b'),
  textMuted: color('muted', '#586983'),
  primary: color('primary', '#126ab5'),
  accent: color('accent', '#5849ac'),
  rain: color('rain', '#176ab3'),
  warm: color('warm', '#a44727'),
  success: color('success', '#176747'),
  warning: color('warning', '#835309'),
  danger: color('danger', '#a02e4a'),
  hero: color('hero', '#e0e3ff'),
  shadow: color('shadow', '#23396c22'),
};
