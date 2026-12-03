/**
 * Copy/paste exchange. A token carries the sender's own chain (every entry they
 * authored), optionally minus what they already sent. Own-chain-only keeps tokens
 * small and means a sender never vouches for anyone else's entries. The whole chain,
 * not just one match, is sent so prev links stay unbroken at the receiver.
 *
 * Importing is just core's `merge`: bad ids and signatures are refused and
 * reported, and nothing about the result depends on token order.
 */
import { merge, storeOf, type Evidence, type Hex, type Store, type VerifyCache } from "@ouija/core";
import { TokenChunkAssembler, TokenChunkError, tokenChunks } from "@ouija/transports";
import { TokenError, decodeToken, deltaMessage, encodeToken, fullMessage, type Message } from "@ouija/sync";

/** Longest pasted text we will even try to decode. Guards against inflate bombs. */
export const MAX_TOKEN_CHARS = 200_000;
export const MAX_TOKEN_ENTRIES = 2_000;

export class ExchangeError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ExchangeError";
  }
}

function ownEntries(store: Store, me: Hex, alreadySent?: Store) {
  return [...store.entries.values()]
    .filter((e) => e.author === me && !alreadySent?.entries.has(e.id))
    .sort((a, b) => a.seq - b.seq || (a.id < b.id ? -1 : 1));
}

/** The message for `me`'s entries that `alreadySent` lacks. Empty `alreadySent` sends the full chain. */
export function exportMessage(store: Store, me: Hex, alreadySent?: Store): Message {
  return alreadySent ? deltaMessage(ownEntries(store, me, alreadySent)) : fullMessage(storeOf(ownEntries(store, me)));
}

export function exportToken(store: Store, me: Hex, alreadySent?: Store): string {
  return encodeToken(exportMessage(store, me, alreadySent));
}

/** The same message split into pieces of at most `maxChars`, for channels with a size limit. */
export function exportChunks(store: Store, me: Hex, maxChars: number, alreadySent?: Store): string[] {
  return tokenChunks(exportMessage(store, me, alreadySent), maxChars);
}

export interface ImportResult {
  readonly store: Store;
  /** Ids newly added to the store, sorted. */
  readonly added: readonly Hex[];
  /** Entries refused by core (bad id or signature), as evidence. */
  readonly rejected: readonly Evidence[];
}

export function importMessage(store: Store, msg: Message, cache?: VerifyCache): ImportResult {
  if (msg.type === "summary") throw new ExchangeError("a summary token carries no entries");
  try {
    if (!Array.isArray(msg.entries) || msg.entries.length > MAX_TOKEN_ENTRIES) throw new ExchangeError("token holds too many or no entries");
    const merged = merge(store, storeOf(msg.entries), cache);
    const added = [...merged.store.entries.keys()].filter((id) => !store.entries.has(id)).sort();
    return { store: merged.store, added, rejected: merged.rejected };
  } catch (e) {
    if (e instanceof ExchangeError) throw e;
    // Entries of the wrong shape: refuse the token rather than crash.
    throw new ExchangeError("token holds malformed entries", { cause: e });
  }
}

/** Never throws anything but ExchangeError. */
export function importToken(store: Store, text: string, cache?: VerifyCache): ImportResult {
  const trimmed = text.trim();
  if (trimmed.length > MAX_TOKEN_CHARS) throw new ExchangeError("token is too long");
  let msg: Message;
  try {
    msg = decodeToken(trimmed);
  } catch (e) {
    if (e instanceof TokenError) throw new ExchangeError(e.message, { cause: e });
    throw e;
  }
  return importMessage(store, msg, cache);
}

/** Feeds pasted chunks one at a time. Returns the import once the last chunk arrives, else null. */
export class ChunkImporter {
  private readonly assembler = new TokenChunkAssembler();

  add(store: Store, chunk: string, cache?: VerifyCache): ImportResult | null {
    if (chunk.length > MAX_TOKEN_CHARS) throw new ExchangeError("chunk is too long");
    let msg: Message | null;
    try {
      msg = this.assembler.add(chunk.trim());
    } catch (e) {
      if (e instanceof TokenChunkError || e instanceof TokenError) throw new ExchangeError(e.message, { cause: e });
      throw e;
    }
    return msg ? importMessage(store, msg, cache) : null;
  }
}

const LINK_KEY = "t=";

/** A link that carries `token` in its fragment, so opening it imports the token. Fragments are never sent to a server. */
export function tokenLink(base: string, token: string): string {
  return `${base.split("#")[0]}#${LINK_KEY}${token}`;
}

/** The token in a link fragment (`#t=...`), or null. Does not validate the token. */
export function tokenFromHash(hash: string): string | null {
  const h = hash.startsWith("#") ? hash.slice(1) : hash;
  return h.startsWith(LINK_KEY) && h.length > LINK_KEY.length ? h.slice(LINK_KEY.length) : null;
}
