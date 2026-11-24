/**
 * LAN transport: a `Transport` over a WebRTC data channel (R4). Connection
 * setup (SDP offer/answer, ICE candidates) is exchanged as plain text, so
 * it can travel over the token or QR transports already in this package
 * (R4: "connection setup data exchangeable through a token or QR") — no
 * signaling server, matching the rest of Ouija's zero-server design.
 *
 * This module never constructs an `RTCPeerConnection`/`RTCDataChannel`
 * itself and does not depend on any WebRTC runtime or polyfill: Node has
 * no built-in WebRTC, and a polyfill (e.g. `wrtc`, `node-datachannel`) is
 * a real dependency choice that belongs to whichever app actually runs
 * this (browsers already have `RTCPeerConnection` natively). Instead, the
 * caller constructs a peer connection however their platform provides one
 * and hands it to `createLanOffer`/`acceptLanOffer`, and `LanTransport`
 * wraps whatever `RTCDataChannel`-shaped object results. Both are typed
 * against minimal structural interfaces (`RtcPeerConnectionLike`,
 * `RtcDataChannelLike`) rather than the real DOM types, so tests exercise
 * the real signaling and framing logic against fakes, without a real
 * WebRTC stack (jsdom has none, same reasoning as the QR DOM layer).
 */
import { toBase64Url, fromBase64Url } from "@ouija/sync";
import { TransportClosedError, type Transport, type Frame } from "./index.js";

/** The slice of `RTCDataChannel` this module needs. Satisfied by the real DOM type and by test fakes. */
export interface RtcDataChannelLike {
  readyState: "connecting" | "open" | "closing" | "closed";
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onclose: (() => void) | null;
  onmessage: ((event: { data: string }) => void) | null;
}

/** The slice of `RTCPeerConnection` this module needs for signaling. Satisfied by the real DOM type and by test fakes. */
export interface RtcPeerConnectionLike {
  createDataChannel(label: string): RtcDataChannelLike;
  createOffer(): Promise<{ sdp?: string; type: string }>;
  createAnswer(): Promise<{ sdp?: string; type: string }>;
  setLocalDescription(desc: { sdp?: string; type: string }): Promise<void>;
  setRemoteDescription(desc: { sdp?: string; type: string }): Promise<void>;
  addIceCandidate(candidate: RtcIceCandidateLike): Promise<void>;
  onicecandidate: ((event: { candidate: RtcIceCandidateLike | null }) => void) | null;
  ondatachannel: ((event: { channel: RtcDataChannelLike }) => void) | null;
}

/** The slice of `RTCIceCandidateInit` carried over signaling. Opaque to this module beyond JSON-encodability. */
export type RtcIceCandidateLike = Record<string, unknown>;

/** One signaling message: an SDP offer/answer, or one gathered ICE candidate. Serialized as JSON text so it can ride a token or QR payload unchanged. */
export type LanSignal =
  | { kind: "sdp"; sdp: { sdp?: string; type: string } }
  | { kind: "ice"; candidate: RtcIceCandidateLike };

/** Thrown for any malformed signaling text; `decodeLanSignal` never throws anything else. */
export class LanSignalError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "LanSignalError";
  }
}

/** Encodes one `LanSignal` as a single text payload, ready to hand to `tokenChunks`/`qrPayloadsForMessage`-style transports, or send as-is if short enough for one token/QR. */
export function encodeLanSignal(signal: LanSignal): string {
  return JSON.stringify(signal);
}

/** Inverse of `encodeLanSignal`. Never throws anything but `LanSignalError`. */
export function decodeLanSignal(text: string): LanSignal {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    throw new LanSignalError("signaling text is not valid JSON", { cause });
  }
  if (typeof value !== "object" || value === null) throw new LanSignalError("signaling value must be an object");
  const kind = (value as { kind?: unknown }).kind;
  if (kind === "sdp") {
    const sdp = (value as { sdp?: unknown }).sdp;
    if (typeof sdp !== "object" || sdp === null || typeof (sdp as { type?: unknown }).type !== "string") {
      throw new LanSignalError("sdp signal missing a valid sdp.type");
    }
    return { kind: "sdp", sdp: sdp as { sdp?: string; type: string } };
  }
  if (kind === "ice") {
    const candidate = (value as { candidate?: unknown }).candidate;
    if (typeof candidate !== "object" || candidate === null) throw new LanSignalError("ice signal missing a candidate object");
    return { kind: "ice", candidate: candidate as RtcIceCandidateLike };
  }
  throw new LanSignalError(`unrecognized signal kind: ${JSON.stringify(kind)}`);
}

/**
 * Side A: creates a data channel and an SDP offer on `pc`, applies it as
 * the local description, and returns it pre-encoded (`encodeLanSignal`)
 * for the caller to ship over a token or QR. ICE candidates gathered
 * after this call are delivered to `onLocalIceCandidate` as they arrive
 * (standard WebRTC trickle ICE), each already encoded the same way, so
 * every piece of signaling this module produces is one opaque string to
 * the caller regardless of kind.
 */
export async function createLanOffer(
  pc: RtcPeerConnectionLike,
  dataChannelLabel: string,
  onLocalIceCandidate: (encoded: string) => void,
): Promise<{ channel: RtcDataChannelLike; offer: string }> {
  const channel = pc.createDataChannel(dataChannelLabel);
  pc.onicecandidate = (event) => {
    if (event.candidate) onLocalIceCandidate(encodeLanSignal({ kind: "ice", candidate: event.candidate }));
  };
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  return { channel, offer: encodeLanSignal({ kind: "sdp", sdp: offer }) };
}

/**
 * Side B: given the encoded offer from `createLanOffer`, applies it as the
 * remote description on `pc`, creates and applies an SDP answer, and
 * returns the answer pre-encoded for the caller to ship back. The data
 * channel itself arrives later via `pc.ondatachannel`, not from this
 * function directly (that's how WebRTC delivers the channel to the
 * answering side); `onRemoteChannel` is called with it once it does.
 */
export async function acceptLanOffer(
  pc: RtcPeerConnectionLike,
  encodedOffer: string,
  onRemoteChannel: (channel: RtcDataChannelLike) => void,
  onLocalIceCandidate: (encoded: string) => void,
): Promise<string> {
  const signal = decodeLanSignal(encodedOffer);
  if (signal.kind !== "sdp") throw new LanSignalError(`expected an sdp offer, got signal kind ${JSON.stringify(signal.kind)}`);
  pc.ondatachannel = (event) => onRemoteChannel(event.channel);
  pc.onicecandidate = (event) => {
    if (event.candidate) onLocalIceCandidate(encodeLanSignal({ kind: "ice", candidate: event.candidate }));
  };
  await pc.setRemoteDescription(signal.sdp);
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  return encodeLanSignal({ kind: "sdp", sdp: answer });
}

/** Applies one piece of remote signaling text (an SDP answer or an ICE candidate) received from the other side, via `decodeLanSignal`. */
export async function applyLanSignal(pc: RtcPeerConnectionLike, encoded: string): Promise<void> {
  const signal = decodeLanSignal(encoded);
  if (signal.kind === "sdp") {
    await pc.setRemoteDescription(signal.sdp);
  } else {
    await pc.addIceCandidate(signal.candidate);
  }
}

/**
 * Wraps one already-open (or opening) `RTCDataChannel`-like object as a
 * `Transport`. Frames are JSON-encoded (msgId/index/total as plain
 * fields, payload as base64url text) since a data channel's `send(string)`
 * is used here rather than its binary mode, keeping this symmetric with
 * how the token/QR transports already turn frames into text. `send`
 * before the channel reaches `"open"` queues locally and flushes once it
 * opens, so callers don't need to coordinate with `RTCDataChannel`'s own
 * readyState (mirroring how `loopback()`'s `send` never requires the
 * other side to already be iterating).
 */
export class LanTransport implements Transport {
  private closed = false;
  private readonly outbox: Frame[] = [];
  private readonly inbox: Frame[] = [];
  private waiters: Array<(frame: Frame | null) => void> = [];

  constructor(private readonly channel: RtcDataChannelLike) {
    channel.onopen = () => this.flush();
    channel.onclose = () => this.markClosed();
    channel.onmessage = (event) => this.deliver(decodeLanFrame(event.data));
    if (channel.readyState === "open") this.flush();
  }

  private flush(): void {
    while (this.outbox.length > 0 && this.channel.readyState === "open") {
      this.channel.send(encodeLanFrame(this.outbox.shift()!));
    }
  }

  private deliver(frame: Frame): void {
    const waiter = this.waiters.shift();
    if (waiter) waiter(frame);
    else this.inbox.push(frame);
  }

  private markClosed(): void {
    if (this.closed) return;
    this.closed = true;
    const waiters = this.waiters;
    this.waiters = [];
    for (const waiter of waiters) waiter(null);
  }

  async send(frame: Frame): Promise<void> {
    if (this.closed) throw new TransportClosedError();
    this.outbox.push(frame);
    this.flush();
  }

  receive(): AsyncIterable<Frame> {
    const self = this;
    return {
      [Symbol.asyncIterator]() {
        return {
          async next(): Promise<IteratorResult<Frame>> {
            if (self.closed && self.inbox.length === 0) return { value: undefined, done: true };
            const queued = self.inbox.shift();
            if (queued) return { value: queued, done: false };
            const frame = await new Promise<Frame | null>((resolve) => {
              self.waiters.push(resolve);
            });
            if (frame === null) return { value: undefined, done: true };
            return { value: frame, done: false };
          },
        };
      },
    };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.markClosed();
    this.channel.close();
  }
}

function encodeLanFrame(frame: Frame): string {
  return JSON.stringify({
    msgId: frame.msgId,
    index: frame.index,
    total: frame.total,
    payload: toBase64Url(frame.payload),
  });
}

function decodeLanFrame(data: string): Frame {
  const value = JSON.parse(data) as { msgId: string; index: number; total: number; payload: string };
  return { msgId: value.msgId, index: value.index, total: value.total, payload: fromBase64Url(value.payload) };
}
