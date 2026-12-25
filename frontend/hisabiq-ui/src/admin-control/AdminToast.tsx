import { useEffect, useState } from 'react';
import { CheckCircle2, Info, X, XCircle } from 'lucide-react';

type ToastTone = 'success' | 'error' | 'info';

interface ToastItem {
  readonly id: number;
  readonly tone: ToastTone;
  readonly message: string;
}

type Listener = (item: ToastItem) => void;
const listeners = new Set<Listener>();
let nextId = 1;

function emit(tone: ToastTone, message: string): void {
  const item: ToastItem = { id: nextId++, tone, message };
  for (const listener of listeners) listener(item);
}

export const adminToast = {
  success: (message: string) => emit('success', message),
  error: (message: string) => emit('error', message),
  info: (message: string) => emit('info', message),
};

/**
 * Zero-inline-style Tailwind toast host compliant with `style-src 'self'`.
 */
export function AdminToastHost() {
  const [items, setItems] = useState<ToastItem[]>([]);

  useEffect(() => {
    const onItem: Listener = (item) => {
      setItems((prev) => [...prev.slice(-1), item]);
      window.setTimeout(() => {
        setItems((prev) => prev.filter((x) => x.id !== item.id));
      }, 4000);
    };
    listeners.add(onItem);
    return () => {
      listeners.delete(onItem);
    };
  }, []);

  if (items.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-3 bottom-3 z-[200] flex flex-col gap-2 sm:inset-x-auto sm:bottom-4 sm:right-4 sm:w-96"
    >
      {items.map((item) => {
        const toneCls =
          item.tone === 'success'
            ? 'border-teal-300 bg-teal-50 text-teal-950 dark:border-teal-600 dark:bg-teal-950 dark:text-white'
            : item.tone === 'error'
              ? 'border-danger/40 bg-danger-bg text-danger'
              : 'border-border bg-card text-ink';
        const Icon =
          item.tone === 'success' ? CheckCircle2 : item.tone === 'error' ? XCircle : Info;
        return (
          <div
            key={item.id}
            role={item.tone === 'error' ? 'alert' : 'status'}
            className={`admin-toast-enter pointer-events-auto flex items-start gap-2 rounded-lg border px-3 py-2.5 text-xs shadow-pop ${toneCls}`}
          >
            <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <p className="min-w-0 flex-1 leading-snug">{item.message}</p>
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={() => setItems((prev) => prev.filter((x) => x.id !== item.id))}
              className="rounded p-0.5 opacity-70 hover:opacity-100"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
