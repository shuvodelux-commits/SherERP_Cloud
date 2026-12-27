import React from 'react';
import {
  LOT_SELLING_PRICE_MODE_OPTIONS,
  type LotSellingPriceMode,
} from '../../utils/lotPricing';

export interface LotPricingModeCardProps {
  readonly value: LotSellingPriceMode;
  readonly onChange: (next: LotSellingPriceMode) => void;
  readonly disabled?: boolean;
}

/**
 * Settings -> Products & stock selector for the 3 Lot Selling Price modes.
 * Uses semantic theme tokens for Light, Dark, and Corporate Dark compatibility.
 */
export function LotPricingModeCard({
  value,
  onChange,
  disabled = false,
}: LotPricingModeCardProps): React.ReactElement {
  return (
    <div className="rounded-xl border border-border bg-card p-4 shadow-xs">
      <div className="mb-3">
        <h3 className="text-sm font-semibold text-foreground">
          Lot Selling Price Rule{' '}
          <span className="font-normal text-muted-foreground">লট বিক্রয় মূল্যের নিয়ম</span>
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          FIFO lot purchase cost always stays exact (including customer returns). Choose how POS
          picks the selling price across multiple purchase lots.
        </p>
      </div>

      <div className="grid gap-2.5" role="radiogroup" aria-label="Lot Selling Price Rule">
        {LOT_SELLING_PRICE_MODE_OPTIONS.map((opt) => {
          const selected = value === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={disabled}
              onClick={() => onChange(opt.value)}
              className={[
                'flex w-full items-start gap-3 rounded-lg border p-3 text-left transition-colors',
                selected
                  ? 'border-primary bg-primary/8 ring-1 ring-primary/30'
                  : 'border-border bg-background/60 hover:border-primary/40 hover:bg-muted/40',
                disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer',
              ].join(' ')}
            >
              <span
                aria-hidden="true"
                className={[
                  'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
                  selected ? 'border-primary bg-primary' : 'border-muted-foreground/50',
                ].join(' ')}
              >
                {selected ? <span className="h-1.5 w-1.5 rounded-full bg-primary-foreground" /> : null}
              </span>

              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <span className="text-sm font-medium text-foreground">{opt.labelEn}</span>
                  <span className="text-xs text-muted-foreground">{opt.labelBn}</span>
                </span>
                <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
                  {opt.summaryEn}
                </span>
                <span className="mt-0.5 block text-[11px] leading-relaxed text-muted-foreground/85">
                  {opt.summaryBn}
                </span>
                <span className="mt-1.5 inline-block rounded bg-muted px-2 py-0.5 text-[11px] font-medium text-foreground/90">
                  {opt.exampleEn}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
