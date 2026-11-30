import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Search, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { AppSelect } from '../components/AppSelect';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../components/Dialog';
import { useUiCopy } from '../i18n/useUiCopy';
import {
  submitInventoryAdjustment,
  type InventoryAdjustmentReason,
} from './inventory-adjustment-command.ts';
import { generateClientUlid, parseQtyToMilli } from './product-rich-import.ts';
import { ApiError } from './errors.ts';

export interface AdjustableProductOption {
  id: string;
  name: string;
  sku: string | null;
  baseUnitName: string;
  stockQty: number;
}

interface ConnectedStockAdjustmentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accessToken: string;
  products: readonly AdjustableProductOption[];
  initialProductId?: string | null;
  onSaved: () => Promise<void> | void;
}

const REASONS: Array<{ value: InventoryAdjustmentReason; en: string; bn: string }> = [
  { value: 'RECOUNT', en: 'Stock count / recount', bn: 'স্টক গণনা / পুনর্গণনা' },
  { value: 'DAMAGE', en: 'Damaged / spoiled', bn: 'নষ্ট / ক্ষতিগ্রস্ত' },
  { value: 'THEFT_LOSS', en: 'Missing / loss', bn: 'ঘাটতি / হারানো' },
  { value: 'OTHER', en: 'Other', bn: 'অন্যান্য' },
];

export function ConnectedStockAdjustmentDialog({
  open,
  onOpenChange,
  accessToken,
  products,
  initialProductId,
  onSaved,
}: ConnectedStockAdjustmentDialogProps) {
  const { text } = useUiCopy();
  const accessTokenRef = useRef(accessToken);
  accessTokenRef.current = accessToken;
  const productsRef = useRef(products);
  productsRef.current = products;

  const [productId, setProductId] = useState<string>(initialProductId ?? products[0]?.id ?? '');
  const [productQuery, setProductQuery] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const [direction, setDirection] = useState<'IN' | 'OUT'>('IN');
  const [qtyText, setQtyText] = useState('1');
  const [reason, setReason] = useState<InventoryAdjustmentReason>('RECOUNT');
  const [note, setNote] = useState('');
  const [businessDate, setBusinessDate] = useState('');
  const [operationId, setOperationId] = useState(() => generateClientUlid());
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const prevOpenRef = useRef(false);

  // Initialize ONLY on closed -> open transition so silent JWT / parent refreshes never wipe drafts or rotate operationId.
  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (!wasOpen && open) {
      const list = productsRef.current;
      const defaultId = initialProductId || list[0]?.id || '';
      setProductId(defaultId);
      setProductQuery('');
      setPickerOpen(false);
      setActiveIndex(0);
      setDirection('IN');
      setQtyText('1');
      setReason('RECOUNT');
      setNote('');
      setBusinessDate('');
      setError(null);
      setOperationId(generateClientUlid());
    }
  }, [open, initialProductId]);

  const selectedProduct = useMemo(
    () => products.find((p) => p.id === productId) ?? null,
    [products, productId],
  );

  const filteredProducts = useMemo(() => {
    const q = productQuery.trim().toLowerCase();
    if (!q) return products.slice(0, 50);
    return products
      .filter((p) => {
        const hay = `${p.name} ${p.sku ?? ''} ${p.baseUnitName}`.toLowerCase();
        return hay.includes(q);
      })
      .slice(0, 50);
  }, [products, productQuery]);

  const rotateOperation = () => {
    setOperationId(generateClientUlid());
    setError(null);
  };

  const selectProduct = (id: string) => {
    setProductId(id);
    setProductQuery('');
    setPickerOpen(false);
    rotateOperation();
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!productId) {
      setError(text('Select a product to adjust.', 'স্টক সংশোধনের জন্য একটি পণ্য নির্বাচন করুন।'));
      return;
    }
    const qtyMilli = parseQtyToMilli(qtyText);
    if (qtyMilli === null || qtyMilli <= 0) {
      setError(text('Enter a positive quantity (up to 3 decimals).', 'ধনাত্মক পরিমাণ লিখুন (সর্বোচ্চ ৩ দশমিক)।'));
      return;
    }
    const qtyDelta = direction === 'OUT' ? -qtyMilli : qtyMilli;
    if (businessDate.trim() && !/^\d{4}-\d{2}-\d{2}$/.test(businessDate.trim())) {
      setError(text('Business date must be YYYY-MM-DD.', 'তারিখ YYYY-MM-DD ফরম্যাটে হতে হবে।'));
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const receipt = await submitInventoryAdjustment(accessTokenRef.current, operationId, {
        productId,
        qtyDelta,
        reason,
        note: note.trim() ? note.trim() : null,
        ...(businessDate.trim() ? { businessDate: businessDate.trim() } : {}),
      });
      toast.success(
        text(
          `Stock adjustment ${receipt.data.number} saved (${receipt.data.direction} ${(receipt.data.qty / 1000).toLocaleString('en-IN')}).`,
          `স্টক সংশোধন ${receipt.data.number} সংরক্ষিত হয়েছে।`,
        ),
      );
      onOpenChange(false);
      await onSaved();
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError(text('Could not post stock adjustment.', 'স্টক সংশোধন সংরক্ষণ করা যায়নি।'));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{text('Adjust Stock', 'স্টক সংশোধন')}</DialogTitle>
          <DialogDescription>
            {text(
              'Posts an audited stock movement, FIFO lot update, and balanced inventory journal.',
              'অডিটকৃত স্টক চলাচল, FIFO লট এবং ব্যালান্সড জার্নাল তৈরি হবে।',
            )}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4" data-connected-stock-adjustment-form="">
          {/* Searchable product combobox (UI Design Contract Rule 4) */}
          <div
            className="relative space-y-1"
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setPickerOpen(false);
                setProductQuery('');
              }
            }}
          >
            <label htmlFor="adj-product-search" className="text-xs font-medium text-ink-700">
              {text('Product', 'পণ্য')}
            </label>
            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-400"
                aria-hidden="true"
              />
              <Input
                id="adj-product-search"
                role="combobox"
                aria-expanded={pickerOpen}
                aria-controls="adj-product-listbox"
                aria-autocomplete="list"
                value={
                  pickerOpen
                    ? productQuery
                    : selectedProduct
                      ? `${selectedProduct.name} (${(selectedProduct.stockQty / 1000).toLocaleString('en-IN')} ${selectedProduct.baseUnitName})`
                      : ''
                }
                onClick={() => {
                  setPickerOpen(true);
                  setActiveIndex(0);
                }}
                onChange={(e) => {
                  setProductQuery(e.target.value);
                  setPickerOpen(true);
                  setActiveIndex(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setPickerOpen(true);
                    setActiveIndex((idx) => (filteredProducts.length ? (idx + 1) % filteredProducts.length : 0));
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setPickerOpen(true);
                    setActiveIndex((idx) =>
                      filteredProducts.length ? (idx - 1 + filteredProducts.length) % filteredProducts.length : 0,
                    );
                  } else if (e.key === 'Enter' && pickerOpen) {
                    e.preventDefault();
                    const picked = filteredProducts[activeIndex];
                    if (picked) selectProduct(picked.id);
                  } else if (e.key === 'Escape' && pickerOpen) {
                    e.preventDefault();
                    setPickerOpen(false);
                    setProductQuery('');
                  }
                }}
                placeholder={text('Search product by name or SKU…', 'নাম বা SKU দিয়ে পণ্য খুঁজুন…')}
                className="pl-8 pr-8"
              />
              {pickerOpen && productQuery && (
                <button
                  type="button"
                  aria-label={text('Clear search', 'খোঁজা মুছুন')}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setProductQuery('')}
                  className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-ink-400 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
                >
                  <X className="size-3.5" aria-hidden="true" />
                </button>
              )}
            </div>

            {pickerOpen && (
              <div
                id="adj-product-listbox"
                role="listbox"
                aria-label={text('Matching products', 'মিলে যাওয়া পণ্য')}
                className="max-h-48 overflow-y-auto rounded-md border border-border bg-card p-1 shadow-md"
              >
                {filteredProducts.length === 0 ? (
                  <p className="px-2.5 py-2 text-xs text-ink-500">
                    {text('No matching products found.', 'কোনো পণ্য পাওয়া যায়নি।')}
                  </p>
                ) : (
                  filteredProducts.map((p, idx) => {
                    const isSelected = p.id === productId;
                    const isHighlighted = idx === activeIndex;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => selectProduct(p.id)}
                        className={
                          'flex w-full items-center justify-between gap-2 rounded px-2.5 py-1.5 text-left text-xs transition-colors ' +
                          (isHighlighted ? 'bg-teal-50 text-teal-900' : 'text-ink hover:bg-ink-50')
                        }
                      >
                        <span className="min-w-0 truncate">
                          <span className="font-medium">{p.name}</span>
                          {p.sku && <span className="ml-1.5 text-[11px] text-ink-500">({p.sku})</span>}
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-ink-600">
                          <span>
                            {(p.stockQty / 1000).toLocaleString('en-IN')} {p.baseUnitName}
                          </span>
                          {isSelected && <Check className="size-3.5 text-teal-700" aria-hidden="true" />}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label htmlFor="adj-direction" className="text-xs font-medium text-ink-700">
                {text('Direction', 'দিক')}
              </label>
              <AppSelect
                id="adj-direction"
                label={text('Direction', 'দিক')}
                value={direction}
                options={[
                  { value: 'IN', label: text('Stock In (+)', 'স্টক যোগ (+)') },
                  { value: 'OUT', label: text('Stock Out (-)', 'স্টক বাদ (-)') },
                ]}
                onChange={(val) => {
                  setDirection(val === 'OUT' ? 'OUT' : 'IN');
                  rotateOperation();
                }}
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="adj-qty" className="text-xs font-medium text-ink-700">
                {text('Quantity (base unit)', 'পরিমাণ (মূল একক)')}
              </label>
              <Input
                id="adj-qty"
                type="text"
                inputMode="decimal"
                value={qtyText}
                onChange={(e) => {
                  setQtyText(e.target.value);
                  rotateOperation();
                }}
                placeholder="1"
                required
              />
            </div>
          </div>

          <div className="space-y-1">
            <label htmlFor="adj-reason" className="text-xs font-medium text-ink-700">
              {text('Reason', 'কারণ')}
            </label>
            <AppSelect
              id="adj-reason"
              label={text('Reason', 'কারণ')}
              value={reason}
              options={REASONS.map((r) => ({ value: r.value, label: text(r.en, r.bn) }))}
              onChange={(val) => {
                setReason(val as InventoryAdjustmentReason);
                rotateOperation();
              }}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label htmlFor="adj-date" className="text-xs font-medium text-ink-700">
                {text('Business date (optional)', 'তারিখ (ঐচ্ছিক)')}
              </label>
              <Input
                id="adj-date"
                type="date"
                value={businessDate}
                onChange={(e) => {
                  setBusinessDate(e.target.value);
                  rotateOperation();
                }}
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="adj-note" className="text-xs font-medium text-ink-700">
                {text('Audit note (optional)', 'অডিট নোট (ঐচ্ছিক)')}
              </label>
              <Input
                id="adj-note"
                value={note}
                onChange={(e) => {
                  setNote(e.target.value);
                  rotateOperation();
                }}
                maxLength={500}
                placeholder={text('Recount verified', 'গণনা যাচাই হয়েছে')}
              />
            </div>
          </div>

          {selectedProduct && (
            <p className="rounded-md border border-border bg-ink-50 px-3 py-2 text-xs text-ink-600">
              {text(
                `Current on-hand: ${(selectedProduct.stockQty / 1000).toLocaleString('en-IN')} ${selectedProduct.baseUnitName}`,
                `বর্তমান স্টক: ${(selectedProduct.stockQty / 1000).toLocaleString('en-IN')} ${selectedProduct.baseUnitName}`,
              )}
            </p>
          )}

          {error && (
            <p role="alert" className="rounded-md border border-danger-200 bg-danger-50 px-3 py-2 text-xs text-danger-700">
              {error}
            </p>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)} disabled={submitting}>
              {text('Cancel', 'বাতিল')}
            </Button>
            <Button type="submit" size="sm" disabled={submitting || !productId}>
              {submitting ? text('Posting…', 'সংরক্ষণ হচ্ছে…') : text('Post adjustment', 'স্টক সংশোধন করুন')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
