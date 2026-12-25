import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button, SettingCard } from '../ui';
import { useUiCopy } from '../../i18n/useUiCopy';
import { useTenantSettings } from '../TenantSettingsProvider';
import { isSherErpLiveModeActive } from '../../integration/shererp-live-store';
import {
  getDirectPrintTransportHook,
  isThermalPaper,
  useDevicePrinters,
  type DevicePrinterProfile,
} from '../../printing/devicePrinters';
import { PrinterWizardDialog } from './PrinterWizardDialog';

export function PrintersSettingsPage() {
  const { text, language } = useUiCopy();
  const { state: tenantSettings } = useTenantSettings();
  const {
    printers,
    activeThermalPrinter,
    activeA4Printer,
    upsertPrinter,
    removePrinter,
    setActive,
    setStatus,
  } = useDevicePrinters();

  const [wizardOpen, setWizardOpen] = useState(false);
  const [editingPrinter, setEditingPrinter] = useState<DevicePrinterProfile | null>(null);

  const openAddWizard = () => {
    setEditingPrinter(null);
    setWizardOpen(true);
  };

  const openEditWizard = (printer: DevicePrinterProfile) => {
    setEditingPrinter(printer);
    setWizardOpen(true);
  };

  const runTestPrint = async (printer: DevicePrinterProfile) => {
    try {
      const directHook = getDirectPrintTransportHook();
      if (directHook && printer.transport !== 'system') {
        const directOk = await directHook(printer, { testPrint: true, language });
        if (directOk) {
          setStatus(printer.id, 'ready');
          toast.success(text(`Test sent to ${printer.nickname}.`, `${printer.nickname}-এ টেস্ট পাঠানো হয়েছে।`));
          return;
        }
      }

      const biz = tenantSettings.sections.business;
      const { printReceipt } = await import('../../components/brand/printReceipt');
      const ok = printReceipt(
        {
          invoice: 'TEST-001',
          customer: text('Test Customer · নমুনা ক্রেতা', 'নমুনা ক্রেতা · Test Customer'),
          lines: [
            {
              name: `${printer.nickname} · হিসাবিক টেস্ট প্রিন্ট`,
              quantity: '1 Pcs',
              price: 100,
              total: 100,
            },
          ],
          subtotal: 100,
          discount: 0,
          rounding: 0,
          total: 100,
          paid: 100,
          due: 0,
          method: 'Cash',
          payments: [{ method: 'Cash', amount: 100 }],
          change: 0,
          language,
          branding: {
            name: biz.name || 'HisabIQ',
            nameBn: biz.nameBn,
            phone: biz.phone,
            address: biz.address,
            logo: biz.logo,
            showLogo: tenantSettings.sections.invoices.showLogo,
            footer: tenantSettings.sections.invoices.footer,
            design: {
              ...tenantSettings.sections.invoices.design,
              paper: printer.paper,
            },
          },
        },
        undefined,
        {
          liveMode: isSherErpLiveModeActive(),
          paperOverride: printer.paper,
        },
      );
      if (!ok) {
        toast.error(text('Could not open the print dialog. Try again.', 'প্রিন্ট ডায়ালগ খোলা যায়নি। আবার চেষ্টা করুন।'));
      }
    } catch {
      toast.error(text('Could not send test print.', 'টেস্ট প্রিন্ট পাঠানো যায়নি।'));
    }
  };

  const handleReconnect = (printer: DevicePrinterProfile) => {
    setStatus(printer.id, printer.transport === 'system' ? 'system' : 'ready');
    toast.success(
      text(
        `${printer.nickname} marked ready on this device.`,
        `এই ডিভাইসে ${printer.nickname} প্রস্তুত হিসেবে চিহ্নিত হয়েছে।`,
      ),
    );
  };

  return (
    <div className="space-y-4" data-settings-printers-page="">
      <SettingCard
        title={text('Printers & devices', 'প্রিন্টার ও ডিভাইস')}
        titleBn="প্রিন্টার ও ডিভাইস"
        description={text(
          'Connect Bluetooth, USB, or A4 printers on this counter device. Any signed-in staff member can configure their own device without changing shop invoice design.',
          'এই কাউন্টার ডিভাইসে ব্লুটুথ, ইউএসবি বা A4 প্রিন্টার যুক্ত করুন। দোকানের বিল ডিজাইন না বদলেই যেকোনো কর্মী নিজের ডিভাইসের প্রিন্টার সেট করতে পারবেন।',
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2 rounded-lg border border-border bg-ink-50/60 px-3 py-2 text-xs text-ink-600">
            <ShieldCheck className="mt-0.5 size-4 shrink-0 text-teal-600" aria-hidden="true" />
            <span>
              {text(
                'Device-local only (survives staff logout & multi-shop switches). Shop name, logo, and footer still load live from your active shop.',
                'শুধু এই ডিভাইসে সংরক্ষিত (কর্মী লগআউট বা দোকান বদলালেও থাকবে)। দোকানের নাম, লোগো ও ফুটার সক্রিয় দোকান থেকে সরাসরি লোড হয়।',
              )}
            </span>
          </div>
          <Button
            onClick={openAddWizard}
            className="[@media(pointer:coarse)]:min-h-11"
            data-printers-add-btn=""
          >
            <Plus className="size-4" aria-hidden="true" />
            {text('Connect a printer', 'নতুন প্রিন্টার যুক্ত করুন')}
          </Button>
        </div>
      </SettingCard>

      {printers.length === 0 ? (
        <SettingCard title={text('No printers saved on this device', 'এই ডিভাইসে কোনো প্রিন্টার যুক্ত নেই')}>
          <div className="flex flex-col items-start gap-3 py-2 text-xs text-ink-600">
            <p>
              {text(
                'You can still print anytime using System Print in POS and Sales. Add a 58mm, 80mm, or A4 printer here for 1-click default routing, quick switching, and optional auto-print.',
                'আপনি এখনো POS ও বিক্রি থেকে সিস্টেম প্রিন্ট করতে পারবেন। দ্রুত ডিফল্ট প্রিন্ট, সহজ সুইচিং ও ঐচ্ছিক অটো-প্রিন্টের জন্য এখানে ৫৮মিমি, ৮০মিমি বা A4 প্রিন্টার যুক্ত করুন।',
              )}
            </p>
            <Button variant="outline" onClick={openAddWizard}>
              <Printer className="size-4" aria-hidden="true" />
              {text('Start 5-step printer wizard', '৫-ধাপের প্রিন্টার সেটআপ শুরু করুন')}
            </Button>
          </div>
        </SettingCard>
      ) : (
        <div className="space-y-3" data-printers-list="">
          {printers.map((printer) => {
            const isActiveThermal = activeThermalPrinter?.id === printer.id;
            const isActiveA4 = activeA4Printer?.id === printer.id;
            const isActive = isActiveThermal || isActiveA4;
            return (
              <div
                key={printer.id}
                data-printer-card={printer.id}
                className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 shadow-card sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Printer className="size-4 text-teal-600" aria-hidden="true" />
                    <h3 className="text-sm font-semibold text-ink">{printer.nickname}</h3>
                    {isActiveThermal && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-teal-50 px-2 py-0.5 text-[10.5px] font-medium text-teal-800 ring-1 ring-teal-200">
                        <CheckCircle2 className="size-3" aria-hidden="true" />
                        {text('Active Thermal', 'সক্রিয় থার্মাল')}
                      </span>
                    )}
                    {isActiveA4 && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-info-bg px-2 py-0.5 text-[10.5px] font-medium text-info ring-1 ring-border">
                        <CheckCircle2 className="size-3" aria-hidden="true" />
                        {text('Active A4', 'সক্রিয় A4')}
                      </span>
                    )}
                    <span className="rounded-full border border-border bg-ink-50 px-2 py-0.5 text-[10.5px] text-ink-600">
                      {printer.status === 'ready'
                        ? text('Ready', 'প্রস্তুত')
                        : printer.status === 'reconnect'
                          ? text('Tap to reconnect', 'আবার যুক্ত করুন')
                          : text('System print', 'সিস্টেম প্রিন্ট')}
                    </span>
                  </div>
                  <p className="text-xs text-ink-500">
                    {printer.paper} · {printer.connectionType} ({printer.transport}) ·{' '}
                    {printer.copies} {text(printer.copies === 1 ? 'copy' : 'copies', 'কপি')}
                    {isThermalPaper(printer.paper) && printer.autoCut
                      ? ` · ${text('Auto-cut', 'অটো-কাট')}`
                      : ''}
                    {isThermalPaper(printer.paper) && printer.cashDrawerKick
                      ? ` · ${text('Drawer (cash only)', 'ড্রয়ার (শুধু ক্যাশ)')}`
                      : ''}
                    {printer.autoPrint ? ` · ${text('Auto-print ON', 'অটো-প্রিন্ট চালু')}` : ''}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    className="[@media(pointer:coarse)]:min-h-11"
                    onClick={() => void runTestPrint(printer)}
                  >
                    <Printer className="size-3.5" aria-hidden="true" />
                    {text('Test Print', 'টেস্ট প্রিন্ট')}
                  </Button>
                  {printer.transport !== 'system' && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="[@media(pointer:coarse)]:min-h-11"
                      onClick={() => handleReconnect(printer)}
                    >
                      <RefreshCw className="size-3.5" aria-hidden="true" />
                      {text('Reconnect', 'পুনঃসংযোগ')}
                    </Button>
                  )}
                  {!isActive && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="[@media(pointer:coarse)]:min-h-11"
                      onClick={() => {
                        setActive(printer.id);
                        toast.success(
                          text(
                            `${printer.nickname} is now active.`,
                            `${printer.nickname} এখন সক্রিয়।`,
                          ),
                        );
                      }}
                    >
                      {text('Set active', 'সক্রিয় করুন')}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    className="[@media(pointer:coarse)]:min-h-11"
                    onClick={() => openEditWizard(printer)}
                    aria-label={`Edit ${printer.nickname}`}
                  >
                    <Pencil className="size-3.5" aria-hidden="true" />
                    {text('Edit', 'সম্পাদনা')}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="border-danger/30 text-danger hover:bg-danger-bg/50 [@media(pointer:coarse)]:min-h-11"
                    onClick={() => {
                      removePrinter(printer.id);
                      toast.success(
                        text(`Removed ${printer.nickname}.`, `${printer.nickname} মুছে ফেলা হয়েছে।`),
                      );
                    }}
                    aria-label={`Remove ${printer.nickname}`}
                  >
                    <Trash2 className="size-3.5" aria-hidden="true" />
                    {text('Remove', 'মুছুন')}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-500">
        <span>
          {text(
            'Need to change receipt template, logo, or shop footer?',
            'রসিদের ডিজাইন, লোগো বা ফুটার বদলাতে চান?',
          )}
        </span>
        <Link to="/app/settings/invoices" className="font-medium text-teal-700 hover:underline">
          {text('Open Invoices & printing →', 'বিল ও প্রিন্ট সেটিংস খুলুন →')}
        </Link>
      </div>

      <PrinterWizardDialog
        key={editingPrinter?.id ?? (wizardOpen ? 'new-open' : 'closed')}
        open={wizardOpen}
        editingPrinter={editingPrinter}
        onClose={() => setWizardOpen(false)}
        onSave={(input, opts) => upsertPrinter(input, opts).printer}
      />
    </div>
  );
}
