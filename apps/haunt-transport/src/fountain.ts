/**
 * Random-linear fountain code over GF(2), pure and deterministic.
 *
 * Why: with a plain looping sequence, one missed spell costs a whole extra
 * loop, so the slowest runs (p99) are dominated by single misses. Here
 * droplets 0..K-1 are the K chunks themselves (systematic) and droplets
 * >= K are XORs of a pseudo-random subset of chunks, seeded by (id, n).
 * ANY K + ~2 distinct droplets reconstruct the blob, in any order, so a
 * miss is replaced by the next droplet instead of by a full loop.
 *
 * No Date.now, no Math.random, no I/O: the subset for (id, n) is a pure
 * function, so sender and receiver agree without exchanging anything.
 */

/** xorshift32 stream seeded from (id, n); never yields a zero state. */
function rng(id: number, n: number): () => number {
  let s = (Math.imul(id ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(n + 1, 0xc2b2ae35)) >>> 0;
  s = s === 0 ? 0x1234567 : s;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s;
  };
}

/** Bitmask (LSB-first words) of the chunks combined in droplet `n`. */
export function dropletMask(id: number, n: number, k: number): Uint32Array {
  const words = Math.ceil(k / 32);
  const mask = new Uint32Array(words);
  if (n < k) {
    mask[n >>> 5] = (1 << (n & 31)) >>> 0;
    return mask;
  }
  const next = rng(id, n);
  let any = false;
  for (let w = 0; w < words; w++) {
    let bits = next();
    if (w === words - 1 && k % 32 !== 0) bits &= (1 << k % 32) - 1;
    mask[w] = bits >>> 0;
    if (bits !== 0) any = true;
  }
  if (!any) mask[0] = 1;
  return mask;
}

function xorInto(dst: Uint8Array, src: Uint8Array): void {
  for (let i = 0; i < dst.length; i++) dst[i]! ^= src[i]!;
}

/** Splits `blob` into `k` chunks of exactly `chunkBytes` (last one zero-padded). */
export function chunkBlob(blob: Uint8Array, chunkBytes: number): Uint8Array[] {
  const k = Math.max(1, Math.ceil(blob.length / chunkBytes));
  const chunks: Uint8Array[] = [];
  for (let i = 0; i < k; i++) {
    const c = new Uint8Array(chunkBytes);
    c.set(blob.subarray(i * chunkBytes, (i + 1) * chunkBytes));
    chunks.push(c);
  }
  return chunks;
}

/** Payload bytes of droplet `n`. Never mutates `chunks`. */
export function makeDroplet(chunks: Uint8Array[], id: number, n: number): Uint8Array {
  const k = chunks.length;
  if (n < k) return chunks[n]!.slice();
  const mask = dropletMask(id, n, k);
  const out = new Uint8Array(chunks[0]!.length);
  for (let i = 0; i < k; i++) if ((mask[i >>> 5]! >>> (i & 31)) & 1) xorInto(out, chunks[i]!);
  return out;
}

interface Row {
  mask: Uint32Array;
  data: Uint8Array;
}

/** Incremental GF(2) Gaussian elimination: feed droplets in any order, duplicates are free. */
export class FountainDecoder {
  private readonly pivots: Array<Row | undefined>;
  private rankCount = 0;
  private readonly seen = new Set<number>();

  constructor(
    readonly k: number,
    readonly chunkBytes: number,
    readonly id: number,
  ) {
    this.pivots = new Array<Row | undefined>(k).fill(undefined);
  }

  get rank(): number {
    return this.rankCount;
  }

  get complete(): boolean {
    return this.rankCount === this.k;
  }

  /** Adds droplet `n`; returns true when the blob is fully determined. */
  add(n: number, payload: Uint8Array): boolean {
    if (this.complete || this.seen.has(n)) return this.complete;
    this.seen.add(n);
    const row: Row = { mask: dropletMask(this.id, n, this.k), data: payload.slice() };
    const words = row.mask.length;
    for (let w = 0; w < words; w++) {
      while (row.mask[w] !== 0) {
        const bit = 31 - Math.clz32(row.mask[w]! & -row.mask[w]!);
        const col = w * 32 + bit;
        const p = this.pivots[col];
        if (!p) {
          this.pivots[col] = row;
          this.rankCount++;
          return this.complete;
        }
        for (let j = w; j < words; j++) row.mask[j]! ^= p.mask[j]!;
        xorInto(row.data, p.data);
      }
    }
    return this.complete; // reduced to zero: linearly dependent, no new information
  }

  /** The K chunks concatenated (still zero-padded). Only valid once `complete`. */
  solve(): Uint8Array {
    if (!this.complete) throw new Error("fountain: not enough droplets yet");
    const out = new Array<Uint8Array>(this.k);
    for (let col = this.k - 1; col >= 0; col--) {
      const row = this.pivots[col]!;
      const x = row.data.slice();
      for (let j = col + 1; j < this.k; j++) {
        if ((row.mask[j >>> 5]! >>> (j & 31)) & 1) xorInto(x, out[j]!);
      }
      out[col] = x;
    }
    const blob = new Uint8Array(this.k * this.chunkBytes);
    out.forEach((c, i) => blob.set(c, i * this.chunkBytes));
    return blob;
  }
}
