import {publishPreviewSettings, sanitizePrintLogoUri} from '../documents/previewSettings';
import { useSession } from '../integration/SessionProvider.tsx';
import {
  getHydratedSherErpSettings,
  persistSherErpSettingsSection,
  subscribeSherErpSettings,
  type SherErpHydratedSettings,
} from '../integration/shererp-live-store.ts';
import { getMoneyAccountsSnapshot } from '../data/moneyAccountsStore.ts';
import { resolveLiveDefaultAccountId } from './transactionSettings.ts';
import { watchConnectedAuthority } from './connectedAuthorityWatch.ts';
import {
  connectedPersonalScope, personalStorageKey,
  readConnectedPersonal, writeConnectedPersonal,
} from './connectedPersonalPreferences.ts';
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  canManage,
  currentBusinessId,
  parseSettings,
  personalDefaults,
  personalKey,
  saveSection,
  settingsKey,
  validPersonal,
  type BusinessSection,
  type PersonalSettings,
  type SettingsSections,
  type TenantSettings,
} from "./model";

function readStoredPersonal(): PersonalSettings {
  try {
    const raw = localStorage.getItem(personalKey);
    if (raw) {
      try {
        const value = JSON.parse(raw);
        if (validPersonal(value)) return { ...personalDefaults, ...value };
      } catch {
        /* Recover preferences without discarding valid business settings. */
      }
    }
    return {
      ...personalDefaults,
      terminology:
        localStorage.getItem("hisabiq-terminology-mode") === "accounting"
          ? "accounting"
          : "simple",
      dateView:
        localStorage.getItem("hisabiq-entry-date-view") === "created"
          ? "created"
          : "transaction",
    };
  } catch {
    return { ...personalDefaults };
  }
}

function readInitial() {
  try {
    const loaded = parseSettings(
      localStorage.getItem(settingsKey(currentBusinessId)),
      currentBusinessId,
    );
    return {
      ...loaded,
      personal: readStoredPersonal(),
      warning: loaded.recovered
        ? "Saved business settings were invalid. Example defaults have been restored."
        : "",
    };
  } catch {
    return {
      ...parseSettings(null, currentBusinessId),
      personal: { ...personalDefaults },
      warning:
        "Browser storage is unavailable. Changes will stay in memory for this session.",
    };
  }
}
type SettingsContextValue = {
  state: TenantSettings;
  personal: PersonalSettings;
  warning: string;
  connectedAuthorizationPending: boolean;
  actorId: string;
  currentAuthority: () => {state:TenantSettings;actorId:string};
  setActorId: (id: string) => void;
  save: <K extends BusinessSection>(
    section: K,
    value: SettingsSections[K],
    expectedRevision: number,
  ) => { ok: boolean; error?: string; persisted?:boolean; revision?:number };
  updatePersonal: (patch: Partial<PersonalSettings>) => void;
  restore: (
    value: TenantSettings,
    expectedRevision: number,
  ) => { ok: boolean; error?: string; persisted?: boolean };
};
const SettingsContext = createContext<SettingsContextValue | null>(null);
function connectedStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
function applyHydratedLiveSettings(base: TenantSettings, live: SherErpHydratedSettings): TenantSettings {
  const next = structuredClone(base);
  const safeLogo = sanitizePrintLogoUri(live.invoiceLogo);
  const v2 = live.invoiceStudioDesign;
  const templateLower = (v2?.design || live.invoiceTemplate || '').trim().toLowerCase();
  const designTemplate =
    templateLower === 'classic' ? 'Classic'
      : templateLower === 'compact' ? 'Compact'
        : templateLower === 'modern' ? 'Modern'
          : templateLower === 'elegant' ? 'Elegant'
            : templateLower === 'bold' ? 'Bold'
              : 'Standard';
  const designLang = live.invoiceLanguage ?? (live.showBangla ? 'English + Bangla' : 'English');
  const footer = live.invoiceFooter || next.sections.invoices.design.footer;
  const checks = live.invoiceProfileChecks;

  next.sections.business.name = live.shopName;
  next.sections.business.nameBn = live.shopNameBn;
  if (live.businessCategory) next.sections.business.businessCategory = live.businessCategory;
  next.sections.business.phone = live.phone;
  if (live.email !== undefined) next.sections.business.email = live.email;
  next.sections.business.address = live.address;
  next.sections.business.logo = safeLogo;
  if (typeof live.taxPercent === 'number' && Number.isFinite(live.taxPercent) && next.sections.business.tax) {
    next.sections.business.tax.rate = live.taxPercent;
  }
  if (typeof live.defaultDiscount === 'number' && Number.isFinite(live.defaultDiscount)) {
    next.sections.sales.discountLimit = live.defaultDiscount;
  }
  if (typeof live.autoSaveCustomers === 'boolean') {
    next.sections.sales.autoSaveCustomers = live.autoSaveCustomers;
  }
  if (typeof live.enableInstallments === 'boolean') {
    next.sections.sales.enableInstallments = live.enableInstallments;
  }
  if (typeof live.enableLocalDelivery === 'boolean') {
    next.sections.sales.enableLocalDelivery = live.enableLocalDelivery;
  }
  if (typeof live.enableCourierBookingMemo === 'boolean') {
    next.sections.sales.enableCourierBookingMemo = live.enableCourierBookingMemo;
  }
  if (typeof live.enableDeliveryAddressNote === 'boolean') {
    next.sections.sales.enableDeliveryAddressNote = live.enableDeliveryAddressNote;
  }
  if (typeof live.lowStockThreshold === 'number' && Number.isFinite(live.lowStockThreshold)) {
    next.sections.products.lowStock = live.lowStockThreshold > 0;
  }
  if (
    live.lotSellingPriceMode === 'master_price' ||
    live.lotSellingPriceMode === 'per_lot_price' ||
    live.lotSellingPriceMode === 'latest_lot_price'
  ) {
    next.sections.products.lotSellingPriceMode = live.lotSellingPriceMode;
  }
  if (live.businessProfile?.products) {
    const bp = live.businessProfile.products;
    next.sections.products.defaultUnit = bp.defaultUnit;
    next.sections.products.allocation = bp.allocation;
    next.sections.products.serial = bp.serial;
    next.sections.products.warranty = bp.warranty;
    next.sections.products.warrantyMonths = bp.warrantyMonths;
    next.sections.products.expiry = bp.expiry;
    next.sections.products.expiryDays = bp.expiryDays;
    next.sections.products.tileByDefault = bp.tileByDefault;
  }
  if (typeof live.enablePurchaseExtraCosts === 'boolean') {
    next.sections.purchases.enablePurchaseExtraCosts = live.enablePurchaseExtraCosts;
  }
  if (typeof live.showPurchaseLotSellingPrice === 'boolean') {
    next.sections.purchases.showPurchaseLotSellingPrice = live.showPurchaseLotSellingPrice;
  }
  if (typeof live.enablePurchaseChequeAdvance === 'boolean') {
    next.sections.purchases.enablePurchaseChequeAdvance = live.enablePurchaseChequeAdvance;
  }
  const demoDefaultBankRe = /^(?:acc-|Dutch-Bangla Bank\s*·|bKash Business\s*·|Nagad Merchant\s*·)/i;
  if (demoDefaultBankRe.test(next.sections.purchases.defaultAccount || '')) {
    next.sections.purchases.defaultAccount = 'Cash counter';
  }
  const liveAccounts = getMoneyAccountsSnapshot().accounts.map((acc) => ({
    id: acc.id,
    name: acc.name,
    type: acc.d1Type,
    status: acc.status,
  }));
  const legacyBankMatch = live.defaultBankAccount
    ? liveAccounts.find(
        (acc) =>
          acc.status === 'Active' &&
          acc.type === 'Bank' &&
          (acc.id === live.defaultBankAccount || acc.name === live.defaultBankAccount),
      )?.id
    : undefined;
  const rawBankCandidate = live.defaultBankId ?? legacyBankMatch ?? live.defaultBankAccount ?? '';
  next.sections.money.defaultBank =
    live.defaultBankId === '' && !legacyBankMatch
      ? ''
      : resolveLiveDefaultAccountId(rawBankCandidate, liveAccounts, 'Bank');
  next.sections.money.defaultMobile =
    live.defaultMobileId === ''
      ? ''
      : resolveLiveDefaultAccountId(live.defaultMobileId ?? '', liveAccounts, 'MFS');
  if (live.enabledPaymentMethods) {
    next.sections.money.enabledPaymentMethods = [...live.enabledPaymentMethods];
  }
  if (typeof live.defaultMfsFeePercent === 'number' && Number.isFinite(live.defaultMfsFeePercent)) {
    next.sections.money.defaultMfsFeePercent = live.defaultMfsFeePercent;
  }
  if (typeof live.backdateDays === 'number' && Number.isFinite(live.backdateDays)) {
    next.sections.money.backdateDays = live.backdateDays;
  }
  if (typeof live.requireCustomerForDue === 'boolean') {
    next.sections.money.requireCustomerForDue = live.requireCustomerForDue;
  }
  if (typeof live.requireCashSession === 'boolean') {
    next.sections.money.cashSession = live.requireCashSession;
  }

  next.sections.invoices.paper = live.invoicePaper === 'Business Pad' ? 'A4' : live.invoicePaper;
  next.sections.invoices.footer = footer;
  next.sections.invoices.showBangla = designLang !== 'English';
  next.sections.invoices.showLogo = Boolean(safeLogo);
  if (typeof live.showMultiRoleBalanceOnReceipts === 'boolean') {
    next.sections.invoices.showMultiRoleBalanceOnReceipts = live.showMultiRoleBalanceOnReceipts;
  }
  const c = v2?.content;
  next.sections.invoices.design = {
    ...next.sections.invoices.design,
    template: designTemplate,
    accent: v2?.accent || '#0d7c74',
    topOffset: typeof v2?.padOffset === 'number' ? v2.padOffset : next.sections.invoices.design.topOffset,
    language: designLang,
    paper: live.invoicePaper,
    showLogo: c ? Boolean(c.logo) : Boolean(safeLogo),
    ...(c ? {
      showBusiness: Boolean(c.businessInfo),
      showCustomer: Boolean(c.customer),
      showPhone: Boolean(c.phone),
      showAddress: Boolean(c.address),
      showSku: Boolean(c.sku),
      showDiscount: Boolean(c.discount),
      showPayments: Boolean(c.payments),
      showDue: Boolean(c.due),
      showWords: Boolean(c.amountWords),
      showSignatures: Boolean(c.signatures),
      showSerial: Boolean(c.serial),
      showWarranty: Boolean(c.warranty),
      showServedBy: Boolean(c.servedBy),
      showTerms: Boolean(c.terms),
    } : {}),
    ...(checks ? {
      showBusiness: Boolean(checks.business),
      showCustomer: Boolean(checks.customer),
      showSku: Boolean(checks.sku),
      showDiscount: Boolean(checks.discount),
      showPayments: Boolean(checks.payments),
      showDue: Boolean(checks.due),
      showWords: Boolean(checks.words),
      showSignatures: Boolean(checks.signature),
      showWarranty: Boolean(checks.warranty),
    } : {}),
    footer,
  };
  if (next.sections.invoices.profiles) {
    next.sections.invoices.profiles = {
      report: {
        ...next.sections.invoices.profiles.report,
        language: designLang,
        footer,
      },
      ledger: {
        ...next.sections.invoices.profiles.ledger,
        language: designLang,
        footer,
      },
    };
  }

  const ownerBase = next.sections.team.employees[0];
  const ownerEntry = {
    id: ownerBase?.id ?? 'emp-owner',
    name: live.ownerName || ownerBase?.name || 'Owner',
    email: live.email || ownerBase?.email || '',
    phone: live.phone || ownerBase?.phone || '',
    roleIds: ['owner'],
    active: true,
    permissions: ownerBase?.permissions ?? [],
  };
  if (live.users.length > 0) {
    const staffEntries = live.users
      .filter((u) => u.id !== ownerEntry.id)
      .map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        phone: u.phone,
        roleIds: [u.roleId || 'cashier'],
        active: !u.disabled,
        permissions: [],
      }));
    next.sections.team.employees = [ownerEntry, ...staffEntries];
  } else if (next.sections.team.employees.length > 0) {
    next.sections.team.employees[0] = ownerEntry;
  } else {
    next.sections.team.employees = [ownerEntry];
  }
  return next;
}

export function TenantSettingsProvider({
  children,
  pollAuthority = true,
}: {
  children: ReactNode;
  pollAuthority?: boolean;
}) {
  const { mode, snapshot, store } = useSession();
  const connected = mode === 'connected';
  const [connectedAuthorizationPending, setConnectedAuthorizationPending] = useState(false);
  useEffect(() => {
    if (!connected || !pollAuthority) {
      setConnectedAuthorizationPending(false);
      return;
    }
    return watchConnectedAuthority(store, setConnectedAuthorizationPending, { document, window });
  }, [connected, pollAuthority, store]);
  // Never load legacy demo business or global personal keys in connected mode.
  // Business fixture state remains structurally required by legacy components;
  // the connected AppShell stays gated until a separate safe-route task.
  const [initial] = useState(() => {
    if (connected) {
      return { ...parseSettings(null, currentBusinessId), personal: { ...personalDefaults }, warning: '' };
    }
    const base = mode === 'shererp'
      ? { ...parseSettings(null, snapshot.status === 'authenticated' ? snapshot.tenantId : currentBusinessId), personal: readStoredPersonal(), warning: '' }
      : readInitial();
    if (mode === 'shererp') {
      const live = getHydratedSherErpSettings();
      if (live) {
        return { ...base, state: applyHydratedLiveSettings(base.state, live) };
      }
      const cleanState = structuredClone(base.state);
      cleanState.sections.money.defaultBank = '';
      cleanState.sections.money.defaultMobile = '';
      cleanState.sections.purchases.defaultAccount = 'Cash counter';
      return { ...base, state: cleanState };
    }
    return base;
  });
  const [state, setState] = useState(initial.state);
  const ref = useRef(state);
  useEffect(() => {
    if (mode !== 'shererp') return;
    return subscribeSherErpSettings(live => {
      if (!live) return;
      const merged = applyHydratedLiveSettings(ref.current, live);
      ref.current = merged;
      setState(merged);
    });
  }, [mode]);
  useLayoutEffect(() => {
    if (!connected) publishPreviewSettings(state);
  }, [state, connected]);
  useEffect(() => () => {
    if (!connected) publishPreviewSettings(undefined);
  }, [connected]);

  const scope = connected ? connectedPersonalScope(snapshot) : null;
  const scopeIdentity = scope ? personalStorageKey(scope) + ':' + scope.epoch : null;
  const [previewPersonal, setPreviewPersonal] = useState(initial.personal);
  const [connectedRecord, setConnectedRecord] = useState<{
    identity: string; value: PersonalSettings;
  } | null>(null);
  const connectedRecordRef = useRef(connectedRecord);
  const identityRef = useRef(scopeIdentity);
  identityRef.current = scopeIdentity;
  // Previous tenant/user values disappear synchronously on a new render,
  // before a read effect or the previous request's cleanup can execute.
  const personal = connected
    ? connectedRecord?.identity === scopeIdentity && scopeIdentity !== null
      ? connectedRecord.value : { ...personalDefaults }
    : previewPersonal;
  const personalRef = useRef(previewPersonal);
  const [warning, setWarning] = useState(initial.warning);
  useEffect(() => {
    if (!connected) return;
    if (scope === null || scopeIdentity === null) {
      connectedRecordRef.current = null;
      setConnectedRecord(null);
      setWarning('');
      return;
    }
    const value = readConnectedPersonal(connectedStorage(), scope);
    const record = { identity: scopeIdentity, value };
    connectedRecordRef.current = record;
    setConnectedRecord(record);
    setWarning('');
  }, [connected, scopeIdentity]);

  const [actorId, changeActorId] = useState(connected ? '' : 'mahmud');
  const actorRef=useRef(actorId);
  const authorityActive=useRef(true);
  useEffect(()=>{authorityActive.current=true;return()=>{authorityActive.current=false;};},[]);
  const setActorId=(id:string)=>{
    if (connected) return;
    actorRef.current=id;changeActorId(id);
  };
  const currentAuthority=()=>{
    if(connected || !authorityActive.current) throw Error('Preview authority is unavailable in a connected session.');
    return {state:ref.current,actorId:actorRef.current};
  };
  useEffect(() => {
    if (connected) return;
    const storage = (event: StorageEvent) => {
      if (event.key !== settingsKey(currentBusinessId) && event.key !== null)
        return;
      const loaded = parseSettings(event.newValue, currentBusinessId);
      if (loaded.recovered) {
        setWarning(
          "Another tab saved invalid settings. Your current settings have been kept.",
        );
        return;
      }
      ref.current = loaded.state;
      setState(loaded.state);
    };
    window.addEventListener("storage", storage);
    return () => window.removeEventListener("storage", storage);
  }, [connected]);
  function persist(next: TenantSettings) {
    if (connected) return false;
    ref.current = next;
    setState(next);
    try {
      localStorage.setItem(settingsKey(next.tenantId), JSON.stringify(next));
      setWarning("");
      return true;
    } catch {
      setWarning(
        "Changes are in memory only: browser storage is unavailable or full. Download a settings backup before leaving.",
      );
      return false;
    }
  }
  const save: SettingsContextValue["save"] = (
    section,
    value,
    expectedRevision,
  ) => {
    if (connected) return { ok: false, error: 'Connected business settings require the verified server API.' };
    const result = saveSection(
      ref.current,
      actorId,
      section,
      value,
      expectedRevision,
      new Date().toISOString(),
    );
    if (!result.ok) return result;
    const persisted=persist(result.state);
    if (mode === 'shererp') {
      persistSherErpSettingsSection(section, value as unknown as Record<string, unknown>);
    }
    return { ok: true, persisted,revision:result.state.revision };
  };
  function updatePersonal(patch: Partial<PersonalSettings>) {
    if (connected) {
      // Locked, signed out and unverified sessions have no personal storage
      // authority; never derive a key from the preview actor or old scope.
      if (scope === null || scopeIdentity === null || identityRef.current !== scopeIdentity) return;
      const source = connectedRecordRef.current?.identity === scopeIdentity
        ? connectedRecordRef.current.value : readConnectedPersonal(connectedStorage(), scope);
      const next = { ...source, ...patch };
      if (!validPersonal(next)) return;
      const saved = writeConnectedPersonal(connectedStorage(), scope, next);
      if (identityRef.current !== scopeIdentity) return;
      const record = { identity: scopeIdentity, value: next };
      connectedRecordRef.current = record;
      setConnectedRecord(record);
      setWarning(saved ? '' :
        'Personal preferences are in memory only because browser storage is unavailable or full.');
      return;
    }
    // Preserve the original Magic preview keys and migration fallback.
    const next = { ...personalRef.current, ...patch };
    if (!validPersonal(next)) return;
    personalRef.current = next;
    setPreviewPersonal(next);
    try {
      localStorage.setItem(personalKey, JSON.stringify(next));
      localStorage.setItem("hisabiq-terminology-mode", next.terminology);
      localStorage.setItem("hisabiq-entry-date-view", next.dateView);
    } catch {
      setWarning(
        "Personal preferences are in memory only because browser storage is unavailable or full.",
      );
    }
  }
  function restore(value: TenantSettings, expectedRevision: number) {
    if (connected) return { ok: false, error: 'Connected backup restore is not enabled.' };
    if (!canManage(ref.current, actorId, "import"))
      return {
        ok: false,
        error: "Only an authorized owner can restore settings.",
      };
    const parsed = parseSettings(JSON.stringify(value), ref.current.tenantId);
    if (parsed.recovered)
      return { ok: false, error: "Choose a valid backup for this business." };
    if (expectedRevision !== ref.current.revision)
      return { ok: false, error: "Settings changed. Review the backup again." };
    const next = structuredClone(ref.current);
    next.sections = parsed.state.sections;
    next.revision++;
    next.events.unshift({
      id: `restore-${next.revision}`,
      at: new Date().toISOString(),
      actor: ref.current.sections.team.employees.find((e) => e.id === actorId)!
        .name,
      section: "Backup restore",
      changes: Object.keys(next.sections),
    });
    const persisted = persist(next);
    return { ok: true, persisted };
  }
  return (
    <SettingsContext.Provider
      value={{
        state,
        personal,
        warning,
        connectedAuthorizationPending: connected && connectedAuthorizationPending,
        actorId,
        currentAuthority,
        setActorId,
        save,
        updatePersonal,
        restore,
      }}
    >
      {children}
    </SettingsContext.Provider>
  );
}
export function useTenantSettings() {
  const value = useContext(SettingsContext);
  if (!value) throw Error("TenantSettingsProvider is missing");
  return value;
}
