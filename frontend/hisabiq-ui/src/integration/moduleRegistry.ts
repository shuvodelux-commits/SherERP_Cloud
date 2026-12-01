export type ConnectedModuleStatus = 'live' | 'pending';

export interface ConnectedModuleDescriptor {
  readonly id: string;
  readonly label: string;
  readonly bn: string;
  readonly status: ConnectedModuleStatus;
  readonly targetPhase: string;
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
