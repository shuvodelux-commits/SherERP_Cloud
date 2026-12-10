import { useSyncExternalStore } from 'react';

export type SummaryCardStyle = 'cards' | 'strip';

const STORAGE_KEY = 'hisabiq-summary-card-style-v1';
const listeners = new Set<() => void>();

function readStoredStyle(): SummaryCardStyle {
  if (typeof window === 'undefined') return 'cards';
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw === 'strip' ? 'strip' : 'cards';
  } catch {
    return 'cards';
  }
}

let currentStyle: SummaryCardStyle = readStoredStyle();

function syncDomAttribute(style: SummaryCardStyle): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.dataset.cardStyle = style;
  }
}

syncDomAttribute(currentStyle);

export function getSummaryCardStyle(): SummaryCardStyle {
  return currentStyle;
}

export function setSummaryCardStyle(next: SummaryCardStyle): void {
  const normalized: SummaryCardStyle = next === 'strip' ? 'strip' : 'cards';
  if (normalized === currentStyle) {
    syncDomAttribute(normalized);
    return;
  }
  currentStyle = normalized;
  syncDomAttribute(normalized);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, normalized);
    } catch {
      // Ignore storage quota or private-mode restrictions.
    }
  }
  listeners.forEach((listener) => listener());
}

export function subscribeSummaryCardStyle(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSummaryCardStyle(): [SummaryCardStyle, (next: SummaryCardStyle) => void] {
  const style = useSyncExternalStore(
    subscribeSummaryCardStyle,
    getSummaryCardStyle,
    () => 'cards' as SummaryCardStyle,
  );
  return [style, setSummaryCardStyle];
}
