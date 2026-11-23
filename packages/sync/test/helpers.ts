import fc from "fast-check";
import {
  append, authors, boundedMemo, bytesToHex, chainOf, createIdentity, emptyStore, storeOf,
  type Identity, type Store, type VerifyCache,
} from "@ouija/core";

/**
 * Real `@ouija/core` identities, memoized the same way core's own test
 * helpers do: Ed25519 signing is deterministic, so repeated (identity,
 * message) pairs that fast-check generates often can reuse the signature.
 * Sync tests always exercise the genuine core, never a mock (slice-testing rule 7).
 */
function memoIdentity(seed: number): Identity {
  const inner = createIdentity(new Uint8Array(32).fill(seed));
  const memo = boundedMemo<string>(20000);
  return {
    id: inner.id,
    sign(m) {
      const k = bytesToHex(m);
      let sig = memo.get(k);
      if (sig === undefined) {
        sig = inner.sign(m);
        memo.set(k, sig);
      }
      return sig;
    },
  };
}

export const idents: Identity[] = [1, 2, 3].map(memoIdentity);

export const arbOp = fc.record({
  who: fc.integer({ min: 0, max: 2 }),
  withDep: fc.boolean(),
  kind: fc.constantFrom("", "claim", "ack", "x"),
  body: fc.uint8Array({ minLength: 1, maxLength: 3 }),
  hlc: fc.record({ wall: fc.nat(30), counter: fc.nat(3) }),
});
export const arbOps = fc.array(arbOp, { minLength: 0, maxLength: 7 });
export type Op = typeof arbOp extends fc.Arbitrary<infer T> ? T : never;

/** Builds one store as if the three fixed identities had appended these ops in order. */
export function buildStore(ops: Op[]): Store {
  let store = emptyStore();
  for (const op of ops) {
    const me = idents[op.who]!;
    const deps: Record<string, string> = {};
    if (op.withDep) {
      const other = idents[(op.who + 1) % 3]!;
      const head = chainOf(store, other.id).at(-1);
      if (head) deps[other.id] = head.id;
    }
    store = append(store, me, { kind: op.kind, body: op.body, hlc: op.hlc, deps }).store;
  }
  return store;
}

/** Splits a store's entries into two stores by a boolean mask, cycling the mask as needed. */
export function split(store: Store, mask: boolean[]): [Store, Store] {
  const entries = [...store.entries.values()];
  const a = entries.filter((_, i) => mask[i % mask.length] ?? true);
  const b = entries.filter((_, i) => !(mask[i % mask.length] ?? true));
  return [storeOf(a), storeOf(b)];
}

/**
 * Splits a store into a prefix-closed subset (what a behind peer actually
 * has) and the full store (what the sender, presumed caught up, has). Each
 * author's cut picks how many of their entries (by seq, from 0) the behind
 * peer keeps; this is the shape any real peer's store actually has, since
 * `append` and `merge` can only ever grow a chain from its current
 * frontier backward to seq 0: summarize()'s claim "I have up to seq N"
 * would be a lie about a non-prefix-closed store, and is not a case the
 * protocol needs to handle (compare `split`, which can produce exactly
 * that lie and is used to test defensive behavior instead).
 */
export function prefixSplit(store: Store, cuts: number[]): [sender: Store, behind: Store] {
  const as = authors(store);
  const behind = storeOf(as.flatMap((author, i) => chainOf(store, author).filter((e) => e.seq < (cuts[i] ?? 0))));
  return [store, behind];
}

export const arbCuts = fc.array(fc.nat(10), { minLength: 0, maxLength: 3 });

export const arbMask = fc.array(fc.boolean(), { minLength: 1, maxLength: 12 });

export const ids = (s: Store): string[] => [...s.entries.keys()].sort();

/** Fresh, caller-owned signature cache for one property-test run; see core's VerifyCache docs. */
export const verifyCache = (): VerifyCache => boundedMemo<boolean>(20000);

/** Deterministic shuffle (same approach as core's test helpers): a seeded pseudo-random sort key per element. */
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
