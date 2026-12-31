import { useEffect, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { Crown, Lock } from 'lucide-react';
import { AppSelect, type SelectOption } from '../../components/AppSelect';
import { useMoneyAccounts } from '../../components/common/MoneyAccountPicker';
import {
  filterMoneyAccountsForMethod,
  formatMoneyAccountOptionLabel,
} from '../../data/moneyAccountsStore';
import { canManage, defaults, type SettingsSections } from '../model';
import { settingsFields, sectionNames, type SettingField } from '../fields';
import { useTenantSettings } from '../TenantSettingsProvider';
import { Button, Input, SettingCard, SettingInfoTooltip, SettingsDialog } from '../ui';
import { TransactionSettingsCard } from '../TransactionSettingsCard';
import {
  normalizeEnabledPaymentMethods,
  type CanonicalPaymentMethod,
} from '../transactionSettings';
import {
  getHydratedSherErpSettings,
  isSherErpLiveModeActive,
  subscribeSherErpSettings,
} from '../../integration/shererp-live-store.ts';
import { SettingsToggle } from './SettingsToggle';
import { SaveBar } from './SaveBar';
import { LotPricingModeCard } from './LotPricingModeCard';
import { normalizeLotSellingPriceMode } from '../../utils/lotPricing';

export type LiveSection = 'sales' | 'products' | 'purchases' | 'money' | 'notifications' | 'invoices';
type Draft = Record<string, unknown>;

/** HisabIQ's existing tenant preference controls, in the current Magic-style cards.
 * The provider owns permission checks, revision conflicts and persistence.
 * Prototype-only Magic flags are never passed off as working business settings.
 */
export function LiveSettingsSection({
  section, onDirtyChange,
}: {
  section: LiveSection;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const { state, actorId, save, personal } = useTenantSettings();
  const canEdit = canManage(state, actorId, section);
  const fields = settingsFields[section] ?? [];
  const [draft, setDraft] = useState<Draft>(() => structuredClone(state.sections[section]) as unknown as Draft);
  const [baseline, setBaseline] = useState(() => JSON.stringify(state.sections[section]));
  const [revision, setRevision] = useState(state.revision);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(false);
  const liveMode = isSherErpLiveModeActive();
  const moneySnap = useMoneyAccounts();
  const liveSettings = useSyncExternalStore(subscribeSherErpSettings, getHydratedSherErpSettings);
  const multiRoleReceiptBalanceUnlocked = !liveMode || Boolean(liveSettings?.multiRoleReceiptBalanceUnlocked);
  const dirty = JSON.stringify(draft) !== baseline;
  const info = sectionNames[section];
  const cardLanguage: 'en' | 'bn' | 'both' =
    personal.language === 'English' ? 'en' : personal.language === 'Bangla' ? 'bn' : 'both';

  const liveBankAccounts = filterMoneyAccountsForMethod(moneySnap.accounts, 'Bank');
  const liveMfsAccounts = filterMoneyAccountsForMethod(moneySnap.accounts, 'Mobile Banking');

  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);
  useEffect(() => {
    if (dirty) return; // Never clobber unsaved edits from another tab.
    const latest = structuredClone(state.sections[section]) as unknown as Draft;
    setDraft(latest);
    setBaseline(JSON.stringify(latest));
    setRevision(state.revision);
  }, [state.revision, state.sections, section, dirty]);

  const set = (key: string, value: unknown) => {
    setDraft(previous => {
      // Invoice prefix is stored both as a convenience field and in the
      // actual document-numbering rules. Never split those values.
      if (section === 'invoices' && key === 'prefix') {
        const numbering = previous.numbering as SettingsSections['invoices']['numbering'];
        return { ...previous, prefix: value, numbering: {
          ...numbering, sale: { ...numbering.sale, prefix: String(value) },
        } };
      }
      return { ...previous, [key]: value };
    });
    setError('');
    setNotice('');
  };
  const discard = () => {
    const latest = structuredClone(state.sections[section]) as unknown as Draft;
    setDraft(latest);
    setBaseline(JSON.stringify(latest));
    setRevision(state.revision);
    setConfirm(false);
    setError('');
    setNotice('Latest saved business preferences loaded.');
  };
  const restore = () => {
    // This page exposes only a subset of invoice/business data. Resetting it
    // must never wipe hidden invoice designs, numbering or ledger profiles.
    const original = defaults(state.tenantId).sections[section] as unknown as Draft;
    const restored = Object.fromEntries(
      fields.map(field => {
        if (liveMode && section === 'money' && (field.key === 'defaultBank' || field.key === 'defaultMobile')) {
          return [field.key, ''];
        }
        if (liveMode && section === 'purchases' && field.key === 'defaultAccount') {
          return [field.key, 'Cash counter'];
        }
        return [field.key, structuredClone(original[field.key])];
      }),
    );
    setDraft(previous => ({ ...previous, ...restored }));
    setError('');
    setNotice('Defaults for visible settings loaded into the draft. Save to apply.');
  };
  const persist = () => {
    setConfirm(false);
    setError('');
    for (const field of fields) {
      const value = draft[field.key];
      if (field.kind === 'number' &&
        (typeof value !== 'number' || !Number.isFinite(value) ||
          (field.min !== undefined && value < field.min) ||
          (field.max !== undefined && value > field.max))) {
        setError('Enter a valid value for ' + field.label + '.');
        return;
      }
    }
    const result = save(section, draft as unknown as SettingsSections[LiveSection], revision);
    if (!result.ok) {
      setError(result.error ?? 'Could not save business settings.');
      return;
    }
    setRevision(result.revision ?? state.revision + 1);
    setBaseline(JSON.stringify(draft));
    setNotice(result.persisted === false
      ? 'Applied in memory only; export a settings backup before leaving.'
      : liveMode
        ? 'Saved to your HisabIQ workspace.'
        : 'Saved for this business on this device. Server sync is not connected.');
  };
  const saveDraft = () => {
    if (!dirty || !canEdit) return;
    const prior = JSON.parse(baseline) as Draft;
    const risky = ['rounding', 'lockDate', 'costAllocation', 'approval', 'prefix'];
    if (risky.some(key => JSON.stringify(prior[key]) !== JSON.stringify(draft[key]))) {
      setConfirm(true);
      return;
    }
    persist();
  };
  const resolveLiveSelect = (field: SettingField, rawValue: string): {
    options: SelectOption[];
    value: string;
    emptyHint?: string;
  } => {
    if (!liveMode) {
      return { options: field.options ?? [], value: rawValue };
    }
    const noneLabel = personal.language === 'Bangla'
      ? 'নির্ধারিত নেই (প্রতিবার বেছে নিন)'
      : 'None (choose each time)';
    if (section === 'money' && field.key === 'defaultBank') {
      const bankOptions: SelectOption[] = [
        { value: '', label: noneLabel },
        ...liveBankAccounts.map(acc => ({
          value: acc.id,
          label: formatMoneyAccountOptionLabel(acc, liveBankAccounts),
        })),
      ];
      const matched = liveBankAccounts.find(acc => acc.id === rawValue || acc.name === rawValue);
      return {
        options: bankOptions,
        value: matched ? matched.id : '',
        emptyHint: liveBankAccounts.length === 0
          ? (personal.language === 'Bangla'
            ? 'কোনো সক্রিয় ব্যাংক হিসাব নেই — ফাইন্যান্স থেকে যোগ করুন।'
            : 'No active bank accounts yet — add one in Finance.')
          : undefined,
      };
    }
    if (section === 'money' && field.key === 'defaultMobile') {
      const mfsOptions: SelectOption[] = [
        { value: '', label: noneLabel },
        ...liveMfsAccounts.map(acc => ({
          value: acc.id,
          label: formatMoneyAccountOptionLabel(acc, liveMfsAccounts),
        })),
      ];
      const matched = liveMfsAccounts.find(acc => acc.id === rawValue || acc.name === rawValue);
      return {
        options: mfsOptions,
        value: matched ? matched.id : '',
        emptyHint: liveMfsAccounts.length === 0
          ? (personal.language === 'Bangla'
            ? 'কোনো সক্রিয় মোবাইল ব্যাংকিং হিসাব নেই — ফাইন্যান্স থেকে যোগ করুন।'
            : 'No active mobile banking accounts yet — add one in Finance.')
          : undefined,
      };
    }
    if (section === 'purchases' && field.key === 'defaultAccount') {
      const liveNonCash = [...liveBankAccounts, ...liveMfsAccounts];
      const purchaseOptions: SelectOption[] = [
        { value: 'Cash counter', label: personal.language === 'Bangla' ? 'ক্যাশ কাউন্টার' : 'Cash counter' },
        ...liveNonCash.map(acc => ({
          value: acc.id,
          label: formatMoneyAccountOptionLabel(acc, liveNonCash),
        })),
      ];
      const matched = liveNonCash.find(acc => acc.id === rawValue || acc.name === rawValue);
      return {
        options: purchaseOptions,
        value: matched ? matched.id : 'Cash counter',
      };
    }
    return { options: field.options ?? [], value: rawValue };
  };

  const renderField = (field: SettingField) => {
    const value = draft[field.key];
    const id = 'live-setting-' + section + '-' + field.key;
    const helpId = id + '-help';
    const label = personal.language === 'Bangla' ? field.bn : field.label;
    const tooltipBn = field.hintBn || field.bn;
    if (field.kind === 'switch') {
      const isMultiRoleField = field.key === 'showMultiRoleBalanceOnReceipts';
      const premiumLocked = isMultiRoleField && !multiRoleReceiptBalanceUnlocked;
      const checked = Boolean(value);
      const toggleDisabled = !canEdit || (premiumLocked && !checked);
      return <div key={field.key} data-settings-live-field={field.key}
        className="flex min-w-0 items-center justify-between gap-3 py-1">
        <div className="min-w-0 space-y-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <label htmlFor={id} className="text-[13px] font-medium text-ink">{label}</label>
            <SettingInfoTooltip id={helpId} text={tooltipBn} label={`${field.label} — বিস্তারিত`} />
            {premiumLocked && (
              <span
                data-settings-premium-lock="showMultiRoleBalanceOnReceipts"
                className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
              >
                <Crown className="size-3" /> {personal.language === 'Bangla' ? 'প্রিমিয়াম' : 'Premium'}
              </span>
            )}
          </div>
          {premiumLocked && (
            <p className="text-[11px] text-ink-500">
              {personal.language === 'Bangla'
                ? 'Pro বা Plus প্ল্যানে উপলব্ধ। '
                : 'Available on Pro or Plus plans. '}
              <Link to="/app/subscription" className="font-medium text-teal-700 hover:underline dark:text-teal-400">
                {personal.language === 'Bangla' ? 'আপগ্রেড করুন' : 'Upgrade'}
              </Link>
            </p>
          )}
        </div>
        <SettingsToggle id={id} aria-label={field.label} aria-describedby={helpId}
          checked={checked} disabled={toggleDisabled}
          onCheckedChange={next => {
            if (premiumLocked && next) return;
            set(field.key, next);
          }} />
      </div>;
    }
    const selectConfig = field.kind === 'select' ? resolveLiveSelect(field, String(value ?? '')) : null;
    return <div key={field.key} data-settings-live-field={field.key}
      className={'min-w-0 ' + (field.kind === 'textarea' ? 'sm:col-span-2' : '')}>
      <div className="flex items-center gap-1.5">
        <label htmlFor={id} className="block text-[13px] font-medium text-ink">{label}</label>
        <SettingInfoTooltip id={helpId} text={tooltipBn} label={`${field.label} — বিস্তারিত`} />
      </div>
      <div className="mt-1.5">
        {field.kind === 'select' && selectConfig ? <>
          <AppSelect id={id} describedBy={helpId} label={field.label}
            value={selectConfig.value} options={selectConfig.options} disabled={!canEdit}
            onChange={next => set(field.key, next)} />
          {selectConfig.emptyHint && (
            <p className="mt-1 text-[11px] text-ink-500">
              {selectConfig.emptyHint}{' '}
              <Link to="/app/finance" className="font-medium text-teal-700 hover:underline dark:text-teal-400">
                {personal.language === 'Bangla' ? 'ফাইন্যান্স খুলুন' : 'Open Finance'}
              </Link>
            </p>
          )}
        </> :
          field.kind === 'textarea' ? <textarea id={id} rows={3} aria-describedby={helpId}
            value={String(value ?? '')} disabled={!canEdit}
            onChange={event => set(field.key, event.target.value)}
            className="w-full rounded-md border border-input bg-card px-3 py-2 text-[13px] text-ink disabled:opacity-60" /> :
          <Input id={id} type={field.kind} aria-describedby={helpId} disabled={!canEdit}
            min={field.min} max={field.max}
            value={typeof value === 'number' && !Number.isFinite(value) ? '' : String(value ?? '')}
            onChange={event => set(field.key, field.kind === 'number'
              ? (event.target.value === '' ? NaN : Number(event.target.value)) : event.target.value)} />}
      </div>
    </div>;
  };

  const sales = draft as { customerPhone?: boolean; guardian?: boolean; address?: boolean };

  return <div data-settings-live-section={section} className="min-w-0 space-y-3">
    <SettingCard title={info.label} titleBn={info.bn}>
      {!canEdit && <p className="flex items-center gap-2 text-xs text-ink-500"><Lock className="size-4" />Only authorized staff can edit.</p>}
      <div className="grid min-w-0 gap-x-6 gap-y-5 sm:grid-cols-2">{fields.map(renderField)}</div>
      {section === 'sales' && <div data-settings-live-sales-preview className="space-y-2 border-t border-border pt-3">
        <div className="flex items-center gap-1.5">
          <p className="text-xs font-medium text-ink-700">POS checkout fields</p>
          <SettingInfoTooltip text="পিওএস বিক্রির পর্দায় ক্রেতার যে তথ্যগুলো দেখাবে। কোনো ঘর বন্ধ করলে আগের তথ্য মুছবে না।" label="POS checkout fields — বিস্তারিত" />
        </div>
        <div className="flex flex-wrap gap-1.5 text-xs text-ink-600">
          {['Name', ...(sales.customerPhone ? ['Phone'] : []),
            ...(sales.guardian ? ['Guardian'] : []),
            ...(sales.address ? ['Address'] : [])].map(item =>
              <span key={item} className="rounded-md border border-border px-2 py-1">{item}</span>)}
        </div>
      </div>}
      {section === 'products' && <div className="border-t border-border pt-4">
        <LotPricingModeCard
          value={normalizeLotSellingPriceMode(draft.lotSellingPriceMode)}
          disabled={!canEdit}
          onChange={next => set('lotSellingPriceMode', next)}
        />
      </div>}
      {section === 'products' && <div className="flex flex-wrap gap-3 border-t border-border pt-3 text-xs font-medium text-teal-700">
        <Link to="/app/products?view=settings&tab=units">Manage units</Link>
        <Link to="/app/products?view=settings&tab=categories">Categories</Link>
        <Link to="/app/products?view=settings&tab=brands">Brands</Link>
      </div>}
      {section === 'money' && <div className="border-t border-border pt-4">
        <TransactionSettingsCard
          disabled={!canEdit}
          language={cardLanguage}
          enabledPaymentMethods={normalizeEnabledPaymentMethods(draft.enabledPaymentMethods) as CanonicalPaymentMethod[]}
          requireCustomerForDue={Boolean(draft.requireCustomerForDue)}
          defaultMfsFeePercent={typeof draft.defaultMfsFeePercent === 'number' && Number.isFinite(draft.defaultMfsFeePercent) ? draft.defaultMfsFeePercent : 1.85}
          backdateDays={typeof draft.backdateDays === 'number' && Number.isFinite(draft.backdateDays) ? draft.backdateDays : 7}
          onChange={patch => {
            for (const [k, v] of Object.entries(patch)) {
              if (v !== undefined) set(k, v);
            }
          }}
        />
      </div>}
      {section === 'money' && <Link to="/app/accounts"
        className="block border-t border-border pt-3 text-xs font-medium text-teal-700">Open accounts management</Link>}
      {!liveMode && section === 'notifications' && <p className="border-t border-border pt-3 text-[11px] text-ink-500">
        Preferences are saved locally. Sending SMS still requires a provider and credits.</p>}
      {!liveMode && <p className="text-[11px] text-ink-500">
        These controls use HisabIQ's existing business settings. Some policy fields still need backend enforcement; this screen does not grant employee permissions.
      </p>}
    </SettingCard>
    <SaveBar dirty={dirty} saving={false} readOnly={!canEdit}
      error={error || undefined}
      status={notice || (liveMode ? 'Business settings · synced with HisabIQ cloud' : 'Business settings · saved locally')}
      dirtyLabel="Unsaved business setting changes" onSave={saveDraft}
      onDiscard={discard} onRestore={restore} saveLabel="Save changes" />
    <SettingsDialog title="Review business setting changes"
      description="Rounding, posting locks and approval policies can affect future records. Existing records will not be rewritten."
      open={confirm} onClose={() => setConfirm(false)}>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" onClick={() => setConfirm(false)}>Review again</Button>
        <Button onClick={persist}>Confirm save</Button>
      </div>
    </SettingsDialog>
  </div>;
}
