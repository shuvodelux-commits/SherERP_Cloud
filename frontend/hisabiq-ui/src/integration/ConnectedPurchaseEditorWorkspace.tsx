import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  FileClock,
  Layers,
  Plus,
  ReceiptText,
  Save,
  Search,
  Trash2,
  Truck,
  Wallet,
  X,
} from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { AppSelect } from '../components/AppSelect';
import { StatusBadge } from '../components/StatusBadge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../components/Dialog';
import { useUiCopy } from '../i18n/useUiCopy';
import { useOptionalCashSession } from '../contexts/CashSessionContext';
import { useSession } from './SessionProvider.tsx';
import { ApiError } from './errors.ts';
import { generateOperationId } from './operation.ts';
import { readProducts, type ServerProduct } from './products.ts';
import { readPurchaseSuppliers, type ServerPurchaseSupplier } from './purchase-suppliers.ts';
import { readMoneyAccounts, type ServerMoneyAccount } from './accounts.ts';
import { canViewAnyMoneyAccount } from './money-writes.ts';
import {
  createPurchaseDraft,
  readPurchaseDraft,
  updatePurchaseDraft,
  type ServerPurchaseDraft,
} from './purchase-drafts.ts';
import type { ServerPurchase } from './purchases.ts';
import {
  canCreatePurchase,
  canManagePurchaseDrafts,
  canSavePurchaseDraft,
  canViewPurchaseCosts,
  canViewPurchaseProducts,
  canViewPurchases,
  canViewPurchaseSuppliers,
  computePurchaseLineTotalMinor,
  computePurchaseTotals,
  formatMinorToTakaInput,
  formatQtyMilli,
  parseQtyInputToMilli,
  parseTakaInputToMinor,
  postConnectedPurchase,
  roundHalfUpDiv,
  wireMoneyAccountCode,
  type PostPurchaseInlineLandedCostInput,
  type PurchaseLandedCostCategory,
  type PurchaseLandedCostMethod,
} from './purchase-writes.ts';

const ULID_RE = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const LANDED_CATEGORIES: ReadonlyArray<{ value: PurchaseLandedCostCategory; en: string; bn: string }> = [
  { value: 'TRANSPORT', en: 'Transport / Freight', bn: 'পরিবহন' },
  { value: 'LABOUR', en: 'Labour / Unloading', bn: 'মজুরি' },
  { value: 'LOADING', en: 'Loading', bn: 'লোডিং' },
  { value: 'DELIVERY', en: 'Delivery', bn: 'ডেলিভারি' },
  { value: 'CUSTOMS', en: 'Customs / Duty', bn: 'কাস্টমস / শুল্ক' },
  { value: 'OTHER', en: 'Other Extra Cost', bn: 'অন্যান্য খরচ' },
];

const LANDED_METHODS: ReadonlyArray<{ value: PurchaseLandedCostMethod; en: string; bn: string }> = [
  { value: 'BY_VALUE', en: 'By Value', bn: 'মূল্য অনুযায়ী' },
  { value: 'BY_QTY', en: 'By Qty', bn: 'পরিমাণ অনুযায়ী' },
  { value: 'MANUAL', en: 'Manual', bn: 'ম্যানুয়াল' },
];

interface PurchaseCartLine {
  key: string;
  productId: string;
  productName: string;
  baseUnitId: string;
  baseUnitName: string;
  conversionUnitId: string | null;
  conversionUnitName: string | null;
  conversionFactorMilli: number | null;
  selectedUnitId: string;
  qtyText: string;
  unitPriceText: string;
  tracksExpiry: boolean;
  expiryDate: string;
}

interface InlineLandedCostRow {
  key: string;
  category: PurchaseLandedCostCategory;
  method: PurchaseLandedCostMethod;
  amountText: string;
  paidAccountCode: string; // '' = Accrued to Supplier Bill, or CASH:<id> / BANK:<id>
  description: string;
  manualAllocations: Record<string, string>; // lineKey -> taka string
}

interface PurchasePaymentRow {
  key: string;
  accountCode: string;
  amountText: string;
}

function todayLocalIso(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatTaka(minor: number): string {
  const sign = minor < 0 ? '−' : '';
  const abs = Math.abs(minor);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  return `${sign}৳${whole.toLocaleString('en-US')}${frac === 0 ? '' : `.${String(frac).padStart(2, '0')}`}`;
}

function isValidCalendarDateStr(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return x !== null && typeof x === 'object' && !Array.isArray(x);
}

/**
 * Connected Purchase Editor Workspace (Phase 5D — /app/purchases/new).
 * Supports multi-unit product cart, inline landed costs, split payments,
 * MOD-005 tracked-drawer Cash Session gating, and 30-day non-posting server drafts.
 */
export function ConnectedPurchaseEditorWorkspace() {
  const { snapshot } = useSession();
  const { text } = useUiCopy();
  const textRef = useRef(text);
  textRef.current = text;
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const cash = useOptionalCashSession();
  const cashRefreshRef = useRef(cash?.refresh);
  cashRefreshRef.current = cash?.refresh;

  const permissions = useMemo(
    () => (snapshot.status === 'authenticated' ? snapshot.permissions : []),
    [snapshot],
  );
  const accessToken = snapshot.status === 'authenticated' ? snapshot.accessToken : '';
  const identityKey =
    snapshot.status === 'authenticated'
      ? `${snapshot.tenantId}:${snapshot.userId}:${snapshot.epoch}`
      : 'anon';

  const canCreate = canCreatePurchase(permissions);
  const canViewBills = canViewPurchases(permissions);
  const canSeeSuppliers = canViewPurchaseSuppliers(permissions);
  const canSeeProducts = canViewPurchaseProducts(permissions);
  const canSeeCosts = canViewPurchaseCosts(permissions);
  const canSaveDraft = canSavePurchaseDraft(permissions);
  const canResumeDraft = canManagePurchaseDrafts(permissions);
  const canSeeAccounts = canViewAnyMoneyAccount(permissions);

  // Reference datasets
  const [suppliers, setSuppliers] = useState<ServerPurchaseSupplier[]>([]);
  const [accounts, setAccounts] = useState<ServerMoneyAccount[]>([]);
  const [products, setProducts] = useState<ServerProduct[]>([]);
  const [serverSearch, setServerSearch] = useState<{ query: string; items: ServerProduct[] } | null>(null);
  const [metaLoading, setMetaLoading] = useState(false);
  const [metaError, setMetaError] = useState<string | null>(null);

  // Product search combobox
  const [productQuery, setProductQuery] = useState('');
  const [comboOpen, setComboOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [searchingProducts, setSearchingProducts] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const blurTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (blurTimerRef.current) globalThis.clearTimeout(blurTimerRef.current);
    };
  }, []);

  // Form state
  const [supplierPartyId, setSupplierPartyId] = useState('');
  const [supplierBillRef, setSupplierBillRef] = useState('');
  const [businessDate, setBusinessDate] = useState(() => todayLocalIso());
  const [dueDate, setDueDate] = useState('');
  const [notes, setNotes] = useState('');
  const [discountText, setDiscountText] = useState('0');
  const [lines, setLines] = useState<PurchaseCartLine[]>([]);
  const [landedCosts, setLandedCosts] = useState<InlineLandedCostRow[]>([]);
  const [payments, setPayments] = useState<PurchasePaymentRow[]>([]);

  // Active 30-day draft state
  const [activeDraftId, setActiveDraftId] = useState<string | null>(null);
  const [activeDraftVersion, setActiveDraftVersion] = useState<number | null>(null);
  const [draftLabel, setDraftLabel] = useState('');
  const [saveDraftDialogOpen, setSaveDraftDialogOpen] = useState(false);
  const [draftSaving, setDraftSaving] = useState(false);
  const [draftNotice, setDraftNotice] = useState<string | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);

  // Submit & confirmation state
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [receiptPurchase, setReceiptPurchase] = useState<ServerPurchase | null>(null);
  const [purchaseOperationId, setPurchaseOperationId] = useState(() => generateOperationId());
  const [draftOperationId, setDraftOperationId] = useState(() => generateOperationId());

  // Abort & generation guards
  const metaGenRef = useRef(0);
  const searchGenRef = useRef(0);
  const draftGenRef = useRef(0);
  const submitGenRef = useRef(0);
  const metaAbortRef = useRef<AbortController | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const draftAbortRef = useRef<AbortController | null>(null);
  const submitAbortRef = useRef<AbortController | null>(null);

  const rotateOperationIds = useCallback(() => {
    setPurchaseOperationId(generateOperationId());
    setDraftOperationId(generateOperationId());
  }, []);

  // Reset ALL tenant-scoped state & abort in-flight work on identity/epoch change
  useEffect(() => {
    metaAbortRef.current?.abort();
    searchAbortRef.current?.abort();
    draftAbortRef.current?.abort();
    submitAbortRef.current?.abort();
    if (blurTimerRef.current) {
      globalThis.clearTimeout(blurTimerRef.current);
      blurTimerRef.current = null;
    }
    metaGenRef.current += 1;
    searchGenRef.current += 1;
    draftGenRef.current += 1;
    submitGenRef.current += 1;

    setSuppliers([]);
    setAccounts([]);
    setProducts([]);
    setServerSearch(null);
    setMetaLoading(false);
    setMetaError(null);
    setProductQuery('');
    setComboOpen(false);
    setActiveIndex(0);
    setSearchingProducts(false);

    setSupplierPartyId('');
    setSupplierBillRef('');
    setBusinessDate(todayLocalIso());
    setDueDate('');
    setNotes('');
    setDiscountText('0');
    setLines([]);
    setLandedCosts([]);
    setPayments([]);

    setActiveDraftId(null);
    setActiveDraftVersion(null);
    lastHydratedDraftIdRef.current = null;
    setDraftLabel('');
    setSaveDraftDialogOpen(false);
    setDraftSaving(false);
    setDraftNotice(null);
    setDraftError(null);

    setSubmitting(false);
    setSubmitError(null);
    setReceiptPurchase(null);
    setPurchaseOperationId(generateOperationId());
    setDraftOperationId(generateOperationId());
  }, [identityKey]);

  // Load suppliers, products (initial batch), and active non-loan money accounts
  useEffect(() => {
    if (!accessToken || !canCreate) return;
    metaAbortRef.current?.abort();
    const controller = new AbortController();
    metaAbortRef.current = controller;
    const gen = ++metaGenRef.current;

    setMetaLoading(true);
    setMetaError(null);

    const tasks: Promise<void>[] = [];

    if (canSeeSuppliers) {
      tasks.push(
        readPurchaseSuppliers(accessToken, { status: 'ACTIVE', limit: 200 }, controller.signal).then((res) => {
          if (metaGenRef.current !== gen || controller.signal.aborted) return;
          setSuppliers(res.data);
          setSupplierPartyId((prev) => (prev ? prev : (res.data[0]?.id ?? '')));
        }),
      );
    }

    if (canSeeProducts) {
      tasks.push(
        readProducts(accessToken, { status: 'ACTIVE', limit: 100 }, controller.signal).then((res) => {
          if (metaGenRef.current !== gen || controller.signal.aborted) return;
          setProducts(res.data);
        }),
      );
    }

    if (canSeeAccounts) {
      tasks.push(
        readMoneyAccounts(accessToken, {}, controller.signal).then((res) => {
          if (metaGenRef.current !== gen || controller.signal.aborted) return;
          const eligible = res.accounts.filter((a) => a.status === 'ACTIVE' && a.type !== 'LOAN');
          setAccounts(eligible);
        }),
      );
    }

    Promise.all(tasks)
      .catch((err: unknown) => {
        if (metaGenRef.current !== gen || controller.signal.aborted) return;
        const msg = err instanceof ApiError ? err.message : textRef.current('Failed to load purchase data.', 'ক্রয়ের তথ্য লোড করা যায়নি।');
        setMetaError(msg);
      })
      .finally(() => {
        if (metaGenRef.current === gen && !controller.signal.aborted) {
          setMetaLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [accessToken, canCreate, canSeeSuppliers, canSeeProducts, canSeeAccounts, identityKey]);

  // Live product search when query changes (supports Bangla nameBn via server search)
  useEffect(() => {
    if (!accessToken || !canCreate || !canSeeProducts) return;
    const trimmed = productQuery.trim();
    if (!trimmed) {
      searchAbortRef.current?.abort();
      searchGenRef.current += 1;
      setSearchingProducts(false);
      setServerSearch(null);
      return;
    }

    searchAbortRef.current?.abort();
    const controller = new AbortController();
    searchAbortRef.current = controller;
    const gen = ++searchGenRef.current;

    const timer = globalThis.setTimeout(() => {
      setSearchingProducts(true);
      readProducts(accessToken, { status: 'ACTIVE', search: trimmed.slice(0, 80), limit: 40 }, controller.signal)
        .then((res) => {
          if (searchGenRef.current !== gen || controller.signal.aborted) return;
          setServerSearch({ query: trimmed, items: res.data });
          setProducts((prev) => {
            const byId = new Map<string, ServerProduct>();
            for (const p of res.data) byId.set(p.id, p);
            for (const p of prev) {
              if (!byId.has(p.id)) byId.set(p.id, p);
            }
            return Array.from(byId.values());
          });
        })
        .catch(() => {
          // Keep existing product list on transient search error
        })
        .finally(() => {
          if (searchGenRef.current === gen && !controller.signal.aborted) {
            setSearchingProducts(false);
          }
        });
    }, 180);

    return () => {
      globalThis.clearTimeout(timer);
      controller.abort();
    };
  }, [accessToken, canCreate, canSeeProducts, productQuery, identityKey]);

  // Hydrate server draft when ?draft=<ulid> is present (requires purchase.bill.view + purchase.bill.create + inventory.cost.view)
  const draftParam = searchParams.get('draft');
  const lastHydratedDraftIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!draftParam) {
      lastHydratedDraftIdRef.current = null;
      return;
    }
    if (!accessToken || !canResumeDraft || !ULID_RE.test(draftParam)) return;
    if (lastHydratedDraftIdRef.current === draftParam) return;
    draftAbortRef.current?.abort();
    const controller = new AbortController();
    draftAbortRef.current = controller;
    const gen = ++draftGenRef.current;

    setDraftError(null);
    readPurchaseDraft(accessToken, draftParam, controller.signal)
      .then((env) => {
        if (draftGenRef.current !== gen || controller.signal.aborted) return;
        lastHydratedDraftIdRef.current = draftParam;
        const d: ServerPurchaseDraft = env.data;
        if (d.deletedAt !== null) {
          setDraftError(
            textRef.current(
              'This draft is in the 30-day recycle bin. Restore it first from Purchase Drafts.',
              'এই ড্রাফটটি রিসাইকেল বিনে আছে। আগে ড্রাফট তালিকা থেকে পুনরুদ্ধার করুন।',
            ),
          );
          return;
        }
        setActiveDraftId(d.id);
        setActiveDraftVersion(d.version);
        setDraftLabel(d.label);
        const cart = isRecord(d.cart) ? d.cart : {};
        if (typeof cart.supplierPartyId === 'string' && ULID_RE.test(cart.supplierPartyId)) {
          setSupplierPartyId(cart.supplierPartyId);
        }
        setSupplierBillRef(typeof cart.supplierBillRef === 'string' ? cart.supplierBillRef : '');
        setBusinessDate(
          typeof cart.businessDate === 'string' && isValidCalendarDateStr(cart.businessDate)
            ? cart.businessDate
            : d.businessDate,
        );
        setDueDate(
          typeof cart.dueDate === 'string' && isValidCalendarDateStr(cart.dueDate) ? cart.dueDate : '',
        );
        setNotes(typeof cart.notes === 'string' ? cart.notes : '');
        setDiscountText(typeof cart.discountText === 'string' ? cart.discountText : '0');

        if (Array.isArray(cart.lines)) {
          const restoredLines: PurchaseCartLine[] = [];
          for (const rawLine of cart.lines) {
            if (!isRecord(rawLine) || typeof rawLine.productId !== 'string' || !ULID_RE.test(rawLine.productId)) {
              continue;
            }
            const baseUnitId = typeof rawLine.baseUnitId === 'string' ? rawLine.baseUnitId : '';
            const selectedUnitId = typeof rawLine.selectedUnitId === 'string' ? rawLine.selectedUnitId : baseUnitId;
            restoredLines.push({
              key: typeof rawLine.key === 'string' && rawLine.key ? rawLine.key : generateOperationId(),
              productId: rawLine.productId,
              productName: typeof rawLine.productName === 'string' ? rawLine.productName : 'Product',
              baseUnitId,
              baseUnitName: typeof rawLine.baseUnitName === 'string' ? rawLine.baseUnitName : 'Piece',
              conversionUnitId: typeof rawLine.conversionUnitId === 'string' ? rawLine.conversionUnitId : null,
              conversionUnitName: typeof rawLine.conversionUnitName === 'string' ? rawLine.conversionUnitName : null,
              conversionFactorMilli:
                typeof rawLine.conversionFactorMilli === 'number' && Number.isSafeInteger(rawLine.conversionFactorMilli)
                  ? rawLine.conversionFactorMilli
                  : null,
              selectedUnitId,
              qtyText: typeof rawLine.qtyText === 'string' ? rawLine.qtyText : '1',
              unitPriceText: typeof rawLine.unitPriceText === 'string' ? rawLine.unitPriceText : '0',
              tracksExpiry: Boolean(rawLine.tracksExpiry),
              expiryDate: typeof rawLine.expiryDate === 'string' ? rawLine.expiryDate : '',
            });
          }
          setLines(restoredLines);
        }

        if (Array.isArray(cart.landedCosts)) {
          const restoredLc: InlineLandedCostRow[] = [];
          for (const rawLc of cart.landedCosts) {
            if (!isRecord(rawLc)) continue;
            const cat = LANDED_CATEGORIES.some((c) => c.value === rawLc.category)
              ? (rawLc.category as PurchaseLandedCostCategory)
              : 'TRANSPORT';
            const meth = LANDED_METHODS.some((m) => m.value === rawLc.method)
              ? (rawLc.method as PurchaseLandedCostMethod)
              : 'BY_VALUE';
            const manualAllocations: Record<string, string> = {};
            if (isRecord(rawLc.manualAllocations)) {
              for (const [k, v] of Object.entries(rawLc.manualAllocations)) {
                if (typeof v === 'string') manualAllocations[k] = v;
              }
            }
            restoredLc.push({
              key: typeof rawLc.key === 'string' && rawLc.key ? rawLc.key : generateOperationId(),
              category: cat,
              method: meth,
              amountText: typeof rawLc.amountText === 'string' ? rawLc.amountText : '',
              paidAccountCode: typeof rawLc.paidAccountCode === 'string' ? rawLc.paidAccountCode : '',
              description: typeof rawLc.description === 'string' ? rawLc.description : '',
              manualAllocations,
            });
          }
          setLandedCosts(restoredLc);
        }

        if (Array.isArray(cart.payments)) {
          const restoredPays: PurchasePaymentRow[] = [];
          for (const rawPay of cart.payments) {
            if (!isRecord(rawPay) || typeof rawPay.accountCode !== 'string') continue;
            restoredPays.push({
              key: typeof rawPay.key === 'string' && rawPay.key ? rawPay.key : generateOperationId(),
              accountCode: rawPay.accountCode,
              amountText: typeof rawPay.amountText === 'string' ? rawPay.amountText : '',
            });
          }
          setPayments(restoredPays);
        }

        setDraftNotice(
          textRef.current(
            `Resumed draft "${d.label}" (v${d.version}).`,
            `"${d.label}" ড্রাফট চালু করা হয়েছে (v${d.version})।`,
          ),
        );
        rotateOperationIds();
      })
      .catch((err: unknown) => {
        if (draftGenRef.current !== gen || controller.signal.aborted) return;
        const msg =
          err instanceof ApiError
            ? err.message
            : textRef.current('Could not load purchase draft.', 'ক্রয় ড্রাফট লোড করা যায়নি।');
        setDraftError(msg);
      });

    return () => {
      controller.abort();
    };
  }, [accessToken, canResumeDraft, draftParam, identityKey, rotateOperationIds]);

  const filteredProducts = useMemo(() => {
    const trimmed = productQuery.trim();
    if (!trimmed) return products.filter((p) => p.status === 'ACTIVE').slice(0, 20);
    // Trust live server search results directly so Bangla `name_bn` matches are never stripped client-side
    if (serverSearch && serverSearch.query === trimmed) {
      return serverSearch.items.filter((p) => p.status === 'ACTIVE').slice(0, 20);
    }
    const q = trimmed.toLowerCase();
    return products
      .filter((p) => {
        if (p.status !== 'ACTIVE') return false;
        return (
          p.name.toLowerCase().includes(q) ||
          p.displayName.toLowerCase().includes(q) ||
          (p.sku && p.sku.toLowerCase().includes(q)) ||
          (p.barcode && p.barcode.toLowerCase().includes(q))
        );
      })
      .slice(0, 20);
  }, [products, productQuery, serverSearch]);

  useEffect(() => {
    setActiveIndex(0);
  }, [productQuery, filteredProducts.length]);

  useEffect(() => {
    if (!comboOpen) return;
    const activeProd = filteredProducts[activeIndex];
    if (!activeProd) return;
    const el = document.getElementById(`purchase-product-opt-${activeProd.id}`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [comboOpen, activeIndex, filteredProducts]);

  const addProductToCart = useCallback(
    (product: ServerProduct) => {
      setLines((prev) => {
        const existingIdx = prev.findIndex(
          (l) => l.productId === product.id && l.selectedUnitId === product.baseUnitId && !l.expiryDate,
        );
        if (existingIdx >= 0) {
          const next = [...prev];
          const cur = next[existingIdx];
          const curMilli = parseQtyInputToMilli(cur.qtyText) ?? 0;
          next[existingIdx] = {
            ...cur,
            qtyText: formatQtyMilli(curMilli + 1000),
          };
          return next;
        }
        const defaultPriceMinor = canSeeCosts && typeof product.purchasePriceMinor === 'number'
          ? product.purchasePriceMinor
          : 0;
        return [
          ...prev,
          {
            key: generateOperationId(),
            productId: product.id,
            productName: product.name,
            baseUnitId: product.baseUnitId,
            baseUnitName: product.baseUnitName,
            conversionUnitId: product.conversion?.unitId ?? null,
            conversionUnitName: product.conversion?.unitName ?? null,
            conversionFactorMilli: product.conversion?.factorQty ?? null,
            selectedUnitId: product.baseUnitId,
            qtyText: '1',
            unitPriceText: formatMinorToTakaInput(defaultPriceMinor),
            tracksExpiry: product.tracksExpiry,
            expiryDate: '',
          },
        ];
      });
      setProductQuery('');
      setComboOpen(false);
      setSubmitError(null);
      rotateOperationIds();
      globalThis.setTimeout(() => searchInputRef.current?.focus(), 0);
    },
    [canSeeCosts, rotateOperationIds],
  );

  const handleUnitChange = useCallback(
    (lineKey: string, nextUnitId: string) => {
      setLines((prev) =>
        prev.map((l) => {
          if (l.key !== lineKey || l.selectedUnitId === nextUnitId) return l;
          const curPrice = parseTakaInputToMinor(l.unitPriceText);
          let nextPriceText = l.unitPriceText;
          if (curPrice !== null && curPrice > 0 && l.conversionFactorMilli && l.conversionFactorMilli > 0) {
            if (nextUnitId === l.conversionUnitId && l.selectedUnitId === l.baseUnitId) {
              const scaled = roundHalfUpDiv(BigInt(curPrice) * BigInt(l.conversionFactorMilli), 1000n);
              nextPriceText = formatMinorToTakaInput(scaled);
            } else if (nextUnitId === l.baseUnitId && l.selectedUnitId === l.conversionUnitId) {
              const scaled = roundHalfUpDiv(BigInt(curPrice) * 1000n, BigInt(l.conversionFactorMilli));
              nextPriceText = formatMinorToTakaInput(scaled);
            }
          }
          return { ...l, selectedUnitId: nextUnitId, unitPriceText: nextPriceText };
        }),
      );
      setSubmitError(null);
      rotateOperationIds();
    },
    [rotateOperationIds],
  );

  // Totals preview (exact BigInt)
  const totals = useMemo(() => {
    const parsedLines = lines.map((l) => ({
      qtyMilli: parseQtyInputToMilli(l.qtyText) ?? 0,
      unitPriceMinor: parseTakaInputToMinor(l.unitPriceText) ?? 0,
    }));
    const parsedDiscount = parseTakaInputToMinor(discountText) ?? 0;
    const parsedLanded = landedCosts.map((lc) => ({
      amountMinor: parseTakaInputToMinor(lc.amountText) ?? 0,
      paidAccountCode: lc.paidAccountCode || null,
    }));
    const parsedPays = payments.map((p) => ({
      amountMinor: parseTakaInputToMinor(p.amountText) ?? 0,
    }));
    return computePurchaseTotals(parsedLines, parsedDiscount, parsedLanded, parsedPays);
  }, [lines, discountText, landedCosts, payments]);

  // MOD-005 tracked-drawer Cash Session ON check across BOTH payments[] and paid landedCosts[]
  const accountsByCode = useMemo(() => {
    const map = new Map<string, ServerMoneyAccount>();
    for (const acc of accounts) {
      map.set(wireMoneyAccountCode(acc), acc);
    }
    return map;
  }, [accounts]);

  const usesTrackedCashDrawer = useMemo(() => {
    for (const p of payments) {
      const amt = parseTakaInputToMinor(p.amountText) ?? 0;
      if (amt > 0) {
        const acc = accountsByCode.get(p.accountCode);
        if (acc && acc.type === 'CASH' && acc.isDrawer) return true;
      }
    }
    for (const lc of landedCosts) {
      const amt = parseTakaInputToMinor(lc.amountText) ?? 0;
      if (amt > 0 && lc.paidAccountCode) {
        const acc = accountsByCode.get(lc.paidAccountCode);
        if (acc && acc.type === 'CASH' && acc.isDrawer) return true;
      }
    }
    return false;
  }, [payments, landedCosts, accountsByCode]);

  const cashDrawerBlocked = Boolean(cash?.enabled && !cash?.sessionOpen && usesTrackedCashDrawer);

  // Payment row helpers
  const addPaymentRow = useCallback(
    (prefillMinor?: number) => {
      if (accounts.length === 0 || payments.length >= 10) return;
      const used = new Set(payments.map((p) => p.accountCode));
      const candidate = accounts.find((a) => !used.has(wireMoneyAccountCode(a))) ?? accounts[0];
      const code = wireMoneyAccountCode(candidate);
      const amountMinor = prefillMinor !== undefined ? prefillMinor : totals.dueMinor;
      setPayments((prev) => [
        ...prev,
        {
          key: generateOperationId(),
          accountCode: code,
          amountText: amountMinor > 0 ? formatMinorToTakaInput(amountMinor) : '',
        },
      ]);
      setSubmitError(null);
      rotateOperationIds();
    },
    [accounts, payments, totals.dueMinor, rotateOperationIds],
  );

  const payExactSupplierBill = useCallback(() => {
    if (accounts.length === 0) return;
    const defaultAcc = accounts.find((a) => a.type === 'CASH') ?? accounts[0];
    setPayments([
      {
        key: generateOperationId(),
        accountCode: wireMoneyAccountCode(defaultAcc),
        amountText: formatMinorToTakaInput(totals.supplierGrandTotalMinor),
      },
    ]);
    setSubmitError(null);
    rotateOperationIds();
  }, [accounts, totals.supplierGrandTotalMinor, rotateOperationIds]);

  // Landed cost helpers
  const addLandedCostRow = useCallback(() => {
    if (landedCosts.length >= 20) return;
    setLandedCosts((prev) => [
      ...prev,
      {
        key: generateOperationId(),
        category: 'TRANSPORT',
        method: 'BY_VALUE',
        amountText: '',
        paidAccountCode: '',
        description: '',
        manualAllocations: {},
      },
    ]);
    setSubmitError(null);
    rotateOperationIds();
  }, [landedCosts.length, rotateOperationIds]);

  const autoSplitManualLandedCost = useCallback(
    (lcKey: string) => {
      if (lines.length === 0) return;
      setLandedCosts((prev) =>
        prev.map((lc) => {
          if (lc.key !== lcKey) return lc;
          const totalMinor = parseTakaInputToMinor(lc.amountText);
          if (totalMinor === null || totalMinor <= 0) return lc;
          const nextMap: Record<string, string> = {};
          const each = Math.floor(totalMinor / lines.length);
          let rem = totalMinor - each * lines.length;
          for (const line of lines) {
            const share = each + (rem > 0 ? 1 : 0);
            if (rem > 0) rem -= 1;
            nextMap[line.key] = formatMinorToTakaInput(share);
          }
          return { ...lc, manualAllocations: nextMap };
        }),
      );
      rotateOperationIds();
    },
    [lines, rotateOperationIds],
  );

  // Build JSON-safe draft cart snapshot
  const buildDraftPayload = useCallback(
    (labelText: string) => {
      const selectedSupplier = suppliers.find((s) => s.id === supplierPartyId) ?? null;
      const cleanLines = lines.map((l) => ({
        key: l.key,
        productId: l.productId,
        productName: l.productName,
        baseUnitId: l.baseUnitId,
        baseUnitName: l.baseUnitName,
        conversionUnitId: l.conversionUnitId,
        conversionUnitName: l.conversionUnitName,
        conversionFactorMilli: l.conversionFactorMilli,
        selectedUnitId: l.selectedUnitId,
        qtyText: l.qtyText,
        unitPriceText: l.unitPriceText,
        tracksExpiry: l.tracksExpiry,
        expiryDate: l.expiryDate,
      }));
      const cleanLanded = landedCosts.map((lc) => ({
        key: lc.key,
        category: lc.category,
        method: lc.method,
        amountText: lc.amountText,
        paidAccountCode: lc.paidAccountCode,
        description: lc.description,
        manualAllocations: lc.manualAllocations,
      }));
      const cleanPayments = payments.map((p) => ({
        key: p.key,
        accountCode: p.accountCode,
        amountText: p.amountText,
      }));
      return {
        label: labelText.trim().slice(0, 80).trim(),
        supplierName: selectedSupplier ? selectedSupplier.name.trim().slice(0, 120).trim() : null,
        itemCount: cleanLines.length,
        grandTotalMinor: totals.supplierGrandTotalMinor,
        cart: {
          schemaVersion: 1,
          supplierPartyId: supplierPartyId || null,
          supplierBillRef,
          businessDate,
          dueDate,
          notes,
          discountText,
          lines: cleanLines,
          landedCosts: cleanLanded,
          payments: cleanPayments,
        },
      };
    },
    [
      suppliers,
      supplierPartyId,
      lines,
      landedCosts,
      payments,
      totals.supplierGrandTotalMinor,
      supplierBillRef,
      businessDate,
      dueDate,
      notes,
      discountText,
    ],
  );

  // Save or Update 30-day non-posting Purchase Draft
  const handleSaveDraft = useCallback(async () => {
    if (!accessToken || !canSaveDraft || draftSaving) return;
    const trimmedLabel = draftLabel.trim();
    if (!trimmedLabel || trimmedLabel.length > 80) {
      setDraftError(
        textRef.current('Draft label must be 1–80 characters.', 'ড্রাফটের নাম ১ থেকে ৮০ অক্ষরের হতে হবে।'),
      );
      return;
    }

    draftAbortRef.current?.abort();
    const controller = new AbortController();
    draftAbortRef.current = controller;
    const gen = ++draftGenRef.current;

    setDraftSaving(true);
    setDraftError(null);
    setDraftNotice(null);

    try {
      const basePayload = buildDraftPayload(trimmedLabel);
      const saved =
        activeDraftId && activeDraftVersion !== null
          ? await updatePurchaseDraft(
              accessToken,
              activeDraftId,
              { ...basePayload, expectedVersion: activeDraftVersion },
              controller.signal,
            )
          : await createPurchaseDraft(
              accessToken,
              { ...basePayload, operationId: draftOperationId },
              controller.signal,
            );

      if (draftGenRef.current !== gen || controller.signal.aborted) return;
      setActiveDraftId(saved.data.id);
      setActiveDraftVersion(saved.data.version);
      lastHydratedDraftIdRef.current = saved.data.id;
      setDraftLabel(saved.data.label);
      setSaveDraftDialogOpen(false);
      setDraftOperationId(generateOperationId());
      setDraftNotice(
        textRef.current(
          `Saved draft "${saved.data.label}" (v${saved.data.version}) — non-posting, 30-day recovery enabled.`,
          `"${saved.data.label}" ড্রাফট সংরক্ষিত হয়েছে (v${saved.data.version}) — কোনো স্টক বা হিসাব পোস্ট হয়নি।`,
        ),
      );
      if (canResumeDraft) {
        const nextParams = new URLSearchParams(searchParams);
        nextParams.set('draft', saved.data.id);
        setSearchParams(nextParams, { replace: true });
      }
    } catch (err: unknown) {
      if (draftGenRef.current !== gen || controller.signal.aborted) return;
      const msg =
        err instanceof ApiError
          ? err.message
          : textRef.current('Failed to save purchase draft.', 'ক্রয় ড্রাফট সংরক্ষণ করা যায়নি।');
      setDraftError(msg);
    } finally {
      if (draftGenRef.current === gen && !controller.signal.aborted) {
        setDraftSaving(false);
      }
    }
  }, [
    accessToken,
    canSaveDraft,
    canResumeDraft,
    draftSaving,
    draftLabel,
    buildDraftPayload,
    activeDraftId,
    activeDraftVersion,
    draftOperationId,
    searchParams,
    setSearchParams,
  ]);

  // Post atomic purchase bill
  const handlePostPurchase = useCallback(async () => {
    if (!accessToken || !canCreate || submitting) return;
    setSubmitError(null);

    if (!supplierPartyId || !ULID_RE.test(supplierPartyId)) {
      setSubmitError(textRef.current('Select an active supplier.', 'একজন সক্রিয় সরবরাহকারী নির্বাচন করুন।'));
      return;
    }
    if (lines.length === 0) {
      setSubmitError(textRef.current('Add at least one product to the purchase.', 'কমপক্ষে একটি পণ্য যোগ করুন।'));
      return;
    }
    if (businessDate && !isValidCalendarDateStr(businessDate)) {
      setSubmitError(textRef.current('Enter a valid business date.', 'সঠিক তারিখ দিন।'));
      return;
    }
    if (dueDate && !isValidCalendarDateStr(dueDate)) {
      setSubmitError(textRef.current('Enter a valid due date.', 'সঠিক পরিশোধের তারিখ দিন।'));
      return;
    }
    if (dueDate && businessDate && dueDate < businessDate) {
      setSubmitError(
        textRef.current('Due date cannot be earlier than business date.', 'পরিশোধের তারিখ বিলের তারিখের আগে হতে পারে না।'),
      );
      return;
    }
    if (cashDrawerBlocked) {
      setSubmitError(
        textRef.current(
          'Cash Session is ON and closed. Open Cash Day before posting a cash payment or cash landed cost.',
          'ক্যাশ সেশন চালু কিন্তু বন্ধ আছে। ক্যাশ পেমেন্ট পোস্ট করতে আগে ক্যাশ ডে খুলুন।',
        ),
      );
      return;
    }

    // Strictly validate every cart line input
    const wireLines: Array<{
      productId: string;
      qty: number;
      purchaseUnitId?: string | null;
      unitPriceMinor: number;
      expiryDate?: string | null;
    }> = [];
    let itemsTotalCheck = 0;

    for (let i = 0; i < lines.length; i += 1) {
      const l = lines[i];
      const qtyMilli = parseQtyInputToMilli(l.qtyText);
      if (qtyMilli === null || qtyMilli <= 0) {
        setSubmitError(
          textRef.current(
            `Enter a valid positive quantity for "${l.productName}".`,
            `"${l.productName}"-এর সঠিক পরিমাণ দিন।`,
          ),
        );
        return;
      }
      const unitPriceMinor = parseTakaInputToMinor(l.unitPriceText);
      if (unitPriceMinor === null || unitPriceMinor < 0) {
        setSubmitError(
          textRef.current(
            `Enter a valid unit cost for "${l.productName}".`,
            `"${l.productName}"-এর সঠিক দর দিন।`,
          ),
        );
        return;
      }
      if (l.expiryDate && !isValidCalendarDateStr(l.expiryDate)) {
        setSubmitError(
          textRef.current(
            `Enter a valid expiry date for "${l.productName}".`,
            `"${l.productName}"-এর সঠিক মেয়াদের তারিখ দিন।`,
          ),
        );
        return;
      }
      itemsTotalCheck += computePurchaseLineTotalMinor(qtyMilli, unitPriceMinor);
      wireLines.push({
        productId: l.productId,
        qty: qtyMilli,
        purchaseUnitId: l.selectedUnitId && l.selectedUnitId !== l.baseUnitId ? l.selectedUnitId : undefined,
        unitPriceMinor,
        expiryDate: l.expiryDate || undefined,
      });
    }

    // Strictly validate discount
    const discountMinor = parseTakaInputToMinor(discountText);
    if (discountMinor === null || discountMinor < 0) {
      setSubmitError(textRef.current('Enter a valid bill discount amount.', 'সঠিক ডিসকাউন্ট লিখুন।'));
      return;
    }
    if (discountMinor > itemsTotalCheck) {
      setSubmitError(
        textRef.current('Discount cannot exceed items subtotal.', 'ডিসকাউন্ট পণ্যের মোট মূল্যের বেশি হতে পারে না।'),
      );
      return;
    }

    // Strictly validate inline landed costs
    const wireLandedCosts: PostPurchaseInlineLandedCostInput[] = [];
    for (let i = 0; i < landedCosts.length; i += 1) {
      const lc = landedCosts[i];
      const amountMinor = parseTakaInputToMinor(lc.amountText);
      if (amountMinor === null || amountMinor <= 0) {
        setSubmitError(
          textRef.current(
            `Enter a valid positive amount for landed cost #${i + 1}.`,
            `অতিরিক্ত খরচ #${i + 1}-এর সঠিক পরিমাণ দিন।`,
          ),
        );
        return;
      }
      if (lc.description.trim().length > 200) {
        setSubmitError(
          textRef.current(
            `Landed cost #${i + 1} description must be at most 200 characters.`,
            `অতিরিক্ত খরচ #${i + 1}-এর বিবরণ ২০০ অক্ষরের মধ্যে রাখুন।`,
          ),
        );
        return;
      }
      const entry: PostPurchaseInlineLandedCostInput = {
        category: lc.category,
        method: lc.method,
        amountMinor,
        description: lc.description.trim() || undefined,
        paidAccountCode: lc.paidAccountCode || undefined,
      };
      if (lc.method === 'MANUAL') {
        const allocations: Array<{ lineIndex: number; amountMinor: number }> = [];
        let allocSum = 0;
        for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
          const line = lines[lineIdx];
          const rawVal = lc.manualAllocations[line.key] ?? '0';
          const parsedAlloc = parseTakaInputToMinor(rawVal);
          if (parsedAlloc === null || parsedAlloc < 0) {
            setSubmitError(
              textRef.current(
                `Invalid manual allocation for landed cost #${i + 1} on "${line.productName}".`,
                `অতিরিক্ত খরচ #${i + 1}-এর ম্যানুয়াল ভাগ সঠিক নয়।`,
              ),
            );
            return;
          }
          allocations.push({ lineIndex: lineIdx, amountMinor: parsedAlloc });
          allocSum += parsedAlloc;
        }
        if (allocSum !== amountMinor) {
          setSubmitError(
            textRef.current(
              `Manual allocations for landed cost #${i + 1} (${formatTaka(allocSum)}) must equal ${formatTaka(amountMinor)}.`,
              `অতিরিক্ত খরচ #${i + 1}-এর ম্যানুয়াল যোগফল (${formatTaka(allocSum)}) মোট খরচের (${formatTaka(amountMinor)}) সমান হতে হবে।`,
            ),
          );
          return;
        }
        entry.allocations = allocations;
      }
      wireLandedCosts.push(entry);
    }

    // Strictly validate split payments
    const wirePayments: Array<{ accountCode: string; amountMinor: number }> = [];
    for (let i = 0; i < payments.length; i += 1) {
      const p = payments[i];
      if (!p.amountText.trim()) continue;
      const amountMinor = parseTakaInputToMinor(p.amountText);
      if (amountMinor === null || amountMinor < 0) {
        setSubmitError(
          textRef.current(`Enter a valid amount for payment split #${i + 1}.`, `পেমেন্ট #${i + 1}-এর সঠিক পরিমাণ দিন।`),
        );
        return;
      }
      if (amountMinor === 0) continue;
      if (!p.accountCode) {
        setSubmitError(
          textRef.current(`Select an account for payment split #${i + 1}.`, `পেমেন্ট #${i + 1}-এর অ্যাকাউন্ট নির্বাচন করুন।`),
        );
        return;
      }
      wirePayments.push({ accountCode: p.accountCode, amountMinor });
    }

    submitAbortRef.current?.abort();
    const controller = new AbortController();
    submitAbortRef.current = controller;
    const gen = ++submitGenRef.current;

    setSubmitting(true);
    try {
      const result = await postConnectedPurchase(
        accessToken,
        {
          supplierPartyId,
          supplierBillRef: supplierBillRef.trim() || undefined,
          businessDate: businessDate || undefined,
          dueDate: dueDate || undefined,
          notes: notes.trim() || undefined,
          discountMinor,
          lines: wireLines,
          landedCosts: wireLandedCosts.length > 0 ? wireLandedCosts : undefined,
          payments: wirePayments.length > 0 ? wirePayments : undefined,
          draftId: activeDraftId ?? undefined,
        },
        purchaseOperationId,
        controller.signal,
      );

      if (submitGenRef.current !== gen || controller.signal.aborted) return;

      setReceiptPurchase(result.data);
      void cashRefreshRef.current?.().catch(() => undefined);
      setLines([]);
      setLandedCosts([]);
      setPayments([]);
      setDiscountText('0');
      setSupplierBillRef('');
      setDueDate('');
      setNotes('');
      setActiveDraftId(null);
      setActiveDraftVersion(null);
      lastHydratedDraftIdRef.current = null;
      setDraftLabel('');
      setDraftNotice(null);
      setPurchaseOperationId(generateOperationId());
      setDraftOperationId(generateOperationId());
      if (searchParams.has('draft')) {
        const nextParams = new URLSearchParams(searchParams);
        nextParams.delete('draft');
        setSearchParams(nextParams, { replace: true });
      }
    } catch (err: unknown) {
      if (submitGenRef.current !== gen || controller.signal.aborted) return;
      const msg =
        err instanceof ApiError
          ? err.message
          : textRef.current('Failed to post purchase bill.', 'ক্রয় বিল পোস্ট করা যায়নি।');
      setSubmitError(msg);
    } finally {
      if (submitGenRef.current === gen && !controller.signal.aborted) {
        setSubmitting(false);
      }
    }
  }, [
    accessToken,
    canCreate,
    submitting,
    supplierPartyId,
    lines,
    businessDate,
    dueDate,
    cashDrawerBlocked,
    discountText,
    landedCosts,
    payments,
    supplierBillRef,
    notes,
    activeDraftId,
    purchaseOperationId,
    searchParams,
    setSearchParams,
  ]);

  if (!canCreate) {
    return (
      <section
        data-connected-purchase-editor-denied=""
        className="mx-auto max-w-2xl rounded-xl border border-border bg-card p-6 text-center shadow-card"
      >
        <ReceiptText className="mx-auto mb-2 size-8 text-ink-400" aria-hidden="true" />
        <h1 className="text-base font-semibold text-ink">
          {text('Purchase creation access required', 'ক্রয় বিল তৈরির অনুমতি প্রয়োজন')}
        </h1>
        <p className="mt-1 text-[13px] text-ink-500">
          {text(
            'Your role does not include purchase.bill.create permission.',
            'আপনার রোলে নতুন ক্রয় বিল তৈরির অনুমতি নেই।',
          )}
        </p>
        <div className="mt-4">
          <Button type="button" variant="outline" onClick={() => navigate('/app/purchases')}>
            {text('Back to Purchases', 'ক্রয় তালিকায় ফিরুন')}
          </Button>
        </div>
      </section>
    );
  }

  const missingPrereqs = !canSeeSuppliers || !canSeeProducts;

  return (
    <section
      data-connected-purchase-editor=""
      aria-label={text('New Purchase Bill', 'নতুন ক্রয় বিল')}
      className="mx-auto max-w-6xl space-y-4"
    >
      <PageHeader
        title={text('New Purchase Bill', 'নতুন ক্রয় বিল')}
        description={text(
          'Receive supplier stock, allocate landed costs, split payments, or save a 30-day non-posting draft.',
          'সরবরাহকারীর কাছ থেকে পণ্য গ্রহণ করুন, অতিরিক্ত খরচ বণ্টন করুন বা ৩০ দিনের ড্রাফট সংরক্ষণ করুন।',
        )}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {canViewBills && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => navigate('/app/purchases')}
              >
                <ArrowLeft className="size-4" aria-hidden="true" />
                {text('Purchase Bills', 'ক্রয় তালিকা')}
              </Button>
            )}
            {canSaveDraft && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1.5"
                data-purchase-open-save-draft=""
                onClick={() => {
                  setDraftError(null);
                  if (!draftLabel.trim()) {
                    const supplier = suppliers.find((s) => s.id === supplierPartyId);
                    const rawDefault = supplier
                      ? `${supplier.name} (${businessDate || todayLocalIso()})`
                      : `Purchase Draft ${businessDate || todayLocalIso()}`;
                    setDraftLabel(rawDefault.slice(0, 80).trim());
                    if (!activeDraftId) setDraftOperationId(generateOperationId());
                  }
                  setSaveDraftDialogOpen(true);
                }}
              >
                <Save className="size-4" aria-hidden="true" />
                {activeDraftId
                  ? text(`Update Draft (v${activeDraftVersion ?? 1})`, `ড্রাফট আপডেট (v${activeDraftVersion ?? 1})`)
                  : text('Save Draft', 'ড্রাফট সংরক্ষণ')}
              </Button>
            )}
          </div>
        }
      />

      {missingPrereqs && (
        <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-[13px] text-amber-900">
          {text(
            'Creating a purchase requires both Supplier view (party.supplier.view) and Product view (catalog.product.view) permissions.',
            'ক্রয় বিল তৈরি করতে সরবরাহকারী ও পণ্য দেখার অনুমতি প্রয়োজন।',
          )}
        </div>
      )}

      {metaError && (
        <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-[13px] text-rose-800">
          {metaError}
        </div>
      )}

      {activeDraftId && (
        <div
          data-purchase-active-draft-banner=""
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-teal-200 bg-teal-50/70 px-3 py-2 text-[13px] text-teal-900"
        >
          <span className="inline-flex items-center gap-1.5 font-medium">
            <FileClock className="size-4 text-teal-700" aria-hidden="true" />
            {text(
              `Editing Draft "${draftLabel}" (v${activeDraftVersion ?? 1}) · Auto-deleted when bill is posted`,
              `ড্রাফট "${draftLabel}" (v${activeDraftVersion ?? 1}) · বিল পোস্ট হলে ড্রাফট স্বয়ংক্রিয়ভাবে মুছে যাবে`,
            )}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setActiveDraftId(null);
              setActiveDraftVersion(null);
              lastHydratedDraftIdRef.current = null;
              setDraftLabel('');
              setDraftNotice(null);
              if (searchParams.has('draft')) {
                const next = new URLSearchParams(searchParams);
                next.delete('draft');
                setSearchParams(next, { replace: true });
              }
              rotateOperationIds();
            }}
          >
            {text('Detach Draft', 'ড্রাফট বিচ্ছিন্ন করুন')}
          </Button>
        </div>
      )}

      {draftNotice && (
        <div
          role="status"
          data-purchase-draft-notice=""
          className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[13px] text-emerald-900"
        >
          {draftNotice}
        </div>
      )}

      {draftError && (
        <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[13px] text-rose-800">
          {draftError}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left column: Supplier metadata + Product Search + Cart + Landed Costs */}
        <div className="min-w-0 space-y-4 lg:col-span-8">
          {/* Bill Header Card */}
          <div className="rounded-xl border border-border bg-card p-4 shadow-card">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="sm:col-span-2">
                <label htmlFor="purchase-supplier-select" className="mb-1 block text-xs font-medium text-ink-600">
                  {text('Supplier *', 'সরবরাহকারী *')}
                </label>
                <AppSelect
                  id="purchase-supplier-select"
                  label={text('Supplier', 'সরবরাহকারী')}
                  value={supplierPartyId}
                  disabled={metaLoading || suppliers.length === 0}
                  onChange={(val) => {
                    setSupplierPartyId(val);
                    setSubmitError(null);
                    rotateOperationIds();
                  }}
                  placeholder={text('Select supplier', 'সরবরাহকারী বেছে নিন')}
                  options={suppliers.map((s) => ({
                    value: s.id,
                    label: s.phone ? `${s.name} (${s.phone})` : s.name,
                  }))}
                />
              </div>

              <div>
                <label htmlFor="purchase-bill-ref" className="mb-1 block text-xs font-medium text-ink-600">
                  {text('Supplier Bill Ref', 'সরবরাহকারী বিল নং')}
                </label>
                <Input
                  id="purchase-bill-ref"
                  value={supplierBillRef}
                  maxLength={80}
                  placeholder={text('e.g. SUP-INV-88', 'যেমন SUP-INV-88')}
                  onChange={(e) => {
                    setSupplierBillRef(e.target.value);
                    rotateOperationIds();
                  }}
                />
              </div>

              <div>
                <label htmlFor="purchase-business-date" className="mb-1 block text-xs font-medium text-ink-600">
                  {text('Bill Date', 'বিলের তারিখ')}
                </label>
                <Input
                  id="purchase-business-date"
                  type="date"
                  value={businessDate}
                  onChange={(e) => {
                    setBusinessDate(e.target.value);
                    rotateOperationIds();
                  }}
                />
              </div>

              <div>
                <label htmlFor="purchase-due-date" className="mb-1 block text-xs font-medium text-ink-600">
                  {text('Due Date (optional)', 'পরিশোধের তারিখ')}
                </label>
                <Input
                  id="purchase-due-date"
                  type="date"
                  value={dueDate}
                  onChange={(e) => {
                    setDueDate(e.target.value);
                    rotateOperationIds();
                  }}
                />
              </div>

              <div className="sm:col-span-3">
                <label htmlFor="purchase-notes" className="mb-1 block text-xs font-medium text-ink-600">
                  {text('Notes (optional)', 'নোট (ঐচ্ছিক)')}
                </label>
                <Input
                  id="purchase-notes"
                  value={notes}
                  maxLength={1000}
                  placeholder={text('Delivery challan or batch note…', 'চালান বা ব্যাচ সংক্রান্ত নোট…')}
                  onChange={(e) => {
                    setNotes(e.target.value);
                    rotateOperationIds();
                  }}
                />
              </div>
            </div>
          </div>

          {/* Searchable Product Combobox + Inline Purchase Cart */}
          <div className="rounded-xl border border-border bg-card p-4 shadow-card">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-ink">
                {text('Purchase Items', 'ক্রয়ের পণ্য তালিকা')}
              </h2>
              <span className="text-[11px] text-ink-500">
                {text(`${lines.length} line(s)`, `${lines.length}টি আইটেম`)}
              </span>
            </div>

            {/* Searchable Product Combobox */}
            <div className="relative mb-3">
              <div className="relative">
                <Search
                  className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-400"
                  aria-hidden="true"
                />
                <Input
                  ref={searchInputRef}
                  data-purchase-product-search=""
                  role="combobox"
                  aria-expanded={comboOpen}
                  aria-controls={comboOpen ? 'purchase-product-listbox' : undefined}
                  aria-activedescendant={
                    comboOpen && filteredProducts[activeIndex]
                      ? `purchase-product-opt-${filteredProducts[activeIndex].id}`
                      : undefined
                  }
                  aria-label={text('Search products to add', 'যোগ করার জন্য পণ্য খুঁজুন')}
                  value={productQuery}
                  disabled={!canSeeProducts}
                  placeholder={text(
                    'Search product by name (English/বাংলা), SKU, or barcode…',
                    'পণ্যের নাম, SKU বা বারকোড দিয়ে খুঁজুন…',
                  )}
                  className="pr-9 pl-9"
                  onFocus={() => {
                    if (blurTimerRef.current) {
                      globalThis.clearTimeout(blurTimerRef.current);
                      blurTimerRef.current = null;
                    }
                    setComboOpen(true);
                  }}
                  onBlur={() => {
                    if (blurTimerRef.current) globalThis.clearTimeout(blurTimerRef.current);
                    blurTimerRef.current = globalThis.setTimeout(() => {
                      blurTimerRef.current = null;
                      setComboOpen(false);
                    }, 160);
                  }}
                  onChange={(e) => {
                    setProductQuery(e.target.value);
                    setComboOpen(true);
                  }}
                  onKeyDown={(e) => {
                    if (!comboOpen && (e.key === 'ArrowDown' || e.key === 'Enter')) {
                      setComboOpen(true);
                      return;
                    }
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setActiveIndex((idx) => (filteredProducts.length > 0 ? (idx + 1) % filteredProducts.length : 0));
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setActiveIndex((idx) =>
                        filteredProducts.length > 0 ? (idx - 1 + filteredProducts.length) % filteredProducts.length : 0,
                      );
                    } else if (e.key === 'Enter') {
                      e.preventDefault();
                      const chosen = filteredProducts[activeIndex];
                      if (chosen) addProductToCart(chosen);
                    } else if (e.key === 'Escape') {
                      setComboOpen(false);
                    }
                  }}
                />
                {productQuery && (
                  <button
                    type="button"
                    aria-label={text('Clear search', 'অনুসন্ধান মুছুন')}
                    className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-ink-400 hover:text-ink"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setProductQuery('');
                      searchInputRef.current?.focus();
                    }}
                  >
                    <X className="size-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>

              {comboOpen && (
                <div
                  id="purchase-product-listbox"
                  role="listbox"
                  data-purchase-product-listbox=""
                  className="absolute z-30 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border border-border bg-card shadow-lg"
                >
                  {searchingProducts && filteredProducts.length === 0 ? (
                    <div className="px-3 py-3 text-[13px] text-ink-500">
                      {text('Searching catalog…', 'পণ্য খোঁজা হচ্ছে…')}
                    </div>
                  ) : filteredProducts.length === 0 ? (
                    <div className="px-3 py-3 text-[13px] text-ink-500">
                      {text('No matching active products found.', 'কোনো মিল থাকা সক্রিয় পণ্য পাওয়া যায়নি।')}
                    </div>
                  ) : (
                    filteredProducts.map((p, idx) => {
                      const active = idx === activeIndex;
                      return (
                        <button
                          key={p.id}
                          id={`purchase-product-opt-${p.id}`}
                          type="button"
                          role="option"
                          aria-selected={active}
                          data-purchase-product-option={p.id}
                          className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[13px] transition-colors ${
                            active ? 'bg-teal-50 text-ink' : 'hover:bg-surface-hover text-ink'
                          }`}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            addProductToCart(p);
                          }}
                        >
                          <div className="min-w-0">
                            <div className="truncate font-medium text-ink">{p.name}</div>
                            <div className="truncate text-[11px] text-ink-500">
                              {p.sku ? `SKU: ${p.sku} · ` : ''}
                              {text('Stock', 'স্টক')}: {formatQtyMilli(p.stockQty)} {p.baseUnitName}
                              {p.conversion
                                ? ` · 1 ${p.conversion.unitName} = ${formatQtyMilli(p.conversion.factorQty)} ${p.baseUnitName}`
                                : ''}
                            </div>
                          </div>
                          <div className="shrink-0 text-right text-[12px] font-medium text-ink-700">
                            {canSeeCosts && typeof p.purchasePriceMinor === 'number'
                              ? formatTaka(p.purchasePriceMinor)
                              : '—'}
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </div>

            {/* Inline Editable Cart Table */}
            {lines.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border bg-surface-subtle/50 px-4 py-8 text-center text-[13px] text-ink-500">
                {text(
                  'Search and select products above to start building your purchase bill.',
                  'ক্রয় বিল তৈরি করতে উপরে পণ্য খুঁজে যোগ করুন।',
                )}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table data-erp-table="" className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b border-border text-[12px] font-medium text-ink-500">
                      <th className="py-2 pr-2">#</th>
                      <th className="py-2 pr-2">{text('Product', 'পণ্য')}</th>
                      <th className="py-2 pr-2">{text('Qty', 'পরিমাণ')}</th>
                      <th className="py-2 pr-2">{text('Unit', 'একক')}</th>
                      <th className="py-2 pr-2">{text('Unit Cost (৳)', 'ক্রয় দর (৳)')}</th>
                      <th className="py-2 pr-2">{text('Expiry', 'মেয়াদ')}</th>
                      <th className="py-2 pr-2 text-right">{text('Subtotal', 'মোট')}</th>
                      <th className="py-2 text-right">{text('Action', 'অ্যাকশন')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border text-[13px]">
                    {lines.map((line, idx) => {
                      const qtyMilli = parseQtyInputToMilli(line.qtyText) ?? 0;
                      const unitPriceMinor = parseTakaInputToMinor(line.unitPriceText) ?? 0;
                      const lineTotalMinor = computePurchaseLineTotalMinor(qtyMilli, unitPriceMinor);
                      const isConversionUnit =
                        Boolean(line.conversionUnitId) && line.selectedUnitId === line.conversionUnitId;
                      const baseQtyPreview =
                        isConversionUnit && line.conversionFactorMilli
                          ? roundHalfUpDiv(BigInt(qtyMilli) * BigInt(line.conversionFactorMilli), 1000n)
                          : qtyMilli;
                      const unitOptions = [
                        { value: line.baseUnitId, label: line.baseUnitName },
                        ...(line.conversionUnitId && line.conversionUnitName
                          ? [
                              {
                                value: line.conversionUnitId,
                                label: `${line.conversionUnitName} (${formatQtyMilli(line.conversionFactorMilli ?? 1000)} ${line.baseUnitName})`,
                              },
                            ]
                          : []),
                      ];

                      return (
                        <tr key={line.key} data-purchase-cart-row={idx}>
                          <td className="py-2 pr-2 text-ink-500">{idx + 1}</td>
                          <td className="min-w-[140px] py-2 pr-2">
                            <div className="font-medium text-ink">{line.productName}</div>
                            {isConversionUnit && (
                              <div data-table-helper="" className="text-[11px] text-teal-700">
                                = {formatQtyMilli(baseQtyPreview)} {line.baseUnitName}
                              </div>
                            )}
                          </td>
                          <td className="w-24 py-2 pr-2">
                            <Input
                              aria-label={text(`Quantity for ${line.productName}`, `${line.productName} পরিমাণ`)}
                              data-purchase-line-qty={idx}
                              value={line.qtyText}
                              inputMode="decimal"
                              onChange={(e) => {
                                const val = e.target.value;
                                setLines((prev) =>
                                  prev.map((item) => (item.key === line.key ? { ...item, qtyText: val } : item)),
                                );
                                setSubmitError(null);
                                rotateOperationIds();
                              }}
                            />
                          </td>
                          <td className="w-36 py-2 pr-2">
                            {unitOptions.length > 1 ? (
                              <AppSelect
                                label={text(`Unit for ${line.productName}`, `${line.productName} একক`)}
                                value={line.selectedUnitId}
                                options={unitOptions}
                                onChange={(val) => handleUnitChange(line.key, val)}
                              />
                            ) : (
                              <span className="text-[13px] text-ink-700">{line.baseUnitName}</span>
                            )}
                          </td>
                          <td className="w-28 py-2 pr-2">
                            <Input
                              aria-label={text(`Unit cost for ${line.productName}`, `${line.productName} ক্রয় দর`)}
                              data-purchase-line-price={idx}
                              value={line.unitPriceText}
                              inputMode="decimal"
                              onChange={(e) => {
                                const val = e.target.value;
                                setLines((prev) =>
                                  prev.map((item) => (item.key === line.key ? { ...item, unitPriceText: val } : item)),
                                );
                                setSubmitError(null);
                                rotateOperationIds();
                              }}
                            />
                          </td>
                          <td className="w-36 py-2 pr-2">
                            <Input
                              type="date"
                              aria-label={text(`Expiry date for ${line.productName}`, `${line.productName} মেয়াদ`)}
                              value={line.expiryDate}
                              onChange={(e) => {
                                const val = e.target.value;
                                setLines((prev) =>
                                  prev.map((item) => (item.key === line.key ? { ...item, expiryDate: val } : item)),
                                );
                                rotateOperationIds();
                              }}
                            />
                          </td>
                          <td className="py-2 pr-2 text-right font-medium text-ink">
                            {formatTaka(lineTotalMinor)}
                          </td>
                          <td className="py-2 text-right">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              aria-label={text(`Remove ${line.productName}`, `${line.productName} বাদ দিন`)}
                              onClick={() => {
                                setLines((prev) => prev.filter((item) => item.key !== line.key));
                                rotateOperationIds();
                              }}
                            >
                              <Trash2 className="size-4 text-rose-600" aria-hidden="true" />
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Inline Landed Costs Card */}
          <div className="rounded-xl border border-border bg-card p-4 shadow-card">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Truck className="size-4 text-teal-700" aria-hidden="true" />
                <h2 className="text-sm font-semibold text-ink">
                  {text('Inline Landed Costs (Transport, Labour, Customs)', 'অতিরিক্ত খরচ (পরিবহন, মজুরি, কাস্টমস)')}
                </h2>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1.5"
                data-purchase-add-landed-cost=""
                disabled={landedCosts.length >= 20}
                onClick={addLandedCostRow}
              >
                <Plus className="size-4" aria-hidden="true" />
                {text('Add Landed Cost', 'অতিরিক্ত খরচ যোগ করুন')}
              </Button>
            </div>

            {landedCosts.length === 0 ? (
              <p className="text-[12px] text-ink-500">
                {text(
                  'Optional. Landed costs capitalize into lot unit cost. Leave "Paid From" as Supplier Bill to add to AP, or select Cash/Bank/MFS to pay directly.',
                  'ঐচ্ছিক। অতিরিক্ত খরচ পণ্যের ব্যাচ খরচে যুক্ত হয়। সরবরাহকারী বিল রাখলে বকেয়ায় যোগ হবে, অথবা সরাসরি ক্যাশ/ব্যাংক/এমএফএস থেকে পরিশোধ করুন।',
                )}
              </p>
            ) : (
              <div className="space-y-3">
                {landedCosts.map((lc, idx) => {
                  const lcMinor = parseTakaInputToMinor(lc.amountText) ?? 0;
                  const manualSum =
                    lc.method === 'MANUAL'
                      ? lines.reduce((acc, l) => acc + (parseTakaInputToMinor(lc.manualAllocations[l.key] ?? '0') ?? 0), 0)
                      : 0;

                  return (
                    <div
                      key={lc.key}
                      data-purchase-landed-row={idx}
                      className="space-y-2 rounded-lg border border-border bg-surface-subtle/40 p-3"
                    >
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                        <div className="sm:col-span-3">
                          <label className="mb-1 block text-[11px] font-medium text-ink-600">
                            {text('Category', 'খরচের ধরন')}
                          </label>
                          <AppSelect
                            label={text('Landed cost category', 'খরচের ধরন')}
                            value={lc.category}
                            options={LANDED_CATEGORIES.map((c) => ({ value: c.value, label: text(c.en, c.bn) }))}
                            onChange={(val) => {
                              setLandedCosts((prev) =>
                                prev.map((row) =>
                                  row.key === lc.key ? { ...row, category: val as PurchaseLandedCostCategory } : row,
                                ),
                              );
                              rotateOperationIds();
                            }}
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <label className="mb-1 block text-[11px] font-medium text-ink-600">
                            {text('Allocation', 'বণ্টন পদ্ধতি')}
                          </label>
                          <AppSelect
                            label={text('Landed cost allocation method', 'বণ্টন পদ্ধতি')}
                            value={lc.method}
                            options={LANDED_METHODS.map((m) => ({ value: m.value, label: text(m.en, m.bn) }))}
                            onChange={(val) => {
                              setLandedCosts((prev) =>
                                prev.map((row) =>
                                  row.key === lc.key ? { ...row, method: val as PurchaseLandedCostMethod } : row,
                                ),
                              );
                              rotateOperationIds();
                            }}
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <label className="mb-1 block text-[11px] font-medium text-ink-600">
                            {text('Amount (৳)', 'পরিমাণ (৳)')}
                          </label>
                          <Input
                            data-purchase-landed-amount={idx}
                            value={lc.amountText}
                            inputMode="decimal"
                            placeholder="0"
                            onChange={(e) => {
                              const val = e.target.value;
                              setLandedCosts((prev) =>
                                prev.map((row) => (row.key === lc.key ? { ...row, amountText: val } : row)),
                              );
                              rotateOperationIds();
                            }}
                          />
                        </div>
                        <div className="sm:col-span-4">
                          <label className="mb-1 block text-[11px] font-medium text-ink-600">
                            {text('Paid From', 'পরিশোধের মাধ্যম')}
                          </label>
                          <AppSelect
                            label={text('Landed cost payment account', 'পরিশোধের মাধ্যম')}
                            value={lc.paidAccountCode || '__ACCRUED__'}
                            options={[
                              { value: '__ACCRUED__', label: text('Accrued on Supplier Bill (AP)', 'সরবরাহকারী বিলে যোগ (বকেয়া)') },
                              ...accounts.map((a) => ({
                                value: wireMoneyAccountCode(a),
                                label: `${a.name} (${a.type})`,
                              })),
                            ]}
                            onChange={(val) => {
                              setLandedCosts((prev) =>
                                prev.map((row) =>
                                  row.key === lc.key
                                    ? { ...row, paidAccountCode: val === '__ACCRUED__' ? '' : val }
                                    : row,
                                ),
                              );
                              rotateOperationIds();
                            }}
                          />
                        </div>
                        <div className="flex items-end justify-end sm:col-span-1">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            aria-label={text('Remove landed cost', 'অতিরিক্ত খরচ বাদ দিন')}
                            onClick={() => {
                              setLandedCosts((prev) => prev.filter((row) => row.key !== lc.key));
                              rotateOperationIds();
                            }}
                          >
                            <Trash2 className="size-4 text-rose-600" aria-hidden="true" />
                          </Button>
                        </div>
                      </div>

                      <div>
                        <Input
                          value={lc.description}
                          maxLength={200}
                          placeholder={text('Optional note (e.g. Truck fare Dhaka→Chattogram)', 'ঐচ্ছিক নোট (যেমন ট্রাক ভাড়া)')}
                          onChange={(e) => {
                            const val = e.target.value;
                            setLandedCosts((prev) =>
                              prev.map((row) => (row.key === lc.key ? { ...row, description: val } : row)),
                            );
                            rotateOperationIds();
                          }}
                        />
                      </div>

                      {lc.method === 'MANUAL' && lines.length > 0 && (
                        <div className="rounded-md border border-border bg-card p-2.5">
                          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                            <span className="font-medium text-ink-700">
                              {text('Manual per-line allocation', 'লাইন অনুযায়ী ম্যানুয়াল বণ্টন')} ·{' '}
                              <span className={manualSum === lcMinor ? 'text-emerald-700' : 'text-rose-600'}>
                                {formatTaka(manualSum)} / {formatTaka(lcMinor)}
                              </span>
                            </span>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => autoSplitManualLandedCost(lc.key)}
                            >
                              {text('Auto-split equally', 'সমানভাবে ভাগ করুন')}
                            </Button>
                          </div>
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            {lines.map((line) => (
                              <div key={line.key} className="flex items-center justify-between gap-2">
                                <span className="truncate text-[12px] text-ink-700">{line.productName}</span>
                                <Input
                                  className="w-28"
                                  inputMode="decimal"
                                  value={lc.manualAllocations[line.key] ?? '0'}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setLandedCosts((prev) =>
                                      prev.map((row) =>
                                        row.key === lc.key
                                          ? { ...row, manualAllocations: { ...row.manualAllocations, [line.key]: val } }
                                          : row,
                                      ),
                                    );
                                    rotateOperationIds();
                                  }}
                                />
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right column: Summary, Discount, Split Payments, Cash Session Gate & 48px Post CTA */}
        <div className="min-w-0 space-y-4 lg:col-span-4">
          <div className="rounded-xl border border-border bg-card p-4 shadow-card space-y-3">
            <h2 className="flex items-center gap-1.5 text-sm font-semibold text-ink">
              <Layers className="size-4 text-teal-700" aria-hidden="true" />
              {text('Bill Summary & Payment', 'বিলের সারসংক্ষেপ ও পেমেন্ট')}
            </h2>

            <div className="space-y-1.5 text-[13px]">
              <div className="flex items-center justify-between">
                <span className="text-ink-500">{text('Items Subtotal', 'পণ্যের মোট')}</span>
                <span className="font-medium text-ink">{formatTaka(totals.itemsTotalMinor)}</span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <label htmlFor="purchase-discount-input" className="text-ink-500">
                  {text('Bill Discount (৳)', 'বিল ডিসকাউন্ট (৳)')}
                </label>
                <Input
                  id="purchase-discount-input"
                  data-purchase-discount-input=""
                  className="w-28 text-right"
                  inputMode="decimal"
                  value={discountText}
                  onChange={(e) => {
                    setDiscountText(e.target.value);
                    setSubmitError(null);
                    rotateOperationIds();
                  }}
                />
              </div>

              {totals.extraCostMinor > 0 && (
                <>
                  <div className="flex items-center justify-between">
                    <span className="text-ink-500">{text('Landed Costs (Total)', 'মোট অতিরিক্ত খরচ')}</span>
                    <span className="font-medium text-ink">{formatTaka(totals.extraCostMinor)}</span>
                  </div>
                  {totals.paidLandedCostMinor > 0 && (
                    <div className="flex items-center justify-between text-[12px] text-ink-500">
                      <span>{text('Paid directly (Cash/Bank/MFS)', 'সরাসরি পরিশোধিত খরচ')}</span>
                      <span>{formatTaka(totals.paidLandedCostMinor)}</span>
                    </div>
                  )}
                  <div className="flex items-center justify-between text-[12px] text-teal-700">
                    <span>{text('Total Capitalized Stock Cost', 'মোট স্টক মূল্য')}</span>
                    <span className="font-medium">{formatTaka(totals.totalInventoryCostMinor)}</span>
                  </div>
                </>
              )}

              <div className="border-t border-border pt-2 flex items-center justify-between text-sm font-semibold text-ink">
                <span>{text('Supplier Bill Total', 'সরবরাহকারী বিল মোট')}</span>
                <span data-purchase-grand-total="">{formatTaka(totals.supplierGrandTotalMinor)}</span>
              </div>
            </div>

            {/* Split Payments */}
            <div className="border-t border-border pt-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="flex items-center gap-1 text-xs font-semibold text-ink-700">
                  <Wallet className="size-3.5 text-teal-700" aria-hidden="true" />
                  {text('Immediate Payment(s)', 'তাৎক্ষণিক পেমেন্ট')}
                </span>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={accounts.length === 0 || totals.supplierGrandTotalMinor === 0}
                    onClick={payExactSupplierBill}
                  >
                    {text('Exact', 'সম্পূর্ণ')}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-purchase-add-payment=""
                    disabled={accounts.length === 0 || payments.length >= 10}
                    onClick={() => addPaymentRow()}
                  >
                    <Plus className="size-3.5" aria-hidden="true" />
                    {text('Split', 'ভাগ')}
                  </Button>
                </div>
              </div>

              {!canSeeAccounts && (
                <p className="text-[11px] text-ink-500">
                  {text(
                    'No Cash/Bank view permission — bill will be posted on credit (unpaid).',
                    'ক্যাশ/ব্যাংক দেখার অনুমতি নেই — বিলটি বকেয়া হিসেবে পোস্ট হবে।',
                  )}
                </p>
              )}

              {payments.length === 0 ? (
                <p className="text-[12px] text-ink-500">
                  {text('No immediate payment — full amount added to supplier due.', 'কোনো পেমেন্ট নেই — সম্পূর্ণ টাকা বকেয়ায় যুক্ত হবে।')}
                </p>
              ) : (
                <div className="space-y-2">
                  {payments.map((pay, idx) => (
                    <div key={pay.key} data-purchase-payment-row={idx} className="flex items-center gap-1.5">
                      <div className="min-w-0 flex-1">
                        <AppSelect
                          label={text(`Payment account #${idx + 1}`, `পেমেন্ট অ্যাকাউন্ট #${idx + 1}`)}
                          value={pay.accountCode}
                          options={accounts.map((a) => ({
                            value: wireMoneyAccountCode(a),
                            label: `${a.name} (${a.type})`,
                          }))}
                          onChange={(val) => {
                            setPayments((prev) =>
                              prev.map((row) => (row.key === pay.key ? { ...row, accountCode: val } : row)),
                            );
                            rotateOperationIds();
                          }}
                        />
                      </div>
                      <Input
                        data-purchase-payment-amount={idx}
                        className="w-24 text-right"
                        inputMode="decimal"
                        placeholder="0"
                        value={pay.amountText}
                        onChange={(e) => {
                          const val = e.target.value;
                          setPayments((prev) =>
                            prev.map((row) => (row.key === pay.key ? { ...row, amountText: val } : row)),
                          );
                          rotateOperationIds();
                        }}
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={text('Remove payment split', 'পেমেন্ট বাদ দিন')}
                        onClick={() => {
                          setPayments((prev) => prev.filter((row) => row.key !== pay.key));
                          rotateOperationIds();
                        }}
                      >
                        <X className="size-3.5 text-ink-500" aria-hidden="true" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}

              <div className="rounded-lg bg-surface-subtle/70 p-2.5 text-[12px] space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-ink-500">{text('Paid Now', 'পরিশোধিত')}</span>
                  <span className="font-medium text-ink">{formatTaka(totals.paidTotalMinor)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-ink-500">{text('Due to Supplier', 'বকেয়া')}</span>
                  <span className="font-semibold text-amber-700">{formatTaka(totals.dueMinor)}</span>
                </div>
                {totals.advanceMinor > 0 && (
                  <div className="flex items-center justify-between">
                    <span className="text-ink-500">{text('Supplier Advance', 'অগ্রিম')}</span>
                    <span className="font-semibold text-teal-700">{formatTaka(totals.advanceMinor)}</span>
                  </div>
                )}
              </div>
            </div>

            {/* MOD-005 Cash Session ON Warning */}
            {cashDrawerBlocked && (
              <div
                role="alert"
                data-purchase-cash-session-warning=""
                className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-[12px] text-amber-900 space-y-2"
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden="true" />
                  <span>
                    {text(
                      'Cash Session is ON and closed. Open Cash Day to post cash drawer payments or cash-paid landed costs.',
                      'ক্যাশ সেশন চালু কিন্তু বন্ধ। ক্যাশ ড্রয়ার পেমেন্ট পোস্ট করতে আগে ক্যাশ ডে খুলুন।',
                    )}
                  </span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => cash?.setOpen(true)}
                >
                  {text('Open Cash Day', 'ক্যাশ ডে খুলুন')}
                </Button>
              </div>
            )}

            {submitError && (
              <div
                role="alert"
                data-purchase-submit-error=""
                className="rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-[12px] text-rose-800"
              >
                {submitError}
              </div>
            )}

            {/* Terminal 48px Completion CTA */}
            <Button
              type="button"
              data-erp-workflow-action="complete"
              data-purchase-submit=""
              className="w-full"
              disabled={submitting || missingPrereqs || lines.length === 0 || !supplierPartyId || cashDrawerBlocked}
              onClick={handlePostPurchase}
            >
              {submitting
                ? text('Posting Purchase…', 'ক্রয় বিল পোস্ট হচ্ছে…')
                : text('Post Purchase Bill', 'ক্রয় বিল পোস্ট করুন')}
            </Button>
          </div>
        </div>
      </div>

      {/* Save / Update 30-Day Draft Dialog */}
      <Dialog open={saveDraftDialogOpen} onOpenChange={setSaveDraftDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {activeDraftId
                ? text('Update Purchase Draft', 'ক্রয় ড্রাফট আপডেট করুন')
                : text('Save 30-Day Purchase Draft', '৩০ দিনের ক্রয় ড্রাফট সংরক্ষণ করুন')}
            </DialogTitle>
            <DialogDescription>
              {text(
                'Drafts never affect stock or accounting until posted. Deleted drafts stay recoverable for 30 days.',
                'ড্রাফট পোস্ট না করা পর্যন্ত স্টক বা হিসাবে কোনো প্রভাব পড়ে না। মুছে ফেলা ড্রাফট ৩০ দিন পর্যন্ত পুনরুদ্ধারযোগ্য।',
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div>
              <label htmlFor="purchase-draft-label-input" className="mb-1 block text-xs font-medium text-ink-600">
                {text('Draft Label *', 'ড্রাফটের নাম *')}
              </label>
              <Input
                id="purchase-draft-label-input"
                data-purchase-draft-label-input=""
                value={draftLabel}
                maxLength={80}
                placeholder={text('e.g. Morning Wholesale Restock', 'যেমন সকালের পাইকারি ক্রয়')}
                onChange={(e) => {
                  setDraftLabel(e.target.value);
                  setDraftError(null);
                  setDraftOperationId(generateOperationId());
                }}
              />
            </div>
            {draftError && (
              <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-2 text-[12px] text-rose-800">
                {draftError}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setSaveDraftDialogOpen(false)}>
              {text('Cancel', 'বাতিল')}
            </Button>
            <Button
              type="button"
              data-purchase-confirm-save-draft=""
              disabled={draftSaving || !draftLabel.trim()}
              onClick={handleSaveDraft}
            >
              {draftSaving
                ? text('Saving…', 'সংরক্ষণ হচ্ছে…')
                : activeDraftId
                  ? text('Update Draft', 'আপডেট করুন')
                  : text('Save Draft', 'সংরক্ষণ করুন')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Posted Purchase Receipt Dialog */}
      <Dialog
        open={Boolean(receiptPurchase)}
        onOpenChange={(open) => {
          if (!open) setReceiptPurchase(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{text('Purchase Bill Posted', 'ক্রয় বিল সফলভাবে পোস্ট হয়েছে')}</DialogTitle>
          </DialogHeader>
          {receiptPurchase && (
            <div data-purchase-receipt="" className="space-y-3 py-1 text-[13px]">
              <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-emerald-900">
                <CheckCircle2 className="size-5 shrink-0 text-emerald-600" aria-hidden="true" />
                <div>
                  <div className="font-semibold" data-purchase-receipt-number="">
                    {receiptPurchase.number}
                  </div>
                  <div className="text-[12px] text-emerald-800">
                    {receiptPurchase.supplierName} · {receiptPurchase.businessDate}
                  </div>
                </div>
                <div className="ml-auto">
                  <StatusBadge tone="success">{receiptPurchase.status}</StatusBadge>
                </div>
              </div>

              {canSeeCosts && receiptPurchase.grandTotalMinor !== undefined && (
                <div className="space-y-1 rounded-lg border border-border bg-surface-subtle/50 p-3">
                  <div className="flex justify-between">
                    <span className="text-ink-500">{text('Supplier Bill Total', 'বিল মোট')}</span>
                    <span className="font-semibold text-ink">{formatTaka(receiptPurchase.grandTotalMinor)}</span>
                  </div>
                  {receiptPurchase.extraCostMinor !== undefined && receiptPurchase.extraCostMinor > 0 && (
                    <div className="flex justify-between text-[12px] text-ink-600">
                      <span>{text('Landed Costs', 'অতিরিক্ত খরচ')}</span>
                      <span>{formatTaka(receiptPurchase.extraCostMinor)}</span>
                    </div>
                  )}
                  {receiptPurchase.paidMinor !== undefined && (
                    <div className="flex justify-between text-[12px] text-ink-600">
                      <span>{text('Paid Now', 'পরিশোধিত')}</span>
                      <span>{formatTaka(receiptPurchase.paidMinor)}</span>
                    </div>
                  )}
                  {receiptPurchase.dueMinor !== undefined && (
                    <div className="flex justify-between text-[12px] text-amber-700">
                      <span>{text('Due', 'বকেয়া')}</span>
                      <span className="font-medium">{formatTaka(receiptPurchase.dueMinor)}</span>
                    </div>
                  )}
                </div>
              )}

              {receiptPurchase.warnings.length > 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-[12px] text-amber-900">
                  {receiptPurchase.warnings.map((w, i) => (
                    <div key={i}>• {w}</div>
                  ))}
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setReceiptPurchase(null)}>
              {text('New Purchase', 'আরেকটি ক্রয়')}
            </Button>
            {receiptPurchase && canViewBills && (
              <Button
                type="button"
                onClick={() => {
                  const id = receiptPurchase.id;
                  setReceiptPurchase(null);
                  navigate(`/app/purchases?purchase=${id}`);
                }}
              >
                {text('View Bill Details', 'বিলের বিস্তারিত দেখুন')}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
