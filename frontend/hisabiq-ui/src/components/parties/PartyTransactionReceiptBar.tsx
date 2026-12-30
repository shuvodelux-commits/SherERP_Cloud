import { Crown, Printer } from 'lucide-react';
import { Button } from '../Button';
import { useUiCopy } from '../../i18n/useUiCopy';
import type { PrintPaperSize } from '../../documents/previewSettings';

type Props = {
  label: string;
  hasMultiRoles: boolean;
  includeMultiRole: boolean;
  multiRoleUnlocked?: boolean;
  onToggleMultiRole: (checked: boolean) => void;
  onPrint: (paper: PrintPaperSize) => void;
  onDismiss: () => void;
};

export function PartyTransactionReceiptBar({
  label,
  hasMultiRoles,
  includeMultiRole,
  multiRoleUnlocked = true,
  onToggleMultiRole,
  onPrint,
  onDismiss,
}: Props) {
  const { text } = useUiCopy();
  return (
    <div
      data-testid="party-transaction-receipt-bar"
      role="status"
      className="flex flex-wrap items-center justify-between gap-2 border-b border-teal-200 bg-teal-50/70 px-4 py-2 text-xs text-teal-900 dark:border-teal-900/60 dark:bg-teal-950/40 dark:text-teal-100"
    >
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-medium">{label}</span>
        {hasMultiRoles && (
          <label
            className={`inline-flex items-center gap-1.5 text-[11px] font-medium text-teal-900 dark:text-teal-100 ${
              multiRoleUnlocked ? 'cursor-pointer' : 'cursor-not-allowed opacity-75'
            }`}
          >
            <input
              type="checkbox"
              data-testid="party-receipt-multi-role-toggle"
              className="size-3.5 accent-teal-600"
              checked={multiRoleUnlocked ? includeMultiRole : false}
              disabled={!multiRoleUnlocked}
              onChange={(e) => {
                if (!multiRoleUnlocked) return;
                onToggleMultiRole(e.target.checked);
              }}
            />
            {text('All roles balance', 'সব ভূমিকার হিসাব')}
            {!multiRoleUnlocked && (
              <span
                data-testid="party-receipt-multi-role-premium-lock"
                className="inline-flex items-center gap-0.5 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
              >
                <Crown className="size-2.5" /> {text('Premium', 'প্রিমিয়াম')}
              </span>
            )}
          </label>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-party-receipt-print="A4"
          onClick={() => onPrint('A4')}
        >
          <Printer className="size-3.5" /> {text('Print A4', 'A4 প্রিন্ট')}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-party-receipt-print="80 mm"
          onClick={() => onPrint('80 mm')}
        >
          80mm
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-party-receipt-print="58 mm"
          onClick={() => onPrint('58 mm')}
        >
          58mm
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDismiss}>
          {text('Dismiss', 'বাদ দিন')}
        </Button>
      </div>
    </div>
  );
}
