import { useState } from 'react';
import { MessageSquare } from 'lucide-react';
import { buildPartyStatementWhatsAppUrl, type PartyWhatsAppStatementInput } from '../../utils/partyWhatsAppShare';
import { SmsReminderDialog } from '../notifications/SmsReminderDialog';

export interface PartyWhatsAppShareButtonProps {
  statement: PartyWhatsAppStatementInput;
  disabled?: boolean;
  className?: string;
  showSmsReminder?: boolean;
  onShared?: (url: string, phone: string | null) => void;
}

/**
 * 1-click "Share on WhatsApp" + "SMS Reminder" buttons for PartyStatementDialog.
 * Opens the customer's direct WhatsApp chat or SMS Reminder dialog pre-filled with
 * the party's current balance and bilingual template.
 */
export function PartyWhatsAppShareButton({
  statement,
  disabled = false,
  className = '',
  showSmsReminder = true,
  onShared,
}: PartyWhatsAppShareButtonProps) {
  const isBn = statement.language === 'bn';
  const [smsOpen, setSmsOpen] = useState(false);

  const handleClick = () => {
    const { url, phone } = buildPartyStatementWhatsAppUrl(statement);
    if (typeof window !== 'undefined') {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
    onShared?.(url, phone);
  };

  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={handleClick}
        data-testid="party-statement-whatsapp-btn"
        className={
          'inline-flex h-9 items-center justify-center gap-1.5 rounded-md bg-emerald-600 px-3.5 text-[13px] font-medium text-white shadow-sm transition-colors hover:bg-emerald-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40 disabled:cursor-not-allowed disabled:opacity-50 ' +
          className
        }
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="size-4 shrink-0"
          aria-hidden="true"
        >
          <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
        </svg>
        <span>{isBn ? 'হোয়াটসঅ্যাপে পাঠান' : 'Share on WhatsApp'}</span>
      </button>

      {showSmsReminder && (
        <>
          <button
            type="button"
            disabled={disabled}
            onClick={() => setSmsOpen(true)}
            data-testid="party-statement-sms-btn"
            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-md border border-teal-600/40 bg-teal-50/70 px-3 text-[13px] font-medium text-teal-800 transition-colors hover:bg-teal-600 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500/40 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-teal-950/50 dark:text-teal-200"
          >
            <MessageSquare className="size-4 shrink-0" aria-hidden="true" />
            <span>{isBn ? 'SMS রিমাইন্ডার' : 'SMS Reminder'}</span>
          </button>

          <SmsReminderDialog
            open={smsOpen}
            onClose={() => setSmsOpen(false)}
            businessName={statement.businessName}
            partyId={statement.partyName}
            partyName={statement.partyName}
            partyPhone={statement.partyPhone}
            role={statement.relationship}
            amount={statement.closingBalance}
            initialLanguage={isBn ? 'bn' : 'en'}
          />
        </>
      )}
    </>
  );
}
