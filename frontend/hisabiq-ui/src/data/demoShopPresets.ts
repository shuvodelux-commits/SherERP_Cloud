import type {
  CustomerCredit,
  Expense,
  LedgerEntry,
  Party,
  PaymentMethod,
  Product,
  Purchase,
  SalesInvoice,
  SalesReturn,
  StockLot,
  StockMovement,
  WarrantyCase,
} from '../types/erp.ts';
import type { Quotation } from '../quotations/quotePreviewStore.ts';
import type { ChequeRecord } from './cheques.ts';
import type {
  AccountTransfer,
  CashSessionRecord,
  FinanceAccount,
  FinancePerson,
  FinanceTransaction,
} from './financeAccounts.ts';
import { projectTileStock, type ProductTileSpec } from '../utils/tileMath.ts';
import type { DemoShopCategoryId } from '../utils/demoSandbox.ts';

export interface DemoShopCategoryMeta {
  readonly id: DemoShopCategoryId;
  readonly label: string;
  readonly labelBn: string;
  readonly signupCategory: string;
  readonly tagline: string;
  readonly taglineBn: string;
  readonly highlightBadge: string;
}

export interface DemoShopSettingsDefaults {
  readonly defaultUnit: 'Pcs' | 'Gira' | 'Kg' | 'Ft' | 'Bag' | 'Coil' | 'Pair' | 'L';
  readonly allocation: 'FIFO' | 'FEFO';
  readonly serial: 'Off' | 'Optional' | 'Required';
  readonly warranty: boolean;
  readonly warrantyMonths: number;
  readonly expiry: boolean;
  readonly expiryDays: number;
}

export interface DemoNotificationItem {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly time: string;
  readonly tone: 'warning' | 'success' | 'danger' | 'info';
}

export interface DemoShopPreset {
  readonly id: DemoShopCategoryId;
  readonly meta: DemoShopCategoryMeta;
  readonly defaultShopName: string;
  readonly defaultShopNameBn: string;
  readonly defaultOwnerName: string;
  readonly defaultPhone: string;
  readonly defaultAddress: string;
  readonly settingsDefaults: DemoShopSettingsDefaults;
  readonly categories: readonly string[];
  readonly products: readonly Product[];
  readonly lots: readonly StockLot[];
  readonly movements: readonly StockMovement[];
  readonly parties: readonly Party[];
  readonly ledgerEntries: readonly LedgerEntry[];
  readonly sales: readonly SalesInvoice[];
  readonly salesReturns: readonly SalesReturn[];
  readonly customerCredits: readonly CustomerCredit[];
  readonly quotations: readonly Quotation[];
  readonly purchases: readonly Purchase[];
  readonly expenses: readonly Expense[];
  readonly financeAccounts: readonly FinanceAccount[];
  readonly financePeople: readonly FinancePerson[];
  readonly financeTransactions: readonly FinanceTransaction[];
  readonly accountTransfers: readonly AccountTransfer[];
  readonly cashSessions: readonly CashSessionRecord[];
  readonly cheques: readonly ChequeRecord[];
  readonly warrantyCases: readonly WarrantyCase[];
  readonly notifications: readonly DemoNotificationItem[];
  readonly cashBalance: number;
  readonly bankBalance: number;
}

export const DEMO_SHOP_CATEGORIES: readonly DemoShopCategoryMeta[] = Object.freeze([
  {
    id: 'hardware',
    label: 'Hardware & Sanitary',
    labelBn: 'হার্ডওয়্যার ও স্যানিটারি',
    signupCategory: 'Hardware & Sanitary',
    tagline: 'Multi-unit Box/Pcs, FIFO stock & supplier dues',
    taglineBn: 'বক্স/পিস একক, FIFO স্টক ও সরবরাহকারী হিসাব',
    highlightBadge: 'Box ↔ Pcs · FIFO',
  },
  {
    id: 'pharmacy',
    label: 'Pharmacy & Medicine',
    labelBn: 'ফার্মেসি ও ওষুধ',
    signupCategory: 'Pharmacy & Medicine',
    tagline: 'Expiry alerts (90d), Batch tracking & FEFO counter',
    taglineBn: 'মেয়াদ সতর্কতা (৯০ দিন), ব্যাচ ট্র্যাকিং ও FEFO',
    highlightBadge: 'Expiry ON · FEFO',
  },
  {
    id: 'fabric',
    label: 'Fabric & Cloth Shop',
    labelBn: 'কাপড় ও গজ কাপড়ের দোকান',
    signupCategory: 'Fabric & Cloth Shop',
    tagline: 'Gaj & Gira (1 Gaj = 16 Gira) compound billing',
    taglineBn: 'গজ ও গিরা (১ গজ = ১৬ গিরা) দ্রুত বিলিং',
    highlightBadge: 'Gaj ↔ 16 Gira',
  },
  {
    id: 'tiles',
    label: 'Tiles & Ceramics',
    labelBn: 'টাইলস ও সিরামিকস',
    signupCategory: 'Tiles & Ceramics',
    tagline: 'Instant Sqft ↔ Box + Loose Pcs & wastage calculator',
    taglineBn: 'তাৎক্ষণিক স্কয়ার ফুট ↔ বক্স ও খুচরা পিস হিসাব',
    highlightBadge: 'Sqft ↔ Box POS',
  },
  {
    id: 'electronics',
    label: 'Electronics & Mobile',
    labelBn: 'ইলেকট্রনিক্স ও মোবাইল',
    signupCategory: 'Electronics & Mobile',
    tagline: 'IMEI / Serial tracking & 12-month warranty slips',
    taglineBn: 'সিরিয়াল / আইএমইআই ও ১২ মাসের ওয়ারেন্টি স্লিপ',
    highlightBadge: 'Serial + Warranty',
  },
  {
    id: 'grocery',
    label: 'Grocery / Super Shop',
    labelBn: 'মুদি ও সুপার শপ',
    signupCategory: 'Grocery / Super Shop',
    tagline: 'Kg/Bag/Liter pricing, fast counter & expiry alerts',
    taglineBn: 'কেজি/বস্তা/লিটার দর, দ্রুত ক্যাশ ও মেয়াদ সতর্কতা',
    highlightBadge: 'Kg/Bag · FEFO',
  },
]);

export function resolveDemoCategoryId(raw?: string | null): DemoShopCategoryId {
  const s = (raw ?? '').trim().toLowerCase();
  if (!s) return 'hardware';
  if (s === 'pharmacy' || s.includes('pharma') || s.includes('med')) return 'pharmacy';
  if (s === 'fabric' || s.includes('fabric') || s.includes('cloth') || s.includes('gira')) return 'fabric';
  if (s === 'tiles' || s.includes('tile') || s.includes('ceramic')) return 'tiles';
  if (s === 'electronics' || s.includes('elec') || s.includes('mobile')) return 'electronics';
  if (s === 'grocery' || s.includes('groc') || s.includes('super')) return 'grocery';
  return 'hardware';
}

const TILE_24X24_SPEC: ProductTileSpec = {
  enabled: true,
  length: '24',
  width: '24',
  dimensionUnit: 'in',
  piecesPerBox: 4,
  boxUnitName: 'Box',
  coveragePolicy: 'nominal',
  manufacturerSqftPerBox: null,
  defaultFulfillment: 'loose',
  sellingPricingUnit: 'Sqft',
  sellingSqftPrice: 88,
  sellingSqftPricePaisa: 8800,
};

const TILE_12X24_SPEC: ProductTileSpec = {
  enabled: true,
  length: '24',
  width: '12',
  dimensionUnit: 'in',
  piecesPerBox: 6,
  boxUnitName: 'Box',
  coveragePolicy: 'nominal',
  manufacturerSqftPerBox: null,
  defaultFulfillment: 'loose',
  sellingPricingUnit: 'Sqft',
  sellingSqftPrice: 68,
  sellingSqftPricePaisa: 6800,
};

const TILE_16X16_SPEC: ProductTileSpec = {
  enabled: true,
  length: '16',
  width: '16',
  dimensionUnit: 'in',
  piecesPerBox: 6,
  boxUnitName: 'Box',
  coveragePolicy: 'nominal',
  manufacturerSqftPerBox: null,
  defaultFulfillment: 'loose',
  sellingPricingUnit: 'Sqft',
  sellingSqftPrice: 62,
  sellingSqftPricePaisa: 6200,
};

interface CategorySeed {
  id: DemoShopCategoryId;
  prefix: string;
  meta: DemoShopCategoryMeta;
  defaultShopName: string;
  defaultShopNameBn: string;
  defaultOwnerName: string;
  defaultPhone: string;
  defaultAddress: string;
  settingsDefaults: DemoShopSettingsDefaults;
  categories: readonly string[];
  products: readonly Product[];
  parties: readonly Party[];
  expenseSpec: ReadonlyArray<{
    category: string;
    payee: string;
    note: string;
    amount: number;
    method: PaymentMethod;
    day: string;
    iso: string;
  }>;
  cashBalance: number;
  bankBalance: number;
}

const SALE_DAYS: ReadonlyArray<{ label: string; iso: string; time: string }> = [
  { label: '17 Dec 2026', iso: '2026-12-17', time: '05:45 PM' },
  { label: '17 Dec 2026', iso: '2026-12-17', time: '02:20 PM' },
  { label: '17 Dec 2026', iso: '2026-12-17', time: '10:35 AM' },
  { label: '16 Dec 2026', iso: '2026-12-16', time: '06:10 PM' },
  { label: '16 Dec 2026', iso: '2026-12-16', time: '01:15 PM' },
  { label: '15 Dec 2026', iso: '2026-12-15', time: '04:50 PM' },
  { label: '14 Dec 2026', iso: '2026-12-14', time: '11:40 AM' },
  { label: '13 Dec 2026', iso: '2026-12-13', time: '05:05 PM' },
  { label: '12 Dec 2026', iso: '2026-12-12', time: '03:30 PM' },
  { label: '11 Dec 2026', iso: '2026-12-11', time: '12:15 PM' },
  { label: '10 Dec 2026', iso: '2026-12-10', time: '04:05 PM' },
  { label: '09 Dec 2026', iso: '2026-12-09', time: '10:50 AM' },
];

const PURCHASE_DAYS: ReadonlyArray<{ label: string; iso: string }> = [
  { label: '16 Dec 2026', iso: '2026-12-16' },
  { label: '13 Dec 2026', iso: '2026-12-13' },
  { label: '10 Dec 2026', iso: '2026-12-10' },
  { label: '06 Dec 2026', iso: '2026-12-06' },
  { label: '02 Dec 2026', iso: '2026-12-02' },
];

function paymentAccountFor(method: PaymentMethod): string {
  if (method === 'bKash') return 'bKash Business';
  if (method === 'Nagad') return 'Nagad Merchant';
  if (method === 'Bank') return 'Dutch-Bangla Bank · 4582';
  return 'Cash counter';
}

function buildRunningShopPreset(seed: CategorySeed): DemoShopPreset {
  const { prefix, products, parties } = seed;
  const customers = parties.filter((p) => p.roles.includes('Customer'));
  const suppliers = parties.filter((p) => p.roles.includes('Supplier'));
  const borrower = parties.find((p) => p.roles.includes('Borrower'));
  const lender = parties.find((p) => p.roles.includes('Lender'));

  // 1. Rich FIFO / FEFO Stock Lots (12 primary lots + 3 secondary lots = 15 lots)
  const lots: StockLot[] = products.map((p, idx) => {
    const purRef = `PUR-${prefix}-${String(110 + (idx % 5)).padStart(3, '0')}`;
    const receivedAt = PURCHASE_DAYS[idx % PURCHASE_DAYS.length].label;
    const isExpiry = Boolean(p.expiry?.enabled);
    const expiryMonth = String(((idx % 9) + 2)).padStart(2, '0');
    const expiryYear = idx % 3 === 0 ? '2027' : '2028';
    const serials =
      p.serialTracking && p.serialTracking !== 'Off'
        ? [1, 2, 3].map((n) => `${p.sku.replace(/[^A-Z0-9]/g, '')}-${String(100 + idx * 10 + n)}`)
        : undefined;
    return {
      id: `${prefix.toLowerCase()}-lot-${idx + 1}`,
      productId: p.id,
      label: isExpiry ? `BATCH-${prefix}-${260 + idx}` : purRef,
      receivedAt,
      quantity: Math.round(p.stock * 1.25),
      available: p.stock,
      unitCost: p.purchasePrice,
      source: idx >= 10 ? 'Opening' : 'Purchase',
      reference: idx >= 10 ? undefined : purRef,
      ...(isExpiry ? { batchNumber: `B-${prefix}-${260 + idx}`, manufactureDate: '2026-04-01', expiryDate: `${expiryYear}-${expiryMonth}-18` } : {}),
      ...(serials ? { serials } : {}),
    };
  });

  // Add 3 secondary lots on top-selling items so FIFO/FEFO lot breakdown shows multiple batches
  for (let i = 0; i < 3; i += 1) {
    const p = products[i];
    if (!p) continue;
    const isExpiry = Boolean(p.expiry?.enabled);
    lots.push({
      id: `${prefix.toLowerCase()}-lot-sec-${i + 1}`,
      productId: p.id,
      label: isExpiry ? `BATCH-${prefix}-OLD${i + 1}` : `PUR-${prefix}-10${i + 1}`,
      receivedAt: '25 Nov 2026',
      quantity: Math.max(10, Math.round(p.stock * 0.35)),
      available: Math.max(4, Math.round(p.stock * 0.15)),
      unitCost: Math.round(p.purchasePrice * 0.96 * 100) / 100,
      source: 'Purchase',
      reference: `PUR-${prefix}-10${i + 1}`,
      ...(isExpiry ? { batchNumber: `B-${prefix}-OLD${i + 1}`, manufactureDate: '2025-11-10', expiryDate: '2027-02-12' } : {}),
    });
  }

  // 2. 12 Realistic Sales Invoices spanning 10 days (Paid, Partial, Due across Cash/bKash/Nagad/Bank)
  const methods: readonly PaymentMethod[] = ['Cash', 'bKash', 'Bank', 'Cash', 'Nagad', 'Cash', 'bKash', 'Bank', 'Cash', 'bKash', 'Cash', 'Nagad'];
  const sales: SalesInvoice[] = SALE_DAYS.map((day, idx) => {
    const isWalkIn = idx === 1 || idx === 5 || idx === 9;
    const cust = isWalkIn ? null : customers[idx % customers.length];
    const pA = products[idx % products.length];
    const pB = products[(idx + 3) % products.length];
    const pC = idx % 2 === 0 ? products[(idx + 6) % products.length] : null;

    const qtyA = pA.unit === 'Gira' ? 80 : pA.sellPrice >= 5000 ? 1 : pA.sellPrice >= 500 ? 4 : pA.sellPrice <= 20 ? 60 : 12;
    const qtyB = pB.unit === 'Gira' ? 48 : pB.sellPrice >= 5000 ? 1 : pB.sellPrice >= 500 ? 3 : pB.sellPrice <= 20 ? 40 : 8;
    const qtyC = pC ? (pC.unit === 'Gira' ? 32 : pC.sellPrice >= 5000 ? 1 : pC.sellPrice >= 500 ? 2 : pC.sellPrice <= 20 ? 30 : 5) : 0;

    const lineList = [
      { p: pA, qty: qtyA },
      { p: pB, qty: qtyB },
      ...(pC ? [{ p: pC, qty: qtyC }] : []),
    ];

    const lines = lineList.map(({ p, qty }, lineIdx) => {
      const lineTotal = Math.round(p.sellPrice * qty * 100) / 100;
      const qtyLabel = p.unit === 'Gira'
        ? `${Math.floor(qty / 16)} Gaj`
        : p.tileSpec?.enabled
          ? `${Math.round((qty / p.tileSpec.piecesPerBox) * 16)} Sqft`
          : String(qty);
      return {
        id: `${prefix.toLowerCase()}-sl-${idx + 1}-${lineIdx + 1}`,
        productId: p.id,
        name: p.name,
        quantity: qtyLabel,
        unit: p.unit,
        returnableQuantity: qty,
        soldBaseQuantity: qty,
        price: p.sellPrice,
        total: lineTotal,
        unitCost: p.purchasePrice,
      };
    });

    const subtotal = Math.round(lines.reduce((s, l) => s + l.total, 0) * 100) / 100;
    const discount = idx % 3 === 0 ? Math.min(Math.round(subtotal * 0.03), 450) : 0;
    const total = Math.max(0, Math.round((subtotal - discount) * 100) / 100);
    const method = methods[idx % methods.length];

    let status: SalesInvoice['status'] = 'Paid';
    let paid = total;
    if (!isWalkIn && (idx === 0 || idx === 3 || idx === 6 || idx === 10)) {
      status = 'Partial';
      paid = Math.round(total * 0.6);
    } else if (!isWalkIn && (idx === 4 || idx === 8)) {
      status = 'Due';
      paid = 0;
    }
    const due = Math.max(0, Math.round((total - paid) * 100) / 100);
    const invNo = `INV-${prefix}-${String(412 - idx).padStart(4, '0')}`;

    return {
      id: `${prefix.toLowerCase()}-inv-${idx + 1}`,
      invoice: invNo,
      date: day.label,
      time: day.time,
      party: cust ? cust.name : 'Walk-in customer',
      ...(cust ? { partyId: cust.id, phone: cust.phone, address: cust.area } : {}),
      items: lines.length,
      subtotal,
      discount,
      rounding: 0,
      total,
      paid,
      due,
      method,
      status,
      payments: paid > 0
        ? [{ id: `${prefix.toLowerCase()}-pay-${idx + 1}`, method, account: paymentAccountFor(method), amount: paid }]
        : [],
      salesperson: seed.defaultOwnerName,
      lines,
      transactionDate: day.iso,
    };
  });

  // 3. 5 Supplier Purchases
  const purchases: Purchase[] = PURCHASE_DAYS.map((day, idx) => {
    const sup = suppliers[idx % suppliers.length];
    const p1 = products[(idx * 2) % products.length];
    const p2 = products[(idx * 2 + 1) % products.length];
    const q1 = p1.unit === 'Gira' ? 320 : p1.sellPrice >= 5000 ? 6 : 45;
    const q2 = p2.unit === 'Gira' ? 240 : p2.sellPrice >= 5000 ? 4 : 30;
    const total = Math.round((p1.purchasePrice * q1 + p2.purchasePrice * q2) * 100) / 100;
    const paid = idx === 1 || idx === 3 ? total : Math.round(total * 0.58);
    return {
      id: `${prefix.toLowerCase()}-pu-${idx + 1}`,
      ref: `PUR-${prefix}-${String(114 - idx).padStart(3, '0')}`,
      date: day.label,
      supplierId: sup?.id,
      supplier: sup?.name || 'Dhaka Wholesale Supplier',
      items: `${p1.name} × ${q1} ${p1.unit}, ${p2.name} × ${q2} ${p2.unit}`,
      total,
      paid,
      transactionDate: day.iso,
    };
  });

  // 4. 8 Shop Expenses
  const expenses: Expense[] = seed.expenseSpec.map((e, idx) => ({
    id: `${prefix.toLowerCase()}-exp-${idx + 1}`,
    ref: `EXP-${prefix}-${String(88 - idx).padStart(3, '0')}`,
    date: e.day,
    category: e.category,
    payee: e.payee,
    note: e.note,
    amount: e.amount,
    paid: e.amount,
    method: e.method,
    transactionDate: e.iso,
  }));

  // 5. Stock Movements (24 entries across products)
  const movements: StockMovement[] = products.flatMap((p, idx) => {
    const openQty = Math.max(2, Math.round(p.stock * 0.45));
    const purQty = Math.max(4, Math.round(p.stock * 0.8));
    const soldQty = Math.max(1, openQty + purQty - p.stock);
    return [
      {
        id: `${prefix.toLowerCase()}-mov-open-${idx + 1}`,
        productId: p.id,
        date: '2026-12-01',
        type: 'Opening',
        quantity: openQty,
        balance: openQty,
        note: 'Opening stock count',
      },
      {
        id: `${prefix.toLowerCase()}-mov-pur-${idx + 1}`,
        productId: p.id,
        date: PURCHASE_DAYS[idx % PURCHASE_DAYS.length].iso,
        type: 'Purchase',
        quantity: purQty,
        balance: openQty + purQty,
        reference: purchases[idx % purchases.length].ref,
        note: `Received from ${purchases[idx % purchases.length].supplier}`,
      },
      {
        id: `${prefix.toLowerCase()}-mov-sale-${idx + 1}`,
        productId: p.id,
        date: SALE_DAYS[idx % SALE_DAYS.length].iso,
        type: 'Sale',
        quantity: -soldQty,
        balance: p.stock,
        reference: sales[idx % sales.length].invoice,
        note: `Sold to ${sales[idx % sales.length].party}`,
      },
    ];
  });

  // 6. 3 Realistic Quotations (Sent, Accepted, Draft)
  const quotations: Quotation[] = [0, 1, 2].map((qIdx) => {
    const cust = customers[qIdx % customers.length];
    const p1 = products[(qIdx * 3) % products.length];
    const p2 = products[(qIdx * 3 + 2) % products.length];
    const q1 = p1.sellPrice >= 5000 ? 2 : 10;
    const q2 = p2.sellPrice >= 5000 ? 1 : 6;
    const statuses: readonly Quotation['status'][] = ['Sent', 'Accepted', 'Draft'];
    return {
      id: `${prefix.toLowerCase()}-qt-${qIdx + 1}`,
      number: `QT-${prefix}-${String(41 + qIdx).padStart(4, '0')}`,
      date: `2026-12-${String(14 + qIdx).padStart(2, '0')}`,
      validUntil: `2026-12-${String(24 + qIdx).padStart(2, '0')}`,
      partyId: cust?.id,
      customerName: cust?.name || 'Corporate Customer',
      customerPhone: cust?.phone,
      lines: [
        { id: `ql-${qIdx}-1`, productId: p1.id, name: p1.name, unit: p1.unit, quantity: q1, price: p1.sellPrice },
        { id: `ql-${qIdx}-2`, productId: p2.id, name: p2.name, unit: p2.unit, quantity: q2, price: p2.sellPrice },
      ],
      discount: qIdx === 0 ? 250 : 0,
      note: 'Quotation valid for 10 days. Delivery charge separate.',
      status: statuses[qIdx],
      updatedAt: `2026-12-${String(14 + qIdx).padStart(2, '0')}`,
    };
  });

  // 7. 2 Sales Returns & 2 Customer Credits
  const ret1Inv = sales[2];
  const ret2Inv = sales[6];
  const ret1Amt = Math.min(ret1Inv.total, Math.round(ret1Inv.lines[0].price * 2));
  const ret2Amt = Math.min(ret2Inv.total, Math.round(ret2Inv.lines[0].price));
  const salesReturns: SalesReturn[] = [
    {
      id: `RTN-${prefix}-0014`,
      date: '16 Dec 2026',
      customer: customers[0].name,
      customerId: customers[0].id,
      invoices: [ret1Inv.invoice],
      items: `${ret1Inv.lines[0].name} × 2`,
      amount: ret1Amt,
      settlement: 'Adjust due',
      note: 'Excess quantity returned in sealed pack',
      transactionDate: '2026-12-16',
    },
    {
      id: `RTN-${prefix}-0013`,
      date: '13 Dec 2026',
      customer: customers[1].name,
      customerId: customers[1].id,
      invoices: [ret2Inv.invoice],
      items: `${ret2Inv.lines[0].name} × 1`,
      amount: ret2Amt,
      settlement: 'Customer credit',
      note: 'Credited to customer advance balance',
      transactionDate: '2026-12-13',
    },
  ];
  const customerCredits: CustomerCredit[] = [
    {
      id: `CR-${prefix}-0031`,
      customerId: customers[1].id,
      customer: customers[1].name,
      balance: ret2Amt,
      source: salesReturns[1].id,
      updatedAt: '13 Dec 2026',
    },
    {
      id: `CR-${prefix}-0030`,
      customerId: customers[2].id,
      customer: customers[2].name,
      balance: 2500,
      source: 'Advance deposit',
      updatedAt: '11 Dec 2026',
    },
  ];

  // 8. Rich Party Ledger Entries so every party shows full activity
  const ledgerEntries: LedgerEntry[] = [];
  for (const cust of customers) {
    ledgerEntries.push({
      id: `${prefix.toLowerCase()}-le-open-${cust.id}`,
      partyId: cust.id,
      date: '01 Dec 2026',
      type: 'opening',
      description: 'Opening balance brought forward',
      debit: Math.max(0, Math.round(cust.balance * 0.45)),
      credit: 0,
    });
  }
  for (const inv of sales) {
    if (!inv.partyId) continue;
    ledgerEntries.push({
      id: `${prefix.toLowerCase()}-le-inv-${inv.id}`,
      partyId: inv.partyId,
      date: inv.date,
      type: 'invoice',
      ref: inv.invoice,
      description: inv.lines.map((l) => `${l.name} × ${l.quantity}`).join(', '),
      debit: inv.total,
      credit: 0,
    });
    if (inv.paid > 0) {
      ledgerEntries.push({
        id: `${prefix.toLowerCase()}-le-pay-${inv.id}`,
        partyId: inv.partyId,
        date: inv.date,
        type: 'payment',
        ref: inv.invoice,
        description: `Payment received via ${inv.method}`,
        debit: 0,
        credit: inv.paid,
      });
    }
  }
  for (const pu of purchases) {
    if (!pu.supplierId) continue;
    ledgerEntries.push({
      id: `${prefix.toLowerCase()}-le-pu-${pu.id}`,
      partyId: pu.supplierId,
      date: pu.date,
      type: 'purchase',
      ref: pu.ref,
      description: pu.items,
      debit: 0,
      credit: pu.total,
    });
    if (pu.paid > 0) {
      ledgerEntries.push({
        id: `${prefix.toLowerCase()}-le-pupay-${pu.id}`,
        partyId: pu.supplierId,
        date: pu.date,
        type: 'payment',
        ref: pu.ref,
        description: 'Supplier payment settled',
        debit: pu.paid,
        credit: 0,
      });
    }
  }

  // 9. Finance Accounts, People, Loan Transactions, Transfers, Cash Session & Cheques
  const financeAccounts: FinanceAccount[] = [
    { id: 'acc-cash', name: 'Cash counter', type: 'Cash', balance: seed.cashBalance, openingBalance: Math.round(seed.cashBalance * 0.72), status: 'Active', lastActivity: 'Today, 05:45 PM' },
    { id: 'acc-petty', name: 'Petty Cash', type: 'Petty Cash', balance: 12500, openingBalance: 15000, status: 'Active', lastActivity: 'Yesterday' },
    { id: 'acc-dbl', name: 'Dutch-Bangla Bank · 4582', type: 'Bank', institution: 'Dutch-Bangla Bank', number: '4582', balance: seed.bankBalance, openingBalance: Math.round(seed.bankBalance * 0.85), status: 'Active', lastActivity: 'Today, 01:15 PM' },
    { id: 'acc-bkash', name: 'bKash Business', type: 'Mobile Banking', institution: 'bKash', number: seed.defaultPhone, balance: 34800, openingBalance: 18000, status: 'Active', lastActivity: 'Today, 02:20 PM' },
    { id: 'acc-nagad', name: 'Nagad Merchant', type: 'Mobile Banking', institution: 'Nagad', number: seed.defaultPhone, balance: 19400, openingBalance: 11200, status: 'Active', lastActivity: '15 Dec 2026' },
  ];

  const financePeople: FinancePerson[] = [
    { id: `${prefix.toLowerCase()}-fp-owner`, name: seed.defaultOwnerName, phone: seed.defaultPhone, description: 'Proprietor', roles: ['Owner'], status: 'Active' },
    ...(lender ? [{ id: lender.id, name: lender.name, phone: lender.phone, description: 'Business loan partner', roles: ['Lender'] as FinancePerson['roles'], status: 'Active' as const }] : []),
    ...(borrower ? [{ id: borrower.id, name: borrower.name, phone: borrower.phone, description: 'Short-term borrower', roles: ['Borrower'] as FinancePerson['roles'], status: 'Active' as const }] : []),
  ];

  const financeTransactions: FinanceTransaction[] = [
    {
      id: `FIN-${prefix}-001`,
      date: '01 Dec 2026',
      type: 'Owner Credit',
      relationship: 'Owner Balance',
      party: seed.defaultOwnerName,
      partyId: financePeople[0].id,
      method: 'Bank',
      account: 'Dutch-Bangla Bank · 4582',
      accountId: 'acc-dbl',
      amount: 150000,
      direction: 'in',
      reference: 'CAP-DEC-01',
      note: 'December working capital top-up',
      status: 'Active',
      createdBy: seed.defaultOwnerName,
    },
    ...(lender ? [{
      id: `FIN-${prefix}-002`,
      date: '05 Dec 2026',
      type: 'Lender Credit' as const,
      relationship: 'Lender Balance' as const,
      party: lender.name,
      partyId: lender.id,
      method: 'Bank' as const,
      account: 'Dutch-Bangla Bank · 4582',
      accountId: 'acc-dbl',
      amount: Math.abs(lender.balance),
      direction: 'in' as const,
      reference: 'LN-IN-04',
      note: 'Seasonal stock purchase loan',
      status: 'Active' as const,
      createdBy: seed.defaultOwnerName,
    }] : []),
    ...(borrower ? [{
      id: `FIN-${prefix}-003`,
      date: '09 Dec 2026',
      type: 'Borrower Debit' as const,
      relationship: 'Borrower Balance' as const,
      party: borrower.name,
      partyId: borrower.id,
      method: 'Cash' as const,
      account: 'Cash counter',
      accountId: 'acc-cash',
      amount: Math.abs(borrower.balance),
      direction: 'out' as const,
      reference: 'BRW-OUT-02',
      note: 'Short-term loan disbursed',
      status: 'Active' as const,
      createdBy: seed.defaultOwnerName,
    }] : []),
    {
      id: `FIN-${prefix}-004`,
      date: '14 Dec 2026',
      type: 'Owner Debit',
      relationship: 'Owner Balance',
      party: seed.defaultOwnerName,
      partyId: financePeople[0].id,
      method: 'Cash',
      account: 'Cash counter',
      accountId: 'acc-cash',
      amount: 15000,
      direction: 'out',
      reference: 'DRW-DEC-02',
      note: 'Monthly owner drawing',
      status: 'Active',
      createdBy: seed.defaultOwnerName,
    },
  ];

  const accountTransfers: AccountTransfer[] = [
    {
      id: `TRF-${prefix}-01`,
      date: '15 Dec 2026',
      from: 'Cash counter',
      to: 'Dutch-Bangla Bank · 4582',
      fromAccountId: 'acc-cash',
      toAccountId: 'acc-dbl',
      amount: 35000,
      reference: 'Daily cash deposit',
      status: 'Completed',
    },
    {
      id: `TRF-${prefix}-02`,
      date: '11 Dec 2026',
      from: 'bKash Business',
      to: 'Dutch-Bangla Bank · 4582',
      fromAccountId: 'acc-bkash',
      toAccountId: 'acc-dbl',
      amount: 20000,
      reference: 'Merchant settlement',
      status: 'Completed',
    },
  ];

  const cashSessions: CashSessionRecord[] = [
    {
      id: `CS-${prefix}-2026-12-17`,
      date: '2026-12-17',
      openedAt: '09:10 AM',
      openingCash: 18500,
      expectedCash: seed.cashBalance,
      status: 'Open',
      note: 'Morning drawer counted & verified',
    },
    {
      id: `CS-${prefix}-2026-12-16`,
      date: '2026-12-16',
      openedAt: '09:05 AM',
      closedAt: '09:20 PM',
      openingCash: 15000,
      expectedCash: 42800,
      countedCash: 42800,
      variance: 0,
      status: 'Closed',
      note: 'Matched exact',
    },
  ];

  const cheques: ChequeRecord[] = [
    {
      id: `CHQ-${prefix}-01`,
      direction: 'Received',
      chequeNumber: '458923',
      bank: 'Islami Bank Bangladesh',
      branch: 'Dhaka Main',
      accountHolder: customers[0].name,
      amount: Math.min(35000, Math.max(5000, Math.round(customers[0].balance * 0.5))),
      party: customers[0].name,
      partyId: customers[0].id,
      receivedOrIssuedDate: '2026-12-15',
      chequeDate: '2026-12-20',
      depositAccount: 'Dutch-Bangla Bank · 4582',
      depositAccountId: 'acc-dbl',
      reference: sales[0].invoice,
      status: 'Received',
      createdAt: '2026-12-15T15:20:00+06:00',
      postedBy: seed.defaultOwnerName,
    },
    {
      id: `CHQ-${prefix}-02`,
      direction: 'Issued',
      chequeNumber: '091144',
      bank: 'Dutch-Bangla Bank',
      amount: Math.min(30000, Math.max(8000, Math.round(purchases[0].total * 0.4))),
      party: suppliers[0].name,
      partyId: suppliers[0].id,
      receivedOrIssuedDate: '2026-12-14',
      chequeDate: '2026-12-19',
      depositAccount: 'Dutch-Bangla Bank · 4582',
      depositAccountId: 'acc-dbl',
      reference: purchases[0].ref,
      status: 'Presented',
      createdAt: '2026-12-14T13:10:00+06:00',
      postedBy: seed.defaultOwnerName,
    },
  ];

  const warrantyProduct = products.find((p) => p.warranty?.enabled) ?? products[1];
  const warrantyCases: WarrantyCase[] = [
    {
      id: `WRN-${prefix}-01`,
      receivedAt: '15 Dec 2026, 11:20 AM',
      customer: customers[0].name,
      customerId: customers[0].id,
      phone: customers[0].phone,
      invoice: sales[0].invoice,
      productId: warrantyProduct.id,
      product: warrantyProduct.name,
      issue: 'Replacement claim under shop warranty terms.',
      status: 'Sent to supplier',
      route: 'Supplier',
      supplier: suppliers[0].name,
      supplierRef: `SUP-${prefix}-881`,
      expectedDate: '21 Dec 2026',
      events: [
        { id: `we-${prefix}-1`, date: '15 Dec, 11:20 AM', title: 'Warranty received', note: `Verified against ${sales[0].invoice}` },
        { id: `we-${prefix}-2`, date: '15 Dec, 03:45 PM', title: 'Sent to supplier', note: suppliers[0].name },
      ],
    },
  ];

  const lowStockProd = products.find((p) => p.stock <= p.minStock) ?? products[products.length - 1];
  const notifications: DemoNotificationItem[] = [
    {
      id: `${prefix.toLowerCase()}-n1`,
      title: `${lowStockProd.name} is low`,
      body: `${lowStockProd.stock} ${lowStockProd.unit} left · minimum ${lowStockProd.minStock}`,
      time: '14 min ago',
      tone: 'warning',
    },
    {
      id: `${prefix.toLowerCase()}-n2`,
      title: 'bKash payment received',
      body: `${customers[0].name} paid ৳${sales[0].paid.toLocaleString('en-IN')} for ${sales[0].invoice}`,
      time: '1 hr ago',
      tone: 'success',
    },
    {
      id: `${prefix.toLowerCase()}-n3`,
      title: 'Supplier bill payable soon',
      body: `${suppliers[0].name} · ${purchases[0].ref} · ৳${Math.max(0, purchases[0].total - purchases[0].paid).toLocaleString('en-IN')}`,
      time: '3 hr ago',
      tone: 'danger',
    },
    {
      id: `${prefix.toLowerCase()}-n4`,
      title: 'Cash session opened',
      body: `Opening float ৳18,500 by ${seed.defaultOwnerName}`,
      time: '9:10 AM',
      tone: 'info',
    },
  ];

  return {
    id: seed.id,
    meta: seed.meta,
    defaultShopName: seed.defaultShopName,
    defaultShopNameBn: seed.defaultShopNameBn,
    defaultOwnerName: seed.defaultOwnerName,
    defaultPhone: seed.defaultPhone,
    defaultAddress: seed.defaultAddress,
    settingsDefaults: seed.settingsDefaults,
    categories: seed.categories,
    products,
    lots,
    movements,
    parties,
    ledgerEntries,
    sales,
    salesReturns,
    customerCredits,
    quotations,
    purchases,
    expenses,
    financeAccounts,
    financePeople,
    financeTransactions,
    accountTransfers,
    cashSessions,
    cheques,
    warrantyCases,
    notifications,
    cashBalance: seed.cashBalance,
    bankBalance: seed.bankBalance,
  };
}

const PRESETS: Record<DemoShopCategoryId, DemoShopPreset> = {
  hardware: buildRunningShopPreset({
    id: 'hardware',
    prefix: 'HW',
    meta: DEMO_SHOP_CATEGORIES[0],
    defaultShopName: 'Nawabpur Hardware House',
    defaultShopNameBn: 'নবাবপুর হার্ডওয়্যার হাউস',
    defaultOwnerName: 'Mahmud Hasan',
    defaultPhone: '01711-234567',
    defaultAddress: '48 Nawabpur Road, Dhaka-1100',
    settingsDefaults: { defaultUnit: 'Pcs', allocation: 'FIFO', serial: 'Off', warranty: false, warrantyMonths: 12, expiry: false, expiryDays: 30 },
    categories: ['All', 'Plumbing', 'Electrical', 'Sanitary', 'Steel & Fasteners', 'Paint & Tools'],
    products: [
      { id: 'hw-p1', name: 'PVC Pipe 1.5" (20 ft)', nameBn: 'পিভিসি পাইপ ১.৫ ইঞ্চি', sku: 'HW-PVC-15', category: 'Plumbing', brand: 'RFL', unit: 'Pcs', stock: 92, minStock: 20, sellPrice: 360, purchasePrice: 285, active: true },
      { id: 'hw-p2', name: 'LED Bulb 12W', nameBn: 'এলইডি বাল্ব ১২ ওয়াট', sku: 'HW-LED-12', category: 'Electrical', brand: 'Super Star', unit: 'Pcs', altUnit: { unit: 'Box', factor: 10, price: 1550 }, stockViewUnit: 'Box', stock: 145, minStock: 30, sellPrice: 165, purchasePrice: 125, warranty: { enabled: true, duration: 12, durationUnit: 'Months', type: 'Replacement', terms: 'Original invoice required.' }, active: true },
      { id: 'hw-p3', name: 'Brass Gate Valve 3/4"', nameBn: 'ব্রাস গেট ভালভ ৩/৪ ইঞ্চি', sku: 'HW-VLV-34', category: 'Plumbing', brand: 'Sharif Metal', unit: 'Pcs', stock: 6, minStock: 10, sellPrice: 650, purchasePrice: 510, active: true },
      { id: 'hw-p4', name: 'Electric Wire 1.5 rm', nameBn: 'ইলেকট্রিক তার ১.৫ আরএম', sku: 'HW-WIR-15', category: 'Electrical', brand: 'BRB Cable', unit: 'Coil', stock: 18, minStock: 5, sellPrice: 2450, purchasePrice: 2120, active: true },
      { id: 'hw-p5', name: 'MS Angle 1.5" (3mm)', nameBn: 'এমএস অ্যাঙ্গেল ১.৫ ইঞ্চি', sku: 'HW-STL-15', category: 'Steel & Fasteners', brand: 'BSRM', unit: 'Kg', stock: 420, minStock: 100, sellPrice: 108, purchasePrice: 94, active: true },
      { id: 'hw-p6', name: 'CPVC Pipe 3/4" Hot/Cold', nameBn: 'সিপিভিসি পাইপ ৩/৪ ইঞ্চি', sku: 'HW-CPVC-34', category: 'Plumbing', brand: 'Gazi Pipes', unit: 'Pcs', stock: 64, minStock: 15, sellPrice: 440, purchasePrice: 355, active: true },
      { id: 'hw-p7', name: 'Bib Cock Heavy Brass', nameBn: 'বিব কক হেভি ব্রাস', sku: 'HW-BIB-01', category: 'Sanitary', brand: 'Sattar Metal', unit: 'Pcs', stock: 54, minStock: 12, sellPrice: 520, purchasePrice: 410, active: true },
      { id: 'hw-p8', name: 'Basin Mixer Chrome', nameBn: 'বেসিন মিক্সার ক্রোম', sku: 'HW-MIX-02', category: 'Sanitary', brand: 'RFL Rosa', unit: 'Pcs', stock: 14, minStock: 4, sellPrice: 2850, purchasePrice: 2320, warranty: { enabled: true, duration: 12, durationUnit: 'Months', type: 'Seller', terms: 'Cartridge service warranty.' }, active: true },
      { id: 'hw-p9', name: 'SS Door Hinge 4" (Pair)', nameBn: 'এসএস কব্জা ৪ ইঞ্চি', sku: 'HW-HNG-04', category: 'Steel & Fasteners', brand: 'Kiam', unit: 'Pair', stock: 75, minStock: 20, sellPrice: 185, purchasePrice: 142, active: true },
      { id: 'hw-p10', name: 'Berger Robbialac 4L White', nameBn: 'বার্জার পেইন্ট ৪ লিটার সাদা', sku: 'HW-PNT-4L', category: 'Paint & Tools', brand: 'Berger', unit: 'Pcs', stock: 22, minStock: 6, sellPrice: 1680, purchasePrice: 1440, active: true },
      { id: 'hw-p11', name: 'MCB Circuit Breaker 32A', nameBn: 'এমসিবি সার্কিট ব্রেকার ৩২এ', sku: 'HW-MCB-32', category: 'Electrical', brand: 'Schneider', unit: 'Pcs', stock: 8, minStock: 12, sellPrice: 480, purchasePrice: 375, active: true },
      { id: 'hw-p12', name: 'Silicone Sealant Clear 300ml', nameBn: 'সিলিকন সিল্যান্ট ৩০০ মি.লি.', sku: 'HW-SIL-300', category: 'Paint & Tools', brand: 'Wacker', unit: 'Pcs', stock: 46, minStock: 10, sellPrice: 290, purchasePrice: 220, active: true },
    ],
    parties: [
      { id: 'hw-c1', name: 'Rahman Hardware', nameBn: 'রহমান হার্ডওয়্যার', roles: ['Customer'], phone: '01711-482093', area: 'Nawabpur, Dhaka', balance: 48650, lastActivity: 'Today', avatarColor: '#0D7C74', status: 'Active' },
      { id: 'hw-c2', name: 'Mim Construction', nameBn: 'মিম কনস্ট্রাকশন', roles: ['Customer'], phone: '01912-774310', area: 'Uttara, Dhaka', balance: 96500, lastActivity: 'Yesterday', avatarColor: '#B45309', status: 'Active' },
      { id: 'hw-c3', name: 'Hossain Electric & Sanitary', nameBn: 'হোসেন ইলেকট্রিক', roles: ['Customer'], phone: '01815-660372', area: 'Mirpur, Dhaka', balance: 24300, lastActivity: '2 days ago', avatarColor: '#14998F', status: 'Active' },
      { id: 'hw-c4', name: 'Nur Enterprise Builders', nameBn: 'নূর এন্টারপ্রাইজ', roles: ['Customer'], phone: '01673-551920', area: 'Dhanmondi, Dhaka', balance: 18400, lastActivity: '3 days ago', avatarColor: '#0F766E', status: 'Active' },
      { id: 'hw-c5', name: 'Savar Plumbing Works', nameBn: 'সাভার প্লাম্বিং ওয়ার্কস', roles: ['Customer'], phone: '01722-334411', area: 'Savar, Dhaka', balance: 11200, lastActivity: '4 days ago', avatarColor: '#2563EB', status: 'Active' },
      { id: 'hw-s1', name: 'Karim Traders Wholesale', nameBn: 'করিম ট্রেডার্স', roles: ['Supplier'], phone: '01819-220415', area: 'Bangshal, Dhaka', balance: -126400, lastActivity: 'Yesterday', avatarColor: '#22364F', status: 'Active' },
      { id: 'hw-s2', name: 'Padma Electric Supply', nameBn: 'পদ্মা ইলেকট্রিক সাপ্লাই', roles: ['Supplier', 'Vendor'], phone: '01730-118923', area: 'Nawabpur, Dhaka', balance: -68500, lastActivity: '2 days ago', avatarColor: '#3A4D66', status: 'Active' },
      { id: 'hw-b1', name: 'Rafiq Mia', nameBn: 'রফিক মিয়া', roles: ['Borrower'], phone: '01715-660120', area: 'Motijheel, Dhaka', balance: 22000, lastActivity: '3 days ago', avatarColor: '#0284C7', status: 'Active' },
      { id: 'hw-l1', name: 'Haji Kamal Uddin', nameBn: 'হাজী কামাল উদ্দিন', roles: ['Lender'], phone: '01811-112233', area: 'Wari, Dhaka', balance: -85000, lastActivity: '5 days ago', avatarColor: '#7C3AED', status: 'Active' },
      { id: 'hw-v1', name: 'Shapla Pickup Transport', nameBn: 'শাপলা পিকআপ', roles: ['Payee'], phone: '01911-887766', area: 'Gulistan, Dhaka', balance: 0, lastActivity: 'Yesterday', avatarColor: '#475569', status: 'Active' },
    ],
    expenseSpec: [
      { category: 'Rent', payee: 'Nawabpur Plaza', note: 'December shop rent', amount: 26000, method: 'Bank', day: '05 Dec 2026', iso: '2026-12-05' },
      { category: 'Salary', payee: 'Counter Staff (2)', note: 'Mid-month staff salary advance', amount: 16000, method: 'Cash', day: '15 Dec 2026', iso: '2026-12-15' },
      { category: 'Transport', payee: 'Shapla Pickup Transport', note: 'Bangshal & Gazipur pipe delivery', amount: 2400, method: 'Cash', day: '16 Dec 2026', iso: '2026-12-16' },
      { category: 'Utilities', payee: 'DPDC Electricity', note: 'November shop electricity bill', amount: 4850, method: 'bKash', day: '12 Dec 2026', iso: '2026-12-12' },
      { category: 'Tea & Snacks', payee: 'Local Tea Stall', note: 'Customer hospitality & staff snacks', amount: 1450, method: 'Cash', day: '17 Dec 2026', iso: '2026-12-17' },
      { category: 'Packaging', payee: 'Fakirapul Paper House', note: 'Cash memo pads & poly bags', amount: 1900, method: 'Cash', day: '10 Dec 2026', iso: '2026-12-10' },
      { category: 'Maintenance', payee: 'Shutter & Rack Repair', note: 'Pipe rack welding repair', amount: 1600, method: 'Cash', day: '08 Dec 2026', iso: '2026-12-08' },
      { category: 'Utilities', payee: 'AmberIT Fiber', note: 'Shop Wi-Fi internet bill', amount: 1200, method: 'bKash', day: '06 Dec 2026', iso: '2026-12-06' },
    ],
    cashBalance: 64200,
    bankBalance: 248000,
  }),

  pharmacy: buildRunningShopPreset({
    id: 'pharmacy',
    prefix: 'PH',
    meta: DEMO_SHOP_CATEGORIES[1],
    defaultShopName: 'Shifa Model Pharmacy',
    defaultShopNameBn: 'শিফা মডেল ফার্মেসি',
    defaultOwnerName: 'Dr. Tareq Ahmed',
    defaultPhone: '01712-884422',
    defaultAddress: '14 Green Road, Dhanmondi, Dhaka-1205',
    settingsDefaults: { defaultUnit: 'Pcs', allocation: 'FEFO', serial: 'Off', warranty: false, warrantyMonths: 12, expiry: true, expiryDays: 90 },
    categories: ['All', 'Tablet', 'Capsule', 'Syrup', 'Antibiotic', 'Saline & OTC', 'Surgical'],
    products: [
      { id: 'ph-p1', name: 'Napa 500mg Tablet', nameBn: 'নাপা ৫০০ মি.গ্রা. ট্যাবলেট', sku: 'PH-NAPA-500', category: 'Tablet', brand: 'Beximco Pharma', unit: 'Pcs', altUnit: { unit: 'Strip', factor: 10, price: 12 }, stockViewUnit: 'Strip', stock: 640, minStock: 100, sellPrice: 1.2, purchasePrice: 0.95, expiry: { enabled: true, dateRequired: true, warningDays: 90, allocationMethod: 'FEFO' }, active: true },
      { id: 'ph-p2', name: 'Seclo 20mg Capsule', nameBn: 'সেকলো ২০ মি.গ্রা. ক্যাপসুল', sku: 'PH-SECL-20', category: 'Capsule', brand: 'Square Pharma', unit: 'Pcs', altUnit: { unit: 'Strip', factor: 10, price: 60 }, stockViewUnit: 'Strip', stock: 420, minStock: 80, sellPrice: 6, purchasePrice: 4.8, expiry: { enabled: true, dateRequired: true, warningDays: 90, allocationMethod: 'FEFO' }, active: true },
      { id: 'ph-p3', name: 'Monas 10mg Tablet', nameBn: 'মোনাস ১০ মি.গ্রা. ট্যাবলেট', sku: 'PH-MONA-10', category: 'Tablet', brand: 'ACME Labs', unit: 'Pcs', altUnit: { unit: 'Strip', factor: 10, price: 160 }, stockViewUnit: 'Strip', stock: 190, minStock: 50, sellPrice: 16, purchasePrice: 13.1, expiry: { enabled: true, dateRequired: true, warningDays: 90, allocationMethod: 'FEFO' }, active: true },
      { id: 'ph-p4', name: 'SMC Orsaline-N Sachet', nameBn: 'ওরস্যালাইন-এন প্যাকেট', sku: 'PH-ORS-N', category: 'Saline & OTC', brand: 'SMC', unit: 'Pcs', altUnit: { unit: 'Box', factor: 20, price: 120 }, stockViewUnit: 'Box', stock: 300, minStock: 60, sellPrice: 6, purchasePrice: 4.9, expiry: { enabled: true, dateRequired: true, warningDays: 60, allocationMethod: 'FEFO' }, active: true },
      { id: 'ph-p5', name: 'Tuska Cough Syrup 100ml', nameBn: 'টাস্কা কাশির সিরাপ ১০০ মি.লি.', sku: 'PH-TSK-100', category: 'Syrup', brand: 'Square Pharma', unit: 'Pcs', stock: 42, minStock: 12, sellPrice: 95, purchasePrice: 78, expiry: { enabled: true, dateRequired: true, warningDays: 90, allocationMethod: 'FEFO' }, active: true },
      { id: 'ph-p6', name: 'Sergel 20mg Capsule', nameBn: 'সার্জেল ২০ মি.গ্রা. ক্যাপসুল', sku: 'PH-SRG-20', category: 'Capsule', brand: 'Healthcare Pharma', unit: 'Pcs', altUnit: { unit: 'Strip', factor: 10, price: 70 }, stockViewUnit: 'Strip', stock: 310, minStock: 60, sellPrice: 7, purchasePrice: 5.7, expiry: { enabled: true, dateRequired: true, warningDays: 90, allocationMethod: 'FEFO' }, active: true },
      { id: 'ph-p7', name: 'Fexo 120mg Tablet', nameBn: 'ফেক্সো ১২০ মি.গ্রা. ট্যাবলেট', sku: 'PH-FXO-120', category: 'Tablet', brand: 'Square Pharma', unit: 'Pcs', altUnit: { unit: 'Strip', factor: 10, price: 90 }, stockViewUnit: 'Strip', stock: 240, minStock: 50, sellPrice: 9, purchasePrice: 7.4, expiry: { enabled: true, dateRequired: true, warningDays: 90, allocationMethod: 'FEFO' }, active: true },
      { id: 'ph-p8', name: 'Zimax 500mg Tablet', nameBn: 'জিম্যাক্স ৫০০ মি.গ্রা. ট্যাবলেট', sku: 'PH-ZMX-500', category: 'Antibiotic', brand: 'Square Pharma', unit: 'Pcs', altUnit: { unit: 'Strip', factor: 6, price: 210 }, stockViewUnit: 'Strip', stock: 48, minStock: 60, sellPrice: 35, purchasePrice: 28.8, expiry: { enabled: true, dateRequired: true, warningDays: 90, allocationMethod: 'FEFO' }, active: true },
      { id: 'ph-p9', name: 'Maxpro 40mg Tablet', nameBn: 'ম্যাক্সপ্রো ৪০ মি.গ্রা.', sku: 'PH-MXP-40', category: 'Tablet', brand: 'Renata', unit: 'Pcs', altUnit: { unit: 'Strip', factor: 14, price: 140 }, stockViewUnit: 'Strip', stock: 210, minStock: 50, sellPrice: 10, purchasePrice: 8.2, expiry: { enabled: true, dateRequired: true, warningDays: 90, allocationMethod: 'FEFO' }, active: true },
      { id: 'ph-p10', name: 'Napa Extra 500/65mg', nameBn: 'নাপা এক্সট্রা ট্যাবলেট', sku: 'PH-NPX-500', category: 'Tablet', brand: 'Beximco Pharma', unit: 'Pcs', altUnit: { unit: 'Strip', factor: 12, price: 30 }, stockViewUnit: 'Strip', stock: 360, minStock: 60, sellPrice: 2.5, purchasePrice: 2.0, expiry: { enabled: true, dateRequired: true, warningDays: 90, allocationMethod: 'FEFO' }, active: true },
      { id: 'ph-p11', name: 'Accu-Chek Test Strips (25s)', nameBn: 'অ্যাকু-চেক গ্লুকোজ স্ট্রিপ', sku: 'PH-GLC-25', category: 'Surgical', brand: 'Roche', unit: 'Box', stock: 5, minStock: 8, sellPrice: 980, purchasePrice: 830, expiry: { enabled: true, dateRequired: true, warningDays: 90, allocationMethod: 'FEFO' }, active: true },
      { id: 'ph-p12', name: 'Savlon Antiseptic Liquid 500ml', nameBn: 'স্যাভলন অ্যান্টিসেপটিক ৫০০ মি.লি.', sku: 'PH-SAV-500', category: 'Saline & OTC', brand: 'ACI', unit: 'Pcs', stock: 28, minStock: 8, sellPrice: 225, purchasePrice: 185, expiry: { enabled: true, dateRequired: true, warningDays: 90, allocationMethod: 'FEFO' }, active: true },
    ],
    parties: [
      { id: 'ph-c1', name: 'Dhanmondi Clinic & Care', nameBn: 'ধানমন্ডি ক্লিনিক', roles: ['Customer'], phone: '01716-332190', area: 'Dhanmondi, Dhaka', balance: 28400, lastActivity: 'Today', avatarColor: '#0D7C74', status: 'Active' },
      { id: 'ph-c2', name: 'Kamrul Islam (Monthly)', nameBn: 'কামরুল ইসলাম', roles: ['Customer'], phone: '01811-540092', area: 'Kalabagan, Dhaka', balance: 4250, lastActivity: 'Yesterday', avatarColor: '#14998F', status: 'Active' },
      { id: 'ph-c3', name: 'Green Life Dental Point', nameBn: 'গ্রীন লাইফ ডেন্টাল', roles: ['Customer'], phone: '01914-778822', area: 'Green Road, Dhaka', balance: 15800, lastActivity: '2 days ago', avatarColor: '#B45309', status: 'Active' },
      { id: 'ph-c4', name: 'Dr. Farhana Chamber', nameBn: 'ডা. ফারহানা চেম্বার', roles: ['Customer'], phone: '01719-443322', area: 'Panthapath, Dhaka', balance: 9600, lastActivity: '3 days ago', avatarColor: '#0F766E', status: 'Active' },
      { id: 'ph-c5', name: 'Shamsul Haque Family', nameBn: 'শামসুল হক পরিবার', roles: ['Customer'], phone: '01675-990011', area: 'Lalmatia, Dhaka', balance: 3150, lastActivity: '4 days ago', avatarColor: '#2563EB', status: 'Active' },
      { id: 'ph-s1', name: 'Square Depot Dhaka', nameBn: 'স্কয়ার ডিপো ঢাকা', roles: ['Supplier'], phone: '01713-900112', area: 'Tejgaon, Dhaka', balance: -64500, lastActivity: 'Yesterday', avatarColor: '#22364F', status: 'Active' },
      { id: 'ph-s2', name: 'Beximco Pharma Supply', nameBn: 'বেক্সিমকো সাপ্লাই', roles: ['Supplier'], phone: '01911-445588', area: 'Mitford, Dhaka', balance: -41200, lastActivity: '2 days ago', avatarColor: '#3A4D66', status: 'Active' },
      { id: 'ph-b1', name: 'Monir Hossain', nameBn: 'মনির হোসেন', roles: ['Borrower'], phone: '01715-221199', area: 'Elephant Road, Dhaka', balance: 12000, lastActivity: '4 days ago', avatarColor: '#0284C7', status: 'Active' },
      { id: 'ph-l1', name: 'Al-Baraka Pharmacy Partner', nameBn: 'আল-বারাকা পার্টনার', roles: ['Lender'], phone: '01812-665544', area: 'Dhanmondi, Dhaka', balance: -50000, lastActivity: '6 days ago', avatarColor: '#7C3AED', status: 'Active' },
      { id: 'ph-v1', name: 'Cold Chain Courier BD', nameBn: 'কোল্ড চেইন কুরিয়ার', roles: ['Payee'], phone: '01913-112200', area: 'Farmgate, Dhaka', balance: 0, lastActivity: 'Yesterday', avatarColor: '#475569', status: 'Active' },
    ],
    expenseSpec: [
      { category: 'Rent', payee: 'Green Road Tower', note: 'Pharmacy shop monthly rent', amount: 32000, method: 'Bank', day: '05 Dec 2026', iso: '2026-12-05' },
      { category: 'Utilities', payee: 'DESCO Electricity', note: 'Insulin fridge & AC power bill', amount: 7450, method: 'bKash', day: '14 Dec 2026', iso: '2026-12-14' },
      { category: 'Salary', payee: 'Pharmacist & Salesman', note: 'Staff monthly salary', amount: 24000, method: 'Cash', day: '15 Dec 2026', iso: '2026-12-15' },
      { category: 'Packaging', payee: 'Mitford Medicine Envelopes', note: 'Printed medicine packets & zip bags', amount: 2200, method: 'Cash', day: '11 Dec 2026', iso: '2026-12-11' },
      { category: 'Transport', payee: 'Cold Chain Courier BD', note: 'Mitford wholesale delivery', amount: 1150, method: 'Cash', day: '16 Dec 2026', iso: '2026-12-16' },
      { category: 'Maintenance', payee: 'Walton Fridge Service', note: 'Vaccine chiller gas top-up', amount: 1850, method: 'Cash', day: '09 Dec 2026', iso: '2026-12-09' },
      { category: 'Tea & Snacks', payee: 'Green Road Cafe', note: 'Night shift staff snacks', amount: 1200, method: 'Cash', day: '17 Dec 2026', iso: '2026-12-17' },
      { category: 'Utilities', payee: 'Link3 Broadband', note: 'Counter internet connection', amount: 1100, method: 'bKash', day: '07 Dec 2026', iso: '2026-12-07' },
    ],
    cashBalance: 44600,
    bankBalance: 168500,
  }),

  fabric: buildRunningShopPreset({
    id: 'fabric',
    prefix: 'FB',
    meta: DEMO_SHOP_CATEGORIES[2],
    defaultShopName: 'Islampur Cloth Emporium',
    defaultShopNameBn: 'ইসলামপুর বস্ত্রালয়',
    defaultOwnerName: 'Haji Nurul Islam',
    defaultPhone: '01715-993311',
    defaultAddress: '22 Ahsanullah Road, Islampur, Dhaka-1100',
    settingsDefaults: { defaultUnit: 'Gira', allocation: 'FIFO', serial: 'Off', warranty: false, warrantyMonths: 12, expiry: false, expiryDays: 30 },
    categories: ['All', 'Thaan Cloth', 'Panjabi Fabric', 'Voile & Lawn', 'Suiting & Shirting', 'Sharee & Three-Piece'],
    products: [
      { id: 'fb-p1', name: 'Cotton Poplin 44" (White)', nameBn: 'কটন পপলিন ৪৪ ইঞ্চি (সাদা)', sku: 'FB-POP-44', category: 'Thaan Cloth', brand: 'Pride Textile', unit: 'Gira', altUnit: { unit: 'Gaj', factor: 16, price: 160 }, stockViewUnit: 'Gaj', stock: 960, minStock: 160, sellPrice: 10, purchasePrice: 7.5, active: true },
      { id: 'fb-p2', name: 'Japanese Voile Printed', nameBn: 'জাপানি ভয়েল প্রিন্ট', sku: 'FB-VOL-JP', category: 'Voile & Lawn', brand: 'Islampur Loom', unit: 'Gira', altUnit: { unit: 'Gaj', factor: 16, price: 240 }, stockViewUnit: 'Gaj', stock: 640, minStock: 128, sellPrice: 15, purchasePrice: 11.25, active: true },
      { id: 'fb-p3', name: 'Egyptian Panjabi Cotton 60"', nameBn: 'ইজিপশিয়ান পাঞ্জাবি কটন ৬০ ইঞ্চি', sku: 'FB-PNJ-60', category: 'Panjabi Fabric', brand: 'Noman Group', unit: 'Gira', altUnit: { unit: 'Gaj', factor: 16, price: 480 }, stockViewUnit: 'Gaj', stock: 480, minStock: 80, sellPrice: 30, purchasePrice: 23, active: true },
      { id: 'fb-p4', name: 'Jamdani Half-Silk Sharee', nameBn: 'জামদানি হাফ-সিল্ক শাড়ি', sku: 'FB-JMD-01', category: 'Sharee & Three-Piece', brand: 'Narayanganj Weaver', unit: 'Pcs', stock: 28, minStock: 6, sellPrice: 3200, purchasePrice: 2450, active: true },
      { id: 'fb-p5', name: 'Pakistani Lawn 3-Piece', nameBn: 'পাকিস্তানি লন থ্রি-পিস', sku: 'FB-LWN-3P', category: 'Sharee & Three-Piece', brand: 'Gul Ahmed', unit: 'Pcs', stock: 34, minStock: 8, sellPrice: 2650, purchasePrice: 2050, active: true },
      { id: 'fb-p6', name: 'Linen Suiting 58" Navy', nameBn: 'লিনেন স্যুটিং ৫৮ ইঞ্চি নেভি', sku: 'FB-LIN-58', category: 'Suiting & Shirting', brand: 'Raymond BD', unit: 'Gira', altUnit: { unit: 'Gaj', factor: 16, price: 560 }, stockViewUnit: 'Gaj', stock: 96, minStock: 128, sellPrice: 35, purchasePrice: 27, active: true },
      { id: 'fb-p7', name: 'Oxford Shirting 58" Sky', nameBn: 'অক্সফোর্ড শার্টিং ৫৮ ইঞ্চি', sku: 'FB-OXF-58', category: 'Suiting & Shirting', brand: 'Zaber & Zubair', unit: 'Gira', altUnit: { unit: 'Gaj', factor: 16, price: 320 }, stockViewUnit: 'Gaj', stock: 512, minStock: 96, sellPrice: 20, purchasePrice: 15.5, active: true },
      { id: 'fb-p8', name: 'Georgette China Floral 44"', nameBn: 'চায়না জর্জেট ফ্লোরাল ৪৪ ইঞ্চি', sku: 'FB-GRG-44', category: 'Voile & Lawn', brand: 'Islampur Import', unit: 'Gira', altUnit: { unit: 'Gaj', factor: 16, price: 288 }, stockViewUnit: 'Gaj', stock: 416, minStock: 96, sellPrice: 18, purchasePrice: 13.5, active: true },
      { id: 'fb-p9', name: 'Katan Silk Bridal Sharee', nameBn: 'কাতান সিল্ক ব্রাইডাল শাড়ি', sku: 'FB-KTN-01', category: 'Sharee & Three-Piece', brand: 'Mirpur Benaroshi', unit: 'Pcs', stock: 4, minStock: 6, sellPrice: 6800, purchasePrice: 5400, active: true },
      { id: 'fb-p10', name: 'Khadar Winter Shawl Cloth', nameBn: 'খদ্দর শীতের চাদর কাপড়', sku: 'FB-KHD-60', category: 'Panjabi Fabric', brand: 'Comilla Khadi', unit: 'Gira', altUnit: { unit: 'Gaj', factor: 16, price: 400 }, stockViewUnit: 'Gaj', stock: 384, minStock: 80, sellPrice: 25, purchasePrice: 19, active: true },
      { id: 'fb-p11', name: 'Muslin Dupatta Printed', nameBn: 'মসলিন ওড়না প্রিন্টেড', sku: 'FB-MSL-DP', category: 'Sharee & Three-Piece', brand: 'Aarong Style', unit: 'Pcs', stock: 45, minStock: 10, sellPrice: 780, purchasePrice: 590, active: true },
      { id: 'fb-p12', name: 'Twill Gabardine Pant Cloth', nameBn: 'গ্যাবার্ডিন প্যান্টের কাপড়', sku: 'FB-GAB-58', category: 'Suiting & Shirting', brand: 'Noman Group', unit: 'Gira', altUnit: { unit: 'Gaj', factor: 16, price: 448 }, stockViewUnit: 'Gaj', stock: 448, minStock: 96, sellPrice: 28, purchasePrice: 21.5, active: true },
    ],
    parties: [
      { id: 'fb-c1', name: 'New Market Tailors & Fabrics', nameBn: 'নিউ মার্কেট টেইলার্স', roles: ['Customer'], phone: '01718-712345', area: 'New Market, Dhaka', balance: 34800, lastActivity: 'Today', avatarColor: '#0D7C74', status: 'Active' },
      { id: 'fb-c2', name: 'Mouchak Fashion Corner', nameBn: 'মৌচাক ফ্যাশন কর্নার', roles: ['Customer'], phone: '01914-882100', area: 'Malibagh, Dhaka', balance: 28500, lastActivity: 'Yesterday', avatarColor: '#B45309', status: 'Active' },
      { id: 'fb-c3', name: 'Gausia Boutique House', nameBn: 'গাউছিয়া বুটিক হাউস', roles: ['Customer'], phone: '01816-441122', area: 'Elephant Road, Dhaka', balance: 19200, lastActivity: '2 days ago', avatarColor: '#14998F', status: 'Active' },
      { id: 'fb-c4', name: 'Savoy Gents Tailors', nameBn: 'স্যাভয় জেন্টস টেইলার্স', roles: ['Customer'], phone: '01711-889900', area: 'Banani, Dhaka', balance: 14600, lastActivity: '3 days ago', avatarColor: '#0F766E', status: 'Active' },
      { id: 'fb-c5', name: 'Narayanganj Dress Mart', nameBn: 'নারায়ণগঞ্জ ড্রেস মার্ট', roles: ['Customer'], phone: '01674-223344', area: 'Chashara, Narayanganj', balance: 11800, lastActivity: '4 days ago', avatarColor: '#2563EB', status: 'Active' },
      { id: 'fb-s1', name: 'Baburhat Mill Supply', nameBn: 'বাবুরহাট মিল সাপ্লাই', roles: ['Supplier'], phone: '01817-334499', area: 'Narsingdi', balance: -92000, lastActivity: 'Yesterday', avatarColor: '#22364F', status: 'Active' },
      { id: 'fb-s2', name: 'Islampur Loom Syndicate', nameBn: 'ইসলামপুর লুম সিন্ডিকেট', roles: ['Supplier'], phone: '01713-665522', area: 'Islampur, Dhaka', balance: -54000, lastActivity: '2 days ago', avatarColor: '#3A4D66', status: 'Active' },
      { id: 'fb-b1', name: 'Master Jahangir Tailor', nameBn: 'মাস্টার জাহাঙ্গীর', roles: ['Borrower'], phone: '01714-556677', area: 'Chawkbazar, Dhaka', balance: 18000, lastActivity: '3 days ago', avatarColor: '#0284C7', status: 'Active' },
      { id: 'fb-l1', name: 'Haji Abdur Rashid', nameBn: 'হাজী আব্দুর রশীদ', roles: ['Lender'], phone: '01819-778899', area: 'Islampur, Dhaka', balance: -70000, lastActivity: '5 days ago', avatarColor: '#7C3AED', status: 'Active' },
      { id: 'fb-v1', name: 'Islampur Van & Coolie', nameBn: 'ইসলামপুর ভ্যান সার্ভিস', roles: ['Payee'], phone: '01912-330011', area: 'Sadarghat, Dhaka', balance: 0, lastActivity: 'Yesterday', avatarColor: '#475569', status: 'Active' },
    ],
    expenseSpec: [
      { category: 'Rent', payee: 'Ahsanullah Market', note: 'Shop & godown monthly rent', amount: 35000, method: 'Bank', day: '05 Dec 2026', iso: '2026-12-05' },
      { category: 'Salary', payee: 'Salesmen (3)', note: 'Showroom staff monthly salary', amount: 27000, method: 'Cash', day: '15 Dec 2026', iso: '2026-12-15' },
      { category: 'Transport', payee: 'Islampur Van & Coolie', note: 'Baburhat fabric bales unloading', amount: 1850, method: 'Cash', day: '16 Dec 2026', iso: '2026-12-16' },
      { category: 'Packaging', payee: 'Chawkbazar Tissue Bags', note: 'Printed tissue cloth bags (500 pcs)', amount: 4200, method: 'Cash', day: '12 Dec 2026', iso: '2026-12-12' },
      { category: 'Utilities', payee: 'DPDC Electricity', note: 'Showroom lighting & AC bill', amount: 5600, method: 'bKash', day: '13 Dec 2026', iso: '2026-12-13' },
      { category: 'Tea & Snacks', payee: 'Islampur Hotel', note: 'Wholesale buyer tea & lunch', amount: 2150, method: 'Cash', day: '17 Dec 2026', iso: '2026-12-17' },
      { category: 'Marketing', payee: 'Facebook Boost BD', note: 'Winter Panjabi & Jamdani ad', amount: 3500, method: 'bKash', day: '10 Dec 2026', iso: '2026-12-10' },
      { category: 'Maintenance', payee: 'Lighting & Cutting Table', note: 'New LED spotlight fixtures', amount: 1900, method: 'Cash', day: '08 Dec 2026', iso: '2026-12-08' },
    ],
    cashBalance: 68500,
    bankBalance: 235000,
  }),

  tiles: buildRunningShopPreset({
    id: 'tiles',
    prefix: 'TL',
    meta: DEMO_SHOP_CATEGORIES[3],
    defaultShopName: 'Mirpur Tiles & Sanitary Gallery',
    defaultShopNameBn: 'মিরপুর টাইলস ও স্যানিটারি গ্যালারি',
    defaultOwnerName: 'Shafiqul Alam',
    defaultPhone: '01711-606090',
    defaultAddress: 'Plot 12, Rokeya Sarani, Mirpur-10, Dhaka',
    settingsDefaults: { defaultUnit: 'Pcs', allocation: 'FIFO', serial: 'Off', warranty: false, warrantyMonths: 12, expiry: false, expiryDays: 30 },
    categories: ['All', 'Floor Tiles', 'Wall Tiles', 'Stair & Parking', 'Sanitary Ware', 'Adhesives & Grout'],
    products: [
      { id: 'tl-p1', name: '24x24" Mirror Polish Floor Tile', nameBn: '২৪×২৪ মিরর পলিশ ফ্লোর টাইলস', sku: 'TL-MP-2424', category: 'Floor Tiles', brand: 'RAK Ceramics', unit: 'Pcs', stock: 320, minStock: 40, sellPrice: 352, purchasePrice: 280, tileSpec: TILE_24X24_SPEC, tileStock: projectTileStock(TILE_24X24_SPEC, 320) ?? undefined, active: true },
      { id: 'tl-p2', name: '12x24" Matt Kitchen Wall Tile', nameBn: '১২×২৪ ম্যাট ওয়াল টাইলস', sku: 'TL-MW-1224', category: 'Wall Tiles', brand: 'DBC Tiles', unit: 'Pcs', stock: 240, minStock: 36, sellPrice: 136, purchasePrice: 108, tileSpec: TILE_12X24_SPEC, tileStock: projectTileStock(TILE_12X24_SPEC, 240) ?? undefined, active: true },
      { id: 'tl-p3', name: 'One-Piece Ceramic Commode', nameBn: 'ওয়ান-পিস সিরামিক কমোড', sku: 'TL-CMD-01', category: 'Sanitary Ware', brand: 'Stella', unit: 'Pcs', stock: 14, minStock: 4, sellPrice: 11500, purchasePrice: 9200, warranty: { enabled: true, duration: 12, durationUnit: 'Months', type: 'Manufacturer', terms: 'Flush mechanism warranty.' }, active: true },
      { id: 'tl-p4', name: 'Tile Adhesive Powder 20kg', nameBn: 'টাইলস আঠা ২০ কেজি বস্তা', sku: 'TL-ADH-20', category: 'Adhesives & Grout', brand: 'Berger', unit: 'Bag', stock: 55, minStock: 12, sellPrice: 680, purchasePrice: 540, active: true },
      { id: 'tl-p5', name: '24x24" Wooden Texture Floor Tile', nameBn: '২৪×২৪ উডেন ফ্লোর টাইলস', sku: 'TL-WD-2424', category: 'Floor Tiles', brand: 'Akij Ceramics', unit: 'Pcs', stock: 220, minStock: 40, sellPrice: 368, purchasePrice: 295, tileSpec: TILE_24X24_SPEC, tileStock: projectTileStock(TILE_24X24_SPEC, 220) ?? undefined, active: true },
      { id: 'tl-p6', name: '16x16" Anti-Slip Parking Tile', nameBn: '১৬×১৬ পার্কিং টাইলস', sku: 'TL-PK-1616', category: 'Stair & Parking', brand: 'Great Wall', unit: 'Pcs', stock: 180, minStock: 36, sellPrice: 110, purchasePrice: 86, tileSpec: TILE_16X16_SPEC, tileStock: projectTileStock(TILE_16X16_SPEC, 180) ?? undefined, active: true },
      { id: 'tl-p7', name: '12x24" Marble Gloss Bath Wall', nameBn: '১২×২৪ বাথরুম ওয়াল টাইলস', sku: 'TL-BW-1224', category: 'Wall Tiles', brand: 'Sheltech', unit: 'Pcs', stock: 192, minStock: 36, sellPrice: 144, purchasePrice: 114, tileSpec: TILE_12X24_SPEC, tileStock: projectTileStock(TILE_12X24_SPEC, 192) ?? undefined, active: true },
      { id: 'tl-p8', name: 'Cabinet Basin with Mirror', nameBn: 'ক্যাবিনেট বেসিন ও আয়না', sku: 'TL-BSN-02', category: 'Sanitary Ware', brand: 'Rosa', unit: 'Pcs', stock: 3, minStock: 5, sellPrice: 8900, purchasePrice: 7150, active: true },
      { id: 'tl-p9', name: 'SS Kitchen Sink Double Bowl', nameBn: 'এসএস ডাবল কিচেন সিঙ্ক', sku: 'TL-SNK-02', category: 'Sanitary Ware', brand: 'RFL', unit: 'Pcs', stock: 16, minStock: 4, sellPrice: 4650, purchasePrice: 3750, active: true },
      { id: 'tl-p10', name: 'Waterproof Tile Grout 1kg White', nameBn: 'ওয়াটারপ্রুফ টাইলস পুটিং ১ কেজি', sku: 'TL-GRT-01', category: 'Adhesives & Grout', brand: 'Sika', unit: 'Kg', stock: 88, minStock: 20, sellPrice: 165, purchasePrice: 125, active: true },
      { id: 'tl-p11', name: 'Tile Spacer Cross 2mm (Pack)', nameBn: 'টাইলস স্পেসার ২ মি.মি.', sku: 'TL-SPC-02', category: 'Adhesives & Grout', brand: 'Local Pro', unit: 'Pcs', stock: 12, minStock: 20, sellPrice: 95, purchasePrice: 65, active: true },
      { id: 'tl-p12', name: 'Overhead Rain Shower Set', nameBn: 'রেইন শাওয়ার সেট ক্রোম', sku: 'TL-SHW-01', category: 'Sanitary Ware', brand: 'Sharif', unit: 'Pcs', stock: 19, minStock: 5, sellPrice: 3850, purchasePrice: 3050, active: true },
    ],
    parties: [
      { id: 'tl-c1', name: 'Greenline Builders Ltd.', nameBn: 'গ্রীনলাইন বিল্ডার্স', roles: ['Customer'], phone: '01711-908070', area: 'Mirpur DOHS, Dhaka', balance: 142000, lastActivity: 'Today', avatarColor: '#0D7C74', status: 'Active' },
      { id: 'tl-c2', name: 'Engr. Kabir Hossain', nameBn: 'ইঞ্জি. কবির হোসেন', roles: ['Customer'], phone: '01818-112233', area: 'Pallabi, Dhaka', balance: 34500, lastActivity: 'Yesterday', avatarColor: '#B45309', status: 'Active' },
      { id: 'tl-c3', name: 'Uttara Homes & Developers', nameBn: 'উত্তরা হোমস ডেভেলপার্স', roles: ['Customer'], phone: '01911-554433', area: 'Sector 11, Uttara', balance: 68000, lastActivity: '2 days ago', avatarColor: '#14998F', status: 'Active' },
      { id: 'tl-c4', name: 'Shahjahan Interior Studio', nameBn: 'শাহজাহান ইন্টেরিয়র', roles: ['Customer'], phone: '01717-223344', area: 'Kazipara, Dhaka', balance: 21500, lastActivity: '3 days ago', avatarColor: '#0F766E', status: 'Active' },
      { id: 'tl-c5', name: 'Mirpur Ceramic Contractors', nameBn: 'মিরপুর সিরামিক কন্ট্রাক্টর', roles: ['Customer'], phone: '01672-889900', area: 'Mirpur-12, Dhaka', balance: 16200, lastActivity: '4 days ago', avatarColor: '#2563EB', status: 'Active' },
      { id: 'tl-s1', name: 'RAK Ceramics Dealer Hub', nameBn: 'আরএকে সিরামিকস ডিলার', roles: ['Supplier'], phone: '01713-220011', area: 'Gazipur', balance: -210000, lastActivity: 'Yesterday', avatarColor: '#22364F', status: 'Active' },
      { id: 'tl-s2', name: 'Akij Ceramics Distribution', nameBn: 'আকিজ সিরামিকস ডিস্ট্রিবিউশন', roles: ['Supplier'], phone: '01814-998877', area: 'Trishal, Mymensingh', balance: -118000, lastActivity: '2 days ago', avatarColor: '#3A4D66', status: 'Active' },
      { id: 'tl-b1', name: 'Delwar Mistri (Tile Foreman)', nameBn: 'দেলোয়ার মিস্ত্রি', roles: ['Borrower'], phone: '01716-774411', area: 'Shewrapara, Dhaka', balance: 25000, lastActivity: '3 days ago', avatarColor: '#0284C7', status: 'Active' },
      { id: 'tl-l1', name: 'Al-Madina Ceramic Investor', nameBn: 'আল-মদিনা পার্টনার', roles: ['Lender'], phone: '01815-332211', area: 'Mirpur-10, Dhaka', balance: -120000, lastActivity: '5 days ago', avatarColor: '#7C3AED', status: 'Active' },
      { id: 'tl-v1', name: 'Gazipur Covered Van Rent', nameBn: 'গাজীপুর ট্রাক সার্ভিস', roles: ['Payee'], phone: '01915-667788', area: 'Tongi, Gazipur', balance: 0, lastActivity: 'Yesterday', avatarColor: '#475569', status: 'Active' },
    ],
    expenseSpec: [
      { category: 'Rent', payee: 'Rokeya Sarani Showroom', note: 'Showroom & warehouse rent', amount: 48000, method: 'Bank', day: '05 Dec 2026', iso: '2026-12-05' },
      { category: 'Transport', payee: 'Gazipur Covered Van Rent', note: 'Tile shipment truck & unloading labor', amount: 6500, method: 'Cash', day: '15 Dec 2026', iso: '2026-12-15' },
      { category: 'Salary', payee: 'Showroom & Godown Team', note: 'Monthly staff salary', amount: 34000, method: 'Bank', day: '14 Dec 2026', iso: '2026-12-14' },
      { category: 'Utilities', payee: 'DESCO Electricity', note: 'Display showroom lights & AC', amount: 8900, method: 'bKash', day: '12 Dec 2026', iso: '2026-12-12' },
      { category: 'Maintenance', payee: 'Display Stand Carpenter', note: 'New 24x24 sample panel frame', amount: 4200, method: 'Cash', day: '11 Dec 2026', iso: '2026-12-11' },
      { category: 'Tea & Snacks', payee: 'Mirpur Sweets & Tea', note: 'Architect & builder hospitality', amount: 2650, method: 'Cash', day: '17 Dec 2026', iso: '2026-12-17' },
      { category: 'Packaging', payee: 'Cardboard Corner Guard', note: 'Tile box strapping & tape', amount: 1750, method: 'Cash', day: '09 Dec 2026', iso: '2026-12-09' },
      { category: 'Marketing', payee: 'Showroom Brochure Print', note: 'New collection sample catalog', amount: 4500, method: 'bKash', day: '07 Dec 2026', iso: '2026-12-07' },
    ],
    cashBalance: 82400,
    bankBalance: 385000,
  }),

  electronics: buildRunningShopPreset({
    id: 'electronics',
    prefix: 'EL',
    meta: DEMO_SHOP_CATEGORIES[4],
    defaultShopName: 'Multiplan Electronics & Mobile',
    defaultShopNameBn: 'মাল্টিপ্ল্যান ইলেকট্রনিক্স ও মোবাইল',
    defaultOwnerName: 'Tanvir Rahman',
    defaultPhone: '01717-445566',
    defaultAddress: 'Shop 312, Multiplan Center, Elephant Road, Dhaka',
    settingsDefaults: { defaultUnit: 'Pcs', allocation: 'FIFO', serial: 'Optional', warranty: true, warrantyMonths: 12, expiry: false, expiryDays: 30 },
    categories: ['All', 'Smartphones', 'TV & Display', 'Networking', 'Audio & Power', 'Computer Parts'],
    products: [
      { id: 'el-p1', name: 'Redmi Note 14 (8/256GB)', nameBn: 'রেডমি নোট ১৪ (৮/২৫৬ জিবি)', sku: 'EL-RN14-256', category: 'Smartphones', brand: 'Xiaomi', unit: 'Pcs', stock: 12, minStock: 3, sellPrice: 23999, purchasePrice: 21400, serialTracking: 'Required', warranty: { enabled: true, duration: 12, durationUnit: 'Months', type: 'Manufacturer', terms: 'Official 12-month brand warranty.' }, active: true },
      { id: 'el-p2', name: 'Walton 32" Smart LED TV', nameBn: 'ওয়ালটন ৩২ ইঞ্চি স্মার্ট টিভি', sku: 'EL-WTV-32', category: 'TV & Display', brand: 'Walton', unit: 'Pcs', stock: 8, minStock: 2, sellPrice: 22500, purchasePrice: 19600, serialTracking: 'Required', warranty: { enabled: true, duration: 24, durationUnit: 'Months', type: 'Manufacturer', terms: '2-year panel replacement warranty.' }, active: true },
      { id: 'el-p3', name: 'TP-Link Archer C6 Router', nameBn: 'টিপি-লিংক আর্চার সি৬ রাউটার', sku: 'EL-TPL-C6', category: 'Networking', brand: 'TP-Link', unit: 'Pcs', stock: 25, minStock: 6, sellPrice: 3150, purchasePrice: 2620, serialTracking: 'Optional', warranty: { enabled: true, duration: 12, durationUnit: 'Months', type: 'Seller', terms: '1-year service warranty.' }, active: true },
      { id: 'el-p4', name: 'Anker 20000mAh Power Bank', nameBn: 'অ্যাংকার ২০০০০ এমএএইচ পাওয়ার ব্যাংক', sku: 'EL-ANK-20K', category: 'Audio & Power', brand: 'Anker', unit: 'Pcs', stock: 19, minStock: 5, sellPrice: 3450, purchasePrice: 2800, serialTracking: 'Optional', warranty: { enabled: true, duration: 6, durationUnit: 'Months', type: 'Replacement', terms: '6-month instant replacement.' }, active: true },
      { id: 'el-p5', name: 'Samsung Galaxy A16 (6/128GB)', nameBn: 'স্যামসাং গ্যালাক্সি এ১৬', sku: 'EL-SGA16-128', category: 'Smartphones', brand: 'Samsung', unit: 'Pcs', stock: 9, minStock: 3, sellPrice: 21500, purchasePrice: 19100, serialTracking: 'Required', warranty: { enabled: true, duration: 12, durationUnit: 'Months', type: 'Manufacturer', terms: 'Official Samsung BD warranty.' }, active: true },
      { id: 'el-p6', name: 'HP 24" IPS Monitor M24f', nameBn: 'এইচপি ২৪ ইঞ্চি আইপিএস মনিটর', sku: 'EL-HPM-24F', category: 'TV & Display', brand: 'HP', unit: 'Pcs', stock: 2, minStock: 4, sellPrice: 17800, purchasePrice: 15600, serialTracking: 'Required', warranty: { enabled: true, duration: 36, durationUnit: 'Months', type: 'Manufacturer', terms: '3-year official warranty.' }, active: true },
      { id: 'el-p7', name: 'Kingston NV2 500GB NVMe SSD', nameBn: 'কিংস্টন ৫০০ জিবি এনভিএমই এসএসডি', sku: 'EL-KNG-500', category: 'Computer Parts', brand: 'Kingston', unit: 'Pcs', stock: 22, minStock: 5, sellPrice: 4450, purchasePrice: 3820, serialTracking: 'Optional', warranty: { enabled: true, duration: 36, durationUnit: 'Months', type: 'Replacement', terms: '3-year replacement warranty.' }, active: true },
      { id: 'el-p8', name: 'Oraimo FreePods 4 TWS', nameBn: 'ওরাইমো ফ্রিপডস ৪ ইয়ারবাড', sku: 'EL-ORA-FP4', category: 'Audio & Power', brand: 'Oraimo', unit: 'Pcs', stock: 31, minStock: 8, sellPrice: 2650, purchasePrice: 2120, serialTracking: 'Optional', warranty: { enabled: true, duration: 12, durationUnit: 'Months', type: 'Replacement', terms: '1-year official warranty.' }, active: true },
      { id: 'el-p9', name: 'Baseus 65W GaN Fast Charger', nameBn: 'বেসাস ৬৫ ওয়াট ফাস্ট চার্জার', sku: 'EL-BAS-65W', category: 'Audio & Power', brand: 'Baseus', unit: 'Pcs', stock: 17, minStock: 5, sellPrice: 2450, purchasePrice: 1940, warranty: { enabled: true, duration: 6, durationUnit: 'Months', type: 'Replacement', terms: '6-month replacement.' }, active: true },
      { id: 'el-p10', name: 'A4Tech Wireless Keyboard Combo', nameBn: 'এ৪টেক ওয়্যারলেস কীবোর্ড মাউস', sku: 'EL-A4T-WL', category: 'Computer Parts', brand: 'A4Tech', unit: 'Pcs', stock: 15, minStock: 4, sellPrice: 1850, purchasePrice: 1480, warranty: { enabled: true, duration: 12, durationUnit: 'Months', type: 'Seller', terms: '1-year warranty.' }, active: true },
      { id: 'el-p11', name: 'Tenda 8-Port Gigabit Switch', nameBn: 'টেন্ডা ৮-পোর্ট গিগাবিট সুইচ', sku: 'EL-TND-8P', category: 'Networking', brand: 'Tenda', unit: 'Pcs', stock: 4, minStock: 6, sellPrice: 1950, purchasePrice: 1560, warranty: { enabled: true, duration: 12, durationUnit: 'Months', type: 'Seller', terms: '1-year warranty.' }, active: true },
      { id: 'el-p12', name: 'Transcend 64GB USB 3.2 Drive', nameBn: 'ট্রান্সসেন্ড ৬৪ জিবি পেনড্রাইভ', sku: 'EL-TRN-64', category: 'Computer Parts', brand: 'Transcend', unit: 'Pcs', stock: 48, minStock: 10, sellPrice: 780, purchasePrice: 610, warranty: { enabled: true, duration: 24, durationUnit: 'Months', type: 'Replacement', terms: '2-year warranty.' }, active: true },
    ],
    parties: [
      { id: 'el-c1', name: 'Star Tech Office Supply', nameBn: 'স্টার টেক অফিস সাপ্লাই', roles: ['Customer'], phone: '01711-559900', area: 'Banani, Dhaka', balance: 45000, lastActivity: 'Today', avatarColor: '#0D7C74', status: 'Active' },
      { id: 'el-c2', name: 'Sajjad Hossain', nameBn: 'সাজ্জাদ হোসেন', roles: ['Customer'], phone: '01915-221144', area: 'Dhanmondi, Dhaka', balance: 12500, lastActivity: 'Yesterday', avatarColor: '#B45309', status: 'Active' },
      { id: 'el-c3', name: 'Cybernet ISP Solutions', nameBn: 'সাইবারনেট আইএসপি', roles: ['Customer'], phone: '01819-667788', area: 'Mohammadpur, Dhaka', balance: 28400, lastActivity: '2 days ago', avatarColor: '#14998F', status: 'Active' },
      { id: 'el-c4', name: 'Bashundhara Mobile Zone', nameBn: 'বসুন্ধরা মোবাইল জোন', roles: ['Customer'], phone: '01712-334455', area: 'Panthapath, Dhaka', balance: 36000, lastActivity: '3 days ago', avatarColor: '#0F766E', status: 'Active' },
      { id: 'el-c5', name: 'DU Hall Computer Club', nameBn: 'কম্পিউটার ক্লাব', roles: ['Customer'], phone: '01671-445566', area: 'Nilkhet, Dhaka', balance: 9200, lastActivity: '4 days ago', avatarColor: '#2563EB', status: 'Active' },
      { id: 'el-s1', name: 'Global Brand Distributors', nameBn: 'গ্লোবাল ব্র্যান্ড ডিস্ট্রিবিউটর', roles: ['Supplier'], phone: '01713-778899', area: 'Agargaon, Dhaka', balance: -185000, lastActivity: 'Yesterday', avatarColor: '#22364F', status: 'Active' },
      { id: 'el-s2', name: 'Smart Technologies BD', nameBn: 'স্মার্ট টেকনোলজিস বিডি', roles: ['Supplier'], phone: '01811-990022', area: 'IDB Bhaban, Dhaka', balance: -94000, lastActivity: '2 days ago', avatarColor: '#3A4D66', status: 'Active' },
      { id: 'el-b1', name: 'Imran Technician', nameBn: 'ইমরান টেকনিশিয়ান', roles: ['Borrower'], phone: '01718-998811', area: 'Elephant Road, Dhaka', balance: 15000, lastActivity: '3 days ago', avatarColor: '#0284C7', status: 'Active' },
      { id: 'el-l1', name: 'Multiplan Trade Finance', nameBn: 'মাল্টিপ্ল্যান ট্রেড পার্টনার', roles: ['Lender'], phone: '01817-554433', area: 'New Elephant Road', balance: -110000, lastActivity: '6 days ago', avatarColor: '#7C3AED', status: 'Active' },
      { id: 'el-v1', name: 'Steadfast Parcel BD', nameBn: 'স্টেডফাস্ট কুরিয়ার', roles: ['Payee'], phone: '01916-223311', area: 'Dhanmondi, Dhaka', balance: 0, lastActivity: 'Yesterday', avatarColor: '#475569', status: 'Active' },
    ],
    expenseSpec: [
      { category: 'Rent', payee: 'Multiplan Plaza', note: 'Shop 312 monthly rent & service charge', amount: 34000, method: 'Bank', day: '05 Dec 2026', iso: '2026-12-05' },
      { category: 'Salary', payee: 'Sales & Tech Support (2)', note: 'Monthly staff salary', amount: 28000, method: 'Bank', day: '15 Dec 2026', iso: '2026-12-15' },
      { category: 'Utilities', payee: 'Multiplan Management', note: 'Shop AC & electricity meter bill', amount: 6400, method: 'bKash', day: '13 Dec 2026', iso: '2026-12-13' },
      { category: 'Transport', payee: 'Steadfast Parcel BD', note: 'Customer delivery & warranty courier', amount: 2850, method: 'bKash', day: '16 Dec 2026', iso: '2026-12-16' },
      { category: 'Marketing', payee: 'Facebook Page Ads', note: 'Redmi & Walton TV winter offer', amount: 5200, method: 'Bank', day: '11 Dec 2026', iso: '2026-12-11' },
      { category: 'Packaging', payee: 'Warranty Sticker & Bags', note: 'Hologram warranty seals & shopping bags', amount: 2100, method: 'Cash', day: '10 Dec 2026', iso: '2026-12-10' },
      { category: 'Tea & Snacks', payee: 'Multiplan Food Court', note: 'Customer & staff refreshments', amount: 1800, method: 'Cash', day: '17 Dec 2026', iso: '2026-12-17' },
      { category: 'Maintenance', payee: 'Glass Showcase Lock', note: 'Display cabinet LED strip & lock', amount: 1500, method: 'Cash', day: '08 Dec 2026', iso: '2026-12-08' },
    ],
    cashBalance: 56500,
    bankBalance: 325000,
  }),

  grocery: buildRunningShopPreset({
    id: 'grocery',
    prefix: 'GR',
    meta: DEMO_SHOP_CATEGORIES[5],
    defaultShopName: 'Dhaka Fresh Super Mart',
    defaultShopNameBn: 'ঢাকা ফ্রেশ সুপার মার্ট',
    defaultOwnerName: 'Mizanur Rahman',
    defaultPhone: '01714-304050',
    defaultAddress: 'House 19, Sector 7, Uttara, Dhaka-1230',
    settingsDefaults: { defaultUnit: 'Kg', allocation: 'FEFO', serial: 'Off', warranty: false, warrantyMonths: 12, expiry: true, expiryDays: 30 },
    categories: ['All', 'Rice & Dal', 'Oil & Spices', 'Daily Essentials', 'Beverages & Snacks', 'Home Care'],
    products: [
      { id: 'gr-p1', name: 'Miniket Rice Premium', nameBn: 'মিনিকেট চাল প্রিমিয়াম', sku: 'GR-RICE-MN', category: 'Rice & Dal', brand: 'Rashid Agro', unit: 'Kg', altUnit: { unit: 'Bag', factor: 50, price: 3650 }, stockViewUnit: 'Bag', stock: 650, minStock: 100, sellPrice: 76, purchasePrice: 68, expiry: { enabled: true, dateRequired: false, warningDays: 30, allocationMethod: 'FEFO' }, active: true },
      { id: 'gr-p2', name: 'Rupchanda Soybean Oil 5L', nameBn: 'রূপচাঁদা সয়াবিন তেল ৫ লিটার', sku: 'GR-OIL-5L', category: 'Oil & Spices', brand: 'Rupchanda', unit: 'Pcs', stock: 46, minStock: 10, sellPrice: 860, purchasePrice: 810, expiry: { enabled: true, dateRequired: true, warningDays: 45, allocationMethod: 'FEFO' }, active: true },
      { id: 'gr-p3', name: 'Deshi Mosur Dal', nameBn: 'দেশি মসুর ডাল', sku: 'GR-DAL-MS', category: 'Rice & Dal', brand: 'Fresh', unit: 'Kg', stock: 140, minStock: 25, sellPrice: 138, purchasePrice: 122, expiry: { enabled: true, dateRequired: false, warningDays: 30, allocationMethod: 'FEFO' }, active: true },
      { id: 'gr-p4', name: 'Fresh Refined Sugar', nameBn: 'ফ্রেশ সাদা চিনি', sku: 'GR-SGR-01', category: 'Daily Essentials', brand: 'Fresh', unit: 'Kg', stock: 185, minStock: 30, sellPrice: 130, purchasePrice: 118, expiry: { enabled: true, dateRequired: false, warningDays: 30, allocationMethod: 'FEFO' }, active: true },
      { id: 'gr-p5', name: 'Teer Atta 2kg Pack', nameBn: 'তীর আটা ২ কেজি প্যাকেট', sku: 'GR-ATA-2K', category: 'Daily Essentials', brand: 'Teer', unit: 'Pcs', stock: 58, minStock: 15, sellPrice: 120, purchasePrice: 104, expiry: { enabled: true, dateRequired: true, warningDays: 30, allocationMethod: 'FEFO' }, active: true },
      { id: 'gr-p6', name: 'ACI Pure Salt 1kg', nameBn: 'এসিআই পিওর লবণ ১ কেজি', sku: 'GR-SLT-1K', category: 'Daily Essentials', brand: 'ACI Pure', unit: 'Pcs', stock: 95, minStock: 20, sellPrice: 42, purchasePrice: 35, expiry: { enabled: true, dateRequired: false, warningDays: 30, allocationMethod: 'FEFO' }, active: true },
      { id: 'gr-p7', name: 'Ispahani Mirzapore Tea 400g', nameBn: 'ইস্পাহানি মির্জাপুর চা ৪০০ গ্রাম', sku: 'GR-TEA-400', category: 'Beverages & Snacks', brand: 'Ispahani', unit: 'Pcs', stock: 34, minStock: 10, sellPrice: 245, purchasePrice: 212, expiry: { enabled: true, dateRequired: true, warningDays: 45, allocationMethod: 'FEFO' }, active: true },
      { id: 'gr-p8', name: 'Marks Full Cream Milk 500g', nameBn: 'মার্কস গুঁড়া দুধ ৫০০ গ্রাম', sku: 'GR-MLK-500', category: 'Beverages & Snacks', brand: 'Abul Khair', unit: 'Pcs', stock: 7, minStock: 10, sellPrice: 430, purchasePrice: 382, expiry: { enabled: true, dateRequired: true, warningDays: 45, allocationMethod: 'FEFO' }, active: true },
      { id: 'gr-p9', name: 'Radhuni Turmeric Powder 200g', nameBn: 'রাঁধুনি হলুদের গুঁড়া ২০০ গ্রাম', sku: 'GR-TUR-200', category: 'Oil & Spices', brand: 'Square', unit: 'Pcs', stock: 44, minStock: 12, sellPrice: 115, purchasePrice: 96, expiry: { enabled: true, dateRequired: true, warningDays: 45, allocationMethod: 'FEFO' }, active: true },
      { id: 'gr-p10', name: 'Surf Excel Matic 1kg', nameBn: 'সার্ফ এক্সেল ১ কেজি', sku: 'GR-SRF-1K', category: 'Home Care', brand: 'Unilever', unit: 'Pcs', stock: 29, minStock: 8, sellPrice: 265, purchasePrice: 230, expiry: { enabled: true, dateRequired: false, warningDays: 30, allocationMethod: 'FEFO' }, active: true },
      { id: 'gr-p11', name: 'Pran Chinigura Rice 1kg', nameBn: 'প্রাণ চিনিগুঁড়া চাল ১ কেজি', sku: 'GR-CHN-1K', category: 'Rice & Dal', brand: 'PRAN', unit: 'Pcs', stock: 6, minStock: 12, sellPrice: 165, purchasePrice: 142, expiry: { enabled: true, dateRequired: true, warningDays: 45, allocationMethod: 'FEFO' }, active: true },
      { id: 'gr-p12', name: 'Vim Dishwash Liquid 500ml', nameBn: 'ভিম লিকুইড ৫০০ মি.লি.', sku: 'GR-VIM-500', category: 'Home Care', brand: 'Unilever', unit: 'Pcs', stock: 38, minStock: 10, sellPrice: 160, purchasePrice: 135, expiry: { enabled: true, dateRequired: false, warningDays: 30, allocationMethod: 'FEFO' }, active: true },
    ],
    parties: [
      { id: 'gr-c1', name: 'Uttara Hostel Mess', nameBn: 'উত্তরা হোস্টেল মেস', roles: ['Customer'], phone: '01719-123123', area: 'Sector 7, Uttara', balance: 21400, lastActivity: 'Today', avatarColor: '#0D7C74', status: 'Active' },
      { id: 'gr-c2', name: 'Ayesha Siddika (Monthly)', nameBn: 'আয়েশা সিদ্দিকা', roles: ['Customer'], phone: '01812-909080', area: 'Sector 4, Uttara', balance: 6850, lastActivity: 'Yesterday', avatarColor: '#B45309', status: 'Active' },
      { id: 'gr-c3', name: 'Dhaka Dine Restaurant', nameBn: 'ঢাকা ডাইন রেস্টুরেন্ট', roles: ['Customer'], phone: '01913-445566', area: 'Sector 3, Uttara', balance: 18900, lastActivity: '2 days ago', avatarColor: '#14998F', status: 'Active' },
      { id: 'gr-c4', name: 'Sector 9 Flat Association', nameBn: 'সেক্টর ৯ ফ্ল্যাট কমিটি', roles: ['Customer'], phone: '01711-667788', area: 'Sector 9, Uttara', balance: 9400, lastActivity: '3 days ago', avatarColor: '#0F766E', status: 'Active' },
      { id: 'gr-c5', name: 'Rashedul Karim Family', nameBn: 'রাশেদুল করিম', roles: ['Customer'], phone: '01678-221100', area: 'Sector 11, Uttara', balance: 4100, lastActivity: '4 days ago', avatarColor: '#2563EB', status: 'Active' },
      { id: 'gr-s1', name: 'Moulvibazar Wholesale Hub', nameBn: 'মৌলভীবাজার পাইকারি আড়ত', roles: ['Supplier'], phone: '01711-330044', area: 'Old Dhaka', balance: -78000, lastActivity: 'Yesterday', avatarColor: '#22364F', status: 'Active' },
      { id: 'gr-s2', name: 'Tongi Consumer Distributors', nameBn: 'টঙ্গী ডিস্ট্রিবিউশন', roles: ['Supplier'], phone: '01816-778899', area: 'Tongi, Gazipur', balance: -42500, lastActivity: '2 days ago', avatarColor: '#3A4D66', status: 'Active' },
      { id: 'gr-b1', name: 'Sohel Delivery Rider', nameBn: 'সোহেল রাইডার', roles: ['Borrower'], phone: '01715-889922', area: 'Abdullahpur, Uttara', balance: 8500, lastActivity: '3 days ago', avatarColor: '#0284C7', status: 'Active' },
      { id: 'gr-l1', name: 'Haji Mofizul Islam', nameBn: 'হাজী মফিজুল ইসলাম', roles: ['Lender'], phone: '01814-223344', area: 'Sector 6, Uttara', balance: -60000, lastActivity: '5 days ago', avatarColor: '#7C3AED', status: 'Active' },
      { id: 'gr-v1', name: 'Uttara Van Delivery', nameBn: 'উত্তরা ভ্যান ডেলিভারি', roles: ['Payee'], phone: '01911-998877', area: 'House Building, Uttara', balance: 0, lastActivity: 'Yesterday', avatarColor: '#475569', status: 'Active' },
    ],
    expenseSpec: [
      { category: 'Rent', payee: 'Sector 7 Plaza', note: 'Super shop monthly rent', amount: 30000, method: 'Bank', day: '05 Dec 2026', iso: '2026-12-05' },
      { category: 'Salary', payee: 'Counter & Floor Staff (3)', note: 'Monthly staff salary', amount: 25500, method: 'Cash', day: '15 Dec 2026', iso: '2026-12-15' },
      { category: 'Utilities', payee: 'DESCO Electricity', note: 'Deep freezer & chiller bill', amount: 9200, method: 'bKash', day: '13 Dec 2026', iso: '2026-12-13' },
      { category: 'Transport', payee: 'Uttara Van Delivery', note: 'Moulvibazar rice & oil transport', amount: 2600, method: 'Cash', day: '16 Dec 2026', iso: '2026-12-16' },
      { category: 'Packaging', payee: 'Grocery Poly & Carry Bags', note: 'Biodegradable shopping bags & thermal rolls', amount: 2950, method: 'Cash', day: '11 Dec 2026', iso: '2026-12-11' },
      { category: 'Tea & Snacks', payee: 'Staff Tiffin', note: 'Daily staff tiffin allowance', amount: 1650, method: 'Cash', day: '17 Dec 2026', iso: '2026-12-17' },
      { category: 'Maintenance', payee: 'Digital Scale Calibration', note: 'Weighing scale & barcode scanner check', amount: 1400, method: 'Cash', day: '09 Dec 2026', iso: '2026-12-09' },
      { category: 'Marketing', payee: 'Sector 7 Leaflet Print', note: 'Weekend grocery discount flyers', amount: 1800, method: 'bKash', day: '07 Dec 2026', iso: '2026-12-07' },
    ],
    cashBalance: 42800,
    bankBalance: 138500,
  }),
};

export function getDemoShopPreset(category?: string | null): DemoShopPreset {
  const id = resolveDemoCategoryId(category);
  return PRESETS[id];
}
