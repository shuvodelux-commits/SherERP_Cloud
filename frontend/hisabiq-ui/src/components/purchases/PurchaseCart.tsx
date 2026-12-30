import {unitSymbol} from '../../data/productUnits';
import {NumericInput} from '../NumericInput';
import React from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, PackagePlus, Plus, ScanLine, Trash2 } from 'lucide-react';
import { Button } from '../Button';
import { FormSelect } from '../FormSelect';
import { AppSelect } from '../AppSelect';
import { AnimatedSegmentedSwitch } from '../layout/AnimatedSegmentedSwitch';
import { Input } from '../Input';
import { ProductThumb } from '../ProductThumb';
import { ProductCombobox } from '../pos/ProductCombobox';
import { CompoundQuantityInput } from '../transactions/CompoundQuantityInput';
import {MultiUnitQuantityInput} from '../transactions/MultiUnitQuantityInput';
import { formatStock, unitsFor, priceFor } from '../../utils/units';
import { taka } from '../../utils/currency';
import { normalizeCompoundQuantity } from '../../utils/posQuantity';
import { normalizeSerials, requiredSerialCount } from '../../utils/productFeatures';
import {
  baseQty, selectedConversion, lineAmount, lotBaseSellPrice,
  priceInUnit, rounded, describeQty, type PurchaseCartLine
} from '../../utils/purchaseCart';
import {
  computeMarginSellPrice,
  shouldShowUpdateMasterCheckbox,
  type PurchaseUiLandedLineResult,
} from '../../utils/purchaseWorkflowRules';
import type { Product } from '../../types/erp';

type Props = {
  sourceLocked?: boolean;
  showLotSellingPrice?: boolean;
  lotSellingPriceMode?: string;
  landedPreviewByLineId?: Record<string, PurchaseUiLandedLineResult>;
  hideCosts?: boolean;
  lines: PurchaseCartLine[];
  products: Product[];
  searchRef: React.RefObject<HTMLInputElement>;
  qtyRefs: React.MutableRefObject<Record<string, HTMLInputElement | null>>;
  smallRefs: React.MutableRefObject<Record<string, HTMLInputElement | null>>;
  costRefs: React.MutableRefObject<Record<string, HTMLInputElement | null>>;
  lotPriceRefs: React.MutableRefObject<Record<string, HTMLInputElement | null>>;
  onAdd: (product: Product) => void;
  onCreate: () => void;
  onUpdate: (id: string, patch: Partial<PurchaseCartLine>) => void;
  onRemove: (id: string) => void;
  onCostUnitChange: (line: PurchaseCartLine, unit: string) => void;
};

// Dynamic grid: compact 7-column layout when Lot Selling Price toggle is OFF; 8-column when ON.
const gridCompact = 'grid min-w-0 grid-cols-[24px_minmax(180px,1fr)_156px_76px_112px_108px_28px] items-center gap-1.5';
const gridWithLotSale = 'grid min-w-0 grid-cols-[24px_minmax(165px,1fr)_156px_76px_106px_172px_104px_28px] items-center gap-1.5';
const entryInput = 'h-9 w-full min-w-0 rounded-md border border-input bg-card px-2 text-right text-[13px] text-ink outline-none focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20';
const unitOptions = unitsFor;

export function PurchaseCart({
  sourceLocked=false,
  showLotSellingPrice=false,
  lotSellingPriceMode='latest_lot_price',
  landedPreviewByLineId,
  hideCosts=false,
  lines,
  products,
  searchRef,
  qtyRefs,
  smallRefs,
  costRefs,
  lotPriceRefs,
  onAdd,
  onCreate,
  onUpdate,
  onRemove,
  onCostUnitChange,
}: Props) {
  const showLotSaleCol = showLotSellingPrice && !sourceLocked && !hideCosts;
  const grid = showLotSaleCol ? gridWithLotSale : gridCompact;
  const showMasterPriceOptIn = shouldShowUpdateMasterCheckbox(lotSellingPriceMode);
  const quickItems = products.filter((p) => p.active && p.kind !== 'Service').slice(0, 8);
  const quickRailRef = React.useRef<HTMLDivElement>(null);
  const quickRailId = React.useId();
  const [quickScroll, setQuickScroll] = React.useState({ overflow: false, left: false, right: false });

  React.useEffect(() => {
    const rail = quickRailRef.current;
    if (!rail) return;
    const updateArrows = () => {
      const maxScroll = Math.max(0, rail.scrollWidth - rail.clientWidth);
      const next = {
        overflow: maxScroll > 2,
        left: rail.scrollLeft > 2,
        right: rail.scrollLeft < maxScroll - 2,
      };
      setQuickScroll((current) =>
        current.overflow === next.overflow && current.left === next.left && current.right === next.right ? current : next);
    };
    updateArrows();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateArrows);
    observer?.observe(rail);
    rail.addEventListener('scroll', updateArrows, { passive: true });
    window.addEventListener('resize', updateArrows);
    return () => {
      observer?.disconnect();
      rail.removeEventListener('scroll', updateArrows);
      window.removeEventListener('resize', updateArrows);
    };
  }, [quickItems.length]);

  const moveQuickItems = (direction: -1 | 1) => {
    const rail = quickRailRef.current;
    if (!rail) return;
    const card = rail.querySelector<HTMLElement>('[data-purchase-quick-item]');
    const gap = parseFloat(getComputedStyle(rail).columnGap) || 8;
    const cardStep = (card?.offsetWidth ?? 210) + gap;
    const visibleCards = Math.max(1, Math.floor((rail.clientWidth + gap) / cardStep));
    const step = cardStep * Math.max(1, visibleCards - 1);
    rail.scrollBy({
      left: direction * step,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  };

  const normalizeQty = (line: PurchaseCartLine, moveToSearch: boolean) => {
    if (selectedConversion(line) > 1) {
      const normalized = normalizeCompoundQuantity(line.bigQty, line.smallQty, selectedConversion(line));
      onUpdate(line.id, { bigQty: normalized.primaryQty, smallQty: normalized.secondaryQty });
    }
    if (moveToSearch) searchRef.current?.focus();
  };

  const changeLotSellUnit = (line: PurchaseCartLine, unit: string) => {
    const inUnit = priceInUnit(lotBaseSellPrice(line), line.product, unit);
    onUpdate(line.id, { lotSellUnit: unit, lotSellPrice: line.lotSellPrice.trim() ? String(Math.round(inUnit * 10000) / 10000) : '' });
  };

  const applyMarginPercent = (line: PurchaseCartLine, pctText: string) => {
    const cleaned = pctText.replace(/[^\d.]/g, '');
    const pct = parseFloat(cleaned);
    const landedBase = landedPreviewByLineId?.[line.id]?.effectiveLandedUnitCost ?? (Number(line.cost) / selectedConversion(line) || 0);
    if (!cleaned || !Number.isFinite(pct) || landedBase <= 0) {
      onUpdate(line.id, { marginPct: cleaned });
      return;
    }
    const baseSell = computeMarginSellPrice(landedBase, pct);
    const inSellUnit = priceInUnit(baseSell, line.product, line.lotSellUnit);
    onUpdate(line.id, {
      marginPct: cleaned,
      lotSellPrice: String(Math.round(inSellUnit * 100) / 100),
    });
  };

  return (
    <>
      <section data-cart-kind="purchase" data-purchase-lot-sale-visible={showLotSaleCol ? 'true' : 'false'} className="min-w-0 rounded-xl border border-border bg-card shadow-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2.5">
          <div>
            <p className="text-[13px] font-semibold text-ink">Purchase cart <span data-table-helper="" className="font-bn text-[11px] font-normal text-ink-400">· ক্রয়ের পণ্য</span></p>
            <p data-table-helper="" className="text-[11px] text-ink-500">Search and add products in the cart · F2</p>
          </div>
          <Button disabled={sourceLocked} size="sm" variant="outline" onClick={onCreate}>
            <PackagePlus className="size-4" /> New product <span data-table-helper="" className="font-bn text-[11px] font-normal">· নতুন পণ্য</span>
          </Button>
        </div>

        <div className="min-w-0 overflow-x-auto" tabIndex={0} role="region" aria-label="Purchase cart items">
          <div data-cart-header className={grid + ' border-b border-border px-3 py-2 text-[11px] font-medium uppercase tracking-wider text-ink-400'}>
            <span className="text-right">#</span><span>Product</span><span className="text-right">Quantity</span>
            <span>Cost in</span>
            <span className="text-right">{hideCosts ? '' : 'Unit cost'}</span>
            {showLotSaleCol && <span className="text-right">Lot sale</span>}
            <span className="text-right">{hideCosts ? '' : 'Total'}</span><span aria-hidden="true" />
          </div>
          <div data-testid="purchase-cart" className="divide-y divide-border">
            {lines.map((line, index) => {
              const product = line.product;
              const count = normalizeSerials(line.serialText).length;
              const required = requiredSerialCount(product, baseQty(line));
              const showSerials = product.serialTracking !== undefined && product.serialTracking !== 'Off' || Boolean(product.warranty?.enabled);
              const showExpiry = Boolean(product.expiry?.enabled);
              const landedLine = landedPreviewByLineId?.[line.id];
              const hasLandedShift = Boolean(
                landedLine &&
                !hideCosts &&
                (landedLine.allocatedExtraCostPaisa > 0 || landedLine.allocatedDiscountPaisa > 0),
              );
              return (
                <div key={line.id} data-testid="purchase-cart-row" className="bg-card">
                  <div data-cart-row="purchase" data-compound={selectedConversion(line)>1} className={grid + ' px-3 py-1.5'}>
                    <span className="text-right text-[13px] text-ink-400">{index + 1}.</span>
                    <div className="flex min-w-0 items-center gap-2.5">
                      <ProductThumb src={product.image} size={34} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13px] font-medium text-ink">{product.name}</p>
                        <p data-table-helper="" className="truncate text-[11px] text-ink-500"><span className="font-bn">{product.nameBn}</span>{product.nameBn ? ' · ' : ''}{product.category} · Stock {formatStock(product)}</p>
                        <div className="mt-1 flex flex-wrap items-center gap-1">
                          {hasLandedShift && landedLine && (
                            <span
                              data-purchase-landed-chip
                              className="inline-flex max-w-full items-center truncate rounded bg-teal-50 px-1.5 py-0.5 text-[10.5px] font-medium text-teal-800"
                              title={`Base ${taka(landedLine.baseUnitCost)} − Disc ${taka(landedLine.proratedDiscountPerUnit)} + Extra ${taka(landedLine.allocatedExtraPerUnit)} = Landed ${taka(landedLine.effectiveLandedUnitCost)}/${product.unit}`}
                            >
                              Landed {taka(landedLine.effectiveLandedUnitCost)}/{unitSymbol(product.unit)}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => onUpdate(line.id, { detailsOpen: !line.detailsOpen })}
                            aria-expanded={line.detailsOpen}
                            className="inline-flex min-w-0 max-w-full items-center gap-1 rounded bg-ink-50 px-1.5 py-0.5 text-[10.5px] text-ink-600 hover:bg-teal-50 hover:text-teal-700">
                            {showSerials ? <ScanLine className="size-3 shrink-0" /> : <ChevronDown className="size-3 shrink-0" />}
                            <span className="truncate">
                              {showSerials ? 'Serials ' + count + '/' + Math.max(required, Math.ceil(baseQty(line))) + ' · ' : ''}
                              {showLotSaleCol
                                ? (line.lotSellPrice.trim() ? 'Sale ' + taka(lotBaseSellPrice(line)) : 'Default ' + taka(lotBaseSellPrice(line))) + '/' + unitSymbol(product.unit)
                                : 'Batch / details'}
                            </span>
                            <span className="sr-only"> · Lot details for {product.name}</span>
                            {line.detailsOpen ? <ChevronUp className="size-3 shrink-0" /> : <ChevronDown className="size-3 shrink-0" />}
                          </button>
                        </div>
                      </div>
                    </div>
                    <div data-cart-field="Quantity · পরিমাণ">{product.unitRelations && product.unitRelations.length>1 ?
                      <MultiUnitQuantityInput product={product} quantities={line.unitQuantities??{[line.costUnit]:line.bigQty,[product.unit]:line.smallQty}}
                        primaryRef={node=>{qtyRefs.current[line.id]=node;}} disabled={sourceLocked}
                        onChange={unitQuantities=>onUpdate(line.id,{unitQuantities})}
                        onLastEnter={()=>{costRefs.current[line.id]?.focus();costRefs.current[line.id]?.select();}}/>
                      : <CompoundQuantityInput key={line.costUnit} product={product} unit={line.costUnit}
                      primary={selectedConversion(line)>1?line.bigQty:line.smallQty}
                      secondary={line.smallQty}
                      primaryRef={node=>{qtyRefs.current[line.id]=node;}}
                      secondaryRef={node=>{smallRefs.current[line.id]=node;}}
                      primaryLabel={selectedConversion(line)>1?
                        line.costUnit+' quantity for '+product.name:'Quantity for '+product.name}
                      secondaryLabel={product.unit+' quantity for '+product.name}
                      onPrimaryChange={value=>onUpdate(line.id,
                       selectedConversion(line)>1?{bigQty:value}:{smallQty:value})}
                      onSecondaryChange={value=>onUpdate(line.id,{smallQty:value})}
                      onPrimaryEnter={()=>{
                       if(selectedConversion(line)>1){
                        smallRefs.current[line.id]?.focus();smallRefs.current[line.id]?.select();
                       }else{costRefs.current[line.id]?.focus();costRefs.current[line.id]?.select();}
                      }}
                      onSecondaryBlur={()=>normalizeQty(line,false)}
                      onSecondaryEnter={()=>{
                       normalizeQty(line,false);
                       costRefs.current[line.id]?.focus();costRefs.current[line.id]?.select();
                      }}/>}</div>
                    <div data-cart-field="Cost in · একক">{unitOptions(product).length > 1 ? (
                      unitOptions(product).length > 2 ? (
                        <AppSelect label={'Unit for ' + product.name} value={line.costUnit}
                          options={unitOptions(product).map(value=>({value,label:unitSymbol(value)}))} onChange={(unit) => onCostUnitChange(line, unit)} />
                      ) : (
                      <AnimatedSegmentedSwitch
                        label={'Unit for ' + product.name}
                        value={line.costUnit}
                        onChange={(unit) => onCostUnitChange(line, unit)}
                        fullWidth
                        optionClassName="px-1"
                        options={unitOptions(product).map((unit) => ({ value: unit, label: unitSymbol(unit), ariaLabel: unit }))}
                      />
                      )
                    ) : <span className="px-2 text-sm text-ink-600" title={product.unit}>{unitSymbol(product.unit)}</span>}</div>
                    <div data-cart-field="Unit cost · ক্রয়মূল্য">
                      {hideCosts ? (
                        <span className="block text-right text-xs text-ink-400">—</span>
                      ) : (
                        <div className="relative">
                          <span data-table-helper="" className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[11px] text-ink-400">৳</span>
                          <NumericInput ref={(node) => { costRefs.current[line.id] = node; }}
                            aria-label={'Purchase cost for ' + product.name} inputMode="decimal" value={line.cost} readOnly={sourceLocked}
                            className={entryInput + ' pl-5'}
                            onChange={(event) => onUpdate(line.id, { cost: event.target.value.replace(/[^\d.]/g, '') })}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') {
                                event.preventDefault();
                                if (showLotSaleCol) {
                                  lotPriceRefs.current[line.id]?.focus();
                                  lotPriceRefs.current[line.id]?.select();
                                } else {
                                  searchRef.current?.focus();
                                }
                              }
                            }} />
                        </div>
                      )}
                    </div>
                    {showLotSaleCol && (
                      <div data-cart-field="Lot sale · বিক্রয়মূল্য">
                        <div className="min-w-0 space-y-1">
                          <div data-purchase-lot-sale className="relative min-w-0">
                            <span data-table-helper="" className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[11px] text-ink-400">৳</span>
                            <NumericInput stepperInset={48}
                              ref={(node) => { lotPriceRefs.current[line.id] = node; }}
                              aria-label={'Lot selling price for ' + product.name + '. Optional: leave blank to use the product default.'}
                              inputMode="decimal"
                              value={line.lotSellPrice} readOnly={sourceLocked}
                              placeholder={String(Math.round(priceFor(line.product, line.lotSellUnit) * 10000) / 10000)}
                              className={entryInput + ' pl-5'}
                              onChange={(event) => onUpdate(line.id, { lotSellPrice: event.target.value.replace(/[^\d.]/g, ''), marginPct: '' })}
                              onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); searchRef.current?.focus(); } }}
                            />
                            <span data-table-helper="" data-purchase-lot-sale-unit aria-hidden="true" className="pointer-events-none absolute right-2 top-1/2 max-w-10 -translate-y-1/2 truncate text-[10px] text-ink-500">{unitSymbol(line.lotSellUnit)}</span>
                          </div>
                          <div data-purchase-margin-helper className="flex flex-wrap items-center gap-1">
                            <span className="shrink-0 text-[10px] text-ink-500">+%</span>
                            <input
                              type="text"
                              inputMode="decimal"
                              aria-label={'Margin percent for ' + product.name}
                              value={line.marginPct ?? ''}
                              placeholder="15"
                              onChange={(event) => applyMarginPercent(line, event.target.value)}
                              className="h-6 w-11 rounded border border-input bg-card px-1 text-right text-[11px] text-ink outline-none focus:border-teal-500"
                            />
                            {[10, 20].map((preset) => (
                              <button
                                key={preset}
                                type="button"
                                onClick={() => applyMarginPercent(line, String(preset))}
                                className="h-6 rounded border border-border bg-ink-50 px-1.5 text-[10px] font-medium text-ink-600 hover:border-teal-400 hover:bg-teal-50 hover:text-teal-700"
                              >
                                +{preset}%
                              </button>
                            ))}
                          </div>
                          {showMasterPriceOptIn && (
                            <label data-purchase-update-master className="flex items-center gap-1.5 text-[10.5px] text-ink-600">
                              <input
                                type="checkbox"
                                className="size-3.5 shrink-0 accent-teal-600"
                                checked={Boolean(line.updateMasterSellingPrice)}
                                onChange={(event) => onUpdate(line.id, { updateMasterSellingPrice: event.target.checked })}
                              />
                              <span className="truncate">Update master price</span>
                            </label>
                          )}
                        </div>
                      </div>
                    )}
                    <span data-cart-field="Total · মোট" data-purchase-line-total className="block w-full min-w-0 justify-self-end whitespace-nowrap text-right text-[13px] font-semibold text-ink">
                      {hideCosts ? '—' : taka(lineAmount(line))}
                    </span>
                    <button type="button" aria-label={'Remove ' + product.name} onClick={() => onRemove(line.id)}
                      className="flex size-8 items-center justify-center rounded-md text-ink-400 hover:bg-danger-bg hover:text-danger">
                      <Trash2 className="size-4" />
                    </button>
                  </div>
                  {!sourceLocked && line.detailsOpen && (
                    <div data-purchase-lot-details className="border-t border-border/60 bg-ink-50/50 px-3 py-3">
                      <p data-table-helper="" className="mb-2 text-[12px] font-semibold text-ink">Lot details <span className="font-bn font-normal text-ink-500">· লটের তথ্য</span></p>
                      <div className="grid max-w-[940px] gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                        {showLotSaleCol && (
                          <div className="min-w-0">
                            <p data-table-helper="" className="mb-1 text-[11px] font-medium text-ink">Lot selling price unit <span className="font-bn text-ink-500">· বিক্রয় একক</span></p>
                            <FormSelect className="w-full [&>select]:text-xs"
                              value={line.lotSellUnit} options={unitOptions(product).map(value=>({value,label:unitSymbol(value)}))}
                              onChange={(event) => changeLotSellUnit(line, event.target.value)} />
                            <p data-table-helper="" className="mt-1 text-[11px] text-ink-500">Base {taka(lotBaseSellPrice(line))}/{product.unit}</p>
                          </div>
                        )}
                        <label className="block min-w-0 text-[11px] font-medium text-ink">
                          Batch / lot number <span className="font-bn font-normal text-ink-400">· ব্যাচ</span>
                          <Input className="mt-1" value={line.batchNumber} onChange={(event) => onUpdate(line.id, { batchNumber: event.target.value })}
                            placeholder="Optional supplier batch" />
                        </label>
                        {showExpiry && (
                          <>
                            <label className="block text-[11px] font-medium text-ink">Manufacture date
                              <Input className="mt-1" type="date" value={line.manufactureDate} onChange={(event) => onUpdate(line.id, { manufactureDate: event.target.value })} />
                            </label>
                            <label className="block text-[11px] font-medium text-ink">
                              Expiry date {product.expiry?.dateRequired && <span className="text-danger">*</span>}
                              <Input className="mt-1" type="date" value={line.expiryDate} onChange={(event) => onUpdate(line.id, { expiryDate: event.target.value })} />
                            </label>
                          </>
                        )}
                        {showSerials && (
                          <label className="block text-[11px] font-medium text-ink sm:col-span-2 lg:col-span-3">
                            Warranty / inventory serials <span className="font-bn text-ink-500">· সিরিয়াল নম্বর</span>
                            <textarea
                              aria-label={'Serial numbers for ' + product.name}
                              className="mt-1 min-h-20 w-full rounded-md border border-input bg-card px-3 py-2 text-xs text-ink outline-none focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20"
                              value={line.serialText}
                              placeholder="Scan, type or paste serial numbers · one per line or comma separated"
                              onChange={(event) => onUpdate(line.id, { serialText: event.target.value })}
                            />
                            <span data-table-helper="" className="mt-1 block text-[11px] font-normal text-ink-500">{count} entered · {required} mandatory · {baseQty(line)} base units purchased</span>
                          </label>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            {!sourceLocked && <div data-testid="purchase-add-row" data-cart-add className={grid + ' bg-teal-50/35 px-3 py-2'}>
              <span className="text-right text-[13px] font-medium text-teal-700">{lines.length + 1}.</span>
              <ProductCombobox products={products} ref={searchRef} mode="purchase" onSelect={onAdd}
                onCreate={onCreate} ariaLabel="Search product to add to purchase" />
              <span data-table-helper="" className="pr-2 text-right text-[12px] text-ink-400">Qty</span>
              <span data-table-helper="" className="text-[12px] text-ink-400">Unit</span>
              <span data-table-helper="" className="text-right text-[12px] text-ink-400">{hideCosts ? '' : 'Cost'}</span>
              {showLotSaleCol && <span data-table-helper="" className="text-right text-[12px] text-ink-400">Lot sale</span>}
              <span data-table-helper="" className="text-right text-[12px] text-ink-400">{hideCosts ? '' : 'Total'}</span><span />
            </div>}
          </div>
        </div>
        {lines.length === 0 && <p data-table-helper="" className="border-t border-border p-5 text-center text-[12px] text-ink-500">Search above or tap a quick item below. <span className="font-bn">পণ্য যোগ করুন।</span></p>}
        <div className="flex items-center justify-between gap-2 border-t border-border bg-ink-50/50 px-3 py-2.5 text-xs text-ink-500">
          <span>{lines.length} product line{lines.length === 1 ? '' : 's'}</span>
          <span className="font-medium text-ink">{lines.length ? describeQty(lines[lines.length - 1]) + (hideCosts ? '' : ' · ') : ''}{hideCosts ? '' : 'Subtotal ' + taka(rounded(lines.reduce((sum, line) => sum + lineAmount(line), 0)))}</span>
        </div>
      </section>

      {!sourceLocked && quickItems.length > 0 && <section data-purchase-quick-items aria-label="Quick add products" className="min-w-0">
        <div className="mb-2 flex items-center justify-between gap-2">
          <p className="text-[13px] font-semibold text-ink">Quick items <span className="font-bn text-[11px] font-normal text-ink-500">· দ্রুত যোগ</span></p>
          <div className="flex shrink-0 items-center gap-1.5">
            <span className="mr-1 text-[11px] text-ink-500">Tap to add</span>
            {quickScroll.overflow && <>
              <button type="button" data-purchase-quick-prev aria-label="Previous quick items"
                aria-controls={quickRailId} disabled={!quickScroll.left} onClick={() => moveQuickItems(-1)}
                className="flex size-9 items-center justify-center rounded-md border border-border bg-card text-ink-700 transition-colors hover:bg-ink-50 active:bg-ink-50 disabled:cursor-default disabled:opacity-35 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-500">
                <ChevronLeft className="size-4" aria-hidden="true" />
              </button>
              <button type="button" data-purchase-quick-next aria-label="Next quick items"
                aria-controls={quickRailId} disabled={!quickScroll.right} onClick={() => moveQuickItems(1)}
                className="flex size-9 items-center justify-center rounded-md border border-border bg-card text-ink-700 transition-colors hover:bg-ink-50 active:bg-ink-50 disabled:cursor-default disabled:opacity-35 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-500">
                <ChevronRight className="size-4" aria-hidden="true" />
              </button>
            </>}
          </div>
        </div>
        <div id={quickRailId} ref={quickRailRef} data-purchase-quick-items-list
          className="erp-quick-items-rail flex min-w-0 snap-x snap-mandatory gap-2 overflow-x-auto overscroll-x-contain pb-1"
          aria-label="Swipe or use previous and next buttons to browse quick items" tabIndex={0}>
          {quickItems.map((product) => (
            <button key={product.id} type="button" data-purchase-quick-item
              title={product.name}
              aria-label={'Quick add ' + product.name + ' ' + taka(product.purchasePrice) + '/' + product.unit}
              onClick={() => onAdd(product)}
              className="flex min-h-14 w-[210px] max-w-[75vw] shrink-0 snap-start items-center gap-2 rounded-lg border border-border bg-card px-2 py-1.5 text-left transition-colors hover:border-teal-400 hover:bg-teal-50 active:bg-teal-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-500 sm:w-[220px]">
              <ProductThumb src={product.image} size={34} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12px] font-medium text-ink">{product.name}</span>
                <span className="block truncate text-[11px] text-ink-500">{taka(product.purchasePrice)}/{unitSymbol(product.unit)}</span>
              </span>
              <Plus className="size-4 shrink-0 text-ink-500" aria-hidden="true" />
            </button>
          ))}
        </div>
      </section>}
    </>
  );
}
