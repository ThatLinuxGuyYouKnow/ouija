import type { Entry, Store } from "@ouija/core";
import { summarize, type Summary } from "./summary.js";

/**
 * Protocol version carried on every message. A peer that does not recognize
 * the version a message claims rejects it outright (R1.3) rather than
 * guessing at a compatible interpretation.
 */
export const PROTOCOL_VERSION = 1;

/** "Here is what I have." Sent first so the peer can compute a minimal delta. */
export interface SummaryMessage {
  v: typeof PROTOCOL_VERSION;
  type: "summary";
  summary: Summary;
}

/** "Here is what you are missing, as far as I can tell from your summary." */
export interface DeltaMessage {
  v: typeof PROTOCOL_VERSION;
  type: "delta";
  entries: Entry[];
}

/**
 * One-shot fallback: every entry in the sender's store, no summary exchange
 * needed first. Useful for the first sync ever (nothing to summarize
 * against) or any time round-tripping a summary isn't worth it.
 */
export interface FullMessage {
  v: typeof PROTOCOL_VERSION;
  type: "full";
  entries: Entry[];
}

export type Message = SummaryMessage | DeltaMessage | FullMessage;

export function summaryMessage(store: Store): SummaryMessage {
  return { v: PROTOCOL_VERSION, type: "summary", summary: summarize(store) };
}

export function deltaMessage(entries: Entry[]): DeltaMessage {
  return { v: PROTOCOL_VERSION, type: "delta", entries };
}

export function fullMessage(store: Store): FullMessage {
  return { v: PROTOCOL_VERSION, type: "full", entries: [...store.entries.values()] };
}

/** Thrown for a message whose `v` this build of the protocol does not recognize (R1.3). */
export class UnsupportedVersionError extends Error {
  constructor(public readonly version: unknown) {
    super(`unsupported protocol version: ${JSON.stringify(version)}`);
    this.name = "UnsupportedVersionError";
  }
}

/** Narrows an arbitrary decoded value to a `Message`, or throws a clear, typed error. Never silently coerces. */
export function assertMessage(value: unknown): Message {
  if (typeof value !== "object" || value === null) throw new TypeError("message must be an object");
  const v = (value as { v?: unknown }).v;
  if (v !== PROTOCOL_VERSION) throw new UnsupportedVersionError(v);
  const type = (value as { type?: unknown }).type;
  if (type !== "summary" && type !== "delta" && type !== "full") {
    throw new TypeError(`unknown message type: ${JSON.stringify(type)}`);
  }
  return value as Message;
}
