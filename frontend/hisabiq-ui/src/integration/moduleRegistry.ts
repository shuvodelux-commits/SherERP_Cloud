export type ConnectedModuleStatus = 'live' | 'pending' | 'unavailable';

export interface ConnectedModuleDescriptor {
  readonly id: string;
  readonly label: string;
  readonly bn: string;
  readonly status: ConnectedModuleStatus;
  readonly targetPhase: string;
  readonly reason?: string;
  readonly reasonBn?: string;
}

export interface SherErpGatedFeature {
  readonly key: string;
  readonly label: string;
  readonly bn: string;
  readonly reason: string;
  readonly reasonBn: string;
}

/**
 * Approved 14 backend capability gaps between hisabiq_ui and SherERP_Cloud D1 backend.
 * Kept explicitly gated with honest bilingual notices instead of mounting preview fixture stores.
 */
export const SHERERP_GATED_FEATURES: readonly SherErpGatedFeature[] = Object.freeze([
  { key: 'quotations', label: 'Quotations & Estimates', bn: 'কোটেশন ও অনুমান', reason: 'Quotations are not available in SherERP_Cloud backend yet.', reasonBn: 'SherERP_Cloud ব্যাকএন্ডে কোটেশন এখনো যুক্ত হয়নি।' },
  { key: 'online-sales', label: 'Online Sales & COD', bn: 'অনলাইন বিক্রি ও সিওডি', reason: 'Online order & courier COD tracking is not available in SherERP_Cloud backend yet.', reasonBn: 'অনলাইন অর্ডার ও কুরিয়ার সিওডি এখনো ব্যাকএন্ডে নেই।' },
  { key: 'warranty', label: 'Warranty Management', bn: 'ওয়ারেন্টি ব্যবস্থাপনা', reason: 'Warranty claim tracking is not available in SherERP_Cloud backend yet.', reasonBn: 'ওয়ারেন্টি ট্র্যাকিং এখনো ব্যাকএন্ডে যুক্ত হয়নি।' },
  { key: 'cheques', label: 'Cheques Register', bn: 'চেক রেজিস্টার', reason: 'Cheque register & clearance tracking is not available in SherERP_Cloud backend yet.', reasonBn: 'চেক রেজিস্টার এখনো ব্যাকএন্ডে যুক্ত হয়নি।' },
  { key: 'double-entry-gl', label: 'Double-Entry GL (Vouchers / Trial Balance / CoA)', bn: 'ডাবল-এন্ট্রি হিসাব (ভাউচার / ট্রায়াল ব্যালান্স)', reason: 'Chart of Accounts, Journal Vouchers, and Trial Balance APIs are not in SherERP_Cloud yet. Use Money Accounts, Bank Entry, and Reports.', reasonBn: 'ভাউচার, ট্রায়াল ব্যালান্স ও চার্ট অব অ্যাকাউন্টস এখনো নেই। মানি অ্যাকাউন্টস, ব্যাংক এন্ট্রি ও রিপোর্ট ব্যবহার করুন।' },
  { key: 'notifications', label: 'Notifications & SMS', bn: 'এসএমএস ও নোটিফিকেশন', reason: 'SMS gateway & notification feed endpoints are not available in SherERP_Cloud yet.', reasonBn: 'এসএমএস ও নোটিফিকেশন এখনো ব্যাকএন্ডে যুক্ত হয়নি।' },
  { key: 'bundles-installments', label: 'Product Bundles & Installments (EMI)', bn: 'বান্ডেল ও কিস্তি (EMI)', reason: 'Product bundles and EMI installment schedules are not available in SherERP_Cloud yet.', reasonBn: 'প্রোডাক্ট বান্ডেল ও কিস্তি সুবিধা এখনো ব্যাকএন্ডে নেই।' },
  { key: 'product-images-bulk-import', label: 'Product Images & Bulk CSV/Excel Import', bn: 'পণ্যের ছবি ও বাল্ক ইমপোর্ট', reason: 'Product image storage and bulk CSV/Excel import endpoints are not available in SherERP_Cloud yet.', reasonBn: 'পণ্যের ছবি ও বাল্ক ইমপোর্ট এখনো ব্যাকএন্ডে যুক্ত হয়নি।' },
  { key: 'customer-groups-purchase-drafts', label: 'Customer Groups, Purchase Drafts & Landed Costs', bn: 'ক্রেতা গ্রুপ, ক্রয় খসড়া ও ল্যান্ডেড কস্ট', reason: 'Customer groups, 30-day purchase drafts, and landed-cost endpoints are not in SherERP_Cloud yet.', reasonBn: 'ক্রেতা গ্রুপ, ক্রয় খসড়া ও ল্যান্ডেড কস্ট এখনো ব্যাকএন্ডে নেই।' },
  { key: 'reopen-cash-session', label: 'Reopen Closed Cash Session', bn: 'বন্ধ ক্যাশ সেশন পুনরায় খোলা', reason: 'Reopening closed cash sessions is disabled by SherERP_Cloud accounting policy.', reasonBn: 'হিসাবের নিরাপত্তার জন্য বন্ধ ক্যাশ সেশন পুনরায় খোলা বন্ধ আছে।' },
  { key: 'global-search-audit', label: 'Global Search & Unified Audit Ledger', bn: 'গ্লোবাল সার্চ ও অডিট লেজার', reason: 'Cross-module global search and unified audit ledger are not available yet.', reasonBn: 'গ্লোবাল সার্চ ও ইউনিফায়েড অডিট লেজার এখনো ব্যাকএন্ডে নেই।' },
  { key: 'recycle-bin-restore', label: 'Recycle Bin Restore', bn: 'রিসাইকেল বিন রিস্টোর', reason: 'SherERP_Cloud keeps an immutable deletion log (owner_delete_log); undelete/restore is disabled.', reasonBn: 'SherERP_Cloud-এ ডিলিট লগ স্থায়ী; রিস্টোর সুবিধা বন্ধ রাখা হয়েছে।' },
  { key: 'saas-admin-subscription', label: 'SaaS Admin & Subscription Billing', bn: 'সাবস্ক্রিপশন ও প্ল্যাটফর্ম অ্যাডমিন', reason: 'Platform admin runs on a separate Cloudflare Worker; subscription billing is managed externally.', reasonBn: 'প্ল্যাটফর্ম অ্যাডমিন আলাদা ওয়ার্কারে চলে এবং সাবস্ক্রিপশন এখানে উপলব্ধ নয়।' },
  { key: 'password-pin-recovery', label: 'Password/PIN Login, Signup & Recovery', bn: 'পাসওয়ার্ড/পিন লগইন ও রিকভারি', reason: 'SherERP_Cloud uses Google OAuth + HttpOnly session cookies at /.', reasonBn: 'SherERP_Cloud-এ লগইন Google সাইন-ইন ও নিরাপদ কুকির মাধ্যমে হয়।' },
]);

const SHERERP_GATED_BY_ROUTE: Record<string, string> = {
  quotations: 'quotations',
  'online-sales': 'online-sales',
  warranty: 'warranty',
  notifications: 'notifications',
  search: 'global-search-audit',
  'audit-ledger': 'global-search-audit',
  'recycle-bin': 'recycle-bin-restore',
  subscription: 'saas-admin-subscription',
  support: 'saas-admin-subscription',
};

const SHERERP_GATED_ACCOUNT_TABS = new Set(['vouchers', 'ledger', 'trial', 'statements', 'chart']);

export function resolveSherErpModule(pathname: string, search = ''): ConnectedModuleDescriptor {
  const base = resolveConnectedModule(pathname);
  const params = new URLSearchParams(search);
  const tab = params.get('tab') || '';

  if (base.id === 'finance' && tab === 'cheques') {
    const g = SHERERP_GATED_FEATURES.find(f => f.key === 'cheques')!;
    return { id: 'cheques', label: g.label, bn: g.bn, status: 'unavailable', targetPhase: 'Not in backend', reason: g.reason, reasonBn: g.reasonBn };
  }
  if (base.id === 'accounts' && SHERERP_GATED_ACCOUNT_TABS.has(tab)) {
    const g = SHERERP_GATED_FEATURES.find(f => f.key === 'double-entry-gl')!;
    return { id: `accounts-${tab}`, label: g.label, bn: g.bn, status: 'unavailable', targetPhase: 'Not in backend', reason: g.reason, reasonBn: g.reasonBn };
  }
  const gatedKey = SHERERP_GATED_BY_ROUTE[base.id];
  if (gatedKey) {
    const g = SHERERP_GATED_FEATURES.find(f => f.key === gatedKey)!;
    return { id: base.id, label: g.label, bn: g.bn, status: 'unavailable', targetPhase: 'Not in backend', reason: g.reason, reasonBn: g.reasonBn };
  }
  return base;
}

const REGISTRY: Record<string, ConnectedModuleDescriptor> = {
  dashboard: { id: 'dashboard', label: 'Dashboard', bn: 'ড্যাশবোর্ড', status: 'live', targetPhase: 'Phase 1B / Phase 6' },
  settings: { id: 'settings', label: 'Settings', bn: 'সেটিংস', status: 'live', targetPhase: 'Phase 2' },
  products: { id: 'products', label: 'Products & Inventory', bn: 'পণ্য ও স্টক', status: 'live', targetPhase: 'Phase 3' },
  parties: { id: 'parties', label: 'Parties & Ledgers', bn: 'ক্রেতা ও সরবরাহকারী', status: 'live', targetPhase: 'Phase 4' },
  finance: { id: 'finance', label: 'Finance & Counter', bn: 'ফাইন্যান্স ও কাউন্টার', status: 'live', targetPhase: 'Phase 4' },
  counter: { id: 'counter', label: 'Counter', bn: 'কাউন্টার', status: 'live', targetPhase: 'Phase 4' },
  accounts: { id: 'accounts', label: 'Accounts', bn: 'অ্যাকাউন্টস', status: 'live', targetPhase: 'Phase 4' },
  pos: { id: 'pos', label: 'POS / New Sale', bn: 'পিওএস / নতুন বিক্রি', status: 'live', targetPhase: 'Phase 5' },
  sales: { id: 'sales', label: 'Sales', bn: 'বিক্রি', status: 'live', targetPhase: 'Phase 5' },
  purchases: { id: 'purchases', label: 'Purchases', bn: 'ক্রয়', status: 'live', targetPhase: 'Phase 5' },
  expenses: { id: 'expenses', label: 'Expenses', bn: 'খরচ', status: 'pending', targetPhase: 'Phase 6' },
  daybook: { id: 'daybook', label: 'Daybook', bn: 'ডে-বুক', status: 'pending', targetPhase: 'Phase 6' },
  'audit-ledger': { id: 'audit-ledger', label: 'Audit Ledger', bn: 'অডিট লেজার', status: 'pending', targetPhase: 'Phase 6' },
  search: { id: 'search', label: 'Global Search', bn: 'সবখানে খুঁজুন', status: 'pending', targetPhase: 'Phase 6' },
  quotations: { id: 'quotations', label: 'Quotations', bn: 'কোটেশন', status: 'pending', targetPhase: 'Phase 7' },
  vendors: { id: 'vendors', label: 'Vendors', bn: 'ভেন্ডর', status: 'pending', targetPhase: 'Phase 7' },
  'vendors-v2': { id: 'vendors-v2', label: 'Vendors V2', bn: 'ভেন্ডর V2', status: 'pending', targetPhase: 'Phase 7' },
  warranty: { id: 'warranty', label: 'Warranty', bn: 'ওয়ারেন্টি', status: 'pending', targetPhase: 'Phase 7' },
  reconciliation: { id: 'reconciliation', label: 'Reconciliation', bn: 'রিকনসিলিয়েশন', status: 'pending', targetPhase: 'Phase 7' },
  'online-sales': { id: 'online-sales', label: 'Online Sales & COD', bn: 'অনলাইন বিক্রি', status: 'pending', targetPhase: 'Phase 7' },
  notifications: { id: 'notifications', label: 'Notifications', bn: 'নোটিফিকেশন', status: 'pending', targetPhase: 'Phase 7' },
  'recycle-bin': { id: 'recycle-bin', label: 'Recycle Bin', bn: 'রিসাইকেল বিন', status: 'pending', targetPhase: 'Phase 8' },
  subscription: { id: 'subscription', label: 'Subscription', bn: 'সাবস্ক্রিপশন', status: 'pending', targetPhase: 'Phase 8' },
  support: { id: 'support', label: 'Support', bn: 'সাপোর্ট', status: 'pending', targetPhase: 'Phase 8' },
  reports: { id: 'reports', label: 'Reports', bn: 'রিপোর্ট', status: 'pending', targetPhase: 'Reports phase' },
};

export function resolveConnectedModule(pathname: string): ConnectedModuleDescriptor {
  const segments = pathname.split('/').filter(Boolean);
  const key = segments[0] === 'app' ? (segments[1] ?? 'dashboard') : 'unknown';
  return (
    REGISTRY[key] ?? {
      id: key,
      label: 'Module',
      bn: 'মডিউল',
      status: 'pending',
      targetPhase: 'Upcoming phase',
    }
  );
}
