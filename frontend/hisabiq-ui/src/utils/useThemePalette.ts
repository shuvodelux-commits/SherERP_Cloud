import { useSyncExternalStore } from 'react';
import {
  getThemePalette,
  setThemePalette,
  subscribeThemePalette,
  type ThemePalette,
} from './themePalette';

export type { ThemePalette };

export function useThemePalette(): [ThemePalette, (next: ThemePalette) => void] {
  const palette = useSyncExternalStore(
    subscribeThemePalette,
    getThemePalette,
    () => 'default' as ThemePalette,
  );
  return [palette, setThemePalette];
}
