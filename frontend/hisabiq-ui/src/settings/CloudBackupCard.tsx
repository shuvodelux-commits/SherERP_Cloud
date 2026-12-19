import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  CloudUpload,
  Download,
  Lock,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { Button } from '../components/Button';
import { StatusBadge } from '../components/StatusBadge';
import { useActionFeedback } from '../hooks/useActionFeedback';
import { useUiCopy } from '../i18n/useUiCopy';
import { useSession } from '../integration/SessionProvider.tsx';
import { isSherErpLiveModeActive } from '../integration/shererp-live-store';
import {
  createCloudBackupSnapshot,
  downloadCloudBackupSnapshot,
  fetchCloudBackupSnapshots,
  fetchCloudBackupStatus,
  formatBackupBytes,
  formatBackupTimestamp,
  triggerEncryptedBackupDownload,
  verifyCloudBackupSnapshot,
  type CloudBackupSnapshotItem,
  type CloudBackupStatus,
} from '../integration/shererp-r2-backup-client';
import { SettingCard } from './ui';

type LoadState =
  | 'preview'
  | 'loading'
  | 'ready'
  | 'not-configured'
  | 'disabled'
  | 'owner-only'
  | 'offline'
  | 'unavailable';

interface VerifiedMapEntry {
  readonly tableCount: number;
  readonly totalRows: number;
  readonly checkedAtMs: number;
}

export function CloudBackupCard() {
  const { text } = useUiCopy();
  const { mode, offlineMode } = useSession();
  const isLive = mode === 'shererp' || isSherErpLiveModeActive();

  const [loadState, setLoadState] = useState<LoadState>(() => (isLive ? 'loading' : 'preview'));
  const [status, setStatus] = useState<CloudBackupStatus | null>(null);
  const [snapshots, setSnapshots] = useState<readonly CloudBackupSnapshotItem[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [verifiedMap, setVerifiedMap] = useState<Record<string, VerifiedMapEntry>>({});
  const [flashedId, setFlashedId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const creatingRef = useRef(false);
  const loadSeqRef = useRef(0);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const createFeedback = useActionFeedback({ minWorkingMs: 280, successHoldMs: 1200, returnSettleMs: 300 });

  useEffect(() => () => {
    if (flashTimerRef.current !== null) {
      globalThis.clearTimeout(flashTimerRef.current);
      flashTimerRef.current = null;
    }
  }, []);

  const flashSnapshot = useCallback((snapshotId: string) => {
    if (flashTimerRef.current !== null) {
      globalThis.clearTimeout(flashTimerRef.current);
    }
    setFlashedId(snapshotId);
    flashTimerRef.current = globalThis.setTimeout(() => {
      flashTimerRef.current = null;
      setFlashedId((cur) => (cur === snapshotId ? null : cur));
    }, 900);
  }, []);

  const loadBackupState = useCallback(async (isManualRefresh = false) => {
    const reqSeq = ++loadSeqRef.current;
    if (!isLive) {
      setLoadState('preview');
      return;
    }
    if (offlineMode) {
      setLoadState('offline');
      return;
    }
    if (isManualRefresh) setRefreshing(true);
    else setLoadState('loading');
    setError('');

    const statusRes = await fetchCloudBackupStatus();
    if (reqSeq !== loadSeqRef.current) return;
    if (statusRes.source === 'disabled') {
      setLoadState('disabled');
      setStatus(null);
      setSnapshots([]);
      setRefreshing(false);
      return;
    }
    if (statusRes.source === 'owner-only' || statusRes.source === 'unauthorized') {
      setLoadState('owner-only');
      setStatus(null);
      setSnapshots([]);
      setRefreshing(false);
      return;
    }
    if (statusRes.source === 'offline') {
      setLoadState('offline');
      setRefreshing(false);
      return;
    }
    if (statusRes.source !== 'live' || !statusRes.status) {
      setLoadState('unavailable');
      setRefreshing(false);
      return;
    }

    setStatus(statusRes.status);
    if (!statusRes.status.ready) {
      setLoadState('not-configured');
      setSnapshots([]);
      setRefreshing(false);
      return;
    }

    const listRes = await fetchCloudBackupSnapshots();
    if (reqSeq !== loadSeqRef.current) return;
    if (listRes.source === 'live') {
      setSnapshots(listRes.snapshots);
    }
    setLoadState('ready');
    setRefreshing(false);
  }, [isLive, offlineMode]);

  useEffect(() => {
    void loadBackupState(false);
  }, [loadBackupState]);

  const handleCreateBackup = async () => {
    if (creatingRef.current) return;
    creatingRef.current = true;
    setError('');
    setNotice('');
    createFeedback.startWorking();
    try {
      const res = await createCloudBackupSnapshot();
      if (!res.ok || !res.snapshot) {
        createFeedback.triggerError();
        setError(
          res.message ||
            text('Could not create encrypted cloud backup.', 'এনক্রিপ্ট করা ক্লাউড ব্যাকআপ তৈরি করা যায়নি।'),
        );
        return;
      }
      const created = res.snapshot;
      let nextCount = 1;
      setSnapshots((prev) => {
        const next = [
          created,
          ...prev.filter((item) => item.snapshotId !== created.snapshotId),
        ];
        nextCount = next.length;
        return next;
      });
      setStatus((prev) =>
        prev
          ? {
              ...prev,
              latestSnapshotId: created.snapshotId,
              snapshotCount: nextCount,
              updatedAtMs: created.createdAtMs,
            }
          : prev,
      );
      createFeedback.triggerSuccess();
      flashSnapshot(created.snapshotId);
      setNotice(
        text(
          `Encrypted backup saved (${created.totalRows.toLocaleString()} records, ${formatBackupBytes(created.encryptedBytes)}).`,
          `এনক্রিপ্ট করা ব্যাকআপ সংরক্ষিত হয়েছে (${created.totalRows.toLocaleString()}টি রেকর্ড, ${formatBackupBytes(created.encryptedBytes)})।`,
        ),
      );
    } finally {
      creatingRef.current = false;
    }
  };

  const handleVerifySnapshot = async (snapshotId: string) => {
    setError('');
    setNotice('');
    setVerifyingId(snapshotId);
    const res = await verifyCloudBackupSnapshot(snapshotId);
    setVerifyingId(null);
    if (!res.ok || !res.verified) {
      setError(
        res.message ||
          text(
            'Backup integrity check failed. Please create a fresh backup.',
            'ব্যাকআপ যাচাই সফল হয়নি। অনুগ্রহ করে নতুন ব্যাকআপ তৈরি করুন।',
          ),
      );
      return;
    }
    const tableCount = res.tableCount ?? 0;
    const totalRows = res.totalRows ?? 0;
    setVerifiedMap((prev) => ({
      ...prev,
      [snapshotId]: { tableCount, totalRows, checkedAtMs: Date.now() },
    }));
    flashSnapshot(snapshotId);
    setNotice(
      text(
        `Integrity verified: ${tableCount} sections and ${totalRows.toLocaleString()} records intact.`,
        `অখণ্ডতা যাচাই সফল: ${tableCount}টি বিভাগ ও ${totalRows.toLocaleString()}টি রেকর্ড অক্ষত আছে।`,
      ),
    );
  };

  const handleDownloadSnapshot = async (snapshotId: string) => {
    setError('');
    setNotice('');
    setDownloadingId(snapshotId);
    const res = await downloadCloudBackupSnapshot(snapshotId);
    setDownloadingId(null);
    if (!res.ok || !res.bytes || !res.filename) {
      setError(
        res.message ||
          text('Could not download encrypted backup file.', 'এনক্রিপ্ট করা ব্যাকআপ ফাইল ডাউনলোড করা যায়নি।'),
      );
      return;
    }
    triggerEncryptedBackupDownload(res.bytes, res.filename);
    setNotice(
      text(
        `Downloaded encrypted archive ${res.filename}.`,
        `এনক্রিপ্ট করা ব্যাকআপ ফাইল ${res.filename} ডাউনলোড হয়েছে।`,
      ),
    );
  };

  const badge = (() => {
    if (loadState === 'ready') {
      return (
        <StatusBadge tone="success" dot>
          {text('Encrypted & ready', 'সুরক্ষিত ও প্রস্তুত')}
        </StatusBadge>
      );
    }
    if (loadState === 'owner-only') {
      return (
        <StatusBadge tone="warning">
          {text('Owner only', 'শুধু মালিকের জন্য')}
        </StatusBadge>
      );
    }
    if (loadState === 'offline') {
      return (
        <StatusBadge tone="warning">
          {text('Offline', 'অফলাইন')}
        </StatusBadge>
      );
    }
    if (loadState === 'preview') {
      return (
        <StatusBadge tone="info">
          {text('Live account feature', 'লাইভ অ্যাকাউন্ট সুবিধা')}
        </StatusBadge>
      );
    }
    if (loadState === 'loading') {
      return (
        <StatusBadge tone="neutral">
          {text('Checking…', 'যাচাই হচ্ছে…')}
        </StatusBadge>
      );
    }
    return (
      <StatusBadge tone="neutral">
        {text('Standby', 'প্রস্তুত নয়')}
      </StatusBadge>
    );
  })();

  const latest = snapshots[0] ?? null;

  return (
    <div data-cloud-backup-card="">
      <SettingCard
        title={text('Encrypted cloud backup', 'এনক্রিপ্ট করা ক্লাউড ব্যাকআপ')}
        titleBn={text('ক্লাউড ব্যাকআপ', '')}
        description={text(
          'Create, verify, and download full AES-256-GCM encrypted snapshots of your business records.',
          'আপনার ব্যবসার সকল হিসাবের সম্পূর্ণ AES-256-GCM এনক্রিপ্ট করা ব্যাকআপ তৈরি, যাচাই ও ডাউনলোড করুন।',
        )}
        actions={badge}
      >
        {loadState === 'preview' && (
          <p className="flex items-start gap-2 rounded-lg border border-border bg-ink-50/60 p-3 text-xs text-ink-600">
            <Lock className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
            <span>
              {text(
                'Encrypted cloud backups are available for signed-in business owners. Sign in to your live shop account to create, verify, and download encrypted snapshots.',
                'এনক্রিপ্ট করা ক্লাউড ব্যাকআপ লগইন করা ব্যবসার মালিকদের জন্য চালু থাকে। ব্যাকআপ তৈরি, যাচাই ও ডাউনলোড করতে আপনার লাইভ দোকান অ্যাকাউন্টে সাইন ইন করুন।',
              )}
            </span>
          </p>
        )}

        {loadState === 'loading' && (
          <p role="status" aria-live="polite" className="text-xs text-ink-500">
            {text('Checking encrypted cloud backup status…', 'ক্লাউড ব্যাকআপের অবস্থা যাচাই হচ্ছে…')}
          </p>
        )}

        {loadState === 'owner-only' && (
          <p className="flex items-start gap-2 rounded-lg border border-border bg-warning-bg/50 p-3 text-xs text-warning">
            <Lock className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>
              {text(
                'Only the Shop Owner account can create, verify, or download full encrypted cloud backups.',
                'শুধু দোকানের মালিকের অ্যাকাউন্ট থেকেই সম্পূর্ণ এনক্রিপ্ট করা ক্লাউড ব্যাকআপ তৈরি, যাচাই ও ডাউনলোড করা যায়।',
              )}
            </span>
          </p>
        )}

        {loadState === 'offline' && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-ink-50/60 p-3">
            <p className="text-xs text-ink-600">
              {text(
                'You are currently offline. Reconnect to the internet to create or download cloud backups.',
                'আপনি এখন অফলাইনে আছেন। ক্লাউড ব্যাকআপ তৈরি বা ডাউনলোড করতে ইন্টারনেট সংযোগ চালু করুন।',
              )}
            </p>
            <Button variant="outline" onClick={() => void loadBackupState(true)}>
              <RefreshCw className="size-4" aria-hidden="true" />
              {text('Retry', 'আবার চেষ্টা করুন')}
            </Button>
          </div>
        )}

        {(loadState === 'disabled' || loadState === 'not-configured' || loadState === 'unavailable') && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-ink-50/60 p-3">
            <p className="text-xs text-ink-600">
              {loadState === 'disabled'
                ? text(
                    'Encrypted cloud backup is not enabled for this shop yet.',
                    'এই দোকানের জন্য এনক্রিপ্ট করা ক্লাউড ব্যাকআপ এখনো চালু করা হয়নি।',
                  )
                : loadState === 'not-configured'
                  ? text(
                      'Cloud backup storage or encryption protection is still being configured for this shop.',
                      'এই দোকানের জন্য ক্লাউড ব্যাকআপ সংরক্ষণ বা এনক্রিপশন সুরক্ষা এখনো সম্পন্ন হয়নি।',
                    )
                  : text(
                      'Cloud backup status is temporarily unavailable. Please try again in a moment.',
                      'ক্লাউড ব্যাকআপের অবস্থা সাময়িকভাবে পাওয়া যাচ্ছে না। কিছুক্ষণ পর আবার চেষ্টা করুন।',
                    )}
            </p>
            <Button variant="outline" disabled={refreshing} onClick={() => void loadBackupState(true)}>
              <RefreshCw className={`size-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
              {text('Check again', 'আবার দেখুন')}
            </Button>
          </div>
        )}

        {loadState === 'ready' && (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg border border-border bg-background/60 px-3 py-2.5">
                <p className="text-[11px] font-medium text-ink-500">
                  {text('Last backup', 'সর্বশেষ ব্যাকআপ')}
                </p>
                <p className="mt-0.5 text-[13px] font-medium text-ink">
                  {formatBackupTimestamp(latest?.createdAtMs ?? status?.updatedAtMs ?? null)}
                </p>
              </div>
              <div className="rounded-lg border border-border bg-background/60 px-3 py-2.5">
                <p className="text-[11px] font-medium text-ink-500">
                  {text('Latest archive size', 'সর্বশেষ ফাইলের আকার')}
                </p>
                <p className="mt-0.5 text-[13px] font-medium text-ink">
                  {latest
                    ? `${formatBackupBytes(latest.encryptedBytes)} · ${latest.totalRows.toLocaleString()} ${text('records', 'রেকর্ড')}`
                    : text('No backups yet', 'এখনো কোনো ব্যাকআপ নেই')}
                </p>
              </div>
              <div className="rounded-lg border border-border bg-background/60 px-3 py-2.5">
                <p className="text-[11px] font-medium text-ink-500">
                  {text('Saved snapshots', 'সংরক্ষিত ব্যাকআপ')}
                </p>
                <p className="mt-0.5 text-[13px] font-medium text-ink">
                  {snapshots.length} {text('encrypted', 'এনক্রিপ্ট করা')}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                data-cloud-backup-create=""
                feedbackState={createFeedback.state}
                workingLabel={text('Encrypting backup…', 'ব্যাকআপ এনক্রিপ্ট হচ্ছে…')}
                successLabel={text('Backed up', 'ব্যাকআপ সম্পন্ন')}
                errorLabel={text('Retry backup', 'আবার চেষ্টা করুন')}
                onClick={() => void handleCreateBackup()}
              >
                <CloudUpload className="size-4" aria-hidden="true" />
                {text('Backup now', 'এখনই ব্যাকআপ নিন')}
              </Button>
              <Button
                variant="outline"
                disabled={refreshing || createFeedback.isWorking}
                onClick={() => void loadBackupState(true)}
              >
                <RefreshCw className={`size-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
                {text('Refresh list', 'তালিকা রিফ্রেশ করুন')}
              </Button>
            </div>

            {snapshots.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border p-3 text-xs text-ink-500">
                {text(
                  'No cloud backups saved yet. Click "Backup now" to store your first encrypted snapshot.',
                  'এখনো কোনো ক্লাউড ব্যাকআপ সংরক্ষিত হয়নি। প্রথম এনক্রিপ্ট করা ব্যাকআপ নিতে "এখনই ব্যাকআপ নিন" ক্লিক করুন।',
                )}
              </p>
            ) : (
              <div className="divide-y divide-border overflow-hidden rounded-lg border border-border">
                {snapshots.slice(0, 10).map((item, idx) => {
                  const verified = verifiedMap[item.snapshotId];
                  const isFlashing = flashedId === item.snapshotId;
                  return (
                    <div
                      key={item.snapshotId}
                      data-cloud-backup-row={item.snapshotId}
                      className={`flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 transition-colors duration-300 ${
                        isFlashing ? 'bg-success-bg/60' : 'bg-card'
                      }`}
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[13px] font-medium text-ink">
                            {formatBackupTimestamp(item.createdAtMs)}
                          </span>
                          {idx === 0 && (
                            <StatusBadge tone="teal">
                              {text('Latest', 'সর্বশেষ')}
                            </StatusBadge>
                          )}
                          {verified && (
                            <StatusBadge tone="success">
                              <CheckCircle2 className="size-3" aria-hidden="true" />
                              {text('Verified', 'যাচাইকৃত')}
                            </StatusBadge>
                          )}
                        </div>
                        <p className="text-[11px] text-ink-500">
                          {item.tableCount} {text('sections', 'বিভাগ')} · {item.totalRows.toLocaleString()}{' '}
                          {text('records', 'রেকর্ড')} · {formatBackupBytes(item.encryptedBytes)}
                          {item.plaintextSha256 ? ` · #${item.plaintextSha256.slice(0, 8)}` : ''}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          variant="outline"
                          disabled={verifyingId === item.snapshotId || downloadingId === item.snapshotId}
                          onClick={() => void handleVerifySnapshot(item.snapshotId)}
                        >
                          <ShieldCheck className="size-4" aria-hidden="true" />
                          {verifyingId === item.snapshotId
                            ? text('Verifying…', 'যাচাই হচ্ছে…')
                            : text('Verify', 'যাচাই করুন')}
                        </Button>
                        <Button
                          variant="outline"
                          disabled={downloadingId === item.snapshotId || verifyingId === item.snapshotId}
                          onClick={() => void handleDownloadSnapshot(item.snapshotId)}
                        >
                          <Download className="size-4" aria-hidden="true" />
                          {downloadingId === item.snapshotId
                            ? text('Downloading…', 'ডাউনলোড হচ্ছে…')
                            : text('Download', 'ডাউনলোড')}
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <p className="text-xs text-helper">
              {text(
                'Each backup is compressed, encrypted with per-shop AES-256-GCM protection, and isolated to your business. Active sign-in sessions and passwords are never exported.',
                'প্রতিটি ব্যাকআপ সংকুচিত ও দোকান-ভিত্তিক AES-256-GCM এনক্রিপশন দিয়ে সুরক্ষিত এবং শুধু আপনার ব্যবসার জন্য আলাদাভাবে সংরক্ষিত। সক্রিয় সেশন ও পাসওয়ার্ড কখনো ব্যাকআপে রাখা হয় না।',
              )}
            </p>
          </div>
        )}

        {error && (
          <p role="alert" className="rounded-lg bg-danger-bg p-3 text-sm text-danger">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="rounded-lg bg-success-bg p-3 text-sm text-success">
            {notice}
          </p>
        )}
      </SettingCard>
    </div>
  );
}
