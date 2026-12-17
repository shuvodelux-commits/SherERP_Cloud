import { useState, type FormEvent } from 'react';
import { Check, Sparkles, Store, X } from 'lucide-react';
import { DEMO_SHOP_CATEGORIES, getDemoShopPreset } from '../../data/demoShopPresets';
import type { DemoShopCategoryId } from '../../utils/demoSandbox';

interface DemoRegistrationModalProps {
  readonly open: boolean;
  readonly initialCategory: DemoShopCategoryId;
  readonly initialShopName?: string;
  readonly initialOwnerName?: string;
  readonly canDismiss?: boolean;
  readonly onClose: () => void;
  readonly onLaunch: (input: {
    category: DemoShopCategoryId;
    shopName: string;
    ownerName: string;
  }) => void;
}

export function DemoRegistrationModal({
  open,
  initialCategory,
  initialShopName = '',
  initialOwnerName = '',
  canDismiss = true,
  onClose,
  onLaunch,
}: DemoRegistrationModalProps) {
  const [category, setCategory] = useState<DemoShopCategoryId>(initialCategory);
  const [shopName, setShopName] = useState(initialShopName);
  const [ownerName, setOwnerName] = useState(initialOwnerName);

  if (!open) return null;

  const activePreset = getDemoShopPreset(category);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    onLaunch({
      category,
      shopName: shopName.trim() || activePreset.defaultShopName,
      ownerName: ownerName.trim() || activePreset.defaultOwnerName,
    });
  };

  return (
    <div
      data-demo-registration-modal=""
      data-print-hide=""
      role="dialog"
      aria-modal="true"
      aria-labelledby="demo-reg-title"
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/55 p-3 backdrop-blur-[2px] sm:p-6"
    >
      <div className="relative flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-card text-ink shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-teal-50 px-2.5 py-0.5 text-[11px] font-semibold text-teal-700 dark:bg-teal-950/60 dark:text-teal-300">
              <Sparkles className="size-3" aria-hidden="true" />
              Interactive Demo · No sign-up required
            </span>
            <h2 id="demo-reg-title" className="mt-1.5 text-lg font-semibold tracking-tight text-ink">
              Try HisabIQ with your shop type
            </h2>
            <p className="mt-0.5 text-xs text-ink-500">
              Choose your business category to load realistic products, units, invoices &amp; reports in seconds.{' '}
              <span lang="bn" className="font-bn">আপনার ব্যবসার ধরন বাছুন এবং সরাসরি ডেমো চালিয়ে দেখুন।</span>
            </p>
          </div>
          {canDismiss && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close demo setup"
              className="rounded-full p-1.5 text-ink-500 transition-colors hover:bg-ink-100 hover:text-ink"
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          )}
        </div>

        <form onSubmit={handleSubmit} className="overflow-y-auto px-5 py-4 space-y-4">
          <div>
            <p className="mb-2 text-xs font-semibold text-ink">
              1. Choose your business category{' '}
              <span lang="bn" className="font-bn font-normal text-ink-500">· ব্যবসার ধরন</span>
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              {DEMO_SHOP_CATEGORIES.map((cat) => {
                const selected = cat.id === category;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    data-demo-category-option={cat.id}
                    onClick={() => setCategory(cat.id)}
                    aria-pressed={selected}
                    className={
                      'group relative flex flex-col items-start rounded-xl border p-3 text-left transition-all duration-200 ' +
                      (selected
                        ? 'border-teal-600 bg-teal-50/70 ring-1 ring-teal-600/30 dark:bg-teal-950/40'
                        : 'border-border bg-background hover:border-ink-300 hover:bg-ink-50/60')
                    }
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="text-[13px] font-semibold text-ink">{cat.label}</span>
                      <span
                        className={
                          'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ' +
                          (selected
                            ? 'bg-teal-600 text-white'
                            : 'bg-ink-100 text-ink-600')
                        }
                      >
                        {selected && <Check className="size-2.5" aria-hidden="true" />}
                        {cat.highlightBadge}
                      </span>
                    </div>
                    <span lang="bn" className="font-bn mt-0.5 text-[11px] text-ink-500">
                      {cat.labelBn}
                    </span>
                    <span className="mt-1 text-[11px] leading-snug text-ink-500">{cat.tagline}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid gap-3 rounded-xl border border-border bg-ink-50/50 p-3.5 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-ink">
                2. Your shop name{' '}
                <span className="font-normal text-ink-500">(shown on live invoices)</span>
              </span>
              <input
                type="text"
                value={shopName}
                onChange={(e) => setShopName(e.target.value)}
                placeholder={activePreset.defaultShopName}
                maxLength={120}
                className="h-9 w-full rounded-lg border border-border bg-card px-3 text-xs text-ink placeholder:text-ink-400 focus:border-teal-600 focus:outline-none"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-ink">
                Your name <span className="font-normal text-ink-500">(optional)</span>
              </span>
              <input
                type="text"
                value={ownerName}
                onChange={(e) => setOwnerName(e.target.value)}
                placeholder={activePreset.defaultOwnerName}
                maxLength={80}
                className="h-9 w-full rounded-lg border border-border bg-card px-3 text-xs text-ink placeholder:text-ink-400 focus:border-teal-600 focus:outline-none"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
            <p className="text-[11px] text-ink-500">
              Runs 100% safely in your browser · Switch shop type or reset anytime.
            </p>
            <div className="flex items-center gap-2">
              {canDismiss && (
                <button
                  type="button"
                  onClick={onClose}
                  className="inline-flex h-9 items-center rounded-full border border-border px-4 text-xs font-medium text-ink-600 transition-colors hover:bg-ink-50"
                >
                  Cancel
                </button>
              )}
              <button
                type="submit"
                data-demo-launch-button=""
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-teal-600 px-5 text-xs font-semibold text-white transition-colors hover:bg-teal-700"
              >
                <Store className="size-3.5" aria-hidden="true" />
                <span>Launch Demo Shop</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
