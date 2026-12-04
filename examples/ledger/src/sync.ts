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
import { chainOf, type Entry, type Evidence, type Hex, type Identity, type Store, type VerifyCache } from "@ouija/core";
import { delta } from "@ouija/sync";
import type { SoundLink } from "@ouija/transports";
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
  type CompactSummary,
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

/**
 * What I owe the peer: what `delta` says is missing, plus my own newest
 * entries when the peer has seen further along my chain than I hold. An
 * honest phone is never behind the peer's view of its own log, so that means
 * a lost backup or a rewritten log, and the peer needs to see my head to be
 * able to tell. Costs nothing in the normal case.
 */
function owedTo(mine: Store, known: Store, me: Hex, theirs: CompactSummary): Entry[] {
  const out = new Map(delta(known, expandSummary(known, theirs)).map((e) => [e.id, e] as const));
  const ahead = theirs.find((c) => me.startsWith(c.author));
  const mineChain = chainOf(mine, me);
  const head = mineChain[mineChain.length - 1];
  if (ahead && head && ahead.seq > head.seq) for (const e of mineChain) if (e.seq === head.seq) out.set(e.id, e);
  return [...out.values()];
}

const helloOf = (p: Party, store: Store): Hello => ({ me: p.identity.id, name: p.name, summary: compactSummary(store) });

/**
 * Steps 1 to 3: swap heads, then each side sends only what the other lacks.
 * My own log is re-verified first: an entry that no longer matches its
 * signature (edited in storage) is refused, reported, and left out of my
 * heads, so the other side sends me the genuine copy again.
 */
export async function exchange(role: Role, link: SoundLink, me: Party): Promise<Exchanged> {
  const own = accept(me.store, [], me.cache);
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
    await send(1, encodeHello(helloOf(me, own.store)));
    const { hello, entries } = decodeReply(await hear(2));
    const got = accept(own.store, entries, me.cache);
    const owed = owedTo(own.store, got.store, me.identity.id, hello.summary);
    await send(3, encodeEntries(owed));
    return { store: got.store, peer: { key: hello.me, name: hello.name }, added: got.added, rejected: [...own.rejected, ...got.rejected], bytesSent, bytesReceived };
  }
  const theirs = decodeHello(await hear(1));
  const owed = owedTo(own.store, own.store, me.identity.id, theirs.summary);
  await send(2, encodeReply(helloOf(me, own.store), owed));
  const got = accept(own.store, decodeEntries(await hear(3)), me.cache);
  return { store: got.store, peer: { key: theirs.me, name: theirs.name }, added: got.added, rejected: [...own.rejected, ...got.rejected], bytesSent, bytesReceived };
}

/**
 * Steps 4 and 5: each side signs the newest real entry of the other's (decided
 * from the store both now share, before either checkpoint is sent) and sends
 * that one entry. See `sealPeer` for when nothing is written.
 */
export async function seal(role: Role, link: SoundLink, me: Party, ex: Exchanged): Promise<{ store: Store; mine: Entry | null; theirs: Entry[]; rejected: Evidence[]; bytesSent: number; bytesReceived: number }> {
  const s = sealPeer(ex.store, me.identity, ex.peer.key, me.now());
  let store = s.store;
  let bytesSent = 0;
  let bytesReceived = 0;
  let theirs: Entry[] = [];
  const rejected: Evidence[] = [];
  const take = async (blob: number) => {
    const b = await link.receive(blob);
    bytesReceived += b.length;
    const entries = decodeEntries(b);
    const got = accept(store, entries, me.cache);
    store = got.store;
    rejected.push(...got.rejected);
    theirs = entries.filter((e) => store.entries.has(e.id));
  };
  const give = async (blob: number) => {
    const bytes = encodeEntries(s.entry ? [s.entry] : []);
    bytesSent += bytes.length;
    await link.send(blob, bytes);
  };
  if (role === "initiator") {
    await give(4);
    await take(5);
  } else {
    await take(4);
    await give(5);
  }
  return { store, mine: s.entry, theirs, rejected, bytesSent, bytesReceived };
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
