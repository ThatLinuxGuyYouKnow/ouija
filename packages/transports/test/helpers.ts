/** Test-only helpers for transports, mirroring sync's test/helpers.ts conventions. */

/** Deterministic shuffle: a seeded pseudo-random sort key per element (same approach as core/sync test helpers). */
export const shuffle = <T,>(xs: T[], seed: number): T[] =>
  xs.map((x, i) => ({ x, k: Math.sin(seed + i * 12.9898) })).sort((a, b) => a.k - b.k).map((o) => o.x);

/** Duplicates zero or more elements of `xs`, at positions and counts chosen by `picks` (each pick duplicates one existing element in place). */
export function dup<T>(xs: T[], picks: number[]): T[] {
  const out = xs.slice();
  for (const p of picks) {
    if (out.length === 0) break;
    const i = ((p % out.length) + out.length) % out.length;
    out.splice(i, 0, out[i]!);
  }
  return out;
}
