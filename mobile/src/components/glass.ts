import { Platform, ViewStyle } from 'react-native';
import { THEME } from '../config';

export const glass: ViewStyle = {
  backgroundColor: THEME.surface,
  borderColor: THEME.border,
  borderWidth: 1,
  borderRadius: 23,
  ...Platform.select({
    web: { backdropFilter: 'blur(14px)', boxShadow: `0 10px 28px ${THEME.shadow}` } as ViewStyle,
    default: {},
  }),
};
