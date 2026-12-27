import {unitSymbol} from '../../data/productUnits';
import {NumericInput} from '../NumericInput';
import {AppSelect} from '../AppSelect';
import {AnimatedSegmentedSwitch} from '../layout/AnimatedSegmentedSwitch';
import {productUnitFactor} from '../../utils/unitChain';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, Reorder, useDragControls, useReducedMotion } from 'framer-motion';
import { AlertTriangle, Eye, GripVertical, Minus, Plus, ScanLine, SlidersHorizontal, X } from 'lucide-react';
import { ProductCombobox } from './ProductCombobox';
import { TileQuantityControl } from './TileQuantityControl';
import { CompoundQuantityInput } from '../transactions/CompoundQuantityInput';
import {MultiUnitQuantityInput} from '../transactions/MultiUnitQuantityInput';
import {saleLineBaseQty,saleLineTotal,saleLineQuantities} from '../../utils/posMultiUnit';
import { ProductThumb } from '../ProductThumb';
import { SerialPickerDialog } from './SerialPickerDialog';
import { StockShortageDialog } from './StockShortageDialog';
import { PosLineEditSheet, type BundleComponentRowInfo, type PosLotOption } from './PosLineEditSheet';
import type { CartLine } from '../../hooks/usePosCart';
import type { Product } from '../../types/erp';
import { formatStock, stockStatus, unitsFor } from '../../utils/units';
import { formatNumber, taka } from '../../utils/currency';
import { normalizeCompoundQuantity } from '../../utils/posQuantity';
import { stockLots } from '../../data/productInventory';
import { salesInvoices } from '../../data/sales';
import { availableSerials, productStockBreakdown, requiredSerialCount } from '../../utils/productFeatures';
import { quantityFromBaseStock } from '../../utils/posStock';
import {allocatePosStock} from '../../vendor/vendorStock';
import { useUiCopy } from '../../i18n/useUiCopy';
import { usePreviewCatalog } from '../../bundles/usePreviewCatalog';
import { getBundleVersion } from '../../data/productImportPreviewStore';
import { availableStockLots } from '../../data/erpDemoStore';
import { getBundleProjection } from '../../bundles/bundleProjection';
import { priceBundleComponents } from '../../bundles/bundlePricing';
import { expandCartStockDemand } from '../../bundles/bundleCart';
import {planComponentFulfillment,maxAffordableBundleSets,componentSourceKey} from '../../bundles/bundleFulfillment';
import {resolveLotSalePrice, resolvePosLotPickerState} from '../../utils/lotSellingPrice';
import { normalizeLotSellingPriceMode } from '../../utils/lotPricing';
import { useTenantSettings } from '../../settings/TenantSettingsProvider';
import type { PosEditTab } from '../../utils/posCheckoutValidation';

type CartTableProps = {
  lines: CartLine[];
  lastAdded: string | null;
  lastAddedViaKeyboard?: boolean;
  onAdd: (p: Product, meta?: { viaKeyboard?: boolean }) => void;
  onCreateProduct?: (query?: string) => void;
  onUpdate: (key: string, patch: Partial<Pick<CartLine, 'qty' | 'secondaryQty' | 'unitQuantities' | 'unit' | 'price' | 'lotId' | 'serials' | 'stockSource' | 'bundleSources' | 'bundleSerials' | 'tileRequest' | 'tileSnapshot'>>) => void;
  onSplitByLots?: (key: string) => void;
  onRemove: (key: string) => void;
  onReorder: (orderedKeys: string[]) => void;
  onMove: (key: string, delta: number) => void;
  searchRef: React.RefObject<HTMLInputElement>;
  editingLineKey?: string | null;
  editingInitialTab?: PosEditTab;
  onEditLine?: (key: string | null, tab?: PosEditTab) => void;
  errorLineKey?: string | null;
};

const defaultGrid = 'grid min-w-0 grid-cols-[44px_minmax(130px,1fr)_160px_96px_164px_108px_28px] items-center gap-1.5';
const tileGrid = 'grid min-w-0 grid-cols-[44px_minmax(140px,1fr)_224px_96px_152px_104px_28px] items-center gap-1.5';

const cellInput =
'h-9 w-full rounded-md border border-transparent bg-transparent px-2 text-right text-sm text-ink hover:border-border focus:border-teal-500 focus:bg-card focus:outline-none focus:ring-2 focus:ring-teal-500/20';

const HOLD_DRAG_MS = 220;
const HOLD_SCROLL_CANCEL_PX = 8;

/** Starts Framer Motion Reorder drag after a 220ms hold on non-interactive row areas (cancels if user scrolls). */
function useHoldReorderStarter(
  controls: ReturnType<typeof useDragControls>,
  enabled: boolean,
) {
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => { cleanupRef.current?.(); }, []);

  return useCallback((event: React.PointerEvent) => {
    if (!enabled) return;
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    const target = event.target as HTMLElement | null;
    if (
      target?.closest('input, select, textarea, a, [data-no-hold-drag]') ||
      (target?.closest('button') && !target.closest('button[data-hold-drag-ok]'))
    ) {
      return;
    }

    cleanupRef.current?.();
    const nativeEvent = event.nativeEvent;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    let timerId: number | null = null;

    const cancel = () => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      cleanupRef.current = null;
    };

    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      if (Math.abs(e.clientX - startX) > HOLD_SCROLL_CANCEL_PX || Math.abs(e.clientY - startY) > HOLD_SCROLL_CANCEL_PX) {
        cancel();
      }
    };

    const onEnd = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      cancel();
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
    cleanupRef.current = cancel;

    timerId = window.setTimeout(() => {
      timerId = null;
      cancel();
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        try { navigator.vibrate(18); } catch { /* ignore */ }
      }
      controls.start(nativeEvent);
    }, HOLD_DRAG_MS);
  }, [controls, enabled]);
}

/** Previous desktop/tablet Framer Motion Reorder row with clean floating shadow (no border ring). */
function SortableCartRow({
  line, index, count, onMove, rowGrid, justAdded, children
}: {
  line: CartLine;
  index: number;
  count: number;
  onMove: (key: string, delta: number) => void;
  rowGrid: string;
  justAdded: boolean;
  children: React.ReactNode;
}) {
  const controls = useDragControls();
  const reduceMotion = useReducedMotion();
  const { text } = useUiCopy();
  const [isDragging, setIsDragging] = useState(false);
  const startHoldDrag = useHoldReorderStarter(controls, count > 1);

  return (
    <Reorder.Item
      as="div"
      value={line.key}
      dragControls={controls}
      dragListener={false}
      dragMomentum={false}
      onDragStart={() => setIsDragging(true)}
      onDragEnd={() => setIsDragging(false)}
      onPointerDown={startHoldDrag}
      data-testid="pos-cart-row"
      data-cart-row="sale"
      data-compound={productUnitFactor(line.product, line.unit) > 1}
      data-line-key={line.key}
      data-dragging={isDragging ? 'true' : 'false'}
      data-pos-just-added={justAdded ? 'true' : undefined}
      className={`${rowGrid} relative bg-card px-3.5 py-1.5`}
      initial={reduceMotion ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={reduceMotion ? { opacity: 1 } : { opacity: 0, height: 0 }}
      transition={{ duration: reduceMotion ? 0 : 0.16, layout: { duration: reduceMotion ? 0 : 0.16 } }}
      data-cart-motion={reduceMotion ? 'reduced' : 'normal'}
      whileDrag={{ zIndex: 20, boxShadow: '0 4px 16px rgb(var(--shadow-rgb) / 0.13)' }}
    >
      <div className="flex items-center justify-start gap-0.5">
        <span className="min-w-[16px] text-left text-xs font-medium tabular-nums text-ink-400">{index + 1}.</span>
        <button
          type="button"
          data-testid="pos-drag-handle"
          aria-label={text(`Reorder ${line.product.name}, position ${index + 1} of ${count}`, `${line.product.name} এর ক্রম বদলান, ${count}টির মধ্যে ${index + 1}`)}
          aria-keyshortcuts="ArrowUp ArrowDown"
          title={text('Drag to reorder · use ↑/↓ keys', 'টেনে ক্রম বদলান · ↑/↓ ব্যবহার করুন')}
          onPointerDown={(event) => {
            event.stopPropagation();
            controls.start(event);
          }}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
            event.preventDefault();
            event.stopPropagation();
            onMove(line.key, event.key === 'ArrowUp' ? -1 : 1);
          }}
          style={{ touchAction: 'none' }}
          className="flex size-6 shrink-0 cursor-grab items-center justify-center rounded-md text-ink-400 hover:bg-ink-50 hover:text-teal-700 active:cursor-grabbing focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-500"
        >
          <GripVertical className="size-4" aria-hidden="true" />
        </button>
      </div>
      {children}
    </Reorder.Item>
  );
}

/** Mobile handheld 2-line cart row sharing the exact same border-free Framer Motion floating-shadow drag. */
function SortableMobileCartRow({
  line, index, count, onMove, isEditing, isError, justAdded, suppressClickRef, children
}: {
  line: CartLine;
  index: number;
  count: number;
  onMove: (key: string, delta: number) => void;
  isEditing: boolean;
  isError: boolean;
  justAdded: boolean;
  suppressClickRef: React.MutableRefObject<boolean>;
  children: React.ReactNode;
}) {
  const controls = useDragControls();
  const reduceMotion = useReducedMotion();
  const { text } = useUiCopy();
  const [isDragging, setIsDragging] = useState(false);
  const startHoldDrag = useHoldReorderStarter(controls, count > 1);

  return (
    <Reorder.Item
      as="div"
      value={line.key}
      dragControls={controls}
      dragListener={false}
      dragMomentum={false}
      onDragStart={() => {
        suppressClickRef.current = true;
        setIsDragging(true);
      }}
      onDragEnd={() => {
        setIsDragging(false);
        window.setTimeout(() => { suppressClickRef.current = false; }, 60);
      }}
      onPointerDown={startHoldDrag}
      data-testid="pos-mobile-cart-row"
      data-line-key={line.key}
      data-dragging={isDragging ? 'true' : 'false'}
      data-editing={isEditing ? 'true' : undefined}
      data-error-line={isError ? 'true' : undefined}
      data-pos-just-added={justAdded ? 'true' : undefined}
      data-cart-motion={reduceMotion ? 'reduced' : 'normal'}
      initial={reduceMotion ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={reduceMotion ? { opacity: 1 } : { opacity: 0, height: 0 }}
      transition={{ duration: reduceMotion ? 0 : 0.16, layout: { duration: reduceMotion ? 0 : 0.16 } }}
      whileDrag={{ zIndex: 20, boxShadow: '0 4px 16px rgb(var(--shadow-rgb) / 0.13)' }}
      className={`relative select-none px-2.5 py-2 ${
        isEditing
          ? 'bg-teal-50/50 ring-1 ring-inset ring-teal-500'
          : isError
            ? 'bg-danger-bg/50 ring-1 ring-inset ring-danger'
            : 'bg-card active:bg-ink-50/70'
      }`}
    >
      <div className="flex items-start gap-1.5">
        <button
          type="button"
          data-testid="pos-drag-handle"
          aria-label={text(
            `Reorder ${line.product.name}, position ${index + 1} of ${count}`,
            `${line.product.name} এর ক্রম বদলান, ${count}টির মধ্যে ${index + 1}`,
          )}
          onPointerDown={(event) => {
            event.stopPropagation();
            controls.start(event);
          }}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
            e.preventDefault();
            e.stopPropagation();
            onMove(line.key, e.key === 'ArrowUp' ? -1 : 1);
          }}
          style={{ touchAction: 'none' }}
          className="hisabiq-pos-pressable mt-0.5 flex h-8 shrink-0 cursor-grab touch-none items-center gap-0.5 rounded-md px-1 text-ink-400 hover:bg-ink-50 hover:text-teal-700 active:cursor-grabbing motion-reduce:active:scale-100"
        >
          <span className="min-w-[14px] text-left text-[11px] font-semibold tabular-nums">{index + 1}</span>
          <GripVertical className="size-3.5" aria-hidden="true" />
        </button>
        {children}
      </div>
    </Reorder.Item>
  );
}

export function CartTable({
  lines,
  lastAdded,
  lastAddedViaKeyboard = false,
  onAdd,
  onCreateProduct,
  onUpdate,
  onSplitByLots,
  onRemove,
  onReorder,
  onMove,
  searchRef,
  editingLineKey: controlledEditingKey,
  editingInitialTab,
  onEditLine,
  errorLineKey,
}: CartTableProps) {
  const { word, text, language } = useUiCopy();
  const catalog=usePreviewCatalog();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [cartOverflows, setCartOverflows] = useState(false);
  useEffect(() => {
    const cart = scrollRef.current;
    if (!cart) return;
    const measure = () => setCartOverflows(cart.scrollWidth > cart.clientWidth + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(cart);
    for (const child of cart.children) observer.observe(child);
    measure();
    return () => observer.disconnect();
  }, [lines]);
  const qtyRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const secondaryQtyRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const [revealedPurchase, setRevealedPurchase] = useState<string | null>(null);
  const [hoveredPurchase, setHoveredPurchase] = useState<string | null>(null);
  useEffect(() => {
    if (!revealedPurchase) return;
    const timer = window.setTimeout(() => setRevealedPurchase(null), 1500);
    return () => window.clearTimeout(timer);
  }, [revealedPurchase]);
  const [isHandheld, setIsHandheld] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 767px)').matches : false,
  );
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(max-width: 767px)');
    const sync = () => setIsHandheld(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);
  const { state: tenantSettings } = useTenantSettings();
  const lotPricingMode = normalizeLotSellingPriceMode(tenantSettings.sections.products.lotSellingPriceMode);
  const [internalEditingKey, setInternalEditingKey] = useState<string | null>(null);
  const [internalEditingTab, setInternalEditingTab] = useState<PosEditTab | undefined>(undefined);
  const editingLineKey = controlledEditingKey !== undefined ? controlledEditingKey : internalEditingKey;
  const activeEditingTab = controlledEditingKey !== undefined ? editingInitialTab : internalEditingTab;
  const setEditingLine = useCallback((key: string | null, tab?: PosEditTab) => {
    if (onEditLine) onEditLine(key, tab);
    else {
      setInternalEditingKey(key);
      setInternalEditingTab(tab);
    }
  }, [onEditLine]);
  const handleCloseEditSheet = useCallback(() => setEditingLine(null), [setEditingLine]);
  const lineKeys = useMemo(() => lines.map((l) => l.key), [lines]);
  const suppressClickRef = useRef(false);

  const [serialLine, setSerialLine] = useState<CartLine | null>(null);
  const [shortageLine, setShortageLine] = useState<CartLine | null>(null);
  const [shortageComponent,setShortageComponent]=useState<{lineKey:string;productId:string}|null>(null);
  const [serialComponent,setSerialComponent]=useState<{lineKey:string;productId:string}|null>(null);
  const soldSerials = useMemo(() => salesInvoices.flatMap((invoice) => invoice.lines.flatMap((line) => line.serials ?? [])), []);
  const bundleDemand=expandCartStockDemand(lines,catalog,(id,revision)=>getBundleVersion(id,revision));
  const sources=Object.fromEntries(lines.flatMap(l=>l.product.kind==='Bundle'
    ?Object.entries(l.bundleSources??{}).map(([productId,source])=>[componentSourceKey(l.key,productId),source])
    :l.stockSource?[[componentSourceKey(l.key,l.product.id),l.stockSource]]:[]));
  const serials=Object.fromEntries(lines.flatMap(l=>l.product.kind==='Bundle'
    ?Object.entries(l.bundleSerials??{}).map(([productId,values])=>[componentSourceKey(l.key,productId),values])
    :l.serials.length?[[componentSourceKey(l.key,l.product.id),l.serials]]:[]));
  const componentPlan=planComponentFulfillment(bundleDemand.demands,catalog,availableStockLots(),
    {sources,serials,soldSerials});
  const allocations=allocatePosStock(lines.filter(l=>l.product.kind!=='Bundle').map(l=>({key:l.key,product:l.product,
   requestedBaseQty:saleLineBaseQty(l),choice:l.stockSource})),stockLots);

  useEffect(() => {
    if (lastAdded && (!isHandheld || lastAddedViaKeyboard)) {
      const el = qtyRefs.current[lastAdded];
      el?.focus();
      el?.select();
    }
  }, [lastAdded, lines.length, isHandheld, lastAddedViaKeyboard]);

  const backToSearch = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      searchRef.current?.focus();
    }
  };
  const commitSecondary = (line: CartLine, focusSearch: boolean) => {
    const factor = productUnitFactor(line.product,line.unit)||1;
    onUpdate(line.key, normalizeCompoundQuantity(line.qty, line.secondaryQty, factor));
    if (focusSearch) searchRef.current?.focus();
  };

  const activeGrid = lines.some((line) => line.product.tileSpec?.enabled) ? tileGrid : defaultGrid;

  const editingLineIndex = editingLineKey ? lines.findIndex((l) => l.key === editingLineKey) : -1;
  const editingLine = editingLineIndex >= 0 ? lines[editingLineIndex] : null;
  const editingLineMeta = useMemo(() => {
    if (!editingLine) return null;
    const factor = productUnitFactor(editingLine.product, editingLine.unit) || 1;
    const baseQty = saleLineBaseQty(editingLine);
    const liveLots = availableStockLots();
    const lotPrice =
      editingLine.product.kind !== 'Service' && editingLine.product.kind !== 'Bundle'
        ? resolveLotSalePrice(editingLine.product, editingLine.unit, baseQty, liveLots, undefined, { mode: lotPricingMode, preferredLotId: editingLine.lotId ?? null })
        : null;
    const lotPicker =
      lotPricingMode === 'per_lot_price'
        ? resolvePosLotPickerState(editingLine.product, editingLine.unit, baseQty, liveLots, undefined, {
            mode: lotPricingMode,
            preferredLotId: editingLine.lotId ?? null,
          })
        : null;
    const lotOptions: PosLotOption[] | undefined = lotPicker?.visible ? lotPicker.options : undefined;
    const recipe =
      editingLine.product.kind === 'Bundle' && editingLine.bundleRevision
        ? getBundleVersion(editingLine.product.id, editingLine.bundleRevision)
        : undefined;
    const bundleCost = recipe
      ? priceBundleComponents(recipe.components, catalog, availableStockLots(), editingLine.product.sellPrice)
      : null;
    const purchasePrice =
      editingLine.product.kind === 'Bundle'
        ? bundleCost?.componentPurchaseCost ?? 0
        : factor > 1
          ? editingLine.product.purchasePrice * factor
          : editingLine.product.purchasePrice;
    const shortageBaseQty =
      editingLine.product.kind === 'Bundle'
        ? 0
        : Math.max(0, baseQty - (allocations.find((a) => a.key === editingLine.key)?.ownBaseQty ?? 0));
    const bundleComponents: BundleComponentRowInfo[] | undefined =
      editingLine.product.kind === 'Bundle' && recipe
        ? recipe.components.map((child) => {
            const item = catalog.find((p) => p.id === child.productId);
            const row = componentPlan.rows.find(
              (r) => r.sourceLineKey === editingLine.key && r.componentProductId === child.productId,
            );
            const source = editingLine.bundleSources?.[child.productId];
            return {
              productId: child.productId,
              name: item?.name ?? child.productId,
              unit: item?.unit ?? '',
              totalQty: child.baseQty * (Number(editingLine.qty) || 0),
              ownBaseQty: row?.ownBaseQty ?? 0,
              shortageBaseQty: row?.shortageBaseQty ?? 0,
              serialRequired: item?.serialTracking === 'Required',
              serialOptional: item?.serialTracking === 'Optional',
              selectedSerials: editingLine.bundleSerials?.[child.productId] ?? [],
              sourceLabel:
                source?.mode === 'Vendor'
                  ? source.vendorName + (source.unitCost === null ? text(' · Price pending', ' · দাম পরে') : '')
                  : source?.mode === 'Negative'
                    ? text('Negative Sale', 'নেগেটিভ বিক্রি')
                    : undefined,
            };
          })
        : undefined;
    return {
      purchasePrice,
      shortageBaseQty,
      lotPriceMixed: Boolean(lotPicker?.highlightConflict && lotPrice?.mixed),
      lotOptions,
      bundleComponents,
    };
  }, [editingLine, allocations, catalog, componentPlan.rows, text, lotPricingMode]);

  const stepMobileLineQty = (line: CartLine, delta: number) => {
    const current = parseFloat(line.qty) || 0;
    const next = Math.max(0, Math.round((current + delta) * 1000) / 1000);
    if (next <= 0) {
      onRemove(line.key);
      return;
    }
    if (line.unitQuantities) {
      onUpdate(line.key, {
        qty: String(next),
        unitQuantities: { ...line.unitQuantities, [line.unit]: String(next) },
      });
    } else {
      onUpdate(line.key, { qty: String(next) });
    }
  };

  return (
    <div className="relative min-w-0 overflow-hidden rounded-xl border border-border bg-card shadow-card">
    <div ref={scrollRef} data-cart-kind="sale" role="region" aria-label={text('Sale products', 'বিক্রির পণ্য')}
      tabIndex={cartOverflows && !isHandheld ? 0 : undefined}
      className={isHandheld
        ? ''
        : 'overflow-x-auto focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'}>
      {isHandheld ? (
        <div data-pos-mobile-cart="" data-testid="pos-cart" className="divide-y divide-border">
          {lines.length > 0 && (
            <div className="flex items-center justify-between gap-2 bg-ink-50/60 px-3 py-1.5 text-[11px] text-ink-500">
              <span className="font-medium text-ink-700">
                {text(`${lines.length} ${lines.length === 1 ? 'item' : 'items'} in cart`, `কার্টে ${lines.length}টি পণ্য`)}
              </span>
              <span className="truncate">
                {lines.length > 1
                  ? text('Tap to edit · Hold to reorder', 'এডিট করতে ট্যাপ · ধরে সাজান')
                  : text('Tap row to edit price/unit', 'দাম বা একক বদলাতে ট্যাপ করুন')}
              </span>
            </div>
          )}

          <Reorder.Group as="div" axis="y" values={lineKeys} onReorder={onReorder} className="divide-y divide-border">
          <AnimatePresence initial={false}>
          {lines.map((l, i) => {
            const baseQty = saleLineBaseQty(l);
            const lineTotal = saleLineTotal(l);
            const factor = productUnitFactor(l.product, l.unit) || 1;
            const shortage =
              l.product.kind === 'Bundle'
                ? 0
                : Math.max(0, baseQty - (allocations.find((a) => a.key === l.key)?.ownBaseQty ?? 0));
            const isTile = Boolean(l.product.tileSpec?.enabled && l.tileSnapshot);
            const isMultiUnit = Boolean(l.product.unitRelations && l.product.unitRelations.length > 1);
            const serialNeedsAction =
              l.product.serialTracking &&
              l.product.serialTracking !== 'Off' &&
              ((l.product.serialTracking === 'Required' &&
                l.serials.length !== requiredSerialCount(l.product, baseQty)) ||
                l.serials.length > Math.ceil(baseQty));
            const qtyLabel = isTile && l.tileSnapshot
              ? `${l.tileSnapshot.boxes} ${l.tileSnapshot.boxUnitName}${l.tileSnapshot.extraPieces ? ` +${l.tileSnapshot.extraPieces}` : ''}`
              : factor > 1 && Number(l.secondaryQty) > 0
                ? `${l.qty} ${unitSymbol(l.unit)} + ${l.secondaryQty} ${unitSymbol(l.product.unit)}`
                : `${l.qty} ${unitSymbol(l.unit)}`;

            const recipe = l.product.kind === 'Bundle' && l.bundleRevision ? getBundleVersion(l.product.id, l.bundleRevision) : undefined;
            const bundleAvailable = recipe ? getBundleProjection(recipe, catalog, availableStockLots()).availableSets : 0;
            const status = stockStatus(l.product);
            const sellableStock = l.product.expiry?.enabled ? productStockBreakdown(l.product, stockLots).sellable : l.product.stock;
            const stockTone =
              l.product.kind === 'Service'
                ? 'bg-ink-100 text-ink-600'
                : l.product.kind === 'Bundle'
                  ? bundleAvailable <= 0
                    ? 'bg-danger-bg text-danger'
                    : 'bg-teal-50 text-teal-700'
                  : (l.product.expiry?.enabled ? sellableStock <= 0 : status === 'out') || shortage > 0
                    ? 'bg-danger-bg text-danger'
                    : (l.product.expiry?.enabled ? sellableStock <= l.product.minStock : status === 'low')
                      ? 'bg-warning-bg text-warning'
                      : 'bg-success-bg text-success';
            const stockLabel =
              l.product.kind === 'Service'
                ? word('service')
                : l.product.kind === 'Bundle'
                  ? `${bundleAvailable} Set`
                  : l.product.expiry?.enabled
                    ? `${word('sellable')}: ${formatStock({ ...l.product, stock: sellableStock })}`
                    : `${word('stock')}: ${formatStock(l.product)}`;
            const detailPart = isTile && l.tileSnapshot
              ? `${l.tileSnapshot.displaySqft} Sqft · ${l.tileSnapshot.length}×${l.tileSnapshot.width}${l.tileSnapshot.dimensionUnit === 'in' ? '"' : ''}`
              : l.product.category || (l.product.sku ?? '');

            return (
              <SortableMobileCartRow
                key={l.key}
                line={l}
                index={i}
                count={lines.length}
                onMove={onMove}
                isEditing={editingLineKey === l.key}
                isError={errorLineKey === l.key}
                justAdded={lastAdded === l.key}
                suppressClickRef={suppressClickRef}
              >
                  {/* Compact 2-line info-rich product identity & controls (no Bangla name on phone row) */}
                  <div className="min-w-0 flex-1">
                    <button
                      type="button"
                      data-hold-drag-ok=""
                      data-pos-mobile-row-edit=""
                      aria-label={text(`Edit ${l.product.name}`, `${l.product.name} সম্পাদনা`)}
                      onClick={() => {
                        if (suppressClickRef.current) return;
                        setEditingLine(l.key);
                      }}
                      className="flex w-full select-none items-center justify-between gap-2 rounded-md text-left leading-tight outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
                    >
                      <span className="truncate text-[13px] font-semibold leading-tight text-ink">
                        {l.product.name}
                      </span>
                      <span
                        data-pos-line-total=""
                        className="shrink-0 text-[13.5px] font-bold tabular-nums text-ink"
                      >
                        ৳{formatNumber(lineTotal, lineTotal % 1 ? 2 : 0)}
                      </span>
                    </button>

                    <div className="mt-1 flex items-center justify-between gap-2">
                      <button
                        type="button"
                        data-hold-drag-ok=""
                        data-pos-mobile-row-meta=""
                        onClick={() => {
                          if (suppressClickRef.current) return;
                          setEditingLine(l.key);
                        }}
                        className="flex min-w-0 flex-1 select-none flex-col items-start gap-0.5 overflow-hidden rounded text-left text-[11px] leading-tight text-ink-500 outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
                      >
                        <span
                          data-pos-mobile-stock=""
                          className={`inline-block max-w-full truncate rounded px-1.5 py-0.5 text-[10.5px] font-medium leading-none ${stockTone}`}
                        >
                          {stockLabel}
                        </span>
                        <span className="block max-w-full truncate tabular-nums">
                          ৳{formatNumber(Number(l.price) || 0, Number(l.price) % 1 ? 2 : 0)}/{unitSymbol(l.unit)}
                          {detailPart ? ` · ${detailPart}` : ''}
                        </span>
                      </button>

                      {/* Inline compact stepper for standard products; tap-to-edit pill for tiles/multi-unit */}
                      {isTile || isMultiUnit || (factor > 1 && Number(l.secondaryQty) > 0) ? (
                        <button
                          type="button"
                          onClick={() => setEditingLine(l.key, isTile ? 'unit' : 'price')}
                          className="hisabiq-pos-pressable inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-teal-200 bg-teal-50/70 px-2 text-[11px] font-semibold text-teal-800 motion-reduce:active:scale-100"
                        >
                          <span>{qtyLabel}</span>
                          <SlidersHorizontal className="size-3" aria-hidden="true" />
                        </button>
                      ) : (
                        <div
                          data-no-hold-drag=""
                          className="inline-flex h-7 shrink-0 items-center overflow-hidden rounded-lg border border-border bg-ink-50/70 focus-within:border-teal-500 focus-within:ring-2 focus-within:ring-teal-500/20"
                        >
                          <button
                            type="button"
                            aria-label={text(`Decrease quantity of ${l.product.name}`, `${l.product.name} এর পরিমাণ কমান`)}
                            onClick={() => stepMobileLineQty(l, -1)}
                            className="hisabiq-pos-stepper-btn flex h-full w-7 items-center justify-center text-ink-600 hover:bg-ink-100 active:bg-ink-200 motion-reduce:active:scale-100"
                          >
                            <Minus className="size-3" />
                          </button>
                          <input
                            ref={(el) => { qtyRefs.current[l.key] = el; }}
                            type="text"
                            inputMode="decimal"
                            autoComplete="off"
                            data-testid="pos-mobile-qty-input"
                            aria-label={text(`Quantity for ${l.product.name}`, `পরিমাণ: ${l.product.name}`)}
                            value={l.qty}
                            onChange={(e) => {
                              const cleaned = e.target.value.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1');
                              onUpdate(l.key, l.unitQuantities
                                ? { qty: cleaned, unitQuantities: { ...l.unitQuantities, [l.unit]: cleaned } }
                                : { qty: cleaned });
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                e.stopPropagation();
                                searchRef.current?.focus();
                              } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                                e.preventDefault();
                                e.stopPropagation();
                                stepMobileLineQty(l, e.key === 'ArrowUp' ? 1 : -1);
                              }
                            }}
                            onWheel={(e) => {
                              if (e.deltaY === 0) return;
                              e.preventDefault();
                              stepMobileLineQty(l, e.deltaY < 0 ? 1 : -1);
                            }}
                            className="h-full w-10 bg-transparent px-1 text-center text-xs font-semibold tabular-nums text-ink outline-none"
                          />
                          <button
                            type="button"
                            aria-label={text(`Increase quantity of ${l.product.name}`, `${l.product.name} এর পরিমাণ বাড়ান`)}
                            onClick={() => stepMobileLineQty(l, 1)}
                            className="hisabiq-pos-stepper-btn flex h-full w-7 items-center justify-center text-teal-700 hover:bg-teal-50 active:bg-teal-100 motion-reduce:active:scale-100"
                          >
                            <Plus className="size-3" />
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Actionable status chips */}
                    {(shortage > 0 ||
                      (l.product.serialTracking && l.product.serialTracking !== 'Off') ||
                      l.product.kind === 'Bundle') && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1">
                        {l.product.serialTracking && l.product.serialTracking !== 'Off' && (
                          <button
                            type="button"
                            onClick={() => setSerialLine(l)}
                            className={`hisabiq-pos-pressable inline-flex min-h-6 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium motion-reduce:active:scale-100 ${
                              serialNeedsAction
                                ? 'bg-warning-bg text-warning'
                                : 'bg-teal-50 text-teal-700'
                            }`}
                          >
                            <ScanLine className="size-3" />
                            {word('serials')} {l.serials.length}/
                            {Math.max(requiredSerialCount(l.product, baseQty), Math.ceil(baseQty))}
                          </button>
                        )}
                        {l.product.kind === 'Bundle' && (
                          <span className="rounded-md bg-teal-50 px-1.5 py-0.5 text-[11px] font-medium text-teal-800">
                            {text('Package', 'প্যাকেজ')}
                          </span>
                        )}
                        {shortage > 0 && (
                          <button
                            type="button"
                            onClick={() => setShortageLine(l)}
                            className={`hisabiq-pos-pressable inline-flex min-h-6 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium motion-reduce:active:scale-100 ${
                              !l.stockSource
                                ? 'bg-danger-bg text-danger'
                                : l.stockSource.mode === 'Negative'
                                  ? 'bg-warning-bg text-warning'
                                  : 'bg-info-bg text-info'
                            }`}
                          >
                            <AlertTriangle className="size-3" />
                            {!l.stockSource
                              ? `${word('short')} ${formatStock({ ...l.product, stock: shortage })} · ${word('chooseSource')}`
                              : l.stockSource.mode === 'Negative'
                                ? word('negativeSale')
                                : l.stockSource.vendorName}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
              </SortableMobileCartRow>
            );
          })}
          </AnimatePresence>
          </Reorder.Group>

          {/* Desktop-like inline Add Product row directly inside the handheld cart */}
          <div data-testid="pos-mobile-add-row" className="flex items-center gap-2 bg-teal-50/35 px-2.5 py-2">
            <span className="w-5 shrink-0 text-center text-xs font-semibold tabular-nums text-teal-600">
              {lines.length + 1}.
            </span>
            <div className="min-w-0 flex-1">
              <ProductCombobox localizeMetadata posKeyboardSafety ref={searchRef} products={catalog} onSelect={onAdd} onCreate={onCreateProduct} />
            </div>
          </div>

          {lines.length === 0 && (
            <p className="px-4 py-3.5 text-center text-xs text-ink-500">
              {word('cartEmpty')}
            </p>
          )}
        </div>
      ) : (
      <>
      <div data-cart-header className={`${activeGrid} border-b border-border px-3.5 py-2.5 text-xs font-medium text-ink-500`}>
        <span className="text-left">#</span>
        <span>{word('product')}</span>
        <span className="text-right">{word('qty')}</span>
        <span>{word('priceIn')}</span>
        <span className="text-right">{word('price')}</span>
        <span className="text-right">{word('total')}</span>
        <span className="sr-only">{word('remove')}</span>
      </div>

      <div data-testid="pos-cart">
        <Reorder.Group as="div" axis="y" values={lineKeys} onReorder={onReorder} className="divide-y divide-border">
          <AnimatePresence initial={false}>
          {lines.map((l, i) => {
            const factor = productUnitFactor(l.product,l.unit)||1;
            const baseQty = saleLineBaseQty(l);
            const lineTotal = saleLineTotal(l);
            const liveLots = availableStockLots();
            const lotPrice = l.product.kind !== 'Service' && l.product.kind !== 'Bundle'
              ? resolveLotSalePrice(l.product, l.unit, saleLineBaseQty(l), liveLots, undefined, { mode: lotPricingMode, preferredLotId: l.lotId ?? null })
              : null;
            const rowLotPicker =
              lotPricingMode === 'per_lot_price'
                ? resolvePosLotPickerState(l.product, l.unit, saleLineBaseQty(l), liveLots, undefined, {
                    mode: lotPricingMode,
                    preferredLotId: l.lotId ?? null,
                  })
                : null;
            const rowLotOptions: PosLotOption[] = rowLotPicker?.visible ? rowLotPicker.options : [];
            const recipe=l.product.kind==='Bundle'&&l.bundleRevision?getBundleVersion(l.product.id,l.bundleRevision):undefined;
            const bundleCost=recipe?priceBundleComponents(recipe.components,catalog,availableStockLots(),l.product.sellPrice):null;
            const bundleAvailable=recipe?getBundleProjection(recipe,catalog,availableStockLots()).availableSets:0;
            const purchasePrice = l.product.kind==='Bundle' ? bundleCost?.componentPurchaseCost ?? 0 : factor > 1 ? l.product.purchasePrice * factor : l.product.purchasePrice;
            const units = unitsFor(l.product);
            const shortage = l.product.kind==='Bundle'?0:Math.max(0,baseQty-(allocations.find(a=>a.key===l.key)?.ownBaseQty??0));
            const relatedShortages=l.product.kind==='Bundle'&&recipe?componentPlan.rows.filter(s=>s.sourceLineKey===l.key&&s.shortageBaseQty>0&&!s.source):[];
            const invalidSets=l.product.kind==='Bundle'&&(!/^[1-9]\d*$/.test(l.qty.trim())||l.unit!=='Set'||Boolean(l.secondaryQty.trim()));
            const staleRecipe=l.product.kind==='Bundle'&&(!recipe||getBundleVersion(l.product.id)?.revision!==l.bundleRevision);
            return (
              <SortableCartRow
                key={l.key}
                line={l}
                index={i}
                count={lines.length}
                onMove={onMove}
                rowGrid={activeGrid}
                justAdded={lastAdded === l.key}
              >
                <div data-hold-drag-ok="" className="flex min-w-0 items-center gap-2">
                  <ProductThumb src={l.product.image} size={28} />
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-medium leading-tight text-ink">{l.product.name}</p>
                    <p data-table-helper="" title={`${l.product.nameBn ?? ''} · ${l.product.category} · ${formatStock(l.product)}`} className="truncate text-[11px] text-ink-500">
                      {language!=='English' && l.product.nameBn && <span className="font-bn">{l.product.nameBn} · </span>}
                      {l.product.category}{l.product.kind==='Bundle'?text(` · Package · ${bundleAvailable} Set available`,` · প্যাকেজ · ${bundleAvailable} Set পাওয়া যায়`):l.product.kind === 'Service' ? ` · ${word('service')}` : l.product.expiry?.enabled ? ` · ${word('sellable')} ${formatStock({ ...l.product, stock: productStockBreakdown(l.product, stockLots).sellable })}` : ` · ${word('stock')} ${formatStock(l.product)}`}
                    </p>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1">
                      {l.product.serialTracking && l.product.serialTracking !== 'Off' && (
                        <button
                          type="button" data-table-badge=""
                          onClick={() => setSerialLine(l)}
                          className={`hisabiq-pos-pressable inline-flex min-h-6 items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium motion-reduce:active:scale-100 ${
                            (l.product.serialTracking === 'Required' && l.serials.length !== requiredSerialCount(l.product, baseQty)) ||
                            l.serials.length > Math.ceil(baseQty)
                              ? 'bg-warning-bg text-warning'
                              : 'bg-teal-50 text-teal-700'
                          }`}>
                          <ScanLine className="size-3" />
                          {word('serials')} {l.serials.length}/{Math.max(requiredSerialCount(l.product, baseQty), Math.ceil(baseQty))}
                        </button>
                      )}
                      {l.product.kind==='Bundle'&&<span data-table-helper="" role="status" className="rounded bg-teal-50 px-1.5 py-0.5 text-[10px] text-teal-800">{text('Package','প্যাকেজ')} · {recipe?.components.length??0} {text('products','পণ্য')} · {text('Version','সংস্করণ')} {l.bundleRevision??'?'}</span>}
                      {rowLotPicker?.visible && rowLotOptions.length > 1 && (
                        <select
                          data-pos-lot-picker={l.key}
                          data-pos-lot-conflict={rowLotPicker.highlightConflict ? 'true' : 'false'}
                          aria-label={text(`Select stock lot for ${l.product.name}`, `${l.product.name}-এর স্টক লট বাছুন`)}
                          value={l.lotId ?? ''}
                          onPointerDown={(e) => e.stopPropagation()}
                          onChange={(e) => onUpdate(l.key, { lotId: e.target.value || undefined })}
                          className={`h-6 max-w-[190px] rounded border px-1.5 text-[10.5px] font-medium focus:border-teal-500 focus:outline-none ${
                            rowLotPicker.highlightConflict
                              ? 'border-warning bg-warning-bg/60 text-warning ring-1 ring-warning/30'
                              : 'border-border bg-card text-ink'
                          }`}
                        >
                          <option value="">{text('Auto FIFO lot', 'অটো FIFO লট')}</option>
                          {rowLotOptions.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              {opt.label} · {taka(opt.unitPrice)} ({opt.available})
                            </option>
                          ))}
                        </select>
                      )}
                      {rowLotPicker?.highlightConflict && lotPrice?.mixed && (
                        <span data-table-helper="" role="status" className="inline-flex items-center gap-1 rounded bg-warning-bg px-1.5 py-0.5 text-[10px] text-warning">
                          <span>{text('Different lot prices — review or split line','লটের দাম আলাদা — যাচাই করুন বা আলাদা লাইনে দিন')}</span>
                          {onSplitByLots && (
                            <button
                              type="button"
                              data-pos-split-lot={l.key}
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={() => onSplitByLots(l.key)}
                              className="rounded border border-warning/30 bg-card px-1 py-0.5 text-[10px] font-semibold text-ink hover:bg-ink-50"
                            >
                              {text('Split by lot', 'লট আলাদা করুন')}
                            </button>
                          )}
                        </span>
                      )}
                      {invalidSets&&<span data-table-helper="" role="alert" className="rounded bg-danger-bg px-1.5 py-0.5 text-[10px] text-danger">{text('Whole Sets only','শুধু পূর্ণ সেট')}</span>}
                      {staleRecipe&&<span data-table-helper="" role="alert" className="rounded bg-warning-bg px-1.5 py-0.5 text-[10px] text-warning">{text('Bundle recipe changed — add again','প্যাকেজের পণ্য বদলেছে — আবার যোগ করুন')}</span>}
                      {relatedShortages.length>0&&<span data-table-helper="" role="alert" className="rounded bg-danger-bg px-1.5 py-0.5 text-[10px] text-danger">{text('Shared component shortage','প্যাকেজের পণ্য কম')} · {relatedShortages.map(s=>`${catalog.find(p=>p.id===s.componentProductId)?.name??s.componentProductId}: ${s.shortageBaseQty}`).join(', ')}</span>}
                      {l.product.kind==='Bundle'&&recipe&&<details className="text-[11px] text-ink-500">
                        <summary className="cursor-pointer">{text('View included products','ভেতরের পণ্য দেখুন')}</summary>
                        <div className="mt-1 space-y-1.5">
                          {recipe.components.map(child=>{
                            const item=catalog.find(p=>p.id===child.productId);
                            const row=componentPlan.rows.find(r=>r.sourceLineKey===l.key&&r.componentProductId===child.productId);
                            const selected=l.bundleSerials?.[child.productId]??[];
                            const needsSource=(row?.shortageBaseQty??0)>1e-7;
                            const source=l.bundleSources?.[child.productId];
                            const serialRequired=item?.serialTracking==='Required';
                            const serialOptional=item?.serialTracking==='Optional';
                            const totalQty=child.baseQty*Number(l.qty);
                            return <div key={child.productId} className="flex flex-wrap items-center gap-1.5 rounded-md bg-ink-50/60 px-2 py-1.5" data-testid="bundle-component-item">
                              <span className="min-w-0 flex-1">{item?.name??child.productId}: {totalQty} {item?.unit??''}</span>
                              {needsSource&&<button type="button" aria-label={text(`Choose source for ${item?.name??child.productId} in ${l.product.name}`,`${l.product.name} এর ${item?.name??child.productId} এর উৎস বাছুন`)}
                                className="hisabiq-pos-pressable min-h-6 rounded bg-warning-bg px-2 py-1 font-medium text-warning motion-reduce:active:scale-100" onClick={()=>setShortageComponent({lineKey:l.key,productId:child.productId})}>
                                {source?.mode==='Vendor'?source.vendorName+(source.unitCost===null?text(' · Price pending',' · দাম পরে'):''):source?.mode==='Negative'?text('Negative Sale','নেগেটিভ বিক্রি'):text('Choose source','উৎস বাছুন')} · {row?.shortageBaseQty} {item?.unit}
                              </button>}
                              {(serialRequired||serialOptional)&&<button type="button"
                                aria-label={text(`Serial numbers for ${item?.name??child.productId} in ${l.product.name}`,`${l.product.name} এর ${item?.name??child.productId} এর সিরিয়াল`)}
                                className={'hisabiq-pos-pressable min-h-6 rounded px-2 py-1 font-medium motion-reduce:active:scale-100 '+(serialRequired&&selected.length!==Math.ceil(row?.ownBaseQty??totalQty)?'bg-warning-bg text-warning':'bg-teal-50 text-teal-700')}
                                onClick={()=>setSerialComponent({lineKey:l.key,productId:child.productId})}>
                                <ScanLine className="mr-1 inline size-3"/>{word('serials')} {selected.length}/{Math.ceil(row?.ownBaseQty??totalQty)}
                              </button>}
                            </div>;
                          })}
                        </div>
                      </details>}
                      {shortage > 0 && (
                        <button
                          type="button"
                          onClick={() => setShortageLine(l)}
                          className={`hisabiq-pos-pressable inline-flex min-h-6 items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium motion-reduce:active:scale-100 ${
                            !l.stockSource
                              ? 'bg-danger-bg text-danger'
                              : l.stockSource.mode === 'Negative'
                                ? 'bg-warning-bg text-warning'
                                : 'bg-info-bg text-info'
                          }`}>
                          <AlertTriangle className="size-3" />
                          {!l.stockSource
                            ? `${word('short')} ${formatStock({ ...l.product, stock: shortage })} · ${word('chooseSource')}`
                            : l.stockSource.mode === 'Negative'
                              ? `${word('negativeSale')} · ${formatStock({ ...l.product, stock: shortage })}`
                              : `${l.stockSource.vendorName}${l.stockSource.unitCost===null?` · ${word('pricePending')}`:''} · ${formatStock({ ...l.product, stock: shortage })}`}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
                <div data-cart-field={word('quantity')}>{l.product.tileSpec?.enabled && l.tileRequest ?
                  <TileQuantityControl
                    spec={l.product.tileSpec}
                    request={l.tileRequest}
                    snapshot={l.tileSnapshot}
                    price={l.price}
                    onChange={(tileRequest, tileSnapshot) => onUpdate(l.key, { tileRequest, tileSnapshot })} />
                  : l.product.unitRelations && l.product.unitRelations.length>1 ?
                  <MultiUnitQuantityInput readableValues product={l.product} quantities={saleLineQuantities(l)}
                    primaryRef={el=>{qtyRefs.current[l.key]=el;}}
                    onChange={unitQuantities=>onUpdate(l.key,{unitQuantities})}
                    onLastEnter={()=>searchRef.current?.focus()}/>
                  : <CompoundQuantityInput key={l.unit} product={l.product} unit={l.unit} primary={l.qty} secondary={l.secondaryQty}
                  primaryRef={el=>{qtyRefs.current[l.key]=el;}} secondaryRef={el=>{secondaryQtyRefs.current[l.key]=el;}}
                  primaryLabel={factor>1?text(`${l.unit} quantity for ${l.product.name}`, `${l.unit} পরিমাণ: ${l.product.name}`):text(`Quantity for ${l.product.name}`, `পরিমাণ: ${l.product.name}`)}
                  secondaryLabel={text(`${l.product.unit} quantity for ${l.product.name}`, `${l.product.unit} পরিমাণ: ${l.product.name}`)}
                  onPrimaryChange={value=>onUpdate(l.key,{qty:value})}
                  onSecondaryChange={value=>onUpdate(l.key,{secondaryQty:value})}
                  onPrimaryEnter={()=>{if(factor>1){secondaryQtyRefs.current[l.key]?.focus();secondaryQtyRefs.current[l.key]?.select();}else searchRef.current?.focus();}}
                  onSecondaryBlur={()=>commitSecondary(l,false)}
                  onSecondaryEnter={()=>commitSecondary(l,true)}/>}</div>
                <div data-cart-field={word('priceIn')}>{l.product.tileSpec?.enabled ? (
                  <div data-pos-tile-qty-readout="" className="min-w-0 px-1 text-right leading-tight"
                    title={l.tileSnapshot ? `${l.tileSnapshot.boxes} ${l.tileSnapshot.boxUnitName} ${l.tileSnapshot.extraPieces} Pcs (${l.tileSnapshot.pieces} Pcs) · ${l.tileSnapshot.displaySqft} Sqft` : l.unit}>
                    <span className="block truncate text-xs font-semibold tabular-nums text-ink">
                      {l.tileSnapshot ? `${l.tileSnapshot.displaySqft} Sqft` : l.unit}
                    </span>
                    {l.tileSnapshot && (
                      <span data-table-helper="" className="block truncate text-[10.5px] text-ink-500">
                        {l.tileSnapshot.boxes} {l.tileSnapshot.boxUnitName} {l.tileSnapshot.extraPieces} Pc
                      </span>
                    )}
                  </div>
                ) : units.length > 2 ? (
                  <span data-pos-hybrid-unit-label="" className="px-2 text-xs font-medium text-ink-500" title={l.unit}>
                    {unitSymbol(l.unit)}
                  </span>
                ) : units.length === 2 ? (
                  <AnimatedSegmentedSwitch
                    label={word("unit")}
                    value={l.unit}
                    onChange={(u) => onUpdate(l.key, { unit: u })}
                    optionClassName="px-1.5 text-[11px]"
                    options={units.map((u) => ({ value: u, label: unitSymbol(u), ariaLabel: u }))}
                  />
                ) : (
                  <span className="px-2 text-sm text-ink-600" title={l.unit}>{unitSymbol(l.unit)}</span>
                )}</div>
                <div data-cart-field={word('price')}><div data-pos-price-field className="relative flex min-w-0 items-center gap-1">
                  {l.product.tileSpec?.enabled || units.length > 2 ? (
                    <div data-pos-joined-price-unit="" className="flex h-9 min-w-0 flex-1 overflow-hidden rounded-md border border-border bg-card focus-within:border-teal-500 focus-within:ring-2 focus-within:ring-teal-500/20">
                      <div className="relative min-w-0 flex-1">
                        <span className="pointer-events-none absolute left-2 top-1/2 z-10 -translate-y-1/2 text-xs text-ink-400">৳</span>
                        <NumericInput stepperCompact
                          aria-label={text(`Price for ${l.product.name}`, `দাম: ${l.product.name}`)}
                          value={l.price}
                          inputMode="decimal"
                          onChange={(e) => onUpdate(l.key, { price: e.target.value })}
                          onKeyDown={backToSearch}
                          className="h-full w-full !rounded-none !border-0 !bg-transparent !shadow-none pl-5 pr-1 text-right text-sm text-ink focus:outline-none" />
                      </div>
                      <div className="w-[56px] shrink-0 border-l border-border bg-ink-50/50">
                        <AppSelect
                          compact
                          label={l.product.tileSpec?.enabled
                            ? text('Billing unit for ' + l.product.name, 'বিলিং একক: ' + l.product.name)
                            : text('Sale unit for ' + l.product.name, 'বিক্রির একক: ' + l.product.name)}
                          value={l.unit}
                          options={l.product.tileSpec?.enabled
                            ? [
                                { value: 'Sqft', label: 'Sqft' },
                                { value: 'Box', label: l.product.tileSpec.boxUnitName || 'Box' },
                                { value: 'Pcs', label: 'Pcs' },
                              ]
                            : units.map(value => ({ value, label: unitSymbol(value) }))}
                          onChange={(next) => onUpdate(l.key, { unit: next })}
                          className="h-full [&>button]:h-full [&>button]:rounded-none [&>button]:border-0 [&>button]:bg-transparent [&>button]:px-1 [&>button]:text-[11px]"
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="relative min-w-0 flex-1">
                      <span className="pointer-events-none absolute left-2 top-1/2 z-10 -translate-y-1/2 text-xs text-ink-400">৳</span>
                      <NumericInput stepperCompact
                        aria-label={text(`Price for ${l.product.name}`, `দাম: ${l.product.name}`)}
                        value={l.price}
                        inputMode="decimal"
                        onChange={(e) => onUpdate(l.key, { price: e.target.value })}
                        onKeyDown={backToSearch}
                        className={`${cellInput} pl-6 pr-2`} />
                    </div>
                  )}
                  <div
                    className="relative flex size-6 shrink-0 items-center justify-center"
                    onMouseEnter={() => setHoveredPurchase(l.key)}
                    onMouseLeave={() => setHoveredPurchase((current) => current === l.key ? null : current)}
                  >
                    <button
                      type="button"
                      data-pos-cost-eye
                      aria-label={text(`Show purchase price for ${l.product.name}`, `কেনা দাম দেখুন: ${l.product.name}`)}
                      aria-pressed={revealedPurchase === l.key || hoveredPurchase === l.key}
                      onClick={() => setRevealedPurchase((current) => current === l.key ? null : l.key)}
                      className={`hisabiq-pos-pressable flex size-6 shrink-0 items-center justify-center rounded text-helper hover:bg-ink-50 hover:text-teal-700 motion-reduce:active:scale-100 ${revealedPurchase === l.key || hoveredPurchase === l.key ? 'opacity-0' : ''}`}>
                      <Eye className="size-3.5" />
                    </button>
                    {(revealedPurchase === l.key || hoveredPurchase === l.key) && (
                      <span
                        data-pos-cost-peek=""
                        role="status"
                        aria-live="polite"
                        className="pointer-events-none absolute left-0 top-1/2 z-20 -translate-y-1/2 whitespace-nowrap rounded border border-border bg-card px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-ink shadow-card"
                      >
                        {taka(purchasePrice, purchasePrice % 1 ? 2 : 0)}
                      </span>
                    )}
                  </div>
                </div></div>
                <span data-pos-line-total data-cart-field={word('total')} className="text-right text-sm font-semibold tabular-nums text-ink">
                  ৳{formatNumber(lineTotal, lineTotal % 1 ? 2 : 0)}
                </span>
                <button
                  type="button"
                  onClick={() => onRemove(l.key)}
                  aria-label={text(`Remove ${l.product.name}`, `পণ্য সরান: ${l.product.name}`)}
                  className="hisabiq-pos-pressable flex size-8 items-center justify-center rounded-md text-helper hover:bg-danger-bg hover:text-danger motion-reduce:active:scale-100">
                  
                  <X className="size-4" />
                </button>
              </SortableCartRow>);

          })}
          </AnimatePresence>
        </Reorder.Group>
        <div data-testid="pos-add-row" data-cart-add className={`${activeGrid} border-t border-border bg-teal-50/35 px-3.5 py-2`}>
          <span className="text-left text-xs font-medium tabular-nums text-teal-600">{lines.length + 1}.</span>
          <ProductCombobox localizeMetadata posKeyboardSafety ref={searchRef} products={catalog} onSelect={onAdd} onCreate={onCreateProduct} />
          <span className="pr-2 text-right text-sm text-helper">{word("qty")}</span>
          <span className="px-2 text-sm text-helper">{word("unit")}</span>
          <span className="pr-2 text-right text-sm text-helper">{word("price")}</span>
          <span className="text-right text-sm text-helper">{word("total")}</span>
          <span />
        </div>

      </div>

      {lines.length === 0 &&
      <p className="border-t border-border px-4 py-4 text-center text-sm text-ink-500">
          {word("cartEmpty")}
        </p>
      }
      </>
      )}

      {isHandheld && (
        <PosLineEditSheet
          line={editingLine}
          index={editingLineIndex}
          totalLines={lines.length}
          purchasePrice={editingLineMeta?.purchasePrice ?? 0}
          shortageBaseQty={editingLineMeta?.shortageBaseQty ?? 0}
          lotPriceMixed={editingLineMeta?.lotPriceMixed ?? false}
          lotOptions={editingLineMeta?.lotOptions}
          bundleComponents={editingLineMeta?.bundleComponents}
          initialTab={activeEditingTab}
          onClose={handleCloseEditSheet}
          onUpdate={onUpdate}
          onSplitByLots={onSplitByLots}
          onMove={onMove}
          onRemove={onRemove}
          onOpenSerial={(target) => setSerialLine(target)}
          onOpenShortage={(target) => setShortageLine(target)}
          onOpenBundleShortage={(lineKey, productId) => setShortageComponent({ lineKey, productId })}
          onOpenBundleSerial={(lineKey, productId) => setSerialComponent({ lineKey, productId })}
        />
      )}

      {serialLine && (() => {
        const baseQty = saleLineBaseQty(serialLine);
        const blocked = lines.filter((line) => line.key !== serialLine.key).flatMap((line) => line.serials);
        return (
          <SerialPickerDialog
            product={serialLine.product}
            open
            onOpenChange={(open) => { if (!open) setSerialLine(null); }}
            eligible={[...new Set([...availableSerials(serialLine.product, stockLots).filter((serial) => !soldSerials.includes(serial)), ...serialLine.serials])]}
            selected={serialLine.serials}
            required={requiredSerialCount(serialLine.product, baseQty)}
            maxCount={Math.ceil(baseQty)}
            blocked={blocked}
            onSave={(serials) => {
              onUpdate(serialLine.key, { serials });
              setSerialLine(null);
            }}
          />
        );
      })()}

      {shortageComponent&&(()=>{
        const parent=lines.find(line=>line.key===shortageComponent.lineKey&&line.product.kind==='Bundle');
        const product=catalog.find(p=>p.id===shortageComponent.productId);
        const row=componentPlan.rows.find(r=>r.sourceLineKey===shortageComponent.lineKey&&r.componentProductId===shortageComponent.productId);
        if(!parent||!product||!row)return null;
        const available=row.ownBaseQty;
        const sets=maxAffordableBundleSets(parent.key,bundleDemand.demands,catalog,availableStockLots());
        const componentLine:CartLine={...parent,product,unit:product.unit,qty:String(row.requiredBaseQty),
          secondaryQty:'',stockSource:parent.bundleSources?.[product.id]};
        return <StockShortageDialog line={componentLine} open availableBaseQty={available}
          shortageBaseQty={row.shortageBaseQty}
          componentContext={parent.product.name+' · '+product.name}
          ownActionHint={sets>0?text(`Reduce package to ${sets} whole Set(s). Other cart lines keep their quantities.`,`প্যাকেজ ${sets}টি পূর্ণ Set করুন। অন্য লাইনের পরিমাণ বদলাবে না।`):text('No complete Set remains after other cart lines. Remove this package line.','অন্য লাইন বাদ দিয়ে পূর্ণ Set নেই। এই প্যাকেজ লাইন সরান।')}
          onOpenChange={open=>{if(!open)setShortageComponent(null);}}
          onUseOwnStock={()=>{
            if(sets<=0)onRemove(parent.key);
            else onUpdate(parent.key,{qty:String(sets),bundleSources:undefined,bundleSerials:undefined});
            setShortageComponent(null);
          }}
          onResolve={source=>{
            onUpdate(parent.key,{bundleSources:{...(parent.bundleSources??{}),[product.id]:source}});
            setShortageComponent(null);
          }}/>;
      })()}
      {serialComponent&&(()=>{
        const parent=lines.find(line=>line.key===serialComponent.lineKey&&line.product.kind==='Bundle');
        const product=catalog.find(p=>p.id===serialComponent.productId);
        if(!parent||!product)return null;
        const selection=parent.bundleSerials?.[product.id]??[];
        const own=componentPlan.rows.find(r=>r.sourceLineKey===parent.key&&r.componentProductId===product.id)?.ownBaseQty??0;
        const blocked=lines.flatMap(line=>[
          ...line.serials,
          ...Object.entries(line.bundleSerials??{})
            .filter(([id])=>line.key!==parent.key||id!==product.id).flatMap(([,values])=>values)
        ]);
        const eligible=availableSerials(product,availableStockLots()).filter(s=>!soldSerials.some(used=>used.toLowerCase()===s.toLowerCase()));
        return <SerialPickerDialog product={product} open
          onOpenChange={open=>{if(!open)setSerialComponent(null);}}
          eligible={[...new Set([...eligible,...selection])]}
          selected={selection} blocked={blocked}
          required={requiredSerialCount(product,own)} maxCount={Math.ceil(own)}
          onSave={values=>{
            onUpdate(parent.key,{bundleSerials:{...(parent.bundleSerials??{}),[product.id]:values}});
            setSerialComponent(null);
          }}/>;
      })()}
      {shortageLine && (() => {
        const baseQty = saleLineBaseQty(shortageLine);
        const allocation=allocations.find(a=>a.key===shortageLine.key);
        const available=allocation?.ownBaseQty??0;
        const shortage=Math.max(0,baseQty-available);
        return (
          <StockShortageDialog
            line={shortageLine}
            availableBaseQty={available}
            shortageBaseQty={shortage}
            open
            onOpenChange={(open) => { if (!open) setShortageLine(null); }}
            onUseOwnStock={() => {
              if (available <= 0) {
                onRemove(shortageLine.key);
              } else {
                const factor = productUnitFactor(shortageLine.product, shortageLine.unit);
                const useAlternate = factor > 1;
                onUpdate(shortageLine.key, {
                  ...quantityFromBaseStock(available, factor, useAlternate),
                  stockSource: undefined
                });
              }
              setShortageLine(null);
            }}
            onResolve={(source) => {
              onUpdate(shortageLine.key, { stockSource: source });
              setShortageLine(null);
            }}
          />
        );
      })()}
    </div>
    </div>);

}
