/**
 * App logic for the template: a shared list of signed notes.
 * This is the file to replace. Everything it uses comes from the three packages:
 *   @ouija/core       signed, hash-linked per-author logs and merge
 *   @ouija/sync       the token codec
 * To add transports (animated QR, sound), see examples/ and packages/transports.
 */
import { append, createIdentity, emptyStore, merge, verifyStore, type Entry, type Evidence, type Hex, type Identity, type Store } from "@ouija/core";
import { decodeToken, encodeToken, fullMessage } from "@ouija/sync";

/** Your entry `kind`. "checkpoint" is reserved by the core. */
export const NOTE = "note";

export interface Note {
  id: Hex;
  author: Hex;
  text: string;
  wall: number;
}

export const identityFromSeed = (seed: Uint8Array): Identity => createIdentity(seed);
export { emptyStore };

/** Appends a note by `me`. `wall` is informational time in ms, passed in so this stays pure. */
export function addNote(store: Store, me: Identity, text: string, wall: number): Store {
  const body = new TextEncoder().encode(text);
  return append(store, me, { kind: NOTE, body, hlc: { wall, counter: 0 } }).store;
}

/** All notes, oldest first (informational clock, ties by id). */
export function listNotes(store: Store): Note[] {
  const dec = new TextDecoder();
  return [...store.entries.values()]
    .filter((e: Entry) => e.kind === NOTE)
    .map((e) => ({ id: e.id, author: e.author, text: dec.decode(e.body), wall: e.hlc.wall }))
    .sort((a, b) => a.wall - b.wall || (a.id < b.id ? -1 : 1));
}

/** The whole log as a copy/paste token. */
export const offer = (store: Store): string => encodeToken(fullMessage(store));

/** Merges a pasted token. Invalid entries are refused and returned as evidence; forks show up in `problems`. */
export function receive(store: Store, token: string): { store: Store; rejected: Evidence[]; problems: Evidence[] } {
  const msg = decodeToken(token.trim());
  if (msg.type !== "full") throw new Error("expected a full-log token");
  const theirs: Store = { entries: new Map(msg.entries.map((e: Entry) => [e.id, e])) };
  const r = merge(store, theirs);
  return { store: r.store, rejected: r.rejected, problems: verifyStore(r.store) };
}
