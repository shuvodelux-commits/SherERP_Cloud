import { useCallback, useEffect, useRef, useState } from 'react';

export type ActionFeedbackState = 'idle' | 'working' | 'success' | 'returning' | 'error';

export interface UseActionFeedbackOptions {
  /** Minimum visible duration of the spinning working state before morphing to green tick (default: 280ms). */
  minWorkingMs?: number;
  /** Hold time on the green "Saved" state before settling back (default: 1000ms). */
  successHoldMs?: number;
  /** Duration of the smooth return transition back to idle (default: 300ms). */
  returnSettleMs?: number;
  /** Hold time on error cue before returning to idle (default: 1800ms). */
  errorHoldMs?: number;
}

export const DEFAULT_ACTION_FEEDBACK_TIMING = {
  minWorkingMs: 280,
  successHoldMs: 1000,
  returnSettleMs: 300,
  errorHoldMs: 1800,
} as const;

export function useActionFeedback(options: UseActionFeedbackOptions = {}) {
  const {
    minWorkingMs = DEFAULT_ACTION_FEEDBACK_TIMING.minWorkingMs,
    successHoldMs = DEFAULT_ACTION_FEEDBACK_TIMING.successHoldMs,
    returnSettleMs = DEFAULT_ACTION_FEEDBACK_TIMING.returnSettleMs,
    errorHoldMs = DEFAULT_ACTION_FEEDBACK_TIMING.errorHoldMs,
  } = options;

  const [state, setState] = useState<ActionFeedbackState>('idle');
  const timersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const workingStartedAtRef = useRef<number | null>(null);

  const clearTimers = useCallback(() => {
    for (const id of timersRef.current) {
      globalThis.clearTimeout(id);
    }
    timersRef.current = [];
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  const reset = useCallback(() => {
    clearTimers();
    workingStartedAtRef.current = null;
    setState('idle');
  }, [clearTimers]);

  const startWorking = useCallback(() => {
    clearTimers();
    workingStartedAtRef.current = Date.now();
    setState('working');
  }, [clearTimers]);

  const scheduleSuccess = useCallback(() => {
    setState('success');

    const t1 = globalThis.setTimeout(() => {
      setState('returning');

      const t2 = globalThis.setTimeout(() => {
        setState('idle');
      }, returnSettleMs);

      timersRef.current.push(t2);
    }, successHoldMs);

    timersRef.current.push(t1);
  }, [returnSettleMs, successHoldMs]);

  const triggerSuccess = useCallback(() => {
    clearTimers();
    const startedAt = workingStartedAtRef.current;
    workingStartedAtRef.current = null;
    const remaining = startedAt !== null
      ? Math.max(0, minWorkingMs - (Date.now() - startedAt))
      : minWorkingMs;

    if (remaining > 0) {
      setState('working');
      const spinTimer = globalThis.setTimeout(() => {
        scheduleSuccess();
      }, remaining);
      timersRef.current.push(spinTimer);
      return;
    }

    scheduleSuccess();
  }, [clearTimers, minWorkingMs, scheduleSuccess]);

  const triggerError = useCallback(() => {
    clearTimers();
    workingStartedAtRef.current = null;
    setState('error');

    const t1 = globalThis.setTimeout(() => {
      setState('idle');
    }, errorHoldMs);

    timersRef.current.push(t1);
  }, [clearTimers, errorHoldMs]);

  const run = useCallback(
    async <T,>(action: () => Promise<T> | T): Promise<T> => {
      startWorking();
      try {
        const result = await action();
        triggerSuccess();
        return result;
      } catch (err) {
        triggerError();
        throw err;
      }
    },
    [startWorking, triggerError, triggerSuccess],
  );

  return {
    state,
    isWorking: state === 'working',
    isSuccess: state === 'success',
    isError: state === 'error',
    run,
    reset,
    startWorking,
    triggerSuccess,
    triggerError,
  };
}
