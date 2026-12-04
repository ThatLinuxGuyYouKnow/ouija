/** Browser audio device for the acoustic transport: speaker out, microphone in. */
import type { AcousticIO } from "@ouija/transports";

export interface AudioDevice extends AcousticIO {
  /** Recent microphone loudness, 0..1. */
  level(): number;
  /** Speaker volume, 0..1. */
  setVolume(v: number): void;
  close(): void;
}

export async function openAudio(): Promise<AudioDevice> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("This browser cannot use the microphone here. Open the page from localhost or https.");
  }
  const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new Ctx();
  await ctx.resume();
  // Echo cancellation and noise suppression treat our tones as noise and eat them.
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
  });
  const source = ctx.createMediaStreamSource(stream);
  const tap = ctx.createScriptProcessor(4096, 1, 1);
  const mute = ctx.createGain();
  mute.gain.value = 0;
  const out = ctx.createGain();
  out.gain.value = 0.7;
  out.connect(ctx.destination);
  const listeners = new Set<(b: Float32Array) => void>();
  let level = 0;
  tap.onaudioprocess = (e) => {
    const block = new Float32Array(e.inputBuffer.getChannelData(0));
    let peak = 0;
    for (const v of block) peak = Math.max(peak, Math.abs(v));
    level = peak;
    for (const cb of listeners) cb(block);
  };
  source.connect(tap);
  tap.connect(mute);
  mute.connect(ctx.destination);

  return {
    sampleRate: ctx.sampleRate,
    level: () => level,
    setVolume: (v) => {
      out.gain.value = Math.min(1, Math.max(0, v));
    },
    play(samples) {
      return new Promise((resolve) => {
        const buf = ctx.createBuffer(1, samples.length, ctx.sampleRate);
        buf.getChannelData(0).set(samples);
        const node = ctx.createBufferSource();
        node.buffer = buf;
        node.connect(out);
        // Wait a beat after the last sample so the room's echo dies before we listen again.
        node.onended = () => setTimeout(resolve, 150);
        node.start();
      });
    },
    onSamples(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    close() {
      stream.getTracks().forEach((t) => t.stop());
      void ctx.close();
    },
  };
}
