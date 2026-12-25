import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  CheckCircle2,
  Cloud,
  Gift,
  Lock,
  LogOut,
  RotateCcw,
  Sparkles,
  Store,
  X,
} from 'lucide-react';
import { getDemoShopPreset } from '../../data/demoShopPresets';
import { applyDemoShopPreset } from '../../utils/applyDemoShopPreset';
import {
  DEMO_PROFILE_CHANGED_EVENT,
  DEMO_VALUE_STEPS,
  buildDemoTrialSignupUrl,
  dismissDemoBackupNudge,
  logoutLockedDemoSession,
  markDemoStepDone,
  readDemoShopProfile,
  readLockedDemoSessionFromMeta,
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
import { trackUxEvent } from '../../analytics';

export function DemoModeBanner() {
  const location = useLocation();
  const navigate = useNavigate();
  const env = (import.meta as ImportMeta & {
    env?: { VITE_HISABIQ_DEMO_SIGNUP_URL?: string };
  }).env;
  const baseSignupUrl = resolveDemoSignupUrl(env?.VITE_HISABIQ_DEMO_SIGNUP_URL);

  const lockedSession = readLockedDemoSessionFromMeta();
  const [profile, setProfile] = useState<DemoShopProfile | null>(() => readDemoShopProfile());
  const isLocked = Boolean(lockedSession || profile?.locked);

  const [regOpen, setRegOpen] = useState<boolean>(() => {
    if (isLocked || typeof window === 'undefined') return false;
    const urlCat = resolveDemoCategoryFromSearch(window.location.search);
    return !urlCat && !readDemoShopProfile();
  });
  const [trialOpen, setTrialOpen] = useState(false);

  const activeCategory: DemoShopCategoryId = lockedSession?.category ?? profile?.category ?? 'hardware';
  const activePreset = getDemoShopPreset(activeCategory);
  const activeShopName = lockedSession?.shopName || profile?.shopName || activePreset.defaultShopName;
  const activeOwnerName = lockedSession?.ownerName || profile?.ownerName || activePreset.defaultOwnerName;
  const gmailMasked = lockedSession?.gmailMasked || profile?.gmailMasked || '';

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

  const handleLaunchCustomDemo = (input: {
    category: DemoShopCategoryId;
    shopName: string;
    ownerName: string;
  }) => {
    if (isLocked) return;
    const updated = applyDemoShopPreset(input);
    setProfile(updated);
    setRegOpen(false);
    navigate('/app/dashboard');
  };

  const handleResetDemo = () => {
    if (isLocked) {
      // Reset local edits strictly within the same verified single shop category
      const fresh = applyDemoShopPreset({
        category: activeCategory,
        shopName: activeShopName,
        ownerName: activeOwnerName,
        locked: true,
        gmailMasked,
        mobileMasked: lockedSession?.mobileMasked || profile?.mobileMasked,
        resetProgress: true,
      });
      setProfile(fresh);
      navigate('/app/dashboard');
      return;
    }
    resetDemoSandbox();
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
            <span data-clarity-unmask="true" className="inline-flex items-center gap-1.5 font-semibold tracking-tight">
              <Sparkles className="size-3.5 shrink-0 opacity-90" aria-hidden="true" />
              <span>Interactive Demo</span>
            </span>

            <span
              data-demo-locked-category={activeCategory}
              data-clarity-unmask="true"
              className="inline-flex h-7 items-center gap-1.5 rounded-full border border-inverse-foreground/25 bg-inverse-foreground/10 px-2.5 text-[11px] font-medium text-inverse-foreground"
            >
              <Lock className="size-3 shrink-0 text-teal-300" aria-hidden="true" />
              <span>{activePreset.meta.label}</span>
              <span className="hidden opacity-75 sm:inline">· {activePreset.meta.highlightBadge}</span>
            </span>

            {gmailMasked && (
              <span data-clarity-mask="true" className="hidden text-[11px] text-inverse-foreground/75 xl:inline">
                {gmailMasked}
              </span>
            )}

            {!isLocked && (
              <button
                type="button"
                onClick={() => setRegOpen(true)}
                className="hidden h-7 items-center gap-1 rounded-full border border-inverse-foreground/20 px-2.5 text-[11px] font-medium text-inverse-foreground/90 transition-colors hover:bg-inverse-foreground/10 sm:inline-flex"
              >
                <Store className="size-3" aria-hidden="true" />
                <span>Customize shop</span>
              </button>
            )}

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
              onClick={handleResetDemo}
              className="inline-flex h-7 items-center gap-1.5 rounded-full border border-inverse-foreground/25 px-2.5 text-[11px] font-medium text-inverse-foreground transition-colors hover:bg-inverse-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inverse-foreground/60"
            >
              <RotateCcw className="size-3" aria-hidden="true" />
              <span className="hidden sm:inline">Reset demo</span>
            </button>
            {isLocked && (
              <button
                type="button"
                data-demo-logout-btn=""
                onClick={() => void logoutLockedDemoSession()}
                className="inline-flex h-7 items-center gap-1.5 rounded-full border border-inverse-foreground/25 px-2.5 text-[11px] font-medium text-inverse-foreground transition-colors hover:bg-inverse-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inverse-foreground/60"
              >
                <LogOut className="size-3" aria-hidden="true" />
                <span className="hidden sm:inline">Sign out</span>
              </button>
            )}
            <button
              type="button"
              data-demo-open-trial=""
              data-clarity-unmask="true"
              onClick={() => {
                trackUxEvent('demo_trial_cta_clicked', { category: activeCategory, source: 'banner' });
                setTrialOpen(true);
              }}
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
                data-clarity-unmask="true"
                onClick={() => trackUxEvent('demo_trial_cta_clicked', { category: activeCategory, source: 'nudge' })}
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

      {!isLocked && (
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
      )}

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
