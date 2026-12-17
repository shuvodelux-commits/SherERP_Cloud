import {
  cashflow,
  duesToCollect,
  metrics as dashboardMetrics,
  notifications as dashboardNotifications,
  salesTrend,
} from '../data/dashboard.ts';
import { productCategories, products as seedProducts } from '../data/products.ts';
import { stockLots, stockMovements } from '../data/productInventory.ts';
import { productOffers } from '../data/productOffers.ts';
import { ledgerEntries, parties as seedParties } from '../data/parties.ts';
import {
  customerCredits,
  recentSales,
  salesDrafts,
  salesInvoices,
  salesReturns,
  saleTemplates,
} from '../data/sales.ts';
import {
  expenses as seedExpenses,
  purchases as seedPurchases,
} from '../data/purchases.ts';
import { daybookTransactions } from '../data/daybook.ts';
import {
  aging,
  daybook as financeDaybook,
  expenseBreakdown,
  monthlyProfit,
  profitSummary,
} from '../data/finance.ts';
import {
  accountTransfers,
  cashSessions,
  financeAccounts,
  financePeople,
  financeTransactions,
} from '../data/financeAccounts.ts';
import { cheques } from '../data/cheques.ts';
import { warrantyCases } from '../data/warranty.ts';
import { hydrateProductImportStore } from '../data/productImportPreviewStore.ts';
import { hydratePartyStore } from '../data/partyPreviewStore.ts';
import { hydrateSalesStore } from '../data/salesPreviewStore.ts';
import { hydrateExpenseStore } from '../data/expensePreviewStore.ts';
import { hydratePurchasesStore } from '../data/erpDemoStore.ts';
import { hydrateFinanceStore } from '../data/financePreviewStore.ts';
import { hydrateQuotationsStore } from '../quotations/quotePreviewStore.ts';
import { currentBusinessId, defaults, settingsKey } from '../settings/model.ts';
import {
  getDemoShopPreset,
  resolveDemoCategoryId,
  type DemoShopPreset,
} from '../data/demoShopPresets.ts';
import {
  DEMO_PROFILE_CHANGED_EVENT,
  saveDemoShopProfile,
  type DemoShopCategoryId,
  type DemoShopProfile,
  type StorageLike,
} from './demoSandbox.ts';
import type { UnifiedTransaction } from '../types/transactions.ts';

const DEMO_INVOICE_WATERMARK =
  'DEMO PREVIEW — Start your 15-Day Free Trial at myhisabiq.com for clean branded invoices.';

function replaceArray<T>(target: T[], next: readonly T[]): void {
  target.splice(0, target.length, ...next);
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function hydrateDemoDataStores(preset: DemoShopPreset, shopName: string, ownerName: string): void {
  const products = preset.products.map((p) => structuredClone(p));
  const lots = preset.lots.map((l) => structuredClone(l));
  const movements = preset.movements.map((m) => structuredClone(m));
  const parties = preset.parties.map((p) => structuredClone(p));
  const entries = preset.ledgerEntries.map((e) => structuredClone(e));
  const sales = preset.sales.map((s) => ({
    ...structuredClone(s),
    salesperson: ownerName || s.salesperson,
  }));
  const returns = preset.salesReturns.map((r) => structuredClone(r));
  const credits = preset.customerCredits.map((c) => structuredClone(c));
  const quotes = preset.quotations.map((q) => structuredClone(q));
  const purchases = preset.purchases.map((p) => structuredClone(p));
  const expenses = preset.expenses.map((e) => structuredClone(e));
  const accounts = preset.financeAccounts.map((a) => structuredClone(a));
  const people = preset.financePeople.map((p) => ({
    ...structuredClone(p),
    name: p.roles.includes('Owner') && ownerName ? ownerName : p.name,
  }));
  const finTx = preset.financeTransactions.map((t) => ({
    ...structuredClone(t),
    createdBy: ownerName || t.createdBy,
    party: t.relationship === 'Owner Balance' && ownerName ? ownerName : t.party,
  }));
  const transfers = preset.accountTransfers.map((tr) => structuredClone(tr));
  const sessions = preset.cashSessions.map((cs) => structuredClone(cs));
  const chqs = preset.cheques.map((ch) => ({
    ...structuredClone(ch),
    postedBy: ownerName || ch.postedBy,
  }));
  const warranties = preset.warrantyCases.map((w) => structuredClone(w));
  const alerts = preset.notifications.map((n) => ({ ...n }));

  // 1. Products, Stock Lots & Movements
  replaceArray(productCategories, [...preset.categories]);
  replaceArray(seedProducts, products);
  replaceArray(stockLots, lots);
  replaceArray(stockMovements, movements);
  replaceArray(productOffers, []);
  hydrateProductImportStore(products, lots, movements);

  // 2. Parties & Party Ledgers
  replaceArray(seedParties, parties);
  replaceArray(ledgerEntries, entries);
  hydratePartyStore(parties, entries);

  // 3. Sales, Returns, Credits & Quotations
  const recent = sales.slice(0, 10).map(({ id, invoice, date, time, party, items, total, paid, method }) => ({
    id,
    invoice,
    date,
    time,
    party,
    items,
    total,
    paid,
    method,
  }));
  replaceArray(salesInvoices, sales);
  replaceArray(recentSales, recent);
  replaceArray(salesDrafts, []);
  replaceArray(saleTemplates, []);
  replaceArray(salesReturns, returns);
  replaceArray(customerCredits, credits);
  hydrateSalesStore({
    invoices: sales,
    returns,
    credits,
    templates: [],
    drafts: [],
  });
  hydrateQuotationsStore(quotes);

  // 4. Purchases, Expenses, Finance, Cheques & Warranty
  replaceArray(seedPurchases, []);
  hydratePurchasesStore(purchases);
  replaceArray(seedExpenses, expenses);
  hydrateExpenseStore(expenses);
  replaceArray(financeAccounts, accounts);
  replaceArray(financePeople, people);
  replaceArray(financeTransactions, finTx);
  replaceArray(accountTransfers, transfers);
  replaceArray(cashSessions, sessions);
  hydrateFinanceStore({
    accounts,
    transactions: finTx,
    people,
  });
  replaceArray(cheques, chqs);
  replaceArray(warrantyCases, warranties);

  // 5. Dashboard KPIs, Trend, Dues & Operational Alerts
  const totalSales = sales.reduce((sum, s) => sum + s.total, 0);
  const todaySalesList = sales.filter((s) => s.transactionDate === '2026-12-17');
  const todaySalesTotal = todaySalesList.reduce((sum, s) => sum + s.total, 0) || totalSales;
  const totalExpenses = expenses.reduce((sum, e) => sum + e.amount, 0);
  const receivableParties = parties.filter((p) => p.balance > 0);
  const payableParties = parties.filter((p) => p.balance < 0);
  const receivableTotal = receivableParties.reduce((sum, p) => sum + p.balance, 0);
  const payableTotal = payableParties.reduce((sum, p) => sum + Math.abs(p.balance), 0);
  const estGrossProfit = Math.round(totalSales * 0.24);

  dashboardMetrics.todaySales = {
    value: todaySalesTotal,
    change: 14.2,
    invoices: todaySalesList.length || sales.length,
  };
  dashboardMetrics.receivable = {
    value: receivableTotal,
    parties: receivableParties.length,
  };
  dashboardMetrics.payable = {
    value: payableTotal,
    parties: payableParties.length,
  };
  dashboardMetrics.cash = {
    value: preset.cashBalance,
    bank: preset.bankBalance,
  };
  dashboardMetrics.grossProfit = {
    value: estGrossProfit,
    margin: totalSales > 0 ? Math.round((estGrossProfit / totalSales) * 1000) / 10 : 0,
  };
  dashboardMetrics.lowStock = {
    value: products.filter((p) => p.active && p.stock <= p.minStock).length,
  };

  const baseDaily = Math.max(4500, Math.round(todaySalesTotal * 0.82));
  replaceArray(salesTrend, [
    { day: '11 Dec', sales: Math.round(baseDaily * 0.78), profit: Math.round(baseDaily * 0.19) },
    { day: '12 Dec', sales: Math.round(baseDaily * 1.06), profit: Math.round(baseDaily * 0.25) },
    { day: '13 Dec', sales: Math.round(baseDaily * 0.91), profit: Math.round(baseDaily * 0.22) },
    { day: '14 Dec', sales: Math.round(baseDaily * 1.18), profit: Math.round(baseDaily * 0.28) },
    { day: '15 Dec', sales: Math.round(baseDaily * 1.04), profit: Math.round(baseDaily * 0.24) },
    { day: '16 Dec', sales: Math.round(baseDaily * 1.24), profit: Math.round(baseDaily * 0.30) },
    { day: '17 Dec', sales: todaySalesTotal, profit: Math.round(todaySalesTotal * 0.24) },
  ]);

  replaceArray(cashflow, [
    { month: 'Jul', in: Math.round(totalSales * 2.1), out: Math.round(totalSales * 1.55) },
    { month: 'Aug', in: Math.round(totalSales * 2.3), out: Math.round(totalSales * 1.68) },
    { month: 'Sep', in: Math.round(totalSales * 2.45), out: Math.round(totalSales * 1.78) },
    { month: 'Oct', in: Math.round(totalSales * 2.7), out: Math.round(totalSales * 1.92) },
    { month: 'Nov', in: Math.round(totalSales * 2.85), out: Math.round(totalSales * 2.02) },
    { month: 'Dec', in: Math.round(totalSales * 3.05), out: Math.round(totalSales * 2.12) },
  ]);

  replaceArray(
    duesToCollect,
    receivableParties
      .sort((a, b) => b.balance - a.balance)
      .slice(0, 6)
      .map((p, idx) => ({
        partyId: p.id,
        name: p.name,
        amount: p.balance,
        overdueDays: 5 + idx * 5,
      })),
  );
  replaceArray(dashboardNotifications, alerts);

  // 6. Daybook & Reports summary
  const rows: UnifiedTransaction[] = [
    ...sales.map((s) => ({
      id: `demo-sale-${s.id}`,
      source: 'sale' as const,
      sourceId: s.id,
      sourceRoute: '/app/sales',
      reference: s.invoice,
      type: 'Sale',
      party: s.party,
      partyId: s.partyId,
      details: `${shopName} · ${s.items} items`,
      transactionDate: s.transactionDate || '2026-12-17',
      createdAt: `${s.transactionDate || '2026-12-17'}T12:00:00+06:00`,
      postedBy: ownerName,
      amount: s.total,
      moneyIn: s.paid,
      moneyOut: 0,
      accounts: s.paid > 0 ? [s.method] : [],
      due: s.due,
      status: 'Posted' as const,
      countsTowardCashflow: true,
    })),
    ...purchases.map((p) => ({
      id: `demo-purchase-${p.id}`,
      source: 'purchase' as const,
      sourceId: p.id,
      sourceRoute: '/app/purchases',
      reference: p.ref,
      type: 'Purchase',
      party: p.supplier,
      partyId: p.supplierId,
      details: p.items,
      transactionDate: p.transactionDate || '2026-12-12',
      createdAt: `${p.transactionDate || '2026-12-12'}T12:00:00+06:00`,
      postedBy: ownerName,
      amount: p.total,
      moneyIn: 0,
      moneyOut: p.paid,
      accounts: p.paid > 0 ? ['Cash'] : [],
      due: Math.max(0, p.total - p.paid),
      status: 'Posted' as const,
      countsTowardCashflow: true,
    })),
    ...expenses.map((e) => ({
      id: `demo-expense-${e.id}`,
      source: 'expense' as const,
      sourceId: e.id,
      sourceRoute: '/app/expenses',
      reference: e.ref,
      type: 'Expense',
      party: e.payee,
      details: `${e.category}${e.note ? ` · ${e.note}` : ''}`,
      transactionDate: e.transactionDate || '2026-12-15',
      createdAt: `${e.transactionDate || '2026-12-15'}T12:00:00+06:00`,
      postedBy: ownerName,
      amount: e.amount,
      moneyIn: 0,
      moneyOut: e.paid,
      accounts: e.paid > 0 ? [e.method] : [],
      due: Math.max(0, e.amount - e.paid),
      status: 'Posted' as const,
      countsTowardCashflow: true,
    })),
  ].sort((a, b) => b.transactionDate.localeCompare(a.transactionDate));
  replaceArray(daybookTransactions, rows);

  replaceArray(profitSummary, [
    { label: 'Revenue', labelBn: 'আয়', value: totalSales, change: 14.2 },
    { label: 'Cost of goods', labelBn: 'পণ্যের খরচ', value: Math.max(0, totalSales - estGrossProfit), change: 8.1 },
    { label: 'Gross profit', labelBn: 'মোট লাভ', value: estGrossProfit, change: 16.4 },
    { label: 'Expenses', labelBn: 'খরচ', value: totalExpenses, change: -2.4 },
    { label: 'Net profit', labelBn: 'নিট লাভ', value: estGrossProfit - totalExpenses, change: 11.8 },
  ]);
  replaceArray(
    monthlyProfit,
    cashflow.map((m) => ({ month: m.month, gross: Math.round(m.in * 0.24), net: Math.round(m.in * 0.16) })),
  );

  const expByCat = new Map<string, number>();
  for (const e of expenses) {
    expByCat.set(e.category, (expByCat.get(e.category) || 0) + e.amount);
  }
  replaceArray(
    expenseBreakdown,
    Array.from(expByCat.entries()).map(([name, value], i) => ({
      name,
      value,
      color: `var(--chart-${(i % 6) + 1})`,
    })),
  );
  replaceArray(aging, [
    { bucket: '0–15 days', receivable: Math.round(receivableTotal * 0.55), payable: Math.round(payableTotal * 0.6) },
    { bucket: '16–30 days', receivable: Math.round(receivableTotal * 0.3), payable: Math.round(payableTotal * 0.4) },
    { bucket: '31–60 days', receivable: Math.round(receivableTotal * 0.15), payable: 0 },
    { bucket: '60+ days', receivable: 0, payable: 0 },
  ]);
  replaceArray(
    financeDaybook,
    rows.slice(0, 15).map((row) => ({
      time: row.transactionDate,
      type: row.type,
      ref: row.reference,
      particulars: `${row.party || ''} — ${row.details}`.trim(),
      in: row.moneyIn,
      out: row.moneyOut,
    })),
  );
}

/**
 * Switches all in-memory preview stores and browser TenantSettings to a chosen
 * Bangladeshi demo shop preset with custom shop/owner name and subtle demo watermark.
 */
export function applyDemoShopPreset(
  input: {
    category: DemoShopCategoryId | string;
    shopName?: string;
    ownerName?: string;
    resetProgress?: boolean;
    locked?: boolean;
    gmailMasked?: string;
    mobileMasked?: string;
  },
  storage?: StorageLike | null,
): DemoShopProfile {
  const resolvedId = resolveDemoCategoryId(input.category);
  const preset = getDemoShopPreset(resolvedId);
  const targetStorage = storage === undefined ? defaultStorage() : storage;
  const shopName = (input.shopName ?? '').trim() || preset.defaultShopName;
  const ownerName = (input.ownerName ?? '').trim() || preset.defaultOwnerName;

  const profile = saveDemoShopProfile(
    {
      category: resolvedId,
      shopName,
      ownerName,
      resetProgress: input.resetProgress,
      locked: input.locked,
      gmailMasked: input.gmailMasked,
      mobileMasked: input.mobileMasked,
    },
    targetStorage,
  );

  // Hydrate using the authoritative locked profile category so tampering cannot leak other categories
  const effectivePreset = getDemoShopPreset(profile.category);
  hydrateDemoDataStores(effectivePreset, shopName, ownerName);

  // Persist schema-valid TenantSettings so TopBar, Sidebar, Products, and Printable Invoices
  // immediately reflect the visitor's chosen shop name, category defaults, and demo watermark.
  const nextSettings = defaults(currentBusinessId);
  nextSettings.sections.business.name = shopName;
  nextSettings.sections.business.nameBn =
    input.shopName && input.shopName.trim() ? shopName : effectivePreset.defaultShopNameBn;
  nextSettings.sections.business.phone = effectivePreset.defaultPhone;
  nextSettings.sections.business.address = effectivePreset.defaultAddress;
  nextSettings.sections.products = {
    ...nextSettings.sections.products,
    defaultUnit: effectivePreset.settingsDefaults.defaultUnit,
    allocation: effectivePreset.settingsDefaults.allocation,
    serial: effectivePreset.settingsDefaults.serial,
    warranty: effectivePreset.settingsDefaults.warranty,
    warrantyMonths: effectivePreset.settingsDefaults.warrantyMonths,
    expiry: effectivePreset.settingsDefaults.expiry,
    expiryDays: effectivePreset.settingsDefaults.expiryDays,
  };
  nextSettings.sections.invoices.footer = DEMO_INVOICE_WATERMARK;
  if (nextSettings.sections.invoices.design) {
    nextSettings.sections.invoices.design.footer = DEMO_INVOICE_WATERMARK;
  }
  if (nextSettings.sections.team.employees.length > 0) {
    nextSettings.sections.team.employees[0] = {
      ...nextSettings.sections.team.employees[0],
      name: ownerName,
    };
  }

  if (targetStorage && typeof targetStorage.setItem === 'function') {
    try {
      targetStorage.setItem(settingsKey(currentBusinessId), JSON.stringify(nextSettings));
    } catch {
      /* Ignore browser storage quota limits. */
    }
  }

  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(DEMO_PROFILE_CHANGED_EVENT, { detail: profile }));
  }

  return profile;
}
