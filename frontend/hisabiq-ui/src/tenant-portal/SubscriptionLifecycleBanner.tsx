import { Link } from 'react-router-dom';
import { AlertTriangle, Clock, Lock, Sparkles } from 'lucide-react';
import { useUiCopy } from '../i18n/useUiCopy';
import { formatPortalDate } from '../integration/tenant-portal-client.ts';
import { useTenantPortal } from './TenantPortalProvider';

/**
 * M14-W4: Lightweight subscription & plan-freeze lifecycle banner mounted inside AppShell.
 * Renders cleanly in Light + Dark modes only when action or awareness is needed
 * (TRIAL, GRACE/PAST_DUE, EXPIRED/SUSPENDED, or shop PLAN_FROZEN).
 */
export function SubscriptionLifecycleBanner() {
  const { text } = useUiCopy();
  const { isPreview, isOwner, unavailable, data } = useTenantPortal();

  if (isPreview || !isOwner || unavailable || !data?.subscription || !data?.shop) return null;

  const { subscription, shop } = data;
  const status = subscription.effectiveStatus;
  const isPlanFrozen = shop.billingState === 'PLAN_FROZEN';
  const isLocked = subscription.isLocked || status === 'EXPIRED' || status === 'SUSPENDED';
  const isGrace = status === 'GRACE' || status === 'PAST_DUE';
  const isTrial = status === 'TRIAL' && subscription.endsAtMs != null;

  if (!isPlanFrozen && !isLocked && !isGrace && !isTrial) {
    return null;
  }

  const nowMs = Date.now();
  const daysLeft =
    subscription.endsAtMs != null
      ? Math.max(0, Math.ceil((subscription.endsAtMs - nowMs) / 86_400_000))
      : null;

  if (isLocked) {
    return (
      <div
        role="alert"
        data-subscription-lifecycle-banner="locked"
        className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/30 bg-danger-bg px-4 py-3 text-xs text-danger"
      >
        <div className="flex min-w-0 items-start gap-2.5">
          <Lock className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <p className="font-semibold">
              {text(
                'Subscription expired — read-only mode active',
                'সাবস্ক্রিপশনের মেয়াদ শেষ — শুধুমাত্র দেখার মোড চালু আছে',
              )}
            </p>
            <p className="mt-0.5 opacity-90">
              {text(
                'New sales, purchases, and edits are paused. Reports, exports, cloud backups, and cash close remain available.',
                'নতুন বিক্রি, ক্রয় ও এডিট সাময়িকভাবে বন্ধ। রিপোর্ট, এক্সপোর্ট, ক্লাউড ব্যাকআপ ও ক্যাশ ক্লোজ চালু আছে।',
              )}
            </p>
          </div>
        </div>
        <Link
          to="/app/subscription"
          className="inline-flex h-8 shrink-0 items-center rounded-lg bg-danger px-3 text-xs font-medium text-white hover:opacity-90"
        >
          {text('Renew & Unlock', 'রিনিউ করুন')}
        </Link>
      </div>
    );
  }

  if (isPlanFrozen) {
    return (
      <div
        role="alert"
        data-subscription-lifecycle-banner="plan-frozen"
        className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning/40 bg-warning-bg px-4 py-3 text-xs text-warning"
      >
        <div className="flex min-w-0 items-start gap-2.5">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <p className="font-semibold">
              {text(
                'This business is Plan-Frozen (Read-Only)',
                'এই ব্যবসাটি প্ল্যান সীমার কারণে সাময়িক লক (শুধু দেখা যাবে)',
              )}
            </p>
            <p className="mt-0.5 opacity-90">
              {text(
                'Staff sign-in and new entries are paused under your current plan limit. Swap an active shop (1/month) or upgrade anytime.',
                'বর্তমান প্ল্যান সীমার কারণে স্টাফ লগইন ও নতুন এন্ট্রি বন্ধ। মাসে ১ বার সচল ব্যবসা পরিবর্তন বা প্ল্যান আপগ্রেড করতে পারবেন।',
              )}
            </p>
          </div>
        </div>
        <Link
          to="/app/subscription"
          className="inline-flex h-8 shrink-0 items-center rounded-lg bg-teal-600 px-3 text-xs font-medium text-white hover:bg-teal-700"
        >
          {text('Manage Businesses', 'ব্যবসা পরিচালনা')}
        </Link>
      </div>
    );
  }

  if (isGrace) {
    return (
      <div
        role="status"
        data-subscription-lifecycle-banner="grace"
        className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning/40 bg-warning-bg px-4 py-3 text-xs text-warning"
      >
        <div className="flex min-w-0 items-start gap-2.5">
          <Clock className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <p className="font-semibold">
              {text(
                `Grace period active until ${formatPortalDate(subscription.graceEndsAtMs)}`,
                `গ্রেস পিরিয়ড চালু আছে (${formatPortalDate(subscription.graceEndsAtMs)} পর্যন্ত)`,
              )}
            </p>
            <p className="mt-0.5 opacity-90">
              {text(
                'Submit your renewal payment proof before the grace deadline to avoid read-only mode.',
                'রিড-অনলি মোড এড়াতে গ্রেস সময় শেষ হওয়ার আগেই রিনিউ পেমেন্ট জমা দিন।',
              )}
            </p>
          </div>
        </div>
        <Link
          to="/app/subscription"
          className="inline-flex h-8 shrink-0 items-center rounded-lg bg-teal-600 px-3 text-xs font-medium text-white hover:bg-teal-700"
        >
          {text('Renew Now', 'এখনই রিনিউ করুন')}
        </Link>
      </div>
    );
  }

  return (
    <div
      role="status"
      data-subscription-lifecycle-banner="trial"
      className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-teal-200 bg-teal-50/70 px-4 py-2.5 text-xs text-teal-900 dark:border-teal-800 dark:bg-teal-950/50 dark:text-teal-100"
    >
      <div className="flex min-w-0 items-center gap-2">
        <Sparkles className="size-4 shrink-0 text-teal-600 dark:text-teal-300" aria-hidden="true" />
        <span className="truncate">
          {text(
            `${subscription.planName} Free Trial · ${daysLeft ?? 0} day(s) remaining (ends ${formatPortalDate(subscription.endsAtMs)})`,
            `${subscription.planName} ফ্রি ট্রায়াল · ${daysLeft ?? 0} দিন বাকি (শেষ ${formatPortalDate(subscription.endsAtMs)})`,
          )}
        </span>
      </div>
      <Link
        to="/app/subscription"
        className="inline-flex h-7 shrink-0 items-center rounded-md border border-teal-300 bg-card px-2.5 text-xs font-medium text-teal-800 hover:bg-teal-50 dark:border-teal-700 dark:text-teal-200 dark:hover:bg-teal-900/50"
      >
        {text('View Plans', 'প্ল্যান দেখুন')}
      </Link>
    </div>
  );
}
