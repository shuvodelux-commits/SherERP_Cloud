import {
  useId,
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
} from "react";
import * as buttons from "../components/Button";
import * as inputs from "../components/Input";
import * as switches from "../components/Switch";
import { Info, X } from "lucide-react";
// Use the existing shadcn design-system exports; declarations are absent in the generated bundle.
const { Button: DesignButton } = buttons as unknown as {
  Button: ComponentType<
    ButtonHTMLAttributes<HTMLButtonElement> & {
      variant?: string;
      size?: string;
    }
  >;
};
export function Button({
  type = "button",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: string;
  size?: string;
}) {
  return <DesignButton type={type} {...props} />;
}
export const { Input } = inputs as unknown as {
  Input: ComponentType<InputHTMLAttributes<HTMLInputElement>>;
};
const { Switch: DesignSwitch } = switches as unknown as {
  Switch: ComponentType<{
    checked: boolean;
    onCheckedChange: (value: boolean) => void;
    id?: string;
    disabled?: boolean;
    "aria-label"?: string;
    "aria-describedby"?: string;
    role?: string;
    "aria-checked"?: boolean;
  }>;
};
export function Switch(props: {
  checked: boolean;
  onCheckedChange: (value: boolean) => void;
  id?: string;
  disabled?: boolean;
  "aria-label"?: string;
  "aria-describedby"?: string;
}) {
  return <DesignSwitch role="switch" aria-checked={props.checked} {...props} />;
}
export function SettingsDialog({
  title,
  description,
  open,
  onClose,
  children,
}: {
  title: string;
  description: string;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const titleId = useId(),
    descriptionId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      returnFocus.current = document.activeElement as HTMLElement;
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
      if (returnFocus.current?.isConnected) returnFocus.current.focus();
    }
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className="m-auto max-h-[85vh] w-[calc(100%_-_2rem)] max-w-xl overflow-y-auto rounded-xl border border-border bg-card p-6 text-ink shadow-pop backdrop:bg-inverse/60"
    >
      <div className="mb-5 pr-8">
        <h2 id={titleId} className="text-lg font-semibold">
          {title}
        </h2>
        <p id={descriptionId} className="mt-2 text-sm text-ink-500">
          {description}
        </p>
      </div>
      <Button
        variant="ghost"
        size="sm"
        aria-label="Close"
        onClick={onClose}
        className="absolute right-3 top-3"
      >
        <X className="size-4" />
      </Button>
      {children}
    </dialog>
  );
}

export function SettingInfoTooltip({
  text,
  id,
  label = "বিস্তারিত তথ্য",
}: {
  text: string;
  id?: string;
  label?: string;
}) {
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const open = hovered || pinned;

  useEffect(() => {
    if (!pinned) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setPinned(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPinned(false);
        setHovered(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [pinned]);

  return (
    <span
      ref={rootRef}
      data-settings-info-tooltip=""
      className="relative inline-flex shrink-0 items-center align-middle"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-describedby={id}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setPinned((value) => !value);
        }}
        onFocus={() => setHovered(true)}
        onBlur={() => setHovered(false)}
        className="inline-flex size-5 items-center justify-center rounded-full text-ink-400 transition-colors hover:bg-ink-100 hover:text-ink-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-600"
      >
        <Info className="size-3.5" aria-hidden="true" />
      </button>
      {id && (
        <span id={id} className="sr-only" lang="bn">
          {text}
        </span>
      )}
      {open && (
        <span
          role="tooltip"
          lang="bn"
          className="font-bn pointer-events-none absolute bottom-full left-1/2 z-50 mb-2 w-60 max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-lg border border-border bg-inverse px-3 py-2 text-left text-[11.5px] font-normal leading-relaxed text-inverse-foreground shadow-pop"
        >
          {text}
        </span>
      )}
    </span>
  );
}

export function SettingsField({
  label,
  bn,
  hint,
  hintBn,
  language,
  children,
}: {
  label: string;
  bn: string;
  hint?: string;
  hintBn?: string;
  language?: string;
  children: (id: string, descriptionId: string) => ReactNode;
}) {
  const id = useId(),
    descriptionId = `${id}-description`;
  const tooltipText = hintBn || bn || hint;
  return (
    <div data-slot="field" className="min-w-0 space-y-1.5">
      <div className="flex items-center gap-1.5">
        <label
          data-slot="field-label"
          htmlFor={id}
          className="block text-[13px] font-medium text-ink"
        >
          {language === "Bangla" ? bn : label}
        </label>
        {tooltipText && (
          <SettingInfoTooltip
            id={descriptionId}
            text={tooltipText}
            label={`${label} — বিস্তারিত`}
          />
        )}
      </div>
      {children(id, descriptionId)}
    </div>
  );
}
export const controlClass =
  "h-9 w-full rounded-md border border-input bg-card px-3 text-sm text-ink disabled:cursor-not-allowed disabled:opacity-70";
export function SettingCard({
  title,
  titleBn,
  description,
  actions,
  children,
  bodyClassName = "space-y-5 p-4",
}: {
  title: string;
  titleBn?: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
  bodyClassName?: string;
}) {
  return (
    <section className="min-w-0 rounded-xl border border-ink-100 bg-card shadow-card">
      <header className="flex flex-wrap items-start justify-between gap-2 border-b border-ink-100 px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-ink">
            {title}
            {titleBn && <span lang="bn" className="ml-2 font-bn text-[11px] font-normal text-ink-400">{titleBn}</span>}
          </h2>
          {description && <p className="mt-0.5 text-xs text-ink-500">{description}</p>}
        </div>
        {actions}
      </header>
      <div className={bodyClassName}>{children}</div>
    </section>
  );
}

export function download(
  name: string,
  content: string,
  type = "application/json",
) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
