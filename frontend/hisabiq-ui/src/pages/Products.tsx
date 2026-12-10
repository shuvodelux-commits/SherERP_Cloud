import {recoveryRestriction} from '../recovery/copy';
import {useRecoveryDelete} from '../recovery/useRecoveryDelete';
import {productDeleteReason} from '../recovery/adapters';
import {useModuleColumns} from '../settings/useModuleColumns';
import { MotionTabList, MotionTabIndicator } from '../motion/MotionTabList';
import {matchesSearch as fuzzyMatch} from '../utils/fuzzySearch';
import { useSearchParams } from 'react-router-dom';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { FeedbackState } from '../components/FeedbackState';
import { ArrowUpDown, Check, ChevronDown, ChevronRight, Download, Upload, MoreHorizontal, Plus, Search, Eye, Pencil, SlidersHorizontal, PackagePlus, Tags, Boxes, History, Copy, Files, Power, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../components/Button';
import { PartyActionSheet } from '../components/parties/PartyActionSheet';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { useRowFlash } from '../hooks/useRowFlash';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '../components/Dialog';
import { Input } from '../components/Input';
import { PageHeader } from '../components/PageHeader';
import { ProductThumb } from '../components/ProductThumb';
import { StatusBadge, type StatusTone } from '../components/StatusBadge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/Table';
import { AddProductDialog, type ProductOpeningMeta } from '../components/products/AddProductDialog';
import { BundleEditor } from '../components/products/BundleEditor';
import { ImportWizard } from '../components/import/ImportWizard';
import { ManageOffersDialog, ProductDetailsDialog, StockAdjustmentDialog, StockLotDialog, type StockAdjustmentResult } from '../components/products/ProductInventoryDialogs';
import { StockHistoryView, StockLotsView } from '../components/products/ProductInventoryViews';
import { FloatingPanel } from '../components/layout/FloatingPanel';
import { ActionMenuList, ActionMenuItem, ActionMenuDivider } from '../components/layout/ActionMenu';
import { ProductSettings } from '../components/products/ProductSettings';
import { availableProducts, availableProductCategories, availableStockLots, availableStockMovements } from '../data/erpDemoStore';
import {planProductImport,resolveProductDecisions} from '../import/productImport.ts';
import {commitProductImportPreview,getProductImportPreviewSnapshot,upsertProductPreview,upsertBundlePreview,getBundleVersion,deleteBundlePreview,subscribeProductImportPreview} from '../data/productImportPreviewStore.ts';
import {
  correctSherErpLotCost,
  isSherErpLiveModeActive,
  persistSherErpProductCreate,
  persistSherErpProductUpdate,
  persistSherErpSerialRegister,
  persistSherErpStockAdjustment,
  setSherErpProductStatus,
  withSuppressedLiveWriteHooks,
} from '../integration/shererp-live-store.ts';
import {getBundleProjection,bundleInventoryValue} from '../bundles/bundleProjection';
import { productOffers as seedOffers } from '../data/productOffers';
import { salesInvoices } from '../data/sales';
import type { Product, ProductOffer, StockLot, StockMovement } from '../types/erp';
import { formatStock, stockStatus, type StockStatus } from '../utils/units';
import {
  PRODUCT_SORT_OPTIONS,
  countActiveProductFilters,
  sortProducts,
  type ProductSortKey,
  type ProductStatusFilter,
} from '../utils/productSortFilter';
import { taka } from '../utils/currency';
import { downloadReport } from '../utils/reportOutput';
import { useUiCopy } from '../i18n/useUiCopy';
import { productLabel } from '../i18n/productsCopy';

const statusMeta: Record<StockStatus, {label: string;tone: StatusTone;}> = {
  in: { label: 'In stock', tone: 'success' },
  low: { label: 'Low stock', tone: 'warning' },
  out: { label: 'Out of stock', tone: 'danger' },
  inactive: { label: 'Inactive', tone: 'neutral' },
  service: { label: 'Service', tone: 'info' }
};

type StockFilter = ProductStatusFilter;
type ProductColumn = 'index' | 'product' | 'category' | 'stock' | 'stockValue' | 'unit' | 'purchase' | 'selling' | 'status';

const productColumns: Array<{ id: ProductColumn; label: string }> = [
  { id: 'index', label: '#' },
  { id: 'product', label: 'Product' },
  { id: 'category', label: 'Category' },
  { id: 'stock', label: 'Stock' },
  { id: 'stockValue', label: 'Stock value' },
  { id: 'unit', label: 'Unit' },
  { id: 'purchase', label: 'Purchase' },
  { id: 'selling', label: 'Selling' },
  { id: 'status', label: 'Status' }
];

const defaultVisibleColumns: Record<ProductColumn, boolean> = {
  index: true,
  product: true,
  category: true,
  stock: true,
  stockValue: true,
  unit: true,
  purchase: true,
  selling: true,
  status: true
};

const columnStorageKey = 'hisabiq-products-visible-columns';

function ProductColumnPicker({
  visible,
  onToggle
}: {
  visible: Record<ProductColumn, boolean>;
  onToggle: (column: ProductColumn) => void;
}) {
  const {language}=useUiCopy();
  const pl=(english:string)=>productLabel(language,english);
  return (
    <FloatingPanel
      label={pl('Choose product table columns')}
      width={210}
      trigger={({ toggle, open }) => (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={toggle}
          aria-expanded={open}
          className="gap-2 text-xs">
          {pl('Columns')}
          <ChevronDown className={`size-3.5 text-ink-400 transition-transform ${open ? 'rotate-180' : ''}`} />
        </Button>
      )}>
      {() => (
        <div
          role="menu"
          aria-label={pl('Choose product table columns')}
          className="py-1"
          onKeyDown={(event) => {
            if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
            const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
            const current = items.indexOf(document.activeElement as HTMLButtonElement);
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
              : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
            event.preventDefault();
            items[next]?.focus();
          }}>
          {productColumns.map((column) => (
            <button
              key={column.id}
              type="button"
              disabled={["product","stock","selling"].includes(column.id)}
              role="menuitemcheckbox"
              aria-checked={visible[column.id]}
              onClick={() => onToggle(column.id)}
              className="flex w-full items-center justify-between gap-4 px-3 py-2 text-left text-[13px] text-ink-700 hover:bg-ink-50">
              <span>{pl(column.label)}</span>
              {visible[column.id] && <Check className="size-4 text-ink" />}
            </button>
          ))}
        </div>
      )}
    </FloatingPanel>
  );
}

function ProductActions({
  product,
  onView,
  onEdit,
  onAdjust,
  onAddLot,
  onLots,
  onHistory,
  onOffers,
  onDuplicate,
  onToggle,
  onDelete
}: {
  product: Product;
  onView: () => void;
  onEdit: () => void;
  onAdjust: () => void;
  onAddLot: () => void;
  onLots: () => void;
  onHistory: () => void;
  onOffers: () => void;
  onDuplicate: () => void;
  onToggle: () => void;
  onDelete?: () => void;
}) {
  const {language,text}=useUiCopy();
  const isMobile = useMediaQuery('(max-width: 639px)');
  const [sheetOpen, setSheetOpen] = useState(false);
  const pl=(english:string)=>productLabel(language,english);
  const deleteRestriction = recoveryRestriction(productDeleteReason(product.id), text);

  if (isMobile) {
    const items: Array<{ key: string; icon: React.ComponentType<{ className?: string }>; label: string; destructive?: boolean; disabled?: boolean; run: () => void }> = [
      { key: 'view', icon: Eye, label: pl('View details'), run: onView },
      { key: 'edit', icon: Pencil, label: pl('Edit product'), run: onEdit },
      ...(product.kind !== 'Service' && product.kind !== 'Bundle' ? [
        { key: 'adjust', icon: SlidersHorizontal, label: pl('Adjust stock'), run: onAdjust },
        { key: 'lot', icon: PackagePlus, label: pl('Add stock lot'), run: onAddLot },
        { key: 'lots', icon: Boxes, label: pl('Stock lots & serials'), run: onLots },
      ] : []),
      { key: 'offers', icon: Tags, label: pl('Manage offers'), run: onOffers },
      { key: 'history', icon: History, label: pl('Product history'), run: onHistory },
      { key: 'copy', icon: Copy, label: pl('Copy SKU / barcode'), run: () => { void navigator.clipboard?.writeText(product.sku); toast.success(pl('SKU copied'), { description: product.sku }); } },
      { key: 'dup', icon: Files, label: pl('Duplicate'), run: onDuplicate },
      { key: 'toggle', icon: Power, label: pl(product.active ? 'Deactivate' : 'Activate'), destructive: product.active, run: onToggle },
      ...(onDelete ? [{ key: 'delete', icon: Trash2, label: pl('Delete'), destructive: true, disabled: !!deleteRestriction, run: onDelete }] : []),
    ];
    return (
      <>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => setSheetOpen(true)}
          aria-expanded={sheetOpen}
          aria-label={`${pl('Actions for')} ${product.name}`}
          className="text-ink-500 hover:bg-ink-50 hover:text-ink">
          <MoreHorizontal className="size-4" aria-hidden="true" />
        </Button>
        <PartyActionSheet
          open={sheetOpen}
          onClose={() => setSheetOpen(false)}
          title={product.name}
          titleBn={text('Product Actions', 'পণ্য সংক্রান্ত কাজ')}
          side="bottom"
        >
          <div data-mobile-product-sheet="" role="group" aria-label={`${pl('Actions for')} ${product.name}`} className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
            {items.map(({ key, icon: Icon, label, destructive, disabled, run }) => (
              <button
                key={key}
                type="button"
                disabled={disabled}
                onClick={() => { setSheetOpen(false); run(); }}
                className={`flex min-h-12 w-full items-center gap-3 px-4 py-3 text-left text-sm font-medium transition-colors ${
                  disabled
                    ? 'cursor-not-allowed text-ink-400 opacity-60'
                    : destructive
                      ? 'text-danger hover:bg-danger-bg/60'
                      : 'text-ink hover:bg-ink-50'
                }`}
              >
                <Icon className={`size-4 shrink-0 ${destructive && !disabled ? 'text-danger' : 'text-ink-500'}`} aria-hidden="true" />
                <span className="min-w-0 flex-1">{label}</span>
                <ChevronRight className="size-4 shrink-0 text-ink-400" aria-hidden="true" />
              </button>
            ))}
          </div>
        </PartyActionSheet>
      </>
    );
  }

  return (
    <FloatingPanel
      label={`${pl('Actions for')} ${product.name}`}
      width={210}
      trigger={({ toggle, open }) => (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={toggle}
          aria-expanded={open}
          aria-label={`${pl('Actions for')} ${product.name}`}
          className="text-ink-500 hover:bg-ink-50 hover:text-ink">
          <MoreHorizontal className="size-4" aria-hidden="true" />
        </Button>
      )}>
      {(close) => (
        <ActionMenuList>
          <ActionMenuItem icon={Eye} onClick={() => { close(); onView(); }}>{pl('View details')}</ActionMenuItem>
          <ActionMenuItem icon={Pencil} onClick={() => { close(); onEdit(); }}>{pl('Edit product')}</ActionMenuItem>
          <ActionMenuDivider />
          {product.kind !== 'Service' && product.kind !== 'Bundle' && <ActionMenuItem icon={SlidersHorizontal} onClick={() => { close(); onAdjust(); }}>{pl('Adjust stock')}</ActionMenuItem>}
          {product.kind !== 'Service' && product.kind !== 'Bundle' && <ActionMenuItem icon={PackagePlus} onClick={() => { close(); onAddLot(); }}>{pl('Add stock lot')}</ActionMenuItem>}
          <ActionMenuItem icon={Tags} onClick={() => { close(); onOffers(); }}>{pl('Manage offers')}</ActionMenuItem>
          {product.kind !== 'Service' && product.kind !== 'Bundle' && <ActionMenuItem icon={Boxes} onClick={() => { close(); onLots(); }}>{pl('Stock lots & serials')}</ActionMenuItem>}
          <ActionMenuItem icon={History} onClick={() => { close(); onHistory(); }}>{pl('Product history')}</ActionMenuItem>
          <ActionMenuItem icon={Copy} onClick={() => {
            close(); void navigator.clipboard?.writeText(product.sku);
            toast.success(pl('SKU copied'), { description: product.sku });
          }}>{pl('Copy SKU / barcode')}</ActionMenuItem>
          <ActionMenuItem icon={Files} onClick={() => { close(); onDuplicate(); }}>{pl('Duplicate')}</ActionMenuItem>
          <ActionMenuDivider />
          <ActionMenuItem icon={Power} tone={product.active ? 'destructive' : 'neutral'} onClick={() => { close(); onToggle(); }}>
            {pl(product.active ? 'Deactivate' : 'Activate')}
          </ActionMenuItem>
          {onDelete && <>
            <ActionMenuDivider />
            <ActionMenuItem icon={Trash2} tone="destructive" disabled={!!recoveryRestriction(productDeleteReason(product.id),text)} onClick={() => { close(); onDelete(); }}>{pl('Delete')}</ActionMenuItem>
            {recoveryRestriction(productDeleteReason(product.id),text)&&<p className="px-3 py-2 text-xs text-helper">{recoveryRestriction(productDeleteReason(product.id),text)}</p>}
          </>}
        </ActionMenuList>
      )}
    </FloatingPanel>
  );
}

type ProductView = 'list' | 'lots' | 'history' | 'settings';

export function Products() {
 const recoveryDelete=useRecoveryDelete();
  const {language,showHelper}=useUiCopy();
  const pl=(english:string)=>productLabel(language,english);
  const [searchParams,setSearchParams] = useSearchParams();
  const requestedView=searchParams.get('view');
  const readView=():ProductView=>['list','lots','history','settings'].includes(requestedView??'')?requestedView as ProductView:'list';
  const [view,setView]=useState<ProductView>(readView);
  useEffect(()=>{setView(readView());},[requestedView]);
  const chooseView=(next:ProductView)=>{setView(next);setSearchParams(previous=>{
   const params=new URLSearchParams(previous);if(next==='list')params.delete('view');else params.set('view',next);
   if(next!=='settings')params.delete('tab');return params;
  },{replace:true});};
  const [list, setList] = useState<Product[]>(availableProducts);
  const { flashRow, rowProps } = useRowFlash();
  const routeQuery=searchParams.get('q') ?? '';
  const [query, setQuery] = useState(routeQuery);
  useEffect(()=>setQuery(routeQuery),[routeQuery]);
  const [category, setCategory] = useState('All');
  const [brandFilter, setBrandFilter] = useState('All');
  const [stockFilter, setStockFilter] = useState<StockFilter>('all');
  const [sortBy, setSortBy] = useState<ProductSortKey>('created-desc');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [creatingBundle,setCreatingBundle] = useState(false);
  const [bundleEditorProduct,setBundleEditorProduct] = useState<Product|null>(null);
  const [deleteBundleTarget,setDeleteBundleTarget] = useState<Product|null>(null);
  const previewSnapshot=useSyncExternalStore(subscribeProductImportPreview,getProductImportPreviewSnapshot);
  useEffect(()=>{setList(availableProducts());},[previewSnapshot]);
  const [detailsProduct, setDetailsProduct] = useState<Product | null>(null);
  const [adjustProduct, setAdjustProduct] = useState<Product | null>(null);
  const [lotProduct, setLotProduct] = useState<Product | null>(null);
  const [offerProduct, setOfferProduct] = useState<Product | null>(null);
  const [lots, setLots] = useState<StockLot[]>(availableStockLots);
  const [movements, setMovements] = useState<StockMovement[]>(availableStockMovements);
  const [offers, setOffers] = useState<ProductOffer[]>(seedOffers);
  const [inventoryProductFilter, setInventoryProductFilter] = useState('');
  const soldSerials = useMemo(() => salesInvoices.flatMap((invoice) => invoice.lines.flatMap((line) => line.serials ?? [])), []);
  const knownSerials = useMemo(() => [...lots.flatMap((lot) => lot.serials ?? []), ...soldSerials], [lots, soldSerials]);
  const {columns:visibleColumns,setColumns:setVisibleColumns}=useModuleColumns('products',columnStorageKey,defaultVisibleColumns);
  const toggleColumn=(column:ProductColumn)=>setVisibleColumns(current=>({...current,[column]:!current[column]}));

  const openLots = (product: Product) => {
    setInventoryProductFilter(product.id);
    setView('lots');
  };

  const openHistory = (product: Product) => {
    setInventoryProductFilter(product.id);
    setView('history');
  };

  const applyAdjustment = (product: Product, result: StockAdjustmentResult) => {
    const today = new Date().toISOString().slice(0, 10);
    const reference = `ADJ-${String(movements.length + 1).padStart(4, '0')}`;

    setList((items) => items.map((item) => item.id === product.id ? { ...item, stock: result.newStock } : item));

    setLots((current) => {
      if (result.delta > 0) {
        const newLot: StockLot = {
          id: `lot-${product.id}-adj-${Date.now()}`,
          productId: product.id,
          label: 'Stock Adjustment',
          receivedAt: today,
          quantity: result.delta,
          available: result.delta,
          unitCost: product.purchasePrice,
          source: 'Adjustment',
          reference
        };
        return [newLot, ...current];
      }

      if (result.delta < 0) {
        let remaining = Math.abs(result.delta);
        return current.map((lot) => {
          if (lot.productId !== product.id || remaining <= 0 || lot.available <= 0) return lot;
          const deduction = Math.min(lot.available, remaining);
          remaining -= deduction;
          return { ...lot, available: lot.available - deduction };
        });
      }

      return current;
    });

    const movement: StockMovement = {
      id: `mov-${product.id}-adj-${Date.now()}`,
      productId: product.id,
      date: today,
      type: 'Adjustment',
      quantity: result.delta,
      balance: result.newStock,
      reference,
      note: result.note ? `${result.reason} · ${result.note}` : result.reason
    };
    setMovements((current) => [movement, ...current]);
    if (isSherErpLiveModeActive() && result.delta !== 0) {
      void persistSherErpStockAdjustment({
        productId: product.id,
        delta: result.delta,
        reason: result.reason,
        movementType: 'Adjustment',
        note: result.note || '',
      }).then((res) => {
        if (!res.ok) {
          toast.error(res.message || pl('Could not save stock adjustment to server'));
        }
      });
    }
    setAdjustProduct(null);
    toast.success(pl('Stock adjusted'), { description: `${product.name} · ${formatStock({ ...product, stock: result.newStock })}` });
  };

  const addLot = (product: Product, lot: StockLot) => {
    setLots((current) => [lot, ...current]);
    setList((items) => items.map((item) => item.id === product.id ? { ...item, stock: item.stock + lot.quantity } : item));
    setMovements((current) => [{
      id: `mov-${product.id}-purchase-${Date.now()}`,
      productId: product.id,
      date: lot.receivedAt,
      type: 'Purchase',
      quantity: lot.quantity,
      balance: product.stock + lot.quantity,
      reference: lot.reference,
      note: lot.expiryDate ? `Lot ${lot.batchNumber ?? '—'} · expiry ${lot.expiryDate}` : 'Stock lot received'
    }, ...current]);
    if (isSherErpLiveModeActive() && lot.quantity > 0) {
      void persistSherErpStockAdjustment({
        productId: product.id,
        delta: lot.quantity,
        reason: lot.label || 'Stock lot received',
        movementType: 'Opening',
        note: lot.reference || '',
      }).then((res) => {
        if (!res.ok) {
          toast.error(res.message || pl('Could not save stock lot to server'));
        }
      });
    }
    if (lot.serials && lot.serials.length > 0) {
      persistSherErpSerialRegister({
        productId: product.id,
        purchaseRef: lot.reference || '',
        warrantyMonths: product.warranty?.enabled ? (product.warranty.duration ?? 0) : 0,
        entries: lot.serials.map(serialNumber => ({ serialNumber })),
      });
    }
    setLotProduct(null);
    flashRow(product.id);
    toast.success(pl('Stock lot added'), { description: `${product.name} · +${formatStock({ ...product, stock: lot.quantity })}` });
  };

  const saveProductOffers = (product: Product, nextProductOffers: ProductOffer[]) => {
    setOffers((current) => [
      ...current.filter((offer) => offer.productId !== product.id),
      ...nextProductOffers
    ]);
    flashRow(product.id);
    toast.success(pl('Offers updated'), { description: product.name });
  };

  const availableBrands = useMemo(() => {
    const brands = new Set<string>();
    for (const item of list) {
      const b = item.brand?.trim();
      if (b && b !== 'Generic / No brand') brands.add(b);
    }
    return ['All', ...Array.from(brands).sort((a, b) => a.localeCompare(b))];
  }, [list]);

  const activeFilterCount = countActiveProductFilters({ category, brand: brandFilter, stockFilter });
  const activeSortOption = PRODUCT_SORT_OPTIONS.find((opt) => opt.id === sortBy) ?? PRODUCT_SORT_OPTIONS[0];

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matched = list.filter((p) => {
      if (category !== 'All' && p.category !== category) return false;
      if (brandFilter !== 'All' && (p.brand?.trim() || '') !== brandFilter) return false;
      const s = stockStatus(p);
      if (stockFilter === 'in' && s !== 'in') return false;
      if (stockFilter === 'low' && s !== 'low') return false;
      if (stockFilter === 'out' && s !== 'out') return false;
      if (stockFilter === 'active' && !p.active) return false;
      if (stockFilter === 'inactive' && p.active) return false;
      if (!q) return true;
      return fuzzyMatch(q,[p.name,p.nameBn,p.sku,p.brand]);
    });
    return sortProducts(matched, sortBy, bundleInventoryValue);
  }, [list, query, category, brandFilter, stockFilter, sortBy]);

  const stockValue = list.reduce((s, p) => s + bundleInventoryValue(p), 0);
  const lowCount = list.filter((p) => stockStatus(p) === 'low').length;
  const outCount = list.filter((p) => stockStatus(p) === 'out').length;

  const summary = [
  { label: 'Products', value: String(list.length), sub: `${list.filter((p) => p.active).length} ${pl('active')}` },
  { label: 'Stock value', value: taka(stockValue), sub: 'At purchase price' },
  { label: 'Low stock', value: String(lowCount), sub: 'Below minimum', tone: 'text-warning' },
  { label: 'Out of stock', value: String(outCount), sub: 'Needs reorder', tone: 'text-danger' }];


  if(creatingBundle||bundleEditorProduct){
    return <BundleEditor key={bundleEditorProduct?.id ?? 'new-bundle'} initialProduct={bundleEditorProduct} catalog={list}
      onCancel={()=>{setCreatingBundle(false);setBundleEditorProduct(null);}}
      onSave={(draft,revision,originalRecipe)=>{
        const previousIds = new Set(list.map((item) => item.id));
        upsertBundlePreview(draft,revision,originalRecipe);
        const nextProducts = availableProducts();
        setList(nextProducts);
        const targetId = bundleEditorProduct?.id ?? nextProducts.find((item) => !previousIds.has(item.id))?.id;
        flashRow(targetId);
        setCreatingBundle(false);setBundleEditorProduct(null);
        toast.success(pl('Package saved'),{description:pl('Included products are saved. No stock or ledger posted.')});
      }}/>;
  }
  const productEditor = (
    <AddProductDialog presentation="page"
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open);
          if (!open) setEditingProduct(null);
        }}
        initialProduct={editingProduct}
        existingSerials={knownSerials}
        onSave={async (product, opening?: ProductOpeningMeta) => {
          if (editingProduct) {
            if (isSherErpLiveModeActive()) {
              const res = await persistSherErpProductUpdate(product);
              if (!res.ok) {
                const msg = res.message || pl('Could not update product on server.');
                toast.error(msg);
                throw new Error(msg);
              }
            }
            const stockAtSource=getProductImportPreviewSnapshot().products.find(item=>item.id===product.id)?.stock??product.stock;
            withSuppressedLiveWriteHooks(() => upsertProductPreview({...product,stock:stockAtSource}));
            setList((items) => items.map((item) => item.id === product.id ? product : item));
            setDetailsProduct((current) => current?.id === product.id ? product : current);
            toast.success(`${product.name} ${pl('updated')}`);
            flashRow(product.id);
          } else {
            const createdNow = Date.now();
            let finalProduct: Product = {
              ...product,
              createdAtMs: product.createdAtMs ?? createdNow,
              createdAt: product.createdAt ?? new Date(createdNow).toISOString(),
            };
            if (isSherErpLiveModeActive()) {
              const res = await persistSherErpProductCreate(product);
              if (!res.ok) {
                const msg = res.message || pl('Could not save product on server.');
                toast.error(msg);
                throw new Error(msg);
              }
              const realId = res.data?.id || res.data?.productId;
              if (realId) finalProduct = { ...finalProduct, id: realId };
            }
            setList((items) => [finalProduct, ...items]);
            if (finalProduct.kind !== 'Service' && finalProduct.stock > 0) {
              const today = new Date().toISOString().slice(0, 10);
              const lot: StockLot = {
                id: `lot-${finalProduct.id}-opening`,
                productId: finalProduct.id,
                label: 'Opening Stock',
                receivedAt: today,
                quantity: finalProduct.stock,
                available: finalProduct.stock,
                unitCost: finalProduct.purchasePrice,
                source: 'Opening',
                serials: opening?.serials.length ? opening.serials : undefined,
                batchNumber: opening?.batchNumber,
                manufactureDate: opening?.manufactureDate,
                expiryDate: opening?.expiryDate
              };
              const movement: StockMovement = {
                id: `mov-${finalProduct.id}-opening`,
                productId: finalProduct.id,
                date: today,
                type: 'Opening',
                quantity: finalProduct.stock,
                balance: finalProduct.stock,
                reference: 'Opening Stock',
                note: opening?.expiryDate ? `Opening lot · expiry ${opening.expiryDate}` : 'Opening balance'
              };
              withSuppressedLiveWriteHooks(() => upsertProductPreview(finalProduct,lot,movement));
              setLots((current) => [lot, ...current]);
              setMovements((current) => [movement, ...current]);
            } else {
              withSuppressedLiveWriteHooks(() => upsertProductPreview(finalProduct));
            }
            toast.success(`${finalProduct.name} ${pl('added')}`, { description: finalProduct.kind === 'Service' ? pl('Service product') : finalProduct.altUnit ? `1 ${finalProduct.altUnit.unit} = ${finalProduct.altUnit.factor} ${finalProduct.unit}` : undefined });
            flashRow(finalProduct.id);
          }
          setDialogOpen(false);
          setEditingProduct(null);
        }} />
  );
  if (dialogOpen) return productEditor;

  return (
    <div className="mx-auto max-w-[1440px] space-y-4">
      <PageHeader
        title="Products"
        titleBn="পণ্য তালিকা"
        description={
          view === 'list'
            ? pl('Stock, units and prices for everything you sell.')
            : view === 'lots'
              ? pl('See where current stock came from and what remains in each lot.')
              : view === 'history'
                ? pl('Audit purchases, sales, returns and manual stock adjustments.')
                : pl('Categories, units, brands and defaults used across the product module.')
        }
        actions={view === 'list' ? (
          <>
            <Button variant="outline" size="sm" onClick={() => downloadReport('hisabiq-products.csv',['Name','Bangla name','SKU','Category','Brand','Base unit','Stock (base unit)','Minimum stock (base unit)','Purchase price (base unit)','Selling price (base unit)','Active'],filtered.map(p => [p.name,p.nameBn ?? '',p.sku,p.category,p.brand ?? '',p.unit,p.stock,p.minStock,p.purchasePrice,p.sellPrice,p.active ? 'Yes' : 'No']))}>
              <Download className="size-4" /> {pl('Export')}
            </Button>
            <Button variant="outline" size="sm" onClick={() => setImportOpen(true)}>
              <Upload className="size-4" /> {pl('Import')}
            </Button>
            <Button variant="outline" size="sm" onClick={()=>{setBundleEditorProduct(null);setCreatingBundle(true);}}>
              <Plus className="size-4" /> {pl('Add package')}
            </Button>
            <Button size="sm" onClick={() => { setEditingProduct(null); setDialogOpen(true); }}>
              <Plus className="size-4" /> {pl('Add product')}
            </Button>
          </>
        ) : undefined} />
      

      <MotionTabList className="flex flex-nowrap gap-1 overflow-x-auto border-b border-border [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist">
        {([
          ['list', 'Product list', 'পণ্য তালিকা'],
          ['lots', 'Stock lots', 'স্টক লট'],
          ['history', 'Stock history', 'স্টক হিস্ট্রি'],
          ['settings', 'Product settings', 'পণ্য সেটিংস']
        ] as Array<[ProductView, string, string]>).map(([id, label, bn]) => (
          <button
            key={id}
            role="tab"
            aria-selected={view === id}
            tabIndex={view === id ? 0 : -1}
            onKeyDown={(event) => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
              const tabs = Array.from(event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? []);
              const current = tabs.indexOf(event.currentTarget);
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
                : (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
              event.preventDefault();
              tabs[next]?.focus();
              chooseView((['list', 'lots', 'history', 'settings'] as ProductView[])[next]);
            }}
            onClick={() => chooseView(id)}
            className={`flex shrink-0 items-baseline gap-1.5 px-2.5 py-2.5 text-[13px] font-medium ${view === id ? 'text-ink' : 'text-ink-500 hover:text-ink'}`}>
            {pl(label)} {showHelper&&<span className="font-bn text-[10.5px] font-normal text-ink-400">· {bn}</span>}
          <MotionTabIndicator active={view === id} /></button>
        ))}
      </MotionTabList>

      {view === 'list' && (
        <>
      <div className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
        {summary.map((s) =>
        <div key={s.label} className="rounded-xl border border-border bg-card px-3 py-2 sm:px-4 sm:py-3 shadow-card">
            <p className="text-[12.5px] text-ink-500">{pl(s.label)}</p>
            <p className={`mt-0.5 text-lg font-semibold ${s.tone ?? 'text-ink'}`}>{s.value}</p>
            <p className="text-[11px] text-ink-400">{pl(s.sub)}</p>
          </div>
        )}
      </div>

      <div className="rounded-xl border border-border bg-card shadow-card">
        <div data-products-filter-toolbar="" className="flex flex-wrap items-center gap-2 border-b border-border p-2 sm:p-3 xl:flex-nowrap xl:gap-2">
          <div className="relative w-full max-w-xs xl:w-[200px] xl:max-w-none xl:shrink-0 min-[1400px]:w-[245px] 2xl:w-[260px]">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 z-10 size-4 -translate-y-1/2 text-ink-400" aria-hidden="true" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={pl("Search name, বাংলা, SKU…")}
              aria-label={pl("Search products")}
              className="h-8 w-full rounded-md border border-border pl-8 pr-3 text-sm focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20" />
            
          </div>
          <div className="flex flex-wrap gap-1 xl:min-w-0 xl:flex-1 xl:flex-nowrap xl:overflow-x-auto xl:whitespace-nowrap scrollbar-thin">
            {availableProductCategories().map((c) =>
            <Button
              key={c}
              type="button"
              variant="ghost"
              size="sm"
              aria-pressed={category === c}
              onClick={() => setCategory(c)}
              className={`shrink-0 px-2 text-xs ${
              category === c ? 'bg-inverse text-white hover:bg-inverse hover:text-white' : 'text-ink-600 hover:bg-ink-50'}`
              }>
              
                {c==='All'?pl(c):c}
              </Button>
            )}
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2 xl:shrink-0 xl:flex-nowrap">
            <div className="flex rounded-md bg-ink-50 p-0.5" role="radiogroup" aria-label={pl("Stock filter")}>
              {(
              [
              ['all', 'All stock'],
              ['low', `Low (${lowCount})`],
              ['out', `Out (${outCount})`]] as
              [StockFilter, string][]).
              map(([id, label]) =>
              <Button
                key={id}
                type="button"
                variant="ghost"
                size="sm"
                role="radio"
                aria-checked={stockFilter === id}
                tabIndex={stockFilter === id ? 0 : -1}
                onKeyDown={(event) => {
                  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
                  const options: StockFilter[] = ['all', 'low', 'out'];
                  const current = options.indexOf(id);
                  const direction = ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : -1;
                  const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
                    : (current + direction + options.length) % options.length;
                  event.preventDefault();
                  setStockFilter(options[next]);
                  event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
                }}
                onClick={() => setStockFilter(id)}
                className={`text-xs ${stockFilter === id ? 'bg-card text-ink shadow-card' : 'text-ink-500'}`}>
                
                  {id==='all'?pl(label):`${pl(id==='low'?'Low':'Out')} (${id==='low'?lowCount:outCount})`}
                </Button>
              )}
            </div>
            <FloatingPanel
              label={pl('Filter products')}
              width={280}
              trigger={({ toggle, open }) => (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-products-filters-trigger=""
                  onClick={toggle}
                  aria-expanded={open}
                  className="h-8 gap-1.5 text-xs text-ink-600"
                >
                  <SlidersHorizontal className="size-3.5 text-ink-400" aria-hidden="true" />
                  <span>{language === 'Bangla' ? 'ফিল্টার' : 'Filters'}</span>
                  {activeFilterCount > 0 && (
                    <span className="rounded bg-teal-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-teal-700">
                      {activeFilterCount}
                    </span>
                  )}
                </Button>
              )}
            >
              {(close) => (
                <div data-products-filters-panel="" className="space-y-3 p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-ink">{language === 'Bangla' ? 'পণ্য ফিল্টার' : 'Filter products'}</span>
                    {activeFilterCount > 0 && (
                      <button
                        type="button"
                        onClick={() => { setCategory('All'); setBrandFilter('All'); setStockFilter('all'); }}
                        className="text-[11px] font-medium text-teal-700 hover:underline"
                      >
                        {language === 'Bangla' ? 'রিসেট' : 'Reset'}
                      </button>
                    )}
                  </div>
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-ink-500">{pl('Category')}</span>
                    <select
                      aria-label={pl('Category')}
                      value={category}
                      onChange={(e) => setCategory(e.target.value)}
                      className="h-8 w-full rounded-md border border-border bg-card px-2 text-xs text-ink"
                    >
                      {availableProductCategories().map((c) => (
                        <option key={c} value={c}>{c === 'All' ? pl('All') : c}</option>
                      ))}
                    </select>
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-ink-500">{language === 'Bangla' ? 'ব্র্যান্ড' : 'Brand'}</span>
                    <select
                      aria-label={language === 'Bangla' ? 'ব্র্যান্ড' : 'Brand'}
                      value={brandFilter}
                      onChange={(e) => setBrandFilter(e.target.value)}
                      className="h-8 w-full rounded-md border border-border bg-card px-2 text-xs text-ink"
                    >
                      {availableBrands.map((b) => (
                        <option key={b} value={b}>{b === 'All' ? (language === 'Bangla' ? 'সব ব্র্যান্ড' : 'All brands') : b}</option>
                      ))}
                    </select>
                  </label>
                  <div className="space-y-1">
                    <span className="text-[11px] font-medium text-ink-500">{pl('Status')}</span>
                    <div className="grid grid-cols-3 gap-1">
                      {([
                        ['all', 'All', 'সব'],
                        ['in', 'In stock', 'স্টকে আছে'],
                        ['low', 'Low', 'কম স্টক'],
                        ['out', 'Out', 'স্টক শেষ'],
                        ['active', 'Active', 'চালু'],
                        ['inactive', 'Inactive', 'বন্ধ'],
                      ] as Array<[StockFilter, string, string]>).map(([id, en, bn]) => (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setStockFilter(id)}
                          className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                            stockFilter === id
                              ? 'border-teal-600 bg-teal-50 text-teal-700'
                              : 'border-border bg-card text-ink-600 hover:bg-ink-50'
                          }`}
                        >
                          {language === 'Bangla' ? bn : en}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="flex justify-end border-t border-border pt-2">
                    <Button type="button" size="sm" variant="outline" onClick={close} className="h-7 text-xs">
                      {language === 'Bangla' ? 'বন্ধ করুন' : 'Done'}
                    </Button>
                  </div>
                </div>
              )}
            </FloatingPanel>
            <FloatingPanel
              label={language === 'Bangla' ? 'পণ্য সাজান' : 'Sort products'}
              width={236}
              trigger={({ toggle, open }) => (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-products-sort-trigger=""
                  onClick={toggle}
                  aria-expanded={open}
                  className="h-8 gap-1.5 text-xs text-ink-600"
                >
                  <ArrowUpDown className="size-3.5 text-ink-400" aria-hidden="true" />
                  <span className="max-w-[130px] truncate">
                    {language === 'Bangla' ? activeSortOption.labelBn : activeSortOption.label}
                  </span>
                  <ChevronDown className="size-3.5 text-ink-400" aria-hidden="true" />
                </Button>
              )}
            >
              {(close) => (
                <div data-products-sort-panel="" role="radiogroup" aria-label={language === 'Bangla' ? 'পণ্য সাজান' : 'Sort products'} className="p-1.5">
                  <p className="px-2 py-1 text-[11px] font-medium text-ink-500">
                    {language === 'Bangla' ? 'সাজানোর ধরন' : 'Sort by'}
                  </p>
                  {PRODUCT_SORT_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={sortBy === opt.id}
                      onClick={() => { setSortBy(opt.id); close(); }}
                      className={`flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors ${
                        sortBy === opt.id
                          ? 'bg-teal-50 font-medium text-teal-700'
                          : 'text-ink-700 hover:bg-ink-50'
                      }`}
                    >
                      <span className="truncate">{language === 'Bangla' ? opt.labelBn : opt.label}</span>
                      {sortBy === opt.id && <Check className="size-3.5 shrink-0 text-teal-600" aria-hidden="true" />}
                    </button>
                  ))}
                </div>
              )}
            </FloatingPanel>
            <ProductColumnPicker visible={visibleColumns} onToggle={toggleColumn} />
          </div>
        </div>

        <Table scrollRegionLabel={pl('Product list')}>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              {visibleColumns.index && <TableHead className="h-9 w-10 pl-4 text-xs">#</TableHead>}
              {visibleColumns.product && <TableHead className="h-9 text-xs">{pl("Product")}</TableHead>}
              {visibleColumns.category && <TableHead className="h-9 text-xs">{pl('Category')}</TableHead>}
              {visibleColumns.stock && <TableHead className="h-9 text-right text-xs">{pl('Stock')}</TableHead>}
              {visibleColumns.stockValue && <TableHead className="h-9 text-right text-xs" title={pl("Stock × purchase price")}>{pl("Stock value")}</TableHead>}
              {visibleColumns.unit && <TableHead className="h-9 text-xs">{pl('Unit')}</TableHead>}
              {visibleColumns.purchase && <TableHead className="h-9 text-right text-xs">{pl('Purchase')}</TableHead>}
              {visibleColumns.selling && <TableHead className="h-9 text-right text-xs">{pl('Selling')}</TableHead>}
              {visibleColumns.status && <TableHead className="h-9 text-xs">{pl('Status')}</TableHead>}
              <TableHead data-products-actions-heading="" className="sticky right-0 z-10 h-9 min-w-[80px] border-l border-border bg-card pr-2 text-right text-xs">{pl('Actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filtered.map((p, i) => {
              const projection = p.kind==='Bundle' ? (getBundleVersion(p.id) ? getBundleProjection(getBundleVersion(p.id)!,list,lots) : null) : null;
              const s = p.kind==='Bundle' ? (!p.active?'inactive':(projection?.availableSets ?? 0)>0?'in':'out') : stockStatus(p);
              const rowStockValue = bundleInventoryValue(p);
              return (
                <TableRow key={p.id} {...rowProps(p.id)} className="text-[13px]">
                  {visibleColumns.index && <TableCell className="py-2 pl-4 text-ink-400">{i + 1}.</TableCell>}
                  {visibleColumns.product &&
                  <TableCell className="py-2">
                    <div className="flex items-center gap-2.5">
                      <ProductThumb src={p.image} size={34} />
                      <div className="min-w-0">
                        <p className="truncate font-medium text-ink">{p.name}</p>
                        <p data-table-helper="" className="truncate text-[11px] text-ink-500">
                          {p.nameBn && <span className="font-bn">{p.nameBn}</span>}
                          {p.nameBn ? ' · ' : ''}{p.sku}
                        </p>
                      </div>
                    </div>
                  </TableCell>}
                  {visibleColumns.category && <TableCell className="py-2 text-ink-600">
                    {p.category}{p.brand && p.brand !== 'Generic / No brand' && <span data-table-helper="" className="block text-[11px] text-ink-400">{p.brand}</span>}
                  </TableCell>}
                  {visibleColumns.stock &&
                  <TableCell className={`py-2 text-right font-medium ${s === 'low' ? 'text-warning' : s === 'out' ? 'text-danger' : 'text-ink'}`}>
                    {p.kind === 'Service' ? '—' : p.kind==='Bundle' ? (projection?.availableSets??0)+' Set' : formatStock(p)}
                    {p.kind !== 'Service' && p.kind !== 'Bundle' && <span data-table-helper="" className="block text-[11px] font-normal text-ink-400">{pl("min")} {formatStock({ ...p, stock: p.minStock })}</span>}
                  </TableCell>}
                  {visibleColumns.stockValue &&
                  <TableCell className="py-2 text-right font-medium text-ink">
                    {p.kind === 'Service' || p.kind === 'Bundle' ? '—' : taka(rowStockValue, rowStockValue % 1 ? 2 : 0)}
                    {p.kind !== 'Service' && p.kind !== 'Bundle' && <span data-table-helper="" className="block text-[11px] font-normal text-ink-400">{pl("at purchase price")}</span>}
                  </TableCell>}
                  {visibleColumns.unit &&
                  <TableCell className="py-2 text-ink-600">
                    {p.altUnit ?
                    <span>
                        {p.altUnit.unit} / {p.unit}
                        <span data-table-helper="" className="block text-[11px] text-ink-400">1 {p.altUnit.unit} = {p.altUnit.factor} {p.unit}</span>
                        <span data-table-helper="" className="block text-[11px] text-teal-700">{pl("POS default:")} {p.stockViewUnit ?? p.altUnit.unit}</span>
                      </span> :

                    p.unit
                    }
                  </TableCell>}
                  {visibleColumns.purchase &&
                  <TableCell className="py-2 text-right text-ink-600">
                    {p.kind==='Bundle' ? '—' : taka(p.purchasePrice, p.purchasePrice % 1 ? 2 : 0)}
                  </TableCell>}
                  {visibleColumns.selling &&
                  <TableCell className="py-2 text-right font-medium text-ink">
                    {taka(p.sellPrice, p.sellPrice % 1 ? 2 : 0)}
                    <span className="font-normal text-ink-400">/{p.unit}</span>
                    {p.altUnit &&
                    <span data-table-helper="" className="block text-[11px] font-normal text-ink-500">
                        {taka(p.altUnit.price ?? p.sellPrice * p.altUnit.factor)}/{p.altUnit.unit}
                      </span>
                    }
                  </TableCell>}
                  {visibleColumns.status &&
                  <TableCell className="py-2">
                    <StatusBadge tone={statusMeta[s].tone} dot>{pl(statusMeta[s].label)}</StatusBadge>
                  </TableCell>}
                  <TableCell data-products-actions-cell="" className="sticky right-0 z-10 border-l border-border bg-card py-1.5 pr-2 text-right">
                    <ProductActions
                      product={p}
                      onView={() => setDetailsProduct(p)}
                      onEdit={() => { if(p.kind==='Bundle'){setBundleEditorProduct(p);setCreatingBundle(false);}else{setEditingProduct(p);setDialogOpen(true);} }}
                      onAdjust={() => setAdjustProduct(p)}
                      onAddLot={() => setLotProduct(p)}
                      onLots={() => openLots(p)}
                      onHistory={() => openHistory(p)}
                      onOffers={() => setOfferProduct(p)}
                      onDuplicate={() => {
                        const copy = {
                          ...p,
                          id: `p${Date.now()}`,
                          name: `${p.name} Copy`,
                          sku: `${p.sku}-COPY`,
                          stock: 0
                        };
                        if(p.kind==='Bundle'){
                          const recipe=getBundleVersion(p.id);
                          if(!recipe)return toast.error('Package recipe missing');
                          const draft={product:{...copy,kind:'Bundle' as const,unit:'Set' as const,stock:0,minStock:0,purchasePrice:0},components:recipe.components};
                          try{upsertBundlePreview(draft,null);setList(availableProducts());}catch(error){return toast.error(error instanceof Error?error.message:'Could not copy package');}
                        }else setList((items) => [copy, ...items]);
                        toast.success(`${p.name} ${pl('duplicated')}`, { description: pl('Product settings copied with zero opening stock.') });
                      }}
                      onToggle={() => {
                        const nextActive = !p.active;
                        setList((items) => items.map((item) => item.id === p.id ? { ...item, active: nextActive } : item));
                        if (isSherErpLiveModeActive()) {
                          void setSherErpProductStatus(p.id, nextActive ? 'Active' : 'Inactive');
                        }
                      }}
                      onDelete={()=>recoveryDelete.request({kind:'product',id:p.id,label:p.name,revision:JSON.stringify({id:p.id,product:getProductImportPreviewSnapshot().products.find(item=>item.id===p.id),versions:getProductImportPreviewSnapshot().bundleVersions.filter(v=>v.bundleProductId===p.id)}),onDeleted:()=>setList(availableProducts())})}
                    />
                  </TableCell>
                </TableRow>);

            })}
          </TableBody>
        </Table>

        {filtered.length === 0 && (
          <FeedbackState
            compact
            kind={list.length === 0 ? 'empty' : 'no-results'}
            title={list.length === 0 ? pl('No products yet') : pl('No products match')}
            titleBn={list.length === 0 ? 'প্রথম পণ্য যোগ করুন বা এক্সেল থেকে আমদানি করুন।' : 'অন্য নামে খুঁজুন বা ফিল্টার মুছুন।'}
            action={list.length === 0
              ? { label: pl('Add product'), onClick: () => { setEditingProduct(null); setDialogOpen(true); } }
              : { label: pl('Clear filters'), onClick: () => { setQuery(''); setCategory('All'); setBrandFilter('All'); setStockFilter('all'); } }}
            secondaryAction={list.length === 0
              ? { label: pl('Import'), onClick: () => setImportOpen(true) }
              : undefined}
          />
        )}

        <div className="flex items-center justify-between border-t border-border px-4 py-2.5 text-xs text-ink-500">
          <span>
            {pl('Showing')} {filtered.length} / {list.length} {pl('products')}
          </span>
          <span>{pl('Prices include VAT where applicable')}</span>
        </div>
      </div>

        </>
      )}

      {view === 'lots' && (
        <StockLotsView
          products={list}
          lots={lots}
          productFilter={inventoryProductFilter}
          onProductFilter={setInventoryProductFilter}
          onAdjust={setAdjustProduct}
          onCorrectLotCost={(lot, unitCost, reason) => {
            setLots(current => current.map(item => (item.id === lot.id ? { ...item, unitCost } : item)));
            if (isSherErpLiveModeActive()) {
              void correctSherErpLotCost({ lotId: lot.id, unitCost, reason }).then(res => {
                if (res.ok) toast.success(pl('Lot cost updated'));
                else toast.error(res.message || pl('Could not update lot cost'));
              });
            } else {
              toast.success(pl('Lot cost updated'));
            }
          }}
        />
      )}

      {view === 'history' && (
        <StockHistoryView
          products={list}
          movements={movements}
          productFilter={inventoryProductFilter}
          onProductFilter={setInventoryProductFilter}
        />
      )}

      {view === 'settings' && (
        <div className="overflow-hidden rounded-xl border border-border bg-card shadow-card">
          <ProductSettings />
        </div>
      )}

      <ImportWizard target="product" open={importOpen} onClose={()=>setImportOpen(false)}
        prepareRows={(rows)=>{
          const cleaned=rows.map(row=>({...row,issues:row.issues.filter(issue=>issue.field!=='product')}));
          const resolved=resolveProductDecisions(cleaned,availableProducts());
          const validation=planProductImport(resolved,availableProducts(),availableStockLots(),{
            sessionId:'product-review',today:new Date(Date.now()+21600000).toISOString().slice(0,10),
            baseRevision:getProductImportPreviewSnapshot().revision
          });
          return resolved.map(row=>({...row,issues:[...row.issues,...validation.issues.filter(issue=>
            issue.sourceRow===row.sourceRow&&issue.field==='product')]}));
        }}
        onApply={async(rows,sessionId)=>{
          const snapshot=getProductImportPreviewSnapshot();
          const plan=planProductImport(rows,availableProducts(),availableStockLots(),{
            sessionId,today:new Date(Date.now()+21600000).toISOString().slice(0,10),baseRevision:snapshot.revision
          });
          if(plan.issues.some(issue=>issue.severity==='error')){
            const problems=plan.issues.filter(issue=>issue.severity==='error');
            throw new Error(problems.slice(0,3).map(issue=>'Row '+issue.sourceRow+': '+issue.message).join(' • ')+
              (problems.length>3?' ('+problems.length+' errors total)':''));
          }
          const result=commitProductImportPreview(plan);
          setList(availableProducts());
          setLots(availableStockLots());
          setMovements(availableStockMovements());
          return result;
        }}/>


      <Dialog open={Boolean(deleteBundleTarget)} onOpenChange={open=>{if(!open)setDeleteBundleTarget(null);}}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{pl('Delete package')}</DialogTitle>
            <DialogDescription>{pl('Delete unsold package? This cannot be undone.')}</DialogDescription>
          </DialogHeader>
          {recoveryDelete.dialog}
      {deleteBundleTarget && <p className="text-sm font-medium text-ink">{deleteBundleTarget.name} · {deleteBundleTarget.sku}</p>}
          <DialogFooter>
            <Button variant="outline" onClick={()=>setDeleteBundleTarget(null)}>{pl('Cancel')}</Button>
            <Button onClick={()=>{
              if(!deleteBundleTarget)return;
              try{
                deleteBundlePreview(deleteBundleTarget.id);
                setList(availableProducts());
                setDetailsProduct(current=>current?.id===deleteBundleTarget.id?null:current);
                toast.success(pl('Package deleted'));
                setDeleteBundleTarget(null);
              }catch(error){toast.error(error instanceof Error?error.message:pl('Could not delete package'));}
            }}>{pl('Delete package')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ProductDetailsDialog
        product={detailsProduct}
        lots={lots}
        offers={offers}
        movements={movements}
        open={Boolean(detailsProduct)}
        onOpenChange={(open) => { if (!open) setDetailsProduct(null); }}
        onAdjust={(product) => { setDetailsProduct(null); setAdjustProduct(product); }}
        onAddLot={(product) => { setDetailsProduct(null); setLotProduct(product); }}
        onManageOffers={(product) => { setDetailsProduct(null); setOfferProduct(product); }}
      />

      <StockAdjustmentDialog
        product={adjustProduct}
        open={Boolean(adjustProduct)}
        onOpenChange={(open) => { if (!open) setAdjustProduct(null); }}
        onSave={(result) => {
          if (adjustProduct) {
            applyAdjustment(adjustProduct, result);
            flashRow(adjustProduct.id);
          }
        }}
      />

      <StockLotDialog
        product={lotProduct}
        existingLots={lots}
        soldSerials={soldSerials}
        open={Boolean(lotProduct)}
        onOpenChange={(open) => { if (!open) setLotProduct(null); }}
        onSave={(lot) => { if (lotProduct) addLot(lotProduct, lot); }}
      />

      <ManageOffersDialog
        product={offerProduct}
        offers={offers}
        open={Boolean(offerProduct)}
        onOpenChange={(open) => { if (!open) setOfferProduct(null); }}
        onSaveOffers={(next) => { if (offerProduct) saveProductOffers(offerProduct, next); }}
      />
      
    </div>);

}
