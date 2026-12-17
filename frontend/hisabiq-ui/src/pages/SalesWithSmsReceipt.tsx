import { useState, useSyncExternalStore } from 'react';
import { Send } from 'lucide-react';
import { Button } from '../components/Button';
import { SmsReminderDialog } from '../components/notifications/SmsReminderDialog';
import {
  clearLastSalesPaymentReceipt,
  getLastSalesPaymentReceipt,
  subscribeSalesPaymentReceipt,
} from '../data/salesPreviewStore';
import { getPartyPreviewSnapshot } from '../data/partyPreviewStore';
import { readSmsReminderState, subscribeSmsReminderState } from '../notifications/smsReminderEngine';
import { useTenantSettings } from '../settings/TenantSettingsProvider';
import { useUiCopy } from '../i18n/useUiCopy';
import { taka } from '../utils/currency';
import { Sales as BaseSales } from './Sales';

/**
 * Wraps the Sales workspace with a non-intrusive 1-tap Payment Receipt SMS banner
 * whenever a customer invoice payment is recorded and `autoReminders.paymentReceived` is enabled.
 */
export function Sales() {
  const { text, language } = useUiCopy();
  const { state: tenant } = useTenantSettings();
  const receipt = useSyncExternalStore(
    subscribeSalesPaymentReceipt,
    getLastSalesPaymentReceipt,
    getLastSalesPaymentReceipt,
  );
  const smsReminderState = useSyncExternalStore(
    subscribeSmsReminderState,
    readSmsReminderState,
    readSmsReminderState,
  );
  const [smsOpen, setSmsOpen] = useState(false);

  const biz = tenant.sections.business;
  const shopName = language === 'Bangla' ? (biz.nameBn || biz.name || 'HisabIQ') : (biz.name || 'HisabIQ');
  const shopPhone = biz.phone || '';

  const matchedParty = receipt
    ? getPartyPreviewSnapshot().parties.find(
        (p) =>
          (receipt.partyId && p.id === receipt.partyId) ||
          p.name.trim().toLowerCase() === receipt.customerName.trim().toLowerCase(),
      )
    : undefined;
  const resolvedPhone = receipt?.customerPhone || matchedParty?.phone;

  return (
    <>
      {receipt && receipt.amount > 0 && smsReminderState.config.autoReminders.paymentReceived && (
        <div
          data-testid="sales-payment-receipt-sms-banner"
          role="status"
          className="mx-auto mb-3 flex max-w-[1440px] flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-200 bg-teal-50/70 px-4 py-2.5 text-xs text-teal-900 shadow-card dark:border-teal-900/60 dark:bg-teal-950/40 dark:text-teal-100"
        >
          <span className="font-medium">
            {text(
              `Payment received (${taka(receipt.amount)} · ${receipt.invoices.join(', ')}). Send SMS receipt to ${receipt.customerName}?`,
              `পেমেন্ট জমা হয়েছে (${taka(receipt.amount)} · ${receipt.invoices.join(', ')})। ${receipt.customerName}-কে SMS রসিদ পাঠাবেন?`,
            )}
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              data-testid="sales-payment-receipt-sms-btn"
              onClick={() => setSmsOpen(true)}
            >
              <Send className="size-3.5" />
              {text('Send Payment Receipt SMS', 'পেমেন্ট রসিদ SMS পাঠান')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setSmsOpen(false);
                clearLastSalesPaymentReceipt();
              }}
            >
              {text('Dismiss', 'বাদ দিন')}
            </Button>
          </div>
        </div>
      )}

      <BaseSales />

      {receipt && (
        <SmsReminderDialog
          open={smsOpen}
          onClose={() => setSmsOpen(false)}
          businessName={shopName}
          businessPhone={shopPhone}
          partyId={receipt.partyId || matchedParty?.id || receipt.customerName}
          partyName={receipt.customerName}
          partyPhone={resolvedPhone}
          role="Customer"
          amount={receipt.amount}
          initialAlertType="payment_received"
          initialLanguage={language === 'Bangla' ? 'bn' : 'en'}
          onRecorded={() => {
            setSmsOpen(false);
            clearLastSalesPaymentReceipt();
          }}
        />
      )}
    </>
  );
}
