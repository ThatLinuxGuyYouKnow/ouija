/**
 * Acoustic transport: frames travel as sound from one device's speaker to
 * another's microphone. No network, no pairing.
 *
 * Modem: 16-tone MFSK, 4 bits per 40 ms symbol (~100 bit/s). Tones sit on
 * 100 Hz spacing from 1500 Hz, so every tone completes a whole number of
 * cycles per symbol and the receiver can tell them apart with one Goertzel
 * filter each. Wire packet:
 *
 *   preamble (6 fixed symbols) | len u8 | body[len] | crc16(len|body)
 *
 * with `body = msgIdLen u8 | msgId utf8 | index u16 | total u16 | payload`.
 * Everything is pure: samples in, samples out, no audio device. The device
 * lives behind `AcousticIO`, so tests (and `acousticPair`) run without one.
 *
 * Half duplex: a device hears its own speaker, so the transport mutes its
 * receiver while it plays and drops whatever the microphone buffered meanwhile.
 * Two devices talking at once corrupt each other; callers take turns.
 */
import { crc32Hex, type Frame } from "@ouija/sync";
import { TransportClosedError, type Transport } from "./index.js";

const SYMBOL_SEC = 0.04;
const BASE_HZ = 1500;
const STEP_HZ = 100;
const TONES = 16;
const PREAMBLE = [3, 12, 0, 15, 6, 9];
const MAX_BODY = 255;
const MIN_BODY = 5;
const LEAD_SEC = 0.1;
const TAIL_SEC = 0.1;
const AMPLITUDE = 0.8;

const symbolLen = (rate: number): number => Math.round(rate * SYMBOL_SEC);
const crc16 = (bytes: Uint8Array): number => parseInt(crc32Hex(bytes), 16) & 0xffff;

function frameToBody(f: Frame): Uint8Array {
  const id = new TextEncoder().encode(f.msgId);
  if (id.length > 255) throw new RangeError("msgId too long for acoustic transport");
  if (f.index > 0xffff || f.total > 0xffff) throw new RangeError("index/total exceed 16 bits");
  const body = new Uint8Array(1 + id.length + 4 + f.payload.length);
  if (body.length > MAX_BODY) throw new RangeError(`acoustic frame is ${body.length} bytes, max ${MAX_BODY}`);
  body[0] = id.length;
  body.set(id, 1);
  const v = new DataView(body.buffer);
  v.setUint16(1 + id.length, f.index);
  v.setUint16(3 + id.length, f.total);
  body.set(f.payload, 5 + id.length);
  return body;
}

function bodyToFrame(body: Uint8Array): Frame | null {
  const idLen = body[0];
  if (idLen === undefined || body.length < 5 + idLen) return null;
  let msgId: string;
  try {
    msgId = new TextDecoder("utf-8", { fatal: true }).decode(body.subarray(1, 1 + idLen));
  } catch {
    return null;
  }
  const v = new DataView(body.buffer, body.byteOffset, body.byteLength);
  const index = v.getUint16(1 + idLen);
  const total = v.getUint16(3 + idLen);
  if (total < 1 || index >= total) return null;
  return { msgId, index, total, payload: body.slice(5 + idLen) };
}

/** The symbols (0..15) that make up one packet, preamble included. */
function packetSymbols(body: Uint8Array): number[] {
  const inner = new Uint8Array(1 + body.length);
  inner[0] = body.length;
  inner.set(body, 1);
  const crc = crc16(inner);
  const bytes = [...inner, crc >> 8, crc & 0xff];
  const out = [...PREAMBLE];
  for (const b of bytes) out.push(b >> 4, b & 0xf);
  return out;
}

/** Seconds of audio `modulateFrame` produces for a frame (for UI progress and timeouts). */
export function acousticDuration(f: Frame): number {
  const body = frameToBody(f);
  return LEAD_SEC + TAIL_SEC + (PREAMBLE.length + 2 * (body.length + 3)) * SYMBOL_SEC;
}

/** Turns one frame into audio samples at `rate` Hz, mono, in [-1, 1]. */
export function modulateFrame(f: Frame, rate: number): Float32Array {
  const symbols = packetSymbols(frameToBody(f));
  const n = symbolLen(rate);
  const lead = Math.round(rate * LEAD_SEC);
  const tail = Math.round(rate * TAIL_SEC);
  const out = new Float32Array(lead + symbols.length * n + tail);
  const ramp = Math.round(rate * 0.003);
  symbols.forEach((s, i) => {
    const w = (2 * Math.PI * (BASE_HZ + s * STEP_HZ)) / rate;
    const base = lead + i * n;
    for (let k = 0; k < n; k++) {
      const edge = Math.min(k, n - 1 - k);
      const env = edge < ramp ? 0.5 - 0.5 * Math.cos((Math.PI * edge) / ramp) : 1;
      out[base + k] = AMPLITUDE * env * Math.sin(w * k);
    }
  });
  return out;
}

/**
 * Streaming receiver. Feed it microphone blocks of any size; it returns each
 * frame as soon as its last symbol has arrived. Packets that fail the CRC are
 * dropped silently (noise is expected).
 */
export class AcousticDemodulator {
  private buf = new Float32Array(0);
  private pos = 0;
  /** True once `pos` sits exactly on a packet start; later blocks then only wait for the rest of it. */
  private locked = false;
  private readonly n: number;
  private readonly coeff: Float64Array;

  constructor(readonly rate: number) {
    this.n = symbolLen(rate);
    this.coeff = new Float64Array(TONES);
    for (let t = 0; t < TONES; t++) this.coeff[t] = 2 * Math.cos((2 * Math.PI * (BASE_HZ + t * STEP_HZ)) / rate);
  }

  /** Forget buffered audio, e.g. after the device played its own sound. */
  reset(): void {
    this.buf = new Float32Array(0);
    this.pos = 0;
    this.locked = false;
  }

  private power(start: number): Float64Array {
    const out = new Float64Array(TONES);
    const { n, buf } = this;
    for (let t = 0; t < TONES; t++) {
      const c = this.coeff[t]!;
      let s1 = 0;
      let s2 = 0;
      for (let k = 0; k < n; k++) {
        const s0 = buf[start + k]! + c * s1 - s2;
        s2 = s1;
        s1 = s0;
      }
      out[t] = s1 * s1 + s2 * s2 - c * s1 * s2;
    }
    return out;
  }

  private static share(p: Float64Array, tone: number): number {
    let sum = 0;
    for (const x of p) sum += x;
    return sum > 0 ? p[tone]! / sum : 0;
  }

  private preambleScore(start: number): number {
    let score = 0;
    for (let i = 0; i < PREAMBLE.length; i++) score += AcousticDemodulator.share(this.power(start + i * this.n), PREAMBLE[i]!);
    return score / PREAMBLE.length;
  }

  private static nibble(p: Float64Array): number {
    let best = 0;
    for (let t = 1; t < TONES; t++) if (p[t]! > p[best]!) best = t;
    return best;
  }

  push(samples: Float32Array): Frame[] {
    const joined = new Float32Array(this.buf.length - this.pos + samples.length);
    joined.set(this.buf.subarray(this.pos));
    joined.set(samples, this.buf.length - this.pos);
    this.buf = joined;
    this.pos = 0;

    const { n } = this;
    const quarter = Math.max(1, n >> 2);
    const out: Frame[] = [];
    const coarse = PREAMBLE.length * n + n;

    for (;;) {
      if (!this.locked) {
      if (this.pos + n > this.buf.length) break;
      // Stage 1: a loud-enough window dominated by the first preamble tone.
      let rms = 0;
      for (let k = 0; k < n; k++) rms += this.buf[this.pos + k]! ** 2;
      rms = Math.sqrt(rms / n);
      if (rms < 0.005 || AcousticDemodulator.share(this.power(this.pos), PREAMBLE[0]!) < 0.5) {
        this.pos += quarter;
        continue;
      }
      // Stage 2: find the exact start within the next symbol.
      if (this.pos + coarse + n > this.buf.length) break;
      let start = this.pos;
      let best = -1;
      const fine = Math.max(1, n >> 4);
      for (let s = this.pos; s < this.pos + n; s += fine) {
        const sc = this.preambleScore(s);
        if (sc > best) {
          best = sc;
          start = s;
        }
      }
      const tight = Math.max(1, n >> 6);
      for (let s = Math.max(0, start - fine); s <= start + fine; s += tight) {
        if (s + coarse > this.buf.length) break;
        const sc = this.preambleScore(s);
        if (sc > best) {
          best = sc;
          start = s;
        }
      }
      if (best < 0.6) {
        this.pos += quarter;
        continue;
      }
      this.pos = start;
      this.locked = true;
      }
      const start = this.pos;
      // Stage 3: read the length, then the rest, once enough audio has arrived.
      const headerEnd = start + (PREAMBLE.length + 2) * n;
      if (headerEnd > this.buf.length) break;
      const sym = (i: number) => AcousticDemodulator.nibble(this.power(start + i * n));
      const p0 = PREAMBLE.length;
      const len = (sym(p0) << 4) | sym(p0 + 1);
      if (len < MIN_BODY) {
        this.locked = false;
        this.pos = start + n;
        continue;
      }
      const total = p0 + 2 + 2 * (len + 2);
      if (start + total * n > this.buf.length) break;
      const bytes = new Uint8Array(len + 3);
      bytes[0] = len;
      for (let i = 0; i < len + 2; i++) bytes[1 + i] = (sym(p0 + 2 + 2 * i) << 4) | sym(p0 + 3 + 2 * i);
      const inner = bytes.subarray(0, len + 1);
      const crc = (bytes[len + 1]! << 8) | bytes[len + 2]!;
      const f = crc === crc16(inner) ? bodyToFrame(inner.subarray(1)) : null;
      this.locked = false;
      if (f) {
        out.push(f);
        this.pos = start + total * n;
      } else {
        this.pos = start + n;
      }
    }
    return out;
  }
}

/** The audio device, as the transport sees it. Browser: WebAudio. Tests: `acousticPair`. */
export interface AcousticIO {
  sampleRate: number;
  /** Resolves when the speaker has finished playing the samples. */
  play(samples: Float32Array): Promise<void>;
  /** Subscribes to microphone blocks. Returns the unsubscribe function. */
  onSamples(cb: (block: Float32Array) => void): () => void;
}

export class AcousticTransport implements Transport {
  private closed = false;
  private playing = false;
  private chain: Promise<void> = Promise.resolve();
  private readonly queue: Frame[] = [];
  private waiters: Array<(f: Frame | null) => void> = [];
  private readonly demod: AcousticDemodulator;
  private readonly unsubscribe: () => void;

  constructor(private readonly io: AcousticIO) {
    this.demod = new AcousticDemodulator(io.sampleRate);
    this.unsubscribe = io.onSamples((block) => {
      if (this.closed || this.playing) return;
      for (const f of this.demod.push(block)) {
        const w = this.waiters.shift();
        if (w) w(f);
        else this.queue.push(f);
      }
    });
  }

  send(f: Frame): Promise<void> {
    if (this.closed) return Promise.reject(new TransportClosedError());
    let samples: Float32Array;
    try {
      samples = modulateFrame(f, this.io.sampleRate);
    } catch (e) {
      return Promise.reject(e);
    }
    const run = async () => {
      if (this.closed) throw new TransportClosedError();
      this.playing = true;
      try {
        await this.io.play(samples);
      } finally {
        this.demod.reset();
        this.playing = false;
      }
    };
    const result = this.chain.then(run);
    this.chain = result.catch(() => {});
    return result;
  }

  receive(): AsyncIterable<Frame> {
    const self = this;
    return {
      [Symbol.asyncIterator]() {
        return {
          async next(): Promise<IteratorResult<Frame>> {
            if (self.closed && self.queue.length === 0) return { value: undefined, done: true };
            const queued = self.queue.shift();
            if (queued) return { value: queued, done: false };
            const f = await new Promise<Frame | null>((resolve) => self.waiters.push(resolve));
            return f === null ? { value: undefined, done: true } : { value: f, done: false };
          },
        };
      },
    };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.unsubscribe();
    const waiters = this.waiters;
    this.waiters = [];
    for (const w of waiters) w(null);
  }
}

/**
 * Two `AcousticIO`s wired speaker-to-microphone through an in-memory "room".
 * `channel` may alter the samples in flight (noise, attenuation, dropouts).
 * Delivery is in 1024-sample blocks so the streaming path gets exercised.
 */
export function acousticPair(
  opts: { sampleRate?: number; channel?: (samples: Float32Array) => Float32Array } = {},
): [AcousticIO, AcousticIO] {
  const sampleRate = opts.sampleRate ?? 44100;
  const channel = opts.channel ?? ((s) => s);
  const listeners: [Set<(b: Float32Array) => void>, Set<(b: Float32Array) => void>] = [new Set(), new Set()];
  const make = (me: 0 | 1): AcousticIO => ({
    sampleRate,
    async play(samples) {
      const heard = channel(samples);
      await Promise.resolve();
      for (let i = 0; i < heard.length; i += 1024) {
        const block = heard.slice(i, i + 1024);
        for (const cb of [...listeners[me === 0 ? 1 : 0]]) cb(block);
      }
    },
    onSamples(cb) {
      listeners[me].add(cb);
      return () => listeners[me].delete(cb);
    },
  });
  return [make(0), make(1)];
}
