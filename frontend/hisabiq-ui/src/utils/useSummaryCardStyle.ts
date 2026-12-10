import { useSyncExternalStore } from 'react';
import {
  getSummaryCardStyle,
  setSummaryCardStyle,
  subscribeSummaryCardStyle,
  type SummaryCardStyle,
} from './summaryCardStyle';

export type { SummaryCardStyle };

export function useSummaryCardStyle(): [SummaryCardStyle, (next: SummaryCardStyle) => void] {
  const style = useSyncExternalStore(
    subscribeSummaryCardStyle,
    getSummaryCardStyle,
    () => 'cards' as SummaryCardStyle,
  );
  return [style, setSummaryCardStyle];
}
