import { useLocation } from 'react-router-dom';
import { useTenantSettings } from '../settings/TenantSettingsProvider';
import { canManage, type SettingsPermission } from '../settings/model';
import { erpNavigation, erpRoutePaths, erpFeatureIds, type ErpNavGroup } from './erpNavigation';
import { getVisibleNavigation, resolveNavLocation } from './resolveErpNavigation';
import { useSession } from '../integration/SessionProvider.tsx';
import { resolveConnectedNavAccess, resolveEffectivePermissions } from '../integration/usePermissions.ts';

/** The existing HisabIQ route and permission system, shared by both Sabab-style navs. */
export function useVisibleErpNavigation() {
  const { state, actorId, personal } = useTenantSettings();
  const { mode, snapshot } = useSession();
  const location = useLocation();
  const connectedPermissions = resolveEffectivePermissions(mode, snapshot, []);
  const isStaffScoped =
    mode === 'shererp' &&
    snapshot.status === 'authenticated' &&
    snapshot.features.includes('staff-rbac');
  const enforceServerPermissions = mode === 'connected' || isStaffScoped;
  const visible = getVisibleNavigation(erpNavigation, {
    availablePaths: erpRoutePaths,
    enabledFeatures: mode === 'connected' && snapshot.status === 'authenticated'
      ? new Set([...erpFeatureIds, ...snapshot.features])
      : erpFeatureIds,
    canAccess: (permission) => {
      if (enforceServerPermissions) {
        if (connectedPermissions.length === 0) return false;
        return resolveConnectedNavAccess(snapshot, permission);
      }
      return permission === 'owner'
        ? Boolean(state.sections.team.employees.find(e => e.id === actorId)?.roleIds.includes('owner'))
        : canManage(state, actorId, permission as SettingsPermission);
    },
  });
  const nav = enforceServerPermissions
    ? visible.filter((group) =>
        group.id === 'dashboard' || resolveConnectedNavAccess(snapshot, group.permission ?? group.id),
      )
    : visible;
  return {
    nav,
    active: resolveNavLocation(location.pathname + location.search, nav),
    personal,
    location
  };
}

export const navSections: readonly { label: string; bn: string; ids: readonly string[] }[] = [
  { label: 'Workspace', bn: 'কাজের জায়গা', ids: ['dashboard', 'pos', 'counter'] },
  { label: 'Business', bn: 'ব্যবসা', ids: ['sales', 'purchases', 'vendor', 'products', 'parties'] },
  { label: 'Money & Accounts', bn: 'টাকা ও হিসাব', ids: ['expenses', 'finance', 'accounts', 'daybook'] },
  { label: 'Manage', bn: 'পরিচালনা', ids: ['warranty', 'reports', 'settings'] }
];

/** Preserve the source order of erpNavigation; category labels are presentation only. */
export function sectionedNav(nav: readonly ErpNavGroup[]) {
  return navSections.map(section => ({
    ...section,
    groups: nav.filter(item => section.ids.includes(item.id))
  })).filter(section => section.groups.length);
}
