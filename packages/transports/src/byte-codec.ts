/**
 * Byte writer and reader with LEB128 varints and length-prefixed text, for compact wire formats.
 * No knowledge of entries or keys: apps add their own field types on top.
 */
const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });

export class ByteWriter {
  readonly bytes: number[] = [];
  varint(n: number): void {
    if (!Number.isSafeInteger(n) || n < 0) throw new RangeError("varint must be a non-negative safe integer");
    while (n >= 0x80) {
      this.bytes.push((n % 0x80) | 0x80);
      n = Math.floor(n / 0x80);
    }
    this.bytes.push(n);
  }
  raw(b: Uint8Array): void {
    for (const x of b) this.bytes.push(x);
  }
  string(s: string): void {
    const b = enc.encode(s);
    this.varint(b.length);
    this.raw(b);
  }
  done(): Uint8Array {
    return Uint8Array.from(this.bytes);
  }
}

export class ByteReader {
  pos = 0;
  /** `fail` builds the error thrown for malformed input, so an app can keep its own error type. */
  constructor(
    readonly buf: Uint8Array,
    private readonly fail: (message: string) => Error = (m) => new Error(m),
  ) {}
  byte(): number {
    if (this.pos >= this.buf.length) throw this.fail("unexpected end");
    return this.buf[this.pos++]!;
  }
  varint(): number {
    let result = 0;
    let mul = 1;
    for (;;) {
      const b = this.byte();
      result += (b & 0x7f) * mul;
      if (!Number.isSafeInteger(result)) throw this.fail("number too large");
      if ((b & 0x80) === 0) return result;
      mul *= 0x80;
    }
  }
  take(n: number): Uint8Array {
    if (n > this.buf.length - this.pos) throw this.fail("unexpected end");
    const s = this.buf.slice(this.pos, this.pos + n);
    this.pos += n;
    return s;
  }
  string(): string {
    const bytes = this.take(this.varint());
    try {
      return dec.decode(bytes);
    } catch {
      throw this.fail("invalid text");
    }
  }
  /** A count that must fit in what is left of the buffer (each item takes at least one byte). */
  count(): number {
    const n = this.varint();
    if (n > this.buf.length - this.pos) throw this.fail("count larger than message");
    return n;
  }
  get done(): boolean {
    return this.pos === this.buf.length;
  }
}
