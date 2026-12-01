/**
 * Input log: one bitmask per tick, stored run-length encoded as [ticks, mask]
 * pairs. Integers only, so it can go straight into signed entry bodies.
 */
export const LEFT = 1;
export const RIGHT = 2;
export const FIRE = 4;
export const MASK_MAX = 7;
/** Longest wave: 60 s at 30 ticks per second. */
export const MAX_TICKS = 1800;

export type Run = readonly [ticks: number, mask: number];
export type Runs = readonly Run[];

export class InputLogError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InputLogError";
  }
}

/** Per-tick masks to canonical runs. Throws on a mask outside 0..7. */
export function rleEncode(masks: readonly number[]): Run[] {
  const out: [number, number][] = [];
  for (const m of masks) {
    if (!Number.isInteger(m) || m < 0 || m > MASK_MAX) throw new InputLogError(`bad mask: ${m}`);
    const last = out[out.length - 1];
    if (last && last[1] === m) last[0]++;
    else out.push([1, m]);
  }
  return out;
}

/** Runs to per-tick masks. Validates first, so output length is at most MAX_TICKS. */
export function rleDecode(runs: Runs): number[] {
  checkRuns(runs);
  const out: number[] = [];
  for (const [ticks, mask] of runs) for (let i = 0; i < ticks; i++) out.push(mask);
  return out;
}

export function totalTicks(runs: Runs): number {
  let n = 0;
  for (const [t] of runs) n += t;
  return n;
}

/**
 * Throws unless `runs` is in canonical form: every run has an integer tick
 * count >= 1 and a mask in 0..7, adjacent runs have different masks, and the
 * total is at most MAX_TICKS. One canonical form per log keeps hashes stable.
 */
export function checkRuns(runs: Runs): void {
  let total = 0;
  let prev = -1;
  for (const r of runs) {
    if (!Array.isArray(r) || r.length !== 2) throw new InputLogError("run must be [ticks, mask]");
    const [t, m] = r;
    if (!Number.isInteger(t) || t < 1) throw new InputLogError(`bad tick count: ${t}`);
    if (!Number.isInteger(m) || m < 0 || m > MASK_MAX) throw new InputLogError(`bad mask: ${m}`);
    if (m === prev) throw new InputLogError("adjacent runs share a mask");
    prev = m;
    total += t;
    if (total > MAX_TICKS) throw new InputLogError(`log longer than ${MAX_TICKS} ticks`);
  }
}

/** Parses untrusted data (e.g. a decoded entry body) into canonical runs. */
export function parseRuns(x: unknown): Run[] {
  if (!Array.isArray(x)) throw new InputLogError("runs must be an array");
  const runs = x.map((r): Run => {
    if (!Array.isArray(r) || r.length !== 2) throw new InputLogError("run must be [ticks, mask]");
    return [r[0] as number, r[1] as number];
  });
  checkRuns(runs);
  return runs;
}
