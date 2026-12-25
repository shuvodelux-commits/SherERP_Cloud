/**
 * M16-W2: React Hook `useExperiment`, `<UxAnalyticsProvider>`, and `<UxRouteTracker>`.
 *
 * Pure `.ts` module (uses `React.createElement` without JSX so strict TS/Vite
 * compiles cleanly with zero extra dependencies).
 * - Immediately returns `fallbackVariant` when disabled, offline, or opted out.
 * - Initializes Clarity (lazy after first paint) & PostHog (1 flag request/session).
 * - Listens to Settings opt-out changes to revoke Clarity consent & wipe session identity.
 */
import { createElement, Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { loadClarity, setClarityConsent } from './clarityLoader.ts';
import {
  buildOwnerDistinctId,
  getOrCreateDemoDistinctId,
  sanitizeUxRoutePath,
} from './piiScrubber.ts';
import {
  evaluateExperiment,
  initPosthogClient,
  loadFeatureFlags,
  resetUxIdentity,
  subscribeUxFlags,
  trackUxEvent,
} from './posthogClient.ts';
import {
  isUxAnalyticsOptedOut,
  readUxAnalyticsRuntimeConfig,
  UX_OPT_OUT_CHANGE_EVENT,
  type UxAnalyticsRuntimeConfig,
} from './uxConfig.ts';

export interface UxAnalyticsProviderProps {
  readonly shopId?: string | null;
  readonly role?: string | null;
  readonly category?: string | null;
  readonly children?: ReactNode;
}

export function useExperiment(
  flagKey: string,
  fallbackVariant = 'control',
): string {
  const [variant, setVariant] = useState<string>(() =>
    evaluateExperiment(flagKey, fallbackVariant),
  );

  useEffect(() => {
    const sync = () => {
      setVariant(evaluateExperiment(flagKey, fallbackVariant));
    };
    sync();
    return subscribeUxFlags(sync);
  }, [flagKey, fallbackVariant]);

  return variant;
}

export function UxAnalyticsProvider({
  shopId,
  role,
  category,
  children,
}: UxAnalyticsProviderProps): ReactNode {
  const demoEnteredRef = useRef(false);

  useEffect(() => {
    let cancelled = false;

    const boot = async () => {
      const config: UxAnalyticsRuntimeConfig | null = readUxAnalyticsRuntimeConfig();
      if (!config || cancelled) return;

      const cleanRole = typeof role === 'string' && role.trim() ? role.trim().toLowerCase() : 'owner';
      const cleanCategory = typeof category === 'string' && category.trim()
        ? category.trim().toLowerCase()
        : undefined;

      if (config.clarityProjectId) {
        loadClarity(config, {
          tags: {
            surface: config.surface,
            ...(cleanCategory ? { category: cleanCategory } : {}),
            role: cleanRole,
          },
        });
      }

      if (config.posthogKey) {
        let distinctId: string;
        if (config.surface === 'demo') {
          distinctId = getOrCreateDemoDistinctId();
        } else {
          if (!shopId || !shopId.trim()) return;
          distinctId = await buildOwnerDistinctId(shopId, cleanRole);
        }
        if (cancelled || isUxAnalyticsOptedOut()) return;

        initPosthogClient(config, {
          distinctId,
          surface: config.surface,
          role: cleanRole,
          ...(cleanCategory ? { category: cleanCategory } : {}),
        });

        if (config.surface === 'demo' && !demoEnteredRef.current) {
          demoEnteredRef.current = true;
          trackUxEvent('demo_entered', {
            ...(cleanCategory ? { category: cleanCategory } : {}),
          });
        }

        void loadFeatureFlags();
      }
    };

    void boot();

    const onOptOutChange = () => {
      if (isUxAnalyticsOptedOut()) {
        setClarityConsent(false);
        resetUxIdentity();
      } else {
        void boot();
      }
    };

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener(UX_OPT_OUT_CHANGE_EVENT, onOptOutChange);
    }

    return () => {
      cancelled = true;
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener(UX_OPT_OUT_CHANGE_EVENT, onOptOutChange);
      }
    };
  }, [shopId, role, category]);

  return createElement(Fragment, null, children);
}

export function UxRouteTracker(): null {
  const location = useLocation();
  const lastTrackedRef = useRef<string | null>(null);

  useEffect(() => {
    const cleanRoute = sanitizeUxRoutePath(location.pathname);

    const tryTrack = () => {
      if (lastTrackedRef.current === cleanRoute) return;
      const config = readUxAnalyticsRuntimeConfig();
      if (!config || !config.posthogKey) return;
      const eventName = config.surface === 'demo' ? 'demo_module_opened' : 'erp_route_viewed';
      if (trackUxEvent(eventName, { route: cleanRoute })) {
        lastTrackedRef.current = cleanRoute;
      }
    };

    tryTrack();
    return subscribeUxFlags(tryTrack);
  }, [location.pathname]);

  return null;
}
