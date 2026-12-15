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
        'inline-flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 p-1 ' +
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
              'h-7 rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500/30 ' +
              (active
                ? 'bg-teal-700 text-white shadow-sm'
                : 'text-slate-700 hover:bg-white hover:text-slate-900')
            }
          >
            {isBn ? option.labelBn : option.label}
          </button>
        );
      })}
    </div>
  );
}
