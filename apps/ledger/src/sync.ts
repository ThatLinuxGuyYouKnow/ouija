/**
 * Two phones sync over a `SoundLink`. One side initiates, the other answers.
 *
 *   1  initiator -> responder   hello (my key, name, heads)                ~50 bytes
 *   2  responder -> initiator   hello + entries the initiator lacks
 *   3  initiator -> responder   entries the responder lacks
 *   4  initiator -> responder   my checkpoint of your head   (seal)
 *   5  responder -> initiator   your checkpoint of my head   (seal)
 *
 * Only what is missing is sent. A typical session (one claim, one ack, two
 * checkpoints) is a few hundred bytes in all.
 * The ledger layer never touches audio: it uses `SoundLink`, which uses any `Transport`.
 */
import { type Entry, type Evidence, type Hex, type Identity, type Store, type VerifyCache } from "@ouija/core";
import { delta } from "@ouija/sync";
import type { SoundLink } from "./link.js";
import { accept, findings, sealPeer, type SyncReport } from "./report.js";
import {
  compactSummary,
  decodeEntries,
  decodeHello,
  decodeReply,
  encodeEntries,
  encodeHello,
  encodeReply,
  expandSummary,
  type Hello,
} from "./wire.js";

export interface Party {
  identity: Identity;
  name: string;
  store: Store;
  /** Wall clock in ms. Informational only. */
  now: () => number;
  cache?: VerifyCache;
}

export interface Exchanged {
  store: Store;
  peer: { key: Hex; name: string };
  added: number;
  rejected: Evidence[];
  bytesSent: number;
  bytesReceived: number;
}

export type Role = "initiator" | "responder";

const helloOf = (p: Party): Hello => ({ me: p.identity.id, name: p.name, summary: compactSummary(p.store) });

/** Steps 1 to 3: swap heads, then each side sends only what the other lacks. */
export async function exchange(role: Role, link: SoundLink, me: Party): Promise<Exchanged> {
  let bytesSent = 0;
  let bytesReceived = 0;
  const send = async (blob: number, bytes: Uint8Array) => {
    bytesSent += bytes.length;
    await link.send(blob, bytes);
  };
  const hear = async (blob: number) => {
    const b = await link.receive(blob);
    bytesReceived += b.length;
    return b;
  };

  if (role === "initiator") {
    await send(1, encodeHello(helloOf(me)));
    const { hello, entries } = decodeReply(await hear(2));
    const got = accept(me.store, entries, me.cache);
    const owed = delta(got.store, expandSummary(got.store, hello.summary));
    await send(3, encodeEntries(owed));
    return { store: got.store, peer: { key: hello.me, name: hello.name }, added: got.added, rejected: got.rejected, bytesSent, bytesReceived };
  }
  const theirs = decodeHello(await hear(1));
  const owed = delta(me.store, expandSummary(me.store, theirs.summary));
  await send(2, encodeReply(helloOf(me), owed));
  const got = accept(me.store, decodeEntries(await hear(3)), me.cache);
  return { store: got.store, peer: { key: theirs.me, name: theirs.name }, added: got.added, rejected: got.rejected, bytesSent, bytesReceived };
}

/**
 * Steps 4 and 5: each side signs the other's head and sends that one entry.
 * The responder signs after it has received the initiator's checkpoint, so
 * the responder's checkpoint covers the initiator's whole log including it.
 */
export async function seal(role: Role, link: SoundLink, me: Party, ex: Exchanged): Promise<{ store: Store; mine: Entry | null; theirs: Entry[]; rejected: Evidence[]; bytesSent: number; bytesReceived: number }> {
  let store = ex.store;
  let bytesSent = 0;
  let bytesReceived = 0;
  let mine: Entry | null = null;
  let theirs: Entry[] = [];
  const rejected: Evidence[] = [];
  const take = async (blob: number) => {
    const b = await link.receive(blob);
    bytesReceived += b.length;
    const entries = decodeEntries(b);
    const got = accept(store, entries, me.cache);
    store = got.store;
    rejected.push(...got.rejected);
    return entries;
  };
  const give = async (blob: number) => {
    const s = sealPeer(store, me.identity, ex.peer.key, me.now());
    store = s.store;
    mine = s.entry;
    const bytes = encodeEntries(s.entry ? [s.entry] : []);
    bytesSent += bytes.length;
    await link.send(blob, bytes);
  };
  if (role === "initiator") {
    await give(4);
    theirs = await take(5);
  } else {
    theirs = await take(4);
    await give(5);
  }
  return { store, mine, theirs: theirs.filter((e) => store.entries.has(e.id)), rejected, bytesSent, bytesReceived };
}

/** A whole sync, report included. The caller adopts `store` and keeps `report`. */
export async function soundSync(role: Role, link: SoundLink, me: Party): Promise<{ store: Store; report: SyncReport }> {
  const ex = await exchange(role, link, me);
  const sealed = await seal(role, link, me, ex);
  const found = findings(sealed.store, [...ex.rejected, ...sealed.rejected], me.cache);
  const report: SyncReport = {
    peer: ex.peer,
    added: ex.added + sealed.theirs.length,
    findings: found,
    checkpoints: sealed.mine ? [sealed.mine.id] : [],
    counterSigned: sealed.theirs.filter((e) => e.kind === "checkpoint" && e.author === ex.peer.key && me.identity.id in e.deps).map((e) => e.id),
    bytesSent: ex.bytesSent + sealed.bytesSent,
    bytesReceived: ex.bytesReceived + sealed.bytesReceived,
    at: me.now(),
  };
  return { store: sealed.store, report };
}
