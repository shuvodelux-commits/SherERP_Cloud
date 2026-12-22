/**
 * Canonical shop-local calendar date helper (Asia/Dhaka, fixed UTC+6 without DST)
 * (M13-DB1 TypeScript).
 * Always returns YYYY-MM-DD so default transaction dates and display dates never
 * roll back to yesterday between 00:00 and 05:59 Bangladesh time.
 */
const DHAKA_OFFSET_MS = 21_600_000;

export function dhakaTodayIso(ms: number = Date.now()): string {
  const safeMs = Number.isSafeInteger(ms) && ms > 0 ? ms : Date.now();
  return new Date(safeMs + DHAKA_OFFSET_MS).toISOString().slice(0, 10);
}

/** Canonical 19-char YYYY-MM-DDTHH:MM:SS timestamp in Asia/Dhaka (UTC+6). */
export function dhakaStampIso(ms: number = Date.now()): string {
  const safeMs = Number.isSafeInteger(ms) && ms > 0 ? ms : Date.now();
  return new Date(safeMs + DHAKA_OFFSET_MS).toISOString().slice(0, 19);
}
