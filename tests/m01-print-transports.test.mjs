import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'react') {
      return {
        shortCircuit: true,
        url: 'data:text/javascript,export function useSyncExternalStore(_sub,getSnap){return getSnap();}',
      };
    }
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      !/\.[a-z0-9]+$/i.test(specifier) &&
      context.parentURL?.startsWith('file:')
    ) {
      const base = resolve(dirname(fileURLToPath(context.parentURL)), specifier);
      for (const ext of ['.ts', '.tsx', '.js', '.mjs']) {
        if (existsSync(base + ext)) {
          return nextResolve(pathToFileURL(base + ext).href, context);
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const { shouldKickCashDrawer, ESC_CASH_DRAWER_KICK } = await import(
  '../frontend/hisabiq-ui/src/printing/escpos.ts'
);
const {
  WEBUSB_PRINTER_CLASS_CODE,
  WEBUSB_CHUNK_BYTES,
  pairWebUsbPrinter,
  reconnectWebUsbPrinter,
  sendWebUsbBytes,
  formatWebUsbError,
} = await import('../frontend/hisabiq-ui/src/printing/transports/webusb.ts');
const {
  reconnectWebSerialPort,
  sendWebSerialBytes,
} = await import('../frontend/hisabiq-ui/src/printing/transports/webserial.ts');
const {
  BLE_PRINTER_SERVICE_UUIDS,
  BLE_CHUNK_BYTES,
  pairWebBluetoothPrinter,
  sendWebBluetoothBytes,
} = await import('../frontend/hisabiq-ui/src/printing/transports/webbluetooth.ts');
const {
  buildRawBtIntentUrl,
  sendRawBtBytes,
} = await import('../frontend/hisabiq-ui/src/printing/transports/rawbt.ts');
const {
  clearActiveTransportHandlesForTests,
  setActiveTransportHandleForTests,
  dispatchReceiptPrint,
} = await import('../frontend/hisabiq-ui/src/printing/printDispatcher.ts');

test('WebUSB transport pairs classCode 7, transfers in 4KB chunks, and reports friendly Windows Access denied guidance', async () => {
  const transferred = [];
  let opened = false;
  let claimed = -1;
  let released = -1;
  const mockDevice = {
    vendorId: 0x0483,
    productId: 0x5743,
    get opened() { return opened; },
    configuration: {
      configurationValue: 1,
      interfaces: [{
        interfaceNumber: 0,
        alternates: [{
          interfaceClass: 7,
          endpoints: [{ endpointNumber: 2, direction: 'out', type: 'bulk' }],
        }],
      }],
    },
    async open() { opened = true; },
    async close() { opened = false; },
    async selectConfiguration() {},
    async claimInterface(n) { claimed = n; },
    async releaseInterface(n) { released = n; },
    async transferOut(ep, data) {
      assert.equal(ep, 2);
      transferred.push(data.byteLength);
      return { status: 'ok' };
    },
  };

  let requestedFilters = null;
  const mockUsb = {
    async requestDevice(opts) {
      requestedFilters = opts.filters;
      return mockDevice;
    },
    async getDevices() {
      return [mockDevice];
    },
  };

  const paired = await pairWebUsbPrinter(mockUsb);
  assert.deepEqual(requestedFilters, [{ classCode: WEBUSB_PRINTER_CLASS_CODE }]);
  assert.equal(paired.vendorId, 0x0483);

  const reconnected = await reconnectWebUsbPrinter(0x0483, 0x5743, mockUsb);
  assert.equal(reconnected, mockDevice);

  // Send 9000 bytes -> 4096 + 4096 + 808
  await sendWebUsbBytes(mockDevice, new Uint8Array(9000));
  assert.equal(claimed, 0);
  assert.equal(released, 0);
  assert.deepEqual(transferred, [WEBUSB_CHUNK_BYTES, WEBUSB_CHUNK_BYTES, 808]);

  // Windows driver lock error formatting
  const winErr = formatWebUsbError(new DOMException('Access denied.', 'SecurityError'));
  assert.match(winErr.en, /Windows printer driver/i);
  assert.match(winErr.en, /System Print/i);
  assert.match(winErr.bn, /সিস্টেম প্রিন্ট/);
});

test('WebSerial transport reconnects via getPorts() and writes at configured 9600/115200 baud', async () => {
  const written = [];
  let openedBaud = 0;
  let lockReleased = false;
  const mockPort = {
    writable: null,
    getInfo: () => ({ usbVendorId: 0x1a86, usbProductId: 0x7523 }),
    async open({ baudRate }) {
      openedBaud = baudRate;
      this.writable = {
        getWriter: () => ({
          async write(chunk) { written.push(chunk.byteLength); },
          releaseLock() { lockReleased = true; },
        }),
      };
    },
  };
  const mockSerial = {
    async requestPort() { return mockPort; },
    async getPorts() { return [mockPort]; },
  };

  const reconnected = await reconnectWebSerialPort(0x1a86, 0x7523, mockSerial);
  assert.equal(reconnected, mockPort);

  await sendWebSerialBytes(mockPort, new Uint8Array(2500), 115200);
  assert.equal(openedBaud, 115200);
  assert.equal(lockReleased, true);
  assert.deepEqual(written, [1024, 1024, 452]);
});

test('WebBluetooth transport chunks at 180 bytes and triggers disconnect callback for POS pill status', async () => {
  const chunks = [];
  let disconnectHandler = null;
  let disconnectedFired = false;

  const mockDevice = {
    id: 'ble-1',
    name: 'MTP-II 58mm',
    addEventListener(evt, fn) {
      if (evt === 'gattserverdisconnected') disconnectHandler = fn;
    },
    gatt: {
      connected: true,
      async connect() { return this; },
      async getPrimaryService(uuid) {
        if (uuid !== BLE_PRINTER_SERVICE_UUIDS[0]) throw new Error('Not found');
        return {
          async getCharacteristics() {
            return [{
              properties: { writeWithoutResponse: true },
              async writeValueWithoutResponse(buf) { chunks.push(buf.byteLength); },
            }];
          },
        };
      },
    },
  };

  const mockBt = {
    async requestDevice() { return mockDevice; },
  };

  const paired = await pairWebBluetoothPrinter(mockBt, () => {
    disconnectedFired = true;
  });
  assert.equal(paired, mockDevice);

  await sendWebBluetoothBytes(mockDevice, new Uint8Array(400));
  assert.deepEqual(chunks, [BLE_CHUNK_BYTES, BLE_CHUNK_BYTES, 40]);

  assert.equal(typeof disconnectHandler, 'function');
  disconnectHandler();
  assert.equal(disconnectedFired, true);
});

test('RawBT transport builds exact Android intent:base64 URL', () => {
  const sample = Uint8Array.from([0x1b, 0x40, 0x0a]);
  const url = buildRawBtIntentUrl(sample);
  assert.equal(
    url,
    'intent:base64,G0AK#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end',
  );
  let navigated = '';
  const ok = sendRawBtBytes(sample, (u) => { navigated = u; });
  assert.equal(ok, true);
  assert.equal(navigated, url);
});

test('Cash-only drawer kick guard enforces strict safety rules (cash leg > 0 only; never due/bank/MFS/reprint/test)', () => {
  // Cash sale with openDrawerOnCash=true -> TRUE
  assert.equal(
    shouldKickCashDrawer({
      openDrawerOnCash: true,
      payments: [{ method: 'Cash', amount: 500 }],
    }),
    true,
  );
  // Split sale with bKash + Cash -> TRUE
  assert.equal(
    shouldKickCashDrawer({
      openDrawerOnCash: true,
      payments: [{ method: 'bKash', amount: 300 }, { method: 'Cash', amount: 200 }],
    }),
    true,
  );
  // Pure due sale (paid = 0) -> FALSE
  assert.equal(
    shouldKickCashDrawer({
      openDrawerOnCash: true,
      method: 'Cash',
      paid: 0,
    }),
    false,
  );
  // Bank / MFS only -> FALSE
  assert.equal(
    shouldKickCashDrawer({
      openDrawerOnCash: true,
      payments: [{ method: 'bKash', amount: 1200 }, { method: 'Bank', amount: 500 }],
    }),
    false,
  );
  // Reprint of a cash sale -> FALSE
  assert.equal(
    shouldKickCashDrawer({
      openDrawerOnCash: true,
      payments: [{ method: 'Cash', amount: 500 }],
      isReprint: true,
    }),
    false,
  );
  // Normal test print without explicit drawer tap -> FALSE
  assert.equal(
    shouldKickCashDrawer({
      openDrawerOnCash: true,
      payments: [{ method: 'Cash', amount: 100 }],
      isTestPrint: true,
      explicitDrawerTest: false,
    }),
    false,
  );
  // Explicit drawer test tap -> TRUE
  assert.equal(
    shouldKickCashDrawer({
      openDrawerOnCash: true,
      isTestPrint: true,
      explicitDrawerTest: true,
    }),
    true,
  );
  // Disabled on printer -> FALSE
  assert.equal(
    shouldKickCashDrawer({
      openDrawerOnCash: false,
      payments: [{ method: 'Cash', amount: 500 }],
    }),
    false,
  );
});

test('printDispatcher sends copies (1|2), kicks drawer only on copy 1 of cash sales, and automatically falls back to System Print on error', async () => {
  clearActiveTransportHandlesForTests();
  const dummyBitmap = { width: 8, height: 2, widthBytes: 1, data: Uint8Array.from([0xaa, 0x55]) };
  const printer = {
    id: 'prt-test-1',
    nickname: 'Counter 80mm USB',
    deviceClass: 'laptop-windows',
    connectionType: 'wired',
    transport: 'webusb',
    paper: '80 mm',
    copies: 2,
    autoCut: true,
    cashDrawerKick: true,
    openDrawerOnCash: true,
    autoPrint: false,
    serialBaud: 9600,
    status: 'ready',
    createdAt: '2026-12-25T00:00:00Z',
    updatedAt: '2026-12-25T00:00:00Z',
  };

  // 1. Direct send with 2 copies on a cash sale -> copy 1 has drawer kick, copy 2 does NOT
  const sentPayloads = [];
  setActiveTransportHandleForTests(printer.id, {
    kind: 'webusb',
    device: {
      vendorId: 1,
      productId: 2,
      opened: true,
      configuration: {
        configurationValue: 1,
        interfaces: [{
          interfaceNumber: 0,
          alternates: [{ interfaceClass: 7, endpoints: [{ endpointNumber: 1, direction: 'out', type: 'bulk' }] }],
        }],
      },
      async open() {},
      async close() {},
      async selectConfiguration() {},
      async claimInterface() {},
      async transferOut(_ep, data) {
        sentPayloads.push(new Uint8Array(data));
        return { status: 'ok' };
      },
    },
  });

  const directRes = await dispatchReceiptPrint(
    {
      printer,
      paper: '80 mm',
      receipt: {
        invoice: 'INV-1',
        lines: [],
        subtotal: 500,
        discount: 0,
        rounding: 0,
        total: 500,
        paid: 500,
        due: 0,
        method: 'Cash',
        payments: [{ method: 'Cash', amount: 500 }],
        change: 0,
      },
    },
    {
      rasterize: async () => dummyBitmap,
      systemPrintFallback: () => false,
      notifyError: () => {},
    },
  );

  assert.equal(directRes.ok, true);
  assert.equal(directRes.mode, 'direct');
  assert.equal(directRes.copiesSent, 2);
  assert.equal(directRes.drawerKicked, true);
  assert.equal(sentPayloads.length, 2);
  // Copy 1 ends with ESC_CASH_DRAWER_KICK; copy 2 does NOT
  assert.deepEqual([...sentPayloads[0].slice(-5)], [...ESC_CASH_DRAWER_KICK]);
  assert.notDeepEqual([...sentPayloads[1].slice(-5)], [...ESC_CASH_DRAWER_KICK]);

  // 2. Transport error (Windows Access denied) -> clear bilingual toast + automatic fallback to System Print
  let toastMessage = '';
  let fallbackPaper = '';
  setActiveTransportHandleForTests(printer.id, {
    kind: 'webusb',
    device: {
      vendorId: 1,
      productId: 2,
      opened: true,
      configuration: {
        configurationValue: 1,
        interfaces: [{
          interfaceNumber: 0,
          alternates: [{ interfaceClass: 7, endpoints: [{ endpointNumber: 1, direction: 'out', type: 'bulk' }] }],
        }],
      },
      async open() {},
      async close() {},
      async selectConfiguration() {},
      async claimInterface() { throw new DOMException('Access denied.', 'SecurityError'); },
      async transferOut() { return { status: 'ok' }; },
    },
  });

  const fallbackRes = await dispatchReceiptPrint(
    {
      printer,
      paper: '80 mm',
      receipt: {
        invoice: 'INV-2',
        lines: [],
        subtotal: 500,
        discount: 0,
        rounding: 0,
        total: 500,
        paid: 500,
        due: 0,
        method: 'Cash',
        payments: [{ method: 'Cash', amount: 500 }],
        change: 0,
      },
    },
    {
      rasterize: async () => dummyBitmap,
      systemPrintFallback: (_r, p) => {
        fallbackPaper = p;
        return true;
      },
      notifyError: (msg) => { toastMessage = msg; },
    },
  );

  assert.equal(fallbackRes.ok, true);
  assert.equal(fallbackRes.mode, 'fallback-system');
  assert.equal(fallbackRes.fallbackUsed, true);
  assert.equal(fallbackPaper, '80 mm');
  assert.match(toastMessage, /Access denied/i);
  assert.match(toastMessage, /সিস্টেম প্রিন্ট/);
});
