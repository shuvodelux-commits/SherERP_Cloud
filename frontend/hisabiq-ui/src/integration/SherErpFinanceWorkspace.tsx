import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Banknote,
  Building2,
  ReceiptText,
  RefreshCw,
  Search,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import { Button } from '../components/Button';
import { useUiCopy } from '../i18n/useUiCopy';
import { useSession } from './SessionProvider.tsx';
import {
  fetchSherErpFinance,
  type SherErpFinanceResult,
} from './shererp-finance-adapter.ts';

function formatMoney(amount: number, symbol = '৳'): string {
  const formatted = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(amount) ? amount : 0);
  return `${symbol}${formatted}`;
}

function formatDhakaTime(ms: number | null): string {
  if (!ms) return '';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Dhaka',
      hour: '2-digit',
      minute: '2-digit',
      day: '2-digit',
      month: 'short',
    }).format(new Date(ms));
  } catch {
    return '';
  }
}

type FinanceTab = 'accounts' | 'expenses';

export function SherErpFinanceWorkspace() {
  const { offlineMode } = useSession();
  const { text } = useUiCopy();
  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState<SherErpFinanceResult | null>(null);
  const [activeTab, setActiveTab] = useState<FinanceTab>('accounts');
  const [query, setQuery] = useState('');
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadFinance = useCallback(async () => {
    setLoading(true);
    const next = await fetchSherErpFinance({
      isOnline: () => !offlineMode && (typeof navigator === 'undefined' ? true : navigator.onLine !== false),
    });
    if (!mountedRef.current) return;
    setResult(next);
    setLoading(false);
  }, [offlineMode]);

  useEffect(() => {
    void loadFinance();
  }, [loadFinance]);

  const payload = result?.data ?? null;
  const source = result?.source ?? (loading ? 'loading' : 'empty-offline');
  const savedStamp = formatDhakaTime(result?.updatedAtMs ?? null);

  const filteredAccounts = useMemo(() => {
    if (!payload) return [];
    const q = query.trim().toLowerCase();
    if (!q) return payload.accounts;
    return payload.accounts.filter(
      acc =>
        acc.accountName.toLowerCase().includes(q) ||
        acc.bankName.toLowerCase().includes(q) ||
        acc.accountType.toLowerCase().includes(q) ||
        acc.accountNumber.toLowerCase().includes(q),
    );
  }, [payload, query]);

  const filteredExpenses = useMemo(() => {
    if (!payload) return [];
    const q = query.trim().toLowerCase();
    if (!q) return payload.expenses;
    return payload.expenses.filter(
      exp =>
        exp.expenseId.toLowerCase().includes(q) ||
        exp.category.toLowerCase().includes(q) ||
        exp.payee.toLowerCase().includes(q) ||
        exp.notes.toLowerCase().includes(q),
    );
  }, [payload, query]);

  return (
    <section
      aria-label={text('Finance, Cash & Bank', 'ফাইন্যান্স, ক্যাশ ও ব্যাংক')}
      data-shererp-finance=""
      data-shererp-finance-source={source}
      className="mx-auto max-w-6xl space-y-5"
    >
      <header className="rounded-xl border border-border bg-card p-5 shadow-card">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <p className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700 dark:text-teal-300">
              <ShieldCheck className="size-4" aria-hidden="true" />
              {source === 'offline-cache' || offlineMode
                ? text('Finance & Cash/Bank · Offline IndexedDB Snapshot', 'ফাইন্যান্স ও ব্যাংক · অফলাইন স্ন্যাপশট')
                : text('Finance & Cash/Bank · Live Cloudflare D1', 'ফাইন্যান্স ও ব্যাংক · লাইভ ক্লাউডফ্লেয়ার ডি১')}
            </p>
            <h1 className="text-xl font-semibold text-ink">
              {text('Finance, Cash & Expenses', 'ফাইন্যান্স, ক্যাশ ও খরচ')}
            </h1>
            <p className="text-[13px] text-ink-500">
              {text(
                'Live bank/MFS accounts, non-netting Owner/Lender/Borrower balances, and recent expenses cached for offline review.',
                'লাইভ ব্যাংক/এমএফএস হিসাব, মালিক/ঋণদাতা/ঋণগ্রহীতার পৃথক স্থিতি এবং খরচের তালিকা অফলাইনে দেখার জন্য সংরক্ষিত।',
              )}
              {savedStamp ? ` · ${text('Updated', 'আপডেট')}: ${savedStamp}` : ''}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!offlineMode && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={loading}
                className="gap-1.5"
                onClick={() => { void loadFinance(); }}
              >
                <RefreshCw className={'size-3.5 ' + (loading ? 'animate-spin' : '')} aria-hidden="true" />
                {text('Refresh', 'রিফ্রেশ')}
              </Button>
            )}
            <a
              href="/app"
              className="inline-flex h-9 items-center rounded-lg border border-border bg-background px-3 text-xs font-medium text-ink transition-colors hover:bg-ink-50"
            >
              {text('Manage in Classic ERP (/app)', 'পুরোনো ইআরপি (/app)')}
            </a>
          </div>
        </div>
      </header>

      {loading && !payload ? (
        <div role="status" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map(idx => (
            <div key={idx} className="h-24 animate-pulse rounded-xl border border-border bg-card p-4 shadow-card" />
          ))}
        </div>
      ) : payload ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-shererp-finance-summary="">
            <SummaryCard
              testId="bank-total"
              icon={<Banknote className="size-4 text-teal-600" aria-hidden="true" />}
              label={text('Active Bank & MFS', 'সক্রিয় ব্যাংক ও এমএফএস')}
              value={formatMoney(payload.totalBankBalance)}
              sub={text(`${payload.accounts.length} account(s)`, `${payload.accounts.length}টি অ্যাকাউন্ট`)}
            />
            <SummaryCard
              testId="owner-capital"
              icon={<Building2 className="size-4 text-emerald-600" aria-hidden="true" />}
              label={text('Owner Capital', 'মালিকের মূলধন')}
              value={formatMoney(payload.financeSummary.ownerCapital)}
              sub={text(
                `Owner advance: ${formatMoney(payload.financeSummary.ownerAdvance)}`,
                `মালিকের উত্তোলন: ${formatMoney(payload.financeSummary.ownerAdvance)}`,
              )}
            />
            <SummaryCard
              testId="outstanding-loan"
              icon={<ArrowUpRight className="size-4 text-orange-600" aria-hidden="true" />}
              label={text('Outstanding Loan', 'বকেয়া ঋণ (লোন)')}
              value={formatMoney(payload.financeSummary.outstandingLoan)}
              sub={text(
                `Lender credit: ${formatMoney(payload.financeSummary.lenderCredit)}`,
                `ঋণদাতার ক্রেডিট: ${formatMoney(payload.financeSummary.lenderCredit)}`,
              )}
            />
            <SummaryCard
              testId="borrower-receivable"
              icon={<ArrowDownLeft className="size-4 text-cyan-600" aria-hidden="true" />}
              label={text('Borrower Receivable', 'ঋণগ্রহীতার পাওনা')}
              value={formatMoney(payload.financeSummary.borrowerReceivable)}
              sub={text(
                `Borrower credit: ${formatMoney(payload.financeSummary.borrowerCredit)}`,
                `ঋণগ্রহীতার অগ্রিম: ${formatMoney(payload.financeSummary.borrowerCredit)}`,
              )}
            />
          </div>

          <div className="rounded-xl border border-border bg-card p-4 shadow-card space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex rounded-lg border border-border bg-background p-1">
                <button
                  type="button"
                  data-shererp-finance-tab="accounts"
                  onClick={() => setActiveTab('accounts')}
                  className={
                    'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ' +
                    (activeTab === 'accounts'
                      ? 'bg-teal-600 text-white'
                      : 'text-ink-600 hover:text-ink')
                  }
                >
                  <Wallet className="size-3.5" aria-hidden="true" />
                  {text(`Bank & MFS (${filteredAccounts.length})`, `ব্যাংক ও এমএফএস (${filteredAccounts.length})`)}
                </button>
                <button
                  type="button"
                  data-shererp-finance-tab="expenses"
                  onClick={() => setActiveTab('expenses')}
                  className={
                    'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ' +
                    (activeTab === 'expenses'
                      ? 'bg-teal-600 text-white'
                      : 'text-ink-600 hover:text-ink')
                  }
                >
                  <ReceiptText className="size-3.5" aria-hidden="true" />
                  {text(`Expenses (${filteredExpenses.length})`, `খরচসমূহ (${filteredExpenses.length})`)}
                </button>
              </div>

              <label className="relative flex-1 min-w-[180px] max-w-xs">
                <span className="sr-only">{text('Search accounts or expenses', 'অ্যাকাউন্ট বা খরচ খুঁজুন')}</span>
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-400" aria-hidden="true" />
                <input
                  type="search"
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                  placeholder={text('Search bank, category, payee…', 'ব্যাংক, খাত, প্রাপক খুঁজুন…')}
                  data-shererp-finance-search=""
                  className="h-9 w-full rounded-lg border border-border bg-background pl-8 pr-3 text-xs text-ink placeholder:text-ink-400 focus:border-teal-600 focus:outline-none"
                />
              </label>
            </div>

            {activeTab === 'accounts' ? (
              !payload.accountsAvailable ? (
                <div role="status" className="rounded-lg border border-dashed border-border p-8 text-center text-xs text-ink-500">
                  {text('Bank & MFS accounts endpoint is not enabled for this shop yet.', 'এই দোকানে ব্যাংক ও এমএফএস হিসাব এখনো চালু হয়নি।')}
                </div>
              ) : filteredAccounts.length === 0 ? (
                <div role="status" className="rounded-lg border border-dashed border-border p-8 text-center text-xs text-ink-500">
                  {text('No bank or MFS accounts found.', 'কোনো ব্যাংক বা এমএফএস অ্যাকাউন্ট পাওয়া যায়নি।')}
                </div>
              ) : (
                <>
                  <div className="hidden overflow-x-auto md:block">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-border text-[11px] font-medium uppercase tracking-wider text-ink-500">
                          <th className="py-2.5 pr-3">{text('Account', 'অ্যাকাউন্ট')}</th>
                          <th className="py-2.5 px-3">{text('Type', 'ধরন')}</th>
                          <th className="py-2.5 px-3">{text('Number', 'নম্বর')}</th>
                          <th className="py-2.5 px-3 text-right">{text('Balance', 'স্থিতি')}</th>
                          <th className="py-2.5 pl-3 text-right">{text('Status', 'স্ট্যাটাস')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {filteredAccounts.map(acc => (
                          <tr key={acc.accountId} data-shererp-account-row={acc.accountId} className="hover:bg-ink-50/50">
                            <td className="py-2.5 pr-3">
                              <div className="font-medium text-ink">{acc.accountName}</div>
                              {acc.bankName && <div className="text-[11px] text-ink-500">{acc.bankName}</div>}
                            </td>
                            <td className="py-2.5 px-3 text-ink-600">{acc.accountType}</td>
                            <td className="py-2.5 px-3 tabular-nums text-ink-600">{acc.accountNumber || '—'}</td>
                            <td className="py-2.5 px-3 text-right font-medium tabular-nums text-ink">
                              {formatMoney(acc.balance)}
                            </td>
                            <td className="py-2.5 pl-3 text-right">
                              <StatusPill status={acc.status} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="space-y-2.5 md:hidden">
                    {filteredAccounts.map(acc => (
                      <article
                        key={acc.accountId}
                        data-shererp-account-card={acc.accountId}
                        className="rounded-lg border border-border bg-background p-3 space-y-1.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h2 className="truncate text-sm font-medium text-ink">{acc.accountName}</h2>
                            <p className="truncate text-[11px] text-ink-500">
                              {acc.accountType}
                              {acc.bankName ? ` · ${acc.bankName}` : ''}
                            </p>
                          </div>
                          <StatusPill status={acc.status} />
                        </div>
                        <div className="flex items-center justify-between border-t border-border pt-2 text-xs">
                          <span className="tabular-nums text-ink-500">{acc.accountNumber || '—'}</span>
                          <span className="font-semibold tabular-nums text-ink">{formatMoney(acc.balance)}</span>
                        </div>
                      </article>
                    ))}
                  </div>
                </>
              )
            ) : !payload.expensesAvailable ? (
              <div role="status" className="rounded-lg border border-dashed border-border p-8 text-center text-xs text-ink-500">
                {text('Expenses module is not enabled for this shop yet.', 'এই দোকানে খরচ মডিউল এখনো চালু হয়নি।')}
              </div>
            ) : filteredExpenses.length === 0 ? (
              <div role="status" className="rounded-lg border border-dashed border-border p-8 text-center text-xs text-ink-500">
                {text('No expenses recorded yet.', 'এখনো কোনো খরচ রেকর্ড হয়নি।')}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-border text-[11px] font-medium uppercase tracking-wider text-ink-500">
                      <th className="py-2.5 pr-3">{text('Expense / Date', 'খরচ / তারিখ')}</th>
                      <th className="py-2.5 px-3">{text('Category', 'খাত')}</th>
                      <th className="py-2.5 px-3">{text('Payee / Method', 'প্রাপক / মাধ্যম')}</th>
                      <th className="py-2.5 pl-3 text-right">{text('Amount', 'পরিমাণ')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {filteredExpenses.map(exp => (
                      <tr key={exp.expenseId} data-shererp-expense-row={exp.expenseId} className="hover:bg-ink-50/50">
                        <td className="py-2.5 pr-3">
                          <div className="font-medium text-ink">{exp.expenseId}</div>
                          <div className="text-[11px] tabular-nums text-ink-500">{exp.date || '—'}</div>
                        </td>
                        <td className="py-2.5 px-3 text-ink-700">
                          <div>{exp.category}</div>
                          {exp.notes && <div className="text-[11px] text-ink-400">{exp.notes}</div>}
                        </td>
                        <td className="py-2.5 px-3 text-ink-600">
                          <div>{exp.payee || '—'}</div>
                          <div className="text-[11px] text-ink-400">{exp.paymentMethod}</div>
                        </td>
                        <td className="py-2.5 pl-3 text-right font-medium tabular-nums text-ink">
                          {formatMoney(exp.amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      ) : (
        <div role="status" className="rounded-xl border border-border bg-card p-5 text-[13px] text-ink-600 shadow-card">
          {source === 'unauthorized'
            ? text('Your Owner session expired. Sign in again to load live finance data.', 'আপনার সেশনের মেয়াদ শেষ হয়েছে। লাইভ ডেটা দেখতে পুনরায় সাইন-ইন করুন।')
            : source === 'empty-offline'
              ? text('No offline finance snapshot has been cached on this device yet. Connect once to sync.', 'এই ডিভাইসে এখনো ফাইন্যান্স স্ন্যাপশট সেভ হয়নি। একবার অনলাইনে সংযুক্ত হন।')
              : (result?.error || text('Could not load finance workspace right now.', 'ফাইন্যান্স তথ্য লোড করা যায়নি।'))}
        </div>
      )}
    </section>
  );
}

function SummaryCard({
  testId,
  icon,
  label,
  value,
  sub,
}: {
  testId: string;
  icon: JSX.Element;
  label: string;
  value: string;
  sub: string;
}) {
  return (
    <div data-shererp-finance-kpi={testId} className="rounded-xl border border-border bg-card p-4 shadow-card">
      <div className="flex items-center justify-between gap-2 text-xs font-medium text-ink-500">
        <span className="truncate">{label}</span>
        {icon}
      </div>
      <p className="mt-2 text-xl font-semibold tabular-nums text-ink">{value}</p>
      <p className="mt-1 truncate text-[11px] text-ink-500">{sub}</p>
    </div>
  );
}

function StatusPill({ status }: { status: string }) {
  const { text } = useUiCopy();
  const isInactive = status.toLowerCase() === 'inactive';
  return (
    <span
      className={
        'inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-medium ' +
        (isInactive
          ? 'bg-ink-100 text-ink-600'
          : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200')
      }
    >
      {isInactive ? text('Inactive', 'নিষ্ক্রিয়') : text('Active', 'সক্রিয়')}
    </span>
  );
}
