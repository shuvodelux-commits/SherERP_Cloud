import { useRef, type ClipboardEvent, type KeyboardEvent } from 'react';

const toLatinDigits = (value: string) =>
  value.replace(/[০-৯]/g, digit => String('০১২৩৪৫৬৭৮৯'.indexOf(digit)));

export type InputOTPProps = {
  id?: string;
  label: string;
  value: string;
  onChange: (next: string) => void;
  length?: number;
  masked?: boolean;
  disabled?: boolean;
  invalid?: boolean;
  verified?: boolean;
  describedBy?: string;
  autoFocus?: boolean;
};

/**
 * shadcn-style segmented OTP / PIN input with 6 individual slots,
 * Bangla digit normalization, paste support, and zero placeholder bleed.
 */
export function InputOTP({
  id,
  label,
  value,
  onChange,
  length = 6,
  masked = false,
  disabled = false,
  invalid = false,
  verified = false,
  describedBy,
  autoFocus = false,
}: InputOTPProps) {
  const slotRefs = useRef<Array<HTMLInputElement | null>>([]);
  const digits = toLatinDigits(value).replace(/\D/g, '').slice(0, length);

  const updateAt = (index: number, raw: string) => {
    const clean = toLatinDigits(raw).replace(/\D/g, '');
    if (!clean) {
      const chars = Array.from({ length }, (_, i) => digits[i] ?? '');
      chars[index] = '';
      onChange(chars.join(''));
      return;
    }
    if (clean.length > 1) {
      const next = (digits.slice(0, index) + clean).slice(0, length);
      onChange(next);
      slotRefs.current[Math.min(index + clean.length, length - 1)]?.focus();
      return;
    }
    const chars = Array.from({ length }, (_, i) => digits[i] ?? '');
    chars[index] = clean[0];
    onChange(chars.join(''));
    if (index < length - 1) {
      slotRefs.current[index + 1]?.focus();
    }
  };

  const handleKeyDown = (index: number, event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Backspace' && !digits[index] && index > 0) {
      event.preventDefault();
      const chars = Array.from({ length }, (_, i) => digits[i] ?? '');
      chars[index - 1] = '';
      onChange(chars.join(''));
      slotRefs.current[index - 1]?.focus();
    } else if (event.key === 'ArrowLeft' && index > 0) {
      event.preventDefault();
      slotRefs.current[index - 1]?.focus();
    } else if (event.key === 'ArrowRight' && index < length - 1) {
      event.preventDefault();
      slotRefs.current[index + 1]?.focus();
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = toLatinDigits(event.clipboardData.getData('text')).replace(/\D/g, '').slice(0, length);
    if (!pasted) return;
    event.preventDefault();
    onChange(pasted);
    slotRefs.current[Math.min(pasted.length, length - 1)]?.focus();
  };

  return (
    <div
      data-slot="input-otp"
      data-verified={verified ? 'true' : undefined}
      role="group"
      aria-label={label}
      className="grid grid-cols-6 gap-1.5"
    >
      {Array.from({ length }, (_, index) => {
        const char = digits[index] ?? '';
        return (
          <input
            key={index}
            ref={el => { slotRefs.current[index] = el; }}
            id={index === 0 ? id : undefined}
            data-slot="input-otp-slot"
            data-filled={char ? 'true' : 'false'}
            type={masked ? 'password' : 'text'}
            inputMode="numeric"
            autoComplete={index === 0 ? 'one-time-code' : 'off'}
            maxLength={length}
            disabled={disabled}
            autoFocus={autoFocus && index === 0}
            aria-label={`${label} ${index + 1}`}
            aria-invalid={invalid || undefined}
            aria-describedby={describedBy}
            value={char}
            onChange={event => updateAt(index, event.target.value)}
            onKeyDown={event => handleKeyDown(index, event)}
            onPaste={handlePaste}
            className={
              'h-11 w-full rounded-lg border bg-card text-center text-base font-semibold tabular-nums text-ink outline-none transition-all duration-150 ' +
              'focus:scale-[1.03] focus:border-primary focus:ring-2 focus:ring-primary/20 disabled:cursor-not-allowed disabled:opacity-50 ' +
              (invalid ? 'border-danger' : 'border-input')
            }
          />
        );
      })}
    </div>
  );
}
