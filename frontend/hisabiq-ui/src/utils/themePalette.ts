export type ThemePalette = 'default' | 'corporate' | 'slate-blue' | 'zinc';

const STORAGE_KEY = 'hisabiq-theme-palette-v1';
const VALID_PALETTES: readonly ThemePalette[] = ['default', 'corporate', 'slate-blue', 'zinc'];
const listeners = new Set<() => void>();

function normalizePalette(raw: unknown): ThemePalette {
  if (raw === 'cobalt') return 'corporate';
  return VALID_PALETTES.includes(raw as ThemePalette) ? (raw as ThemePalette) : 'default';
}

function readStoredPalette(): ThemePalette {
  if (typeof window === 'undefined') return 'default';
  try {
    return normalizePalette(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return 'default';
  }
}

let currentPalette: ThemePalette = readStoredPalette();

function syncDomPalette(palette: ThemePalette): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    if (palette === 'default') {
      delete document.documentElement.dataset.palette;
    } else {
      document.documentElement.dataset.palette = palette;
    }
  }
}

syncDomPalette(currentPalette);

export function getThemePalette(): ThemePalette {
  return currentPalette;
}

export function setThemePalette(next: ThemePalette): void {
  const normalized: ThemePalette = normalizePalette(next);
  if (normalized === currentPalette) {
    syncDomPalette(normalized);
    return;
  }
  currentPalette = normalized;
  syncDomPalette(normalized);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, normalized);
    } catch {
      // Ignore storage quota or private-mode restrictions.
    }
  }
  listeners.forEach((listener) => listener());
}

export function subscribeThemePalette(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
