/**
 * M01/M09 Web Serial Direct Thermal Printer Transport.
 *
 * Covers both Laptop USB-Serial adapters and Laptop Classic Bluetooth virtual COM ports
 * with configurable 9600 / 115200 baud and silent `getPorts()` reconnect.
 */

export interface WebSerialWriterLike {
  write(chunk: Uint8Array): Promise<void>;
  releaseLock(): void;
}

export interface WebSerialPortLike {
  readonly readable?: unknown;
  readonly writable: { getWriter(): WebSerialWriterLike } | null;
  getInfo?(): { readonly usbVendorId?: number; readonly usbProductId?: number };
  open(options: { readonly baudRate: number }): Promise<void>;
  close?(): Promise<void>;
}

export interface WebSerialLike {
  requestPort(): Promise<WebSerialPortLike>;
  getPorts(): Promise<readonly WebSerialPortLike[]>;
}

function getSerial(serial?: WebSerialLike | null): WebSerialLike {
  const resolved =
    serial ??
    (typeof navigator !== 'undefined'
      ? ((navigator as unknown as { serial?: WebSerialLike }).serial ?? null)
      : null);
  if (!resolved) {
    throw new Error('Web Serial is not available in this browser.');
  }
  return resolved;
}

/** Prompts the user (requires browser gesture) to pick a USB-Serial or BT COM port. */
export async function pairWebSerialPort(serial?: WebSerialLike | null): Promise<WebSerialPortLike> {
  const api = getSerial(serial);
  return api.requestPort();
}

/** Silently reconnects to a previously granted serial port via `getPorts()`. */
export async function reconnectWebSerialPort(
  vendorId?: number,
  productId?: number,
  serial?: WebSerialLike | null,
): Promise<WebSerialPortLike | null> {
  const api = getSerial(serial);
  const ports = await api.getPorts();
  if (ports.length === 0) return null;
  if (typeof vendorId === 'number' && typeof productId === 'number') {
    const exact = ports.find((p) => {
      const info = p.getInfo?.();
      return info?.usbVendorId === vendorId && info?.usbProductId === productId;
    });
    if (exact) return exact;
  }
  return ports[0] ?? null;
}

/** Sends raw ESC/POS bytes over Web Serial at 9600 or 115200 baud. */
export async function sendWebSerialBytes(
  port: WebSerialPortLike,
  bytes: Uint8Array,
  baudRate: 9600 | 115200 = 9600,
  chunkSize = 1024,
): Promise<void> {
  if (!port.writable) {
    await port.open({ baudRate });
  }
  if (!port.writable) {
    throw new Error('Serial port is not writable after open.');
  }
  const writer = port.writable.getWriter();
  const step = Math.max(64, Math.floor(chunkSize));
  try {
    for (let offset = 0; offset < bytes.length; offset += step) {
      await writer.write(bytes.subarray(offset, Math.min(bytes.length, offset + step)));
    }
  } finally {
    writer.releaseLock();
  }
}
