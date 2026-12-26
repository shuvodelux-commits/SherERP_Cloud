import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { AlertTriangle, ArrowRight, Trash2, X } from 'lucide-react';
import { CheckoutPanel, type CheckoutPanelProps } from './CheckoutPanel';
import { sababDuration, sababEase } from '../../motion/sababMotion';
import { taka } from '../../utils/currency';
import { lockBodyScroll } from '../../utils/bodyScrollLock';
import { useUiCopy } from '../../i18n/useUiCopy';

type PosCheckoutSheetProps = CheckoutPanelProps & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  lineCount: number;
};

const FOCUSABLE_SELECTOR =
  'button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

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
  const { text, word } = useUiCopy();
  const reducedMotion = useReducedMotion();
  const sheetRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  useEffect(() => {
    if (!open) return;
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const unlock = lockBodyScroll();
    const frame = window.requestAnimationFrame(() => {
      const sheet = sheetRef.current;
      if (sheet && !sheet.contains(document.activeElement)) {
        const first = sheet.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
        (first ?? sheet).focus({ preventScroll: true });
      }
    });
    const onKey = (event: KeyboardEvent) => {
      const nestedDialogs = document.querySelectorAll('[data-dialog-root], [data-slot="dialog-content"]');
      if (nestedDialogs.length > 0) return;
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        onOpenChangeRef.current(false);
        return;
      }
      if (event.key === 'Tab' && sheetRef.current) {
        const items = Array.from(sheetRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
          (el) => el.getClientRects().length > 0 && !el.closest('[hidden],[inert]'),
        );
        if (!items.length) {
          event.preventDefault();
          sheetRef.current.focus();
          return;
        }
        const first = items[0];
        const last = items[items.length - 1];
        const active = document.activeElement;
        if (event.shiftKey && (active === first || !items.includes(active as HTMLElement))) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (active === last || !items.includes(active as HTMLElement))) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('keydown', onKey);
      unlock();
      if (openerRef.current?.isConnected) openerRef.current.focus({ preventScroll: true });
    };
  }, [open]);

  const hasItems = lineCount > 0;
  const hasError = Boolean(checkoutProps.validationError && hasItems);

  return (
    <>
      {/* Sticky bottom thumb-zone Pay Bar (phone only, <768px) */}
      <div
        data-testid="pos-mobile-paybar"
        data-print-hide=""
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
                <span className="inline-flex items-center gap-1 truncate rounded bg-danger-bg px-1.5 py-0.5 text-[11px] font-medium text-danger">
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
              className="hisabiq-pos-pressable flex size-10 shrink-0 items-center justify-center rounded-xl border border-border bg-card text-ink-500 hover:bg-danger-bg hover:text-danger motion-reduce:active:scale-100 min-[360px]:size-11"
            >
              <Trash2 className="size-4" />
            </button>
          )}

          <button
            type="button"
            data-testid="pos-mobile-pay-cta"
            onClick={() => onOpenChange(true)}
            className="hisabiq-pos-pressable inline-flex h-10 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-xl bg-primary px-3 text-xs font-semibold text-primary-foreground shadow-sm hover:bg-primary/90 motion-reduce:active:scale-100 min-[360px]:h-11 min-[360px]:gap-1.5 min-[360px]:px-4 min-[360px]:text-sm"
          >
            <span>{text('Customer & Pay', 'ক্রেতা ও পেমেন্ট')}</span>
            <ArrowRight className="hisabiq-pos-cta-arrow size-3.5 min-[360px]:size-4" aria-hidden="true" />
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
                  transition={{ duration: reducedMotion ? 0 : sababDuration.modalExit, ease: sababEase.enter }}
                  onClick={() => onOpenChange(false)}
                  className="fixed inset-0 bg-[var(--scrim-bg)] backdrop-blur-[1.5px]"
                  aria-hidden="true"
                />
                <motion.div
                  ref={sheetRef}
                  tabIndex={-1}
                  role="dialog"
                  aria-modal="true"
                  data-testid="pos-mobile-checkout-sheet"
                  aria-label={text('Customer and payment checkout', 'ক্রেতা ও পেমেন্ট')}
                  initial={reducedMotion ? false : { y: '100%' }}
                  animate={{ y: 0 }}
                  exit={reducedMotion ? { opacity: 0 } : { y: '100%' }}
                  transition={{ duration: reducedMotion ? 0 : sababDuration.modal, ease: sababEase.out }}
                  className="relative z-10 flex max-h-[92dvh] w-full max-w-lg flex-col rounded-t-2xl border-t border-border bg-card shadow-2xl outline-none"
                >
                  <div className="flex justify-center pt-2 pb-1">
                    <span className="h-1 w-10 rounded-full bg-ink-300" aria-hidden="true" />
                  </div>
                  <div className="flex items-center justify-between gap-2 border-b border-border px-4 pb-2.5 pt-0.5">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-ink">
                        {text('Customer & Payment', 'ক্রেতা ও পেমেন্ট')}
                      </p>
                      <p className="truncate text-[11px] text-ink-500">
                        {checkoutProps.invoice} · {lineCount}{' '}
                        {text(lineCount === 1 ? 'item' : 'items', 'টি পণ্য')}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {hasItems && (
                        <button
                          type="button"
                          onClick={checkoutProps.onClear}
                          className="hisabiq-pos-pressable flex h-9 items-center gap-1 rounded-lg border border-border bg-card px-2.5 text-xs font-medium text-ink-500 hover:bg-danger-bg hover:text-danger"
                        >
                          <Trash2 className="size-3.5" /> {word('clear')}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onOpenChange(false)}
                        aria-label={text('Close checkout', 'পেমেন্ট বন্ধ করুন')}
                        className="hisabiq-pos-pressable flex size-9 items-center justify-center rounded-lg border border-border bg-card text-ink-500 hover:bg-ink-50 hover:text-ink"
                      >
                        <X className="size-4" />
                      </button>
                    </div>
                  </div>
                  <div className="flex-1 overflow-y-auto overscroll-contain pb-[max(0.75rem,env(safe-area-inset-bottom))]">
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
