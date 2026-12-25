import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Info, Search, X } from 'lucide-react';

export type StatusTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral' | 'teal' | 'ink';

const BADGE_TONE_CLASS: Record<StatusTone, string> = {
  success: 'bg-success-bg text-success border-transparent',
  warning: 'bg-warning-bg text-warning border-transparent',
  danger: 'bg-danger-bg text-danger border-transparent',
  info: 'bg-info-bg text-info border-transparent',
  neutral: 'bg-ink-50 text-ink-600 border-ink-100',
  teal: 'bg-teal-50 text-teal-700 border-transparent dark:bg-teal-950/70 dark:text-teal-200',
  ink: 'bg-ink text-white border-transparent',
};

/**
 * M14-W3 Hardened-CSP UI Primitives (`script-src 'self'; style-src 'self'`).
 * Matches the exact `magic-saas` design system tokens & Tailwind classes while
 * emitting ZERO inline `style=""` attributes and ZERO injected `<style>` tags.
 */

export const th =
  'px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-ink-500 whitespace-nowrap';
export const td = 'px-3 py-2.5 align-middle text-[13px] text-ink';

export function Button({
  children,
  onClick,
  kind = 'outline',
  type = 'button',
  disabled = false,
  className = '',
  title,
  ...rest
}: {
  children: React.ReactNode;
  onClick?: () => void;
  kind?: 'primary' | 'outline' | 'danger' | 'ghost';
  type?: 'button' | 'submit';
  disabled?: boolean;
  className?: string;
  title?: string;
} & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'onClick' | 'disabled' | 'className' | 'title'>) {
  const tone =
    kind === 'primary'
      ? 'bg-teal-600 text-white hover:bg-teal-700'
      : kind === 'danger'
        ? 'border border-danger/30 bg-card text-danger hover:bg-danger-bg'
        : kind === 'ghost'
          ? 'text-ink-600 hover:bg-ink-50'
          : 'border border-ink-200 bg-card text-ink hover:bg-ink-50';
  return (
    <button
      {...rest}
      type={type}
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`hisabiq-button hisabiq-btn-tactile inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[13px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 disabled:cursor-not-allowed disabled:opacity-50 ${tone} ${className}`}
    >
      {children}
    </button>
  );
}

export function Card({
  children,
  className = '',
  ...rest
}: {
  children: React.ReactNode;
  className?: string;
} & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...rest} className={`rounded-xl border border-ink-100 bg-card shadow-card ${className}`}>
      {children}
    </div>
  );
}

export function Panel({
  title,
  subtitle,
  actions,
  children,
  ...rest
}: {
  title?: string;
  subtitle?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
} & React.HTMLAttributes<HTMLElement>) {
  return (
    <section {...rest} className="rounded-xl border border-ink-100 bg-card p-4 shadow-card">
      {(title || actions) && (
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div>
            {title && <h2 className="text-[14px] font-semibold text-ink">{title}</h2>}
            {subtitle && <p className="mt-0.5 text-xs text-ink-500">{subtitle}</p>}
          </div>
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function Modal({
  title,
  onClose,
  children,
  footer,
  maxWidthClass = 'max-w-lg',
  dialogProps,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  maxWidthClass?: string;
  dialogProps?: React.HTMLAttributes<HTMLDivElement> & Record<`data-${string}`, string | undefined>;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return createPortal(
    <div
      {...dialogProps}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="admin-modal-backdrop fixed inset-0 z-[110] grid place-items-center bg-ink/45 p-4 backdrop-blur-[1px]"
    >
      <div className={`admin-modal-panel flex max-h-[90vh] w-full ${maxWidthClass} flex-col overflow-hidden rounded-xl border border-ink-100 bg-card shadow-pop`}>
        <div className="flex items-center justify-between border-b border-ink-100 px-4 py-3">
          <h3 className="text-[15px] font-semibold text-ink">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="hisabiq-button hisabiq-btn-tactile grid size-8 place-items-center rounded-md text-ink-400 hover:bg-ink-50"
          >
            <X className="size-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div>
        {footer && (
          <div className="flex justify-end gap-2 border-t border-ink-100 bg-ink-50/40 px-4 py-3">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block space-y-1">
      <span className="block text-xs font-medium text-ink-700">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-ink-500">{hint}</span>}
    </label>
  );
}

export function Input({
  value,
  onChange,
  placeholder,
  type = 'text',
  min,
  max,
  disabled,
  ...rest
}: {
  value: string | number;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
  min?: number;
  max?: number;
  disabled?: boolean;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'placeholder' | 'type' | 'min' | 'max' | 'disabled'>) {
  return (
    <input
      {...rest}
      type={type}
      min={min}
      max={max}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      className="h-9 w-full rounded-lg border border-input bg-card px-2.5 text-[13px] text-ink outline-none transition focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20 disabled:cursor-not-allowed disabled:bg-ink-50 disabled:opacity-60"
    />
  );
}

export function Textarea({
  value,
  onChange,
  placeholder,
  ...rest
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
} & Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange' | 'placeholder'>) {
  return (
    <textarea
      {...rest}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      rows={3}
      className="w-full rounded-lg border border-input bg-card p-2.5 text-[13px] text-ink outline-none transition focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20"
    />
  );
}

export function Select({
  value,
  onChange,
  options,
  disabled,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  options: ({ value: string; label: string } | string)[];
  disabled?: boolean;
  label?: string;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
      className="h-9 w-full rounded-lg border border-input bg-card px-2.5 text-[13px] text-ink outline-none transition focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20 disabled:cursor-not-allowed disabled:bg-ink-50 disabled:opacity-60"
    >
      {options.map((opt) => {
        const val = typeof opt === 'string' ? opt : opt.value;
        const lbl = typeof opt === 'string' ? opt : opt.label;
        return (
          <option key={val} value={val}>
            {lbl}
          </option>
        );
      })}
    </select>
  );
}

export function Tabs({
  items,
  value,
  onChange,
  label = 'Sections',
}: {
  items: { id: string; label: string; count?: number }[];
  value: string;
  onChange: (id: string) => void;
  label?: string;
}) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className="erp-scroll-rail motion-tab-list flex gap-1 overflow-x-auto border-b border-ink-100 px-3"
    >
      {items.map((item) => {
        const active = item.id === value;
        return (
          <button
            key={item.id}
            role="tab"
            type="button"
            aria-selected={active}
            onClick={() => onChange(item.id)}
            className={`admin-tab-btn relative -mb-px flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-[13px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 ${
              active
                ? 'border-teal-600 text-teal-700 dark:border-teal-400 dark:text-teal-300'
                : 'border-transparent text-ink-500 hover:text-ink'
            }`}
          >
            <span>{item.label}</span>
            {item.count !== undefined && (
              <span className="rounded-full bg-ink-50 px-1.5 text-[11px] font-medium text-ink-600">
                {item.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function Notice({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2 rounded-lg bg-ink-50 px-3 py-2 text-xs text-ink-600">
      <Info className="mt-0.5 size-3.5 shrink-0 text-teal-600" aria-hidden="true" />
      <span>{children}</span>
    </div>
  );
}

export function Badge({
  tone = 'neutral',
  dot = false,
  children,
}: {
  tone?: StatusTone;
  dot?: boolean;
  children: React.ReactNode;
}) {
  return (
    <span
      className={`inline-flex h-5 items-center gap-1 whitespace-nowrap rounded-md border px-1.5 text-[11px] font-medium ${BADGE_TONE_CLASS[tone]}`}
    >
      {dot && <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />}
      {children}
    </span>
  );
}

export function PageTitle({
  title,
  bn,
  description,
  actions,
}: {
  title: string;
  bn?: string;
  description?: string;
  actions?: React.ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 className="flex flex-wrap items-baseline gap-2 text-lg font-semibold tracking-tight text-ink">
          {title}
          {bn && <span className="font-bn text-[12px] font-normal text-ink-400">{bn}</span>}
        </h1>
        {description && <p className="mt-0.5 text-[13px] text-ink-500">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function SummaryStrip({
  items,
}: {
  items: { label: string; value: string | number; helper?: string; tone?: 'danger' | 'warning' | 'success' }[];
}) {
  const toneCls = { danger: 'text-danger', warning: 'text-warning', success: 'text-success' };
  return (
    <div className="admin-card-stagger grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {items.map((item) => (
        <div key={item.label} className="rounded-xl border border-ink-100 bg-card px-4 py-3 shadow-card transition-shadow hover:shadow-md">
          <p className="text-[11px] font-medium uppercase tracking-wide text-ink-500">{item.label}</p>
          <p className={`mt-1 text-xl font-semibold tabular-nums ${item.tone ? toneCls[item.tone] : 'text-ink'}`}>
            {item.value}
          </p>
          {item.helper && <p className="mt-0.5 text-[11px] text-ink-500">{item.helper}</p>}
        </div>
      ))}
    </div>
  );
}

export function SearchBox({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
}) {
  return (
    <label className="relative flex min-w-0 flex-1 items-center sm:max-w-sm">
      <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 size-4 text-ink-400" />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="h-9 w-full rounded-lg border border-input bg-card pl-8 pr-2.5 text-[13px] text-ink outline-none transition focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20"
      />
    </label>
  );
}

export function EmptyRow({ cols, text }: { cols: number; text: string }) {
  return (
    <tr>
      <td colSpan={cols} className="px-4 py-8 text-center text-[13px] text-ink-500">
        {text}
      </td>
    </tr>
  );
}

export function LoadingList({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-2 p-4" aria-busy="true">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-10 animate-pulse rounded-lg bg-ink-50" />
      ))}
    </div>
  );
}

export function downloadCsv(filename: string, rows: (string | number)[][]): void {
  const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  const csv = rows.map((r) => r.map(esc).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
