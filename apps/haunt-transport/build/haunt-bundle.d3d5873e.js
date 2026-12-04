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
    let crc2 = 4294967295;
    for (const b of bytes) crc2 = TABLE[(crc2 ^ b) & 255] ^ crc2 >>> 8;
    return (crc2 ^ 4294967295) >>> 0;
  }
  function crc32Hex(bytes) {
    return crc32(bytes).toString(16).padStart(8, "0");
  }

  // ../../packages/sync/src/token.ts
  var TOKEN_PREFIX = `OUIJA${PROTOCOL_VERSION}`;

  // ../../packages/transports/src/fountain.ts
  function rng(id, n) {
    let s = (Math.imul(id ^ 2654435769, 2246822507) ^ Math.imul(n + 1, 3266489909)) >>> 0;
    s = s === 0 ? 19088743 : s;
    return () => {
      s ^= s << 13;
      s >>>= 0;
      s ^= s >>> 17;
      s ^= s << 5;
      s >>>= 0;
      return s;
    };
  }
  function dropletMask(id, n, k) {
    const words = Math.ceil(k / 32);
    const mask = new Uint32Array(words);
    if (n < k) {
      mask[n >>> 5] = 1 << (n & 31) >>> 0;
      return mask;
    }
    const next = rng(id, n);
    let any = false;
    for (let w = 0; w < words; w++) {
      let bits = next();
      if (w === words - 1 && k % 32 !== 0) bits &= (1 << k % 32) - 1;
      mask[w] = bits >>> 0;
      if (bits !== 0) any = true;
    }
    if (!any) mask[0] = 1;
    return mask;
  }
  function xorInto(dst, src) {
    for (let i = 0; i < dst.length; i++) dst[i] ^= src[i];
  }
  function chunkBlob(blob, chunkBytes) {
    const k = Math.max(1, Math.ceil(blob.length / chunkBytes));
    const chunks = [];
    for (let i = 0; i < k; i++) {
      const c = new Uint8Array(chunkBytes);
      c.set(blob.subarray(i * chunkBytes, (i + 1) * chunkBytes));
      chunks.push(c);
    }
    return chunks;
  }
  function makeDroplet(chunks, id, n) {
    const k = chunks.length;
    if (n < k) return chunks[n].slice();
    const mask = dropletMask(id, n, k);
    const out = new Uint8Array(chunks[0].length);
    for (let i = 0; i < k; i++) if (mask[i >>> 5] >>> (i & 31) & 1) xorInto(out, chunks[i]);
    return out;
  }
  var FountainDecoder = class {
    constructor(k, chunkBytes, id) {
      this.k = k;
      this.chunkBytes = chunkBytes;
      this.id = id;
      this.pivots = new Array(k).fill(void 0);
    }
    pivots;
    rankCount = 0;
    seen = /* @__PURE__ */ new Set();
    get rank() {
      return this.rankCount;
    }
    get complete() {
      return this.rankCount === this.k;
    }
    /** Adds droplet `n`; returns true when the blob is fully determined. */
    add(n, payload) {
      if (this.complete || this.seen.has(n)) return this.complete;
      this.seen.add(n);
      const row = { mask: dropletMask(this.id, n, this.k), data: payload.slice() };
      const words = row.mask.length;
      for (let w = 0; w < words; w++) {
        while (row.mask[w] !== 0) {
          const bit = 31 - Math.clz32(row.mask[w] & -row.mask[w]);
          const col = w * 32 + bit;
          const p = this.pivots[col];
          if (!p) {
            this.pivots[col] = row;
            this.rankCount++;
            return this.complete;
          }
          for (let j = w; j < words; j++) row.mask[j] ^= p.mask[j];
          xorInto(row.data, p.data);
        }
      }
      return this.complete;
    }
    /** The K chunks concatenated (still zero-padded). Only valid once `complete`. */
    solve() {
      if (!this.complete) throw new Error("fountain: not enough droplets yet");
      const out = new Array(this.k);
      for (let col = this.k - 1; col >= 0; col--) {
        const row = this.pivots[col];
        const x = row.data.slice();
        for (let j = col + 1; j < this.k; j++) {
          if (row.mask[j >>> 5] >>> (j & 31) & 1) xorInto(x, out[j]);
        }
        out[col] = x;
      }
      const blob = new Uint8Array(this.k * this.chunkBytes);
      out.forEach((c, i) => blob.set(c, i * this.chunkBytes));
      return blob;
    }
  };

  // ../../packages/transports/src/wire.ts
  var ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ$%*+-./:";
  var BASE = ALPHABET.length;
  var INDEX = new Map([...ALPHABET].map((c, i) => [c, i]));
  var WIRE_VERSION = 2;
  var WIRE_HEADER_BYTES = 13;
  var WIRE_CRC_BYTES = 4;
  function toBase44(bytes) {
    let out = "";
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      const v = bytes[i] << 8 | bytes[i + 1];
      out += ALPHABET[v % BASE] + ALPHABET[Math.floor(v / BASE) % BASE] + ALPHABET[Math.floor(v / (BASE * BASE))];
    }
    if (bytes.length % 2 === 1) {
      const v = bytes[bytes.length - 1];
      out += ALPHABET[v % BASE] + ALPHABET[Math.floor(v / BASE)];
    }
    return out;
  }
  function fromBase44(text) {
    const rem = text.length % 3;
    if (rem === 1) return null;
    const out = new Uint8Array(Math.floor(text.length / 3) * 2 + (rem === 2 ? 1 : 0));
    let o = 0;
    const digit = (i) => INDEX.get(text[i]);
    for (let i = 0; i + 2 < text.length; i += 3) {
      const a = digit(i);
      const b = digit(i + 1);
      const c = digit(i + 2);
      if (a === void 0 || b === void 0 || c === void 0) return null;
      const v = a + b * BASE + c * BASE * BASE;
      if (v > 65535) return null;
      out[o++] = v >> 8;
      out[o++] = v & 255;
    }
    if (rem === 2) {
      const a = digit(text.length - 2);
      const b = digit(text.length - 1);
      if (a === void 0 || b === void 0) return null;
      const v = a + b * BASE;
      if (v > 255) return null;
      out[o] = v;
    }
    return out;
  }
  var crc = (bytes) => parseInt(crc32Hex(bytes), 16) >>> 0;
  function encodeDroplet(d) {
    const body = new Uint8Array(WIRE_HEADER_BYTES + d.chunk.length);
    const v = new DataView(body.buffer);
    body[0] = WIRE_VERSION;
    v.setUint32(1, d.id >>> 0);
    v.setUint16(5, d.k);
    v.setUint16(7, d.n);
    v.setUint32(9, d.len);
    body.set(d.chunk, WIRE_HEADER_BYTES);
    const out = new Uint8Array(body.length + WIRE_CRC_BYTES);
    out.set(body);
    new DataView(out.buffer).setUint32(body.length, crc(body));
    return toBase44(out);
  }
  function decodeDroplet(text) {
    const bytes = fromBase44(text);
    if (!bytes || bytes.length <= WIRE_HEADER_BYTES + WIRE_CRC_BYTES || bytes[0] !== WIRE_VERSION) return null;
    const body = bytes.subarray(0, bytes.length - WIRE_CRC_BYTES);
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (v.getUint32(body.length) !== crc(body)) return null;
    const k = v.getUint16(5);
    if (k < 1) return null;
    return {
      id: v.getUint32(1),
      k,
      n: v.getUint16(7),
      len: v.getUint32(9),
      chunk: body.slice(WIRE_HEADER_BYTES)
    };
  }

  // ../../packages/transports/src/haunt.ts
  var HauntError = class extends Error {
    constructor(message, options) {
      super(message, options);
      this.name = "HauntError";
    }
  };
  var HAUNT_MAGIC = "HAUNT1";
  var MAGIC_BYTES = new TextEncoder().encode(HAUNT_MAGIC);
  var MAX_HAUNT_BYTES = 2e5;
  var MIN_PAYLOAD_BYTES = 16;
  function newMsgId() {
    try {
      const c = globalThis.crypto;
      if (c && typeof c.randomUUID === "function") return c.randomUUID();
    } catch {
    }
    const hex = "0123456789abcdef";
    let out = "";
    for (let i = 0; i < 32; i++) out += hex[Math.floor(Math.random() * 16)];
    return `${out.slice(0, 8)}-${out.slice(8, 12)}-${out.slice(12, 16)}-${out.slice(16, 20)}-${out.slice(20)}`;
  }
  function packHauntFile(file) {
    if (file.name.length === 0) throw new HauntError("file name must not be empty");
    if (file.name.length > 255) throw new HauntError("file name too long (max 255 chars)");
    if (file.mime.length > 128) throw new HauntError("mime type too long (max 128 chars)");
    if (file.bytes.length > MAX_HAUNT_BYTES) {
      throw new HauntError(`file too large for animated QR (${file.bytes.length} bytes > ${MAX_HAUNT_BYTES})`);
    }
    const header = JSON.stringify({ n: file.name, t: file.mime });
    const headerBytes = new TextEncoder().encode(header);
    const out = new Uint8Array(MAGIC_BYTES.length + 4 + headerBytes.length + file.bytes.length);
    out.set(MAGIC_BYTES, 0);
    const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
    view.setUint32(MAGIC_BYTES.length, headerBytes.length, false);
    out.set(headerBytes, MAGIC_BYTES.length + 4);
    out.set(file.bytes, MAGIC_BYTES.length + 4 + headerBytes.length);
    return out;
  }
  function unpackHauntFile(blob) {
    if (blob.length < MAGIC_BYTES.length + 4) throw new HauntError("blob too short to be a haunt file");
    for (let i = 0; i < MAGIC_BYTES.length; i++) {
      if (blob[i] !== MAGIC_BYTES[i]) throw new HauntError("not a haunt file (bad magic)");
    }
    const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
    const headerLen = view.getUint32(MAGIC_BYTES.length, false);
    if (headerLen > 1024) throw new HauntError("haunt header implausibly large");
    const headerStart = MAGIC_BYTES.length + 4;
    if (blob.length < headerStart + headerLen) throw new HauntError("haunt blob truncated in header");
    let header;
    try {
      header = JSON.parse(new TextDecoder().decode(blob.slice(headerStart, headerStart + headerLen)));
    } catch (cause) {
      throw new HauntError("haunt header is not valid JSON", { cause });
    }
    if (typeof header !== "object" || header === null) throw new HauntError("haunt header must be an object");
    const n = header.n;
    const t = header.t;
    if (typeof n !== "string" || n.length === 0 || n.length > 255) throw new HauntError("haunt header has a bad file name");
    if (typeof t !== "string" || t.length > 128) throw new HauntError("haunt header has a bad mime type");
    return { name: n, mime: t, bytes: blob.slice(headerStart + headerLen) };
  }
  function defaultRepair(k) {
    return Math.max(4, Math.ceil(k / 2));
  }
  var idFromString = (s) => parseInt(crc32Hex(new TextEncoder().encode(s)), 16) >>> 0;
  function encodeHauntFile(file, maxPayloadBytes, msgId, repair = 0) {
    if (!Number.isInteger(maxPayloadBytes) || maxPayloadBytes < MIN_PAYLOAD_BYTES) {
      throw new HauntError(`maxPayloadBytes must be an integer >= ${MIN_PAYLOAD_BYTES}`);
    }
    if (!Number.isInteger(repair) || repair < 0) throw new HauntError("repair must be a non-negative integer");
    const blob = packHauntFile(file);
    const id = idFromString(msgId ?? newMsgId());
    const chunks = chunkBlob(blob, maxPayloadBytes);
    if (chunks.length + repair > 65535) throw new HauntError("too many spells for one transfer");
    const out = [];
    for (let n = 0; n < chunks.length + repair; n++) {
      out.push(encodeDroplet({ id, k: chunks.length, n, len: blob.length, chunk: makeDroplet(chunks, id, n) }));
    }
    return out;
  }
  function countHauntFrames(file, maxPayloadBytes, repair = 0) {
    return Math.max(1, Math.ceil(packHauntFile(file).length / maxPayloadBytes)) + repair;
  }
  var MAX_IN_FLIGHT = 4;
  var HauntReceiver = class {
    transfers = /* @__PURE__ */ new Map();
    addPayload(text) {
      const d = decodeDroplet(text);
      if (!d) return null;
      let t = this.transfers.get(d.id);
      if (!t) {
        if (this.transfers.size >= MAX_IN_FLIGHT) this.transfers.delete(this.transfers.keys().next().value);
        t = { dec: new FountainDecoder(d.k, d.chunk.length, d.id), len: d.len };
        this.transfers.set(d.id, t);
      }
      if (t.dec.k !== d.k || t.dec.chunkBytes !== d.chunk.length || t.len !== d.len || d.len > d.k * d.chunk.length) {
        throw new HauntError("conflicting haunt frames for the same transfer");
      }
      if (!t.dec.add(d.n, d.chunk)) return null;
      this.transfers.delete(d.id);
      return unpackHauntFile(t.dec.solve().subarray(0, t.len));
    }
    /** Best-effort progress of the most complete in-flight transfer, or null when idle. */
    progress() {
      let best = null;
      for (const [id, t] of this.transfers) {
        const cand = { msgId: String(id), received: t.dec.rank, total: t.dec.k };
        if (!best || cand.received / cand.total > best.received / best.total) best = cand;
      }
      return best;
    }
    reset() {
      this.transfers.clear();
    }
  };

  // ../../packages/transports/src/qr-matrix.ts
  function globalFactory() {
    const g = globalThis;
    return typeof g.qrcode === "function" ? g.qrcode : null;
  }
  var ALNUM = /^[0-9A-Z $%*+\-./:]+$/;
  function encodeQrMatrix(text, factory) {
    const make = factory ?? globalFactory();
    if (!make) throw new Error("qr-matrix: qrcode library not loaded (vendor/qrcode.js must load before the bundle)");
    const qr = make(0, "M");
    qr.addData(text, ALNUM.test(text) ? "Alphanumeric" : "Byte");
    qr.make();
    const n = qr.getModuleCount();
    const matrix = [];
    for (let r = 0; r < n; r++) {
      const row = [];
      for (let c = 0; c < n; c++) row.push(qr.isDark(r, c));
      matrix.push(row);
    }
    return matrix;
  }

  // ../../packages/transports/src/qr-calibration.ts
  var CALIBRATION_PAYLOAD = "HAUNT-CALIBRATION-1";
  var CALIBRATION_HITS_NEEDED = 5;
  var TOO_FAR_BELOW = 0.35;
  var TOO_CLOSE_ABOVE = 0.92;
  var OFF_CENTER_ABOVE = 0.16;
  function judgeCalibrationHit(corners, frameWidth, frameHeight) {
    if (!corners || frameWidth <= 0 || frameHeight <= 0) {
      return { guidance: "HOLD_STEADY", fillRatio: 0, centerOffset: 0 };
    }
    const xs = [corners.topLeftCorner.x, corners.topRightCorner.x, corners.bottomRightCorner.x, corners.bottomLeftCorner.x];
    const ys = [corners.topLeftCorner.y, corners.topRightCorner.y, corners.bottomRightCorner.y, corners.bottomLeftCorner.y];
    const w = Math.max(...xs) - Math.min(...xs);
    const fillRatio = w / frameWidth;
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
    const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const centerOffset = Math.hypot(cx - frameWidth / 2, cy - frameHeight / 2) / frameWidth;
    if (fillRatio < TOO_FAR_BELOW) return { guidance: "TOO_FAR", fillRatio, centerOffset };
    if (fillRatio > TOO_CLOSE_ABOVE) return { guidance: "TOO_CLOSE", fillRatio, centerOffset };
    if (centerOffset > OFF_CENTER_ABOVE) return { guidance: "OFF_CENTER", fillRatio, centerOffset };
    return { guidance: "HOLD_STEADY", fillRatio, centerOffset };
  }
  var CALIBRATION_MESSAGES = {
    NO_CODE: "No spell seen \u2014 aim at the sender's calibration spell, raise screen brightness, avoid glare.",
    TOO_FAR: "Spell too small \u2014 move the camera closer, or make the sender's spell bigger.",
    TOO_CLOSE: "Spell overflows the eye \u2014 back up a little.",
    OFF_CENTER: "Centre the spell inside the target box.",
    HOLD_STEADY: "Good \u2014 hold steady\u2026 training the spirit eye.",
    LOCKED: "LOCKED \u2014 camera trained. Now start the haunting loop on the sender, then tap Start catching."
  };
  var CalibrationTracker = class {
    streak = 0;
    attempts = 0;
    hits = 0;
    last = {
      guidance: "NO_CODE",
      streak: 0,
      hitsNeeded: CALIBRATION_HITS_NEEDED,
      locked: false,
      fillRatio: 0,
      centerOffset: 0,
      attempts: 0,
      hits: 0
    };
    observe(data, corners, frameWidth, frameHeight) {
      this.attempts++;
      if (data === null) {
        this.streak = 0;
        this.last = { ...this.last, guidance: "NO_CODE", streak: 0, locked: false, attempts: this.attempts, hits: this.hits };
        return this.last;
      }
      this.hits++;
      if (data !== CALIBRATION_PAYLOAD) {
        this.last = { ...this.last, attempts: this.attempts, hits: this.hits };
        return this.last;
      }
      const judged = judgeCalibrationHit(corners, frameWidth, frameHeight);
      if (judged.guidance === "HOLD_STEADY") {
        this.streak++;
      } else {
        this.streak = 0;
      }
      const locked = this.streak >= CALIBRATION_HITS_NEEDED;
      this.last = {
        guidance: locked ? "LOCKED" : judged.guidance,
        streak: this.streak,
        hitsNeeded: CALIBRATION_HITS_NEEDED,
        locked,
        fillRatio: judged.fillRatio,
        centerOffset: judged.centerOffset,
        attempts: this.attempts,
        hits: this.hits
      };
      return this.last;
    }
    state() {
      return this.last;
    }
    reset() {
      this.streak = 0;
      this.attempts = 0;
      this.hits = 0;
      this.last = {
        guidance: "NO_CODE",
        streak: 0,
        hitsNeeded: CALIBRATION_HITS_NEEDED,
        locked: false,
        fillRatio: 0,
        centerOffset: 0,
        attempts: 0,
        hits: 0
      };
    }
  };

  // ../../packages/transports/src/qr-send.ts
  function paintCalibrationQr(canvas) {
    paintHauntQr(canvas, encodeQrMatrix(CALIBRATION_PAYLOAD));
  }
  var HAUNT_QUIET_MODULES = 4;
  var QR_STYLES = ["plain", "skeleton", "frankenstein", "pumpkin"];
  var EMBLEMS = {
    skeleton: [
      "..XXXXXXX..",
      ".XXXXXXXXX.",
      "XXXXXXXXXXX",
      "XX..XXX..XX",
      "XX..XXX..XX",
      "XXXXX.XXXXX",
      ".XXXXXXXXX.",
      "..XXXXXXX..",
      "..X.X.X.X..",
      "..X.X.X.X..",
      "...XXXXX..."
    ],
    frankenstein: [
      "XXXXXXXXXXX",
      "XXXXXXXXXXX",
      "X.X.X.X.X.X",
      "X.XXX.XXX.X",
      "X.X.X.X.X.X",
      "XX...X...XX",
      "XX.......XX",
      "X.XXXXXXX.X",
      "X.X.X.X.X.X",
      ".X.......X.",
      "..XXXXXXX.."
    ],
    pumpkin: [
      "....XXX....",
      ".....X.....",
      "..XXXXXXX..",
      ".XXXXXXXXX.",
      "XX..XXX..XX",
      "XXX.XXX.XXX",
      "XXXXX.XXXXX",
      "XXXXXXXXXXX",
      "XX.X.X.X.XX",
      ".XXX...XXX.",
      "..XXXXXXX.."
    ]
  };
  var EMBLEM_SIZE = 11;
  var EMBLEM_MIN_MODULES = 61;
  function paintHauntQr(canvas, matrix, style = "plain") {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("haunt send: canvas 2D context unavailable");
    const n = matrix.length;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (n === 0) return;
    const span = n + HAUNT_QUIET_MODULES * 2;
    const cell = Math.max(1, Math.floor(Math.min(canvas.width, canvas.height) / span));
    const total = cell * span;
    const ox = Math.floor((canvas.width - total) / 2) + HAUNT_QUIET_MODULES * cell;
    const oy = Math.floor((canvas.height - total) / 2) + HAUNT_QUIET_MODULES * cell;
    const emblem = style !== "plain" && n >= EMBLEM_MIN_MODULES ? EMBLEMS[style] : null;
    const knock = emblem ? Math.floor((n - EMBLEM_SIZE) / 2) : -1;
    const covered = (r, c) => emblem !== null && r >= knock - 1 && r <= knock + EMBLEM_SIZE && c >= knock - 1 && c <= knock + EMBLEM_SIZE;
    ctx.fillStyle = "#000";
    for (let y = 0; y < n; y++) {
      const row = matrix[y];
      for (let x = 0; x < row.length; x++) {
        if (row[x] && !covered(y, x)) ctx.fillRect(ox + x * cell, oy + y * cell, cell, cell);
      }
    }
    if (emblem) {
      for (let r = 0; r < EMBLEM_SIZE; r++) {
        for (let c = 0; c < EMBLEM_SIZE; c++) {
          if (emblem[r][c] === "X") ctx.fillRect(ox + (knock + c) * cell, oy + (knock + r) * cell, cell, cell);
        }
      }
    }
  }
  function startHauntSend(canvas, payloads, options, setIntervalFn = setInterval, clearIntervalFn = clearInterval) {
    if (payloads.length === 0) throw new Error("haunt send: nothing to send (empty payload list)");
    const intervalMs = options?.intervalMs ?? 250;
    const onFrame = options?.onFrame;
    let i = 0;
    let timer = null;
    const paint = () => {
      paintHauntQr(canvas, encodeQrMatrix(payloads[i % payloads.length]), options?.style);
      onFrame?.(i % payloads.length, payloads.length);
    };
    const tick = () => {
      i = (i + 1) % payloads.length;
      paint();
    };
    paint();
    timer = setIntervalFn(tick, intervalMs);
    return {
      total: payloads.length,
      stop: () => {
        if (timer !== null) clearIntervalFn(timer);
        timer = null;
      },
      pause: () => {
        if (timer !== null) clearIntervalFn(timer);
        timer = null;
      },
      resume: () => {
        if (timer !== null) return;
        timer = setIntervalFn(tick, intervalMs);
      },
      stepNext: () => tick(),
      stepPrev: () => {
        i = (i - 1 + payloads.length) % payloads.length;
        paint();
      }
    };
  }

  // ../../packages/transports/src/qr-receive.ts
  function globalJsQr() {
    const g = globalThis;
    return typeof g.jsQR === "function" ? g.jsQR : null;
  }
  var FAST_OPTIONS = { inversionAttempts: "dontInvert" };
  var SLOW_OPTIONS = { inversionAttempts: "attemptBoth" };
  var DECODE_OPTIONS = FAST_OPTIONS;
  var INVERT_AFTER_MISSES = 12;
  var ROI_MISSES_BEFORE_RESET = 3;
  function computeRoi(loc, width, height, margin = 0.35) {
    const xs = [loc.topLeftCorner.x, loc.topRightCorner.x, loc.bottomRightCorner.x, loc.bottomLeftCorner.x];
    const ys = [loc.topLeftCorner.y, loc.topRightCorner.y, loc.bottomRightCorner.y, loc.bottomLeftCorner.y];
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
    const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const side = Math.min(
      Math.min(width, height),
      Math.ceil(Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * (1 + 2 * margin))
    );
    const x = Math.max(0, Math.min(width - side, Math.round(cx - side / 2)));
    const y = Math.max(0, Math.min(height - side, Math.round(cy - side / 2)));
    return { x, y, w: side, h: side };
  }
  var SCAN_MAX_DIM = 640;
  function computeFrameCrop(width, height, maxDim = SCAN_MAX_DIM) {
    const side = Math.min(width, height);
    const sx = Math.floor((width - side) / 2);
    const sy = Math.floor((height - side) / 2);
    const scale = side > maxDim ? maxDim / side : 1;
    const out = Math.max(1, Math.round(side * scale));
    return { sx, sy, sw: side, sh: side, outW: out, outH: out };
  }
  function scanPixels(pixels, width, height, receiver, decode2, scan) {
    const fn = decode2 ?? globalJsQr();
    if (!fn) throw new Error("haunt receive: jsQR library not loaded (vendor/jsQR.js must load before the bundle)");
    let hit;
    try {
      hit = fn(pixels, width, height, scan?.tryInverted ? SLOW_OPTIONS : DECODE_OPTIONS);
    } catch {
      scan?.onLocation?.(null);
      return null;
    }
    scan?.onLocation?.(hit?.location ?? null);
    if (!hit) return null;
    return receiver.addPayload(hit.data);
  }
  function scanCalibrationPixels(pixels, width, height, tracker, decode2) {
    const fn = decode2 ?? globalJsQr();
    if (!fn) throw new Error("haunt receive: jsQR library not loaded (vendor/jsQR.js must load before the bundle)");
    let hit = null;
    try {
      hit = fn(pixels, width, height, SLOW_OPTIONS);
    } catch {
      hit = null;
    }
    return tracker.observe(hit?.data ?? null, hit?.location, width, height);
  }
  async function openCameraSession(video, scratch, facingMode) {
    if (!("mediaDevices" in navigator) || !navigator.mediaDevices?.getUserMedia) {
      throw new Error("camera unavailable: this browser/context exposes no getUserMedia (try localhost, or paste mode below)");
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false
    });
    video.setAttribute("playsinline", "true");
    video.srcObject = stream;
    await video.play();
    const ctx = scratch.getContext("2d", { willReadFrequently: true });
    if (!ctx) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error("haunt receive: 2d canvas context unavailable");
    }
    return {
      stream,
      ctx,
      grab(roi) {
        const w = video.videoWidth;
        const h = video.videoHeight;
        if (w <= 0 || h <= 0) return null;
        const crop = computeFrameCrop(w, h);
        if (scratch.width !== crop.outW || scratch.height !== crop.outH) {
          scratch.width = crop.outW;
          scratch.height = crop.outH;
        }
        ctx.drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, crop.outW, crop.outH);
        const r = roi && roi.x + roi.w <= crop.outW && roi.y + roi.h <= crop.outH ? roi : null;
        const img = r ? ctx.getImageData(r.x, r.y, r.w, r.h) : ctx.getImageData(0, 0, crop.outW, crop.outH);
        return { data: img.data, width: img.width, height: img.height, roi: r };
      },
      stop() {
        stream.getTracks().forEach((t) => t.stop());
        video.srcObject = null;
      }
    };
  }
  async function startHauntCamera(video, scratch, events, options) {
    const pollMs = options?.pollMs ?? 40;
    const session = await openCameraSession(video, scratch, options?.facingMode ?? "environment");
    const receiver = options?.receiver ?? new HauntReceiver();
    let stopped = false;
    let roi = null;
    let misses = 0;
    let timer = null;
    const poll = () => {
      if (stopped) return;
      const started = performance.now();
      try {
        const frame2 = session.grab(roi);
        if (frame2) {
          const origin = frame2.roi;
          let full = { w: frame2.width, h: frame2.height };
          if (origin) full = { w: scratch.width, h: scratch.height };
          const file = scanPixels(frame2.data, frame2.width, frame2.height, receiver, void 0, {
            tryInverted: misses >= INVERT_AFTER_MISSES && misses % INVERT_AFTER_MISSES === 0,
            onLocation: (loc) => {
              if (!loc) {
                misses++;
                if (roi && misses % ROI_MISSES_BEFORE_RESET === 0) roi = null;
                return;
              }
              misses = 0;
              const ox = origin?.x ?? 0;
              const oy = origin?.y ?? 0;
              const shift = (p) => ({ x: p.x + ox, y: p.y + oy });
              roi = computeRoi(
                {
                  topLeftCorner: shift(loc.topLeftCorner),
                  topRightCorner: shift(loc.topRightCorner),
                  bottomRightCorner: shift(loc.bottomRightCorner),
                  bottomLeftCorner: shift(loc.bottomLeftCorner)
                },
                full.w,
                full.h
              );
            }
          });
          if (file) {
            events.onFile(file);
            receiver.reset();
          } else {
            const p = receiver.progress();
            if (p) events.onProgress?.(p.received, p.total);
          }
        }
      } catch (e) {
        events.onError?.(e);
      }
      if (!stopped) timer = setTimeout(poll, Math.max(0, pollMs - (performance.now() - started)));
    };
    timer = setTimeout(poll, 0);
    return {
      stop: () => {
        stopped = true;
        if (timer !== null) clearTimeout(timer);
        session.stop();
      }
    };
  }
  async function startHauntCalibration(video, scratch, events, options) {
    const pollMs = options?.pollMs ?? 100;
    const session = await openCameraSession(video, scratch, options?.facingMode ?? "environment");
    const tracker = new CalibrationTracker();
    let stopped = false;
    const poll = () => {
      if (stopped) return;
      try {
        const frame2 = session.grab();
        if (!frame2) return;
        events.onState(scanCalibrationPixels(frame2.data, frame2.width, frame2.height, tracker));
      } catch (e) {
        events.onError?.(e);
      }
    };
    const timer = setInterval(poll, pollMs);
    events.onState(tracker.state());
    return {
      stop: () => {
        stopped = true;
        clearInterval(timer);
        session.stop();
      }
    };
  }
  function addPastedPayloads(text, receiver, events) {
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
    if (lines.length === 0) throw new Error("paste box is empty");
    let done = null;
    try {
      for (const line of lines) {
        const file = receiver.addPayload(line);
        if (file) {
          done = file;
          receiver.reset();
          break;
        }
      }
    } catch (e) {
      events.onError?.(e);
      throw e;
    }
    const p = receiver.progress();
    if (p) events.onProgress?.(p.received, p.total);
    if (done) events.onFile(done);
    return done;
  }

  // ../../packages/transports/src/app-shell.ts
  function byId(id) {
    const node = document.getElementById(id);
    if (!node) throw new Error(`missing element #${id}`);
    return node;
  }
  function toQrCanvas(c) {
    return {
      width: c.width,
      height: c.height,
      getContext(_kind) {
        const ctx = c.getContext("2d");
        if (!ctx) return null;
        return {
          get fillStyle() {
            return String(ctx.fillStyle);
          },
          set fillStyle(v) {
            ctx.fillStyle = v;
          },
          fillRect: (x, y, w, h) => {
            ctx.fillRect(x, y, w, h);
          }
        };
      }
    };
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

  // ../../packages/transports/src/byte-codec.ts
  var enc2 = new TextEncoder();
  var dec2 = new TextDecoder("utf-8", { fatal: true });

  // src/main.ts
  var CHUNK_OPTIONS = [240, 320, 420, 512];
  var el = byId;
  function humanBytes(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }
  function showError(box, e) {
    box.textContent = e instanceof Error ? e.message : String(e);
    box.hidden = false;
  }
  function hideError(box) {
    box.hidden = true;
    box.textContent = "";
  }
  function initTabs() {
    const tabSend = el("tab-send");
    const tabReceive = el("tab-receive");
    const viewSend = el("view-send");
    const viewReceive = el("view-receive");
    const show = (which) => {
      const send = which === "send";
      viewSend.hidden = !send;
      viewReceive.hidden = send;
      tabSend.classList.toggle("active", send);
      tabReceive.classList.toggle("active", !send);
      tabSend.setAttribute("aria-selected", String(send));
      tabReceive.setAttribute("aria-selected", String(!send));
    };
    tabSend.addEventListener("click", () => show("send"));
    tabReceive.addEventListener("click", () => show("receive"));
  }
  function initSend() {
    const fileInput = el("file-input");
    const meta = el("send-meta");
    const chunkSel = el("chunk-size");
    const speedSel = el("speed");
    const styleSel = el("qr-style");
    const canvas = el("send-canvas");
    const spell = el("send-spell");
    const bar = el("send-progress");
    const btnPlay = el("send-play");
    const btnPrev = el("send-prev");
    const btnNext = el("send-next");
    const errBox = el("send-error");
    const pasteOut = el("send-payloads");
    for (const n of CHUNK_OPTIONS) {
      const o = document.createElement("option");
      o.value = String(n);
      o.textContent = n === 240 ? "240 (biggest modules)" : n === 320 ? "320 (reliable \u2014 start here)" : n === 420 ? "420 (balanced)" : "512 (dense, needs a steady hand)";
      if (n === 320) o.selected = true;
      chunkSel.appendChild(o);
    }
    let handle = null;
    let payloads = [];
    let paused = false;
    const paintBar = (i, total) => {
      spell.textContent = `SPELL ${i + 1} / ${total}`;
      bar.style.width = `${(i + 1) / total * 100}%`;
    };
    const startLoop = () => {
      handle?.stop();
      handle = null;
      if (payloads.length === 0) return;
      const intervalMs = Number(speedSel.value);
      handle = startHauntSend(toQrCanvas(canvas), payloads, { intervalMs, style: QR_STYLES.find((s) => s === styleSel.value), onFrame: paintBar });
      paused = false;
      btnPlay.textContent = "Pause haunting";
    };
    const loadFile = async (f) => {
      hideError(errBox);
      try {
        const buf = await f.arrayBuffer();
        const file = { name: f.name, mime: f.type, bytes: new Uint8Array(buf) };
        const chunk = Number(chunkSel.value);
        const frames = countHauntFrames(file, chunk);
        const repair = defaultRepair(frames);
        payloads = encodeHauntFile(file, chunk, void 0, repair);
        const loopSec = (frames * Number(speedSel.value) / 1e3).toFixed(1);
        meta.textContent = `${file.name} \xB7 ${file.mime || "unknown type"} \xB7 ${humanBytes(file.bytes.length)} \u2192 ${frames} QR spell${frames === 1 ? "" : "s"} (+${repair} repair) \xB7 ~${loopSec}s to catch`;
        pasteOut.value = payloads.join("\n");
        startLoop();
      } catch (e) {
        payloads = [];
        pasteOut.value = "";
        meta.textContent = "No file loaded.";
        showError(errBox, e);
      }
    };
    fileInput.addEventListener("change", () => {
      const f = fileInput.files?.[0];
      if (f) void loadFile(f);
    });
    chunkSel.addEventListener("change", () => {
      const f = fileInput.files?.[0];
      if (f) void loadFile(f);
    });
    speedSel.addEventListener("change", startLoop);
    styleSel.addEventListener("change", startLoop);
    btnPlay.addEventListener("click", () => {
      if (!handle) return;
      paused = !paused;
      if (paused) {
        handle.pause();
        btnPlay.textContent = "Resume haunting";
      } else {
        handle.resume();
        btnPlay.textContent = "Pause haunting";
      }
    });
    btnPrev.addEventListener("click", () => handle?.stepPrev());
    btnNext.addEventListener("click", () => handle?.stepNext());
    el("send-calib").addEventListener("click", () => {
      hideError(errBox);
      handle?.stop();
      handle = null;
      try {
        paintCalibrationQr(toQrCanvas(canvas));
        spell.textContent = "CALIBRATION SPELL \u2014 hold still until the receiver says LOCKED";
        bar.style.width = "100%";
        meta.textContent = "Calibration spell held. Receiver: run Calibrate until LOCKED, then start the loop here.";
      } catch (e) {
        showError(errBox, e);
      }
    });
    el("send-start-loop").addEventListener("click", () => {
      if (payloads.length === 0) {
        showError(errBox, new Error("Pick a file first, then start the haunting loop."));
        return;
      }
      hideError(errBox);
      startLoop();
    });
  }
  function renderPreview(box, file) {
    box.innerHTML = "";
    const url = URL.createObjectURL(new Blob([file.bytes], { type: file.mime || "application/octet-stream" }));
    box.dataset["url"] = url;
    let node;
    if (file.mime.startsWith("image/")) {
      const img = document.createElement("img");
      img.src = url;
      img.alt = file.name;
      node = img;
    } else if (file.mime.startsWith("audio/")) {
      const a = document.createElement("audio");
      a.src = url;
      a.controls = true;
      node = a;
    } else if (file.mime.startsWith("video/")) {
      const v = document.createElement("video");
      v.src = url;
      v.controls = true;
      v.setAttribute("playsinline", "true");
      node = v;
    } else {
      const p = document.createElement("p");
      p.textContent = "No inline preview for this file type \u2014 use Download below.";
      node = p;
    }
    box.appendChild(node);
  }
  function initReceive() {
    const video = el("cam-video");
    const scratch = el("cam-scratch");
    const btnStart = el("cam-start");
    const btnStop = el("cam-stop");
    const status = el("cam-status");
    const bar = el("recv-progress");
    const spell = el("recv-spell");
    const pasteBox = el("paste-box");
    const btnAdd = el("paste-add");
    const resultName = el("result-name");
    const resultMeta = el("result-meta");
    const preview = el("result-preview");
    const download = el("result-download");
    const errBox = el("recv-error");
    const receiver = new HauntReceiver();
    let cam = null;
    const paintProgress = (received, total) => {
      spell.textContent = `CAUGHT ${received} / ${total} SPELLS`;
      bar.style.width = `${received / total * 100}%`;
    };
    const onFile = (file) => {
      hideError(errBox);
      const old = preview.dataset["url"];
      if (old) URL.revokeObjectURL(old);
      resultName.textContent = file.name;
      resultMeta.textContent = `${file.mime || "unknown type"} \xB7 ${humanBytes(file.bytes.length)}`;
      renderPreview(preview, file);
      const url = preview.dataset["url"];
      download.href = url;
      download.download = file.name;
      download.hidden = false;
      status.textContent = "Spirit captured. It loops no more.";
      spell.textContent = "CAUGHT THEM ALL";
      bar.style.width = "100%";
    };
    const events = {
      onFile,
      onProgress: paintProgress,
      onError: (e) => showError(errBox, e)
    };
    const calibGuide = el("calib-guide");
    const calibBar = el("calib-progress");
    const calibStats = el("calib-stats");
    const btnCalib = el("calib-start");
    const btnCatch = el("calib-catch");
    let calib = null;
    let calibrated = false;
    const paintCalibration = (s) => {
      calibGuide.textContent = CALIBRATION_MESSAGES[s.guidance];
      calibGuide.classList.toggle("locked", s.locked);
      calibBar.style.width = `${s.streak / s.hitsNeeded * 100}%`;
      calibStats.textContent = `Training ${Math.min(s.streak, s.hitsNeeded)} / ${s.hitsNeeded} \xB7 decoded ${s.hits}/${s.attempts} polls` + (s.fillRatio > 0 ? ` \xB7 spell fills ${Math.round(s.fillRatio * 100)}% of frame width` : "");
      if (s.locked && !calibrated) {
        calibrated = true;
        btnCatch.disabled = false;
      }
    };
    const stopAllCameras = () => {
      calib?.stop();
      calib = null;
      cam?.stop();
      cam = null;
      btnStart.disabled = false;
      btnStop.disabled = true;
      btnCalib.disabled = false;
    };
    btnCalib.addEventListener("click", () => {
      hideError(errBox);
      stopAllCameras();
      calibrated = false;
      btnCatch.disabled = true;
      calibGuide.textContent = "Opening the spirit eye for calibration\u2026";
      startHauntCalibration(video, scratch, {
        onState: paintCalibration,
        onError: (e) => showError(errBox, e)
      }).then((h) => {
        calib = h;
        btnCalib.disabled = true;
        btnStart.disabled = true;
        btnStop.disabled = false;
        status.textContent = "Calibrating \u2014 sender must hold the CALIBRATION SPELL (Send tab \u2192 Show calibration spell).";
      }).catch((e) => {
        showError(errBox, e);
        status.textContent = "Camera failed \u2014 paste mode below still works fully offline.";
      });
    });
    btnCatch.addEventListener("click", () => {
      stopAllCameras();
      btnStart.click();
    });
    btnStart.addEventListener("click", () => {
      hideError(errBox);
      calib?.stop();
      calib = null;
      btnCalib.disabled = false;
      status.textContent = "Opening the spirit eye\u2026";
      startHauntCamera(video, scratch, { ...events, onProgress: paintProgress }, { receiver }).then((h) => {
        cam = h;
        btnStart.disabled = true;
        btnStop.disabled = false;
        status.textContent = calibrated ? "Eye trained \u2014 catching spells. Any order works; duplicates are fine, the loop repeats." : "Watching for haunted QR\u2026 (tip: calibrate first for far fewer misses)";
      }).catch((e) => {
        showError(errBox, e);
        status.textContent = "Camera failed \u2014 paste mode below still works fully offline.";
      });
    });
    btnStop.addEventListener("click", () => {
      stopAllCameras();
      status.textContent = "Eye closed.";
    });
    el("paste-add").addEventListener("click", () => {
      hideError(errBox);
      try {
        addPastedPayloads(pasteBox.value, receiver, events);
      } catch (e) {
        showError(errBox, e);
      }
    });
    el("paste-clear").addEventListener("click", () => {
      pasteBox.value = "";
      receiver.reset();
      spell.textContent = "CAUGHT 0 SPELLS";
      bar.style.width = "0%";
    });
  }
  document.addEventListener("DOMContentLoaded", () => {
    initTabs();
    initSend();
    initReceive();
    initServiceWorker();
  });
  function initServiceWorker() {
    const banner = el("update-banner");
    el("update-reload").addEventListener("click", () => {
      window.location.reload();
    });
    registerServiceWorker({ onUpdate: () => banner.hidden = false, checkEveryMs: 15 * 60 * 1e3 });
  }
})();
