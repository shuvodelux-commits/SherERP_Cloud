export type ThemePalette = 'default' | 'cobalt';

const STORAGE_KEY = 'hisabiq-theme-palette-v1';
const listeners = new Set<() => void>();

function readStoredPalette(): ThemePalette {
  if (typeof window === 'undefined') return 'default';
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw === 'cobalt' ? 'cobalt' : 'default';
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
  const normalized: ThemePalette = next === 'cobalt' ? 'cobalt' : 'default';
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
