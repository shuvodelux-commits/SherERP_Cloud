import { CheckCircle2, Cloud, ExternalLink, Gift, ShieldCheck, Sparkles, X, Zap } from 'lucide-react';
import { getDemoShopPreset } from '../../data/demoShopPresets';
import { buildDemoTrialSignupUrl, type DemoShopCategoryId } from '../../utils/demoSandbox';

interface DemoTrialModalProps {
  readonly open: boolean;
  readonly category: DemoShopCategoryId;
  readonly shopName: string;
  readonly baseSignupUrl?: string;
  readonly onClose: () => void;
}

const PLANS = [
  {
    name: 'Starter',
    nameBn: 'স্টার্টার',
    price: '৳490',
    daily: '~৳16 / day',
    bestFor: 'Single shop · 2 staff PIN logins',
    features: [
      'Unlimited POS bills, 6 branded invoice designs & thermal print',
      'Live FIFO/FEFO stock, multi-unit & Bangla + English UI',
      'Automatic Cloudflare cloud backup & offline POS sync',
    ],
    highlighted: false,
  },
  {
    name: 'Growth',
    nameBn: 'গ্রোথ (সবচেয়ে জনপ্রিয়)',
    price: '৳990',
    daily: '~৳33 / day',
    bestFor: 'Growing retail & wholesale · Up to 8 staff',
    features: [
      'Everything in Starter + Tiles Sqft, Serial/IMEI & Warranty',
      'Multi-role Party Ledger, 1-click WhatsApp & SMS due reminders',
      'Free onboarding setup & Excel product import support',
    ],
    highlighted: true,
  },
  {
    name: 'Business',
    nameBn: 'বিজনেস',
    price: '৳1,890',
    daily: '~৳63 / day',
    bestFor: 'Multi-counter & high-volume shops',
    features: [
      'Unlimited staff roles, audit ledger & priority support',
      'Custom Business Pad printing & advanced financial reports',
      'Dedicated data migration assistance from Excel / Khata',
    ],
    highlighted: false,
  },
] as const;

export function DemoTrialModal({
  open,
  category,
  shopName,
  baseSignupUrl,
  onClose,
}: DemoTrialModalProps) {
  if (!open) return null;

  const preset = getDemoShopPreset(category);
  const displayShop = shopName.trim() || preset.defaultShopName;
  const trialSignupUrl = buildDemoTrialSignupUrl({
    baseUrl: baseSignupUrl,
    shopName: displayShop,
    categoryLabel: preset.meta.signupCategory,
    trialDays: 15,
  });

  return (
    <div
      data-demo-trial-modal=""
      data-print-hide=""
      role="dialog"
      aria-modal="true"
      aria-labelledby="demo-trial-title"
      className="fixed inset-0 z-[95] flex items-center justify-center bg-black/55 p-3 backdrop-blur-[2px] sm:p-6"
    >
      <div className="relative flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-border bg-card text-ink shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-border bg-teal-50/60 px-5 py-4 dark:bg-teal-950/30">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-teal-600 px-2.5 py-0.5 text-[11px] font-semibold text-white">
                <Gift className="size-3" aria-hidden="true" />
                15-Day Free Trial
              </span>
              <span lang="bn" className="font-bn text-xs font-medium text-teal-800 dark:text-teal-300">
                ১৫ দিনের ফ্রি ট্রায়াল · কোনো কার্ড লাগবে না
              </span>
            </div>
            <h2 id="demo-trial-title" className="mt-1.5 text-lg font-semibold tracking-tight text-ink">
              Launch {displayShop} on permanent cloud ERP
            </h2>
            <p className="mt-0.5 text-xs text-ink-600">
              Keep your real stock, customer dues, cash drawer &amp; clean branded invoices synced across phone and PC.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close trial modal"
            className="rounded-full p-1.5 text-ink-500 transition-colors hover:bg-ink-100 hover:text-ink"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>

        <div className="overflow-y-auto px-5 py-4 space-y-4">
          <div className="grid gap-2.5 sm:grid-cols-3">
            <div className="flex items-start gap-2 rounded-xl border border-border bg-background p-3">
              <Cloud className="mt-0.5 size-4 shrink-0 text-teal-600" aria-hidden="true" />
              <div className="text-xs">
                <p className="font-semibold text-ink">Dedicated Cloud DB</p>
                <p className="text-[11px] text-ink-500">Your shop data never resets when you close the browser.</p>
              </div>
            </div>
            <div className="flex items-start gap-2 rounded-xl border border-border bg-background p-3">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-teal-600" aria-hidden="true" />
              <div className="text-xs">
                <p className="font-semibold text-ink">Staff PIN &amp; Audit Control</p>
                <p className="text-[11px] text-ink-500">Give cashiers 6-digit login without exposing owner profits.</p>
              </div>
            </div>
            <div className="flex items-start gap-2 rounded-xl border border-border bg-background p-3">
              <Zap className="mt-0.5 size-4 shrink-0 text-teal-600" aria-hidden="true" />
              <div className="text-xs">
                <p className="font-semibold text-ink">Free Setup &amp; Import</p>
                <p className="text-[11px] text-ink-500">We help import your existing product list for free during trial.</p>
              </div>
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-3">
            {PLANS.map((plan) => (
              <div
                key={plan.name}
                className={
                  'flex flex-col rounded-xl border p-3.5 ' +
                  (plan.highlighted
                    ? 'border-teal-600 bg-teal-50/40 ring-1 ring-teal-600/25 dark:bg-teal-950/30'
                    : 'border-border bg-background')
                }
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-ink">{plan.name}</span>
                  {plan.highlighted && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-teal-600 px-2 py-0.5 text-[10px] font-semibold text-white">
                      <Sparkles className="size-2.5" aria-hidden="true" />
                      Popular
                    </span>
                  )}
                </div>
                <span lang="bn" className="font-bn text-[11px] text-ink-500">
                  {plan.nameBn}
                </span>
                <div className="mt-2 flex items-baseline gap-1.5">
                  <span className="text-xl font-bold tracking-tight text-ink">{plan.price}</span>
                  <span className="text-[11px] text-ink-500">/month · {plan.daily}</span>
                </div>
                <p className="mt-1 text-[11px] font-medium text-teal-700 dark:text-teal-300">
                  {plan.bestFor}
                </p>
                <ul className="mt-2.5 flex-1 space-y-1.5 text-[11px] text-ink-600">
                  {plan.features.map((feat) => (
                    <li key={feat} className="flex items-start gap-1.5">
                      <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-teal-600" aria-hidden="true" />
                      <span>{feat}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-teal-200 bg-teal-50/60 px-4 py-3 dark:border-teal-800/60 dark:bg-teal-950/40">
            <div className="min-w-0 text-xs">
              <p className="font-semibold text-ink">
                Start free for 15 days — pay only if HisabIQ saves you time every day.
              </p>
              <p lang="bn" className="font-bn mt-0.5 text-[11px] text-ink-600">
                ১৫ দিন বিনামূল্যে চালান — আপনার দোকান ({displayShop}) এবং ক্যাটাগরি ({preset.meta.labelBn}) অটো-সেটআপ থাকবে।
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="inline-flex h-9 items-center rounded-full border border-border bg-card px-4 text-xs font-medium text-ink-600 transition-colors hover:bg-ink-50"
              >
                Keep exploring
              </button>
              <a
                href={trialSignupUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-demo-request-trial-cta=""
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-teal-600 px-5 text-xs font-semibold text-white transition-colors hover:bg-teal-700"
              >
                <span>Request 15-Day Free Trial</span>
                <ExternalLink className="size-3.5" aria-hidden="true" />
              </a>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
