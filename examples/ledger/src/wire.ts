/**
 * Compact byte format for sending entries and heads over a ~100 bit/s sound
 * link, where every byte costs about 80 ms. Not canonical: ids are never sent
 * (the receiver recomputes `id` from the content), so an entry altered in
 * transit or at rest gets a different id, the signature no longer fits, and
 * `merge` rejects it.
 *
 * Entries (sorted by author, seq):
 *   varint nAuthors | author key x32 each | varint nEntries | entry...
 *   entry = authorIdx | seq | [prevFlag if seq>0: 1 = 32 bytes follow, 2 = previous entry in this message]
 *         | nDeps | (authorIdx, id x32)... | kindCode [| kind string] | bodyLen | body | wall | counter | sig x64
 * Every number is a varint. Authors are listed once per message, not per entry.
 *
 * Hello (heads): my key x32 | name | nAuthors | (author prefix x8, seq, nIds, id prefix x8...)...
 * Prefixes are only used to pick what to send; everything received is verified in full.
 */
import {
  bytesToHex,
  computeId,
  hexToBytes,
  type Entry,
  type Hex,
  type Store,
} from "@ouija/core";
import { summarize, type Summary } from "@ouija/sync";
import { ByteReader, ByteWriter } from "@ouija/transports";

export class WireError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WireError";
  }
}

const KINDS = ["", "claim", "ack", "dispute", "checkpoint"];
const PREFIX = 8;
class Out extends ByteWriter {
  hex(h: Hex, len?: number): void {
    const b = hexToBytes(h);
    this.raw(len === undefined ? b : b.subarray(0, len));
  }
}

export class In extends ByteReader {
  constructor(buf: Uint8Array) {
    super(buf, (message) => new WireError(message));
  }
  hex(n: number): Hex {
    return bytesToHex(this.take(n));
  }
}

function writeEntries(o: Out, entries: Entry[]): void {
  const sorted = [...entries].sort((a, b) => (a.author < b.author ? -1 : a.author > b.author ? 1 : a.seq - b.seq));
  const table: Hex[] = [];
  const idx = (a: Hex): number => {
    let i = table.indexOf(a);
    if (i < 0) i = table.push(a) - 1;
    return i;
  };
  for (const e of sorted) {
    idx(e.author);
    for (const a of Object.keys(e.deps).sort()) idx(a);
  }
  o.varint(table.length);
  for (const a of table) o.hex(a);
  o.varint(sorted.length);
  const lastOf = new Map<Hex, { seq: number; id: Hex }>();
  for (const e of sorted) {
    o.varint(idx(e.author));
    o.varint(e.seq);
    if (e.seq > 0) {
      const last = lastOf.get(e.author);
      if (last && last.seq === e.seq - 1 && last.id === e.prev) {
        o.bytes.push(2);
      } else {
        o.bytes.push(1);
        o.hex(e.prev ?? "00".repeat(32));
      }
    }
    const deps = Object.keys(e.deps).sort();
    o.varint(deps.length);
    for (const a of deps) {
      o.varint(idx(a));
      o.hex(e.deps[a]!);
    }
    const code = KINDS.indexOf(e.kind);
    if (code > 0) {
      o.varint(code);
    } else {
      o.varint(0);
      o.string(e.kind);
    }
    o.varint(e.body.length);
    o.raw(e.body);
    o.varint(e.hlc.wall);
    o.varint(e.hlc.counter);
    o.hex(e.sig);
    lastOf.set(e.author, { seq: e.seq, id: e.id });
  }
}

function readEntries(r: In): Entry[] {
  const table: Hex[] = [];
  for (let i = r.count(); i > 0; i--) table.push(r.hex(32));
  const author = (): Hex => {
    const a = table[r.varint()];
    if (a === undefined) throw new WireError("author index out of range");
    return a;
  };
  const out: Entry[] = [];
  const lastOf = new Map<Hex, { seq: number; id: Hex }>();
  for (let n = r.count(); n > 0; n--) {
    const a = author();
    const seq = r.varint();
    let prev: Hex | null = null;
    if (seq > 0) {
      const flag = r.byte();
      if (flag === 1) {
        prev = r.hex(32);
      } else if (flag === 2) {
        const last = lastOf.get(a);
        if (!last || last.seq !== seq - 1) throw new WireError("prev points outside the message");
        prev = last.id;
      } else {
        throw new WireError("bad prev flag");
      }
    }
    const deps: Record<Hex, Hex> = {};
    for (let d = r.count(); d > 0; d--) {
      const da = author();
      if (da in deps) throw new WireError("duplicate dep");
      deps[da] = r.hex(32);
    }
    const code = r.varint();
    let kind: string;
    if (code === 0) kind = r.string();
    else if (code < KINDS.length) kind = KINDS[code]!;
    else throw new WireError("unknown kind code");
    const body = r.take(r.varint());
    const wall = r.varint();
    const counter = r.varint();
    const sig = r.hex(64);
    const unsigned = { author: a, seq, prev, deps, kind, body, hlc: { wall, counter } };
    const id = computeId(unsigned);
    out.push({ ...unsigned, id, sig });
    lastOf.set(a, { seq, id });
  }
  return out;
}

export function encodeEntries(entries: Entry[]): Uint8Array {
  const o = new Out();
  writeEntries(o, entries);
  return o.done();
}

/** Throws WireError on anything malformed. The entries are NOT verified. */
export function decodeEntries(bytes: Uint8Array): Entry[] {
  const r = new In(bytes);
  const out = readEntries(r);
  if (!r.done) throw new WireError("trailing bytes");
  return out;
}

export interface Hello {
  /** The sender's own key. */
  me: Hex;
  /** Display name. Not authenticated; the key is the identity. */
  name: string;
  summary: CompactSummary;
}

/** `summarize` with author keys and head ids cut to 8 bytes. */
export type CompactSummary = { author: Hex; seq: number; ids: Hex[] }[];

/**
 * The entries whose whole chain back to seq 0 is present. A head only claims
 * what sits below it, so an entry stranded above a hole (its predecessor was
 * refused) must not count: leaving it out makes the peer send that author's
 * entries again and fills the hole.
 */
function contiguous(store: Store): Store {
  const kept = new Map<Hex, Entry>();
  const bySeq = [...store.entries.values()].sort((a, b) => a.seq - b.seq);
  for (const e of bySeq) {
    if (e.seq === 0 ? e.prev === null : e.prev !== null && kept.get(e.prev)?.author === e.author && kept.get(e.prev)?.seq === e.seq - 1) kept.set(e.id, e);
  }
  return { entries: kept };
}

export function compactSummary(store: Store): CompactSummary {
  return Object.entries(summarize(contiguous(store))).map(([author, s]) => ({
    author: author.slice(0, PREFIX * 2),
    seq: s.seq,
    ids: s.ids.map((i) => i.slice(0, PREFIX * 2)),
  }));
}

/**
 * Turns what a peer sent into a full `Summary` against *my* store: each
 * prefix is matched to the authors and ids I hold. Authors I have never heard
 * of are dropped (I have nothing to send for them). An id I do not hold at the
 * peer's seq stays out of the list, so I send my own entry at that seq.
 */
export function expandSummary(store: Store, compact: CompactSummary): Summary {
  const mine = summarize(store);
  const out: Summary = {};
  for (const c of compact) {
    for (const author of Object.keys(mine)) {
      if (!author.startsWith(c.author)) continue;
      const have = [...store.entries.values()].filter((e) => e.author === author && e.seq === c.seq);
      out[author] = { seq: c.seq, ids: have.filter((e) => c.ids.some((p) => e.id.startsWith(p))).map((e) => e.id).sort() };
    }
  }
  return out;
}

function writeHello(o: Out, h: Hello): void {
  o.hex(h.me, 32);
  o.string(h.name);
  o.varint(h.summary.length);
  for (const s of h.summary) {
    o.hex(s.author, PREFIX);
    o.varint(s.seq);
    o.varint(s.ids.length);
    for (const i of s.ids) o.hex(i, PREFIX);
  }
}

function readHello(r: In): Hello {
  const me = r.hex(32);
  const name = r.string();
  const summary: CompactSummary = [];
  for (let n = r.count(); n > 0; n--) {
    const author = r.hex(PREFIX);
    const seq = r.varint();
    const ids: Hex[] = [];
    for (let k = r.count(); k > 0; k--) ids.push(r.hex(PREFIX));
    summary.push({ author, seq, ids });
  }
  return { me, name, summary };
}

export function encodeHello(h: Hello): Uint8Array {
  const o = new Out();
  writeHello(o, h);
  return o.done();
}

export function decodeHello(bytes: Uint8Array): Hello {
  const r = new In(bytes);
  const h = readHello(r);
  if (!r.done) throw new WireError("trailing bytes");
  return h;
}

/** Hello followed by the entries the sender thinks the receiver lacks. */
export function encodeReply(h: Hello, entries: Entry[]): Uint8Array {
  const o = new Out();
  writeHello(o, h);
  writeEntries(o, entries);
  return o.done();
}

export function decodeReply(bytes: Uint8Array): { hello: Hello; entries: Entry[] } {
  const r = new In(bytes);
  const hello = readHello(r);
  const entries = readEntries(r);
  if (!r.done) throw new WireError("trailing bytes");
  return { hello, entries };
}
