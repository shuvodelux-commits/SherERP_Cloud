import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, ChevronDown, Printer, RefreshCw, Settings2 } from 'lucide-react';
import { toast } from 'sonner';
import { useUiCopy } from '../../i18n/useUiCopy';
import {
  isThermalPaper,
  useDevicePrinters,
  type DevicePrinterProfile,
} from '../../printing/devicePrinters';
import { reconnectPrinterHardware } from '../../printing/printDispatcher';

/**
 * Compact POS Printer Status Pill.
 * Shown inside POS ONLY when >=1 device printer is saved (hidden otherwise).
 * Importing `printDispatcher` also registers the direct ESC/POS transport hook for POS.
 */
export function PosPrinterPill() {
  const { text, language } = useUiCopy();
  const {
    printers,
    activeThermalPrinter,
    activeA4Printer,
    setActive,
  } = useDevicePrinters();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (printers.length === 0) return null;

  const active: DevicePrinterProfile =
    activeThermalPrinter ?? activeA4Printer ?? printers[0];

  const statusLabel =
    active.status === 'ready'
      ? text('Ready', 'প্রস্তুত')
      : active.status === 'reconnect'
        ? text('Tap to reconnect', 'আবার যুক্ত করুন')
        : text('System print', 'সিস্টেম প্রিন্ট');

  const dotClass =
    active.status === 'ready'
      ? 'bg-success'
      : active.status === 'reconnect'
        ? 'bg-warning'
        : 'bg-teal-600';

  const handleReconnectTap = async (p: DevicePrinterProfile) => {
    const res = await reconnectPrinterHardware(p, { allowPrompt: true });
    if (res.ok) {
      toast.success(text(`Reconnected ${p.nickname}`, `${p.nickname} পুনঃসংযুক্ত হয়েছে`));
    } else if (res.error) {
      toast.error(language === 'Bangla' ? res.error.bn : `${res.error.en} · ${res.error.bn}`);
    }
  };

  return (
    <div ref={containerRef} className="relative" data-pos-printer-pill="">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((prev) => !prev)}
        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-[11.5px] font-medium text-ink shadow-xs transition-colors hover:bg-accent [@media(pointer:coarse)]:min-h-11"
      >
        <span className={`size-2 shrink-0 rounded-full ${dotClass}`} aria-hidden="true" />
        <Printer className="size-3.5 shrink-0 text-teal-700" aria-hidden="true" />
        <span className="max-w-[140px] truncate">{active.nickname}</span>
        <span className="hidden text-[10.5px] text-ink-500 sm:inline">· {statusLabel}</span>
        <ChevronDown className="size-3 shrink-0 text-ink-400" aria-hidden="true" />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 z-40 mt-1.5 w-64 rounded-xl border border-border bg-card p-2 text-xs shadow-pop"
        >
          <p className="px-2 py-1 text-[10.5px] font-semibold uppercase tracking-wide text-ink-400">
            {text('This device printers', 'এই ডিভাইসের প্রিন্টার')}
          </p>
          <div className="space-y-1">
            {printers.map((p) => {
              const isSelected =
                (isThermalPaper(p.paper) && activeThermalPrinter?.id === p.id) ||
                (p.paper === 'A4' && activeA4Printer?.id === p.id);
              return (
                <div
                  key={p.id}
                  className="flex items-center justify-between gap-1.5 rounded-lg px-2 py-1.5 hover:bg-accent"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setActive(p.id);
                      setOpen(false);
                      toast.success(
                        text(`Switched to ${p.nickname}`, `${p.nickname} সক্রিয় করা হয়েছে`),
                      );
                    }}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    <Check
                      className={`size-3.5 shrink-0 ${isSelected ? 'text-teal-600 opacity-100' : 'opacity-0'}`}
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-ink">{p.nickname}</span>
                      <span className="block text-[10.5px] text-ink-500">
                        {p.paper} · {p.transport}
                      </span>
                    </span>
                  </button>
                  {p.status === 'reconnect' && p.transport !== 'system' && (
                    <button
                      type="button"
                      onClick={() => void handleReconnectTap(p)}
                      className="inline-flex items-center gap-1 rounded border border-border bg-card px-1.5 py-0.5 text-[10px] font-medium text-ink hover:bg-ink-50"
                    >
                      <RefreshCw className="size-3" aria-hidden="true" />
                      {text('Reconnect', 'সংযোগ')}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          <div className="mt-2 border-t border-border pt-2">
            <Link
              to="/app/settings/printers"
              onClick={() => setOpen(false)}
              className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-[11.5px] font-medium text-teal-700 hover:bg-teal-50"
            >
              <Settings2 className="size-3.5" aria-hidden="true" />
              {text('Manage printers & devices', 'প্রিন্টার ও ডিভাইস সেটিংস')}
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
