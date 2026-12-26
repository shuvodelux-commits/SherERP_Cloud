import {unitSymbol} from '../../data/productUnits';
import {rankSearch} from '../../utils/fuzzySearch';
import React, { forwardRef, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { sababDuration, sababEase } from '../../motion/sababMotion';
import { Plus, Search, X } from 'lucide-react';
import { ProductThumb } from '../ProductThumb';
import { products as seedProducts } from '../../data/products';
import { stockLots } from '../../data/productInventory';
import { productOffers } from '../../data/productOffers';
import { formatStock, stockStatus, unitsFor } from '../../utils/units';
import { taka } from '../../utils/currency';
import type { Product } from '../../types/erp';
import { activeOfferFor, effectivePriceForUnit, productStockBreakdown } from '../../utils/productFeatures';
import { useUiCopy } from '../../i18n/useUiCopy';
import { getBundleVersion } from '../../data/productImportPreviewStore';
import { availableStockLots } from '../../data/erpDemoStore';
import { getBundleProjection } from '../../bundles/bundleProjection';

export type ProductPickerMode = 'sale' | 'purchase' | 'quotation' | 'online';
type ProductComboboxProps = {
  onSelect: (product: Product, meta?: { viaKeyboard?: boolean }) => void;
  products?: readonly Product[];
  mode?: ProductPickerMode;
  onCreate?: (query: string) => void;
  ariaLabel?: string;
  disabled?: boolean;
  /** POS opts into active-result scrolling and IME-safe keyboard selection. */
  posKeyboardSafety?: boolean;
  /** POS-only metadata translation; other picker consumers retain existing copy. */
  localizeMetadata?: boolean;
};

type ListPosition = {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
  opensUp: boolean;
};

const VIEWPORT_PADDING = 8;
const GAP = 6;
const DESIRED_WIDTH = 560;

export const ProductCombobox = forwardRef<HTMLInputElement, ProductComboboxProps>(function ProductCombobox(
{ onSelect, products: suppliedProducts, mode = 'sale', onCreate, ariaLabel, disabled = false, posKeyboardSafety = false, localizeMetadata = false },
ref)
{
  const {text,language} = useUiCopy();
  const metadata=(en:string,bn:string)=>localizeMetadata?text(en,bn):en;
  const reducedMotion = useReducedMotion();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [position, setPosition] = useState<ListPosition | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const composingRef = useRef(false);
  const pointerOriginRef = useRef<{ x: number; y: number } | null>(null);
  const movedDuringTouchRef = useRef(false);

  const setInputRef = useCallback((node: HTMLInputElement | null) => {
    inputRef.current = node;
    if (typeof ref === 'function') ref(node);
    else if (ref) ref.current = node;
  }, [ref]);

  const { results, totalMatches } = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = (suppliedProducts ?? seedProducts).filter((p) => p.active && (mode !== 'purchase' || (p.kind !== 'Service' && p.kind !== 'Bundle')));
    const ranked = rankSearch(list, q, (p) => [p.name, p.nameBn, p.sku, p.category, p.brand]);
    return { results: ranked.slice(0, 60), totalMatches: ranked.length };
  }, [query, suppliedProducts, mode]);

  const updatePosition = useCallback(() => {
    if (!open || !inputRef.current) return;

    const triggerRect = inputRef.current.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    // Keep the floating list below the sticky ERP toolbar on phones/tablets.
    // Without this safe top inset, an upward-opening list intercepts menu taps.
    // The bilingual header can wrap to two rows on some phones; measure it rather than assume 64px.
    const headerBottom = document.querySelector<HTMLElement>('.erp-workspace > div > header')?.getBoundingClientRect().bottom ?? 0;
    // Mobile menu is the real no-overlap boundary even when the bilingual header wraps.
    const menuBottom = document.querySelector<HTMLElement>('[aria-controls="erp-mobile-drawer"]')?.getBoundingClientRect().bottom ?? 0;
    const topBoundary = viewportWidth < 1024 ? Math.max(64, headerBottom + GAP, menuBottom + GAP) : VIEWPORT_PADDING;
    const naturalHeight = listRef.current?.scrollHeight ?? 0;
    const maxViewportHeight = Math.max(80, viewportHeight - topBoundary - VIEWPORT_PADDING);
    const spaceBelow = Math.max(0, viewportHeight - triggerRect.bottom - GAP - VIEWPORT_PADDING);
    const spaceAbove = Math.max(0, triggerRect.top - GAP - topBoundary);

    const opensUp = naturalHeight > 0 && naturalHeight > spaceBelow && spaceAbove > spaceBelow;
    const availableSpace = opensUp ? spaceAbove : spaceBelow;
    const maxHeight = Math.max(72, Math.min(maxViewportHeight, availableSpace));
    const panelHeight = Math.min(naturalHeight || maxHeight, maxHeight);
    const width = Math.min(
      Math.max(triggerRect.width, DESIRED_WIDTH),
      Math.max(0, viewportWidth - VIEWPORT_PADDING * 2)
    );
    const left = Math.min(
      Math.max(VIEWPORT_PADDING, triggerRect.left),
      Math.max(VIEWPORT_PADDING, viewportWidth - width - VIEWPORT_PADDING)
    );

    const preferredTop = opensUp
      ? triggerRect.top - GAP - panelHeight
      : triggerRect.bottom + GAP;

    const top = Math.min(
      Math.max(topBoundary, preferredTop),
      Math.max(topBoundary, viewportHeight - panelHeight - VIEWPORT_PADDING)
    );

    setPosition((current) => {
      const next = { top, left, width, maxHeight, opensUp };
      if (
        current &&
        current.top === next.top &&
        current.left === next.left &&
        current.width === next.width &&
        current.maxHeight === next.maxHeight &&
        current.opensUp === next.opensUp
      ) {
        return current;
      }
      return next;
    });
  }, [open]);

  useLayoutEffect(() => {
    // Keep the last measured position during the short exit fade, then clear it.
    if (!open) return;
    updatePosition();
    const frame = window.requestAnimationFrame(updatePosition);
    return () => window.cancelAnimationFrame(frame);
  }, [open, results.length, updatePosition]);

  useLayoutEffect(() => {
    if (!posKeyboardSafety || !open || !position) return;
    const list = listRef.current;
    const option = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!list || !option) return;
    // Scroll only the popup, never its page/ancestor scroll containers.
    // Layout offsets stay stable while the existing popup scale animation runs.
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }, [active, open, position, results, posKeyboardSafety]);

  useEffect(() => {
    if (!open) return;

    const onOutsideInteraction = (event: MouseEvent | FocusEvent | PointerEvent) => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target) || listRef.current?.contains(target)) return;
      setOpen(false);
    };

    const onKey = (event: KeyboardEvent) => {
      if (posKeyboardSafety && (composingRef.current || event.isComposing || event.keyCode === 229)) return;
      if (event.key === 'Escape' && !event.defaultPrevented) {
        const dialogs = document.querySelectorAll('[data-dialog-root], [data-slot="dialog-content"]');
        if (dialogs.length && dialogs[dialogs.length - 1] !== rootRef.current?.closest('[data-dialog-root], [data-slot="dialog-content"]')) return;
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }
    };

    const onViewportChange = (event: Event) => {
      if (event.type === 'scroll' && listRef.current?.contains(event.target as Node)) return;
      updatePosition();
    };

    document.addEventListener('pointerdown', onOutsideInteraction);
    document.addEventListener('mousedown', onOutsideInteraction);
    document.addEventListener('focusin', onOutsideInteraction);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);

    return () => {
      document.removeEventListener('pointerdown', onOutsideInteraction);
      document.removeEventListener('mousedown', onOutsideInteraction);
      document.removeEventListener('focusin', onOutsideInteraction);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    };
  }, [open, updatePosition, posKeyboardSafety]);

  const choose = (p: Product, viaKeyboard = false) => {
    if (disabled) return;
    onSelect(p, { viaKeyboard });
    setQuery('');
    setActive(0);
    setOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (posKeyboardSafety && (composingRef.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229)) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setActive((a) => Math.min(a + 1, results.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setOpen(true);
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (!open) return; // Never select a suggestion the user has dismissed.
      if (results[active]) choose(results[active], true);
      else if (onCreate && query.trim()) {setOpen(false); onCreate(query.trim());}
    } else if (e.key === 'Escape' && open) {
      // Consume the popup dismissal before the parent dialog sees Escape.
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
  };

  const listbox = typeof document !== 'undefined' && !disabled
    ? createPortal(
        <AnimatePresence initial={false} onExitComplete={() => { if (!open) setPosition(null); }}>
          {open && <motion.ul
          ref={listRef}
          id="pos-product-list"
          data-sabab-pos-suggestions=""
          data-reduced-motion={reducedMotion ? 'true' : 'false'}
          initial={reducedMotion ? false : { opacity: 0, scale: 0.97, y: position?.opensUp ? 4 : -4 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.98, y: position?.opensUp ? 2 : -2, pointerEvents: 'none' }}
          transition={{ duration: reducedMotion ? 0 : sababDuration.dropdown, ease: sababEase.out }}
          role="listbox"
          aria-label={mode === 'purchase' ? 'Purchase product suggestions' : (ariaLabel ? ariaLabel + ' options' : metadata('POS product suggestions','বিক্রির পণ্যের তালিকা'))}
          onPointerDown={(e) => {
            pointerOriginRef.current = { x: e.clientX, y: e.clientY };
            movedDuringTouchRef.current = false;
          }}
          onPointerMove={(e) => {
            const origin = pointerOriginRef.current;
            if (!origin) return;
            if (Math.abs(e.clientX - origin.x) > 8 || Math.abs(e.clientY - origin.y) > 8) {
              movedDuringTouchRef.current = true;
            }
          }}
          className="fixed z-[110] touch-pan-y overflow-y-auto overscroll-contain rounded-xl border border-border bg-card p-1 pb-2 shadow-pop scrollbar-thin"
          style={{
            top: position?.top ?? 0,
            left: position?.left ?? 0,
            width: position?.width ?? Math.min(DESIRED_WIDTH, window.innerWidth - VIEWPORT_PADDING * 2),
            maxHeight: position?.maxHeight ?? `calc(100vh - ${VIEWPORT_PADDING * 2}px)`,
            visibility: position ? 'visible' : 'hidden',
            transformOrigin: position?.opensUp ? 'bottom center' : 'top center'
          }}>
          <li
            role="presentation"
            data-pos-combobox-header=""
            className="sticky -top-1 z-10 -mx-1 -mt-1 mb-1 flex items-center justify-between gap-2 rounded-t-xl border-b border-border bg-card px-2.5 py-1.5 text-[11px] text-ink-500"
          >
            <span className="truncate">
              {query.trim()
                ? text(`${results.length} of ${totalMatches} matches`, `${totalMatches}টির মধ্যে ${results.length}টি ফল`)
                : text(`All products (${results.length}${totalMatches > results.length ? ` of ${totalMatches}` : ''}) · Scroll to browse`, `সব পণ্য (${results.length}) · স্ক্রল করে দেখুন`)}
            </span>
            <button
              type="button"
              data-pos-combobox-close=""
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setOpen(false)}
              className="hisabiq-pos-pressable min-h-6 shrink-0 rounded-md border border-border bg-ink-50 px-2.5 py-0.5 text-[11px] font-medium text-ink-700 hover:bg-ink-100"
            >
              {text('Done', 'বন্ধ')}
            </button>
          </li>
          {results.map((p, i) => {
            const status = stockStatus(p);
            const activeOffer = activeOfferFor(p.id, productOffers);
            const preferredUnit = mode === 'purchase' ? p.unit : (p.stockViewUnit ?? p.altUnit?.unit ?? p.unit);
            const displayUnit = unitsFor(p).includes(preferredUnit) ? preferredUnit : p.unit;
            const normalPrice = mode === 'purchase' ? p.purchasePrice : effectivePriceForUnit(p, undefined, displayUnit);
            const effectivePrice = mode === 'purchase' ? p.purchasePrice : effectivePriceForUnit(p, activeOffer, displayUnit);
            const recipe=p.kind==='Bundle'?getBundleVersion(p.id):undefined;
            const bundleAvailable=recipe?getBundleProjection(recipe,suppliedProducts??seedProducts,availableStockLots()).availableSets:0;
            const breakdown = p.kind === 'Service'||p.kind==='Bundle' ? null : productStockBreakdown(p, stockLots);
            const sellableStatus = p.kind === 'Bundle' ? bundleAvailable>0?'in':'out' : p.kind === 'Service'
              ? 'service'
              : p.expiry?.enabled
                ? (breakdown?.sellable ?? 0) <= 0
                  ? 'out'
                  : (breakdown?.sellable ?? 0) <= p.minStock
                    ? 'low'
                    : 'in'
                : status;
            return (
              <li
                key={p.id}
                role="option"
                id={'pos-product-option-' + p.id}
                aria-selected={i === active}
                onMouseDown={(e) => {
                  // Keep input focus on desktop clicks without selecting prematurely on touch scroll.
                  e.preventDefault();
                }}
                onClick={() => {
                  if (movedDuringTouchRef.current) {
                    movedDuringTouchRef.current = false;
                    return;
                  }
                  choose(p);
                }}
                onMouseEnter={() => setActive(i)}
                className={`flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 transition-colors active:bg-teal-100/70 ${i === active ? 'bg-teal-50 text-ink' : 'hover:bg-ink-50'}`}>
                <ProductThumb src={p.image} size={32} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium text-ink">{p.name}</p>
                  <p className="truncate text-[11px] text-ink-500">
                    {(!localizeMetadata||language!=='English') && p.nameBn && <><span className="font-bn">{p.nameBn}</span> · </>}{p.category}
                  </p>
                </div>
                <div className="max-w-[46%] shrink-0 text-right">
                  <p className="truncate text-[13px] font-medium text-ink">
                    {mode !== 'purchase' && activeOffer && <span className="mr-1 text-[11px] font-normal text-ink-400 line-through">{taka(normalPrice)}</span>}
                    {taka(effectivePrice, effectivePrice % 1 ? 2 : 0)}
                    <span className="font-normal text-ink-400">/{unitSymbol(displayUnit)}</span>
                  </p>
                  <p className={`truncate text-[11px] ${sellableStatus === 'low' || sellableStatus === 'out' ? 'text-danger' : 'text-ink-500'}`}>
                    {p.kind === 'Bundle'
                      ? metadata('Package · '+bundleAvailable+' Set available','প্যাকেজ · '+bundleAvailable+' Set পাওয়া যায়')
                      : p.kind === 'Service'
                      ? metadata('Service','সেবা')
                      : p.expiry?.enabled
                        ? `${sellableStatus === 'out' ? metadata('Out of sellable stock','বিক্রিযোগ্য স্টক নেই') : metadata('Sellable','বিক্রিযোগ্য')} · ${formatStock({ ...p, stock: breakdown?.sellable ?? 0 })}`
                        : status === 'out'
                          ? metadata('Out of stock','স্টক নেই')
                          : formatStock(p)}
                  </p>
                </div>
              </li>
            );
          })}
          {results.length === 0 && <li className="px-3 py-3 text-xs text-ink-500">{text('No matching products.','কোনো পণ্য পাওয়া যায়নি।')} {onCreate ? text('Use Create new product below.','নিচ থেকে নতুন পণ্য যোগ করুন।') : text('Try another search.','অন্য নামে খুঁজুন।')}</li>}
          {onCreate && <li><button type="button" onMouseDown={event => event.preventDefault()} onClick={() => {setOpen(false);onCreate(query.trim());}} className="hisabiq-pos-pressable mt-1 flex w-full items-center gap-2 rounded-lg border-t border-border px-3 py-2 text-left text-sm font-medium text-teal-700 hover:bg-teal-50"><Plus className="size-4"/>{text('Create new product','নতুন পণ্য যোগ করুন')} {query.trim() ? '· '+query.trim() : ''}</button></li>}
        </motion.ul>}
        </AnimatePresence>,
        document.body
      )
    : null;

  return (
    <div ref={rootRef} className="relative">
      <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-teal-600" aria-hidden="true" />
      <input
        ref={setInputRef}
        role="combobox"
        disabled={disabled}
        aria-expanded={open}
        aria-activedescendant={open && results[active] ? 'pos-product-option-' + results[active].id : undefined}
        aria-controls="pos-product-list"
        aria-autocomplete="list"
        aria-label={ariaLabel ?? text('Add product','পণ্য যোগ করুন')}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onCompositionStart={() => { composingRef.current = true; }}
        onCompositionEnd={() => { composingRef.current = false; }}
        onKeyDown={onKeyDown}
        placeholder={text("Add product… name or SKU","পণ্য খুঁজুন… নাম বা SKU")}
        className={`h-9 w-full rounded-lg border border-dashed border-teal-400 bg-teal-50/40 pl-8 text-sm text-ink placeholder:text-ink-500 transition-colors focus:border-solid focus:border-teal-500 focus:bg-card focus:outline-none focus:ring-2 focus:ring-teal-500/20 ${query ? 'pr-9 sm:pr-20' : 'pr-3 sm:pr-12'}`} />
      {query&&<button type="button" aria-label={text("Clear product search","পণ্যের খোঁজ খালি করুন")} title={text("Clear product search","পণ্যের খোঁজ খালি করুন")}
        onMouseDown={event=>event.preventDefault()}
        onClick={()=>{setQuery('');setActive(0);setOpen(true);inputRef.current?.focus();}}
        className="hisabiq-pos-pressable absolute right-1.5 top-1/2 z-10 flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-ink-400 hover:bg-ink-100 hover:text-ink focus-visible:ring-2 focus-visible:ring-teal-500/30 sm:right-11">
        <X className="size-4" aria-hidden="true"/>
      </button>}
      <kbd className="pointer-events-none absolute right-2 top-1/2 hidden -translate-y-1/2 rounded border border-ink-200 bg-card px-1.5 text-[11px] text-ink-500 sm:block">
        F2
      </kbd>
      {listbox}
    </div>
  );
});

