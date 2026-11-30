import { useEffect, useMemo, useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../components/Button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../components/Dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/Table';
import { useUiCopy } from '../i18n/useUiCopy';
import { taka } from '../utils/currency';
import {
  generateClientUlid,
  importProductsBatch,
  parseProductsCsv,
  type ServerImportBatchReceipt,
} from './product-rich-import.ts';
import { ApiError } from './errors.ts';

interface ConnectedProductImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accessToken: string;
  canViewCost: boolean;
  canAdjustStock: boolean;
  onImported: () => Promise<void> | void;
}

const SAMPLE_CSV_WITH_COST =
  'name,nameBn,sku,barcode,category,brand,unit,purchasePrice,sellingPrice,minStock,openingStock\n' +
  'Fresh Milk 1L,দুধ ১ লিটার,MILK-1L,890555000001,Dairy,Milk Vita,Litre,85,95,5,20\n' +
  'Butter 200g,মাখন ২০০ গ্রাম,BUTTER-200G,,Dairy,Milk Vita,Pack,220,260,2,0';

const SAMPLE_CSV_NO_COST =
  'name,nameBn,sku,barcode,category,brand,unit,sellingPrice,minStock,openingStock\n' +
  'Fresh Milk 1L,দুধ ১ লিটার,MILK-1L,890555000001,Dairy,Milk Vita,Litre,95,5,0\n' +
  'Butter 200g,মাখন ২০০ গ্রাম,BUTTER-200G,,Dairy,Milk Vita,Pack,260,2,0';

export function ConnectedProductImportDialog({
  open,
  onOpenChange,
  accessToken,
  canViewCost,
  canAdjustStock,
  onImported,
}: ConnectedProductImportDialogProps) {
  const { text } = useUiCopy();
  const accessTokenRef = useRef(accessToken);
  accessTokenRef.current = accessToken;

  const [csvText, setCsvText] = useState('');
  const [operationId, setOperationId] = useState(() => generateClientUlid());
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<ServerImportBatchReceipt | null>(null);
  const prevOpenRef = useRef(false);

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (!wasOpen && open) {
      setCsvText('');
      setOperationId(generateClientUlid());
      setServerError(null);
      setReceipt(null);
    }
  }, [open]);

  const parsed = useMemo(() => {
    if (!csvText.trim()) return { items: [], errors: [] };
    return parseProductsCsv(csvText);
  }, [csvText]);

  const hasOpeningStock = parsed.items.some((item) => item.openingStockQty > 0);
  const hasNonZeroCost = parsed.items.some((item) => item.purchasePriceMinor > 0);

  const openingPermissionError =
    hasOpeningStock && !canAdjustStock
      ? text(
          'Opening stock requires inventory.adjustment.create permission. Set openingStock to 0 or ask an Owner/Manager.',
          'ওপেনিং স্টকের জন্য স্টক সংশোধনের অনুমতি প্রয়োজন।',
        )
      : null;

  const costPermissionError =
    hasNonZeroCost && !canViewCost
      ? text(
          'Setting purchase prices during import requires inventory.cost.view permission. Remove purchasePrice or set it to 0.',
          'ইমপোর্টে ক্রয়মূল্য যুক্ত করতে inventory.cost.view অনুমতি প্রয়োজন।',
        )
      : null;

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const inputEl = event.target;
    const file = inputEl.files?.[0];
    try {
      if (!file) return;
      if (file.size > 512 * 1024) {
        setServerError(text('CSV file must be 512 KB or smaller.', 'CSV ফাইল ৫১২ কেবি বা তার কম হতে হবে।'));
        return;
      }
      const content = await file.text();
      setCsvText(content);
      setOperationId(generateClientUlid());
      setServerError(null);
      setReceipt(null);
    } finally {
      inputEl.value = '';
    }
  };

  const handleImport = async () => {
    if (
      parsed.items.length === 0 ||
      parsed.errors.length > 0 ||
      openingPermissionError ||
      costPermissionError
    ) {
      return;
    }
    setSubmitting(true);
    setServerError(null);
    try {
      const res = await importProductsBatch(accessTokenRef.current, operationId, parsed.items);
      setReceipt(res.data);
      toast.success(
        text(
          `Imported ${res.data.importedCount} product(s) into your live database.`,
          `${res.data.importedCount}টি পণ্য সফলভাবে ইমপোর্ট হয়েছে।`,
        ),
      );
      await onImported();
    } catch (err) {
      setServerError(
        err instanceof ApiError ? err.message : text('Batch import failed.', 'পণ্য ইমপোর্ট ব্যর্থ হয়েছে।'),
      );
    } finally {
      setSubmitting(false);
    }
  };

  const canSubmit =
    !submitting &&
    parsed.items.length > 0 &&
    parsed.errors.length === 0 &&
    !openingPermissionError &&
    !costPermissionError;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{text('Import Products (CSV)', 'পণ্য ইমপোর্ট (CSV)')}</DialogTitle>
          <DialogDescription>
            {text(
              'Atomic server import: creates products, resolves catalog masters, and posts balanced opening stock journals.',
              'অ্যাটমিক সার্ভার ইমপোর্ট: পণ্য ও ক্যাটালগ তৈরি করে এবং ব্যালান্সড ওপেনিং স্টক জার্নাল পোস্ট করে।',
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3" data-connected-import-dialog="">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-md border border-border bg-card px-3 text-xs font-medium text-ink hover:bg-ink-50 focus-within:ring-2 focus-within:ring-teal-500">
              <Upload className="size-3.5" aria-hidden="true" />
              <span>{text('Choose CSV file', 'CSV ফাইল বাছুন')}</span>
              <input
                type="file"
                accept=".csv,text/csv"
                className="sr-only"
                onChange={handleFileChange}
              />
            </label>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setCsvText(canViewCost ? SAMPLE_CSV_WITH_COST : SAMPLE_CSV_NO_COST);
                setOperationId(generateClientUlid());
                setServerError(null);
                setReceipt(null);
              }}
            >
              {text('Load sample CSV', 'নমুনা CSV লোড করুন')}
            </Button>
          </div>

          <div className="space-y-1">
            <label htmlFor="connected-import-csv" className="text-xs font-medium text-ink-700">
              {text('CSV data', 'CSV ডেটা')}
            </label>
            <textarea
              id="connected-import-csv"
              rows={5}
              value={csvText}
              onChange={(e) => {
                setCsvText(e.target.value);
                setOperationId(generateClientUlid());
                setServerError(null);
                setReceipt(null);
              }}
              placeholder={
                canViewCost
                  ? 'name,nameBn,sku,barcode,category,brand,unit,purchasePrice,sellingPrice,minStock,openingStock'
                  : 'name,nameBn,sku,barcode,category,brand,unit,sellingPrice,minStock,openingStock'
              }
              className="w-full rounded-md border border-border bg-card p-2.5 text-xs text-ink focus-visible:border-teal-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500/30"
            />
          </div>

          {parsed.errors.length > 0 && (
            <div role="alert" className="rounded-md border border-danger-200 bg-danger-50 p-2.5 text-xs text-danger-700">
              {parsed.errors.slice(0, 5).map((err, i) => (
                <p key={i}>{err}</p>
              ))}
              {parsed.errors.length > 5 && (
                <p className="mt-1 font-medium">
                  {text(`+${parsed.errors.length - 5} more validation error(s).`, `আরও ${parsed.errors.length - 5}টি ত্রুটি রয়েছে।`)}
                </p>
              )}
            </div>
          )}

          {openingPermissionError && (
            <p role="alert" className="rounded-md border border-warning-200 bg-warning-50 p-2.5 text-xs text-warning-800">
              {openingPermissionError}
            </p>
          )}

          {costPermissionError && (
            <p role="alert" className="rounded-md border border-warning-200 bg-warning-50 p-2.5 text-xs text-warning-800">
              {costPermissionError}
            </p>
          )}

          {parsed.items.length > 0 && (
            <div className="space-y-1">
              <div className="max-h-48 overflow-auto rounded-md border border-border">
                <Table scrollRegionLabel={text('Import preview', 'ইমপোর্ট প্রিভিউ')}>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="h-8 text-xs">{text('Product', 'পণ্য')}</TableHead>
                      <TableHead className="h-8 text-xs">{text('Unit', 'একক')}</TableHead>
                      {canViewCost && <TableHead className="h-8 text-right text-xs">{text('Buy', 'ক্রয়')}</TableHead>}
                      <TableHead className="h-8 text-right text-xs">{text('Sell', 'বিক্রয়')}</TableHead>
                      <TableHead className="h-8 text-right text-xs">{text('Opening', 'ওপেনিং')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {parsed.items.slice(0, 20).map((item, idx) => (
                      <TableRow key={`${item.sku ?? item.name}-${idx}`} className="text-[13px]">
                        <TableCell className="py-1.5">
                          <span className="font-medium text-ink">{item.name}</span>
                          {item.sku && (
                            <span data-table-helper="" className="block text-[11px] text-ink-500">
                              {item.sku}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="py-1.5 text-ink-600">{item.baseUnitName}</TableCell>
                        {canViewCost && (
                          <TableCell className="py-1.5 text-right text-ink-600">
                            {taka(item.purchasePriceMinor / 100)}
                          </TableCell>
                        )}
                        <TableCell className="py-1.5 text-right font-medium text-ink">
                          {taka(item.sellingPriceMinor / 100)}
                        </TableCell>
                        <TableCell className="py-1.5 text-right text-ink-600">
                          {(item.openingStockQty / 1000).toLocaleString('en-IN')}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              {parsed.items.length > 20 && (
                <p data-table-helper="" className="text-[11px] text-ink-500">
                  {text(
                    `Showing first 20 of ${parsed.items.length} products to import.`,
                    `${parsed.items.length}টি পণ্যের মধ্যে প্রথম ২০টি দেখানো হচ্ছে।`,
                  )}
                </p>
              )}
            </div>
          )}

          {serverError && (
            <p role="alert" className="rounded-md border border-danger-200 bg-danger-50 px-3 py-2 text-xs text-danger-700">
              {serverError}
            </p>
          )}

          {receipt && (
            <div
              role="status"
              data-connected-import-receipt=""
              className="rounded-md border border-teal-200 bg-teal-50 p-3 text-xs text-teal-900"
            >
              <p className="font-semibold">
                {text(
                  `Imported ${receipt.importedCount} products`,
                  `${receipt.importedCount}টি পণ্য ইমপোর্ট হয়েছে`,
                )}
              </p>
              <p className="mt-1">
                {text(
                  `New masters: ${receipt.createdCategories} categories, ${receipt.createdBrands} brands, ${receipt.createdUnits} units.`,
                  `নতুন ক্যাটালগ: ${receipt.createdCategories} ক্যাটাগরি, ${receipt.createdBrands} ব্র্যান্ড, ${receipt.createdUnits} একক।`,
                )}
                {canViewCost && typeof receipt.openingStockValueMinor === 'number' && receipt.openingStockValueMinor > 0
                  ? ` · ${text('Opening stock value', 'ওপেনিং স্টক মূল্য')}: ${taka(receipt.openingStockValueMinor / 100)}`
                  : ''}
              </p>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)} disabled={submitting}>
            {receipt ? text('Close', 'বন্ধ করুন') : text('Cancel', 'বাতিল')}
          </Button>
          {!receipt && (
            <Button type="button" size="sm" disabled={!canSubmit} onClick={handleImport}>
              {submitting
                ? text('Importing…', 'ইমপোর্ট হচ্ছে…')
                : text(`Import ${parsed.items.length || ''} products`, `${parsed.items.length || ''}টি পণ্য ইমপোর্ট করুন`)}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
