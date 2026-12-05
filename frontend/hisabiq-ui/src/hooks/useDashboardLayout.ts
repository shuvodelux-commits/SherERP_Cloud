import { useEffect, useRef, useState } from 'react';
import { defaultWidgets } from '../data/dashboard';
import { useSession } from '../integration/SessionProvider';
import { isSherErpLiveModeActive } from '../integration/shererp-live-store';
import {
  dashboardLayoutStorageKey,
  fetchSherErpDashboardLayout,
  mergeDashboardLayout,
  saveSherErpDashboardLayout,
  type SherErpDashboardLayoutItem,
} from '../integration/shererp-dashboard-layout';
import type { DashboardWidget, DashboardWidgetId } from '../types/erp';

type SavedItem = { id: DashboardWidgetId; visible: boolean };

function serialize(widgets: readonly DashboardWidget[]): SavedItem[] {
  return widgets.map(({ id, visible }) => ({ id, visible }));
}

function loadFromStorage(storageKey: string): DashboardWidget[] {
  try {
    if (typeof localStorage === 'undefined') return [...defaultWidgets];
    const raw = localStorage.getItem(storageKey);
    if (!raw) return [...defaultWidgets];
    return mergeDashboardLayout(defaultWidgets, JSON.parse(raw) as SherErpDashboardLayoutItem[]);
  } catch {
    return [...defaultWidgets];
  }
}

function writeStorage(storageKey: string, items: readonly SavedItem[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(storageKey, JSON.stringify(items));
  } catch {
    // ignore storage quota or security-mode errors
  }
}

export function useDashboardLayout() {
  const { mode, snapshot } = useSession();
  const liveMode = mode === 'shererp' || isSherErpLiveModeActive();
  const storageKey =
    snapshot.status === 'authenticated'
      ? dashboardLayoutStorageKey(snapshot.tenantId, snapshot.userId)
      : dashboardLayoutStorageKey();

  const [widgets, setWidgets] = useState<DashboardWidget[]>(() => loadFromStorage(storageKey));
  const lastStorageKeyRef = useRef(storageKey);
  const localMutationCountRef = useRef(0);

  // Isolate cached layout when tenant/user identity changes
  useEffect(() => {
    if (lastStorageKeyRef.current !== storageKey) {
      lastStorageKeyRef.current = storageKey;
      localMutationCountRef.current = 0;
      setWidgets(loadFromStorage(storageKey));
    }
  }, [storageKey]);

  // Hydrate saved dashboard widget layout from D1 settings in live SherERP mode
  useEffect(() => {
    if (!liveMode || snapshot.status !== 'authenticated') return;
    let active = true;
    const mutationStart = localMutationCountRef.current;
    void fetchSherErpDashboardLayout()
      .then((res) => {
        if (!active || localMutationCountRef.current !== mutationStart) return;
        if ((res.source === 'live' || res.source === 'offline-cache') && res.layout) {
          const merged = mergeDashboardLayout(defaultWidgets, res.layout);
          setWidgets(merged);
          writeStorage(storageKey, serialize(merged));
        }
      })
      .catch(() => {
        // fail closed without throwing in synthetic/offline browser fixtures
      });
    return () => {
      active = false;
    };
  }, [liveMode, snapshot.status, storageKey]);

  const commit = (next: DashboardWidget[]) => {
    localMutationCountRef.current += 1;
    setWidgets(next);
    const payload = serialize(next);
    writeStorage(storageKey, payload);
    if (liveMode) {
      void saveSherErpDashboardLayout(payload).catch(() => {
        // fail closed without throwing in synthetic/offline browser fixtures
      });
    }
  };

  const metrics = widgets.filter((w) => w.kind === 'metric');
  const panels = widgets.filter((w) => w.kind === 'panel');

  const setGroup = (kind: 'metric' | 'panel', next: DashboardWidget[]) => {
    commit(kind === 'metric' ? [...next, ...panels] : [...metrics, ...next]);
  };

  const toggle = (id: DashboardWidgetId) => {
    commit(widgets.map((w) => (w.id === id ? { ...w, visible: !w.visible } : w)));
  };

  const move = (id: DashboardWidgetId, dir: -1 | 1) => {
    const w = widgets.find((x) => x.id === id);
    if (!w) return;
    const group = widgets.filter((x) => x.kind === w.kind);
    const idx = group.findIndex((x) => x.id === id);
    const target = idx + dir;
    if (idx < 0 || target < 0 || target >= group.length) return;
    const reordered = [...group];
    [reordered[idx], reordered[target]] = [reordered[target], reordered[idx]];
    setGroup(w.kind, reordered);
  };

  const reset = () => commit([...defaultWidgets]);

  return { widgets, metrics, panels, setGroup, toggle, move, reset };
}
