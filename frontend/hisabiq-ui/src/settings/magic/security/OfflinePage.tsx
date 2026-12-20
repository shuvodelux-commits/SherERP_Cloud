import { SettingsToggle } from '../SettingsToggle';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { AlertTriangle, CheckCircle2, CloudOff, Monitor, RefreshCw, Smartphone, Tablet, WifiOff } from 'lucide-react';
import { toast } from 'sonner';
import { Button, Modal } from '../invoice/Ui';
import { Select, Tag } from './SessionsUi';
import { Input } from '../../../components/Input';
import { SettingCard } from '../../ui';
import { LocalStorageShadowCard } from '../../LocalStorageShadowCard';
import { StatTile } from './StatTile';
import { PinConfirmDialog } from './PinConfirmDialog';
import { ago, dhakaTime } from './sessionPreview';
import { useOfflinePreview } from './offlinePreview';
import { lakhGroup } from './activityPreview';
import { useUiCopy } from '../../../i18n/useUiCopy';
import {
  getSherErpOfflineSyncEngine,
  isSherErpLiveModeActive,
} from '../../../integration/shererp-live-store';
import { getBrowserOfflineDb } from '../../../integration/shererp-offline-db';
import type { OfflineSyncSnapshot } from '../../../integration/shererp-offline-sync';
import {
  describeOfflineOperation,
  dismissLocalSqliteConflict,
  getLocalSqliteWritePathSnapshot,
  retryLocalSqliteConflict,
  subscribeLocalSqliteWritePath,
  syncLocalSqliteWritePathNow,
} from '../../../integration/local-sqlite-write-bridge';
import { products as liveProducts } from '../../../data/products';

const OFFLINE_ENABLED_STORAGE_KEY = 'shererp-offline-selling-enabled-v1';

function readLiveOfflineEnabled(): boolean {
  try {
    return localStorage.getItem(OFFLINE_ENABLED_STORAGE_KEY) !== 'false';
  } catch {
    return true;
  }
}

interface UnifiedOutboxEntry {
  readonly source: 'indexeddb' | 'sqlite';
  readonly operationId: string;
  readonly endpoint: string;
  readonly payload: Record<string, unknown>;
  readonly status: 'queued' | 'syncing' | 'conflict' | 'failed';
  readonly retryCount: number;
  readonly createdAtMs: number;
  readonly lastError: string | null;
  readonly blockedByParent: boolean;
  readonly dependentCount: number;
}

function LiveOfflinePage({ canManage }: { canManage: boolean }) {
  const { text } = useUiCopy();
  const engine = getSherErpOfflineSyncEngine();
  const [enabled, setEnabled] = useState<boolean>(() => readLiveOfflineEnabled());
  const [snap, setSnap] = useState<OfflineSyncSnapshot>(() =>
    engine
      ? engine.getSnapshot()
      : {
          isOnline: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
          syncing: false,
          pausedForAuth: false,
          pendingCount: 0,
          conflictCount: 0,
          lastSyncedAtMs: null,
          lastError: null,
          items: [],
        },
  );
  const writePathSnap = useSyncExternalStore(
    subscribeLocalSqliteWritePath,
    getLocalSqliteWritePathSnapshot,
    getLocalSqliteWritePathSnapshot,
  );
  const [busy, setBusy] = useState(false);
  const [confirmCascadeId, setConfirmCascadeId] = useState<string | null>(null);

  useEffect(() => {
    if (!engine) {
      const onOnline = () => setSnap((prev) => ({ ...prev, isOnline: true }));
      const onOffline = () => setSnap((prev) => ({ ...prev, isOnline: false }));
      window.addEventListener('online', onOnline);
      window.addEventListener('offline', onOffline);
      return () => {
        window.removeEventListener('online', onOnline);
        window.removeEventListener('offline', onOffline);
      };
    }
    void engine.refreshFromDb().then(setSnap);
    return engine.subscribe(() => setSnap(engine.getSnapshot()));
  }, [engine]);

  const toggleEnabled = (next: boolean) => {
    setEnabled(next);
    try {
      localStorage.setItem(OFFLINE_ENABLED_STORAGE_KEY, next ? 'true' : 'false');
    } catch {
      // ignore storage quota error
    }
    toast.success(
      next
        ? text('Offline selling enabled on this browser', 'এই ব্রাউজারে অফলাইন বিক্রি চালু হয়েছে')
        : text('Offline selling paused on this browser', 'এই ব্রাউজারে অফলাইন বিক্রি স্থগিত করা হয়েছে'),
      {
        description: next
          ? text(
              'POS sales and receipts save on this device if internet drops and sync automatically in order on reconnect.',
              'ইন্টারনেট চলে গেলে পস বিক্রি ও রশিদ এই ডিভাইসে সংরক্ষিত হবে এবং সংযোগ ফিরলে সঠিক ক্রমে সিঙ্ক হবে।',
            )
          : text(
              'This browser will require an active internet connection for new POS writes.',
              'নতুন পস বিক্রির জন্য এই ব্রাউজারে সক্রিয় ইন্টারনেট সংযোগ প্রয়োজন হবে।',
            ),
      },
    );
  };

  const anySyncing = busy || snap.syncing || writePathSnap.syncing;
  const totalPending = snap.pendingCount + writePathSnap.pendingCount;
  const totalConflicts = snap.conflictCount + writePathSnap.conflictCount;
  const pausedForAuth = snap.pausedForAuth || writePathSnap.pausedForAuth;
  const lastSyncedAtMs = Math.max(snap.lastSyncedAtMs ?? 0, writePathSnap.lastSyncedAtMs ?? 0) || null;

  const handleSyncNow = async () => {
    setBusy(true);
    try {
      let syncedTotal = 0;
      let conflictTotal = 0;
      let authPaused = false;

      if (engine) {
        const res = await engine.syncNow();
        setSnap(engine.getSnapshot());
        syncedTotal += res.syncedCount;
        conflictTotal += res.conflictCount;
        authPaused = authPaused || res.pausedForAuth;
      }

      if (writePathSnap.writePathEnabled) {
        const wpRes = await syncLocalSqliteWritePathNow({ pullDelta: true });
        syncedTotal += wpRes.syncedCount;
        conflictTotal += wpRes.conflictCount;
        authPaused = authPaused || wpRes.pausedForAuth;
      }

      if (authPaused) {
        toast.error(
          text(
            'Session expired — please sign in again to resume syncing.',
            'সেশন শেষ হয়ে গেছে — সিঙ্ক চালু রাখতে আবার সাইন ইন করুন।',
          ),
        );
      } else if (conflictTotal > 0) {
        toast.error(
          text(
            `${conflictTotal} queued entry(s) need your review below.`,
            `${conflictTotal}টি অপেক্ষমাণ এন্ট্রি নিচে যাচাই করা প্রয়োজন।`,
          ),
        );
      } else if (syncedTotal > 0) {
        toast.success(
          text(
            `${syncedTotal} offline entry(s) synced to cloud.`,
            `${syncedTotal}টি অফলাইন এন্ট্রি ক্লাউডে সিঙ্ক হয়েছে।`,
          ),
        );
      } else {
        toast.success(text('All offline records are up to date.', 'সব অফলাইন রেকর্ড হালনাগাদ আছে।'));
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRetryEntry = async (entry: UnifiedOutboxEntry) => {
    if (anySyncing) return;
    setBusy(true);
    try {
      if (entry.source === 'sqlite') {
        await retryLocalSqliteConflict(entry.operationId);
      } else if (engine) {
        await engine.retryConflict(entry.operationId);
        setSnap(engine.getSnapshot());
        if (writePathSnap.writePathEnabled) {
          await syncLocalSqliteWritePathNow({ pullDelta: true });
        }
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDismissEntry = async (entry: UnifiedOutboxEntry, cascadeDependents = false) => {
    if (anySyncing) return;
    if (entry.source === 'sqlite' && entry.dependentCount > 0 && !cascadeDependents) {
      setConfirmCascadeId(entry.operationId);
      return;
    }
    setBusy(true);
    try {
      if (entry.source === 'sqlite') {
        await dismissLocalSqliteConflict(entry.operationId, { cascadeDependents });
      } else if (engine) {
        await engine.dismissConflict(entry.operationId);
        setSnap(engine.getSnapshot());
      }
      setConfirmCascadeId(null);
      toast.success(
        cascadeDependents
          ? text('Entry and waiting follow-ups discarded.', 'এন্ট্রি ও অপেক্ষমাণ পরবর্তী এন্ট্রি বাতিল করা হয়েছে।')
          : text('Conflict entry discarded.', 'সমস্যাযুক্ত এন্ট্রি বাতিল করা হয়েছে।'),
      );
    } finally {
      setBusy(false);
    }
  };

  const handleClearCache = async () => {
    if (totalPending > 0 || totalConflicts > 0) {
      toast.error(
        text(
          'Sync or resolve pending offline entries before clearing local cache.',
          'লোকাল ক্যাশ মোছার আগে অপেক্ষমাণ অফলাইন এন্ট্রি সিঙ্ক বা সমাধান করুন।',
        ),
      );
      return;
    }
    setBusy(true);
    try {
      await getBrowserOfflineDb().clearAllOfflineData();
      if (engine) await engine.refreshFromDb();
      toast.success(text('Local offline snapshot cleared.', 'লোকাল অফলাইন স্ন্যাপশট মুছে ফেলা হয়েছে।'));
    } finally {
      setBusy(false);
    }
  };

  const idbUnresolved = new Set(snap.items.map((i) => i.operationId));
  const idbEntries: UnifiedOutboxEntry[] = snap.items.map((item) => ({
    source: 'indexeddb',
    operationId: item.operationId,
    endpoint: item.endpoint,
    payload: item.payload,
    status: item.status,
    retryCount: item.retryCount,
    createdAtMs: item.createdAtMs,
    lastError: item.lastError ?? null,
    blockedByParent: Boolean(item.dependsOnOperationId && idbUnresolved.has(item.dependsOnOperationId)),
    dependentCount: snap.items.filter((other) => other.dependsOnOperationId === item.operationId).length,
  }));

  const sqliteBlockedSet = new Set(writePathSnap.blockedOperationIds);
  const sqliteEntries: UnifiedOutboxEntry[] = writePathSnap.items.map((item) => ({
    source: 'sqlite',
    operationId: item.operationId,
    endpoint: item.endpoint,
    payload: item.payload,
    status: item.status,
    retryCount: item.retryCount,
    createdAtMs: item.createdAtMs,
    lastError: item.lastError ?? null,
    blockedByParent: sqliteBlockedSet.has(item.operationId),
    dependentCount: writePathSnap.items.filter((other) => other.dependsOnOperationId === item.operationId).length,
  }));

  const unifiedEntries = [...idbEntries, ...sqliteEntries].sort(
    (a, b) => a.createdAtMs - b.createdAtMs || a.operationId.localeCompare(b.operationId),
  );
  const conflicts = unifiedEntries.filter((i) => i.status === 'conflict');
  const queued = unifiedEntries.filter((i) => i.status !== 'conflict');

  return (
    <div className="min-w-0 max-w-full space-y-4 overflow-x-hidden" data-settings-live-offline>
      <section className="min-w-0 max-w-full rounded-xl border border-ink-100 bg-card p-4 shadow-card">
        <div className="flex flex-wrap items-center gap-4">
          <span className={`flex size-11 shrink-0 items-center justify-center rounded-lg ${enabled ? 'bg-teal-50 text-teal-700' : 'bg-ink-50 text-ink-500'}`}>
            {enabled ? <Monitor className="size-5" aria-hidden="true" /> : <CloudOff className="size-5" aria-hidden="true" />}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[15px] font-semibold text-ink">
              {enabled
                ? text('Offline selling is ready on this browser', 'এই ব্রাউজারে অফলাইন বিক্রি প্রস্তুত')
                : text('Offline selling is paused', 'অফলাইন বিক্রি স্থগিত আছে')}
            </p>
            <p className="text-xs text-ink-500">
              {snap.isOnline
                ? text('Connected to HisabIQ Cloud', 'হিসাবআইকিউ ক্লাউডের সাথে সংযুক্ত')
                : text('Offline mode active — saving POS & payment entries on this device', 'অফলাইন মোড চালু — বিক্রি ও পেমেন্ট এই ডিভাইসে সংরক্ষিত হচ্ছে')}
              {lastSyncedAtMs ? ` · ${text('Last synced', 'সর্বশেষ সিঙ্ক')} ${dhakaTime(new Date(lastSyncedAtMs).toISOString())}` : ''}
            </p>
          </div>
          <Tag color={snap.isOnline ? 'success' : 'warning'}>
            {snap.isOnline ? text('● Online', '● অনলাইন') : text('Offline · queueing', 'অফলাইন · সংরক্ষণ চলছে')}
          </Tag>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void handleSyncNow()} disabled={anySyncing || !snap.isOnline}>
              <RefreshCw className={`size-4 ${anySyncing ? 'animate-spin' : ''}`} />
              {anySyncing ? text('Syncing…', 'সিঙ্ক হচ্ছে…') : text('Sync now', 'এখনই সিঙ্ক করুন')}
            </Button>
            {canManage && (
              <Button kind="ghost" onClick={() => toggleEnabled(!enabled)}>
                {enabled ? text('Pause offline mode', 'অফলাইন মোড স্থগিত করুন') : text('Enable offline mode', 'অফলাইন মোড চালু করুন')}
              </Button>
            )}
          </div>
        </div>
      </section>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile
          label={text('Waiting to sync', 'সিঙ্কের অপেক্ষায়')}
          value={totalPending}
          tone={totalPending ? 'warning' : 'neutral'}
          hint={totalPending ? text('Syncs in order on reconnect', 'সংযোগ ফিরলে ক্রমানুসারে সিঙ্ক হবে') : text('All changes uploaded', 'সব পরিবর্তন আপলোড হয়েছে')}
        />
        <StatTile
          label={text('Products cached', 'সংরক্ষিত পণ্য')}
          value={lakhGroup(liveProducts.length, 0)}
          hint={text('Available for offline POS', 'অফলাইন পস-এ ব্যবহারযোগ্য')}
        />
        <StatTile
          label={text('Conflicts', 'সমাধান প্রয়োজন')}
          value={totalConflicts}
          tone={totalConflicts ? 'danger' : 'success'}
          hint={totalConflicts ? text('Needs owner decision', 'মালিকের সিদ্ধান্ত প্রয়োজন') : text('No sync conflicts', 'কোনো সিঙ্ক সমস্যা নেই')}
        />
        <StatTile
          label={text('Connection', 'সংযোগ অবস্থা')}
          value={snap.isOnline ? text('Online', 'অনলাইন') : text('Offline', 'অফলাইন')}
          tone={snap.isOnline ? 'success' : 'warning'}
          hint={pausedForAuth ? text('Sign-in required', 'আবার সাইন-ইন প্রয়োজন') : text('Offline sync ready', 'অফলাইন সিঙ্ক প্রস্তুত')}
        />
      </div>

      {conflicts.length > 0 && (
        <div data-offline-conflict-inspector="">
          <SettingCard
            title={text('Sync conflicts needing review', 'সিঙ্ক সমস্যা সমাধান করুন')}
            titleBn={text('সিঙ্ক সমস্যা সমাধান করুন', '')}
            description={text(
              'These offline entries could not be saved automatically. Review the reason below and retry or discard.',
              'এই অফলাইন এন্ট্রিগুলো স্বয়ংক্রিয়ভাবে সংরক্ষণ করা যায়নি। নিচের কারণ দেখে পুনরায় চেষ্টা করুন অথবা বাতিল করুন।',
            )}
          >
            <div className="space-y-2.5">
              {conflicts.map((item) => {
                const desc = describeOfflineOperation(item.endpoint, item.payload);
                const awaitingCascade = confirmCascadeId === item.operationId;
                return (
                  <div
                    key={`${item.source}-${item.operationId}`}
                    data-offline-conflict-item=""
                    className="space-y-2 rounded-lg border border-danger/30 bg-danger-bg/30 px-3.5 py-3 text-xs"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <AlertTriangle className="size-3.5 shrink-0 text-danger" aria-hidden="true" />
                          <p className="font-semibold text-ink">
                            {text(desc.titleEn, desc.titleBn)}
                          </p>
                          <span className="text-ink-500">
                            · {text(desc.summaryEn, desc.summaryBn)}
                          </span>
                          {item.dependentCount > 0 && (
                            <Tag color="warning">
                              {text(
                                `${item.dependentCount} follow-up waiting`,
                                `${item.dependentCount}টি পরবর্তী এন্ট্রি অপেক্ষায়`,
                              )}
                            </Tag>
                          )}
                        </div>
                        <p className="text-ink-700">
                          {item.lastError ||
                            text(
                              'Server data changed while you were offline. Retry or discard this entry.',
                              'অফলাইনে থাকাকালীন সার্ভারের তথ্য পরিবর্তিত হয়েছে। পুনরায় চেষ্টা করুন বা বাতিল করুন।',
                            )}
                        </p>
                        <p className="text-[11px] text-ink-500">
                          {dhakaTime(new Date(item.createdAtMs).toISOString())}
                          {item.retryCount > 0
                            ? ` · ${text(`${item.retryCount} attempt(s)`, `${item.retryCount} বার চেষ্টা করা হয়েছে`)}`
                            : ''}
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          disabled={anySyncing || !snap.isOnline}
                          onClick={() => void handleRetryEntry(item)}
                        >
                          {text('Retry', 'পুনরায় চেষ্টা করুন')}
                        </Button>
                        <Button
                          kind="ghost"
                          disabled={anySyncing}
                          onClick={() => void handleDismissEntry(item, false)}
                        >
                          {text('Discard', 'বাতিল করুন')}
                        </Button>
                      </div>
                    </div>

                    {awaitingCascade && (
                      <div
                        role="alert"
                        className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/30 bg-warning-bg/70 px-3 py-2 text-[11px] text-ink-700"
                      >
                        <span>
                          {text(
                            `Discarding this entry will also remove ${item.dependentCount} waiting follow-up entry(s) that depend on it.`,
                            `এই এন্ট্রি বাতিল করলে এর উপর নির্ভরশীল ${item.dependentCount}টি অপেক্ষমাণ এন্ট্রিও বাতিল হবে।`,
                          )}
                        </span>
                        <div className="flex gap-2">
                          <Button
                            kind="danger"
                            disabled={anySyncing}
                            onClick={() => void handleDismissEntry(item, true)}
                          >
                            {text('Discard with waiting entries', 'অপেক্ষমাণ এন্ট্রিসহ বাতিল করুন')}
                          </Button>
                          <Button
                            kind="ghost"
                            disabled={anySyncing}
                            onClick={() => setConfirmCascadeId(null)}
                          >
                            {text('Cancel', 'থাক')}
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </SettingCard>
        </div>
      )}

      <SettingCard title={text('Pending offline outbox', 'অপেক্ষমাণ অফলাইন তালিকা')} titleBn={text('অপেক্ষমাণ অফলাইন তালিকা', '')}>
        {queued.length === 0 ? (
          <p className="text-xs text-ink-500">
            {text(
              'No pending offline writes. Safe POS sales and payments made while offline will appear here and sync automatically when internet returns.',
              'কোনো অপেক্ষমাণ অফলাইন এন্ট্রি নেই। অফলাইনে করা পস বিক্রি ও পেমেন্ট এখানে দেখাবে এবং ইন্টারনেট ফিরলে স্বয়ংক্রিয়ভাবে সিঙ্ক হবে।',
            )}
          </p>
        ) : (
          <ul className="divide-y divide-ink-100 text-xs">
            {queued.map((item) => {
              const desc = describeOfflineOperation(item.endpoint, item.payload);
              return (
                <li key={`${item.source}-${item.operationId}`} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-ink">
                      {text(desc.titleEn, desc.titleBn)}{' '}
                      <span className="font-normal text-ink-500">· {text(desc.summaryEn, desc.summaryBn)}</span>
                    </p>
                    <p className="text-[11px] text-ink-500">
                      {dhakaTime(new Date(item.createdAtMs).toISOString())}
                      {item.blockedByParent
                        ? ` · ${text('Waiting on parent entry', 'আগের এন্ট্রির অপেক্ষায়')}`
                        : ''}
                    </p>
                  </div>
                  <Tag color={item.status === 'failed' ? 'danger' : 'warning'}>
                    {item.blockedByParent
                      ? text('Waiting', 'অপেক্ষায়')
                      : item.status === 'failed'
                        ? text('Retry queued', 'পুনরায় সিঙ্ক হবে')
                        : text('Queued', 'অপেক্ষমাণ')}
                  </Tag>
                </li>
              );
            })}
          </ul>
        )}
        {canManage && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-ink-100 pt-3">
            <p className="text-[11px] text-ink-500">
              {text(
                'Destructive actions (Delete Engine, Cash Session close, Roles, Settings) always require an online connection.',
                'গুরুত্বপূর্ণ পরিবর্তন (ডিলিট ইঞ্জিন, ক্যাশ ক্লোজ, রোল, সেটিংস) সবসময় অনলাইন সংযোগ ছাড়া করা যাবে না।',
              )}
            </p>
            <Button kind="ghost" onClick={() => void handleClearCache()} disabled={anySyncing || totalPending > 0 || totalConflicts > 0}>
              {text('Clear local snapshot', 'লোকাল স্ন্যাপশট মুছুন')}
            </Button>
          </div>
        )}
      </SettingCard>

      <LocalStorageShadowCard canManage={canManage} />
    </div>
  );
}

/** Original Magic Patterns Offline selling screen, pinned artifact 238f01b4.
 * Phase 1 preview: no real offline POS authorization, sync, sales or stock writes.
 */
const previewToast = Object.assign(
 (message: string, options?: { description?: string }) => toast(message, {
   description: 'Demo only — no real device, sale or sync changed. ' + (options?.description ?? ''),
 }),
 {
  success: (message: string, options?: { description?: string }) => toast.success(message, {
   description: 'Demo only — no real device, sale or sync changed. ' + (options?.description ?? ''),
  }),
  error: (message: string, options?: { description?: string }) => toast.error(message, {
   description: 'Demo only — no real device, sale or sync changed. ' + (options?.description ?? ''),
  }),
 }
);
const kindIcon = { desktop: Monitor, phone: Smartphone, tablet: Tablet };
const numInput = 'ref-control mt-1.5 block h-9 w-full rounded-md border border-input bg-card px-3 text-[13px] font-normal text-ink outline-none focus-visible:border-teal-600 focus-visible:ring-2 focus-visible:ring-teal-500/20';

/** Owner tool: exactly one approved device may keep selling when the internet drops. */
export function OfflinePage({ canManage }: { canManage: boolean }) {
  if (isSherErpLiveModeActive()) {
    return <LiveOfflinePage canManage={canManage} />;
  }
  const sec = useOfflinePreview();
  const reduced = useReducedMotion();
  const o = sec.offline;
  const device = sec.sessions.find((s) => s.id === o.deviceId);
  const others = sec.sessions.filter((s) => s.id !== o.deviceId);
  const [switchTo, setSwitchTo] = useState<string | null>(null);
  const [turnOff, setTurnOff] = useState(false);
  const [progress, setProgress] = useState(0);
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current !== null) window.clearInterval(timer.current); }, []);

  const handover = o.handoverTo ? sec.sessions.find((s) => s.id === o.handoverTo) : undefined;
  const approve = (id: string) => {
    const result = sec.setOfflineDevice(id);
    setSwitchTo(null);
    if (result === 'waiting') {
      previewToast('Switch is waiting for a sync', { description: `${o.pending} sale${o.pending === 1 ? '' : 's'} on the current device must upload first, so nothing is lost.` });
      return;
    }
    setProgress(5);
    if (timer.current !== null) window.clearInterval(timer.current);
    timer.current = window.setInterval(() => setProgress((p) => {
      if (p >= 100) { if (timer.current !== null) window.clearInterval(timer.current); timer.current = null; return 0; }
      return Math.min(100, p + 19);
    }), 300);
    previewToast.success('Offline selling turned on', { description: 'Products, prices, customers and 200 invoice numbers are being saved to the device.' });
  };
  const sync = () => {
    const n = sec.syncNow();
    previewToast.success(n ? `${n} offline sale${n === 1 ? '' : 's'} synced` : 'Everything is up to date');
  };
  const testSale = () => {
    if (o.numbersLeft <= 0) return previewToast.error('No reserved invoice numbers left. Sync to get more.');
    const used = 200 - o.numbersLeft + 1;
    sec.updateOffline({ pending: o.pending + 1, numbersLeft: o.numbersLeft - 1 });
    previewToast(`Offline sale saved as INV-OFF-${String(o.blockStart + used - 1).padStart(4, '0')}`);
  };

  if (!canManage) {
    return (
      <SettingCard title="Offline selling" titleBn="অফলাইন বিক্রি">
        <p className="text-[13px] text-ink-600">{device ? `${device.device} is the only device that can sell without internet.` : 'Offline selling is off.'} Only the owner can change this.</p>
      </SettingCard>
    );
  }

  const DeviceIcon = device ? kindIcon[device.kind] : CloudOff;

  return (
    <div className="min-w-0 max-w-full space-y-4 overflow-x-hidden" data-settings-magic-offline>
      <p role="note" className="rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-xs text-teal-800">UI preview · Offline devices, sales, stock differences, invoice numbers, sync and permissions are synthetic. This page cannot authorize a real device or save a sale. All changes reset on reload.</p>
      <section className="min-w-0 max-w-full rounded-xl border border-ink-100 bg-card p-4 shadow-card">
        <div className="flex flex-wrap items-center gap-4">
          <span className={`flex size-11 shrink-0 items-center justify-center rounded-lg ${device ? 'bg-teal-50 text-teal-700' : 'bg-ink-50 text-ink-500'}`}><DeviceIcon className="size-5" aria-hidden="true" /></span>
          <div className="min-w-0 flex-1">
            {device ? (
              <>
                <p className="text-[15px] font-semibold text-ink">{device.device} <span className="text-[13px] font-normal text-ink-500">· {device.browser}</span></p>
                <p className="text-xs text-ink-500">The offline device · turned on by {o.enabledBy} on {dhakaTime(o.enabledAt)} · last synced {ago(o.lastSync).toLowerCase()}</p>
              </>
            ) : (
              <>
                <p className="text-[15px] font-semibold text-ink">Offline selling is off</p>
                <p className="text-xs text-ink-500">When the internet drops, every device pauses selling. Pick one device below to keep selling offline.</p>
              </>
            )}
            {progress > 0 && (
              <div className="mt-2 max-w-sm">
                <div className="h-1.5 overflow-hidden rounded-full bg-ink-100"><motion.div className="h-full bg-teal-600" animate={{ width: `${progress}%` }} transition={{ duration: reduced ? 0 : 0.25 }} /></div>
                <p className="mt-1 text-[11px] text-ink-500">Saving shop data to the device… {progress}% · about {Math.max(1, Math.round((100 - progress) / 20))} sec left</p>
              </div>
            )}
          </div>
          {device && (
            <>
              {o.simulateOffline ? <Tag color="warning">Offline · selling</Tag> : <Tag color="success">● Ready offline</Tag>}
              <div className="flex flex-wrap gap-2">
                <Button onClick={sync}><RefreshCw className="size-4" />Sync now</Button>
                <Button kind="ghost" onClick={() => setTurnOff(true)}>Turn off</Button>
              </div>
            </>
          )}
        </div>
      </section>

      {handover && device && (
        <div role="status" className="flex flex-wrap items-center gap-3 rounded-xl border border-warning/30 bg-warning-bg px-4 py-3 text-[13px] text-ink-700">
          <RefreshCw className="size-4 shrink-0 text-warning" aria-hidden="true" />
          <p className="min-w-0 flex-1">
            <b className="font-medium text-ink">Waiting to switch to {handover.device}.</b> {device.device} still has {o.pending} unsynced sale{o.pending === 1 ? '' : 's'}. The switch finishes automatically after it syncs — or sign it out from Logged-in devices.
          </p>
          <div className="flex gap-2">
            <Button onClick={sync}>Sync now</Button>
            <Button kind="ghost" onClick={() => { sec.cancelHandover(); previewToast('Switch cancelled'); }}>Cancel switch</Button>
          </div>
        </div>
      )}

      {device && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatTile label="Waiting to sync" value={o.pending} tone={o.pending ? 'warning' : 'neutral'} hint={o.pending ? 'Syncs when internet is back' : 'All sales uploaded'} />
          <StatTile label="Products saved" value={lakhGroup(o.productsSaved, 0)} hint="With prices and stock" />
          <StatTile label="Invoice numbers left" value={o.numbersLeft} tone={o.numbersLeft <= o.warnAt ? 'danger' : 'neutral'} hint={`INV-OFF-${String(o.blockStart).padStart(4, '0')} to ${String(o.blockStart + 199).padStart(4, '0')}`} />
          <StatTile label="Problems" value={o.problems.length} tone={o.problems.length ? 'danger' : 'success'} />
        </div>
      )}

      {o.problems.length > 0 && (
        <SettingCard title="Needs your decision" titleBn="সিদ্ধান্ত দরকার">
          <ul className="space-y-2">
            {o.problems.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-danger/20 bg-danger-bg/50 p-3">
                <AlertTriangle className="size-4 shrink-0 text-danger" aria-hidden="true" />
                <p className="min-w-0 flex-1 text-[13px] text-ink-700">{p.text}</p>
                <Button onClick={() => { sec.resolveProblem(p.id); previewToast.success('Stock difference accepted'); }}>{p.fix}</Button>
                <Button kind="ghost" onClick={() => previewToast('Sample product only', { description: 'The linked stock record is not a real product; no navigation was performed.' })}>Open product</Button>
              </li>
            ))}
          </ul>
        </SettingCard>
      )}

      <SettingCard title={device ? 'Switch to another device' : 'Choose the offline device'} titleBn="ডিভাইস বাছাই" description="Only one device can sell offline. This stops two counters from selling the last items of stock or using the same invoice number.">
        <ul className="divide-y divide-ink-100">
          {others.map((s) => {
            const Icon = kindIcon[s.kind];
            return (
              <li key={s.id} className="flex flex-wrap items-center gap-3 py-2.5">
                <Icon className="size-4 text-ink-400" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] text-ink">{s.device} <span className="text-ink-500">· {sec.person(s.personId)?.name}</span></p>
                  <p className="text-xs text-ink-500">{s.browser} · {s.trusted ? 'Trusted' : 'Not trusted yet'}</p>
                </div>
                <Button disabled={!s.trusted} title={s.trusted ? undefined : 'Only trusted devices can sell offline'} onClick={() => setSwitchTo(s.id)}>Make this the offline device</Button>
              </li>
            );
          })}
          {others.length === 0 && <li className="py-3 text-[13px] text-ink-500">No other signed-in devices.</li>}
        </ul>
      </SettingCard>

      <SettingCard title="Rules while offline" titleBn="অফলাইনের নিয়ম" description="Deleting sales, editing products or prices, and changing settings are always off while offline.">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="text-[12px] font-medium text-ink-700">
            Must sync at least every
            <span className="mt-1.5 block font-normal">
              <Select label="Sync deadline" value={String(o.maxHours)} onChange={(v) => sec.updateOffline({ maxHours: Number(v) as 4 | 12 | 24 | 72 })} options={[{ value: '4', label: '4 hours' }, { value: '12', label: '12 hours' }, { value: '24', label: '24 hours' }, { value: '72', label: '3 days' }]} />
            </span>
            <span className="ref-helper mt-1 block font-normal">After this, the device stops selling until it gets internet.</span>
          </div>
          <label className="block text-[12px] font-medium text-ink-700">
            Warn when invoice numbers left drop to
            <Input type="number" min={5} max={100} value={o.warnAt} onChange={(e) => sec.updateOffline({ warnAt: Math.max(5, Math.min(100, Number(e.target.value) || 5)) })} className={numInput} />
          </label>
          <div className="flex min-w-0 items-start justify-between gap-3 text-[13px] text-ink-700">
            <div className="min-w-0 pt-1">
              <label htmlFor="settings-offline-credit" className="cursor-pointer font-medium">Allow selling on credit (baki) offline</label>
              <span className="ref-helper block">Cash, and bKash/Nagad marked as paid, are always allowed.</span>
            </div>
            <SettingsToggle id="settings-offline-credit" aria-label="Allow selling on credit (baki) offline" checked={o.allowCredit} onCheckedChange={value => sec.updateOffline({ allowCredit: value })} />
          </div>
          {o.allowCredit && (
            <label className="block text-[12px] font-medium text-ink-700">
              Credit limit per sale (৳)
              <Input type="number" min={0} value={o.creditLimit} onChange={(e) => sec.updateOffline({ creditLimit: Math.max(0, Number(e.target.value) || 0) })} className={numInput} />
            </label>
          )}
        </div>
      </SettingCard>

      {device && (
        <SettingCard title="Try it in the preview" description="Pretend the internet is down. The top bar and POS show what cashiers would see. Nothing leaves this browser.">
          <div className="flex flex-wrap items-center gap-2">
            <Button kind={o.simulateOffline ? 'primary' : 'outline'} onClick={() => sec.updateOffline({ simulateOffline: !o.simulateOffline })}><WifiOff className="size-4" />{o.simulateOffline ? 'Back online' : 'Go offline'}</Button>
            <Button disabled={!o.simulateOffline} onClick={testSale}>Record a test offline sale</Button>
          </div>
        </SettingCard>
      )}

      <SettingCard title="Sync history" titleBn="সিঙ্ক ইতিহাস" bodyClassName="max-w-full overflow-x-auto" >
        <table data-erp-table data-settings-offline-history className="w-full min-w-[560px] text-[13px]">
          <thead>
            <tr className="text-left text-xs text-ink-500"><th className="px-4 py-2 font-medium">Time</th><th className="px-4 py-2 font-medium">Device</th><th className="px-4 py-2 text-right font-medium">Sales</th><th className="px-4 py-2 text-right font-medium">Total</th><th className="px-4 py-2 font-medium">Result</th></tr>
          </thead>
          <tbody>
            {o.history.map((h) => (
              <tr key={h.id} className="border-t border-ink-100">
                <td className="px-4 py-2.5 text-ink-700">{dhakaTime(h.at)}</td>
                <td className="px-4 py-2.5 text-ink">{h.device}</td>
                <td className="px-4 py-2.5 text-right">{h.sales}</td>
                <td className="px-4 py-2.5 text-right">৳ {lakhGroup(h.total, 0)}</td>
                <td className="px-4 py-2.5">{h.result === 'Synced' ? <span className="inline-flex items-center gap-1 text-success"><CheckCircle2 className="size-3.5" />Synced</span> : <Tag color={h.result === 'Failed' ? 'danger' : 'warning'}>{h.result}</Tag>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </SettingCard>

      {switchTo && (
        <PinConfirmDialog
          title="Change the offline device?"
          message={<>{device && <><b>{device.device}</b> stops selling offline after its next sync. </>}<b>{sec.sessions.find((s) => s.id === switchTo)?.device}</b> will download the shop data and 200 reserved invoice numbers.</>}
          confirmLabel="Make offline device"
          onClose={() => setSwitchTo(null)}
          onConfirm={() => approve(switchTo)}
        />
      )}
      {turnOff && (
        <Modal
          title="Turn off offline selling?"
          onClose={() => setTurnOff(false)}
          footer={
            o.pending ? (
              <><Button onClick={() => setTurnOff(false)}>Close</Button><Button kind="primary" onClick={sync}><RefreshCw className="size-4" />Sync now</Button></>
            ) : (
              <><Button onClick={() => setTurnOff(false)}>Cancel</Button><Button kind="danger" onClick={() => { sec.disableOffline(); setTurnOff(false); previewToast.success('Offline selling turned off'); }}>Turn off</Button></>
            )
          }
        >
          <p className="text-[13px] text-ink-700">{o.pending ? `Sync ${o.pending} sale${o.pending === 1 ? '' : 's'} first. Turning off now would lose them.` : 'When the internet drops, every device will pause selling until it’s back.'}</p>
        </Modal>
      )}
    </div>
  );
}
