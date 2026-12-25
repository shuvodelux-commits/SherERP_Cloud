import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  AlertCircle,
  ArrowRight,
  Bluetooth,
  Cable,
  CheckCircle2,
  HelpCircle,
  Laptop,
  Plug,
  Printer,
  Smartphone,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button, Input, SettingsDialog, Switch } from '../ui';
import { useUiCopy } from '../../i18n/useUiCopy';
import { useTenantSettings } from '../TenantSettingsProvider';
import {
  DEVICE_CLASS_OPTIONS,
  detectBrowserCapabilities,
  detectDeviceClass,
  getTransportMatrix,
  type ConnectionType,
  type DeviceClass,
  type PrinterTransport,
} from '../../printing/capabilities';
import {
  isThermalPaper,
  type DevicePrinterInput,
  type DevicePrinterProfile,
  type PrinterPaper,
} from '../../printing/devicePrinters';
import {
  connectPrinterHardware,
  dispatchDirectTestPrint,
} from '../../printing/printDispatcher';

const WIZARD_STEPS = [
  { id: 'device', label: 'This device', bn: 'এই ডিভাইস' },
  { id: 'connection', label: 'Connection', bn: 'সংযোগের ধরন' },
  { id: 'paper', label: 'Paper & options', bn: 'কাগজ ও অপশন' },
  { id: 'test', label: 'Pair & test', bn: 'পেয়ার ও টেস্ট' },
  { id: 'save', label: 'Save & POS', bn: 'সংরক্ষণ ও পিওএস' },
] as const;

export interface PrinterWizardDialogProps {
  open: boolean;
  editingPrinter?: DevicePrinterProfile | null;
  onClose: () => void;
  onSave: (
    input: DevicePrinterInput,
    options: { readonly setAsDefault: boolean },
  ) => DevicePrinterProfile;
}

export function PrinterWizardDialog({
  open,
  editingPrinter,
  onClose,
  onSave,
}: PrinterWizardDialogProps) {
  const { text, language } = useUiCopy();
  const { state: tenantSettings } = useTenantSettings();
  const reduced = useReducedMotion();

  const detectedClass = useMemo(() => detectDeviceClass(), []);
  const [step, setStep] = useState(0);
  const [deviceClass, setDeviceClass] = useState<DeviceClass>(
    editingPrinter?.deviceClass ?? detectedClass,
  );
  const [connectionType, setConnectionType] = useState<ConnectionType>(
    editingPrinter?.connectionType ?? (detectedClass === 'ios' ? 'system' : 'wired'),
  );
  const liveCaps = useMemo(
    () => detectBrowserCapabilities(undefined, undefined, deviceClass),
    [deviceClass],
  );
  const matrix = useMemo(
    () => getTransportMatrix(deviceClass, connectionType, liveCaps),
    [deviceClass, connectionType, liveCaps],
  );

  const [transport, setTransport] = useState<PrinterTransport>(
    editingPrinter?.transport ?? matrix.recommended,
  );
  const [paper, setPaper] = useState<PrinterPaper>(editingPrinter?.paper ?? '80 mm');
  const [nickname, setNickname] = useState<string>(
    editingPrinter?.nickname ?? 'Counter 80mm Thermal',
  );
  const [copies, setCopies] = useState<1 | 2>(editingPrinter?.copies ?? 1);
  const [autoCut, setAutoCut] = useState<boolean>(editingPrinter?.autoCut ?? true);
  const [cashDrawerKick, setCashDrawerKick] = useState<boolean>(
    editingPrinter?.openDrawerOnCash ?? editingPrinter?.cashDrawerKick ?? false,
  );
  const [autoPrint, setAutoPrint] = useState<boolean>(editingPrinter?.autoPrint ?? false);
  const [serialBaud, setSerialBaud] = useState<9600 | 115200>(
    editingPrinter?.serialBaud ?? 9600,
  );
  const [vendorId, setVendorId] = useState<number | undefined>(editingPrinter?.vendorId);
  const [productId, setProductId] = useState<number | undefined>(editingPrinter?.productId);
  const [connected, setConnected] = useState<boolean>(false);
  const [connecting, setConnecting] = useState<boolean>(false);
  const [setAsDefault, setSetAsDefault] = useState<boolean>(true);
  const [testSent, setTestSent] = useState<boolean>(false);
  const [testing, setTesting] = useState<boolean>(false);
  const [savedPrinter, setSavedPrinter] = useState<DevicePrinterProfile | null>(null);

  const effectiveTransport: PrinterTransport = matrix.options.some(
    (opt) => opt.transport === transport,
  )
    ? transport
    : matrix.recommended;

  const draftId = editingPrinter?.id ?? 'wizard-preview-printer';

  const handleDeviceClassChange = (nextClass: DeviceClass) => {
    setDeviceClass(nextClass);
    const nextConn: ConnectionType = nextClass === 'ios' ? 'system' : connectionType;
    setConnectionType(nextConn);
    const nextCaps = detectBrowserCapabilities(undefined, undefined, nextClass);
    const nextMatrix = getTransportMatrix(nextClass, nextConn, nextCaps);
    setTransport(nextMatrix.recommended);
  };

  const handleConnectionChange = (nextConn: ConnectionType) => {
    setConnectionType(nextConn);
    const nextMatrix = getTransportMatrix(deviceClass, nextConn, liveCaps);
    setTransport(nextMatrix.recommended);
  };

  const handlePaperChange = (nextPaper: PrinterPaper) => {
    setPaper(nextPaper);
    if (!editingPrinter) {
      if (nextPaper === '58 mm') setNickname('Counter 58mm Thermal');
      else if (nextPaper === '80 mm') setNickname('Counter 80mm Thermal');
      else setNickname('Office A4 Printer');
    }
    if (nextPaper === 'A4') {
      setAutoCut(false);
      setCashDrawerKick(false);
    }
  };

  const handleLiveConnect = async () => {
    setConnecting(true);
    try {
      const res = await connectPrinterHardware({
        id: draftId,
        transport: effectiveTransport,
        vendorId,
        productId,
      });
      if (res.ok) {
        setConnected(true);
        if (typeof res.vendorId === 'number') setVendorId(res.vendorId);
        if (typeof res.productId === 'number') setProductId(res.productId);
        toast.success(text('Printer connected on this device.', 'এই ডিভাইসে প্রিন্টার যুক্ত হয়েছে।'));
      } else if (res.error) {
        toast.error(language === 'Bangla' ? res.error.bn : `${res.error.en} · ${res.error.bn}`);
      }
    } finally {
      setConnecting(false);
    }
  };

  const sendTestPrint = async () => {
    setTesting(true);
    try {
      const biz = tenantSettings.sections.business;
      const previewProfile: DevicePrinterProfile = {
        id: draftId,
        nickname: nickname.trim() || `Counter ${paper}`,
        deviceClass,
        connectionType,
        transport: effectiveTransport,
        paper,
        copies,
        autoCut,
        cashDrawerKick: false,
        openDrawerOnCash: false,
        autoPrint: false,
        serialBaud,
        status: effectiveTransport === 'system' ? 'system' : 'ready',
        vendorId,
        productId,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const res = await dispatchDirectTestPrint(previewProfile, {
        shopName: biz.name || 'HisabIQ',
        shopNameBn: biz.nameBn,
        language,
        explicitDrawerTest: false,
      });
      if (!res.ok) {
        toast.error(text('Could not send test print. Try again.', 'টেস্ট প্রিন্ট পাঠানো যায়নি। আবার চেষ্টা করুন।'));
      } else {
        setTestSent(true);
        toast.success(
          res.mode === 'direct'
            ? text(`Direct ESC/POS ruler test sent (${paper}).`, `${paper} সরাসরি ESC/POS রুলার টেস্ট পাঠানো হয়েছে।`)
            : text(`Test receipt opened for ${paper}.`, `${paper} এর জন্য টেস্ট রসিদ খোলা হয়েছে।`),
        );
      }
    } catch {
      toast.error(text('Could not send test print. Try again.', 'টেস্ট প্রিন্ট পাঠানো যায়নি। আবার চেষ্টা করুন।'));
    } finally {
      setTesting(false);
    }
  };

  const handleSave = () => {
    const cleanName = nickname.trim() || (paper === 'A4' ? 'Office A4 Printer' : `Counter ${paper} Thermal`);
    const drawerAllowed = isThermalPaper(paper) ? cashDrawerKick : false;
    const saved = onSave(
      {
        id: editingPrinter?.id,
        nickname: cleanName,
        deviceClass,
        connectionType,
        transport: effectiveTransport,
        paper,
        copies,
        autoCut: isThermalPaper(paper) ? autoCut : false,
        cashDrawerKick: drawerAllowed,
        openDrawerOnCash: drawerAllowed,
        autoPrint,
        serialBaud,
        vendorId,
        productId,
        status: effectiveTransport === 'system' ? 'system' : connected ? 'ready' : 'reconnect',
      },
      { setAsDefault },
    );
    setSavedPrinter(saved);
    toast.success(
      text(
        `Saved "${saved.nickname}" on this device.`,
        `এই ডিভাইসে "${saved.nickname}" সংরক্ষণ করা হয়েছে।`,
      ),
    );
  };

  const pairingHint = (() => {
    if (deviceClass === 'ios') {
      return text(
        'Connect your iPhone/iPad to the same Wi-Fi as your AirPrint printer, then tap Send test print.',
        'আপনার AirPrint প্রিন্টারের একই Wi-Fi-এ যুক্ত হয়ে টেস্ট প্রিন্টে ট্যাপ করুন।',
      );
    }
    if (connectionType === 'bluetooth' && (deviceClass === 'android-phone' || deviceClass === 'android-pos')) {
      return text(
        'Pair the printer in Android Bluetooth settings (PIN is usually 0000 or 1234). On Sunmi terminals, the built-in printer is ready via RawBT.',
        'অ্যান্ড্রয়েড ব্লুটুথ সেটিংসে প্রিন্টার পেয়ার করুন (সাধারণত PIN 0000 বা 1234)। Sunmi মেশিনে বিল্ট-ইন প্রিন্টার RawBT দিয়ে প্রস্তুত থাকে।',
      );
    }
    if (connectionType === 'bluetooth') {
      return text(
        'Pair the printer in OS Bluetooth settings first so an Outgoing COM / serial port or OS printer appears.',
        'প্রথমে কম্পিউটারের ব্লুটুথ সেটিংসে প্রিন্টার পেয়ার করুন, যাতে COM পোর্ট বা OS প্রিন্টার দেখা যায়।',
      );
    }
    if (connectionType === 'wired') {
      return text(
        'Plug in the USB cable and power on the printer. Ensure paper roll is loaded face-down toward the thermal head.',
        'USB ক্যাবল লাগিয়ে প্রিন্টার চালু করুন এবং থার্মাল পেপার রোল ঠিকভাবে বসানো আছে কিনা দেখুন।',
      );
    }
    return text(
      'Select your installed OS printer in the browser print dialog and verify paper size matches.',
      'ব্রাউজার প্রিন্ট ডায়ালগে ইনস্টল করা প্রিন্টার ও কাগজের মাপ মিলিয়ে নিন।',
    );
  })();

  if (!open) return null;

  return (
    <SettingsDialog
      title={
        editingPrinter
          ? text('Edit device printer', 'প্রিন্টার সম্পাদনা করুন')
          : text('Connect a printer', 'নতুন প্রিন্টার যুক্ত করুন')
      }
      description={text(
        'Saved only on this device. Survives staff sign-out and shop switches.',
        'শুধুমাত্র এই ডিভাইসে সংরক্ষিত থাকে। কর্মী লগআউট বা দোকান বদলালেও মুছে যাবে না।',
      )}
      open={open}
      onClose={onClose}
    >
      <div className="space-y-4" data-printer-wizard="">
        <ol className="flex items-center gap-1.5" aria-label="Printer setup steps">
          {WIZARD_STEPS.map((item, i) => (
            <li key={item.id} className="flex min-w-0 flex-1 flex-col gap-1">
              <span
                className={`h-1.5 rounded-full transition-colors ${i <= step ? 'bg-teal-600' : 'bg-ink-100'}`}
              />
              <span
                className={`truncate text-[10.5px] ${i === step ? 'font-semibold text-ink' : 'text-ink-400'}`}
                aria-current={i === step ? 'step' : undefined}
              >
                {i + 1}. {text(item.label, item.bn)}
              </span>
            </li>
          ))}
        </ol>

        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={step}
            initial={reduced ? false : { opacity: 0, x: 12 }}
            animate={{ opacity: 1, x: 0 }}
            exit={reduced ? undefined : { opacity: 0, x: -12 }}
            transition={{ duration: 0.16 }}
            className="space-y-3"
          >
            {step === 0 && (
              <div className="space-y-3" data-printer-wizard-step="1">
                <div className="flex items-center gap-2 text-[13px] font-semibold text-ink">
                  {deviceClass.startsWith('android') || deviceClass === 'ios' ? (
                    <Smartphone className="size-4 text-teal-600" aria-hidden="true" />
                  ) : (
                    <Laptop className="size-4 text-teal-600" aria-hidden="true" />
                  )}
                  <span>{text('Step 1: This device & browser capabilities', 'ধাপ ১: এই ডিভাইস ও ব্রাউজারের সক্ষমতা')}</span>
                </div>
                <label className="block space-y-1 text-xs font-medium text-ink-600">
                  <span>{text('Detected device (override if needed)', 'শনাক্ত করা ডিভাইস (প্রয়োজনে বদলান)')}</span>
                  <select
                    aria-label="Device class"
                    value={deviceClass}
                    onChange={(e) => handleDeviceClassChange(e.target.value as DeviceClass)}
                    className="h-10 w-full rounded-md border border-input bg-card px-3 text-sm text-ink"
                  >
                    {DEVICE_CLASS_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {text(opt.label, opt.labelBn)}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="rounded-lg border border-border bg-ink-50/50 p-3">
                  <p className="mb-2 text-[11px] font-medium text-ink-500">
                    {text('Live browser capabilities', 'লাইভ ব্রাউজার সক্ষমতা')}
                  </p>
                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    {[
                      ['System Print', liveCaps.systemPrint],
                      ['WebSerial', liveCaps.webSerial],
                      ['WebBluetooth', liveCaps.webBluetooth],
                      ['WebUSB', liveCaps.webUsb],
                      ['RawBT (Android)', liveCaps.rawBt],
                    ].map(([label, ok]) => (
                      <span
                        key={String(label)}
                        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-medium ${
                          ok
                            ? 'border-teal-200 bg-teal-50 text-teal-800'
                            : 'border-border bg-card text-ink-400'
                        }`}
                      >
                        <span
                          className={`size-1.5 rounded-full ${ok ? 'bg-teal-600' : 'bg-ink-300'}`}
                        />
                        {String(label)}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {step === 1 && (
              <div className="space-y-3" data-printer-wizard-step="2">
                <p className="text-[13px] font-semibold text-ink">
                  {text('Step 2: Connection type & transport', 'ধাপ ২: সংযোগের ধরন ও মাধ্যম')}
                </p>

                <div className="grid gap-2 sm:grid-cols-3">
                  {(
                    [
                      {
                        id: 'bluetooth' as const,
                        icon: Bluetooth,
                        label: text('Bluetooth', 'ব্লুটুথ'),
                        disabled: deviceClass === 'ios',
                      },
                      {
                        id: 'wired' as const,
                        icon: Cable,
                        label: text('Wired USB / Serial', 'ইউএসবি / ক্যাবল'),
                        disabled: deviceClass === 'ios',
                      },
                      {
                        id: 'system' as const,
                        icon: Printer,
                        label: text('System / AirPrint', 'সিস্টেম / AirPrint'),
                        disabled: false,
                      },
                    ] as const
                  ).map((item) => {
                    const Icon = item.icon;
                    const active = connectionType === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        disabled={item.disabled}
                        onClick={() => handleConnectionChange(item.id)}
                        className={`flex min-h-11 items-center gap-2 rounded-lg border px-3 py-2 text-left text-xs font-medium transition-colors ${
                          active
                            ? 'border-teal-600 bg-teal-50 text-teal-900'
                            : 'border-border bg-card text-ink hover:bg-accent'
                        } disabled:cursor-not-allowed disabled:opacity-50`}
                      >
                        <Icon className="size-4 shrink-0" aria-hidden="true" />
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </div>

                {matrix.iosLimitationNote && (
                  <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning-bg/50 p-2.5 text-xs text-ink-700">
                    <AlertCircle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
                    <p>{text(matrix.iosLimitationNote, matrix.iosLimitationNoteBn ?? matrix.iosLimitationNote)}</p>
                  </div>
                )}

                <div className="space-y-2">
                  <p className="text-[11px] font-medium text-ink-500">
                    {text('Available transports for this device', 'এই ডিভাইসের উপযোগী মাধ্যম')}
                  </p>
                  {matrix.options.map((opt) => {
                    const selected = effectiveTransport === opt.transport;
                    return (
                      <label
                        key={opt.transport}
                        className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 text-xs transition-colors ${
                          selected ? 'border-teal-600 bg-teal-50/60' : 'border-border bg-card'
                        }`}
                      >
                        <input
                          type="radio"
                          name="printer-transport"
                          value={opt.transport}
                          checked={selected}
                          onChange={() => setTransport(opt.transport)}
                          className="mt-0.5 accent-teal-600"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-ink">
                              {text(opt.label, opt.labelBn)}
                            </span>
                            {opt.recommended && (
                              <span className="rounded-full bg-teal-600 px-2 py-0.5 text-[10px] font-medium text-white">
                                {text('Recommended', 'প্রস্তাবিত')}
                              </span>
                            )}
                            {!opt.available && (
                              <span className="rounded-full bg-ink-100 px-2 py-0.5 text-[10px] text-ink-500">
                                {text('Unavailable in this browser', 'এই ব্রাউজারে সক্রিয় নয়')}
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 text-[11px] text-ink-500">
                            {text(opt.note, opt.noteBn)}
                          </p>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {step === 2 && (
              <div className="space-y-3" data-printer-wizard-step="3">
                <p className="text-[13px] font-semibold text-ink">
                  {text('Step 3: Paper size & receipt options', 'ধাপ ৩: কাগজের মাপ ও রসিদ অপশন')}
                </p>

                <div className="grid gap-2 sm:grid-cols-3">
                  {(
                    [
                      { id: '58 mm' as const, title: '58 mm', sub: text('48mm printable roll', '৪৮মিমি প্রিন্ট এরিয়া') },
                      { id: '80 mm' as const, title: '80 mm', sub: text('72mm printable roll', '৭২মিমি প্রিন্ট এরিয়া') },
                      { id: 'A4' as const, title: 'A4', sub: text('Full invoice / statement', 'পূর্ণ ইনভয়েস / খাতা') },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => handlePaperChange(opt.id)}
                      className={`min-h-11 rounded-lg border px-3 py-2 text-left transition-colors ${
                        paper === opt.id
                          ? 'border-teal-600 bg-teal-50 text-teal-900'
                          : 'border-border bg-card text-ink hover:bg-accent'
                      }`}
                    >
                      <span className="block text-xs font-semibold">{opt.title}</span>
                      <span className="block text-[10.5px] text-ink-500">{opt.sub}</span>
                    </button>
                  ))}
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-1 text-xs font-medium text-ink-600">
                    <span>{text('Printer nickname', 'প্রিন্টারের নাম')}</span>
                    <Input
                      aria-label="Printer nickname"
                      value={nickname}
                      onChange={(e) => setNickname(e.target.value)}
                      placeholder="Counter 80mm Thermal"
                    />
                  </label>
                  <label className="space-y-1 text-xs font-medium text-ink-600">
                    <span>{text('Copies per print', 'প্রতি প্রিন্টে কপি')}</span>
                    <select
                      aria-label="Copies per print"
                      value={copies}
                      onChange={(e) => setCopies(Number(e.target.value) === 2 ? 2 : 1)}
                      className="h-10 w-full rounded-md border border-input bg-card px-3 text-sm text-ink"
                    >
                      <option value={1}>1 {text('copy', 'কপি')}</option>
                      <option value={2}>2 {text('copies', 'কপি')}</option>
                    </select>
                  </label>
                </div>

                {effectiveTransport === 'webserial' && (
                  <label className="block space-y-1 text-xs font-medium text-ink-600">
                    <span>{text('Serial baud rate', 'সিরিয়াল বড রেট')}</span>
                    <select
                      aria-label="Serial baud rate"
                      value={serialBaud}
                      onChange={(e) => setSerialBaud(Number(e.target.value) === 115200 ? 115200 : 9600)}
                      className="h-10 w-full rounded-md border border-input bg-card px-3 text-sm text-ink"
                    >
                      <option value={9600}>9600 bps ({text('most 58mm/80mm printers', 'বেশিরভাগ প্রিন্টার')})</option>
                      <option value={115200}>115200 bps ({text('high-speed thermal', 'হাই-স্পিড থার্মাল')})</option>
                    </select>
                  </label>
                )}

                <div className="space-y-2.5 rounded-lg border border-border p-3">
                  {isThermalPaper(paper) && (
                    <>
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <p className="text-xs font-medium text-ink">{text('Auto-cut paper', 'অটো-কাট পেপার')}</p>
                          <p className="text-[11px] text-ink-500">
                            {text('Cuts receipt automatically after print (if supported).', 'প্রিন্ট শেষে রসিদ স্বয়ংক্রিয়ভাবে কাটবে।')}
                          </p>
                        </div>
                        <Switch aria-label="Auto-cut paper" checked={autoCut} onCheckedChange={setAutoCut} />
                      </div>
                      <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-2.5">
                        <div>
                          <p className="text-xs font-medium text-ink">
                            {text('Cash drawer kick (cash sales only)', 'ক্যাশ ড্রয়ার খোলা (শুধুমাত্র ক্যাশ বিক্রিতে)')}
                          </p>
                          <p className="text-[11px] text-ink-500">
                            {text('Triggers RJ11 drawer only when payment includes Cash.', 'শুধুমাত্র ক্যাশ পেমেন্ট থাকলে RJ11 ড্রয়ার খুলবে।')}
                          </p>
                        </div>
                        <Switch
                          aria-label="Cash drawer kick (cash sales only)"
                          checked={cashDrawerKick}
                          onCheckedChange={setCashDrawerKick}
                        />
                      </div>
                    </>
                  )}
                  <div className={`flex items-center justify-between gap-3 ${isThermalPaper(paper) ? 'border-t border-border/60 pt-2.5' : ''}`}>
                    <div>
                      <p className="text-xs font-medium text-ink">
                        {text('Auto-print after confirmed sale', 'বিক্রি নিশ্চিত হলে স্বয়ংক্রিয় প্রিন্ট')}
                      </p>
                      <p className="text-[11px] text-ink-500">
                        {text(
                          'OFF by default. Fires at most once per confirmed sale (never drafts or previews).',
                          'ডিফল্ট বন্ধ থাকে। প্রতিটি নিশ্চিত বিক্রিতে সর্বোচ্চ একবার প্রিন্ট হয় (ড্রাফট বা প্রিভিউ নয়)।',
                        )}
                      </p>
                    </div>
                    <Switch
                      aria-label="Auto-print after confirmed sale"
                      checked={autoPrint}
                      onCheckedChange={setAutoPrint}
                    />
                  </div>
                </div>
              </div>
            )}

            {step === 3 && (
              <div className="space-y-3" data-printer-wizard-step="4">
                <p className="text-[13px] font-semibold text-ink">
                  {text('Step 4: Pair, connect & send test print', 'ধাপ ৪: পেয়ার করুন এবং টেস্ট প্রিন্ট পাঠান')}
                </p>
                <p className="rounded-lg border border-border bg-ink-50/50 p-3 text-xs text-ink-700">
                  {pairingHint}
                </p>

                <div className="flex flex-wrap items-center gap-2">
                  {effectiveTransport !== 'system' && effectiveTransport !== 'rawbt' && (
                    <Button
                      variant="outline"
                      onClick={() => void handleLiveConnect()}
                      disabled={connecting}
                      className="[@media(pointer:coarse)]:min-h-11"
                      data-printer-wizard-connect-btn=""
                    >
                      <Plug className="size-4" aria-hidden="true" />
                      {connecting
                        ? text('Connecting…', 'সংযোগ হচ্ছে…')
                        : connected
                          ? text('Connected', 'সংযুক্ত')
                          : text('Connect hardware', 'প্রিন্টার যুক্ত করুন')}
                    </Button>
                  )}
                  <Button
                    onClick={() => void sendTestPrint()}
                    disabled={testing}
                    className="[@media(pointer:coarse)]:min-h-11"
                    data-printer-wizard-test-btn=""
                  >
                    <Printer className="size-4" aria-hidden="true" />
                    {testing
                      ? text('Sending test…', 'টেস্ট পাঠানো হচ্ছে…')
                      : text(`Send bilingual test print (${paper})`, `বাংলা+ইংরেজি টেস্ট প্রিন্ট (${paper})`)}
                  </Button>
                  {testSent && (
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-success">
                      <CheckCircle2 className="size-4" aria-hidden="true" />
                      {text('Test print triggered', 'টেস্ট প্রিন্ট শুরু হয়েছে')}
                    </span>
                  )}
                </div>

                <details className="rounded-lg border border-border bg-card p-2.5 text-xs">
                  <summary className="flex cursor-pointer items-center gap-1.5 font-medium text-ink-700">
                    <HelpCircle className="size-3.5 text-ink-400" aria-hidden="true" />
                    {text('Troubleshooting hints', 'সমস্যা সমাধানের টিপস')}
                  </summary>
                  <ul className="mt-2 list-disc space-y-1 pl-4 text-[11px] text-ink-500">
                    <li>
                      {text(
                        'Blank feed? Flip the thermal paper roll — only the glossy coated side prints.',
                        'সাদা কাগজ বের হচ্ছে? থার্মাল পেপার রোল উল্টে বসান।',
                      )}
                    </li>
                    <li>
                      {text(
                        'Margins too wide? Set Margins to None and Scale to 100% in the browser print dialog.',
                        'মার্জিন বেশি হলে ব্রাউজার প্রিন্ট ডায়ালগে Margins: None এবং Scale: 100% দিন।',
                      )}
                    </li>
                    <li>
                      {text(
                        'If direct USB/Bluetooth fails or disconnects, HisabIQ automatically falls back to System Print.',
                        'সরাসরি USB/ব্লুটুথ ব্যর্থ হলে হিসাবিক স্বয়ংক্রিয়ভাবে সিস্টেম প্রিন্ট খুলবে।',
                      )}
                    </li>
                  </ul>
                </details>
              </div>
            )}

            {step === 4 && (
              <div className="space-y-3" data-printer-wizard-step="5">
                <p className="text-[13px] font-semibold text-ink">
                  {text('Step 5: Save & set default', 'ধাপ ৫: সংরক্ষণ ও ডিফল্ট নির্বাচন')}
                </p>
                <div className="rounded-lg border border-border bg-ink-50/50 p-3 text-xs space-y-1">
                  <p>
                    <strong className="text-ink">{nickname.trim() || `Counter ${paper}`}</strong>
                  </p>
                  <p className="text-ink-600">
                    {paper} · {connectionType} ({effectiveTransport}) · {copies}{' '}
                    {text(copies === 1 ? 'copy' : 'copies', 'কপি')}
                  </p>
                  <p className="text-ink-500">
                    {text('Auto-print:', 'অটো-প্রিন্ট:')}{' '}
                    {autoPrint ? text('ON', 'চালু') : text('OFF', 'বন্ধ')}
                    {isThermalPaper(paper) &&
                      ` · ${text('Cash drawer:', 'ক্যাশ ড্রয়ার:')} ${
                        cashDrawerKick ? text('Cash sales only', 'শুধু ক্যাশ বিক্রি') : text('OFF', 'বন্ধ')
                      }`}
                  </p>
                </div>

                {!savedPrinter ? (
                  <label className="flex items-center justify-between gap-3 rounded-lg border border-border p-3 text-xs">
                    <span className="font-medium text-ink">
                      {paper === 'A4'
                        ? text('Set as active A4 printer on this device', 'এই ডিভাইসের সক্রিয় A4 প্রিন্টার হিসেবে রাখুন')
                        : text('Set as active POS thermal printer on this device', 'এই ডিভাইসের সক্রিয় POS থার্মাল প্রিন্টার হিসেবে রাখুন')}
                    </span>
                    <Switch
                      aria-label="Set as active default printer"
                      checked={setAsDefault}
                      onCheckedChange={setSetAsDefault}
                    />
                  </label>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-success/30 bg-success-bg/50 p-3 text-xs text-success">
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <CheckCircle2 className="size-4" aria-hidden="true" />
                      {text('Printer saved on this device.', 'প্রিন্টার এই ডিভাইসে সংরক্ষিত হয়েছে।')}
                    </span>
                    <Link
                      to="/app/pos"
                      onClick={onClose}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-teal-600 px-3 text-xs font-medium text-white hover:bg-teal-700"
                    >
                      {text('Go to POS', 'পিওএস-এ যান')}
                      <ArrowRight className="size-3.5" aria-hidden="true" />
                    </Link>
                  </div>
                )}
              </div>
            )}
          </motion.div>
        </AnimatePresence>

        <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
          <Button variant="ghost" onClick={onClose}>
            {savedPrinter ? text('Done', 'সম্পন্ন') : text('Cancel', 'বাতিল')}
          </Button>
          {step > 0 && !savedPrinter && (
            <Button variant="outline" onClick={() => setStep(step - 1)}>
              {text('Back', 'পেছনে')}
            </Button>
          )}
          {step < WIZARD_STEPS.length - 1 ? (
            <Button onClick={() => setStep(step + 1)} data-printer-wizard-next="">
              {text('Continue', 'পরবর্তী')}
            </Button>
          ) : !savedPrinter ? (
            <Button onClick={handleSave} data-printer-wizard-save="">
              {text('Save printer', 'প্রিন্টার সংরক্ষণ করুন')}
            </Button>
          ) : null}
        </div>
      </div>
    </SettingsDialog>
  );
}
