import {publishPreviewSettings, sanitizePrintLogoUri} from '../documents/previewSettings';
import { useSession } from '../integration/SessionProvider.tsx';
import {
  getHydratedSherErpSettings,
  persistSherErpSettingsSection,
  subscribeSherErpSettings,
  type SherErpHydratedSettings,
} from '../integration/shererp-live-store.ts';
import {
  extractHydratedInvoiceStudioDesign,
  extractHydratedSectionJson,
} from '../integration/shererp-settings-bridge.ts';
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

function readInitial() {
  try {
    const loaded = parseSettings(
      localStorage.getItem(settingsKey(currentBusinessId)),
      currentBusinessId,
    );
    const raw = localStorage.getItem(personalKey);
    let personal = { ...personalDefaults };
    if (raw) {
      try {
        const value = JSON.parse(raw);
        if (validPersonal(value)) personal = { ...personalDefaults, ...value };
      } catch {
        /* Recover preferences without discarding valid business settings. */
      }
    } else {
      personal.terminology =
        localStorage.getItem("hisabiq-terminology-mode") === "accounting"
          ? "accounting"
          : "simple";
      personal.dateView =
        localStorage.getItem("hisabiq-entry-date-view") === "created"
          ? "created"
          : "transaction";
    }
    return {
      ...loaded,
      personal,
      warning: loaded.recovered
        ? "Saved business settings were invalid. Defaults have been restored."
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
function mergePlainObject<T extends Record<string, unknown>>(target: T, patch: Record<string, unknown> | null): T {
  if (!patch) return target;
  const out = { ...target };
  for (const [k, v] of Object.entries(patch)) {
    if (v !== undefined && k in target) {
      (out as Record<string, unknown>)[k] = v;
    }
  }
  return out;
}

function applyHydratedLiveSettings(base: TenantSettings, live: SherErpHydratedSettings): TenantSettings {
  const next = structuredClone(base);
  const safeLogo = sanitizePrintLogoUri(live.invoiceLogo);
  const studioDesign = extractHydratedInvoiceStudioDesign();
  const businessExtra = extractHydratedSectionJson('business');
  const templateLower = (studioDesign.design || live.invoiceTemplate || '').trim().toLowerCase();
  const designTemplate =
    templateLower === 'classic' ? 'Classic'
      : templateLower === 'compact' ? 'Compact'
        : 'Standard';
  const designLang =
    studioDesign.language === 'bn' ? 'Bangla'
      : studioDesign.language === 'en' ? 'English'
        : live.showBangla ? 'English + Bangla' : 'English';
  const paper: 'A4' | '80 mm' | '58 mm' =
    studioDesign.paper === '58 mm' ? '58 mm'
      : studioDesign.paper === '80 mm' ? '80 mm'
        : live.invoicePaper;
  const footer = studioDesign.footer ?? live.invoiceFooter ?? next.sections.invoices.design.footer;
  const showLogo = studioDesign.showLogo !== undefined ? studioDesign.showLogo && Boolean(safeLogo) : Boolean(safeLogo);

  next.sections.business = mergePlainObject(
    next.sections.business as unknown as Record<string, unknown>,
    businessExtra,
  ) as unknown as SettingsSections['business'];
  next.sections.business.name = live.shopName;
  next.sections.business.nameBn = live.shopNameBn;
  next.sections.business.phone = live.phone;
  next.sections.business.address = live.address;
  next.sections.business.logo = safeLogo;

  next.sections.invoices.paper = paper;
  next.sections.invoices.footer = footer;
  next.sections.invoices.showBangla = studioDesign.language ? studioDesign.language !== 'en' : live.showBangla;
  next.sections.invoices.showLogo = showLogo;
  if (studioDesign.prefix) {
    next.sections.invoices.prefix = studioDesign.prefix;
  }
  if (studioDesign.copies) {
    next.sections.invoices.copies = studioDesign.copies;
  }
  const numberingExtra = extractHydratedSectionJson('numbering');
  if (numberingExtra) {
    next.sections.invoices.numbering = {
      ...next.sections.invoices.numbering,
      ...(numberingExtra as unknown as Partial<SettingsSections['invoices']['numbering']>),
    };
  }
  next.sections.invoices.design = {
    ...next.sections.invoices.design,
    template: designTemplate,
    language: designLang === 'Bangla' ? 'English + Bangla' : designLang,
    paper,
    showLogo,
    footer,
  };
  if (next.sections.invoices.profiles) {
    next.sections.invoices.profiles = {
      report: {
        ...next.sections.invoices.profiles.report,
        language: designLang === 'Bangla' ? 'English + Bangla' : designLang,
        footer,
      },
      ledger: {
        ...next.sections.invoices.profiles.ledger,
        language: designLang === 'Bangla' ? 'English + Bangla' : designLang,
        footer,
      },
    };
  }

  for (const secKey of ['sales', 'products', 'purchases', 'money', 'notifications', 'terminology', 'interface'] as const) {
    const extra = extractHydratedSectionJson(secKey);
    if (extra) {
      (next.sections as Record<string, unknown>)[secKey] = mergePlainObject(
        next.sections[secKey] as unknown as Record<string, unknown>,
        extra,
      );
    }
  }

  if (live.users.length > 0) {
    const ownerBase = next.sections.team.employees[0];
    next.sections.team.employees = live.users.map((u, idx) => ({
      id: idx === 0 ? (ownerBase?.id ?? u.id) : u.id,
      name: u.name,
      email: u.email,
      phone: u.phone,
      roleIds: idx === 0 ? ['owner'] : [u.roleId || 'cashier'],
      active: !u.disabled,
      permissions: idx === 0 ? (ownerBase?.permissions ?? []) : [],
    }));
  } else if (next.sections.team.employees.length > 0) {
    next.sections.team.employees[0] = {
      ...next.sections.team.employees[0],
      name: live.ownerName,
      email: '',
      phone: live.phone,
    };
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
  const [initial] = useState(() => {
    if (connected) {
      return { ...parseSettings(null, currentBusinessId), personal: { ...personalDefaults }, warning: '' };
    }
    const base = mode === 'shererp'
      ? { ...parseSettings(null, snapshot.status === 'authenticated' ? snapshot.tenantId : currentBusinessId), personal: { ...personalDefaults }, warning: '' }
      : readInitial();
    if (mode === 'shererp') {
      const live = getHydratedSherErpSettings();
      if (live) {
        return { ...base, state: applyHydratedLiveSettings(base.state, live) };
      }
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
    if(connected || !authorityActive.current) throw Error('Authority is unavailable in a connected session.');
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
