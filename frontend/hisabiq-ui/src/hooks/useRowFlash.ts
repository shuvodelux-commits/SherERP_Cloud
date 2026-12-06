import { useCallback, useEffect, useRef, useState } from 'react';

export interface UseRowFlashOptions {
  /** Duration of the soft green highlight wash in milliseconds (default: 1400ms). */
  durationMs?: number;
}

export const DEFAULT_ROW_FLASH_MS = 1400;

export function rowFlashProps(flashed: boolean): { 'data-hisabiq-row-flash'?: 'success' } {
  return flashed ? { 'data-hisabiq-row-flash': 'success' } : {};
}

/**
 * Presentational acknowledgement for a newly created or updated table row/card.
 * Uses background tint only (zero positional travel) and cleans up timers on unmount.
 */
export function useRowFlash(options: UseRowFlashOptions = {}) {
  const { durationMs = DEFAULT_ROW_FLASH_MS } = options;
  const [flashedId, setFlashedId] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      globalThis.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => clearTimer, [clearTimer]);

  const clearFlash = useCallback(() => {
    clearTimer();
    setFlashedId(null);
  }, [clearTimer]);

  const flashRow = useCallback(
    (id: string | null | undefined) => {
      if (!id) return;
      clearTimer();
      setFlashedId(id);
      timerRef.current = globalThis.setTimeout(() => {
        timerRef.current = null;
        setFlashedId((current) => (current === id ? null : current));
      }, durationMs);
    },
    [clearTimer, durationMs],
  );

  const isFlashed = useCallback(
    (id: string | null | undefined) => Boolean(id && flashedId === id),
    [flashedId],
  );

  const rowProps = useCallback(
    (id: string | null | undefined) => rowFlashProps(Boolean(id && flashedId === id)),
    [flashedId],
  );

  return {
    flashedId,
    flashRow,
    isFlashed,
    clearFlash,
    rowProps,
  };
}
