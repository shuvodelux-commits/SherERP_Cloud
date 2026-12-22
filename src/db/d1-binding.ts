import type { D1DatabaseLike } from '../types/worker-env.js';

export interface D1EnvLike {
  readonly DB?: D1DatabaseLike | null;
}

/** M03: fail closed when the isolated Worker has no D1 binding. Never open a fallback DB. */
export function requireD1Binding(env: D1EnvLike | null | undefined): D1DatabaseLike {
  if (!env?.DB || typeof env.DB.prepare !== 'function') {
    throw new Error('D1 database binding unavailable');
  }
  return env.DB;
}
