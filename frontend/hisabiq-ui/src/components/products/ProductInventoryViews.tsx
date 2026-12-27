import {RowActionMenu} from '../layout/RowActionMenu';
import {SourceDeleteAction} from '../../deletion/SourceDeleteAction';
import { AppSelect } from '../AppSelect';
import { SearchSelect } from '../SearchSelect';
import { FeedbackState } from '../FeedbackState';
import { isSherErpLiveModeActive } from '../../integration/shererp-live-store.ts';
import { useMemo, useState } from 'react';
import { Search, X } from 'lucide-react';
import { Button } from '../Button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../Dialog';
import { Input } from '../Input';
import { StatusBadge, type StatusTone } from '../StatusBadge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../Table';
import type { Product, StockLot, StockMovement, StockMovementType } from '../../types/erp';
import { taka } from '../../utils/currency';
import { formatStock } from '../../utils/units';
import { lotExpiryState } from '../../utils/productFeatures';
import { sellingPriceForStockLot } from '../../utils/lotSellingPrice';
import {useUiCopy} from '../../i18n/useUiCopy';
import {productInventoryLabel} from '../../i18n/productInventoryCopy';

const PERSISTED_LOT_ID_RE = /^LOT-(?:V2-)?[0-9]{6,}$/;

function productById(products: Product[], id: string) {
  return products.find((product) => product.id === id);
}

function ProductFilterSelect({
  id = 'inventory-product-filter',
  products,
  value,
  onChange
}: {
  id?: string;
  products: Product[];
  value: string;
  onChange: (productId: string) => void;
}) {
  const {language}=useUiCopy();
  const pl=(english:string)=>productInventoryLabel(language,english);
  const options = useMemo(
    () => [
      { value: '', label: pl('All products') },
      ...products
        .filter((product) => product.kind !== 'Service')
        .map((product) => ({
          value: product.id,
          label: product.name,
          nameBn: product.nameBn,
          meta: [product.nameBn, product.sku].filter(Boolean).join(' · ') || undefined,
        })),
    ],
    [products, language],
  );
  return (
    <SearchSelect
      id={id}
      noun={{ en: 'product', bn: 'পণ্য' }}
      ariaLabel={pl('Filter inventory by product')}
      value={value}
      onChange={onChange}
      options={options}
    />
  );
}

export function StockLotsView({
  products,
  lots,
  productFilter,
  onProductFilter,
  onAdjust,
  onCorrectLotCost,
  onUpdateLotSellingPrice
}: {
  products: Product[];
  lots: StockLot[];
  productFilter: string;
  onProductFilter: (productId: string) => void;
  onAdjust: (product: Product) => void;
  onCorrectLotCost?: (lot: StockLot, unitCost: number, reason: string) => void;
  onUpdateLotSellingPrice?: (lot: StockLot, unitSell: number, reason: string) => void;
}) {
  const {language}=useUiCopy();
  const pl=(english:string)=>productInventoryLabel(language,english);
  const [costTarget, setCostTarget] = useState<StockLot | null>(null);
  const [costValue, setCostValue] = useState('');
  const [costReason, setCostReason] = useState('');
  const [priceTarget, setPriceTarget] = useState<StockLot | null>(null);
  const [priceValue, setPriceValue] = useState('');
  const [priceReason, setPriceReason] = useState('');
  const filtered = useMemo(
    () => lots.filter((lot) => !productFilter || lot.productId === productFilter),
    [lots, productFilter]
  );
  const availableLots = filtered.filter((lot) => lot.available > 0);
  const value = availableLots.reduce((sum, lot) => sum + lot.available * lot.unitCost, 0);

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        <div className="rounded-xl border border-border bg-card px-4 py-3 shadow-card">
          <p className="text-xs text-ink-500">{pl("Available lots")}</p>
          <p className="mt-0.5 text-lg font-semibold text-ink">{availableLots.length}</p>
          <p className="text-[11px] text-ink-400">{pl("Lots with remaining stock")}</p>
        </div>
        <div className="rounded-xl border border-border bg-card px-4 py-3 shadow-card">
          <p className="text-xs text-ink-500">{pl("Lot stock value")}</p>
          <p className="mt-0.5 text-lg font-semibold text-ink">{taka(value, value % 1 ? 2 : 0)}</p>
          <p className="text-[11px] text-ink-400">{pl("At lot purchase cost")}</p>
        </div>
        <div className="col-span-2 rounded-xl border border-border bg-card px-4 py-3 shadow-card lg:col-span-1">
          <p className="text-xs text-ink-500">{pl("Selected product")}</p>
          <p className="mt-0.5 truncate text-sm font-semibold text-ink">
            {productFilter ? productById(products, productFilter)?.name ?? pl('Unknown') : pl('All products')}
          </p>
          <p className="text-[11px] text-ink-400">{pl("Filter lots by product")}</p>
        </div>
      </div>

      <div className="rounded-xl border border-border bg-card shadow-card">
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
          <div className="min-w-[220px] flex-1 sm:max-w-sm">
            <ProductFilterSelect products={products} value={productFilter} onChange={onProductFilter} />
          </div>
          {productFilter && (
            <Button variant="outline" size="sm" onClick={() => onProductFilter('')}>{pl('Clear product')}</Button>
          )}
          {productFilter && productById(products, productFilter) && (
            <Button size="sm" onClick={() => onAdjust(productById(products, productFilter)!)}>
              {pl('Adjust stock')}
            </Button>
          )}
        </div>

        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="h-9 text-xs">{pl("Source / lot")}</TableHead>
              <TableHead className="h-9 text-xs">{pl("Product")}</TableHead>
              <TableHead className="h-9 text-xs">{pl("Received")}</TableHead>
              <TableHead className="h-9 text-right text-xs">{pl("Qty in")}</TableHead>
              <TableHead className="h-9 text-right text-xs">{pl("Available")}</TableHead>
              <TableHead className="h-9 text-right text-xs">{pl("Unit cost")}</TableHead>
              <TableHead className="h-9 text-right text-xs">{pl("Lot sale")}</TableHead>
              <TableHead className="h-9 text-right text-xs">{pl("Value")}</TableHead>
              <TableHead className="h-9 text-xs">{pl("Lot details")}</TableHead>
              <TableHead className="h-9 text-xs">{pl("Status")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filtered.map((lot) => {
              const product = productById(products, lot.productId);
              if (!product) return null;
              const lotValue = lot.available * lot.unitCost;
              const expiryState = lotExpiryState(lot, product.expiry?.warningDays ?? 0);
              const canEditPersistedLot = !isSherErpLiveModeActive() || PERSISTED_LOT_ID_RE.test(lot.id);
              return (
                <TableRow key={lot.id} className="text-[13px]">
                  <TableCell className="py-2">
                    <p className="font-medium text-ink">{lot.label}</p>
                    {lot.reference && <p data-table-helper="" className="text-[11px] text-ink-400">{lot.reference}</p>}
                  </TableCell>
                  <TableCell className="py-2">
                    <p className="font-medium text-ink">{product.name}</p>
                    {product.nameBn && <p data-table-helper="" className="font-bn text-[11px] text-ink-400">{product.nameBn}</p>}
                  </TableCell>
                  <TableCell className="py-2 text-ink-600">{lot.receivedAt}</TableCell>
                  <TableCell className="py-2 text-right text-ink-600">{formatStock({ ...product, stock: lot.quantity })}</TableCell>
                  <TableCell className="py-2 text-right font-medium text-ink">{formatStock({ ...product, stock: lot.available })}</TableCell>
                  <TableCell className="py-2 text-right text-ink-600">
                    <span>{taka(lot.unitCost, lot.unitCost % 1 ? 2 : 0)}/{product.unit}</span>
                    {onCorrectLotCost && canEditPersistedLot && (
                      <button
                        type="button"
                        data-lot-correct-cost={lot.id}
                        onClick={() => { setCostTarget(lot); setCostValue(String(lot.unitCost || '')); setCostReason(''); }}
                        className="ml-2 text-[11px] font-medium text-teal-700 hover:underline"
                      >
                        {lot.unitCost <= 0 ? pl('Set cost') : pl('Edit')}
                      </button>
                    )}
                  </TableCell>
                  <TableCell className="py-2 text-right text-ink-600">
                    <span>{taka(sellingPriceForStockLot(product,lot,product.unit))}/{product.unit}</span>
                    {onUpdateLotSellingPrice && canEditPersistedLot && (
                      <button
                        type="button"
                        data-lot-edit-sell-price={lot.id}
                        onClick={() => {
                          const currentSell = lot.sellingPrice ?? sellingPriceForStockLot(product, lot, product.unit);
                          setPriceTarget(lot);
                          setPriceValue(currentSell > 0 ? String(currentSell) : '');
                          setPriceReason('');
                        }}
                        className="ml-2 text-[11px] font-medium text-teal-700 hover:underline"
                      >
                        {lot.sellingPrice === undefined || lot.sellingPrice <= 0 ? pl('Set price') : pl('Edit')}
                      </button>
                    )}
                    {(product.useDefaultPriceForAllLots || lot.source === 'Opening' || lot.sellingPrice === undefined) &&
                      <span data-table-helper="" className="block text-[11px] text-ink-400">{product.useDefaultPriceForAllLots ? 'Product override' : 'Product default'}</span>}
                    {product.useDefaultPriceForAllLots && lot.sellingPrice !== undefined && <span data-table-helper="" className="block text-[11px] text-ink-400">Saved lot: {taka(lot.sellingPrice)}</span>}
                  </TableCell>
                  <TableCell className="py-2 text-right font-medium text-ink">{taka(lotValue, lotValue % 1 ? 2 : 0)}</TableCell>
                  <TableCell className="py-2">
                    <p className="text-ink-600">{lot.batchNumber ? `${pl('Batch')} ${lot.batchNumber}` : pl('No batch')}</p>
                    <p data-table-helper="" className="text-[11px] text-ink-400">{lot.expiryDate ? `${pl('Exp')} ${lot.expiryDate}` : pl('No expiry')}{lot.serials?.length ? ` · ${lot.serials.length} ${pl('serials')}` : ''}</p>
                  </TableCell>
                  <TableCell className="py-2">
                    <StatusBadge tone={lot.available <= 0 ? 'neutral' : expiryState === 'Expired' ? 'danger' : expiryState === 'Expiring soon' ? 'warning' : 'success'} dot>
                      {pl(lot.available <= 0 ? 'Depleted' : expiryState === 'No expiry' ? 'Open' : expiryState)}
                    </StatusBadge>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>

        {filtered.length === 0 && (
          <FeedbackState
            compact
            kind="empty"
            title={pl('No stock lots yet')}
            titleBn="কোনো ক্রয় বা স্টক লট যোগ করলে এখানে দেখাবে।"
          />
        )}
      </div>

      <Dialog open={Boolean(costTarget)} onOpenChange={open => { if (!open) setCostTarget(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{pl('Correct lot unit cost')} · {costTarget?.label}</DialogTitle>
            <DialogDescription>{pl('Updates FIFO lot cost and recalculates historical COGS.')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <label className="block text-xs font-medium text-ink-700">
              {pl('Unit cost (৳)')}
              <Input
                className="mt-1 text-right"
                inputMode="decimal"
                value={costValue}
                onChange={e => setCostValue(e.target.value.replace(/[^\d.]/g, ''))}
                placeholder="0.00"
              />
            </label>
            <label className="block text-xs font-medium text-ink-700">
              {pl('Reason (optional)')}
              <Input
                className="mt-1"
                value={costReason}
                onChange={e => setCostReason(e.target.value)}
                placeholder={pl('Supplier invoice cost confirmed')}
              />
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCostTarget(null)}>{pl('Cancel')}</Button>
            <Button
              disabled={!(Number(costValue) > 0)}
              onClick={() => {
                if (!costTarget || !onCorrectLotCost) return;
                const parsed = Number(costValue);
                if (!(parsed > 0)) return;
                onCorrectLotCost(costTarget, parsed, costReason.trim());
                setCostTarget(null);
              }}
            >
              {pl('Save cost')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(priceTarget)} onOpenChange={open => { if (!open) setPriceTarget(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{pl('Edit lot selling price')} · {priceTarget?.label}</DialogTitle>
            <DialogDescription>{pl("Updates this stock lot's per-lot selling price for POS Mode 2 pricing.")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <label className="block text-xs font-medium text-ink-700">
              {pl('Lot selling price (৳)')}
              <Input
                className="mt-1 text-right"
                inputMode="decimal"
                value={priceValue}
                onChange={e => setPriceValue(e.target.value.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1'))}
                placeholder="0.00"
              />
            </label>
            <label className="block text-xs font-medium text-ink-700">
              {pl('Reason (optional)')}
              <Input
                className="mt-1"
                value={priceReason}
                onChange={e => setPriceReason(e.target.value)}
                placeholder={pl('Market price adjustment')}
              />
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPriceTarget(null)}>{pl('Cancel')}</Button>
            <Button
              disabled={!(Number(priceValue) > 0)}
              onClick={() => {
                if (!priceTarget || !onUpdateLotSellingPrice) return;
                const parsed = Number(priceValue);
                if (!(parsed > 0)) return;
                onUpdateLotSellingPrice(priceTarget, parsed, priceReason.trim());
                setPriceTarget(null);
              }}
            >
              {pl('Save price')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

const movementTone: Record<StockMovementType, StatusTone> = {
  Opening: 'neutral',
  Purchase: 'teal',
  Sale: 'info',
  Return: 'success',
  Adjustment: 'warning'
};

export function StockHistoryView({
  products,
  movements,
  productFilter,
  onProductFilter,
  loading = false
}: {
  products: Product[];
  movements: StockMovement[];
  productFilter: string;
  onProductFilter: (productId: string) => void;
  loading?: boolean;
}) {
  const {language}=useUiCopy();
  const pl=(english:string)=>productInventoryLabel(language,english);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'' | StockMovementType>('');
  const selectedProduct = productFilter ? productById(products, productFilter) : undefined;
  const liveMode = isSherErpLiveModeActive();

  const productScoped = useMemo(
    () => movements
      .filter((movement) => !productFilter || movement.productId === productFilter)
      .slice()
      .sort((a, b) => ((b.createdAtMs ?? 0) - (a.createdAtMs ?? 0)) || b.date.localeCompare(a.date)),
    [movements, productFilter],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return productScoped.filter((movement) => {
      if (typeFilter && movement.type !== typeFilter) return false;
      if (!q) return true;
      const product = productById(products, movement.productId);
      const haystack = [
        movement.date,
        movement.type,
        pl(movement.type),
        movement.reference ?? '',
        movement.lotId ?? '',
        movement.note ?? '',
        product?.name ?? '',
        product?.nameBn ?? '',
        product?.sku ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [productScoped, products, search, typeFilter, language]);

  const summary = useMemo(() => {
    let totalIn = 0;
    let totalOut = 0;
    for (const m of productScoped) {
      if (m.quantity > 0) totalIn += m.quantity;
      else if (m.quantity < 0) totalOut += Math.abs(m.quantity);
    }
    return { totalIn, totalOut, count: productScoped.length };
  }, [productScoped]);

  return (
    <div className="space-y-3">
      {selectedProduct && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-xl border border-border bg-card px-4 py-3 shadow-card">
            <p className="text-xs text-ink-500">{pl('Selected product')}</p>
            <p className="mt-0.5 truncate text-sm font-semibold text-ink">{selectedProduct.name}</p>
            <p className="text-[11px] text-ink-400">
              {pl('On hand')}: {formatStock(selectedProduct)}
            </p>
          </div>
          <div className="rounded-xl border border-border bg-card px-4 py-3 shadow-card">
            <p className="text-xs text-ink-500">{pl('Total in')}</p>
            <p className="mt-0.5 text-lg font-semibold text-success">
              +{formatStock({ ...selectedProduct, stock: summary.totalIn })}
            </p>
            <p className="text-[11px] text-ink-400">{pl('Purchase')} · {pl('Return')} · {pl('Opening')}</p>
          </div>
          <div className="rounded-xl border border-border bg-card px-4 py-3 shadow-card">
            <p className="text-xs text-ink-500">{pl('Total out')}</p>
            <p className="mt-0.5 text-lg font-semibold text-danger">
              −{formatStock({ ...selectedProduct, stock: summary.totalOut })}
            </p>
            <p className="text-[11px] text-ink-400">{pl('Sale')} · {pl('Adjustment')}</p>
          </div>
          <div className="rounded-xl border border-border bg-card px-4 py-3 shadow-card">
            <p className="text-xs text-ink-500">{pl('Movements')}</p>
            <p className="mt-0.5 text-lg font-semibold text-ink">{summary.count}</p>
            <p className="text-[11px] text-ink-400">
              {loading ? pl('Loading full history…') : pl('Stock movement audit trail')}
            </p>
          </div>
        </div>
      )}

      <div className="rounded-xl border border-border bg-card shadow-card">
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-400" />
            <Input
              type="search"
              data-stock-history-search=""
              aria-label={pl('Stock movement audit trail')}
              placeholder={pl('Search movements by ref, lot, note, product…')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-9 pl-8 pr-8 text-sm [&::-webkit-search-cancel-button]:hidden"
            />
            {search && (
              <button
                type="button"
                aria-label={pl('Clear')}
                onClick={() => setSearch('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-ink-400 hover:bg-ink-50 hover:text-ink"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
          <div className="w-full sm:w-40">
            <AppSelect
              label={pl('Movement')}
              value={typeFilter}
              onChange={(v) => setTypeFilter(v as '' | StockMovementType)}
              options={[
                { value: '', label: pl('All types') },
                { value: 'Opening', label: pl('Opening') },
                { value: 'Purchase', label: pl('Purchase') },
                { value: 'Sale', label: pl('Sale') },
                { value: 'Return', label: pl('Return') },
                { value: 'Adjustment', label: pl('Adjustment') },
              ]}
            />
          </div>
          <div className="w-full sm:w-64">
            <ProductFilterSelect id="history-product-filter" products={products} value={productFilter} onChange={onProductFilter} />
          </div>
          {(productFilter || search || typeFilter) && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                onProductFilter('');
                setSearch('');
                setTypeFilter('');
              }}
            >
              {pl('Clear')}
            </Button>
          )}
        </div>

        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="h-9 text-xs">{pl("Date")}</TableHead>
              <TableHead className="h-9 text-xs">{pl("Product")}</TableHead>
              <TableHead className="h-9 text-xs">{pl("Movement")}</TableHead>
              <TableHead className="h-9 text-right text-xs">{pl("Quantity")}</TableHead>
              <TableHead className="h-9 text-right text-xs">{pl("Balance")}</TableHead>
              <TableHead className="h-9 text-xs">{pl("Reference")}</TableHead>
              <TableHead className="h-9 text-xs">{pl("Note")}</TableHead>
              {!liveMode && <TableHead>{pl("Actions")}</TableHead>}
            </TableRow>
          </TableHeader>
        <TableBody>
          {filtered.map((movement) => {
            const product = productById(products, movement.productId);
            if (!product) return null;
            const absolute = Math.abs(movement.quantity);
            return (
              <TableRow key={movement.id} className="text-[13px]">
                <TableCell className="py-2 text-ink-600">{movement.date}</TableCell>
                <TableCell className="py-2">
                  <p className="font-medium text-ink">{product.name}</p>
                  {product.nameBn && <p data-table-helper="" className="font-bn text-[11px] text-ink-400">{product.nameBn}</p>}
                </TableCell>
                <TableCell className="py-2"><StatusBadge tone={movementTone[movement.type]}>{pl(movement.type)}</StatusBadge></TableCell>
                <TableCell className={`py-2 text-right font-medium ${movement.quantity < 0 ? 'text-danger' : 'text-success'}`}>
                  {movement.quantity > 0 ? '+' : movement.quantity < 0 ? '−' : ''}{formatStock({ ...product, stock: absolute })}
                </TableCell>
                <TableCell className="py-2 text-right font-medium text-ink">{formatStock({ ...product, stock: movement.balance })}</TableCell>
                <TableCell className="py-2 text-ink-600">
                  <span className="block">{movement.reference ?? '—'}</span>
                  {(movement.lotId || movement.unitCost !== undefined) && (
                    <span className="mt-0.5 flex flex-wrap items-center gap-1">
                      {movement.lotId && (
                        <span
                          data-movement-lot-id={movement.lotId}
                          className="inline-flex items-center rounded border border-teal-200 bg-teal-50/70 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-teal-800"
                        >
                          {movement.lotId}
                        </span>
                      )}
                      {movement.unitCost !== undefined && (
                        <span
                          data-movement-unit-cost={movement.unitCost}
                          className="inline-flex items-center rounded border border-border bg-ink-50/80 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-ink-700"
                        >
                          {pl('Cost')} {taka(movement.unitCost, movement.unitCost % 1 ? 2 : 0)}
                        </span>
                      )}
                    </span>
                  )}
                </TableCell>
                <TableCell className="max-w-[260px] py-2 text-ink-500">{movement.note ?? '—'}</TableCell>
                {!isSherErpLiveModeActive() && (
                  <TableCell><RowActionMenu label={'Actions for '+movement.id}>{()=> <SourceDeleteAction kind="projection" reason="Stock movement is derived history. Original stock source reversal is not connected; never delete a movement row." reasonBn="স্টক চলাচল মূল তথ্য থেকে তৈরি ইতিহাস। মূল স্টক উল্টো করার নির্দেশ নেই; ইতিহাসের সারি মুছবেন না।"/>}</RowActionMenu></TableCell>
                )}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

        {filtered.length === 0 && (
          <FeedbackState
            compact
            kind="empty"
            title={loading ? pl('Loading full history…') : pl('No stock movements yet')}
            titleBn={loading ? 'সম্পূর্ণ স্টক ইতিহাস লোড হচ্ছে…' : 'পণ্য ক্রয়, বিক্রি বা স্টক সমন্বয় করলে ইতিহাস এখানে দেখাবে।'}
          />
        )}
      </div>
    </div>
  );
}

