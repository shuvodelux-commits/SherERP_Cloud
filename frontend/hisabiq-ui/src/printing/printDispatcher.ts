/**
 * M01/M09 Unified Print Dispatcher (Direct ESC/POS Transports + Automatic System Print Fallback).
 *
 * Orchestrates:
 * - Copies (`1 | 2`)
 * - Direct ESC/POS send via WebUSB / WebSerial / WebBluetooth / RawBT
 * - Strict cash-only cash drawer kick guard (`shouldKickCashDrawer`)
 * - Live wizard Connect + 48mm/72mm Bangla ruler Test Print
 * - 1-tap Reconnect in POS Printer Status Pill
 * - Automatic fallback to PR 1 in-page System Print (`printReceipt`) on ANY transport
 *   error, disconnect, or missing browser gesture, with a clear bilingual toast.
 */
import type { ReceiptPreviewProps } from '../components/brand/ReceiptPreview';
import type { UiLanguage } from '../i18n/uiCopy';
import {
  registerDirectPrintTransportHook,
  setPrinterStatus,
  type DevicePrinterProfile,
  type PrinterPaper,
} from './devicePrinters.ts';
import {
  encodeEscPosRasterJob,
  shouldKickCashDrawer,
  type MonoBitmap,
} from './escpos.ts';
import {
  rasterizeReceiptToMono,
  rasterizeTestRulerReceipt,
} from './receiptRaster.ts';
import {
  formatWebUsbError,
  pairWebUsbPrinter,
  reconnectWebUsbPrinter,
  sendWebUsbBytes,
  type WebUsbDeviceLike,
  type WebUsbLike,
} from './transports/webusb.ts';
import {
  pairWebSerialPort,
  reconnectWebSerialPort,
  sendWebSerialBytes,
  type WebSerialLike,
  type WebSerialPortLike,
} from './transports/webserial.ts';
import {
  pairWebBluetoothPrinter,
  sendWebBluetoothBytes,
  type BleDeviceLike,
  type WebBluetoothLike,
} from './transports/webbluetooth.ts';
import { sendRawBtBytes } from './transports/rawbt.ts';

type ActiveHandle =
  | { readonly kind: 'webusb'; readonly device: WebUsbDeviceLike }
  | { readonly kind: 'webserial'; readonly port: WebSerialPortLike }
  | { readonly kind: 'webbluetooth'; readonly device: BleDeviceLike };

const activeHandles = new Map<string, ActiveHandle>();

export function clearActiveTransportHandlesForTests(): void {
  activeHandles.clear();
}

export function setActiveTransportHandleForTests(printerId: string, handle: ActiveHandle): void {
  activeHandles.set(printerId, handle);
}

export interface TransportRuntimeDeps {
  readonly usb?: WebUsbLike | null;
  readonly serial?: WebSerialLike | null;
  readonly bluetooth?: WebBluetoothLike | null;
  readonly navigateRawBt?: (url: string) => void;
  readonly rasterize?: (props: ReceiptPreviewProps, paper: '58 mm' | '80 mm') => Promise<MonoBitmap>;
  readonly systemPrintFallback?: (props: ReceiptPreviewProps, paper: PrinterPaper) => Promise<boolean> | boolean;
  readonly notifyError?: (message: string) => void;
}

export interface ConnectHardwareResult {
  readonly ok: boolean;
  readonly vendorId?: number;
  readonly productId?: number;
  readonly error?: { readonly en: string; readonly bn: string };
}

function defaultNotifyError(message: string): void {
  if (typeof window === 'undefined') return;
  void import('sonner')
    .then(({ toast }) => toast.error(message))
    .catch(() => undefined);
}

async function defaultSystemPrintFallback(
  props: ReceiptPreviewProps,
  paper: PrinterPaper,
): Promise<boolean> {
  const { printReceipt } = await import('../components/brand/printReceipt');
  return printReceipt(props, undefined, { paperOverride: paper });
}

/**
 * Live user-gesture hardware connection for WebUSB, WebSerial, or WebBluetooth.
 * Attaches GATT disconnect listeners on BLE so the POS pill updates to "Tap to reconnect".
 */
export async function connectPrinterHardware(
  printer: Pick<DevicePrinterProfile, 'id' | 'transport' | 'vendorId' | 'productId'>,
  deps: TransportRuntimeDeps = {},
): Promise<ConnectHardwareResult> {
  try {
    if (printer.transport === 'webusb') {
      const device = await pairWebUsbPrinter(deps.usb);
      activeHandles.set(printer.id, { kind: 'webusb', device });
      setPrinterStatus(printer.id, 'ready');
      return { ok: true, vendorId: device.vendorId, productId: device.productId };
    }
    if (printer.transport === 'webserial') {
      const port = await pairWebSerialPort(deps.serial);
      activeHandles.set(printer.id, { kind: 'webserial', port });
      setPrinterStatus(printer.id, 'ready');
      const info = port.getInfo?.();
      return { ok: true, vendorId: info?.usbVendorId, productId: info?.usbProductId };
    }
    if (printer.transport === 'webbluetooth') {
      const device = await pairWebBluetoothPrinter(deps.bluetooth, () => {
        activeHandles.delete(printer.id);
        setPrinterStatus(printer.id, 'reconnect');
      });
      activeHandles.set(printer.id, { kind: 'webbluetooth', device });
      setPrinterStatus(printer.id, 'ready');
      return { ok: true };
    }
    if (printer.transport === 'rawbt') {
      setPrinterStatus(printer.id, 'ready');
      return { ok: true };
    }
    setPrinterStatus(printer.id, 'system');
    return { ok: true };
  } catch (err) {
    setPrinterStatus(printer.id, 'reconnect');
    const formatted =
      printer.transport === 'webusb'
        ? formatWebUsbError(err)
        : {
            en: err instanceof Error ? err.message : 'Could not connect to printer.',
            bn: 'প্রিন্টারের সাথে সংযোগ করা যায়নি। আবার চেষ্টা করুন।',
          };
    return { ok: false, error: formatted };
  }
}

/**
 * Silent reconnect (WebUSB `getDevices()` / WebSerial `getPorts()`), falling back
 * to user-gesture pairing when `allowPrompt` is true (e.g., 1-tap Reconnect in POS pill).
 */
export async function reconnectPrinterHardware(
  printer: Pick<DevicePrinterProfile, 'id' | 'transport' | 'vendorId' | 'productId'>,
  options: { readonly allowPrompt?: boolean } = {},
  deps: TransportRuntimeDeps = {},
): Promise<ConnectHardwareResult> {
  try {
    if (printer.transport === 'webusb') {
      const device = await reconnectWebUsbPrinter(printer.vendorId, printer.productId, deps.usb);
      if (device) {
        activeHandles.set(printer.id, { kind: 'webusb', device });
        setPrinterStatus(printer.id, 'ready');
        return { ok: true, vendorId: device.vendorId, productId: device.productId };
      }
      if (options.allowPrompt) return connectPrinterHardware(printer, deps);
      return {
        ok: false,
        error: {
          en: 'USB printer not paired yet. Tap Reconnect to pair.',
          bn: 'USB প্রিন্টার এখনো পেয়ার করা হয়নি। পুনঃসংযোগে ট্যাপ করুন।',
        },
      };
    }
    if (printer.transport === 'webserial') {
      const port = await reconnectWebSerialPort(printer.vendorId, printer.productId, deps.serial);
      if (port) {
        activeHandles.set(printer.id, { kind: 'webserial', port });
        setPrinterStatus(printer.id, 'ready');
        return { ok: true };
      }
      if (options.allowPrompt) return connectPrinterHardware(printer, deps);
      return {
        ok: false,
        error: {
          en: 'Serial port not connected. Tap Reconnect to select COM port.',
          bn: 'সিরিয়াল পোর্ট যুক্ত নেই। COM পোর্ট বাছতে পুনঃসংযোগে ট্যাপ করুন।',
        },
      };
    }
    if (printer.transport === 'webbluetooth') {
      const existing = activeHandles.get(printer.id);
      if (existing?.kind === 'webbluetooth' && existing.device.gatt) {
        if (!existing.device.gatt.connected) {
          await existing.device.gatt.connect();
        }
        setPrinterStatus(printer.id, 'ready');
        return { ok: true };
      }
      if (options.allowPrompt) return connectPrinterHardware(printer, deps);
      return {
        ok: false,
        error: {
          en: 'Bluetooth printer disconnected. Tap Reconnect in POS.',
          bn: 'ব্লুটুথ প্রিন্টার বিচ্ছিন্ন হয়েছে। POS থেকে পুনঃসংযোগ করুন।',
        },
      };
    }
    if (printer.transport === 'rawbt') {
      setPrinterStatus(printer.id, 'ready');
      return { ok: true };
    }
    setPrinterStatus(printer.id, 'system');
    return { ok: true };
  } catch (err) {
    setPrinterStatus(printer.id, 'reconnect');
    const formatted =
      printer.transport === 'webusb'
        ? formatWebUsbError(err)
        : {
            en: err instanceof Error ? err.message : 'Reconnect failed.',
            bn: 'পুনঃসংযোগ ব্যর্থ হয়েছে।',
          };
    return { ok: false, error: formatted };
  }
}

/** Sends raw ESC/POS bytes to the configured transport for `printer`. */
export async function sendBytesToPrinter(
  printer: DevicePrinterProfile,
  bytes: Uint8Array,
  deps: TransportRuntimeDeps = {},
): Promise<void> {
  if (printer.transport === 'rawbt') {
    const ok = sendRawBtBytes(bytes, deps.navigateRawBt);
    if (!ok) throw new Error('RawBT intent could not be launched.');
    return;
  }

  let handle = activeHandles.get(printer.id);
  if (!handle) {
    const reconnected = await reconnectPrinterHardware(printer, { allowPrompt: false }, deps);
    if (!reconnected.ok) {
      throw new Error(reconnected.error?.en ?? 'Printer not connected.');
    }
    handle = activeHandles.get(printer.id);
  }

  if (!handle) {
    throw new Error('No active hardware handle for printer.');
  }

  if (handle.kind === 'webusb') {
    await sendWebUsbBytes(handle.device, bytes);
    return;
  }
  if (handle.kind === 'webserial') {
    await sendWebSerialBytes(handle.port, bytes, printer.serialBaud);
    return;
  }
  if (handle.kind === 'webbluetooth') {
    await sendWebBluetoothBytes(handle.device, bytes);
  }
}

export interface DispatchReceiptParams {
  readonly printer: DevicePrinterProfile | null;
  readonly receipt: ReceiptPreviewProps;
  readonly paper: PrinterPaper;
  readonly language?: UiLanguage;
  readonly isReprint?: boolean;
  readonly isTestPrint?: boolean;
  readonly explicitDrawerTest?: boolean;
  readonly offline?: boolean;
}

export interface DispatchReceiptResult {
  readonly ok: boolean;
  readonly mode: 'direct' | 'system' | 'fallback-system';
  readonly fallbackUsed: boolean;
  readonly copiesSent: number;
  readonly drawerKicked: boolean;
  readonly error?: string;
}

/**
 * Main receipt print orchestrator.
 * - Routes direct thermal printers (`58 mm` / `80 mm`, `transport !== 'system'`) through
 *   1-bit Canvas rasterization -> ESC/POS encoding -> hardware transport.
 * - Enforces cash-only drawer kick guard (`shouldKickCashDrawer`).
 * - On ANY error/disconnect, notifies via bilingual toast and automatically falls back
 *   to PR 1 in-page System Print so a sale is never left unprinted.
 */
export async function dispatchReceiptPrint(
  params: DispatchReceiptParams,
  deps: TransportRuntimeDeps = {},
): Promise<DispatchReceiptResult> {
  const { printer, receipt, paper } = params;
  const fallbackFn = deps.systemPrintFallback ?? defaultSystemPrintFallback;
  const notify = deps.notifyError ?? defaultNotifyError;
  const copies = printer?.copies === 2 ? 2 : 1;

  if (!printer || printer.transport === 'system' || paper === 'A4') {
    const ok = await fallbackFn(receipt, paper);
    return { ok, mode: 'system', fallbackUsed: false, copiesSent: ok ? 1 : 0, drawerKicked: false };
  }

  const pRec = receipt as unknown as {
    payments?: ReadonlyArray<{ method?: string; amount?: number }>;
    method?: string;
    paid?: number;
  };
  const kickDrawer = shouldKickCashDrawer({
    openDrawerOnCash: Boolean(printer.openDrawerOnCash ?? printer.cashDrawerKick),
    payments: pRec.payments,
    method: pRec.method,
    paid: pRec.paid,
    isTestPrint: params.isTestPrint,
    explicitDrawerTest: params.explicitDrawerTest,
    isReprint: params.isReprint,
  });

  try {
    const rasterizeFn =
      deps.rasterize ??
      ((r: ReceiptPreviewProps, p: '58 mm' | '80 mm') =>
        rasterizeReceiptToMono(r, { paper: p, offline: params.offline }));
    const bitmap = await rasterizeFn(receipt, paper);

    let copiesSent = 0;
    for (let copy = 1; copy <= copies; copy++) {
      const bytes = encodeEscPosRasterJob(bitmap, {
        feedLines: 4,
        cut: printer.autoCut,
        kickCashDrawer: copy === 1 && kickDrawer,
      });
      await sendBytesToPrinter(printer, bytes, deps);
      copiesSent += 1;
    }

    setPrinterStatus(printer.id, 'ready');
    return {
      ok: true,
      mode: 'direct',
      fallbackUsed: false,
      copiesSent,
      drawerKicked: kickDrawer,
    };
  } catch (err) {
    setPrinterStatus(printer.id, 'reconnect');
    const formatted =
      printer.transport === 'webusb'
        ? formatWebUsbError(err)
        : {
            en: `${printer.nickname} could not print directly (${err instanceof Error ? err.message : 'disconnected'}). Switched to System Print.`,
            bn: `${printer.nickname}-এ সরাসরি প্রিন্ট করা যায়নি। সিস্টেম প্রিন্ট খোলা হচ্ছে।`,
          };
    notify(params.language === 'Bangla' ? formatted.bn : `${formatted.en} · ${formatted.bn}`);

    const fallbackOk = await fallbackFn(receipt, paper);
    return {
      ok: fallbackOk,
      mode: 'fallback-system',
      fallbackUsed: true,
      copiesSent: fallbackOk ? 1 : 0,
      drawerKicked: false,
      error: formatted.en,
    };
  }
}

/**
 * Sends a 48mm (384px) or 72mm (576px) bilingual Bangla ruler test receipt directly
 * to the printer (or falls back to System Print on error). Never kicks cash drawer
 * unless `explicitDrawerTest === true`.
 */
export async function dispatchDirectTestPrint(
  printer: DevicePrinterProfile,
  options: {
    readonly shopName?: string;
    readonly shopNameBn?: string;
    readonly language?: UiLanguage;
    readonly explicitDrawerTest?: boolean;
  } = {},
  deps: TransportRuntimeDeps = {},
): Promise<DispatchReceiptResult> {
  const testPaper: PrinterPaper = printer.paper;
  const fallbackReceipt = {
    invoice: 'TEST-RULER',
    customer: 'Bangla + EN Alignment Check',
    lines: [
      {
        name: testPaper === '58 mm' ? '|<--- 48mm (384 dots) --->|' : '|<--- 72mm (576 dots) --->|',
        qty: '1 Pcs',
        price: 100,
        total: 100,
      },
      {
        name: 'হিসাবিক থার্মাল প্রিন্ট টেস্ট (যুক্তবর্ণ: ক্ষ, ষ্ণ, হ্ম, ত্র)',
        qty: '1 Pcs',
        price: 0,
        total: 0,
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
    language: options.language ?? 'English + Bangla',
    branding: {
      name: options.shopName || 'HisabIQ Thermal Test',
      nameBn: options.shopNameBn || 'হিসাবিক থার্মাল টেস্ট',
      address: testPaper === '58 mm' ? '48mm printable' : testPaper === '80 mm' ? '72mm printable' : 'A4',
      phone: '',
      logo: '',
      showLogo: false,
      footer: 'ধন্যবাদ · Alignment OK',
    },
  } as ReceiptPreviewProps;

  return dispatchReceiptPrint(
    {
      printer,
      receipt: fallbackReceipt,
      paper: testPaper,
      language: options.language,
      isTestPrint: true,
      explicitDrawerTest: options.explicitDrawerTest === true,
    },
    {
      ...deps,
      rasterize:
        deps.rasterize ??
        ((_r, p) =>
          rasterizeTestRulerReceipt(p, {
            shopName: options.shopName,
            shopNameBn: options.shopNameBn,
            language: options.language,
          })),
    },
  );
}

// Register global hook for PR 2 callers (Pos.tsx, etc.) automatically on import
registerDirectPrintTransportHook(async (printer, rawPayload) => {
  const payload = (rawPayload ?? {}) as {
    sale?: ReceiptPreviewProps;
    paper?: PrinterPaper;
    language?: UiLanguage;
    testPrint?: boolean;
    isReprint?: boolean;
  };
  if (payload.testPrint) {
    const res = await dispatchDirectTestPrint(printer, { language: payload.language });
    return res.ok;
  }
  if (!payload.sale) return false;
  const res = await dispatchReceiptPrint({
    printer,
    receipt: payload.sale,
    paper: payload.paper ?? printer.paper,
    language: payload.language,
    isReprint: payload.isReprint,
  });
  return res.ok;
});
