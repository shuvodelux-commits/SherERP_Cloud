/**
 * M01/M09 Per-Device Multi-Printer Registry (`localStorage` ONLY).
 *
 * Stores strictly non-PII hardware metadata under `hisabiq:device-printers:v1`
 * so counter printer configurations survive staff logout/login and multi-shop
 * switches, while shop branding/logo always hydrates live from the signed-in shop.
 */
import { useSyncExternalStore } from 'react';
import type { ConnectionType, DeviceClass, PrinterTransport } from './capabilities.ts';
import { resolveDefaultPrintPaper, type PrintablePaper } from './printDocument.ts';

export const DEVICE_PRINTERS_STORAGE_KEY = 'hisabiq:device-printers:v1';

export type PrinterPaper = PrintablePaper;
export type PrinterStatus = 'ready' | 'reconnect' | 'system';

export interface DevicePrinterProfile {
  readonly id: string;
  readonly nickname: string;
  readonly deviceClass: DeviceClass;
  readonly connectionType: ConnectionType;
  readonly transport: PrinterTransport;
  readonly paper: PrinterPaper;
  readonly copies: 1 | 2;
  readonly autoCut: boolean;
  /** Cash drawer kick is strictly limited to cash sales. */
  readonly cashDrawerKick: boolean;
  /** Auto-print after confirmed sale (OFF by default). */
  readonly autoPrint: boolean;
  readonly serialBaud: 9600 | 115200;
  readonly status: PrinterStatus;
  readonly vendorId?: number;
  readonly productId?: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DevicePrintersState {
  readonly version: 1;
  readonly printers: readonly DevicePrinterProfile[];
  readonly activeThermalPrinterId: string | null;
  readonly activeA4PrinterId: string | null;
}

export interface DevicePrinterInput {
  readonly id?: string;
  readonly nickname: string;
  readonly deviceClass: DeviceClass;
  readonly connectionType: ConnectionType;
  readonly transport: PrinterTransport;
  readonly paper: PrinterPaper;
  readonly copies?: 1 | 2;
  readonly autoCut?: boolean;
  readonly cashDrawerKick?: boolean;
  readonly autoPrint?: boolean;
  readonly serialBaud?: 9600 | 115200;
  readonly status?: PrinterStatus;
  readonly vendorId?: number;
  readonly productId?: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

/** Optional direct-transport hook registered by PR 3 (ESC/POS) without modifying PR 2. */
export type DirectPrintTransportHook = (
  printer: DevicePrinterProfile,
  payload: unknown,
) => Promise<boolean>;

let directTransportHook: DirectPrintTransportHook | null = null;

export function registerDirectPrintTransportHook(hook: DirectPrintTransportHook | null): void {
  directTransportHook = hook;
}

export function getDirectPrintTransportHook(): DirectPrintTransportHook | null {
  return directTransportHook;
}

const VALID_DEVICE_CLASSES = new Set<DeviceClass>([
  'laptop-windows',
  'laptop-mac',
  'laptop-linux',
  'android-phone',
  'android-pos',
  'ios',
  'other',
]);
const VALID_CONNECTIONS = new Set<ConnectionType>(['bluetooth', 'wired', 'system']);
const VALID_TRANSPORTS = new Set<PrinterTransport>([
  'webserial',
  'webbluetooth',
  'webusb',
  'rawbt',
  'system',
]);
const VALID_PAPERS = new Set<PrinterPaper>(['58 mm', '80 mm', 'A4']);
const VALID_STATUSES = new Set<PrinterStatus>(['ready', 'reconnect', 'system']);

export function emptyDevicePrintersState(): DevicePrintersState {
  return {
    version: 1,
    printers: [],
    activeThermalPrinterId: null,
    activeA4PrinterId: null,
  };
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function sanitizePrinter(raw: unknown): DevicePrinterProfile | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' && r.id.trim() ? r.id.trim() : '';
  const nickname = typeof r.nickname === 'string' && r.nickname.trim() ? r.nickname.trim().slice(0, 60) : '';
  if (!id || !nickname) return null;

  const deviceClass = VALID_DEVICE_CLASSES.has(r.deviceClass as DeviceClass)
    ? (r.deviceClass as DeviceClass)
    : 'other';
  const connectionType = VALID_CONNECTIONS.has(r.connectionType as ConnectionType)
    ? (r.connectionType as ConnectionType)
    : 'system';
  const transport = VALID_TRANSPORTS.has(r.transport as PrinterTransport)
    ? (r.transport as PrinterTransport)
    : 'system';
  const paper = VALID_PAPERS.has(r.paper as PrinterPaper) ? (r.paper as PrinterPaper) : '80 mm';
  const copies: 1 | 2 = r.copies === 2 ? 2 : 1;
  const serialBaud: 9600 | 115200 = r.serialBaud === 115200 ? 115200 : 9600;
  const status: PrinterStatus = VALID_STATUSES.has(r.status as PrinterStatus)
    ? (r.status as PrinterStatus)
    : transport === 'system'
      ? 'system'
      : 'reconnect';

  const now = new Date().toISOString();
  const profile: DevicePrinterProfile = {
    id,
    nickname,
    deviceClass,
    connectionType,
    transport,
    paper,
    copies,
    autoCut: Boolean(r.autoCut),
    cashDrawerKick: Boolean(r.cashDrawerKick),
    autoPrint: Boolean(r.autoPrint),
    serialBaud,
    status,
    ...(typeof r.vendorId === 'number' && Number.isInteger(r.vendorId) && r.vendorId >= 0
      ? { vendorId: r.vendorId }
      : {}),
    ...(typeof r.productId === 'number' && Number.isInteger(r.productId) && r.productId >= 0
      ? { productId: r.productId }
      : {}),
    createdAt: typeof r.createdAt === 'string' && r.createdAt ? r.createdAt : now,
    updatedAt: typeof r.updatedAt === 'string' && r.updatedAt ? r.updatedAt : now,
  };
  return profile;
}

export function isThermalPaper(paper: PrinterPaper): boolean {
  return paper === '58 mm' || paper === '80 mm';
}

function normalizeState(raw: unknown): DevicePrintersState {
  if (!raw || typeof raw !== 'object') return emptyDevicePrintersState();
  const obj = raw as Record<string, unknown>;
  if (obj.version !== 1 || !Array.isArray(obj.printers)) {
    return emptyDevicePrintersState();
  }
  const seen = new Set<string>();
  const printers: DevicePrinterProfile[] = [];
  for (const item of obj.printers) {
    const clean = sanitizePrinter(item);
    if (clean && !seen.has(clean.id)) {
      seen.add(clean.id);
      printers.push(clean);
    }
  }
  const thermalIds = new Set(printers.filter((p) => isThermalPaper(p.paper)).map((p) => p.id));
  const a4Ids = new Set(printers.filter((p) => p.paper === 'A4').map((p) => p.id));

  const activeThermalPrinterId =
    typeof obj.activeThermalPrinterId === 'string' && thermalIds.has(obj.activeThermalPrinterId)
      ? obj.activeThermalPrinterId
      : (printers.find((p) => isThermalPaper(p.paper))?.id ?? null);

  const activeA4PrinterId =
    typeof obj.activeA4PrinterId === 'string' && a4Ids.has(obj.activeA4PrinterId)
      ? obj.activeA4PrinterId
      : (printers.find((p) => p.paper === 'A4')?.id ?? null);

  return {
    version: 1,
    printers,
    activeThermalPrinterId,
    activeA4PrinterId,
  };
}

const listeners = new Set<() => void>();
let cachedSnapshot: DevicePrintersState | null = null;
let cachedRaw: string | null | undefined = undefined;

function emitChange(): void {
  cachedSnapshot = null;
  cachedRaw = undefined;
  listeners.forEach((listener) => listener());
}

export function subscribeDevicePrinters(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === DEVICE_PRINTERS_STORAGE_KEY || event.key === null) {
      emitChange();
    }
  };
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', onStorage);
  }
  return () => {
    listeners.delete(listener);
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('storage', onStorage);
    }
  };
}

export function readDevicePrinters(storage?: StorageLike | null): DevicePrintersState {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return emptyDevicePrintersState();
  try {
    const raw = store.getItem(DEVICE_PRINTERS_STORAGE_KEY);
    if (storage === undefined && cachedSnapshot && raw === cachedRaw) {
      return cachedSnapshot;
    }
    if (!raw) {
      const empty = emptyDevicePrintersState();
      if (storage === undefined) {
        cachedRaw = raw;
        cachedSnapshot = empty;
      }
      return empty;
    }
    const parsed: unknown = JSON.parse(raw);
    const normalized = normalizeState(parsed);
    if (storage === undefined) {
      cachedRaw = raw;
      cachedSnapshot = normalized;
    }
    return normalized;
  } catch {
    return emptyDevicePrintersState();
  }
}

export function writeDevicePrinters(
  state: DevicePrintersState,
  storage?: StorageLike | null,
): DevicePrintersState {
  const normalized = normalizeState(state);
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (store) {
    try {
      store.setItem(DEVICE_PRINTERS_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // Ignore quota or private-mode errors safely.
    }
  }
  if (storage === undefined) {
    emitChange();
  }
  return normalized;
}

function makePrinterId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `prt_${Date.now().toString(36)}_${rand}`;
}

export function upsertDevicePrinter(
  input: DevicePrinterInput,
  options: { readonly setAsDefault?: boolean } = {},
  storage?: StorageLike | null,
): { readonly state: DevicePrintersState; readonly printer: DevicePrinterProfile } {
  const current = readDevicePrinters(storage);
  const now = new Date().toISOString();
  const existing = input.id ? current.printers.find((p) => p.id === input.id) : undefined;
  const id = existing?.id ?? input.id ?? makePrinterId();

  const candidate = sanitizePrinter({
    id,
    nickname: input.nickname,
    deviceClass: input.deviceClass,
    connectionType: input.connectionType,
    transport: input.transport,
    paper: input.paper,
    copies: input.copies ?? existing?.copies ?? 1,
    autoCut: input.autoCut ?? existing?.autoCut ?? isThermalPaper(input.paper),
    cashDrawerKick: input.cashDrawerKick ?? existing?.cashDrawerKick ?? false,
    autoPrint: input.autoPrint ?? existing?.autoPrint ?? false,
    serialBaud: input.serialBaud ?? existing?.serialBaud ?? 9600,
    status:
      input.status ??
      existing?.status ??
      (input.transport === 'system' ? 'system' : 'ready'),
    vendorId: input.vendorId ?? existing?.vendorId,
    productId: input.productId ?? existing?.productId,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  });

  if (!candidate) {
    throw new Error('Invalid printer profile: nickname is required.');
  }

  const printers = existing
    ? current.printers.map((p) => (p.id === id ? candidate : p))
    : [...current.printers, candidate];

  let activeThermalPrinterId = current.activeThermalPrinterId;
  let activeA4PrinterId = current.activeA4PrinterId;

  if (isThermalPaper(candidate.paper)) {
    if (options.setAsDefault || !activeThermalPrinterId) {
      activeThermalPrinterId = candidate.id;
    }
    if (activeA4PrinterId === candidate.id) {
      activeA4PrinterId = null;
    }
  } else {
    if (options.setAsDefault || !activeA4PrinterId) {
      activeA4PrinterId = candidate.id;
    }
    if (activeThermalPrinterId === candidate.id) {
      activeThermalPrinterId = null;
    }
  }

  const next = writeDevicePrinters(
    {
      version: 1,
      printers,
      activeThermalPrinterId,
      activeA4PrinterId,
    },
    storage,
  );
  return { state: next, printer: candidate };
}

export function removeDevicePrinter(
  id: string,
  storage?: StorageLike | null,
): DevicePrintersState {
  const current = readDevicePrinters(storage);
  const printers = current.printers.filter((p) => p.id !== id);
  return writeDevicePrinters(
    {
      version: 1,
      printers,
      activeThermalPrinterId:
        current.activeThermalPrinterId === id ? null : current.activeThermalPrinterId,
      activeA4PrinterId:
        current.activeA4PrinterId === id ? null : current.activeA4PrinterId,
    },
    storage,
  );
}

export function setActivePrinter(
  id: string,
  storage?: StorageLike | null,
): DevicePrintersState {
  const current = readDevicePrinters(storage);
  const target = current.printers.find((p) => p.id === id);
  if (!target) return current;
  return writeDevicePrinters(
    {
      ...current,
      activeThermalPrinterId: isThermalPaper(target.paper)
        ? target.id
        : current.activeThermalPrinterId,
      activeA4PrinterId: target.paper === 'A4' ? target.id : current.activeA4PrinterId,
    },
    storage,
  );
}

export function setPrinterStatus(
  id: string,
  status: PrinterStatus,
  storage?: StorageLike | null,
): DevicePrintersState {
  const current = readDevicePrinters(storage);
  const printers = current.printers.map((p) =>
    p.id === id ? { ...p, status, updatedAt: new Date().toISOString() } : p,
  );
  return writeDevicePrinters({ ...current, printers }, storage);
}

/**
 * Smart router: routes `A4` to the active A4 printer (or first A4 printer / null -> System)
 * and `58 mm` / `80 mm` to the active thermal printer (falling back to any matching thermal printer).
 */
export function resolvePrinterForPaper(
  paper: PrinterPaper,
  state?: DevicePrintersState,
): DevicePrinterProfile | null {
  const snapshot = state ?? readDevicePrinters();
  if (paper === 'A4') {
    if (snapshot.activeA4PrinterId) {
      const active = snapshot.printers.find((p) => p.id === snapshot.activeA4PrinterId);
      if (active) return active;
    }
    return snapshot.printers.find((p) => p.paper === 'A4') ?? null;
  }

  if (snapshot.activeThermalPrinterId) {
    const active = snapshot.printers.find((p) => p.id === snapshot.activeThermalPrinterId);
    if (active) return active;
  }
  return (
    snapshot.printers.find((p) => p.paper === paper) ??
    snapshot.printers.find((p) => isThermalPaper(p.paper)) ??
    null
  );
}

/**
 * Resolves the POS primary print paper size: prefers the device's active thermal
 * printer paper when configured, otherwise falls back to the shop's invoice paper setting.
 */
export function resolvePosDefaultPaper(
  shopPaper?: string,
  state?: DevicePrintersState,
): PrinterPaper {
  const snapshot = state ?? readDevicePrinters();
  if (snapshot.activeThermalPrinterId) {
    const activeThermal = snapshot.printers.find(
      (p) => p.id === snapshot.activeThermalPrinterId,
    );
    if (activeThermal && isThermalPaper(activeThermal.paper)) {
      return activeThermal.paper;
    }
  }
  return resolveDefaultPrintPaper(shopPaper);
}

// ---------------------------------------------------------------------------
// Once-per-operationId / invoiceId auto-print guard
// ---------------------------------------------------------------------------

const MAX_GUARD_KEYS = 500;
const autoPrintedKeys = new Set<string>();

export interface AutoPrintClaimParams {
  readonly operationId?: string;
  readonly invoiceId?: string;
  readonly isDraft?: boolean;
  readonly isPreview?: boolean;
  readonly printer: DevicePrinterProfile | null;
}

/**
 * Atomically claims a one-time auto-print token for a confirmed sale (both online
 * server-confirmed and M12 offline-committed). Never fires for drafts or previews.
 */
export function claimSaleAutoPrint(params: AutoPrintClaimParams): boolean {
  if (params.isDraft || params.isPreview) return false;
  if (!params.printer || !params.printer.autoPrint) return false;

  const key = (params.operationId?.trim() || params.invoiceId?.trim() || '');
  if (!key) return false;
  if (autoPrintedKeys.has(key)) return false;

  if (autoPrintedKeys.size >= MAX_GUARD_KEYS) {
    const oldest = autoPrintedKeys.values().next().value;
    if (oldest) autoPrintedKeys.delete(oldest);
  }
  autoPrintedKeys.add(key);
  return true;
}

export function hasSaleAutoPrinted(key: string): boolean {
  return autoPrintedKeys.has(key.trim());
}

export function resetAutoPrintGuardForTests(): void {
  autoPrintedKeys.clear();
}

/** React subscription hook for `hisabiq:device-printers:v1`. */
export function useDevicePrinters() {
  const state = useSyncExternalStore(
    subscribeDevicePrinters,
    () => readDevicePrinters(),
    emptyDevicePrintersState,
  );

  const activeThermalPrinter = state.activeThermalPrinterId
    ? (state.printers.find((p) => p.id === state.activeThermalPrinterId) ?? null)
    : null;
  const activeA4Printer = state.activeA4PrinterId
    ? (state.printers.find((p) => p.id === state.activeA4PrinterId) ?? null)
    : null;

  return {
    state,
    printers: state.printers,
    activeThermalPrinter,
    activeA4Printer,
    upsertPrinter: (input: DevicePrinterInput, options?: { readonly setAsDefault?: boolean }) =>
      upsertDevicePrinter(input, options),
    removePrinter: (id: string) => removeDevicePrinter(id),
    setActive: (id: string) => setActivePrinter(id),
    setStatus: (id: string, status: PrinterStatus) => setPrinterStatus(id, status),
    resolveForPaper: (paper: PrinterPaper) => resolvePrinterForPaper(paper, state),
  };
}
