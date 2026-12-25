import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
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

const {
  detectDeviceClass,
  detectBrowserCapabilities,
  getTransportMatrix,
} = await import('../frontend/hisabiq-ui/src/printing/capabilities.ts');

const {
  DEVICE_PRINTERS_STORAGE_KEY,
  readDevicePrinters,
  upsertDevicePrinter,
  removeDevicePrinter,
  setActivePrinter,
  setPrinterStatus,
  resolvePrinterForPaper,
  resolvePosDefaultPaper,
  claimSaleAutoPrint,
  hasSaleAutoPrinted,
  resetAutoPrintGuardForTests,
} = await import('../frontend/hisabiq-ui/src/printing/devicePrinters.ts');

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    dump: () => Object.fromEntries(map.entries()),
  };
}

test('capabilities.ts detects device classes and returns honest transport matrix across Laptop, Android, and iOS', () => {
  assert.equal(detectDeviceClass('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'laptop-windows');
  assert.equal(detectDeviceClass('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), 'laptop-mac');
  assert.equal(detectDeviceClass('Mozilla/5.0 (X11; Linux x86_64)'), 'laptop-linux');
  assert.equal(detectDeviceClass('Mozilla/5.0 (Linux; Android 14; Pixel 8)'), 'android-phone');
  assert.equal(detectDeviceClass('Mozilla/5.0 (Linux; Android 11; SUNMI V2 Pro)'), 'android-pos');
  assert.equal(detectDeviceClass('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X)'), 'ios');

  // iOS blocks WebUSB, WebSerial, WebBluetooth and offers AirPrint / System Print ONLY
  const iosCaps = detectBrowserCapabilities({ usb: {}, serial: {}, bluetooth: {} }, { print: () => {} }, 'ios');
  assert.equal(iosCaps.webUsb, false);
  assert.equal(iosCaps.webSerial, false);
  assert.equal(iosCaps.webBluetooth, false);
  assert.equal(iosCaps.rawBt, false);
  assert.equal(iosCaps.systemPrint, true);

  const iosMatrix = getTransportMatrix('ios', 'bluetooth', iosCaps);
  assert.equal(iosMatrix.recommended, 'system');
  assert.deepEqual(iosMatrix.options.map((o) => o.transport), ['system']);
  assert.match(iosMatrix.iosLimitationNote ?? '', /WebUSB.*WebSerial.*WebBluetooth/i);

  // Laptop + Bluetooth -> webserial, webbluetooth, system
  const desktopCaps = detectBrowserCapabilities({ usb: {}, serial: {}, bluetooth: {} }, { print: () => {} }, 'laptop-windows');
  const winBt = getTransportMatrix('laptop-windows', 'bluetooth', desktopCaps);
  assert.equal(winBt.recommended, 'webserial');
  assert.deepEqual(winBt.options.map((o) => o.transport), ['webserial', 'webbluetooth', 'system']);

  // Laptop + Wired -> system (with --kiosk-printing tip), webserial, webusb (with WinUSB note)
  const winWired = getTransportMatrix('laptop-windows', 'wired', desktopCaps);
  assert.equal(winWired.recommended, 'system');
  assert.deepEqual(winWired.options.map((o) => o.transport), ['system', 'webserial', 'webusb']);
  assert.match(winWired.options[0].note, /--kiosk-printing/);
  assert.match(winWired.options[2].note, /WinUSB/i);

  // Android + Bluetooth -> webbluetooth, rawbt, system (Sunmi POS prefers rawbt)
  const androidCaps = detectBrowserCapabilities({ usb: {}, bluetooth: {} }, { print: () => {} }, 'android-pos');
  const sunmiBt = getTransportMatrix('android-pos', 'bluetooth', androidCaps);
  assert.equal(sunmiBt.recommended, 'rawbt');
  assert.deepEqual(sunmiBt.options.map((o) => o.transport), ['webbluetooth', 'rawbt', 'system']);

  // Android + Wired -> webusb (OTG), system
  const androidWired = getTransportMatrix('android-phone', 'wired', androidCaps);
  assert.equal(androidWired.recommended, 'webusb');
  assert.deepEqual(androidWired.options.map((o) => o.transport), ['webusb', 'system']);
});

test('devicePrinters.ts CRUD, corrupted storage recovery, zero-PII multi-shop persistence, and smart thermal vs A4 routing', () => {
  const storage = createMemoryStorage();

  // Corrupted storage recovers cleanly to empty v1 state
  storage.setItem(DEVICE_PRINTERS_STORAGE_KEY, '{not-valid-json');
  assert.deepEqual(readDevicePrinters(storage), {
    version: 1,
    printers: [],
    activeThermalPrinterId: null,
    activeA4PrinterId: null,
  });

  // Add 80mm thermal printer -> auto-selected as activeThermalPrinterId
  const { printer: p80 } = upsertDevicePrinter(
    {
      nickname: 'Counter 80mm',
      deviceClass: 'laptop-windows',
      connectionType: 'wired',
      transport: 'system',
      paper: '80 mm',
      copies: 1,
      autoCut: true,
      cashDrawerKick: true,
      autoPrint: false,
    },
    { setAsDefault: true },
    storage,
  );

  // Add 58mm thermal printer (not default) and A4 office printer
  const { printer: p58 } = upsertDevicePrinter(
    {
      nickname: 'Mobile 58mm BT',
      deviceClass: 'android-phone',
      connectionType: 'bluetooth',
      transport: 'rawbt',
      paper: '58 mm',
      autoPrint: true,
    },
    { setAsDefault: false },
    storage,
  );

  const { printer: pA4 } = upsertDevicePrinter(
    {
      nickname: 'Backoffice HP A4',
      deviceClass: 'laptop-windows',
      connectionType: 'system',
      transport: 'system',
      paper: 'A4',
    },
    { setAsDefault: true },
    storage,
  );

  let state = readDevicePrinters(storage);
  assert.equal(state.printers.length, 3);
  assert.equal(state.activeThermalPrinterId, p80.id);
  assert.equal(state.activeA4PrinterId, pA4.id);

  // Smart routing: A4 -> active A4 printer; 80mm/58mm -> active thermal printer
  assert.equal(resolvePrinterForPaper('A4', state)?.id, pA4.id);
  assert.equal(resolvePrinterForPaper('80 mm', state)?.id, p80.id);
  assert.equal(resolvePrinterForPaper('58 mm', state)?.id, p80.id);
  assert.equal(resolvePosDefaultPaper('A4', state), '80 mm');

  // Switch active thermal to 58mm & update status
  state = setActivePrinter(p58.id, storage);
  assert.equal(state.activeThermalPrinterId, p58.id);
  assert.equal(state.activeA4PrinterId, pA4.id);
  assert.equal(resolvePosDefaultPaper('A4', state), '58 mm');

  state = setPrinterStatus(p58.id, 'reconnect', storage);
  assert.equal(state.printers.find((p) => p.id === p58.id)?.status, 'reconnect');

  // Verify zero PII / tenant keys stored under hisabiq:device-printers:v1 (survives logout/shop switch)
  const rawStored = storage.getItem(DEVICE_PRINTERS_STORAGE_KEY);
  assert.ok(rawStored);
  assert.doesNotMatch(rawStored, /"(shopId|tenantId|userId|email|phone|token|password)"/i);

  // Simulate staff logout (clearing auth keys) and multi-shop switch: device printers survive intact
  storage.setItem('shererp_session', 'cleared');
  storage.removeItem('shererp_session');
  assert.equal(readDevicePrinters(storage).printers.length, 3);

  // Remove active thermal printer -> falls back cleanly to remaining thermal printer
  state = removeDevicePrinter(p58.id, storage);
  assert.equal(state.printers.length, 2);
  assert.equal(state.activeThermalPrinterId, p80.id);
});

test('devicePrinters.ts once-per-operationId/invoiceId auto-print guard handles online, M12 offline, drafts, and previews', () => {
  resetAutoPrintGuardForTests();
  const autoPrinter = {
    id: 'p-auto',
    nickname: 'Auto 80mm',
    deviceClass: 'laptop-windows',
    connectionType: 'wired',
    transport: 'system',
    paper: '80 mm',
    copies: 1,
    autoCut: true,
    cashDrawerKick: false,
    autoPrint: true,
    serialBaud: 9600,
    status: 'system',
    createdAt: '2026-12-25T00:00:00Z',
    updatedAt: '2026-12-25T00:00:00Z',
  };
  const manualPrinter = { ...autoPrinter, id: 'p-manual', autoPrint: false };

  // Never fires when autoPrint is OFF
  assert.equal(
    claimSaleAutoPrint({ invoiceId: 'INV-100', isDraft: false, isPreview: false, printer: manualPrinter }),
    false,
  );

  // Never fires for drafts or previews
  assert.equal(
    claimSaleAutoPrint({ invoiceId: 'DRF-1', isDraft: true, isPreview: false, printer: autoPrinter }),
    false,
  );
  assert.equal(
    claimSaleAutoPrint({ invoiceId: 'PRV-1', isDraft: false, isPreview: true, printer: autoPrinter }),
    false,
  );

  // Fires exactly once for online server-confirmed sale
  assert.equal(
    claimSaleAutoPrint({ invoiceId: 'INV-2026-001', isDraft: false, isPreview: false, printer: autoPrinter }),
    true,
  );
  assert.equal(hasSaleAutoPrinted('INV-2026-001'), true);
  assert.equal(
    claimSaleAutoPrint({ invoiceId: 'INV-2026-001', isDraft: false, isPreview: false, printer: autoPrinter }),
    false,
  );

  // Fires exactly once for M12 offline-committed sale keyed by operationId
  assert.equal(
    claimSaleAutoPrint({
      operationId: 'op-offline-999',
      invoiceId: 'INV-LOCAL-999',
      isDraft: false,
      isPreview: false,
      printer: autoPrinter,
    }),
    true,
  );
  assert.equal(
    claimSaleAutoPrint({
      operationId: 'op-offline-999',
      invoiceId: 'INV-LOCAL-999',
      isDraft: false,
      isPreview: false,
      printer: autoPrinter,
    }),
    false,
  );
});

test('UI wiring contracts for Settings -> Printers & devices, 5-step Wizard, and POS Printer Status Pill', () => {
  const sectionsSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/magic/settingsSections.ts', import.meta.url),
    'utf8',
  );
  const settingsPageSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/TenantSettingsPage.tsx', import.meta.url),
    'utf8',
  );
  const wizardSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/printers/PrinterWizardDialog.tsx', import.meta.url),
    'utf8',
  );
  const pillSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/components/pos/PosPrinterPill.tsx', import.meta.url),
    'utf8',
  );
  const posSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/pages/Pos.tsx', import.meta.url),
    'utf8',
  );

  assert.match(sectionsSrc, /id:\s*'printers'[\s\S]*group:\s*'Workspace'[\s\S]*scope:\s*'everyone'/);
  assert.match(settingsPageSrc, /PrintersSettingsPage/);
  assert.match(settingsPageSrc, /activeId === 'printers'/);
  assert.match(wizardSrc, /useReducedMotion/);
  assert.match(wizardSrc, /cash sales only/i);
  assert.match(wizardSrc, /editingPrinter\?\.autoPrint \?\? false/);
  assert.match(pillSrc, /if \(printers\.length === 0\) return null/);
  assert.match(pillSrc, /\/app\/settings\/printers/);
  assert.match(posSrc, /PosPrinterPill/);
  assert.match(posSrc, /useDevicePrinters/);
  assert.match(posSrc, /claimSaleAutoPrint/);
});
