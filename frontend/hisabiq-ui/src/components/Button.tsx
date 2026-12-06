import { forwardRef, type ComponentProps, type ReactNode } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { Button as DesignButton } from '../_designSystem/ds-6551b66a-cfd3-4df9-a9b1-9ead8d7fe7e9';
import type { ActionFeedbackState } from '../hooks/useActionFeedback';

export type ButtonProps = ComponentProps<typeof DesignButton> & {
  /** Optional tactile feedback state. Defaults to 'idle' (no visual change for existing call sites). */
  feedbackState?: ActionFeedbackState;
  /** Label shown while working (e.g., "Saving…"). Defaults to children if omitted. */
  workingLabel?: ReactNode;
  /** Label shown during green tick confirmation (e.g., "Saved"). */
  successLabel?: ReactNode;
  /** Label shown briefly on error (e.g., "Retry"). */
  errorLabel?: ReactNode;
};

function AnimatedTick() {
  return (
    <svg
      className="size-4 shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path className="hisabiq-btn-tick-path" d="M20 6L9 17l-5-5" />
    </svg>
  );
}

/**
 * ERP-wide visual finish only. Don't change the disabled semantics or sizes
 * of icon-only controls, grouped numeric steppers or native buttons.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    className = '',
    size,
    variant,
    feedbackState = 'idle',
    workingLabel,
    successLabel = 'Saved',
    errorLabel,
    disabled,
    children,
    ...props
  },
  ref,
) {
  const isWorking = feedbackState === 'working';
  const isSuccess = feedbackState === 'success';
  const isError = feedbackState === 'error';

  const content = isWorking ? (
    <>
      <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden="true" />
      <span key="working" className="hisabiq-btn-label-swap">
        {workingLabel ?? children}
      </span>
    </>
  ) : isSuccess ? (
    <>
      <AnimatedTick />
      <span key="success" className="hisabiq-btn-label-swap">
        {successLabel}
      </span>
    </>
  ) : isError ? (
    <>
      <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
      <span key="error" className="hisabiq-btn-label-swap">
        {errorLabel ?? children}
      </span>
    </>
  ) : (
    children
  );

  return (
    <DesignButton
      {...props}
      ref={ref}
      size={size}
      variant={variant}
      disabled={disabled || isWorking}
      aria-busy={isWorking || undefined}
      data-hisabiq-button=""
      data-hisabiq-size={size ?? 'default'}
      data-hisabiq-variant={variant ?? 'default'}
      data-hisabiq-feedback={feedbackState}
      className={`hisabiq-button hisabiq-btn-tactile ${className}`}
    >
      {content}
    </DesignButton>
  );
});
