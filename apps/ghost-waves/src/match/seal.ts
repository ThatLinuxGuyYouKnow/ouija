/**
 * Final counter-signed checkpoints. When a match is finished, each player signs
 * the other's current head. That ties each player's log to what the other had
 * seen, so a later rewrite of an earlier run shows up as `contradicts-checkpoint`.
 * It says nothing about real-world time.
 */
import { checkpoint, headOf, type Entry, type Hex, type Hlc, type Identity, type Store } from "@ouija/core";
import { deriveMatch } from "./derive.js";

export class SealError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SealError";
  }
}

/**
 * Appends `identity`'s checkpoint over the opponent's head. Throws SealError if the match is
 * not finished or `identity` is not a player. Calling it again after sealing returns the
 * store unchanged.
 */
export function sealMatch(store: Store, identity: Identity, matchId: Hex, hlc: Hlc): { store: Store; entry: Entry } {
  const view = deriveMatch(store, matchId);
  if (view.openRound < view.rounds || !view.guest) throw new SealError("the match is not finished");
  const i = identity.id === view.host ? 0 : identity.id === view.guest ? 1 : null;
  if (i === null) throw new SealError("only a player can seal the match");
  const existing = view.seals[i];
  if (existing) return { store, entry: store.entries.get(existing.id)! };
  const opponent = i === 0 ? view.guest : view.host;
  const head = headOf(store, opponent);
  if (!head) throw new SealError("opponent has no entries");
  return checkpoint(store, identity, head.id, hlc);
}
