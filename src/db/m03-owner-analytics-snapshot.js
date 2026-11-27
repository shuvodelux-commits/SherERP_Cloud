/**
 * M03 Owner operational Shop D1 snapshot loader for M09 Dashboard, DayBook, and Reports.
 * Reads strictly from the verified Owner Shop D1 without financial writes or side effects.
 */
import { projectDashboardStats } from '../modules/dashboard-contract.js';
import { projectReportsBootstrap } from '../modules/reports-bootstrap-read.js';

const MICRO = 1_000_000;
const PAISA = 100;

function toMoney(paisa) {
  return Number.isSafeInteger(paisa) ? Math.round(paisa) / PAISA : 0;
}

function toQty(micro) {
  return Number.isSafeInteger(micro) ? micro / MICRO : 0;
}

function isoDateFromMs(ms) {
  if (!Number.isSafeInteger(ms) || ms <= 0) return new Date().toISOString().slice(0, 10);
  return new Date(ms).toISOString().slice(0, 10);
}

function isoTimestampFromMs(ms) {
  if (!Number.isSafeInteger(ms) || ms <= 0) return new Date().toISOString();
  return new Date(ms).toISOString();
}

function padId(prefix, seq) {
  return prefix + '-' + String(seq).padStart(6, '0');
}

async function hasTable(db, name) {
  const row = await db.prepare(
    `SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=? LIMIT 1`
  ).bind(name).first();
  return row?.ok === 1;
}

async function safeAll(db, sql) {
  const res = await db.prepare(sql).all();
  if (res?.success !== true || !Array.isArray(res.results)) {
    throw new Error('Analytics snapshot query unavailable');
  }
  return res.results;
}

export async function loadOwnerOperationalSnapshot(db, { settingsOnly = false, today = null } = {}) {
  const todayStr = typeof today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(today)
    ? today
    : new Date().toISOString().slice(0, 10);

  const settingsMap = Object.create(null);
  if (await hasTable(db, 'settings')) {
    const settingRows = await safeAll(db, `SELECT key, value FROM settings LIMIT 200`);
    for (const r of settingRows) {
      if (typeof r.key === 'string') settingsMap[r.key] = r.value ?? '';
    }
  }
  const currencySymbol = typeof settingsMap['Currency Symbol'] === 'string'
    ? settingsMap['Currency Symbol']
    : '৳';
  settingsMap['Currency Symbol'] = currencySymbol;

  if (settingsOnly) {
    return {
      today: todayStr,
      settings: settingsMap,
      reportsBootstrap: projectReportsBootstrap(settingsMap, todayStr),
    };
  }

  const [
    hasProducts,
    hasStock,
    hasLots,
    hasSuppliers,
    hasPurchases,
    hasSales,
    hasFifo,
    hasReturns,
    hasCashSessions,
    hasSupPay,
  ] = await Promise.all([
    hasTable(db, 'products'),
    hasTable(db, 'owner_mvp_product_stock'),
    hasTable(db, 'owner_mvp_stock_lots'),
    hasTable(db, 'owner_supplier_master'),
    hasTable(db, 'owner_mvp_purchase_receipts'),
    hasTable(db, 'owner_mvp_sale_receipts'),
    hasTable(db, 'owner_mvp_sale_fifo_draws'),
    hasTable(db, 'owner_mvp_sale_return_receipts'),
    hasTable(db, 'owner_mvp_cash_sessions'),
    hasTable(db, 'owner_mvp_supplier_cash_payment_receipts'),
  ]);

  const productRows = hasProducts
    ? await safeAll(db, hasStock
      ? `SELECT p.product_id, p.product_name, p.category_name, p.base_unit_name,
                p.purchase_price_text, p.selling_price_text, p.minimum_stock_text, p.status,
                COALESCE(s.quantity_micro, 0) AS qty_micro
         FROM products p
         LEFT JOIN owner_mvp_product_stock s ON s.product_id = p.product_id
         WHERE p.is_deleted = 0
         ORDER BY p.product_id LIMIT 2000`
      : `SELECT p.product_id, p.product_name, p.category_name, p.base_unit_name,
                p.purchase_price_text, p.selling_price_text, p.minimum_stock_text, p.status,
                0 AS qty_micro
         FROM products p WHERE p.is_deleted = 0 ORDER BY p.product_id LIMIT 2000`)
    : [];

  const lotRows = hasLots
    ? await safeAll(db, `SELECT sequence, purchase_sequence, product_id, received_micro, qty_micro, unit_cost_paisa, purchased_on
                         FROM owner_mvp_stock_lots ORDER BY sequence LIMIT 5000`)
    : [];

  const supplierRows = hasSuppliers
    ? await safeAll(db, `SELECT s.supplier_id, p.display_name, s.status, s.current_due_paisa
                         FROM owner_supplier_master s
                         JOIN parties p ON p.party_id = s.party_id
                         ORDER BY s.supplier_id LIMIT 1000`)
    : [];
  const supplierNameById = new Map(supplierRows.map(s => [s.supplier_id, s.display_name || s.supplier_id]));

  const purchaseRows = hasPurchases
    ? await safeAll(db, `SELECT sequence, supplier_id, purchase_date, subtotal_paisa, created_at_ms
                         FROM owner_mvp_purchase_receipts ORDER BY sequence LIMIT 2000`)
    : [];

  const saleRows = hasSales
    ? await safeAll(db, `SELECT sequence, cash_sequence, lot_sequence, product_id, product_name,
                                unit_name, quantity_micro, unit_price_paisa, subtotal_paisa,
                                customer_name, customer_phone, created_at_ms
                         FROM owner_mvp_sale_receipts ORDER BY sequence LIMIT 2000`)
    : [];

  const fifoRows = hasFifo
    ? await safeAll(db, `SELECT sale_sequence, lot_sequence, quantity_micro, unit_cost_paisa, unit_sell_paisa
                         FROM owner_mvp_sale_fifo_draws ORDER BY sale_sequence LIMIT 5000`)
    : [];

  const returnRows = hasReturns
    ? await safeAll(db, `SELECT sequence, sale_sequence, cash_sequence, lot_sequence, product_id,
                                quantity_micro, unit_refund_paisa, total_paisa, return_date, created_at_ms
                         FROM owner_mvp_sale_return_receipts ORDER BY sequence LIMIT 2000`)
    : [];

  const cashSessionRows = hasCashSessions
    ? await safeAll(db, `SELECT sequence, status, opening_paisa, started_at_ms, closed_at_ms
                         FROM owner_mvp_cash_sessions ORDER BY sequence LIMIT 500`)
    : [];

  const supplierPayRows = hasSupPay
    ? await safeAll(db, `SELECT sequence, supplier_id, cash_sequence, paid_paisa, note_text, paid_date, created_at_ms
                         FROM owner_mvp_supplier_cash_payment_receipts ORDER BY sequence LIMIT 2000`)
    : [];

  // Build source-shaped arrays expected by M09 pure projections
  const activeProducts = productRows.map(r => ({
    'Product ID': r.product_id,
    'Product Name': r.product_name || '',
    'Category': r.category_name || '',
    'Unit': r.base_unit_name || '',
    'Purchase Price': Number(r.purchase_price_text) || 0,
    'Selling Price': Number(r.selling_price_text) || 0,
    'Current Stock': toQty(r.qty_micro),
    'Minimum Stock': Number(r.minimum_stock_text) || 0,
    'Status': r.status || 'Active',
  }));

  const stockLots = lotRows.map(r => ({
    'Lot ID': padId('LOT', r.sequence),
    'Product ID': r.product_id,
    'Purchase ID': padId('PUR', r.purchase_sequence),
    'Remaining Quantity': toQty(r.qty_micro),
    'Purchase Price': toMoney(r.unit_cost_paisa),
    'Date': r.purchased_on || todayStr,
    'Is Deleted': false,
  }));

  const activePurchases = purchaseRows.map(r => {
    const total = toMoney(r.subtotal_paisa);
    return {
      'Purchase ID': padId('PUR', r.sequence),
      'Date': r.purchase_date || isoDateFromMs(r.created_at_ms),
      'Timestamp': isoTimestampFromMs(r.created_at_ms),
      'Supplier ID': r.supplier_id,
      'Supplier Name': supplierNameById.get(r.supplier_id) || r.supplier_id,
      'Subtotal': total,
      'Discount': 0,
      'Grand Total': total,
      'Paid Amount': 0,
      'Due Amount': total,
      'Pricing Basis': 'Standard',
      'Is Deleted': false,
    };
  });

  const allSales = saleRows.map(r => {
    const total = toMoney(r.subtotal_paisa);
    return {
      'Invoice ID': padId('INV', r.sequence),
      'Date': isoDateFromMs(r.created_at_ms),
      'Timestamp': isoTimestampFromMs(r.created_at_ms),
      'Customer ID': '',
      'Customer Name': r.customer_name || 'Walk-in',
      'Subtotal': total,
      'Discount': 0,
      'Grand Total': total,
      'Paid Amount': total,
      'Due Amount': 0,
      'Payment Type': 'Cash',
      'Pricing Basis': 'Standard',
      'Is Deleted': false,
    };
  });

  const saleItems = saleRows.map(r => ({
    'Invoice ID': padId('INV', r.sequence),
    'Product ID': r.product_id,
    'Product Name': r.product_name || '',
    'Quantity': toQty(r.quantity_micro),
    'Unit Price': toMoney(r.unit_price_paisa),
    'Line Total': toMoney(r.subtotal_paisa),
    'Is Deleted': false,
  }));

  const lotConsumptions = fifoRows.map(r => {
    const qty = toQty(r.quantity_micro);
    const unitCost = toMoney(r.unit_cost_paisa);
    return {
      'Invoice ID': padId('INV', r.sale_sequence),
      'Lot ID': padId('LOT', r.lot_sequence),
      'Quantity': qty,
      'Unit Cost': unitCost,
      'Total Cost': Math.round(qty * unitCost * 100) / 100,
      'Is Deleted': false,
    };
  });

  const salesReturnItems = returnRows.map(r => {
    const total = toMoney(r.total_paisa);
    return {
      'Return ID': padId('RET', r.sequence),
      'Invoice ID': padId('INV', r.sale_sequence),
      'Product ID': r.product_id,
      'Date': r.return_date || isoDateFromMs(r.created_at_ms),
      'Timestamp': isoTimestampFromMs(r.created_at_ms),
      'Return Quantity': toQty(r.quantity_micro),
      'Line Total': total,
      'Amount': total,
      'Status': 'Active',
      'Is Deleted': false,
    };
  });

  const cashRows = [];
  for (const s of cashSessionRows) {
    if (s.opening_paisa > 0) {
      cashRows.push({
        'Entry ID': 'CSH-OPEN-' + s.sequence,
        'Date': isoDateFromMs(s.started_at_ms),
        'Timestamp': isoTimestampFromMs(s.started_at_ms),
        'Type': 'Opening Cash',
        'Debit': 0,
        'Credit': toMoney(s.opening_paisa),
        'Is Deleted': false,
      });
    }
  }
  for (const r of saleRows) {
    cashRows.push({
      'Entry ID': 'CSH-SALE-' + r.sequence,
      'Date': isoDateFromMs(r.created_at_ms),
      'Timestamp': isoTimestampFromMs(r.created_at_ms),
      'Type': 'Sale',
      'Debit': 0,
      'Credit': toMoney(r.subtotal_paisa),
      'Is Deleted': false,
    });
  }
  for (const r of returnRows) {
    cashRows.push({
      'Entry ID': 'CSH-RET-' + r.sequence,
      'Date': r.return_date || isoDateFromMs(r.created_at_ms),
      'Timestamp': isoTimestampFromMs(r.created_at_ms),
      'Type': 'Sales Return',
      'Debit': toMoney(r.total_paisa),
      'Credit': 0,
      'Is Deleted': false,
    });
  }
  for (const r of supplierPayRows) {
    cashRows.push({
      'Entry ID': 'CSH-SPY-' + r.sequence,
      'Date': r.paid_date || isoDateFromMs(r.created_at_ms),
      'Timestamp': isoTimestampFromMs(r.created_at_ms),
      'Type': 'Supplier Payment',
      'Debit': toMoney(r.paid_paisa),
      'Credit': 0,
      'Is Deleted': false,
    });
  }

  const supplierLedgerRows = supplierPayRows.map(r => ({
    'Entry ID': padId('SPY', r.sequence),
    'Date': r.paid_date || isoDateFromMs(r.created_at_ms),
    'Timestamp': isoTimestampFromMs(r.created_at_ms),
    'Supplier ID': r.supplier_id,
    'Supplier Name': supplierNameById.get(r.supplier_id) || r.supplier_id,
    'Type': 'Payment',
    'Debit': 0,
    'Credit': toMoney(r.paid_paisa),
    'Is Deleted': false,
  }));

  const cashBalance = Math.round(
    cashRows.reduce((acc, r) => acc + (r.Credit - r.Debit), 0) * 100
  ) / 100;

  const suppliersForDashboard = supplierRows.map(r => ({
    'Supplier ID': r.supplier_id,
    'Supplier Name': r.display_name || '',
    'Current Due': toMoney(r.current_due_paisa),
    'Status': r.status || 'Active',
  }));

  const financeSummary = {
    outstandingLoan: 0,
    borrowerReceivable: 0,
    ownerCapital: 0,
  };

  const dashboardStats = projectDashboardStats({
    currencySymbol,
    cashBalance,
    financeSummary,
    sales: allSales,
    salesReturnItems,
    customerLedger: [],
    customerLedgerRows: [],
    expenses: [],
    purchases: activePurchases,
    customers: [],
    suppliers: suppliersForDashboard,
    products: activeProducts,
    stockLots,
  }, todayStr);

  return {
    today: todayStr,
    settings: settingsMap,
    reportsBootstrap: projectReportsBootstrap(settingsMap, todayStr),
    dashboardStats,
    // Exact 12-group DayBook snapshot (projectDayBookCompleteSnapshot rejects extra keys)
    daybookSnapshot: {
      sales: allSales,
      salesReturns: salesReturnItems,
      purchases: activePurchases,
      purchaseReturns: [],
      customerLedgerRows: [],
      supplierLedgerRows,
      expenses: [],
      financeTransactions: [],
      bankTransfers: [],
      bankEntries: [],
      stockMovements: [],
      cashBookRows: cashRows,
    },
    // Report snapshot fields
    allSales,
    salesReturnItems,
    saleReturnItems: salesReturnItems,
    saleItems,
    saleBundleComponents: [],
    lotConsumptions,
    vendorSourcing: [],
    expenses: [],
    settlementsByInvoice: {},
    activePurchases,
    purchaseReturnItems: [],
    settlementsByPurchase: {},
    activeProducts,
    stockLots,
    bankAccounts: [],
    bankRows: [],
    cashRows,
    activeCashRows: cashRows,
    financeSummary,
    settlementDiscount: {
      customerDiscountGiven: 0,
      supplierDiscountReceived: 0,
      netProfitImpact: 0,
    },
  };
}
