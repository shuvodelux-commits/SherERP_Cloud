/**
 * M01/M09 WebUSB Direct Thermal Printer Transport.
 *
 * Uses `navigator.usb.requestDevice({ filters: [{ classCode: 7 }] })` for pairing,
 * `getDevices()` for silent reconnect, and transfers ESC/POS bytes in 4KB bulk OUT chunks.
 */

export const WEBUSB_PRINTER_CLASS_CODE = 7;
export const WEBUSB_CHUNK_BYTES = 4096;

export interface WebUsbEndpointLike {
  readonly endpointNumber: number;
  readonly direction: 'in' | 'out';
  readonly type: 'bulk' | 'interrupt' | 'isochronous';
}

export interface WebUsbAlternateLike {
  readonly interfaceClass: number;
  readonly endpoints: readonly WebUsbEndpointLike[];
}

export interface WebUsbInterfaceLike {
  readonly interfaceNumber: number;
  readonly alternates: readonly WebUsbAlternateLike[];
}

export interface WebUsbConfigurationLike {
  readonly configurationValue: number;
  readonly interfaces: readonly WebUsbInterfaceLike[];
}

export interface WebUsbDeviceLike {
  readonly vendorId: number;
  readonly productId: number;
  readonly productName?: string;
  readonly opened: boolean;
  readonly configuration: WebUsbConfigurationLike | null;
  readonly configurations?: readonly WebUsbConfigurationLike[];
  open(): Promise<void>;
  close(): Promise<void>;
  selectConfiguration(configurationValue: number): Promise<void>;
  claimInterface(interfaceNumber: number): Promise<void>;
  releaseInterface?(interfaceNumber: number): Promise<void>;
  transferOut(endpointNumber: number, data: BufferSource): Promise<{ readonly status?: string }>;
}

export interface WebUsbLike {
  requestDevice(options: { readonly filters: ReadonlyArray<{ readonly classCode: number }> }): Promise<WebUsbDeviceLike>;
  getDevices(): Promise<readonly WebUsbDeviceLike[]>;
}

export function isWindowsDriverLockError(err: unknown): boolean {
  const msg = err instanceof Error ? `${err.name} ${err.message}` : String(err ?? '');
  return /access denied|securityerror|claiminterface|unable to claim/i.test(msg);
}

export function formatWebUsbError(err: unknown): { readonly en: string; readonly bn: string } {
  if (isWindowsDriverLockError(err)) {
    return {
      en: 'Windows printer driver is locking this USB port (Access denied). Switch to OS Driver / System Print or install a WinUSB driver.',
      bn: 'উইন্ডোজ প্রিন্টার ড্রাইভার এই USB পোর্টটি লক করে রেখেছে (Access denied)। OS ড্রাইভার / সিস্টেম প্রিন্ট ব্যবহার করুন।',
    };
  }
  const detail = err instanceof Error ? err.message : 'USB transfer failed';
  return {
    en: `USB printer error: ${detail}. Falling back to System Print.`,
    bn: `USB প্রিন্টার সমস্যা: ${detail}। সিস্টেম প্রিন্টে যাওয়া হচ্ছে।`,
  };
}

function getUsb(usb?: WebUsbLike | null): WebUsbLike {
  const resolved =
    usb ??
    (typeof navigator !== 'undefined'
      ? ((navigator as unknown as { usb?: WebUsbLike }).usb ?? null)
      : null);
  if (!resolved) {
    throw new Error('WebUSB is not available in this browser.');
  }
  return resolved;
}

/** Prompts the user (requires browser gesture) to pair a USB printer (classCode 7). */
export async function pairWebUsbPrinter(usb?: WebUsbLike | null): Promise<WebUsbDeviceLike> {
  const api = getUsb(usb);
  return api.requestDevice({ filters: [{ classCode: WEBUSB_PRINTER_CLASS_CODE }] });
}

/** Silently reconnects to a previously authorized USB printer via `getDevices()`. */
export async function reconnectWebUsbPrinter(
  vendorId?: number,
  productId?: number,
  usb?: WebUsbLike | null,
): Promise<WebUsbDeviceLike | null> {
  const api = getUsb(usb);
  const devices = await api.getDevices();
  if (devices.length === 0) return null;
  if (typeof vendorId === 'number' && typeof productId === 'number') {
    const exact = devices.find((d) => d.vendorId === vendorId && d.productId === productId);
    if (exact) return exact;
  }
  return devices[0] ?? null;
}

function findPrinterOutEndpoint(device: WebUsbDeviceLike): { interfaceNumber: number; endpointNumber: number } {
  const config = device.configuration ?? device.configurations?.[0] ?? null;
  if (!config) {
    throw new Error('USB printer has no active configuration.');
  }
  for (const iface of config.interfaces) {
    for (const alt of iface.alternates) {
      const bulkOut = alt.endpoints.find((ep) => ep.direction === 'out' && ep.type === 'bulk');
      if (bulkOut) {
        return { interfaceNumber: iface.interfaceNumber, endpointNumber: bulkOut.endpointNumber };
      }
    }
  }
  throw new Error('No bulk OUT endpoint found on USB printer.');
}

/** Sends raw ESC/POS bytes to a WebUSB printer in 4KB bulk OUT chunks. */
export async function sendWebUsbBytes(
  device: WebUsbDeviceLike,
  bytes: Uint8Array,
  chunkSize = WEBUSB_CHUNK_BYTES,
): Promise<void> {
  const step = Math.max(64, Math.floor(chunkSize));
  if (!device.opened) {
    await device.open();
  }
  if (!device.configuration) {
    await device.selectConfiguration(1);
  }
  const { interfaceNumber, endpointNumber } = findPrinterOutEndpoint(device);
  await device.claimInterface(interfaceNumber);
  try {
    for (let offset = 0; offset < bytes.length; offset += step) {
      const slice = bytes.subarray(offset, Math.min(bytes.length, offset + step));
      await device.transferOut(endpointNumber, slice);
    }
  } finally {
    if (typeof device.releaseInterface === 'function') {
      await device.releaseInterface(interfaceNumber).catch(() => undefined);
    }
  }
}
