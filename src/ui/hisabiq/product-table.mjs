/**
 * HisabIQ Owner Products 4-Tab Workspace & Table Controller.
 * Source parity: hisabiq_ui/src/pages/Products.tsx, ProductSettings.tsx,
 * ColumnVisibilityEditor.tsx, src/utils/units.ts & src/data/productUnits.ts.
 * Self-contained ES module (inlined into owner-erp.html with zero external imports).
 */
export const COLUMN_DEFINITIONS = Object.freeze([
  { id: 'index', label: '#' },
  { id: 'product', label: 'Product' },
  { id: 'category', label: 'Category' },
  { id: 'stock', label: 'Stock' },
  { id: 'stockValue', label: 'Stock value' },
  { id: 'unit', label: 'Unit' },
  { id: 'purchase', label: 'Purchase' },
  { id: 'selling', label: 'Selling' },
  { id: 'status', label: 'Status' },
]);
export const LOCKED_COLUMNS = Object.freeze(['product', 'stock', 'selling']);
const STORAGE_KEY = 'hisabiq-products-visible-columns';

const BUILTIN_UNITS = Object.freeze([
  { name: 'Piece', nameBn: 'পিস', shortName: 'pcs', aliases: ['Pcs', 'Pieces', 'pc'] },
  { name: 'Box', nameBn: 'বক্স', shortName: 'Box', aliases: ['Boxes', 'Bx'] },
  { name: 'Carton', nameBn: 'কার্টন', shortName: 'CT', aliases: ['Cartons', 'Ctn'] },
  { name: 'Dozen', nameBn: 'ডজন', shortName: 'Dz', aliases: ['Doz'] },
  { name: 'Kilogram', nameBn: 'কেজি', shortName: 'Kg', aliases: ['KG', 'Kilo'] },
  { name: 'Feet', nameBn: 'ফুট', shortName: 'Ft', aliases: ['Foot'] },
  { name: 'Bag', nameBn: 'বস্তা', shortName: 'Bag', aliases: ['Bags'] },
  { name: 'Coil', nameBn: 'কয়েল', shortName: 'Coil', aliases: [] },
  { name: 'Pair', nameBn: 'জোড়া', shortName: 'Pair', aliases: ['Pairs'] },
  { name: 'Litre', nameBn: 'লিটার', shortName: 'L', aliases: ['Liter', 'Ltr'] },
  { name: 'Meter', nameBn: 'মিটার', shortName: 'm', aliases: ['Metre', 'Mtr'] },
  { name: 'Gauge', nameBn: 'গেজ', shortName: 'Gg', aliases: [] },
  { name: 'Gira', nameBn: 'গিরা', shortName: 'Gira', aliases: [] },
  { name: 'Set', nameBn: 'সেট', shortName: 'Set', aliases: ['Sets'] },
  { name: 'Packet', nameBn: 'প্যাকেট', shortName: 'Pkt', aliases: ['Pack'] },
]);

export function readColumnVisibility(raw) {
  let persisted = {};
  try {
    const data = JSON.parse(raw || '{}');
    if (data && typeof data === 'object' && !Array.isArray(data)) persisted = data;
  } catch {}
  const result = {};
  for (const col of COLUMN_DEFINITIONS) {
    result[col.id] = LOCKED_COLUMNS.includes(col.id) || persisted[col.id] !== false;
  }
  return result;
}

export function productStockGroup(product) {
  if (product.Status && product.Status !== 'Active') return 'inactive';
  const isBundle = product['Product Type'] === 'Bundle';
  const raw = isBundle ? product['Available Sets'] : product['Current Stock'];
  if (raw == null || raw === '') return 'unknown';
  const qty = Number(raw);
  if (!Number.isFinite(qty)) return 'unknown';
  if (qty <= 0) return 'out';
  const min = product['Minimum Stock'];
  return !isBundle && min != null && min !== '' && Number.isFinite(Number(min)) && qty <= Number(min) ? 'low' : 'in';
}

export function filterProductsByStock(products, stockFilter) {
  return stockFilter === 'all' ? products : products.filter(p => productStockGroup(p) === stockFilter);
}

function resolveUnitSymbol(unitName, unitMetaMap = null, fallbackShort = '') {
  const raw = String(unitName || '').trim();
  if (!raw) return '';
  const key = raw.toLowerCase();
  if (unitMetaMap instanceof Map) {
    const found = unitMetaMap.get(key);
    if (found?.shortName) return found.shortName;
  }
  if (fallbackShort) return fallbackShort;
  const builtin = BUILTIN_UNITS.find(u =>
    u.name.toLowerCase() === key ||
    u.shortName.toLowerCase() === key ||
    u.aliases.some(a => a.toLowerCase() === key)
  );
  return builtin ? builtin.shortName : raw;
}

function formatQtyNum(n) {
  const clean = Math.abs(n - Math.round(n)) < 1e-9 ? Math.round(n) : Number(n.toFixed(4));
  return clean.toLocaleString('en-IN');
}

function formatMoneyTaka(value) {
  if (value === null || value === undefined || value === '') return '—';
  const num = Number(value);
  if (!Number.isFinite(num)) return String(value);
  const rawText = String(value).trim();
  const hasExplicitDecimals = /\.\d{2}$/.test(rawText) || Math.abs(num - Math.round(num)) > 1e-9;
  return '৳' + num.toLocaleString('en-IN', {
    minimumFractionDigits: hasExplicitDecimals ? 2 : 0,
    maximumFractionDigits: 2,
  });
}

export function formatCompoundStockDisplay(product, overrideQty = undefined, unitMetaMap = null) {
  const qty = Number(overrideQty !== undefined ? overrideQty : product?.['Current Stock']);
  if (!Number.isFinite(qty)) return '—';
  const baseUnit = String(product?.Unit || 'pcs').trim() || 'pcs';
  const baseShort = resolveUnitSymbol(baseUnit, unitMetaMap, String(product?.['Unit Short Name'] || '').trim());
  const cfg = product?.['Unit Config'];
  const convs = Array.isArray(cfg?.conversions) ? cfg.conversions : [];

  const sign = qty < 0 ? '-' : '';
  const abs = Math.abs(qty);
  if (!convs.length) {
    return `${sign}${formatQtyNum(abs)} ${baseShort}`;
  }

  const tiers = [
    ...convs
      .filter(c => Number.isFinite(Number(c.factorToBase)) && Number(c.factorToBase) > 1)
      .map(c => ({ name: c.unitName, factor: Number(c.factorToBase) }))
      .sort((a, b) => b.factor - a.factor),
    { name: baseUnit, factor: 1 },
  ];

  const viewKey = String(cfg?.stockViewUnit || '').trim().toLowerCase();
  let startIdx = 0;
  if (viewKey) {
    const idx = tiers.findIndex(t => t.name.toLowerCase() === viewKey);
    if (idx >= 0) startIdx = idx;
  }

  let remainder = abs;
  const parts = [];
  for (const tier of tiers.slice(startIdx)) {
    const sym = tier.factor === 1 ? baseShort : resolveUnitSymbol(tier.name, unitMetaMap);
    if (tier.factor === 1) {
      const cleanRem = Math.abs(remainder - Math.round(remainder)) < 1e-9 ? Math.round(remainder) : Number(remainder.toFixed(4));
      if (cleanRem > 0 || parts.length === 0) parts.push(`${formatQtyNum(cleanRem)} ${sym}`);
      remainder = 0;
    } else {
      const whole = Math.floor((remainder + 1e-9) / tier.factor);
      if (whole > 0) {
        parts.push(`${formatQtyNum(whole)} ${sym}`);
        remainder = Number((remainder - whole * tier.factor).toPrecision(12));
        if (remainder < 0 && Math.abs(remainder) < 1e-9) remainder = 0;
      }
    }
  }
  return sign + (parts.join(' ') || `0 ${baseShort}`);
}

export function formatUnitSummary(product, unitMetaMap = null) {
  const baseUnit = String(product?.Unit || '—').trim() || '—';
  const baseShort = resolveUnitSymbol(baseUnit, unitMetaMap, String(product?.['Unit Short Name'] || '').trim());
  const cfg = product?.['Unit Config'];
  const convs = Array.isArray(cfg?.conversions) ? cfg.conversions : [];
  if (!convs.length) {
    return {
      primary: baseUnit,
      shortName: String(product?.['Unit Short Name'] || '').trim(),
      nameBn: String(product?.['Unit Name BN'] || '').trim(),
      conversionText: '',
      stockViewUnit: '',
    };
  }
  const primaryPack = convs[0];
  const eqs = convs.map(c => {
    const relSym = c.relationUnitName?.toLowerCase() === baseUnit.toLowerCase()
      ? baseShort
      : resolveUnitSymbol(c.relationUnitName, unitMetaMap);
    const uSym = resolveUnitSymbol(c.unitName, unitMetaMap);
    return `1 ${uSym} = ${c.relationQty} ${relSym}`;
  });
  return {
    primary: `${primaryPack.unitName} / ${baseUnit}`,
    shortName: baseShort,
    nameBn: String(product?.['Unit Name BN'] || '').trim(),
    conversionText: eqs.join(' · '),
    stockViewUnit: cfg?.stockViewUnit || primaryPack.unitName,
  };
}

export function computeProductsSummary(products = []) {
  const list = Array.isArray(products) ? products : [];
  let active = 0;
  let lowStock = 0;
  let outOfStock = 0;
  let stockValue = 0;
  for (const p of list) {
    const status = p.Status || 'Active';
    if (status === 'Active') active++;
    const group = productStockGroup(p);
    if (group === 'low') lowStock++;
    else if (group === 'out') outOfStock++;
    const qty = Number(p['Current Stock']);
    const buy = Number(p['Purchase Price']);
    const explicitVal = p['Stock Value'];
    if (explicitVal != null && explicitVal !== '' && Number.isFinite(Number(explicitVal))) {
      stockValue += Number(explicitVal);
    } else if (Number.isFinite(qty) && qty > 0 && Number.isFinite(buy) && buy > 0) {
      stockValue += qty * buy;
    }
  }
  return {
    total: list.length,
    active,
    lowStock,
    outOfStock,
    stockValue: Number(stockValue.toFixed(2)),
  };
}

function csvCell(val) {
  const s = String(val ?? '');
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function buildProductsCsv(products = [], unitMetaMap = null) {
  const header = [
    'Product ID', 'Name', 'Bangla name', 'Barcode', 'Category', 'Category Bangla',
    'Brand', 'Base unit', 'Unit short name', 'Stock (display)', 'Stock (base)',
    'Minimum stock', 'Purchase price', 'Selling price', 'Status',
  ];
  const lines = [header.map(csvCell).join(',')];
  for (const p of (products || [])) {
    const stockDisplay = p['Stock Display'] || formatCompoundStockDisplay(p, undefined, unitMetaMap);
    lines.push([
      p['Product ID'] || '',
      p['Product Name'] || '',
      p['Product Name BN'] || '',
      p.Barcode || '',
      p.Category || '',
      p['Category Name BN'] || '',
      p.Brand || '',
      p.Unit || '',
      p['Unit Short Name'] || '',
      stockDisplay,
      p['Current Stock'] ?? '',
      p['Minimum Stock'] ?? '',
      p['Purchase Price'] ?? '',
      p['Selling Price'] ?? '',
      p.Status || 'Active',
    ].map(csvCell).join(','));
  }
  return lines.join('\r\n');
}

function buildUnitMetaMapFromState() {
  const map = new Map();
  const list = window.prodState?.allUnits || window.prodState?.units || [];
  for (const u of list) {
    if (!u?.name) continue;
    map.set(String(u.name).trim().toLowerCase(), {
      name: u.name,
      nameBn: u.nameBn || '',
      shortName: u.shortName || '',
    });
  }
  return map;
}

function esc(val) {
  return String(val ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

function toastMsg(msg, kind = 'success') {
  if (typeof window.showToast === 'function') window.showToast(msg, kind);
}

function mountProductsTable() {
  const page = document.getElementById('page-products');
  const table = document.getElementById('prodTable');
  const originalToolbar = page?.querySelector(':scope > .toolbar');
  const card = page?.querySelector(':scope > .card');
  if (!page || !table || !originalToolbar || !card || page.dataset.hptMounted) return;
  page.dataset.hptMounted = 'true';
  page.classList.add('hpt-page');
  table.classList.add('hpt-table');
  card.classList.add('hpt-table-card');

  const isLiveMaster = () => window.__ownerProductsMasterEnabled === true;

  const state = {
    view: 'list',
    settingsTab: 'categories',
    stockFilter: 'all',
    columns: readColumnVisibility(safelyGetStorage()),
    lotsProductFilter: '',
    lotsData: null,
    lotsLoading: false,
    historyProductFilter: '',
    historyTypeFilter: 'All',
    historyData: null,
    historyLoading: false,
  };

  // 1. Page Header (hisabiq_ui PageHeader parity)
  const header = document.createElement('header');
  header.id = 'hpt-header';
  header.className = 'hpt-header';
  header.innerHTML = `
    <div class="hpt-header-copy">
      <h1>Products <span class="hpt-title-bn">পণ্য তালিকা</span></h1>
      <p id="hpt-header-desc">Stock, units and prices for everything you sell.</p>
    </div>
    <div class="hpt-header-actions" id="hpt-header-actions">
      <button type="button" id="hpt-export-btn" class="hpt-btn hpt-btn-outline">Export CSV</button>
    </div>
  `;

  // 2. 4-Tab Bar (Product list / Stock lots / Stock history / Product settings)
  const tabsBar = document.createElement('div');
  tabsBar.id = 'hpt-tabs';
  tabsBar.className = 'hpt-tabs';
  tabsBar.setAttribute('role', 'tablist');
  tabsBar.setAttribute('aria-label', 'Products workspace views');
  const tabDefs = [
    ['list', 'Product list', 'পণ্য তালিকা'],
    ['lots', 'Stock lots', 'স্টক লট'],
    ['history', 'Stock history', 'স্টক হিস্ট্রি'],
    ['settings', 'Product settings', 'পণ্য সেটিংস'],
  ];
  for (const [id, label, bn] of tabDefs) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'hpt-tab';
    btn.dataset.view = id;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(id === 'list'));
    btn.tabIndex = id === 'list' ? 0 : -1;
    btn.innerHTML = `<span>${label}</span> <span class="hpt-tab-bn">· ${bn}</span>`;
    btn.addEventListener('click', () => switchView(id));
    btn.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      const all = [...tabsBar.querySelectorAll('[role="tab"]')];
      const cur = all.indexOf(btn);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? all.length - 1
        : (cur + (event.key === 'ArrowRight' ? 1 : -1) + all.length) % all.length;
      event.preventDefault();
      all[next]?.focus();
      switchView(all[next].dataset.view);
    });
    tabsBar.appendChild(btn);
  }

  // 3. 4 KPI Summary Cards
  const summaryBar = document.createElement('section');
  summaryBar.id = 'hpt-summary';
  summaryBar.className = 'hpt-summary';
  summaryBar.setAttribute('aria-label', 'Product inventory summary');
  summaryBar.innerHTML = `
    <div class="hpt-kpi"><span class="hpt-kpi-label">Products <span class="hpt-kpi-bn">মোট পণ্য</span></span><strong class="hpt-kpi-value" id="hpt-kpi-total">0</strong><span class="hpt-kpi-sub" id="hpt-kpi-active">0 active</span></div>
    <div class="hpt-kpi"><span class="hpt-kpi-label">Stock value <span class="hpt-kpi-bn">মজুদ মূল্য</span></span><strong class="hpt-kpi-value" id="hpt-kpi-value">৳0</strong><span class="hpt-kpi-sub">At purchase price</span></div>
    <div class="hpt-kpi"><span class="hpt-kpi-label">Low stock <span class="hpt-kpi-bn">কম মজুদ</span></span><strong class="hpt-kpi-value hpt-tone-warning" id="hpt-kpi-low">0</strong><span class="hpt-kpi-sub">Below minimum</span></div>
    <div class="hpt-kpi"><span class="hpt-kpi-label">Out of stock <span class="hpt-kpi-bn">স্টক শেষ</span></span><strong class="hpt-kpi-value hpt-tone-danger" id="hpt-kpi-out">0</strong><span class="hpt-kpi-sub">Needs reorder</span></div>
  `;

  // Insert header, tabs, and KPI summary above originalToolbar & card
  page.insertBefore(header, page.firstChild);
  header.insertAdjacentElement('afterend', tabsBar);
  tabsBar.insertAdjacentElement('afterend', summaryBar);

  // 4. Filter Toolbar inside Table Card
  const filters = document.createElement('div');
  filters.className = 'hpt-filters';
  filters.id = 'hpt-filters';
  const search = document.createElement('div');
  search.className = 'hpt-search';
  const sourceSearch = originalToolbar.querySelector('.prod-search-box');
  if (sourceSearch) {
    search.appendChild(sourceSearch);
    sourceSearch.classList.add('hpt-search-input-wrap');
  }
  const prodSearchInput = document.getElementById('prodSearch');
  if (prodSearchInput) prodSearchInput.placeholder = 'Search name, বাংলা, SKU…';

  const categories = document.createElement('div');
  categories.id = 'hpt-category-chips';
  categories.className = 'hpt-categories';
  categories.setAttribute('aria-label', 'Product categories');
  const stock = document.createElement('div');
  stock.className = 'hpt-stock';
  stock.id = 'hpt-stock-filter';
  stock.setAttribute('role', 'radiogroup');
  stock.setAttribute('aria-label', 'Stock filter');
  const group = document.createElement('div');
  group.className = 'hpt-filter-actions';
  const picker = document.createElement('div');
  picker.className = 'hpt-column-picker';
  picker.innerHTML = '<button type="button" id="hpt-column-button" class="hpt-column-button" aria-expanded="false" aria-haspopup="menu" aria-controls="hpt-columns-menu">Columns <span class="hpt-chevron" aria-hidden="true"></span></button><div id="hpt-columns-menu" role="menu" aria-label="Choose product table columns" hidden></div>';
  const brand = document.createElement('label');
  brand.className = 'hpt-brand';
  brand.textContent = 'Brand';
  const brandSelect = document.getElementById('prodBrandFilter');
  if (brandSelect) brand.appendChild(brandSelect);
  const nativeCategory = document.getElementById('prodCategoryFilter');
  if (nativeCategory) {
    nativeCategory.classList.add('hpt-native-category');
    nativeCategory.tabIndex = -1;
    nativeCategory.setAttribute('aria-hidden', 'true');
    categories.appendChild(nativeCategory);
  }
  filters.append(search, categories, group);
  group.append(stock, brand, picker);
  card.insertBefore(filters, card.firstChild);
  originalToolbar.classList.add('hpt-original-actions');

  const tableFooter = document.createElement('div');
  tableFooter.id = 'hpt-table-footer';
  tableFooter.className = 'hpt-table-footer';
  tableFooter.innerHTML = '<span id="hpt-footer-count">Showing 0 / 0 products</span><span>Prices include VAT where applicable</span>';
  card.appendChild(tableFooter);

  // 5. Secondary Tab Panels (Stock Lots, Stock History, Product Settings)
  const lotsPanel = document.createElement('section');
  lotsPanel.id = 'hpt-panel-lots';
  lotsPanel.className = 'hpt-subpanel';
  lotsPanel.hidden = true;

  const historyPanel = document.createElement('section');
  historyPanel.id = 'hpt-panel-history';
  historyPanel.className = 'hpt-subpanel';
  historyPanel.hidden = true;

  const settingsPanel = document.createElement('section');
  settingsPanel.id = 'hpt-panel-settings';
  settingsPanel.className = 'hpt-subpanel';
  settingsPanel.hidden = true;

  card.insertAdjacentElement('afterend', lotsPanel);
  lotsPanel.insertAdjacentElement('afterend', historyPanel);
  historyPanel.insertAdjacentElement('afterend', settingsPanel);

  // 6. Floating Row Action Menu + Modals (mounted on document.body with scoped HisabIQ tokens)
  const rowMenu = document.createElement('div');
  rowMenu.id = 'hpt-row-menu';
  rowMenu.className = 'hpt-row-menu';
  rowMenu.dataset.hisabiqDesignSystem = '';
  rowMenu.setAttribute('role', 'menu');
  rowMenu.hidden = true;
  document.body.appendChild(rowMenu);

  const modalHost = document.createElement('div');
  modalHost.id = 'hpt-modal-host';
  modalHost.className = 'hpt-modal-overlay';
  modalHost.dataset.hisabiqDesignSystem = '';
  modalHost.setAttribute('role', 'dialog');
  modalHost.setAttribute('aria-modal', 'true');
  modalHost.hidden = true;
  document.body.appendChild(modalHost);

  let activeRowMenuTrigger = null;
  function closeRowMenu(restoreFocus = false) {
    if (rowMenu.hidden) return;
    rowMenu.hidden = true;
    if (activeRowMenuTrigger) {
      activeRowMenuTrigger.setAttribute('aria-expanded', 'false');
      if (restoreFocus) activeRowMenuTrigger.focus();
      activeRowMenuTrigger = null;
    }
  }
  function closeHptModal() {
    modalHost.hidden = true;
    modalHost.replaceChildren();
  }
  modalHost.addEventListener('click', event => {
    if (event.target === modalHost) closeHptModal();
  });

  // Export CSV Handler
  header.querySelector('#hpt-export-btn')?.addEventListener('click', () => {
    const rows = sourceRows().filter(p => state.stockFilter === 'all' || productStockGroup(p) === state.stockFilter);
    const csv = buildProductsCsv(rows, buildUnitMetaMapFromState());
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'hisabiq-products.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toastMsg(`Exported ${rows.length} products`, 'success');
  });

  // Column Visibility Picker
  const columnButton = picker.querySelector('#hpt-column-button');
  const menu = picker.querySelector('#hpt-columns-menu');
  let open = false;
  const setOpen = (value, restoreFocus = false) => {
    open = value;
    menu.hidden = !value;
    columnButton.setAttribute('aria-expanded', String(value));
    picker.classList.toggle('hpt-open', value);
    if (restoreFocus) columnButton.focus();
  };
  columnButton.addEventListener('click', () => setOpen(!open));
  menu.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); setOpen(false, true); return; }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = [...menu.querySelectorAll('button:not(:disabled)')];
    const current = items.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    event.preventDefault();
    items[next]?.focus();
  });
  document.addEventListener('pointerdown', event => {
    if (open && !picker.contains(event.target)) setOpen(false);
    if (!rowMenu.hidden && !rowMenu.contains(event.target) && !event.target.closest?.('.hpt-row-menu-btn')) {
      closeRowMenu(false);
    }
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      if (open) setOpen(false, true);
      if (!rowMenu.hidden) closeRowMenu(true);
      if (!modalHost.hidden) closeHptModal();
    }
  });

  for (const { id, label } of COLUMN_DEFINITIONS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('role', 'menuitemcheckbox');
    button.dataset.column = id;
    button.disabled = LOCKED_COLUMNS.includes(id);
    button.className = 'hpt-column-choice';
    const name = document.createElement('span');
    name.textContent = label;
    const check = document.createElement('span');
    check.className = 'hpt-column-check';
    check.setAttribute('aria-hidden', 'true');
    button.append(name, check);
    menu.appendChild(button);
    button.addEventListener('click', () => {
      if (button.disabled) return;
      state.columns[id] = !state.columns[id];
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state.columns)); } catch {}
      applyColumns();
    });
  }

  const stockKinds = [['all', 'All stock'], ['low', 'Low'], ['out', 'Out']];
  for (const [kind] of stockKinds) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.stock = kind;
    button.className = 'hpt-stock-pill';
    button.setAttribute('role', 'radio');
    button.addEventListener('click', () => { state.stockFilter = kind; refresh(); });
    button.addEventListener('keydown', event => {
      if (!['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
      const values = stockKinds.map(x => x[0]), i = values.indexOf(kind);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? 2
        : (i + (['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : -1) + 3) % 3;
      event.preventDefault();
      stock.querySelector(`[data-stock="${values[next]}"]`)?.click();
      stock.querySelector(`[data-stock="${values[next]}"]`)?.focus();
    });
    stock.appendChild(button);
  }

  categories.addEventListener('click', event => {
    const button = event.target.closest('button[data-category]');
    if (!button || !nativeCategory) return;
    nativeCategory.value = button.dataset.category;
    nativeCategory.dispatchEvent(new Event('change', { bubbles: true }));
  });

  function switchView(nextView) {
    state.view = ['list', 'lots', 'history', 'settings'].includes(nextView) ? nextView : 'list';
    const descs = {
      list: 'Stock, units and prices for everything you sell.',
      lots: 'See where current stock came from and what remains in each lot.',
      history: 'Audit purchases, sales, returns and manual stock adjustments.',
      settings: 'Categories, units, Bangla names and unit short names across products.',
    };
    const descEl = document.getElementById('hpt-header-desc');
    if (descEl) descEl.textContent = descs[state.view];
    for (const tab of tabsBar.querySelectorAll('[role="tab"]')) {
      const selected = tab.dataset.view === state.view;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      tab.classList.toggle('hpt-tab-active', selected);
    }
    const isList = state.view === 'list';
    summaryBar.hidden = !isList;
    card.hidden = !isList;
    originalToolbar.classList.toggle('hpt-view-hidden', !isList);
    header.querySelector('#hpt-export-btn').hidden = !isList;
    lotsPanel.hidden = state.view !== 'lots';
    historyPanel.hidden = state.view !== 'history';
    settingsPanel.hidden = state.view !== 'settings';
    if (state.view === 'lots') loadAndRenderLots();
    else if (state.view === 'history') loadAndRenderHistory();
    else if (state.view === 'settings') renderSettingsPanel();
  }

  function fillCategories() {
    if (!nativeCategory) return;
    const previous = document.activeElement?.dataset?.category;
    categories.querySelectorAll('button[data-category]').forEach(button => button.remove());
    for (const option of nativeCategory.options) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'hpt-category';
      button.dataset.category = option.value;
      button.textContent = option.value || 'All';
      const selected = nativeCategory.value === option.value;
      button.setAttribute('aria-pressed', String(selected));
      if (selected) button.classList.add('hpt-category-active');
      categories.appendChild(button);
      if (option.value === previous) button.focus({ preventScroll: true });
    }
  }

  function ensureHeaders() {
    const head = table.tHead?.rows[0];
    if (!head) return;
    if (head.dataset.hptReady) return;
    if (head.cells.length !== 8) throw new Error('Original Product Table column contract changed');
    const [product, category, purchase, selling, stockQty, stockValue, status, actions] = [...head.cells];
    const index = document.createElement('th'); index.scope = 'col'; index.textContent = '#';
    const unit = document.createElement('th'); unit.scope = 'col'; unit.textContent = 'Unit';
    const ordered = [index, product, category, stockQty, stockValue, unit, purchase, selling, status, actions];
    head.replaceChildren(...ordered);
    head.dataset.hptReady = 'true';
    COLUMN_DEFINITIONS.forEach((col, i) => ordered[i].dataset.hptColumn = col.id);
    actions.classList.add('hpt-actions-heading');
    table.setAttribute('aria-label', 'Product list');
  }

  function sourceRows() {
    const data = window.prodState?.products || [];
    const cat = nativeCategory?.value || '';
    const brandValue = brandSelect?.value || '';
    const searchValue = document.getElementById('prodSearch')?.value || '';
    const selected = data.filter(p => (!cat || p.Category === cat) && (!brandValue || p.Brand === brandValue));
    const q = searchValue.trim().toLowerCase();
    if (q) {
      const baseMatches = typeof window.smartSearchProducts_ === 'function'
        ? window.smartSearchProducts_(selected, searchValue)
        : [];
      const seen = new Set(baseMatches.map(p => p['Product ID']));
      const extra = selected.filter(p => {
        if (seen.has(p['Product ID'])) return false;
        return [p['Product Name'], p['Product Name BN'], p['Category Name BN'], p.Barcode, p.Brand]
          .some(v => String(v || '').toLowerCase().includes(q));
      });
      const combined = baseMatches.concat(extra);
      return typeof window.prodSortRows_ === 'function' ? window.prodSortRows_(combined) : combined;
    }
    return typeof window.prodSortRows_ === 'function' ? window.prodSortRows_(selected) : selected;
  }

  function addProductMeta(cell, product) {
    const name = cell.querySelector('.prod-item-name');
    if (!name) return;
    const wrap = document.createElement('div'); wrap.className = 'hpt-product-layout';
    const thumbnail = document.createElement('span'); thumbnail.className = 'hpt-product-thumbnail';
    thumbnail.setAttribute('aria-hidden', 'true');
    thumbnail.textContent = String(product?.['Product Name'] || '?').trim().slice(0, 1).toUpperCase();
    const identity = document.createElement('div'); identity.className = 'hpt-product-identity';
    identity.appendChild(name);
    const metadata = [product?.['Product Name BN'], product?.Barcode].filter(Boolean).map(String).join(' · ');
    if (metadata) {
      const small = document.createElement('small');
      small.className = 'hpt-product-meta';
      small.textContent = metadata;
      identity.append(small);
    }
    wrap.append(thumbnail, identity);
    cell.replaceChildren(wrap);
  }

  function renderStatusBadge(cell, group) {
    const meta = {
      in: ['In stock', 'hpt-badge-in'],
      low: ['Low stock', 'hpt-badge-low'],
      out: ['Out of stock', 'hpt-badge-out'],
      inactive: ['Inactive', 'hpt-badge-inactive'],
      unknown: ['Active', 'hpt-badge-inactive'],
    }[group] || ['Active', 'hpt-badge-inactive'];
    cell.innerHTML = `<span class="hpt-badge ${meta[1]}"><span class="hpt-badge-dot" aria-hidden="true"></span>${meta[0]}</span>`;
  }

  function openRowActionMenu(trigger, product) {
    if (activeRowMenuTrigger === trigger && !rowMenu.hidden) {
      closeRowMenu(false);
      return;
    }
    closeRowMenu(false);
    activeRowMenuTrigger = trigger;
    trigger.setAttribute('aria-expanded', 'true');
    const active = (product.Status || 'Active') === 'Active';
    const items = [
      { id: 'view', label: 'View details · বিস্তারিত' },
      { id: 'edit', label: 'Edit product · এডিট' },
      { divider: true },
      { id: 'adjust', label: 'Adjust stock · মজুদ সমন্বয়' },
      { id: 'lots', label: 'Stock lots · স্টক লট' },
      { id: 'history', label: 'Product history · হিস্ট্রি' },
      { id: 'copy', label: 'Copy SKU / barcode' },
      { id: 'duplicate', label: 'Duplicate · কপি করুন' },
      { divider: true },
      { id: 'toggle', label: active ? 'Deactivate · নিষ্ক্রিয়' : 'Activate · সক্রিয়', danger: active },
      ...(window.__ownerDeleteEngineEnabled === true ? [{ id: 'delete', label: 'Delete product · মুছুন', danger: true }] : []),
    ];
    rowMenu.replaceChildren();
    for (const item of items) {
      if (item.divider) {
        const hr = document.createElement('div');
        hr.className = 'hpt-row-menu-divider';
        rowMenu.appendChild(hr);
        continue;
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('role', 'menuitem');
      btn.className = 'hpt-row-menu-item' + (item.danger ? ' hpt-danger' : '');
      btn.textContent = item.label;
      btn.addEventListener('click', () => {
        closeRowMenu(false);
        handleRowAction(item.id, product);
      });
      rowMenu.appendChild(btn);
    }
    rowMenu.hidden = false;
    const rect = trigger.getBoundingClientRect();
    const menuW = Math.min(220, window.innerWidth - 16);
    const menuH = rowMenu.offsetHeight || 260;
    const left = Math.max(8, Math.min(rect.right - menuW, window.innerWidth - menuW - 8));
    const top = rect.bottom + menuH + 8 <= window.innerHeight ? rect.bottom + 4 : Math.max(8, rect.top - menuH - 4);
    rowMenu.style.left = `${Math.round(left)}px`;
    rowMenu.style.top = `${Math.round(top)}px`;
    rowMenu.querySelector('button')?.focus();
  }

  function handleRowAction(action, product) {
    if (action === 'view') {
      openDetailsModal(product);
    } else if (action === 'edit') {
      if (typeof window.prodOpenEdit_ === 'function') {
        window.prodOpenEdit_(product);
        if (typeof window.__hisabiqHydrateProductModal_ === 'function') {
          window.__hisabiqHydrateProductModal_(product);
        }
      }
    } else if (action === 'adjust') {
      openAdjustStockModal(product);
    } else if (action === 'lots') {
      state.lotsProductFilter = product['Product ID'];
      switchView('lots');
    } else if (action === 'history') {
      state.historyProductFilter = product['Product ID'];
      switchView('history');
    } else if (action === 'copy') {
      const code = product.Barcode || product['Product ID'] || '';
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText(code).catch(() => {});
      toastMsg('Copied: ' + code, 'success');
    } else if (action === 'duplicate') {
      if (typeof window.prodOpenAddModal_ === 'function') {
        if (window.prodState) window.prodState.__hisabiqModalDraft = product;
        window.prodOpenAddModal_('products');
        const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
        setVal('prodName', (product['Product Name'] || '') + ' Copy');
        setVal('prodBrand', product.Brand || '');
        setVal('prodCategory', product.Category || '');
        setVal('prodUnit', product.Unit || '');
        setVal('prodPurchasePrice', product['Purchase Price'] || '0');
        setVal('prodSellingPrice', product['Selling Price'] || '0');
        setVal('prodMinStock', product['Minimum Stock'] || '0');
        setVal('prodBarcode', product.Barcode ? product.Barcode + '-COPY' : '');
        if (typeof window.__hisabiqHydrateProductModal_ === 'function') {
          window.__hisabiqHydrateProductModal_(product);
        }
      }
    } else if (action === 'toggle') {
      const nextStatus = (product.Status || 'Active') === 'Active' ? 'Inactive' : 'Active';
      window.serverCall('setProductStatus', window.authToken, product['Product ID'], nextStatus)
        .then(() => {
          toastMsg(`${product['Product Name']} set to ${nextStatus}`, 'success');
          if (typeof window.prodLoad === 'function') window.prodLoad();
        })
        .catch(err => toastMsg(err.message || 'Status update failed.', 'error'));
    } else if (action === 'delete') {
      openDeleteProductModal(product);
    }
  }

  function openDeleteProductModal(product) {
    const curStock = Number(product['Current Stock'] ?? 0) || 0;
    const unitMetaMap = buildUnitMetaMapFromState();
    const stockText = product['Stock Display'] || formatCompoundStockDisplay(product, undefined, unitMetaMap);
    modalHost.innerHTML = `
      <div class="hpt-dialog">
        <div class="hpt-dialog-head">
          <div>
            <h3>Delete product · পণ্য মুছুন</h3>
            <p class="hpt-dialog-bn">${esc(product['Product Name'])}${product['Product Name BN'] ? ' · ' + esc(product['Product Name BN']) : ''}</p>
          </div>
          <button type="button" class="hpt-dialog-close" aria-label="Close dialog">✕</button>
        </div>
        <form id="hpt-del-prod-form" class="hpt-dialog-body">
          <p class="hpt-adjust-current">Current stock: <strong>${esc(stockText)}</strong>. Deleting archives this product into the audit log and hides it from active catalogs.</p>
          ${curStock > 0 ? `<label class="hpt-check-line"><input type="checkbox" id="hpt-del-clear-stock" checked> <span>Clear remaining stock (${esc(stockText)}) to 0 before deleting</span></label>` : ''}
          <label class="hpt-form-field"><span>Reason · কারণ</span>
            <input type="text" id="hpt-del-reason" value="Deleted from Products" maxlength="160" placeholder="Optional reason">
          </label>
          <div class="hpt-form-error" id="hpt-del-err" hidden></div>
          <div class="hpt-dialog-foot">
            <button type="button" class="hpt-btn hpt-btn-outline" data-act="cancel">Cancel</button>
            <button type="submit" class="hpt-btn hpt-btn-danger" id="hpt-del-confirm">Delete product</button>
          </div>
        </form>
      </div>
    `;
    modalHost.hidden = false;
    modalHost.querySelector('.hpt-dialog-close')?.addEventListener('click', closeHptModal);
    modalHost.querySelector('[data-act="cancel"]')?.addEventListener('click', closeHptModal);
    modalHost.querySelector('#hpt-del-prod-form').addEventListener('submit', async event => {
      event.preventDefault();
      const errEl = modalHost.querySelector('#hpt-del-err');
      const btn = modalHost.querySelector('#hpt-del-confirm');
      errEl.hidden = true;
      btn.disabled = true;
      const reason = modalHost.querySelector('#hpt-del-reason')?.value.trim() || 'Deleted from Products';
      const shouldClear = Boolean(modalHost.querySelector('#hpt-del-clear-stock')?.checked);
      try {
        if (curStock > 0 && shouldClear) {
          await window.serverCall('adjustStock', window.authToken, {
            productId: product['Product ID'],
            delta: -curStock,
            reason: 'Pre-delete clearance',
            note: reason,
          });
        }
        await window.serverCall('deleteProduct', window.authToken, product['Product ID'], reason);
        closeHptModal();
        toastMsg(`${product['Product Name']} deleted`, 'success');
        if (typeof window.prodLoad === 'function') window.prodLoad();
      } catch (err) {
        errEl.textContent = err.message || 'Product delete failed.';
        errEl.hidden = false;
        btn.disabled = false;
      }
    });
  }

  function openDetailsModal(product) {
    const unitMetaMap = buildUnitMetaMapFromState();
    const stockText = product['Stock Display'] || formatCompoundStockDisplay(product, undefined, unitMetaMap);
    const unitInfo = formatUnitSummary(product, unitMetaMap);
    const buy = formatMoneyTaka(product['Purchase Price']);
    const sell = formatMoneyTaka(product['Selling Price']);
    const stockVal = product['Stock Value'] != null ? formatMoneyTaka(product['Stock Value']) : '—';
    modalHost.innerHTML = `
      <div class="hpt-dialog">
        <div class="hpt-dialog-head">
          <div>
            <h3>${esc(product['Product Name'])}</h3>
            ${product['Product Name BN'] ? `<p class="hpt-dialog-bn">${esc(product['Product Name BN'])}</p>` : ''}
          </div>
          <button type="button" class="hpt-dialog-close" aria-label="Close details">✕</button>
        </div>
        <div class="hpt-dialog-body">
          <div class="hpt-detail-grid">
            <div><span>Product ID</span><strong>${esc(product['Product ID'])}</strong></div>
            <div><span>Barcode / SKU</span><strong>${esc(product.Barcode || '—')}</strong></div>
            <div><span>Category</span><strong>${esc(product.Category || 'Uncategorized')}${product['Category Name BN'] ? ' · ' + esc(product['Category Name BN']) : ''}</strong></div>
            <div><span>Brand</span><strong>${esc(product.Brand || '—')}</strong></div>
            <div><span>Current Stock</span><strong>${esc(stockText)}</strong></div>
            <div><span>Stock Value</span><strong>${esc(stockVal)}</strong></div>
            <div><span>Purchase Price</span><strong>${esc(buy)} / ${esc(unitInfo.shortName || product.Unit)}</strong></div>
            <div><span>Selling Price</span><strong>${esc(sell)} / ${esc(unitInfo.shortName || product.Unit)}</strong></div>
            <div class="hpt-detail-full"><span>Units & Conversions</span><strong>${esc(unitInfo.primary)}${unitInfo.conversionText ? ' (' + esc(unitInfo.conversionText) + ')' : ''}</strong></div>
          </div>
        </div>
        <div class="hpt-dialog-foot">
          <button type="button" class="hpt-btn hpt-btn-outline" data-act="adjust">Adjust stock</button>
          <button type="button" class="hpt-btn hpt-btn-outline" data-act="lots">Stock lots</button>
          <button type="button" class="hpt-btn hpt-btn-primary" data-act="edit">Edit product</button>
        </div>
      </div>
    `;
    modalHost.hidden = false;
    modalHost.querySelector('.hpt-dialog-close')?.addEventListener('click', closeHptModal);
    modalHost.querySelector('[data-act="adjust"]')?.addEventListener('click', () => { closeHptModal(); openAdjustStockModal(product); });
    modalHost.querySelector('[data-act="lots"]')?.addEventListener('click', () => { closeHptModal(); handleRowAction('lots', product); });
    modalHost.querySelector('[data-act="edit"]')?.addEventListener('click', () => { closeHptModal(); handleRowAction('edit', product); });
  }

  function openAdjustStockModal(product) {
    const unitMetaMap = buildUnitMetaMapFromState();
    const cfg = product?.['Unit Config'];
    const baseUnit = product.Unit || 'pcs';
    const tiers = [
      ...((cfg?.conversions || []).map(c => ({ name: c.unitName, factor: Number(c.factorToBase) })).sort((a, b) => b.factor - a.factor)),
      { name: baseUnit, factor: 1 },
    ];
    const currentStock = Number(product['Current Stock']) || 0;
    const currentDisplay = formatCompoundStockDisplay(product, currentStock, unitMetaMap);

    modalHost.innerHTML = `
      <div class="hpt-dialog">
        <div class="hpt-dialog-head">
          <div>
            <h3>Adjust Stock <span class="hpt-title-bn">মজুদ সমন্বয়</span></h3>
            <p class="hpt-dialog-bn">${esc(product['Product Name'])}${product['Product Name BN'] ? ' · ' + esc(product['Product Name BN']) : ''}</p>
          </div>
          <button type="button" class="hpt-dialog-close" aria-label="Close stock adjustment">✕</button>
        </div>
        <form id="hpt-adjust-form" class="hpt-dialog-body">
          <p class="hpt-adjust-current">Current stock: <strong>${esc(currentDisplay)}</strong> (${currentStock} ${esc(baseUnit)})</p>
          <div class="hpt-field-row">
            <label class="hpt-form-field"><span>Direction · ধরন</span>
              <select id="hpt-adj-dir">
                <option value="add">+ Add stock (জমা)</option>
                <option value="sub">− Remove stock (বাদ)</option>
              </select>
            </label>
            <label class="hpt-form-field"><span>Reason · কারণ</span>
              <select id="hpt-adj-reason">
                <option value="Audit Count">Audit count · গণনা সংশোধন</option>
                <option value="Opening">Opening balance · শুরুর মজুদ</option>
                <option value="Damage">Damaged / Expired · নষ্ট</option>
                <option value="Manual Adjustment">Other adjustment · অন্যান্য</option>
              </select>
            </label>
          </div>
          <div class="hpt-compound-inputs">
            ${tiers.map((t, idx) => `
              <label class="hpt-form-field">
                <span>${esc(t.name)}${t.factor > 1 ? ` (×${t.factor})` : ' (base)'}</span>
                <input type="number" min="0" step="${t.factor === 1 ? 'any' : '1'}" value="0" data-adj-unit="${esc(t.name)}" data-adj-factor="${t.factor}" id="hpt-adj-tier-${idx}">
              </label>
            `).join('')}
          </div>
          <label class="hpt-form-field"><span>Note (optional) · নোট</span>
            <input type="text" id="hpt-adj-note" maxlength="240" placeholder="e.g. Physical shelf recount">
          </label>
          <div class="hpt-adjust-preview" id="hpt-adj-preview"></div>
          <div class="hpt-form-error" id="hpt-adj-error" hidden></div>
          <div class="hpt-dialog-foot">
            <button type="button" class="hpt-btn hpt-btn-outline" data-act="cancel">Cancel</button>
            <button type="submit" class="hpt-btn hpt-btn-primary" id="hpt-adj-save">Save adjustment</button>
          </div>
        </form>
      </div>
    `;
    modalHost.hidden = false;
    const form = modalHost.querySelector('#hpt-adjust-form');
    const dirSel = modalHost.querySelector('#hpt-adj-dir');
    const reasonSel = modalHost.querySelector('#hpt-adj-reason');
    const noteEl = modalHost.querySelector('#hpt-adj-note');
    const previewEl = modalHost.querySelector('#hpt-adj-preview');
    const errEl = modalHost.querySelector('#hpt-adj-error');
    const inputs = [...modalHost.querySelectorAll('[data-adj-unit]')];

    function calcDelta() {
      const sign = dirSel.value === 'sub' ? -1 : 1;
      const parts = {};
      let baseDelta = 0;
      for (const inp of inputs) {
        const val = Number(inp.value) || 0;
        if (val > 0) {
          parts[inp.dataset.adjUnit] = sign * val;
          baseDelta += sign * val * Number(inp.dataset.adjFactor);
        }
      }
      return { parts, baseDelta };
    }
    function updatePreview() {
      const { baseDelta } = calcDelta();
      const nextStock = currentStock + baseDelta;
      const deltaFmt = baseDelta === 0 ? '0' : (baseDelta > 0 ? '+' : '-') + formatCompoundStockDisplay(product, Math.abs(baseDelta), unitMetaMap);
      const nextFmt = formatCompoundStockDisplay(product, nextStock, unitMetaMap);
      previewEl.innerHTML = `Change: <strong>${esc(deltaFmt)}</strong> · New balance: <strong>${esc(nextFmt)}</strong>`;
      previewEl.classList.toggle('hpt-preview-invalid', nextStock < 0);
    }
    inputs.forEach(i => i.addEventListener('input', updatePreview));
    dirSel.addEventListener('change', updatePreview);
    updatePreview();

    modalHost.querySelector('.hpt-dialog-close')?.addEventListener('click', closeHptModal);
    modalHost.querySelector('[data-act="cancel"]')?.addEventListener('click', closeHptModal);
    form.addEventListener('submit', event => {
      event.preventDefault();
      errEl.hidden = true;
      const { parts, baseDelta } = calcDelta();
      if (baseDelta === 0) {
        errEl.textContent = 'Enter a quantity greater than 0.';
        errEl.hidden = false;
        return;
      }
      if (currentStock + baseDelta < 0) {
        errEl.textContent = 'Adjustment cannot drop stock below zero.';
        errEl.hidden = false;
        return;
      }
      const saveBtn = modalHost.querySelector('#hpt-adj-save');
      saveBtn.disabled = true;
      const reason = reasonSel.value;
      const movementType = reason === 'Opening' ? 'Opening' : reason === 'Damage' ? 'Damage' : reason === 'Audit Count' ? 'Audit' : 'Adjustment';
      window.serverCall('adjustStock', window.authToken, {
        productId: product['Product ID'],
        parts,
        delta: baseDelta,
        reason,
        movementType,
        note: noteEl.value.trim(),
      }).then(() => {
        closeHptModal();
        toastMsg('Stock adjusted', 'success');
        if (typeof window.prodLoad === 'function') window.prodLoad();
        if (state.view === 'history') loadAndRenderHistory();
      }).catch(err => {
        errEl.textContent = err.message || 'Stock adjustment failed.';
        errEl.hidden = false;
      }).finally(() => { saveBtn.disabled = false; });
    });
  }

  function openCorrectLotCostModal(lot) {
    modalHost.innerHTML = `
      <div class="hpt-dialog">
        <div class="hpt-dialog-head">
          <div>
            <h3>Correct Lot Cost <span class="hpt-title-bn">লট খরচ সংশোধন</span></h3>
            <p class="hpt-dialog-bn">${esc(lot.lotId)} · ${esc(lot.productName)}</p>
          </div>
          <button type="button" class="hpt-dialog-close" aria-label="Close cost modal">✕</button>
        </div>
        <form id="hpt-lot-cost-form" class="hpt-dialog-body">
          <label class="hpt-form-field"><span>New unit purchase cost (৳)</span>
            <input type="number" min="0.01" step="0.01" id="hpt-lot-price" value="${lot.unitCost > 0 ? esc(lot.unitCost) : ''}" required>
          </label>
          <label class="hpt-form-field"><span>Reason</span>
            <input type="text" id="hpt-lot-reason" maxlength="240" placeholder="Supplier invoice verified" required>
          </label>
          <div class="hpt-form-error" id="hpt-lot-err" hidden></div>
          <div class="hpt-dialog-foot">
            <button type="button" class="hpt-btn hpt-btn-outline" data-act="cancel">Cancel</button>
            <button type="submit" class="hpt-btn hpt-btn-primary">Save cost</button>
          </div>
        </form>
      </div>
    `;
    modalHost.hidden = false;
    modalHost.querySelector('.hpt-dialog-close')?.addEventListener('click', closeHptModal);
    modalHost.querySelector('[data-act="cancel"]')?.addEventListener('click', closeHptModal);
    modalHost.querySelector('#hpt-lot-cost-form').addEventListener('submit', event => {
      event.preventDefault();
      const errEl = modalHost.querySelector('#hpt-lot-err');
      errEl.hidden = true;
      window.serverCall('correctInternalStockLotCost', window.authToken, {
        lotId: lot.lotId,
        newPurchasePrice: modalHost.querySelector('#hpt-lot-price').value.trim(),
        reason: modalHost.querySelector('#hpt-lot-reason').value.trim(),
      }).then(() => {
        closeHptModal();
        toastMsg('Lot cost updated', 'success');
        loadAndRenderLots();
      }).catch(err => {
        errEl.textContent = err.message || 'Could not update lot cost.';
        errEl.hidden = false;
      });
    });
  }

  function loadAndRenderLots() {
    if (!isLiveMaster()) {
      lotsPanel.innerHTML = '<div class="hpt-empty-card"><strong>Stock lots unavailable</strong><p>Connect to an operational Owner shop to inspect FIFO stock lots.</p></div>';
      return;
    }
    state.lotsLoading = true;
    renderLotsPanel();
    window.serverCall('getAllStockLots', window.authToken, state.lotsProductFilter)
      .then(data => { state.lotsData = data; state.lotsLoading = false; renderLotsPanel(); })
      .catch(err => { state.lotsLoading = false; lotsPanel.innerHTML = `<div class="hpt-empty-card"><strong>Stock lots unavailable</strong><p>${esc(err.message)}</p></div>`; });
  }

  function renderLotsPanel() {
    const products = window.prodState?.products || [];
    const data = state.lotsData || { lots: [], count: 0, unpricedCount: 0, totalRemainingValue: 0 };
    lotsPanel.innerHTML = `
      <div class="hpt-subpanel-toolbar">
        <label class="hpt-inline-filter"><span>Product</span>
          <select id="hpt-lots-product-filter">
            <option value="">All products</option>
            ${products.map(p => `<option value="${esc(p['Product ID'])}" ${state.lotsProductFilter === p['Product ID'] ? 'selected' : ''}>${esc(p['Product Name'])}${p['Product Name BN'] ? ' (' + esc(p['Product Name BN']) + ')' : ''}</option>`).join('')}
          </select>
        </label>
        <div class="hpt-subpanel-meta">
          <span><strong>${data.count}</strong> lots</span>
          <span>Value: <strong>${esc(formatMoneyTaka(data.totalRemainingValue))}</strong></span>
          ${data.unpricedCount > 0 ? `<span class="hpt-tone-warning"><strong>${data.unpricedCount}</strong> unpriced</span>` : ''}
        </div>
      </div>
      ${state.lotsLoading ? '<p class="hpt-loading">Loading stock lots…</p>' : data.lots.length === 0 ? '<div class="hpt-empty-card"><strong>No stock lots found</strong><p>Record a purchase to create FIFO stock lots.</p></div>' : `
      <div class="hpt-subtable-wrap">
        <table class="hpt-subtable">
          <thead><tr><th>Lot</th><th>Product</th><th>Purchase</th><th>Date</th><th class="hpt-num">Received</th><th class="hpt-num">Remaining</th><th class="hpt-num">Unit cost</th><th class="hpt-num">Value</th><th class="hpt-num">Action</th></tr></thead>
          <tbody>
            ${data.lots.map(lot => `
              <tr>
                <td><strong>${esc(lot.lotId)}</strong></td>
                <td>${esc(lot.productName)}${lot.productNameBn ? `<small class="hpt-cell-sub">${esc(lot.productNameBn)}</small>` : ''}</td>
                <td>${esc(lot.purchaseId)}</td>
                <td>${esc(lot.purchasedOn)}</td>
                <td class="hpt-num">${esc(lot.receivedDisplay)}</td>
                <td class="hpt-num"><strong>${esc(lot.remainingDisplay)}</strong></td>
                <td class="hpt-num">${lot.isUnpriced ? '<span class="hpt-badge hpt-badge-low">Unpriced</span>' : esc(formatMoneyTaka(lot.unitCost))}</td>
                <td class="hpt-num">${esc(formatMoneyTaka(lot.totalValue))}</td>
                <td class="hpt-num"><button type="button" class="hpt-btn hpt-btn-outline hpt-btn-xs" data-lot-correct="${esc(lot.lotId)}">Correct cost</button></td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>`}
    `;
    lotsPanel.querySelector('#hpt-lots-product-filter')?.addEventListener('change', e => {
      state.lotsProductFilter = e.target.value;
      loadAndRenderLots();
    });
    lotsPanel.querySelectorAll('[data-lot-correct]').forEach(btn => {
      btn.addEventListener('click', () => {
        const lot = data.lots.find(l => l.lotId === btn.dataset.lotCorrect);
        if (lot) openCorrectLotCostModal(lot);
      });
    });
  }

  function loadAndRenderHistory() {
    if (!isLiveMaster()) {
      historyPanel.innerHTML = '<div class="hpt-empty-card"><strong>Stock history unavailable</strong><p>Connect to an operational Owner shop to inspect chronological stock movements.</p></div>';
      return;
    }
    state.historyLoading = true;
    renderHistoryPanel();
    window.serverCall('getStockHistory', window.authToken, {
      productId: state.historyProductFilter,
      type: state.historyTypeFilter === 'All' ? '' : state.historyTypeFilter,
    }).then(data => { state.historyData = data; state.historyLoading = false; renderHistoryPanel(); })
      .catch(err => { state.historyLoading = false; historyPanel.innerHTML = `<div class="hpt-empty-card"><strong>Stock history unavailable</strong><p>${esc(err.message)}</p></div>`; });
  }

  function renderHistoryPanel() {
    const products = window.prodState?.products || [];
    const data = state.historyData || { movements: [], count: 0 };
    const types = ['All', 'Purchase', 'Sale', 'Return', 'Adjustment', 'Opening', 'Damage'];
    historyPanel.innerHTML = `
      <div class="hpt-subpanel-toolbar">
        <label class="hpt-inline-filter"><span>Product</span>
          <select id="hpt-history-product-filter">
            <option value="">All products</option>
            ${products.map(p => `<option value="${esc(p['Product ID'])}" ${state.historyProductFilter === p['Product ID'] ? 'selected' : ''}>${esc(p['Product Name'])}${p['Product Name BN'] ? ' (' + esc(p['Product Name BN']) + ')' : ''}</option>`).join('')}
          </select>
        </label>
        <div class="hpt-type-pills" role="group" aria-label="Movement type filter">
          ${types.map(t => `<button type="button" class="hpt-category ${state.historyTypeFilter === t ? 'hpt-category-active' : ''}" data-hist-type="${t}">${t}</button>`).join('')}
        </div>
      </div>
      ${state.historyLoading ? '<p class="hpt-loading">Loading stock history…</p>' : data.movements.length === 0 ? '<div class="hpt-empty-card"><strong>No stock movements yet</strong><p>Purchases, sales, returns and manual adjustments appear here chronologically.</p></div>' : `
      <div class="hpt-subtable-wrap">
        <table class="hpt-subtable">
          <thead><tr><th>Date</th><th>Product</th><th>Type</th><th class="hpt-num">Change</th><th class="hpt-num">Balance</th><th>Reference</th><th>Note</th></tr></thead>
          <tbody>
            ${data.movements.map(m => `
              <tr>
                <td>${esc(m.date)}</td>
                <td>${esc(m.productName)}${m.productNameBn ? `<small class="hpt-cell-sub">${esc(m.productNameBn)}</small>` : ''}</td>
                <td><span class="hpt-badge ${m.qtyDelta >= 0 ? 'hpt-badge-in' : 'hpt-badge-out'}">${esc(m.type)}</span></td>
                <td class="hpt-num ${m.qtyDelta >= 0 ? 'hpt-tone-ok' : 'hpt-tone-danger'}"><strong>${esc(m.deltaDisplay)}</strong></td>
                <td class="hpt-num">${esc(m.balanceDisplay)}</td>
                <td>${esc(m.reference)}</td>
                <td>${esc(m.note || '—')}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>`}
    `;
    historyPanel.querySelector('#hpt-history-product-filter')?.addEventListener('change', e => {
      state.historyProductFilter = e.target.value;
      loadAndRenderHistory();
    });
    historyPanel.querySelectorAll('[data-hist-type]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.historyTypeFilter = btn.dataset.histType;
        loadAndRenderHistory();
      });
    });
  }

  function openEditSettingModal(kind, item) {
    const isUnit = kind === 'units';
    modalHost.innerHTML = `
      <div class="hpt-dialog">
        <div class="hpt-dialog-head">
          <div><h3>Edit ${isUnit ? 'Unit · একক এডিট' : 'Category · ক্যাটাগরি এডিট'}</h3></div>
          <button type="button" class="hpt-dialog-close" aria-label="Close dialog">✕</button>
        </div>
        <form id="hpt-edit-setting-form" class="hpt-dialog-body">
          <label class="hpt-form-field"><span>Name *</span>
            <input type="text" id="hpt-set-name" value="${esc(item.name)}" maxlength="${isUnit ? 80 : 120}" required>
          </label>
          <label class="hpt-form-field"><span>Bangla name · বাংলা নাম</span>
            <input type="text" id="hpt-set-bn" value="${esc(item.nameBn || '')}" maxlength="160" placeholder="${isUnit ? 'যেমন: বক্স' : 'যেমন: টাইলস'}">
          </label>
          ${isUnit ? `<label class="hpt-form-field"><span>Short name · সংক্ষিপ্ত নাম (1–8 chars, no spaces)</span>
            <input type="text" id="hpt-set-short" value="${esc(item.shortName || '')}" maxlength="8" placeholder="e.g. pcs, Box, CT">
          </label>` : ''}
          <div class="hpt-form-error" id="hpt-set-err" hidden></div>
          <div class="hpt-dialog-foot">
            <button type="button" class="hpt-btn hpt-btn-outline" data-act="cancel">Cancel</button>
            <button type="submit" class="hpt-btn hpt-btn-primary">Save changes</button>
          </div>
        </form>
      </div>
    `;
    modalHost.hidden = false;
    modalHost.querySelector('.hpt-dialog-close')?.addEventListener('click', closeHptModal);
    modalHost.querySelector('[data-act="cancel"]')?.addEventListener('click', closeHptModal);
    modalHost.querySelector('#hpt-edit-setting-form').addEventListener('submit', event => {
      event.preventDefault();
      const errEl = modalHost.querySelector('#hpt-set-err');
      errEl.hidden = true;
      const fn = isUnit ? 'updateProductUnit' : 'updateProductCategory';
      const body = isUnit
        ? { unitId: item.id, name: modalHost.querySelector('#hpt-set-name').value.trim(), nameBn: modalHost.querySelector('#hpt-set-bn').value.trim(), shortName: modalHost.querySelector('#hpt-set-short').value.trim() }
        : { categoryId: item.id, name: modalHost.querySelector('#hpt-set-name').value.trim(), nameBn: modalHost.querySelector('#hpt-set-bn').value.trim() };
      window.serverCall(fn, window.authToken, body).then(() => {
        closeHptModal();
        toastMsg((isUnit ? 'Unit' : 'Category') + ' updated', 'success');
        if (typeof window.prodLoad === 'function') {
          window.prodLoad().then(() => { if (state.view === 'settings') renderSettingsPanel(); });
        }
      }).catch(err => {
        errEl.textContent = err.message || 'Update failed.';
        errEl.hidden = false;
      });
    });
  }

  function renderSettingsPanel() {
    const isCat = state.settingsTab === 'categories';
    const cats = window.prodState?.allCategories || window.prodState?.categories || [];
    const units = window.prodState?.allUnits || window.prodState?.units || [];
    const live = isLiveMaster();

    settingsPanel.innerHTML = `
      <div class="hpt-settings-subtabs" role="tablist" aria-label="Product settings sections">
        <button type="button" role="tab" aria-selected="${isCat}" class="hpt-tab ${isCat ? 'hpt-tab-active' : ''}" data-set-tab="categories">Categories <span class="hpt-tab-bn">· ক্যাটাগরি (${cats.length})</span></button>
        <button type="button" role="tab" aria-selected="${!isCat}" class="hpt-tab ${!isCat ? 'hpt-tab-active' : ''}" data-set-tab="units">Units <span class="hpt-tab-bn">· একক (${units.length})</span></button>
      </div>
      ${live ? `
      <form id="hpt-setting-add-form" class="hpt-setting-add-form">
        <label class="hpt-form-field"><span>${isCat ? 'Category name *' : 'Unit name *'}</span>
          <input type="text" id="hpt-new-name" maxlength="${isCat ? 120 : 80}" placeholder="${isCat ? 'e.g. Ceramic Tiles' : 'e.g. Box'}" required>
        </label>
        <label class="hpt-form-field"><span>Bangla name · বাংলা নাম</span>
          <input type="text" id="hpt-new-bn" maxlength="160" placeholder="${isCat ? 'যেমন: সিরামিক টাইলস' : 'যেমন: বক্স'}">
        </label>
        ${!isCat ? `<label class="hpt-form-field"><span>Short name · সংক্ষিপ্ত নাম</span>
          <input type="text" id="hpt-new-short" maxlength="8" placeholder="e.g. Box, pcs, CT">
        </label>` : ''}
        <button type="submit" class="hpt-btn hpt-btn-primary hpt-add-setting-btn">+ Add ${isCat ? 'category' : 'unit'}</button>
      </form>
      <div class="hpt-form-error" id="hpt-setting-add-err" hidden></div>` : ''}
      <div class="hpt-subtable-wrap">
        <table class="hpt-subtable">
          <thead>
            <tr>
              <th>${isCat ? 'Category' : 'Unit'}</th>
              <th>Bangla name · বাংলা নাম</th>
              ${!isCat ? '<th>Short name · সংক্ষিপ্ত</th>' : ''}
              <th class="hpt-num">Products</th>
              <th>Status</th>
              ${live ? '<th class="hpt-num">Actions</th>' : ''}
            </tr>
          </thead>
          <tbody>
            ${(isCat ? cats : units).map(item => {
              const active = (item.status || 'Active') === 'Active';
              return `
                <tr>
                  <td><strong>${esc(item.name)}</strong></td>
                  <td class="hpt-bn-cell">${esc(item.nameBn || '—')}</td>
                  ${!isCat ? `<td><span class="hpt-short-pill">${esc(item.shortName || resolveUnitSymbol(item.name))}</span></td>` : ''}
                  <td class="hpt-num">${Number(item.usageCount || 0)}</td>
                  <td><span class="hpt-badge ${active ? 'hpt-badge-in' : 'hpt-badge-inactive'}"><span class="hpt-badge-dot" aria-hidden="true"></span>${active ? 'Active' : 'Inactive'}</span></td>
                  ${live ? `<td class="hpt-num hpt-setting-actions">
                    ${item.id ? `<button type="button" class="hpt-btn hpt-btn-outline hpt-btn-xs" data-set-edit="${esc(item.id)}">Edit</button>
                    <button type="button" class="hpt-btn hpt-btn-outline hpt-btn-xs" data-set-toggle="${esc(item.id)}" data-next="${active ? 'Inactive' : 'Active'}">${active ? 'Deactivate' : 'Activate'}</button>
                    <button type="button" class="hpt-btn hpt-btn-danger-outline hpt-btn-xs" data-set-delete="${esc(item.id)}" data-set-name="${esc(item.name)}">Delete</button>` : '—'}
                  </td>` : ''}
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    `;

    settingsPanel.querySelectorAll('[data-set-tab]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.settingsTab = btn.dataset.setTab;
        renderSettingsPanel();
      });
    });

    settingsPanel.querySelector('#hpt-setting-add-form')?.addEventListener('submit', event => {
      event.preventDefault();
      const errEl = settingsPanel.querySelector('#hpt-setting-add-err');
      errEl.hidden = true;
      const name = settingsPanel.querySelector('#hpt-new-name').value.trim();
      const nameBn = settingsPanel.querySelector('#hpt-new-bn').value.trim();
      const shortName = !isCat ? settingsPanel.querySelector('#hpt-new-short').value.trim() : '';
      const fn = isCat ? 'addProductCategory' : 'addProductUnit';
      const body = isCat ? { name, nameBn } : { name, nameBn, shortName };
      window.serverCall(fn, window.authToken, body).then(() => {
        toastMsg((isCat ? 'Category' : 'Unit') + ' added', 'success');
        if (typeof window.prodLoad === 'function') {
          window.prodLoad().then(() => { if (state.view === 'settings') renderSettingsPanel(); });
        }
      }).catch(err => {
        errEl.textContent = err.message || 'Save failed.';
        errEl.hidden = false;
      });
    });

    const list = isCat ? cats : units;
    settingsPanel.querySelectorAll('[data-set-edit]').forEach(btn => {
      btn.addEventListener('click', () => {
        const item = list.find(i => i.id === btn.dataset.setEdit);
        if (item) openEditSettingModal(state.settingsTab, item);
      });
    });
    settingsPanel.querySelectorAll('[data-set-toggle]').forEach(btn => {
      btn.addEventListener('click', () => {
        const fn = isCat ? 'setProductCategoryStatus' : 'setProductUnitStatus';
        window.serverCall(fn, window.authToken, btn.dataset.setToggle, btn.dataset.next).then(() => {
          toastMsg((isCat ? 'Category' : 'Unit') + ' updated', 'success');
          if (typeof window.prodLoad === 'function') {
            window.prodLoad().then(() => { if (state.view === 'settings') renderSettingsPanel(); });
          }
        }).catch(err => toastMsg(err.message || 'Status update failed.', 'error'));
      });
    });
    settingsPanel.querySelectorAll('[data-set-delete]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.setDelete;
        const label = btn.dataset.setName || id;
        const kindLabel = isCat ? 'Category' : 'Unit';
        const fn = isCat ? 'deleteProductCategory' : 'deleteProductUnit';
        modalHost.innerHTML = `
          <div class="hpt-dialog">
            <div class="hpt-dialog-head">
              <div><h3>Delete ${kindLabel} · মুছুন</h3></div>
              <button type="button" class="hpt-dialog-close" aria-label="Close dialog">✕</button>
            </div>
            <div class="hpt-dialog-body">
              <p class="hpt-adjust-current">Delete ${kindLabel.toLowerCase()} <strong>${esc(label)}</strong>? Existing products keep their text label.</p>
              <div class="hpt-form-error" id="hpt-del-set-err" hidden></div>
            </div>
            <div class="hpt-dialog-foot">
              <button type="button" class="hpt-btn hpt-btn-outline" data-act="cancel">Cancel</button>
              <button type="button" class="hpt-btn hpt-btn-danger" id="hpt-del-set-confirm">Delete</button>
            </div>
          </div>
        `;
        modalHost.hidden = false;
        modalHost.querySelector('.hpt-dialog-close')?.addEventListener('click', closeHptModal);
        modalHost.querySelector('[data-act="cancel"]')?.addEventListener('click', closeHptModal);
        modalHost.querySelector('#hpt-del-set-confirm').addEventListener('click', () => {
          const errEl = modalHost.querySelector('#hpt-del-set-err');
          errEl.hidden = true;
          window.serverCall(fn, window.authToken, id).then(() => {
            closeHptModal();
            toastMsg(`${kindLabel} deleted`, 'success');
            if (typeof window.prodLoad === 'function') {
              window.prodLoad().then(() => { if (state.view === 'settings') renderSettingsPanel(); });
            }
          }).catch(err => {
            errEl.textContent = err.message || 'Delete failed.';
            errEl.hidden = false;
          });
        });
      });
    });
  }

  function decorateRows() {
    const rows = sourceRows();
    const body = table.tBodies[0];
    if (!body) return 0;
    const unitMetaMap = buildUnitMetaMapFromState();
    const live = isLiveMaster();
    let visible = 0;

    [...body.rows].forEach((row, index) => {
      if (row.dataset.hptReady) {
        const group = rows[index] ? productStockGroup(rows[index]) : 'unknown';
        row.hidden = state.stockFilter !== 'all' && group !== state.stockFilter;
        if (!row.hidden) visible++;
        return;
      }
      const cells = [...row.cells];
      if (cells.length !== 8) return;
      const product = rows[index];
      const [name, category, purchase, selling, stockQty, stockValue, status, actions] = cells;
      const indexCell = document.createElement('td');
      indexCell.textContent = String(index + 1) + '.';
      const unitCell = document.createElement('td');

      const ordered = [indexCell, name, category, stockQty, stockValue, unitCell, purchase, selling, status, actions];
      row.replaceChildren(...ordered);
      row.dataset.hptReady = 'true';
      COLUMN_DEFINITIONS.forEach((col, i) => ordered[i].dataset.hptColumn = col.id);
      indexCell.className = 'hpt-row-number';
      name.classList.add('hpt-product-cell');
      category.classList.add('hpt-category-cell');
      stockQty.classList.add('hpt-stock-cell');
      stockValue.classList.add('hpt-price-cell');
      unitCell.classList.add('hpt-unit-cell');
      purchase.classList.add('hpt-price-cell');
      selling.classList.add('hpt-price-cell', 'hpt-selling-cell');
      actions.classList.add('erp-sticky-action-col', 'hpt-actions-cell');

      if (product) {
        addProductMeta(name, product);

        // Category cell: English + optional Bangla name + optional Brand
        const catSub = [
          product['Category Name BN'],
          product.Brand && product.Brand !== 'Generic / No brand' ? product.Brand : '',
        ].filter(Boolean).join(' · ');
        if (catSub) {
          const small = document.createElement('small');
          small.className = 'hpt-category-brand';
          small.textContent = catSub;
          category.appendChild(small);
        }

        // Unit cell: compound summary when multi-unit; exact Unit when single-unit
        const unitInfo = formatUnitSummary(product, unitMetaMap);
        if (unitInfo.conversionText) {
          unitCell.innerHTML =
            `<span>${esc(unitInfo.primary)}</span>` +
            `<small class="hpt-cell-sub">${esc(unitInfo.conversionText)}</small>` +
            `<small class="hpt-cell-sub hpt-cell-teal">View: ${esc(unitInfo.stockViewUnit)}</small>`;
        } else if (unitInfo.nameBn || (unitInfo.shortName && unitInfo.shortName !== unitInfo.primary)) {
          const sub = [unitInfo.nameBn, unitInfo.shortName && unitInfo.shortName !== unitInfo.primary ? unitInfo.shortName : ''].filter(Boolean).join(' · ');
          unitCell.innerHTML = `<span>${esc(unitInfo.primary)}</span>` + (sub ? `<small class="hpt-cell-sub">${esc(sub)}</small>` : '');
        } else {
          unitCell.textContent = String(product.Unit || '—');
        }

        // Compound Stock cell ("1 Box 5 pcs") + min helper
        const group = productStockGroup(product);
        stockQty.dataset.stockGroup = group;
        if (group === 'low' || group === 'out') stockQty.classList.add('hpt-stock-' + group);
        const hasNumericStock = product['Current Stock'] != null && product['Current Stock'] !== '' && Number.isFinite(Number(product['Current Stock']));
        if (hasNumericStock && (product['Stock Display'] || product['Unit Config'] || product['Unit Short Name'])) {
          const display = product['Stock Display'] || formatCompoundStockDisplay(product, undefined, unitMetaMap);
          const minRaw = product['Minimum Stock'];
          const minLine = minRaw != null && minRaw !== '' && Number.isFinite(Number(minRaw))
            ? `<small class="hpt-cell-sub">min ${esc(formatCompoundStockDisplay(product, Number(minRaw), unitMetaMap))}</small>`
            : '';
          stockQty.innerHTML = `<strong>${esc(display)}</strong>${minLine}`;
        }

        // Stock value cell
        if (product['Stock Value'] != null && product['Stock Value'] !== '' && Number.isFinite(Number(product['Stock Value']))) {
          stockValue.innerHTML = `<strong>${esc(formatMoneyTaka(product['Stock Value']))}</strong><small class="hpt-cell-sub">at purchase price</small>`;
        }

        // Purchase & Selling price cells
        if (product['Purchase Price'] != null && product['Purchase Price'] !== '' && Number.isFinite(Number(product['Purchase Price']))) {
          purchase.textContent = formatMoneyTaka(product['Purchase Price']);
        }
        if (product['Selling Price'] != null && product['Selling Price'] !== '' && Number.isFinite(Number(product['Selling Price']))) {
          const baseSym = resolveUnitSymbol(product.Unit, unitMetaMap, product['Unit Short Name']);
          const firstConv = product['Unit Config']?.conversions?.[0];
          const packPriceHtml = firstConv
            ? `<small class="hpt-cell-sub">${esc(formatMoneyTaka(firstConv.sellingPriceOverride || Number(product['Selling Price']) * Number(firstConv.factorToBase)))}/${esc(resolveUnitSymbol(firstConv.unitName, unitMetaMap))}</small>`
            : '';
          selling.innerHTML = `<span>${esc(formatMoneyTaka(product['Selling Price']))}<span class="hpt-price-unit">/${esc(baseSym)}</span></span>${packPriceHtml}`;
        }

        // Status badge
        renderStatusBadge(status, group);

        // Actions cell: live floating menu ONLY when Owner Products Master is enabled
        if (live) {
          actions.replaceChildren();
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'hpt-row-menu-btn';
          btn.setAttribute('aria-haspopup', 'menu');
          btn.setAttribute('aria-expanded', 'false');
          btn.setAttribute('aria-label', `Actions for ${product['Product Name']}`);
          btn.textContent = '⋯';
          btn.addEventListener('click', event => {
            event.stopPropagation();
            openRowActionMenu(btn, product);
          });
          actions.appendChild(btn);
        }

        row.hidden = state.stockFilter !== 'all' && group !== state.stockFilter;
      } else {
        row.hidden = state.stockFilter !== 'all';
      }
      if (!row.hidden) visible++;
      if (!actions.querySelector('button')) actions.title = 'Product edit/actions are not enabled for this Owner source';
    });
    return visible;
  }

  function applyColumns() {
    for (const { id } of COLUMN_DEFINITIONS) {
      for (const cell of page.querySelectorAll(`#prodTable [data-hpt-column="${id}"]`))
        cell.hidden = !state.columns[id];
      for (const cell of document.querySelectorAll(`.prod-pinned-header [data-hpt-column="${id}"]`))
        cell.hidden = !state.columns[id];
      const button = menu.querySelector(`[data-column="${id}"]`);
      button?.setAttribute('aria-checked', String(state.columns[id]));
    }
    if (window.requestAnimationFrame && typeof window.prodSyncTopScrollbar_ === 'function')
      requestAnimationFrame(() => window.prodSyncTopScrollbar_());
  }

  const empty = document.getElementById('prodEmptyState');
  function updateEmpty(count) {
    if (!empty) return;
    empty.hidden = count !== 0;
    if (count > 0) return;
    empty.replaceChildren();
    const title = document.createElement('p'); title.textContent = 'No products match';
    const explanation = document.createElement('p'); explanation.textContent = 'Try another search or clear filters.';
    const clear = document.createElement('button'); clear.type = 'button'; clear.textContent = 'Clear filters';
    clear.className = 'hpt-clear-button';
    clear.addEventListener('click', () => {
      document.getElementById('prodSearch').value = '';
      nativeCategory.value = '';
      if (brandSelect) brandSelect.value = '';
      state.stockFilter = 'all';
      window.prodRender();
    });
    empty.append(title, explanation, clear);
  }

  function updateSummaryCards(products, visibleCount) {
    const summary = computeProductsSummary(products);
    const set = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
    set('hpt-kpi-total', String(summary.total));
    set('hpt-kpi-active', `${summary.active} active`);
    set('hpt-kpi-value', formatMoneyTaka(summary.stockValue));
    set('hpt-kpi-low', String(summary.lowStock));
    set('hpt-kpi-out', String(summary.outOfStock));
    set('hpt-footer-count', `Showing ${visibleCount} / ${summary.total} products`);
  }

  function refresh() {
    ensureHeaders();
    fillCategories();
    const products = window.prodState?.products || [];
    const low = filterProductsByStock(products, 'low').length;
    const out = filterProductsByStock(products, 'out').length;
    for (const [kind, label] of stockKinds) {
      const button = stock.querySelector(`[data-stock="${kind}"]`);
      button.textContent = kind === 'all' ? label : `${label} (${kind === 'low' ? low : out})`;
      button.setAttribute('aria-checked', String(state.stockFilter === kind));
      button.tabIndex = state.stockFilter === kind ? 0 : -1;
      button.title = 'Stock filters use the currently displayed source values; historical snapshots may be stale';
    }
    const count = decorateRows();
    applyColumns();
    updateEmpty(count);
    updateSummaryCards(products, count);
    if (state.view === 'settings') renderSettingsPanel();
  }

  const original = window.prodRender;
  if (typeof original !== 'function') throw new Error('Original Product Table rendering is unavailable');
  window.prodRender = function (...args) {
    const result = original.apply(this, args);
    refresh();
    return result;
  };
  const originalOptions = window.prodFillCategoryAndUnitSelects_;
  if (typeof originalOptions === 'function') {
    window.prodFillCategoryAndUnitSelects_ = function (...args) {
      const result = originalOptions.apply(this, args);
      fillCategories();
      return result;
    };
  }
  switchView('list');
  refresh();

  function safelyGetStorage() { try { return localStorage.getItem(STORAGE_KEY); } catch { return null; } }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountProductsTable, { once: true });
  else mountProductsTable();
}
