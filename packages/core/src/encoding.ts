/**
 * Canonical, deterministic encoding. The only bytes ever hashed or signed.
 *
 * Value = null | uint | string | bytes | Value[] | { [key: string]: Value }
 * Wire: tag byte, then
 *   0 null
 *   1 uint     varint
 *   2 bytes    varint length, raw
 *   3 string   varint length, utf8
 *   4 array    varint count, items
 *   5 map      varint count, (string key, value) pairs, keys sorted by utf8 bytes, unique
 * Varints are LEB128 and must be minimal. No floats, no negatives.
 */

export type Value = null | number | string | Uint8Array | Value[] | { [key: string]: Value };

export class DecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DecodeError";
  }
}

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });

function pushVarint(out: number[], n: number): void {
  if (!Number.isSafeInteger(n) || n < 0) throw new TypeError(`not a uint: ${n}`);
  while (n >= 0x80) {
    out.push((n % 0x80) | 0x80);
    n = Math.floor(n / 0x80);
  }
  out.push(n);
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = a[i]! - b[i]!;
    if (d !== 0) return d;
  }
  return a.length - b.length;
}

function write(out: number[], v: Value): void {
  if (v === null) {
    out.push(0);
  } else if (typeof v === "number") {
    out.push(1);
    pushVarint(out, v);
  } else if (typeof v === "string") {
    const b = enc.encode(v);
    out.push(3);
    pushVarint(out, b.length);
    for (const x of b) out.push(x);
  } else if (v instanceof Uint8Array) {
    out.push(2);
    pushVarint(out, v.length);
    for (const x of v) out.push(x);
  } else if (Array.isArray(v)) {
    out.push(4);
    pushVarint(out, v.length);
    for (const item of v) write(out, item);
  } else if (typeof v === "object") {
    const keys = Object.keys(v).map((k) => ({ k, b: enc.encode(k) }));
    keys.sort((x, y) => compareBytes(x.b, y.b));
    out.push(5);
    pushVarint(out, keys.length);
    for (const { k } of keys) {
      write(out, k);
      write(out, v[k]!);
    }
  } else {
    throw new TypeError(`unencodable value: ${String(v)}`);
  }
}

export function encode(v: Value): Uint8Array {
  const out: number[] = [];
  write(out, v);
  return Uint8Array.from(out);
}

class Reader {
  pos = 0;
  constructor(readonly buf: Uint8Array) {}

  byte(): number {
    if (this.pos >= this.buf.length) throw new DecodeError("unexpected end");
    return this.buf[this.pos++]!;
  }

  varint(): number {
    let result = 0;
    let mul = 1;
    for (let i = 0; ; i++) {
      const b = this.byte();
      result += (b & 0x7f) * mul;
      if (!Number.isSafeInteger(result)) throw new DecodeError("varint overflow");
      if ((b & 0x80) === 0) {
        if (b === 0 && i > 0) throw new DecodeError("non-minimal varint");
        return result;
      }
      mul *= 0x80;
    }
  }

  take(n: number): Uint8Array {
    if (n > this.buf.length - this.pos) throw new DecodeError("unexpected end");
    const s = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return s;
  }
}

function readString(r: Reader): string {
  const len = r.varint();
  try {
    return dec.decode(r.take(len));
  } catch (e) {
    if (e instanceof DecodeError) throw e;
    throw new DecodeError("invalid utf8");
  }
}

function read(r: Reader, depth: number): Value {
  if (depth > 64) throw new DecodeError("too deep");
  const tag = r.byte();
  switch (tag) {
    case 0:
      return null;
    case 1:
      return r.varint();
    case 2:
      return r.take(r.varint()).slice();
    case 3:
      return readString(r);
    case 4: {
      const n = r.varint();
      const arr: Value[] = [];
      for (let i = 0; i < n; i++) arr.push(read(r, depth + 1));
      return arr;
    }
    case 5: {
      const n = r.varint();
      const obj: { [key: string]: Value } = {};
      let prev: Uint8Array | null = null;
      for (let i = 0; i < n; i++) {
        if (r.byte() !== 3) throw new DecodeError("map key must be string");
        const k = readString(r);
        const kb = enc.encode(k);
        if (prev && compareBytes(prev, kb) >= 0) throw new DecodeError("map keys unsorted or duplicate");
        prev = kb;
        Object.defineProperty(obj, k, { value: read(r, depth + 1), enumerable: true, writable: true, configurable: true });
      }
      return obj;
    }
    default:
      throw new DecodeError(`unknown tag ${tag}`);
  }
}

/** Strict decode: rejects trailing bytes and anything encode() would not produce. */
export function decode(buf: Uint8Array): Value {
  const r = new Reader(buf);
  const v = read(r, 0);
  if (r.pos !== buf.length) throw new DecodeError("trailing bytes");
  return v;
}
