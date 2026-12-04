/**
 * The simulated room: two phones with a speaker and a microphone each, joined
 * through the real modem (`acousticPair`), where a share of the sounds never
 * arrives. Used by the demo and the tests; no audio hardware involved.
 */
import { AcousticTransport, acousticPair } from "@ouija/transports";
import { SoundLink, type LinkOptions } from "./link.js";

/** Small seeded PRNG so the "random" drops are the same on every run. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Link timings for a room where sound arrives instantly (real phones use the defaults). */
export const FAST: Partial<LinkOptions> = { idleMs: 40, ackWaitMs: 120, maxPolls: 12, listenMs: 20_000, payloadBytes: 96 };

export const ROOM_RATE = 16000;
/** Real phones wait this long after each sound before listening again (see app/audio.ts). */
export const GAP_SEC = 0.15;

export interface Room {
  a: SoundLink;
  b: SoundLink;
  stats: { played: number; dropped: number; seconds: number };
  close(): Promise<void>;
}

/** Each sound is swallowed with probability `loss` (replaced by silence), seeded. */
export function room(loss: number, seed = 1, link: Partial<LinkOptions> = {}): Room {
  const rnd = prng(seed);
  const stats = { played: 0, dropped: 0, seconds: 0 };
  const [x, y] = acousticPair({
    sampleRate: ROOM_RATE,
    channel: (s) => {
      stats.played++;
      stats.seconds += s.length / ROOM_RATE + GAP_SEC;
      if (rnd() < loss) {
        stats.dropped++;
        return new Float32Array(s.length);
      }
      return s;
    },
  });
  const ta = new AcousticTransport(x);
  const tb = new AcousticTransport(y);
  const a = new SoundLink(ta, { ...FAST, random: prng(seed + 100), ...link });
  const b = new SoundLink(tb, { ...FAST, random: prng(seed + 200), ...link });
  return {
    a,
    b,
    stats,
    async close() {
      a.close();
      b.close();
      await ta.close();
      await tb.close();
    },
  };
}
