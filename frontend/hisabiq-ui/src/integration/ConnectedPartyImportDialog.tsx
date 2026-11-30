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
import { businessToday } from '../utils/dateRange';
import { ApiError } from './errors.ts';
import type { TradingRole } from './party-reads.ts';
import {
  importTradingPartiesBatch,
  parsePartiesCsv,
  type PartyImportBatchReceipt,
} from './party-writes.ts';
import { generateClientUlid } from './product-rich-import.ts';

interface ConnectedPartyImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accessToken: string;
  defaultRole: TradingRole;
  customerGroupsEnabled?: boolean;
  onImported: () => Promise<void> | void;
}

const SAMPLE_CUSTOMER_CSV =
  'name,roles,phone,customerGroup,creditLimit,address,openingAmount,openingDirection,openingDate\n' +
  'Nadia Traders,CUSTOMER,01788001122,Wholesale,50000,Chawkbazar Dhaka,15000,RECEIVABLE,2026-10-01\n' +
  'Hasan Mart,CUSTOMER,01788001133,Retail,20000,Mirpur 10,0,,';

const SAMPLE_CUSTOMER_NO_GROUPS_CSV =
  'name,roles,phone,creditLimit,address,openingAmount,openingDirection,openingDate\n' +
  'Nadia Traders,CUSTOMER,01788001122,50000,Chawkbazar Dhaka,15000,RECEIVABLE,2026-10-01\n' +
  'Hasan Mart,CUSTOMER,01788001133,20000,Mirpur 10,0,,';

const SAMPLE_SUPPLIER_CSV =
  'name,roles,phone,address,openingAmount,openingDirection,openingDate\n' +
  'Bengal Mills Ltd,SUPPLIER,01888002211,Narayanganj,45000,PAYABLE,2026-10-01\n' +
  'Padma Agro Supply,SUPPLIER,01888002222,Bogura,0,,';

const SAMPLE_VENDOR_CSV =
  'name,roles,phone,address,openingAmount,openingDirection,openingDate\n' +
  'Delta Courier Partner,VENDOR,01988003311,Tejgaon Dhaka,12000,PAYABLE,2026-10-01\n' +
  'City Print Vendor,VENDOR,01988003322,Motijheel,0,,';

export function ConnectedPartyImportDialog({
  open,
  onOpenChange,
  accessToken,
  defaultRole,
  customerGroupsEnabled = true,
  onImported,
}: ConnectedPartyImportDialogProps) {
  const { text } = useUiCopy();
  const tokenRef = useRef(accessToken);
  tokenRef.current = accessToken;

  const [csvText, setCsvText] = useState('');
  const [operationId, setOperationId] = useState(() => generateClientUlid());
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<PartyImportBatchReceipt | null>(null);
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
    return parsePartiesCsv(csvText, defaultRole, businessToday());
  }, [csvText, defaultRole]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      setCsvText(content);
      setOperationId(generateClientUlid());
      setServerError(null);
      setReceipt(null);
    } catch {
      setServerError(text('Could not read the selected CSV file.', 'নির্বাচিত CSV ফাইলটি পড়া যায়নি।'));
    }
  };

  const handleCommit = async () => {
    if (submitting || parsed.items.length === 0 || parsed.errors.length > 0) return;
    setSubmitting(true);
    setServerError(null);
    try {
      const res = await importTradingPartiesBatch(tokenRef.current, operationId, parsed.items);
      setReceipt(res);
      toast.success(
        text(
          `Imported ${res.importedCount} parties (${res.openingsPosted} openings posted)`,
          `${res.importedCount}টি পার্টি ইমপোর্ট হয়েছে (${res.openingsPosted}টি প্রারম্ভিক জের)`,
        ),
      );
      await onImported();
    } catch (err) {
      setServerError(
        err instanceof ApiError
          ? err.message
          : text('Batch import failed and rolled back.', 'ব্যাচ ইমপোর্ট ব্যর্থ হয়ে রোলব্যাক হয়েছে।'),
      );
    } finally {
      setSubmitting(false);
    }
  };

  const sampleCsvForRole = (): string => {
    if (defaultRole === 'SUPPLIER') return SAMPLE_SUPPLIER_CSV;
    if (defaultRole === 'VENDOR') return SAMPLE_VENDOR_CSV;
    return customerGroupsEnabled ? SAMPLE_CUSTOMER_CSV : SAMPLE_CUSTOMER_NO_GROUPS_CSV;
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto" data-connected-party-import-dialog="">
        <DialogHeader>
          <DialogTitle>{text('Import Parties (CSV)', 'পার্টি ইমপোর্ট করুন (CSV)')}</DialogTitle>
          <DialogDescription>
            {text(
              'Imports up to 500 parties atomically in one transaction. Duplicate phones or invalid rows roll back the entire batch.',
              'এক লেনদেনে সর্বোচ্চ ৫০০টি পার্টি অ্যাটমিকভাবে ইমপোর্ট হবে। ডুপ্লিকেট ফোন বা ভুল সারি থাকলে পুরো ব্যাচ বাতিল হবে।',
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md border border-border bg-card px-3 text-xs font-medium text-ink hover:bg-ink-50">
              <Upload className="size-3.5" aria-hidden="true" />
              <span>{text('Choose CSV file', 'CSV ফাইল বাছুন')}</span>
              <input
                type="file"
                accept=".csv,text/csv"
                onChange={handleFileChange}
                className="sr-only"
                disabled={submitting}
              />
            </label>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={submitting}
              data-testid="party-import-load-sample"
              onClick={() => {
                setCsvText(sampleCsvForRole());
                setOperationId(generateClientUlid());
                setServerError(null);
                setReceipt(null);
              }}
            >
              {text('Load sample CSV', 'নমুনা CSV লোড করুন')}
            </Button>
          </div>

          <div className="space-y-1">
            <label htmlFor="party-import-csv" className="text-xs font-medium text-ink-700">
              {text('CSV content', 'CSV তথ্য')}
            </label>
            <textarea
              id="party-import-csv"
              rows={5}
              value={csvText}
              onChange={(e) => {
                setCsvText(e.target.value);
                setOperationId(generateClientUlid());
                setServerError(null);
                setReceipt(null);
              }}
              placeholder="name,roles,phone,customerGroup,creditLimit,address,openingAmount,openingDirection,openingDate"
              disabled={submitting}
              data-testid="party-import-textarea"
              className="w-full rounded-md border border-border bg-card px-3 py-2 text-xs text-ink placeholder:text-ink-400 focus:border-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
            />
          </div>

          {parsed.errors.length > 0 && (
            <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
              <p className="font-medium">{text('Fix CSV issues before importing:', 'ইমপোর্টের আগে এই সমস্যাগুলো ঠিক করুন:')}</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {parsed.errors.slice(0, 8).map((msg, i) => (
                  <li key={i}>{msg}</li>
                ))}
              </ul>
            </div>
          )}

          {serverError && (
            <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {serverError}
            </div>
          )}

          {receipt && (
            <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
              {text(
                `Success: ${receipt.importedCount} parties imported, ${receipt.createdGroups} new groups, ${receipt.openingsPosted} opening journals posted.`,
                `সফল: ${receipt.importedCount}টি পার্টি ইমপোর্ট, ${receipt.createdGroups}টি নতুন গ্রুপ, ${receipt.openingsPosted}টি প্রারম্ভিক জার্নাল সংরক্ষিত।`,
              )}
            </div>
          )}

          {parsed.items.length > 0 && (
            <div className="max-h-48 overflow-auto rounded-lg border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{text('Name', 'নাম')}</TableHead>
                    <TableHead>{text('Roles', 'ভূমিকা')}</TableHead>
                    <TableHead>{text('Phone', 'মোবাইল')}</TableHead>
                    <TableHead>{text('Group', 'গ্রুপ')}</TableHead>
                    <TableHead className="text-right">{text('Opening', 'প্রারম্ভিক')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {parsed.items.slice(0, 20).map((row, idx) => (
                    <TableRow key={idx}>
                      <TableCell className="font-medium text-ink">{row.name}</TableCell>
                      <TableCell>{row.roles.join(', ')}</TableCell>
                      <TableCell>{row.phone ?? '—'}</TableCell>
                      <TableCell>{row.customerGroupName ?? '—'}</TableCell>
                      <TableCell className="text-right">
                        {row.opening ? `${taka(row.opening.amountMinor / 100)} (${row.opening.direction})` : '—'}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" size="sm" disabled={submitting} onClick={() => onOpenChange(false)}>
            {text('Close', 'বন্ধ করুন')}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={submitting || parsed.items.length === 0 || parsed.errors.length > 0 || receipt !== null}
            onClick={() => void handleCommit()}
            data-testid="party-import-commit"
          >
            {submitting
              ? text('Importing…', 'ইমপোর্ট হচ্ছে…')
              : text(`Import ${parsed.items.length} parties`, `${parsed.items.length}টি পার্টি ইমপোর্ট করুন`)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
