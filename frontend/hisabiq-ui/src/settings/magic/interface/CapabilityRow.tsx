import { Check, Loader2 } from 'lucide-react';
import { SettingsToggle } from '../SettingsToggle';
import { SettingInfoTooltip } from '../../ui';

import type { CapabilityDescriptor } from './experienceTypes';

type CapabilityRowProps = {
  descriptor: CapabilityDescriptor;
  /** switch = immediate preview state; checkbox = staged business default awaiting review */
  mode: 'switch' | 'checkbox';
  checked: boolean;
  onChange: (v: boolean) => void;
  source: string;
  changed: boolean;
  blockedBy: CapabilityDescriptor | null;
  saving?: boolean;
  saved?: boolean;
};

export function CapabilityRow({ descriptor: d, mode, checked, onChange, source, changed, blockedBy, saving = false, saved = false }: CapabilityRowProps) {
  const off = !!blockedBy;
  const value = checked && !off;
  const tooltipBn = [
    d.labelBn,
    off ? `প্রথমে “${blockedBy!.labelBn || blockedBy!.label}” চালু করুন।` : '',
    `উৎস: ${source}।`,
  ].filter(Boolean).join(' · ');

  return (
    <div className="py-3" data-capability={d.key}>
      <div className="flex items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-1.5">
          <label htmlFor={`settings-capability-${d.key}`} className={`flex flex-wrap items-center gap-1.5 text-[13px] font-medium ${off ? 'cursor-not-allowed text-ink-500' : 'cursor-pointer text-ink'}`}>
            {d.label}
            {changed && <span className="rounded-md bg-warning-bg px-1.5 py-0.5 text-[11px] font-medium text-warning">Unsaved</span>}
          </label>
          <SettingInfoTooltip text={tooltipBn} label={`${d.label} — বিস্তারিত`} />
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {mode === 'switch' && saving ? (
            <span className="flex items-center gap-1 text-[11px] text-ink-500">
              <Loader2 className="size-3 animate-spin" aria-hidden="true" />
              Saving…
            </span>
          ) : mode === 'switch' && saved ? (
            <span className="flex items-center gap-1 text-[11px] text-success">
              <Check className="size-3" aria-hidden="true" />
              Saved
            </span>
          ) : null}
          <SettingsToggle
            id={`settings-capability-${d.key}`}
            checked={value}
            onCheckedChange={onChange}
            disabled={off || saving}
            aria-label={d.label}
          />
        </div>
      </div>
      {off && <p className="mt-1 font-bn text-[11px] text-warning">প্রথমে “{blockedBy!.label}” চালু করুন।</p>}
    </div>
  );
}
