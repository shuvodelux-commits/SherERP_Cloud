/**
 * M15-W2: SUPER_ADMIN-Only Two-Stage Shop Delete, Restore & Pool D1 Purge Danger Zone (Issue #1196).
 *
 * Security & UX invariants:
 * - Hidden completely for non-SUPER_ADMIN operators.
 * - Stage 1 (Soft Delete): shows red billing warning + mandatory confirmation checkbox when
 *   `hasActivePaidSubscription || hasPendingPayments`; preserves sibling shops for multi-shop owners.
 * - Restore: available while `SOFT_DELETED`.
 * - Stage 2 (Permanent Purge & Pool D1 Recycle): disabled with Pilot Protected badge when `isPilotShop`
 *   is true; otherwise requires exact typed business name + live 6-digit Super Admin TOTP + audit reason.
 * - Strict CSP: zero inline `style={{...}}`.
 */
import { useState } from 'react';
import { AlertTriangle, RotateCcw, ShieldCheck, Trash2 } from 'lucide-react';
import { Badge, Button, Field, Input, Modal, Panel, Textarea } from '../AdminUi';
import { formatAdminDateTime } from '../adminApi';
import {
  purgeShop,
  restoreShop,
  softDeleteShop,
  type ShopDeleteWarnings,
  type ShopLifecycleInfo,
} from '../crmApi';
import { adminToast as toast } from '../AdminToast';

export function ShopDeleteDangerCard({
  shopId,
  businessName,
  bindingKey,
  lifecycle,
  deleteWarnings,
  isSuperAdmin,
  onMutated,
}: {
  readonly shopId: string;
  readonly businessName: string;
  readonly bindingKey: string | null;
  readonly lifecycle?: ShopLifecycleInfo;
  readonly deleteWarnings?: ShopDeleteWarnings;
  readonly isSuperAdmin: boolean;
  readonly onMutated: () => Promise<void>;
}) {
  const [softDeleteOpen, setSoftDeleteOpen] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [purgeOpen, setPurgeOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  // Soft delete form state
  const [deleteReason, setDeleteReason] = useState('');
  const [ackBilling, setAckBilling] = useState(false);

  // Restore form state
  const [restoreReason, setRestoreReason] = useState('');

  // Stage-2 Purge form state
  const [confirmName, setConfirmName] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [purgeReason, setPurgeReason] = useState('');

  if (!isSuperAdmin) return null;

  const state = lifecycle?.state ?? 'ACTIVE';
  const isPilot = lifecycle?.isPilotShop === true || bindingKey === 'PLATFORM_PILOT_DB';
  const canSoftDelete = lifecycle ? lifecycle.canSoftDelete : state === 'ACTIVE';
  const canRestore = lifecycle ? lifecycle.canRestore : state === 'SOFT_DELETED';
  const canPurge = lifecycle ? lifecycle.canPurge && !isPilot : state === 'SOFT_DELETED' && !isPilot;

  const hasBillingWarning = Boolean(
    deleteWarnings?.hasActivePaidSubscription || deleteWarnings?.hasPendingPayments,
  );

  const onConfirmSoftDelete = async () => {
    if (deleteReason.trim().length < 3) {
      toast.error('Please enter a delete reason (at least 3 characters).');
      return;
    }
    if (hasBillingWarning && !ackBilling) {
      toast.error('Confirm the active billing warning checkbox before soft deleting.');
      return;
    }
    setBusy(true);
    try {
      const res = await softDeleteShop({
        shopId,
        reason: deleteReason.trim(),
        ...(hasBillingWarning ? { acknowledgeBillingWarning: ackBilling } : {}),
      });
      if (!res.ok) {
        toast.error(res.error || 'Soft delete failed.');
        return;
      }
      toast.success(`Soft-deleted ${businessName}. Owner access revoked & Gmail/mobile unblocked for re-signup.`);
      setSoftDeleteOpen(false);
      setDeleteReason('');
      setAckBilling(false);
      await onMutated();
    } finally {
      setBusy(false);
    }
  };

  const onConfirmRestore = async () => {
    if (restoreReason.trim().length < 3) {
      toast.error('Please enter a restore reason (at least 3 characters).');
      return;
    }
    setBusy(true);
    try {
      const res = await restoreShop({ shopId, reason: restoreReason.trim() });
      if (!res.ok || !res.data) {
        toast.error(res.error || 'Restore failed.');
        return;
      }
      toast.success(
        res.data.restoredAsPlanFrozen
          ? `Restored ${businessName} as PLAN_FROZEN (plan shop limit reached).`
          : `Restored ${businessName} to ACTIVE.`,
      );
      setRestoreOpen(false);
      setRestoreReason('');
      await onMutated();
    } finally {
      setBusy(false);
    }
  };

  const onConfirmPurge = async () => {
    if (confirmName.trim() !== businessName.trim()) {
      toast.error('Typed shop name does not match exactly.');
      return;
    }
    if (!/^[0-9]{6}$/.test(totpCode.trim())) {
      toast.error('Enter a live 6-digit Super Admin TOTP code.');
      return;
    }
    if (purgeReason.trim().length < 3) {
      toast.error('Enter an audit reason for permanent purge.');
      return;
    }
    setBusy(true);
    try {
      const res = await purgeShop({
        shopId,
        confirmShopName: confirmName.trim(),
        totpCode: totpCode.trim(),
        reason: purgeReason.trim(),
      });
      if (!res.ok || !res.data) {
        toast.error(res.error || 'Permanent purge failed.');
        return;
      }
      toast.success(
        `Purged ${businessName} (${res.data.droppedTablesCount} tables dropped; ${res.data.releasedBindingKey || 'slot'} released).`,
      );
      setPurgeOpen(false);
      setConfirmName('');
      setTotpCode('');
      setPurgeReason('');
      await onMutated();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-shop-delete-danger-card="">
      <Panel
        title="Danger Zone · Two-Stage Shop Delete & Pool Recycle"
        subtitle="Super Admin only · নিরাপদ দোকান ডিলিট ও পুল রিসাইকেল (Audit & billing history remain immutable)"
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge
              tone={state === 'PURGED' ? 'danger' : state === 'SOFT_DELETED' ? 'warning' : 'success'}
              dot
            >
              {state}
            </Badge>
            {isPilot && (
              <Badge tone="info">
                <ShieldCheck className="size-3" aria-hidden="true" />
                Pilot Shop Protected
              </Badge>
            )}
          </div>
        }
      >
        <div className="space-y-3 text-xs">
          {state === 'SOFT_DELETED' && (
            <div className="rounded-lg border border-warning/40 bg-warning-bg px-3 py-2 text-warning">
              <p className="font-semibold">
                Stage 1 Soft-Deleted {lifecycle?.deletedAtMs ? `on ${formatAdminDateTime(lifecycle.deletedAtMs)}` : ''}
              </p>
              {lifecycle?.deleteReason && <p className="mt-0.5 text-ink">Reason: {lifecycle.deleteReason}</p>}
              <p className="mt-0.5 text-ink-600">
                Owner login is disabled and their Gmail/BD mobile can re-register. You can Restore now or proceed to Stage 2 Permanent Purge.
              </p>
            </div>
          )}

          {state === 'PURGED' && (
            <div className="rounded-lg border border-danger/30 bg-danger-bg px-3 py-2 text-danger">
              <p className="font-semibold">
                Permanently Purged {lifecycle?.purgedAtMs ? `on ${formatAdminDateTime(lifecycle.purgedAtMs)}` : ''}
              </p>
              <p className="mt-0.5 text-ink">
                Released Slot: <span className="font-mono">{lifecycle?.releasedBindingKey || '—'}</span> · Reason: {lifecycle?.purgeReason || '—'}
              </p>
              <p className="mt-0.5 text-ink-600">
                Irreversible. Reservation, invoices, payments, refunds, and audit logs remain preserved in Control D1.
              </p>
            </div>
          )}

          {isPilot && (
            <div className="flex items-start gap-2 rounded-lg border border-info/30 bg-info-bg px-3 py-2 text-info">
              <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>
                <strong>Pilot Shop Locked:</strong> <code className="font-mono">PLATFORM_PILOT_DB</code> is permanently protected from Stage-2 Purge to prevent accidental wipe of the founding pilot database.
              </span>
            </div>
          )}

          {deleteWarnings && state === 'ACTIVE' && (deleteWarnings.isMultiShopOwner || hasBillingWarning) && (
            <div className="rounded-lg border border-danger/30 bg-danger-bg px-3 py-2 text-danger">
              <p className="font-semibold">Pre-Delete Billing &amp; Sibling Check</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-ink">
                {deleteWarnings.hasActivePaidSubscription && (
                  <li>Owner account has an active paid subscription.</li>
                )}
                {deleteWarnings.hasPendingPayments && (
                  <li>{deleteWarnings.pendingPaymentCount} payment verification(s) still pending.</li>
                )}
                {deleteWarnings.isMultiShopOwner && (
                  <li>
                    Multi-shop owner: {deleteWarnings.remainingActiveSiblingShops} sibling shop(s) &amp; owner subscription will stay intact.
                  </li>
                )}
              </ul>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {canSoftDelete && (
              <button
                type="button"
                data-shop-soft-delete-btn=""
                disabled={busy}
                onClick={() => {
                  setDeleteReason('');
                  setAckBilling(false);
                  setSoftDeleteOpen(true);
                }}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-danger/40 bg-card px-3 text-xs font-semibold text-danger transition-colors hover:bg-danger-bg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger disabled:opacity-50"
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                Stage 1: Soft Delete Shop
              </button>
            )}

            {canRestore && (
              <Button
                kind="primary"
                disabled={busy}
                onClick={() => {
                  setRestoreReason('');
                  setRestoreOpen(true);
                }}
              >
                <RotateCcw className="size-3.5" aria-hidden="true" />
                Restore Shop
              </Button>
            )}

            {state === 'SOFT_DELETED' && (
              <button
                type="button"
                data-shop-purge-btn=""
                disabled={busy || !canPurge}
                title={isPilot ? 'Pilot shop purge is forbidden' : 'Permanently wipe Shop D1 and recycle pool slot'}
                onClick={() => {
                  setConfirmName('');
                  setTotpCode('');
                  setPurgeReason('');
                  setPurgeOpen(true);
                }}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-danger px-3 text-xs font-semibold text-white transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger disabled:cursor-not-allowed disabled:opacity-45"
              >
                <AlertTriangle className="size-3.5" aria-hidden="true" />
                {isPilot ? 'Purge Locked (Pilot Shop)' : 'Stage 2: Permanent Purge & Recycle Slot'}
              </button>
            )}
          </div>
        </div>
      </Panel>

      {/* Stage 1: Soft Delete Modal */}
      {softDeleteOpen && (
        <Modal
          title={`Stage 1 Soft Delete · ${businessName}`}
          onClose={() => setSoftDeleteOpen(false)}
          footer={
            <>
              <Button onClick={() => setSoftDeleteOpen(false)}>Cancel</Button>
              <Button
                kind="danger"
                disabled={busy || deleteReason.trim().length < 3 || (hasBillingWarning && !ackBilling)}
                onClick={() => void onConfirmSoftDelete()}
              >
                {busy ? 'Deleting…' : 'Confirm Soft Delete'}
              </Button>
            </>
          }
        >
          <div className="space-y-3 text-xs" data-shop-soft-delete-modal="">
            <p className="text-ink-600">
              Revokes Owner/Staff sessions, disables login (<code className="font-mono">enabled = 0</code>), and unblocks this Gmail/BD mobile for new signup. Reversible via <strong>Restore</strong> until Stage 2 Purge.
            </p>

            {hasBillingWarning && (
              <div className="rounded-lg border border-danger/40 bg-danger-bg p-3 text-danger">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <div className="space-y-1">
                    <p className="font-semibold">Active Billing / Pending Payment Warning</p>
                    <p className="text-ink">
                      {deleteWarnings?.hasActivePaidSubscription && 'This owner has an active paid subscription. '}
                      {deleteWarnings?.hasPendingPayments && `${deleteWarnings.pendingPaymentCount} pending payment proof(s) exist. `}
                      {deleteWarnings?.isMultiShopOwner
                        ? `Sibling shops (${deleteWarnings.remainingActiveSiblingShops}) and owner subscription will be preserved.`
                        : 'Since this is the owner’s only active shop, their subscription will be marked CANCELLED.'}
                    </p>
                  </div>
                </div>
                <label className="mt-2.5 flex cursor-pointer items-center gap-2 font-medium text-ink">
                  <input
                    type="checkbox"
                    data-shop-billing-ack-checkbox=""
                    checked={ackBilling}
                    onChange={(e) => setAckBilling(e.target.checked)}
                    className="size-4 rounded border-danger text-danger focus:ring-danger"
                  />
                  <span>I acknowledge the active paid subscription / pending payment warning</span>
                </label>
              </div>
            )}

            <Field label="Audit Reason (3–250 chars) · ডিলিট করার কারণ">
              <textarea
                data-shop-delete-reason=""
                value={deleteReason}
                onChange={(e) => setDeleteReason(e.target.value)}
                rows={3}
                placeholder="e.g. Test shop cleanup or owner requested closure"
                className="w-full rounded-lg border border-input bg-card p-2.5 text-[13px] text-ink outline-none transition focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20"
              />
            </Field>
          </div>
        </Modal>
      )}

      {/* Restore Modal */}
      {restoreOpen && (
        <Modal
          title={`Restore Shop · ${businessName}`}
          onClose={() => setRestoreOpen(false)}
          footer={
            <>
              <Button onClick={() => setRestoreOpen(false)}>Cancel</Button>
              <Button
                kind="primary"
                disabled={busy || restoreReason.trim().length < 3}
                onClick={() => void onConfirmRestore()}
              >
                {busy ? 'Restoring…' : 'Confirm Restore'}
              </Button>
            </>
          }
        >
          <div className="space-y-3 text-xs">
            <p className="text-ink-600">
              Re-enables Owner access and moves <code className="font-mono">saas_shop_lifecycle</code> back to <strong>ACTIVE</strong>. If the owner’s plan shop limit is full, the shop restores as <code className="font-mono">PLAN_FROZEN</code>.
            </p>
            <Field label="Restore Reason (3–250 chars)">
              <Textarea
                value={restoreReason}
                onChange={setRestoreReason}
                placeholder="e.g. Owner requested reactivation"
              />
            </Field>
          </div>
        </Modal>
      )}

      {/* Stage 2: Permanent Purge & Pool D1 Recycle Modal */}
      {purgeOpen && (
        <Modal
          title={`Stage 2 Permanent Purge · ${businessName}`}
          onClose={() => setPurgeOpen(false)}
          footer={
            <>
              <Button onClick={() => setPurgeOpen(false)}>Cancel</Button>
              <Button
                kind="danger"
                disabled={
                  busy ||
                  confirmName.trim() !== businessName.trim() ||
                  !/^[0-9]{6}$/.test(totpCode.trim()) ||
                  purgeReason.trim().length < 3
                }
                onClick={() => void onConfirmPurge()}
              >
                {busy ? 'Purging…' : 'Confirm Permanent Purge'}
              </Button>
            </>
          }
        >
          <div className="space-y-3 text-xs" data-shop-purge-modal="">
            <div className="rounded-lg border border-danger/40 bg-danger-bg p-3 text-danger">
              <p className="font-semibold">Irreversible Pool D1 Wipe ({bindingKey || 'Pool Slot'})</p>
              <p className="mt-0.5 text-ink">
                Drops all tables &amp; triggers in <code className="font-mono">{bindingKey || 'assigned pool D1'}</code> and releases the binding slot for a future tenant. Control D1 invoices, payments, refunds, and audit trail remain 100% immutable.
              </p>
            </div>

            <Field label={`Type exact business name ("${businessName}") to confirm`}>
              <input
                type="text"
                data-shop-purge-name=""
                value={confirmName}
                onChange={(e) => setConfirmName(e.target.value)}
                placeholder={businessName}
                className="h-9 w-full rounded-lg border border-input bg-card px-2.5 text-[13px] text-ink outline-none transition focus:border-danger focus:ring-2 focus:ring-danger/20"
              />
            </Field>

            <Field label="Live 6-Digit Super Admin TOTP Code (cross-surface replay fenced)">
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                data-shop-purge-totp=""
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                placeholder="000000"
                className="h-9 w-full rounded-lg border border-input bg-card px-2.5 font-mono text-[13px] text-ink outline-none transition focus:border-danger focus:ring-2 focus:ring-danger/20"
              />
            </Field>

            <Field label="Audit Reason (3–250 chars)">
              <textarea
                data-shop-purge-reason=""
                value={purgeReason}
                onChange={(e) => setPurgeReason(e.target.value)}
                rows={2}
                placeholder="e.g. Recycle SHOP_POOL_01 after test period"
                className="w-full rounded-lg border border-input bg-card p-2.5 text-[13px] text-ink outline-none transition focus:border-danger focus:ring-2 focus:ring-danger/20"
              />
            </Field>
          </div>
        </Modal>
      )}
    </div>
  );
}
