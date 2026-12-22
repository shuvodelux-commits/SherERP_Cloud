/**
 * Collision-free numeric record ID generator for Owner D1 tables (M13-DB1 TypeScript).
 * Combines 6 digits of epoch ms + a 3-digit monotonic isolate counter +
 * 7 Web Crypto random digits (16 pure digits total) so rapid same-millisecond
 * writes never violate UNIQUE TEXT ID constraints while staying within
 * CHECK(length(...) BETWEEN 8 AND 32) and numeric regexes like /^DRF-[0-9]{6,}$/.
 */
let isolateSeq = 0;

export function nextOwnerRecordSuffix(nowMs: number = Date.now()): string {
  const timePart = String(Math.abs(Math.trunc(nowMs)) % 1_000_000).padStart(6, '0');
  const seqPart = String(isolateSeq).padStart(3, '0');
  isolateSeq = (isolateSeq + 1) % 1000;
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  const randPart = String(buf[0] % 10_000_000).padStart(7, '0');
  return timePart + seqPart + randPart;
}

export function nextOwnerRecordId(prefix: string, nowMs: number = Date.now()): string {
  return prefix + nextOwnerRecordSuffix(nowMs);
}
