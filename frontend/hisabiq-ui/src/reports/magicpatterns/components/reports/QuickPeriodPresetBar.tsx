import {
  QUICK_REPORT_PRESETS,
  type QuickReportPreset,
} from '../../utils/reports/reportPeriodPresets';

export interface QuickPeriodPresetBarProps {
  value: QuickReportPreset;
  onChange: (preset: QuickReportPreset) => void;
  language?: 'en' | 'bn';
  className?: string;
}

/**
 * 1-click segmented button bar for Daily, Weekly, Monthly, Yearly & Custom report ranges.
 */
export function QuickPeriodPresetBar({
  value,
  onChange,
  language = 'en',
  className = '',
}: QuickPeriodPresetBarProps) {
  const isBn = language === 'bn';

  return (
    <div
      role="tablist"
      aria-label={isBn ? 'রিপোর্টের সময়কাল' : 'Report period'}
      data-testid="quick-report-period-bar"
      className={
        'inline-flex flex-wrap items-center gap-0.5 rounded-md border border-border bg-ink-50/70 p-[3px] ' +
        className
      }
    >
      {QUICK_REPORT_PRESETS.map(option => {
        const active = value === option.id;
        return (
          <button
            key={option.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(option.id)}
            className={
              'h-7 rounded-[5px] px-2.5 text-xs font-medium leading-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 ' +
              (active
                ? 'bg-inverse text-inverse-foreground shadow-xs'
                : 'text-ink-600 hover:bg-card hover:text-ink')
            }
          >
            {isBn ? option.labelBn : option.label}
          </button>
        );
      })}
    </div>
  );
}
