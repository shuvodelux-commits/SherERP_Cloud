import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { useSession } from '../integration/SessionProvider.tsx';
import { useTenantSettings } from '../settings/TenantSettingsProvider';
import {
  buildPreviewTenantPortalData,
  fetchOwnerPortalSubscription,
  type OwnerPortalSubscriptionData,
} from '../integration/tenant-portal-client.ts';

export interface TenantPortalContextValue {
  readonly isPreview: boolean;
  readonly isOwner: boolean;
  readonly loading: boolean;
  readonly unavailable: boolean;
  readonly staffDenied: boolean;
  readonly error: string;
  readonly data: OwnerPortalSubscriptionData | null;
  readonly refreshPortal: () => Promise<void>;
}

const TenantPortalCtx = createContext<TenantPortalContextValue>({
  isPreview: true,
  isOwner: true,
  loading: false,
  unavailable: false,
  staffDenied: false,
  error: '',
  data: null,
  refreshPortal: async () => {},
});

function isValidPortalData(value: unknown): value is OwnerPortalSubscriptionData {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  const sub = candidate.subscription as Record<string, unknown> | undefined;
  const shop = candidate.shop as Record<string, unknown> | undefined;
  return Boolean(
    sub &&
      typeof sub === 'object' &&
      typeof sub.effectiveStatus === 'string' &&
      shop &&
      typeof shop === 'object' &&
      typeof shop.shopId === 'string',
  );
}

export function TenantPortalProvider({ children }: { children: React.ReactNode }) {
  const { mode, snapshot } = useSession();
  const { state } = useTenantSettings();
  const isPreview = mode !== 'shererp';
  const auth = mode === 'shererp' && snapshot.status === 'authenticated' ? snapshot : null;
  const isOwner = isPreview
    ? true
    : Boolean(auth && auth.roleName.trim().toLowerCase() === 'owner');

  const [loading, setLoading] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [staffDenied, setStaffDenied] = useState(false);
  const [error, setError] = useState('');
  const [data, setData] = useState<OwnerPortalSubscriptionData | null>(() =>
    isPreview ? buildPreviewTenantPortalData(state.sections.business.name || 'Demo Shop') : null,
  );

  const refreshPortal = useCallback(async () => {
    if (isPreview) {
      setData(buildPreviewTenantPortalData(state.sections.business.name || 'Demo Shop'));
      setUnavailable(false);
      setStaffDenied(false);
      setError('');
      return;
    }
    if (!auth) return;
    if (!isOwner) {
      setStaffDenied(true);
      setData(null);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await fetchOwnerPortalSubscription();
      if (res.ok && isValidPortalData(res.data)) {
        setData(res.data);
        setUnavailable(false);
        setStaffDenied(false);
      } else if (res.ok || res.status === 404) {
        setUnavailable(true);
        setData(null);
      } else if (res.status === 403) {
        setStaffDenied(true);
        setData(null);
      } else {
        setError(res.message || 'Could not load subscription status.');
      }
    } catch {
      setError('Subscription status could not be reached right now.');
    } finally {
      setLoading(false);
    }
  }, [isPreview, auth, isOwner, state.sections.business.name]);

  useEffect(() => {
    void refreshPortal();
  }, [refreshPortal]);

  return (
    <TenantPortalCtx.Provider
      value={{
        isPreview,
        isOwner,
        loading,
        unavailable,
        staffDenied,
        error,
        data,
        refreshPortal,
      }}
    >
      {children}
    </TenantPortalCtx.Provider>
  );
}

export function useTenantPortal(): TenantPortalContextValue {
  return useContext(TenantPortalCtx);
}
