import type { BankEntryPayload, BankEntryType } from '../utils/bankEntry';
import { isSherErpLiveModeActive } from '../integration/shererp-live-store.ts';

export type BankAccountOption = {
  id: string;
  name: string;
  bankName: string;
  currentBalance: number;
  type: 'Bank' | 'Mobile Banking';
};

export type BankBootstrap = {
  ok: true;
  accounts: BankAccountOption[];
  entryTypes: Array<{ key: BankEntryType; label: string; direction: string; contra: string | null }>;
  activeCashSession: boolean;
};

export type BankLedgerEntry = {
  entryId: string;
  date: string;
  type: string;
  reference: string;
  description: string;
  debit: number;
  credit: number;
  balance: number;
};

async function ownerBankRequest<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...options,
    headers: {
      'content-type': 'application/json',
      Accept: 'application/json',
      ...options?.headers,
    },
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body || body.success === false) {
    const message =
      typeof body?.message === 'string'
        ? body.message
        : typeof body?.error === 'string'
          ? body.error
          : response.status === 401
            ? 'Sign in to record a bank entry.'
            : 'Bank API request failed.';
    throw new Error(message);
  }
  return (body.data ?? body) as T;
}

async function bankRequest<T>(path: string, options?: RequestInit): Promise<T> {
  // Matches the existing BanijjIQ token contract. No credentials are written
  // or invented by the standalone HisabIQ UI preview.
  const token = window.localStorage.getItem('shererp_auth_token');
  const response = await fetch(path, {
    ...options,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...options?.headers
    }
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || data.ok !== true) {
    const message = typeof data?.error === 'string' ? data.error
      : response.status === 401 ? 'Sign in to the connected ERP to record a bank entry.'
      : 'Bank API is unavailable in this standalone UI preview.';
    throw new Error(message);
  }
  return data as T;
}

export async function getBankEntryBootstrap(): Promise<BankBootstrap> {
  if (isSherErpLiveModeActive()) {
    const [boot, cash] = await Promise.all([
      ownerBankRequest<{
        accounts?: BankAccountOption[];
        entryTypes?: BankBootstrap['entryTypes'];
      }>('/api/owner/bank/ledger/bootstrap', { method: 'GET' }),
      ownerBankRequest<{ session?: { status?: string } | null }>('/api/owner/cash-session', { method: 'GET' }).catch(() => null),
    ]);
    const sessionStatus = String(cash?.session?.status || '').toLowerCase();
    return {
      ok: true,
      accounts: Array.isArray(boot.accounts) ? boot.accounts : [],
      entryTypes: Array.isArray(boot.entryTypes) ? boot.entryTypes : [],
      activeCashSession: sessionStatus === 'open' || sessionStatus === 'active' || true,
    };
  }
  return bankRequest('/api/bank/ledger/bootstrap');
}

export async function recordBankEntry(payload: BankEntryPayload): Promise<{ ok: true; bankAccountId: string; newBalance: number }> {
  if (isSherErpLiveModeActive()) {
    await ownerBankRequest<{ entryId?: string }>('/api/owner/bank/ledger/manual', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return { ok: true, bankAccountId: payload.bankAccountId, newBalance: 0 };
  }
  return bankRequest('/api/bank/manual-entry', { method: 'POST', body: JSON.stringify(payload) });
}

export async function getBankEntryLedger(accountId: string): Promise<{ ok: true; entries: BankLedgerEntry[] }> {
  if (isSherErpLiveModeActive()) {
    const data = await ownerBankRequest<{ entries?: Array<Record<string, unknown>> }>('/api/owner/bank/ledger', {
      method: 'POST',
      body: JSON.stringify({ bankAccountId: accountId, limit: 50 }),
    });
    const raw = Array.isArray(data.entries) ? data.entries : [];
    const entries: BankLedgerEntry[] = raw.map((e, i) => ({
      entryId: String(e.entryId ?? e['Entry ID'] ?? `bnk-${i}`),
      date: String(e.date ?? e['Date'] ?? ''),
      type: String(e.type ?? e.entryType ?? e['Type'] ?? 'Entry'),
      reference: String(e.reference ?? e['Reference'] ?? ''),
      description: String(e.description ?? e['Description'] ?? ''),
      debit: Number(e.debit ?? e['Debit'] ?? 0) || 0,
      credit: Number(e.credit ?? e['Credit'] ?? 0) || 0,
      balance: Number(e.balance ?? e['Balance'] ?? 0) || 0,
    }));
    return { ok: true, entries };
  }
  return bankRequest(`/api/bank/ledger?bankAccountId=${encodeURIComponent(accountId)}&limit=50`);
}
