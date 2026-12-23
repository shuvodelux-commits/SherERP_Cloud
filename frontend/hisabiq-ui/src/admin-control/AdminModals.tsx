import { useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { adminToast as toast } from './AdminToast';
import { Button, Field, Input, Modal, Notice, Select, Textarea } from './AdminUi';
import {
  createSaasSupportRequest,
  freezeShop,
  recoverOwnerGmail,
  setShopFeatureGrant,
  startSupportSessionOverride,
  unfreezeShop,
  type SaasFeatureGrantItem,
} from './adminApi';

const FEATURE_PRESETS = [
  { value: 'invoices.premium', label: 'invoices.premium — Premium Invoice Designs' },
  { value: 'pos.receipt_print', label: 'pos.receipt_print — POS Receipt Print Quota' },
  { value: 'reports.sales_summary', label: 'reports.sales_summary — Sales Summary Report' },
  { value: 'reports.stock', label: 'reports.stock — Stock & Valuation Report' },
  { value: 'reports.due', label: 'reports.due — Customer/Supplier Due Report' },
  { value: 'reports.profit', label: 'reports.profit — Profit & Margin Report' },
  { value: 'reports.daybook', label: 'reports.daybook — Day Book Ledger' },
  { value: 'reports.balance_sheet', label: 'reports.balance_sheet — Balance Sheet' },
  { value: 'sms.gateway', label: 'sms.gateway — Automated SMS Gateway' },
  { value: 'backup.r2', label: 'backup.r2 — Automated R2 Cloud Backup' },
];

export function FeatureQuotaEditorModal({
  shopId,
  businessName,
  initialGrant,
  onClose,
  onSaved,
}: {
  shopId: string;
  businessName: string;
  initialGrant?: SaasFeatureGrantItem | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [featureKey, setFeatureKey] = useState(initialGrant?.featureKey || 'pos.receipt_print');
  const [customKey, setCustomKey] = useState('');
  const [enabled, setEnabled] = useState(initialGrant ? initialGrant.enabled : true);
  const [grantType, setGrantType] = useState<'GRANT' | 'TRIAL' | 'PLAN'>(
    (initialGrant?.grantType as 'GRANT' | 'TRIAL' | 'PLAN') || 'GRANT',
  );
  const [days, setDays] = useState('');
  const [usagePeriod, setUsagePeriod] = useState<'NONE' | 'LIFETIME' | 'MONTHLY' | 'DAILY'>(
    initialGrant?.usagePeriod || 'NONE',
  );
  const [usageLimit, setUsageLimit] = useState(
    initialGrant?.usageLimit != null ? String(initialGrant.usageLimit) : '',
  );
  const [resetUsage, setResetUsage] = useState(false);
  const [reason, setReason] = useState(initialGrant?.reason || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    setError('');
    const resolvedKey = customKey.trim().toLowerCase() || featureKey;
    if (!/^[a-z][a-z0-9_]{1,24}\.[a-z][a-z0-9_]{1,36}$/.test(resolvedKey)) {
      setError('Feature key must look like namespace.feature (e.g. reports.profit or pos.receipt_print).');
      return;
    }
    const parsedLimit = usageLimit.trim() === '' ? null : Number(usageLimit.trim());
    if (parsedLimit !== null && (!Number.isSafeInteger(parsedLimit) || parsedLimit < 0)) {
      setError('Usage limit must be a whole number >= 0.');
      return;
    }
    if (parsedLimit !== null && usagePeriod === 'NONE') {
      setError('Choose LIFETIME, MONTHLY, or DAILY when setting a usage limit.');
      return;
    }
    const parsedDays = days.trim() === '' ? null : Number(days.trim());
    setBusy(true);
    try {
      const res = await setShopFeatureGrant({
        shopId,
        featureKey: resolvedKey,
        enabled,
        grantType,
        days: parsedDays,
        usageLimit: enabled ? parsedLimit : null,
        usagePeriod: enabled ? usagePeriod : 'NONE',
        resetUsage,
        reason: reason.trim() || `${enabled ? 'Granted' : 'Revoked'} ${resolvedKey} via Control Center`,
      });
      if (!res.ok) {
        setError(res.error || 'Could not update feature grant.');
        return;
      }
      toast.success(`${enabled ? 'Saved' : 'Revoked'} ${resolvedKey} for ${businessName}`);
      await onSaved();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`Feature & Quota Override · ${businessName}`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button kind="primary" onClick={() => void submit()} disabled={busy}>
            {busy ? 'Saving…' : 'Save Feature Grant'}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-[13px]">
        <Field label="Feature / Report / Quota Key">
          <Select value={featureKey} onChange={setFeatureKey} options={FEATURE_PRESETS} />
        </Field>
        <Field label="Custom key (optional)" hint="Overrides dropdown when filled, e.g. reports.custom_export">
          <Input value={customKey} onChange={setCustomKey} placeholder="reports.profit" />
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Access State">
            <Select
              value={enabled ? 'ENABLE' : 'REVOKE'}
              onChange={(v) => setEnabled(v === 'ENABLE')}
              options={[
                { value: 'ENABLE', label: 'Enabled (Grant)' },
                { value: 'REVOKE', label: 'Disabled (Revoke)' },
              ]}
            />
          </Field>
          <Field label="Grant Type">
            <Select
              value={grantType}
              onChange={(v) => setGrantType(v as 'GRANT' | 'TRIAL' | 'PLAN')}
              options={['GRANT', 'TRIAL', 'PLAN']}
            />
          </Field>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Expiry Days (optional)" hint="Blank = no expiry">
            <Input type="number" min={1} value={days} onChange={setDays} placeholder="30" disabled={!enabled} />
          </Field>
          <Field label="Quota Period">
            <Select
              value={usagePeriod}
              onChange={(v) => setUsagePeriod(v as 'NONE' | 'LIFETIME' | 'MONTHLY' | 'DAILY')}
              options={['NONE', 'LIFETIME', 'MONTHLY', 'DAILY']}
              disabled={!enabled}
            />
          </Field>
          <Field label="Usage Limit" hint="1 unique invoice = 1 print">
            <Input
              type="number"
              min={0}
              value={usageLimit}
              onChange={setUsageLimit}
              placeholder="Unlimited"
              disabled={!enabled || usagePeriod === 'NONE'}
            />
          </Field>
        </div>
        <label className="flex items-center gap-2 text-xs text-ink-700">
          <input
            type="checkbox"
            checked={resetUsage}
            onChange={(e) => setResetUsage(e.target.checked)}
            className="size-4 rounded border-input accent-teal-600"
          />
          Reset current usage counter back to 0
        </label>
        <Field label="Audit Reason">
          <Textarea value={reason} onChange={setReason} placeholder="Why is this override being granted or revoked?" />
        </Field>
        {error && <p role="alert" className="rounded-lg bg-danger-bg px-3 py-2 text-xs text-danger">{error}</p>}
      </div>
    </Modal>
  );
}

export function TotpEmergencyOverrideModal({
  shopId,
  businessName,
  securityFrozen,
  onClose,
  onStarted,
}: {
  shopId: string;
  businessName: string;
  securityFrozen: boolean;
  onClose: () => void;
  onStarted: () => Promise<void>;
}) {
  const [totpCode, setTotpCode] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    setError('');
    const cleanCode = totpCode.trim();
    if (!/^[0-9]{6}$/.test(cleanCode)) {
      setError('Enter a valid live 6-digit Super Admin TOTP authenticator code.');
      return;
    }
    if (reason.trim().length < 8) {
      setError('Mandatory audit reason must be at least 8 characters.');
      return;
    }
    setBusy(true);
    try {
      const res = await startSupportSessionOverride({
        shopId,
        totpCode: cleanCode,
        reason: reason.trim(),
      });
      if (!res.ok) {
        setError(res.error || 'TOTP emergency override was denied.');
        return;
      }
      toast.success(`Emergency override support session started for ${businessName} (10m default, max 60m).`);
      await onStarted();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Super Admin TOTP Emergency Override"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button kind="danger" onClick={() => void submit()} disabled={busy}>
            {busy ? 'Verifying TOTP…' : 'Verify & Start 10m Override'}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-[13px]">
        <div className="flex items-start gap-2.5 rounded-lg border border-danger/30 bg-danger-bg p-3 text-xs text-danger">
          <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <div>
            <p className="font-semibold">Audited Emergency Access · {businessName}</p>
            <p className="mt-0.5">
              Requires your live 6-digit Super Admin TOTP code. Works even when a shop is security-frozen
              {securityFrozen ? ' (currently frozen)' : ''}. Logged strictly to immutable platform audit (<code className="font-mono">owner_visible = 0</code>).
            </p>
          </div>
        </div>
        <Field label="Live 6-Digit Super Admin TOTP Code" hint="Each 30-second code can only be used once.">
          <Input
            value={totpCode}
            onChange={(v) => setTotpCode(v.replace(/[^0-9]/g, '').slice(0, 6))}
            placeholder="000000"
          />
        </Field>
        <Field label="Mandatory Incident Reason (8–250 chars)">
          <Textarea
            value={reason}
            onChange={setReason}
            placeholder="Describe the incident or security investigation requiring emergency override…"
          />
        </Field>
        {error && <p role="alert" className="rounded-lg bg-danger-bg px-3 py-2 text-xs text-danger">{error}</p>}
      </div>
    </Modal>
  );
}

export function SupportConsentRequestModal({
  shopId,
  businessName,
  onClose,
  onCreated,
}: {
  shopId: string;
  businessName: string;
  onClose: () => void;
  onCreated: () => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    setError('');
    if (reason.trim().length < 8) {
      setError('Reason must be at least 8 characters.');
      return;
    }
    setBusy(true);
    try {
      const res = await createSaasSupportRequest(shopId, reason.trim());
      if (!res.ok) {
        setError(res.error || 'Could not send support consent request.');
        return;
      }
      toast.success(`Owner consent request sent to ${businessName} (valid 30 minutes).`);
      await onCreated();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`Request Owner Support Consent · ${businessName}`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button kind="primary" onClick={() => void submit()} disabled={busy}>
            {busy ? 'Sending…' : 'Send 30-Min Consent Request'}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-[13px]">
        <Notice>
          The business owner sees this request in <code className="font-mono">/app/support</code> and can approve or decline within 30 minutes.
          Once approved, start a 10-minute audited session (extendable +10/+15m up to 60m).
        </Notice>
        <Field label="Support Reason (shown to owner, 8–250 chars)">
          <Textarea
            value={reason}
            onChange={setReason}
            placeholder="e.g. Inspecting sales return balance discrepancy reported by owner"
          />
        </Field>
        {error && <p role="alert" className="rounded-lg bg-danger-bg px-3 py-2 text-xs text-danger">{error}</p>}
      </div>
    </Modal>
  );
}

export function SecurityFreezeModal({
  shopId,
  businessName,
  currentlyFrozen,
  onClose,
  onDone,
}: {
  shopId: string;
  businessName: string;
  currentlyFrozen: boolean;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const [reason, setReason] = useState(
    currentlyFrozen ? 'Verified identity and re-enabled shop' : 'Suspicious login activity — security freeze',
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    setError('');
    setBusy(true);
    try {
      const res = currentlyFrozen
        ? await unfreezeShop(shopId, reason.trim() || 'Re-enabled by Super Admin')
        : await freezeShop(shopId, reason.trim() || 'Frozen by Super Admin');
      if (!res.ok) {
        setError(res.error || 'Could not update security freeze state.');
        return;
      }
      toast.success(currentlyFrozen ? `Unfroze ${businessName}` : `Security-froze ${businessName}`);
      await onDone();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={currentlyFrozen ? `Unfreeze Shop · ${businessName}` : `Security Freeze · ${businessName}`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button kind={currentlyFrozen ? 'primary' : 'danger'} onClick={() => void submit()} disabled={busy}>
            {busy ? 'Applying…' : currentlyFrozen ? 'Unfreeze Shop' : 'Security Freeze Now'}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-[13px]">
        <Notice>
          {currentlyFrozen
            ? 'Re-enables Owner and Staff sign-in for this shop while keeping immutable security audit history.'
            : 'Immediately fences active Shop D1 write grants, revokes Owner/Staff sessions, and blocks sign-in until unfrozen.'}
        </Notice>
        <Field label="Reason">
          <Textarea value={reason} onChange={setReason} />
        </Field>
        {error && <p role="alert" className="rounded-lg bg-danger-bg px-3 py-2 text-xs text-danger">{error}</p>}
      </div>
    </Modal>
  );
}

export function RecoverOwnerGmailModal({
  shopId,
  businessName,
  currentGmail,
  siblingCount,
  onClose,
  onDone,
}: {
  shopId: string;
  businessName: string;
  currentGmail: string;
  siblingCount: number;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const [newGmail, setNewGmail] = useState('');
  const [scope, setScope] = useState<'THIS_SHOP' | 'ALL_OWNER_SHOPS'>('THIS_SHOP');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    setError('');
    const cleanEmail = newGmail.trim().toLowerCase();
    if (!cleanEmail.endsWith('@gmail.com') || cleanEmail.length < 11) {
      setError('Enter a valid replacement @gmail.com address.');
      return;
    }
    if (reason.trim().length < 5) {
      setError('Provide a recovery reason (at least 5 characters).');
      return;
    }
    setBusy(true);
    try {
      const res = await recoverOwnerGmail({
        shopId,
        newGmail: cleanEmail,
        reason: reason.trim(),
        applyToAllOwnerShops: scope === 'ALL_OWNER_SHOPS',
      });
      if (!res.ok) {
        setError(res.error || 'Owner Gmail recovery failed.');
        return;
      }
      toast.success(
        scope === 'ALL_OWNER_SHOPS'
          ? `Recovered Owner Gmail to ${cleanEmail} across all owner shops.`
          : `Recovered Owner Gmail for ${businessName} to ${cleanEmail}.`,
      );
      await onDone();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`Recover Owner Gmail · ${businessName}`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button kind="danger" onClick={() => void submit()} disabled={busy}>
            {busy ? 'Recovering…' : 'Rotate Owner Gmail'}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-[13px]">
        <Notice>
          Current owner Gmail: <strong>{currentGmail || '—'}</strong>. Revokes all active Owner sessions, trusted devices,
          Quick-PINs, and fences Shop D1 write grants before arming subject re-enrollment.
        </Notice>
        <Field label="Replacement Owner Gmail">
          <Input type="email" value={newGmail} onChange={setNewGmail} placeholder="new.owner@gmail.com" />
        </Field>
        <Field
          label="Multi-Shop Recovery Scope"
          hint={
            siblingCount > 0
              ? `This owner account currently has ${siblingCount} sibling shop(s).`
              : 'Owner currently has 1 shop under this account.'
          }
        >
          <Select
            value={scope}
            onChange={(v) => setScope(v as 'THIS_SHOP' | 'ALL_OWNER_SHOPS')}
            options={[
              { value: 'THIS_SHOP', label: 'Only this shop (detach from other shops if multi-shop)' },
              { value: 'ALL_OWNER_SHOPS', label: 'All shops owned by this Gmail (rotate entire account)' },
            ]}
          />
        </Field>
        <Field label="Verification & Recovery Reason">
          <Textarea value={reason} onChange={setReason} placeholder="Phone/NID verified with business owner…" />
        </Field>
        {error && <p role="alert" className="rounded-lg bg-danger-bg px-3 py-2 text-xs text-danger">{error}</p>}
      </div>
    </Modal>
  );
}
