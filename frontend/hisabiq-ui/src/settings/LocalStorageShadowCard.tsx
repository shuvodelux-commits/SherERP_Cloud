import { useId, useState, useSyncExternalStore } from 'react';
import { AlertTriangle, CheckCircle2, HardDrive, Trash2 } from 'lucide-react';
import { StatusBadge } from '../components/StatusBadge';
import { useUiCopy } from '../i18n/useUiCopy';
import {
  getLocalSqliteReadCutoverSnapshot,
  setLocalSqliteReadCutoverFlag,
  subscribeLocalSqliteReadCutover,
} from '../integration/local-sqlite-read-hydrator';
import {
  clearLocalSqliteShadowMirror,
  getShadowReadDiagnostics,
  setLocalSqliteShadowFlag,
  subscribeShadowReadDiagnostics,
} from '../integration/local-sqlite-shadow-coordinator';
import {
  detachLocalSqliteWritePathClient,
  getLocalSqliteWritePathSnapshot,
  setLocalSqliteWritePathFlag,
  subscribeLocalSqliteWritePath,
} from '../integration/local-sqlite-write-bridge';
import { SettingCard, Switch } from './ui';

function formatSyncTime(ms: number | null): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
  }
}

export function LocalStorageShadowCard({ canManage = true }: { readonly canManage?: boolean }) {
  const { text } = useUiCopy();
  const toggleId = useId();
  const cutoverToggleId = useId();
  const writePathToggleId = useId();
  const [clearing, setClearing] = useState(false);
  const diag = useSyncExternalStore(
    subscribeShadowReadDiagnostics,
    getShadowReadDiagnostics,
    getShadowReadDiagnostics,
  );
  const cutover = useSyncExternalStore(
    subscribeLocalSqliteReadCutover,
    getLocalSqliteReadCutoverSnapshot,
    getLocalSqliteReadCutoverSnapshot,
  );
  const writePath = useSyncExternalStore(
    subscribeLocalSqliteWritePath,
    getLocalSqliteWritePathSnapshot,
    getLocalSqliteWritePathSnapshot,
  );

  const handleClear = async () => {
    if (clearing || !canManage) return;
    setClearing(true);
    try {
      detachLocalSqliteWritePathClient();
      await clearLocalSqliteShadowMirror();
    } finally {
      setClearing(false);
    }
  };

  const badge = (() => {
    if (!diag.enabled || diag.status === 'disabled') {
      return (
        <StatusBadge tone="neutral">
          {text('Off', 'বন্ধ')}
        </StatusBadge>
      );
    }
    if (diag.status === 'ready') {
      return (
        <StatusBadge tone="success" dot>
          {text('Verified', 'যাচাইকৃত')}
        </StatusBadge>
      );
    }
    if (diag.status === 'syncing') {
      return (
        <StatusBadge tone="info">
          {text('Checking…', 'যাচাই হচ্ছে…')}
        </StatusBadge>
      );
    }
    if (diag.status === 'drift') {
      return (
        <StatusBadge tone="warning">
          {text('Mismatch detected', 'অমিল পাওয়া গেছে')}
        </StatusBadge>
      );
    }
    if (diag.status === 'fallback') {
      return (
        <StatusBadge tone="neutral">
          {text('Standard mode', 'সাধারণ মোড')}
        </StatusBadge>
      );
    }
    if (diag.status === 'error') {
      return (
        <StatusBadge tone="danger">
          {text('Paused', 'স্থগিত')}
        </StatusBadge>
      );
    }
    return (
      <StatusBadge tone="teal">
        {text('Standby', 'প্রস্তুত')}
      </StatusBadge>
    );
  })();

  return (
    <div data-local-storage-shadow-card="">
      <SettingCard
        title={text('Fast local offline mirror', 'দ্রুত অফলাইন লোকাল মিরর')}
        titleBn={text('অফলাইন মিরর', '')}
        description={text(
          'Keep an indexed background copy of shop summaries on this device for faster offline verification. Cleared automatically on sign-out.',
          'অফলাইনে দ্রুত হিসাব যাচাইয়ের জন্য এই ডিভাইসে একটি আলাদা ব্যাকগ্রাউন্ড কপি রাখুন। সাইন-আউট করলে স্বয়ংক্রিয়ভাবে মুছে যাবে।',
        )}
        actions={badge}
      >
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-background/60 px-3 py-2.5">
          <div className="min-w-0 space-y-0.5">
            <label htmlFor={toggleId} className="block text-[13px] font-medium text-ink">
              {text('Enable local verification mirror', 'লোকাল যাচাই মিরর চালু করুন')}
            </label>
            <p className="text-xs text-ink-500">
              {text(
                'Runs silently in the background without changing how live sales or reports are saved.',
                'লাইভ বিক্রি বা রিপোর্ট সংরক্ষণে কোনো পরিবর্তন না করেই নীরবে ব্যাকগ্রাউন্ডে কাজ করে।',
              )}
            </p>
          </div>
          <Switch
            id={toggleId}
            checked={diag.enabled}
            disabled={!canManage}
            aria-label={text('Enable local verification mirror', 'লোকাল যাচাই মিরর চালু করুন')}
            onCheckedChange={(checked) => {
              if (!checked) detachLocalSqliteWritePathClient();
              setLocalSqliteShadowFlag(checked);
            }}
          />
        </div>

        {diag.enabled && diag.status !== 'fallback' && (
          <div
            data-local-storage-cutover-toggle=""
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-background/60 px-3 py-2.5"
          >
            <div className="min-w-0 space-y-0.5">
              <label htmlFor={cutoverToggleId} className="block text-[13px] font-medium text-ink">
                {text('Use fast local copy when offline', 'অফলাইনে দ্রুত লোকাল কপি ব্যবহার করুন')}
              </label>
              <p className="text-xs text-ink-500">
                {cutover.circuitOpen
                  ? text(
                      'Temporarily using standard offline storage until the next verified sync.',
                      'পরবর্তী যাচাইকৃত সিঙ্ক না হওয়া পর্যন্ত সাময়িকভাবে সাধারণ অফলাইন সংরক্ষণ ব্যবহার হচ্ছে।',
                    )
                  : text(
                      'Loads dashboard, products, parties, and reports faster offline with automatic fallback.',
                      'স্বয়ংক্রিয় ফলব্যাকসহ অফলাইনে ড্যাশবোর্ড, পণ্য, পার্টি ও রিপোর্ট আরও দ্রুত লোড করে।',
                    )}
              </p>
            </div>
            <Switch
              id={cutoverToggleId}
              checked={cutover.cutoverEnabled}
              disabled={!canManage}
              aria-label={text('Use fast local copy when offline', 'অফলাইনে দ্রুত লোকাল কপি ব্যবহার করুন')}
              onCheckedChange={(checked) => setLocalSqliteReadCutoverFlag(checked)}
            />
          </div>
        )}

        {diag.enabled && diag.status !== 'fallback' && (
          <div
            data-local-storage-write-path-toggle=""
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-background/60 px-3 py-2.5"
          >
            <div className="min-w-0 space-y-0.5">
              <label htmlFor={writePathToggleId} className="block text-[13px] font-medium text-ink">
                {text('Use local offline queue & fast sync', 'অফলাইন লোকাল কিউ ও দ্রুত সিঙ্ক চালু করুন')}
              </label>
              <p className="text-xs text-ink-500">
                {writePath.writePathEnabled && writePath.lastDeltaAtMs
                  ? text(
                      `Syncs only recent changes on reconnect · Last quick sync ${formatSyncTime(writePath.lastDeltaAtMs)}.`,
                      `সংযোগ ফিরলে কেবল সাম্প্রতিক পরিবর্তন সিঙ্ক হয় · সর্বশেষ দ্রুত সিঙ্ক ${formatSyncTime(writePath.lastDeltaAtMs)}।`,
                    )
                  : text(
                      'Saves offline entries in strict order and syncs only recent changes when internet returns.',
                      'অফলাইন এন্ট্রি সঠিক ক্রমে সংরক্ষণ করে এবং ইন্টারনেট ফিরলে কেবল সাম্প্রতিক পরিবর্তন সিঙ্ক করে।',
                    )}
              </p>
            </div>
            <Switch
              id={writePathToggleId}
              checked={writePath.writePathEnabled}
              disabled={!canManage}
              aria-label={text('Use local offline queue & fast sync', 'অফলাইন লোকাল কিউ ও দ্রুত সিঙ্ক চালু করুন')}
              onCheckedChange={(checked) => setLocalSqliteWritePathFlag(checked)}
            />
          </div>
        )}

        {diag.enabled && diag.status === 'fallback' && (
          <p className="flex items-start gap-2 rounded-lg border border-border bg-ink-50/60 p-3 text-xs text-ink-600">
            <HardDrive className="mt-0.5 size-4 shrink-0 text-ink-500" aria-hidden="true" />
            <span>
              {text(
                'This browser is using standard offline storage. Your shop data remains safe and available offline.',
                'এই ব্রাউজারটি সাধারণ অফলাইন সংরক্ষণ ব্যবহার করছে। আপনার দোকানের তথ্য নিরাপদ ও অফলাইনে ব্যবহারযোগ্য আছে।',
              )}
            </span>
          </p>
        )}

        {diag.enabled && (diag.status === 'ready' || diag.status === 'drift') && (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg border border-border bg-background/60 px-3 py-2.5">
                <p className="text-[11px] font-medium text-ink-500">
                  {text('Last verified', 'সর্বশেষ যাচাই')}
                </p>
                <p className="mt-0.5 text-[13px] font-medium text-ink">
                  {formatSyncTime(diag.lastSyncedAtMs)}
                </p>
              </div>
              <div className="rounded-lg border border-border bg-background/60 px-3 py-2.5">
                <p className="text-[11px] font-medium text-ink-500">
                  {text('Mirrored records', 'সংরক্ষিত রেকর্ড')}
                </p>
                <p className="mt-0.5 text-[13px] font-medium text-ink">
                  {diag.counts
                    ? `${diag.counts.products.toLocaleString()} ${text('products', 'পণ্য')} · ${diag.counts.parties.toLocaleString()} ${text('parties', 'পার্টি')}`
                    : '—'}
                </p>
              </div>
              <div className="rounded-lg border border-border bg-background/60 px-3 py-2.5">
                <p className="text-[11px] font-medium text-ink-500">
                  {text('Consistency check', 'অখণ্ডতা যাচাই')}
                </p>
                <p className="mt-0.5 flex items-center gap-1 text-[13px] font-medium text-ink">
                  {diag.parityMatched ? (
                    <>
                      <CheckCircle2 className="size-3.5 text-success" aria-hidden="true" />
                      <span>{text('Matched', 'সঠিক আছে')}</span>
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="size-3.5 text-warning" aria-hidden="true" />
                      <span>
                        {diag.mismatchCount} {text('difference(s)', 'পার্থক্য')}
                      </span>
                    </>
                  )}
                </p>
              </div>
            </div>

            {canManage && (
              <div className="flex justify-end">
                <button
                  type="button"
                  data-local-storage-shadow-clear=""
                  disabled={clearing || writePath.pendingCount > 0}
                  onClick={() => void handleClear()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-xs font-medium text-ink-600 transition-colors hover:bg-ink-50 hover:text-ink disabled:opacity-50"
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                  <span>
                    {clearing
                      ? text('Clearing…', 'মুছে ফেলা হচ্ছে…')
                      : text('Clear local copy', 'লোকাল কপি মুছুন')}
                  </span>
                </button>
              </div>
            )}
          </div>
        )}

        {diag.enabled && diag.status === 'error' && (
          <p role="status" className="rounded-lg bg-warning-bg/60 p-3 text-xs text-warning">
            {text(
              'Local background mirror paused on this device. Your standard offline storage continues normally.',
              'এই ডিভাইসে ব্যাকগ্রাউন্ড মিরর সাময়িকভাবে স্থগিত হয়েছে। আপনার সাধারণ অফলাইন সংরক্ষণ স্বাভাবিকভাবেই চালু আছে।',
            )}
          </p>
        )}
      </SettingCard>
    </div>
  );
}
