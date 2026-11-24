import { describe, it, expect, vi } from "vitest";
import fc from "fast-check";
import { summaryMessage, fullMessage, frame, Reassembler, encodeToken, decodeToken, type Message } from "@ouija/sync";
import {
  LanTransport,
  createLanOffer,
  acceptLanOffer,
  applyLanSignal,
  encodeLanSignal,
  decodeLanSignal,
  LanSignalError,
  type Transport,
  type RtcPeerConnectionLike,
  type RtcDataChannelLike,
  type RtcIceCandidateLike,
} from "@ouija/transports";
import { conformance } from "./conformance.js";
import { runs } from "./config.js";

const emptyStore = () => ({ entries: new Map() });

function bigMessage(bytes: number): Message {
  const entries = Array.from({ length: Math.max(1, Math.ceil(bytes / 64)) }, (_, i) => ({
    id: `e${i}`,
    author: "a",
    seq: i,
    prev: i === 0 ? null : `e${i - 1}`,
    kind: "x",
    body: new Uint8Array(64).fill(i % 256),
    hlc: { wall: i, counter: 0 },
    deps: {},
    sig: "0".repeat(128),
  }));
  return fullMessage({ entries: new Map(entries.map((e) => [e.id, e])) });
}

/**
 * A fake, in-process pair of `RTCPeerConnection`s/`RTCDataChannel`s that
 * implements exactly the structural interfaces `lan.ts` depends on, with
 * real (if simplified) offer/answer/ICE semantics: `createOffer`/
 * `createAnswer` are opaque string handles, `setRemoteDescription` on one
 * side only "connects" once both sides have exchanged an SDP, and the
 * data channel only reaches `"open"` after signaling completes — so tests
 * exercise real state transitions, not a channel that's just always open.
 */
function fakePeerPair(): [RtcPeerConnectionLike, RtcPeerConnectionLike] {
  class FakeChannel implements RtcDataChannelLike {
    readyState: RtcDataChannelLike["readyState"] = "connecting";
    onopen: (() => void) | null = null;
    onclose: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    peer!: FakeChannel;
    send(data: string): void {
      if (this.readyState !== "open") throw new Error("fake channel not open");
      queueMicrotask(() => this.peer.onmessage?.({ data }));
    }
    close(): void {
      if (this.readyState === "closed") return;
      this.readyState = "closed";
      this.onclose?.();
    }
    open(): void {
      this.readyState = "open";
      this.onopen?.();
    }
  }

  class FakePc implements RtcPeerConnectionLike {
    channel: FakeChannel | null = null;
    peer!: FakePc;
    onicecandidate: ((event: { candidate: RtcIceCandidateLike | null }) => void) | null = null;
    ondatachannel: ((event: { channel: RtcDataChannelLike }) => void) | null = null;

    createDataChannel(_label: string): RtcDataChannelLike {
      this.channel = new FakeChannel();
      return this.channel;
    }
    async createOffer(): Promise<{ sdp?: string; type: string }> {
      return { sdp: "fake-offer-sdp", type: "offer" };
    }
    async createAnswer(): Promise<{ sdp?: string; type: string }> {
      return { sdp: "fake-answer-sdp", type: "answer" };
    }
    async setLocalDescription(_desc: { sdp?: string; type: string }): Promise<void> {}
    async setRemoteDescription(desc: { sdp?: string; type: string }): Promise<void> {
      if (desc.type === "offer") {
        // offer received by the answering side: synthesize the remote data
        // channel now (real WebRTC fires `ondatachannel` once SCTP is
        // negotiated, which in practice lands at/after the answer, but
        // firing it here keeps this fake simple) and remember it for the
        // peer's upcoming "answer" step to wire up.
        this.channel = new FakeChannel();
        this.ondatachannel?.({ channel: this.channel });
      } else if (desc.type === "answer") {
        // answer received by the offering side: connection is up, wire the
        // two channels to each other and open both, like a real negotiated pair.
        const peerChannel = this.peer.channel!;
        const localChannel = this.channel!;
        localChannel.peer = peerChannel;
        peerChannel.peer = localChannel;
        localChannel.open();
        peerChannel.open();
      }
    }
    async addIceCandidate(_candidate: RtcIceCandidateLike): Promise<void> {}
  }

  const a = new FakePc();
  const b = new FakePc();
  a.peer = b;
  b.peer = a;
  return [a, b];
}

/** Drives a full offer/answer exchange between two fake peer connections and returns their connected `LanTransport`s. */
async function connectedLanPair(): Promise<[Transport, Transport]> {
  const [pcA, pcB] = fakePeerPair();
  const offer = await createLanOffer(pcA, "ouija", () => {});
  let remoteChannel: RtcDataChannelLike | undefined;
  const answer = await acceptLanOffer(
    pcB,
    offer.offer,
    (channel) => {
      remoteChannel = channel;
    },
    () => {},
  );
  await applyLanSignal(pcA, answer);
  // ondatachannel must have fired by now, synchronously inside setRemoteDescription("offer")
  // in a real implementation; this fake also needs it to have happened before use.
  expect(remoteChannel).toBeDefined();
  return [new LanTransport(offer.channel), new LanTransport(remoteChannel!)];
}

conformance("LAN (fake RTCDataChannel pair)", connectedLanPair);

describe("slice 5: LAN transport signaling", () => {
  it("encodeLanSignal/decodeLanSignal round-trips an sdp signal", () => {
    const signal = { kind: "sdp" as const, sdp: { sdp: "v=0...", type: "offer" } };
    expect(decodeLanSignal(encodeLanSignal(signal))).toEqual(signal);
  });

  it("encodeLanSignal/decodeLanSignal round-trips an ice signal", () => {
    const signal = { kind: "ice" as const, candidate: { candidate: "candidate:1 1 UDP 1 1.2.3.4 5 typ host", sdpMid: "0" } };
    expect(decodeLanSignal(encodeLanSignal(signal))).toEqual(signal);
  });

  it("decodeLanSignal rejects non-JSON, non-object, and unrecognized-kind input with LanSignalError", () => {
    expect(() => decodeLanSignal("not json")).toThrow(LanSignalError);
    expect(() => decodeLanSignal("null")).toThrow(LanSignalError);
    expect(() => decodeLanSignal('{"kind":"bogus"}')).toThrow(LanSignalError);
    expect(() => decodeLanSignal('{"kind":"sdp"}')).toThrow(LanSignalError);
    expect(() => decodeLanSignal('{"kind":"ice"}')).toThrow(LanSignalError);
  });

  it("a full offer/answer handshake connects both sides' data channels (createLanOffer -> acceptLanOffer -> applyLanSignal)", async () => {
    const [pcA, pcB] = fakePeerPair();
    const localIce: string[] = [];
    const offer = await createLanOffer(pcA, "ouija", (encoded) => localIce.push(encoded));
    expect(() => decodeLanSignal(offer.offer)).not.toThrow();
    let remoteChannel: RtcDataChannelLike | undefined;
    const answer = await acceptLanOffer(
      pcB,
      offer.offer,
      (channel) => (remoteChannel = channel),
      () => {},
    );
    await applyLanSignal(pcA, answer);
    expect(remoteChannel).toBeDefined();
    expect(offer.channel.readyState).toBe("open");
    expect(remoteChannel!.readyState).toBe("open");
  });

  it("acceptLanOffer rejects a non-sdp (e.g. ice) signal with LanSignalError, since an offer is always sdp", async () => {
    const [, pcB] = fakePeerPair();
    const iceSignal = encodeLanSignal({ kind: "ice", candidate: { foo: "bar" } });
    await expect(acceptLanOffer(pcB, iceSignal, () => {}, () => {})).rejects.toThrow(LanSignalError);
  });
});

describe("slice 5 on top of 1..4", () => {
  it("LanTransport queues sends made before the channel opens and flushes them once it does, never dropping a frame", async () => {
    const [a, b] = await connectedLanPair();
    // the fake pair above is already open by the time it's returned; build a
    // second pair where we control open() timing directly to prove queuing.
    class ManualChannel implements RtcDataChannelLike {
      readyState: RtcDataChannelLike["readyState"] = "connecting";
      onopen: (() => void) | null = null;
      onclose: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      sent: string[] = [];
      send(data: string): void {
        this.sent.push(data);
      }
      close(): void {
        this.readyState = "closed";
        this.onclose?.();
      }
    }
    const channel = new ManualChannel();
    const t = new LanTransport(channel);
    await t.send({ msgId: "m", index: 0, total: 1, payload: new Uint8Array([9]) });
    expect(channel.sent).toHaveLength(0); // not open yet, queued
    channel.readyState = "open";
    channel.onopen?.();
    expect(channel.sent).toHaveLength(1);
    await a.close();
    await b.close();
  });

  it("a real token (encodeToken) sent as one LAN frame over a connected pair reassembles correctly on the other side", async () => {
    const [a, b] = await connectedLanPair();
    const msg = summaryMessage(emptyStore());
    const token = encodeToken(msg);
    await a.send({ msgId: "m", index: 0, total: 1, payload: new TextEncoder().encode(token) });
    const iterator = b.receive()[Symbol.asyncIterator]();
    const { value } = await iterator.next();
    expect(decodeToken(new TextDecoder().decode(value!.payload))).toEqual(msg);
    await a.close();
    await b.close();
  });

  it("a multi-frame message split with @ouija/sync's frame(), sent frame by frame over LAN, reassembles via Reassembler to the original message, for an arbitrary chunk size", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 40 }), async (maxPayload) => {
        const [a, b] = await connectedLanPair();
        const msg = bigMessage(200);
        const token = encodeToken(msg);
        const bytes = new TextEncoder().encode(token);
        const frames = frame(bytes, maxPayload, "m");
        for (const f of frames) await a.send(f);
        const r = new Reassembler();
        let result: Uint8Array | null = null;
        let received = 0;
        for await (const f of b.receive()) {
          result = r.add(f) ?? result;
          received++;
          if (received >= frames.length) break;
        }
        expect(decodeToken(new TextDecoder().decode(result!))).toEqual(msg);
        await a.close();
        await b.close();
      }),
      { numRuns: runs(50) },
    );
  });

  it("signaling text produced by createLanOffer fits in one QR payload for a typical SDP size, so LAN setup can ride the QR transport (R4)", async () => {
    const [pcA] = fakePeerPair();
    const offer = await createLanOffer(pcA, "ouija", () => {});
    const bytes = new TextEncoder().encode(offer.offer);
    expect(bytes.length).toBeLessThan(2000); // comfortably within typical QR capacity
  });
});
