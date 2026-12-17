import type { Party, PartyRole } from '../types/erp.ts';

export const SMS_STORAGE_KEY = 'hisabiq-sms-reminders-v1';

export type SmsAlertTypeId =
  | 'customer_due'
  | 'customer_overdue'
  | 'borrower_due'
  | 'lender_repayment'
  | 'supplier_payment'
  | 'payment_received';

export type SmsProviderId =
  | 'none'
  | 'ssl_wireless'
  | 'bulksmsbd'
  | 'greenweb'
  | 'alpha_sms'
  | 'custom_http';

export type SmsLanguage = 'en' | 'bn';

export type SmsOutboxStatus =
  | 'queued_provider_pending'
  | 'sent_via_gateway'
  | 'sent_via_phone'
  | 'copied'
  | 'failed';

export interface SmsAlertTypeMeta {
  readonly id: SmsAlertTypeId;
  readonly label: string;
  readonly labelBn: string;
  readonly role: PartyRole;
  readonly description: string;
  readonly descriptionBn: string;
}

export interface SmsProviderOption {
  readonly id: SmsProviderId;
  readonly name: string;
  readonly region: string;
  readonly maskingSupport: string;
  readonly note: string;
}

export interface SmsTemplatePair {
  readonly en: string;
  readonly bn: string;
}

export interface SmsAutoReminderToggles {
  readonly customerDue: boolean;
  readonly customerOverdue: boolean;
  readonly borrowerDue: boolean;
  readonly lenderDue: boolean;
  readonly supplierPayment: boolean;
  readonly paymentReceived: boolean;
}

export interface SmsAlertConfig {
  readonly providerId: SmsProviderId;
  readonly senderId: string;
  readonly defaultLanguage: SmsLanguage;
  readonly overdueDays: number;
  readonly autoReminders: SmsAutoReminderToggles;
  readonly templates: Record<SmsAlertTypeId, SmsTemplatePair>;
}

export interface SmsOutboxEntry {
  readonly id: string;
  readonly createdAt: string;
  readonly partyId: string;
  readonly partyName: string;
  readonly role: PartyRole;
  readonly phone: string | null;
  readonly alertType: SmsAlertTypeId;
  readonly language: SmsLanguage;
  readonly message: string;
  readonly segments: number;
  readonly encoding: 'GSM-7' | 'UCS-2';
  readonly status: SmsOutboxStatus;
  readonly providerId?: string;
  readonly providerMessageId?: string;
  readonly error?: string;
}

export interface SmsReminderState {
  readonly config: SmsAlertConfig;
  readonly outbox: readonly SmsOutboxEntry[];
}

export interface SmsReminderCandidate {
  readonly partyId: string;
  readonly name: string;
  readonly nameBn?: string;
  readonly phone: string;
  readonly normalizedPhone: string | null;
  readonly role: 'Customer' | 'Borrower' | 'Lender' | 'Supplier';
  readonly roles: readonly PartyRole[];
  readonly amount: number;
  readonly direction: 'receivable' | 'payable';
  readonly defaultAlertType: SmsAlertTypeId;
  readonly area: string;
  readonly lastActivity: string;
}

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export const SMS_ALERT_TYPES: readonly SmsAlertTypeMeta[] = Object.freeze([
  {
    id: 'customer_due',
    label: 'Customer Due Reminder',
    labelBn: 'গ্রাহকের বকেয়া স্মরণিকা',
    role: 'Customer',
    description: 'Polite balance reminder for customers with unpaid invoices.',
    descriptionBn: 'বাকি থাকা গ্রাহকের জন্য সৌজন্যমূলক বকেয়া স্মরণিকা।',
  },
  {
    id: 'customer_overdue',
    label: 'Customer Overdue Alert',
    labelBn: 'মেয়াদোত্তীর্ণ বকেয়া সতর্কতা',
    role: 'Customer',
    description: 'Follow-up reminder when customer due crosses your overdue days.',
    descriptionBn: 'নির্ধারিত সময়ের বেশি বকেয়া থাকলে ফলো-আপ বার্তা।',
  },
  {
    id: 'borrower_due',
    label: 'Borrower Loan Repayment',
    labelBn: 'ঋণগ্রহীতার পরিশোধ স্মরণ',
    role: 'Borrower',
    description: 'Reminder for personal or business loan given to a borrower.',
    descriptionBn: 'ঋণগ্রহীতার কাছ থেকে প্রাপ্য টাকা পরিশোধের স্মরণিকা।',
  },
  {
    id: 'lender_repayment',
    label: 'Lender Repayment Notice',
    labelBn: 'ঋণদাতা পরিশোধ আপডেট',
    role: 'Lender',
    description: 'Balance or repayment confirmation message for a lender.',
    descriptionBn: 'ঋণদাতাকে পরিশোধ বা বর্তমান স্থিতির আপডেট বার্তা।',
  },
  {
    id: 'supplier_payment',
    label: 'Supplier Payment Update',
    labelBn: 'সরবরাহকারী পরিশোধ বার্তা',
    role: 'Supplier',
    description: 'Payable summary or payment confirmation sent to a supplier.',
    descriptionBn: 'সরবরাহকারীর পাওনা বা পরিশোধের তথ্য পাঠানো।',
  },
  {
    id: 'payment_received',
    label: 'Payment Received Receipt',
    labelBn: 'টাকা প্রাপ্তি রসিদ (SMS)',
    role: 'Customer',
    description: 'Instant thank-you SMS when cash, bank, or bKash payment is received.',
    descriptionBn: 'নগদ, ব্যাংক বা বিকাশে টাকা জমা হলে তাৎক্ষণিক প্রাপ্তি বার্তা।',
  },
]);

export const SMS_PROVIDER_OPTIONS: readonly SmsProviderOption[] = Object.freeze([
  {
    id: 'none',
    name: 'Phone SMS & Queue Only (No Gateway Yet)',
    region: 'Local Device',
    maskingSupport: 'Device SIM',
    note: 'Send via your phone SMS app today or queue reminders until a provider is connected.',
  },
  {
    id: 'ssl_wireless',
    name: 'SSL Wireless (BD)',
    region: 'Bangladesh',
    maskingSupport: 'Masking & Non-Masking',
    note: 'Enterprise BD SMS gateway (API Token + SID will bind on Cloudflare Workers).',
  },
  {
    id: 'bulksmsbd',
    name: 'BulkSMSBD',
    region: 'Bangladesh',
    maskingSupport: 'Non-Masking & Masking',
    note: 'Popular low-cost BD SMS API for retail shops and due alerts.',
  },
  {
    id: 'greenweb',
    name: 'GreenWeb BD SMS',
    region: 'Bangladesh',
    maskingSupport: 'Non-Masking & Masking',
    note: 'Simple HTTP token gateway widely used for Bangla Unicode SMS.',
  },
  {
    id: 'alpha_sms',
    name: 'Alpha SMS (sms.net.bd)',
    region: 'Bangladesh',
    maskingSupport: 'Masking & Non-Masking',
    note: 'Fast transactional & OTP SMS API in Bangladesh.',
  },
  {
    id: 'custom_http',
    name: 'Custom HTTP SMS Gateway',
    region: 'Custom',
    maskingSupport: 'Configurable',
    note: 'Connect any REST SMS provider later via Worker secret configuration.',
  },
]);

export const SMS_TEMPLATE_VARIABLES: readonly { token: string; label: string; labelBn: string }[] = Object.freeze([
  { token: '{{shop}}', label: 'Shop name', labelBn: 'দোকানের নাম' },
  { token: '{{party}}', label: 'Party name', labelBn: 'পার্টির নাম' },
  { token: '{{amount}}', label: 'Amount (৳)', labelBn: 'টাকার পরিমাণ' },
  { token: '{{date}}', label: 'Date', labelBn: 'তারিখ' },
  { token: '{{phone}}', label: 'Shop phone', labelBn: 'দোকানের ফোন' },
]);

export function defaultSmsTemplates(): Record<SmsAlertTypeId, SmsTemplatePair> {
  return {
    customer_due: {
      en: 'Dear {{party}}, your current due at {{shop}} is BDT {{amount}} as of {{date}}. Please pay at your convenience. Call: {{phone}}',
      bn: 'প্রিয় {{party}}, {{date}} পর্যন্ত {{shop}}-এ আপনার বকেয়া {{amount}} টাকা। সুবিধামতো পরিশোধ করার অনুরোধ রইল। যোগাযোগ: {{phone}}',
    },
    customer_overdue: {
      en: 'Reminder from {{shop}}: Dear {{party}}, your overdue balance of BDT {{amount}} is pending. Kindly clear it soon. Contact: {{phone}}',
      bn: '{{shop}} থেকে স্মরণিকা: প্রিয় {{party}}, আপনার {{amount}} টাকা বকেয়া মেয়াদোত্তীর্ণ হয়েছে। অনুগ্রহ করে দ্রুত পরিশোধ করুন। ফোন: {{phone}}',
    },
    borrower_due: {
      en: 'Dear {{party}}, gentle reminder regarding your loan balance of BDT {{amount}} with {{shop}} as of {{date}}. Contact: {{phone}}',
      bn: 'প্রিয় {{party}}, {{date}} পর্যন্ত {{shop}}-এর কাছে আপনার ঋণের স্থিতি {{amount}} টাকা। সময়মতো পরিশোধের অনুরোধ রইল। ফোন: {{phone}}',
    },
    lender_repayment: {
      en: 'Dear {{party}}, update from {{shop}}: current lender balance is BDT {{amount}} as of {{date}}. Contact {{phone}} for settlement details.',
      bn: 'সম্মানিত {{party}}, {{shop}} থেকে আপডেট: {{date}} পর্যন্ত আপনার পাওনা ঋণ {{amount}} টাকা। বিস্তারিত জানতে যোগাযোগ: {{phone}}',
    },
    supplier_payment: {
      en: 'Dear {{party}}, {{shop}} records a supplier payable balance of BDT {{amount}} as of {{date}}. Contact: {{phone}}',
      bn: 'সম্মানিত {{party}}, {{date}} পর্যন্ত {{shop}}-এর হিসাবে আপনার পাওনা {{amount}} টাকা। যোগাযোগ: {{phone}}',
    },
    payment_received: {
      en: 'Thank you {{party}}! {{shop}} received your payment of BDT {{amount}} on {{date}}. Contact: {{phone}}',
      bn: 'ধন্যবাদ {{party}}! {{date}} তারিখে {{shop}}-এ আপনার {{amount}} টাকা জমা হয়েছে। যোগাযোগ: {{phone}}',
    },
  };
}

export function defaultSmsAlertConfig(): SmsAlertConfig {
  return {
    providerId: 'none',
    senderId: '',
    defaultLanguage: 'bn',
    overdueDays: 15,
    autoReminders: {
      customerDue: true,
      customerOverdue: true,
      borrowerDue: true,
      lenderDue: false,
      supplierPayment: false,
      paymentReceived: true,
    },
    templates: defaultSmsTemplates(),
  };
}

const BN_DIGITS = '০১২৩৪৫৬৭৮৯';
const GSM7_RE = /^[\r\n\x20-\x7E£¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ¤¡ÄÖÑÜ§¿äöñüà]*$/;

function toLatinDigits(raw: string): string {
  return raw.replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)));
}

/**
 * Normalizes a Bangladesh mobile number to E.164 (`+8801XXXXXXXXX`).
 * Returns null if missing or invalid.
 */
export function normalizeBdSmsPhone(raw?: string | null): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const cleaned = toLatinDigits(raw).trim().replace(/[\s\-()]/g, '');
  if (/^\+?8801[3-9]\d{8}$/.test(cleaned)) {
    return cleaned.startsWith('+') ? cleaned : `+${cleaned}`;
  }
  if (/^01[3-9]\d{8}$/.test(cleaned)) {
    return `+88${cleaned}`;
  }
  if (/^1[3-9]\d{8}$/.test(cleaned)) {
    return `+880${cleaned}`;
  }
  return null;
}

export function buildNativeSmsUrl(phone: string | null | undefined, message: string): string {
  const normalized = normalizeBdSmsPhone(phone);
  const body = encodeURIComponent(message.trim());
  return normalized ? `sms:${normalized}?body=${body}` : `sms:?body=${body}`;
}

export function countSmsSegments(message: string): {
  chars: number;
  encoding: 'GSM-7' | 'UCS-2';
  perSegment: number;
  segments: number;
} {
  const text = message ?? '';
  const chars = text.length;
  const isGsm = GSM7_RE.test(text);
  const encoding: 'GSM-7' | 'UCS-2' = isGsm ? 'GSM-7' : 'UCS-2';
  if (chars === 0) {
    return { chars: 0, encoding, perSegment: isGsm ? 160 : 70, segments: 0 };
  }
  const singleLimit = isGsm ? 160 : 70;
  const multiLimit = isGsm ? 153 : 67;
  if (chars <= singleLimit) {
    return { chars, encoding, perSegment: singleLimit, segments: 1 };
  }
  return {
    chars,
    encoding,
    perSegment: multiLimit,
    segments: Math.ceil(chars / multiLimit),
  };
}

export function formatSmsTaka(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.abs(amount) : 0;
  const hasFraction = Math.round(safe * 100) % 100 !== 0;
  return safe.toLocaleString('en-IN', {
    minimumFractionDigits: hasFraction ? 2 : 0,
    maximumFractionDigits: 2,
  });
}

export function renderSmsTemplate(
  template: string,
  vars: {
    shop: string;
    party: string;
    amount: number | string;
    date: string;
    phone?: string;
  },
): string {
  const formattedAmount =
    typeof vars.amount === 'number' ? formatSmsTaka(vars.amount) : String(vars.amount || '0');
  const values: Record<string, string> = {
    shop: (vars.shop || 'HisabIQ').trim(),
    party: (vars.party || 'Customer').trim(),
    amount: formattedAmount,
    date: (vars.date || new Date().toISOString().slice(0, 10)).trim(),
    phone: (vars.phone || '').trim() || '—',
  };
  return template.replace(/\{\{(shop|party|amount|date|phone)\}\}/g, (_, key: string) => values[key] ?? '');
}

export function resolveAlertTypeForRole(
  role: string | undefined,
  balance = 0,
): SmsAlertTypeId {
  const normalized = (role || '').trim().toLowerCase();
  if (normalized === 'borrower') return 'borrower_due';
  if (normalized === 'lender') return 'lender_repayment';
  if (normalized === 'supplier' || normalized === 'vendor') return 'supplier_payment';
  if (balance < 0 && normalized !== 'customer') return 'supplier_payment';
  return 'customer_due';
}

/**
 * Extracts reminder-eligible parties across Customer, Borrower, Lender, and Supplier roles
 * without collapsing or netting distinct financial roles.
 */
export function extractReminderCandidates(parties: readonly Party[]): SmsReminderCandidate[] {
  const out: SmsReminderCandidate[] = [];
  for (const party of parties) {
    if (!party || party.status === 'Inactive') continue;
    const rawBalance = Number(party.balance ?? 0);
    if (!Number.isFinite(rawBalance) || Math.abs(rawBalance) < 0.01) continue;

    const roles = Array.isArray(party.roles) && party.roles.length > 0 ? party.roles : (['Customer'] as PartyRole[]);
    let primaryRole: 'Customer' | 'Borrower' | 'Lender' | 'Supplier' | null = null;
    if (rawBalance > 0) {
      if (roles.includes('Borrower') && !roles.includes('Customer')) primaryRole = 'Borrower';
      else if (roles.includes('Customer')) primaryRole = 'Customer';
      else if (roles.includes('Borrower')) primaryRole = 'Borrower';
      else if (roles.includes('Supplier')) primaryRole = 'Supplier';
      else if (roles.includes('Lender')) primaryRole = 'Lender';
    } else {
      if (roles.includes('Lender') && !roles.includes('Supplier')) primaryRole = 'Lender';
      else if (roles.includes('Supplier')) primaryRole = 'Supplier';
      else if (roles.includes('Lender')) primaryRole = 'Lender';
      else if (roles.includes('Customer')) primaryRole = 'Customer';
      else if (roles.includes('Borrower')) primaryRole = 'Borrower';
    }
    if (!primaryRole) continue;

    const direction: 'receivable' | 'payable' = rawBalance > 0 ? 'receivable' : 'payable';
    out.push({
      partyId: party.id,
      name: party.name,
      nameBn: party.nameBn,
      phone: party.phone || '',
      normalizedPhone: normalizeBdSmsPhone(party.phone),
      role: primaryRole,
      roles,
      amount: Math.round(Math.abs(rawBalance) * 100) / 100,
      direction,
      defaultAlertType: resolveAlertTypeForRole(primaryRole, rawBalance),
      area: party.area || '',
      lastActivity: party.lastActivity || '',
    });
  }

  return out.sort((a, b) => b.amount - a.amount);
}

const VALID_PROVIDERS = new Set<SmsProviderId>(SMS_PROVIDER_OPTIONS.map((p) => p.id));
const VALID_ALERT_TYPES = new Set<SmsAlertTypeId>(SMS_ALERT_TYPES.map((t) => t.id));
const listeners = new Set<() => void>();

// Referentially stable snapshot cache for React 19 useSyncExternalStore consumers.
const DEFAULT_EMPTY_STATE: SmsReminderState = Object.freeze({
  config: defaultSmsAlertConfig(),
  outbox: Object.freeze([]),
});
let cachedBrowserRaw: string | null | undefined = undefined;
let cachedBrowserState: SmsReminderState | null = null;

function notifyListeners(): void {
  listeners.forEach((fn) => fn());
}

export function subscribeSmsReminderState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function browserStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function sanitizeConfig(raw: unknown): SmsAlertConfig {
  const base = defaultSmsAlertConfig();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const r = raw as Partial<SmsAlertConfig>;
  const providerId: SmsProviderId = VALID_PROVIDERS.has(r.providerId as SmsProviderId)
    ? (r.providerId as SmsProviderId)
    : base.providerId;
  const senderId = typeof r.senderId === 'string' ? r.senderId.trim().slice(0, 20) : '';
  const defaultLanguage: SmsLanguage = r.defaultLanguage === 'en' ? 'en' : 'bn';
  const overdueDays =
    typeof r.overdueDays === 'number' && Number.isFinite(r.overdueDays) && r.overdueDays >= 1
      ? Math.min(365, Math.trunc(r.overdueDays))
      : base.overdueDays;
  const autoRaw = r.autoReminders && typeof r.autoReminders === 'object' ? r.autoReminders : {};
  const autoReminders: SmsAutoReminderToggles = {
    customerDue: typeof autoRaw.customerDue === 'boolean' ? autoRaw.customerDue : base.autoReminders.customerDue,
    customerOverdue: typeof autoRaw.customerOverdue === 'boolean' ? autoRaw.customerOverdue : base.autoReminders.customerOverdue,
    borrowerDue: typeof autoRaw.borrowerDue === 'boolean' ? autoRaw.borrowerDue : base.autoReminders.borrowerDue,
    lenderDue: typeof autoRaw.lenderDue === 'boolean' ? autoRaw.lenderDue : base.autoReminders.lenderDue,
    supplierPayment: typeof autoRaw.supplierPayment === 'boolean' ? autoRaw.supplierPayment : base.autoReminders.supplierPayment,
    paymentReceived: typeof autoRaw.paymentReceived === 'boolean' ? autoRaw.paymentReceived : base.autoReminders.paymentReceived,
  };
  const templates = defaultSmsTemplates();
  if (r.templates && typeof r.templates === 'object') {
    for (const id of VALID_ALERT_TYPES) {
      const pair = (r.templates as Partial<Record<SmsAlertTypeId, Partial<SmsTemplatePair>>>)[id];
      if (pair && typeof pair === 'object') {
        templates[id] = {
          en: typeof pair.en === 'string' && pair.en.trim() ? pair.en.slice(0, 600) : templates[id].en,
          bn: typeof pair.bn === 'string' && pair.bn.trim() ? pair.bn.slice(0, 600) : templates[id].bn,
        };
      }
    }
  }
  return {
    providerId,
    senderId,
    defaultLanguage,
    overdueDays,
    autoReminders,
    templates,
  };
}

function parseRawSmsState(raw: string | null): SmsReminderState {
  if (!raw) return DEFAULT_EMPTY_STATE;
  try {
    const parsed = JSON.parse(raw) as Partial<SmsReminderState> | null;
    if (!parsed || typeof parsed !== 'object') {
      return DEFAULT_EMPTY_STATE;
    }
    const config = sanitizeConfig(parsed.config);
    const outbox = Array.isArray(parsed.outbox)
      ? parsed.outbox
          .filter((item): item is SmsOutboxEntry => Boolean(item && typeof item === 'object' && typeof item.id === 'string'))
          .slice(0, 200)
      : [];
    return { config, outbox };
  } catch {
    return DEFAULT_EMPTY_STATE;
  }
}

export function readSmsReminderState(storage?: StorageLike | null): SmsReminderState {
  if (storage !== undefined) {
    if (!storage || typeof storage.getItem !== 'function') {
      return { config: defaultSmsAlertConfig(), outbox: [] };
    }
    try {
      return parseRawSmsState(storage.getItem(SMS_STORAGE_KEY));
    } catch {
      return { config: defaultSmsAlertConfig(), outbox: [] };
    }
  }

  const target = browserStorage();
  if (!target || typeof target.getItem !== 'function') {
    if (cachedBrowserState !== null && cachedBrowserRaw === undefined) {
      return cachedBrowserState;
    }
    return DEFAULT_EMPTY_STATE;
  }
  try {
    const raw = target.getItem(SMS_STORAGE_KEY);
    if (cachedBrowserState !== null && raw === cachedBrowserRaw) {
      return cachedBrowserState;
    }
    const next = parseRawSmsState(raw);
    cachedBrowserRaw = raw;
    cachedBrowserState = next;
    return next;
  } catch {
    return cachedBrowserState ?? DEFAULT_EMPTY_STATE;
  }
}

function writeSmsReminderState(state: SmsReminderState, storage?: StorageLike | null): void {
  const serialized = JSON.stringify(state);
  if (storage === undefined) {
    const target = browserStorage();
    if (target && typeof target.setItem === 'function') {
      try {
        target.setItem(SMS_STORAGE_KEY, serialized);
      } catch {
        /* Ignore storage quota errors. */
      }
      try {
        cachedBrowserRaw = target.getItem(SMS_STORAGE_KEY);
      } catch {
        cachedBrowserRaw = serialized;
      }
    } else {
      cachedBrowserRaw = undefined;
    }
    cachedBrowserState = state;
  } else if (storage && typeof storage.setItem === 'function') {
    try {
      storage.setItem(SMS_STORAGE_KEY, serialized);
    } catch {
      /* Ignore storage quota errors. */
    }
  }
  notifyListeners();
}

export function hydrateSmsReminderState(
  remote: {
    readonly config?: SmsAlertConfig | null;
    readonly outbox?: readonly SmsOutboxEntry[] | null;
  },
  storage?: StorageLike | null,
): SmsReminderState {
  const current = readSmsReminderState(storage);
  const nextConfig = remote.config ? sanitizeConfig(remote.config) : current.config;
  const nextOutbox = Array.isArray(remote.outbox)
    ? remote.outbox
        .filter((item): item is SmsOutboxEntry => Boolean(item && typeof item === 'object' && typeof item.id === 'string'))
        .slice(0, 200)
    : current.outbox;
  const next: SmsReminderState = { config: nextConfig, outbox: nextOutbox };
  writeSmsReminderState(next, storage);
  return next;
}

export function saveSmsAlertConfig(
  nextConfig: SmsAlertConfig,
  storage?: StorageLike | null,
): SmsAlertConfig {
  const current = readSmsReminderState(storage);
  const clean = sanitizeConfig(nextConfig);
  writeSmsReminderState({ ...current, config: clean }, storage);
  return clean;
}

export function appendSmsOutboxEntry(
  input: {
    id?: string;
    createdAt?: string;
    partyId: string;
    partyName: string;
    role: PartyRole;
    phone: string | null;
    alertType: SmsAlertTypeId;
    language: SmsLanguage;
    message: string;
    status: SmsOutboxStatus;
    providerId?: string;
    providerMessageId?: string;
    error?: string;
  },
  storage?: StorageLike | null,
): SmsOutboxEntry {
  const current = readSmsReminderState(storage);
  const seg = countSmsSegments(input.message);
  const entry: SmsOutboxEntry = {
    id: input.id || `sms-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    createdAt: input.createdAt || new Date().toISOString(),
    partyId: input.partyId,
    partyName: input.partyName,
    role: input.role,
    phone: normalizeBdSmsPhone(input.phone) ?? (input.phone?.trim() || null),
    alertType: VALID_ALERT_TYPES.has(input.alertType) ? input.alertType : 'customer_due',
    language: input.language === 'en' ? 'en' : 'bn',
    message: input.message.trim().slice(0, 800),
    segments: seg.segments,
    encoding: seg.encoding,
    status: input.status,
    ...(input.providerId ? { providerId: input.providerId } : {}),
    ...(input.providerMessageId ? { providerMessageId: input.providerMessageId } : {}),
    ...(input.error ? { error: input.error } : {}),
  };
  writeSmsReminderState(
    {
      config: current.config,
      outbox: [entry, ...current.outbox.filter((item) => item.id !== entry.id)].slice(0, 200),
    },
    storage,
  );
  return entry;
}

export function clearSmsOutbox(storage?: StorageLike | null): void {
  const current = readSmsReminderState(storage);
  writeSmsReminderState({ config: current.config, outbox: [] }, storage);
}
