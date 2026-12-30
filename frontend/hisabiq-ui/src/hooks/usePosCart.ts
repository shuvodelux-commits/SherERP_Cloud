import { computeTileLine, projectTileStock, type TileLineRequest, type TileLineSnapshot, type TilePricingUnit } from '../utils/tileMath';
import { useMemo, useState } from 'react';
import { products } from '../data/products';
import { productOffers } from '../data/productOffers';
import type { Party, PaymentMethod, Product, SaleStockSource, WarrantySnapshot } from '../types/erp';
import { resolveLotSalePrice } from '../utils/lotSellingPrice';
import {
  normalizeLotSellingPriceMode,
  resolveClientPosLotPricing,
  type LotSellingPriceMode,
} from '../utils/lotPricing';
import { availableStockLots } from '../data/erpDemoStore';
import { productUnitFactor } from '../utils/unitChain';
import { useTenantSettings } from '../settings/TenantSettingsProvider';
import { roundNewInvoice } from '../settings/model';
import {saleLineBaseQty,saleLineTotal} from '../utils/posMultiUnit';
import type {FrozenUnitProfile} from '../utils/multiUnitTransactions';

import {priceFor,unitsFor} from '../utils/units';
import { moveCartLine, reorderCartLines } from '../utils/reorderCartLines';
import { getBundleVersion } from '../data/productImportPreviewStore';
import {posMoney} from '../utils/posCheckoutValidation';

export type CartLine = {
  key: string;
  product: Product;
  qty: string;
  secondaryQty: string;
  unitQuantities?: Record<string,string>;
  historicalUnitSnapshot?: FrozenUnitProfile;
  unit: string;
  price: string;
  /** Optional explicit stock lot selected in POS Mode 2 (per_lot_price). */
  lotId?: string;
  /** Returned base quantity already recorded against this line during Edit Mode (Rule 11a). */
  alreadyReturnedQty?: number;
  serials: string[];
  stockSource?: SaleStockSource;
  historicalWarranty?: WarrantySnapshot;
  historicalUnitCost?: number;
  /** Captured at add time; never silently replaced if the package recipe is edited. */
  bundleRevision?: number;
  /** Recipe identity changes even when an unsold revision is edited in place. */
  bundleRecipeSignature?:string;
  /** Later source decisions are per component, never on the parent. */
  bundleSources?: Record<string, SaleStockSource>;
  /** Serial selections are scoped to the actual component inside this cart line. */
  bundleSerials?: Record<string,string[]>;
  tileRequest?: TileLineRequest;
  tileSnapshot?: TileLineSnapshot;
};

export type DiscountMode = 'amount' | 'percent';
export type PosPaymentMethod = PaymentMethod;

export type PosPaymentRow = {
  id: string;
  method: PosPaymentMethod;
  account: string;
  accountId?: string;
  depositAccountId?: string;
  amount: string;
};

export type PosCustomerDetails = {
  name: string;
  phone: string;
  guardianName: string;
  address: string;
};

export const posPaymentAccountsByMethod: Record<PosPaymentMethod, string[]> = {
  Cash: ['Cash counter'],
  Bank: ['Dutch-Bangla Bank · 4582'],
  Card: ['Dutch-Bangla Bank · 4582'],
  bKash: ['bKash Business · 01711•••412'],
  Nagad: ['Nagad Merchant · 01819•••771'],
  'Mobile Banking': [],
  'Customer Credit': ['Customer credit']
};

let seq = 0;
const nextKey = () => `line-${++seq}`;

export function makePosPaymentRow(seedIndex = 0, method: PosPaymentMethod = 'Cash'): PosPaymentRow {
  return {
    id: `pos-pay-${Date.now()}-${seedIndex}`,
    method,
    account: posPaymentAccountsByMethod[method][0]??'',
    amount: ''
  };
}

function line(product: Product, qty: number, unit?: string, secondaryQty = '', lotPricingMode: LotSellingPriceMode = 'latest_lot_price'): CartLine {
  if (product.tileSpec?.enabled) {
    const spec = product.tileSpec;
    const pricingUnit: TilePricingUnit = spec.sellingPricingUnit || 'Sqft';
    const initialPrice = pricingUnit === 'Sqft' && spec.sellingSqftPrice !== null && spec.sellingSqftPrice !== undefined
      ? spec.sellingSqftPrice
      : product.sellPrice;
    const initialReq: TileLineRequest = {
      mode: 'pack',
      boxes: Math.max(1, Math.trunc(qty) || 1),
      extraPieces: 0,
      fulfillment: spec.defaultFulfillment,
      pricingUnit,
      unitRate: initialPrice,
    };
    const snap = computeTileLine(spec, initialReq, initialPrice) ?? undefined;
    return {
      key: nextKey(),
      product,
      qty: String(snap?.pieces ?? spec.piecesPerBox),
      secondaryQty: '',
      unit: pricingUnit,
      price: String(initialPrice),
      serials: [],
      tileRequest: {
        ...initialReq,
        mode: 'area',
        requestedSqft: snap?.displaySqft ?? '16',
        wastagePct: '0',
      },
      tileSnapshot: snap,
    };
  }
  const candidate = unit ?? product.stockViewUnit ?? product.altUnit?.unit ?? product.unit;
  const u = unitsFor(product).includes(candidate) ? candidate : product.unit;
  return {
    key: nextKey(),
    product,
    qty: String(qty),
    secondaryQty,
    unitQuantities: product.unitRelations && product.unitRelations.length>1 ? (u===product.unit?{[u]:String(qty)}:{[u]:String(qty),[product.unit]:secondaryQty}) : undefined,
    unit: u,
    price: String(resolveLotSalePrice(product, u, qty * productUnitFactor(product, u), availableStockLots(), productOffers, { mode: lotPricingMode }).price),
    serials: [],
    ...(product.kind==='Bundle' ? {bundleRevision:getBundleVersion(product.id)?.revision,
      bundleRecipeSignature:JSON.stringify(getBundleVersion(product.id)?.components??[])} : {})
  };
}

const byId = (id: string) => products.find((p) => p.id === id);

export const demoCart = (): CartLine[] => {
  const p1 = byId('p1');
  const p2 = byId('p2');
  const p5 = byId('p5');
  if (!p1 || !p2 || !p5) return [];
  return [
    line(p1, 4),
    line(p2, 2, 'Box', '5'),
    line(p5, 1, 'Gauge', '12')
  ];
};

const emptyCustomerDetails = (): PosCustomerDetails => ({
  name: '',
  phone: '',
  guardianName: '',
  address: ''
});

export function usePosCart(initialLines:()=>CartLine[]=demoCart) {
  const { state } = useTenantSettings();
  const settings = state.sections.sales;
  const lotPricingMode = normalizeLotSellingPriceMode(state.sections.products.lotSellingPriceMode);
  const [lines, setLines] = useState<CartLine[]>(initialLines);
  const [lastAdded, setLastAdded] = useState<string | null>(null);
  const [discountMode, setDiscountMode] = useState<DiscountMode>('amount');
  const [discount, setDiscount] = useState('');
  const [payments, setPayments] = useState<PosPaymentRow[]>(() => [makePosPaymentRow(0, settings.defaultPayment)]);
  const [customer, setCustomerState] = useState<Party | null>(null);
  const [customerDetails, setCustomerDetails] = useState<PosCustomerDetails>(emptyCustomerDetails);

  const setCustomer = (party: Party | null) => {
    setCustomerState(party);
    if (party) {
      setCustomerDetails({
        name: party.name,
        phone: party.phone,
        guardianName: '',
        address: party.area
      });
    } else {
      setCustomerDetails(emptyCustomerDetails());
    }
  };

  const deriveTileUnitPrice = (product: Product, nextUnit: TilePricingUnit): number => {
    const spec = product.tileSpec!;
    const proj = projectTileStock(spec, spec.piecesPerBox);
    const sqftPerBox = Number(proj?.sqftPerBoxDisplay || 0);
    const sqftPerPiece = Number(proj?.sqftPerPieceDisplay || 0);
    const baseSqft =
      spec.sellingSqftPrice !== null && spec.sellingSqftPrice !== undefined
        ? spec.sellingSqftPrice
        : spec.sellingSqftPricePaisa !== null && spec.sellingSqftPricePaisa !== undefined
          ? spec.sellingSqftPricePaisa / 100
          : sqftPerPiece > 0
            ? product.sellPrice / sqftPerPiece
            : product.sellPrice;
    if (nextUnit === 'Sqft') return Number(baseSqft.toFixed(2));
    if (nextUnit === 'Box') {
      return sqftPerBox > 0
        ? Number((baseSqft * sqftPerBox).toFixed(2))
        : Number((product.sellPrice * spec.piecesPerBox).toFixed(2));
    }
    return sqftPerPiece > 0 ? Number((baseSqft * sqftPerPiece).toFixed(2)) : product.sellPrice;
  };

  const addProduct = (product: Product) => {
    if (product.tileSpec?.enabled) {
      const existing = lines.find((l) => l.product.id === product.id && Boolean(l.product.tileSpec?.enabled));
      if (existing) {
        const spec = product.tileSpec;
        const proj = projectTileStock(spec, spec.piecesPerBox);
        const sqftPerBox = Number(proj?.sqftPerBoxDisplay || 0) || 16;
        const prevReq: TileLineRequest = existing.tileRequest ?? {
          mode: 'pack',
          boxes: Math.max(1, existing.tileSnapshot?.boxes ?? 1),
          extraPieces: existing.tileSnapshot?.extraPieces ?? 0,
          fulfillment: spec.defaultFulfillment,
          pricingUnit: (existing.unit === 'Box' || existing.unit === 'Pcs' || existing.unit === 'Sqft') ? existing.unit : (spec.sellingPricingUnit || 'Sqft'),
        };
        const nextReq: TileLineRequest = prevReq.mode === 'area'
          ? {
              ...prevReq,
              requestedSqft: String(Number(((parseFloat(prevReq.requestedSqft || '0') || 0) + sqftPerBox).toFixed(2))),
            }
          : {
              ...prevReq,
              boxes: (prevReq.boxes ?? 0) + 1,
            };
        const rateNum = Number(existing.price);
        const snap = computeTileLine(spec, nextReq, Number.isFinite(rateNum) && rateNum >= 0 ? rateNum : undefined) ?? undefined;
        setLines((ls) =>
          ls.map((l) => l.key === existing.key ? {
            ...l,
            qty: String(snap?.pieces ?? l.qty),
            tileRequest: nextReq,
            tileSnapshot: snap ?? l.tileSnapshot,
            stockSource: undefined,
          } : l)
        );
        setLastAdded(existing.key);
        return;
      }
      const l = line(product, 1);
      setLines((ls) => [...ls, l]);
      setLastAdded(l.key);
      return;
    }
    const candidate = product.stockViewUnit ?? product.altUnit?.unit ?? product.unit;
    const preferredUnit = unitsFor(product).includes(candidate) ? candidate : product.unit;
    const currentRevision=product.kind==='Bundle'?getBundleVersion(product.id)?.revision:undefined;
    const signature=product.kind==='Bundle'?JSON.stringify(getBundleVersion(product.id)?.components??[]):undefined;
    const existing = lines.find((l) => l.product.id === product.id && l.unit === preferredUnit && !l.lotId &&
      (product.kind!=='Bundle'||(l.bundleRevision===currentRevision&&l.bundleRecipeSignature===signature)));
    if (existing) {
      setLines((ls) =>
        ls.map((l) => l.key === existing.key ? { ...l, qty: String((parseFloat(l.qty) || 0) + 1),
          unitQuantities:l.unitQuantities?{...l.unitQuantities,[l.unit]:String((Number(l.unitQuantities[l.unit])||0)+1)}:undefined,
          stockSource: undefined,
          ...(l.product.kind==='Bundle'?{bundleSources:undefined,bundleSerials:undefined}:{}) } : l)
      );
      setLastAdded(existing.key);
      return;
    }
    const l = line(product, 1, undefined, '', lotPricingMode);
    setLines((ls) => [...ls, l]);
    setLastAdded(l.key);
  };

  const updateLine = (key: string, patch: Partial<Pick<CartLine, 'qty' | 'secondaryQty' | 'unitQuantities' | 'unit' | 'price' | 'lotId' | 'serials' | 'stockSource' | 'bundleSources' | 'bundleSerials' | 'tileRequest' | 'tileSnapshot'>>) => {
    setLines((ls) =>
      ls.map((l) => {
        if (l.key !== key) return l;
        const quantityChanged = patch.qty !== undefined || patch.secondaryQty !== undefined || patch.unit !== undefined || patch.unitQuantities !== undefined || patch.tileRequest !== undefined;
        const next = { ...l, ...patch };
        if (l.product.tileSpec?.enabled && (patch.tileRequest !== undefined || patch.price !== undefined || patch.unit !== undefined)) {
          const spec = l.product.tileSpec;
          const nextPricingUnit: TilePricingUnit = (next.unit === 'Box' || next.unit === 'Pcs' || next.unit === 'Sqft') ? next.unit : (spec.sellingPricingUnit || 'Sqft');
          if (patch.unit && patch.unit !== l.unit && patch.price === undefined) {
            next.price = String(deriveTileUnitPrice(l.product, nextPricingUnit));
          }
          const rateNum = Number(next.price);
          const nextReq: TileLineRequest = {
            ...(next.tileRequest ?? { mode: 'pack', boxes: 1, extraPieces: 0 }),
            pricingUnit: nextPricingUnit,
            ...(Number.isFinite(rateNum) && rateNum >= 0 ? { unitRate: rateNum } : {}),
          };
          const snap = computeTileLine(spec, nextReq, Number.isFinite(rateNum) && rateNum >= 0 ? rateNum : undefined) ?? undefined;
          next.tileRequest = nextReq;
          next.tileSnapshot = snap;
          if (snap) next.qty = String(snap.pieces);
        }
        if (quantityChanged && patch.stockSource === undefined) next.stockSource = undefined;
        if (quantityChanged && l.product.kind==='Bundle') {
          next.bundleSources=undefined;
          next.bundleSerials=undefined;
        }
        if (patch.unit && patch.unit !== l.unit && !l.product.tileSpec?.enabled) {
          next.price = String(resolveLotSalePrice(l.product, patch.unit, Math.max(1, Number(next.qty) || 1) * productUnitFactor(l.product, patch.unit), availableStockLots(), productOffers, { mode: lotPricingMode, preferredLotId: next.lotId ?? null }).price);
          if (!next.unitQuantities) next.secondaryQty = '';
        } else if ('lotId' in patch && patch.lotId !== l.lotId && patch.price === undefined && !l.product.tileSpec?.enabled) {
          next.price = String(resolveLotSalePrice(l.product, next.unit, Math.max(1, saleLineBaseQty(next)), availableStockLots(), productOffers, { mode: lotPricingMode, preferredLotId: next.lotId ?? null }).price);
        }
        return next;
      })
    );
  };

  const splitLineByLots = (key: string) => {
    if (lotPricingMode !== 'per_lot_price') return;
    setLines((ls) => {
      const idx = ls.findIndex((item) => item.key === key);
      if (idx < 0) return ls;
      const target = ls[idx];
      if (target.product.kind === 'Bundle' || target.product.kind === 'Service' || target.product.tileSpec?.enabled) {
        return ls;
      }
      const baseQty = saleLineBaseQty(target);
      if (!(baseQty > 0)) return ls;
      const lots = availableStockLots();
      const productLots = lots
        .filter((lot) => lot.productId === target.product.id)
        .map((lot) => {
          const parsed = Date.parse(lot.receivedAt);
          const purchasedOn = /^\d{4}-\d{2}-\d{2}/.test(lot.receivedAt)
            ? lot.receivedAt.slice(0, 10)
            : !Number.isNaN(parsed)
              ? new Date(parsed).toISOString().slice(0, 10)
              : lot.receivedAt;
          return {
            lotId: lot.id,
            purchasedOn,
            remainingQty: Math.max(0, lot.available),
            unitCost: lot.unitCost,
            unitSell: lot.source === 'Opening' || lot.sellingPrice === undefined ? 0 : lot.sellingPrice,
          };
        });
      const priced = resolveClientPosLotPricing({
        mode: 'per_lot_price',
        masterSellPrice: priceFor(target.product, target.product.unit),
        lots: productLots,
        qty: baseQty,
        preferredLotId: target.lotId ?? null,
        fallbackUnitCost: target.product.purchasePrice,
      });
      if (priced.lines.length <= 1) return ls;
      const baseUnit = target.product.unit;
      const replacement: CartLine[] = priced.lines.map((draw, drawIdx) => {
        const lotId = draw.lotId ?? undefined;
        const unitPrice = resolveLotSalePrice(
          target.product,
          baseUnit,
          draw.qty,
          lots,
          productOffers,
          { mode: 'per_lot_price', preferredLotId: lotId ?? null },
        ).price;
        return {
          ...target,
          key: drawIdx === 0 ? target.key : nextKey(),
          qty: String(draw.qty),
          secondaryQty: '',
          unitQuantities:
            target.product.unitRelations && target.product.unitRelations.length > 1
              ? { [baseUnit]: String(draw.qty) }
              : undefined,
          unit: baseUnit,
          lotId,
          price: String(unitPrice),
          serials: [],
          stockSource: undefined,
        };
      });
      return [...ls.slice(0, idx), ...replacement, ...ls.slice(idx + 1)];
    });
  };

  const removeLine = (key: string) => setLines((ls) => ls.filter((l) => l.key !== key));

  const reorderLines = (keys: string[]) => setLines((current) => reorderCartLines(current, keys));
  const moveLine = (key: string, delta: number) => setLines((current) => moveCartLine(current, key, delta));

  const reset = () => {
    setLines([]);
    setDiscount('');
    setPayments([makePosPaymentRow(0, settings.defaultPayment)]);
    setCustomerState(null);
    setCustomerDetails(emptyCustomerDetails());
  };

  const totals = useMemo(() => {
    const subtotal = lines.reduce((sum, line) => {
      return sum + saleLineTotal(line);
    }, 0);
    const d = posMoney(discount) || 0;
    const discountAmt = Math.min(subtotal, discountMode === 'percent' ? subtotal * d / 100 : d);
    const net = subtotal - discountAmt;
    const total = net > 0 ? roundNewInvoice(net) : 0;
    const rounding = total - net;
    const paidNum = payments.reduce((sum, payment) => sum + (posMoney(payment.amount) || 0), 0);
    const due = Math.max(0, total - paidNum);
    const change = Math.max(0, paidNum - total);
    const itemCount = lines.length;
    return { subtotal, discountAmt, net, total, rounding, roundingLabel: 'Rounding (to ৳1)', paidNum, due, change, itemCount };
  }, [lines, discount, discountMode, payments]);

  return {
    lines,
    setLines,
    lastAdded,
    addProduct,
    updateLine,
    splitLineByLots,
    removeLine,
    reorderLines,
    moveLine,
    reset,
    discount,
    setDiscount,
    discountMode,
    setDiscountMode,
    payments,
    setPayments,
    customer,
    setCustomer,
    customerDetails,
    setCustomerDetails,
    totals
  };
}

