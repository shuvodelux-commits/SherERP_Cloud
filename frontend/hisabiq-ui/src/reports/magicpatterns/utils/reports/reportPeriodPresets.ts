/**
 * 1-click Report Period Presets: Daily, Weekly, Monthly, Yearly & Custom.
 * Pure UTC ISO date arithmetic (YYYY-MM-DD) with bilingual EN/বাংলা labels.
 */

export type QuickReportPreset = 'daily' | 'weekly' | 'monthly' | 'yearly' | 'custom';

export interface QuickReportPresetOption {
  id: QuickReportPreset;
  label: string;
  labelBn: string;
}

export interface QuickReportRange {
  preset: QuickReportPreset;
  from: string;
  to: string;
  days: number;
}

export const QUICK_REPORT_PRESETS: readonly QuickReportPresetOption[] = [
  { id: 'daily', label: 'Daily', labelBn: 'দৈনিক' },
  { id: 'weekly', label: 'Weekly', labelBn: 'সাপ্তাহিক' },
  { id: 'monthly', label: 'Monthly', labelBn: 'মাসিক' },
  { id: 'yearly', label: 'Yearly', labelBn: 'বার্ষিক' },
  { id: 'custom', label: 'Custom', labelBn: 'কাস্টম' },
] as const;

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseUtcDay(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function formatUtcDay(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addUtcDays(iso: string, delta: number): string {
  const d = parseUtcDay(iso);
  d.setUTCDate(d.getUTCDate() + delta);
  return formatUtcDay(d);
}

function inclusiveDays(from: string, to: string): number {
  const ms = parseUtcDay(to).getTime() - parseUtcDay(from).getTime();
  return Math.max(1, Math.round(ms / 86_400_000) + 1);
}

export function resolveQuickReportRange(
  preset: QuickReportPreset,
  asOf: string,
  customFrom?: string,
  customTo?: string,
): QuickReportRange {
  const anchor = ISO_DAY_RE.test(asOf) ? asOf : formatUtcDay(new Date());
  let from = anchor;
  let to = anchor;

  if (preset === 'daily') {
    from = anchor;
    to = anchor;
  } else if (preset === 'weekly') {
    from = addUtcDays(anchor, -6);
    to = anchor;
  } else if (preset === 'monthly') {
    from = `${anchor.slice(0, 8)}01`;
    to = anchor;
  } else if (preset === 'yearly') {
    from = `${anchor.slice(0, 4)}-01-01`;
    to = anchor;
  } else {
    const f = customFrom && ISO_DAY_RE.test(customFrom) ? customFrom : anchor;
    const t = customTo && ISO_DAY_RE.test(customTo) ? customTo : anchor;
    if (f <= t) {
      from = f;
      to = t;
    } else {
      from = t;
      to = f;
    }
  }

  return {
    preset,
    from,
    to,
    days: inclusiveDays(from, to),
  };
}

export function detectQuickReportPreset(
  from: string,
  to: string,
  asOf: string,
): QuickReportPreset {
  if (!ISO_DAY_RE.test(from) || !ISO_DAY_RE.test(to) || !ISO_DAY_RE.test(asOf)) {
    return 'custom';
  }
  if (to === asOf) {
    if (from === asOf) return 'daily';
    if (from === addUtcDays(asOf, -6)) return 'weekly';
    if (from === `${asOf.slice(0, 8)}01`) return 'monthly';
    if (from === `${asOf.slice(0, 4)}-01-01`) return 'yearly';
  }
  return 'custom';
}
