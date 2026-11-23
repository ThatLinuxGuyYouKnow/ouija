import fc from "fast-check";
import * as ed from "@noble/ed25519";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex as rawHex } from "@noble/hashes/utils";
import {
  append, authors, boundedMemo, bytesToHex, chainOf, storeOf, computeId, createIdentity, emptyStore, encode, hexToBytes,
  type Entry, type Identity, type Store, type Value, type VerifyCache,
} from "@ouija/core";

/**
 * Test identities with memoized signing. Ed25519 signing is deterministic, so
 * repeated (identity, message) pairs, which fast-check generates often, can reuse the result.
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

// Raw noble verification for the independent oracles, memoized the same way.
const rawVerifyMemo = boundedMemo<boolean>(20000);
function rawVerify(sig: string, msg: string, pub: string): boolean {
  const k = sig + msg + pub;
  let ok = rawVerifyMemo.get(k);
  if (ok === undefined) {
    try {
      ok = ed.verify(hexToBytes(sig), hexToBytes(msg), hexToBytes(pub));
    } catch {
      ok = false;
    }
    rawVerifyMemo.set(k, ok);
  }
  return ok;
}

export const arbOp = fc.record({
  who: fc.integer({ min: 0, max: 2 }),
  withDep: fc.boolean(),
  // Small domains make entries repeat across runs, so memoized signing hits often.
  // Wide values (long strings, huge clocks) are covered in slices 1 and 3.
  kind: fc.constantFrom("", "claim", "ack", "x"),
  body: fc.uint8Array({ minLength: 1, maxLength: 3 }),
  hlc: fc.record({ wall: fc.oneof({ weight: 4, arbitrary: fc.nat(30) }, { weight: 1, arbitrary: fc.maxSafeNat() }), counter: fc.nat(3) }),
});
export const arbOps = fc.array(arbOp, { minLength: 2, maxLength: 7 });
export type Op = typeof arbOp extends fc.Arbitrary<infer T> ? T : never;

/** Builds one shared store as if three authors had already synced. */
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

export type Mutation = "kind" | "body" | "seq" | "wall" | "prev" | "deps" | "sig" | "author";
export const mutations: Mutation[] = ["kind", "body", "seq", "wall", "prev", "deps", "sig", "author"];

export function mutate(e: Entry, m: Mutation, pos: number): Entry {
  switch (m) {
    case "kind": return { ...e, kind: e.kind + "!" };
    case "body": return { ...e, body: Uint8Array.of(...e.body, 1) };
    case "seq": return { ...e, seq: e.seq + 1 };
    case "wall": return { ...e, hlc: { ...e.hlc, wall: e.hlc.wall === Number.MAX_SAFE_INTEGER ? e.hlc.wall - 1 : e.hlc.wall + 1 } };
    case "prev": return { ...e, prev: e.prev === null ? "f".repeat(64) : e.prev.replace(/./, (c) => (c === "0" ? "1" : "0")) };
    case "deps": return { ...e, deps: { ...e.deps, ["a".repeat(64)]: "b".repeat(64) } };
    case "sig": {
      const s = hexToBytes(e.sig);
      s[pos % s.length]! ^= 1;
      return { ...e, sig: bytesToHex(s) };
    }
    case "author": return { ...e, author: idents.find((i) => i.id !== e.author)!.id };
  }
}

/** Replace one entry in place (store key unchanged), or re-key it under a recomputed id. */
export function tamper(store: Store, target: number, m: Mutation, pos: number, rehash: boolean): Store {
  const all = [...store.entries.entries()];
  const [key, e] = all[target % all.length]!;
  let changed = mutate(e, m, pos);
  const m2 = new Map(store.entries);
  if (rehash && m !== "sig") {
    m2.delete(key);
    changed = { ...changed, id: computeId(changed) };
    m2.set(changed.id, changed);
  } else {
    m2.set(key, changed);
  }
  return { entries: m2 };
}

export const shuffle = <T,>(xs: T[], seed: number): T[] =>
  xs.map((x, i) => ({ x, k: Math.sin(seed + i * 12.9898) })).sort((a, b) => a.k - b.k).map((o) => o.x);

/** Per-entry validity from raw primitives only: id hash, signature, seq/prev shape. */
export function independentEntryValid(key: string, e: Entry): boolean {
  if (key !== e.id) return false;
  const bytes = encode({
    author: e.author, seq: e.seq, prev: e.prev, deps: e.deps, kind: e.kind, body: e.body,
    hlc: { wall: e.hlc.wall, counter: e.hlc.counter },
  } as Value);
  if (rawHex(sha256(bytes)) !== e.id) return false;
  if (!rawVerify(e.sig, e.id, e.author)) return false;
  return (e.seq === 0) === (e.prev === null);
}

/** Entry validity plus prev links, from raw primitives only. */
export function independentlyValid(store: Store): boolean {
  for (const [key, e] of store.entries) {
    if (!independentEntryValid(key, e)) return false;
    if (e.seq > 0) {
      const p = e.prev === null ? undefined : store.entries.get(e.prev);
      if (!p || p.author !== e.author || p.seq !== e.seq - 1) return false;
    }
  }
  return true;
}

export const arbMask = fc.array(fc.boolean(), { maxLength: 12 });
export const subset = (s: Store, mask: boolean[]): Store =>
  storeOf([...s.entries.values()].filter((_, i) => mask[i] ?? false));

/** Entries kept by index; chains are cut at a random length so each result is prefix-closed per author. */
export const prefixes = (s: Store, cuts: number[]): Store =>
  storeOf(authors(s).flatMap((a, i) => chainOf(s, a).filter((e) => e.seq < (cuts[i] ?? 0))));

/** Either subsets of one shared history, or independent histories by the same authors (which fork). */
export const arbTriple = fc
  .record({
    mode: fc.constantFrom("subset", "divergent"),
    a: arbOps, b: arbOps, c: arbOps,
    ma: arbMask, mb: arbMask, mc: arbMask,
  })
  .map(({ mode, a, b, c, ma, mb, mc }): [Store, Store, Store] => {
    if (mode === "divergent") return [buildStore(a), buildStore(b), buildStore(c)];
    const u = buildStore(a);
    return [subset(u, ma), subset(u, mb), subset(u, mc)];
  });

export const ids = (s: Store) => [...s.entries.keys()].sort();

/**
 * Builds a store containing two different, independently-signed entries at
 * the same (author, seq): a genuine fork, the only way equivocation evidence
 * can legitimately arise. `seq` entries of shared history come first so the
 * fork can happen at any position, not only seq 0.
 */
export function forkAt(author: Identity, seq: number, bodyA: Uint8Array, bodyB: Uint8Array): Store {
  let shared = emptyStore();
  const hlc = { wall: 1, counter: 0 };
  for (let i = 0; i < seq; i++) shared = append(shared, author, { kind: "k", body: Uint8Array.of(i), hlc }).store;
  const a = append(shared, author, { kind: "k", body: bodyA, hlc: { wall: 2, counter: 0 } }).entry;
  const b = append(shared, author, { kind: "k", body: bodyB, hlc: { wall: 2, counter: 1 } }).entry;
  return storeOf([...shared.entries.values(), a, b]);
}

/**
 * Fresh, caller-owned signature cache for one property-test run. verifyEntry,
 * verifyStore and merge accept this as an explicit, optional argument; they
 * never create or hold one themselves. Call this inside the property body
 * (not at module scope) so each generated case starts with an empty cache
 * and no test can be made to pass or fail by what an earlier case cached.
 */
export const verifyCache = (): VerifyCache => boundedMemo<boolean>(20000);

