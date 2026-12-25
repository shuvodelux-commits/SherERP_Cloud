/**
 * M01/M09 Web Bluetooth (BLE) Direct Thermal Printer Transport.
 *
 * Supports known BLE thermal printer service UUIDs with fallback to `acceptAllDevices`
 * + `optionalServices`, writes in 180-byte chunks via `writeValueWithoutResponse`,
 * and attaches a clean `gattserverdisconnected` listener to update POS pill status.
 */

export const BLE_PRINTER_SERVICE_UUIDS = [
  '000018f0-0000-1000-8000-00805f9b34fb',
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455',
] as const;

export const BLE_CHUNK_BYTES = 180;

export interface BleCharacteristicLike {
  readonly properties?: { readonly writeWithoutResponse?: boolean; readonly write?: boolean };
  writeValueWithoutResponse?(value: BufferSource): Promise<void>;
  writeValue?(value: BufferSource): Promise<void>;
}

export interface BleServiceLike {
  getCharacteristics(): Promise<readonly BleCharacteristicLike[]>;
}

export interface BleGattServerLike {
  readonly connected: boolean;
  connect(): Promise<BleGattServerLike>;
  getPrimaryService(uuid: string): Promise<BleServiceLike>;
}

export interface BleDeviceLike {
  readonly id?: string;
  readonly name?: string;
  readonly gatt?: BleGattServerLike;
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
}

export interface WebBluetoothLike {
  requestDevice(options: {
    readonly filters?: ReadonlyArray<{ readonly services: readonly string[] }>;
    readonly acceptAllDevices?: boolean;
    readonly optionalServices?: readonly string[];
  }): Promise<BleDeviceLike>;
}

function getBluetooth(bt?: WebBluetoothLike | null): WebBluetoothLike {
  const resolved =
    bt ??
    (typeof navigator !== 'undefined'
      ? ((navigator as unknown as { bluetooth?: WebBluetoothLike }).bluetooth ?? null)
      : null);
  if (!resolved) {
    throw new Error('Web Bluetooth is not available in this browser.');
  }
  return resolved;
}

/**
 * Pairs a BLE thermal printer using known service UUIDs, falling back to
 * `acceptAllDevices` with `optionalServices` if the user cancels or no filter matches.
 */
export async function pairWebBluetoothPrinter(
  bluetooth?: WebBluetoothLike | null,
  onDisconnect?: () => void,
): Promise<BleDeviceLike> {
  const api = getBluetooth(bluetooth);
  let device: BleDeviceLike;
  try {
    device = await api.requestDevice({
      filters: BLE_PRINTER_SERVICE_UUIDS.map((uuid) => ({ services: [uuid] })),
      optionalServices: [...BLE_PRINTER_SERVICE_UUIDS],
    });
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    if (name === 'NotFoundError') {
      device = await api.requestDevice({
        acceptAllDevices: true,
        optionalServices: [...BLE_PRINTER_SERVICE_UUIDS],
      });
    } else {
      throw err;
    }
  }

  if (onDisconnect && typeof device.addEventListener === 'function') {
    device.addEventListener('gattserverdisconnected', onDisconnect);
  }
  return device;
}

async function resolveWritableCharacteristic(device: BleDeviceLike): Promise<BleCharacteristicLike> {
  if (!device.gatt) {
    throw new Error('BLE device does not expose a GATT server.');
  }
  const server = device.gatt.connected ? device.gatt : await device.gatt.connect();
  for (const uuid of BLE_PRINTER_SERVICE_UUIDS) {
    try {
      const service = await server.getPrimaryService(uuid);
      const chars = await service.getCharacteristics();
      const writable = chars.find(
        (c) => c.properties?.writeWithoutResponse || c.properties?.write || typeof c.writeValueWithoutResponse === 'function' || typeof c.writeValue === 'function',
      );
      if (writable) return writable;
    } catch {
      // Try next known BLE printer service UUID
    }
  }
  throw new Error('No writable BLE thermal printer characteristic found.');
}

/** Sends raw ESC/POS bytes in 180-byte chunks via write-without-response. */
export async function sendWebBluetoothBytes(
  device: BleDeviceLike,
  bytes: Uint8Array,
  chunkSize = BLE_CHUNK_BYTES,
): Promise<void> {
  const characteristic = await resolveWritableCharacteristic(device);
  const step = Math.max(20, Math.floor(chunkSize));
  for (let offset = 0; offset < bytes.length; offset += step) {
    const slice = bytes.subarray(offset, Math.min(bytes.length, offset + step));
    if (typeof characteristic.writeValueWithoutResponse === 'function') {
      await characteristic.writeValueWithoutResponse(slice);
    } else if (typeof characteristic.writeValue === 'function') {
      await characteristic.writeValue(slice);
    } else {
      throw new Error('BLE characteristic does not support write operations.');
    }
  }
}
