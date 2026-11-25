import { Platform } from 'react-native';

// On Android emulator 10.0.2.2 maps to host localhost; on physical phone with Expo Go,
// set EXPO_PUBLIC_API_URL=http://<YOUR_PC_LAN_IP>:8000 or update inside the app header.
export const DEFAULT_API_BASE_URL: string =
  process.env.EXPO_PUBLIC_API_URL ||
  (Platform.OS === 'android' ? 'http://10.0.2.2:8000' : 'http://localhost:8000');

export const THEME = {
  bg: '#0B1220',
  surface: '#131F35',
  surfaceAlt: '#1B2B48',
  border: '#243759',
  text: '#F1F5F9',
  textMuted: '#94A3B8',
  primary: '#38BDF8',
  accent: '#818CF8',
  rain: '#60A5FA',
  warm: '#FB923C',
  success: '#34D399',
  warning: '#FBBF24',
  danger: '#F87171',
};
