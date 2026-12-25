/**
 * M01/M09 Printer Device Class & Browser Capability Detection.
 *
 * Pure, honest hardware capability matrix for Laptop (Windows/Mac/Linux),
 * Android (Phone & built-in POS terminals like Sunmi/PAX/iMin), and iOS.
 */

export type DeviceClass =
  | 'laptop-windows'
  | 'laptop-mac'
  | 'laptop-linux'
  | 'android-phone'
  | 'android-pos'
  | 'ios'
  | 'other';

export type ConnectionType = 'bluetooth' | 'wired' | 'system';

export type PrinterTransport =
  | 'webserial'
  | 'webbluetooth'
  | 'webusb'
  | 'rawbt'
  | 'system';

export interface BrowserCapabilities {
  readonly webUsb: boolean;
  readonly webSerial: boolean;
  readonly webBluetooth: boolean;
  readonly rawBt: boolean;
  readonly systemPrint: boolean;
}

export interface TransportOption {
  readonly transport: PrinterTransport;
  readonly label: string;
  readonly labelBn: string;
  readonly recommended: boolean;
  readonly available: boolean;
  readonly note: string;
  readonly noteBn: string;
}

export interface CapabilityMatrixResult {
  readonly deviceClass: DeviceClass;
  readonly connectionType: ConnectionType;
  readonly recommended: PrinterTransport;
  readonly options: readonly TransportOption[];
  readonly iosLimitationNote?: string;
  readonly iosLimitationNoteBn?: string;
}

export interface DeviceClassOption {
  readonly value: DeviceClass;
  readonly label: string;
  readonly labelBn: string;
}

export const DEVICE_CLASS_OPTIONS: readonly DeviceClassOption[] = Object.freeze([
  { value: 'laptop-windows', label: 'Windows Laptop / PC', labelBn: 'উইন্ডোজ ল্যাপটপ / পিসি' },
  { value: 'laptop-mac', label: 'MacBook / macOS', labelBn: 'ম্যাকবুক / ম্যাকওএস' },
  { value: 'laptop-linux', label: 'Linux Laptop / PC', labelBn: 'লিনাক্স ল্যাপটপ / পিসি' },
  { value: 'android-phone', label: 'Android Phone / Tablet', labelBn: 'অ্যান্ড্রয়েড ফোন / ট্যাবলেট' },
  { value: 'android-pos', label: 'Android POS Terminal (Sunmi / PAX / iMin)', labelBn: 'অ্যান্ড্রয়েড পিওএস মেশিন (Sunmi / PAX)' },
  { value: 'ios', label: 'iPhone / iPad (iOS)', labelBn: 'আইফোন / আইপ্যাড (iOS)' },
  { value: 'other', label: 'Other Device', labelBn: 'অন্য ডিভাইস' },
]);

/** Auto-detects device class from navigator userAgent/platform strings (safe in SSR/Node). */
export function detectDeviceClass(
  userAgent?: string,
  platform?: string,
  maxTouchPoints?: number,
): DeviceClass {
  const ua = (
    userAgent ??
    (typeof navigator !== 'undefined' ? navigator.userAgent : '')
  ).toLowerCase();
  const plat = (
    platform ??
    (typeof navigator !== 'undefined' ? navigator.platform : '')
  ).toLowerCase();
  const touchPoints =
    maxTouchPoints ??
    (typeof navigator !== 'undefined' && typeof navigator.maxTouchPoints === 'number'
      ? navigator.maxTouchPoints
      : 0);

  if (/iphone|ipad|ipod/.test(ua) || (plat === 'macintel' && touchPoints > 1)) {
    return 'ios';
  }
  if (/android/.test(ua)) {
    if (/sunmi|pax|imin|urovo|newland|ciontek|telpo|land[iy]|pos\b/.test(ua)) {
      return 'android-pos';
    }
    return 'android-phone';
  }
  if (/win/.test(ua) || /win/.test(plat)) {
    return 'laptop-windows';
  }
  if (/macintosh|mac os x/.test(ua) || /mac/.test(plat)) {
    return 'laptop-mac';
  }
  if (/linux|x11|cros/.test(ua) || /linux/.test(plat)) {
    return 'laptop-linux';
  }
  return 'other';
}

/** Auto-detects live browser printing APIs without triggering any permission prompts. */
export function detectBrowserCapabilities(
  nav?: Partial<Navigator> & Record<string, unknown>,
  win?: Partial<Window>,
  deviceClassOverride?: DeviceClass,
): BrowserCapabilities {
  const resolvedNav =
    nav ?? (typeof navigator !== 'undefined' ? (navigator as unknown as Record<string, unknown>) : {});
  const resolvedWin = win ?? (typeof window !== 'undefined' ? window : undefined);
  const deviceClass =
    deviceClassOverride ??
    detectDeviceClass(
      typeof resolvedNav.userAgent === 'string' ? resolvedNav.userAgent : undefined,
      typeof resolvedNav.platform === 'string' ? resolvedNav.platform : undefined,
      typeof resolvedNav.maxTouchPoints === 'number' ? resolvedNav.maxTouchPoints : undefined,
    );

  const isIos = deviceClass === 'ios';
  const isAndroid = deviceClass === 'android-phone' || deviceClass === 'android-pos';

  return {
    webUsb: !isIos && 'usb' in resolvedNav && Boolean(resolvedNav.usb),
    webSerial: !isIos && 'serial' in resolvedNav && Boolean(resolvedNav.serial),
    webBluetooth: !isIos && 'bluetooth' in resolvedNav && Boolean(resolvedNav.bluetooth),
    rawBt: isAndroid,
    systemPrint: resolvedWin ? typeof resolvedWin.print === 'function' : true,
  };
}

/**
 * Returns the honest, OS-accurate transport matrix for a `(deviceClass, connectionType)` pair.
 */
export function getTransportMatrix(
  deviceClass: DeviceClass,
  connectionType: ConnectionType,
  caps: BrowserCapabilities,
): CapabilityMatrixResult {
  if (deviceClass === 'ios') {
    return {
      deviceClass,
      connectionType,
      recommended: 'system',
      iosLimitationNote:
        'iPhone and iPad browsers (Safari/WebKit) block WebUSB, WebSerial, and WebBluetooth. Use AirPrint or System Print.',
      iosLimitationNoteBn:
        'আইফোন ও আইপ্যাডের ব্রাউজার (Safari/WebKit) WebUSB, WebSerial ও WebBluetooth বন্ধ রাখে। AirPrint বা System Print ব্যবহার করুন।',
      options: [
        {
          transport: 'system',
          label: 'AirPrint / System Print',
          labelBn: 'AirPrint / সিস্টেম প্রিন্ট',
          recommended: true,
          available: caps.systemPrint,
          note: 'Works with AirPrint printers and iOS Share / Save as PDF without extra drivers.',
          noteBn: 'অতিরিক্ত ড্রাইভার ছাড়াই AirPrint প্রিন্টার ও পিডিএফ সেভের সাথে কাজ করে।',
        },
      ],
    };
  }

  if (connectionType === 'system') {
    return {
      deviceClass,
      connectionType,
      recommended: 'system',
      options: [
        {
          transport: 'system',
          label: 'OS Driver / System Print',
          labelBn: 'সিস্টেম ড্রাইভার / ব্রাউজার প্রিন্ট',
          recommended: true,
          available: caps.systemPrint,
          note: 'Uses your installed OS printer driver (58mm, 80mm, or A4). Works reliably with Bangla fonts.',
          noteBn: 'কম্পিউটার বা ফোনে ইনস্টল করা প্রিন্টার ড্রাইভার দিয়ে প্রিন্ট করে। বাংলা ফন্ট স্পষ্ট আসে।',
        },
      ],
    };
  }

  const isAndroid = deviceClass === 'android-phone' || deviceClass === 'android-pos';

  if (isAndroid && connectionType === 'bluetooth') {
    const preferRawBt = deviceClass === 'android-pos' || !caps.webBluetooth;
    return {
      deviceClass,
      connectionType,
      recommended: preferRawBt ? 'rawbt' : 'webbluetooth',
      options: [
        {
          transport: 'webbluetooth',
          label: 'Bluetooth LE (WebBluetooth)',
          labelBn: 'ব্লুটুথ LE (WebBluetooth)',
          recommended: !preferRawBt,
          available: caps.webBluetooth,
          note: 'Direct browser connection for modern BLE thermal printers (Chrome on Android).',
          noteBn: 'অ্যান্ড্রয়েড Chrome থেকে সরাসরি আধুনিক BLE থার্মাল প্রিন্টারে যুক্ত হয়।',
        },
        {
          transport: 'rawbt',
          label: 'Classic Bluetooth / Sunmi Built-in (RawBT)',
          labelBn: 'ক্লাসিক ব্লুটুথ / Sunmi বিল্ট-ইন (RawBT)',
          recommended: preferRawBt,
          available: caps.rawBt,
          note: 'Best for Classic SPP Bluetooth printers and Sunmi/PAX built-in thermal printers.',
          noteBn: 'ক্লাসিক ব্লুটুথ ও Sunmi/PAX বিল্ট-ইন থার্মাল প্রিন্টারের জন্য সবচেয়ে নির্ভরযোগ্য।',
        },
        {
          transport: 'system',
          label: 'Android Print Service',
          labelBn: 'অ্যান্ড্রয়েড প্রিন্ট সার্ভিস',
          recommended: false,
          available: caps.systemPrint,
          note: 'Fallback via Android system print dialog (works with any installed print plugin).',
          noteBn: 'অ্যান্ড্রয়েড সিস্টেম প্রিন্ট ডায়ালগের মাধ্যমে যেকোনো প্রিন্ট প্লাগইনে কাজ করে।',
        },
      ],
    };
  }

  if (isAndroid && connectionType === 'wired') {
    const preferUsb = caps.webUsb;
    return {
      deviceClass,
      connectionType,
      recommended: preferUsb ? 'webusb' : 'system',
      options: [
        {
          transport: 'webusb',
          label: 'USB-OTG Direct (WebUSB)',
          labelBn: 'USB-OTG সরাসরি (WebUSB)',
          recommended: preferUsb,
          available: caps.webUsb,
          note: 'Connect a USB thermal printer to Android via an OTG adapter in Chrome.',
          noteBn: 'OTG ক্যাবলের মাধ্যমে অ্যান্ড্রয়েড Chrome থেকে সরাসরি USB থার্মাল প্রিন্টার যুক্ত করুন।',
        },
        {
          transport: 'system',
          label: 'Android System Print',
          labelBn: 'অ্যান্ড্রয়েড সিস্টেম প্রিন্ট',
          recommended: !preferUsb,
          available: caps.systemPrint,
          note: 'Use Android Print Service if USB-OTG direct access is unavailable.',
          noteBn: 'USB-OTG সরাসরি কাজ না করলে অ্যান্ড্রয়েড সিস্টেম প্রিন্ট ব্যবহার করুন।',
        },
      ],
    };
  }

  // Laptop / Desktop (Windows, macOS, Linux, Other)
  if (connectionType === 'bluetooth') {
    const preferSerial = caps.webSerial;
    return {
      deviceClass,
      connectionType,
      recommended: preferSerial ? 'webserial' : 'system',
      options: [
        {
          transport: 'webserial',
          label: 'Classic Bluetooth via Virtual COM (WebSerial)',
          labelBn: 'ক্লাসিক ব্লুটুথ ভার্চুয়াল COM (WebSerial)',
          recommended: preferSerial,
          available: caps.webSerial,
          note: 'Pair printer in OS Bluetooth settings first, then pick its Outgoing COM / serial port.',
          noteBn: 'প্রথমে OS ব্লুটুথ সেটিংসে পেয়ার করুন, তারপর COM / সিরিয়াল পোর্ট নির্বাচন করুন।',
        },
        {
          transport: 'webbluetooth',
          label: 'Bluetooth LE (WebBluetooth)',
          labelBn: 'ব্লুটুথ LE (WebBluetooth)',
          recommended: false,
          available: caps.webBluetooth,
          note: 'For newer dual-mode / BLE thermal printers in Chrome or Edge.',
          noteBn: 'নতুন BLE থার্মাল প্রিন্টারের জন্য Chrome বা Edge ব্রাউজারে কাজ করে।',
        },
        {
          transport: 'system',
          label: 'OS Bluetooth Printer Driver (System Print)',
          labelBn: 'OS ব্লুটুথ ড্রাইভার (সিস্টেম প্রিন্ট)',
          recommended: !preferSerial,
          available: caps.systemPrint,
          note: 'Most reliable for complex Bangla receipts once paired as an OS printer.',
          noteBn: 'OS প্রিন্টার হিসেবে যুক্ত থাকলে বাংলা রসিদের জন্য সবচেয়ে নির্ভরযোগ্য।',
        },
      ],
    };
  }

  // Laptop / Desktop + Wired
  return {
    deviceClass,
    connectionType,
    recommended: 'system',
    options: [
      {
        transport: 'system',
        label: 'OS Driver / System Print',
        labelBn: 'OS ড্রাইভার / সিস্টেম প্রিন্ট',
        recommended: true,
        available: caps.systemPrint,
        note: 'Recommended on desktop. Tip: launch Chrome with --kiosk-printing for 1-click silent counter printing.',
        noteBn: 'ডেস্কটপে প্রস্তাবিত। টিপস: ১-ক্লিক সাইলেন্ট প্রিন্টের জন্য Chrome --kiosk-printing ব্যবহার করুন।',
      },
      {
        transport: 'webserial',
        label: 'USB-Serial / Virtual COM (WebSerial)',
        labelBn: 'USB-সিরিয়াল / ভার্চুয়াল COM (WebSerial)',
        recommended: false,
        available: caps.webSerial,
        note: 'Direct serial port connection (9600 or 115200 baud) for USB-to-Serial printers.',
        noteBn: 'USB-সিরিয়াল প্রিন্টারের জন্য সরাসরি পোর্ট সংযোগ (9600 বা 115200 baud)।',
      },
      {
        transport: 'webusb',
        label: 'Advanced Driverless USB (WebUSB)',
        labelBn: 'অ্যাডভান্সড ড্রাইভারলেস USB (WebUSB)',
        recommended: false,
        available: caps.webUsb,
        note: 'Windows note: requires WinUSB driver (Zadig) if the vendor spooler driver locks the USB interface.',
        noteBn: 'উইন্ডোজ নোট: ভেন্ডর ড্রাইভার USB লক করে রাখলে WinUSB ড্রাইভার প্রয়োজন হতে পারে।',
      },
    ],
  };
}
