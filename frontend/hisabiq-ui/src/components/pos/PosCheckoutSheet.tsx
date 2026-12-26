import React from 'react';
import { AlertTriangle, ArrowRight, Trash2 } from 'lucide-react';
import type { CheckoutPanelProps } from './CheckoutPanel';
import { sababDuration } from '../../motion/sababMotion';
import { taka } from '../../utils/currency';
import { useUiCopy } from '../../i18n/useUiCopy';

type PosCheckoutSheetProps = Pick<
  CheckoutPanelProps,
  'totals' | 'customer' | 'validationError' | 'onClear'
> & {
  activeTab: 'cart' | 'checkout';
  onGoToCheckout: () => void;
  onWarningAction?: () => void;
  warningLabel?: string;
  lineCount: number;
};

/**
 * Handheld (<768px) sticky thumb-zone Pay Bar shown on the Cart tab.
 * Navigates to the Customer & Pay tab and exposes a clickable warning jump
 * to the exact offending cart line/tab. Uses sababDuration tokens for consistency.
 */
export function PosCheckoutSheet({
  activeTab,
  onGoToCheckout,
  onWarningAction,
  warningLabel,
  lineCount,
  totals,
  customer,
  validationError,
  onClear,
}: PosCheckoutSheetProps) {
  const { text } = useUiCopy();

  if (activeTab !== 'cart') return null;

  const hasItems = lineCount > 0;
  const hasError = Boolean(validationError && hasItems);

  return (
    <div
      data-testid="pos-mobile-paybar"
      data-print-hide=""
      data-motion-ms={sababDuration.modal}
      className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card/95 px-3 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] shadow-[0_-6px_20px_rgb(var(--shadow-rgb)/0.14)] backdrop-blur dark:shadow-[0_-8px_24px_rgb(var(--shadow-rgb)/0.45)] min-[360px]:py-2.5 md:hidden"
    >
      <div className="mx-auto flex max-w-lg items-center gap-1.5 min-[360px]:gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span
              key={lineCount}
              className="hisabiq-pos-badge-pop shrink-0 whitespace-nowrap rounded bg-ink-100 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-ink-600"
            >
              {lineCount} {text(lineCount === 1 ? 'item' : 'items', 'টি')}
            </span>
            {hasError && (
              <button
                type="button"
                data-testid="pos-mobile-warning-btn"
                onClick={() => onWarningAction?.()}
                className="hisabiq-pos-pressable inline-flex max-w-[180px] items-center gap-1 truncate rounded bg-danger-bg px-1.5 py-0.5 text-[11px] font-medium text-danger hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger"
              >
                <AlertTriangle className="size-3 shrink-0" />
                <span className="truncate">{warningLabel || text('Check cart', 'কার্ট দেখুন')}</span>
              </button>
            )}
            {!hasError && customer && (
              <span className="truncate text-[11px] font-medium text-teal-700">
                {customer.name}
              </span>
            )}
          </div>
          <p className="mt-0.5 whitespace-nowrap text-sm font-bold leading-tight tabular-nums text-ink min-[360px]:text-base">
            {taka(totals.total)}
          </p>
        </div>

        {hasItems && (
          <button
            type="button"
            onClick={onClear}
            aria-label={text('Clear cart', 'কার্ট খালি করুন')}
            className="hisabiq-pos-pressable flex size-10 shrink-0 items-center justify-center rounded-xl border border-border bg-card text-ink-500 hover:bg-danger-bg hover:text-danger motion-reduce:active:scale-100 min-[360px]:size-11"
          >
            <Trash2 className="size-4" />
          </button>
        )}

        <button
          type="button"
          data-testid="pos-mobile-pay-cta"
          onClick={onGoToCheckout}
          className="hisabiq-pos-pressable inline-flex h-10 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-xl bg-primary px-3 text-xs font-semibold text-primary-foreground shadow-sm hover:bg-primary/90 motion-reduce:active:scale-100 min-[360px]:h-11 min-[360px]:gap-1.5 min-[360px]:px-4 min-[360px]:text-sm"
        >
          <span>{text('Customer & Pay', 'ক্রেতা ও পেমেন্ট')}</span>
          <ArrowRight className="hisabiq-pos-cta-arrow size-3.5 min-[360px]:size-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
