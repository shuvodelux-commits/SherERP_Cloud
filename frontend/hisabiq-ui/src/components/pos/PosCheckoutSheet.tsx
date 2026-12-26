import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { AlertTriangle, ArrowRight, Trash2, X } from 'lucide-react';
import { CheckoutPanel, type CheckoutPanelProps } from './CheckoutPanel';
import { taka } from '../../utils/currency';
import { lockBodyScroll } from '../../utils/bodyScrollLock';
import { useUiCopy } from '../../i18n/useUiCopy';

type PosCheckoutSheetProps = CheckoutPanelProps & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  lineCount: number;
};

/**
 * Handheld (<768px) sticky thumb-zone Pay Bar + slide-up Checkout Sheet.
 * Wraps the exact existing `<CheckoutPanel sheetMode />` so zero accounting,
 * payment, customer, or installment logic is duplicated.
 */
export function PosCheckoutSheet({
  open,
  onOpenChange,
  lineCount,
  ...checkoutProps
}: PosCheckoutSheetProps) {
  const { text } = useUiCopy();
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    if (!open) return;
    const unlock = lockBodyScroll();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        const dialogs = document.querySelectorAll('[data-dialog-root], [data-slot="dialog-content"]');
        if (dialogs.length > 0) return;
        event.preventDefault();
        onOpenChange(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      unlock();
    };
  }, [open, onOpenChange]);

  const hasItems = lineCount > 0;
  const hasError = Boolean(checkoutProps.validationError && hasItems);

  return (
    <>
      {/* Sticky bottom thumb-zone Pay Bar (phone only, <768px) */}
      <div
        data-testid="pos-mobile-paybar"
        data-print-hide=""
        className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card/95 px-2.5 py-2 shadow-[0_-6px_20px_rgba(15,23,42,0.08)] backdrop-blur min-[360px]:px-3 min-[360px]:py-2.5 md:hidden"
        style={{ paddingBottom: 'max(0.5rem, env(safe-area-inset-bottom))' }}
      >
        <div className="mx-auto flex max-w-lg items-center gap-1.5 min-[360px]:gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="shrink-0 whitespace-nowrap rounded bg-ink-100 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-ink-600 min-[360px]:text-[10.5px]">
                {lineCount} {text(lineCount === 1 ? 'item' : 'items', 'টি')}
              </span>
              {hasError && (
                <span className="inline-flex items-center gap-1 truncate rounded bg-danger-bg px-1.5 py-0.5 text-[10px] font-medium text-danger">
                  <AlertTriangle className="size-3 shrink-0" />
                  {text('Check cart', 'কার্ট দেখুন')}
                </span>
              )}
              {!hasError && checkoutProps.customer && (
                <span className="truncate text-[11px] font-medium text-teal-700">
                  {checkoutProps.customer.name}
                </span>
              )}
            </div>
            <p className="mt-0.5 whitespace-nowrap text-sm font-bold leading-tight tabular-nums text-ink min-[360px]:text-base">
              {taka(checkoutProps.totals.total)}
            </p>
          </div>

          {hasItems && (
            <button
              type="button"
              onClick={checkoutProps.onClear}
              aria-label={text('Clear cart', 'কার্ট খালি করুন')}
              className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-border bg-card text-ink-500 hover:bg-danger-bg hover:text-danger active:scale-95 min-[360px]:size-11"
            >
              <Trash2 className="size-4" />
            </button>
          )}

          <button
            type="button"
            data-testid="pos-mobile-pay-cta"
            onClick={() => onOpenChange(true)}
            className="inline-flex h-10 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-xl bg-primary px-3 text-xs font-semibold text-primary-foreground shadow-sm transition-transform hover:bg-primary/90 active:scale-[0.98] min-[360px]:h-11 min-[360px]:gap-1.5 min-[360px]:px-4 min-[360px]:text-sm"
          >
            <span>{text('Customer & Pay', 'ক্রেতা ও পেমেন্ট')}</span>
            <ArrowRight className="size-3.5 min-[360px]:size-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Slide-up Checkout Sheet */}
      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {open && (
              <div className="fixed inset-0 z-[65] flex items-end justify-center md:hidden">
                <motion.div
                  initial={reducedMotion ? false : { opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: reducedMotion ? 0 : 0.18 }}
                  onClick={() => onOpenChange(false)}
                  className="fixed inset-0 bg-ink-900/45 backdrop-blur-[1.5px]"
                  aria-hidden="true"
                />
                <motion.div
                  role="dialog"
                  aria-modal="true"
                  data-testid="pos-mobile-checkout-sheet"
                  aria-label={text('Customer and payment checkout', 'ক্রেতা ও পেমেন্ট')}
                  initial={reducedMotion ? false : { y: '100%' }}
                  animate={{ y: 0 }}
                  exit={reducedMotion ? { opacity: 0 } : { y: '100%' }}
                  transition={{ duration: reducedMotion ? 0 : 0.24, ease: [0.32, 0.72, 0, 1] }}
                  className="relative z-10 flex max-h-[92dvh] w-full max-w-lg flex-col rounded-t-2xl border-t border-border bg-card shadow-2xl"
                >
                  <div className="flex justify-center pt-2 pb-1">
                    <span className="h-1 w-10 rounded-full bg-ink-200 dark:bg-ink-700" aria-hidden="true" />
                  </div>
                  <div className="flex items-center justify-between gap-2 border-b border-border px-4 pb-2.5 pt-0.5">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-ink">
                        {text('Customer & Payment', 'ক্রেতা ও পেমেন্ট')}
                      </p>
                      <p className="truncate text-[11px] text-ink-500">
                        {checkoutProps.invoice} · {lineCount}{' '}
                        {text(lineCount === 1 ? 'item' : 'items', 'টি পণ্য')}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenChange(false)}
                      aria-label={text('Close checkout', 'পেমেন্ট বন্ধ করুন')}
                      className="flex size-9 items-center justify-center rounded-lg border border-border bg-card text-ink-500 hover:bg-ink-50 hover:text-ink"
                    >
                      <X className="size-4" />
                    </button>
                  </div>
                  <div
                    className="flex-1 overflow-y-auto overscroll-contain"
                    style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
                  >
                    <CheckoutPanel
                      {...checkoutProps}
                      sheetMode
                      onComplete={() => {
                        checkoutProps.onComplete();
                      }}
                    />
                  </div>
                </motion.div>
              </div>
            )}
          </AnimatePresence>,
          document.body,
        )}
    </>
  );
}
