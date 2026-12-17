import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  CheckCircle2,
  Cloud,
  Gift,
  RotateCcw,
  Sparkles,
  Store,
  X,
} from 'lucide-react';
import { DEMO_SHOP_CATEGORIES, getDemoShopPreset } from '../../data/demoShopPresets';
import { applyDemoShopPreset } from '../../utils/applyDemoShopPreset';
import {
  DEMO_PROFILE_CHANGED_EVENT,
  DEMO_VALUE_STEPS,
  buildDemoTrialSignupUrl,
  dismissDemoBackupNudge,
  markDemoStepDone,
  readDemoShopProfile,
  recordDemoAction,
  resetDemoSandbox,
  resolveDemoCategoryFromSearch,
  resolveDemoSignupUrl,
  shouldShowBackupNudge,
  type DemoShopCategoryId,
  type DemoShopProfile,
} from '../../utils/demoSandbox';
import { DemoRegistrationModal } from './DemoRegistrationModal';
import { DemoTrialModal } from './DemoTrialModal';

export function DemoModeBanner() {
  const location = useLocation();
  const navigate = useNavigate();
  const env = (import.meta as ImportMeta & {
    env?: { VITE_HISABIQ_DEMO_SIGNUP_URL?: string };
  }).env;
  const baseSignupUrl = resolveDemoSignupUrl(env?.VITE_HISABIQ_DEMO_SIGNUP_URL);

  const [profile, setProfile] = useState<DemoShopProfile | null>(() => readDemoShopProfile());
  const [regOpen, setRegOpen] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const urlCat = resolveDemoCategoryFromSearch(window.location.search);
    return !urlCat && !readDemoShopProfile();
  });
  const [trialOpen, setTrialOpen] = useState(false);

  const activeCategory: DemoShopCategoryId = profile?.category ?? 'hardware';
  const activePreset = getDemoShopPreset(activeCategory);
  const activeShopName = profile?.shopName || activePreset.defaultShopName;

  useEffect(() => {
    const syncProfile = () => setProfile(readDemoShopProfile());
    window.addEventListener(DEMO_PROFILE_CHANGED_EVENT, syncProfile);
    return () => window.removeEventListener(DEMO_PROFILE_CHANGED_EVENT, syncProfile);
  }, []);

  // Track value moments and natural interaction count as visitor explores the demo
  useEffect(() => {
    if (!profile) return;
    let updated = recordDemoAction();
    if (location.pathname.includes('/app/pos')) {
      updated = markDemoStepDone('pos-sale') ?? updated;
    } else if (location.pathname.includes('/app/reports')) {
      updated = markDemoStepDone('view-report') ?? updated;
    } else if (location.pathname.includes('/app/parties')) {
      updated = markDemoStepDone('due-reminder') ?? updated;
    }
    if (updated) setProfile(updated);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname]);

  const handleCategorySwitch = (nextCategory: DemoShopCategoryId) => {
    const nextPreset = getDemoShopPreset(nextCategory);
    const updated = applyDemoShopPreset({
      category: nextCategory,
      shopName: nextPreset.defaultShopName,
      ownerName: nextPreset.defaultOwnerName,
    });
    setProfile(updated);
  };

  const handleLaunchCustomDemo = (input: {
    category: DemoShopCategoryId;
    shopName: string;
    ownerName: string;
  }) => {
    const updated = applyDemoShopPreset(input);
    setProfile(updated);
    setRegOpen(false);
    navigate('/app/dashboard');
  };

  const handleDismissNudge = () => {
    const updated = dismissDemoBackupNudge();
    if (updated) setProfile(updated);
  };

  const completedCount = profile?.completedSteps.length ?? 0;
  const nextStep =
    DEMO_VALUE_STEPS.find((s) => !(profile?.completedSteps ?? []).includes(s.id)) ??
    DEMO_VALUE_STEPS[0];
  const showNudge = shouldShowBackupNudge(profile);
  const directTrialUrl = buildDemoTrialSignupUrl({
    baseUrl: baseSignupUrl,
    shopName: activeShopName,
    categoryLabel: activePreset.meta.signupCategory,
    trialDays: 15,
  });

  return (
    <>
      <div
        data-demo-banner=""
        data-print-hide=""
        role="region"
        aria-label="Interactive demo mode"
        className="sticky top-0 z-[60] border-b border-border/20 bg-inverse text-xs text-inverse-foreground"
      >
        <div className="flex min-h-10 flex-wrap items-center justify-between gap-2 px-3 py-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 font-semibold tracking-tight">
              <Sparkles className="size-3.5 shrink-0 opacity-90" aria-hidden="true" />
              <span>Interactive Demo</span>
            </span>

            <label className="inline-flex items-center gap-1.5">
              <span className="sr-only">Switch demo shop category</span>
              <select
                aria-label="Switch demo shop category"
                data-demo-category-select=""
                value={activeCategory}
                onChange={(e) => handleCategorySwitch(e.target.value as DemoShopCategoryId)}
                className="h-7 rounded-full border border-inverse-foreground/25 bg-inverse px-2.5 text-[11px] font-medium text-inverse-foreground focus:outline-none focus:ring-2 focus:ring-inverse-foreground/50"
              >
                {DEMO_SHOP_CATEGORIES.map((cat) => (
                  <option key={cat.id} value={cat.id} className="bg-card text-ink">
                    {cat.label} ({cat.highlightBadge})
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              onClick={() => setRegOpen(true)}
              className="hidden h-7 items-center gap-1 rounded-full border border-inverse-foreground/20 px-2.5 text-[11px] font-medium text-inverse-foreground/90 transition-colors hover:bg-inverse-foreground/10 sm:inline-flex"
            >
              <Store className="size-3" aria-hidden="true" />
              <span>Customize shop</span>
            </button>

            <button
              type="button"
              onClick={() => navigate(nextStep.route)}
              title={`Next: ${nextStep.label}`}
              className="hidden h-7 items-center gap-1.5 rounded-full bg-inverse-foreground/10 px-2.5 text-[11px] text-inverse-foreground/90 transition-colors hover:bg-inverse-foreground/15 lg:inline-flex"
            >
              <CheckCircle2 className="size-3 text-teal-300" aria-hidden="true" />
              <span>
                Tour {completedCount}/{DEMO_VALUE_STEPS.length}: {nextStep.label}
              </span>
            </button>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => resetDemoSandbox()}
              className="inline-flex h-7 items-center gap-1.5 rounded-full border border-inverse-foreground/25 px-2.5 text-[11px] font-medium text-inverse-foreground transition-colors hover:bg-inverse-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inverse-foreground/60"
            >
              <RotateCcw className="size-3" aria-hidden="true" />
              <span className="hidden sm:inline">Reset demo</span>
            </button>
            <button
              type="button"
              data-demo-open-trial=""
              onClick={() => setTrialOpen(true)}
              className="inline-flex h-7 items-center gap-1.5 rounded-full bg-teal-500 px-3 text-[11px] font-semibold text-white transition-colors hover:bg-teal-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inverse-foreground/60"
            >
              <Gift className="size-3" aria-hidden="true" />
              <span>15-Day Free Trial</span>
            </button>
          </div>
        </div>

        {showNudge && (
          <div
            data-demo-backup-nudge=""
            className="flex flex-wrap items-center justify-between gap-2 border-t border-inverse-foreground/15 bg-teal-950/90 px-3 py-1.5 text-[11px] text-teal-50"
          >
            <div className="flex min-w-0 items-center gap-2">
              <Cloud className="size-3.5 shrink-0 text-teal-300" aria-hidden="true" />
              <span>
                Demo data stays in this browser only. Start your{' '}
                <strong>15-Day Free Trial</strong> for permanent cloud backup, phone + PC sync &amp; staff PIN logins.
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <a
                href={directTrialUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-full bg-white px-2.5 py-0.5 text-[11px] font-semibold text-teal-950 transition-opacity hover:opacity-90"
              >
                Request Free Trial →
              </a>
              <button
                type="button"
                onClick={handleDismissNudge}
                aria-label="Dismiss backup notice"
                className="rounded-full p-0.5 text-teal-200 hover:bg-white/10 hover:text-white"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </div>

      <DemoRegistrationModal
        open={regOpen}
        initialCategory={activeCategory}
        initialShopName={profile?.shopName ?? ''}
        initialOwnerName={profile?.ownerName ?? ''}
        canDismiss={true}
        onClose={() => {
          if (!profile) {
            const fallback = applyDemoShopPreset({ category: activeCategory });
            setProfile(fallback);
          }
          setRegOpen(false);
        }}
        onLaunch={handleLaunchCustomDemo}
      />

      <DemoTrialModal
        open={trialOpen}
        category={activeCategory}
        shopName={activeShopName}
        baseSignupUrl={baseSignupUrl}
        onClose={() => setTrialOpen(false)}
      />
    </>
  );
}
