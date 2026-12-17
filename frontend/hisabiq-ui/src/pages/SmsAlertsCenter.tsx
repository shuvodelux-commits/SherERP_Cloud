import { useState } from 'react';
import { Bell, MessageSquare } from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { SmsAlertsHub } from '../components/notifications/SmsAlertsHub';
import { ErpNotificationsWorkbench } from './ErpNotifications';
import { useUiCopy } from '../i18n/useUiCopy';

type CenterView = 'hub' | 'rules';

export function SmsAlertsCenter() {
  const { text } = useUiCopy();
  const [view, setView] = useState<CenterView>('hub');

  return (
    <div className="mx-auto max-w-[1440px] space-y-4">
      <PageHeader
        title="SMS Alerts & Due Reminders"
        titleBn="এসএমএস অ্যালার্ট ও বকেয়া রিমাইন্ডার"
        description="Send or queue due, overdue, borrower loan, lender, and supplier SMS reminders. Provider-ready for Bangladesh SMS gateways."
        descriptionBn="গ্রাহকের বকেয়া, মেয়াদোত্তীর্ণ বাকি, ঋণগ্রহীতা ও ঋণদাতার SMS রিমাইন্ডার পাঠান বা কিউ করুন।"
        actions={
          <div className="inline-flex rounded-full border border-border bg-card p-1">
            <button
              type="button"
              onClick={() => setView('hub')}
              className={
                'inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors ' +
                (view === 'hub' ? 'bg-teal-600 text-white' : 'text-ink-600 hover:text-ink')
              }
            >
              <MessageSquare className="size-3.5" aria-hidden="true" />
              <span>{text('SMS Reminders', 'SMS রিমাইন্ডার')}</span>
            </button>
            <button
              type="button"
              onClick={() => setView('rules')}
              className={
                'inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors ' +
                (view === 'rules' ? 'bg-teal-600 text-white' : 'text-ink-600 hover:text-ink')
              }
            >
              <Bell className="size-3.5" aria-hidden="true" />
              <span>{text('Automation Rules', 'অটোমেশন নিয়ম')}</span>
            </button>
          </div>
        }
      />

      {view === 'hub' ? <SmsAlertsHub /> : <ErpNotificationsWorkbench embedded />}
    </div>
  );
}

export function ErpNotifications() {
  return <SmsAlertsCenter />;
}
