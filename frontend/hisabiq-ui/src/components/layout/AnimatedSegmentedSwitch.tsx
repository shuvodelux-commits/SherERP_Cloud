import { useId, type KeyboardEvent, type ReactNode } from 'react';
import { LayoutGroup, MotionConfig, motion } from 'framer-motion';

export type AnimatedSegmentedOption<T extends string> = {
  value: T;
  label: ReactNode;
  ariaLabel?: string;
};

/**
 * Unified spring-gliding segmented switcher across HisabIQ ERP:
 * crisp card surface with subtle border, inverse active pill, and spring thumb.
 */
export function AnimatedSegmentedSwitch<T extends string>({
  options,
  value,
  onChange,
  label,
  className = '',
  optionClassName = '',
  size = 'md',
  fullWidth = false,
  disabled = false,
}: {
  options: AnimatedSegmentedOption<T>[];
  value: T;
  onChange: (next: T) => void;
  label: string;
  className?: string;
  optionClassName?: string;
  size?: 'xs' | 'sm' | 'md';
  fullWidth?: boolean;
  disabled?: boolean;
}) {
  const id = useId();
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const index = options.findIndex(option => option.value === value);
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
      : ((index < 0 ? 0 : index) + step + options.length) % options.length;
    onChange(options[next].value);
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
  };

  const sizeTrack = size === 'xs' ? 'h-7' : size === 'sm' ? 'h-8' : 'h-9';
  const hasCustomPx = /\bpx-/.test(optionClassName);
  const hasCustomText = /\btext-(?:\[|xs|sm|base|lg)/.test(optionClassName);
  const defaultPx = hasCustomPx ? '' : size === 'xs' ? 'px-2' : size === 'sm' ? 'px-2' : 'px-2.5';
  const defaultText = hasCustomText ? '' : size === 'xs' ? 'text-[11px]' : 'text-xs';
  const sizeButton = `${defaultPx} ${defaultText}`.trim();
  const layoutClass = fullWidth ? 'grid w-full min-w-0' : 'inline-flex w-fit shrink-0 justify-self-start';

  return (
    <MotionConfig reducedMotion="user">
      <LayoutGroup id={id}>
        <div
          role="radiogroup"
          aria-label={label}
          aria-disabled={disabled || undefined}
          onKeyDown={onKeyDown}
          data-sabab-segmented=""
          className={`${layoutClass} ${sizeTrack} items-center gap-0.5 rounded-md border border-border bg-card p-[3px] ${className}`}
          style={fullWidth ? { gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` } : undefined}
        >
          {options.map((option, index) => {
            const selected = value === option.value;
            const tabStop = selected || (index === 0 && !options.some(o => o.value === value));
            return (
              <button
                type="button"
                key={option.value}
                role="radio"
                aria-label={option.ariaLabel}
                aria-checked={selected}
                tabIndex={tabStop ? 0 : -1}
                disabled={disabled}
                onClick={() => onChange(option.value)}
                className={
                  `relative inline-flex h-full min-w-0 items-center justify-center whitespace-nowrap rounded-[5px] ${sizeButton} font-medium leading-none transition-colors ` +
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 disabled:cursor-not-allowed disabled:opacity-50 ' +
                  (selected ? 'text-inverse-foreground ' : 'text-ink-500 hover:text-ink ') +
                  optionClassName
                }
              >
                {selected && (
                  <motion.span
                    layoutId="sabab-segmented-thumb"
                    data-sabab-segmented-thumb=""
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 rounded-[5px] bg-inverse"
                    transition={{ type: 'spring', stiffness: 520, damping: 38, mass: 0.7 }}
                  />
                )}
                <span className={fullWidth ? 'relative z-[1] truncate' : 'relative z-[1]'}>{option.label}</span>
              </button>
            );
          })}
        </div>
      </LayoutGroup>
    </MotionConfig>
  );
}
