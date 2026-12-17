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
import { hydrateProductImportStore } from '../data/productImportPreviewStore.ts';
import { hydratePartyStore } from '../data/partyPreviewStore.ts';
import { hydrateSalesStore } from '../data/salesPreviewStore.ts';
import { hydrateExpenseStore } from '../data/expensePreviewStore.ts';
import { hydratePurchasesStore } from '../data/erpDemoStore.ts';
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
  const parties = preset.parties.map((p) => structuredClone(p));
  const sales = preset.sales.map((s) => ({
    ...structuredClone(s),
    salesperson: ownerName || s.salesperson,
  }));
  const purchases = preset.purchases.map((p) => structuredClone(p));
  const expenses = preset.expenses.map((e) => structuredClone(e));

  // 1. Products & Stock Lots
  replaceArray(productCategories, [...preset.categories]);
  replaceArray(seedProducts, products);
  replaceArray(stockLots, lots);
  replaceArray(stockMovements, []);
  replaceArray(productOffers, []);
  hydrateProductImportStore(products, lots, []);

  // 2. Parties
  replaceArray(seedParties, parties);
  replaceArray(ledgerEntries, []);
  hydratePartyStore(parties, []);

  // 3. Sales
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
  replaceArray(salesReturns, []);
  replaceArray(customerCredits, []);
  hydrateSalesStore({
    invoices: sales,
    returns: [],
    credits: [],
    templates: [],
    drafts: [],
  });

  // 4. Purchases & Expenses
  replaceArray(seedPurchases, []);
  hydratePurchasesStore(purchases);
  replaceArray(seedExpenses, expenses);
  hydrateExpenseStore(expenses);

  // 5. Dashboard KPIs, Trend & Dues
  const totalSales = sales.reduce((sum, s) => sum + s.total, 0);
  const totalPurchases = purchases.reduce((sum, p) => sum + p.total, 0);
  const totalExpenses = expenses.reduce((sum, e) => sum + e.amount, 0);
  const receivableParties = parties.filter((p) => p.balance > 0);
  const payableParties = parties.filter((p) => p.balance < 0);
  const receivableTotal = receivableParties.reduce((sum, p) => sum + p.balance, 0);
  const payableTotal = payableParties.reduce((sum, p) => sum + Math.abs(p.balance), 0);
  const estGrossProfit = Math.round(totalSales * 0.22);

  dashboardMetrics.todaySales = {
    value: totalSales,
    change: 14.2,
    invoices: sales.length,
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

  const baseDaily = Math.max(2500, Math.round(totalSales * 0.65));
  replaceArray(salesTrend, [
    { day: '11 Dec', sales: Math.round(baseDaily * 0.85), profit: Math.round(baseDaily * 0.19) },
    { day: '12 Dec', sales: Math.round(baseDaily * 1.12), profit: Math.round(baseDaily * 0.24) },
    { day: '13 Dec', sales: Math.round(baseDaily * 0.94), profit: Math.round(baseDaily * 0.21) },
    { day: '14 Dec', sales: Math.round(baseDaily * 1.26), profit: Math.round(baseDaily * 0.27) },
    { day: '15 Dec', sales: Math.round(baseDaily * 1.08), profit: Math.round(baseDaily * 0.23) },
    { day: '16 Dec', sales: Math.round(baseDaily * 1.32), profit: Math.round(baseDaily * 0.29) },
    { day: '17 Dec', sales: totalSales, profit: estGrossProfit },
  ]);

  replaceArray(cashflow, [
    { month: 'Jul', in: Math.round(totalSales * 14), out: Math.round(totalSales * 10.5) },
    { month: 'Aug', in: Math.round(totalSales * 15.5), out: Math.round(totalSales * 11.4) },
    { month: 'Sep', in: Math.round(totalSales * 16.2), out: Math.round(totalSales * 11.8) },
    { month: 'Oct', in: Math.round(totalSales * 17.8), out: Math.round(totalSales * 12.6) },
    { month: 'Nov', in: Math.round(totalSales * 18.4), out: Math.round(totalSales * 13.1) },
    { month: 'Dec', in: Math.round(totalSales * 19.6), out: Math.round(totalSales * 13.5) },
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
        overdueDays: 7 + idx * 6,
      })),
  );
  replaceArray(dashboardNotifications, []);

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
  ];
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
  replaceArray(
    expenseBreakdown,
    expenses.map((e, i) => ({
      name: e.category,
      value: e.amount,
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
    rows.slice(0, 12).map((row) => ({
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
    },
    targetStorage,
  );

  hydrateDemoDataStores(preset, shopName, ownerName);

  // Persist schema-valid TenantSettings so TopBar, Sidebar, Products, and Printable Invoices
  // immediately reflect the visitor's chosen shop name, category defaults, and demo watermark.
  const nextSettings = defaults(currentBusinessId);
  nextSettings.sections.business.name = shopName;
  nextSettings.sections.business.nameBn =
    input.shopName && input.shopName.trim() ? shopName : preset.defaultShopNameBn;
  nextSettings.sections.business.phone = preset.defaultPhone;
  nextSettings.sections.business.address = preset.defaultAddress;
  nextSettings.sections.products = {
    ...nextSettings.sections.products,
    defaultUnit: preset.settingsDefaults.defaultUnit,
    allocation: preset.settingsDefaults.allocation,
    serial: preset.settingsDefaults.serial,
    warranty: preset.settingsDefaults.warranty,
    warrantyMonths: preset.settingsDefaults.warrantyMonths,
    expiry: preset.settingsDefaults.expiry,
    expiryDays: preset.settingsDefaults.expiryDays,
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
