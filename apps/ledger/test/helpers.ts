import { createIdentity, emptyStore, merge, type Entry, type Hex, type Identity, type Store } from "@ouija/core";
import { addAck, addClaim, addDispute, type ClaimBody } from "../src/index.js";

export const seedOf = (n: number): Uint8Array => new Uint8Array(32).fill(n);
export const alice = createIdentity(seedOf(1));
export const bob = createIdentity(seedOf(2));
export const carol = createIdentity(seedOf(3));

/** A fixed clock that moves one tick per call, so tests never read the real time. */
export const ticker = (start = 1_000): (() => number) => {
  let t = start;
  return () => t++;
};

export function mergeAll(...stores: Store[]): Store {
  return stores.reduce((a, b) => merge(a, b).store, emptyStore());
}

export type Op =
  | { who: number; type: "claim"; amount: number; note: string; to: boolean }
  | { who: number; type: "ack" | "dispute"; pick: number }
  | { who: number; type: "checkpoint" };

/** Applies random operations by up to three people to one shared store, skipping the ones that are not allowed. */
export function play(ops: Op[], people: Identity[] = [alice, bob, carol]): { store: Store; entries: Entry[] } {
  let store = emptyStore();
  const now = ticker();
  const entries: Entry[] = [];
  for (const op of ops) {
    const me = people[op.who % people.length]!;
    try {
      let r: { store: Store; entry: Entry } | undefined;
      if (op.type === "claim") {
        const other = people[(op.who + 1) % people.length]!;
        const body: ClaimBody = { amount: op.amount, note: op.note, to: op.to ? other.id : null };
        r = addClaim(store, me, body, now());
      } else if (op.type === "checkpoint") {
        const other = people[(op.who + 1) % people.length]!;
        const head = [...store.entries.values()].filter((e) => e.author === other.id).pop();
        if (!head) continue;
        r = checkpointOf(store, me, head.id, now());
      } else {
        const claims = [...store.entries.values()].filter((e) => e.kind === "claim");
        if (claims.length === 0) continue;
        const target = claims[op.pick % claims.length]!;
        r = op.type === "ack" ? addAck(store, me, target.id, now()) : addDispute(store, me, target.id, "no", now());
      }
      store = r.store;
      entries.push(r.entry);
    } catch {
      /* not allowed for this person right now */
    }
  }
  return { store, entries };
}

import { checkpoint } from "@ouija/core";
function checkpointOf(store: Store, me: Identity, head: Hex, wall: number) {
  return checkpoint(store, me, head, { wall, counter: 0 });
}

import { soundSync, Ledger, type Party } from "../src/index.js";
import type { Room } from "../src/sim.js";
export { FAST, prng, room, type Room } from "../src/sim.js";

export function person(seed: number, name: string): Ledger {
  return Ledger.create(() => seedOf(seed), name, ticker(1_000_000 * seed));
}

/** Runs one full sound sync between two ledgers and has both adopt the result. */
export async function syncOver(r: Room, a: Ledger, b: Ledger) {
  r.a.reset();
  r.b.reset();
  const [ra, rb] = await Promise.all([soundSync("initiator", r.a, a as Party), soundSync("responder", r.b, b as Party)]);
  a.adopt(ra);
  b.adopt(rb);
  return { a: ra.report, b: rb.report };
}
