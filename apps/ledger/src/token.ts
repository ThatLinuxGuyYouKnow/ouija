/**
 * Copy/paste fallback for when sound is not working, and the default for big
 * logs: a token carries the sender's whole log, compressed (see `@ouija/sync`
 * tokens), plus their key and name. Unlike sound it does not send only what
 * is missing, because no heads were exchanged first.
 *
 * Flow for two phones: A copies a token, B pastes it (B now holds A's log and
 * counter-signs A's newest entry), B copies a token back, A pastes it (A
 * counter-signs B's) and copies once more so B receives A's checkpoint.
 */
import { fullMessage, decodeToken, encodeToken, TokenError, type Message } from "@ouija/sync";
import { TokenChunkAssembler, tokenChunks } from "@ouija/transports";
import { HEX_ID, type Entry, type Hex, type Store } from "@ouija/core";
import { accept, findings, sealPeer, type SyncReport } from "./report.js";
import type { Party } from "./sync.js";

interface LedgerToken {
  from: { key: Hex; name: string };
}

function withSender(me: Party): Message {
  return { ...fullMessage(me.store), from: { key: me.identity.id, name: me.name } } as Message;
}

/** One token for the whole log. */
export function offerToken(me: Party): string {
  return encodeToken(withSender(me));
}

/** The same token cut into pieces of at most `maxChars` characters, for chat apps with message limits. */
export function offerChunks(me: Party, maxChars: number): string[] {
  return tokenChunks(withSender(me), maxChars);
}

/** Accepts a whole token, or chunks one at a time in any order. Returns null until the last chunk is in. */
export class TokenReader {
  private readonly chunks = new TokenChunkAssembler();
  add(text: string): Message | null {
    const t = text.trim();
    return t.startsWith("OUIJA-CHUNK") ? this.chunks.add(t) : decodeToken(t);
  }
}

function sender(msg: Message): { key: Hex; name: string } {
  const from = (msg as unknown as Partial<LedgerToken>).from;
  if (!from || typeof from.key !== "string" || !HEX_ID.test(from.key) || typeof from.name !== "string") {
    throw new TokenError("this token does not come from the ledger app");
  }
  return { key: from.key, name: from.name.slice(0, 24) };
}

/** Merges a decoded token into my log, counter-signs the sender's newest entry, and reports. */
export function importToken(me: Party, msg: Message, bytes = 0): { store: Store; report: SyncReport } {
  if (msg.type !== "full") throw new TokenError("expected a full-log token");
  const peer = sender(msg);
  if (peer.key === me.identity.id) throw new TokenError("that token is your own");
  const entries: Entry[] = Array.isArray(msg.entries) ? msg.entries : [];
  const got = accept(me.store, entries, me.cache);
  const sealed = sealPeer(got.store, me.identity, peer.key, me.now());
  const report: SyncReport = {
    peer,
    added: got.added,
    findings: findings(sealed.store, got.rejected, me.cache),
    checkpoints: sealed.entry ? [sealed.entry.id] : [],
    counterSigned: entries
      .filter((e) => e.kind === "checkpoint" && e.author === peer.key && me.identity.id in (e.deps ?? {}) && sealed.store.entries.has(e.id))
      .map((e) => e.id),
    bytesSent: 0,
    bytesReceived: bytes,
    at: me.now(),
  };
  return { store: sealed.store, report };
}
