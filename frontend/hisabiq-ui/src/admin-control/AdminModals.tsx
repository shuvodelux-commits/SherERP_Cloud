import { useEffect, useState } from 'react';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import { adminToast as toast } from './AdminToast';
import { Badge, Button, Field, Input, Modal, Notice, Select, Textarea } from './AdminUi';
import {
  createSaasSupportRequest,
  freezeShop,
  readSupportSafeConfig,
  recoverOwnerGmail,
  setShopFeatureGrant,
  startSupportSessionOverride,
  unfreezeShop,
  updateSupportSafeConfig,
  type SaasFeatureGrantItem,
  type SupportSafeConfigReadResponse,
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

const SAFE_CONFIG_OPTIONS = [
  { value: 'HisabIQ Table Preferences v1', label: 'Table Column & View Preferences' },
  { value: 'HisabIQ Dashboard Layout v1', label: 'Dashboard Layout (Widget Visibility)' },
  { value: 'HisabIQ Business Profile v1', label: 'Business Profile Display Defaults' },
  { value: 'HisabIQ Invoice Studio v1', label: 'Invoice Studio Layout (v1)' },
  { value: 'HisabIQ Invoice Design v2', label: 'Invoice Design Layout (v2)' },
  { value: 'Shop Name', label: 'Display · Shop Name' },
  { value: 'Shop Address', label: 'Display · Shop Address' },
  { value: 'Shop Phone', label: 'Display · Shop Phone' },
  { value: 'Receipt Footer', label: 'Display · Receipt Footer' },
  { value: 'Invoice Footer', label: 'Display · Invoice Footer' },
  { value: 'Language', label: 'Display · Language' },
  { value: 'Theme', label: 'Display · Theme' },
];

const TABLE_PRESET_COLUMNS: Record<string, readonly string[]> = {
  sales: ['invoice', 'customer', 'items', 'total', 'profit', 'paid', 'due', 'payment', 'status'],
  products: ['index', 'product', 'category', 'stock', 'stockValue', 'unit', 'purchase', 'selling', 'status'],
  purchases: ['billNo', 'supplier', 'items', 'total', 'paid', 'due', 'status'],
  parties: ['name', 'phone', 'roles', 'receivable', 'payable', 'status'],
};

const DASHBOARD_WIDGET_LABELS: readonly { readonly id: string; readonly label: string }[] = [
  { id: 'today-sales', label: 'Today Sales' },
  { id: 'receivable', label: 'Customer Receivable' },
  { id: 'payable', label: 'Supplier Payable' },
  { id: 'cash', label: 'Cash Position' },
  { id: 'gross-profit', label: 'Gross Profit' },
  { id: 'low-stock', label: 'Low Stock Alerts' },
  { id: 'sales-trend', label: 'Sales Trend Chart' },
  { id: 'cashflow', label: 'Cashflow Chart' },
  { id: 'recent-sales', label: 'Recent Sales' },
  { id: 'dues', label: 'Due Summary' },
];

const BUSINESS_CATEGORIES = [
  'Hardware & Sanitary',
  'Electronics & Mobile',
  'Fabric & Cloth Shop',
  'Garments & Fashion',
  'Grocery / Super Shop',
  'Pharmacy & Medicine',
  'Tiles & Ceramics',
  'Cosmetics & Stationery',
  'Computer & IT',
  'Furniture & Timber',
  'Auto Parts & Workshop',
  'Restaurant / Bakery & Sweets',
  'Agro & Feed',
  'Wholesale / Trading',
  'Other',
];

const DEFAULT_UNITS = ['Pcs', 'Gira', 'Gaj', 'Meter', 'Strip', 'Box', 'Kg', 'Ft', 'Sqft', 'Bag', 'Coil', 'Pair', 'Dozen', 'Pack', 'L'];

const INVOICE_STUDIO_FLAGS = [
  'business', 'customer', 'sku', 'discount', 'payments', 'due', 'words', 'signature', 'warranty',
] as const;

const INVOICE_V2_FLAGS = [
  'logo', 'businessInfo', 'customer', 'phone', 'address', 'sku', 'discount',
  'payments', 'due', 'amountWords', 'signatures', 'serial', 'warranty', 'servedBy', 'terms',
] as const;

interface TablePrefEntryState {
  visibleColumns: Record<string, boolean>;
  density: 'compact' | 'comfortable' | 'spacious';
  compactMode: boolean;
}

export function AssistedSafeConfigModal({
  shopId,
  sessionId,
  businessName,
  accessMode,
  onClose,
  onSaved,
}: {
  shopId: string;
  sessionId: string;
  businessName: string;
  accessMode: 'OWNER_APPROVED' | 'SUPER_ADMIN_TOTP_OVERRIDE';
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [loading, setLoading] = useState(true);
  const [snapshot, setSnapshot] = useState<SupportSafeConfigReadResponse | null>(null);
  const [configKey, setConfigKey] = useState('HisabIQ Table Preferences v1');
  const [scalarValue, setScalarValue] = useState('');

  // Table preferences state
  const [tableId, setTableId] = useState('sales');
  const [tablePrefsMap, setTablePrefsMap] = useState<Record<string, TablePrefEntryState>>({
    sales: {
      visibleColumns: Object.fromEntries(TABLE_PRESET_COLUMNS.sales.map((c) => [c, true])),
      density: 'comfortable',
      compactMode: false,
    },
    products: {
      visibleColumns: Object.fromEntries(TABLE_PRESET_COLUMNS.products.map((c) => [c, true])),
      density: 'comfortable',
      compactMode: false,
    },
  });

  // Dashboard layout state
  const [dashboardWidgets, setDashboardWidgets] = useState<{ id: string; visible: boolean }[]>(
    DASHBOARD_WIDGET_LABELS.map((w) => ({ id: w.id, visible: true })),
  );

  // Business profile display state
  const [businessCategory, setBusinessCategory] = useState('Other');
  const [defaultUnit, setDefaultUnit] = useState('Pcs');
  const [allocation, setAllocation] = useState<'FIFO' | 'FEFO'>('FIFO');
  const [serialMode, setSerialMode] = useState<'Off' | 'Optional' | 'Required'>('Off');
  const [tileByDefault, setTileByDefault] = useState(false);

  // Invoice Studio v1 state
  const [studioTemplate, setStudioTemplate] = useState<'Standard' | 'Classic' | 'Compact'>('Standard');
  const [studioPaper, setStudioPaper] = useState<'A4' | '80 mm' | '58 mm' | 'Business Pad'>('A4');
  const [studioLang, setStudioLang] = useState<'English' | 'English + বাংলা' | 'Bangla'>('English + বাংলা');
  const [studioChecks, setStudioChecks] = useState<Record<string, boolean>>(
    Object.fromEntries(INVOICE_STUDIO_FLAGS.map((f) => [f, true])),
  );

  // Invoice Design v2 state
  const [v2Design, setV2Design] = useState('standard');
  const [v2Paper, setV2Paper] = useState('a4');
  const [v2Lang, setV2Lang] = useState('mixed');
  const [v2Accent, setV2Accent] = useState('#0d7c74');
  const [v2PadOffset, setV2PadOffset] = useState('30');
  const [v2Footer, setV2Footer] = useState('');
  const [v2Content, setV2Content] = useState<Record<string, boolean>>(
    Object.fromEntries(INVOICE_V2_FLAGS.map((f) => [f, true])),
  );

  // Step-up TOTP + mandatory audit reason
  const [reason, setReason] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    void readSupportSafeConfig(shopId, sessionId).then((res) => {
      if (!active) return;
      if (!res.ok || !res.data) {
        setError(res.error || 'Could not load non-financial shop settings.');
        setLoading(false);
        return;
      }
      const data = res.data;
      setSnapshot(data);
      const cfgs = data.configs || {};

      // Hydrate table preferences
      const rawTablePrefs = cfgs['HisabIQ Table Preferences v1'] as
        | { tables?: Record<string, Partial<TablePrefEntryState>> }
        | null;
      if (rawTablePrefs?.tables && typeof rawTablePrefs.tables === 'object') {
        const nextMap: Record<string, TablePrefEntryState> = {};
        for (const tid of Object.keys(TABLE_PRESET_COLUMNS)) {
          const existing = rawTablePrefs.tables[tid];
          nextMap[tid] = {
            visibleColumns: {
              ...Object.fromEntries(TABLE_PRESET_COLUMNS[tid].map((c) => [c, true])),
              ...(existing?.visibleColumns || {}),
            },
            density: (existing?.density as 'compact' | 'comfortable' | 'spacious') || 'comfortable',
            compactMode: Boolean(existing?.compactMode),
          };
        }
        setTablePrefsMap(nextMap);
      }

      // Hydrate dashboard layout
      const rawDash = cfgs['HisabIQ Dashboard Layout v1'];
      if (Array.isArray(rawDash) && rawDash.length > 0) {
        const byId = new Map<string, boolean>();
        for (const item of rawDash) {
          if (item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string') {
            byId.set((item as { id: string }).id, Boolean((item as { visible?: unknown }).visible));
          }
        }
        setDashboardWidgets(
          DASHBOARD_WIDGET_LABELS.map((w) => ({ id: w.id, visible: byId.get(w.id) ?? true })),
        );
      }

      // Hydrate business profile
      const rawProf = cfgs['HisabIQ Business Profile v1'] as
        | { businessCategory?: string; products?: Record<string, unknown> }
        | null;
      if (rawProf && typeof rawProf === 'object') {
        if (typeof rawProf.businessCategory === 'string') setBusinessCategory(rawProf.businessCategory);
        if (rawProf.products && typeof rawProf.products === 'object') {
          if (typeof rawProf.products.defaultUnit === 'string') setDefaultUnit(rawProf.products.defaultUnit);
          if (rawProf.products.allocation === 'FIFO' || rawProf.products.allocation === 'FEFO') {
            setAllocation(rawProf.products.allocation);
          }
          if (
            rawProf.products.serial === 'Off' ||
            rawProf.products.serial === 'Optional' ||
            rawProf.products.serial === 'Required'
          ) {
            setSerialMode(rawProf.products.serial);
          }
          setTileByDefault(Boolean(rawProf.products.tileByDefault));
        }
      }

      // Hydrate Invoice Studio v1
      const rawStudio = cfgs['HisabIQ Invoice Studio v1'] as Record<string, unknown> | null;
      if (rawStudio && typeof rawStudio === 'object') {
        if (rawStudio.template === 'Standard' || rawStudio.template === 'Classic' || rawStudio.template === 'Compact') {
          setStudioTemplate(rawStudio.template);
        }
        if (
          rawStudio.paper === 'A4' ||
          rawStudio.paper === '80 mm' ||
          rawStudio.paper === '58 mm' ||
          rawStudio.paper === 'Business Pad'
        ) {
          setStudioPaper(rawStudio.paper);
        }
        if (
          rawStudio.language === 'English' ||
          rawStudio.language === 'English + বাংলা' ||
          rawStudio.language === 'Bangla'
        ) {
          setStudioLang(rawStudio.language);
        }
        if (rawStudio.checks && typeof rawStudio.checks === 'object') {
          const rec = rawStudio.checks as Record<string, unknown>;
          setStudioChecks(
            Object.fromEntries(INVOICE_STUDIO_FLAGS.map((f) => [f, rec[f] !== false])),
          );
        }
      }

      // Hydrate Invoice Design v2
      const rawV2 = cfgs['HisabIQ Invoice Design v2'] as Record<string, unknown> | null;
      if (rawV2 && typeof rawV2 === 'object') {
        if (typeof rawV2.design === 'string') setV2Design(rawV2.design);
        if (typeof rawV2.paper === 'string') setV2Paper(rawV2.paper);
        if (typeof rawV2.lang === 'string') setV2Lang(rawV2.lang);
        if (typeof rawV2.accent === 'string') setV2Accent(rawV2.accent);
        if (rawV2.padOffset !== undefined) setV2PadOffset(String(rawV2.padOffset));
        if (typeof rawV2.footer === 'string') setV2Footer(rawV2.footer);
        if (rawV2.content && typeof rawV2.content === 'object') {
          const rec = rawV2.content as Record<string, unknown>;
          setV2Content(
            Object.fromEntries(INVOICE_V2_FLAGS.map((f) => [f, rec[f] !== false])),
          );
        }
      }

      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [shopId, sessionId]);

  const onSelectKey = (nextKey: string) => {
    setConfigKey(nextKey);
    setError('');
    const current = snapshot?.configs?.[nextKey];
    if (typeof current === 'string') {
      setScalarValue(current);
    } else if (nextKey === 'Language') {
      setScalarValue('en');
    } else if (nextKey === 'Theme') {
      setScalarValue('light');
    } else {
      setScalarValue('');
    }
  };

  const currentTablePref: TablePrefEntryState = tablePrefsMap[tableId] || {
    visibleColumns: Object.fromEntries((TABLE_PRESET_COLUMNS[tableId] || ['name', 'status']).map((c) => [c, true])),
    density: 'comfortable',
    compactMode: false,
  };

  const updateCurrentTablePref = (patch: Partial<TablePrefEntryState>) => {
    setTablePrefsMap((prev) => ({
      ...prev,
      [tableId]: {
        ...currentTablePref,
        ...patch,
      },
    }));
  };

  const buildPayloadValue = (): unknown => {
    if (configKey === 'HisabIQ Table Preferences v1') {
      return { version: 1, tables: tablePrefsMap };
    }
    if (configKey === 'HisabIQ Dashboard Layout v1') {
      return dashboardWidgets;
    }
    if (configKey === 'HisabIQ Business Profile v1') {
      return {
        businessCategory,
        products: {
          defaultUnit,
          allocation,
          serial: serialMode,
          tileByDefault,
        },
      };
    }
    if (configKey === 'HisabIQ Invoice Studio v1') {
      return {
        template: studioTemplate,
        paper: studioPaper,
        language: studioLang,
        checks: studioChecks,
      };
    }
    if (configKey === 'HisabIQ Invoice Design v2') {
      return {
        design: v2Design,
        paper: v2Paper,
        lang: v2Lang,
        accent: v2Accent,
        padOffset: Number(v2PadOffset || 30),
        footer: v2Footer,
        content: v2Content,
      };
    }
    return scalarValue;
  };

  const submit = async () => {
    setError('');
    const cleanCode = totpCode.trim();
    if (!/^[0-9]{6}$/.test(cleanCode)) {
      setError('Enter a live 6-digit Super Admin TOTP authenticator code.');
      return;
    }
    if (reason.trim().length < 8) {
      setError('Mandatory audit reason must be 8–250 characters.');
      return;
    }
    setBusy(true);
    try {
      const res = await updateSupportSafeConfig({
        shopId,
        sessionId,
        configKey,
        value: buildPayloadValue(),
        reason: reason.trim(),
        totpCode: cleanCode,
      });
      if (!res.ok) {
        setError(res.error || 'Assisted non-financial config edit failed.');
        return;
      }
      toast.success(`Saved non-financial config "${configKey}" for ${businessName}.`);
      setTotpCode('');
      await onSaved();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const isScalarKey = ![
    'HisabIQ Table Preferences v1',
    'HisabIQ Dashboard Layout v1',
    'HisabIQ Business Profile v1',
    'HisabIQ Invoice Studio v1',
    'HisabIQ Invoice Design v2',
  ].includes(configKey);

  return (
    <Modal
      title={`Assisted Safe Config Edit · ${businessName}`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button kind="primary" onClick={() => void submit()} disabled={busy || loading || !snapshot}>
            {busy ? 'Saving…' : 'Verify & Save'}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-[13px]" data-assisted-safe-config-modal="">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning-bg px-3 py-2 text-xs text-warning">
          <div className="flex items-center gap-1.5 font-semibold">
            <ShieldCheck className="size-4 shrink-0" aria-hidden="true" />
            <span>Non-financial config only · Zero financial edits · Zero delete</span>
          </div>
          <Badge tone={accessMode === 'SUPER_ADMIN_TOTP_OVERRIDE' ? 'danger' : 'teal'}>
            {accessMode === 'SUPER_ADMIN_TOTP_OVERRIDE' ? 'TOTP Override' : 'Owner Approved'}
          </Badge>
        </div>

        <Notice>
          Safe Config Only · No financial edits · No delete permission. Only allowlisted display,
          invoice layout, dashboard layout, and table column preferences can be edited here.
        </Notice>

        {loading ? (
          <div className="space-y-2 py-2" aria-busy="true">
            <div className="h-9 animate-pulse rounded-lg bg-ink-50" />
            <div className="h-24 animate-pulse rounded-lg bg-ink-50" />
          </div>
        ) : snapshot ? (
          <>
            <Field label="Allowlisted Non-Financial Setting">
              <Select value={configKey} onChange={onSelectKey} options={SAFE_CONFIG_OPTIONS} />
            </Field>

            {configKey === 'HisabIQ Table Preferences v1' && (
              <div className="space-y-3 rounded-lg border border-ink-100 p-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Table View">
                    <Select
                      value={tableId}
                      onChange={setTableId}
                      options={Object.keys(TABLE_PRESET_COLUMNS)}
                    />
                  </Field>
                  <Field label="Row Density">
                    <Select
                      value={currentTablePref.density}
                      onChange={(v) =>
                        updateCurrentTablePref({ density: v as 'compact' | 'comfortable' | 'spacious' })
                      }
                      options={['compact', 'comfortable', 'spacious']}
                    />
                  </Field>
                </div>
                <label className="flex items-center gap-2 text-xs text-ink-700">
                  <input
                    type="checkbox"
                    checked={currentTablePref.compactMode}
                    onChange={(e) => updateCurrentTablePref({ compactMode: e.target.checked })}
                    className="size-4 rounded border-input accent-teal-600"
                  />
                  Enable compact table view mode
                </label>
                <div>
                  <p className="mb-1.5 text-xs font-medium text-ink-700">Visible Columns ({tableId})</p>
                  <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                    {(TABLE_PRESET_COLUMNS[tableId] || []).map((col) => (
                      <label key={col} className="flex items-center gap-1.5 text-xs text-ink">
                        <input
                          type="checkbox"
                          checked={currentTablePref.visibleColumns[col] !== false}
                          onChange={(e) =>
                            updateCurrentTablePref({
                              visibleColumns: {
                                ...currentTablePref.visibleColumns,
                                [col]: e.target.checked,
                              },
                            })
                          }
                          className="size-3.5 rounded border-input accent-teal-600"
                        />
                        <span className="truncate font-mono text-[11px]">{col}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {configKey === 'HisabIQ Dashboard Layout v1' && (
              <div className="rounded-lg border border-ink-100 p-3">
                <p className="mb-2 text-xs font-medium text-ink-700">Dashboard Cards Visibility</p>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {dashboardWidgets.map((w, idx) => {
                    const meta = DASHBOARD_WIDGET_LABELS.find((item) => item.id === w.id);
                    return (
                      <label key={w.id} className="flex items-center gap-2 text-xs text-ink">
                        <input
                          type="checkbox"
                          checked={w.visible}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setDashboardWidgets((prev) =>
                              prev.map((row, i) => (i === idx ? { ...row, visible: checked } : row)),
                            );
                          }}
                          className="size-3.5 rounded border-input accent-teal-600"
                        />
                        <span>{meta?.label || w.id}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {configKey === 'HisabIQ Business Profile v1' && (
              <div className="space-y-3 rounded-lg border border-ink-100 p-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Business Category">
                    <Select value={businessCategory} onChange={setBusinessCategory} options={BUSINESS_CATEGORIES} />
                  </Field>
                  <Field label="Default Unit">
                    <Select value={defaultUnit} onChange={setDefaultUnit} options={DEFAULT_UNITS} />
                  </Field>
                  <Field label="Lot Allocation Display">
                    <Select
                      value={allocation}
                      onChange={(v) => setAllocation(v as 'FIFO' | 'FEFO')}
                      options={['FIFO', 'FEFO']}
                    />
                  </Field>
                  <Field label="Serial Mode">
                    <Select
                      value={serialMode}
                      onChange={(v) => setSerialMode(v as 'Off' | 'Optional' | 'Required')}
                      options={['Off', 'Optional', 'Required']}
                    />
                  </Field>
                </div>
                <label className="flex items-center gap-2 text-xs text-ink-700">
                  <input
                    type="checkbox"
                    checked={tileByDefault}
                    onChange={(e) => setTileByDefault(e.target.checked)}
                    className="size-4 rounded border-input accent-teal-600"
                  />
                  Tiles mode enabled by default for new products
                </label>
              </div>
            )}

            {configKey === 'HisabIQ Invoice Studio v1' && (
              <div className="space-y-3 rounded-lg border border-ink-100 p-3">
                {!snapshot.premiumInvoiceUnlocked && (
                  <p className="text-[11px] text-warning">
                    Note: <code className="font-mono">invoices.premium</code> is not granted; Classic, Compact, and Business Pad require an active entitlement grant.
                  </p>
                )}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <Field label="Template">
                    <Select
                      value={studioTemplate}
                      onChange={(v) => setStudioTemplate(v as 'Standard' | 'Classic' | 'Compact')}
                      options={['Standard', 'Classic', 'Compact']}
                    />
                  </Field>
                  <Field label="Paper">
                    <Select
                      value={studioPaper}
                      onChange={(v) => setStudioPaper(v as 'A4' | '80 mm' | '58 mm' | 'Business Pad')}
                      options={['A4', '80 mm', '58 mm', 'Business Pad']}
                    />
                  </Field>
                  <Field label="Language">
                    <Select
                      value={studioLang}
                      onChange={(v) => setStudioLang(v as 'English' | 'English + বাংলা' | 'Bangla')}
                      options={['English', 'English + বাংলা', 'Bangla']}
                    />
                  </Field>
                </div>
              </div>
            )}

            {configKey === 'HisabIQ Invoice Design v2' && (
              <div className="space-y-3 rounded-lg border border-ink-100 p-3">
                {!snapshot.premiumInvoiceUnlocked && (
                  <p className="text-[11px] text-warning">
                    Note: <code className="font-mono">invoices.premium</code> is not granted; only standard design, non-pad paper, and default teal accent are permitted.
                  </p>
                )}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <Field label="Design">
                    <Select value={v2Design} onChange={setV2Design} options={['standard', 'classic', 'compact', 'modern', 'elegant', 'bold']} />
                  </Field>
                  <Field label="Paper">
                    <Select value={v2Paper} onChange={setV2Paper} options={['a4', '80mm', '58mm', 'pad']} />
                  </Field>
                  <Field label="Language">
                    <Select value={v2Lang} onChange={setV2Lang} options={['en', 'mixed', 'bn']} />
                  </Field>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Brand Accent Hex">
                    <Input value={v2Accent} onChange={setV2Accent} placeholder="#0d7c74" />
                  </Field>
                  <Field label="Pad Offset (mm)">
                    <Input type="number" min={0} value={v2PadOffset} onChange={setV2PadOffset} placeholder="30" />
                  </Field>
                </div>
                <Field label="Invoice Footer">
                  <Textarea value={v2Footer} onChange={setV2Footer} placeholder="Footer printed at bottom of invoice" />
                </Field>
              </div>
            )}

            {isScalarKey && (
              <Field label={configKey}>
                {configKey === 'Language' ? (
                  <Select
                    value={scalarValue || 'en'}
                    onChange={setScalarValue}
                    options={['en', 'bn', 'mixed', 'English', 'Bangla', 'English + বাংলা']}
                  />
                ) : configKey === 'Theme' ? (
                  <Select
                    value={scalarValue || 'light'}
                    onChange={setScalarValue}
                    options={['light', 'dark', 'system']}
                  />
                ) : configKey === 'Receipt Footer' || configKey === 'Invoice Footer' || configKey === 'Shop Address' ? (
                  <Textarea value={scalarValue} onChange={setScalarValue} placeholder={`Enter ${configKey}`} />
                ) : (
                  <Input value={scalarValue} onChange={setScalarValue} placeholder={`Enter ${configKey}`} />
                )}
              </Field>
            )}

            <div className="grid grid-cols-1 gap-3 border-t border-ink-100 pt-3 sm:grid-cols-2">
              <Field label="Live 6-Digit TOTP Code" hint="Single-use per 30s (max 5/min).">
                <Input
                  value={totpCode}
                  onChange={(v) => setTotpCode(v.replace(/[^0-9]/g, '').slice(0, 6))}
                  placeholder="000000"
                />
              </Field>
              <Field label="Audit Reason (8–250 chars)" hint="Logged to immutable platform audit.">
                <Input
                  value={reason}
                  onChange={setReason}
                  placeholder="Adjusted sales table columns"
                />
              </Field>
            </div>
          </>
        ) : null}

        {error && <p role="alert" className="rounded-lg bg-danger-bg px-3 py-2 text-xs text-danger">{error}</p>}
      </div>
    </Modal>
  );
}
