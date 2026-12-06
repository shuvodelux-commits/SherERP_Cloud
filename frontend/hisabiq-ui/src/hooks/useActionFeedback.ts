import { useCallback, useEffect, useRef, useState } from 'react';

export type ActionFeedbackState = 'idle' | 'working' | 'success' | 'returning' | 'error';

export interface UseActionFeedbackOptions {
  /** Hold time on the green "Saved" state before settling back (default: 1000ms for fast POS feel). */
  successHoldMs?: number;
  /** Duration of the smooth return transition back to idle (default: 260ms). */
  returnSettleMs?: number;
  /** Hold time on error cue before returning to idle (default: 1800ms). */
  errorHoldMs?: number;
}

export const DEFAULT_ACTION_FEEDBACK_TIMING = {
  successHoldMs: 1000,
  returnSettleMs: 260,
  errorHoldMs: 1800,
} as const;

export function useActionFeedback(options: UseActionFeedbackOptions = {}) {
  const {
    successHoldMs = DEFAULT_ACTION_FEEDBACK_TIMING.successHoldMs,
    returnSettleMs = DEFAULT_ACTION_FEEDBACK_TIMING.returnSettleMs,
    errorHoldMs = DEFAULT_ACTION_FEEDBACK_TIMING.errorHoldMs,
  } = options;

  const [state, setState] = useState<ActionFeedbackState>('idle');
  const timersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);

  const clearTimers = useCallback(() => {
    for (const id of timersRef.current) {
      globalThis.clearTimeout(id);
    }
    timersRef.current = [];
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  const reset = useCallback(() => {
    clearTimers();
    setState('idle');
  }, [clearTimers]);

  const triggerSuccess = useCallback(() => {
    clearTimers();
    setState('success');

    const t1 = globalThis.setTimeout(() => {
      setState('returning');

      const t2 = globalThis.setTimeout(() => {
        setState('idle');
      }, returnSettleMs);

      timersRef.current.push(t2);
    }, successHoldMs);

    timersRef.current.push(t1);
  }, [clearTimers, returnSettleMs, successHoldMs]);

  const triggerError = useCallback(() => {
    clearTimers();
    setState('error');

    const t1 = globalThis.setTimeout(() => {
      setState('idle');
    }, errorHoldMs);

    timersRef.current.push(t1);
  }, [clearTimers, errorHoldMs]);

  const run = useCallback(
    async <T,>(action: () => Promise<T> | T): Promise<T> => {
      clearTimers();
      setState('working');
      try {
        const result = await action();
        triggerSuccess();
        return result;
      } catch (err) {
        triggerError();
        throw err;
      }
    },
    [clearTimers, triggerError, triggerSuccess],
  );

  return {
    state,
    isWorking: state === 'working',
    isSuccess: state === 'success',
    isError: state === 'error',
    run,
    reset,
    triggerSuccess,
    triggerError,
  };
}
