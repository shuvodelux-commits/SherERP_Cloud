import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion, useReducedMotion } from 'framer-motion';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  Eye,
  Minus,
  Plus,
  ScanLine,
  Trash2,
  X,
} from 'lucide-react';
import { sababDuration, sababDurationMs, sababEase } from '../../motion/sababMotion';
import { MotionTabList, MotionTabIndicator } from '../../motion/MotionTabList';
import { NumericInput } from '../NumericInput';
import { AppSelect } from '../AppSelect';
import { AnimatedSegmentedSwitch } from '../layout/AnimatedSegmentedSwitch';
import { TileQuantityControl } from './TileQuantityControl';
import { CompoundQuantityInput } from '../transactions/CompoundQuantityInput';
import { MultiUnitQuantityInput } from '../transactions/MultiUnitQuantityInput';
import { ProductThumb } from '../ProductThumb';
import { Button } from '../Button';
import type { CartLine } from '../../hooks/usePosCart';
import type { Product } from '../../types/erp';
import { unitSymbol } from '../../data/productUnits';
import { formatStock, unitsFor } from '../../utils/units';
import { formatNumber, taka } from '../../utils/currency';
import { productUnitFactor } from '../../utils/unitChain';
import { normalizeCompoundQuantity } from '../../utils/posQuantity';
import { saleLineBaseQty, saleLineQuantities, saleLineTotal } from '../../utils/posMultiUnit';
import { requiredSerialCount } from '../../utils/productFeatures';
import { lockBodyScroll } from '../../utils/bodyScrollLock';
import { useUiCopy } from '../../i18n/useUiCopy';
import type { PosEditTab } from '../../utils/posCheckoutValidation';
import { formatTilePackLabel } from '../../utils/tileMath';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

export type BundleComponentRowInfo = {
  productId: string;
  name: string;
  unit: string;
  totalQty: number;
  ownBaseQty: number;
  shortageBaseQty: number;
  serialRequired: boolean;
  serialOptional: boolean;
  selectedSerials: string[];
  sourceLabel?: string;
};

export type PosLotOption = {
  id: string;
  label: string;
  available: number;
  unitPrice: number;
};

type PosLineEditSheetProps = {
  line: CartLine | null;
  index: number;
  totalLines: number;
  purchasePrice: number;
  shortageBaseQty: number;
  lotPriceMixed: boolean;
  lotOptions?: PosLotOption[];
  bundleComponents?: BundleComponentRowInfo[];
  initialTab?: PosEditTab;
  onClose: () => void;
  onUpdate: (
    key: string,
    patch: Partial<
      Pick<
        CartLine,
        | 'qty'
        | 'secondaryQty'
        | 'unitQuantities'
        | 'unit'
        | 'price'
        | 'lotId'
        | 'serials'
        | 'stockSource'
        | 'bundleSources'
        | 'bundleSerials'
        | 'tileRequest'
        | 'tileSnapshot'
      >
    >,
  ) => void;
  onSplitByLots?: (key: string) => void;
  onMove: (key: string, delta: number) => void;
  onRemove: (key: string) => void;
  onOpenSerial: (line: CartLine) => void;
  onOpenShortage: (line: CartLine) => void;
  onOpenBundleShortage: (lineKey: string, productId: string) => void;
  onOpenBundleSerial: (lineKey: string, productId: string) => void;
};

export function PosLineEditSheet({
  line,
  index,
  totalLines,
  purchasePrice,
  shortageBaseQty,
  lotPriceMixed,
  lotOptions,
  bundleComponents,
  initialTab,
  onClose,
  onUpdate,
  onSplitByLots,
  onMove,
  onRemove,
  onOpenSerial,
  onOpenShortage,
  onOpenBundleShortage,
  onOpenBundleSerial,
}: PosLineEditSheetProps) {
  const { text, word } = useUiCopy();
  const reducedMotion = useReducedMotion();
  const [showCost, setShowCost] = useState(false);
  const [activeTab, setActiveTab] = useState<PosEditTab>('price');
  const [renderedLine, setRenderedLine] = useState<CartLine | null>(line);
  const [closing, setClosing] = useState(false);
  const sheetRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (line) {
      setRenderedLine(line);
      setClosing(false);
      return;
    }
    if (!renderedLine) return;
    setClosing(true);
    const delay = reducedMotion ? 0 : sababDurationMs.modalExit;
    const timer = window.setTimeout(() => {
      setRenderedLine(null);
      setClosing(false);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [line, renderedLine, reducedMotion]);

  const activeLine = line ?? renderedLine;

  useEffect(() => {
    setShowCost(false);
    if (!line) return;
    const isTile = Boolean(line.product.tileSpec?.enabled && line.tileRequest);
    const hasSerialOrStock = Boolean(
      (line.product.serialTracking && line.product.serialTracking !== 'Off') ||
        shortageBaseQty > 0 ||
        (bundleComponents && bundleComponents.length > 0),
    );
    const nextTab: PosEditTab = initialTab ?? (isTile ? 'unit' : 'price');
    setActiveTab(nextTab === 'serial' && !hasSerialOrStock ? 'price' : nextTab);
  }, [line?.key, initialTab]);

  const isOpen = Boolean(line);
  useEffect(() => {
    if (!isOpen) return;
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const unlock = lockBodyScroll();
    const frame = window.requestAnimationFrame(() => {
      const sheet = sheetRef.current;
      if (sheet && !sheet.contains(document.activeElement)) {
        const first = sheet.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
        (first ?? sheet).focus({ preventScroll: true });
      }
    });
    const onKey = (event: KeyboardEvent) => {
      // Don't swallow Escape/Tab if a nested Serial/Shortage dialog is on top
      const dialogs = document.querySelectorAll('[data-dialog-root], [data-slot="dialog-content"]');
      if (dialogs.length > 0) return;
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key === 'Tab' && sheetRef.current) {
        const items = Array.from(sheetRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
          (el) => el.getClientRects().length > 0 && !el.closest('[hidden],[inert]'),
        );
        if (!items.length) {
          event.preventDefault();
          sheetRef.current.focus();
          return;
        }
        const first = items[0];
        const last = items[items.length - 1];
        const active = document.activeElement;
        if (event.shiftKey && (active === first || !items.includes(active as HTMLElement))) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (active === last || !items.includes(active as HTMLElement))) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('keydown', onKey);
      unlock();
      if (openerRef.current?.isConnected) openerRef.current.focus({ preventScroll: true });
    };
  }, [isOpen]);

  if (typeof document === 'undefined') return null;

  const renderPriceInput = (l: CartLine) => (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-ink-600">
          {word('price')} / {unitSymbol(l.unit)}
        </span>
        <button
          type="button"
          data-pos-cost-eye=""
          aria-pressed={showCost}
          onClick={() => setShowCost((v) => !v)}
          className="hisabiq-pos-pressable inline-flex min-h-6 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-ink-500 hover:bg-ink-100 hover:text-teal-700 motion-reduce:active:scale-100"
        >
          <Eye className="size-3.5" />
          {showCost
            ? `${text('Cost', 'কেনা')} ${taka(purchasePrice, purchasePrice % 1 ? 2 : 0)}`
            : text('Peek cost', 'কেনা দাম')}
        </button>
      </div>
      <div className="relative">
        <span className="pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2 text-base font-medium leading-none text-ink-500">
          ৳
        </span>
        <NumericInput
          stepperCompact
          alwaysShowStepper
          wheelOnHover
          aria-label={text(`Price for ${l.product.name}`, `দাম: ${l.product.name}`)}
          value={l.price}
          inputMode="decimal"
          onChange={(e) => onUpdate(l.key, { price: e.target.value })}
          className="h-10 w-full rounded-lg border border-border bg-card pl-7 pr-2 text-right text-sm font-medium text-ink focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
        />
      </div>
    </div>
  );

  const renderUnitSelector = (l: CartLine, isTile: boolean, units: string[]) => (
    <div className="space-y-1">
      <span className="block text-xs font-semibold text-ink-600">{word('priceIn')}</span>
      {isTile || units.length > 2 ? (
        <AppSelect
          label={
            isTile
              ? text(`Billing unit for ${l.product.name}`, `বিলিং একক: ${l.product.name}`)
              : text(`Sale unit for ${l.product.name}`, `বিক্রির একক: ${l.product.name}`)
          }
          value={l.unit}
          options={
            isTile && l.product.tileSpec
              ? [
                  { value: 'Sqft', label: 'Sqft' },
                  { value: 'Box', label: l.product.tileSpec.boxUnitName || 'Box' },
                  { value: 'Pcs', label: 'Pcs' },
                ]
              : units.map((value) => ({ value, label: unitSymbol(value) }))
          }
          onChange={(next) => onUpdate(l.key, { unit: next })}
        />
      ) : units.length === 2 ? (
        <AnimatedSegmentedSwitch
          label={word('unit')}
          value={l.unit}
          fullWidth
          onChange={(u) => onUpdate(l.key, { unit: u })}
          options={units.map((u) => ({ value: u, label: unitSymbol(u), ariaLabel: u }))}
        />
      ) : (
        <div className="flex h-10 items-center gap-2 rounded-lg bg-ink-50/70 px-3 text-sm font-medium text-ink-700">
          <span>{unitSymbol(l.unit)}</span>
          <span className="text-[11px] font-normal text-ink-500">({text('Fixed unit', 'নির্ধারিত একক')})</span>
        </div>
      )}
    </div>
  );

  const renderBody = (l: CartLine) => {
    const product: Product = l.product;
    const factor = productUnitFactor(product, l.unit) || 1;
    const baseQty = saleLineBaseQty(l);
    const lineTotal = saleLineTotal(l);
    const units = unitsFor(product);
    const isTile = Boolean(product.tileSpec?.enabled && l.tileRequest);
    const isMultiUnit = Boolean(product.unitRelations && product.unitRelations.length > 1);
    const serialCountNeeded = Math.max(requiredSerialCount(product, baseQty), Math.ceil(baseQty));
    const serialIncomplete =
      (product.serialTracking === 'Required' && l.serials.length !== requiredSerialCount(product, baseQty)) ||
      l.serials.length > Math.ceil(baseQty);
    const hasSerialOrStockTab = Boolean(
      (product.serialTracking && product.serialTracking !== 'Off') ||
        shortageBaseQty > 0 ||
        (bundleComponents && bundleComponents.length > 0),
    );
    const serialOrStockAlert = Boolean(serialIncomplete || (shortageBaseQty > 0 && !l.stockSource));
    const effectiveTab: PosEditTab = activeTab === 'serial' && !hasSerialOrStockTab ? 'price' : activeTab;

    const stepSimpleQty = (delta: number) => {
      const current = parseFloat(l.qty) || 0;
      const next = Math.max(1, Math.round((current + delta) * 1000) / 1000);
      onUpdate(l.key, { qty: String(next) });
    };

    const tabBtnClass = (selected: boolean) =>
      `hisabiq-pos-pressable relative flex min-h-9 flex-1 items-center justify-center gap-1 whitespace-nowrap px-2 text-xs font-semibold transition-colors motion-reduce:active:scale-100 ${
        selected
          ? 'text-primary'
          : 'text-ink-500 hover:text-ink'
      }`;

    return (
      <div className="flex max-h-[64dvh] flex-col">
        {/* Compact drag handle */}
        <div className="flex justify-center pt-1.5 pb-1">
          <span className="h-1 w-9 rounded-full bg-ink-300" aria-hidden="true" />
        </div>

        {/* Photo-4 compact header with inline Up/Down/Remove/Close icon actions */}
        <div className="flex items-center justify-between gap-2 border-b border-border px-3 pb-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <ProductThumb src={product.image} size={28} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-semibold leading-tight text-ink">{product.name}</p>
              <span className="mt-0.5 inline-block rounded bg-teal-50 px-1.5 py-0.5 text-[11px] font-bold tabular-nums text-teal-800">
                ৳{formatNumber(lineTotal, lineTotal % 1 ? 2 : 0)}
              </span>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              disabled={index <= 0}
              onClick={() => onMove(l.key, -1)}
              aria-label={text('Move item up', 'উপরে নিন')}
              title={text('Move item up', 'উপরে নিন')}
              className="hisabiq-pos-pressable flex size-8 items-center justify-center rounded-lg border border-border bg-card text-ink-600 hover:bg-ink-50 disabled:opacity-35 motion-reduce:active:scale-100"
            >
              <ArrowUp className="size-3.5" />
            </button>
            <button
              type="button"
              disabled={index >= totalLines - 1}
              onClick={() => onMove(l.key, 1)}
              aria-label={text('Move item down', 'নিচে নিন')}
              title={text('Move item down', 'নিচে নিন')}
              className="hisabiq-pos-pressable flex size-8 items-center justify-center rounded-lg border border-border bg-card text-ink-600 hover:bg-ink-50 disabled:opacity-35 motion-reduce:active:scale-100"
            >
              <ArrowDown className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                onRemove(l.key);
                onClose();
              }}
              aria-label={word('remove')}
              title={word('remove')}
              className="hisabiq-pos-pressable flex size-8 items-center justify-center rounded-lg border border-danger/30 bg-danger-bg/60 text-danger hover:bg-danger-bg motion-reduce:active:scale-100"
            >
              <Trash2 className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={text('Close item editor', 'সম্পাদনা বন্ধ করুন')}
              className="hisabiq-pos-pressable flex size-8 items-center justify-center rounded-lg border border-border bg-card text-ink-500 hover:bg-ink-50 hover:text-ink motion-reduce:active:scale-100"
            >
              <X className="size-4" />
            </button>
          </div>
        </div>

        {/* HisabIQ 2px sliding underline tabs */}
        <MotionTabList aria-label={text('Edit item sections', 'পণ্য সম্পাদনার বিভাগ')} className="flex border-b border-border bg-card px-2">
          <button
            type="button"
            role="tab"
            data-testid="pos-edit-tab-price"
            aria-selected={effectiveTab === 'price'}
            onClick={() => setActiveTab('price')}
            className={tabBtnClass(effectiveTab === 'price')}
          >
            {text('Price & Qty', 'দাম ও পরিমাণ')}
            <MotionTabIndicator active={effectiveTab === 'price'} />
          </button>
          <button
            type="button"
            role="tab"
            data-testid="pos-edit-tab-unit"
            aria-selected={effectiveTab === 'unit'}
            onClick={() => setActiveTab('unit')}
            className={tabBtnClass(effectiveTab === 'unit')}
          >
            {isTile ? text('Unit / Tile', 'একক / টাইলস') : word('unit')}
            <MotionTabIndicator active={effectiveTab === 'unit'} />
          </button>
          {hasSerialOrStockTab && (
            <button
              type="button"
              role="tab"
              data-testid="pos-edit-tab-serial"
              aria-selected={effectiveTab === 'serial'}
              onClick={() => setActiveTab('serial')}
              className={tabBtnClass(effectiveTab === 'serial')}
            >
              <span>{text('Serial & Stock', 'সিরিয়াল ও স্টক')}</span>
              {serialOrStockAlert && (
                <span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />
              )}
              <MotionTabIndicator active={effectiveTab === 'serial'} />
            </button>
          )}
        </MotionTabList>

        {/* Scrollable tab body */}
        <div className="flex-1 space-y-2.5 overflow-y-auto px-3 py-2.5 overscroll-contain">
          {effectiveTab === 'price' && (
            <>
              <div className="space-y-1">
                <span className="block text-xs font-semibold text-ink-600">{word('quantity')}</span>
                {isTile ? (
                  <button
                    type="button"
                    onClick={() => setActiveTab('unit')}
                    className="hisabiq-pos-pressable flex w-full items-center justify-between gap-2 rounded-lg border border-teal-200 bg-teal-50/70 px-3 py-2 text-left text-xs font-semibold text-teal-800 hover:bg-teal-50"
                  >
                    <span className="truncate tabular-nums">
                      {l.tileSnapshot
                        ? `${l.tileSnapshot.displaySqft} Sqft · ${formatTilePackLabel(l.tileSnapshot.boxes, l.tileSnapshot.extraPieces, l.tileSnapshot.boxUnitName)}`
                        : text('Configure tile quantity', 'টাইলসের পরিমাণ ঠিক করুন')}
                    </span>
                    <span className="shrink-0 underline underline-offset-2">{text('Adjust Sqft / Box+Pcs →', 'বদলান →')}</span>
                  </button>
                ) : isMultiUnit ? (
                  <MultiUnitQuantityInput
                    readableValues
                    alwaysShowStepper
                    wheelOnHover
                    product={product}
                    quantities={saleLineQuantities(l)}
                    onChange={(unitQuantities) => onUpdate(l.key, { unitQuantities })}
                  />
                ) : factor > 1 ? (
                  <CompoundQuantityInput
                    key={l.unit}
                    alwaysShowStepper
                    wheelOnHover
                    product={product}
                    unit={l.unit}
                    primary={l.qty}
                    secondary={l.secondaryQty}
                    primaryLabel={text(`${l.unit} quantity for ${product.name}`, `${l.unit} পরিমাণ: ${product.name}`)}
                    secondaryLabel={text(`${product.unit} quantity for ${product.name}`, `${product.unit} পরিমাণ: ${product.name}`)}
                    onPrimaryChange={(value) => onUpdate(l.key, { qty: value })}
                    onSecondaryChange={(value) => onUpdate(l.key, { secondaryQty: value })}
                    onSecondaryBlur={() =>
                      onUpdate(l.key, normalizeCompoundQuantity(l.qty, l.secondaryQty, factor))
                    }
                  />
                ) : (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => stepSimpleQty(-1)}
                      aria-label={text('Decrease quantity', 'পরিমাণ কমান')}
                      className="hisabiq-pos-stepper-btn flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-ink-50 text-ink hover:bg-ink-100 motion-reduce:active:scale-100"
                    >
                      <Minus className="size-4" />
                    </button>
                    <div className="min-w-0 flex-1">
                      <CompoundQuantityInput
                        key={l.unit}
                        alwaysShowStepper
                        wheelOnHover
                        product={product}
                        unit={l.unit}
                        primary={l.qty}
                        secondary={l.secondaryQty}
                        primaryLabel={text(`Quantity for ${product.name}`, `পরিমাণ: ${product.name}`)}
                        secondaryLabel={text(`${product.unit} quantity for ${product.name}`, `${product.unit} পরিমাণ: ${product.name}`)}
                        onPrimaryChange={(value) => onUpdate(l.key, { qty: value })}
                        onSecondaryChange={(value) => onUpdate(l.key, { secondaryQty: value })}
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => stepSimpleQty(1)}
                      aria-label={text('Increase quantity', 'পরিমাণ বাড়ান')}
                      className="hisabiq-pos-stepper-btn flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-teal-50 text-teal-700 hover:bg-teal-100 motion-reduce:active:scale-100"
                    >
                      <Plus className="size-4" />
                    </button>
                  </div>
                )}
              </div>

              {renderPriceInput(l)}

              {lotOptions && lotOptions.length > 1 && (
                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-ink-600">
                    {text('Stock lot (Mode 2)', 'স্টক লট (মোড ২)')}
                  </label>
                  <select
                    data-pos-sheet-lot-picker={l.key}
                    data-pos-lot-conflict={lotPriceMixed ? 'true' : 'false'}
                    aria-label={text(`Select stock lot for ${product.name}`, `${product.name}-এর স্টক লট বাছুন`)}
                    value={l.lotId ?? ''}
                    onChange={(e) => onUpdate(l.key, { lotId: e.target.value || undefined })}
                    className={`h-9 w-full rounded-lg border px-2.5 text-xs focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20 ${
                      lotPriceMixed
                        ? 'border-warning bg-warning-bg/60 font-medium text-warning'
                        : 'border-border bg-card text-ink'
                    }`}
                  >
                    <option value="">{text('Auto FIFO lot', 'অটো FIFO লট')}</option>
                    {lotOptions.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label} · {taka(opt.unitPrice)}/{l.unit} ({opt.available} {product.unit})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {lotPriceMixed && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-warning-bg px-3 py-1.5 text-xs text-warning">
                  <span>{text('Different lot prices — review or split line', 'লটের দাম আলাদা — যাচাই করুন বা আলাদা লাইনে দিন')}</span>
                  {onSplitByLots && (
                    <button
                      type="button"
                      data-pos-sheet-split-lot={l.key}
                      onClick={() => onSplitByLots(l.key)}
                      className="rounded border border-warning/30 bg-card px-2 py-0.5 text-[11px] font-medium text-ink hover:bg-ink-50"
                    >
                      {text('Split by lot', 'লট আলাদা করুন')}
                    </button>
                  )}
                </div>
              )}

              <p className="text-[11px] text-ink-400">
                {text('↕ Use ▲/▼ buttons or mouse wheel to adjust', '↕ ▲/▼ বোতাম বা মাউস স্ক্রোল দিয়ে বদলান')}
              </p>
            </>
          )}

          {effectiveTab === 'unit' && (
            <>
              {isTile && product.tileSpec && l.tileRequest ? (
                <>
                  <TileQuantityControl
                    inlineOptions
                    alwaysShowStepper
                    wheelOnHover
                    spec={product.tileSpec}
                    request={l.tileRequest}
                    snapshot={l.tileSnapshot}
                    price={l.price}
                    onChange={(tileRequest, tileSnapshot) => onUpdate(l.key, { tileRequest, tileSnapshot })}
                  />
                  <div className="grid grid-cols-1 gap-2 pt-1 min-[360px]:grid-cols-2">
                    {renderUnitSelector(l, true, units)}
                    {renderPriceInput(l)}
                  </div>
                </>
              ) : (
                <>
                  {renderUnitSelector(l, false, units)}
                  {isMultiUnit ? (
                    <MultiUnitQuantityInput
                      readableValues
                      alwaysShowStepper
                      wheelOnHover
                      product={product}
                      quantities={saleLineQuantities(l)}
                      onChange={(unitQuantities) => onUpdate(l.key, { unitQuantities })}
                    />
                  ) : (
                    <CompoundQuantityInput
                      key={l.unit}
                      alwaysShowStepper
                      wheelOnHover
                      product={product}
                      unit={l.unit}
                      primary={l.qty}
                      secondary={l.secondaryQty}
                      primaryLabel={text(`${l.unit} quantity for ${product.name}`, `${l.unit} পরিমাণ: ${product.name}`)}
                      secondaryLabel={text(`${product.unit} quantity for ${product.name}`, `${product.unit} পরিমাণ: ${product.name}`)}
                      onPrimaryChange={(value) => onUpdate(l.key, { qty: value })}
                      onSecondaryChange={(value) => onUpdate(l.key, { secondaryQty: value })}
                      onSecondaryBlur={() =>
                        onUpdate(l.key, normalizeCompoundQuantity(l.qty, l.secondaryQty, factor))
                      }
                    />
                  )}
                </>
              )}
            </>
          )}

          {effectiveTab === 'serial' && (
            <div className="space-y-2.5">
              {product.serialTracking && product.serialTracking !== 'Off' && (
                <button
                  type="button"
                  onClick={() => onOpenSerial(l)}
                  className={`hisabiq-pos-pressable flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs font-semibold motion-reduce:active:scale-100 ${
                    serialIncomplete
                      ? 'border-warning/40 bg-warning-bg text-warning'
                      : 'border-teal-200 bg-teal-50 text-teal-800'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <ScanLine className="size-4 shrink-0" />
                    {word('serials')} / IMEI ({l.serials.length}/{serialCountNeeded})
                  </span>
                  <span className="text-[11px] underline underline-offset-2">
                    {text('Select', 'বাছুন')}
                  </span>
                </button>
              )}

              {shortageBaseQty > 0 && (
                <button
                  type="button"
                  onClick={() => onOpenShortage(l)}
                  className={`hisabiq-pos-pressable flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs font-semibold motion-reduce:active:scale-100 ${
                    !l.stockSource
                      ? 'border-danger/40 bg-danger-bg text-danger'
                      : l.stockSource.mode === 'Negative'
                        ? 'border-warning/40 bg-warning-bg text-warning'
                        : 'border-info/40 bg-info-bg text-info'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <AlertTriangle className="size-4 shrink-0" />
                    {!l.stockSource
                      ? `${word('short')} ${formatStock({ ...product, stock: shortageBaseQty })} · ${word('chooseSource')}`
                      : l.stockSource.mode === 'Negative'
                        ? `${word('negativeSale')} · ${formatStock({ ...product, stock: shortageBaseQty })}`
                        : `${l.stockSource.vendorName}${l.stockSource.unitCost === null ? ` · ${word('pricePending')}` : ''} · ${formatStock({ ...product, stock: shortageBaseQty })}`}
                  </span>
                  <span className="shrink-0 text-[11px] underline underline-offset-2">
                    {text('Change', 'বদলান')}
                  </span>
                </button>
              )}

              {bundleComponents && bundleComponents.length > 0 && (
                <div className="space-y-1.5 rounded-xl border border-border bg-ink-50/50 p-2.5">
                  <p className="text-xs font-semibold text-ink">
                    {text('Included package products', 'প্যাকেজের ভেতরের পণ্য')} ({bundleComponents.length})
                  </p>
                  <div className="space-y-1.5">
                    {bundleComponents.map((comp) => (
                      <div
                        key={comp.productId}
                        className="flex flex-wrap items-center gap-1.5 rounded-lg bg-card px-2.5 py-2 text-xs shadow-xs"
                      >
                        <span className="min-w-0 flex-1 font-medium text-ink">
                          {comp.name}: {comp.totalQty} {comp.unit}
                        </span>
                        {comp.shortageBaseQty > 1e-7 && (
                          <button
                            type="button"
                            onClick={() => onOpenBundleShortage(l.key, comp.productId)}
                            className="hisabiq-pos-pressable min-h-6 rounded-md bg-warning-bg px-2 py-1 text-[11px] font-medium text-warning motion-reduce:active:scale-100"
                          >
                            {comp.sourceLabel || text('Choose source', 'উৎস বাছুন')} · {comp.shortageBaseQty}{' '}
                            {comp.unit}
                          </button>
                        )}
                        {(comp.serialRequired || comp.serialOptional) && (
                          <button
                            type="button"
                            onClick={() => onOpenBundleSerial(l.key, comp.productId)}
                            className="hisabiq-pos-pressable min-h-6 rounded-md bg-teal-50 px-2 py-1 text-[11px] font-medium text-teal-700 motion-reduce:active:scale-100"
                          >
                            <ScanLine className="mr-1 inline size-3" />
                            {word('serials')} {comp.selectedSerials.length}/
                            {Math.ceil(comp.ownBaseQty || comp.totalQty)}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Sticky sheet footer */}
        <div className="border-t border-border bg-card px-3 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))]">
          <Button type="button" onClick={onClose} className="hisabiq-pos-pressable h-10 w-full gap-2 text-sm font-semibold motion-reduce:active:scale-100">
            <Check className="size-4" />
            {text('Done', 'সম্পন্ন')} · ৳{formatNumber(lineTotal, lineTotal % 1 ? 2 : 0)}
          </Button>
        </div>
      </div>
    );
  };

  if (!activeLine) return null;

  return createPortal(
    <motion.div
      key="pos-line-edit-overlay"
      initial={reducedMotion ? false : { opacity: 0 }}
      animate={{ opacity: closing ? 0 : 1, pointerEvents: closing ? 'none' : 'auto' }}
      transition={{ duration: reducedMotion ? 0 : sababDuration.modalExit }}
      className="fixed inset-0 z-[70] flex items-end justify-center md:hidden"
    >
      <div
        onClick={onClose}
        className="fixed inset-0 bg-[var(--scrim-bg)]"
        aria-hidden="true"
      />
      <motion.div
        ref={sheetRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        data-testid="pos-line-edit-sheet"
        aria-label={text(`Edit ${activeLine.product.name}`, `${activeLine.product.name} সম্পাদনা`)}
        initial={reducedMotion ? false : { y: '100%' }}
        animate={closing ? (reducedMotion ? { opacity: 0 } : { y: '100%' }) : { y: 0, opacity: 1 }}
        transition={{ duration: reducedMotion ? 0 : closing ? sababDuration.modalExit : sababDuration.modal, ease: sababEase.out }}
        className="relative z-10 w-full max-w-lg rounded-t-2xl border-t border-border bg-card shadow-2xl outline-none"
      >
        {renderBody(activeLine)}
      </motion.div>
    </motion.div>,
    document.body,
  );
}
