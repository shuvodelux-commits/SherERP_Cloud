import { useCallback, useEffect, useState } from 'react';
import { ArrowLeftRight, Building2, Lock, Plus, ShieldAlert, Snowflake } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../components/Dialog';
import { useUiCopy } from '../i18n/useUiCopy';
import {
  BD_BUSINESS_CATEGORIES,
  createOwnerSelfServiceShop,
  downgradeFreezeOwnerShops,
  fetchOwnerAuthShops,
  swapOwnerFrozenShop,
  switchOwnerAuthShop,
  type OwnerShopSummaryItem,
  type PortalPlanItem,
} from '../integration/tenant-portal-client.ts';
import { useTenantPortal } from './TenantPortalProvider';

/**
 * Compact multi-shop switcher embedded inside TopBar's user menu when running in live `shererp` Owner mode.
 */
export function MultiShopMenuSection({
  activeShopId,
  onCloseMenu,
}: {
  activeShopId?: string;
  onCloseMenu: () => void;
}) {
  const { text } = useUiCopy();
  const { isPreview, isOwner, data } = useTenantPortal();
  const [shops, setShops] = useState<readonly OwnerShopSummaryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [error, setError] = useState('');

  const loadShops = useCallback(async () => {
    if (isPreview || !isOwner) return;
    setLoading(true);
    setError('');
    try {
      const res = await fetchOwnerAuthShops();
      if (res.ok && res.data && Array.isArray(res.data.shops)) {
        setShops(res.data.shops);
      } else if (data?.shopsSummary.shops?.length) {
        setShops(data.shopsSummary.shops);
      }
    } catch {
      if (data?.shopsSummary.shops?.length) setShops(data.shopsSummary.shops);
    } finally {
      setLoading(false);
    }
  }, [isPreview, isOwner, data]);

  useEffect(() => {
    void loadShops();
  }, [loadShops]);

  if (isPreview || !isOwner) return null;
  if (!loading && shops.length <= 1) return null;

  const onSwitch = async (target: OwnerShopSummaryItem) => {
    if (!target.accessEnabled || target.isCurrent || target.shopId === activeShopId) return;
    setSwitchingId(target.shopId);
    setError('');
    try {
      const res = await switchOwnerAuthShop(target.shopId);
      if (!res.ok) {
        setError(res.message || text('Could not switch business.', 'ব্যবসা বদলানো যায়নি।'));
        return;
      }
      onCloseMenu();
      toast.success(text(`Switched to ${target.displayName}`, `${target.displayName}-এ পরিবর্তন হয়েছে`));
      window.location.replace('/hisabiq#/app/dashboard');
      window.location.reload();
    } finally {
      setSwitchingId(null);
    }
  };

  return (
    <div data-shererp-multishop-menu="">
      <div className="my-1 h-px bg-ink-100" />
      <p className="px-2.5 py-1 text-[11px] font-medium text-ink-500">
        {text('Switch business', 'ব্যবসা বদলান')}
      </p>
      {loading && shops.length === 0 ? (
        <p className="px-2.5 py-1 text-[11px] text-ink-500">
          {text('Loading businesses…', 'ব্যবসা লোড হচ্ছে…')}
        </p>
      ) : (
        <div className="space-y-0.5">
          {shops.map((shop) => {
            const isCurrent = shop.isCurrent || shop.shopId === activeShopId;
            const locked = !shop.accessEnabled;
            return (
              <button
                key={shop.shopId}
                type="button"
                disabled={isCurrent || locked || switchingId !== null}
                onClick={() => void onSwitch(shop)}
                className={`flex h-9 w-full items-center justify-between gap-2 rounded-md px-2.5 py-1 text-left text-[13px] ${
                  isCurrent
                    ? 'bg-accent font-medium text-ink'
                    : locked
                      ? 'cursor-not-allowed text-ink-400 opacity-65'
                      : 'text-ink-700 hover:bg-ink-50'
                }`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Building2 className="size-4 shrink-0 text-ink-400" aria-hidden="true" />
                  <span className="truncate">{shop.displayName || shop.shopId.slice(0, 8)}</span>
                </span>
                {isCurrent ? (
                  <span className="shrink-0 text-[11px] font-medium text-teal-700 dark:text-teal-300">
                    {text('Active', 'চালু')}
                  </span>
                ) : locked ? (
                  <span className="shrink-0 text-[10px] font-medium text-danger">
                    {text('Frozen', 'লক')}
                  </span>
                ) : shop.billingState === 'PLAN_FROZEN' ? (
                  <span className="shrink-0 text-[10px] font-medium text-warning">
                    {text('Read-only', 'রিড-অনলি')}
                  </span>
                ) : switchingId === shop.shopId ? (
                  <span className="shrink-0 text-[11px] text-ink-400">…</span>
                ) : null}
              </button>
            );
          })}
        </div>
      )}
      {error && (
        <p role="alert" className="px-2.5 py-1 text-[11px] text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

export function AddBusinessModal({
  open,
  onClose,
  onCreated,
  isPreview,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: () => Promise<void>;
  isPreview: boolean;
}) {
  const { text } = useUiCopy();
  const [businessName, setBusinessName] = useState('');
  const [category, setCategory] = useState(BD_BUSINESS_CATEGORIES[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pendingNotice, setPendingNotice] = useState('');

  const submit = async () => {
    setError('');
    setPendingNotice('');
    if (businessName.trim().length < 2) {
      setError(text('Enter a business name (at least 2 characters).', 'ব্যবসার নাম লিখুন (কমপক্ষে ২ অক্ষর)।'));
      return;
    }
    if (isPreview) {
      toast.info(text('Preview mode: create business runs against live Control D1 in production.', 'প্রিভিউ মোড: লাইভ অ্যাকাউন্টে নতুন ব্যবসা তৈরি হবে।'));
      onClose();
      return;
    }
    setBusy(true);
    try {
      const res = await createOwnerSelfServiceShop({
        businessName: businessName.trim(),
        businessCategory: category,
      });
      if (!res.ok) {
        if (res.status === 402 || res.code === 'SHOP_LIMIT_REACHED') {
          setError(
            res.message ||
              text(
                'You have reached your plan shop limit. Upgrade your plan to add another business.',
                'আপনার প্ল্যানের ব্যবসা সীমা পূর্ণ হয়েছে। নতুন ব্যবসা যোগ করতে প্ল্যান আপগ্রেড করুন।',
              ),
          );
          return;
        }
        setError(res.message || text('Could not create business.', 'ব্যবসা তৈরি করা যায়নি।'));
        return;
      }
      if (res.status === 202 || res.data?.status === 'provisioning_pending') {
        setPendingNotice(
          res.data?.message ||
            text(
              'Provisioning request queued! Our team will allocate your new isolated database shortly.',
              'নতুন ব্যবসার অনুরোধ জমা হয়েছে! শীঘ্রই ডেটাবেস বরাদ্দ করা হবে।',
            ),
        );
        await onCreated();
        return;
      }
      toast.success(
        text(
          `Created ${res.data?.displayName || businessName.trim()} cleanly.`,
          `${res.data?.displayName || businessName.trim()} তৈরি হয়েছে।`,
        ),
      );
      setBusinessName('');
      await onCreated();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-md">
        <DialogTitle>{text('Add New Business', 'নতুন ব্যবসা যোগ করুন')}</DialogTitle>
        <DialogDescription>
          {text(
            'Each business gets its own isolated database under your single HisabIQ Owner account.',
            'প্রতিটি ব্যবসার জন্য আলাদা নিরাপদ ডেটাবেস থাকবে আপনার একই মালিক অ্যাকাউন্টের অধীনে।',
          )}
        </DialogDescription>
        <div className="mt-3 space-y-3 text-sm">
          <label className="block space-y-1">
            <span className="text-xs font-medium text-ink-700">{text('Business Name', 'ব্যবসার নাম')}</span>
            <Input
              value={businessName}
              onChange={(e) => setBusinessName(e.target.value)}
              placeholder={text('e.g. Dhaka Branch — Sanitary & Tiles', 'যেমন: ঢাকা শাখা — স্যানিটারি ও টাইলস')}
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium text-ink-700">{text('Category', 'ব্যবসার ধরন')}</span>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="h-9 w-full rounded-lg border border-input bg-card px-2.5 text-sm text-ink outline-none focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20"
            >
              {BD_BUSINESS_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
          {pendingNotice && (
            <p role="status" className="rounded-lg bg-info-bg p-3 text-xs text-info">
              {pendingNotice}
            </p>
          )}
          {error && (
            <p role="alert" className="rounded-lg bg-danger-bg p-3 text-xs text-danger">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={onClose} disabled={busy}>
              {text('Close', 'বন্ধ করুন')}
            </Button>
            {!pendingNotice && (
              <Button onClick={() => void submit()} disabled={busy}>
                {busy ? text('Creating…', 'তৈরি হচ্ছে…') : text('Create Business', 'ব্যবসা তৈরি করুন')}
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function DowngradeFreezeModal({
  open,
  onClose,
  shops,
  plans,
  currentMaxShops,
  onSaved,
  isPreview,
}: {
  open: boolean;
  onClose: () => void;
  shops: readonly OwnerShopSummaryItem[];
  plans: readonly PortalPlanItem[];
  currentMaxShops: number;
  onSaved: () => Promise<void>;
  isPreview: boolean;
}) {
  const { text } = useUiCopy();
  const [targetPlanCode, setTargetPlanCode] = useState(
    plans.find((p) => p.maxShops < Math.max(2, shops.length))?.code || 'COUNTER',
  );
  const selectedPlan = plans.find((p) => p.code === targetPlanCode);
  const maxKeep = selectedPlan?.maxShops ?? Math.max(1, currentMaxShops);
  const eligible = shops.filter((s) => s.accessEnabled);
  const [keepIds, setKeepIds] = useState<string[]>(() =>
    eligible.slice(0, maxKeep).map((s) => s.shopId),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setKeepIds((prev) => {
      const valid = prev.filter((id) => eligible.some((s) => s.shopId === id)).slice(0, maxKeep);
      return valid.length > 0 ? valid : eligible.slice(0, maxKeep).map((s) => s.shopId);
    });
  }, [maxKeep, eligible.length]);

  const toggleKeep = (shopId: string) => {
    setKeepIds((prev) => {
      if (prev.includes(shopId)) return prev.filter((id) => id !== shopId);
      if (prev.length >= maxKeep) return [...prev.slice(1), shopId];
      return [...prev, shopId];
    });
  };

  const submit = async () => {
    setError('');
    if (keepIds.length === 0 || keepIds.length > maxKeep) {
      setError(text(`Select up to ${maxKeep} business(es) to keep active.`, `সর্বোচ্চ ${maxKeep}টি সচল ব্যবসা নির্বাচন করুন।`));
      return;
    }
    if (isPreview) {
      toast.info(text('Preview mode: downgrade freeze applies to live Owner accounts.', 'প্রিভিউ মোড: এটি লাইভ অ্যাকাউন্টে কাজ করে।'));
      onClose();
      return;
    }
    setBusy(true);
    try {
      const res = await downgradeFreezeOwnerShops({
        keepActiveShopIds: keepIds,
        targetPlanCode,
        reason: 'Owner downgrade active shop selection',
      });
      if (!res.ok) {
        setError(res.message || text('Could not apply freeze selection.', 'নির্বাচন সংরক্ষণ করা যায়নি।'));
        return;
      }
      toast.success(text('Updated active and Plan-Frozen businesses.', 'সচল ও প্ল্যান-লক ব্যবসা আপডেট হয়েছে।'));
      await onSaved();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogTitle>{text('Choose Active Businesses for Downgrade', 'ডাউনগ্রেডের জন্য সচল ব্যবসা নির্বাচন')}</DialogTitle>
        <DialogDescription>
          {text(
            'Unselected businesses enter Plan-Frozen (Read-Only) mode — your data & backups stay safe, and you can swap once per month.',
            'অনির্বাচিত ব্যবসাগুলো রিড-অনলি (প্ল্যান-লক) মোডে থাকবে — আপনার ডেটা ও ব্যাকআপ নিরাপদ থাকবে এবং মাসে ১ বার পরিবর্তন করতে পারবেন।',
          )}
        </DialogDescription>
        <div className="mt-3 space-y-3 text-sm">
          <label className="block space-y-1">
            <span className="text-xs font-medium text-ink-700">{text('Target Plan', 'লক্ষ্য প্ল্যান')}</span>
            <select
              value={targetPlanCode}
              onChange={(e) => setTargetPlanCode(e.target.value)}
              className="h-9 w-full rounded-lg border border-input bg-card px-2.5 text-sm text-ink"
            >
              {plans.map((p) => (
                <option key={p.code} value={p.code}>
                  {p.name} ({p.maxShops} {p.maxShops === 1 ? 'shop' : 'shops'})
                </option>
              ))}
            </select>
          </label>
          <div className="space-y-2">
            <p className="text-xs font-medium text-ink-600">
              {text(`Select up to ${maxKeep} active business(es):`, `সর্বোচ্চ ${maxKeep}টি সচল ব্যবসা বাছাই করুন:`)}
            </p>
            {shops.map((s) => {
              const checked = keepIds.includes(s.shopId);
              const secFrozen = !s.accessEnabled;
              return (
                <label
                  key={s.shopId}
                  className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-xs ${
                    secFrozen
                      ? 'cursor-not-allowed border-border opacity-55'
                      : checked
                        ? 'border-teal-500 bg-teal-50/50 dark:bg-teal-950/40'
                        : 'border-border bg-card'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={secFrozen}
                      onChange={() => toggleKeep(s.shopId)}
                      className="size-4 accent-teal-600"
                    />
                    <span className="font-medium text-ink">{s.displayName}</span>
                  </span>
                  <span className="text-[11px] text-ink-500">
                    {secFrozen
                      ? text('Security Frozen', 'সিকিউরিটি লক')
                      : checked
                        ? text('Keep Active', 'সচল থাকবে')
                        : text('Will Plan-Freeze', 'রিড-অনলি হবে')}
                  </span>
                </label>
              );
            })}
          </div>
          {error && <p role="alert" className="rounded-lg bg-danger-bg p-2.5 text-xs text-danger">{error}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={onClose} disabled={busy}>
              {text('Cancel', 'বাতিল')}
            </Button>
            <Button onClick={() => void submit()} disabled={busy}>
              {busy ? text('Saving…', 'সংরক্ষণ হচ্ছে…') : text('Apply Selection', 'সংরক্ষণ করুন')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function SwapFrozenShopModal({
  open,
  onClose,
  shops,
  monthlySwapUsed,
  dhakaYearMonth,
  onSwapped,
  isPreview,
}: {
  open: boolean;
  onClose: () => void;
  shops: readonly OwnerShopSummaryItem[];
  monthlySwapUsed: boolean;
  dhakaYearMonth: string;
  onSwapped: () => Promise<void>;
  isPreview: boolean;
}) {
  const { text } = useUiCopy();
  const activeShops = shops.filter((s) => s.accessEnabled && s.billingState === 'ACTIVE');
  const frozenShops = shops.filter((s) => s.accessEnabled && s.billingState === 'PLAN_FROZEN');
  const [freezeShopId, setFreezeShopId] = useState(activeShops[0]?.shopId || '');
  const [unfreezeShopId, setUnfreezeShopId] = useState(frozenShops[0]?.shopId || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    setError('');
    if (!freezeShopId || !unfreezeShopId) {
      setError(text('Select both an active shop and a Plan-Frozen shop to swap.', 'একটি সচল ও একটি প্ল্যান-লক ব্যবসা নির্বাচন করুন।'));
      return;
    }
    if (isPreview) {
      toast.info(text('Preview mode: monthly shop swap runs against live Control D1.', 'প্রিভিউ মোড: মাসিক সোয়াপ লাইভ অ্যাকাউন্টে কাজ করে।'));
      onClose();
      return;
    }
    setBusy(true);
    try {
      const res = await swapOwnerFrozenShop({
        freezeShopId,
        unfreezeShopId,
        reason: 'Owner monthly active/frozen business swap',
      });
      if (!res.ok) {
        setError(res.message || text('Monthly swap could not be completed.', 'ব্যবসা পরিবর্তন করা যায়নি।'));
        return;
      }
      toast.success(text(`Swapped active business for ${dhakaYearMonth}.`, `${dhakaYearMonth} মাসের সচল ব্যবসা পরিবর্তন হয়েছে।`));
      await onSwapped();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-md">
        <DialogTitle>{text('Monthly Business Swap (1 / Month)', 'মাসিক ব্যবসা পরিবর্তন (মাসে ১ বার)')}</DialogTitle>
        <DialogDescription>
          {text(
            `Allowed once per Asia/Dhaka calendar month (${dhakaYearMonth}). Security-frozen shops cannot be swapped.`,
            `প্রতি বাংলা/ঢাকা মাসে (${dhakaYearMonth}) ১ বার সচল ও প্ল্যান-লক ব্যবসা অদলবদল করা যাবে।`,
          )}
        </DialogDescription>
        <div className="mt-3 space-y-3 text-sm">
          {monthlySwapUsed ? (
            <p role="status" className="rounded-lg bg-warning-bg p-3 text-xs text-warning">
              {text(
                `You have already used your monthly shop swap for ${dhakaYearMonth}. Your next swap opens next month.`,
                `${dhakaYearMonth} মাসের পরিবর্তন কোটা ব্যবহৃত হয়েছে। পরের মাসে আবার পরিবর্তন করতে পারবেন।`,
              )}
            </p>
          ) : activeShops.length === 0 || frozenShops.length === 0 ? (
            <p className="rounded-lg bg-ink-50 p-3 text-xs text-ink-600">
              {text(
                'You need at least one Active business and one Plan-Frozen business to perform a swap.',
                'অদলবদল করতে কমপক্ষে ১টি সচল ও ১টি প্ল্যান-লক ব্যবসা থাকতে হবে।',
              )}
            </p>
          ) : (
            <>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-ink-700">{text('Move to Plan-Frozen (Read-Only)', 'রিড-অনলি করবেন')}</span>
                <select
                  value={freezeShopId}
                  onChange={(e) => setFreezeShopId(e.target.value)}
                  className="h-9 w-full rounded-lg border border-input bg-card px-2.5 text-sm text-ink"
                >
                  {activeShops.map((s) => (
                    <option key={s.shopId} value={s.shopId}>
                      {s.displayName}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-ink-700">{text('Reactivate to Active', 'সচল করবেন')}</span>
                <select
                  value={unfreezeShopId}
                  onChange={(e) => setUnfreezeShopId(e.target.value)}
                  className="h-9 w-full rounded-lg border border-input bg-card px-2.5 text-sm text-ink"
                >
                  {frozenShops.map((s) => (
                    <option key={s.shopId} value={s.shopId}>
                      {s.displayName}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          {error && <p role="alert" className="rounded-lg bg-danger-bg p-2.5 text-xs text-danger">{error}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={onClose} disabled={busy}>
              {text('Close', 'বন্ধ করুন')}
            </Button>
            {!monthlySwapUsed && activeShops.length > 0 && frozenShops.length > 0 && (
              <Button onClick={() => void submit()} disabled={busy}>
                {busy ? text('Swapping…', 'পরিবর্তন হচ্ছে…') : text('Confirm Monthly Swap', 'পরিবর্তন নিশ্চিত করুন')}
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function BusinessesManagerSection({
  shops,
  plans,
  activeShopCount,
  maxShops,
  monthlySwapUsed,
  dhakaYearMonth,
  isPreview,
  onRefresh,
}: {
  shops: readonly OwnerShopSummaryItem[];
  plans: readonly PortalPlanItem[];
  activeShopCount: number;
  maxShops: number;
  monthlySwapUsed: boolean;
  dhakaYearMonth: string;
  isPreview: boolean;
  onRefresh: () => Promise<void>;
}) {
  const { text } = useUiCopy();
  const [addOpen, setAddOpen] = useState(false);
  const [downgradeOpen, setDowngradeOpen] = useState(false);
  const [swapOpen, setSwapOpen] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);

  const hasPlanFrozen = shops.some((s) => s.accessEnabled && s.billingState === 'PLAN_FROZEN');

  const onSwitch = async (shop: OwnerShopSummaryItem) => {
    if (isPreview) {
      toast.info(text('Preview mode: shop switching reloads the target Shop D1 in live mode.', 'প্রিভিউ মোড: লাইভ মোডে ব্যবসা পরিবর্তন হবে।'));
      return;
    }
    setSwitchingId(shop.shopId);
    try {
      const res = await switchOwnerAuthShop(shop.shopId);
      if (!res.ok) {
        toast.error(res.message || text('Could not switch business.', 'ব্যবসা বদলানো যায়নি।'));
        return;
      }
      toast.success(text(`Switched to ${shop.displayName}`, `${shop.displayName}-এ পরিবর্তন হয়েছে`));
      window.location.replace('/hisabiq#/app/dashboard');
      window.location.reload();
    } finally {
      setSwitchingId(null);
    }
  };

  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-card" data-portal-businesses-section="">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-semibold text-ink">
            {text('My Businesses', 'আমার ব্যবসা প্রতিষ্ঠান')}
          </h2>
          <p className="mt-0.5 text-xs text-ink-500">
            {text(
              `${activeShopCount} of ${maxShops} active business slot(s) used · ${shops.length} total shop(s)`,
              `${maxShops}টির মধ্যে ${activeShopCount}টি সচল ব্যবসা ব্যবহৃত · মোট ${shops.length}টি ব্যবসা`,
            )}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => setAddOpen(true)} data-add-business-btn="">
            <Plus className="size-4" aria-hidden="true" />
            {text('Add Business', 'নতুন ব্যবসা')}
          </Button>
          {shops.length > 1 && (
            <Button size="sm" variant="outline" onClick={() => setDowngradeOpen(true)} data-downgrade-freeze-btn="">
              <Snowflake className="size-4" aria-hidden="true" />
              {text('Downgrade Selection', 'সচল ব্যবসা নির্বাচন')}
            </Button>
          )}
          {hasPlanFrozen && (
            <Button
              size="sm"
              variant="outline"
              disabled={monthlySwapUsed}
              onClick={() => setSwapOpen(true)}
              data-swap-frozen-btn=""
            >
              <ArrowLeftRight className="size-4" aria-hidden="true" />
              {monthlySwapUsed
                ? text(`Swapped (${dhakaYearMonth})`, `পরিবর্তিত (${dhakaYearMonth})`)
                : text('Monthly Swap', 'মাসিক সোয়াপ')}
            </Button>
          )}
        </div>
      </div>

      <ul className="divide-y divide-border rounded-lg border border-border">
        {shops.map((shop) => (
          <li key={shop.shopId} className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <Building2 className="size-4 shrink-0 text-teal-600" aria-hidden="true" />
                <span className="font-medium text-ink">{shop.displayName || shop.shopId.slice(0, 8)}</span>
                {shop.isCurrent && (
                  <span className="rounded-md bg-teal-50 px-1.5 py-0.5 text-[11px] font-medium text-teal-800 dark:bg-teal-950/70 dark:text-teal-200">
                    {text('Current', 'বর্তমান')}
                  </span>
                )}
                {!shop.accessEnabled ? (
                  <span className="inline-flex items-center gap-1 rounded-md bg-danger-bg px-1.5 py-0.5 text-[11px] font-medium text-danger">
                    <ShieldAlert className="size-3" aria-hidden="true" />
                    {text('Security Frozen', 'সিকিউরিটি লক')}
                  </span>
                ) : shop.billingState === 'PLAN_FROZEN' ? (
                  <span className="inline-flex items-center gap-1 rounded-md bg-warning-bg px-1.5 py-0.5 text-[11px] font-medium text-warning">
                    <Lock className="size-3" aria-hidden="true" />
                    {text('Plan-Frozen (Read-Only)', 'প্ল্যান-লক (রিড-অনলি)')}
                  </span>
                ) : (
                  <span className="rounded-md bg-success-bg px-1.5 py-0.5 text-[11px] font-medium text-success">
                    {text('Active', 'সচল')}
                  </span>
                )}
              </div>
              {shop.frozenReason && (
                <p className="mt-0.5 text-xs text-ink-500">{shop.frozenReason}</p>
              )}
            </div>
            {!shop.isCurrent && shop.accessEnabled && (
              <Button
                size="sm"
                variant="outline"
                disabled={switchingId !== null}
                onClick={() => void onSwitch(shop)}
              >
                {switchingId === shop.shopId ? text('Switching…', 'পরিবর্তন হচ্ছে…') : text('Switch to Shop', 'এই ব্যবসায় যান')}
              </Button>
            )}
          </li>
        ))}
      </ul>

      <AddBusinessModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onCreated={onRefresh}
        isPreview={isPreview}
      />
      <DowngradeFreezeModal
        open={downgradeOpen}
        onClose={() => setDowngradeOpen(false)}
        shops={shops}
        plans={plans}
        currentMaxShops={maxShops}
        onSaved={onRefresh}
        isPreview={isPreview}
      />
      <SwapFrozenShopModal
        open={swapOpen}
        onClose={() => setSwapOpen(false)}
        shops={shops}
        monthlySwapUsed={monthlySwapUsed}
        dhakaYearMonth={dhakaYearMonth}
        onSwapped={onRefresh}
        isPreview={isPreview}
      />
    </section>
  );
}
