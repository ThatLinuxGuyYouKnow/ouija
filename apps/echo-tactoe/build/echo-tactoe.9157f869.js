"use strict";
(() => {
  // ../../packages/core/src/encoding.ts
  var enc = new TextEncoder();
  var dec = new TextDecoder("utf-8", { fatal: true });

  // ../../packages/sync/src/message.ts
  var PROTOCOL_VERSION = 1;

  // ../../packages/sync/src/base64url.ts
  var CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  var CHAR_INDEX = new Map(Array.from(CHARS, (c, i) => [c, i]));

  // ../../packages/sync/src/crc32.ts
  var TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 3988292384 ^ c >>> 1 : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(bytes) {
    let crc = 4294967295;
    for (const b of bytes) crc = TABLE[(crc ^ b) & 255] ^ crc >>> 8;
    return (crc ^ 4294967295) >>> 0;
  }
  function crc32Hex(bytes) {
    return crc32(bytes).toString(16).padStart(8, "0");
  }

  // ../../packages/sync/src/token.ts
  var TOKEN_PREFIX = `OUIJA${PROTOCOL_VERSION}`;

  // ../../packages/transports/src/wire.ts
  var ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ$%*+-./:";
  var BASE = ALPHABET.length;
  var INDEX = new Map([...ALPHABET].map((c, i) => [c, i]));

  // ../../packages/transports/src/haunt.ts
  var HAUNT_MAGIC = "HAUNT1";
  var MAGIC_BYTES = new TextEncoder().encode(HAUNT_MAGIC);

  // ../../packages/transports/src/acoustic.ts
  var SYMBOL_SEC = 0.04;
  var BASE_HZ = 1500;
  var STEP_HZ = 100;
  var TONES = 16;
  var PREAMBLE = [3, 12, 0, 15, 6, 9];
  var MAX_BODY = 255;
  var MIN_BODY = 5;
  var LEAD_SEC = 0.1;
  var TAIL_SEC = 0.1;
  var AMPLITUDE = 0.8;
  var symbolLen = (rate) => Math.round(rate * SYMBOL_SEC);
  var crc16 = (bytes) => parseInt(crc32Hex(bytes), 16) & 65535;
  function frameToBody(f) {
    const id = new TextEncoder().encode(f.msgId);
    if (id.length > 255) throw new RangeError("msgId too long for acoustic transport");
    if (f.index > 65535 || f.total > 65535) throw new RangeError("index/total exceed 16 bits");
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
  function bodyToFrame(body) {
    const idLen = body[0];
    if (idLen === void 0 || body.length < 5 + idLen) return null;
    let msgId;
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
  function packetSymbols(body) {
    const inner = new Uint8Array(1 + body.length);
    inner[0] = body.length;
    inner.set(body, 1);
    const crc = crc16(inner);
    const bytes = [...inner, crc >> 8, crc & 255];
    const out = [...PREAMBLE];
    for (const b of bytes) out.push(b >> 4, b & 15);
    return out;
  }
  function modulateFrame(f, rate) {
    const symbols = packetSymbols(frameToBody(f));
    const n = symbolLen(rate);
    const lead = Math.round(rate * LEAD_SEC);
    const tail = Math.round(rate * TAIL_SEC);
    const out = new Float32Array(lead + symbols.length * n + tail);
    const ramp = Math.round(rate * 3e-3);
    symbols.forEach((s, i) => {
      const w = 2 * Math.PI * (BASE_HZ + s * STEP_HZ) / rate;
      const base = lead + i * n;
      for (let k = 0; k < n; k++) {
        const edge = Math.min(k, n - 1 - k);
        const env = edge < ramp ? 0.5 - 0.5 * Math.cos(Math.PI * edge / ramp) : 1;
        out[base + k] = AMPLITUDE * env * Math.sin(w * k);
      }
    });
    return out;
  }
  var AcousticDemodulator = class _AcousticDemodulator {
    constructor(rate) {
      this.rate = rate;
      this.n = symbolLen(rate);
      this.coeff = new Float64Array(TONES);
      for (let t = 0; t < TONES; t++) this.coeff[t] = 2 * Math.cos(2 * Math.PI * (BASE_HZ + t * STEP_HZ) / rate);
    }
    buf = new Float32Array(0);
    pos = 0;
    /** True once `pos` sits exactly on a packet start; later blocks then only wait for the rest of it. */
    locked = false;
    n;
    coeff;
    /** Forget buffered audio, e.g. after the device played its own sound. */
    reset() {
      this.buf = new Float32Array(0);
      this.pos = 0;
      this.locked = false;
    }
    power(start2) {
      const out = new Float64Array(TONES);
      const { n, buf } = this;
      for (let t = 0; t < TONES; t++) {
        const c = this.coeff[t];
        let s1 = 0;
        let s2 = 0;
        for (let k = 0; k < n; k++) {
          const s0 = buf[start2 + k] + c * s1 - s2;
          s2 = s1;
          s1 = s0;
        }
        out[t] = s1 * s1 + s2 * s2 - c * s1 * s2;
      }
      return out;
    }
    static share(p, tone) {
      let sum = 0;
      for (const x of p) sum += x;
      return sum > 0 ? p[tone] / sum : 0;
    }
    preambleScore(start2) {
      let score = 0;
      for (let i = 0; i < PREAMBLE.length; i++) score += _AcousticDemodulator.share(this.power(start2 + i * this.n), PREAMBLE[i]);
      return score / PREAMBLE.length;
    }
    static nibble(p) {
      let best = 0;
      for (let t = 1; t < TONES; t++) if (p[t] > p[best]) best = t;
      return best;
    }
    push(samples) {
      const joined = new Float32Array(this.buf.length - this.pos + samples.length);
      joined.set(this.buf.subarray(this.pos));
      joined.set(samples, this.buf.length - this.pos);
      this.buf = joined;
      this.pos = 0;
      const { n } = this;
      const quarter = Math.max(1, n >> 2);
      const out = [];
      const coarse = PREAMBLE.length * n + n;
      for (; ; ) {
        if (!this.locked) {
          if (this.pos + n > this.buf.length) break;
          let rms = 0;
          for (let k = 0; k < n; k++) rms += this.buf[this.pos + k] ** 2;
          rms = Math.sqrt(rms / n);
          if (rms < 5e-3 || _AcousticDemodulator.share(this.power(this.pos), PREAMBLE[0]) < 0.5) {
            this.pos += quarter;
            continue;
          }
          if (this.pos + coarse + n > this.buf.length) break;
          let start3 = this.pos;
          let best = -1;
          const fine = Math.max(1, n >> 4);
          for (let s = this.pos; s < this.pos + n; s += fine) {
            const sc = this.preambleScore(s);
            if (sc > best) {
              best = sc;
              start3 = s;
            }
          }
          const tight = Math.max(1, n >> 6);
          for (let s = Math.max(0, start3 - fine); s <= start3 + fine; s += tight) {
            if (s + coarse > this.buf.length) break;
            const sc = this.preambleScore(s);
            if (sc > best) {
              best = sc;
              start3 = s;
            }
          }
          if (best < 0.6) {
            this.pos += quarter;
            continue;
          }
          this.pos = start3;
          this.locked = true;
        }
        const start2 = this.pos;
        const headerEnd = start2 + (PREAMBLE.length + 2) * n;
        if (headerEnd > this.buf.length) break;
        const sym = (i) => _AcousticDemodulator.nibble(this.power(start2 + i * n));
        const p0 = PREAMBLE.length;
        const len = sym(p0) << 4 | sym(p0 + 1);
        if (len < MIN_BODY) {
          this.locked = false;
          this.pos = start2 + n;
          continue;
        }
        const total = p0 + 2 + 2 * (len + 2);
        if (start2 + total * n > this.buf.length) break;
        const bytes = new Uint8Array(len + 3);
        bytes[0] = len;
        for (let i = 0; i < len + 2; i++) bytes[1 + i] = sym(p0 + 2 + 2 * i) << 4 | sym(p0 + 3 + 2 * i);
        const inner = bytes.subarray(0, len + 1);
        const crc = bytes[len + 1] << 8 | bytes[len + 2];
        const f = crc === crc16(inner) ? bodyToFrame(inner.subarray(1)) : null;
        this.locked = false;
        if (f) {
          out.push(f);
          this.pos = start2 + total * n;
        } else {
          this.pos = start2 + n;
        }
      }
      return out;
    }
  };
  var AcousticTransport = class {
    constructor(io) {
      this.io = io;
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
    closed = false;
    playing = false;
    chain = Promise.resolve();
    queue = [];
    waiters = [];
    demod;
    unsubscribe;
    send(f) {
      if (this.closed) return Promise.reject(new TransportClosedError());
      let samples;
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
      this.chain = result.catch(() => {
      });
      return result;
    }
    receive() {
      const self = this;
      return {
        [Symbol.asyncIterator]() {
          return {
            async next() {
              if (self.closed && self.queue.length === 0) return { value: void 0, done: true };
              const queued = self.queue.shift();
              if (queued) return { value: queued, done: false };
              const f = await new Promise((resolve) => self.waiters.push(resolve));
              return f === null ? { value: void 0, done: true } : { value: f, done: false };
            }
          };
        }
      };
    }
    async close() {
      if (this.closed) return;
      this.closed = true;
      this.unsubscribe();
      const waiters = this.waiters;
      this.waiters = [];
      for (const w of waiters) w(null);
    }
  };

  // ../../packages/transports/src/app-shell.ts
  function byId(id) {
    const node = document.getElementById(id);
    if (!node) throw new Error(`missing element #${id}`);
    return node;
  }
  function registerServiceWorker(options = {}) {
    if (!("serviceWorker" in navigator) || location.protocol === "file:") return;
    const sw = navigator.serviceWorker;
    const hadController = !!sw.controller;
    if (options.onUpdate) {
      const onUpdate = options.onUpdate;
      sw.addEventListener("controllerchange", () => {
        if (hadController) onUpdate();
      });
    }
    sw.register("./sw.js").then((reg) => {
      const every = options.checkEveryMs;
      if (every === void 0) return;
      const check = () => {
        reg.update().catch(() => {
        });
      };
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) check();
      });
      setInterval(check, every);
      check();
    }).catch(() => {
    });
  }

  // ../../packages/transports/src/audio-device.ts
  async function openAudio() {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("This browser cannot use the microphone here. Open the page from localhost or https.");
    }
    const Ctx = window.AudioContext ?? window.webkitAudioContext;
    const ctx = new Ctx();
    await ctx.resume();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 }
    });
    const source = ctx.createMediaStreamSource(stream);
    const tap = ctx.createScriptProcessor(4096, 1, 1);
    const mute = ctx.createGain();
    mute.gain.value = 0;
    const out = ctx.createGain();
    out.gain.value = 0.7;
    out.connect(ctx.destination);
    const listeners = /* @__PURE__ */ new Set();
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
      }
    };
  }

  // ../../packages/transports/src/byte-codec.ts
  var enc2 = new TextEncoder();
  var dec2 = new TextDecoder("utf-8", { fatal: true });

  // ../../packages/transports/src/index.ts
  var TransportClosedError = class extends Error {
    constructor(message = "transport is closed") {
      super(message);
      this.name = "TransportClosedError";
    }
  };

  // src/game.ts
  var LINES = [
    [0, 1, 2],
    [3, 4, 5],
    [6, 7, 8],
    [0, 3, 6],
    [1, 4, 7],
    [2, 5, 8],
    [0, 4, 8],
    [2, 4, 6]
  ];
  var emptyBoard = () => Array(9).fill(null);
  var turnAfter = (moveCount) => moveCount % 2 === 0 ? "X" : "O";
  function winningLine(board2) {
    for (const l of LINES) {
      const m = board2[l[0]];
      if (m && m === board2[l[1]] && m === board2[l[2]]) return l;
    }
    return null;
  }
  function outcome(board2) {
    const l = winningLine(board2);
    if (l) return board2[l[0]];
    return board2.every((c) => c !== null) ? "draw" : null;
  }
  function applyMove(board2, cell, mark) {
    if (!Number.isInteger(cell) || cell < 0 || cell > 8 || board2[cell] !== null || outcome(board2) !== null) return null;
    const next = board2.slice();
    next[cell] = mark;
    return next;
  }

  // src/session.ts
  var INVITE = 1;
  var ACCEPT = 2;
  var MOVE = 3;
  var ACK = 4;
  var MSG_ID = "tt";
  var msg = (...bytes) => ({ msgId: MSG_ID, index: 0, total: 1, payload: Uint8Array.from(bytes) });
  var Session = class {
    constructor(transport, opts) {
      this.transport = transport;
      this.opts = opts;
      void this.listen();
    }
    view = {
      phase: "idle",
      me: null,
      board: emptyBoard(),
      turn: "X",
      outcome: null,
      line: null,
      unconfirmed: false,
      error: null,
      lastHeard: null
    };
    gid = 0;
    moves = 0;
    pending = null;
    retries = 0;
    timer = null;
    listeners = /* @__PURE__ */ new Set();
    closed = false;
    get state() {
      return this.view;
    }
    onChange(cb) {
      this.listeners.add(cb);
      return () => this.listeners.delete(cb);
    }
    /** Start (or restart) a game as X and keep inviting until someone answers. */
    host() {
      this.gid = this.opts.newGameId();
      this.moves = 0;
      this.set({ phase: "inviting", me: "X", board: emptyBoard(), turn: "X", outcome: null, line: null, unconfirmed: false, error: null });
      this.speak(msg(INVITE, this.gid), true);
    }
    /** Wait for a host's invitation; play as O. */
    join() {
      this.cancelRetry();
      this.pending = null;
      this.set({ phase: "listening", me: "O", board: emptyBoard(), turn: "X", outcome: null, line: null, unconfirmed: false, error: null });
    }
    /** Play `cell` if it is my turn and legal. Returns whether the move was accepted. */
    play(cell) {
      const v = this.view;
      if (v.phase !== "playing" || v.me !== v.turn || v.unconfirmed) return false;
      const board2 = applyMove(v.board, cell, v.me);
      if (!board2) return false;
      const seq = this.moves++;
      this.applied(board2, "me " + cell);
      this.set({ unconfirmed: true });
      this.speak(msg(MOVE, this.gid, seq, cell), true);
      return true;
    }
    async close() {
      this.closed = true;
      this.cancelRetry();
      await this.transport.close();
    }
    applied(board2, heard) {
      const out = outcome(board2);
      this.set({
        board: board2,
        turn: turnAfter(this.moves),
        outcome: out,
        line: winningLine(board2),
        lastHeard: heard,
        phase: out ? "over" : "playing"
      });
    }
    set(patch) {
      this.view = { ...this.view, ...patch };
      for (const cb of this.listeners) cb(this.view);
    }
    cancelRetry() {
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
    }
    /** Send `f`. With `retry`, repeat it until `answered()` clears `pending`. */
    speak(f, retry) {
      if (retry) {
        this.pending = f;
        this.retries = 0;
      }
      this.transmit(f);
    }
    transmit(f) {
      this.cancelRetry();
      this.transport.send(f).then(
        () => {
          if (this.closed || this.pending !== f) return;
          this.timer = setTimeout(() => {
            if (this.pending !== f || this.closed) return;
            if (++this.retries > this.opts.maxRetries) {
              this.pending = null;
              this.set({ error: "The other phone stopped answering. Move closer and turn the volume up." });
              return;
            }
            this.transmit(f);
          }, this.opts.retryMs);
        },
        () => {
        }
      );
    }
    answered() {
      this.pending = null;
      this.cancelRetry();
    }
    async listen() {
      try {
        for await (const f of this.transport.receive()) {
          if (f.msgId === MSG_ID) this.hear(f.payload);
        }
      } catch {
      }
    }
    hear(p) {
      const [type, gid, seq, cell] = p;
      const v = this.view;
      if (type === INVITE && p.length === 2 && gid) {
        if (v.phase === "listening" || v.phase === "over" || v.phase === "playing" && gid === this.gid) {
          if (gid !== this.gid) {
            this.gid = gid;
            this.moves = 0;
            this.answered();
            this.set({ phase: "playing", me: "O", board: emptyBoard(), turn: "X", outcome: null, line: null, unconfirmed: false, error: null, lastHeard: "invite" });
          }
          this.speak(msg(ACCEPT, gid), false);
        }
      } else if (type === ACCEPT && p.length === 2 && v.phase === "inviting" && gid === this.gid) {
        this.answered();
        this.set({ phase: "playing", lastHeard: "accepted" });
      } else if (type === MOVE && p.length === 4 && gid === this.gid && seq !== void 0 && cell !== void 0) {
        if (v.phase === "inviting") return;
        if (seq < this.moves) {
          this.speak(msg(ACK, this.gid, seq), false);
        } else if (seq === this.moves && v.phase === "playing" && v.turn !== v.me && v.me) {
          const board2 = applyMove(v.board, cell, v.turn);
          if (!board2) return;
          this.moves++;
          this.applied(board2, "them " + cell);
          this.speak(msg(ACK, this.gid, seq), false);
        }
      } else if (type === ACK && p.length === 3 && gid === this.gid && seq === this.moves - 1 && this.pending) {
        this.answered();
        this.set({ unconfirmed: false });
      }
    }
  };

  // src/app/main.ts
  var $ = byId;
  var board = $("board");
  var status = $("status");
  var meter = $("meter");
  var log = $("log");
  var cells = Array.from({ length: 9 }, (_, i) => {
    const b = document.createElement("button");
    b.className = "cell";
    b.setAttribute("aria-label", `cell ${i + 1}`);
    b.addEventListener("click", () => session?.play(i));
    board.appendChild(b);
    return b;
  });
  var session = null;
  var audio = null;
  function say(text) {
    const li = document.createElement("li");
    li.textContent = text;
    log.prepend(li);
    while (log.children.length > 8) log.lastElementChild?.remove();
  }
  function describe(v) {
    if (v.error) return v.error;
    switch (v.phase) {
      case "idle":
        return "Choose Host or Join. Put the two phones near each other.";
      case "inviting":
        return "Calling out\u2026 the other phone should press Join.";
      case "listening":
        return "Listening for the host\u2019s call\u2026";
      case "over":
        return v.outcome === "draw" ? "Draw." : v.outcome === v.me ? "You win!" : "You lose.";
      default:
        if (v.unconfirmed) return "Sending your move\u2026 waiting to be heard.";
        return v.turn === v.me ? `Your turn (${v.me}).` : `Listening for ${v.turn}\u2019s move\u2026`;
    }
  }
  function render(v) {
    cells.forEach((c, i) => {
      c.textContent = v.board[i] ?? "";
      c.dataset.mark = v.board[i] ?? "";
      c.classList.toggle("win", v.line?.includes(i) ?? false);
      c.disabled = v.phase !== "playing" || v.turn !== v.me || v.unconfirmed || v.board[i] !== null;
    });
    status.textContent = describe(v);
    $("rematch").hidden = !(v.phase === "over" && v.me === "X");
  }
  async function start(role) {
    try {
      if (!audio) audio = await openAudio();
    } catch (e) {
      status.textContent = e instanceof Error ? e.message : String(e);
      return;
    }
    if (!session) {
      session = new Session(new AcousticTransport(audio), {
        newGameId: () => 1 + Math.floor(Math.random() * 255),
        retryMs: 3500,
        maxRetries: 6
      });
      session.onChange((v) => {
        render(v);
        if (v.lastHeard) say(v.lastHeard);
      });
    }
    if (role === "host") session.host();
    else session.join();
    $("setup").hidden = true;
    $("game").hidden = false;
  }
  $("host").addEventListener("click", () => void start("host"));
  $("join").addEventListener("click", () => void start("join"));
  $("rematch").addEventListener("click", () => session?.host());
  $("volume").addEventListener("input", (e) => audio?.setVolume(Number(e.target.value)));
  setInterval(() => {
    meter.style.width = `${Math.min(100, Math.round((audio?.level() ?? 0) * 200))}%`;
  }, 100);
  registerServiceWorker();
  render({ phase: "idle", me: null, board: Array(9).fill(null), turn: "X", outcome: null, line: null, unconfirmed: false, error: null, lastHeard: null });
})();
